import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAYER_SEPARATION_ORIGIN } from './layerSeparationContract.ts';
import { planLayerSeparationDownstream } from './planLayerSeparationDownstream.ts';

test('planLayerSeparationDownstream groups multiple layers and isolates failed layer state', () => {
  let seq = 0;
  const plan = planLayerSeparationDownstream({
    sourceNodeId: 'src-1',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    groupTitle: 'Portrait Layers',
    workspaceId: 'ws-1',
    aspectWidth: 1000,
    aspectHeight: 1000,
    layers: [
      { index: 0, label: 'Layer 1', ok: true, mediaUrl: '/file?rel=l0.png', mimeType: 'image/png', sizeBytes: 100 },
      { index: 1, label: 'Layer 2', ok: true, mediaUrl: '/file?rel=l1.png', mimeType: 'image/png', sizeBytes: 200 },
      { index: 2, label: 'Layer 3', ok: false, error: 'Download timeout' },
    ],
    currentNodes: [{ id: 'src-1', type: 'material', position: { x: 0, y: 0 }, data: { nodeWidth: 350 } }],
    createId: (prefix, idx) => `${prefix}_${idx ?? 'g'}_${seq++}`,
  });

  assert.ok(plan.groupNodeId);
  assert.equal(plan.addNodes.length, 4);
  assert.equal(plan.addEdges.length, 3);
  const group = plan.addNodes[0];
  assert.equal(group.type, 'group');
  assert.equal(group.selected, true);
  assert.equal(group.style.zIndex, 0);
  assert.equal(group.data.isCollapsed, false);
  assert.equal(group.data.minWidth, group.width);
  assert.equal(group.data.minHeight, group.height);
  assert.deepEqual(group.data.expandedBounds, { width: group.width, height: group.height });
  assert.deepEqual(group.data.nodeIds, plan.layerNodeIds);
  assert.equal(group.data.origin, LAYER_SEPARATION_ORIGIN);
  assert.equal(group.data.sourceImageNodeId, 'src-1');
  const layer0 = plan.addNodes[1];
  const layer1 = plan.addNodes[2];
  const layer2 = plan.addNodes[3];
  assert.equal(layer0.selected, false);
  assert.equal(layer0.parentId, plan.groupNodeId);
  assert.equal(layer0.data.origin, LAYER_SEPARATION_ORIGIN);
  assert.equal(layer0.data.status, 'ready');
  assert.equal(layer1.data.status, 'ready');
  assert.equal(layer2.data.status, 'failed');
  assert.equal(layer2.data.executionError, 'Download timeout');
  assert.ok(layer1.position.y > layer0.position.y);
  assert.ok(layer2.position.y > layer1.position.y);
});

test('planLayerSeparationDownstream handles empty layers cleanly', () => {
  const empty = planLayerSeparationDownstream({
    sourceNodeId: 'src-1',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    groupTitle: 'Empty',
    layers: [],
    currentNodes: [],
  });
  assert.equal(empty.groupNodeId, null);
  assert.deepEqual(empty.addNodes, []);
  assert.deepEqual(empty.addEdges, []);
});
