import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { apply } from '../index.js'
import { createAnalyticsService } from '../analytics/service.js'
import { createTargetDataCollector } from '../analytics/target-collector.js'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { createPublishOrchestrator } from '../publish/orchestrator.js'
import { createLoginFlowManager } from './login-flow.js'
import { createMcpBrowserPermissionGuard, MCP_PROFILE_TARGETING_TOOLS } from './permission.js'
import { createAccountsStore } from './store.js'

const dirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-perm-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Default AI-enabled onboarding and full agent_usable enforcement across Agent & MCP tools', () => {
  it('defaults Agent create & interactive start_login accounts to agent_usable=true while preserving disabled flag on re-login', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })

    const agentCreated = await accountsStore.create({ platform: 'douyin', handle: '@agent_new' }, { caller: 'agent' })
    assert.equal(agentCreated.agent_usable, true)

    const uiCreated = await accountsStore.create({ platform: 'xhs', handle: '@ui_new' }, { caller: 'ui' })
    assert.equal(uiCreated.agent_usable, true)

    // Interactive login auto-import initiated via Agent caller also defaults to agent_usable=true
    let seq = 0
    const mockDriver = {
      upsertProfile: async ({ name }) => ({ profile: { id: `prof_${++seq}`, name } }),
      openUrl: async () => ({ ok: true }),
      openCdpPage: async () => ({
        evalMain: async () => ({
          url: 'https://creator.douyin.com/creator-micro/content/upload',
          title: '抖音创作者中心',
          bodyText: '作品管理',
          extra: { douyinUser: { nick: '抖音新号', uid: 'dy_9001', uniqueId: 'dy_fresh_01' } },
        }),
        getCookies: async () => [{ name: 'sessionid', value: 'sid_fresh' }],
        dispose: async () => {},
      }),
      stopProfile: async () => ({ stopped: true }),
      readPage: async () => ({ url: 'https://creator.douyin.com/creator-micro/content/upload', title: '', text: '' }),
    }
    const loginFlow = createLoginFlowManager({
      driver: mockDriver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 10,
      finalProbeTimeoutMs: 500,
    })

    const started = await loginFlow.startLogin(
      { platform: 'douyin', pollIntervalMs: 100, autoClose: true },
      { caller: 'agent' },
    )
    let session = started.session
    for (let i = 0; i < 30 && session.status !== 'completed'; i += 1) {
      await new Promise((r) => setTimeout(r, 20))
      session = loginFlow.getSession(started.session.id)
    }
    await loginFlow.dispose()
    assert.equal(session.status, 'completed')
    assert.ok(session.account)
    assert.equal(session.account.agent_usable, true)

    // Existing disabled account re-logged via UI retains agent_usable=false
    const disabled = await accountsStore.create(
      { platform: 'tiktok', handle: '@locked_tt', profileId: 'prof_locked', agent_usable: false },
      { caller: 'ui' },
    )
    const reauthDriver = {
      upsertProfile: async ({ id, name }) => ({ profile: { id: id || 'prof_locked', name } }),
      openUrl: async () => ({ ok: true }),
      openCdpPage: async () => ({
        clearCookies: async () => {},
        evalMain: async () => ({
          url: 'https://www.tiktok.com/tiktokstudio',
          title: 'TikTok Studio',
          bodyText: 'Upload',
          extra: { tiktokUser: { uniqueId: 'locked_tt', nickName: 'Locked TT', uid: 'tt_222' } },
        }),
        getCookies: async () => [{ name: 'sessionid', value: 'sid_tt' }],
        dispose: async () => {},
      }),
      stopProfile: async () => ({ stopped: true }),
      readPage: async () => ({ url: 'https://www.tiktok.com/tiktokstudio', title: '', text: '' }),
    }
    const reauthFlow = createLoginFlowManager({
      driver: reauthDriver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 10,
      finalProbeTimeoutMs: 500,
    })
    const reauthStarted = await reauthFlow.startLogin(
      { accountId: disabled.id, forceReauth: true, pollIntervalMs: 100, autoClose: true },
      { caller: 'ui' },
    )
    let reauthSession = reauthStarted.session
    for (let i = 0; i < 30 && reauthSession.status !== 'completed'; i += 1) {
      await new Promise((r) => setTimeout(r, 20))
      reauthSession = reauthFlow.getSession(reauthStarted.session.id)
    }
    await reauthFlow.dispose()
    assert.equal(reauthSession.status, 'completed')
    assert.equal(reauthSession.account.agent_usable, false)
  })

  it('blocks Agent mutations & raw MCP browser calls when agent_usable=false across generated inputs (property test seed: 8510)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: SUPPORTED_PLATFORMS.length - 1 }).map((i) => SUPPORTED_PLATFORMS.at(i)),
        fc.stringMatching(/^[a-z0-9_]{3,10}$/),
        fc.stringMatching(/^[a-z0-9_-]{4,10}$/),
        fc.constantFrom('id', 'name'),
        async (platform, handleSlug, profSuffix, refMode) => {
          const dir = await makeDir()
          const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
          const profileId = `prof_${profSuffix}`
          const profileName = `Display ${profSuffix}`
          let driverSideEffects = 0
          const driver = {
            listProfiles: async () => ({ profiles: [{ id: profileId, name: profileName, proxy_id: 'px_1' }] }),
            listProxies: async () => ({ proxies: [{ id: 'px_1', host: '198.51.100.9', port: 8080, last_ip: '198.51.100.9' }] }),
            openUrl: async () => { driverSideEffects += 1; return { ok: true } },
            launchProfile: async () => { driverSideEffects += 1; return { ok: true } },
            stopProfile: async () => { driverSideEffects += 1; return { stopped: true } },
            trashProfile: async () => { driverSideEffects += 1; return { ok: true } },
            checkProxy: async () => { driverSideEffects += 1; return { ok: true } },
          }

          const acc = await accountsStore.create(
            { platform, handle: `@${handleSlug}`, profileId, proxyId: 'px_1', agent_usable: false },
            { caller: 'ui' },
          )

          const guard = createMcpBrowserPermissionGuard({ accountsStore, driver })
          const targetRef = refMode === 'id' ? profileId : profileName

          const decisionStart = await guard.evaluatePreExecute({
            name: 'mcp__omnimux-social-browser__fury_open_url',
            arguments: { profile: targetRef, url: 'https://example.com' },
            signal: new AbortController().signal,
          })
          assert.equal(decisionStart?.kind, 'deny')
          assert.equal(decisionStart?.info?.code, 'account-not-usable')

          const decisionWarm = await guard.evaluatePreExecute({
            name: 'mcp__omnimux-social-browser__fury_warm_up',
            arguments: { profiles: ['unbound_profile', targetRef] },
            signal: new AbortController().signal,
          })
          assert.equal(decisionWarm?.kind, 'deny')
          assert.equal(decisionWarm?.info?.code, 'account-not-usable')

          // Owner toggles agent_usable=true in UI -> MCP guard immediately permits
          await accountsStore.update(acc.id, { agent_usable: true }, { caller: 'ui' })
          const allowedAfterEnable = await guard.evaluatePreExecute({
            name: 'mcp__omnimux-social-browser__fury_open_url',
            arguments: { profile: targetRef, url: 'https://example.com' },
            signal: new AbortController().signal,
          })
          assert.equal(allowedAfterEnable, null)
          assert.equal(driverSideEffects, 0)
        },
      ),
      { numRuns: 20, seed: 8510 },
    )
  })

  it('enforces agent_usable=false across every social_* tool, omnimuxSocial seam, and tools/pre-execute MCP listener while preserving UI access', async () => {
    const dir = await makeDir()
    const registeredTools = new Map()
    const providedServices = new Map()
    const preExecuteListeners = []
    const lifecycleDisposers = []
    let httpRegister = null
    const driverCalls = []

    const mockDriver = {
      getRuntimeStatus: async () => ({
        driver: 'pibrowse',
        sidecar: { running: true },
        platform: { prebuiltSupported: true },
        agent: { installed: true },
        core: { installed: true },
        widevine: { available: false },
        mcp: { registered: true },
        installer: {},
        paths: {},
        stats: {},
      }),
      isSidecarRunning: () => true,
      listProfiles: async () => ({
        profiles: [
          { id: 'prof_locked', name: 'Locked-Profile-Name', proxy_id: 'px_1', timezone: 'America/New_York', languages: ['en-US'] },
          { id: 'prof_open', name: 'Open-Profile-Name', proxy_id: 'px_2', timezone: 'America/Los_Angeles', languages: ['en-US'] },
          { id: 'prof_free', name: 'Standalone-Profile', allow_no_proxy: true },
          { id: 'prof_shared', name: 'Shared-Profile-Name', proxy_id: 'px_1' },
        ],
        trash: [],
        groups: [],
      }),
      listProxies: async () => ({
        proxies: [
          { id: 'px_1', name: 'US1', host: '198.51.100.1', port: 8080, last_country: 'US', last_ip: '198.51.100.1' },
          { id: 'px_2', name: 'US2', host: '198.51.100.2', port: 8080, last_country: 'US', last_ip: '198.51.100.2' },
        ],
      }),
      openUrl: async (args) => { driverCalls.push(['openUrl', args.profileId]); return { ok: true } },
      launchProfile: async (args) => { driverCalls.push(['launchProfile', args.id]); return { ok: true } },
      stopProfile: async (args) => { driverCalls.push(['stopProfile', args.id]); return { stopped: true } },
      upsertProfile: async (args) => { driverCalls.push(['upsertProfile', args.id]); return { ok: true, profile: { id: args.id || 'prof_new' } } },
      cloneProfile: async (args) => { driverCalls.push(['cloneProfile', args.profileId]); return { ok: true } },
      randomizeFingerprint: async (args) => { driverCalls.push(['rerandomize', args.profileId]); return { ok: true } },
      resetFingerprint: async (args) => { driverCalls.push(['resetFingerprint', args.profileId]); return { ok: true } },
      trashProfile: async (args) => { driverCalls.push(['trashProfile', args.profileId]); return { ok: true } },
      restoreTrash: async (args) => { driverCalls.push(['restoreTrash', args.profileId]); return { ok: true } },
      purgeTrash: async (args) => { driverCalls.push(['purgeTrash', args.profileId]); return { ok: true } },
      listTrash: async () => ({ profiles: [] }),
      checkFingerprint: async (args) => { driverCalls.push(['checkFingerprint', args.profileId]); return { ok: true } },
      bindBlocklist: async (args) => { driverCalls.push(['bindBlocklist', args.profileId]); return { ok: true } },
      installExtension: async (args) => { driverCalls.push(['installExtension', args.profileId || args.profileIds]); return { ok: true } },
      removeExtension: async (args) => { driverCalls.push(['removeExtension', args.profileId]); return { ok: true } },
      startMirror: async (args) => { driverCalls.push(['startMirror', args.sourceProfileId]); return { ok: true } },
      checkProxy: async (args) => { driverCalls.push(['checkProxy', args.proxyId]); return { ok: true, latency_ms: 42, ip: '198.51.100.1' } },
      readPage: async () => ({ url: 'https://www.tiktok.com/@locked_user', title: 'Locked', text: '' }),
      dispose: async () => {},
    }

    const mockCtx = {
      tools: { register: (t) => registeredTools.set(t.name, t), list: () => [...registeredTools.values()] },
      provide: (k, v) => providedServices.set(k, v),
      inject: (_deps, fn) => fn({
        webServer: { register: (handler) => { httpRegister = handler; return () => {} } },
        mcpManager: { register: () => () => {} },
        systemPrompt: { section: () => {} },
        on: () => () => {},
        effect: (fn2) => {
          const res = typeof fn2 === 'function' ? fn2() : null
          if (typeof res === 'function') lifecycleDisposers.push(res)
        },
        get: () => undefined,
      }),
      on: (event, fn) => {
        if (event === 'tools/pre-execute') {
          preExecuteListeners.push(fn)
        }
        return () => {
          const idx = preExecuteListeners.indexOf(fn)
          if (idx !== -1) preExecuteListeners.splice(idx, 1)
        }
      },
      effect: (fn) => {
        const res = typeof fn === 'function' ? fn() : null
        if (typeof res === 'function') lifecycleDisposers.push(res)
      },
      logger: { warn: () => {}, info: () => {}, debug: () => {} },
    }

    const handle = apply(mockCtx, {
      releaseChannel: 'development',
      home: dir,
      dshHome: join(dir, 'dsh'),
      driver: mockDriver,
      autoRegisterMcp: false,
    })
    assert.ok(httpRegister || handle.dispatcher)
    assert.equal(preExecuteListeners.length, 1, 'omnimux-social must mount global tools/pre-execute guard')

    const http = createHttpHandler(handle.dispatcher, mockCtx.logger)
    const acctTool = registeredTools.get('social_accounts_manage')
    const rtTool = registeredTools.get('social_runtime_manage')
    const analyticsTool = registeredTools.get('social_analytics')
    const dataTool = registeredTools.get('social_data_collect')
    const riskTool = registeredTools.get('social_risk_manage')
    const pubTool = registeredTools.get('social_publish_manage')

    // 1. Agent creates account -> defaults to agent_usable=true
    const agentCreated = await acctTool.execute({
      action: 'create',
      platform: 'tiktok',
      handle: '@agent_created',
      profileId: 'prof_open',
      proxyId: 'px_2',
    })
    assert.equal(agentCreated.ok, true)
    assert.equal(agentCreated.account.agent_usable, true)

    // 2. UI creates & toggles off an account -> agent_usable=false
    const uiAcc = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', handle: '@locked_user', profileId: 'prof_locked', proxyId: 'px_1', loginState: 'logged_in' },
    })
    assert.equal(uiAcc.status, 200)
    assert.equal(uiAcc.body.account.agent_usable, true)
    const lockedId = uiAcc.body.account.id

    const uiDisable = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${lockedId}/agent-usable`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { agent_usable: false },
    })
    assert.equal(uiDisable.status, 200)
    assert.equal(uiDisable.body.account.agent_usable, false)

    // Create an uncertain publish record while temporarily UI to verify Agent resolve_uncertain & delete are blocked later
    const uiDraft = await handle.publishOrchestrator.createDraft(
      { platform: 'tiktok', title: 'UI Draft', accountIds: [lockedId] },
      { caller: 'ui' },
    )
    await handle.publishRecordsStore.updateTask(uiDraft.id, uiDraft.tasks[0].id, {
      status: 'uncertain',
      ambiguousAfterSubmit: true,
    })

    driverCalls.length = 0

    // 3. Every social_accounts_manage mutation/browser/network action on lockedId fails with account-not-usable
    for (const args of [
      { action: 'update', accountId: lockedId, notes: 'x' },
      { action: 'bind_profile', accountId: lockedId, profileId: 'prof_free' },
      { action: 'launch_browser', accountId: lockedId },
      { action: 'stop_browser', accountId: lockedId },
      { action: 'probe_login', accountId: lockedId },
      { action: 'check_network', accountId: lockedId },
      { action: 'start_login', accountId: lockedId },
      { action: 'start_login', profileId: 'prof_locked' },
      { action: 'archive', accountId: lockedId },
      { action: 'restore', accountId: lockedId },
      { action: 'delete', accountId: lockedId, confirm: true },
      { action: 'create', platform: 'x', handle: '@hijack', profileId: 'prof_locked' },
    ]) {
      const res = await acctTool.execute(args)
      assert.equal(res.ok, false, `${args.action} must fail for disabled account`)
      assert.equal(res.error, 'account-not-usable', `${args.action} returned ${res.error}`)
    }

    for (const batchAction of ['check_network', 'launch_browser', 'stop_browser', 'probe_login', 'archive', 'restore', 'delete']) {
      const bRes = await acctTool.execute({
        action: 'batch',
        batchAction,
        accountIds: [lockedId],
        ...(batchAction === 'delete' ? { confirm: true } : {}),
      })
      assert.equal(bRes.ok, false, `batch ${batchAction} must fail`)
      assert.equal(bRes.failed, 1, `batch ${batchAction} failed count`)
      assert.equal(bRes.results[0].status, 'failed')
      assert.match(bRes.results[0].error, /agent_usable=false/)
    }

    // 4. Every social_runtime_manage profile-targeted action on prof_locked fails with account-not-usable
    for (const args of [
      { action: 'upsert_profile', id: 'prof_locked', name: 'Renamed' },
      { action: 'launch_profile', profileId: 'prof_locked' },
      { action: 'stop_profile', profileId: 'prof_locked' },
      { action: 'clone_profile', profileId: 'prof_locked' },
      { action: 'rerandomize', profileId: 'prof_locked' },
      { action: 'reset_fingerprint', profileId: 'prof_locked' },
      { action: 'trash_profile', profileId: 'prof_locked' },
      { action: 'restore_profile', profileId: 'prof_locked' },
      { action: 'purge', profileId: 'prof_locked', confirm: true },
      { action: 'detect_suite', profileId: 'prof_locked' },
      { action: 'bind_blocklist', profileId: 'prof_locked', blocklists: ['default'] },
      { action: 'release_sessions', profileId: 'prof_locked' },
      { action: 'install_extension', profileId: 'prof_locked', source: 'ext_1' },
      { action: 'install_extension', source: 'ext_1' },
      { action: 'install_extension', profileIds: ['   '], source: 'ext_1' },
      { action: 'remove_extension', profileId: 'prof_locked', extensionId: 'ext_1', confirm: true },
      { action: 'remove_extension', extensionId: 'ext_1', confirm: true },
      { action: 'remove_extension', profileId: '  ', extensionId: 'ext_1', confirm: true },
      { action: 'mirror_start', sourceProfileId: 'prof_open', targetProfileIds: ['prof_locked'] },
      { action: 'mirror_start', profileIds: ['prof_open', 'prof_locked'] },
    ]) {
      const res = await rtTool.execute(args)
      assert.equal(res.ok, false, `runtime.${args.action} must fail`)
      assert.equal(res.error, 'account-not-usable', `runtime.${args.action} returned ${res.error}`)
    }

    // Standalone profile still works via Agent
    const okFreeLaunch = await rtTool.execute({ action: 'launch_profile', profileId: 'prof_free' })
    assert.equal(okFreeLaunch.ok, true)

    // 5. social_risk_manage, social_publish_manage, social_analytics, social_data_collect & seam
    const riskStage = await riskTool.execute({ action: 'set_stage', accountId: lockedId, stage: 'warming' })
    assert.equal(riskStage.ok, false)
    assert.equal(riskStage.error, 'account-not-usable')

    const riskProbe = await riskTool.execute({ action: 'run_probe', accountId: lockedId })
    assert.equal(riskProbe.ok, false)
    assert.equal(riskProbe.error, 'account-not-usable')

    const resUncertain = await pubTool.execute({
      action: 'resolve_uncertain',
      recordId: uiDraft.id,
      taskId: uiDraft.tasks[0].id,
      resolution: 'confirmed_not_published',
      confirm: true,
    })
    assert.equal(resUncertain.ok, false)
    assert.equal(resUncertain.error, 'account-not-usable')

    const delPub = await pubTool.execute({ action: 'delete', recordId: uiDraft.id, confirm: true })
    assert.equal(delPub.ok, false)
    assert.equal(delPub.error, 'account-not-usable')

    const syncRes = await analyticsTool.execute({ action: 'sync', accountId: lockedId })
    assert.equal(syncRes.ok, false)
    assert.equal(syncRes.error, 'account-not-usable')

    const explicitCollect = await dataTool.execute({
      action: 'collect_profile',
      platform: 'tiktok',
      handle: '@someone',
      accountId: lockedId,
    })
    assert.equal(explicitCollect.ok, false)
    assert.equal(explicitCollect.reasonCode, 'account-not-usable')

    const seamCollect = await providedServices.get('omnimuxSocial').collectProfile({
      platform: 'tiktok',
      handle: '@someone',
      accountId: lockedId,
    })
    assert.equal(seamCollect.ok, false)
    assert.equal(seamCollect.reasonCode, 'account-not-usable')

    // Auto-select must skip agent_usable=false account and fail with account-not-usable when allowAnonymousProfile=false (no enabled tiktok exists except @agent_created which uses needs_login)
    const noAnonCollect = await dataTool.execute({
      action: 'collect_profile',
      platform: 'tiktok',
      handle: '@someone',
      allowAnonymousProfile: false,
    })
    assert.equal(noAnonCollect.ok, false)
    assert.equal(noAnonCollect.reasonCode, 'account-not-usable')

    // Verify auto-select with allowAnonymousProfile=true uses anonymous_profile (never disabled prof_locked)
    const anonCollect = await dataTool.execute({
      action: 'collect_profile',
      platform: 'tiktok',
      handle: '@someone',
      allowAnonymousProfile: true,
    })
    assert.equal(anonCollect.carrier?.kind, 'anonymous_profile')
    assert.notEqual(anonCollect.carrier?.profileId, 'prof_locked')

    // Verify ZERO driver mutations touched prof_locked / px_1 (only prof_free launch & anonymous profile)
    assert.equal(driverCalls.some(([, id]) => id === 'prof_locked' || id === 'px_1'), false)
    assert.deepEqual(driverCalls, [
      ['launchProfile', 'prof_free'],
      ['upsertProfile', undefined],
      ['launchProfile', 'prof_new'],
      ['stopProfile', 'prof_new'],
    ])

    // 6. Real registered tools/pre-execute listener blocks mcp__omnimux-social-browser__fury_* by ID or exact name
    const runPreExecute = preExecuteListeners[0]
    const nextAllow = async () => ({ kind: 'allow' })
    const abortedAc = new AbortController()
    abortedAc.abort()
    const abortedDecision = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'prof_locked', url: 'https://www.tiktok.com' },
      signal: abortedAc.signal,
    }, nextAllow)
    assert.equal(abortedDecision.kind, 'cancel')
    const byId = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_start_profile',
      arguments: { profile: 'prof_locked' },
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(byId.kind, 'deny')
    assert.equal(byId.info.code, 'account-not-usable')

    const byName = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_click',
      arguments: { profile: 'Locked-Profile-Name', element: 'button.submit' },
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(byName.kind, 'deny')
    assert.equal(byName.info.code, 'account-not-usable')

    const nonTargeting = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_list_profiles',
      arguments: {},
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(nonTargeting.kind, 'allow')

    const enabledMcp = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'Open-Profile-Name', url: 'https://www.tiktok.com' },
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(enabledMcp.kind, 'allow')

    // Shared profile: 1 enabled + 1 disabled active account -> fail-closed deny; archived disabled superseded by active enabled -> allow
    const sharedDisabled = await handle.accountsStore.create({
      platform: 'x',
      handle: '@shared_disabled',
      profileId: 'prof_shared',
      agent_usable: false,
    }, { caller: 'ui' })
    await handle.accountsStore.create({
      platform: 'x',
      handle: '@shared_enabled',
      profileId: 'prof_shared',
      agent_usable: true,
    }, { caller: 'ui' })
    const sharedDenied = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'Shared-Profile-Name', url: 'https://x.com' },
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(sharedDenied.kind, 'deny')

    await handle.accountsStore.update(sharedDisabled.id, { status: 'archived' }, { caller: 'ui' })
    const archivedSupersededAllowed = await runPreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'Shared-Profile-Name', url: 'https://x.com' },
      signal: new AbortController().signal,
    }, nextAllow)
    assert.equal(archivedSupersededAllowed.kind, 'allow')

    // 7. UI caller continues working on disabled account (owner can still operate manually)
    const uiLaunch = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${lockedId}/launch`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(uiLaunch.status, 200)
    assert.equal(uiLaunch.body.ok, true)

    // UI starts a login session on disabled account -> Agent cancel_login must still fail with account-not-usable
    const uiLoginRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/login/start',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { accountId: lockedId, autoClose: true },
    })
    assert.equal(uiLoginRes.status, 200)
    const cancelDisabled = await acctTool.execute({ action: 'cancel_login', sessionId: uiLoginRes.body.session.id })
    assert.equal(cancelDisabled.ok, false)
    assert.equal(cancelDisabled.error, 'account-not-usable')
    await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/login/${encodeURIComponent(uiLoginRes.body.session.id)}/cancel`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })

    // 8. Disposer cleans up tools/pre-execute listener
    for (const dispose of lifecycleDisposers) {
      await dispose()
    }
    assert.equal(preExecuteListeners.length, 0)
  })

  it('fails closed in MCP permission guard when accountsStore or driver.listProfiles fails, and enforces manageTeamSync caller isolation', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    await accountsStore.create({
      platform: 'douyin',
      handle: '@locked_team',
      profileId: 'prof_team_locked',
      agent_usable: false,
    }, { caller: 'ui' })

    const brokenStoreGuard = createMcpBrowserPermissionGuard({
      accountsStore: { list: async () => { throw new Error('disk io error') } },
      driver: { listProfiles: async () => ({ profiles: [] }) },
    })
    const denyOnStoreErr = await brokenStoreGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_start_profile',
      arguments: { profile: 'anything' },
    })
    assert.equal(denyOnStoreErr?.kind, 'deny')
    assert.equal(denyOnStoreErr?.info?.code, 'account-not-usable')

    const brokenListGuard = createMcpBrowserPermissionGuard({
      accountsStore,
      driver: { listProfiles: async () => { throw new Error('sidecar down') } },
    })
    const denyOnListErr = await brokenListGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_start_profile',
      arguments: { profile: 'Some Name' },
    })
    assert.equal(denyOnListErr?.kind, 'deny')
    assert.equal(denyOnListErr?.info?.code, 'account-not-usable')

    // manageTeamSync blocks agent on disabled profile but permits UI caller
    const teamCalls = []
    const dispatcher = createSocialDispatcher({
      driver: { getRuntimeStatus: async () => ({}), listProfiles: async () => ({ profiles: [] }), listProxies: async () => ({ proxies: [] }) },
      accountsStore,
      teamClient: {
        getStatus: async () => ({ signedIn: true }),
        launchTeamProfile: async (p) => { teamCalls.push(['launch', p]); return { ok: true } },
        stopTeamProfile: async (p) => { teamCalls.push(['stop', p]); return { ok: true } },
        shareLocalProfile: async (p) => { teamCalls.push(['share', p]); return { ok: true } },
      },
    })

    for (const payload of [
      { action: 'launch_profile', profileId: 'prof_team_locked' },
      { action: 'stop_profile', profileId: 'prof_team_locked' },
      { action: 'share_local_profile', localProfileId: 'prof_team_locked' },
    ]) {
      await assert.rejects(
        () => dispatcher.manageTeamSync(payload, { caller: 'agent' }),
        (err) => err instanceof SocialError && err.code === 'account-not-usable',
      )
    }
    assert.equal(teamCalls.length, 0)

    const uiShare = await dispatcher.manageTeamSync(
      { action: 'share_local_profile', localProfileId: 'prof_team_locked' },
      { caller: 'ui' },
    )
    assert.equal(uiShare.ok, true)
    assert.equal(teamCalls.length, 1)

    // Mixed accountIds in analytics sync must fail with account-not-usable for agent callers
    assert.equal(MCP_PROFILE_TARGETING_TOOLS.has('fury_farm_plan'), true)
    const enabledTeam = await accountsStore.create({
      platform: 'douyin',
      handle: '@enabled_team',
      profileId: 'prof_team_enabled',
      agent_usable: true,
    }, { caller: 'ui' })
    const lockedTeam = (await accountsStore.list()).find((a) => a.profileId === 'prof_team_locked')
    const syncCalls = []
    const analyticsService = createAnalyticsService({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [] }), listProxies: async () => ({ proxies: [] }) },
      riskController: { canWrite: () => ({ allowed: true }), recordOutcome: async () => {} },
      analyticsStore: {
        listPosts: async () => [],
        listFollowers: async () => [],
        upsertPosts: async () => [],
        recordFollowerSnapshot: async () => {},
        updateCursor: async () => {},
        listCursors: async () => [],
      },
      collectors: {
        get: () => ({
          collect: async ({ account }) => {
            syncCalls.push(account.id)
            return { ok: true, works: [], snapshots: [] }
          },
        }),
      },
    })
    await assert.rejects(
      () => analyticsService.syncAccounts({
        accountIds: [enabledTeam.id, lockedTeam.id],
        caller: 'agent',
      }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )
    assert.equal(syncCalls.length, 0)
  })

  it('hardens offline MCP fail-closed, trashed profile names, wildcard runtime extensions, interactive login hijack, target-collector preflight, and publish error propagation', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const locked = await accountsStore.create({
      platform: 'tiktok',
      handle: '@locked_target',
      profileId: 'prof_locked_target',
      agent_usable: false,
    }, { caller: 'ui' })
    const open = await accountsStore.create({
      platform: 'x',
      handle: '@open_target',
      profileId: 'prof_open_target',
      agent_usable: true,
    }, { caller: 'ui' })

    // 1. Offline non-throwing listProfiles ({ profiles: [], trash: [], groups: [] }) and trashed profile names fail closed; missing-ref targeting denies when blocked accounts exist
    const offlineGuard = createMcpBrowserPermissionGuard({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [], trash: [], groups: [] }) },
    })
    const offlineByName = await offlineGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'Any-Profile-Name', url: 'https://www.tiktok.com' },
    })
    assert.equal(offlineByName?.kind, 'deny')
    assert.equal(offlineByName?.info?.code, 'account-not-usable')

    const missingRefTargeting = await offlineGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_start_profile',
      arguments: {},
    })
    assert.equal(missingRefTargeting?.kind, 'deny')
    assert.equal(missingRefTargeting?.info?.code, 'account-not-usable')

    const trashGuard = createMcpBrowserPermissionGuard({
      accountsStore,
      driver: {
        listProfiles: async () => ({
          profiles: [{ id: 'prof_open_target', name: 'Open-Name' }],
          trash: [{ id: 'prof_locked_target', name: 'Trashed-Locked-Name' }],
          groups: [],
        }),
      },
    })
    const deniedTrashedName = await trashGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_start_profile',
      arguments: { profile: 'Trashed-Locked-Name' },
    })
    assert.equal(deniedTrashedName?.kind, 'deny')
    assert.equal(deniedTrashedName?.info?.code, 'account-not-usable')

    const allowedOpenName = await trashGuard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'Open-Name', url: 'https://x.com' },
    })
    assert.equal(allowedOpenName, null)

    // 2. Runtime explicit vs wildcard install_extension / remove_extension / mirror_start caller isolation
    const driverCalls = []
    const dispatcher = createSocialDispatcher({
      driver: {
        getRuntimeStatus: async () => ({}),
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
        installExtension: async (p) => { driverCalls.push(['installExtension', p.profileId || p.profileIds || 'all']); return { ok: true } },
        removeExtension: async (p) => { driverCalls.push(['removeExtension', p.profileId || 'all']); return { ok: true } },
        startMirror: async (p) => { driverCalls.push(['startMirror', p.profileIds || []]); return { active: true } },
      },
      accountsStore,
    })
    await dispatcher.manageRuntime({ action: 'install_extension', profileId: 'prof_open_target', source: 'ext_open' }, { caller: 'agent' })
    await dispatcher.manageRuntime({ action: 'install_extension', source: 'ext_ui_all' }, { caller: 'ui' })
    await dispatcher.manageRuntime({ action: 'mirror_start', profileIds: ['prof_open_target', 'prof_locked_target'] }, { caller: 'ui' })
    assert.deepEqual(driverCalls, [
      ['installExtension', 'prof_open_target'],
      ['installExtension', 'all'],
      ['startMirror', ['prof_open_target', 'prof_locked_target']],
    ])

    // 3. start_login without accountId must not overwrite/hijack disabled account or orphan profile, and handleHint rejects upfront
    const purgedProfiles = []
    const upsertedProfiles = []
    let openedLoginWindows = 0
    let seq = 0
    const loginFlow = createLoginFlowManager({
      accountsStore,
      driver: {
        upsertProfile: async () => {
          seq += 1
          const pid = `prof_login_${seq}`
          upsertedProfiles.push(pid)
          return { profile: { id: pid } }
        },
        openUrl: async () => { openedLoginWindows += 1; return { ok: true } },
        openCdpPage: async () => ({
          evalMain: async () => ({
            url: 'https://www.tiktok.com/tiktokstudio',
            title: 'TikTok Studio',
            bodyText: 'Upload',
            extra: { tiktokUser: { uniqueId: 'locked_target', nickName: 'Locked Target', uid: 'tt_999' } },
          }),
          getCookies: async () => [{ name: 'sessionid', value: 'sid_locked' }],
          dispose: async () => {},
        }),
        stopProfile: async () => ({ ok: true }),
        readPage: async () => ({ url: 'https://www.tiktok.com/tiktokstudio', title: '', text: '' }),
        trashProfile: async () => ({ ok: true }),
        purgeTrash: async ({ profileId }) => { purgedProfiles.push(profileId); return { ok: true } },
      },
      pollIntervalMs: 100,
      settleDelayMs: 5,
      finalProbeTimeoutMs: 500,
    })

    try {
      await assert.rejects(
        () => loginFlow.startLogin({ platform: 'tiktok', handle: '@locked_target', timeoutSeconds: 5 }, { caller: 'agent' }),
        (err) => err instanceof SocialError && err.code === 'account-not-usable',
      )
      assert.equal(openedLoginWindows, 0)

      const started = await loginFlow.startLogin(
        { platform: 'tiktok', pollIntervalMs: 100, autoClose: true, timeoutSeconds: 5 },
        { caller: 'agent' },
      )
      let finalSession = started.session
      for (let i = 0; i < 40; i += 1) {
        const s = loginFlow.getSession(started.session.id)
        if (s && ['completed', 'error', 'timeout', 'cancelled'].includes(s.status)) {
          finalSession = s
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.equal(finalSession?.status, 'error')
      assert.equal(finalSession?.errorCode, 'account-not-usable')
    } finally {
      await loginFlow.dispose()
    }
    const persistedLocked = await accountsStore.getById(locked.id)
    assert.equal(persistedLocked.profileId, 'prof_locked_target')
    assert.equal(persistedLocked.agent_usable, false)
    assert.deepEqual(purgedProfiles, upsertedProfiles)

    // 4. TargetDataCollector rejects explicit disabled accountId before directAdapter or ensureRuntimeReady
    let directInvoked = 0
    let ensureReadyInvoked = 0
    const collector = createTargetDataCollector({
      driver: {
        ensureReady: async () => { ensureReadyInvoked += 1; return { ready: true } },
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
      },
      accountsStore,
      directRegistry: {
        get: () => ({
          collectProfile: async () => { directInvoked += 1; return { ok: true } },
          collectPost: async () => { directInvoked += 1; return { ok: true } },
        }),
      },
      collectors: { get: () => null },
    })
    const profBlocked = await collector.collectProfile({
      platform: 'tiktok',
      handle: '@someone',
      accountId: locked.id,
      caller: 'agent',
    })
    assert.equal(profBlocked.ok, false)
    assert.equal(profBlocked.reasonCode, 'account-not-usable')
    const postBlocked = await collector.collectPost({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/@someone/video/123456',
      accountId: locked.id,
      caller: 'agent',
    })
    assert.equal(postBlocked.ok, false)
    assert.equal(postBlocked.reasonCode, 'account-not-usable')
    assert.equal(directInvoked, 0)
    assert.equal(ensureReadyInvoked, 0)

    // 5. PublishOrchestrator resolveUncertain propagates unexpected accountsStore errors fail-closed
    const orchestrator = createPublishOrchestrator({
      accountsStore: {
        getById: async () => { throw new Error('accounts store corrupt') },
        list: async () => [open, locked],
      },
      driver: { listProfiles: async () => ({ profiles: [] }), listProxies: async () => ({ proxies: [] }) },
      mediaStore: {},
      recordsStore: {
        getById: async () => ({
          id: 'rec_uncertain',
          platform: 'tiktok',
          tasks: [{ id: 'task_1', accountId: locked.id, status: 'uncertain' }],
        }),
      },
      riskController: {},
    })
    await assert.rejects(
      () => orchestrator.resolveUncertain({
        recordId: 'rec_uncertain',
        taskId: 'task_1',
        resolution: 'confirmed_not_published',
        confirm: true,
        caller: 'agent',
      }),
      /accounts store corrupt/,
    )

    // 6. Queued async confirmPublish re-checks agent_usable right before acquiring write slot
    let queuedTaskStatus = 'awaiting_confirm'
    let queuedReasonCode = null
    let submitCalled = 0
    let getRecCount = 0
    let releaseQueuedCheck = () => {}
    const disableGate = new Promise((resolveGate) => { releaseQueuedCheck = resolveGate })
    const queuedOrchestrator = createPublishOrchestrator({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [{ id: 'prof_open_target' }] }), listProxies: async () => ({ proxies: [] }) },
      mediaStore: {},
      recordsStore: {
        getById: async () => {
          getRecCount += 1
          if (getRecCount >= 2) await disableGate
          return {
            id: 'rec_queued',
            platform: 'x',
            autoClose: true,
            headless: true,
            tasks: [{ id: 'task_q1', accountId: open.id, status: queuedTaskStatus }],
          }
        },
        updateTask: async (_rid, _tid, updater) => {
          const patch = typeof updater === 'function' ? updater({ id: 'task_q1', status: queuedTaskStatus }) : updater
          if (patch.status) queuedTaskStatus = patch.status
          if ('reasonCode' in patch) queuedReasonCode = patch.reasonCode
          return { record: { id: 'rec_queued', tasks: [{ id: 'task_q1', accountId: open.id, status: queuedTaskStatus, reasonCode: queuedReasonCode }] } }
        },
      },
      riskController: {
        acquireWriteSlot: async () => {
          submitCalled += 1
          throw new Error('must not acquire write slot for disabled account')
        },
      },
      adapters: new Map([[
        'x',
        {
          studioUrl: 'https://x.com/compose/post',
          submitDraft: async () => {
            submitCalled += 1
            return { ok: true, status: 'published' }
          },
        },
      ]]),
    })
    await queuedOrchestrator.confirmPublish({ recordId: 'rec_queued', taskId: 'task_q1', confirm: true, async: true, caller: 'agent' })
    await accountsStore.update(open.id, { agent_usable: false }, { caller: 'ui' })
    releaseQueuedCheck()
    await queuedOrchestrator.dispose({ waitMs: 1000 })
    assert.equal(submitCalled, 0)
    assert.equal(queuedTaskStatus, 'failed')
    assert.equal(queuedReasonCode, 'account-not-usable')
  })

  it('blocks unsafe URLs on fury_open_url and unconfirmed publish/delete/pay actions on fury_click/fury_type while allowing draft-safe controls', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    await accountsStore.create({ platform: 'tiktok', handle: '@open', profileId: 'p_open', agent_usable: true }, { caller: 'ui' })
    const guard = createMcpBrowserPermissionGuard({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [{ id: 'p_open', name: 'Open' }] }) },
    })

    for (const url of ['http://127.0.0.1:8080/admin', 'http://localhost:3000', 'file:///etc/passwd', 'javascript:alert(1)', 'http://169.254.169.254/latest/meta-data']) {
      const denied = await guard.evaluatePreExecute({
        name: 'mcp__omnimux-social-browser__fury_open_url',
        arguments: { profile: 'p_open', url },
      })
      assert.equal(denied?.kind, 'deny', `expected deny for ${url}`)
      assert.equal(denied?.info?.code, 'unsafe-url')
    }
    const okNav = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_open_url',
      arguments: { profile: 'p_open', url: 'https://www.tiktok.com/tiktokstudio/upload' },
    })
    assert.equal(okNav, null)

    const denyPub = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_click',
      arguments: { profile: 'p_open', text: '立即发布' },
    })
    assert.equal(denyPub?.kind, 'deny')
    assert.equal(denyPub?.info?.code, 'publish-confirmation-required')

    const denyEnter = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_type',
      arguments: { profile: 'p_open', text: 'caption', pressEnter: true },
    })
    assert.equal(denyEnter?.kind, 'deny')
    assert.equal(denyEnter?.info?.code, 'publish-confirmation-required')

    const allowDraft = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_click',
      arguments: { profile: 'p_open', text: '保存草稿' },
    })
    assert.equal(allowDraft, null)

    const allowSearch = await guard.evaluatePreExecute({
      name: 'mcp__omnimux-social-browser__fury_type',
      arguments: { profile: 'p_open', text: 'cats', key: 'Enter', purpose: 'search' },
    })
    assert.equal(allowSearch, null)
  })
})
