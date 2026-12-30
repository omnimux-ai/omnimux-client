import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ClipDomainError, isClipRevision } from '../errors.js'
import {
  assertInsideClipRoot,
  assertProjectId,
  shadowDraftFilePath,
  shadowDraftProjectDir,
} from '../paths.js'
import {
  DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
  PERSISTENT_SHADOW_DRAFT_TTL_MS,
  SHADOW_DRAFT_TRANSIENT_KEYS,
  isValidDraftId,
} from './shadowDraft.js'

export const SHADOW_DRAFT_RECORD_VERSION = 1

const MAX_SHADOW_DRAFT_BYTES = 32 * 1024 * 1024
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
const POLLUTING_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function stripTransientValue(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (typeof Blob !== 'undefined' && value instanceof Blob) return null
  if (typeof ArrayBuffer !== 'undefined' && (value instanceof ArrayBuffer || ArrayBuffer.isView(value))) return null
  if (Array.isArray(value)) {
    return value.map((item) => stripTransientValue(item))
  }
  if (typeof value === 'object') {
    const out = Object.create(null)
    for (const [key, child] of Object.entries(value)) {
      if (SHADOW_DRAFT_TRANSIENT_KEYS.has(key) || POLLUTING_KEYS.has(key)) continue
      if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue
      if (typeof Blob !== 'undefined' && child instanceof Blob) continue
      if (typeof ArrayBuffer !== 'undefined' && (child instanceof ArrayBuffer || ArrayBuffer.isView(child))) continue
      out[key] = stripTransientValue(child)
    }
    return out
  }
  return null
}

function draftsBaseDir(paths) {
  return paths.draftsDir ?? join(paths.dir, 'drafts')
}

async function assertDirNotSymlink(dirPath, { allowMissing = true } = {}) {
  try {
    const info = await lstat(dirPath)
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw ClipDomainError.pathDenied('Access to the shadow draft storage directory was denied.')
    }
    return true
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    if (allowMissing && (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')) return false
    if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EISDIR') {
      throw ClipDomainError.pathDenied('Access to the shadow draft storage directory was denied.')
    }
    throw error
  }
}

async function assertFileNotSymlink(filePath) {
  try {
    const info = await lstat(filePath)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw ClipDomainError.pathDenied('Access to the requested shadow draft file was denied.')
    }
    return true
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
    if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EISDIR') {
      throw ClipDomainError.pathDenied('Access to the requested shadow draft file was denied.')
    }
    throw error
  }
}

function validateLoadedRecord(raw, expectedProjectId, expectedDraftId) {
  if (!isPlainRecord(raw)) return 'record is not an object'
  if (raw.version !== SHADOW_DRAFT_RECORD_VERSION) return 'unsupported record version'
  if (!isValidDraftId(raw.draftId) || raw.draftId !== expectedDraftId) return 'draftId mismatch'
  if (raw.projectId !== expectedProjectId) return 'projectId mismatch'
  if (typeof raw.sessionKey !== 'string' || !raw.sessionKey) return 'missing sessionKey'
  if (!isClipRevision(raw.baseRevision)) return 'invalid baseRevision'
  if (raw.baseRevisionEpoch !== undefined && !isClipRevision(raw.baseRevisionEpoch)) return 'invalid baseRevisionEpoch'
  if (!isPlainRecord(raw.baseProject)) return 'invalid baseProject'
  if (!isPlainRecord(raw.workingProject)) return 'invalid workingProject'
  if (!Number.isSafeInteger(raw.stagedBatchCount) || raw.stagedBatchCount < 0) return 'invalid stagedBatchCount'
  if (!Number.isSafeInteger(raw.stagedOperationCount) || raw.stagedOperationCount < 0) return 'invalid stagedOperationCount'
  if (typeof raw.confirmDestructive !== 'boolean') return 'invalid confirmDestructive'
  if (!Array.isArray(raw.descriptions) || !raw.descriptions.every((item) => typeof item === 'string')) {
    return 'invalid descriptions'
  }
  if (!Number.isFinite(raw.createdAt) || raw.createdAt < 0) return 'invalid createdAt'
  if (!Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) return 'invalid updatedAt'
  return null
}

/**
 * Serialize a shadow draft entry into a schema-versioned JSON payload
 * with runtime transient handles and buffers stripped.
 * @param {any} entry
 */
export function serializeShadowDraftRecord(entry) {
  const payload = {
    version: SHADOW_DRAFT_RECORD_VERSION,
    draftId: entry.draftId,
    projectId: entry.projectId,
    sessionKey: entry.sessionKey,
    baseRevision: entry.baseRevision,
    baseRevisionEpoch: Number.isSafeInteger(entry.baseRevisionEpoch) && entry.baseRevisionEpoch >= 0
      ? entry.baseRevisionEpoch
      : 0,
    baseProject: stripTransientValue(entry.baseProject),
    workingProject: stripTransientValue(entry.workingProject),
    stagedBatchCount: Number.isSafeInteger(entry.stagedBatchCount) && entry.stagedBatchCount >= 0
      ? entry.stagedBatchCount
      : 0,
    stagedOperationCount: Number.isSafeInteger(entry.stagedOperationCount) && entry.stagedOperationCount >= 0
      ? entry.stagedOperationCount
      : 0,
    confirmDestructive: Boolean(entry.confirmDestructive),
    descriptions: Array.isArray(entry.descriptions)
      ? entry.descriptions.filter((item) => typeof item === 'string').slice(-20).map((item) => item.slice(0, 300))
      : [],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
  return JSON.stringify(payload)
}

/**
 * Atomically persist one Host shadow draft record with `0o700` directories,
 * `0o600` temp file creation (`O_EXCL | O_NOFOLLOW`), and symlink guards.
 * @param {ReturnType<import('../paths.js').resolveClipPaths>} paths
 * @param {any} entry
 */
export async function saveShadowDraftRecord(paths, entry) {
  const baseDir = draftsBaseDir(paths)
  const projectDir = shadowDraftProjectDir(paths, entry.projectId)
  const filePath = shadowDraftFilePath(paths, entry.projectId, entry.draftId)
  await assertDirNotSymlink(baseDir)
  await assertDirNotSymlink(projectDir)
  await mkdir(projectDir, { recursive: true, mode: 0o700 })
  await assertDirNotSymlink(projectDir, { allowMissing: false })
  await assertFileNotSymlink(filePath)

  const serialized = Buffer.from(serializeShadowDraftRecord(entry), 'utf8')
  if (serialized.length > MAX_SHADOW_DRAFT_BYTES) {
    throw ClipDomainError.schemaTooLarge('Shadow draft exceeds the 32MB persistence limit.')
  }
  const tmpPath = assertInsideClipRoot(projectDir, join(projectDir, `.${entry.draftId}.${randomUUID()}.tmp`))
  let fh
  let renamed = false
  try {
    fh = await open(tmpPath, WRITE_FLAGS, 0o600)
    let offset = 0
    while (offset < serialized.length) {
      const { bytesWritten } = await fh.write(serialized, offset, serialized.length - offset, offset)
      if (!bytesWritten) throw new Error('Short write while persisting shadow draft.')
      offset += bytesWritten
    }
    await fh.close()
    fh = undefined
    await assertFileNotSymlink(filePath)
    await rename(tmpPath, filePath)
    renamed = true
    return filePath
  } finally {
    if (fh) await fh.close().catch(() => {})
    if (!renamed) await rm(tmpPath, { force: true }).catch(() => {})
  }
}

/**
 * Lazily load and validate one persisted Host shadow draft record.
 * Returns `null` when missing, expired (removing the expired file), or corrupt (fail-closed).
 * Throws `ClipDomainError.pathDenied` on symlink or non-regular file access.
 * @param {ReturnType<import('../paths.js').resolveClipPaths>} paths
 * @param {string} projectId
 * @param {string} draftId
 * @param {{ ttlMs?: number, now?: () => number }} [options]
 */
export async function loadShadowDraftRecord(
  paths,
  projectId,
  draftId,
  { ttlMs = PERSISTENT_SHADOW_DRAFT_TTL_MS, now = Date.now } = {},
) {
  const baseDir = draftsBaseDir(paths)
  const projectDir = shadowDraftProjectDir(paths, projectId)
  const filePath = shadowDraftFilePath(paths, projectId, draftId)
  const baseExists = await assertDirNotSymlink(baseDir)
  if (!baseExists) return null
  const dirExists = await assertDirNotSymlink(projectDir)
  if (!dirExists) return null

  let fh
  let text
  try {
    fh = await open(filePath, READ_FLAGS)
    const stat = await fh.stat()
    if (!stat.isFile()) {
      throw ClipDomainError.pathDenied('Access to the requested shadow draft file was denied.')
    }
    if (stat.size > MAX_SHADOW_DRAFT_BYTES) {
      console.warn('[omnimux-clip] ignoring oversized shadow draft record', { draftId })
      return null
    }
    text = await fh.readFile('utf8')
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EISDIR') {
      throw ClipDomainError.pathDenied('Access to the requested shadow draft file was denied.')
    }
    throw error
  } finally {
    if (fh) await fh.close().catch(() => {})
  }

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    console.warn('[omnimux-clip] ignoring corrupt shadow draft record', { draftId, reason: 'invalid-json' })
    return null
  }
  const validationError = validateLoadedRecord(parsed, projectId, draftId)
  if (validationError) {
    console.warn('[omnimux-clip] ignoring invalid shadow draft record', { draftId, reason: validationError })
    return null
  }
  if (now() - parsed.updatedAt >= ttlMs) {
    await rm(filePath, { force: true }).catch(() => {})
    return null
  }
  return {
    draftId: parsed.draftId,
    projectId: parsed.projectId,
    sessionKey: parsed.sessionKey,
    baseRevision: parsed.baseRevision,
    baseRevisionEpoch: parsed.baseRevisionEpoch ?? 0,
    baseProject: parsed.baseProject,
    workingProject: parsed.workingProject,
    stagedBatchCount: parsed.stagedBatchCount,
    stagedOperationCount: parsed.stagedOperationCount,
    confirmDestructive: parsed.confirmDestructive,
    descriptions: parsed.descriptions.slice(-20).map((item) => item.slice(0, 300)),
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
  }
}

/**
 * Remove one persisted shadow draft file inside a verified non-symlink directory.
 * @param {ReturnType<import('../paths.js').resolveClipPaths>} paths
 * @param {string} projectId
 * @param {string} draftId
 */
export async function deleteShadowDraftRecord(paths, projectId, draftId) {
  const baseDir = draftsBaseDir(paths)
  const projectDir = shadowDraftProjectDir(paths, projectId)
  const filePath = shadowDraftFilePath(paths, projectId, draftId)
  if (!await assertDirNotSymlink(baseDir)) return false
  if (!await assertDirNotSymlink(projectDir)) return false
  await rm(filePath, { force: true })
  return true
}

/**
 * Remove expired records and trim the oldest excess records for one project
 * so at most `maxPerProject` valid records remain without deleting `keepDraftId`.
 * @param {ReturnType<import('../paths.js').resolveClipPaths>} paths
 * @param {string} projectId
 * @param {{ ttlMs?: number, maxPerProject?: number, now?: () => number, keepDraftId?: string }} [options]
 */
export async function pruneProjectShadowDraftRecords(
  paths,
  projectId,
  {
    ttlMs = PERSISTENT_SHADOW_DRAFT_TTL_MS,
    maxPerProject = DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
    now = Date.now,
    keepDraftId,
  } = {},
) {
  const baseDir = draftsBaseDir(paths)
  const projectDir = shadowDraftProjectDir(paths, projectId)
  if (!await assertDirNotSymlink(baseDir)) return 0
  if (!await assertDirNotSymlink(projectDir)) return 0

  const entries = await readdir(projectDir, { withFileTypes: true })
  const candidates = []
  let hasProtected = false
  let removed = 0

  for (const dirent of entries) {
    if (!dirent.isFile() || !dirent.name.endsWith('.json')) continue
    const draftId = dirent.name.slice(0, -5)
    if (!isValidDraftId(draftId)) continue
    const filePath = shadowDraftFilePath(paths, projectId, draftId)
    if (keepDraftId && draftId === keepDraftId) {
      hasProtected = true
      continue
    }
    let record = null
    try {
      record = await loadShadowDraftRecord(paths, projectId, draftId, { ttlMs, now })
    } catch (error) {
      if (error instanceof ClipDomainError && error.code === 'path-denied') continue
      throw error
    }
    if (!record) continue
    candidates.push({ draftId, filePath, updatedAt: record.updatedAt })
  }

  candidates.sort((a, b) => (b.updatedAt - a.updatedAt) || a.draftId.localeCompare(b.draftId))
  const limit = Math.max(0, Math.trunc(maxPerProject) - (hasProtected ? 1 : 0))
  for (const stale of candidates.slice(limit)) {
    await rm(stale.filePath, { force: true })
    removed += 1
  }
  return removed
}

/**
 * Remove persisted shadow draft records for one project or the entire drafts directory.
 * @param {ReturnType<import('../paths.js').resolveClipPaths>} paths
 * @param {string} [projectId]
 */
export async function clearShadowDraftRecords(paths, projectId) {
  const baseDir = draftsBaseDir(paths)
  if (projectId !== undefined) {
    assertProjectId(projectId)
    if (!await assertDirNotSymlink(baseDir)) return
    const projectDir = shadowDraftProjectDir(paths, projectId)
    if (!await assertDirNotSymlink(projectDir)) return
    await rm(projectDir, { recursive: true, force: true })
    return
  }
  if (!await assertDirNotSymlink(baseDir)) return
  await rm(baseDir, { recursive: true, force: true })
}
