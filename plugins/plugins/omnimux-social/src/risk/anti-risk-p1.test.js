import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createMcpBrowserPermissionGuard } from '../accounts/permission.js'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createConfigStore } from '../engine/config-store.js'
import { createPiBrowseDriver } from '../engine/pibrowse-driver.js'
import { createPublishOrchestrator } from '../publish/orchestrator.js'
import { createPublishRecordsStore } from '../publish/records-store.js'
import { createRiskController } from '../risk/controller.js'
import { SocialError } from '../errors.js'

const tempDirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-p1-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeMockDriver(dir, { profiles = [], proxies = [], personas = [], farms = [], lookup } = {}) {
  const ipcCalls = []
  const paths = {
    home: dir,
    dshHome: join(dir, 'dsh'),
    rootDir: join(dir, 'dsh', 'omnimux', 'social'),
    dataDir: join(dir, 'dsh', 'omnimux', 'social', 'data'),
    binDir: join(dir, 'dsh', 'omnimux', 'social', 'bin'),
    downloadsDir: join(dir, 'dsh', 'omnimux', 'social', 'downloads'),
    cacheDir: join(dir, 'dsh', 'omnimux', 'social', 'cache'),
    mediaDir: join(dir, 'dsh', 'omnimux', 'social', 'media'),
    configFile: join(dir, 'dsh', 'omnimux', 'social', 'config.json'),
    socketPath: join(dir, 'soc.sock'),
    accountsFile: join(dir, 'accounts.json'),
    riskStateFile: join(dir, 'risk.json'),
    publishRecordsFile: join(dir, 'publish.json'),
  }
  const configStore = createConfigStore({ configFile: paths.configFile })
  const farmState = [...farms]
  const ipcClient = {
    async call(method, params = {}) {
      ipcCalls.push({ method, params })
      if (method === 'status') return { running: true }
      if (method === 'profiles.list') return profiles
      if (method === 'profiles.trash') return []
      if (method === 'projects.list') return []
      if (method === 'proxies.list') return proxies
      if (method === 'personas.list') return personas
      if (method === 'blocklists.list') return []
      if (method === 'extensions.list_all') return []
      if (method === 'mirror.status') return { active: false }
      if (method === 'profile.preview') {
        return {
          platform: 'MacIntel',
          gpu_renderer: 'Apple M2 GPU',
          screen: params.overrides?.screen ? `${params.overrides.screen.width}x${params.overrides.screen.height}` : null,
          device_memory: params.overrides?.memory_gb ?? 8,
          hardware_concurrency: params.overrides?.cores ?? 8,
          timezone: params.timezone,
          languages: params.languages,
          webrtc: 'disable_non_proxied_udp',
          problems: [],
        }
      }
      if (method === 'proxies.sniff') {
        if (params.host === '127.0.0.1' && params.port === 7890) return { kind: 'socks5' }
        if (params.host === '93.184.216.34' && params.port === 8080) return { kind: 'http' }
        return { kind: null }
      }
      if (method === 'proxies.check') {
        return { ok: false, error: 'protocol mismatch', suggested_kind: 'socks5' }
      }
      if (method === 'warm.defaults') return { urls: ['https://www.wikipedia.org/'] }
      if (method === 'warm.status') return [{ profile_id: profiles[0]?.id || 'p1', done: 1, total: 2, finished: false }]
      if (method === 'warm.start') return { started: params.profile_ids, refused: [] }
      if (method === 'warm.stop') return { stopping: true }
      if (method === 'warm.clear') return { cleared: true }
      if (method === 'farm.list') return { now_ms: Date.now(), farms: farmState }
      if (method === 'farm.create') {
        const created = { id: 'farm_1', name: params.spec?.name || 'farm', spec: params.spec, targets: params.targets, paused: false }
        farmState.push(created)
        return { id: 'farm_1' }
      }
      if (method === 'farm.pause') {
        const target = farmState.find((f) => f.id === params.id)
        if (target) target.paused = params.paused
        return { ok: true }
      }
      if (method === 'farm.delete') {
        const idx = farmState.findIndex((f) => f.id === params.id)
        if (idx >= 0) farmState.splice(idx, 1)
        return { ok: true }
      }
      return {}
    },
  }
  const driver = createPiBrowseDriver({
    paths,
    configStore,
    ipcClient,
    platform: 'darwin',
    lookup: lookup || (async () => [{ address: '93.184.216.34', family: 4 }]),
    installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
    sidecar: {
      getStatus: () => ({ state: 'running', running: true, userStopped: false, generation: 1 }),
      ensureRunning: async () => ({ state: 'running', running: true, generation: 1 }),
      dispose: async () => {},
    },
    mcpBridge: { getStatus: () => ({ connected: false }), sync: async () => ({}), dispose: () => {} },
    logger: { warn: () => {} },
  })
  return { paths, configStore, driver, ipcCalls, farmState }
}

describe('Anti-Risk P1 features and P0 follow-ups', () => {
  it('supports profile.preview dry-run with overrides validation and trap warnings', async () => {
    const dir = await makeDir()
    const profiles = [{ id: 'p_mac', name: 'Mac Profile', persona_id: 'mac-m2', timezone: 'America/Los_Angeles', languages: ['en-US', 'en'], fp_seed: 7 }]
    const personas = [
      { id: 'mac-m2', os: 'macOS', gpu: 'Apple M2', screen: [1440, 900], weight: 0.4 },
      { id: 'win-11', os: 'Windows', gpu: 'RTX 3060', screen: [1920, 1080], weight: 0.5 },
    ]
    const { paths, driver } = makeMockDriver(dir, { profiles, personas })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const dispatcher = createSocialDispatcher({ driver, accountsStore, riskController })

    const res = await dispatcher.manageRuntime(
      { action: 'preview_profile', profileId: 'p_mac', overrides: { memory_gb: 16, canvas: 'real' } },
      { caller: 'ui' },
    )
    assert.equal(res.ok, true)
    assert.equal(res.preview.device_memory, 16)
    assert.equal(res.preview.timezone, 'America/Los_Angeles')
    assert.ok(res.warnings.some((w) => w.id === 'high_device_memory' && w.level === 'warn'))

    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'preview_profile', profileId: 'p_mac', overrides: { badField: true } }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
  })

  it('enforces SSRF guards on proxies.sniff with explicit UI-only loopback opt-in', async () => {
    const dir = await makeDir()
    const proxies = [{ id: 'px_bad', name: 'Bad', kind: 'http', host: '93.184.216.34', port: 8080 }]
    const lookup = async (host) => {
      if (host === 'rebind.example.com') return [{ address: '127.0.0.1', family: 4 }]
      return [{ address: '93.184.216.34', family: 4 }]
    }
    const { paths, driver } = makeMockDriver(dir, { proxies, lookup })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const dispatcher = createSocialDispatcher({ driver, accountsStore, riskController })

    for (const [host, port, extra] of [
      ['169.254.169.254', 80, {}],
      ['10.0.0.1', 8080, {}],
      ['100.64.0.1', 8080, {}],
      ['rebind.example.com', 8080, {}],
      ['127.0.0.1', 7890, {}],
      ['127.0.0.1', 80, { allowLocalLoopback: true }],
    ]) {
      await assert.rejects(
        () => dispatcher.manageRuntime({ action: 'sniff_proxy', host, port, ...extra }, { caller: 'ui' }),
        (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
      )
    }

    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'sniff_proxy', host: '127.0.0.1', port: 7890, allowLocalLoopback: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
    )

    const uiLoopback = await dispatcher.manageRuntime(
      { action: 'sniff_proxy', host: '127.0.0.1', port: 7890, allowLocalLoopback: true },
      { caller: 'ui' },
    )
    assert.equal(uiLoopback.kind, 'socks5')
    assert.equal(uiLoopback.localLoopback, true)

    const publicHttp = await dispatcher.manageRuntime(
      { action: 'sniff_proxy', host: '93.184.216.34', port: 8080 },
      { caller: 'agent' },
    )
    assert.equal(publicHttp.kind, 'http')

    const checked = await dispatcher.manageRuntime({ action: 'check_proxy', proxyId: 'px_bad' }, { caller: 'ui' })
    assert.equal(checked.suggestedKind, 'socks5')
  })

  it('guards warm_start and farm_create with SSRF, concurrency, confirm, permission, consistency, and risk checks', async () => {
    const dir = await makeDir()
    const profiles = [
      { id: 'p_ok', name: 'OK', persona_id: 'mac-m2', proxy_id: 'px_us' },
      { id: 'p_noagent', name: 'NoAgent', persona_id: 'mac-m2', proxy_id: 'px_us2' },
    ]
    const proxies = [
      { id: 'px_us', name: 'US', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US', last_timezone: 'America/Los_Angeles' },
      { id: 'px_us2', name: 'US2', kind: 'http', host: '93.184.216.35', port: 8080, last_ip: '93.184.216.35', last_country: 'US', last_timezone: 'America/New_York' },
    ]
    const { paths, driver, ipcCalls } = makeMockDriver(dir, { profiles, proxies })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    await accountsStore.create({ id: 'a_ok', platform: 'tiktok', handle: '@ok', profileId: 'p_ok', proxyId: 'px_us', agent_usable: true })
    await accountsStore.create({ id: 'a_no', platform: 'youtube', handle: '@no', profileId: 'p_noagent', proxyId: 'px_us2', agent_usable: false })

    const dispatcher = createSocialDispatcher({ driver, accountsStore, riskController })

    // Missing confirm: true
    const noConfirm = await dispatcher.manageRuntime({ action: 'warm_start', profileIds: ['p_ok'], urls: ['https://www.wikipedia.org/'] }, { caller: 'ui' })
    assert.equal(noConfirm.error, 'confirmation-required')

    // Disabled agent_usable
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'warm_start', profileIds: ['p_noagent'], urls: ['https://www.wikipedia.org/'], confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )

    // Forbidden URL schemes
    for (const badUrl of ['file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'http://127.0.0.1/admin']) {
      await assert.rejects(
        () => dispatcher.manageRuntime({ action: 'warm_start', profileIds: ['p_ok'], urls: [badUrl], confirm: true }, { caller: 'ui' }),
        (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
      )
    }

    // Concurrency cap > 6
    await assert.rejects(
      () => dispatcher.manageRuntime({
        action: 'warm_start',
        profileIds: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
        urls: ['https://www.wikipedia.org/'],
        confirm: true,
      }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    // Restricted account blocked
    await riskController.setStage({ accountId: 'a_ok', stage: 'restricted', caller: 'ui' })
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'warm_start', profileIds: ['p_ok'], urls: ['https://www.wikipedia.org/'], confirm: true }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'risk-blocked',
    )

    // Restore and create farm with proxy timezone propagated
    await riskController.manualOverride({ accountId: 'a_ok', stage: 'warming', reason: 'ready', confirm: true }, { caller: 'ui' })
    const farmRes = await dispatcher.manageRuntime({
      action: 'farm_create',
      name: 'US Warm',
      profileIds: ['p_ok'],
      urls: ['https://www.wikipedia.org/'],
      days: 7,
      confirm: true,
    }, { caller: 'ui' })
    assert.equal(farmRes.ok, true)
    const createCall = ipcCalls.find((c) => c.method === 'farm.create')
    assert.equal(createCall.params.targets[0].timezone, 'America/Los_Angeles')

    const riskOv = await dispatcher.getRiskOverview()
    assert.equal(riskOv.accounts.find((a) => a.accountId === 'a_ok').activeWarmupFarm.farmId, 'farm_1')
    assert.ok(riskOv.auditLog.some((e) => e.type === 'farm_created'))
  })

  it('enforces cold_start_farm_lock during publish preflight unless paused or UI overridden', async () => {
    const dir = await makeDir()
    const profiles = [{ id: 'p_farm', name: 'Warming', persona_id: 'mac-m2', proxy_id: 'px_1', timezone: 'America/Los_Angeles', languages: ['en-US', 'en'] }]
    const proxies = [{ id: 'px_1', name: 'US', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US', last_timezone: 'America/Los_Angeles' }]
    const farms = [{ id: 'farm_lock', name: '7D Warmup', paused: false, targets: [{ id: 'p_farm' }] }]
    const { paths, driver } = makeMockDriver(dir, { profiles, proxies, farms })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const recordsStore = createPublishRecordsStore({ paths })
    await accountsStore.create({ id: 'a_farm', platform: 'x', handle: '@warming', profileId: 'p_farm', proxyId: 'px_1', agent_usable: true })

    const fakeAdapter = {
      platform: 'x',
      studioUrl: 'https://x.com/compose/post',
      inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://x.com/compose/post', message: 'ok' }),
    }
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver,
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })

    const blockedDraft = await orchestrator.createDraft({ platform: 'x', accountIds: ['a_farm'], caption: 'hello' }, { caller: 'ui' })
    const blockedRes = await orchestrator.runPreflight({ recordId: blockedDraft.id, caller: 'ui' })
    assert.equal(blockedRes.tasks[0].status, 'failed')
    assert.equal(blockedRes.tasks[0].reasonCode, 'cold_start_farm_lock')

    const overrideDraft = await orchestrator.createDraft(
      { platform: 'x', accountIds: ['a_farm'], caption: 'hello override', overrideColdStartLock: true },
      { caller: 'ui' },
    )
    const overrideRes = await orchestrator.runPreflight({ recordId: overrideDraft.id, caller: 'ui' })
    assert.equal(overrideRes.tasks[0].status, 'preflight')

    // Pausing farm releases lock for normal drafts too
    await driver.pauseFarm({ farmId: 'farm_lock', paused: true })
    const normalAfterPause = await orchestrator.createDraft({ platform: 'x', accountIds: ['a_farm'], caption: 'after pause' }, { caller: 'ui' })
    const pauseRes = await orchestrator.runPreflight({ recordId: normalAfterPause.id, caller: 'ui' })
    assert.equal(pauseRes.tasks[0].status, 'preflight')
  })

  it('closes P0 follow-ups: MCP warmup URLs, English high-risk draft exclusion, idempotent lock, and fail-closed launch_profile', async () => {
    const dir = await makeDir()
    const profiles = [{ id: 'p_1', name: 'One', persona_id: 'mac-m2', proxy_id: 'px_1' }]
    const proxies = [{ id: 'px_1', name: 'US', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US' }]
    const { paths, driver } = makeMockDriver(dir, { profiles, proxies })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    await accountsStore.create({
      id: 'a_1',
      platform: 'tiktok',
      handle: '@one',
      profileId: 'p_1',
      proxyId: 'px_1',
      agent_usable: true,
      strictExitIpLock: true,
      boundExitIp: '93.184.216.34',
      boundExitIpAt: '2026-12-27T00:00:00.000Z',
    })

    const guard = createMcpBrowserPermissionGuard({ accountsStore, driver })
    const denyWarm = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_warm_up',
      arguments: { profile_ids: ['p_1'], plan: { urls: ['file:///etc/passwd'] } },
    })
    assert.equal(denyWarm?.kind, 'deny')
    assert.equal(denyWarm?.info?.code, 'unsafe-url')

    const denyFarm = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_farm_plan',
      arguments: { profile_ids: ['p_1'], spec: { urls: ['http://127.0.0.1:8080/'] } },
    })
    assert.equal(denyFarm?.kind, 'deny')

    const denyEnPublish = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_click',
      arguments: { profile_id: 'p_1', text: 'Publish now preview' },
    })
    assert.equal(denyEnPublish?.kind, 'deny')
    assert.equal(denyEnPublish?.info?.code, 'publish-confirmation-required')

    const dispatcher = createSocialDispatcher({ driver, accountsStore, riskController })
    const idem = await dispatcher.manageRisk(
      { action: 'set_exit_ip_lock', accountId: 'a_1', enabled: true },
      { caller: 'agent' },
    )
    assert.equal(idem.ok, true)
    assert.equal(idem.unchanged, true)

    // Fail-closed launch_profile when accountsStore.list throws
    const brokenDispatcher = createSocialDispatcher({
      driver,
      accountsStore: {
        list: async () => { throw new Error('ledger unreadable') },
        getById: async () => { throw new Error('ledger unreadable') },
      },
      riskController,
    })
    await assert.rejects(
      () => brokenDispatcher.manageRuntime({ action: 'launch_profile', profileId: 'p_1' }, { caller: 'ui' }),
      /ledger unreadable/,
    )
  })

  it('closes Round 1 review blockers: UI-only farm pause/delete, strict GPU/override validation, fail-closed listFarms, inject lock, port/targets/English risk checks', async () => {
    const dir = await makeDir()
    const profiles = [
      { id: 'p_farm', name: 'Warming', persona_id: 'mac-m2', proxy_id: 'px_1', timezone: 'America/Los_Angeles', languages: ['en-US', 'en'], overrides: { gpu: 'mac-m1' } },
      { id: 'p_ok', name: 'OK', persona_id: 'mac-m2', proxy_id: 'px_2' },
      { id: 'p_noagent', name: 'NoAgent', persona_id: 'mac-m2', proxy_id: 'px_3' },
    ]
    const personas = [
      { id: 'mac-m2', os: 'macOS', gpu: 'Apple M2', screen: [1440, 900], weight: 0.4 },
      { id: 'mac-m1', os: 'macOS', gpu: 'Apple M1', screen: [1440, 900], weight: 0.3 },
      { id: 'win-11', os: 'Windows', gpu: 'RTX 3060', screen: [1920, 1080], weight: 0.5 },
    ]
    const proxies = [
      { id: 'px_1', name: 'US1', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US', last_timezone: 'America/Los_Angeles' },
      { id: 'px_2', name: 'US2', kind: 'http', host: '93.184.216.35', port: 8080, last_ip: '93.184.216.35', last_country: 'US', last_timezone: 'America/Los_Angeles' },
      { id: 'px_3', name: 'US3', kind: 'http', host: '93.184.216.36', port: 8080, last_ip: '93.184.216.36', last_country: 'US', last_timezone: 'America/Los_Angeles' },
    ]
    const farms = [{ id: 'farm_guard', name: 'Guard Farm', paused: false, targets: [{ id: 'p_farm' }] }]
    const { paths, driver } = makeMockDriver(dir, { profiles, proxies, personas, farms })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const recordsStore = createPublishRecordsStore({ paths })
    await accountsStore.create({ id: 'a_farm', platform: 'x', handle: '@farm', profileId: 'p_farm', proxyId: 'px_1', agent_usable: true })
    await accountsStore.create({ id: 'a_ok', platform: 'youtube', handle: '@ok', profileId: 'p_ok', proxyId: 'px_2', agent_usable: true })
    await accountsStore.create({ id: 'a_no', platform: 'instagram', handle: '@no', profileId: 'p_noagent', proxyId: 'px_3', agent_usable: false })

    const dispatcher = createSocialDispatcher({ driver, accountsStore, riskController })

    // Blocker #1: agent cannot pause or delete farms to bypass cold_start_farm_lock
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'farm_pause', farmId: 'farm_guard', paused: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'farm_delete', farmId: 'farm_guard', confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )

    // Blocker #2: unknown GPU donor rejected, persona switch re-validates existing.overrides, batchCreateProfiles validates template.overrides
    await assert.rejects(
      () => driver.upsertProfile({ id: 'p_ok', persona_id: 'mac-m2', overrides: { gpu: 'ghost-gpu' } }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    await assert.rejects(
      () => driver.upsertProfile({ id: 'p_farm', persona_id: 'win-11' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    await assert.rejects(
      () => driver.batchCreateProfiles({ count: 1, persona_id: 'mac-m2', template: { overrides: { gpu: 'win-11' } } }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    // Blocker #3: injectDraft enforces cold_start_farm_lock AND listFarms error fails closed
    const fakeAdapter = {
      platform: 'x',
      studioUrl: 'https://x.com/compose/post',
      inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://x.com/compose/post', message: 'ok' }),
    }
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver,
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })
    const draft = await orchestrator.createDraft({ platform: 'x', accountIds: ['a_farm'], caption: 'direct inject' }, { caller: 'ui' })
    const injBlocked = await orchestrator.injectDraft({ recordId: draft.id, caller: 'ui' })
    assert.equal(injBlocked.tasks[0].status, 'failed')
    assert.equal(injBlocked.tasks[0].reasonCode, 'cold_start_farm_lock')

    const brokenFarmDriver = { ...driver, listFarms: async () => { throw new Error('farm store down') } }
    const brokenOrch = createPublishOrchestrator({
      accountsStore,
      driver: brokenFarmDriver,
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })
    const failDraft = await brokenOrch.createDraft({ platform: 'x', accountIds: ['a_farm'], caption: 'fail closed' }, { caller: 'ui' })
    const failRes = await brokenOrch.runPreflight({ recordId: failDraft.id, caller: 'ui' })
    assert.equal(failRes.tasks[0].status, 'failed')
    assert.equal(failRes.tasks[0].reasonCode, 'cold_start_farm_lock')

    // Non-blockers: trailing garbage port rejected, MCP targets checked, English post-now preview blocked
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'sniff_proxy', host: '93.184.216.34', port: '8080abc' }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    const guard = createMcpBrowserPermissionGuard({ accountsStore, driver })
    const denyTarget = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_farm_plan',
      arguments: { profile_ids: ['p_ok'], targets: [{ id: 'p_noagent' }], spec: { urls: ['https://www.wikipedia.org/'] } },
    })
    assert.equal(denyTarget?.kind, 'deny')
    assert.equal(denyTarget?.info?.code, 'account-not-usable')

    const denyPostNowPreview = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_click',
      arguments: { profile_id: 'p_ok', text: 'post now preview' },
    })
    assert.equal(denyPostNowPreview?.kind, 'deny')
    assert.equal(denyPostNowPreview?.info?.code, 'publish-confirmation-required')

    const denyNonStrUrl = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_warm_up',
      arguments: { profile_ids: ['p_ok'], plan: { urls: [{ url: 'file:///etc/passwd' }] } },
    })
    assert.equal(denyNonStrUrl?.kind, 'deny')
    assert.equal(denyNonStrUrl?.info?.code, 'unsafe-url')

    for (const badUrlsVal of [{ bad: 1 }, 123, true, '']) {
      const denyBadUrls = await guard.evaluatePreExecute({
        name: 'mcp__omnimux-social-browser__fury_farm_plan',
        arguments: { profile_ids: ['p_ok'], spec: { urls: badUrlsVal } },
      })
      assert.equal(denyBadUrls?.kind, 'deny')
      assert.equal(denyBadUrls?.info?.code, 'unsafe-url')
    }
  })

  it('re-checks cold_start_farm_lock inside confirmPublish when a farm starts after preflight or listFarms throws', async () => {
    const dir = await makeDir()
    const profiles = [{ id: 'p_conf', name: 'Confirm', persona_id: 'mac-m2', proxy_id: 'px_1', timezone: 'America/Los_Angeles', languages: ['en-US', 'en'] }]
    const proxies = [{ id: 'px_1', name: 'US', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US', last_timezone: 'America/Los_Angeles' }]
    const { paths, driver, farmState } = makeMockDriver(dir, { profiles, proxies, farms: [] })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const recordsStore = createPublishRecordsStore({ paths })
    await accountsStore.create({ id: 'a_conf', platform: 'x', handle: '@confirm', profileId: 'p_conf', proxyId: 'px_1', agent_usable: true })

    let submitCalled = false
    const fakeAdapter = {
      platform: 'x',
      studioUrl: 'https://x.com/compose/post',
      inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://x.com/compose/post', message: 'ok' }),
      submitDraft: async () => {
        submitCalled = true
        return { ok: true, status: 'published', publishedUrl: 'https://x.com/post/1' }
      },
    }
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver,
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })

    const draft = await orchestrator.createDraft({ platform: 'x', accountIds: ['a_conf'], caption: 'window race' }, { caller: 'ui' })
    const pre = await orchestrator.runPreflight({ recordId: draft.id, caller: 'ui' })
    assert.equal(pre.tasks[0].status, 'preflight')
    await recordsStore.updateTask(draft.id, pre.tasks[0].id, { status: 'awaiting_confirm' })

    // Start farm AFTER preflight passed
    farmState.push({ id: 'farm_late', name: 'Late Warmup', paused: false, targets: [{ id: 'p_conf' }] })
    const blocked = await orchestrator.confirmPublish({ recordId: draft.id, confirm: true, caller: 'ui' })
    assert.equal(blocked.tasks[0].status, 'failed')
    assert.equal(blocked.tasks[0].reasonCode, 'cold_start_farm_lock')
    assert.equal(submitCalled, false)

    // listFarms() throwing during confirmPublish also fails closed
    const brokenOrch = createPublishOrchestrator({
      accountsStore,
      driver: { ...driver, listFarms: async () => { throw new Error('farm read boom') } },
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })
    const draftErr = await brokenOrch.createDraft({ platform: 'x', accountIds: ['a_conf'], caption: 'boom' }, { caller: 'ui' })
    await recordsStore.updateTask(draftErr.id, draftErr.tasks[0].id, { status: 'awaiting_confirm' })
    const blockedErr = await brokenOrch.confirmPublish({ recordId: draftErr.id, confirm: true, caller: 'ui' })
    assert.equal(blockedErr.tasks[0].status, 'failed')
    assert.equal(blockedErr.tasks[0].reasonCode, 'cold_start_farm_lock')
    assert.equal(submitCalled, false)

    // Explicit UI overrideColdStartLock bypasses the lock
    const overrideDraft = await orchestrator.createDraft(
      { platform: 'x', accountIds: ['a_conf'], caption: 'override ok', overrideColdStartLock: true },
      { caller: 'ui' },
    )
    await recordsStore.updateTask(overrideDraft.id, overrideDraft.tasks[0].id, { status: 'awaiting_confirm' })
    const allowed = await orchestrator.confirmPublish({ recordId: overrideDraft.id, confirm: true, caller: 'ui' })
    assert.equal(allowed.tasks[0].status, 'published')
    assert.equal(submitCalled, true)
  })

  it('denies malformed/blank urls across all MCP slots, allows omitted defaults, and blocks agent overrideColdStartLock bypass', async () => {
    const dir = await makeDir()
    const profiles = [
      { id: 'p_ok', name: 'OK', persona_id: 'mac-m2', proxy_id: 'px_1', timezone: 'America/Los_Angeles', languages: ['en-US', 'en'] },
    ]
    const proxies = [
      { id: 'px_1', name: 'US', kind: 'http', host: '93.184.216.34', port: 8080, last_ip: '93.184.216.34', last_country: 'US', last_timezone: 'America/Los_Angeles' },
    ]
    const farms = [{ id: 'farm_active', name: 'Active Warmup', paused: false, targets: [{ id: 'p_ok' }] }]
    const { paths, driver } = makeMockDriver(dir, { profiles, proxies, farms })
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const recordsStore = createPublishRecordsStore({ paths })
    await accountsStore.create({ id: 'a_ok', platform: 'x', handle: '@ok', profileId: 'p_ok', proxyId: 'px_1', agent_usable: true })

    const guard = createMcpBrowserPermissionGuard({ accountsStore, driver })
    for (const badUrlsVal of [{ bad: 1 }, 123, true, false, 0, '', '   ']) {
      const denyCases = [
        { name: 'mcp__omnimux-social-browser__fury_warm_up', arguments: { profile_ids: ['p_ok'], urls: badUrlsVal } },
        { name: 'mcp__omnimux-social-browser__fury_warm_up', arguments: { profile_ids: ['p_ok'], plan: { urls: badUrlsVal } } },
        { name: 'mcp__omnimux-social-browser__fury_farm_plan', arguments: { profile_ids: ['p_ok'], spec: { urls: badUrlsVal } } },
      ]
      for (const req of denyCases) {
        const denyBadUrls = await guard.evaluatePreExecute(req)
        assert.equal(denyBadUrls?.kind, 'deny', `${req.name} ${JSON.stringify(badUrlsVal)}`)
        assert.equal(denyBadUrls?.info?.code, 'unsafe-url', `${req.name} ${JSON.stringify(badUrlsVal)}`)
      }
    }

    for (const omitted of [undefined, null]) {
      const allowWarm = await guard.evaluatePreExecute({
        name: 'mcp__omnimux-social-browser__fury_warm_up',
        arguments: { profile_ids: ['p_ok'], urls: omitted },
      })
      assert.equal(allowWarm, null)
      const allowFarm = await guard.evaluatePreExecute({
        name: 'mcp__omnimux-social-browser__fury_farm_plan',
        arguments: { profile_ids: ['p_ok'], spec: { urls: omitted } },
      })
      assert.equal(allowFarm, null)
    }

    let submitCalled = false
    const fakeAdapter = {
      platform: 'x',
      studioUrl: 'https://x.com/compose/post',
      inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://x.com/compose/post', message: 'ok' }),
      submitDraft: async () => {
        submitCalled = true
        return { ok: true, status: 'published', publishedUrl: 'https://x.com/post/2' }
      },
    }
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver,
      mediaStore: { resolveMediaItems: async () => [] },
      recordsStore,
      riskController,
      adapters: { get: () => fakeAdapter },
    })

    const overrideDraft = await orchestrator.createDraft(
      { platform: 'x', accountIds: ['a_ok'], caption: 'agent blocked', overrideColdStartLock: true },
      { caller: 'ui' },
    )
    await recordsStore.updateTask(overrideDraft.id, overrideDraft.tasks[0].id, { status: 'awaiting_confirm' })
    const agentBlocked = await orchestrator.confirmPublish({ recordId: overrideDraft.id, confirm: true, caller: 'agent' })
    assert.equal(agentBlocked.tasks[0].status, 'failed')
    assert.equal(agentBlocked.tasks[0].reasonCode, 'cold_start_farm_lock')
    assert.equal(submitCalled, false)
  })
})
