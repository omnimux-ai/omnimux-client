import { spawn as defaultSpawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { SocialError } from '../errors.js'
import {
  ensurePrivateSocketDir,
  ensureSocialDirs,
  hardenOwnedSocketPermissions,
  verifySocketTrust,
} from '../paths.js'
import { redactLogLine } from '../redact.js'
import { probeCoreInstallation, resolveAgentBinary } from './platform.js'

const MAX_LOG_LINES = 60

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Supervise out-of-process `fury-agent serve` sidecar over isolated
 * `FURY_HOME` and private `0o700`/`0o600` `FURY_SOCKET`.
 * Explicitly strips `FURY_API_PORT` and `FURY_API_TOKEN` so no TCP port is opened.
 */
export function createSidecarSupervisor(opts) {
  const spawn = opts.spawnImpl ?? defaultSpawn
  const platform = opts.platform ?? process.platform
  const startupTimeoutMs = opts.startupTimeoutMs ?? 12_000
  const shutdownTimeoutMs = opts.shutdownTimeoutMs ?? 2_500

  let child = null
  let adopted = false
  let generation = 0
  let state = 'stopped'
  let userStopped = false
  let pid = null
  let binaryPath = null
  let startedAt = null
  let lastError = null
  let lastExitCode = null
  let lastExitSignal = null
  const logs = []
  let lifecycleQueue = Promise.resolve()

  function pushLog(stream, rawText) {
    const lines = String(rawText || '').split(/\r?\n/)
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      logs.push({ ts: new Date().toISOString(), stream, message: redactLogLine(trimmed) })
      if (logs.length > MAX_LOG_LINES) logs.shift()
    }
  }

  function buildSpawnEnv(resolvedCorePath) {
    const env = { ...process.env }
    delete env.FURY_API_PORT
    delete env.FURY_API_TOKEN
    env.FURY_HOME = opts.paths.dataDir
    env.FURY_SOCKET = opts.paths.socketPath
    if (resolvedCorePath) {
      env.FURY_CORE = resolvedCorePath
    } else {
      delete env.FURY_CORE
    }
    return env
  }

  function getStatus() {
    return {
      state,
      running: state === 'running',
      adopted,
      generation,
      userStopped,
      pid,
      binaryPath,
      agentPath: binaryPath,
      socketPath: opts.paths.socketPath,
      dataDir: opts.paths.dataDir,
      startedAt,
      lastError,
      lastExitCode,
      lastExitSignal,
      recentLogs: logs.slice(-20),
    }
  }

  function notifyChange() {
    opts.onStateChange?.(getStatus())
  }

  function markOffline(reason = 'fury-agent sidecar is not running', { expectedGeneration } = {}) {
    if (state !== 'running') return false
    if (expectedGeneration !== undefined && expectedGeneration !== generation) return false
    const staleProc = child && child.exitCode == null && !child.killed && !adopted ? child : null
    child = null
    pid = null
    adopted = false
    generation += 1
    state = 'stopped'
    lastError = reason
    if (staleProc) {
      try {
        staleProc.kill('SIGTERM')
      } catch (killErr) {
        opts.logger?.warn?.('omnimux-social: failed killing unresponsive sidecar during markOffline', {
          error: killErr instanceof Error ? killErr.message : String(killErr),
        })
      }
    }
    notifyChange()
    return true
  }

  async function removeStaleSocket() {
    if (platform === 'win32') return
    const trust = await verifySocketTrust(opts.paths.socketPath, {
      platform,
      uid: opts.uid,
      allowMissingDir: true,
      lstatImpl: opts.lstatImpl,
    })
    if (!trust.exists) return
    await rm(opts.paths.socketPath, { force: true }).catch((err) => {
      opts.logger?.warn?.('omnimux-social: failed removing stale socket', { error: err?.message })
    })
  }

  function enqueue(fn) {
    const next = lifecycleQueue.then(fn, fn)
    lifecycleQueue = next.catch((err) => {
      opts.logger?.warn?.('omnimux-social: sidecar queue warning', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
    return next
  }

  async function waitUntilReady(proc) {
    const deadline = Date.now() + startupTimeoutMs
    let exitedEarly = null
    const onEarlyExit = (code, signal) => {
      exitedEarly = { code, signal }
    }
    proc.once('exit', onEarlyExit)
    try {
      while (Date.now() < deadline) {
        if (exitedEarly) {
          const isGatekeeper =
            platform === 'darwin' &&
            (exitedEarly.signal === 'SIGKILL' || logs.some((l) => /quarantine|signature|not permitted/i.test(l.message)))
          throw new SocialError(
            isGatekeeper ? 'gatekeeper-blocked' : 'sidecar-offline',
            isGatekeeper
              ? 'fury-agent 被 macOS Gatekeeper 终止（SIGKILL），请在系统设置允许后重试。'
              : `fury-agent exited before becoming ready (code=${exitedEarly.code}, signal=${exitedEarly.signal})`,
            exitedEarly,
          )
        }
        if (platform !== 'win32') {
          await hardenOwnedSocketPermissions(opts.paths.socketPath, {
            platform,
            uid: opts.uid,
            lstatImpl: opts.lstatImpl,
          }).catch((err) => {
            opts.logger?.warn?.('omnimux-social: socket harden warning during readiness wait', {
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
        const pingRes = await opts.ipcClient.ping(500)
        if (pingRes.ok) {
          return pingRes.info
        }
        if (pingRes.code === 'insecure-socket') {
          throw new SocialError('insecure-socket', pingRes.message || 'IPC socket failed trust verification')
        }
        await sleep(100)
      }
      throw new SocialError(
        'ipc-timeout',
        `fury-agent sidecar did not respond on ${opts.paths.socketPath} within ${startupTimeoutMs}ms`,
      )
    } finally {
      proc.off('exit', onEarlyExit)
    }
  }

  function start() {
    return enqueue(async () => {
      userStopped = false
      const aliveChild = child && child.exitCode == null && !child.killed
      if (state === 'running' && aliveChild && !adopted) {
        const alive = await opts.ipcClient.ping(1000)
        if (alive.ok) return getStatus()
        const staleProc = child
        child = null
        pid = null
        adopted = false
        generation += 1
        try {
          staleProc.kill('SIGTERM')
        } catch (killErr) {
          opts.logger?.warn?.('omnimux-social: failed killing unresponsive sidecar', {
            error: killErr instanceof Error ? killErr.message : String(killErr),
          })
        }
      }

      await ensurePrivateSocketDir(opts.paths.socketPath, { platform, uid: opts.uid, lstatImpl: opts.lstatImpl })
      const socketState = await verifySocketTrust(opts.paths.socketPath, {
        platform,
        uid: opts.uid,
        lstatImpl: opts.lstatImpl,
      })

      if (platform === 'win32' || socketState.exists) {
        const existingPing = await opts.ipcClient.ping(600)
        if (existingPing.ok) {
          const config = await opts.configStore.load()
          const resolved = await resolveAgentBinary({
            paths: opts.paths,
            config,
            platform,
            standaloneCandidates: opts.standaloneCandidates,
            legacyAgentCandidates: opts.legacyAgentCandidates,
            uid: opts.uid,
          })
          const alreadyAdopted = state === 'running' && adopted
          adopted = true
          if (!alreadyAdopted) generation += 1
          binaryPath = resolved.path
          state = 'running'
          userStopped = false
          lastError = null
          startedAt = startedAt || new Date().toISOString()
          notifyChange()
          return getStatus()
        }
      }

      adopted = false
      const config = await opts.configStore.load()
      const resolved = await resolveAgentBinary({
        paths: opts.paths,
        config,
        platform,
        standaloneCandidates: opts.standaloneCandidates,
        legacyAgentCandidates: opts.legacyAgentCandidates,
        uid: opts.uid,
      })
      if (!resolved.installed || !resolved.path) {
        child = null
        pid = null
        generation += 1
        state = 'stopped'
        lastError = '未找到可执行的 fury-agent，请先在「运行环境」安装或指定路径'
        notifyChange()
        throw new SocialError('agent-not-installed', lastError)
      }

      await ensureSocialDirs(opts.paths, { platform, uid: opts.uid, lstatImpl: opts.lstatImpl })
      await removeStaleSocket()

      generation += 1
      state = 'starting'
      lastError = null
      lastExitCode = null
      lastExitSignal = null
      binaryPath = resolved.path
      notifyChange()

      const coreProbe = await probeCoreInstallation({
        dataDir: opts.paths.dataDir,
        dshHome: opts.paths.dshHome,
        corePath: config.corePath,
        platform,
        home: opts.home ?? opts.paths.home,
        legacyCoreRoots: opts.legacyCoreRoots,
        standaloneCoreRoots: opts.standaloneCoreRoots,
      })
      const resolvedCorePath = coreProbe.installed && coreProbe.source !== 'managed' ? coreProbe.path : null
      const env = buildSpawnEnv(resolvedCorePath)
      const proc = spawn(resolved.path, ['serve'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })

      child = proc
      pid = proc.pid ?? null

      proc.stdout?.on('data', (chunk) => pushLog('stdout', chunk))
      proc.stderr?.on('data', (chunk) => {
        pushLog('stderr', chunk)
        const msg = redactLogLine(String(chunk || '')).trim()
        if (msg) opts.logger?.warn?.('omnimux-social: fury-agent stderr', { msg })
      })
      proc.on('error', (err) => {
        const msg = redactLogLine(err instanceof Error ? err.message : String(err))
        pushLog('stderr', `spawn error: ${msg}`)
        lastError = msg
        opts.logger?.warn?.('omnimux-social: fury-agent process error', { error: msg })
      })
      proc.on('exit', (code, signal) => {
        lastExitCode = code
        lastExitSignal = signal
        if (child === proc) {
          child = null
          pid = null
          adopted = false
          generation += 1
          if (state !== 'stopping') {
            state = code === 0 ? 'stopped' : 'error'
            if (code !== 0) {
              lastError = `fury-agent exited unexpectedly (code=${code}, signal=${signal})`
            }
          } else {
            state = 'stopped'
          }
          notifyChange()
        }
      })

      try {
        await waitUntilReady(proc)
        if (platform !== 'win32') {
          await hardenOwnedSocketPermissions(opts.paths.socketPath, {
            platform,
            uid: opts.uid,
            lstatImpl: opts.lstatImpl,
          })
          await verifySocketTrust(opts.paths.socketPath, {
            platform,
            uid: opts.uid,
            lstatImpl: opts.lstatImpl,
          })
        }
        state = 'running'
        startedAt = new Date().toISOString()
        lastError = null
        notifyChange()
        return getStatus()
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        state = 'error'
        try {
          proc.kill('SIGTERM')
        } catch (killErr) {
          opts.logger?.warn?.('omnimux-social: failed killing unhealthy sidecar', {
            error: killErr instanceof Error ? killErr.message : String(killErr),
          })
        }
        notifyChange()
        throw err
      }
    })
  }

  function stop({ stopProfiles = true, force = false, markUserStopped = true } = {}) {
    return enqueue(async () => {
      if (markUserStopped !== false) {
        userStopped = true
      }
      state = 'stopping'
      notifyChange()

      if (stopProfiles) {
        try {
          const profiles = await opts.ipcClient.call('profiles.list', {}, { timeoutMs: 1500 })
          const profileArr = Array.isArray(profiles)
            ? profiles
            : profiles && typeof profiles === 'object' && Array.isArray(profiles.profiles)
              ? profiles.profiles
              : []
          const ids = profileArr.filter((p) => p && (p.running === true || p.status === 'running') && p.id).map((p) => p.id)
          for (const id of ids) {
            await opts.ipcClient.call('profile.stop', { id }, { timeoutMs: 2000 }).catch((err) => {
              opts.logger?.warn?.('omnimux-social: profile.stop failed during shutdown', { id, error: err?.message })
            })
          }
        } catch (err) {
          if (!(err instanceof SocialError && err.code === 'sidecar-offline')) {
            opts.logger?.warn?.('omnimux-social: failed stopping active profiles during shutdown', {
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      }

      await opts.ipcClient.call('agent.shutdown', {}, { timeoutMs: 1500 }).catch((err) => {
        if (!(err instanceof SocialError && err.code === 'sidecar-offline')) {
          opts.logger?.warn?.('omnimux-social: agent.shutdown warning', {
            error: err instanceof Error ? err.message : String(err),
          })
        }
      })

      const proc = child
      if (proc && proc.exitCode == null && !proc.killed) {
        // Attach exit listener BEFORE calling proc.kill(...) so synchronous exit emitters never stall.
        const exited = await new Promise((resolve) => {
          let done = false
          const onExit = () => {
            if (done) return
            done = true
            clearTimeout(timer)
            resolve(true)
          }
          const timer = setTimeout(() => {
            if (done) return
            done = true
            proc.off('exit', onExit)
            resolve(false)
          }, shutdownTimeoutMs)
          proc.once('exit', onExit)
          if (force) {
            try {
              proc.kill('SIGKILL')
            } catch {
              onExit()
            }
          } else {
            try {
              proc.kill('SIGTERM')
            } catch {
              onExit()
            }
          }
        })

        if (!exited && proc.exitCode == null && !proc.killed) {
          try {
            proc.kill('SIGKILL')
          } catch (err) {
            opts.logger?.warn?.('omnimux-social: SIGKILL failed', {
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
      }

      await removeStaleSocket().catch((err) => {
        opts.logger?.warn?.('omnimux-social: socket cleanup warning during stop', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
      child = null
      pid = null
      adopted = false
      generation += 1
      state = 'stopped'
      notifyChange()
      return getStatus()
    })
  }

  function ensureRunning() {
    const aliveChild = child && child.exitCode == null && !child.killed
    if (state === 'running' && aliveChild && !adopted) {
      return Promise.resolve(getStatus())
    }
    return start()
  }

  async function restart() {
    await stop({ stopProfiles: false, markUserStopped: false })
    return start()
  }

  async function dispose() {
    await stop({ stopProfiles: true, markUserStopped: false })
  }

  return {
    getStatus,
    ensureRunning,
    markOffline,
    start,
    stop,
    restart,
    dispose,
  }
}
