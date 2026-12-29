import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAudioTranslateRoutes } from '../routes/audioTranslateRoutes.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import { parseAudioTranslateRequest } from './schema.ts';

let rootDir;
let workspacesDir;
let mediaDir;
let sourceAudio;

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'omnimux-audio-trans-suite-'));
  workspacesDir = join(rootDir, 'workspaces');
  mediaDir = join(rootDir, 'media');
  await mkdir(join(workspacesDir, 'ws_ok', 'audio'), { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  sourceAudio = join(workspacesDir, 'ws_ok', 'audio', 'clip.mp3');
  await writeFile(sourceAudio, 'fake-mp3-data');
});

after(async () => {
  if (rootDir) await rm(rootDir, { recursive: true, force: true });
});

function makeStore() {
  return {
    workspacesDir,
    get: (id) => {
      if (!id.startsWith('ws_')) throw new WorkflowStoreError('invalid-id', `bad id ${id}`);
      if (id !== 'ws_ok') throw new WorkflowStoreError('workspace-not-found', `missing ${id}`);
      return { id, nodes: [], edges: [] };
    },
    resolveProjectRoot: () => null,
  };
}

function makeLocalReq(body, extra = {}) {
  return {
    host: '127.0.0.1:4000',
    origin: 'http://127.0.0.1:4000',
    body,
    ...extra,
  };
}

test('parseAudioTranslateRequest validates target language, format, and control chars', () => {
  const def = parseAudioTranslateRequest({ nodeId: 'a1', audioPath: '/a.mp3', targetLanguage: 'en' });
  assert.equal(def.format, 'text');
  assert.throws(() => parseAudioTranslateRequest({ nodeId: 'a1', audioPath: '/a.mp3', targetLanguage: 'xx' }));
  assert.throws(() => parseAudioTranslateRequest({ nodeId: 'a1\n', audioPath: '/a.mp3', targetLanguage: 'en' }));
  assert.throws(() => parseAudioTranslateRequest({ nodeId: 'a1', audioPath: '/a.mp3', targetLanguage: 'en', format: 'docx' }));
});

test('audio-translate supports text + detectedLanguage and srt timestamp preservation', async () => {
  const sttCalls = [];
  const llmCalls = [];
  const routes = createAudioTranslateRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name === 'speechToText') {
        return {
          execute: async (input) => {
            sttCalls.push(input);
            return input.response_format === 'srt'
              ? { mode: 'live', model: 'whisper-1', text: '1\n00:00:00,000 --> 00:00:02,000\n你好世界' }
              : { mode: 'live', model: 'whisper-1', text: '你好世界', language: 'zh', duration: 2.0 };
          },
        };
      }
      if (name === 'textComplete') {
        return {
          execute: async (input) => {
            llmCalls.push(input);
            return {
              text: input.prompt.includes('Output format: srt')
                ? '{"translation":"1\\n00:00:00,000 --> 00:00:02,000\\nHello world"}'
                : '{"translation":"Hello world"}',
            };
          },
        };
      }
      return undefined;
    },
  });

  const textRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en', format: 'text' }),
  );
  assert.equal(textRes.status, 200);
  assert.equal(textRes.body.data.text, 'Hello world');
  assert.equal(textRes.body.data.detectedLanguage, 'zh');
  assert.equal(textRes.body.data.duration, 2);
  assert.equal(sttCalls[0].response_format, 'verbose_json');

  const srtRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en', format: 'srt' }),
  );
  assert.equal(srtRes.status, 200);
  assert.match(srtRes.body.data.text, /00:00:00,000 --> 00:00:02,000/);
  assert.match(srtRes.body.data.text, /Hello world/);
  assert.equal(llmCalls.length, 2);
});

test('audio-translate fails fast before STT when textComplete is missing, rejects bad JSON and empty STT, and enforces security', async () => {
  let sttCalled = false;
  const noLlmRoutes = createAudioTranslateRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) =>
      name === 'speechToText'
        ? {
            execute: async () => {
              sttCalled = true;
              return { mode: 'live', model: 'whisper-1', text: 'hi' };
            },
          }
        : undefined,
  });
  const noLlm = await noLlmRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en' }),
  );
  assert.equal(noLlm.status, 503);
  assert.equal(noLlm.body.code, 'needs-provider');
  assert.equal(sttCalled, false);

  const badLlmRoutes = createAudioTranslateRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) =>
      name === 'speechToText'
        ? { execute: async () => ({ mode: 'live', model: 'whisper-1', text: '原始文本' }) }
        : { execute: async () => ({ text: 'not json at all' }) },
  });
  const badLlm = await badLlmRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en' }),
  );
  assert.equal(badLlm.status, 502);
  assert.equal(badLlm.body.code, 'translation-failed');

  const emptySttRoutes = createAudioTranslateRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) =>
      name === 'speechToText'
        ? { execute: async () => ({ mode: 'live', model: 'whisper-1', text: '   ' }) }
        : { execute: async () => ({ text: '{"translation":"unused"}' }) },
  });
  const emptyStt = await emptySttRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en' }),
  );
  assert.equal(emptyStt.status, 422);
  assert.equal(emptyStt.body.code, 'empty-transcript');

  const crossOrigin = await badLlmRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/translate-audio',
    { host: '127.0.0.1:4000', origin: 'https://evil.example', body: { nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en' } },
  );
  assert.equal(crossOrigin.status, 403);

  const invalidWs = await badLlmRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/bad..id!/translate-audio',
    makeLocalReq({ invalid: true }),
  );
  assert.equal(invalidWs.status, 400);
  assert.equal(invalidWs.body.code, 'invalid-id');

  const missingWs = await badLlmRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_missing/translate-audio',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, targetLanguage: 'en' }),
  );
  assert.equal(missingWs.status, 404);
  assert.equal(missingWs.body.message.includes('ws_missing'), false);
});
