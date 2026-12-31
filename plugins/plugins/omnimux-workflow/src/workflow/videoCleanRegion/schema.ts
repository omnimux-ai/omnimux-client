import { VideoCleanRegionError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoCleanRegionError('invalid-request', message, 400);
}

export const MAX_CLEAN_REGIONS = 32;
export const MIN_CLEAN_REGION_EDGE = 0.005;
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

export type SubtitleRemoveMode = 'auto' | 'box';
export type SubtitleCleanMethod = 'auto' | 'delogo' | 'blur';

export interface CleanRegionBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VideoCleanRegionRequest {
  nodeId: string;
  videoPath: string;
  mode: SubtitleRemoveMode;
  regions?: CleanRegionBox[];
  method?: SubtitleCleanMethod;
  keepAudio?: boolean;
  durationSeconds?: number;
  title?: string;
}

export interface ParsedVideoCleanRegionRequest {
  nodeId: string;
  videoPath: string;
  mode: SubtitleRemoveMode;
  regions?: CleanRegionBox[];
  method: SubtitleCleanMethod;
  keepAudio: boolean;
  durationSeconds?: number;
  title: string;
}

function readNum(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    invalid(`${label} 必须是位于 [${min}, ${max}] 的有限数值`);
  }
  return value;
}

function parseBox(raw: unknown, idx: number): CleanRegionBox {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid(`regions[${idx}] 必须是包含 x、y、w、h 的对象`);
  }
  const r = raw as Record<string, unknown>;
  const x = readNum(r.x, `regions[${idx}].x`, 0, 0.995);
  const y = readNum(r.y, `regions[${idx}].y`, 0, 0.995);
  const w = readNum(r.w, `regions[${idx}].w`, MIN_CLEAN_REGION_EDGE, 1);
  const h = readNum(r.h, `regions[${idx}].h`, MIN_CLEAN_REGION_EDGE, 1);
  if (x + w > 1.001 || y + h > 1.001) {
    invalid(`regions[${idx}] 超出归一化 [0, 1] 边界`);
  }
  return {
    x: Number(x.toFixed(6)),
    y: Number(y.toFixed(6)),
    w: Number(Math.min(w, 1 - x).toFixed(6)),
    h: Number(Math.min(h, 1 - y).toFixed(6)),
  };
}

const VALID_METHODS = new Set<SubtitleCleanMethod>(['auto', 'delogo', 'blur']);

export function parseVideoCleanRegionRequest(raw: unknown): ParsedVideoCleanRegionRequest {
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
  if (body.mode !== 'auto' && body.mode !== 'box') {
    invalid('mode 必须是 auto 或 box');
  }
  const method = (body.method ?? 'auto') as SubtitleCleanMethod;
  if (typeof method !== 'string' || !VALID_METHODS.has(method)) {
    invalid('method 必须是 auto、delogo 或 blur');
  }
  if (body.keepAudio !== undefined && typeof body.keepAudio !== 'boolean') {
    invalid('keepAudio 必须是布尔值');
  }

  let regions: CleanRegionBox[] | undefined;
  if (body.mode === 'box') {
    if (!Array.isArray(body.regions) || body.regions.length < 1 || body.regions.length > MAX_CLEAN_REGIONS) {
      invalid(`框选模式必须提供 1 到 ${MAX_CLEAN_REGIONS} 个选框`);
    }
    regions = body.regions.map((item, idx) => parseBox(item, idx));
  } else if (body.regions !== undefined) {
    invalid('智能模式不应传入 regions 参数');
  }

  let durationSeconds: number | undefined;
  if (body.durationSeconds !== undefined) {
    durationSeconds = readNum(body.durationSeconds, 'durationSeconds', 0.01, 86400);
  }

  let title = body.mode === 'auto' ? '智能去字幕' : '框选去字幕';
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
    mode: body.mode,
    ...(regions ? { regions } : {}),
    method,
    keepAudio: body.keepAudio ?? true,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    title,
  };
}

export interface VideoCleanRegionResult {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: 'video/mp4';
  sizeBytes: number;
  mode: SubtitleRemoveMode;
  method?: SubtitleCleanMethod;
  regionCount: number;
  keepAudio: boolean;
  title: string;
}

export interface VideoCleanRegionResponse {
  ok: boolean;
  code: number;
  data: VideoCleanRegionResult | null;
  message: string;
  error?: string;
  upstream?: { code: string };
}
