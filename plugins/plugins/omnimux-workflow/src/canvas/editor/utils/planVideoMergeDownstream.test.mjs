import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VIDEO_MERGE_ORIGIN,
  planVideoMergeDraft,
  planVideoMergeProvisioning,
  planVideoMergeSettlement,
} from './planVideoMergeDownstream.ts';

test('planVideoMergeProvisioning creates downstream node with lineage edges from every source and inherits common group', () => {
  const nodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 500, height: 600, data: {} },
    { id: 'v1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 60 }, data: { materialType: 'video', label: 'A' } },
    { id: 'v2', type: 'material', parentId: 'grp_1', position: { x: 40, y: 340 }, data: { materialType: 'video', label: 'B' } },
  ];
  const plan = planVideoMergeProvisioning({
    sourceVideoNodeIds: ['v1', 'v2'],
    sourceVideoPaths: ['/a.mp4', '/b.mp4'],
    parentGroupId: 'grp_1',
    draft: { mode: 'auto', keepAudio: true },
    label: '拼接视频 (2)',
    currentNodes: nodes,
    currentEdges: [],
    createNodeId: () => 'merge_1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'merge_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.equal(plan.addNodes[0].data.origin, VIDEO_MERGE_ORIGIN);
  assert.deepEqual(plan.addNodes[0].data.sourceVideoNodeIds, ['v1', 'v2']);
  assert.deepEqual(
    plan.addEdges.map((e) => `${e.source}->${e.target}`),
    ['v1->merge_1', 'v2->merge_1'],
  );
  assert.equal(plan.nodePatches.length, 1, 'expands parent group bounds');
});

test('planVideoMergeProvisioning supports in-place retry and clears stale fields', () => {
  const nodes = [
    { id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video' } },
    { id: 'v2', type: 'material', position: { x: 0, y: 300 }, data: { materialType: 'video' } },
    {
      id: 'merge_1',
      type: 'material',
      position: { x: 500, y: 0 },
      data: {
        materialType: 'video',
        origin: VIDEO_MERGE_ORIGIN,
        status: 'failed',
        executionStatus: 'error',
        realPath: '/stale.mp4',
        duration: 3,
      },
    },
  ];
  const retry = planVideoMergeProvisioning({
    sourceVideoNodeIds: ['v1', 'v2'],
    sourceVideoPaths: ['/a.mp4', '/b.mp4'],
    draft: { mode: 'copy', keepAudio: false },
    existingNodeId: 'merge_1',
    currentNodes: nodes,
    currentEdges: [{ id: 'e1', source: 'v1', target: 'merge_1' }],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.addNodes.length, 0);
  assert.deepEqual(retry.addEdges.map((e) => `${e.source}->${e.target}`), ['v2->merge_1']);
  assert.equal(retry.nodePatches[0].data.realPath, undefined);
  assert.equal(retry.nodePatches[0].data.duration, undefined);
  assert.equal(retry.nodePatches[0].data.mergeAppliedMode, undefined);
});

test('planVideoMergeSettlement populates completed result or clears stale output on error', () => {
  const ok = planVideoMergeSettlement({
    targetNodeId: 'merge_1',
    mergeResult: {
      videoPath: '/out.mp4',
      mediaUrl: '/omnimux-workflow/media/out.mp4',
      mimeType: 'video/mp4',
      width: 640,
      height: 360,
      durationSeconds: 3.5,
      appliedMode: 'reencode',
      normalized: true,
      clipCount: 2,
      keepAudio: true,
      hasAudio: true,
    },
  });
  assert.equal(ok.nodePatches[0].data.status, 'completed');
  assert.equal(ok.nodePatches[0].data.duration, 3.5);
  assert.equal(ok.nodePatches[0].data.mergeAppliedMode, 'reencode');
  assert.equal(ok.nodePatches[0].data.mergeClipCount, 2);

  const err = planVideoMergeSettlement({ targetNodeId: 'merge_1', error: 'boom' });
  assert.equal(err.nodePatches[0].data.status, 'failed');
  assert.equal(err.nodePatches[0].data.executionError, 'boom');
  assert.equal(err.nodePatches[0].data.realPath, undefined);
});

test('planVideoMergeDraft creates empty idle draft node with multi-source lineage edges and workspaceId', () => {
  const nodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 500, height: 600, data: {} },
    { id: 'v1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 60 }, data: { materialType: 'video' } },
    { id: 'v2', type: 'material', parentId: 'grp_1', position: { x: 40, y: 340 }, data: { materialType: 'video' } },
  ];
  const plan = planVideoMergeDraft({
    sourceVideoNodeIds: ['v1', 'v2'],
    sourceVideoPaths: ['/a.mp4', '/b.mp4'],
    workspaceId: 'ws_1',
    parentGroupId: 'grp_1',
    label: '拼接视频 (2)',
    currentNodes: nodes,
    createNodeId: () => 'merge_draft_1',
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'merge_draft_1');
  const created = plan.addNodes[0];
  assert.equal(created.data.origin, VIDEO_MERGE_ORIGIN);
  assert.equal(created.data.__workspaceId, 'ws_1');
  assert.equal(created.data.nodeKind, 'import');
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.deepEqual(plan.addEdges.map((e) => e.source), ['v1', 'v2']);
  assert.equal(plan.nodePatches.length, 1);
});
