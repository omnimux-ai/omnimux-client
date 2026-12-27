import {
  DEFAULT_PINNED_IMAGE_TOOL_IDS,
  getImageToolMeta,
} from './registry.ts';
import {
  IMAGE_TOOLBAR_PREFS_EVENT,
  IMAGE_TOOLBAR_PREFS_STORAGE_KEY,
  MAX_PINNED_IMAGE_TOOLS,
  type ImageToolId,
  type ToolbarCustomizationState,
} from './types.ts';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Normalize an untrusted pinned-tool ID list: deduplicate, drop unknown or
 * non-pinnable IDs, and cap to MAX_PINNED_IMAGE_TOOLS.
 */
export function normalizePinnedToolIds(
  raw: unknown,
  opts?: { allowEmpty?: boolean },
): ImageToolId[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
  }
  const seen = new Set<ImageToolId>();
  const out: ImageToolId[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const meta = getImageToolMeta(item);
    if (!meta || meta.placement !== 'pinnable') continue;
    if (seen.has(meta.id)) continue;
    seen.add(meta.id);
    out.push(meta.id);
    if (out.length >= MAX_PINNED_IMAGE_TOOLS) break;
  }
  if (out.length === 0 && !opts?.allowEmpty) {
    return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
  }
  return out;
}

export function loadPinnedToolIds(storage?: StorageLike | null): ImageToolId[] {
  const target = storage ?? safeLocalStorage();
  if (!target) return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
  try {
    const raw = target.getItem(IMAGE_TOOLBAR_PREFS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
    const parsed = JSON.parse(raw) as Partial<ToolbarCustomizationState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.pinnedIds)) {
      return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
    }
    return normalizePinnedToolIds(parsed.pinnedIds, { allowEmpty: true });
  } catch (error) {
    console.warn('[image-toolbar] failed to load pinned tools, using defaults', error);
    return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
  }
}

export function savePinnedToolIds(
  pinnedIds: readonly ImageToolId[],
  storage?: StorageLike | null,
): ImageToolId[] {
  const normalized = normalizePinnedToolIds(pinnedIds, { allowEmpty: true });
  const target = storage ?? safeLocalStorage();
  if (target) {
    try {
      const payload: ToolbarCustomizationState = { version: 1, pinnedIds: normalized };
      target.setItem(IMAGE_TOOLBAR_PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch (error) {
      // Storage quota or privacy mode must not block interactive customization.
      console.warn('[image-toolbar] failed to persist pinned tools', error);
    }
  }
  const host = globalThis as unknown as {
    dispatchEvent?: (event: Event) => boolean;
  };
  if (typeof host.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    host.dispatchEvent(new CustomEvent(IMAGE_TOOLBAR_PREFS_EVENT, { detail: { pinnedIds: normalized } }));
  }
  return normalized;
}

export function reorderPinnedToolIds(
  list: readonly ImageToolId[],
  fromIndex: number,
  toIndex: number,
): ImageToolId[] {
  if (
    fromIndex < 0 || fromIndex >= list.length
    || toIndex < 0 || toIndex >= list.length
    || fromIndex === toIndex
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) next.splice(toIndex, 0, moved);
  return next;
}

export function addPinnedToolId(
  list: readonly ImageToolId[],
  toolId: ImageToolId,
): ImageToolId[] {
  const meta = getImageToolMeta(toolId);
  if (!meta || meta.placement !== 'pinnable') return [...list];
  if (list.includes(toolId) || list.length >= MAX_PINNED_IMAGE_TOOLS) return [...list];
  return [...list, toolId];
}

export function removePinnedToolId(
  list: readonly ImageToolId[],
  toolId: ImageToolId,
): ImageToolId[] {
  return list.filter((id) => id !== toolId);
}

export function resetPinnedToolIds(): ImageToolId[] {
  return [...DEFAULT_PINNED_IMAGE_TOOL_IDS].slice(0, MAX_PINNED_IMAGE_TOOLS);
}

function safeLocalStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as unknown as { localStorage?: StorageLike }).localStorage;
    return candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : null;
  } catch (error) {
    console.warn('[image-toolbar] localStorage unavailable', error);
    return null;
  }
}
