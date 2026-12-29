import {
  DEFAULT_IMAGE_SLIDESHOW_DRAFT,
  IMAGE_SLIDESHOW_DEFAULT_FPS,
  IMAGE_SLIDESHOW_MAX_IMAGES,
  IMAGE_SLIDESHOW_MIN_IMAGES,
  validateImageSlideshowDraft,
  type ImageSlideshowAspectRatio,
  type ImageSlideshowResolution,
  type ImageSlideshowTransition,
} from '../../shared/videoTools/imageSlideshowContract.ts';
import { ImageSlideshowError } from './errors.ts';

export interface ImageSlideshowImageInput {
  nodeId: string;
  imagePath: string;
}

export interface ImageSlideshowAudioInput {
  nodeId: string;
  audioPath: string;
}

export interface ImageSlideshowRequest {
  images: ImageSlideshowImageInput[];
  audio?: ImageSlideshowAudioInput | null;
  durationPerImage?: number;
  resolution?: ImageSlideshowResolution;
  aspectRatio?: ImageSlideshowAspectRatio;
  transitionType?: ImageSlideshowTransition;
  audioVolume?: number;
  frameRate?: number;
  title?: string;
}

export interface ParsedImageSlideshowRequest {
  images: ImageSlideshowImageInput[];
  audio?: ImageSlideshowAudioInput;
  durationPerImage: number;
  resolution: ImageSlideshowResolution;
  aspectRatio: ImageSlideshowAspectRatio;
  transitionType: ImageSlideshowTransition;
  audioVolume: number;
  frameRate: number;
  estimatedDurationSeconds: number;
  title?: string;
}

export interface ImageSlideshowResult {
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
  hasAudio: boolean;
  imageCount: number;
  transitionType: ImageSlideshowTransition;
  resolution: ImageSlideshowResolution;
  aspectRatio: ImageSlideshowAspectRatio;
  degraded?: string[];
  title?: string;
}

export interface ImageSlideshowResponse {
  ok: true;
  code: 0;
  data: ImageSlideshowResult;
  message: string;
}

function parseMediaRef(
  raw: unknown,
  pathKey: 'imagePath' | 'audioPath',
  label: string,
): { nodeId: string; path: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ImageSlideshowError('invalid-request', `${label}参数格式无效`, 400);
  }
  const obj = raw as Record<string, unknown>;
  const nodeId = typeof obj.nodeId === 'string' ? obj.nodeId.trim() : '';
  const path = typeof obj[pathKey] === 'string' ? (obj[pathKey] as string).trim() : '';
  if (!nodeId || nodeId.length > 160) {
    throw new ImageSlideshowError('invalid-request', `${label}缺少有效节点标识`, 400);
  }
  if (!path || path.length > 2048 || path.includes('\0')) {
    throw new ImageSlideshowError('invalid-request', `${label}路径无效`, 400);
  }
  return { nodeId, path };
}

function parseTitle(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new ImageSlideshowError('invalid-request', '标题格式无效', 400);
  }
  const trimmed = raw.trim();
  if (trimmed.length > 120) {
    throw new ImageSlideshowError('invalid-request', '标题长度不能超过 120 个字符', 400);
  }
  return trimmed || undefined;
}

export function parseImageSlideshowRequest(rawBody: unknown): ParsedImageSlideshowRequest {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new ImageSlideshowError('invalid-request', '请求体格式无效', 400);
  }
  const body = rawBody as Record<string, unknown>;
  if (!Array.isArray(body.images)) {
    throw new ImageSlideshowError('invalid-request', '缺少待合成的图片列表', 400);
  }
  if (body.images.length < IMAGE_SLIDESHOW_MIN_IMAGES) {
    throw new ImageSlideshowError('invalid-request', `至少需要 ${IMAGE_SLIDESHOW_MIN_IMAGES} 张图片才能合成视频`, 400);
  }
  if (body.images.length > IMAGE_SLIDESHOW_MAX_IMAGES) {
    throw new ImageSlideshowError('invalid-request', `单次最多支持合成 ${IMAGE_SLIDESHOW_MAX_IMAGES} 张图片`, 400);
  }

  const images: ImageSlideshowImageInput[] = body.images.map((item, idx) => {
    const parsed = parseMediaRef(item, 'imagePath', `第 ${idx + 1} 张图片`);
    return { nodeId: parsed.nodeId, imagePath: parsed.path };
  });

  let audio: ImageSlideshowAudioInput | undefined;
  if (body.audio !== undefined && body.audio !== null) {
    const parsed = parseMediaRef(body.audio, 'audioPath', '背景音乐');
    audio = { nodeId: parsed.nodeId, audioPath: parsed.path };
  }

  if (body.durationPerImage !== undefined && (typeof body.durationPerImage !== 'number' || !Number.isFinite(body.durationPerImage))) {
    throw new ImageSlideshowError('invalid-request', 'durationPerImage 必须为有效数值', 400);
  }
  if (body.audioVolume !== undefined && (typeof body.audioVolume !== 'number' || !Number.isFinite(body.audioVolume))) {
    throw new ImageSlideshowError('invalid-request', 'audioVolume 必须为有效数值', 400);
  }
  if (body.frameRate !== undefined && (typeof body.frameRate !== 'number' || !Number.isFinite(body.frameRate))) {
    throw new ImageSlideshowError('invalid-request', 'frameRate 必须为有效数值', 400);
  }

  const validated = validateImageSlideshowDraft(
    images.length,
    {
      durationPerImage: body.durationPerImage === undefined ? DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage : body.durationPerImage,
      resolution: body.resolution === undefined ? DEFAULT_IMAGE_SLIDESHOW_DRAFT.resolution : (body.resolution as ImageSlideshowResolution),
      aspectRatio: body.aspectRatio === undefined ? DEFAULT_IMAGE_SLIDESHOW_DRAFT.aspectRatio : (body.aspectRatio as ImageSlideshowAspectRatio),
      transitionType: body.transitionType === undefined ? DEFAULT_IMAGE_SLIDESHOW_DRAFT.transitionType : (body.transitionType as ImageSlideshowTransition),
      audioVolume: body.audioVolume === undefined ? DEFAULT_IMAGE_SLIDESHOW_DRAFT.audioVolume : body.audioVolume,
      frameRate: body.frameRate === undefined ? IMAGE_SLIDESHOW_DEFAULT_FPS : body.frameRate,
    },
    Boolean(audio),
  );
  if (!validated.ok) {
    throw new ImageSlideshowError(
      validated.reason === 'total_too_long' ? 'duration-too-long' : 'invalid-request',
      validated.message,
      validated.reason === 'total_too_long' ? 422 : 400,
    );
  }

  const title = parseTitle(body.title);
  return {
    images,
    ...(audio ? { audio } : {}),
    durationPerImage: validated.draft.durationPerImage,
    resolution: validated.draft.resolution,
    aspectRatio: validated.draft.aspectRatio,
    transitionType: validated.draft.transitionType,
    audioVolume: validated.draft.audioVolume,
    frameRate: validated.draft.frameRate ?? IMAGE_SLIDESHOW_DEFAULT_FPS,
    estimatedDurationSeconds: validated.estimatedDurationSeconds,
    ...(title ? { title } : {}),
  };
}
