import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoFrameCaptureRequest } from './schema.ts';
import { createVideoFrameCaptureService } from './service.ts';
import { createVideoFrameCaptureRoutes } from '../routes/videoFrameCaptureRoutes.ts';

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'video-frame-capture-test-'));
  const mediaDir = join(root, 'media');
  const wsDir = join(root, 'workspaces');
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(join(wsDir, 'ws_ok'), { recursive: true });
  const videoPath = join(root, 'sample.mp4');
  writeFileSync(videoPath, Buffer.from('fake-mp4'));
  const mediaVideoPath = join(mediaDir, 'videos', 'clip.mp4');
  mkdirSync(join(mediaDir, 'videos'), { recursive: true });
  writeFileSync(mediaVideoPath, Buffer.from('fake-media-mp4'));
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
  return { root, mediaDir, wsDir, videoPath, mediaVideoPath, store };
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
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4\n', mode: 'first' }), /videoPath/);
  assert.equal(parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: 'bad\ntitle' }).title, 'bad title');
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: 123 }), /title/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: null }), /title/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: {} }), /title/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'invalid' }), /mode/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: -1 }), /timeSeconds/);
  assert.throws(() => parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', timeSeconds: Number.NaN }), /timeSeconds/);
});

test('schema & route: sanitizes control characters and preserves UTF-16 surrogates in title', async (t) => {
  const dirtyControlsRe = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  assert.equal(
    parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', title: '我在等你\n#黑长直 #高马尾\r\n\t 首帧' }).title,
    '我在等你 #黑长直 #高马尾 首帧',
  );

  // Exhaustive C0/C1 + Unicode line/paragraph separator samples.
  const controlCodes = [
    ...Array.from({ length: 0x20 }, (_, i) => i),
    ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i),
    0x2028,
    0x2029,
  ];
  for (const code of controlCodes) {
    const ch = String.fromCharCode(code);
    const parsed = parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: `A${ch}B` });
    assert.equal(dirtyControlsRe.test(parsed.title), false, `control code 0x${code.toString(16)} leaked`);
    assert.equal(parsed.title, 'A B');

    const onlyControl = parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'last', title: `${ch}${ch}` });
    assert.equal(onlyControl.title, '尾帧截图');
  }

  assert.equal(
    parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'current', title: '\n\t\r  ' }).title,
    '当前帧截图',
  );
  assert.equal(
    parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: '   ' }).title,
    '首帧截图',
  );

  // Surrogate-pair emoji sitting directly across the 200-char boundary.
  const boundaryTitle = `${'a'.repeat(199)}🎬tail`;
  const clamped = parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: boundaryTitle }).title;
  assert.equal(clamped.length <= 200, true);
  assert.equal(clamped.isWellFormed(), true);
  assert.equal(clamped, 'a'.repeat(199));

  // Pre-existing lone UTF-16 surrogates are normalized via toWellFormed().
  for (const loneSample of [`${'a'.repeat(199)}\ud83d`, `${'a'.repeat(198)}\udc00bc`, 'abc\ud800def']) {
    const normalized = parseVideoFrameCaptureRequest({ nodeId: 'n1', videoPath: '/v.mp4', mode: 'first', title: loneSample }).title;
    assert.equal(normalized.length <= 200, true);
    assert.equal(normalized.isWellFormed(), true);
  }

  // Route-level regression: HTTP POST with multi-line caption succeeds with sanitized data.title.
  const { mediaDir, videoPath, store } = makeFixture(t);
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const routes = createVideoFrameCaptureRoutes({
    store,
    mediaDir,
    getSeam: (name) => (name === 'videoProcess' ? {
      async execute(args) {
        writeFileSync(args.dest, fakePng);
        return { files: [{ path: args.dest, kind: 'image', meta: { width: 640, height: 360, timeSeconds: 0 } }] };
      },
    } : undefined),
  });
  const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'first', title: '我在等你\n#黑长直 #高马尾 首帧' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.title, '我在等你 #黑长直 #高马尾 首帧');
});

test('service & route: captures first/current/last PNG with native resolution and forwards signal', async (t) => {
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
  });
  const controller = new AbortController();

  const currentRes = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    signal: controller.signal,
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
  assert.equal(calls[0].signal, controller.signal);

  const firstRes = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/media/videos/clip.mp4', mode: 'first' },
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

test('route: guards cross-origin 403, invalid workspaceId 400, traversal 404, missing seam 503, redacted upstream error, and fallback symlink guard', async (t) => {
  const { mediaDir, wsDir, root, videoPath, store } = makeFixture(t);
  const makeRoutes = (seam, opts = {}) => createVideoFrameCaptureRoutes({
    store,
    mediaDir: opts.mediaDir === null ? undefined : mediaDir,
    getSeam: () => seam,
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

  // Invalid workspaceId rejected before store.get
  let getCalled = false;
  const badWsSvc = createVideoFrameCaptureService({
    store: {
      ...store,
      get(id) { getCalled = true; return store.get(id); },
    },
    mediaDir,
  });
  await assert.rejects(
    () => badWsSvc('../escape', { nodeId: 'vid_1', videoPath, mode: 'first', title: '首帧' }),
    (err) => err.code === 'invalid-id' && err.status === 400,
  );
  assert.equal(getCalled, false);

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
  const relTraversal = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/api/workspaces/ws_ok/file?rel=../../etc/passwd', mode: 'first' },
  });
  assert.equal(relTraversal.status, 404);

  // Path traversal via /omnimux-workflow/media/../../../../etc/passwd rejected
  const mediaTraversal = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/media/../../../../etc/passwd', mode: 'first' },
  });
  assert.equal(mediaTraversal.status, 404);

  // Percent-encoded traversal via /omnimux-workflow/media/%2e%2e/%2e%2e/etc/passwd rejected
  const encodedTraversal = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/media/%2e%2e/%2e%2e/etc/passwd', mode: 'first' },
  });
  assert.equal(encodedTraversal.status, 404);

  // Explicit absolute non-video file rejected even when readable
  const nonVideoPath = join(root, 'secret.txt');
  writeFileSync(nonVideoPath, Buffer.from('not-a-video'));
  const nonVideoRes = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: nonVideoPath, mode: 'first' },
  });
  assert.equal(nonVideoRes.status, 404);

  // Escaping symlink under mediaDir rejected
  const outsideFile = join(root, 'secret.mp4');
  writeFileSync(outsideFile, Buffer.from('outside'));
  symlinkSync(outsideFile, join(mediaDir, 'videos', 'escape.mp4'));
  const symlinkRes = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/media/videos/escape.mp4', mode: 'first' },
  });
  assert.equal(symlinkRes.status, 404);

  // Virtual workflow route prefix never treated as host absolute path
  const routePrefixRes = await makeRoutes(undefined).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath: '/omnimux-workflow/api/manifest', mode: 'first' },
  });
  assert.equal(routePrefixRes.status, 404);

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

  // ffmpeg-missing and redacted upstream error (no filesystem path leakage)
  const noFfmpeg = await makeRoutes({
    async execute() { throw Object.assign(new Error('/secret/local/path ffmpeg missing'), { code: 'ffmpeg-missing' }); },
  }).tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ok/capture-frame', {
    url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    method: 'POST',
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
    body: { nodeId: 'vid_1', videoPath, mode: 'first' },
  });
  assert.equal(noFfmpeg.status, 503);
  assert.equal(noFfmpeg.body.error, 'ffmpeg-missing');
  assert.deepEqual(noFfmpeg.body.upstream, { code: 'ffmpeg-missing' });
  assert.equal(JSON.stringify(noFfmpeg.body).includes('/secret/local/path'), false);

  // Fallback (!mediaDir) rejects symlinked output directory
  const externalDir = join(root, 'external-out');
  mkdirSync(externalDir, { recursive: true });
  symlinkSync(externalDir, join(wsDir, 'ws_ok', '.omnimux'));
  const fallbackRes = await makeRoutes({ async execute() { return { files: [] }; } }, { mediaDir: null }).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
    {
      url: '/omnimux-workflow/api/workspaces/ws_ok/capture-frame',
      method: 'POST',
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
      body: { nodeId: 'vid_1', videoPath, mode: 'first' },
    },
  );
  assert.equal(fallbackRes.status, 500);
  assert.deepEqual(fallbackRes.body.upstream, { code: 'unsafe-dest' });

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
