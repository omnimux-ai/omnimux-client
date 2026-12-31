import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspaceStore } from './WorkspaceStore.ts';
import { WorkflowStoreError } from './WorkflowStoreError.ts';

function makeStore(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wf-patch-merge-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: dir });
  const ws = store.create('Concurrent Canvas', 'ws_patch_test01');
  return { dir, store, id: ws.id };
}

function textNode(id, x, y, content, params = {}) {
  return {
    id,
    type: 'material',
    position: { x, y },
    data: {
      materialType: 'text',
      nodeKind: 'import',
      selectedTool: 'text-editor',
      status: 'ready',
      content,
      params,
    },
  };
}

test('disjoint concurrent node and edge patches merge cleanly without overlap', (t) => {
  const { store, id } = makeStore(t);
  store.save(id, {
    expectedVersion: 0,
    nodes: [textNode('a', 0, 0, 'alpha')],
    edges: [],
  });

  // Writer 1 adds node B based on v1.
  const r1 = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [textNode('b', 400, 0, 'beta')],
    actor: 'agent-1',
  });
  assert.equal(r1.workspace.version, 2);
  assert.equal(r1.overlapped, false);
  assert.equal(r1.snapshotCaptured, false);

  // Writer 2 (still at stale v1!) adds node C and edge a->c.
  const r2 = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [textNode('c', 0, 300, 'gamma')],
    upsertEdges: [{ id: 'e-ac', source: 'a', target: 'c' }],
    actor: 'agent-2',
  });
  assert.equal(r2.workspace.version, 3);
  assert.equal(r2.serverAdvanced, true);
  assert.equal(r2.overlapped, false);
  assert.equal(r2.snapshotCaptured, false);
  assert.deepEqual(
    r2.workspace.nodes.map((n) => n.id).sort(),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(r2.workspace.edges.map((e) => e.id), ['e-ac']);
});

test('same-node different fields and nested params merge cleanly without overlap', (t) => {
  const { store, id } = makeStore(t);
  const baseNode = textNode('n1', 100, 100, 'initial', { temperature: 0.2, model: 'm1' });
  store.save(id, { expectedVersion: 0, nodes: [baseNode], edges: [] });

  // Agent 1 updates content and params.model.
  const agentNode = {
    ...baseNode,
    data: {
      ...baseNode.data,
      content: 'agent text',
      params: { temperature: 0.2, model: 'm2' },
    },
  };
  const r1 = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [agentNode],
    expectedNodes: { n1: baseNode },
    actor: 'agent-1',
  });
  assert.equal(r1.overlapped, false);

  // UI (based on v1) moves position atomically and updates params.temperature.
  const uiNode = {
    ...baseNode,
    position: { x: 420, y: 260 },
    data: {
      ...baseNode.data,
      params: { temperature: 0.8, model: 'm1' },
    },
  };
  const r2 = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [uiNode],
    expectedNodes: { n1: baseNode },
    actor: 'ui',
  });
  assert.equal(r2.overlapped, false);
  assert.equal(r2.snapshotCaptured, false);
  const merged = r2.workspace.nodes[0];
  assert.deepEqual(merged.position, { x: 420, y: 260 });
  assert.equal(merged.data.content, 'agent text');
  assert.deepEqual(merged.data.params, { temperature: 0.8, model: 'm2' });
});

test('same-node same-field overlap captures before_merge snapshot and restores monotonically', (t) => {
  const { store, id } = makeStore(t);
  const baseNode = textNode('n1', 0, 0, 'v1 text');
  store.save(id, { expectedVersion: 0, nodes: [baseNode], edges: [] });

  const agentEdit = { ...baseNode, data: { ...baseNode.data, content: 'agent text' } };
  store.patch(id, {
    baseVersion: 1,
    upsertNodes: [agentEdit],
    expectedNodes: { n1: baseNode },
    actor: 'agent-1',
  });

  // UI also edited `content` differently against baseNode (v1).
  const uiEdit = { ...baseNode, data: { ...baseNode.data, content: 'ui text' } };
  const merged = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [uiEdit],
    expectedNodes: { n1: baseNode },
    actor: 'ui',
  });
  assert.equal(merged.overlapped, true);
  assert.deepEqual(merged.overlapNodeIds, ['n1']);
  assert.equal(merged.snapshotCaptured, true);
  assert.ok(merged.historySnapshot);
  assert.equal(merged.historySnapshot.reason, 'before_merge');
  assert.equal(merged.historySnapshot.version, 2);
  assert.equal(merged.workspace.nodes[0].data.content, 'ui text');

  // List history and restore the pre-merge snapshot (which held 'agent text').
  const history = store.history.list(id);
  assert.equal(history.length, 1);
  assert.equal(history[0].id, merged.historySnapshot.id);

  const restored = store.restoreHistorySnapshot(id, merged.historySnapshot.id, { actor: 'ui-restore' });
  assert.equal(restored.workspace.version, 4);
  assert.equal(restored.workspace.nodes[0].data.content, 'agent text');
  assert.equal(restored.backupSnapshot.reason, 'before_restore');
  assert.equal(store.history.list(id).length, 2);
});

test('terminal execution outcome and Clip export receipt survive stale client overlays', (t) => {
  const { store, id } = makeStore(t);
  const runningNode = {
    id: 'comp',
    type: 'video_composition',
    position: { x: 0, y: 0 },
    data: {
      projectId: 'clip_1',
      status: 'rendering',
      executionStatus: 'running',
      lastExecutionId: 'exec_1',
      draftRevision: 1,
      clipExportReceipts: [],
    },
  };
  store.save(id, { expectedVersion: 0, nodes: [runningNode], edges: [] });

  const serverSettled = {
    ...runningNode,
    data: {
      ...runningNode.data,
      status: 'completed',
      executionStatus: 'completed',
      lastExecutionId: 'exec_1',
      executionOutput: { text: 'done' },
      draftRevision: 3,
      clipExportReceipts: [{ exportJobId: 'j1', outputRevision: 'r1' }],
      outputVideoUrl: 'file://out.mp4',
    },
  };
  store.save(id, { expectedVersion: 1, nodes: [serverSettled], edges: [] });

  // Stale UI drags the node while still carrying running/old clip overlay.
  const staleUi = {
    ...runningNode,
    position: { x: 250, y: 120 },
  };
  const result = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [staleUi],
    expectedNodes: { comp: runningNode },
    actor: 'ui',
  });
  const merged = result.workspace.nodes[0];
  assert.deepEqual(merged.position, { x: 250, y: 120 });
  assert.equal(merged.data.executionStatus, 'completed');
  assert.equal(merged.data.draftRevision, 3);
  assert.equal(merged.data.clipExportReceipts.length, 1);
  assert.equal(merged.data.outputVideoUrl, 'file://out.mp4');
});

test('cycle-creating concurrent edge is rejected atomically without mutating disk', (t) => {
  const { store, id } = makeStore(t);
  store.save(id, {
    expectedVersion: 0,
    nodes: [textNode('a', 0, 0, 'A'), textNode('b', 400, 0, 'B')],
    edges: [],
  });
  store.patch(id, {
    baseVersion: 1,
    upsertEdges: [{ id: 'e-ab', source: 'a', target: 'b' }],
  });

  assert.throws(
    () => store.patch(id, {
      baseVersion: 1,
      upsertEdges: [{ id: 'e-ba', source: 'b', target: 'a' }],
    }),
    (err) => err instanceof WorkflowStoreError && err.code === 'mutation-rejected' && err.details?.reasonCode === 'cycle',
  );
  const current = store.get(id);
  assert.equal(current.version, 2);
  assert.deepEqual(current.edges.map((e) => e.id), ['e-ab']);
});

test('operationId replays idempotently and rejects reused key with different payload', (t) => {
  const { store, id } = makeStore(t);
  const payload = {
    baseVersion: 0,
    operationId: 'op_unique_1',
    upsertNodes: [textNode('n1', 10, 20, 'hello')],
  };
  const first = store.patch(id, payload);
  assert.equal(first.workspace.version, 1);
  assert.equal(first.replayed, undefined);

  const replay = store.patch(id, payload);
  assert.equal(replay.replayed, true);
  assert.equal(replay.workspace.version, 1);
  assert.equal(store.get(id).nodes.length, 1);

  assert.throws(
    () => store.patch(id, {
      baseVersion: 0,
      operationId: 'op_unique_1',
      upsertNodes: [textNode('n2', 10, 20, 'different')],
    }),
    (err) => err instanceof WorkflowStoreError && err.code === 'operation_id_conflict',
  );
});

test('stale pre-export deletion protects refreshed Clip export material and durable edge', (t) => {
  const { store, id } = makeStore(t);
  const compNode = {
    id: 'comp',
    type: 'video_composition',
    position: { x: 0, y: 0 },
    data: { projectId: 'clip_1', outputRevision: 'export-1' },
  };
  const oldMaterial = {
    id: 'out_mat',
    type: 'material',
    position: { x: 420, y: 0 },
    data: {
      materialType: 'video',
      origin: 'clip_export',
      sourceCompositionNodeId: 'comp',
      outputRevision: 'export-1',
      mediaUrl: '/omnimux-workflow/api/local-file?path=job-1.mp4&rev=export-1',
    },
  };
  const clipEdge = {
    id: 'clip-edge-1',
    source: 'comp',
    target: 'out_mat',
    sourceHandle: 'out',
    targetHandle: 'in',
  };
  const noteNode = textNode('note', 0, 220, 'initial');
  store.save(id, { expectedVersion: 0, nodes: [compNode, oldMaterial, noteNode], edges: [clipEdge] });

  // Server advances Clip export to export-2.
  const refreshedMaterial = {
    ...oldMaterial,
    data: {
      ...oldMaterial.data,
      outputRevision: 'export-2',
      mediaUrl: '/omnimux-workflow/api/local-file?path=job-2.mp4&rev=export-2',
    },
  };
  store.save(id, {
    expectedVersion: 1,
    nodes: [{ ...compNode, data: { ...compNode.data, outputRevision: 'export-2' } }, refreshedMaterial, noteNode],
    edges: [clipEdge],
  });

  // Stale client deletes oldMaterial (expecting export-1) while also editing note.
  const patched = store.patch(id, {
    baseVersion: 1,
    deleteNodeIds: ['out_mat'],
    deleteEdgeIds: ['clip-edge-1'],
    upsertNodes: [{ ...noteNode, data: { ...noteNode.data, content: 'updated note' } }],
    expectedNodes: { out_mat: oldMaterial, note: noteNode },
    expectedEdges: { 'clip-edge-1': clipEdge },
    actor: 'ui',
  });
  assert.equal(patched.overlapped, false);
  assert.ok(patched.workspace.nodes.some((n) => n.id === 'out_mat' && n.data.outputRevision === 'export-2'));
  assert.ok(patched.workspace.edges.some((e) => e.id === 'clip-edge-1'));
  assert.equal(patched.workspace.nodes.find((n) => n.id === 'note').data.content, 'updated note');

  // Intentional unlink (without deleting the material) still deletes the edge cleanly.
  const unlinked = store.patch(id, {
    baseVersion: patched.workspace.version,
    deleteEdgeIds: ['clip-edge-1'],
    expectedEdges: { 'clip-edge-1': clipEdge },
    actor: 'ui',
  });
  assert.equal(unlinked.workspace.edges.length, 0);
  assert.ok(unlinked.workspace.nodes.some((n) => n.id === 'out_mat'));

  // Fresh post-export deletion (expectedNodes matches export-2) deletes the material cleanly.
  const deleted = store.patch(id, {
    baseVersion: unlinked.workspace.version,
    deleteNodeIds: ['out_mat'],
    expectedNodes: { out_mat: refreshedMaterial },
    actor: 'ui',
  });
  assert.equal(deleted.workspace.nodes.some((n) => n.id === 'out_mat'), false);
});

test('deleting source video_composition alongside stale Clip material never leaves a dangling edge', (t) => {
  const { store, id } = makeStore(t);
  const compNode = {
    id: 'comp',
    type: 'video_composition',
    position: { x: 0, y: 0 },
    data: { projectId: 'clip_1', outputRevision: 'export-1' },
  };
  const oldMaterial = {
    id: 'out_mat',
    type: 'material',
    position: { x: 420, y: 0 },
    data: {
      materialType: 'video',
      origin: 'clip_export',
      sourceCompositionNodeId: 'comp',
      outputRevision: 'export-1',
      mediaUrl: '/omnimux-workflow/api/local-file?path=job-1.mp4&rev=export-1',
    },
  };
  const clipEdge = {
    id: 'clip-edge-1',
    source: 'comp',
    target: 'out_mat',
    sourceHandle: 'out',
    targetHandle: 'in',
  };
  store.save(id, { expectedVersion: 0, nodes: [compNode, oldMaterial], edges: [clipEdge] });
  store.save(id, {
    expectedVersion: 1,
    nodes: [
      { ...compNode, data: { ...compNode.data, outputRevision: 'export-2' } },
      { ...oldMaterial, data: { ...oldMaterial.data, outputRevision: 'export-2', mediaUrl: '/omnimux-workflow/api/local-file?path=job-2.mp4&rev=export-2' } },
    ],
    edges: [clipEdge],
  });

  const patched = store.patch(id, {
    baseVersion: 1,
    deleteNodeIds: ['comp', 'out_mat'],
    deleteEdgeIds: ['clip-edge-1'],
    expectedNodes: { comp: compNode, out_mat: oldMaterial },
    expectedEdges: { 'clip-edge-1': clipEdge },
  });
  assert.equal(patched.workspace.nodes.some((n) => n.id === 'comp'), false);
  assert.equal(patched.workspace.edges.some((e) => e.id === 'clip-edge-1'), false);
});

test('intentional clear of terminal executionStatus succeeds and higher draftRevision never reverts newer receipts', (t) => {
  const { store, id } = makeStore(t);
  const completedNode = {
    id: 'gen1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType: 'image',
      executionStatus: 'completed',
      lastExecutionId: 'exec_1',
      taskId: 'task_1',
      generatedContent: 'old output',
      mediaUrl: 'https://example.com/old.png',
    },
  };
  const compNode = {
    id: 'comp',
    type: 'video_composition',
    position: { x: 300, y: 0 },
    data: {
      projectId: 'clip_2',
      draftRevision: 5,
      clipExportReceipts: [{ exportJobId: 'j1', outputRevision: 'r1' }],
      outputThumbnailUrl: 'https://example.com/old-thumb.jpg',
    },
  };
  store.save(id, { expectedVersion: 0, nodes: [completedNode, compNode], edges: [] });

  // No concurrent writer: user explicitly clears execution outcome on replacement.
  const clearedNode = {
    id: 'gen1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      materialType: 'image',
      mediaUrl: 'https://example.com/new.png',
    },
  };
  const cleared = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [clearedNode],
    expectedNodes: { gen1: completedNode },
  });
  const savedGen = cleared.workspace.nodes.find((n) => n.id === 'gen1');
  assert.equal(savedGen.data.executionStatus, undefined);
  assert.equal(savedGen.data.taskId, undefined);
  assert.equal(savedGen.data.mediaUrl, 'https://example.com/new.png');

  // Incoming carries a newer receipt list while server has a higher draftRevision (without thumbnail).
  const serverComp = cleared.workspace.nodes.find((n) => n.id === 'comp');
  store.save(id, {
    expectedVersion: cleared.workspace.version,
    nodes: [
      savedGen,
      {
        ...serverComp,
        data: {
          projectId: 'clip_2',
          draftRevision: 9,
          clipExportReceipts: [{ exportJobId: 'j1', outputRevision: 'r1' }],
        },
      },
    ],
    edges: [],
  });
  const incomingComp = {
    ...compNode,
    data: {
      projectId: 'clip_2',
      draftRevision: 5,
      clipExportReceipts: [
        { exportJobId: 'j1', outputRevision: 'r1' },
        { exportJobId: 'j2', outputRevision: 'r2' },
      ],
      outputThumbnailUrl: 'https://example.com/stale-thumb.jpg',
    },
  };
  const merged = store.patch(id, {
    baseVersion: cleared.workspace.version,
    upsertNodes: [incomingComp],
    expectedNodes: { comp: compNode },
  });
  const finalComp = merged.workspace.nodes.find((n) => n.id === 'comp');
  assert.equal(finalComp.data.draftRevision, 9);
  assert.equal(finalComp.data.clipExportReceipts.length, 2);
});

test('shouldProtectClipReceipts drops stale Clip keys removed on server', (t) => {
  const { store, id } = makeStore(t);
  const baseComp = {
    id: 'comp',
    type: 'video_composition',
    position: { x: 0, y: 0 },
    data: {
      projectId: 'clip_3',
      draftRevision: 1,
      clipExportReceipts: [{ exportJobId: 'j1', outputRevision: 'r1' }],
      outputThumbnailUrl: 'https://example.com/old-thumb.jpg',
    },
  };
  store.save(id, { expectedVersion: 0, nodes: [baseComp], edges: [] });
  store.save(id, {
    expectedVersion: 1,
    nodes: [{
      ...baseComp,
      data: {
        projectId: 'clip_3',
        draftRevision: 2,
        clipExportReceipts: [
          { exportJobId: 'j1', outputRevision: 'r1' },
          { exportJobId: 'j2', outputRevision: 'r2' },
        ],
      },
    }],
    edges: [],
  });
  const patched = store.patch(id, {
    baseVersion: 1,
    upsertNodes: [{ ...baseComp, position: { x: 40, y: 40 } }],
    expectedNodes: { comp: baseComp },
  });
  const finalComp = patched.workspace.nodes[0];
  assert.equal(finalComp.data.clipExportReceipts.length, 2);
  assert.equal(finalComp.data.outputThumbnailUrl, undefined);
});
