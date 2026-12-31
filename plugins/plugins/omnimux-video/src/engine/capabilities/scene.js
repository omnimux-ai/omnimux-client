import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeThumbDims,
  decodeSmallFrames,
  detectAdaptiveCuts,
  probeVideoStream,
  rgbToGray,
} from '../frame-analysis.js'
import { classifyTransitionSpan, detectContentCropBox } from '../forensics-math.js'

export const slug = 'video_scene_detect'
export const timeoutMs = 300_000
export const destKind = 'multi'
export const missingDestHint = 'or set input.extractFrames=false (with extractShotFrames omitted/false) for read-only detection'

/**
 * Only require an output directory when frames will actually be written.
 * @param {object} input
 * @returns {'multi' | 'none'}
 */
export function resolveDestKind(input) {
  return input?.extractFrames === false && input?.extractShotFrames !== true ? 'none' : 'multi'
}

const DEFAULT_THRESHOLD = 0.4
const DEFAULT_ADAPTIVE_THRESHOLD = 0.3
const DEFAULT_MAX_ADAPTIVE_DURATION_SECONDS = 300
const DEFAULT_MAX_ADAPTIVE_FRAMES = 4500

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_scene_detect requires videoUrl')
  }
}

/** @param {object} input @returns {number} */
export function thresholdOf(input) {
  const t = Number(input?.threshold ?? DEFAULT_THRESHOLD)
  return Number.isFinite(t) && t >= 0 ? t : DEFAULT_THRESHOLD
}

/**
 * Pure argv: select frames above a scene-change threshold and print metadata
 * (`showinfo`) to stderr so we can read `pts_time`.
 */
export function buildSceneArgs(input) {
  const t = thresholdOf(input)
  return [
    '-i', String(input.videoUrl),
    '-map', '0:v:0',
    '-vf', `select='gt(scene,${t})',showinfo`,
    '-vsync', 'vfr',
    '-f', 'null', '-',
  ]
}

/** Extract scene start times (seconds) from ffmpeg showinfo stderr. */
export function parseSceneTimestamps(stderr) {
  const times = []
  const re = /pts_time:(\d+(?:\.\d+)?)/g
  let m
  while ((m = re.exec(String(stderr))) !== null) {
    const v = Number(m[1])
    if (Number.isFinite(v)) times.push(v)
  }
  const uniq = [...new Set(times.map((t) => Math.round(t * 100) / 100))].sort((a, b) => a - b)
  return uniq
}

/** Pure argv for extracting a frame at a given time. */
export function buildFrameArgs(input, time, out) {
  return [
    '-ss', String(time),
    '-i', String(input.videoUrl),
    '-frames:v', '1',
    '-q:v', '2',
    String(out),
  ]
}

/** @param {number} index @returns {string} */
export function frameFilename(index) {
  return `frame-${String(index).padStart(3, '0')}.jpg`
}

/** @param {number} index @returns {string} */
export function shotStartFilename(index) {
  return `shot-${String(index).padStart(3, '0')}.jpg`
}

function buildScenesFromTimes(starts) {
  return starts.map((start, i) => ({
    start,
    ...(i + 1 < starts.length ? { end: starts[i + 1] } : {}),
  }))
}

function computeFrameLuma(grayFrames) {
  const luma = new Float32Array(grayFrames.length)
  for (let i = 0; i < grayFrames.length; i += 1) {
    const g = grayFrames[i]
    let sum = 0
    for (let p = 0; p < g.length; p += 1) sum += g[p]
    luma[i] = g.length > 0 ? sum / g.length : 0
  }
  return luma
}

async function extractFramesAt(videoUrl, times, nameFn, ctx) {
  const files = []
  for (let i = 0; i < times.length; i += 1) {
    const out = join(ctx.dest, nameFn(i + 1))
    ctx.addFile(out)
    await ctx.runFfmpeg(buildFrameArgs({ videoUrl }, times[i], out))
    files.push({ path: out, kind: 'image', meta: { timeSeconds: times[i] } })
  }
  return files
}

async function runLegacySceneDetect(input, videoUrl, ctx, degraded = []) {
  const resolved = { ...input, videoUrl }
  const { stderr } = await ctx.runFfmpeg(buildSceneArgs(resolved), { loglevel: 'info' })
  const starts = parseSceneTimestamps(stderr)
  const scenes = buildScenesFromTimes(starts)
  const files = input?.extractFrames !== false
    ? await extractFramesAt(videoUrl, starts, frameFilename, ctx)
    : []
  return {
    mode: 'live',
    files,
    result: { scenes, count: scenes.length, detector: 'ffmpeg', degraded },
  }
}

/**
 * Execute scene detection. Defaults to the pure-JS adaptive detector when
 * `ctx.runFfmpegRaw` and `ctx.runFprobe` are available; falls back cleanly to
 * the legacy ffmpeg `scene` filter approximation for `detector: "ffmpeg"`,
 * videos exceeding `maxAdaptiveDurationSeconds`, or minimal mock contexts.
 * When `input.classifyTransitions === true`, classifies every detected cut across
 * 11 transition types with exact start/end span and optional direction/via.
 */
export async function execute(input, ctx) {
  validate(input)
  const videoUrl = await resolveInputPath(input.videoUrl, 'scene-input', ctx)
  const rawDetector = String(input?.detector ?? input?.detectorType ?? 'auto').toLowerCase()
  const canAdaptive = typeof ctx?.runFfmpegRaw === 'function' && typeof ctx?.runFprobe === 'function'
  const wantAdaptive = rawDetector !== 'ffmpeg' && canAdaptive

  if (!wantAdaptive) {
    return runLegacySceneDetect(input, videoUrl, ctx)
  }

  const info = await probeVideoStream(videoUrl, ctx)
  const maxDuration = Number(input?.maxAdaptiveDurationSeconds ?? DEFAULT_MAX_ADAPTIVE_DURATION_SECONDS)
  if (Number.isFinite(maxDuration) && maxDuration > 0 && info.duration > maxDuration) {
    return runLegacySceneDetect(input, videoUrl, ctx, ['adaptive-duration-cap'])
  }

  const analysisFps = Math.min(info.fps > 0 ? info.fps : 30, 30)
  const { width, height } = computeThumbDims(info.width, info.height, 96, 'width')
  const frameBytes = width * height * 3
  const maxBudgetFrames = Math.min(DEFAULT_MAX_ADAPTIVE_FRAMES, Math.floor(DEFAULT_MAX_RAW_STDOUT_BYTES / Math.max(1, frameBytes)))
  const estimatedFrames = Math.ceil((info.duration || 0) * analysisFps)
  if (estimatedFrames > maxBudgetFrames) {
    return runLegacySceneDetect(input, videoUrl, ctx, ['adaptive-frame-budget-cap'])
  }

  const frames = await decodeSmallFrames(videoUrl, {
    width,
    height,
    fps: analysisFps,
    maxFrames: maxBudgetFrames,
    pixFmt: 'rgb24',
  }, ctx)

  const rawThreshold = input?.threshold !== undefined && input?.threshold !== null ? Number(input.threshold) : NaN
  const adaptiveThreshold = Number.isFinite(rawThreshold) && rawThreshold >= 0 ? rawThreshold : DEFAULT_ADAPTIVE_THRESHOLD
  const rawMinShot = input?.minShotSeconds !== undefined && input?.minShotSeconds !== null ? Number(input.minShotSeconds) : NaN
  const minShotSeconds = Number.isFinite(rawMinShot) && rawMinShot >= 0 ? rawMinShot : 0.35
  const { cuts, shots } = detectAdaptiveCuts(frames, width, height, analysisFps, {
    threshold: adaptiveThreshold,
    minShotSeconds,
    detectDissolves: input?.detectDissolves !== false,
    detectFades: input?.detectFades !== false,
    detectJumpCuts: input?.detectJumpCuts !== false,
  })

  let outCuts = cuts
  let outShots = shots
  let contentCropBox = null
  if (input?.classifyTransitions === true && frames.length >= 4) {
    const grayFrames = frames.map((rgb) => rgbToGray(rgb, width, height))
    const luma = computeFrameLuma(grayFrames)
    contentCropBox = detectContentCropBox(grayFrames, width, height, cuts.length, frames)
    outCuts = cuts.map((cut) => {
      const transition = classifyTransitionSpan(grayFrames, luma, width, height, cut.frame, cut.kind, analysisFps, contentCropBox)
      return {
        ...cut,
        kind: transition.type,
        transition,
      }
    })
    outShots = shots.map((shot, idx) => {
      if (idx === 0) return shot
      const tr = outCuts[idx - 1]?.transition
      return tr ? { ...shot, transitionIn: tr.type, transition: tr } : shot
    })
  }

  const cutTimes = outCuts.map((c) => c.time)
  const scenes = buildScenesFromTimes(cutTimes)
  const files = []
  if (input?.extractFrames !== false) {
    files.push(...await extractFramesAt(videoUrl, cutTimes, frameFilename, ctx))
  }
  if (input?.extractShotFrames === true) {
    const shotTimes = outShots.map((s) => s.start)
    files.push(...await extractFramesAt(videoUrl, shotTimes, shotStartFilename, ctx))
  }

  const round3 = (v) => Math.round(v * 1000) / 1000
  return {
    mode: 'live',
    files,
    result: {
      scenes,
      count: scenes.length,
      cuts: outCuts,
      shots: outShots,
      shotCount: outShots.length,
      detector: 'adaptive',
      fps: round3(analysisFps),
      duration: round3(info.duration || frames.length / analysisFps),
      frameCount: frames.length,
      ...(contentCropBox ? { contentCropBox } : {}),
      degraded: [],
    },
  }
}
