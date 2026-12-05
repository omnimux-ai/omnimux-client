import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { createLoginFlowManager } from '../accounts/login-flow.js'
import { createAccountsStore } from '../accounts/store.js'
import { SocialError } from '../errors.js'
import { createConfigStore } from './config-store.js'
import { createIpcClient } from './ipc-client.js'
import { createPiBrowseDriver } from './pibrowse-driver.js'
import { createSidecarSupervisor } from './sidecar.js'
import { createTeamClient } from './team-client.js'
import { generateOrgKey, wrapCookieKey } from './team-crypto.js'

const tempDirs = []
const openServers = []

async function makeShortTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-sr-'))
  tempDirs.push(dir)
  return dir
}

function makePaths(dir) {
  const dshHome = join(dir, 'dsh')
  const socialRoot = join(dshHome, 'omnimux', 'social')
  const dataDir = join(socialRoot, 'data')
  return {
    home: dir,
    dshHome,
    rootDir: socialRoot,
    dataDir,
    binDir: join(socialRoot, 'bin'),
    downloadsDir: join(socialRoot, 'downloads'),
    cacheDir: join(socialRoot, 'cache'),
    mediaDir: join(socialRoot, 'media'),
    managedAgentPath: join(socialRoot, 'bin', 'fury-agent'),
    configFile: join(socialRoot, 'config.json'),
    teamSessionFile: join(socialRoot, 'team-session.json'),
    teamLocksFile: join(socialRoot, 'team-locks.json'),
    socketPath: join(dir, 's.sock'),
  }
}

async function createFakeAgentAndCore(paths) {
  await mkdir(paths.binDir, { recursive: true, mode: 0o700 })
  await writeFile(paths.managedAgentPath, '#!/bin/sh\necho ok\n', { mode: 0o755 })
  await chmod(paths.managedAgentPath, 0o755)
  const coreExe = join(paths.dataDir, 'core.bundle', 'PiBrowse.app', 'Contents', 'MacOS', 'PiBrowse')
  await mkdir(join(paths.dataDir, 'core.bundle', 'PiBrowse.app', 'Contents', 'MacOS'), { recursive: true, mode: 0o700 })
  await writeFile(coreExe, '#!/bin/sh\necho ok\n', { mode: 0o755 })
  await chmod(coreExe, 0o755)
  return coreExe
}

function startMockIpcServer(socketPath, handlers = {}) {
  const sockets = new Set()
  const calls = []
  const server = createServer((conn) => {
    sockets.add(conn)
    conn.on('close', () => sockets.delete(conn))
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (!line) continue
        const req = JSON.parse(line)
        calls.push({ method: req.method, params: req.params })
        Promise.resolve()
          .then(() => {
            if (typeof handlers[req.method] === 'function') {
              return handlers[req.method](req.params, { server, conn, calls })
            }
            if (req.method === 'status') return { running: true }
            if (req.method === 'personas.list') return [{ id: 'macos-m1-1440x900', os: 'macOS' }]
            if (req.method === 'projects.list') return []
            if (req.method === 'profiles.list') return []
            if (req.method === 'profiles.trash') return []
            if (req.method === 'proxies.list') return []
            if (req.method === 'blocklists.list') return []
            if (req.method === 'extensions.list_all') return []
            if (req.method === 'mirror.status') return { active: false }
            return {}
          })
          .then(
            (ok) => {
              if (!conn.destroyed) conn.write(`${JSON.stringify({ id: req.id, ok })}\n`)
            },
            (err) => {
              if (!conn.destroyed) {
                conn.write(`${JSON.stringify({ id: req.id, err: err?.message || String(err), code: err?.code || 'ipc-error' })}\n`)
              }
            },
          )
      }
    })
  })
  openServers.push({ server, sockets })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      resolve({
        server,
        calls,
        closeWithoutUnlink: () =>
          new Promise((res) => {
            for (const s of sockets) s.destroy()
            server.close(() => res())
          }),
      })
    })
  })
}

function makeSpawnFactory({ onSpawn }) {
  return (cmd, args, opts) => {
    const proc = new EventEmitter()
    proc.pid = Math.floor(40000 + Math.random() * 10000)
    proc.killed = false
    proc.exitCode = null
    proc.stdout = new EventEmitter()
    proc.stderr = new EventEmitter()
    proc.kill = (signal = 'SIGTERM') => {
      if (proc.exitCode !== null) return
      proc.killed = true
      proc.exitCode = signal === 'SIGKILL' ? null : 0
      queueMicrotask(() => proc.emit('exit', proc.exitCode, signal))
    }
    Promise.resolve(onSpawn({ cmd, args, env: opts.env, proc })).catch((err) => {
      proc.stderr.emit('data', Buffer.from(err?.message || String(err)))
      proc.exitCode = 1
      queueMicrotask(() => proc.emit('exit', 1, null))
    })
    return proc
  }
}

afterEach(async () => {
  while (openServers.length > 0) {
    const { server, sockets } = openServers.pop()
    for (const s of sockets) s.destroy()
    await new Promise((r) => server.close(() => r()))
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Sidecar crash/adopted recovery and login-flow disconnect termination', () => {
  it('recovers dead adopted socket during startLogin / upsertProfile / launchProfile and keeps fast-path once owned', async () => {
    const dir = await makeShortTempDir()
    const paths = makePaths(dir)
    const coreExe = await createFakeAgentAndCore(paths)
    const configStore = createConfigStore({ configFile: paths.configFile })
    const ipcClient = createIpcClient({ socketPath: paths.socketPath, defaultTimeoutMs: 1500, platform: 'darwin' })

    const ext = await startMockIpcServer(paths.socketPath, {
      status: () => ({ running: true, core: coreExe }),
    })

    const profiles = []
    let spawnCount = 0
    let ownedServer = null
    const mcpSyncCalls = []

    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      spawnImpl: makeSpawnFactory({
        onSpawn: async ({ env, proc }) => {
          spawnCount += 1
          ownedServer = await startMockIpcServer(env.FURY_SOCKET, {
            status: () => ({ running: true, core: coreExe }),
            'profiles.list': () => profiles,
            'profiles.upsert': (params) => {
              const id = params.id || `prof_${profiles.length + 1}`
              const saved = { ...params, id, running: false, status: 'stopped' }
              profiles.push(saved)
              return saved
            },
            'profile.launch': (params) => {
              const found = profiles.find((p) => p.id === params.id)
              if (found) {
                found.running = true
                found.status = 'running'
              }
              return { pid: 55100, ws_endpoint: 'ws://127.0.0.1:49999/devtools/browser/rec1' }
            },
            'profile.stop': (params) => {
              const found = profiles.find((p) => p.id === params.id)
              if (found) {
                found.running = false
                found.status = 'stopped'
              }
              return { ok: true }
            },
            'agent.shutdown': () => {
              proc.kill('SIGTERM')
              return { ok: true }
            },
          })
        },
      }),
    })

    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient,
      installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
      sidecar,
      mcpBridge: {
        sync: async (arg) => {
          mcpSyncCalls.push(arg)
          return { registered: true }
        },
        reconnect: async () => ({}),
        probe: async () => ({}),
        getStatus: () => ({ registered: mcpSyncCalls.length > 0 }),
        dispose: () => {},
      },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      cdpSessionFactory: async () => ({
        targetId: 't_1',
        call: async (method) => (method === 'Target.createTarget' ? { targetId: 't_2' } : {}),
        evalMain: async () => ({ url: 'https://www.tiktok.com/login', title: 'TikTok', bodyText: 'Log in' }),
        getCookies: async () => [],
        dispose: async () => {},
      }),
      cdpConnectDelayMs: 5,
    })

    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 30,
      settleDelayMs: 5,
    })

    try {
      // Adopt existing external socket
      const adoptedStatus = await sidecar.start()
      assert.equal(adoptedStatus.running, true)
      assert.equal(spawnCount, 0)

      // Simulate external fury-agent crashing while leaving stale socket behind
      await ext.closeWithoutUnlink()
      await assert.rejects(() => ipcClient.call('status'), /fury-agent sidecar is not running/)

      // Clicking "开始登录" runs upsertProfile + openUrl/launchProfile and must recover transparently
      const loginRes = await loginFlow.startLogin({ platform: 'tiktok', group: 'recovery' }, { caller: 'ui' })
      assert.equal(loginRes.ok, true)
      assert.equal(loginRes.session.status, 'waiting')
      assert.equal(spawnCount, 1)
      assert.equal(sidecar.getStatus().running, true)
      assert.equal(sidecar.getStatus().adopted, false)
      assert.ok(mcpSyncCalls.length >= 1, 'MCP sync should run on recovery')

      // Subsequent operation while owned child is alive reuses child without respawning
      await driver.upsertProfile({ name: 'second-profile' })
      assert.equal(spawnCount, 1)

      await loginFlow.cancelSession(loginRes.session.id)
      await new Promise((r) => setTimeout(r, 60))
    } finally {
      await loginFlow.dispose()
      await driver.dispose()
      if (ownedServer) await ownedServer.closeWithoutUnlink().catch(() => {})
    }
  })

  it('retries once on TOCTOU sidecar-offline and fails cleanly after single bounded retry', async () => {
    const dir = await makeShortTempDir()
    const paths = makePaths(dir)
    const coreExe = await createFakeAgentAndCore(paths)
    const configStore = createConfigStore({ configFile: paths.configFile })
    const rawIpcClient = createIpcClient({ socketPath: paths.socketPath, defaultTimeoutMs: 1500, platform: 'darwin' })

    let spawnCount = 0
    let activeSrv = null
    let killBeforeUpsertCount = 0
    const deterministicIpcClient = {
      socketPath: rawIpcClient.socketPath,
      ping: (...a) => rawIpcClient.ping(...a),
      async call(method, params, callOpts) {
        if (method === 'profiles.upsert' && killBeforeUpsertCount > 0 && activeSrv) {
          killBeforeUpsertCount -= 1
          await activeSrv.closeWithoutUnlink()
          activeSrv = null
        }
        return rawIpcClient.call(method, params, callOpts)
      },
    }

    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient: deterministicIpcClient,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      spawnImpl: makeSpawnFactory({
        onSpawn: async ({ env, proc }) => {
          spawnCount += 1
          const srv = await startMockIpcServer(env.FURY_SOCKET, {
            status: () => ({ running: true, core: coreExe }),
            'profiles.upsert': (params) => ({ ...params, id: 'prof_toctou' }),
            'agent.shutdown': () => {
              proc.kill('SIGTERM')
              return { ok: true }
            },
          })
          activeSrv = srv
        },
      }),
    })

    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient: deterministicIpcClient,
      installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
      sidecar,
      mcpBridge: { sync: async () => ({ registered: true }), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
    })

    try {
      await sidecar.start()
      assert.equal(spawnCount, 1)

      // TOCTOU: spawn #1 dies right as profiles.upsert connects -> callIpc catches ECONNREFUSED, marks offline, spawns #2, retries once and succeeds
      killBeforeUpsertCount = 1
      const created = await driver.upsertProfile({ name: 'toctou-ok', persona_id: 'macos-m1-1440x900' })
      assert.equal(created.ok, true)
      assert.equal(created.id, 'prof_toctou')
      assert.equal(spawnCount, 2)

      // Persistent offline across initial attempt + single retry -> stops after 1 retry and throws sidecar-offline
      await sidecar.stop({ stopProfiles: false, markUserStopped: false })
      killBeforeUpsertCount = 2
      await assert.rejects(
        () => driver.upsertProfile({ name: 'toctou-fail', persona_id: 'macos-m1-1440x900' }),
        (err) => err instanceof SocialError && err.code === 'sidecar-offline',
      )
      assert.equal(spawnCount, 4)
      assert.equal(sidecar.getStatus().running, false)
      assert.equal(sidecar.getStatus().state, 'stopped')
    } finally {
      await driver.dispose()
    }
  })

  it('for an owned sidecar lost before an upsert, recovers once or reports failure after one retry (#640 recovery property)', async () => {
    const disconnections = fc.integer({ min: 0, max: 3 })
    await fc.assert(fc.asyncProperty(disconnections, async (disconnectCount) => {
      const dir = await makeShortTempDir()
      const paths = makePaths(dir)
      let generation = 1
      let running = true
      let recoveries = 0
      let attempts = 0
      const getStatus = () => ({ running, generation, state: running ? 'running' : 'stopped' })
      const driver = createPiBrowseDriver({
        paths,
        configStore: createConfigStore({ configFile: paths.configFile }),
        ipcClient: {
          async call(method, params) {
            assert.equal(method, 'profiles.upsert')
            attempts += 1
            if (attempts <= disconnectCount) throw new SocialError('sidecar-offline', 'sidecar stopped before upsert')
            return { ...params, id: 'prof_toctou' }
          },
        },
        installer: { getStatus: () => ({}) },
        sidecar: {
          getStatus,
          start: async () => {
            running = true
            generation += 1
            recoveries += 1
            return getStatus()
          },
          markOffline: (_reason, { expectedGeneration }) => {
            assert.equal(expectedGeneration, generation)
            running = false
          },
          dispose: async () => {},
        },
        mcpBridge: { sync: async () => ({}), dispose() {} },
        platform: 'darwin',
        arch: 'arm64',
        home: dir,
      })
      try {
        const upsert = () => driver.upsertProfile({ name: 'toctou-profile', persona_id: 'macos-m1-1440x900' })
        if (disconnectCount > 1) {
          await assert.rejects(upsert, { code: 'sidecar-offline' })
          assert.equal(getStatus().state, 'stopped')
        } else {
          const created = await upsert()
          assert.equal(created.ok, true)
          assert.equal(created.id, 'prof_toctou')
        }
        assert.equal(recoveries, disconnectCount === 0 ? 0 : 1)
        assert.equal(attempts, disconnectCount === 0 ? 1 : 2)
        assert.equal(getStatus().running, disconnectCount <= 1)
      } finally {
        await driver.dispose()
      }
    }), { seed: 640, numRuns: 6, examples: [[1], [2]] })
  })

  it('reconciles dead adopted sidecar in getRuntimeStatus, stopProfile, and passive reads without false ready state or 503', async () => {
    const dir = await makeShortTempDir()
    const paths = makePaths(dir)
    const coreExe = await createFakeAgentAndCore(paths)
    const configStore = createConfigStore({ configFile: paths.configFile })
    const ipcClient = createIpcClient({ socketPath: paths.socketPath, defaultTimeoutMs: 1000, platform: 'darwin' })

    let ext = await startMockIpcServer(paths.socketPath, {
      status: () => ({ running: true, core: coreExe }),
    })

    let spawnCount = 0
    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      spawnImpl: makeSpawnFactory({
        onSpawn: async () => {
          spawnCount += 1
        },
      }),
    })

    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient,
      installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
      sidecar,
      mcpBridge: { sync: async () => ({}), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
    })

    const verifyOfflineAfterRead = async (fn, expectedAssert) => {
      await rm(paths.socketPath, { force: true })
      ext = await startMockIpcServer(paths.socketPath, { status: () => ({ running: true, core: coreExe }) })
      const st = await sidecar.start()
      assert.equal(st.running, true)
      await ext.closeWithoutUnlink()
      const res = await fn()
      expectedAssert(res)
      assert.equal(sidecar.getStatus().running, false)
      assert.equal(sidecar.getStatus().state, 'stopped')
      assert.equal(sidecar.getStatus().adopted, false)
      assert.equal(spawnCount, 0)
    }

    await verifyOfflineAfterRead(
      () => driver.getRuntimeStatus(),
      (r) => {
        assert.equal(r.sidecar.running, false)
        assert.equal(r.sidecar.state, 'stopped')
      },
    )
    await verifyOfflineAfterRead(() => driver.listProfiles(), (r) => assert.deepEqual(r, { profiles: [], trash: [], groups: [] }))
    await verifyOfflineAfterRead(() => driver.listPersonas(), (r) => assert.deepEqual(r, { personas: [] }))
    await verifyOfflineAfterRead(() => driver.listTrash(), (r) => assert.deepEqual(r, { trash: [] }))
    await verifyOfflineAfterRead(() => driver.listProxies(), (r) => assert.deepEqual(r, { proxies: [] }))
    await verifyOfflineAfterRead(() => driver.listBlocklists(), (r) => assert.deepEqual(r, { blocklists: [] }))
    await verifyOfflineAfterRead(
      () => driver.listExtensions(),
      (r) => assert.deepEqual(r, { extensions: [], mirror: { active: false } }),
    )
    await verifyOfflineAfterRead(() => driver.getMirrorStatus(), (r) => assert.deepEqual(r, { active: false }))
    await verifyOfflineAfterRead(() => driver.listOpenPages({ profileId: 'p1' }), (r) => assert.deepEqual(r, []))
    await verifyOfflineAfterRead(
      () => driver.readPage({ profileId: 'p1' }),
      (r) => assert.equal(r.available, false),
    )
    await verifyOfflineAfterRead(
      () => driver.stopProfile({ id: 'p1' }),
      (r) => {
        assert.equal(r.ok, true)
        assert.equal(r.stopped, null)
      },
    )
  })

  it('recovers dead adopted sidecar in sibling team-client shareLocalProfile, launchTeamProfile, and stopTeamProfile', async () => {
    const dir = await makeShortTempDir()
    const paths = makePaths(dir)
    const coreExe = await createFakeAgentAndCore(paths)
    const configStore = createConfigStore({ configFile: paths.configFile })
    const ipcClient = createIpcClient({ socketPath: paths.socketPath, defaultTimeoutMs: 1500, platform: 'darwin' })

    const ext = await startMockIpcServer(paths.socketPath, {
      status: () => ({ running: true, core: coreExe }),
    })

    const orgKey = generateOrgKey()
    let spawnCount = 0
    let ownedServer = null
    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      spawnImpl: makeSpawnFactory({
        onSpawn: async ({ env, proc }) => {
          spawnCount += 1
          ownedServer = await startMockIpcServer(env.FURY_SOCKET, {
            status: () => ({ running: true, core: coreExe }),
            'profiles.list': () => [{ id: 'loc_1', name: 'TeamShareProf', proxy_id: null }],
            'profile.launch': (params) => ({ pid: 55200, id: params.id }),
            'agent.shutdown': () => {
              proc.kill('SIGTERM')
              return { ok: true }
            },
          })
        },
      }),
    })

    const unlockedIds = []
    const fetchImpl = async (url, init) => {
      const target = String(url)
      if (target.endsWith('/v1/profiles') && init.method === 'POST') {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 'remote_1' }) }
      }
      if (target.endsWith('/lock')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              lock_token: 'ltok_1',
              ttl_seconds: 120,
              key_generation: 1,
              wrapped_cookie_key: wrapCookieKey(orgKey, 'loc_1'),
              spec: { id: 'loc_1', name: 'TeamShareProf' },
            }),
        }
      }
      if (target.endsWith('/unlock')) {
        unlockedIds.push(target)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      return { ok: true, status: 200, text: async () => '{}' }
    }

    await configStore.update({ rememberOrgKey: true })
    await writeFile(
      paths.teamSessionFile,
      JSON.stringify({
        serverUrl: 'https://team.example.com',
        token: 'tok_team_test',
        email: 'tester@example.com',
        role: 'owner',
        memberId: 'mem_1',
        orgId: 'org_1',
        orgName: 'Team Test',
        keyGeneration: 1,
        orgKeyB64: orgKey.toString('base64'),
      }),
      { mode: 0o600 },
    )

    const teamClient = createTeamClient({
      paths,
      configStore,
      ipcClient,
      ensureSidecarRunning: () => sidecar.ensureRunning(),
      getSidecarGeneration: () => sidecar.getStatus().generation,
      onSidecarOffline: (msg, offlineOpts) => sidecar.markOffline(msg, offlineOpts),
      fetchImpl,
    })

    try {
      const adopted = await sidecar.start()
      assert.equal(adopted.running, true)
      await ext.closeWithoutUnlink()

      const shared = await teamClient.shareLocalProfile({ localProfileId: 'loc_1' })
      assert.equal(shared.ok, true)
      assert.equal(spawnCount, 1)
      assert.equal(sidecar.getStatus().adopted, false)

      const launched = await teamClient.launchTeamProfile({ profileId: 'loc_1' })
      assert.equal(launched.ok, true)
      assert.equal(spawnCount, 1)

      // Kill owned sidecar server before stopTeamProfile -> stopTeamProfile handles sidecar-offline cleanly & unlocks
      if (ownedServer) {
        await ownedServer.closeWithoutUnlink()
        ownedServer = null
      }
      const stopped = await teamClient.stopTeamProfile({ profileId: 'loc_1' })
      assert.equal(stopped.ok, true)
      assert.equal(stopped.stopped, null)
      assert.equal(sidecar.getStatus().running, false)
      assert.equal(unlockedIds.length, 1)
    } finally {
      await teamClient.dispose()
      await sidecar.dispose().catch(() => {})
      if (ownedServer) await ownedServer.closeWithoutUnlink().catch(() => {})
    }
  })

  // After normal signed-out probes, a permanently lost sidecar or login window
  // must cancel the session and publish a terminal state before its timeout.
  it('terminates stalled login-flow polling cleanly when sidecar goes offline or user closes login browser window', async () => {
    const interruptions = fc.record({
      cause: fc.constantFrom('sidecar-offline', 'closed-window', 'profile-removed'),
      successfulProbes: fc.integer({ min: 1, max: 3 }),
    })
    await fc.assert(fc.asyncProperty(interruptions, async ({ cause, successfulProbes }) => {
      const dir = await makeShortTempDir()
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'acc.json') })
      const profile = { id: 'p_login', running: true, status: 'running' }
      let probes = 0
      let stops = 0
      const noLongerAvailable = () => probes > successfulProbes
      const driver = {
        upsertProfile: async () => ({ ok: true, profile }),
        openUrl: async () => ({ ok: true }),
        stopProfile: async () => { stops += 1; return { ok: true } },
        getRuntimeStatus: async () => ({ sidecar: { running: !noLongerAvailable() || cause !== 'sidecar-offline' } }),
        listProfiles: async () => ({ profiles: !noLongerAvailable()
          ? [profile]
          : cause === 'closed-window' ? [{ ...profile, running: false, status: 'stopped' }] : [] }),
        openCdpPage: async () => {
          if (noLongerAvailable()) throw new Error('Target not found')
          return {
            evalMain: async () => {
              probes += 1
              if (!noLongerAvailable()) return { url: 'https://www.tiktok.com/login', bodyText: 'Log in' }
              const failure = cause === 'profile-removed' ? 'WebSocket is not open: readyState 3' : 'Target closed'
              throw new Error(failure)
            },
            getCookies: async () => [],
            dispose: async () => {},
          }
        },
        readPage: async () => ({ available: false, pages: [], url: '', text: '' }),
      }
      const flow = createLoginFlowManager({
        driver, accountsStore, pollIntervalMs: 10, settleDelayMs: 5, defaultTimeoutMs: 10_000,
      })
      try {
        const started = await flow.startLogin({ platform: 'tiktok', autoClose: true }, { caller: 'ui' })
        let session = started.session
        for (let step = 0; step < 60 && session.status !== 'cancelled'; step += 1) {
          await new Promise((resolve) => setTimeout(resolve, 15))
          session = flow.getSession(started.session.id)
        }
        assert.equal(session.status, 'cancelled')
        assert.ok(session.finishedAt)
        if (cause === 'sidecar-offline') {
          assert.ok(session.reason.includes('离线'))
          assert.equal(stops, 1)
        }
        if (cause === 'closed-window') assert.ok(session.reason.includes('关闭'))
      } finally {
        await flow.dispose()
      }
    }), {
      seed: 641, numRuns: 8,
      examples: ['sidecar-offline', 'closed-window', 'profile-removed'].map((cause) => [{ cause, successfulProbes: 1 }]),
    })
  })

  it('guards generation against stale concurrent markOffline and prevents openCdpPage from resurrecting stopped sidecar mid-login', async () => {
    const dir = await makeShortTempDir()
    const paths = makePaths(dir)
    const coreExe = await createFakeAgentAndCore(paths)
    const configStore = createConfigStore({ configFile: paths.configFile })
    const rawIpcClient = createIpcClient({ socketPath: paths.socketPath, defaultTimeoutMs: 1500, platform: 'darwin' })

    let spawnCount = 0
    let srv1 = null
    let srv2 = null
    let delaySecondUpsert = true

    const raceIpcClient = {
      socketPath: rawIpcClient.socketPath,
      ping: (...a) => rawIpcClient.ping(...a),
      async call(method, params, callOpts) {
        if (method === 'profiles.upsert' && params?.name === 'concurrent-B' && delaySecondUpsert) {
          delaySecondUpsert = false
          // Hold B in flight until G1 is already dead and G2 is spawned, then fail with G1 offline error
          await new Promise((r) => setTimeout(r, 50))
          throw new SocialError('sidecar-offline', 'fury-agent sidecar is not running')
        }
        return rawIpcClient.call(method, params, callOpts)
      },
    }

    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient: raceIpcClient,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      spawnImpl: makeSpawnFactory({
        onSpawn: async ({ env, proc }) => {
          spawnCount += 1
          const current = spawnCount
          const srv = await startMockIpcServer(env.FURY_SOCKET, {
            status: () => ({ running: true, core: coreExe }),
            'personas.list': () => [{ id: 'macos-m1-1440x900', os: 'macOS' }],
            'profiles.list': () => [{ id: 'p_real_login', running: true, status: 'running' }],
            'profiles.upsert': (params) => ({ ...params, id: params.id || `prof_c_${current}` }),
            'profile.launch': () => ({ pid: 55300 + current, ws_endpoint: 'ws://127.0.0.1:49888/devtools/browser/race' }),
            'profile.stop': () => ({ ok: true }),
            'agent.shutdown': () => {
              proc.kill('SIGTERM')
              return { ok: true }
            },
          })
          if (current === 1) srv1 = srv
          else srv2 = srv
        },
      }),
    })

    let probeCount = 0
    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient: raceIpcClient,
      installer: { getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }) },
      sidecar,
      mcpBridge: { sync: async () => ({ registered: true }), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      cdpSessionFactory: async () => ({
        targetId: 't_race_1',
        call: async (m) => (m === 'Target.createTarget' ? { targetId: 't_race_2' } : {}),
        evalMain: async () => {
          probeCount += 1
          if (probeCount === 1) return { url: 'https://www.tiktok.com/login', bodyText: 'Log in' }
          throw new Error('CDP WebSocket closed')
        },
        getCookies: async () => [],
        dispose: async () => {},
      }),
      cdpConnectDelayMs: 5,
    })

    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'acc_race.json') })
    const loginFlow = createLoginFlowManager({
      driver,
      accountsStore,
      pollIntervalMs: 15,
      settleDelayMs: 5,
      defaultTimeoutMs: 10_000,
    })

    try {
      await sidecar.start()
      assert.equal(spawnCount, 1)

      // Kill G1 right as concurrent call A and stale delayed call B run under G1
      await srv1.closeWithoutUnlink()
      const [resA, resB] = await Promise.all([
        driver.upsertProfile({ name: 'concurrent-A', persona_id: 'macos-m1-1440x900' }),
        driver.upsertProfile({ name: 'concurrent-B', persona_id: 'macos-m1-1440x900' }),
      ])
      assert.equal(resA.ok, true)
      assert.equal(resB.ok, true)
      assert.equal(spawnCount, 2, 'delayed G1 failure from B must NOT kill healthy G2 or force a 3rd spawn')
      assert.equal(sidecar.getStatus().running, true)

      // Now run loginFlow backed by REAL PiBrowseDriver + SidecarSupervisor, then stopSidecar() mid-login
      const loginStart = await loginFlow.startLogin({ platform: 'tiktok', autoClose: true }, { caller: 'ui' })
      await new Promise((r) => setTimeout(r, 35))
      await driver.stopSidecar()
      if (srv2) await srv2.closeWithoutUnlink()

      let stoppedSession = null
      for (let i = 0; i < 60; i += 1) {
        stoppedSession = loginFlow.getSession(loginStart.session.id)
        if (stoppedSession.status === 'cancelled') break
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.equal(stoppedSession.status, 'cancelled')
      assert.ok(stoppedSession.reason.includes('离线'))
      assert.equal(sidecar.getStatus().running, false, 'openCdpPage must NOT resurrect stopped sidecar')
      assert.equal(sidecar.getStatus().userStopped, true, 'userStopped intent must remain intact')
      assert.equal(spawnCount, 2)
    } finally {
      await loginFlow.dispose()
      await driver.dispose()
    }
  })

  it('late upsert replies preserve the replacement generation and explicit stop prevents login reattachment (#640 generation property)', { timeout: 10_000 }, async () => {
    const schedules = fc.record({
      names: fc.uniqueArray(fc.constantFrom('concurrent-B', 'concurrent-C', 'concurrent-D', 'concurrent-E'), { minLength: 1, maxLength: 4 }),
      reverse: fc.boolean(),
    })
    await fc.assert(fc.asyncProperty(schedules, async ({ names, reverse }) => {
      const paths = makePaths(await makeShortTempDir())
      const configStore = createConfigStore({ configFile: paths.configFile })
      const stale = new Map(names.map((name) => [name, {
        started: Promise.withResolvers(), release: Promise.withResolvers(), attempts: 0,
      }]))
      let triggerAttempts = 0
      const attachedProfiles = []
      const ipcClient = {
        ping: async () => ({ ok: true }),
        async call(method, params) {
          if (method === 'profiles.list') return []
          if (method === 'agent.shutdown') return { ok: true }
          assert.equal(method, 'profiles.upsert')
          if (params.name === 'concurrent-A' && ++triggerAttempts === 1) {
            throw new SocialError('sidecar-offline', 'offline during trigger upsert')
          }
          const attempt = stale.get(params.name)
          if (attempt && ++attempt.attempts === 1) {
            attempt.started.resolve()
            await attempt.release.promise
            throw new SocialError('sidecar-offline', 'late failure from earlier generation')
          }
          return { ...params, id: `prof_${params.name}` }
        },
      }
      const sidecar = createSidecarSupervisor({
        paths, configStore, ipcClient, platform: 'win32', standaloneCandidates: [], legacyAgentCandidates: [],
      })
      const driver = createPiBrowseDriver({
        paths, configStore, ipcClient, sidecar,
        platform: 'win32', arch: 'x64',
        installer: { getStatus: () => ({}) },
        mcpBridge: { sync: async () => ({}), dispose() {} },
        cdpSessionFactory: async ({ profileId }) => {
          attachedProfiles.push(profileId)
          return { dispose: async () => {} }
        },
      })
      const submitted = new Map()
      const upsert = (name) => driver.upsertProfile({ name, persona_id: 'win11-rtx3060-1920x1080' })
      try {
        const first = await sidecar.start()
        for (const name of names) submitted.set(name, upsert(name))
        await Promise.all(Array.from(stale.values(), ({ started }) => started.promise))
        assert.equal((await upsert('concurrent-A')).ok, true)
        const healthy = sidecar.getStatus()
        assert.ok(healthy.generation > first.generation, 'the first failure must trigger a replacement generation')
        const completed = reverse ? [...names].reverse() : names
        for (const name of completed) {
          stale.get(name).release.resolve()
          const result = await submitted.get(name)
          assert.equal(result.id, `prof_${name}`)
          assert.equal(sidecar.getStatus().generation, healthy.generation, 'a stale failure must keep the replacement')
          assert.equal(sidecar.getStatus().running, true)
        }
        assert.equal(triggerAttempts, 2)
        const profileId = 'prof_concurrent-A'
        const page = await driver.openCdpPage({ profileId })
        await page.dispose()
        const { sidecar: stopped } = await driver.stopSidecar()
        await assert.rejects(() => driver.openCdpPage({ profileId }), { code: 'sidecar-offline' })
        assert.deepEqual(attachedProfiles, [profileId])
        assert.equal(sidecar.getStatus().generation, stopped.generation)
        assert.equal(sidecar.getStatus().userStopped, true)
      } finally {
        for (const attempt of stale.values()) attempt.release.resolve()
        await Promise.allSettled(submitted.values())
        await driver.dispose()
      }
    }), { seed: 640, numRuns: 12, examples: [[{ names: ['concurrent-B'], reverse: false }]] })
  })
})
