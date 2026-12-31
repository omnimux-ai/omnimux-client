/**
 * Creative-asset library: named objects with materialized files.
 *
 * New writes copy into `$DSH_HOME/omnimux/assets/data/files/<id>/` and persist
 * vault-relative `relative_path`. User originals are never unlinked.
 * Deleting a record recycles the managed copy only.
 */
import { createHash } from 'node:crypto'
import { accessSync, chmodSync, constants, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { bucketOf, extOf, previewMimeOf, scanDir, scanFile, statStatus } from './scanner.js'
import { AssetsError, newRecordId } from './mappings.js'
import { formatAssetUri, isAssetUri, parseAssetUri, toAssetUri } from './protocol.js'
import { assertSafeIngestSource, copyIntoVault, copyIntoVaultSync, isInsideDir, resolveVaultRelPath } from './ingest.js'
import { clampUtf16Safe } from './utf16.js'
import { atomicWriteFile, atomicWriteFileSync, rankCatalogItems } from '../lib/host-kit.js'
import {
  TEXT_FILE_MAX_BYTES,
  isEditableTextExt,
  isMarkdownExt,
  normalizeTextSubPath,
  textExtOf,
} from './text-files.js'

const DEFAULT_FS = { accessSync, chmodSync, constants, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync }

export const BUILT_IN_CLOUD_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'character', zh: '角色', en: 'Characters' }),
  Object.freeze({ id: 'scene', zh: '场景', en: 'Scenes' }),
  Object.freeze({ id: 'prop', zh: '道具', en: 'Props' }),
  Object.freeze({ id: 'material', zh: '特效素材', en: 'Elements' }),
  Object.freeze({ id: 'style', zh: '风格', en: 'Styles' }),
  Object.freeze({ id: 'audio', zh: '声音', en: 'Audio' }),
  Object.freeze({ id: 'costume', zh: '服饰', en: 'Outfits' }),
  Object.freeze({ id: 'pose', zh: '姿势', en: 'Poses' }),
  Object.freeze({ id: 'accessory', zh: '配饰', en: 'Accessories' }),
  Object.freeze({ id: 'furniture', zh: '家具', en: 'Furniture' }),
  Object.freeze({ id: 'animal', zh: '动物', en: 'Animals' }),
  Object.freeze({ id: 'lighting', zh: '灯光', en: 'Lighting' }),
])

/**
 * Display label overrides applied when merging live gateway cloud categories so
 * local and cloud tabs keep exact wording parity even before gateway strings update.
 */
const CLOUD_CATEGORY_LABEL_OVERRIDES = Object.freeze({
  material: Object.freeze({ zh: '特效素材', en: 'Elements' }),
  style: Object.freeze({ zh: '风格', en: 'Styles' }),
})

export const BUILT_IN_LOCAL_EXTENSION_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'knowledge', zh: '提示词', en: 'Prompts' }),
])

export const RESERVED_CATEGORY_IDS = Object.freeze(new Set([
  'all', '__trash__', 'artifact', 'workspace', 'tmp',
  'constructor', 'prototype', '__proto__', 'tostring', 'valueof', 'hasownproperty',
]))
export const RESERVED_CATEGORY_NAMES = Object.freeze(new Set([
  '全部', 'all', '垃圾箱', 'trash', '自定义', 'custom', '未分类', 'uncategorized',
  'inspiration', 'product', 'products', '产品', 'asset', 'assets', 'materials',
  '素材', '风格包', '知识包',
]))

export const CUSTOM_CATEGORY_ID_RE = /^cat_[a-z0-9]{4,32}$/
export const DYNAMIC_CATEGORY_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/
export const CUSTOM_CATEGORY_NAME_MAX = 20
export const CUSTOM_CATEGORY_MAX_COUNT = 50
const CUSTOM_CATEGORY_FORBIDDEN = /[/\\\u0000-\u001f\u007f·]/

export const ASSET_TYPES = Object.freeze([
  ...BUILT_IN_CLOUD_CATEGORIES.map((category) => category.id),
  'knowledge',
  'custom',
])

/** Citation prefix in @类型/名称. Chinese labels are the product surface. */
export const TYPE_CITE = Object.freeze({
  character: '角色',
  scene: '场景',
  prop: '道具',
  material: '特效素材',
  style: '风格',
  audio: '声音',
  costume: '服饰',
  pose: '姿势',
  accessory: '配饰',
  furniture: '家具',
  animal: '动物',
  lighting: '灯光',
  knowledge: '提示词',
  custom: '未分类',
})

const TYPE_SET = new Set(ASSET_TYPES)
const BUILT_IN_CLOUD_MAP = new Map(BUILT_IN_CLOUD_CATEGORIES.map((entry) => [entry.id, entry]))
export const NAME_MAX = 40
const DESCRIPTION_MAX = 4000
const HANDLE_FORBIDDEN = /[/\u0000-\u001f]/

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidDynamicCategoryId(value) {
  const id = str(value).trim()
  return Boolean(id) && DYNAMIC_CATEGORY_ID_RE.test(id) && !RESERVED_CATEGORY_IDS.has(id)
}

/**
 * @param {unknown} rawName
 * @returns {string}
 */
export function normalizeCustomCategoryName(rawName) {
  const trimmed = str(rawName).trim()
  if (!trimmed) {
    throw new AssetsError('category-name-invalid', 'category name is required')
  }
  if (Array.from(trimmed).length > CUSTOM_CATEGORY_NAME_MAX) {
    throw new AssetsError('category-name-invalid', `category name must be at most ${CUSTOM_CATEGORY_NAME_MAX} characters`)
  }
  if (CUSTOM_CATEGORY_FORBIDDEN.test(trimmed)) {
    throw new AssetsError('category-name-invalid', 'category name cannot contain slashes, control characters, or middle dots')
  }
  return trimmed
}

/**
 * Derive a valid asset display name within `NAME_MAX` without failing on long prompts or slashes.
 *
 * @param {unknown} rawName
 * @param {unknown} [fallbackId]
 * @returns {string}
 */
export { clampUtf16Safe }

export function sanitizePromotedAssetName(rawName, fallbackId = 'asset') {
  const clean = (value) => clampUtf16Safe(str(value).replace(/[/\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim(), NAME_MAX).trim()
  const candidate = clean(rawName)
  if (candidate) return candidate
  const fallback = clean(fallbackId)
  return fallback || 'asset'
}

/**
 * @param {unknown} value
 */
function str(value) {
  if (typeof value !== 'string') return ''
  return typeof value.toWellFormed === 'function' ? value.toWellFormed() : value
}

/**
 * @param {typeof DEFAULT_FS} fs
 * @param {string} file
 * @param {string} text
 */
function atomicWrite(fs, file, text) {
  atomicWriteFileSync(file, text, {
    ...(fs !== DEFAULT_FS ? { fs } : {}),
    mode: 0o600,
    dirMode: 0o700,
    fsync: false,
  })
}

/**
 * Unselected type falls into custom (displayed as 未分类).
 * Accepts built-in types and any optional caller-supplied extra IDs (synced cloud / custom categories).
 * @param {unknown} type
 * @param {Set<string>} [allowedExtra]
 */
export function normalizeType(type, allowedExtra) {
  const raw = str(type).trim()
  if (raw === '') return 'custom'
  if (TYPE_SET.has(raw) || (allowedExtra instanceof Set && allowedExtra.has(raw))) return raw
  throw new AssetsError('type-invalid', `unknown asset type; expected one of: ${ASSET_TYPES.join(', ')}`)
}

/**
 * @param {unknown} name
 */
export function normalizeName(name) {
  const trimmed = str(name).trim()
  if (!trimmed) throw new AssetsError('name-required', 'display name is required')
  if (trimmed.length > NAME_MAX) throw new AssetsError('name-invalid', `display name must be at most ${NAME_MAX} characters`)
  if (HANDLE_FORBIDDEN.test(trimmed)) throw new AssetsError('name-invalid', 'display name cannot contain slashes or control characters')
  return trimmed
}

/**
 * @param {unknown} description
 */
export function normalizeDescription(description) {
  const text = str(description)
  if (text.length > DESCRIPTION_MAX) throw new AssetsError('description-too-long', `description must be at most ${DESCRIPTION_MAX} characters`)
  return text
}

/**
 * @param {unknown} tags
 * @returns {string[]}
 */
export function normalizeTags(tags) {
  if (tags == null) return []
  if (!Array.isArray(tags)) throw new AssetsError('tags-invalid', 'tags must be an array of strings')
  const out = []
  const seen = new Set()
  for (const item of tags) {
    const tag = str(item).trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= 20) break
  }
  return out
}

/**
 * Handle used in @type/name citations. Same display name shares one handle.
 * @param {string} name
 */
export function handleOf(name) {
  return name.trim().replace(/\s+/g, ' ')
}

/**
 * Resolve a ledger file row to an absolute path inside the vault when possible.
 * @param {{ relative_path?: string, real_path?: string }} file
 * @param {string | undefined} vaultRoot
 */
function absoluteOf(file, vaultRoot) {
  const rel = str(file?.relative_path).trim()
  if (rel && vaultRoot) {
    try {
      return resolveVaultRelPath(vaultRoot, rel)
    } catch {
      return ''
    }
  }
  return str(file?.real_path).trim()
}

/**
 * Visible file probe: missing path → hidden (record stays on disk JSON).
 * @param {string} absPath
 * @param {{ statSync: typeof statSync }} fs
 * @param {{ relative_path?: string, original_name?: string }} [file]
 */
function fileView(absPath, fs, file = {}) {
  const path = str(absPath).trim()
  if (!path) return null
  try {
    const info = fs.statSync(path)
    if (!info.isFile() && !info.isDirectory()) return null
    const name = str(file.original_name) || basename(path.replace(/\/+$/, '')) || path
    const ext = extOf(name)
    const kind = info.isDirectory() ? 'directory' : bucketOf(ext)
    const relative = str(file.relative_path)
    return {
      ...(relative ? { relative_path: relative } : {}),
      real_path: path,
      original_name: name,
      kind,
      size: info.isFile() ? Number(info.size) || 0 : null,
      visible: true,
    }
  } catch {
    return null
  }
}

/**
 * @param {{
 *   id: string,
 *   name: string,
 *   handle: string,
 *   type: string,
 *   description: string,
 *   tags: string[],
 *   files: { id: string, relative_path?: string, real_path?: string, original_name?: string }[],
 *   cover_file_id: string | null,
 *   source: string,
 *   created_at: string,
 *   updated_at: string,
 * }} asset
 * @param {{ statSync: typeof statSync }} fs
 * @param {string | undefined} vaultRoot
 */
function viewOf(asset, fs, vaultRoot, citeLabelResolver = typeCiteLabel) {
  const visibleFiles = []
  for (const file of asset.files) {
    const abs = absoluteOf(file, vaultRoot)
    const live = fileView(abs, fs, file)
    if (!live) continue
    visibleFiles.push({
      id: file.id,
      uri: toAssetUri(abs, { scope: asset.type }),
      ...live,
    })
  }
  const cover = visibleFiles.find((row) => row.id === asset.cover_file_id)
    ?? visibleFiles.find((row) => row.kind === 'image')
    ?? visibleFiles[0]
    ?? null
  const label = typeof citeLabelResolver === 'function' ? citeLabelResolver(asset.type) : typeCiteLabel(asset.type)
  return {
    ...asset,
    uri: formatAssetUri(asset.type, asset.handle || asset.id),
    files: visibleFiles,
    cover_file_id: cover ? cover.id : null,
    cover: cover,
    missing_file_count: asset.files.length - visibleFiles.length,
    cite: `@${label}/${asset.name}`,
  }
}

/**
 * @param {string} type
 */
export function typeCiteLabel(type) {
  return TYPE_CITE[type] || TYPE_CITE.custom
}

/**
 * @param {string} name
 * @param {string} type
 */
export function citeOf(name, type) {
  return `@${typeCiteLabel(type)}/${name}`
}

/**
 * @param {unknown[]} files
 * @param {{ statSync: typeof statSync, accessSync: typeof accessSync, constants: typeof constants }} fs
 * @param {{ requireExisting?: boolean }} [opts]
 */
function normalizeFiles(files, fs, opts = {}) {
  if (files == null) return []
  if (!Array.isArray(files)) throw new AssetsError('files-invalid', 'files must be an array')
  const out = []
  const seen = new Set()
  for (const item of files) {
    const path = typeof item === 'string' ? item.trim() : str(item?.real_path ?? item?.path).trim()
    if (!path) continue
    if (seen.has(path)) continue
    seen.add(path)
    assertSafeIngestSource(path, fs)
    const statusFile = statStatus(path, 'file', { stat: (p) => fs.statSync(p) })
    const statusDir = statStatus(path, 'directory', { stat: (p) => fs.statSync(p) })
    const exists = statusFile === 'ok' || statusDir === 'ok'
    if (!exists) {
      // Spec: missing paths are refused as files, the asset itself can still be created.
      if (opts.requireExisting) throw new AssetsError('path-not-found', 'path does not exist')
      continue
    }
    try {
      fs.accessSync(path, fs.constants.R_OK)
    } catch {
      if (opts.requireExisting) throw new AssetsError('path-denied', 'path is not readable')
      continue
    }
    const name = typeof item === 'object' && item ? str(item.original_name) : ''
    out.push({
      id: newRecordId('fil'),
      real_path: path,
      original_name: name || basename(path.replace(/\/+$/, '')) || path,
    })
  }
  return out
}

/**
 * @param {{
 *   paths?: { libraryFile: string, mappingsFile?: string, dir?: string, filesDir?: string },
 *   fs?: Partial<typeof DEFAULT_FS>,
 *   migrateFrom?: { list?: Function },
 * }} [opts]
 */
export function createLibraryStore(opts = {}) {
  const fs = opts.fs ? { ...DEFAULT_FS, ...opts.fs } : DEFAULT_FS
  const paths = opts.paths ?? {}
  const trustedRoot = paths.trustedRoot || ''
  const vaultRoot = paths.dir || (paths.libraryFile ? dirname(paths.libraryFile) : '')
  const filesDir = paths.filesDir || (vaultRoot ? join(vaultRoot, 'data', 'files') : '')
  const textVersionsDir = paths.textVersionsDir || (vaultRoot ? join(vaultRoot, 'data', 'text-versions') : '')
  const onRemoveAsset = typeof opts.onRemoveAsset === 'function' ? opts.onRemoveAsset : null
  const getCloudCategories = typeof opts.getCloudCategories === 'function' ? opts.getCloudCategories : null

  function hydrateCustomCategories(rawList) {
    if (!Array.isArray(rawList)) return []
    const out = []
    const seenIds = new Set()
    const seenNames = new Set()
    for (const row of rawList) {
      if (!row || typeof row !== 'object') continue
      const id = str(row.id).trim()
      const name = str(row.name).trim()
      if (!CUSTOM_CATEGORY_ID_RE.test(id) || seenIds.has(id)) continue
      if (!name || Array.from(name).length > CUSTOM_CATEGORY_NAME_MAX || CUSTOM_CATEGORY_FORBIDDEN.test(name)) continue
      const nameKey = name.toLowerCase()
      if (RESERVED_CATEGORY_NAMES.has(nameKey) || seenNames.has(nameKey)) continue
      seenIds.add(id)
      seenNames.add(nameKey)
      out.push({
        id,
        name,
        created_at: str(row.created_at) || new Date().toISOString(),
      })
    }
    return out
  }

  function loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(paths.libraryFile, 'utf8'))
      if (raw && typeof raw === 'object' && Array.isArray(raw.assets)) {
        const customCategories = hydrateCustomCategories(raw.custom_categories)
        const customIds = new Set(customCategories.map((entry) => entry.id))
        const assets = raw.assets.filter((row) => row && typeof row === 'object' && typeof row.id === 'string' && typeof row.name === 'string')
        return {
          schema: 2,
          revision: Number(raw.revision) || 0,
          migrated_mappings: Boolean(raw.migrated_mappings),
          custom_categories: customCategories,
          assets: assets.map((row) => hydrateAsset(row, customIds)),
        }
      }
    } catch {
      // fall through
    }
    return { schema: 2, revision: 0, migrated_mappings: false, custom_categories: [], assets: [] }
  }

  /**
   * Preserve built-in types, known user custom categories, and syntactically valid
   * dynamic cloud category IDs so offline restarts before gateway cache loads never
   * coerce synced assets back to `custom`.
   * @param {any} row
   * @param {Set<string>} [customIds]
   */
  function hydrateAsset(row, customIds = new Set()) {
    const name = str(row.name)
    const rawType = str(row.type).trim()
    const type = (TYPE_SET.has(rawType) || customIds.has(rawType) || isValidDynamicCategoryId(rawType))
      ? rawType
      : 'custom'
    const files = Array.isArray(row.files)
      ? row.files.filter((file) => file && (typeof file.relative_path === 'string' || typeof file.real_path === 'string')).map((file) => {
          const relative = str(file.relative_path)
          const real = str(file.real_path)
          return {
            id: typeof file.id === 'string' ? file.id : newRecordId('fil'),
            ...(relative ? { relative_path: relative } : {}),
            ...(real && !relative ? { real_path: real } : {}),
            original_name: str(file.original_name) || basename((relative || real).replace(/\/+$/, '')),
          }
        })
      : []
    return {
      id: row.id,
      name,
      handle: str(row.handle) || handleOf(name),
      type,
      description: str(row.description),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag) => typeof tag === 'string') : [],
      files,
      cover_file_id: typeof row.cover_file_id === 'string' ? row.cover_file_id : null,
      source: str(row.source) || 'manual',
      created_at: str(row.created_at) || new Date().toISOString(),
      updated_at: str(row.updated_at) || str(row.created_at) || new Date().toISOString(),
    }
  }

  let state = loadState()

  function resolveCloudCategories() {
    let snapshot = null
    if (getCloudCategories) {
      snapshot = getCloudCategories()
    }
    const rawList = Array.isArray(snapshot?.categories) ? snapshot.categories : []
    const isGateway = snapshot?.source === 'gateway' && rawList.length > 0
    const seen = new Set()
    const out = []

    const pushCloudEntry = (raw) => {
      const id = str(raw?.id).trim()
      if (!isValidDynamicCategoryId(id) || id === 'knowledge' || id === 'custom' || seen.has(id)) return
      seen.add(id)
      const override = CLOUD_CATEGORY_LABEL_OVERRIDES[id]
      const builtin = BUILT_IN_CLOUD_MAP.get(id)
      const zh = override?.zh || str(raw?.zh).trim() || builtin?.zh || id
      const en = override?.en || str(raw?.en).trim() || builtin?.en || zh
      out.push({ id, zh, en, kind: 'cloud' })
    }

    if (isGateway) {
      for (const entry of rawList) pushCloudEntry(entry)
    } else {
      for (const entry of rawList) pushCloudEntry(entry)
      for (const builtin of BUILT_IN_CLOUD_CATEGORIES) {
        if (!seen.has(builtin.id)) {
          seen.add(builtin.id)
          out.push({ id: builtin.id, zh: builtin.zh, en: builtin.en, kind: 'cloud' })
        }
      }
    }
    return out
  }

  function listCategories() {
    const cloudCats = resolveCloudCategories()
    const builtinExt = BUILT_IN_LOCAL_EXTENSION_CATEGORIES.map((entry) => ({
      id: entry.id,
      zh: entry.zh,
      en: entry.en,
      kind: 'builtin',
    }))
    const customCats = state.custom_categories.map((entry) => ({
      id: entry.id,
      name: entry.name,
      zh: entry.name,
      en: entry.name,
      kind: 'custom',
      created_at: entry.created_at,
    }))
    return [...cloudCats, ...builtinExt, ...customCats]
  }

  function listCustomCategories() {
    return state.custom_categories.map((entry) => ({ ...entry }))
  }

  function knownTypeSet() {
    const ids = new Set(ASSET_TYPES)
    for (const cat of listCategories()) ids.add(cat.id)
    return ids
  }

  function isKnownType(type) {
    const raw = str(type).trim()
    if (!raw) return false
    return knownTypeSet().has(raw)
  }

  function citeLabelOf(type) {
    const id = str(type).trim()
    const custom = state.custom_categories.find((entry) => entry.id === id)
    if (custom) return custom.name
    if (Object.hasOwn(TYPE_CITE, id)) return TYPE_CITE[id]
    const cloudMatch = resolveCloudCategories().find((entry) => entry.id === id)
    if (cloudMatch?.zh) return cloudMatch.zh
    return TYPE_CITE.custom
  }

  function normalizeStoreType(type, allowDynamic = false) {
    const raw = str(type).trim()
    if (raw === '') return 'custom'
    const allowed = knownTypeSet()
    if (allowed.has(raw) || (allowDynamic && isValidDynamicCategoryId(raw))) return raw
    throw new AssetsError('type-invalid', `unknown asset type; expected one of: ${[...allowed].join(', ')}`)
  }

  function assertUniqueCategoryName(name, excludeId = '') {
    const key = name.toLowerCase()
    if (RESERVED_CATEGORY_NAMES.has(key)) {
      throw new AssetsError('category-name-conflict', `category name "${name}" is reserved`)
    }
    for (const cat of listCategories()) {
      if (excludeId && cat.id === excludeId) continue
      const candidates = [cat.name, cat.zh, cat.en].filter((val) => typeof val === 'string' && val.trim() !== '')
      if (candidates.some((val) => val.trim().toLowerCase() === key)) {
        throw new AssetsError('category-name-conflict', `category "${name}" already exists`)
      }
    }
    for (const [id, label] of Object.entries(TYPE_CITE)) {
      if (excludeId && id === excludeId) continue
      if (label.toLowerCase() === key) {
        throw new AssetsError('category-name-conflict', `category "${name}" already exists`)
      }
    }
  }

  function addCustomCategory(rawName) {
    const name = normalizeCustomCategoryName(rawName)
    if (state.custom_categories.length >= CUSTOM_CATEGORY_MAX_COUNT) {
      throw new AssetsError('category-limit-reached', `at most ${CUSTOM_CATEGORY_MAX_COUNT} custom categories are allowed`)
    }
    assertUniqueCategoryName(name)
    const entry = {
      id: newRecordId('cat'),
      name,
      created_at: new Date().toISOString(),
    }
    state.custom_categories.push(entry)
    state.revision += 1
    try {
      persist()
    } catch (error) {
      state.custom_categories.pop()
      state.revision -= 1
      throw error
    }
    return { ...entry }
  }

  function renameCustomCategory(id, rawName) {
    const targetId = str(id).trim()
    const target = state.custom_categories.find((entry) => entry.id === targetId)
    if (!target) {
      throw new AssetsError('category-not-found', `custom category ${targetId || '(empty)'} not found`)
    }
    const name = normalizeCustomCategoryName(rawName)
    assertUniqueCategoryName(name, targetId)
    if (target.name === name) return { ...target }
    const previousName = target.name
    target.name = name
    state.revision += 1
    try {
      persist()
    } catch (error) {
      target.name = previousName
      state.revision -= 1
      throw error
    }
    return { ...target }
  }

  function removeCustomCategory(id) {
    const targetId = str(id).trim()
    const index = state.custom_categories.findIndex((entry) => entry.id === targetId)
    if (index < 0) {
      throw new AssetsError('category-not-found', `custom category ${targetId || '(empty)'} not found`)
    }
    const removed = state.custom_categories[index]
    const updatedAssets = []
    const now = new Date().toISOString()
    for (const asset of state.assets) {
      if (asset.type === targetId) {
        updatedAssets.push({ asset, prevType: asset.type, prevUpdatedAt: asset.updated_at })
        asset.type = 'custom'
        asset.updated_at = now
      }
    }
    state.custom_categories.splice(index, 1)
    state.revision += 1
    try {
      persist()
    } catch (error) {
      state.custom_categories.splice(index, 0, removed)
      for (const item of updatedAssets) {
        item.asset.type = item.prevType
        item.asset.updated_at = item.prevUpdatedAt
      }
      state.revision -= 1
      throw error
    }
    return { id: targetId, reassignedCount: updatedAssets.length }
  }

  /**
   * @param {{ id: string, relative_path?: string, real_path?: string, original_name?: string }} file
   */
  function persistableFile(file) {
    const relative = str(file.relative_path)
    const row = {
      id: file.id,
      original_name: str(file.original_name),
    }
    if (relative) row.relative_path = relative
    else if (file.real_path) row.real_path = file.real_path
    return row
  }

  function persist() {
    atomicWrite(fs, paths.libraryFile, `${JSON.stringify({
      schema: 2,
      revision: state.revision,
      migrated_mappings: state.migrated_mappings,
      custom_categories: state.custom_categories,
      assets: state.assets.map((asset) => ({
        ...asset,
        files: asset.files.map(persistableFile),
      })),
    }, null, 2)}\n`)
  }

  function managedDirOf(assetId) {
    return filesDir ? join(filesDir, assetId) : ''
  }

  /**
   * Copy a leftover desktop path into the vault. Missing sources stay hidden.
   * @param {string} assetId
   * @param {{ id: string, relative_path?: string, real_path?: string, original_name?: string }} file
   */
  function materializeFileSync(assetId, file) {
    if (str(file.relative_path)) return file
    const source = str(file.real_path)
    if (!source || !filesDir || !vaultRoot) return file
    try {
      const copied = copyIntoVaultSync({
        sourceAbs: source,
        destDir: managedDirOf(assetId),
        vaultRoot,
        trustedRoot,
        originalName: file.original_name || basename(source.replace(/\/+$/, '')),
        fs,
      })
      return {
        id: file.id,
        relative_path: copied.relativePath,
        original_name: file.original_name || copied.name,
      }
    } catch {
      return file
    }
  }

  function materializeAssetSync(asset) {
    if (!asset || !Array.isArray(asset.files) || asset.files.length === 0) return asset
    let changed = false
    const files = asset.files.map((file) => {
      const next = materializeFileSync(asset.id, file)
      if (next !== file) changed = true
      return next
    })
    if (!changed) return asset
    asset.files = files
    persist()
    return asset
  }

  /**
   * Async counterpart of `materializeAssetSync` for non-blocking text routes.
   * @param {any} asset
   */
  async function materializeAssetAsync(asset) {
    if (!asset || !Array.isArray(asset.files) || asset.files.length === 0) return asset
    if (!filesDir || !vaultRoot) return asset
    let changed = false
    const nextFiles = []
    for (const file of asset.files) {
      if (str(file.relative_path)) {
        nextFiles.push(file)
        continue
      }
      const source = str(file.real_path)
      if (!source) {
        nextFiles.push(file)
        continue
      }
      try {
        const copied = await copyIntoVault({
          sourceAbs: source,
          destDir: managedDirOf(asset.id),
          vaultRoot,
          trustedRoot,
          originalName: file.original_name || basename(source.replace(/\/+$/, '')),
          fs,
        })
        nextFiles.push({
          id: file.id,
          relative_path: copied.relativePath,
          original_name: file.original_name || copied.name,
        })
        changed = true
      } catch (error) {
        console.warn('[omnimux-assets] async asset materialize fallback:', error?.message || error)
        nextFiles.push(file)
      }
    }
    if (!changed) return asset
    asset.files = nextFiles
    persist()
    return asset
  }

  /** @type {Map<string, Promise<unknown>>} */
  const textWriteLocks = new Map()

  /**
   * Serialize concurrent text writes on the same managed file so overlapping
   * ETag checks and atomic renames cannot race or silently clobber each other.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function withTextWriteLock(key, fn) {
    const previous = textWriteLocks.get(key) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const settled = run.then(() => undefined, () => undefined)
    textWriteLocks.set(key, settled)
    void settled.finally(() => {
      if (textWriteLocks.get(key) === settled) textWriteLocks.delete(key)
    })
    return run
  }

  /**
   * @param {string} assetId
   * @param {unknown} files
   * @param {{ requireExisting?: boolean, verifiedFds?: Map<string, number>, prepareFiles?: Function }} [opts]
   */
  async function materializeIncomingFiles(assetId, files, opts = {}) {
    const sources = opts.prepareFiles
      ? (await opts.prepareFiles(files)).map(file => ({ ...file, id: newRecordId('fil') }))
      : normalizeFiles(files, fs, { requireExisting: Boolean(opts.requireExisting) })
    if (!filesDir || !vaultRoot) return sources
    const out = []
    for (const file of sources) {
      const source = str(file.real_path)
      if (!source) continue
      const verifiedFd = opts.verifiedFds instanceof Map ? opts.verifiedFds.get(source) : undefined
      const copied = await copyIntoVault({
        sourceAbs: source,
        destDir: managedDirOf(assetId),
        vaultRoot,
        trustedRoot,
        originalName: file.original_name,
        tree: file.tree,
        ...(typeof verifiedFd === 'number' ? { sourceFd: verifiedFd } : {}),
        fs,
      })
      out.push({
        id: file.id,
        relative_path: copied.relativePath,
        original_name: file.original_name || copied.name,
      })
    }
    return out
  }

  /**
   * 往既有资产追加文件引用：只把新来源复制进该资产既有的受管目录，绝不重拷
   * 既有引用、绝不动 cover_file_id。与 update({files}) 的分工——后者整体替换
   * files 并重置封面，因此不能用来「再加一个文件」。
   * 空输入与全部被跳过的输入都是无操作：不改版本号，返回当前视图。
   * @param {string} assetId
   * @param {unknown} incoming
   */
  async function appendFiles(assetId, incoming, targetFileId) {
    const found = state.assets.find((asset) => asset.id === assetId)
    if (!found) throw new AssetsError('asset-not-found', 'asset not found')
    const sources = normalizeFiles(incoming, fs, { requireExisting: false })
    // 无受管目录时与 materializeIncomingFiles 同样降级：不复制、不改账本。
    if (sources.length === 0 || !filesDir || !vaultRoot) return viewOf(found, fs, vaultRoot, citeLabelOf)
    const target=targetFileId?found.files.find(file=>file.id===targetFileId):null
    const destDir=target?absoluteOf(target,vaultRoot):managedDirOf(found.id)
    if(targetFileId){
      const expectedRoot=join(fs.realpathSync(vaultRoot),relative(resolve(vaultRoot),resolve(managedDirOf(found.id))))
      if(!target||!target.relative_path||!isInsideDir(destDir,managedDirOf(found.id))||!isInsideDir(expectedRoot,fs.realpathSync(vaultRoot))||fs.realpathSync(managedDirOf(found.id))!==expectedRoot||fs.realpathSync(destDir)!==join(expectedRoot,relative(managedDirOf(found.id),destDir))||!fs.statSync(destDir).isDirectory())throw new AssetsError('path-denied','target folder is not owned by this asset')
    }
    const appended = []
    for (const file of sources) {
      if(target){
        try {
          const existing=join(destDir,basename(file.real_path))
          if(fs.realpathSync(existing)!==join(fs.realpathSync(destDir),basename(file.real_path))||!fs.readFileSync(existing).equals(fs.readFileSync(file.real_path)))throw new AssetsError('file-conflict','target folder already contains different content')
          continue
        } catch(error){if(error.code!=='ENOENT')throw error}
      }
      const source = str(file.real_path)
      if (!source) continue
      const copied = await copyIntoVault({
        sourceAbs: source,
        destDir,
        vaultRoot,
        trustedRoot,
        originalName: file.original_name,
        fs,
      })
      appended.push({
        id: file.id,
        relative_path: copied.relativePath,
        original_name: file.original_name || copied.name,
      })
    }
    if (appended.length === 0) return viewOf(found, fs, vaultRoot, citeLabelOf)
    const previousFiles = found.files
    const previousUpdatedAt = found.updated_at
    found.files = target ? previousFiles : [...previousFiles, ...appended]
    found.updated_at = new Date().toISOString()
    state.revision += 1
    try {
      persist()
    } catch (error) {
      // 与 add() 同一纪律：落盘失败即撤回本次内存追加（含时间戳与版本号），
      // 账本保持上一次成功状态。不回收受管目录 —— 里面既有引用仍在使用，
      // 只回收整目录会连旧文件一起删掉。
      found.files = previousFiles
      found.updated_at = previousUpdatedAt
      state.revision -= 1
      throw error
    }
    return viewOf(found, fs, vaultRoot, citeLabelOf)
  }

  function recycleManagedDir(assetId) {
    const dir = managedDirOf(assetId)
    if (!dir || !vaultRoot || !isInsideDir(dir, vaultRoot)) return
    if (typeof fs.rmSync === 'function') {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore recycle failure
      }
    }
  }

  /**
   * One-shot: each v0.1 mapping becomes a custom asset pointing at the same path.
   * @param {{ list: Function }} mappings
   */
  function migrateMappings(mappings) {
    if (state.migrated_mappings) return { migrated: 0 }
    const rows = typeof mappings?.list === 'function' ? mappings.list() : []
    let count = 0
    for (const mapping of rows) {
      if (!mapping || typeof mapping.id !== 'string') continue
      const already = state.assets.some((asset) => asset.source === 'migrated-mapping' && asset.id === `ast_${mapping.id.replace(/^map_/, '')}`)
      if (already) continue
      const name = str(mapping.display_name) || basename(str(mapping.real_path)) || mapping.id
      let uniqueName = name
      let suffix = 2
      while (state.assets.some((asset) => asset.handle === handleOf(uniqueName))) {
        uniqueName = `${name} (${suffix})`
        suffix += 1
      }
      const now = new Date().toISOString()
      const path = str(mapping.real_path)
      state.assets.push({
        id: newRecordId('ast'),
        name: uniqueName,
        handle: handleOf(uniqueName),
        type: 'custom',
        description: '',
        tags: [],
        files: path
          ? [{ id: newRecordId('fil'), real_path: path, original_name: basename(path.replace(/\/+$/, '')) || path }]
          : [],
        cover_file_id: null,
        source: 'migrated-mapping',
        created_at: str(mapping.created_at) || now,
        updated_at: now,
      })
      count += 1
    }
    state.migrated_mappings = true
    state.revision += 1
    persist()
    return { migrated: count }
  }

  function list(filter = {}) {
    const type = str(filter.type).trim()
    const query = str(filter.query).trim()
    let rows = state.assets.map((asset) => viewOf(materializeAssetSync(asset), fs, vaultRoot, citeLabelOf))
    if (type && type !== 'all') rows = rows.filter((row) => row.type === type)
    if (query) {
      rows = rankCatalogItems(rows, query, {
        getFields: (row) => [
          { text: row.name, weight: 6 },
          { text: row.handle, weight: 5 },
          { text: row.tags.join(' '), weight: 4 },
          { text: row.description, weight: 2.5 },
          { text: row.type, weight: 1.5 },
          { text: citeLabelOf(row.type), weight: 1.5 },
        ],
        tieBreaker: (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)),
      }).map((entry) => entry.item)
      return rows
    }
    rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    return rows
  }

  /**
   * @param {string} idOrHandle
   */
  function get(idOrHandle) {
    const key = str(idOrHandle)
    let parsedKey = key
    if (isAssetUri(key)) {
      const parsed = parseAssetUri(key)
      if (parsed) {
        parsedKey = parsed.path || parsed.scope
      }
    }
    const found = state.assets.find((asset) => (
      asset.id === key ||
      asset.handle === key ||
      asset.id === parsedKey ||
      asset.handle === parsedKey ||
      formatAssetUri(asset.type, asset.handle) === key ||
      formatAssetUri(asset.type, asset.id) === key
    ))
    return found ? { ...found, files: found.files.map((file) => ({ ...file })) } : null
  }

  /**
   * 按来源字符串精确查一条资产，形态同 get()（浅拷贝，files 逐条浅拷贝）。
   * 同一来源可能有多条（例如旧记录缺文件或磁盘文件失踪后又新建）：按 updated_at 从新到旧排序；
   * 传 `{ requireFiles: true }` 时按实化视图（`viewOf(materializeAssetSync(...)).files.length > 0`）筛选，
   * 确保新近的 0 文件或磁盘缺文件记录不会遮蔽较早但仍完好的有效副本。
   * @param {unknown} source
   * @param {{ requireFiles?: boolean }} [opts]
   */
  function findBySource(source, opts = {}) {
    const key = String(source)
    const requireFiles = Boolean(opts?.requireFiles)
    const candidates = []
    for (let idx = 0; idx < state.assets.length; idx += 1) {
      const asset = state.assets[idx]
      if (String(asset.source) === key) candidates.push({ asset, idx })
    }
    if (candidates.length === 0) return null
    candidates.sort((a, b) => {
      const cmp = String(b.asset.updated_at).localeCompare(String(a.asset.updated_at))
      return cmp !== 0 ? cmp : b.idx - a.idx
    })
    if (!requireFiles) {
      const found = candidates[0].asset
      return { ...found, files: found.files.map((file) => ({ ...file })) }
    }
    for (const { asset } of candidates) {
      if (!Array.isArray(asset.files) || asset.files.length === 0) continue
      const view = viewOf(materializeAssetSync(asset), fs, vaultRoot, citeLabelOf)
      if (view.files.length > 0) {
        return { ...asset, files: asset.files.map((file) => ({ ...file })) }
      }
    }
    return null
  }

  /**
   * @param {string} idOrHandle
   */
  function getView(idOrHandle) {
    const found = get(idOrHandle)
    if (!found) return null
    const live = state.assets.find((asset) => asset.id === found.id)
    return viewOf(materializeAssetSync(live || found), fs, vaultRoot, citeLabelOf)
  }

  /** @type {Set<string>} */
  const pendingHandles = new Set()

  /**
   * @param {{ name: unknown, type?: unknown, description?: unknown, tags?: unknown, files?: unknown, source?: string }} input
   * @param {{ requireExisting?: boolean, requireFiles?: boolean, verifiedFds?: Map<string, number>, prepareFiles?: Function, allowDynamicType?: boolean }} [addOpts]
   */
  async function add(input, addOpts = {}) {
    const name = normalizeName(input?.name)
    const handle = handleOf(name)
    if (state.assets.some((asset) => asset.handle === handle) || pendingHandles.has(handle)) {
      throw new AssetsError('name-conflict', 'an asset with this name already exists')
    }
    const type = normalizeStoreType(input?.type, addOpts.allowDynamicType === true)
    const description = normalizeDescription(input?.description)
    const tags = normalizeTags(input?.tags)
    pendingHandles.add(handle)
    try {
      const now = new Date().toISOString()
      const asset = {
        id: newRecordId('ast'),
        name,
        handle,
        type,
        description,
        tags,
        files: [],
        cover_file_id: null,
        source: str(input?.source) || 'manual',
        created_at: now,
        updated_at: now,
      }
      asset.files = await materializeIncomingFiles(asset.id, input?.files, {
        requireExisting: Boolean(addOpts.requireExisting),
        verifiedFds: addOpts.verifiedFds,
        prepareFiles: addOpts.prepareFiles,
      })
      if (addOpts.requireFiles && asset.files.length === 0) {
        recycleManagedDir(asset.id)
        throw new AssetsError('path-not-found', 'promoted artifact file could not be materialized')
      }
      asset.cover_file_id = asset.files[0]?.id ?? null
      state.assets.push(asset)
      state.revision += 1
      try {
        persist()
      } catch (error) {
        // 提交失败不留幽灵资产：撤回本次内存变更并回收已复制的受管文件，
        // 账本保持上一次成功状态。不借 remove()/persist() 二次落盘 ——
        // 落盘刚才已证明不可用，再写一次只会再次失败并掩盖原错。
        const index = state.assets.indexOf(asset)
        if (index >= 0) state.assets.splice(index, 1)
        state.revision -= 1
        recycleManagedDir(asset.id)
        throw error
      }
      return viewOf(asset, fs, vaultRoot, citeLabelOf)
    } finally {
      pendingHandles.delete(handle)
    }
  }

  /**
   * @param {string} id
   * @param {{ name?: unknown, type?: unknown, description?: unknown, tags?: unknown, files?: unknown }} patch
   * @param {{ prepareFiles?: Function }} [opts]
   */
  async function update(id, patch, opts = {}) {
    const current = state.assets.find((asset) => asset.id === id)
    if (!current) throw new AssetsError('asset-not-found', 'asset not found')
    const changes = {}
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'name')) {
      const name = normalizeName(patch.name)
      const handle = handleOf(name)
      if (pendingHandles.has(handle) || state.assets.some(asset => asset !== current && asset.handle === handle)) {
        throw new AssetsError('name-conflict', 'an asset with this name already exists')
      }
      changes.name = name
      changes.handle = handle
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'type')) {
      changes.type = str(patch.type).trim() === current.type ? current.type : normalizeStoreType(patch.type)
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'description')) {
      changes.description = normalizeDescription(patch.description)
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'tags')) {
      changes.tags = normalizeTags(patch.tags)
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'files')) {
      // Another update may release the original name while the copy is in progress.
      if (changes.handle) pendingHandles.add(changes.handle)
      try {
        changes.files = await materializeIncomingFiles(id, patch.files, opts)
        changes.cover_file_id = changes.files[0]?.id ?? null
      } finally {
        if (changes.handle) pendingHandles.delete(changes.handle)
      }
    }
    if (!state.assets.includes(current)) throw new AssetsError('asset-not-found', 'asset not found')
    changes.updated_at = new Date().toISOString()
    Object.assign(current, changes)
    state.revision += 1
    persist()
    return viewOf(current, fs, vaultRoot, citeLabelOf)
  }

  /**
   * Drop the JSON record and recycle `data/files/<id>/`. Never unlinks user originals.
   * @param {string} id
   */
  function remove(id) {
    const index = state.assets.findIndex((asset) => asset.id === id)
    if (index < 0) throw new AssetsError('asset-not-found', 'asset not found')
    const assetId = state.assets[index].id
    state.assets.splice(index, 1)
    state.revision += 1
    persist()
    recycleManagedDir(assetId)
    if (onRemoveAsset) {
      void Promise.resolve(onRemoveAsset(assetId)).catch((error) => {
        console.warn('[omnimux-assets] onRemoveAsset cleanup failed:', error?.message || error)
      })
    }
  }

  function revision() {
    return state.revision
  }

  /**
   * Keep a drill-down inside one stored file ref. Same escape rules as mapping
   * scan: lexical resolve + realpath must stay under the file root.
   * @param {string} rootPath
   * @param {string} subPath
   */
  function resolveFileSubPath(rootPath, subPath) {
    const cleaned = String(subPath ?? '').replace(/^\/+/, '')
    if (cleaned === '') return rootPath
    let rootReal
    try {
      rootReal = fs.realpathSync ? fs.realpathSync(rootPath) : resolve(rootPath)
    } catch {
      throw new AssetsError('path-not-found', 'file root does not exist')
    }
    const resolved = resolve(rootReal, cleaned)
    if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the file root')
    }
    let real
    try {
      real = fs.realpathSync ? fs.realpathSync(resolved) : resolved
    } catch {
      throw new AssetsError('path-not-found', 'sub path does not exist')
    }
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the file root')
    }
    return real
  }

  /**
   * One-layer listing for an asset file ref. Directories are not flattened.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   */
  function listFileEntries(assetId, fileId, subPath = '') {
    const live = get(assetId)
    if (!live) throw new AssetsError('asset-not-found', 'asset not found')
    const stored = state.assets.find((row) => row.id === live.id) || live
    materializeAssetSync(stored)
    const file = stored.files.find((row) => row.id === fileId)
    if (!file) throw new AssetsError('path-not-found', 'asset file not found')
    const abs = absoluteOf(file, vaultRoot)
    const view = fileView(abs, fs, file)
    if (!view) throw new AssetsError('path-not-found', 'path does not exist')
    if (view.kind !== 'directory') {
      if (String(subPath ?? '') !== '') {
        throw new AssetsError('path-not-dir', 'file refs have no sub directories')
      }
      return { file: { id: file.id, ...view }, path: '', entries: scanFile(abs, { stat: (p) => fs.statSync(p) }) }
    }
    const target = resolveFileSubPath(abs, subPath)
    const prefix = String(subPath ?? '').replace(/^\/+|\/+$/g, '')
    return {
      file: { id: file.id, ...view },
      path: prefix,
      entries: scanDir(target, { prefix }, { readdir: (p) => fs.readdirSync(p), stat: (p) => fs.statSync(p) }),
    }
  }

  /**
   * Resolve an in-library media file for read-only preview. Directories and
   * unknown types are refused — never streams a user path blindly.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   * @returns {{ absolutePath: string, mime: string, size: number }}
   */
  function resolvePreview(assetId, fileId, subPath = '') {
    const live = get(assetId)
    if (!live) throw new AssetsError('asset-not-found', 'asset not found')
    const stored = state.assets.find((row) => row.id === live.id) || live
    materializeAssetSync(stored)
    const file = stored.files.find((row) => row.id === fileId)
    if (!file) throw new AssetsError('path-not-found', 'asset file not found')
    const abs = absoluteOf(file, vaultRoot)
    const view = fileView(abs, fs, file)
    if (!view) throw new AssetsError('path-not-found', 'path does not exist')
    let absolutePath = abs
    if (view.kind === 'directory') {
      const cleaned = String(subPath ?? '').replace(/^\/+/, '')
      if (cleaned === '') throw new AssetsError('path-not-dir', 'folders cannot be previewed')
      absolutePath = resolveFileSubPath(abs, cleaned)
    } else if (String(subPath ?? '') !== '') {
      throw new AssetsError('path-not-dir', 'file refs have no sub directories')
    }
    let info
    try {
      info = fs.statSync(absolutePath)
    } catch {
      throw new AssetsError('path-not-found', 'path does not exist')
    }
    if (!info.isFile()) throw new AssetsError('path-not-dir', 'preview target is not a file')
    const mime = previewMimeOf(basename(absolutePath.replace(/\/+$/, '')))
    if (!mime) throw new AssetsError('path-unsupported', 'preview only supports image, video, and audio')
    return { absolutePath, mime, size: Number(info.size) || 0, mtimeMs: Number(info.mtimeMs) || 0 }
  }

  /**
   * Resolve one in-library entry (a file or a directory) to its real absolute
   * path so the Host can hand it to the platform file manager. Same containment
   * rules as the preview route: a `..` climb or an escaping symlink is refused
   * before any process is spawned.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   * @returns {{ absolutePath: string, isDirectory: boolean }}
   */
  function resolveEntryPath(assetId, fileId, subPath = '') {
    const live = get(assetId)
    if (!live) throw new AssetsError('asset-not-found', 'asset not found')
    const stored = state.assets.find((row) => row.id === live.id) || live
    materializeAssetSync(stored)
    const file = stored.files.find((row) => row.id === fileId)
    if (!file) throw new AssetsError('path-not-found', 'asset file not found')
    const abs = absoluteOf(file, vaultRoot)
    const view = fileView(abs, fs, file)
    if (!view) throw new AssetsError('path-not-found', 'path does not exist')
    let absolutePath = abs
    if (view.kind === 'directory') {
      const cleaned = String(subPath ?? '').replace(/^\/+/, '')
      if (cleaned !== '') absolutePath = resolveFileSubPath(abs, cleaned)
    } else if (String(subPath ?? '') !== '') {
      throw new AssetsError('path-not-dir', 'file refs have no sub directories')
    }
    let info
    try {
      info = fs.statSync(absolutePath)
    } catch {
      throw new AssetsError('path-not-found', 'path does not exist')
    }
    return { absolutePath, isDirectory: info.isDirectory() }
  }

  /**
   * Async sub-path escape check for text file reads/writes (no sync Host I/O).
   * @param {string} rootPath
   * @param {string} subPath
   */
  async function resolveFileSubPathAsync(rootPath, subPath) {
    const cleaned = normalizeTextSubPath(subPath)
    if (cleaned === '') return realpath(rootPath)
    let rootReal
    try {
      rootReal = await realpath(rootPath)
    } catch {
      throw new AssetsError('path-not-found', 'file root does not exist')
    }
    const resolved = resolve(rootReal, cleaned)
    if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the file root')
    }
    let real
    try {
      real = await realpath(resolved)
    } catch {
      throw new AssetsError('path-not-found', 'sub path does not exist')
    }
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new AssetsError('path-denied', 'sub path escapes the file root')
    }
    return real
  }

  /**
   * Verify a resolved real path stays strictly inside this asset's managed vault copy.
   * Never grants write permission to external desktop originals.
   * @param {string} assetId
   * @param {{ relative_path?: string }} file
   * @param {string} targetReal
   */
  async function isManagedWritablePath(assetId, file, targetReal) {
    if (!file || !str(file.relative_path) || !vaultRoot || !filesDir) return false
    const managedDir = managedDirOf(assetId)
    if (!managedDir || !isInsideDir(managedDir, vaultRoot)) return false
    try {
      const [vaultReal, managedReal] = await Promise.all([
        realpath(vaultRoot),
        realpath(managedDir),
      ])
      if (!isInsideDir(managedReal, vaultReal)) return false
      return isInsideDir(targetReal, managedReal)
    } catch (error) {
      console.warn('[omnimux-assets] managed writable check failed:', error?.message || error)
      return false
    }
  }

  /**
   * Resolve and validate a text-document target inside an asset.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   */
  async function resolveTextTarget(assetId, fileId, subPath = '') {
    const live = get(assetId)
    if (!live) throw new AssetsError('asset-not-found', 'asset not found')
    const stored = state.assets.find((row) => row.id === live.id) || live
    await materializeAssetAsync(stored)
    const file = stored.files.find((row) => row.id === fileId)
    if (!file) throw new AssetsError('path-not-found', 'asset file not found')
    const abs = absoluteOf(file, vaultRoot)
    if (!abs) throw new AssetsError('path-not-found', 'path does not exist')

    let rootInfo
    try {
      rootInfo = await stat(abs)
    } catch (error) {
      console.warn('[omnimux-assets] resolveTextTarget stat failed:', error?.message || error)
      throw new AssetsError('path-not-found', 'path does not exist')
    }

    const cleanedSub = normalizeTextSubPath(subPath)
    let absolutePath
    if (rootInfo.isDirectory()) {
      if (cleanedSub === '') throw new AssetsError('path-not-dir', 'folders cannot be opened as text')
      absolutePath = await resolveFileSubPathAsync(abs, cleanedSub)
    } else if (rootInfo.isFile()) {
      if (cleanedSub !== '') throw new AssetsError('path-not-dir', 'file refs have no sub directories')
      try {
        absolutePath = await realpath(abs)
      } catch (error) {
        console.warn('[omnimux-assets] resolveTextTarget realpath failed:', error?.message || error)
        throw new AssetsError('path-not-found', 'path does not exist')
      }
    } else {
      throw new AssetsError('path-not-found', 'path does not exist')
    }

    let info
    try {
      info = await stat(absolutePath)
    } catch (error) {
      console.warn('[omnimux-assets] resolveTextTarget target stat failed:', error?.message || error)
      throw new AssetsError('path-not-found', 'path does not exist')
    }
    if (!info.isFile()) throw new AssetsError('path-not-dir', 'target is not a file')

    const editable = await isManagedWritablePath(stored.id, file, absolutePath)
    if (str(file.relative_path) !== '' && !editable) {
      throw new AssetsError('path-denied', 'managed asset file escapes vault boundary')
    }

    const name = cleanedSub !== ''
      ? basename(cleanedSub)
      : (str(file.original_name) || basename(absolutePath.replace(/\/+$/, '')) || absolutePath)
    const ext = textExtOf(name)
    const realExt = textExtOf(basename(absolutePath))
    if (!isEditableTextExt(ext) || !isEditableTextExt(realExt)) {
      throw new AssetsError('path-unsupported', 'only supported plain text and markdown files can be opened')
    }

    const relativePath = cleanedSub !== ''
      ? cleanedSub
      : (str(file.original_name) || basename(absolutePath))

    return {
      stored,
      file,
      subPath: cleanedSub,
      absolutePath,
      info,
      name,
      ext,
      isMarkdown: isMarkdownExt(ext),
      editable,
      relativePath,
    }
  }

  /**
   * Read a managed text document asynchronously with size & UTF-8 guards.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   */
  async function readTextFile(assetId, fileId, subPath = '') {
    const target = await resolveTextTarget(assetId, fileId, subPath)
    if (Number(target.info.size) > TEXT_FILE_MAX_BYTES) {
      throw new AssetsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    const bytes = await readFile(target.absolutePath)
    if (bytes.length > TEXT_FILE_MAX_BYTES) {
      throw new AssetsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    if (bytes.includes(0)) {
      throw new AssetsError('file-not-text', 'binary file cannot be edited as text')
    }
    let content
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new AssetsError('file-not-text', 'file is not valid UTF-8 text')
    }
    const etag = createHash('sha256').update(bytes).digest('hex')
    return {
      content,
      etag,
      size: bytes.length,
      mtime: new Date(Number(target.info.mtimeMs) || 0).toISOString(),
      editable: target.editable,
      name: target.name,
      relativePath: target.relativePath,
      ext: target.ext,
      isMarkdown: target.isMarkdown,
      assetId: target.stored.id,
      fileId: target.file.id,
      subPath: target.subPath,
    }
  }

  /**
   * Atomically save updated UTF-8 text into the managed vault copy only.
   * Refuses external unmaterialized files and checks ETag optimistic concurrency.
   * @param {string} assetId
   * @param {string} fileId
   * @param {string} [subPath]
   * @param {{ content?: unknown, expectedEtag?: unknown, force?: unknown }} [input]
   */
  async function writeTextFile(assetId, fileId, subPath = '', input = {}) {
    const target = await resolveTextTarget(assetId, fileId, subPath)
    if (!target.editable) {
      throw new AssetsError('path-denied', 'file is outside the managed assets vault and cannot be modified')
    }
    if (typeof input.content !== 'string') {
      throw new AssetsError('file-not-text', 'content must be a UTF-8 string')
    }
    if (input.content.includes('\0')) {
      throw new AssetsError('file-not-text', 'text content cannot contain NUL bytes')
    }
    const bytes = Buffer.from(input.content, 'utf8')
    if (bytes.length > TEXT_FILE_MAX_BYTES) {
      throw new AssetsError('file-too-large', `text content exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }

    const expectedEtag = typeof input.expectedEtag === 'string' ? input.expectedEtag.trim() : ''
    return withTextWriteLock(target.absolutePath, async () => {
      if (expectedEtag !== '' && input.force !== true) {
        const diskBytes = await readFile(target.absolutePath)
        const currentEtag = createHash('sha256').update(diskBytes).digest('hex')
        if (currentEtag !== expectedEtag) {
          throw Object.assign(
            new AssetsError('file-conflict', 'file has been modified on disk since it was opened'),
            { currentEtag },
          )
        }
      }

      await atomicWriteFile(target.absolutePath, bytes, { mode: 0o600, fsync: false })

      const updatedInfo = await stat(target.absolutePath)
      const etag = createHash('sha256').update(bytes).digest('hex')
      target.stored.updated_at = new Date().toISOString()
      state.revision += 1
      persist()

      return {
        etag,
        size: bytes.length,
        mtime: new Date(Number(updatedInfo.mtimeMs) || Date.now()).toISOString(),
        lrev: state.revision,
        asset: viewOf(target.stored, fs, vaultRoot, citeLabelOf),
      }
    })
  }

  function getRaw(idOrHandle) {
    const key = str(idOrHandle)
    const found = state.assets.find((asset) => asset.id === key || asset.handle === key)
    return found ? structuredClone(found) : null
  }

  function restoreRecord(record) {
    if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id.trim()) {
      throw new AssetsError('invalid-record', 'invalid asset record for restore')
    }
    const existingById = state.assets.find((asset) => asset.id === record.id)
    if (existingById) return viewOf(existingById, fs, vaultRoot, citeLabelOf)
    const cloned = structuredClone(record)
    const baseHandle = str(cloned.handle || cloned.name).trim() || cloned.id
    let candidateHandle = baseHandle
    let suffix = 2
    while (state.assets.some((asset) => asset.type === cloned.type && asset.handle === candidateHandle)) {
      candidateHandle = `${baseHandle} (${suffix})`
      suffix += 1
    }
    cloned.handle = candidateHandle
    cloned.updated_at = new Date().toISOString()
    if (!Array.isArray(cloned.files)) cloned.files = []
    state.assets.push(cloned)
    state.revision += 1
    persist()
    return viewOf(cloned, fs, vaultRoot, citeLabelOf)
  }

  function bumpRevision() {
    state.revision += 1
    persist()
    return state.revision
  }

  /**
   * Create a managed empty folder asset directly inside the vault so callers
   * (such as Quick Prompts) can persist standalone `.md` text files inside it.
   * Always keeps the target strictly inside `data/files/<assetId>/`.
   * @param {{ name: unknown, type?: unknown, description?: unknown, tags?: unknown, source?: string, folderName?: string }} input
   */
  async function createManagedFolderAsset(input) {
    const baseName = normalizeName(input?.name)
    let uniqueName = baseName
    let suffix = 2
    while (state.assets.some((asset) => asset.handle === handleOf(uniqueName)) || pendingHandles.has(handleOf(uniqueName))) {
      const tail = ` (${suffix})`
      const stem = clampUtf16Safe(baseName, Math.max(1, NAME_MAX - tail.length)).trim()
      uniqueName = `${stem}${tail}`
      suffix += 1
    }
    const handle = handleOf(uniqueName)
    const type = normalizeStoreType(input?.type ?? 'knowledge')
    const description = normalizeDescription(input?.description)
    const tags = normalizeTags(input?.tags)
    const rawFolder = str(input?.folderName || uniqueName).replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\.{2,}/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim()
    const folderName = clampUtf16Safe(rawFolder || 'prompts', NAME_MAX).trim() || 'prompts'
    pendingHandles.add(handle)
    try {
      const assetId = newRecordId('ast')
      const fileId = newRecordId('fil')
      const managedDir = managedDirOf(assetId)
      if (!filesDir || !vaultRoot || !managedDir || !isInsideDir(managedDir, vaultRoot)) {
        throw new AssetsError('path-denied', 'managed vault directory is unavailable')
      }
      const folderAbs = resolve(managedDir, folderName)
      if (!isInsideDir(folderAbs, managedDir)) {
        throw new AssetsError('path-denied', 'folder name escapes managed asset root')
      }
      await mkdir(folderAbs, { recursive: true, mode: 0o700 })
      const relativePath = relative(resolve(vaultRoot), folderAbs).replace(/\\/g, '/')
      const now = new Date().toISOString()
      const asset = {
        id: assetId,
        name: uniqueName,
        handle,
        type,
        description,
        tags,
        files: [{ id: fileId, relative_path: relativePath, original_name: folderName }],
        cover_file_id: fileId,
        source: str(input?.source) || 'manual',
        created_at: now,
        updated_at: now,
      }
      state.assets.push(asset)
      state.revision += 1
      try {
        persist()
      } catch (error) {
        const index = state.assets.indexOf(asset)
        if (index >= 0) state.assets.splice(index, 1)
        state.revision -= 1
        recycleManagedDir(assetId)
        throw error
      }
      return viewOf(asset, fs, vaultRoot, citeLabelOf)
    } finally {
      pendingHandles.delete(handle)
    }
  }

  return {
    list, get, getRaw, getView, findBySource, add, appendFiles, update, remove, restoreRecord, migrateMappings, revision, bumpRevision, createManagedFolderAsset,
    listCategories, listCustomCategories, isKnownType, addCustomCategory, renameCustomCategory, removeCustomCategory,
    listFileEntries, resolvePreview, resolveEntryPath, resolveTextTarget, readTextFile, writeTextFile,
    paths: { dir: vaultRoot, filesDir, textVersionsDir, trustedRoot },
  }
}
