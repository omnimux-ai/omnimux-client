import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createResidentSessionPool } from '../engine/resident-session-pool.js'
import { createAnalyticsCollectorRegistry } from './collectors/registry.js'
import { createDirectTransportRegistry } from './direct-http.js'
import { assertPlatformTargetUrl, createTargetDataCollector } from './target-collector.js'
import { resolveValidatedTargetUrl } from './target-url.js'

describe('assertPlatformTargetUrl SSRF & allowlist guards', () => {
  it('accepts valid public profile/post URLs and normalizes aliases', () => {
    assert.equal(assertPlatformTargetUrl('tiktok', 'https://www.tiktok.com/@creator'), 'https://www.tiktok.com/@creator')
    assert.equal(assertPlatformTargetUrl('twitter', 'https://x.com/builder/status/1860000111222'), 'https://x.com/builder/status/1860000111222')
    assert.equal(assertPlatformTargetUrl('youtube', 'https://youtu.be/dQw4w9WgX11'), 'https://youtu.be/dQw4w9WgX11')
    assert.equal(assertPlatformTargetUrl('instagram', 'https://www.instagram.com/reel/C8x123abc/'), 'https://www.instagram.com/reel/C8x123abc/')
    assert.equal(assertPlatformTargetUrl('douyin', 'https://www.iesdouyin.com/share/video/741122334455'), 'https://www.iesdouyin.com/share/video/741122334455')
    assert.equal(assertPlatformTargetUrl('xiaohongshu', 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4'), 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4')
  })

  it('rejects private/loopback hosts, embedded credentials, non-http protocols, and cross-platform hosts', () => {
    for (const bad of [
      '',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@www.tiktok.com/@creator',
      'http://localhost:3000/@creator',
      'http://127.0.0.1/@creator',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/@creator',
      'http://192.168.1.50/@creator',
      'http://[::1]/@creator',
      'https://internal.local/@creator',
      'https://www.instagram.com/p/abc123/',
    ]) {
      assert.throws(() => assertPlatformTargetUrl('tiktok', bad), { name: 'SocialError' }, bad || '(empty)')
    }
  })
})

describe('createTargetDataCollector lifecycle, security, and output normalization', () => {
  it('returns supported capabilities and enforces runtime preflight without autoInstall', async () => {
    const ensureCalls = []
    let statusPayload = {
      sidecar: { running: false, userStopped: true },
      agent: { installed: true },
      core: { installed: true },
    }
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => statusPayload,
        ensureReady: async (opts) => { ensureCalls.push(opts); return { ok: false, ready: false } },
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const caps = collector.getCapabilities()
    assert.equal(caps.ok, true)
    assert.equal(caps.channel, 'omnimux_social')
    assert.equal(caps.supportsTargetProfile, true)
    assert.equal(caps.supportsPost, true)
    assert.deepEqual([...caps.platforms], ['tiktok', 'x', 'youtube', 'instagram', 'douyin', 'xhs'])
    for (const unsupported of ['facebook', 'kuaishou', 'wechat-channels', 'bilibili']) {
      assert.equal(caps.platforms.includes(unsupported), false)
    }

    const stopped = await collector.collectProfile({ platform: 'tiktok', handle: '@creator' })
    assert.equal(stopped.ok, false)
    assert.equal(stopped.status, 'runtime_unavailable')
    assert.equal(stopped.reasonCode, 'social_runtime_unavailable')
    assert.equal(ensureCalls.length, 0)

    statusPayload = {
      sidecar: { running: false, userStopped: false },
      agent: { installed: true },
      core: { installed: false },
    }
    const missingCore = await collector.collectProfile({ platform: 'tiktok', handle: '@creator' })
    assert.equal(missingCore.ok, false)
    assert.equal(missingCore.status, 'runtime_unavailable')
    assert.equal(ensureCalls.length, 0)

    statusPayload = {
      sidecar: { running: false, userStopped: false },
      agent: { installed: true },
      core: { installed: true },
    }
    const notReady = await collector.collectProfile({ platform: 'tiktok', handle: '@creator' })
    assert.equal(notReady.ok, false)
    assert.equal(notReady.status, 'runtime_unavailable')
    assert.equal(ensureCalls.length, 1)
    assert.equal(ensureCalls[0].autoInstall, false)
  })

  it('honors RiskController circuit breakers and anonymous-profile login boundaries', async () => {
    const accounts = [
      { id: 'acc_1', platform: 'xhs', handle: 'demo_xhs', profileId: 'prof_1', status: 'active', loginState: 'logged_in' },
      { id: 'acc_2', platform: 'douyin', handle: 'demo_dy', profileId: 'prof_2', status: 'active', loginState: 'needs_login' },
    ]
    const collector = createTargetDataCollector({
      accountsStore: {
        list: async (filter = {}) => accounts.filter((a) => !filter.platform || a.platform === filter.platform),
        getById: async (id) => accounts.find((a) => a.id === id) || null,
      },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_1' }, { id: 'prof_2' }],
        listProxies: async () => [{ id: 'px_1', host: '1.2.3.4', port: 8080 }],
      },
      riskController: {
        getOverview: async () => ({
          accounts: [
            { accountId: 'acc_1', exitBreakerOpen: true, stage: 'cooling' },
            { accountId: 'acc_2', exitBreakerOpen: false, stage: 'normal' },
          ],
        }),
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const riskBlocked = await collector.collectProfile({ platform: 'xiaohongshu', externalId: '5f3a1b2c3d4e5f60718293a4' })
    assert.equal(riskBlocked.ok, false)
    assert.equal(riskBlocked.status, 'skipped_risk')
    assert.equal(riskBlocked.reasonCode, 'circuit-open')

    const authBlocked = await collector.collectProfile({
      platform: 'douyin',
      externalId: 'MS4wLjABAAAA1234',
      allowAnonymousProfile: false,
    })
    assert.equal(authBlocked.ok, false)
    assert.equal(authBlocked.status, 'needs_human_auth')
    assert.equal(authBlocked.reasonCode, 'needs_human_auth')
  })

  it('creates and reuses a single omnimux-data-collector profile and serializes concurrent runs per profile', async () => {
    const profiles = []
    let activeCount = 0
    let maxOverlap = 0
    let upsertCalls = 0
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => profiles,
        listProxies: async () => [],
        upsertProfile: async (payload) => {
          upsertCalls += 1
          const created = { id: 'prof_collector', ...payload }
          profiles.push(created)
          return created
        },
        launchProfile: async ({ id }) => ({ ok: true, id, reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({
            start: async () => {},
            stop: async () => ([
              {
                json: {
                  userInfo: {
                    user: { uniqueId: 'creator_tt', nickname: 'Creator TT', avatarLarger: 'https://cdn.example.com/av.jpg', signature: 'Bio' },
                    stats: { followerCount: 4200, followingCount: 15, heartCount: 18000, videoCount: 9 },
                  },
                  itemList: [
                    {
                      id: '741234567890123456',
                      desc: 'Workflow breakdown',
                      createTime: 1733011200,
                      author: { uniqueId: 'creator_tt' },
                      video: { duration: 18000, width: 1080, height: 1920, cover: { url_list: ['https://cdn.example.com/c.jpg'] }, play_addr: { url_list: ['https://cdn.example.com/v.mp4'] } },
                      stats: { playCount: 9200, diggCount: 640, commentCount: 28, shareCount: 14, collectCount: 35 },
                    },
                  ],
                },
              },
            ]),
          }),
          call: async () => {
            activeCount += 1
            if (activeCount > maxOverlap) maxOverlap = activeCount
            await new Promise((r) => setTimeout(r, 15))
            activeCount -= 1
            return {}
          },
          evalMain: async () => ({ url: 'https://www.tiktok.com/@creator_tt', title: 'Creator TT', text: 'Videos' }),
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const [r1, r2] = await Promise.all([
      collector.collectProfile({ platform: 'tiktok', handle: '@creator_tt', maxScrolls: 0 }),
      collector.collectProfile({ platform: 'tiktok', handle: '@creator_tt', maxScrolls: 0 }),
    ])

    assert.equal(upsertCalls, 1, 'must reuse single omnimux-data-collector profile')
    assert.equal(maxOverlap, 1, 'concurrent requests on same profileId must serialize')
    assert.equal(r1.ok, true)
    assert.equal(r1.channel, 'omnimux_social')
    assert.equal(r1.carrier.kind, 'anonymous_profile')
    assert.equal(r1.profile.nickname, 'Creator TT')
    assert.equal(r1.profile.followers, 4200)
    assert.equal(r1.posts.length, 1)
    assert.equal(r1.posts[0].video_url, 'https://cdn.example.com/v.mp4')
    assert.equal(r1.posts[0].stats.views, 9200)
    assert.equal(r2.ok, true)
  })

  it('uses temp Target.createTarget/closeTarget without stopProfile when reusing a running profile, and parses collectPost cleanly', async () => {
    const events = []
    const tempTabs = new Map()
    const collector = createTargetDataCollector({
      accountsStore: {
        list: async () => [
          { id: 'acc_x', platform: 'x', handle: '@tester_x', profileId: 'prof_running', status: 'active', loginState: 'logged_in' },
        ],
      },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_running', running: true }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_running', reused: true }),
        openCdpPage: async ({ targetId }) => {
          if (!targetId) {
            return {
              callBrowser: async (method, params) => {
                events.push(`browser:${method}:${params?.targetId || params?.url || ''}`)
                if (method === 'Target.createTarget') {
                  tempTabs.set('tab_temp_9', true)
                  return { targetId: 'tab_temp_9' }
                }
                return {}
              },
              dispose: async () => { events.push('control:dispose') },
            }
          }
          return {
            createNetworkCapture: () => ({
              start: async () => {},
              stop: async () => ([
                {
                  json: {
                    user: { screen_name: 'tester_x', name: 'Tester X', followers_count: 5200 },
                    tweet: {
                      rest_id: '1860000111222',
                      core: { user_results: { result: { legacy: { screen_name: 'tester_x', name: 'Tester X' } } } },
                      legacy: {
                        id_str: '1860000111222',
                        full_text: 'Local CDP single post import',
                        created_at: 'Mon Dec 02 10:00:00 +0000 2026',
                        favorite_count: 88,
                        reply_count: 9,
                        retweet_count: 11,
                        bookmark_count: 15,
                        extended_entities: {
                          media: [
                            { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/demo1.jpg', original_info: { width: 1200, height: 900 } },
                          ],
                        },
                      },
                    },
                  },
                },
              ]),
            }),
            call: async (method) => { events.push(`tab:${method}`); return {} },
            callBrowser: async (method, params) => {
              events.push(`tab-browser:${method}:${params?.targetId || ''}`)
              return {}
            },
            evalMain: async () => ({
              url: 'https://x.com/tester_x/status/1860000111222',
              title: 'Tester X on X',
              text: 'Local CDP single post import',
              tweetText: 'Local CDP single post import',
              domImages: [],
            }),
            dispose: async () => { events.push('tab:dispose') },
          }
        },
        stopProfile: async () => {
          events.push('stopProfile:FORBIDDEN')
        },
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const res = await collector.collectPost({
      platform: 'x',
      url: 'https://x.com/tester_x/status/1860000111222',
    })

    assert.equal(res.ok, true)
    assert.equal(res.channel, 'omnimux_social')
    assert.equal(res.platform, 'x')
    assert.equal(res.data.text, 'Local CDP single post import')
    assert.equal(res.data.cover_url, 'https://pbs.twimg.com/media/demo1.jpg')
    assert.equal(res.data.stats.likes, 88)
    assert.equal(events.includes('stopProfile:FORBIDDEN'), false, 'must never stop an already-running browser profile')
    assert.equal(events.includes('tab-browser:Target.closeTarget:tab_temp_9'), true, 'must close temp tab')
  })

  it('halts cleanly on CAPTCHA/login gates in collectPost and closes cold-started browser in finally', async () => {
    const events = []
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_cold', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_cold', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
          call: async () => ({}),
          evalMain: async () => ({
            url: 'https://www.xiaohongshu.com/login',
            title: '小红书登录',
            text: '请扫码登录或完成安全验证后继续',
          }),
          dispose: async () => { events.push('dispose') },
        }),
        stopProfile: async () => { events.push('stopProfile') },
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const res = await collector.collectPost({
      platform: 'xiaohongshu',
      url: 'https://www.xiaohongshu.com/explore/674d1234567890abcdef1234',
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, 'needs_human_auth')
    assert.equal(res.reasonCode, 'needs_human_auth')
    assert.deepEqual(events, ['dispose', 'stopProfile'])
  })

  it('rejects unsupported secondary platforms, handle-only douyin/xhs inputs, and unsafe path/query handle segments', async () => {
    let navigated = false
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        launchProfile: async () => { navigated = true; return { ok: true } },
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    for (const badPlatform of ['facebook', 'bilibili', 'kuaishou', 'wechat-channels']) {
      await assert.rejects(
        collector.collectProfile({ platform: badPlatform, handle: 'someone' }),
        { name: 'SocialError', code: 'platform-unsupported' },
      )
      await assert.rejects(
        collector.collectPost({ platform: badPlatform, url: 'https://www.bilibili.com/video/BV1xx411c7mD' }),
        { name: 'SocialError', code: 'platform-unsupported' },
      )
    }

    for (const cnPlatform of ['douyin', 'xiaohongshu']) {
      await assert.rejects(
        collector.collectProfile({ platform: cnPlatform, handle: '@handle_only' }),
        { name: 'SocialError', code: 'invalid-input' },
      )
    }

    for (const badSegment of ['@foo/../../settings', 'foo?bar=1', 'foo#frag', 'foo bar']) {
      await assert.rejects(
        collector.collectProfile({ platform: 'tiktok', handle: badSegment }),
        { name: 'SocialError', code: 'invalid-input' },
      )
      await assert.rejects(
        collector.collectProfile({ platform: 'x', externalId: badSegment }),
        { name: 'SocialError', code: 'invalid-input' },
      )
    }
    assert.equal(navigated, false, 'invalid or unsupported targets must fail closed before launching browser')
  })

  it('closes orphaned tempTargetId when temp tab attach fails, and omits cover/DOM images on video posts', async () => {
    const tabEvents = []
    const tempAttachFailCollector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_busy', tags: ['omnimux-data-collector'], running: true }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_busy', reused: true }),
        openCdpPage: async ({ targetId }) => {
          if (!targetId) {
            return {
              callBrowser: async (method, params) => {
                tabEvents.push(`${method}:${params?.targetId || ''}`)
                if (method === 'Target.createTarget') return { targetId: 'tab_orphan_42' }
                return {}
              },
              dispose: async () => { tabEvents.push('control:dispose') },
            }
          }
          return null
        },
        stopProfile: async () => { tabEvents.push('stopProfile:FORBIDDEN') },
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const attachFailRes = await tempAttachFailCollector.collectPost({
      platform: 'douyin',
      url: 'https://www.douyin.com/video/741234567890123456',
    })
    assert.equal(attachFailRes.ok, false)
    assert.deepEqual(tabEvents, [
      'Target.createTarget:',
      'Target.closeTarget:tab_orphan_42',
      'control:dispose',
    ])

    const videoCollector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_vid', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_vid', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({
            start: async () => {},
            stop: async () => [{
              json: {
                aweme_detail: {
                  aweme_id: '7412345000999',
                  desc: 'Douyin video post',
                  create_time: 1733011200,
                  video: {
                    duration: 16000,
                    cover: { url_list: ['https://p3-sign.douyinpic.com/cover.jpg'] },
                    play_addr: { url_list: ['https://v3-web.douyinvod.com/stream/abc'] },
                  },
                  statistics: { play_count: 8800, digg_count: 320 },
                },
              },
            }],
          }),
          call: async () => ({}),
          evalMain: async () => ({
            url: 'https://www.douyin.com/video/7412345000999',
            title: 'Douyin',
            text: 'Douyin video post',
            ogImage: 'https://p3-sign.douyinpic.com/cover.jpg',
            domImages: ['https://p3-sign.douyinpic.com/related1.jpg', 'https://p3-sign.douyinpic.com/avatar.jpg'],
          }),
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const videoRes = await videoCollector.collectPost({
      platform: 'douyin',
      url: 'https://www.douyin.com/video/7412345000999',
    })
    assert.equal(videoRes.ok, true)
    assert.equal(videoRes.data.type, 'video')
    assert.equal(videoRes.data.video_url, 'https://v3-web.douyinvod.com/stream/abc')
    assert.equal(videoRes.data.cover_url, 'https://p3-sign.douyinpic.com/cover.jpg')
    assert.deepEqual(videoRes.data.images, [], 'video collectPost must not pollute data.images with cover or DOM images')
  })

  it('waits for document readiness and halts immediately on WAF challenge in collectPost', async () => {
    let evalIdx = 0
    const delayedPostCollector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_yt_delay', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_yt_delay', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({
            start: async () => {},
            stop: async () => [],
          }),
          call: async () => ({}),
          evalMain: async (script) => {
            evalIdx += 1
            if (script.includes('readyState')) {
              if (evalIdx < 3) {
                return { href: 'about:blank', readyState: 'loading', hasBody: false, wafMarker: false }
              }
              return {
                href: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
                readyState: 'complete',
                hasBody: true,
                wafMarker: false,
              }
            }
            if (evalIdx < 3) return { url: 'about:blank', title: '', text: '' }
            return {
              url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
              title: 'Me at the zoo - YouTube',
              text: 'Me at the zoo',
              ogImage: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
              ytPlayer: { videoDetails: { title: 'Me at the zoo', videoId: 'jNQXAC9IVRw' } },
            }
          },
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const delayedRes = await delayedPostCollector.collectPost({
      platform: 'youtube',
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    })
    assert.equal(delayedRes.ok, true)
    assert.equal(delayedRes.data.title, 'Me at the zoo')
    assert.ok(evalIdx >= 3)
  })

  it('halts immediately on WAF or anti-bot challenge in collectPost', async () => {
    const wafPostCollector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_tt_waf', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_tt_waf', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({
            start: async () => {},
            stop: async () => [],
          }),
          call: async () => ({}),
          evalMain: async () => ({
            href: 'https://www.tiktok.com/@gethullo/video/741234567890123999',
            readyState: 'complete',
            hasBody: true,
            wafMarker: true,
            url: 'https://www.tiktok.com/@gethullo/video/741234567890123999',
            title: '',
            text: 'Please wait...',
          }),
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    const wafRes = await wafPostCollector.collectPost({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@gethullo/video/741234567890123999',
    })
    assert.equal(wafRes.ok, false)
    assert.equal(wafRes.status, 'needs_human_auth')
    assert.equal(wafRes.reasonCode, 'needs_human_auth')
  })

  it('collects YouTube profile and post via direct_http with zero browser launches and halts on needs_human_auth', async () => {
    const forbiddenDriver = {
      getRuntimeStatus: async () => { throw new Error('must not touch browser runtime on direct_http hit') },
      launchProfile: async () => { throw new Error('must not launch browser on direct_http hit') },
      openCdpPage: async () => { throw new Error('must not open CDP on direct_http hit') },
    }
    const ytChannel = {
      header: {
        pageHeaderRenderer: {
          pageTitle: 'Direct YT',
          content: {
            pageHeaderViewModel: {
              title: { dynamicTextViewModel: { text: { content: 'Direct YT' } } },
              metadata: {
                contentMetadataViewModel: {
                  metadataRows: [{ metadataParts: [{ text: { content: '@directyt' } }] }, { metadataParts: [{ text: { content: '20K subscribers' } }, { text: { content: '5 videos' } }] }],
                },
              },
            },
          },
        },
      },
      contents: [
        { lockupViewModel: { contentId: 'dQw4w9WgX11', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: 'Direct Video' } } } } },
      ],
    }
    const ytPlayer = {
      playabilityStatus: { status: 'OK' },
      videoDetails: { videoId: 'dQw4w9WgX11', title: 'Direct Single Video', author: 'Direct YT', lengthSeconds: '45', viewCount: '9000' },
    }
    const directRegistry = createDirectTransportRegistry({
      fetchImpl: async (url) => {
        if (String(url).includes('login_gate')) {
          return {
            ok: true,
            status: 200,
            url: 'https://www.youtube.com/watch?v=login_gate',
            headers: new Headers(),
            text: async () => `<html><body><script>var ytInitialPlayerResponse = ${JSON.stringify({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } })};</script></body></html>`,
          }
        }
        if (String(url).includes('/watch')) {
          return {
            ok: true,
            status: 200,
            url: 'https://www.youtube.com/watch?v=dQw4w9WgX11',
            headers: new Headers(),
            text: async () => `<html><body><script>var ytInitialPlayerResponse = ${JSON.stringify(ytPlayer)};</script></body></html>`,
          }
        }
        return {
          ok: true,
          status: 200,
          url: 'https://www.youtube.com/@directyt/videos',
          headers: new Headers(),
          text: async () => `<html><body><script>var ytInitialData = ${JSON.stringify(ytChannel)};</script></body></html>`,
        }
      },
    })

    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: forbiddenDriver,
      collectors: createAnalyticsCollectorRegistry(),
      directRegistry,
    })

    const prof = await collector.collectProfile({
      platform: 'youtube',
      profileUrl: 'https://www.youtube.com/@directyt',
    })
    assert.equal(prof.ok, true)
    assert.equal(prof.source, 'direct_http')
    assert.equal(prof.carrier.kind, 'direct_http')
    assert.equal(prof.profile.nickname, 'Direct YT')
    assert.equal(prof.posts.length, 1)

    const post = await collector.collectPost({
      platform: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgX11',
    })
    assert.equal(post.ok, true)
    assert.equal(post.source, 'direct_http')
    assert.equal(post.carrier.kind, 'direct_http')
    assert.equal(post.data.title, 'Direct Single Video')
    assert.equal(post.data.stats.views, 9000)

    const authBlocked = await collector.collectPost({
      platform: 'youtube',
      url: 'https://www.youtube.com/watch?v=login_gate',
    })
    assert.equal(authBlocked.ok, false)
    assert.equal(authBlocked.status, 'needs_human_auth')
  })

  it('falls back to resident browser pool on hybrid compat failure and reuses warm session across calls', async () => {
    const launches = []
    const stops = []
    let seq = 1
    const driver = {
      getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
      listProfiles: async () => [{ id: 'prof_warm', tags: ['omnimux-data-collector'], running: false }],
      listProxies: async () => [],
      async launchProfile({ id, background }) {
        launches.push({ id, background, reused: launches.length > 0 })
        return { ok: true, id, reused: launches.length > 1 }
      },
      async openCdpPage({ targetId }) {
        return {
          targetId: targetId || `t_${seq++}`,
          createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
          call: async () => ({}),
          callBrowser: async (method) => {
            if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 't_1', type: 'page', url: 'about:blank' }] }
            return {}
          },
          evalMain: async (script) => {
            if (script.includes('readyState')) return { href: 'https://www.youtube.com/watch?v=fallback123', readyState: 'complete', hasBody: true, wafMarker: false }
            if (script.includes('window.name')) return true
            if (script.trim() === 'String(location.href || "")') return 'about:blank'
            return {
              url: 'https://www.youtube.com/watch?v=fallback123',
              title: 'Fallback Video - YouTube',
              text: 'Fallback Video',
              ogImage: 'https://i.ytimg.com/vi/fallback123/hqdefault.jpg',
              ytPlayer: { videoDetails: { videoId: 'fallback123', title: 'Fallback Video' } },
            }
          },
          getWindowInfo: async () => ({ windowId: 1, windowState: 'minimized', bounds: {} }),
          startBackgroundWindowGuard: async () => ({ stop: async () => {}, getEnforceCount: () => 0 }),
          dispose: async () => {},
        }
      },
      async stopProfile({ id }) {
        stops.push(id)
        return { ok: true }
      },
    }

    const sessionPool = createResidentSessionPool({
      driver,
      configStore: { load: async () => ({ residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 }) },
      sweepIntervalMs: 0,
    })

    const directRegistry = createDirectTransportRegistry({
      fetchImpl: async () => ({ ok: false, status: 500, url: 'https://www.youtube.com/watch?v=fallback123', headers: new Headers() }),
    })

    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver,
      collectors: createAnalyticsCollectorRegistry(),
      sessionPool,
      directRegistry,
    })

    const r1 = await collector.collectPost({ platform: 'youtube', url: 'https://www.youtube.com/watch?v=fallback123' })
    const r2 = await collector.collectPost({ platform: 'youtube', url: 'https://www.youtube.com/watch?v=fallback123' })
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    assert.equal(launches[0].reused, false)
    assert.equal(launches[1].reused, true)
    assert.deepEqual(stops, [], 'warm session stays resident for consecutive collects')
    await sessionPool.dispose()
  })

  it('keeps YouTube player.videoDetails authoritative over unrelated sidebar recommendations in CDP fallback path', async () => {
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_yt_watch', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_yt_watch', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
          call: async () => ({}),
          evalMain: async (script) => {
            if (script.includes('readyState')) {
              return { href: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', readyState: 'complete', hasBody: true, wafMarker: false }
            }
            return {
              url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
              title: 'Me at the zoo - YouTube',
              ogImage: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
              ytPlayer: {
                videoDetails: {
                  videoId: 'jNQXAC9IVRw',
                  title: 'Me at the zoo',
                  shortDescription: 'The first video on YouTube.',
                  author: 'jawed',
                  lengthSeconds: '19',
                  viewCount: '350000000',
                  thumbnail: {
                    thumbnails: [{ url: 'https://i.ytimg.com/vi/jNQXAC9IVRw/maxresdefault.jpg' }],
                  },
                },
              },
              ytData: {
                contents: {
                  twoColumnWatchNextResults: {
                    secondaryResults: {
                      secondaryResults: {
                        results: [
                          {
                            lockupViewModel: {
                              contentId: 'unrelated999',
                              contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: '15 Times Chat WARNED Streamers' },
                                },
                              },
                              contentImage: {
                                thumbnailViewModel: {
                                  image: { sources: [{ url: 'https://i.ytimg.com/vi/unrelated999/hqdefault.jpg' }] },
                                  overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '17:26' } }] } }],
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            }
          },
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
      directRegistry: createDirectTransportRegistry({
        fetchImpl: async () => ({ ok: false, status: 500, url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', headers: new Headers() }),
      }),
    })

    const res = await collector.collectPost({
      platform: 'youtube',
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    })
    assert.equal(res.ok, true)
    assert.equal(res.data.title, 'Me at the zoo')
    assert.equal(res.data.text, 'The first video on YouTube.')
    assert.equal(res.data.duration, 19)
    assert.equal(res.data.stats.views, 350_000_000)
    assert.equal(res.data.type, 'video')
    assert.equal(res.data.cover_url, 'https://i.ytimg.com/vi/jNQXAC9IVRw/maxresdefault.jpg')

    const mismatchCollector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_yt_mismatch', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_yt_mismatch', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
          call: async () => ({}),
          evalMain: async (script) => {
            if (script.includes('readyState')) {
              return { href: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', readyState: 'complete', hasBody: true, wafMarker: false }
            }
            return {
              url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
              title: 'Real DOM Watch Title',
              ogTitle: 'Real OG Watch Title',
              ogDesc: 'Real OG Description',
              ogImage: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
              authorName: 'Real DOM Author',
              ytPlayer: {
                videoDetails: {
                  videoId: 'stalePreviousId',
                  title: 'Stale SPA Video Title',
                  shortDescription: 'Stale SPA Description',
                  author: 'Stale SPA Author',
                  lengthSeconds: '999',
                  viewCount: '777',
                  thumbnail: {
                    thumbnails: [{ url: 'https://i.ytimg.com/vi/stalePreviousId/hqdefault.jpg' }],
                  },
                },
              },
            }
          },
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
      directRegistry: createDirectTransportRegistry({
        fetchImpl: async () => ({ ok: false, status: 500, url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', headers: new Headers() }),
      }),
    })

    const mismatchRes = await mismatchCollector.collectPost({
      platform: 'youtube',
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    })
    assert.equal(mismatchRes.ok, true)
    assert.equal(mismatchRes.data.title, 'Real OG Watch Title')
    assert.equal(mismatchRes.data.text, 'Real OG Description')
    assert.equal(mismatchRes.data.duration, null)
    assert.equal(mismatchRes.data.stats.views, null)
    assert.equal(mismatchRes.data.author.name, 'Real DOM Author')
    assert.equal(mismatchRes.data.cover_url, 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg')
  })

  it('normalizes leading @ on X and Instagram profile URLs while leaving TikTok/YouTube handles and post URLs intact', async () => {
    const navigated = []
    const collector = createTargetDataCollector({
      accountsStore: { list: async () => [] },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, agent: { installed: true }, core: { installed: true } }),
        listProfiles: async () => [{ id: 'prof_norm', tags: ['omnimux-data-collector'], running: false }],
        listProxies: async () => [],
        launchProfile: async () => ({ ok: true, id: 'prof_norm', reused: false }),
        openCdpPage: async () => ({
          createNetworkCapture: () => ({ start: async () => {}, stop: async () => [] }),
          call: async (method, params) => {
            if (method === 'Page.navigate') navigated.push(params.url)
            return {}
          },
          evalMain: async (script) => {
            if (script.includes('readyState')) return { href: navigated.at(-1), readyState: 'complete', hasBody: true, wafMarker: false }
            return { url: navigated.at(-1), title: 'Profile', text: 'Profile', nickname: 'Demo User', domPosts: [] }
          },
          dispose: async () => {},
        }),
        stopProfile: async () => {},
      },
      collectors: createAnalyticsCollectorRegistry(),
    })

    await collector.collectProfile({ platform: 'x', profileUrl: 'https://x.com/@demo_creator' })
    await collector.collectProfile({ platform: 'x', profileUrl: 'https://x.com/@@demo_double' })
    await collector.collectProfile({ platform: 'instagram', profileUrl: 'https://www.instagram.com/@demo_ig' })
    await collector.collectProfile({ platform: 'tiktok', profileUrl: 'https://www.tiktok.com/@demo_tt' })
    assert.deepEqual(navigated, [
      'https://x.com/demo_creator',
      'https://x.com/demo_double',
      'https://www.instagram.com/demo_ig/',
      'https://www.tiktok.com/@demo_tt',
    ])

    assert.equal(resolveValidatedTargetUrl('youtube', { profileUrl: 'https://www.youtube.com/@demo_yt' }), 'https://www.youtube.com/@demo_yt')
    assert.equal(resolveValidatedTargetUrl('x', { profileUrl: 'https://x.com/demo_creator/status/1860000111222' }), 'https://x.com/demo_creator/status/1860000111222')
    assert.equal(resolveValidatedTargetUrl('x', { profileUrl: 'https://x.com/%40demo_enc' }), 'https://x.com/demo_enc')
    assert.equal(resolveValidatedTargetUrl('x', { profileUrl: 'https://x.com/@.' }), 'https://x.com/@.')
    assert.equal(resolveValidatedTargetUrl('x', { profileUrl: 'https://x.com/@..' }), 'https://x.com/@..')
  })
})
