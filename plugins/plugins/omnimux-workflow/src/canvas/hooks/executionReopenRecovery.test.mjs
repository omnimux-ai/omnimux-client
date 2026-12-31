import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { JSDOM } = createRequire(new URL('../../../omnimux/package.json', import.meta.url))('jsdom');
const here = fileURLToPath(new URL('.', import.meta.url));
const bundle = await build({
  stdin: {
    contents: [
      "export { useExecutionController, reconcileReloadNodeOutcomes } from './useExecutionController.ts';",
      "export { useCanvasStore } from '../store/canvasStore.ts';",
      "export { useExecutionStore } from '../store/executionStore.ts';",
      "export { act, createElement } from 'react';",
      "export { createRoot } from 'react-dom/client';",
    ].join('\n'),
    resolveDir: here,
    sourcefile: 'reopen-runtime.ts',
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'reopenApi',
  platform: 'browser',
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{
    name: 'mock-api-client',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /\/bridge\/apiClient$/ }, ({ path }) => ({ path, namespace: 'mock-api' }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'mock-api' }, () => ({
        contents: [
          'export const createExecution = (workspaceId, payload) => globalThis.__testApi.createExecution(workspaceId, payload);',
          'export const listExecutions = (workspaceId, opts) => globalThis.__testApi.listExecutions(workspaceId, opts);',
          'export const getExecution = (workspaceId, executionId) => globalThis.__testApi.getExecution(workspaceId, executionId);',
          'export const fetchGenerationPreferences = async () => ({ ok: true, body: {} });',
          'export const saveGenerationPreference = async () => ({ ok: true, body: {} });',
        ].join('\n'),
      }));
    },
  }],
});

function createRuntime(apiHandlers) {
  const closedStreams = [];
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only' });
  window.IS_REACT_ACT_ENVIRONMENT = true;

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
    }
    addEventListener() {}
    close() {
      this.closed = true;
      closedStreams.push(this.url);
    }
  }

  const sandbox = {
    IS_REACT_ACT_ENVIRONMENT: true,
    MessageChannel: class {
      port1 = { onmessage: null };
      port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) };
    },
    window,
    document: window.document,
    navigator: window.navigator,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    MutationObserver: window.MutationObserver,
    console,
    setTimeout,
    clearTimeout,
    URL,
    EventSource: FakeEventSource,
    __testApi: {
      createExecution: apiHandlers.createExecution || (async () => ({ ok: false, body: {} })),
      listExecutions: apiHandlers.listExecutions || (async () => ({ ok: true, body: { executions: [] } })),
      getExecution: apiHandlers.getExecution || (async () => ({ ok: false, body: {} })),
    },
  };
  sandbox.globalThis = sandbox;

  const context = vm.createContext(sandbox);
  vm.runInContext(bundle.outputFiles.at(0).text, context);

  const api = context.reopenApi;
  const root = api.createRoot(window.document.getElementById('root'));
  let activeController = null;
  function Harness({ workspaceId }) {
    activeController = api.useExecutionController(workspaceId);
    return null;
  }

  async function mount(workspaceId) {
    await api.act(async () => {
      root.render(api.createElement(Harness, { workspaceId }));
    });
    return activeController;
  }
  async function unmount() {
    await api.act(async () => {
      root.unmount();
    });
  }
  return { api, mount, unmount, closedStreams };
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

test('unmounting or switching workspaceId closes SSE streams and resets zombie activeRunCount in useExecutionStore', async () => {
  const h = createRuntime({
    createExecution: async () => ({
      ok: true,
      body: { execution: { id: 'run_live', workspaceId: 'ws_a', status: 'running', totalNodes: 1, createdAt: '2026-12-31T01:00:00.000Z' } },
    }),
    listExecutions: async () => ({ ok: true, body: { executions: [] } }),
  });

  h.api.useExecutionStore.getState().resetExecution();
  h.api.useCanvasStore.setState({
    nodes: [{ id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { executionStatus: 'idle' } }],
    edges: [],
  });

  const controller = await h.mount('ws_a');
  await flush();
  await controller.startExecution({ mode: 'single', nodeIds: ['n1'], immediate: true });
  assert.equal(h.api.useExecutionStore.getState().activeRunCount, 1);

  // Switch workspace -> old SSE stream closed and store reset cleanly.
  await h.mount('ws_b');
  await flush();
  assert.equal(h.closedStreams.length, 1);
  assert.equal(h.api.useExecutionStore.getState().activeRunCount, 0);
  assert.equal(h.api.useExecutionStore.getState().runs.length, 0);

  // Start another run on ws_b and unmount -> again resets cleanly.
  await controller.startExecution({ mode: 'single', nodeIds: ['n1'], immediate: true });
  assert.equal(h.api.useExecutionStore.getState().activeRunCount, 1);
  await h.unmount();
  assert.equal(h.closedStreams.length, 2);
  assert.equal(h.api.useExecutionStore.getState().activeRunCount, 0);
  assert.equal(h.api.useExecutionStore.getState().runs.length, 0);
});

test('reopening canvas with empty live list backfills completed image and failed error from disk nodeOutcomes', async () => {
  const digest = 'c'.repeat(64);
  const completedUrl = `/omnimux-workflow/api/workspaces/ws_reopen/file?rel=artifacts%2Fimg.png&rev=sha256%3A${digest}`;
  const seenCalls = [];
  const h = createRuntime({
    listExecutions: async (workspaceId, opts) => {
      seenCalls.push({ workspaceId, nodeIds: opts?.nodeIds ?? [] });
      return {
        ok: true,
        body: {
          executions: [],
          nodeOutcomes: {
            n_ok: {
              executionId: 'exec_done',
              executionStatus: 'completed',
              nodeStatus: 'completed',
              createdAt: '2026-12-31T02:00:00.000Z',
              startedAt: 1000,
              completedAt: 2000,
              error: null,
              output: {
                relativePath: 'artifacts/img.png',
                relPath: 'artifacts/img.png',
                sha256: digest,
                assetId: 'ast_reopen',
                mediaAssets: [{ type: 'image', url: completedUrl, relativePath: 'artifacts/img.png', sha256: digest, assetId: 'ast_reopen' }],
              },
            },
            n_err: {
              executionId: 'exec_fail',
              executionStatus: 'error',
              nodeStatus: 'error',
              createdAt: '2026-12-31T02:01:00.000Z',
              startedAt: 3000,
              completedAt: 4000,
              error: 'rate limited',
              errorDetail: { code: 'rate_limit', model: 'img-model' },
            },
          },
        },
      };
    },
  });

  h.api.useExecutionStore.getState().resetExecution();
  h.api.useCanvasStore.setState({
    nodes: [
      { id: 'n_ok', type: 'material', position: { x: 0, y: 0 }, data: { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_done' } },
      { id: 'n_err', type: 'material', position: { x: 100, y: 0 }, data: { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_fail' } },
    ],
    edges: [],
  });

  await h.mount('ws_reopen');
  await flush();

  assert.deepEqual(seenCalls.at(0).nodeIds, ['n_ok', 'n_err']);
  const nodeOk = h.api.useCanvasStore.getState().nodes.find((n) => n.id === 'n_ok');
  const nodeErr = h.api.useCanvasStore.getState().nodes.find((n) => n.id === 'n_err');
  assert.equal(nodeOk.data.executionStatus, 'completed');
  assert.equal(nodeOk.data.executionProgress, undefined);
  assert.equal(nodeOk.data.mediaUrl, completedUrl);
  assert.equal(nodeOk.data.taskId, 'exec-exec_done');
  assert.equal(nodeErr.data.executionStatus, 'error');
  assert.equal(nodeErr.data.executionError, 'rate limited');
  assert.equal(nodeErr.data.executionErrorDetail?.code, 'rate_limit');
});

test('reopening with one live run still backfills completed sibling and guards legacy taskId and missing explicit lastExecutionId', async () => {
  const h = createRuntime({
    listExecutions: async () => ({
      ok: true,
      body: {
        executions: [{ id: 'exec_live_b', workspaceId: 'ws_mixed', status: 'running', createdAt: '2026-12-31T03:00:00.000Z', progress: { total: 1, completed: 0, percentage: 0 } }],
        nodeOutcomes: {
          n_done_a: {
            executionId: 'exec_done_a',
            executionStatus: 'completed',
            nodeStatus: 'completed',
            createdAt: '2026-12-31T02:50:00.000Z',
            startedAt: 100,
            completedAt: 200,
            error: null,
            output: { text: 'sibling output' },
          },
          n_legacy_same: {
            executionId: 'exec_old',
            executionStatus: 'completed',
            nodeStatus: 'completed',
            createdAt: '2026-12-31T01:00:00.000Z',
            startedAt: 10,
            completedAt: 20,
            error: null,
            output: { text: 'should NOT overwrite' },
          },
          n_missing_explicit: {
            executionId: 'exec_unrelated_old',
            executionStatus: 'completed',
            nodeStatus: 'completed',
            createdAt: '2026-12-31T01:00:00.000Z',
            startedAt: 10,
            completedAt: 20,
            error: null,
            output: { text: 'wrong old run' },
          },
        },
      },
    }),
    getExecution: async (_ws, execId) => {
      if (execId === 'exec_live_b') {
        return {
          ok: true,
          body: {
            execution: {
              id: 'exec_live_b',
              workspaceId: 'ws_mixed',
              status: 'running',
              createdAt: '2026-12-31T03:00:00.000Z',
              startedAt: 300,
              completedAt: null,
              error: null,
              totalNodes: 1,
              completedNodes: 0,
              progress: { total: 1, completed: 0, running: 1, pending: 0, percentage: 0 },
              nodeStates: { n_live_b: { status: 'running', startedAt: 300, completedAt: null, error: null } },
              nodeOutputs: {},
              mediaAssets: {},
              breakpoints: [],
            },
          },
        };
      }
      return { ok: false, status: 404, body: {} };
    },
  });

  h.api.useExecutionStore.getState().resetExecution();
  h.api.useCanvasStore.setState({
    nodes: [
      { id: 'n_done_a', type: 'material', position: { x: 0, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_done_a' } },
      { id: 'n_live_b', type: 'material', position: { x: 100, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_live_b' } },
      { id: 'n_legacy_same', type: 'material', position: { x: 200, y: 0 }, data: { executionStatus: 'running', taskId: 'exec-exec_old', generatedContent: 'kept' } },
      { id: 'n_missing_explicit', type: 'material', position: { x: 300, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_deleted_404', generatedContent: 'initial' } },
    ],
    edges: [],
  });

  await h.mount('ws_mixed');
  await flush();

  const nodes = h.api.useCanvasStore.getState().nodes;
  assert.equal(nodes.find((n) => n.id === 'n_done_a').data.executionStatus, 'completed');
  assert.equal(nodes.find((n) => n.id === 'n_done_a').data.generatedContent, 'sibling output');
  assert.equal(nodes.find((n) => n.id === 'n_live_b').data.executionStatus, 'running');
  assert.equal(nodes.find((n) => n.id === 'n_legacy_same').data.executionStatus, 'skipped');
  assert.equal(nodes.find((n) => n.id === 'n_legacy_same').data.generatedContent, 'kept');
  assert.equal(nodes.find((n) => n.id === 'n_missing_explicit').data.executionStatus, 'skipped');
  assert.equal(nodes.find((n) => n.id === 'n_missing_explicit').data.generatedContent, 'initial');
});

test('transient 500 snapshot error and live run missing downstream nodeStates do not settle nodes to skipped', async () => {
  const h = createRuntime({
    listExecutions: async () => ({
      ok: true,
      body: {
        executions: [{ id: 'exec_live_dag', workspaceId: 'ws_protect', status: 'running', createdAt: '2026-12-31T04:00:00.000Z', progress: { total: 2, completed: 0, percentage: 0 } }],
        nodeOutcomes: {
          n_live_pending: {
            executionId: 'exec_live_dag',
            executionStatus: 'running',
            nodeStatus: 'pending',
            createdAt: '2026-12-31T04:00:00.000Z',
            startedAt: 400,
            completedAt: null,
            error: null,
          },
        },
      },
    }),
    getExecution: async (_ws, execId) => {
      if (execId === 'exec_live_dag') {
        return {
          ok: true,
          body: {
            execution: {
              id: 'exec_live_dag',
              workspaceId: 'ws_protect',
              status: 'running',
              createdAt: '2026-12-31T04:00:00.000Z',
              startedAt: 400,
              completedAt: null,
              error: null,
              totalNodes: 2,
              completedNodes: 0,
              progress: { total: 2, completed: 0, running: 1, pending: 1, percentage: 0 },
              nodeStates: { n_live_active: { status: 'running', startedAt: 400, completedAt: null, error: null } },
              nodeOutputs: {},
              mediaAssets: {},
              breakpoints: [],
            },
          },
        };
      }
      return { ok: false, status: 500, body: { error: 'temporary-unavailable' } };
    },
  });

  h.api.useExecutionStore.getState().resetExecution();
  h.api.useCanvasStore.setState({
    nodes: [
      { id: 'n_live_active', type: 'material', position: { x: 0, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_live_dag' } },
      { id: 'n_live_pending', type: 'material', position: { x: 100, y: 0 }, data: { executionStatus: 'pending', lastExecutionId: 'exec_live_dag' } },
      { id: 'n_transient_500', type: 'material', position: { x: 200, y: 0 }, data: { executionStatus: 'running', lastExecutionId: 'exec_flaky_500' } },
    ],
    edges: [],
  });

  await h.mount('ws_protect');
  await flush();

  const nodes = h.api.useCanvasStore.getState().nodes;
  assert.equal(nodes.find((n) => n.id === 'n_live_active').data.executionStatus, 'running');
  assert.equal(nodes.find((n) => n.id === 'n_live_pending').data.executionStatus, 'pending');
  assert.equal(nodes.find((n) => n.id === 'n_transient_500').data.executionStatus, 'running');
});
