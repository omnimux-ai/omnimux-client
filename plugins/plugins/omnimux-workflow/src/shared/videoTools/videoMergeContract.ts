/**
 * Shared contract for multi-select local video merging (`video_merge`).
 */

export const VIDEO_MERGE_MIN_CLIPS = 2;
export const VIDEO_MERGE_MAX_CLIPS = 20;
export const VIDEO_MERGE_MAX_AUTO_DURATION_SECONDS = 600;
export const VIDEO_MERGE_MAX_COPY_DURATION_SECONDS = 3600;

export type VideoMergeMode = 'auto' | 'copy';

export interface VideoMergeDraft {
  mode: VideoMergeMode;
  keepAudio: boolean;
}

export const DEFAULT_VIDEO_MERGE_DRAFT: VideoMergeDraft = {
  mode: 'auto',
  keepAudio: true,
};

export interface VideoMergeClipSummary {
  nodeId: string;
  label: string;
  videoPath: string;
  durationSeconds?: number;
  width?: number;
  height?: number;
  previewUrl?: string;
}

export type VideoMergeValidationReason =
  | 'too_few_clips'
  | 'too_many_clips'
  | 'invalid_mode'
  | 'too_long';

export type VideoMergeValidationResult =
  | {
      ok: true;
      draft: VideoMergeDraft;
      estimatedDurationSeconds: number | null;
    }
  | {
      ok: false;
      reason: VideoMergeValidationReason;
      message: string;
      estimatedDurationSeconds: number | null;
    };

export function normalizeVideoMergeDraft(raw?: Partial<VideoMergeDraft> | null): VideoMergeDraft {
  const mode: VideoMergeMode = raw?.mode === 'copy' ? 'copy' : 'auto';
  const keepAudio = raw?.keepAudio !== false;
  return { mode, keepAudio };
}

export function validateVideoMergeRequestDraft(
  clipCount: number,
  rawDraft?: Partial<VideoMergeDraft> | null,
  knownTotalDurationSeconds?: number,
): VideoMergeValidationResult {
  const estimated =
    typeof knownTotalDurationSeconds === 'number'
    && Number.isFinite(knownTotalDurationSeconds)
    && knownTotalDurationSeconds > 0
      ? Number(knownTotalDurationSeconds.toFixed(2))
      : null;

  if (!Number.isInteger(clipCount) || clipCount < VIDEO_MERGE_MIN_CLIPS) {
    return {
      ok: false,
      reason: 'too_few_clips',
      message: `至少需要 ${VIDEO_MERGE_MIN_CLIPS} 段视频才能拼接`,
      estimatedDurationSeconds: estimated,
    };
  }

  if (clipCount > VIDEO_MERGE_MAX_CLIPS) {
    return {
      ok: false,
      reason: 'too_many_clips',
      message: `单次最多支持拼接 ${VIDEO_MERGE_MAX_CLIPS} 段视频`,
      estimatedDurationSeconds: estimated,
    };
  }

  if (rawDraft?.mode !== undefined && rawDraft.mode !== 'auto' && rawDraft.mode !== 'copy') {
    return {
      ok: false,
      reason: 'invalid_mode',
      message: '不支持的拼接模式',
      estimatedDurationSeconds: estimated,
    };
  }

  const draft = normalizeVideoMergeDraft(rawDraft);
  const limit = draft.mode === 'copy'
    ? VIDEO_MERGE_MAX_COPY_DURATION_SECONDS
    : VIDEO_MERGE_MAX_AUTO_DURATION_SECONDS;

  if (estimated !== null && estimated > limit) {
    return {
      ok: false,
      reason: 'too_long',
      message: draft.mode === 'auto'
        ? `自动兼容模式总时长不能超过 ${limit} 秒，请移除部分片段或切换为仅无损直拼`
        : `拼接总时长不能超过 ${limit} 秒`,
      estimatedDurationSeconds: estimated,
    };
  }

  return {
    ok: true,
    draft,
    estimatedDurationSeconds: estimated,
  };
}

export function buildVideoMergeNodeLabel(clipCount: number, baseLabel?: string): string {
  const count = Number.isInteger(clipCount) && clipCount > 0 ? clipCount : VIDEO_MERGE_MIN_CLIPS;
  const trimmed = typeof baseLabel === 'string' ? baseLabel.trim() : '';
  if (trimmed) {
    return `${trimmed} (${count})`;
  }
  return `拼接视频 (${count}段)`;
}
