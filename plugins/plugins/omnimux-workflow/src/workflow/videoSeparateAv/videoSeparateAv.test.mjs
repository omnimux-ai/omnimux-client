import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoSeparateAvRequest } from './schema.ts';
import { createVideoSeparateAvRoutes } from '../routes/videoSeparateAvRoutes.ts';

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
      if (id !== 'ws_sep') {
        const err = new Error('missing');
        err.code = 'workspace-not-found';
        throw err;
      }
      return { id };
    },
    resolveProjectRoot: () => null,
  };
}

test('parseVideoSeparateAvRequest validates mode, only, outputFormat, durationSeconds, and title', () => {
  const av = parseVideoSeparateAvRequest({ nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'av', title: '  sep\nav  ' });
  assert.equal(av.mode, 'av');
  assert.equal(av.outputFormat, 'mp3');
  assert.equal(av.title, 'sep av');

  const retryVideo = parseVideoSeparateAvRequest({ nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'av', only: 'video', outputFormat: 'm4a' });
  assert.equal(retryVideo.only, 'video');
  assert.equal(retryVideo.outputFormat, 'm4a');

  const vocals = parseVideoSeparateAvRequest({ nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'vocals' });
  assert.equal(vocals.mode, 'vocals');

  for (const bad of [
    null,
    { nodeId: '', videoPath: '/tmp/v.mp4', mode: 'av' },
    { nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'bogus' },
    { nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'vocals', only: 'audio' },
    { nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'av', only: 'both' },
    { nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'av', outputFormat: 'ogg' },
    { nodeId: 'n1', videoPath: '/tmp/v.mp4', mode: 'av', durationSeconds: 0 },
  ]) {
    assert.throws(() => parseVideoSeparateAvRequest(bad));
  }
});

test('separate-av rejects cross-origin, invalid workspace, missing video, symlink dir, and missing seam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-sep-guard-'));
  const outside = mkdtempSync(join(tmpdir(), 'wf-sep-outside-'));
  try {
    const mediaDir = join(root, 'media');
    mkdirSync(mediaDir, { recursive: true });
    const src = join(root, 'src.mp4');
    writeFileSync(src, 'stub');

    const noSeamRoutes = createVideoSeparateAvRoutes({ store: makeFakeStore(root), mediaDir });
    const cross = await noSeamRoutes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws_sep/separate-av', {
      body: { nodeId: 'n1', videoPath: src, mode: 'av' },
      origin: 'https://evil.example',
      host: '127.0.0.1:3000',
    });
    assert.equal(cross.status, 403);

    const badWs = await noSeamRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/bad.ws/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'av' }),
    );
    assert.equal(badWs.status, 400);

    const missing = await noSeamRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: join(root, 'nope.mp4'), mode: 'av' }),
    );
    assert.equal(missing.status, 404);

    const noSeam = await noSeamRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'av' }),
    );
    assert.equal(noSeam.status, 503);

    symlinkSync(outside, join(mediaDir, 'video-separate'));
    const symRoutes = createVideoSeparateAvRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({ execute: async () => ({ result: {} }) }),
    });
    const symRes = await symRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'av' }),
    );
    assert.equal(symRes.status, 500);
    assert.equal(symRes.body.upstream?.code, 'unsafe-dest');
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('separate-av av mode fails fast on silent video, cleans up on error/persist failure, and stems mode cleans staging dir', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-sep-flow-'));
  try {
    const mediaDir = join(root, 'media');
    mkdirSync(mediaDir, { recursive: true });
    const src = join(root, 'src.mp4');
    writeFileSync(src, 'stub');

    // Silent clip returns 422 before calling video_trim.
    const calls = [];
    const silentRoutes = createVideoSeparateAvRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async (args) => {
          calls.push(args.capability);
          return { files: [], result: { no_audio_stream: true, duration: 0 } };
        },
      }),
    });
    const silentRes = await silentRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'av' }),
    );
    assert.equal(silentRes.status, 422);
    assert.equal(silentRes.body.error, 'no-audio-stream');
    assert.deepEqual(calls, ['audio_extract']);

    // Stems missing deps maps to 503 stems-deps-missing and removes staging dir.
    let stemDir = '';
    const depsMissingRoutes = createVideoSeparateAvRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async ({ capability, dest }) => {
          assert.equal(capability, 'audio_stems');
          stemDir = dest;
          throw Object.assign(new Error('no onnx'), { code: 'audio-stems-deps-missing' });
        },
      }),
    });
    const depsRes = await depsMissingRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'vocals' }),
    );
    assert.equal(depsRes.status, 503);
    assert.equal(depsRes.body.error, 'stems-deps-missing');
    assert.equal(existsSync(stemDir), false);

    // Vocals mode returns only vocals.wav with virtual previewUrl and removes unused stems dir.
    let createdStemDir = '';
    const vocalsRoutes = createVideoSeparateAvRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async ({ dest }) => {
          createdStemDir = dest;
          writeFileSync(join(dest, 'original.wav'), 'orig');
          writeFileSync(join(dest, 'vocals.wav'), 'vocals-data');
          writeFileSync(join(dest, 'music.wav'), 'music-data');
          return { result: { durationSeconds: 2.2 } };
        },
      }),
    });
    const vocalsRes = await vocalsRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'vocals' }),
    );
    assert.equal(vocalsRes.status, 200);
    assert.equal(existsSync(createdStemDir), false);
    assert.equal(vocalsRes.body.data.video, undefined);
    assert.equal(vocalsRes.body.data.audio.previewUrl, vocalsRes.body.data.audio.mediaUrl);
    assert.match(vocalsRes.body.data.audio.mediaUrl, /^\/omnimux-workflow\/media\/video-separate\/ws_sep\/sep_vocals_/);
    assert.equal(vocalsRes.body.data.audio.duration, 2.2);

    // av persist failure unlinks both staging video and audio and uses safe generated filenames.
    const staged = [];
    const seenFilenames = [];
    const persistFailRoutes = createVideoSeparateAvRoutes({
      store: makeFakeStore(root),
      mediaDir,
      getSeam: () => ({
        execute: async ({ capability, dest }) => {
          staged.push(dest);
          writeFileSync(dest, capability === 'audio_extract' ? 'audio-bytes' : 'video-bytes');
          return { result: { duration: 1.5 } };
        },
      }),
      persistProjectMedia: async (opts) => {
        seenFilenames.push(opts.filename);
        throw new Error('persist error');
      },
    });
    const pfRes = await persistFailRoutes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep/separate-av',
      makeLocalReq({ nodeId: 'n1', videoPath: src, mode: 'av', title: 'evil.html' }),
    );
    assert.equal(pfRes.status, 500);
    assert.equal(seenFilenames.every((f) => /^sep_(audio|video)_\d+_[0-9a-f]{8}\.(mp3|mp4)$/.test(f)), true);
    for (const p of staged) assert.equal(existsSync(p), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
