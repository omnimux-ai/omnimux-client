import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_RESHOOT_ORIGIN,
  buildReshootNodeLabel,
  isFullRangeReshoot,
  planVideoReshootNode,
} from './planVideoReshootDownstream.ts';

test('isFullRangeReshoot treats near-full clips within 0.05s tolerance as full range', () => {
  assert.equal(isFullRangeReshoot(0, 10, 10), true);
  assert.equal(isFullRangeReshoot(0.04, 9.96, 10), true);
  assert.equal(isFullRangeReshoot(1, 9, 10), false);
  assert.equal(isFullRangeReshoot(0, 5, 10), false);
});

test('planVideoReshootNode builds an unsubmitted video-generation node wired to source with group expansion', () => {
  const source = {
    id: 'vid_src',
    type: 'material',
    parentId: 'grp_1',
    position: { x: 40, y: 80 },
    width: 350,
    data: { label: '源视频' },
  };
  const group = {
    id: 'grp_1',
    type: 'group',
    position: { x: 0, y: 0 },
    width: 460,
    height: 360,
    data: { label: '分镜组' },
  };

  const plan = planVideoReshootNode({
    sourceVideoNodeId: 'vid_src',
    sourcePosition: source.position,
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    label: buildReshootNodeLabel('开场镜头', '重拍'),
    prompt: '将桌面咖啡杯换成透明玻璃杯',
    model: {
      modelId: 'live-edit-model',
      label: 'Live Edit',
      operationId: 'video_edit',
      routing: { mode: 'gateway', groupId: 'line-a' },
      maxImageRefs: 2,
      maxVideoRefs: 1,
      aspectRatioOptions: [],
      durationOptions: [],
      resolutionOptions: [],
      defaultParams: { resolution: '720p' },
    },
    currentNodes: [group, source],
    createNodeId: () => 'node_reshoot_fixed',
  });

  assert.equal(plan.targetNodeId, 'node_reshoot_fixed');
  assert.equal(plan.addNodes.length, 1);
  const created = plan.addNodes[0];
  assert.equal(created.parentId, 'grp_1');
  assert.equal(created.selected, true);
  assert.equal(created.data.materialType, 'video');
  assert.equal(created.data.nodeKind, 'generate');
  assert.equal(created.data.selectedTool, 'video-generation');
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.origin, VIDEO_RESHOOT_ORIGIN);
  assert.equal(created.data.prompt, '将桌面咖啡杯换成透明玻璃杯');
  assert.deepEqual(created.data.params, {
    resolution: '720p',
    model: 'live-edit-model',
    operation: 'video_edit',
    routing: { mode: 'gateway', groupId: 'line-a' },
  });
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.addEdges[0]?.source, 'vid_src');
  assert.equal(plan.addEdges[0]?.target, 'node_reshoot_fixed');
  assert.ok(plan.nodePatches.length >= 1, 'should expand parent group bounds');
});
