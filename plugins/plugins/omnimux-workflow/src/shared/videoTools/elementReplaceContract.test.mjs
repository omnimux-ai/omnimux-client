import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELEMENT_REPLACE_QUICK_TEMPLATES,
  buildElementReplacePrompt,
  listCanvasReferenceImageCandidates,
  resolveElementReplaceModel,
  selectAttachableReferenceImageIds,
} from './elementReplaceContract.ts';

function makeCatalog() {
  return {
    source: 'omnimux',
    defaults: { video: 'multi-model' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'edit-no-img',
        label: 'Edit No Img',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-v-only',
            label: 'Video Only',
            enabled: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_edit',
                listed: true,
                output: { type: 'video' },
                inputs: [{ slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 }],
                parameters: {},
              },
            ],
          },
        ],
      },
      {
        id: 'multi-model',
        label: 'Multi Model',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-multi',
            label: 'Multi Line',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 3 },
                ],
                parameters: {},
              },
            ],
          },
        ],
      },
    ],
  };
}

test('resolveElementReplaceModel rejects maxImageRefs === 0 and honors mode fallback', () => {
  const catalog = makeCatalog();
  const replace = resolveElementReplaceModel(catalog, 'element_replace');
  assert.ok(replace);
  assert.equal(replace.modelId, 'multi-model');
  assert.equal(replace.operationId, 'video_multi_ref');
  assert.equal(replace.maxImageRefs, 3);

  const transfer = resolveElementReplaceModel(catalog, 'motion_transfer');
  assert.ok(transfer);
  assert.equal(transfer.modelId, 'multi-model');
  assert.equal(resolveElementReplaceModel(null, 'element_replace'), null);
});

test('resolveElementReplaceModel honors video_edit preference, motion_transfer strictness, preferredModelId, defaults, line caps, and null maxImageRefs', () => {
  const catalog = {
    source: 'omnimux',
    defaults: { video: 'multi-default' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'edit-with-img',
        label: 'Edit With Img',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-edit',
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
                  { slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: null },
                ],
                parameters: {},
              },
            ],
          },
        ],
      },
      {
        id: 'edit-line-zero',
        label: 'Edit Line Zero',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'video_edit',
            listed: true,
            output: { type: 'video' },
            inputs: [
              { slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
              { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 3 },
            ],
            parameters: {},
          },
        ],
        channelGroups: [
          {
            id: 'line-zero',
            label: 'Zero Img',
            enabled: true,
            constraints: { inputs: { image: { max: 0 } } },
          },
        ],
      },
      {
        id: 'multi-a',
        label: 'Multi A',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-ma',
            label: 'MA',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 2 },
                ],
                parameters: {},
              },
            ],
          },
        ],
      },
      {
        id: 'multi-default',
        label: 'Multi Default',
        effectiveVideoVersion: 'v2',
        visible: true,
        selectable: true,
        channelGroups: [
          {
            id: 'line-md',
            label: 'MD',
            enabled: true,
            default: true,
            effectiveVersion: 'v2',
            effectiveOperations: [
              {
                id: 'video_multi_ref',
                listed: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'v', type: 'video', role: 'video', source: 'upstream_edge', min: 1, max: 1 },
                  { slot: 'i', type: 'image', role: 'ref', source: 'upstream_edge', min: 0, max: 4 },
                ],
                parameters: {},
              },
            ],
          },
        ],
      },
    ],
  };

  const replace = resolveElementReplaceModel(catalog, 'element_replace');
  assert.equal(replace?.modelId, 'edit-with-img');
  assert.equal(replace?.maxImageRefs, null);

  const preferred = resolveElementReplaceModel(catalog, 'element_replace', 'multi-a');
  assert.equal(preferred?.modelId, 'multi-a');

  const motion = resolveElementReplaceModel(catalog, 'motion_transfer');
  assert.equal(motion?.modelId, 'multi-default');

  const editOnly = {
    ...catalog,
    models: catalog.models.filter((m) => m.id === 'edit-with-img' || m.id === 'edit-line-zero'),
  };
  assert.equal(resolveElementReplaceModel(editOnly, 'motion_transfer'), null);

  const zeroOnly = {
    ...catalog,
    models: [catalog.models[1]],
  };
  assert.equal(resolveElementReplaceModel(zeroOnly, 'element_replace'), null);
});

test('listCanvasReferenceImageCandidates and selectAttachableReferenceImageIds filter offline, missing, duplicate, and uncapped nodes', () => {
  const nodes = [
    { id: 'vid_1', type: 'material', data: { materialType: 'video', previewUrl: '/v.mp4' } },
    { id: 'img_1', type: 'material', data: { materialType: 'image', previewUrl: '/a.png', label: '人物A' } },
    { id: 'img_1', type: 'material', data: { materialType: 'image', previewUrl: '/dup.png', label: '重复' } },
    { id: 'img_empty', type: 'material', data: { materialType: 'image', previewUrl: '' } },
    { id: 'img_offline', type: 'material', data: { materialType: 'image', previewUrl: '/o.png', isOffline: true } },
    { id: 'img_missing', type: 'material', data: { materialType: 'image', previewUrl: '/m.png', isMissing: true } },
    { id: 'img_file_missing', type: 'material', data: { materialType: 'image', previewUrl: '/fm.png', fileMissing: true } },
    { id: 'tbl_1', type: 'table', data: { materialType: 'image', previewUrl: '/b.png' } },
    { id: 'img_2', type: 'material', data: { materialType: 'image', mediaUrl: '/c.png' } },
  ];
  const items = listCanvasReferenceImageCandidates(nodes, 'vid_1');
  assert.deepEqual(items.map((x) => x.id), ['img_1', 'img_2']);
  assert.equal(items[0].label, '人物A');
  assert.equal(items[1].label, 'img_2');

  assert.deepEqual(
    selectAttachableReferenceImageIds(nodes, 'vid_1', ['img_offline', 'img_1', 'img_1', 'img_2'], 1),
    ['img_1'],
  );
  assert.deepEqual(
    selectAttachableReferenceImageIds(nodes, 'vid_1', ['img_1', 'img_2'], 0),
    [],
  );
  assert.deepEqual(
    selectAttachableReferenceImageIds(nodes, 'vid_1', ['img_1', 'img_2'], null),
    ['img_1', 'img_2'],
  );
});

test('buildElementReplacePrompt and quick templates contain zero middot', () => {
  const zh = buildElementReplacePrompt('element_replace', '', ['人物A', '产品B'], 'zh');
  const en = buildElementReplacePrompt('motion_transfer', 'Keep lighting warm', ['Hero'], 'en');
  assert.match(zh, /人物A/);
  assert.match(en, /Keep lighting warm/);
  assert.equal(zh.includes('·'), false);
  assert.equal(en.includes('·'), false);
  for (const list of Object.values(ELEMENT_REPLACE_QUICK_TEMPLATES)) {
    for (const tpl of list) {
      assert.equal(tpl.labelZh.includes('·'), false);
      assert.equal(tpl.promptZh.includes('·'), false);
    }
  }
});
