import { mkdir, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'
import { probeVideoStream } from '../frame-analysis.js'
import * as forensics from './forensics.js'

export const slug = 'video_clean_region'
export const timeoutMs = 600_000
export const destKind = 'single'

const VALID_METHODS = new Set(['auto', 'delogo', 'blur'])
const MAX_REGIONS = 32

function round3(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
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

export function validateSafeLocalDestPath(rawPath, key) {
  if (typeof rawPath !== 'string') {
    throw new VideoError('video-invalid-input', `${key} must be a non-empty string path`)
  }
  const trimmed = rawPath.trim()
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} contains invalid control characters or is empty`)
  }
  if (trimmed.startsWith('-')) {
    throw new VideoError('video-invalid-input', `${key} must not start with '-'`)
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} must be a local file path, not a URI or protocol`)
  }
  if (!isAbsolute(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} must be an absolute local path`)
  }
  return trimmed
}

function normalizeBoxArray(region, idx) {
  let raw
  if (Array.isArray(region?.bbox) && region.bbox.length === 4) {
    raw = region.bbox
  } else if (region && typeof region === 'object' && 'x' in region && 'y' in region && 'w' in region && 'h' in region) {
    raw = [region.x, region.y, region.w, region.h]
  } else {
    throw new VideoError('video-invalid-input', `regions[${idx}] must provide bbox: [x, y, w, h] or { x, y, w, h }`)
  }
  const x = requireNumIn(raw[0], `regions[${idx}].x`, 0, 0.999)
  const y = requireNumIn(raw[1], `regions[${idx}].y`, 0, 0.999)
  const w = requireNumIn(raw[2], `regions[${idx}].w`, 0.001, 1)
  const h = requireNumIn(raw[3], `regions[${idx}].h`, 0.001, 1)
  if (x + w > 1.001 || y + h > 1.001) {
    throw new VideoError('video-invalid-input', `regions[${idx}] exceeds normalized [0, 1] bounds`)
  }
  const cw = Math.min(w, 1 - x)
  const ch = Math.min(h, 1 - y)
  if (cw < 0.001 || ch < 0.001) {
    throw new VideoError('video-invalid-input', `regions[${idx}] width/height must remain >= 0.001 within frame bounds`)
  }
  const out = {
    bbox: [x, y, cw, ch],
    kind: typeof region.kind === 'string'
      ? region.kind
      : (typeof region.kindHint === 'string' ? region.kindHint : 'overlay'),
    sub: Boolean(region.sub || region.kind === 'subtitle' || region.kindHint === 'subtitle_band'),
  }
  const hasT0 = region.t0 !== undefined && region.t0 !== null
  const hasT1 = region.t1 !== undefined && region.t1 !== null
  if (hasT0 !== hasT1) {
    throw new VideoError('video-invalid-input', `regions[${idx}] must specify both t0 and t1 or neither`)
  }
  if (hasT0 && hasT1) {
    const t0 = requireNumIn(region.t0, `regions[${idx}].t0`, 0, 86400)
    const t1 = requireNumIn(region.t1, `regions[${idx}].t1`, 0.001, 86400)
    if (t1 <= t0) {
      throw new VideoError('video-invalid-input', `regions[${idx}] requires t1 > t0`)
    }
    out.t0 = t0
    out.t1 = t1
  }
  return out
}

export function validate(input) {
  const hasVideo = Boolean(String(input?.videoUrl || '').trim())
  const hasImage = Boolean(String(input?.imageUrl || '').trim())
  if (hasVideo === hasImage) {
    throw new VideoError('video-invalid-input', 'video_clean_region requires exactly one of videoUrl or imageUrl')
  }
  const method = input?.method ?? 'auto'
  if (!VALID_METHODS.has(method)) {
    throw new VideoError('video-invalid-input', 'method must be "auto", "delogo", or "blur"')
  }
  if (input?.regions === undefined || input?.regions === null || input?.regions === 'auto') {
    if (hasImage) {
      throw new VideoError('video-invalid-input', 'imageUrl requires explicit regions array (1..32)')
    }
  } else if (Array.isArray(input.regions)) {
    if (input.regions.length < 1 || input.regions.length > MAX_REGIONS) {
      throw new VideoError('video-invalid-input', `regions array must contain 1..${MAX_REGIONS} entries`)
    }
    for (let i = 0; i < input.regions.length; i += 1) {
      normalizeBoxArray(input.regions[i], i)
    }
  } else {
    throw new VideoError('video-invalid-input', 'regions must be "auto" or an array of 1..32 region objects')
  }
  if (input?.padFraction !== undefined && input?.padFraction !== null) {
    requireNumIn(input.padFraction, 'padFraction', 0, 0.1)
  }
  if (input?.timePadSeconds !== undefined && input?.timePadSeconds !== null) {
    requireNumIn(input.timePadSeconds, 'timePadSeconds', 0, 2)
  }
  if (input?.subtitleHoldSeconds !== undefined && input?.subtitleHoldSeconds !== null) {
    requireNumIn(input.subtitleHoldSeconds, 'subtitleHoldSeconds', 0, 5)
  }
  if (input?.previewDest !== undefined && input?.previewDest !== null && input?.previewDest !== '') {
    validateSafeLocalDestPath(input.previewDest, 'previewDest')
  }
  if (input?.previewTimeSeconds !== undefined && input?.previewTimeSeconds !== null) {
    requireNumIn(input.previewTimeSeconds, 'previewTimeSeconds', 0, 86400)
  }
  if (input?.maxAnalysisSeconds !== undefined && input?.maxAnalysisSeconds !== null) {
    requireNumIn(input.maxAnalysisSeconds, 'maxAnalysisSeconds', 1, 600)
  }
}

/**
 * Apply subtitle-band hold extension (up to `subtitleHoldSeconds`, stopping at next line in same band)
 * and symmetric `timePadSeconds` window padding.
 */
export function expandRegionTimings(regions, { timePadSeconds = 0.25, subtitleHoldSeconds = 0.8, duration = 0 } = {}) {
  const timed = regions.map((r) => ({ ...r }))
  const subs = timed.filter((r) => r.sub && Number.isFinite(r.t0) && Number.isFinite(r.t1))
  const cy = (r) => r.bbox[1] + r.bbox[3] / 2
  for (const s of subs) {
    const later = subs
      .filter((other) => other.t0 > s.t0 + 0.05 && Math.abs(cy(other) - cy(s)) < 0.06)
      .map((other) => other.t0)
    const held = later.length > 0
      ? Math.min(s.t1 + subtitleHoldSeconds, Math.max(s.t1, Math.min(...later)))
      : s.t1 + subtitleHoldSeconds
    s.t1 = duration > 0 ? Math.min(duration, held) : held
  }
  return timed.map((r) => {
    if (!Number.isFinite(r.t0) || !Number.isFinite(r.t1)) return r
    const t0 = Math.max(0, r.t0 - timePadSeconds)
    const rawT1 = r.t1 + timePadSeconds
    const t1 = duration > 0 ? Math.min(duration, rawT1) : rawT1
    return { ...r, t0: round3(t0), t1: round3(Math.max(t0 + 0.02, t1)) }
  })
}

/**
 * Convert normalized overlay boxes to clamped pixel rectangles and select `delogo` vs `boxblur`.
 */
export function resolvePixelRegions(regions, frameWidth, frameHeight, { padFraction = 0.012, method = 'auto' } = {}) {
  const wFrame = Math.max(16, Math.round(frameWidth))
  const hFrame = Math.max(16, Math.round(frameHeight))
  const degraded = []
  const resolved = []

  for (const r of regions) {
    const [nx, ny, nw, nh] = r.bbox
    const px0 = clamp(Math.floor((nx - padFraction) * wFrame), 0, wFrame - 4)
    const py0 = clamp(Math.floor((ny - padFraction) * hFrame), 0, hFrame - 4)
    const px1 = clamp(Math.ceil((nx + nw + padFraction) * wFrame), px0 + 4, wFrame)
    const py1 = clamp(Math.ceil((ny + nh + padFraction) * hFrame), py0 + 4, hFrame)
    let x = px0
    let y = py0
    let w = px1 - px0
    let h = py1 - py0

    const fitsDelogo = x >= 2 && y >= 2 && x + w <= wFrame - 2 && y + h <= hFrame - 2
    let useMethod = 'blur'
    if (method === 'blur') {
      useMethod = 'blur'
    } else if (method === 'delogo') {
      if (fitsDelogo) {
        useMethod = 'delogo'
      } else {
        const insetX = Math.max(2, x)
        const insetY = Math.max(2, y)
        const insetW = Math.min(wFrame - 2 - insetX, w - (insetX - x))
        const insetH = Math.min(hFrame - 2 - insetY, h - (insetY - y))
        if (insetW >= 4 && insetH >= 4) {
          x = insetX
          y = insetY
          w = insetW
          h = insetH
          useMethod = 'delogo'
        } else {
          useMethod = 'blur'
          if (!degraded.includes('delogo-border-fallback')) degraded.push('delogo-border-fallback')
        }
      }
    } else {
      useMethod = fitsDelogo ? 'delogo' : 'blur'
    }

    resolved.push({
      x,
      y,
      w,
      h,
      method: useMethod,
      kind: r.kind || 'overlay',
      ...(Number.isFinite(r.t0) && Number.isFinite(r.t1) ? { t0: r.t0, t1: r.t1 } : {}),
    })
  }
  return { resolved, degraded }
}

/**
 * Build an FFmpeg `-filter_complex` graph that erases the resolved pixel rectangles.
 * Uses `delogo` when interior margins allow, otherwise `split+crop+boxblur+overlay`.
 */
export function buildCleanFilterComplex(resolvedRegions, { isImage = false } = {}) {
  const chains = []
  let cur = '0:v'
  for (let i = 0; i < resolvedRegions.length; i += 1) {
    const r = resolvedRegions[i]
    const next = i === resolvedRegions.length - 1 ? 'vout' : `v${i}`
    const enable = !isImage && Number.isFinite(r.t0) && Number.isFinite(r.t1)
      ? `:enable='between(t,${r.t0.toFixed(3)},${r.t1.toFixed(3)})'`
      : ''
    if (r.method === 'delogo') {
      const delogo = `delogo=x=${r.x}:y=${r.y}:w=${r.w}:h=${r.h}${enable}`
      chains.push(`[${cur}]${delogo}[${next}]`)
    } else {
      const minSide = Math.min(r.w, r.h)
      const lumaR = Math.max(1, Math.min(12, Math.floor(minSide / 2) - 1))
      const chromaR = Math.max(0, Math.min(6, Math.floor(minSide / 4) - 1))
      const b0 = `cb${i}a`
      const b1 = `cb${i}b`
      const bl = `cb${i}l`
      chains.push(`[${cur}]split[${b0}][${b1}]`)
      chains.push(`[${b1}]crop=${r.w}:${r.h}:${r.x}:${r.y},boxblur=${lumaR}:2:${chromaR}:2[${bl}]`)
      chains.push(`[${b0}][${bl}]overlay=${r.x}:${r.y}${enable}[${next}]`)
    }
    cur = next
  }
  return chains.join(';')
}

/**
 * Build FFmpeg CLI arguments for cleaning regions on a video or single image.
 */
export function buildCleanArgs(inputPath, destPath, resolvedRegions, { isImage = false, hasAudio = false, keepAudio = true } = {}) {
  const args = ['-i', String(inputPath)]
  const isJpeg = isImage && /\.jpe?g$/i.test(String(destPath))
  if (resolvedRegions.length > 0) {
    const fc = buildCleanFilterComplex(resolvedRegions, { isImage })
    if (isJpeg) {
      args.push('-filter_complex', `${fc};[vout]format=yuvj420p[vjpg]`, '-map', '[vjpg]')
    } else {
      args.push('-filter_complex', fc, '-map', '[vout]')
    }
  } else {
    args.push('-map', '0:v:0')
    if (isJpeg) args.push('-vf', 'format=yuvj420p')
  }
  if (isImage) {
    args.push('-frames:v', '1', '-q:v', '2', String(destPath))
    return args
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p')
  if (keepAudio && hasAudio) {
    args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k')
  } else {
    args.push('-an')
  }
  args.push('-movflags', '+faststart', String(destPath))
  return args
}

/**
 * Execute overlay/watermark/subtitle region cleaning.
 */
export async function execute(input, ctx) {
  validate(input)
  const isImage = Boolean(String(input?.imageUrl || '').trim())
  const sourceRaw = isImage ? input.imageUrl : input.videoUrl
  const sourcePath = await resolveInputPath(sourceRaw, 'clean-region-input', ctx)

  const previewDestRaw = typeof input?.previewDest === 'string' && input.previewDest.trim()
    ? validateSafeLocalDestPath(input.previewDest, 'previewDest')
    : ''
  if (previewDestRaw && resolve(previewDestRaw) === resolve(ctx.dest)) {
    throw new VideoError('video-invalid-input', 'previewDest must differ from dest')
  }
  if (previewDestRaw && resolve(previewDestRaw) === resolve(sourcePath)) {
    throw new VideoError('video-invalid-input', 'previewDest must differ from source input')
  }

  const stream = await probeVideoStream(sourcePath, ctx)
  const width = stream.width || 640
  const height = stream.height || 360
  const duration = isImage ? 0 : (stream.duration || 0)

  const degraded = []
  let rawRegions = []
  if (Array.isArray(input?.regions)) {
    rawRegions = input.regions.map((r, idx) => normalizeBoxArray(r, idx))
  } else {
    const fOut = await forensics.execute({
      videoUrl: sourcePath,
      detectOverlays: true,
      classifyTransitions: false,
      ...(input?.maxAnalysisSeconds !== undefined ? { maxAnalysisSeconds: input.maxAnalysisSeconds } : {}),
    }, ctx)
    const overlays = Array.isArray(fOut?.result?.persistentOverlays) ? fOut.result.persistentOverlays : []
    rawRegions = overlays.map((ov, idx) => normalizeBoxArray({
      bbox: ov.bbox,
      kind: ov.kindHint || 'static_overlay',
      sub: ov.kindHint === 'subtitle_band',
    }, idx))
    if (Array.isArray(fOut?.result?.degraded)) {
      for (const d of fOut.result.degraded) {
        if (!degraded.includes(d)) degraded.push(d)
      }
    }
  }

  const timedRegions = isImage
    ? rawRegions
    : expandRegionTimings(rawRegions, {
      timePadSeconds: input?.timePadSeconds ?? 0.25,
      subtitleHoldSeconds: input?.subtitleHoldSeconds ?? 0.8,
      duration,
    })

  const { resolved, degraded: regionDegraded } = resolvePixelRegions(timedRegions, width, height, {
    padFraction: input?.padFraction ?? 0.012,
    method: input?.method ?? 'auto',
  })
  for (const d of regionDegraded) {
    if (!degraded.includes(d)) degraded.push(d)
  }
  if (resolved.length === 0 && !degraded.includes('no-overlays-detected')) {
    degraded.push('no-overlays-detected')
  }

  const keepAudio = !isImage && input?.keepAudio !== false
  ctx.addFile(ctx.dest)
  await ctx.runFfmpeg(buildCleanArgs(sourcePath, ctx.dest, resolved, {
    isImage,
    hasAudio: stream.hasAudio,
    keepAudio,
  }))

  let previewPath = null
  if (previewDestRaw) {
    await mkdir(dirname(previewDestRaw), { recursive: true })
    const previewArgs = []
    if (isImage) {
      previewArgs.push('-i', String(sourcePath), '-i', String(ctx.dest))
    } else {
      const previewTime = input?.previewTimeSeconds !== undefined && input?.previewTimeSeconds !== null
        ? Math.min(Number(input.previewTimeSeconds), Math.max(0, duration - 0.1))
        : Math.max(0, duration * 0.5)
      previewArgs.push(
        '-ss', String(round3(previewTime)),
        '-i', String(sourcePath),
        '-ss', String(round3(previewTime)),
        '-i', String(ctx.dest),
      )
    }
    previewArgs.push(
      '-filter_complex', '[0:v]scale=480:-2[l];[1:v]scale=480:-2[r];[l][r]hstack=inputs=2,format=yuvj420p[p]',
      '-map', '[p]',
      '-frames:v', '1',
      '-q:v', '2',
      previewDestRaw,
    )
    try {
      await ctx.runFfmpeg(previewArgs)
      previewPath = previewDestRaw
    } catch (error) {
      await unlink(previewDestRaw).catch(() => {})
      if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
        throw error
      }
      degraded.push('preview-render-failed')
    }
  }

  const methodsUsed = [...new Set(resolved.map((r) => r.method))]
  const files = [{
    path: ctx.dest,
    kind: isImage ? 'image' : 'video',
    meta: {
      cleanedRegionCount: resolved.length,
      methodsUsed,
    },
  }]
  if (previewPath) {
    files.push({ path: previewPath, kind: 'image', meta: { role: 'preview' } })
  }

  return {
    files,
    result: {
      sourceKind: isImage ? 'image' : 'video',
      width,
      height,
      duration: round3(duration),
      regionCount: resolved.length,
      cleanedRegions: resolved,
      methodsUsed,
      audioPreserved: keepAudio && stream.hasAudio,
      ...(previewPath ? { previewPath } : {}),
      degraded,
    },
  }
}
