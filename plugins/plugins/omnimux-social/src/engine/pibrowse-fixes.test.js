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

describe('Stage 1 regression tests for PiBrowse fixes #1, #2, and #3', () => {
  it('Fix #1: honors autoStartSidecar asynchronously on plugin apply when fury-agent binary resolves', async () => {
    const dir = await makeDir()
    const dshHome = join(dir, 'dsh')
    const socketPath = join(dir, 'soc.sock')
    const socialRoot = join(dshHome, 'omnimux', 'social')
    await mkdir(join(socialRoot, 'bin'), { recursive: true })
    const agentPath = join(socialRoot, 'bin', 'fury-agent')
    await writeFile(agentPath, '#!/bin/sh\necho ok\n', { mode: 0o755 })
    await chmod(agentPath, 0o755)

    const configStore = createConfigStore({ configFile: join(socialRoot, 'config.json') })
    await configStore.update({ autoStartSidecar: true })

    const ipcServer = createServer((conn) => {
      conn.on('data', (buf) => {
        const req = JSON.parse(buf.toString('utf8').trim())
        conn.write(JSON.stringify({ id: req.id, result: { ok: true, core: null } }) + '\n')
      })
    })

    const spawnCalls = []
    const fakeSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, env: opts.env })
      ipcServer.listen(opts.env.FURY_SOCKET)
      const proc = new EventEmitter()
      proc.pid = 42424
      proc.killed = false
      proc.stderr = new EventEmitter()
      proc.kill = () => {
        proc.killed = true
        proc.emit('exit', 0, 'SIGTERM')
      }
      return proc
    }

    const tools = []
    const mockCtx = {
      tools: { register: (t) => tools.push(t), list: () => tools },
      logger: { warn: () => {}, info: () => {} },
      effect: () => {},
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
      assert.equal(spawnCalls[0].env.FURY_SOCKET, socketPath)
      assert.equal(spawnCalls[0].env.FURY_HOME, join(socialRoot, 'data'))
      await handle.driver.dispose()
    } finally {
      await new Promise((resolve) => ipcServer.close(resolve))
    }
  })

  it('Fix #2: shareLocalProfile resolves proxy_id via proxies.list when localProfile.proxy is null and seals credentials', async () => {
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
          return [{ id: 'px_9', kind: 'socks5', host: '203.0.113.9', port: 1080, username: 'u1', password: 'secret-proxy-password' }]
        }
        return {}
      },
    }

    const uploaded = []
    const mockFetch = async (_url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null
      uploaded.push(body)
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ id: 'remote_p_1', ...(body || {}) })
        },
      }
    }

    const client = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    const res = await client.shareLocalProfile({ localProfileId: 'p_local_1' })
    assert.equal(res.ok, true)
    assert.ok(ipcCalls.includes('proxies.list'), 'shareLocalProfile must call proxies.list when profile.proxy is null')
    assert.equal(uploaded.length, 1)
    assert.ok(uploaded[0].wrapped_proxy_dek)
    assert.ok(uploaded[0].proxy_credentials_enc)
    const opened = openProxyCredentials(orgKey, uploaded[0].wrapped_proxy_dek, uploaded[0].proxy_credentials_enc)
    assert.equal(opened.host, '203.0.113.9')
    assert.equal(opened.port, 1080)
    assert.equal(opened.password, 'secret-proxy-password')
  })

  it('Fix #3: activeLocks persists atomically to team-locks.json, hydrates across restart, prunes expired locks, and cleans on stop/disconnect', async () => {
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

    const ipcClient = {
      async call(method) {
        if (method === 'profiles.launch') return { pid: 99 }
        if (method === 'profiles.stop') return { stopped: true }
        return {}
      },
    }
    const mockFetch = async (url, init) => {
      if (url.endsWith('/lock') && init.method === 'POST') {
        return { ok: true, status: 200, async text() { return JSON.stringify({ lock_token: 'lt_xyz', ttl_seconds: 120 }) } }
      }
      if (url.includes('/v1/profiles')) {
        return { ok: true, status: 200, async text() { return JSON.stringify([{ id: 'prof_team_1', name: 'Team 1' }]) } }
      }
      if (url.endsWith('/lock') && init.method === 'DELETE') {
        return { ok: true, status: 200, async text() { return JSON.stringify({ unlocked: true }) } }
      }
      return { ok: true, status: 200, async text() { return JSON.stringify({}) } }
    }

    const client1 = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    await client1.launchTeamProfile({ profileId: 'prof_team_1' })

    const lockStat = await stat(paths.teamLocksFile)
    assert.equal(lockStat.mode & 0o777, 0o600)

    const diskLocks = JSON.parse(await readFile(paths.teamLocksFile, 'utf8'))
    assert.equal(diskLocks.locks.prof_team_1.lockToken, 'lt_xyz')

    // Inject an expired lock alongside active lock and re-hydrate fresh TeamClient
    diskLocks.locks.prof_expired = { lockToken: 'lt_old', expiresAt: Date.now() - 10_000 }
    await writeFile(paths.teamLocksFile, JSON.stringify(diskLocks, null, 2))

    const client2 = createTeamClient({ paths, configStore, ipcClient, fetchImpl: mockFetch })
    const status = await client2.getStatus()
    assert.equal(status.activeLocks.length, 1)
    assert.equal(status.activeLocks[0].profileId, 'prof_team_1')

    await client2.stopTeamProfile({ profileId: 'prof_team_1' })
    const afterStop = await client2.getStatus()
    assert.equal(afterStop.activeLocks.length, 0)
  })
})
