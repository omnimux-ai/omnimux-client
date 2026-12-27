import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveDshHome } from '../lib/host-kit.js'
import { InfluencerError } from './errors.js'

export function resolveInfluencerRoot(options = {}) {
  if (typeof options.rootDir === 'string' && options.rootDir.trim()) {
    return resolve(options.rootDir.trim())
  }
  const home = resolveDshHome(options.home)
  return join(resolve(home), 'omnimux', 'influencer')
}

export function ensureInfluencerDirs(options = {}) {
  const root = resolveInfluencerRoot(options)
  const cacheDir = join(root, 'cache')
  const outputsDir = join(root, 'outputs')
  for (const dir of [root, cacheDir, outputsDir]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
  }
  return { root, cacheDir, outputsDir }
}

/**
 * Resolve a basename-only file strictly contained within `baseDir` without
 * dereferencing the final entry so callers can open with `O_NOFOLLOW`.
 */
export function resolveContainedFilePath(baseDir, rawFileName) {
  const raw = String(rawFileName || '').trim()
  const name = basename(raw).trim()
  if (!name || name === '.' || name === '..' || name !== raw || raw.includes('\\')) {
    throw new InfluencerError('invalid-input', 'Invalid file name', 400)
  }
  const realBase = existsSync(baseDir) ? realpathSync(baseDir) : resolve(baseDir)
  const candidate = resolve(realBase, name)
  const rel = relative(realBase, candidate)
  if (rel === '' || rel.startsWith('..') || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new InfluencerError('invalid-input', 'File escapes permitted boundary', 403)
  }
  return candidate
}

/**
 * Resolve a basename-only file strictly contained within `cacheDir`.
 */
export function resolveCacheFilePath(cacheDir, rawFileName) {
  return resolveContainedFilePath(cacheDir, rawFileName)
}
