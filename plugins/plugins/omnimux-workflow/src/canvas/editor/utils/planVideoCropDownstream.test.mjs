import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_CROP_ORIGIN,
  buildCropNodeLabel,
  planVideoCropProvisioning,
  planVideoCropSettlement,
} from './planVideoCropDownstream.ts';

test('buildCropNodeLabel sanitizes and appends dimensions', () => {
  assert.equal(buildCropNodeLabel('  原视频\n标题 ', 1280, 720, '裁切视频'), '原视频 标题 1280x720');
  assert.equal(buildCropNodeLabel('', undefined, undefined, '裁切视频'), '裁切视频');
});

test('planVideoCropProvisioning creates standalone node without mutating source node', () => {
  const source = {
    id: 'v_src',
    type: 'material',
    position: { x: 80, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '视频A' },
  };
  const snap = JSON.stringify(source);
  const plan = planVideoCropProvisioning({
    videoNodeId: 'v_src',
    videoPosition: source.position,
    videoNodeWidth: 350,
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    keepAudio: true,
    label: '视频A 1536x864',
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'crop_1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'crop_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].data.origin, VIDEO_CROP_ORIGIN);
  assert.equal(plan.addNodes[0].data.executionStatus, 'running');
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.nodePatches.length, 0);
  assert.equal(JSON.stringify(source), snap);
});

test('planVideoCropProvisioning supports in-place retry and active debounce', () => {
  const failed = {
    id: 'crop_fail',
    type: 'material',
    position: { x: 550, y: 100 },
    data: { origin: VIDEO_CROP_ORIGIN, executionStatus: 'error', status: 'failed' },
  };
  const retry = planVideoCropProvisioning({
    videoNodeId: 'v_src',
    videoPosition: { x: 80, y: 100 },
    videoNodeWidth: 350,
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    keepAudio: false,
    existingNodeId: 'crop_fail',
    currentNodes: [failed],
    currentEdges: [],
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addEdges.length, 1);
  assert.equal(retry.nodePatches[0].data.executionStatus, 'running');

  const running = {
    ...failed,
    data: { origin: VIDEO_CROP_ORIGIN, executionStatus: 'running', status: 'generating' },
  };
  const noop = planVideoCropProvisioning({
    videoNodeId: 'v_src',
    videoPosition: { x: 80, y: 100 },
    videoNodeWidth: 350,
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    keepAudio: false,
    existingNodeId: 'crop_fail',
    currentNodes: [running],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');
});

test('planVideoCropSettlement handles success and failure cleanly', () => {
  const ok = planVideoCropSettlement({
    targetNodeId: 'crop_1',
    durationSeconds: 3,
    cropResult: {
      videoPath: '/tmp/out.mp4',
      mediaUrl: '/omnimux-workflow/media/video-crop/ws/out.mp4',
      width: 160,
      height: 120,
      keepAudio: true,
      title: '裁切 160x120',
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.width, 160);
  assert.equal(ok.nodePatches[0].data.height, 120);
  assert.equal(ok.nodePatches[0].data.previewUrl, '/omnimux-workflow/media/video-crop/ws/out.mp4');

  const err = planVideoCropSettlement({ targetNodeId: 'crop_1', error: '裁切失败' });
  assert.equal(err.nodePatches[0].data.status, 'failed');
  assert.equal(err.nodePatches[0].data.executionError, '裁切失败');
});
