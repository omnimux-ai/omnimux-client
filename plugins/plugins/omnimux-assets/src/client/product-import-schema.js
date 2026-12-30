export const PRODUCT_IMPORT_ACTION = 'omnimux_product_import_plan'

const SAFE_MEDIA_ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const SAFE_RELATIVE_PREVIEW_RE = /^\/(?:omnimux|omnimux-workflow)\/[^\s\\]+$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate a browser-safe thumbnail URL (`https://` or same-origin managed preview path).
 * Raw filesystem paths, `javascript:`, `data:`, `http://`, `//`, and `..` traversal are rejected.
 * @param {unknown} value
 * @returns {string}
 */
export function safeThumbnailUrl(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return ''
  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.length > 2048 || /\s/.test(trimmed)) return ''
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'https:' ? trimmed : ''
    } catch {
      return ''
    }
  }
  if (trimmed.length > 1024) return ''
  if (!SAFE_RELATIVE_PREVIEW_RE.test(trimmed)) return ''
  if (trimmed.includes('//')) return ''
  const pathOnly = trimmed.split('?', 1)[0].split('#', 1)[0]
  if (/(?:^|\/)\.\.(?:\/|$)/.test(pathOnly)) return ''
  return trimmed
}

function safeMediaId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return SAFE_MEDIA_ID_RE.test(trimmed) ? trimmed : ''
}

function resolveInitialThumbnailUrl(entry, existingProductId, coverMediaId) {
  const explicit = safeThumbnailUrl(entry.thumbnailUrl)
  if (explicit) return explicit
  if (existingProductId && coverMediaId) {
    return `/omnimux/products/${encodeURIComponent(existingProductId)}?preview=${encodeURIComponent(coverMediaId)}`
  }
  if (coverMediaId) {
    return `/omnimux/products/draft-media/${encodeURIComponent(coverMediaId)}`
  }
  if (Array.isArray(entry.media)) {
    for (const ref of entry.media) {
      if (typeof ref === 'string') {
        const candidate = safeThumbnailUrl(ref)
        if (candidate) return candidate
      } else if (isPlainObject(ref)) {
        const candidate = safeThumbnailUrl(ref.thumbnailUrl)
        if (candidate) return candidate
      }
    }
  }
  return ''
}

/**
 * Browser-safe validator mirroring the Host `omnimux_product_import_plan` schema.
 * Rejects malformed details so the body can fall back cleanly to `props.fallback`.
 * @param {unknown} raw
 */
export function parseProductImportDetails(raw) {
  if (!isPlainObject(raw) || !Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > 30) {
    return null
  }
  const onConflict = raw.onConflict === undefined ? 'skip' : raw.onConflict
  if (onConflict !== 'skip' && onConflict !== 'update') return null
  const seen = new Set()
  const items = []
  for (const entry of raw.items) {
    if (!isPlainObject(entry)) return null
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!id || id.length > 64 || seen.has(id)) return null
    if (!name || name.length > 40 || /[/\\\u0000-\u001f]/.test(name)) return null
    const kind = entry.kind === undefined ? 'physical' : entry.kind
    if (kind !== 'physical' && kind !== 'digital') return null
    const existingProductId = typeof entry.existingProductId === 'string' && entry.existingProductId.trim()
      ? entry.existingProductId.trim()
      : ''
    const coverMediaId = safeMediaId(entry.coverMediaId)
    seen.add(id)
    items.push({
      id,
      name,
      kind,
      selling_points: typeof entry.selling_points === 'string' ? entry.selling_points : '',
      description: typeof entry.description === 'string' ? entry.description : '',
      categories: Array.isArray(entry.categories) ? entry.categories.filter((c) => typeof c === 'string') : [],
      mediaCount: Array.isArray(entry.media) ? entry.media.length : 0,
      existingProductId,
      coverMediaId,
      thumbnailUrl: resolveInitialThumbnailUrl(entry, existingProductId, coverMediaId),
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    })
  }
  return { onConflict, items }
}
