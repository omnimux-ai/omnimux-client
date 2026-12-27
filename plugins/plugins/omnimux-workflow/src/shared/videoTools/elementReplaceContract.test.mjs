import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELEMENT_REPLACE_QUICK_TEMPLATES,
  buildElementReplacePrompt,
  listCanvasReferenceImageCandidates,
  resolveElementReplaceModel,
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

test('listCanvasReferenceImageCandidates filters to live image nodes excluding source video', () => {
  const items = listCanvasReferenceImageCandidates([
    { id: 'vid_1', type: 'material', data: { materialType: 'video', previewUrl: '/v.mp4' } },
    { id: 'img_1', type: 'material', data: { materialType: 'image', previewUrl: '/a.png', label: '人物A' } },
    { id: 'img_empty', type: 'material', data: { materialType: 'image', previewUrl: '' } },
    { id: 'tbl_1', type: 'table', data: { materialType: 'image', previewUrl: '/b.png' } },
    { id: 'img_2', type: 'material', data: { materialType: 'image', mediaUrl: '/c.png' } },
  ], 'vid_1');
  assert.deepEqual(items.map((x) => x.id), ['img_1', 'img_2']);
  assert.equal(items[0].label, '人物A');
  assert.equal(items[1].label, 'img_2');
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
