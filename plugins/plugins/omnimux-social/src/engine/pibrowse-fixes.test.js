import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { apply } from '../index.js'
import { createConfigStore } from './config-store.js'
import { createTeamClient } from './team-client.js'
import { generateOrgKey, openProxyCredentials } from './team-crypto.js'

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
})
