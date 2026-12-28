/**
 * Pure contract, defaults, and validators for local video speed adjustment (`video-retime`).
 * Kept React-free so shared planners, host routes, and node --test reuse one source.
 */

export const VIDEO_RETIME_MIN_SPEED = 0.25;
export const VIDEO_RETIME_MAX_SPEED = 4.0;
export const VIDEO_RETIME_NOOP_EPSILON = 0.01;
export const VIDEO_RETIME_MIN_OUTPUT_SECONDS = 0.05;
export const VIDEO_RETIME_MAX_OUTPUT_SECONDS = 600;
export const VIDEO_RETIME_MAX_OUTPUT_FRAMES = 18000;
export const VIDEO_RETIME_FALLBACK_FPS = 30;

export const VIDEO_RETIME_SPEED_PRESETS = [0.25, 0.5, 0.75, 1.25, 1.5, 2, 3, 4] as const;

export const VIDEO_RETIME_MODES = ['smooth', 'even'] as const;
export type VideoRetimeMode = (typeof VIDEO_RETIME_MODES)[number];

export interface VideoRetimeDraft {
  speed: number;
  mode: VideoRetimeMode;
  keepAudio: boolean;
}

export const DEFAULT_VIDEO_RETIME_DRAFT: VideoRetimeDraft = Object.freeze({
  speed: 0.5,
  mode: 'smooth',
  keepAudio: true,
});

export type VideoRetimeValidationReason =
  | 'invalid_speed'
  | 'noop'
  | 'invalid_mode'
  | 'invalid_audio'
  | 'too_short'
  | 'too_long'
  | 'too_many_frames';

export type VideoRetimeValidationResult =
  | {
      ok: true;
      draft: VideoRetimeDraft;
      estimatedDurationSeconds: number | null;
      estimatedFrames: number | null;
    }
  | {
      ok: false;
      reason: VideoRetimeValidationReason;
      message: string;
    };

export function recommendVideoRetimeMode(speed: number): VideoRetimeMode {
  return speed < 1 ? 'smooth' : 'even';
}

export function normalizeSpeedValue(speed: number): number {
  return Number(speed.toFixed(2));
}

export function formatRetimeSpeedLabel(speed: number): string {
  const normalized = Number(speed.toFixed(2));
  return `${normalized}x`;
}

export function estimateRetimedDuration(
  sourceDurationSeconds: number | undefined,
  speed: number,
): number | null {
  if (
    typeof sourceDurationSeconds !== 'number'
    || !Number.isFinite(sourceDurationSeconds)
    || sourceDurationSeconds <= 0
    || typeof speed !== 'number'
    || !Number.isFinite(speed)
    || speed <= 0
  ) {
    return null;
  }
  return Number((sourceDurationSeconds / speed).toFixed(3));
}

export function computeAntiClampLimits(speed: number): {
  maxSpeedup: number;
  maxSlowdown: number;
} {
  const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return {
    maxSpeedup: Math.min(8, Math.max(3, Math.ceil(safeSpeed))),
    maxSlowdown: Math.min(4, Math.max(1.25, Math.ceil(1 / safeSpeed))),
  };
}

export function validateVideoRetimeDraft(
  raw: Partial<VideoRetimeDraft> | null | undefined,
  sourceDurationSeconds?: number,
  sourceFps?: number,
): VideoRetimeValidationResult {
  const speedRaw = raw?.speed;
  if (
    typeof speedRaw !== 'number'
    || !Number.isFinite(speedRaw)
    || speedRaw < VIDEO_RETIME_MIN_SPEED
    || speedRaw > VIDEO_RETIME_MAX_SPEED
  ) {
    return {
      ok: false,
      reason: 'invalid_speed',
      message: `倍速需在 ${VIDEO_RETIME_MIN_SPEED}x 到 ${VIDEO_RETIME_MAX_SPEED}x 之间`,
    };
  }
  const speed = normalizeSpeedValue(speedRaw);
  if (Math.abs(speed - 1) < VIDEO_RETIME_NOOP_EPSILON) {
    return {
      ok: false,
      reason: 'noop',
      message: '倍速为 1x 时无需处理，请调整到其他倍速',
    };
  }

  const modeRaw = raw?.mode ?? recommendVideoRetimeMode(speed);
  if (typeof modeRaw !== 'string' || !(VIDEO_RETIME_MODES as readonly string[]).includes(modeRaw)) {
    return {
      ok: false,
      reason: 'invalid_mode',
      message: '帧处理方式必须是平滑补帧或标准抽帧',
    };
  }

  if (raw?.keepAudio !== undefined && typeof raw.keepAudio !== 'boolean') {
    return {
      ok: false,
      reason: 'invalid_audio',
      message: '音频保留选项无效',
    };
  }
  const keepAudio = raw?.keepAudio ?? true;

  const estimatedDurationSeconds = estimateRetimedDuration(sourceDurationSeconds, speed);
  let estimatedFrames: number | null = null;
  if (estimatedDurationSeconds !== null) {
    if (estimatedDurationSeconds < VIDEO_RETIME_MIN_OUTPUT_SECONDS) {
      return {
        ok: false,
        reason: 'too_short',
        message: `预计输出时长 ${estimatedDurationSeconds.toFixed(2)}s，低于 ${VIDEO_RETIME_MIN_OUTPUT_SECONDS}s 下限，请降低倍速`,
      };
    }
    if (estimatedDurationSeconds > VIDEO_RETIME_MAX_OUTPUT_SECONDS) {
      return {
        ok: false,
        reason: 'too_long',
        message: `预计输出时长 ${estimatedDurationSeconds.toFixed(1)}s，超过 ${VIDEO_RETIME_MAX_OUTPUT_SECONDS}s 上限，请提高倍速`,
      };
    }
    const effectiveFps =
      typeof sourceFps === 'number' && Number.isFinite(sourceFps) && sourceFps > 0
        ? sourceFps
        : VIDEO_RETIME_FALLBACK_FPS;
    estimatedFrames = Math.round(estimatedDurationSeconds * effectiveFps);
    if (estimatedFrames > VIDEO_RETIME_MAX_OUTPUT_FRAMES) {
      return {
        ok: false,
        reason: 'too_many_frames',
        message: `预计输出约 ${estimatedFrames} 帧，超过 ${VIDEO_RETIME_MAX_OUTPUT_FRAMES} 帧上限，请提高倍速`,
      };
    }
  }

  return {
    ok: true,
    draft: {
      speed,
      mode: modeRaw as VideoRetimeMode,
      keepAudio,
    },
    estimatedDurationSeconds,
    estimatedFrames,
  };
}

export function normalizeVideoRetimeDraft(raw: Partial<VideoRetimeDraft> | null | undefined): VideoRetimeDraft {
  const checked = validateVideoRetimeDraft(raw);
  if (checked.ok) return checked.draft;
  return { ...DEFAULT_VIDEO_RETIME_DRAFT };
}

export function buildVideoRetimeNodeLabel(
  sourceLabel: string | undefined,
  speed: number,
  suffix: string,
): string {
  const cleanSource = (sourceLabel ?? '').trim();
  const speedText = formatRetimeSpeedLabel(speed);
  const cleanSuffix = (suffix ?? '').trim();
  const tail = cleanSuffix ? `${speedText} ${cleanSuffix}` : speedText;
  return cleanSource ? `${cleanSource} ${tail}` : tail;
}
