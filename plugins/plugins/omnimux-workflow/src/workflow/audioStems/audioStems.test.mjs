import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAudioStemsRoutes } from '../routes/audioStemsRoutes.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import { parseAudioStemsRequest } from './schema.ts';

let rootDir;
let workspacesDir;
let mediaDir;
let workspaceDir;
let sourceAudio;
let silentAudio;
let outsideAudio;
let escapingLink;

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'omnimux-audio-stems-suite-'));
  workspacesDir = join(rootDir, 'workspaces');
  mediaDir = join(rootDir, 'media');
  workspaceDir = join(workspacesDir, 'ws_ok');
  await mkdir(join(workspaceDir, 'audio'), { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  sourceAudio = join(workspaceDir, 'audio', 'song.mp3');
  silentAudio = join(workspaceDir, 'audio', 'silent.mp3');
  outsideAudio = join(rootDir, 'outside.mp3');
  escapingLink = join(workspaceDir, 'audio', 'escape.mp3');
  await writeFile(sourceAudio, 'fake-mp3-data');
  await writeFile(silentAudio, 'fake-silent-data');
  await writeFile(outsideAudio, 'outside-data');
  await symlink(outsideAudio, escapingLink);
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

test('parseAudioStemsRequest defaults mode to both and rejects control chars', () => {
  const parsed = parseAudioStemsRequest({ nodeId: 'a1', audioPath: '/a.mp3' });
  assert.equal(parsed.mode, 'both');
  assert.throws(() => parseAudioStemsRequest({ nodeId: 'a1\n', audioPath: '/a.mp3' }));
  assert.throws(() => parseAudioStemsRequest({ nodeId: 'a1', audioPath: '/a.mp3', mode: 'invalid' }));
  assert.throws(() => parseAudioStemsRequest({ nodeId: 'a1', audioPath: '/a.mp3', durationSeconds: -1 }));
});

test('audio-stems runs audio_stems once for both mode, supports single stem modes, and cleans staging dirs', async () => {
  let calls = 0;
  const routes = createAudioStemsRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name !== 'videoProcess') return undefined;
      return {
        execute: async (req) => {
          calls += 1;
          req.signal?.throwIfAborted();
          if (req.input.audioUrl.endsWith('silent.mp3')) {
            return { result: { no_audio_stream: true } };
          }
          await writeFile(join(req.dest, 'vocals.wav'), Buffer.from('RIFFvocals-data'));
          await writeFile(join(req.dest, 'music.wav'), Buffer.from('RIFFmusic-data'));
          return { result: { no_audio_stream: false, durationSeconds: 4.5 } };
        },
      };
    },
  });

  const bothRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, mode: 'both' }),
  );
  assert.equal(bothRes.status, 200);
  assert.equal(calls, 1);
  assert.equal(bothRes.body.data.vocals.kind, 'vocals');
  assert.equal(bothRes.body.data.music.kind, 'music');
  assert.equal(bothRes.body.data.vocals.duration, 4.5);

  const vocalsOnly = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, mode: 'vocals' }),
  );
  assert.equal(vocalsOnly.status, 200);
  assert.ok(vocalsOnly.body.data.vocals);
  assert.equal(vocalsOnly.body.data.music, undefined);

  const silent = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a2', audioPath: silentAudio, mode: 'both' }),
  );
  assert.equal(silent.status, 422);
  assert.equal(silent.body.code, 'no-audio-stream');

  const dirEntries = await readdir(join(mediaDir, 'audio-stems', 'ws_ok'));
  assert.deepEqual(dirEntries.filter((name) => name.startsWith('staging_')), []);
});

test('audio-stems maps errors, enforces security guards, and cleans up on abort', async () => {
  const makeErrorRoutes = (err) => createAudioStemsRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: () => ({
      execute: async () => { throw err; },
    }),
  });

  const depsMissing = await makeErrorRoutes(Object.assign(new Error('no py'), { code: 'audio-stems-deps-missing' })).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, mode: 'both' }),
  );
  assert.equal(depsMissing.status, 503);
  assert.equal(depsMissing.body.code, 'stems-deps-missing');

  const ffmpegMissing = await makeErrorRoutes(Object.assign(new Error('no ff'), { code: 'ffmpeg-missing' })).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio, mode: 'both' }),
  );
  assert.equal(ffmpegMissing.status, 503);
  assert.equal(ffmpegMissing.body.code, 'ffmpeg-missing');

  const crossOrigin = await makeErrorRoutes(new Error('x')).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    { host: '127.0.0.1:4000', origin: 'https://evil.example', body: { nodeId: 'a1', audioPath: sourceAudio } },
  );
  assert.equal(crossOrigin.status, 403);

  const invalidWs = await makeErrorRoutes(new Error('x')).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/bad..id!/audio-stems',
    makeLocalReq({ invalid: true }),
  );
  assert.equal(invalidWs.status, 400);
  assert.equal(invalidWs.body.code, 'invalid-id');

  const missingWs = await makeErrorRoutes(new Error('x')).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_missing/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio }),
  );
  assert.equal(missingWs.status, 404);
  assert.equal(missingWs.body.code, 'workspace-not-found');
  assert.equal(missingWs.body.message.includes('ws_missing'), false);

  const escapeRes = await makeErrorRoutes(new Error('x')).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: escapingLink }),
  );
  assert.equal(escapeRes.status, 400);
  assert.equal(escapeRes.body.code, 'path-denied');

  const controller = new AbortController();
  const abortRoutes = createAudioStemsRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: () => ({
      execute: async (req) => {
        controller.abort();
        req.signal?.throwIfAborted();
        return { result: {} };
      },
    }),
  });
  const aborted = await abortRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/audio-stems',
    makeLocalReq({ nodeId: 'a1', audioPath: sourceAudio }, { signal: controller.signal }),
  );
  assert.equal(aborted.body.code, 'canceled');
  const dirEntries = await readdir(join(mediaDir, 'audio-stems', 'ws_ok'));
  assert.deepEqual(dirEntries.filter((name) => name.startsWith('staging_')), []);
});
