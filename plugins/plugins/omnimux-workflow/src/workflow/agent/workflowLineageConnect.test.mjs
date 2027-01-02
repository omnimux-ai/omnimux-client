/**
 * Regression tests for #1830 (fingerprint 9362bf793c8bb257):
 * - Video-derived lineage nodes (e.g. video_frame_capture) can be created or
 *   tagged via Agent write tools (workflow_node_add / workflow_node_update /
 *   workflow_graph_mutate), connected via workflow_connect, and remain excluded
 *   from execution subgraphs.
 * - Ordinary video -> image and invalid source/target combinations stay rejected
 *   with type_contract and return actionable self-healing diagnostic details.
 * - Invalid, inactive, mismatched, non-import, or conflicting origin inputs fail
 *   closed with invalid-args without weakening existing set_media clearing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as host from '../../../dist/index.js';
import { validateCanvasConnectionStructure } from '../../shared/graph/canvasConnectionStructure.ts';
import { resolveExecutionSubgraph } from '../execution/subgraph.ts';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function assertLosslessJson(value, path = '$') {
  if (value === undefined) {
    assert.fail(`unexpected undefined at ${path}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assert.equal(Object.hasOwn(value, i), true, `sparse array hole at ${path}.${i}`);
      assertLosslessJson(value.at(i), `${path}.${i}`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertLosslessJson(v, `${path}.${k}`);
    }
  }
}

function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-lineage-connect-'));
  const libraryRoot = join(dir, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  const tools = [];
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
    systemPrompt: { section() { return () => {}; } },
    get() { return undefined; },
  };
  const dispose = host.mountWorkflowHost(ctx, {
    paths: {
      root: dir,
      workspacesDir: join(dir, 'workspaces'),
      executionsDir: join(dir, 'executions'),
      mediaDir: join(dir, 'media'),
    },
    libraryRoot,
    gateway: host.createMockGateway({ minLatencyMs: 5, maxLatencyMs: 10 }),
  });
  const tool = (name) => {
    const found = tools.find((entry) => entry.name === name);
    if (!found) throw new Error(`tool ${name} not registered`);
    return found;
  };
  const store = host.createWorkspaceStore({
    workspacesDir: join(dir, 'workspaces'),
    resolveProjectRoot: (id) => host.createProjectStore({ libraryRoot }).findByCanvasWorkspaceId(id),
  });
  const pngPath = join(dir, 'frame.png');
  writeFileSync(pngPath, PNG_BYTES);
  return {
    dir,
    libraryRoot,
    pngPath,
    store,
    tool,
    cleanup: () => {
      dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function bindProject(h, workspaceId) {
  const projectRoot = join(h.libraryRoot, workspaceId);
  mkdirSync(projectRoot, { recursive: true });
  host.createProjectStore({ libraryRoot: h.libraryRoot }).create('血缘测试', {
    projectRoot,
    canvasWorkspaceIds: [workspaceId],
  });
}

test('workflow_node_add and workflow_graph_mutate support active video lineage origins for non-executing video->image edges', async () => {
  const h = makeHarness();
  try {
    const created = await h.tool('workflow_create').execute({ name: 'lineage-ws' });
    assertLosslessJson(created);
    const wsId = created.workspace.id;
    bindProject(h, wsId);

    const video = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'video',
      tool: 'import',
      label: '源视频',
    });
    assert.equal(video.error, undefined);

    const frame = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      source: h.pngPath,
      origin: 'video_frame_capture',
      label: '截取帧',
    });
    assertLosslessJson(frame);
    assert.equal(frame.error, undefined, JSON.stringify(frame));
    assert.equal(frame.node.data.nodeKind, 'import');
    assert.equal(frame.node.data.origin, 'video_frame_capture');

    const linked = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: video.node.id,
      target: frame.node.id,
    });
    assertLosslessJson(linked);
    assert.equal(linked.error, undefined, JSON.stringify(linked));

    const introFrame = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'import',
      origin: 'video_creative_intro_frame',
    });
    assert.equal(introFrame.error, undefined, JSON.stringify(introFrame));
    const introLinked = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: video.node.id,
      target: introFrame.node.id,
    });
    assert.equal(introLinked.error, undefined, JSON.stringify(introLinked));

    // Active non-image lineage origins on import nodes also wire as non-executing lineage edges.
    const trimmed = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'video',
      tool: 'import',
      origin: 'video_trim',
    });
    assert.equal(trimmed.error, undefined, JSON.stringify(trimmed));
    assert.equal(trimmed.node.data.origin, 'video_trim');
    assert.equal((await h.tool('workflow_connect').execute({ workspace_id: wsId, source: video.node.id, target: trimmed.node.id })).error, undefined);

    const sepAudio = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'audio',
      tool: 'import',
      origin: 'video_separate_audio',
    });
    assert.equal(sepAudio.error, undefined, JSON.stringify(sepAudio));
    assert.equal((await h.tool('workflow_connect').execute({ workspace_id: wsId, source: video.node.id, target: sepAudio.node.id })).error, undefined);

    const transcript = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      content: '台词文本',
      origin: 'video_transcribe',
    });
    assert.equal(transcript.error, undefined, JSON.stringify(transcript));
    assert.equal(transcript.node.data.nodeKind, 'import');
    assert.equal(transcript.node.data.origin, 'video_transcribe');
    assert.equal((await h.tool('workflow_connect').execute({ workspace_id: wsId, source: video.node.id, target: transcript.node.id })).error, undefined);

    // Atomic batch creation and lineage wiring via workflow_graph_mutate.
    const batch = await h.tool('workflow_graph_mutate').execute({
      workspace_id: wsId,
      add_nodes: [{
        ref_id: 'shot_frame',
        material_type: 'image',
        tool: 'import',
        origin: 'video_frame_capture',
      }],
      add_edges: [{
        source: video.node.id,
        target: 'shot_frame',
      }],
    });
    assertLosslessJson(batch);
    assert.equal(batch.error, undefined, JSON.stringify(batch));
    assert.equal(batch.addedEdges, 1);

    // Non-executing lineage edges stay excluded from execution subgraph.
    const snap = h.store.get(wsId);
    for (const derivedId of [frame.node.id, introFrame.node.id, trimmed.node.id, sepAudio.node.id, transcript.node.id]) {
      const subset = resolveExecutionSubgraph({
        nodes: snap.nodes,
        edges: snap.edges,
        executionMode: 'subset',
        nodeIds: [derivedId],
      });
      assert.deepEqual(subset.nodes.map((n) => n.id), [derivedId]);
      assert.deepEqual(subset.edges, []);
    }
  } finally {
    h.cleanup();
  }
});

test('workflow_node_update tags an existing import image node with video_frame_capture so workflow_connect succeeds', async () => {
  const h = makeHarness();
  try {
    const created = await h.tool('workflow_create').execute({ name: 'update-origin-ws' });
    const wsId = created.workspace.id;
    bindProject(h, wsId);

    const video = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'video',
      tool: 'import',
    });
    const plainImg = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'import',
    });

    // Rejected before origin is tagged.
    const before = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: video.node.id,
      target: plainImg.node.id,
    });
    assertLosslessJson(before);
    assert.equal(before.error, 'mutation-rejected');
    assert.equal(before.reasonCode, 'type_contract');
    assert.match(before.message, /video -> image/);
    assert.match(before.message, /nodeKind=import/);
    assert.match(before.message, /origin=none/);
    assert.match(before.message, /video_frame_capture/);
    assert.match(before.message, /video_creative_intro_frame/);

    const patched = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: plainImg.node.id,
      patch: { origin: 'video_frame_capture' },
    });
    assertLosslessJson(patched);
    assert.equal(patched.error, undefined, JSON.stringify(patched));
    assert.equal(patched.node.data.origin, 'video_frame_capture');

    const after = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: video.node.id,
      target: plainImg.node.id,
    });
    assertLosslessJson(after);
    assert.equal(after.error, undefined, JSON.stringify(after));

    // Replacing media via set_media must keep clearing derived provenance and incoming edges.
    const replaced = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: plainImg.node.id,
      patch: { set_media: h.pngPath },
    });
    assert.equal(replaced.error, undefined, JSON.stringify(replaced));
    assert.equal(replaced.node.data.origin, undefined);
    assert.equal(h.store.get(wsId).edges.length, 0);

    // Atomic batch update_nodes tagging origin + add_edges in one commit.
    const batchUpdate = await h.tool('workflow_graph_mutate').execute({
      workspace_id: wsId,
      update_nodes: [{ node_id: plainImg.node.id, patch: { origin: 'video_frame_capture' } }],
      add_edges: [{ source: video.node.id, target: plainImg.node.id }],
    });
    assert.equal(batchUpdate.error, undefined, JSON.stringify(batchUpdate));
    assert.equal(batchUpdate.addedEdges, 1);

    // Text lineage node clears origin when transitioning back to generate mode.
    const textEmpty = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      content: '字幕内容',
      origin: 'video_transcribe',
    });
    const clearedByEmpty = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textEmpty.node.id,
      patch: { content: '' },
    });
    assert.equal(clearedByEmpty.error, undefined, JSON.stringify(clearedByEmpty));
    assert.equal(clearedByEmpty.node.data.origin, undefined);

    const textPrompt = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'text',
      content: '字幕内容',
      origin: 'video_transcribe',
    });
    const clearedByPrompt = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: textPrompt.node.id,
      patch: { prompt: '重新生成文案' },
    });
    assert.equal(clearedByPrompt.error, undefined, JSON.stringify(clearedByPrompt));
    assert.equal(clearedByPrompt.node.data.origin, undefined);
  } finally {
    h.cleanup();
  }
});

test('workflow_connect keeps rejecting invalid pairs with actionable type_contract diagnostics', async () => {
  const h = makeHarness();
  try {
    const created = await h.tool('workflow_create').execute({ name: 'reject-diag-ws' });
    const wsId = created.workspace.id;

    const video = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'video',
      tool: 'import',
    });
    const genImage = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'image-to-image',
    });
    const audio = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'audio',
      tool: 'import',
    });

    const videoToGenImg = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: video.node.id,
      target: genImage.node.id,
    });
    assert.equal(videoToGenImg.error, 'mutation-rejected');
    assert.equal(videoToGenImg.reasonCode, 'type_contract');
    assert.match(videoToGenImg.message, /nodeKind=generate/);
    assert.match(videoToGenImg.message, /accepted \[text, image\]/);
    assert.match(videoToGenImg.message, /video_frame_capture/);

    const audioToGenImg = await h.tool('workflow_connect').execute({
      workspace_id: wsId,
      source: audio.node.id,
      target: genImage.node.id,
    });
    assert.equal(audioToGenImg.error, 'mutation-rejected');
    assert.equal(audioToGenImg.reasonCode, 'type_contract');
    assert.match(audioToGenImg.message, /audio/);
    assert.match(audioToGenImg.message, /image/);
    assert.match(audioToGenImg.message, /accepted \[text, image\]/);

    // Direct structure validation detail for video_composition -> video_frame_capture.
    const compNode = { id: 'comp-1', type: 'video_composition', position: { x: 0, y: 0 }, data: {} };
    const captureNode = {
      id: 'cap-1',
      type: 'material',
      position: { x: 200, y: 0 },
      data: { materialType: 'image', nodeKind: 'import', selectedTool: 'import', origin: 'video_frame_capture' },
    };
    const compVerdict = validateCanvasConnectionStructure(
      { source: 'comp-1', target: 'cap-1' },
      [compNode, captureNode],
      [],
    );
    assert.equal(compVerdict.valid, false);
    assert.equal(compVerdict.reasonCode, 'type_contract');
    assert.match(compVerdict.detail ?? '', /video_composition/);
    assert.match(compVerdict.detail ?? '', /material\/video/);

    // workflow_connect description explicitly documents the video->image lineage exception.
    assert.match(h.tool('workflow_connect').description, /video_frame_capture/);
  } finally {
    h.cleanup();
  }
});

test('origin validation rejects unknown, protected, inactive, mismatched, non-import, and conflicting inputs', async () => {
  const h = makeHarness();
  try {
    const created = await h.tool('workflow_create').execute({ name: 'origin-guard-ws' });
    const wsId = created.workspace.id;
    bindProject(h, wsId);

    const invalidAdds = [
      { material_type: 'image', tool: 'import', origin: 'arbitrary_origin' },
      { material_type: 'video', tool: 'import', origin: 'clip_export' },
      { material_type: 'video', tool: 'import', origin: 'video_depth' },
      { material_type: 'image', tool: 'import', origin: '' },
      { material_type: 'image', tool: 'import', origin: 123 },
      { material_type: 'video', tool: 'import', origin: 'video_frame_capture' },
      { material_type: 'image', tool: 'text-to-image', origin: 'video_frame_capture' },
      { material_type: 'image', origin: 'video_frame_capture' },
      { material_type: 'text', prompt: '生成文本', origin: 'video_transcribe' },
    ];
    for (const payload of invalidAdds) {
      const res = await h.tool('workflow_node_add').execute({ workspace_id: wsId, ...payload });
      assertLosslessJson(res);
      assert.equal(res.error, 'invalid-args', `expected invalid-args for ${JSON.stringify(payload)}, got ${JSON.stringify(res)}`);
    }

    const batchBad = await h.tool('workflow_graph_mutate').execute({
      workspace_id: wsId,
      add_nodes: [{ material_type: 'image', tool: 'import', origin: 'video_depth' }],
    });
    assert.equal(batchBad.error, 'invalid-args');

    const imgImport = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'import',
    });
    const imgLineage = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'import',
      origin: 'video_frame_capture',
    });
    const imgGen = await h.tool('workflow_node_add').execute({
      workspace_id: wsId,
      material_type: 'image',
      tool: 'text-to-image',
    });

    // Non-material node carrying materialType/nodeKind must still reject patch.origin.
    const curSnap = h.store.get(wsId);
    h.store.save(wsId, {
      expectedVersion: curSnap.version,
      nodes: [
        ...curSnap.nodes,
        {
          id: 'comp-non-mat',
          type: 'video_composition',
          position: { x: 400, y: 0 },
          data: { materialType: 'image', nodeKind: 'import', selectedTool: 'import' },
        },
      ],
      edges: curSnap.edges,
    });

    const invalidPatches = [
      { node_id: imgImport.node.id, patch: { origin: 'clip_export' } },
      { node_id: imgImport.node.id, patch: { origin: 'video_trim' } },
      { node_id: imgImport.node.id, patch: { origin: 'video_depth' } },
      { node_id: imgImport.node.id, patch: { origin: '' } },
      { node_id: imgGen.node.id, patch: { origin: 'video_frame_capture' } },
      { node_id: imgLineage.node.id, patch: { tool: 'text-to-image' } },
      { node_id: imgLineage.node.id, patch: { tool: 'text-to-image', origin: 'video_frame_capture' } },
      { node_id: imgImport.node.id, patch: { set_media: h.pngPath, origin: 'video_frame_capture' } },
      { node_id: imgImport.node.id, patch: { relink: h.pngPath, origin: 'video_frame_capture' } },
      {
        node_id: imgImport.node.id,
        patch: {
          origin: 'video_frame_capture',
          swap_reference_images: { slot: 'refs', first_edge_id: 'e1', second_edge_id: 'e2' },
        },
      },
      { node_id: 'comp-non-mat', patch: { origin: 'video_frame_capture' } },
    ];
    for (const payload of invalidPatches) {
      const res = await h.tool('workflow_node_update').execute({ workspace_id: wsId, ...payload });
      assertLosslessJson(res);
      assert.equal(res.error, 'invalid-args', `expected invalid-args for ${JSON.stringify(payload)}, got ${JSON.stringify(res)}`);
    }

    // Hint on an existing generate media node points to creating an import node or running set_media first.
    const genWithImportHint = await h.tool('workflow_node_update').execute({
      workspace_id: wsId,
      node_id: imgGen.node.id,
      patch: { tool: 'import', origin: 'video_frame_capture' },
    });
    assert.equal(genWithImportHint.error, 'invalid-args');
    assert.match(genWithImportHint.message, /set_media/);
  } finally {
    h.cleanup();
  }
});
