/**
 * Shared contract for multi-image slideshow video export with optional
 * looping background music (`slideshow_export`).
 */

export const IMAGE_SLIDESHOW_MIN_IMAGES = 2;
export const IMAGE_SLIDESHOW_MAX_IMAGES = 30;
export const IMAGE_SLIDESHOW_MIN_DURATION_PER_IMAGE = 0.5;
export const IMAGE_SLIDESHOW_MAX_DURATION_PER_IMAGE = 30;
export const IMAGE_SLIDESHOW_MAX_TOTAL_DURATION_SECONDS = 600;
export const IMAGE_SLIDESHOW_DEFAULT_FPS = 30;
export const IMAGE_SLIDESHOW_MIN_AUDIO_VOLUME = 0.1;
export const IMAGE_SLIDESHOW_MAX_AUDIO_VOLUME = 2.0;

export const IMAGE_SLIDESHOW_RESOLUTIONS = ['720p', '1080p', '1440p', '4k'] as const;
export const IMAGE_SLIDESHOW_ASPECT_RATIOS = ['auto', '16:9', '9:16', '1:1', '4:3', '3:4'] as const;
export const IMAGE_SLIDESHOW_TRANSITIONS = ['none', 'fade', 'slide_left', 'slide_right', 'zoom'] as const;
export const IMAGE_SLIDESHOW_DURATION_PRESETS = [1, 2, 3, 5] as const;

export type ImageSlideshowResolution = (typeof IMAGE_SLIDESHOW_RESOLUTIONS)[number];
export type ImageSlideshowAspectRatio = (typeof IMAGE_SLIDESHOW_ASPECT_RATIOS)[number];
export type ImageSlideshowTransition = (typeof IMAGE_SLIDESHOW_TRANSITIONS)[number];

export interface ImageSlideshowImageSummary {
  nodeId: string;
  imagePath: string;
  label: string;
  width?: number;
  height?: number;
  previewUrl?: string;
}

export interface ImageSlideshowAudioSummary {
  nodeId: string;
  audioPath: string;
  label: string;
  durationSeconds?: number;
}

export interface ImageSlideshowDraft {
  durationPerImage: number;
  resolution: ImageSlideshowResolution;
  aspectRatio: ImageSlideshowAspectRatio;
  transitionType: ImageSlideshowTransition;
  audioVolume: number;
  frameRate?: number;
}

export const DEFAULT_IMAGE_SLIDESHOW_DRAFT: ImageSlideshowDraft = {
  durationPerImage: 2,
  resolution: '720p',
  aspectRatio: 'auto',
  transitionType: 'fade',
  audioVolume: 1.0,
  frameRate: IMAGE_SLIDESHOW_DEFAULT_FPS,
};

const VALID_RESOLUTIONS = new Set<ImageSlideshowResolution>(IMAGE_SLIDESHOW_RESOLUTIONS);
const VALID_ASPECT_RATIOS = new Set<ImageSlideshowAspectRatio>(IMAGE_SLIDESHOW_ASPECT_RATIOS);
const VALID_TRANSITIONS = new Set<ImageSlideshowTransition>(IMAGE_SLIDESHOW_TRANSITIONS);

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Exact mirror of `omnimux-video`'s `transitionDurationFor(durPerImage)`. */
export function computeSlideshowTransitionDuration(durationPerImage: number): number {
  return Math.min(0.5, Math.max(0.08, durationPerImage * 0.25));
}

/** Estimate final slideshow video duration accounting for xfade overlaps. */
export function estimateSlideshowDurationSeconds(
  imageCount: number,
  durationPerImage: number,
  transitionType: ImageSlideshowTransition,
): number | null {
  if (!Number.isInteger(imageCount) || imageCount < 1) return null;
  if (!Number.isFinite(durationPerImage) || durationPerImage <= 0) return null;
  if (transitionType === 'none' || imageCount === 1) {
    return round3(imageCount * durationPerImage);
  }
  const td = computeSlideshowTransitionDuration(durationPerImage);
  return round3(Math.max(0.1, imageCount * durationPerImage - (imageCount - 1) * td));
}

function asFiniteNumber(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeImageSlideshowDraft(raw?: Partial<ImageSlideshowDraft>): ImageSlideshowDraft {
  const src = raw ?? {};
  return {
    durationPerImage: asFiniteNumber(src.durationPerImage, DEFAULT_IMAGE_SLIDESHOW_DRAFT.durationPerImage),
    resolution: src.resolution && VALID_RESOLUTIONS.has(src.resolution)
      ? src.resolution
      : DEFAULT_IMAGE_SLIDESHOW_DRAFT.resolution,
    aspectRatio: src.aspectRatio && VALID_ASPECT_RATIOS.has(src.aspectRatio)
      ? src.aspectRatio
      : DEFAULT_IMAGE_SLIDESHOW_DRAFT.aspectRatio,
    transitionType: src.transitionType && VALID_TRANSITIONS.has(src.transitionType)
      ? src.transitionType
      : DEFAULT_IMAGE_SLIDESHOW_DRAFT.transitionType,
    audioVolume: asFiniteNumber(src.audioVolume, DEFAULT_IMAGE_SLIDESHOW_DRAFT.audioVolume),
    frameRate: asFiniteNumber(src.frameRate, IMAGE_SLIDESHOW_DEFAULT_FPS),
  };
}

export type ImageSlideshowValidationReason =
  | 'too_few_images'
  | 'too_many_images'
  | 'invalid_duration'
  | 'total_too_long'
  | 'invalid_resolution'
  | 'invalid_aspect_ratio'
  | 'invalid_transition'
  | 'invalid_volume'
  | 'invalid_fps';

export function validateImageSlideshowDraft(
  imageCount: number,
  rawDraft: Partial<ImageSlideshowDraft>,
  hasAudio = false,
):
  | { ok: true; draft: ImageSlideshowDraft; estimatedDurationSeconds: number }
  | { ok: false; reason: ImageSlideshowValidationReason; message: string } {
  if (!Number.isInteger(imageCount) || imageCount < IMAGE_SLIDESHOW_MIN_IMAGES) {
    return {
      ok: false,
      reason: 'too_few_images',
      message: `至少需要 ${IMAGE_SLIDESHOW_MIN_IMAGES} 张图片才能合成视频`,
    };
  }
  if (imageCount > IMAGE_SLIDESHOW_MAX_IMAGES) {
    return {
      ok: false,
      reason: 'too_many_images',
      message: `单次最多支持合成 ${IMAGE_SLIDESHOW_MAX_IMAGES} 张图片`,
    };
  }
  const dur = rawDraft.durationPerImage;
  if (
    typeof dur !== 'number'
    || !Number.isFinite(dur)
    || dur < IMAGE_SLIDESHOW_MIN_DURATION_PER_IMAGE
    || dur > IMAGE_SLIDESHOW_MAX_DURATION_PER_IMAGE
  ) {
    return {
      ok: false,
      reason: 'invalid_duration',
      message: `每图停留时长需在 ${IMAGE_SLIDESHOW_MIN_DURATION_PER_IMAGE} 到 ${IMAGE_SLIDESHOW_MAX_DURATION_PER_IMAGE} 秒之间`,
    };
  }
  const resolution = rawDraft.resolution ?? DEFAULT_IMAGE_SLIDESHOW_DRAFT.resolution;
  if (!VALID_RESOLUTIONS.has(resolution)) {
    return { ok: false, reason: 'invalid_resolution', message: '不支持的输出清晰度' };
  }
  const aspectRatio = rawDraft.aspectRatio ?? DEFAULT_IMAGE_SLIDESHOW_DRAFT.aspectRatio;
  if (!VALID_ASPECT_RATIOS.has(aspectRatio)) {
    return { ok: false, reason: 'invalid_aspect_ratio', message: '不支持的画幅比例' };
  }
  const transitionType = rawDraft.transitionType ?? DEFAULT_IMAGE_SLIDESHOW_DRAFT.transitionType;
  if (!VALID_TRANSITIONS.has(transitionType)) {
    return { ok: false, reason: 'invalid_transition', message: '不支持的转场方式' };
  }
  const estimated = estimateSlideshowDurationSeconds(imageCount, dur, transitionType);
  if (estimated === null || estimated > IMAGE_SLIDESHOW_MAX_TOTAL_DURATION_SECONDS) {
    return {
      ok: false,
      reason: 'total_too_long',
      message: `预计总时长超过 ${IMAGE_SLIDESHOW_MAX_TOTAL_DURATION_SECONDS} 秒上限，请减少图片或缩短每图时长`,
    };
  }
  const rawVol = rawDraft.audioVolume ?? DEFAULT_IMAGE_SLIDESHOW_DRAFT.audioVolume;
  if (
    hasAudio
    && (typeof rawVol !== 'number'
      || !Number.isFinite(rawVol)
      || rawVol < IMAGE_SLIDESHOW_MIN_AUDIO_VOLUME
      || rawVol > IMAGE_SLIDESHOW_MAX_AUDIO_VOLUME)
  ) {
    return {
      ok: false,
      reason: 'invalid_volume',
      message: '配乐音量需在 10% 到 200% 之间',
    };
  }
  const fps = rawDraft.frameRate ?? IMAGE_SLIDESHOW_DEFAULT_FPS;
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps < 1 || fps > 60) {
    return { ok: false, reason: 'invalid_fps', message: '帧率需在 1 到 60 之间' };
  }
  return {
    ok: true,
    estimatedDurationSeconds: estimated,
    draft: {
      durationPerImage: round3(dur),
      resolution,
      aspectRatio,
      transitionType,
      audioVolume: round3(hasAudio ? rawVol : DEFAULT_IMAGE_SLIDESHOW_DRAFT.audioVolume),
      frameRate: Math.round(fps),
    },
  };
}

/** Build a clean downstream node label with zero middot characters. */
export function buildImageSlideshowNodeLabel(imageCount: number, baseLabel: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = (baseLabel || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || '多图合视频';
  const count = Number.isInteger(imageCount) && imageCount > 0 ? imageCount : IMAGE_SLIDESHOW_MIN_IMAGES;
  return `${clean} ${count}图`;
}
