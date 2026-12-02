import { execFile as execFileCb } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { PINNED_UPSTREAM } from '../constants.js'
import { SocialError } from '../errors.js'
import { getPlatformInfo, pathAccessible, probeStandaloneAgent, validateAgentBinaryFile } from './platform.js'

const defaultExecFile = promisify(execFileCb)
let partSeq = 0

function sanitizeAssetFilename(name) {
  const base = basename(String(name || '').trim())
  if (!base || base === '.' || base === '..' || !/^[A-Za-z0-9._-]+$/.test(base)) {
    throw new SocialError('invalid-input', `Unsafe asset filename "${String(name || '')}"`)
  }
  return base
}

/**
 * Parse the first mounted volume mount-point from `hdiutil attach -plist` XML output.
 */
export function parseHdiutilMountPoint(plistXml) {
  if (typeof plistXml !== 'string') return null
  const match = /<key>mount-point<\/key>\s*<string>([^<]+)<\/string>/i.exec(plistXml)
  return match ? match[1].trim() : null
}

/**
 * Stream a remote URL to disk while computing SHA-256 on the fly.
 * Requires strict 64-hex expected SHA-256 digest and deletes temp files on error/cancel.
 */
export async function downloadAndVerifyFile(opts) {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    throw new SocialError('install-failed', 'Global fetch is unavailable in this Node runtime')
  }
  await mkdir(dirname(opts.destPath), { recursive: true, mode: 0o700 })
  const partPath = `${opts.destPath}.part.${process.pid}.${Date.now()}.${++partSeq}`
  const expected = String(opts.expectedSha256 || '').trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    throw new SocialError('invalid-input', 'A 64-character SHA-256 digest is required for verified downloads')
  }

  try {
    if (opts.signal?.aborted) {
      throw new SocialError('download-cancelled', 'Download cancelled')
    }
    const response = await fetchImpl(opts.url, {
      redirect: 'follow',
      ...(opts.signal ? { signal: opts.signal } : {}),
    })
    if (!response.ok || !response.body) {
      throw new SocialError('install-failed', `Download failed with HTTP ${response.status} from ${opts.url}`, {
        status: response.status,
      })
    }
    const contentLengthHeader = response.headers?.get?.('content-length')
    const totalBytes =
      contentLengthHeader && Number.isFinite(Number(contentLengthHeader)) ? Number(contentLengthHeader) : null

    const hash = createHash('sha256')
    const writer = createWriteStream(partPath, { mode: 0o600 })
    let downloadedBytes = 0

    try {
      for await (const chunk of response.body) {
        if (opts.signal?.aborted) {
          throw new SocialError('download-cancelled', 'Download cancelled')
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        hash.update(buf)
        downloadedBytes += buf.length
        if (!writer.write(buf)) {
          await new Promise((resolve, reject) => {
            const onDrain = () => {
              writer.off('error', onError)
              resolve()
            }
            const onError = (writeErr) => {
              writer.off('drain', onDrain)
              reject(writeErr)
            }
            writer.once('drain', onDrain)
            writer.once('error', onError)
          })
        }
        opts.onProgress?.({
          downloadedBytes,
          totalBytes,
          percent: totalBytes && totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null,
        })
      }

      await new Promise((resolve, reject) => {
        writer.once('error', reject)
        writer.end(resolve)
      })
    } catch (streamErr) {
      writer.destroy()
      throw streamErr
    }

    const actualSha256 = hash.digest('hex').toLowerCase()
    if (actualSha256 !== expected) {
      throw new SocialError(
        'checksum-mismatch',
        `SHA-256 verification failed for ${opts.url}: expected ${expected}, got ${actualSha256}`,
        { expected, actual: actualSha256 },
      )
    }

    if (opts.signal?.aborted) {
      throw new SocialError('download-cancelled', 'Download cancelled')
    }

    await rename(partPath, opts.destPath)
    if (opts.signal?.aborted) {
      await rm(opts.destPath, { force: true }).catch((rmErr) => {
        console.debug('omnimux-social: aborted destPath cleanup warning', rmErr?.message)
      })
      throw new SocialError('download-cancelled', 'Download cancelled')
    }
    return {
      path: opts.destPath,
      sha256: actualSha256,
      sizeBytes: downloadedBytes,
    }
  } catch (err) {
    await rm(partPath, { force: true }).catch((rmErr) => {
      console.debug('omnimux-social: partPath cleanup warning', rmErr?.message)
    })
    if (opts.signal?.aborted || (err && typeof err === 'object' && err.name === 'AbortError')) {
      throw err instanceof SocialError && err.code === 'download-cancelled'
        ? err
        : new SocialError('download-cancelled', 'Download cancelled')
    }
    throw err
  }
}

/**
 * Create isolated `fury-agent` + Chromium 157 Core installer manager.
 */
export function createInstaller(opts) {
  const execFile =
    typeof opts.execFileImpl === 'function'
      ? (file, args, execOpts) => {
          if (opts.execFileImpl.length >= 4) {
            return new Promise((resolve, reject) => {
              opts.execFileImpl(file, args, execOpts, (err, stdout, stderr) => {
                if (err) reject(err)
                else resolve({ stdout, stderr })
              })
            })
          }
          return opts.execFileImpl(file, args, execOpts)
        }
      : defaultExecFile
  const downloadFile = opts.downloadFileImpl ?? downloadAndVerifyFile

  const state = {
    agent: { status: 'idle', progress: null, error: null, updatedAt: null },
    core: { status: 'idle', progress: null, error: null, updatedAt: null },
  }
  let agentInFlight = null
  let coreInFlight = null
  let agentAbortController = null
  let coreAbortController = null
  let agentRunToken = 0
  let coreRunToken = 0
  let activeAgentToken = null
  let activeCoreToken = null

  function getStatus() {
    return {
      agent: { ...state.agent },
      core: { ...state.core },
    }
  }

  async function probeAgentBinary(binaryPath) {
    const check = await validateAgentBinaryFile(binaryPath, opts.platform ?? process.platform)
    if (!check.ok) {
      return {
        ok: false,
        code: 'agent-not-installed',
        gatekeeperBlocked: false,
        message: check.reason || `fury-agent binary invalid at ${binaryPath}`,
      }
    }
    try {
      const env = { ...process.env }
      delete env.FURY_API_PORT
      delete env.FURY_API_TOKEN
      env.FURY_HOME = opts.paths.dataDir
      env.FURY_SOCKET = opts.paths.socketPath
      const { stdout, stderr } = await execFile(binaryPath, ['--help'], { timeout: 5000, env })
      const text = `${stdout || ''}\n${stderr || ''}`.trim()
      return { ok: true, code: null, gatekeeperBlocked: false, helpPreview: text.slice(0, 240) }
    } catch (err) {
      const signal = err && typeof err === 'object' && 'signal' in err ? String(err.signal || '') : ''
      const errno = err && typeof err === 'object' && 'code' in err ? String(err.code || '') : ''
      const msg = err instanceof Error ? err.message : String(err)
      opts.logger?.warn?.('omnimux-social: fury-agent probe failed', { binaryPath, signal, errno, message: msg })
      const isGatekeeper =
        (opts.platform ?? process.platform) === 'darwin' &&
        (signal === 'SIGKILL' || /killed|quarantine|code signature|damaged|operation not permitted/i.test(msg))
      if (isGatekeeper) {
        return {
          ok: false,
          code: 'gatekeeper-blocked',
          gatekeeperBlocked: true,
          message:
            'macOS 阻止运行未公证的 fury-agent 预览版程序。请在「系统设置 -> 隐私与安全性」点击「仍要允许」后重试。',
        }
      }
      return {
        ok: false,
        code: errno === 'EACCES' ? 'gatekeeper-blocked' : 'install-failed',
        gatekeeperBlocked: errno === 'EACCES',
        message: `Failed to execute fury-agent: ${msg}`,
      }
    }
  }

  async function extractAgentFromDmg(dmgPath, relativeAgentPath, destAgentPath) {
    let mountPoint = null
    try {
      const { stdout } = await execFile('hdiutil', ['attach', '-nobrowse', '-readonly', '-plist', dmgPath])
      mountPoint = parseHdiutilMountPoint(stdout)
      if (!mountPoint) {
        throw new SocialError('install-failed', 'hdiutil attach did not return a mount-point')
      }
      const sourceAgent = join(mountPoint, relativeAgentPath)
      if (!(await pathAccessible(sourceAgent))) {
        throw new SocialError('install-failed', `Expected binary "${relativeAgentPath}" missing inside mounted DMG`)
      }
      await mkdir(dirname(destAgentPath), { recursive: true, mode: 0o700 })
      const tmpDest = `${destAgentPath}.tmp.${process.pid}`
      try {
        await copyFile(sourceAgent, tmpDest)
        await chmod(tmpDest, 0o755)
        await rename(tmpDest, destAgentPath)
      } catch (copyErr) {
        await rm(tmpDest, { force: true }).catch((rmErr) => {
          opts.logger?.warn?.('omnimux-social: tmpDest cleanup warning', { error: rmErr?.message })
        })
        throw copyErr
      }
      return destAgentPath
    } finally {
      if (mountPoint) {
        await execFile('hdiutil', ['detach', mountPoint, '-quiet']).catch(async () => {
          await execFile('hdiutil', ['detach', mountPoint, '-force', '-quiet']).catch((detachErr) => {
            opts.logger?.warn?.('omnimux-social: failed detaching dmg mount point', {
              mountPoint,
              error: detachErr instanceof Error ? detachErr.message : String(detachErr),
            })
          })
        })
      }
    }
  }

  async function installAgent() {
    if (agentInFlight) return agentInFlight
    const info = getPlatformInfo({ platform: opts.platform, arch: opts.arch })
    if (!info.prebuiltSupported) {
      throw new SocialError('unsupported-platform', info.unsupportedGuidance)
    }
    const asset = PINNED_UPSTREAM.assets[info.targetKey].dmg
    const safeName = sanitizeAssetFilename(asset.filename)
    const abortController = new AbortController()
    agentAbortController = abortController
    const abortSignal = abortController.signal
    const runToken = ++agentRunToken
    const dmgPath = join(opts.paths.downloadsDir, `run-${runToken}-${process.pid}-${safeName}`)
    activeAgentToken = runToken

    agentInFlight = (async () => {
      state.agent = {
        status: 'downloading',
        progress: { downloadedBytes: 0, totalBytes: asset.sizeBytes, percent: 0 },
        error: null,
        updatedAt: Date.now(),
      }
      try {
        const verified = await downloadFile({
          url: asset.url,
          destPath: dmgPath,
          expectedSha256: asset.sha256,
          fetchImpl: opts.fetchImpl,
          signal: abortSignal,
          onProgress: (progress) => {
            if (!abortSignal.aborted && agentAbortController === abortController && activeAgentToken === runToken) {
              state.agent = { status: 'downloading', progress, error: null, updatedAt: Date.now() }
            }
          },
        })
        if (abortSignal.aborted || agentAbortController !== abortController || activeAgentToken !== runToken) {
          if (verified?.path) {
            await rm(verified.path, { force: true }).catch((rmErr) => {
              opts.logger?.warn?.('omnimux-social: aborted agent dmg cleanup warning', { error: rmErr?.message })
            })
          }
          throw new SocialError('download-cancelled', 'Download cancelled')
        }
        agentAbortController = null
        state.agent = {
          status: 'extracting',
          progress: { downloadedBytes: verified.sizeBytes, totalBytes: verified.sizeBytes, percent: 100 },
          error: null,
          updatedAt: Date.now(),
        }
        try {
          await extractAgentFromDmg(verified.path, asset.appRelativeAgentPath, opts.paths.managedAgentPath)
        } finally {
          await rm(verified.path, { force: true }).catch((rmErr) => {
            opts.logger?.warn?.('omnimux-social: agent dmg cleanup warning', { error: rmErr?.message })
          })
        }
        const probe = await probeAgentBinary(opts.paths.managedAgentPath)
        if (activeAgentToken === runToken) {
          state.agent = {
            status: probe.ok ? 'installed' : 'needs-authorization',
            progress: { downloadedBytes: verified.sizeBytes, totalBytes: verified.sizeBytes, percent: 100 },
            error: probe.ok ? null : probe.message,
            updatedAt: Date.now(),
          }
        }
        return { ok: true, path: opts.paths.managedAgentPath, sha256: verified.sha256, probe }
      } catch (err) {
        if (activeAgentToken === runToken) {
          if ((err instanceof SocialError && err.code === 'download-cancelled') || err?.name === 'AbortError') {
            state.agent = { status: 'idle', progress: null, error: null, updatedAt: Date.now() }
          } else {
            state.agent = {
              status: 'error',
              progress: state.agent.progress,
              error: err instanceof Error ? err.message : String(err),
              updatedAt: Date.now(),
            }
          }
        }
        throw err
      } finally {
        if (agentAbortController === abortController) agentAbortController = null
        if (activeAgentToken === runToken) {
          activeAgentToken = null
          agentInFlight = null
        }
      }
    })()

    return agentInFlight
  }

  function installCore({ agentBinaryPath } = {}) {
    if (coreInFlight) return coreInFlight
    const info = getPlatformInfo({ platform: opts.platform, arch: opts.arch })
    if (!info.prebuiltSupported) {
      return Promise.reject(new SocialError('unsupported-platform', info.unsupportedGuidance))
    }
    if (!agentBinaryPath) {
      return Promise.reject(new SocialError('agent-not-installed', 'Install or configure fury-agent before installing Chromium Core'))
    }
    const asset = PINNED_UPSTREAM.assets[info.targetKey].core
    const safeName = sanitizeAssetFilename(asset.filename)

    state.core = {
      status: 'downloading',
      progress: { downloadedBytes: 0, totalBytes: asset.sizeBytes, percent: 0 },
      error: null,
      updatedAt: Date.now(),
    }
    const abortController = new AbortController()
    coreAbortController = abortController
    const abortSignal = abortController.signal
    const runToken = ++coreRunToken
    const archivePath = join(opts.paths.downloadsDir, `run-${runToken}-${process.pid}-${safeName}`)
    activeCoreToken = runToken

    coreInFlight = (async () => {
      try {
        if (abortSignal.aborted || coreAbortController !== abortController || activeCoreToken !== runToken) {
          throw new SocialError('download-cancelled', 'Download cancelled')
        }
        const agentCheck = await validateAgentBinaryFile(agentBinaryPath, opts.platform ?? process.platform)
        if (abortSignal.aborted || coreAbortController !== abortController || activeCoreToken !== runToken) {
          throw new SocialError('download-cancelled', 'Download cancelled')
        }
        if (!agentCheck.ok) {
          throw new SocialError('agent-not-installed', agentCheck.reason || 'Install or configure fury-agent before installing Chromium Core')
        }
        const verified = await downloadFile({
          url: asset.url,
          destPath: archivePath,
          expectedSha256: asset.sha256,
          fetchImpl: opts.fetchImpl,
          signal: abortSignal,
          onProgress: (progress) => {
            if (!abortSignal.aborted && coreAbortController === abortController && activeCoreToken === runToken) {
              state.core = { status: 'downloading', progress, error: null, updatedAt: Date.now() }
            }
          },
        })
        if (abortSignal.aborted || coreAbortController !== abortController || activeCoreToken !== runToken) {
          if (verified?.path) {
            await rm(verified.path, { force: true }).catch((rmErr) => {
              opts.logger?.warn?.('omnimux-social: aborted core archive cleanup warning', { error: rmErr?.message })
            })
          }
          throw new SocialError('download-cancelled', 'Download cancelled')
        }
        coreAbortController = null
        state.core = {
          status: 'extracting',
          progress: { downloadedBytes: verified.sizeBytes, totalBytes: verified.sizeBytes, percent: 100 },
          error: null,
          updatedAt: Date.now(),
        }
        const coreEnv = { ...process.env }
        delete coreEnv.FURY_API_PORT
        delete coreEnv.FURY_API_TOKEN
        coreEnv.FURY_HOME = opts.paths.dataDir
        coreEnv.FURY_SOCKET = opts.paths.socketPath
        try {
          await execFile(agentBinaryPath, ['install-core', verified.path], { env: coreEnv, timeout: 180_000 })
        } finally {
          await rm(verified.path, { force: true }).catch((rmErr) => {
            opts.logger?.warn?.('omnimux-social: core archive cleanup warning', { error: rmErr?.message })
          })
        }
        if (activeCoreToken === runToken) {
          state.core = {
            status: 'installed',
            progress: { downloadedBytes: verified.sizeBytes, totalBytes: verified.sizeBytes, percent: 100 },
            error: null,
            updatedAt: Date.now(),
          }
        }
        return { ok: true, sha256: verified.sha256, chromiumVersion: PINNED_UPSTREAM.chromiumVersion }
      } catch (err) {
        if (activeCoreToken === runToken) {
          if ((err instanceof SocialError && err.code === 'download-cancelled') || err?.name === 'AbortError') {
            state.core = { status: 'idle', progress: null, error: null, updatedAt: Date.now() }
          } else {
            state.core = {
              status: 'error',
              progress: state.core.progress,
              error: err instanceof Error ? err.message : String(err),
              updatedAt: Date.now(),
            }
          }
        }
        throw err
      } finally {
        if (coreAbortController === abortController) coreAbortController = null
        if (activeCoreToken === runToken) {
          activeCoreToken = null
          coreInFlight = null
        }
      }
    })()

    return coreInFlight
  }

  /**
   * Detect a standalone PiBrowse.app `fury-agent` binary without touching its data directory,
   * bypassing any stale configured `agentPath`, and record it in isolated social config.
   */
  async function reuseStandalone({ standaloneCandidates } = {}) {
    const standalone = await probeStandaloneAgent({ platform: opts.platform, standaloneCandidates })
    if (!standalone.found || !standalone.path) {
      throw new SocialError('not-found', '未检测到本机独立安装的 PiBrowse 应用')
    }
    await opts.configStore.update({ agentPath: standalone.path })
    return { ok: true, agentPath: standalone.path }
  }

  async function clearCache() {
    await rm(opts.paths.downloadsDir, { recursive: true, force: true })
    if (opts.paths.cacheDir) {
      await rm(opts.paths.cacheDir, { recursive: true, force: true })
      await mkdir(opts.paths.cacheDir, { recursive: true, mode: 0o700 })
    }
    await rm(join(opts.paths.dataDir, 'core.bundle'), { recursive: true, force: true })
    await rm(join(opts.paths.dataDir, 'core'), { recursive: true, force: true })
    await mkdir(opts.paths.downloadsDir, { recursive: true, mode: 0o700 })
    state.core = { status: 'idle', progress: null, error: null, updatedAt: Date.now() }
    return { ok: true, cleared: true, clearedDownloads: true, clearedCore: true }
  }

  function cancelInstall(target = 'all') {
    const cancelled = []
    if ((target === 'agent' || target === 'all') && state.agent.status === 'downloading' && agentAbortController) {
      agentAbortController.abort()
      agentAbortController = null
      activeAgentToken = null
      agentInFlight = null
      state.agent = { status: 'idle', progress: null, error: null, updatedAt: Date.now() }
      cancelled.push('agent')
    }
    if ((target === 'core' || target === 'all') && state.core.status === 'downloading' && coreAbortController) {
      coreAbortController.abort()
      coreAbortController = null
      activeCoreToken = null
      coreInFlight = null
      state.core = { status: 'idle', progress: null, error: null, updatedAt: Date.now() }
      cancelled.push('core')
    }
    return { ok: true, cancelled, installer: getStatus() }
  }

  return {
    getStatus,
    probeAgentBinary,
    extractAgentFromDmg,
    installAgent,
    installCore,
    reuseStandalone,
    cancelInstall,
    clearCache,
  }
}
