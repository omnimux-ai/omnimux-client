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
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-login-urls-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Platform direct login URL contracts across all 10 platforms', () => {
  it('routes all 10 platforms directly to login pages, stays loggedIn=false initially, and launches login via driver.openUrl', async () => {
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
      for (const platform of SUPPORTED_PLATFORMS) {
        const res = await loginFlow.startLogin({ platform, autoClose: true }, { caller: 'ui' })
        assert.equal(res.ok, true)
        const nav = openedUrls[openedUrls.length - 1]
        assert.equal(nav.url, PLATFORM_LOGIN_URLS[platform])
        assert.equal(nav.waitUntilLoad, false)
        await loginFlow.cancelSession(res.session.id)
      }
      assert.equal(openedUrls.length, SUPPORTED_PLATFORMS.length)
    } finally {
      await loginFlow.dispose()
    }
  })
})
