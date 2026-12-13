import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createHttpHandler } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createAccountsStore } from '../accounts/store.js'
import { createRiskController } from './controller.js'

describe('Wave 3 Risk Presets (conservative / balanced / high_volume) & invariant preservation', () => {
  it('switches presets, persists activePreset across restarts, enforces active quotas, and preserves breakers/backoff/UI-only override', async () => {
    const root = mkdtempSync(join(tmpdir(), 'omx-w3-presets-'))
    let clockMs = 1_700_000_000_000
    try {
      const paths = resolveSocialPaths({ dshHome: root })
      const ctrl = createRiskController({ paths, now: () => clockMs })
      const acc = { id: 'acc_p1', platform: 'douyin', handle: '@p1', riskStage: 'active' }

      // Switch to conservative (active: 4/hour, 12/day, 60s min interval)
      const p1 = await ctrl.applyPreset({ preset: 'conservative', caller: 'ui' })
      assert.equal(p1.activePreset, 'conservative')
      assert.equal(p1.activeQuota.maxWritesPerHour, 4)

      for (let i = 0; i < 4; i += 1) {
        const slot = await ctrl.acquireWriteSlot({ account: acc, exitKey: 'ip:1.1.1.1' })
        await ctrl.recordWriteSuccess({ accountId: acc.id, exitKey: 'ip:1.1.1.1' })
        slot.release()
        clockMs += 65_000
      }

      // 5th write inside same hour hits conservative quota-exceeded
      await assert.rejects(
        () => ctrl.acquireWriteSlot({ account: acc, exitKey: 'ip:1.1.1.1' }),
        (err) => err.code === 'quota-exceeded',
      )

      // Persistence check across new RiskController instance
      const ctrlReloaded = createRiskController({ paths, now: () => clockMs })
      const ovReloaded = await ctrlReloaded.getOverview({ accounts: [acc] })
      assert.equal(ovReloaded.activePreset, 'conservative')
      assert.equal(ovReloaded.presets.length, 3)

      // Switch to high_volume (active: 15/hour) -> previously blocked 5th write now succeeds
      await ctrlReloaded.applyPreset({ preset: 'high_volume', caller: 'ui' })
      const slot5 = await ctrlReloaded.acquireWriteSlot({ account: acc, exitKey: 'ip:1.1.1.1' })
      slot5.release()

      // Invariant 1: 900s exit-IP breaker & stepped backoff still open and block even under high_volume
      await ctrlReloaded.recordWriteFailure({ accountId: acc.id, exitKey: 'ip:1.1.1.1', reason: 'rate_limit', severe: true })
      await assert.rejects(
        () => ctrlReloaded.acquireWriteSlot({ account: acc, exitKey: 'ip:1.1.1.1' }),
        (err) => err.code === 'risk-blocked',
      )

      // Invariant 2: manualOverride stays strictly UI-Only under high_volume
      await assert.rejects(
        () => ctrlReloaded.manualOverride({ accountId: acc.id, stage: 'active', reason: 'bypass', confirm: true }, { caller: 'agent' }),
        (err) => err.code === 'permission-denied',
      )

      // Invalid preset rejected cleanly
      await assert.rejects(
        () => ctrlReloaded.applyPreset({ preset: 'unlimited_mode', caller: 'ui' }),
        (err) => err.code === 'invalid-input',
      )

      // HTTP /risk/preset + dispatcher social_risk_manage integration
      const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
      await accountsStore.create({ platform: 'douyin', handle: '@p2', profileId: 'p2' })
      const dispatcher = createSocialDispatcher({
        driver: {
          getRuntimeStatus: async () => ({ sidecar: { running: false } }),
          listProfiles: async () => ({ profiles: [] }),
          listProxies: async () => ({ proxies: [] }),
        },
        accountsStore,
        loginFlow: {},
        teamClient: { getStatus: async () => ({ connected: false }) },
        riskController: ctrlReloaded,
      })
      const http = createHttpHandler(dispatcher)
      const httpPresetRes = await http.dispatch({
        method: 'POST',
        url: `${ROUTE_PREFIX}/risk/preset`,
        host: '127.0.0.1',
        body: { preset: 'balanced' },
      })
      assert.equal(httpPresetRes.status, 200)
      assert.equal(httpPresetRes.body.activePreset, 'balanced')

      const agentPresetRes = await dispatcher.manageRisk({ action: 'apply_preset', preset: 'conservative' }, { caller: 'agent' })
      assert.equal(agentPresetRes.activePreset, 'conservative')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
