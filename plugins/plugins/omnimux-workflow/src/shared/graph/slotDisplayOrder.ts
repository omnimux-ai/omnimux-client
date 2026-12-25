import type { MaterialType } from '../canvasTypes.ts';
import { isPromptInput } from '../validation/compatKernel.ts';
import type { SlotSelection } from './feedSlot/assembleEffectiveInputs.ts';
import type { SlotBindings, SlotLayout, SlotSpec } from './feedSlot/index.ts';
import { isNumberedMediaType, type NumberedMediaType } from './promptRefFormat.ts';

export function isStripReorderableSlot(
  spec: Pick<SlotSpec, 'slot' | 'role' | 'type' | 'composition'>,
): boolean {
  return (spec.role === 'reference' && spec.type !== 'text') || isPromptInput(spec) || Boolean(spec.composition);
}

export interface DisplayOrderItemMeta {
  slot?: string;
  edgeId?: string;
  sourceNodeId?: string;
  ordinal?: number;
  mediaType?: MaterialType | string;
}

export interface VisibleMediaSlotEntry {
  slot: string;
  edgeId?: string;
  sourceNodeId?: string;
  mediaType: NumberedMediaType;
  /** 0-based visual ordinal from left to right. */
  index: number;
  /** 1-based visual badge ordinal ("1", "2", "3"). */
  displayNumber: number;
}

export function mediaSlotKey(slot: string | undefined, edgeId: string | undefined): string | undefined {
  return slot && edgeId ? `${slot}:${edgeId}` : undefined;
}

/**
 * Order media slot items using the exact left-to-right rules rendered by `SlotWells`:
 * - `pair` / `named` presets follow `layout.slots` left-to-right order (and input order within a slot).
 * - `strip` preset renders active `reference` slots first (sorted by display/ordinal order),
 *   followed by non-reference named media slots in `layout.slots` order.
 */
export function orderMediaSlotItemsForDisplay<T>(
  layout: Pick<SlotLayout, 'preset' | 'slots'> | undefined,
  items: readonly T[],
  readMeta: (item: T, index: number) => DisplayOrderItemMeta,
  options?: { explicitEdgeOrder?: readonly string[] },
): T[] {
  if (items.length <= 1 || !layout || layout.slots.length === 0) {
    return [...items];
  }

  const indexed = items.map((item, inputIndex) => ({
    item,
    inputIndex,
    meta: readMeta(item, inputIndex),
  }));

  const mediaSpecs = layout.slots.filter((spec) => !isPromptInput(spec) && !spec.composition);
  if (mediaSpecs.length === 0) {
    return [...items];
  }

  const slotRank = new Map<string, number>();
  mediaSpecs.forEach((spec, idx) => {
    if (!slotRank.has(spec.slot)) slotRank.set(spec.slot, idx);
  });

  const explicitRank = new Map<string, number>();
  if (layout.preset === 'strip' && options?.explicitEdgeOrder?.length) {
    options.explicitEdgeOrder.forEach((edgeId, idx) => {
      if (edgeId && !explicitRank.has(edgeId)) explicitRank.set(edgeId, idx);
    });
  }

  const compareEntries = (a: (typeof indexed)[number], b: (typeof indexed)[number]): number => {
    const rankA = a.meta.slot !== undefined ? (slotRank.get(a.meta.slot) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    const rankB = b.meta.slot !== undefined ? (slotRank.get(b.meta.slot) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    if (rankA !== rankB) return rankA - rankB;
    const ordA = a.meta.ordinal ?? a.inputIndex;
    const ordB = b.meta.ordinal ?? b.inputIndex;
    if (ordA !== ordB) return ordA - ordB;
    return a.inputIndex - b.inputIndex;
  };

  const compareReferenceEntries = (a: (typeof indexed)[number], b: (typeof indexed)[number]): number => {
    if (explicitRank.size > 0) {
      const expA = a.meta.edgeId !== undefined ? explicitRank.get(a.meta.edgeId) : undefined;
      const expB = b.meta.edgeId !== undefined ? explicitRank.get(b.meta.edgeId) : undefined;
      if (expA !== undefined || expB !== undefined) {
        if (expA === undefined) return 1;
        if (expB === undefined) return -1;
        if (expA !== expB) return expA - expB;
      }
    }
    return compareEntries(a, b);
  };

  if (layout.preset === 'pair' || layout.preset === 'named') {
    return indexed.sort(compareEntries).map((entry) => entry.item);
  }

  const referenceSlotNames = new Set(
    mediaSpecs
      .filter((spec) => spec.role === 'reference' && spec.type !== 'text')
      .map((spec) => spec.slot),
  );

  const referenceEntries: typeof indexed = [];
  const namedEntries: typeof indexed = [];
  const extraEntries: typeof indexed = [];

  for (const entry of indexed) {
    const slotName = entry.meta.slot;
    if (slotName && referenceSlotNames.has(slotName)) {
      referenceEntries.push(entry);
    } else if (slotName && slotRank.has(slotName)) {
      namedEntries.push(entry);
    } else if (!slotName) {
      referenceEntries.push(entry);
    } else {
      extraEntries.push(entry);
    }
  }

  referenceEntries.sort(compareReferenceEntries);
  namedEntries.sort(compareEntries);

  return [...referenceEntries, ...namedEntries, ...extraEntries].map((entry) => entry.item);
}

/**
 * Compute unified 0-based left-to-right ordinals for all active numbered media slot cards
 * (`image` / `video` / `audio`), excluding text/table/document slots and inactive/invalid occupants.
 */
export function resolveVisibleMediaSlotOrdinals(args: {
  layout: Pick<SlotLayout, 'preset' | 'slots'>;
  records?: readonly SlotSelection[];
  bindings?: SlotBindings;
  upstreams?: readonly { edgeId?: string; nodeId: string; materialType: MaterialType }[];
  explicitEdgeOrder?: readonly string[];
}): {
  entries: VisibleMediaSlotEntry[];
  ordinals: Map<string, number>;
} {
  const { layout, records, bindings, upstreams = [], explicitEdgeOrder } = args;
  const upstreamByEdge = new Map(
    upstreams.flatMap((item) => (item.edgeId ? [[item.edgeId, item] as const] : [])),
  );
  const upstreamOrder = new Map(
    upstreams.flatMap((item, index) => (item.edgeId ? [[item.edgeId, index] as const] : [])),
  );

  type RawEntry = {
    slot: string;
    edgeId?: string;
    sourceNodeId?: string;
    ordinal: number;
    mediaType: NumberedMediaType;
  };

  const rawEntries: RawEntry[] = [];

  if (records) {
    records.forEach((record, index) => {
      if (record.state === 'inactive' || record.state === 'invalid') return;
      if (isPromptInput(record.slot) || record.slot.composition) return;
      const upstream = record.occupant.edgeId ? upstreamByEdge.get(record.occupant.edgeId) : undefined;
      const resolvedType = upstream?.materialType ?? record.asset?.type ?? record.slot.type;
      if (!isNumberedMediaType(resolvedType)) return;
      rawEntries.push({
        slot: record.slot.slot,
        edgeId: record.occupant.edgeId,
        sourceNodeId: record.occupant.sourceNodeId,
        ordinal: index,
        mediaType: resolvedType,
      });
    });
  } else if (bindings) {
    let seq = 0;
    for (const [slotName, list] of Object.entries(bindings)) {
      const spec = layout.slots.find((item) => item.slot === slotName);
      if (spec && (isPromptInput(spec) || spec.composition)) continue;
      for (const occupant of list ?? []) {
        if (occupant.use === 'inactive') continue;
        const upstream = occupant.edgeId ? upstreamByEdge.get(occupant.edgeId) : undefined;
        const resolvedType = upstream?.materialType ?? spec?.type;
        if (!isNumberedMediaType(resolvedType)) continue;
        const fallbackOrd = occupant.ordinal ?? (occupant.edgeId ? upstreamOrder.get(occupant.edgeId) : undefined) ?? seq;
        rawEntries.push({
          slot: slotName,
          edgeId: occupant.edgeId,
          sourceNodeId: occupant.sourceNodeId,
          ordinal: fallbackOrd,
          mediaType: resolvedType,
        });
        seq += 1;
      }
    }
  }

  const ordered = orderMediaSlotItemsForDisplay(
    layout,
    rawEntries,
    (entry) => ({
      slot: entry.slot,
      edgeId: entry.edgeId,
      sourceNodeId: entry.sourceNodeId,
      ordinal: entry.ordinal,
      mediaType: entry.mediaType,
    }),
    { explicitEdgeOrder },
  );

  const ordinals = new Map<string, number>();
  const entries: VisibleMediaSlotEntry[] = [];

  ordered.forEach((entry, index) => {
    const slotKey = mediaSlotKey(entry.slot, entry.edgeId);
    if (slotKey && !ordinals.has(slotKey)) ordinals.set(slotKey, index);
    if (entry.edgeId && !ordinals.has(entry.edgeId)) ordinals.set(entry.edgeId, index);
    if (entry.sourceNodeId && !ordinals.has(entry.sourceNodeId)) ordinals.set(entry.sourceNodeId, index);
    entries.push({
      slot: entry.slot,
      edgeId: entry.edgeId,
      sourceNodeId: entry.sourceNodeId,
      mediaType: entry.mediaType,
      index,
      displayNumber: index + 1,
    });
  });

  return { entries, ordinals };
}
