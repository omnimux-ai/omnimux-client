/**
 * videoFilmstripExtractor — client-side video thumbnail strip extractor for
 * darkroom timeline scrubbers.
 *
 * Uses an offscreen `<video>` + `<canvas>` with bounded LRU caching, timeout
 * guards, progressive frame updates, abort cancellation, and clean decoder
 * teardown. Never throws on CORS-tainted canvases or unplayable media; callers
 * receive `null` and fall back to subtle darkroom ticks.
 */

import { useEffect, useState } from 'react';

export const DEFAULT_FILMSTRIP_FRAME_COUNT = 8;
export const MAX_FILMSTRIP_CACHE_ENTRIES = 24;

const LOAD_TIMEOUT_MS = 3500;
const SEEK_TIMEOUT_MS = 2500;
const MAX_END_MARGIN_SECONDS = 0.04;

const filmstripCache = new Map<string, readonly string[]>();

export function computeFilmstripTimestamps(
  durationSeconds: number,
  frameCount: number = DEFAULT_FILMSTRIP_FRAME_COUNT,
): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const count = Math.floor(frameCount);
  if (!Number.isFinite(count) || count <= 0) return [];
  const maxTime = Math.max(0, durationSeconds - MAX_END_MARGIN_SECONDS);
  const step = durationSeconds / count;
  const timestamps: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = (i + 0.5) * step;
    const clamped = Math.max(0, Math.min(raw, maxTime));
    timestamps.push(Number(clamped.toFixed(3)));
  }
  return timestamps;
}

export function buildFilmstripCacheKey(
  src: string,
  durationSeconds: number,
  frameCount: number = DEFAULT_FILMSTRIP_FRAME_COUNT,
): string {
  const bucket = Number.isFinite(durationSeconds) ? Math.round(durationSeconds * 10) : 0;
  return `${src}::${bucket}::${Math.floor(frameCount)}`;
}

export function getCachedFilmstrip(key: string): string[] | null {
  const hit = filmstripCache.get(key);
  if (!hit) return null;
  // Promote entry for LRU order.
  filmstripCache.delete(key);
  filmstripCache.set(key, hit);
  return [...hit];
}

export function setCachedFilmstrip(key: string, frames: readonly string[]): void {
  if (!key || frames.length === 0) return;
  if (filmstripCache.has(key)) {
    filmstripCache.delete(key);
  }
  filmstripCache.set(key, [...frames]);
  while (filmstripCache.size > MAX_FILMSTRIP_CACHE_ENTRIES) {
    const oldestKey = filmstripCache.keys().next().value;
    if (oldestKey === undefined) break;
    filmstripCache.delete(oldestKey);
  }
}

export function clearFilmstripCacheForTest(): void {
  filmstripCache.clear();
}

export interface ExtractVideoFilmstripOptions {
  src: string;
  duration: number;
  frameCount?: number;
  thumbWidth?: number;
  thumbHeight?: number;
  signal?: AbortSignal;
  onFrame?: (frames: readonly (string | null)[]) => void;
}

function waitForVideoEvent(
  video: HTMLVideoElement,
  events: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const evt of events) {
        video.removeEventListener(evt, onReady);
      }
      video.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onReady = () => finish(true);
    const onError = () => finish(false);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    for (const evt of events) {
      video.addEventListener(evt, onReady, { once: true });
    }
    video.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function drawCoverFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  targetWidth: number,
  targetHeight: number,
): void {
  const vw = video.videoWidth || targetWidth;
  const vh = video.videoHeight || targetHeight;
  const srcRatio = vw / vh;
  const dstRatio = targetWidth / targetHeight;
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;
  if (srcRatio > dstRatio) {
    sw = vh * dstRatio;
    sx = (vw - sw) / 2;
  } else if (srcRatio < dstRatio) {
    sh = vw / dstRatio;
    sy = (vh - sh) / 2;
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight);
}

export async function extractVideoFilmstripFrames(
  options: ExtractVideoFilmstripOptions,
): Promise<(string | null)[] | null> {
  const {
    src,
    duration,
    frameCount = DEFAULT_FILMSTRIP_FRAME_COUNT,
    thumbWidth = 96,
    thumbHeight = 54,
    signal,
    onFrame,
  } = options;

  if (!src || signal?.aborted) return null;
  const timestamps = computeFilmstripTimestamps(duration, frameCount);
  if (timestamps.length === 0) return null;

  const cacheKey = buildFilmstripCacheKey(src, duration, timestamps.length);
  const cached = getCachedFilmstrip(cacheKey);
  if (cached) {
    onFrame?.(cached);
    return cached;
  }

  if (typeof document === 'undefined') return null;

  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = thumbWidth;
    canvas.height = thumbHeight;
    ctx = canvas.getContext('2d');
  } catch (err) {
    console.debug?.('[video-filmstrip] canvas unavailable', err instanceof Error ? err.name : 'unknown');
    return null;
  }
  if (!ctx) return null;

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  const partial: (string | null)[] = Array.from({ length: timestamps.length }, () => null);
  let decodedCount = 0;

  try {
    const loadPromise = waitForVideoEvent(video, ['loadeddata', 'loadedmetadata'], LOAD_TIMEOUT_MS, signal);
    video.src = src;
    try {
      video.load?.();
    } catch (err) {
      console.debug?.('[video-filmstrip] video.load skipped', err instanceof Error ? err.name : 'unknown');
      return null;
    }
    const loaded = await loadPromise;
    if (!loaded || signal?.aborted) return null;

    for (let i = 0; i < timestamps.length; i += 1) {
      if (signal?.aborted) return null;
      const targetTime = timestamps[i]!;
      const seekPromise = waitForVideoEvent(video, ['seeked'], SEEK_TIMEOUT_MS, signal);
      try {
        video.currentTime = targetTime;
      } catch (err) {
        console.debug?.('[video-filmstrip] seek failed', err instanceof Error ? err.name : 'unknown');
        return null;
      }
      const seeked = await seekPromise;
      if (!seeked || signal?.aborted) continue;

      try {
        drawCoverFrame(ctx, video, thumbWidth, thumbHeight);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          partial[i] = dataUrl;
          decodedCount += 1;
          onFrame?.([...partial]);
        }
      } catch (err) {
        // Likely tainted canvas (SecurityError); bail out cleanly to tick fallback.
        console.debug?.('[video-filmstrip] frame export skipped', err instanceof Error ? err.name : 'unknown');
        return null;
      }
    }

    if (signal?.aborted || decodedCount === 0) return null;
    if (decodedCount === timestamps.length) {
      const complete = partial.filter((item): item is string => typeof item === 'string');
      setCachedFilmstrip(cacheKey, complete);
      return complete;
    }
    // Preserve slot positions on partial decode so frames do not shift horizontally.
    return partial;
  } finally {
    try {
      video.pause?.();
      video.removeAttribute('src');
      video.load?.();
    } catch (err) {
      console.debug?.('[video-filmstrip] teardown skipped', err instanceof Error ? err.name : 'unknown');
    }
  }
}

export interface VideoFilmstripState {
  frames: readonly (string | null)[];
  status: 'idle' | 'loading' | 'ready' | 'fallback';
}

export function useVideoFilmstrip(
  videoRef: React.RefObject<HTMLVideoElement | null> | undefined,
  duration: number,
  frameCount: number = DEFAULT_FILMSTRIP_FRAME_COUNT,
): VideoFilmstripState {
  const [state, setState] = useState<VideoFilmstripState>({ frames: [], status: 'idle' });
  const [sourceToken, setSourceToken] = useState<string>('');

  useEffect(() => {
    const el = videoRef?.current;
    if (!el) {
      setSourceToken('');
      return;
    }
    const syncSource = () => {
      const next = el.currentSrc || el.getAttribute('src') || el.src || '';
      setSourceToken((prev) => (prev === next ? prev : next));
    };
    syncSource();
    el.addEventListener('loadedmetadata', syncSource);
    el.addEventListener('loadeddata', syncSource);
    return () => {
      el.removeEventListener('loadedmetadata', syncSource);
      el.removeEventListener('loadeddata', syncSource);
    };
  }, [videoRef]);

  useEffect(() => {
    if (!sourceToken || !Number.isFinite(duration) || duration <= 0) {
      setState({ frames: [], status: 'fallback' });
      return;
    }
    const cacheKey = buildFilmstripCacheKey(sourceToken, duration, frameCount);
    const cached = getCachedFilmstrip(cacheKey);
    if (cached) {
      setState({ frames: cached, status: 'ready' });
      return;
    }

    const controller = new AbortController();
    setState({ frames: [], status: 'loading' });

    void extractVideoFilmstripFrames({
      src: sourceToken,
      duration,
      frameCount,
      signal: controller.signal,
      onFrame: (partial) => {
        if (!controller.signal.aborted) {
          setState({ frames: partial, status: 'loading' });
        }
      },
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result && result.length > 0) {
        setState({ frames: result, status: 'ready' });
      } else {
        setState({ frames: [], status: 'fallback' });
      }
    });

    return () => {
      controller.abort();
    };
  }, [duration, frameCount, sourceToken]);

  return state;
}
