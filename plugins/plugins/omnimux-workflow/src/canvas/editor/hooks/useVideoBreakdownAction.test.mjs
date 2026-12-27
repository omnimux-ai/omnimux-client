import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearDerivedTaskActivity,
  isDerivedTargetStillActive,
  isDerivedTaskActive,
} from '../utils/derivedTaskActivity.ts';
import {
  VIDEO_FRAME_BREAKDOWN_ORIGIN,
  planVideoBreakdownProvisioning,
} from '../utils/planVideoBreakdownDownstream.ts';
import {
  executeVideoBreakdownTask,
  resolveBreakdownRetryContext,
} from '../utils/videoBreakdownRunner.ts';

test('executeVideoBreakdownTask settles cleanly when source video node is deleted mid-flight', async () => {
  clearDerivedTaskActivity();
  let nodes = [
    { id: 'v1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'video', __workspaceId: 'ws_1' } },
  ];
  const patches = [];
  const refreshed = [];
  let resolveReq;
  const reqPromise = new Promise((resolve) => { resolveReq = resolve; });

  const provision = planVideoBreakdownProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    dimensions: ['shots', 'music'],
    currentNodes: nodes,
    currentEdges: [],
    createNodeId: () => 'tbl_brk_1',
  });

  const runPromise = executeVideoBreakdownTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    dimensions: ['shots', 'music'],
    nodeLabel: '逐帧拉片',
    locale: 'zh',
    provision,
    fallbackError: '拉片失败',
    applyCanvasInputMutation: (m) => {
      if (Array.isArray(m.addNodes)) nodes = [...nodes, ...m.addNodes];
      if (Array.isArray(m.nodePatches)) patches.push(...m.nodePatches);
      return { status: 'allowed' };
    },
    onRefreshTable: (ws, id) => refreshed.push(`${ws}:${id}`),
    isTargetActive: (wsId, targetId) =>
      isDerivedTargetStillActive({ workspaceId: wsId, targetNodeId: targetId, currentWorkspaceId: 'ws_1', currentNodes: nodes }),
    requestBreakdown: () => reqPromise,
    onError: () => {},
  });

  nodes = nodes.filter((n) => n.id !== 'v1');
  resolveReq({
    ok: true,
    body: {
      data: { tableId: 'tbl_brk_1', tablePath: 'tables/tbl_brk_1.htable', rowCount: 4, columnCount: 6, dimensions: ['shots', 'music'] },
    },
  });

  assert.equal(await runPromise, true);
  assert.deepEqual(refreshed, ['ws_1:tbl_brk_1']);
  assert.equal(patches.at(-1).data.status, 'ready');
  assert.equal(isDerivedTaskActive(VIDEO_FRAME_BREAKDOWN_ORIGIN, 'tbl_brk_1'), false);
});

test('executeVideoBreakdownTask aborts on workspace switch and rejects cleanly on blocked provision', async () => {
  clearDerivedTaskActivity();
  let ws = 'ws_1';
  let nodes = [];
  let listener = null;
  let aborted = false;
  let resolveReq;
  const reqPromise = new Promise((resolve) => { resolveReq = resolve; });

  const provision = planVideoBreakdownProvisioning({
    videoNodeId: 'v1',
    videoPosition: { x: 0, y: 0 },
    videoNodeWidth: 350,
    dimensions: ['motion'],
    currentNodes: nodes,
    currentEdges: [],
    createNodeId: () => 'tbl_brk_abort',
  });

  const runPromise = executeVideoBreakdownTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    dimensions: ['motion'],
    nodeLabel: '逐帧拉片',
    locale: 'zh',
    provision,
    fallbackError: '拉片失败',
    applyCanvasInputMutation: (m) => {
      if (Array.isArray(m.addNodes)) nodes = [...nodes, ...m.addNodes];
      return { status: 'allowed' };
    },
    isTargetActive: (wsId, targetId) =>
      isDerivedTargetStillActive({ workspaceId: wsId, targetNodeId: targetId, currentWorkspaceId: ws, currentNodes: nodes }),
    subscribeNodes: (fn) => { listener = fn; return () => { listener = null; }; },
    requestBreakdown: (_ws, _p, opts) => {
      opts.signal.addEventListener('abort', () => { aborted = true; });
      return reqPromise;
    },
    onError: () => {},
  });

  ws = 'ws_2';
  listener?.();
  assert.equal(aborted, true);
  resolveReq({ ok: true, body: { data: { tableId: 'tbl_brk_abort', tablePath: 'x', rowCount: 1, columnCount: 4 } } });
  assert.equal(await runPromise, false);
  assert.equal(isDerivedTaskActive(VIDEO_FRAME_BREAKDOWN_ORIGIN, 'tbl_brk_abort'), false);

  const errors = [];
  assert.equal(await executeVideoBreakdownTask({
    workspaceId: 'ws_1',
    sourceNodeId: 'v1',
    videoPath: 'clip.mp4',
    dimensions: ['shots'],
    nodeLabel: '逐帧拉片',
    locale: 'zh',
    provision,
    fallbackError: '拉片失败',
    applyCanvasInputMutation: () => ({ status: 'rejected' }),
    isTargetActive: () => true,
    requestBreakdown: async () => ({ ok: true, body: {} }),
    onError: (msg) => errors.push(msg),
  }), false);
  assert.deepEqual(errors, ['拉片失败']);
});

test('resolveBreakdownRetryContext fails closed on null live workspace and prevents self-loop sourceVideoNodeId', () => {
  assert.equal(
    resolveBreakdownRetryContext({
      nodeId: 'tbl_1',
      nodeData: { __workspaceId: 'ws_stale', sourceVideoNodeId: 'v1' },
      edges: [],
      fallbackWorkspaceId: 'ws_fallback',
      getCanvasWorkspaceId: () => null,
    }),
    null,
  );

  const selfRef = resolveBreakdownRetryContext({
    nodeId: 'tbl_1',
    nodeData: { sourceVideoNodeId: 'tbl_1' },
    edges: [{ source: 'tbl_1', target: 'tbl_1' }],
    getCanvasWorkspaceId: () => 'ws_live',
  });
  assert.deepEqual(selfRef, { workspaceId: 'ws_live', sourceVideoNodeId: '' });

  const recovered = resolveBreakdownRetryContext({
    nodeId: 'tbl_1',
    nodeData: {},
    edges: [{ source: 'vid_src', target: 'tbl_1' }],
    getCanvasWorkspaceId: () => 'ws_live',
  });
  assert.deepEqual(recovered, { workspaceId: 'ws_live', sourceVideoNodeId: 'vid_src' });
});
