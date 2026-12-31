import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLayerSeparationPrompt,
  createInitialLayerSeparationDraft,
  listLayerSeparationModels,
  normalizeLayerBox,
  validateLayerSeparationSelection,
} from './layerSeparationContract.ts';

function makeCatalog(operations, channelGroups) {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'dynamic-layer-model',
      label: 'Dynamic Layer Model',
      visible: true,
      selectable: true,
      operations,
      ...(channelGroups ? { channelGroups } : {}),
    }],
  };
}

test('listLayerSeparationModels reflects catalog mutations dynamically with zero hardcoded ids', () => {
  const live = makeCatalog([{
    id: 'layer_decomposition',
    listed: true,
    output: { type: 'image' },
    inputs: [],
    parameters: {
      resolution: {
        defaultValue: '1K',
        options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }],
      },
    },
  }], [{
    id: 'official',
    label: 'Official',
    enabled: true,
    default: true,
    constraints: { operations: ['layer_decomposition'] },
  }]);

  const found = listLayerSeparationModels(live);
  assert.equal(found.length, 1);
  assert.equal(found[0].modelId, 'dynamic-layer-model');
  assert.equal(found[0].defaultResolution, '1K');
  assert.deepEqual(found[0].resolutionOptions.map((o) => o.value), ['1K', '2K']);
  assert.equal(found[0].routing?.channelGroupId, 'official');

  const draft = createInitialLayerSeparationDraft(found[0]);
  assert.deepEqual(validateLayerSeparationSelection(found[0], draft), { ok: true, params: { resolution: '1K' } });
  assert.deepEqual(validateLayerSeparationSelection(found[0], { resolution: '4K' }), {
    ok: false,
    field: 'resolution',
    reason: 'invalid_option',
  });

  // Mutated catalog without layer_decomposition yields empty list
  const removed = makeCatalog([{
    id: 'image_to_image',
    listed: true,
    output: { type: 'image' },
    inputs: [],
    parameters: {},
  }]);
  assert.deepEqual(listLayerSeparationModels(removed), []);

  // Mutated catalog exposing only BYOK group yields empty list
  const byokOnly = makeCatalog([{
    id: 'layer_decomposition',
    listed: true,
    output: { type: 'image' },
    inputs: [],
    parameters: {},
  }], [{ id: 'byok', label: 'BYOK', sourceType: 'byok', enabled: true }]);
  assert.deepEqual(listLayerSeparationModels(byokOnly), []);
});

test('normalizeLayerBox clamps bounds, rejects tiny boxes, and builds region prompt', () => {
  assert.equal(normalizeLayerBox({ x: 0.1, y: 0.2, width: 0.01, height: 0.01 }), null);
  assert.deepEqual(
    normalizeLayerBox({ x: -0.2, y: 0.8, width: 0.5, height: 0.4 }),
    { x: 0, y: 0.8, width: 0.3, height: 0.2 },
  );
  const prompt = buildLayerSeparationPrompt('split foreground', [
    { id: 'b1', x: 0.1, y: 0.2, width: 0.4, height: 0.5 },
  ]);
  assert.match(prompt, /split foreground/);
  assert.match(prompt, /\[1\] \(10%, 20%\) - \(50%, 70%\)/);
  assert.equal(buildLayerSeparationPrompt('', []), '');
});
