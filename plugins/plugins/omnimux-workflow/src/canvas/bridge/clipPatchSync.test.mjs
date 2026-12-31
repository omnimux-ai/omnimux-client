import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createWorkflowClipService } from '../../workflow/clip/workflowClip.ts';
import { createWorkspaceRoutes } from '../../workflow/routes/workspaceRoutes.ts';
import { createWorkspaceStore } from '../../workflow/workspace/WorkspaceStore.ts';

const { JSDOM } = createRequire(new URL('../../../omnimux/package.json', import.meta.url))('jsdom');
const client = await build({
  stdin: {
    contents: `export { useCanvasStore } from '../store/canvasStore';
      export { useWorkspacePersistence } from './useWorkspacePersistence';
      export { openCanvasClipNode } from './canvasClipActions';
      export { act, createElement, useEffect } from 'react';
      export { createRoot } from 'react-dom/client';`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: 'clipPatchTest',
  define: { 'process.env.NODE_ENV': '"development"' },
});

const json = (value) => JSON.parse(JSON.stringify(value));
const note = (graph) => graph.nodes.find((node) => node.id === 'note')?.data.content;
const source = (graph) => graph.nodes.find((node) => node.id === 'composition');
const downstream = (graph) => graph.nodes.filter((node) => (
  node.data.origin === 'clip_export' && node.data.sourceCompositionNodeId === 'composition'
));

function assertExport(graph, expected, { linked = true } = {}) {
  const { graph: committed, output } = expected;
  assert.equal(source(graph).data.outputRevision, output.revision, `Workspace ${graph.version ?? 'live'} lost the latest Host export`);
  assert.equal(source(graph).data.outputVideoUrl, source(committed).data.outputVideoUrl);
  assert.deepEqual(json(source(graph).data.clipExportReceipts), source(committed).data.clipExportReceipts);
  const [material] = downstream(committed);
  assert.deepEqual(Array.from(downstream(graph), (node) => node.id), [material.id]);
  assert.equal(downstream(graph)[0].data.mediaUrl, material.data.mediaUrl);
  assert.deepEqual(
    json(graph.edges.filter((edge) => edge.source === 'composition' && edge.target === material.id)),
    linked ? committed.edges.filter((edge) => edge.source === 'composition' && edge.target === material.id) : [],
  );
  const url = new URL(material.data.mediaUrl, 'http://localhost');
  assert.equal(url.searchParams.get('rev'), output.revision);
  assert.equal(url.searchParams.get('path'), output.videoPath);
  assert.equal(readFileSync(output.videoPath, 'utf8'), `fixture output ${source(committed).data.clipExportReceipts.at(-1).projectRevision}`);
}

async function fixture(t, { priorExport = false, unbound = false } = {}) {
  const workspacesDir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-clip-patch-')));
  t.after(() => {
    assert.equal(realpathSync(workspacesDir), workspacesDir);
    rmSync(workspacesDir, { recursive: true, force: true });
  });
  const disk = createWorkspaceStore({ workspacesDir });
  const seed = (id, content, projectId = `clip_node_${id}`) => {
    const binding = { workspaceId: id, nodeId: 'composition', projectId };
    disk.create('Canvas', id);
    disk.save(id, {
      expectedVersion: 0,
      nodes: [
        { id: 'composition', type: 'video_composition', position: { x: 0, y: 0 }, data: { projectId, status: 'idle' } },
        { id: 'note', type: 'material', position: { x: 0, y: 100 }, data: { materialType: 'text', nodeKind: 'import', content } },
      ],
    });
    return binding;
  };
  let binding = seed('ws_patch_first', 'initial', unbound ? null : undefined);
  const workflowClip = createWorkflowClipService({ store: disk });
  const commit = (job, task = {}) => {
    const output = {
      videoPath: join(workspacesDir, `job-${job}.mp4`),
      revision: `export-${job}`,
      durationMs: job * 1000,
      width: 640,
      height: 360,
    };
    writeFileSync(output.videoPath, `fixture output ${task.projectRevision ?? job}`);
    const receipt = workflowClip.commitExport({
      ...binding,
      exportJobId: job,
      projectRevision: task.projectRevision ?? job,
      revisionEpoch: task.revisionEpoch,
      exportGeneration: task.exportGeneration,
      output,
    });
    assert.equal(receipt.canvasCommitted, true);
    const graph = disk.get(binding.workspaceId);
    assert.equal(receipt.workspaceVersion, graph.version);
    return { graph, output };
  };
  const firstExport = priorExport ? commit(1) : undefined;

  const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  window.IS_REACT_ACT_ENVIRONMENT = true;
  window.MessageChannel = class {
    port1 = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) };
  };
  const timers = new Map();
  const polls = new Map();
  let timerId = 0;
  const nativeSetTimeout = window.setTimeout.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = (fn, delay, ...args) => {
    if (delay !== 1000 && delay !== 2500) return nativeSetTimeout(fn, delay, ...args);
    const id = -(++timerId);
    timers.set(id, { fn, delay });
    return id;
  };
  window.clearTimeout = (id) => (id < 0 ? timers.delete(id) : nativeClearTimeout(id));
  window.setInterval = (fn) => { polls.set(++timerId, fn); return timerId; };
  window.clearInterval = (id) => polls.delete(id);
  let now = 1000;
  window.Date.now = () => now;

  const { tryHandle } = createWorkspaceRoutes(disk);
  const requests = [];
  let beforePatch;
  let deferPatch;
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    const path = new URL(url, window.location.origin).pathname;
    if (method === 'PATCH' && beforePatch) await beforePatch(body, path);
    if (method === 'PATCH' && deferPatch) await deferPatch(body, path);
    let result;
    try {
      result = await tryHandle(method, path, { url, method, body });
      assert.ok(result, `Unexpected Workspace route ${method} ${path}`);
    } catch (error) {
      result = {
        status: error.code === 'version_conflict' || error.code === 'operation_id_conflict' ? 409 : 400,
        body: { error: error.code, message: error.message, current: error.current },
      };
    }
    requests.push({ method, path, status: result.status, body });
    return Response.json(result.body, { status: result.status });
  };

  window.eval(client.outputFiles[0].text);
  const { act, createElement, createRoot, useEffect, useCanvasStore, useWorkspacePersistence, openCanvasClipNode } = window.clipPatchTest;
  const state = useCanvasStore.getState;
  const root = createRoot(window.document.getElementById('root'));
  const flush = (fn) => act(async () => { await fn?.(); });
  t.after(async () => {
    await flush(() => root.unmount());
    window.close();
  });

  let persistence;
  const show = (workspace) => root.render(createElement(Canvas, { workspace }));
  function Canvas({ workspace }) {
    const nodes = useCanvasStore((value) => value.nodes);
    const edges = useCanvasStore((value) => value.edges);
    persistence = useWorkspacePersistence(workspace, { enabled: Boolean(workspace), onSaved: show });
    useEffect(() => state().pushHistory(), [nodes, edges]);
    return null;
  }
  const open = async (snapshot) => {
    await flush(() => show(null));
    await flush(() => {
      state().resetStore();
      state().hydrateGraph(snapshot.nodes, snapshot.edges);
      show(snapshot);
    });
  };
  await open(disk.get(binding.workspaceId));

  const autosave = () => flush(() => {
    const scheduled = [...timers].find(([, timer]) => timer.delay === 1000);
    if (scheduled) {
      timers.delete(scheduled[0]);
      scheduled[1].fn();
    }
  });

  return {
    disk,
    state,
    commit,
    firstExport,
    requests,
    seed,
    open,
    flush,
    autosave,
    read: (id = binding.workspaceId) => createWorkspaceStore({ workspacesDir }).get(id),
    poll: () => flush(() => { for (const tick of polls.values()) tick(); }),
    beforePatch: (handler) => { beforePatch = handler; },
    deferPatch: (handler) => { deferPatch = handler; },
    tickHistory: () => { now += 400; },
    edit: (content, localEdge = false) => {
      assert.equal(state().applyCanvasInputMutation({ nodePatches: [{ nodeId: 'note', data: { content } }] }).status, 'allowed');
      if (localEdge) {
        assert.equal(state().applyCanvasInputMutation({
          addEdges: [{ id: 'uncommitted-line', source: 'note', target: 'composition', sourceHandle: 'out', targetHandle: 'in' }],
        }).status, 'allowed');
      }
    },
    openClip: () => flush(async () => {
      binding = await openCanvasClipNode({
        ...binding,
        readGraph: state,
        updateNode: (nodeId, data) => state().applyCanvasInputMutation({ nodePatches: [{ nodeId, data }] }),
        ensurePersisted: () => persistence.saveNow(),
        stillCurrent: () => true,
        target: window,
        defaultTitle: 'Canvas composition',
      });
      assert.ok(binding);
    }),
    get persistence() { return persistence; },
  };
}

test('PATCH merges concurrent Clip export with local edit + edge in one request without conflict banner', async (t) => {
  const f = await fixture(t);
  await f.flush(() => f.edit('my edit', true));
  const committed = f.commit(1);
  await f.autosave();

  const patchCalls = f.requests.filter((r) => r.method === 'PATCH');
  const putCalls = f.requests.filter((r) => r.method === 'PUT');
  assert.equal(patchCalls.length, 1);
  assert.equal(patchCalls[0].status, 200);
  assert.equal(putCalls.length, 0);
  assert.notEqual(f.persistence.status, 'conflict');
  assert.equal(f.persistence.mergeNotice, null);
  assertExport(f.read(), committed);
  assert.equal(note(f.read()), 'my edit');
  assert.equal(f.read().edges.length, 2);

  await f.flush(() => f.state().undo());
  await f.autosave();
  assertExport(f.read(), committed);
  assert.equal(note(f.read()), 'initial');
  assert.equal(f.read().edges.length, 1);

  await f.flush(() => f.state().redo());
  await f.autosave();
  await f.open(f.read());
  assertExport(f.state(), committed);
  assert.equal(note(f.state()), 'my edit');
  assert.equal(f.state().edges.length, 2);
});

test('PATCH protects refreshed Clip export material and durable edge on stale pre-export delete', async (t) => {
  const f = await fixture(t, { priorExport: true });
  const [oldMaterial] = downstream(f.firstExport.graph);
  const [originalLine] = f.firstExport.graph.edges;
  await f.flush(() => {
    f.state().deleteElements([oldMaterial.id], []);
    f.edit('keep this edit');
  });
  const newest = f.commit(2);
  await f.autosave();

  assert.notEqual(f.persistence.status, 'conflict');
  assert.equal(note(f.read()), 'keep this edit');
  assertExport(f.read(), newest);
  assertExport(f.state(), newest);
  assert.deepEqual(f.read().edges, [originalLine]);

  await f.flush(() => f.state().undo());
  await f.autosave();
  assert.equal(note(f.read()), 'initial');
  assertExport(f.read(), newest);

  await f.flush(() => f.state().redo());
  await f.autosave();
  assert.equal(note(f.read()), 'keep this edit');
  assertExport(f.read(), newest);

  // Subsequent explicit deletion after observing the latest export deletes cleanly.
  await f.flush(() => f.state().deleteElements([oldMaterial.id], []));
  await f.autosave();
  assert.equal(downstream(f.read()).length, 0);
  assert.equal(f.read().edges.length, 0);
});

test('PATCH preserves intentional unlink and captures recoverable before_merge snapshot on mixed overlap', async (t) => {
  const f = await fixture(t, { priorExport: true });
  const [line] = f.firstExport.graph.edges;
  await f.flush(() => {
    f.state().removeEdge(line.id);
    f.edit('local text');
  });
  const latest = f.commit(2);
  f.disk.patch(latest.graph.id, {
    baseVersion: latest.graph.version,
    upsertNodes: latest.graph.nodes.map((n) => (
      n.id === 'note' ? { ...n, data: { ...n.data, content: 'agent text' } } : n
    )),
    expectedNodes: { note: latest.graph.nodes.find((n) => n.id === 'note') },
    actor: 'agent-other',
  });
  await f.autosave();

  assert.notEqual(f.persistence.status, 'conflict');
  assert.equal(note(f.read()), 'local text');
  assertExport(f.read(), latest, { linked: false });
  assert.equal(f.read().edges.length, 0);
  assert.ok(f.persistence.mergeNotice?.snapshotId);

  let restored = false;
  await f.flush(async () => {
    restored = await f.persistence.restoreHistorySnapshot(f.persistence.mergeNotice.snapshotId);
  });
  assert.equal(restored, true);
  assert.equal(f.persistence.mergeNotice, null);
  assert.equal(note(f.read()), 'agent text');
  assertExport(f.read(), latest);
});

test('Mixed remote advance (Clip export + Agent edit) via poll protects refreshed Clip material after local delete', async (t) => {
  const f = await fixture(t, { priorExport: true });
  const [oldMaterial] = downstream(f.firstExport.graph);
  const [originalLine] = f.firstExport.graph.edges;
  await f.flush(() => {
    f.state().deleteElements([oldMaterial.id], []);
    f.edit('local note before mixed poll');
  });
  const newest = f.commit(2);
  f.disk.patch(newest.graph.id, {
    baseVersion: newest.graph.version,
    upsertNodes: [{
      id: 'agent_extra',
      type: 'material',
      position: { x: 600, y: 200 },
      data: { materialType: 'text', nodeKind: 'import', content: 'from concurrent agent' },
    }],
    actor: 'agent-mixed',
  });
  // Poll triggers resolveRemoteAdvance on the mixed advance BEFORE local autosave PATCH fires.
  await f.poll();
  await f.autosave();

  const saved = f.read();
  assert.notEqual(f.persistence.status, 'conflict');
  assertExport(saved, newest);
  assertExport(f.state(), newest);
  assert.deepEqual(saved.edges, [originalLine]);
  assert.equal(note(saved), 'local note before mixed poll');
  assert.ok(saved.nodes.some((n) => n.id === 'agent_extra'));
});

test('PATCH Undo never resurrects a superseded obsolete Clip export material', async (t) => {
  const f = await fixture(t, { priorExport: true });
  const [oldMaterial] = downstream(f.firstExport.graph);
  await f.flush(() => f.state().deleteElements([oldMaterial.id], []));
  await f.autosave();
  assert.equal(downstream(f.read()).length, 0);

  f.tickHistory();
  await f.flush(() => f.edit('after deletion'));
  const latest = f.commit(2);
  assert.notEqual(downstream(latest.graph)[0].id, oldMaterial.id);
  await f.poll();
  await f.autosave();
  await f.flush(() => f.state().undo());
  await f.autosave();
  assert.equal(note(f.read()), 'initial');
  assertExport(f.read(), latest);
  await f.flush(() => f.state().undo());
  await f.autosave();
  assertExport(f.read(), latest);
});

test('PATCH Undo of text edited before first Clip open keeps binding and export', async (t) => {
  const f = await fixture(t, { unbound: true });
  await f.flush(() => f.edit('edited before Clip opens'));
  await f.openClip();
  const latest = f.commit(1);
  await f.poll();
  assertExport(f.state(), latest);
  await f.flush(() => f.state().undo());
  await f.autosave();
  const restored = f.read();
  assert.equal(note(restored), 'initial');
  assert.equal(source(restored).data.projectId, source(latest.graph).data.projectId);
  assertExport(restored, latest);
});

test('Switching workspaces while PATCH is in flight isolates refs and histories cleanly', async (t) => {
  const f = await fixture(t);
  await f.flush(() => f.edit('first workspace edit'));
  const release = Promise.withResolvers();
  let blockedOnce = false;
  f.deferPatch(async (_body, path) => {
    if (!blockedOnce && path.endsWith('/ws_patch_first')) {
      blockedOnce = true;
      await release.promise;
    }
  });
  await f.autosave();
  const other = f.seed('ws_patch_second', 'second initial');
  f.persistence.flushPendingSave();
  await f.open(f.read(other.workspaceId));
  await f.flush(() => f.edit('second workspace edit'));
  await f.flush(() => release.resolve());
  await f.autosave();

  assert.equal(note(f.read('ws_patch_first')), 'first workspace edit');
  assert.equal(note(f.read('ws_patch_second')), 'second workspace edit');
  assert.equal(source(f.state()).data.projectId, other.projectId);
  assert.equal(f.state().past.length, 1);
  assert.equal(f.persistence.mergeNotice, null);
});
