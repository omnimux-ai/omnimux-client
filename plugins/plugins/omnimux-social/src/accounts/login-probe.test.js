import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { probeAccountLogin, resetLoginProbeBackoff } from './login-probe.js'

afterEach(() => {
  resetLoginProbeBackoff()
})

describe('login-probe hardening (preserve logged_in, silent sessionPool probe, Kuaishou/TikTok signals, backoff)', () => {
  it('preserves logged_in when profile container is stopped instead of downgrading to unknown', async () => {
    const res = await probeAccountLogin({
      account: { id: 'acc_stopped', platform: 'douyin', handle: '@dy', profileId: 'prof_1', loginState: 'logged_in' },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => ({ profiles: [{ id: 'prof_1', running: false }] }),
      },
    })
    assert.equal(res.loginState, 'logged_in')
  })

  it('probes stopped profile silently via sessionPool and recognizes Kuaishou webday7_st auth cookie', async () => {
    const poolCalls = []
    const sessionPool = {
      async withSession(opts, fn) {
        poolCalls.push(opts)
        return fn({
          cdp: {
            call: async () => ({}),
            evalMain: async () => ({ url: 'https://cp.kuaishou.com/article/manage/video', text: '创作者中心' }),
            getCookies: async () => [{ name: 'kuaishou.server.webday7_st', value: 'ks_valid_token' }],
          },
          markStatus: (s) => poolCalls.push({ status: s }),
        })
      },
    }

    const res = await probeAccountLogin({
      account: { id: 'acc_ks', platform: 'kuaishou', handle: '@ks', profileId: 'prof_ks', loginState: 'unknown' },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => ({ profiles: [{ id: 'prof_ks', running: false }] }),
      },
      sessionPool,
      silentProbe: true,
    })
    assert.equal(res.loginState, 'logged_in')
    assert.equal(poolCalls[0].headless, true)
    assert.equal(poolCalls[0].purpose, 'login_probe')
    assert.equal(poolCalls[1].status, 'ok')
  })

  it('classifies TikTok guest /about redirect as needs_login in both open and silent probes', async () => {
    const res = await probeAccountLogin({
      account: { id: 'acc_tt_about', platform: 'tiktok', handle: '@tt', profileId: 'prof_tt', loginState: 'logged_in' },
      driver: {
        getRuntimeStatus: async () => ({ sidecar: { running: true } }),
        listProfiles: async () => ({ profiles: [{ id: 'prof_tt', running: true }] }),
        readPage: async () => ({
          pages: [{ url: 'https://www.tiktok.com/about?lang=en', text: 'TikTok for You' }],
        }),
      },
    })
    assert.equal(res.loginState, 'needs_login')
  })

  it('applies exponential backoff (30s -> 60s -> 120s) on probe failures and honors force=true', async () => {
    let clockMs = 1_700_000_000_000
    let listCalls = 0
    const driver = {
      getRuntimeStatus: async () => ({ sidecar: { running: true } }),
      listProfiles: async () => {
        listCalls += 1
        throw new Error('sidecar RPC timeout')
      },
    }
    const account = { id: 'acc_bo', platform: 'x', handle: '@bo', profileId: 'prof_bo', loginState: 'logged_in' }

    const f1 = await probeAccountLogin({ account, driver, nowMs: () => clockMs })
    assert.equal(f1.backoffApplied, true)
    assert.equal(f1.retryAfterMs, clockMs + 30_000)
    assert.equal(f1.loginState, 'logged_in')
    assert.equal(listCalls, 1)

    // Within 30s window -> short-circuits without hitting driver.listProfiles
    clockMs += 10_000
    const skipped = await probeAccountLogin({ account, driver, nowMs: () => clockMs })
    assert.equal(skipped.backedOff, true)
    assert.equal(listCalls, 1)

    // Advance past 30s -> 2nd failure jumps backoff to 60s
    clockMs += 25_000
    const f2 = await probeAccountLogin({ account, driver, nowMs: () => clockMs })
    assert.equal(f2.backoffApplied, true)
    assert.equal(f2.retryAfterMs, clockMs + 60_000)
    assert.equal(listCalls, 2)

    // force=true bypasses backoff immediately -> 3rd failure jumps to 120s
    const forced = await probeAccountLogin({ account, driver, force: true, nowMs: () => clockMs })
    assert.equal(forced.backoffApplied, true)
    assert.equal(forced.retryAfterMs, clockMs + 120_000)
    assert.equal(listCalls, 3)
  })
})
