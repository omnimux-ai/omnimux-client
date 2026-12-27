import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_FRAME_BREAKDOWN_ORIGIN,
  buildBreakdownNodeLabel,
  planVideoBreakdownProvisioning,
  planVideoBreakdownSettlement,
} from './planVideoBreakdownDownstream.ts';

test('buildBreakdownNodeLabel sanitizes text cleanly', () => {
  assert.equal(buildBreakdownNodeLabel('  原视频\nB ', '逐帧拉片'), '原视频 B 逐帧拉片');
  assert.equal(buildBreakdownNodeLabel('', '逐帧拉片'), '逐帧拉片');
});

test('planVideoBreakdownProvisioning creates non-overlapping table nodes with breakdownDimensions and zero source mutation', () => {
  const source = {
    id: 'v1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '源视频' },
  };
  const snap = JSON.stringify(source);
  const first = planVideoBreakdownProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    dimensions: ['shots', 'music'],
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'tbl_1',
  });
  assert.equal(first.mode, 'create');
  assert.equal(first.addNodes[0].type, 'table');
  assert.equal(first.addNodes[0].data.origin, VIDEO_FRAME_BREAKDOWN_ORIGIN);
  assert.deepEqual(first.addNodes[0].data.breakdownDimensions, ['shots', 'music']);
  assert.equal(first.nodePatches.length, 0);

  const second = planVideoBreakdownProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    dimensions: ['motion'],
    currentNodes: [source, first.addNodes[0]],
    currentEdges: first.addEdges,
    createNodeId: () => 'tbl_2',
  });
  assert.notEqual(second.addNodes[0].position.y, first.addNodes[0].position.y);
  assert.equal(JSON.stringify(source), snap);
});

test('planVideoBreakdownProvisioning retry guards deleted source, respects noop, and settles cleanly', () => {
  const old = {
    id: 'tbl_1',
    type: 'table',
    position: { x: 570, y: 100 },
    data: {
      origin: VIDEO_FRAME_BREAKDOWN_ORIGIN,
      breakdownDimensions: ['shots', 'motion'],
      executionStatus: 'error',
      status: 'failed',
    },
  };
  const retryDeleted = planVideoBreakdownProvisioning({
    videoNodeId: 'v_gone',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    dimensions: ['shots', 'motion'],
    existingNodeId: 'tbl_1',
    currentNodes: [old],
    currentEdges: [],
  });
  assert.equal(retryDeleted.mode, 'update');
  assert.equal(retryDeleted.addEdges.length, 0);
  assert.deepEqual(retryDeleted.nodePatches[0].data.breakdownDimensions, ['shots', 'motion']);

  const active = { ...old, data: { ...old.data, executionStatus: 'running', status: 'generating' } };
  assert.equal(planVideoBreakdownProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    dimensions: ['shots'],
    existingNodeId: 'tbl_1',
    currentNodes: [active],
    currentEdges: [],
    isNodeActive: () => true,
  }).mode, 'noop');

  const ok = planVideoBreakdownSettlement({
    targetNodeId: 'tbl_1',
    tableResult: { tableId: 'tbl_1', tablePath: 'tables/tbl_1.htable', rowCount: 3, columnCount: 5, dimensions: ['shots', 'motion'] },
  });
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.rowCount, 3);

  const fail = planVideoBreakdownSettlement({ targetNodeId: 'tbl_1', error: '失败' });
  assert.equal(fail.nodePatches[0].data.status, 'failed');

  const selfRetry = planVideoBreakdownProvisioning({
    videoNodeId: 'tbl_1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    dimensions: ['shots'],
    existingNodeId: 'tbl_1',
    currentNodes: [old],
    currentEdges: [],
    isNodeActive: () => false,
  });
  assert.equal(selfRetry.addEdges.length, 0);
  assert.equal(selfRetry.nodePatches[0].data.sourceVideoNodeId, undefined);
});
