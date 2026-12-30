import { withVideoThumbnailTimeHint } from './publish-capabilities.js'

export const ASSET_LIBRARY_ROUTE = '/omnimux/assets/library'
export const CLOUD_ASSET_SEARCH_ROUTE = '/omnimux/assets/cloud/search'
export const CLOUD_ASSET_MEDIA_ROUTE = '/omnimux/assets/cloud/media'
export const CLOUD_ASSET_PAGE_SIZE = 48
export const ASSET_LIBRARY_CATEGORIES = Object.freeze([
  'character',
  'scene',
  'prop',
  'material',
  'style',
  'audio',
  'costume',
  'pose',
  'accessory',
  'furniture',
  'animal',
  'lighting',
  'knowledge',
])
export const CLOUD_ASSET_CATEGORIES = Object.freeze([
  'character',
  'scene',
  'prop',
  'material',
  'style',
  'audio',
  'costume',
  'pose',
  'accessory',
  'furniture',
  'animal',
  'lighting',
])

const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|m4v)$/i
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp)$/i
const MEDIA_EXT_PATH_RE = /\.(mp4|mov|webm|m4v|jpe?g|png|webp)$/i

function cleanCloudText(raw) {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('云端分类：') && !line.startsWith('云端来源：'))
    .map((line) => line.replace(/\s*·\s*/g, ' / '))
  return lines.join(' ').trim()
}

function buildCloudMediaFallbackUrl(id, which, revision) {
  const params = new URLSearchParams({ id, which })
  if (revision) params.set('revision', revision)
  return `${CLOUD_ASSET_MEDIA_ROUTE}?${params}`
}

function resolveCloudFileExtension(mediaUrl, mediaKind) {
  const defaultExt = mediaKind === 'video' ? 'mp4' : 'jpg'
  if (!mediaUrl) return defaultExt
  try {
    const pathname = new URL(mediaUrl, 'https://assets.omnimux.ai').pathname
    const match = MEDIA_EXT_PATH_RE.exec(pathname)
    return match ? match[1].toLowerCase() : defaultExt
  } catch {
    const clean = String(mediaUrl).split(/[?#]/)[0] || ''
    const match = MEDIA_EXT_PATH_RE.exec(clean)
    return match ? match[1].toLowerCase() : defaultExt
  }
}

function buildCloudFileName(title, id, mediaUrl, mediaKind) {
  const ext = resolveCloudFileExtension(mediaUrl, mediaKind)
  const sanitized = String(title || id || 'cloud-asset')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/^\.+/, '')
    .trim()
  const base = sanitized || String(id || 'cloud-asset')
  return MEDIA_EXT_PATH_RE.test(base) ? base : `${base}.${ext}`
}

function buildLibraryPreviewUrl(assetId, fileId) {
  return `${ASSET_LIBRARY_ROUTE}/preview?id=${encodeURIComponent(assetId)}&file=${encodeURIComponent(fileId)}`
}

function resolveFileName(file) {
  const raw = String(file?.original_name || file?.name || file?.relative_path || file?.real_path || '').trim()
  if (!raw) return ''
  return raw.split(/[\\/]/).pop()?.trim() || ''
}

function isCompatibleFileForMediaKind(file, mediaKind) {
  if (!file || typeof file !== 'object') return false
  if (file.visible === false || file.kind === 'directory') return false
  const name = resolveFileName(file)
  if (!name) return false
  if (mediaKind === 'video') return VIDEO_EXT_RE.test(name)
  if (mediaKind === 'image') return IMAGE_EXT_RE.test(name)
  return false
}

function isAbsoluteFilePath(rawPath) {
  if (typeof rawPath !== 'string') return false
  const trimmed = rawPath.trim()
  if (!trimmed) return false
  return /^\/[^/]/.test(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)
}

/**
 * Fetch creative asset rows from the OmniMux Asset Library HTTP endpoint.
 */
export async function fetchAssetLibrary(fetchImpl = fetch) {
  const res = await fetchImpl(ASSET_LIBRARY_ROUTE, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch (err) {
      throw new Error(`Invalid asset library JSON (${res.status}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!res.ok || data?.ok === false) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status })
  }
  return Array.isArray(data?.assets) ? data.assets : []
}

/**
 * Fetch local asset rows together with dynamic synced & custom categories.
 */
export async function fetchAssetLibraryWithCategories(fetchImpl = fetch) {
  const res = await fetchImpl(ASSET_LIBRARY_ROUTE, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch (err) {
      throw new Error(`Invalid asset library JSON (${res.status}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!res.ok || data?.ok === false) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status })
  }
  return {
    assets: Array.isArray(data?.assets) ? data.assets : [],
    categories: Array.isArray(data?.categories) ? data.categories : [],
  }
}

/**
 * Search official Cloud Assets filtered strictly by compatible media type and optional category/subCategory/query.
 */
export async function fetchCloudAssetLibrary({
  mediaKind = 'image',
  category = '',
  subCategory = '',
  q = '',
  limit = CLOUD_ASSET_PAGE_SIZE,
  offset = 0,
  version = '',
  signal,
} = {}, fetchImpl = fetch) {
  const sp = new URLSearchParams()
  sp.set('media_type', mediaKind === 'video' ? 'video' : 'image')
  sp.set('include_facets', '1')
  sp.set('usage', 'share')
  if (version) sp.set('version', version)
  sp.set('limit', String(Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(200, Math.floor(Number(limit))) : CLOUD_ASSET_PAGE_SIZE))
  sp.set('offset', String(Number.isFinite(Number(offset)) && Number(offset) >= 0 ? Math.floor(Number(offset)) : 0))
  const cleanCat = String(category || '').trim()
  if (cleanCat && cleanCat !== 'all') sp.set('category', cleanCat)
  const cleanSub = String(subCategory || '').trim()
  if (cleanSub && cleanSub !== 'all') sp.set('sub_category', cleanSub)
  const cleanQ = String(q || '').trim()
  if (cleanQ) sp.set('q', cleanQ)

  const res = await fetchImpl(`${CLOUD_ASSET_SEARCH_ROUTE}?${sp.toString()}`, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  })
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch (err) {
      throw new Error(`Invalid cloud asset search JSON (${res.status}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!res.ok || data?.ok === false) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${res.status}`), { status: res.status })
  }
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    ...(data?.version ? { version: data.version } : {}),
    total: Number.isFinite(Number(data?.total)) ? Number(data.total) : 0,
    offset: Number.isFinite(Number(data?.offset)) ? Number(data.offset) : 0,
    limit: Number.isFinite(Number(data?.limit)) ? Number(data.limit) : CLOUD_ASSET_PAGE_SIZE,
    facets: {
      categories: Array.isArray(data?.facets?.categories) ? data.facets.categories : [],
      subCategories: Array.isArray(data?.facets?.subCategories) ? data.facets.subCategories : [],
    },
  }
}

/**
 * Project asset library entries into `MediaPickerDialogBase` card items filtered strictly by supported extensions.
 */
export function projectLibraryMediaItems(assets = [], {
  mediaKind = 'image',
  categoryLabels = {},
  alreadyKeys = [],
} = {}) {
  const alreadySet = alreadyKeys instanceof Set ? alreadyKeys : new Set(Array.isArray(alreadyKeys) ? alreadyKeys : [])
  const out = []

  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || typeof asset !== 'object' || !asset.id) continue
    const files = Array.isArray(asset.files) ? asset.files : []
    const compatibleFiles = files.filter((file) => file?.id && isCompatibleFileForMediaKind(file, mediaKind))
    if (compatibleFiles.length === 0) continue

    const RESERVED_SOURCE_IDS = new Set(['constructor', 'prototype', '__proto__', 'tostring', 'valueof', 'hasownproperty'])
    const rawType = typeof asset.type === 'string' ? asset.type.trim() : ''
    const source = rawType && !RESERVED_SOURCE_IDS.has(rawType) && (ASSET_LIBRARY_CATEGORIES.includes(rawType) || /^cat_[a-z0-9]{4,32}$/.test(rawType) || /^[a-z][a-z0-9_-]{0,63}$/.test(rawType))
      ? rawType
      : 'custom'
    const badgeLabel = (Object.hasOwn(categoryLabels, source) && categoryLabels[source]) || categoryLabels.custom || source
    const tags = Array.isArray(asset.tags) ? asset.tags.map((tag) => String(tag || '').trim()).filter(Boolean) : []
    const multiFiles = compatibleFiles.length > 1

    for (const file of compatibleFiles) {
      const fileName = resolveFileName(file) || `${asset.id}`
      const previewUrl = buildLibraryPreviewUrl(asset.id, file.id)
      const dedupeKey = file.real_path ? String(file.real_path) : `library:${asset.id}:${file.id}`
      const id = `library:${asset.id}:${file.id}`
      const title = multiFiles ? fileName : (String(asset.name || '').trim() || fileName)
      const subtitle = multiFiles
        ? (String(asset.name || '').trim() || undefined)
        : (String(asset.description || '').trim() || undefined)

      out.push({
        id,
        dedupeKey,
        title,
        ...(subtitle ? { subtitle } : {}),
        badgeLabel,
        source,
        mediaKind,
        url: mediaKind === 'video' ? withVideoThumbnailTimeHint(previewUrl) : previewUrl,
        searchText: [asset.name, asset.description, ...tags, fileName, badgeLabel].filter(Boolean).join(' '),
        alreadyAdded: alreadySet.has(id) || alreadySet.has(dedupeKey) || alreadySet.has(fileName),
        sizeBytes: typeof file.size === 'number' && Number.isFinite(file.size) ? file.size : undefined,
        raw: {
          libraryScope: 'local',
          assetId: asset.id,
          fileId: file.id,
          realPath: typeof file.real_path === 'string' ? file.real_path.trim() : '',
          previewUrl,
          fileName,
          kind: mediaKind,
          size: typeof file.size === 'number' ? file.size : 0,
        },
      })
    }
  }

  return out
}

/**
 * Project official Cloud Asset catalog rows into `MediaPickerDialogBase` card items.
 */
export function projectCloudMediaItems(rows = [], {
  mediaKind = 'image',
  categoryLabels = {},
  alreadyKeys = [],
} = {}) {
  const alreadySet = alreadyKeys instanceof Set ? alreadyKeys : new Set(Array.isArray(alreadyKeys) ? alreadyKeys : [])
  const out = []

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.id) continue
    const cloudAssetId = String(row.id).trim()
    if (!cloudAssetId || (row.revision && !row.usages?.includes('share'))) continue

    const id = `cloud:${cloudAssetId}`
    const variant = row.default_variant || ''
    const source = String(row.category || '').trim() || 'material'
    const badgeLabel = categoryLabels[source] || categoryLabels.material || source
    const title = cleanCloudText(row.name) || cloudAssetId
    const subtitle = cleanCloudText(row.description)
    const mediaUrl = row.revision
      ? buildCloudMediaFallbackUrl(cloudAssetId, 'media', row.revision)
      : String(row.media_url || row.meta?.source_media_url || '').trim() || buildCloudMediaFallbackUrl(cloudAssetId, 'media')
    const thumbUrl = row.revision
      ? (row.thumb_url ? buildCloudMediaFallbackUrl(cloudAssetId, 'cover', row.revision) : '')
      : String(row.thumb_url || row.cover_url || row.meta?.source_cover_url || '').trim() || buildCloudMediaFallbackUrl(cloudAssetId, 'cover')
    const tags = Array.isArray(row.tags) ? row.tags.map((tag) => String(tag || '').trim()).filter(Boolean) : []
    const fileName = buildCloudFileName(title, cloudAssetId, row.media_url || row.meta?.source_media_url || '', mediaKind)

    out.push({
      id,
      dedupeKey: row.revision ? `${id}:${row.revision}:${variant}` : id,
      title,
      ...(subtitle ? { subtitle } : {}),
      badgeLabel,
      source,
      mediaKind,
      url: mediaKind === 'video' ? withVideoThumbnailTimeHint(mediaUrl) : (row.revision ? thumbUrl : mediaUrl),
      thumbUrl,
      searchText: [title, subtitle, ...tags, badgeLabel].filter(Boolean).join(' '),
      alreadyAdded: alreadySet.has(id) || alreadySet.has(cloudAssetId),
      raw: {
        libraryScope: 'cloud',
        cloudAssetId,
        ...(row.revision ? { revision: row.revision, variant } : {}),
        fileName,
        kind: mediaKind,
      },
    })
  }

  return out
}

/**
 * Collect up to 8 tag filter pills from assets that hold at least one compatible file.
 */
export function collectLibraryTagPills(assets = [], { mediaKind = 'image', allLabel = '全部' } = {}) {
  const tags = []
  const seen = new Set()
  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || typeof asset !== 'object') continue
    const files = Array.isArray(asset.files) ? asset.files : []
    if (!files.some((file) => file?.id && isCompatibleFileForMediaKind(file, mediaKind))) continue
    for (const rawTag of Array.isArray(asset.tags) ? asset.tags : []) {
      const tag = String(rawTag || '').trim()
      if (!tag) continue
      const key = tag.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      tags.push(tag)
      if (tags.length >= 8) break
    }
    if (tags.length >= 8) break
  }
  if (tags.length === 0) return []
  return [{ id: 'all', label: allLabel }, ...tags.map((tag) => ({ id: tag, label: tag }))]
}

/**
 * Stage selected local/cloud library items into `omnimux-social` media-store without mutating the local library.
 */
export async function stagePickedLibraryItems(selectedItems = [], {
  stageLocalPath,
  stageCloudAsset,
  uploadWebFile,
  fetchImpl = fetch,
} = {}) {
  const staged = []
  for (const item of Array.isArray(selectedItems) ? selectedItems : []) {
    const raw = item?.raw || {}
    const fileName = raw.fileName || item?.title || 'media'
    let mediaItem = null

    if (raw.libraryScope === 'cloud' && raw.cloudAssetId) {
      if (typeof stageCloudAsset !== 'function') {
        throw new Error('Cloud asset staging handler is unavailable')
      }
      mediaItem = raw.revision
        ? await stageCloudAsset(raw.cloudAssetId, raw.kind, fileName, { revision: raw.revision, variant: raw.variant })
        : await stageCloudAsset(raw.cloudAssetId, raw.kind, fileName)
      if (mediaItem) {
        staged.push({
          ...mediaItem,
          fileName: raw.fileName || mediaItem.fileName,
          cloudAssetId: raw.cloudAssetId,
        })
      }
      continue
    }

    if (isAbsoluteFilePath(raw.realPath) && typeof stageLocalPath === 'function') {
      try {
        mediaItem = await stageLocalPath(raw.realPath, raw.kind, fileName)
      } catch {
        mediaItem = null
      }
    }

    if (!mediaItem && raw.previewUrl && typeof uploadWebFile === 'function') {
      const res = await fetchImpl(raw.previewUrl, { credentials: 'same-origin' })
      if (!res.ok) {
        throw new Error(`Failed to read asset library file (${res.status})`)
      }
      const blob = await res.blob()
      const fallbackMime = raw.kind === 'video' ? 'video/mp4' : 'image/png'
      const file = typeof File === 'function'
        ? new File([blob], fileName, { type: blob.type || fallbackMime })
        : Object.assign(blob, { name: fileName })
      mediaItem = await uploadWebFile(file, fileName)
    }

    if (mediaItem) {
      staged.push({
        ...mediaItem,
        fileName: raw.fileName || mediaItem.fileName,
      })
    }
  }
  return staged
}
