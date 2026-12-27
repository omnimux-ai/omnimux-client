import { ImageReversePromptError } from './errors.ts';

function invalid(message: string): never {
  throw new ImageReversePromptError('invalid-request', message, 400);
}

export interface ReversePromptImageRequest {
  nodeId: string;
  imagePath: string;
  title?: string;
  locale?: string;
}

export interface ParsedReversePromptImageRequest {
  nodeId: string;
  imagePath: string;
  title: string;
  locale: 'zh' | 'en';
}

export interface ReversePromptImageResult {
  prompt: string;
  subject: string;
  composition: string;
  lighting: string;
  styleTags: string[];
  negativeHints: string;
  model: string;
}

export interface ReversePromptImageResponse {
  ok: boolean;
  code: number;
  data: ReversePromptImageResult | null;
  error?: string;
  message: string;
  prompt?: string;
  subject?: string;
  composition?: string;
  lighting?: string;
  styleTags?: string[];
  negativeHints?: string;
  model?: string;
}

export function parseReversePromptImageRequest(raw: unknown): ParsedReversePromptImageRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.imagePath !== 'string' || !body.imagePath.trim() || /[\x00-\x1f]/.test(body.imagePath)) {
    invalid('imagePath 必须是非空图片路径或地址');
  }
  const imagePath = body.imagePath.trim();
  if (/^blob:/i.test(imagePath)) {
    invalid('不支持直接反推临时 blob 地址，请先保存图片素材');
  }

  let title = '画布图片';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') invalid('title 必须是字符串');
    const trimmed = body.title.trim();
    if (trimmed) title = trimmed.slice(0, 120);
  }

  const locale: 'zh' | 'en' = body.locale === 'en' ? 'en' : 'zh';
  return {
    nodeId: body.nodeId.trim(),
    imagePath,
    title,
    locale,
  };
}
