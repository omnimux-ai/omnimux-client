/**
 * Pure normalized [0..1] crop geometry and aspect-ratio math.
 * Zero React/DOM/canvas dependencies so unit tests run directly under node --test.
 */

export const MIN_CROP_SIZE = 0.05;

export type CropAspectPresetId = 'free' | 'original' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16';

export type CropHandle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w' | 'move';

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropAspectPreset {
  id: CropAspectPresetId;
  labelKey: string;
  /** Width / height ratio in real pixels; null = free, 'original' = source image ratio. */
  ratio: number | 'original' | null;
}

export const CROP_ASPECT_PRESETS: readonly CropAspectPreset[] = Object.freeze([
  { id: 'free', labelKey: 'imgTool.crop.ratioFree', ratio: null },
  { id: 'original', labelKey: 'imgTool.crop.ratioOriginal', ratio: 'original' },
  { id: '1:1', labelKey: 'imgTool.crop.ratio1x1', ratio: 1 },
  { id: '4:3', labelKey: 'imgTool.crop.ratio4x3', ratio: 4 / 3 },
  { id: '3:4', labelKey: 'imgTool.crop.ratio3x4', ratio: 3 / 4 },
  { id: '16:9', labelKey: 'imgTool.crop.ratio16x9', ratio: 16 / 9 },
  { id: '9:16', labelKey: 'imgTool.crop.ratio9x16', ratio: 9 / 16 },
]);

export function resolveCropAspect(
  presetId: CropAspectPresetId,
  naturalWidth: number,
  naturalHeight: number,
): number | null {
  const preset = CROP_ASPECT_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.ratio === null) return null;
  if (preset.ratio === 'original') {
    if (naturalWidth > 0 && naturalHeight > 0) return naturalWidth / naturalHeight;
    return null;
  }
  return preset.ratio;
}

export function clampCropRect(rect: CropRect): CropRect {
  const width = Math.min(1, Math.max(MIN_CROP_SIZE, Number.isFinite(rect.width) ? rect.width : 1));
  const height = Math.min(1, Math.max(MIN_CROP_SIZE, Number.isFinite(rect.height) ? rect.height : 1));
  const x = Math.min(1 - width, Math.max(0, Number.isFinite(rect.x) ? rect.x : 0));
  const y = Math.min(1 - height, Math.max(0, Number.isFinite(rect.y) ? rect.y : 0));
  return { x, y, width, height };
}

function clampUnit(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function aspectBounds(pixelAspect: number, naturalWidth: number, naturalHeight: number) {
  const normRatio = pixelAspect / (naturalWidth / naturalHeight);
  const maxW = normRatio <= 1 ? normRatio : 1;
  const maxH = normRatio <= 1 ? 1 : 1 / normRatio;
  const minScale = Math.min(1, Math.max(MIN_CROP_SIZE / maxW, MIN_CROP_SIZE / maxH));
  return { maxW, maxH, minScale };
}

/**
 * Fit the largest centered rect matching target pixel aspect ratio inside the current rect bounds.
 */
export function fitCropRectToAspect(
  current: CropRect,
  pixelAspect: number | null,
  naturalWidth: number,
  naturalHeight: number,
): CropRect {
  if (!pixelAspect || pixelAspect <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    return clampCropRect(current);
  }
  const safeW = clampUnit(current.width, 0, 1);
  const safeH = clampUnit(current.height, 0, 1);
  const cx = clampUnit(current.x, 0, 1 - safeW) + safeW / 2;
  const cy = clampUnit(current.y, 0, 1 - safeH) + safeH / 2;
  const { maxW, maxH, minScale } = aspectBounds(pixelAspect, naturalWidth, naturalHeight);
  const s = clampUnit(Math.min(safeW / maxW, safeH / maxH), minScale, 1);
  const width = s * maxW;
  const height = s * maxH;
  return {
    x: clampUnit(cx - width / 2, 0, 1 - width),
    y: clampUnit(cy - height / 2, 0, 1 - height),
    width,
    height,
  };
}

export function resizeCropRect(
  start: CropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  pixelAspect: number | null,
  naturalWidth: number,
  naturalHeight: number,
): CropRect {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;

  if (handle === 'move') {
    const width = Number.isFinite(start.width) ? clampUnit(start.width, 0.0001, 1) : 1;
    const height = Number.isFinite(start.height) ? clampUnit(start.height, 0.0001, 1) : 1;
    return {
      x: clampUnit((Number.isFinite(start.x) ? start.x : 0) + safeDx, 0, 1 - width),
      y: clampUnit((Number.isFinite(start.y) ? start.y : 0) + safeDy, 0, 1 - height),
      width,
      height,
    };
  }

  let left = Number.isFinite(start.x) ? clampUnit(start.x, 0, 1) : 0;
  let top = Number.isFinite(start.y) ? clampUnit(start.y, 0, 1) : 0;
  let right = clampUnit(left + (Number.isFinite(start.width) ? start.width : 1), left, 1);
  let bottom = clampUnit(top + (Number.isFinite(start.height) ? start.height : 1), top, 1);

  if (!pixelAspect || pixelAspect <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    if (handle.includes('w')) left = Math.min(right - MIN_CROP_SIZE, Math.max(0, left + safeDx));
    if (handle.includes('e')) right = Math.max(left + MIN_CROP_SIZE, Math.min(1, right + safeDx));
    if (handle.includes('n')) top = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, top + safeDy));
    if (handle.includes('s')) bottom = Math.max(top + MIN_CROP_SIZE, Math.min(1, bottom + safeDy));
    return clampCropRect({ x: left, y: top, width: right - left, height: bottom - top });
  }

  const { maxW, maxH, minScale } = aspectBounds(pixelAspect, naturalWidth, naturalHeight);
  const anchorLeft = handle.includes('w');
  const anchorTop = handle.includes('n');

  if (handle === 'n' || handle === 's') {
    const availH = anchorTop ? bottom : 1 - top;
    const maxRoomScale = Math.min(1, availH / maxH);
    const effectiveMin = Math.min(minScale, maxRoomScale);
    const candH = anchorTop ? bottom - (top + safeDy) : (bottom + safeDy) - top;
    const s = clampUnit(candH / maxH, effectiveMin, maxRoomScale);
    const width = s * maxW;
    const height = s * maxH;
    const cx = (left + right) / 2;
    const nextLeft = clampUnit(cx - width / 2, 0, 1 - width);
    const nextTop = anchorTop ? bottom - height : top;
    return { x: nextLeft, y: clampUnit(nextTop, 0, 1 - height), width, height };
  }

  if (handle === 'e' || handle === 'w') {
    const availW = anchorLeft ? right : 1 - left;
    const maxRoomScale = Math.min(1, availW / maxW);
    const effectiveMin = Math.min(minScale, maxRoomScale);
    const candW = anchorLeft ? right - (left + safeDx) : (right + safeDx) - left;
    const s = clampUnit(candW / maxW, effectiveMin, maxRoomScale);
    const width = s * maxW;
    const height = s * maxH;
    const cy = (top + bottom) / 2;
    const nextTop = clampUnit(cy - height / 2, 0, 1 - height);
    const nextLeft = anchorLeft ? right - width : left;
    return { x: clampUnit(nextLeft, 0, 1 - width), y: nextTop, width, height };
  }

  const anchorX = anchorLeft ? right : left;
  const anchorY = anchorTop ? bottom : top;
  const availW = anchorLeft ? anchorX : 1 - anchorX;
  const availH = anchorTop ? anchorY : 1 - anchorY;
  const maxRoomScale = Math.min(1, availW / maxW, availH / maxH);
  const effectiveMin = Math.min(minScale, maxRoomScale);
  const candW = anchorLeft ? anchorX - (left + safeDx) : (right + safeDx) - anchorX;
  const candH = anchorTop ? anchorY - (top + safeDy) : (bottom + safeDy) - anchorY;
  const s = clampUnit(Math.min(candW / maxW, candH / maxH), effectiveMin, maxRoomScale);
  const width = s * maxW;
  const height = s * maxH;
  const nextLeft = anchorLeft ? anchorX - width : anchorX;
  const nextTop = anchorTop ? anchorY - height : anchorY;
  return {
    x: clampUnit(nextLeft, 0, 1 - width),
    y: clampUnit(nextTop, 0, 1 - height),
    width,
    height,
  };
}

export function normalizedCropToPixels(
  rect: CropRect,
  naturalWidth: number,
  naturalHeight: number,
): { x: number; y: number; width: number; height: number } {
  const safeW = Math.max(1, Math.floor(Number.isFinite(naturalWidth) ? naturalWidth : 1));
  const safeH = Math.max(1, Math.floor(Number.isFinite(naturalHeight) ? naturalHeight : 1));
  const rawW = Number.isFinite(rect.width) ? clampUnit(rect.width, 0, 1) : 1;
  const rawH = Number.isFinite(rect.height) ? clampUnit(rect.height, 0, 1) : 1;
  const rawX = Number.isFinite(rect.x) ? clampUnit(rect.x, 0, 1 - rawW) : 0;
  const rawY = Number.isFinite(rect.y) ? clampUnit(rect.y, 0, 1 - rawH) : 0;
  const x = Math.min(safeW - 1, Math.max(0, Math.round(rawX * safeW)));
  const y = Math.min(safeH - 1, Math.max(0, Math.round(rawY * safeH)));
  const width = Math.min(safeW - x, Math.max(1, Math.round(rawW * safeW)));
  const height = Math.min(safeH - y, Math.max(1, Math.round(rawH * safeH)));
  return { x, y, width, height };
}
