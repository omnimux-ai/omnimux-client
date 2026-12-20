import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';

const buildDir = mkdtempSync(join(tmpdir(), 'video-extract-route-build-'));
const bundle = join(buildDir, 'runtime.mjs');
buildSync({
  stdin: {
    contents: `
      export { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
      export { createWorkflowDispatcher } from './canvasRoutes.ts';
      export { mountWorkflowHost } from '../index.ts';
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

function createMockFetcher(videoBytes = Buffer.from('fake mp4 video content')) {
  return async (url) => {
    return new Response(videoBytes, {
      status: 200,
      headers: { 'Content-Type': 'video/mp4' },
    });
  };
}

function harness(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'video-extract-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = createWorkspaceStore({ workspacesDir: join(root, 'workspaces') });
  const workspace = store.create('社媒提取工作区');

  const socialCalls = [];
  const socialData = {
    async fetch(args) {
      socialCalls.push(args);
      if (opts.fetchSocial) return opts.fetchSocial(args);
      return {
        platform: args.platform,
        capability: args.capability,
        data: {
          title: '精彩短视频作品',
          video_url: 'https://cdn.example.com/video_123.mp4',
          cover_url: 'https://cdn.example.com/cover_123.jpg',
          duration: 15,
        },
      };
    },
  };

  const dispatcher = createWorkflowDispatcher({
    store,
    mediaDir: join(root, 'media'),
    libraryRoot: join(root, 'library'),
    executionManager: {},
    gateway: { capabilities: async () => ({}) },
    getSeam: opts.getSeam ?? ((name) => (name === 'socialData' ? socialData : undefined)),
    fetcher: opts.fetcher ?? createMockFetcher(),
  });

  const url = `/omnimux-workflow/api/workspaces/${workspace.id}/extract-video`;
  const request = (body, extra = {}) =>
    dispatcher.dispatch({
      method: 'POST',
      url,
      body,
      origin: 'http://127.0.0.1:45120',
      ...extra,
    });

  return { request, socialCalls, store, workspace, url, root };
}

test('videoExtraction: 成功调用中枢 socialData.fetch 提取视频并落盘为本地素材', async (t) => {
  const h = harness(t);
  const response = await h.request({
    nodeId: 'node_text_1',
    url: 'https://www.tiktok.com/@creator/video/71234567890',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.title, '精彩短视频作品');
  assert.match(response.body.mediaUrl, /^\/omnimux-workflow\/media\/videos\/video_.*\.mp4$/);
  assert.match(response.body.previewUrl, /^\/omnimux-workflow\/media\/videos\/video_.*\.mp4$/);
  assert.equal(response.body.duration, 15);
  assert.equal(h.socialCalls.length, 1);
  assert.equal(h.socialCalls[0].platform, 'tiktok');
  assert.equal(h.socialCalls[0].capability, 'video');
});

test('videoExtraction: 支持直链视频 URL 直接下载入库', async (t) => {
  const h = harness(t);
  const response = await h.request({
    nodeId: 'node_text_2',
    url: 'https://example.com/sample_footage.mp4',
  });

  assert.deepEqual(h.socialCalls, []);
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.match(response.body.mediaUrl, /^\/omnimux-workflow\/media\/videos\/video_.*\.mp4$/);
});

test('videoExtraction: 参数校验阻断非法请求', async (t) => {
  const h = harness(t);

  // 空请求体
  let res = await h.request(null);
  assert.equal(res.status, 400);

  // 缺少 url
  res = await h.request({});
  assert.equal(res.status, 400);

  // 非 HTTP URL
  res = await h.request({ url: 'ftp://example.com/file' });
  assert.equal(res.status, 400);

  // 跨站写入保护
  res = await h.request({ url: 'https://www.tiktok.com/@a/video/1' }, { origin: 'https://evil.com' });
  assert.equal(res.status, 403);

  // 工作区不存在
  res = await h.request({ url: 'https://www.tiktok.com/@a/video/1' }, { url: h.url.replace(h.workspace.id, 'ws_missing') });
  assert.equal(res.status, 404);
});

test('videoExtraction: 未提取到有效视频直链时返回 422 失败提示', async (t) => {
  const h = harness(t, {
    fetchSocial: async () => ({
      platform: 'tiktok',
      capability: 'video',
      data: { title: '无视频作品' }, // 无 video_url
    }),
    fetcher: async () => ({ ok: false, status: 404 }),
  });

  const response = await h.request({
    url: 'https://www.tiktok.com/@creator/video/999999999',
  });

  assert.equal(response.status, 422);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error, 'no-video-found');
});

test('videoExtraction: invalid post links keep the 422 link guidance without forwarding', async (t) => {
  const requests = [];
  const h = harness(t, {
    fetchSocial: async () => { throw Object.assign(new Error('invalid post'), { code: 'omnimux-invalid-request' }); },
    fetcher: async (url) => { requests.push(url); return new Response(null, { status: 404 }); },
  });
  for (const url of ['https://www.douyin.com/video/12345', 'https://x.com/creator', 'https://www.tiktok.com/@creator']) {
    const response = await h.request({ url });
    assert.equal(response.status, 422);
    assert.equal(response.body.error, 'no-video-found');
    assert.match(response.body.message, /请检查该社媒链接/);
    assert.deepEqual(requests, []);
  }
});

test('videoExtraction: socialData.fetch resolves all supported platforms before download', async (t) => {
  for (const [platform, capability, url] of [
    ['tiktok', 'video', 'https://www.tiktok.com/@creator/video/71234567890'],
    ['instagram', 'post', 'https://www.instagram.com/p/abcd/'],
    ['x', 'tweet', 'https://x.com/creator/status/1234567890'],
  ]) {
    const downloads = [];
    const h = harness(t, {
      fetcher: async (source) => {
        downloads.push(String(source));
        return createMockFetcher()(source);
      },
    });
    const response = await h.request({ url });
    assert.deepEqual(h.socialCalls, [{ platform, capability, url }]);
    assert.equal(response.status, 200);
    assert.deepEqual(downloads, ['https://cdn.example.com/video_123.mp4']);
    assert.equal(readFileSync(response.body.videoPath, 'utf8'), 'fake mp4 video content');
  }
});

test('videoExtraction: absent social service blocks post forwarding but not direct media', async (t) => {
  for (const service of [undefined, {}]) {
    const requests = [];
    const h = harness(t, {
      getSeam: () => service,
      fetcher: async (source) => {
        requests.push(String(source));
        return createMockFetcher()(source);
      },
    });
    for (const url of [
      'https://vt.tiktok.com/ZS2abc123/',
      'https://www.tiktok.com/@creator/photo/71234567890',
      'https://www.instagram.com/p/abcd/',
      'https://x.com/creator/status/1234567890',
    ]) {
      const response = await h.request({ url });
      assert.deepEqual(requests, []);
      assert.equal(response.status, 503);
      assert.equal(response.body.error, 'needs-provider');
    }
    const direct = 'https://cdn.example.com/video.mp4';
    assert.equal((await h.request({ url: direct })).status, 200);
    assert.deepEqual(requests, [direct]);
  }
});

test('videoExtraction: named denials block public fallback and downloads', async (t) => {
  for (const [code, status] of [
    ['capability-disabled', 403],
    ['needs-omnimux', 401],
    ['omnimux-unconfigured', 503],
    ['quota-exceeded', 402],
  ]) {
    const requests = [];
    const h = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('denied'), { code }); },
      fetcher: async (url) => { requests.push(url); return new Response(null, { status: 404 }); },
    });
    const response = await h.request({ url: 'https://www.tiktok.com/@creator/video/71234567890' });
    assert.equal(response.status, status);
    assert.equal(response.body.error, code);
    assert.deepEqual(requests, []);
  }
});

test('videoExtraction: opaque responses, unclassified errors and cancellation never enable public fallback', async (t) => {
  const requests = [];
  let result;
  const h = harness(t, {
    fetchSocial: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    fetcher: async (source) => { requests.push(String(source)); return new Response(null, { status: 404 }); },
  });
  const url = 'https://www.tiktok.com/@creator/video/71234567890';
  for (result of [
    undefined, null, {}, { data: null }, { data: {} }, { data: 'forbidden' },
    { data: { text: 'Forbidden' } }, { data: { title: 'No media' } },
    new Error('Forbidden'), new TypeError('fetch failed'), new DOMException('Cancelled', 'AbortError'),
  ]) {
    const response = await h.request({ url });
    assert.deepEqual(requests, []);
    assert.equal(response.status, result instanceof Error ? 502 : 422);
  }
});

test('videoExtraction: a rejected social payload blocks both fallback and stale media', async (t) => {
  const requests = [];
  let data;
  const h = harness(t, {
    fetchSocial: async () => ({ data }),
    fetcher: async (source) => {
      requests.push(String(source));
      return createMockFetcher()(source);
    },
  });
  const url = 'https://www.tiktok.com/@creator/video/71234567890';
  const video_url = 'https://cdn.example.com/clip.mp4';
  for (const denial of [
    { status: 'denied' }, { status: 'Forbidden' }, { code: 'unauthorized' },
    { status_code: 402 }, { code: '403' }, { code: 'capability-disabled' },
    { success: false }, { ok: false }, { error: { message: 'private detail' } },
  ]) {
    for (data of [denial, { ...denial, video_url }, { data: denial, video_url }, { result: { data: { ...denial, video_url } } }]) {
      const response = await h.request({ url });
      assert.deepEqual(requests, []);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error, 'extract-failed');
      assert.doesNotMatch(response.body.message, /private detail/);
    }
  }
  data = { code: 0, status: { is_delete: false }, error: {}, data: { status_code: 200, video_url } };
  assert.equal((await h.request({ url })).status, 200);
  assert.deepEqual(requests, [video_url]);

  for (const payload of [{ code: -1, data: { play: video_url } }, { data: { status: 'denied', play: video_url } }]) {
    const attempts = [];
    const retry = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('unavailable'), { code: 'CHANNEL_UNAVAILABLE', retryable: true }); },
      fetcher: async (source) => {
        attempts.push(String(source));
        return Response.json(payload);
      },
    });
    assert.equal((await retry.request({ url })).body.ok, false);
    assert.equal(attempts.length, 1);
    assert.equal(new URL(attempts[0]).searchParams.get('url'), url);
  }
});

test('videoExtraction: HTTP denials with generic Hub error codes never start a second request', async (t) => {
  for (const status of [403, 401, 402]) {
    const requests = [];
    const h = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('private upstream detail'), { code: 'omnimux-request-failed', status }); },
      fetcher: async (url) => { requests.push(url); return new Response(null, { status: 404 }); },
    });
    const response = await h.request({ url: 'https://www.tiktok.com/@creator/video/71234567890' });
    assert.deepEqual(requests, []);
    assert.equal(response.status, status);
    assert.equal(response.body.error, 'extract-failed');
    assert.doesNotMatch(response.body.message, /private upstream detail/);
  }
});

test('videoExtraction: retryable channel outage keeps TikTok resolution even when HTTP status is 402', async (t) => {
  const requests = [];
  const h = harness(t, {
    fetchSocial: async () => {
      throw Object.assign(new Error('channel unavailable'), { code: 'CHANNEL_UNAVAILABLE', status: 402, retryable: true });
    },
    fetcher: async (url) => {
      requests.push(String(url));
      if (requests.length === 1) return Response.json({ data: { play: 'https://cdn.example.com/clip.mp4' } });
      return createMockFetcher()(url);
    },
  });
  const res = await h.request({ url: 'https://www.tiktok.com/@creator/video/71234567890' });
  assert.equal(res.status, 200);
  assert.equal(requests.length, 2);
  assert.match(requests[0], /^https:\/\/www\.tikwm\.com\/api\//);
  assert.equal(requests[1], 'https://cdn.example.com/clip.mp4');
});

test('videoExtraction: generic Hub failures never forward a link, regardless of the reported status', async (t) => {
  const requests = [];
  let status;
  const h = harness(t, {
    fetchSocial: async () => {
      throw Object.assign(new Error('unclassified'), { code: 'omnimux-request-failed', status });
    },
    fetcher: async (url) => { requests.push(url); return new Response(null, { status: 404 }); },
  });
  for (status of [undefined, ...Array.from({ length: 200 }, (_, i) => i + 400)]) {
    const res = await h.request({ url: 'https://www.tiktok.com/@creator/video/71234567890' });
    assert.deepEqual(requests, [], String(status));
    assert.equal(res.status, [401, 402, 403].includes(status) ? status : 502);
    assert.equal(res.body.error, 'extract-failed');
  }
  assert.equal(h.socialCalls.length, 201);
});

test('videoExtraction: a media path keeps its original query even with a social referrer', async (t) => {
  for (const ext of ['mp4', 'MOV', 'webm', 'm4v']) {
    const url = `https://cdn.example.com/asset.${ext}?source=https://www.tiktok.com/@creator/video/71234567890&clip=2`;
    const downloads = [];
    const h = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('denied'), { code: 'capability-disabled' }); },
      fetcher: async (source) => {
        downloads.push(String(source));
        return createMockFetcher()(source);
      },
    });
    const res = await h.request({ url });
    assert.equal(res.status, 200);
    assert.deepEqual(h.socialCalls, []);
    assert.deepEqual(downloads, [url]);
    assert.equal(res.body.data.platform, undefined);
    assert.equal(readFileSync(res.body.videoPath, 'utf8'), 'fake mp4 video content');
  }
});

test('videoExtraction: a media suffix in the post query does not skip the social permission check', async (t) => {
  const url = 'https://www.tiktok.com/@creator/video/71234567890?preview=clip.mp4';
  const downloads = [];
  const h = harness(t, {
    fetchSocial: async () => { throw Object.assign(new Error('denied'), { code: 'capability-disabled' }); },
    fetcher: async (source) => { downloads.push(source); return new Response(null, { status: 404 }); },
  });
  const res = await h.request({ url });
  assert.equal(res.status, 403);
  assert.deepEqual(h.socialCalls, [{ platform: 'tiktok', capability: 'video', url }]);
  assert.deepEqual(downloads, []);
});

test('videoExtraction: TikTok short links survive local id parsing failure, never a service denial', async (t) => {
  for (const url of [
    'https://vt.tiktok.com/ZS2abc123/',
    'https://vm.tiktok.com/ZS2abc123/',
    'https://www.tiktok.com/t/ZS2abc123/',
  ]) {
    const requests = [];
    const h = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('missing id'), { code: 'omnimux-invalid-request' }); },
      fetcher: async (source) => {
        requests.push(String(source));
        if (requests.length === 1) return Response.json({ data: { play: 'https://cdn.example.com/short.mp4' } });
        return createMockFetcher()(source);
      },
    });
    const res = await h.request({ url });
    assert.equal(res.status, 200);
    assert.deepEqual(h.socialCalls, [{ platform: 'tiktok', capability: 'video', url }]);
    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[0]).searchParams.get('url'), url);
    assert.equal(requests[1], 'https://cdn.example.com/short.mp4');
  }
  for (const error of [
    { code: 'capability-disabled' },
    { code: 'omnimux-invalid-request', status: 403 },
    { code: 'omnimux-request-failed', status: 400 },
  ]) {
    const requests = [];
    const h = harness(t, {
      fetchSocial: async () => { throw Object.assign(new Error('denied'), error); },
      fetcher: async (source) => { requests.push(source); return new Response(null, { status: 404 }); },
    });
    const res = await h.request({ url: 'https://vt.tiktok.com/ZS2abc123/' });
    assert.equal(res.body.ok, false);
    assert.deepEqual(requests, []);
  }
});

test('videoExtraction: resolves research-primary platforms and signed /api/research/v1/media URLs (#1075)', async (t) => {
  for (const [platform, url] of [
    ['wechat_channels', 'https://weixin.qq.com/sph/AB6yttD4dj'],
    ['bilibili', 'https://www.bilibili.com/video/BV1xx411c7mD'],
    ['kuaishou', 'https://v.chenzhongtech.com/fw/photo/3xabc'],
    ['xiaohongshu', 'http://xhslink.cn/o/5abc123'],
  ]) {
    const downloads = [];
    const signedMedia = 'https://cdn.example.com/api/research/v1/media?tok=sig123';
    const h = harness(t, {
      fetchSocial: async () => ({
        platform,
        capability: 'video',
        data: { title: 'upstream research', video_url: signedMedia, cover_url: '', duration: 12 },
      }),
      fetcher: async (source) => {
        downloads.push(String(source));
        return createMockFetcher()(source);
      },
    });
    const response = await h.request({ url });
    assert.deepEqual(h.socialCalls, [{ platform, capability: 'video', url }]);
    assert.equal(response.status, 200);
    assert.deepEqual(downloads, [signedMedia]);
    assert.equal(readFileSync(response.body.videoPath, 'utf8'), 'fake mp4 video content');
  }
});
