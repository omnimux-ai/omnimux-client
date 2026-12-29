import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createVideoCompareRoutes } from '../routes/videoCompareRoutes.ts';
import { createVideoCompareService } from './service.ts';
import { parseVideoCompareRequest } from './schema.ts';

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
      if (id !== 'ws_cmp') throw Object.assign(new Error('not found'), { code: 'workspace-not-found' });
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('videoCompare routes enforce 403 not-local, 400 invalid-id before body parse, and 404 workspace-not-found', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-cmp-route-'));
  try {
    const routes = createVideoCompareRoutes({ store: makeStore(root), mediaDir: root });
    const crossOrigin = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_cmp/compare-video', {
      body: { mode: 'invalid' },
      origin: 'https://evil.example',
      referer: 'https://evil.example/',
      host: '127.0.0.1:3000',
    });
    assert.equal(crossOrigin?.status, 403);
    assert.equal(crossOrigin?.body?.error, 'not-local');

    const badId = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/bad%20id/compare-video', makeLocalReq({ invalid: true }));
    assert.equal(badId?.status, 400);
    assert.equal(badId?.body?.error, 'invalid-id');

    const missingWs = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_unknown/compare-video', makeLocalReq({ invalid: true }));
    assert.equal(missingWs?.status, 404);
    assert.equal(missingWs?.body?.error, 'workspace-not-found');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseVideoCompareRequest validates compare and reveal_slowmo payloads strictly', () => {
  assert.throws(() => parseVideoCompareRequest(null));
  assert.throws(() => parseVideoCompareRequest({ mode: 'unknown' }));
  assert.throws(() => parseVideoCompareRequest({
    mode: 'compare',
    original: { nodeId: 'a', videoPath: 'a.mp4' },
    remake: { nodeId: 'b', videoPath: 'b.mp4' },
    layout: 'diag',
  }));
  assert.throws(() => parseVideoCompareRequest({
    mode: 'reveal_slowmo',
    original: { nodeId: 'a', videoPath: 'a.mp4' },
    revealStartSeconds: 5,
    revealEndSeconds: 4,
  }));
  assert.throws(() => parseVideoCompareRequest({
    mode: 'reveal_slowmo',
    original: { nodeId: 'a', videoPath: 'a.mp4' },
    revealStartSeconds: 0,
    revealEndSeconds: 12,
  }));

  const dual = parseVideoCompareRequest({
    mode: 'compare',
    original: { nodeId: 'a', videoPath: 'a.mp4' },
    remake: { nodeId: 'b', videoPath: 'b.mp4' },
    layout: 'top_bottom',
    audioSource: 'remake',
    durationMode: 'longest',
    showLabels: true,
    originalLabel: ' 原片\n ',
    remakeLabel: '重拍',
  });
  assert.equal(dual.mode, 'compare');
  assert.equal(dual.layout, 'top_bottom');
  assert.equal(dual.originalLabel, '原片');

  const slowmo = parseVideoCompareRequest({
    mode: 'reveal_slowmo',
    original: { nodeId: 'a', videoPath: 'a.mp4' },
    revealStartSeconds: 1,
    revealEndSeconds: 3,
  });
  assert.equal(slowmo.mode, 'reveal_slowmo');
  assert.equal(slowmo.frameHoldSeconds, 0.2);
  assert.equal(slowmo.freezeSeconds, 0.8);
  assert.equal(slowmo.zoomFactor, 1.25);
});

test('videoCompare rejects missing mediaDir, missing seam, remote paths, traversal, virtual ?path=, and escaping symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-cmp-sec-'));
  const wsDir = join(root, 'ws_cmp');
  const mediaDir = join(root, 'media');
  const outsideFile = join(root, 'outside.mp4');
  await mkdir(wsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  await writeFile(join(wsDir, 'a.mp4'), 'video-a');
  await writeFile(outsideFile, 'secret');
  const escapingLink = join(wsDir, 'escape.mp4');
  await symlink(outsideFile, escapingLink);

  const reqBase = {
    mode: 'compare',
    original: { nodeId: 'a', videoPath: join(wsDir, 'a.mp4') },
    layout: 'side_by_side',
    audioSource: 'original',
    durationMode: 'shortest',
    showLabels: true,
    originalLabel: 'A',
    remakeLabel: 'B',
  };

  try {
    const noMediaDir = createVideoCompareService({ store: makeStore(root), mediaDir: '   ' });
    await assert.rejects(
      () => noMediaDir('ws_cmp', { ...reqBase, remake: { nodeId: 'b', videoPath: join(wsDir, 'a.mp4') } }),
      (err) => err.code === 'service-unavailable' && err.status === 503,
    );

    const noSeam = createVideoCompareService({ store: makeStore(root), mediaDir });
    await assert.rejects(
      () => noSeam('ws_cmp', { ...reqBase, remake: { nodeId: 'b', videoPath: join(wsDir, 'a.mp4') } }),
      (err) => err.code === 'service-unavailable' && err.status === 503,
    );

    const guarded = createVideoCompareService({
      store: makeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async () => {
          throw new Error('seam must not be called for denied paths');
        },
      }),
    });

    for (const badPath of [
      'https://example.com/b.mp4',
      '//cdn.example.com/b.mp4',
      'file:///etc/passwd',
      '../outside.mp4',
      '/omnimux-workflow/media/x.mp4?path=/etc/passwd',
      escapingLink,
    ]) {
      await assert.rejects(
        () => guarded('ws_cmp', { ...reqBase, remake: { nodeId: 'b', videoPath: badPath } }),
        (err) => err.code === 'path-denied' && err.status === 403,
        `expected 403 path-denied for ${badPath}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoCompare dual-video compare forwards options, propagates degraded, persists lineage, and cleans temp dir', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-cmp-dual-'));
  const wsDir = join(root, 'ws_cmp');
  const mediaDir = join(root, 'media');
  await mkdir(wsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  const orig = join(wsDir, 'orig.mp4');
  const remake = join(wsDir, 'remake.mp4');
  await writeFile(orig, 'orig');
  await writeFile(remake, 'remake');

  const seamCalls = [];
  const persistedCalls = [];
  let tempDest = '';

  const service = createVideoCompareService({
    store: makeStore(root),
    mediaDir,
    getSeam: () => ({
      execute: async (args) => {
        seamCalls.push(args);
        if (args.capability === 'media_metadata') {
          if (args.input.mediaKind === 'auto') {
            return { result: { duration: 6.2, width: 1280, height: 360, fps: 30, has_audio: false } };
          }
          return { result: { duration: args.input.mediaUrl === orig ? 6.2 : 8.4, width: 640, height: 360, codec_type: 'video', fps: 30 } };
        }
        assert.equal(args.capability, 'video_compare');
        tempDest = args.dest;
        await mkdir(dirname(tempDest), { recursive: true });
        await writeFile(tempDest, 'fake-mp4-bytes');
        return {
          result: {
            layout: 'side_by_side',
            audioSource: 'none',
            durationMode: 'shortest',
            durationSeconds: 6.2,
            labelsApplied: false,
            degraded: ['drawtext-missing'],
          },
        };
      },
    }),
    persistProjectMedia: async (opts) => {
      persistedCalls.push(opts);
      return {
        destAbs: join(mediaDir, 'persisted.mp4'),
        url: '/omnimux-workflow/api/workspaces/ws_cmp/file?rel=artifacts/video-compare/persisted.mp4',
        relativePath: 'artifacts/video-compare/persisted.mp4',
        relPath: 'artifacts/video-compare/persisted.mp4',
        sha256: 'abc',
        assetId: 'asset_1',
        sizeBytes: 14,
      };
    },
  });

  try {
    const out = await service('ws_cmp', {
      mode: 'compare',
      original: { nodeId: 'n1', videoPath: orig },
      remake: { nodeId: 'n2', videoPath: remake },
      layout: 'side_by_side',
      audioSource: 'none',
      durationMode: 'shortest',
      showLabels: true,
      originalLabel: '原片',
      remakeLabel: '新版',
      title: '分屏对比',
    });

    const compareCall = seamCalls.find((c) => c.capability === 'video_compare');
    assert.equal(compareCall.input.mode, 'compare');
    assert.equal(compareCall.input.layout, 'side_by_side');
    assert.equal(compareCall.input.audioSource, 'none');
    assert.equal(compareCall.input.originalLabel, '原片');
    assert.equal(compareCall.input.remakeLabel, '新版');

    assert.equal(out.width, 1280);
    assert.equal(out.height, 360);
    assert.equal(out.durationSeconds, 6.2);
    assert.equal(out.hasAudio, false);
    assert.equal(out.labelsApplied, false);
    assert.deepEqual(out.degraded, ['drawtext-missing']);

    assert.equal(persistedCalls.length, 1);
    assert.equal(persistedCalls[0].subdir, 'video-compare');
    assert.deepEqual(persistedCalls[0].lineage, {
      kind: 'video_compare',
      mode: 'compare',
      sourceVideoNodeIds: ['n1', 'n2'],
      layout: 'side_by_side',
    });

    assert.equal(existsSync(dirname(tempDest)), false);
    const tmpEntries = await readdir(join(mediaDir, '.tmp'));
    assert.equal(tmpEntries.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('videoCompare reveal_slowmo forwards params, validates duration/range, and maps ffmpeg/timeout errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-cmp-slowmo-'));
  const wsDir = join(root, 'ws_cmp');
  const mediaDir = join(root, 'media');
  await mkdir(wsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  const src = join(wsDir, 'src.mp4');
  await writeFile(src, 'src');

  let probeResult = { duration: 10, width: 720, height: 1280, codec_type: 'video', fps: 30 };
  let compareError = null;
  const compareInputs = [];

  const service = createVideoCompareService({
    store: makeStore(root),
    mediaDir,
    getSeam: () => ({
      execute: async (args) => {
        if (args.capability === 'media_metadata') {
          if (args.input.mediaKind === 'auto') {
            return { result: { duration: 14.8, width: 720, height: 1280, fps: 30, has_audio: false } };
          }
          return { result: probeResult };
        }
        compareInputs.push(args.input);
        if (compareError) throw compareError;
        await mkdir(dirname(args.dest), { recursive: true });
        await writeFile(args.dest, 'slowmo-mp4');
        return { result: { mode: 'reveal_slowmo', estimatedDurationSeconds: 14.8, degraded: [] } };
      },
    }),
  });

  const baseSlowmo = {
    mode: 'reveal_slowmo',
    original: { nodeId: 'n1', videoPath: src },
    revealStartSeconds: 3,
    revealEndSeconds: 5,
    leadInSeconds: 1,
    reactionSeconds: 1,
    frameHoldSeconds: 0.2,
    freezeSeconds: 0.8,
    zoomFactor: 1.5,
    focusX: 0.5,
    focusY: 0.4,
  };

  try {
    const out = await service('ws_cmp', baseSlowmo);
    assert.equal(out.mode, 'reveal_slowmo');
    assert.equal(out.hasAudio, false);
    assert.equal(out.width, 720);
    assert.equal(out.height, 1280);
    assert.equal(compareInputs[0].zoomFactor, 1.5);
    assert.equal(compareInputs[0].focusY, 0.4);

    // End beyond duration -> 400 invalid-range
    await assert.rejects(
      () => service('ws_cmp', { ...baseSlowmo, revealStartSeconds: 8, revealEndSeconds: 10.5 }),
      (err) => err.code === 'invalid-range' && err.status === 400,
    );

    // Duration > 600s -> 422 duration-too-long
    probeResult = { duration: 601, width: 720, height: 1280, codec_type: 'video', fps: 30 };
    await assert.rejects(
      () => service('ws_cmp', baseSlowmo),
      (err) => err.code === 'duration-too-long' && err.status === 422,
    );

    // Audio-only probe shape from real probe.js (codec_type: null, width: 0, height: 0) -> 422 no-video-stream
    probeResult = { duration: 10, width: 0, height: 0, codec_type: null, fps: 0 };
    await assert.rejects(
      () => service('ws_cmp', baseSlowmo),
      (err) => err.code === 'no-video-stream' && err.status === 422,
    );

    // Pre-aborted signal -> 499 canceled
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => service('ws_cmp', baseSlowmo, ac.signal),
      (err) => err.code === 'canceled' && err.status === 499,
    );

    // Upstream ffmpeg-missing -> 503, video-timeout -> 504
    probeResult = { duration: 10, width: 720, height: 1280, codec_type: 'video', fps: 30 };
    compareError = Object.assign(new Error('ffmpeg not found'), { code: 'ffmpeg-missing' });
    await assert.rejects(
      () => service('ws_cmp', baseSlowmo),
      (err) => err.code === 'ffmpeg-missing' && err.status === 503,
    );

    compareError = Object.assign(new Error('timed out'), { code: 'video-timeout' });
    await assert.rejects(
      () => service('ws_cmp', baseSlowmo),
      (err) => err.code === 'timeout' && err.status === 504,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
