/**
 * Persistence and slot manipulation helpers for the customizable 5-slot
 * video node floating toolbar.
 */

import {
  DEFAULT_PINNED_VIDEO_TOOLS,
  MAX_PINNED_VIDEO_TOOLS,
  getVideoToolDef,
  isKnownVideoToolId,
  type VideoToolId,
} from './registry.ts';

export const VIDEO_TOOLBAR_PREFS_STORAGE_KEY = 'omnimux.workflow.videoToolbarPinned.v1';
export const VIDEO_TOOLBAR_PREFS_VERSION = 1;

interface StoredVideoToolbarPrefs {
  version: number;
  pinned: string[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Deduplicates, filters out unknown/unpinnable tool ids, and clamps to
 * `MAX_PINNED_VIDEO_TOOLS`. Falls back to `DEFAULT_PINNED_VIDEO_TOOLS` when the
 * input yields an empty list.
 */
export function normalizePinnedVideoTools(raw: unknown): VideoToolId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_PINNED_VIDEO_TOOLS];
  const seen = new Set<VideoToolId>();
  const result: VideoToolId[] = [];
  for (const item of raw) {
    if (!isKnownVideoToolId(item)) continue;
    const def = getVideoToolDef(item);
    if (!def?.pinnable || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= MAX_PINNED_VIDEO_TOOLS) break;
  }
  return result.length > 0 ? result : [...DEFAULT_PINNED_VIDEO_TOOLS];
}

/** Parse persisted JSON safely; corrupted or outdated payloads fall back to defaults. */
export function parseVideoToolbarPrefs(rawJson: string | null | undefined): VideoToolId[] {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return [...DEFAULT_PINNED_VIDEO_TOOLS];
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<StoredVideoToolbarPrefs>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== VIDEO_TOOLBAR_PREFS_VERSION) {
      return [...DEFAULT_PINNED_VIDEO_TOOLS];
    }
    return normalizePinnedVideoTools(parsed.pinned);
  } catch {
    return [...DEFAULT_PINNED_VIDEO_TOOLS];
  }
}

export function serializeVideoToolbarPrefs(pinned: readonly VideoToolId[]): string {
  const payload: StoredVideoToolbarPrefs = {
    version: VIDEO_TOOLBAR_PREFS_VERSION,
    pinned: normalizePinnedVideoTools(pinned),
  };
  return JSON.stringify(payload);
}

function getDefaultStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function') {
      return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadPinnedVideoTools(storage: StorageLike | null = getDefaultStorage()): VideoToolId[] {
  if (!storage) return [...DEFAULT_PINNED_VIDEO_TOOLS];
  try {
    return parseVideoToolbarPrefs(storage.getItem(VIDEO_TOOLBAR_PREFS_STORAGE_KEY));
  } catch {
    return [...DEFAULT_PINNED_VIDEO_TOOLS];
  }
}

export function savePinnedVideoTools(
  pinned: readonly VideoToolId[],
  storage: StorageLike | null = getDefaultStorage(),
): VideoToolId[] {
  const normalized = normalizePinnedVideoTools(pinned);
  if (!storage) return normalized;
  try {
    storage.setItem(VIDEO_TOOLBAR_PREFS_STORAGE_KEY, serializeVideoToolbarPrefs(normalized));
  } catch (error) {
    console.warn('[video-tools] failed to persist toolbar preferences', error);
  }
  return normalized;
}

/** Swap or move an item inside the pinned list without exceeding slot capacity. */
export function movePinnedTool(
  pinned: readonly VideoToolId[],
  fromIndex: number,
  toIndex: number,
): VideoToolId[] {
  const next = [...pinned];
  if (
    fromIndex < 0 ||
    fromIndex >= next.length ||
    toIndex < 0 ||
    toIndex >= next.length ||
    fromIndex === toIndex
  ) {
    return next;
  }
  const [moved] = next.splice(fromIndex, 1);
  if (moved) {
    next.splice(toIndex, 0, moved);
  }
  return next;
}

/** Add a pinnable tool when capacity allows and it is not already pinned. */
export function addPinnedTool(
  pinned: readonly VideoToolId[],
  toolId: VideoToolId,
): VideoToolId[] {
  const def = getVideoToolDef(toolId);
  if (!def?.pinnable) return [...pinned];
  if (pinned.includes(toolId) || pinned.length >= MAX_PINNED_VIDEO_TOOLS) {
    return [...pinned];
  }
  return [...pinned, toolId];
}

/** Remove a tool from the pinned slots (keeps at least 1 slot or lets user re-add before save). */
export function removePinnedTool(
  pinned: readonly VideoToolId[],
  toolId: VideoToolId,
): VideoToolId[] {
  return pinned.filter((id) => id !== toolId);
}

/** Replace one pinned slot directly with a candidate tool. */
export function replacePinnedTool(
  pinned: readonly VideoToolId[],
  slotIndex: number,
  nextToolId: VideoToolId,
): VideoToolId[] {
  const def = getVideoToolDef(nextToolId);
  if (!def?.pinnable || slotIndex < 0 || slotIndex >= pinned.length) return [...pinned];
  const existingIdx = pinned.indexOf(nextToolId);
  const next = [...pinned];
  if (existingIdx >= 0 && existingIdx !== slotIndex) {
    const prev = next[slotIndex]!;
    next[slotIndex] = nextToolId;
    next[existingIdx] = prev;
    return next;
  }
  next[slotIndex] = nextToolId;
  return next;
}

/** Partition the registry into pinned top-bar tools and overflow More-menu tools. */
export function partitionVideoToolsByPrefs(
  pinned: readonly VideoToolId[],
  availableIds: readonly VideoToolId[],
): { pinned: VideoToolId[]; more: VideoToolId[] } {
  const availableSet = new Set(availableIds);
  const normalized = normalizePinnedVideoTools(pinned);
  const pinnedList = normalized.filter((id) => availableSet.has(id));
  const pinnedSet = new Set(pinnedList);
  const moreList = availableIds.filter((id) => !pinnedSet.has(id));
  return { pinned: pinnedList, more: moreList };
}
