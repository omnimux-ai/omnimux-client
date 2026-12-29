import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createInitialLipSyncDraft,
  extractLipSyncSchema,
  listCanvasLipSyncCandidates,
  listLipSyncModels,
  pruneLipSyncDraftForModel,
  resolveLipSyncInputSlots,
  suggestLipSyncDuration,
  validateLipSyncSelection,
} from './lipSyncContract.ts';

const MOCK_CATALOG = {
  source: 'omnimux',
  text: [],
  image: [],
  video: [],
  audio: [],
  models: [
    {
      id: 'lip-h3',
      label: 'H3 Lip',
      visible: true,
      selectable: true,
      operations: [
        {
          id: 'digital_human',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'character_img', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'driver_aud', type: 'audio', role: 'audio_track', source: 'upstream_edge', min: 1, max: 1 },
          ],
          parameters: {
            resolution: { options: [{ value: '480p', label: '480p' }, { value: '768p', label: '768p' }] },
            aspectRatio: { options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }] },
            duration: { type: 'integer', range: { min: 1, max: 15, step: 1 }, defaultValue: 5 },
          },
        },
      ],
      channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
    },
  ],
};

test('lipSyncContract resolves live digital_human models, declared slots, and schema', () => {
  const models = listLipSyncModels(MOCK_CATALOG);
  assert.equal(models.length, 1);
  assert.deepEqual(resolveLipSyncInputSlots(models[0]), {
    imageSlot: { slot: 'character_img', role: 'first_frame' },
    audioSlot: { slot: 'driver_aud', role: 'audio_track' },
  });
  const schema = extractLipSyncSchema(models[0]);
  assert.equal(schema.resolution.length, 2);
  assert.equal(schema.aspectRatio.length, 2);
  assert.deepEqual(schema.durationRange, { min: 1, max: 15, step: 1, defaultValue: 5, integer: true });
});

test('lipSyncContract clamps audio duration and validates user draft', () => {
  const model = listLipSyncModels(MOCK_CATALOG)[0];
  const draft = createInitialLipSyncDraft(model, 7.2);
  assert.equal(draft.resolution, '768p');
  assert.equal(draft.aspectRatio, '16:9');
  assert.equal(draft.duration, '8');

  const over = createInitialLipSyncDraft(model, 40);
  assert.equal(over.duration, '15');

  assert.equal(suggestLipSyncDuration(extractLipSyncSchema(model), 0.3, 5), '1');
  assert.deepEqual(validateLipSyncSelection(model, draft), {
    ok: true,
    params: { resolution: '768p', aspectRatio: '16:9', duration: 8 },
  });
  assert.equal(validateLipSyncSelection(model, { ...draft, duration: '20' }).reason, 'out_of_range');
  assert.equal(validateLipSyncSelection(model, { ...draft, duration: '5.5' }).reason, 'not_integer');
  assert.equal(validateLipSyncSelection(model, { ...draft, resolution: '4k' }).reason, 'invalid_option');
  assert.deepEqual(pruneLipSyncDraftForModel({ resolution: '4k', duration: '9' }, model, 4).resolution, '768p');
  assert.equal(pruneLipSyncDraftForModel({ duration: '25' }, model, 4).duration, '4');
  assert.equal(pruneLipSyncDraftForModel({ duration: '5.5' }, model, 4).duration, '4');
  assert.equal(pruneLipSyncDraftForModel({ duration: 'abc' }, model, 4).duration, '4');
  assert.equal(pruneLipSyncDraftForModel({ duration: '9' }, model, 4, { preserveDuration: false }).duration, '4');
  assert.equal(pruneLipSyncDraftForModel({ duration: '' }, model, 4).duration, '');
});

test('listCanvasLipSyncCandidates filters ready media nodes and sorts deterministically', () => {
  const nodes = [
    { id: 'img_b', type: 'material', position: { x: 10, y: 200 }, data: { materialType: 'image', status: 'ready', previewUrl: '/b.png' } },
    { id: 'img_a', type: 'material', position: { x: 10, y: 20 }, data: { materialType: 'image', status: 'completed', mediaUrl: '/a.png', dimensions: { width: 512, height: 512 } } },
    { id: 'img_miss', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', status: 'ready', mediaUrl: '/m.png', isMissing: true } },
    { id: 'img_gen', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', status: 'generating', mediaUrl: '/g.png' } },
    { id: 'aud_ok', type: 'material', position: { x: 20, y: 30 }, data: { materialType: 'audio', status: 'ready', audioPath: '/a.wav', duration: 6.5 } },
    { id: 'aud_empty', type: 'material', position: { x: 20, y: 40 }, data: { materialType: 'audio', status: 'empty' } },
  ];
  assert.deepEqual(listCanvasLipSyncCandidates(nodes, 'image').map((c) => c.nodeId), ['img_a', 'img_b']);
  const auds = listCanvasLipSyncCandidates(nodes, 'audio');
  assert.equal(auds.length, 1);
  assert.equal(auds[0]?.durationSeconds, 6.5);
});
