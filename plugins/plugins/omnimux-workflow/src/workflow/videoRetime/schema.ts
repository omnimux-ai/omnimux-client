import {
  recommendVideoRetimeMode,
  validateVideoRetimeDraft,
  type VideoRetimeMode,
} from '../../shared/videoTools/videoRetimeContract.ts';
import { VideoRetimeError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoRetimeError('invalid-request', message, 400);
}

const MAX_TITLE_LEN = 200;
const MAX_PATH_LEN = 4096;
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

export interface VideoRetimeRequest {
  nodeId: string;
  videoPath: string;
  speed: number;
  mode?: VideoRetimeMode;
  keepAudio?: boolean;
  title?: string;
}

export interface ParsedVideoRetimeRequest {
  nodeId: string;
  videoPath: string;
  speed: number;
  mode: VideoRetimeMode;
  keepAudio: boolean;
  title: string;
}

export interface VideoRetimeResult {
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
  sourceDurationSeconds: number;
  appliedSpeed: number;
  appliedMode: string;
  keepAudio: boolean;
  degraded: boolean;
  title: string;
}

export interface VideoRetimeResponse {
  ok: boolean;
  code: number;
  data: VideoRetimeResult | null;
  error?: string;
  message: string;
  upstream?: { code: string };
}

export function parseVideoRetimeRequest(raw: unknown): ParsedVideoRetimeRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (
    typeof body.videoPath !== 'string'
    || !body.videoPath.trim()
    || body.videoPath.trim().length > MAX_PATH_LEN
    || /[\x00-\x1f\x7f]/.test(body.videoPath)
  ) {
    invalid('videoPath 必须是非空本地视频路径');
  }

  const draftCheck = validateVideoRetimeDraft({
    speed: body.speed as number,
    mode: body.mode === undefined ? recommendVideoRetimeMode(Number(body.speed)) : (body.mode as VideoRetimeMode),
    keepAudio: body.keepAudio === undefined ? true : (body.keepAudio as boolean),
  });
  if (!draftCheck.ok) {
    invalid(draftCheck.message);
  }

  let title = '变速视频';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    speed: draftCheck.draft.speed,
    mode: draftCheck.draft.mode,
    keepAudio: draftCheck.draft.keepAudio,
    title,
  };
}
