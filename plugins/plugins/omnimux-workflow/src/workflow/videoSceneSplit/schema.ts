import {
  VIDEO_SCENE_SPLIT_MAX_CLIPS,
  VIDEO_SCENE_SPLIT_MIN_CLIPS,
  VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS,
  type VideoSceneSplitSegment,
  type VideoSceneSplitSensitivity,
} from '../../shared/videoTools/videoSceneSplitContract.ts';
import { VideoSceneSplitError } from './errors.ts';

export interface VideoSceneSplitDetectRequest {
  nodeId: string;
  videoPath: string;
  sensitivity?: VideoSceneSplitSensitivity;
  minShotSeconds?: number;
}

export interface ParsedVideoSceneSplitDetectRequest {
  nodeId: string;
  videoPath: string;
  sensitivity: VideoSceneSplitSensitivity;
  minShotSeconds: number;
}

export interface VideoSceneSplitDetectResult {
  shots: VideoSceneSplitSegment[];
  totalDetectedCount: number;
  detector: string;
  durationSeconds: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
}

export interface VideoSceneSplitDetectResponse {
  ok: true;
  code: 0;
  data: VideoSceneSplitDetectResult;
  message: string;
}

export interface VideoSceneSplitSegmentInput {
  index: number;
  startSeconds: number;
  endSeconds: number;
}

export interface VideoSceneSplitExecuteRequest {
  nodeId: string;
  videoPath: string;
  segments: VideoSceneSplitSegmentInput[];
  keepAudio?: boolean;
}

export interface ParsedVideoSceneSplitExecuteRequest {
  nodeId: string;
  videoPath: string;
  segments: VideoSceneSplitSegmentInput[];
  keepAudio: boolean;
}

export interface VideoSceneSplitClipResult {
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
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
  hasAudio: boolean;
}

export interface VideoSceneSplitExecuteResult {
  segments: VideoSceneSplitClipResult[];
  keepAudio: boolean;
}

export interface VideoSceneSplitExecuteResponse {
  ok: true;
  code: 0;
  data: VideoSceneSplitExecuteResult;
  message: string;
}

const VALID_SENSITIVITY = new Set<VideoSceneSplitSensitivity>(['high', 'medium', 'low']);

function parseBaseSource(rawBody: unknown): { body: Record<string, unknown>; nodeId: string; videoPath: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new VideoSceneSplitError('invalid-request', '请求体格式无效', 400);
  }
  const body = rawBody as Record<string, unknown>;
  const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : '';
  const videoPath = typeof body.videoPath === 'string' ? body.videoPath.trim() : '';
  if (!nodeId || nodeId.length > 160) {
    throw new VideoSceneSplitError('invalid-request', '缺少有效节点标识', 400);
  }
  if (!videoPath || videoPath.length > 2048 || videoPath.includes('\0')) {
    throw new VideoSceneSplitError('invalid-request', '视频路径无效', 400);
  }
  return { body, nodeId, videoPath };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseVideoSceneSplitDetectRequest(rawBody: unknown): ParsedVideoSceneSplitDetectRequest {
  const { body, nodeId, videoPath } = parseBaseSource(rawBody);
  let sensitivity: VideoSceneSplitSensitivity = 'medium';
  if (body.sensitivity !== undefined) {
    if (typeof body.sensitivity !== 'string' || !VALID_SENSITIVITY.has(body.sensitivity as VideoSceneSplitSensitivity)) {
      throw new VideoSceneSplitError('invalid-request', '不支持的检测灵敏度', 400);
    }
    sensitivity = body.sensitivity as VideoSceneSplitSensitivity;
  }

  let minShotSeconds = 0.5;
  if (body.minShotSeconds !== undefined) {
    if (!isFiniteNumber(body.minShotSeconds) || body.minShotSeconds < 0.2 || body.minShotSeconds > 30) {
      throw new VideoSceneSplitError('invalid-request', '最短镜头时长需在 0.2 至 30 秒之间', 400);
    }
    minShotSeconds = Number(body.minShotSeconds.toFixed(2));
  }

  return { nodeId, videoPath, sensitivity, minShotSeconds };
}

export function parseVideoSceneSplitExecuteRequest(rawBody: unknown): ParsedVideoSceneSplitExecuteRequest {
  const { body, nodeId, videoPath } = parseBaseSource(rawBody);
  if (!Array.isArray(body.segments)) {
    throw new VideoSceneSplitError('invalid-request', '缺少待拆分的镜头列表', 400);
  }
  if (body.segments.length < VIDEO_SCENE_SPLIT_MIN_CLIPS) {
    throw new VideoSceneSplitError('invalid-request', '至少需要选择 1 个镜头片段', 400);
  }
  if (body.segments.length > VIDEO_SCENE_SPLIT_MAX_CLIPS) {
    throw new VideoSceneSplitError('invalid-request', `单次最多拆分 ${VIDEO_SCENE_SPLIT_MAX_CLIPS} 段视频`, 400);
  }

  const segments: VideoSceneSplitSegmentInput[] = [];
  for (let i = 0; i < body.segments.length; i += 1) {
    const raw = body.segments[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new VideoSceneSplitError('invalid-request', `第 ${i + 1} 段镜头参数格式无效`, 400);
    }
    const obj = raw as Record<string, unknown>;
    if (!isFiniteNumber(obj.startSeconds) || !isFiniteNumber(obj.endSeconds)) {
      throw new VideoSceneSplitError('invalid-request', `第 ${i + 1} 段镜头时间范围无效`, 400);
    }
    const startSeconds = obj.startSeconds;
    const endSeconds = obj.endSeconds;
    const rawIndex = obj.index === undefined ? i + 1 : obj.index;
    const index = isFiniteNumber(rawIndex) && Number.isInteger(rawIndex) && rawIndex > 0 ? rawIndex : i + 1;
    if (
      startSeconds < 0
      || endSeconds - startSeconds < VIDEO_SCENE_SPLIT_MIN_SEGMENT_DURATION_SECONDS
    ) {
      throw new VideoSceneSplitError('invalid-request', `第 ${i + 1} 段镜头时间范围无效`, 400);
    }
    segments.push({
      index,
      startSeconds: Math.round(startSeconds * 1000) / 1000,
      endSeconds: Math.round(endSeconds * 1000) / 1000,
    });
  }

  let keepAudio = true;
  if (body.keepAudio !== undefined) {
    if (typeof body.keepAudio !== 'boolean') {
      throw new VideoSceneSplitError('invalid-request', 'keepAudio 必须为布尔值', 400);
    }
    keepAudio = body.keepAudio;
  }

  return { nodeId, videoPath, segments, keepAudio };
}
