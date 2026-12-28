/**
 * Pure contract and geometry helpers for local image watermark removal (`remove_watermark`).
 * Kept React-free so overlay UI, host routes, and node --test share one source of truth.
 */

export const IMAGE_WATERMARK_MAX_REGIONS = 32;
export const IMAGE_WATERMARK_MIN_BOX = 0.015;
export const IMAGE_WATERMARK_METHODS = ['auto', 'delogo', 'blur'] as const;
export type ImageWatermarkMethod = (typeof IMAGE_WATERMARK_METHODS)[number];

export const DEFAULT_IMAGE_WATERMARK_METHOD: ImageWatermarkMethod = 'auto';
export const DEFAULT_IMAGE_WATERMARK_PAD_FRACTION = 0.012;

export interface ImageWatermarkBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ImageWatermarkDraft {
  regions: ImageWatermarkBox[];
  method: ImageWatermarkMethod;
  padFraction?: number;
}

export interface ContainedImageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface WatermarkHistoryState<T> {
  past: T[][];
  present: T[];
  future: T[][];
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

export function clampWatermarkBox(box: ImageWatermarkBox): ImageWatermarkBox {
  const x = round4(clamp(box.x, 0, 0.999));
  const y = round4(clamp(box.y, 0, 0.999));
  const maxW = Math.max(0.001, 1 - x);
  const maxH = Math.max(0.001, 1 - y);
  const w = round4(clamp(box.w, 0.001, maxW));
  const h = round4(clamp(box.h, 0.001, maxH));
  return { x, y, w, h };
}

export function computeContainedImageRect(
  containerW: number,
  containerH: number,
  naturalW?: number,
  naturalH?: number,
): ContainedImageRect {
  if (!(containerW > 0) || !(containerH > 0)) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  if (!naturalW || !naturalH || !(naturalW > 0) || !(naturalH > 0)) {
    return { left: 0, top: 0, width: containerW, height: containerH };
  }
  const containerRatio = containerW / containerH;
  const imageRatio = naturalW / naturalH;
  if (imageRatio >= containerRatio) {
    const width = containerW;
    const height = containerW / imageRatio;
    return { left: 0, top: (containerH - height) / 2, width, height };
  }
  const height = containerH;
  const width = containerH * imageRatio;
  return { left: (containerW - width) / 2, top: 0, width, height };
}

export function isValidWatermarkBox(raw: unknown): raw is ImageWatermarkBox {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const { x, y, w, h } = rec;
  if (
    typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof w !== 'number' || !Number.isFinite(w)
    || typeof h !== 'number' || !Number.isFinite(h)
  ) {
    return false;
  }
  if (x < 0 || x > 0.999 || y < 0 || y > 0.999) return false;
  if (w < 0.001 || w > 1 || h < 0.001 || h > 1) return false;
  if (x + w > 1.001 || y + h > 1.001) return false;
  return true;
}

export type ImageWatermarkValidationResult =
  | { ok: true; draft: { regions: ImageWatermarkBox[]; method: ImageWatermarkMethod; padFraction: number } }
  | { ok: false; message: string };

export function validateImageWatermarkDraft(
  raw: Partial<ImageWatermarkDraft> | null | undefined,
): ImageWatermarkValidationResult {
  const regionsRaw = raw?.regions;
  if (!Array.isArray(regionsRaw) || regionsRaw.length === 0) {
    return { ok: false, message: '请至少框选 1 处需要清除的水印区域' };
  }
  if (regionsRaw.length > IMAGE_WATERMARK_MAX_REGIONS) {
    return { ok: false, message: `最多支持同时框选 ${IMAGE_WATERMARK_MAX_REGIONS} 处区域` };
  }
  const regions: ImageWatermarkBox[] = [];
  for (const item of regionsRaw) {
    if (!isValidWatermarkBox(item)) {
      return { ok: false, message: '选框坐标超出图片有效范围' };
    }
    regions.push(clampWatermarkBox(item));
  }

  const methodRaw = raw?.method ?? DEFAULT_IMAGE_WATERMARK_METHOD;
  if (typeof methodRaw !== 'string' || !(IMAGE_WATERMARK_METHODS as readonly string[]).includes(methodRaw)) {
    return { ok: false, message: '修复方式必须是智能选择、邻域插值或柔和模糊' };
  }

  const padRaw = raw?.padFraction ?? DEFAULT_IMAGE_WATERMARK_PAD_FRACTION;
  if (typeof padRaw !== 'number' || !Number.isFinite(padRaw) || padRaw < 0 || padRaw > 0.1) {
    return { ok: false, message: '边缘外扩比例需在 0 到 0.1 之间' };
  }

  return {
    ok: true,
    draft: {
      regions,
      method: methodRaw as ImageWatermarkMethod,
      padFraction: padRaw,
    },
  };
}

export function createWatermarkHistory<T>(initial: T[] = []): WatermarkHistoryState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushWatermarkHistory<T>(
  state: WatermarkHistoryState<T>,
  nextPresent: T[],
): WatermarkHistoryState<T> {
  return {
    past: [...state.past, state.present],
    present: nextPresent,
    future: [],
  };
}

export function undoWatermarkHistory<T>(
  state: WatermarkHistoryState<T>,
): WatermarkHistoryState<T> {
  if (state.past.length === 0) return state;
  const prev = state.past[state.past.length - 1]!;
  return {
    past: state.past.slice(0, -1),
    present: prev,
    future: [state.present, ...state.future],
  };
}

export function redoWatermarkHistory<T>(
  state: WatermarkHistoryState<T>,
): WatermarkHistoryState<T> {
  if (state.future.length === 0) return state;
  const next = state.future[0]!;
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
}
