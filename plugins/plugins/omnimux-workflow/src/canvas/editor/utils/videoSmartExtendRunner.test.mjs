import assert from 'node:assert/strict';
import test from 'node:test';
import { executeVideoSmartExtendTask } from './videoSmartExtendRunner.ts';

const EXT_MODEL = {
  modelId: 'live-extend',
  label: 'Live Extend',
  operationId: 'video_extend',
  routing: { mode: 'gateway', groupId: 'line-ext' },
  maxImageRefs: 0,
  maxVideoRefs: 1,
  aspectRatioOptions: [],
  durationOptions: [],
  resolutionOptions: [],
  defaultParams: { duration: 5 },
};

test('executeVideoSmartExtendTask handles full-range direct edge without trim', async () => {
  const nodes = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } }];
  const edges = [];
  let trimCalled = false;
  let selected = null;
  const res = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 0, endSeconds: 10, prompt: '继续向右摇镜', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '续写失败',
    getNodes: () => nodes, getEdges: () => edges, getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => { if (m.addNodes) nodes.push(...m.addNodes); if (m.addEdges) edges.push(...m.addEdges); return { status: 'allowed' }; },
    onSelectTarget: (id) => { selected = id; }, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => { trimCalled = true; return { ok: false }; },
    onError: (msg) => assert.fail(msg),
  });
  assert.equal(res.ok, true);
  assert.equal(trimCalled, false);
  assert.equal(selected, res.targetNodeId);
  assert.equal(edges[0].source, 'vid_1');
});

test('executeVideoSmartExtendTask trims prefix independently before chaining video_extend and survives blocked extend', async () => {
  const nodes = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } }];
  const edges = [];
  const errors = [];
  const res = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 4, endSeconds: 10, prompt: '', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '创建续写节点失败',
    getNodes: () => nodes, getEdges: () => edges, getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.addNodes?.some((n) => n.data?.origin === 'video_smart_extend')) return { status: 'rejected' };
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      if (m.nodePatches) for (const p of m.nodePatches) { const t = nodes.find((n) => n.id === p.nodeId); if (t) t.data = { ...t.data, ...p.data }; }
      return { status: 'allowed' };
    },
    onSelectTarget: () => {}, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => ({ ok: true, body: { data: { videoPath: 'p.mp4', mediaUrl: '/p.mp4', previewUrl: '/p.mp4', durationSeconds: 6 } } }),
    onError: (msg) => errors.push(msg),
  });
  assert.equal(res.ok, false);
  assert.deepEqual(errors, ['创建续写节点失败']);
  assert.equal(nodes.find((n) => n.id === res.trimNodeId).data.executionStatus, 'completed');
});

test('executeVideoSmartExtendTask guards workspace switch and deleted trimNode on catch', async () => {
  let liveWs = 'ws_1';
  const nodes = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } }];
  let errCount = 0;
  const aborted = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 2, endSeconds: 8, prompt: '', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '续写失败',
    getNodes: () => nodes, getEdges: () => [], getLiveWorkspaceId: () => liveWs,
    applyMutation: (m) => { if (m.addNodes) nodes.push(...m.addNodes); return { status: 'allowed' }; },
    onSelectTarget: () => {}, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => { liveWs = 'ws_2'; return { ok: true, body: { data: { videoPath: 'p', mediaUrl: 'p', previewUrl: 'p' } } }; },
    onError: () => { errCount += 1; },
  });
  assert.equal(aborted.error, 'aborted');
  assert.equal(errCount, 0);

  liveWs = 'ws_1';
  nodes.length = 1;
  const deleted = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 2, endSeconds: 8, prompt: '', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '续写失败',
    getNodes: () => nodes, getEdges: () => [], getLiveWorkspaceId: () => liveWs,
    applyMutation: (m) => { if (m.addNodes) nodes.push(...m.addNodes); return { status: 'allowed' }; },
    onSelectTarget: () => {}, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => { nodes.length = 1; throw new Error('boom'); },
    onError: () => { errCount += 1; },
  });
  assert.equal(deleted.error, 'trim-node-deleted');
  assert.equal(errCount, 0);
});

test('executeVideoSmartExtendTask rejects missing videoPath and blocked trim settlement', async () => {
  const nodes = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } }];
  const edges = [];
  const errors = [];
  const missingPath = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 1, endSeconds: 5, prompt: '', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '续写失败',
    getNodes: () => nodes, getEdges: () => edges, getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.addNodes) nodes.push(...m.addNodes);
      if (m.addEdges) edges.push(...m.addEdges);
      if (m.nodePatches) for (const p of m.nodePatches) { const t = nodes.find((n) => n.id === p.nodeId); if (t) t.data = { ...t.data, ...p.data }; }
      return { status: 'allowed' };
    },
    onSelectTarget: () => {}, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => ({ ok: true, body: { data: { videoPath: '', mediaUrl: '', previewUrl: '' } } }),
    onError: (msg) => errors.push(msg),
  });
  assert.equal(missingPath.ok, false);
  assert.equal(nodes.some((n) => n.data?.origin === 'video_smart_extend'), false);
  assert.deepEqual(errors, ['截取失败']);

  const nodes2 = [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { label: '源片' } }];
  const blockedSettle = await executeVideoSmartExtendTask({
    workspaceId: 'ws_1', sourceVideoNodeId: 'vid_1', sourceVideoPath: 'a.mp4', sourceNodeWidth: 350,
    durationSeconds: 10, startSeconds: 1, endSeconds: 5, prompt: '', model: EXT_MODEL,
    extendSuffix: '续写', trimSuffix: '截取', trimRunningMessage: '截取中', trimFailedMessage: '截取失败', extendFailedMessage: '续写失败',
    getNodes: () => nodes2, getEdges: () => [], getLiveWorkspaceId: () => 'ws_1',
    applyMutation: (m) => {
      if (m.nodePatches?.length) return { status: 'rejected' };
      if (m.addNodes) nodes2.push(...m.addNodes);
      return { status: 'allowed' };
    },
    onSelectTarget: () => {}, registerTrimTask: () => {}, releaseTrimTask: () => {},
    trimVideo: async () => ({ ok: true, body: { data: { videoPath: 'p.mp4', mediaUrl: '/p.mp4', previewUrl: '/p.mp4' } } }),
    onError: () => {},
  });
  assert.equal(blockedSettle.error, 'settlement-blocked');
  assert.equal(nodes2.some((n) => n.data?.origin === 'video_smart_extend'), false);
});
