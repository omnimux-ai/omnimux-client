import { VideoSeparateAvError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoSeparateAvError('invalid-request', message, 400);
}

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

export function sanitizeSeparateTitle(raw: string): string {
  const cleaned = toWellFormedString(raw).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return clampUtf16Safe(cleaned, MAX_TITLE_LEN);
}

export type SeparateAvMode = 'av' | 'vocals' | 'music';
export type SeparateAvAudioFormat = 'mp3' | 'm4a';
export type SeparateAvOnly = 'video' | 'audio';

export interface VideoSeparateAvRequest {
  nodeId: string;
  videoPath: string;
  mode: SeparateAvMode;
  only?: SeparateAvOnly;
  outputFormat?: SeparateAvAudioFormat;
  durationSeconds?: number;
  title?: string;
}

export interface ParsedVideoSeparateAvRequest {
  nodeId: string;
  videoPath: string;
  mode: SeparateAvMode;
  only?: SeparateAvOnly;
  outputFormat: SeparateAvAudioFormat;
  durationSeconds?: number;
  title: string;
}

const VALID_MODES = new Set<SeparateAvMode>(['av', 'vocals', 'music']);
const VALID_FORMATS = new Set<SeparateAvAudioFormat>(['mp3', 'm4a']);
const DEFAULT_TITLES: Record<SeparateAvMode, string> = {
  av: '音视频分离',
  vocals: '提取人声',
  music: '提取伴奏',
};

export function parseVideoSeparateAvRequest(raw: unknown): ParsedVideoSeparateAvRequest {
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
  if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as SeparateAvMode)) {
    invalid('mode 必须是 av、vocals 或 music');
  }
  const mode = body.mode as SeparateAvMode;

  let only: SeparateAvOnly | undefined;
  if (body.only !== undefined) {
    if (mode !== 'av') {
      invalid('only 参数仅支持 av 模式');
    }
    if (body.only !== 'video' && body.only !== 'audio') {
      invalid('only 必须是 video 或 audio');
    }
    only = body.only;
  }

  let outputFormat: SeparateAvAudioFormat = 'mp3';
  if (body.outputFormat !== undefined) {
    if (typeof body.outputFormat !== 'string' || !VALID_FORMATS.has(body.outputFormat as SeparateAvAudioFormat)) {
      invalid('outputFormat 必须是 mp3 或 m4a');
    }
    outputFormat = body.outputFormat as SeparateAvAudioFormat;
  }

  let durationSeconds: number | undefined;
  if (body.durationSeconds !== undefined) {
    if (
      typeof body.durationSeconds !== 'number'
      || !Number.isFinite(body.durationSeconds)
      || body.durationSeconds < 0.01
      || body.durationSeconds > 86400
    ) {
      invalid('durationSeconds 必须是位于 [0.01, 86400] 的有限数值');
    }
    durationSeconds = body.durationSeconds;
  }

  let title = DEFAULT_TITLES[mode];
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      invalid('title 必须是字符串');
    }
    const cleaned = sanitizeSeparateTitle(body.title);
    if (cleaned) title = cleaned;
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    mode,
    ...(only ? { only } : {}),
    outputFormat,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    title,
  };
}

export interface SeparatedMediaAsset {
  path: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType: string;
  sizeBytes: number;
  duration?: number;
  format?: string;
}

export interface VideoSeparateAvResult {
  mode: SeparateAvMode;
  video?: SeparatedMediaAsset;
  audio?: SeparatedMediaAsset;
  title: string;
}

export interface VideoSeparateAvResponse {
  ok: boolean;
  code: number;
  data: VideoSeparateAvResult | null;
  message: string;
  error?: string;
  upstream?: { code: string };
}
