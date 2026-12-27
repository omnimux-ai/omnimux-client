import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  listImageEditModels,
  resolveImageEditModel,
  snapAspectRatioToModel,
} from './catalogResolver.ts';

const SAMPLE_CATALOG = {
  source: 'omnimux',
  defaults: { image: 'model-edit-b' },
  text: [],
  image: [],
  video: [],
  audio: [],
  models: [
    {
      id: 'model-t2i-only',
      label: 'T2I Only',
      selectable: true,
      operations: [
        {
          id: 'text_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }],
        },
      ],
    },
    {
      id: 'model-disabled',
      label: 'Disabled Edit',
      selectable: false,
      operations: [
        {
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 4 }],
        },
      ],
    },
    {
      id: 'model-edit-a',
      label: 'Edit A',
      selectable: true,
      operations: [
        {
          id: 'multi_reference',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 10 }],
          parameters: {
            aspectRatio: {
              options: [
                { value: '1:1', label: '1:1' },
                { value: '16:9', label: '16:9' },
              ],
              defaultValue: '1:1',
            },
          },
        },
      ],
    },
    {
      id: 'model-edit-b',
      label: 'Edit B',
      selectable: true,
      operations: [
        {
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 1 }],
          parameters: {
            aspectRatio: {
              options: [
                { value: '1:1', label: '1:1' },
                { value: '4:3', label: '4:3' },
              ],
              defaultValue: '1:1',
            },
            resolution: {
              options: [{ value: '2K', label: '2K' }],
              defaultValue: '2K',
            },
          },
        },
      ],
    },
  ],
};

test('listImageEditModels excludes t2i-only and unselectable models', () => {
  const models = listImageEditModels(SAMPLE_CATALOG);
  assert.deepEqual(models.map((m) => m.modelId), ['model-edit-a', 'model-edit-b']);
  assert.equal(models[0].maxReferences, 10);
  assert.equal(models[0].operationId, 'multi_reference');
  assert.equal(models[1].maxReferences, 1);
  assert.equal(models[1].operationId, 'image_to_image');
});

test('resolveImageEditModel honors preferred id, then catalog default, else first live', () => {
  assert.equal(resolveImageEditModel(SAMPLE_CATALOG, 'model-edit-a')?.modelId, 'model-edit-a');
  assert.equal(resolveImageEditModel(SAMPLE_CATALOG, 'missing')?.modelId, 'model-edit-b');
  assert.equal(resolveImageEditModel({ ...SAMPLE_CATALOG, defaults: {} })?.modelId, 'model-edit-a');
  assert.equal(resolveImageEditModel(null), null);
});

test('snapAspectRatioToModel snaps to exact or closest declared ratio', () => {
  const options = [{ value: '1:1' }, { value: '4:3' }, { value: '16:9' }];
  assert.equal(snapAspectRatioToModel('16:9', options), '16:9');
  assert.equal(snapAspectRatioToModel('21:9', options), '16:9');
  assert.equal(snapAspectRatioToModel('3:2', options), '4:3');
  assert.equal(snapAspectRatioToModel('16:9', []), undefined);
});
