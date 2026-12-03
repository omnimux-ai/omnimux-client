import { MemoryChunkStore, type ChunkStore } from "../../../../core/render-cache/chunk-store";
import { PlaybackGate, sharedPlaybackGate } from "../../../../core/playback/playback-gate";
import { ScrubFrameCache, scrubCacheSize, type CachedFrame } from "./scrub-frame-cache";

export const DEFAULT_SCRUB_INTERVAL_SEC = 0.5;
export const DEFAULT_SCRUB_MAX_FRAMES_PER_MEDIA = 180;
export const DEFAULT_SCRUB_MAX_WIDTH = 320;
export const DEFAULT_PERSISTENT_SCRUB_BYTES = 64 * 1024 * 1024;
export const DEFAULT_SCRUB_TOLERANCE_SEC = 0.75;

const MANIFEST_KEY = "__scrub_manifest_v1__";
const MANIFEST_SCHEMA_VERSION = 1;
const SHA256_RE = /^[0-9a-f]{64}$/;

interface ManifestEntry {
  key: string;
  mediaIdentity: string;
  bucketIndex: number;
  timeSec: number;
  bytes: number;
  lastAccessed: number;
}

interface SerializedManifest {
  version: number;
  entries: ManifestEntry[];
}

export interface PersistentScrubCacheOptions<T extends CachedFrame> {
  store?: ChunkStore;
  memoryCache?: ScrubFrameCache<T>;
  maxMemoryBytes?: number;
  maxPersistentBytes?: number;
  intervalSec?: number;
  maxFramesPerMedia?: number;
  toleranceSec?: number;
  maxWidth?: number;
  gate?: PlaybackGate;
  now?: () => number;
  encodeFrame?: (frame: T, maxWidth: number) => Promise<ArrayBuffer>;
  decodeFrame?: (data: ArrayBuffer) => Promise<T | null>;
}

export interface ScrubCacheLookup<T extends CachedFrame> {
  frame: T;
  bucketTimeSec: number;
  tier: "memory" | "persistent";
}

export interface WarmMediaOptions<T extends CachedFrame> {
  mediaIdentity: string;
  durationSec: number;
  decodeAt: (timeSec: number, signal?: AbortSignal) => Promise<T | null>;
  signal?: AbortSignal;
}

export interface WarmMediaResult {
  mediaIdentity: string;
  decodedCount: number;
  skippedCount: number;
  aborted: boolean;
  stepSec: number;
}

export function scrubMediaIdentity(item: {
  id?: string;
  sourceRef?: { digest?: string };
  omnimuxSource?: { digest?: string; handle?: { sha256?: string } };
  sourceFile?: { size?: number; lastModified?: number };
  metadata?: { fileSize?: number; duration?: number };
}): string {
  const digest = item?.sourceRef?.digest ?? item?.omnimuxSource?.digest ?? item?.omnimuxSource?.handle?.sha256;
  if (typeof digest === "string" && SHA256_RE.test(digest)) {
    return `sha256:${digest}`;
  }
  const id = typeof item?.id === "string" && item.id ? item.id : "unknown";
  const size = Number.isFinite(item?.sourceFile?.size)
    ? item.sourceFile!.size!
    : (Number.isFinite(item?.metadata?.fileSize) ? item.metadata!.fileSize! : 0);
  const modified = Number.isFinite(item?.sourceFile?.lastModified) ? item.sourceFile!.lastModified! : 0;
  return `media:${id}:${size}:${modified}`;
}

export function scrubBucketKey(mediaIdentity: string, bucketIndex: number): string {
  return `${mediaIdentity}:b:${bucketIndex}`;
}

async function defaultEncodeFrame(frame: CachedFrame, maxWidth: number): Promise<ArrayBuffer> {
  if (typeof OffscreenCanvas === "undefined") {
    throw new Error("OffscreenCanvas is unavailable in this environment");
  }
  const target = scrubCacheSize(frame.width, frame.height, maxWidth);
  const canvas = new OffscreenCanvas(target.width, target.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D context is unavailable for scrub encoding");
  }
  ctx.drawImage(frame as unknown as CanvasImageSource, 0, 0, target.width, target.height);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  return blob.arrayBuffer();
}

async function defaultDecodeFrame<T extends CachedFrame>(data: ArrayBuffer): Promise<T | null> {
  if (typeof createImageBitmap !== "function" || typeof Blob === "undefined") {
    return null;
  }
  const bitmap = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
  return bitmap as unknown as T;
}

export class PersistentScrubCache<T extends CachedFrame = ImageBitmap> {
  private readonly store: ChunkStore;
  private readonly memoryCache: ScrubFrameCache<T>;
  private readonly maxPersistentBytes: number;
  private readonly intervalSec: number;
  private readonly maxFramesPerMedia: number;
  private readonly toleranceSec: number;
  private readonly maxWidth: number;
  private readonly gate: PlaybackGate;
  private readonly now: () => number;
  private readonly encodeFrame: (frame: T, maxWidth: number) => Promise<ArrayBuffer>;
  private readonly decodeFrame: (data: ArrayBuffer) => Promise<T | null>;

  private readonly manifest = new Map<string, ManifestEntry>();
  private readonly mediaBuckets = new Map<string, Map<number, ManifestEntry>>();
  private readonly activeWarms = new Map<string, Promise<WarmMediaResult>>();
  private readonly warmControllers = new Set<AbortController>();
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private totalPersistentBytes = 0;
  private disposed = false;

  constructor(options: PersistentScrubCacheOptions<T> = {}) {
    this.store = options.store ?? new MemoryChunkStore();
    this.memoryCache = options.memoryCache ?? new ScrubFrameCache<T>(options.maxMemoryBytes ?? 16 * 1024 * 1024);
    this.maxPersistentBytes = Math.max(1024, options.maxPersistentBytes ?? DEFAULT_PERSISTENT_SCRUB_BYTES);
    this.intervalSec = Math.max(0.05, options.intervalSec ?? DEFAULT_SCRUB_INTERVAL_SEC);
    this.maxFramesPerMedia = Math.max(1, options.maxFramesPerMedia ?? DEFAULT_SCRUB_MAX_FRAMES_PER_MEDIA);
    this.toleranceSec = Math.max(0.05, options.toleranceSec ?? DEFAULT_SCRUB_TOLERANCE_SEC);
    this.maxWidth = Math.max(64, options.maxWidth ?? DEFAULT_SCRUB_MAX_WIDTH);
    this.gate = options.gate ?? sharedPlaybackGate;
    this.now = options.now ?? (() => Date.now());
    this.encodeFrame = options.encodeFrame ?? ((frame, maxWidth) => defaultEncodeFrame(frame, maxWidth));
    this.decodeFrame = options.decodeFrame ?? ((data) => defaultDecodeFrame<T>(data));
  }

  private bucketForTime(timeSec: number, stepSec = this.intervalSec): number {
    const safeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
    return Math.round(safeTime / stepSec);
  }

  private registerEntry(entry: ManifestEntry): void {
    const prev = this.manifest.get(entry.key);
    if (prev) {
      this.totalPersistentBytes = Math.max(0, this.totalPersistentBytes - prev.bytes);
      this.manifest.delete(entry.key);
    }
    this.manifest.set(entry.key, entry);
    this.totalPersistentBytes += entry.bytes;
    let buckets = this.mediaBuckets.get(entry.mediaIdentity);
    if (!buckets) {
      buckets = new Map<number, ManifestEntry>();
      this.mediaBuckets.set(entry.mediaIdentity, buckets);
    }
    buckets.set(entry.bucketIndex, entry);
  }

  private unregisterEntry(key: string): void {
    const existing = this.manifest.get(key);
    if (!existing) return;
    this.manifest.delete(key);
    this.totalPersistentBytes = Math.max(0, this.totalPersistentBytes - existing.bytes);
    const buckets = this.mediaBuckets.get(existing.mediaIdentity);
    if (buckets) {
      buckets.delete(existing.bucketIndex);
      if (buckets.size === 0) this.mediaBuckets.delete(existing.mediaIdentity);
    }
  }

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated || this.disposed) return;
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        try {
          const raw = await this.store.get(MANIFEST_KEY);
          if (!raw) return;
          const text = new TextDecoder().decode(raw);
          const parsed = JSON.parse(text) as SerializedManifest;
          if (!parsed || parsed.version !== MANIFEST_SCHEMA_VERSION || !Array.isArray(parsed.entries)) return;
          for (const item of parsed.entries) {
            if (
              item
              && typeof item.key === "string"
              && typeof item.mediaIdentity === "string"
              && Number.isInteger(item.bucketIndex)
              && Number.isFinite(item.timeSec)
              && Number.isFinite(item.bytes)
              && item.bytes > 0
            ) {
              this.registerEntry({
                key: item.key,
                mediaIdentity: item.mediaIdentity,
                bucketIndex: item.bucketIndex,
                timeSec: item.timeSec,
                bytes: item.bytes,
                lastAccessed: Number.isFinite(item.lastAccessed) ? item.lastAccessed : 0,
              });
            }
          }
        } catch (error) {
          console.warn("[PersistentScrubCache] Failed to hydrate scrub manifest:", error);
        } finally {
          this.hydrated = true;
        }
      })();
    }
    await this.hydratePromise;
  }

  private async saveManifest(): Promise<void> {
    if (this.disposed) return;
    try {
      const payload: SerializedManifest = {
        version: MANIFEST_SCHEMA_VERSION,
        entries: [...this.manifest.values()],
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      await this.store.put(MANIFEST_KEY, bytes.buffer);
    } catch (error) {
      console.warn("[PersistentScrubCache] Failed to persist scrub manifest:", error);
    }
  }

  private async evictLruIfNeeded(): Promise<void> {
    if (this.totalPersistentBytes <= this.maxPersistentBytes) return;
    const evictedKeys: string[] = [];
    for (const [key, entry] of this.manifest.entries()) {
      if (this.totalPersistentBytes <= this.maxPersistentBytes) break;
      evictedKeys.push(key);
      this.unregisterEntry(key);
      void entry;
    }
    if (evictedKeys.length > 0) {
      await this.store.delete(evictedKeys).catch(() => {});
    }
  }

  /**
   * Persist `frame` (or pre-encoded bytes) into L2 without taking ownership of
   * `frame` (caller retains close responsibility, e.g. Preview's L1 cache).
   */
  async persistBucket(
    mediaIdentity: string,
    timeSec: number,
    frame: T,
    encodedBytes?: ArrayBuffer,
  ): Promise<boolean> {
    if (this.disposed || !mediaIdentity || !Number.isFinite(timeSec) || timeSec < 0) return false;
    // Encode before awaiting hydration so L1 LRU eviction cannot close `frame` mid-await.
    const bytes = encodedBytes ?? await this.encodeFrame(frame, this.maxWidth);
    if (this.disposed || !bytes || bytes.byteLength === 0 || bytes.byteLength > this.maxPersistentBytes) {
      return false;
    }
    await this.ensureHydrated();
    if (this.disposed) return false;
    const bucketIndex = this.bucketForTime(timeSec);
    const key = scrubBucketKey(mediaIdentity, bucketIndex);
    await this.store.put(key, bytes);
    if (this.disposed) return false;
    this.registerEntry({
      key,
      mediaIdentity,
      bucketIndex,
      timeSec: Number((bucketIndex * this.intervalSec).toFixed(3)),
      bytes: bytes.byteLength,
      lastAccessed: this.now(),
    });
    await this.evictLruIfNeeded();
    if (this.disposed) return false;
    await this.saveManifest();
    return true;
  }

  /**
   * Store `frame` into L1 memory cache (transferring close ownership to L1) and
   * persist encoded bytes into L2 ChunkStore.
   */
  async putBucket(
    mediaIdentity: string,
    timeSec: number,
    frame: T,
    encodedBytes?: ArrayBuffer,
  ): Promise<boolean> {
    if (this.disposed || !mediaIdentity || !Number.isFinite(timeSec) || timeSec < 0) {
      if (this.disposed) frame.close();
      return false;
    }
    const bucketIndex = this.bucketForTime(timeSec);
    const key = scrubBucketKey(mediaIdentity, bucketIndex);
    const payload = encodedBytes ?? await this.encodeFrame(frame, this.maxWidth);
    if (this.disposed) {
      frame.close();
      return false;
    }
    this.memoryCache.set(key, frame);
    return this.persistBucket(mediaIdentity, timeSec, frame, payload);
  }

  /**
   * Look up the nearest cached scrub frame within `toleranceSec`, searching L1
   * memory first and falling back to L2 persistent ChunkStore.
   */
  async getNearest(
    mediaIdentity: string,
    timeSec: number,
    toleranceSec = this.toleranceSec,
    signal?: AbortSignal,
  ): Promise<ScrubCacheLookup<T> | null> {
    if (this.disposed || signal?.aborted || !mediaIdentity || !Number.isFinite(timeSec) || timeSec < 0) return null;
    await this.ensureHydrated();
    if (this.disposed || signal?.aborted) return null;
    const buckets = this.mediaBuckets.get(mediaIdentity);
    if (!buckets || buckets.size === 0) return null;

    let best: ManifestEntry | null = null;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const entry of buckets.values()) {
      const delta = Math.abs(entry.timeSec - timeSec);
      if (delta <= toleranceSec && delta < bestDelta) {
        best = entry;
        bestDelta = delta;
      }
    }
    if (!best) return null;

    const memHit = this.memoryCache.get(best.key);
    if (memHit) {
      best.lastAccessed = this.now();
      this.registerEntry(best);
      return { frame: memHit, bucketTimeSec: best.timeSec, tier: "memory" };
    }

    const raw = await this.store.get(best.key);
    if (this.disposed || signal?.aborted) return null;
    if (!raw) {
      this.unregisterEntry(best.key);
      return null;
    }
    const decoded = await this.decodeFrame(raw);
    if (!decoded) return null;
    if (this.disposed || signal?.aborted) {
      decoded.close();
      return null;
    }

    best.lastAccessed = this.now();
    this.registerEntry(best);
    // ByteBudgetCache closes `decoded` immediately if it returns false; never return a closed frame.
    const stored = this.memoryCache.set(best.key, decoded);
    if (!stored) return null;
    return { frame: decoded, bucketTimeSec: best.timeSec, tier: "persistent" };
  }

  /**
   * Sequentially pre-warm scrub buckets in ascending timestamp order, pausing
   * cleanly whenever `gate` is active (`playback` / `scrub` / `export`).
   */
  async warmMediaSequentially({
    mediaIdentity,
    durationSec,
    decodeAt,
    signal,
  }: WarmMediaOptions<T>): Promise<WarmMediaResult> {
    if (this.disposed || !mediaIdentity || !Number.isFinite(durationSec) || durationSec <= 0) {
      return { mediaIdentity, decodedCount: 0, skippedCount: 0, aborted: true, stepSec: this.intervalSec };
    }
    const existing = this.activeWarms.get(mediaIdentity);
    if (existing) return existing;

    const controller = new AbortController();
    this.warmControllers.add(controller);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    if (signal?.aborted) controller.abort();

    const stepSec = Math.max(
      this.intervalSec,
      durationSec / Math.max(1, this.maxFramesPerMedia - 1),
    );

    const task = (async (): Promise<WarmMediaResult> => {
      await this.ensureHydrated();
      let decodedCount = 0;
      let skippedCount = 0;
      let aborted = false;

      const count = Math.min(this.maxFramesPerMedia, Math.floor(durationSec / stepSec) + 1);
      for (let idx = 0; idx < count; idx += 1) {
        if (this.disposed || controller.signal.aborted || signal?.aborted) {
          aborted = true;
          break;
        }
        const timeSec = Number(Math.min(durationSec - 0.001, idx * stepSec).toFixed(3));
        const bucketIndex = this.bucketForTime(timeSec);
        const key = scrubBucketKey(mediaIdentity, bucketIndex);
        if (this.manifest.has(key)) {
          skippedCount += 1;
          continue;
        }
        try {
          if (this.gate.isGated()) {
            await this.gate.waitUntilClear(controller.signal);
          }
          if (this.disposed || controller.signal.aborted || signal?.aborted) {
            aborted = true;
            break;
          }
          const frame = await decodeAt(Math.max(0, timeSec), controller.signal);
          if (!frame) continue;
          try {
            if (!this.disposed && !controller.signal.aborted && !signal?.aborted) {
              const encoded = await this.encodeFrame(frame, this.maxWidth);
              if (encoded.byteLength > 0) {
                await this.persistBucket(mediaIdentity, timeSec, frame, encoded);
                decodedCount += 1;
              }
            }
          } finally {
            frame.close();
          }
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            aborted = true;
            break;
          }
          console.warn("[PersistentScrubCache] Sequential warm frame skipped:", error);
        }
      }

      return { mediaIdentity, decodedCount, skippedCount, aborted, stepSec };
    })().finally(() => {
      signal?.removeEventListener("abort", onExternalAbort);
      this.warmControllers.delete(controller);
      this.activeWarms.delete(mediaIdentity);
    });

    this.activeWarms.set(mediaIdentity, task);
    return task;
  }

  cancelWarming(): void {
    for (const controller of this.warmControllers) {
      controller.abort();
    }
    this.warmControllers.clear();
  }

  clearMemory(): void {
    this.memoryCache.clear();
  }

  async clearAll(): Promise<void> {
    this.cancelWarming();
    this.memoryCache.clear();
    this.manifest.clear();
    this.mediaBuckets.clear();
    this.totalPersistentBytes = 0;
    await this.store.clear();
  }

  stats() {
    return {
      memoryEntries: this.memoryCache.size,
      memoryBytes: this.memoryCache.byteLength,
      persistentEntries: this.manifest.size,
      persistentBytes: this.totalPersistentBytes,
      activeWarms: this.activeWarms.size,
      hydrated: this.hydrated,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.cancelWarming();
    this.memoryCache.clear();
    const closeable = this.store as { close?: () => void };
    if (typeof closeable.close === "function") {
      try {
        closeable.close();
      } catch (error) {
        console.warn("[PersistentScrubCache] Failed to close scrub ChunkStore:", error);
      }
    }
  }
}
