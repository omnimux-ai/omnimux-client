/**
 * Quick Prompts store backed by Asset Library `knowledge` (提示词) category folders.
 *
 * Each category maps to one managed folder asset under `$DSH_HOME/omnimux/assets/data/files/<id>/<group>/`,
 * and every prompt is stored as a standalone `.md` UTF-8 text file so users can browse,
 * edit, and snapshot versions right inside the Asset Library. A lightweight sidecar
 * index (`quick-prompts.json`) holds only UI metadata (pin state, order, float-bar visibility)
 * and the mapping from prompt IDs to managed `.md` files.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { atomicWriteFile } from '../../lib/host-kit.js'
import { isInsideDir } from '../ingest.js'
import { AssetsError } from '../mappings.js'
import { clampUtf16Safe } from '../utf16.js'

export const MAX_ITEMS = 2000
export const MAX_TITLE_LEN = 48
export const MAX_GROUP_LEN = 32
export const MAX_CONTENT_LEN = 16000
export const GROUP_SOURCE_PREFIX = 'quick-prompts:group:'
const IMPORT_CONCURRENCY = 16
const SUPPORTED_EXTS = new Set(['.md', '.markdown', '.txt'])
const PROMPT_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const FORBIDDEN_FILE_CHARS_RE = /[/\\:*?"<>|\u0000-\u001f\u007f]/g
const MIDDLE_DOT_RE = /·/g

export const DEFAULT_SEED_ITEMS = Object.freeze([
  Object.freeze({
    id: 'qp-analyze-only',
    title: '先分析别改代码',
    group: '通用',
    pinned: true,
    content: '先分析根因和可行方案，给出结论和依据，不要直接修改代码。',
  }),
  Object.freeze({
    id: 'qp-review-diff',
    title: '代码审查',
    group: '研发',
    pinned: true,
    content: '帮我审查当前改动：重点关注边界条件、潜在 Bug、性能问题和可维护性，按严重程度列出。',
  }),
  Object.freeze({
    id: 'qp-concise-summary',
    title: '精简总结',
    group: '通用',
    pinned: true,
    content: '请用简洁的要点总结以上结论、影响范围和下一步建议。',
  }),
  Object.freeze({
    id: 'qp-root-cause',
    title: '定位报错',
    group: '排查',
    pinned: true,
    content: '帮我定位这个问题的根因，先区分源码逻辑与运行时状态，给出验证步骤和修复建议：\n',
  }),
])

/**
 * Normalize single-line or multi-line user text within a character limit.
 * @param {unknown} value
 * @param {number} maxLen
 * @param {{ singleLine?: boolean }} [opts]
 */
function sanitizeText(value, maxLen, { singleLine = false } = {}) {
  if (typeof value !== 'string') return ''
  let text = value.replace(/\r\n?/g, '\n')
  if (singleLine) text = text.replace(/[\n\t]+/g, ' ').trim()
  else text = text.replace(/^\n+/, '')
  if (text.length > maxLen) text = clampUtf16Safe(text, maxLen)
  return text
}

/**
 * Sanitize a category name into a safe single-segment folder name.
 * @param {unknown} rawGroup
 */
export function sanitizeGroupFolderName(rawGroup) {
  const cleaned = sanitizeText(rawGroup, MAX_GROUP_LEN, { singleLine: true })
    .replace(FORBIDDEN_FILE_CHARS_RE, ' ')
    .replace(MIDDLE_DOT_RE, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
  return clampUtf16Safe(cleaned || '通用', MAX_GROUP_LEN).trim() || '通用'
}

/**
 * Sanitize a prompt title into a safe unique `.md` filename inside a group folder.
 * Collisions are checked case-insensitively to stay safe on APFS/NTFS.
 * @param {unknown} title
 * @param {string} id
 * @param {Set<string>} usedLower
 */
export function sanitizePromptFileName(title, id, usedLower = new Set()) {
  const baseRaw = sanitizeText(title, MAX_TITLE_LEN, { singleLine: true })
    .replace(FORBIDDEN_FILE_CHARS_RE, ' ')
    .replace(MIDDLE_DOT_RE, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
  const stem = clampUtf16Safe(baseRaw || id || 'prompt', 48).trim() || 'prompt'
  let candidate = `${stem}.md`
  if (usedLower.has(candidate.toLowerCase())) {
    const suffix = String(id || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || '1'
    candidate = `${stem}-${suffix}.md`
    let seq = 2
    while (usedLower.has(candidate.toLowerCase())) {
      candidate = `${stem}-${suffix}-${seq}.md`
      seq += 1
    }
  }
  usedLower.add(candidate.toLowerCase())
  return candidate
}

/**
 * Validate and normalize one incoming prompt item.
 * @param {unknown} raw
 * @param {number} [fallbackIndex]
 */
export function normalizePromptInput(raw, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = /** @type {Record<string, unknown>} */ (raw)
  const title = sanitizeText(input.title, MAX_TITLE_LEN, { singleLine: true })
  const content = sanitizeText(input.content, MAX_CONTENT_LEN, { singleLine: false })
  if (!title || !content.trim() || title.includes('\0') || content.includes('\0')) return null
  const rawId = typeof input.id === 'string' ? input.id.trim() : ''
  const id = rawId && PROMPT_ID_RE.test(rawId)
    ? rawId
    : `qp-${randomUUID().slice(0, 8)}-${fallbackIndex}`
  const groupRaw = sanitizeText(input.group || '通用', MAX_GROUP_LEN, { singleLine: true }) || '通用'
  if (groupRaw.includes('\0')) return null
  const group = groupRaw
  const pinned = input.pinned === true
  return { id, title, group, pinned, content }
}

function emptyGroupsMap() {
  return Object.create(null)
}

function emptyMeta() {
  return {
    version: 1,
    revision: 0,
    seeded: false,
    ui: { collapsed: true },
    groups: emptyGroupsMap(),
    items: [],
  }
}

function groupSourceOf(group) {
  return `${GROUP_SOURCE_PREFIX}${encodeURIComponent(group)}`
}

/**
 * Execute async worker tasks with bounded concurrency.
 * @template T
 * @param {T[]} list
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<void>} worker
 */
async function runWithConcurrency(list, limit, worker) {
  if (list.length === 0) return
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    for (;;) {
      const idx = cursor
      cursor += 1
      if (idx >= list.length) return
      await worker(list[idx], idx)
    }
  })
  await Promise.all(workers)
}

/**
 * @param {{
 *   library: any,
 *   paths: { dir: string, filesDir?: string, quickPromptsFile?: string },
 *   emitChanged?: (op: 'create' | 'update' | 'delete', asset: { id: string, type?: string }) => void,
 * }} deps
 */
export function createQuickPromptsStore(deps) {
  const { library, paths } = deps
  const indexFile = paths?.quickPromptsFile || resolve(paths?.dir || '', 'quick-prompts.json')
  const emitChanged = typeof deps.emitChanged === 'function' ? deps.emitChanged : () => {}

  /** @type {Promise<unknown>} */
  let lockChain = Promise.resolve()
  /** @type {{ version: number, revision: number, seeded: boolean, ui: { collapsed: boolean }, groups: Record<string, { assetId: string, fileId: string, folderName: string }>, items: Array<{ id: string, title: string, group: string, pinned: boolean, assetId: string, fileId: string, fileName: string }> } | null} */
  let cachedMeta = null

  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  function withLock(fn) {
    const run = lockChain.then(fn, fn)
    lockChain = run.then(() => undefined, () => undefined)
    return run
  }

  async function readMetaFromDisk() {
    let text
    try {
      text = await readFile(indexFile, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { state: 'missing', meta: emptyMeta() }
      throw error
    }
    try {
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { state: 'corrupt', meta: emptyMeta() }
      }
      return {
        state: 'ok',
        meta: {
          version: 1,
          revision: Number.isFinite(Number(parsed.revision)) ? Number(parsed.revision) : 0,
          seeded: parsed.seeded === true,
          ui: { collapsed: parsed?.ui?.collapsed !== false },
          groups: (() => {
            const safeGroups = emptyGroupsMap()
            if (parsed.groups && typeof parsed.groups === 'object' && !Array.isArray(parsed.groups)) {
              for (const [k, v] of Object.entries(parsed.groups)) {
                safeGroups[k] = v
              }
            }
            return safeGroups
          })(),
          items: Array.isArray(parsed.items)
            ? parsed.items.filter((row) => row && typeof row === 'object' && typeof row.id === 'string' && typeof row.fileName === 'string')
                .map((row) => ({
                  id: row.id,
                  title: sanitizeText(row.title, MAX_TITLE_LEN, { singleLine: true }) || row.id,
                  group: sanitizeText(row.group || '通用', MAX_GROUP_LEN, { singleLine: true }) || '通用',
                  pinned: row.pinned === true,
                  assetId: typeof row.assetId === 'string' ? row.assetId : '',
                  fileId: typeof row.fileId === 'string' ? row.fileId : '',
                  fileName: typeof row.fileName === 'string' ? row.fileName : '',
                }))
            : [],
        },
      }
    } catch (error) {
      console.warn('[omnimux-assets] quick-prompts index JSON corrupt; rebuilding from disk:', error?.message || error)
      return { state: 'corrupt', meta: emptyMeta() }
    }
  }

  async function writeMeta(meta) {
    await atomicWriteFile(indexFile, `${JSON.stringify(meta, null, 2)}\n`, {
      mode: 0o600,
      dirMode: 0o700,
      fsync: false,
    })
    cachedMeta = meta
  }

  function resolveGroupFolder(assetView) {
    if (!assetView || !Array.isArray(assetView.files) || assetView.files.length === 0) return null
    const dirFile = assetView.files.find((file) => file.kind === 'directory') ?? assetView.files[0]
    if (!dirFile || typeof dirFile.real_path !== 'string' || !dirFile.real_path) return null
    return {
      assetId: assetView.id,
      fileId: dirFile.id,
      folderName: dirFile.original_name || basename(dirFile.real_path),
      folderAbs: resolve(dirFile.real_path),
    }
  }

  /**
   * Verify a prompt file path stays strictly inside its managed category folder
   * (both lexically and after realpath symlink resolution when present).
   */
  async function resolveSafePromptPath(folderAbs, fileName) {
    const cleanName = basename(String(fileName || '').trim())
    if (!cleanName || cleanName !== fileName || cleanName === '.' || cleanName === '..' || /[/\\\u0000-\u001f\u007f]/.test(cleanName)) {
      throw new AssetsError('path-denied', 'prompt file name escapes category folder')
    }
    const candidate = resolve(folderAbs, cleanName)
    if (!isInsideDir(candidate, folderAbs)) {
      throw new AssetsError('path-denied', 'prompt file path escapes category folder')
    }
    const vaultReal = await realpath(paths.dir)
    const folderReal = await realpath(folderAbs)
    if (!isInsideDir(folderReal, vaultReal)) {
      throw new AssetsError('path-denied', 'category folder escapes assets vault')
    }
    try {
      const targetReal = await realpath(candidate)
      if (!isInsideDir(targetReal, folderReal)) {
        throw new AssetsError('path-denied', 'prompt file symlink escapes category folder')
      }
      return targetReal
    } catch (error) {
      if (error?.code === 'ENOENT') return resolve(folderReal, cleanName)
      throw error
    }
  }

  async function ensureGroupFolder(meta, groupName) {
    const group = sanitizeText(groupName || '通用', MAX_GROUP_LEN, { singleLine: true }) || '通用'
    const entry = meta.groups[group]
    if (entry?.assetId) {
      const existing = library.getView(entry.assetId)
      const resolved = resolveGroupFolder(existing)
      if (resolved) {
        await mkdir(resolved.folderAbs, { recursive: true, mode: 0o700 })
        meta.groups[group] = {
          assetId: resolved.assetId,
          fileId: resolved.fileId,
          folderName: resolved.folderName,
        }
        return { group, ...resolved }
      }
    }
    const source = groupSourceOf(group)
    const foundBySource = library.findBySource?.(source)
    if (foundBySource) {
      const existingView = library.getView(foundBySource.id)
      const resolved = resolveGroupFolder(existingView)
      if (resolved) {
        await mkdir(resolved.folderAbs, { recursive: true, mode: 0o700 })
        meta.groups[group] = {
          assetId: resolved.assetId,
          fileId: resolved.fileId,
          folderName: resolved.folderName,
        }
        return { group, ...resolved }
      }
    }
    const folderName = sanitizeGroupFolderName(group)
    const assetName = clampUtf16Safe(folderName === '通用' ? '常用提示词' : `提示词 ${folderName}`, 40).trim()
    const created = await library.createManagedFolderAsset({
      name: assetName,
      type: 'knowledge',
      description: `常用提示词分类：${group}`,
      tags: ['quick-prompts', group],
      source,
      folderName,
    })
    const resolved = resolveGroupFolder(created)
    if (!resolved) {
      throw new AssetsError('internal', 'failed to initialize prompt category folder')
    }
    meta.groups[group] = {
      assetId: resolved.assetId,
      fileId: resolved.fileId,
      folderName: resolved.folderName,
    }
    emitChanged('create', created)
    return { group, ...resolved }
  }

  async function pruneEmptyGroupAsset(meta, groupName) {
    const entry = meta.groups[groupName]
    if (!entry?.assetId) {
      delete meta.groups[groupName]
      return false
    }
    const stillUsed = meta.items.some((item) => item.group === groupName)
    if (stillUsed) return false
    const rawAsset = library.get?.(entry.assetId)
    if (!rawAsset || !String(rawAsset.source || '').startsWith(GROUP_SOURCE_PREFIX)) {
      delete meta.groups[groupName]
      return false
    }
    const view = library.getView(entry.assetId)
    const resolved = resolveGroupFolder(view)
    if (resolved) {
      try {
        const files = await readdir(resolved.folderAbs)
        const visible = files.filter((name) => !name.startsWith('.'))
        if (visible.length > 0) return false
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    delete meta.groups[groupName]
    library.remove(rawAsset.id)
    emitChanged('delete', { id: rawAsset.id, type: rawAsset.type || 'knowledge' })
    return true
  }

  function usedFileNamesInGroup(meta, group, excludeId = '') {
    const used = new Set()
    for (const item of meta.items) {
      if (item.group === group && item.id !== excludeId && item.fileName) {
        used.add(item.fileName.toLowerCase())
      }
    }
    return used
  }

  async function ensureSeededUnlocked() {
    const disk = await readMetaFromDisk()
    if (disk.state === 'ok') {
      cachedMeta = disk.meta
      return disk.meta
    }
    if (disk.state === 'corrupt') {
      const recovered = disk.meta
      recovered.seeded = true
      await writeMeta(recovered)
      return recovered
    }
    // First run (`ENOENT`): seed the 4 generic built-in prompts as real .md files.
    const meta = emptyMeta()
    meta.seeded = true
    meta.revision = 1
    for (const seed of DEFAULT_SEED_ITEMS) {
      const folder = await ensureGroupFolder(meta, seed.group)
      const used = usedFileNamesInGroup(meta, seed.group)
      const fileName = sanitizePromptFileName(seed.title, seed.id, used)
      const targetPath = await resolveSafePromptPath(folder.folderAbs, fileName)
      await atomicWriteFile(targetPath, seed.content, { mode: 0o600, fsync: false })
      meta.items.push({
        id: seed.id,
        title: seed.title,
        group: seed.group,
        pinned: seed.pinned,
        assetId: folder.assetId,
        fileId: folder.fileId,
        fileName,
      })
    }
    await writeMeta(meta)
    library.bumpRevision?.()
    return meta
  }

  async function loadUnlocked() {
    const meta = await ensureSeededUnlocked()
    const nextItems = []
    const itemsOut = []
    const trackedByFolder = new Map()
    let dirty = false

    // 1. Read every indexed prompt directly from its live `.md` file.
    for (const entry of meta.items) {
      const view = entry.assetId ? library.getView(entry.assetId) : null
      const folder = resolveGroupFolder(view)
      if (!folder) {
        dirty = true
        continue
      }
      let targetPath
      try {
        targetPath = await resolveSafePromptPath(folder.folderAbs, entry.fileName)
      } catch (error) {
        console.warn('[omnimux-assets:quick-prompts] skipping invalid prompt path:', entry.fileName, error instanceof Error ? error.message : String(error))
        dirty = true
        continue
      }
      let content
      try {
        content = await readFile(targetPath, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') {
          dirty = true
          continue
        }
        throw error
      }
      if (content.includes('\0') || !content.trim()) {
        dirty = true
        continue
      }
      const normalized = {
        ...entry,
        assetId: folder.assetId,
        fileId: folder.fileId,
      }
      nextItems.push(normalized)
      itemsOut.push({
        id: normalized.id,
        title: normalized.title,
        group: normalized.group,
        pinned: normalized.pinned,
        content: sanitizeText(content, MAX_CONTENT_LEN, { singleLine: false }),
        assetId: normalized.assetId,
        fileId: normalized.fileId,
        fileName: normalized.fileName,
      })
      if (!trackedByFolder.has(folder.folderAbs)) trackedByFolder.set(folder.folderAbs, new Set())
      trackedByFolder.get(folder.folderAbs).add(normalized.fileName.toLowerCase())
      if (!meta.groups[normalized.group]) {
        meta.groups[normalized.group] = {
          assetId: folder.assetId,
          fileId: folder.fileId,
          folderName: folder.folderName,
        }
        dirty = true
      }
    }

    // 2. Discover new `.md`/`.txt` files added directly inside managed group folders.
    const knownAssets = library.list({ type: 'knowledge' })
    for (const asset of knownAssets) {
      if (!String(asset.source || '').startsWith(GROUP_SOURCE_PREFIX)) continue
      const folder = resolveGroupFolder(asset)
      if (!folder) continue
      const rawGroupEncoded = String(asset.source).slice(GROUP_SOURCE_PREFIX.length)
      let rawGroup
      try {
        rawGroup = decodeURIComponent(rawGroupEncoded)
      } catch (error) {
        console.warn('[omnimux-assets:quick-prompts] skipping malformed group source:', asset.source, error instanceof Error ? error.message : String(error))
        continue
      }
      const groupName = sanitizeText(rawGroup || '通用', MAX_GROUP_LEN, { singleLine: true }) || '通用'
      if (!meta.groups[groupName]) {
        meta.groups[groupName] = {
          assetId: folder.assetId,
          fileId: folder.fileId,
          folderName: folder.folderName,
        }
        dirty = true
      }
      let dirEntries
      try {
        dirEntries = await readdir(folder.folderAbs, { withFileTypes: true })
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      const seenNames = trackedByFolder.get(folder.folderAbs) ?? new Set()
      for (const dirent of dirEntries) {
        if (!dirent.isFile() || dirent.name.startsWith('.')) continue
        const ext = extname(dirent.name).toLowerCase()
        if (!SUPPORTED_EXTS.has(ext)) continue
        if (seenNames.has(dirent.name.toLowerCase())) continue
        if (nextItems.length >= MAX_ITEMS) break
        let targetPath
        try {
          targetPath = await resolveSafePromptPath(folder.folderAbs, dirent.name)
        } catch (error) {
          console.warn('[omnimux-assets:quick-prompts] skipping unsafe manual prompt file:', dirent.name, error instanceof Error ? error.message : String(error))
          continue
        }
        let content
        try {
          content = await readFile(targetPath, 'utf8')
        } catch (error) {
          if (error?.code === 'ENOENT') continue
          throw error
        }
        if (content.includes('\0') || !content.trim()) continue
        const stem = basename(dirent.name, ext)
        const id = `qp-${randomUUID().slice(0, 8)}`
        const title = sanitizeText(stem, MAX_TITLE_LEN, { singleLine: true }) || id
        const record = {
          id,
          title,
          group: groupName,
          pinned: false,
          assetId: folder.assetId,
          fileId: folder.fileId,
          fileName: dirent.name,
        }
        nextItems.push(record)
        itemsOut.push({
          ...record,
          content: sanitizeText(content, MAX_CONTENT_LEN, { singleLine: false }),
        })
        seenNames.add(dirent.name.toLowerCase())
        dirty = true
      }
    }

    if (dirty) {
      meta.items = nextItems
      meta.revision += 1
      await writeMeta(meta)
    }

    return {
      version: 1,
      rev: meta.revision,
      lrev: library.revision(),
      ui: { collapsed: meta.ui.collapsed === true },
      items: itemsOut,
    }
  }

  function snapshotPayload(meta, itemsOut) {
    return {
      version: 1,
      rev: meta.revision,
      lrev: library.revision(),
      ui: { collapsed: meta.ui.collapsed === true },
      items: itemsOut,
    }
  }

  async function load() {
    return withLock(() => loadUnlocked())
  }

  async function upsertItem(input) {
    return withLock(async () => {
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      const incomingId = typeof input?.id === 'string' ? input.id.trim() : ''
      const existingIdx = incomingId ? meta.items.findIndex((item) => item.id === incomingId) : -1
      const id = existingIdx >= 0 ? meta.items[existingIdx].id : `qp-${randomUUID().slice(0, 8)}`
      const normalized = normalizePromptInput({ ...input, id })
      if (!normalized) {
        throw new AssetsError('prompt-invalid', '标题和提示词内容不能为空')
      }
      if (existingIdx < 0 && meta.items.length >= MAX_ITEMS) {
        throw new AssetsError('prompt-limit-reached', `最多支持保存 ${MAX_ITEMS} 条提示词`)
      }

      const prevRecord = existingIdx >= 0 ? meta.items[existingIdx] : null
      const targetFolder = await ensureGroupFolder(meta, normalized.group)
      const used = usedFileNamesInGroup(meta, normalized.group, id)
      const fileName = sanitizePromptFileName(normalized.title, id, used)
      const nextPath = await resolveSafePromptPath(targetFolder.folderAbs, fileName)
      await atomicWriteFile(nextPath, normalized.content, { mode: 0o600, fsync: false })

      const sameCaseInsensitivePath = prevRecord
        && prevRecord.group === normalized.group
        && prevRecord.fileName.toLowerCase() === fileName.toLowerCase()
      if (prevRecord && !sameCaseInsensitivePath && (prevRecord.group !== normalized.group || prevRecord.fileName !== fileName)) {
        const oldView = prevRecord.assetId ? library.getView(prevRecord.assetId) : null
        const oldFolder = resolveGroupFolder(oldView)
        if (oldFolder) {
          const oldPath = await resolveSafePromptPath(oldFolder.folderAbs, prevRecord.fileName)
          if (oldPath.toLowerCase() !== nextPath.toLowerCase()) {
            try {
              await unlink(oldPath)
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error
            }
          }
        }
      }

      const nextMetaItem = {
        id,
        title: normalized.title,
        group: normalized.group,
        pinned: normalized.pinned,
        assetId: targetFolder.assetId,
        fileId: targetFolder.fileId,
        fileName,
      }
      const nextOutItem = { ...nextMetaItem, content: normalized.content }

      if (existingIdx >= 0) {
        meta.items[existingIdx] = nextMetaItem
        current.items[existingIdx] = nextOutItem
      } else {
        meta.items.push(nextMetaItem)
        current.items.push(nextOutItem)
      }

      if (prevRecord && prevRecord.group !== normalized.group) {
        await pruneEmptyGroupAsset(meta, prevRecord.group)
      }

      meta.revision += 1
      await writeMeta(meta)
      library.bumpRevision?.()
      emitChanged(existingIdx >= 0 ? 'update' : 'create', { id: targetFolder.assetId, type: 'knowledge' })
      return { item: nextOutItem, data: snapshotPayload(meta, current.items) }
    })
  }

  async function deleteItem(id) {
    return withLock(async () => {
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      const targetId = typeof id === 'string' ? id.trim() : ''
      const idx = meta.items.findIndex((item) => item.id === targetId)
      if (idx < 0) {
        throw new AssetsError('prompt-not-found', `prompt ${targetId || '(empty)'} not found`)
      }
      const removed = meta.items[idx]
      const view = removed.assetId ? library.getView(removed.assetId) : null
      const folder = resolveGroupFolder(view)
      if (folder) {
        const targetPath = await resolveSafePromptPath(folder.folderAbs, removed.fileName)
        try {
          await unlink(targetPath)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
      meta.items.splice(idx, 1)
      current.items.splice(idx, 1)
      await pruneEmptyGroupAsset(meta, removed.group)
      meta.revision += 1
      await writeMeta(meta)
      library.bumpRevision?.()
      emitChanged('delete', { id: removed.assetId || targetId, type: 'knowledge' })
      return { id: removed.id, data: snapshotPayload(meta, current.items) }
    })
  }

  async function togglePin(id, explicitPinned) {
    return withLock(async () => {
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      const targetId = typeof id === 'string' ? id.trim() : ''
      const idx = meta.items.findIndex((item) => item.id === targetId)
      if (idx < 0) {
        throw new AssetsError('prompt-not-found', `prompt ${targetId || '(empty)'} not found`)
      }
      const nextPinned = typeof explicitPinned === 'boolean' ? explicitPinned : !meta.items[idx].pinned
      meta.items[idx].pinned = nextPinned
      current.items[idx].pinned = nextPinned
      meta.revision += 1
      await writeMeta(meta)
      emitChanged('update', { id: meta.items[idx].assetId || targetId, type: 'knowledge' })
      return { item: current.items[idx], data: snapshotPayload(meta, current.items) }
    })
  }

  async function moveItem(id, direction) {
    return withLock(async () => {
      if (direction !== 'up' && direction !== 'down') {
        throw new AssetsError('prompt-invalid', 'direction must be up or down')
      }
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      const targetId = typeof id === 'string' ? id.trim() : ''
      const idx = meta.items.findIndex((item) => item.id === targetId)
      if (idx < 0) {
        throw new AssetsError('prompt-not-found', `prompt ${targetId || '(empty)'} not found`)
      }
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1
      if (targetIdx >= 0 && targetIdx < meta.items.length) {
        const [movedMeta] = meta.items.splice(idx, 1)
        meta.items.splice(targetIdx, 0, movedMeta)
        const [movedOut] = current.items.splice(idx, 1)
        current.items.splice(targetIdx, 0, movedOut)
        meta.revision += 1
        await writeMeta(meta)
        emitChanged('update', { id: movedMeta.assetId || targetId, type: 'knowledge' })
      }
      return { data: snapshotPayload(meta, current.items) }
    })
  }

  async function setUiState(patch) {
    return withLock(async () => {
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      if (patch && typeof patch === 'object' && typeof patch.collapsed === 'boolean') {
        meta.ui.collapsed = patch.collapsed
        meta.revision += 1
        await writeMeta(meta)
        emitChanged('update', { id: 'quick-prompts', type: 'knowledge' })
      }
      return { data: snapshotPayload(meta, current.items) }
    })
  }

  async function exportData() {
    const current = await load()
    return {
      version: 1,
      ui: { collapsed: current.ui.collapsed === true },
      items: current.items.map((item) => ({
        id: item.id,
        title: item.title,
        group: item.group,
        pinned: item.pinned === true,
        content: item.content,
      })),
    }
  }

  async function importData(rawInput, opts = {}) {
    const mode = opts?.mode === 'replace' ? 'replace' : 'merge'
    const rawItems = Array.isArray(rawInput)
      ? rawInput
      : (rawInput && typeof rawInput === 'object' && Array.isArray(rawInput.items) ? rawInput.items : null)
    if (!rawItems) {
      throw new AssetsError('prompt-invalid', '导入 JSON 必须是提示词数组或包含 items 数组的对象')
    }
    if (rawItems.length > MAX_ITEMS) {
      throw new AssetsError('prompt-limit-reached', `单次最多导入 ${MAX_ITEMS} 条提示词`)
    }

    const incomingUi = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) && typeof rawInput.ui?.collapsed === 'boolean'
      ? rawInput.ui.collapsed
      : undefined

    return withLock(async () => {
      const current = await loadUnlocked()
      const meta = cachedMeta || emptyMeta()
      const prevItems = [...meta.items]

      let skipped = 0
      const normalizedIncoming = []
      const seenIncomingIds = new Set()
      for (let i = 0; i < rawItems.length; i += 1) {
        const norm = normalizePromptInput(rawItems[i], i)
        if (!norm) {
          skipped += 1
          continue
        }
        if (seenIncomingIds.has(norm.id)) {
          norm.id = `qp-${randomUUID().slice(0, 8)}-${i}`
        }
        seenIncomingIds.add(norm.id)
        normalizedIncoming.push(norm)
      }

      if (normalizedIncoming.length === 0 && mode === 'merge') {
        throw new AssetsError('prompt-invalid', '未解析出有效提示词条目')
      }

      const nextMetaItems = mode === 'replace' ? [] : meta.items.map((item) => ({ ...item }))
      const nextOutItems = mode === 'replace' ? [] : current.items.map((item) => ({ ...item }))
      const byId = new Map()
      const byGroupTitle = new Map()
      const usedByGroup = new Map()

      const trackUsed = (group, fileName) => {
        if (!usedByGroup.has(group)) usedByGroup.set(group, new Set())
        usedByGroup.get(group).add(fileName.toLowerCase())
      }

      nextMetaItems.forEach((item, idx) => {
        byId.set(item.id, idx)
        byGroupTitle.set(`${item.group}\u0000${item.title.toLowerCase()}`, idx)
        trackUsed(item.group, item.fileName)
      })

      // Ensure every required category folder asset once before writing files.
      const uniqueGroups = [...new Set(normalizedIncoming.map((item) => item.group))]
      const foldersByGroup = new Map()
      for (const group of uniqueGroups) {
        foldersByGroup.set(group, await ensureGroupFolder(meta, group))
      }

      let imported = 0
      let updated = 0
      const writeJobs = []
      const stalePaths = []

      for (const incoming of normalizedIncoming) {
        const folder = foldersByGroup.get(incoming.group)
        const gtKey = `${incoming.group}\u0000${incoming.title.toLowerCase()}`
        const matchIdx = mode === 'merge'
          ? (byId.has(incoming.id) ? byId.get(incoming.id) : (byGroupTitle.has(gtKey) ? byGroupTitle.get(gtKey) : -1))
          : -1

        if (matchIdx >= 0) {
          const prev = nextMetaItems[matchIdx]
          const used = usedByGroup.get(incoming.group) ?? new Set()
          if (prev.group === incoming.group) used.delete(prev.fileName.toLowerCase())
          const fileName = sanitizePromptFileName(incoming.title, prev.id, used)
          trackUsed(incoming.group, fileName)
          const sameCaseInsensitive = prev.group === incoming.group && prev.fileName.toLowerCase() === fileName.toLowerCase()
          if (!sameCaseInsensitive && (prev.group !== incoming.group || prev.fileName !== fileName)) {
            const oldView = prev.assetId ? library.getView(prev.assetId) : null
            const oldFolder = resolveGroupFolder(oldView)
            if (oldFolder) {
              stalePaths.push(await resolveSafePromptPath(oldFolder.folderAbs, prev.fileName))
            }
          }
          const updatedMeta = {
            id: prev.id,
            title: incoming.title,
            group: incoming.group,
            pinned: incoming.pinned,
            assetId: folder.assetId,
            fileId: folder.fileId,
            fileName,
          }
          const oldGtKey = `${prev.group}\u0000${prev.title.toLowerCase()}`
          byGroupTitle.delete(oldGtKey)
          byGroupTitle.set(gtKey, matchIdx)
          nextMetaItems[matchIdx] = updatedMeta
          nextOutItems[matchIdx] = { ...updatedMeta, content: incoming.content }
          writeJobs.push({ folderAbs: folder.folderAbs, fileName, content: incoming.content })
          updated += 1
        } else {
          if (nextMetaItems.length >= MAX_ITEMS) {
            skipped += 1
            continue
          }
          if (!usedByGroup.has(incoming.group)) usedByGroup.set(incoming.group, new Set())
          const fileName = sanitizePromptFileName(incoming.title, incoming.id, usedByGroup.get(incoming.group))
          const addedMeta = {
            id: incoming.id,
            title: incoming.title,
            group: incoming.group,
            pinned: incoming.pinned,
            assetId: folder.assetId,
            fileId: folder.fileId,
            fileName,
          }
          const idx = nextMetaItems.length
          nextMetaItems.push(addedMeta)
          nextOutItems.push({ ...addedMeta, content: incoming.content })
          byId.set(addedMeta.id, idx)
          byGroupTitle.set(gtKey, idx)
          writeJobs.push({ folderAbs: folder.folderAbs, fileName, content: incoming.content })
          imported += 1
        }
      }

      const keepPathsLower = new Set()
      for (const job of writeJobs) {
        const resolvedJobPath = await resolveSafePromptPath(job.folderAbs, job.fileName)
        keepPathsLower.add(resolvedJobPath.toLowerCase())
      }
      if (mode === 'replace') {
        for (const prev of prevItems) {
          const oldView = prev.assetId ? library.getView(prev.assetId) : null
          const oldFolder = resolveGroupFolder(oldView)
          if (!oldFolder) continue
          const oldPath = await resolveSafePromptPath(oldFolder.folderAbs, prev.fileName)
          if (!keepPathsLower.has(oldPath.toLowerCase())) stalePaths.push(oldPath)
        }
      }
      const uniqueStalePaths = [...new Set(stalePaths)].filter((p) => !keepPathsLower.has(p.toLowerCase()))

      await runWithConcurrency(writeJobs, IMPORT_CONCURRENCY, async (job) => {
        const targetPath = await resolveSafePromptPath(job.folderAbs, job.fileName)
        await atomicWriteFile(targetPath, job.content, { mode: 0o600, fsync: false })
      })

      await runWithConcurrency(uniqueStalePaths, IMPORT_CONCURRENCY, async (oldPath) => {
        try {
          await unlink(oldPath)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      })

      meta.items = nextMetaItems
      if (mode === 'replace' && typeof incomingUi === 'boolean') {
        meta.ui.collapsed = incomingUi
      }
      const affectedGroups = new Set(prevItems.map((item) => item.group))
      for (const g of affectedGroups) {
        await pruneEmptyGroupAsset(meta, g)
      }
      meta.revision += 1
      await writeMeta(meta)
      library.bumpRevision?.()
      emitChanged('update', { id: 'quick-prompts', type: 'knowledge' })

      return {
        ok: true,
        mode,
        imported,
        updated,
        skipped,
        total: nextMetaItems.length,
        data: snapshotPayload(meta, nextOutItems),
      }
    })
  }

  return {
    indexFile,
    load,
    upsertItem,
    deleteItem,
    togglePin,
    moveItem,
    setUiState,
    exportData,
    importData,
  }
}
