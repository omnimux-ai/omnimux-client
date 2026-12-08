import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { createAccountsStore } from './accounts/store.js'
import { createAnalyticsStore } from './analytics/store.js'
import { createSocialDispatcher } from './dispatcher.js'
import { createConfigStore } from './engine/config-store.js'
import { createHttpHandler, sendJson } from './http-routes.js'
import { containsLeakedSecret, sanitizeSafeHttpUrl } from './redact.js'

const dirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-cdn-guard-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Signed public media CDN redaction guard & read-time sanitization', () => {
  it('allows allowlisted signed public CDN avatar URLs without HTTP 500 redaction blocks while strictly blocking real tokens and unsafe stored URLs', { timeout: 15_000 }, async () => {
    const cdnInput = fc.record({
      host: fc.constantFrom(
        'p16-common-sign.tiktokcdn-us.com',
        'p16-sign-va.tiktokcdn.com',
        'p16-sign.douyinpic.com',
        'p3-sign.ibyteimg.com',
      ),
      pathId: fc.string({ unit: fc.constantFrom(...'abcdef0123456789'.split('')), minLength: 12, maxLength: 24 }),
      refreshTok: fc.string({ unit: fc.constantFrom(...'abcdef0123456789'.split('')), minLength: 16, maxLength: 32 }),
      sigHex: fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789_-'.split('')), minLength: 12, maxLength: 24 }),
      expires: fc.integer({ min: 1700000000, max: 1999999999 }),
      secretTok: fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), minLength: 12, maxLength: 20 }),
    })

    await fc.assert(fc.asyncProperty(cdnInput, async ({ host, pathId, refreshTok, sigHex, expires, secretTok }) => {
      const signedAvatarUrl =
        `https://${host}/tos-useast8-avt-0068-tx2/${pathId}~tplv-tiktokx-cropcenter:100:100.jpeg` +
        `?dr=1&refresh_token=${refreshTok}&x-expires=${expires}&x-signature=${sigHex}&idc=useast8`

      // 1. Public signed CDN media URL passes redaction guard cleanly
      assert.equal(containsLeakedSecret(signedAvatarUrl), false)
      assert.equal(containsLeakedSecret({ avatarUrl: signedAvatarUrl }), false)

      // 2. Non-CDN, unsigned, mixed-secret, JSON-field, or fragment secrets MUST still trigger
      assert.equal(containsLeakedSecret({ refresh_token: refreshTok }), true)
      assert.equal(containsLeakedSecret(`https://www.tiktok.com/oauth?refresh_token=${refreshTok}&x-signature=${sigHex}`), true)
      assert.equal(containsLeakedSecret(`https://${host}/a.jpg?refresh_token=${refreshTok}`), true)
      assert.equal(containsLeakedSecret(`${signedAvatarUrl}&access_token=${secretTok}`), true)
      assert.equal(containsLeakedSecret(`${signedAvatarUrl}#refresh_token=${secretTok}`), true)
      assert.equal(
        containsLeakedSecret(`https://user:${secretTok}@${host}/a.jpg?refresh_token=${refreshTok}&x-signature=${sigHex}`),
        true,
      )

      // 3. Account store + dispatcher + sendJson serve HTTP 200 end-to-end
      const dir = await makeDir()
      const accountsFile = join(dir, 'accounts.json')
      const accountsStore = createAccountsStore({ accountsFile })
      const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
      const driver = {
        getRuntimeStatus: async () => ({ agent: { installed: true }, core: { installed: true }, sidecar: { running: false, state: 'stopped' } }),
        listProfiles: async () => ({ profiles: [], trash: [], groups: [] }),
        listProxies: async () => ({ proxies: [] }),
      }
      const dispatcher = createSocialDispatcher({
        driver,
        accountsStore,
        teamClient: { getStatus: async () => ({ signedIn: false }) },
        configStore,
      })
      const http = createHttpHandler(dispatcher)

      await accountsStore.create({
        id: 'acc_cdn_ok',
        platform: 'tiktok',
        handle: '@cdncreator',
        avatarUrl: signedAvatarUrl,
      })

      const accRes = await http.dispatch({ method: 'GET', url: '/omnimux/social/accounts' })
      assert.equal(accRes.status, 200)
      assert.equal(accRes.body.accounts[0]?.avatarUrl, signedAvatarUrl)

      let writtenStatus = null
      let writtenBody = null
      const mockRes = {
        writeHead(status) { writtenStatus = status },
        end(payload) { writtenBody = JSON.parse(payload) },
      }
      sendJson(mockRes, accRes.status, accRes.body)
      assert.equal(writtenStatus, 200)
      assert.equal(writtenBody.accounts[0]?.avatarUrl, signedAvatarUrl)

      // 4. Legacy persisted unsafe URL on disk is sanitized on read instead of causing HTTP 500
      const unsafeUrl = `https://cdn.example.invalid/avatar.jpg?access_token=${secretTok}`
      await writeFile(accountsFile, JSON.stringify({
        version: 1,
        accounts: [{
          id: 'acc_legacy_unsafe',
          platform: 'tiktok',
          handle: '@legacy',
          displayName: '@legacy',
          group: 'default',
          profileId: null,
          proxyId: null,
          avatarUrl: unsafeUrl,
          status: 'active',
          loginState: 'logged_in',
          agent_usable: true,
        }],
      }))
      const sanitizedList = await http.dispatch({ method: 'GET', url: '/omnimux/social/accounts' })
      assert.equal(sanitizedList.status, 200)
      assert.equal(sanitizedList.body.accounts[0]?.avatarUrl, null)
    }), { seed: 4209, numRuns: 10 })
  })

  it('sanitizes unsafe analytics URLs on read/write while preserving signed CDN coverUrl and logs blocked sendJson payloads without leaking secrets', async () => {
    const dir = await makeDir()
    const worksFile = join(dir, 'analytics-works.json')
    const snapshotsFile = join(dir, 'analytics-snapshots.json')
    const store = createAnalyticsStore({
      paths: { analyticsWorksFile: worksFile, analyticsSnapshotsFile: snapshotsFile },
    })

    const signedCoverUrl =
      'https://p16-common-sign.tiktokcdn-us.com/tos-useast8/cover.jpeg?refresh_token=abcdef0123456789&x-expires=1899999999&x-signature=sig_ok_123'
    const unsafeWorkUrl = 'https://evil.example.invalid/work?access_token=secret_token_should_strip'

    await store.recordAccountSync({
      account: { id: 'acc_1', platform: 'tiktok', handle: '@creator1' },
      status: 'ok',
      items: [{
        itemId: 'w1',
        title: 'Clean work',
        url: unsafeWorkUrl,
        coverUrl: signedCoverUrl,
        viewCount: 100,
      }],
    })

    const works = await store.listWorks({})
    assert.equal(works.length, 1)
    assert.equal(works[0].coverUrl, signedCoverUrl)
    assert.equal(works[0].url, null)

    await writeFile(worksFile, JSON.stringify({
      version: 1,
      lastSync: { lastSyncedAt: null, source: 'local_browser', accountsSynced: 1, lastError: null },
      accountStates: {},
      works: [{
        id: 'acc_1::w2',
        accountId: 'acc_1',
        platform: 'tiktok',
        itemId: 'w2',
        title: 'Legacy unsafe cover',
        url: 'https://www.tiktok.com/@creator1/video/1',
        coverUrl: 'https://cdn.example.invalid/c.jpg?access_token=legacy_secret_999',
      }],
    }))
    const reloaded = await store.listWorks({})
    assert.equal(reloaded[0].coverUrl, null)
    assert.equal(reloaded[0].url, 'https://www.tiktok.com/@creator1/video/1')

    const warnings = []
    let blockedStatus = null
    let blockedBody = null
    sendJson(
      {
        writeHead(status) { blockedStatus = status },
        end(payload) { blockedBody = JSON.parse(payload) },
      },
      200,
      { ok: true, leak: 'Bearer super_secret_token_9999' },
      {
        logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
        route: 'GET /accounts',
      },
    )
    assert.equal(blockedStatus, 500)
    assert.equal(blockedBody.error, 'secret-redaction-guard')
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0].meta.route, 'GET /accounts')
    assert.equal(JSON.stringify(warnings).includes('super_secret_token_9999'), false)
  })

  it('rejects refresh_token credential smuggling, %26/delimiter bypasses, invalid signing params, and malformed URLs while preserving realistic 8-char signed TikTok avatars', () => {
    const realisticTikTokAvatar =
      'https://p16-common-sign.tiktokcdn-us.com/tos-useast8-avt-0068-tx2/9036d7720bad7a11149e4f1a88bfafb5~tplv-tiktokx-cropcenter:100:100.jpeg?dr=14579&refresh_token=a1b2c3d4&x-expires=1796799999&x-signature=AbCdEfGhIjKlMnOpQrStUvWxYz%3D%3D&idc=useast8'
    assert.equal(containsLeakedSecret(realisticTikTokAvatar), false)
    assert.equal(sanitizeSafeHttpUrl(realisticTikTokAvatar), realisticTikTokAvatar)

    // Smuggling real credentials inside or alongside refresh_token MUST still be blocked
    const syntheticApiToken = ['sk', '0000aaaa1111bbbb2222cccc'].join('-')
    assert.equal(
      containsLeakedSecret({ avatarUrl: `https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=${syntheticApiToken}` }),
      true,
    )
    assert.equal(
      containsLeakedSecret({ avatarUrl: 'https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abc%26access_token=secret123' }),
      true,
    )
    assert.equal(
      containsLeakedSecret('https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abc%26refresh_token=REAL_SECRET'),
      true,
    )
    assert.equal(
      containsLeakedSecret({ msg: 'failed url=https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abcdef12,password=secret123' }),
      true,
    )
    assert.equal(
      containsLeakedSecret({ msg: 'failed url=https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abcdef12;access_token=secret123' }),
      true,
    )
    assert.equal(
      containsLeakedSecret({ msg: '(https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abcdef12)password=secret123' }),
      true,
    )
    assert.equal(
      containsLeakedSecret({ msg: '[https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=1799999999&refresh_token=abcdef12]password=secret123' }),
      true,
    )
    assert.equal(
      containsLeakedSecret('https://p16-sign-va.tiktokcdn.com/a.jpg?x-expires=foo&refresh_token=REAL_SECRET_TOKEN'),
      true,
    )

    // URL syntax and control-char rejections
    assert.equal(sanitizeSafeHttpUrl('https://'), null)
    assert.equal(sanitizeSafeHttpUrl('https://example.com/a.jpg\nSet-Cookie: a=b'), null)
    assert.equal(sanitizeSafeHttpUrl('https://u:p@example.com/a.jpg'), null)
  })
})
