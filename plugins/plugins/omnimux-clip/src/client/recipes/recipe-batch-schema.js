export const RECIPE_BATCH_ACTION = 'omnimux_recipe_batch_plan'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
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
    products.push({
      productId,
      name,
      mediaCount: Number.isInteger(entry.mediaCount) && entry.mediaCount >= 0 ? entry.mediaCount : undefined,
      warning: typeof entry.warning === 'string' && entry.warning.trim() ? entry.warning.trim() : '',
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    })
  }
  return {
    recipeAssetId,
    recipeName,
    aspect: typeof raw.aspect === 'string' && raw.aspect.trim() ? raw.aspect.trim() : '',
    durationSec: typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec) && raw.durationSec > 0 ? raw.durationSec : undefined,
    segmentCount: Number.isInteger(raw.segmentCount) && raw.segmentCount > 0 ? raw.segmentCount : undefined,
    projectNamePrefix: typeof raw.projectNamePrefix === 'string' ? raw.projectNamePrefix.trim().slice(0, 40) : '',
    estimatedCredits: typeof raw.estimatedCredits === 'number' && Number.isFinite(raw.estimatedCredits) && raw.estimatedCredits >= 0 ? raw.estimatedCredits : undefined,
    products,
  }
}
