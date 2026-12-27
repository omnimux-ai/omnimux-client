import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountActions } from '../accounts/account-actions.js'
import { createAccountsStore } from '../accounts/store.js'
import { createMcpBrowserPermissionGuard } from '../accounts/permission.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { SocialError } from '../errors.js'
import { createPreflightInjectStage } from '../publish/preflight-inject.js'
import { createRiskController } from './controller.js'
import { evaluateAccountConsistency, evaluateMatrixConsistency } from '../engine/consistency.js'
import { createCdpPageSession, createRawCdpClient } from '../engine/cdp-session.js'
import { createPiBrowseResources } from '../engine/pibrowse-resources.js'

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-p0-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Anti-Risk P0 regressions and Iron Gate', () => {
  it('Bug #1: publish preflight ACTUALLY blocks same-platform shared exit IP without crashing on missing warnings', async () => {
    const accounts = [
      { id: 'a1', handle: '@tt1', platform: 'tiktok', status: 'active', loginState: 'logged_in', agent_usable: true, profileId: 'p1', proxyId: 'px1' },
      { id: 'a2', handle: '@tt2', platform: 'tiktok', status: 'active', loginState: 'logged_in', agent_usable: true, profileId: 'p2', proxyId: 'px2' },
    ]
    const profiles = [
      { id: 'p1', name: 'P1', proxy_id: 'px1', timezone: null, languages: null },
      { id: 'p2', name: 'P2', proxy_id: 'px2', timezone: null, languages: null },
    ]
    const proxies = [
      { id: 'px1', name: 'PX1', host: '1.1.1.1', last_ip: '198.51.100.42', last_country: 'US' },
      { id: 'px2', name: 'PX2', host: '2.2.2.2', last_ip: '198.51.100.42', last_country: 'US' },
    ]
    const updatedTasks = []
    const stage = createPreflightInjectStage({
      runtime: {
        emitProgress: () => {},
        loadRuntimeContext: async () => ({}),
        surfaceBrowserForHumanAuth: async () => {},
      },
      adapters: new Map(),
      driver: {},
      recordsStore: {
        updateTask: async (recordId, taskId, patch) => {
          updatedTasks.push({ recordId, taskId, patch })
          return { record: { id: recordId, tasks: [{ id: taskId, ...patch }] }, task: { id: taskId, ...patch } }
        },
      },
      riskController: { checkPreflight: async () => ({ allowed: true }) },
      logger: { warn: () => {} },
    })

    const res = await stage.executeTaskPreflight({
      recordId: 'rec1',
      record: { id: 'rec1', platform: 'tiktok' },
      task: { id: 't1', accountId: 'a1', exitKey: 'ip:198.51.100.42' },
      adapter: { studioUrl: 'https://www.tiktok.com', inspectSession: async () => ({ ok: true }) },
      ctxData: {
        accounts,
        accountsById: new Map(accounts.map((a) => [a.id, a])),
        profiles,
        profilesById: new Map(profiles.map((p) => [p.id, p])),
        proxies,
        proxiesById: new Map(proxies.map((px) => [px.id, px])),
        devices: [],
        devicesById: new Map(),
      },
      caller: 'ui',
    })

    assert.equal(res.passed, false)
    assert.equal(updatedTasks[0].patch.status, 'failed')
    assert.equal(updatedTasks[0].patch.reasonCode, 'consistency-high-risk')
    assert.match(updatedTasks[0].patch.message, /同平台出口重叠/)
  })

  it('Bug #2: reads PiBrowse profile.languages array, covers expanded countries, and treats null as auto-follow pass', () => {
    const mismatch = evaluateAccountConsistency({
      account: { id: 'a1', platform: 'tiktok', handle: '@nl1', profileId: 'p1', proxyId: 'px1', status: 'active' },
      accounts: [{ id: 'a1', platform: 'tiktok', handle: '@nl1', profileId: 'p1', proxyId: 'px1', status: 'active' }],
      profiles: [{ id: 'p1', name: 'NL-1', proxy_id: 'px1', timezone: 'Europe/Amsterdam', languages: ['zh-CN', 'zh'] }],
      proxies: [{ id: 'px1', name: 'NL-DC', host: '5.5.5.5', last_country: 'NL', last_ip: '203.0.113.55', last_org: 'Hetzner Online GmbH' }],
      hostPlatform: 'darwin',
    })
    assert.equal(mismatch.level, 'warn')
    assert.equal(mismatch.alignable, true)
    assert.ok(mismatch.checks.some((c) => c.id === 'language_country' && c.level === 'warn'))
    assert.ok(mismatch.checks.some((c) => c.id === 'ip_purity' && c.level === 'warn'))

    const autoFollow = evaluateAccountConsistency({
      account: { id: 'a1', platform: 'tiktok', handle: '@pl1', profileId: 'p1', proxyId: 'px1', status: 'active' },
      accounts: [{ id: 'a1', platform: 'tiktok', handle: '@pl1', profileId: 'p1', proxyId: 'px1', status: 'active' }],
      profiles: [{ id: 'p1', name: 'PL-1', persona_id: 'windows-11-rtx', proxy_id: 'px1', timezone: null, languages: null }],
      proxies: [{ id: 'px1', name: 'PL-Res', host: '6.6.6.6', last_country: 'PL', last_ip: '203.0.113.66', last_org: 'Comcast Cable' }],
      hostPlatform: 'darwin',
    })
    assert.equal(autoFollow.alignable, false)
    assert.ok(autoFollow.checks.some((c) => c.id === 'timezone_country' && c.level === 'pass'))
    assert.ok(autoFollow.checks.some((c) => c.id === 'language_country' && c.level === 'pass'))
    assert.ok(autoFollow.checks.some((c) => c.id === 'persona_host_os' && c.level === 'warn'))
  })

  it('reuses normalizePersonaOsFamily in ConsistencyGuard for compact OS IDs and rejects false substrings', () => {
    const evalWith = (personaId, hostPlatform) => evaluateAccountConsistency({
      account: { id: 'a1', platform: 'tiktok', handle: '@os1', profileId: 'p1', proxyId: 'px1', status: 'active' },
      accounts: [{ id: 'a1', platform: 'tiktok', handle: '@os1', profileId: 'p1', proxyId: 'px1', status: 'active' }],
      profiles: [{ id: 'p1', name: 'OS-1', persona_id: personaId, proxy_id: 'px1', timezone: null, languages: null }],
      proxies: [{ id: 'px1', name: 'US-Res', host: '6.6.6.6', last_country: 'US', last_ip: '203.0.113.66', last_org: 'Comcast Cable' }],
      hostPlatform,
    })

    for (const macId of ['mac14', 'macos15', 'osx14']) {
      assert.ok(evalWith(macId, 'win32').checks.some((c) => c.id === 'persona_host_os' && c.level === 'warn'), macId)
    }
    assert.ok(evalWith('win11', 'darwin').checks.some((c) => c.id === 'persona_host_os' && c.level === 'warn'))

    for (const benignId of ['macaroni', 'chaos x']) {
      assert.equal(evalWith(benignId, 'win32').checks.some((c) => c.id === 'persona_host_os'), false, benignId)
    }
    assert.equal(evalWith('twin-linux', 'darwin').checks.some((c) => c.id === 'persona_host_os'), false)
  })

  it('Bug #3 & rotate_url SSRF: sends bare geoipPath without ipinfo prefix and blocks private rotate DNS', async () => {
    const calls = []
    const resources = createPiBrowseResources({
      configStore: { load: async () => ({ geoipPath: null }), update: async () => ({}) },
      ipcClient: { call: async () => ({}) },
      sidecar: { getStatus: () => ({ running: true, generation: 1 }) },
      logger: { warn: () => {} },
      callIpc: async (method, params) => {
        calls.push({ method, params })
        if (method === 'proxies.list') {
          return {
            proxies: [
              { id: 'px1', kind: 'http', host: 'proxy.example.com', port: 8080, rotate_url: 'https://rebind.example.com/rotate' },
            ],
          }
        }
        return { ok: true }
      },
      markOfflineIfError: () => false,
      findLocalProfile: async () => null,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    })

    await resources.checkProxy({ proxyId: 'px1', action: 'check', geoipPath: '/opt/geo/GeoLite2-City.mmdb' })
    const checkCall = calls.find((c) => c.method === 'proxies.check')
    assert.equal(checkCall.params.checker_url, '/opt/geo/GeoLite2-City.mmdb')
    assert.equal(checkCall.params.checker_url.includes('ipinfo.io'), false)

    await assert.rejects(
      () => resources.checkProxy({ proxyId: 'px1', action: 'rotate' }),
      (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
    )
    assert.equal(calls.some((c) => c.method === 'proxies.rotate'), false)
  })

  it('Bug #4, Exit IP Drift Lock, UI-only unlock, launch iron gate, and matrix collision clusters', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const riskController = createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } })
    const upserts = []
    const profiles = [
      { id: 'p1', name: 'P1', proxy_id: 'px1', timezone: 'Asia/Shanghai', languages: ['zh-CN', 'zh'] },
      { id: 'p2', name: 'P2', proxy_id: 'px2', timezone: null, languages: null },
    ]
    const proxies = [
      { id: 'px1', name: 'US-1', host: '1.1.1.1', last_ip: '203.0.113.10', last_country: 'US', last_org: 'Comcast Cable' },
      { id: 'px2', name: 'US-2', host: '2.2.2.2', last_ip: '203.0.113.10', last_country: 'US', last_org: 'Hetzner Online GmbH' },
    ]
    const acc1 = await accountsStore.create({ id: 'a1', platform: 'tiktok', handle: '@one', profileId: 'p1', proxyId: 'px1', agent_usable: true })
    await accountsStore.create({ id: 'a2', platform: 'tiktok', handle: '@two', profileId: 'p2', proxyId: 'px2', agent_usable: true })

    const fakeDriver = {
      isSidecarRunning: () => true,
      listProfiles: async () => ({ profiles }),
      listProxies: async () => ({ proxies }),
      upsertProfile: async (payload) => {
        upserts.push(payload)
        return { ok: true, id: payload.id, profile: payload }
      },
      launchProfile: async () => ({ ok: true }),
      getRuntimeStatus: async () => ({ sidecar: { running: true } }),
      checkProxy: async () => ({ ok: true, result: { ip: '203.0.113.10', country: 'US', org: 'Comcast Cable', latency_ms: 88 } }),
    }
    const ctx = {
      isDriverSidecarRunning: async () => true,
      safeLoadDriverContext: async () => ({ profiles, proxies }),
      safeLoadDevices: async () => [],
      assertProfileIdsUsableForCaller: async () => {},
      assertDeviceIdsUsableForCaller: async () => {},
      launchInteractiveWindow: async () => ({ ok: true }),
    }
    const accountActions = createAccountActions({ ctx, driver: fakeDriver, accountsStore, logger: { warn: () => {} } })

    // Bug #4: updating proxyId sends alignToProxy: true
    await accountActions.manageAccount({ action: 'update', accountId: acc1.id, proxyId: 'px1' }, { caller: 'ui' })
    assert.equal(upserts[0].alignToProxy, true)

    // Launch iron gate blocks same-platform shared exit IP (cannot be bypassed by agent)
    await assert.rejects(
      () => accountActions.manageAccount({ action: 'launch_browser', accountId: acc1.id, ignoreRiskGate: true, confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'consistency-high-risk',
    )

    // Matrix returns collision clusters
    const matrix = evaluateMatrixConsistency({ accounts: await accountsStore.list(), profiles, proxies })
    assert.equal(matrix.collisionClusters.length, 1)
    assert.equal(matrix.summary.high, 2)
    assert.equal(matrix.summary.datacenterCount, 1)

    // Dispatcher set_exit_ip_lock + align_locale + UI-only unlock
    const dispatcher = createSocialDispatcher({
      driver: fakeDriver,
      accountsStore,
      teamClient: { getStatus: async () => ({}) },
      riskController,
      logger: { warn: () => {} },
    })
    const lockRes = await dispatcher.manageRisk({ action: 'set_exit_ip_lock', accountId: 'a1', enabled: true }, { caller: 'agent' })
    assert.equal(lockRes.account.strictExitIpLock, true)
    assert.equal(lockRes.account.boundExitIp, '203.0.113.10')

    // Agent cannot unlock or rebind existing locked IP
    await assert.rejects(
      () => dispatcher.manageRisk({ action: 'set_exit_ip_lock', accountId: 'a1', enabled: false, confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )
    await assert.rejects(
      () => accountsStore.update('a1', { boundExitIp: '198.51.100.99' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )

    // UI unlock requires confirm: true
    const needConfirm = await dispatcher.manageRisk({ action: 'set_exit_ip_lock', accountId: 'a1', enabled: false }, { caller: 'ui' })
    assert.equal(needConfirm.ok, false)
    assert.equal(needConfirm.error, 'confirmation-required')
    const unlocked = await dispatcher.manageRisk({ action: 'set_exit_ip_lock', accountId: 'a1', enabled: false, confirm: true }, { caller: 'ui' })
    assert.equal(unlocked.account.strictExitIpLock, false)

    // align_locale resets profile to follow proxy
    await dispatcher.manageRisk({ action: 'align_locale', accountId: 'a1' }, { caller: 'ui' })
    assert.equal(upserts[upserts.length - 1].alignToProxy, true)

    // Drift lock triggers high risk when live IP diverges from locked boundExitIp
    proxies[1].last_ip = '203.0.113.99'
    await accountsStore.update('a1', { strictExitIpLock: true, boundExitIp: '203.0.113.18' }, { caller: 'ui' })
    const overview = await dispatcher.getRiskOverview()
    const a1Overview = overview.accounts.find((a) => a.accountId === 'a1')
    assert.ok(a1Overview.consistency.checks.some((c) => c.id === 'exit_ip_drift_lock' && c.level === 'high'))
    assert.ok(overview.auditLog.some((e) => e.type === 'exit_ip_lock_enabled'))
    assert.ok(overview.auditLog.some((e) => e.type === 'exit_ip_lock_disabled'))
    assert.ok(overview.auditLog.some((e) => e.type === 'profile_locale_aligned'))
  })

  it('forbids Runtime.enable, Debugger.enable, and Console.enable and dispatches physical Enter in typeTextHuman', async () => {
    const sent = []
    class FakeWs {
      constructor() {
        this.readyState = 1
        this.listeners = new Map()
      }
      addEventListener(type, fn, opts) {
        if (!this.listeners.has(type)) this.listeners.set(type, [])
        this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
      }
      send(raw) {
        const req = JSON.parse(raw)
        sent.push(req)
        let result = {}
        if (req.method === 'Target.getTargets') {
          result = { targetInfos: [{ targetId: 't1', type: 'page', url: 'https://www.tiktok.com/tiktokstudio/upload' }] }
        } else if (req.method === 'Target.attachToTarget') {
          result = { sessionId: 's1' }
        }
        queueMicrotask(() => {
          for (const item of [...(this.listeners.get('message') || [])]) {
            item.fn({ data: JSON.stringify({ id: req.id, result }) })
          }
        })
      }
      close() {
        this.readyState = 3
      }
    }

    const rawClient = createRawCdpClient('ws://127.0.0.1:9555/devtools/browser/p0', { WebSocketImpl: FakeWs })
    await rawClient.open()
    for (const method of ['Runtime.enable', 'Debugger.enable', 'Console.enable']) {
      await assert.rejects(
        () => rawClient.call(method, {}),
        (err) => err instanceof SocialError && err.code === 'permission-denied',
      )
    }
    rawClient.close()

    sent.length = 0
    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9555/devtools/browser/p0',
      WebSocketImpl: FakeWs,
    })
    await session.typeTextHuman('First\nSecond', { mode: 'human' })
    await session.dispose()
    assert.ok(sent.some((m) => m.method === 'Input.dispatchKeyEvent' && m.params?.type === 'keyDown' && m.params?.key === 'Enter' && m.params?.windowsVirtualKeyCode === 13))
    const emitted = sent
      .map((m) => {
        if (m.method === 'Input.insertText') return m.params?.text || ''
        if (m.method === 'Input.dispatchKeyEvent' && m.params?.type === 'keyDown' && m.params?.key === 'Enter') return '\n'
        return ''
      })
      .join('')
    assert.equal(emitted, 'First\nSecond')
  })

  it('closes review findings: non-boolean lock bypass, runtimeKind flip, MCP element/draft bypass, type prose, launch_profile gate, and checker_url validation', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const riskController = createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } })
    const acc = await accountsStore.create({
      id: 'lock_1',
      platform: 'tiktok',
      handle: '@lock1',
      profileId: 'p_lock',
      proxyId: 'px_1',
      agent_usable: true,
      strictExitIpLock: true,
      boundExitIp: '203.0.113.10',
    }, { caller: 'ui' })
    await accountsStore.create({
      id: 'peer_1',
      platform: 'tiktok',
      handle: '@peer1',
      profileId: 'p_peer',
      proxyId: 'px_2',
      agent_usable: true,
    }, { caller: 'ui' })

    // Invalid IP string rejected
    await assert.rejects(
      () => accountsStore.update(acc.id, { boundExitIp: 'not-an-ip' }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    // Non-boolean falsy strictExitIpLock bypass rejected
    for (const badVal of [null, 0, '', false, 'false']) {
      await assert.rejects(
        () => accountsStore.update(acc.id, { strictExitIpLock: badVal }, { caller: 'agent' }),
        (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
      )
    }
    // runtimeKind flip to device cannot wipe lock
    await assert.rejects(
      () => accountsStore.update(acc.id, { runtimeKind: 'device' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )
    // boundExitIpAt modification blocked while locked
    await assert.rejects(
      () => accountsStore.update(acc.id, { boundExitIpAt: '2026-12-27T00:00:00.000Z' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-permission-owner-only',
    )

    // MCP guard catches element attr, rejects cross-field draft bypass, allows normal fury_type prose, rejects credentials/bad port
    const guard = createMcpBrowserPermissionGuard({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [{ id: 'p_lock', name: 'Lock' }] }) },
    })
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_click', arguments: { profile: 'p_lock', element: 'button.publish' } }))?.info?.code,
      'publish-confirmation-required',
    )
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_click', arguments: { profile: 'p_lock', text: '立即发布', label: 'preview' } }))?.info?.code,
      'publish-confirmation-required',
    )
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_click', arguments: { profile: 'p_lock', text: '删除账号', selector: '.cancel-btn' } }))?.info?.code,
      'publish-confirmation-required',
    )
    assert.equal(
      await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_type', arguments: { profile: 'p_lock', text: 'How to publish a book' } }),
      null,
    )
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_type', arguments: { profile: 'p_lock', text: 'preview video', pressEnter: true } }))?.info?.code,
      'publish-confirmation-required',
    )
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_open_url', arguments: { profile: 'p_lock', url: 'https://user:pass@example.com/' } }))?.info?.code,
      'unsafe-url',
    )
    assert.equal(
      (await guard.evaluatePreExecute({ name: 'mcp__omnimux-social-browser__fury_open_url', arguments: { profile: 'p_lock', url: 'https://example.com:22/' } }))?.info?.code,
      'unsafe-url',
    )

    // launch_profile iron gate blocks shared exit IP just like launch_browser
    const profiles = [
      { id: 'p_lock', name: 'Lock', proxy_id: 'px_1', timezone: null, languages: null },
      { id: 'p_peer', name: 'Peer', proxy_id: 'px_2', timezone: null, languages: null },
    ]
    const proxies = [
      { id: 'px_1', last_ip: '203.0.113.10', last_country: 'US' },
      { id: 'px_2', last_ip: '203.0.113.10', last_country: 'US' },
    ]
    const dispatcher = createSocialDispatcher({
      driver: {
        isSidecarRunning: () => true,
        listProfiles: async () => ({ profiles }),
        listProxies: async () => ({ proxies }),
        launchProfile: async () => ({ ok: true }),
      },
      accountsStore,
      teamClient: { getStatus: async () => ({}) },
      riskController,
      logger: { warn: () => {} },
    })
    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'launch_profile', profileId: 'p_lock' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'consistency-high-risk',
    )
    // Agent cannot lock unverified arbitrary exit IP
    await assert.rejects(
      () => dispatcher.manageRisk({ action: 'set_exit_ip_lock', accountId: 'peer_1', enabled: true, exitIp: '198.51.100.250' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    // proxies.check re-validates stored HTTP checker_url before IPC
    const ipcCalls = []
    const resources = createPiBrowseResources({
      configStore: { load: async () => ({ geoipPath: null }), update: async () => ({}) },
      ipcClient: { call: async () => ({}) },
      sidecar: { getStatus: () => ({ running: true, generation: 1 }) },
      logger: { warn: () => {} },
      callIpc: async (method) => {
        ipcCalls.push(method)
        if (method === 'proxies.list') {
          return { proxies: [{ id: 'px_bad', kind: 'http', host: 'p.example.com', port: 8080, checker_url: 'https://bad.example.com/check' }] }
        }
        return { ok: true }
      },
      markOfflineIfError: () => false,
      findLocalProfile: async () => null,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    })
    await assert.rejects(
      () => resources.checkProxy({ proxyId: 'px_bad', action: 'check' }),
      (err) => err instanceof SocialError && err.code === 'insecure-endpoint',
    )
    assert.equal(ipcCalls.includes('proxies.check'), false)
  })
})
