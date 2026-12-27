/**
 * Real FFmpeg end-to-end test for video node `分离音视频` (`POST .../separate-av`).
 *
 * Mounts the real `omnimux-video` plugin via its public `videoProcess` seam.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createVideoSeparateAvRoutes } from '../../src/workflow/routes/videoSeparateAvRoutes.ts';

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

function probeStreams(path) {
  return JSON.parse(
    execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_streams', path], { encoding: 'utf8' }),
  ).streams ?? [];
}

test(
  'E2E 真实 FFmpeg 音视频分离：剥离音轨生成无声视频与独立音频，静音视频返回 422',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-sep-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_sep_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const avSrc = join(root, 'with_audio.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=320x240:r=10:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      avSrc,
    ]);

    const silentSrc = join(root, 'silent.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x334155:s=320x240:r=10:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
      silentSrc,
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
        if (id !== 'ws_sep_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoSeparateAvRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const okRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep_e2e/separate-av',
      makeLocalReq({ nodeId: 'v1', videoPath: avSrc, mode: 'av', outputFormat: 'mp3' }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.ok, true);
    const outVideo = okRes.body.data.video.path;
    const outAudio = okRes.body.data.audio.path;
    assert.equal(existsSync(outVideo), true);
    assert.equal(existsSync(outAudio), true);
    assert.ok(statSync(outAudio).size > 0);

    const vStreams = probeStreams(outVideo);
    assert.equal(vStreams.some((s) => s.codec_type === 'video'), true, 'expected video stream');
    assert.equal(vStreams.some((s) => s.codec_type === 'audio'), false, 'expected no audio stream on muted video');

    const aStreams = probeStreams(outAudio);
    assert.equal(aStreams.some((s) => s.codec_type === 'audio'), true, 'expected audio stream on extracted file');

    const silentRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_sep_e2e/separate-av',
      makeLocalReq({ nodeId: 'v2', videoPath: silentSrc, mode: 'av' }),
    );
    assert.equal(silentRes.status, 422);
    assert.equal(silentRes.body.error, 'no-audio-stream');
  },
);
