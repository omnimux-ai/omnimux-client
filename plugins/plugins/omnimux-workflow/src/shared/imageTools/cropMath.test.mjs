import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CROP_ASPECT_PRESETS,
  MIN_CROP_SIZE,
  clampCropRect,
  fitCropRectToAspect,
  normalizedCropToPixels,
  resizeCropRect,
  resolveCropAspect,
} from './cropMath.ts';

test('supports all 7 required aspect presets', () => {
  assert.equal(CROP_ASPECT_PRESETS.length, 7);
  assert.equal(resolveCropAspect('free', 1200, 800), null);
  assert.equal(resolveCropAspect('original', 1200, 800), 1.5);
  assert.equal(resolveCropAspect('1:1', 1200, 800), 1);
  assert.equal(resolveCropAspect('16:9', 1200, 800), 16 / 9);
});

test('clampCropRect enforces bounds and minimum size', () => {
  const c = clampCropRect({ x: -0.5, y: 0.99, width: 0.01, height: 2 });
  assert.equal(c.x, 0);
  assert.equal(c.width, MIN_CROP_SIZE);
  assert.equal(c.height, 1);
  assert.equal(c.y, 0);
});

test('fitCropRectToAspect locks pixel ratio accurately within [0,1]', () => {
  const fitted = fitCropRectToAspect(
    { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    1,
    1200,
    600,
  );
  const px = normalizedCropToPixels(fitted, 1200, 600);
  assert.ok(Math.abs(px.width - px.height) <= 1, `expected square crop, got ${px.width}x${px.height}`);
  assert.ok(fitted.x >= 0 && fitted.y >= 0 && fitted.x + fitted.width <= 1.0001 && fitted.y + fitted.height <= 1.0001);
});

test('resizeCropRect handles move, corner, and edge drags with aspect locking', () => {
  const start = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
  const moved = resizeCropRect(start, 'move', 0.8, -0.5, null, 1000, 1000);
  assert.equal(moved.x, 0.5);
  assert.equal(moved.y, 0);

  const corner = resizeCropRect(start, 'se', 0.2, 0.05, 1, 1000, 1000);
  assert.ok(Math.abs(corner.width - corner.height) < 1e-6);
  assert.ok(corner.x + corner.width <= 1.0001 && corner.y + corner.height <= 1.0001);

  const edge = resizeCropRect(start, 'e', 0.2, 0, 1, 1000, 1000);
  assert.ok(Math.abs(edge.width - edge.height) < 1e-6);
});

test('normalizedCropToPixels clamps to at least 1px and never overflows natural size', () => {
  const px = normalizedCropToPixels({ x: 0.99, y: 0.99, width: 0.5, height: 0.5 }, 1000, 800);
  assert.ok(px.width >= 1 && px.height >= 1);
  assert.ok(px.x + px.width <= 1000 && px.y + px.height <= 800);
});
