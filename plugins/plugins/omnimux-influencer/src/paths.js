import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { InfluencerError } from './errors.js'

export function resolveInfluencerRoot(options = {}) {
  if (typeof options.rootDir === 'string' && options.rootDir.trim()) {
    return resolve(options.rootDir.trim())
  }
  const home = (
    (typeof options.home === 'string' && options.home.trim()) ||
    process.env.DSH_HOME ||
    join(homedir(), '.dsh')
  )
  return join(resolve(home), 'omnimux', 'influencer')
}

export function ensureInfluencerDirs(options = {}) {
  const root = resolveInfluencerRoot(options)
  const uploadsDir = join(root, 'uploads')
  const outputsDir = join(root, 'outputs')
  const cacheDir = join(root, 'cache')
  for (const dir of [root, uploadsDir, outputsDir, cacheDir]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
  }
  return {
    root,
    configFile: join(root, 'config.json'),
    presetsFile: join(root, 'local-presets.json'),
    tasksFile: join(root, 'tasks.json'),
    uploadsDir,
    outputsDir,
    cacheDir,
  }
}

/**
 * Resolve a path strictly confined under one of the allowed base directories.
 */
export function resolveContainedPath(candidatePath, allowedDirs) {
  const raw = String(candidatePath || '').trim()
  if (!raw) {
    throw new InfluencerError('invalid-input', 'Missing file path', 400)
  }
  const absCandidate = isAbsolute(raw) ? resolve(raw) : resolve(allowedDirs[0], raw)
  const realCandidate = existsSync(absCandidate) ? realpathSync(absCandidate) : absCandidate

  for (const dir of allowedDirs) {
    if (!dir) continue
    const realDir = existsSync(dir) ? realpathSync(dir) : resolve(dir)
    const rel = relative(realDir, realCandidate)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))) {
      return realCandidate
    }
  }
  throw new InfluencerError('invalid-input', 'Path escapes permitted storage boundary', 403)
}
