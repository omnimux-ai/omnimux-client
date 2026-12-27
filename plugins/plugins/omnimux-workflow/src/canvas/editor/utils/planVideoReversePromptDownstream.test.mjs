import assert from 'node:assert/strict';
import test from 'node:test';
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

test('planVideoReversePromptProvisioning retry and error settlement clear stale content', () => {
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
  const retry = planVideoReversePromptProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 100, y: 100 },
    videoNodeWidth: 350,
    existingNodeId: 'rev_1',
    currentNodes: [old],
    currentEdges: [],
  });
  assert.equal(retry.mode, 'update');
  assert.equal(retry.nodePatches[0].data.content, '');
  assert.equal(retry.nodePatches[0].data.executionError, undefined);
  assert.equal(retry.nodePatches[0].data.reversePromptModel, undefined);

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
