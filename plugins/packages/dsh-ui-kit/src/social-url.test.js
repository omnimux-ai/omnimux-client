import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PLATFORM_HOST_DOMAINS,
  detectPlatformFromHost,
  detectPlatformFromUrl,
  extractDouyinVideoId,
  extractInstagramPost,
  extractInstagramShortcode,
  extractTikTokPost,
  extractTikTokVideoId,
  extractTweetId,
  extractXhsNoteId,
  extractYouTubeChannelId,
  extractYouTubeVideoId,
  hostMatchesDomain,
  normalizeSocialHostname,
  synthesizedPostUrl,
  toContentPlatformId,
  toSocialPlatformId,
  toWorkflowPlatformId,
  urlMatchesDomains,
} from './social-platforms.js'

describe('dsh-ui-kit/social-platforms dialect converters & URL extractors', () => {
  it('converts between social, content, and workflow dialects explicitly without silent drift', () => {
    assert.equal(toSocialPlatformId('xiaohongshu'), 'xhs')
    assert.equal(toSocialPlatformId('rednote'), 'xhs')
    assert.equal(toSocialPlatformId('wechat_channels'), 'wechat-channels')
    assert.equal(toSocialPlatformId('twitter'), 'x')

    assert.equal(toContentPlatformId('xhs'), 'xiaohongshu')
    assert.equal(toContentPlatformId('twitter'), 'x')
    assert.equal(toContentPlatformId('wechat_channels'), 'wechat-channels')
    assert.equal(toContentPlatformId('threads'), 'threads')

    assert.equal(toWorkflowPlatformId('xhs'), 'xiaohongshu')
    assert.equal(toWorkflowPlatformId('wechat-channels'), 'wechat_channels')
    assert.equal(toWorkflowPlatformId('twitter'), 'x')
    assert.equal(toWorkflowPlatformId(null), '')
  })

  it('enforces dot-boundary hostname matching and rejects substring spoofs', () => {
    assert.ok(Array.isArray(PLATFORM_HOST_DOMAINS.douyin))
    assert.equal(normalizeSocialHostname('https://www.TikTok.com./@a/video/1'), 'www.tiktok.com')
    assert.equal(normalizeSocialHostname('.tiktok.com'), '')
    assert.equal(normalizeSocialHostname('a..tiktok.com'), '')
    assert.equal(normalizeSocialHostname('ftp://tiktok.com/a'), '')

    assert.equal(hostMatchesDomain('v.douyin.com', 'douyin.com'), true)
    assert.equal(hostMatchesDomain('evil-tiktok.com', 'tiktok.com'), false)
    assert.equal(hostMatchesDomain('tiktok.com.evil.com', 'tiktok.com'), false)
    assert.equal(hostMatchesDomain('netflix.com', 'x.com'), false)

    assert.equal(urlMatchesDomains('https://mobile.twitter.com/u/status/1', ['x.com', 'twitter.com']), true)
    assert.equal(urlMatchesDomains('https://netflix.com/watch/1', ['x.com', 'twitter.com']), false)
    assert.equal(urlMatchesDomains('file:///tiktok.com/video/1', ['tiktok.com']), false)

    assert.equal(detectPlatformFromHost('iesdouyin.com', { dialect: 'content' }), 'douyin')
    assert.equal(detectPlatformFromUrl('https://www.xiaohongshu.com/explore/abc', { dialect: 'social' }), 'xhs')
    assert.equal(detectPlatformFromUrl('https://www.xiaohongshu.com/explore/abc', { dialect: 'content' }), 'xiaohongshu')
    assert.equal(detectPlatformFromUrl('https://channels.weixin.qq.com/web/pages/feed', { dialect: 'workflow' }), 'wechat_channels')
    assert.equal(detectPlatformFromUrl('https://netflix.com/watch/1', { dialect: 'content' }), '')
    assert.equal(detectPlatformFromUrl('www.bilibili.com/video/BV1xx', { dialect: 'content', allowSchemeless: true }), 'bilibili')
  })

  it('extracts post, tweet, video, and channel IDs accurately with strict host bounds', () => {
    assert.deepEqual(
      extractTikTokPost('https://www.tiktok.com/@user/photo/7555186216296008990?is_from_webapp=1', { minDigits: 15 }),
      { id: '7555186216296008990', kind: 'photo' },
    )
    assert.equal(extractTikTokVideoId('https://www.tiktok.com/player/v1/7555186216296008990?autoplay=1'), '7555186216296008990')
    assert.equal(extractTikTokVideoId('https://www.tiktok.com/@u?share_item_id=7555186216296008990'), '7555186216296008990')
    assert.equal(extractTikTokVideoId('https://evil.example/tiktok.com/@u/video/7555186216296008990'), '')
    assert.equal(extractTikTokVideoId('7123456', { allowBareId: true }), '7123456')

    assert.equal(extractTweetId('https://twitter.com/u/statuses/1234567890123456789'), '1234567890123456789')
    assert.equal(extractTweetId('https://netflix.com/u/status/1234567890123456789'), '')

    assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://evil-youtube.com/watch?v=dQw4w9WgXcQ'), '')

    assert.equal(extractYouTubeChannelId('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ'), 'UCBJycsmduvYEL83R_U4JriQ')
    assert.equal(extractYouTubeChannelId('https://www.youtube.com/c/mkbhd'), '@mkbhd')
    assert.equal(extractYouTubeChannelId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '')

    assert.deepEqual(extractInstagramPost('https://www.instagram.com/reels/C1234567890/'), { type: 'reels', shortcode: 'C1234567890' })
    assert.equal(extractInstagramShortcode('https://www.instagram.com/tv/C1234567890/'), 'C1234567890')

    assert.equal(extractDouyinVideoId('https://www.iesdouyin.com/share/video/7123456789012345678/'), '7123456789012345678')
    assert.equal(extractXhsNoteId('https://www.xiaohongshu.com/discovery/item/64a1b2c3d4e5f6a7b8c9d0e1'), '64a1b2c3d4e5f6a7b8c9d0e1')

    assert.equal(synthesizedPostUrl('xhs', '12345'), '')
    assert.equal(synthesizedPostUrl('twitter', '2094156823020323038'), 'https://x.com/i/status/2094156823020323038')
    assert.equal(synthesizedPostUrl('instagram', '123456789'), '')
    assert.equal(synthesizedPostUrl('instagram', 'CqX0YyYvZzZ'), 'https://www.instagram.com/p/CqX0YyYvZzZ')
  })
})
