/**
 * Unified local Asset Trash store for OmniMux Hub.
 *
 * Storage layout under `$DSH_HOME/omnimux/trash/`:
 *   - index.json     { version: 1, revision, items }
 *   - settings.json  { version: 1, retentionDays, updatedAt, lastSweepAt }
 *   - items/<id>/    staged managed file copies (never touches user originals)
 *
 * All mutations serialize through an async promise chain using temp-file +
 * rename so Host request paths never block on synchronous disk writes.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import * as fsp from 'node:fs/promises'
import path from 'node:path'

export const TRASH_INDEX_VERSION = 1
export const TRASH_SETTINGS_VERSION = 1
export const DEFAULT_RETENTION_DAYS = 30
export const ALLOWED_RETENTION_DAYS = Object.freeze([7, 14, 30, 90, 0])
export const TRASH_SWEEP_INTERVAL_MS = 60 * 60 * 1000
export const TRASH_EVENT_TYPE = 'omnimux:trash:changed'
export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024

export const TRASH_KINDS = Object.freeze([
  'creation_page',
  'local_asset',
  'product',
  'inspiration',
  'project',
  'published_app',
])

const TRASH_KIND_SET = new Set(TRASH_KINDS)
const RETENTION_SET = new Set(ALLOWED_RETENTION_DAYS)
const TRASH_ID_RE = /^tr_[A-Za-z0-9_-]{8,64}$/
const SAFE_STAGE_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/
const SAFE_PREVIEW_DATA_URL_RE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i
const PREVIEW_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
})

export class TrashError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'TrashError'
    this.code = code
    this.status = status
  }
}

export function isValidTrashId(id) {
  return typeof id === 'string' && TRASH_ID_RE.test(id)
}

export function isValidTrashKind(kind) {
  return typeof kind === 'string' && TRASH_KIND_SET.has(kind)
}

export function isValidRetentionDays(value) {
  return typeof value === 'number' && Number.isInteger(value) && RETENTION_SET.has(value)
}

function makeTrashId() {
  return `tr_${randomBytes(8).toString('hex')}`
}

function computeExpiresAt(deletedAtIso, retentionDays) {
  if (retentionDays === 0) return null
  const deletedMs = Date.parse(deletedAtIso)
  const baseMs = Number.isFinite(deletedMs) ? deletedMs : Date.now()
  return new Date(baseMs + retentionDays * 86_400_000).toISOString()
}

function safeString(value, maxLen = 512) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLen)
}

function safeRelPath(rel) {
  if (typeof rel !== 'string' || !rel.trim()) return ''
  const normalized = path.posix.normalize(rel.replace(/\\/g, '/').replace(/^\/+/, ''))
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.isAbsolute(normalized)) {
    throw new TrashError('path-escape', `invalid staged relative path: ${rel}`, 400)
  }
  return normalized
}

async function existsAsync(filePath) {
  try {
    await fsp.lstat(filePath)
    return true
  } catch {
    return false
  }
}

async function assertContainedPath(candidatePath, trustedRoot) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    throw new TrashError('path-invalid', 'source path is required', 400)
  }
  if (typeof trustedRoot !== 'string' || !trustedRoot.trim()) {
    throw new TrashError('trusted-root-required', 'trustedRoot is required for staging files', 400)
  }
  const absRoot = path.resolve(trustedRoot)
  const absCandidate = path.resolve(candidatePath)
  let realRoot
  let realCandidate
  try {
    realRoot = await fsp.realpath(absRoot)
    const st = await fsp.lstat(absCandidate)
    if (st.isSymbolicLink()) {
      throw new TrashError('path-denied', 'refusing to stage symlink source', 403)
    }
    realCandidate = await fsp.realpath(absCandidate)
  } catch (err) {
    if (err instanceof TrashError) throw err
    if (err?.code === 'ENOENT') return null
    throw new TrashError('path-read-failed', err?.message || 'failed to stat source path', 500)
  }
  const lexicalOk = (
    absCandidate === absRoot || absCandidate.startsWith(absRoot + path.sep) ||
    absCandidate === realRoot || absCandidate.startsWith(realRoot + path.sep)
  )
  if (!lexicalOk || (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep))) {
    throw new TrashError('path-denied', 'resolved path escapes trustedRoot', 403)
  }
  return realCandidate
}

async function copyTreeSafe(srcDir, dstDir, rootReal) {
  await fsp.mkdir(dstDir, { recursive: true, mode: 0o700 })
  const entries = await fsp.readdir(srcDir, { withFileTypes: true })
  const copied = []
  for (const entry of entries) {
    const srcEntry = path.join(srcDir, entry.name)
    const dstEntry = path.join(dstDir, entry.name)
    const st = await fsp.lstat(srcEntry)
    if (st.isSymbolicLink()) continue
    const realEntry = await fsp.realpath(srcEntry)
    if (realEntry !== rootReal && !realEntry.startsWith(rootReal + path.sep)) continue
    if (st.isDirectory()) {
      const nested = await copyTreeSafe(srcEntry, dstEntry, rootReal)
      for (const rel of nested) copied.push(path.posix.join(entry.name, rel))
    } else if (st.isFile()) {
      await fsp.copyFile(srcEntry, dstEntry)
      copied.push(entry.name)
    }
  }
  return copied
}

async function atomicWriteJsonAsync(filePath, data) {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    await fsp.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fsp.rename(tmpPath, filePath)
  } catch (err) {
    try { await fsp.unlink(tmpPath) } catch (cleanupErr) {
      if (cleanupErr?.code !== 'ENOENT') console.debug('[omnimux-trash] temp cleanup warning:', cleanupErr?.message || cleanupErr)
    }
    throw err
  }
}

async function readJsonStrict(filePath) {
  let raw
  try {
    raw = await fsp.readFile(filePath, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, data: null }
    throw new TrashError('trash-read-failed', `failed reading ${path.basename(filePath)}: ${err?.message || err}`, 500)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new TrashError('trash-corrupt', `${path.basename(filePath)} is corrupt: ${err?.message || err}`, 500)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TrashError('trash-corrupt', `${path.basename(filePath)} must contain a JSON object`, 500)
  }
  return { exists: true, data: parsed }
}

function summarizeCounts(items) {
  const counts = Object.create(null)
  for (const kind of TRASH_KINDS) counts[kind] = 0
  for (const item of items) {
    if (TRASH_KIND_SET.has(item.kind)) {
      counts[item.kind] = (counts[item.kind] || 0) + 1
    }
  }
  return { ...counts }
}

function clonePublicItem(item) {
  return {
    id: item.id,
    kind: item.kind,
    sourcePlugin: item.sourcePlugin,
    originalId: item.originalId,
    title: item.title,
    subtitle: item.subtitle,
    category: item.category,
    deletedAt: item.deletedAt,
    expiresAt: item.expiresAt,
    hasPreview: Boolean(item.previewFile || item.previewDataUrl),
    previewUrl: item.previewDataUrl
      ? item.previewDataUrl
      : (item.previewFile ? `/omnimux/trash/${encodeURIComponent(item.id)}/preview` : null),
    stagedCount: Array.isArray(item.stagedEntries) ? item.stagedEntries.length : 0,
  }
}

function cloneSettings(settings) {
  return {
    version: TRASH_SETTINGS_VERSION,
    retentionDays: settings.retentionDays,
    updatedAt: settings.updatedAt,
    lastSweepAt: settings.lastSweepAt,
    allowedRetentionDays: [...ALLOWED_RETENTION_DAYS],
  }
}

/**
 * Create the Hub unified local Trash service.
 * @param {{
 *   home: string,
 *   hubEvents?: { emit?: (event: { type: string, payload: Record<string, unknown> }) => void },
 *   now?: () => number,
 * }} options
 */
export function createAssetTrashService(options) {
  const rootDir = path.join(options.home, 'omnimux', 'trash')
  const indexPath = path.join(rootDir, 'index.json')
  const settingsPath = path.join(rootDir, 'settings.json')
  const itemsRoot = path.join(rootDir, 'items')
  const hubEvents = options.hubEvents ?? null
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now()

  /** @type {Map<string, { restore?: Function, onPurge?: Function }>} */
  const restorers = new Map()
  let loaded = false
  let revision = 0
  /** @type {Array<Record<string, any>>} */
  let items = []
  let settings = {
    version: TRASH_SETTINGS_VERSION,
    retentionDays: DEFAULT_RETENTION_DAYS,
    updatedAt: new Date(nowFn()).toISOString(),
    lastSweepAt: null,
  }
  /** @type {Promise<void>} */
  let opTail = Promise.resolve()

  function serialize(fn) {
    const next = opTail.then(fn)
    opTail = next.then(() => undefined, () => undefined)
    return next
  }

  function emitChanged(op, extra = {}) {
    try {
      hubEvents?.emit?.({
        type: TRASH_EVENT_TYPE,
        payload: {
          op,
          revision,
          total: items.length,
          at: nowFn(),
          ...extra,
        },
      })
    } catch (err) {
      console.warn('[omnimux-trash] emit changed failed:', err?.message || err)
    }
  }

  async function ensureLoaded() {
    if (loaded) return
    await fsp.mkdir(itemsRoot, { recursive: true, mode: 0o700 })
    try {
      const settingsRes = await readJsonStrict(settingsPath)
      const rawSettings = settingsRes.data
      if (rawSettings && isValidRetentionDays(rawSettings.retentionDays)) {
        settings = {
          version: TRASH_SETTINGS_VERSION,
          retentionDays: rawSettings.retentionDays,
          updatedAt: typeof rawSettings.updatedAt === 'string' ? rawSettings.updatedAt : new Date(nowFn()).toISOString(),
          lastSweepAt: typeof rawSettings.lastSweepAt === 'string' ? rawSettings.lastSweepAt : null,
        }
      }
    } catch (err) {
      console.warn('[omnimux-trash] settings.json unreadable, keeping defaults in memory:', err?.message || err)
    }
    // Fail closed on corrupt index.json so subsequent mutations never overwrite surviving entries.
    const indexRes = await readJsonStrict(indexPath)
    if (indexRes.exists) {
      const rawIndex = indexRes.data
      if (rawIndex.version !== TRASH_INDEX_VERSION || !Array.isArray(rawIndex.items)) {
        throw new TrashError('trash-index-corrupt', '垃圾箱索引格式无效，已停止写入以避免数据丢失', 500)
      }
      revision = Number.isInteger(rawIndex.revision) && rawIndex.revision >= 0 ? rawIndex.revision : 0
      items = rawIndex.items.filter((row) => row && isValidTrashId(row.id) && isValidTrashKind(row.kind))
    }
    loaded = true
  }

  async function persistIndex() {
    revision += 1
    await atomicWriteJsonAsync(indexPath, {
      version: TRASH_INDEX_VERSION,
      revision,
      items,
    })
  }

  async function persistSettings() {
    await atomicWriteJsonAsync(settingsPath, settings)
  }

  function itemDirFor(trashId) {
    if (!isValidTrashId(trashId)) throw new TrashError('invalid-id', 'invalid trash item id', 400)
    const dir = path.resolve(itemsRoot, trashId)
    const base = path.resolve(itemsRoot)
    if (!dir.startsWith(base + path.sep)) {
      throw new TrashError('path-escape', 'trash item directory escapes root', 400)
    }
    return dir
  }

  async function removeStagedDir(trashId) {
    const dir = itemDirFor(trashId)
    try {
      await fsp.rm(dir, { recursive: true, force: true })
    } catch (err) {
      console.warn('[omnimux-trash] failed removing staged dir:', trashId, err?.message || err)
    }
  }

  async function sweepExpiredLocked(nowMs = nowFn(), opts = {}) {
    const persistWhenEmpty = opts.persistWhenEmpty !== false
    await ensureLoaded()
    const kept = []
    const expired = []
    for (const item of items) {
      if (item.expiresAt && Number.isFinite(Date.parse(item.expiresAt)) && Date.parse(item.expiresAt) <= nowMs) {
        expired.push(item)
      } else {
        kept.push(item)
      }
    }
    settings.lastSweepAt = new Date(nowMs).toISOString()
    if (expired.length === 0) {
      if (persistWhenEmpty) await persistSettings()
      return { purgedCount: 0 }
    }
    items = kept
    await persistIndex()
    await persistSettings()
    for (const item of expired) {
      const restorer = restorers.get(item.kind)
      if (typeof restorer?.onPurge === 'function') {
        try { await restorer.onPurge(item, { stagedDir: itemDirFor(item.id) }) } catch (err) {
          console.warn('[omnimux-trash] onPurge hook failed during sweep:', item.id, err?.message || err)
        }
      }
      await removeStagedDir(item.id)
    }
    emitChanged('sweep', { purgedCount: expired.length })
    return { purgedCount: expired.length }
  }

  /**
   * Register a domain restorer for one trash kind.
   * @param {string} kind
   * @param {{ restore?: Function, onPurge?: Function }} handler
   */
  function registerRestorer(kind, handler) {
    if (!isValidTrashKind(kind)) {
      throw new TrashError('invalid-kind', `unknown trash kind: ${kind}`, 400)
    }
    if (!handler || typeof handler !== 'object') {
      throw new TrashError('invalid-handler', 'restorer handler object is required', 400)
    }
    restorers.set(kind, handler)
    return () => {
      if (restorers.get(kind) === handler) restorers.delete(kind)
    }
  }

  /**
   * Move an asset snapshot (plus optional managed files inside trustedRoot) into Trash.
   * @param {{
   *   kind: string,
   *   sourcePlugin?: string,
   *   originalId?: string,
   *   title: string,
   *   subtitle?: string,
   *   category?: string,
   *   previewSourcePath?: string,
   *   previewDataUrl?: string,
   *   stagedSourceDir?: string,
   *   stagedFiles?: Array<{ sourcePath: string, relPath?: string }>,
   *   trustedRoot?: string,
   *   payload?: Record<string, unknown>,
   * }} input
   */
  function moveToTrash(input) {
    return serialize(async () => {
      await ensureLoaded()
      if (!input || typeof input !== 'object') {
        throw new TrashError('invalid-input', 'trash input object is required', 400)
      }
      if (!isValidTrashKind(input.kind)) {
        throw new TrashError('invalid-kind', `unsupported trash kind: ${input.kind}`, 400)
      }
      const title = safeString(input.title, 200) || safeString(input.originalId, 120) || '未命名内容'
      const trashId = makeTrashId()
      const stagedDir = itemDirFor(trashId)
      const stagedEntries = []
      let previewFile = null
      let previewDataUrl = null

      if (typeof input.previewDataUrl === 'string' && input.previewDataUrl.length > 0) {
        if (SAFE_PREVIEW_DATA_URL_RE.test(input.previewDataUrl) && input.previewDataUrl.length <= 256 * 1024) {
          previewDataUrl = input.previewDataUrl
        } else {
          console.debug('[omnimux-trash] previewDataUrl skipped (unsupported format or exceeds 256 KiB)')
        }
      }

      try {
        let dirCreated = false
        const ensureItemDir = async () => {
          if (!dirCreated) {
            await fsp.mkdir(stagedDir, { recursive: true, mode: 0o700 })
            dirCreated = true
          }
        }

        if (input.stagedSourceDir) {
          const realSrcDir = await assertContainedPath(input.stagedSourceDir, input.trustedRoot)
          if (realSrcDir) {
            const st = await fsp.stat(realSrcDir)
            if (st.isDirectory()) {
              const targetSub = path.join(stagedDir, 'dir')
              await ensureItemDir()
              const copied = await copyTreeSafe(realSrcDir, targetSub, realSrcDir)
              for (const rel of copied) {
                stagedEntries.push(path.posix.join('dir', rel))
              }
            }
          }
        }

        if (Array.isArray(input.stagedFiles) && input.stagedFiles.length > 0) {
          const filesDir = path.join(stagedDir, 'files')
          for (let i = 0; i < input.stagedFiles.length; i += 1) {
            const entry = input.stagedFiles[i]
            if (!entry || typeof entry.sourcePath !== 'string') continue
            const realSrc = await assertContainedPath(entry.sourcePath, input.trustedRoot)
            if (!realSrc) continue
            const st = await fsp.stat(realSrc)
            if (!st.isFile()) continue
            const fallbackName = path.basename(realSrc).replace(/[^A-Za-z0-9._-]/g, '_')
            const rel = entry.relPath ? safeRelPath(entry.relPath) : (SAFE_STAGE_NAME_RE.test(fallbackName) ? fallbackName : `file_${i}`)
            const destPath = path.join(filesDir, rel)
            await ensureItemDir()
            await fsp.mkdir(path.dirname(destPath), { recursive: true, mode: 0o700 })
            await fsp.copyFile(realSrc, destPath)
            stagedEntries.push(path.posix.join('files', rel))
          }
        }

        if (typeof input.previewSourcePath === 'string' && input.previewSourcePath.trim() && input.trustedRoot) {
          const realPreview = await assertContainedPath(input.previewSourcePath, input.trustedRoot)
          if (realPreview) {
            const st = await fsp.stat(realPreview)
            const ext = path.extname(realPreview).toLowerCase()
            if (st.isFile() && st.size <= MAX_PREVIEW_BYTES && Object.hasOwn(PREVIEW_MIME_BY_EXT, ext)) {
              const targetName = `preview${ext}`
              await ensureItemDir()
              await fsp.copyFile(realPreview, path.join(stagedDir, targetName))
              previewFile = targetName
            }
          }
        }

        const deletedAt = new Date(nowFn()).toISOString()
        const expiresAt = computeExpiresAt(deletedAt, settings.retentionDays)
        const record = {
          id: trashId,
          kind: input.kind,
          sourcePlugin: safeString(input.sourcePlugin, 64) || 'omnimux',
          originalId: safeString(input.originalId, 160),
          title,
          subtitle: safeString(input.subtitle, 200),
          category: safeString(input.category, 64),
          deletedAt,
          expiresAt,
          previewFile,
          previewDataUrl,
          stagedEntries,
          payload: input.payload && typeof input.payload === 'object' ? structuredClone(input.payload) : {},
        }
        items.push(record)
        await persistIndex()
        emitChanged('add', { id: trashId, kind: record.kind })
        return { item: clonePublicItem(record) }
      } catch (err) {
        await removeStagedDir(trashId)
        throw err
      }
    })
  }

  function list(filter = {}) {
    return serialize(async () => {
      await sweepExpiredLocked(nowFn(), { persistWhenEmpty: false })
      const kind = typeof filter.kind === 'string' && filter.kind.trim() && filter.kind !== 'all'
        ? filter.kind.trim()
        : ''
      const q = typeof filter.q === 'string' ? filter.q.trim().toLowerCase() : ''
      const countsByKind = summarizeCounts(items)
      const matched = items
        .filter((item) => {
          if (kind && item.kind !== kind) return false
          if (q) {
            const hay = `${item.title} ${item.subtitle} ${item.category} ${item.kind}`.toLowerCase()
            if (!hay.includes(q)) return false
          }
          return true
        })
        .sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt))
        .map(clonePublicItem)
      return {
        items: matched,
        settings: cloneSettings(settings),
        countsByKind,
        total: items.length,
        revision,
      }
    })
  }

  function getSettings() {
    return serialize(async () => {
      await ensureLoaded()
      return { settings: cloneSettings(settings) }
    })
  }

  function updateSettings(patch) {
    return serialize(async () => {
      await ensureLoaded()
      const nextDays = patch?.retentionDays
      if (!isValidRetentionDays(nextDays)) {
        throw new TrashError(
          'invalid-retention-days',
          `retentionDays must be one of ${ALLOWED_RETENTION_DAYS.join(', ')}`,
          400,
        )
      }
      settings.retentionDays = nextDays
      settings.updatedAt = new Date(nowFn()).toISOString()
      for (const item of items) {
        item.expiresAt = computeExpiresAt(item.deletedAt, nextDays)
      }
      await persistIndex()
      await persistSettings()
      const swept = await sweepExpiredLocked(nowFn())
      emitChanged('settings', { retentionDays: nextDays, purgedCount: swept.purgedCount })
      return { settings: cloneSettings(settings), purgedCount: swept.purgedCount }
    })
  }

  function restore(id) {
    return serialize(async () => {
      await ensureLoaded()
      if (!isValidTrashId(id)) throw new TrashError('invalid-id', 'invalid trash item id', 400)
      const index = items.findIndex((row) => row.id === id)
      if (index < 0) throw new TrashError('not-found', `trash item ${id} not found`, 404)
      const record = items[index]
      const stagedDir = itemDirFor(record.id)
      const hasStagedDir = await existsAsync(stagedDir)

      if (record.kind === 'published_app') {
        const appId = typeof record.payload?.appId === 'string' ? record.payload.appId : record.originalId
        const manifest = record.payload?.manifest
        if (!appId || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
          throw new TrashError('corrupt-item', 'published app manifest is missing', 422)
        }
        // Two-step ack: keep item in Trash until the browser confirms localStorage write.
        return {
          ok: true,
          pendingAck: true,
          item: clonePublicItem(record),
          clientAction: {
            type: 'restore-published-app',
            appId,
            manifest,
            trashId: record.id,
          },
        }
      }

      const restorer = restorers.get(record.kind)
      if (!restorer || typeof restorer.restore !== 'function') {
        throw new TrashError('restorer-unavailable', `no restorer registered for ${record.kind}`, 503)
      }

      // Restore MUST succeed before deleting the trash entry (fail-closed preservation).
      const restoreResult = await restorer.restore(structuredClone(record), {
        stagedDir: hasStagedDir ? stagedDir : null,
      })

      items.splice(index, 1)
      await persistIndex()
      await removeStagedDir(record.id)
      emitChanged('restore', { id: record.id, kind: record.kind })
      return {
        ok: true,
        item: clonePublicItem(record),
        ...(restoreResult && typeof restoreResult === 'object' ? { result: restoreResult } : {}),
      }
    })
  }

  function ackRestore(id) {
    return serialize(async () => {
      await ensureLoaded()
      if (!isValidTrashId(id)) throw new TrashError('invalid-id', 'invalid trash item id', 400)
      const index = items.findIndex((row) => row.id === id)
      if (index < 0) throw new TrashError('not-found', `trash item ${id} not found`, 404)
      const record = items[index]
      if (record.kind !== 'published_app') {
        throw new TrashError('invalid-kind', 'ackRestore is only valid for published_app items', 400)
      }
      items.splice(index, 1)
      await persistIndex()
      await removeStagedDir(record.id)
      emitChanged('restore', { id: record.id, kind: record.kind })
      return { ok: true, item: clonePublicItem(record) }
    })
  }

  function purge(id) {
    return serialize(async () => {
      await ensureLoaded()
      if (!isValidTrashId(id)) throw new TrashError('invalid-id', 'invalid trash item id', 400)
      const index = items.findIndex((row) => row.id === id)
      if (index < 0) throw new TrashError('not-found', `trash item ${id} not found`, 404)
      const record = items[index]
      const restorer = restorers.get(record.kind)
      if (typeof restorer?.onPurge === 'function') {
        try { await restorer.onPurge(structuredClone(record), { stagedDir: itemDirFor(record.id) }) } catch (err) {
          console.warn('[omnimux-trash] onPurge hook failed:', record.id, err?.message || err)
        }
      }
      items.splice(index, 1)
      await persistIndex()
      await removeStagedDir(record.id)
      emitChanged('purge', { id: record.id, kind: record.kind })
      return { ok: true, id: record.id }
    })
  }

  function empty(filter = {}) {
    return serialize(async () => {
      await ensureLoaded()
      if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
        throw new TrashError('invalid-input', 'empty filter must be an object', 400)
      }
      if (filter.kind !== undefined && filter.kind !== null && typeof filter.kind !== 'string') {
        throw new TrashError('invalid-kind', 'kind must be a string', 400)
      }
      const kind = typeof filter.kind === 'string' && filter.kind.trim() && filter.kind !== 'all'
        ? filter.kind.trim()
        : ''
      if (kind && !isValidTrashKind(kind)) {
        throw new TrashError('invalid-kind', `unsupported trash kind: ${kind}`, 400)
      }
      const removed = []
      const kept = []
      for (const item of items) {
        if (!kind || item.kind === kind) removed.push(item)
        else kept.push(item)
      }
      if (removed.length === 0) return { ok: true, purgedCount: 0 }
      items = kept
      await persistIndex()
      for (const item of removed) {
        const restorer = restorers.get(item.kind)
        if (typeof restorer?.onPurge === 'function') {
          try { await restorer.onPurge(structuredClone(item), { stagedDir: itemDirFor(item.id) }) } catch (err) {
            console.warn('[omnimux-trash] onPurge hook failed during empty:', item.id, err?.message || err)
          }
        }
        await removeStagedDir(item.id)
      }
      emitChanged('empty', { purgedCount: removed.length, ...(kind ? { kind } : {}) })
      return { ok: true, purgedCount: removed.length }
    })
  }

  function sweepExpired(nowMs) {
    return serialize(() => sweepExpiredLocked(nowMs))
  }

  function resolvePreview(id) {
    return serialize(async () => {
      await ensureLoaded()
      if (!isValidTrashId(id)) return null
      const record = items.find((row) => row.id === id)
      if (!record || !record.previewFile) return null
      const stagedDir = itemDirFor(record.id)
      const candidate = path.resolve(stagedDir, path.basename(record.previewFile))
      if (!candidate.startsWith(stagedDir + path.sep)) return null
      const ext = path.extname(candidate).toLowerCase()
      const mime = PREVIEW_MIME_BY_EXT[ext]
      if (!mime) return null
      try {
        const st = await fsp.lstat(candidate)
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_PREVIEW_BYTES) return null
        return { path: candidate, mime, size: st.size }
      } catch {
        return null
      }
    })
  }

  return {
    rootDir,
    registerRestorer,
    moveToTrash,
    list,
    getSettings,
    updateSettings,
    restore,
    ackRestore,
    purge,
    empty,
    sweepExpired,
    resolvePreview,
  }
}
