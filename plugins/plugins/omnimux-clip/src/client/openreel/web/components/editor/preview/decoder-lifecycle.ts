/**
 * Deterministic cut-boundary decoder reconciliation: always release decoders for
 * clips that left the active set (including active transition participants) BEFORE
 * opening decoders for incoming clips so synchronized multi-track cuts never double
 * count outgoing and incoming decoder budgets at the same frame.
 */
export interface DisposableLayerResource {
  input: { [Symbol.dispose]?: () => void };
}

export interface StaleLookaheadEntry {
  needAt: number;
  endTime: number;
}

export function releaseInactiveLayers<T extends DisposableLayerResource>(
  layers: Map<string, T>,
  activeClipIds: ReadonlySet<string>,
): string[] {
  const released: string[] = [];
  for (const [clipId, resource] of [...layers]) {
    if (activeClipIds.has(clipId)) continue;
    layers.delete(clipId);
    try {
      resource.input[Symbol.dispose]?.();
    } catch (error) {
      console.debug(`[Preview] Failed disposing inactive decoder for clip ${clipId}:`, error);
    }
    released.push(clipId);
  }
  return released;
}

export function pruneStaleLookahead<T extends StaleLookaheadEntry>(
  lookahead: Map<string, T>,
  playheadTime: number,
  isStale: (entry: T, time: number) => boolean,
  onEvict: (entry: T) => void,
): string[] {
  const evicted: string[] = [];
  for (const [clipId, entry] of [...lookahead]) {
    if (!isStale(entry, playheadTime)) continue;
    lookahead.delete(clipId);
    onEvict(entry);
    evicted.push(clipId);
  }
  return evicted;
}

export async function reconcileActiveLayerDecoders<
  TClip extends { id: string },
  TResource extends DisposableLayerResource,
  TLookahead extends StaleLookaheadEntry,
>(options: {
  layers: Map<string, TResource>;
  lookahead: Map<string, TLookahead>;
  activeClipIds: ReadonlySet<string>;
  neededEntries: ReadonlyArray<{ clip: TClip; trackIndex: number }>;
  playheadTime: number;
  isStale: (entry: TLookahead, time: number) => boolean;
  onEvictLookahead: (entry: TLookahead) => void;
  openEntries: (entries: ReadonlyArray<{ clip: TClip; trackIndex: number }>) => Promise<void>;
  shouldWarm?: () => boolean;
  warmUpcoming?: () => void;
}): Promise<{ releasedIds: string[]; evictedLookaheadIds: string[] }> {
  // Step 1: Release departing layers and stale look-ahead entries first to free budget.
  const releasedIds = releaseInactiveLayers(options.layers, options.activeClipIds);
  const evictedLookaheadIds = pruneStaleLookahead(
    options.lookahead,
    options.playheadTime,
    options.isStale,
    options.onEvictLookahead,
  );
  // Step 2: Open missing active decoders in parallel after budget is freed.
  const missing = options.neededEntries.filter(({ clip }) => !options.layers.has(clip.id));
  if (missing.length > 0) {
    await options.openEntries(missing);
  }
  // Step 3: Warm upcoming clips only after active layers hold their decoders and playback is still active.
  if (options.shouldWarm ? options.shouldWarm() : true) {
    options.warmUpcoming?.();
  }
  return { releasedIds, evictedLookaheadIds };
}
