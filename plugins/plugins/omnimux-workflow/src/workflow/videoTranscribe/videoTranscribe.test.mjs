import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { DEFAULT_SPEECH_TO_TEXT_MODEL } from '../../shared/speechToText.ts';
import { createVideoTranscribeRoutes } from '../routes/videoTranscribeRoutes.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import { parseVideoTranscribeRequest } from './schema.ts';

const execFileAsync = promisify(execFile);

async function runFfmpeg(args) {
  await execFileAsync('ffmpeg', args, { timeout: 60_000 });
}

async function hasAudioStream(videoPath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', videoPath,
  ], { timeout: 15_000 });
  return stdout.trim().length > 0;
}

async function extractAudioWithRealFfmpeg(req) {
  req.signal?.throwIfAborted();
  const hasAudio = await hasAudioStream(req.input.videoUrl);
  if (!hasAudio) return { mode: 'live', result: { no_audio_stream: true } };
  await runFfmpeg(['-v', 'error', '-i', req.input.videoUrl, '-vn', '-c:a', 'libmp3lame', '-y', req.dest]);
  // Matches omnimux-video audio_extract contract: non-silent result omits duration.
  return { mode: 'live', result: { no_audio_stream: false } };
}

let rootDir;
let workspacesDir;
let mediaDir;
let workspaceDir;
let audioVideoPath;
let silentVideoPath;
let outsideVideoPath;
let escapingSymlinkPath;

function makeStore(snapshot = { nodes: [], edges: [] }) {
  return {
    workspacesDir,
    get: (id) => {
      if (!id.startsWith('ws_')) {
        throw new WorkflowStoreError('invalid-id', `invalid workspace id ${id}`);
      }
      if (id !== 'ws_ok') {
        throw new WorkflowStoreError('workspace-not-found', `workspace ${id} not found`);
      }
      return { id, ...snapshot };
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

async function listTempTranscribeDirs() {
  const entries = await readdir(tmpdir());
  return entries.filter((name) => name.startsWith('omnimux-video-transcribe-'));
}

before(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'omnimux-vtx-suite-'));
  workspacesDir = join(rootDir, 'workspaces');
  mediaDir = join(rootDir, 'media');
  workspaceDir = join(workspacesDir, 'ws_ok');
  await mkdir(join(workspaceDir, 'videos'), { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  audioVideoPath = join(workspaceDir, 'videos', 'with_audio.mp4');
  silentVideoPath = join(workspaceDir, 'videos', 'silent.mp4');
  outsideVideoPath = join(rootDir, 'outside.mp4');
  escapingSymlinkPath = join(workspaceDir, 'videos', 'escape.mp4');

  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-y', audioVideoPath,
  ]);
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1.0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', silentVideoPath,
  ]);
  await writeFile(outsideVideoPath, 'not-a-workspace-file');
  await symlink(outsideVideoPath, escapingSymlinkPath);
});

after(async () => {
  if (rootDir) await rm(rootDir, { recursive: true, force: true });
});

test('parseVideoTranscribeRequest validates defaults and rejects malformed inputs', () => {
  const def = parseVideoTranscribeRequest({ nodeId: 'n1', videoPath: '/ws/a.mp4' });
  assert.equal(def.format, 'srt');
  assert.equal(def.model, DEFAULT_SPEECH_TO_TEXT_MODEL);

  const full = parseVideoTranscribeRequest({
    nodeId: 'n1',
    videoPath: '/ws/a.mp4',
    format: 'text',
    language: 'zh-CN',
    title: '  demo title  ',
  });
  assert.equal(full.format, 'text');
  assert.equal(full.language, 'zh-CN');
  assert.equal(full.title, 'demo title');

  assert.throws(() => parseVideoTranscribeRequest(null));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: '', videoPath: '/a.mp4' }));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: 'n1', videoPath: '/a.mp4', format: 'docx' }));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: 'n1', videoPath: '/a.mp4', language: 'bad lang!' }));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: 'n1\n', videoPath: '/a.mp4' }));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: 'n1', videoPath: '/a.mp4\n' }));
  assert.throws(() => parseVideoTranscribeRequest({ nodeId: 'n1', videoPath: '/a.mp4', format: 'srt\t' }));
});

test('real ffmpeg audio_extract + fake speechToText E2E for srt, text, silent mp4, and temp cleanup', async () => {
  const beforeTemp = new Set(await listTempTranscribeDirs());
  const sttCalls = [];
  const routes = createVideoTranscribeRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name === 'videoProcess') {
        return {
          execute: (req) => extractAudioWithRealFfmpeg(req),
        };
      }
      if (name === 'speechToText') {
        return {
          execute: async (input) => {
            const info = await stat(input.audio);
            sttCalls.push({
              model: input.model,
              format: input.response_format,
              audioBytes: info.size,
              audioExistsDuringCall: existsSync(input.audio),
            });
            return {
              mode: 'live',
              model: input.model,
              text: input.response_format === 'srt'
                ? '1\n00:00:00,000 --> 00:00:01,200\nHello world'
                : 'Hello world',
              language: 'en',
              duration: 1.2,
            };
          },
        };
      }
      return undefined;
    },
  });

  // 1. SRT E2E
  const srtRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath, format: 'srt' }),
  );
  assert.equal(srtRes.status, 200);
  assert.equal(srtRes.body.ok, true);
  assert.equal(srtRes.body.data.format, 'srt');
  assert.equal(srtRes.body.data.model, DEFAULT_SPEECH_TO_TEXT_MODEL);
  assert.match(srtRes.body.data.text, /00:00:00,000 --> 00:00:01,200/);
  assert.equal(sttCalls[0].audioExistsDuringCall, true);
  assert.ok(sttCalls[0].audioBytes > 100);

  // 2. Plain text E2E
  const txtRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath, format: 'text' }),
  );
  assert.equal(txtRes.status, 200);
  assert.equal(txtRes.body.data.format, 'text');
  assert.equal(txtRes.body.data.text, 'Hello world');

  // 3. Silent MP4 -> 422 no-audio-stream (STT not called)
  const silentRes = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v2', videoPath: silentVideoPath, format: 'srt' }),
  );
  assert.equal(silentRes.status, 422);
  assert.equal(silentRes.body.code, 'no-audio-stream');
  assert.equal(sttCalls.length, 2);

  // Temp directories created by this test must be fully cleaned up.
  const afterTemp = await listTempTranscribeDirs();
  const leaked = afterTemp.filter((name) => !beforeTemp.has(name));
  assert.deepEqual(leaked, []);
});

test('security boundaries, fail-fast seam check, and abort cleanup', async () => {
  let videoExtractCalls = 0;
  const routesNoStt = createVideoTranscribeRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name === 'videoProcess') {
        return {
          execute: async () => {
            videoExtractCalls += 1;
            return { result: {} };
          },
        };
      }
      return undefined;
    },
  });

  // Missing speechToText fails fast BEFORE calling videoProcess
  const noStt = await routesNoStt.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(noStt.status, 503);
  assert.equal(noStt.body.code, 'needs-provider');
  assert.equal(videoExtractCalls, 0);

  const routes = createVideoTranscribeRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name === 'videoProcess') {
        return {
          execute: (req) => extractAudioWithRealFfmpeg(req),
        };
      }
      if (name === 'speechToText') {
        return {
          execute: async () => ({ mode: 'live', model: DEFAULT_SPEECH_TO_TEXT_MODEL, text: 'ok' }),
        };
      }
      return undefined;
    },
  });

  // Cross-origin rejected
  const crossOrigin = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    {
      host: '127.0.0.1:4000',
      origin: 'https://evil.example',
      body: { nodeId: 'v1', videoPath: audioVideoPath },
    },
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.body.code, 'not-local');

  // Invalid workspace id
  const badWs = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/bad%20id!/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(badWs.status, 400);
  assert.equal(badWs.body.code, 'invalid-id');

  // Malicious paths / protocols
  const blockedPaths = [
    'http://127.0.0.1:8080/a.mp4',
    'https://user:pass@example.com/a.mp4',
    'file:///etc/passwd',
    '/omnimux-workflow/media/a.mp4?path=/etc/passwd',
    outsideVideoPath,
    escapingSymlinkPath,
  ];
  for (const videoPath of blockedPaths) {
    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
      makeLocalReq({ nodeId: 'v1', videoPath }),
    );
    assert.equal(res.status, 400, `expected 400 for ${videoPath}, got ${res.status}`);
    assert.equal(res.body.code, 'path-denied', `expected path-denied for ${videoPath}`);
  }

  // AbortSignal cancellation cleans up temp dir
  const beforeTemp = new Set(await listTempTranscribeDirs());
  const controller = new AbortController();
  const abortRoutes = createVideoTranscribeRoutes({
    store: makeStore(),
    mediaDir,
    getSeam: (name) => {
      if (name === 'videoProcess') {
        return {
          execute: (req) => extractAudioWithRealFfmpeg(req),
        };
      }
      if (name === 'speechToText') {
        return {
          execute: async (input) => {
            controller.abort();
            input.signal?.throwIfAborted();
            return { mode: 'live', model: DEFAULT_SPEECH_TO_TEXT_MODEL, text: 'never' };
          },
        };
      }
      return undefined;
    },
  });
  const abortedRes = await abortRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }, { signal: controller.signal }),
  );
  assert.equal(abortedRes.body.code, 'canceled');
  const afterTemp = await listTempTranscribeDirs();
  assert.deepEqual(afterTemp.filter((name) => !beforeTemp.has(name)), []);

  // Real WorkflowStoreError mapping (missing workspace -> 404, non-ws_ id -> 400, no raw message leak)
  const missingWs = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_missing/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(missingWs.status, 404);
  assert.equal(missingWs.body.code, 'workspace-not-found');
  assert.equal(missingWs.body.message.includes('ws_missing'), false);

  const nonWsPrefix = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/not_ws_prefix/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(nonWsPrefix.status, 400);
  assert.equal(nonWsPrefix.body.code, 'invalid-id');
  assert.equal(nonWsPrefix.body.message.includes('not_ws_prefix'), false);

  // Directory `?rel=` (`not-a-file`) -> 400 path-denied
  const dirRelRoutes = createVideoTranscribeRoutes({
    store: makeStore(),
    mediaDir,
    resolveProjectFile: () => {
      throw new WorkflowStoreError('not-a-file', 'path is a directory');
    },
    getSeam: (name) =>
      name === 'videoProcess'
        ? { execute: (req) => extractAudioWithRealFfmpeg(req) }
        : { execute: async () => ({ mode: 'live', model: DEFAULT_SPEECH_TO_TEXT_MODEL, text: 'ok' }) },
  });
  const dirRel = await dirRelRoutes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: '/omnimux-workflow/api/file?rel=videos' }),
  );
  assert.equal(dirRel.status, 400);
  assert.equal(dirRel.body.code, 'path-denied');

  // Empty transcript -> 422 empty-transcript, ffmpeg-missing -> 503, quota-exceeded -> 429
  const makeErrorRoute = (videoErr, sttRes, sttErr) =>
    createVideoTranscribeRoutes({
      store: makeStore(),
      mediaDir,
      getSeam: (name) => {
        if (name === 'videoProcess') {
          return {
            execute: async (req) => {
              if (videoErr) throw videoErr;
              return extractAudioWithRealFfmpeg(req);
            },
          };
        }
        return {
          execute: async () => {
            if (sttErr) throw sttErr;
            return sttRes;
          },
        };
      },
    });
  const emptyRes = await makeErrorRoute(null, { mode: 'live', model: DEFAULT_SPEECH_TO_TEXT_MODEL, text: '   ' }).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(emptyRes.status, 422);
  assert.equal(emptyRes.body.code, 'empty-transcript');

  const ffmpegRes = await makeErrorRoute(Object.assign(new Error('missing'), { code: 'ffmpeg-missing' })).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(ffmpegRes.status, 503);
  assert.equal(ffmpegRes.body.code, 'ffmpeg-missing');

  const quotaRes = await makeErrorRoute(null, null, Object.assign(new Error('quota'), { code: 'quota-exceeded' })).tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/ws_ok/transcribe-video',
    makeLocalReq({ nodeId: 'v1', videoPath: audioVideoPath }),
  );
  assert.equal(quotaRes.status, 429);
  assert.equal(quotaRes.body.code, 'quota-exceeded');

  // Malformed workspaceId takes precedence over invalid body
  const badWsWithBadBody = await routes.tryHandle(
    'POST',
    '/omnimux-workflow/api/workspaces/%E0%A4%A/transcribe-video',
    makeLocalReq({}),
  );
  assert.equal(badWsWithBadBody.status, 400);
  assert.equal(badWsWithBadBody.body.code, 'invalid-id');
});
