import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  VIDEO_SCENE_SPLIT_DRAFT_ORIGIN,
  VIDEO_SCENE_SPLIT_ORIGIN,
  planVideoSceneSplitBatchSettlement,
  planVideoSceneSplitDraft,
  planVideoSceneSplitProvisioning,
} from './planVideoSceneSplitDownstream.ts';

test('planVideoSceneSplitProvisioning creates stacked non-overlapping nodes and inherits parent group', () => {
  const nodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 500, height: 600, data: {} },
    { id: 'v1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 60 }, data: { materialType: 'video', label: '源' } },
  ];
  const plan = planVideoSceneSplitProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 40, y: 60 },
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    baseLabel: '源',
    segments: [
      { index: 1, startSeconds: 0, endSeconds: 2 },
      { index: 2, startSeconds: 2, endSeconds: 4 },
      { index: 3, startSeconds: 4, endSeconds: 6 },
    ],
    keepAudio: true,
    currentNodes: nodes,
    currentEdges: [],
    createNodeId: (i) => `split_${i + 1}`,
  });

  assert.equal(plan.mode, 'create');
  assert.deepEqual(plan.targetNodeIds, ['split_1', 'split_2', 'split_3']);
  assert.equal(plan.addNodes.length, 3);
  assert.equal(new Set(plan.addNodes.map((n) => n.position.y)).size, 3);
  assert.ok(plan.addNodes.every((n) => n.parentId === 'grp_1' && n.data.origin === VIDEO_SCENE_SPLIT_ORIGIN));
  assert.deepEqual(plan.addEdges.map((e) => `${e.source}->${e.target}`), ['v1->split_1', 'v1->split_2', 'v1->split_3']);
  assert.equal(plan.nodePatches.length, 1, 'expands parent group bounds');
});

test('planVideoSceneSplitProvisioning supports single-shot in-place retry and batch settlement skips deleted nodes', () => {
  const nodes = [
    { id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video' } },
    {
      id: 'split_1',
      type: 'material',
      position: { x: 480, y: 0 },
      data: { materialType: 'video', origin: VIDEO_SCENE_SPLIT_ORIGIN, status: 'failed', realPath: '/stale.mp4' },
    },
  ];
  const retry = planVideoSceneSplitProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
    keepAudio: false,
    existingNodeId: 'split_1',
    currentNodes: nodes,
    currentEdges: [],
    isNodeActive: () => false,
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.nodePatches[0].data.realPath, undefined);
  assert.equal(retry.addEdges.length, 1);

  const patches = planVideoSceneSplitBatchSettlement({
    targetNodeIds: ['split_1', 'deleted_2'],
    clips: [
      { index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2, videoPath: '/a.mp4', mimeType: 'video/mp4', hasAudio: true },
      { index: 2, startSeconds: 2, endSeconds: 4, durationSeconds: 2, videoPath: '/b.mp4', mimeType: 'video/mp4', hasAudio: true },
    ],
    isNodeStillActive: (id) => id !== 'deleted_2',
  });
  assert.equal(patches.length, 1);
  assert.equal(patches[0].nodeId, 'split_1');
  assert.equal(patches[0].data.status, 'completed');
  assert.equal(patches[0].data.sceneSplitHasAudio, true);

  // Retry after source node deletion must not emit a dangling edge
  const orphanRetry = planVideoSceneSplitProvisioning({
    videoNodeId: 'deleted_source',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
    keepAudio: true,
    existingNodeId: 'split_1',
    currentNodes: [nodes[1]],
    currentEdges: [],
    isNodeActive: () => false,
  });
  assert.equal(orphanRetry.mode, 'update');
  assert.equal(orphanRetry.addEdges.length, 0);
});

test('planVideoSceneSplitDraft creates an empty idle draft node with VIDEO_SCENE_SPLIT_DRAFT_ORIGIN and workspaceId', () => {
  const srcNodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
    { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
  ];
  const plan = planVideoSceneSplitDraft({
    videoNodeId: 'vid_1',
    videoPosition: { x: 20, y: 20 },
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    workspaceId: 'ws_1',
    label: '片头 按镜头拆段',
    sourceBaseLabel: '片头',
    sourceVideoPath: '/tmp/clip.mp4',
    sourceDurationSeconds: 12.5,
    aspectWidth: 1280,
    aspectHeight: 720,
    currentNodes: srcNodes,
    createNodeId: () => 'split_draft_1',
  });
  assert.equal(plan.mode, 'create');
  assert.deepEqual(plan.targetNodeIds, ['split_draft_1']);
  const created = plan.addNodes[0];
  assert.equal(created.parentId, 'grp_1');
  assert.equal(created.extent, 'parent');
  assert.equal(created.selected, true);
  assert.equal(created.data.origin, VIDEO_SCENE_SPLIT_DRAFT_ORIGIN);
  assert.equal(created.data.__workspaceId, 'ws_1');
  assert.equal(created.data.nodeKind, 'import');
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.sourceVideoNodeId, 'vid_1');
  assert.equal(created.data.sourceVideoPath, '/tmp/clip.mp4');
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.nodePatches.length, 1);
  assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
});

test('planVideoSceneSplitProvisioning omits dangling lineage edges when source node is missing in create mode', () => {
  const plan = planVideoSceneSplitProvisioning({
    videoNodeId: 'deleted_src',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 320,
    sourceVideoPath: '/tmp/clip.mp4',
    segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
    keepAudio: true,
    currentNodes: [],
    currentEdges: [],
    createNodeId: (i) => `orphan_split_${i + 1}`,
  });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 0);
});
