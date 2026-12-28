import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVideoDubPrepareRequest, parseVideoDubRenderRequest } from './schema.ts';
import { parseDubTranslationResponse } from './translate.ts';
import {
  createVideoDubPrepareService,
  createVideoDubRenderService,
  mapVideoDubbingUpstreamError,
} from './service.ts';
import { createVideoDubbingRoutes } from '../routes/videoDubbingRoutes.ts';

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'video-dub-test-'));
  const mediaDir = join(root, 'media');
  const wsDir = join(root, 'workspaces');
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(join(wsDir, 'ws1'), { recursive: true });
  const srcVideo = join(wsDir, 'ws1', 'src.mp4');
  writeFileSync(srcVideo, 'fake-mp4-bytes');
  const store = {
    workspacesDir: wsDir,
    get: () => ({ id: 'ws1' }),
    resolveProjectRoot: () => null,
  };
  return { root, mediaDir, srcVideo, store };
}

test('schema validates prepare/render requests strictly and deduplicates targetLangs', () => {
  const prep = parseVideoDubPrepareRequest({
    nodeId: 'n1',
    videoPath: '/src.mp4',
    targetLangs: ['en', 'ja', 'en'],
    preserveBgm: false,
  });
  assert.deepEqual(prep.targetLangs, ['en', 'ja']);
  assert.equal(prep.preserveBgm, false);

  assert.throws(() => parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: '/a.mp4', targetLangs: [] }), /数量/);
  assert.throws(() => parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: '/a.mp4', targetLangs: ['en', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'ru', 'ar'] }), /数量/);
  assert.throws(() => parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: '/a.mp4', targetLangs: ['invalid'] }), /语种/);
  assert.throws(() => parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: '/a.mp4', targetLangs: ['en'], preserveBgm: 'yes' }), /布尔/);

  const render = parseVideoDubRenderRequest({
    nodeId: 'n1',
    videoPath: '/src.mp4',
    targetLang: 'en',
    translatedText: 'Hello world',
    voiceMode: 'tts',
    modelId: 'tts-model',
    bgmVolume: 0.4,
    stemToken: '12345678-1234-1234-1234-123456789abc',
  });
  assert.equal(render.bgmVolume, 0.4);
  assert.equal(render.requiresReferenceAudio, false);

  assert.throws(() => parseVideoDubRenderRequest({
    nodeId: 'n1', videoPath: '/src.mp4', targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm', stemToken: '../etc/passwd',
  }), /缓存标识/);
  assert.throws(() => parseVideoDubRenderRequest({
    nodeId: 'n1', videoPath: '/src.mp4', targetLang: 'en', translatedText: 'Hi', voiceMode: 'clone', modelId: 'm', bgmVolume: 1.5,
  }), /越界/);
  assert.throws(() => parseVideoDubRenderRequest({
    nodeId: 'n1', videoPath: '/src.mp4', targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm', voice: 123,
  }), /字符串/);
  assert.throws(() => parseVideoDubRenderRequest({
    nodeId: 'n1', videoPath: '/src.mp4', targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm', sourceLabel: 'a'.repeat(80),
  }), /长度超出上限/);
});

test('parseDubTranslationResponse parses fenced JSON strictly and rejects missing languages', () => {
  const ok = parseDubTranslationResponse('```json\n{"translations":{"en":"Hello","ja":"こんにちは"}}\n```', ['en', 'ja']);
  assert.deepEqual(ok, { en: 'Hello', ja: 'こんにちは' });
  assert.throws(() => parseDubTranslationResponse('not json', ['en']), /解析/);
  assert.throws(() => parseDubTranslationResponse('{"translations":{"en":"Hello"}}', ['en', 'ja']), /缺少目标语种/);
  assert.throws(() => parseDubTranslationResponse('{"translations":{"en":"   "}}', ['en']), /缺少目标语种/);
});

test('mapVideoDubbingUpstreamError strips raw upstream detail messages', () => {
  const mapped = mapVideoDubbingUpstreamError({
    code: 'audio-stems-deps-missing',
    message: '/internal/host/secret-path failed',
  });
  assert.equal(mapped.status, 503);
  assert.equal(mapped.code, 'stems-deps-missing');
  assert.equal(mapped.upstream?.code, 'audio-stems-deps-missing');
  assert.equal('detail' in (mapped.upstream ?? {}), false);
  assert.equal(JSON.stringify(mapped).includes('/internal/host'), false);
});

test('prepare service handles stems, extract, no-audio-stream, and empty transcript', async () => {
  const env = makeTempEnv();
  try {
    let mode = 'stems';
    const seams = {
      videoProcess: {
        execute: async ({ capability, dest }) => {
          if (capability === 'media_metadata') return { result: { duration: 10.5 } };
          if (mode === 'no-audio') return { result: { no_audio_stream: true } };
          if (capability === 'audio_stems') {
            writeFileSync(join(dest, 'vocals.wav'), 'voc');
            writeFileSync(join(dest, 'music.wav'), 'bgm');
            return { result: { vocalsPath: join(dest, 'vocals.wav'), musicPath: join(dest, 'music.wav') } };
          }
          writeFileSync(dest, 'mp3');
          return { result: {} };
        },
      },
      speechToText: {
        execute: async () => mode === 'empty-stt'
          ? { text: '   ' }
          : { text: '你好世界', language: 'zh', segments: [{ start: 0.6, end: 3.2, text: '你好世界' }] },
      },
      textComplete: {
        execute: async () => ({ text: '{"translations":{"en":"Hello world","ja":"こんにちは世界"}}' }),
      },
    };
    const prepare = createVideoDubPrepareService({
      store: env.store,
      mediaDir: env.mediaDir,
      getSeam: (n) => seams[n],
    });

    const res = await prepare('ws1', parseVideoDubPrepareRequest({
      nodeId: 'n1',
      videoPath: env.srcVideo,
      targetLangs: ['en', 'ja'],
      preserveBgm: true,
    }));
    assert.equal(res.preserveBgm, true);
    assert.equal(res.speechStartSeconds, 0.6);
    assert.equal(res.speechEndSeconds, 3.2);
    assert.equal(res.detectedLanguage, 'zh');
    assert.deepEqual(res.translations, { en: 'Hello world', ja: 'こんにちは世界' });
    assert.ok(existsSync(join(env.mediaDir, 'dub-stems', 'ws1', res.stemToken, 'music.wav')));

    mode = 'no-audio';
    await assert.rejects(
      prepare('ws1', parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'], preserveBgm: false })),
      (err) => err?.code === 'no-audio-stream' && err?.status === 422,
    );

    mode = 'empty-stt';
    await assert.rejects(
      prepare('ws1', parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'], preserveBgm: false })),
      (err) => err?.code === 'empty-transcript' && err?.status === 422,
    );
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('render service supports clone retry without stemToken, tts, cleanup on persist failure, and 403 cross-origin', async () => {
  const env = makeTempEnv();
  try {
    let seenSynthReq = null;
    let seenMixReq = null;
    let persistShouldFail = false;
    let writtenOutPath = '';
    const seams = {
      videoProcess: {
        execute: async ({ capability, input, dest }) => {
          if (capability === 'audio_stems') {
            writeFileSync(join(dest, 'vocals.wav'), 'voc');
            writeFileSync(join(dest, 'music.wav'), 'bgm');
            return { result: { vocalsPath: join(dest, 'vocals.wav'), musicPath: join(dest, 'music.wav') } };
          }
          if (capability === 'audio_extract') {
            writeFileSync(dest, 'sample');
            return { result: {} };
          }
          if (capability === 'video_audio_mix') {
            seenMixReq = input;
            writtenOutPath = dest;
            writeFileSync(dest, 'muxed-mp4-bytes');
            return { result: { durationSeconds: 10.5, speechTempo: 1.1 } };
          }
          throw new Error(`unexpected capability: ${capability}`);
        },
      },
      audioGenerate: {
        execute: async (req) => {
          seenSynthReq = req;
          writeFileSync(req.dest, 'dub-audio-bytes');
          return { mode: 'live', url: req.dest };
        },
      },
    };

    const render = createVideoDubRenderService({
      store: env.store,
      mediaDir: env.mediaDir,
      getSeam: (n) => seams[n],
      persistProjectMedia: async ({ sourcePath }) => {
        if (persistShouldFail) throw new Error('/secret/disk/full');
        return {
          destAbs: sourcePath,
          relativePath: 'dubbed/out.mp4',
          relPath: 'dubbed/out.mp4',
          sha256: 'abc',
          assetId: 'asset-1',
          url: '/omnimux-workflow/media/dubbed/out.mp4',
        };
      },
    });

    const cloneRes = await render('ws1', parseVideoDubRenderRequest({
      nodeId: 'n1',
      videoPath: env.srcVideo,
      targetLang: 'en',
      translatedText: 'Hello retry',
      voiceMode: 'clone',
      modelId: 'clone-model',
      requiresReferenceAudio: true,
      routingGroupId: 'grp-1',
      preserveBgm: true,
      bgmVolume: 0.3,
      speechStartSeconds: 0.5,
      fitDuration: true,
    }));
    assert.equal(cloneRes.hasBgm, true);
    assert.equal(seenSynthReq.operation, 'voice_clone');
    assert.deepEqual(seenSynthReq.allowedGroups, ['grp-1']);
    assert.ok(seenSynthReq.audioTrack?.pathOrUrl?.endsWith('voice-sample.mp3'));
    assert.ok(seenMixReq.bgmUrl?.endsWith('music.wav'));

    const ttsRes = await render('ws1', parseVideoDubRenderRequest({
      nodeId: 'n1',
      videoPath: env.srcVideo,
      targetLang: 'ja',
      translatedText: 'こんにちは',
      voiceMode: 'tts',
      modelId: 'tts-model',
      voice: 'alloy',
      requiresReferenceAudio: false,
      preserveBgm: false,
      bgmVolume: 0.35,
    }));
    assert.equal(ttsRes.hasBgm, false);
    assert.equal(seenSynthReq.operation, 'text_to_speech');
    assert.equal(seenSynthReq.voice, 'alloy');
    assert.equal(seenSynthReq.audioTrack, undefined);
    assert.equal(seenMixReq.bgmUrl, undefined);

    persistShouldFail = true;
    await assert.rejects(
      render('ws1', parseVideoDubRenderRequest({
        nodeId: 'n1',
        videoPath: env.srcVideo,
        targetLang: 'en',
        translatedText: 'Hello fail',
        voiceMode: 'tts',
        modelId: 'tts-model',
        preserveBgm: false,
      })),
      (err) => err?.code === 'dub-failed' && !JSON.stringify(err).includes('/secret/disk'),
    );
    assert.equal(existsSync(writtenOutPath), false, 'failed persist must unlink orphaned output mp4');

    const routes = createVideoDubbingRoutes({
      store: env.store,
      mediaDir: env.mediaDir,
      getSeam: (n) => seams[n],
    });
    const blockedPrepare = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws1/dub-video/prepare', {
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces/ws1/dub-video/prepare',
      origin: 'https://evil.example',
      host: '127.0.0.1:8080',
      body: { nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'] },
    });
    assert.equal(blockedPrepare?.status, 403);
    assert.equal(blockedPrepare?.body.error, 'not-local');

    const blockedRender = await routes.tryHandle('POST', '/omnimux-workflow/api/workspaces/ws1/dub-video/render', {
      method: 'POST',
      url: '/omnimux-workflow/api/workspaces/ws1/dub-video/render',
      origin: 'https://evil.example',
      host: '127.0.0.1:8080',
      body: { nodeId: 'n1', videoPath: env.srcVideo, targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm' },
    });
    assert.equal(blockedRender?.status, 403);
    assert.equal(blockedRender?.body.error, 'not-local');
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('prepare and render enforce duration range, deps-missing 503, AbortSignal forwarding, symlink denial, and cleanup', async () => {
  const env = makeTempEnv();
  try {
    let seenSttSignal = null;
    let duration = 0.5;
    let stemsMissing = false;
    let synthMode = 'submitted';
    const seams = {
      videoProcess: {
        execute: async ({ capability, dest }) => {
          if (capability === 'media_metadata') return { result: { duration } };
          if (capability === 'audio_stems' && stemsMissing) {
            const err = new Error('missing onnx');
            err.code = 'audio-stems-deps-missing';
            throw err;
          }
          writeFileSync(dest, 'audio-bytes');
          return { result: {} };
        },
      },
      speechToText: {
        execute: async (req) => {
          seenSttSignal = req.signal;
          return { text: '你好', language: 'zh', segments: [{ start: 0, end: 1, text: '你好' }] };
        },
      },
      textComplete: {
        execute: async () => { throw new Error('translation boom'); },
      },
      audioGenerate: {
        execute: async () => ({ mode: synthMode }),
      },
    };
    const prepare = createVideoDubPrepareService({ store: env.store, mediaDir: env.mediaDir, getSeam: (n) => seams[n] });
    const render = createVideoDubRenderService({ store: env.store, mediaDir: env.mediaDir, getSeam: (n) => seams[n] });

    await assert.rejects(
      prepare('ws1', parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'], preserveBgm: false })),
      (err) => err?.code === 'duration-out-of-range' && err?.status === 422,
    );

    duration = 10;
    stemsMissing = true;
    await assert.rejects(
      prepare('ws1', parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'], preserveBgm: true })),
      (err) => err?.code === 'stems-deps-missing' && err?.status === 503,
    );

    // Prepare failure forwards AbortSignal to speechToText and removes stageDir.
    stemsMissing = false;
    const ac = new AbortController();
    await assert.rejects(
      prepare('ws1', parseVideoDubPrepareRequest({ nodeId: 'n1', videoPath: env.srcVideo, targetLangs: ['en'], preserveBgm: false }), ac.signal),
      (err) => err?.code === 'dub-failed',
    );
    assert.equal(seenSttSignal, ac.signal);
    const stemWsDir = join(env.mediaDir, 'dub-stems', 'ws1');
    const leftover = existsSync(stemWsDir) ? readdirSync(stemWsDir) : [];
    assert.deepEqual(leftover, []);

    // Non-live audioGenerate response fails explicitly.
    await assert.rejects(
      render('ws1', parseVideoDubRenderRequest({
        nodeId: 'n1', videoPath: env.srcVideo, targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm', preserveBgm: false,
      })),
      (err) => err?.code === 'dub-failed' && err?.upstream?.code === 'incomplete-audio',
    );

    // Symlinked output directory is rejected fail-closed.
    const symlinkDir = join(env.root, 'outside');
    mkdirSync(symlinkDir, { recursive: true });
    const linkTarget = join(env.mediaDir, 'dubbed-videos', 'ws-sym');
    mkdirSync(join(env.mediaDir, 'dubbed-videos'), { recursive: true });
    symlinkSync(symlinkDir, linkTarget);
    const symStore = { ...env.store, get: () => ({ id: 'ws-sym' }) };
    const symRender = createVideoDubRenderService({ store: symStore, mediaDir: env.mediaDir, getSeam: (n) => seams[n] });
    await assert.rejects(
      symRender('ws-sym', parseVideoDubRenderRequest({
        nodeId: 'n1', videoPath: env.srcVideo, targetLang: 'en', translatedText: 'Hi', voiceMode: 'tts', modelId: 'm', preserveBgm: false,
      })),
      /symlink|escape|denied|dub-failed/i,
    );
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
