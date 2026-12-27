/**
 * Real FFmpeg end-to-end test for video node clip trim (`POST .../trim-video`).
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
import { createVideoTrimRoutes } from '../../src/workflow/routes/videoTrimRoutes.ts';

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
  'E2E 真实 FFmpeg 片段截取：3s 三色合成视频截取 [1.0, 2.5]（保留音轨与静音双模式）',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-trim-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_trim_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(root, 'rgb3s.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0xff0000:s=160x120:r=10:d=1',
      '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=160x120:r=10:d=1',
      '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=160x120:r=10:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-map', '3:a',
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
        if (id !== 'ws_trim_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoTrimRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const withAudio = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim_e2e/trim-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, startSeconds: 1.0, endSeconds: 2.5, keepAudio: true, precise: true, title: 'green-audio' }),
    );
    assert.equal(withAudio.status, 200);
    assert.equal(withAudio.body.ok, true);
    const out1 = withAudio.body.data.videoPath;
    assert.equal(existsSync(out1), true);
    const probe1 = JSON.parse(execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', out1], { encoding: 'utf8' }));
    const dur1 = Number(probe1.format.duration);
    assert.ok(Math.abs(dur1 - 1.5) <= 0.25, `expected ~1.5s, got ${dur1}`);
    assert.ok(probe1.streams.some((s) => s.codec_type === 'audio'), 'expected audio stream when keepAudio=true');

    const rawRgb = execFileSync(ffmpegBin, ['-v', 'error', '-ss', '0.2', '-i', out1, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.ok(rawRgb[1] > 100 && rawRgb[0] < 40 && rawRgb[2] < 40, `expected green frame, got rgb(${rawRgb[0]},${rawRgb[1]},${rawRgb[2]})`);

    const muted = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_trim_e2e/trim-video',
      makeLocalReq({ nodeId: 'v1', videoPath: src, startSeconds: 1.0, endSeconds: 2.5, keepAudio: false, precise: true, title: 'green-muted' }),
    );
    assert.equal(muted.status, 200);
    const out2 = muted.body.data.videoPath;
    const probe2 = JSON.parse(execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', out2], { encoding: 'utf8' }));
    assert.equal(probe2.streams.some((s) => s.codec_type === 'audio'), false, 'expected no audio stream when keepAudio=false');
    const dur2 = Number(probe2.format.duration);
    assert.ok(Math.abs(dur2 - 1.5) <= 0.25, `expected ~1.5s muted, got ${dur2}`);
  },
);
