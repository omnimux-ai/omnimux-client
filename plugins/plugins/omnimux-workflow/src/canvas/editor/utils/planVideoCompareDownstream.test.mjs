import assert from 'node:assert/strict';
import test from 'node:test';
import {
  VIDEO_COMPARE_ORIGIN,
  planVideoCompareProvisioning,
  planVideoCompareSettlement,
} from './planVideoCompareDownstream.ts';
import {
  DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
  buildDefaultRevealSlowmoDraft,
} from '../../../shared/videoTools/videoCompareContract.ts';

test('planVideoCompareProvisioning handles dual compare creation, common group, and two lineage edges', () => {
  const srcA = { id: 'va', type: 'material', parentId: 'grp_1', position: { x: 40, y: 80 }, data: { materialType: 'video' } };
  const srcB = { id: 'vb', type: 'material', parentId: 'grp_1', position: { x: 40, y: 360 }, data: { materialType: 'video' } };
  const group = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 680, data: {} };

  const plan = planVideoCompareProvisioning({
    sourceVideoNodeIds: ['va', 'vb'],
    sourceVideoPaths: ['/ws/a.mp4', '/ws/b.mp4'],
    parentGroupId: 'grp_1',
    draft: DEFAULT_VIDEO_COMPARE_DUAL_DRAFT,
    label: '分屏对比 左右分屏',
    runningMessage: '正在生成对比视频…',
    aspectWidth: 1280,
    aspectHeight: 720,
    currentNodes: [group, srcA, srcB],
    currentEdges: [],
    createNodeId: () => 'cmp_1',
  });

  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'cmp_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].data.origin, VIDEO_COMPARE_ORIGIN);
  assert.equal(plan.addNodes[0].data.executionStatus, 'running');
  assert.equal(plan.addEdges.length, 2);
  assert.deepEqual(plan.addEdges.map((e) => e.source), ['va', 'vb']);
});

test('planVideoCompareProvisioning supports in-place retry and blocks duplicate running retries', () => {
  const src = { id: 'va', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video' } };
  const running = {
    id: 'cmp_1',
    type: 'material',
    position: { x: 470, y: 0 },
    data: { origin: VIDEO_COMPARE_ORIGIN, executionStatus: 'running', status: 'generating' },
  };
  const noop = planVideoCompareProvisioning({
    sourceVideoNodeIds: ['va'],
    sourceVideoPaths: ['/ws/a.mp4'],
    draft: buildDefaultRevealSlowmoDraft(10),
    existingNodeId: 'cmp_1',
    currentNodes: [src, running],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');

  const failed = { ...running, data: { ...running.data, executionStatus: 'error', status: 'failed' } };
  const retry = planVideoCompareProvisioning({
    sourceVideoNodeIds: ['va'],
    sourceVideoPaths: ['/ws/a.mp4'],
    sourceVideoDuration: 10,
    draft: buildDefaultRevealSlowmoDraft(10),
    existingNodeId: 'cmp_1',
    currentNodes: [src, failed],
    currentEdges: [],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addNodes.length, 0);
  assert.equal(retry.addEdges.length, 1);
  assert.equal(retry.nodePatches[0].data.executionStatus, 'running');
});

test('planVideoCompareSettlement updates ready and error states cleanly', () => {
  const ok = planVideoCompareSettlement({
    targetNodeId: 'cmp_1',
    label: '分屏对比',
    compareResult: {
      videoPath: '/ws/out.mp4',
      mediaUrl: '/omnimux-workflow/media/out.mp4',
      mimeType: 'video/mp4',
      width: 1280,
      height: 360,
      durationSeconds: 5.2,
      hasAudio: false,
      mode: 'compare',
      layout: 'side_by_side',
      degraded: ['drawtext-missing'],
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'completed');
  assert.equal(ok.nodePatches[0].data.executionStatus, 'done');
  assert.equal(ok.nodePatches[0].data.realPath, '/ws/out.mp4');
  assert.deepEqual(ok.nodePatches[0].data.compareDegraded, ['drawtext-missing']);

  const err = planVideoCompareSettlement({ targetNodeId: 'cmp_1', error: '处理失败' });
  assert.equal(err.nodePatches[0].data.status, 'failed');
  assert.equal(err.nodePatches[0].data.executionStatus, 'error');
  assert.equal(err.nodePatches[0].data.realPath, undefined);
});
