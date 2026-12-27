import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoCleanRegionRequest } from './schema.ts';
import { createVideoCleanRegionRoutes } from '../routes/videoCleanRegionRoutes.ts';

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
      if (id !== 'ws_clean') {
        const err = new Error('missing');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('parseVideoCleanRegionRequest validates auto/box modes, region bounds, method, and title', () => {
  const auto = parseVideoCleanRegionRequest({
    nodeId: 'n1',
    videoPath: '/tmp/a.mp4',
    mode: 'auto',
    title: '  auto\nclean  ',
  });
  assert.equal(auto.mode, 'auto');
  assert.equal(auto.method, 'auto');
  assert.equal(auto.keepAudio, true);
  assert.equal(auto.title, 'auto clean');

  const box = parseVideoCleanRegionRequest({
    nodeId: 'n1',
    videoPath: '/tmp/a.mp4',
    mode: 'box',
    method: 'blur',
    regions: [{ x: 0.1, y: 0.78, w: 0.8, h: 0.16 }],
    keepAudio: false,
  });
  assert.equal(box.mode, 'box');
  assert.equal(box.regions.length, 1);
  assert.equal(box.method, 'blur');
  assert.equal(box.keepAudio, false);

  for (const bad of [
    null,
    { nodeId: '', videoPath: '/tmp/a.mp4', mode: 'auto' },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'invalid' },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'box', regions: [] },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'box', regions: [{ x: 0.5, y: 0.5, w: 0.8, h: 0.2 }] },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'box', regions: [{ x: 0.1, y: 0.1, w: 0.001, h: 0.2 }] },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'auto', method: 'magic' },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'auto', keepAudio: 'yes' },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'auto', regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] },
  ]) {
    assert.throws(() => parseVideoCleanRegionRequest(bad));
  }
});

test('remove-subtitle route rejects cross-origin, invalid workspace, missing video, and missing seam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-clean-guard-'));
  try {
    const routes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir: join(root, 'media'),
    });

    const crossOrigin = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle', {
      body: { nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'auto' },
      origin: 'https://evil.example',
      host: '127.0.0.1:3000',
    });
    assert.equal(crossOrigin.status, 403);

    const badWs = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/bad.ws/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: '/tmp/a.mp4', mode: 'auto' }),
    );
    assert.equal(badWs.status, 400);

    const missing = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: join(root, 'nope.mp4'), mode: 'auto' }),
    );
    assert.equal(missing.status, 404);

    const src = join(root, 'src.mp4');
    mkdirSync(join(root, 'media'), { recursive: true });
    writeFileSync(src, 'stub');
    const noSeam = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'auto' }),
    );
    assert.equal(noSeam.status, 503);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('remove-subtitle rejects symlink dir, returns 422 on 0 auto overlays, uses safe filename, and keeps previewUrl virtual', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-clean-safe-'));
  const outside = mkdtempSync(join(tmpdir(), 'wf-clean-outside-'));
  try {
    const mediaDir = join(root, 'media');
    mkdirSync(mediaDir, { recursive: true });
    const src = join(root, 'src.mp4');
    writeFileSync(src, 'stub');

    symlinkSync(outside, join(mediaDir, 'video-clean'));
    const symRoutes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({ execute: async () => ({ files: [], result: { regionCount: 1 } }) }),
    });
    const symRes = await symRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'auto' }),
    );
    assert.equal(symRes.status, 500);
    assert.equal(symRes.body.upstream?.code, 'unsafe-dest');
    assert.deepEqual(readdirSync(outside), []);

    const cleanMedia = join(root, 'media2');
    mkdirSync(cleanMedia, { recursive: true });

    // Auto mode detecting 0 overlays must unlink output and return explicit 422.
    let untouchedDest = '';
    const noSubRoutes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          untouchedDest = dest;
          writeFileSync(dest, 'copy-bytes');
          return { files: [{ path: dest }], result: { regionCount: 0, degraded: ['no-overlays-detected'] } };
        },
      }),
    });
    const noSubRes = await noSubRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'auto' }),
    );
    assert.equal(noSubRes.status, 422);
    assert.equal(noSubRes.body.error, 'no-subtitle-detected');
    assert.equal(existsSync(untouchedDest), false);

    // Safe generated filename passed to persistProjectMedia even with .html title.
    let stagedDest = '';
    let seenFilename = '';
    const persistErrRoutes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          stagedDest = dest;
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest }], result: { regionCount: 1, degraded: [] } };
        },
      }),
      persistProjectMedia: async (opts) => {
        seenFilename = opts.filename;
        throw new Error('persist boom');
      },
    });
    const persistErrRes = await persistErrRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({
        nodeId: 'n1',
        videoPath: src,
        mode: 'box',
        regions: [{ x: 0.1, y: 0.8, w: 0.8, h: 0.15 }],
        title: 'sub.html',
      }),
    );
    assert.equal(persistErrRes.status, 500);
    assert.match(seenFilename, /^clean_\d+_[0-9a-f]{8}\.mp4$/);
    assert.equal(existsSync(stagedDest), false);

    // Failed videoProcess.execute defensively unlinks partial destPath.
    let partialDest = '';
    const failExecRoutes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          partialDest = dest;
          writeFileSync(dest, 'partial-bytes');
          throw Object.assign(new Error('boom'), { code: 'video-timeout' });
        },
      }),
    });
    const failExecRes = await failExecRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'auto' }),
    );
    assert.equal(failExecRes.status, 504);
    assert.equal(existsSync(partialDest), false);

    // Managed mediaDir returns virtual previewUrl equal to mediaUrl.
    const virtualRoutes = createVideoCleanRegionRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest }], result: { regionCount: 1, degraded: [] } };
        },
      }),
    });
    const okRes = await virtualRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean/remove-subtitle',
      makeLocalReq({
        nodeId: 'n1',
        videoPath: src,
        mode: 'box',
        regions: [{ x: 0.1, y: 0.8, w: 0.8, h: 0.15 }],
      }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.previewUrl, okRes.body.data.mediaUrl);
    assert.equal(okRes.body.data.regionCount, 1);
    assert.match(okRes.body.data.previewUrl, /^\/omnimux-workflow\/media\/video-clean\/ws_clean\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
