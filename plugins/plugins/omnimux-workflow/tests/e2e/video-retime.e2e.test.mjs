/**
 * Real FFmpeg end-to-end test for video speed adjustment (`POST .../retime-video`).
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
import { createVideoRetimeRoutes } from '../../src/workflow/routes/videoRetimeRoutes.ts';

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

test(
  'E2E 真实 FFmpeg 视频变速：0.5x 慢放时长翻倍、2x 加速时长减半并保持音频',
  ffmpegBin && ffprobeBin ? {} : { skip: 'host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-retime-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_retime_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(wsDir, 'ws_retime_e2e', 'src2s.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      src,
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
    assert.equal(typeof videoProcess?.execute, 'function');

    const store = {
      workspacesDir: wsDir,
      get(id) {
        if (id !== 'ws_retime_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoRetimeRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const slowRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_retime_e2e/retime-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, speed: 0.5, mode: 'smooth', keepAudio: true, title: '慢放 0.5x' }),
    );
    assert.equal(slowRes?.status, 200);
    assert.equal(slowRes.body.ok, true);
    assert.ok(existsSync(slowRes.body.data.videoPath));
    assert.ok(slowRes.body.data.durationSeconds >= 3.6 && slowRes.body.data.durationSeconds <= 4.4);
    const slowProbe = Number(execFileSync(ffprobeBin, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      slowRes.body.data.videoPath,
    ], { encoding: 'utf8' }).trim());
    assert.ok(slowProbe >= 3.6 && slowProbe <= 4.4, `expected ~4s, got ${slowProbe}`);
    const slowAudio = execFileSync(ffprobeBin, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'default=noprint_wrappers=1:nokey=1',
      slowRes.body.data.videoPath,
    ], { encoding: 'utf8' }).trim();
    assert.equal(slowAudio, 'audio');

    const fastRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_retime_e2e/retime-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, speed: 2, mode: 'even', keepAudio: true, title: '加速 2x' }),
    );
    assert.equal(fastRes?.status, 200);
    assert.equal(fastRes.body.ok, true);
    assert.ok(existsSync(fastRes.body.data.videoPath));
    const fastProbe = Number(execFileSync(ffprobeBin, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      fastRes.body.data.videoPath,
    ], { encoding: 'utf8' }).trim());
    assert.ok(fastProbe >= 0.7 && fastProbe <= 1.3, `expected ~1s, got ${fastProbe}`);
    const fastAudio = execFileSync(ffprobeBin, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'default=noprint_wrappers=1:nokey=1',
      fastRes.body.data.videoPath,
    ], { encoding: 'utf8' }).trim();
    assert.equal(fastAudio, 'audio');

    // Verify anti-clamp limits work at the 0.25x and 4x boundaries
    const ultraSlow = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_retime_e2e/retime-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, speed: 0.25, mode: 'even', keepAudio: false, title: '慢放 0.25x' }),
    );
    assert.equal(ultraSlow?.status, 200);
    const ultraSlowDur = Number(execFileSync(ffprobeBin, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      ultraSlow.body.data.videoPath,
    ], { encoding: 'utf8' }).trim());
    assert.ok(ultraSlowDur >= 7.2 && ultraSlowDur <= 8.8, `expected ~8s for 0.25x, got ${ultraSlowDur}`);

    const ultraFast = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_retime_e2e/retime-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, speed: 4, mode: 'even', keepAudio: false, title: '加速 4x' }),
    );
    assert.equal(ultraFast?.status, 200);
    const ultraFastDur = Number(execFileSync(ffprobeBin, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      ultraFast.body.data.videoPath,
    ], { encoding: 'utf8' }).trim());
    assert.ok(ultraFastDur >= 0.35 && ultraFastDur <= 0.75, `expected ~0.5s for 4x, got ${ultraFastDur}`);
  },
);
