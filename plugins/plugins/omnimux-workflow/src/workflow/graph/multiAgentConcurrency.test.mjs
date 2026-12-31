import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { createWorkspaceSSEPublisher } from '../workspace/WorkspaceSSE.ts';
import { computeNodeFingerprint } from './GraphMutator.ts';
import { estimateNodeSize } from './agentLayout.ts';
import {
  createWorkflowGraphMutateTool,
  createWorkflowNodeAddTool,
  createWorkflowNodeUpdateTool,
} from '../agent/agentWriteTools.ts';

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.w
    && a.x + a.w > b.x
    && a.y < b.y + b.h
    && a.y + a.h > b.y
  );
}

function makeFixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wf-multi-agent-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: dir });
  const ws = store.create('Multi Agent Canvas', 'ws_multi_01');
  const deps = {
    store,
    gateway: { mode: 'mock', generate: async () => ({ text: 'ok' }) },
    mediaDir: dir,
    executionManager: {},
    catalog: null,
  };
  return { dir, store, ws, deps };
}

test('parallel async workflow_node_add calls never stack coordinates', async (t) => {
  const { dir, store, ws, deps } = makeFixture(t);
  const samplePngPath = join(dir, 'sample.png');
  writeFileSync(
    samplePngPath,
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  );
  let callIndex = 0;
  const delays = [40, 5, 25, 10];
  deps.fetchLibraryDetail = async (assetId) => {
    const delay = delays[callIndex++ % delays.length];
    await new Promise((resolve) => setTimeout(resolve, delay));
    return {
      id: assetId,
      type: 'image',
      name: `${assetId}.png`,
      files: [{ id: `file_${assetId}`, original_name: `${assetId}.png`, real_path: samplePngPath, visible: true }],
    };
  };
  const addTool = createWorkflowNodeAddTool(deps);

  const results = await Promise.all([
    addTool.execute({ workspace_id: ws.id, material_type: 'image', label: 'A', source: { assetId: 'ast_a' } }, { session: { id: 'sess-a' } }),
    addTool.execute({ workspace_id: ws.id, material_type: 'image', label: 'B', source: { assetId: 'ast_b' } }, { session: { id: 'sess-b' } }),
    addTool.execute({ workspace_id: ws.id, material_type: 'image', label: 'C', source: { assetId: 'ast_c' } }, { session: { id: 'sess-c' } }),
    addTool.execute({ workspace_id: ws.id, material_type: 'image', label: 'D', source: { assetId: 'ast_d' } }, { session: { id: 'sess-d' } }),
  ]);

  for (const res of results) {
    assert.equal(res.error, undefined, `unexpected error: ${res.message}`);
    assert.ok(res.node?.id);
  }
  const latest = store.get(ws.id);
  assert.equal(latest.nodes.length, 4);
  const rects = latest.nodes.map((node) => ({ ...node.position, ...estimateNodeSize(node) }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      assert.equal(rectsOverlap(rects[i], rects[j]), false, `nodes ${i} and ${j} overlap`);
    }
  }
});

test('parallel workflow_node_update merges distinct params keys without overwriting each other', async (t) => {
  const { store, ws, deps } = makeFixture(t);
  const addTool = createWorkflowNodeAddTool(deps);
  const updateTool = createWorkflowNodeUpdateTool(deps);

  const added = await addTool.execute({ workspace_id: ws.id, material_type: 'text', prompt: 'hello' });
  const nodeId = added.node.id;

  const [r1, r2] = await Promise.all([
    updateTool.execute({ workspace_id: ws.id, node_id: nodeId, patch: { params: { temperature: 0.7 } } }),
    updateTool.execute({ workspace_id: ws.id, node_id: nodeId, patch: { params: { maxTokens: 512 } } }),
  ]);
  assert.equal(r1.error, undefined);
  assert.equal(r2.error, undefined);

  const node = store.get(ws.id).nodes.find((n) => n.id === nodeId);
  assert.equal(node.data.params.temperature, 0.7);
  assert.equal(node.data.params.maxTokens, 512);
});

test('workflow_graph_mutate handles ref_id wiring, idempotency, cycle rejection, and expected_node_hashes', async (t) => {
  const { store, ws, deps } = makeFixture(t);
  const mutateTool = createWorkflowGraphMutateTool(deps);

  const batchArgs = {
    workspace_id: ws.id,
    operation_id: 'batch_op_1',
    add_nodes: [
      { ref_id: 'script', material_type: 'text', content: 'scene script', label: 'Script' },
      { ref_id: 'frame1', material_type: 'image', prompt: 'wide shot', label: 'Shot 1' },
      { ref_id: 'frame2', material_type: 'image', prompt: 'close up', label: 'Shot 2' },
    ],
    add_edges: [
      { source: 'script', target: 'frame1' },
      { source: 'script', target: 'frame2' },
    ],
  };

  const events = [];
  const off = store.events.subscribe(ws.id, (evt) => events.push(evt));
  t.after(off);
  const first = await mutateTool.execute(batchArgs, { session: { id: 'sess-batch' } });
  assert.equal(first.error, undefined, first.message);
  assert.equal(first.createdNodeIds.length, 3);
  assert.equal(first.addedEdges, 2);
  assert.ok(first.refMap.script && first.refMap.frame1 && first.refMap.frame2);
  assert.equal(events[0]?.actor, 'sess-batch');

  // Idempotent retry replays full metadata without creating duplicates.
  const retry = await mutateTool.execute(batchArgs, { session: { id: 'sess-batch' } });
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.refMap, first.refMap);
  assert.deepEqual(retry.createdNodeIds, first.createdNodeIds);
  assert.equal(retry.addedEdges, first.addedEdges);
  assert.equal(retry.skippedEdges, first.skippedEdges);
  assert.equal(store.get(ws.id).nodes.length, 3);
  assert.equal(store.get(ws.id).edges.length, 2);

  // Cycle edge fails atomically without mutating store.
  const versionBeforeCycle = store.get(ws.id).version;
  const cycleRes = await mutateTool.execute({
    workspace_id: ws.id,
    add_nodes: [{ ref_id: 'orphan', material_type: 'text', content: 'should not persist' }],
    add_edges: [{ source: first.refMap.frame1, target: first.refMap.script }],
  });
  assert.equal(cycleRes.error, 'mutation-rejected');
  assert.equal(cycleRes.reasonCode, 'cycle');
  assert.equal(store.get(ws.id).version, versionBeforeCycle);
  assert.equal(store.get(ws.id).nodes.length, 3);

  // expected_node_hashes catches stale node updates with structured conflict payload.
  const scriptNode = store.get(ws.id).nodes.find((n) => n.id === first.refMap.script);
  const realHash = computeNodeFingerprint(scriptNode);
  const staleRes = await mutateTool.execute({
    workspace_id: ws.id,
    expected_node_hashes: { [scriptNode.id]: '0000000000000000' },
    update_nodes: [{ node_id: scriptNode.id, patch: { content: 'new script' } }],
  });
  assert.equal(staleRes.error, 'entity_conflict');
  assert.equal(staleRes.conflicts[0].nodeId, scriptNode.id);
  assert.equal(staleRes.conflicts[0].currentHash, realHash);

  const okRes = await mutateTool.execute({
    workspace_id: ws.id,
    expected_node_hashes: { [scriptNode.id]: realHash },
    update_nodes: [{ node_id: scriptNode.id, patch: { content: 'updated script' } }],
  });
  assert.equal(okRes.error, undefined);
  assert.equal(store.get(ws.id).nodes.find((n) => n.id === scriptNode.id).data.content, 'updated script');
});

test('WorkspaceSSEPublisher streams ready and workspace_updated events and cleans up on close', (t) => {
  const { store, ws } = makeFixture(t);
  const chunks = [];
  const res = Object.assign(new EventEmitter(), {
    writeHead() {},
    write(chunk) { chunks.push(String(chunk)); },
    end() {},
  });

  createWorkspaceSSEPublisher(res, {
    workspaceId: ws.id,
    currentVersion: ws.version,
    events: store.events,
    heartbeatMs: 60_000,
  });
  assert.equal(store.events.listenerCount(ws.id), 1);

  store.patch(ws.id, {
    baseVersion: 0,
    actor: 'agent-sse',
    upsertNodes: [{ id: 'n_sse', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', content: 'hi' } }],
  });
  const streamText = chunks.join('');
  assert.match(streamText, /event: ready/);
  assert.match(streamText, /event: workspace_updated/);
  assert.match(streamText, /"actor":"agent-sse"/);

  res.emit('close');
  assert.equal(store.events.listenerCount(ws.id), 0);
});

test('removing an unbound workspace clears its in-memory idempotency cache', (t) => {
  const { store, ws } = makeFixture(t);
  store.patch(ws.id, {
    baseVersion: 0,
    operationId: 'op_reuse_after_delete',
    upsertNodes: [{ id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', content: 'first' } }],
  });
  store.remove(ws.id);
  store.create('Recreated', ws.id);
  const recreated = store.patch(ws.id, {
    baseVersion: 0,
    operationId: 'op_reuse_after_delete',
    upsertNodes: [{ id: 'n2', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', content: 'second' } }],
  });
  assert.equal(recreated.replayed, undefined);
  assert.deepEqual(store.get(ws.id).nodes.map((n) => n.id), ['n2']);
});
