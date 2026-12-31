import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { rebaseGraphThreeWay } from './rebaseGraphThreeWay.ts';
import { createWorkspaceStore } from '../../workflow/workspace/WorkspaceStore.ts';
import { createWorkspaceRoutes } from '../../workflow/routes/workspaceRoutes.ts';

const { JSDOM } = createRequire(new URL('../../../omnimux/package.json', import.meta.url))('jsdom');
const clientBundle = await build({
  stdin: {
    contents: `export { useCanvasStore } from '../store/canvasStore';
      export { useWorkspacePersistence } from './useWorkspacePersistence';
      export { act, createElement, useEffect } from 'react';
      export { createRoot } from 'react-dom/client';`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: 'syncTest',
  define: { 'process.env.NODE_ENV': '"development"' },
});

function node(id, x, y, content, params = {}) {
  return {
    id,
    type: 'material',
    position: { x, y },
    data: { materialType: 'text', nodeKind: 'import', content, params },
  };
}

test('rebaseGraphThreeWay merges disjoint and different-field edits, keeps local on overlap, prevents cycles, and rebases history', () => {
  const base = {
    nodes: [node('a', 0, 0, 'base A', { k1: 1, k2: 2 }), node('b', 400, 0, 'base B')],
    edges: [],
  };
  const local = {
    nodes: [
      { ...node('a', 120, 40, 'local A', { k1: 10, k2: 2 }), selected: true },
      node('b', 400, 0, 'base B'),
      node('localNew', 0, 300, 'local added'),
    ],
    edges: [{ id: 'e-ab', source: 'a', target: 'b' }],
  };
  const remote = {
    nodes: [
      node('a', 0, 0, 'remote A', { k1: 1, k2: 20 }),
      node('b', 400, 0, 'base B'),
      node('remoteNew', 800, 0, 'remote added'),
    ],
    // Remote adds reverse edge b->a which would form a cycle with local a->b.
    edges: [{ id: 'e-ba', source: 'b', target: 'a' }],
  };

  const result = rebaseGraphThreeWay({ base, local, remote, workspaceId: 'ws_3way' });
  assert.equal(result.overlapped, true);
  assert.ok(result.overlapNodeIds.includes('a'));

  const mergedA = result.graph.nodes.find((n) => n.id === 'a');
  assert.deepEqual(mergedA.position, { x: 120, y: 40 });
  assert.equal(mergedA.selected, true);
  assert.equal(mergedA.data.content, 'local A');
  assert.deepEqual(mergedA.data.params, { k1: 10, k2: 20 });
  assert.deepEqual(result.graph.nodes.map((n) => n.id).sort(), ['a', 'b', 'localNew', 'remoteNew']);
  // Local edge survives; remote cycle-forming edge is dropped.
  assert.deepEqual(result.graph.edges.map((e) => e.id), ['e-ab']);

  // History replay brings remoteNew into older undo frame without losing local undo target.
  const replayed = result.replayHistory(base);
  assert.ok(replayed.nodes.some((n) => n.id === 'remoteNew'));
  assert.ok(replayed.nodes.some((n) => n.id === 'a'));
});

test('useWorkspacePersistence uses incremental PATCH, avoids red conflict banner, and supports Strategy A restore', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wf-persist-sync-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const disk = createWorkspaceStore({ workspacesDir: dir });
  disk.create('Sync Canvas', 'ws_sync_int01');
  const seed = disk.save('ws_sync_int01', {
    expectedVersion: 0,
    nodes: [node('a', 0, 0, 'initial A'), node('b', 400, 0, 'initial B')],
    edges: [],
  }).snapshot;

  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  window.IS_REACT_ACT_ENVIRONMENT = true;
  window.MessageChannel = class {
    port1 = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) };
  };
  const timers = new Map();
  let timerId = 0;
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = (fn, delay, ...args) => {
    if (delay !== 1000) return nativeSetTimeout(fn, delay, ...args);
    const id = -(++timerId);
    timers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => (id < 0 ? timers.delete(id) : nativeClearTimeout(id));
  const autosave = () => act(async () => {
    const scheduled = [...timers].find(([, timer]) => timer.delay === 1000);
    if (scheduled) {
      timers.delete(scheduled[0]);
      scheduled[1].fn();
    }
  });
  const { tryHandle } = createWorkspaceRoutes(disk);
  const methods = [];
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    methods.push(method);
    const body = options.body ? JSON.parse(options.body) : undefined;
    const path = new URL(url, window.location.origin).pathname;
    try {
      const result = await tryHandle(method, path, { url, method, body });
      return Response.json(result.body, { status: result.status });
    } catch (err) {
      return Response.json(
        { error: err.code || 'error', message: err.message },
        { status: err.code === 'version_conflict' || err.code === 'operation_id_conflict' ? 409 : 400 },
      );
    }
  };
  window.eval(clientBundle.outputFiles[0].text);
  const { useCanvasStore, useWorkspacePersistence, act, createElement, useEffect, createRoot } = window.syncTest;

  let latestController;
  let workspaceState = seed;
  function Harness() {
    const controller = useWorkspacePersistence(workspaceState, {
      enabled: true,
      onSaved: (snap) => { workspaceState = snap; },
    });
    useEffect(() => { latestController = controller; }, [controller]);
    return null;
  }

  const root = createRoot(window.document.getElementById('root'));
  t.after(async () => {
    await act(async () => { root.unmount(); });
    window.close();
  });
  await act(async () => {
    useCanvasStore.getState().hydrateGraph(seed.nodes, seed.edges);
    root.render(createElement(Harness));
  });

  // 1. Disjoint edit: Agent adds 2 nodes while UI edits node A content.
  disk.patch(seed.id, {
    baseVersion: seed.version,
    upsertNodes: [node('agent1', 800, 0, 'from agent 1'), node('agent2', 800, 300, 'from agent 2')],
  });
  await act(async () => {
    useCanvasStore.getState().setNodes((nodes) => nodes.map((n) => (
      n.id === 'a' ? { ...n, data: { ...n.data, content: 'UI edited A' } } : n
    )));
  });
  await autosave();

  assert.notEqual(latestController.status, 'conflict');
  assert.ok(methods.includes('PATCH'), 'should persist incrementally via PATCH');
  const afterDisjoint = disk.get(seed.id);
  assert.deepEqual(afterDisjoint.nodes.map((n) => n.id).sort(), ['a', 'agent1', 'agent2', 'b']);
  assert.equal(afterDisjoint.nodes.find((n) => n.id === 'a').data.content, 'UI edited A');
  assert.equal(latestController.mergeNotice, null);

  // 2. True same-field conflict: Agent edits node B content, then UI also edits node B content before saving.
  disk.patch(seed.id, {
    baseVersion: afterDisjoint.version,
    upsertNodes: [node('b', 400, 0, 'agent overwrote B')],
    expectedNodes: { b: afterDisjoint.nodes.find((n) => n.id === 'b') },
  });
  await act(async () => {
    useCanvasStore.getState().setNodes((nodes) => nodes.map((n) => (
      n.id === 'b' ? { ...n, data: { ...n.data, content: 'UI overwrote B' } } : n
    )));
  });
  await autosave();

  assert.notEqual(latestController.status, 'conflict');
  assert.equal(disk.get(seed.id).nodes.find((n) => n.id === 'b').data.content, 'UI overwrote B');
  assert.ok(latestController.mergeNotice?.snapshotId, 'should expose recoverable pre-merge notice');

  // 3. One-click restore brings back 'agent overwrote B'.
  await act(async () => {
    const ok = await latestController.restoreHistorySnapshot(latestController.mergeNotice.snapshotId);
    assert.equal(ok, true);
  });
  assert.equal(latestController.mergeNotice, null);
  assert.equal(disk.get(seed.id).nodes.find((n) => n.id === 'b').data.content, 'agent overwrote B');
  assert.equal(useCanvasStore.getState().nodes.find((n) => n.id === 'b').data.content, 'agent overwrote B');
});
