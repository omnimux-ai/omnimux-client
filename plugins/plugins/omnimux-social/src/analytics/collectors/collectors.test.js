import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SUPPORTED_PLATFORMS } from '../../constants.js'
import { parseBilibiliPayloads } from './bilibili.js'
import { createPlatformAnalyticsCollector, normalizeTimestampMs, parseHumanCount } from './common.js'
import { createAnalyticsCollectorRegistry } from './registry.js'
import { createDouyinCollector, parseDouyinPayloads } from './douyin.js'
import { parseFacebookPayloads } from './facebook.js'
import { createInstagramCollector, parseInstagramPayloads } from './instagram.js'
import { parseKuaishouPayloads } from './kuaishou.js'
import { createTikTokCollector, parseTikTokPayloads } from './tiktok.js'
import { parseWechatChannelsPayloads } from './wechat-channels.js'
import { createXCollector, parseXPayloads } from './x.js'
import { createXhsCollector, parseXhsPayloads } from './xhs.js'
import { createYouTubeCollector, parseYouTubePayloads } from './youtube.js'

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

describe('Target profile URL routing and rich profile/media normalization across 6 primary collectors', () => {
  it('resolves external target URLs across tiktok, x, youtube, instagram, douyin, and xhs without mutating storage', async () => {
    const visited = []
    const makeDriver = (mockEval = {}) => ({
      stopProfile: async () => {},
      openCdpPage: async () => ({}),
      launchProfile: async () => ({ ok: true }),
    })
    const runTarget = async (collector, target, responses = [], evalData = {}) => {
      const urls = []
      const res = await collector.collect({
        driver: makeDriver(),
        account: { id: 'target_collector', platform: collector.platform, handle: '' },
        profile: { id: 'prof_collector' },
        target,
        maxScrolls: 0,
        waitAfterNavMs: 0,
        cdpSession: {
          createNetworkCapture: () => ({
            start: async () => {},
            stop: async () => responses,
          }),
          call: async (method, params) => {
            if (method === 'Page.navigate' && params?.url) {
              urls.push(params.url)
              visited.push({ platform: collector.platform, url: params.url })
            }
            return {}
          },
          evalMain: async () => ({ url: urls[0] || '', title: 'Target Page', text: 'Posts', ...evalData }),
        },
      })
      return { res, urls }
    }

    const tt = await runTarget(createTikTokCollector(), { handle: '@rival_tt' }, [{
      json: {
        userInfo: {
          user: { uniqueId: 'rival_tt', nickname: 'Rival TT', avatarLarger: 'https://cdn.example.com/tt.jpg', signature: 'TT Bio' },
          stats: { followerCount: 8800, videoCount: 15 },
        },
        itemList: [{
          id: '741234567890123999',
          desc: 'TT Hook #demo',
          createTime: 1733011200,
          author: { uniqueId: 'rival_tt' },
          video: { duration: 15000, width: 1080, height: 1920, cover: { url_list: ['https://cdn.example.com/ttc.jpg'] }, play_addr: { url_list: ['https://cdn.example.com/ttv.mp4'] } },
          stats: { playCount: 12000, diggCount: 500 },
        }],
      },
    }])
    assert.equal(tt.urls[0], 'https://www.tiktok.com/@rival_tt')
    assert.equal(tt.res.profileInfo.nickname, 'Rival TT')
    assert.equal(tt.res.items[0].videoUrl, 'https://cdn.example.com/ttv.mp4')
    assert.equal(tt.res.items[0].duration, 15)

    const xCol = await runTarget(createXCollector(), { handle: 'rival_x' }, [{
      json: {
        user: { screen_name: 'rival_x', name: 'Rival X', profile_image_url_https: 'https://pbs.twimg.com/profile_images/rx_normal.jpg', description: 'X Bio', followers_count: 3400 },
        tweet: {
          rest_id: '1860000999888',
          core: { user_results: { result: { legacy: { screen_name: 'rival_x', name: 'Rival X' } } } },
          legacy: {
            id_str: '1860000999888',
            full_text: 'X target post',
            created_at: 'Mon Dec 02 10:00:00 +0000 2026',
            favorite_count: 90,
            extended_entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/rx.jpg', original_info: { width: 800, height: 600 } }] },
          },
        },
      },
    }])
    assert.equal(xCol.urls[0], 'https://x.com/rival_x')
    assert.equal(xCol.res.profileInfo.nickname, 'Rival X')
    assert.equal(xCol.res.items[0].coverUrl, 'https://pbs.twimg.com/media/rx.jpg')

    const yt = await runTarget(createYouTubeCollector(), { handle: '@rival_yt' }, [{
      json: {
        header: { c4TabbedHeaderRenderer: { title: 'Rival YT', avatar: { thumbnails: [{ url: 'https://yt3.googleusercontent.com/ryt.jpg' }] }, subscriberCountText: { simpleText: '12K subscribers' } } },
        contents: [{ videoId: 'abc123XYZ00', title: { runs: [{ text: 'YT Breakdown' }] }, lengthText: { simpleText: '1:25' }, viewCountText: { simpleText: '5K views' } }],
      },
    }])
    assert.equal(yt.urls[0], 'https://www.youtube.com/@rival_yt/videos')
    assert.equal(yt.res.profileInfo.nickname, 'Rival YT')
    assert.equal(yt.res.items[0].duration, 85)

    const ig = await runTarget(createInstagramCollector(), { handle: 'rival_ig' }, [{
      json: {
        data: {
          user: {
            username: 'rival_ig',
            full_name: 'Rival IG',
            profile_pic_url_hd: 'https://cdn.example.com/ig.jpg',
            biography: 'IG Bio',
            edge_followed_by: { count: 9900 },
            edge_owner_to_timeline_media: {
              count: 20,
              edges: [{
                node: {
                  id: '3500111222',
                  shortcode: 'C8xIgTest1',
                  display_url: 'https://cdn.example.com/igpost.jpg',
                  video_url: 'https://cdn.example.com/igpost.mp4',
                  edge_media_to_caption: { edges: [{ node: { text: 'IG Reel' } }] },
                  edge_liked_by: { count: 420 },
                  taken_at_timestamp: 1733011200,
                },
              }],
            },
          },
        },
      },
    }])
    assert.equal(ig.urls[0], 'https://www.instagram.com/rival_ig/')
    assert.equal(ig.res.profileInfo.nickname, 'Rival IG')
    assert.equal(ig.res.items[0].shortCode, 'C8xIgTest1')
    assert.equal(ig.res.items[0].videoUrl, 'https://cdn.example.com/igpost.mp4')

    const dy = await runTarget(createDouyinCollector(), { externalId: 'MS4wLjABAAAA999' }, [{
      json: {
        user: { uid: 'dy_1', nickname: 'Rival DY', signature: 'DY Bio', follower_count: 55000, avatar_thumb: { url_list: ['https://cdn.example.com/dy.jpg'] } },
        aweme_list: [{
          aweme_id: '7412345000111',
          desc: 'Douyin clip',
          create_time: 1733011200,
          video: { duration: 22000, cover: { url_list: ['https://cdn.example.com/dyc.jpg'] }, play_addr: { url_list: ['https://cdn.example.com/dyv.mp4'] } },
          statistics: { digg_count: 1500, play_count: 45000 },
        }],
      },
    }])
    assert.equal(dy.urls[0], 'https://www.douyin.com/user/MS4wLjABAAAA999')
    assert.equal(dy.res.profileInfo.nickname, 'Rival DY')
    assert.equal(dy.res.items[0].videoUrl, 'https://cdn.example.com/dyv.mp4')

    const xhs = await runTarget(createXhsCollector(), { externalId: '5f3a1b2c3d4e5f60718293a4' }, [{
      json: {
        user: { user_id: '5f3a1b2c3d4e5f60718293a4', nickname: 'Rival XHS', desc: 'XHS Bio', images: 'https://cdn.example.com/xhs.jpg', fans: '2.1万' },
        notes: [{
          note_id: '674d9999567890abcdef1234',
          display_title: 'XHS Photo Set',
          type: 'normal',
          time: 1733011200000,
          cover: { url_default: 'https://cdn.example.com/xhsc.jpg' },
          interact_info: { liked_count: '320', collected_count: '110' },
        }],
      },
    }])
    assert.equal(xhs.urls[0], 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4')
    assert.equal(xhs.res.profileInfo.nickname, 'Rival XHS')
    assert.equal(xhs.res.items[0].coverUrl, 'https://cdn.example.com/xhsc.jpg')
    assert.equal(visited.length, 6)
  })

  it('prefers target-matched profile nodes over viewer or suggested profiles in Douyin, XHS, and YouTube parsers', () => {
    const dy = parseDouyinPayloads([
      {
        json: {
          viewer: { sec_uid: 'MS4w_VIEWER', uid: 'viewer_1', nickname: 'Logged-in Viewer', follower_count: 10 },
          target_user: { sec_uid: 'MS4w_TARGET', unique_id: 'target_dy', nickname: 'Target DY', follower_count: 88000 },
        },
      },
    ], null, { target: { externalId: 'MS4w_TARGET' } })
    assert.equal(dy.profileInfo.nickname, 'Target DY')
    assert.equal(dy.profileStats.followerCount, 88000)

    const xhs = parseXhsPayloads([
      {
        json: {
          currentUser: { user_id: 'viewer_xhs_1', basicInfo: { nickname: 'Viewer XHS', redId: 'v1' }, fans: 5 },
          otherUser: { user_id: '5f3a1b2c3d4e5f60718293a4', basicInfo: { nickname: 'Target XHS', redId: 't_xhs' }, fans: 64000 },
        },
      },
    ], null, { target: { externalId: '5f3a1b2c3d4e5f60718293a4' } })
    assert.equal(xhs.profileInfo.nickname, 'Target XHS')
    assert.equal(xhs.profileStats.followerCount, 64000)

    const yt = parseYouTubePayloads([
      {
        json: {
          suggested: {
            channelMetadataRenderer: {
              externalId: 'UCOTHER11111111111111111',
              title: 'Suggested Other Channel',
              channelUrl: 'https://www.youtube.com/channel/UCOTHER11111111111111111',
            },
          },
          main: {
            channelMetadataRenderer: {
              externalId: 'UCTARGET1234567890123456',
              title: 'Target YouTube Channel',
              channelUrl: 'https://www.youtube.com/channel/UCTARGET1234567890123456',
            },
          },
        },
      },
    ], null, { target: { externalId: 'UCTARGET1234567890123456' } })
    assert.equal(yt.profileInfo.nickname, 'Target YouTube Channel')
    assert.equal(yt.profileInfo.canonicalId, 'UCTARGET1234567890123456')
  })

  it('waits for navigated document readiness and halts immediately on WAF challenge without scrolling', async () => {
    const delayedDriver = {
      stopProfile: async () => {},
      openCdpPage: async () => ({}),
      launchProfile: async () => ({ ok: true }),
    }

    let delayedEvalIdx = 0
    const delayedRes = await createTikTokCollector().collect({
      driver: delayedDriver,
      account: { id: 'target_collector', platform: 'tiktok', handle: '' },
      profile: { id: 'prof_delayed' },
      target: { handle: '@delayed_tt' },
      maxScrolls: 0,
      navTimeoutMs: 1_000,
      navPollMs: 10,
      cdpSession: {
        createNetworkCapture: () => ({
          start: async () => {},
          stop: async () => [],
        }),
        call: async () => ({}),
        evalMain: async (script) => {
          delayedEvalIdx += 1
          if (script.includes('readyState')) {
            if (delayedEvalIdx < 3) {
              return { href: 'about:blank', readyState: 'loading', hasBody: false, wafMarker: false }
            }
            return {
              href: 'https://www.tiktok.com/@delayed_tt',
              readyState: 'complete',
              hasBody: true,
              wafMarker: false,
            }
          }
          if (script.includes('document.body.innerText')) {
            return { url: 'https://www.tiktok.com/@delayed_tt', title: 'Delayed TT', text: 'Videos' }
          }
          if (delayedEvalIdx < 3) return { rehydration: null, domPosts: [] }
          return {
            rehydration: {
              __DEFAULT_SCOPE__: {
                'webapp.user-detail': {
                  userInfo: {
                    user: { uniqueId: 'delayed_tt', nickname: 'Delayed Creator' },
                    stats: { followerCount: 4200, videoCount: 2 },
                  },
                },
              },
            },
            domPosts: [],
          }
        },
      },
    })
    assert.equal(delayedRes.ok, true)
    assert.equal(delayedRes.status, 'ok')
    assert.equal(delayedRes.profileInfo.nickname, 'Delayed Creator')
    assert.ok(delayedEvalIdx >= 3, 'should poll evalMain until document navigation completes')
  })

  it('halts immediately on WAF or anti-bot challenge without scrolling', async () => {
    const driver = {
      stopProfile: async () => {},
      openCdpPage: async () => ({}),
      launchProfile: async () => ({ ok: true }),
    }
    let wafScrolls = 0
    const wafRes = await createTikTokCollector().collect({
      driver,
      account: { id: 'target_collector', platform: 'tiktok', handle: '' },
      profile: { id: 'prof_waf' },
      target: { handle: '@waf_tt' },
      maxScrolls: 2,
      navTimeoutMs: 1_000,
      navPollMs: 10,
      cdpSession: {
        createNetworkCapture: () => ({
          start: async () => {},
          stop: async () => [],
        }),
        call: async () => ({}),
        scrollWindow: async () => { wafScrolls += 1 },
        evalMain: async () => ({
          href: 'https://www.tiktok.com/@waf_tt',
          readyState: 'complete',
          hasBody: true,
          wafMarker: true,
          url: 'https://www.tiktok.com/@waf_tt',
          title: '',
          text: 'Please wait...',
        }),
      },
    })
    assert.equal(wafRes.ok, false)
    assert.equal(wafRes.status, 'needs_human_auth')
    assert.equal(wafRes.reasonCode, 'needs_human_auth')
    assert.equal(wafScrolls, 0, 'WAF gate must halt immediately without scrolling')
  })

  it('keeps polling through transient evalMain errors and stale previousHref, and delegates lifecycle to sessionPool when provided', async () => {
    const navCalls = []
    let evalAttempt = 0
    const mockCdp = {
      async call(method, params) {
        if (method === 'Page.navigate') navCalls.push(params.url)
        return {}
      },
      createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
      async evalMain(script) {
        if (script.includes('readyState')) {
          evalAttempt += 1
          if (evalAttempt === 1) throw new Error('Execution context was destroyed')
          if (evalAttempt === 2) {
            return { href: 'https://www.tiktok.com/@old_creator', readyState: 'complete', hasBody: true, wafMarker: false }
          }
          return { href: 'https://www.tiktok.com/@new_creator', readyState: 'complete', hasBody: true, wafMarker: false }
        }
        if (script.includes('document.body.innerText')) {
          return { url: 'https://www.tiktok.com/@new_creator', title: 'New Creator', text: 'Videos' }
        }
        return {
          rehydration: {
            __DEFAULT_SCOPE__: {
              'webapp.user-detail': {
                userInfo: {
                  user: { uniqueId: 'new_creator', nickname: 'New Creator' },
                  stats: { followerCount: 9900, videoCount: 4 },
                },
              },
            },
          },
          domPosts: [],
        }
      },
    }

    const poolCalls = []
    const sessionPool = {
      async withSession(opts, fn) {
        poolCalls.push(opts)
        return fn({
          cdp: mockCdp,
          cdpError: null,
          previousHref: 'https://www.tiktok.com/@old_creator',
          pooled: true,
          reused: true,
          markStatus: (s) => { poolCalls.push({ markedStatus: s }) },
        })
      },
    }

    const res = await createTikTokCollector().collect({
      driver: { stopProfile: async () => { throw new Error('should not stop via driver when pooled') } },
      account: { id: 'target_collector', platform: 'tiktok', handle: '' },
      profile: { id: 'prof_pooled' },
      target: { handle: '@new_creator' },
      sessionPool,
      proxySignature: 'px:1',
      autoClose: 'pool',
      maxScrolls: 0,
      navTimeoutMs: 1_000,
      navPollMs: 10,
    })

    assert.equal(res.ok, true)
    assert.equal(res.profileInfo.nickname, 'New Creator')
    assert.ok(evalAttempt >= 3)
    assert.equal(poolCalls[0].autoClose, 'pool')
    assert.equal(poolCalls[0].proxySignature, 'px:1')
    assert.equal(poolCalls[1].markedStatus, 'ok')
  })

  it('Wave 2 collector hardening: Traditional Chinese counts, early-stop jittered scroll, TikTok imagePost.title/originCover & YouTube TC lockups', async () => {
    assert.equal(parseHumanCount('1.5萬'), 15_000)
    assert.equal(parseHumanCount('2.3億'), 230_000_000)

    const ttOut = parseTikTokPayloads([
      {
        json: {
          itemList: [
            {
              id: '741999999999999999',
              imagePost: { title: 'Photo Slide Caption', images: [{ displayImage: { url_list: ['https://p16-sign-va.tiktokcdn.com/img1.jpg'] } }] },
              video: { originCover: { url_list: ['https://p16-sign-va.tiktokcdn.com/origin.jpg'] } },
              stats: { playCount: 4100 },
            },
          ],
        },
      },
    ])
    assert.equal(ttOut.items[0].title, 'Photo Slide Caption')
    assert.equal(ttOut.items[0].coverUrl, 'https://p16-sign-va.tiktokcdn.com/origin.jpg')

    const ytOut = parseYouTubePayloads([
      {
        json: {
          header: {
            pageHeaderRenderer: {
              content: {
                pageHeaderViewModel: {
                  metadata: {
                    contentMetadataViewModel: {
                      metadataRows: [
                        { metadataParts: [{ text: '2.5萬 位訂閱者' }, { text: '18 部影片' }] },
                      ],
                    },
                  },
                },
              },
            },
          },
          contents: [
            {
              lockupViewModel: {
                contentId: 'yt_tc_001',
                metadata: {
                  lockupMetadataViewModel: {
                    title: { content: '繁體鎖定影片' },
                    metadata: {
                      contentMetadataViewModel: {
                        metadataRows: [{ metadataParts: [{ text: '4.2萬 次觀看' }] }],
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      },
    ])
    assert.equal(ytOut.profileStats.followerCount, 25_000)
    assert.equal(ytOut.profileStats.worksCount, 18)
    assert.equal(ytOut.items[0].viewCount, 42_000)

    // Scroll early stop: 2 consecutive zero-growth steps stops early out of maxScrolls=6
    const scrollDeltas = []
    let capLen = 1
    const earlyCollector = createPlatformAnalyticsCollector({
      platform: 'douyin',
      waitAfterNavMs: 0,
      scrollSteps: 6,
      parseNetworkResponses: () => ({ items: [], profileStats: { followerCount: 100 } }),
    })
    await earlyCollector.collect({
      driver: { stopProfile: async () => ({ ok: true }) },
      account: { id: 'a1', platform: 'douyin', handle: '@dy', profileId: 'p1' },
      maxScrolls: 6,
      scrollDelayRangeMs: [1, 2],
      scrollDeltaRange: [650, 750],
      navTimeoutMs: 500,
      navPollMs: 5,
      cdpSession: {
        createNetworkCapture: () => ({
          start: async () => {},
          getCaptured: async () => Array.from({ length: capLen }, () => ({})),
          stop: async () => [],
        }),
        call: async () => ({}),
        scrollWindow: async ({ deltaY }) => {
          scrollDeltas.push(deltaY)
          capLen += 0
        },
        evalMain: async (script) => {
          if (script.includes('readyState')) return { href: 'https://creator.douyin.com/manage', readyState: 'complete', hasBody: true, wafMarker: false }
          if (script.includes('scrollHeight')) return 2400
          return { url: 'https://creator.douyin.com/manage', title: 'Studio', text: 'works' }
        },
      },
    })
    assert.equal(scrollDeltas.length, 2, 'must stop after 2 consecutive zero-growth scrolls instead of burning maxScrolls=6')
    assert.ok(scrollDeltas.every((d) => d >= 650 && d <= 750))
  })
})
