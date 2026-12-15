import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as collectorModule from './target-collector.js'
import {
  assertPlatformTargetUrl,
  createTargetDataCollector,
} from './target-collector.js'
import * as urlModule from './target-url.js'
import { createTargetCarrierResolver } from './target-carrier.js'
import { runPostCollection } from './target-post-cdp.js'
import { SocialError } from '../errors.js'

describe('TargetDataCollector facade contract', () => {
  it('preserves exact 2 module exports, identity re-export, and 3 instance methods', () => {
    assert.deepEqual(
      Object.keys(collectorModule).sort(),
      ['assertPlatformTargetUrl', 'createTargetDataCollector'],
    )
    assert.equal(assertPlatformTargetUrl, urlModule.assertPlatformTargetUrl)

    const inst = createTargetDataCollector({
      driver: {},
      accountsStore: {},
      sessionPool: {},
      configStore: {},
      logger: {},
    })
    assert.deepEqual(Object.keys(inst).sort(), ['collectPost', 'collectProfile', 'getCapabilities'])
    assert.deepEqual(inst.getCapabilities().platforms, urlModule.TARGET_DATA_PLATFORMS)
  })
})

describe('target-url helpers', () => {
  it('validates platforms, segments, target URLs, post IDs, and normalizes profile success payloads', () => {
    assert.equal(urlModule.normalizeTargetPlatform('twitter'), 'x')
    assert.throws(
      () => urlModule.normalizeTargetPlatform('kuaishou'),
      (err) => err instanceof SocialError && err.code === 'platform-unsupported',
    )

    assert.equal(urlModule.assertSafeSegment('  @creator_name ', 'handle', { stripLeadingAt: true }), 'creator_name')
    assert.throws(() => urlModule.assertSafeSegment('../etc', 'handle'), SocialError)
    assert.throws(() => urlModule.assertSafeSegment('a/b', 'handle'), SocialError)
    assert.throws(() => urlModule.assertSafeSegment('bad\x01seg', 'handle'), SocialError)

    assert.throws(() => urlModule.assertPlatformTargetUrl('tiktok', 'ftp://www.tiktok.com/@a'), SocialError)
    assert.throws(() => urlModule.assertPlatformTargetUrl('tiktok', 'https://user:pass@www.tiktok.com/@a'), SocialError)
    assert.throws(() => urlModule.assertPlatformTargetUrl('tiktok', 'http://127.0.0.1/@a'), SocialError)
    assert.throws(() => urlModule.assertPlatformTargetUrl('tiktok', 'https://evil-example.com/@a'), SocialError)
    assert.equal(
      urlModule.assertPlatformTargetUrl('tiktok', 'https://www.tiktok.com/@alice'),
      'https://www.tiktok.com/@alice',
    )

    assert.equal(
      urlModule.resolveValidatedTargetUrl('douyin', { externalId: 'MS4wLjAB' }),
      'https://www.douyin.com/user/MS4wLjAB',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('xhs', { externalId: '5f123456' }),
      'https://www.xiaohongshu.com/user/profile/5f123456',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('youtube', { externalId: 'UCabcdefghijklmnopqrstuv' }),
      'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/videos',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('youtube', { handle: 'mkbhd' }),
      'https://www.youtube.com/@mkbhd/videos',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('tiktok', { handle: 'alice' }),
      'https://www.tiktok.com/@alice',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('x', { handle: 'jack' }),
      'https://x.com/jack',
    )
    assert.equal(
      urlModule.resolveValidatedTargetUrl('instagram', { handle: 'nasa' }),
      'https://www.instagram.com/nasa/',
    )

    assert.equal(urlModule.extractPostIdFromUrl('x', 'https://x.com/jack/status/1234567890'), '1234567890')
    assert.equal(urlModule.extractPostIdFromUrl('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')

    const res = urlModule.buildProfileSuccessResponse({
      canonicalPlatform: 'x',
      publicCarrier: { kind: 'anonymous_profile', accountId: null, profileId: 'p-1', handle: null },
      safeProfileUrl: 'https://x.com/jack',
      safeHandle: 'jack',
      safeLimit: 1,
      collectedAt: '2026-12-13T00:00:00.000Z',
      outcome: {
        profileInfo: { nickname: 'Jack', bio: 'Hello' },
        profileStats: { followerCount: 42 },
        items: [
          { itemId: 'post-1', title: 'First', url: 'https://x.com/jack/status/1', images: ['https://pbs.twimg.com/media/a.jpg'] },
          { itemId: 'post-2', title: 'Second' },
        ],
      },
    })
    assert.equal(res.ok, true)
    assert.equal(res.posts.length, 1)
    assert.equal(res.posts.at(0)?.type, 'image')
    assert.equal(res.profile.handle, '@jack')
  })
})

describe('target-carrier resolver', () => {
  it('enforces runtime guards, caller agent_usable check, explicit carrier failure states, and lock order', async () => {
    const accountsMap = new Map([
      ['acc-disabled', { id: 'acc-disabled', handle: 'disabled', agent_usable: false }],
      ['acc-arch', { id: 'acc-arch', handle: 'arch', agent_usable: true, status: 'archived' }],
      ['acc-paused', { id: 'acc-paused', handle: 'paused', agent_usable: true, status: 'paused' }],
      ['acc-noprof', { id: 'acc-noprof', handle: 'noprof', agent_usable: true, status: 'active', profileId: null }],
      ['acc-reauth', { id: 'acc-reauth', handle: 'reauth', agent_usable: true, status: 'active', profileId: 'p1', loginState: 'needs_login' }],
    ])

    let runtimeStatus = { sidecar: { userStopped: true } }
    const resolver = createTargetCarrierResolver({
      accountsStore: {
        getById: async (id) => accountsMap.get(id),
        list: async () => [...accountsMap.values()],
      },
      driver: {
        getRuntimeStatus: async () => runtimeStatus,
        ensureReady: async () => ({ ok: true, ready: false }),
        listProfiles: async () => ({ profiles: [{ id: 'p1' }] }),
        listProxies: async () => ({ proxies: [] }),
      },
      riskController: { getOverview: async () => ({ accounts: [] }) },
      logger: { warn: () => {} },
    })

    const stopped = await resolver.ensureRuntimeReady('tiktok')
    assert.equal(stopped.ok, false)
    assert.equal(stopped.reasonCode, 'social_runtime_unavailable')

    runtimeStatus = { agent: { installed: true }, core: { installed: false }, sidecar: { running: false } }
    const noCore = await resolver.ensureRuntimeReady('tiktok')
    assert.equal(noCore.ok, false)

    runtimeStatus = { agent: { installed: true }, core: { installed: true }, sidecar: { running: false } }
    const notReady = await resolver.ensureRuntimeReady('tiktok')
    assert.equal(notReady.ok, false)

    assert.equal((await resolver.checkExplicitAgentAccountUsable('tiktok', 'acc-disabled', 'ui')), null)
    const blocked = await resolver.checkExplicitAgentAccountUsable('tiktok', 'acc-disabled', 'agent')
    assert.equal(blocked?.reasonCode, 'account-not-usable')

    assert.equal((await resolver.resolveCarrier({ platform: 'tiktok', accountId: 'acc-arch' })).reasonCode, 'account_archived')
    assert.equal((await resolver.resolveCarrier({ platform: 'tiktok', accountId: 'acc-paused' })).reasonCode, 'account_paused')
    assert.equal((await resolver.resolveCarrier({ platform: 'tiktok', accountId: 'acc-noprof' })).reasonCode, 'no_profile_bound')
    assert.equal((await resolver.resolveCarrier({ platform: 'tiktok', accountId: 'acc-reauth' })).reasonCode, 'needs_human_auth')

    const wildcardBlocked = await resolver.resolveCarrier({
      platform: 'tiktok',
      allowAnonymousProfile: false,
      caller: 'agent',
    })
    assert.equal(wildcardBlocked.reasonCode, 'needs_human_auth')

    const order = []
    await Promise.all([
      resolver.withProfileLock('lock-1', async () => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        order.push('first')
      }),
      resolver.withProfileLock('lock-1', async () => {
        order.push('second')
      }),
    ])
    assert.deepEqual(order, ['first', 'second'])
  })
})

describe('target-post-cdp runner', () => {
  it('handles missing CDP, human-auth challenge, and extracts normalized post metadata via injected cdpSession', async () => {
    const unavailable = await runPostCollection({
      canonicalPlatform: 'x',
      safeUrl: 'https://x.com/jack/status/123456',
      carrier: { profileId: 'p-1', account: null, profile: { id: 'p-1' }, proxy: null },
      driver: {},
      sessionPool: null,
      logger: { debug: () => {}, warn: () => {} },
    })
    assert.equal(unavailable.ok, false)
    assert.equal(unavailable.reasonCode, 'cdp_unavailable')

    const mockCdpChallenge = {
      call: async () => ({}),
      evalMain: async () => ({
        url: 'https://x.com/i/flow/login',
        title: 'Log in to X',
        text: 'Sign in to continue',
        wafMarker: 'anti_bot_waf_challenge',
      }),
    }
    const challenged = await runPostCollection({
      canonicalPlatform: 'x',
      safeUrl: 'https://x.com/jack/status/123456',
      carrier: { profileId: 'p-1', account: null, profile: { id: 'p-1' }, proxy: null },
      cdpSession: mockCdpChallenge,
      driver: {},
      sessionPool: null,
      logger: { debug: () => {}, warn: () => {} },
    })
    assert.equal(challenged.ok, false)
    assert.equal(challenged.reasonCode, 'needs_human_auth')

    const mockCdpOk = {
      call: async () => ({}),
      evalMain: async () => ({
        url: 'https://x.com/jack/status/123456',
        title: 'Post title',
        text: 'Normal post body',
        wafMarker: '',
        ogTitle: 'OG Post Title',
        ogDesc: 'OG Description',
        ogImage: 'https://pbs.twimg.com/media/cover.jpg',
        authorName: 'Jack',
        tweetText: 'Tweet body',
        domImages: ['https://pbs.twimg.com/media/photo1.jpg'],
      }),
    }
    const ok = await runPostCollection({
      canonicalPlatform: 'x',
      safeUrl: 'https://x.com/jack/status/123456',
      carrier: { profileId: 'p-1', account: null, profile: { id: 'p-1' }, proxy: null },
      cdpSession: mockCdpOk,
      driver: {},
      sessionPool: null,
      logger: { debug: () => {}, warn: () => {} },
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.source, 'cdp_dom')
    assert.equal(ok.data.title, 'OG Post Title')
    assert.equal(ok.data.text, 'Tweet body')
    assert.equal(ok.data.type, 'image')
    assert.deepEqual(ok.data.images, [
      'https://pbs.twimg.com/media/photo1.jpg',
      'https://pbs.twimg.com/media/cover.jpg',
    ])
  })
})
