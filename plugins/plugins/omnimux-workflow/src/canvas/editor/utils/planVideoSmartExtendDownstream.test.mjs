import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_SMART_EXTEND_ORIGIN,
  buildSmartExtendNodeLabel,
  isFullRangeExtend,
  planVideoSmartExtendNode,
} from './planVideoSmartExtendDownstream.ts';

test('isFullRangeExtend handles tolerance, zero, and NaN cleanly', () => {
  assert.equal(isFullRangeExtend(0, 10, 10), true);
  assert.equal(isFullRangeExtend(0.05, 9.95, 10), true);
  assert.equal(isFullRangeExtend(0, 6, 10), false);
  assert.equal(isFullRangeExtend(2, 10, 10), false);
  assert.equal(isFullRangeExtend(0, 5, 0), true);
  assert.equal(isFullRangeExtend(Number.NaN, 5, 10), true);
});

test('planVideoSmartExtendNode builds an unsubmitted video_extend node with routing and group expansion', () => {
  const source = { id: 'vid_src', type: 'material', parentId: 'grp_1', position: { x: 20, y: 40 }, width: 350, data: { label: '前置' } };
  const group = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: { label: '组' } };
  const plan = planVideoSmartExtendNode({
    sourceVideoNodeId: 'vid_src',
    sourcePosition: source.position,
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    label: buildSmartExtendNodeLabel('开场镜头', '续写'),
    prompt: '镜头缓缓推进，人物推开门走进庭院',
    model: {
      modelId: 'live-extend-model',
      label: 'Live Extend',
      operationId: 'video_extend',
      routing: { mode: 'gateway', groupId: 'line-ext' },
      maxImageRefs: 0,
      maxVideoRefs: 1,
      aspectRatioOptions: [],
      durationOptions: [],
      resolutionOptions: [],
      defaultParams: { duration: 5 },
    },
    currentNodes: [group, source],
    createNodeId: () => 'node_ext_1',
  });

  assert.equal(plan.targetNodeId, 'node_ext_1');
  const created = plan.addNodes[0];
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.origin, VIDEO_SMART_EXTEND_ORIGIN);
  assert.equal(created.data.params.operation, 'video_extend');
  assert.deepEqual(created.data.params.routing, { mode: 'gateway', groupId: 'line-ext' });
  assert.equal(created.data.params.duration, 5);
  assert.equal(plan.addEdges[0].source, 'vid_src');
  assert.ok(plan.nodePatches.length >= 1);
});
