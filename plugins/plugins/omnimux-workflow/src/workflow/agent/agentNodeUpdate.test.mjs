import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkflowNodeUpdateTool } from './agentWriteTools.ts';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { createProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';
import { createProjectStore } from '../../projects/ProjectStore.ts';
import { readNodeInputSource } from '../../shared/graph/nodeInputSource.ts';
import { resolveNodeLifecycle } from '../../canvas/editor/utils/nodeMaterialLifecycle.ts';

const slot = 'reference_images';
const catalog = { models: [{
  id: 'muse-video',
  operations: [{
    id: 'video_multi_ref',
    listed: true,
    output: { type: 'video' },
    inputs: [{
      slot, type: 'image', role: 'reference', firstItemRole: 'first_frame', source: 'upstream_edge', min: 2, max: 2,
    }],
  }],
}] };

test('workflow_node_update swaps an ordered pair once, including when a concurrent save wins', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'node-update-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: join(dir, 'workspaces') });
  const ws = store.create();
  const position = { x: 0, y: 0 };
  const imageIds = ['image-one', 'image-two'];
  const images = imageIds.map(id => ({
    id, type: 'material', position,
    data: { materialType: 'image', nodeKind: 'import', mediaUrl: `https://example.test/${id}.png` },
  }));
  const edges = imageIds.map(source => ({
    id: `edge-${source}`, source, target: 'video',
    data: { feedType: 'image', slotBinding: { slot, role: 'reference', type: 'image', mirror: true } },
  }));
  const video = {
    id: 'video', type: 'material', position,
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      prompt: 'Move forward',
      params: { model: 'muse-video', operation: 'video_multi_ref' },
      inputBindingVersion: 1,
      slotBindings: {
        [slot]: edges.map(({ id, source }, ordinal) => ({
          edgeId: id, sourceNodeId: source, role: 'reference', ordinal, pinned: true,
        })),
      },
    },
  };
  const original = store.save(ws.id, { expectedVersion: ws.version, nodes: [...images, video], edges }).snapshot;
  const tool = createWorkflowNodeUpdateTool({
    store, executionManager: {}, mediaDir: join(dir, 'media'), getCatalog: () => catalog,
  });
  const args = { workspace_id: ws.id, node_id: video.id };
  const swap = (first, second) => ({ slot, first_edge_id: edges[first].id, second_edge_id: edges[second].id });
  const orderOf = node => node.data.slotBindings[slot].map(binding => binding.sourceNodeId);
  const savedVideo = () => store.get(ws.id).nodes.find(node => node.id === video.id);

  const mixed = await tool.execute({ ...args, patch: { swap_reference_images: swap(0, 1), prompt: 'Different prompt' } });
  assert.equal(mixed.error, 'invalid-args');
  assert.equal(store.get(ws.id).version, original.version);

  const changed = await tool.execute({ ...args, patch: { swap_reference_images: swap(0, 1) } });
  assert.equal(changed.error, undefined);
  assert.deepEqual(orderOf(changed.node), [...imageIds].reverse());
  assert.deepEqual(orderOf(savedVideo()), [...imageIds].reverse());
  assert.deepEqual(store.get(ws.id).edges, original.edges);

  const repeated = await tool.execute({ ...args, patch: { swap_reference_images: swap(0, 1) } });
  assert.equal(repeated.reasonCode, 'input_changed');
  assert.equal(store.get(ws.id).version, changed.workspace.version);

  const save = store.save.bind(store);
  const concurrentSave = t.mock.method(store, 'save', (id, patch) => {
    save(id, patch); // Simulate the canvas saving the same reorder first.
    return save(id, patch); // The Agent write sees a version conflict.
  });
  const raced = await tool.execute({ ...args, patch: { swap_reference_images: swap(1, 0) } });
  assert.equal(raced.reasonCode, 'input_changed');
  assert.equal(concurrentSave.mock.callCount(), 1);
  assert.deepEqual(orderOf(savedVideo()), imageIds);
  assert.deepEqual(store.get(ws.id).edges, original.edges);
});

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
]);

function setupMediaUpdateHarness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'node-update-media-'));
  const workspacesDir = join(dir, 'workspaces');
  const libraryRoot = join(dir, 'library');
  const filesDir = join(dir, 'files');
  mkdirSync(workspacesDir, { recursive: true });
  mkdirSync(libraryRoot, { recursive: true });
  mkdirSync(filesDir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 20 }));

  const projectStore = createProjectStore({ libraryRoot });
  const resolveProjectRoot = (workspaceId) => projectStore.findByCanvasWorkspaceId(workspaceId);
  const store = createWorkspaceStore({ workspacesDir, resolveProjectRoot });
  const ws = store.create('Media Update Test');
  const projectRoot = join(libraryRoot, ws.id);
  mkdirSync(projectRoot, { recursive: true });
  projectStore.create('Media Update Test', { projectRoot, canvasWorkspaceIds: [ws.id] });
  const assetsStore = createProjectAssetsStore({ workspacesDir, resolveProjectRoot });

  const pngA = join(filesDir, 'hero-a.png');
  const pngB = join(filesDir, 'hero-b.png');
  const mp4 = join(filesDir, 'clip.mp4');
  writeFileSync(pngA, PNG_BYTES);
  writeFileSync(pngB, PNG_BYTES);
  writeFileSync(mp4, MP4_BYTES);

  const fetchLibraryDetail = async (id) => {
    if (id !== 'lib_hero') return null;
    return {
      id: 'lib_hero',
      name: 'Hero Library',
      files: [
        { id: 'f_img_a', real_path: pngA, original_name: 'hero-a.png', kind: 'file', visible: true },
        { id: 'f_img_b', real_path: pngB, original_name: 'hero-b.png', kind: 'file', visible: true },
      ],
    };
  };

  const tool = createWorkflowNodeUpdateTool({
    store,
    executionManager: {},
    mediaDir: join(dir, 'media'),
    assetsStore,
    fetchLibraryDetail,
    getCatalog: () => catalog,
  });

  return { dir, store, ws, assetsStore, tool, pngA, pngB, mp4 };
}

test('workflow_node_update set_media converts empty & configured generate nodes cleanly while preserving downstream edges', async (t) => {
  const { store, ws, assetsStore, tool, pngA, pngB } = setupMediaUpdateHarness(t);

  // Downstream video node whose reference slot depends on image node output
  const upstreamPrompt = {
    id: 'txt-prompt',
    type: 'material',
    position: { x: -300, y: 0 },
    data: { label: '前置提示词', materialType: 'text', nodeKind: 'import', status: 'ready', content: 'draw a mountain' },
  };
  const emptyImg = {
    id: 'img-empty',
    type: 'material',
    position: { x: 40, y: 80 },
    data: {
      label: '分镜主图',
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      status: 'empty',
      prompt: 'old prompt to clear',
      params: { model: 'gpt-image-2.5', aspectRatio: '16:9' },
      executionError: 'previous failure',
      executionErrorDetail: { model: 'gpt-image-2.5', code: 'unknown-group' },
      compat: { status: 'configuration_error', acceptsCurrentInputs: false, readyToSubmit: false, reasonCodes: ['bad'], fingerprint: 'f1', catalogFingerprint: 'c1' },
      slotBindings: { prompt: [{ edgeId: 'e-in', sourceNodeId: 'txt-prompt', outputId: 'out', pinned: true, ordinal: 0, use: 'active' }] },
    },
  };
  const downstreamVideo = {
    id: 'vid-downstream',
    type: 'material',
    position: { x: 420, y: 80 },
    data: {
      label: '下游视频',
      materialType: 'video',
      nodeKind: 'generate',
      selectedTool: 'video-generation',
      status: 'empty',
      prompt: 'animate',
      params: { model: 'muse-video', operation: 'video_multi_ref' },
    },
  };
  const initialEdges = [
    { id: 'e-in', source: 'txt-prompt', target: 'img-empty' },
    { id: 'e-out', source: 'img-empty', target: 'vid-downstream', data: { feedType: 'image', slotBinding: { slot, role: 'reference', type: 'image', mirror: true } } },
  ];
  store.save(ws.id, { expectedVersion: ws.version, nodes: [upstreamPrompt, emptyImg, downstreamVideo], edges: initialEdges });

  // 1. Convert configured/failed generate node with incoming + outgoing edges via local path
  const res = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-empty',
    patch: { set_media: pngA },
  });
  assert.equal(res.error, undefined);
  assert.equal(res.node.id, 'img-empty');
  assert.deepEqual(res.node.position, { x: 40, y: 80 });
  assert.equal(res.node.data.label, '分镜主图');
  assert.equal(res.node.data.nodeKind, 'import');
  assert.equal(res.node.data.selectedTool, 'import');
  assert.equal(res.node.data.status, 'ready');
  assert.equal(res.node.data.isMissing, false);
  assert.equal(res.node.data.mimeType, 'image/png');
  assert.equal(res.node.data.sizeBytes, PNG_BYTES.length);
  assert.match(res.node.data.mediaUrl, /^\/omnimux-workflow\/api\/local-file\?path=/);
  assert.equal(res.node.data.mediaAssets.length, 1);
  assert.equal(res.node.data.mediaAssets[0].type, 'image');
  assert.equal(res.node.data.prompt, undefined);
  assert.deepEqual(res.node.data.params, {});
  assert.equal(res.node.data.executionError, undefined);
  assert.equal(res.node.data.executionErrorDetail, undefined);
  assert.equal(res.node.data.compat, undefined);
  assert.equal(res.node.data.slotBindings, undefined);

  // Incoming edge to converted import node pruned; outgoing edge to downstream video preserved
  const afterConvert = store.get(ws.id);
  assert.deepEqual(afterConvert.edges.map((e) => e.id), ['e-out']);
  assert.equal(afterConvert.edges[0].source, 'img-empty');
  assert.equal(afterConvert.edges[0].target, 'vid-downstream');

  // 2. Replace existing import media via public URL and optional label/position override, clearing stale realPath
  const byUrl = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-empty',
    patch: {
      set_media: { url: 'https://cdn.example.com/replaced.png' },
      label: '新主图',
      position: { x: 120, y: 160 },
    },
  });
  assert.equal(byUrl.error, undefined);
  assert.equal(byUrl.node.data.label, '新主图');
  assert.deepEqual(byUrl.node.position, { x: 120, y: 160 });
  assert.equal(byUrl.node.data.mediaUrl, 'https://cdn.example.com/replaced.png');
  assert.equal(byUrl.node.data.realPath, undefined);
  assert.equal(byUrl.node.data.sizeBytes, null);

  // 3. Replace via library assetId + fileId
  const byLib = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-empty',
    patch: { set_media: { assetId: 'lib_hero', fileId: 'f_img_b' } },
  });
  assert.equal(byLib.error, undefined);
  assert.equal(byLib.node.data.nodeKind, 'import');
  assert.equal(byLib.node.data.mimeType, 'image/png');
  assert.equal(byLib.node.data.sizeBytes, PNG_BYTES.length);
  assert.match(byLib.node.data.mediaUrl, /hero-b\.png/);
  assert.equal(byLib.node.data.label, '新主图');

  // 4. Relink an offline/missing media node via local path and via project assetId
  const doc = await assetsStore.ingest(ws.id, { paths: [pngA] });
  const assetItem = doc.items[0];
  assert.ok(assetItem?.id);

  const cur = store.get(ws.id);
  store.save(ws.id, {
    expectedVersion: cur.version,
    nodes: cur.nodes.map((n) => (n.id === 'img-empty' ? {
      ...n,
      data: { ...n.data, isMissing: true, status: 'offline', mediaUrl: '/omnimux-workflow/api/local-file?path=/missing/old.png' },
    } : n)),
    edges: cur.edges,
  });

  const relinkedPath = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-empty',
    patch: { relink: { path: pngB } },
  });
  assert.equal(relinkedPath.error, undefined);
  assert.equal(relinkedPath.node.data.isMissing, false);
  assert.equal(relinkedPath.node.data.status, 'ready');
  assert.equal(relinkedPath.node.data.nodeKind, 'import');
  assert.match(relinkedPath.node.data.mediaUrl, /hero-b\.png/);

  const relinkedAsset = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-empty',
    patch: { relink: { assetId: assetItem.id } },
  });
  assert.equal(relinkedAsset.error, undefined);
  assert.equal(relinkedAsset.node.data.assetId, assetItem.id);
  assert.equal(relinkedAsset.node.data.relativePath, assetItem.relative_path);
  assert.equal(relinkedAsset.node.data.isMissing, false);
  assert.equal(relinkedAsset.node.data.status, 'ready');
});

test('workflow_node_update clears offline/corrupted/simulated/poster/progress/legacy flags and derived provenance', async (t) => {
  const { store, ws, tool, pngA, pngB, mp4 } = setupMediaUpdateHarness(t);

  const missingFlagImg = {
    id: 'img-flag-missing',
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      label: '探测缺失图',
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      status: 'missing',
      fileMissing: true,
      fileCorrupted: true,
      isOffline: true,
      probeStatus: 'corrupted',
      simulated: true,
      thumbnailUrl: 'https://stale.test/thumb.png',
      outputThumbnailUrl: 'https://stale.test/out-thumb.png',
      coverUrl: 'https://stale.test/cover.png',
      executionProgress: 42,
      executionProgressMessage: 'generating',
      executionPreviewUrl: 'https://stale.test/preview.png',
      url: 'https://stale.test/legacy-url.png',
      path: '/stale/legacy-path.png',
      real_path: '/stale/legacy-real-path.png',
      fileName: 'legacy.png',
      audioExtractActive: true,
      videoExtractActive: true,
      sttActive: true,
      videoDeconstructActive: true,
      videoStoryboardActive: true,
      params: {},
    },
  };
  const clipDerivedVid = {
    id: 'vid-clip-export',
    type: 'material',
    position: { x: 200, y: 0 },
    data: {
      label: '成片输出',
      materialType: 'video',
      nodeKind: 'import',
      selectedTool: 'import',
      status: 'completed',
      origin: 'clip_export',
      sourceCompositionNodeId: 'comp_1',
      sourceVideoNodeId: 'vid_src_1',
      sourceVideoPath: '/stale/source.mp4',
      mediaHandle: { key: 'h1' },
      outputMediaHandle: { key: 'oh1' },
      outputRevision: 7,
      thumbnailUrl: 'https://stale.test/vid-poster.png',
      outputDurationMs: 5000,
      durationMs: 5000,
      probeStatus: 'error',
      fileMissing: true,
      params: {},
    },
  };
  store.save(ws.id, {
    expectedVersion: ws.version,
    nodes: [missingFlagImg, clipDerivedVid],
    edges: [{ id: 'e-clip', source: 'comp_1', target: 'vid-clip-export' }],
  });

  // 1. relink accepts nodes flagged with fileMissing/fileCorrupted/isOffline/probeStatus and clears all of them
  const relinked = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-flag-missing',
    patch: { relink: pngA },
  });
  assert.equal(relinked.error, undefined);
  const relinkedData = new Map(Object.entries(relinked.node.data));
  for (const clearedKey of [
    'fileMissing', 'fileCorrupted', 'isOffline', 'probeStatus', 'simulated',
    'thumbnailUrl', 'outputThumbnailUrl', 'coverUrl',
    'executionProgress', 'executionProgressMessage', 'executionPreviewUrl',
    'url', 'path', 'real_path', 'fileName',
    'audioExtractActive', 'videoExtractActive', 'sttActive', 'videoDeconstructActive', 'videoStoryboardActive',
  ]) {
    assert.equal(relinkedData.get(clearedKey), undefined, `${clearedKey} should be cleared`);
  }
  assert.equal(readNodeInputSource(relinked.node, ws.id).availability, 'ready');
  assert.equal(resolveNodeLifecycle(relinked.node), 'ready');

  // 2. set_media on another media node also strips derived provenance fields so Clip/retry no longer own it
  const replacedClip = await tool.execute({
    workspace_id: ws.id,
    node_id: 'vid-clip-export',
    patch: { set_media: mp4 },
  });
  assert.equal(replacedClip.error, undefined);
  const replacedClipData = new Map(Object.entries(replacedClip.node.data));
  for (const clearedProv of [
    'origin', 'sourceCompositionNodeId', 'sourceVideoNodeId', 'sourceVideoPath',
    'mediaHandle', 'outputMediaHandle', 'outputRevision',
    'thumbnailUrl', 'outputDurationMs', 'durationMs', 'probeStatus', 'fileMissing',
  ]) {
    assert.equal(replacedClipData.get(clearedProv), undefined, `${clearedProv} should be cleared on set_media`);
  }
  assert.equal(store.get(ws.id).edges.length, 0);
  assert.equal(readNodeInputSource(replacedClip.node, ws.id).availability, 'ready');
  assert.equal(resolveNodeLifecycle(replacedClip.node), 'ready');

  // 3. set_media on missing/corrupted flag node with pngB works equally cleanly
  const cur = store.get(ws.id);
  store.save(ws.id, {
    expectedVersion: cur.version,
    nodes: [
      ...cur.nodes,
      {
        id: 'img-probe-err',
        type: 'material',
        position: { x: 400, y: 0 },
        data: { materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', probeStatus: 'error', params: {} },
      },
    ],
    edges: cur.edges,
  });
  const relinkProbeErr = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-probe-err',
    patch: { relink: pngB },
  });
  assert.equal(relinkProbeErr.error, undefined);
  assert.equal(relinkProbeErr.node.data.probeStatus, undefined);
  assert.equal(resolveNodeLifecycle(relinkProbeErr.node), 'ready');
});

test('workflow_node_update set_media, relink, and non-text content enforce safety and argument validation', async (t) => {
  const { store, ws, tool, pngA, pngB, mp4 } = setupMediaUpdateHarness(t);

  const emptyGenImg = {
    id: 'img-gen-empty',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { label: '空生图', materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', params: {} },
  };
  const runningImg = {
    id: 'img-running',
    type: 'material',
    position: { x: 0, y: 200 },
    data: { label: '生成中', materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'generating', executionStatus: 'running', params: {} },
  };
  const textNode = {
    id: 'txt-1',
    type: 'material',
    position: { x: 200, y: 0 },
    data: { label: '文本', materialType: 'text', nodeKind: 'generate', selectedTool: 'text-to-text', status: 'empty', params: {} },
  };
  const videoNode = {
    id: 'vid-1',
    type: 'material',
    position: { x: 400, y: 0 },
    data: { label: '视频', materialType: 'video', nodeKind: 'import', selectedTool: 'import', status: 'offline', isMissing: true, params: {} },
  };

  store.save(ws.id, {
    expectedVersion: ws.version,
    nodes: [emptyGenImg, runningImg, textNode, videoNode],
    edges: [],
  });
  const baselineVersion = store.get(ws.id).version;

  // 1. relink on an empty generate node without prior media -> invalid-args
  const relinkEmpty = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-gen-empty',
    patch: { relink: pngA },
  });
  assert.equal(relinkEmpty.error, 'invalid-args');

  // 2. set_media + relink mutually exclusive -> invalid-args
  const both = await tool.execute({
    workspace_id: ws.id,
    node_id: 'vid-1',
    patch: { set_media: mp4, relink: mp4 },
  });
  assert.equal(both.error, 'invalid-args');

  // 3. set_media / relink combined with prompt/params/tool/content/swap_reference_images -> invalid-args
  for (const conflictPatch of [
    { set_media: pngA, prompt: 'extra' },
    { set_media: pngA, params: { model: 'x' } },
    { set_media: pngA, tool: 'import' },
    { relink: mp4, content: 'text' },
    { relink: mp4, swap_reference_images: { slot: 'reference_images', first_edge_id: 'a', second_edge_id: 'b' } },
  ]) {
    const res = await tool.execute({
      workspace_id: ws.id,
      node_id: 'video' in conflictPatch || 'relink' in conflictPatch ? 'vid-1' : 'img-gen-empty',
      patch: conflictPatch,
    });
    assert.equal(res.error, 'invalid-args');
  }

  // 4. set_media / relink on text node -> invalid-args
  const onText = await tool.execute({
    workspace_id: ws.id,
    node_id: 'txt-1',
    patch: { set_media: pngA },
  });
  assert.equal(onText.error, 'invalid-args');

  // 5. wrong modality (mp4 on image node) -> invalid-args
  const wrongModality = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-gen-empty',
    patch: { set_media: mp4 },
  });
  assert.equal(wrongModality.error, 'invalid-args');

  // 6. active generating / running node -> mutation-rejected
  const onRunning = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-running',
    patch: { set_media: pngA },
  });
  assert.equal(onRunning.error, 'mutation-rejected');
  assert.equal(onRunning.reasonCode, 'node_generating');

  // 7. patch.content on non-text node -> invalid-args (must not silently overwrite)
  const badContentImg = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-gen-empty',
    patch: { content: 'not valid for image' },
  });
  assert.equal(badContentImg.error, 'invalid-args');

  const badContentVid = await tool.execute({
    workspace_id: ws.id,
    node_id: 'vid-1',
    patch: { content: 'not valid for video' },
  });
  assert.equal(badContentVid.error, 'invalid-args');

  // None of the rejected operations bumped workspace version
  assert.equal(store.get(ws.id).version, baselineVersion);

  // 8. Async post-resolution re-validation prevents stale write when node enters generating mid-flight
  const gateResolve = {};
  const gatePromise = new Promise((resolve) => { gateResolve.done = resolve; });
  const racingTool = createWorkflowNodeUpdateTool({
    store,
    executionManager: {},
    mediaDir: join(tmpdir(), 'unused'),
    fetchLibraryDetail: async (id) => {
      gateResolve.started?.();
      await gatePromise;
      return id === 'lib_slow' ? {
        id: 'lib_slow',
        name: 'Slow Asset',
        files: [{ id: 'f1', real_path: pngA, original_name: 'hero-a.png', kind: 'file', visible: true }],
      } : null;
    },
    getCatalog: () => catalog,
  });
  await new Promise((resolve) => {
    gateResolve.started = () => {
      const latest = store.get(ws.id);
      store.save(ws.id, {
        expectedVersion: latest.version,
        nodes: latest.nodes.map((n) => (n.id === 'img-gen-empty' ? { ...n, data: { ...n.data, status: 'generating' } } : n)),
        edges: latest.edges,
      });
      gateResolve.done();
    };
    racingTool.execute({
      workspace_id: ws.id,
      node_id: 'img-gen-empty',
      patch: { set_media: { assetId: 'lib_slow' } },
    }).then((raceResult) => {
      assert.equal(raceResult.error, 'mutation-rejected');
      assert.equal(raceResult.reasonCode, 'node_generating');
      assert.equal(store.get(ws.id).nodes.find((n) => n.id === 'img-gen-empty').data.status, 'generating');
      resolve();
    });
  });

  // 9. Explicit undefined optional conflict fields must not falsely block set_media
  const preUndef = store.get(ws.id);
  store.save(ws.id, {
    expectedVersion: preUndef.version,
    nodes: [
      ...preUndef.nodes,
      {
        id: 'img-undef',
        type: 'material',
        position: { x: 600, y: 0 },
        data: { label: '可选字段空值', materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', params: {} },
      },
    ],
    edges: preUndef.edges,
  });
  const withUndefinedPrompt = await tool.execute({
    workspace_id: ws.id,
    node_id: 'img-undef',
    patch: { set_media: pngB, prompt: undefined },
  });
  assert.equal(withUndefinedPrompt.error, undefined);
  assert.equal(withUndefinedPrompt.node.data.originalName, 'hero-b.png');

  // 10. Deleting workspace while media resolution is in flight returns structured workspace-not-found
  const delWs = store.create('Delete Race Workspace');
  store.save(delWs.id, {
    expectedVersion: delWs.version,
    nodes: [{
      id: 'img-del',
      type: 'material',
      position: { x: 0, y: 0 },
      data: { materialType: 'image', nodeKind: 'generate', selectedTool: 'text-to-image', status: 'empty', params: {} },
    }],
    edges: [],
  });
  let releaseDelete;
  let onDeleteStarted;
  const deleteGate = new Promise((resolve) => { releaseDelete = resolve; });
  const deleteRaceTool = createWorkflowNodeUpdateTool({
    store,
    executionManager: {},
    mediaDir: join(tmpdir(), 'unused'),
    fetchLibraryDetail: async (id) => {
      onDeleteStarted?.();
      await deleteGate;
      return id === 'lib_slow_del' ? {
        id: 'lib_slow_del',
        name: 'Slow Delete Asset',
        files: [{ id: 'f1', real_path: pngA, original_name: 'hero-a.png', kind: 'file', visible: true }],
      } : null;
    },
    getCatalog: () => catalog,
  });
  await new Promise((resolve) => {
    onDeleteStarted = () => {
      store.remove(delWs.id);
      releaseDelete();
    };
    deleteRaceTool.execute({
      workspace_id: delWs.id,
      node_id: 'img-del',
      patch: { set_media: { assetId: 'lib_slow_del' } },
    }).then((delResult) => {
      assert.equal(delResult.error, 'workspace-not-found');
      resolve();
    });
  });
});
