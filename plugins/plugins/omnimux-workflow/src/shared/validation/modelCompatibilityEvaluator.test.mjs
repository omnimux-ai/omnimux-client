/**
 * Catalog-driven model input capability resolution tests (Issue #466 / #975).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveModelInputCapability } from './modelCompatibilityEvaluator.ts';
import { createCompatTestCatalog } from './compatTestCatalog.ts';

test('resolveModelInputCapability：Catalog v1.1 models[] 派生（含 alias 归一）', () => {
  const catalog = createCompatTestCatalog();
  const cap = resolveModelInputCapability('img-ref', catalog);
  assert.ok(cap);
  assert.ok(cap.modalities.includes('image'));
  assert.equal(cap.referenceImages?.max, 2);
  assert.deepEqual(cap.referenceImages?.allowedMimeTypes, ['image/png', 'image/jpeg']);

  const viaAlias = resolveModelInputCapability('alias-img-wire', catalog);
  assert.equal(viaAlias?.referenceImages?.max, 4);
});

test('resolveModelInputCapability：未知模型 / 无目录 → undefined（无 BUILTIN 兜底）', () => {
  const catalog = createCompatTestCatalog();
  assert.equal(resolveModelInputCapability('gpt-image-2', catalog), undefined);
  assert.equal(resolveModelInputCapability('nanobanana-2', catalog), undefined);
  assert.equal(resolveModelInputCapability('seedance-2.0-fast', catalog), undefined);
  assert.equal(resolveModelInputCapability('img-ref', null), undefined);
  assert.equal(resolveModelInputCapability('', catalog), undefined);
});

test('resolveModelInputCapability：无 models[] 的旧 DTO 走桶行 inputCapability', () => {
  const legacy = {
    source: 'static-stub',
    text: [],
    image: [
      {
        id: 'legacy-img',
        label: 'Legacy',
        inputCapability: {
          modalities: ['text', 'image'],
          referenceImages: { min: 0, max: 3, allowedMimeTypes: ['image/png'], supportedRoles: ['reference'] },
        },
      },
    ],
    video: [],
    audio: [],
  };
  const cap = resolveModelInputCapability('legacy-img', legacy);
  assert.equal(cap?.referenceImages?.max, 3);
  assert.equal(resolveModelInputCapability('unknown-xyz-999', legacy), undefined);
});
