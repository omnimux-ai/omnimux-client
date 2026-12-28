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
  assert.deepEqual(models[0].outputFormatOptions.map((o) => o.value), ['png']);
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

test('listImageCutoutModels excludes models without alpha-capable output format and strips jpeg/jpg options', () => {
  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'model-no-format-no-mimes',
        label: 'No Format No Mimes',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', sizes: ['1K'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
          },
        }],
      },
      {
        id: 'model-mixed-mimes-no-format',
        label: 'Mixed Mimes No Format',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', allowedMimes: ['image/jpeg', 'image/png', 'image/bmp'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
          },
        }],
      },
      {
        id: 'model-jpeg-only',
        label: 'JPEG Only',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', allowedMimes: ['image/jpeg'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
            outputFormat: { options: [{ value: 'jpeg' }, { value: 'jpg' }], defaultValue: 'jpeg' },
          },
        }],
      },
      {
        id: 'model-png-and-jpeg',
        label: 'PNG And JPEG',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', allowedMimes: ['image/png', 'image/jpeg'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'auto' }, { value: 'opaque' }, { value: 'transparent' }], defaultValue: 'auto' },
            outputFormat: { options: [{ value: 'jpeg', label: 'jpeg' }, { value: 'png', label: 'png' }, { value: 'jpg', label: 'jpg' }], defaultValue: 'jpeg' },
          },
        }],
      },
      {
        id: 'model-implicit-png-mime',
        label: 'Implicit PNG Mime',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', allowedMimes: ['image/png'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
          },
        }],
      },
    ],
  };

  const models = listImageCutoutModels(catalog);
  assert.deepEqual(models.map((m) => m.modelId), ['model-png-and-jpeg', 'model-implicit-png-mime']);
  assert.deepEqual(models[0].outputFormatOptions.map((o) => o.value), ['png']);
  assert.equal(models[0].defaultOutputFormat, 'png');
  assert.deepEqual(models[1].outputFormatOptions, []);
  assert.equal(models[1].defaultOutputFormat, undefined);
  assert.deepEqual(validateImageCutoutSelection(models[0], { outputFormat: 'jpeg' }), {
    ok: false,
    field: 'outputFormat',
    reason: 'invalid_option',
  });
});

test('listImageCutoutModels skips channel groups restricting outputFormat to non-alpha or unsupported', () => {
  const restrictValues = (values) => Object.fromEntries([['only', values]]);
  const catalog = makeCatalog();
  catalog.models[0].channelGroups = [
    {
      id: 'group-jpeg-only',
      label: 'JPEG Only Group',
      enabled: true,
      default: true,
      constraints: { parameters: { outputFormat: { fixed: 'jpeg' } } },
    },
    {
      id: 'group-fmt-unsupported',
      label: 'No Format Group',
      enabled: true,
      constraints: { parameters: { outputFormat: { supported: false } } },
    },
    {
      id: 'group-only-jpg',
      label: 'Only JPG Group',
      enabled: true,
      constraints: { parameters: { outputFormat: restrictValues(['jpg']) } },
    },
    {
      id: 'group-png-ok',
      label: 'PNG OK Group',
      enabled: true,
      constraints: { parameters: { outputFormat: restrictValues(['png', 'jpeg']) } },
    },
  ];

  const [model] = listImageCutoutModels(catalog);
  assert.equal(model.routing.channelGroupId, 'group-png-ok');
  assert.deepEqual(model.outputFormatOptions.map((o) => o.value), ['png']);
  assert.equal(model.defaultOutputFormat, 'png');

  catalog.models[0].channelGroups = [
    {
      id: 'group-fmt-unsupported',
      label: 'No Format Group',
      enabled: true,
      default: true,
      constraints: { parameters: { outputFormat: { supported: false } } },
    },
  ];
  catalog.models[0].operations[0].output = { type: 'image', allowedMimes: ['image/png'] };
  delete catalog.models[0].operations[0].parameters.outputFormat;
  assert.deepEqual(listImageCutoutModels(catalog), []);
});

test('listImageCutoutModels rejects disjoint or mismatched outputFormat constraints, merges model-level params, prefers PNG group/op, and handles MIME/resolution edge cases', () => {
  const restrictValues = (values) => Object.fromEntries([['only', values]]);

  // 1. Disjoint / case-mismatched / non-string group constraints must not fall back to base options
  const disjointCatalog = makeCatalog();
  disjointCatalog.models[0].channelGroups = [
    { id: 'group-disjoint-webp', label: 'WebP Disjoint', enabled: true, default: true, constraints: { parameters: { outputFormat: restrictValues(['webp']) } } },
    { id: 'group-case-mismatch', label: 'Case Mismatch', enabled: true, constraints: { parameters: { outputFormat: restrictValues(['PNG']) } } },
    { id: 'group-fixed-case-mismatch', label: 'Fixed Case Mismatch', enabled: true, constraints: { parameters: { outputFormat: { fixed: 'PNG' } } } },
    { id: 'group-fixed-nonalpha-upper', label: 'Fixed NonAlpha Upper', enabled: true, constraints: { parameters: { outputFormat: { fixed: 'JPEG' } } } },
    { id: 'group-fixed-nonstring', label: 'Fixed Non-String', enabled: true, constraints: { parameters: { outputFormat: { fixed: 42 } } } },
    { id: 'group-empty-arr', label: 'Empty Arr', enabled: true, constraints: { parameters: { outputFormat: restrictValues([]) } } },
    { id: 'group-nonstring-arr', label: 'Non-String Arr', enabled: true, constraints: { parameters: { outputFormat: restrictValues([123]) } } },
  ];
  assert.deepEqual(listImageCutoutModels(disjointCatalog), []);

  // Base fixed: 'png' without options must not bypass conflicting group { only: ['webp'] }
  const fixedConflictCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'base-fixed-png-conflict',
      label: 'Base Fixed PNG Conflict',
      visible: true,
      selectable: true,
      executionStatus: 'ready',
      operations: [{
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          background: { options: [{ value: 'transparent' }] },
          outputFormat: { fixed: 'png' },
        },
      }],
      channelGroups: [
        { id: 'group-webp-conflict', label: 'WebP Conflict', enabled: true, default: true, constraints: { parameters: { outputFormat: restrictValues(['webp']) } } },
      ],
    }],
  };
  assert.deepEqual(listImageCutoutModels(fixedConflictCatalog), []);

  // 2. Parameter-level fixed case-mismatch / absent-from-options / supported:false rejected; valid fixed accepted
  const fixedCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'fixed-case-bad',
        label: 'Fixed Case Bad',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'png', label: 'PNG' }], fixed: 'PNG' },
          },
        }],
      },
      {
        id: 'fixed-absent-bad',
        label: 'Fixed Absent Bad',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'jpeg' }], fixed: 'png' },
          },
        }],
      },
      {
        id: 'param-supported-false',
        label: 'Supported False',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image', allowedMimes: ['image/png'] },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { supported: false },
          },
        }],
      },
      {
        id: 'fixed-non-alpha-bad',
        label: 'Fixed Non-Alpha Bad',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'png' }, { value: 'jpeg' }], fixed: 'jpeg' },
          },
        }],
      },
      {
        id: 'fixed-matching-option-ok',
        label: 'Fixed Matching Option OK',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'png', label: 'PNG Lossless' }, { value: 'jpeg' }], fixed: 'png' },
          },
        }],
      },
      {
        id: 'fixed-no-options-ok',
        label: 'Fixed No Options OK',
        visible: true,
        selectable: true,
        executionStatus: 'ready',
        operations: [{
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { fixed: 'png' },
          },
        }],
      },
    ],
  };
  const fixedResult = listImageCutoutModels(fixedCatalog);
  assert.deepEqual(fixedResult.map((m) => m.modelId), ['fixed-matching-option-ok', 'fixed-no-options-ok']);
  assert.deepEqual(fixedResult[0].outputFormatOptions, [{ value: 'png', label: 'PNG Lossless' }]);

  // 3. Model-level resolution/outputFormat merged when op.parameters only defines background
  const mergedCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'model-level-fmt',
      label: 'Model Level Format',
      visible: true,
      selectable: true,
      executionStatus: 'ready',
      parameters: {
        resolution: { options: [{ value: '1.5K' }, { value: '2K' }], defaultValue: '2K' },
        outputFormat: { options: [{ value: 'webp' }, { value: 'png' }, { value: 'jpeg' }], defaultValue: 'webp' },
      },
      operations: [{
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [],
        parameters: {
          background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
        },
      }],
    }],
  };
  const [merged] = listImageCutoutModels(mergedCatalog);
  assert.equal(merged.modelId, 'model-level-fmt');
  assert.deepEqual(merged.resolutionOptions.map((o) => o.value), ['1.5K', '2K']);
  assert.equal(merged.defaultResolution, '2K');
  assert.deepEqual(merged.outputFormatOptions.map((o) => o.value), ['webp', 'png']);
  assert.equal(merged.defaultOutputFormat, 'png');

  // 4. Non-default PNG group preferred over default WebP group; PNG multi_reference preferred over WebP image_to_image
  const preferPngCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [{
      id: 'prefer-png',
      label: 'Prefer PNG',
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
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'webp' }], defaultValue: 'webp' },
          },
        },
        {
          id: 'multi_reference',
          listed: true,
          output: { type: 'image' },
          inputs: [],
          parameters: {
            background: { options: [{ value: 'transparent' }] },
            outputFormat: { options: [{ value: 'png' }, { value: 'webp' }], defaultValue: 'webp' },
          },
        },
      ],
      channelGroups: [
        { id: 'grp-default-webp', label: 'Default WebP', enabled: true, default: true, constraints: { parameters: { outputFormat: { fixed: 'webp' } } } },
        { id: 'grp-png', label: 'Official PNG', enabled: true, constraints: { parameters: { outputFormat: restrictValues(['png']) } } },
      ],
    }],
  };
  const [pref] = listImageCutoutModels(preferPngCatalog);
  assert.equal(pref.operationId, 'multi_reference');
  assert.equal(pref.routing.channelGroupId, 'grp-png');
  assert.equal(pref.defaultOutputFormat, 'png');

  // 5. allowedMimes edge cases (charset, whitespace, uppercase, empty, non-string) & unicode × resolution
  const edgeCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'mime-empty',
        label: 'Empty',
        visible: true,
        selectable: true,
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image', allowedMimes: [] }, inputs: [], parameters: { background: { options: [{ value: 'transparent' }] } } }],
      },
      {
        id: 'mime-nonstring',
        label: 'NonString',
        visible: true,
        selectable: true,
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image', allowedMimes: [123] }, inputs: [], parameters: { background: { options: [{ value: 'transparent' }] } } }],
      },
      {
        id: 'mime-webp-only',
        label: 'WebP MIME',
        visible: true,
        selectable: true,
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image', allowedMimes: ['image/webp'] }, inputs: [], parameters: { background: { options: [{ value: 'transparent' }] } } }],
      },
      {
        id: 'mime-png-charset-1k',
        label: 'PNG Charset 1K',
        visible: true,
        selectable: true,
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image', allowedMimes: [' IMAGE/PNG; charset=binary ', 'image/webp'] }, inputs: [], parameters: { background: { options: [{ value: 'transparent' }] }, resolution: { options: [{ value: '1K' }] } } }],
      },
      {
        id: 'mime-png-unicode-2k',
        label: 'PNG Unicode 2K',
        visible: true,
        selectable: true,
        operations: [{ id: 'image_to_image', listed: true, output: { type: 'image', allowedMimes: ['image/png'] }, inputs: [], parameters: { background: { options: [{ value: 'transparent' }] }, resolution: { options: [{ value: '2048×1536' }, { value: '1080p' }] } } }],
      },
    ],
  };
  assert.deepEqual(listImageCutoutModels(edgeCatalog).map((m) => m.modelId), [
    'mime-png-unicode-2k',
    'mime-png-charset-1k',
    'mime-webp-only',
  ]);

  // 6. Resolution tier ranking: empty (0) < 1080p < 1.5K < 2K < 4K, and 1024x1024 ties 1K preserving catalog order
  const mkRes = (id, res) => ({
    id,
    label: id,
    visible: true,
    selectable: true,
    operations: [{
      id: 'image_to_image',
      listed: true,
      output: { type: 'image' },
      inputs: [],
      parameters: {
        background: { options: [{ value: 'transparent' }] },
        outputFormat: { options: [{ value: 'png' }] },
        resolution: { options: res.map((value) => ({ value, label: value })) },
      },
    }],
  });
  const resCatalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      mkRes('res-empty', []),
      mkRes('res-1024x1024', ['1024x1024']),
      mkRes('res-1k', ['1K']),
      mkRes('res-1080p', ['1080p']),
      mkRes('res-1.5k', ['1.5K']),
      mkRes('res-2k', ['2K']),
      mkRes('res-4k', ['4K']),
    ],
  };
  assert.deepEqual(listImageCutoutModels(resCatalog).map((m) => m.modelId), [
    'res-4k',
    'res-2k',
    'res-1.5k',
    'res-1080p',
    'res-1024x1024',
    'res-1k',
    'res-empty',
  ]);
});

test('listImageCutoutModels ranks lossless PNG, image_to_image, explicit format, max resolution, then catalog order', () => {
  const mk = (id, { opId = 'image_to_image', formats, mimes, res, defaultFmt } = {}) => ({
    id,
    label: id,
    visible: true,
    selectable: true,
    executionStatus: 'ready',
    operations: [{
      id: opId,
      listed: true,
      output: { type: 'image', ...(mimes ? { allowedMimes: mimes } : {}) },
      inputs: [],
      parameters: {
        background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
        ...(formats ? { outputFormat: { options: formats.map((v) => ({ value: v, label: v })), ...(defaultFmt ? { defaultValue: defaultFmt } : {}) } } : {}),
        ...(res ? { resolution: { options: res.map((v) => ({ value: v, label: v })), defaultValue: res[0] } } : {}),
      },
    }],
  });

  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      mk('webp-only', { formats: ['webp', 'jpeg'], res: ['8K'], defaultFmt: 'webp' }),
      mk('png-multiref-explicit', { opId: 'multi_reference', formats: ['png'], res: ['8K'] }),
      mk('png-i2i-implicit', { mimes: ['image/png'], res: ['8K'] }),
      mk('png-i2i-explicit-1k', { formats: ['png', 'jpeg'], res: ['1K'], defaultFmt: 'jpeg' }),
      mk('png-i2i-explicit-8k-a', { formats: ['png', 'jpeg'], res: ['1K', '4K', '8K'], defaultFmt: 'png' }),
      mk('png-i2i-explicit-8k-b', { formats: ['png'], res: ['8K'] }),
    ],
  };

  assert.deepEqual(listImageCutoutModels(catalog).map((m) => m.modelId), [
    'png-i2i-explicit-8k-a',
    'png-i2i-explicit-8k-b',
    'png-i2i-explicit-1k',
    'png-i2i-implicit',
    'png-multiref-explicit',
    'webp-only',
  ]);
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
  assert.deepEqual(validateImageCutoutSelection(model, { resolution: '2K', outputFormat: 'jpeg' }), {
    ok: false,
    field: 'outputFormat',
    reason: 'invalid_option',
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
