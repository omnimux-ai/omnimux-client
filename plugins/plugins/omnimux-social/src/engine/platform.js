import { access, lstat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { join } from 'node:path'
import { PINNED_UPSTREAM } from '../constants.js'
import { validateUserPath } from '../paths.js'

/**
 * Determine host OS/architecture compatibility for pinned PiBrowse v0.5.5 prebuilt binary.
 * Note: upstream PiBrowse ships darwin-arm64 prebuilt binaries; non-arm64 hosts get clear
 * Chinese/English guidance and can configure a local verified build via UI settings.
 */
export function getPlatformInfo({ platform = process.platform, arch = process.arch } = {}) {
  const targetKey = `${platform}-${arch}`
  const prebuiltSupported = targetKey === PINNED_UPSTREAM.prebuiltTarget
  return {
    platform,
    arch,
    targetKey,
    pinnedRelease: PINNED_UPSTREAM.releaseTag,
    chromiumMajor: PINNED_UPSTREAM.chromiumMajor,
    prebuiltSupported,
    unsupportedGuidance: prebuiltSupported
      ? null
      : `当前系统架构 (${targetKey}) 暂不提供 PiBrowse ${PINNED_UPSTREAM.releaseTag} 官方预编译包（仅 ${PINNED_UPSTREAM.prebuiltTarget}）；可在「运行环境 → 路径设置」指定本地构建的 fury-agent 与 Chromium Core，仍可正常管理账号矩阵与静态防关联预检。`,
  }
}

async function isExecutable(filePath, platform = process.platform) {
  if (!filePath) return false
  try {
    const st = await lstat(filePath)
    if (!st.isFile() && !st.isSymbolicLink()) return false
    if (platform !== 'win32') {
      await access(filePath, fsConstants.X_OK)
    }
    return true
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('omnimux-social: binary executable check failed', { path: filePath, error: err?.message })
    }
    return false
  }
}

export async function validateAgentBinaryFile(rawPath, platform = process.platform) {
  const path = validateUserPath(rawPath, { label: 'agentPath' })
  if (!(await isExecutable(path, platform))) {
    return { valid: false, path, error: `未找到可执行的 fury-agent：${path}` }
  }
  return { valid: true, path, error: null }
}

export async function validateCoreExecutableFile(rawPath, platform = process.platform) {
  const path = validateUserPath(rawPath, { label: 'corePath' })
  if (!(await isExecutable(path, platform))) {
    return { valid: false, path, error: `未找到可执行的 Chromium Core：${path}` }
  }
  return { valid: true, path, error: null }
}

export async function resolveCoreExecutable(basePath, platform = process.platform) {
  if (!basePath) return null
  if (await isExecutable(basePath, platform)) return basePath
  const nested = platform === 'darwin'
    ? [
        join(basePath, 'Contents', 'MacOS', 'Chromium'),
        join(basePath, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ]
    : [join(basePath, platform === 'win32' ? 'chrome.exe' : 'chrome')]
  for (const candidate of nested) {
    if (await isExecutable(candidate, platform)) return candidate
  }
  return null
}

/**
 * Resolve fury-agent binary in priority order:
 * 1) explicit UI-configured config.agentPath
 * 2) managed $DSH_HOME/omnimux/social/bin/fury-agent
 * 3) optional detected standalone PiBrowse.app / legacy install
 */
export async function resolveAgentBinary({
  paths,
  config = {},
  platform = process.platform,
  standaloneCandidates,
}) {
  const binName = platform === 'win32' ? 'fury-agent.exe' : 'fury-agent'
  if (config.agentPath) {
    const valid = await isExecutable(config.agentPath, platform)
    return {
      installed: valid,
      source: valid ? 'configured' : 'missing-configured',
      path: valid ? config.agentPath : null,
      configuredPath: config.agentPath,
      standaloneDetectedPath: null,
    }
  }

  const managedPath = join(paths.binDir, binName)
  if (await isExecutable(managedPath, platform)) {
    return {
      installed: true,
      source: 'managed',
      path: managedPath,
      configuredPath: null,
      standaloneDetectedPath: null,
    }
  }

  const defaults = standaloneCandidates ?? (platform === 'darwin'
    ? [
        '/Applications/PiBrowse.app/Contents/Resources/fury-agent',
        '/Applications/PiBrowse.app/Contents/MacOS/fury-agent',
      ]
    : [])

  for (const candidate of defaults) {
    if (await isExecutable(candidate, platform)) {
      return {
        installed: true,
        source: 'standalone',
        path: candidate,
        configuredPath: null,
        standaloneDetectedPath: candidate,
      }
    }
  }

  return {
    installed: false,
    source: 'none',
    path: null,
    configuredPath: null,
    standaloneDetectedPath: null,
  }
}

export async function probeCoreInstallation({ dataDir, corePath, platform = process.platform }) {
  if (corePath) {
    const exe = await resolveCoreExecutable(corePath, platform)
    return {
      installed: Boolean(exe),
      source: exe ? 'configured' : 'missing-configured',
      path: exe,
    }
  }
  const managedCandidates = [
    join(dataDir, 'core', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    join(dataDir, 'core', 'chromium'),
    join(dataDir, 'core', 'chrome'),
  ]
  for (const candidate of managedCandidates) {
    if (await isExecutable(candidate, platform)) {
      return { installed: true, source: 'managed', path: candidate }
    }
  }
  return { installed: false, source: 'none', path: null }
}

/**
 * Probe Widevine CDM availability on host without ever downloading or bundling proprietary CDM bits.
 */
export async function probeWidevineCdm({ platform = process.platform, probePaths } = {}) {
  const candidates = probePaths ?? (platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Libraries/WidevineCdm/_platform_specific/mac_arm64/libwidevinecdm.dylib',
      ]
    : [])
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.R_OK)
      return {
        available: true,
        path: candidate,
        warning: null,
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        console.warn('omnimux-social: widevine probe failed', { path: candidate, error: err?.message })
      }
    }
  }
  return {
    available: false,
    path: null,
    warning: '未检测到宿主机 Widevine CDM（插件不捆绑专有 DRM 组件，常规社媒账号登录与发布不受影响）。',
  }
}
