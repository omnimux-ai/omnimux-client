import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { rivalEmbedTarget, rivalEmbedUrl } from './rival-embed.js'

/** @param {string} platform @param {string} url */
const row = (platform, url) => ({ source_platform: platform, source_url: url })

describe('rivalEmbedTarget — 官方嵌入目标解析（#3542, #855）', () => {
  it('returns null for X/Twitter posts so the timeline renders native borderless cards', () => {
    assert.equal(rivalEmbedTarget(row('x', 'https://x.com/higgsfield_ai/status/2112335003086643577?s=20')), null)
    assert.equal(rivalEmbedTarget(row('twitter', 'https://mobile.twitter.com/a/status/42')), null)
    assert.equal(rivalEmbedTarget({ source_platform: 'x', id: 'ra_x:2112' }), null)
    assert.equal(
      rivalEmbedUrl(row('x', 'https://x.com/higgsfield_ai/status/2112335003086643577?s=20')),
      'https://platform.twitter.com/embed/Tweet.html?id=2112335003086643577',
      'detail modal URL resolution stays intact for fallback playback',
    )
  })

  it('property: every X/Twitter post variant returns null from rivalEmbedTarget', () => {
    const platformArb = fc.constantFrom('x', 'twitter', 'X', 'Twitter')
    const hostArb = fc.constantFrom('x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com')
    const statusPathArb = fc.constantFrom('status', 'statuses')
    const handleArb = fc.stringMatching(/^[A-Za-z0-9_]{1,15}$/)
    const idArb = fc.stringMatching(/^[1-9][0-9]{4,18}$/)
    const queryArb = fc.constantFrom('', '?s=20', '?t=abc&s=19')

    fc.assert(
      fc.property(platformArb, hostArb, statusPathArb, handleArb, idArb, queryArb, (platform, host, seg, handle, id, query) => {
        const directUrl = `https://${host}/${handle}/${seg}/${id}${query}`
        assert.equal(rivalEmbedTarget({ source_platform: platform, source_url: directUrl }), null)
        assert.equal(rivalEmbedTarget({ account: { platform }, url: directUrl, id: `ra_x:${id}` }), null)
        assert.equal(rivalEmbedTarget({ source_platform: platform, id: `ra_x:${id}` }), null)
      }),
      { seed: 20261212, numRuns: 100 },
    )
  })

  it('parses TikTok and YouTube into player embeds', () => {
    const tiktok = rivalEmbedTarget(row('tiktok', 'https://www.tiktok.com/@a/video/7698442056158465'))
    assert.equal(tiktok?.kind, 'player')
    assert.equal(tiktok?.id, '7698442056158465')
    const youtube = rivalEmbedTarget(row('youtube', 'https://youtu.be/abc123'))
    assert.equal(youtube?.kind, 'player')
    assert.equal(youtube?.id, 'abc123')
    assert.match(youtube?.url || '', /^https:\/\/www\.youtube\.com\/embed\/abc123\?rel=0$/)
  })

  it('parses an Instagram post/reel shortcode into a card embed', () => {
    const reel = rivalEmbedTarget(row('instagram', 'https://www.instagram.com/reel/CqX0YyYvZzZ/'))
    assert.equal(reel?.kind, 'card')
    assert.equal(reel?.id, 'CqX0YyYvZzZ')
    assert.match(reel?.url || '', /instagram\.com\/reel\/CqX0YyYvZzZ\/embed\/$/)
    const post = rivalEmbedTarget(row('instagram', 'https://www.instagram.com/p/CqX0YyYvZzZ/'))
    assert.equal(post?.id, 'CqX0YyYvZzZ')
  })

  it('returns null for platforms without an official embed', () => {
    assert.equal(rivalEmbedTarget(row('douyin', 'https://www.douyin.com/video/7300000000000000000')), null)
    assert.equal(rivalEmbedTarget(row('xiaohongshu', 'https://www.xiaohongshu.com/explore/abc')), null)
    assert.equal(rivalEmbedTarget(null), null)
  })

  it('returns null for a wrong host or a non-http scheme', () => {
    assert.equal(rivalEmbedTarget(row('x', 'https://evil.example/status/1')), null)
    assert.equal(rivalEmbedTarget(row('tiktok', 'file:///tmp/video.mp4')), null)
    assert.equal(rivalEmbedTarget(row('instagram', 'https://www.instagram.com/someone/')), null)
  })
})
