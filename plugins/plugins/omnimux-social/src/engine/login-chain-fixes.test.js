import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { createLoginFlowManager } from '../accounts/login-flow.js'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { SocialError } from '../errors.js'
import { createCdpPageSession } from './cdp-session.js'
import { createConfigStore } from './config-store.js'
import { createPiBrowseDriver, normalizeProfilePayload } from './pibrowse-driver.js'

const tempDirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-loginfix-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeDriverFixtures(dir, {
  knownProjects = new Set(), onProfileLaunch, onPageNavigate, onCdpCall,
  cdpSessionFactory: customCdpFactory, WebSocketImpl, reuseResponse = 'this profile is already open',
} = {}) {
  const profiles = []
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
  }
  const configStore = createConfigStore({ configFile: paths.configFile })
  const ipcClient = {
    async call(method, params = {}, callOpts = {}) {
      ipcCalls.push({ method, params, callOpts })
      if (method === 'status') return { running: true, core: '/mock/core' }
      if (method === 'personas.list') return [{ id: 'macos-m1-1440x900', os: 'macOS' }]
      if (method === 'projects.list') return [...knownProjects].map((id) => ({ id, name: id }))
      if (method === 'proxies.list') return []
      if (method === 'blocklists.list') return []
      if (method === 'extensions.list_all') return []
      if (method === 'mirror.status') return { active: false }
      if (method === 'profiles.list') return profiles
      if (method === 'profiles.trash') return []
      if (method === 'profiles.upsert') {
        if (params.project_id != null && !knownProjects.has(params.project_id)) {
          throw new SocialError('ipc-error', 'error returned from database: (code: 787) FOREIGN KEY constraint failed', {
            method,
            upstreamCode: 'ipc-error',
          })
        }
        const id = params.id || `prof_${profiles.length + 1}`
        const saved = { ...params, id, running: false, status: 'stopped' }
        const idx = profiles.findIndex((p) => p.id === id)
        if (idx >= 0) profiles[idx] = saved
        else profiles.push(saved)
        return saved
      }
      if (method === 'profile.launch') {
        onProfileLaunch?.({ method, params, callOpts })
        const p = profiles.find((x) => x.id === params.id)
        if (p) {
          if (p.running) {
            throw new SocialError('ipc-error', reuseResponse, {
              method,
              upstreamCode: 'ipc-error',
            })
          }
          p.running = true
          p.status = 'running'
        }
        return { pid: 4001, ws_endpoint: 'ws://127.0.0.1:45551/devtools/browser/test' }
      }
      if (method === 'profile.stop') {
        const p = profiles.find((x) => x.id === params.id)
        if (p) {
          p.running = false
          p.status = 'stopped'
        }
        return { ok: true }
      }
      if (method === 'page.navigate') {
        onPageNavigate?.({ method, params, callOpts })
        return { url: params.url, title: 'Loaded' }
      }
      if (method === 'page.read') {
        return { url: params.url || 'https://www.tiktok.com/login', title: 'TikTok', text: 'Log in', elements: [] }
      }
      return {}
    },
  }

  const cdpSessionFactory = WebSocketImpl
    ? undefined
    : (customCdpFactory || (async ({ profileId, background, urlHint }) => {
        let curUrl = 'http://fury.invalid/probe/'
        return {
          targetId: 'target_init_1',
          call: async (method, params) => {
            onCdpCall?.({ profileId, background, urlHint, method, params })
            if (method === 'Target.createTarget') {
              if (params?.url) curUrl = params.url
              return { targetId: 'target_nav_2' }
            }
            if (method === 'Page.navigate' && params?.url) curUrl = params.url
            return { frameId: 'frame_1' }
          },
          evalMain: async () => ({ url: curUrl, title: 'TikTok', bodyText: 'Log in' }),
          getCookies: async () => [],
          clearCookies: async () => {},
          dispose: async () => {},
        }
      }))

  const driver = createPiBrowseDriver({
    paths,
    configStore,
    ipcClient,
    installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
    sidecar: {
      getStatus: () => ({ state: 'running', running: true, userStopped: false }),
      start: async () => ({ state: 'running', running: true, userStopped: false }),
      stop: async () => ({ state: 'stopped', running: false, userStopped: true }),
      restart: async () => ({ state: 'running', running: true, userStopped: false }),
      dispose: async () => {},
    },
    mcpBridge: { sync: async () => ({}), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
    platform: 'darwin',
    arch: 'arm64',
    home: dir,
    ...(cdpSessionFactory ? { cdpSessionFactory } : {}),
    ...(WebSocketImpl ? { WebSocketImpl } : {}),
    cdpConnectDelayMs: 5,
  })

  return { driver, configStore, ipcCalls, profiles }
}

describe('Login chain regression fixes: FK 787 decoupling, explicit timezone/languages & non-blocking login nav', () => {
  it('only project identifiers change project membership for valid profile changes (#627 project property)', () => {
    const profiles = fc.record({
      group: fc.constantFrom('default', 'us-ops', '创作者', 'campaign-a'),
      projectKey: fc.constantFrom(null, 'project_id', 'projectId', 'group_id', 'groupId'),
      updating: fc.boolean(),
    })
    fc.assert(fc.property(profiles, ({ group, projectKey, updating }) => {
      const existing = updating ? { id: 'prof_existing', project_id: 'current' } : null
      const project = projectKey ? Object.fromEntries([[projectKey, 'project_1']]) : {}
      const body = { name: 'Generated profile', group, persona_id: 'macos-m1-1440x900', ...project }
      assert.equal(normalizeProfilePayload(body, existing).project_id,
        projectKey ? 'project_1' : (existing?.project_id ?? null))
    }), { seed: 627, examples: [[{ group: 'default', projectKey: null, updating: false }]] })
  })

  it('defaults locale only for new no-proxy profiles and preserves explicit or existing values (#627 locale property)', () => {
    const locales = fc.record({
      updating: fc.boolean(),
      hasProxy: fc.boolean(),
      explicit: fc.option(fc.constantFrom({ timezone: 'Asia/Taipei', languages: ['zh-TW', 'en-US'] },
        { timezone: null, languages: null }), { nil: undefined }),
    })
    fc.assert(fc.property(locales, ({ updating, hasProxy, explicit }) => {
      const existing = updating ? { id: 'prof_existing', timezone: 'Europe/Berlin', languages: ['de-DE'] } : null
      const body = {
        name: 'Generated profile', persona_id: 'macos-m1-1440x900',
        proxyId: hasProxy ? 'configured_proxy' : null, ...explicit,
      }
      const result = normalizeProfilePayload(body, existing)
      if (explicit || existing || hasProxy) {
        assert.equal(result.timezone, (explicit ?? existing)?.timezone ?? null)
        assert.deepEqual(result.languages, (explicit ?? existing)?.languages ?? null)
      } else {
        assert.ok(result.timezone?.length, 'new profile needs a default timezone')
        assert.ok(result.languages?.length, 'new profile needs default languages')
      }
    }), { seed: 628, examples: [[{ updating: false, hasProxy: false, explicit: undefined }]] })
  })

  it('allows slow profile launch and submits interactive navigation without waiting for page load (#627 navigation property)', async () => {
    const navigation = fc.record({ section: fc.constantFrom('login', 'creator', 'settings'), background: fc.boolean() })
    await fc.assert(fc.asyncProperty(navigation, async ({ section, background }) => {
      const launchOpts = []
      const loadedPages = []
      const cdpCalls = []
      const { driver } = makeDriverFixtures(await makeDir(), {
        onProfileLaunch: ({ callOpts }) => launchOpts.push(callOpts),
        onPageNavigate: ({ params }) => loadedPages.push(params.url),
        onCdpCall: ({ method, params }) => cdpCalls.push([method, params]),
      })
      try {
        const { id: profileId } = await driver.upsertProfile({ name: 'Generated profile' })
        const url = `https://www.tiktok.com/${section}`
        const opened = await driver.openUrl({ profileId, url, background, waitUntilLoad: false })
        assert.equal(opened.ok, true)
        assert.ok(launchOpts[0]?.timeoutMs >= 45_000, 'launch must accommodate the 15-second exit-IP probe')
        assert.deepEqual(loadedPages, [])
        assert.equal(cdpCalls.find(([method]) => method === 'Target.createTarget')?.[1].url, url)
        const blocking = await driver.openUrl({ profileId, url, background, waitUntilLoad: true })
        assert.equal(blocking.ok, true)
        assert.deepEqual(loadedPages, [url])
      } finally {
        await driver.dispose()
      }
    }), { seed: 629, numRuns: 8, examples: [[{ section: 'login', background: false }]] })
  })

  it('decouples social group from project_id and defaults timezone/languages only for new no-proxy profiles', () => {
    const noProxy = normalizeProfilePayload({
      name: 'tt-no-proxy',
      group: 'default',
      persona_id: 'macos-m1-1440x900',
    })
    assert.equal(noProxy.project_id, null, 'social group tag must NEVER be mapped to PiBrowse SQLite project_id')
    assert.equal(typeof noProxy.timezone, 'string')
    assert.ok(noProxy.timezone.length > 0, 'new no-proxy profile must include explicit default timezone')
    assert.ok(Array.isArray(noProxy.languages) && noProxy.languages.length > 0, 'new no-proxy profile must include default languages')

    const explicitProj = normalizeProfilePayload({
      name: 'tt-proj',
      projectId: 'proj_team_1',
      group: 'default',
      persona_id: 'macos-m1-1440x900',
    })
    assert.equal(explicitProj.project_id, 'proj_team_1')

    const withProxy = normalizeProfilePayload({
      name: 'tt-proxy',
      proxyId: 'px_us_1',
      group: 'us-ops',
      persona_id: 'win11-rtx3060-1920x1080',
    })
    assert.equal(withProxy.project_id, null)
    assert.equal(withProxy.timezone, null, 'proxy-bound profile must keep timezone null to follow proxy exit')
    assert.equal(withProxy.languages, null, 'proxy-bound profile must keep languages null to follow proxy exit')

    const updated = normalizeProfilePayload(
      { name: 'renamed' },
      { id: 'prof_existing', name: 'old', project_id: null, persona_id: 'macos-m1-1440x900', timezone: null, languages: null },
    )
    assert.equal(updated.timezone, null, 'existing profile updates must preserve explicit null timezone')
    assert.equal(updated.languages, null, 'existing profile updates must preserve explicit null languages')
  })

  it('prevents SQLite 787 FK failure across both start_login and bind_profile while keeping explicit proxy tags safe', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const { driver, configStore, ipcCalls, profiles } = makeDriverFixtures(dir)
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 5,
    })
    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      loginFlow,
      configStore,
    })

    try {
      const loginRes = await loginFlow.startLogin({ platform: 'tiktok', group: 'default', autoClose: true }, { caller: 'ui' })
      assert.equal(loginRes.ok, true)
      assert.ok(loginRes.session.profileId)
      const createdProf = profiles.find((p) => p.id === loginRes.session.profileId)
      assert.equal(createdProf.project_id, null)
      assert.deepEqual(createdProf.tags, [])
      await loginFlow.cancelSession(loginRes.session.id)

      const accRes = await dispatcher.manageAccount({
        action: 'create',
        platform: 'x',
        handle: '@fk_sibling',
        group: 'us-brand',
      }, { caller: 'ui' })
      const bindRes = await dispatcher.manageAccount({
        action: 'bind_profile',
        accountId: accRes.account.id,
      }, { caller: 'ui' })
      assert.equal(bindRes.ok, true)
      assert.ok(bindRes.account.profileId)
      const siblingProf = profiles.find((p) => p.id === bindRes.account.profileId)
      assert.equal(siblingProf.project_id, null)
      assert.deepEqual(siblingProf.tags, ['us-brand'])

      const upsertCalls = ipcCalls.filter((c) => c.method === 'profiles.upsert')
      assert.equal(upsertCalls.every((c) => c.params.project_id === null), true)
    } finally {
      await loginFlow.dispose()
      await driver.dispose()
    }
  })

  it('uses >=45s IPC timeout on launchProfile and non-blocking CDP Target.createTarget when waitUntilLoad is false', async () => {
    const dir = await makeDir()
    const launchOpts = []
    const blockingNavigateCalls = []
    const cdpCalls = []
    const { driver } = makeDriverFixtures(dir, {
      onProfileLaunch: ({ callOpts }) => launchOpts.push(callOpts),
      onPageNavigate: (ev) => blockingNavigateCalls.push(ev),
      onCdpCall: (ev) => cdpCalls.push(ev),
    })

    try {
      const prof = await driver.upsertProfile({ name: 'nav-test-prof' })
      const nonBlocking = await driver.openUrl({
        profileId: prof.id,
        url: 'https://www.tiktok.com/login',
        background: false,
        cdp: true,
        reuseIfRunning: true,
        waitUntilLoad: false,
      })
      assert.equal(nonBlocking.ok, true)
      assert.ok(launchOpts[0]?.timeoutMs >= 45_000, `expected launch timeoutMs >= 45000, got ${launchOpts[0]?.timeoutMs}`)
      assert.equal(blockingNavigateCalls.length, 0, 'waitUntilLoad=false must NOT block on synchronous IPC page.navigate')
      assert.ok(cdpCalls.some((c) => c.method === 'Target.createTarget' && c.params.url === 'https://www.tiktok.com/login'))
      assert.ok(cdpCalls.some((c) => c.method === 'Target.closeTarget' && c.params.targetId === 'target_init_1'))

      const blocking = await driver.openUrl({
        profileId: prof.id,
        url: 'https://www.tiktok.com/tiktokstudio/upload',
        background: true,
        cdp: true,
        reuseIfRunning: true,
      })
      assert.equal(blocking.ok, true)
      assert.equal(blockingNavigateCalls.length, 1, 'default waitUntilLoad=true must preserve synchronous page.navigate behavior')
    } finally {
      await driver.dispose()
    }
  })

  // For recognized stale-session outcomes during a login probe, the flow must
  // retire the old session immediately and finish on the new page.
  it('reconnects CDP session when cross-origin navigation invalidates session (-32001) and completes auto-import', async () => {
    const staleOutcomes = fc.constantFrom(
      'Session with given id not found. (-32001)', 'CDP WebSocket is already closed', 'Detached from target',
    )
    await fc.assert(fc.asyncProperty(staleOutcomes, assertStaleSessionRecovery), {
      seed: 627, numRuns: 5, examples: [['Session with given id not found. (-32001)']],
    })
  })

  async function assertStaleSessionRecovery(staleOutcome) {
    const dir = await makeDir()
    let attachCount = 0
    let staleSessionId = null
    let staleDisposed = 0
    let failedProbes = 0
    let reattachedEvalCount = 0
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const { driver } = makeDriverFixtures(dir, {
      cdpSessionFactory: async () => {
        const sessionIdNum = ++attachCount
        return {
          targetId: sessionIdNum === 1 ? 'target_init_1' : 'target_login_2',
          call: async (method) => {
            if (method === 'Target.createTarget') return { targetId: 'target_login_2' }
            return { frameId: `frame_${sessionIdNum}` }
          },
          evalMain: async () => {
            if (staleSessionId === null || staleSessionId === sessionIdNum) {
              staleSessionId = sessionIdNum
              failedProbes += 1
              throw new SocialError('runtime-unavailable', staleOutcome)
            }
            reattachedEvalCount += 1
            return {
              url: 'https://www.tiktok.com/tiktokstudio',
              title: 'TikTok Studio',
              bodyText: 'Dashboard',
              extra: {
                tiktokUser: {
                  uniqueId: 'reconnected_creator',
                  nickName: 'Reconnected Creator',
                  uid: '998877',
                },
              },
            }
          },
          getCookies: async () => (staleSessionId === sessionIdNum ? [] : [{ name: 'sessionid', value: 'tok_live' }]),
          clearCookies: async () => {},
          dispose: async () => {
            if (staleSessionId === sessionIdNum) staleDisposed += 1
          },
        }
      },
    })
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 5,
    })

    try {
      const started = await loginFlow.startLogin(
        { platform: 'tiktok', group: 'default', autoClose: true, pollIntervalMs: 100, timeoutMs: 3000 },
        { caller: 'ui' },
      )
      let session = started.session
      const terminal = new Set(['completed', 'timeout', 'error', 'cancelled'])
      const deadline = Date.now() + 4000
      while (!terminal.has(session.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40))
        session = loginFlow.getSession(session.id)
      }
      assert.equal(session.status, 'completed', `expected completed after CDP reconnect, got ${session.status}: ${session.reason}`)
      assert.equal(session.account?.handle, '@reconnected_creator')
      assert.equal(session.detected?.staleCdp, undefined, 'internal staleCdp flag must never leak into public session.detected')
      assert.equal(staleDisposed, 1, 'stale CDP session must be disposed before re-attaching')
      assert.equal(failedProbes, 1, 'a recognized stale session must be retired after the first probe')
      assert.ok(attachCount >= 3, `expected openCdpPage re-attach after stale session, attachCount=${attachCount}`)
      assert.ok(reattachedEvalCount >= 1)
    } finally {
      await loginFlow.dispose()
      await driver.dispose()
    }
  }

  it('reuses profile on "this profile is already open" during forceReauth and skips dying fury.invalid target in CDP attach', async () => {
    const dir = await makeDir()
    let clearCookiesCalls = 0
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const { driver, configStore } = makeDriverFixtures(dir, {
      cdpSessionFactory: async ({ background }) => ({
        targetId: 't_init',
        call: async (method) => {
          if (method === 'Target.createTarget') return { targetId: 't_new_tab' }
          return { frameId: 'f1' }
        },
        evalMain: async () => ({ url: 'https://www.tiktok.com/login', title: 'TikTok', bodyText: 'Log in' }),
        getCookies: async () => [],
        clearCookies: async () => {
          clearCookiesCalls += 1
        },
        dispose: async () => {},
        background,
      }),
    })
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 5,
    })
    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      loginFlow,
      configStore,
    })

    try {
      const acc = await dispatcher.manageAccount({
        action: 'create',
        platform: 'tiktok',
        handle: '@force_reauth_user',
        group: 'default',
      }, { caller: 'ui' })
      const bound = await dispatcher.manageAccount({
        action: 'bind_profile',
        accountId: acc.account.id,
      }, { caller: 'ui' })
      const reauthRes = await loginFlow.startLogin({
        accountId: bound.account.id,
        forceReauth: true,
        autoClose: true,
      }, { caller: 'ui' })
      assert.equal(reauthRes.ok, true)
      assert.equal(clearCookiesCalls, 1)
      await loginFlow.cancelSession(reauthRes.session.id)

      class FakeWebSocket {
        constructor(url) {
          this.url = url
          this.listeners = new Map()
          this.readyState = 0
          setTimeout(() => {
            this.readyState = 1
            this.listeners.get('open')?.forEach((x) => x.fn({}))
          }, 0)
        }
        addEventListener(type, fn, opts) {
          if (!this.listeners.has(type)) this.listeners.set(type, [])
          this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
        }
        removeEventListener() {}
        send(raw) {
          const req = JSON.parse(raw)
          let result = {}
          if (req.method === 'Target.getTargets') {
            result = {
              targetInfos: [
                { targetId: 't_dying_probe', type: 'page', url: 'http://fury.invalid/abc/' },
                { targetId: 't_blank_new', type: 'page', url: 'about:blank' },
              ],
            }
          } else if (req.method === 'Target.attachToTarget') {
            result = { sessionId: 's1' }
          }
          setTimeout(() => {
            this.listeners.get('message')?.forEach((x) => x.fn({ data: JSON.stringify({ id: req.id, result }) }))
          }, 0)
        }
        close() {
          this.readyState = 3
        }
      }

      const skippedProbeSession = await createCdpPageSession({
        wsEndpoint: 'ws://127.0.0.1:45551/devtools/browser/test',
        background: false,
        WebSocketImpl: FakeWebSocket,
      })
      assert.equal(skippedProbeSession.targetId, 't_blank_new', 'must skip dying http://fury.invalid/ placeholder target')
      await skippedProbeSession.dispose()

      const preferredSession = await createCdpPageSession({
        wsEndpoint: 'ws://127.0.0.1:45551/devtools/browser/test',
        background: false,
        targetId: 't_blank_new',
        WebSocketImpl: FakeWebSocket,
      })
      assert.equal(preferredSession.targetId, 't_blank_new')
      await preferredSession.dispose()
    } finally {
      await loginFlow.dispose()
      await driver.dispose()
    }
  })

  it('reuses the bound container and polls the new login tab after ordinary forced reauthentication (#627 reauth property)', { timeout: 10_000 }, async () => {
    const reauthInputs = fc.record({
      platform: fc.constantFrom('tiktok', 'x'),
      previousHandle: fc.constantFrom('@force_reauth_user', '@existing_creator'),
      reuseResponse: fc.constantFrom('this profile is already open', 'profile is already running'),
    })
    await fc.assert(fc.asyncProperty(reauthInputs, async ({ platform, previousHandle, reuseResponse }) => {
      const dir = await makeDir()
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const firstPoll = Promise.withResolvers()
      const events = []
      const { driver, configStore, profiles } = makeDriverFixtures(dir, {
        reuseResponse,
        cdpSessionFactory: async ({ targetId }) => {
          let clearingSession = false
          return {
            targetId: targetId || 'probe',
            call: async (method, params) => {
              if (method !== 'Target.createTarget') return {}
              return { targetId: params.url === 'about:blank' ? 'blank' : 'login' }
            },
            clearCookies: async () => {
              clearingSession = true
              events.push(['clear', targetId])
            },
            dispose: async () => {
              if (clearingSession) events.push(['dispose-clearing-session', targetId])
            },
            evalMain: async () => {
              events.push(['poll', targetId])
              firstPoll.resolve()
              return { url: 'about:blank', bodyText: 'Log in' }
            },
            getCookies: async () => [],
          }
        },
      })
      const loginFlow = createLoginFlowManager({ driver, accountsStore, pollIntervalMs: 100, settleDelayMs: 5 })
      const dispatcher = createSocialDispatcher({ driver, accountsStore, loginFlow, configStore })
      try {
        const account = await dispatcher.manageAccount({ action: 'create', platform, handle: previousHandle, group: 'default' }, { caller: 'ui' })
        const bound = await dispatcher.manageAccount({ action: 'bind_profile', accountId: account.account.id }, { caller: 'ui' })
        const result = await loginFlow.startLogin({ accountId: bound.account.id, forceReauth: true, autoClose: true }, { caller: 'ui' })
        await firstPoll.promise
        assert.equal(result.session.profileId, bound.account.profileId)
        assert.equal(profiles.length, 1)
        assert.deepEqual(events.slice(0, 3), [['clear', 'blank'], ['dispose-clearing-session', 'blank'], ['poll', 'login']])
      } finally {
        await loginFlow.dispose()
        await driver.dispose()
      }
    }), { seed: 627, numRuns: 8, examples: [[{
      platform: 'tiktok', previousHandle: '@force_reauth_user', reuseResponse: 'this profile is already open',
    }]] })
  })

  it('reconnects when CDP WebSocket closes between polls ("CDP WebSocket is already closed") and sends browser-level Target.*', async () => {
    const dir = await makeDir()
    let attachCount = 0
    let staleSessionNum = null
    let staleDisposed = 0
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const { driver } = makeDriverFixtures(dir, {
      cdpSessionFactory: async () => {
        const sessionIdNum = ++attachCount
        return {
          targetId: sessionIdNum === 1 ? 't_init' : 't_login',
          call: async (method) => {
            if (method === 'Target.createTarget') return { targetId: 't_login' }
            return { frameId: `f_${sessionIdNum}` }
          },
          evalMain: async () => {
            if (staleSessionNum === null || staleSessionNum === sessionIdNum) {
              staleSessionNum = sessionIdNum
              throw new SocialError('runtime-unavailable', 'CDP WebSocket is already closed')
            }
            return {
              url: 'https://www.tiktok.com/tiktokstudio',
              title: 'TikTok Studio',
              bodyText: 'Dashboard',
              extra: {
                tiktokUser: {
                  uniqueId: 'ws_reconnected',
                  nickName: 'WS Reconnected',
                  uid: '554433',
                },
              },
            }
          },
          getCookies: async () => (staleSessionNum === sessionIdNum ? [] : [{ name: 'sessionid', value: 'tok_ws' }]),
          clearCookies: async () => {},
          dispose: async () => {
            if (staleSessionNum === sessionIdNum) staleDisposed += 1
          },
        }
      },
    })
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 100,
      settleDelayMs: 5,
    })

    const sentFrames = []
    const targets = [{ targetId: 't_dying_probe', type: 'page', url: 'http://fury.invalid/abc/' }]
    class BrowserLevelFakeWs {
      constructor(url) {
        this.url = url
        this.listeners = new Map()
        this.readyState = 0
        setTimeout(() => {
          this.readyState = 1
          this.listeners.get('open')?.forEach((x) => x.fn({}))
        }, 0)
      }
      addEventListener(type, fn, opts) {
        if (!this.listeners.has(type)) this.listeners.set(type, [])
        this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
      }
      removeEventListener() {}
      send(raw) {
        const req = JSON.parse(raw)
        sentFrames.push(req)
        let result = {}
        if (req.method === 'Target.getTargets') {
          result = { targetInfos: [...targets] }
        } else if (req.method === 'Target.attachToTarget') {
          result = { sessionId: `sess_${sentFrames.length}` }
        } else if (req.method === 'Target.createTarget') {
          targets.push(
            { targetId: 't_created_login', type: 'page', url: 'about:blank' },
            { targetId: 't_hint_other', type: 'page', url: 'https://www.tiktok.com/other' },
          )
          result = { targetId: 't_created_login' }
        }
        setTimeout(() => {
          this.listeners.get('message')?.forEach((x) => x.fn({ data: JSON.stringify({ id: req.id, result }) }))
        }, 0)
      }
      close() {
        this.readyState = 3
        this.listeners.get('close')?.forEach((x) => x.fn({}))
      }
    }

    const realCdpFixtures = makeDriverFixtures(await makeDir(), { WebSocketImpl: BrowserLevelFakeWs })

    try {
      const started = await loginFlow.startLogin(
        { platform: 'tiktok', group: 'default', autoClose: true, pollIntervalMs: 100, timeoutMs: 3000 },
        { caller: 'ui' },
      )
      let session = started.session
      const terminal = new Set(['completed', 'timeout', 'error', 'cancelled'])
      const deadline = Date.now() + 4000
      while (!terminal.has(session.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40))
        session = loginFlow.getSession(session.id)
      }
      assert.equal(session.status, 'completed', `expected completed after closed-WS reconnect, got ${session.status}: ${session.reason}`)
      assert.equal(session.account?.handle, '@ws_reconnected')
      assert.equal(staleDisposed, 1)
      assert.ok(attachCount >= 3)

      const prof = await realCdpFixtures.driver.upsertProfile({ name: 'browser-level-target-prof' })
      await realCdpFixtures.driver.openUrl({
        profileId: prof.id,
        url: 'https://www.tiktok.com/login',
        waitUntilLoad: false,
        cdp: true,
        reuseIfRunning: true,
      })
      const targetFrames = sentFrames.filter((f) => ['Target.createTarget', 'Target.activateTarget', 'Target.closeTarget'].includes(f.method))
      assert.equal(targetFrames.length, 3, 'expected createTarget, activateTarget, closeTarget')
      assert.ok(
        targetFrames.every((f) => f.sessionId === undefined),
        `Target.* must execute as browser-level CDP without page sessionId, got: ${JSON.stringify(targetFrames)}`,
      )

      const pinned = await realCdpFixtures.driver.openCdpPage({
        profileId: prof.id,
        background: false,
        urlHint: 'tiktok.com',
      })
      assert.equal(pinned.targetId, 't_created_login', 'activeTargetId must pin newly created login target over placeholder/other tabs')
      await pinned.dispose()

      await realCdpFixtures.driver.openUrl({
        profileId: prof.id,
        url: 'https://www.tiktok.com/upload',
        waitUntilLoad: true,
        cdp: true,
        reuseIfRunning: true,
      })
      const afterBlocking = await realCdpFixtures.driver.openCdpPage({
        profileId: prof.id,
        background: false,
        urlHint: 'tiktok.com',
      })
      assert.equal(afterBlocking.targetId, 't_hint_other', 'blocking openUrl reuse must clear activeTargetId so urlHint takes effect')
      await afterBlocking.dispose()
    } finally {
      await realCdpFixtures.driver.dispose()
      await loginFlow.dispose()
      await driver.dispose()
    }
  })
})
