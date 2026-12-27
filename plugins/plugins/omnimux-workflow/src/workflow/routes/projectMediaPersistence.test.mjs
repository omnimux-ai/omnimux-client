import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const buildDir = mkdtempSync(join(tmpdir(), 'project-media-persistence-build-'));
const bundle = join(buildDir, 'runtime.mjs');
buildSync({
  stdin: {
    contents: `
      export { mountWorkflowHost } from '../../index.ts';
      export { createWorkflowDispatcher } from './canvasRoutes.ts';
      export { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
      export { createProjectStore } from '../../projects/ProjectStore.ts';
      export { createVideoExtractionService } from '../videoExtraction/service.ts';
      export { ingestPickedPathsToProjectDrafts } from '../../canvas/editor/utils/ingestProjectDrafts.ts';
      export { resolveTableAbsPath } from '../storage/tablePath.ts';
    `,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundle,
});
const {
  mountWorkflowHost,
  createWorkflowDispatcher,
  createWorkspaceStore,
  createProjectStore,
  createVideoExtractionService,
  ingestPickedPathsToProjectDrafts,
  resolveTableAbsPath,
} = await import(pathToFileURL(bundle).href);
after(() => rmSync(buildDir, { recursive: true, force: true }));

const MP4_BYTES = Buffer.concat([
  Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ]),
  Buffer.alloc(64, 0x11),
]);
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  Buffer.alloc(600, 0x22),
]);
const MP3_BYTES = Buffer.concat([
  Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  Buffer.alloc(64, 0x33),
]);
const M4A_BYTES = Buffer.concat([
  Buffer.from([
    0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70,
    0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x02, 0x00,
    0x4d, 0x34, 0x41, 0x20, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x00, 0x00,
  ]),
  Buffer.alloc(32, 0x44),
]);

test('Class A host wiring: all 4 seam derivation endpoints persist in project artifacts and serve HTTP 200 after mediaDir deletion', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mount-media-persist-'));
  const mediaDir = join(root, 'media');
  const libraryRoot = join(root, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const sourceVideo = join(root, 'source.mp4');
  writeFileSync(sourceVideo, MP4_BYTES);

  const registered = [];
  const seams = {
    modelCatalog: {
      list: () => ({
        text: [
          {
            id: 'catalog-vision-pro',
            label: 'Catalog Vision Pro',
            executionStatus: 'ready',
            inputCapability: { modalities: ['text', 'image', 'video'] },
          },
        ],
        defaults: { analysis: 'catalog-vision-pro' },
      }),
    },
    videoProcess: {
      async execute(args) {
        if (args.capability === 'frame_extract') {
          mkdirSync(dirname(args.dest), { recursive: true });
          writeFileSync(args.dest, PNG_BYTES);
          return { files: [{ path: args.dest, kind: 'image', meta: { width: 320, height: 180, timeSeconds: 1.5 } }] };
        }
        if (args.capability === 'audio_extract') {
          mkdirSync(dirname(args.dest), { recursive: true });
          writeFileSync(args.dest, MP3_BYTES);
          return { files: [{ path: args.dest, kind: 'audio', meta: { format: 'mp3' } }], result: { duration: 4.2 } };
        }
        if (args.capability === 'video_depth') {
          mkdirSync(dirname(args.dest), { recursive: true });
          writeFileSync(args.dest, MP4_BYTES);
          return { files: [{ path: args.dest, kind: 'video' }] };
        }
        if (args.capability === 'video_thumbnail_extract') {
          mkdirSync(dirname(args.dest), { recursive: true });
          writeFileSync(args.dest, JPEG_BYTES);
          return { mode: 'live', files: [{ path: args.dest, kind: 'image' }] };
        }
        // storyboard scene detect
        mkdirSync(args.dest, { recursive: true });
        const f1 = join(args.dest, 'frame-001.jpg');
        writeFileSync(f1, JPEG_BYTES);
        return { mode: 'live', files: [{ path: f1, kind: 'image', meta: { timeSeconds: 0.5 } }] };
      },
    },
    headlessSkill: {
      async run() {
        return {
          mode: 'live',
          jobId: 'job_sb_persist',
          skillName: 'video-storyboard',
          model: 'test-model',
          repaired: false,
          data: {
            shots: [{ time_range: '00:00 - 00:03', shot_type: '近景', visual_description: '测试镜头', key_action: '推镜', dialogue: '' }],
          },
        };
      },
    },
  };

  const dispose = mountWorkflowHost(
    {
      get: (name) => seams[name],
      webServer: {
        register(route) {
          registered.push(route);
          return () => {};
        },
      },
    },
    {
      paths: {
        root,
        workspacesDir: join(root, 'workspaces'),
        mediaDir,
        executionsDir: join(root, 'executions'),
        templatesDir: join(root, 'templates'),
      },
      libraryRoot,
      gatewayMode: 'mock',
    },
  );
  t.after(() => dispose());

  const handler = registered.find((r) => r.path === '/omnimux-workflow').handler;
  const peer = { id: 'peer-persist', signal: { aborted: false } };
  const server = createServer((req, res) => {
    void handler(req, res, peer);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const call = async (method, url, body) => {
    const res = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        origin: baseUrl,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const raw = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      buffer: () => raw,
      json: () => JSON.parse(raw.toString('utf8')),
    };
  };

  // Create a workspace via HTTP (free-canvas root lives at <root>/workspaces/<wsId>, or bound project if created).
  const createRes = await call('POST', '/omnimux-workflow/api/workspaces', { name: '持久化验收项目' });
  assert.equal(createRes.status, 200);
  const wsId = createRes.json().workspace.id;
  const project = { path: join(root, 'workspaces', wsId) };

  // 1. capture-frame
  const frameRes = await call('POST', `/omnimux-workflow/api/workspaces/${wsId}/capture-frame`, {
    nodeId: 'vid_1',
    videoPath: sourceVideo,
    mode: 'current',
    timeSeconds: 1.5,
    title: '当前帧',
  });
  assert.equal(frameRes.status, 200);
  const frame = frameRes.json().data;
  assert.match(frame.relativePath, /^artifacts\//);
  assert.match(frame.sha256, /^[a-f0-9]{64}$/);
  assert.ok(frame.assetId);
  assert.ok(frame.mediaUrl.includes('/api/workspaces/'));
  assert.equal(existsSync(join(project.path, frame.relativePath)), true);

  // 2. extract-audio
  const audioRes = await call('POST', `/omnimux-workflow/api/workspaces/${wsId}/extract-audio`, {
    nodeId: 'vid_1',
    videoPath: sourceVideo,
    outputFormat: 'mp3',
    title: '原声',
  });
  assert.equal(audioRes.status, 200);
  const audio = audioRes.json().data;
  assert.match(audio.relativePath, /^artifacts\//);
  assert.match(audio.sha256, /^[a-f0-9]{64}$/);
  assert.ok(audio.assetId);
  assert.equal(audio.previewUrl, audio.mediaUrl);
  assert.equal(existsSync(join(project.path, audio.relativePath)), true);

  // 3. video-depth
  const depthRes = await call('POST', `/omnimux-workflow/api/workspaces/${wsId}/video-depth`, {
    nodeId: 'vid_1',
    videoPath: sourceVideo,
    title: '深度视频',
  });
  assert.equal(depthRes.status, 200);
  const depth = depthRes.json().data;
  assert.match(depth.relativePath, /^artifacts\//);
  assert.match(depth.sha256, /^[a-f0-9]{64}$/);
  assert.ok(depth.assetId);
  assert.equal(depth.previewUrl, depth.mediaUrl);
  assert.equal(existsSync(join(project.path, depth.relativePath)), true);

  // 4. storyboard-video
  const sbRes = await call('POST', `/omnimux-workflow/api/workspaces/${wsId}/storyboard-video`, {
    nodeId: 'vid_1',
    videoPath: sourceVideo,
    title: '分镜表',
  });
  assert.equal(sbRes.status, 200, `storyboard-video failed: ${sbRes.buffer().toString('utf8')}`);
  const sb = sbRes.json().data;
  const tableAbs = resolveTableAbsPath(createWorkspaceStore({ workspacesDir: join(root, 'workspaces') }), wsId, sb.tableId);
  const tableDoc = JSON.parse(readFileSync(tableAbs, 'utf8'));
  const shotAtt = Object.values(tableDoc.rows[0].cells).find((val) => Array.isArray(val) && val[0]?.kind === 'image')?.[0];
  assert.ok(shotAtt, 'storyboard row must contain frame attachment');
  assert.match(shotAtt.relativePath, /^artifacts\/storyboard\//);
  assert.match(shotAtt.sha256, /^[a-f0-9]{64}$/);
  assert.equal('path' in shotAtt, false, 'persisted storyboard attachment must not store raw absolute path');
  assert.equal(existsSync(join(project.path, shotAtt.relativePath)), true);

  // Verify assets.json registered all 4 artifacts.
  const ledger = JSON.parse(readFileSync(join(project.path, '.omnimux', 'assets.json'), 'utf8'));
  for (const rel of [frame.relativePath, audio.relativePath, depth.relativePath, shotAtt.relativePath]) {
    assert.ok(ledger.items.some((it) => it.relative_path === rel), `missing ledger entry for ${rel}`);
  }

  // Delete entire global mediaDir staging folder, then verify every returned URL still serves HTTP 200!
  rmSync(mediaDir, { recursive: true, force: true });
  for (const [label, url, expectedPrefix] of [
    ['capture-frame', frame.mediaUrl, JPEG_BYTES.subarray(0, 4)],
    ['extract-audio', audio.mediaUrl, MP3_BYTES.subarray(0, 3)],
    ['video-depth', depth.mediaUrl, MP4_BYTES.subarray(4, 8)],
    ['storyboard-frame', shotAtt.url, JPEG_BYTES.subarray(0, 4)],
  ]) {
    const fileRes = await call('GET', url);
    assert.equal(fileRes.status, 200, `${label} must remain HTTP 200 after mediaDir deletion: ${fileRes.buffer().toString('utf8')}`);
    assert.ok(fileRes.buffer().includes(expectedPrefix), `${label} bytes mismatch (len=${fileRes.buffer().length}, head=${fileRes.buffer().subarray(0, 32).toString('hex')})`);
  }
});

test('Class A extract-video: single video+cover and carousel images+audio persist in assets/imported and serve HTTP 200 after mediaDir deletion', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'extract-media-persist-'));
  const mediaDir = join(root, 'media');
  const libraryRoot = join(root, 'library');
  mkdirSync(libraryRoot, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const store = createWorkspaceStore({ workspacesDir: join(root, 'workspaces') });
  const projectStore = createProjectStore({ libraryRoot });
  const workspace = store.create('提取持久化工作区');
  const project = projectStore.create('提取持久化项目', { canvasWorkspaceIds: [workspace.id] });

  let mode = 'single';
  const dispatcher = createWorkflowDispatcher({
    store,
    projectStore,
    mediaDir,
    libraryRoot,
    executionManager: {},
    gateway: { capabilities: async () => ({}) },
    getSeam: (name) => (name === 'socialData' ? {
      async fetch() {
        if (mode === 'single') {
          return {
            platform: 'douyin',
            capability: 'video_detail',
            data: {
              title: '单视频作品',
              video_url: 'https://cdn.example.com/single.mp4',
              cover_url: 'https://cdn.example.com/cover.jpg',
              duration: 12,
            },
          };
        }
        return {
          platform: 'tiktok',
          capability: 'video',
          data: {
            aweme_detail: {
              desc: '图文作品',
              duration: 0,
              image_post_info: {
                images: [
                  { display_image: { url_list: ['https://cdn.example.com/pic1.jpg'] } },
                  { display_image: { url_list: ['https://cdn.example.com/pic2.jpg'] } },
                ],
              },
              music_info: {
                title: 'bgm-track',
                duration: 18,
                play: 'https://cdn.example.com/bgm.m4a',
              },
            },
          },
        };
      },
    } : undefined),
    fetcher: async (url) => {
      if (String(url).endsWith('.mp4')) {
        return new Response(MP4_BYTES, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      }
      if (String(url).endsWith('.m4a')) {
        return new Response(M4A_BYTES, { status: 200, headers: { 'Content-Type': 'audio/mp4' } });
      }
      return new Response(JPEG_BYTES, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    },
  });

  // 1. Single video + cover
  const singleRes = await dispatcher.dispatch({
    method: 'POST',
    url: `/omnimux-workflow/api/workspaces/${workspace.id}/extract-video`,
    origin: 'http://127.0.0.1:45120',
    body: { url: 'https://v.douyin.com/single123/' },
  });
  assert.equal(singleRes.status, 200);
  const single = singleRes.body.data;
  assert.match(single.relativePath, /^assets\/imported\//);
  assert.match(single.sha256, /^[a-f0-9]{64}$/);
  assert.ok(single.assetId);
  assert.match(single.coverRelativePath, /^assets\/imported\//);
  assert.match(single.coverSha256, /^[a-f0-9]{64}$/);
  assert.ok(single.coverAssetId);
  assert.equal(existsSync(join(project.path, single.relativePath)), true);
  assert.equal(existsSync(join(project.path, single.coverRelativePath)), true);

  // 2. Carousel images + background audio
  mode = 'carousel';
  const carouselRes = await dispatcher.dispatch({
    method: 'POST',
    url: `/omnimux-workflow/api/workspaces/${workspace.id}/extract-video`,
    origin: 'http://127.0.0.1:45120',
    body: { url: 'https://www.tiktok.com/@creator/photo/7710889899095821598' },
  });
  assert.equal(carouselRes.status, 200);
  const carousel = carouselRes.body.data;
  assert.equal(carousel.images.length, 2);
  assert.ok(carousel.audio);
  for (const img of carousel.images) {
    assert.match(img.relativePath, /^assets\/imported\//);
    assert.match(img.sha256, /^[a-f0-9]{64}$/);
    assert.ok(img.assetId);
    assert.equal(existsSync(join(project.path, img.relativePath)), true);
  }
  assert.match(carousel.audio.relativePath, /^assets\/imported\//);
  assert.match(carousel.audio.sha256, /^[a-f0-9]{64}$/);
  assert.ok(carousel.audio.assetId);
  assert.equal(existsSync(join(project.path, carousel.audio.relativePath)), true);

  // Physically delete mediaDir and assert EVERY returned URL remains HTTP 200!
  rmSync(mediaDir, { recursive: true, force: true });
  const urlsToVerify = [
    single.mediaUrl,
    single.coverUrl,
    ...carousel.images.map((img) => img.mediaUrl),
    carousel.audio.mediaUrl,
  ];
  for (const url of urlsToVerify) {
    const fileRes = await dispatcher.dispatch({
      method: 'GET',
      url,
      origin: 'http://127.0.0.1:45120',
    });
    assert.equal(fileRes.status, 200, `URL must remain readable after mediaDir deletion: ${url}`);
    assert.ok(fileRes.file && existsSync(fileRes.file));
  }
});

test('carousel audio persist failure unlinks staged audio and never falls back to mediaDir', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'carousel-audio-persist-fail-'));
  const mediaDir = join(root, 'media');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: join(root, 'workspaces') });
  const ws = store.create('轮播音频落盘失败');
  let unlinkedPath = '';
  const service = createVideoExtractionService({
    store,
    mediaDir,
    getSeam: (name) => (name === 'socialData' ? {
      async fetch() {
        return {
          platform: 'tiktok',
          capability: 'video',
          data: {
            aweme_detail: {
              desc: '图文',
              duration: 0,
              image_post_info: { images: [{ display_image: { url_list: ['https://cdn.example.com/pic.jpg'] } }] },
              music_info: { title: 'bgm', duration: 10, play: 'https://cdn.example.com/bgm.m4a' },
            },
          },
        };
      },
    } : undefined),
    fetcher: async (url) => (String(url).endsWith('.m4a')
      ? new Response(M4A_BYTES, { status: 200, headers: { 'Content-Type': 'audio/mp4' } })
      : new Response(JPEG_BYTES, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })),
    persistProjectMedia: async (input) => {
      if (input.materialType === 'audio') {
        unlinkedPath = input.sourcePath;
        throw new Error('disk-space-insufficient');
      }
      return {
        relativePath: 'assets/imported/pic.jpg',
        relPath: 'assets/imported/pic.jpg',
        sha256: 'a'.repeat(64),
        assetId: 'ast_pic',
        url: `/omnimux-workflow/api/workspaces/${ws.id}/file?rel=assets%2Fimported%2Fpic.jpg`,
        destAbs: join(root, 'pic.jpg'),
        name: 'pic.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: JPEG_BYTES.length,
        durationSec: null,
      };
    },
  });
  const result = await service(ws.id, { url: 'https://www.tiktok.com/@creator/photo/7710889899095821598' });
  assert.equal(result.mediaKind, 'carousel');
  assert.equal(result.images.length, 1);
  assert.equal(result.audio, undefined, 'failed audio persist must not return unpersisted mediaDir audio');
  assert.ok(unlinkedPath, 'expected audio persist attempt');
  assert.equal(existsSync(unlinkedPath), false, 'staged carousel audio must be unlinked after persist failure');
});

test('ingestPickedPathsToProjectDrafts respects explicit empty ingested array without falling back to existing ledger items', async (t) => {
  const prevFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = prevFetch; });
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      assets: {
        schemaVersion: 1,
        rev: 3,
        folders: [],
        items: [{ id: 'existing_1', name: 'old.png', type: 'image', parentId: null, relative_path: 'assets/imported/old.png', updatedAt: 1 }],
      },
      ingested: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
  const res = await ingestPickedPathsToProjectDrafts('ws_empty', ['/picked/new.png']);
  assert.deepEqual(res.drafts, []);
  assert.equal(res.failedCount, 1);
});
