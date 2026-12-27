import { VideoFrameCaptureError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoFrameCaptureError('invalid-request', message, 400);
}

export type VideoFrameCaptureMode = 'current' | 'first' | 'last';

const VALID_MODES = new Set<VideoFrameCaptureMode>(['current', 'first', 'last']);
const MAX_TITLE_LEN = 200;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

function clampUtf16Safe(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  const lastCode = value.charCodeAt(maxLen - 1);
  const end = lastCode >= 0xd800 && lastCode <= 0xdbff ? maxLen - 1 : maxLen;
  return value.slice(0, end).trimEnd();
}

function toWellFormedString(value: string): string {
  const candidate = value as string & { toWellFormed?: () => string };
  if (typeof candidate.toWellFormed === 'function') return candidate.toWellFormed();
  return value.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
}

export function sanitizeVideoFrameCaptureTitle(raw: string, maxLen: number = MAX_TITLE_LEN): string {
  const cleaned = toWellFormedString(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return clampUtf16Safe(cleaned, maxLen);
}

export interface VideoFrameCaptureRequest {
  nodeId: string;
  videoPath: string;
  mode: VideoFrameCaptureMode;
  timeSeconds?: number;
  title?: string;
}

export interface ParsedVideoFrameCaptureRequest {
  nodeId: string;
  videoPath: string;
  mode: VideoFrameCaptureMode;
  timeSeconds?: number;
  title: string;
}

export function parseVideoFrameCaptureRequest(raw: unknown): ParsedVideoFrameCaptureRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或可访问地址');
  }
  if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as VideoFrameCaptureMode)) {
    invalid('mode 必须是 current、first 或 last');
  }
  const mode = body.mode as VideoFrameCaptureMode;

  let timeSeconds: number | undefined;
  if (body.timeSeconds !== undefined) {
    if (typeof body.timeSeconds !== 'number' || !Number.isFinite(body.timeSeconds) || body.timeSeconds < 0) {
      invalid('timeSeconds 必须是大于等于 0 的有限数值');
    }
    timeSeconds = body.timeSeconds;
  } else if (mode === 'current') {
    timeSeconds = 0;
  }

  let title = mode === 'first' ? '首帧截图' : mode === 'last' ? '尾帧截图' : '当前帧截图';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      invalid('title 必须是字符串');
    }
    const cleaned = sanitizeVideoFrameCaptureTitle(body.title, MAX_TITLE_LEN);
    if (cleaned) {
      title = cleaned;
    }
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    mode,
    ...(timeSeconds !== undefined ? { timeSeconds } : {}),
    title,
  };
}

export interface VideoFrameCaptureResult {
  imagePath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: 'image/png';
  sizeBytes: number;
  width?: number;
  height?: number;
  mode: VideoFrameCaptureMode;
  timeSeconds?: number;
  title: string;
}

export interface VideoFrameCaptureResponse {
  ok: boolean;
  code: number;
  data: VideoFrameCaptureResult | null;
  message: string;
  error?: string;
  upstream?: { code: string };
}
