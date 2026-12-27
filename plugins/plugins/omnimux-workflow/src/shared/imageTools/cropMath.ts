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

/**
 * Fit the largest centered rect matching target pixel aspect ratio inside [0..1]^2.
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
  const sourceAspect = naturalWidth / naturalHeight;
  const normRatio = pixelAspect / sourceAspect;
  const cx = current.x + current.width / 2;
  const cy = current.y + current.height / 2;

  let width = Math.max(MIN_CROP_SIZE, current.width);
  let height = width / normRatio;

  if (height > 1) {
    height = 1;
    width = height * normRatio;
  }
  if (width > 1) {
    width = 1;
    height = width / normRatio;
  }
  if (width < MIN_CROP_SIZE) {
    width = MIN_CROP_SIZE;
    height = Math.min(1, width / normRatio);
  }
  if (height < MIN_CROP_SIZE) {
    height = MIN_CROP_SIZE;
    width = Math.min(1, height * normRatio);
  }

  return clampCropRect({
    x: cx - width / 2,
    y: cy - height / 2,
    width,
    height,
  });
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
  if (handle === 'move') {
    return clampCropRect({
      x: start.x + dx,
      y: start.y + dy,
      width: start.width,
      height: start.height,
    });
  }

  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;

  if (handle.includes('w')) left = Math.min(right - MIN_CROP_SIZE, Math.max(0, left + dx));
  if (handle.includes('e')) right = Math.max(left + MIN_CROP_SIZE, Math.min(1, right + dx));
  if (handle.includes('n')) top = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, top + dy));
  if (handle.includes('s')) bottom = Math.max(top + MIN_CROP_SIZE, Math.min(1, bottom + dy));

  if (!pixelAspect || pixelAspect <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    return clampCropRect({ x: left, y: top, width: right - left, height: bottom - top });
  }

  const normRatio = pixelAspect / (naturalWidth / naturalHeight);
  let width = right - left;
  let height = bottom - top;

  const anchorLeft = handle.includes('w');
  const anchorTop = handle.includes('n');

  if (handle === 'n' || handle === 's') {
    width = Math.min(1, Math.max(MIN_CROP_SIZE, height * normRatio));
    height = width / normRatio;
    const cx = start.x + start.width / 2;
    left = Math.max(0, Math.min(1 - width, cx - width / 2));
    right = left + width;
    if (anchorTop) top = bottom - height;
    else bottom = top + height;
  } else if (handle === 'e' || handle === 'w') {
    height = Math.min(1, Math.max(MIN_CROP_SIZE, width / normRatio));
    width = height * normRatio;
    const cy = start.y + start.height / 2;
    top = Math.max(0, Math.min(1 - height, cy - height / 2));
    bottom = top + height;
    if (anchorLeft) left = right - width;
    else right = left + width;
  } else {
    if (width / height > normRatio) width = height * normRatio;
    else height = width / normRatio;
    if (anchorLeft) left = Math.max(0, right - width);
    else right = Math.min(1, left + width);
    if (anchorTop) top = Math.max(0, bottom - height);
    else bottom = Math.min(1, top + height);
    width = right - left;
    height = bottom - top;
    if (width / height > normRatio) width = height * normRatio;
    else height = width / normRatio;
    if (anchorLeft) left = right - width;
    if (anchorTop) top = bottom - height;
  }

  return clampCropRect({ x: left, y: top, width, height });
}

export function normalizedCropToPixels(
  rect: CropRect,
  naturalWidth: number,
  naturalHeight: number,
): { x: number; y: number; width: number; height: number } {
  const safeW = Math.max(1, Math.floor(naturalWidth));
  const safeH = Math.max(1, Math.floor(naturalHeight));
  const clamped = clampCropRect(rect);
  const x = Math.min(safeW - 1, Math.max(0, Math.round(clamped.x * safeW)));
  const y = Math.min(safeH - 1, Math.max(0, Math.round(clamped.y * safeH)));
  const width = Math.min(safeW - x, Math.max(1, Math.round(clamped.width * safeW)));
  const height = Math.min(safeH - y, Math.max(1, Math.round(clamped.height * safeH)));
  return { x, y, width, height };
}
