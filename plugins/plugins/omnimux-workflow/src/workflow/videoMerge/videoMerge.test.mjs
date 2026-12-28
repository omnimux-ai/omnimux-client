import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createVideoMergeRoutes } from '../routes/videoMergeRoutes.ts';
import { mapVideoMergeExecutionError, createVideoMergeService } from './service.ts';
import { parseVideoMergeRequest } from './schema.ts';
import { videoMergeFailure } from './errors.ts';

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
      if (id !== 'ws_merge') throw Object.assign(new Error('not found'), { code: 'workspace-not-found' });
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('videoMerge routes reject cross-origin requests with 403', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-merge-unit-'));
  try {
    const routes = createVideoMergeRoutes({ store: makeStore(root), mediaDir: root });
    const res = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_merge/merge-videos', {
      body: { clips: [{ nodeId: 'a', videoPath: 'a.mp4' }, { nodeId: 'b', videoPath: 'b.mp4' }] },
      origin: 'https://evil.example',
      referer: 'https://evil.example/',
      host: '127.0.0.1:3000',
    });
    assert.equal(res?.status, 403);
    assert.equal(res?.body?.error, 'not-local');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseVideoMergeRequest validates clip bounds, mode, and keepAudio', () => {
  assert.throws(() => parseVideoMergeRequest({ clips: [{ nodeId: 'a', videoPath: 'a.mp4' }] }));
  assert.throws(() =>
    parseVideoMergeRequest({
      clips: Array.from({ length: 21 }, (_, i) => ({ nodeId: `n${i}`, videoPath: `${i}.mp4` })),
    }),
  );
  assert.throws(() =>
    parseVideoMergeRequest({
      clips: [{ nodeId: 'a', videoPath: 'a.mp4' }, { nodeId: 'b', videoPath: 'b.mp4' }],
      mode: 'normalize',
    }),
  );
  const ok = parseVideoMergeRequest({
    clips: [{ nodeId: 'a', videoPath: 'a.mp4' }, { nodeId: 'b', videoPath: 'b.mp4' }],
    mode: 'copy',
    keepAudio: false,
    title: '  拼接结果  ',
  });
  assert.deepEqual(ok, {
    clips: [{ nodeId: 'a', videoPath: 'a.mp4' }, { nodeId: 'b', videoPath: 'b.mp4' }],
    mode: 'copy',
    keepAudio: false,
    title: '拼接结果',
  });
});

test('videoMerge rejects remote URLs, protocol-relative paths, traversal, virtual ?path=, and escaping symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-merge-sec-'));
  const wsDir = join(root, 'ws_merge');
  const outsideFile = join(root, 'outside.mp4');
  await mkdir(wsDir, { recursive: true });
  await writeFile(join(wsDir, 'ok.mp4'), 'ok');
  await writeFile(outsideFile, 'secret');
  const linkPath = join(wsDir, 'escape.mp4');
  await symlink(outsideFile, linkPath);

  const service = createVideoMergeService({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async () => {
        throw new Error('videoProcess must not be called for denied paths');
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
        () =>
          service('ws_merge', {
            clips: [{ nodeId: 'a', videoPath: join(wsDir, 'ok.mp4') }, { nodeId: 'b', videoPath: badPath }],
            mode: 'auto',
            keepAudio: true,
          }),
        (err) => err.code === 'path-denied' && err.status === 400,
        `expected path-denied for ${badPath}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoMerge enforces duration limit before invoking video_merge and maps incompatible streams to 422', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-merge-logic-'));
  const wsDir = join(root, 'ws_merge');
  await mkdir(wsDir, { recursive: true });
  const a = join(wsDir, 'a.mp4');
  const b = join(wsDir, 'b.mp4');
  await writeFile(a, 'a');
  await writeFile(b, 'b');

  let mergeCalled = false;
  const overLimitService = createVideoMergeService({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') return { result: { duration: 400 } };
        mergeCalled = true;
        return { result: {} };
      },
    }),
  });

  const incompatibleService = createVideoMergeService({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') return { result: { duration: 2 } };
        throw Object.assign(new Error('mismatch'), { code: 'video-incompatible-streams' });
      },
    }),
  });

  try {
    await assert.rejects(
      () =>
        overLimitService('ws_merge', {
          clips: [{ nodeId: 'a', videoPath: a }, { nodeId: 'b', videoPath: b }],
          mode: 'auto',
          keepAudio: true,
        }),
      (err) => err.code === 'invalid-request' && err.status === 400,
    );
    assert.equal(mergeCalled, false);

    await assert.rejects(
      () =>
        incompatibleService('ws_merge', {
          clips: [{ nodeId: 'a', videoPath: a }, { nodeId: 'b', videoPath: b }],
          mode: 'copy',
          keepAudio: true,
        }),
      (err) => err.code === 'incompatible-streams' && err.status === 422,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoMerge error helpers use Object.hasOwn and sanitize echoed error codes', () => {
  const err = mapVideoMergeExecutionError({ code: 'constructor' });
  assert.equal(err.code, 'merge-failed');
  assert.equal(err.status, 502);
  const pathLike = mapVideoMergeExecutionError({ code: '/secret/host/path.mp4' });
  assert.equal(pathLike.upstream?.code, 'unknown');
  const failure = videoMergeFailure({ code: 'toString' });
  assert.equal(failure.status, 500);
  assert.equal(failure.body.error, 'merge-failed');
});

test('videoMerge copy mode reports hasAudio false for silent outputs via mediaKind auto probe', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-merge-silent-copy-'));
  const wsDir = join(root, 'ws_merge');
  await mkdir(wsDir, { recursive: true });
  const a = join(wsDir, 'a.mp4');
  const b = join(wsDir, 'b.mp4');
  await writeFile(a, 'a');
  await writeFile(b, 'b');

  const seenMediaKinds = [];
  const routes = createVideoMergeRoutes({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') {
          seenMediaKinds.push(args.input.mediaKind);
          return { result: { duration: args.input.mediaUrl === a || args.input.mediaUrl === b ? 2 : 4, width: 320, height: 240, has_audio: false } };
        }
        await writeFile(args.dest, Buffer.alloc(64, 1));
        return { result: { appliedMode: 'copy', normalized: false, clipCount: 2, keepAudio: true } };
      },
    }),
  });

  try {
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'a', videoPath: a }, { nodeId: 'b', videoPath: b }],
        mode: 'copy',
        keepAudio: true,
      }),
    );
    assert.equal(res?.status, 200);
    assert.equal(res?.body?.data?.hasAudio, false);
    assert.equal(seenMediaKinds.at(-1), 'auto');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoMerge persists result, probes final metadata, and returns copy/reencode stats', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-merge-ok-'));
  const wsDir = join(root, 'ws_merge');
  await mkdir(wsDir, { recursive: true });
  const a = join(wsDir, 'a.mp4');
  const b = join(wsDir, 'b.mp4');
  await writeFile(a, 'a');
  await writeFile(b, 'b');

  const routes = createVideoMergeRoutes({
    store: makeStore(root),
    mediaDir: join(root, 'media'),
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') {
          return { result: { duration: args.input.mediaUrl === a || args.input.mediaUrl === b ? 2 : 4, width: 640, height: 360, fps: 30, has_audio: true } };
        }
        await writeFile(args.dest, Buffer.alloc(128, 1));
        return {
          result: { appliedMode: 'reencode', normalized: true, clipCount: 2, width: 640, height: 360, fps: 30, durationSeconds: 4, hasAudio: true },
        };
      },
    }),
    persistProjectMedia: async () => ({
      destAbs: join(wsDir, 'artifacts', 'merged.mp4'),
      url: '/omnimux-workflow/media/merged.mp4',
      relativePath: 'artifacts/merged.mp4',
      relPath: 'artifacts/merged.mp4',
      sha256: 'abc123',
      assetId: 'asset_1',
      sizeBytes: 128,
    }),
  });

  try {
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'a', videoPath: a }, { nodeId: 'b', videoPath: b }],
        mode: 'auto',
        keepAudio: true,
        title: '拼接视频 (2)',
      }),
    );
    assert.equal(res?.status, 200);
    assert.equal(res?.body?.ok, true);
    assert.equal(res?.body?.data?.appliedMode, 'reencode');
    assert.equal(res?.body?.data?.normalized, true);
    assert.equal(res?.body?.data?.clipCount, 2);
    assert.equal(res?.body?.data?.durationSeconds, 4);
    assert.equal(res?.body?.data?.width, 640);
    assert.equal(res?.body?.data?.height, 360);
    assert.equal(res?.body?.data?.hasAudio, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
