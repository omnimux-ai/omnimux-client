import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import { createWorkspaceRoutes } from '../../workflow/routes/workspaceRoutes.ts';
import { createWorkspaceStore } from '../../workflow/workspace/WorkspaceStore.ts';

const { JSDOM } = createRequire(new URL('../../../omnimux/package.json', import.meta.url))('jsdom');
const WS = 'ws_rebase_exec_01';

const clientBundle = await build({
  stdin: {
    contents: [
      "export { useCanvasStore } from '../store/canvasStore';",
      "export { useWorkspacePersistence } from './useWorkspacePersistence';",
      "export { planExecutionWriteRebase, rebaseHostWrite } from './rebaseExecutionWrite';",
      "export { act, createElement } from 'react';",
      "export { createRoot } from 'react-dom/client';",
    ].join('\n'),
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: 'execRebaseTest',
  define: { 'process.env.NODE_ENV': '"development"' },
});

const pureContext = vm.createContext({ console, URL });
vm.runInContext(clientBundle.outputFiles.at(0).text, pureContext);
const { planExecutionWriteRebase, rebaseHostWrite } = pureContext.execRebaseTest;

function makeNode(id, extraData) {
  return {
    id,
    type: 'material',
    position: { x: 0, y: 0 },
    data: Object.assign({
      materialType: 'image',
      nodeKind: 'generate',
      prompt: 'initial prompt',
    }, extraData || {}),
  };
}

function makeGraph(nodes, edges = []) {
  return { nodes, edges };
}

test('planExecutionWriteRebase merges completed and error outcomes onto concurrent local edits without conflict', () => {
  const base = makeGraph([
    makeNode('n_a', { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_a' }),
    makeNode('n_b', { executionStatus: 'running', executionProgress: 20, lastExecutionId: 'exec_b' }),
    makeNode('n_c', { prompt: 'user drafting' }),
  ]);
  const remote = makeGraph([
    makeNode('n_a', {
      executionStatus: 'completed',
      lastExecutionId: 'exec_a',
      taskId: 'exec-exec_a',
      mediaUrl: `/omnimux-workflow/api/workspaces/${WS}/file?rel=artifacts%2Fa.png&rev=sha256%3A${'b'.repeat(64)}`,
      relativePath: 'artifacts/a.png',
      relPath: 'artifacts/a.png',
      sha256: 'b'.repeat(64),
      mediaAssets: [{ type: 'image', url: `/omnimux-workflow/api/workspaces/${WS}/file?rel=artifacts%2Fa.png&rev=sha256%3A${'b'.repeat(64)}` }],
    }),
    makeNode('n_b', {
      executionStatus: 'error',
      executionError: 'quota exceeded',
      lastExecutionId: 'exec_b',
    }),
    makeNode('n_c', { prompt: 'user drafting' }),
  ]);
  const local = makeGraph([
    makeNode('n_a', { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_a' }),
    makeNode('n_b', { executionStatus: 'running', executionProgress: 20, lastExecutionId: 'exec_b' }),
    makeNode('n_c', { prompt: 'edited while running' }),
  ]);

  const merged = rebaseHostWrite(base, remote, local, WS);
  assert.ok(merged, 'expected clean rebase');
  const nodeA = merged.nodes.find((n) => n.id === 'n_a');
  const nodeB = merged.nodes.find((n) => n.id === 'n_b');
  const nodeC = merged.nodes.find((n) => n.id === 'n_c');
  assert.equal(nodeA.data.executionStatus, 'completed');
  assert.equal(nodeA.data.executionProgress, undefined);
  assert.equal(nodeA.data.taskId, 'exec-exec_a');
  assert.equal(nodeB.data.executionStatus, 'error');
  assert.equal(nodeB.data.executionError, 'quota exceeded');
  assert.equal(nodeC.data.prompt, 'edited while running');

  // Transient progress added locally after `base` was saved at pending must clear on terminal rebase.
  const pendingBase = makeGraph([
    makeNode('n_a', { executionStatus: 'pending', lastExecutionId: 'exec_p' }),
  ]);
  const runningLocal = makeGraph([
    makeNode('n_a', { executionStatus: 'running', executionProgress: 40, executionProgressMessage: '生成中…', lastExecutionId: 'exec_p' }),
  ]);
  const doneRemote = makeGraph([
    makeNode('n_a', { executionStatus: 'completed', lastExecutionId: 'exec_p', taskId: 'exec-exec_p', generatedContent: 'ok' }),
  ]);
  const cleared = rebaseHostWrite(pendingBase, doneRemote, runningLocal, WS);
  assert.ok(cleared, 'expected clean rebase for pending -> running -> completed');
  const clearedNode = cleared.nodes.find((n) => n.id === 'n_a');
  assert.equal(clearedNode.data.executionStatus, 'completed');
  assert.equal(clearedNode.data.executionProgress, undefined);
  assert.equal(clearedNode.data.executionProgressMessage, undefined);
  // Reordered object keys on remote must still match canonical equality.
  const reorderedRemote = makeGraph([
    {
      id: 'n_a',
      type: 'material',
      position: { y: 0, x: 0 },
      data: {
        generatedContent: 'ok',
        taskId: 'exec-exec_p',
        lastExecutionId: 'exec_p',
        executionStatus: 'completed',
        prompt: 'initial prompt',
        nodeKind: 'generate',
        materialType: 'image',
      },
    },
  ]);
  const reorderedMerge = rebaseHostWrite(pendingBase, reorderedRemote, runningLocal, WS);
  assert.ok(reorderedMerge, 'expected key-order-independent clean rebase');
  assert.equal(reorderedMerge.nodes.find((n) => n.id === 'n_a').data.executionStatus, 'completed');

  // Edge mutation alongside execution writeback must still reject automatic rebase.
  const edgeMutatedRemote = {
    nodes: doneRemote.nodes,
    edges: [{ id: 'e_added', source: 'n_a', target: 'n_a' }],
  };
  assert.equal(planExecutionWriteRebase(pendingBase, edgeMutatedRemote, WS), undefined);
});

test('planExecutionWriteRebase rejects non-execution remote edits, manual media replacement, and preserves deleted node and newer local run', () => {
  const base = makeGraph([
    makeNode('n_a', { executionStatus: 'running', lastExecutionId: 'exec_1' }),
    makeNode('n_b', { prompt: 'old' }),
  ]);
  const remoteMixed = makeGraph([
    makeNode('n_a', { executionStatus: 'completed', lastExecutionId: 'exec_1', taskId: 'exec-exec_1', generatedContent: 'done' }),
    makeNode('n_b', { prompt: 'agent changed prompt' }),
  ]);
  assert.equal(planExecutionWriteRebase(base, remoteMixed, WS), undefined);

  const remotePure = makeGraph([
    makeNode('n_a', { executionStatus: 'completed', lastExecutionId: 'exec_1', taskId: 'exec-exec_1', generatedContent: 'done' }),
    makeNode('n_b', { prompt: 'old' }),
  ]);
  // User manually replaced generatedContent on n_a -> must conflict instead of clobbering.
  const localManual = makeGraph([
    makeNode('n_a', { executionStatus: 'running', lastExecutionId: 'exec_1', generatedContent: 'manual draft' }),
    makeNode('n_b', { prompt: 'old' }),
  ]);
  assert.equal(planExecutionWriteRebase(base, remotePure, WS)?.apply(localManual), undefined);

  // User deleted n_a locally -> must not resurrect n_a.
  const localDeleted = makeGraph([makeNode('n_b', { prompt: 'user edit' })]);
  const mergedDeleted = planExecutionWriteRebase(base, remotePure, WS)?.apply(localDeleted);
  assert.ok(mergedDeleted);
  assert.equal(mergedDeleted.nodes.length, 1);
  assert.equal(mergedDeleted.nodes.at(0).id, 'n_b');

  // User started a newer run on n_a locally -> must keep local's newer in-flight run.
  const localNewerRun = makeGraph([
    makeNode('n_a', { executionStatus: 'running', lastExecutionId: 'exec_2' }),
    makeNode('n_b', { prompt: 'user edit' }),
  ]);
  const mergedNewer = planExecutionWriteRebase(base, remotePure, WS)?.apply(localNewerRun);
  assert.ok(mergedNewer);
  assert.equal(mergedNewer.nodes.find((n) => n.id === 'n_a').data.lastExecutionId, 'exec_2');
  assert.equal(mergedNewer.nodes.find((n) => n.id === 'n_a').data.executionStatus, 'running');

  // replayHistory updates undo frame so undo does not restore stale running status.
  const replayed = planExecutionWriteRebase(base, remotePure, WS)?.replayHistory(base);
  assert.ok(replayed);
  assert.equal(replayed.nodes.find((n) => n.id === 'n_a').data.executionStatus, 'completed');
  assert.equal(replayed.nodes.find((n) => n.id === 'n_a').data.generatedContent, 'done');
});

test('useWorkspacePersistence rebases concurrent Host completion writeback across 409 without conflict banner', async (t) => {
  const workspacesDir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-exec-rebase-')));
  t.after(() => rmSync(workspacesDir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir });
  store.create('Canvas', WS);
  const seeded = store.save(WS, {
    expectedVersion: 0,
    nodes: [
      makeNode('n_a', { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_1' }),
      makeNode('n_b', { prompt: 'initial' }),
    ],
    edges: [],
  }).snapshot;

  const { tryHandle } = createWorkspaceRoutes(store);
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only' });
  window.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let timerSeq = 0;
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = (fn, delay) => {
    if (delay !== 1000 && delay !== 2500) return nativeSetTimeout(fn, delay);
    const id = -(++timerSeq);
    timers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => (id < 0 ? timers.delete(id) : nativeClearTimeout(id));
  window.setInterval = () => 0;
  window.clearInterval = () => {};

  const statuses = [];
  window.fetch = async (url, init) => {
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const path = new URL(url, 'http://localhost').pathname;
    let res;
    try {
      res = await tryHandle(method, path, { method, url: path, body });
    } catch (error) {
      if (error && error.code === 'version_conflict') {
        res = { status: 409, body: { error: 'version_conflict', message: error.message, current: error.extra?.current } };
      } else {
        throw error;
      }
    }
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify(res.body ?? {}),
      json: async () => res.body ?? {},
    };
  };

  const apiSandbox = {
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
    fetch: window.fetch,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval,
    URL,
  };
  apiSandbox.globalThis = apiSandbox;
  vm.runInNewContext(clientBundle.outputFiles.at(0).text, apiSandbox);
  const api = apiSandbox.execRebaseTest;
  const root = api.createRoot(window.document.getElementById('root'));
  let controller;
  function Harness() {
    controller = api.useWorkspacePersistence(seeded, { enabled: true });
    statuses.push(controller.status);
    return null;
  }

  await api.act(async () => {
    api.useCanvasStore.getState().hydrateGraph(seeded.nodes, seeded.edges);
    root.render(api.createElement(Harness));
  });

  // Backend finishes n_a and commits version 2 while user edits n_b locally.
  const hostNodes = seeded.nodes.map((node) => (
    node.id === 'n_a'
      ? { id: node.id, type: node.type, position: node.position, data: Object.assign({}, node.data, { executionStatus: 'completed', executionProgress: undefined, taskId: 'exec-exec_1', generatedContent: 'finished on host' }) }
      : node
  ));
  store.save(WS, { expectedVersion: seeded.version, nodes: hostNodes });

  await api.act(async () => {
    api.useCanvasStore.getState().setNodes((nodes) => nodes.map((node) => (
      node.id === 'n_b'
        ? { id: node.id, type: node.type, position: node.position, data: Object.assign({}, node.data, { prompt: 'user edited prompt' }) }
        : node
    )));
  });

  await api.act(async () => {
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.delay === 1000) {
        timers.delete(id);
        entry.fn();
      }
    }
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

  const finalDoc = store.get(WS);
  assert.equal(finalDoc.version, seeded.version + 2);
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_a').data.executionStatus, 'completed');
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_a').data.generatedContent, 'finished on host');
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_b').data.prompt, 'user edited prompt');
  assert.equal(statuses.includes('conflict'), false);

  await api.act(async () => { root.unmount(); });
});

test('3s external version poll re-arms stale 1s autosave timer so Host completion is never reverted to running', async (t) => {
  const workspacesDir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-exec-poll-rebase-')));
  t.after(() => rmSync(workspacesDir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir });
  store.create('Canvas', WS);
  const seeded = store.save(WS, {
    expectedVersion: 0,
    nodes: [
      makeNode('n_a', { executionStatus: 'running', executionProgress: 40, lastExecutionId: 'exec_poll_1' }),
      makeNode('n_b', { prompt: 'initial' }),
    ],
    edges: [],
  }).snapshot;

  const { tryHandle } = createWorkspaceRoutes(store);
  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only' });
  window.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  const polls = [];
  let timerSeq = 0;
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = (fn, delay) => {
    if (delay !== 1000 && delay !== 2500) return nativeSetTimeout(fn, delay);
    const id = -(++timerSeq);
    timers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => (id < 0 ? timers.delete(id) : nativeClearTimeout(id));
  window.setInterval = (fn) => {
    polls.push(fn);
    return polls.length;
  };
  window.clearInterval = () => {};

  window.fetch = async (url, init) => {
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const path = new URL(url, 'http://localhost').pathname;
    let res;
    try {
      res = await tryHandle(method, path, { method, url: path, body });
    } catch (error) {
      if (error && error.code === 'version_conflict') {
        res = { status: 409, body: { error: 'version_conflict', message: error.message, current: error.extra?.current } };
      } else {
        throw error;
      }
    }
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify(res.body ?? {}),
      json: async () => res.body ?? {},
    };
  };

  const apiSandbox = {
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
    fetch: window.fetch,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval,
    URL,
  };
  apiSandbox.globalThis = apiSandbox;
  vm.runInNewContext(clientBundle.outputFiles.at(0).text, apiSandbox);
  const api = apiSandbox.execRebaseTest;
  const root = api.createRoot(window.document.getElementById('root'));
  function Harness() {
    api.useWorkspacePersistence(seeded, { enabled: true });
    return null;
  }

  await api.act(async () => {
    api.useCanvasStore.getState().hydrateGraph(seeded.nodes, seeded.edges);
    root.render(api.createElement(Harness));
  });

  // 1) User edits n_b, arming 1s autosave timer capturing pre-completion n_a (running 40%).
  await api.act(async () => {
    api.useCanvasStore.getState().setNodes((nodes) => nodes.map((node) => (
      node.id === 'n_b'
        ? { id: node.id, type: node.type, position: node.position, data: Object.assign({}, node.data, { prompt: 'edited before poll' }) }
        : node
    )));
  });
  assert.equal(timers.size, 1);

  // 2) Host finishes n_a and advances version before the 1s debounce fires.
  store.save(WS, {
    expectedVersion: seeded.version,
    nodes: seeded.nodes.map((node) => (
      node.id === 'n_a'
        ? { id: node.id, type: node.type, position: node.position, data: Object.assign({}, node.data, { executionStatus: 'completed', executionProgress: undefined, taskId: 'exec-exec_poll_1', generatedContent: 'poll completed output' }) }
        : node
    )),
  });

  // 3) 3s external version poll runs and rebases Host completion into local state + re-arms timer.
  await api.act(async () => {
    const poll = polls.at(0);
    assert.ok(poll, 'expected external watch interval');
    await poll();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

  // 4) Now fire the 1s autosave timer — it must save the merged graph, NOT revert n_a to running 40%.
  await api.act(async () => {
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.delay === 1000) {
        timers.delete(id);
        entry.fn();
      }
    }
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

  const finalDoc = store.get(WS);
  assert.equal(finalDoc.version, seeded.version + 2);
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_a').data.executionStatus, 'completed');
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_a').data.executionProgress, undefined);
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_a').data.generatedContent, 'poll completed output');
  assert.equal(finalDoc.nodes.find((n) => n.id === 'n_b').data.prompt, 'edited before poll');

  await api.act(async () => { root.unmount(); });
});
