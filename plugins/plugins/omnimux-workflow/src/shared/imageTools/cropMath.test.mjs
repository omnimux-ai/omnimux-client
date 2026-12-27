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

test('non-square corner drags preserve exact 1:1 ratio and opposite anchor at MIN_CROP_SIZE', () => {
  const start = fitCropRectToAspect({ x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, 1, 1920, 1080);
  const right = start.x + start.width;
  const bottom = start.y + start.height;

  const nw = resizeCropRect(start, 'nw', 0.9, 0.9, 1, 1920, 1080);
  const nwPx = normalizedCropToPixels(nw, 1920, 1080);
  assert.ok(Math.abs(nwPx.width - nwPx.height) <= 1, `nw 1:1 broke: ${nwPx.width}x${nwPx.height}`);
  assert.ok(Math.abs((nw.x + nw.width) - right) < 1e-9, 'nw right anchor drifted');
  assert.ok(Math.abs((nw.y + nw.height) - bottom) < 1e-9, 'nw bottom anchor drifted');

  const ne = resizeCropRect(start, 'ne', -0.9, 0.9, 1, 1920, 1080);
  assert.ok(Math.abs(ne.x - start.x) < 1e-9, 'ne left anchor drifted');
  assert.ok(Math.abs((ne.y + ne.height) - bottom) < 1e-9, 'ne bottom anchor drifted');

  const sw = resizeCropRect(start, 'sw', 0.9, -0.9, 1, 1920, 1080);
  assert.ok(Math.abs((sw.x + sw.width) - right) < 1e-9, 'sw right anchor drifted');
  assert.ok(Math.abs(sw.y - start.y) < 1e-9, 'sw top anchor drifted');

  const se = resizeCropRect(start, 'se', -0.9, -0.9, 1, 1920, 1080);
  assert.ok(Math.abs(se.x - start.x) < 1e-9, 'se left anchor drifted');
  assert.ok(Math.abs(se.y - start.y) < 1e-9, 'se top anchor drifted');
});

test('edge drags (n, s, w) and NaN deltas preserve anchors and bounds', () => {
  const start = fitCropRectToAspect({ x: 0.2, y: 0.2, width: 0.5, height: 0.5 }, 1, 1920, 1080);
  const n = resizeCropRect(start, 'n', 0, -0.5, 1, 1920, 1080);
  assert.ok(Math.abs((n.y + n.height) - (start.y + start.height)) < 1e-9);
  const nPx = normalizedCropToPixels(n, 1920, 1080);
  assert.ok(Math.abs(nPx.width - nPx.height) <= 1);

  const s = resizeCropRect(start, 's', 0, 0.5, 1, 1920, 1080);
  assert.ok(Math.abs(s.y - start.y) < 1e-9);
  const sPx = normalizedCropToPixels(s, 1920, 1080);
  assert.ok(Math.abs(sPx.width - sPx.height) <= 1);

  const w = resizeCropRect(start, 'w', -0.5, 0, 1, 1920, 1080);
  assert.ok(Math.abs((w.x + w.width) - (start.x + start.width)) < 1e-9);
  const wPx = normalizedCropToPixels(w, 1920, 1080);
  assert.ok(Math.abs(wPx.width - wPx.height) <= 1);

  const nanMove = resizeCropRect(start, 'move', Number.NaN, Number.NaN, null, 1920, 1080);
  assert.deepEqual(nanMove, start);
});

test('extreme aspect fit preserves exact target ratio without MIN_CROP_SIZE inflation', () => {
  const fitted = fitCropRectToAspect({ x: 0, y: 0, width: 1, height: 1 }, 9 / 16, 4000, 100);
  const px = normalizedCropToPixels(fitted, 4000, 100);
  assert.equal(px.width, 56);
  assert.equal(px.height, 100);
});
