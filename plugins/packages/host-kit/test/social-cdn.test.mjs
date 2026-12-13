import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES,
  TIKTOK_SHOP_CDN_SUFFIXES,
  extractTikTokShopProductId,
  extractTikTokShopRegion,
  isReviewedSocialMediaCdnHost,
  isTikTokShopCdnHost,
  isTikTokShopProductUrl,
} from '../src/social-cdn.js'

describe('@omnimux/host-kit social-cdn', () => {
  it('keeps TIKTOK_SHOP_CDN_SUFFIXES as a strict subset of REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES', () => {
    assert.equal(REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES.length, 21)
    assert.equal(TIKTOK_SHOP_CDN_SUFFIXES.length, 7)
    for (const suffix of TIKTOK_SHOP_CDN_SUFFIXES) {
      assert.equal(
        REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES.includes(suffix),
        true,
        `${suffix} must remain in REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES`,
      )
    }
  })

  it('approves reviewed CDN hosts and rejects spoofed, private, malformed, or IP literal hosts', () => {
    for (const host of [
      'v16-webapp.tiktokcdn.com',
      'p16-sign-va.tiktokcdn.com.',
      'p19-oec-general-useast5.ttcdn-us.com',
      'scontent.cdninstagram.com',
      'video.twimg.com',
      'rr1---sn-x.googlevideo.com',
      'sns-webpic-qc.xhscdn.com',
      'media.omnimux.ai',
    ]) {
      assert.equal(isReviewedSocialMediaCdnHost(host), true, `${host} should be allowed`)
    }

    for (const host of [
      'p16-oec-general.ttcdn-us.com',
      'p16-oec-va.ibyteimg.com',
      'p16-sign-va.tiktokcdn.com.',
    ]) {
      assert.equal(isTikTokShopCdnHost(host), true, `${host} should be TikTok Shop CDN`)
    }
    assert.equal(isTikTokShopCdnHost('video.twimg.com'), false)

    for (const blocked of [
      'evil-tiktokcdn.com',
      'evil.ttcdn-us.com.attacker.com',
      'tiktokcdn.com.evil.com',
      '.tiktokcdn.com',
      'a..tiktokcdn.com',
      'p16.tiktokcdn.com..',
      '198.18.52.164',
      '127.0.0.1',
      '[::1]',
      '[tiktokcdn.com]',
      'cdn%25.tiktokcdn.com',
      'localhost',
      'example.com',
      '',
      null,
      undefined,
      123,
    ]) {
      assert.equal(isReviewedSocialMediaCdnHost(blocked), false, `${String(blocked)} must fail closed`)
      assert.equal(isTikTokShopCdnHost(blocked), false, `${String(blocked)} must fail closed`)
    }
  })

  it('parses TikTok Shop product URLs, slugged PDPs, IDs, and regions consistently', () => {
    const plainShopUrl = 'https://shop.tiktok.com/sg/pdp/1733226176534972037'
    const sluggedShopUrl = 'https://shop.tiktok.com/sg/pdp/mini-perfume-bottle/1733226176534972037?region=sg'
    const viewShopUrl = 'https://shop.tiktok.com/us/view/product/1732604036473983816?region=us'

    assert.equal(isTikTokShopProductUrl(plainShopUrl), true)
    assert.equal(isTikTokShopProductUrl(sluggedShopUrl), true)
    assert.equal(isTikTokShopProductUrl(viewShopUrl), true)
    assert.equal(isTikTokShopProductUrl('https://www.amazon.com/dp/B0'), false)
    assert.equal(isTikTokShopProductUrl('https://evilshop.tiktok.com.example/pdp/1733226176534972037'), false)

    assert.equal(extractTikTokShopProductId(plainShopUrl), '1733226176534972037')
    assert.equal(extractTikTokShopProductId(sluggedShopUrl), '1733226176534972037')
    assert.equal(extractTikTokShopProductId(viewShopUrl), '1732604036473983816')
    assert.equal(extractTikTokShopProductId('1733226176534972037'), '1733226176534972037')
    assert.equal(extractTikTokShopProductId('not-a-product'), '')

    assert.equal(extractTikTokShopRegion(plainShopUrl), 'SG')
    assert.equal(extractTikTokShopRegion(sluggedShopUrl), 'SG')
    assert.equal(extractTikTokShopRegion(viewShopUrl), 'US')
    assert.equal(extractTikTokShopRegion('https://shop.tiktok.com/view/product/1733226176534972037?region=gb'), 'GB')
    assert.equal(extractTikTokShopRegion('https://example.com/sg/other/123'), '')
  })
})
