/**
 * Product library: named sellable objects with managed multi-format media refs
 * and live Asset Library reference indexes (`source: 'asset-ref'`).
 *
 * RED LINE: this store never copies, moves, or deletes anything under an
 * asset-library reference or external original path. Writes reject unavailable
 * paths and unresolvable new asset references; persisted references that later
 * disappear are preserved on edit view and explicitly degraded as `missing`.
 * HTTP and tools MUST both call this module — no second normalizer.
 */
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { atomicWriteFileSync } from '../lib/host-kit.js'
import { emptyBrandStrategy, isDigitalProduct, isPlainStrategy, normalizeBrandStrategy, summarizeBrandStrategy } from './brand-strategy.js'
import { ProductsError } from './errors.js'
import { createProductTopicStore } from './topic-store.js'
import {
  TEXT_FILE_MAX_BYTES,
  assetRefKeyOf,
  bucketOf,
  extOf,
  isCoverEligibleMedia,
  isTextPreviewExt,
  normalizeSubPath,
  previewMimeOf,
} from './media-types.js'

const DEFAULT_FS = {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
}

export { emptyBrandStrategy, isDigitalProduct, isPlainStrategy, normalizeBrandStrategy }
export { ProductsError, bucketOf, previewMimeOf }
export const PRODUCT_KINDS = Object.freeze(['physical', 'digital'])
export const PRODUCT_STATUSES = Object.freeze(['active', 'importing', 'import_failed'])
export const IMPORT_STALE_MS = 10 * 60 * 1000
export const CITE_PREFIX = '产品'

const KIND_SET = new Set(PRODUCT_KINDS)
const STATUS_SET = new Set(PRODUCT_STATUSES)
const NAME_MAX = 40
const TEXT_MAX = 4000
const CATEGORIES_MAX = 5
const HANDLE_FORBIDDEN = /[/\u0000-\u001f]/
const REF_ID_FORBIDDEN = /[/\\\x00-\x1f\x7f]/
const DIR_SCAN_MAX = 2000
const DIR_INLINE_PREVIEW_MAX = 100
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })

/**
 * Persist source: only `manual` is legal in P1. url-import / brand-analysis
 * and anything else collapse to manual (no fetch / no analysis store).
 * @param {unknown} _source
 */
export function normalizeSource(_source) {
  return 'manual'
}

/**
 * Deep-clone a persisted strategy so UI mutations cannot poke the in-memory store.
 * @param {unknown} value
 */
function cloneStrategy(value) {
  if (value == null) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

/**
 * Hydrate path: illegal / empty strategy → null, never throw.
 * @param {unknown} value
 */
function hydrateBrandStrategy(value) {
  try {
    return normalizeBrandStrategy(value)
  } catch (error) {
    if (error instanceof ProductsError && error.code === 'brand-strategy-invalid') return null
    throw error
  }
}

/**
 * @param {'prd' | 'med'} prefix
 */
export function newRecordId(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
}

/**
 * @param {unknown} value
 */
function str(value) {
  return typeof value === 'string' ? value : ''
}

function isSafeRefId(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return Boolean(trimmed) && trimmed !== '.' && trimmed !== '..' && !REF_ID_FORBIDDEN.test(trimmed)
}

/**
 * Whether a media input item uses the asset-library reference index format.
 * @param {unknown} item
 */
export function isAssetRefInput(item) {
  if (!item || typeof item !== 'object') return false
  return item.source === 'asset-ref'
    || (item.asset_ref !== undefined && item.asset_ref !== null && typeof item.asset_ref === 'object')
    || (typeof item.asset_id === 'string' && item.asset_id.trim() !== '')
}

/**
 * @param {unknown} kind
 */
export function normalizeKind(kind) {
  const raw = str(kind).trim()
  if (raw === '') return 'physical'
  if (!KIND_SET.has(raw)) throw new ProductsError('kind-invalid', `unknown product kind; expected one of: ${PRODUCT_KINDS.join(', ')}`)
  return raw
}

/**
 * Display name: trim 1–40, no slash / control chars.
 * @param {unknown} name
 */
export function normalizeName(name) {
  const trimmed = str(name).trim()
  if (!trimmed) throw new ProductsError('name-required', 'display name is required')
  if (trimmed.length > NAME_MAX) throw new ProductsError('name-invalid', `display name must be at most ${NAME_MAX} characters`)
  if (HANDLE_FORBIDDEN.test(trimmed)) throw new ProductsError('name-invalid', 'display name cannot contain slashes or control characters')
  return trimmed
}

/**
 * @param {unknown} value
 * @param {string} field
 */
export function normalizeText(value, field) {
  const text = str(value)
  if (text.length > TEXT_MAX) throw new ProductsError('text-too-long', `${field} must be at most ${TEXT_MAX} characters`)
  return text
}

/**
 * @param {unknown} categories
 * @returns {string[]}
 */
export function normalizeCategories(categories) {
  if (categories == null) return []
  if (typeof categories === 'string') {
    return normalizeCategories(categories.split(/[,，]/))
  }
  if (!Array.isArray(categories)) throw new ProductsError('categories-invalid', 'categories must be an array of strings')
  const out = []
  const seen = new Set()
  for (const item of categories) {
    const tag = str(item).trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= CATEGORIES_MAX) break
  }
  return out
}

/**
 * A restored product may retain its name but receive a distinct handle.
 * @param {string} name
 */
export function handleOf(name) {
  return name.trim().replace(/\s+/g, ' ')
}

/**
 * @param {string} name
 */
export function citeOf(name) {
  return `@${CITE_PREFIX}/${name}`
}

/**
 * Agent create: name is checked separately.
 * Physical → selling_points or description.
 * Digital → link, persisted-shaped brand_strategy, selling_points, or description.
 * HTTP/UI create may omit copy.
 * @param {{
 *   kind?: unknown,
 *   selling_points?: unknown,
 *   description?: unknown,
 *   link?: unknown,
 *   brand_strategy?: unknown,
 * }} input
 */
export function assertAgentContent(input) {
  const points = str(input?.selling_points).trim()
  const description = str(input?.description).trim()
  if (points || description) return
  const digital = input?.kind === 'digital'
  if (digital) {
    if (str(input?.link).trim()) return
    try {
      if (normalizeBrandStrategy(input?.brand_strategy)) return
    } catch {
      // invalid strategy is not content
    }
  }
  throw new ProductsError(
    'content-required',
    digital
      ? 'digital products need link, brand_strategy, selling_points, or description'
      : 'selling_points or description is required',
  )
}

/**
 * One-layer read-only directory scan for product folder materials.
 * Ignores `.DS_Store`, skips symlinks, caps at `maxEntries`.
 * @param {string} absDir
 * @param {string} prefix
 * @param {typeof DEFAULT_FS} fs
 * @param {number} [maxEntries]
 */
export function scanProductDir(absDir, prefix = '', fs = DEFAULT_FS, maxEntries = DIR_SCAN_MAX) {
  let names
  try {
    names = fs.readdirSync(absDir)
  } catch {
    return []
  }
  const cleanPrefix = normalizeSubPath(prefix) || ''
  const entries = []
  for (const name of names) {
    if (entries.length >= maxEntries) break
    if (name === '.DS_Store') continue
    const childPath = join(absDir, name)
    let info
    try {
      info = fs.lstatSync ? fs.lstatSync(childPath) : fs.statSync(childPath)
      if (info.isSymbolicLink?.()) continue
    } catch {
      continue
    }
    const isDir = info.isDirectory()
    const ext = isDir ? '' : extOf(name)
    const rel = cleanPrefix ? `${cleanPrefix}/${name}` : name
    entries.push({
      name,
      relative_path: rel,
      real_path: childPath,
      ext,
      size: isDir ? 0 : (Number(info.size) || 0),
      mtime: new Date(typeof info.mtimeMs === 'number' ? info.mtimeMs : 0).toISOString(),
      is_dir: isDir,
      kind: isDir ? 'directory' : bucketOf(ext),
    })
  }
  entries.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return entries
}

/**
 * Verify a relative sub-path stays strictly inside `rootPath` with no symlink escape.
 * @param {string} rootPath
 * @param {string} subPath
 * @param {typeof DEFAULT_FS} fs
 */
function resolveLocalSubPath(rootPath, subPath, fs) {
  const cleaned = normalizeSubPath(subPath)
  if (cleaned === null) throw new ProductsError('path-denied', 'invalid sub path')
  if (cleaned === '') return rootPath
  let rootReal
  try {
    rootReal = fs.realpathSync ? fs.realpathSync(rootPath) : resolve(rootPath)
  } catch {
    throw new ProductsError('path-not-found', 'folder root does not exist')
  }
  const parts = cleaned.split('/')
  let cur = rootReal
  for (let i = 0; i < parts.length; i += 1) {
    cur = join(cur, parts[i])
    let st
    try {
      st = fs.lstatSync ? fs.lstatSync(cur) : fs.statSync(cur)
    } catch {
      throw new ProductsError('path-not-found', 'sub path does not exist')
    }
    if (st.isSymbolicLink?.()) {
      throw new ProductsError('path-denied', 'symlinked sub path is not allowed')
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new ProductsError('path-not-dir', 'ancestor segment is not a directory')
    }
  }
  let real
  try {
    real = fs.realpathSync ? fs.realpathSync(cur) : resolve(cur)
  } catch {
    throw new ProductsError('path-not-found', 'sub path does not exist')
  }
  if (real !== rootReal && !real.startsWith(rootReal + sep)) {
    throw new ProductsError('path-denied', 'sub path escapes folder root')
  }
  return real
}

async function resolveLocalSubPathAsync(rootPath, subPath) {
  const cleaned = normalizeSubPath(subPath)
  if (cleaned === null) throw new ProductsError('path-denied', 'invalid sub path')
  if (cleaned === '') return realpath(rootPath)
  let rootReal
  try {
    rootReal = await realpath(rootPath)
  } catch {
    throw new ProductsError('path-not-found', 'folder root does not exist')
  }
  const resolved = resolve(rootReal, cleaned)
  if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
    throw new ProductsError('path-denied', 'sub path escapes folder root')
  }
  const parts = cleaned.split('/')
  let cur = rootReal
  for (let i = 0; i < parts.length; i += 1) {
    cur = join(cur, parts[i])
    let st
    try {
      const { lstat } = await import('node:fs/promises')
      st = await lstat(cur)
    } catch {
      throw new ProductsError('path-not-found', 'sub path does not exist')
    }
    if (st.isSymbolicLink()) {
      throw new ProductsError('path-denied', 'symlinked sub path is not allowed')
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new ProductsError('path-not-dir', 'ancestor segment is not a directory')
    }
  }
  const real = await realpath(cur)
  if (real !== rootReal && !real.startsWith(rootReal + sep)) {
    throw new ProductsError('path-denied', 'sub path escapes folder root')
  }
  return real
}

/**
 * Visible local media probe: missing path → hidden (record stays on disk JSON).
 * Accepts both regular files and directories (rejecting symlinks).
 * @param {string} realPath
 * @param {typeof DEFAULT_FS} fs
 * @param {string} [storedName]
 */
function localMediaView(realPath, fs, storedName = '') {
  const path = str(realPath).trim()
  if (!path) return null
  try {
    const info = fs.lstatSync ? fs.lstatSync(path) : fs.statSync(path)
    if (info.isSymbolicLink?.()) return null
    if (info.isDirectory()) {
      const name = storedName || basename(path.replace(/\/+$/, '')) || path
      const allEntries = scanProductDir(path, '', fs)
      return {
        real_path: path,
        original_name: name,
        kind: 'directory',
        is_dir: true,
        size: null,
        entries_count: allEntries.length,
        entries: allEntries.slice(0, DIR_INLINE_PREVIEW_MAX),
        visible: true,
      }
    }
    if (!info.isFile()) return null
    const name = storedName || basename(path.replace(/\/+$/, '')) || path
    const ext = extOf(name)
    return {
      real_path: path,
      original_name: name,
      kind: bucketOf(ext),
      is_dir: false,
      size: Number(info.size) || 0,
      visible: true,
    }
  } catch {
    return null
  }
}

function rawAssetRefOf(item) {
  if (!item || typeof item !== 'object') return null
  const container = item.asset_ref && typeof item.asset_ref === 'object' ? item.asset_ref : item
  const asset_id = str(container.asset_id).trim()
  if (!isSafeRefId(asset_id)) {
    throw new ProductsError('media-invalid', 'asset_ref.asset_id must be a valid asset ID')
  }
  const fileRaw = container.file_id
  let file_id = ''
  if (fileRaw !== undefined && fileRaw !== null && str(fileRaw).trim() !== '') {
    file_id = str(fileRaw).trim()
    if (!isSafeRefId(file_id)) {
      throw new ProductsError('media-invalid', 'asset_ref.file_id must be a valid file ID')
    }
  }
  const subRaw = container.sub_path
  let sub_path = ''
  if (subRaw !== undefined && subRaw !== null && str(subRaw).trim() !== '') {
    const normalized = normalizeSubPath(subRaw)
    if (normalized === null) {
      throw new ProductsError('media-invalid', 'asset_ref.sub_path must be a safe relative POSIX path')
    }
    sub_path = normalized
  }
  if (sub_path && !file_id) {
    throw new ProductsError('media-invalid', 'asset_ref.sub_path requires asset_ref.file_id')
  }
  return {
    asset_id,
    ...(file_id ? { file_id } : {}),
    ...(sub_path ? { sub_path } : {}),
  }
}

function resolveAssetRefTarget(row, getAssetLibrary, fs) {
  const ref = row.asset_ref
  if (!ref || !ref.asset_id) {
    return { status: 'missing', refMeta: null, view: null }
  }
  const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
  if (!assetLib || typeof assetLib.getAsset !== 'function') {
    return {
      status: 'unavailable',
      refMeta: { ...ref },
      view: null,
    }
  }
  let asset
  try {
    asset = assetLib.getAsset(ref.asset_id)
  } catch {
    return { status: 'missing', refMeta: { ...ref }, view: null }
  }
  if (!asset) {
    return { status: 'missing', refMeta: { ...ref }, view: null }
  }
  const files = Array.isArray(asset.files) ? asset.files : []
  const baseRefMeta = {
    asset_id: asset.id || ref.asset_id,
    ...(ref.file_id ? { file_id: ref.file_id } : {}),
    ...(ref.sub_path ? { sub_path: ref.sub_path } : {}),
    asset_name: str(asset.name),
    asset_type: str(asset.type) || 'custom',
    asset_cite: str(asset.cite),
    asset_uri: str(asset.uri),
  }

  // Whole asset reference.
  if (!ref.file_id) {
    if (files.length === 1) {
      const f = files[0]
      const isDir = f.kind === 'directory' || f.is_dir === true
      const refMeta = { ...baseRefMeta, resolved_file_id: f.id }
      if (isDir) {
        let entries = []
        if (typeof assetLib.listFileEntries === 'function') {
          try {
            const listed = assetLib.listFileEntries(asset.id, f.id, '')
            entries = Array.isArray(listed?.entries)
              ? listed.entries.map((e) => ({
                  name: e.name,
                  relative_path: e.relative_path,
                  ext: e.ext || '',
                  size: e.is_dir ? 0 : (Number(e.size) || 0),
                  mtime: e.mtime || '',
                  is_dir: Boolean(e.is_dir),
                  kind: e.is_dir ? 'directory' : bucketOf(extOf(e.name)),
                }))
              : []
          } catch {
            entries = []
          }
        }
        return {
          status: 'linked',
          refMeta,
          view: {
            source: 'asset-ref',
            status: 'linked',
            asset_ref: refMeta,
            real_path: str(f.real_path) || null,
            original_name: str(asset.name) || str(f.original_name) || ref.asset_id,
            kind: 'directory',
            is_dir: true,
            size: null,
            entries_count: entries.length,
            entries: entries.slice(0, DIR_INLINE_PREVIEW_MAX),
            visible: true,
          },
        }
      }
      const displayName = str(f.original_name) || str(asset.name) || basename(str(f.real_path)) || ref.asset_id
      return {
        status: 'linked',
        refMeta,
        view: {
          source: 'asset-ref',
          status: 'linked',
          asset_ref: refMeta,
          real_path: str(f.real_path) || null,
          original_name: displayName,
          kind: bucketOf(extOf(displayName)),
          is_dir: false,
          size: Number.isFinite(Number(f.size)) ? Number(f.size) : null,
          visible: true,
        },
      }
    }
    if (files.length > 1) {
      const entries = files.map((f) => {
        const fname = str(f.original_name) || basename(str(f.real_path)) || f.id
        const isDir = f.kind === 'directory' || f.is_dir === true
        return {
          id: f.id,
          name: fname,
          relative_path: fname,
          real_path: str(f.real_path) || null,
          ext: isDir ? '' : extOf(fname),
          size: isDir ? 0 : (Number(f.size) || 0),
          is_dir: isDir,
          kind: isDir ? 'directory' : (f.kind === 'image' || f.kind === 'video' || f.kind === 'audio' ? f.kind : bucketOf(extOf(fname))),
          uri: str(f.uri),
        }
      })
      return {
        status: 'linked',
        refMeta: baseRefMeta,
        view: {
          source: 'asset-ref',
          status: 'linked',
          asset_ref: baseRefMeta,
          real_path: null,
          original_name: str(asset.name) || ref.asset_id,
          kind: 'directory',
          is_dir: true,
          size: null,
          entries_count: entries.length,
          entries: entries.slice(0, DIR_INLINE_PREVIEW_MAX),
          visible: true,
        },
      }
    }
    return {
      status: 'linked',
      refMeta: baseRefMeta,
      view: {
        source: 'asset-ref',
        status: 'linked',
        asset_ref: baseRefMeta,
        real_path: null,
        original_name: str(asset.name) || ref.asset_id,
        kind: 'other',
        is_dir: false,
        size: 0,
        entries_count: 0,
        entries: [],
        visible: true,
      },
    }
  }

  // Specific file or nested sub_path reference.
  const targetFile = files.find((f) => f && f.id === ref.file_id)
  if (!targetFile) {
    return { status: 'missing', refMeta: baseRefMeta, view: null }
  }
  const subPath = ref.sub_path || ''
  let resolved
  if (typeof assetLib.resolveEntryPath === 'function') {
    try {
      resolved = assetLib.resolveEntryPath(asset.id, targetFile.id, subPath)
    } catch {
      return { status: 'missing', refMeta: baseRefMeta, view: null }
    }
  } else if (!subPath && targetFile.real_path) {
    resolved = {
      absolutePath: targetFile.real_path,
      isDirectory: targetFile.kind === 'directory' || targetFile.is_dir === true,
    }
  } else {
    return { status: 'unavailable', refMeta: baseRefMeta, view: null }
  }

  const displayName = subPath
    ? basename(subPath)
    : (str(targetFile.original_name) || basename(str(resolved.absolutePath)) || targetFile.id)

  if (resolved.isDirectory) {
    let entries = []
    if (typeof assetLib.listFileEntries === 'function') {
      try {
        const listed = assetLib.listFileEntries(asset.id, targetFile.id, subPath)
        entries = Array.isArray(listed?.entries)
          ? listed.entries.map((e) => ({
              name: e.name,
              relative_path: e.relative_path,
              ext: e.ext || '',
              size: e.is_dir ? 0 : (Number(e.size) || 0),
              mtime: e.mtime || '',
              is_dir: Boolean(e.is_dir),
              kind: e.is_dir ? 'directory' : bucketOf(extOf(e.name)),
            }))
          : []
      } catch {
        entries = []
      }
    }
    return {
      status: 'linked',
      refMeta: baseRefMeta,
      view: {
        source: 'asset-ref',
        status: 'linked',
        asset_ref: baseRefMeta,
        real_path: resolved.absolutePath,
        original_name: displayName,
        kind: 'directory',
        is_dir: true,
        size: null,
        entries_count: entries.length,
        entries: entries.slice(0, DIR_INLINE_PREVIEW_MAX),
        visible: true,
      },
    }
  }

  let size = null
  try {
    const info = fs.statSync(resolved.absolutePath)
    size = Number(info.size) || 0
  } catch {
    size = Number.isFinite(Number(targetFile.size)) ? Number(targetFile.size) : null
  }
  return {
    status: 'linked',
    refMeta: baseRefMeta,
    view: {
      source: 'asset-ref',
      status: 'linked',
      asset_ref: baseRefMeta,
      real_path: resolved.absolutePath,
      original_name: displayName,
      kind: bucketOf(extOf(displayName)),
      is_dir: false,
      size,
      visible: true,
    },
  }
}

/**
 * Normalize media entries (both local file/folder paths and asset-library refs).
 * Existing `asset-ref` keys on the same product remain allowed on update even
 * if the source asset was removed so users can edit unrelated product fields.
 * @param {unknown} media
 * @param {typeof DEFAULT_FS} fs
 * @param {{ existingAssetRefKeys?: Set<string>, getAssetLibrary?: () => any }} [opts]
 */
function normalizeMedia(media, fs, opts = {}) {
  if (media == null) return []
  if (!Array.isArray(media)) throw new ProductsError('media-invalid', 'media must be an array')
  const existingKeys = opts.existingAssetRefKeys instanceof Set ? opts.existingAssetRefKeys : new Set()
  const getAssetLibrary = opts.getAssetLibrary
  const out = []
  const seenPaths = new Set()
  const seenAssetRefs = new Set()
  let sort = 0

  for (const item of media) {
    if (isAssetRefInput(item)) {
      const ref = rawAssetRefOf(item)
      const dedupeKey = assetRefKeyOf(ref)
      if (seenAssetRefs.has(dedupeKey)) continue
      seenAssetRefs.add(dedupeKey)

      let displayName = str(item.original_name).trim()
      if (!existingKeys.has(dedupeKey)) {
        const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
        if (!assetLib || typeof assetLib.getAsset !== 'function') {
          throw new ProductsError('asset-library-unavailable', 'assetLibrary service is unavailable')
        }
        const asset = assetLib.getAsset(ref.asset_id)
        if (!asset) {
          throw new ProductsError('asset-not-found', `referenced asset not found: ${ref.asset_id}`)
        }
        const files = Array.isArray(asset.files) ? asset.files : []
        if (ref.file_id) {
          const targetFile = files.find((f) => f && f.id === ref.file_id)
          if (!targetFile) {
            throw new ProductsError('asset-file-not-found', `referenced asset file not found: ${ref.file_id}`)
          }
          if (ref.sub_path && typeof assetLib.resolveEntryPath === 'function') {
            try {
              assetLib.resolveEntryPath(asset.id, targetFile.id, ref.sub_path)
            } catch (err) {
              if (err?.code === 'path-denied') {
                throw new ProductsError('path-denied', 'referenced sub path is denied')
              }
              throw new ProductsError('asset-file-not-found', `referenced asset sub path not found: ${ref.sub_path}`)
            }
          }
          displayName = ref.sub_path ? basename(ref.sub_path) : (displayName || str(targetFile.original_name) || str(asset.name) || targetFile.id)
        } else {
          displayName = displayName || str(asset.name) || ref.asset_id
        }
      } else if (!displayName) {
        displayName = ref.sub_path ? basename(ref.sub_path) : (ref.file_id || ref.asset_id)
      }

      const id = typeof item.id === 'string' && item.id ? item.id : newRecordId('med')
      out.push({
        id,
        source: 'asset-ref',
        asset_ref: ref,
        original_name: displayName,
        sort_order: sort,
        is_primary: sort === 0,
      })
      sort += 1
      continue
    }

    const path = typeof item === 'string' ? item.trim() : str(item?.real_path ?? item?.path).trim()
    if (!path || !isAbsolute(path) || path.includes('\0')) {
      throw new ProductsError('media-path-invalid', 'media path must be absolute and contain no null bytes')
    }
    if (seenPaths.has(path)) continue
    seenPaths.add(path)
    try {
      const info = fs.lstatSync ? fs.lstatSync(path) : fs.statSync(path)
      if (info.isSymbolicLink?.()) throw new Error('symlink')
      if (!info.isFile() && !info.isDirectory()) throw new Error('unsupported entry type')
      fs.accessSync(path, fs.constants.R_OK)
    } catch {
      throw new ProductsError('media-path-unavailable', 'media path is missing, not a file, or unreadable (symlink or unsupported entry)')
    }
    const name = typeof item === 'object' && item ? str(item.original_name) : ''
    const id = typeof item === 'object' && item && typeof item.id === 'string' && item.id
      ? item.id
      : newRecordId('med')
    out.push({
      id,
      source: 'managed',
      real_path: path,
      original_name: name || basename(path.replace(/\/+$/, '')) || path,
      sort_order: sort,
      is_primary: sort === 0,
    })
    sort += 1
  }
  return out
}

/**
 * Resolve persisted product into live view (tracking linked Asset Library items in real time).
 * @param {any} product
 * @param {typeof DEFAULT_FS} fs
 * @param {(() => any) | undefined} getAssetLibrary
 */
function viewOf(product, fs, getAssetLibrary) {
  const visibleMedia = []
  const linkedAssets = []
  const missingMedia = []
  let missingAssetCount = 0
  let missingLocalCount = 0

  for (const row of product.media) {
    if (row.source === 'asset-ref' && row.asset_ref) {
      const resolved = resolveAssetRefTarget(row, getAssetLibrary, fs)
      linkedAssets.push({
        id: row.id,
        ...(resolved.refMeta ?? row.asset_ref),
        status: resolved.status,
      })
      if (resolved.view) {
        visibleMedia.push({
          id: row.id,
          ref: `@product/${product.id}/${row.id}`,
          sort_order: row.sort_order,
          is_primary: row.is_primary,
          ...resolved.view,
        })
      } else {
        missingAssetCount += 1
        missingMedia.push({
          id: row.id,
          source: 'asset-ref',
          status: resolved.status,
          original_name: str(row.original_name) || str(resolved.refMeta?.asset_name) || row.asset_ref.asset_id,
          asset_ref: { ...row.asset_ref },
        })
      }
      continue
    }
    const live = localMediaView(row.real_path, fs, row.original_name)
    if (!live) {
      missingLocalCount += 1
      missingMedia.push({
        id: row.id,
        source: 'managed',
        original_name: str(row.original_name) || basename(str(row.real_path)) || row.id,
      })
      continue
    }
    visibleMedia.push({
      id: row.id,
      ref: `@product/${product.id}/${row.id}`,
      source: 'managed',
      status: 'ok',
      sort_order: row.sort_order,
      is_primary: row.is_primary,
      ...live,
    })
  }

  const explicitCover = visibleMedia.find((row) => row.id === product.cover_media_id)
  const cover = explicitCover
    ?? visibleMedia.find((row) => isCoverEligibleMedia(row))
    ?? visibleMedia[0]
    ?? null

  return {
    ...product,
    ref: `@product/${product.id}`,
    media: visibleMedia,
    linked_assets: linkedAssets,
    linked_asset_count: linkedAssets.length,
    missing_asset_count: missingAssetCount,
    cover_media_id: cover ? cover.id : null,
    cover,
    missing_media_count: missingLocalCount + missingAssetCount,
    missing_media: missingMedia,
    brand_strategy: cloneStrategy(product.brand_strategy),
    cite: citeOf(product.handle || product.name),
  }
}

/**
 * Compact list/search payload: cover path + media count + linked asset summary.
 * @param {ReturnType<typeof viewOf>} view
 */
export function listViewOf(view) {
  const visibleImages = (view.media || []).filter((m) => isCoverEligibleMedia(m))
  const linkedSummary = Array.isArray(view.linked_assets)
    ? view.linked_assets.map((entry) => ({
        id: entry.id,
        asset_id: entry.asset_id,
        ...(entry.file_id ? { file_id: entry.file_id } : {}),
        ...(entry.sub_path ? { sub_path: entry.sub_path } : {}),
        ...(entry.asset_name ? { asset_name: entry.asset_name } : {}),
        ...(entry.asset_type ? { asset_type: entry.asset_type } : {}),
        ...(entry.asset_cite ? { asset_cite: entry.asset_cite } : {}),
        status: entry.status,
      }))
    : []
  return {
    id: view.id,
    name: view.name,
    handle: view.handle,
    kind: view.kind,
    description: view.description,
    selling_points: view.selling_points,
    target_audience: view.target_audience,
    brand: view.brand,
    features: view.features,
    price: view.price,
    sku: view.sku,
    promotion: view.promotion,
    categories: view.categories,
    language: view.language,
    status: view.status,
    import_error: view.import_error || '',
    import_started_at: view.import_started_at || null,
    link: view.link,
    cover_media_id: view.cover_media_id,
    cover: view.cover,
    thumbnails: visibleImages.slice(0, 10).map((m) => ({ id: m.id, kind: m.kind })),
    media_count: view.media.length,
    linked_asset_count: linkedSummary.length,
    linked_assets: linkedSummary,
    missing_asset_count: view.missing_asset_count ?? 0,
    missing_media_count: view.missing_media_count,
    brand_strategy: view.brand_strategy,
    source: view.source,
    created_at: view.created_at,
    updated_at: view.updated_at,
    cite: view.cite,
  }
}

/**
 * Compact Agent tool list/search projection: omits full `brand_strategy` blobs
 * to avoid bloating context across large catalogs; callers fetch full strategy
 * via `products_get`. UI HTTP `/state` continues using `listViewOf`.
 * @param {ReturnType<typeof viewOf>} view
 */
export function toolListViewOf(view) {
  const base = listViewOf(view)
  const { brand_strategy: _omitStrategy, ...compact } = base
  return {
    ...compact,
    ...summarizeBrandStrategy(view.brand_strategy),
  }
}

/**
 * @param {{
 *   paths?: { libraryFile: string },
 *   fs?: Partial<typeof DEFAULT_FS>,
 *   getAssetLibrary?: () => any,
 * }} [opts]
 */
export function createLibraryStore(opts = {}) {
  const fs = { ...DEFAULT_FS, ...(opts.fs ?? {}) }
  const paths = opts.paths ?? {}
  const getAssetLibrary = typeof opts.getAssetLibrary === 'function' ? opts.getAssetLibrary : undefined

  function loadState() {
    let rawText
    try {
      rawText = fs.readFileSync(paths.libraryFile, 'utf8')
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code
      if (code === 'ENOENT') {
        return { schema: 1, revision: 0, products: [] }
      }
      throw error
    }
    let raw
    try {
      raw = JSON.parse(rawText)
    } catch {
      throw new ProductsError('library-corrupt', 'library.json is not valid JSON')
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.products)) {
      throw new ProductsError('library-corrupt', 'library.json is missing products[]')
    }
    let healedOnLoad = false
    const products = raw.products
      .filter((row) => row && typeof row === 'object' && typeof row.id === 'string' && typeof row.name === 'string')
      .map((row) => {
        const hydrated = hydrateProduct(row)
        if (hydrated.status === 'importing') {
          hydrated.status = 'import_failed'
          hydrated.import_error = hydrated.import_error || '导入中断，请重试'
          hydrated.import_started_at = null
          hydrated.updated_at = new Date().toISOString()
          healedOnLoad = true
        }
        return hydrated
      })
    const loaded = {
      schema: 1,
      revision: (Number(raw.revision) || 0) + (healedOnLoad ? 1 : 0),
      products,
    }
    if (healedOnLoad) {
      atomicWriteFileSync(paths.libraryFile, `${JSON.stringify(loaded, null, 2)}\n`, {
        fs,
        mode: 0o600,
        dirMode: 0o700,
        fsync: false,
      })
    }
    return loaded
  }

  /**
   * @param {any} row
   */
  function hydrateProduct(row) {
    const name = str(row.name)
    const media = Array.isArray(row.media)
      ? row.media.map((file, index) => {
          if (!file || typeof file !== 'object') return null
          if (file.source === 'asset-ref' && file.asset_ref && typeof file.asset_ref === 'object') {
            const refAssetId = str(file.asset_ref.asset_id).trim()
            if (!isSafeRefId(refAssetId)) return null
            const refFileId = str(file.asset_ref.file_id).trim()
            const refSubPath = normalizeSubPath(file.asset_ref.sub_path)
            if (refSubPath === null || (refSubPath && !refFileId)) return null
            return {
              id: typeof file.id === 'string' && file.id ? file.id : newRecordId('med'),
              source: 'asset-ref',
              asset_ref: {
                asset_id: refAssetId,
                ...(refFileId && isSafeRefId(refFileId) ? { file_id: refFileId } : {}),
                ...(refSubPath ? { sub_path: refSubPath } : {}),
              },
              original_name: str(file.original_name) || (refSubPath ? basename(refSubPath) : (refFileId || refAssetId)),
              sort_order: Number.isFinite(file.sort_order) ? Number(file.sort_order) : index,
              is_primary: Boolean(file.is_primary) || index === 0,
            }
          }
          if (typeof file.real_path !== 'string') return null
          return {
            id: typeof file.id === 'string' && file.id ? file.id : newRecordId('med'),
            source: 'managed',
            real_path: file.real_path,
            original_name: str(file.original_name) || basename(file.real_path),
            sort_order: Number.isFinite(file.sort_order) ? Number(file.sort_order) : index,
            is_primary: Boolean(file.is_primary) || index === 0,
          }
        }).filter(Boolean)
      : []
    return {
      id: row.id,
      name,
      handle: str(row.handle) || handleOf(name),
      kind: KIND_SET.has(row.kind) ? row.kind : 'physical',
      description: str(row.description),
      selling_points: str(row.selling_points),
      target_audience: str(row.target_audience),
      brand: str(row.brand),
      features: str(row.features),
      price: str(row.price),
      sku: str(row.sku),
      promotion: str(row.promotion),
      categories: Array.isArray(row.categories) ? row.categories.filter((tag) => typeof tag === 'string') : [],
      language: str(row.language) || 'auto',
      status: STATUS_SET.has(row.status) ? row.status : 'active',
      import_error: str(row.import_error),
      import_started_at: typeof row.import_started_at === 'string' && row.import_started_at ? row.import_started_at : null,
      link: str(row.link),
      media,
      cover_media_id: typeof row.cover_media_id === 'string' ? row.cover_media_id : null,
      brand_strategy: hydrateBrandStrategy(row.brand_strategy),
      source: normalizeSource(row.source),
      created_at: str(row.created_at) || new Date().toISOString(),
      updated_at: str(row.updated_at) || str(row.created_at) || new Date().toISOString(),
    }
  }

  let state = loadState()
  const topics = createProductTopicStore({
    paths,
    getProduct: (id) => state.products.find((product) => product.id === id),
  })

  function persist() {
    atomicWriteFileSync(paths.libraryFile, `${JSON.stringify({
      schema: 1,
      revision: state.revision,
      products: state.products,
    }, null, 2)}\n`, { fs, mode: 0o600, dirMode: 0o700, fsync: false })
  }

  function fieldsFrom(input) {
    return {
      description: normalizeText(input?.description, 'description'),
      selling_points: normalizeText(input?.selling_points, 'selling_points'),
      target_audience: normalizeText(input?.target_audience, 'target_audience'),
      brand: normalizeText(input?.brand, 'brand'),
      features: normalizeText(input?.features, 'features'),
      price: normalizeText(input?.price, 'price'),
      sku: normalizeText(input?.sku, 'sku'),
      promotion: normalizeText(input?.promotion, 'promotion'),
      categories: normalizeCategories(input?.categories),
      language: str(input?.language).trim() || 'auto',
      link: normalizeText(input?.link, 'link'),
    }
  }

  function list(filter = {}) {
    const query = str(filter.query).trim().toLowerCase()
    const rawKind = str(filter.kind).trim()
    const rawStatus = str(filter.status).trim()
    if (rawKind && !KIND_SET.has(rawKind)) {
      throw new ProductsError('kind-invalid', `unknown product kind "${rawKind}"; expected one of: ${PRODUCT_KINDS.join(', ')}`)
    }
    if (rawStatus && !STATUS_SET.has(rawStatus)) {
      throw new ProductsError('status-invalid', `unknown product status "${rawStatus}"; expected one of: ${PRODUCT_STATUSES.join(', ')}`)
    }
    let rows = state.products.map((product) => viewOf(product, fs, getAssetLibrary))
    if (rawKind) rows = rows.filter((row) => row.kind === rawKind)
    if (rawStatus) rows = rows.filter((row) => row.status === rawStatus)
    if (query) {
      rows = rows.filter((row) => {
        const linkedNames = (row.linked_assets || []).map((a) => `${a.asset_name || ''}\n${a.asset_cite || ''}`).join('\n')
        const hay = [
          row.name,
          row.handle,
          row.description,
          row.selling_points,
          row.target_audience,
          row.brand,
          row.sku,
          row.link,
          row.categories.join('\n'),
          linkedNames,
        ].join('\n').toLowerCase()
        return hay.includes(query)
      })
    }
    rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    return rows
  }

  /**
   * Normalize product IDs, handles, or virtual refs (`@product/...`, `@products/...`,
   * `@产品/...`, `@materials/products/...`, optionally with `.json`/`.prd` or `/<mediaId>`).
   * @param {string} idOrHandle
   */
  function normalizeProductLookupKey(idOrHandle) {
    let key = str(idOrHandle).trim()
    for (const prefix of ['@product/', '@products/', '@产品/', '@materials/products/']) {
      if (key.startsWith(prefix)) {
        key = key.slice(prefix.length)
        const slashIdx = key.indexOf('/')
        if (slashIdx !== -1) key = key.slice(0, slashIdx)
        if (key.toLowerCase().endsWith('.json') || key.toLowerCase().endsWith('.prd')) {
          key = key.slice(0, -key.length + key.lastIndexOf('.'))
        }
        return { key: key.trim(), fromVirtualRef: true }
      }
    }
    return { key, fromVirtualRef: false }
  }

  function findProductIndex(idOrHandle, requireUnique = false) {
    const { key, fromVirtualRef } = normalizeProductLookupKey(idOrHandle)
    const byId = state.products.findIndex((product) => product.id === key)
    if (byId >= 0) return byId
    if (requireUnique && state.products.filter(row => row.handle === key || row.name === key).length > 1) {
      throw new ProductsError('topic-conflict', '同名产品有多条记录，请按卡片的产品标识操作。')
    }
    return state.products.findIndex((product) => (
      product.handle === key || (fromVirtualRef && product.name === key)
    ))
  }

  /**
   * @param {string} idOrHandle
   * @param {{ requireUnique?: boolean }} [options]
   */
  function get(idOrHandle, options) {
    const index = findProductIndex(idOrHandle, options?.requireUnique)
    const found = index >= 0 ? state.products[index] : undefined
    return found
      ? {
          ...found,
          media: found.media.map((file) => ({
            ...file,
            ...(file.asset_ref ? { asset_ref: { ...file.asset_ref } } : {}),
          })),
          categories: [...found.categories],
          brand_strategy: cloneStrategy(found.brand_strategy),
        }
      : null
  }

  /**
   * Edit-mode product view: retains missing/unavailable rows so users can see
   * broken links (`原资产已移除`) and unlink them without losing unrelated state.
   * @param {string} idOrHandle
   */
  function getForEdit(idOrHandle) {
    const found = get(idOrHandle)
    if (!found) return null
    const hydratedMedia = found.media.map((row) => {
      if (row.source === 'asset-ref' && row.asset_ref) {
        const resolved = resolveAssetRefTarget(row, getAssetLibrary, fs)
        if (resolved.view) {
          return {
            id: row.id,
            ref: `@product/${found.id}/${row.id}`,
            sort_order: row.sort_order,
            is_primary: row.is_primary,
            ...resolved.view,
          }
        }
        return {
          id: row.id,
          source: 'asset-ref',
          status: resolved.status,
          asset_ref: resolved.refMeta ?? { ...row.asset_ref },
          original_name: str(resolved.refMeta?.asset_name) || row.original_name || row.asset_ref.asset_id,
          real_path: null,
          kind: 'other',
          is_dir: false,
          size: null,
          sort_order: row.sort_order,
          is_primary: row.is_primary,
          visible: false,
        }
      }
      const live = localMediaView(row.real_path, fs, row.original_name)
      if (live) {
        return {
          id: row.id,
          source: 'managed',
          status: 'ok',
          sort_order: row.sort_order,
          is_primary: row.is_primary,
          ...live,
        }
      }
      return {
        id: row.id,
        source: 'managed',
        status: 'missing',
        real_path: row.real_path,
        original_name: row.original_name,
        kind: bucketOf(extOf(row.original_name)),
        is_dir: false,
        size: null,
        sort_order: row.sort_order,
        is_primary: row.is_primary,
        visible: false,
      }
    })
    return {
      ...found,
      media: hydratedMedia,
    }
  }

  /**
   * @param {string} idOrHandle
   */
  function getView(idOrHandle) {
    const found = get(idOrHandle)
    return found ? viewOf(found, fs, getAssetLibrary) : null
  }

  /**
   * @param {Record<string, unknown>} input
   */
  function add(input) {
    const name = normalizeName(input?.name)
    const handle = handleOf(name)
    if (state.products.some((product) => product.handle === handle)) {
      throw new ProductsError('name-conflict', 'a product with this name already exists')
    }
    const status = STATUS_SET.has(input?.status) ? input.status : 'active'
    if (input?.requireContent && status !== 'importing') assertAgentContent(input)
    const kind = normalizeKind(input?.kind)
    const copy = fieldsFrom(input)
    const media = normalizeMedia(input?.media, fs, { getAssetLibrary })
    const now = new Date().toISOString()
    const coverHint = typeof input?.cover_media_id === 'string' ? input.cover_media_id : null
    const product = {
      id: newRecordId('prd'),
      name,
      handle,
      kind,
      ...copy,
      status,
      import_error: status === 'import_failed' ? str(input?.import_error) : '',
      import_started_at: status === 'importing'
        ? (typeof input?.import_started_at === 'string' && input.import_started_at ? input.import_started_at : now)
        : null,
      media,
      cover_media_id: coverHint && media.some((row) => row.id === coverHint) ? coverHint : (media[0]?.id ?? null),
      brand_strategy: normalizeBrandStrategy(input?.brand_strategy),
      source: normalizeSource(input?.source),
      created_at: now,
      updated_at: now,
    }
    state.products.push(product)
    state.revision += 1
    persist()
    return viewOf(product, fs, getAssetLibrary)
  }

  function hasField(patch, key) {
    return Boolean(patch) && Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined
  }

  function update(idOrHandle, patch) {
    const index = findProductIndex(idOrHandle)
    const found = index >= 0 ? state.products[index] : undefined
    if (!found) throw new ProductsError('product-not-found', 'product not found')
    topics.assertIdle(found.id)
    topics.productUpdated(found.id)
    const existingAssetRefKeys = new Set(
      found.media
        .filter((row) => row.source === 'asset-ref' && row.asset_ref)
        .map((row) => assetRefKeyOf(row.asset_ref))
        .filter(Boolean),
    )
    const nextMedia = hasField(patch, 'media')
      ? normalizeMedia(patch.media, fs, { existingAssetRefKeys, getAssetLibrary })
      : null
    if (hasField(patch, 'name')) {
      const name = normalizeName(patch.name)
      const handle = handleOf(name)
      if (handle !== found.handle && state.products.some((product) => product.handle === handle)) {
        throw new ProductsError('name-conflict', 'a product with this name already exists')
      }
      found.name = name
      found.handle = handle
    }
    if (hasField(patch, 'kind')) {
      found.kind = normalizeKind(patch.kind)
    }
    const textKeys = ['description', 'selling_points', 'target_audience', 'brand', 'features', 'price', 'sku', 'promotion', 'link']
    for (const key of textKeys) {
      if (hasField(patch, key)) {
        found[key] = normalizeText(patch[key], key)
      }
    }
    if (hasField(patch, 'categories')) {
      found.categories = normalizeCategories(patch.categories)
    }
    if (hasField(patch, 'language')) {
      found.language = str(patch.language).trim() || 'auto'
    }
    if (nextMedia !== null) {
      found.media = nextMedia
      found.cover_media_id = found.media[0]?.id ?? null
    }
    if (hasField(patch, 'cover_media_id')) {
      const nextCover = typeof patch.cover_media_id === 'string' ? patch.cover_media_id : null
      if (nextCover && found.media.some((row) => row.id === nextCover)) found.cover_media_id = nextCover
      else if (nextCover == null) found.cover_media_id = found.media[0]?.id ?? null
    }
    if (hasField(patch, 'brand_strategy')) {
      found.brand_strategy = normalizeBrandStrategy(patch.brand_strategy)
    }
    const nextStatus = hasField(patch, 'status') && STATUS_SET.has(patch.status) ? patch.status : 'active'
    found.status = nextStatus
    if (nextStatus === 'active') {
      found.import_error = ''
      found.import_started_at = null
    } else if (nextStatus === 'importing') {
      found.import_error = ''
      found.import_started_at = hasField(patch, 'import_started_at') && typeof patch.import_started_at === 'string'
        ? patch.import_started_at
        : new Date().toISOString()
    } else {
      found.import_error = hasField(patch, 'import_error') ? str(patch.import_error) : (found.import_error || '导入失败')
      found.import_started_at = null
    }
    found.updated_at = new Date().toISOString()
    state.revision += 1
    persist()
    return viewOf(found, fs, getAssetLibrary)
  }

  /**
   * Delete only the JSON record. Never unlinks external paths or asset library items.
   * @param {string} idOrHandle
   */
  function remove(idOrHandle) {
    const index = findProductIndex(idOrHandle)
    if (index < 0) throw new ProductsError('product-not-found', 'product not found')
    const [record] = state.products.splice(index, 1)
    state.revision += 1
    try {
      persist()
    } catch (err) {
      state.products.splice(index, 0, record)
      state.revision -= 1
      throw err
    }
  }

  function revision() {
    return state.revision
  }

  function requireProductMedia(productId, mediaId) {
    const product = get(productId)
    if (!product) throw new ProductsError('product-not-found', 'product not found')
    const file = product.media.find((row) => row.id === mediaId)
    if (!file) throw new ProductsError('path-not-found', 'product media not found')
    return { product, file }
  }

  function resolveAssetRefFileId(assetLib, ref) {
    if (ref.file_id) return ref.file_id
    const asset = assetLib.getAsset(ref.asset_id)
    if (!asset) throw new ProductsError('asset-not-found', 'referenced asset not found')
    const files = Array.isArray(asset.files) ? asset.files : []
    if (files.length === 1) return files[0].id
    return null
  }

  /**
   * Resolve safe read-only image/video/audio stream for local files, folder children,
   * or linked asset-library entries.
   * @param {string} productId
   * @param {string} mediaId
   * @param {string} [subPath]
   * @returns {{ absolutePath: string, mime: string, size: number }}
   */
  function resolvePreview(productId, mediaId, subPath = '') {
    const { file } = requireProductMedia(productId, mediaId)
    const cleanedSub = normalizeSubPath(subPath)
    if (cleanedSub === null) throw new ProductsError('path-denied', 'invalid sub path')

    if (file.source === 'asset-ref' && file.asset_ref) {
      const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
      if (!assetLib || typeof assetLib.resolvePreview !== 'function') {
        throw new ProductsError('asset-library-unavailable', 'assetLibrary preview service is unavailable')
      }
      const ref = file.asset_ref
      if (!ref.file_id) {
        const asset = assetLib.getAsset(ref.asset_id)
        if (!asset) throw new ProductsError('asset-not-found', 'referenced asset not found')
        const files = Array.isArray(asset.files) ? asset.files : []
        if (files.length === 1) {
          return assetLib.resolvePreview(asset.id, files[0].id, cleanedSub)
        }
        if (cleanedSub) {
          const hit = files.find((f) => f && (f.original_name === cleanedSub || f.id === cleanedSub))
          if (hit) return assetLib.resolvePreview(asset.id, hit.id, '')
          const slashIdx = cleanedSub.indexOf('/')
          if (slashIdx > 0) {
            const head = cleanedSub.slice(0, slashIdx)
            const tail = cleanedSub.slice(slashIdx + 1)
            const folder = files.find((f) => f && (f.original_name === head || f.id === head))
            if (folder) return assetLib.resolvePreview(asset.id, folder.id, tail)
          }
        }
        throw new ProductsError('path-not-dir', 'select a specific file inside this multi-file asset')
      }
      const combinedSub = [ref.sub_path, cleanedSub].filter(Boolean).join('/')
      return assetLib.resolvePreview(ref.asset_id, ref.file_id, combinedSub)
    }

    const view = localMediaView(file.real_path, fs, file.original_name)
    if (!view) throw new ProductsError('path-not-found', 'path does not exist')
    let targetPath = file.real_path
    if (view.is_dir) {
      if (!cleanedSub) throw new ProductsError('path-not-dir', 'folders cannot be previewed directly')
      targetPath = resolveLocalSubPath(file.real_path, cleanedSub, fs)
    } else if (cleanedSub) {
      throw new ProductsError('path-not-dir', 'file entries have no sub directories')
    }
    let info
    try {
      info = fs.lstatSync ? fs.lstatSync(targetPath) : fs.statSync(targetPath)
    } catch {
      throw new ProductsError('path-not-found', 'path does not exist')
    }
    if (info.isSymbolicLink?.() || !info.isFile()) {
      throw new ProductsError('path-not-dir', 'preview target is not a regular file')
    }
    const mime = previewMimeOf(basename(targetPath.replace(/\/+$/, '')))
    if (!mime) throw new ProductsError('path-unsupported', 'preview only supports image, video, and audio')
    return { absolutePath: targetPath, mime, size: Number(info.size) || 0, mtimeMs: Number(info.mtimeMs) || 0 }
  }

  /**
   * One-layer read-only directory listing for a local folder material or linked asset folder.
   * @param {string} productId
   * @param {string} mediaId
   * @param {string} [subPath]
   */
  function listMediaEntries(productId, mediaId, subPath = '') {
    const { file } = requireProductMedia(productId, mediaId)
    const cleanedSub = normalizeSubPath(subPath)
    if (cleanedSub === null) throw new ProductsError('path-denied', 'invalid sub path')

    if (file.source === 'asset-ref' && file.asset_ref) {
      const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
      if (!assetLib || typeof assetLib.getAsset !== 'function') {
        throw new ProductsError('asset-library-unavailable', 'assetLibrary service is unavailable')
      }
      const ref = file.asset_ref
      const asset = assetLib.getAsset(ref.asset_id)
      if (!asset) throw new ProductsError('asset-not-found', 'referenced asset not found')
      const files = Array.isArray(asset.files) ? asset.files : []

      if (!ref.file_id && files.length !== 1) {
        if (!cleanedSub) {
          return {
            media_id: file.id,
            source: 'asset-ref',
            asset_ref: { ...ref, asset_name: asset.name, asset_type: asset.type },
            path: '',
            entries: files.map((f) => {
              const name = str(f.original_name) || basename(str(f.real_path)) || f.id
              const isDir = f.kind === 'directory' || f.is_dir === true
              return {
                id: f.id,
                name,
                relative_path: name,
                ext: isDir ? '' : extOf(name),
                size: isDir ? 0 : (Number(f.size) || 0),
                is_dir: isDir,
                kind: isDir ? 'directory' : (f.kind === 'image' || f.kind === 'video' || f.kind === 'audio' ? f.kind : bucketOf(extOf(name))),
              }
            }),
          }
        }
        const slashIdx = cleanedSub.indexOf('/')
        const head = slashIdx === -1 ? cleanedSub : cleanedSub.slice(0, slashIdx)
        const tail = slashIdx === -1 ? '' : cleanedSub.slice(slashIdx + 1)
        const matched = files.find((f) => f && (f.original_name === head || f.id === head))
        if (!matched) throw new ProductsError('asset-file-not-found', 'entry not found in linked asset')
        const listed = assetLib.listFileEntries(asset.id, matched.id, tail)
        return {
          media_id: file.id,
          source: 'asset-ref',
          asset_ref: { ...ref, asset_name: asset.name, asset_type: asset.type, file_id: matched.id },
          path: cleanedSub,
          entries: (listed.entries || []).map((e) => ({
            ...e,
            relative_path: e.relative_path ? `${head}/${e.relative_path}` : head,
            kind: e.is_dir ? 'directory' : bucketOf(extOf(e.name)),
          })),
        }
      }

      const fileId = resolveAssetRefFileId(assetLib, ref)
      if (!fileId) return { media_id: file.id, source: 'asset-ref', path: cleanedSub, entries: [] }
      const combinedSub = [ref.sub_path, cleanedSub].filter(Boolean).join('/')
      const listed = assetLib.listFileEntries(asset.id, fileId, combinedSub)
      const basePrefix = ref.sub_path ? `${ref.sub_path}/` : ''
      return {
        media_id: file.id,
        source: 'asset-ref',
        asset_ref: { ...ref, file_id: fileId, asset_name: asset.name, asset_type: asset.type },
        path: cleanedSub,
        entries: (listed.entries || []).map((e) => ({
          ...e,
          relative_path: basePrefix && e.relative_path?.startsWith(basePrefix)
            ? e.relative_path.slice(basePrefix.length)
            : e.relative_path,
          kind: e.is_dir ? 'directory' : bucketOf(extOf(e.name)),
        })),
      }
    }

    const view = localMediaView(file.real_path, fs, file.original_name)
    if (!view) throw new ProductsError('path-not-found', 'path does not exist')
    if (!view.is_dir) throw new ProductsError('path-not-dir', 'material is not a directory')
    const targetDir = resolveLocalSubPath(file.real_path, cleanedSub, fs)
    return {
      media_id: file.id,
      source: 'managed',
      path: cleanedSub,
      entries: scanProductDir(targetDir, cleanedSub, fs),
    }
  }

  /**
   * Read-only UTF-8 text preview for local text files/folder-children or linked asset text files.
   * @param {string} productId
   * @param {string} mediaId
   * @param {string} [subPath]
   */
  async function readMediaText(productId, mediaId, subPath = '') {
    const { file } = requireProductMedia(productId, mediaId)
    const cleanedSub = normalizeSubPath(subPath)
    if (cleanedSub === null) throw new ProductsError('path-denied', 'invalid sub path')

    if (file.source === 'asset-ref' && file.asset_ref) {
      const assetLib = typeof getAssetLibrary === 'function' ? getAssetLibrary() : null
      if (!assetLib || typeof assetLib.readTextFile !== 'function') {
        throw new ProductsError('asset-library-unavailable', 'assetLibrary text service is unavailable')
      }
      const ref = file.asset_ref
      if (!ref.file_id) {
        const asset = assetLib.getAsset(ref.asset_id)
        if (!asset) throw new ProductsError('asset-not-found', 'referenced asset not found')
        const files = Array.isArray(asset.files) ? asset.files : []
        if (files.length === 1) {
          return assetLib.readTextFile(asset.id, files[0].id, cleanedSub)
        }
        if (cleanedSub) {
          const hit = files.find((f) => f && (f.original_name === cleanedSub || f.id === cleanedSub))
          if (hit) return assetLib.readTextFile(asset.id, hit.id, '')
          const slashIdx = cleanedSub.indexOf('/')
          if (slashIdx > 0) {
            const head = cleanedSub.slice(0, slashIdx)
            const tail = cleanedSub.slice(slashIdx + 1)
            const folder = files.find((f) => f && (f.original_name === head || f.id === head))
            if (folder) return assetLib.readTextFile(asset.id, folder.id, tail)
          }
        }
        throw new ProductsError('path-not-dir', 'select a text file inside this multi-file asset')
      }
      const combinedSub = [ref.sub_path, cleanedSub].filter(Boolean).join('/')
      return assetLib.readTextFile(ref.asset_id, ref.file_id, combinedSub)
    }

    const view = localMediaView(file.real_path, fs, file.original_name)
    if (!view) throw new ProductsError('path-not-found', 'path does not exist')
    let targetPath
    if (view.is_dir) {
      if (!cleanedSub) throw new ProductsError('path-not-dir', 'folders cannot be opened as text')
      targetPath = await resolveLocalSubPathAsync(file.real_path, cleanedSub)
    } else {
      if (cleanedSub) throw new ProductsError('path-not-dir', 'file entries have no sub directories')
      targetPath = await realpath(file.real_path)
    }
    const info = await stat(targetPath)
    if (!info.isFile()) throw new ProductsError('path-not-dir', 'target is not a regular file')
    const displayName = cleanedSub ? basename(cleanedSub) : (file.original_name || basename(targetPath))
    if (!isTextPreviewExt(displayName) || !isTextPreviewExt(basename(targetPath))) {
      throw new ProductsError('path-unsupported', 'only supported plain text and markdown files can be previewed')
    }
    if (Number(info.size) > TEXT_FILE_MAX_BYTES) {
      throw new ProductsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    const bytes = await readFile(targetPath)
    if (bytes.length > TEXT_FILE_MAX_BYTES) {
      throw new ProductsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    if (bytes.includes(0)) {
      throw new ProductsError('file-not-text', 'binary file cannot be previewed as text')
    }
    let content
    try {
      content = utf8FatalDecoder.decode(bytes)
    } catch {
      throw new ProductsError('file-not-text', 'file is not valid UTF-8 text')
    }
    return {
      content,
      name: displayName,
      size: bytes.length,
      ext: extOf(displayName),
      mtime: new Date(Number(info.mtimeMs) || 0).toISOString(),
    }
  }

  /**
   * Self-heal any product stuck in `importing` when its id is absent from the
   * Host's activeImports registry (e.g. crashed job or stale reload).
   * @param {Set<string>} activeIds
   */
  function healOrphanImports(activeIds) {
    let changed = false
    const nowIso = new Date().toISOString()
    for (const product of state.products) {
      if (product.status !== 'importing') continue
      if (activeIds instanceof Set && activeIds.has(product.id)) continue
      product.status = 'import_failed'
      product.import_error = product.import_error || '导入中断，请重试'
      product.import_started_at = null
      product.updated_at = nowIso
      changed = true
    }
    if (changed) {
      state.revision += 1
      persist()
    }
    return changed
  }

  function getRaw(idOrHandle) {
    const index = findProductIndex(idOrHandle)
    const found = index >= 0 ? state.products[index] : undefined
    return found ? structuredClone(found) : null
  }

  function restoreRecord(record) {
    if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id.trim()) {
      throw new ProductsError('invalid-record', 'invalid product record for restore')
    }
    const existingById = state.products.find((product) => product.id === record.id)
    if (existingById) return viewOf(existingById, fs, getAssetLibrary)
    const hydrated = hydrateProduct(structuredClone(record))
    const baseHandle = str(hydrated.handle || hydrated.name).trim() || hydrated.id
    let candidateHandle = baseHandle
    let suffix = 2
    while (state.products.some((product) => product.handle === candidateHandle)) {
      candidateHandle = `${baseHandle} (${suffix})`
      suffix += 1
    }
    hydrated.handle = candidateHandle
    hydrated.updated_at = new Date().toISOString()
    state.products.push(hydrated)
    state.revision += 1
    try {
      persist()
    } catch (err) {
      state.products.pop()
      state.revision -= 1
      throw err
    }
    return viewOf(hydrated, fs, getAssetLibrary)
  }

  return {
    list,
    get,
    getRaw,
    getForEdit,
    getView,
    add,
    update,
    remove,
    restoreRecord,
    topics,
    revision,
    resolvePreview,
    listMediaEntries,
    readMediaText,
    healOrphanImports,
  }
}
