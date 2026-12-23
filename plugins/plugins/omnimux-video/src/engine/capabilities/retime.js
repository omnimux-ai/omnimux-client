import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeBlockMotionCurve,
  computeWarpMap,
  decodeSmallFrames,
  probeVideoStream,
} from '../frame-analysis.js'

export const slug = 'video_retime'
export const timeoutMs = 900_000
export const destKind = 'single'

const VALID_MODES = new Set(['smooth', 'even', 'trim', 'warp', 'still_motion'])

function isFiniteIn(val, min, max) {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max
}

function even(n) {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

export function validate(input) {
  const hasVideo = Boolean(String(input?.videoUrl || '').trim())
  const hasImage = Boolean(String(input?.imageUrl || '').trim())
  if (hasVideo === hasImage) {
    throw new VideoError('video-invalid-input', 'video_retime requires exactly one of videoUrl or imageUrl')
  }
  const hasTargetSec = input?.targetDurationSeconds !== undefined && input?.targetDurationSeconds !== null
  const hasTargetFrames = input?.targetFrames !== undefined && input?.targetFrames !== null
  if (!hasTargetSec && !hasTargetFrames) {
    throw new VideoError('video-invalid-input', 'video_retime requires targetDurationSeconds or targetFrames')
  }
  if (hasTargetSec) {
    const v = Number(input.targetDurationSeconds)
    if (!Number.isFinite(v) || v <= 0 || v > 600) {
      throw new VideoError('video-invalid-input', 'targetDurationSeconds must be finite in (0, 600]')
    }
  }
  if (hasTargetFrames) {
    const v = Number(input.targetFrames)
    if (!Number.isInteger(v) || v < 1 || v > 18000) {
      throw new VideoError('video-invalid-input', 'targetFrames must be an integer in [1, 18000]')
    }
  }
  const mode = input?.mode ?? (hasImage ? 'still_motion' : 'smooth')
  if (!VALID_MODES.has(mode)) {
    throw new VideoError('video-invalid-input', `mode must be one of ${[...VALID_MODES].join(', ')}`)
  }
  if (mode === 'warp' && (!hasVideo || !String(input?.refVideoUrl || '').trim())) {
    throw new VideoError('video-invalid-input', 'mode="warp" requires both videoUrl and refVideoUrl')
  }
  if (mode === 'still_motion' && !hasImage) {
    throw new VideoError('video-invalid-input', 'mode="still_motion" requires imageUrl')
  }
  if (hasImage && mode !== 'still_motion') {
    throw new VideoError('video-invalid-input', 'imageUrl only supports mode="still_motion"')
  }
  for (const [key, min, max] of [
    ['fps', 1, 120],
    ['maxSpeedup', 1, 8],
    ['maxSlowdown', 1, 4],
    ['zoomPerSecond', -0.5, 0.5],
    ['panXPerSecond', -0.5, 0.5],
    ['panYPerSecond', -0.5, 0.5],
  ]) {
    if (input?.[key] !== undefined && input?.[key] !== null && !isFiniteIn(Number(input[key]), min, max)) {
      throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
    }
  }
  for (const key of ['width', 'height']) {
    if (input?.[key] !== undefined && input?.[key] !== null) {
      const v = Number(input[key])
      if (!Number.isFinite(v) || v < 16 || v > 7680) {
        throw new VideoError('video-invalid-input', `${key} must be finite in [16, 7680]`)
      }
    }
  }
  if (input?.refStartSeconds !== undefined && input?.refStartSeconds !== null) {
    const v = Number(input.refStartSeconds)
    if (!Number.isFinite(v) || v < 0) {
      throw new VideoError('video-invalid-input', 'refStartSeconds must be finite >= 0')
    }
  }
  if (input?.refDurationSeconds !== undefined && input?.refDurationSeconds !== null) {
    const v = Number(input.refDurationSeconds)
    if (!Number.isFinite(v) || v <= 0) {
      throw new VideoError('video-invalid-input', 'refDurationSeconds must be finite > 0')
    }
  }
  for (const key of ['seamTrimHeadFrames', 'seamTrimTailFrames']) {
    if (input?.[key] !== undefined && input?.[key] !== null) {
      const v = Number(input[key])
      if (!Number.isInteger(v) || v < 0) {
        throw new VideoError('video-invalid-input', `${key} must be an integer >= 0`)
      }
    }
  }
}

/**
 * Chain FFmpeg `atempo` filters (each stage strictly within [0.5, 2.0]).
 * @param {number} speed
 * @returns {string}
 */
export function buildAtempoFilter(speed) {
  let rem = Number.isFinite(speed) && speed > 0 ? speed : 1.0
  const stages = []
  while (rem > 2.0) {
    stages.push(2.0)
    rem /= 2.0
  }
  while (rem < 0.5) {
    stages.push(0.5)
    rem /= 0.5
  }
  stages.push(rem)
  return stages.map((s) => `atempo=${s.toFixed(6)}`).join(',')
}

/**
 * Decide effective playback speed and mode for video retiming.
 * @param {{
 *   clipSeconds: number,
 *   targetSeconds: number,
 *   mode?: string,
 *   bookend?: boolean,
 *   maxSpeedup?: number,
 *   maxSlowdown?: number,
 * }} opts
 */
export function resolveFitSpeed({
  clipSeconds,
  targetSeconds,
  mode = 'smooth',
  bookend = true,
  maxSpeedup = 3.0,
  maxSlowdown = 1.25,
}) {
  if (clipSeconds <= 0 || targetSeconds <= 0) {
    return { speed: 1.0, appliedMode: mode === 'trim' ? 'trimmed' : mode }
  }
  if (mode === 'trim' || (bookend === false && clipSeconds > targetSeconds * 1.35)) {
    return { speed: 1.0, appliedMode: 'trimmed' }
  }
  if (mode === 'smooth' && targetSeconds > clipSeconds) {
    const minSpeed = 1 / Math.max(maxSlowdown, 1.65)
    return { speed: Math.max(minSpeed, clipSeconds / targetSeconds), appliedMode: 'smooth' }
  }
  const clamped = Math.max(1 / maxSlowdown, Math.min(maxSpeedup, clipSeconds / targetSeconds))
  return { speed: clamped, appliedMode: mode === 'smooth' ? 'smooth' : 'even' }
}

/**
 * Pure argv for frame-exact video retiming (smooth blend or plain fps resample).
 */
export function buildVideoRetimeArgs(videoPath, {
  headSeconds = 0,
  effectiveClipSeconds,
  speed = 1.0,
  width,
  height,
  fps,
  targetFrames,
  targetSeconds,
  useBlend = true,
  keepAudio = false,
  hasAudio = false,
  dest,
}) {
  const args = ['-i', String(videoPath)]
  const trimEnd = headSeconds + effectiveClipSeconds
  const vParts = []
  if (headSeconds > 0 || effectiveClipSeconds > 0) {
    vParts.push(`trim=start=${headSeconds.toFixed(6)}:end=${trimEnd.toFixed(6)}`, 'setpts=PTS-STARTPTS')
  }
  vParts.push(
    `setpts=PTS/${speed.toFixed(6)}`,
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'setsar=1',
  )
  const stopPad = (targetSeconds + 1).toFixed(3)
  if (useBlend) {
    vParts.push(`framerate=fps=${fps}:interp_start=0:interp_end=255:scene=100`, `tpad=stop_mode=clone:stop_duration=${stopPad}`)
  } else {
    vParts.push(`fps=${fps}`, `tpad=stop_mode=clone:stop_duration=${stopPad}`)
  }
  args.push('-vf', vParts.join(','))
  if (keepAudio && hasAudio) {
    const aParts = [
      `atrim=start=${headSeconds.toFixed(6)}:end=${trimEnd.toFixed(6)}`,
      'asetpts=PTS-STARTPTS',
      buildAtempoFilter(speed),
      `apad=pad_dur=${stopPad}`,
      `atrim=duration=${targetSeconds.toFixed(6)}`,
    ]
    args.push('-af', aParts.join(','), '-c:a', 'aac')
  } else {
    args.push('-an')
  }
  args.push(
    '-frames:v', String(targetFrames),
    '-r', String(fps),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    String(dest),
  )
  return args
}

/**
 * Pure argv for deterministic local Ken Burns motion from a single image (no `-loop 1`).
 */
export function buildStillMotionArgs(imagePath, {
  width,
  height,
  fps,
  targetFrames,
  zoomPerSecond = 0,
  panXPerSecond = 0,
  panYPerSecond = 0,
  dest,
}) {
  const duration = targetFrames / fps
  const oversampleW = even(Math.min(3840, width * 2))
  const oversampleH = even(Math.min(3840, height * 2))
  const zoomDelta = zoomPerSecond * duration
  const panNeed = Math.max(Math.abs(panXPerSecond), Math.abs(panYPerSecond)) * duration
  // Keep start/end zoom >= 1.0 and ensure enough margin for linear panning without hitting edge clamping.
  const endMargin = Math.min(10, 1.02 + panNeed * 2)
  const startZoom = Math.min(10, Math.max(endMargin, endMargin - zoomDelta))
  const endZoom = Math.min(10, Math.max(endMargin, startZoom + zoomDelta))
  const denom = Math.max(1, targetFrames - 1)
  const zStep = (endZoom - startZoom) / denom
  const maxPanFractionX = Math.max(0, (1 - 1 / Math.min(startZoom, endZoom)) * 0.5)
  const xSpan = Math.max(-maxPanFractionX * 2, Math.min(maxPanFractionX * 2, panXPerSecond * duration))
  const ySpan = Math.max(-maxPanFractionX * 2, Math.min(maxPanFractionX * 2, panYPerSecond * duration))
  const zExpr = `max(1.0,${startZoom.toFixed(5)}+(${zStep.toFixed(6)})*on)`
  const xExpr = `(iw-iw/zoom)/2+(${xSpan.toFixed(5)}*iw)*(on/${denom}-0.5)`
  const yExpr = `(ih-ih/zoom)/2+(${ySpan.toFixed(5)}*ih)*(on/${denom}-0.5)`
  const vf = [
    `scale=${oversampleW}:${oversampleH}:force_original_aspect_ratio=increase`,
    `crop=${oversampleW}:${oversampleH}`,
    `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${targetFrames}:s=${width}x${height}:fps=${fps}`,
    'setsar=1',
  ].join(',')

  return [
    '-i', String(imagePath),
    '-vf', vf,
    '-frames:v', String(targetFrames),
    '-r', String(fps),
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    String(dest),
  ]
}

function resolveTargetDims(input, srcInfo, fallback = { width: 720, height: 1280 }) {
  const hasW = input?.width !== undefined && input?.width !== null
  const hasH = input?.height !== undefined && input?.height !== null
  if (hasW && hasH) {
    return { width: even(Number(input.width)), height: even(Number(input.height)) }
  }
  const baseW = srcInfo?.width > 0 ? srcInfo.width : fallback.width
  const baseH = srcInfo?.height > 0 ? srcInfo.height : fallback.height
  if (hasW) {
    const w = even(Number(input.width))
    return { width: w, height: even((w * baseH) / baseW) }
  }
  if (hasH) {
    const h = even(Number(input.height))
    return { width: even((h * baseW) / baseH), height: h }
  }
  return { width: even(baseW), height: even(baseH) }
}

/**
 * Execute video retiming, seam trimming, motion-curve DTW warping, or local image Ken Burns motion.
 */
export async function execute(input, ctx) {
  validate(input)
  const round3 = (v) => Math.round(v * 1000) / 1000
  const round4 = (v) => Math.round(v * 10000) / 10000
  const degraded = []

  if (input.imageUrl) {
    const localImg = await resolveInputPath(input.imageUrl, 'retime-image', ctx)
    let imgInfo = { width: 0, height: 0 }
    try {
      imgInfo = await probeVideoStream(localImg, ctx)
    } catch {
      imgInfo = { width: 0, height: 0 }
    }
    const { width, height } = resolveTargetDims(input, imgInfo)
    const fps = Number(input.fps ?? 30)
    const targetFrames = input.targetFrames !== undefined && input.targetFrames !== null
      ? Number(input.targetFrames)
      : Math.max(1, Math.round(Number(input.targetDurationSeconds) * fps))
    if (!Number.isInteger(targetFrames) || targetFrames < 1 || targetFrames > 18000) {
      throw new VideoError('video-invalid-input', 'derived targetFrames must be an integer in [1, 18000]')
    }
    const zoomPerSecond = Number(input.zoomPerSecond ?? 0.03)
    const panXPerSecond = Number(input.panXPerSecond ?? 0)
    const panYPerSecond = Number(input.panYPerSecond ?? 0)

    ctx.addFile(ctx.dest)
    await ctx.runFfmpeg(buildStillMotionArgs(localImg, {
      width,
      height,
      fps,
      targetFrames,
      zoomPerSecond,
      panXPerSecond,
      panYPerSecond,
      dest: ctx.dest,
    }))
    const durationSeconds = round3(targetFrames / fps)
    return {
      files: [{ path: ctx.dest, kind: 'video', meta: { width, height, fps: round3(fps), frames: targetFrames, durationSeconds } }],
      result: {
        appliedMode: 'still_motion',
        width,
        height,
        fps: round3(fps),
        targetFrames,
        durationSeconds,
        speed: 1,
        degraded,
      },
    }
  }

  const localVideo = await resolveInputPath(input.videoUrl, 'retime-video', ctx)
  const localRef = input.refVideoUrl ? await resolveInputPath(input.refVideoUrl, 'retime-ref', ctx) : null
  const info = await probeVideoStream(localVideo, ctx)
  const srcFps = info.fps > 0 ? info.fps : 30
  const fps = input.fps !== undefined && input.fps !== null ? Number(input.fps) : Math.min(srcFps, 60)
  const { width, height } = resolveTargetDims(input, info)
  const seamHead = Number(input.seamTrimHeadFrames ?? 0)
  const seamTail = Number(input.seamTrimTailFrames ?? 0)
  const headSeconds = seamHead / srcFps
  const tailSeconds = seamTail / srcFps
  const effectiveClipSeconds = info.duration - headSeconds - tailSeconds
  if (!Number.isFinite(effectiveClipSeconds) || effectiveClipSeconds <= 0.04) {
    throw new VideoError('video-invalid-input', 'seam trim exceeds source video duration')
  }
  const targetFrames = input.targetFrames !== undefined && input.targetFrames !== null
    ? Number(input.targetFrames)
    : Math.max(1, Math.round(Number(input.targetDurationSeconds) * fps))
  if (!Number.isInteger(targetFrames) || targetFrames < 1 || targetFrames > 18000) {
    throw new VideoError('video-invalid-input', 'derived targetFrames must be an integer in [1, 18000]')
  }
  const targetSeconds = targetFrames / fps
  const requestedMode = input.mode ?? 'smooth'
  const keepAudio = input.keepAudio === true
  const maxSpeedup = Number(input.maxSpeedup ?? 3.0)
  const maxSlowdown = Number(input.maxSlowdown ?? 1.25)

  if (requestedMode === 'warp' && localRef) {
    try {
      const refStartSeconds = Number(input.refStartSeconds ?? 0)
      const refDurationSeconds = input.refDurationSeconds !== undefined && input.refDurationSeconds !== null
        ? Number(input.refDurationSeconds)
        : targetSeconds
      const analysisH = Math.max(16, Math.min(192, Math.round((96 * height) / Math.max(1, width))))
      const refFrames = await decodeSmallFrames(localRef, {
        width: 96,
        height: analysisH,
        fps,
        startSeconds: refStartSeconds,
        durationSeconds: refDurationSeconds,
        maxFrames: Math.max(targetFrames + 2, 16),
        pixFmt: 'gray',
      }, ctx)
      const genFrames = await decodeSmallFrames(localVideo, {
        width: 96,
        height: analysisH,
        fps,
        startSeconds: headSeconds > 0 ? headSeconds : undefined,
        durationSeconds: effectiveClipSeconds,
        maxFrames: 2400,
        pixFmt: 'gray',
      }, ctx)
      const refCurve = computeBlockMotionCurve(refFrames.slice(0, targetFrames), 96, analysisH)
      const genCurve = computeBlockMotionCurve(genFrames, 96, analysisH)
      const warpPath = computeWarpMap(refCurve, genCurve, { maxSpeedup, maxSlowdown })
      if (warpPath && warpPath.length > 0) {
        const padded = warpPath.length >= targetFrames
          ? warpPath.slice(0, targetFrames)
          : [...warpPath, ...Array(targetFrames - warpPath.length).fill(warpPath[warpPath.length - 1])]
        const trimEnd = headSeconds + effectiveClipSeconds
        const decVf = [
          `trim=start=${headSeconds.toFixed(6)}:end=${trimEnd.toFixed(6)}`,
          'setpts=PTS-STARTPTS',
          `scale=${width}:${height}:force_original_aspect_ratio=increase`,
          `crop=${width}:${height}`,
          `fps=${fps}`,
        ].join(',')
        const decodeArgs = ['-i', localVideo, '-an', '-vf', decVf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
        const encodeArgs = [
          '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(fps),
          '-i', 'pipe:0',
          '-frames:v', String(targetFrames),
          '-an',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
          '-movflags', '+faststart',
          ctx.dest,
        ]
        ctx.addFile(ctx.dest)
        await ctx.runFfmpegPipe({
          decodeArgs,
          encodeArgs,
          frameBytes: width * height * 3,
          frameMap: padded,
        })
        if (keepAudio && info.hasAudio) degraded.push('audio-dropped-on-warp')
        return {
          files: [{ path: ctx.dest, kind: 'video', meta: { width, height, fps: round3(fps), frames: targetFrames, durationSeconds: round3(targetSeconds) } }],
          result: {
            appliedMode: 'warped',
            width,
            height,
            fps: round3(fps),
            targetFrames,
            durationSeconds: round3(targetSeconds),
            sourceDurationSeconds: round3(info.duration),
            effectiveClipSeconds: round3(effectiveClipSeconds),
            speed: round4(effectiveClipSeconds / targetSeconds),
            seamTrimHeadFrames: seamHead,
            seamTrimTailFrames: seamTail,
            degraded,
          },
        }
      }
      degraded.push('warp-no-motion')
    } catch (error) {
      if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
        throw error
      }
      degraded.push('warp-failed')
    }
  }

  const fallbackMode = requestedMode === 'warp' ? 'smooth' : requestedMode
  const { speed, appliedMode } = resolveFitSpeed({
    clipSeconds: effectiveClipSeconds,
    targetSeconds,
    mode: fallbackMode,
    bookend: input.bookend !== false,
    maxSpeedup,
    maxSlowdown,
  })

  ctx.addFile(ctx.dest)
  const useBlend = appliedMode === 'smooth'
  let finalMode = appliedMode
  try {
    await ctx.runFfmpeg(buildVideoRetimeArgs(localVideo, {
      headSeconds,
      effectiveClipSeconds,
      speed,
      width,
      height,
      fps,
      targetFrames,
      targetSeconds,
      useBlend,
      keepAudio,
      hasAudio: info.hasAudio,
      dest: ctx.dest,
    }))
  } catch (error) {
    if (!useBlend || (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout'))) {
      throw error
    }
    degraded.push('smooth-blend-fallback')
    finalMode = 'even'
    await ctx.runFfmpeg(buildVideoRetimeArgs(localVideo, {
      headSeconds,
      effectiveClipSeconds,
      speed,
      width,
      height,
      fps,
      targetFrames,
      targetSeconds,
      useBlend: false,
      keepAudio,
      hasAudio: info.hasAudio,
      dest: ctx.dest,
    }))
  }

  return {
    files: [{ path: ctx.dest, kind: 'video', meta: { width, height, fps: round3(fps), frames: targetFrames, durationSeconds: round3(targetSeconds) } }],
    result: {
      appliedMode: finalMode,
      width,
      height,
      fps: round3(fps),
      targetFrames,
      durationSeconds: round3(targetSeconds),
      sourceDurationSeconds: round3(info.duration),
      effectiveClipSeconds: round3(effectiveClipSeconds),
      speed: round4(speed),
      seamTrimHeadFrames: seamHead,
      seamTrimTailFrames: seamTail,
      degraded,
    },
  }
}
