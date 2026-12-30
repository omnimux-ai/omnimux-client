import {
  MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN,
  normalizeVideoReversePromptIdentityMode,
  type VideoReversePromptIdentityMode,
} from '../../shared/videoTools/reversePromptContract.ts';
import { VideoReversePromptError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoReversePromptError('invalid-request', message, 400);
}

const MAX_TITLE_LEN = 120;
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

export interface ReversePromptVideoRequest {
  nodeId: string;
  videoPath: string;
  title?: string;
  locale?: string;
  identityMode?: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
}

export interface ParsedReversePromptVideoRequest {
  nodeId: string;
  videoPath: string;
  title: string;
  locale: 'zh' | 'en';
  identityMode?: VideoReversePromptIdentityMode;
  productOrPropSwap?: string;
}

export interface ReversePromptVideoResult {
  prompt: string;
  subject: string;
  cameraMotion: string;
  lighting: string;
  styleTags: string[];
  negativeHints: string;
  model: string;
}

export interface ReversePromptVideoResponse {
  ok: boolean;
  code: number;
  data: ReversePromptVideoResult | null;
  error?: string;
  message: string;
  prompt?: string;
  subject?: string;
  cameraMotion?: string;
  lighting?: string;
  styleTags?: string[];
  negativeHints?: string;
  model?: string;
}

export function parseReversePromptVideoRequest(raw: unknown): ParsedReversePromptVideoRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f\x7f-\x9f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或地址');
  }
  const videoPath = body.videoPath.trim();
  if (/^blob:/i.test(videoPath)) {
    invalid('不支持直接反推临时 blob 地址，请先保存视频素材');
  }

  let title = '画布视频';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  let identityMode: VideoReversePromptIdentityMode | undefined;
  if (body.identityMode !== undefined) {
    const normalized = normalizeVideoReversePromptIdentityMode(body.identityMode);
    if (!normalized) {
      invalid('identityMode 必须是 character_lock、describe_anonymous 或 structure_only（兼容 A/B/C）');
    }
    identityMode = normalized;
  }

  let productOrPropSwap: string | undefined;
  if (body.productOrPropSwap !== undefined) {
    if (typeof body.productOrPropSwap !== 'string') {
      invalid('productOrPropSwap 必须是字符串');
    }
    const cleaned = clampUtf16Safe(
      toWellFormedString(body.productOrPropSwap).replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim(),
      MAX_REVERSE_PROMPT_PRODUCT_SWAP_LEN,
    );
    if (cleaned) productOrPropSwap = cleaned;
  }

  const locale: 'zh' | 'en' = body.locale === 'en' ? 'en' : 'zh';
  return {
    nodeId: body.nodeId.trim(),
    videoPath,
    title,
    locale,
    ...(identityMode ? { identityMode } : {}),
    ...(productOrPropSwap ? { productOrPropSwap } : {}),
  };
}
