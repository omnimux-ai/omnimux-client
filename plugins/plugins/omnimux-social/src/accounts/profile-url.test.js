import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createConfigStore } from '../engine/config-store.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { PLATFORM_HOME_URLS, resolveAccountProfileUrl, validateNavigationUrl } from './profile-url.js'
import { createAccountsStore } from './store.js'

const dirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-profurl-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Account homepage URL resolution and browser launch navigation', () => {
  it('resolves valid https homepage URLs across all 10 platforms and sanitizes placeholders/malformed handles', () => {
    assert.deepEqual(Object.keys(PLATFORM_HOME_URLS).sort(), [...SUPPORTED_PLATFORMS].sort())

    const safeHandleArb = fc
      .stringMatching(/^[a-zA-Z0-9._-]{1,24}$/)
      .filter((s) => s !== '.' && s !== '..' && !/_user$/i.test(s) && !/_\d{6,}$/.test(s))
    const platformArb = fc.constantFrom(...SUPPORTED_PLATFORMS, 'xiaohongshu', 'twitter', 'shipinhao')

    fc.assert(
      fc.property(platformArb, safeHandleArb, fc.stringMatching(/^\d{6,12}$/), (platform, rawHandle, numericUid) => {
        const canonical = platform === 'xiaohongshu'
          ? 'xhs'
          : platform === 'twitter'
            ? 'x'
            : platform === 'shipinhao'
              ? 'wechat-channels'
              : platform
        const url = resolveAccountProfileUrl({
          platform,
          handle: `@${rawHandle}`,
          platformUid: numericUid,
        })
        assert.equal(typeof url, 'string')
        const parsed = new URL(url)
        assert.equal(parsed.protocol, 'https:')

        if (canonical === 'tiktok') assert.equal(url, `https://www.tiktok.com/@${encodeURIComponent(rawHandle)}`)
        if (canonical === 'x') assert.equal(url, `https://x.com/${encodeURIComponent(rawHandle)}`)
        if (canonical === 'youtube') assert.equal(url, `https://www.youtube.com/@${encodeURIComponent(rawHandle)}`)
        if (canonical === 'instagram') assert.equal(url, `https://www.instagram.com/${encodeURIComponent(rawHandle)}/`)
        if (canonical === 'facebook') assert.equal(url, `https://www.facebook.com/${encodeURIComponent(rawHandle)}`)
        if (canonical === 'douyin') assert.equal(url, PLATFORM_HOME_URLS.douyin)
        if (canonical === 'xhs') assert.equal(url, `https://www.xiaohongshu.com/user/profile/${numericUid}`)
        if (canonical === 'kuaishou') assert.equal(url, PLATFORM_HOME_URLS.kuaishou)
        if (canonical === 'wechat-channels') assert.equal(url, PLATFORM_HOME_URLS['wechat-channels'])
        if (canonical === 'bilibili') assert.equal(url, `https://space.bilibili.com/${numericUid}`)
      }),
      { seed: 737, numRuns: 60 },
    )

    // Placeholder handles, emails, and malformed path tokens must fall back safely
    const badHandleKinds = fc.constantFrom(
      (p) => `@${p}_user`,
      (p) => `@${p}_123456789`,
      () => '@owner@example.com',
      () => '@bad/segment',
      () => '@bad?k=v',
      () => '@bad#frag',
      () => '@has space',
      () => '.',
      () => '..',
      () => '',
    )
    fc.assert(
      fc.property(fc.constantFrom('tiktok', 'x', 'youtube', 'instagram', 'facebook'), badHandleKinds, (platform, mkBad) => {
        const url = resolveAccountProfileUrl({ platform, handle: mkBad(platform) })
        assert.equal(url, PLATFORM_HOME_URLS[platform])
      }),
      { seed: 738, numRuns: 60 },
    )

    assert.equal(resolveAccountProfileUrl({ platform: 'facebook', handle: '@facebook_user', platformUid: '10008899' }), 'https://www.facebook.com/profile.php?id=10008899')
    assert.equal(resolveAccountProfileUrl({ platform: 'xhs', handle: '@xhs_user', platformUid: 'short' }), PLATFORM_HOME_URLS.xhs)
    assert.equal(resolveAccountProfileUrl({ platform: 'bilibili', handle: '@bilibili_user', platformUid: 'not_digits' }), PLATFORM_HOME_URLS.bilibili)
    assert.equal(resolveAccountProfileUrl({ platform: 'unknown_net', handle: '@demo' }), null)
    assert.equal(resolveAccountProfileUrl(null), null)

    assert.equal(validateNavigationUrl(''), null)
    assert.equal(validateNavigationUrl(undefined), null)
    assert.equal(validateNavigationUrl('https://www.tiktok.com/@studio_us'), 'https://www.tiktok.com/@studio_us')
    assert.throws(() => validateNavigationUrl('javascript:alert(1)'), (err) => err instanceof SocialError && err.code === 'invalid-input')
    assert.throws(() => validateNavigationUrl('file:///etc/hosts'), (err) => err instanceof SocialError && err.code === 'invalid-input')
  })

  it('navigates launch_browser and bound launch_profile to account homepage via openUrl while preserving custom start_urls and safe fallback', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })

    const openCalls = []
    const launchCalls = []
    const focusCalls = []
    let nextReused = false

    const profiles = [
      { id: 'prof_tt', name: 'TT Demo', proxy_id: 'px1', start_urls: [] },
      { id: 'prof_custom', name: 'Custom Start', proxy_id: 'px1', start_urls: ['https://studio.youtube.com/'] },
      { id: 'prof_standalone', name: 'Standalone', proxy_id: 'px1', start_urls: [] },
    ]

    const driver = {
      getRuntimeStatus: async () => ({ driver: 'pibrowse', sidecar: { running: true }, platform: {}, agent: {}, core: {}, widevine: {}, mcp: {}, installer: {}, paths: {}, stats: {} }),
      listProfiles: async () => ({ profiles, trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px1', host: '1.1.1.1', port: 8080, last_country: 'US', last_ip: '198.51.100.10' }] }),
      openUrl: async (args) => {
        openCalls.push(args)
        const reused = nextReused
        nextReused = false
        return { ok: true, profileId: args.profileId, url: args.url, reused, launch: { pid: 4001 } }
      },
      launchProfile: async (args) => {
        launchCalls.push(args)
        return { ok: true, id: args.id, profileId: args.id, reused: false, launch: { pid: 4002 } }
      },
      focusProfile: async (args) => {
        focusCalls.push(args)
        return { ok: true, id: args.id, focused: true }
      },
    }

    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
    })
    const http = createHttpHandler(dispatcher)

    const ttAcc = await accountsStore.create({
      platform: 'tiktok',
      handle: '@demo_creator',
      profileId: 'prof_tt',
      proxyId: 'px1',
    })
    await accountsStore.create({
      platform: 'youtube',
      handle: '@yt_studio',
      profileId: 'prof_custom',
      proxyId: 'px1',
    })

    // 1. Account launch_browser navigates directly to TikTok homepage over HTTP route
    const launchRes = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${ttAcc.id}/launch`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(launchRes.status, 200)
    assert.equal(launchRes.body.url, 'https://www.tiktok.com/@demo_creator')
    assert.equal(openCalls.length, 1)
    assert.deepEqual(openCalls[0], {
      profileId: 'prof_tt',
      url: 'https://www.tiktok.com/@demo_creator',
      background: false,
      cdp: true,
      reuseIfRunning: true,
      waitUntilLoad: false,
    })
    assert.equal(focusCalls.length, 0)

    // 2. Reused running container brings window to front via focusProfile
    nextReused = true
    const reusedRes = await dispatcher.manageAccount({ action: 'launch_browser', accountId: ttAcc.id }, { caller: 'ui' })
    assert.equal(reusedRes.reused, true)
    assert.equal(focusCalls.length, 1)
    assert.equal(focusCalls[0].id, 'prof_tt')

    // 3. Explicit URL override works and unsafe URL is rejected
    const overrideRes = await dispatcher.manageAccount({
      action: 'launch_browser',
      accountId: ttAcc.id,
      url: 'https://www.tiktok.com/tiktokstudio/content',
    }, { caller: 'agent' })
    assert.equal(overrideRes.url, 'https://www.tiktok.com/tiktokstudio/content')
    await assert.rejects(
      () => dispatcher.manageAccount({ action: 'launch_browser', accountId: ttAcc.id, url: 'javascript:alert(1)' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    // 4. Sibling path: manageRuntime launch_profile navigates bound account homepage when start_urls is empty
    const profBoundRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/profiles/prof_tt/launch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(profBoundRes.status, 200)
    assert.equal(profBoundRes.body.url, 'https://www.tiktok.com/@demo_creator')

    // 5. Profile with explicit start_urls keeps native launchProfile behavior
    const customStartRes = await dispatcher.manageRuntime({ action: 'launch_profile', id: 'prof_custom' }, { caller: 'ui' })
    assert.equal(customStartRes.ok, true)
    assert.equal(launchCalls.some((c) => c.id === 'prof_custom'), true)

    // 6. Unbound standalone profile keeps native launchProfile behavior
    await dispatcher.manageRuntime({ action: 'launch_profile', id: 'prof_standalone' }, { caller: 'ui' })
    assert.equal(launchCalls.some((c) => c.id === 'prof_standalone'), true)

    // 7. Minimal mock driver without openUrl falls back to driver.launchProfile with url
    const fallbackLaunchCalls = []
    const fallbackFocusCalls = []
    const fallbackDispatcher = createSocialDispatcher({
      driver: {
        listProfiles: async () => ({ profiles: [], trash: [], groups: [] }),
        listProxies: async () => ({ proxies: [] }),
        launchProfile: async (args) => {
          fallbackLaunchCalls.push(args)
          return { ok: true, reused: true, launch: { pid: 5001 } }
        },
        focusProfile: async (args) => {
          fallbackFocusCalls.push(args)
          return { ok: true }
        },
      },
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
    })
    const fbRes = await fallbackDispatcher.manageAccount({ action: 'launch_browser', accountId: ttAcc.id }, { caller: 'ui' })
    assert.equal(fbRes.url, 'https://www.tiktok.com/@demo_creator')
    assert.deepEqual(fallbackLaunchCalls, [{ id: 'prof_tt', url: 'https://www.tiktok.com/@demo_creator', cdp: true }])
    assert.deepEqual(fallbackFocusCalls, [{ id: 'prof_tt' }])
  })
})
