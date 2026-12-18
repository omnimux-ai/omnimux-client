import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { detectPlatformFromUrl, extractDomainSlug, getCanonicalItemKey, isSameSocialContent, normalizeUrl } from './url-normalizer.js'

describe('URL Normalizer & Canonical Key Extraction', () => {
  it('strips tracking query parameters', () => {
    const raw = 'https://www.tiktok.com/@user/video/7123456789012345678?utm_source=copy&is_from_webapp=1&sender_device=pc&fbclid=abc'
    const clean = normalizeUrl(raw)
    assert.equal(clean, 'https://www.tiktok.com/@user/video/7123456789012345678')
  })

  it('normalizes domain aliases for X/Twitter', () => {
    const raw1 = 'https://twitter.com/creator/status/1234567890?s=20'
    const raw2 = 'https://x.com/creator/status/1234567890'
    assert.equal(normalizeUrl(raw1), 'https://x.com/creator/status/1234567890')
    assert.equal(isSameSocialContent(raw1, raw2), true)
  })

  it('extracts canonical key from TikTok video URLs', () => {
    const urlA = 'https://www.tiktok.com/@userA/video/7234567890123456789?is_from_webapp=1'
    const urlB = 'https://m.tiktok.com/v/7234567890123456789.html'
    const keyA = getCanonicalItemKey(urlA)
    const keyB = getCanonicalItemKey(urlB)

    assert.equal(keyA.platform, 'tiktok')
    assert.equal(keyA.key, 'tiktok:video:7234567890123456789')
    assert.equal(keyB.key, 'tiktok:video:7234567890123456789')
    assert.equal(isSameSocialContent(urlA, urlB), true)
  })

  it('extracts canonical key from TikTok photo carousel, player, and share URLs', () => {
    const urlA = 'https://www.tiktok.com/@userA/video/7234567890123456789?is_from_webapp=1'
    const photoAt = 'https://www.tiktok.com/@kateestills/photo/7234567890123456789?is_from_webapp=1'
    const photoNoUser = 'https://www.tiktok.com/photo/7234567890123456789'
    const photoNoAt = 'https://www.tiktok.com/kateestills/photo/7234567890123456789'
    const playerUrl = 'https://www.tiktok.com/player/v1/7234567890123456789?autoplay=1'
    const shareUrl = 'https://www.tiktok.com/@kateestills?share_item_id=7234567890123456789'
    const spoofed = 'https://evil.example/tiktok.com/@kateestills/photo/7234567890123456789'

    assert.equal(getCanonicalItemKey(photoAt).key, 'tiktok:video:7234567890123456789')
    assert.equal(getCanonicalItemKey(photoNoUser).key, 'tiktok:video:7234567890123456789')
    assert.equal(getCanonicalItemKey(photoNoAt).key, 'tiktok:video:7234567890123456789')
    assert.equal(getCanonicalItemKey(playerUrl).key, 'tiktok:video:7234567890123456789')
    assert.equal(getCanonicalItemKey(shareUrl).key, 'tiktok:video:7234567890123456789')
    assert.notEqual(getCanonicalItemKey(spoofed).platform, 'tiktok')
    assert.equal(isSameSocialContent(photoAt, urlA), true)
    assert.equal(isSameSocialContent(photoNoAt, photoNoUser), true)
  })

  it('extracts canonical key from Instagram Reel/Post URLs', () => {
    const reelUrl = 'https://www.instagram.com/reel/C1234567890/?igsh=xyz123'
    const postUrl = 'https://www.instagram.com/p/C1234567890/'
    const keyReel = getCanonicalItemKey(reelUrl)
    const keyPost = getCanonicalItemKey(postUrl)

    assert.equal(keyReel.platform, 'instagram')
    assert.equal(keyReel.key, 'instagram:media:C1234567890')
    assert.equal(keyPost.key, 'instagram:media:C1234567890')
    assert.equal(isSameSocialContent(reelUrl, postUrl), true)
  })

  it('extracts canonical key from YouTube Video & Shorts URLs', () => {
    const watchUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share'
    const shortUrl = 'https://youtu.be/dQw4w9WgXcQ'
    const shortsUrl = 'https://www.youtube.com/shorts/dQw4w9WgXcQ'

    assert.equal(isSameSocialContent(watchUrl, shortUrl), true)
    assert.equal(isSameSocialContent(watchUrl, shortsUrl), true)
  })

  it('differentiates different videos on the same platform', () => {
    const video1 = 'https://www.tiktok.com/@user/video/7111111111111111111'
    const video2 = 'https://www.tiktok.com/@user/video/7222222222222222222'
    assert.equal(isSameSocialContent(video1, video2), false)
  })

  it('extracts canonical key and self-registers unknown platforms dynamically', () => {
    const vimeoUrl = 'https://vimeo.com/123456?utm_source=copy'
    const keyVimeo = getCanonicalItemKey(vimeoUrl)
    assert.equal(keyVimeo.platform, 'vimeo')
    assert.equal(keyVimeo.key, 'vimeo:url:https://vimeo.com/123456')

    // Threads is a known platform, so the structured post key wins over the
    // self-registered `threads:url:` fallback.
    const threadsUrl = 'https://threads.net/@zuck/post/Cx12345'
    const keyThreads = getCanonicalItemKey(threadsUrl)
    assert.equal(keyThreads.platform, 'threads')
    assert.equal(keyThreads.key, 'threads:post:Cx12345')

    const douyinUrl = 'https://v.douyin.com/iJabc12/'
    const keyDouyin = getCanonicalItemKey(douyinUrl)
    assert.equal(keyDouyin.platform, 'douyin')
    assert.equal(keyDouyin.key, 'douyin:url:https://v.douyin.com/iJabc12')

    const invalidKey = getCanonicalItemKey('not-a-valid-url')
    assert.equal(invalidKey.platform, 'unknown')
    assert.equal(invalidKey.key, 'url:not-a-valid-url')

    const emptyKey = getCanonicalItemKey('')
    assert.equal(emptyKey.platform, 'unknown')
    assert.equal(emptyKey.key, '')
  })

  it('handles subdomains with multi-part TLDs and edge cases correctly', () => {
    // Direct extractDomainSlug checks
    assert.equal(extractDomainSlug('v.weibo.com.cn'), 'weibo')
    assert.equal(extractDomainSlug('sub.domain.co.uk'), 'domain')
    assert.equal(extractDomainSlug('https://v.weibo.com.cn/video/123'), 'weibo')
    assert.equal(extractDomainSlug('https://m.weibo.cn'), 'weibo')
    assert.equal(extractDomainSlug('https://example.org'), 'example')
    assert.equal(extractDomainSlug('https://test.me'), 'test')
    assert.equal(extractDomainSlug('localhost'), 'localhost')
    assert.equal(extractDomainSlug(''), '')
    assert.equal(extractDomainSlug(null), '')

    // Single TLD with subdomains
    assert.equal(detectPlatformFromUrl('https://v.douyin.com/abc/'), 'douyin')
    assert.equal(detectPlatformFromUrl('https://www.bilibili.com/video/BV123'), 'bilibili')

    // Multi-part TLDs without subdomains
    assert.equal(detectPlatformFromUrl('https://weibo.com.cn/video/123'), 'weibo')
    assert.equal(detectPlatformFromUrl('https://bbc.co.uk/news'), 'bbc')

    // Multi-part TLDs WITH subdomains (e.g. v.weibo.com.cn, video.sohu.com.cn, news.bbc.co.uk)
    // Expected: extract the real brand domain slug (weibo, sohu, bbc) rather than subdomain prefix (v, video, news)
    assert.equal(detectPlatformFromUrl('https://v.weibo.com.cn/video/123'), 'weibo')
    assert.equal(detectPlatformFromUrl('https://video.sohu.com.cn/123'), 'sohu')
    assert.equal(detectPlatformFromUrl('https://news.bbc.co.uk/story'), 'bbc')
  })

  it('matches known platforms on the hostname, never on a substring (P2-1 regression)', () => {
    // Domains that merely end in a platform name used to be misread as that platform.
    for (const [url, expected] of [
      ['https://www.netflix.com/watch/1', 'netflix'],
      ['https://box.com/s/abc', 'box'],
      ['https://max.com/watch/1', 'max'],
      ['https://myfb.com/post/1', 'myfb'],
      ['https://tiktok.com.evil.com/@a/video/1', 'evil'],
      ['https://notyoutube.com/watch', 'notyoutube'],
      ['https://x.com.evil.net/a/status/1', 'evil'],
    ]) {
      const detected = detectPlatformFromUrl(url)
      assert.equal(detected, expected, `${url} must self-register as ${expected}`)
      assert.notEqual(detected, 'x')
    }
    assert.notEqual(detectPlatformFromUrl('https://www.netflix.com/watch/1'), 'x')
    assert.notEqual(detectPlatformFromUrl('https://box.com/x'), 'x')
    assert.notEqual(detectPlatformFromUrl('https://tiktok.com.evil.com/video/1'), 'tiktok')

    // A platform name inside the path or query is not a platform either.
    assert.equal(detectPlatformFromUrl('https://example.com/redirect?to=tiktok.com'), 'example')
    assert.equal(detectPlatformFromUrl('https://example.com/twitter.com/status/1'), 'example')
  })

  it('still recognizes platform domains and their subdomains', () => {
    for (const [url, expected] of [
      ['https://www.tiktok.com/@a/video/1', 'tiktok'],
      ['https://m.tiktok.com/v/1.html', 'tiktok'],
      ['https://vt.tiktok.com/abc/', 'tiktok'],
      ['https://x.com/a/status/1', 'x'],
      ['https://mobile.twitter.com/a/status/1', 'x'],
      ['https://youtu.be/abc', 'youtube'],
      ['https://www.youtube.com/watch?v=abc', 'youtube'],
      ['https://www.instagram.com/reel/C1/', 'instagram'],
      ['https://fb.watch/abc123/', 'facebook'],
      ['https://www.threads.net/@a/post/xyz', 'threads'],
      ['https://threads.com/t/xyz', 'threads'],
    ]) {
      assert.equal(detectPlatformFromUrl(url), expected, `${url} must resolve to ${expected}`)
    }
  })

  it('recognizes douyin and xiaohongshu hosts, including their short links', () => {
    for (const [url, expected] of [
      ['https://www.douyin.com/video/7321234567890123456', 'douyin'],
      ['https://www.douyin.com/user/MS4wLjABAAAA1234567890', 'douyin'],
      ['https://v.douyin.com/iJabc12/', 'douyin'],
      ['https://www.iesdouyin.com/share/video/7321234567890123456', 'douyin'],
      ['https://www.xiaohongshu.com/explore/66abcdef0123456789abcdef', 'xiaohongshu'],
      ['https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4', 'xiaohongshu'],
      ['https://xhslink.com/aBcDeF', 'xiaohongshu'],
    ]) {
      assert.equal(detectPlatformFromUrl(url), expected, `${url} must resolve to ${expected}`)
    }

    // Same dot-boundary rule as the other platform hosts: a suffix or a
    // platform name inside a foreign domain must not be misread.
    for (const [url, expected] of [
      ['https://notdouyin.com/video/1', 'notdouyin'],
      ['https://douyin.com.evil.com/video/1', 'evil'],
      ['https://xiaohongshu.com.evil.net/explore/1', 'evil'],
      ['https://xhslink.com.evil.com/abc', 'evil'],
    ]) {
      assert.equal(detectPlatformFromUrl(url), expected, `${url} must self-register as ${expected}`)
    }

    // Content keys keep the shared `(platform):url:` shape for self-registered
    // platforms; both new hosts resolve their platform instead of the raw slug.
    assert.equal(getCanonicalItemKey('https://www.xiaohongshu.com/explore/66abcdef0123456789abcdef').platform, 'xiaohongshu')
    assert.equal(getCanonicalItemKey('https://v.douyin.com/iJabc12/').platform, 'douyin')
    assert.equal(detectPlatformFromUrl('https://www.xiaohongshu.com/user/profile/abc?xsec_token=xyz'), 'xiaohongshu')
  })

  it('extracts canonical keys from Facebook video URLs', () => {
    const watchUrl = 'https://www.facebook.com/watch/?v=1234567890&ref=share'
    const mobileUrl = 'https://m.facebook.com/reel/1234567890/'
    const legacyUrl = 'https://www.facebook.com/creator/videos/1234567890'

    for (const candidate of [watchUrl, mobileUrl, legacyUrl]) {
      const key = getCanonicalItemKey(candidate)
      assert.equal(key.platform, 'facebook')
      assert.equal(key.key, 'facebook:video:1234567890')
    }
    assert.equal(isSameSocialContent(watchUrl, mobileUrl), true)
    assert.equal(isSameSocialContent(watchUrl, legacyUrl), true)
  })

  it('keeps the fb.watch short code as the canonical key', () => {
    const key = getCanonicalItemKey('https://fb.watch/AbCdEf123/')

    assert.equal(key.platform, 'facebook')
    assert.equal(key.key, 'facebook:video:AbCdEf123')
    assert.equal(key.canonicalUrl, 'https://fb.watch/AbCdEf123')
  })

  it('extracts canonical keys from Threads post URLs', () => {
    const netUrl = 'https://www.threads.net/@creator/post/CxYz12345?hl=zh'
    const comUrl = 'https://threads.com/t/CxYz12345'
    const keyNet = getCanonicalItemKey(netUrl)
    const keyCom = getCanonicalItemKey(comUrl)

    assert.equal(keyNet.platform, 'threads')
    assert.equal(keyNet.key, 'threads:post:CxYz12345')
    assert.equal(keyCom.key, 'threads:post:CxYz12345')
    assert.equal(isSameSocialContent(netUrl, comUrl), true)
  })

  it('self-registers unrecognized Facebook pages without a video identity', () => {
    const pageUrl = 'https://www.facebook.com/creatorpage/about'
    const key = getCanonicalItemKey(pageUrl)

    // No numeric video id -> no structured `facebook:video:` key. The page is
    // still a valid URL on a known host, so it self-registers as `facebook:url:`.
    assert.equal(key.platform, 'facebook')
    assert.ok(key.key.startsWith('facebook:url:'))
    assert.equal(isSameSocialContent(pageUrl, 'https://www.facebook.com/watch/?v=9876543210'), false)
  })

  it('extracts canonical keys from Douyin post URLs', () => {
    const pages = [
      'https://www.douyin.com/video/7126745726494825736',
      'https://www.douyin.com/note/7126745726494825736?previous_page=app_code_link',
      'https://www.douyin.com/share/video/7126745726494825736',
      'https://www.iesdouyin.com/share/video/7126745726494825736/?region=CN',
    ]

    for (const page of pages) {
      const key = getCanonicalItemKey(page)
      assert.equal(key.platform, 'douyin', page)
      assert.equal(key.key, 'douyin:video:7126745726494825736', page)
      assert.equal(key.canonicalUrl, 'https://www.douyin.com/video/7126745726494825736', page)
    }
    // query/hash 与分享页形态不影响去重。
    assert.equal(isSameSocialContent(
      'https://www.douyin.com/video/7126745726494825736?previous_page=web_code_link',
      'https://www.iesdouyin.com/share/video/7126745726494825736/#detail',
    ), true)

    // 短链没有作品 id，保持 url key。
    const shortKey = getCanonicalItemKey('https://v.douyin.com/iJabc12/')
    assert.equal(shortKey.key, 'douyin:url:https://v.douyin.com/iJabc12')

    // 伪装域名不能被识别成抖音作品 key。
    const spoofed = getCanonicalItemKey('https://notdouyin.com/video/7126745726494825736')
    assert.notEqual(spoofed.key, 'douyin:video:7126745726494825736')
  })

  it('extracts canonical keys from Xiaohongshu note URLs', () => {
    const noteId = '66abcdef0123456789abcdef'
    const pages = [
      `https://www.xiaohongshu.com/explore/${noteId}?xsec_token=ABtoken&xsec_source=pc_feed`,
      `https://www.xiaohongshu.com/discovery/item/${noteId}?source=webshare`,
      `https://www.xiaohongshu.com/item/${noteId}`,
    ]

    for (const page of pages) {
      const key = getCanonicalItemKey(page)
      assert.equal(key.platform, 'xiaohongshu', page)
      assert.equal(key.key, `xiaohongshu:note:${noteId}`, page)
      assert.equal(key.canonicalUrl, `https://www.xiaohongshu.com/explore/${noteId}`, page)
    }
    // xsec_token 不同的同一条笔记是同一内容。
    assert.equal(isSameSocialContent(pages[0], pages[1]), true)

    // 短链没有笔记 id，保持 url key。
    const shortKey = getCanonicalItemKey('https://xhslink.com/a/abcDEF')
    assert.equal(shortKey.key, 'xiaohongshu:url:https://xhslink.com/a/abcDEF')

    const spoofed = getCanonicalItemKey(`https://xiaohongshu.com.evil.net/explore/${noteId}`)
    assert.notEqual(spoofed.key, `xiaohongshu:note:${noteId}`)
  })

  it('extracts structured canonical keys for WeChat Channels, Kuaishou, Bilibili, Douyin modal_id, XHS profile notes, instagr.am, and X web status', () => {
    const wx = getCanonicalItemKey('https://weixin.qq.com/sph/AB6yttD4dj')
    assert.equal(wx.platform, 'wechat-channels')
    assert.equal(wx.key, 'wechat-channels:video:AB6yttD4dj')
    assert.equal(wx.canonicalUrl, 'https://weixin.qq.com/sph/AB6yttD4dj')

    const ks1 = getCanonicalItemKey('https://www.kuaishou.com/short-video/3xabcde987654')
    const ks2 = getCanonicalItemKey('https://www.chenzhongtech.com/fw/photo/3xabcde987654')
    assert.equal(ks1.platform, 'kuaishou')
    assert.equal(ks1.key, 'kuaishou:video:3xabcde987654')
    assert.equal(ks2.key, 'kuaishou:video:3xabcde987654')

    const biliP1 = getCanonicalItemKey('https://www.bilibili.com/video/BV1xx411c7mD?utm_source=copy')
    const biliP2 = getCanonicalItemKey('https://www.bilibili.com/video/BV1xx411c7mD?p=2')
    const biliAv = getCanonicalItemKey('https://www.bilibili.com/video/AV170001/')
    assert.equal(biliP1.platform, 'bilibili')
    assert.equal(biliP1.key, 'bilibili:video:BV1xx411c7mD')
    assert.equal(biliP2.key, 'bilibili:video:BV1xx411c7mD:p2')
    assert.equal(biliP2.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD?p=2')
    assert.equal(biliAv.key, 'bilibili:video:av170001')

    const dyModal = getCanonicalItemKey('https://www.douyin.com/user/MS4wLjABAAAA123?modal_id=7126745726494825736')
    assert.equal(dyModal.platform, 'douyin')
    assert.equal(dyModal.key, 'douyin:video:7126745726494825736')

    const xhsProfileNote = getCanonicalItemKey('https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4/66abcdef0123456789abcdef?xsec_token=tok')
    assert.equal(xhsProfileNote.platform, 'xiaohongshu')
    assert.equal(xhsProfileNote.key, 'xiaohongshu:note:66abcdef0123456789abcdef')

    const igShort = getCanonicalItemKey('https://instagr.am/reel/C1234567890/')
    assert.equal(igShort.platform, 'instagram')
    assert.equal(igShort.key, 'instagram:media:C1234567890')

    const xWeb = getCanonicalItemKey('https://x.com/i/web/status/1234567890123456789')
    assert.equal(xWeb.platform, 'x')
    assert.equal(xWeb.key, 'x:tweet:1234567890123456789')

    assert.notEqual(detectPlatformFromUrl('https://mp.weixin.qq.com/s/abcdef123456'), 'wechat-channels')
  })
})
