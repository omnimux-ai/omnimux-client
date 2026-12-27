import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateImageNodeHeight,
  findNextDownstreamSlot,
  planDerivedImageNode,
  planDerivedImageSettlement,
} from './derivedNodeLayout.ts';

test('estimateImageNodeHeight respects aspect ratio and bounds', () => {
  assert.equal(estimateImageNodeHeight(350, 1000, 1000), 350);
  assert.equal(estimateImageNodeHeight(350, 1000, 100), 80);
  assert.equal(estimateImageNodeHeight(350, 100, 1000), 800);
});

test('findNextDownstreamSlot skips occupied slots to avoid overlap', () => {
  const slot = findNextDownstreamSlot({
    sourceNodeId: 'src',
    sourcePosition: { x: 100, y: 100 },
    sourceNodeWidth: 350,
    estimatedHeight: 300,
    currentNodes: [
      { id: 'src', position: { x: 100, y: 100 }, data: { nodeWidth: 350 } },
      { id: 'existing', position: { x: 570, y: 100 }, data: { nodeWidth: 350 } },
    ],
  });
  assert.equal(slot.x, 570);
  assert.ok(slot.y >= 456);
});

test('planDerivedImageNode creates non-destructive downstream node and edge', () => {
  const plan = planDerivedImageNode({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    origin: 'image_rotate',
    label: 'Rotated',
    aspectWidth: 800,
    aspectHeight: 1200,
    currentNodes: [{ id: 'src', position: { x: 0, y: 0 }, data: { nodeWidth: 350 } }],
    createNodeId: () => 'node_rot_1',
  });
  assert.equal(plan.targetNodeId, 'node_rot_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].data.materialType, 'image');
  assert.equal(plan.addNodes[0].data.nodeKind, 'import');
  assert.equal(plan.addNodes[0].data.executionStatus, 'running');
  assert.equal(plan.addEdges[0].source, 'src');
  assert.equal(plan.addEdges[0].target, 'node_rot_1');
});

test('planDerivedImageSettlement converges success and error cleanly', () => {
  const ok = planDerivedImageSettlement({
    targetNodeId: 'n1',
    result: { mediaUrl: '/x.png', width: 1000, height: 500, sizeBytes: 1234 },
  });
  assert.equal(ok[0].data.status, 'ready');
  assert.equal(ok[0].data.executionStatus, 'completed');
  assert.equal(ok[0].data.nodeHeight, 175);

  const customWidth = planDerivedImageSettlement({
    targetNodeId: 'n2',
    nodeWidth: 220,
    result: { mediaUrl: '/y.png', width: 600, height: 600 },
  });
  assert.equal(customWidth[0].data.nodeHeight, 220);

  const err = planDerivedImageSettlement({ targetNodeId: 'n1', error: 'boom' });
  assert.equal(err[0].data.status, 'failed');
  assert.equal(err[0].data.executionStatus, 'error');
  assert.equal(err[0].data.executionError, 'boom');
});
