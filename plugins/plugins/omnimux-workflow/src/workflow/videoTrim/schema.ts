import { VideoTrimError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoTrimError('invalid-request', message, 400);
}

export const MIN_TRIM_DURATION_SECONDS = 0.1;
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

function sanitizeTitle(raw: string): string {
  const cleaned = toWellFormedString(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return clampUtf16Safe(cleaned, MAX_TITLE_LEN);
}

export interface VideoTrimRequest {
  nodeId: string;
  videoPath: string;
  startSeconds: number;
  endSeconds: number;
  keepAudio?: boolean;
  precise?: boolean;
  title?: string;
}

export interface ParsedVideoTrimRequest {
  nodeId: string;
  videoPath: string;
  startSeconds: number;
  endSeconds: number;
  keepAudio: boolean;
  precise: boolean;
  title: string;
}

export function parseVideoTrimRequest(raw: unknown): ParsedVideoTrimRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或可访问地址');
  }
  if (typeof body.startSeconds !== 'number' || !Number.isFinite(body.startSeconds) || body.startSeconds < 0) {
    invalid('startSeconds 必须是大于等于 0 的有限数值');
  }
  if (typeof body.endSeconds !== 'number' || !Number.isFinite(body.endSeconds) || body.endSeconds <= body.startSeconds) {
    invalid('endSeconds 必须是大于 startSeconds 的有限数值');
  }
  const startSeconds = Number(body.startSeconds.toFixed(3));
  const endSeconds = Number(body.endSeconds.toFixed(3));
  if (endSeconds - startSeconds < MIN_TRIM_DURATION_SECONDS - 1e-6) {
    invalid(`截取时长不得短于 ${MIN_TRIM_DURATION_SECONDS} 秒`);
  }
  if (body.keepAudio !== undefined && typeof body.keepAudio !== 'boolean') {
    invalid('keepAudio 必须是布尔值');
  }
  if (body.precise !== undefined && typeof body.precise !== 'boolean') {
    invalid('precise 必须是布尔值');
  }

  let title = '截取片段';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      invalid('title 必须是字符串');
    }
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    startSeconds,
    endSeconds,
    keepAudio: body.keepAudio ?? true,
    precise: body.precise ?? true,
    title,
  };
}

export interface VideoTrimResult {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: 'video/mp4';
  sizeBytes: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  keepAudio: boolean;
  title: string;
}

export interface VideoTrimResponse {
  ok: boolean;
  code: number;
  data: VideoTrimResult | null;
  message: string;
  error?: string;
  upstream?: { code: string };
}
