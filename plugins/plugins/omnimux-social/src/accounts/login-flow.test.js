import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { PLATFORM_LOGIN_URLS, SUPPORTED_PLATFORMS } from '../constants.js'
import { PLATFORM_LOGIN_SPECS, createLoginFlowManager, extractIdentityFromSnapshot } from './login-flow.js'
import { createAccountsStore } from './store.js'

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-login-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Multi-platform interactive login flow, auto-import, forceReauth & auto-close', () => {
  it('classifies logged-in identity, login gates, and CAPTCHA blocks across all 10 platforms', () => {
    const positiveCases = [
      {
        platform: 'tiktok',
        url: 'https://www.tiktok.com/',
        cookies: [{ name: 'sessionid', value: 'tt1' }],
        dom: { url: 'https://www.tiktok.com/', extra: { tiktokUser: { uniqueId: 'tiktok_demo', nickName: 'DemoCreator', uid: '123' } } },
        expectedHandle: '@tiktok_demo',
      },
      {
        platform: 'x',
        url: 'https://x.com/home',
        cookies: [{ name: 'auth_token', value: 'xtok' }],
        dom: { url: 'https://x.com/home', xProfileHref: '/omnimux_dev', xSwitcherText: 'OmniMux\n@omnimux_dev' },
        expectedHandle: '@omnimux_dev',
      },
      {
        platform: 'youtube',
        url: 'https://studio.youtube.com/channel/UC1',
        cookies: [{ name: 'SAPISID', value: 'ytsid' }],
        dom: { url: 'https://studio.youtube.com/channel/UC1', ytAvatarPresent: true, ytChannelName: '@omnichannel' },
        expectedHandle: '@omnichannel',
      },
      {
        platform: 'instagram',
        url: 'https://www.instagram.com/',
        cookies: [{ name: 'sessionid', value: 'igsid' }, { name: 'ds_user_id', value: '9988' }],
        dom: { url: 'https://www.instagram.com/', igProfileHref: '/omni_ig/' },
        expectedHandle: '@omni_ig',
      },
      {
        platform: 'facebook',
        url: 'https://www.facebook.com/',
        cookies: [{ name: 'c_user', value: '100099' }],
        dom: { url: 'https://www.facebook.com/', fbProfileName: 'Your profile' },
      },
      {
        platform: 'douyin',
        url: 'https://creator.douyin.com/creator-micro/home',
        cookies: [{ name: 'sessionid', value: 'dysid' }],
        dom: { url: 'https://creator.douyin.com/creator-micro/home', extra: { douyinUser: { uniqueId: 'dy_creator', nick: '抖音创作者', uid: '77' } } },
        expectedHandle: '@dy_creator',
      },
      {
        platform: 'xhs',
        url: 'https://creator.xiaohongshu.com/new/home',
        cookies: [{ name: 'web_session', value: 'xhssid' }],
        dom: { url: 'https://creator.xiaohongshu.com/new/home', extra: { xhsUser: { redId: 'xhs888', nickname: '小红书测试', userId: 'u88' } } },
        expectedHandle: '@xhs888',
      },
      {
        platform: 'kuaishou',
        url: 'https://cp.kuaishou.com/profile',
        cookies: [{ name: 'kuaishou.server.web_st', value: 'ksst' }, { name: 'userId', value: 'ks55' }],
        dom: { url: 'https://cp.kuaishou.com/profile', creatorName: '快手达人' },
      },
      {
        platform: 'wechat-channels',
        url: 'https://channels.weixin.qq.com/platform',
        cookies: [{ name: 'sessionid', value: 'wcsid' }, { name: 'wxuin', value: 'wx44' }],
        dom: { url: 'https://channels.weixin.qq.com/platform', creatorName: '微信视频号' },
      },
      {
        platform: 'bilibili',
        url: 'https://member.bilibili.com/platform/home',
        cookies: [{ name: 'SESSDATA', value: 'bili1' }, { name: 'DedeUserID', value: '6677' }],
        dom: { url: 'https://member.bilibili.com/platform/home', creatorName: 'B站UP' },
      },
    ]

    assert.equal(positiveCases.length, SUPPORTED_PLATFORMS.length)
    for (const c of positiveCases) {
      const out = extractIdentityFromSnapshot(c)
      assert.equal(out.loggedIn, true, `expected ${c.platform} loggedIn=true`)
      assert.equal(out.blocked, false)
      if (c.expectedHandle) assert.equal(out.handle, c.expectedHandle)
    }

    const gated = extractIdentityFromSnapshot({
      platform: 'youtube',
      url: 'https://accounts.google.com/ServiceLogin?service=youtube',
      cookies: [],
      dom: { url: 'https://accounts.google.com/ServiceLogin?service=youtube', bodyText: 'Sign in' },
    })
    assert.equal(gated.loggedIn, false)

    const captcha = extractIdentityFromSnapshot({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/verify',
      cookies: [],
      dom: { url: 'https://www.tiktok.com/verify', bodyText: 'Verify you are human' },
    })
    assert.equal(captcha.loggedIn, false)
    assert.equal(captcha.blocked, true)

    // Logged-out public feeds containing other creators' links/names must NOT false-positive loggedIn=true
    const ttPublicFeed = extractIdentityFromSnapshot({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/',
      cookies: [],
      dom: { url: 'https://www.tiktok.com/', tiktokProfileHref: '/@random_fyp_creator', bodyText: 'For You' },
    })
    assert.equal(ttPublicFeed.loggedIn, false)
    assert.equal(ttPublicFeed.handle, null)

    const igPublicFeed = extractIdentityFromSnapshot({
      platform: 'instagram',
      url: 'https://www.instagram.com/',
      cookies: [],
      dom: { url: 'https://www.instagram.com/', igProfileHref: '/random_ig_creator/', bodyText: 'Sign up' },
    })
    assert.equal(igPublicFeed.loggedIn, false)
    assert.equal(igPublicFeed.handle, null)

    const dyPublicFeed = extractIdentityFromSnapshot({
      platform: 'douyin',
      url: 'https://www.douyin.com/',
      cookies: [],
      dom: { url: 'https://www.douyin.com/', creatorName: '热门博主', bodyText: '推荐' },
    })
    assert.equal(dyPublicFeed.loggedIn, false)
    assert.equal(dyPublicFeed.handle, null)
  })

  it('auto-imports account handle on login completion, supports forceReauth cookie clear, and closes browser via stopProfile in finally', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const stopped = []
    const openedUrls = []
    let cookiesCleared = 0
    let pollStep = 0

    const driver = {
      upsertProfile: async ({ name }) => ({ ok: true, profile: { id: 'prof_auto_1', name } }),
      openUrl: async ({ profileId, url, cdp, background }) => {
        openedUrls.push({ profileId, url, cdp, background })
        return { ok: true }
      },
      stopProfile: async ({ id }) => {
        stopped.push(id)
        return { ok: true }
      },
      openCdpPage: async () => ({
        evalMain: async () => {
          pollStep += 1
          if (pollStep < 2) {
            return { url: 'https://www.tiktok.com/login', bodyText: 'Log in' }
          }
          return {
            url: 'https://www.tiktok.com/',
            bodyText: 'For You',
            extra: { tiktokUser: { uniqueId: 'tiktok_demo', nickName: 'DemoCreator', uid: 'uid_56' } },
          }
        },
        getCookies: async () => (pollStep < 2 ? [] : [{ name: 'sessionid', value: 'tt-live' }]),
        clearCookies: async () => { cookiesCleared += 1 },
        dispose: async () => {},
      }),
    }

    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 5,
      settleDelayMs: 5,
      defaultTimeoutMs: 5000,
    })

    const res = await loginFlow.startLogin({ platform: 'tiktok', group: 'e2e', autoClose: true }, { caller: 'ui' })
    assert.equal(res.ok, true)

    let session = null
    for (let i = 0; i < 40; i += 1) {
      session = loginFlow.getSession(res.session.id)
      if (session.status === 'completed') break
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(session.status, 'completed')
    assert.equal(session.account.handle, '@tiktok_demo')
    assert.equal(session.account.displayName, 'DemoCreator')
    assert.equal(session.account.platformUid, 'uid_56')
    assert.equal(session.account.loginState, 'logged_in')
    assert.deepEqual(stopped, ['prof_auto_1'])

    // Now test forceReauth on the existing account clearing cookies before navigation
    pollStep = 0
    const reauth = await loginFlow.startLogin({ accountId: session.account.id, forceReauth: true, autoClose: true }, { caller: 'ui' })
    let s2 = null
    for (let i = 0; i < 40; i += 1) {
      s2 = loginFlow.getSession(reauth.session.id)
      if (s2.status === 'completed') break
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(s2.status, 'completed')
    assert.equal(cookiesCleared, 1)
    assert.equal(openedUrls.some((o) => o.url === 'about:blank'), true)
    assert.equal(stopped.length, 2)
    await loginFlow.dispose()
  })

  it('cancels waiting login session cleanly and closes container in finally', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const stopped = []
    const driver = {
      upsertProfile: async () => ({ ok: true, profile: { id: 'prof_cancel' } }),
      openUrl: async () => ({ ok: true }),
      stopProfile: async ({ id }) => { stopped.push(id); return { ok: true } },
      openCdpPage: async () => ({
        evalMain: async () => ({ url: 'https://x.com/i/flow/login', bodyText: 'Sign in' }),
        getCookies: async () => [],
        dispose: async () => {},
      }),
    }
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 25,
      settleDelayMs: 5,
    })
    const started = await loginFlow.startLogin({ platform: 'x', autoClose: true }, { caller: 'ui' })
    const cancelled = await loginFlow.cancelSession(started.session.id)
    assert.equal(cancelled.session.status, 'cancelled')
    await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(stopped, ['prof_cancel'])
    await loginFlow.dispose()
  })

  it('fails closed on forceReauth when CDP cookie clearing is unavailable and cleans up running browser', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const stopped = []
    const driver = {
      upsertProfile: async () => ({ ok: true, profile: { id: 'prof_reauth_fail' } }),
      openUrl: async () => ({ ok: true }),
      stopProfile: async ({ id }) => { stopped.push(id); return { ok: true } },
      openCdpPage: async () => { throw new Error('CDP attach refused') },
    }
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 10,
      settleDelayMs: 5,
    })
    await assert.rejects(
      () => loginFlow.startLogin({ platform: 'tiktok', forceReauth: true, autoClose: true }, { caller: 'ui' }),
      /CDP attach refused/,
    )
    assert.deepEqual(stopped, ['prof_reauth_fail'])
    await loginFlow.dispose()
  })

  it('routes all 10 platforms directly to login pages and keeps initial login URLs unauthenticated', async () => {
    assert.deepEqual(Object.keys(PLATFORM_LOGIN_URLS).sort(), [...SUPPORTED_PLATFORMS].sort())

    assert.equal(PLATFORM_LOGIN_URLS.tiktok, 'https://www.tiktok.com/login')
    assert.equal(PLATFORM_LOGIN_URLS.instagram, 'https://www.instagram.com/accounts/login/')
    assert.equal(PLATFORM_LOGIN_URLS.xhs, 'https://creator.xiaohongshu.com/login')
    assert.equal(
      PLATFORM_LOGIN_URLS.kuaishou,
      'https://passport.kuaishou.com/pc/account/login/?sid=kuaishou.web.cp.api&callback=https%3A%2F%2Fcp.kuaishou.com%2Frest%2Finfra%2Fsts%3FfollowUrl%3Dhttps%253A%252F%252Fcp.kuaishou.com%252Fprofile%26setRootDomain%3Dtrue',
    )
    assert.equal(PLATFORM_LOGIN_URLS['wechat-channels'], 'https://channels.weixin.qq.com/login.html')

    for (const platform of SUPPORTED_PLATFORMS) {
      const loginUrl = PLATFORM_LOGIN_URLS[platform]
      assert.ok(typeof loginUrl === 'string' && loginUrl.startsWith('https://'), `${platform} loginUrl must use https`)
      assert.equal(loginUrl.endsWith('/explore'), false, `${platform} loginUrl must not point to /explore feed`)
      if (platform !== 'douyin') {
        assert.equal(
          PLATFORM_LOGIN_SPECS[platform].loginUrlRe.test(loginUrl),
          true,
          `${platform} loginUrl "${loginUrl}" must match loginUrlRe`,
        )
      }
      const snapshot = extractIdentityFromSnapshot({
        platform,
        url: loginUrl,
        cookies: [],
        dom: { url: loginUrl, bodyText: '' },
      })
      assert.equal(snapshot.loggedIn, false, `${platform} loginUrl must classify unauthenticated as loggedIn=false`)
    }

    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const openedUrls = []
    const driver = {
      upsertProfile: async ({ name }) => ({ ok: true, profile: { id: `prof_${name}`, name } }),
      openUrl: async ({ profileId, url, waitUntilLoad }) => {
        openedUrls.push({ profileId, url, waitUntilLoad })
        return { ok: true }
      },
      stopProfile: async () => ({ ok: true }),
      openCdpPage: async ({ urlHint }) => ({
        evalMain: async () => ({ url: `https://${urlHint}/login`, bodyText: 'Sign in' }),
        getCookies: async () => [],
        dispose: async () => {},
      }),
    }

    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 50,
      settleDelayMs: 5,
    })

    try {
      for (const platform of ['tiktok', 'instagram', 'xhs', 'kuaishou', 'wechat-channels']) {
        const res = await loginFlow.startLogin({ platform, autoClose: true }, { caller: 'ui' })
        assert.equal(res.ok, true)
        const nav = openedUrls[openedUrls.length - 1]
        assert.equal(nav.url, PLATFORM_LOGIN_URLS[platform])
        assert.equal(nav.waitUntilLoad, false)
        await loginFlow.cancelSession(res.session.id)
      }
    } finally {
      await loginFlow.dispose()
    }
  })
})
