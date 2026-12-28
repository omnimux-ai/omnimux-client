/**
 * Real FFmpeg end-to-end test for video node crop (`POST .../crop-video`).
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
import { createVideoCropRoutes } from '../../src/workflow/routes/videoCropRoutes.ts';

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
  'E2E 真实 FFmpeg 画面裁切：320x240 合成视频按 4:3 与 1:1 归一化裁切输出精确偶数尺寸',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-crop-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_crop_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(root, 'src320x240.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x112233:s=320x240:r=10:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-filter_complex', '[0:v]drawbox=x=80:y=60:w=160:h=120:color=0x00ff00@1:t=fill[v]',
      '-map', '[v]', '-map', '1:a',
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
        if (id !== 'ws_crop_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoCropRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    // 1. Center green box crop [0.25, 0.25, 0.5, 0.5] -> 160x120 with audio preserved.
    const center = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop_e2e/crop-video',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
        normalized: true,
        keepAudio: true,
        title: 'center-crop',
      }),
    );
    assert.equal(center.status, 200);
    assert.equal(center.body.ok, true);
    const out1 = center.body.data.videoPath;
    assert.equal(existsSync(out1), true);
    const probe1 = JSON.parse(execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_streams', out1], { encoding: 'utf8' }));
    const vs1 = probe1.streams.find((s) => s.codec_type === 'video');
    assert.equal(vs1.width, 160);
    assert.equal(vs1.height, 120);
    assert.ok(probe1.streams.some((s) => s.codec_type === 'audio'), 'expected audio stream preserved');
    const rawRgb = execFileSync(ffmpegBin, ['-v', 'error', '-ss', '0.2', '-i', out1, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.ok(rawRgb[1] > 180 && rawRgb[0] < 40 && rawRgb[2] < 40, `expected green center pixel, got rgb(${rawRgb[0]},${rawRgb[1]},${rawRgb[2]})`);

    // 2. 1:1 square crop (height 100% -> 240x240) muted.
    const square = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_crop_e2e/crop-video',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        crop: { x: 0.125, y: 0, width: 0.75, height: 1 },
        normalized: true,
        keepAudio: false,
        title: 'square-muted',
      }),
    );
    assert.equal(square.status, 200);
    const out2 = square.body.data.videoPath;
    const probe2 = JSON.parse(execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_streams', out2], { encoding: 'utf8' }));
    const vs2 = probe2.streams.find((s) => s.codec_type === 'video');
    assert.equal(vs2.width, 240);
    assert.equal(vs2.height, 240);
    assert.equal(probe2.streams.some((s) => s.codec_type === 'audio'), false, 'expected no audio when keepAudio=false');
  },
);
