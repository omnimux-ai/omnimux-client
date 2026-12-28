import {
  VIDEO_MERGE_MAX_CLIPS,
  VIDEO_MERGE_MIN_CLIPS,
  type VideoMergeMode,
} from '../../shared/videoTools/videoMergeContract.ts';
import { VideoMergeError } from './errors.ts';

export interface VideoMergeClipInput {
  nodeId: string;
  videoPath: string;
}

export interface VideoMergeRequest {
  clips: VideoMergeClipInput[];
  mode?: VideoMergeMode;
  keepAudio?: boolean;
  title?: string;
}

export interface ParsedVideoMergeRequest {
  clips: VideoMergeClipInput[];
  mode: VideoMergeMode;
  keepAudio: boolean;
  title?: string;
}

export interface VideoMergeResult {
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
  appliedMode: 'copy' | 'reencode';
  normalized: boolean;
  clipCount: number;
  keepAudio: boolean;
  hasAudio: boolean;
  title?: string;
}

export interface VideoMergeResponse {
  ok: true;
  code: 0;
  data: VideoMergeResult;
  message: string;
}

const VALID_MODES = new Set<VideoMergeMode>(['auto', 'copy']);

export function parseVideoMergeRequest(rawBody: unknown): ParsedVideoMergeRequest {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new VideoMergeError('invalid-request', '请求体格式无效', 400);
  }
  const body = rawBody as Record<string, unknown>;
  if (!Array.isArray(body.clips)) {
    throw new VideoMergeError('invalid-request', '缺少待拼接的视频片段列表', 400);
  }
  if (body.clips.length < VIDEO_MERGE_MIN_CLIPS) {
    throw new VideoMergeError('invalid-request', `至少需要 ${VIDEO_MERGE_MIN_CLIPS} 段视频才能拼接`, 400);
  }
  if (body.clips.length > VIDEO_MERGE_MAX_CLIPS) {
    throw new VideoMergeError('invalid-request', `单次最多支持拼接 ${VIDEO_MERGE_MAX_CLIPS} 段视频`, 400);
  }

  const clips: VideoMergeClipInput[] = [];
  for (let i = 0; i < body.clips.length; i += 1) {
    const item = body.clips[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new VideoMergeError('invalid-request', `第 ${i + 1} 段视频参数格式无效`, 400);
    }
    const obj = item as Record<string, unknown>;
    const nodeId = typeof obj.nodeId === 'string' ? obj.nodeId.trim() : '';
    const videoPath = typeof obj.videoPath === 'string' ? obj.videoPath.trim() : '';
    if (!nodeId || nodeId.length > 160) {
      throw new VideoMergeError('invalid-request', `第 ${i + 1} 段视频缺少有效节点标识`, 400);
    }
    if (!videoPath || videoPath.length > 2048 || videoPath.includes('\0')) {
      throw new VideoMergeError('invalid-request', `第 ${i + 1} 段视频路径无效`, 400);
    }
    clips.push({ nodeId, videoPath });
  }

  let mode: VideoMergeMode = 'auto';
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode as VideoMergeMode)) {
      throw new VideoMergeError('invalid-request', '不支持的拼接模式', 400);
    }
    mode = body.mode as VideoMergeMode;
  }

  let keepAudio = true;
  if (body.keepAudio !== undefined) {
    if (typeof body.keepAudio !== 'boolean') {
      throw new VideoMergeError('invalid-request', 'keepAudio 必须为布尔值', 400);
    }
    keepAudio = body.keepAudio;
  }

  let title: string | undefined;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') {
      throw new VideoMergeError('invalid-request', '标题格式无效', 400);
    }
    const trimmed = body.title.trim();
    if (trimmed.length > 120) {
      throw new VideoMergeError('invalid-request', '标题长度不能超过 120 个字符', 400);
    }
    if (trimmed) title = trimmed;
  }

  return { clips, mode, keepAudio, ...(title ? { title } : {}) };
}
