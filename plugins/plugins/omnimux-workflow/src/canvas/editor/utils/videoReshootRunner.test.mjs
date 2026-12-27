import assert from 'node:assert/strict';
import test from 'node:test';
import { executeVideoReshootTask } from './videoReshootRunner.ts';

const MOCK_MODEL = {
  modelId: 'live-video-edit',
  label: 'Live Video Edit',
  operationId: 'video_edit',
  routing: { mode: 'gateway', groupId: 'line-1' },
  maxImageRefs: 2,
  maxVideoRefs: 1,
  aspectRatioOptions: [],
  durationOptions: [],
  resolutionOptions: [],
  defaultParams: { resolution: '720p' },
};

test('executeVideoReshootTask creates a direct unsubmitted node for full-range reshoot', async () => {
  const nodes = [
    { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } },
  ];
  const edges = [];
  let selected = null;
  let trimCalled = false;

  const result = await executeVideoReshootTask({
    workspaceId: 'ws_1',
    sourceVideoNodeId: 'vid_1',
    sourceVideoPath: 'assets/a.mp4',
    sourceLabel: '源片',
    sourceNodeWidth: 350,
    durationSeconds: 10,
    startSeconds: 0,
    endSeconds: 10,
    prompt: '换成黄昏灯光',
    model: MOCK_MODEL,
    reshootSuffix: '重拍',
    trimSuffix: '截取',
    trimRunningMessage: '正在截取',
    trimFailedMessage: '截取失败',
    getNodes: () => nodes,
    getEdges: () => edges,
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      return { status: 'allowed' };
    },
    onSelectTarget: (id) => { selected = id; },
    registerTrimTask: () => {},
    releaseTrimTask: () => {},
    trimVideo: async () => {
      trimCalled = true;
      return { ok: false };
    },
    onError: (msg) => assert.fail(`unexpected error: ${msg}`),
  });

  assert.equal(result.ok, true);
  assert.equal(trimCalled, false);
  assert.equal(selected, result.targetNodeId);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].source, 'vid_1');
  const created = nodes.find((n) => n.id === result.targetNodeId);
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.params.operation, 'video_edit');
  assert.equal(created.data.prompt, '换成黄昏灯光');
});

test('executeVideoReshootTask trims first for sub-range and chains reshoot node off trimmed clip', async () => {
  const nodes = [
    { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } },
  ];
  const edges = [];
  let registered = null;
  let released = null;
  let selected = null;
  let trimArgs = null;

  const result = await executeVideoReshootTask({
    workspaceId: 'ws_1',
    sourceVideoNodeId: 'vid_1',
    sourceVideoPath: 'assets/a.mp4',
    sourceLabel: '源片',
    sourceNodeWidth: 350,
    durationSeconds: 10,
    startSeconds: 2,
    endSeconds: 6,
    prompt: '慢动作特写',
    model: MOCK_MODEL,
    reshootSuffix: '重拍',
    trimSuffix: '截取',
    trimRunningMessage: '正在截取',
    trimFailedMessage: '截取失败',
    getNodes: () => nodes,
    getEdges: () => edges,
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      if (m.nodePatches) {
        for (const p of m.nodePatches) {
          const target = nodes.find((n) => n.id === p.nodeId);
          if (target) target.data = { ...target.data, ...p.data };
        }
      }
      return { status: 'allowed' };
    },
    onSelectTarget: (id) => { selected = id; },
    registerTrimTask: (id) => { registered = id; },
    releaseTrimTask: (id) => { released = id; },
    trimVideo: async (_ws, payload) => {
      trimArgs = payload;
      return {
        ok: true,
        body: {
          data: {
            videoPath: 'assets/trimmed.mp4',
            mediaUrl: '/file?rel=assets/trimmed.mp4',
            previewUrl: '/file?rel=assets/trimmed.mp4',
            durationSeconds: 4,
            width: 1280,
            height: 720,
          },
        },
      };
    },
    onError: (msg) => assert.fail(`unexpected error: ${msg}`),
  });

  assert.equal(result.ok, true);
  assert.ok(result.trimNodeId);
  assert.equal(registered, result.trimNodeId);
  assert.equal(released, result.trimNodeId);
  assert.equal(trimArgs.startSeconds, 2);
  assert.equal(trimArgs.endSeconds, 6);
  assert.equal(selected, result.targetNodeId);
  assert.equal(edges.length, 2);
  assert.equal(edges[0].source, 'vid_1');
  assert.equal(edges[0].target, result.trimNodeId);
  assert.equal(edges[1].source, result.trimNodeId);
  assert.equal(edges[1].target, result.targetNodeId);
  const trimNode = nodes.find((n) => n.id === result.trimNodeId);
  assert.equal(trimNode.data.executionStatus, 'completed');
});

test('executeVideoReshootTask aborts cleanly when workspace switches during sub-range trim', async () => {
  let liveWs = 'ws_1';
  const nodes = [
    { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } },
  ];
  const edges = [];
  let errorCalled = false;

  const result = await executeVideoReshootTask({
    workspaceId: 'ws_1',
    sourceVideoNodeId: 'vid_1',
    sourceVideoPath: 'assets/a.mp4',
    sourceNodeWidth: 350,
    durationSeconds: 10,
    startSeconds: 1,
    endSeconds: 4,
    prompt: '',
    model: MOCK_MODEL,
    reshootSuffix: '重拍',
    trimSuffix: '截取',
    trimRunningMessage: '正在截取',
    trimFailedMessage: '截取失败',
    getNodes: () => nodes,
    getEdges: () => edges,
    getLiveWorkspaceId: () => liveWs,
    applyMutation: (m) => {
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      return { status: 'allowed' };
    },
    onSelectTarget: () => {},
    registerTrimTask: () => {},
    releaseTrimTask: () => {},
    trimVideo: async () => {
      liveWs = 'ws_2';
      return { ok: true, body: { data: { videoPath: 'x', mediaUrl: 'x', previewUrl: 'x' } } };
    },
    onError: () => { errorCalled = true; },
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'aborted');
  assert.equal(errorCalled, false);
  assert.equal(edges.length, 1, 'must not spawn reshoot node after workspace switch');
});

test('executeVideoReshootTask settles trimNode independently when reshoot mutation is blocked', async () => {
  const nodes = [
    { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } },
  ];
  const edges = [];
  const errors = [];

  const result = await executeVideoReshootTask({
    workspaceId: 'ws_1',
    sourceVideoNodeId: 'vid_1',
    sourceVideoPath: 'assets/a.mp4',
    sourceNodeWidth: 350,
    durationSeconds: 12,
    startSeconds: 1,
    endSeconds: 5,
    prompt: '微调光线',
    model: MOCK_MODEL,
    reshootSuffix: '重拍',
    trimSuffix: '截取',
    trimRunningMessage: '正在截取',
    trimFailedMessage: '截取失败',
    reshootFailedMessage: '创建重拍节点失败',
    getNodes: () => nodes,
    getEdges: () => edges,
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.addNodes && m.addNodes.some((n) => n.data?.origin === 'video_reshoot')) {
        return { status: 'rejected' };
      }
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      if (m.nodePatches) {
        for (const p of m.nodePatches) {
          const target = nodes.find((n) => n.id === p.nodeId);
          if (target) target.data = { ...target.data, ...p.data };
        }
      }
      return { status: 'allowed' };
    },
    onSelectTarget: () => {},
    registerTrimTask: () => {},
    releaseTrimTask: () => {},
    trimVideo: async () => ({
      ok: true,
      body: { data: { videoPath: 'assets/t.mp4', mediaUrl: '/file?rel=assets/t.mp4', previewUrl: '/file?rel=assets/t.mp4', durationSeconds: 4 } },
    }),
    onError: (msg) => errors.push(msg),
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'mutation-blocked');
  assert.deepEqual(errors, ['创建重拍节点失败']);
  const trimNode = nodes.find((n) => n.id === result.trimNodeId);
  assert.equal(trimNode.data.executionStatus, 'completed');
});

test('executeVideoReshootTask skips patch and error toast when trimNode is deleted before rejection', async () => {
  const nodes = [
    { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } },
  ];
  const edges = [];
  let patchCalls = 0;
  let errorCalled = false;

  const result = await executeVideoReshootTask({
    workspaceId: 'ws_1',
    sourceVideoNodeId: 'vid_1',
    sourceVideoPath: 'assets/a.mp4',
    sourceNodeWidth: 350,
    durationSeconds: 10,
    startSeconds: 1,
    endSeconds: 4,
    prompt: '',
    model: MOCK_MODEL,
    reshootSuffix: '重拍',
    trimSuffix: '截取',
    trimRunningMessage: '正在截取',
    trimFailedMessage: '截取失败',
    getNodes: () => nodes,
    getEdges: () => edges,
    getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.nodePatches?.length) patchCalls += 1;
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      return { status: 'allowed' };
    },
    onSelectTarget: () => {},
    registerTrimTask: () => {},
    releaseTrimTask: () => {},
    trimVideo: async () => {
      nodes.length = 1; // simulate deleting trimNode mid-flight
      throw new Error('network down');
    },
    onError: () => { errorCalled = true; },
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'trim-node-deleted');
  assert.equal(patchCalls, 0);
  assert.equal(errorCalled, false);
});
