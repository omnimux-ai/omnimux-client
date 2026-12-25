import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getAspectRatioGeometry,
  ASPECT_RATIO_GEOMETRIES,
  SUPPORTED_ASPECT_RATIOS,
} from './aspectRatioGeometry.ts';

test('aspectRatioGeometry defines accurate 3:2 and 2:3 geometric presets', () => {
  const g32 = getAspectRatioGeometry('3:2');
  assert.equal(g32.ratio, '3:2');
  assert.equal(g32.width, 21);
  assert.equal(g32.height, 14);
  assert.equal(g32.x, 1.5);
  assert.equal(g32.y, 5);
  assert.equal(g32.isDashed, false);

  const g23 = getAspectRatioGeometry('2:3');
  assert.equal(g23.ratio, '2:3');
  assert.equal(g23.width, 14);
  assert.equal(g23.height, 21);
  assert.equal(g23.x, 5);
  assert.equal(g23.y, 1.5);
  assert.equal(g23.isDashed, false);

  assert.ok(SUPPORTED_ASPECT_RATIOS.includes('3:2'));
  assert.ok(SUPPORTED_ASPECT_RATIOS.includes('2:3'));
});

test('aspectRatioGeometry defines 5:4, 4:5, 2:1, 1:2, 9:21 presets and dynamic W:H parsing', () => {
  for (const portrait of ['4:5', '1:2', '9:21', '2:3', '3:4', '9:16']) {
    const geo = getAspectRatioGeometry(portrait);
    assert.ok(geo.width < geo.height, `${portrait} must render portrait (width < height)`);
    assert.equal(geo.isDashed, false);
  }
  for (const landscape of ['5:4', '2:1', '3:2', '4:3', '16:9', '21:9']) {
    const geo = getAspectRatioGeometry(landscape);
    assert.ok(geo.width > geo.height, `${landscape} must render landscape (width > height)`);
    assert.equal(geo.isDashed, false);
  }
  const g1610 = getAspectRatioGeometry('16:10');
  assert.ok(g1610.width > g1610.height);
  assert.equal(g1610.width, 22);
  assert.equal(g1610.height, 13.8);

  const g1016 = getAspectRatioGeometry('10:16');
  assert.ok(g1016.width < g1016.height);
  assert.equal(g1016.height, 22);
  assert.equal(g1016.width, 13.8);

  const gExtreme = getAspectRatioGeometry('10:1');
  assert.equal(gExtreme.width, 22);
  assert.equal(gExtreme.height, 7.3);

  const gFallback = getAspectRatioGeometry('not-a-ratio');
  assert.equal(gFallback.ratio, '16:9');

  const gSquare = getAspectRatioGeometry('2:2');
  assert.equal(gSquare.width, 18);
  assert.equal(gSquare.height, 18);

  const gProto = getAspectRatioGeometry('toString');
  assert.equal(gProto.ratio, '16:9');
  assert.equal(gProto.width, 22);
});
