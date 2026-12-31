import { VideoDepthError } from './errors.ts';

function invalid(message: string): never {
  throw new VideoDepthError('invalid-request', message, 400);
}

export const VIDEO_DEPTH_MODES = ['fast', 'quality'] as const;
export type VideoDepthMode = (typeof VIDEO_DEPTH_MODES)[number];

export interface VideoDepthRequest {
  nodeId: string;
  videoPath: string;
  title?: string;
  mode?: VideoDepthMode;
  invert?: boolean;
  sideBySide?: boolean;
}

export interface ParsedVideoDepthRequest {
  nodeId: string;
  videoPath: string;
  title: string;
  mode?: VideoDepthMode;
  invert?: boolean;
  sideBySide?: boolean;
}

export function parseVideoDepthRequest(raw: unknown): ParsedVideoDepthRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || /[\x00-\x1f]/.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.videoPath !== 'string' || !body.videoPath.trim() || /[\x00-\x1f]/.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或可访问地址');
  }

  let title = '深度视频';
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      invalid('title 必须是字符串');
    }
    const trimmed = body.title.trim();
    if (trimmed) title = trimmed;
  }

  let mode: VideoDepthMode | undefined;
  if (body.mode !== undefined) {
    if (body.mode !== 'fast' && body.mode !== 'quality') {
      invalid('mode 必须是 fast 或 quality');
    }
    mode = body.mode;
  }

  let invert: boolean | undefined;
  if (body.invert !== undefined) {
    if (typeof body.invert !== 'boolean') {
      invalid('invert 必须是布尔值');
    }
    invert = body.invert;
  }

  let sideBySide: boolean | undefined;
  if (body.sideBySide !== undefined) {
    if (typeof body.sideBySide !== 'boolean') {
      invalid('sideBySide 必须是布尔值');
    }
    sideBySide = body.sideBySide;
  }

  return {
    nodeId: body.nodeId.trim(),
    videoPath: body.videoPath.trim(),
    title,
    ...(mode ? { mode } : {}),
    ...(invert !== undefined ? { invert } : {}),
    ...(sideBySide !== undefined ? { sideBySide } : {}),
  };
}

export interface VideoDepthResult {
  depthPath: string;
  mediaUrl: string;
  previewUrl: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  sizeBytes?: number;
  mimeType?: string;
  mode?: VideoDepthMode;
  invert?: boolean;
  sideBySide?: boolean;
  title: string;
}

export interface VideoDepthResponse {
  ok: boolean;
  code: number;
  data: VideoDepthResult | null;
  message: string;
  error?: string;
  upstream?: { code: string; detail: string };
}
