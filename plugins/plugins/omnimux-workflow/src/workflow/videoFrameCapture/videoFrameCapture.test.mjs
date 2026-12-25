import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoFrameCaptureRequest } from './schema.ts';
import { createVideoFrameCaptureService } from './service.ts';
import { createVideoFrameCaptureRoutes } from '../routes/videoFrameCaptureRoutes.ts';
import { resolveVideoAbsolutePath } from '../videoDeconstruct/service.ts';

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'video-frame-capture-test-'));
  const mediaDir = join(root, 'media');
  const wsDir = join(root, 'workspaces');
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(join(wsDir, 'ws_ok'), { recursive: true });
  const videoPath = join(root, 'sample.mp4');
  writeFileSync(videoPath, Buffer.from('fake-mp4'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = {
    workspacesDir: wsDir,
    get(id) {
      if (id !== 'ws_ok') throw new Error('workspace not found');
      return { id };
    },
    resolveProjectRoot() {
      return { path: join(wsDir, 'ws_ok') };
    },
  };
  return { root, mediaDir, wsDir, videoPath, store };
}

test('schema: validates current/first/last modes and rejects bad inputs', () => {
  assert.deepEqual(
    parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first' }),
    { nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: '首帧截图' },
  );
  assert.deepEqual(
    parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: 1.75, title: '  自定义  ' }),
    { nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: 1.75, title: '自定义' },
  );
  assert.equal(parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current' }).timeSeconds, 0);

  assert.throws(() => parseVideoFrameCaptureRequest(null), /JSON/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1\n', videoPath: '/v.mp4', mode: 'first' }), /nodeId/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'invalid' }), /mode/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: -1 }), /timeSeconds/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: Number.NaN }), /timeSeconds/);
});

test('service & route: captures first/current/last PNG with native resolution', async (t) => {
  const { mediaDir, videoPath, store } = makeFixture(t);
  const calls = [];
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const videoProcess = {
    async execute(args) {
      calls.push(args);
      writeFileSync(args.dest, fakePng);
      return { files: [{ path: args.dest, kind: 'image', meta: { width: 640, height: 360, timeSeconds: args.input.timeSeconds ?? 0 } }] };
    },
  };
  const routes = createVideoFrameCaptureRoutes({
    store,
    mediaDir,
    getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    resolveVideoPath: (wsId, p) => resolveVideoAbsolutePath({ store, mediaDir }, wsId, p),
  });

  const currentRes = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'current', timeSeconds: 1.5, title: '当前帧 00:01' },
  });
  assert.equal(currentRes.status, 200);
  assert.equal(currentRes.body.ok, true);
  assert.equal(currentRes.body.data.mimeType, 'image/png');
  assert.equal(currentRes.body.data.width, 640);
  assert.equal(currentRes.body.data.height, 360);
  assert.equal(currentRes.body.data.sizeBytes, fakePng.length);
  assert.match(currentRes.body.data.mediaUrl, /^\/omnimux-workflow\/media\/video-frames\/ws_ok\/frame_current_.*\.png$/);
  assert.equal(calls[0].capability, 'video_thumbnail_extract');
  assert.equal(calls[0].input.mode, 'time');
  assert.equal(calls[0].input.timeSeconds, 1.5);
  assert.equal(calls[0].input.originalResolution, true);
  assert.equal(calls[0].input.exactTime, true);

  const firstRes = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'first' },
  });
  assert.equal(firstRes.status, 200);
  assert.equal(calls[1].input.mode, 'first');

  const lastRes = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'last' },
  });
  assert.equal(lastRes.status, 200);
  assert.equal(calls[2].input.mode, 'last');
});

test('route: guards cross-origin 403, missing video 404, missing seam 503, ffmpeg-missing 503, empty output 502, traversal 404', async (t) => {
  const { mediaDir, root, videoPath, store } = makeFixture(t);
  const makeRoutes = (seam) => createVideoFrameCaptureRoutes({
    store,
    mediaDir,
    getSeam: () => seam,
    resolveVideoPath: (wsId, p) => resolveVideoAbsolutePath({ store, mediaDir }, wsId, p),
  });

  // Cross-origin rejected
  const cross = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'https://evil.example',
    body: { nodeId: 'vid_1', videoPath, mode: 'first' },
  });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.error, 'not-local');

  // Missing video
  const missing = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: join(root, 'absent.mp4'), mode: 'first' },
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'video-not-found');

  // Path traversal via ?rel= rejected
  const traversal = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/api/workspaces/ws_ok/file?rel=../../etc/passwd', mode: 'first' },
  });
  assert.equal(traversal.status, 404);

  // Missing seam
  const noSeam = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'first' },
  });
  assert.equal(noSeam.status, 503);
  assert.equal(noSeam.body.error, 'service-unavailable');

  // ffmpeg-missing
  const noFfmpeg = await makeRoutes({
    async execute() { throw Object.assign(new Error('missing'), { code: 'ffmpeg-missing' }); },
  }).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'first' },
  });
  assert.equal(noFfmpeg.status, 503);
  assert.equal(noFfmpeg.body.error, 'ffmpeg-missing');

  // Missing output file
  const svc = createVideoFrameCaptureService({
    store,
    mediaDir,
    getSeam: () => ({ async execute() { return { files: [] }; } }),
    resolveVideoPath: (_wsId, p) => p,
  });
  await assert.rejects(
    () => svc('ws_ok', { nodeId: 'vid_1', videoPath, mode: 'first', title: '首帧' }),
    (err) => err.code === 'capture-failed' && err.status === 502,
  );
});
