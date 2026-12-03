import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUILTIN_PROMPT_PRESETS,
  CUSTOM_PRESETS_STORAGE_KEY,
  RECENT_PRESETS_STORAGE_KEY,
  applyPromptPresetPreservingRefs,
  deleteCustomPreset,
  extractPromptRefTokens,
  readCustomPresets,
  readRecentPresetIds,
  recordRecentPreset,
  saveCustomPreset,
  stripPromptRefTokens,
} from './promptPresetStore.ts';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    raw: map,
  };
}

test('BUILTIN_PROMPT_PRESETS provides 15 original presets without middle dots', () => {
  assert.equal(BUILTIN_PROMPT_PRESETS.length, 15);
  for (const item of BUILTIN_PROMPT_PRESETS) {
    assert.ok(item.titleZh.trim().length > 0 && item.templateZh.trim().length > 0);
    assert.ok(item.titleEn.trim().length > 0 && item.templateEn.trim().length > 0);
    assert.equal(item.titleZh.includes('·'), false);
    assert.equal(item.templateZh.includes('·'), false);
  }
});

test('applyPromptPresetPreservingRefs retains @ref tokens (including spaces) in replace & append modes', () => {
  const cur = '请融合 @ref[node-a:0:Hero Bottle 1] 与 @ref[node-b:1:Marble Slab] 并重复 @ref[node-a:0:Hero Bottle 1]';
  const refs = extractPromptRefTokens(cur);
  assert.deepEqual(refs, ['@ref[node-a:0:Hero Bottle 1]', '@ref[node-b:1:Marble Slab]']);

  const replaced = applyPromptPresetPreservingRefs(cur, '纯白背景三点布光', 'replace');
  assert.equal(
    replaced,
    '@ref[node-a:0:Hero Bottle 1] @ref[node-b:1:Marble Slab] 纯白背景三点布光',
  );

  const appended = applyPromptPresetPreservingRefs('@ref[node-a:0:主图] 保留背景', '加上缓慢推镜', 'append');
  assert.equal(appended, '@ref[node-a:0:主图] 保留背景\n\n加上缓慢推镜');
});

test('custom presets CRUD and recent history cap with corrupted JSON resilience', () => {
  const storage = makeStorage();
  const saved = saveCustomPreset(
    {
      title: '双十一主图',
      template: '@ref[n1:0:白底图] 突出金属高光与阴影',
      category: 'ecommerce-hero',
    },
    storage,
  );
  assert.equal(saved.length, 1);
  assert.equal(saved[0].template, '突出金属高光与阴影', 'stripPromptRefTokens removes node-local @ref on save');
  assert.equal(stripPromptRefTokens('  @ref[a:-1:文本]   正文  '), '正文');

  const remaining = deleteCustomPreset(saved[0].id, storage);
  assert.equal(remaining.length, 0);
  assert.equal(readCustomPresets(storage).length, 0);

  for (let i = 0; i < 15; i += 1) {
    recordRecentPreset(`p-${i}`, storage);
  }
  const recent = readRecentPresetIds(storage);
  assert.equal(recent.length, 12);
  assert.equal(recent[0], 'p-14');

  const corrupted = makeStorage({
    [CUSTOM_PRESETS_STORAGE_KEY]: '{broken-json',
    [RECENT_PRESETS_STORAGE_KEY]: 'null',
  });
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    assert.deepEqual(readCustomPresets(corrupted), []);
    assert.deepEqual(readRecentPresetIds(corrupted), []);
    assert.ok(warnings.length >= 1, 'corrupted storage emits warning rather than silent catch');
  } finally {
    console.warn = origWarn;
  }
});
