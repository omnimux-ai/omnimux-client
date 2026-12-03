/**
 * Playback loop watchdog & StallGuard.
 *
 * Detects both stuck single-frame work (`frame-hang`) and silent clock-advancing
 * `paint-freeze` intervals, resets consecutive stall tracking on healthy painted
 * frames, and escalates/pauses after repeated consecutive stalls within a sliding
 * window instead of rebuilding layer decoders forever.
 */
export const FRAME_STALL_MS = 5000;
export const STALL_THRESHOLD_MS = 1800;
export const STALL_WINDOW_MS = 30_000;
export const MAX_CONSECUTIVE_STALLS = 3;

export type PlaybackStallKind = "frame-hang" | "paint-freeze";

export interface PlaybackStall {
  stage: string;
  stalledMs: number;
  atPlayhead: number;
  kind?: PlaybackStallKind;
  consecutive?: number;
  escalated?: boolean;
}

const stalls: PlaybackStall[] = [];

export function recordPlaybackStall(stall: PlaybackStall): void {
  stalls.push(stall);
  if (stalls.length > 50) stalls.shift();
}

export function getPlaybackStalls(): readonly PlaybackStall[] {
  return stalls;
}

export function clearPlaybackStalls(): void {
  stalls.length = 0;
}

export interface PlaybackEvent {
  at: number;
  kind: string;
  playhead: number;
}

const events: PlaybackEvent[] = [];

export function recordPlaybackEvent(kind: string, playhead: number): void {
  events.push({ at: Math.round(performance.now()), kind, playhead: Math.round(playhead * 100) / 100 });
  if (events.length > 200) events.shift();
}

export function getPlaybackEvents(): readonly PlaybackEvent[] {
  return events;
}

export interface FrameWatchdogOptions {
  /** True while a frame is being processed. */
  isProcessing: () => boolean;
  /** performance.now() at which the current frame started. */
  frameStartedAt: () => number;
  /** What the current frame is waiting on. */
  stage: () => string;
  playhead: () => number;
  /** Abandons the hung frame and restarts the loop. */
  recover: (stall: PlaybackStall) => void;
  /** Optional hook invoked when consecutive stalls reach maxConsecutiveStalls. */
  onEscalate?: (stall: PlaybackStall) => void;
  /** Optional callback receiving the StallGuard instance for markFramePainted/reset. */
  onGuard?: (guard: StallGuard) => void;
  /** Timestamp of the most recent painted frame. */
  lastPaintedAt?: () => number;
  /** True while the master playback clock is advancing. */
  isClockAdvancing?: () => boolean;
  now?: () => number;
  stallMs?: number;
  paintFreezeMs?: number;
  windowMs?: number;
  maxConsecutiveStalls?: number;
  intervalMs?: number;
}

export interface StallGuardState {
  readonly consecutive: number;
  readonly escalated: boolean;
  readonly lastPaintedAt: number;
}

export interface StallGuard {
  check(): PlaybackStall | null;
  markFramePainted(at?: number): void;
  reset(): void;
  getState(): StallGuardState;
}

export function createStallGuard(options: FrameWatchdogOptions): StallGuard {
  const now = options.now ?? (() => performance.now());
  const stallMs = options.stallMs ?? STALL_THRESHOLD_MS;
  const paintFreezeMs = options.paintFreezeMs ?? stallMs;
  const windowMs = options.windowMs ?? STALL_WINDOW_MS;
  const maxConsecutive = options.maxConsecutiveStalls ?? MAX_CONSECUTIVE_STALLS;

  let stallTimestamps: number[] = [];
  let escalated = false;
  let lastTriggeredAt = -Infinity;
  let internalLastPaintAt = options.lastPaintedAt?.() ?? 0;

  const markFramePainted = (at = now()) => {
    internalLastPaintAt = at;
    stallTimestamps = [];
    escalated = false;
    lastTriggeredAt = -Infinity;
  };

  const reset = () => {
    stallTimestamps = [];
    escalated = false;
    lastTriggeredAt = -Infinity;
    internalLastPaintAt = options.lastPaintedAt?.() ?? now();
  };

  const getState = (): StallGuardState => ({
    consecutive: stallTimestamps.length,
    escalated,
    lastPaintedAt: Math.max(internalLastPaintAt, options.lastPaintedAt?.() ?? 0),
  });

  const check = (): PlaybackStall | null => {
    if (escalated) return null;
    const currentNow = now();
    if (currentNow - lastTriggeredAt < Math.min(stallMs, paintFreezeMs)) {
      return null;
    }

    let kind: PlaybackStallKind | null = null;
    let waited = 0;

    if (options.isProcessing()) {
      const elapsed = currentNow - options.frameStartedAt();
      if (elapsed >= stallMs) {
        kind = "frame-hang";
        waited = elapsed;
      }
    }

    if (!kind && options.isClockAdvancing?.()) {
      const paintedAt = Math.max(internalLastPaintAt, options.lastPaintedAt?.() ?? 0);
      if (paintedAt > 0) {
        const freezeElapsed = currentNow - paintedAt;
        if (freezeElapsed >= paintFreezeMs) {
          kind = "paint-freeze";
          waited = freezeElapsed;
        }
      }
    }

    if (!kind) return null;

    stallTimestamps = stallTimestamps.filter((ts) => currentNow - ts <= windowMs);
    stallTimestamps.push(currentNow);
    lastTriggeredAt = currentNow;

    const consecutive = stallTimestamps.length;
    const shouldEscalate = typeof options.onEscalate === "function" && consecutive >= maxConsecutive;
    if (shouldEscalate) escalated = true;

    const stall: PlaybackStall = {
      stage: options.stage(),
      stalledMs: Math.round(waited),
      atPlayhead: options.playhead(),
      kind,
      consecutive,
      escalated: shouldEscalate,
    };
    recordPlaybackStall(stall);

    if (shouldEscalate && typeof options.onEscalate === "function") {
      options.onEscalate(stall);
    } else {
      options.recover(stall);
    }
    return stall;
  };

  return { check, markFramePainted, reset, getState };
}

/** Starts the watchdog; the returned function stops it. */
export function startFrameWatchdog(options: FrameWatchdogOptions): () => void {
  const guard = createStallGuard({
    ...options,
    stallMs: options.stallMs ?? FRAME_STALL_MS,
  });
  options.onGuard?.(guard);
  const timer = setInterval(() => {
    guard.check();
  }, options.intervalMs ?? 500);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
