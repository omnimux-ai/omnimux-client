/**
 * Real FFmpeg end-to-end test for local image watermark removal (`POST .../clean-image-region`).
 * Mounts the real `omnimux-video` plugin via its public `videoProcess` seam.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createImageCleanRegionRoutes } from '../../src/workflow/routes/imageCleanRegionRoutes.ts';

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
  'E2E 真实 FFmpeg 图片本地去水印：清除右下角高对比度水印矩形并输出有效 PNG',
  ffmpegBin && ffprobeBin ? {} : { skip: 'host environment has no ffmpeg/ffprobe on PATH' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wf-img-clean-e2e-'));
    const mediaDir = join(root, 'media');
    const wsDir = join(root, 'workspaces');
    mkdirSync(mediaDir, { recursive: true });
    mkdirSync(join(wsDir, 'ws_img_clean_e2e'), { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));

    const src = join(wsDir, 'ws_img_clean_e2e', 'watermarked.png');
    execFileSync(ffmpegBin, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x336699:s=400x300:d=1',
      '-vf', 'drawbox=x=280:y=220:w=100:h=50:color=white@1:t=fill',
      '-frames:v', '1',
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

    const routes = createImageCleanRegionRoutes({
      store: {
        workspacesDir: wsDir,
        get(id) {
          if (id !== 'ws_img_clean_e2e') throw new Error('workspace not found');
          return { id };
        },
        resolveProjectRoot: () => null,
      },
      mediaDir,
      getSeam: (name) => (name === 'videoProcess' ? videoProcess : undefined),
    });

    const res = await routes.tryHandle(
      'POST',
      '/omnimux-workflow/api/workspaces/ws_img_clean_e2e/clean-image-region',
      makeLocalReq({
        nodeId: 'img1',
        imagePath: src,
        regions: [{ x: 0.69, y: 0.72, w: 0.27, h: 0.19 }],
        method: 'auto',
        title: '去水印',
      }),
    );
    assert.equal(res?.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.data.cleanedRegionCount, 1);
    assert.ok(existsSync(res.body.data.imagePath));
    const srcBytes = readFileSync(src);
    const outBytes = readFileSync(res.body.data.imagePath);
    assert.ok(!srcBytes.equals(outBytes), 'output PNG must differ from watermarked source');
    const dims = execFileSync(ffprobeBin, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x',
      res.body.data.imagePath,
    ], { encoding: 'utf8' }).trim();
    assert.equal(dims, '400x300');
  },
);
