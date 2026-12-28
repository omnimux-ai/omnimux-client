import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_IMAGE_WATERMARK_PAD_FRACTION,
  IMAGE_WATERMARK_MAX_REGIONS,
  clampWatermarkBox,
  computeContainedImageRect,
  createWatermarkHistory,
  pushWatermarkHistory,
  redoWatermarkHistory,
  undoWatermarkHistory,
  validateImageWatermarkDraft,
} from './imageWatermarkContract.ts';

test('clampWatermarkBox bounds boxes strictly inside unit square', () => {
  assert.deepEqual(clampWatermarkBox({ x: -0.2, y: 0.9, w: 0.5, h: 0.5 }), {
    x: 0,
    y: 0.9,
    w: 0.5,
    h: 0.1,
  });
  assert.deepEqual(clampWatermarkBox({ x: 0.8, y: 0.8, w: 0.5, h: 0.5 }), {
    x: 0.8,
    y: 0.8,
    w: 0.2,
    h: 0.2,
  });
});

test('computeContainedImageRect aligns landscape, portrait, and square images accurately', () => {
  // Wide image in square box -> letterboxed top & bottom
  assert.deepEqual(computeContainedImageRect(400, 400, 800, 400), {
    left: 0,
    top: 100,
    width: 400,
    height: 200,
  });
  // Tall image in square box -> pillarboxed left & right
  assert.deepEqual(computeContainedImageRect(400, 400, 400, 800), {
    left: 100,
    top: 0,
    width: 200,
    height: 400,
  });
  assert.deepEqual(computeContainedImageRect(0, 0, 100, 100), {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
});

test('validateImageWatermarkDraft enforces 1..32 boxes, valid methods, and padFraction', () => {
  assert.equal(validateImageWatermarkDraft({ regions: [] }).ok, false);
  assert.equal(
    validateImageWatermarkDraft({
      regions: Array.from({ length: IMAGE_WATERMARK_MAX_REGIONS + 1 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })),
    }).ok,
    false,
  );
  assert.equal(validateImageWatermarkDraft({ regions: [{ x: 0.9, y: 0, w: 0.2, h: 0.1 }] }).ok, false);
  assert.equal(
    validateImageWatermarkDraft({ regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }], method: 'inpaint' }).ok,
    false,
  );
  assert.equal(
    validateImageWatermarkDraft({ regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }], padFraction: 0.2 }).ok,
    false,
  );

  const ok = validateImageWatermarkDraft({
    regions: [{ x: 0.7, y: 0.8, w: 0.2, h: 0.12 }],
    method: 'delogo',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.method, 'delogo');
  assert.equal(ok.draft.padFraction, DEFAULT_IMAGE_WATERMARK_PAD_FRACTION);
});

test('watermark history supports immutable push, undo, and redo', () => {
  const h0 = createWatermarkHistory();
  const b1 = { id: '1', box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const b2 = { id: '2', box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } };
  const h1 = pushWatermarkHistory(h0, [b1]);
  const h2 = pushWatermarkHistory(h1, [b1, b2]);
  assert.equal(h2.present.length, 2);
  const u1 = undoWatermarkHistory(h2);
  assert.equal(u1.present.length, 1);
  const r1 = redoWatermarkHistory(u1);
  assert.equal(r1.present.length, 2);
  const h3 = pushWatermarkHistory(u1, []);
  assert.equal(h3.future.length, 0);
});
