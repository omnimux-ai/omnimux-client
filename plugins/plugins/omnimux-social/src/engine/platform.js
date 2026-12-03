import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { PINNED_UPSTREAM } from '../constants.js'
import { resolveCurrentUid } from '../paths.js'

const STANDALONE_MAC_AGENT_CANDIDATES = Object.freeze([
  '/Applications/PiBrowse.app/Contents/MacOS/fury-agent',
  '/Applications/PiBrowse.app/Contents/Resources/fury-agent',
])
const ALLOWED_AGENT_BASENAME_RE = /^(?:[A-Za-z0-9._-]+-)?fury-agent(?:\.exe)?$/i

function hasSafeAbsolutePathSyntax(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false
  const trimmed = targetPath.trim()
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed) || !isAbsolute(trimmed)) return false
  return !trimmed.split(/[\\/]+/).includes('..')
}

export function getCoreLeaves(platform = process.platform) {
  if (platform === 'darwin') {
    return [
      'PiBrowse.app/Contents/MacOS/PiBrowse',
      'Fury.app/Contents/MacOS/Fury',
      'Chromium.app/Contents/MacOS/Chromium',
    ]
  }
  if (platform === 'win32') {
    return [
      'PiBrowse/chrome.exe',
      'PiBrowse/pibrowse.exe',
      'Fury/chrome.exe',
      'Fury/fury.exe',
      'pibrowse.exe',
      'fury.exe',
      'chrome.exe',
    ]
  }
  return ['pibrowse-core', 'fury-core', 'chrome', 'chromium']
}

function isAllowedCoreBasename(name, platform = process.platform) {
  const leaves = getCoreLeaves(platform).map((rel) => basename(rel))
  if (platform === 'linux') {
    return leaves.includes(name)
  }
  const lower = name.toLowerCase()
  return leaves.some((leaf) => leaf.toLowerCase() === lower)
}

export function pathAccessible(targetPath, mode = fsConstants.F_OK) {
  if (!targetPath || typeof targetPath !== 'string') return Promise.resolve(false)
  return access(targetPath, mode).then(() => true, () => false)
}

export function isDirectory(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return Promise.resolve(false)
  return stat(targetPath).then((info) => info.isDirectory(), () => false)
}

/**
 * Validate a `fury-agent` binary path: non-symlink regular file, recognized basename,
 * trusted owner UID (current user or root), non-group/world writable, and executable.
 */
export async function validateAgentBinaryFile(targetPath, platform = process.platform, opts = {}) {
  if (!hasSafeAbsolutePathSyntax(targetPath)) {
    const reason = 'agentPath must be a normalized absolute path without traversal'
    return { ok: false, valid: false, path: null, reason, error: reason }
  }
  const trimmed = targetPath.trim()
  const base = basename(trimmed)
  if (!ALLOWED_AGENT_BASENAME_RE.test(base)) {
    const reason = `agentPath basename "${base}" must be a fury-agent executable`
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  let info
  try {
    info = await lstat(trimmed)
  } catch {
    const reason = `agentPath does not exist: ${trimmed}`
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    const reason = 'agentPath must be a regular non-symlink executable file'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  if (platform !== 'win32') {
    if ((info.mode & 0o022) !== 0) {
      const reason = 'agentPath must not be group-writable or world-writable'
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
    const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })
    if (expectedUid !== null && info.uid !== expectedUid && info.uid !== 0) {
      const reason = `agentPath owner UID (${info.uid}) is not trusted`
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
  }
  try {
    const resolvedReal = await realpath(trimmed)
    if (!ALLOWED_AGENT_BASENAME_RE.test(basename(resolvedReal))) {
      const reason = 'agentPath resolved target must be a fury-agent executable'
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
  } catch {
    const reason = 'agentPath realpath could not be resolved'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  const execMode = platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  if (!(await pathAccessible(trimmed, execMode))) {
    const reason = 'agentPath is not executable'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  return { ok: true, valid: true, path: trimmed, reason: null, error: null }
}

/**
 * Validate a Chromium/Fury Core executable leaf: regular non-symlink file, trusted owner,
 * not group/world writable, and executable.
 */
export async function validateCoreExecutableFile(targetPath, platform = process.platform, opts = {}) {
  if (!hasSafeAbsolutePathSyntax(targetPath)) {
    const reason = 'corePath must be a normalized absolute path without traversal'
    return { ok: false, valid: false, path: null, reason, error: reason }
  }
  const trimmed = targetPath.trim()
  const base = basename(trimmed)
  if (!isAllowedCoreBasename(base, platform)) {
    const reason = `corePath basename "${base}" is not a recognized Chromium Core executable`
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  let info
  try {
    info = await lstat(trimmed)
  } catch {
    const reason = `corePath does not exist: ${trimmed}`
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    const reason = 'corePath executable must be a regular non-symlink file'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  if (platform !== 'win32') {
    if ((info.mode & 0o022) !== 0) {
      const reason = 'corePath executable must not be group-writable or world-writable'
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
    const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })
    if (expectedUid !== null && info.uid !== expectedUid && info.uid !== 0) {
      const reason = `corePath executable owner UID (${info.uid}) is not trusted`
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
  }
  try {
    const resolvedReal = await realpath(trimmed)
    if (!isAllowedCoreBasename(basename(resolvedReal), platform)) {
      const reason = 'corePath resolved executable basename is not recognized'
      return { ok: false, valid: false, path: trimmed, reason, error: reason }
    }
  } catch {
    const reason = 'corePath realpath could not be resolved'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  const execMode = platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  if (!(await pathAccessible(trimmed, execMode))) {
    const reason = 'corePath is not executable'
    return { ok: false, valid: false, path: trimmed, reason, error: reason }
  }
  return { ok: true, valid: true, path: trimmed, reason: null, error: null }
}

/**
 * Resolve a directory/bundle/file path to the exact Chromium Core executable leaf.
 */
export async function resolveCoreExecutable(targetPath, platform = process.platform) {
  if (!hasSafeAbsolutePathSyntax(targetPath)) return null
  const trimmed = targetPath.trim()
  const info = await lstat(trimmed).catch(() => null)
  if (!info || info.isSymbolicLink()) return null

  if (info.isFile()) {
    return (await validateCoreExecutableFile(trimmed, platform)).ok ? trimmed : null
  }
  if (!info.isDirectory()) return null

  const directCandidates =
    platform === 'darwin'
      ? [
          'Contents/MacOS/PiBrowse',
          'Contents/MacOS/Fury',
          'Contents/MacOS/Chromium',
          ...getCoreLeaves(platform),
        ]
      : getCoreLeaves(platform)

  for (const rel of directCandidates) {
    const candidate = join(trimmed, rel)
    if ((await validateCoreExecutableFile(candidate, platform)).ok) {
      return candidate
    }
  }

  if (!(platform === 'darwin' && trimmed.endsWith('.app'))) {
    const entries = await readdir(trimmed, { withFileTypes: true }).catch(() => null)
    if (entries) {
      const leaves = getCoreLeaves(platform)
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        for (const rel of leaves) {
          const candidate = join(trimmed, entry.name, rel)
          if ((await validateCoreExecutableFile(candidate, platform)).ok) {
            return candidate
          }
        }
      }
    }
  }

  return null
}

export function getPlatformInfo({ platform = process.platform, arch = process.arch } = {}) {
  const targetKey = `${platform}-${arch}`
  const prebuiltSupported = PINNED_UPSTREAM.supportedPrebuiltTargets.includes(targetKey)
  const prebuiltAssets = prebuiltSupported ? PINNED_UPSTREAM.assets[targetKey] : null

  return {
    platform,
    arch,
    targetKey,
    pinnedRelease: PINNED_UPSTREAM.releaseTag,
    prebuiltReleaseTag: PINNED_UPSTREAM.releaseTag,
    chromiumMajor: PINNED_UPSTREAM.chromiumMajor,
    chromiumVersion: PINNED_UPSTREAM.chromiumVersion,
    prebuiltSupported,
    prebuiltAssets: prebuiltAssets
      ? {
          dmg: {
            filename: prebuiltAssets.dmg.filename,
            sizeBytes: prebuiltAssets.dmg.sizeBytes,
            sha256: prebuiltAssets.dmg.sha256,
          },
          core: {
            filename: prebuiltAssets.core.filename,
            sizeBytes: prebuiltAssets.core.sizeBytes,
            sha256: prebuiltAssets.core.sha256,
          },
        }
      : null,
    unsupportedGuidance: prebuiltSupported
      ? null
      : `当前系统架构 (${targetKey}) 暂不提供 PiBrowse ${PINNED_UPSTREAM.releaseTag} 官方预编译包（仅 ${PINNED_UPSTREAM.prebuiltTarget}）；可在「运行环境 → 路径设置」指定本地构建的 fury-agent 与 Chromium Core，仍可正常管理账号矩阵与静态防关联预检。`,
  }
}

export async function probeStandaloneAgent(opts = {}) {
  const platform = opts.platform ?? process.platform
  const candidates = Array.isArray(opts.standaloneCandidates)
    ? opts.standaloneCandidates
    : platform === 'darwin'
      ? STANDALONE_MAC_AGENT_CANDIDATES
      : []

  for (const candidate of candidates) {
    const check = await validateAgentBinaryFile(candidate, platform, opts)
    if (check.ok) {
      return { found: true, path: candidate }
    }
  }
  return { found: false, path: null }
}

export async function probeCoreInstallation({
  dataDir,
  dshHome,
  corePath,
  platform = process.platform,
  home = homedir(),
  env = process.env,
  legacyCoreRoots,
  standaloneCoreRoots,
}) {
  if (corePath) {
    const resolved = await resolveCoreExecutable(corePath, platform)
    return {
      installed: Boolean(resolved),
      source: resolved ? 'configured' : 'missing-configured',
      path: resolved || corePath,
      configuredPath: corePath,
    }
  }

  for (const rootDir of [join(dataDir, 'core.bundle'), join(dataDir, 'core')]) {
    const exe = await resolveCoreExecutable(rootDir, platform)
    if (exe) {
      return {
        installed: true,
        source: 'managed',
        path: exe,
      }
    }
  }

  const legacyRoots = Array.isArray(legacyCoreRoots)
    ? legacyCoreRoots
    : dshHome
      ? [join(dshHome, 'omnimux', 'pibrowse', 'data', 'core.bundle'), join(dshHome, 'omnimux', 'pibrowse', 'data', 'core')]
      : []
  for (const rootDir of legacyRoots) {
    const exe = await resolveCoreExecutable(rootDir, platform)
    if (exe) {
      return {
        installed: true,
        source: 'legacy-pibrowse',
        path: exe,
      }
    }
  }

  const standaloneRoots = Array.isArray(standaloneCoreRoots)
    ? standaloneCoreRoots
    : getStandaloneCoreRoots(platform, home, env)
  for (const rootDir of standaloneRoots) {
    const exe = await resolveCoreExecutable(rootDir, platform)
    if (exe) {
      return {
        installed: true,
        source: 'standalone',
        path: exe,
      }
    }
  }

  return { installed: false, source: 'missing', path: join(dataDir, 'core.bundle') }
}

export function getStandaloneCoreRoots(platform = process.platform, home = homedir(), env = process.env) {
  if (platform === 'darwin') {
    return [
      join(home, 'Library', 'Application Support', 'Fury', 'core.bundle'),
      join(home, 'Library', 'Application Support', 'PiBrowse', 'core.bundle'),
    ]
  }
  if (platform === 'win32') {
    return [
      ...(env.APPDATA ? [join(env.APPDATA, 'Fury', 'core.bundle'), join(env.APPDATA, 'PiBrowse', 'core.bundle')] : []),
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Fury', 'core.bundle'), join(env.LOCALAPPDATA, 'PiBrowse', 'core.bundle')] : []),
    ]
  }
  return [
    join(home, '.local', 'share', 'Fury', 'core.bundle'),
    join(home, '.local', 'share', 'PiBrowse', 'core.bundle'),
  ]
}

/**
 * Probe read-only `fury-agent` binary from migrated legacy `$DSH_HOME/omnimux/pibrowse/bin`.
 * Never accesses legacy database or profile state.
 */
export async function probeLegacyPiBrowseAgent({
  dshHome,
  platform = process.platform,
  legacyAgentCandidates,
  uid,
} = {}) {
  const candidates = Array.isArray(legacyAgentCandidates)
    ? legacyAgentCandidates
    : dshHome
      ? [join(dshHome, 'omnimux', 'pibrowse', 'bin', platform === 'win32' ? 'fury-agent.exe' : 'fury-agent')]
      : []

  for (const candidate of candidates) {
    const check = await validateAgentBinaryFile(candidate, platform, { uid })
    if (check.ok) {
      return { found: true, path: check.path }
    }
  }
  return { found: false, path: null }
}

/**
 * Resolve active `fury-agent` binary path (read-only binary reuse, isolated data dir):
 * 1) explicit UI-configured `config.agentPath`
 * 2) managed `$DSH_HOME/omnimux/social/bin/fury-agent`
 * 3) migrated legacy `$DSH_HOME/omnimux/pibrowse/bin/fury-agent`
 * 4) standalone PiBrowse.app `/Applications/PiBrowse.app/Contents/.../fury-agent`
 */
export async function resolveAgentBinary({
  paths,
  config = {},
  platform = process.platform,
  standaloneCandidates,
  legacyAgentCandidates,
  uid,
}) {
  const configured =
    typeof config?.agentPath === 'string' && config.agentPath.trim()
      ? config.agentPath.trim()
      : null

  if (configured) {
    const check = await validateAgentBinaryFile(configured, platform, { uid })
    return {
      installed: check.ok,
      source: check.ok ? 'configured' : 'missing-configured',
      path: check.ok ? configured : null,
      configuredPath: configured,
      standaloneCandidate: null,
      standaloneDetectedPath: null,
      ...(check.ok ? {} : { problem: check.reason }),
    }
  }

  const managedCheck = await validateAgentBinaryFile(paths.managedAgentPath, platform, { uid })
  if (managedCheck.ok) {
    return {
      installed: true,
      source: 'managed',
      path: paths.managedAgentPath,
      configuredPath: null,
      standaloneCandidate: null,
      standaloneDetectedPath: null,
    }
  }

  const legacy = await probeLegacyPiBrowseAgent({
    dshHome: paths?.dshHome,
    platform,
    legacyAgentCandidates,
    uid,
  })
  if (legacy.found && legacy.path) {
    return {
      installed: true,
      source: 'legacy-pibrowse',
      path: legacy.path,
      configuredPath: null,
      standaloneCandidate: null,
      standaloneDetectedPath: null,
    }
  }

  const standalone = await probeStandaloneAgent({ platform, standaloneCandidates, uid })
  if (standalone.found && standalone.path) {
    return {
      installed: true,
      source: 'standalone',
      path: standalone.path,
      configuredPath: null,
      standaloneCandidate: standalone.path,
      standaloneDetectedPath: standalone.path,
    }
  }

  return {
    installed: false,
    source: 'none',
    path: null,
    configuredPath: null,
    standaloneCandidate: null,
    standaloneDetectedPath: null,
  }
}

/**
 * Read-only detection of host Google Chrome Widevine CDM. Never downloads or bundles DRM bits.
 */
export async function probeWidevineCdm({ platform = process.platform, home = homedir(), env = process.env, candidateRoots, probePaths } = {}) {
  if (Array.isArray(probePaths)) {
    for (const candidate of probePaths) {
      try {
        await access(candidate, fsConstants.R_OK)
        return { available: true, sourcePath: candidate, path: candidate, version: null, warning: null }
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          console.warn('omnimux-social: widevine probe failed', { path: candidate, error: err?.message })
        }
      }
    }
    return {
      available: false,
      sourcePath: null,
      path: null,
      version: null,
      warning: '未检测到宿主机 Widevine CDM（插件不捆绑专有 DRM 组件，常规社媒账号登录与发布不受影响）。',
    }
  }

  const roots = Array.isArray(candidateRoots)
    ? candidateRoots
    : platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Libraries/WidevineCdm',
          '/Applications/Google Chrome Canary.app/Contents/Frameworks/Google Chrome Framework.framework/Libraries/WidevineCdm',
        ]
      : platform === 'win32'
        ? [
            ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'WidevineCdm')] : []),
            'C:\\Program Files\\Google\\Chrome\\Application',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application',
          ]
        : [
            join(home, '.config', 'google-chrome', 'WidevineCdm'),
            '/opt/google/chrome/WidevineCdm',
            '/usr/lib/chromium/WidevineCdm',
          ]

  for (const root of roots) {
    if (!(await isDirectory(root))) continue
    const manifestPath = join(root, 'manifest.json')
    if (await pathAccessible(manifestPath)) {
      let version = null
      try {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8'))
        if (typeof parsed?.version === 'string' && parsed.version.trim()) {
          version = parsed.version.trim()
        }
      } catch (err) {
        console.warn('omnimux-social: failed reading Widevine manifest version', { error: err?.message })
      }
      return { available: true, sourcePath: root, path: root, version, warning: null }
    }
    const entries = await readdir(root, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    const versions = entries
      .filter((entry) => entry.isDirectory() && /^\d+(\.\d+)+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const ver of versions) {
      const verDir = join(root, ver)
      if ((await pathAccessible(join(verDir, 'manifest.json'))) || (await isDirectory(join(verDir, '_platform_specific')))) {
        return { available: true, sourcePath: verDir, path: verDir, version: ver, warning: null }
      }
    }
  }

  return {
    available: false,
    sourcePath: null,
    path: null,
    version: null,
    warning: '未检测到宿主机 Widevine CDM（插件不捆绑专有 DRM 组件，常规社媒账号登录与发布不受影响）。',
  }
}
