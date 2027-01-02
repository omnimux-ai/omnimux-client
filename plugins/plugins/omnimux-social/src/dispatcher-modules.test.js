import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as dispatcherModule from './dispatcher.js'
import { createSocialDispatcher } from './dispatcher.js'
import {
  createDispatcherContext,
  extractNetworkProbeInfo,
  isProfileNotFoundError,
  mapWithConcurrency,
  normalizeExplicitProfileIds,
  resolveAccountProxyId,
} from './dispatcher-helpers.js'
import {
  BATCH_ACCOUNT_ACTIONS,
  MAX_BATCH_ACCOUNTS,
  createAccountActions,
} from './accounts/account-actions.js'
import { createRuntimeActions } from './engine/runtime-actions.js'
import { SocialError } from './errors.js'

const EXPECTED_DISPATCHER_KEYS = [
  'checkConsistency',
  'clearProgressTasks',
  'collectPost',
  'collectProfile',
  'compareAnalyticsWorks',
  'configStore',
  'configurePaths',
  'getAccount',
  'getAnalyticsDashboard',
  'getAnalyticsWorkHistory',
  'getDataCollectionCapabilities',
  'getDeviceScreenshot',
  'getDiagnostics',
  'getNotificationConfig',
  'getOfficialCreatorInfo',
  'getOverview',
  'getResidentSessions',
  'getRiskOverview',
  'getTransportMatrix',
  'listAccounts',
  'listAnalyticsSnapshots',
  'listAnalyticsWorks',
  'listProgressTasks',
  'listPublishRecords',
  'manageAccount',
  'manageAnalytics',
  'manageAutoDicts',
  'manageAutoPlans',
  'manageAutoRuns',
  'manageAutoScripts',
  'manageDataCollection',
  'manageDevices',
  'managePublish',
  'manageRisk',
  'manageRuntime',
  'manageTeamSync',
  'openDeviceMjpegStream',
  'openProgressStream',
  'openPublishEvidencePreview',
  'openPublishMediaPreview',
  'refreshOfficialAccounts',
  'saveNotificationConfig',
  'sendTestNotification',
  'startOfficialConnect',
  'syncAnalytics',
  'updateWorkspaceSettings',
  'uploadPublishMedia',
]

describe('SocialDispatcher facade contract', () => {
  it('exports createSocialDispatcher only and preserves all 47 facade keys', () => {
    assert.deepEqual(Object.keys(dispatcherModule).sort(), ['createSocialDispatcher'])
    const dispatcher = createSocialDispatcher({})
    assert.deepEqual(Object.keys(dispatcher).sort(), EXPECTED_DISPATCHER_KEYS)
  })
})

describe('dispatcher-helpers', () => {
  it('resolveAccountProxyId prefers account proxyId and falls back to profile proxy fields', () => {
    assert.equal(resolveAccountProxyId({ proxyId: 'px-acc', profileId: 'p1' }, [{ id: 'p1', proxy_id: 'px-prof' }]), 'px-acc')
    assert.equal(resolveAccountProxyId({ profileId: 'p1' }, [{ id: 'p1', proxy_id: 'px-prof' }]), 'px-prof')
    assert.equal(resolveAccountProxyId({ profileId: 'p2' }, [{ id: 'p2', proxy: { id: 'px-nested' } }]), 'px-nested')
    assert.equal(resolveAccountProxyId({ profileId: 'missing' }, [{ id: 'p1', proxy_id: 'px-prof' }]), null)
  })

  it('extractNetworkProbeInfo normalizes wrapped and direct probe payloads', () => {
    assert.deepEqual(
      extractNetworkProbeInfo({ result: { ok: true, ip: '1.2.3.4', country: 'US', latency_ms: 42.6 } }),
      {
        ok: true,
        exitIp: '1.2.3.4',
        exitCountry: 'US',
        exitOrg: null,
        exitTimezone: null,
        ipPurity: { kind: 'unknown', score: 62, isDatacenter: false, reason: null },
        latencyMs: 43,
        error: null,
      },
    )
    assert.deepEqual(
      extractNetworkProbeInfo({ ok: false, error: 'timeout', exit_ip: '5.6.7.8', country_code: 'JP', latencyMs: 120 }),
      {
        ok: false,
        exitIp: '5.6.7.8',
        exitCountry: 'JP',
        exitOrg: null,
        exitTimezone: null,
        ipPurity: null,
        latencyMs: 120,
        error: 'timeout',
      },
    )
  })

  it('mapWithConcurrency bounds concurrent workers and preserves output order', async () => {
    let active = 0
    let maxActive = 0
    const out = await mapWithConcurrency([10, 20, 30, 40, 50], 2, async (item, idx) => {
      active += 1
      if (active > maxActive) maxActive = active
      await new Promise((resolve) => setTimeout(resolve, item === 10 ? 15 : 5))
      active -= 1
      return `${idx}:${item}`
    })
    assert.ok(maxActive <= 2)
    assert.deepEqual(out, ['0:10', '1:20', '2:30', '3:40', '4:50'])
  })

  it('isProfileNotFoundError identifies SocialError not-found and message patterns', () => {
    assert.equal(isProfileNotFoundError(new SocialError('not-found', 'gone')), true)
    assert.equal(isProfileNotFoundError(new Error('Profile does not exist')), true)
    assert.equal(isProfileNotFoundError(new Error('connection refused')), false)
  })

  it('normalizeExplicitProfileIds deduplicates and filters empty entries', () => {
    assert.deepEqual(normalizeExplicitProfileIds(['p1', ' ', null, 'p2', 'p1', undefined]), ['p1', 'p2'])
    assert.deepEqual(normalizeExplicitProfileIds(' p9 '), ['p9'])
  })

  it('createDispatcherContext enforces caller permissions and tolerates driver load errors', async () => {
    const accounts = [
      { id: 'acc-1', profileId: 'prof-blocked', status: 'disabled' },
      { id: 'acc-2', profileId: 'prof-ok', status: 'active' },
    ]
    const warnings = []
    const ctx = createDispatcherContext({
      driver: {
        listProfiles: async () => {
          throw new Error('offline')
        },
        listProxies: async () => {
          throw new Error('offline')
        },
      },
      accountsStore: { list: async () => accounts },
      sessionPool: {},
      logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
    })

    await assert.doesNotReject(() => ctx.assertProfileIdsUsableForCaller(['prof-blocked'], 'ui'))
    await assert.rejects(() => ctx.assertProfileIdsUsableForCaller(['prof-blocked'], 'agent'), SocialError)
    await assert.rejects(() => ctx.assertNoDisabledProfilesForWildcard('agent'), SocialError)

    const fallback = await ctx.safeLoadDriverContext()
    assert.deepEqual(fallback, { profiles: [], proxies: [] })
    assert.equal(warnings.length, 2)
  })
})

describe('createAccountActions guards', () => {
  it('validates batchAction, non-empty accountIds, max batch size, and delete confirmation', async () => {
    let removeCalled = false
    const ctx = createDispatcherContext({
      driver: {},
      accountsStore: { list: async () => [] },
      sessionPool: {},
      logger: {},
    })
    const accountActions = createAccountActions({
      ctx,
      driver: {},
      accountsStore: {
        list: async () => [],
        remove: async () => {
          removeCalled = true
        },
      },
      loginFlow: {},
      analyticsService: {},
      sessionPool: {},
      logger: {},
    })

    assert.equal(BATCH_ACCOUNT_ACTIONS.has('delete'), true)

    await assert.rejects(
      () => accountActions.manageAccount({ action: 'batch', batchAction: 'unknown', accountIds: ['a1'] }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    await assert.rejects(
      () => accountActions.manageAccount({ action: 'batch', batchAction: 'archive', accountIds: [] }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    const tooMany = Array.from({ length: MAX_BATCH_ACCOUNTS + 1 }, (_, idx) => `a${idx}`)
    await assert.rejects(
      () => accountActions.manageAccount({ action: 'batch', batchAction: 'archive', accountIds: tooMany }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    const guard = await accountActions.manageAccount({
      action: 'batch',
      batchAction: 'delete',
      accountIds: ['a1'],
    })
    assert.equal(guard.ok, false)
    assert.equal(guard.error, 'confirmation-required')
    assert.equal(removeCalled, false)
  })
})

describe('createRuntimeActions guards', () => {
  it('enforces configure_paths caller restrictions, confirmation guards, and unknown team sync error', async () => {
    let configurePathsCalled = false
    let rotateCalled = false
    let disconnectCalled = false
    const ctx = createDispatcherContext({
      driver: {},
      accountsStore: { list: async () => [] },
      sessionPool: {},
      logger: {},
    })
    const runtimeActions = createRuntimeActions({
      ctx,
      driver: {
        configurePaths: async () => {
          configurePathsCalled = true
          return {}
        },
      },
      accountsStore: { list: async () => [] },
      teamClient: {
        rotateOrgKey: async () => {
          rotateCalled = true
        },
        disconnect: async () => {
          disconnectCalled = true
        },
      },
      sessionPool: {},
      getOverview: async () => ({ ok: true }),
      getDiagnostics: async () => ({ ok: true }),
      getResidentSessions: () => ({ count: 0, sessions: [] }),
    })

    await assert.rejects(
      () => runtimeActions.manageRuntime({ action: 'configure_paths', agentPath: '/x' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )

    const cfgGuard = await runtimeActions.manageRuntime({ action: 'configure_paths' }, { caller: 'ui' })
    assert.equal(cfgGuard.ok, false)
    assert.equal(cfgGuard.error, 'confirmation-required')
    assert.equal(configurePathsCalled, false)

    const rotateGuard = await runtimeActions.manageTeamSync({ action: 'rotate_ork' })
    assert.equal(rotateGuard.ok, false)
    assert.equal(rotateGuard.error, 'confirmation-required')
    assert.equal(rotateCalled, false)

    const disconnectGuard = await runtimeActions.manageTeamSync({ action: 'disconnect' })
    assert.equal(disconnectGuard.ok, false)
    assert.equal(disconnectGuard.error, 'confirmation-required')
    assert.equal(disconnectCalled, false)

    await assert.rejects(
      () => runtimeActions.manageTeamSync({ action: 'not_a_real_action' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
  })
})
