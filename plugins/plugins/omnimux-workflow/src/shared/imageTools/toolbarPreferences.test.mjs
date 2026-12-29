import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPinnedToolId,
  loadPinnedToolIds,
  normalizePinnedToolIds,
  removePinnedToolId,
  reorderPinnedToolIds,
  resetPinnedToolIds,
  savePinnedToolIds,
} from './toolbarPreferences.ts';
import { DEFAULT_PINNED_IMAGE_TOOL_IDS } from './registry.ts';
import { IMAGE_TOOLBAR_PREFS_STORAGE_KEY } from './types.ts';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, val) => { map.set(key, val); },
    dump: () => map,
  };
}

test('DEFAULT_PINNED_IMAGE_TOOL_IDS promotes hd_upscale and excludes duplicate replace', () => {
  assert.deepEqual(
    [...DEFAULT_PINNED_IMAGE_TOOL_IDS],
    ['element_edit', 'hd_upscale', 'multi_angle', 'grid_split'],
  );
  assert.ok(!DEFAULT_PINNED_IMAGE_TOOL_IDS.includes('replace'));
});

test('normalizePinnedToolIds falls back to defaults for non-array input', () => {
  assert.deepEqual(normalizePinnedToolIds(null), [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
  assert.deepEqual(normalizePinnedToolIds('bad'), [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
});

test('normalizePinnedToolIds deduplicates and filters unknown ids', () => {
  assert.deepEqual(normalizePinnedToolIds(['replace', 'replace', 'unknown_tool']), ['replace']);
  assert.deepEqual(normalizePinnedToolIds(['unknown_tool'], { allowEmpty: true }), []);
  assert.deepEqual(normalizePinnedToolIds(['unknown_tool']), [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
});

test('loadPinnedToolIds and savePinnedToolIds round-trip via storage', () => {
  const store = memoryStorage();
  const saved = savePinnedToolIds(['replace'], store);
  assert.deepEqual(saved, ['replace']);
  assert.ok(store.dump().has(IMAGE_TOOLBAR_PREFS_STORAGE_KEY));
  assert.deepEqual(loadPinnedToolIds(store), ['replace']);

  store.setItem(IMAGE_TOOLBAR_PREFS_STORAGE_KEY, '{broken json');
  assert.deepEqual(loadPinnedToolIds(store), [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
});

test('reorderPinnedToolIds, addPinnedToolId, removePinnedToolId, resetPinnedToolIds', () => {
  assert.deepEqual(reorderPinnedToolIds(['replace'], 0, 0), ['replace']);
  assert.deepEqual(reorderPinnedToolIds(['replace'], -1, 0), ['replace']);
  assert.deepEqual(addPinnedToolId([], 'replace'), ['replace']);
  assert.deepEqual(addPinnedToolId(['replace'], 'replace'), ['replace']);
  assert.deepEqual(removePinnedToolId(['replace'], 'replace'), []);
  assert.deepEqual(resetPinnedToolIds(), [...DEFAULT_PINNED_IMAGE_TOOL_IDS]);
});
