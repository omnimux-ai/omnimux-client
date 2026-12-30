export const RECIPE_BATCH_ACTION = 'omnimux_recipe_batch_plan'

const SAFE_MEDIA_ID_RE = /^[A-Za-z0-9._-]{1,80}$/
const SAFE_RELATIVE_PREVIEW_RE = /^\/(?:omnimux|omnimux-workflow)\/[^\s\\]+$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate a browser-safe thumbnail URL (`https://` or same-origin managed preview path).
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

/**
 * Browser-safe validator mirroring the Host `omnimux_recipe_batch_plan` schema.
 * Never fabricates `estimatedCredits` when omitted.
 * @param {unknown} raw
 */
export function parseRecipeBatchDetails(raw) {
  if (!isPlainObject(raw)) return null
  const recipeAssetId = typeof raw.recipeAssetId === 'string' ? raw.recipeAssetId.trim() : ''
  const recipeName = typeof raw.recipeName === 'string' ? raw.recipeName.trim() : ''
  if (!recipeAssetId || !recipeName) return null
  if (!Array.isArray(raw.products) || raw.products.length === 0 || raw.products.length > 20) return null
  const seen = new Set()
  const products = []
  for (const entry of raw.products) {
    if (!isPlainObject(entry)) return null
    const productId = typeof entry.productId === 'string' ? entry.productId.trim() : ''
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!productId || !name || seen.has(productId)) return null
    seen.add(productId)
    const coverMediaId = safeMediaId(entry.coverMediaId)
    const explicitThumb = safeThumbnailUrl(entry.thumbnailUrl)
    const thumbnailUrl = explicitThumb
      || (coverMediaId ? `/omnimux/products/${encodeURIComponent(productId)}?preview=${encodeURIComponent(coverMediaId)}` : '')
    products.push({
      productId,
      name,
      mediaCount: Number.isInteger(entry.mediaCount) && entry.mediaCount >= 0 ? entry.mediaCount : undefined,
      warning: typeof entry.warning === 'string' && entry.warning.trim() ? entry.warning.trim() : '',
      coverMediaId,
      thumbnailUrl,
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    })
  }
  return {
    recipeAssetId,
    recipeName,
    recipeThumbnailUrl: safeThumbnailUrl(raw.recipeThumbnailUrl),
    aspect: typeof raw.aspect === 'string' && raw.aspect.trim() ? raw.aspect.trim() : '',
    durationSec: typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) && raw.durationSec > 0 ? raw.durationSec : undefined,
    segmentCount: Number.isInteger(raw.segmentCount) && raw.segmentCount > 0 ? raw.segmentCount : undefined,
    projectNamePrefix: typeof raw.projectNamePrefix === 'string' ? raw.projectNamePrefix.trim().slice(0, 40) : '',
    estimatedCredits: typeof raw.estimatedCredits === 'number' && Number.isFinite(raw.estimatedCredits) && raw.estimatedCredits >= 0 ? raw.estimatedCredits : undefined,
    products,
  }
}
