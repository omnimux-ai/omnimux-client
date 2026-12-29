/**
 * Shared contract for dual-video split-screen comparison (`compare`) and
 * single-video reveal slow-motion comparison (`reveal_slowmo`) backed by
 * `omnimux-video`'s `video_compare` capability.
 */

export const VIDEO_COMPARE_MAX_DURATION_SECONDS = 600;
export const VIDEO_COMPARE_MAX_LABEL_LENGTH = 32;
export const VIDEO_COMPARE_REVEAL_MAX_SPAN_SECONDS = 10;
export const VIDEO_COMPARE_MIN_REVEAL_SPAN_SECONDS = 0.05;
export const VIDEO_COMPARE_DURATION_EPSILON_SECONDS = 0.05;
export const VIDEO_COMPARE_FRAME_HOLD_PRESETS = [0.1, 0.2, 0.35, 0.5] as const;
export const VIDEO_COMPARE_FREEZE_PRESETS = [0, 0.5, 0.8, 1.5] as const;
export const VIDEO_COMPARE_ZOOM_PRESETS = [1, 1.25, 1.5, 2] as const;

export type VideoCompareMode = 'compare' | 'reveal_slowmo';
export type VideoCompareLayout = 'side_by_side' | 'top_bottom';
export type VideoCompareAudioSource = 'original' | 'remake' | 'none';
export type VideoCompareDurationMode = 'shortest' | 'longest';

export interface VideoCompareClipSummary {
  nodeId: string;
  videoPath: string;
  label: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

export interface VideoCompareDualDraft {
  mode: 'compare';
  layout: VideoCompareLayout;
  audioSource: VideoCompareAudioSource;
  durationMode: VideoCompareDurationMode;
  showLabels: boolean;
  originalLabel: string;
  remakeLabel: string;
}

export interface VideoCompareSlowmoDraft {
  mode: 'reveal_slowmo';
  revealStartSeconds: number;
  revealEndSeconds: number;
  leadInSeconds: number;
  reactionSeconds: number;
  frameHoldSeconds: number;
  freezeSeconds: number;
  zoomFactor: number;
  focusX: number;
  focusY: number;
}

export type VideoCompareDraft = VideoCompareDualDraft | VideoCompareSlowmoDraft;

export const DEFAULT_VIDEO_COMPARE_DUAL_DRAFT: VideoCompareDualDraft = {
  mode: 'compare',
  layout: 'side_by_side',
  audioSource: 'original',
  durationMode: 'shortest',
  showLabels: true,
  originalLabel: 'A',
  remakeLabel: 'B',
};

export const DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS = {
  leadInSeconds: 1.0,
  reactionSeconds: 1.0,
  frameHoldSeconds: 0.2,
  freezeSeconds: 0.8,
  zoomFactor: 1.25,
  focusX: 0.5,
  focusY: 0.5,
} as const;

const VALID_LAYOUTS = new Set<VideoCompareLayout>(['side_by_side', 'top_bottom']);
const VALID_AUDIO_SOURCES = new Set<VideoCompareAudioSource>(['original', 'remake', 'none']);
const VALID_DURATION_MODES = new Set<VideoCompareDurationMode>(['shortest', 'longest']);

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Strip ASCII control chars, trim, and clamp overlay label text to 32 chars. */
export function sanitizeCompareLabel(raw: unknown, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = (typeof raw === 'string' ? raw : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const base = cleaned || fallback;
  return base.slice(0, VIDEO_COMPARE_MAX_LABEL_LENGTH);
}

/** Build a centered default highlight window within `[0, sourceDurationSeconds]`. */
export function buildDefaultRevealSlowmoDraft(sourceDurationSeconds?: number): VideoCompareSlowmoDraft {
  const hasDuration = typeof sourceDurationSeconds === 'number'
    && Number.isFinite(sourceDurationSeconds)
    && sourceDurationSeconds > 0;
  let revealStartSeconds = 0.5;
  let revealEndSeconds = 2.5;
  if (hasDuration) {
    const dur = sourceDurationSeconds;
    const span = Math.min(2, Math.max(Math.min(dur, 0.2), dur * 0.4));
    revealStartSeconds = round3(Math.max(0, (dur - span) / 2));
    revealEndSeconds = round3(Math.min(dur, revealStartSeconds + span));
    if (revealEndSeconds <= revealStartSeconds) {
      revealStartSeconds = 0;
      revealEndSeconds = round3(dur);
    }
  }
  return {
    mode: 'reveal_slowmo',
    revealStartSeconds,
    revealEndSeconds,
    ...DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS,
  };
}

/** Estimate final `reveal_slowmo` output duration for live UI readout. */
export function estimateRevealSlowmoDurationSeconds(
  draft: VideoCompareSlowmoDraft,
  sourceDurationSeconds?: number,
  sourceFps = 30,
): number | null {
  if (
    !Number.isFinite(draft.revealStartSeconds)
    || !Number.isFinite(draft.revealEndSeconds)
    || draft.revealStartSeconds < 0
    || draft.revealEndSeconds <= draft.revealStartSeconds
  ) {
    return null;
  }
  const hasDuration = typeof sourceDurationSeconds === 'number'
    && Number.isFinite(sourceDurationSeconds)
    && sourceDurationSeconds > 0;
  const effectiveEnd = hasDuration
    ? Math.min(draft.revealEndSeconds, sourceDurationSeconds)
    : draft.revealEndSeconds;
  if (effectiveEnd <= draft.revealStartSeconds) return null;

  const safeFps = Number.isFinite(sourceFps) && sourceFps > 0 ? sourceFps : 30;
  const lead = Math.min(draft.revealStartSeconds, Math.max(0, draft.leadInSeconds));
  const slowFactor = Math.max(1, safeFps * Math.max(0.05, draft.frameHoldSeconds));
  const slowed = (effectiveEnd - draft.revealStartSeconds) * slowFactor;
  const freeze = Math.max(0, draft.freezeSeconds);
  const reactCap = hasDuration ? Math.max(0, sourceDurationSeconds - effectiveEnd) : draft.reactionSeconds;
  const react = Math.min(reactCap, Math.max(0, draft.reactionSeconds));
  return round3(lead + slowed + freeze + react);
}

function asFiniteNumber(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeVideoCompareDraft(
  raw?: Partial<VideoCompareDualDraft> | Partial<VideoCompareSlowmoDraft>,
  sourceDurationSeconds?: number,
): VideoCompareDraft {
  if (raw && raw.mode === 'reveal_slowmo') {
    const base = buildDefaultRevealSlowmoDraft(sourceDurationSeconds);
    return {
      mode: 'reveal_slowmo',
      revealStartSeconds: asFiniteNumber(raw.revealStartSeconds, base.revealStartSeconds),
      revealEndSeconds: asFiniteNumber(raw.revealEndSeconds, base.revealEndSeconds),
      leadInSeconds: asFiniteNumber(raw.leadInSeconds, base.leadInSeconds),
      reactionSeconds: asFiniteNumber(raw.reactionSeconds, base.reactionSeconds),
      frameHoldSeconds: asFiniteNumber(raw.frameHoldSeconds, base.frameHoldSeconds),
      freezeSeconds: asFiniteNumber(raw.freezeSeconds, base.freezeSeconds),
      zoomFactor: asFiniteNumber(raw.zoomFactor, base.zoomFactor),
      focusX: asFiniteNumber(raw.focusX, base.focusX),
      focusY: asFiniteNumber(raw.focusY, base.focusY),
    };
  }
  const dual = (raw ?? {}) as Partial<VideoCompareDualDraft>;
  return {
    mode: 'compare',
    layout: dual.layout && VALID_LAYOUTS.has(dual.layout)
      ? dual.layout
      : DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.layout,
    audioSource: dual.audioSource && VALID_AUDIO_SOURCES.has(dual.audioSource)
      ? dual.audioSource
      : DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.audioSource,
    durationMode: dual.durationMode && VALID_DURATION_MODES.has(dual.durationMode)
      ? dual.durationMode
      : DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.durationMode,
    showLabels: typeof dual.showLabels === 'boolean'
      ? dual.showLabels
      : DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.showLabels,
    originalLabel: sanitizeCompareLabel(dual.originalLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.originalLabel),
    remakeLabel: sanitizeCompareLabel(dual.remakeLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.remakeLabel),
  };
}

export type VideoCompareDualValidationReason =
  | 'need_two_clips'
  | 'invalid_layout'
  | 'invalid_audio_source'
  | 'invalid_duration_mode'
  | 'duration_too_long';

export function validateVideoCompareDualDraft(
  clipCount: number,
  rawDraft: Partial<VideoCompareDualDraft>,
  originalDurationSeconds?: number,
  remakeDurationSeconds?: number,
):
  | { ok: true; draft: VideoCompareDualDraft }
  | { ok: false; reason: VideoCompareDualValidationReason; message: string } {
  if (clipCount !== 2) {
    return {
      ok: false,
      reason: 'need_two_clips',
      message: '双视频分屏对比需要恰好 2 段本地视频',
    };
  }
  const layout = rawDraft.layout ?? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.layout;
  if (!VALID_LAYOUTS.has(layout)) {
    return { ok: false, reason: 'invalid_layout', message: '不支持的分屏布局' };
  }
  const audioSource = rawDraft.audioSource ?? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.audioSource;
  if (!VALID_AUDIO_SOURCES.has(audioSource)) {
    return { ok: false, reason: 'invalid_audio_source', message: '不支持的音轨来源' };
  }
  const durationMode = rawDraft.durationMode ?? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.durationMode;
  if (!VALID_DURATION_MODES.has(durationMode)) {
    return { ok: false, reason: 'invalid_duration_mode', message: '不支持的时长对齐方式' };
  }
  for (const dur of [originalDurationSeconds, remakeDurationSeconds]) {
    if (typeof dur === 'number' && Number.isFinite(dur) && dur > VIDEO_COMPARE_MAX_DURATION_SECONDS) {
      return {
        ok: false,
        reason: 'duration_too_long',
        message: `单段输入视频时长不能超过 ${VIDEO_COMPARE_MAX_DURATION_SECONDS} 秒`,
      };
    }
  }
  return {
    ok: true,
    draft: {
      mode: 'compare',
      layout,
      audioSource,
      durationMode,
      showLabels: rawDraft.showLabels !== false,
      originalLabel: sanitizeCompareLabel(rawDraft.originalLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.originalLabel),
      remakeLabel: sanitizeCompareLabel(rawDraft.remakeLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.remakeLabel),
    },
  };
}

export type VideoCompareSlowmoValidationReason =
  | 'invalid_range'
  | 'span_too_long'
  | 'exceeds_duration'
  | 'duration_too_long'
  | 'invalid_params';

function inRange(val: unknown, min: number, max: number): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

export function validateVideoCompareSlowmoDraft(
  rawDraft: VideoCompareSlowmoDraft,
  sourceDurationSeconds?: number,
):
  | { ok: true; draft: VideoCompareSlowmoDraft }
  | { ok: false; reason: VideoCompareSlowmoValidationReason; message: string } {
  if (
    typeof sourceDurationSeconds === 'number'
    && Number.isFinite(sourceDurationSeconds)
    && sourceDurationSeconds > VIDEO_COMPARE_MAX_DURATION_SECONDS
  ) {
    return {
      ok: false,
      reason: 'duration_too_long',
      message: `输入视频时长不能超过 ${VIDEO_COMPARE_MAX_DURATION_SECONDS} 秒`,
    };
  }
  const { revealStartSeconds: start, revealEndSeconds: end } = rawDraft;
  if (!inRange(start, 0, 86400) || !inRange(end, 0.001, 86400) || end <= start) {
    return {
      ok: false,
      reason: 'invalid_range',
      message: '高光结束时间必须大于起始时间，且起始时间不能小于 0',
    };
  }
  if (end - start > VIDEO_COMPARE_REVEAL_MAX_SPAN_SECONDS + 1e-6) {
    return {
      ok: false,
      reason: 'span_too_long',
      message: `高光区间跨度不能超过 ${VIDEO_COMPARE_REVEAL_MAX_SPAN_SECONDS} 秒`,
    };
  }
  if (
    typeof sourceDurationSeconds === 'number'
    && Number.isFinite(sourceDurationSeconds)
    && sourceDurationSeconds > 0
  ) {
    if (start >= sourceDurationSeconds) {
      return {
        ok: false,
        reason: 'exceeds_duration',
        message: '高光起始时间超出视频总时长',
      };
    }
    if (end > sourceDurationSeconds + VIDEO_COMPARE_DURATION_EPSILON_SECONDS) {
      return {
        ok: false,
        reason: 'exceeds_duration',
        message: '高光结束时间超出视频总时长',
      };
    }
  }
  if (
    !inRange(rawDraft.leadInSeconds, 0, 10)
    || !inRange(rawDraft.reactionSeconds, 0, 10)
    || !inRange(rawDraft.frameHoldSeconds, 0.05, 1.0)
    || !inRange(rawDraft.freezeSeconds, 0, 5)
    || !inRange(rawDraft.zoomFactor, 1.0, 2.5)
    || !inRange(rawDraft.focusX, 0, 1)
    || !inRange(rawDraft.focusY, 0, 1)
  ) {
    return {
      ok: false,
      reason: 'invalid_params',
      message: '慢放参数超出允许范围',
    };
  }
  return {
    ok: true,
    draft: {
      mode: 'reveal_slowmo',
      revealStartSeconds: round3(start),
      revealEndSeconds: round3(end),
      leadInSeconds: round3(rawDraft.leadInSeconds),
      reactionSeconds: round3(rawDraft.reactionSeconds),
      frameHoldSeconds: round3(rawDraft.frameHoldSeconds),
      freezeSeconds: round3(rawDraft.freezeSeconds),
      zoomFactor: round3(rawDraft.zoomFactor),
      focusX: round3(rawDraft.focusX),
      focusY: round3(rawDraft.focusY),
    },
  };
}

/** Build a clean downstream node label with zero middot characters. */
export function buildVideoCompareNodeLabel(
  draft: VideoCompareDraft,
  baseLabel: string,
  layoutLabel?: string,
): string {
  const cleanBase = sanitizeCompareLabel(baseLabel, draft.mode === 'compare' ? '分屏对比' : '慢放对比');
  if (draft.mode === 'compare' && layoutLabel) {
    const cleanLayout = sanitizeCompareLabel(layoutLabel, '');
    if (cleanLayout && !cleanBase.includes(cleanLayout)) {
      return `${cleanBase} ${cleanLayout}`;
    }
  }
  return cleanBase;
}
