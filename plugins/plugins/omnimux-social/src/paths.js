import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { SOCKET_PREFIX, STORAGE_REL_DIR } from './constants.js'
import { SocialError } from './errors.js'

/**
 * Resolve isolated storage and local socket paths under $DSH_HOME/omnimux/social/.
 * Never shares storage or sockets with legacy omnimux-pibrowse / omnimux-accounts.
 *
 * @param {object} [opts]
 * @returns {object}
 */
export function resolveSocialPaths(opts = {}) {
  const home = String(opts.home || process.env.HOME || homedir() || '.')
  const dshHome = String(opts.dshHome || process.env.DSH_HOME || join(home, '.dsh'))
  const rootDir = opts.rootDir
    ? resolve(String(opts.rootDir))
    : resolve(dshHome, STORAGE_REL_DIR)

  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user'
  const socketDir = opts.socketDir ? resolve(String(opts.socketDir)) : tmpdir()
  const platform = opts.platform || process.platform
  const socketPath = opts.socketPath
    ? resolve(String(opts.socketPath))
    : platform === 'win32'
      ? `\\\\.\\pipe\\${SOCKET_PREFIX}${uid}`
      : join(socketDir, `${SOCKET_PREFIX}${uid}.sock`)

  return Object.freeze({
    home,
    dshHome,
    rootDir,
    dataDir: join(rootDir, 'data'),
    runtimeDir: join(rootDir, 'runtime'),
    binDir: join(rootDir, 'bin'),
    cacheDir: join(rootDir, 'cache'),
    mediaDir: join(rootDir, 'media'),
    configFile: join(rootDir, 'config.json'),
    accountsFile: join(rootDir, 'accounts.json'),
    teamSessionFile: join(rootDir, 'team-session.json'),
    teamLocksFile: join(rootDir, 'team-locks.json'),
    socketPath,
  })
}

/**
 * Validate a user-supplied filesystem path from UI settings without silently
 * accepting traversal or control characters.
 *
 * @param {unknown} rawPath
 * @param {{ label?: string, requireAbsolute?: boolean }} [opts]
 * @returns {string}
 */
export function validateUserPath(rawPath, opts = {}) {
  const label = opts.label || 'path'
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new SocialError('invalid-input', `${label} is required`)
  }
  const value = rawPath.trim()
  if (/[\0\r\n]/.test(value)) {
    throw new SocialError('invalid-input', `${label} contains illegal control characters`)
  }
  if (opts.requireAbsolute !== false && !isAbsolute(value)) {
    throw new SocialError('invalid-input', `${label} must be an absolute path`)
  }
  return resolve(value)
}
