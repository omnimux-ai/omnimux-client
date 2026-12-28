/**
 * Shared contract for automatic scene detection and batch shot splitting (`video-scene-split`).
 */

export const VIDEO_SCENE_SPLIT_MIN_CLIPS = 1;
export const VIDEO_SCENE_SPLIT_MAX_CLIPS = 20;
export const VIDEO_SCENE_SPLIT_MIN_SOURCE_DURATION_SECONDS = 0.5;
export const VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS = 600;
export const VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS = 0.1;

export type VideoSceneSplitSensitivity = 'high' | 'medium' | 'low';

export const SCENE_SPLIT_SENSITIVITY_THRESHOLDS: Record<VideoSceneSplitSensitivity, number> = {
  high: 0.22,
  medium: 0.30,
  low: 0.42,
};

export const VIDEO_SCENE_SPLIT_MIN_SHOT_PRESETS = [0.5, 1, 2] as const;

export interface VideoSceneSplitDetectDraft {
  sensitivity: VideoSceneSplitSensitivity;
  minShotSeconds: number;
}

export const DEFAULT_SCENE_SPLIT_DETECT_DRAFT: VideoSceneSplitDetectDraft = {
  sensitivity: 'medium',
  minShotSeconds: 0.5,
};

export interface VideoSceneSplitSegment {
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function normalizeSceneSplitDetectDraft(
  raw?: Partial<VideoSceneSplitDetectDraft> | null,
): VideoSceneSplitDetectDraft {
  const sensitivity: VideoSceneSplitSensitivity =
    raw?.sensitivity === 'high' || raw?.sensitivity === 'low' ? raw.sensitivity : 'medium';
  const rawMinShot = Number(raw?.minShotSeconds);
  const minShotSeconds =
    Number.isFinite(rawMinShot) && rawMinShot >= 0.2 && rawMinShot <= 30
      ? Number(rawMinShot.toFixed(2))
      : DEFAULT_SCENE_SPLIT_DETECT_DRAFT.minShotSeconds;
  return { sensitivity, minShotSeconds };
}

const REMOTE_OR_PROTOCOL_REL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]+:|\/\/)/;

/** Pick the first non-empty local video path, skipping whitespace-only and remote URLs. */
export function pickLocalVideoPath(data?: Record<string, unknown>): string {
  if (!data) return '';
  for (const key of ['realPath', 'relativePath', 'mediaUrl', 'previewUrl'] as const) {
    const val = data[key];
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (!trimmed || REMOTE_OR_PROTOCOL_REL_RE.test(trimmed)) continue;
    return trimmed;
  }
  return '';
}

const SCENE_SPLIT_ERROR_I18N_KEYS = {
  'invalid-id': 'videoSceneSplit.errCode.invalidId',
  'workspace-not-found': 'videoSceneSplit.errCode.workspaceNotFound',
  'not-local': 'videoSceneSplit.errCode.notLocal',
  'path-denied': 'videoSceneSplit.errCode.pathDenied',
  'invalid-request': 'videoSceneSplit.errCode.invalidRequest',
  'video-not-found': 'videoSceneSplit.errCode.videoNotFound',
  'service-unavailable': 'videoSceneSplit.errCode.serviceUnavailable',
  'ffmpeg-missing': 'videoSceneSplit.errCode.ffmpegMissing',
  timeout: 'videoSceneSplit.errCode.timeout',
  canceled: 'videoSceneSplit.errCode.canceled',
  'split-failed': 'videoSceneSplit.errCode.splitFailed',
} as const;

export type SceneSplitErrorI18nKey = (typeof SCENE_SPLIT_ERROR_I18N_KEYS)[keyof typeof SCENE_SPLIT_ERROR_I18N_KEYS];

/** Map known host error codes to symmetrical i18n keys without leaking raw Chinese messages. */
export function resolveSceneSplitErrorKey(errorCode?: string | null): SceneSplitErrorI18nKey | null {
  if (typeof errorCode !== 'string') return null;
  return Object.hasOwn(SCENE_SPLIT_ERROR_I18N_KEYS, errorCode)
    ? SCENE_SPLIT_ERROR_I18N_KEYS[errorCode as keyof typeof SCENE_SPLIT_ERROR_I18N_KEYS]
    : null;
}

function finalizeSegments(rawPairs: Array<{ start: number; end: number }>, totalDuration: number): VideoSceneSplitSegment[] {
  const safeTotal = Number.isFinite(totalDuration) && totalDuration > 0 ? round3(totalDuration) : 0;
  if (safeTotal <= 0) return [];

  const cleaned: Array<{ start: number; end: number }> = [];
  let pendingStart: number | null = null;
  for (const pair of rawPairs) {
    const start = Math.max(0, Math.min(safeTotal, round3(pair.start)));
    const end = Math.max(0, Math.min(safeTotal, round3(pair.end)));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 0.05) continue;
    const effectiveStart: number = pendingStart !== null ? Math.min(pendingStart, start) : start;
    if (end - effectiveStart < VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS) {
      if (cleaned.length > 0) {
        cleaned[cleaned.length - 1]!.end = Math.max(cleaned[cleaned.length - 1]!.end, end);
      } else {
        pendingStart = effectiveStart;
      }
      continue;
    }
    pendingStart = null;
    cleaned.push({ start: effectiveStart, end });
  }

  if (cleaned.length === 0) {
    return [{
      index: 1,
      startSeconds: 0,
      endSeconds: safeTotal,
      durationSeconds: safeTotal,
    }];
  }

  return cleaned.map((seg, idx) => ({
    index: idx + 1,
    startSeconds: seg.start,
    endSeconds: seg.end,
    durationSeconds: round3(seg.end - seg.start),
  }));
}

/**
 * Normalize either adaptive `result.shots` or legacy ffmpeg `result.scenes`
 * from `omnimux-video`'s `video_scene_detect` into contiguous shot segments.
 */
export function normalizeDetectedShots(
  detectResult: Record<string, unknown> | undefined | null,
  totalDurationSeconds: number,
): VideoSceneSplitSegment[] {
  const safeTotal = Number.isFinite(totalDurationSeconds) && totalDurationSeconds > 0
    ? totalDurationSeconds
    : Number(detectResult?.duration ?? 0);
  if (!Number.isFinite(safeTotal) || safeTotal <= 0) return [];

  const rawShots = detectResult?.shots;
  if (Array.isArray(rawShots) && rawShots.length > 0) {
    const pairs: Array<{ start: number; end: number }> = [];
    for (const item of rawShots) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const start = Number(obj.start);
      const end = Number.isFinite(Number(obj.end))
        ? Number(obj.end)
        : (Number.isFinite(Number(obj.duration)) ? start + Number(obj.duration) : Number.NaN);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        pairs.push({ start, end });
      }
    }
    if (pairs.length > 0) return finalizeSegments(pairs, safeTotal);
  }

  const rawScenes = detectResult?.scenes;
  if (Array.isArray(rawScenes) && rawScenes.length > 0) {
    const cutPoints = rawScenes
      .map((item) => (item && typeof item === 'object' ? Number((item as Record<string, unknown>).start) : Number.NaN))
      .filter((t) => Number.isFinite(t) && t >= VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS && t <= safeTotal - VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS)
      .sort((a, b) => a - b);
    const deduped: number[] = [];
    for (const t of cutPoints) {
      if (deduped.length === 0 || t - deduped[deduped.length - 1]! >= VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS) {
        deduped.push(t);
      }
    }
    const boundaries = [0, ...deduped, safeTotal];
    const pairs: Array<{ start: number; end: number }> = [];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      pairs.push({ start: boundaries[i]!, end: boundaries[i + 1]! });
    }
    return finalizeSegments(pairs, safeTotal);
  }

  return finalizeSegments([{ start: 0, end: safeTotal }], safeTotal);
}

/** Merge `shots[index]` into `shots[index - 1]` and re-index sequentially from 1. */
export function mergeShotWithPrevious(
  shots: readonly VideoSceneSplitSegment[],
  index: number,
): VideoSceneSplitSegment[] {
  if (index <= 0 || index >= shots.length) return [...shots];
  const next: VideoSceneSplitSegment[] = [];
  for (let i = 0; i < shots.length; i += 1) {
    if (i === index - 1) {
      const a = shots[i]!;
      const b = shots[index]!;
      const startSeconds = round3(Math.min(a.startSeconds, b.startSeconds));
      const endSeconds = round3(Math.max(a.endSeconds, b.endSeconds));
      next.push({
        index: next.length + 1,
        startSeconds,
        endSeconds,
        durationSeconds: round3(endSeconds - startSeconds),
      });
      i += 1;
      continue;
    }
    const cur = shots[i]!;
    next.push({ ...cur, index: next.length + 1 });
  }
  return next;
}

export type SceneSplitValidationReason =
  | 'empty_selection'
  | 'too_many_clips'
  | 'invalid_segment'
  | 'source_too_long';

export function validateSceneSplitSelection(
  selectedSegments: readonly VideoSceneSplitSegment[],
  sourceDurationSeconds?: number,
): { ok: true } | { ok: false; reason: SceneSplitValidationReason } {
  if (
    typeof sourceDurationSeconds === 'number'
    && Number.isFinite(sourceDurationSeconds)
    && sourceDurationSeconds > VIDEO_SCENE_SPLIT_MAX_SOURCE_DURATION_SECONDS
  ) {
    return { ok: false, reason: 'source_too_long' };
  }
  if (!Array.isArray(selectedSegments) || selectedSegments.length < VIDEO_SCENE_SPLIT_MIN_CLIPS) {
    return { ok: false, reason: 'empty_selection' };
  }
  if (selectedSegments.length > VIDEO_SCENE_SPLIT_MAX_CLIPS) {
    return { ok: false, reason: 'too_many_clips' };
  }
  for (const seg of selectedSegments) {
    if (
      !Number.isFinite(seg.startSeconds)
      || !Number.isFinite(seg.endSeconds)
      || seg.startSeconds < 0
      || seg.endSeconds - seg.startSeconds < VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS
    ) {
      return { ok: false, reason: 'invalid_segment' };
    }
  }
  return { ok: true };
}

export function buildSceneSplitNodeLabel(
  baseLabel: string | undefined,
  segmentIndex: number,
  prefix = '镜头',
): string {
  const safeIdx = Number.isInteger(segmentIndex) && segmentIndex > 0 ? segmentIndex : 1;
  const trimmed = typeof baseLabel === 'string' ? baseLabel.replace(/\s+/g, ' ').trim() : '';
  const safePrefix = prefix.trim() || '镜头';
  if (trimmed) {
    const shortBase = trimmed.length > 24 ? `${trimmed.slice(0, 24)}` : trimmed;
    return `${shortBase} ${safePrefix} ${safeIdx}`;
  }
  return `${safePrefix} ${safeIdx}`;
}
