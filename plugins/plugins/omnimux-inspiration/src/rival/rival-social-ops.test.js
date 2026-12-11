import assert from 'node:assert/strict'
import { describe, it, afterEach } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSocialFetcher } from '../index.js'
import { parseSocialMeta } from '../http-handlers.js'
import { RIVAL_ERROR_CODES, RIVAL_PLATFORMS } from './constants.js'
import { createRivalAccountsStore } from './rival-accounts-store.js'
import { createRivalRemote } from './rival-remote.js'
import { createRivalRefreshScheduler } from './rival-refresh.js'
import { createRivalAccountsService } from './rival-accounts-service.js'
import { resolveRivalPaths } from './rival-paths.js'

const dirs = []

function makeStore() {
  const root = mkdtempSync(join(tmpdir(), 'rival-social-ops-'))
  dirs.push(root)
  const paths = resolveRivalPaths({ env: { DSH_HOME: root } })
  return createRivalAccountsStore({ paths })
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop(), { recursive: true, force: true })
  }
})

describe('omnimux-inspiration <-> omnimuxSocial Cordis seam contract', () => {
  it('collects all 6 rival platforms in one call per cycle with zero cloud calls or daily quota charge', async () => {
    const store = makeStore()
    const cloudCalls = []
    const socialCalls = []
    let registeredSocialSeam = null

    // Simulate late arrival of omnimuxSocial (registered after createRivalRemote)
    const remote = createRivalRemote({
      resolveSocialData: () => ({
        fetch: async (args) => {
          cloudCalls.push(args)
          throw new Error('cloud socialData must not be called when omnimuxSocial is active')
        },
      }),
      resolveSocialOps: () => registeredSocialSeam,
    })

    // Register omnimuxSocial lazily
    registeredSocialSeam = {
      getDataCollectionCapabilities: () => ({
        ok: true,
        channel: 'omnimux_social',
        platforms: ['tiktok', 'x', 'youtube', 'instagram', 'facebook', 'douyin', 'xhs', 'kuaishou', 'wechat-channels', 'bilibili'],
        supportsTargetProfile: true,
        supportsPost: true,
      }),
      collectProfile: async (args) => {
        socialCalls.push(args)
        const idSlug = args.platform
        return {
          ok: true,
          status: 'ok',
          source: 'cdp_network',
          channel: 'omnimux_social',
          platform: args.platform,
          carrier: { kind: 'anonymous_profile', accountId: null, profileId: 'prof_col', handle: null },
          profile: {
            nickname: `Creator ${idSlug}`,
            handle: args.handle || `@${idSlug}_user`,
            avatar_url: `https://cdn.example.com/${idSlug}/avatar.jpg`,
            bio: `Bio ${idSlug}`,
            followers: 12300,
            following: 45,
            total_likes: 56000,
            posts_count: 18,
            external_id_canonical: args.platform === 'youtube' ? 'UC1234567890123456789012' : null,
            profile_url: args.profileUrl || null,
          },
          posts: [
            {
              id: `${idSlug}_post_1`,
              short_code: `${idSlug}_sc_1`,
              url: `https://example.com/${idSlug}/post/1`,
              title: `Post from ${idSlug}`,
              text: `Full caption ${idSlug}`,
              posted_at: '2026-12-01T10:00:00.000Z',
              type: 'video',
              cover_url: `https://cdn.example.com/${idSlug}/cover.jpg`,
              video_url: `https://cdn.example.com/${idSlug}/video.mp4`,
              images: [`https://cdn.example.com/${idSlug}/cover.jpg`],
              duration: 21,
              ratio: 0.5625,
              stats: { views: 8500, likes: 410, comments: 19, shares: 8, saves: 32 },
            },
          ],
          collected_at: '2026-12-01T12:00:00.000Z',
          message: 'ok',
        }
      },
    }

    assert.equal(remote.isLocalSocialActive(), true)
    assert.equal(remote.collectionSource(), 'omnimux-social')
    assert.deepEqual([...remote.supportedPlatforms()].sort(), [...RIVAL_PLATFORMS].sort())

    let service
    const scheduler = createRivalRefreshScheduler({
      store,
      remote,
      runCycle: (input) => service.runCycle(input),
    })
    service = createRivalAccountsService({ store, remote, scheduler })

    const sampleUrls = {
      tiktok: 'https://www.tiktok.com/@tt_rival',
      x: 'https://x.com/x_rival',
      youtube: 'https://www.youtube.com/channel/UC1234567890123456789012',
      instagram: 'https://www.instagram.com/ig_rival/',
      douyin: 'https://www.douyin.com/user/MS4wLjABAAAA1234567890',
      xiaohongshu: 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4',
    }

    for (const platform of RIVAL_PLATFORMS) {
      const imp = await service.importAccount({ url: sampleUrls[platform] })
      assert.equal(imp.job, 'running', `expected ${platform} import to queue local refresh`)
    }
    await scheduler.settled()

    assert.equal(cloudCalls.length, 0, 'cloud socialData must receive zero calls')
    assert.equal(socialCalls.length, RIVAL_PLATFORMS.length, 'each account refresh must invoke collectProfile exactly once')
    assert.equal(store.readBudget().global_calls, 0, 'cloud daily budget must stay at 0')

    const listing = service.listAccounts()
    assert.equal(listing.config_summary.collection_source, 'omnimux-social')
    assert.deepEqual([...listing.config_summary.supported_platforms].sort(), [...RIVAL_PLATFORMS].sort())

    for (const acc of listing.items) {
      assert.equal(acc.refresh_state, 'idle', `${acc.platform} should succeed`)
      assert.equal(acc.post_count, 1, `${acc.platform} post should be stored`)
      assert.equal(acc.followers, 12300)
    }

    const snap = scheduler.snapshot()
    assert.equal(snap.collection_source, 'omnimux-social')
    assert.equal(snap.budget_used.global_calls, 0)
  })

  it('prefers omnimuxSocial.collectPost in createSocialFetcher and falls back to Hub socialData when missing or failing', async () => {
    const opsCalls = []
    const cloudCalls = []
    let activeOps = {
      getDataCollectionCapabilities: () => ({ ok: true, platforms: ['tiktok', 'x', 'xhs', 'douyin'] }),
      collectPost: async (args) => {
        opsCalls.push(args)
        return {
          ok: true,
          status: 'ok',
          data: {
            title: 'Local post title',
            text: 'Local post body',
            cover_url: 'https://cdn.example.com/post-cover.jpg',
            video_url: 'https://cdn.example.com/post-video.mp4',
            images: [],
            duration: 14,
            type: 'video',
            author: { name: 'Tester', handle: '@tester', avatar: 'https://cdn.example.com/av.jpg' },
            stats: { views: 3000, likes: 120, comments: 5, shares: 2, saves: 10 },
          },
        }
      },
    }

    const fetcher = createSocialFetcher({
      resolveSocialOps: () => activeOps,
      resolveSocialData: () => ({
        fetch: async (args) => {
          cloudCalls.push(args)
          return {
            platform: args.platform,
            capability: args.capability,
            data: { title: 'Cloud fallback post', text: 'Cloud fallback body', cover_url: 'https://cdn.example.com/cf.jpg' },
          }
        },
      }),
    })

    const localRes = await fetcher({ platform: 'xiaohongshu', url: 'https://www.xiaohongshu.com/explore/674d1234567890abcdef1234' })
    assert.equal(localRes.source, 'omnimux_social')
    assert.equal(localRes.data.text, 'Local post body')
    assert.equal(opsCalls.length, 1)
    assert.equal(opsCalls[0].platform, 'xhs')
    assert.equal(cloudCalls.length, 0)

    // When omnimuxSocial fails on a cloud-supported platform, it falls back cleanly to Hub socialData
    activeOps = {
      getDataCollectionCapabilities: () => ({ ok: true, platforms: ['tiktok'] }),
      collectPost: async () => ({
        ok: false,
        status: 'runtime_unavailable',
        reasonCode: 'social_runtime_unavailable',
        message: 'runtime stopped',
      }),
    }
    const cloudRes = await fetcher({ platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/741234567890123456' })
    assert.equal(cloudRes.data.title, 'Cloud fallback post')
    assert.equal(cloudCalls.length, 1)
  })

  it('maps runtime_unavailable, needs_human_auth (terminal), skipped_risk, and unparks daily-cap paused accounts on tick()', async () => {
    const store = makeStore()
    let mode = 'runtime_unavailable'
    const remote = createRivalRemote({
      resolveSocialOps: () => ({
        getDataCollectionCapabilities: () => ({ ok: true, platforms: ['tiktok', 'x', 'youtube', 'instagram', 'douyin', 'xhs'] }),
        collectProfile: async () => {
          if (mode === 'runtime_unavailable') {
            return { ok: false, status: 'runtime_unavailable', reasonCode: 'social_runtime_unavailable', message: 'runtime stopped' }
          }
          if (mode === 'needs_human_auth') {
            return { ok: false, status: 'needs_human_auth', reasonCode: 'needs_human_auth', message: 'login required' }
          }
          if (mode === 'skipped_risk') {
            return { ok: false, status: 'skipped_risk', reasonCode: 'circuit-open', message: 'circuit open' }
          }
          return {
            ok: true,
            profile: { nickname: 'Recovered', avatar_url: null, bio: null, followers: 100, posts_count: 1 },
            posts: [],
          }
        },
      }),
    })

    let service
    const scheduler = createRivalRefreshScheduler({
      store,
      remote,
      runCycle: (input) => service.runCycle(input),
    })
    service = createRivalAccountsService({ store, remote, scheduler })

    // Pre-create a daily-cap paused account with stale cap errors and a FUTURE scheduled due time
    const pausedAcc = store.addAccount({
      platform: 'tiktok',
      external_id: '@paused_acc',
      external_id_kind: 'handle',
      handle: '@paused_acc',
      profile_url: 'https://www.tiktok.com/@paused_acc',
      refresh_interval_hours: 24,
      refresh_state: 'paused',
      error_code: 'global-daily-cap',
      error_message: '今日云端采集额度已用完',
      next_auto_refresh_at: new Date(Date.now() + 3_600_000).toISOString(),
    })

    // First failure mode: runtime_unavailable -> backoff
    const a1 = (await service.importAccount({ url: 'https://www.tiktok.com/@tt_fail_rt' })).account
    await scheduler.settled()
    const afterRt = store.getAccount(a1.id)
    assert.equal(afterRt.refresh_state, 'backoff')
    assert.equal(afterRt.error_code, RIVAL_ERROR_CODES.SOCIAL_RUNTIME_UNAVAILABLE)

    // Second failure mode: needs_human_auth -> terminal error
    mode = 'needs_human_auth'
    const a2 = (await service.importAccount({ url: 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4' })).account
    await scheduler.settled()
    const afterAuth = store.getAccount(a2.id)
    assert.equal(afterAuth.refresh_state, 'error')
    assert.equal(afterAuth.error_code, RIVAL_ERROR_CODES.SOCIAL_NEEDS_AUTH)
    assert.equal(afterAuth.next_auto_refresh_at, null)

    // Third failure mode: skipped_risk -> backoff
    mode = 'skipped_risk'
    const a3 = (await service.importAccount({ url: 'https://x.com/x_risk' })).account
    await scheduler.settled()
    const afterRisk = store.getAccount(a3.id)
    assert.equal(afterRisk.refresh_state, 'backoff')
    assert.equal(afterRisk.error_code, RIVAL_ERROR_CODES.SOCIAL_RISK_BLOCKED)

    // Switching to recovery + calling tick() must clear cap errors, reset due time, and unpark paused account
    mode = 'recover'
    const tickRes = scheduler.tick(Date.now())
    assert.ok(tickRes.due.includes(pausedAcc.id), 'tick must unpark daily-cap paused account even with future next_auto_refresh_at when omnimuxSocial is active')
    await scheduler.settled()
    const recovered = store.getAccount(pausedAcc.id)
    assert.equal(recovered.refresh_state, 'idle')
    assert.equal(recovered.error_code, null)
    assert.equal(recovered.error_message, null)
  })

  it('recognizes Douyin/XHS video CDN stream URLs and avoids duplicating cover_url into image attachments in parseSocialMeta', () => {
    const dyMeta = parseSocialMeta({
      title: 'Douyin Demo Video',
      text: 'Douyin Demo Body',
      cover_url: 'https://p3-sign.douyinpic.com/cover.jpg',
      video_url: 'https://v3-web.douyinvod.com/stream/abc123',
      images: [],
      duration: 18,
      type: 'video',
    })
    assert.equal(dyMeta.video_url, 'https://v3-web.douyinvod.com/stream/abc123')
    assert.equal(dyMeta.cover_url, 'https://p3-sign.douyinpic.com/cover.jpg')
    assert.deepEqual(dyMeta.media_items, [{ type: 'video', url: 'https://v3-web.douyinvod.com/stream/abc123' }])

    const xhsMeta = parseSocialMeta({
      title: 'XHS Demo Video',
      text: 'XHS Demo Video',
      cover_url: 'https://sns-webpic-qc.xhscdn.com/poster.jpg',
      video_url: 'https://sns-video-bd.xhscdn.com/stream/xyz789',
      images: [],
      type: 'video',
    })
    assert.equal(xhsMeta.video_url, 'https://sns-video-bd.xhscdn.com/stream/xyz789')
    assert.deepEqual(xhsMeta.media_items, [{ type: 'video', url: 'https://sns-video-bd.xhscdn.com/stream/xyz789' }])
  })
})
