import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  computeThumbDims,
  decodeSmallFrames,
  detectAdaptiveCuts,
  rgbToGray,
} from '../frame-analysis.js'
import {
  classifyProductionClassHeuristic,
  classifyTransitionSpan,
  computeRhythmCurve,
  computeSpatialForensics,
  detectContentCropBox,
  detectDuplicateCadence,
  detectPersistentOverlays,
  detectSameClipDuplicates,
  estimateStillMotionParams,
} from '../forensics-math.js'
import * as probe from './probe.js'

export const slug = 'video_forensics'
export const timeoutMs = 300_000
export const destKind = 'none'

const DEFAULT_MAX_ANALYSIS_SECONDS = 180
const MAX_FORENSIC_SHOTS = 40
const CADENCE_MAX_SECONDS = 20
const CADENCE_MAX_FRAMES = 600

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_forensics requires videoUrl')
  }
  if (input?.maxAnalysisSeconds !== undefined && input?.maxAnalysisSeconds !== null) {
    const v = Number(input.maxAnalysisSeconds)
    if (!Number.isFinite(v) || v <= 0 || v > 600) {
      throw new VideoError('video-invalid-input', 'maxAnalysisSeconds must be finite in (0, 600]')
    }
  }
  if (input?.rhythmStepSeconds !== undefined && input?.rhythmStepSeconds !== null) {
    const v = Number(input.rhythmStepSeconds)
    if (!Number.isFinite(v) || v < 0.1 || v > 2.0) {
      throw new VideoError('video-invalid-input', 'rhythmStepSeconds must be finite in [0.1, 2.0]')
    }
  }
}

function chooseTimelineFps(srcFps, durationSec, frameBytes) {
  const safeMaxFrames = Math.max(12, Math.floor((DEFAULT_MAX_RAW_STDOUT_BYTES * 0.75) / Math.max(1, frameBytes)))
  const baseFps = Math.min(srcFps > 0 ? srcFps : 15, 15)
  const cap = Math.min(safeMaxFrames, 3600)
  if (durationSec <= 0) return { fps: baseFps, maxFrames: cap, degraded: false }
  if (durationSec * baseFps <= cap) return { fps: baseFps, maxFrames: cap, degraded: false }
  const adjusted = Math.max(0.5, Math.floor((cap / durationSec) * 10) / 10)
  return { fps: adjusted, maxFrames: cap, degraded: true }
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

function round3(v) {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

/**
 * Deterministic multi-pass forensic video analysis (zero Python / zero external API calls).
 */
export async function execute(input, ctx) {
  validate(input)
  const videoUrl = await resolveInputPath(input.videoUrl, 'forensics-input', ctx)
  const degraded = []

  const probeOut = await probe.execute({ mediaUrl: videoUrl }, ctx)
  const container = probeOut.result
  const streamInfo = {
    width: container.width || 0,
    height: container.height || 0,
    fps: container.fps > 0 ? container.fps : 30,
    duration: container.duration || 0,
    nbFrames: container.nb_frames > 0
      ? container.nb_frames
      : (container.duration > 0 ? Math.max(1, Math.round(container.duration * (container.fps > 0 ? container.fps : 30))) : 0),
    hasAudio: Boolean(container.has_audio),
  }
  const maxSeconds = Number(input.maxAnalysisSeconds ?? DEFAULT_MAX_ANALYSIS_SECONDS)
  const analysisDuration = streamInfo.duration > 0 ? Math.min(streamInfo.duration, maxSeconds) : maxSeconds
  if (streamInfo.duration > maxSeconds) degraded.push('duration-capped')

  const { width, height } = computeThumbDims(streamInfo.width, streamInfo.height, 96, 'width')

  // Pass 1: native-FPS duplicate cadence check (first <= 20s)
  const cadenceDur = streamInfo.duration > 0 ? Math.min(streamInfo.duration, CADENCE_MAX_SECONDS) : CADENCE_MAX_SECONDS
  const cadenceFps = Math.min(streamInfo.fps > 0 ? streamInfo.fps : 30, 60)
  const cadenceMaxFrames = Math.min(
    CADENCE_MAX_FRAMES,
    Math.floor((DEFAULT_MAX_RAW_STDOUT_BYTES * 0.2) / Math.max(1, width * height)),
  )
  let cadence = detectDuplicateCadence([], cadenceFps)
  if (cadenceMaxFrames >= 4) {
    const cadenceFrames = await decodeSmallFrames(videoUrl, {
      width,
      height,
      fps: cadenceFps,
      durationSeconds: cadenceDur > 0 ? cadenceDur : undefined,
      maxFrames: cadenceMaxFrames,
      pixFmt: 'gray',
    }, ctx)
    cadence = detectDuplicateCadence(cadenceFrames, cadenceFps)
  }

  // Pass 2: full timeline RGB decode for cuts, crop box, overlays, sameClipAs, rhythm, per-shot metrics
  const frameBytes = width * height * 3
  const tlPlan = chooseTimelineFps(streamInfo.fps, analysisDuration, frameBytes)
  if (tlPlan.degraded) degraded.push('timeline-fps-downsampled')

  const rgbFrames = await decodeSmallFrames(videoUrl, {
    width,
    height,
    fps: tlPlan.fps,
    durationSeconds: analysisDuration > 0 ? analysisDuration : undefined,
    maxFrames: tlPlan.maxFrames,
    pixFmt: 'rgb24',
  }, ctx)
  const grayFrames = rgbFrames.map((rgb) => rgbToGray(rgb, width, height))
  const luma = computeFrameLuma(grayFrames)

  const { cuts, shots } = detectAdaptiveCuts(rgbFrames, width, height, tlPlan.fps, {
    threshold: 0.3,
    minShotSeconds: 0.35,
    detectDissolves: true,
    detectFades: true,
    detectJumpCuts: true,
  })
  const contentCropBox = detectContentCropBox(grayFrames, width, height, cuts.length, rgbFrames)
  const classifyTrans = input.classifyTransitions !== false
  const classifiedCuts = classifyTrans
    ? cuts.map((cut) => {
      const transition = classifyTransitionSpan(grayFrames, luma, width, height, cut.frame, cut.kind, tlPlan.fps, contentCropBox)
      return { ...cut, kind: transition.type, transition }
    })
    : cuts

  const rhythmCurve = computeRhythmCurve(grayFrames, width, height, tlPlan.fps, Number(input.rhythmStepSeconds ?? 0.25))
  const persistentOverlays = input.detectOverlays !== false
    ? detectPersistentOverlays(rgbFrames, grayFrames, width, height, cuts.map((c) => c.frame))
    : []
  const { shotLinks, duplicateGroups: sameClipGroups } = detectSameClipDuplicates(rgbFrames, width, height, shots)

  // Pass 3: per-shot spatial, lighting/grade, still_motion, and heuristic class
  const capShots = shots.slice(0, MAX_FORENSIC_SHOTS)
  if (shots.length > MAX_FORENSIC_SHOTS) degraded.push('shot-cap')

  const shotResults = capShots.map((shot, idx) => {
    const midIdx = Math.max(0, Math.min(rgbFrames.length - 1, Math.floor((shot.startFrame + shot.endFrame) / 2)))
    const shotGray = grayFrames.slice(shot.startFrame, shot.endFrame)
    const spatial = rgbFrames.length > 0
      ? computeSpatialForensics(rgbFrames[midIdx], grayFrames[midIdx], width, height, contentCropBox)
      : null
    const motion = estimateStillMotionParams(shotGray, width, height, tlPlan.fps, contentCropBox)
    const shotCadence = detectDuplicateCadence(shotGray, tlPlan.fps)
    const mergedCadence = !shotCadence.staticShot && cadence.is24To30Cadence
      ? { ...shotCadence, is24To30Cadence: true, period: cadence.period, regularity: cadence.regularity }
      : shotCadence
    const prediction = classifyProductionClassHeuristic(
      { spatial: spatial || {}, cadence: mergedCadence, motion },
      container.forensic_tags,
    )
    const dup = shotLinks[shot.index] || null
    const tr = idx > 0 && classifyTrans ? classifiedCuts[idx - 1]?.transition || null : null
    return {
      index: shot.index,
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      start: shot.start,
      end: shot.end,
      duration: shot.duration,
      transitionIn: tr ? tr.type : shot.transitionIn,
      ...(tr ? { transition: tr } : {}),
      ...(dup ? { sameClipAs: dup.sameClipAs, duplicateSimilarity: dup.similarity } : {}),
      ...(spatial ? { spatial } : {}),
      motion,
      prediction,
    }
  })

  const classCounts = {}
  let unconfirmedShots = 0
  for (const s of shotResults) {
    const lbl = s.prediction.label
    classCounts[lbl] = (classCounts[lbl] || 0) + 1
    if (s.prediction.unconfirmed) unconfirmedShots += 1
  }

  return {
    files: [],
    result: {
      container: {
        format_name: container.format_name,
        format_tags: container.format_tags,
        forensic_tags: container.forensic_tags,
      },
      video: {
        width: streamInfo.width,
        height: streamInfo.height,
        fps: round3(streamInfo.fps),
        duration: round3(streamInfo.duration),
        nbFrames: streamInfo.nbFrames,
        hasAudio: streamInfo.hasAudio,
      },
      analysisFps: round3(tlPlan.fps),
      analysisFrames: rgbFrames.length,
      contentCropBox,
      cadence,
      rhythmCurve,
      cuts: classifiedCuts,
      shots: shotResults,
      persistentOverlays,
      sameClipGroups,
      summary: {
        shotCount: shotResults.length,
        totalDetectedShots: shots.length,
        duplicateShotCount: Object.keys(shotLinks).length,
        persistentOverlayCount: persistentOverlays.length,
        unconfirmedShots,
        classCounts,
        transcoded: container.forensic_tags.transcoded,
        aigcDeclared: container.forensic_tags.aigc_declared,
        noiseCuesUnreliable: container.forensic_tags.noise_cues_unreliable,
      },
      degraded,
    },
  }
}
