import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialImageUpscaleDraft,
  listImageUpscaleModels,
  pruneImageUpscaleDraftForModel,
  validateImageUpscaleSelection,
} from './imageUpscaleContract.ts';

const TEST_CATALOG = {
  models: [
    {
      id: 'multi-op-img',
      label: 'Multi-Op Image',
      selectable: true,
      visible: true,
      executionStatus: 'live',
      parameters: {
        aspectRatio: { options: [{ value: '16:9', label: '16:9' }], defaultValue: '16:9' },
        resolution: { options: [{ value: '1K', label: '1K' }], defaultValue: '1K' },
      },
      operations: [
        {
          id: 'text_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }],
        },
        {
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 14 }],
          parameters: {
            resolution: {
              options: [
                { value: '2K', label: '2K' },
                { value: '4K', label: '4K' },
                { value: '8K', label: '8K' },
              ],
              defaultValue: '2K',
            },
            outputFormat: {
              options: [
                { value: 'png', label: 'PNG' },
                { value: 'jpeg', label: 'JPEG' },
              ],
            },
          },
        },
      ],
    },
    {
      id: 'no-op-params-img',
      label: 'No Op Params Image',
      selectable: true,
      executionStatus: 'live',
      parameters: {
        resolution: { options: [{ value: '1K', label: '1K' }], defaultValue: '1K' },
      },
      operations: [
        {
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 1 }],
        },
      ],
    },
    {
      id: 'grouped-img',
      label: 'Grouped Image Upscale',
      selectable: true,
      executionStatus: 'live',
      channelGroups: [
        { id: 'byok-user', category: 'byok', enabled: true, isAvailable: true },
        {
          id: 'line-i2i-only',
          enabled: true,
          isAvailable: true,
          constraints: { operations: ['image_to_image'] },
        },
        {
          id: 'line-official-up',
          default: true,
          enabled: true,
          isAvailable: true,
          sourceType: 'official',
          constraints: { operations: ['image_upscale'] },
        },
      ],
      operations: [
        {
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 4 }],
          parameters: {
            resolution: { options: [{ value: '2K', label: '2K' }, { value: '4K', label: '4K' }] },
          },
        },
      ],
    },
    {
      id: 'unusable-group-img',
      label: 'Unusable Group',
      selectable: true,
      executionStatus: 'live',
      channelGroups: [
        { id: 'byok-only', category: 'byok', enabled: true, isAvailable: true },
        { id: 'off-line', enabled: false, isAvailable: false },
      ],
      operations: [
        {
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 1 }],
        },
      ],
    },
  ],
};

test('listImageUpscaleModels isolates op.parameters and filters channelGroups into canonical routing', () => {
  assert.deepEqual(listImageUpscaleModels(null), []);
  const models = listImageUpscaleModels(TEST_CATALOG);
  assert.deepEqual(models.map((m) => m.modelId), ['multi-op-img', 'no-op-params-img', 'grouped-img']);

  const [multi, bare, grouped] = models;
  // Multi-op schema isolation: never leaks model-level 1K resolution or aspectRatio.
  assert.deepEqual(multi.resolutionOptions.map((o) => o.value), ['2K', '4K', '8K']);
  assert.equal(multi.defaultResolution, '2K');
  assert.equal(multi.defaultOutputFormat, undefined);
  assert.equal('aspectRatioOptions' in multi, false);

  // Bare op without parameters never falls back to model-level 1K.
  assert.deepEqual(bare.resolutionOptions, []);
  assert.deepEqual(bare.outputFormatOptions, []);
  assert.equal(bare.defaultResolution, undefined);

  // Channel-grouped model picks the official upscale-capable group with canonical routing.
  assert.deepEqual(grouped.routing, {
    strategy: 'auto',
    channelGroupId: 'line-official-up',
    allowedGroups: ['line-official-up'],
    sourceType: 'official',
  });
});

test('createInitialImageUpscaleDraft, pruneImageUpscaleDraftForModel, and validateImageUpscaleSelection', () => {
  const [multi, , grouped] = listImageUpscaleModels(TEST_CATALOG);

  assert.deepEqual(createInitialImageUpscaleDraft(multi), { resolution: '2K' });
  assert.deepEqual(createInitialImageUpscaleDraft(grouped), {});

  const pruned = pruneImageUpscaleDraftForModel({ resolution: '8K', outputFormat: 'jpeg' }, grouped);
  assert.deepEqual(pruned, {});

  const validMinimal = validateImageUpscaleSelection(grouped, {});
  assert.deepEqual(validMinimal, { ok: true, params: {} });

  const validFull = validateImageUpscaleSelection(multi, { resolution: '4K', outputFormat: 'jpeg' });
  assert.deepEqual(validFull, { ok: true, params: { resolution: '4K', outputFormat: 'jpeg' } });

  const badRes = validateImageUpscaleSelection(multi, { resolution: '1K' });
  assert.deepEqual(badRes, { ok: false, field: 'resolution', reason: 'invalid_option' });

  const badFmt = validateImageUpscaleSelection(grouped, { outputFormat: 'png' });
  assert.deepEqual(badFmt, { ok: false, field: 'outputFormat', reason: 'invalid_option' });
});
