import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MIN_CROP_SIZE,
  applyAspectPreset,
  clampCropRect,
  computeContainedVideoBox,
  computeEvenDisplayDims,
  resizeCropRect,
} from './videoCropGeometry.ts';

test('clampCropRect enforces min size and [0, 1] containment', () => {
  const tiny = clampCropRect({ x: 0.99, y: 0.99, width: 0.01, height: 0.01 });
  assert.equal(tiny.width, MIN_CROP_SIZE);
  assert.equal(tiny.height, MIN_CROP_SIZE);
  assert.ok(tiny.x + tiny.width <= 1 + 1e-6);
  assert.ok(tiny.y + tiny.height <= 1 + 1e-6);

  const over = clampCropRect({ x: -0.2, y: 0.5, width: 1.5, height: 0.8 });
  assert.deepEqual(over, { x: 0, y: 0.2, width: 1, height: 0.8 });
});

test('applyAspectPreset computes exact pixel aspect ratio on landscape and portrait sources', () => {
  const sqLand = applyAspectPreset(1, 1920, 1080, { x: 0, y: 0, width: 1, height: 1 });
  const sqDims = computeEvenDisplayDims(sqLand, 1920, 1080);
  assert.ok(sqDims && Math.abs(sqDims.width - sqDims.height) <= 2);

  const nineSixteen = applyAspectPreset(9 / 16, 1920, 1080, { x: 0, y: 0, width: 1, height: 1 });
  const nsDims = computeEvenDisplayDims(nineSixteen, 1920, 1080);
  assert.ok(nsDims && Math.abs(nsDims.width / nsDims.height - 9 / 16) < 0.02);

  const sixteenNinePort = applyAspectPreset(16 / 9, 1080, 1920, { x: 0, y: 0, width: 1, height: 1 });
  const snDims = computeEvenDisplayDims(sixteenNinePort, 1080, 1920);
  assert.ok(snDims && Math.abs(snDims.width / snDims.height - 16 / 9) < 0.02);

  const free = applyAspectPreset(null, 1920, 1080, { x: 0.1, y: 0.2, width: 0.5, height: 0.4 });
  assert.deepEqual(free, { x: 0.1, y: 0.2, width: 0.5, height: 0.4 });
});

test('resizeCropRect handles all 8 handles, move, and min-size clamping', () => {
  const base = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };

  assert.deepEqual(resizeCropRect(base, 'move', 0.1, -0.1), { x: 0.3, y: 0.1, width: 0.6, height: 0.6 });
  assert.deepEqual(resizeCropRect(base, 'move', 0.9, 0.9), { x: 0.4, y: 0.4, width: 0.6, height: 0.6 });

  assert.deepEqual(resizeCropRect(base, 'nw', -0.1, -0.1), { x: 0.1, y: 0.1, width: 0.7, height: 0.7 });
  assert.deepEqual(resizeCropRect(base, 'n', 0, 0.1), { x: 0.2, y: 0.3, width: 0.6, height: 0.5 });
  assert.deepEqual(resizeCropRect(base, 'ne', 0.1, -0.1), { x: 0.2, y: 0.1, width: 0.7, height: 0.7 });
  assert.deepEqual(resizeCropRect(base, 'e', 0.1, 0), { x: 0.2, y: 0.2, width: 0.7, height: 0.6 });
  assert.deepEqual(resizeCropRect(base, 'se', 0.1, 0.1), { x: 0.2, y: 0.2, width: 0.7, height: 0.7 });
  assert.deepEqual(resizeCropRect(base, 's', 0, 0.1), { x: 0.2, y: 0.2, width: 0.6, height: 0.7 });
  assert.deepEqual(resizeCropRect(base, 'sw', -0.1, 0.1), { x: 0.1, y: 0.2, width: 0.7, height: 0.7 });
  assert.deepEqual(resizeCropRect(base, 'w', 0.1, 0), { x: 0.3, y: 0.2, width: 0.5, height: 0.6 });

  const clamped = resizeCropRect(base, 'nw', 0.9, 0.9);
  assert.equal(clamped.width, MIN_CROP_SIZE);
  assert.equal(clamped.height, MIN_CROP_SIZE);
});

test('computeEvenDisplayDims returns even integers or null when source dimensions missing', () => {
  assert.equal(computeEvenDisplayDims({ x: 0, y: 0, width: 0.5, height: 0.5 }, undefined, 1080), null);
  const dims = computeEvenDisplayDims({ x: 0, y: 0, width: 0.501, height: 0.501 }, 321, 241);
  assert.ok(dims && dims.width % 2 === 0 && dims.height % 2 === 0);
  assert.ok(dims.width <= 320 && dims.height <= 240);
});

test('computeContainedVideoBox aligns overlays inside letterboxed and pillarboxed frames', () => {
  assert.deepEqual(computeContainedVideoBox(320, 180, 1920, 1080), { left: 0, top: 0, width: 100, height: 100 });
  assert.deepEqual(computeContainedVideoBox(320, 180, undefined, 1080), { left: 0, top: 0, width: 100, height: 100 });

  // Wide 16:9 video in a square 200x200 box -> letterboxed top/bottom.
  const letter = computeContainedVideoBox(200, 200, 1600, 900);
  assert.equal(letter.left, 0);
  assert.equal(letter.width, 100);
  assert.ok(Math.abs(letter.height - 56.25) < 0.01);
  assert.ok(Math.abs(letter.top - 21.875) < 0.01);

  // Tall 9:16 video in a 16:9 box -> pillarboxed left/right.
  const pillar = computeContainedVideoBox(320, 180, 900, 1600);
  assert.equal(pillar.top, 0);
  assert.equal(pillar.height, 100);
  assert.ok(pillar.width < 32 && pillar.left > 34);
});
