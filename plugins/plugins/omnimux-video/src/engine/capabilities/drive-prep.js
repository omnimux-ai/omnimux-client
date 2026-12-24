import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeThumbDims,
  decodeSmallFrames,
  detectAdaptiveCuts,
  probeVideoStream,
} from '../frame-analysis.js'
import { isDrawtextMissing } from './compare.js'
import * as cleanRegion from './clean-region.js'
import * as retime from './retime.js'

export const slug = 'video_drive_prep'
export const timeoutMs = 900_000
export const destKind = 'multi'

const VALID_MODES = new Set(['prepare', 'join'])
const CURVE_FPS = 12
const CURVE_WIDTH = 160
const DEFAULT_TIME_PAD = 0.25
const MAX_JOIN_SEGMENTS = 64

function round3(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

function even(n) {
  const v = Math.max(16, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function requireNumIn(val, key, min, max) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
  }
  const n = Number(val)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
  }
  return n
}

function percentile(values, p) {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const idx = clamp((p / 100) * (sorted.length - 1), 0, sorted.length - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

export function validate(input) {
  const mode = input?.mode ?? 'prepare'
  if (!VALID_MODES.has(mode)) {
    throw new VideoError('video-invalid-input', 'mode must be "prepare" or "join"')
  }
  if (mode === 'prepare') {
    if (!String(input?.videoUrl || '').trim()) {
      throw new VideoError('video-invalid-input', 'video_drive_prep prepare requires videoUrl')
    }
    const minSeg = input?.minSegmentSeconds !== undefined && input?.minSegmentSeconds !== null
      ? requireNumIn(input.minSegmentSeconds, 'minSegmentSeconds', 0.5, 30)
      : 2.5
    const maxSeg = input?.maxSegmentSeconds !== undefined && input?.maxSegmentSeconds !== null
      ? requireNumIn(input.maxSegmentSeconds, 'maxSegmentSeconds', 1, 60)
      : 6.0
    const prefSeg = input?.preferredSegmentSeconds !== undefined && input?.preferredSegmentSeconds !== null
      ? requireNumIn(input.preferredSegmentSeconds, 'preferredSegmentSeconds', 0.5, 60)
      : Math.min(maxSeg, Math.max(minSeg, 4.0))
    if (minSeg > maxSeg) {
      throw new VideoError('video-invalid-input', 'minSegmentSeconds must be <= maxSegmentSeconds')
    }
    if (prefSeg < minSeg || prefSeg > maxSeg) {
      throw new VideoError('video-invalid-input', 'preferredSegmentSeconds must be within [minSegmentSeconds, maxSegmentSeconds]')
    }
    const start = input?.startSeconds !== undefined && input?.startSeconds !== null
      ? requireNumIn(input.startSeconds, 'startSeconds', 0, 86400)
      : null
    const end = input?.endSeconds !== undefined && input?.endSeconds !== null
      ? requireNumIn(input.endSeconds, 'endSeconds', 0.001, 86400)
      : null
    if (start !== null && end !== null && end <= start) {
      throw new VideoError('video-invalid-input', 'endSeconds must be > startSeconds')
    }
    if (input?.regions !== undefined && input?.regions !== null && input?.regions !== 'auto' && input?.regions !== 'none') {
      if (!Array.isArray(input.regions) || input.regions.length > 32) {
        throw new VideoError('video-invalid-input', 'regions must be "auto", "none", or an array of <= 32 regions')
      }
      cleanRegion.validate({
        videoUrl: input.videoUrl,
        regions: input.regions,
        method: input?.cleanMethod ?? 'auto',
      })
    }
    if (input?.beats !== undefined && input?.beats !== null && !Array.isArray(input.beats)) {
      throw new VideoError('video-invalid-input', 'beats must be an array of timestamps')
    }
    if (input?.shotCuts !== undefined && input?.shotCuts !== null && !Array.isArray(input.shotCuts)) {
      throw new VideoError('video-invalid-input', 'shotCuts must be an array of timestamps')
    }
    if (input?.bpm !== undefined && input?.bpm !== null) {
      requireNumIn(input.bpm, 'bpm', 20, 300)
    }
    return
  }

  // mode === 'join'
  if (!Array.isArray(input?.segments) || input.segments.length < 1 || input.segments.length > MAX_JOIN_SEGMENTS) {
    throw new VideoError('video-invalid-input', `video_drive_prep join requires segments array (1..${MAX_JOIN_SEGMENTS})`)
  }
  for (let i = 0; i < input.segments.length; i += 1) {
    const seg = input.segments[i]
    if (!seg || typeof seg !== 'object' || !String(seg.videoUrl || '').trim()) {
      throw new VideoError('video-invalid-input', `segments[${i}].videoUrl is required (never mix original footage as fallback)`)
    }
    if (seg.targetDurationSeconds !== undefined && seg.targetDurationSeconds !== null) {
      requireNumIn(seg.targetDurationSeconds, `segments[${i}].targetDurationSeconds`, 0.05, 600)
    }
    if (seg.targetFrames !== undefined && seg.targetFrames !== null) {
      const f = Number(seg.targetFrames)
      if (!Number.isInteger(f) || f < 1 || f > 18000) {
        throw new VideoError('video-invalid-input', `segments[${i}].targetFrames must be an integer in [1, 18000]`)
      }
    }
  }
  if (input?.shotBoundaries !== undefined && input?.shotBoundaries !== null) {
    if (!Array.isArray(input.shotBoundaries)) {
      throw new VideoError('video-invalid-input', 'shotBoundaries must be an array of { start, end }')
    }
    for (let i = 0; i < input.shotBoundaries.length; i += 1) {
      const sb = input.shotBoundaries[i]
      const s = requireNumIn(sb?.start, `shotBoundaries[${i}].start`, 0, 86400)
      const e = requireNumIn(sb?.end, `shotBoundaries[${i}].end`, 0.001, 86400)
      if (e <= s) {
        throw new VideoError('video-invalid-input', `shotBoundaries[${i}] requires end > start`)
      }
    }
  }
  for (const key of ['width', 'height']) {
    if (input?.[key] !== undefined && input?.[key] !== null) {
      requireNumIn(input[key], key, 16, 7680)
    }
  }
  if (input?.fps !== undefined && input?.fps !== null) {
    requireNumIn(input.fps, 'fps', 1, 120)
  }
}

/**
 * Compute mean absolute frame-to-frame change at `fps`, excluding overlay boxes active at time `t`,
 * smoothed with a 3-sample moving average.
 */
export function computeMaskedMotionCurve(
  grayFrames,
  width,
  height,
  fps,
  boxes = [],
  { startSeconds = 0, timePadSeconds = DEFAULT_TIME_PAD } = {},
) {
  const n = grayFrames.length
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : CURVE_FPS
  if (n < 2 || width < 2 || height < 2) return { times: [], energies: [] }

  const pxCount = width * height
  const times = []
  const raw = []

  for (let i = 1; i < n; i += 1) {
    const t = startSeconds + i / safeFps
    const prev = grayFrames[i - 1]
    const cur = grayFrames[i]
    const active = []
    for (const b of boxes) {
      const t0 = Number.isFinite(b.t0) ? b.t0 - timePadSeconds : -Infinity
      const t1 = Number.isFinite(b.t1) ? b.t1 + timePadSeconds : Infinity
      if (t >= t0 && t <= t1 && Array.isArray(b.bbox) && b.bbox.length === 4) {
        active.push([
          Math.floor(b.bbox[0] * width),
          Math.floor(b.bbox[1] * height),
          Math.ceil((b.bbox[0] + b.bbox[2]) * width),
          Math.ceil((b.bbox[1] + b.bbox[3]) * height),
        ])
      }
    }

    let diffSum = 0
    let kept = 0
    if (active.length === 0) {
      for (let p = 0; p < pxCount; p += 1) diffSum += Math.abs(cur[p] - prev[p])
      kept = pxCount
    } else {
      for (let y = 0; y < height; y += 1) {
        const off = y * width
        for (let x = 0; x < width; x += 1) {
          let masked = false
          for (let k = 0; k < active.length; k += 1) {
            const box = active[k]
            if (x >= box[0] && x < box[2] && y >= box[1] && y < box[3]) {
              masked = true
              break
            }
          }
          if (!masked) {
            diffSum += Math.abs(cur[off + x] - prev[off + x])
            kept += 1
          }
        }
      }
    }
    times.push(round3(t))
    raw.push(kept > 0 ? diffSum / kept : 0)
  }

  const energies = raw.length >= 3
    ? raw.map((_, i) => {
      const a = i > 0 ? raw[i - 1] : 0
      const b = raw[i]
      const c = i < raw.length - 1 ? raw[i + 1] : 0
      return round3((a + b + c) / 3)
    })
    : raw.map((v) => round3(v))

  return { times, energies }
}

/**
 * Pick deterministic split points inside [startSec, endSec]:
 * prefer source cuts within search window, otherwise calm motion troughs near beats.
 */
export function selectDriveCutPoints(
  startSec,
  endSec,
  times,
  energies,
  beats = [],
  shotCuts = [],
  limits = { min: 2.5, max: 6.0, preferred: 4.0 },
  bpm = null,
) {
  const dur = endSec - startSec
  if (dur <= 0 || dur <= limits.max) return []

  const minCount = Math.max(1, Math.ceil(dur / limits.max))
  const prefCount = Math.max(minCount, Math.round(dur / Math.max(0.5, limits.preferred || limits.max)))
  const n = prefCount * limits.min <= dur ? prefCount : minCount
  if (n <= 1) return []

  const step = dur / n
  const p90 = percentile(energies, 90)
  const scale = p90 > 0 ? p90 : 1.0
  const beatGap = Number.isFinite(bpm) && bpm > 0 ? 60 / bpm : 0.5
  const validBeats = beats.filter((v) => Number.isFinite(v))
  const validCuts = shotCuts.filter((v) => Number.isFinite(v))

  const out = []
  let pos = startSec
  for (let k = 1; k < n; k += 1) {
    const target = startSec + k * step
    const left = n - k
    let lo = Math.max(pos + limits.min, target - 0.3 * step, endSec - left * limits.max)
    let hi = Math.min(pos + limits.max, target + 0.3 * step, endSec - left * limits.min)
    if (hi < lo) { lo = target; hi = target }

    /** @type {{ score: number, time: number, reason: string } | null} */
    let best = null
    for (const c of validCuts) {
      if (c >= lo && c <= hi) {
        const score = 0.02 + (0.2 * Math.abs(c - target)) / step
        if (!best || score < best.score) best = { score, time: c, reason: 'cut' }
      }
    }
    for (let i = 0; i < Math.min(times.length, energies.length); i += 1) {
      const t = times[i]
      if (t < lo || t > hi) continue
      let bd = 0.5
      if (validBeats.length > 0) {
        let minDiff = Infinity
        for (let j = 0; j < validBeats.length; j += 1) {
          const d = Math.abs(validBeats[j] - t)
          if (d < minDiff) minDiff = d
        }
        bd = Math.min(1, minDiff / beatGap)
      }
      const score = energies[i] / scale + 0.4 * bd + (0.3 * Math.abs(t - target)) / step
      if (!best || score < best.score) {
        best = { score, time: t, reason: bd < 0.25 ? 'beat' : 'calm' }
      }
    }
    const chosen = best ? round3(best.time) : round3(target)
    out.push({ time: chosen, reason: best ? best.reason : 'calm' })
    pos = chosen
  }
  return out
}

async function renderPreviewSheet(firstFrames, labels, destPath, srcW, srcH, ctx, degraded) {
  const count = firstFrames.length
  if (count === 0) return null
  const aspect = srcH > 0 ? srcW / srcH : 16 / 9
  const cols = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count / Math.max(0.25, aspect)))))
  const rows = Math.ceil(count / cols)
  const tileW = even(clamp(Math.floor(1280 / cols), 120, 320))
  const tileH = even(clamp(Math.floor(tileW / Math.max(0.25, aspect)), 120, 320))

  const buildArgs = (withLabels) => {
    const args = []
    for (const fp of firstFrames) args.push('-i', fp)
    const chains = []
    const outs = []
    for (let i = 0; i < count; i += 1) {
      const safeTxt = String(labels[i]).replace(/:/g, '\\:').replace(/'/g, '')
      const draw = withLabels
        ? `,drawtext=text='${safeTxt}':expansion=none:x=6:y=6:fontsize=14:fontcolor=white:box=1:boxcolor=black@0.65`
        : ''
      chains.push(`[${i}:v]scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:black${draw}[t${i}]`)
      outs.push(`[t${i}]`)
    }
    const fc = count === 1
      ? `${chains[0]};[t0]format=yuvj420p[sheet]`
      : `${chains.join(';')};${outs.join('')}xstack=inputs=${count}:layout=${Array.from({ length: count }, (_, i) => {
        const c = i % cols
        const r = Math.floor(i / cols)
        return `${c * tileW}_${r * tileH}`
      }).join('|')},format=yuvj420p[sheet]`
    args.push('-filter_complex', fc, '-map', '[sheet]', '-frames:v', '1', '-q:v', '2', destPath)
    return args
  }

  ctx.addFile(destPath)
  try {
    await ctx.runFfmpeg(buildArgs(true))
  } catch (error) {
    if ((error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) || !isDrawtextMissing(error)) {
      throw error
    }
    if (!degraded.includes('drawtext-missing')) degraded.push('drawtext-missing')
    await ctx.runFfmpeg(buildArgs(false))
  }
  return destPath
}

async function runPrepare(input, ctx) {
  const sourcePath = await resolveInputPath(input.videoUrl, 'drive-prep-input', ctx)
  const stream = await probeVideoStream(sourcePath, ctx)
  if (!stream.width || !stream.height) {
    throw new VideoError('video-invalid-input', 'video_drive_prep prepare requires a valid video stream')
  }
  const srcDur = stream.duration > 0 ? stream.duration : 1
  const startSec = input?.startSeconds !== undefined && input?.startSeconds !== null ? Number(input.startSeconds) : 0
  const endSec = input?.endSeconds !== undefined && input?.endSeconds !== null
    ? Math.min(srcDur, Number(input.endSeconds))
    : srcDur
  if (endSec <= startSec) {
    throw new VideoError('video-invalid-input', 'drive prepare effective range [startSeconds, endSeconds] is empty')
  }

  const degraded = []
  let activeVideo = sourcePath
  let cleanedRegions = []
  const regionsMode = input?.regions ?? 'auto'
  if (regionsMode !== 'none') {
    const cleanedPath = join(ctx.tmpDir, 'cleaned.mp4')
    const cleanOut = await cleanRegion.execute({
      videoUrl: sourcePath,
      regions: regionsMode,
      method: input?.cleanMethod ?? 'auto',
      keepAudio: false,
    }, { ...ctx, dest: cleanedPath, addFile() {} })
    activeVideo = cleanedPath
    cleanedRegions = cleanOut?.result?.cleanedRegions || []
    for (const d of (cleanOut?.result?.degraded || [])) {
      if (d !== 'no-overlays-detected' && !degraded.includes(d)) degraded.push(d)
    }
  }

  const { width: curveW, height: curveH } = computeThumbDims(stream.width, stream.height, CURVE_WIDTH, 'width')
  const spanDur = endSec - startSec
  const frameBytes = curveW * curveH
  const maxFrames = Math.max(4, Math.min(3600, Math.floor((DEFAULT_MAX_RAW_STDOUT_BYTES * 0.5) / Math.max(1, frameBytes))))
  let curveFps = CURVE_FPS
  if (spanDur * curveFps > maxFrames) {
    curveFps = Math.max(1, Math.floor((maxFrames / spanDur) * 10) / 10)
    degraded.push('motion-curve-fps-downsampled')
  }

  const grayFrames = await decodeSmallFrames(activeVideo, {
    width: curveW,
    height: curveH,
    fps: curveFps,
    startSeconds: startSec,
    durationSeconds: spanDur,
    maxFrames,
    pixFmt: 'gray',
  }, ctx)

  let shotCuts = Array.isArray(input?.shotCuts) ? input.shotCuts.map(Number).filter(Number.isFinite) : []
  if (shotCuts.length === 0 && grayFrames.length >= 6) {
    // Reuse adaptive cut detector via gray->rgb expansion on already-decoded low-res frames only if needed.
    const rgbPseudo = grayFrames.map((g) => {
      const rgb = new Uint8Array(g.length * 3)
      for (let i = 0; i < g.length; i += 1) {
        const v = g[i]
        rgb[i * 3] = v; rgb[i * 3 + 1] = v; rgb[i * 3 + 2] = v
      }
      return rgb
    })
    const detected = detectAdaptiveCuts(rgbPseudo, curveW, curveH, curveFps, { threshold: 0.32, minShotSeconds: 0.4 })
    shotCuts = detected.cuts.map((c) => round3(startSec + c.time))
  }

  const normMaskBoxes = cleanedRegions.map((r) => ({
    bbox: [
      r.x / Math.max(1, stream.width || 1),
      r.y / Math.max(1, stream.height || 1),
      r.w / Math.max(1, stream.width || 1),
      r.h / Math.max(1, stream.height || 1),
    ],
    ...(Number.isFinite(r.t0) && Number.isFinite(r.t1) ? { t0: r.t0, t1: r.t1 } : {}),
  }))

  const curve = computeMaskedMotionCurve(grayFrames, curveW, curveH, curveFps, normMaskBoxes, {
    startSeconds: startSec,
    timePadSeconds: 0,
  })
  const limits = {
    min: Number(input?.minSegmentSeconds ?? 2.5),
    max: Number(input?.maxSegmentSeconds ?? 6.0),
    preferred: Number(input?.preferredSegmentSeconds ?? Math.min(Number(input?.maxSegmentSeconds ?? 6.0), Math.max(Number(input?.minSegmentSeconds ?? 2.5), 4.0))),
  }
  const beats = Array.isArray(input?.beats) ? input.beats.map(Number).filter(Number.isFinite) : []
  const cuts = selectDriveCutPoints(startSec, endSec, curve.times, curve.energies, beats, shotCuts, limits, input?.bpm ?? null)

  const boundaries = [
    { start: round3(startSec), reason: 'start' },
    ...cuts.map((c) => ({ start: c.time, reason: c.reason })),
  ]
  const extractAudio = input?.extractAudio !== false && stream.hasAudio
  const segments = []
  const files = []
  const firstFramePaths = []
  const previewLabels = []

  for (let i = 0; i < boundaries.length; i += 1) {
    const segStart = boundaries[i].start
    const segEnd = i < boundaries.length - 1 ? boundaries[i + 1].start : round3(endSec)
    const segDur = round3(Math.max(0.05, segEnd - segStart))
    const segId = `seg-${String(i + 1).padStart(3, '0')}`
    const segVideo = join(ctx.dest, `${segId}.mp4`)
    const segFirst = join(ctx.dest, `${segId}-first.jpg`)

    ctx.addFile(segVideo)
    await ctx.runFfmpeg([
      '-ss', String(segStart),
      '-i', activeVideo,
      '-t', String(segDur),
      '-an',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      segVideo,
    ])
    files.push({ path: segVideo, kind: 'video', meta: { segmentId: segId, start: segStart, end: segEnd } })

    ctx.addFile(segFirst)
    await ctx.runFfmpeg([
      '-i', segVideo,
      '-frames:v', '1',
      '-vf', 'format=yuvj420p',
      '-q:v', '2',
      segFirst,
    ])
    files.push({ path: segFirst, kind: 'image', meta: { segmentId: segId, role: 'first_frame' } })
    firstFramePaths.push(segFirst)
    previewLabels.push(`${segId} ${segStart.toFixed(1)}-${segEnd.toFixed(1)}s`)

    let segAudioPath = null
    if (extractAudio) {
      segAudioPath = join(ctx.dest, `${segId}-audio.wav`)
      ctx.addFile(segAudioPath)
      await ctx.runFfmpeg([
        '-ss', String(segStart),
        '-i', sourcePath,
        '-t', String(segDur),
        '-vn',
        '-acodec', 'pcm_s16le',
        '-ar', '44100',
        '-ac', '2',
        segAudioPath,
      ])
      files.push({ path: segAudioPath, kind: 'audio', meta: { segmentId: segId } })
    }

    segments.push({
      id: segId,
      index: i + 1,
      startSeconds: segStart,
      endSeconds: segEnd,
      durationSeconds: segDur,
      reason: boundaries[i].reason,
      videoPath: segVideo,
      firstFramePath: segFirst,
      ...(segAudioPath ? { audioPath: segAudioPath } : {}),
    })
  }

  const previewLimit = Math.max(1, Math.min(24, Number(input?.maxPreviewTiles ?? 12)))
  const previewPath = await renderPreviewSheet(
    firstFramePaths.slice(0, previewLimit),
    previewLabels.slice(0, previewLimit),
    join(ctx.dest, 'segments-preview.jpg'),
    stream.width,
    stream.height,
    ctx,
    degraded,
  )
  if (previewPath) {
    files.push({ path: previewPath, kind: 'image', meta: { role: 'segments_preview' } })
  }

  const manifest = {
    mode: 'prepare',
    source: {
      width: stream.width,
      height: stream.height,
      fps: round3(stream.fps),
      durationSeconds: round3(srcDur),
      hasAudio: stream.hasAudio,
    },
    range: { startSeconds: round3(startSec), endSeconds: round3(endSec) },
    limits,
    cleanedRegions,
    segmentCount: segments.length,
    segments,
    ...(previewPath ? { previewPath } : {}),
    degraded,
  }
  const manifestPath = join(ctx.dest, 'drive-manifest.json')
  ctx.addFile(manifestPath)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  files.push({ path: manifestPath, kind: 'json', meta: { role: 'drive_manifest' } })

  return { files, result: manifest }
}

async function runJoin(input, ctx) {
  const segInputs = input.segments
  const materialized = []
  const degraded = []

  // Fail-closed: validate/materialize ALL segment URLs first, then stat and probe
  // EVERY segment before spawning any FFmpeg encode. Never substitute original footage.
  const localized = []
  for (let i = 0; i < segInputs.length; i += 1) {
    const seg = segInputs[i]
    const label = seg.id ? String(seg.id) : `seg-${String(i + 1).padStart(3, '0')}`
    const localPath = await ctx.materialize(seg.videoUrl, `drive_join_${i + 1}`)
    localized.push({ seg, label, localPath })
  }
  for (const item of localized) {
    let info
    try {
      info = await stat(item.localPath)
    } catch (error) {
      throw new VideoError(
        'video-drive-segment-missing',
        `drive join segment '${item.label}' is missing or unreadable: ${error?.message || error}`,
      )
    }
    if (!info.isFile() || info.size <= 0) {
      throw new VideoError('video-drive-segment-missing', `drive join segment '${item.label}' is empty or not a regular file`)
    }
    materialized.push(item)
  }

  const probes = []
  for (const item of materialized) {
    const info = await probeVideoStream(item.localPath, ctx)
    if (!info.width || !info.height) {
      throw new VideoError('video-drive-segment-missing', `drive join segment '${item.label}' has no valid video stream`)
    }
    probes.push(info)
  }

  const targetW = even(Number(input?.width ?? probes[0].width))
  const targetH = even(Number(input?.height ?? probes[0].height))
  const targetFps = Number(input?.fps ?? (probes[0].fps > 0 ? probes[0].fps : 30))
  const keepAudio = input?.keepAudio === true

  const fittedPaths = []
  const manifestSegments = []
  let cursor = 0

  for (let i = 0; i < materialized.length; i += 1) {
    const { seg, label, localPath } = materialized[i]
    const probe = probes[i]
    let stagePath = localPath
    const needsRetime = (seg.targetDurationSeconds !== undefined && seg.targetDurationSeconds !== null)
      || (seg.targetFrames !== undefined && seg.targetFrames !== null)
    let stageHasAudio = probe.hasAudio
    if (needsRetime) {
      const retimedPath = join(ctx.tmpDir, `retime-${String(i + 1).padStart(3, '0')}.mp4`)
      await retime.execute({
        videoUrl: localPath,
        ...(seg.targetDurationSeconds !== undefined ? { targetDurationSeconds: seg.targetDurationSeconds } : {}),
        ...(seg.targetFrames !== undefined ? { targetFrames: seg.targetFrames } : {}),
        fps: seg.fps ?? targetFps,
        seamTrimHeadFrames: seg.seamTrimHeadFrames ?? 0,
        seamTrimTailFrames: seg.seamTrimTailFrames ?? 0,
        mode: seg.mode ?? 'smooth',
        keepAudio,
      }, { ...ctx, dest: retimedPath, addFile() {} })
      stagePath = retimedPath
      if (keepAudio) {
        const retimedProbe = await probeVideoStream(retimedPath, ctx)
        stageHasAudio = retimedProbe.hasAudio
      }
    }

    const normPath = join(ctx.tmpDir, `norm-${String(i + 1).padStart(3, '0')}.mp4`)
    const vf = `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,fps=${targetFps},format=yuv420p`
    const normArgs = ['-i', stagePath]
    if (keepAudio && !stageHasAudio) {
      normArgs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100')
    }
    normArgs.push('-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p')
    if (keepAudio && stageHasAudio) {
      normArgs.push('-map', '0:v:0', '-map', '0:a:0', '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '192k')
    } else if (keepAudio && !stageHasAudio) {
      normArgs.push('-map', '0:v:0', '-map', '1:a:0', '-shortest', '-c:a', 'aac', '-b:a', '192k')
      if (!degraded.includes('segment-audio-padded-silence')) degraded.push('segment-audio-padded-silence')
    } else {
      normArgs.push('-an')
    }
    normArgs.push('-movflags', '+faststart', normPath)
    await ctx.runFfmpeg(normArgs)

    const normProbe = await probeVideoStream(normPath, ctx)
    const dur = normProbe.duration > 0 ? normProbe.duration : probe.duration
    fittedPaths.push(normPath)
    manifestSegments.push({
      id: label,
      index: i + 1,
      startSeconds: round3(cursor),
      endSeconds: round3(cursor + dur),
      durationSeconds: round3(dur),
      retimed: needsRetime,
    })
    cursor += dur
  }

  const joinedPath = join(ctx.dest, 'joined.mp4')
  ctx.addFile(joinedPath)
  const concatArgs = []
  for (const fp of fittedPaths) concatArgs.push('-i', fp)
  const concatInputs = fittedPaths.map((_, i) => (keepAudio ? `[${i}:v][${i}:a]` : `[${i}:v]`)).join('')
  const concatFilter = keepAudio
    ? `${concatInputs}concat=n=${fittedPaths.length}:v=1:a=1[v][a]`
    : `${concatInputs}concat=n=${fittedPaths.length}:v=1:a=0[v]`
  concatArgs.push('-filter_complex', concatFilter, '-map', '[v]')
  if (keepAudio) concatArgs.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k')
  else concatArgs.push('-an')
  concatArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', joinedPath)
  await ctx.runFfmpeg(concatArgs)

  const files = [{ path: joinedPath, kind: 'video', meta: { role: 'joined', segmentCount: fittedPaths.length } }]
  const shots = []
  if (Array.isArray(input?.shotBoundaries) && input.shotBoundaries.length > 0) {
    for (let i = 0; i < input.shotBoundaries.length; i += 1) {
      const sb = input.shotBoundaries[i]
      const shotIndex = sb.index ?? (i + 1)
      const shotStart = Number(sb.start)
      if (shotStart >= cursor) {
        throw new VideoError('video-invalid-input', `shotBoundaries[${i}].start (${shotStart}) exceeds joined duration (${round3(cursor)})`)
      }
      const shotEnd = Math.min(cursor, Number(sb.end))
      const shotDur = round3(Math.max(0.05, shotEnd - shotStart))
      const shotPath = join(ctx.dest, `shot-${String(shotIndex).padStart(3, '0')}.mp4`)
      ctx.addFile(shotPath)
      const shotArgs = [
        '-ss', String(shotStart),
        '-i', joinedPath,
        '-t', String(shotDur),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      ]
      if (keepAudio) shotArgs.push('-c:a', 'aac', '-b:a', '192k')
      else shotArgs.push('-an')
      shotArgs.push('-movflags', '+faststart', shotPath)
      await ctx.runFfmpeg(shotArgs)
      shots.push({
        index: shotIndex,
        startSeconds: round3(shotStart),
        endSeconds: round3(shotEnd),
        durationSeconds: shotDur,
        path: shotPath,
      })
      files.push({ path: shotPath, kind: 'video', meta: { role: 'shot', shotIndex } })
    }
  }

  const manifest = {
    mode: 'join',
    joinedPath,
    width: targetW,
    height: targetH,
    fps: round3(targetFps),
    totalDurationSeconds: round3(cursor),
    keepAudio,
    segmentCount: manifestSegments.length,
    segments: manifestSegments,
    shots,
    degraded,
  }
  const manifestPath = join(ctx.dest, 'join-manifest.json')
  ctx.addFile(manifestPath)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  files.push({ path: manifestPath, kind: 'json', meta: { role: 'join_manifest' } })

  return { files, result: manifest }
}

/**
 * Execute motion-drive preparation (clean + calm/beat segmentation) or strict join.
 */
export async function execute(input, ctx) {
  validate(input)
  const mode = input?.mode ?? 'prepare'
  if (mode === 'join') return runJoin(input, ctx)
  return runPrepare(input, ctx)
}
