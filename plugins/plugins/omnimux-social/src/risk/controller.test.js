import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { EXIT_IP_CIRCUIT_BREAKER_MS, STEPPED_BACKOFF_MS } from '../constants.js'
import { SocialError } from '../errors.js'
import { createRiskController, resolveExitKey } from './controller.js'

const dirs = []
async function makeTempPaths() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-social-risk-test-'))
  dirs.push(dir)
  return { riskStateFile: join(dir, 'risk-state.json') }
}

after(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
})

describe('RiskController dynamic risk control', () => {
  it('enforces new/warming/active stage quotas, per-exit-IP write lock, and 0o600 persistence', async () => {
    const paths = await makeTempPaths()
    let nowMs = 1_700_000_000_000
    const ctrl = createRiskController({ paths, now: () => nowMs })

    const accNew = { id: 'a_new', handle: '@new', platform: 'tiktok', proxyId: 'px1', riskStage: 'new' }
    const accSiblingSameIp = { id: 'a_sib', handle: '@sib', platform: 'tiktok', proxyId: 'px1', riskStage: 'active' }
    const exitKey = resolveExitKey({ account: accNew, exitIp: '203.0.113.10' })
    assert.equal(exitKey, 'ip:203.0.113.10')

    // Concurrency write lock blocks second account sharing the same exit IP while first is writing
    const slot = await ctrl.acquireWriteSlot({ account: accNew, taskId: 'tk_1', exitKey })
    await assert.rejects(
      () => ctrl.acquireWriteSlot({ account: accSiblingSameIp, taskId: 'tk_2', exitKey }),
      (err) => err instanceof SocialError && err.code === 'exit-ip-busy',
    )
    slot.release()

    // Sibling account can now acquire once released
    const slot2 = await ctrl.acquireWriteSlot({ account: accSiblingSameIp, taskId: 'tk_2', exitKey })
    slot2.release()

    // Success on accNew consumes 1/1 hourly quota for stage 'new'
    await ctrl.recordWriteSuccess({ accountId: accNew.id, exitKey })
    await assert.rejects(
      () => ctrl.acquireWriteSlot({ account: accNew, taskId: 'tk_3', exitKey }),
      (err) => err instanceof SocialError && err.code === 'quota-exceeded',
    )

    // File must be 0o600 on POSIX
    if (process.platform !== 'win32') {
      const s = await stat(paths.riskStateFile)
      assert.equal(s.mode & 0o777, 0o600)
    }
  })

  it('triggers stepped backoff (1m->5m->15m->60m), opens 900s exit-IP circuit breaker across accounts, and restores after 3/3 read-only probes', async () => {
    const paths = await makeTempPaths()
    let nowMs = 1_700_000_000_000
    const ctrl = createRiskController({ paths, now: () => nowMs })

    const acc1 = { id: 'a1', handle: '@one', platform: 'tiktok', proxyId: 'px_shared' }
    const acc2 = { id: 'a2', handle: '@two', platform: 'tiktok', proxyId: 'px_shared' }
    const exitKey = 'ip:198.51.100.22'

    // Failure #1 on acc1 -> cooling with 1m stepped backoff
    const fail1 = await ctrl.recordWriteFailure({ accountId: acc1.id, exitKey, reason: 'upstream_429' })
    assert.equal(fail1.stage, 'cooling')
    assert.equal(fail1.cooldownUntil, nowMs + STEPPED_BACKOFF_MS[0])

    // Advance past 1m cooldown and hit Failure #2 on acc1 -> 5m backoff AND opens 900s exit-IP breaker across exitKey
    nowMs += STEPPED_BACKOFF_MS[0] + 1000
    const fail2 = await ctrl.recordWriteFailure({ accountId: acc1.id, exitKey, reason: 'upstream_429_again' })
    assert.equal(fail2.cooldownUntil, nowMs + STEPPED_BACKOFF_MS[1])

    // Sibling acc2 sharing the same exitKey must be blocked by the 900s circuit breaker!
    await assert.rejects(
      () => ctrl.acquireWriteSlot({ account: acc2, taskId: 'tk_sib', exitKey }),
      (err) => err instanceof SocialError && err.code === 'circuit-open',
    )

    // Advance 900s + 1ms -> breaker clears automatically
    nowMs += EXIT_IP_CIRCUIT_BREAKER_MS + 1
    const ovAfter = await ctrl.getOverview({ accounts: [acc1, acc2], proxies: [{ id: 'px_shared', last_exit_ip: '198.51.100.22' }] })
    assert.equal(ovAfter.activeBreakers.length, 0)

    // Failure #3 puts acc1 into 'restricted'; read-only recovery probes 0/3 -> 1/3 -> 2/3 -> 3/3 restore to 'warming'
    const fail3 = await ctrl.recordWriteFailure({ accountId: acc1.id, exitKey, reason: 'risk_challenge' })
    assert.equal(fail3.stage, 'restricted')

    const p1 = await ctrl.runRecoveryProbe({ accountId: acc1.id, probeFn: async () => ({ ok: true, loginState: 'logged_in' }) })
    assert.equal(p1.restored, false)
    assert.equal(p1.risk.recoveryProbesPassed, 1)

    // Failed probe resets progress back to 0/3
    const pBad = await ctrl.runRecoveryProbe({ accountId: acc1.id, probeFn: async () => ({ ok: false, loginState: 'expired' }) })
    assert.equal(pBad.ok, false)
    assert.equal(pBad.risk.recoveryProbesPassed, 0)

    for (let step = 1; step <= 2; step += 1) {
      const p = await ctrl.runRecoveryProbe({ accountId: acc1.id, probeFn: async () => ({ ok: true, loginState: 'logged_in' }) })
      assert.equal(p.restored, false)
      assert.equal(p.risk.recoveryProbesPassed, step)
    }
    const p3 = await ctrl.runRecoveryProbe({ accountId: acc1.id, probeFn: async () => ({ ok: true, loginState: 'logged_in' }) })
    assert.equal(p3.restored, true)
    assert.equal(p3.risk.stage, 'warming')
  })

  it('strictly restricts manualOverride to UI caller with confirm: true and non-empty audit reason', async () => {
    const paths = await makeTempPaths()
    const ctrl = createRiskController({ paths })
    await ctrl.recordWriteFailure({ accountId: 'acc_lock', exitKey: 'ip:192.0.2.5', reason: 'ban_warning', severe: true })

    // Agent caller must always be rejected
    await assert.rejects(
      () => ctrl.manualOverride(
        { accountId: 'acc_lock', stage: 'active', reason: 'bypass attempt', confirm: true },
        { caller: 'agent' },
      ),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )

    // UI caller without confirm: true must be rejected
    await assert.rejects(
      () => ctrl.manualOverride(
        { accountId: 'acc_lock', stage: 'active', reason: 'owner checked', confirm: false },
        { caller: 'ui' },
      ),
      (err) => err instanceof SocialError && err.code === 'confirmation-required',
    )

    // UI caller without non-empty audit reason must be rejected
    await assert.rejects(
      () => ctrl.manualOverride(
        { accountId: 'acc_lock', stage: 'active', reason: '   ', confirm: true },
        { caller: 'ui' },
      ),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    // Valid UI manualOverride clears restriction, closes exit breaker, and writes audit log
    const overridden = await ctrl.manualOverride(
      { accountId: 'acc_lock', stage: 'warming', reason: 'Verified clean proxy & creator studio health', confirm: true, exitKey: 'ip:192.0.2.5' },
      { caller: 'ui' },
    )
    assert.equal(overridden.stage, 'warming')
    assert.equal(overridden.override.active, true)
    const overview = await ctrl.getOverview({ accounts: [{ id: 'acc_lock', handle: '@lock', platform: 'tiktok' }], proxies: [] })
    assert.equal(overview.activeBreakers.length, 0)
    assert.ok(overview.auditLog.some((e) => e.type === 'manual_override' && e.caller === 'ui'))
  })

  it('resolves proxy.last_ip and profile.proxy_id to the same exitKey and blocks setStage out of cooling', async () => {
    const paths = await makeTempPaths()
    const nowMs = 1_700_000_000_000
    const ctrl = createRiskController({ paths, now: () => nowMs })

    // B1 regression: two distinct proxy IDs sharing proxy.last_ip must serialize & share breaker
    const accA = { id: 'accA', handle: '@a', platform: 'tiktok', proxyId: 'px_1' }
    const accB = { id: 'accB', handle: '@b', platform: 'tiktok', profileId: 'prof_b' }
    const proxy1 = { id: 'px_1', last_ip: '198.51.100.77' }
    const proxy2 = { id: 'px_2', last_ip: '198.51.100.77' }
    const profB = { id: 'prof_b', proxy_id: 'px_2' }

    const keyA = resolveExitKey({ account: accA, proxy: proxy1 })
    const keyB = resolveExitKey({ account: accB, proxy: proxy2, profile: profB })
    assert.equal(keyA, 'ip:198.51.100.77')
    assert.equal(keyB, keyA)
    assert.equal(resolveExitKey({ account: accB, profile: profB }), 'proxy:px_2')

    const hold = await ctrl.acquireWriteSlot({ account: accA, taskId: 'tkA', exitKey: keyA })
    await assert.rejects(
      () => ctrl.acquireWriteSlot({ account: accB, taskId: 'tkB', exitKey: keyB }),
      (err) => err instanceof SocialError && err.code === 'exit-ip-busy',
    )
    hold.release()

    // B2 regression: cooling + stepped backoff cannot be bypassed by setStage
    await ctrl.recordWriteFailure({ accountId: accA.id, exitKey: keyA, reason: 'upstream_429' })
    await assert.rejects(
      () => ctrl.setStage({ accountId: accA.id, stage: 'active', caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'risk-blocked',
    )
  })
})
