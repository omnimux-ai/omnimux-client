import { editingFrameStepSeconds } from "../components/editor/editing-frame-rate";

export interface PlaybackLoopRange {
  start: number;
  end: number;
}

const END_TOLERANCE_EPSILON = 1e-6;

export function resolvePlaybackLoop(
  settings: { loopEnabled: boolean; loopStart: number; loopEnd: number },
  duration: number,
): PlaybackLoopRange | null {
  if (!settings.loopEnabled || !Number.isFinite(duration) || duration <= 0) return null;
  const start = Number.isFinite(settings.loopStart) ? Math.max(0, Math.min(duration, settings.loopStart)) : 0;
  const end = Number.isFinite(settings.loopEnd) ? Math.max(0, Math.min(duration, settings.loopEnd)) : duration;
  // An unset range or a range invalidated by trimming means the full project.
  return end > start ? { start, end } : { start: 0, end: duration };
}

export function resolvePlaybackEndPosition(
  duration: number,
  frameRate?: number,
): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, duration - editingFrameStepSeconds(frameRate ?? 30));
}

export function resolvePlaybackStart(
  position: number,
  duration: number,
  loop: PlaybackLoopRange | null,
  frameRate?: number,
): number {
  const safePosition = Number.isFinite(position) ? Math.max(0, position) : 0;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const frameStep = editingFrameStepSeconds(frameRate ?? 30);
  if (loop) {
    const rangeLength = loop.end - loop.start;
    const endTolerance = Math.min(frameStep, rangeLength) + END_TOLERANCE_EPSILON;
    if (safePosition < loop.start || safePosition >= loop.end - endTolerance) {
      return loop.start;
    }
    return safePosition;
  }
  const endTolerance = Math.min(frameStep, duration) + END_TOLERANCE_EPSILON;
  return safePosition >= duration - endTolerance ? 0 : safePosition;
}
