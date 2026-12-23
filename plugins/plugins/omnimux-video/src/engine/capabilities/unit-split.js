import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeStructVec,
  computeThumbDims,
  decodeSmallFrames,
  findUnitCuts,
  groupUnitPieces,
  probeVideoStream,
  rgbToGray,
  trimEdgeGlitches,
} from '../frame-analysis.js'

export const slug = 'video_unit_split'
export const timeoutMs = 900_000
export const destKind = 'multi'

const DEFAULT_MIN_CUT_GAP_SECONDS = 0.35
const DEFAULT_GLITCH_EDGE_SECONDS = 0.4
const DEFAULT_MAX_ANALYSIS_FRAMES = 4500
const MIN_SHOTS = 2
const MAX_SHOTS = 20

/** Deterministic shot output filename (never interpolates caller shot.id). */
export function shotFilename(index) {
  return `shot-${String(index).padStart(3, '0')}.mp4`
}

function normalizeShots(input) {
  if (Array.isArray(input?.shots)) {
    const shots = input.shots
    if (shots.length < MIN_SHOTS || shots.length > MAX_SHOTS) {
      throw new VideoError('video-invalid-input', `video_unit_split shots length must be between ${MIN_SHOTS} and ${MAX_SHOTS}`)
    }
    return shots.map((raw, idx) => {
      const s = raw && typeof raw === 'object' ? raw : {}
      const startSeconds = s.startSeconds !== undefined && s.startSeconds !== null ? Number(s.startSeconds) : null
      const endSeconds = s.endSeconds !== undefined && s.endSeconds !== null ? Number(s.endSeconds) : null
      let durationSeconds = s.durationSeconds !== undefined && s.durationSeconds !== null ? Number(s.durationSeconds) : null
      if (startSeconds !== null && (!Number.isFinite(startSeconds) || startSeconds < 0)) {
        throw new VideoError('video-invalid-input', `shots[${idx}].startSeconds must be finite >= 0`)
      }
      if (endSeconds !== null && (!Number.isFinite(endSeconds) || endSeconds <= (startSeconds ?? 0))) {
        throw new VideoError('video-invalid-input', `shots[${idx}].endSeconds must be > startSeconds`)
      }
      if (durationSeconds === null && startSeconds !== null && endSeconds !== null) {
        durationSeconds = endSeconds - startSeconds
      }
      if (durationSeconds !== null && (!Number.isFinite(durationSeconds) || durationSeconds <= 0)) {
        throw new VideoError('video-invalid-input', `shots[${idx}].durationSeconds must be finite > 0`)
      }
      const refImageUrl = typeof s.refImageUrl === 'string' && s.refImageUrl.trim() ? s.refImageUrl.trim() : null
      return { index: idx + 1, startSeconds, endSeconds, durationSeconds, refImageUrl }
    })
  }
  const count = Number(input?.shotCount)
  if (!Number.isInteger(count) || count < MIN_SHOTS || count > MAX_SHOTS) {
    throw new VideoError('video-invalid-input', `video_unit_split requires shots[] or integer shotCount (${MIN_SHOTS}..${MAX_SHOTS})`)
  }
  return Array.from({ length: count }, (_, idx) => ({
    index: idx + 1,
    startSeconds: null,
    endSeconds: null,
    durationSeconds: null,
    refImageUrl: null,
  }))
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_unit_split requires videoUrl')
  }
  normalizeShots(input)
  if (input?.trimToSeconds !== undefined && input?.trimToSeconds !== null) {
    const v = Number(input.trimToSeconds)
    if (!Number.isFinite(v) || v <= 0) {
      throw new VideoError('video-invalid-input', 'trimToSeconds must be finite > 0')
    }
  }
  if (input?.minCutGapSeconds !== undefined && input?.minCutGapSeconds !== null) {
    const v = Number(input.minCutGapSeconds)
    if (!Number.isFinite(v) || v <= 0) {
      throw new VideoError('video-invalid-input', 'minCutGapSeconds must be finite > 0')
    }
  }
  if (input?.glitchEdgeSeconds !== undefined && input?.glitchEdgeSeconds !== null) {
    const v = Number(input.glitchEdgeSeconds)
    if (!Number.isFinite(v) || v < 0) {
      throw new VideoError('video-invalid-input', 'glitchEdgeSeconds must be finite >= 0')
    }
  }
  const fallback = input?.fallback ?? 'proportional'
  if (fallback !== 'proportional' && fallback !== 'none') {
    throw new VideoError('video-invalid-input', 'fallback must be "proportional" or "none"')
  }
}

/**
 * Compute normalized midpoint positions and duration weights for planned shots.
 * @param {Array<{ startSeconds: number | null, endSeconds: number | null, durationSeconds: number | null }>} shots
 * @returns {{ refMid: number[], refDur: number[] }}
 */
export function resolvePlannedWeights(shots) {
  const n = shots.length
  const hasExplicitBounds = shots.every((s) => s.startSeconds !== null && s.endSeconds !== null && s.endSeconds > s.startSeconds)
  if (hasExplicitBounds) {
    const ordered = shots.every((s, idx) => idx === 0 || s.startSeconds >= shots[idx - 1].startSeconds)
    if (ordered) {
      const u0 = shots[0].startSeconds
      const maxEnd = Math.max(...shots.map((s) => s.endSeconds))
      const span = Math.max(0.1, maxEnd - u0)
      return {
        refMid: shots.map((s) => (0.5 * (s.startSeconds + s.endSeconds) - u0) / span),
        refDur: shots.map((s) => Math.max(0.02, (s.endSeconds - s.startSeconds) / span)),
      }
    }
    const durs = shots.map((s) => s.endSeconds - s.startSeconds)
    const total = durs.reduce((acc, v) => acc + v, 0) || 1
    let cursor = 0
    return {
      refMid: durs.map((d) => {
        const w = d / total
        const mid = cursor + w * 0.5
        cursor += w
        return mid
      }),
      refDur: durs.map((d) => Math.max(0.02, d / total)),
    }
  }
  const hasDurations = shots.every((s) => s.durationSeconds !== null && s.durationSeconds > 0)
  if (hasDurations) {
    const total = shots.reduce((acc, s) => acc + s.durationSeconds, 0)
    let cursor = 0
    const refMid = []
    const refDur = []
    for (const s of shots) {
      const dur = s.durationSeconds / total
      refMid.push(cursor + dur * 0.5)
      refDur.push(Math.max(0.02, dur))
      cursor += dur
    }
    return { refMid, refDur }
  }
  return {
    refMid: shots.map((_, i) => (i + 0.5) / n),
    refDur: shots.map(() => 1 / n),
  }
}

/** Compute proportional frame spans when pixel cuts are insufficient. */
export function buildProportionalSpans(totalFrames, refDur) {
  const n = refDur.length
  const sum = refDur.reduce((acc, v) => acc + v, 0) || 1
  const spans = []
  let start = 0
  let accum = 0
  for (let i = 0; i < n; i += 1) {
    accum += refDur[i] / sum
    const remaining = n - i - 1
    const rawEnd = i === n - 1 ? totalFrames : Math.round(accum * totalFrames)
    const end = Math.max(start + 1, Math.min(totalFrames - remaining, rawEnd))
    spans.push({ startFrame: start, endFrame: end, trimmedEdgeGlitch: false, pieceCount: 1 })
    start = end
  }
  return spans
}

/** Pure argv for frame-exact export of one split shot. */
export function buildUnitShotArgs(videoPath, { startFrame, endFrame, fps, keepAudio, hasAudio, dest }) {
  const args = [
    '-i', String(videoPath),
    '-vf', `trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
  ]
  if (keepAudio && hasAudio) {
    const startSec = (startFrame / fps).toFixed(6)
    const endSec = (endFrame / fps).toFixed(6)
    args.push('-af', `atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS`, '-c:a', 'aac')
  } else {
    args.push('-an')
  }
  args.push('-movflags', '+faststart', String(dest))
  return args
}

/**
 * Split one generated multi-shot clip back into planned shots at real pixel cuts.
 * @param {object} input
 * @param {{
 *   dest: string,
 *   tmpDir: string,
 *   addFile: (path: string) => void,
 *   materialize: (u: string, l: string) => Promise<string>,
 *   runFprobe: (args: string[]) => Promise<string>,
 *   runFfmpeg: (args: string[], opts?: object) => Promise<unknown>,
 *   runFfmpegRaw: (args: string[], opts?: object) => Promise<{ stdout: Buffer }>,
 * }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const shots = normalizeShots(input)
  const fallback = input?.fallback ?? 'proportional'
  const keepAudio = input?.keepAudio !== false
  const minCutGapSeconds = Number(input?.minCutGapSeconds ?? DEFAULT_MIN_CUT_GAP_SECONDS)
  const glitchEdgeSeconds = Number(input?.glitchEdgeSeconds ?? DEFAULT_GLITCH_EDGE_SECONDS)
  const trimToSeconds = input?.trimToSeconds !== undefined && input?.trimToSeconds !== null ? Number(input.trimToSeconds) : null

  const videoUrl = await resolveInputPath(input.videoUrl, 'unit-split-input', ctx)
  const refLocalPaths = []
  for (let i = 0; i < shots.length; i += 1) {
    if (shots[i].refImageUrl) {
      refLocalPaths.push(await resolveInputPath(shots[i].refImageUrl, `unit-split-ref-${i}`, ctx))
    } else {
      refLocalPaths.push(null)
    }
  }

  const info = await probeVideoStream(videoUrl, ctx)
  const fps = info.fps > 0 ? info.fps : 24
  const { width, height } = computeThumbDims(info.width, info.height, 96, 'short')
  const frameBytes = width * height * 3
  const maxBudgetFrames = Math.min(DEFAULT_MAX_ANALYSIS_FRAMES, Math.floor(DEFAULT_MAX_RAW_STDOUT_BYTES / Math.max(1, frameBytes)))
  const durationSeconds = trimToSeconds !== null ? trimToSeconds : undefined
  const effectiveDurationSec = trimToSeconds !== null
    ? (info.duration > 0 ? Math.min(info.duration, trimToSeconds) : trimToSeconds)
    : (info.duration > 0 ? info.duration : (info.nbFrames > 0 ? info.nbFrames / fps : 0))

  const degraded = []
  let analysisFps = fps
  if (effectiveDurationSec > 0 && Math.ceil(effectiveDurationSec * fps) > maxBudgetFrames) {
    const downFps = Math.floor(maxBudgetFrames / effectiveDurationSec)
    if (downFps < 2) {
      if (fallback === 'none') {
        throw new VideoError(
          'video-unit-split-failed',
          `clip duration ${effectiveDurationSec.toFixed(1)}s exceeds frame analysis budget (${maxBudgetFrames} frames)`,
        )
      }
      const capFrames = trimToSeconds !== null
        ? Math.min(info.nbFrames > 0 ? info.nbFrames : Number.POSITIVE_INFINITY, Math.round(effectiveDurationSec * fps))
        : (info.nbFrames > 0 ? info.nbFrames : Math.round(effectiveDurationSec * fps))
      const totalFallbackFrames = Math.max(shots.length, capFrames)
      const { refDur } = resolvePlannedWeights(shots)
      const spans = buildProportionalSpans(totalFallbackFrames, refDur)
      const round3 = (v) => Math.round(v * 1000) / 1000
      const files = []
      const shotMeta = []
      for (let i = 0; i < spans.length; i += 1) {
        const span = spans[i]
        const out = join(ctx.dest, shotFilename(i + 1))
        ctx.addFile(out)
        await ctx.runFfmpeg(buildUnitShotArgs(videoUrl, {
          startFrame: span.startFrame,
          endFrame: span.endFrame,
          fps,
          keepAudio,
          hasAudio: info.hasAudio,
          dest: out,
        }))
        const durationSec = round3((span.endFrame - span.startFrame) / fps)
        files.push({
          path: out,
          kind: 'video',
          meta: { index: i + 1, startFrame: span.startFrame, endFrame: span.endFrame, durationSeconds: durationSec },
        })
        shotMeta.push({
          index: i + 1,
          path: out,
          startFrame: span.startFrame,
          endFrame: span.endFrame,
          startSeconds: round3(span.startFrame / fps),
          endSeconds: round3(span.endFrame / fps),
          durationSeconds: durationSec,
          trimmedEdgeGlitch: false,
          pieceCount: 1,
        })
      }
      return {
        files,
        result: {
          splitMode: 'proportional-fallback',
          fps: round3(fps),
          totalFrames: totalFallbackFrames,
          effectiveFrames: totalFallbackFrames,
          detectedCuts: [],
          shots: shotMeta,
          segmentCount: files.length,
          degraded: ['analysis-frame-cap'],
        },
      }
    }
    analysisFps = downFps
    degraded.push('analysis-fps-downsampled')
  }

  const maxFrames = trimToSeconds !== null
    ? Math.min(maxBudgetFrames, Math.max(shots.length * 4, Math.round(trimToSeconds * analysisFps)))
    : maxBudgetFrames

  const frames = await decodeSmallFrames(videoUrl, {
    width,
    height,
    ...(analysisFps !== fps ? { fps: analysisFps } : {}),
    durationSeconds,
    maxFrames,
    pixFmt: 'rgb24',
  }, ctx)

  const effectiveAnalysisFrames = frames.length
  const totalFrames = info.nbFrames > 0 ? info.nbFrames : Math.round(effectiveAnalysisFrames * (fps / analysisFps))
  if (effectiveAnalysisFrames < shots.length) {
    throw new VideoError('video-unit-split-failed', `decoded only ${effectiveAnalysisFrames} frames for ${shots.length} shots`)
  }
  const frameScale = fps / analysisFps
  const mapToSrc = (f) => Math.round(f * frameScale)
  const effectiveSrcFrames = analysisFps === fps
    ? effectiveAnalysisFrames
    : Math.max(shots.length, Math.min(totalFrames, mapToSrc(effectiveAnalysisFrames)))

  const { refMid, refDur } = resolvePlannedWeights(shots)
  const rawCuts = findUnitCuts(frames, width, height, analysisFps, shots.length - 1, { minCutGapSeconds })
  const cuts = analysisFps === fps
    ? rawCuts
    : rawCuts.map((c) => ({ ...c, frame: mapToSrc(c.frame) }))
  let splitMode = 'pixel-cuts'
  let spans = null

  if (rawCuts.length >= shots.length - 1) {
    const bounds = [0, ...rawCuts.map((c) => c.frame), effectiveAnalysisFrames]
    /** @type {Array<[number, number]>} */
    const pieces = []
    for (let i = 0; i < bounds.length - 1; i += 1) {
      if (bounds[i + 1] > bounds[i]) pieces.push([bounds[i], bounds[i + 1]])
    }
    if (pieces.length === shots.length) {
      spans = pieces.map(([startFrame, endFrame]) => ({
        startFrame: mapToSrc(startFrame),
        endFrame: endFrame === effectiveAnalysisFrames ? effectiveSrcFrames : mapToSrc(endFrame),
        trimmedEdgeGlitch: false,
        pieceCount: 1,
      }))
    } else if (pieces.length > shots.length) {
      const pieceVecs = pieces.map(([a, z]) => {
        const mid = Math.min(frames.length - 1, Math.floor((a + z) / 2))
        return computeStructVec(rgbToGray(frames[mid], width, height), width, height, 24)
      })
      const refVecs = []
      for (let i = 0; i < shots.length; i += 1) {
        if (!refLocalPaths[i]) {
          refVecs.push(null)
          continue
        }
        try {
          const refFrames = await decodeSmallFrames(refLocalPaths[i], {
            width,
            height,
            maxFrames: 1,
            pixFmt: 'rgb24',
          }, ctx)
          refVecs.push(refFrames[0] ? computeStructVec(rgbToGray(refFrames[0], width, height), width, height, 24) : null)
        } catch (error) {
          if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
            throw error
          }
          refVecs.push(null)
        }
      }
      const groups = groupUnitPieces(pieces, shots.length, refMid, refDur, refVecs, pieceVecs)
      if (groups) {
        const glitchFrames = Math.max(3, Math.round(glitchEdgeSeconds * analysisFps))
        spans = trimEdgeGlitches(groups, glitchFrames).map((sp) => ({
          ...sp,
          startFrame: mapToSrc(sp.startFrame),
          endFrame: sp.endFrame === effectiveAnalysisFrames ? effectiveSrcFrames : mapToSrc(sp.endFrame),
        }))
      }
    }
  }

  if (!spans) {
    if (fallback === 'none') {
      throw new VideoError(
        'video-unit-split-failed',
        `found only ${cuts.length} pixel cut(s) for ${shots.length} planned shots (need ${shots.length - 1})`,
      )
    }
    splitMode = 'proportional-fallback'
    degraded.push('insufficient-pixel-cuts')
    spans = buildProportionalSpans(effectiveSrcFrames, refDur)
  }

  const round3 = (v) => Math.round(v * 1000) / 1000
  const files = []
  const shotMeta = []
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]
    const out = join(ctx.dest, shotFilename(i + 1))
    ctx.addFile(out)
    await ctx.runFfmpeg(buildUnitShotArgs(videoUrl, {
      startFrame: span.startFrame,
      endFrame: span.endFrame,
      fps,
      keepAudio,
      hasAudio: info.hasAudio,
      dest: out,
    }))
    const startSec = round3(span.startFrame / fps)
    const endSec = round3(span.endFrame / fps)
    const durationSec = round3((span.endFrame - span.startFrame) / fps)
    files.push({
      path: out,
      kind: 'video',
      meta: { index: i + 1, startFrame: span.startFrame, endFrame: span.endFrame, durationSeconds: durationSec },
    })
    shotMeta.push({
      index: i + 1,
      path: out,
      startFrame: span.startFrame,
      endFrame: span.endFrame,
      startSeconds: startSec,
      endSeconds: endSec,
      durationSeconds: durationSec,
      trimmedEdgeGlitch: span.trimmedEdgeGlitch,
      pieceCount: span.pieceCount,
    })
  }

  return {
    files,
    result: {
      splitMode,
      fps: round3(fps),
      totalFrames,
      effectiveFrames: effectiveSrcFrames,
      detectedCuts: cuts,
      shots: shotMeta,
      segmentCount: files.length,
      degraded,
    },
  }
}
