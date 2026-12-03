import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SUPPORTED_PLATFORMS } from '../../constants.js'
import { parseBilibiliPayloads } from './bilibili.js'
import { createPlatformAnalyticsCollector, normalizeTimestampMs, parseHumanCount } from './common.js'
import { parseDouyinPayloads } from './douyin.js'
import { parseFacebookPayloads } from './facebook.js'
import { parseInstagramPayloads } from './instagram.js'
import { parseKuaishouPayloads } from './kuaishou.js'
import { createAnalyticsCollectorRegistry } from './registry.js'
import { parseTikTokPayloads } from './tiktok.js'
import { parseWechatChannelsPayloads } from './wechat-channels.js'
import { parseXPayloads } from './x.js'
import { parseXhsPayloads } from './xhs.js'
import { parseYouTubePayloads } from './youtube.js'

describe('Localized metric parsing & clean-room CDP collector lifecycle', () => {
  it('parses human counts (Chinese 万/亿 & Western k/m/b) and keeps null for blanks', () => {
    assert.equal(parseHumanCount('1.2万'), 12_000)
    assert.equal(parseHumanCount('42K views'), 42_000)
    assert.equal(parseHumanCount('1.15K'), 1_150)
    assert.equal(parseHumanCount('1.2万粉丝'), 12_000)
    assert.equal(parseHumanCount('2.5w'), 25_000)
    assert.equal(parseHumanCount('1.1亿'), 110_000_000)
    assert.equal(parseHumanCount('3.4k'), 3_400)
    assert.equal(parseHumanCount('1.5M'), 1_500_000)
    assert.equal(parseHumanCount('1,234'), 1234)
    assert.equal(parseHumanCount(0), 0)
    assert.equal(parseHumanCount('—'), null)
    assert.equal(parseHumanCount(''), null)
    assert.equal(parseHumanCount(null), null)

    assert.equal(normalizeTimestampMs(1700000000), 1700000000000)
    assert.equal(normalizeTimestampMs('2026-12-01T12:00:00Z'), Date.parse('2026-12-01T12:00:00Z'))
  })

  it('registers all 10 platforms cleanly and maps legacy platform aliases', () => {
    const registry = createAnalyticsCollectorRegistry()
    assert.deepEqual([...registry.listPlatforms()].sort(), [...SUPPORTED_PLATFORMS].sort())
    assert.equal(registry.get('twitter').platform, 'x')
    assert.equal(registry.get('xiaohongshu').platform, 'xhs')
    assert.equal(registry.get('shipinhao').platform, 'wechat-channels')
    assert.equal(registry.get('bili').platform, 'bilibili')
  })

  it('halts cleanly on CAPTCHA/login gates without bypass and always closes browser in finally', async () => {
    let stoppedProfile = 0
    let disposedCdp = 0
    let stoppedCapture = 0
    const collector = createPlatformAnalyticsCollector({
      platform: 'tiktok',
      waitAfterNavMs: 0,
      scrollSteps: 0,
      parseNetworkResponses: () => ({ items: [], profileStats: null }),
    })

    const res = await collector.collect({
      driver: {
        stopProfile: async () => { stoppedProfile += 1 },
      },
      account: { id: 'acc_1', platform: 'tiktok', handle: '@tester', profileId: 'prof_1' },
      profile: { id: 'prof_1' },
      headless: true,
      autoClose: true,
      cdpSession: {
        createNetworkCapture: () => ({
          start: async () => {},
          stop: async () => { stoppedCapture += 1; return [] },
        }),
        call: async () => ({}),
        evalMain: async () => ({
          url: 'https://www.tiktok.com/login',
          title: 'Log in to TikTok',
          text: 'Please verify you are human to continue',
        }),
        dispose: async () => { disposedCdp += 1 },
      },
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, 'needs_human_auth')
    assert.equal(res.reasonCode, 'needs_human_auth')
    assert.equal(stoppedCapture >= 1, true)
    assert.equal(stoppedProfile, 1, 'headless auth gate must still stop background browser')
    assert.equal(disposedCdp, 0, 'caller-injected cdpSession is only disposed if owned')
  })
})

describe('All 10 platform clean-room payload parsers', () => {
  it('parses TikTok network & SSR payloads', () => {
    const out = parseTikTokPayloads([
      {
        json: {
          userInfo: { stats: { followerCount: 15400, followingCount: 120, heartCount: 82000, videoCount: 24 } },
          itemList: [
            {
              id: '741234567890123456',
              desc: 'Morning workflow',
              createTime: 1733011200,
              author: { uniqueId: 'creator_tt' },
              stats: { playCount: 9200, diggCount: 640, commentCount: 28, shareCount: 14, collectCount: 35 },
            },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 15400)
    assert.equal(out.items.length, 1)
    assert.equal(out.items[0].viewCount, 9200)
    assert.equal(out.items[0].url, 'https://www.tiktok.com/@creator_tt/video/741234567890123456')
  })

  it('parses X (Twitter) GraphQL payloads', () => {
    const out = parseXPayloads([
      {
        json: {
          user: { screen_name: 'tester_x', followers_count: 5200, friends_count: 310, favourites_count: 900, statuses_count: 140 },
          tweet: {
            rest_id: '1860000111222',
            core: { user_results: { result: { legacy: { screen_name: 'tester_x' } } } },
            views: { count: '4300' },
            legacy: {
              id_str: '1860000111222',
              full_text: 'Shipping local browser telemetry',
              created_at: 'Mon Dec 02 10:00:00 +0000 2026',
              favorite_count: 112,
              reply_count: 14,
              retweet_count: 19,
              bookmark_count: 22,
            },
          },
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 5200)
    assert.equal(out.items[0].viewCount, 4300)
    assert.equal(out.items[0].collectCount, 22)
  })

  it('parses YouTube ytInitialData & browse payloads', () => {
    const out = parseYouTubePayloads([
      {
        json: {
          header: { subscriberCountText: { simpleText: '1.2M' }, videoCountText: { simpleText: '85' } },
          contents: [
            { videoId: 'dQw4w9WgX11', title: { runs: [{ text: 'Studio Tips' }] }, viewCountText: { simpleText: '42K views' } },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 1_200_000)
    assert.equal(out.items[0].itemId, 'dQw4w9WgX11')
    assert.equal(out.items[0].viewCount, 42_000)
  })

  it('parses Instagram web_profile_info & media payloads', () => {
    const out = parseInstagramPayloads([
      {
        json: {
          data: {
            user: {
              edge_followed_by: { count: 9800 },
              edge_follow: { count: 210 },
              edge_owner_to_timeline_media: {
                count: 45,
                edges: [
                  {
                    node: {
                      shortcode: 'Cx9AbC123',
                      taken_at_timestamp: 1733011200,
                      is_video: true,
                      video_view_count: 6100,
                      edge_liked_by: { count: 480 },
                      edge_media_to_comment: { count: 16 },
                      edge_media_to_caption: { edges: [{ node: { text: 'Behind the scenes' } }] },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 9800)
    assert.equal(out.items[0].itemId, 'Cx9AbC123')
    assert.equal(out.items[0].viewCount, 6100)
  })

  it('parses Facebook GraphQL feed payloads', () => {
    const out = parseFacebookPayloads([
      {
        json: {
          profile_follower_count: 3400,
          post_id: 'fb_post_998877',
          creation_time: 1733011200,
          message: { text: 'Product launch recap' },
          is_video: true,
          feedback: {
            video_view_count: 2900,
            reaction_count: { count: 145 },
            comments: { total_count: 11 },
            share_count: { count: 7 },
          },
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 3400)
    assert.equal(out.items[0].likeCount, 145)
  })

  it('parses Douyin network/RENDER_DATA payloads', () => {
    const out = parseDouyinPayloads([
      {
        json: {
          user: { follower_count: 48_000, following_count: 88, total_favorited: '12.5万', aweme_count: 63 },
          aweme_list: [
            {
              aweme_id: '742345678901234567',
              desc: 'Douyin daily cut',
              create_time: 1733011200,
              statistics: { play_count: 21000, digg_count: 910, comment_count: 44, share_count: 31, collect_count: 120 },
            },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 48_000)
    assert.equal(out.profileStats.totalLikes, 125_000)
    assert.equal(out.items[0].collectCount, 120)
  })

  it('parses Xiaohongshu (XHS) note payloads', () => {
    const out = parseXhsPayloads([
      {
        json: {
          fans: '6.8万',
          note_num: 118,
          notes: [
            {
              note_id: '674d1234567890abcdef1234',
              display_title: 'Desk tour note',
              type: 'normal',
              time: 1733011200000,
              interact_info: { view_count: 8400, liked_count: '1.2k', comment_count: 38, collected_count: 290, share_count: 19 },
            },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 68_000)
    assert.equal(out.items[0].likeCount, 1200)
    assert.equal(out.items[0].collectCount, 290)
  })

  it('parses Kuaishou payloads', () => {
    const out = parseKuaishouPayloads([
      {
        json: {
          ownerCount: { fan: 23000, follow: 54, photo: 77 },
          feeds: [
            { photoId: '3xabcdef9988', caption: 'KS vlog', timestamp: 1733011200000, viewCount: 15000, likeCount: 730, commentCount: 25, shareCount: 12 },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 23000)
    assert.equal(out.items[0].itemId, '3xabcdef9988')
    assert.equal(out.items[0].viewCount, 15000)
  })

  it('parses WeChat Channels payloads', () => {
    const out = parseWechatChannelsPayloads([
      {
        json: {
          fansCount: 4100,
          feedsCount: 19,
          list: [
            { objectId: 'wx_obj_887766', desc: { description: 'Channels weekly' }, createTime: 1733011200, readCount: 6200, likeCount: 310, commentCount: 18, forwardCount: 45, favCount: 52 },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 4100)
    assert.equal(out.items[0].collectCount, 52)
    assert.equal(out.items[0].shareCount, 45)
  })

  it('parses Bilibili creator archive & relation stat payloads', () => {
    const out = parseBilibiliPayloads([
      {
        json: {
          follower: 95200,
          arc_count: 132,
          arc_audits: [
            {
              Archive: { bvid: 'BV1xx411c7mD', title: 'Bilibili deep dive', ptime: 1733011200 },
              stat: { view: 54000, like: 3100, reply: 210, share: 95, favorite: 820 },
            },
          ],
        },
      },
    ])
    assert.equal(out.profileStats.followerCount, 95200)
    assert.equal(out.items[0].itemId, 'BV1xx411c7mD')
    assert.equal(out.items[0].collectCount, 820)
  })
})
