import {
  DUBBING_DEFAULT_BGM_VOLUME,
  DUBBING_MAX_LANGUAGES,
  DUBBING_MAX_TEXT_LENGTH,
  DUBBING_MIN_LANGUAGES,
  isDubbingLanguageCode,
  type DubVoiceMode,
} from '../../shared/videoTools/videoDubbingContract.ts';
import { VideoDubbingError } from './errors.ts';

const STEM_TOKEN_RE = /^[a-f0-9-]{8,64}$/i;

export interface VideoDubPrepareRequest {
  nodeId: string;
  videoPath: string;
  targetLangs: string[];
  preserveBgm?: boolean;
}

export interface VideoDubRenderRequest {
  nodeId: string;
  videoPath: string;
  targetLang: string;
  translatedText: string;
  voiceMode: DubVoiceMode;
  modelId: string;
  voice?: string;
  requiresReferenceAudio?: boolean;
  routingGroupId?: string;
  preserveBgm?: boolean;
  bgmVolume?: number;
  stemToken?: string;
  speechStartSeconds?: number;
  fitDuration?: boolean;
  sourceLabel?: string;
}

export interface ParsedVideoDubPrepareRequest {
  nodeId: string;
  videoPath: string;
  targetLangs: string[];
  preserveBgm: boolean;
}

export interface ParsedVideoDubRenderRequest {
  nodeId: string;
  videoPath: string;
  targetLang: string;
  translatedText: string;
  voiceMode: DubVoiceMode;
  modelId: string;
  voice?: string;
  requiresReferenceAudio: boolean;
  routingGroupId?: string;
  preserveBgm: boolean;
  bgmVolume: number;
  stemToken?: string;
  speechStartSeconds: number;
  fitDuration: boolean;
  sourceLabel?: string;
}

export interface VideoDubPrepareResult {
  stemToken: string;
  preserveBgm: boolean;
  durationSeconds: number;
  speechStartSeconds: number;
  speechEndSeconds: number;
  detectedLanguage?: string;
  sourceText: string;
  translations: Record<string, string>;
}

export interface VideoDubRenderResult {
  targetLang: string;
  videoPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes: number;
  mimeType: string;
  durationSeconds: number;
  speechTempo: number;
  hasBgm: boolean;
  voiceMode: DubVoiceMode;
  modelId: string;
}

export interface VideoDubPrepareResponse {
  ok: true;
  code: 0;
  data: VideoDubPrepareResult;
  message: string;
}

export interface VideoDubRenderResponse {
  ok: true;
  code: 0;
  data: VideoDubRenderResult;
  message: string;
}

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new VideoDubbingError('invalid-request', '请求体必须是有效 JSON 对象', 400);
  }
  return raw as Record<string, unknown>;
}

function requireNonEmptyString(raw: unknown, field: string, maxLen = 4096): string {
  if (typeof raw !== 'string') {
    throw new VideoDubbingError('invalid-request', `缺少或无效字段: ${field}`, 400);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new VideoDubbingError('invalid-request', `字段无效: ${field}`, 400);
  }
  return trimmed;
}

function parseStrictBoolean(raw: unknown, field: string, fallback: boolean): boolean {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'boolean') {
    throw new VideoDubbingError('invalid-request', `字段必须是布尔值: ${field}`, 400);
  }
  return raw;
}

function parseStrictNumberIn(
  raw: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new VideoDubbingError('invalid-request', `字段数值越界: ${field}`, 400);
  }
  return raw;
}

export function isValidStemToken(token: unknown): token is string {
  return typeof token === 'string' && STEM_TOKEN_RE.test(token);
}

export function parseVideoDubPrepareRequest(raw: unknown): ParsedVideoDubPrepareRequest {
  const body = asRecord(raw);
  const nodeId = requireNonEmptyString(body.nodeId, 'nodeId', 128);
  const videoPath = requireNonEmptyString(body.videoPath, 'videoPath', 4096);
  if (!Array.isArray(body.targetLangs)) {
    throw new VideoDubbingError('invalid-request', 'targetLangs 必须是语种代码数组', 400);
  }
  const seen = new Set<string>();
  const targetLangs: string[] = [];
  for (const item of body.targetLangs) {
    if (!isDubbingLanguageCode(item)) {
      throw new VideoDubbingError('invalid-request', '包含不支持的目标语种', 400);
    }
    if (!seen.has(item)) {
      seen.add(item);
      targetLangs.push(item);
    }
  }
  if (targetLangs.length < DUBBING_MIN_LANGUAGES || targetLangs.length > DUBBING_MAX_LANGUAGES) {
    throw new VideoDubbingError('invalid-request', `目标语种数量须在 ${DUBBING_MIN_LANGUAGES} 至 ${DUBBING_MAX_LANGUAGES} 之间`, 400);
  }
  const preserveBgm = parseStrictBoolean(body.preserveBgm, 'preserveBgm', true);
  return { nodeId, videoPath, targetLangs, preserveBgm };
}

function optionalTrimmedString(raw: unknown, field: string, maxLen: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new VideoDubbingError('invalid-request', `字段必须是字符串: ${field}`, 400);
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLen) {
    throw new VideoDubbingError('invalid-request', `字段长度超出上限: ${field}`, 400);
  }
  return trimmed;
}

export function parseVideoDubRenderRequest(raw: unknown): ParsedVideoDubRenderRequest {
  const body = asRecord(raw);
  const nodeId = requireNonEmptyString(body.nodeId, 'nodeId', 128);
  const videoPath = requireNonEmptyString(body.videoPath, 'videoPath', 4096);
  if (!isDubbingLanguageCode(body.targetLang)) {
    throw new VideoDubbingError('invalid-request', '目标语种无效', 400);
  }
  const translatedText = requireNonEmptyString(body.translatedText, 'translatedText', DUBBING_MAX_TEXT_LENGTH);
  if (body.voiceMode !== 'clone' && body.voiceMode !== 'tts') {
    throw new VideoDubbingError('invalid-request', '音色模式无效', 400);
  }
  const modelId = requireNonEmptyString(body.modelId, 'modelId', 128);
  const voice = optionalTrimmedString(body.voice, 'voice', 128);
  const requiresReferenceAudio = parseStrictBoolean(
    body.requiresReferenceAudio,
    'requiresReferenceAudio',
    body.voiceMode === 'clone',
  );
  const routingGroupId = optionalTrimmedString(body.routingGroupId, 'routingGroupId', 128);
  const preserveBgm = parseStrictBoolean(body.preserveBgm, 'preserveBgm', true);
  const bgmVolume = parseStrictNumberIn(body.bgmVolume, 'bgmVolume', 0, 1, DUBBING_DEFAULT_BGM_VOLUME);
  let stemToken: string | undefined;
  if (body.stemToken !== undefined && body.stemToken !== null && body.stemToken !== '') {
    if (!isValidStemToken(body.stemToken)) {
      throw new VideoDubbingError('invalid-request', '分离缓存标识无效', 400);
    }
    stemToken = body.stemToken;
  }
  const speechStartSeconds = parseStrictNumberIn(body.speechStartSeconds, 'speechStartSeconds', 0, 360, 0);
  const fitDuration = parseStrictBoolean(body.fitDuration, 'fitDuration', true);
  const sourceLabel = optionalTrimmedString(body.sourceLabel, 'sourceLabel', 64);

  return {
    nodeId,
    videoPath,
    targetLang: body.targetLang,
    translatedText,
    voiceMode: body.voiceMode,
    modelId,
    ...(voice ? { voice } : {}),
    requiresReferenceAudio,
    ...(routingGroupId ? { routingGroupId } : {}),
    preserveBgm,
    bgmVolume,
    ...(stemToken ? { stemToken } : {}),
    speechStartSeconds,
    fitDuration,
    ...(sourceLabel ? { sourceLabel } : {}),
  };
}
