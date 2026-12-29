import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createImageSlideshowRoutes } from '../routes/imageSlideshowRoutes.ts';
import { createImageSlideshowService } from './service.ts';
import { parseImageSlideshowRequest } from './schema.ts';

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
      if (id !== 'ws_ss') throw Object.assign(new Error('not found'), { code: 'workspace-not-found' });
      return { id, nodes: [] };
    },
    resolveProjectRoot: () => null,
  };
}

test('imageSlideshow routes enforce 403 not-local, 400 invalid-id before body parse, and 404 workspace-not-found', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-ss-route-'));
  try {
    const routes = createImageSlideshowRoutes({ store: makeStore(root), mediaDir: root });
    const crossOrigin = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_ss/image-slideshow', {
      body: { invalid: true },
      origin: 'https://evil.example',
      referer: 'https://evil.example/',
      host: '127.0.0.1:3000',
    });
    assert.equal(crossOrigin?.status, 403);
    assert.equal(crossOrigin?.body?.error, 'not-local');

    const badId = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/bad%20id/image-slideshow', makeLocalReq({ invalid: true }));
    assert.equal(badId?.status, 400);
    assert.equal(badId?.body?.error, 'invalid-id');

    const missingWs = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_other/image-slideshow', makeLocalReq({ invalid: true }));
    assert.equal(missingWs?.status, 404);
    assert.equal(missingWs?.body?.error, 'workspace-not-found');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseImageSlideshowRequest validates image count, total duration cap, enums, and volume', () => {
  assert.throws(() => parseImageSlideshowRequest({ images: [{ nodeId: 'a', imagePath: 'a.png' }] }));
  assert.throws(() =>
    parseImageSlideshowRequest({
      images: Array.from({ length: 31 }, (_, i) => ({ nodeId: `n${i}`, imagePath: `${i}.png` })),
    }),
  );
  assert.throws(
    () =>
      parseImageSlideshowRequest({
        images: Array.from({ length: 25 }, (_, i) => ({ nodeId: `n${i}`, imagePath: `${i}.png` })),
        durationPerImage: 25,
        transitionType: 'none',
      }),
    (err) => err.code === 'duration-too-long' && err.status === 422,
  );
  assert.throws(() =>
    parseImageSlideshowRequest({
      images: [{ nodeId: 'a', imagePath: 'a.png' }, { nodeId: 'b', imagePath: 'b.png' }],
      audio: { nodeId: 'au', audioPath: 'bgm.wav' },
      audioVolume: 0,
    }),
  );
  const ok = parseImageSlideshowRequest({
    images: [{ nodeId: 'a', imagePath: 'a.png' }, { nodeId: 'b', imagePath: 'b.png' }],
    durationPerImage: 2,
    transitionType: 'fade',
    resolution: '1080p',
    aspectRatio: '16:9',
    title: '  合集视频  ',
  });
  assert.equal(ok.images.length, 2);
  assert.equal(ok.estimatedDurationSeconds, 3.5);
  assert.equal(ok.title, '合集视频');
});

test('imageSlideshow rejects blank mediaDir, missing seam, pre-aborted signal, and remote/traversal/symlink paths without calling seam', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-ss-sec-'));
  const wsDir = join(root, 'ws_ss');
  const mediaDir = join(root, 'media');
  const outsideFile = join(root, 'outside.png');
  await mkdir(wsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  const imgA = join(wsDir, 'a.png');
  await writeFile(imgA, 'png-bytes');
  await writeFile(outsideFile, 'secret');
  const escapingLink = join(wsDir, 'escape.png');
  await symlink(outsideFile, escapingLink);

  const reqBase = {
    images: [{ nodeId: 'a', imagePath: imgA }, { nodeId: 'b', imagePath: imgA }],
    durationPerImage: 2,
    resolution: '720p',
    aspectRatio: 'auto',
    transitionType: 'fade',
    audioVolume: 1,
    frameRate: 30,
    estimatedDurationSeconds: 3.5,
  };

  try {
    const noMediaDir = createImageSlideshowService({ store: makeStore(root), mediaDir: '   ' });
    await assert.rejects(() => noMediaDir('ws_ss', reqBase), (err) => err.code === 'service-unavailable' && err.status === 503);

    const noSeam = createImageSlideshowService({ store: makeStore(root), mediaDir });
    await assert.rejects(() => noSeam('ws_ss', reqBase), (err) => err.code === 'service-unavailable' && err.status === 503);

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => noSeam('ws_ss', reqBase, ac.signal), (err) => err.code === 'canceled' && err.status === 499);

    const guarded = createImageSlideshowService({
      store: makeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async () => {
          throw new Error('seam must not be called for denied paths');
        },
      }),
    });

    for (const badPath of [
      'https://example.com/b.png',
      '//cdn.example.com/b.png',
      'file:///etc/passwd',
      '../outside.png',
      '/omnimux-workflow/media/x.png?path=/etc/passwd',
      escapingLink,
    ]) {
      await assert.rejects(
        () => guarded('ws_ss', { ...reqBase, images: [{ nodeId: 'a', imagePath: imgA }, { nodeId: 'b', imagePath: badPath }] }),
        (err) => err.code === 'path-denied' && err.status === 403,
        `expected 403 path-denied for ${badPath}`,
      );
    }

    for (const badAudio of ['https://example.com/bgm.mp3', '//cdn.example.com/bgm.mp3', '../outside.png']) {
      await assert.rejects(
        () => guarded('ws_ss', { ...reqBase, audio: { nodeId: 'au', audioPath: badAudio } }),
        (err) => err.code === 'path-denied' && err.status === 403,
        `expected 403 path-denied for audio ${badAudio}`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('imageSlideshow executes without audio and with audio + xfade degraded propagation + lineage + temp cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wf-ss-run-'));
  const wsDir = join(root, 'ws_ss');
  const mediaDir = join(root, 'media');
  await mkdir(wsDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  const imgA = join(wsDir, 'a.png');
  const imgB = join(wsDir, 'b.png');
  const bgm = join(wsDir, 'bgm.wav');
  await writeFile(imgA, 'png-a');
  await writeFile(imgB, 'png-b');
  await writeFile(bgm, 'wav-bgm');

  const seamCalls = [];
  const persistedCalls = [];
  let audioProbe = { has_audio: true, codec_type: 'audio', duration: 8 };
  let exportErr = null;
  let lastTmpDest = '';

  const service = createImageSlideshowService({
    store: makeStore(root),
    mediaDir,
    getSeam: () => ({
      execute: async (args) => {
        seamCalls.push(args);
        if (args.capability === 'media_metadata') {
          if (args.input.mediaKind === 'audio') return { result: audioProbe };
          return {
            result: {
              duration: 3.5,
              width: 1280,
              height: 720,
              fps: 30,
              has_audio: seamCalls.some((c) => c.capability === 'slideshow_export' && Boolean(c.input.audioUrl)),
            },
          };
        }
        if (exportErr) throw exportErr;
        lastTmpDest = args.dest;
        await mkdir(dirname(lastTmpDest), { recursive: true });
        await writeFile(lastTmpDest, 'fake-slideshow-mp4');
        return {
          files: [{ path: lastTmpDest, kind: 'video', meta: { width: 1280, height: 720 } }],
          result: { canvas: '1280x720', degraded: args.input.transitionType === 'fade' ? ['xfade-missing'] : [] },
        };
      },
    }),
    persistProjectMedia: async (opts) => {
      persistedCalls.push(opts);
      return {
        destAbs: join(mediaDir, 'persisted.mp4'),
        url: '/omnimux-workflow/api/workspaces/ws_ss/file?rel=artifacts/image-slideshow/persisted.mp4',
        relativePath: 'artifacts/image-slideshow/persisted.mp4',
        relPath: 'artifacts/image-slideshow/persisted.mp4',
        sha256: 'def',
        assetId: 'asset_ss_1',
        sizeBytes: 18,
      };
    },
  });

  try {
    // 1. Without audio
    const noAud = await service('ws_ss', {
      images: [{ nodeId: 'i1', imagePath: imgA }, { nodeId: 'i2', imagePath: imgB }],
      durationPerImage: 2,
      resolution: '720p',
      aspectRatio: '16:9',
      transitionType: 'none',
      audioVolume: 1,
      frameRate: 30,
      estimatedDurationSeconds: 4,
    });
    const call1 = seamCalls.find((c) => c.capability === 'slideshow_export');
    assert.equal('audioUrl' in call1.input, false);
    assert.equal(noAud.hasAudio, false);
    assert.equal(noAud.width, 1280);
    assert.equal(noAud.height, 720);
    assert.equal(existsSync(dirname(lastTmpDest)), false);

    // 2. With audio + xfade degraded propagation
    seamCalls.length = 0;
    const withAud = await service('ws_ss', {
      images: [{ nodeId: 'i1', imagePath: imgA }, { nodeId: 'i2', imagePath: imgB }],
      audio: { nodeId: 'au1', audioPath: bgm },
      durationPerImage: 2,
      resolution: '720p',
      aspectRatio: '16:9',
      transitionType: 'fade',
      audioVolume: 0.6,
      frameRate: 30,
      estimatedDurationSeconds: 3.5,
    });
    const call2 = seamCalls.find((c) => c.capability === 'slideshow_export');
    assert.equal(realpathSync(call2.input.audioUrl), realpathSync(bgm));
    assert.equal(call2.input.audioVolume, 0.6);
    assert.equal(withAud.hasAudio, true);
    assert.deepEqual(withAud.degraded, ['xfade-missing']);
    assert.deepEqual(persistedCalls[1].lineage, {
      kind: 'image_slideshow',
      sourceImageNodeIds: ['i1', 'i2'],
      sourceAudioNodeId: 'au1',
      transitionType: 'fade',
      resolution: '720p',
      aspectRatio: '16:9',
    });
    const tmpEntries = await readdir(join(mediaDir, '.tmp'));
    assert.equal(tmpEntries.length, 0);

    // 3. No audio stream -> 422
    audioProbe = { has_audio: false, codec_type: null, duration: 5 };
    await assert.rejects(
      () =>
        service('ws_ss', {
          images: [{ nodeId: 'i1', imagePath: imgA }, { nodeId: 'i2', imagePath: imgB }],
          audio: { nodeId: 'au1', audioPath: bgm },
          durationPerImage: 2,
          resolution: '720p',
          aspectRatio: 'auto',
          transitionType: 'none',
          audioVolume: 1,
          frameRate: 30,
          estimatedDurationSeconds: 4,
        }),
      (err) => err.code === 'no-audio-stream' && err.status === 422,
    );

    // 4. Upstream error mapping
    audioProbe = { has_audio: true, codec_type: 'audio', duration: 8 };
    exportErr = Object.assign(new Error('ffmpeg missing'), { code: 'ffmpeg-missing' });
    await assert.rejects(
      () => service('ws_ss', { images: [{ nodeId: 'i1', imagePath: imgA }, { nodeId: 'i2', imagePath: imgB }], durationPerImage: 2, resolution: '720p', aspectRatio: 'auto', transitionType: 'none', audioVolume: 1, frameRate: 30, estimatedDurationSeconds: 4 }),
      (err) => err.code === 'ffmpeg-missing' && err.status === 503,
    );

    exportErr = Object.assign(new Error('timeout'), { code: 'video-timeout' });
    await assert.rejects(
      () => service('ws_ss', { images: [{ nodeId: 'i1', imagePath: imgA }, { nodeId: 'i2', imagePath: imgB }], durationPerImage: 2, resolution: '720p', aspectRatio: 'auto', transitionType: 'none', audioVolume: 1, frameRate: 30, estimatedDurationSeconds: 4 }),
      (err) => err.code === 'timeout' && err.status === 504,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
