import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createVideoSceneSplitRoutes } from '../routes/videoSceneSplitRoutes.ts';
import { createVideoSceneSplitService, mapVideoSceneSplitExecutionError } from './service.ts';
import { parseVideoSceneSplitDetectRequest, parseVideoSceneSplitExecuteRequest } from './schema.ts';
import { videoSceneSplitFailure } from './errors.ts';

function makeLocalReq(body) {
  return {
    body,
    origin: 'http://127.0.0.1:3000',
    referer: 'http://127.0.0.1:3000/',
    host: '127.0.0.1:3000',
  };
}

function makeStore(workspacesDir) {
  return {
    workspacesDir,
    get(id) {
      if (id !== 'ws_split') throw Object.assign(new Error('not found'), { code: 'workspace-not-found' });
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('videoSceneSplit rejects cross-origin requests on both detect and execute routes with 403', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-split-unit-'));
  try {
    const routes = createVideoSceneSplitRoutes({ store: makeStore(root), mediaDir: root });
    for (const suffix of ['detect', 'execute']) {
      const res = await routes.tryHandle('POST', `/omnimux-workflow/api/workspaces/ws_split/split-video/${suffix}`, {
        body: { nodeId: 'v1', videoPath: 'a.mp4' },
        origin: 'https://evil.example',
        referer: 'https://evil.example/',
        host: '127.0.0.1:3000',
      });
      assert.equal(res?.status, 403);
      assert.equal(res?.body?.error, 'not-local');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('schema parsers validate sensitivity, minShotSeconds, segment count, and bounds', () => {
  assert.throws(() => parseVideoSceneSplitDetectRequest({ nodeId: 'v1', videoPath: 'a.mp4', sensitivity: 'turbo' }));
  assert.throws(() => parseVideoSceneSplitDetectRequest({ nodeId: 'v1', videoPath: 'a.mp4', minShotSeconds: 0.05 }));
  assert.throws(() => parseVideoSceneSplitExecuteRequest({ nodeId: 'v1', videoPath: 'a.mp4', segments: [] }));
  assert.throws(() => parseVideoSceneSplitExecuteRequest({
    nodeId: 'v1',
    videoPath: 'a.mp4',
    segments: Array.from({ length: 21 }, (_, i) => ({ index: i + 1, startSeconds: i, endSeconds: i + 1 })),
  }));
  assert.throws(() => parseVideoSceneSplitExecuteRequest({
    nodeId: 'v1',
    videoPath: 'a.mp4',
    segments: [{ index: 1, startSeconds: 2, endSeconds: 1 }],
  }));
  assert.throws(() => parseVideoSceneSplitExecuteRequest({
    nodeId: 'v1',
    videoPath: 'a.mp4',
    segments: [{ index: 1, startSeconds: null, endSeconds: 2 }],
  }));
  assert.throws(() => parseVideoSceneSplitExecuteRequest({
    nodeId: 'v1',
    videoPath: 'a.mp4',
    segments: [{ index: 1, startSeconds: '', endSeconds: 2 }],
  }));
  assert.throws(() => parseVideoSceneSplitDetectRequest({ nodeId: 'v1', videoPath: 'a.mp4', minShotSeconds: '1' }));
  assert.deepEqual(
    parseVideoSceneSplitDetectRequest({ nodeId: 'v1', videoPath: 'a.mp4', sensitivity: 'high', minShotSeconds: 1 }),
    { nodeId: 'v1', videoPath: 'a.mp4', sensitivity: 'high', minShotSeconds: 1 },
  );
});

test('videoSceneSplit blocks remote URLs, protocol-relative paths, traversal, virtual ?path=, and escaping symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-split-sec-'));
  const wsDir = join(root, 'ws_split');
  const outsideFile = join(root, 'outside.mp4');
  await mkdir(wsDir, { recursive: true });
  await writeFile(outsideFile, 'secret');
  const linkPath = join(wsDir, 'escape.mp4');
  await symlink(outsideFile, linkPath);

  const service = createVideoSceneSplitService({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async () => {
        throw new Error('videoProcess must not run on denied path');
      },
    }),
  });

  const deniedPaths = [
    'https://example.com/a.mp4',
    '  https://example.com/a.mp4',
    'http://127.0.0.1:9999/a.mp4',
    'file:///etc/passwd',
    'concat:a.mp4|b.mp4',
    '//cdn.example.com/a.mp4',
    '../outside.mp4',
    '/omnimux-workflow/media/x.mp4?path=/etc/passwd',
    linkPath,
  ];

  try {
    for (const badPath of deniedPaths) {
      await assert.rejects(
        () => service.detect('ws_split', { nodeId: 'v1', videoPath: badPath, sensitivity: 'medium', minShotSeconds: 0.5 }),
        (err) => err.code === 'path-denied' && err.status === 400,
        `expected detect path-denied for ${badPath}`,
      );
      await assert.rejects(
        () => service.execute('ws_split', {
          nodeId: 'v1',
          videoPath: badPath,
          segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
          keepAudio: true,
        }),
        (err) => err.code === 'path-denied' && err.status === 400,
        `expected execute path-denied for ${badPath}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoSceneSplit detects shots, enforces 600s limit, probes has_audio via auto mediaKind, and sanitizes errors', async () => {
  const err = mapVideoSceneSplitExecutionError({ code: '/secret/path.mp4' });
  assert.equal(err.upstream?.code, 'unknown');
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  assert.equal(mapVideoSceneSplitExecutionError(abortErr).code, 'canceled');
  assert.equal(videoSceneSplitFailure({ code: 'constructor' }).status, 500);

  const root = await mkdtemp(join(tmpdir(), 'wf-split-ok-'));
  const wsDir = join(root, 'ws_split');
  await mkdir(wsDir, { recursive: true });
  const src = join(wsDir, 'src.mp4');
  await writeFile(src, 'src');

  const seenMediaKinds = [];
  const routes = createVideoSceneSplitRoutes({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') {
          seenMediaKinds.push(args.input.mediaKind);
          if (String(args.input.mediaUrl).endsWith('/src.mp4')) {
            return { result: { duration: 6, width: 640, height: 360, has_audio: false } };
          }
          return { result: { duration: 2, width: 640, height: 360, fps: 24, has_audio: false } };
        }
        if (args.capability === 'video_scene_detect') {
          return { result: { scenes: [{ start: 2 }, { start: 4 }], detector: 'ffmpeg' } };
        }
        if (args.capability === 'video_split') {
          for (let i = 0; i < args.input.segments.length; i += 1) {
            await writeFile(join(args.dest, `segment-${String(i + 1).padStart(3, '0')}.mp4`), Buffer.alloc(64, 1));
          }
          return { result: { segmentCount: args.input.segments.length } };
        }
        throw new Error('unexpected capability');
      },
    }),
  });

  try {
    const det = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_split/split-video/detect',
      makeLocalReq({ nodeId: 'v1', videoPath: src, sensitivity: 'medium', minShotSeconds: 0.5 }),
    );
    assert.equal(det?.status, 200);
    assert.equal(det.body.data.shots.length, 3);
    assert.equal(det.body.data.hasAudio, false);

    const execRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_split/split-video/execute',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        segments: det.body.data.shots.map((s) => ({ index: s.index, startSeconds: s.startSeconds, endSeconds: s.endSeconds })),
        keepAudio: true,
      }),
    );
    assert.equal(execRes?.status, 200);
    assert.equal(execRes.body.data.segments.length, 3);
    assert.equal(execRes.body.data.segments[0].hasAudio, false);
    assert.ok(seenMediaKinds.every((k) => k === 'auto'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoSceneSplit enforces 0.5s/600s bounds and cleans temp dirs and partial outputs on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-split-bounds-'));
  const wsDir = join(root, 'ws_split');
  const mediaDir = join(root, 'media');
  await mkdir(wsDir, { recursive: true });
  const src = join(wsDir, 'src.mp4');
  await writeFile(src, 'src');

  let mockDuration = 601;
  let failAtSplit = false;
  let omitSecondSegment = false;
  let capturedTempDir = '';
  const service = createVideoSceneSplitService({
    store: makeStore(root),
    mediaDir,
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') {
          return { result: { duration: mockDuration, width: 640, height: 360, has_audio: true } };
        }
        if (args.capability === 'video_scene_detect') {
          capturedTempDir = args.dest;
          if (failAtSplit) throw Object.assign(new Error('boom'), { code: 'video-timeout' });
          return { result: { shots: [{ start: 0, end: 2 }] } };
        }
        if (args.capability === 'video_split') {
          capturedTempDir = args.dest;
          await writeFile(join(args.dest, 'segment-001.mp4'), Buffer.alloc(64, 1));
          if (!omitSecondSegment) {
            await writeFile(join(args.dest, 'segment-002.mp4'), Buffer.alloc(64, 1));
          }
          return { result: {} };
        }
        throw new Error('unexpected capability');
      },
    }),
  });

  try {
    await assert.rejects(
      () => service.detect('ws_split', { nodeId: 'v1', videoPath: src, sensitivity: 'medium', minShotSeconds: 0.5 }),
      (e) => e.code === 'invalid-request' && e.status === 400,
    );
    mockDuration = 0.2;
    await assert.rejects(
      () => service.detect('ws_split', { nodeId: 'v1', videoPath: src, sensitivity: 'medium', minShotSeconds: 0.5 }),
      (e) => e.code === 'invalid-request' && e.status === 400,
    );

    mockDuration = 6;
    failAtSplit = true;
    await assert.rejects(
      () => service.detect('ws_split', { nodeId: 'v1', videoPath: src, sensitivity: 'medium', minShotSeconds: 0.5 }),
      (e) => e.code === 'timeout' && e.status === 504,
    );
    assert.ok(capturedTempDir);
    const dirsAfterDetectErr = await readdir(tmpdir());
    assert.equal(dirsAfterDetectErr.includes(capturedTempDir.split('/').pop()), false);

    failAtSplit = false;
    omitSecondSegment = true;
    await assert.rejects(
      () => service.execute('ws_split', {
        nodeId: 'v1',
        videoPath: src,
        segments: [
          { index: 1, startSeconds: 0, endSeconds: 2 },
          { index: 2, startSeconds: 2, endSeconds: 4 },
        ],
        keepAudio: true,
      }),
      (e) => e.code === 'split-failed' && e.status === 502,
    );
    const dirsAfterExecErr = await readdir(tmpdir());
    assert.equal(dirsAfterExecErr.includes(capturedTempDir.split('/').pop()), false);
    const fallbackOutDir = join(mediaDir, 'video-scene-split', 'ws_split');
    const leftover = await readdir(fallbackOutDir);
    assert.deepEqual(leftover, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
