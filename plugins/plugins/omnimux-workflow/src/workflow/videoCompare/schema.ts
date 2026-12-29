import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS,
  sanitizeCompareLabel,
  validateVideoCompareDualDraft,
  validateVideoCompareSlowmoDraft,
  type VideoCompareAudioSource,
  type VideoCompareDurationMode,
  type VideoCompareLayout,
  type VideoCompareMode,
} from '../../shared/videoTools/videoCompareContract.ts';
import { VideoCompareError } from './errors.ts';

export interface VideoCompareClipInput {
  nodeId: string;
  videoPath: string;
}

export interface VideoCompareDualRequest {
  mode: 'compare';
  original: VideoCompareClipInput;
  remake: VideoCompareClipInput;
  layout?: VideoCompareLayout;
  audioSource?: VideoCompareAudioSource;
  durationMode?: VideoCompareDurationMode;
  showLabels?: boolean;
  originalLabel?: string;
  remakeLabel?: string;
  title?: string;
}

export interface VideoCompareSlowmoRequest {
  mode: 'reveal_slowmo';
  original: VideoCompareClipInput;
  revealStartSeconds: number;
  revealEndSeconds: number;
  leadInSeconds?: number;
  reactionSeconds?: number;
  frameHoldSeconds?: number;
  freezeSeconds?: number;
  zoomFactor?: number;
  focusX?: number;
  focusY?: number;
  title?: string;
}

export type VideoCompareRequest = VideoCompareDualRequest | VideoCompareSlowmoRequest;

export interface ParsedVideoCompareDualRequest {
  mode: 'compare';
  original: VideoCompareClipInput;
  remake: VideoCompareClipInput;
  layout: VideoCompareLayout;
  audioSource: VideoCompareAudioSource;
  durationMode: VideoCompareDurationMode;
  showLabels: boolean;
  originalLabel: string;
  remakeLabel: string;
  title?: string;
}

export interface ParsedVideoCompareSlowmoRequest {
  mode: 'reveal_slowmo';
  original: VideoCompareClipInput;
  revealStartSeconds: number;
  revealEndSeconds: number;
  leadInSeconds: number;
  reactionSeconds: number;
  frameHoldSeconds: number;
  freezeSeconds: number;
  zoomFactor: number;
  focusX: number;
  focusY: number;
  title?: string;
}

export type ParsedVideoCompareRequest = ParsedVideoCompareDualRequest | ParsedVideoCompareSlowmoRequest;

export interface VideoCompareResult {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSeconds: number;
  hasAudio: boolean;
  mode: VideoCompareMode;
  layout?: VideoCompareLayout;
  audioSource?: VideoCompareAudioSource;
  durationMode?: VideoCompareDurationMode;
  labelsApplied?: boolean;
  degraded?: string[];
  title?: string;
}

export interface VideoCompareResponse {
  ok: true;
  code: 0;
  data: VideoCompareResult;
  message: string;
}

function parseClipInput(raw: unknown, fieldName: string): VideoCompareClipInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new VideoCompareError('invalid-request', `缺少有效的 ${fieldName} 视频参数`, 400);
  }
  const obj = raw as Record<string, unknown>;
  const nodeId = typeof obj.nodeId === 'string' ? obj.nodeId.trim() : '';
  const videoPath = typeof obj.videoPath === 'string' ? obj.videoPath.trim() : '';
  if (!nodeId || nodeId.length > 160) {
    throw new VideoCompareError('invalid-request', `${fieldName} 缺少有效节点标识`, 400);
  }
  if (!videoPath || videoPath.length > 2048 || videoPath.includes('\0')) {
    throw new VideoCompareError('invalid-request', `${fieldName} 视频路径无效`, 400);
  }
  return { nodeId, videoPath };
}

function parseTitle(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new VideoCompareError('invalid-request', '标题格式无效', 400);
  }
  const trimmed = raw.trim();
  if (trimmed.length > 120) {
    throw new VideoCompareError('invalid-request', '标题长度不能超过 120 个字符', 400);
  }
  return trimmed || undefined;
}

function parseOptionalNumber(raw: unknown, fallback: number, fieldName: string): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new VideoCompareError('invalid-request', `${fieldName} 必须为有效数值`, 400);
  }
  return raw;
}

export function parseVideoCompareRequest(rawBody: unknown): ParsedVideoCompareRequest {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new VideoCompareError('invalid-request', '请求体格式无效', 400);
  }
  const body = rawBody as Record<string, unknown>;
  const mode = body.mode;
  const title = parseTitle(body.title);

  if (mode === 'compare') {
    const original = parseClipInput(body.original, '原视频');
    const remake = parseClipInput(body.remake, '对比视频');
    if (body.showLabels !== undefined && typeof body.showLabels !== 'boolean') {
      throw new VideoCompareError('invalid-request', 'showLabels 必须为布尔值', 400);
    }
    if (body.originalLabel !== undefined && typeof body.originalLabel !== 'string') {
      throw new VideoCompareError('invalid-request', 'originalLabel 必须为字符串', 400);
    }
    if (body.remakeLabel !== undefined && typeof body.remakeLabel !== 'string') {
      throw new VideoCompareError('invalid-request', 'remakeLabel 必须为字符串', 400);
    }
    const validated = validateVideoCompareDualDraft(2, {
      mode: 'compare',
      layout: body.layout === undefined ? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.layout : (body.layout as VideoCompareLayout),
      audioSource: body.audioSource === undefined ? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.audioSource : (body.audioSource as VideoCompareAudioSource),
      durationMode: body.durationMode === undefined ? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.durationMode : (body.durationMode as VideoCompareDurationMode),
      showLabels: body.showLabels === undefined ? DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.showLabels : body.showLabels,
      originalLabel: sanitizeCompareLabel(body.originalLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.originalLabel),
      remakeLabel: sanitizeCompareLabel(body.remakeLabel, DEFAULT_VIDEO_COMPARE_DUAL_DRAFT.remakeLabel),
    });
    if (!validated.ok) {
      throw new VideoCompareError('invalid-request', validated.message, 400);
    }
    return {
      mode: 'compare',
      original,
      remake,
      layout: validated.draft.layout,
      audioSource: validated.draft.audioSource,
      durationMode: validated.draft.durationMode,
      showLabels: validated.draft.showLabels,
      originalLabel: validated.draft.originalLabel,
      remakeLabel: validated.draft.remakeLabel,
      ...(title ? { title } : {}),
    };
  }

  if (mode === 'reveal_slowmo') {
    const original = parseClipInput(body.original, '源视频');
    if (typeof body.revealStartSeconds !== 'number' || !Number.isFinite(body.revealStartSeconds)) {
      throw new VideoCompareError('invalid-request', 'revealStartSeconds 必须为有效数值', 400);
    }
    if (typeof body.revealEndSeconds !== 'number' || !Number.isFinite(body.revealEndSeconds)) {
      throw new VideoCompareError('invalid-request', 'revealEndSeconds 必须为有效数值', 400);
    }
    const validated = validateVideoCompareSlowmoDraft({
      mode: 'reveal_slowmo',
      revealStartSeconds: body.revealStartSeconds,
      revealEndSeconds: body.revealEndSeconds,
      leadInSeconds: parseOptionalNumber(body.leadInSeconds, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.leadInSeconds, 'leadInSeconds'),
      reactionSeconds: parseOptionalNumber(body.reactionSeconds, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.reactionSeconds, 'reactionSeconds'),
      frameHoldSeconds: parseOptionalNumber(body.frameHoldSeconds, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.frameHoldSeconds, 'frameHoldSeconds'),
      freezeSeconds: parseOptionalNumber(body.freezeSeconds, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.freezeSeconds, 'freezeSeconds'),
      zoomFactor: parseOptionalNumber(body.zoomFactor, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.zoomFactor, 'zoomFactor'),
      focusX: parseOptionalNumber(body.focusX, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.focusX, 'focusX'),
      focusY: parseOptionalNumber(body.focusY, DEFAULT_VIDEO_COMPARE_SLOWMO_BASICS.focusY, 'focusY'),
    });
    if (!validated.ok) {
      throw new VideoCompareError(
        validated.reason === 'invalid_range' || validated.reason === 'span_too_long' ? 'invalid-range' : 'invalid-request',
        validated.message,
        400,
      );
    }
    return {
      mode: 'reveal_slowmo',
      original,
      revealStartSeconds: validated.draft.revealStartSeconds,
      revealEndSeconds: validated.draft.revealEndSeconds,
      leadInSeconds: validated.draft.leadInSeconds,
      reactionSeconds: validated.draft.reactionSeconds,
      frameHoldSeconds: validated.draft.frameHoldSeconds,
      freezeSeconds: validated.draft.freezeSeconds,
      zoomFactor: validated.draft.zoomFactor,
      focusX: validated.draft.focusX,
      focusY: validated.draft.focusY,
      ...(title ? { title } : {}),
    };
  }

  throw new VideoCompareError('invalid-request', '不支持的对比模式，请传入 compare 或 reveal_slowmo', 400);
}
