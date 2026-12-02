import { spawn } from 'node:child_process'
import { chmod, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SocialError } from '../errors.js'
import { redactLogLine } from '../redact.js'
import { resolveAgentBinary, resolveCoreExecutable } from './platform.js'

/**
 * Out-of-process Sidecar supervisor for fury-agent over 0o600 Unix domain socket.
 */
export function createSidecarSupervisor({
  paths,
  configStore,
  ipcClient,
  spawnImpl = spawn,
  platform = process.platform,
  startupTimeoutMs = 10_000,
  shutdownTimeoutMs = 3_000,
  standaloneCandidates,
  logger,
}) {
  let child = null
  let state = 'stopped'
  let lastError = null
  let startedAt = null
  let resolvedPath = null

  function getStatus() {
    return {
      running: state === 'running' || (Boolean(child) && !child.killed),
      state,
      pid: child?.pid ?? null,
      socketPath: paths.socketPath,
      agentPath: resolvedPath,
      startedAt,
      lastError,
    }
  }

  async function waitForReady(deadline) {
    while (Date.now() < deadline) {
      if (state === 'error' || !child) {
        throw new SocialError('runtime-unavailable', lastError || 'fury-agent sidecar exited before becoming ready')
      }
      const ping = await ipcClient.ping(500)
      if (ping.ok) {
        if (platform !== 'win32') {
          await chmod(paths.socketPath, 0o600).catch((err) => {
            logger?.warn?.('omnimux-social: failed tightening socket permissions', { error: err?.message })
          })
        }
        return ping.status
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    throw new SocialError('runtime-unavailable', `fury-agent sidecar did not answer within ${startupTimeoutMs}ms`)
  }

  async function start() {
    if (state === 'running' && child && !child.killed) {
      return getStatus()
    }
    const existingPing = await ipcClient.ping(400)
    if (existingPing.ok && !child) {
      state = 'running'
      lastError = null
      return getStatus()
    }

    const config = await configStore.load()
    const agent = await resolveAgentBinary({
      paths,
      config,
      platform,
      standaloneCandidates,
    })
    if (!agent.installed || !agent.path) {
      state = 'stopped'
      lastError = '未找到可执行的 fury-agent，请先在「运行环境」安装或指定路径'
      throw new SocialError('runtime-unavailable', lastError)
    }

    await mkdir(paths.dataDir, { recursive: true, mode: 0o700 })
    if (platform !== 'win32') {
      await mkdir(dirname(paths.socketPath), { recursive: true, mode: 0o700 })
      await rm(paths.socketPath, { force: true }).catch((err) => {
        logger?.warn?.('omnimux-social: failed removing stale socket file', { error: err?.message })
      })
    }

    state = 'starting'
    lastError = null
    resolvedPath = agent.path

    const resolvedCorePath = config.corePath
      ? await resolveCoreExecutable(config.corePath, platform)
      : null
    const childEnv = {
      ...process.env,
      FURY_SOCKET: paths.socketPath,
      FURY_HOME: paths.dataDir,
    }
    if (resolvedCorePath) {
      childEnv.FURY_CORE = resolvedCorePath
    } else {
      delete childEnv.FURY_CORE
    }

    const proc = spawnImpl(agent.path, ['serve'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child = proc
    startedAt = new Date().toISOString()

    proc.stderr?.on('data', (chunk) => {
      const msg = redactLogLine(chunk.toString('utf8')).trim()
      if (msg) logger?.warn?.('omnimux-social: fury-agent stderr', { msg })
    })

    proc.once('error', (err) => {
      state = 'error'
      lastError = redactLogLine(err instanceof Error ? err.message : String(err))
      logger?.warn?.('omnimux-social: fury-agent process error', { error: lastError })
      if (child === proc) child = null
    })

    proc.once('exit', (code, signal) => {
      if (child === proc) child = null
      if (state !== 'stopping') {
        state = code === 0 ? 'stopped' : 'error'
        if (code !== 0) {
          lastError = `fury-agent exited with code=${code} signal=${signal || 'none'}`
        }
      } else {
        state = 'stopped'
      }
    })

    try {
      await waitForReady(Date.now() + startupTimeoutMs)
      state = 'running'
      lastError = null
      return getStatus()
    } catch (err) {
      await stop({ force: true }).catch((stopErr) => {
        logger?.warn?.('omnimux-social: failed cleaning sidecar after startup timeout', { error: stopErr?.message })
      })
      state = 'error'
      lastError = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  async function stop({ stopProfiles = false, force = false } = {}) {
    state = 'stopping'
    if (stopProfiles) {
      await ipcClient.call('profiles.stopAll', {}, { timeoutMs: 2_000 }).catch((err) => {
        logger?.warn?.('omnimux-social: profiles.stopAll failed during stop', { error: err?.message })
      })
    }
    const proc = child
    if (proc && !proc.killed) {
      proc.kill(force ? 'SIGKILL' : 'SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (!proc.killed) proc.kill('SIGKILL')
          resolve()
        }, shutdownTimeoutMs)
        proc.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    child = null
    state = 'stopped'
    return getStatus()
  }

  async function restart() {
    await stop({ stopProfiles: false })
    return start()
  }

  async function dispose() {
    return stop({ stopProfiles: true })
  }

  return {
    getStatus,
    start,
    stop,
    restart,
    dispose,
  }
}
