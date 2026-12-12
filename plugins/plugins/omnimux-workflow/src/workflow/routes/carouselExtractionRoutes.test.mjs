import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const buildDir = mkdtempSync(join(tmpdir(), 'carousel-extract-route-build-'));
const bundle = join(buildDir, 'runtime.mjs');
buildSync({
  stdin: {
    contents: `
      export { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
      export { createWorkflowDispatcher } from './canvasRoutes.ts';
    `,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: bundle,
});
const { createWorkspaceStore, createWorkflowDispatcher } = await import(pathToFileURL(bundle).href);
after(() => rmSync(buildDir, { recursive: true, force: true }));

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const M4A_HEADER = Buffer.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x02, 0x00]);

function createCarouselHarness(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'carousel-extract-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: join(root, 'workspaces') });
  const workspace = store.create('轮播图文提取工作区');

  const socialData = {
    async fetch(args) {
      return opts.fetchSocial(args);
    },
  };

  const dispatcher = createWorkflowDispatcher({
    store,
    mediaDir: join(root, 'media'),
    libraryRoot: join(root, 'library'),
    executionManager: {},
    gateway: { capabilities: async () => ({}) },
    getSeam: (name) => (name === 'socialData' ? socialData : undefined),
    fetcher: opts.fetcher,
  });

  const url = `/omnimux-workflow/api/workspaces/${workspace.id}/extract-video`;
  const send = (body) =>
    dispatcher.dispatch({
      method: 'POST',
      url,
      body,
      origin: 'http://127.0.0.1:45120',
    });

  return { send, workspace };
}

test('carouselExtraction: TikTok 图文轮播通过 socialData.fetch 分别提取多张图片与独立音频，屏蔽假视频字段', async (t) => {
  const h = createCarouselHarness(t, {
    fetchSocial: async () => ({
      platform: 'tiktok',
      capability: 'video',
      data: {
        aweme_detail: {
          desc: 'TikTok 轮播图文',
          duration: 0,
          video: { play_addr: { url_list: ['https://v16-ies-music.tiktokcdn-us.com/bgm.mp4?mime_type=audio_mp4'] } },
          image_post_info: {
            images: [
              { display_image: { url_list: ['https://p19-common-sign.tiktokcdn-us.com/1.heic', 'https://p19-common-sign.tiktokcdn-us.com/1.jpeg'] } },
              { display_image: { url_list: ['https://p19-common-sign.tiktokcdn-us.com/2.jpeg'] } },
            ],
          },
          music_info: {
            title: 'original sound - creator',
            duration: 18,
            play: 'https://v16-ies-music.tiktokcdn-us.com/bgm.mp4?mime_type=audio_mp4',
          },
        },
      },
    }),
    fetcher: async (url) => {
      if (String(url).includes('bgm.mp4')) {
        return new Response(M4A_HEADER, { status: 200, headers: { 'Content-Type': 'audio/mp4' } });
      }
      return new Response(JPEG_HEADER, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    },
  });

  const response = await h.send({
    nodeId: 'node_text_photo_1',
    url: 'https://www.tiktok.com/@wanedsanity/photo/7710889899095821598',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.mediaKind, 'carousel');
  assert.equal(response.body.videoPath, '');
  assert.equal(response.body.images.length, 2);
  assert.match(response.body.images[0].mediaUrl, /^\/omnimux-workflow\/media\/images\/img_.*\.jpg$/);
  assert.match(response.body.images[1].mediaUrl, /^\/omnimux-workflow\/media\/images\/img_.*\.jpg$/);
  assert.ok(response.body.audio);
  assert.match(response.body.audio.mediaUrl, /^\/omnimux-workflow\/media\/audio\/audio_.*\.m4a$/);
  assert.equal(response.body.audio.title, 'original sound - creator');
  assert.equal(response.body.audio.duration, 18);
  assert.equal(response.body.audio.format, 'm4a');
});

test('carouselExtraction: TikTok /photo/ 走 tikwm 兜底提取 6 张轮播图与 M4A 音频并规避 404 .heic 封面', async (t) => {
  const slideUrls = Array.from({ length: 6 }, (_, i) => `https://p19-common-sign.tiktokcdn-us.com/slide_${i}.jpeg`);
  const bgmUrl = 'https://v16-ies-music.tiktokcdn-us.com/bgm.mp4?mime_type=audio_mp4';
  const h = createCarouselHarness(t, {
    fetchSocial: async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }),
      });
    },
    fetcher: async (url) => {
      const href = String(url);
      if (href.startsWith('https://www.tikwm.com/api/')) {
        return new Response(JSON.stringify({
          code: 0,
          msg: 'success',
          data: {
            id: '7710889899095821598',
            title: 'True crime mysteries',
            duration: 0,
            play: bgmUrl,
            music: bgmUrl,
            cover: 'https://p19-common-sign.tiktokcdn-us.com/cover.heic',
            images: slideUrls,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (href === bgmUrl) {
        return new Response(M4A_HEADER, { status: 200, headers: { 'Content-Type': 'audio/mp4' } });
      }
      if (slideUrls.includes(href)) {
        return new Response(JPEG_HEADER, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const response = await h.send({
    nodeId: 'node_text_photo_2',
    url: 'https://www.tiktok.com/@wanedsanity/photo/7710889899095821598?is_from_webapp=1',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.mediaKind, 'carousel');
  assert.equal(response.body.images.length, 6);
  assert.equal(response.body.coverUrl, response.body.images[0].mediaUrl);
  assert.ok(response.body.audio);
  assert.match(response.body.audio.mediaUrl, /^\/omnimux-workflow\/media\/audio\/audio_.*\.m4a$/);
});

test('carouselExtraction: 轮播音频下载失败或无音频时仍完整返回已落盘图片', async (t) => {
  const h = createCarouselHarness(t, {
    fetchSocial: async () => ({
      platform: 'tiktok',
      capability: 'video',
      data: {
        title: '纯图片或音频失效',
        images: ['https://p19-common-sign.tiktokcdn-us.com/only_1.jpeg'],
        music: 'https://v16-ies-music.tiktokcdn-us.com/missing.mp4?mime_type=audio_mp4',
      },
    }),
    fetcher: async (url) => {
      if (String(url).includes('missing.mp4')) {
        return new Response('not found', { status: 404 });
      }
      return new Response(JPEG_HEADER, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    },
  });

  const response = await h.send({
    url: 'https://www.tiktok.com/@u/photo/7710889899095821598',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.mediaKind, 'carousel');
  assert.equal(response.body.images.length, 1);
  assert.equal(response.body.audio, undefined);
});

test('carouselExtraction: 外层包装含 display_url 且内层存在真实视频时保持单视频提取不被抑制', async (t) => {
  const mp4Bytes = Buffer.from([
    0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  ]);
  const h = createCarouselHarness(t, {
    fetchSocial: async () => ({
      platform: 'tiktok',
      capability: 'video',
      data: {
        display_url: 'https://p19-common-sign.tiktokcdn-us.com/outer-thumb.jpg',
        data: {
          title: 'Outer Thumb Wrapped Video',
          duration: 12,
          video_url: 'https://v16-webapp-prime.tiktok.com/video/tos/clip.mp4',
        },
      },
    }),
    fetcher: async () => new Response(mp4Bytes, { status: 200, headers: { 'Content-Type': 'video/mp4' } }),
  });

  const response = await h.send({
    url: 'https://www.tiktok.com/@creator/video/7710889899095821599',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.mediaKind, 'video');
  assert.match(response.body.mediaUrl, /^\/omnimux-workflow\/media\/videos\/video_.*\.mp4$/);
});
