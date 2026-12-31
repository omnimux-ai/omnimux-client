import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultNonOverlappingPosition,
  estimateNodeSize,
  planNonOverlappingPositions,
} from './agentLayout.ts';

function overlaps(a, b) {
  return (
    a.x < b.x + b.w
    && a.x + a.w > b.x
    && a.y < b.y + b.h
    && a.y + a.h > b.y
  );
}

test('empty canvas places first node at origin and batch nodes without overlap', () => {
  const single = defaultNonOverlappingPosition({ nodes: [] });
  assert.deepEqual(single, { x: 120, y: 120 });

  const sizes = Array.from({ length: 10 }, () => ({ w: 340, h: 280 }));
  const batch = planNonOverlappingPositions([], 10, { nodeSizes: sizes });
  assert.equal(batch.length, 10);
  const rects = batch.map((pos, idx) => ({ ...pos, ...sizes[idx] }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      assert.equal(overlaps(rects[i], rects[j]), false, `nodes ${i} and ${j} overlap`);
    }
  }
});

test('crowded and anchored canvas yields zero collisions against existing obstacles', () => {
  const existing = [
    { id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image' } },
    { id: 'n2', type: 'material', position: { x: 420, y: 0 }, data: { materialType: 'video' } },
    { id: 'n3', type: 'table', position: { x: 0, y: 360 }, data: {} },
    { id: 'n4', type: 'material', position: { x: 420, y: 360 }, data: { materialType: 'text' } },
  ];
  const existingRects = existing.map((node) => ({ ...node.position, ...estimateNodeSize(node) }));
  const planned = planNonOverlappingPositions(existing, 6, { anchorNodeIds: ['n2'] });
  const plannedRects = planned.map((pos) => ({ ...pos, w: 340, h: 280 }));

  for (const cand of plannedRects) {
    for (const obs of existingRects) {
      assert.equal(overlaps(cand, obs), false, 'planned node overlaps existing obstacle');
    }
  }
  for (let i = 0; i < plannedRects.length; i += 1) {
    for (let j = i + 1; j < plannedRects.length; j += 1) {
      assert.equal(overlaps(plannedRects[i], plannedRects[j]), false, 'planned batch overlaps itself');
    }
  }
});
