import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  planAudioExtractDownstream,
  planAudioExtractProvisioning,
  planAudioExtractSettlement,
  AUDIO_EXTRACT_ORIGIN,
  AUDIO_EXTRACT_SOURCE_HANDLE,
  AUDIO_EXTRACT_TARGET_HANDLE,
} from './planAudioExtractDownstream.ts';

test('planAudioExtractProvisioning: 点击提取时立即创建 Running 态占位音频节点与连线', () => {
  const plan = planAudioExtractProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    label: '原视频 原声',
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video', status: 'ready' }, position: { x: 100, y: 200 } },
    ],
    currentEdges: [],
    createNodeId: () => 'audio_provision_1',
  });

  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'audio_provision_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 1);

  const newNode = plan.addNodes[0];
  assert.equal(newNode.id, 'audio_provision_1');
  assert.equal(newNode.data.materialType, 'audio');
  assert.equal(newNode.data.executionStatus, 'running');
  assert.equal(newNode.data.status, 'generating');
  assert.equal(newNode.data.audioExtractActive, true);
  assert.equal(newNode.data.origin, AUDIO_EXTRACT_ORIGIN);
  assert.equal(newNode.data.sourceVideoNodeId, 'video_1');

  const edge = plan.addEdges[0];
  assert.equal(edge.source, 'video_1');
  assert.equal(edge.target, 'audio_provision_1');
});

test('planAudioExtractProvisioning: 未传 existingNodeId 时每次新建独立音频节点', () => {
  const existingAudioNode = {
    id: 'audio_exist',
    type: 'material',
    position: { x: 580, y: 200 },
    data: {
      materialType: 'audio',
      origin: AUDIO_EXTRACT_ORIGIN,
      sourceVideoNodeId: 'video_1',
      executionStatus: 'error',
    },
  };

  const plan = planAudioExtractProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
      existingAudioNode,
    ],
    currentEdges: [{ source: 'video_1', target: 'audio_exist' }],
    createNodeId: () => 'audio_second',
  });

  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'audio_second');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addNodes[0].position.y, 200 + 220);
  assert.equal(plan.nodePatches.length, 0);
});

test('planAudioExtractProvisioning: 传入 existingNodeId 就地重试，运行中返回 noop 防抖', () => {
  const existingAudioNode = {
    id: 'audio_exist',
    type: 'material',
    position: { x: 580, y: 200 },
    data: {
      materialType: 'audio',
      origin: AUDIO_EXTRACT_ORIGIN,
      sourceVideoNodeId: 'video_1',
      executionStatus: 'error',
    },
  };

  const retryPlan = planAudioExtractProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    existingNodeId: 'audio_exist',
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
      existingAudioNode,
    ],
    currentEdges: [{ source: 'video_1', target: 'audio_exist' }],
  });

  assert.equal(retryPlan.mode, 'update');
  assert.equal(retryPlan.targetNodeId, 'audio_exist');
  assert.equal(retryPlan.nodePatches[0].data.executionStatus, 'running');
  assert.equal(retryPlan.nodePatches[0].data.status, 'generating');
  assert.equal(retryPlan.nodePatches[0].data.executionError, undefined);

  const runningAudioNode = {
    ...existingAudioNode,
    id: 'audio_running',
    data: { ...existingAudioNode.data, executionStatus: 'running' },
  };
  const noopPlan = planAudioExtractProvisioning({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    existingNodeId: 'audio_running',
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
      runningAudioNode,
    ],
    currentEdges: [{ source: 'video_1', target: 'audio_running' }],
  });
  assert.equal(noopPlan.mode, 'noop');
  assert.equal(noopPlan.targetNodeId, 'audio_running');
});

test('planAudioExtractSettlement: 成功时回填音频产物数据并完成态收敛', () => {
  const settlement = planAudioExtractSettlement({
    targetNodeId: 'audio_node_1',
    extractResult: {
      audioPath: '/abs/path/audio.mp3',
      mediaUrl: '/media/audio.mp3',
      previewUrl: '/preview/audio.mp3',
      duration: 12.5,
      format: 'mp3',
      title: '精彩原声',
    },
  });

  assert.equal(settlement.targetNodeId, 'audio_node_1');
  assert.equal(settlement.nodePatches.length, 1);
  const patch = settlement.nodePatches[0].data;
  assert.equal(patch.executionStatus, 'completed');
  assert.equal(patch.status, 'ready');
  assert.equal(patch.realPath, '/abs/path/audio.mp3');
  assert.equal(patch.mediaUrl, '/media/audio.mp3');
  assert.equal(patch.duration, 12.5);
  assert.equal(patch.format, 'mp3');
  assert.equal(patch.label, '精彩原声');
});

test('planAudioExtractSettlement: 失败时回填错误态，源节点不受影响', () => {
  const settlement = planAudioExtractSettlement({
    targetNodeId: 'audio_node_1',
    error: '未找到指定视频文件',
  });

  assert.equal(settlement.targetNodeId, 'audio_node_1');
  const patch = settlement.nodePatches[0].data;
  assert.equal(patch.executionStatus, 'error');
  assert.equal(patch.executionError, '未找到指定视频文件');
  assert.equal(patch.status, 'failed');
  assert.equal(patch.audioExtractActive, true);
});

test('planAudioExtractSettlement: 无音轨时明确报错提示并支持重试', () => {
  const settlement = planAudioExtractSettlement({
    targetNodeId: 'audio_node_1',
    noAudioStream: true,
    error: '视频未检测到音轨',
  });

  const patch = settlement.nodePatches[0].data;
  assert.equal(patch.executionStatus, 'error');
  assert.equal(patch.executionError, '视频未检测到音轨');
  assert.equal(patch.status, 'failed');
});

test('planAudioExtractDownstream: 初次提取时创建新音频节点与连线', () => {
  const plan = planAudioExtractDownstream({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    extractResult: {
      audioPath: '/abs/path/audio.mp3',
      mediaUrl: '/media/audio.mp3',
      previewUrl: '/preview/audio.mp3',
      duration: 15.2,
      format: 'mp3',
      title: '测试视频原声',
    },
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
    ],
    currentEdges: [],
    createNodeId: () => 'audio_new_1',
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'audio_new_1');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 1);

  const node = plan.addNodes[0];
  assert.equal(node.id, 'audio_new_1');
  assert.equal(node.type, 'material');
  assert.equal(node.position.x, 100 + 360 + 120); // 580
  assert.equal(node.position.y, 200); // 默认水平对齐
  assert.equal(node.data.origin, AUDIO_EXTRACT_ORIGIN);
  assert.equal(node.data.materialType, 'audio');
  assert.equal(node.data.sourceVideoNodeId, 'video_1');
  assert.equal(node.data.realPath, '/abs/path/audio.mp3');
  assert.equal(node.data.mediaUrl, '/media/audio.mp3');
  assert.equal(node.data.format, 'mp3');

  const edge = plan.addEdges[0];
  assert.equal(edge.source, 'video_1');
  assert.equal(edge.target, 'audio_new_1');
  assert.equal(edge.sourceHandle, AUDIO_EXTRACT_SOURCE_HANDLE);
  assert.equal(edge.targetHandle, AUDIO_EXTRACT_TARGET_HANDLE);
});

test('planAudioExtractDownstream: 再次提取时也新建独立音频节点', () => {
  const existingAudioNode = {
    id: 'audio_exist',
    type: 'material',
    position: { x: 580, y: 200 },
    data: {
      materialType: 'audio',
      origin: AUDIO_EXTRACT_ORIGIN,
      sourceVideoNodeId: 'video_1',
      realPath: '/old/path.mp3',
    },
  };

  const plan = planAudioExtractDownstream({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    extractResult: {
      audioPath: '/new/path.mp3',
      mediaUrl: '/media/new.mp3',
      duration: 20.0,
      format: 'mp3',
      title: '更新视频原声',
    },
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
      existingAudioNode,
    ],
    currentEdges: [
      {
        id: 'edge_video_1_audio_exist',
        source: 'video_1',
        target: 'audio_exist',
        sourceHandle: 'out',
        targetHandle: 'in',
      },
    ],
    createNodeId: () => 'audio_new_2',
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'create');
  assert.equal(plan.targetNodeId, 'audio_new_2');
  assert.equal(plan.addNodes.length, 1);
  assert.equal(plan.addEdges.length, 1);
  assert.equal(plan.addNodes[0].data.realPath, '/new/path.mp3');
  assert.equal(plan.addNodes[0].data.label, '更新视频原声');
});

test('planAudioExtractDownstream: 当右侧同水平位置已被占用时，智能避让下移 +220', () => {
  const tableNode = {
    id: 'tbl_deconstruct_1',
    type: 'table',
    position: { x: 580, y: 200 }, // 与视频 y 轴一致 (200)
    data: {
      origin: 'video_deconstruct',
      sourceVideoNodeId: 'video_1',
    },
  };

  const plan = planAudioExtractDownstream({
    videoNodeId: 'video_1',
    videoPosition: { x: 100, y: 200 },
    videoNodeWidth: 360,
    extractResult: {
      audioPath: '/abs/path/audio.mp3',
      title: '测试避让原声',
    },
    currentNodes: [
      { id: 'video_1', type: 'material', data: { materialType: 'video' }, position: { x: 100, y: 200 } },
      tableNode,
    ],
    currentEdges: [
      { source: 'video_1', target: 'tbl_deconstruct_1' },
    ],
    createNodeId: () => 'audio_avoid_1',
  });

  assert.ok(plan);
  assert.equal(plan.mode, 'create');
  assert.equal(plan.addNodes[0].position.y, 200 + 220);
});

test('planAudioExtractDownstream: 参数缺失时安全返回 null', () => {
  assert.equal(planAudioExtractDownstream({}), null);
  assert.equal(
    planAudioExtractDownstream({
      videoNodeId: 'v1',
      videoPosition: { x: 0, y: 0 },
      videoNodeWidth: 300,
      extractResult: { audioPath: '' },
      currentNodes: [],
      currentEdges: [],
    }),
    null,
  );
});

test('planAudioExtractSettlement: 持久化项目字段并清除旧路径与脱机标志', () => {
  const sha = 'c'.repeat(64);
  const url = `/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts%2Faudio.mp3&rev=sha256%3A${sha}`;
  const plan = planAudioExtractSettlement({
    targetNodeId: 'audio_durable_1',
    extractResult: {
      audioPath: '/tmp/audio.mp3',
      mediaUrl: url,
      previewUrl: url,
      relativePath: 'artifacts/audio.mp3',
      relPath: 'artifacts/audio.mp3',
      sha256: sha,
      assetId: 'ast_aud_1',
      sizeBytes: 512,
      mimeType: 'audio/mpeg',
      format: 'mp3',
      duration: 3.5,
    },
  });
  const data = plan.nodePatches[0].data;
  assert.equal(data.relativePath, 'artifacts/audio.mp3');
  assert.equal(data.relPath, 'artifacts/audio.mp3');
  assert.equal(data.sha256, sha);
  assert.equal(data.assetId, 'ast_aud_1');
  assert.equal(data.realPath, undefined);
  assert.equal(data.isMissing, false);
  assert.equal(data.isOffline, undefined);
  assert.equal(data.mediaAssets[0].relativePath, 'artifacts/audio.mp3');
});
