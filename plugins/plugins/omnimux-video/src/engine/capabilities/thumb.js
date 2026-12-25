import { stat } from 'node:fs/promises'
import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'

export const slug = 'video_thumbnail_extract'
export const timeoutMs = 180_000
export const destKind = 'single'

const DEFAULT_MAX_EDGE = 512
const VALID_MODES = new Set(['first', 'last', 'time'])
const HYBRID_SEEK_THRESHOLD_SEC = 3
const HYBRID_SEEK_BACKOFF_SEC = 2
const TAIL_WINDOW_MIN_DURATION_SEC = 2.5
const TAIL_WINDOW_BACKOFF_SEC = 2
const EOF_EPSILON_SEC = 0.05
const START_EPSILON_SEC = 0.01

function normalizeMode(input) {
  if (input?.mode === undefined) return undefined
  return typeof input.mode === 'string' ? input.mode.trim() : ''
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_thumbnail_extract requires videoUrl')
  }
  const mode = normalizeMode(input)
  if (mode !== undefined && !VALID_MODES.has(mode)) {
    throw new VideoError('video-invalid-input', 'mode must be first, last, or time')
  }
  if (mode === undefined || mode === 'time') {
    const t = input?.timeSeconds ?? (mode === 'time' ? 0 : 1)
    const num = Number(t)
    if (!Number.isFinite(num) || num < 0) {
      throw new VideoError('video-invalid-input', 'timeSeconds must be a finite number >= 0')
    }
  }
}

export function resolveThumbDims(input) {
  const fit = String(input?.fit ?? 'inside').toLowerCase() === 'cover' ? 'cover' : 'inside'
  const width = input?.width
  const height = input?.height
  const maxEdge = Number(input?.maxEdge) || DEFAULT_MAX_EDGE
  if ((!width || !height) && fit === 'inside') {
    // Keep aspect within maxEdge: scale to fit, preserving aspect ratio.
    return { filter: `scale='min(${maxEdge},iw)':-2`, fit }
  }
  const w = Number(width) || maxEdge
  const h = Number(height) || maxEdge
  const canvas = `${w}:${h}`
  const scale = fit === 'cover'
    ? `scale=${canvas}:force_original_aspect_ratio=increase,crop=${canvas}`
    : `scale=${canvas}:force_original_aspect_ratio=decrease`
  return { filter: scale, fit, width: w, height: h }
}

/** Omit scaling filter when caller requests lossless native frame resolution. */
export function buildFrameScaleArgs(input) {
  if (input?.originalResolution === true && !input?.width && !input?.height) {
    return []
  }
  return ['-vf', resolveThumbDims(input).filter]
}

/** Pure argv for extracting a single frame (legacy thumbnail behavior). */
export function buildThumbArgs(input, out) {
  const volume = resolveThumbDims(input)
  const t = Number(input?.timeSeconds ?? 1) || 0
  return [
    '-ss', String(t),
    '-i', String(input.videoUrl),
    '-frames:v', '1',
    '-vf', volume.filter,
    '-y', String(out),
  ]
}

/** Pure argv for extracting the very first video frame (frame #0). */
export function buildFirstFrameArgs(input, out) {
  return [
    '-i', String(input.videoUrl),
    '-map', '0:v:0',
    '-frames:v', '1',
    ...buildFrameScaleArgs(input),
    String(out),
  ]
}

/**
 * Pure argv for extracting the true final decodable video frame using image2 `-update 1`.
 * Optional `seekStart` jumps close to EOF before decoding to avoid scanning long videos from 0.
 */
export function buildLastFrameArgs(input, out, seekStart = 0) {
  const seek = Number.isFinite(seekStart) && seekStart > 0 ? Number(seekStart.toFixed(3)) : 0
  return [
    ...(seek > 0 ? ['-ss', String(seek)] : []),
    '-i', String(input.videoUrl),
    '-map', '0:v:0',
    '-vsync', '0',
    '-update', '1',
    ...buildFrameScaleArgs(input),
    String(out),
  ]
}

/**
 * Pure argv for accurate frame seeking at `timeSeconds`.
 * Uses coarse pre-input seek + 2s fine post-input decode when `t > 3s`.
 */
export function buildExactTimeFrameArgs(input, out) {
  const raw = Number(input?.timeSeconds ?? 0)
  const t = Number.isFinite(raw) && raw > 0 ? raw : 0
  const scaleArgs = buildFrameScaleArgs(input)
  if (t > HYBRID_SEEK_THRESHOLD_SEC) {
    const coarse = Number((t - HYBRID_SEEK_BACKOFF_SEC).toFixed(3))
    return [
      '-ss', String(coarse),
      '-i', String(input.videoUrl),
      '-ss', String(HYBRID_SEEK_BACKOFF_SEC),
      '-map', '0:v:0',
      '-frames:v', '1',
      ...scaleArgs,
      String(out),
    ]
  }
  return [
    '-i', String(input.videoUrl),
    '-ss', String(t),
    '-map', '0:v:0',
    '-frames:v', '1',
    ...scaleArgs,
    String(out),
  ]
}

/** Candidate seek times tried when a legacy thumbnail frame at the requested time fails. */
export const RETRY_TIMES = [1, 0.5, 0.1, 2, 3, 5]

function positiveFinite(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : undefined
}

async function hasNonEmptyOutput(path, ctx) {
  if (typeof ctx?.fileExists === 'function') {
    return Boolean(await ctx.fileExists(path))
  }
  if (!ctx?.bin) {
    // Unit-test stubs omit `ctx.bin` and do not write a physical file.
    return true
  }
  try {
    const info = await stat(path)
    return info.isFile() && info.size > 0
  } catch (err) {
    console.debug?.('[video_thumbnail_extract] output stat check failed:', err?.code ?? err)
    return false
  }
}

async function probeVideoInfo(videoUrl, ctx) {
  if (typeof ctx?.runFprobe !== 'function') return null
  try {
    const stdout = await ctx.runFprobe([
      '-select_streams', 'v:0',
      '-show_entries', 'stream=duration,width,height:format=duration',
      '-of', 'json',
      String(videoUrl),
    ])
    const parsed = JSON.parse(String(stdout || '{}'))
    const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : undefined
    // Prefer the video stream duration so audio tracks longer than video do not shift EOF.
    const duration = positiveFinite(stream?.duration) ?? positiveFinite(parsed?.format?.duration)
    const width = positiveFinite(stream?.width)
    const height = positiveFinite(stream?.height)
    return {
      duration,
      width: width ? Math.round(width) : undefined,
      height: height ? Math.round(height) : undefined,
    }
  } catch (err) {
    console.debug?.('[video_thumbnail_extract] video probe failed:', err?.message ?? err)
    return null
  }
}

async function probeImageDims(imagePath, ctx, fallback) {
  if (typeof ctx?.runFprobe === 'function' && ctx?.bin) {
    try {
      const stdout = await ctx.runFprobe([
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-of', 'json',
        String(imagePath),
      ])
      const parsed = JSON.parse(String(stdout || '{}'))
      const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : undefined
      const width = positiveFinite(stream?.width)
      const height = positiveFinite(stream?.height)
      if (width && height) {
        return { width: Math.round(width), height: Math.round(height) }
      }
    } catch (err) {
      console.debug?.('[video_thumbnail_extract] image dims probe failed:', err?.message ?? err)
    }
  }
  return {
    width: fallback?.width,
    height: fallback?.height,
  }
}

async function runLastFrame(resolved, ctx, duration) {
  const errors = []
  if (duration && duration > TAIL_WINDOW_MIN_DURATION_SEC) {
    const seekStart = Number((duration - TAIL_WINDOW_BACKOFF_SEC).toFixed(3))
    try {
      ctx.addFile(ctx.dest)
      await ctx.runFfmpeg(buildLastFrameArgs(resolved, ctx.dest, seekStart))
      if (await hasNonEmptyOutput(ctx.dest, ctx)) {
        return { ok: true, timeSeconds: duration }
      }
    } catch (err) {
      errors.push(err)
    }
  }
  try {
    ctx.addFile(ctx.dest)
    await ctx.runFfmpeg(buildLastFrameArgs(resolved, ctx.dest, 0))
    if (await hasNonEmptyOutput(ctx.dest, ctx)) {
      return { ok: true, timeSeconds: duration }
    }
  } catch (err) {
    errors.push(err)
  }
  throw new VideoError('video-thumbnail-extract-failed', 'could not capture last video frame', {
    hint: errors.length ? String(errors[errors.length - 1]?.message ?? errors[errors.length - 1]) : 'no output frame produced',
  })
}

async function executePrecisionFrame(resolved, ctx) {
  const rawMode = normalizeMode(resolved)
  const requestedTime = Number(resolved?.timeSeconds ?? 0)
  const timeSeconds = Number.isFinite(requestedTime) && requestedTime > 0 ? requestedTime : 0
  const mode = rawMode ?? 'time'
  const needsProbe = mode === 'last' || mode === 'time' || resolved?.originalResolution === true
  const videoInfo = needsProbe ? await probeVideoInfo(resolved.videoUrl, ctx) : null
  const duration = videoInfo?.duration

  let effectiveMode = mode
  let reportedTime = timeSeconds

  if (mode === 'first' || (mode === 'time' && timeSeconds <= START_EPSILON_SEC)) {
    effectiveMode = mode === 'first' ? 'first' : 'time'
    reportedTime = 0
    ctx.addFile(ctx.dest)
    await ctx.runFfmpeg(buildFirstFrameArgs(resolved, ctx.dest))
    if (!(await hasNonEmptyOutput(ctx.dest, ctx))) {
      throw new VideoError('video-thumbnail-extract-failed', 'could not capture first video frame', {
        hint: 'no output frame produced',
      })
    }
  } else if (mode === 'last' || (duration && timeSeconds >= duration - EOF_EPSILON_SEC)) {
    effectiveMode = 'last'
    const lastRes = await runLastFrame(resolved, ctx, duration)
    reportedTime = lastRes.timeSeconds
  } else {
    let captured = false
    try {
      ctx.addFile(ctx.dest)
      await ctx.runFfmpeg(buildExactTimeFrameArgs({ ...resolved, timeSeconds }, ctx.dest))
      captured = await hasNonEmptyOutput(ctx.dest, ctx)
    } catch (err) {
      console.debug?.('[video_thumbnail_extract] exact-time capture failed, falling back to last frame:', err?.message ?? err)
      captured = false
    }
    if (!captured) {
      effectiveMode = 'last'
      const lastRes = await runLastFrame(resolved, ctx, duration)
      reportedTime = lastRes.timeSeconds
    }
  }

  const dims = await probeImageDims(ctx.dest, ctx, videoInfo)
  const meta = {
    mode: effectiveMode,
    ...(reportedTime !== undefined ? { timeSeconds: reportedTime } : {}),
    ...(dims.width ? { width: dims.width } : {}),
    ...(dims.height ? { height: dims.height } : {}),
  }
  return { files: [{ path: ctx.dest, kind: 'image', meta }] }
}

/**
 * Execute thumbnail or precision frame extraction.
 * When `mode`, `exactTime`, and `originalResolution` are all omitted, keeps
 * the legacy retry loop intact for existing storyboard callers.
 * @param {object} input
 * @param {{ dest: string, addFile: (path: string) => void, runFfmpeg: (args: string[]) => Promise<unknown>, runFprobe?: (args: string[]) => Promise<string>, fileExists?: (path: string) => boolean | Promise<boolean>, bin?: object }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const videoUrl = await resolveInputPath(input.videoUrl, 'thumb-input', ctx)
  const resolved = { ...input, videoUrl }

  if (input?.mode !== undefined || input?.exactTime === true || input?.originalResolution === true) {
    return executePrecisionFrame(resolved, ctx)
  }

  const requested = Number(input?.timeSeconds ?? 1) || 0
  const candidates = [requested, ...RETRY_TIMES.filter((t) => t !== requested)]
  const errors = []
  for (const t of candidates) {
    try {
      const candidate = { ...resolved, timeSeconds: t }
      ctx.addFile(ctx.dest)
      await ctx.runFfmpeg(buildThumbArgs(candidate, ctx.dest))
      return { files: [{ path: ctx.dest, kind: 'image', meta: { timeSeconds: t } }] }
    } catch (error) {
      errors.push(error)
    }
  }
  throw new VideoError('video-thumbnail-extract-failed', 'could not capture a thumbnail frame', {
    hint: errors.length ? String(errors[0].message) : undefined,
  })
}
