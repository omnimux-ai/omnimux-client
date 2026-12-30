import { mkdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { resolveDshHome } from '../lib/host-kit.js'
import { ClipDomainError } from './errors.js'

export { resolveDshHome }

/**
 * All clip state lives under `<dsh home>/omnimux/clip/`.
 * This directory is the only disk area this plugin may write.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function resolveClipPaths(opts = {}) {
  const home = resolveDshHome(opts.homeDir, opts.env)
  const dir = join(home, 'omnimux', 'clip')
  return {
    dir,
    projectsDir: join(dir, 'projects'),
    exportsDir: join(dir, 'exports'),
    snapshotsDir: join(dir, 'snapshots'),
    blobsDir: join(dir, 'blobs'),
    proxiesDir: join(dir, 'proxies'),
    motionDir: join(dir, 'motion'),
    notesDir: join(dir, 'notes'),
    indexDir: join(dir, 'index'),
    draftsDir: join(dir, 'drafts'),
    tmpDir: join(dir, 'tmp'),
  }
}

/**
 * Ensure `{projects,exports,snapshots,blobs,motion,notes,index,drafts,tmp}/` exist. Safe to call on every
 * plugin apply — mkdir is recursive and idempotent.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {{ mkdirSync?: typeof mkdirSync }} [fs]
 */
export function ensureClipDirs(paths, fs = { mkdirSync }) {
  fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(paths.projectsDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(paths.exportsDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(paths.snapshotsDir, { recursive: true, mode: 0o700 })
  if (paths.blobsDir) fs.mkdirSync(paths.blobsDir, { recursive: true, mode: 0o700 })
  if (paths.proxiesDir) fs.mkdirSync(paths.proxiesDir, { recursive: true, mode: 0o700 })
  if (paths.motionDir) fs.mkdirSync(paths.motionDir, { recursive: true, mode: 0o700 })
  if (paths.notesDir) fs.mkdirSync(paths.notesDir, { recursive: true, mode: 0o700 })
  if (paths.indexDir) fs.mkdirSync(paths.indexDir, { recursive: true, mode: 0o700 })
  if (paths.draftsDir) fs.mkdirSync(paths.draftsDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(paths.tmpDir, { recursive: true, mode: 0o700 })
  return paths
}

/**
 * Project ids are filesystem names. Keep them ASCII so they stay portable.
 * @param {string} id
 */
export function assertProjectId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
    throw ClipDomainError.invalidId(`invalid project id: ${String(id)}`)
  }
  return id
}

/**
 * Refuse any path that would leave the clip storage domain.
 * Lexical resolve only — callers that need symlink safety should realpath
 * after the file exists.
 * @param {string} rootDir
 * @param {string} candidate
 */
export function assertInsideClipRoot(rootDir, candidate) {
  const root = resolve(rootDir)
  const resolved = resolve(candidate)
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw ClipDomainError.pathDenied(`path escapes clip root: ${candidate}`)
  }
  return resolved
}

/**
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 */
export function projectJsonPath(paths, id) {
  assertProjectId(id)
  return assertInsideClipRoot(paths.projectsDir, join(paths.projectsDir, `${id}.json`))
}

/**
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 */
export function exportMp4Path(paths, id) {
  assertProjectId(id)
  return assertInsideClipRoot(paths.exportsDir, join(paths.exportsDir, `${id}.mp4`))
}

/**
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 * @param {number} timeMs
 */
export function snapshotPngPath(paths, id, timeMs) {
  assertProjectId(id)
  const stamp = Math.max(0, Math.round(Number(timeMs) || 0))
  return assertInsideClipRoot(
    paths.snapshotsDir,
    join(paths.snapshotsDir, `${id}-${stamp}.png`),
  )
}

/**
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 */
export function exportJobPath(paths, id) {
  assertProjectId(id)
  return assertInsideClipRoot(paths.exportsDir, join(paths.exportsDir, `${id}.export.json`))
}

/**
 * Validate a sandboxed motion clip id (`mc_<ascii>`).
 * @param {string} id
 */
export function assertMotionClipId(id) {
  if (typeof id !== 'string' || !/^mc_[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(id)) {
    throw ClipDomainError.invalidId(`invalid motion clip id: ${String(id)}`)
  }
  return id
}

/**
 * Resolve the per-motion-clip storage directory inside `paths.motionDir`.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 */
export function motionClipDir(paths, id) {
  assertMotionClipId(id)
  const base = paths.motionDir ?? join(paths.dir, 'motion')
  return assertInsideClipRoot(base, join(base, id))
}

/**
 * Resolve the persisted ledger JSON file for one motion clip.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} id
 */
export function motionLedgerPath(paths, id) {
  const dir = motionClipDir(paths, id)
  return assertInsideClipRoot(dir, join(dir, 'meta.json'))
}

/**
 * Validate a lowercase 64-char SHA-256 content digest.
 * @param {string} digest
 */
export function assertSha256(digest) {
  const normalized = typeof digest === 'string' ? digest.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw ClipDomainError.invalidId('invalid sha256 digest')
  }
  return normalized
}

/**
 * Resolve the SHA-256 keyed visual note file path inside `paths.notesDir`.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} digest
 */
export function mediaNotePath(paths, digest) {
  const clean = assertSha256(digest)
  const base = paths.notesDir ?? join(paths.dir, 'notes')
  return assertInsideClipRoot(base, join(base, clean.slice(0, 2), `${clean}.json`))
}

/**
 * Resolve the SHA-256 keyed local media index file path inside `paths.indexDir`.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} digest
 */
export function mediaIndexPath(paths, digest) {
  const clean = assertSha256(digest)
  const base = paths.indexDir ?? join(paths.dir, 'index')
  return assertInsideClipRoot(base, join(base, clean.slice(0, 2), `${clean}.json`))
}

/**
 * Validate a shadow draft identifier used as a JSON filename stem.
 * @param {string} id
 */
export function assertShadowDraftId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || id.includes('..')) {
    throw ClipDomainError.invalidId(`invalid shadow draft id: ${String(id)}`)
  }
  return id
}

/**
 * Resolve the per-project shadow draft storage directory inside `paths.draftsDir`.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} projectId
 */
export function shadowDraftProjectDir(paths, projectId) {
  assertProjectId(projectId)
  const base = paths.draftsDir ?? join(paths.dir, 'drafts')
  return assertInsideClipRoot(base, join(base, projectId))
}

/**
 * Resolve one persisted shadow draft JSON file path inside `paths.draftsDir/<projectId>/`.
 * @param {ReturnType<typeof resolveClipPaths>} paths
 * @param {string} projectId
 * @param {string} draftId
 */
export function shadowDraftFilePath(paths, projectId, draftId) {
  const dir = shadowDraftProjectDir(paths, projectId)
  assertShadowDraftId(draftId)
  return assertInsideClipRoot(dir, join(dir, `${draftId}.json`))
}
