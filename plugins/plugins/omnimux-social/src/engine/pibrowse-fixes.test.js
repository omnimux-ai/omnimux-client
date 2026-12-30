import assert from 'node:assert/strict'
import fc from 'fast-check'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { apply } from '../index.js'
import { httpStatusForError, normalizeCoreLaunchError } from '../errors.js'
import { createConfigStore } from './config-store.js'
import { createPiBrowseDriver } from './pibrowse-driver.js'
import { createTeamClient } from './team-client.js'
import {
  enrol,
  generateOrgKey,
  newKeypair,
  openProxyCredentials,
  openSealed,
  sealProxyCredentials,
  unwrap,
  wrap,
  wrapCookieKey,
} from './team-crypto.js'

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-fixes-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Stage 1 regression tests for PiBrowse fixes #1, #2, and #3 (v0.5.5 contracts)', () => {
  it('Fix #1: honors autoStartSidecar with v0.5.5 IPC, syncs MCP, exits fast without 3s stall, and cancels on early dispose', async () => {
    const dir = await makeDir()
    const dshHome = join(dir, 'dsh')
    const socketDir = join(dir, 'sock')
    await mkdir(socketDir, { recursive: true, mode: 0o700 })
    const socketPath = join(socketDir, 'soc.sock')
    const socialRoot = join(dshHome, 'omnimux', 'social')
    await mkdir(join(socialRoot, 'bin'), { recursive: true, mode: 0o700 })
    const agentPath = join(socialRoot, 'bin', 'fury-agent')
    await writeFile(agentPath, '#!/bin/sh\necho ok\n', { mode: 0o755 })
    await chmod(agentPath, 0o755)

    const configStore = createConfigStore({ configFile: join(socialRoot, 'config.json') })
    await configStore.update({ autoStartSidecar: true })

    const seenWireReqs = []
    const ipcServer = createServer((conn) => {
      conn.on('data', (buf) => {
        for (const rawLine of buf.toString('utf8').split('\n').filter(Boolean)) {
          const req = JSON.parse(rawLine)
          seenWireReqs.push(req)
          assert.equal(typeof req.id, 'number', 'IPC request id must be numeric per v0.5.5 wire format')
          conn.write(JSON.stringify({ id: req.id, ok: { running: true, core: null } }) + '\n')
        }
      })
    })

    const spawnCalls = []
    const fakeSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, env: opts.env })
      ipcServer.listen(opts.env.FURY_SOCKET)
      const proc = new EventEmitter()
      proc.pid = 42424
      proc.killed = false
      proc.exitCode = null
      proc.stderr = new EventEmitter()
      proc.stdout = new EventEmitter()
      proc.kill = () => {
        proc.killed = true
        proc.exitCode = 0
        proc.emit('exit', 0, 'SIGTERM')
      }
      return proc
    }

    const tools = []
    const registeredMcp = []
    const effectCleanups = []
    const mockCtx = {
      mcpManager: {
        register: (name, opts) => {
          registeredMcp.push({ name, opts })
          return () => {}
        },
        list: () => [{ name: 'omnimux-social-browser', status: 'connected' }],
      },
      tools: { register: (t) => tools.push(t), definitions: () => [] },
      logger: { warn: () => {}, info: () => {} },
      effect: (factory) => {
        const cleanup = factory?.()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
    }

    try {
      const handle = apply(mockCtx, {
        releaseChannel: 'development',
        home: dir,
        dshHome,
        socketPath,
        spawnImpl: fakeSpawn,
      })
      const boot = await handle.autoStartPromise
      assert.equal(boot.started, true)
      assert.equal(spawnCalls.length, 1)
      assert.equal(spawnCalls[0].cmd, agentPath)
      assert.deepEqual(spawnCalls[0].args, ['serve'])
      assert.equal('FURY_API_PORT' in spawnCalls[0].env, false, 'FURY_API_PORT must be stripped from sidecar env')
      assert.equal('FURY_API_TOKEN' in spawnCalls[0].env, false, 'FURY_API_TOKEN must be stripped from sidecar env')
      assert.equal(registeredMcp.length, 1, 'autoStartSidecar must sync MCP bridge')

      const t0 = Date.now()
      await handle.driver.dispose()
      const elapsed = Date.now() - t0
      assert.ok(elapsed < 1000, `dispose must not stall 3s on exit listener race (elapsed=${elapsed}ms)`)
      assert.equal(seenWireReqs.some((r) => r.method === 'profiles.stopAll'), false, 'must not call nonexistent profiles.stopAll')
    } finally {
      await new Promise((resolve) => ipcServer.close(resolve))
    }

    // Also verify early disposal prevents late autoStartSidecar spawn
    const cleanups2 = []
    const lateSpawns = []
    const handle2 = apply(
      {
        tools: { register: () => {}, list: () => [] },
        logger: { warn: () => {}, info: () => {} },
        effect: (fn) => {
          const c = fn?.()
          if (typeof c === 'function') cleanups2.push(c)
        },
      },
      {
        releaseChannel: 'development',
        home: dir,
        dshHome,
        socketPath: join(socketDir, 'soc2.sock'),
        spawnImpl: (...args) => {
          lateSpawns.push(args)
          return fakeSpawn(...args)
        },
      },
    )
    cleanups2.forEach((c) => c())
    const boot2 = await handle2.autoStartPromise
    assert.equal(boot2.skipped, true)
    assert.equal(boot2.reason, 'disposed')
    assert.equal(lateSpawns.length, 0)
  })

  it('Fix #2: shareLocalProfile resolves proxy_id via proxies.list and seals inline URL credentials + rotate_url while stripping plaintext', async () => {
    const dir = await makeDir()
    const orgKey = generateOrgKey()
    const paths = {
      teamSessionFile: join(dir, 'team-session.json'),
      teamLocksFile: join(dir, 'team-locks.json'),
    }
    await writeFile(paths.teamSessionFile, JSON.stringify({
      serverUrl: 'https://team.example.invalid',
      token: 'tok_abc',
      email: 'alice@example.invalid',
      role: 'admin',
      keyGeneration: 1,
      orgKeyB64: orgKey.toString('base64'),
    }))

    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    await configStore.update({ rememberOrgKey: true })

    const ipcCalls = []
    const ipcClient = {
      async call(method) {
        ipcCalls.push(method)
        if (method === 'profiles.list') {
          return [{ id: 'p_local_1', name: 'TikTok US', project_id: 'prj1', proxy: null, proxy_id: 'px_9' }]
        }
        if (method === 'proxies.list') {
          return [{
            id: 'px_9',
            kind: 'socks5',
            host: '203.0.113.9',
            port: 1080,
            url: 'socks5h://inlineUser:inlinePass@203.0.113.9:1080',
            rotate_url: 'https://rotate.example.invalid/hook?key=topsecret',
          }]
        }
        return {}
      },
    }

    const uploaded = []
    const mockFetch = async (_url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null
      uploaded.push(body)
      return { ok: true, status: 200, async text() { return JSON.stringify({ id: 'remote_p_1', ...(body || {}) }) } }
    }

    const client = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    const res = await client.shareLocalProfile({ localProfileId: 'p_local_1' })
    assert.equal(res.ok, true)
    assert.ok(ipcCalls.includes('proxies.list'))
    assert.equal(uploaded.length, 1)
    assert.ok(uploaded[0].wrapped_dek)
    assert.ok(uploaded[0].credentials_enc)
    assert.equal(uploaded[0].spec.proxy.password, null)
    assert.equal(uploaded[0].spec.proxy.rotate_url, null)
    assert.equal(uploaded[0].spec.proxy.url, 'socks5h://inlineUser:***@203.0.113.9:1080')
    const opened = openProxyCredentials(orgKey, uploaded[0].wrapped_dek, uploaded[0].credentials_enc)
    assert.equal(opened.username, 'inlineUser')
    assert.equal(opened.password, 'inlinePass')
    assert.equal(opened.rotate_url, 'https://rotate.example.invalid/hook?key=topsecret')
  })

  it('Fix #3: persists activeLocks to 0o600 team-locks.json, prunes expired locks on hydrate, calls v0.5.5 unlock, and cleans disk on stop/disconnect/dispose', async () => {
    const dir = await makeDir()
    const orgKey = generateOrgKey()
    const paths = {
      teamSessionFile: join(dir, 'team-session.json'),
      teamLocksFile: join(dir, 'team-locks.json'),
    }
    await writeFile(paths.teamSessionFile, JSON.stringify({
      serverUrl: 'https://team.example.invalid',
      token: 'tok_lock',
      email: 'bob@example.invalid',
      role: 'member',
      keyGeneration: 1,
      orgKeyB64: orgKey.toString('base64'),
    }))
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    await configStore.update({ rememberOrgKey: true })

    const ipcMethods = []
    const ipcClient = {
      async call(method) {
        ipcMethods.push(method)
        if (method === 'profile.launch') return { pid: 99 }
        if (method === 'profile.stop') return { stopped: true }
        return {}
      },
    }
    const unlockCalls = []
    const mockFetch = async (url, init) => {
      if (url.endsWith('/lock') && init.method === 'POST') {
        return { ok: true, status: 200, async text() { return JSON.stringify({ lock_token: 'lt_xyz', ttl_seconds: 120, spec: { id: 'prof_team_1', name: 'Team 1' } }) } }
      }
      if (url.endsWith('/unlock') && init.method === 'POST') {
        unlockCalls.push({ url, body: JSON.parse(init.body) })
        return { ok: true, status: 200, async text() { return JSON.stringify({ unlocked: true }) } }
      }
      return { ok: true, status: 200, async text() { return JSON.stringify({}) } }
    }

    const client1 = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    await client1.launchTeamProfile({ profileId: 'prof_team_1' })
    assert.ok(ipcMethods.includes('profile.launch'))

    const lockStat = await stat(paths.teamLocksFile)
    assert.equal(lockStat.mode & 0o777, 0o600)

    const diskLocks = JSON.parse(await readFile(paths.teamLocksFile, 'utf8'))
    assert.equal(diskLocks.locks.prof_team_1.lockToken, 'lt_xyz')

    // Inject expired lock and hydrate a fresh client
    diskLocks.locks.prof_expired = { lockToken: 'lt_old', expiresAt: Date.now() - 10_000 }
    await writeFile(paths.teamLocksFile, JSON.stringify(diskLocks, null, 2))

    const client2 = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    const status = await client2.getStatus()
    assert.equal(status.activeLocks.length, 1)
    assert.equal(status.activeLocks[0].profileId, 'prof_team_1')

    await client2.stopTeamProfile({ profileId: 'prof_team_1' })
    assert.ok(ipcMethods.includes('profile.stop'))
    assert.equal(unlockCalls.length, 1)
    assert.equal(unlockCalls[0].body.lock_token, 'lt_xyz')
    const afterStopDisk = JSON.parse(await readFile(paths.teamLocksFile, 'utf8'))
    assert.deepEqual(afterStopDisk.locks, {})

    // Verify dispose() releases active lock on Team Server and removes team-locks.json
    await client2.launchTeamProfile({ profileId: 'prof_team_2' })
    await client2.dispose()
    assert.equal(unlockCalls.length, 2)
    assert.ok(unlockCalls[1].url.includes('prof_team_2/unlock'))
    await assert.rejects(() => stat(paths.teamLocksFile), { code: 'ENOENT' })

    // Verify disconnect() unlocks held locks and cleans both files
    const client3 = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    await client3.launchTeamProfile({ profileId: 'prof_team_3' })
    await client3.disconnect()
    assert.equal(unlockCalls.length, 3)
    assert.ok(unlockCalls[2].url.includes('prof_team_3/unlock'))
    await assert.rejects(() => stat(paths.teamLocksFile), { code: 'ENOENT' })
  })

  it('v0.5.5 rotateOrgKey hits /v1/org/rotation-material & /v1/org/rotate-key, re-wraps all objects, updates wrappedOrkB64, and enforces generation monotonicity', async () => {
    const dir = await makeDir()
    const paths = {
      configFile: join(dir, 'config.json'),
      teamSessionFile: join(dir, 'team-session.json'),
      teamLocksFile: join(dir, 'team-locks.json'),
    }
    const configStore = createConfigStore({ configFile: paths.configFile })
    const peerKp = newKeypair()
    const adminEnrolled = await enrol('admin-pass-123', {
      createOrgKey: true,
      kdfOpts: { memoryKiB: 1024, iterations: 1, parallelism: 1 },
    })
    const oldOrk = Buffer.from(adminEnrolled.orgKey)
    const oldProxySealed = sealProxyCredentials(oldOrk, { password: 'p-secret', rotate_url: 'https://rot.example' })
    const oldCookieWrapped = wrapCookieKey(oldOrk, 'prof_r1')
    const bundleRawKey = generateOrgKey()
    const oldBundleKey = `fury:ork1:${wrap(oldOrk, bundleRawKey).toString('base64')}`

    const requests = []
    let nextGen = 2
    const server = createHttpServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8')
        const parsed = rawBody ? JSON.parse(rawBody) : null
        requests.push({ method: req.method, url: req.url, body: parsed })
        res.setHeader('Content-Type', 'application/json')
        if (req.method === 'POST' && req.url === '/v1/auth/login') {
          res.end(JSON.stringify({
            session_token: 'tok_admin_1',
            role: 'admin',
            member_id: 'mem_admin',
            org_id: 'org_1',
            org_name: 'Social Team',
            key_generation: 1,
            kdf_salt: adminEnrolled.kdfSaltB64,
            wrapped_private_key: adminEnrolled.wrappedPrivateKeyB64,
            wrapped_ork: adminEnrolled.wrappedOrkB64,
            public_key: adminEnrolled.publicKeyB64,
          }))
          return
        }
        if (req.method === 'GET' && req.url === '/v1/org/rotation-material') {
          res.end(JSON.stringify({
            next_generation: nextGen,
            members: [
              { id: 'mem_admin', public_key: adminEnrolled.publicKeyB64 },
              { id: 'mem_peer', public_key: peerKp.publicKey.toString('base64') },
            ],
            proxies: [{ id: 'px_r1', wrapped_dek: oldProxySealed.wrappedDekB64 }],
            profiles: [{ id: 'prof_r1', wrapped_cookie_key: oldCookieWrapped }],
            bundles: [{ id: 'bun_r1', bundle_key: oldBundleKey }],
          }))
          return
        }
        if (req.method === 'POST' && req.url === '/v1/org/rotate-key') {
          res.end(JSON.stringify({ ok: true, key_generation: parsed.key_generation }))
          return
        }
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'unexpected route' }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

    try {
      const addr = server.address()
      const baseUrl = `http://127.0.0.1:${addr.port}`
      const client = createTeamClient({
        paths,
        configStore,
        ipcClient: { call: async () => ({}) },
        kdfOpts: { memoryKiB: 1024, iterations: 1, parallelism: 1 },
      })

      await client.login({ serverUrl: baseUrl, email: 'admin@example.com', password: 'admin-pass-123' })
      const rotated = await client.rotateOrgKey()
      assert.equal(rotated.ok, true)
      assert.equal(rotated.keyGeneration, 2)
      assert.equal(rotated.rewrappedMembers, 2)
      assert.equal(rotated.rewrappedProxies, 1)
      assert.equal(rotated.rewrappedProfiles, 1)
      assert.equal(rotated.rewrappedBundles, 1)

      const matReq = requests.find((r) => r.url === '/v1/org/rotation-material')
      const rotReq = requests.find((r) => r.url === '/v1/org/rotate-key')
      assert.ok(matReq, 'expected GET /v1/org/rotation-material')
      assert.ok(rotReq, 'expected POST /v1/org/rotate-key')
      assert.equal(rotReq.body.key_generation, 2)
      assert.equal(rotReq.body.new_generation, undefined)
      assert.equal(rotReq.body.members.length, 2)
      assert.equal(rotReq.body.proxies.length, 1)
      assert.equal(rotReq.body.profiles.length, 1)
      assert.equal(rotReq.body.bundles.length, 1)

      const peerEntry = rotReq.body.members.find((m) => m.member_id === 'mem_peer')
      const newOrk = openSealed(peerKp.secretKey, Buffer.from(peerEntry.wrapped_ork, 'base64'))
      assert.equal(Buffer.compare(newOrk, oldOrk) === 0, false)

      const openedProxy = openProxyCredentials(newOrk, rotReq.body.proxies[0].wrapped_dek, oldProxySealed.credentialsEncB64)
      assert.equal(openedProxy.password, 'p-secret')

      const unwrappedCookie = unwrap(newOrk, Buffer.from(rotReq.body.profiles[0].wrapped_cookie_key, 'base64'))
      assert.equal(unwrappedCookie.length, 32)

      const bundleCipher = rotReq.body.bundles[0].bundle_key
      assert.ok(bundleCipher.startsWith('fury:ork1:'))
      const openedBundle = unwrap(newOrk, Buffer.from(bundleCipher.slice('fury:ork1:'.length), 'base64'))
      assert.deepEqual(openedBundle, bundleRawKey)

      const diskSession = JSON.parse(await readFile(paths.teamSessionFile, 'utf8'))
      assert.equal(diskSession.keyGeneration, 2)
      const selfUnsealed = openSealed(adminEnrolled.secretKey, Buffer.from(diskSession.wrappedOrkB64, 'base64'))
      assert.deepEqual(selfUnsealed, newOrk)

      await assert.rejects(() => client.rotateOrgKey(), { code: 'rollback-detected' })
      nextGen = 1
      await assert.rejects(() => client.rotateOrgKey(), { code: 'rollback-detected' })
    } finally {
      oldOrk.fill(0)
      adminEnrolled.secretKey.fill(0)
      adminEnrolled.orgKey.fill(0)
      peerKp.secretKey.fill(0)
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('normalizeCoreLaunchError maps "no core binary" to HTTP 503 core-not-installed', () => {
    const mapped = normalizeCoreLaunchError(new Error('no core binary found in managed runtime'))
    assert.equal(mapped.code, 'core-not-installed')
    assert.equal(httpStatusForError(mapped), 503)
    assert.match(mapped.message, /Chromium|Core|内核/)
  })

  // For valid DevToolsActivePort records, openUrl reads the same profile's page
  // and reconnects that profile using the record when IPC omits the endpoint.
  it('uses page.read IPC instead of pages.list, defaults cdp=true, reuses running profiles, and resolves DevToolsActivePort', async () => {
    const launchCases = fc.record({
      port: fc.integer({ min: 9000, max: 9999 }),
      profileId: fc.nat(99).map((n) => `prof_case_${n}`),
      browserId: fc.nat(99).map((n) => `uuid-${n}`),
      background: fc.boolean(),
    })
    await fc.assert(fc.asyncProperty(launchCases, assertPageLaunch), {
      seed: 594, numRuns: 10,
      examples: [[{ port: 9559, profileId: 'prof_live', browserId: 'port-file-uuid', background: true }]],
    })
  })

  async function assertPageLaunch({ port, profileId, browserId, background }) {
    const dir = await makeDir()
    const profileDir = join(dir, 'data', 'profiles', profileId)
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
    await writeFile(join(profileDir, 'DevToolsActivePort'), `${port}\n/devtools/browser/${browserId}\n`)

    const ipcCalls = []
    let launchCount = 0
    const driver = createPiBrowseDriver({
      paths: {
        dataDir: join(dir, 'data'),
        cacheDir: join(dir, 'cache'),
        downloadsDir: join(dir, 'downloads'),
      },
      configStore: { load: async () => ({ agentPath: null, corePath: null }) },
      ipcClient: {
        async call(method, params) {
          ipcCalls.push({ method, params })
          if (method === 'profile.launch') {
            launchCount += 1
            if (launchCount > 1) throw new Error('profile is already running')
            return { pid: 1001, ws_endpoint: null }
          }
          if (method === 'page.read') {
            return {
              url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp',
              title: 'TikTok Studio',
              text: 'Select video',
              elements: [],
            }
          }
          if (method === 'page.navigate' || method === 'profile.stop') return { ok: true }
          throw new Error(`unexpected IPC method: ${method}`)
        },
      },
      installer: { getStatus: () => ({ state: 'idle' }) },
      sidecar: { getStatus: () => ({ running: true }), start: async () => ({ running: true }), dispose: async () => {} },
      mcpBridge: { getStatus: () => ({ registered: true }), probe: async () => ({}), reconnect: async () => ({}), dispose: () => {} },
      cdpConnectRetries: 2,
      cdpConnectDelayMs: 5,
    })

    try {
      const opened = await driver.openUrl({ profileId, url: 'https://www.tiktok.com/', background })
      assert.equal(opened.ok, true)
      assert.equal(opened.reused, false)
      assert.equal(opened.pages.length, 1)
      assert.equal(ipcCalls.some((c) => c.method === 'pages.list'), false, 'must NEVER call nonexistent pages.list')
      assert.ok(ipcCalls.some((c) => c.method === 'profile.launch' && c.params.cdp === true && c.params.background === background))
      assert.ok(ipcCalls.some((c) => c.method === 'page.read' && c.params.id === profileId))

      const reused = await driver.openUrl({ profileId, url: 'https://x.com/compose/post', background: !background })
      assert.equal(reused.ok, true)
      assert.equal(reused.reused, true)
      assert.equal(reused.launch.wsEndpoint, `ws://127.0.0.1:${port}/devtools/browser/${browserId}`)
      assert.ok(ipcCalls.some((c) => c.method === 'page.navigate' && c.params.url === 'https://x.com/compose/post'))
    } finally {
      await driver.dispose()
    }
  }

  it('retries openCdpPage until DevToolsActivePort appears and honors cdpConnectTimeoutMs ceiling', async () => {
    const dir = await makeDir()
    const profileDir = join(dir, 'data', 'profiles', 'prof_delayed')
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
    const portFile = join(profileDir, 'DevToolsActivePort')

    class OkWs {
      constructor(url) {
        this.url = url
        this.listeners = new Map()
        this.readyState = 0
        setTimeout(() => {
          this.readyState = 1
          this.emit('open', {})
        }, 0)
      }
      addEventListener(type, fn, opts) {
        if (!this.listeners.has(type)) this.listeners.set(type, [])
        this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
      }
      emit(type, ev) {
        for (const item of [...(this.listeners.get(type) || [])]) {
          item.fn(ev)
          if (item.once) this.listeners.set(type, (this.listeners.get(type) || []).filter((x) => x !== item))
        }
      }
      send(raw) {
        const req = JSON.parse(raw)
        let result = {}
        if (req.method === 'Target.getTargets') result = { targetInfos: [{ targetId: 't_ok', type: 'page', url: 'about:blank' }] }
        else if (req.method === 'Target.attachToTarget') result = { sessionId: 's_ok' }
        setTimeout(() => this.emit('message', { data: JSON.stringify({ id: req.id, result }) }), 0)
      }
      close() {
        this.readyState = 3
        this.emit('close', {})
      }
    }

    const driver = createPiBrowseDriver({
      paths: { dataDir: join(dir, 'data'), cacheDir: join(dir, 'cache'), downloadsDir: join(dir, 'downloads') },
      configStore: { load: async () => ({ agentPath: null, corePath: null }) },
      ipcClient: { call: async () => ({ ok: true }) },
      installer: { getStatus: () => ({ state: 'idle' }) },
      sidecar: { getStatus: () => ({ running: true }), start: async () => ({ running: true }), dispose: async () => {} },
      mcpBridge: { getStatus: () => ({ registered: true }), probe: async () => ({}), reconnect: async () => ({}), dispose: () => {} },
      WebSocketImpl: OkWs,
      cdpConnectDelayMs: 25,
      cdpConnectTimeoutMs: 500,
    })

    const writer = setTimeout(() => {
      void writeFile(portFile, '9561\n/devtools/browser/delayed-id\n')
    }, 90)
    try {
      const page = await driver.openCdpPage({ profileId: 'prof_delayed', createBlankTarget: true, preferBlank: true })
      assert.equal(page.targetId, 't_ok')
      await page.dispose()
    } finally {
      clearTimeout(writer)
    }

    const start = Date.now()
    const bounded = createPiBrowseDriver({
      paths: { dataDir: join(dir, 'data'), cacheDir: join(dir, 'cache'), downloadsDir: join(dir, 'downloads') },
      configStore: { load: async () => ({ agentPath: null, corePath: null }) },
      ipcClient: { call: async () => ({ ok: true }) },
      installer: { getStatus: () => ({ state: 'idle' }) },
      sidecar: { getStatus: () => ({ running: true }), start: async () => ({ running: true }), dispose: async () => {} },
      mcpBridge: { getStatus: () => ({ registered: true }), probe: async () => ({}), reconnect: async () => ({}), dispose: () => {} },
      WebSocketImpl: OkWs,
      cdpConnectRetries: 50,
      cdpConnectDelayMs: 20,
      cdpConnectTimeoutMs: 90,
    })
    try {
      await assert.rejects(
        () => bounded.openCdpPage({ profileId: 'prof_missing' }),
        /No CDP WebSocket endpoint available/,
      )
      assert.ok(Date.now() - start < 400, 'wall-clock ceiling must stop retries promptly')
    } finally {
      await bounded.dispose()
      await driver.dispose()
    }
  })
})
