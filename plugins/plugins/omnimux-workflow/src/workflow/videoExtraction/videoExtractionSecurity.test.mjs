import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createVideoExtractionService } from './service.ts';
import {
  assertSafeRemoteVideoUrl,
  fetchWithSafeRedirects,
  isBlockedIpAddress,
  isReviewedSocialMediaCdnHost,
  isSyntheticProxyIpv4,
  isTikWmApiHost,
} from './urlGuard.ts';

function makeStore() {
  return {
    get(id) {
      return { id };
    },
  };
}

test('videoExtraction security: blocks loopback, private, metadata, numeric IPv4, IPv6, and non-HTTP URLs', async () => {
  const blockedUrls = [
    'http://127.0.0.1/video.mp4',
    'http://localhost/video.mp4',
    'http://localhost./video.mp4',
    'http://sub.localhost/video.mp4',
    'http://169.254.169.254/latest/meta-data/video.mp4',
    'http://10.0.0.1/internal.mp4',
    'http://172.16.0.1/internal.mp4',
    'http://192.168.1.10/internal.mp4',
    'http://100.64.0.1/cgnat.mp4',
    'http://0.0.0.0/video.mp4',
    'http://2130706433/video.mp4',
    'http://[::1]/video.mp4',
    'http://[::ffff:127.0.0.1]/video.mp4',
    'http://[fc00::1]/video.mp4',
    'http://[fe80::1]/video.mp4',
    'http://[64:ff9b::7f00:1]/video.mp4',
    'http://metadata.google.internal/video.mp4',
    'file:///etc/passwd',
    'https://user:pass@cdn.example.com/video.mp4',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(
      () => assertSafeRemoteVideoUrl(url, { skipDns: true }),
      (err) => err?.code === 'unsafe-url' && err?.status === 400,
      `Expected blocked URL: ${url}`,
    );
  }

  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
  assert.equal(isBlockedIpAddress('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIpAddress('fec0::1'), true);
  assert.equal(isBlockedIpAddress('ff02::1'), true);
  assert.equal(isBlockedIpAddress('2002:7f00:0001::1'), true);
});

test('videoExtraction security: DNS resolving to private/loopback IP or failing fails closed before fetch', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'video-sec-dns-'));
  try {
    let fetchCalled = false;
    const extractPrivate = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      fetcher: async () => {
        fetchCalled = true;
        return new Response('video', { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    await assert.rejects(
      () => extractPrivate('ws_1', { url: 'https://rebind.example.net/clip.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'unsafe-url' && err?.status === 400,
    );
    assert.equal(fetchCalled, false);

    const extractDnsFail = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => {
        throw new Error('ENOTFOUND');
      },
      fetcher: async () => {
        fetchCalled = true;
        return new Response('video', { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    await assert.rejects(
      () => extractDnsFail('ws_1', { url: 'https://missing.example.net/clip.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'unsafe-url' && err?.status === 400,
    );
    assert.equal(fetchCalled, false);
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('videoExtraction security: validates redirect hops and rejects redirects to private IPs or >5 hops', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'video-sec-redir-'));
  try {
    const requestedUrls = [];
    const extractRedirectSsrf = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async (url) => {
        requestedUrls.push(String(url));
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      },
    });
    await assert.rejects(
      () => extractRedirectSsrf('ws_1', { url: 'https://cdn.example.net/clip.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'unsafe-url' && err?.status === 400,
    );
    assert.deepEqual(requestedUrls, ['https://cdn.example.net/clip.mp4']);

    let hops = 0;
    const extractTooMany = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async () => {
        hops += 1;
        return new Response(null, {
          status: 302,
          headers: { location: `https://cdn.example.net/hop-${hops}.mp4` },
        });
      },
    });
    await assert.rejects(
      () => extractTooMany('ws_1', { url: 'https://cdn.example.net/start.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'download-failed' && err?.status === 502,
    );
    assert.equal(hops, 6);
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('videoExtraction security: rejects non-video Content-Type and enforces max download byte cap', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'video-sec-cap-'));
  try {
    const extractHtml = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async () => new Response('<html>not a video</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    });
    await assert.rejects(
      () => extractHtml('ws_1', { url: 'https://cdn.example.net/fake.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'unsafe-content-type' && err?.status === 415,
    );

    const extractHeaderTooLarge = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      maxVideoBytes: 1024,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async () => new Response('small', {
        status: 200,
        headers: { 'Content-Type': 'video/mp4', 'Content-Length': '2048' },
      }),
    });
    await assert.rejects(
      () => extractHeaderTooLarge('ws_1', { url: 'https://cdn.example.net/big.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'download-too-large' && err?.status === 413,
    );

    const extractStreamTooLarge = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      maxVideoBytes: 512,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(300));
            controller.enqueue(new Uint8Array(300));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        });
      },
    });
    await assert.rejects(
      () => extractStreamTooLarge('ws_1', { url: 'https://cdn.example.net/stream-big.mp4', nodeId: 'n1' }),
      (err) => err?.code === 'download-too-large' && err?.status === 413,
    );
    const videosDir = join(mediaDir, 'videos');
    const leftover = readdirSync(videosDir);
    assert.deepEqual(leftover, []);
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('videoExtraction security: TikTok fallback is restricted to real TikTok hostnames', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'video-sec-host-'));
  try {
    const requested = [];
    const extract = createVideoExtractionService({
      store: makeStore(),
      mediaDir,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetcher: async (url) => {
        requested.push(String(url));
        return new Response('', { status: 404 });
      },
    });
    await assert.rejects(
      () => extract('ws_1', { url: 'https://example.net/page?ref=tiktok.com', nodeId: 'n1' }),
      (err) => err?.code === 'no-video-found' && err?.status === 422,
    );
    assert.deepEqual(requested, []);
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('videoExtraction security: enforces strict 2000::/3 IPv6 allowlist and blocks reserved ranges (issue #610)', () => {
  const blockedIpv6 = [
    '2001::1',
    '2001:100::1',
    '2001:db8::1',
    '2002:0808:0808::1',
    '3fff::1',
    '4000::1',
    '100::1',
    '2606:4700:4700::1111%lo0',
    '::ffff:169.254.169.254',
  ];
  for (const ip of blockedIpv6) {
    assert.equal(isBlockedIpAddress(ip), true, `Expected IPv6 ${ip} to be blocked`);
  }
  assert.equal(isBlockedIpAddress('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIpAddress('2a00:1450:4001::200e'), false);
  assert.equal(isBlockedIpAddress('::ffff:93.184.216.34'), false);
});

test('videoExtraction security: pins validated DNS IP into socket lookup and strips cross-origin credentials (issue #610)', async () => {
  const seenRequests = [];
  let lookupPhase = 0;
  const mockRequestImpl = (reqOpts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => req;
    req.end = () => {
      seenRequests.push(reqOpts);
      const res = new PassThrough();
      if (reqOpts.hostname === 'origin.example.com') {
        res.statusCode = 302;
        res.statusMessage = 'Found';
        res.headers = { location: 'https://cdn.other.example/video.mp4' };
        onResponse(res);
        res.end();
        return;
      }
      res.statusCode = 200;
      res.statusMessage = 'OK';
      res.headers = { 'content-type': 'video/mp4' };
      onResponse(res);
      res.end('ok');
    };
    return req;
  };

  const result = await fetchWithSafeRedirects('https://origin.example.com/start.mp4', {
    requestImpl: mockRequestImpl,
    headers: {
      Authorization: 'Bearer top-secret',
      Cookie: 'session=abc',
      'X-Api-Key': 'secret-key',
      'User-Agent': 'OmniMuxTest/1.0',
    },
    lookup: async (hostname) => {
      lookupPhase += 1;
      if (hostname === 'origin.example.com') return [{ address: '93.184.216.34', family: 4 }];
      if (hostname === 'cdn.other.example') return [{ address: '93.184.216.35', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    },
  });

  assert.equal(result.finalUrl, 'https://cdn.other.example/video.mp4');
  assert.equal(await result.response.text(), 'ok');
  assert.equal(seenRequests.length, 2);
  assert.equal(lookupPhase, 2);

  // Verify socket-level IP pinning options on both hops (agent: false + pinned lookup + SNI)
  assert.equal(seenRequests[0].agent, false);
  assert.equal(seenRequests[0].servername, 'origin.example.com');
  assert.equal(seenRequests[0].headers.Authorization, 'Bearer top-secret');
  assert.equal(seenRequests[0].headers.Cookie, 'session=abc');
  assert.equal(seenRequests[0].headers['X-Api-Key'], 'secret-key');

  const resolvedScalar = await new Promise((resolve, reject) => {
    seenRequests[0].lookup('origin.example.com', {}, (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
  });
  assert.deepEqual(resolvedScalar, { addr: '93.184.216.34', fam: 4 });
  const resolvedAll = await new Promise((resolve, reject) => {
    seenRequests[1].lookup('cdn.other.example', { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.deepEqual(resolvedAll, [{ address: '93.184.216.35', family: 4 }]);

  // Verify sensitive headers were stripped on cross-origin redirect while User-Agent remained
  assert.equal(seenRequests[1].headers.Authorization, undefined);
  assert.equal(seenRequests[1].headers.Cookie, undefined);
  assert.equal(seenRequests[1].headers['X-Api-Key'], undefined);
  assert.equal(seenRequests[1].headers['User-Agent'], 'OmniMuxTest/1.0');

  // Verify family mismatch in pinned lookup returns ENOTFOUND instead of wrong family
  const familyMismatchErr = await new Promise((resolve) => {
    seenRequests[0].lookup('origin.example.com', { family: 6 }, (err) => resolve(err));
  });
  assert.equal(familyMismatchErr?.code, 'ENOTFOUND');

  // Verify out-of-range HTTP status code rejects cleanly instead of crashing on new Response()
  await assert.rejects(
    () => fetchWithSafeRedirects('https://origin.example.com/bad-status.mp4', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl: (_opts, onResponse) => {
        const req = new EventEmitter();
        req.destroy = () => req;
        req.end = () => {
          const res = new PassThrough();
          res.statusCode = 999;
          res.statusMessage = 'Invalid';
          res.headers = {};
          onResponse(res);
          res.end();
        };
        return req;
      },
    }),
    (err) => err?.code === 'download-failed' && err?.status === 502,
  );
});

test('videoExtraction security: allows 198.18.0.0/15 synthetic proxy fake-IP only for reviewed social CDNs and tikwm fallback', async () => {
  for (const ip of ['198.18.0.0', '198.18.52.121', '198.19.255.255']) {
    assert.equal(isSyntheticProxyIpv4(ip), true, `Expected ${ip} to match 198.18.0.0/15`);
  }
  for (const bad of ['198.18.01.1', '198.18.52.121.', '[198.18.52.121]', ' 198.18.52.121', '::ffff:198.18.52.121', '198.20.0.1']) {
    assert.equal(isSyntheticProxyIpv4(bad), false, `Expected ${bad} to be rejected`);
  }

  for (const host of [
    'p19-common-sign.tiktokcdn-us.com',
    'v16-ies-music.tiktokcdn-us.com',
    'pbs.twimg.com',
    'scontent.cdninstagram.com',
    'sns-img-bd.xhscdn.com',
  ]) {
    assert.equal(isReviewedSocialMediaCdnHost(host), true, `Expected ${host} to be reviewed CDN`);
  }
  for (const host of ['evil.example.com', '198.18.52.121', 'tiktokcdn.com.evil.com', 'localhost', '.tiktokcdn.com']) {
    assert.equal(isReviewedSocialMediaCdnHost(host), false, `Expected ${host} to be rejected`);
  }
  assert.equal(isTikWmApiHost('www.tikwm.com'), true);
  assert.equal(isTikWmApiHost('tikwm.com'), true);
  assert.equal(isTikWmApiHost('evil-tikwm.com'), false);

  const dialed = [];
  const mockRequestImpl = (reqOpts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => req;
    req.end = () => {
      dialed.push(reqOpts);
      const res = new PassThrough();
      res.statusCode = 200;
      res.statusMessage = 'OK';
      res.headers = { 'content-type': 'image/jpeg' };
      onResponse(res);
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    };
    return req;
  };

  // Reviewed CDN resolving to 198.18.x.x succeeds and pins socket + SNI.
  const okRes = await fetchWithSafeRedirects('https://p19-common-sign.tiktokcdn-us.com/slide.jpg', {
    requestImpl: mockRequestImpl,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    lookup: async () => [{ address: '198.18.52.121', family: 4 }],
  });
  assert.equal(okRes.response.status, 200);
  assert.equal(dialed.length, 1);
  assert.equal(dialed[0].servername, 'p19-common-sign.tiktokcdn-us.com');
  const pinned = await new Promise((resolve, reject) => {
    dialed[0].lookup('p19-common-sign.tiktokcdn-us.com', {}, (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
  });
  assert.deepEqual(pinned, { addr: '198.18.52.121', fam: 4 });

  // Literal 198.18.x.x URL stays blocked even with opt-in callback.
  await assert.rejects(
    () => fetchWithSafeRedirects('https://198.18.52.121/slide.jpg', {
      requestImpl: mockRequestImpl,
      allowSyntheticProxyForHostname: () => true,
      lookup: async () => [{ address: '198.18.52.121', family: 4 }],
    }),
    (err) => err?.code === 'unsafe-url' && err?.status === 400,
  );

  // Unreviewed hostname resolving to 198.18.x.x stays blocked.
  await assert.rejects(
    () => fetchWithSafeRedirects('https://tracker.example.com/slide.jpg', {
      requestImpl: mockRequestImpl,
      allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
      lookup: async () => [{ address: '198.18.52.121', family: 4 }],
    }),
    (err) => err?.code === 'unsafe-url' && err?.status === 400,
  );

  // IPv4-mapped IPv6 and mixed public/loopback answers stay blocked even on reviewed CDNs.
  for (const badAnswers of [
    [{ address: '::ffff:198.18.52.121', family: 6 }],
    [{ address: '198.18.52.121', family: 4 }, { address: '127.0.0.1', family: 4 }],
    [{ address: '198.18.52.121', family: 6 }],
  ]) {
    await assert.rejects(
      () => assertSafeRemoteVideoUrl('https://p19-common-sign.tiktokcdn-us.com/slide.jpg', {
        allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
        lookup: async () => badAnswers,
      }),
      (err) => err?.code === 'unsafe-url' && err?.status === 400,
    );
  }

  // Redirect from reviewed CDN on 198.18.x.x to unreviewed host on 198.18.x.x is blocked.
  const redirectReq = (reqOpts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => req;
    req.end = () => {
      const res = new PassThrough();
      res.statusCode = 302;
      res.statusMessage = 'Found';
      res.headers = { location: 'https://tracker.example.com/evil.jpg' };
      onResponse(res);
      res.end();
    };
    return req;
  };
  await assert.rejects(
    () => fetchWithSafeRedirects('https://p19-common-sign.tiktokcdn-us.com/start.jpg', {
      requestImpl: redirectReq,
      allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
      lookup: async () => [{ address: '198.18.52.121', family: 4 }],
    }),
    (err) => err?.code === 'unsafe-url' && err?.status === 400,
  );
});

test('videoExtraction security: carousel rejects spoofed HTML/SVG/HEIC image payloads and bad audio payloads via magic bytes', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'video-sec-carousel-'));
  try {
    const heicBytes = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
      0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00,
    ]);
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    for (const [label, body, ct] of [
      ['html-as-jpg', Buffer.from('<html>blocked</html>'), 'image/jpeg'],
      ['svg-as-png', svgBytes, 'image/png'],
      ['heic-as-jpg', heicBytes, 'image/jpeg'],
    ]) {
      const extract = createVideoExtractionService({
        store: makeStore(),
        mediaDir,
        getTool: () => ({
          execute: async () => ({
            data: { images: ['https://p19-common-sign.tiktokcdn-us.com/slide.jpg'] },
          }),
        }),
        lookup: async () => [{ address: '198.18.52.121', family: 4 }],
        fetcher: async () => new Response(body, { status: 200, headers: { 'Content-Type': ct } }),
      });
      await assert.rejects(
        () => extract('ws_1', { url: 'https://www.tiktok.com/@u/photo/7710889899095821598', nodeId: 'n1' }),
        (err) => err?.code === 'unsafe-content-type' && err?.status === 415,
        `Expected ${label} to fail magic-byte sniff`,
      );
    }
    const imagesDir = join(mediaDir, 'images');
    assert.deepEqual(readdirSync(imagesDir), []);

    // Spoofed audio payloads (even with valid image slides) must be rejected via magic bytes
    // and never leave partial/spoofed audio files on disk.
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    for (const [label, audioBody, audioCt] of [
      ['html-as-m4a', Buffer.from('<!doctype html><html>blocked</html>'), 'audio/mp4'],
      ['svg-as-mp3', svgBytes, 'audio/mpeg'],
      ['png-as-aac', pngBytes, 'audio/aac'],
    ]) {
      const audioMediaDir = mkdtempSync(join(tmpdir(), 'video-sec-audio-'));
      try {
        const extract = createVideoExtractionService({
          store: makeStore(),
          mediaDir: audioMediaDir,
          getTool: () => ({
            execute: async () => ({
              data: {
                images: ['https://p19-common-sign.tiktokcdn-us.com/slide.jpg'],
                music: 'https://v16-ies-music.tiktokcdn-us.com/bgm.mp4',
              },
            }),
          }),
          lookup: async () => [{ address: '198.18.52.121', family: 4 }],
          fetcher: async (url) => {
            if (String(url).includes('bgm.mp4')) {
              return new Response(audioBody, { status: 200, headers: { 'Content-Type': audioCt } });
            }
            return new Response(validJpeg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
          },
        });
        const result = await extract('ws_1', {
          url: 'https://www.tiktok.com/@u/photo/7710889899095821598',
          nodeId: 'n1',
        });
        assert.equal(result.mediaKind, 'carousel', `Expected ${label} carousel to preserve images`);
        assert.equal(result.images?.length, 1, `Expected ${label} carousel image extraction to succeed`);
        assert.equal(result.audio, undefined, `Expected spoofed audio ${label} to be rejected`);
        assert.deepEqual(readdirSync(join(audioMediaDir, 'audio')), []);
      } finally {
        rmSync(audioMediaDir, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});
