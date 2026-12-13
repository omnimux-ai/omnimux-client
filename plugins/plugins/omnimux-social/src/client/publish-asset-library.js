import { withVideoThumbnailTimeHint } from './publish-capabilities.js'

export const ASSET_LIBRARY_ROUTE = '/omnimux/assets/library'
export const ASSET_LIBRARY_CATEGORIES = Object.freeze([
  'character',
  'scene',
  'style',
  'prop',
  'knowledge',
  'custom',
])

const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|m4v)$/i
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp)$/i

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
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`)
  }
  return Array.isArray(data?.assets) ? data.assets : []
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

    const source = ASSET_LIBRARY_CATEGORIES.includes(asset.type) ? asset.type : 'custom'
    const badgeLabel = categoryLabels[source] || categoryLabels.custom || source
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
 * Stage selected library items into `omnimux-social` media-store, falling back to same-origin preview upload
 * when `real_path` is unavailable or blocked.
 */
export async function stagePickedLibraryItems(selectedItems = [], {
  stageLocalPath,
  uploadWebFile,
  fetchImpl = fetch,
} = {}) {
  const staged = []
  for (const item of Array.isArray(selectedItems) ? selectedItems : []) {
    const raw = item?.raw || {}
    const fileName = raw.fileName || item?.title || 'media'
    let mediaItem = null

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
