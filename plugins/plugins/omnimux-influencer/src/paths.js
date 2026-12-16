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
  for (const dir of [root, cacheDir]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
  }
  return { root, cacheDir }
}

/**
 * Resolve a basename-only file strictly contained within `cacheDir`.
 */
export function resolveCacheFilePath(cacheDir, rawFileName) {
  const name = basename(String(rawFileName || '')).trim()
  if (!name || name === '.' || name === '..' || name !== String(rawFileName || '').trim()) {
    throw new InfluencerError('invalid-input', 'Invalid cache file name', 400)
  }
  const candidate = resolve(cacheDir, name)
  const realBase = existsSync(cacheDir) ? realpathSync(cacheDir) : resolve(cacheDir)
  const realCandidate = existsSync(candidate) ? realpathSync(candidate) : candidate
  const rel = relative(realBase, realCandidate)
  if (rel === '' || rel.startsWith('..') || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new InfluencerError('invalid-input', 'Cache file escapes permitted boundary', 403)
  }
  return realCandidate
}
