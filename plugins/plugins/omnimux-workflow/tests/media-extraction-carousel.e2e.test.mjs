/**
 * End-to-end integration test:
 * TikTok /photo/ carousel extraction route -> disk persistence -> serveFile HTTP streaming ->
 * planVideoExtractionDownstream -> useCanvasStore.applyCanvasInputMutation -> snapshot persistence.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { planVideoExtractionDownstream } from '../src/canvas/editor/utils/planVideoExtractionDownstream.ts';
import { sanitizeEdges, sanitizeNodes } from '../src/canvas/bridge/persistSanitize.ts';
import { workspaceSnapshotSchema } from '../src/workflow/workspace/snapshotSchema.ts';
import { SNAPSHOT_SCHEMA_VERSION } from '../src/shared/canvasTypes.ts';
import zh from '../src/canvas/i18n/dict.zh.ts';
import en from '../src/canvas/i18n/dict.en.ts';

const buildDir = mkdtempSync(join(tmpdir(), 'omnimux-carousel-e2e-'));
after(() => rmSync(buildDir, { recursive: true, force: true }));

const bundlePath = join(buildDir, 'runtime.mjs');
buildSync({
  stdin: {
    contents: `
      export { createWorkspaceStore } from './src/workflow/workspace/WorkspaceStore.ts';
      export { createWorkflowDispatcher } from './src/workflow/routes/canvasRoutes.ts';
      export { serveFile } from './src/workflow/routes/serveFile.ts';
      export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
    `,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    sourcefile: 'e2e-runtime.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
});

const {
  createWorkspaceStore,
  createWorkflowDispatcher,
  serveFile,
  useCanvasStore,
} = await import(pathToFileURL(bundlePath).href);

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xaa, 0xbb]);
const M4A_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x02, 0x00]);

afterEach(() => useCanvasStore.getState().resetStore());

test('E2E: TikTok 图文轮播链接经路由提取 6 图 + 独立音频并落盘、HTTP 预览与画布成组持久化闭环', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-carousel-ws-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const store = createWorkspaceStore({ workspacesDir: join(root, 'workspaces') });
  const workspace = store.create('轮播素材提取 E2E');
  const slideUrls = Array.from({ length: 6 }, (_, i) => `https://p19-common-sign.tiktokcdn-us.com/slide_${i}.jpeg`);
  const bgmUrl = 'https://v16-ies-music.tiktokcdn-us.com/bgm.mp4?mime_type=audio_mp4';

  const socialCalls = [];
  const dispatcher = createWorkflowDispatcher({
    store,
    mediaDir: join(root, 'media'),
    libraryRoot: join(root, 'library'),
    executionManager: {},
    gateway: { capabilities: async () => ({}) },
    getSeam: (name) => name === 'socialData' ? {
      async fetch(args) {
        socialCalls.push(args);
        throw Object.assign(new Error('channel unavailable'), { code: 'CHANNEL_UNAVAILABLE', retryable: true });
      },
    } : undefined,
    lookup: async () => [{ address: '198.18.52.121', family: 4 }],
    fetcher: async (url) => {
      const href = String(url);
      if (href.startsWith('https://www.tikwm.com/api/')) {
        return new Response(JSON.stringify({
          code: 0,
          msg: 'success',
          data: {
            id: '7710889899095821598',
            title: 'True crime carousel',
            duration: 0,
            play: bgmUrl,
            music: bgmUrl,
            music_info: { title: 'original sound - wanedsanity', duration: 18, play: bgmUrl },
            cover: 'https://p19-common-sign.tiktokcdn-us.com/cover.heic',
            images: slideUrls,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (href === bgmUrl) {
        return new Response(M4A_BYTES, { status: 200, headers: { 'Content-Type': 'audio/mp4' } });
      }
      if (slideUrls.includes(href)) {
        return new Response(JPEG_BYTES, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const server = createServer(async (req, res) => {
    const out = await dispatcher.dispatch({
      method: req.method || 'GET',
      url: req.url || '/',
      origin: `http://127.0.0.1:${server.address().port}`,
    });
    if (out.file) {
      await serveFile(res, out.file, { range: req.headers.range });
      return;
    }
    res.writeHead(out.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const extractResp = await dispatcher.dispatch({
    method: 'POST',
    url: `/omnimux-workflow/api/workspaces/${workspace.id}/extract-video`,
    origin,
    body: {
      nodeId: 'text_src',
      url: 'https://www.tiktok.com/@wanedsanity/photo/7710889899095821598?is_from_webapp=1',
    },
  });

  assert.deepEqual(socialCalls, [{
    platform: 'tiktok',
    capability: 'video',
    url: 'https://www.tiktok.com/@wanedsanity/photo/7710889899095821598?is_from_webapp=1',
  }]);
  assert.equal(extractResp.status, 200);
  const extracted = extractResp.body.data;
  assert.equal(extracted.mediaKind, 'carousel');
  assert.equal(extracted.images.length, 6);
  assert.ok(extracted.audio);

  // Verify HTTP serving for every extracted image and the M4A audio track.
  for (const img of extracted.images) {
    const r = await fetch(`${origin}${img.mediaUrl}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.deepEqual(bytes, JPEG_BYTES);
  }
  const audioHttp = await fetch(`${origin}${extracted.audio.mediaUrl}`);
  assert.equal(audioHttp.status, 200);
  assert.equal(audioHttp.headers.get('content-type'), 'audio/mp4');
  assert.deepEqual(Buffer.from(await audioHttp.arrayBuffer()), M4A_BYTES);

  // Commit extracted nodes into real canvasStore and verify persistence roundtrip.
  const canvas = useCanvasStore.getState();
  const sourceNode = {
    id: 'text_src',
    type: 'material',
    position: { x: 80, y: 120 },
    data: {
      materialType: 'text',
      nodeKind: 'import',
      content: 'https://www.tiktok.com/@wanedsanity/photo/7710889899095821598',
      __workspaceId: workspace.id,
    },
  };
  assert.equal(canvas.applyCanvasInputMutation({ addNodes: [sourceNode] }).status, 'allowed');

  const plan1 = planVideoExtractionDownstream({
    textNodeId: 'text_src',
    textPosition: sourceNode.position,
    textNodeWidth: 350,
    videoResult: extracted,
    imageLabelPrefix: zh['extractVideo.imageLabel'],
    audioLabel: zh['extractVideo.audioLabel'],
    groupLabel: zh['extractVideo.groupLabel'],
    currentNodes: useCanvasStore.getState().nodes,
    currentEdges: useCanvasStore.getState().edges,
  });
  assert.ok(plan1);

  const commit1 = useCanvasStore.getState().applyCanvasInputMutation({
    addNodes: plan1.addNodes,
    addEdges: plan1.addEdges,
    nodePatches: plan1.nodePatches,
  });
  assert.equal(commit1.status, 'allowed');

  const after1 = useCanvasStore.getState();
  assert.equal(after1.nodes.length, 9); // 1 source text + 1 group + 6 images + 1 audio
  assert.equal(after1.edges.length, 7);
  const persistedSrc = after1.nodes.find((n) => n.id === 'text_src');
  assert.equal(persistedSrc?.data?.executionStatus, undefined);
  assert.equal(zh['pill.extractVideo'], '提取素材');
  assert.equal(en['pill.extractVideo'], 'Extract Media');

  const parsedSnapshot = workspaceSnapshotSchema.parse({
    id: workspace.id,
    name: workspace.name,
    version: 1,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    nodes: sanitizeNodes(after1.nodes),
    edges: sanitizeEdges(after1.edges),
    metadata: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', nodeCount: after1.nodes.length },
  });
  assert.equal(parsedSnapshot.nodes.length, 9);

  // Re-extraction replaces previous carousel group + children atomically without duplicates.
  const plan2 = planVideoExtractionDownstream({
    textNodeId: 'text_src',
    textPosition: sourceNode.position,
    textNodeWidth: 350,
    videoResult: { ...extracted, images: extracted.images.slice(0, 2), audio: undefined },
    imageLabelPrefix: zh['extractVideo.imageLabel'],
    audioLabel: zh['extractVideo.audioLabel'],
    groupLabel: zh['extractVideo.groupLabel'],
    currentNodes: useCanvasStore.getState().nodes,
    currentEdges: useCanvasStore.getState().edges,
  });
  assert.ok(plan2);
  const commit2 = useCanvasStore.getState().applyCanvasInputMutation({
    removeNodeIds: plan2.removeNodeIds,
    removeEdgeIds: plan2.removeEdgeIds,
    addNodes: plan2.addNodes,
    addEdges: plan2.addEdges,
    nodePatches: plan2.nodePatches,
  });
  assert.equal(commit2.status, 'allowed');
  assert.equal(useCanvasStore.getState().nodes.length, 4); // text + group + 2 images
  assert.equal(useCanvasStore.getState().edges.length, 2);
});
