/**
 * Persistence and pure state helpers for collapsible platform groups in the
 * monitored accounts column.
 *
 * `localStorage` is always resolved inside `try/catch` (never as a default
 * parameter) because opaque-origin JSDOM environments throw `SecurityError`
 * on property access alone.
 */

export const RIVAL_COLLAPSED_STORAGE_KEY = 'omnimux-inspiration:rival-collapsed-platforms'

/**
 * Normalize a parsed platform-key list: keep non-empty trimmed strings and
 * deduplicate while preserving order.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeCollapsedPlatforms(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const key = item.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

/**
 * Read the persisted collapsed platform keys.
 * @param {Pick<Storage, 'getItem'> | null | undefined} [storage]
 * @returns {Set<string>}
 */
export function readCollapsedPlatforms(storage) {
  try {
    const target = storage ?? globalThis.localStorage
    if (!target || typeof target.getItem !== 'function') return new Set()
    const raw = target.getItem(RIVAL_COLLAPSED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    return new Set(normalizeCollapsedPlatforms(parsed))
  } catch (error) {
    console.debug('[omnimux-inspiration] read collapsed platforms failed', error)
    return new Set()
  }
}

/**
 * Persist the collapsed platform keys; removes the key when the set is empty.
 * @param {Iterable<string>} collapsed
 * @param {Pick<Storage, 'setItem' | 'removeItem'> | null | undefined} [storage]
 */
export function writeCollapsedPlatforms(collapsed, storage) {
  try {
    const target = storage ?? globalThis.localStorage
    if (!target) return
    const list = normalizeCollapsedPlatforms(Array.from(collapsed ?? []))
    if (list.length === 0) {
      if (typeof target.removeItem === 'function') {
        target.removeItem(RIVAL_COLLAPSED_STORAGE_KEY)
      }
      return
    }
    if (typeof target.setItem === 'function') {
      target.setItem(RIVAL_COLLAPSED_STORAGE_KEY, JSON.stringify(list))
    }
  } catch (error) {
    console.debug('[omnimux-inspiration] write collapsed platforms failed', error)
  }
}

/**
 * Toggle one platform group's collapsed state.
 * @param {Iterable<string>} collapsed
 * @param {string} platform
 * @returns {Set<string>}
 */
export function togglePlatformCollapsed(collapsed, platform) {
  const next = new Set(collapsed)
  const key = String(platform ?? '').trim()
  if (!key) return next
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/**
 * Whether every currently visible platform group is collapsed.
 * @param {Set<string>} collapsed
 * @param {string[]} visiblePlatforms
 * @returns {boolean}
 */
export function areAllPlatformsCollapsed(collapsed, visiblePlatforms) {
  const keys = Array.isArray(visiblePlatforms) ? visiblePlatforms.filter(Boolean) : []
  if (keys.length === 0) return false
  return keys.every((key) => collapsed.has(key))
}

/**
 * Collapse all visible platforms, or expand all visible platforms when all of
 * them are already collapsed. Preserves collapsed state for platforms that are
 * currently filtered out.
 * @param {Iterable<string>} collapsed
 * @param {string[]} visiblePlatforms
 * @returns {Set<string>}
 */
export function toggleAllPlatformsCollapsed(collapsed, visiblePlatforms) {
  const next = new Set(collapsed)
  const keys = Array.isArray(visiblePlatforms) ? visiblePlatforms.filter(Boolean) : []
  if (keys.length === 0) return next
  if (areAllPlatformsCollapsed(next, keys)) {
    for (const key of keys) next.delete(key)
  } else {
    for (const key of keys) next.add(key)
  }
  return next
}
