export const PRODUCT_IMPORT_ACTION = 'omnimux_product_import_plan'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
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
    seen.add(id)
    items.push({
      id,
      name,
      kind,
      selling_points: typeof entry.selling_points === 'string' ? entry.selling_points : '',
      description: typeof entry.description === 'string' ? entry.description : '',
      categories: Array.isArray(entry.categories) ? entry.categories.filter((c) => typeof c === 'string') : [],
      mediaCount: Array.isArray(entry.media) ? entry.media.length : 0,
      existingProductId: typeof entry.existingProductId === 'string' && entry.existingProductId.trim() ? entry.existingProductId.trim() : '',
      defaultSelected: entry.defaultSelected === undefined ? true : Boolean(entry.defaultSelected),
    })
  }
  return { onConflict, items }
}
