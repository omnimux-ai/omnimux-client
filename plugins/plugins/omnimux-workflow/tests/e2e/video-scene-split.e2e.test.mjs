/**
 * Real FFmpeg end-to-end test for automatic scene detection & batch shot splitting.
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
import { createVideoSceneSplitRoutes } from '../../src/workflow/routes/videoSceneSplitRoutes.ts';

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
  'E2E 真实 FFmpeg 按镜头自动批量拆段：检测 3 个镜头、拆出 3 段含音轨 MP4、关闭音频输出静音片',
  ffmpegBin && ffprobeBin ? {} : { skip: '[environment-unavailable] host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-scene-split-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    const wsRoot = join(wsDir, 'ws_split_e2e');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(wsRoot, { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(wsRoot, 'three_shots.mp4');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=24:d=2',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=24:d=2',
      '-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=24:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-map', '3:a',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest',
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

    const store = {
      workspacesDir: wsDir,
      get(id) {
        if (id !== 'ws_split_e2e') throw new Error('workspace not found');
        return { id };
      },
      resolveProjectRoot: () => null,
    };
    const routes = createVideoSceneSplitRoutes({
      store,
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const detRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_split_e2e/split-video/detect',
      makeLocalReq({ nodeId: 'v1', videoPath: src, sensitivity: 'medium', minShotSeconds: 0.5 }),
    );
    assert.equal(detRes?.status, 200);
    assert.equal(detRes.body.data.shots.length, 3, `expected 3 shots, got ${JSON.stringify(detRes.body.data.shots)}`);
    assert.ok(Math.abs(detRes.body.data.shots[0].endSeconds - 2.0) <= 0.3);
    assert.ok(Math.abs(detRes.body.data.shots[1].endSeconds - 4.0) <= 0.3);

    const execRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_split_e2e/split-video/execute',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        segments: detRes.body.data.shots.map((s) => ({ index: s.index, startSeconds: s.startSeconds, endSeconds: s.endSeconds })),
        keepAudio: true,
      }),
    );
    assert.equal(execRes?.status, 200);
    assert.equal(execRes.body.data.segments.length, 3);
    for (const seg of execRes.body.data.segments) {
      assert.ok(existsSync(seg.videoPath));
      const info = probeJson(seg.videoPath);
      const dur = Number(info.format.duration);
      assert.ok(dur >= 1.7 && dur <= 2.3, `expected ~2s shot, got ${dur}`);
      assert.ok(info.streams.some((s) => s.codec_type === 'audio'));
      assert.equal(seg.hasAudio, true);
    }

    const muteRes = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_split_e2e/split-video/execute',
      makeLocalReq({
        nodeId: 'v1',
        videoPath: src,
        segments: [{ index: 1, startSeconds: 0, endSeconds: 2 }],
        keepAudio: false,
      }),
    );
    assert.equal(muteRes?.status, 200);
    const muteInfo = probeJson(muteRes.body.data.segments[0].videoPath);
    assert.equal(muteInfo.streams.some((s) => s.codec_type === 'audio'), false);
    assert.equal(muteRes.body.data.segments[0].hasAudio, false);
  },
);
