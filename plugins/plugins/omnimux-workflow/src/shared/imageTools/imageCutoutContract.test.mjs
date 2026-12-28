import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildImageCutoutPrompt,
  createInitialImageCutoutDraft,
  listImageCutoutModels,
  pruneImageCutoutDraftForModel,
  validateImageCutoutSelection,
} from './imageCutoutContract.ts';

function makeCatalog() {
  return {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'model-cutout-ok',
        label: 'Cutout Model A',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              background: {
                options: [
                  { value: 'opaque', label: 'opaque' },
                  { value: 'transparent', label: 'transparent' },
                ],
                defaultValue: 'opaque',
              },
              resolution: {
                options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }],
                defaultValue: '1K',
              },
              outputFormat: {
                options: [{ value: 'jpeg', label: 'jpeg' }, { value: 'png', label: 'png' }],
                defaultValue: 'jpeg',
              },
            },
          },
        ],
        channelGroups: [
          {
            id: 'default-opaque-only',
            label: 'Default',
            enabled: true,
            default: true,
            constraints: { parameters: { background: { fixed: 'opaque' } } },
          },
          {
            id: 'official-transparent',
            label: 'Official',
            enabled: true,
          },
        ],
      },
      {
        id: 'model-fixed-opaque',
        label: 'Fixed Opaque',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              background: {
                options: [{ value: 'opaque', label: 'opaque' }],
                defaultValue: 'opaque',
                fixed: 'opaque',
              },
            },
          },
        ],
      },
      {
        id: 'model-t2i-only-bg',
        label: 'T2I Only Background',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'text_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              background: {
                options: [{ value: 'opaque' }, { value: 'transparent' }],
              },
            },
          },
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              resolution: { options: [{ value: '1K', label: '1K' }] },
            },
          },
        ],
      },
      {
        id: 'model-byok-only',
        label: 'BYOK Only',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'multi_reference',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              background: {
                options: [{ value: 'opaque' }, { value: 'transparent' }],
              },
            },
          },
        ],
        channelGroups: [
          { id: 'byok-custom', label: 'BYOK', enabled: true, default: true },
        ],
      },
      {
        id: 'model-group-blocked',
        label: 'Group Blocked',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [],
            parameters: {
              background: {
                options: [{ value: 'opaque' }, { value: 'transparent' }],
              },
            },
          },
        ],
        channelGroups: [
          {
            id: 'std',
            label: 'Standard',
            enabled: true,
            default: true,
            constraints: { parameters: { background: { supported: false } } },
          },
        ],
      },
    ],
  };
}

test('listImageCutoutModels selects only eligible official transparent-background editing models', () => {
  const models = listImageCutoutModels(makeCatalog());
  assert.equal(models.length, 1);
  assert.equal(models[0].modelId, 'model-cutout-ok');
  assert.equal(models[0].operationId, 'image_to_image');
  assert.deepEqual(models[0].routing, {
    strategy: 'auto',
    channelGroupId: 'official-transparent',
    allowedGroups: ['official-transparent'],
    sourceType: 'official',
  });
  assert.equal(models[0].defaultResolution, '1K');
  assert.equal(models[0].defaultOutputFormat, 'png');
});

test('listImageCutoutModels narrows resolution and outputFormat by selected official group constraints', () => {
  const catalog = makeCatalog();
  catalog.models[0].channelGroups[1].constraints = {
    parameters: {
      resolution: { fixed: '1K' },
      outputFormat: { only: ['png'] },
    },
  };
  const [model] = listImageCutoutModels(catalog);
  assert.deepEqual(model.resolutionOptions.map((o) => o.value), ['1K']);
  assert.equal(model.defaultResolution, '1K');
  assert.deepEqual(model.outputFormatOptions.map((o) => o.value), ['png']);
  assert.equal(model.defaultOutputFormat, 'png');
});

test('listImageCutoutModels excludes models where background.supported is false', () => {
  const catalog = makeCatalog();
  catalog.models[0].operations[0].parameters.background.supported = false;
  assert.deepEqual(listImageCutoutModels(catalog), []);
});

test('draft initialization, pruning, validation, and prompt sanitization', () => {
  const [model] = listImageCutoutModels(makeCatalog());
  const draft = createInitialImageCutoutDraft(model);
  assert.deepEqual(draft, { resolution: '1K', outputFormat: 'png' });

  const pruned = pruneImageCutoutDraftForModel({ resolution: '8K', outputFormat: 'png' }, model);
  assert.deepEqual(pruned, { outputFormat: 'png' });

  assert.deepEqual(validateImageCutoutSelection(model, { resolution: '2K', outputFormat: 'png' }), {
    ok: true,
    params: { resolution: '2K', outputFormat: 'png' },
  });
  assert.deepEqual(validateImageCutoutSelection(model, { resolution: '8K' }), {
    ok: false,
    field: 'resolution',
    reason: 'invalid_option',
  });
  assert.deepEqual(validateImageCutoutSelection(null, {}), {
    ok: false,
    reason: 'no_model',
  });

  const cleanPrompt = buildImageCutoutPrompt('  白色\n陶瓷杯\t');
  assert.match(cleanPrompt, /^主体重点：白色 陶瓷杯。/);
  assert.doesNotMatch(cleanPrompt, /[\n\t]/);
  assert.ok(buildImageCutoutPrompt('a'.repeat(200)).includes('a'.repeat(120)));
  assert.ok(!buildImageCutoutPrompt('a'.repeat(200)).includes('a'.repeat(121)));
});
