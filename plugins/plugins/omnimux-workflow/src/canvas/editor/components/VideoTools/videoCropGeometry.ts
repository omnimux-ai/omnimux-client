/**
 * Pure normalized crop geometry helpers shared by VideoCropOverlay,
 * VideoCropBar, and unit tests.
 */

import type { CropNormalizedRect } from '../../utils/planVideoCropDownstream.ts';

export type CropHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move';

export type CropAspectPresetId = 'free' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4';

export interface CropAspectPreset {
  id: CropAspectPresetId;
  ratio: number | null;
  labelKey: string;
}

export const CROP_ASPECT_PRESETS: readonly CropAspectPreset[] = [
  { id: 'free', ratio: null, labelKey: 'videoCrop.ratio.free' },
  { id: '16:9', ratio: 16 / 9, labelKey: 'videoCrop.ratio.16_9' },
  { id: '9:16', ratio: 9 / 16, labelKey: 'videoCrop.ratio.9_16' },
  { id: '1:1', ratio: 1, labelKey: 'videoCrop.ratio.1_1' },
  { id: '4:3', ratio: 4 / 3, labelKey: 'videoCrop.ratio.4_3' },
  { id: '3:4', ratio: 3 / 4, labelKey: 'videoCrop.ratio.3_4' },
] as const;

export const MIN_CROP_SIZE = 0.08;

export const DEFAULT_CROP_RECT: CropNormalizedRect = {
  x: 0.1,
  y: 0.1,
  width: 0.8,
  height: 0.8,
};

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function floorEven(value: number): number {
  const n = Math.max(2, Math.floor(value));
  return n % 2 === 0 ? n : n - 1;
}

export function clampCropRect(rect: CropNormalizedRect): CropNormalizedRect {
  const width = clamp(rect.width, MIN_CROP_SIZE, 1);
  const height = clamp(rect.height, MIN_CROP_SIZE, 1);
  const x = clamp(rect.x, 0, 1 - width);
  const y = clamp(rect.y, 0, 1 - height);
  return {
    x: round4(x),
    y: round4(y),
    width: round4(width),
    height: round4(height),
  };
}

/**
 * Center the largest crop rectangle inside `[0, 1] x [0, 1]` matching `targetRatio`
 * in actual video pixel space (`sourceWidth / sourceHeight`).
 */
export function applyAspectPreset(
  presetRatio: number | null,
  sourceWidth: number,
  sourceHeight: number,
  current: CropNormalizedRect,
): CropNormalizedRect {
  if (!presetRatio || sourceWidth <= 0 || sourceHeight <= 0) {
    return clampCropRect(current);
  }
  const sourceAspect = sourceWidth / sourceHeight;
  let width: number;
  let height: number;
  if (presetRatio >= sourceAspect) {
    width = 0.9;
    height = (width * sourceAspect) / presetRatio;
  } else {
    height = 0.9;
    width = (height * presetRatio) / sourceAspect;
  }
  if (width > 1) {
    height /= width;
    width = 1;
  }
  if (height > 1) {
    width /= height;
    height = 1;
  }
  return clampCropRect({
    x: (1 - width) / 2,
    y: (1 - height) / 2,
    width,
    height,
  });
}

/**
 * Apply pointer delta `(dx, dy)` in normalized `[0, 1]` space to a handle drag.
 */
export function resizeCropRect(
  start: CropNormalizedRect,
  handle: CropHandleId,
  dx: number,
  dy: number,
): CropNormalizedRect {
  if (handle === 'move') {
    return clampCropRect({
      ...start,
      x: start.x + dx,
      y: start.y + dy,
    });
  }

  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;

  if (handle.includes('w')) {
    left = clamp(left + dx, 0, right - MIN_CROP_SIZE);
  }
  if (handle.includes('e')) {
    right = clamp(right + dx, left + MIN_CROP_SIZE, 1);
  }
  if (handle.includes('n')) {
    top = clamp(top + dy, 0, bottom - MIN_CROP_SIZE);
  }
  if (handle.includes('s')) {
    bottom = clamp(bottom + dy, top + MIN_CROP_SIZE, 1);
  }

  return clampCropRect({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  });
}

/**
 * Compute preview pixel dimensions aligned to even `yuv420p` bounds.
 */
export function computeEvenDisplayDims(
  rect: CropNormalizedRect,
  sourceWidth?: number,
  sourceHeight?: number,
): { width: number; height: number } | null {
  if (
    typeof sourceWidth !== 'number'
    || typeof sourceHeight !== 'number'
    || !Number.isFinite(sourceWidth)
    || !Number.isFinite(sourceHeight)
    || sourceWidth < 2
    || sourceHeight < 2
  ) {
    return null;
  }
  const maxW = floorEven(sourceWidth);
  const maxH = floorEven(sourceHeight);
  const w = Math.min(maxW, floorEven(Math.round(rect.width * sourceWidth)));
  const h = Math.min(maxH, floorEven(Math.round(rect.height * sourceHeight)));
  return { width: w, height: h };
}

/**
 * Compute percentage box (`[0, 100]`) matching CSS `object-fit: contain` for
 * a video inside its card container so crop/subtitle overlays stay aligned
 * when letterboxing or pillarboxing occurs.
 */
export function computeContainedVideoBox(
  containerWidth: number,
  containerHeight: number,
  sourceWidth?: number,
  sourceHeight?: number,
): { left: number; top: number; width: number; height: number } {
  if (
    !Number.isFinite(containerWidth)
    || !Number.isFinite(containerHeight)
    || containerWidth <= 0
    || containerHeight <= 0
    || typeof sourceWidth !== 'number'
    || typeof sourceHeight !== 'number'
    || !Number.isFinite(sourceWidth)
    || !Number.isFinite(sourceHeight)
    || sourceWidth <= 0
    || sourceHeight <= 0
  ) {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
  const containerAspect = containerWidth / containerHeight;
  const sourceAspect = sourceWidth / sourceHeight;
  if (Math.abs(containerAspect - sourceAspect) < 0.005) {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
  if (sourceAspect > containerAspect) {
    const height = (containerAspect / sourceAspect) * 100;
    return {
      left: 0,
      top: Number(((100 - height) / 2).toFixed(4)),
      width: 100,
      height: Number(height.toFixed(4)),
    };
  }
  const width = (sourceAspect / containerAspect) * 100;
  return {
    left: Number(((100 - width) / 2).toFixed(4)),
    top: 0,
    width: Number(width.toFixed(4)),
    height: 100,
  };
}
