import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PINNED_UPSTREAM } from '../constants.js'
import { SocialError } from '../errors.js'
import { getPlatformInfo, resolveAgentBinary } from './platform.js'

function execFileAsync(cmd, args, execFileImpl = execFile) {
  return new Promise((resolve, reject) => {
    execFileImpl(cmd, args, { encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        reject(new SocialError('runtime-unavailable', `${cmd} failed: ${stderr || err.message}`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

async function computeFileSha256(filePath) {
  const { readFile } = await import('node:fs/promises')
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Verified runtime installer for pinned PiBrowse v0.5.5 prebuilt assets & Chromium Core.
 * Enforces SHA-256 verification before activating downloaded binaries.
 */
export function createInstaller({
  paths,
  configStore,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  execFileImpl = execFile,
  logger,
}) {
  const state = {
    agent: { status: 'idle', progress: null, error: null, updatedAt: null },
    core: { status: 'idle', progress: null, error: null, updatedAt: null },
  }
  const controllers = { agent: null, core: null }

  function setState(target, patch) {
    state[target] = {
      ...state[target],
      ...patch,
      updatedAt: new Date().toISOString(),
    }
  }

  function getStatus() {
    return {
      agent: { ...state.agent },
      core: { ...state.core },
    }
  }

  async function resolveReleaseAsset(assetNamePattern) {
    if (typeof fetchImpl !== 'function') {
      throw new SocialError('runtime-unavailable', 'Global fetch unavailable for release lookup')
    }
    const url = `https://api.github.com/repos/${PINNED_UPSTREAM.owner}/${PINNED_UPSTREAM.repoName}/releases/tags/${PINNED_UPSTREAM.releaseTag}`
    const res = await fetchImpl(url, { headers: { Accept: 'application/vnd.github+json' } })
    if (!res.ok) {
      throw new SocialError('runtime-unavailable', `Release metadata HTTP ${res.status}`)
    }
    const release = await res.json()
    const assets = Array.isArray(release?.assets) ? release.assets : []
    const asset = assets.find((item) => assetNamePattern.test(String(item?.name || '')))
    if (!asset?.browser_download_url) {
      throw new SocialError('runtime-unavailable', `No matching release asset in ${PINNED_UPSTREAM.releaseTag}`)
    }
    const digestRaw = typeof asset.digest === 'string' ? asset.digest : ''
    const sha256 = digestRaw.startsWith('sha256:') ? digestRaw.slice(7).toLowerCase() : null
    if (!sha256) {
      throw new SocialError('runtime-unavailable', `Release asset ${asset.name} is missing verifiable sha256 digest`)
    }
    return { name: asset.name, url: asset.browser_download_url, sha256 }
  }

  async function downloadVerifiedFile({ target, url, destFile, expectedSha256, controller }) {
    const res = await fetchImpl(url, { signal: controller.signal })
    if (!res.ok) {
      throw new SocialError('runtime-unavailable', `Download failed HTTP ${res.status}`)
    }
    const totalBytes = Number(res.headers?.get?.('content-length') || 0) || null
    let downloadedBytes = 0
    await mkdir(paths.cacheDir, { recursive: true, mode: 0o700 })

    const tmpDest = `${destFile}.${process.pid}.part`
    const out = createWriteStream(tmpDest, { mode: 0o600 })
    const hash = createHash('sha256')
    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          const buf = Buffer.from(value)
          hash.update(buf)
          out.write(buf)
          downloadedBytes += buf.length
          setState(target, {
            status: 'downloading',
            progress: {
              downloadedBytes,
              totalBytes,
              percent: totalBytes ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0,
            },
          })
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer())
        hash.update(buf)
        out.write(buf)
        downloadedBytes = buf.length
      }
      await new Promise((resolve, reject) => {
        out.end((err) => (err ? reject(err) : resolve()))
      })
    } catch (err) {
      out.destroy()
      await rm(tmpDest, { force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: failed cleaning aborted download', { error: rmErr?.message })
      })
      throw err
    }

    const actualSha = expectedSha256 ? hash.digest('hex') : await computeFileSha256(tmpDest)
    if (expectedSha256 && actualSha.toLowerCase() !== expectedSha256.toLowerCase()) {
      await rm(tmpDest, { force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: failed removing checksum-mismatched download', { error: rmErr?.message })
      })
      throw new SocialError('runtime-unavailable', `SHA-256 verification failed for ${target}: expected ${expectedSha256}, got ${actualSha}`)
    }
    await rename(tmpDest, destFile)
    return { path: destFile, sha256: actualSha }
  }

  async function installAgent({ expectedSha256, downloadUrl } = {}) {
    const info = getPlatformInfo({ platform, arch })
    if (!info.prebuiltSupported && !downloadUrl) {
      setState('agent', { status: 'error', error: info.unsupportedGuidance, progress: null })
      throw new SocialError('unsupported-platform', info.unsupportedGuidance)
    }
    const controller = new AbortController()
    controllers.agent = controller
    setState('agent', { status: 'downloading', error: null, progress: { downloadedBytes: 0, totalBytes: null, percent: 0 } })

    try {
      const asset = downloadUrl
        ? { name: 'pibrowse.dmg', url: downloadUrl, sha256: expectedSha256 }
        : await resolveReleaseAsset(/\.dmg$/i)
      if (!asset.sha256) {
        throw new SocialError('runtime-unavailable', 'Refusing unverified agent archive without SHA-256 digest')
      }
      const archivePath = join(paths.cacheDir, `${PINNED_UPSTREAM.releaseTag}-${asset.name}`)
      await downloadVerifiedFile({
        target: 'agent',
        url: asset.url,
        destFile: archivePath,
        expectedSha256: asset.sha256,
        controller,
      })

      setState('agent', { status: 'extracting', progress: { downloadedBytes: 1, totalBytes: 1, percent: 100 } })
      const mountDir = await mkdtemp(join(tmpdir(), 'omx-soc-dmg-'))
      try {
        await execFileAsync('hdiutil', ['attach', archivePath, '-nobrowse', '-readonly', '-mountpoint', mountDir], execFileImpl)
        const entries = await readdir(mountDir)
        const appName = entries.find((e) => e.endsWith('.app'))
        if (!appName) throw new SocialError('runtime-unavailable', 'Mounted DMG contains no .app bundle')
        const candidateBins = [
          join(mountDir, appName, 'Contents', 'Resources', 'fury-agent'),
          join(mountDir, appName, 'Contents', 'MacOS', 'fury-agent'),
        ]
        let foundBin = null
        for (const cand of candidateBins) {
          try {
            await mkdir(paths.binDir, { recursive: true, mode: 0o700 })
            const dest = join(paths.binDir, platform === 'win32' ? 'fury-agent.exe' : 'fury-agent')
            await copyFile(cand, dest)
            await chmod(dest, 0o755)
            foundBin = dest
            break
          } catch (copyErr) {
            if (copyErr?.code !== 'ENOENT') throw copyErr
          }
        }
        if (!foundBin) throw new SocialError('runtime-unavailable', 'fury-agent binary missing inside release DMG')
        setState('agent', { status: 'installed', error: null, progress: null })
        return { ok: true, path: foundBin }
      } finally {
        await execFileAsync('hdiutil', ['detach', mountDir, '-force'], execFileImpl).catch((detErr) => {
          logger?.warn?.('omnimux-social: hdiutil detach warning', { error: detErr?.message })
        })
        await rm(mountDir, { recursive: true, force: true }).catch((rmErr) => {
          logger?.warn?.('omnimux-social: mountDir cleanup warning', { error: rmErr?.message })
        })
      }
    } catch (err) {
      const msg = err?.name === 'AbortError' ? '已取消安装 fury-agent' : err instanceof Error ? err.message : String(err)
      setState('agent', { status: err?.name === 'AbortError' ? 'cancelled' : 'error', error: msg, progress: null })
      throw err
    } finally {
      if (controllers.agent === controller) controllers.agent = null
    }
  }

  async function installCore({ ipcClient } = {}) {
    setState('core', { status: 'downloading', error: null, progress: { downloadedBytes: 0, totalBytes: null, percent: 0 } })
    try {
      const res = await ipcClient.call('core.download', {}, { timeoutMs: 600_000 })
      setState('core', { status: 'installed', error: null, progress: null })
      return { ok: true, result: res }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setState('core', { status: 'error', error: msg, progress: null })
      throw err
    }
  }

  function cancelInstall(target = 'all') {
    if (target === 'agent' || target === 'all') {
      controllers.agent?.abort()
    }
    if (target === 'core' || target === 'all') {
      controllers.core?.abort()
    }
    return getStatus()
  }

  async function clearCache() {
    await rm(paths.cacheDir, { recursive: true, force: true })
    await mkdir(paths.cacheDir, { recursive: true, mode: 0o700 })
    return { ok: true, cleared: true }
  }

  async function reuseStandalone({ standaloneCandidates } = {}) {
    const cfg = await configStore.load()
    const resolved = await resolveAgentBinary({ paths, config: cfg, platform, standaloneCandidates })
    if (!resolved.installed || !resolved.path) {
      throw new SocialError('not-found', '未检测到本机独立安装的 PiBrowse 应用')
    }
    await configStore.update({ agentPath: resolved.path })
    return { ok: true, agentPath: resolved.path }
  }

  return {
    getStatus,
    installAgent,
    installCore,
    cancelInstall,
    clearCache,
    reuseStandalone,
  }
}
