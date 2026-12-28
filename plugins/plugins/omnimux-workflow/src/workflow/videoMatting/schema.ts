import { VideoMattingError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoMattingError('invalid-request', message, 400);
}

const MAX_TITLE_LEN = 200;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const VIDEO_MATTING_ENGINES = ['portrait', 'chroma'] as const;
export type VideoMattingEngine = (typeof VIDEO_MATTING_ENGINES)[number];

export const VIDEO_MATTING_MODES = ['fast', 'quality'] as const;
export type VideoMattingMode = (typeof VIDEO_MATTING_MODES)[number];

export const VIDEO_MATTING_BACKGROUNDS = ['transparent', 'green', 'color', 'blur', 'mask'] as const;
export type VideoMattingBackground = (typeof VIDEO_MATTING_BACKGROUNDS)[number];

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

function parseHexColor(raw: unknown, fallback: string, field: string): string {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string' || !HEX_COLOR_RE.test(raw.trim())) {
    invalid(`${field} 必须是 #RRGGBB 格式颜色值`);
  }
  return raw.trim().toLowerCase();
}

function parseBoundedNumber(raw: unknown, fallback: number, min: number, max: number, field: string): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    invalid(`${field} 必须是 ${min} 到 ${max} 之间的数字`);
  }
  return raw;
}

export interface VideoMattingRequest {
  nodeId: string;
  videoPath: string;
  engine?: VideoMattingEngine;
  mode?: VideoMattingMode;
  background?: VideoMattingBackground;
  backgroundColor?: string;
  blurAmount?: number;
  edgeBlur?: number;
  keyColor?: string;
  similarity?: number;
  blend?: number;
  despill?: boolean;
  keepAudio?: boolean;
  title?: string;
}

export interface ParsedVideoMattingRequest {
  nodeId: string;
  videoPath: string;
  engine: VideoMattingEngine;
  mode: VideoMattingMode;
  background: VideoMattingBackground;
  backgroundColor: string;
  blurAmount: number;
  edgeBlur: number;
  keyColor: string;
  similarity: number;
  blend: number;
  despill: boolean;
  keepAudio: boolean;
  title: string;
}

export interface VideoMattingResult {
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType: string;
  engine: VideoMattingEngine;
  background: VideoMattingBackground;
  format: 'webm' | 'mp4';
  audioPreserved: boolean;
  title: string;
}

export interface VideoMattingResponse {
  ok: boolean;
  code: number;
  data: VideoMattingResult | null;
  error?: string;
  message: string;
  upstream?: { code: string; detail?: string };
}

export function parseVideoMattingRequest(raw: unknown): ParsedVideoMattingRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f\x7f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或可访问地址');
  }

  const engineRaw = body.engine === undefined ? 'portrait' : body.engine;
  if (typeof engineRaw !== 'string' || !(VIDEO_MATTING_ENGINES as readonly string[]).includes(engineRaw)) {
    invalid('engine 必须是 portrait 或 chroma');
  }
  const modeRaw = body.mode === undefined ? 'fast' : body.mode;
  if (typeof modeRaw !== 'string' || !(VIDEO_MATTING_MODES as readonly string[]).includes(modeRaw)) {
    invalid('mode 必须是 fast 或 quality');
  }
  const bgRaw = body.background === undefined ? 'transparent' : body.background;
  if (typeof bgRaw !== 'string' || !(VIDEO_MATTING_BACKGROUNDS as readonly string[]).includes(bgRaw)) {
    invalid('background 必须是 transparent、green、color、blur 或 mask');
  }

  if (body.despill !== undefined && typeof body.despill !== 'boolean') {
    invalid('despill 必须是布尔值');
  }
  if (body.keepAudio !== undefined && typeof body.keepAudio !== 'boolean') {
    invalid('keepAudio 必须是布尔值');
  }

  let title = '抠像视频';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    engine: engineRaw as VideoMattingEngine,
    mode: modeRaw as VideoMattingMode,
    background: bgRaw as VideoMattingBackground,
    backgroundColor: parseHexColor(body.backgroundColor, '#00b140', 'backgroundColor'),
    blurAmount: parseBoundedNumber(body.blurAmount, 12, 1, 40, 'blurAmount'),
    edgeBlur: parseBoundedNumber(body.edgeBlur, 1, 0, 12, 'edgeBlur'),
    keyColor: parseHexColor(body.keyColor, '#00b140', 'keyColor'),
    similarity: parseBoundedNumber(body.similarity, 0.15, 0.01, 1.0, 'similarity'),
    blend: parseBoundedNumber(body.blend, 0.08, 0.0, 1.0, 'blend'),
    despill: body.despill ?? true,
    keepAudio: body.keepAudio ?? true,
    title,
  };
}
