import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PLATFORM_HOST_DOMAINS,
  detectPlatformFromHost,
  detectPlatformFromUrl,
  extractBilibiliVideoId,
  extractDouyinVideoId,
  extractInstagramPost,
  extractInstagramShortcode,
  extractKuaishouVideoId,
  extractTikTokPost,
  extractTikTokVideoId,
  extractTweetId,
  extractUrlFromShareText,
  extractWeChatChannelsCode,
  extractXhsNoteId,
  extractYouTubeChannelId,
  extractYouTubeVideoId,
  hostMatchesDomain,
  isBilibiliShortUrl,
  isDouyinShortUrl,
  isKuaishouShortUrl,
  isTikTokShortUrl,
  isXhsShortUrl,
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
    assert.equal(detectPlatformFromUrl('https://weixin.qq.com/sph/AB6yttD4dj', { dialect: 'content' }), 'wechat-channels')
    assert.equal(detectPlatformFromUrl('https://mp.weixin.qq.com/s/abcdef123456', { dialect: 'content' }), '')
    assert.equal(detectPlatformFromUrl('https://xhslink.cn/o/abc123', { dialect: 'content' }), 'xiaohongshu')
    assert.equal(detectPlatformFromUrl('https://v.kuaishou.com/abc123', { dialect: 'content' }), 'kuaishou')
    assert.equal(detectPlatformFromUrl('https://www.chenzhongtech.com/fw/photo/3xabc123', { dialect: 'content' }), 'kuaishou')
    assert.equal(detectPlatformFromUrl('https://www.gifshow.com/short-video/3xabc123', { dialect: 'content' }), 'kuaishou')
    assert.equal(detectPlatformFromUrl('https://instagr.am/p/C1234567890/', { dialect: 'content' }), 'instagram')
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

    assert.equal(extractTweetId('https://x.com/i/web/status/1234567890123456789'), '1234567890123456789')
    assert.deepEqual(extractInstagramPost('https://instagr.am/reel/C1234567890/'), { type: 'reel', shortcode: 'C1234567890' })
    assert.equal(extractDouyinVideoId('https://www.douyin.com/user/MS4wLjABAAAA123?modal_id=7321234567890123456'), '7321234567890123456')
    assert.equal(extractXhsNoteId('https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4/64a1b2c3d4e5f6a7b8c9d0e1'), '64a1b2c3d4e5f6a7b8c9d0e1')
    assert.equal(extractXhsNoteId('https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4'), '')

    assert.equal(extractWeChatChannelsCode('https://weixin.qq.com/sph/AB6yttD4dj'), 'AB6yttD4dj')
    assert.equal(extractWeChatChannelsCode('https://mp.weixin.qq.com/sph/AB6yttD4dj'), '')
    assert.equal(extractWeChatChannelsCode('https://weixin.qq.com/other/AB6yttD4dj'), '')
    assert.equal(urlMatchesDomains('https://weixin.qq.com/sph/AB6yttD4dj', PLATFORM_HOST_DOMAINS['wechat-channels']), true)
    assert.equal(urlMatchesDomains('https://mp.weixin.qq.com/s/abcdef', PLATFORM_HOST_DOMAINS['wechat-channels']), false)

    assert.equal(extractKuaishouVideoId('https://www.kuaishou.com/short-video/3xabcde987654'), '3xabcde987654')
    assert.equal(extractKuaishouVideoId('https://www.chenzhongtech.com/fw/photo/3xabcde987654'), '3xabcde987654')
    assert.equal(extractKuaishouVideoId('https://www.gifshow.com/photo/3xabcde987654'), '3xabcde987654')
    assert.equal(isKuaishouShortUrl('https://v.kuaishou.com/aBc123'), true)
    assert.equal(isKuaishouShortUrl('https://www.kuaishou.com/f/X-abc123'), true)
    assert.equal(isKuaishouShortUrl('https://www.kuaishou.com/'), false)

    assert.deepEqual(extractBilibiliVideoId('https://www.bilibili.com/video/BV1xx411c7mD?p=2'), { id: 'BV1xx411c7mD', page: 2 })
    assert.deepEqual(extractBilibiliVideoId('https://www.bilibili.com/video/AV170001/'), { id: 'av170001', page: 1 })
    assert.equal(extractBilibiliVideoId('https://www.bilibili.com/video/BV1xx411c7mD?p=1000'), null)
    assert.equal(isBilibiliShortUrl('https://b23.tv/ab12CD'), true)
    assert.equal(isBilibiliShortUrl('https://b23.tv/'), false)

    assert.equal(isTikTokShortUrl('https://vt.tiktok.com/ZS2abc123/'), true)
    assert.equal(isTikTokShortUrl('https://vm.tiktok.com/ZM8abc123/'), true)
    assert.equal(isTikTokShortUrl('https://www.tiktok.com/t/ZT8abc123/'), true)
    assert.equal(isTikTokShortUrl('https://www.tiktok.com/@creator'), false)

    assert.equal(isDouyinShortUrl('https://v.douyin.com/iJabc123/'), true)
    assert.equal(isXhsShortUrl('https://xhslink.cn/o/abc123'), true)
    assert.equal(
      extractUrlFromShareText('5.38 复制打开抖音，看看作品 https://v.douyin.com/iJabc123/！'),
      'https://v.douyin.com/iJabc123/',
    )
    assert.equal(extractUrlFromShareText('https://weixin.qq.com/sph/AB6yttD4dj'), 'https://weixin.qq.com/sph/AB6yttD4dj')
    assert.equal(extractUrlFromShareText('@some_handle'), '@some_handle')
  })
})
