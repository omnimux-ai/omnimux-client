import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listCloudVideoModelsForOperation,
  resolveCloudVideoToolModel,
} from './cloudVideoToolCatalog.ts';

function makeEffectiveCatalog() {
  return {
    source: 'omnimux',
    defaults: { video: 'managed-video-b' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'managed-video-a',
        label: 'Managed A',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'group-edit-only',
            label: 'Edit Line',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_edit',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'video', type: 'video', role: 'reference_video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'refs', type: 'image', role: 'reference_image', source: 'upstream_edge', min: 0, max: 3 },
                ],
                parameters: {
                  duration: { options: [{ value: 5, label: '5s' }, { value: 10, label: '10s' }] },
                  aspectRatio: { defaultValue: '16:9', options: [{ value: '16:9', label: '16:9' }] },
                },
              },
            ],
          },
          {
            id: 'byok-custom',
            label: 'BYOK',
            enabled: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_extend',
                listed: true,
                output: { type: 'video' },
                inputs: [{ slot: 'video', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }],
                parameters: {},
              },
            ],
          },
        ],
      },
      {
        id: 'managed-video-b',
        label: 'Managed B',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'group-b-multi',
            label: 'Multi Ref Line',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'video', type: 'video', role: 'reference_video', source: 'upstream_edge', min: 0, max: 1 },
                  { slot: 'images', type: 'image', role: 'reference_image', source: 'upstream_edge', min: 0, max: 5 },
                ],
                parameters: {
                  resolution: { options: [{ value: '720p', label: '720p' }] },
                },
              },
            ],
          },
        ],
      },
      {
        id: 'hidden-video',
        label: 'Hidden',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: false,
        channelGroups: [
          {
            id: 'group-hidden',
            label: 'Hidden Line',
            enabled: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_extend',
                listed: true,
                output: { type: 'video' },
                inputs: [],
                parameters: {},
              },
            ],
          },
        ],
      },
    ],
  };
}

test('resolveCloudVideoToolModel resolves effectiveOperations with gateway routing and priority order', () => {
  const catalog = makeEffectiveCatalog();
  const edit = resolveCloudVideoToolModel(catalog, ['video_edit', 'video_multi_ref']);
  assert.ok(edit);
  assert.equal(edit.modelId, 'managed-video-a');
  assert.equal(edit.operationId, 'video_edit');
  assert.deepEqual(edit.routing, { mode: 'gateway', groupId: 'group-edit-only' });
  assert.equal(edit.maxImageRefs, 3);
  assert.equal(edit.maxVideoRefs, 1);
  assert.equal(edit.defaultParams.duration, 5);
  assert.equal(edit.defaultParams.aspectRatio, '16:9');

  const multiRef = resolveCloudVideoToolModel(catalog, ['video_multi_ref']);
  assert.ok(multiRef);
  assert.equal(multiRef.modelId, 'managed-video-b');
  assert.equal(multiRef.maxImageRefs, 5);
  assert.deepEqual(multiRef.routing, { mode: 'gateway', groupId: 'group-b-multi' });

  // Hidden (selectable: false) models and unsupported operations must return null.
  assert.equal(resolveCloudVideoToolModel(catalog, ['video_extend']), null);
  assert.equal(resolveCloudVideoToolModel(catalog, ['first_frame']), null);
  assert.equal(resolveCloudVideoToolModel(null, ['video_edit']), null);
});

test('listCloudVideoModelsForOperation enforces legacy constraints.operations and line input caps', () => {
  const legacyCatalog = {
    source: 'omnimux',
    defaults: { video: 'legacy-constrained' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'legacy-constrained',
        label: 'Legacy Constrained',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'video_edit',
            listed: true,
            output: { type: 'video' },
            inputs: [
              { slot: 'video', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
              { slot: 'images', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 6 },
            ],
            parameters: {},
          },
          {
            id: 'video_extend',
            listed: true,
            output: { type: 'video' },
            inputs: [{ slot: 'video', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }],
            parameters: {},
          },
        ],
        channelGroups: [
          {
            id: 'narrow-line',
            label: 'Narrow Line',
            enabled: true,
            default: true,
            constraints: {
              operations: ['video_edit'],
              inputs: { image: { max: 2 } },
            },
          },
        ],
      },
      {
        id: 'legacy-open',
        label: 'Legacy Open',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'first_frame',
            listed: true,
            output: { type: 'video' },
            inputs: [{ slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 }],
            parameters: {},
          },
        ],
      },
    ],
  };

  const editList = listCloudVideoModelsForOperation(legacyCatalog, 'video_edit');
  assert.equal(editList.length, 1);
  assert.equal(editList[0]?.modelId, 'legacy-constrained');
  assert.equal(editList[0]?.maxImageRefs, 2);
  assert.deepEqual(editList[0]?.routing, { mode: 'gateway', groupId: 'narrow-line' });

  // video_extend is filtered out because narrow-line only permits video_edit.
  assert.equal(listCloudVideoModelsForOperation(legacyCatalog, 'video_extend').length, 0);

  const firstFrame = resolveCloudVideoToolModel(legacyCatalog, ['first_frame']);
  assert.ok(firstFrame);
  assert.equal(firstFrame.modelId, 'legacy-open');
  assert.equal(firstFrame.routing, undefined);
});

test('resolveCloudVideoToolModel picks widest image ref variant when a group declares duplicate opId variants', () => {
  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'multi-variant-model',
        label: 'Multi Variant',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-multi-variant',
            label: 'Line MV',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'video', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'images', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 2 },
                ],
                parameters: {},
              },
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'video', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'images', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 6 },
                ],
                parameters: {},
              },
            ],
          },
        ],
      },
    ],
  };

  const resolved = resolveCloudVideoToolModel(catalog, ['video_multi_ref']);
  assert.ok(resolved);
  assert.equal(resolved.maxImageRefs, 6);
  assert.deepEqual(resolved.routing, { mode: 'gateway', groupId: 'line-multi-variant' });
});

test('resolveCloudVideoToolModel filters unavailable/video-incapable lines and honors preferredModelId across ops', () => {
  const catalog = {
    source: 'omnimux',
    defaults: { video: 'model-multi-only' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'model-edit-unavail',
        label: 'Edit Unavail',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-down',
            label: 'Down',
            enabled: true,
            isAvailable: false,
            effectiveVersion: 'v2',
            effectiveOperations: [
              { id: 'video_edit', listed: true, output: { type: 'video' }, inputs: [{ slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }], parameters: {} },
            ],
          },
          {
            id: 'line-no-video',
            label: 'Image Only',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              { id: 'video_edit', listed: true, output: { type: 'video' }, inputs: [{ slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 8 }], parameters: {} },
            ],
          },
        ],
      },
      {
        id: 'model-edit-ok',
        label: 'Edit OK',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-up',
            label: 'Up',
            enabled: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              { id: 'video_edit', listed: true, output: { type: 'video' }, inputs: [{ slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 9 }], parameters: {} },
              { id: 'video_edit', listed: true, output: { type: 'video' }, inputs: [{ slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }, { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 2 }], parameters: {} },
            ],
          },
        ],
      },
      {
        id: 'model-multi-only',
        label: 'Multi Only',
        visible: true,
        selectable: true,
        operations: [
          { id: 'video_multi_ref', listed: true, output: { type: 'video' }, inputs: [{ slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }], parameters: {} },
        ],
        channelGroups: [
          { id: 'legacy-no-vid', label: 'NoVid Default', enabled: true, default: true, constraints: { inputs: { video: { max: 0 } } } },
          { id: 'legacy-vid-ok', label: 'Vid OK', enabled: true, constraints: { inputs: { video: { max: 1 } } } },
        ],
      },
      {
        id: 'model-invisible',
        label: 'Invisible',
        visible: false,
        selectable: true,
        operations: [
          { id: 'video_extend', listed: true, output: { type: 'video' }, inputs: [{ slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }], parameters: {} },
        ],
      },
    ],
  };

  // model-edit-unavail is rejected (isAvailable:false + videoMax:0);
  // Automatic resolution prioritizes video_edit (model-edit-ok) over defaults.video on lower-priority video_multi_ref.
  const autoEdit = resolveCloudVideoToolModel(catalog, ['video_edit', 'video_multi_ref']);
  assert.ok(autoEdit);
  assert.equal(autoEdit.modelId, 'model-edit-ok');
  assert.equal(autoEdit.operationId, 'video_edit');
  assert.equal(autoEdit.maxVideoRefs, 1);
  assert.equal(autoEdit.maxImageRefs, 2);

  // Explicit preferredModelId overrides to model-multi-only on video_multi_ref (skipping default video.max===0 line).
  const preferredMulti = resolveCloudVideoToolModel(catalog, ['video_edit', 'video_multi_ref'], 'model-multi-only');
  assert.ok(preferredMulti);
  assert.equal(preferredMulti.modelId, 'model-multi-only');
  assert.equal(preferredMulti.operationId, 'video_multi_ref');
  assert.deepEqual(preferredMulti.routing, { mode: 'gateway', groupId: 'legacy-vid-ok' });

  // When only video_multi_ref is requested, defaults.video ('model-multi-only') wins.
  const defaultMulti = resolveCloudVideoToolModel(catalog, ['video_multi_ref']);
  assert.ok(defaultMulti);
  assert.equal(defaultMulti.modelId, 'model-multi-only');
  assert.deepEqual(defaultMulti.routing, { mode: 'gateway', groupId: 'legacy-vid-ok' });

  assert.equal(resolveCloudVideoToolModel(catalog, ['video_extend']), null);
});

test('listCloudVideoModelsForOperation resolves digital_human requiring image+audio slots and preserves operationInputs', () => {
  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'lip-sync-ok',
        label: 'Lip Sync OK',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'digital_human',
            listed: true,
            output: { type: 'video' },
            inputs: [
              { slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
              { slot: 'reference_audio', type: 'audio', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
            ],
            parameters: { duration: { type: 'integer', range: { min: 1, max: 15, step: 1 }, defaultValue: 5 } },
          },
        ],
        channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
      },
      {
        id: 'lip-sync-no-audio',
        label: 'Missing Audio Slot',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'digital_human',
            listed: true,
            output: { type: 'video' },
            inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 }],
            parameters: {},
          },
        ],
      },
    ],
  };

  const resolved = listCloudVideoModelsForOperation(catalog, 'digital_human');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.modelId, 'lip-sync-ok');
  assert.equal(resolved[0]?.operationInputs?.length, 2);
  assert.deepEqual(resolved[0]?.routing, { mode: 'gateway', groupId: 'default' });
});
