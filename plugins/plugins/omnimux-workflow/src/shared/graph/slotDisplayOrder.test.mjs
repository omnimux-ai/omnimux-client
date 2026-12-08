import assert from 'node:assert/strict';
import test from 'node:test';
import { orderMediaSlotItemsForDisplay, resolveVisibleMediaSlotOrdinals } from './slotDisplayOrder.ts';
import { formatPromptWithDisplayTokens, measurePromptDisplayLength } from './promptRefFormat.ts';

test('orderMediaSlotItemsForDisplay orders strip mixed modalities [image, video, video] and pair/named slots left-to-right', () => {
  const stripLayout = {
    preset: 'strip',
    slots: [
      { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 4, labelKey: 'panel.slot.reference_image' },
      { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 4, labelKey: 'panel.slot.reference_video' },
      { slot: 'driving_audio', type: 'audio', role: 'audio_track', min: 0, max: 1, labelKey: 'panel.slot.driving_audio' },
    ],
  };

  const { entries, ordinals } = resolveVisibleMediaSlotOrdinals({
    layout: stripLayout,
    records: [
      { slot: stripLayout.slots[0], occupant: { edgeId: 'e-img1', sourceNodeId: 'img-1', pinned: true }, state: 'ready', asset: { edgeId: 'e-img1', sourceNodeId: 'img-1', type: 'image', availability: 'ready' } },
      { slot: stripLayout.slots[1], occupant: { edgeId: 'e-vid2', sourceNodeId: 'vid-2', pinned: true }, state: 'ready', asset: { edgeId: 'e-vid2', sourceNodeId: 'vid-2', type: 'video', availability: 'ready' } },
      { slot: stripLayout.slots[1], occupant: { edgeId: 'e-vid3', sourceNodeId: 'vid-3', pinned: true }, state: 'ready', asset: { edgeId: 'e-vid3', sourceNodeId: 'vid-3', type: 'video', availability: 'ready' } },
      { slot: stripLayout.slots[2], occupant: { edgeId: 'e-aud4', sourceNodeId: 'aud-4', pinned: true }, state: 'pending', asset: { edgeId: 'e-aud4', sourceNodeId: 'aud-4', type: 'audio', availability: 'waiting' } },
    ],
  });

  assert.deepEqual(
    entries.map((e) => [e.sourceNodeId, e.mediaType, e.displayNumber]),
    [['img-1', 'image', 1], ['vid-2', 'video', 2], ['vid-3', 'video', 3], ['aud-4', 'audio', 4]],
  );
  assert.equal(ordinals.get('e-img1'), 0);
  assert.equal(ordinals.get('e-vid2'), 1);
  assert.equal(ordinals.get('e-vid3'), 2);
  assert.equal(ordinals.get('e-aud4'), 3);

  const md = '开场 @ref[vid-2:0:clipA.mp4] 接 @ref[img-1:0:hero.png] 至 @ref[vid-3:1:clipB.mp4]';
  const resolveEntries = entries.map((e) => ({ nodeId: e.sourceNodeId, materialType: e.mediaType, slotIndex: e.index }));
  assert.equal(formatPromptWithDisplayTokens(md, { references: resolveEntries, locale: 'zh' }), '开场 视频 2 接 图片 1 至 视频 3');
  assert.equal(measurePromptDisplayLength(md, { references: resolveEntries, locale: 'zh' }), Array.from('开场 视频 2 接 图片 1 至 视频 3').length);
});

test('resolveVisibleMediaSlotOrdinals skips text, document, inactive and invalid items, and honors pair preset swap order', () => {
  const pairLayout = {
    preset: 'pair',
    slots: [
      { slot: 'first_frame', type: 'image', role: 'first_frame', min: 1, max: 1, labelKey: 'panel.slot.first_frame' },
      { slot: 'last_frame', type: 'image', role: 'last_frame', min: 1, max: 1, labelKey: 'panel.slot.last_frame' },
      { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1, labelKey: 'panel.slot.prompt' },
    ],
  };

  const swapped = resolveVisibleMediaSlotOrdinals({
    layout: pairLayout,
    bindings: {
      last_frame: [{ edgeId: 'e-last', sourceNodeId: 'n-last', ordinal: 0, pinned: true }],
      first_frame: [{ edgeId: 'e-first', sourceNodeId: 'n-first', ordinal: 1, pinned: true }],
      prompt: [{ edgeId: 'e-txt', sourceNodeId: 'n-txt', ordinal: 0, pinned: true }],
    },
    upstreams: [
      { edgeId: 'e-last', nodeId: 'n-last', materialType: 'image' },
      { edgeId: 'e-first', nodeId: 'n-first', materialType: 'image' },
      { edgeId: 'e-txt', nodeId: 'n-txt', materialType: 'text' },
    ],
  });

  assert.deepEqual(
    swapped.entries.map((e) => [e.slot, e.sourceNodeId, e.displayNumber]),
    [['first_frame', 'n-first', 1], ['last_frame', 'n-last', 2]],
  );

  const mixedWithExcluded = resolveVisibleMediaSlotOrdinals({
    layout: pairLayout,
    records: [
      { slot: { slot: 'prompt', type: 'text', role: 'prompt', min: 0, max: 1, labelKey: '' }, occupant: { edgeId: 'e-txt', sourceNodeId: 'n-txt' }, state: 'ready', asset: { type: 'text' } },
      { slot: pairLayout.slots[0], occupant: { edgeId: 'e-off', sourceNodeId: 'n-off' }, state: 'inactive', asset: { type: 'image' } },
      { slot: pairLayout.slots[0], occupant: { edgeId: 'e-bad', sourceNodeId: 'n-bad' }, state: 'invalid', asset: { type: 'image' } },
      { slot: pairLayout.slots[1], occupant: { edgeId: 'e-ok', sourceNodeId: 'n-ok' }, state: 'ready', asset: { type: 'image' } },
    ],
  });
  assert.deepEqual(mixedWithExcluded.entries.map((e) => [e.sourceNodeId, e.displayNumber]), [['n-ok', 1]]);

  const reorderedRefs = orderMediaSlotItemsForDisplay(
    {
      preset: 'named',
      slots: [
        { slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 1, labelKey: '' },
        { slot: 'reference_audio', type: 'audio', role: 'reference', min: 1, max: 1, labelKey: '' },
      ],
    },
    [
      { targetSlot: 'reference_audio', edgeId: 'e-aud', type: 'audio' },
      { targetSlot: 'reference_image', edgeId: 'e-img', type: 'image' },
    ],
    (item) => ({ slot: item.targetSlot, edgeId: item.edgeId, mediaType: item.type }),
  );
  assert.deepEqual(reorderedRefs.map((r) => r.edgeId), ['e-img', 'e-aud']);

  const stripCrossSlotLayout = {
    preset: 'strip',
    slots: [
      { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 4, labelKey: '' },
      { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 4, labelKey: '' },
    ],
  };
  const crossSlotBindingsResult = resolveVisibleMediaSlotOrdinals({
    layout: stripCrossSlotLayout,
    bindings: {
      reference_videos: [{ edgeId: 'e-vid-first', sourceNodeId: 'vid-1', ordinal: 0, pinned: true }],
      reference_images: [{ edgeId: 'e-img-second', sourceNodeId: 'img-1', ordinal: 1, pinned: true }],
    },
    upstreams: [
      { edgeId: 'e-vid-first', nodeId: 'vid-1', materialType: 'video' },
      { edgeId: 'e-img-second', nodeId: 'img-1', materialType: 'image' },
    ],
  });
  assert.deepEqual(
    crossSlotBindingsResult.entries.map((e) => [e.slot, e.sourceNodeId, e.displayNumber]),
    [['reference_images', 'img-1', 1], ['reference_videos', 'vid-1', 2]],
  );
  const unorderedInputs = [
    { targetSlot: 'reference_videos', edgeId: 'e-vid-first', sourceNodeId: 'vid-1', type: 'video' },
    { targetSlot: 'reference_images', edgeId: 'e-img-second', sourceNodeId: 'img-1', type: 'image' },
  ];
  assert.deepEqual(
    orderMediaSlotItemsForDisplay(stripCrossSlotLayout, unorderedInputs, (r) => ({
      slot: r.targetSlot,
      edgeId: r.edgeId,
      sourceNodeId: r.sourceNodeId,
      mediaType: r.type,
    })).map((r) => r.sourceNodeId),
    ['img-1', 'vid-1'],
  );
});
