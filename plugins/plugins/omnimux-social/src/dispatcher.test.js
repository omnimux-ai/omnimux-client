import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from './accounts/store.js'
import { createDirectTransportRegistry } from './analytics/direct-http.js'
import { createSocialDispatcher } from './dispatcher.js'
import { createConfigStore } from './engine/config-store.js'
import { createResidentSessionPool } from './engine/resident-session-pool.js'
import { createTeamClient } from './engine/team-client.js'
import { SocialError } from './errors.js'
import { createHttpHandler } from './http-routes.js'
import { verifySocketTrust } from './paths.js'
import { containsLeakedSecret, redactProxy } from './redact.js'

const dirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-disp-'))
  dirs.push(d)
  return d
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('SocialDispatcher contract, HTTP parity, security & redaction guards', () => {
  it('enforces confirm: true on destructive operations (including rotate_ork and UI configure_paths) and blocks agent configure_paths', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const driver = {
      getRuntimeStatus: async () => ({ driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: {}, core: {}, widevine: {}, mcp: {}, installer: {}, paths: {}, stats: {} }),
      listProfiles: async () => ({ profiles: [{ id: 'p1', name: 'P1', proxy_id: 'px1', timezone: 'America/New_York', languages: ['en-US'] }], trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px1', name: 'NY', host: '1.1.1.1', port: 8080, last_country: 'US', last_ip: '198.51.100.5' }] }),
      deleteProxy: async () => ({ ok: true }),
      clearCache: async () => ({ ok: true }),
      configurePaths: async (p) => p,
    }
    const teamClient = {
      getStatus: async () => ({ signedIn: false }),
      rotateOrgKey: async () => ({ ok: true, keyGeneration: 2 }),
      disconnect: async () => ({ ok: true }),
    }
    const dispatcher = createSocialDispatcher({ driver, accountsStore, teamClient, configStore })

    const accRes = await dispatcher.manageAccount({
      action: 'create',
      platform: 'tiktok',
      handle: '@alpha',
      profileId: 'p1',
      proxyId: 'px1',
    }, { caller: 'ui' })
    assert.equal(accRes.account.consistency.level, 'pass')

    assert.equal((await dispatcher.manageAccount({ action: 'delete', accountId: accRes.account.id }, { caller: 'agent' })).error, 'confirmation-required')
    assert.equal((await dispatcher.manageRuntime({ action: 'clear_cache' }, { caller: 'agent' })).error, 'confirmation-required')
    assert.equal((await dispatcher.manageRuntime({ action: 'delete_proxy', proxyId: 'px1' }, { caller: 'agent' })).error, 'confirmation-required')
    assert.equal((await dispatcher.manageRuntime({ action: 'configure_paths', agentPath: null }, { caller: 'ui' })).error, 'confirmation-required')
    assert.equal((await dispatcher.manageTeamSync({ action: 'disconnect' })).error, 'confirmation-required')
    assert.equal((await dispatcher.manageTeamSync({ action: 'rotate_key' })).error, 'confirmation-required')

    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'configure_paths', agentPath: '/tmp/foo', confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )

    // HTTP PATCH with empty action still defaults to 'update' without overwriting
    const http = createHttpHandler(dispatcher)
    const patchEmptyAction = await http.dispatch({
      method: 'PATCH',
      url: `/omnimux/social/accounts/${accRes.account.id}`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { action: '', group: 'vip' },
    })
    assert.equal(patchEmptyAction.status, 200)
    assert.equal(patchEmptyAction.body.account.group, 'vip')

    const confirmedDelete = await dispatcher.manageAccount({ action: 'delete', accountId: accRes.account.id, confirm: true }, { caller: 'agent' })
    assert.equal(confirmedDelete.ok, true)
  })

  it('redacts socks5h URLs, rotate_url, lock_token, ork, and rejects insecure socket dirs and unremembered orgKey', async () => {
    const clean = redactProxy({
      id: 'px',
      kind: 'socks5h',
      host: '10.0.0.1',
      port: 1080,
      url: 'socks5h://u1:pw1@10.0.0.1:1080',
      rotate_url: 'https://rot.example.invalid?secret=abc',
      password: 'pw1',
      lock_token: 'lt_secret',
      ork: 'raw_ork_secret',
    })
    assert.equal('password' in clean, false)
    assert.equal('rotate_url' in clean, false)
    assert.equal('lock_token' in clean, false)
    assert.equal('ork' in clean, false)
    assert.equal(clean.url, 'socks5h://u1:***@10.0.0.1:1080')
    assert.equal(clean.hasPassword, true)
    assert.equal(clean.hasRotateUrl, true)
    assert.equal(containsLeakedSecret(clean), false)
    assert.equal(containsLeakedSecret('Bearer super_secret_token_value'), true)
    assert.equal(containsLeakedSecret({ lock_token: 'lt_unredacted_value_123' }), true)

    // verifySocketTrust must reject group/world writable socket directory
    const dir = await makeDir()
    const badSockDir = join(dir, 'shared-dir')
    await mkdir(badSockDir, { recursive: true, mode: 0o777 })
    await chmod(badSockDir, 0o777)
    if (process.platform !== 'win32') {
      await assert.rejects(
        () => verifySocketTrust(join(badSockDir, 'omx-soc-1.sock')),
        (err) => err instanceof SocialError && err.code === 'insecure-socket',
      )
    }

    // rememberOrgKey: false must not hydrate cached orgKeyB64 from team-session.json
    const sessionFile = join(dir, 'team-session.json')
    await writeFile(sessionFile, JSON.stringify({
      serverUrl: 'https://team.example.invalid',
      token: 'tok_x',
      orgKeyB64: Buffer.alloc(32, 7).toString('base64'),
    }))
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    await configStore.update({ rememberOrgKey: false })
    const tc = createTeamClient({
      paths: { teamSessionFile: sessionFile, teamLocksFile: join(dir, 'team-locks.json') },
      configStore,
      ipcClient: { call: async () => ({}) },
    })
    const st = await tc.getStatus()
    assert.equal(st.signedIn, true)
    assert.equal(st.hasOrgKey, false)
  })

  it('filters list_profiles by string query in JS and rejects agent manual_override while enforcing seam parity', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const driver = {
      getRuntimeStatus: async () => ({ driver: 'pibrowse', sidecar: { running: true }, platform: { prebuiltSupported: true }, agent: {}, core: {}, widevine: {}, mcp: {}, installer: {}, paths: {}, stats: {} }),
      listProfiles: async () => ({
        profiles: [
          { id: 'p_us', name: 'US Studio', proxy_id: 'px1' },
          { id: 'p_uk', name: 'UK Creator', proxy_id: 'px2' },
        ],
        trash: [],
        groups: [],
      }),
      listProxies: async () => ({ proxies: [{ id: 'px1', host: '1.1.1.1', port: 8080, last_ip: '198.51.100.77' }] }),
    }
    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
      riskController: {
        getOverview: async () => ({ accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }),
        manualOverride: async (_args, { caller }) => {
          if (caller !== 'ui') throw new SocialError('permission-denied', 'UI only')
          return { stage: 'active' }
        },
      },
    })

    const filtered = await dispatcher.manageRuntime({ action: 'list_profiles', query: 'uk' }, { caller: 'agent' })
    assert.equal(filtered.profiles.length, 1)
    assert.equal(filtered.profiles[0].id, 'p_uk')

    const acc = await accountsStore.create({ platform: 'tiktok', handle: '@seam_user', profileId: 'p_us', proxyId: 'px1' })
    await assert.rejects(
      () => dispatcher.manageRisk({ action: 'manual_override', accountId: acc.id, reason: 'try agent', confirm: true }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )
    const okUi = await dispatcher.manageRisk({ action: 'manual_override', accountId: acc.id, reason: 'owner', confirm: true }, { caller: 'ui' })
    assert.equal(okUi.ok, true)

    const clearNoConfirm = await dispatcher.manageRisk({ action: 'clear_lock', exitKey: 'ip:198.51.100.77' }, { caller: 'agent' })
    assert.equal(clearNoConfirm.error, 'confirmation-required')
  })

  it('supports loginFlow actions, publish_now confirmation guard, HTTP route parity, and 10-platform aliases', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const loginCalls = []
    const publishCalls = []

    const loginFlow = {
      startLogin: async (params) => {
        loginCalls.push(params)
        return { ok: true, session: { id: 'login_1', platform: params.platform, status: 'waiting', profileId: 'p1' } }
      },
      getSession: (id) => ({ id, platform: 'xhs', status: 'completed', account: { id: 'acc1', platform: 'xhs', handle: '@red' } }),
      listSessions: () => [{ id: 'login_1', platform: 'xhs', status: 'waiting' }],
      cancelSession: async (id) => ({ ok: true, session: { id, status: 'cancelled' } }),
    }
    const publishOrchestrator = {
      listRecords: async () => [],
      getSummaryFromRecords: () => ({ recordsTotal: 0, awaitingConfirm: 0, uncertain: 0, needsHumanAuth: 0, published: 0 }),
      publishNow: async (params) => {
        publishCalls.push(params)
        return { id: 'pub_now_1', platform: params.platform, status: 'published', visibility: params.visibility || 'public', headless: params.headless !== false, tasks: [] }
      },
    }
    const driver = {
      getRuntimeStatus: async () => ({}),
      listProfiles: async () => ({ profiles: [{ id: 'p1', name: 'P1', proxy_id: 'px1' }], trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px1', host: '1.1.1.1', port: 8080, last_ip: '198.51.100.1' }] }),
    }

    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      loginFlow,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
      publishOrchestrator,
    })

    // Platform alias normalization works transparently across store
    const xhsAcc = await accountsStore.create({ platform: 'xiaohongshu', handle: '@red', profileId: 'p1', proxyId: 'px1' })
    const wcAcc = await accountsStore.create({ platform: 'shipinhao', handle: '@wx_vid', profileId: 'p1', proxyId: 'px1' })
    assert.equal(xhsAcc.platform, 'xhs')
    assert.equal(wcAcc.platform, 'wechat-channels')

    // Dispatcher loginFlow & publish_now + HTTP routes parity
    const http = createHttpHandler(dispatcher)
    const loginHttp = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/login/start',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', forceReauth: true },
    })
    assert.equal(loginHttp.status, 200)
    assert.equal(loginHttp.body.session.id, 'login_1')
    assert.equal(loginCalls[0].forceReauth, true)

    const loginStatusHttp = await http.dispatch({
      method: 'GET',
      url: '/omnimux/social/accounts/login/login_1',
    })
    assert.equal(loginStatusHttp.status, 200)
    assert.equal(loginStatusHttp.body.session.status, 'completed')

    const pubNoConfirm = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/now',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', title: 'Missing confirm' },
    })
    assert.equal(pubNoConfirm.status, 400)
    assert.equal(pubNoConfirm.body.error, 'confirmation-required')

    const pubConfirmed = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/now',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', title: 'Go Headless', visibility: 'private', headless: true, confirm: true },
    })
    assert.equal(pubConfirmed.status, 200)
    assert.equal(pubConfirmed.body.record.status, 'published')
    assert.equal(publishCalls[0].visibility, 'private')
    assert.equal(publishCalls[0].headless, true)
  })

  it('exposes /runtime/sessions, /runtime/sessions/release, /data/transport-matrix, and detaches pool on interactive launch', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const stops = []
    const focusCalls = []
    const running = new Set()
    const driver = {
      getRuntimeStatus: async () => ({ driver: 'pibrowse', sidecar: { running: true }, config: { residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 } }),
      listProfiles: async () => ({ profiles: [{ id: 'p_res', name: 'Resident', proxy_id: 'px1' }], trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px1', host: '1.1.1.1', port: 8080, last_ip: '198.51.100.1' }] }),
      configurePaths: async (patch) => configStore.update(patch),
      launchProfile: async ({ id }) => {
        const reused = running.has(id)
        running.add(id)
        return { ok: true, id, reused }
      },
      focusProfile: async ({ id }) => { focusCalls.push(id); return { ok: true } },
      openCdpPage: async () => ({
        targetId: 't_1',
        call: async () => ({}),
        callBrowser: async (m) => (m === 'Target.getTargets' ? { targetInfos: [{ targetId: 't_1', type: 'page', url: 'about:blank' }] } : {}),
        evalMain: async () => 'about:blank',
        getWindowInfo: async () => ({ windowId: 1, windowState: 'normal', bounds: {} }),
        startBackgroundWindowGuard: async () => ({ stop: async () => {}, getEnforceCount: () => 0 }),
        dispose: async () => {},
      }),
      stopProfile: async ({ id }) => { running.delete(id); stops.push(id); return { ok: true } },
    }
    const sessionPool = createResidentSessionPool({ driver, configStore, sweepIntervalMs: 0 })
    const directRegistry = createDirectTransportRegistry()
    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
      sessionPool,
      directRegistry,
    })

    // Stopping the manually-launched window and re-acquiring via pool allows clean release
    await dispatcher.manageRuntime({ action: 'stop_profile', profileId: 'p_res' }, { caller: 'ui' })
    stops.length = 0
    await sessionPool.withSession({ profileId: 'p_res' }, async () => {})
    const http = createHttpHandler(dispatcher)

    const matrixRes = await http.dispatch({ method: 'GET', url: '/omnimux/social/data/transport-matrix' })
    assert.equal(matrixRes.status, 200)
    assert.equal(matrixRes.body.ok, true)
    assert.ok(matrixRes.body.rows.some((r) => r.platform === 'youtube' && r.effectiveMode === 'hybrid'))

    const sessRes = await http.dispatch({ method: 'GET', url: '/omnimux/social/runtime/sessions' })
    assert.equal(sessRes.status, 200)
    assert.equal(sessRes.body.count, 1)
    assert.equal(sessRes.body.sessions[0].profileId, 'p_res')

    // Interactive user launch must detach resident ownership instead of re-minimizing
    await dispatcher.manageRuntime({ action: 'launch_profile', profileId: 'p_res' }, { caller: 'ui' })
    assert.deepEqual(focusCalls, ['p_res'])
    assert.equal(dispatcher.getResidentSessions().count, 0)

    // Stopping the manually-launched window and re-acquiring via pool allows clean release
    await dispatcher.manageRuntime({ action: 'stop_profile', profileId: 'p_res' }, { caller: 'ui' })
    stops.length = 0
    await sessionPool.withSession({ profileId: 'p_res' }, async () => {})
    const relRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/runtime/sessions/release',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(relRes.status, 200)
    assert.equal(relRes.body.releasedCount, 1)
    assert.equal(relRes.body.residentSessions.count, 0)
    assert.deepEqual(stops, ['p_res'])
    await sessionPool.dispose()
  })

  it('requires confirm: true on resume_paused and retry_task across dispatcher and HTTP', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    let resumed = 0
    let retried = 0
    const publishOrchestrator = {
      listRecords: async () => [],
      getSummaryFromRecords: () => ({}),
      resumePaused: async () => { resumed += 1; return { ok: true, resumed: 1 } },
      retryTask: async () => { retried += 1; return { id: 'rec_1', status: 'queued' } },
    }
    const dispatcher = createSocialDispatcher({
      driver: { getRuntimeStatus: async () => ({}) },
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      publishOrchestrator,
    })
    const http = createHttpHandler(dispatcher)

    const resumeDenied = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/resume-paused',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(resumeDenied.status, 400)
    assert.equal(resumeDenied.body.error, 'confirmation-required')
    assert.equal(resumed, 0)

    const retryDenied = await dispatcher.managePublish({ action: 'retry_task', recordId: 'rec_1' }, { caller: 'agent' })
    assert.equal(retryDenied.ok, false)
    assert.equal(retryDenied.error, 'confirmation-required')
    assert.equal(retried, 0)

    const resumeOk = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/resume-paused',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { confirm: true },
    })
    assert.equal(resumeOk.status, 200)
    assert.equal(resumed, 1)

    const retryOk = await dispatcher.managePublish({ action: 'retry_task', recordId: 'rec_1', confirm: true }, { caller: 'agent' })
    assert.equal(retryOk.ok, true)
    assert.equal(retried, 1)
  })

  it('lists exact supported actions on unknown publish, risk, analytics, and data collection actions', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const dispatcher = createSocialDispatcher({
      driver: { getRuntimeStatus: async () => ({}) },
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      publishOrchestrator: {},
      riskController: {},
      analyticsService: {},
      targetCollector: {},
    })

    const cases = [
      {
        run: () => dispatcher.managePublish({ action: '__bogus__' }),
        expected: 'list, get, stage_media, create_draft, preflight, inject, confirm_publish, publish_now, schedule_publish, reschedule, emergency_pause, resume_paused, open_post_manager, retry_task, resolve_uncertain, cancel_task, clear_stats, clear_records, delete',
        forbidden: ['delete_task', 'list_tasks', 'get_task', 'get_metrics'],
      },
      {
        run: () => dispatcher.manageRisk({ action: '__bogus__' }),
        expected: 'overview, set_stage, run_probe, apply_preset, clear_lock, manual_override, set_exit_ip_lock, align_locale',
        forbidden: ['upsert_rule', 'delete_rule', 'list_events'],
      },
      {
        run: () => dispatcher.manageAnalytics({ action: '__bogus__' }),
        expected: 'dashboard, sync, cancel_sync, works, work_history, compare_works, snapshots',
        forbidden: ['overview', 'accounts'],
      },
      {
        run: () => dispatcher.manageDataCollection({ action: '__bogus__' }),
        expected: 'capabilities, collect_profile, collect_post, transport_matrix',
        forbidden: [],
      },
    ]

    for (const c of cases) {
      await assert.rejects(c.run, (err) => {
        assert.ok(err instanceof SocialError)
        assert.equal(err.code, 'invalid-input')
        assert.ok(err.message.includes(`Expected one of: ${c.expected}`), err.message)
        for (const bad of c.forbidden) {
          assert.equal(err.message.includes(bad), false, `unexpected fabricated action "${bad}" in: ${err.message}`)
        }
        return true
      })
    }
  })
})
