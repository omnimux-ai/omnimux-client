/**
 * Real FFmpeg end-to-end test for local multi-video merge (`POST .../merge-videos`).
 *
 * Mounts the real `omnimux-video` plugin via its public host seam (`videoProcess`)
 * so `verify-plugin-boundaries` stays clean and runtime contract matches production.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createVideoMergeRoutes } from '../../src/workflow/routes/videoMergeRoutes.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '../..');

function findBin(name) {
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

const ffmpegBin = findBin('ffmpeg');
const ffprobeBin = findBin('ffprobe');

function makeLocalReq(body) {
  return {
    body,
    origin: 'http://127.0.0.1:3000',
    referer: 'http://127.0.0.1:3000/',
    host: '127.0.0.1:3000',
  };
}

function probeJson(filePath) {
  const out = execFileSync(ffprobeBin, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height:format=duration',
    '-of', 'json',
    filePath,
  ], { encoding: 'utf8' });
  return JSON.parse(out);
}

test(
  'E2E 真实 FFmpeg 多选视频拼接：同构直拼、异构静音自动兼容转码、直拼报错 422、关闭音频',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-merge-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    const wsRoot = join(wsDir, 'ws_merge_e2e');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(wsRoot, { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const clipA = join(wsRoot, 'clipA.mp4');
    const clipASame = join(wsRoot, 'clipASame.mp4');
    const clipBHeteroSilent = join(wsRoot, 'clipBHeteroSilent.mp4');

    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest',
      clipA,
    ]);
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=blue:size=320x240:rate=24:duration=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest',
      clipASame,
    ]);
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=1.5',
      '-an',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      clipBHeteroSilent,
    ]);

    const videoPluginPkg = join(pluginRoot, '..', 'omnimux-video', 'src', 'index.js');
    const videoPlugin = await import(pathToFileURL(videoPluginPkg).href);
    const provided = new Map();
    const disposers = [];
    videoPlugin.apply(
      {
        provide(name, service) { provided.set(name, service); },
        get(name) { return provided.get(name); },
        effect(factory) { disposers.push(factory()); },
        tools: { register() { return () => {}; } },
      },
      { video: { ffmpegPath: ffmpegBin, maxConcurrent: 2 } },
    );
    t.after(() => { for (const d of disposers) d?.(); });
    const videoProcess = provided.get('videoProcess');

    const store = {
      workspacesDir: wsDir,
      get(id) {
        if (id !== 'ws_merge_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoMergeRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    // 1. Compatible clips in auto mode -> lossless stream copy
    const copyRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge_e2e/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'v1', videoPath: clipA }, { nodeId: 'v2', videoPath: clipASame }],
        mode: 'auto',
        keepAudio: true,
        title: '同构直拼',
      }),
    );
    assert.equal(copyRes?.status, 200);
    assert.equal(copyRes.body.data.appliedMode, 'copy');
    assert.equal(copyRes.body.data.normalized, false);
    assert.ok(existsSync(copyRes.body.data.videoPath));
    const copyInfo = probeJson(copyRes.body.data.videoPath);
    const copyDur = Number(copyInfo.format.duration);
    assert.ok(copyDur >= 2.7 && copyDur <= 3.4, `expected ~3s copy output, got ${copyDur}`);
    assert.ok(copyInfo.streams.some((s) => s.codec_type === 'audio'));

    // 2. Heterogeneous clips (320x240 w/ audio + 640x360 silent) in auto mode -> unified reencode + silence
    const normRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge_e2e/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'v1', videoPath: clipA }, { nodeId: 'v3', videoPath: clipBHeteroSilent }],
        mode: 'auto',
        keepAudio: true,
        title: '异构兼容',
      }),
    );
    assert.equal(normRes?.status, 200);
    assert.equal(normRes.body.data.appliedMode, 'reencode');
    assert.equal(normRes.body.data.normalized, true);
    const normInfo = probeJson(normRes.body.data.videoPath);
    const normDur = Number(normInfo.format.duration);
    const normVideo = normInfo.streams.find((s) => s.codec_type === 'video');
    assert.ok(normDur >= 2.7 && normDur <= 3.4, `expected ~3s normalized output, got ${normDur}`);
    assert.equal(normVideo.width, 320);
    assert.equal(normVideo.height, 240);
    assert.ok(normInfo.streams.some((s) => s.codec_type === 'audio'));

    // 3. Same heterogeneous clips in strict copy mode -> 422 incompatible-streams
    const strictFail = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge_e2e/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'v1', videoPath: clipA }, { nodeId: 'v3', videoPath: clipBHeteroSilent }],
        mode: 'copy',
        keepAudio: true,
      }),
    );
    assert.equal(strictFail?.status, 422);
    assert.equal(strictFail?.body?.error, 'incompatible-streams');

    // 4. keepAudio: false drops audio stream
    const muteRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_merge_e2e/merge-videos',
      makeLocalReq({
        clips: [{ nodeId: 'v1', videoPath: clipA }, { nodeId: 'v2', videoPath: clipASame }],
        mode: 'auto',
        keepAudio: false,
      }),
    );
    assert.equal(muteRes?.status, 200);
    const muteInfo = probeJson(muteRes.body.data.videoPath);
    assert.equal(muteInfo.streams.some((s) => s.codec_type === 'audio'), false);
  },
);
