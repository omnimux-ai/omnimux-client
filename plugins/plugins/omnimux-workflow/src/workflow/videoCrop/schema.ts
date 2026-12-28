import { VideoCropError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoCropError('invalid-request', message, 400);
}

export const MIN_NORMALIZED_CROP = 0.05;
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

export interface VideoCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoCropRequest {
  nodeId: string;
  videoPath: string;
  crop: VideoCropRect;
  normalized?: boolean;
  keepAudio?: boolean;
  durationSeconds?: number;
  title?: string;
}

export interface ParsedVideoCropRequest {
  nodeId: string;
  videoPath: string;
  crop: VideoCropRect;
  normalized: boolean;
  keepAudio: boolean;
  durationSeconds?: number;
  title: string;
}

function readFiniteNumber(value: unknown, label: string, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    invalid(`${label} 必须是大于等于 ${min} 的有限数值`);
  }
  return value;
}

export function parseVideoCropRequest(raw: unknown): ParsedVideoCropRequest {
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
  if (body.normalized !== undefined && typeof body.normalized !== 'boolean') {
    invalid('normalized 必须是布尔值');
  }
  if (body.keepAudio !== undefined && typeof body.keepAudio !== 'boolean') {
    invalid('keepAudio 必须是布尔值');
  }
  if (!body.crop || typeof body.crop !== 'object' || Array.isArray(body.crop)) {
    invalid('crop 必须是包含 x、y、width、height 的对象');
  }
  const normalized = body.normalized ?? true;
  const rawCrop = body.crop as Record<string, unknown>;
  const x = readFiniteNumber(rawCrop.x, 'crop.x', 0);
  const y = readFiniteNumber(rawCrop.y, 'crop.y', 0);
  const width = readFiniteNumber(rawCrop.width, 'crop.width', normalized ? MIN_NORMALIZED_CROP : 2);
  const height = readFiniteNumber(rawCrop.height, 'crop.height', normalized ? MIN_NORMALIZED_CROP : 2);

  if (normalized) {
    if (x >= 1 || y >= 1 || width > 1 || height > 1 || x + width > 1.001 || y + height > 1.001) {
      invalid('归一化裁切区域必须位于 [0, 1] 范围内');
    }
  }

  let durationSeconds: number | undefined;
  if (body.durationSeconds !== undefined) {
    durationSeconds = readFiniteNumber(body.durationSeconds, 'durationSeconds', 0.01);
  }

  let title = '裁切视频';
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
    crop: normalized
      ? {
          x: Number(x.toFixed(6)),
          y: Number(y.toFixed(6)),
          width: Number(Math.min(width, 1 - x).toFixed(6)),
          height: Number(Math.min(height, 1 - y).toFixed(6)),
        }
      : {
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        },
    normalized,
    keepAudio: body.keepAudio ?? true,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    title,
  };
}

export interface VideoCropResult {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: 'video/mp4';
  sizeBytes: number;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  keepAudio: boolean;
  title: string;
}

export interface VideoCropResponse {
  ok: boolean;
  code: number;
  data: VideoCropResult | null;
  message: string;
  error?: string;
  upstream?: { code: string };
}
