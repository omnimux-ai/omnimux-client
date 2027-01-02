import type { PreviewBitmapCache } from "./bitmap-cache";

export interface SizedCanvasLike {
  width: number;
  height: number;
}

export interface GpuLayerBitmapResult {
  bitmap: ImageBitmap;
  owned: boolean;
}

export type StoreBitmapResult = "stored" | "kept-existing" | "rejected";

const MAX_ERROR_MESSAGE_CHARS = 240;
const MAX_ERROR_NAME_CHARS = 48;
const MAX_STAGE_CHARS = 32;

const REDACT_PATTERNS = [
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi,
  /\b(?:blob|data):[^\s"'<>)]+/gi,
  /\\\\[^\s\\"'<>)]+\\[^\s"'<>)]+/g,
  /[A-Za-z]:[\\/][^\s"'<>)]+/g,
  /(?:^|[\s("'=:\[{])\/(?:[^\s/"'<>)]+\/)+[^\s/"'<>)]*/g,
];

function safeCloseBitmap(bitmap: { close?: () => void } | null | undefined): void {
  if (!bitmap || typeof bitmap.close !== "function") return;
  try {
    bitmap.close();
  } catch {
    // Already closed.
  }
}

function sanitizeToken(raw: unknown, maxLen: number, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeErrorMessage(raw: string): string {
  let text = raw.replace(/\s+/g, " ").trim();
  if (!text || text === "[object DOMException]" || text === "[object Object]") {
    return "";
  }
  for (const pattern of REDACT_PATTERNS) {
    text = text.replace(pattern, (match) => {
      const first = match.slice(0, 1);
      const lead =
        first === " " ||
        first === "(" ||
        first === '"' ||
        first === "'" ||
        first === "=" ||
        first === ":" ||
        first === "[" ||
        first === "{"
          ? first
          : "";
      return `${lead}[redacted]`;
    });
  }
  return text.length > MAX_ERROR_MESSAGE_CHARS
    ? `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 3)}...`
    : text;
}

/**
 * Formats a frame-loop exception (including DOMException instances whose
 * default serialization can degrade to `[object DOMException]` in Electron
 * console capture) with optional stage context and redacted paths/URLs.
 */
export function formatMultiTrackFrameError(error: unknown, stage?: string): string {
  const stagePrefix = typeof stage === "string" && stage.trim()
    ? `stage=${sanitizeToken(stage.toLowerCase(), MAX_STAGE_CHARS, "unknown")} `
    : "";

  if (error && typeof error === "object") {
    const record = error as { name?: unknown; message?: unknown };
    const name = sanitizeToken(record.name, MAX_ERROR_NAME_CHARS, "Error");
    const message = typeof record.message === "string" ? sanitizeErrorMessage(record.message) : "";
    return message ? `${stagePrefix}${name}: ${message}` : `${stagePrefix}${name}`;
  }

  if (typeof error === "string") {
    const message = sanitizeErrorMessage(error);
    return message ? `${stagePrefix}${message}` : `${stagePrefix}UnknownError`;
  }

  return `${stagePrefix}UnknownError`;
}

/**
 * Ensures a canvas target has positive dimensions before allocating a matching
 * OffscreenCanvas or calling drawImage (0x0 sources throw InvalidStateError).
 */
export function ensureDrawableCanvasSize(
  canvas: SizedCanvasLike,
  fallbackWidth: number,
  fallbackHeight: number,
): { width: number; height: number } | null {
  if (canvas.width > 0 && canvas.height > 0) {
    return { width: canvas.width, height: canvas.height };
  }
  if (fallbackWidth > 0 && fallbackHeight > 0) {
    canvas.width = fallbackWidth;
    canvas.height = fallbackHeight;
    return { width: fallbackWidth, height: fallbackHeight };
  }
  return null;
}

/**
 * Returns false for nullish values, closed ImageBitmaps (width/height 0), and
 * zero-sized canvases or unready video elements before canvas draw/bitmap calls.
 */
export function hasDrawableDimensions(source: unknown): boolean {
  if (!source || typeof source !== "object") return false;
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
    return source.videoWidth > 0 && source.videoHeight > 0;
  }
  const sized = source as { width?: unknown; height?: unknown };
  return (
    typeof sized.width === "number" &&
    typeof sized.height === "number" &&
    sized.width > 0 &&
    sized.height > 0
  );
}

/**
 * Pins a cache key against ByteBudgetCache LRU eviction and budget shrinks
 * while a frame holds the referenced ImageBitmap. Returns an idempotent release
 * callback that trims any deferred over-budget entries once unpinned.
 */
export function pinCacheKey(
  pinnedCounts: Map<string, number>,
  key: string,
  cache?: PreviewBitmapCache,
): () => void {
  pinnedCounts.set(key, (pinnedCounts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (pinnedCounts.get(key) ?? 0) - 1;
    if (next <= 0) {
      pinnedCounts.delete(key);
    } else {
      pinnedCounts.set(key, next);
    }
    if (cache && cache.byteLength > cache.maxBytes) {
      cache.setBudget(cache.maxBytes);
    }
  };
}

/**
 * Inserts a decoded bitmap unless a live (or pinned) entry already occupies
 * `clipId`, preventing background warmup from replacing and closing a bitmap
 * held by an active frame while still allowing recovery of dead 0x0 entries.
 */
export function storeBitmapWithoutOverwrite(
  cache: PreviewBitmapCache,
  clipId: string,
  bitmap: ImageBitmap,
  isPinned?: (key: string) => boolean,
): StoreBitmapResult {
  const existing = cache.peek(clipId);
  if (existing && (hasDrawableDimensions(existing) || isPinned?.(clipId))) {
    safeCloseBitmap(bitmap);
    return "kept-existing";
  }
  return cache.set(clipId, bitmap) ? "stored" : "rejected";
}

/**
 * Obtains a drawable ImageBitmap for a WebGPU layer without throwing on 0x0,
 * closed, or undecodable fallback canvases returned by preparePreviewFrame.
 */
export async function createGpuLayerBitmap(
  frame: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
  options?: {
    createBitmap?: (source: HTMLCanvasElement | OffscreenCanvas) => Promise<ImageBitmap>;
    isBitmap?: (value: unknown) => value is ImageBitmap;
    onWarn?: (message: string, detail: string) => void;
  },
): Promise<GpuLayerBitmapResult | null> {
  const isBitmap = options?.isBitmap ?? ((value: unknown): value is ImageBitmap =>
    typeof ImageBitmap !== "undefined" && value instanceof ImageBitmap);
  const createBitmap = options?.createBitmap ?? ((source: HTMLCanvasElement | OffscreenCanvas) =>
    createImageBitmap(source));
  const onWarn = options?.onWarn ?? ((message: string, detail: string) => {
    console.warn(message, detail);
  });

  if (isBitmap(frame)) {
    return hasDrawableDimensions(frame) ? { bitmap: frame, owned: false } : null;
  }
  if (!hasDrawableDimensions(frame)) {
    return null;
  }

  try {
    const bitmap = await createBitmap(frame);
    if (!hasDrawableDimensions(bitmap)) {
      safeCloseBitmap(bitmap);
      return null;
    }
    return { bitmap, owned: true };
  } catch (error) {
    onWarn(
      "[Preview] Failed to create GPU layer bitmap:",
      formatMultiTrackFrameError(error, "gpu-layer"),
    );
    return null;
  }
}
