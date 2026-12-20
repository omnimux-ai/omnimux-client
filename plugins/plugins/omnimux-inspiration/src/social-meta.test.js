import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import { parseSocialMeta, socialPayloadLayers } from './http-handlers.js'
import { fetchWebOgMetadata } from './scraper-fallback.js'

/** X / Twitter tweet envelope as returned by the OmniMux cloud tool. */
const X_TWEET_VIDEO = {
  text: '开场三秒反杀，这就是钩子',
  display_text: 'display text fallback',
  author: { name: '老王', screen_name: 'laowangbabababa', image: 'https://pbs.twimg.com/profile_images/a.jpg' },
  engagement: { likes: 1200, views: 98000, retweets: 34, replies: 12, bookmarks: 8 },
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
}

describe('parseSocialMeta — X / Twitter', () => {
  it('extracts the highest bitrate mp4 variant and the poster frame', () => {
    const meta = parseSocialMeta(X_TWEET_VIDEO)

    assert.equal(meta.video_url, 'https://video.twimg.com/amplify_video/1/vid/1280x720/high.mp4')
    assert.equal(meta.cover_url, 'https://pbs.twimg.com/amplify_video_thumb/1/img/cover.jpg')
    assert.equal(meta.text, '开场三秒反杀，这就是钩子')
    assert.equal(meta.title, '开场三秒反杀，这就是钩子')
    assert.equal(meta.author.name, '老王')
    assert.equal(meta.author.handle, 'laowangbabababa')
    assert.equal(meta.author.avatar, 'https://pbs.twimg.com/profile_images/a.jpg')
    assert.equal(meta.stats.likes, 1200)
    assert.equal(meta.stats.views, 98000)
    assert.equal(meta.stats.shares, 34)
    assert.equal(meta.stats.comments, 12)
    assert.equal(meta.stats.bookmarks, 8)
    assert.equal(meta.has_metadata, true)
  })

  it('falls back to entities.media[].video_info.variants[]', () => {
    const meta = parseSocialMeta({
      full_text: '实体降级路径',
      user: { name: 'Fallback Author', screen_name: 'fallback', profile_image_url: 'https://pbs.twimg.com/a.jpg' },
      entities: {
        media: [
          {
            media_url_https: 'https://pbs.twimg.com/media/photo.jpg',
            video_info: {
              variants: [
                { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/ext_tw_video/2/vid/640x360/mid.mp4' },
                { content_type: 'video/mp4', bitrate: 1280000, url: 'https://video.twimg.com/ext_tw_video/2/vid/720x720/hi.mp4' },
              ],
            },
          },
        ],
      },
    })

    assert.equal(meta.video_url, 'https://video.twimg.com/ext_tw_video/2/vid/720x720/hi.mp4')
    assert.equal(meta.cover_url, 'https://pbs.twimg.com/media/photo.jpg')
    assert.equal(meta.text, '实体降级路径')
    assert.equal(meta.author.name, 'Fallback Author')
    assert.equal(meta.author.handle, 'fallback')
  })

  it('keeps a photo-only tweet video-free but importable', () => {
    const meta = parseSocialMeta({
      text: '纯图文推文',
      entities: { media: [{ media_url_https: 'https://pbs.twimg.com/media/only-photo.jpg', type: 'photo' }] },
    })

    assert.equal(meta.video_url, '')
    assert.equal(meta.cover_url, 'https://pbs.twimg.com/media/only-photo.jpg')
    assert.equal(meta.has_metadata, true)
  })

  it('never promotes an unrelated url to the video stream', () => {
    const meta = parseSocialMeta({
      author: { name: 'spam', avatar: 'https://pbs.twimg.com/avatar.jpg' },
      tracker: 'https://t.co/pixel.gif',
      website: 'https://example.com/article',
      url: 'https://x.com/spam/status/1',
    })

    assert.equal(meta.video_url, '')
    assert.equal(meta.resolvedUrl, 'https://x.com/spam/status/1')
  })
})

describe('parseSocialMeta — Instagram', () => {
  it('reads the flat post shape (video_url / display_url / caption / owner)', () => {
    const meta = parseSocialMeta({
      video_url: 'https://scontent.cdninstagram.com/v/t16/abc.mp4?efg=1',
      display_url: 'https://scontent.cdninstagram.com/v/t51/cover.jpg',
      caption: { text: '三秒学会的妆容' },
      owner: { username: 'beautyqueen', full_name: '美妆女王', profile_pic_url: 'https://scontent/avatar.jpg' },
      like_count: 3200,
      comment_count: 88,
    })

    assert.equal(meta.video_url, 'https://scontent.cdninstagram.com/v/t16/abc.mp4?efg=1')
    assert.equal(meta.cover_url, 'https://scontent.cdninstagram.com/v/t51/cover.jpg')
    assert.equal(meta.text, '三秒学会的妆容')
    assert.equal(meta.author.name, '美妆女王')
    assert.equal(meta.author.handle, 'beautyqueen')
    assert.equal(meta.author.avatar, 'https://scontent/avatar.jpg')
    assert.equal(meta.stats.likes, 3200)
    assert.equal(meta.stats.comments, 88)
  })

  it('reads video_versions[] and image_versions2 candidates', () => {
    const meta = parseSocialMeta({
      video_versions: [{ url: 'https://scontent.cdninstagram.com/v/t16/xyz.mp4', width: 1080 }],
      image_versions2: { candidates: [{ url: 'https://scontent.cdninstagram.com/v/t51/candidate.jpg', width: 1080 }] },
      edge_media_to_caption: { edges: [{ node: { text: '边结构文案' } }] },
      user: { username: 'creator', full_name: '创作人' },
    })

    assert.equal(meta.video_url, 'https://scontent.cdninstagram.com/v/t16/xyz.mp4')
    assert.equal(meta.cover_url, 'https://scontent.cdninstagram.com/v/t51/candidate.jpg')
    assert.equal(meta.text, '边结构文案')
    assert.equal(meta.author.handle, 'creator')
  })

  it('picks the highest quality entry of a multi-entry video_versions[] ladder (regression)', () => {
    const meta = parseSocialMeta({
      video_versions: [
        { type: 101, width: 480, height: 852, url: 'https://scontent.cdninstagram.com/v/t50/low-480.mp4' },
        { type: 102, width: 720, height: 1280, url: 'https://scontent.cdninstagram.com/v/t50/mid-720.mp4' },
        { type: 103, width: 1080, height: 1920, url: 'https://scontent.cdninstagram.com/v/t50/high-1080.mp4' },
      ],
    })

    assert.equal(meta.video_url, 'https://scontent.cdninstagram.com/v/t50/high-1080.mp4')
  })

  it('falls back to the first usable video_versions[] entry when no ranking info exists', () => {
    const meta = parseSocialMeta({
      video_versions: [
        { url: 'https://scontent.cdninstagram.com/v/t50/first.mp4' },
        { url: 'https://scontent.cdninstagram.com/v/t50/second.mp4' },
      ],
    })

    assert.equal(meta.video_url, 'https://scontent.cdninstagram.com/v/t50/first.mp4')
  })

  it('degrades a photo post to metadata only', () => {
    const meta = parseSocialMeta({
      display_url: 'https://scontent.cdninstagram.com/v/t51/photo.jpg',
      caption: { text: '图文帖' },
    })

    assert.equal(meta.video_url, '')
    assert.equal(meta.cover_url, 'https://scontent.cdninstagram.com/v/t51/photo.jpg')
    assert.equal(meta.has_metadata, true)
  })
})

describe('parseSocialMeta — YouTube', () => {
  it('picks the best usable mp4 from formats[] / adaptive_formats[]', () => {
    const meta = parseSocialMeta({
      title: 'How to hook in 3 seconds',
      author: 'Creator Channel',
      lengthSeconds: 42,
      upload_date: '20240115',
      thumbnails: [
        { url: 'https://i.ytimg.com/vi/abc/default.jpg' },
        { url: 'https://i.ytimg.com/vi/abc/maxresdefault.jpg' },
      ],
      formats: [
        { mimeType: 'video/mp4; codecs="avc1"', url: 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=18', height: 360 },
        { mimeType: 'video/webm', url: 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=43', height: 720 },
      ],
      adaptive_formats: [
        { mimeType: 'video/mp4; codecs="avc1"', url: 'https://rr2---sn-x.googlevideo.com/videoplayback?itag=137', height: 1080 },
      ],
    })

    assert.equal(meta.video_url, 'https://rr2---sn-x.googlevideo.com/videoplayback?itag=137')
    assert.equal(meta.cover_url, 'https://i.ytimg.com/vi/abc/maxresdefault.jpg')
    assert.equal(meta.title, 'How to hook in 3 seconds')
    assert.equal(meta.author.name, 'Creator Channel')
    assert.equal(meta.duration, 42)
    assert.equal(meta.published_at, '2024-01-15T00:00:00.000Z')
  })

  it('skips signatureCipher entries and degrades instead of guessing', () => {
    const meta = parseSocialMeta({
      title: 'Protected stream',
      formats: [
        { mimeType: 'video/mp4', signatureCipher: 's=abc&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback' },
        { mimeType: 'video/mp4', cipher: 's=def&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback' },
      ],
      thumbnail_url: 'https://i.ytimg.com/vi/protected/hqdefault.jpg',
    })

    assert.equal(meta.video_url, '')
    assert.equal(meta.cover_url, 'https://i.ytimg.com/vi/protected/hqdefault.jpg')
    assert.equal(meta.has_metadata, true)
  })

  it('does not mistake the watch page url for a video stream', () => {
    const meta = parseSocialMeta({ title: 'Page only', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })

    assert.equal(meta.video_url, '')
    assert.equal(meta.resolvedUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  })
})

describe('parseSocialMeta — bounded unwrap and TikTok compatibility', () => {
  it('unwraps the known gateway containers one level', () => {
    const cases = [
      { data: { items: [{ video_url: 'https://cdn.example.com/a.mp4' }] } },
      { items: [{ video_url: 'https://cdn.example.com/a.mp4' }] },
      { data: { items: [{ video: { play_addr: { url_list: ['https://cdn.example.com/a.mp4'] } } }] } },
      { result: { video_url: 'https://cdn.example.com/a.mp4' } },
      { aweme_detail: { video: { play_addr: { url_list: ['https://cdn.example.com/a.mp4'] } } } },
      { item_list: [{ video_url: 'https://cdn.example.com/a.mp4' }] },
    ]

    for (const payload of cases) {
      assert.equal(parseSocialMeta(payload).video_url, 'https://cdn.example.com/a.mp4')
    }
  })

  it('keeps the flat TikTok shape working', () => {
    const meta = parseSocialMeta({
      title: 'TikTok 爆款',
      desc: 'TikTok 爆款文案',
      cover_url: 'https://p16-sign.tiktokcdn.com/cover.jpg',
      video_url: 'https://v16-webapp.tiktokcdn.com/video.mp4',
      author: { name: 'TikToker', handle: 'tiktoker' },
      stats: { likes: 50000, comments: 1200 },
      video_duration: 18,
    })

    assert.equal(meta.video_url, 'https://v16-webapp.tiktokcdn.com/video.mp4')
    assert.equal(meta.cover_url, 'https://p16-sign.tiktokcdn.com/cover.jpg')
    assert.equal(meta.text, 'TikTok 爆款文案')
    assert.equal(meta.duration, 18)
    assert.equal(meta.author.name, 'TikToker')
    assert.equal(meta.stats.likes, 50000)
  })

  it('parses TikTok image_post_info carousel, skips HEIC in favor of JPEG, suppresses BGM audio, and maps statistics', () => {
    const meta = parseSocialMeta({
      data: {
        aweme_detail: {
          aweme_type: 150,
          desc: 'Relationship Mindset Shift slides',
          author: { nickname: 'Kate', unique_id: 'kateestills' },
          statistics: { digg_count: 12400, comment_count: 340, share_count: 890, play_count: 91000, collect_count: 520 },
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
    })

    assert.equal(meta.video_url, '')
    assert.deepEqual(meta.images, [
      'https://p16-sign.tiktokcdn.com/slide1.jpeg',
      'https://p16-sign.tiktokcdn.com/slide2.jpeg',
    ])
    assert.deepEqual(meta.media_items, [
      { type: 'image', url: 'https://p16-sign.tiktokcdn.com/slide1.jpeg' },
      { type: 'image', url: 'https://p16-sign.tiktokcdn.com/slide2.jpeg' },
    ])
    assert.equal(meta.cover_url, 'https://p16-sign.tiktokcdn.com/cover.jpeg')
    assert.equal(meta.stats.likes, 12400)
    assert.equal(meta.stats.bookmarks, 520)
  })

  it('reports an empty envelope as content-free', () => {
    const meta = parseSocialMeta({})

    assert.equal(meta.has_metadata, false)
    assert.equal(meta.video_url, '')
    assert.equal(socialPayloadLayers({}).length, 1)
  })

  it('reports the hub empty sentinel as content-free (P0-1 regression)', () => {
    // `pickSocialPayload` answers `{ text: null }` when the hub has no content.
    for (const sentinel of [{ text: null }, { text: null, video_url: null }, { title: '', text: null }]) {
      const meta = parseSocialMeta(sentinel)
      assert.equal(meta.has_metadata, false, `${JSON.stringify(sentinel)} must carry no metadata`)
      assert.equal(meta.video_url, '')
    }
  })

  it('unwraps the nested gateway containers one level (P2-4 regression)', () => {
    const cases = [
      { data: { result: { video_url: 'https://cdn.example.com/a.mp4' } } },
      { result: { data: { video_url: 'https://cdn.example.com/a.mp4' } } },
      { data: { items: [{ data: { video_url: 'https://cdn.example.com/a.mp4' } }] } },
      { data: { aweme_list: [{ video_url: 'https://cdn.example.com/a.mp4' }] } },
      { data: { contents: [{ video_url: 'https://cdn.example.com/a.mp4' }] } },
    ]

    for (const payload of cases) {
      assert.equal(
        parseSocialMeta(payload).video_url,
        'https://cdn.example.com/a.mp4',
        `${JSON.stringify(payload)} must resolve its direct link`,
      )
    }
    // Still bounded: a layer nested two fields deep is not searched.
    assert.equal(parseSocialMeta({ data: { result: { data: { video_url: 'https://cdn.example.com/a.mp4' } } } }).video_url, '')
  })

  it('reads image entries that are objects instead of strings (P2-5 regression)', () => {
    const meta = parseSocialMeta({
      text: '图文帖',
      images: [{ url: 'https://cdn.example.com/one.jpg' }, { src: 'https://cdn.example.com/two.jpg' }, 'https://cdn.example.com/three.jpg'],
    })

    assert.deepEqual(meta.images, [
      'https://cdn.example.com/one.jpg',
      'https://cdn.example.com/two.jpg',
      'https://cdn.example.com/three.jpg',
    ])
  })
})

describe('parseSocialMeta — download-target policy (P0-2 regression)', () => {
  const DIRECT_LINK_FIELDS = ['video_url', 'video', 'play_url', 'play', 'download_url', 'url']

  it('never produces a video_url for loopback, metadata, private or file targets', () => {
    const blocked = [
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
      'http://127.0.0.1:45120/omnimux/inspiration/local/items',
      'http://127.0.0.1:1234/a.webm',
      'http://10.0.0.5/a.mp4',
      'http://172.20.0.5/a.mp4',
      'http://192.168.1.5/a.mp4',
      'http://[::1]/a.mp4',
      'http://printer.local/a.mp4',
      'file:///etc/passwd',
    ]

    for (const field of DIRECT_LINK_FIELDS) {
      for (const target of blocked) {
        const meta = parseSocialMeta({ title: 'blocked', [field]: target })
        assert.equal(meta.video_url, '', `${field}=${target} must not become a download target`)
      }
    }
  })

  it('never produces a video_url for manifest or page containers', () => {
    for (const target of [
      'https://cdn.example.com/stream.m3u8',
      'https://cdn.example.com/manifest.mpd',
      'https://cdn.example.com/article.html',
      'https://cdn.example.com/article.htm',
      'https://cdn.example.com/stream.m3u8?token=abc',
    ]) {
      for (const field of DIRECT_LINK_FIELDS) {
        assert.equal(parseSocialMeta({ [field]: target }).video_url, '', `${field}=${target} must be rejected`)
      }
    }
  })

  it('keeps playable public direct links working', () => {
    for (const target of [
      'https://cdn.example.com/stream.mp4',
      'https://cdn.example.com/stream.mp4?token=abc',
      'https://v16-webapp.tiktokcdn.com/video.mp4',
      'https://rr1---sn-x.googlevideo.com/videoplayback?itag=18',
    ]) {
      assert.equal(parseSocialMeta({ video_url: target }).video_url, target)
    }
  })

  it('applies the same policy when the direct link hides behind a wrapper layer', () => {
    const meta = parseSocialMeta({ data: { items: [{ video_url: 'http://169.254.169.254/x.mp4' }] } })

    assert.equal(meta.video_url, '')
    assert.equal(meta.has_metadata, false)
  })
})

describe('parseSocialMeta — has_metadata counts content only (P2-A regression)', () => {
  it('treats an envelope of attached metadata alone as content-free', () => {
    const attachedOnly = [
      { author: { id: '123' } },
      { stats: { likes: 0, comments: 0, shares: 0, views: 0 } },
      { duration: 0 },
      { create_time: 0 },
      { author: { name: '只有作者' }, stats: { likes: 5 }, duration: 12, create_time: 1700000000 },
    ]

    for (const payload of attachedOnly) {
      const meta = parseSocialMeta(payload)
      assert.equal(
        meta.has_metadata,
        false,
        `${JSON.stringify(payload)} must not count as content: author/stats/duration/published_at are attached metadata`,
      )
      assert.equal(meta.video_url, '')
    }
  })

  it('still counts each substantive content field as content', () => {
    const substantive = [
      { title: '只有标题' },
      { text: '只有文案' },
      { display_text: '映射来源的文案' },
      { cover_url: 'https://cdn.example.com/cover.jpg' },
      { images: ['https://cdn.example.com/one.jpg'] },
      { video_url: 'https://cdn.example.com/stream.mp4' },
    ]

    for (const payload of substantive) {
      assert.equal(
        parseSocialMeta(payload).has_metadata,
        true,
        `${JSON.stringify(payload)} carries content and must not be treated as empty`,
      )
    }
  })

  it('reports the resolved page url alone as content-free', () => {
    // A permalink is where the post lives, not what it contains: the point of
    // `has_metadata` is to decide whether the fallback resolver should still run.
    assert.equal(parseSocialMeta({ url: 'https://x.com/a/status/1' }).has_metadata, false)
  })
})

describe('parseSocialMeta — nested extraction layers stay inside the policy (P2-C regression)', () => {
  it('rejects a private address in every nested layer instead of returning it', () => {
    const nested = [
      { play_addr: { url_list: ['http://169.254.169.254/x.mp4'] } },
      { video: { play_addr: { url_list: ['http://169.254.169.254/x.mp4'] } } },
      { video_versions: [{ url: 'http://127.0.0.1:45120/x.mp4' }] },
      { media: { video: [{ variants: [{ content_type: 'video/mp4', url: 'http://10.0.0.5/x.mp4' }] }] } },
      { formats: [{ mimeType: 'video/mp4', url: 'http://169.254.169.254/x.mp4' }] },
      { entities: { media: [{ video_info: { variants: [{ content_type: 'video/mp4', url: 'http://192.168.1.9/x.mp4' }] } }] } },
      { data: { aweme_list: [{ play_addr: { url_list: ['http://169.254.169.254/x.mp4'] } }] } },
    ]

    for (const payload of nested) {
      const meta = parseSocialMeta(payload)
      assert.equal(meta.video_url, '', `${JSON.stringify(payload)} must not yield a private download target`)
      assert.equal(meta.has_metadata, false, `${JSON.stringify(payload)} carries no usable content`)
    }
  })

  it('keeps extension-less public CDN streams from the nested layers', () => {
    // TikTok `play_addr.url_list` and Instagram scontent links carry no file
    // extension, so the nested layers must NOT be subjected to the downloadability
    // rule — only the private/protocol refusal. Applying the whitelist here would
    // drop the main TikTok import path.
    const playUrl = 'https://v16-webapp.tiktokcdn.com/aweme/v1/play/?video_id=v0d00fg10000'
    const scontent = 'https://scontent.cdninstagram.com/o1/v/t2/f2/m86/abc'

    assert.equal(parseSocialMeta({ play_addr: { url_list: [playUrl] } }).video_url, playUrl)
    assert.equal(parseSocialMeta({ video: { play_addr: { url_list: [playUrl] } } }).video_url, playUrl)
    assert.equal(parseSocialMeta({ video_versions: [{ url: scontent }] }).video_url, scontent)
  })

  it('extracts X article metadata, profile_image_url_https avatar, and favicon_url', () => {
    const meta = parseSocialMeta({
      text: '',
      article: {
        title: 'The deep work routine that changed my life',
        preview_text: 'If you can spend 8 hours building someone else’s dream...',
        cover_url: 'https://pbs.twimg.com/media/article-cover.jpg',
      },
      author: {
        name: 'DAN KOE',
        handle: 'thedankoe',
        profile_image_url_https: 'https://pbs.twimg.com/profile_images/dankoe.jpg',
      },
      favicon_url: 'https://example.com/favicon.ico',
    }, { platform: 'x' })

    assert.equal(meta.content_shape, 'article')
    assert.equal(meta.title, 'The deep work routine that changed my life')
    assert.match(meta.excerpt, /8 hours/)
    assert.equal(meta.cover_url, 'https://pbs.twimg.com/media/article-cover.jpg')
    assert.equal(meta.author.avatar, 'https://pbs.twimg.com/profile_images/dankoe.jpg')
    assert.equal(meta.favicon_url, 'https://example.com/favicon.ico')
    assert.equal(meta.has_metadata, true)
  })

  it('unwraps nested X article_results.result payloads', () => {
    const meta = parseSocialMeta({
      data: {
        article_results: {
          result: {
            title: 'Agent Design Patterns',
            preview_text: 'How composable tools shape workflows.',
            cover_media: {
              media_info: { original_img_url: 'https://pbs.twimg.com/media/nested-cover.png' },
            },
          },
        },
        author: { name: 'Builder', profile_image_url_https: 'https://pbs.twimg.com/p/1.jpg' },
      },
    }, { platform: 'x' })

    assert.equal(meta.content_shape, 'article')
    assert.equal(meta.title, 'Agent Design Patterns')
    assert.equal(meta.excerpt, 'How composable tools shape workflows.')
    assert.equal(meta.cover_url, 'https://pbs.twimg.com/media/nested-cover.png')
    assert.equal(meta.author.avatar, 'https://pbs.twimg.com/p/1.jpg')
  })
})

describe('fetchWebOgMetadata', () => {
  it('parses OpenGraph tags and resolves relative icon links', async () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <meta property="og:title" content="Scaling Prompt Caching" />
          <meta property="og:description" content="Practical tricks for latency and cost." />
          <meta property="og:image" content="/assets/og.png" />
          <meta property="og:site_name" content="Engineering Notes" />
          <link rel="icon" href="/favicon-32.png" />
        </head>
        <body>Hello</body>
      </html>
    `
    const result = await fetchWebOgMetadata('https://notes.example.com/post/1', {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () => new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    })

    assert.ok(result)
    assert.equal(result.platform, 'web')
    assert.equal(result.capability, 'link')
    assert.equal(result.data.title, 'Scaling Prompt Caching')
    assert.equal(result.data.excerpt, 'Practical tricks for latency and cost.')
    assert.equal(result.data.cover_url, 'https://notes.example.com/assets/og.png')
    assert.equal(result.data.favicon_url, 'https://notes.example.com/favicon-32.png')
    assert.equal(result.data.author.name, 'Engineering Notes')
  })

  it('classifies substack articles as content_shape article', async () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Issue 42" />
        <meta property="og:description" content="Weekly essay" />
      </head></html>
    `
    const result = await fetchWebOgMetadata('https://writer.substack.com/p/issue-42', {
      resolver: async () => [{ address: '104.18.10.20', family: 4 }],
      fetchImpl: async () => new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    })

    assert.ok(result)
    assert.equal(result.platform, 'substack')
    assert.equal(result.capability, 'article')
    assert.equal(result.data.content_shape, 'article')
  })

  it('rejects private/loopback SSRF URLs and private DNS/redirects without fetching', async () => {
    let calls = 0
    const countingFetch = async () => {
      calls += 1
      return new Response('', { status: 200 })
    }

    assert.equal(await fetchWebOgMetadata('http://127.0.0.1/secret', { fetchImpl: countingFetch }), null)
    assert.equal(await fetchWebOgMetadata('http://169.254.169.254/latest/meta-data/', { fetchImpl: countingFetch }), null)
    assert.equal(await fetchWebOgMetadata('https://internal.example.com/a', {
      resolver: async () => [{ address: '10.0.0.1', family: 4 }],
      fetchImpl: countingFetch,
    }), null)
    assert.equal(calls, 0)

    let redirectCalls = 0
    const redirectResult = await fetchWebOgMetadata('https://public.example.com/start', {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () => {
        redirectCalls += 1
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/admin' },
        })
      },
    })
    assert.equal(redirectResult, null)
    assert.equal(redirectCalls, 1)
  })

  it('pins validated DNS IP into socket lookup via requestImpl to defeat DNS rebinding (issue #610)', async () => {
    let resolverCalls = 0
    const seen = []
    const html = '<html><head><meta property="og:title" content="Pinned OG" /></head></html>'
    const requestImpl = (parsedUrl, reqOpts, onResponse) => {
      const req = new EventEmitter()
      req.destroy = () => req
      req.end = () => {
        seen.push({ parsedUrl, reqOpts })
        const res = new PassThrough()
        res.statusCode = 200
        res.headers = { 'content-type': 'text/html; charset=utf-8' }
        onResponse(res)
        res.end(html)
      }
      return req
    }

    const result = await fetchWebOgMetadata('https://notes.example.com/post/pinned', {
      resolver: async () => {
        resolverCalls += 1
        return resolverCalls === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]
      },
      requestImpl,
    })

    assert.ok(result)
    assert.equal(result.data.title, 'Pinned OG')
    assert.equal(resolverCalls, 1)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].reqOpts.agent, false)
    assert.equal(seen[0].reqOpts.servername, 'notes.example.com')

    const pinnedSingle = await new Promise((resolve, reject) => {
      seen[0].reqOpts.lookup('notes.example.com', {}, (err, address, family) => (
        err ? reject(err) : resolve({ address, family })
      ))
    })
    assert.deepEqual(pinnedSingle, { address: '93.184.216.34', family: 4 })

    const pinnedAll = await new Promise((resolve, reject) => {
      seen[0].reqOpts.lookup('notes.example.com', { all: true }, (err, list) => (
        err ? reject(err) : resolve(list)
      ))
    })
    assert.deepEqual(pinnedAll, [{ address: '93.184.216.34', family: 4 }])

    const familyMismatchErr = await new Promise((resolve) => {
      seen[0].reqOpts.lookup('notes.example.com', { family: 6 }, (err) => resolve(err))
    })
    assert.equal(familyMismatchErr?.code, 'ENOTFOUND')
  })

  it('strips sensitive headers on cross-origin redirect in fetchWebOgMetadata (issue #610)', async () => {
    const seenHeaders = []
    const requestImpl = (parsedUrl, reqOpts, onResponse) => {
      const req = new EventEmitter()
      req.destroy = () => req
      req.end = () => {
        seenHeaders.push({ host: parsedUrl.hostname, headers: reqOpts.headers })
        const res = new PassThrough()
        if (parsedUrl.hostname === 'origin.example.com') {
          res.statusCode = 302
          res.headers = { location: 'https://other.example.net/article' }
          onResponse(res)
          res.end()
          return
        }
        res.statusCode = 200
        res.headers = { 'content-type': 'text/html' }
        onResponse(res)
        res.end('<html><head><meta property="og:title" content="Cross Origin OK" /></head></html>')
      }
      return req
    }

    const result = await fetchWebOgMetadata('https://origin.example.com/start', {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl,
      headers: {
        Authorization: 'Bearer og-secret',
        Cookie: 'sid=xyz',
        'X-Api-Key': 'api-123',
        'X-Trace': 'keep-me',
      },
    })

    assert.ok(result)
    assert.equal(result.data.title, 'Cross Origin OK')
    assert.equal(seenHeaders.length, 2)
    assert.equal(seenHeaders[0].headers.Authorization, 'Bearer og-secret')
    assert.equal(seenHeaders[0].headers.Cookie, 'sid=xyz')
    assert.equal(seenHeaders[0].headers['X-Api-Key'], 'api-123')
    assert.equal(seenHeaders[1].headers.Authorization, undefined)
    assert.equal(seenHeaders[1].headers.Cookie, undefined)
    assert.equal(seenHeaders[1].headers['X-Api-Key'], undefined)
    assert.equal(seenHeaders[1].headers['X-Trace'], 'keep-me')
  })

  it('accepts signed /api/research/v1/media video streams while rejecting t=image or private targets (#1075)', () => {
    const valid = parseSocialMeta({
      title: '视频号测试',
      cover_url: 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=image&s=cov',
      download_url: 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=vid',
    })
    assert.equal(valid.video_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=vid')
    assert.equal(valid.cover_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=image&s=cov')

    const imageOnly = parseSocialMeta({
      download_url: 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=image&s=cov',
    })
    assert.equal(imageOnly.video_url, '')

    const ssrf = parseSocialMeta({
      download_url: 'http://127.0.0.1/api/research/v1/media?p=wechat_channels&t=video&s=vid',
    })
    assert.equal(ssrf.video_url, '')
  })
})
