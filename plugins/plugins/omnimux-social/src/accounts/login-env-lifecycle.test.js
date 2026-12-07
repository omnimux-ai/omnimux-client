import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { createLoginFlowManager } from './login-flow.js'
import { createAccountsStore } from './store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createConfigStore } from '../engine/config-store.js'
import { createHttpHandler } from '../http-routes.js'
import { containsLeakedSecret } from '../redact.js'

const dirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-login-env-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Login completion resilience, secret guard boundaries & 1:1 browser env cleanup', () => {
  it('completes HTTP login_status without 500 secret-redaction false positives, strips OAuth query tokens, and tolerates enrichAccounts/finalProbe faults', { timeout: 15_000 }, async () => {
    const safeBenignInputs = fc.record({
      midWordPrefix: fc.constantFrom('task', 'desk', 'mask', 'node1', 'ab9'),
      midWordTail: fc.string({ unit: fc.constantFrom(...'abcdef0123456789xyzhijk'.split('')), minLength: 16, maxLength: 24 }),
      oauthAccessTok: fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), minLength: 12, maxLength: 18 }),
      oauthSessTok: fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), minLength: 12, maxLength: 18 }),
      enrichThrows: fc.boolean(),
      finalProbeStalls: fc.boolean(),
    })

    await fc.assert(fc.asyncProperty(safeBenignInputs, async ({
      midWordPrefix,
      midWordTail,
      oauthAccessTok,
      oauthSessTok,
      enrichThrows,
      finalProbeStalls,
    }) => {
      const dir = await makeDir()
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
      const benignAvatarUrl = `https://p16-sign-va.tiktokcdn.com/tos-avt/${midWordPrefix}sk-${midWordTail}/avatar.jpeg`
      const noisyCallbackUrl = `https://www.tiktok.com/tiktokstudio?access_token=${oauthAccessTok}&session_token=${oauthSessTok}#done`

      let evalCount = 0
      let hangingResolve = null
      const driver = {
        isSidecarRunning: () => true,
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => {
          if (enrichThrows) throw new Error('IPC profiles.list transient failure')
          return { profiles: [{ id: 'prof_1', name: 'tiktok-creator', proxy_id: null }], trash: [], groups: [] }
        },
        listProxies: async () => ({ proxies: [] }),
        upsertProfile: async ({ name }) => ({ ok: true, profile: { id: 'prof_1', name } }),
        openUrl: async () => ({ ok: true }),
        stopProfile: async () => ({ ok: true }),
        openCdpPage: async () => ({
          evalMain: async () => {
            evalCount += 1
            if (evalCount >= 2 && finalProbeStalls) {
              return await new Promise((resolve) => { hangingResolve = resolve })
            }
            return {
              url: noisyCallbackUrl,
              title: 'TikTok Studio',
              bodyText: 'Dashboard',
              extra: {
                tiktokUser: {
                  uniqueId: 'creator_ok',
                  nickName: 'Creator OK',
                  uid: '7001',
                  avatarUrl: benignAvatarUrl,
                },
              },
            }
          },
          getCookies: async () => [{ name: 'sessionid', value: 'tt_session_live' }],
          dispose: async () => {},
        }),
      }

      const loginFlow = createLoginFlowManager({
        driver,
        accountsStore,
        pollIntervalMs: 5,
        settleDelayMs: 5,
        finalProbeTimeoutMs: 25,
        defaultTimeoutMs: 5000,
      })
      const dispatcher = createSocialDispatcher({
        driver,
        accountsStore,
        loginFlow,
        teamClient: { getStatus: async () => ({ signedIn: false }) },
        configStore,
      })
      const http = createHttpHandler(dispatcher)

      try {
        const started = await http.dispatch({
          method: 'POST',
          url: '/omnimux/social/accounts/login/start',
          host: '127.0.0.1:45120',
          origin: 'http://127.0.0.1:45120',
          body: { platform: 'tiktok', autoClose: true },
        })
        assert.equal(started.status, 200)
        const sid = started.body.session.id

        let lastRes = null
        for (let i = 0; i < 60; i += 1) {
          lastRes = await http.dispatch({
            method: 'GET',
            url: `/omnimux/social/accounts/login/${sid}`,
          })
          assert.equal(lastRes.status, 200, `expected HTTP 200, got ${lastRes.status}: ${JSON.stringify(lastRes.body)}`)
          if (lastRes.body.session.status === 'completed') break
          await new Promise((r) => setTimeout(r, 10))
        }

        assert.equal(lastRes.body.session.status, 'completed')
        assert.equal(lastRes.body.session.account.handle, '@creator_ok')
        assert.equal(lastRes.body.session.account.avatarUrl, benignAvatarUrl)
        assert.equal(lastRes.body.session.detected.url, 'https://www.tiktok.com/tiktokstudio')
        assert.equal(containsLeakedSecret(lastRes.body), false)

        const accListRes = await http.dispatch({ method: 'GET', url: '/omnimux/social/accounts' })
        assert.equal(accListRes.status, 200)
        assert.equal(accListRes.body.accounts.length, 1)
      } finally {
        hangingResolve?.({ url: noisyCallbackUrl, bodyText: '' })
        await loginFlow.dispose()
      }
    }), { seed: 777, numRuns: 8 })

    // Real standalone secrets must still be blocked cleanly
    assert.equal(containsLeakedSecret('sk-projLiveApiSecretKey987654'), true)
    assert.equal(containsLeakedSecret('https://cdn.example.invalid/a.png?access_token=real_secret_tok_999'), true)
    assert.equal(containsLeakedSecret('Bearer super_secret_bearer_token'), true)
    assert.equal(containsLeakedSecret('socks5://u:pass@1.2.3.4:1080'), true)
  })

  it('auto-provisions 1:1 env on create, syncs proxyId on update, cleans orphan login env safely, and purges exclusive envs on delete/batch', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })

    let sidecarRunning = true
    const profiles = new Map()
    let profSeq = 0
    const callLog = []

    const driver = {
      isSidecarRunning: () => sidecarRunning,
      getRuntimeStatus: async () => ({ sidecar: { running: sidecarRunning } }),
      listProfiles: async () => ({ profiles: [...profiles.values()], trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px_us', name: '203.0.113.10:12324', host: '203.0.113.10', port: 12324, last_country: 'US', last_ip: '203.0.113.10' }] }),
      upsertProfile: async (payload) => {
        callLog.push(['upsertProfile', payload])
        if (payload.id && profiles.has(payload.id)) {
          const prev = profiles.get(payload.id)
          const next = {
            ...prev,
            ...(payload.proxyId !== undefined ? { proxy_id: payload.proxyId } : {}),
            ...(payload.name ? { name: payload.name } : {}),
          }
          profiles.set(payload.id, next)
          return { ok: true, id: payload.id, profile: next }
        }
        const id = `prof_${++profSeq}`
        const created = { id, name: payload.name || id, proxy_id: payload.proxyId ?? null, tags: payload.tags || [] }
        profiles.set(id, created)
        return { ok: true, id, profile: created }
      },
      openUrl: async () => ({ ok: true }),
      openCdpPage: async () => ({
        evalMain: async () => ({ url: 'https://www.tiktok.com/login', bodyText: 'Log in' }),
        getCookies: async () => [],
        dispose: async () => {},
      }),
      stopProfile: async ({ id }) => {
        callLog.push(['stopProfile', id])
        return { ok: true }
      },
      trashProfile: async ({ profileId }) => {
        callLog.push(['trashProfile', profileId])
        if (!profiles.has(profileId)) throw new Error('Profile not found')
        profiles.delete(profileId)
        return { ok: true }
      },
      purgeTrash: async ({ profileId }) => {
        callLog.push(['purgeTrash', profileId])
        return { ok: true }
      },
    }

    const loginFlow = createLoginFlowManager({ driver, accountsStore, pollIntervalMs: 15, settleDelayMs: 5 })
    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      loginFlow,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
    })

    try {
      // 1. Cancelled new-account login auto-cleans the freshly created profile
      const loginStarted = await loginFlow.startLogin({ platform: 'tiktok', autoClose: true }, { caller: 'ui' })
      const orphanProfId = loginStarted.session.profileId
      assert.equal(profiles.has(orphanProfId), true)
      await loginFlow.cancelSession(loginStarted.session.id)
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(profiles.has(orphanProfId), false)
      assert.ok(callLog.some(([m, id]) => m === 'trashProfile' && id === orphanProfId))
      assert.ok(callLog.some(([m, id]) => m === 'purgeTrash' && id === orphanProfId))

      // 2. Manual create auto-provisions 1:1 profile & duplicate handle never creates orphan profile
      const createdRes = await dispatcher.manageAccount({
        action: 'create',
        platform: 'tiktok',
        handle: '@alpha_env',
        group: 'us',
        proxyId: 'px_us',
      }, { caller: 'ui' })
      assert.ok(createdRes.account.profileId)
      const autoProfId = createdRes.account.profileId
      assert.equal(profiles.get(autoProfId)?.proxy_id, 'px_us')

      const beforeDupCount = profiles.size
      await assert.rejects(
        () => dispatcher.manageAccount({ action: 'create', platform: 'tiktok', handle: '@alpha_env' }, { caller: 'ui' }),
        (err) => err instanceof Error && err.message.includes('already exists'),
      )
      assert.equal(profiles.size, beforeDupCount, 'duplicate create must leave 0 orphan profiles')

      // 3. Updating proxyId syncs to bound 1:1 profile
      await dispatcher.manageAccount({ action: 'update', accountId: createdRes.account.id, proxyId: null }, { caller: 'ui' })
      assert.equal(profiles.get(autoProfId)?.proxy_id, null)

      // 4. Deleting exclusive account stops -> trashes -> purges its dedicated env
      callLog.length = 0
      const delExclusive = await dispatcher.manageAccount({
        action: 'delete',
        accountId: createdRes.account.id,
        confirm: true,
      }, { caller: 'ui' })
      assert.equal(delExclusive.ok, true)
      assert.deepEqual(delExclusive.profileCleanup, { profileId: autoProfId, status: 'purged', purged: true })
      assert.equal(profiles.has(autoProfId), false)
      assert.deepEqual(
        callLog.filter(([, id]) => id === autoProfId).map(([m]) => m),
        ['stopProfile', 'trashProfile', 'purgeTrash'],
      )

      // 5. Shared legacy profile protection: only purge when last referencing account is removed
      const sharedA = await accountsStore.create({ platform: 'x', handle: '@shared_a', profileId: 'prof_shared' })
      const sharedB = await accountsStore.create({ platform: 'x', handle: '@shared_b', profileId: 'prof_shared' })
      profiles.set('prof_shared', { id: 'prof_shared', name: 'legacy-shared' })

      const batchShared = await dispatcher.manageAccount({
        action: 'batch',
        batchAction: 'delete',
        accountIds: [sharedA.id, sharedB.id],
        confirm: true,
      }, { caller: 'ui' })
      assert.equal(batchShared.ok, true)
      assert.equal(batchShared.results[0].profileCleanup.reason, 'shared_by_other_accounts')
      assert.equal(batchShared.results[1].profileCleanup.status, 'purged')
      assert.equal(profiles.has('prof_shared'), false)

      // 6. Sidecar offline during delete still deletes account, fails cleanup gracefully without resurrecting sidecar
      const offlineAcc = await accountsStore.create({ platform: 'youtube', handle: '@offline_yt', profileId: 'prof_off' })
      profiles.set('prof_off', { id: 'prof_off', name: 'offline-prof' })
      sidecarRunning = false
      const offlineDel = await dispatcher.manageAccount({
        action: 'delete',
        accountId: offlineAcc.id,
        confirm: true,
      }, { caller: 'ui' })
      assert.equal(offlineDel.ok, true)
      assert.equal(offlineDel.profileCleanup.status, 'failed')
      assert.equal((await accountsStore.list()).some((a) => a.id === offlineAcc.id), false)
    } finally {
      await loginFlow.dispose()
    }
  })
})
