import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { createConfigStore } from './config-store.js'
import { createIpcClient } from './ipc-client.js'
import { createMcpBridge } from './mcp-bridge.js'
import { createPiBrowseDriver } from './pibrowse-driver.js'
import { probeCoreInstallation, resolveAgentBinary } from './platform.js'
import { createSidecarSupervisor } from './sidecar.js'

const tempDirs = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-boot-'))
  tempDirs.push(dir)
  return dir
}

async function createFakeExecutable(filePath, content = '#!/bin/sh\necho ok\n') {
  const parts = filePath.split('/')
  parts.pop()
  await mkdir(parts.join('/'), { recursive: true, mode: 0o700 })
  await writeFile(filePath, content, { mode: 0o755 })
  await chmod(filePath, 0o755)
}

async function createFakeCoreBundle(bundleRoot) {
  const exePath = join(bundleRoot, 'PiBrowse.app', 'Contents', 'MacOS', 'PiBrowse')
  await createFakeExecutable(exePath)
  return exePath
}

function makeTestPaths(dir, socketName = 'soc.sock') {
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
    socketPath: join(dir, 'sock', socketName),
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Runtime auto-discovery, sidecar FURY_CORE forwarding & single-flight bootstrap', () => {
  it('selects the highest available installed agent and Core for valid discovery layouts (#619 property)', async () => {
    const layouts = fc.record({ configured: fc.boolean(), managed: fc.boolean(), legacy: fc.boolean(), standalone: fc.boolean() })
    await fc.assert(fc.asyncProperty(layouts, async (present) => {
      const dir = await makeDir()
      const paths = makeTestPaths(dir)
      const roots = [
        { kind: 'configured', present: present.configured, agent: join(dir, 'custom', 'fury-agent'), core: join(dir, 'custom', 'core.bundle') },
        { kind: 'managed', present: present.managed, agent: paths.managedAgentPath, core: join(paths.dataDir, 'core.bundle') },
        { kind: 'legacy-pibrowse', present: present.legacy, agent: join(paths.dshHome, 'omnimux', 'pibrowse', 'bin', 'fury-agent'),
          core: join(paths.dshHome, 'omnimux', 'pibrowse', 'data', 'core.bundle') },
        { kind: 'standalone', present: present.standalone, agent: join(dir, 'Applications', 'fury-agent'), core: join(dir, 'Core', 'core.bundle') },
      ]
      const [configured, , legacy, standalone] = roots
      for (const candidate of roots.filter((item) => item.present)) {
        await createFakeExecutable(candidate.agent)
        candidate.executable = await createFakeCoreBundle(candidate.core)
      }
      const agent = await resolveAgentBinary({
        paths, config: configured.present ? { agentPath: configured.agent } : {},
        platform: 'darwin', legacyAgentCandidates: [legacy.agent], standaloneCandidates: [standalone.agent],
      })
      const core = await probeCoreInstallation({
        dataDir: paths.dataDir, dshHome: paths.dshHome, home: paths.home, platform: 'darwin',
        corePath: configured.present ? configured.executable : undefined,
        legacyCoreRoots: [legacy.core], standaloneCoreRoots: [standalone.core],
      })
      const expected = roots.find((item) => item.present)
      assert.equal(agent.installed, Boolean(expected))
      assert.equal(core.installed, Boolean(expected))
      if (expected) {
        assert.equal(agent.path, expected.agent)
        assert.equal(core.path, expected.executable)
        assert.equal(agent.source, expected.kind)
        assert.equal(core.source, expected.kind)
      }
    }), {
      seed: 619, numRuns: 16,
      examples: [[{ configured: false, managed: false, legacy: false, standalone: true }]],
    })
  })

  it('discovers agent & core across configured > managed > legacy-pibrowse > standalone and rejects invalid paths/symlinks', async () => {
    const dir = await makeDir()
    const dshHome = join(dir, 'dsh')
    const homeDir = join(dir, 'home')
    const socialRoot = join(dshHome, 'omnimux', 'social')
    const dataDir = join(socialRoot, 'data')
    const managedAgentPath = join(socialRoot, 'bin', 'fury-agent')
    const paths = { dshHome, dataDir, managedAgentPath }

    const standaloneAgent = join(dir, 'Applications', 'PiBrowse.app', 'Contents', 'MacOS', 'fury-agent')
    const standaloneCoreRoot = join(homeDir, 'Library', 'Application Support', 'Fury', 'core.bundle')
    await createFakeExecutable(standaloneAgent)
    const standaloneCoreExe = await createFakeCoreBundle(standaloneCoreRoot)

    // 4th tier: standalone auto-discovered (without mutating config)
    const sAgent = await resolveAgentBinary({
      paths,
      config: {},
      platform: 'darwin',
      standaloneCandidates: [standaloneAgent],
    })
    assert.equal(sAgent.installed, true)
    assert.equal(sAgent.source, 'standalone')
    assert.equal(sAgent.path, standaloneAgent)

    const sCore = await probeCoreInstallation({
      dataDir,
      dshHome,
      platform: 'darwin',
      home: homeDir,
      standaloneCoreRoots: [standaloneCoreRoot],
    })
    assert.equal(sCore.installed, true)
    assert.equal(sCore.source, 'standalone')
    assert.equal(sCore.path, standaloneCoreExe)

    // 3rd tier: legacy migrated $DSH_HOME/omnimux/pibrowse wins over standalone
    const legacyAgent = join(dshHome, 'omnimux', 'pibrowse', 'bin', 'fury-agent')
    const legacyCoreRoot = join(dshHome, 'omnimux', 'pibrowse', 'data', 'core.bundle')
    await createFakeExecutable(legacyAgent)
    const legacyCoreExe = await createFakeCoreBundle(legacyCoreRoot)

    const lAgent = await resolveAgentBinary({
      paths,
      config: {},
      platform: 'darwin',
      standaloneCandidates: [standaloneAgent],
    })
    assert.equal(lAgent.installed, true)
    assert.equal(lAgent.source, 'legacy-pibrowse')
    assert.equal(lAgent.path, legacyAgent)

    const lCore = await probeCoreInstallation({
      dataDir,
      dshHome,
      platform: 'darwin',
      home: homeDir,
      standaloneCoreRoots: [standaloneCoreRoot],
    })
    assert.equal(lCore.installed, true)
    assert.equal(lCore.source, 'legacy-pibrowse')
    assert.equal(lCore.path, legacyCoreExe)

    // 2nd tier: managed social runtime wins over legacy-pibrowse
    await createFakeExecutable(managedAgentPath)
    const managedCoreExe = await createFakeCoreBundle(join(dataDir, 'core.bundle'))

    const mAgent = await resolveAgentBinary({ paths, config: {}, platform: 'darwin', standaloneCandidates: [standaloneAgent] })
    assert.equal(mAgent.source, 'managed')
    assert.equal(mAgent.path, managedAgentPath)

    const mCore = await probeCoreInstallation({
      dataDir,
      dshHome,
      platform: 'darwin',
      home: homeDir,
      standaloneCoreRoots: [standaloneCoreRoot],
    })
    assert.equal(mCore.source, 'managed')
    assert.equal(mCore.path, managedCoreExe)

    // 1st tier: explicit configured invalid path must FAIL CLOSED without falling back to managed/legacy/standalone
    const badCfgAgent = await resolveAgentBinary({
      paths,
      config: { agentPath: join(dir, 'missing', 'fury-agent') },
      platform: 'darwin',
      standaloneCandidates: [standaloneAgent],
    })
    assert.equal(badCfgAgent.installed, false)
    assert.equal(badCfgAgent.source, 'missing-configured')

    // Symlink binary must be rejected by security validation
    if (process.platform !== 'win32') {
      const linkAgent = join(dir, 'symlink-dir', 'fury-agent')
      await mkdir(join(dir, 'symlink-dir'), { recursive: true })
      await symlink(managedAgentPath, linkAgent)
      const symRes = await resolveAgentBinary({
        paths: { dshHome: join(dir, 'empty'), managedAgentPath: join(dir, 'empty', 'fury-agent') },
        config: {},
        platform: 'darwin',
        legacyAgentCandidates: [linkAgent],
        standaloneCandidates: [],
      })
      assert.equal(symRes.installed, false)
      assert.equal(symRes.source, 'none')
    }
  })

  it('forwards FURY_CORE when spawning sidecar/MCP with reused core, honors userStopped, and supports ensureReady + launchProfile recovery', async () => {
    const dir = await makeDir()
    const paths = makeTestPaths(dir, 'soc.sock')
    const { dshHome, dataDir, socketPath } = paths
    await mkdir(join(dir, 'sock'), { recursive: true, mode: 0o700 })

    const standaloneAgent = join(dir, 'Applications', 'PiBrowse.app', 'Contents', 'MacOS', 'fury-agent')
    const legacyCoreRoot = join(dshHome, 'omnimux', 'pibrowse', 'data', 'core.bundle')
    await createFakeExecutable(standaloneAgent)
    const legacyCoreExe = await createFakeCoreBundle(legacyCoreRoot)

    const configStore = createConfigStore({ configFile: paths.configFile })
    const ipcClient = createIpcClient({ socketPath, defaultTimeoutMs: 1500, platform: 'darwin' })

    const spawnCalls = []
    let ipcServer = null
    const fakeSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, env: opts.env })
      ipcServer = createServer((conn) => {
        conn.on('data', (buf) => {
          for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
            const req = JSON.parse(line)
            if (req.method === 'status') {
              conn.write(JSON.stringify({ id: req.id, ok: { running: true, core: legacyCoreExe } }) + '\n')
            } else {
              conn.write(JSON.stringify({ id: req.id, ok: {} }) + '\n')
            }
          }
        })
      })
      ipcServer.listen(opts.env.FURY_SOCKET)
      const proc = new EventEmitter()
      proc.pid = 51515
      proc.killed = false
      proc.exitCode = null
      proc.stdout = new EventEmitter()
      proc.stderr = new EventEmitter()
      proc.kill = () => {
        proc.killed = true
        proc.exitCode = 0
        proc.emit('exit', 0, 'SIGTERM')
      }
      return proc
    }

    const sidecar = createSidecarSupervisor({
      paths,
      configStore,
      ipcClient,
      spawnImpl: fakeSpawn,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [standaloneAgent],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
    })

    const mcpRegistrations = []
    const mcpBridge = createMcpBridge({
      paths,
      configStore,
      platform: 'darwin',
      home: dir,
      standaloneCandidates: [standaloneAgent],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
      getMcpManager: () => ({
        register: (name, cfg) => {
          mcpRegistrations.push({ name, cfg })
          return () => {}
        },
        list: () => [{ name: 'omnimux-social-browser', status: 'connected' }],
      }),
      getToolsService: () => ({ definitions: () => [] }),
    })

    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient,
      installer: {
        getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }),
        installAgent: async () => ({ ok: true }),
        installCore: async () => ({ ok: true }),
        reuseStandalone: async () => ({ ok: true, agentPath: standaloneAgent }),
      },
      sidecar,
      mcpBridge,
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [standaloneAgent],
      legacyAgentCandidates: [],
      standaloneCoreRoots: [],
    })

    try {
      // Single-flight concurrent ensureReady starts sidecar once & injects FURY_CORE
      const [r1, r2] = await Promise.all([
        driver.ensureReady({ autoInstall: false }),
        driver.ensureReady({ autoInstall: false }),
      ])
      assert.equal(r1.ok, true)
      assert.equal(r1.ready, true)
      assert.equal(r2.ready, true)
      assert.equal(spawnCalls.length, 1)
      assert.equal(spawnCalls[0].cmd, standaloneAgent)
      assert.equal(spawnCalls[0].env.FURY_CORE, legacyCoreExe)
      assert.equal(spawnCalls[0].env.FURY_HOME, dataDir)
      assert.equal(mcpRegistrations.length, 1)
      assert.equal(mcpRegistrations[0].cfg.env.FURY_CORE, legacyCoreExe)

      // Manual stop marks userStopped: true; passive ensureReady skips rather than overriding user intent
      await driver.stopSidecar()
      await new Promise((r) => (ipcServer ? ipcServer.close(r) : r()))
      ipcServer = null
      const ovAfterStop = await driver.getRuntimeStatus()
      assert.equal(ovAfterStop.sidecar.userStopped, true)

      const passiveAfterStop = await driver.ensureReady({ autoInstall: false })
      assert.equal(passiveAfterStop.skipped, true)
      assert.equal(passiveAfterStop.reason, 'user-stopped')
      assert.equal(spawnCalls.length, 1)

      // Explicit force: true clears userStopped and restarts cleanly
      const forced = await driver.ensureReady({ autoInstall: false, force: true })
      assert.equal(forced.ready, true)
      assert.equal(forced.sidecar.userStopped, false)
      assert.equal(spawnCalls.length, 2)
    } finally {
      await driver.dispose()
      if (ipcServer) await new Promise((r) => ipcServer.close(r))
    }
  })

  it('runs fresh-machine autoInstall pipeline (installAgent -> start -> installCore) and launchProfile on-demand recovery', async () => {
    const dir = await makeDir()
    const paths = makeTestPaths(dir, 'soc2.sock')
    const { dataDir, managedAgentPath: managedAgent } = paths
    await mkdir(join(dir, 'sock'), { recursive: true, mode: 0o700 })
    const configStore = createConfigStore({ configFile: paths.configFile })
    const events = []
    let agentInstalled = false
    let coreInstalled = false
    let sidecarRunning = false

    const ipcClient = {
      async call(method) {
        events.push(`ipc:${method}`)
        if (method === 'status') return { running: true, core: coreInstalled ? join(dataDir, 'core.bundle/PiBrowse.app/Contents/MacOS/PiBrowse') : null }
        if (method === 'profile.launch') {
          if (!coreInstalled) throw new Error('no core binary found')
          return { pid: 888, ws_endpoint: 'ws://127.0.0.1:9229/devtools/browser/abc' }
        }
        return {}
      },
    }
    const sidecar = {
      getStatus: () => ({ state: sidecarRunning ? 'running' : 'stopped', running: sidecarRunning, userStopped: false }),
      start: async () => {
        if (!agentInstalled) {
          const err = new Error('not installed')
          err.code = 'agent-not-installed'
          throw err
        }
        events.push('sidecar:start')
        sidecarRunning = true
        return { state: 'running', running: true, userStopped: false }
      },
      restart: async () => {
        events.push('sidecar:restart')
        return { state: 'running', running: true, userStopped: false }
      },
      stop: async () => { sidecarRunning = false; return { state: 'stopped', running: false, userStopped: true } },
      dispose: async () => { sidecarRunning = false },
    }
    const installer = {
      getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }),
      installAgent: async () => {
        events.push('install:agent')
        await createFakeExecutable(managedAgent)
        agentInstalled = true
        return { ok: true, path: managedAgent, probe: { ok: true, gatekeeperBlocked: false } }
      },
      installCore: async () => {
        events.push('install:core')
        await createFakeCoreBundle(join(dataDir, 'core.bundle'))
        coreInstalled = true
        return { ok: true }
      },
      reuseStandalone: async () => ({ ok: true }),
      cancelInstall: () => ({ ok: true }),
      clearCache: async () => ({ ok: true }),
    }
    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient,
      installer,
      sidecar,
      mcpBridge: { sync: async () => ({ registered: true }), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      legacyCoreRoots: [],
      standaloneCoreRoots: [],
    })

    // Passive probe reports exact missing list cleanly
    const passive = await driver.ensureReady({ autoInstall: false })
    assert.equal(passive.ready, false)
    assert.equal(passive.needsInstall, true)
    assert.deepEqual(passive.missing, ['agent', 'core'])

    // Direct launchProfile recovers missing agent + core automatically and launches profile
    const launched = await driver.launchProfile({ id: 'prof_1' })
    assert.equal(launched.ok, true)
    assert.equal(launched.launch.pid, 888)
    assert.deepEqual(events.filter((e) => !e.startsWith('ipc:status')), [
      'install:agent',
      'sidecar:start',
      'install:core',
      'ipc:profile.launch',
    ])
  })

  it('coalesces concurrent passive + autoInstall ensureReady upgrades without duplicate installs', async () => {
    const dir = await makeDir()
    const paths = makeTestPaths(dir, 'soc3.sock')
    const { dataDir, managedAgentPath: managedAgent } = paths
    await mkdir(join(dir, 'sock'), { recursive: true, mode: 0o700 })
    const configStore = createConfigStore({ configFile: paths.configFile })
    let installAgentCalls = 0
    let installCoreCalls = 0
    let sidecarRunning = false
    let coreInstalled = false

    const ipcClient = {
      async call(method) {
        if (method === 'status') return { running: true, core: coreInstalled ? join(dataDir, 'core.bundle/PiBrowse.app/Contents/MacOS/PiBrowse') : null }
        return {}
      },
    }
    const sidecar = {
      getStatus: () => ({ state: sidecarRunning ? 'running' : 'stopped', running: sidecarRunning, userStopped: false }),
      start: async () => {
        sidecarRunning = true
        return { state: 'running', running: true, userStopped: false }
      },
      restart: async () => ({ state: 'running', running: true, userStopped: false }),
      stop: async () => { sidecarRunning = false; return { state: 'stopped', running: false, userStopped: true } },
      dispose: async () => { sidecarRunning = false },
    }
    const installer = {
      getStatus: () => ({ agent: { status: 'idle' }, core: { status: 'idle' } }),
      installAgent: async () => {
        installAgentCalls += 1
        await new Promise((r) => setTimeout(r, 15))
        await createFakeExecutable(managedAgent)
        return { ok: true, path: managedAgent, probe: { ok: true, gatekeeperBlocked: false } }
      },
      installCore: async () => {
        installCoreCalls += 1
        await new Promise((r) => setTimeout(r, 15))
        await createFakeCoreBundle(join(dataDir, 'core.bundle'))
        coreInstalled = true
        return { ok: true }
      },
      reuseStandalone: async () => ({ ok: true }),
      cancelInstall: () => ({ ok: true }),
      clearCache: async () => ({ ok: true }),
    }
    const driver = createPiBrowseDriver({
      paths,
      configStore,
      ipcClient,
      installer,
      sidecar,
      mcpBridge: { sync: async () => ({ registered: true }), reconnect: async () => ({}), probe: async () => ({}), getStatus: () => ({}), dispose: () => {} },
      platform: 'darwin',
      arch: 'arm64',
      home: dir,
      standaloneCandidates: [],
      legacyAgentCandidates: [],
      legacyCoreRoots: [],
      standaloneCoreRoots: [],
    })

    const [passiveRes, autoRes1, autoRes2] = await Promise.all([
      driver.ensureReady({ autoInstall: false }),
      driver.ensureReady({ autoInstall: true }),
      driver.ensureReady({ autoInstall: true }),
    ])
    assert.equal(passiveRes.ready, false)
    assert.equal(passiveRes.needsInstall, true)
    assert.equal(autoRes1.ready, true)
    assert.equal(autoRes2.ready, true)
    assert.equal(installAgentCalls, 1)
    assert.equal(installCoreCalls, 1)
  })
})

describe('DSH social MCP registry', () => {
  const prefix = 'mcp__omnimux-social-browser__'

  it('reads the current DSH root on every status request and counts only this server', () => {
    fc.assert(fc.property(fc.array(fc.boolean(), { maxLength: 40 }), membership => {
      const definitions = membership.map((mounted, i) => ({
        name: (mounted ? prefix : 'mcp__omnimux-social-browser-other__') + 'fixture_' + i,
      }))
      const tools = { current: definitions, getAll() { return this.current }, definitions: () => [] }
      const bridge = createMcpBridge({ getToolsService: () => tools })
      const expected = definitions.filter((_, i) => membership[i]).map(tool => tool.name)
      const status = bridge.getStatus()
      assert.deepEqual(status.registeredTools, expected)
      assert.equal(status.liveToolsCount, expected.length)
      assert.equal(status.mountedToolsCount, expected.length)
      tools.current = []
      assert.deepEqual(bridge.getStatus().registeredTools, [])
    }), { seed: 845, numRuns: 50 })
  })

  it('preserves older registry readers when getAll is absent', () => {
    for (const reader of ['definitions', 'schemas', 'list']) {
      const tools = { [reader]: () => [prefix + 'a', { name: prefix + 'b' }, 'unrelated'] }
      assert.deepEqual(createMcpBridge({ getToolsService: () => tools }).getStatus().registeredTools,
        [prefix + 'a', prefix + 'b'])
    }
  })

  it('exposes a temporarily unavailable root without breaking registration or caching an empty result', () => {
    const tools = { getAll() { throw new Error('Tool registry is loading') } }
    const bridge = createMcpBridge({ getToolsService: () => tools })
    bridge.handleManagerStatusEvent('omnimux-social-browser', { state: 'connected' })
    const unavailable = bridge.getStatus()
    assert.equal(unavailable.state, 'unavailable')
    assert.match(unavailable.error, /registry/i)
    tools.getAll = () => [{ name: prefix + 'restored' }]
    const recovered = bridge.getStatus()
    assert.equal(recovered.state, 'connected')
    assert.equal(recovered.error, null)
    assert.equal(recovered.liveToolsCount, 1)
  })
})
