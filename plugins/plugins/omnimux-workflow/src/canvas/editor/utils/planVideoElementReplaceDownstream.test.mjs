import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_ELEMENT_REPLACE_ORIGIN,
  VIDEO_MOTION_TRANSFER_ORIGIN,
  planVideoElementReplaceNode,
} from './planVideoElementReplaceDownstream.ts';

test('planVideoElementReplaceNode wires source video and capped unique reference images without auto-submit', () => {
  const nodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
    { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    { id: 'img_1', type: 'material', position: { x: 0, y: 400 }, data: { materialType: 'image', previewUrl: '/1.png' } },
    { id: 'img_2', type: 'material', position: { x: 200, y: 400 }, data: { materialType: 'image', mediaUrl: '/2.png' } },
    { id: 'img_3', type: 'material', position: { x: 400, y: 400 }, data: { materialType: 'image', previewUrl: '/3.png' } },
    { id: 'img_no_url', type: 'material', position: { x: 600, y: 400 }, data: { materialType: 'image' } },
    { id: 'img_offline', type: 'material', position: { x: 800, y: 400 }, data: { materialType: 'image', previewUrl: '/o.png', isOffline: true } },
  ];
  const plan = planVideoElementReplaceNode({
    mode: 'element_replace',
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    selectedImageNodeIds: ['img_no_url', 'img_offline', 'img_1', 'img_1', 'img_2', 'img_3', 'vid_1', 'missing_img'],
    label: '元素替换',
    prompt: '替换主角',
    model: {
      modelId: 'm1', label: 'M1', operationId: 'video_edit',
      routing: { mode: 'gateway', groupId: 'line-1' }, maxImageRefs: 2, maxVideoRefs: 1,
      aspectRatioOptions: [], durationOptions: [], resolutionOptions: [], defaultParams: { duration: 5 },
    },
    currentNodes: nodes,
    createNodeId: () => 'node_el_1',
  });

  assert.deepEqual(plan.attachedImageNodeIds, ['img_1', 'img_2']);
  assert.equal(plan.addEdges.length, 3);
  assert.deepEqual(plan.addEdges.map((e) => e.source), ['vid_1', 'img_1', 'img_2']);
  assert.equal(new Set(plan.addEdges.map((e) => e.id)).size, 3);
  const created = plan.addNodes[0];
  assert.equal(created.parentId, 'grp_1');
  assert.equal(created.extent, 'parent');
  assert.equal(created.data.origin, VIDEO_ELEMENT_REPLACE_ORIGIN);
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.sourceVideoNodeId, 'vid_1');
  assert.deepEqual(created.data.referenceImageNodeIds, ['img_1', 'img_2']);
  assert.deepEqual(created.data.params, {
    duration: 5,
    model: 'm1',
    operation: 'video_edit',
    routing: { mode: 'gateway', groupId: 'line-1' },
  });
  assert.equal(plan.nodePatches.length, 1);
  assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  assert.ok(plan.nodePatches[0].node.width > 420);

  const zeroCap = planVideoElementReplaceNode({
    mode: 'element_replace',
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    selectedImageNodeIds: ['img_1', 'img_2'],
    label: '元素替换',
    prompt: '',
    model: {
      modelId: 'm0', label: 'M0', operationId: 'video_edit',
      maxImageRefs: 0, maxVideoRefs: 1,
      aspectRatioOptions: [], durationOptions: [], resolutionOptions: [], defaultParams: {},
    },
    currentNodes: nodes,
    createNodeId: () => 'node_el_0',
  });
  assert.deepEqual(zeroCap.attachedImageNodeIds, []);

  const motionPlan = planVideoElementReplaceNode({
    mode: 'motion_transfer',
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    selectedImageNodeIds: ['img_1', 'img_2', 'img_3'],
    label: '动作迁移',
    prompt: '',
    model: {
      modelId: 'm2', label: 'M2', operationId: 'video_multi_ref',
      maxImageRefs: null, maxVideoRefs: 1,
      aspectRatioOptions: [], durationOptions: [], resolutionOptions: [], defaultParams: {},
    },
    currentNodes: nodes,
    createNodeId: () => 'node_mt_1',
  });
  assert.equal(motionPlan.addNodes[0].data.origin, VIDEO_MOTION_TRANSFER_ORIGIN);
  assert.deepEqual(motionPlan.attachedImageNodeIds, ['img_1', 'img_2', 'img_3']);
});
