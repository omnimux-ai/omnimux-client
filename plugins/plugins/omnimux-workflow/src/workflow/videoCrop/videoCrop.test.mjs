import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoCropRequest } from './schema.ts';
import { createVideoCropRoutes } from '../routes/videoCropRoutes.ts';

function makeLocalReq(body) {
  return {
    body,
    origin: 'http://127.0.0.1:3000',
    referer: 'http://127.0.0.1:3000/',
    host: '127.0.0.1:3000',
  };
}

function makeFakeStore(root) {
  return {
    workspacesDir: root,
    get: (id) => {
      if (id !== 'ws_crop') {
        const err = new Error('missing');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('parseVideoCropRequest validates crop bounds, normalized range, booleans, and title sanitization', () => {
  const ok = parseVideoCropRequest({
    nodeId: 'n1',
    videoPath: '/tmp/a.mp4',
    crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
    normalized: true,
    keepAudio: false,
    title: '  crop\nframe  ',
  });
  assert.deepEqual(ok.crop, { x: 0.1, y: 0.2, width: 0.5, height: 0.6 });
  assert.equal(ok.normalized, true);
  assert.equal(ok.keepAudio, false);
  assert.equal(ok.title, 'crop frame');

  for (const bad of [
    null,
    { nodeId: '', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: null },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: -0.1, y: 0, width: 0.5, height: 0.5 } },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0.7, y: 0, width: 0.5, height: 0.5 } },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.01, height: 0.5 } },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: Number.NaN, height: 0.5 } },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, normalized: 'yes' },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, keepAudio: 1 },
  ]) {
    assert.throws(() => parseVideoCropRequest(bad));
  }
});

test('crop-video route rejects cross-origin, invalid workspaceId, missing video, and missing seam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-crop-guard-'));
  try {
    const routes = createVideoCropRoutes({
      store: makeFakeStore(root),
      mediaDir: join(root, 'media'),
    });

    const crossOrigin = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_crop/crop-video', {
      body: { nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      origin: 'https://evil.example',
      host: '127.0.0.1:3000',
    });
    assert.equal(crossOrigin.status, 403);

    const badWs = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/bad.ws/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: '/tmp/a.mp4', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    );
    assert.equal(badWs.status, 400);

    const missing = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: join(root, 'nope.mp4'), crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    );
    assert.equal(missing.status, 404);

    const src = join(root, 'src.mp4');
    mkdirSync(join(root, 'media'), { recursive: true });
    writeFileSync(src, 'stub');
    const noSeam = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    );
    assert.equal(noSeam.status, 503);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('crop-video rejects symlinked output dir, unlinks empty/failed persist files, and keeps mediaDir previewUrl virtual', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-crop-safe-'));
  const outside = mkdtempSync(join(tmpdir(), 'wf-crop-outside-'));
  try {
    const mediaDir = join(root, 'media');
    mkdirSync(mediaDir, { recursive: true });
    const src = join(root, 'src.mp4');
    writeFileSync(src, 'stub');

    symlinkSync(outside, join(mediaDir, 'video-crop'));
    const symlinkRoutes = createVideoCropRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({ execute: async () => ({ files: [] }) }),
    });
    const symRes = await symlinkRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    );
    assert.equal(symRes.status, 500);
    assert.equal(symRes.body.upstream?.code, 'unsafe-dest');
    assert.deepEqual(readdirSync(outside), []);

    const cleanMedia = join(root, 'media2');
    mkdirSync(cleanMedia, { recursive: true });
    let emptyDest = '';
    const emptyRoutes = createVideoCropRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          emptyDest = dest;
          writeFileSync(dest, '');
          return { files: [{ path: dest }] };
        },
      }),
    });
    const emptyRes = await emptyRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    );
    assert.equal(emptyRes.status, 502);
    assert.equal(existsSync(emptyDest), false);

    let stagedDest = '';
    let seenDuration;
    let seenFilename;
    const persistErrRoutes = createVideoCropRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          stagedDest = dest;
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest, meta: { width: 160, height: 120 } }] };
        },
      }),
      persistProjectMedia: async (opts) => {
        seenDuration = opts.durationSec;
        seenFilename = opts.filename;
        throw new Error('persist failed');
      },
    });
    const persistErrRes = await persistErrRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({
        nodeId: 'n1',
        videoPath: src,
        crop: { x: 0, y: 0, width: 0.5, height: 0.5 },
        durationSeconds: 3,
        title: 'clip.html',
      }),
    );
    assert.equal(persistErrRes.status, 500);
    assert.equal(seenDuration, 3);
    assert.match(seenFilename, /^crop_\d+_[0-9a-f]{8}\.mp4$/);
    assert.equal(existsSync(stagedDest), false);

    const virtualRoutes = createVideoCropRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest, meta: { x: 80, y: 60, width: 160, height: 120 } }] };
        },
      }),
    });
    const okRes = await virtualRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop/crop-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.previewUrl, okRes.body.data.mediaUrl);
    assert.equal(okRes.body.data.width, 160);
    assert.equal(okRes.body.data.height, 120);
    assert.match(okRes.body.data.previewUrl, /^\/omnimux-workflow\/media\/video-crop\/ws_crop\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
