import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { SOCKET_PREFIX, STORAGE_REL_DIR } from './constants.js'
import { SocialError } from './errors.js'
import { resolveDshHome as resolveHostKitDshHome } from '../lib/host-kit.js'

/**
 * Resolve DSH home directory following OmniMux storage convention.
 */
function resolveSocialDshHome(opts = {}) {
  const env = opts.env ?? process.env
  const home = String(opts.home || env.HOME || homedir() || '.')
  const hasExplicitDshHome =
    (typeof opts.dshHome === 'string' && opts.dshHome.trim() !== '') ||
    (typeof env?.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '')
  const raw = hasExplicitDshHome
    ? resolveHostKitDshHome(opts.dshHome, env)
    : join(home, '.dsh')
  return resolve(String(raw))
}

/**
 * Resolve effective POSIX UID (returns null on Windows).
 */
export function resolveCurrentUid(opts = {}) {
  const platform = opts.platform ?? process.platform
  if (platform === 'win32') return null
  if (typeof opts.uid === 'number') return opts.uid
  if (opts.uid === null) return null
  if (typeof process.geteuid === 'function') return process.geteuid()
  if (typeof process.getuid === 'function') return process.getuid()
  return null
}

/**
 * Compute short-path local IPC socket inside a per-user `0700` directory (`omx-soc-<uid>`)
 * so shared tmp directories cannot hijack the socket while staying < 104 bytes on macOS.
 */
export function computeSocketPath(dataDir, opts = {}) {
  const platform = opts.platform ?? process.platform
  const hash8 = createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 8)
  if (platform === 'win32') {
    return `\\\\.\\pipe\\${SOCKET_PREFIX}${hash8}`
  }
  if (opts.socketDir) {
    const candidate = join(resolve(String(opts.socketDir)), `${SOCKET_PREFIX}${hash8}.sock`)
    if (Buffer.byteLength(candidate, 'utf8') < 100) {
      return candidate
    }
  }
  const uid = resolveCurrentUid({ platform, uid: opts.uid })
  if (uid === null) {
    throw new SocialError('insecure-socket', 'Unable to determine POSIX UID for private IPC socket directory')
  }
  const userDirName = `${SOCKET_PREFIX}${uid}`
  const xdgRuntimeDir = platform === 'linux' ? (opts.env ?? process.env).XDG_RUNTIME_DIR : undefined
  if (typeof xdgRuntimeDir === 'string' && xdgRuntimeDir.trim() && isAbsolute(xdgRuntimeDir.trim())) {
    const xdgCandidate = join(xdgRuntimeDir.trim(), userDirName, `soc-${hash8}.sock`)
    if (Buffer.byteLength(xdgCandidate, 'utf8') < 100) {
      return xdgCandidate
    }
  }
  const baseDir = join(tmpdir(), userDirName)
  const candidate = join(baseDir, `soc-${hash8}.sock`)
  if (Buffer.byteLength(candidate, 'utf8') >= 100) {
    return join('/tmp', userDirName, `soc-${hash8}.sock`)
  }
  return candidate
}

/**
 * Verify Unix socket parent dir is a real `0700` non-symlink dir owned by current UID,
 * and if the socket exists, that it is a real non-symlink socket owned by current UID
 * without group or world write access.
 */
export async function verifySocketTrust(socketPath, opts = {}) {
  const platform = opts.platform ?? process.platform
  if (platform === 'win32') {
    return { exists: false, dirExists: true }
  }
  const lstatFn = opts.lstatImpl ?? lstat
  const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })
  const socketDir = dirname(socketPath)

  let dirStat
  try {
    dirStat = await lstatFn(socketDir)
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
    if (code === 'ENOENT' && opts.allowMissingDir === true) {
      return { exists: false, dirExists: false }
    }
    throw new SocialError(
      'insecure-socket',
      `IPC socket directory does not exist or cannot be inspected: ${socketDir}`,
      { code },
    )
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new SocialError('insecure-socket', `IPC socket directory must be a non-symlink directory: ${socketDir}`)
  }
  if (expectedUid !== null && dirStat.uid !== expectedUid) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket directory owner UID (${dirStat.uid}) does not match current user (${expectedUid})`,
    )
  }
  const dirMode = dirStat.mode & 0o777
  if ((dirMode & 0o077) !== 0) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket directory permissions (0${dirMode.toString(8)}) must not allow group or world access (expected 0700)`,
    )
  }

  let sockStat = null
  try {
    sockStat = await lstatFn(socketPath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return { exists: false, dirExists: true, dirMode }
    }
    throw new SocialError('insecure-socket', `Failed to inspect IPC socket path: ${socketPath}`)
  }

  if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
    throw new SocialError('insecure-socket', `IPC socket path must be a non-symlink Unix domain socket: ${socketPath}`)
  }
  if (expectedUid !== null && sockStat.uid !== expectedUid) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket owner UID (${sockStat.uid}) does not match current user (${expectedUid})`,
    )
  }
  const socketMode = sockStat.mode & 0o777
  if ((socketMode & 0o022) !== 0) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket permissions (0${socketMode.toString(8)}) must not allow group or world write access`,
    )
  }
  return { exists: true, dirExists: true, dirMode, socketMode }
}

/**
 * Tighten a newly spawned sidecar socket to `0600` after verifying dir + ownership.
 */
export async function hardenOwnedSocketPermissions(socketPath, opts = {}) {
  const platform = opts.platform ?? process.platform
  if (platform === 'win32') return false
  const lstatFn = opts.lstatImpl ?? lstat
  const chmodFn = opts.chmodImpl ?? chmod
  const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })
  const socketDir = dirname(socketPath)

  let dirStat
  try {
    dirStat = await lstatFn(socketDir)
  } catch {
    throw new SocialError('insecure-socket', `IPC socket directory cannot be inspected: ${socketDir}`)
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || (expectedUid !== null && dirStat.uid !== expectedUid) || (dirStat.mode & 0o077) !== 0) {
    throw new SocialError('insecure-socket', `IPC socket directory failed ownership/permission check: ${socketDir}`)
  }

  let sockStat
  try {
    sockStat = await lstatFn(socketPath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return false
    throw new SocialError('insecure-socket', `Failed to inspect IPC socket path: ${socketPath}`)
  }
  if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
    throw new SocialError('insecure-socket', `IPC socket path must be a non-symlink Unix domain socket: ${socketPath}`)
  }
  if (expectedUid !== null && sockStat.uid !== expectedUid) {
    throw new SocialError('insecure-socket', `IPC socket owner UID (${sockStat.uid}) does not match current user (${expectedUid})`)
  }
  if ((sockStat.mode & 0o077) !== 0) {
    await chmodFn(socketPath, 0o600)
  }
  return true
}

/**
 * Create atomically (`0700`) and verify the private socket parent directory on POSIX.
 */
export async function ensurePrivateSocketDir(socketPath, opts = {}) {
  const platform = opts.platform ?? process.platform
  if (platform === 'win32') return
  const mkdirFn = opts.mkdirImpl ?? mkdir
  const lstatFn = opts.lstatImpl ?? lstat
  const socketDir = dirname(socketPath)
  const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })

  try {
    await mkdirFn(socketDir, { mode: 0o700 })
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
    if (code === 'ENOENT') {
      await mkdirFn(dirname(socketDir), { recursive: true })
      try {
        await mkdirFn(socketDir, { mode: 0o700 })
      } catch (retryErr) {
        const retryCode = retryErr && typeof retryErr === 'object' && 'code' in retryErr ? retryErr.code : undefined
        if (retryCode !== 'EEXIST') {
          throw new SocialError('insecure-socket', `Failed to create private IPC socket directory: ${socketDir}`, { code: retryCode })
        }
      }
    } else if (code !== 'EEXIST') {
      throw new SocialError('insecure-socket', `Failed to create private IPC socket directory: ${socketDir}`, { code })
    }
  }

  let dirStat
  try {
    dirStat = await lstatFn(socketDir)
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
    throw new SocialError('insecure-socket', `Failed to inspect IPC socket directory: ${socketDir}`, { code })
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new SocialError('insecure-socket', `IPC socket directory must be a non-symlink directory: ${socketDir}`)
  }
  if (expectedUid !== null && dirStat.uid !== expectedUid) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket directory owner UID (${dirStat.uid}) does not match current user (${expectedUid})`,
    )
  }
  const dirMode = dirStat.mode & 0o777
  if ((dirMode & 0o077) !== 0) {
    throw new SocialError(
      'insecure-socket',
      `IPC socket directory permissions (0${dirMode.toString(8)}) must not allow group or world access (expected 0700)`,
    )
  }
}

/**
 * Validate a user-supplied filesystem path (reject null bytes, traversal segments, empty).
 */
export function validateUserPath(rawPath, opts = {}) {
  const label = opts.label || 'path'
  if (typeof rawPath !== 'string') {
    throw new SocialError('invalid-path', `${label} must be a non-empty string`)
  }
  const trimmed = rawPath.trim()
  if (!trimmed) {
    throw new SocialError('invalid-path', `${label} must not be empty`)
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new SocialError('invalid-path', `${label} contains forbidden control characters`)
  }
  const segments = trimmed.split(/[\\/]+/)
  if (segments.includes('..')) {
    throw new SocialError('invalid-path', `${label} must not contain parent traversal (..)`)
  }
  if (opts.requireAbsolute !== false && !isAbsolute(trimmed)) {
    throw new SocialError('invalid-path', `${label} must be an absolute path`)
  }
  return normalize(trimmed)
}

/**
 * Resolve isolated storage directory tree under `$DSH_HOME/omnimux/social/`.
 * Never shares storage or sockets with legacy omnimux-pibrowse / omnimux-accounts.
 */
export function resolveSocialPaths(opts = {}) {
  const platform = opts.platform ?? process.platform
  const home = String(opts.home || (opts.env ?? process.env).HOME || homedir() || '.')
  const dshHome = resolveSocialDshHome(opts)
  const rootDir = opts.rootDir
    ? resolve(String(opts.rootDir))
    : join(dshHome, STORAGE_REL_DIR)
  const binDir = join(rootDir, 'bin')
  const dataDir = join(rootDir, 'data')
  const downloadsDir = join(rootDir, 'downloads')
  const agentBinaryName = platform === 'win32' ? 'fury-agent.exe' : 'fury-agent'
  const managedAgentPath = join(binDir, agentBinaryName)
  const socketPath = opts.socketPath
    ? resolve(String(opts.socketPath))
    : computeSocketPath(dataDir, { platform, socketDir: opts.socketDir, env: opts.env, uid: opts.uid })

  return Object.freeze({
    home,
    dshHome,
    rootDir,
    dataDir,
    runtimeDir: join(rootDir, 'runtime'),
    binDir,
    cacheDir: join(rootDir, 'cache'),
    downloadsDir,
    mediaDir: join(rootDir, 'media'),
    managedAgentPath,
    configFile: join(rootDir, 'config.json'),
    accountsFile: join(rootDir, 'accounts.json'),
    devicesFile: join(rootDir, 'devices.json'),
    publishRecordsFile: join(rootDir, 'publish-records.json'),
    analyticsWorksFile: join(rootDir, 'analytics-works.json'),
    analyticsSnapshotsFile: join(rootDir, 'analytics-snapshots.json'),
    riskStateFile: join(rootDir, 'risk-state.json'),
    probeStateFile: join(rootDir, 'probe-state.json'),
    notificationReceiptsFile: join(rootDir, 'notification-receipts.json'),
    teamSessionFile: join(rootDir, 'team-session.json'),
    teamLocksFile: join(rootDir, 'team-locks.json'),
    automationDir: join(rootDir, 'automation'),
    automationPlansFile: join(rootDir, 'automation', 'plans.json'),
    automationRunsFile: join(rootDir, 'automation', 'runs.json'),
    automationDictsFile: join(rootDir, 'automation', 'dicts.json'),
    socketPath,
  })
}

/**
 * Ensure isolated storage directories exist with restricted `0700` permissions.
 */
export async function ensureSocialDirs(paths, opts = {}) {
  await Promise.all([
    mkdir(paths.rootDir, { recursive: true, mode: 0o700 }),
    mkdir(paths.binDir, { recursive: true, mode: 0o700 }),
    mkdir(paths.dataDir, { recursive: true, mode: 0o700 }),
    mkdir(paths.downloadsDir, { recursive: true, mode: 0o700 }),
    mkdir(paths.cacheDir, { recursive: true, mode: 0o700 }),
    mkdir(paths.mediaDir, { recursive: true, mode: 0o700 }),
    ...(paths.automationDir ? [mkdir(paths.automationDir, { recursive: true, mode: 0o700 })] : []),
    ensurePrivateSocketDir(paths.socketPath, opts),
  ])
}
