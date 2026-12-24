import { bitmapByteSize, type PreviewBitmapCache } from "./bitmap-cache";

export interface NativeImageLease {
  bitmap: ImageBitmap;
  release: () => void;
}

export interface NativeImageWarmCandidate {
  clipId: string;
  version: string;
  decode: () => Promise<ImageBitmap | null>;
}

export interface NativeImageLeaseManagerOptions {
  cache: PreviewBitmapCache;
  versionMap: Map<string, string>;
  pinnedCounts: Map<string, number>;
  isActive: () => boolean;
}

type SettledDecode =
  | { kind: "none" }
  | { kind: "cached"; bitmap: ImageBitmap }
  | { kind: "transient"; bitmap: ImageBitmap };

interface InFlightEntry {
  waiters: number;
  promise: Promise<SettledDecode>;
}

function safeCloseBitmap(bitmap: ImageBitmap): void {
  try {
    bitmap.close();
  } catch {
    // Already closed.
  }
}

function makeVersionKey(clipId: string, version: string): string {
  return `${clipId}\0${version}`;
}

/**
 * Coordinates decoded ImageBitmap lifetimes across concurrent native-playback
 * frame compositing and sequential background warmup.
 *
 * - In-flight decodes are keyed by `(clipId, version)` so a slow stale decode
 *   cannot poison or overwrite a newer version request.
 * - Cached entries are pinned in `pinnedCounts` before insertion/return so no
 *   concurrent `cache.set()` or `trim()` can close an active frame's bitmap.
 * - Oversized (and superseded stale-version) bitmaps bypass `ByteBudgetCache`
 *   and are refcounted across concurrent waiters, closing only when the final
 *   lease releases.
 */
export class NativeImageLeaseManager {
  private readonly cache: PreviewBitmapCache;
  private readonly versionMap: Map<string, string>;
  private readonly pinnedCounts: Map<string, number>;
  private readonly isActive: () => boolean;

  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly latestRequestedVersion = new Map<string, string>();
  private readonly transientRefCounts = new Map<ImageBitmap, number>();
  private readonly oversizedVersionBytes = new Map<string, number>();
  private readonly failedWarmVersionKeys = new Set<string>();

  private pendingWarmCandidates: NativeImageWarmCandidate[] = [];
  private isWarming = false;
  private disposed = false;

  constructor(options: NativeImageLeaseManagerOptions) {
    this.cache = options.cache;
    this.versionMap = options.versionMap;
    this.pinnedCounts = options.pinnedCounts;
    this.isActive = options.isActive;
  }

  private addPin(clipId: string, delta: number): void {
    if (delta <= 0) return;
    this.pinnedCounts.set(clipId, (this.pinnedCounts.get(clipId) ?? 0) + delta);
  }

  private releasePin(clipId: string, delta: number): void {
    if (delta <= 0) return;
    const next = (this.pinnedCounts.get(clipId) ?? 0) - delta;
    if (next <= 0) {
      this.pinnedCounts.delete(clipId);
    } else {
      this.pinnedCounts.set(clipId, next);
    }
    if (this.cache.byteLength > this.cache.maxBytes) {
      this.cache.setBudget(this.cache.maxBytes);
    }
  }

  private releaseTransient(bitmap: ImageBitmap): void {
    const remaining = (this.transientRefCounts.get(bitmap) ?? 0) - 1;
    if (remaining <= 0) {
      this.transientRefCounts.delete(bitmap);
      safeCloseBitmap(bitmap);
      return;
    }
    this.transientRefCounts.set(bitmap, remaining);
  }

  private makeLease(
    clipId: string,
    settled: Exclude<SettledDecode, { kind: "none" }>,
    preferRetainOnRelease: boolean,
  ): NativeImageLease {
    let released = false;
    return {
      bitmap: settled.bitmap,
      release: () => {
        if (released) return;
        released = true;
        if (settled.kind === "cached") {
          if (preferRetainOnRelease && this.cache.peek(clipId)) {
            this.cache.get(clipId);
          }
          this.releasePin(clipId, 1);
          return;
        }
        this.releaseTransient(settled.bitmap);
      },
    };
  }

  private settleTransient(
    bitmap: ImageBitmap,
    waiters: number,
  ): SettledDecode {
    if (waiters <= 0) {
      safeCloseBitmap(bitmap);
      return { kind: "none" };
    }
    this.transientRefCounts.set(bitmap, waiters);
    return { kind: "transient", bitmap };
  }

  private async acquireInternal(
    clipId: string,
    version: string,
    decode: () => Promise<ImageBitmap | null>,
    preferRetainOnRelease: boolean,
  ): Promise<NativeImageLease | null> {
    if (this.disposed || !this.isActive()) return null;

    this.latestRequestedVersion.set(clipId, version);
    const versionKey = makeVersionKey(clipId, version);
    const existing = this.cache.peek(clipId);
    if (existing) {
      if ((this.versionMap.get(clipId) ?? "") === version) {
        this.addPin(clipId, 1);
        const touched = this.cache.get(clipId) ?? existing;
        return this.makeLease(
          clipId,
          { kind: "cached", bitmap: touched },
          preferRetainOnRelease,
        );
      }
      if ((this.pinnedCounts.get(clipId) ?? 0) === 0) {
        this.cache.delete(clipId);
        this.versionMap.delete(clipId);
      }
    }

    let entry = this.inFlight.get(versionKey);
    if (!entry) {
      const created: InFlightEntry = {
        waiters: 0,
        promise: Promise.resolve({ kind: "none" }),
      };
      created.promise = Promise.resolve()
        .then(() => decode())
        .catch((error) => {
          console.warn(`Failed to decode image bitmap for ${clipId}:`, error);
          return null;
        })
        .then((decoded): SettledDecode => {
          this.inFlight.delete(versionKey);
          if (!decoded) return { kind: "none" };
          if (this.disposed || !this.isActive()) {
            safeCloseBitmap(decoded);
            return { kind: "none" };
          }

          const bytes = bitmapByteSize(decoded);
          if (bytes > this.cache.maxBytes) {
            this.oversizedVersionBytes.set(versionKey, bytes);
            return this.settleTransient(decoded, created.waiters);
          }

          const cachedNow = this.cache.peek(clipId);
          const cachedVersion = this.versionMap.get(clipId) ?? "";
          if (
            this.latestRequestedVersion.get(clipId) !== version ||
            (cachedNow &&
              cachedVersion !== version &&
              (this.pinnedCounts.get(clipId) ?? 0) > 0)
          ) {
            return this.settleTransient(decoded, created.waiters);
          }

          if (cachedNow && cachedVersion === version) {
            if (cachedNow !== decoded) {
              safeCloseBitmap(decoded);
            }
            this.cache.get(clipId);
            this.addPin(clipId, created.waiters);
            return { kind: "cached", bitmap: cachedNow };
          }

          // Pin before insertion so ByteBudgetCache treats this entry as active
          // immediately and never evicts it while current waiters hold leases.
          this.addPin(clipId, created.waiters);
          const stored = this.cache.set(clipId, decoded);
          if (stored) {
            this.versionMap.set(clipId, version);
            return { kind: "cached", bitmap: decoded };
          }

          this.releasePin(clipId, created.waiters);
          this.oversizedVersionBytes.set(versionKey, bytes);
          return this.settleTransient(decoded, created.waiters);
        });
      entry = created;
      this.inFlight.set(versionKey, entry);
    }

    entry.waiters += 1;
    const settled = await entry.promise;
    if (settled.kind === "none") return null;

    const lease = this.makeLease(clipId, settled, preferRetainOnRelease);
    if (this.disposed || !this.isActive()) {
      lease.release();
      return null;
    }
    return lease;
  }

  acquire(
    clipId: string,
    version: string,
    decode: () => Promise<ImageBitmap | null>,
    options?: { preferRetainOnRelease?: boolean },
  ): Promise<NativeImageLease | null> {
    return this.acquireInternal(
      clipId,
      version,
      decode,
      options?.preferRetainOnRelease ?? true,
    );
  }

  warmUpcoming(candidates: readonly NativeImageWarmCandidate[]): void {
    if (this.disposed || !this.isActive()) return;
    this.pendingWarmCandidates = [...candidates];
    if (this.isWarming) return;
    if (this.cache.byteLength >= this.cache.maxBytes * 0.75) return;
    if (this.pendingWarmCandidates.length === 0) return;

    this.isWarming = true;
    void (async () => {
      try {
        while (!this.disposed && this.isActive()) {
          if (this.cache.byteLength >= this.cache.maxBytes * 0.75) {
            this.pendingWarmCandidates = [];
            break;
          }
          const next = this.pendingWarmCandidates.shift();
          if (!next) break;
          const versionKey = makeVersionKey(next.clipId, next.version);
          if (this.failedWarmVersionKeys.has(versionKey)) continue;
          const knownOversized = this.oversizedVersionBytes.get(versionKey);
          if (knownOversized !== undefined && knownOversized > this.cache.maxBytes) {
            continue;
          }
          if (
            this.cache.peek(next.clipId) &&
            (this.versionMap.get(next.clipId) ?? "") === next.version
          ) {
            continue;
          }
          if (this.inFlight.has(versionKey)) continue;

          const lease = await this.acquireInternal(
            next.clipId,
            next.version,
            next.decode,
            false,
          );
          if (!lease) {
            if (!this.disposed && this.isActive()) {
              this.failedWarmVersionKeys.add(versionKey);
            }
          } else {
            lease.release();
          }

          if (this.cache.byteLength >= this.cache.maxBytes * 0.75) {
            this.pendingWarmCandidates = [];
            break;
          }
        }
      } finally {
        this.isWarming = false;
      }
    })();
  }

  dispose(): void {
    this.disposed = true;
    this.pendingWarmCandidates = [];
  }
}
