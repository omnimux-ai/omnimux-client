import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoTrimRequest } from './schema.ts';
import { createVideoTrimRoutes } from '../routes/videoTrimRoutes.ts';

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
      if (id !== 'ws_trim') {
        const err = new Error('missing');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('parseVideoTrimRequest validates bounds, minimum span, booleans, and title sanitization', () => {
  const ok = parseVideoTrimRequest({
    nodeId: 'n1',
    videoPath: '/tmp/a.mp4',
    startSeconds: 1.0,
    endSeconds: 2.5,
    keepAudio: false,
    title: '  my\nclip  ',
  });
  assert.equal(ok.startSeconds, 1);
  assert.equal(ok.endSeconds, 2.5);
  assert.equal(ok.keepAudio, false);
  assert.equal(ok.precise, true);
  assert.equal(ok.title, 'my clip');

  for (const bad of [
    null,
    { nodeId: '', videoPath: '/tmp/a.mp4', startSeconds: 0, endSeconds: 1 },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: -1, endSeconds: 1 },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 2, endSeconds: 2 },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 1, endSeconds: 1.05 },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 0, endSeconds: Number.NaN },
    { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 0, endSeconds: 1, keepAudio: 'yes' },
  ]) {
    assert.throws(() => parseVideoTrimRequest(bad));
  }
});

test('trim-video route rejects cross-origin, invalid workspaceId, missing video, and missing seam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-trim-guard-'));
  try {
    const routes = createVideoTrimRoutes({
      store: makeFakeStore(root),
      mediaDir: join(root, 'media'),
    });

    const crossOrigin = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_trim/trim-video', {
      body: { nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 0, endSeconds: 1 },
      origin: 'https://evil.example',
      host: '127.0.0.1:3000',
    });
    assert.equal(crossOrigin.status, 403);

    const badWs = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/bad.ws/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: '/tmp/a.mp4', startSeconds: 0, endSeconds: 1 }),
    );
    assert.equal(badWs.status, 400);

    const missing = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: join(root, 'nope.mp4'), startSeconds: 0, endSeconds: 1 }),
    );
    assert.equal(missing.status, 404);

    const src = join(root, 'src.mp4');
    mkdirSync(join(root, 'media'), { recursive: true });
    writeFileSync(src, 'stub');
    const noSeam = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, startSeconds: 0, endSeconds: 0.4 }),
    );
    assert.equal(noSeam.status, 503);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('trim-video rejects symlinked output directory, cleans up empty/failed persist outputs, and keeps mediaDir previewUrl virtual', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-trim-safe-'));
  const outside = mkdtempSync(join(tmpdir(), 'wf-trim-outside-'));
  try {
    const mediaDir = join(root, 'media');
    mkdirSync(mediaDir, { recursive: true });
    const src = join(root, 'src.mp4');
    writeFileSync(src, 'stub');

    // 1. Symlinked output directory must be rejected.
    symlinkSync(outside, join(mediaDir, 'video-trim'));
    const symlinkRoutes = createVideoTrimRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({ execute: async () => ({ files: [] }) }),
    });
    const symRes = await symlinkRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, startSeconds: 0, endSeconds: 0.5 }),
    );
    assert.equal(symRes.status, 500);
    assert.equal(symRes.body.upstream?.code, 'unsafe-dest');

    // 2. Empty output file is unlinked cleanly.
    const cleanMedia = join(root, 'media2');
    mkdirSync(cleanMedia, { recursive: true });
    let emptyDest = '';
    const emptyRoutes = createVideoTrimRoutes({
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
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, startSeconds: 0, endSeconds: 0.5 }),
    );
    assert.equal(emptyRes.status, 502);
    assert.equal(existsSync(emptyDest), false);

    // 3. persistProjectMedia error unlinks staging output.
    let stagedDest = '';
    const persistErrRoutes = createVideoTrimRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          stagedDest = dest;
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest }] };
        },
      }),
      persistProjectMedia: async () => {
        throw new Error('persist boom');
      },
    });
    const persistErrRes = await persistErrRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, startSeconds: 0, endSeconds: 0.5 }),
    );
    assert.equal(persistErrRes.status, 500);
    assert.equal(existsSync(stagedDest), false);

    // 4. Managed mediaDir returns virtual previewUrl equal to mediaUrl (no abs path leak).
    const virtualRoutes = createVideoTrimRoutes({
      store: makeFakeStore(root),
      mediaDir: cleanMedia,
      getSeam: () => ({
        execute: async ({ dest }) => {
          writeFileSync(dest, 'mp4-bytes');
          return { files: [{ path: dest }] };
        },
      }),
    });
    const okRes = await virtualRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim/trim-video',
      makeLocalReq({ nodeId: 'n1', videoPath: src, startSeconds: 0, endSeconds: 0.5 }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.data.previewUrl, okRes.body.data.mediaUrl);
    assert.match(okRes.body.data.previewUrl, /^\/omnimux-workflow\/media\/video-trim\/ws_trim\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
