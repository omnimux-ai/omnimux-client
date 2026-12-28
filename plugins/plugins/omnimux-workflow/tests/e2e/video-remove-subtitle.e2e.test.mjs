/**
 * Real FFmpeg end-to-end test for video node subtitle removal (`POST .../remove-subtitle`).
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
import { createVideoCleanRegionRoutes } from '../../src/workflow/routes/videoCleanRegionRoutes.ts';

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

function meanBandBrightness(videoPath) {
  const buf = execFileSync(ffmpegBin, [
    '-v', 'error', '-ss', '0.4', '-i', videoPath, '-frames:v', '1',
    '-vf', 'crop=200:24:60:196',
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ]);
  let sum = 0;
  for (let i = 0; i < buf.length; i += 1) sum += buf[i];
  return buf.length > 0 ? sum / buf.length : 0;
}

test(
  'E2E 真实 FFmpeg 框选去字幕：合成亮白字幕条视频擦除后亮度显著降低且音轨保留',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-clean-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_clean_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(root, 'with_sub.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=320x240:r=10:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-filter_complex', '[0:v]drawbox=x=50:y=192:w=220:h=32:color=0xffffff@1:t=fill[v]',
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
        if (id !== 'ws_clean_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoCleanRegionRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const beforeLuma = meanBandBrightness(src);
    assert.ok(beforeLuma > 200, `expected bright white subtitle bar before clean, got ${beforeLuma}`);

    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_clean_e2e/remove-subtitle',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        mode: 'box',
        regions: [{ x: 44 / 320, y: 186 / 240, w: 232 / 320, h: 44 / 240 }],
        method: 'delogo',
        keepAudio: true,
        title: 'clean-sub',
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    const outPath = res.body.data.videoPath;
    assert.equal(existsSync(outPath), true);

    const probe = JSON.parse(execFileSync(ffprobeBin, ['-v', 'quiet', '-print_format', 'json', '-show_streams', outPath], { encoding: 'utf8' }));
    assert.ok(probe.streams.some((s) => s.codec_type === 'audio'), 'expected audio stream preserved');
    const afterLuma = meanBandBrightness(outPath);
    assert.ok(afterLuma < beforeLuma - 60, `expected subtitle region noticeably darkened/inpainted: before=${beforeLuma}, after=${afterLuma}`);
  },
);
