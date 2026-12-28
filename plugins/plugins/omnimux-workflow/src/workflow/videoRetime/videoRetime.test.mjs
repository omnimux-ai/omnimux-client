import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoRetimeRequest } from './schema.ts';
import { createVideoRetimeService, resolveStrictLocalVideoPath } from './service.ts';
import { createVideoRetimeRoutes } from '../routes/videoRetimeRoutes.ts';

function makeFakeStore(rootDir, workspaceId = 'ws_retime') {
  return {
    workspacesDir: rootDir,
    get(id) {
      if (id !== workspaceId) {
        const err = new Error('not found');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot() {
      return null;
    },
  };
}

test('parseVideoRetimeRequest validates speed bounds, rejects 1x noop, and defaults mode/keepAudio', () => {
  const slow = parseVideoRetimeRequest({
    nodeId: 'n1',
    videoPath: '/tmp/clip.mp4',
    speed: 0.5,
  });
  assert.equal(slow.mode, 'smooth');
  assert.equal(slow.keepAudio, true);

  const fast = parseVideoRetimeRequest({
    nodeId: 'n1',
    videoPath: '/tmp/clip.mp4',
    speed: 2,
    keepAudio: false,
  });
  assert.equal(fast.mode, 'even');
  assert.equal(fast.keepAudio, false);

  assert.throws(() => parseVideoRetimeRequest({ nodeId: 'n1', videoPath: '/tmp/clip.mp4', speed: 1 }));
  assert.throws(() => parseVideoRetimeRequest({ nodeId: 'n1', videoPath: '/tmp/clip.mp4', speed: 0.1 }));
  assert.throws(() => parseVideoRetimeRequest({ nodeId: 'n1', videoPath: '/tmp/clip.mp4', speed: 5 }));
});

test('createVideoRetimeRoutes rejects cross-origin writes with 403', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-retime-route-'));
  try {
    const routes = createVideoRetimeRoutes({ store: makeFakeStore(dir) });
    const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_retime/retime-video', {
      origin: 'https://evil.example',
      host: '127.0.0.1:8080',
      body: { nodeId: 'n1', videoPath: 'a.mp4', speed: 0.5 },
    });
    assert.equal(res?.status, 403);
    assert.equal(res?.body.error, 'not-local');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('service probes media_metadata, passes anti-clamp bookend/keepAudio params, and cleans temp dir', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-retime-svc-'));
  const wsDir = join(dir, 'ws_retime');
  const videoPath = join(wsDir, 'sample.mp4');
  const calls = [];
  try {
    await mkdir(wsDir, { recursive: true });
    await writeFile(videoPath, Buffer.from('fake-mp4-data'));

    const service = createVideoRetimeService({
      store: makeFakeStore(dir),
      resolveVideoPath: () => videoPath,
      getSeam(name) {
        if (name !== 'videoProcess') return undefined;
        return {
          async execute(args) {
            calls.push(args);
            if (args.capability === 'media_metadata') {
              return { files: [], result: { duration: 4.0, fps: 30, width: 640, height: 360 } };
            }
            if (args.capability === 'video_retime') {
              await writeFile(args.dest, Buffer.from('retimed-bytes'));
              return {
                files: [{ path: args.dest, kind: 'video' }],
                result: {
                  appliedMode: 'smooth',
                  width: 640,
                  height: 360,
                  fps: 30,
                  durationSeconds: 16.0,
                  sourceDurationSeconds: 4.0,
                  speed: 0.25,
                  degraded: false,
                },
              };
            }
            throw new Error(`unexpected capability: ${args.capability}`);
          },
        };
      },
    });

    const out = await service('ws_retime', {
      nodeId: 'n1',
      videoPath,
      speed: 0.25,
      mode: 'smooth',
      keepAudio: true,
      title: '测试 0.25x 变速',
    });

    assert.equal(calls.length, 2);
    assert.equal(calls[0].capability, 'media_metadata');
    assert.equal(calls[1].capability, 'video_retime');
    assert.equal(calls[1].input.bookend, true);
    assert.equal(calls[1].input.maxSlowdown, 4);
    assert.equal(calls[1].input.maxSpeedup, 3);
    assert.equal(calls[1].input.keepAudio, true);
    assert.equal(calls[1].input.targetDurationSeconds, 16);
    assert.equal(out.durationSeconds, 16);
    assert.equal(out.appliedSpeed, 0.25);

    await assert.rejects(() => access(calls[1].dest));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('service rejects remote URLs, >600s outputs, and cleans temp dir on engine failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-retime-err-'));
  const wsDir = join(dir, 'ws_retime');
  const videoPath = join(wsDir, 'long.mp4');
  let capturedDest = '';
  try {
    await mkdir(wsDir, { recursive: true });
    await writeFile(videoPath, Buffer.from('fake-mp4-data'));

    const serviceLong = createVideoRetimeService({
      store: makeFakeStore(dir),
      resolveVideoPath: () => videoPath,
      getSeam: () => ({
        async execute(args) {
          if (args.capability === 'media_metadata') {
            return { files: [], result: { duration: 200, fps: 30 } };
          }
          capturedDest = args.dest;
          throw new Error('should not execute');
        },
      }),
    });

    await assert.rejects(
      () => serviceLong('ws_retime', { nodeId: 'n1', videoPath: 'https://example.com/v.mp4', speed: 0.5, mode: 'smooth', keepAudio: true, title: 'x' }),
      (err) => err.status === 400 && err.code === 'path-denied',
    );
    await assert.rejects(
      () => serviceLong('ws_retime', { nodeId: 'n1', videoPath, speed: 0.25, mode: 'smooth', keepAudio: true, title: 'x' }),
      (err) => err.status === 400 && err.code === 'invalid-request',
    );

    const serviceFail = createVideoRetimeService({
      store: makeFakeStore(dir),
      resolveVideoPath: () => videoPath,
      getSeam: () => ({
        async execute(args) {
          if (args.capability === 'media_metadata') {
            return { files: [], result: { duration: 2, fps: 24 } };
          }
          capturedDest = args.dest;
          await writeFile(args.dest, Buffer.from('partial'));
          throw Object.assign(new Error('boom'), { code: 'video-timeout' });
        },
      }),
    });
    await assert.rejects(
      () => serviceFail('ws_retime', { nodeId: 'n1', videoPath, speed: 2, mode: 'even', keepAudio: true, title: 'x' }),
      (err) => err.status === 504 && err.code === 'timeout',
    );
    assert.ok(capturedDest);
    await assert.rejects(() => access(capturedDest));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveStrictLocalVideoPath enforces containment, rejectSymlinks, schemes, and ?path= smuggling', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-retime-sec-'));
  const wsDir = join(dir, 'ws_retime');
  const mediaDir = join(dir, 'media');
  const outsideFile = join(dir, 'outside.mp4');
  const escapeLink = join(wsDir, 'escape.mp4');
  const validFile = join(mediaDir, 'ok.mp4');
  try {
    await mkdir(wsDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });
    await writeFile(outsideFile, Buffer.from('outside'));
    await writeFile(validFile, Buffer.from('ok'));
    await symlink(outsideFile, escapeLink);

    const deps = { store: makeFakeStore(dir), mediaDir };
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', ' https://example.com/v.mp4'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', 'file:///etc/passwd'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', 'concat:/etc/passwd'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', '/omnimux-workflow/media/../../outside.mp4'), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', `/omnimux-workflow/media/ok.mp4?path=${encodeURIComponent(outsideFile)}`), (e) => e.code === 'path-denied');
    await assert.rejects(() => resolveStrictLocalVideoPath(deps, 'ws_retime', escapeLink), (e) => e.code === 'path-denied');

    const ok = await resolveStrictLocalVideoPath(deps, 'ws_retime', '/omnimux-workflow/media/ok.mp4');
    assert.ok(ok.endsWith('ok.mp4'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('service returns 503 when videoProcess seam missing and 502 on empty output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-retime-seam-'));
  const wsDir = join(dir, 'ws_retime');
  const videoPath = join(wsDir, 'sample.mp4');
  try {
    await mkdir(wsDir, { recursive: true });
    await writeFile(videoPath, Buffer.from('fake'));

    const noSeam = createVideoRetimeService({ store: makeFakeStore(dir) });
    await assert.rejects(
      () => noSeam('ws_retime', { nodeId: 'n1', videoPath, speed: 0.5, mode: 'smooth', keepAudio: true, title: 'x' }),
      (e) => e.status === 503 && e.code === 'service-unavailable',
    );

    const emptyOut = createVideoRetimeService({
      store: makeFakeStore(dir),
      getSeam: () => ({
        async execute(args) {
          if (args.capability === 'media_metadata') return { files: [], result: { duration: 2, fps: 24 } };
          await writeFile(args.dest, Buffer.alloc(0));
          return { files: [], result: {} };
        },
      }),
    });
    await assert.rejects(
      () => emptyOut('ws_retime', { nodeId: 'n1', videoPath, speed: 0.5, mode: 'smooth', keepAudio: true, title: 'x' }),
      (e) => e.status === 502 && e.code === 'retime-failed',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
