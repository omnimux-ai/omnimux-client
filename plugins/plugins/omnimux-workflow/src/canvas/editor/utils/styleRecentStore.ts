/**
 * Local LRU persistence for recently used Style Library selections.
 */

import { normalizeNodeStyleRefs, type NodeStyleRef } from '../../../shared/graph/styleContext.ts';

const STORAGE_KEY = 'omnimux-workflow:recent-styles:v1';
const MAX_RECENT_STYLES = 30;

export interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getStorage(storage?: MinimalStorage): MinimalStorage | null {
  if (storage) return storage;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage access
  }
  return null;
}

export function readRecentStyles(storage?: MinimalStorage): NodeStyleRef[] {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return normalizeNodeStyleRefs(parsed);
  } catch {
    return [];
  }
}

export function recordRecentStyle(styleRef: NodeStyleRef, storage?: MinimalStorage): NodeStyleRef[] {
  const current = readRecentStyles(storage);
  const [normalized] = normalizeNodeStyleRefs([styleRef]);
  if (!normalized) return current;
  const next = [normalized, ...current.filter((item) => item.id !== normalized.id)].slice(0, MAX_RECENT_STYLES);
  const store = getStorage(storage);
  if (store) {
    try {
      store.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Quota / private mode
    }
  }
  return next;
}

export function removeRecentStyle(styleId: string, storage?: MinimalStorage): NodeStyleRef[] {
  const id = styleId.trim();
  const next = readRecentStyles(storage).filter((item) => item.id !== id);
  const store = getStorage(storage);
  if (store) {
    try {
      store.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Quota / private mode
    }
  }
  return next;
}
