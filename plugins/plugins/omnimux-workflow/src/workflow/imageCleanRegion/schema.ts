import {
  DEFAULT_IMAGE_WATERMARK_METHOD,
  DEFAULT_IMAGE_WATERMARK_PAD_FRACTION,
  validateImageWatermarkDraft,
  type ImageWatermarkBox,
  type ImageWatermarkMethod,
} from '../../shared/imageTools/imageWatermarkContract.ts';
import { ImageCleanRegionError } from './errors.ts';

function invalid(message: string): never {
  throw new ImageCleanRegionError('invalid-request', message, 400);
}

const MAX_TITLE_LEN = 200;
const MAX_PATH_LEN = 4096;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

function sanitizeTitle(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length <= MAX_TITLE_LEN ? cleaned : cleaned.slice(0, MAX_TITLE_LEN).trimEnd();
}

export interface ImageCleanRegionRequest {
  nodeId?: string;
  imagePath: string;
  regions: ImageWatermarkBox[];
  method?: ImageWatermarkMethod;
  padFraction?: number;
  title?: string;
}

export interface ParsedImageCleanRegionRequest {
  nodeId: string;
  imagePath: string;
  regions: ImageWatermarkBox[];
  method: ImageWatermarkMethod;
  padFraction: number;
  title: string;
}

export interface ImageCleanRegionResult {
  imagePath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes: number;
  mimeType: string;
  width?: number;
  height?: number;
  cleanedRegionCount: number;
  methodsUsed: string[];
  degraded: string[];
  title: string;
}

export interface ImageCleanRegionResponse {
  ok: boolean;
  code: number;
  data: ImageCleanRegionResult | null;
  error?: string;
  message: string;
  upstream?: { code: string };
}

export function parseImageCleanRegionRequest(raw: unknown): ParsedImageCleanRegionRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (
    typeof body.imagePath !== 'string'
    || !body.imagePath.trim()
    || body.imagePath.trim().length > MAX_PATH_LEN
    || /[\x00-\x1f\x7f]/.test(body.imagePath)
  ) {
    invalid('imagePath 必须是非空本地图片路径');
  }

  let nodeId = 'image';
  if (body.nodeId !== undefined) {
    if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f\x7f]/.test(body.nodeId)) {
      invalid('nodeId 必须是非空节点标识');
    }
    nodeId = body.nodeId.trim();
  }

  const draftCheck = validateImageWatermarkDraft({
    regions: body.regions as ImageWatermarkBox[],
    method: body.method === undefined ? DEFAULT_IMAGE_WATERMARK_METHOD : (body.method as ImageWatermarkMethod),
    padFraction:
      body.padFraction === undefined
        ? DEFAULT_IMAGE_WATERMARK_PAD_FRACTION
        : (body.padFraction as number),
  });
  if (!draftCheck.ok) {
    invalid(draftCheck.message);
  }

  let title = '去水印图片';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const cleaned = sanitizeTitle(body.title);
    if (cleaned) title = cleaned;
  }

  return {
    nodeId,
    imagePath: body.imagePath.trim(),
    regions: draftCheck.draft.regions,
    method: draftCheck.draft.method,
    padFraction: draftCheck.draft.padFraction,
    title,
  };
}
