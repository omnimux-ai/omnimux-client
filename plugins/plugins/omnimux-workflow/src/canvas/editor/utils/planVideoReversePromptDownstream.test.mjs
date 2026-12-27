import assert from 'node:assert/strict';
import test from 'node:test';
import { isNodeConnectionValid } from '../../../shared/graph/connectionConfig.ts';
import { isNonExecutingLineageEdge } from '../../../workflow/execution/subgraph.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  buildReversePromptNodeLabel,
  planVideoReversePromptProvisioning,
  planVideoReversePromptSettlement,
} from './planVideoReversePromptDownstream.ts';

test('buildReversePromptNodeLabel sanitizes text cleanly', () => {
  assert.equal(buildReversePromptNodeLabel('  原视频\nA ', '反推提示词'), '原视频 A 反推提示词');
  assert.equal(buildReversePromptNodeLabel('', '反推提示词'), '反推提示词');
});

test('planVideoReversePromptProvisioning creates non-overlapping text nodes without mutating source', () => {
  const source = {
    id: 'v1',
    type: 'material',
    position: { x: 100, y: 100 },
    data: { materialType: 'video', status: 'ready', label: '源视频' },
  };
  const snap = JSON.stringify(source);
  const first = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    currentNodes: [source],
    currentEdges: [],
    createNodeId: () => 'rev_1',
  });
  assert.equal(first.mode, 'create');
  assert.equal(first.addNodes[0].data.materialType, 'text');
  assert.equal(first.addNodes[0].data.selectedTool, 'text-editor');
  assert.equal(first.addNodes[0].data.origin, VIDEO_REVERSE_PROMPT_ORIGIN);
  assert.equal(first.nodePatches.length, 0);

  // Lineage edge contract: valid connection & excluded from execution scheduler.
  assert.equal(isNodeConnectionValid(source, first.addNodes[0]), true);
  const nodeMap = new Map([
    [source.id, source],
    [first.addNodes[0].id, first.addNodes[0]],
  ]);
  assert.equal(isNonExecutingLineageEdge(first.addEdges[0], nodeMap), true);

  const second = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    currentNodes: [source, first.addNodes[0]],
    currentEdges: first.addEdges,
    createNodeId: () => 'rev_2',
  });
  assert.notEqual(second.addNodes[0].position.y, first.addNodes[0].position.y);
  assert.equal(JSON.stringify(source), snap);
});

test('planVideoReversePromptProvisioning expands parent group when creating inside group', () => {
  const group = {
    id: 'grp_1',
    type: 'group',
    position: { x: 0, y: 0 },
    style: { width: 400, height: 300 },
    data: { label: '分组' },
  };
  const source = {
    id: 'v1',
    type: 'material',
    parentId: 'grp_1',
    position: { x: 40, y: 40 },
    data: { materialType: 'video', status: 'ready', label: '源视频' },
  };
  const plan = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: source.position,
    videoNodeWidth: 350,
    parentGroupId: 'grp_1',
    currentNodes: [group, source],
    currentEdges: [],
    createNodeId: () => 'rev_g1',
  });
  assert.equal(plan.addNodes[0].parentId, 'grp_1');
  assert.ok(plan.nodePatches.some((p) => p.nodeId === 'grp_1'));
});

test('planVideoReversePromptProvisioning retry guards deleted source, respects noop, and clears stale content', () => {
  const old = {
    id: 'rev_1',
    type: 'material',
    position: { x: 570, y: 100 },
    data: {
      origin: VIDEO_REVERSE_PROMPT_ORIGIN,
      materialType: 'text',
      content: '旧提示词',
      executionStatus: 'error',
      executionError: '旧报错',
      status: 'failed',
      reversePromptModel: 'old-m',
    },
  };
  // Source video node deleted: must not emit dangling edge.
  const retryDeleted = planVideoReversePromptProvisioning({
    videoNodeId: 'v_deleted',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    existingNodeId: 'rev_1',
    currentNodes: [old],
    currentEdges: [],
  });
  assert.equal(retryDeleted.mode, 'update');
  assert.equal(retryDeleted.addEdges.length, 0);
  assert.equal(retryDeleted.nodePatches[0].data.content, '');
  assert.equal(retryDeleted.nodePatches[0].data.executionError, undefined);
  assert.equal(retryDeleted.nodePatches[0].data.reversePromptModel, undefined);

  // Active running node returns noop.
  const active = { ...old, data: { ...old.data, executionStatus: 'running', status: 'generating' } };
  const noop = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    existingNodeId: 'rev_1',
    currentNodes: [active],
    currentEdges: [],
    isNodeActive: () => true,
  });
  assert.equal(noop.mode, 'noop');

  const ok = planVideoReversePromptSettlement({
    targetNodeId: 'rev_1',
    content: '新提示词',
    model: 'new-m',
  });
  assert.equal(ok.nodePatches[0].data.status, 'ready');
  assert.equal(ok.nodePatches[0].data.content, '新提示词');

  const fail = planVideoReversePromptSettlement({
    targetNodeId: 'rev_1',
    error: '模型不可用',
  });
  assert.equal(fail.nodePatches[0].data.status, 'failed');
  assert.equal(fail.nodePatches[0].data.content, '');
  assert.equal(fail.nodePatches[0].data.reversePromptModel, undefined);
});
