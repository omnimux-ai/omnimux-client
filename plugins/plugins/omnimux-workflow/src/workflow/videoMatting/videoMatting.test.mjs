import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoMattingRequest } from './schema.ts';
import { createVideoMattingService, mapVideoMattingExecutionError } from './service.ts';
import { createVideoMattingRoutes } from '../routes/videoMattingRoutes.ts';

test('parseVideoMattingRequest applies defaults and rejects invalid payloads', () => {
  const parsed = parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4' });
  assert.equal(parsed.engine, 'portrait');
  assert.equal(parsed.mode, 'fast');
  assert.equal(parsed.background, 'transparent');
  assert.equal(parsed.backgroundColor, '#00b140');
  assert.equal(parsed.keyColor, '#00b140');
  assert.equal(parsed.despill, true);
  assert.equal(parsed.keepAudio, true);

  assert.throws(() => parseVideoMattingRequest(null), /JSON/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: '', videoPath: '/a.mp4' }), /nodeId/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', engine: 'other' }), /engine/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', background: 'checker' }), /background/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', keyColor: 'red' }), /keyColor/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', blurAmount: 99 }), /blurAmount/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', similarity: 0 }), /similarity/);
  assert.throws(() => parseVideoMattingRequest({ nodeId: 'n1', videoPath: '/a.mp4', despill: 'true' }), /despill/);
});

test('mapVideoMattingExecutionError maps upstream codes safely without leaking raw details', () => {
  const deps = mapVideoMattingExecutionError({ code: 'video-matting-deps-missing', message: '/secret/host/python missing onnx' });
  assert.equal(deps.status, 503);
  assert.equal(deps.code, 'deps-missing');
  assert.equal(deps.upstream?.code, 'video-matting-deps-missing');
  assert.equal('detail' in (deps.upstream ?? {}), false);
  assert.equal(deps.message.includes('/secret/host'), false);
  const canceled = mapVideoMattingExecutionError({ code: 'video-canceled' });
  assert.equal(canceled.status, 502);
  assert.equal(canceled.code, 'canceled');
  const unknown = mapVideoMattingExecutionError(new Error('/internal/host/boom'));
  assert.equal(unknown.status, 502);
  assert.equal(unknown.code, 'matting-failed');
  assert.equal(JSON.stringify(unknown.upstream).includes('/internal/host'), false);
});

test('createVideoMattingRoutes rejects cross-origin writes with 403', async () => {
  const routes = createVideoMattingRoutes({
    store: { get: () => ({ id: 'ws1' }), workspacesDir: tmpdir() },
    mediaDir: tmpdir(),
  });
  const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws1/video-matting', {
    method: 'POST',
    url: '/omnimux-workflow/api/workspaces/ws1/video-matting',
    origin: 'https://evil.example',
    host: '127.0.0.1:8080',
    body: { nodeId: 'n1', videoPath: '/a.mp4' },
  });
  assert.equal(res?.status, 403);
  assert.equal(res?.body.error, 'not-local');
});

test('createVideoMattingService handles webm/mp4 persistence, cleanup, and symlink guard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-matting-svc-'));
  const mediaDir = join(root, 'media');
  mkdirSync(mediaDir, { recursive: true });
  const srcVideo = join(root, 'src.mp4');
  writeFileSync(srcVideo, 'video-bytes');

  let lastCall = null;
  let persistedInput = null;
  const service = createVideoMattingService({
    store: { get: () => ({ id: 'ws1' }), workspacesDir: root },
    mediaDir,
    resolveVideoPath: async () => srcVideo,
    getSeam: (name) => name === 'videoProcess'
      ? {
          execute: async (req) => {
            lastCall = req;
            writeFileSync(req.dest, 'matted-bytes');
            return { result: { audioPreserved: true } };
          },
        }
      : undefined,
    persistProjectMedia: async (item) => {
      persistedInput = item;
      return {
        destAbs: join(root, 'artifacts', item.filename),
        url: `/omnimux-workflow/api/projects/ws1/files/artifacts/${item.filename}`,
        relativePath: `artifacts/video-matting/${item.filename}`,
        relPath: `artifacts/video-matting/${item.filename}`,
        sha256: 'abc123',
        assetId: 'asset-1',
        sizeBytes: 12,
      };
    },
  });

  try {
    const outWebm = await service('ws1', parseVideoMattingRequest({
      nodeId: 'n1',
      videoPath: srcVideo,
      engine: 'chroma',
      background: 'transparent',
    }));
    assert.equal(lastCall.capability, 'video_matting');
    assert.equal(outWebm.format, 'webm');
    assert.equal(outWebm.mimeType, 'video/webm');
    assert.equal(outWebm.audioPreserved, true);
    assert.equal(persistedInput.subdir, 'video-matting');
    assert.equal(persistedInput.mimeType, 'video/webm');

    const outMp4 = await service('ws1', parseVideoMattingRequest({
      nodeId: 'n1',
      videoPath: srcVideo,
      engine: 'portrait',
      background: 'color',
      backgroundColor: '#2563eb',
    }));
    assert.equal(outMp4.format, 'mp4');
    assert.equal(outMp4.mimeType, 'video/mp4');

    // Symlink escape guard on video-matting directory
    const evilMedia = join(root, 'evil-media');
    mkdirSync(evilMedia, { recursive: true });
    const outside = join(root, 'outside');
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(evilMedia, 'video-matting'));
    const badSvc = createVideoMattingService({
      store: { get: () => ({ id: 'ws1' }), workspacesDir: root },
      mediaDir: evilMedia,
      resolveVideoPath: async () => srcVideo,
      getSeam: () => ({ execute: async () => ({}) }),
    });
    await assert.rejects(
      () => badSvc('ws1', parseVideoMattingRequest({ nodeId: 'n1', videoPath: srcVideo })),
      (err) => err.status === 500,
    );
    assert.equal(existsSync(join(outside, 'ws1')), false);

    // Cleanup on execute error, empty output, and persist failure + signal propagation
    let seenSignal;
    let capturedDest = '';
    const failExecSvc = createVideoMattingService({
      store: { get: () => ({ id: 'ws1' }), workspacesDir: root },
      mediaDir,
      resolveVideoPath: async () => srcVideo,
      getSeam: () => ({
        execute: async (req) => {
          seenSignal = req.signal;
          capturedDest = req.dest;
          writeFileSync(req.dest, 'partial');
          throw Object.assign(new Error('/secret/ffmpeg crash'), { code: 'video-matting-failed' });
        },
      }),
    });
    const ac = new AbortController();
    await assert.rejects(
      () => failExecSvc('ws1', parseVideoMattingRequest({ nodeId: 'n1', videoPath: srcVideo }), ac.signal),
      (err) => err.code === 'matting-failed' && !JSON.stringify(err.upstream ?? {}).includes('/secret'),
    );
    assert.equal(seenSignal, ac.signal);
    assert.equal(existsSync(capturedDest), false);

    const emptyOutSvc = createVideoMattingService({
      store: { get: () => ({ id: 'ws1' }), workspacesDir: root },
      mediaDir,
      resolveVideoPath: async () => srcVideo,
      getSeam: () => ({ execute: async (req) => { capturedDest = req.dest; writeFileSync(req.dest, ''); return {}; } }),
    });
    await assert.rejects(
      () => emptyOutSvc('ws1', parseVideoMattingRequest({ nodeId: 'n1', videoPath: srcVideo })),
      (err) => err.code === 'matting-failed',
    );
    assert.equal(existsSync(capturedDest), false);

    const failPersistSvc = createVideoMattingService({
      store: { get: () => ({ id: 'ws1' }), workspacesDir: root },
      mediaDir,
      resolveVideoPath: async () => srcVideo,
      getSeam: () => ({ execute: async (req) => { capturedDest = req.dest; writeFileSync(req.dest, 'ok'); return {}; } }),
      persistProjectMedia: async () => { throw new Error('disk full'); },
    });
    await assert.rejects(
      () => failPersistSvc('ws1', parseVideoMattingRequest({ nodeId: 'n1', videoPath: srcVideo })),
      /disk full/,
    );
    assert.equal(existsSync(capturedDest), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
