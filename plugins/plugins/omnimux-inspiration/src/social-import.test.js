import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalStore } from './local-store.js'
import { createLocalInspirationDispatcher, detectPlatformFromUrl } from './http-routes.js'
import { createSocialFetcher, hasSocialPayload, platformDisplayName } from './index.js'
import { FALLBACK_SWITCH_ENV, fallbackResolveSocial, isSocialFallbackEnabled } from './scraper-fallback.js'
import { parseSocialMeta } from './http-handlers.js'
import { formatPlatformName } from './client/feed-helpers.js'
import { en, zh } from './client/locales.js'
import { resolveSocialDataModel } from '../../omnimux/src/official/social-data.js'
import { resolveInspirationLocalVideo } from './resolve-local-video.js'

const X_VIDEO_ENVELOPE = {
  platform: 'x',
  capability: 'tweet',
  data: {
    text: '开场三秒反杀，这就是钩子',
    author: { name: '老王', screen_name: 'laowangbabababa', image: 'https://pbs.twimg.com/profile_images/a.jpg' },
    engagement: { likes: 1200, views: 98000, retweets: 34, replies: 12 },
    media: {
      video: [
        {
          media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/1/img/cover.jpg',
          variants: [
            { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/amplify_video/1/pl/playlist.m3u8' },
            { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/amplify_video/1/vid/320x180/low.mp4' },
            { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/amplify_video/1/vid/1280x720/high.mp4' },
          ],
        },
      ],
    },
  },
}

const X_PHOTO_ENVELOPE = {
  platform: 'x',
  capability: 'tweet',
  data: {
    text: '',
    entities: { media: [{ media_url_https: 'https://pbs.twimg.com/media/only-photo.jpg', type: 'photo' }] },
  },
}

const mockFetcher = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('fake-media-content') })

/**
 * Offline `dns.lookup` stand-in for the download target check.
 *
 * `downloadMedia` resolves the target host, so every dispatcher built in a test
 * injects this instead of letting the real resolver run — the suite must issue no
 * DNS queries at all. Any host answers with a public address.
 * @type {Array<string>}
 */
export const testResolvedHosts = []

/** @param {string} hostname @returns {Promise<Array<{ address: string, family: number }>>} */
export async function offlineResolver(hostname) {
  testResolvedHosts.push(hostname)
  return [{ address: '93.184.216.34', family: 4 }]
}

function makePaths(tmp) {
  return {
    dir: tmp,
    libraryFile: join(tmp, 'library.json'),
    mediaDir: join(tmp, 'media'),
    coversDir: join(tmp, 'media', 'covers'),
    videosDir: join(tmp, 'media', 'videos'),
    imagesDir: join(tmp, 'media', 'images'),
  }
}

async function importUrl({
  socialFetcher,
  inspirationCatalog,
  paths,
  url,
  body = {},
  fetcher = mockFetcher,
  resolver = offlineResolver,
}) {
  const store = createLocalStore({ paths })
  const dispatcher = createLocalInspirationDispatcher({
    resolver,
    localStore: store,
    socialFetcher,
    inspirationCatalog,
    fetcher,
  })
  const res = await dispatcher.dispatch({
    method: 'POST',
    url: '/omnimux/inspiration/local/import-url',
    body: { url, auto_analyze: false, ...body },
  })
  return { res, store }
}

describe('social import — media and degraded persistence', () => {
  let tmp
  let paths

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'omnimux-social-import-'))
    paths = makePaths(tmp)
  })

  after(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('imports an X tweet video from the structured envelope', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => X_VIDEO_ENVELOPE,
      paths,
      url: 'https://x.com/laowangbabababa/status/2098246364895547904',
    })

    assert.equal(res.status, 200)
    const item = res.body.data
    assert.equal(item.type, 'video')
    assert.equal(item.source_platform, 'x')
    assert.ok(item.local_paths.video)
    assert.equal(item.media_urls.length, 1)
    assert.ok(item.cover_url)
    assert.equal(res.body.media_degraded, undefined)
  })

  it('stores a text-only tweet as a link without failing', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({ platform: 'x', capability: 'tweet', data: { text: '纯文字推文，没有视频' } }),
      paths,
      url: 'https://x.com/creator/status/111',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.media_degraded, true)
    assert.ok(res.body.degrade_reason.includes('已按链接类型入库'))
    assert.equal(res.body.data.type, 'link')
    assert.equal(res.body.data.local_paths.video, undefined)
    assert.equal(res.body.data.deconstruction, null)
    assert.equal(res.body.data.content, '纯文字推文，没有视频')
    assert.equal(res.body.data.content_shape, 'text')
    assert.deepEqual(res.body.data.media_urls, [])
  })

  it('decodes X source entities once before saving the original text and title', async () => {
    const encoded = '步骤 -&gt; 完成 &amp; 检查 &#x1F680; &#65; &lt;示例&gt; &amp;gt;'
    const expected = '步骤 -> 完成 & 检查 🚀 A <示例> &gt;'
    const { res, store } = await importUrl({ socialFetcher: async () => ({ data: { text: encoded } }), paths, url: 'https://x.com/creator/status/222' })
    assert.equal(res.status, 200)
    assert.equal(res.body.data.content, expected)
    assert.equal(res.body.data.title, expected)
    assert.equal(store.get(res.body.data.id).content, expected)
    assert.equal(parseSocialMeta({ text: encoded }, { platform: 'tiktok' }).text, encoded)
    assert.equal(parseSocialMeta({ text: 'literal <标签> & unrelated' }, { platform: 'x' }).text, 'literal <标签> & unrelated')
  })

  it('stores a photo-only tweet as an image without failing', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => X_PHOTO_ENVELOPE,
      paths,
      url: 'https://x.com/creator/status/222',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.media_degraded, undefined)
    assert.equal(res.body.data.import_status, 'ready')
    assert.equal(res.body.data.media_items.length, 1)
    assert.ok(res.body.data.local_paths.image_1)
    assert.equal(res.body.data.type, 'image')
    assert.ok(res.body.data.cover_url)
    assert.equal(res.body.data.content_shape, 'photo')
    assert.deepEqual(res.body.data.media_urls, [])
    assert.equal(res.body.data.media_items[0].type, 'image')
  })

  it('persists four safe photos in source order across storage reloads', async () => {
    const images = ['one', 'two', 'three', 'four'].map((name) => `https://pbs.twimg.com/media/${name}.jpg`)
    const { res } = await importUrl({
      socialFetcher: async () => ({ platform: 'x', capability: 'tweet', data: {
        text: '四图推文',
        images: [images[0], { url: images[1] }, { src: images[2] }, images[3], images[0],
          'http://127.0.0.1/a.jpg', 'http://192.168.1.1/a.jpg', 'http://169.254.169.254/a.jpg',
          'file:///tmp/a.jpg', 'javascript:alert(1)', 'https://localhost/a.jpg'],
      } }),
      paths, url: 'https://x.com/creator/status/223',
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.data.type, 'image')
    assert.equal(res.body.data.content_shape, 'gallery')
    assert.deepEqual(res.body.data.media_urls, [])
    assert.deepEqual(res.body.data.media_items.map((item) => item.type), ['image', 'image', 'image', 'image'])
    const saved = createLocalStore({ paths }).get(res.body.data.id)
    assert.deepEqual(saved.media_items, res.body.data.media_items)
    for (let index = 0; index < 4; index += 1) {
      assert.ok(existsSync(saved.local_paths[`image_${index + 1}`]))
      assert.ok(saved.media_items[index].url.endsWith(saved.local_paths[`image_${index + 1}`].split('/').pop()))
    }
  })

  it('preserves X photo entities and keeps video media separate from photos', async () => {
    const images = ['one', 'two', 'three', 'four'].map((name) => `https://pbs.twimg.com/media/${name}.jpg`)
    const photos = images.map((url) => ({
      type: 'photo',
      url: 'https://t.co/shared-post-link',
      media_url_https: url,
      media_url: url.replace('https:', 'http:'),
    }))
    const { res } = await importUrl({
      socialFetcher: async () => ({ platform: 'x', capability: 'tweet', data: {
        text: '四张配图', entities: { media: photos }, extended_entities: { media: photos },
      } }),
      paths, url: 'https://x.com/creator/status/224',
    })
    assert.equal(res.body.data.content_shape, 'gallery')
    assert.deepEqual(res.body.data.media_urls, [])
    assert.equal(res.body.data.media_items.length, 4)
    assert.deepEqual(parseSocialMeta({ data: { entities: { media: photos }, extended_entities: { media: photos } } }).images, images)
    const { res: video } = await importUrl({
      socialFetcher: async () => ({ ...X_VIDEO_ENVELOPE, data: { ...X_VIDEO_ENVELOPE.data, images } }),
      paths, url: 'https://x.com/creator/status/225',
    })
    assert.equal(video.body.data.content_shape, 'video')
    assert.equal(video.body.data.media_urls.length, 1)
    assert.match(video.body.data.media_urls[0], /^\/omnimux\/inspiration\/local\/media\/videos\//)
  })

  it('downloads the chosen YouTube mp4 when one is usable', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({
        platform: 'youtube',
        capability: 'video',
        data: {
          title: 'Hook in 3 seconds',
          thumbnail_url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
          formats: [{ mimeType: 'video/mp4; codecs="avc1"', url: 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=18', height: 360 }],
        },
      }),
      paths,
      url: 'https://www.youtube.com/watch?v=abc12345678',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.data.type, 'video')
    assert.ok(res.body.data.local_paths.video)
  })

  it('degrades a YouTube signatureCipher-only stream to a link', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({
        platform: 'youtube',
        capability: 'video',
        data: {
          title: 'Protected stream',
          thumbnail_url: 'https://i.ytimg.com/vi/prot/hqdefault.jpg',
          formats: [{ mimeType: 'video/mp4', signatureCipher: 's=abc&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback' }],
        },
      }),
      paths,
      url: 'https://www.youtube.com/watch?v=protected01',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.media_degraded, true)
    assert.equal(res.body.data.type, 'link')
    assert.equal(res.body.data.title, 'Protected stream')
    assert.equal(res.body.data.local_paths.video, undefined)
  })

  it('degrades an Instagram photo post to a link', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({
        platform: 'instagram',
        capability: 'post',
        data: {
          display_url: 'https://scontent.cdninstagram.com/v/t51/photo.jpg',
          caption: { text: '图文帖说明' },
          owner: { username: 'creator', full_name: '创作人' },
        },
      }),
      paths,
      url: 'https://www.instagram.com/p/C1234567890/',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.media_degraded, true)
    assert.equal(res.body.data.type, 'link')
    assert.equal(res.body.data.author.handle, 'creator')
  })

  it('fails clearly when the platform returned no usable metadata at all', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({ platform: 'x', capability: 'tweet', data: {} }),
      paths,
      url: 'https://x.com/creator/status/333',
    })

    assert.equal(res.status, 422)
    assert.ok(res.body.error.includes('未从该链接解析到可入库的内容'))
  })
})

describe('createSocialFetcher — cloud contract and differentiated failures', () => {
  it('accepts a structured envelope without flat video fields (regression)', async () => {
    let calls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({
        async fetch(args) {
          calls += 1
          assert.equal(args.capability, 'tweet')
          return X_VIDEO_ENVELOPE
        },
      }),
      fallback: async () => null,
    })

    const res = await socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/1' })

    assert.equal(calls, 1)
    assert.equal(res.data.media.video.length, 1)
  })

  it('skips the cloud call for Facebook and reports an actionable reason', async () => {
    let calls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { calls += 1; return { data: {} } } }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'facebook', capability: 'video', url: 'https://www.facebook.com/watch/?v=123456789' }),
      (err) => {
        assert.match(err.message, /Facebook 暂不支持云端解析/)
        assert.match(err.message, /请改用受支持平台（TikTok \/ Instagram \/ YouTube \/ X \/ 抖音 \/ 小红书 \/ 快手 \/ 哔哩哔哩 \/ 微信视频号）的链接导入/)
        // No import path accepts a bare media URL, so the message must not offer one.
        assert.doesNotMatch(err.message, /公开直链/)
        return true
      },
    )
    assert.equal(calls, 0)
  })

  it('skips the cloud call for Threads as well', async () => {
    let calls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { calls += 1; return { data: {} } } }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'threads', capability: 'video', url: 'https://www.threads.net/@a/post/xyz' }),
      (err) => {
        assert.match(err.message, /Threads 暂不支持云端解析/)
        assert.match(err.message, /请改用受支持平台（TikTok \/ Instagram \/ YouTube \/ X \/ 抖音 \/ 小红书 \/ 快手 \/ 哔哩哔哩 \/ 微信视频号）的链接导入/)
        assert.doesNotMatch(err.message, /公开直链/)
        return true
      },
    )
    assert.equal(calls, 0)
  })

  it('keeps the backend Chinese platform label aligned with the client locale', () => {
    const known = ['x', 'tiktok', 'instagram', 'youtube', 'facebook', 'threads']
    for (const platform of known) {
      assert.equal(platformDisplayName(platform), zh[`platform.${platform}`])
      // The client formatter must resolve the same locale entry — one table, two consumers.
      assert.equal(formatPlatformName(platform, (key) => zh[key] || key), zh[`platform.${platform}`])
      assert.equal(formatPlatformName(platform), zh[`platform.${platform}`])
      assert.equal(typeof en[`platform.${platform}`], 'string')
    }
    assert.equal(platformDisplayName('X'), '推特 (X)')
    assert.equal(platformDisplayName('  threads  '), 'Threads')
    assert.equal(platformDisplayName('somecdn.example'), 'somecdn.example')
    assert.equal(platformDisplayName(''), '')
    // Every `platform.*` key of either table resolves, so a new platform cannot be
    // added on one side only.
    const zhPlatformKeys = Object.keys(zh).filter((key) => key.startsWith('platform.')).sort()
    const enPlatformKeys = Object.keys(en).filter((key) => key.startsWith('platform.')).sort()
    assert.deepEqual(zhPlatformKeys, enPlatformKeys)
    for (const key of zhPlatformKeys) {
      const slug = key.slice('platform.'.length)
      if (slug === 'all' || slug === 'local') continue
      assert.equal(platformDisplayName(slug), zh[key])
      assert.equal(formatPlatformName(slug, (k) => en[k] || k), en[key])
    }
  })

  it('reports a self-registered platform through the whitelist, not an internal cloud error', async () => {
    let calls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { calls += 1; return { data: { title: 'should not run' } } } }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'vimeo', capability: 'video', url: 'https://vimeo.com/123456' }),
      (err) => {
        assert.match(err.message, /vimeo 暂不支持云端解析/)
        assert.match(err.message, /TikTok \/ Instagram \/ YouTube \/ X/)
        assert.doesNotMatch(err.message, /unsupported social data pair/)
        return true
      },
    )
    assert.equal(calls, 0)
  })

  it('surfaces the cloud error detail unchanged', async () => {
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({
        async fetch() {
          const failure = new Error('unsupported social data pair: facebook/video')
          failure.code = 'unsupported-social-data-pair'
          throw failure
        },
      }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/2' }),
      /unsupported social data pair: facebook\/video/,
    )
  })

  it('reports an empty cloud payload as no content', async () => {
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { return { platform: 'x', capability: 'tweet', data: {} } } }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/3' }),
      /未从该链接解析到内容，请确认链接是公开可访问的帖子\/视频/,
    )
  })

  it('uses the fallback resolver when the cloud payload is empty', async () => {
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { return { data: {} } } }),
      fallback: async () => ({ platform: 'youtube', capability: 'video', data: { title: 'oEmbed title' } }),
    })

    const res = await socialFetcher({ platform: 'youtube', capability: 'video', url: 'https://youtu.be/abc' })

    assert.equal(res.data.title, 'oEmbed title')
  })

  it('reports an unrecognized platform and a missing tool distinctly', async () => {
    const unknown = createSocialFetcher({ resolveSocialData: () => undefined, fallback: async () => null })
    await assert.rejects(
      () => unknown({ platform: 'unknown', capability: 'video', url: 'https://example.com/post/1' }),
      /未能识别该链接所属平台/,
    )

    const missingTool = createSocialFetcher({ resolveSocialData: () => undefined, fallback: async () => null })
    await assert.rejects(
      () => missingTool({ platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@a/video/1' }),
      /未就绪/,
    )
  })

  it('tries the public fallback after an absent socialData seam, then reports the seam explicitly', async () => {
    const order = []
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => {
        order.push('seam')
        return undefined
      },
      fallback: async () => {
        order.push('fallback')
        return null
      },
    })
    await assert.rejects(
      () => socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/1' }),
      (err) => {
        assert.match(err.message, /OmniMux 社媒解析工具 \(omnimux_social_data\) 未就绪/)
        assert.doesNotMatch(err.message, /check the link or network/)
        return true
      },
    )
    assert.deepEqual(order, ['seam', 'fallback'])
  })
})

describe('social import — Facebook / Threads without a cloud capability', () => {
  let tmp
  let paths

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'omnimux-social-import-fb-'))
    paths = makePaths(tmp)
  })

  after(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('detects Facebook and Threads urls', () => {
    assert.equal(detectPlatformFromUrl('https://www.facebook.com/watch/?v=123456789'), 'facebook')
    assert.equal(detectPlatformFromUrl('https://m.facebook.com/reel/987654321'), 'facebook')
    assert.equal(detectPlatformFromUrl('https://fb.watch/abc123/'), 'facebook')
    assert.equal(detectPlatformFromUrl('https://www.threads.net/@creator/post/xyz'), 'threads')
    assert.equal(detectPlatformFromUrl('https://threads.com/t/xyz'), 'threads')
  })

  it('returns an actionable 502 for a Facebook link without touching the cloud', async () => {
    let calls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { calls += 1; return { data: {} } } }),
      fallback: async () => null,
    })

    const { res } = await importUrl({
      socialFetcher,
      paths,
      url: 'https://www.facebook.com/watch/?v=123456789',
    })

    assert.equal(res.status, 502)
    assert.match(res.body.error, /Facebook 暂不支持云端解析/)
    assert.match(res.body.error, /TikTok \/ Instagram \/ YouTube \/ X/)
    assert.equal(calls, 0)
  })

  it('returns an actionable 502 for a Threads link without crashing', async () => {
    const socialFetcher = createSocialFetcher({ resolveSocialData: () => undefined, fallback: async () => null })

    const { res } = await importUrl({
      socialFetcher,
      paths,
      url: 'https://www.threads.net/@creator/post/xyz',
    })

    assert.equal(res.status, 502)
    assert.match(res.body.error, /Threads 暂不支持云端解析/)
  })
})

describe('fallbackResolveSocial — platforms without a public endpoint', () => {
  it('returns null for Instagram, Facebook and Threads without any network call', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => {
      throw new Error('network access is not allowed in this test')
    }
    try {
      assert.equal(await fallbackResolveSocial({ platform: 'instagram', capability: 'post', url: 'https://www.instagram.com/p/C1/' }), null)
      assert.equal(await fallbackResolveSocial({ platform: 'facebook', capability: 'video', url: 'https://fb.watch/abc123/' }), null)
      assert.equal(await fallbackResolveSocial({ platform: 'threads', capability: 'video', url: 'https://www.threads.net/t/xyz' }), null)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('returns null for unusable input instead of throwing', async () => {
    assert.equal(await fallbackResolveSocial({ platform: 'tiktok', url: '' }), null)
    assert.equal(await fallbackResolveSocial({ platform: 'tiktok', url: undefined }), null)
  })

  it('keeps every request on this machine when the local switch is off', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => {
      throw new Error('network access is not allowed in this test')
    }
    try {
      assert.equal(await fallbackResolveSocial({ platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/1', allowNetwork: false }), null)
      assert.equal(await fallbackResolveSocial({ platform: 'youtube', url: 'https://youtu.be/abc', allowNetwork: false }), null)
      assert.equal(await fallbackResolveSocial({ platform: 'x', url: 'https://x.com/a/status/1', allowNetwork: false }), null)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('reads the local egress switch from the environment', () => {
    assert.equal(isSocialFallbackEnabled({}), true)
    assert.equal(isSocialFallbackEnabled({ [FALLBACK_SWITCH_ENV]: '' }), true)
    assert.equal(isSocialFallbackEnabled({ [FALLBACK_SWITCH_ENV]: 'on' }), true)
    for (const off of ['off', 'OFF', '0', 'false', 'no', ' off ']) {
      assert.equal(isSocialFallbackEnabled({ [FALLBACK_SWITCH_ENV]: off }), false, `${off} must disable egress`)
    }
  })
})

describe('createSocialFetcher — hub empty sentinel (P0-1 regression)', () => {
  it('treats `{ text: null }` as no content and still runs the local fallback', async () => {
    let fallbackCalls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { return { platform: 'x', capability: 'tweet', data: { text: null } } } }),
      fallback: async () => {
        fallbackCalls += 1
        return { platform: 'x', capability: 'tweet', data: { text: 'oEmbed 文案', author: { name: 'X 作者' } } }
      },
    })

    const res = await socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/9' })

    assert.equal(fallbackCalls > 0, true)
    assert.equal(res.data.text, 'oEmbed 文案')
  })

  it('classifies every empty sentinel shape as content-free', () => {
    assert.equal(hasSocialPayload({ text: null }), false)
    assert.equal(hasSocialPayload({ text: null, video_url: null, title: '' }), false)
    assert.equal(hasSocialPayload({}), false)
    assert.equal(hasSocialPayload(null), false)
    assert.equal(hasSocialPayload(undefined), false)
    assert.equal(hasSocialPayload([]), false)
    assert.equal(hasSocialPayload('text'), false)
    assert.equal(hasSocialPayload({ text: 'real content' }), true)
    assert.equal(hasSocialPayload(X_VIDEO_ENVELOPE.data), true)
  })

  it('imports the fallback result instead of failing the whole import', async () => {
    const sentinelTmp = mkdtempSync(join(tmpdir(), 'omnimux-sentinel-'))
    try {
      const socialFetcher = createSocialFetcher({
        resolveSocialData: () => ({ async fetch() { return { platform: 'x', capability: 'tweet', data: { text: null } } } }),
        fallback: async () => ({ platform: 'x', capability: 'tweet', data: { title: 'oEmbed 标题', text: 'oEmbed 文案' } }),
      })
      const { res } = await importUrl({
        socialFetcher,
        paths: makePaths(sentinelTmp),
        url: 'https://x.com/creator/status/777',
      })

      assert.equal(res.status, 200)
      assert.equal(res.body.media_degraded, true)
      assert.equal(res.body.data.content, 'oEmbed 文案')
    } finally {
      rmSync(sentinelTmp, { recursive: true, force: true })
    }
  })

  it('reports no content when neither the cloud nor the fallback has any', async () => {
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { return { data: { text: null } } } }),
      fallback: async () => null,
    })

    await assert.rejects(
      () => socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/10' }),
      /未从该链接解析到内容，请确认链接是公开可访问的帖子\/视频/,
    )
  })
})

describe('createSocialFetcher — attached metadata alone must not skip the fallback (P2-A regression)', () => {
  // `author` / `stats` / `duration` / `published_at` are attached metadata, not
  // content. Counting them as content made the cloud envelope look usable, so the
  // local oEmbed fallback was skipped and the import persisted an empty link row.
  const attachedOnly = [
    { author: { id: '123' } },
    { stats: { likes: 0, comments: 0, shares: 0, views: 0 } },
    { duration: 0 },
    { create_time: 0 },
  ]

  it('classifies attached metadata alone as content-free', () => {
    for (const payload of attachedOnly) {
      assert.equal(
        hasSocialPayload(payload),
        false,
        `${JSON.stringify(payload)} must not count as content`,
      )
    }
  })

  it('still calls the fallback resolver for each attached-metadata-only envelope', async () => {
    for (const payload of attachedOnly) {
      let fallbackCalls = 0
      const socialFetcher = createSocialFetcher({
        resolveSocialData: () => ({ async fetch() { return { platform: 'x', capability: 'tweet', data: payload } } }),
        fallback: async () => {
          fallbackCalls += 1
          return { platform: 'x', capability: 'tweet', data: { text: 'oEmbed 兜底文案' } }
        },
      })

      const res = await socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/11' })

      assert.equal(fallbackCalls, 1, `${JSON.stringify(payload)} must reach the fallback exactly once`)
      assert.equal(res.data.text, 'oEmbed 兜底文案')
    }
  })

  it('does not call the fallback when the cloud envelope carries real content', async () => {
    let fallbackCalls = 0
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({ async fetch() { return { platform: 'x', capability: 'tweet', data: { text: '云端正文' } } } }),
      fallback: async () => {
        fallbackCalls += 1
        return { platform: 'x', capability: 'tweet', data: { text: '不该被用到' } }
      },
    })

    const res = await socialFetcher({ platform: 'x', capability: 'tweet', url: 'https://x.com/a/status/12' })

    assert.equal(fallbackCalls, 0)
    assert.equal(res.data.text, '云端正文')
  })
})

describe('social import — upgrading a degraded record (P1-3)', () => {
  const X_URL = 'https://x.com/creator/status/4242'
  let tmp
  let paths

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'omnimux-upgrade-'))
    paths = makePaths(tmp)
  })

  after(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  const degradedFetcher = async () => ({
    platform: 'x',
    capability: 'tweet',
    data: { text: '纯文字推文，没有视频', cover_url: 'https://pbs.twimg.com/media/old-cover.jpg' },
  })

  it('re-resolves a degraded link instead of locking it behind 409', async () => {
    const first = await importUrl({ socialFetcher: degradedFetcher, paths, url: X_URL })
    assert.equal(first.res.status, 200)
    assert.equal(first.res.body.data.type, 'link')
    const oldCover = first.res.body.data.local_paths.cover
    assert.ok(oldCover && existsSync(oldCover))

    const second = await importUrl({ socialFetcher: async () => X_VIDEO_ENVELOPE, paths, url: X_URL })

    assert.equal(second.res.status, 200)
    assert.equal(second.res.body.media_degraded, undefined)
    assert.equal(second.res.body.data.type, 'video')
    assert.equal(second.res.body.data.id, first.res.body.data.id)
    assert.ok(existsSync(second.res.body.data.local_paths.video))
    // The superseded cover is recycled, so the upgrade leaves no orphan file.
    assert.equal(existsSync(oldCover), false)
    assert.equal(second.store.list().total, 1)
  })

  it('keeps the id, creation time and favorite flag through the upgrade', async () => {
    const first = await importUrl({ socialFetcher: degradedFetcher, paths, url: X_URL })
    const { id, created_at: createdAt } = first.res.body.data
    createLocalStore({ paths }).update(id, { is_favorite: true })

    const second = await importUrl({ socialFetcher: async () => X_VIDEO_ENVELOPE, paths, url: X_URL })

    assert.equal(second.res.body.data.id, id)
    assert.equal(second.res.body.data.created_at, createdAt)
    assert.equal(second.res.body.data.is_favorite, true)
  })

  it('still answers 409 for a duplicate that already holds a video', async () => {
    const first = await importUrl({ socialFetcher: async () => X_VIDEO_ENVELOPE, paths, url: X_URL })
    assert.equal(first.res.body.data.type, 'video')

    const second = await importUrl({ socialFetcher: async () => X_VIDEO_ENVELOPE, paths, url: X_URL })

    assert.equal(second.res.status, 409)
    assert.equal(second.res.body.is_duplicate, true)
    assert.equal(second.res.body.upgradable, false)
    assert.equal(second.res.body.data.id, first.res.body.data.id)
  })

  it('replaces the row on a forced re-import and recycles the previous media (P3-5 fix)', async () => {
    const first = await importUrl({ socialFetcher: async () => X_VIDEO_ENVELOPE, paths, url: X_URL })
    const previousVideo = first.res.body.data.local_paths.video
    assert.ok(existsSync(previousVideo))

    const second = await importUrl({
      socialFetcher: async () => X_VIDEO_ENVELOPE,
      paths,
      url: X_URL,
      body: { force: true },
    })

    assert.equal(second.res.status, 200)
    assert.equal(second.res.body.data.id, first.res.body.data.id)
    assert.notEqual(second.res.body.data.local_paths.video, previousVideo)
    assert.equal(existsSync(previousVideo), false)
    assert.equal(second.store.list().total, 1)
  })
})

/**
 * A published cover has to be one a browser can actually paint.
 *
 * The reported row stored a TikTok poster as `cover_10b758f2.mp4`: an ISO-BMFF
 * HEIC still under a name the media route then served as `video/mp4`. Every
 * consumer of `cover_url` — the grid card, the modal poster, the replicate
 * attachment — received that same dead URL, so the guard belongs at the source:
 * the stored name follows the bytes, and a payload that is positively not an
 * image is never published at all.
 */
describe('social import — a cover no browser can render is not published', () => {
  const HEIC_COVER = Buffer.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])
  const JPEG_COVER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24)])
  const VIDEO_BYTES = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.alloc(32),
  ])
  const X_URL = 'https://x.com/creator/status/4242'

  let tmp
  let paths
  /** Every directory this suite created, so none of them outlives the run. */
  const tmps = []

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'omnimux-cover-publish-'))
    tmps.push(tmp)
    paths = makePaths(tmp)
  })

  after(() => {
    for (const created of tmps) rmSync(created, { recursive: true, force: true })
  })

  function responseFor(buffer, contentType) {
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': contentType }),
      arrayBuffer: async () => buffer,
    }
  }

  /** Poster requests answer with `coverBytes`; every other URL is the video. */
  function fetcherServing(coverBytes) {
    return async (url) => (String(url).includes('amplify_video_thumb')
      ? responseFor(coverBytes, 'image/jpeg')
      : responseFor(VIDEO_BYTES, 'video/mp4'))
  }

  it('drops a HEIC poster and publishes no cover instead of a dead URL', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => X_VIDEO_ENVELOPE,
      paths,
      url: X_URL,
      fetcher: fetcherServing(HEIC_COVER),
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.data.type, 'video')
    assert.equal(res.body.data.cover_url, '', 'an undecodable poster must not be published')
    assert.equal(res.body.data.local_paths.cover, undefined)
    assert.ok(res.body.data.local_paths.video, 'the video itself still lands')
    const saved = existsSync(paths.coversDir) ? readdirSync(paths.coversDir) : []
    assert.deepEqual(saved, [], 'the unusable poster must not be left in the covers directory')
  })

  it('keeps a poster whose bytes say JPEG, whatever the URL looked like', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => X_VIDEO_ENVELOPE,
      paths,
      url: X_URL,
      fetcher: fetcherServing(JPEG_COVER),
    })

    assert.match(res.body.data.cover_url, /\.jpg$/, 'the stored name must follow the bytes')
    assert.equal(existsSync(res.body.data.local_paths.cover), true)
  })

  it('still falls back to the remote poster when the download fails', async () => {
    const failing = async (url) => {
      if (String(url).includes('amplify_video_thumb')) throw new Error('fetch failed')
      return responseFor(VIDEO_BYTES, 'video/mp4')
    }
    const { res } = await importUrl({
      socialFetcher: async () => X_VIDEO_ENVELOPE,
      paths,
      url: X_URL,
      fetcher: failing,
    })

    assert.equal(res.status, 200)
    assert.match(
      res.body.data.cover_url,
      /^https:\/\/pbs\.twimg\.com\//,
      'a merely failed download keeps the remote poster — only a known-bad payload is refused',
    )
  })

  it('imports a TikTok video whose CDN stream URL carries no file extension', async () => {
    const TIKTOK_STREAM_URL = 'https://v19.tiktokcdn-us.com/video/tos/alisg/stream-hash-12345/?a=1233&mime_type=video_mp4'
    const TIKTOK_PAYLOAD = {
      platform: 'tiktok',
      capability: 'video',
      data: {
        title: 'TikTok Claude 视频',
        text: 'Claude 讓我賺翻了',
        play: TIKTOK_STREAM_URL,
        cover: 'https://p16-sign.tiktokcdn-us.com/tos-no1a-p/cover.jpg',
      },
    }

    const { res } = await importUrl({
      socialFetcher: async () => TIKTOK_PAYLOAD,
      paths,
      url: 'https://www.tiktok.com/t/ZP83cP5Re',
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.data.type, 'video')
    assert.equal(res.body.data.source_platform, 'tiktok')
    assert.ok(res.body.data.local_paths.video, 'the TikTok video stream must be downloaded and landed')
    assert.equal(res.body.data.media_urls.length, 1)
    assert.equal(res.body.media_degraded, undefined)
  })
})


describe('social import — upstream abort is not caller cancellation (#3369)', () => {
  async function assertFallbackAfterUpstreamAbort(signal) {
    let calls = 0
    const fetcher = createSocialFetcher({
      resolveSocialData: () => ({ fetch: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' }) } }),
      fallback: async () => { calls += 1; return X_VIDEO_ENVELOPE },
    })
    const result = await fetcher({ platform: 'x', url: 'https://x.com/brainextends/status/2111569272732553535?s=', signal })
    assert.equal(result, X_VIDEO_ENVELOPE)
    assert.equal(calls, 1)
  }

  it('recovers through fallback after an upstream abort without a caller signal', async () => {
    await assertFallbackAfterUpstreamAbort(undefined)
  })

  it('recovers through fallback after an upstream abort with a non-aborted caller signal', async () => {
    await assertFallbackAfterUpstreamAbort(new AbortController().signal)
  })

  it('reports resolver failure rather than cancellation when both sources fail', async () => {
    const fetcher = createSocialFetcher({
      resolveSocialData: () => ({ fetch: async () => { throw Object.assign(new Error('upstream timed out'), { name: 'AbortError' }) } }),
      fallback: async () => { throw Object.assign(new Error('fallback timed out'), { name: 'AbortError' }) },
    })
    await assert.rejects(fetcher({ platform: 'x', url: 'https://x.com/a/status/12345' }), (error) => {
      assert.notEqual(error.name, 'AbortError')
      assert.match(error.message, /云端社媒解析失败.*upstream timed out/)
      return true
    })
  })

  it('does not recover or persist after actual caller cancellation', async () => {
    const controller = new AbortController()
    let fallbackCalls = 0
    const fetcher = createSocialFetcher({
      resolveSocialData: () => ({ fetch: async () => { controller.abort(); throw new Error('connection closed') } }),
      fallback: async () => { fallbackCalls += 1; return X_VIDEO_ENVELOPE },
    })
    await assert.rejects(fetcher({ platform: 'x', url: 'https://x.com/a/status/12345', signal: controller.signal }), { name: 'AbortError' })
    assert.equal(fallbackCalls, 0)
  })
})

describe('TikTok photo carousel & cloud catalog localization (#454)', () => {
  const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
  let tmp
  let paths

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'omnimux-tiktok-carousel-'))
    paths = makePaths(tmp)
  })

  after(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('imports TikTok /photo/ carousel through real createSocialFetcher + resolveSocialDataModel, skipping HEIC and BGM', async () => {
    const resolvedModels = []
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({
        fetch: async ({ platform, capability, url }) => {
          const model = resolveSocialDataModel({ platform, capability, url })
          resolvedModels.push(model)
          return {
            platform,
            capability,
            data: {
              data: {
                aweme_detail: {
                  aweme_type: 150,
                  desc: 'Relationship Mindset Shift carousel',
                  author: { nickname: 'Kate', unique_id: 'kateestills' },
                  statistics: { digg_count: 8800, comment_count: 190, share_count: 420, play_count: 54000 },
                  video: {
                    play_addr: { url_list: ['https://v16-webapp.tiktokcdn.com/bgm-audio.mp3'] },
                    cover: { url_list: ['https://p16-sign.tiktokcdn.com/cover.heic', 'https://p16-sign.tiktokcdn.com/cover.jpeg'] },
                  },
                  image_post_info: {
                    images: [
                      { display_image: { url_list: ['https://p16-sign.tiktokcdn.com/slide1.heic', 'https://p16-sign.tiktokcdn.com/slide1.jpeg'] } },
                      { display_image: { url_list: ['https://p16-sign.tiktokcdn.com/slide2.jpeg'] } },
                    ],
                  },
                },
              },
            },
          }
        },
      }),
    })

    const { res } = await importUrl({
      socialFetcher,
      paths,
      url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990?is_from_webapp=1',
      fetcher: async () => ({ ok: true, status: 200, arrayBuffer: async () => JPEG_BYTES }),
    })

    assert.equal(resolvedModels.length, 1)
    assert.deepEqual(resolvedModels[0], {
      model: 'tiktok-video',
      platform: 'tiktok',
      capability: 'video',
      field: 'aweme_id',
      value: '7555186216296008990',
      extras: {},
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.data.type, 'image')
    assert.equal(res.body.data.content_shape, 'gallery')
    assert.equal(res.body.data.media_items.length, 2)
    assert.ok(res.body.data.media_items.every((entry) => entry.type === 'image'))
    assert.equal(readdirSync(paths.imagesDir).length, 2)
    assert.equal(readdirSync(paths.videosDir).length, 0)
    assert.equal(res.body.data.local_paths.video, undefined)
  })

  it('localizes 6-slide cloud carousel via inspirationCatalog without socialFetcher even when source_url lacks aweme_id', async () => {
    const fetchMediaKeys = []
    const getItemIds = []
    const slideKeys = Array.from({ length: 6 }, (_, i) => `/omnimux/inspiration/media/slides/slide_${i + 1}`)
    const inspirationCatalog = () => ({
      getItem: async (id) => {
        getItemIds.push(id)
        return {
          id,
          type: 'image',
          content_shape: 'gallery',
          title: 'Cloud 6-slide Carousel',
          content: 'Slide body text',
          source_platform: 'tiktok',
          source_url: 'https://www.tiktok.com/@kateestills',
          cover_key: slideKeys[0],
          media_keys: slideKeys,
          author: { name: 'Kate', handle: 'kateestills' },
        }
      },
      fetchMedia: async (key) => {
        fetchMediaKeys.push(key)
        return new Response(JPEG_BYTES, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      },
    })

    const { res } = await importUrl({
      inspirationCatalog,
      paths,
      url: 'https://www.tiktok.com/@kateestills',
      body: { cloud_id: 'cloud_tt_6slides', return_existing: true },
    })

    assert.equal(res.status, 200)
    assert.deepEqual(getItemIds, ['cloud_tt_6slides'])
    assert.equal(fetchMediaKeys.length, 6)
    assert.equal(res.body.data.type, 'image')
    assert.equal(res.body.data.content_shape, 'gallery')
    assert.equal(res.body.data.media_items.length, 6)
    assert.equal(readdirSync(paths.imagesDir).length, 6)
    assert.equal(res.body.data.local_paths.cover, res.body.data.local_paths.image_1)
  })

  it('checks resolved duplicate before downloading cloud catalog media', async () => {
    const store = createLocalStore({ paths })
    store.add({
      title: 'Already Localized',
      type: 'image',
      content_shape: 'gallery',
      source_platform: 'tiktok',
      source_url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990',
      media_items: [{ type: 'image', url: '/omnimux/inspiration/local/media/images/existing.jpg' }],
      local_paths: { image_1: join(paths.imagesDir, 'existing.jpg') },
      import_status: 'ready',
    })
    let mediaDownloads = 0
    const dispatcher = createLocalInspirationDispatcher({
      resolver: offlineResolver,
      localStore: store,
      inspirationCatalog: () => ({
        getItem: async () => ({
          id: 'cloud_dup',
          type: 'image',
          content_shape: 'gallery',
          title: 'Cloud Duplicate',
          source_url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990',
          media_keys: ['/omnimux/inspiration/media/s1.jpg'],
        }),
        fetchMedia: async () => {
          mediaDownloads += 1
          return new Response(JPEG_BYTES, { status: 200 })
        },
      }),
    })

    const res = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: {
        url: 'https://www.tiktok.com/@kateestills',
        cloud_id: 'cloud_dup',
        return_existing: true,
        auto_analyze: false,
      },
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.existing, true)
    assert.equal(mediaDownloads, 0)
  })

  it('falls back to fetchSocialMeta when catalog fails with non-auth error or declares invalid media path', async () => {
    const cases = [
      {
        suffix: '991',
        catalog: () => ({
          getItem: async () => { throw new Error('cloud catalog timeout') },
          fetchMedia: async () => { throw new Error('unreachable') },
        }),
      },
      {
        suffix: '993',
        catalog: () => ({
          getItem: async () => ({
            id: 'cloud_encoded_traversal',
            type: 'image',
            content_shape: 'gallery',
            media_keys: ['/omnimux/inspiration/media/%2e%2e/secret.jpg'],
          }),
          fetchMedia: async () => new Response(JPEG_BYTES, { status: 200 }),
        }),
      },
      {
        suffix: '994',
        catalog: () => ({
          getItem: async () => ({
            id: 'cloud_empty_prefix',
            type: 'image',
            content_shape: 'gallery',
            media_keys: ['/omnimux/inspiration/media/'],
          }),
          fetchMedia: async () => new Response(JPEG_BYTES, { status: 200 }),
        }),
      },
    ]
    for (const entry of cases) {
      let socialCalls = 0
      const { res } = await importUrl({
        inspirationCatalog: entry.catalog,
        socialFetcher: async () => {
          socialCalls += 1
          return {
            platform: 'tiktok',
            capability: 'video',
            data: {
              title: 'Fallback slide',
              images: [`https://p16-sign.tiktokcdn.com/fallback-${entry.suffix}.jpg`],
            },
          }
        },
        fetcher: async () => ({ ok: true, status: 200, arrayBuffer: async () => JPEG_BYTES }),
        paths,
        url: `https://www.tiktok.com/@kateestills/photo/7555186216296008${entry.suffix}`,
        body: { cloud_id: `cloud_fallback_${entry.suffix}` },
      })
      assert.equal(res.status, 200)
      assert.equal(socialCalls, 1)
      assert.equal(res.body.data.media_items.length, 1)
    }
  })

  it('propagates 401 needs-omnimux without fallback and cleans partial files on auth or download failure', async () => {
    let socialCalls = 0
    const authRes = await importUrl({
      inspirationCatalog: () => ({
        getItem: async () => {
          throw Object.assign(new Error('not logged in'), { code: 'needs-omnimux', status: 401 })
        },
        fetchMedia: async () => new Response(JPEG_BYTES, { status: 200 }),
      }),
      socialFetcher: async () => {
        socialCalls += 1
        return { platform: 'tiktok', data: {} }
      },
      paths,
      url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990',
      body: { cloud_id: 'cloud_401' },
    })
    assert.equal(authRes.res.status, 401)
    assert.equal(authRes.res.body.code, 'needs-omnimux')
    assert.equal(socialCalls, 0)

    let mediaAttempt = 0
    const partialRes = await importUrl({
      inspirationCatalog: () => ({
        getItem: async () => ({
          id: 'cloud_partial',
          type: 'image',
          content_shape: 'gallery',
          media_keys: ['/omnimux/inspiration/media/s1.jpg', '/omnimux/inspiration/media/s2.jpg'],
        }),
        fetchMedia: async () => {
          mediaAttempt += 1
          if (mediaAttempt === 1) return new Response(JPEG_BYTES, { status: 200 })
          throw new Error('slide 2 stream failed')
        },
      }),
      socialFetcher: async () => ({
        platform: 'tiktok',
        data: { text: 'metadata only after cloud rollback', title: 'Rollback Check' },
      }),
      paths,
      url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990',
      body: { cloud_id: 'cloud_partial' },
    })
    assert.equal(partialRes.res.status, 200)
    assert.equal(partialRes.res.body.media_degraded, true)
    assert.equal(existsSync(paths.imagesDir) ? readdirSync(paths.imagesDir).length : 0, 0)
  })

  it('resolves TikWM photo carousel images cleanly in fallbackResolveSocial', async () => {
    const resolved = await fallbackResolveSocial({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990',
      allowNetwork: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            title: 'TikWM Carousel',
            cover: 'https://p16-sign.tiktokcdn.com/cover.jpg',
            play: 'https://v16.tiktokcdn.com/bgm.mp3',
            images: [
              'https://p16-sign.tiktokcdn.com/slide1.jpg',
              'https://p16-sign.tiktokcdn.com/slide2.jpg',
              'https://p16-sign.tiktokcdn.com/slide3.jpg',
            ],
          },
        }),
      }),
    })
    assert.equal(resolved.platform, 'tiktok')
    assert.equal(resolved.data.video_url, '')
    assert.deepEqual(resolved.data.images, [
      'https://p16-sign.tiktokcdn.com/slide1.jpg',
      'https://p16-sign.tiktokcdn.com/slide2.jpg',
      'https://p16-sign.tiktokcdn.com/slide3.jpg',
    ])
  })

  it('imports TikTok /photo/ carousel when official TikTok CDN resolves to 198.18.x.x fake-IP proxy (#474)', async () => {
    const socialFetcher = createSocialFetcher({
      resolveSocialData: () => ({
        fetch: async ({ platform, capability }) => ({
          platform,
          capability,
          data: {
            data: {
              aweme_detail: {
                aweme_type: 150,
                desc: 'Beauty hacks carousel',
                author: { nickname: 'Sleepy', unique_id: 'sleepy.aii' },
                video: {
                  cover: { url_list: ['https://p16-common-sign.tiktokcdn-us.com/cover.jpeg'] },
                },
                image_post_info: {
                  images: [
                    { display_image: { url_list: ['https://p16-common-sign.tiktokcdn-us.com/slide1.jpeg'] } },
                    { display_image: { url_list: ['https://p16-common-sign.tiktokcdn-us.com/slide2.jpeg'] } },
                  ],
                },
              },
            },
          },
        }),
      }),
    })

    const { res } = await importUrl({
      socialFetcher,
      paths,
      url: 'https://www.tiktok.com/@sleepy.aii/photo/7547008062398172471',
      resolver: async () => [{ address: '198.18.52.121', family: 4 }],
      fetcher: async () => ({ ok: true, status: 200, arrayBuffer: async () => JPEG_BYTES }),
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.data.content_shape, 'gallery')
    assert.equal(res.body.data.import_status, 'ready')
    assert.equal(res.body.data.media_items.length, 2)
    assert.equal(readdirSync(paths.imagesDir).length, 2)
  })

  it('still blocks unreviewed host resolving to 198.18.x.x during social import (#474)', async () => {
    const { res } = await importUrl({
      socialFetcher: async () => ({
        platform: 'tiktok',
        data: {
          title: 'Untrusted host test',
          cover_url: 'https://evil.example.com/cover.jpg',
          images: ['https://evil.example.com/slide1.jpg'],
        },
      }),
      paths,
      url: 'https://www.tiktok.com/@sleepy.aii/photo/7547008062398172472',
      resolver: async () => [{ address: '198.18.52.121', family: 4 }],
      fetcher: async () => ({ ok: true, status: 200, arrayBuffer: async () => JPEG_BYTES }),
    })

    assert.equal(res.status, 502)
    assert.match(String(res.body.error || ''), /拒绝下载本机\/内网地址/)
  })

  it('imports wechat-channels, douyin, xiaohongshu, kuaishou, bilibili and share copy via signed /api/research/v1/media (#1075)', async () => {
    const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00])
    for (const [input, expectedPlatform] of [
      ['https://weixin.qq.com/sph/AB6yttD4dj', 'wechat-channels'],
      ['分享给你这个视频号 https://weixin.qq.com/sph/XY9123abcd ！', 'wechat-channels'],
      ['https://www.kuaishou.com/short-video/3xabcde987654', 'kuaishou'],
      ['https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'bilibili'],
      ['https://www.douyin.com/video/7321234567890123456', 'douyin'],
      ['https://www.xiaohongshu.com/explore/66abcdef0123456789abcdef', 'xiaohongshu'],
    ]) {
      const seenFetch = []
      const socialFetcher = createSocialFetcher({
        resolveSocialData: () => ({
          async fetch({ platform, capability, url }) {
            seenFetch.push({ platform, capability, url })
            return {
              platform,
              capability,
              source: 'research-video',
              data: {
                platform,
                title: `测试 ${platform} 视频`,
                text: `正文 ${platform}`,
                cover_url: `https://omnimux.ai/api/research/v1/media?p=${platform}&t=image&s=cov`,
                download_url: `https://omnimux.ai/api/research/v1/media?p=${platform}&t=video&s=vid`,
                stream_url: `https://omnimux.ai/api/research/v1/media?p=${platform}&t=video&s=vid`,
              },
            }
          },
        }),
        fallback: async () => null,
      })

      const { res } = await importUrl({
        socialFetcher,
        paths,
        url: input,
        fetcher: async (target) => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => (String(target).includes('t=image') ? JPEG_BYTES : MP4_BYTES),
        }),
      })

      assert.equal(res.status, 200, input)
      assert.equal(res.body.data.import_status, 'ready', input)
      assert.equal(res.body.data.source_platform, expectedPlatform, input)
      assert.equal(seenFetch.length, 1, input)
      assert.equal(seenFetch[0].platform, expectedPlatform, input)
      assert.match(String(res.body.data.local_paths?.video || ''), /\.mp4$/)
      assert.match(String(res.body.data.local_paths?.cover || ''), /\.jpe?g$/)
    }
  })

  it('localizes cloud_id-only R2 video without source_url, deduplicates idempotently, and handles errors cleanly', async () => {
    const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00])
    let mediaFetches = 0
    const catalog = {
      getItem: async (id) => {
        if (String(id) === '2977') {
          return {
            id: 2977,
            type: 'video',
            title: 'R2 Hook Video',
            content: 'Sample app demo',
            source_platform: 'tiktok',
            source_url: '',
            category: 'digital',
            country_code: 'US',
            views: 120000,
            traffic_type: 'organic',
            tags: ['app', 'hook'],
            media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/2977/video.mp4'],
          }
        }
        return null
      },
      fetchMedia: async () => {
        mediaFetches += 1
        return new Response(MP4_BYTES, { status: 200, headers: { 'Content-Type': 'video/mp4' } })
      },
    }
    const store = createLocalStore({ paths })
    const dispatcher = createLocalInspirationDispatcher({
      resolver: offlineResolver,
      localStore: store,
      inspirationCatalog: () => catalog,
    })

    const first = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: 2977, auto_analyze: false, return_existing: true, tags: ['selected'] },
    })
    assert.equal(first.status, 200)
    assert.equal(first.body.data.cloud_id, '2977')
    assert.equal(first.body.data.source_url, '')
    assert.equal(first.body.data.category, 'digital')
    assert.equal(first.body.data.country_code, 'US')
    assert.equal(first.body.data.views, 120000)
    assert.equal(first.body.data.traffic_type, 'organic')
    assert.deepEqual(first.body.data.tags, ['selected', 'app', 'hook'])
    assert.equal(mediaFetches, 1)

    const resolved = resolveInspirationLocalVideo({ store, paths }, `@inspiration/${first.body.data.id}`)
    assert.ok(resolved?.path?.endsWith('.mp4'))

    const second = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: '2977', auto_analyze: false, return_existing: true },
    })
    assert.equal(second.status, 200)
    assert.equal(second.body.existing, true)
    assert.equal(second.body.data.id, first.body.data.id)
    assert.equal(mediaFetches, 1)

    const missing = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: 'missing_999', auto_analyze: false },
    })
    assert.equal(missing.status, 404)

    const invalidId = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: '../bad', auto_analyze: false },
    })
    assert.equal(invalidId.status, 400)
    assert.equal(invalidId.body.error, 'invalid cloud_id')

    const noCatalogDispatcher = createLocalInspirationDispatcher({
      resolver: offlineResolver,
      localStore: createLocalStore({ paths }),
      inspirationCatalog: () => undefined,
    })
    const unavailable = await noCatalogDispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: '2978', auto_analyze: false },
    })
    assert.equal(unavailable.status, 503)

    const authDispatcher = createLocalInspirationDispatcher({
      resolver: offlineResolver,
      localStore: createLocalStore({ paths }),
      inspirationCatalog: () => ({
        getItem: async () => { throw Object.assign(new Error('sign in required'), { code: 'needs-omnimux', status: 401 }) },
        fetchMedia: async () => new Response(MP4_BYTES, { status: 200 }),
      }),
    })
    const unauthorized = await authDispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { cloud_id: '2979', auto_analyze: false },
    })
    assert.equal(unauthorized.status, 401)
    assert.equal(unauthorized.body.code, 'needs-omnimux')
  })
})
