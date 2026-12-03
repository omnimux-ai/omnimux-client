import type { Project } from '../openreel/core/types/project'
import type { Clip } from '../openreel/core/types/timeline'
import { SpeedEngine } from '../openreel/core/video/speed-engine'

/**
 * Hydrate a single clip's constant speed, reverse flag, pitch correction,
 * variable speed ramp keyframes, and freeze frames into a `SpeedEngine`.
 */
export function hydrateClipSpeed(
  speedEngine: SpeedEngine,
  clip: Pick<Clip, 'id' | 'inPoint' | 'outPoint' | 'speed' | 'reversed' | 'speedKeyframes' | 'freezeFrames' | 'pitchCorrection'>,
  overrides?: Partial<Pick<Clip, 'speed' | 'reversed' | 'speedKeyframes' | 'freezeFrames' | 'pitchCorrection'>>,
): void {
  speedEngine.removeClip(clip.id)
  const sourceSpan = clip.outPoint - clip.inPoint
  if (!(sourceSpan > 0) || !Number.isFinite(sourceSpan)) return

  const speed = overrides && 'speed' in overrides ? overrides.speed : clip.speed
  const reversed = overrides && 'reversed' in overrides ? overrides.reversed : clip.reversed
  const speedKeyframes = overrides && 'speedKeyframes' in overrides ? overrides.speedKeyframes : clip.speedKeyframes
  const freezeFrames = overrides && 'freezeFrames' in overrides ? overrides.freezeFrames : clip.freezeFrames
  const pitchCorrection = overrides && 'pitchCorrection' in overrides ? overrides.pitchCorrection : clip.pitchCorrection

  const rawSpeed = typeof speed === 'number' && Number.isFinite(speed) ? speed : 1
  const absSpeed = rawSpeed === 0 ? 1 : Math.abs(rawSpeed)
  const isReversed = reversed === true || rawSpeed < 0

  speedEngine.setClipSpeed(clip.id, absSpeed, sourceSpan)
  speedEngine.setReverse(clip.id, isReversed, sourceSpan)
  speedEngine.setPitchCorrection(clip.id, pitchCorrection !== false)

  if (Array.isArray(speedKeyframes) && speedKeyframes.length > 0) {
    const valid = speedKeyframes
      .filter((kf) => Number.isFinite(kf?.time) && Number.isFinite(kf?.speed))
      .sort((a, b) => a.time - b.time)
    for (const kf of valid) {
      const clampedTime = Math.max(0, Math.min(sourceSpan, kf.time))
      speedEngine.addSpeedKeyframe(clip.id, clampedTime, kf.speed, kf.easing ?? 'linear')
    }
  }

  if (Array.isArray(freezeFrames) && freezeFrames.length > 0) {
    for (const ff of freezeFrames) {
      if (
        Number.isFinite(ff?.sourceTime)
        && Number.isFinite(ff?.startTime)
        && Number.isFinite(ff?.duration)
        && ff.duration > 0
      ) {
        speedEngine.createFreezeFrame(clip.id, ff.sourceTime, ff.startTime, ff.duration)
      }
    }
  }
}

/**
 * Synchronize every timeline clip in `project` into `speedEngine` so preview,
 * reloaded projects, and export pipelines observe speed ramps and freeze frames.
 */
export function syncSpeedEngineForProject(project: Project, speedEngine: SpeedEngine): void {
  const activeIds = new Set<string>()
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      activeIds.add(clip.id)
      hydrateClipSpeed(speedEngine, clip)
    }
  }
  for (const staleId of speedEngine.getClipIds()) {
    if (!activeIds.has(staleId)) {
      speedEngine.removeClip(staleId)
    }
  }
}

/**
 * Compute effective timeline duration for a clip with optional overrides
 * using the exact OpenReel `SpeedEngine` time-warp integration.
 */
export function computeClipEffectiveDuration(
  clip: Pick<Clip, 'id' | 'inPoint' | 'outPoint' | 'speed' | 'reversed' | 'speedKeyframes' | 'freezeFrames' | 'pitchCorrection'>,
  overrides?: Partial<Pick<Clip, 'speed' | 'reversed' | 'speedKeyframes' | 'freezeFrames' | 'pitchCorrection'>>,
): number {
  const scratch = new SpeedEngine()
  hydrateClipSpeed(scratch, clip, overrides)
  const freezeFrames = overrides && 'freezeFrames' in overrides ? overrides.freezeFrames : clip.freezeFrames
  const freezeHoldSec = Array.isArray(freezeFrames)
    ? freezeFrames.reduce(
        (sum, ff) => sum + (Number.isFinite(ff?.duration) && ff.duration > 0 ? ff.duration : 0),
        0,
      )
    : 0
  const effective = scratch.getEffectiveDuration(clip.id)
  if (!(effective > 0) || !Number.isFinite(effective)) {
    const sourceSpan = clip.outPoint - clip.inPoint
    return (sourceSpan > 0 && Number.isFinite(sourceSpan) ? sourceSpan : 0) + freezeHoldSec
  }
  return effective + freezeHoldSec
}
