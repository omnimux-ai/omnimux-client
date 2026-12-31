import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const bundle = await build({
  stdin: {
    contents: [
      "export { createExecutionManager } from './ExecutionManager.ts';",
      "export { ExecutionStatus, NodeStatus } from './ExecutionContext.ts';",
      "export { saveExecutionRecord } from './executionStore.ts';",
      "export { persistExecutionNodeOutcomesToWorkspace } from './executionCanvasWriteback.ts';",
      "export { createExecutionRoutes } from '../routes/executionRoutes.ts';",
    ].join('\n'),
    resolveDir: here,
    sourcefile: 'writeback-bundle.ts',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
});
const req = createRequire(import.meta.url);
const mod = { exports: {} };
vm.runInThisContext(`(function(require, module, exports) {\n${bundle.outputFiles.at(0).text}\n})`)(req, mod, mod.exports);
const {
  createExecutionManager,
  ExecutionStatus,
  NodeStatus,
  saveExecutionRecord,
  persistExecutionNodeOutcomesToWorkspace,
  createExecutionRoutes,
} = mod.exports;

function makeTempDirs(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-exec-writeback-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    workspacesDir: join(root, 'workspaces'),
    executionsDir: join(root, 'executions'),
    mediaDir: join(root, 'media'),
  };
}

function makeFakeGateway(behaviorMap) {
  return {
    mode: 'mock',
    capabilities: async () => ({ source: 'static-stub', defaults: {}, text: [], image: [], video: [], audio: [], models: [] }),
    submit: async () => ({ taskId: 'stub-task', mode: 'stub' }),
    awaitTask: async () => ({ status: 'completed', text: 'ok' }),
    behaviorMap,
  };
}

function makeFakeEntry(params) {
  const { id, workspaceId, createdAt, startedAt, nodeIds } = params;
  const nodeStates = new Map();
  for (const nodeId of nodeIds) {
    nodeStates.set(nodeId, { status: NodeStatus.RUNNING, startedAt: startedAt ?? 1000, completedAt: null, error: null });
  }
  return {
    context: {
      id,
      workflowId: workspaceId,
      startedAt: startedAt ?? 1000,
      nodeStates,
    },
    nodes: nodeIds.map((nodeId) => ({ id: nodeId, type: 'material', data: { materialType: 'image' } })),
    createdAt,
  };
}

function nodeDataOf(store, workspaceId, nodeId) {
  const found = store.get(workspaceId).nodes.find((node) => node.id === nodeId);
  return found ? found.data : undefined;
}

function waitForStatus(manager, executionId, expected, timeoutMs = 4000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const snap = manager.getSnapshot(executionId);
      if (snap && expected.has(snap.status)) {
        resolve(snap);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out waiting for execution ${executionId}, last=${snap?.status}`));
        return;
      }
      setTimeout(tick, 15);
    };
    tick();
  });
}

test('node_complete writes image and text outcomes directly into WorkspaceStore with zero SSE subscribers', async (t) => {
  const dirs = makeTempDirs(t);
  const store = createWorkspaceStore({ workspacesDir: dirs.workspacesDir });
  const ws = store.create('Canvas', 'ws_writeback_complete');
  const digest = 'a'.repeat(64);
  store.save(ws.id, {
    expectedVersion: 0,
    nodes: [
      {
        id: 'n_img',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'image',
          nodeKind: 'generate',
          prompt: 'portrait',
          params: { model: 'img-model' },
          executionStatus: 'running',
          executionProgress: 40,
          executionProgressMessage: '生成中…',
          executionPreviewUrl: 'https://example.invalid/preview.png',
        },
      },
      {
        id: 'n_txt',
        type: 'material',
        position: { x: 100, y: 0 },
        data: {
          materialType: 'text',
          nodeKind: 'generate',
          prompt: 'say hi',
          params: { model: 'txt-model' },
          executionStatus: 'running',
          executionProgress: 20,
        },
      },
    ],
  });

  const gateway = {
    mode: 'mock',
    capabilities: async () => ({
      source: 'static-stub',
      defaults: { image: 'img-model', text: 'txt-model' },
      image: [{ id: 'img-model', label: 'Img' }],
      text: [{ id: 'txt-model', label: 'Txt' }],
      video: [],
      audio: [],
      models: [
        { id: 'img-model', label: 'Img', operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' }, inputs: [] }] },
        { id: 'txt-model', label: 'Txt', operations: [{ id: 'text_generate', listed: true, output: { type: 'text' }, inputs: [] }] },
      ],
    }),
    submit: async (req) => ({ taskId: req.capability === 'text' ? 't_txt' : 't_img', mode: 'stub' }),
    awaitTask: async (taskId) => (
      taskId === 't_txt'
        ? { status: 'completed', text: 'hello canvas' }
        : { status: 'completed', url: '/tmp/out.png' }
    ),
  };

  const manager = createExecutionManager({
    executionsDir: dirs.executionsDir,
    gateway,
    workspaceStore: store,
    mediaDir: dirs.mediaDir,
    persistGenerated: async () => ({
      url: `/omnimux-workflow/api/workspaces/${ws.id}/file?rel=artifacts%2Fout.png&rev=sha256%3A${digest}`,
      relativePath: 'artifacts/out.png',
      relPath: 'artifacts/out.png',
      sha256: digest,
      assetId: 'ast_out',
      mimeType: 'image/png',
      sizeBytes: 2048,
    }),
  });
  t.after(() => manager.disposeAll());

  const entry = manager.createExecution({
    workspaceId: ws.id,
    nodes: store.get(ws.id).nodes,
    edges: [],
    maxParallel: 2,
  });

  const snap = await waitForStatus(manager, entry.context.id, new Set([ExecutionStatus.COMPLETED]));
  assert.equal(snap.status, ExecutionStatus.COMPLETED);

  const imgData = nodeDataOf(store, ws.id, 'n_img');
  assert.equal(imgData.executionStatus, 'completed');
  assert.equal(imgData.lastExecutionId, entry.context.id);
  assert.equal(imgData.taskId, 'exec-' + entry.context.id);
  assert.equal(imgData.executionProgress, undefined);
  assert.equal(imgData.executionProgressMessage, undefined);
  assert.equal(imgData.executionPreviewUrl, undefined);
  assert.equal(imgData.mediaUrl, `/omnimux-workflow/api/workspaces/${ws.id}/file?rel=artifacts%2Fout.png&rev=sha256%3A${digest}`);
  assert.equal(imgData.relativePath, 'artifacts/out.png');
  assert.equal(imgData.assetId, 'ast_out');
  assert.equal(Array.isArray(imgData.mediaAssets), true);
  assert.equal(imgData.mediaAssets.length, 1);

  const txtData = nodeDataOf(store, ws.id, 'n_txt');
  assert.equal(txtData.executionStatus, 'completed');
  assert.equal(txtData.lastExecutionId, entry.context.id);
  assert.equal(txtData.taskId, 'exec-' + entry.context.id);
  assert.equal(txtData.generatedContent, 'hello canvas');
  assert.equal(txtData.executionProgress, undefined);
});

test('node_error and run-level execution_error persist error without clobbering prior taskId', async (t) => {
  const dirs = makeTempDirs(t);
  const store = createWorkspaceStore({ workspacesDir: dirs.workspacesDir });
  const ws = store.create('Canvas', 'ws_writeback_error');
  store.save(ws.id, {
    expectedVersion: 0,
    nodes: [
      {
        id: 'n_fail',
        type: 'material',
        position: { x: 0, y: 0 },
        data: {
          materialType: 'text',
          nodeKind: 'generate',
          prompt: 'boom',
          params: { model: 'txt-model' },
          taskId: 'exec-previous-ok',
          executionStatus: 'running',
          executionProgress: 40,
        },
      },
    ],
  });

  const gateway = {
    mode: 'mock',
    capabilities: async () => ({
      source: 'static-stub',
      defaults: { text: 'txt-model' },
      image: [],
      text: [{ id: 'txt-model', label: 'Txt' }],
      video: [],
      audio: [],
      models: [{ id: 'txt-model', label: 'Txt', operations: [{ id: 'text_generate', listed: true, output: { type: 'text' }, inputs: [] }] }],
    }),
    submit: async () => ({ taskId: 't_err', mode: 'stub' }),
    awaitTask: async () => { throw new Error('upstream exploded'); },
  };

  const manager = createExecutionManager({
    executionsDir: dirs.executionsDir,
    gateway,
    workspaceStore: store,
    mediaDir: dirs.mediaDir,
  });
  t.after(() => manager.disposeAll());

  const entry = manager.createExecution({
    workspaceId: ws.id,
    nodes: store.get(ws.id).nodes,
    edges: [],
  });
  await waitForStatus(manager, entry.context.id, new Set([ExecutionStatus.ERROR]));
  const versionAfterRun = store.get(ws.id).version;

  const failData = nodeDataOf(store, ws.id, 'n_fail');
  assert.equal(failData.executionStatus, 'error');
  assert.equal(failData.executionError, 'upstream exploded');
  assert.equal(failData.lastExecutionId, entry.context.id);
  assert.equal(failData.taskId, 'exec-previous-ok');
  assert.equal(failData.executionProgress, undefined);

  // Calling writeback again with the same error is a no-op (no extra version bump).
  const dup = persistExecutionNodeOutcomesToWorkspace(
    { workspaceStore: store, executionsDir: dirs.executionsDir, entries: new Map() },
    makeFakeEntry({ id: entry.context.id, workspaceId: ws.id, createdAt: entry.createdAt, startedAt: entry.context.startedAt, nodeIds: ['n_fail'] }),
    [{ nodeId: 'n_fail', status: 'error', error: 'upstream exploded' }],
  );
  assert.equal(dup, null);
  assert.equal(store.get(ws.id).version, versionAfterRun);
});

test('writeback skips deleted nodes and stale older runs while keeping newer run intact', (t) => {
  const dirs = makeTempDirs(t);
  const store = createWorkspaceStore({ workspacesDir: dirs.workspacesDir });
  const ws = store.create('Canvas', 'ws_writeback_guards');
  store.save(ws.id, {
    expectedVersion: 0,
    nodes: [
      { id: 'n_keep', type: 'material', position: { x: 0, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_new' } },
    ],
  });

  const older = makeFakeEntry({
    id: 'exec_old',
    workspaceId: ws.id,
    createdAt: '2026-12-31T01:00:00.000Z',
    startedAt: 1000,
    nodeIds: ['n_keep', 'n_deleted'],
  });
  const newer = makeFakeEntry({
    id: 'exec_new',
    workspaceId: ws.id,
    createdAt: '2026-12-31T02:00:00.000Z',
    startedAt: 2000,
    nodeIds: ['n_keep'],
  });
  const entries = new Map([
    ['exec_old', older],
    ['exec_new', newer],
  ]);

  const versionBefore = store.get(ws.id).version;
  const result = persistExecutionNodeOutcomesToWorkspace(
    { workspaceStore: store, executionsDir: dirs.executionsDir, entries },
    older,
    [
      { nodeId: 'n_keep', status: 'completed', output: { text: 'stale output' } },
      { nodeId: 'n_deleted', status: 'completed', output: { text: 'ghost output' } },
    ],
  );
  assert.equal(result, null);
  assert.equal(store.get(ws.id).version, versionBefore);
  assert.equal(store.get(ws.id).nodes.length, 1);
  assert.equal(nodeDataOf(store, ws.id, 'n_keep').lastExecutionId, 'exec_new');
  assert.equal(nodeDataOf(store, ws.id, 'n_keep').generatedContent, undefined);

  // Also test persisted guard when newer entry is only on disk.
  saveExecutionRecord(dirs.executionsDir, {
    schemaVersion: 1,
    id: 'exec_new',
    workspaceId: ws.id,
    status: ExecutionStatus.COMPLETED,
    createdAt: '2026-12-31T02:00:00.000Z',
    startedAt: 2000,
    completedAt: 3000,
    error: null,
    totalNodes: 1,
    completedNodes: 1,
    variables: {},
    nodeStates: { n_keep: { status: NodeStatus.COMPLETED, startedAt: 2000, completedAt: 3000, error: null } },
    nodeOutputs: { n_keep: { text: 'new output' } },
    mediaAssets: {},
    breakpoints: [],
    maxParallel: 1,
    nodes: [{ id: 'n_keep', type: 'material', data: {} }],
    edges: [],
    progress: { total: 1, completed: 1, percentage: 100 },
    eventLog: [],
  });

  const staleAfterRestart = persistExecutionNodeOutcomesToWorkspace(
    { workspaceStore: store, executionsDir: dirs.executionsDir, entries: new Map() },
    older,
    [{ nodeId: 'n_keep', status: 'completed', output: { text: 'stale after restart' } }],
  );
  assert.equal(staleAfterRestart, null);
  assert.equal(nodeDataOf(store, ws.id, 'n_keep').lastExecutionId, 'exec_new');
});

test('resolveLatestNodeOutcomes and GET /executions?nodeIds=... return disk outcomes after restart and isolate workspaces', async (t) => {
  const dirs = makeTempDirs(t);
  const store = createWorkspaceStore({ workspacesDir: dirs.workspacesDir });
  const wsA = store.create('Workspace A', 'ws_outcomes_a');
  const wsB = store.create('Workspace B', 'ws_outcomes_b');
  store.save(wsA.id, {
    expectedVersion: 0,
    nodes: [
      { id: 'n_done', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', nodeKind: 'generate', prompt: 'hi', params: { model: 'txt-model' } } },
      { id: 'n_err', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', nodeKind: 'generate', prompt: 'bad', params: { model: 'txt-model' } } },
    ],
  });

  saveExecutionRecord(dirs.executionsDir, {
    schemaVersion: 1,
    id: 'exec_a_old',
    workspaceId: wsA.id,
    status: ExecutionStatus.COMPLETED,
    createdAt: '2026-12-31T01:00:00.000Z',
    startedAt: 1000,
    completedAt: 2000,
    error: null,
    totalNodes: 1,
    completedNodes: 1,
    variables: {},
    nodeStates: { n_done: { status: NodeStatus.COMPLETED, startedAt: 1000, completedAt: 2000, error: null } },
    nodeOutputs: { n_done: { text: 'old-result' } },
    mediaAssets: {},
    breakpoints: [],
    maxParallel: 1,
    nodes: [{ id: 'n_done', type: 'material', data: {} }],
    edges: [],
    progress: { total: 1, completed: 1, percentage: 100 },
    eventLog: [],
  });
  saveExecutionRecord(dirs.executionsDir, {
    schemaVersion: 1,
    id: 'exec_a_new',
    workspaceId: wsA.id,
    status: ExecutionStatus.COMPLETED,
    createdAt: '2026-12-31T03:00:00.000Z',
    startedAt: 3000,
    completedAt: 4000,
    error: null,
    totalNodes: 1,
    completedNodes: 1,
    variables: {},
    nodeStates: { n_done: { status: NodeStatus.COMPLETED, startedAt: 3000, completedAt: 4000, error: null } },
    nodeOutputs: { n_done: { text: 'new-result' } },
    mediaAssets: {},
    breakpoints: [],
    maxParallel: 1,
    nodes: [{ id: 'n_done', type: 'material', data: {} }],
    edges: [],
    progress: { total: 1, completed: 1, percentage: 100 },
    eventLog: [],
  });
  saveExecutionRecord(dirs.executionsDir, {
    schemaVersion: 1,
    id: 'exec_a_err',
    workspaceId: wsA.id,
    status: ExecutionStatus.ERROR,
    createdAt: '2026-12-31T04:00:00.000Z',
    startedAt: 5000,
    completedAt: 6000,
    error: 'failed upstream',
    totalNodes: 1,
    completedNodes: 0,
    variables: {},
    nodeStates: { n_err: { status: NodeStatus.ERROR, startedAt: 5000, completedAt: 6000, error: 'failed upstream' } },
    nodeOutputs: {},
    mediaAssets: {},
    breakpoints: [],
    maxParallel: 1,
    nodes: [{ id: 'n_err', type: 'material', data: {} }],
    edges: [],
    progress: { total: 1, completed: 0, percentage: 0 },
    eventLog: [],
  });
  saveExecutionRecord(dirs.executionsDir, {
    schemaVersion: 1,
    id: 'exec_b_other',
    workspaceId: wsB.id,
    status: ExecutionStatus.COMPLETED,
    createdAt: '2026-12-31T05:00:00.000Z',
    startedAt: 7000,
    completedAt: 8000,
    error: null,
    totalNodes: 1,
    completedNodes: 1,
    variables: {},
    nodeStates: { n_done: { status: NodeStatus.COMPLETED, startedAt: 7000, completedAt: 8000, error: null } },
    nodeOutputs: { n_done: { text: 'wrong-workspace' } },
    mediaAssets: {},
    breakpoints: [],
    maxParallel: 1,
    nodes: [{ id: 'n_done', type: 'material', data: {} }],
    edges: [],
    progress: { total: 1, completed: 1, percentage: 100 },
    eventLog: [],
  });

  // Fresh manager simulates Host restart (empty in-memory entries).
  const restarted = createExecutionManager({
    executionsDir: dirs.executionsDir,
    gateway: makeFakeGateway(),
    workspaceStore: store,
    mediaDir: dirs.mediaDir,
  });
  t.after(() => restarted.disposeAll());

  assert.equal(restarted.listExecutions(wsA.id).length, 0);

  const routes = createExecutionRoutes({ store, executionManager: restarted });
  const plainRes = await routes.tryHandle('GET', `/omnimux-workflow/api/workspaces/${wsA.id}/executions`, {
    method: 'GET',
    url: `/omnimux-workflow/api/workspaces/${wsA.id}/executions`,
  });
  assert.equal(plainRes.status, 200);
  assert.equal(Object.hasOwn(plainRes.body, 'nodeOutcomes'), false);

  const outcomeRes = await routes.tryHandle('GET', `/omnimux-workflow/api/workspaces/${wsA.id}/executions`, {
    method: 'GET',
    url: `/omnimux-workflow/api/workspaces/${wsA.id}/executions?nodeIds=n_done,n_err`,
  });
  assert.equal(outcomeRes.status, 200);
  const outcomes = outcomeRes.body.nodeOutcomes;
  assert.equal(outcomes.n_done.executionId, 'exec_a_new');
  assert.equal(outcomes.n_done.nodeStatus, 'completed');
  assert.equal(outcomes.n_done.output.text, 'new-result');
  assert.equal(outcomes.n_err.executionId, 'exec_a_err');
  assert.equal(outcomes.n_err.nodeStatus, 'error');
  assert.equal(outcomes.n_err.error, 'failed upstream');
});
