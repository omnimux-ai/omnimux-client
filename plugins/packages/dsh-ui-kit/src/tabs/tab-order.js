export const TAB_ORDER_CHANGE_EVENT = 'omnimux:tab-order-change'

/**
 * Filter saved IDs against known item IDs, deduplicate, and append any newly
 * added item IDs in their default order.
 * @param {readonly string[] | null | undefined} savedIds
 * @param {readonly string[]} itemIds
 * @returns {string[]}
 */
export function normalizeTabOrder(savedIds, itemIds) {
  const defaults = Array.isArray(itemIds) ? itemIds.map((id) => String(id)) : []
  const allowed = new Set(defaults)
  const result = []
  const seen = new Set()

  if (Array.isArray(savedIds)) {
    for (const raw of savedIds) {
      if (typeof raw !== 'string') continue
      if (allowed.has(raw) && !seen.has(raw)) {
        seen.add(raw)
        result.push(raw)
      }
    }
  }

  for (const id of defaults) {
    if (!seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }

  return result
}

/**
 * Order tab item objects according to a saved/preferred ID sequence.
 * @template {{ id: string }} T
 * @param {readonly T[]} items
 * @param {readonly string[] | null | undefined} orderIds
 * @returns {T[]}
 */
export function applyTabOrder(items, orderIds) {
  const list = Array.isArray(items) ? items : []
  if (list.length <= 1 || !Array.isArray(orderIds) || orderIds.length === 0) {
    return list.slice()
  }
  const byId = new Map()
  const itemIds = []
  for (const item of list) {
    byId.set(item.id, item)
    itemIds.push(item.id)
  }
  const normalized = normalizeTabOrder(orderIds, itemIds)
  return normalized.map((id) => byId.get(id)).filter((item) => item !== undefined)
}

/**
 * Immutably move one ID from `fromIndex` to `toIndex`.
 * @param {readonly string[]} ids
 * @param {number} fromIndex
 * @param {number} toIndex
 * @returns {string[]}
 */
export function reorderTabIds(ids, fromIndex, toIndex) {
  const list = Array.isArray(ids) ? ids.slice() : []
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return list
  }
  const [moved] = list.splice(fromIndex, 1)
  list.splice(toIndex, 0, moved)
  return list
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    return typeof window !== 'undefined' ? window.localStorage ?? null : null
  } catch (err) {
    console.debug?.('[dsh-ui-kit/tab-order] localStorage unavailable', err)
    return null
  }
}

/**
 * Safely read persisted tab order from storage. Returns null when absent,
 * corrupt, empty, or storage access fails.
 * @param {string | undefined} storageKey
 * @param {Pick<Storage, 'getItem'> | null} [storage]
 * @returns {string[] | null}
 */
export function readTabOrder(storageKey, storage) {
  if (typeof storageKey !== 'string' || !storageKey) return null
  const store = resolveStorage(storage)
  if (!store || typeof store.getItem !== 'function') return null
  try {
    const raw = store.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) {
      console.debug?.('[dsh-ui-kit/tab-order] readTabOrder ignored empty or non-array value', storageKey)
      return null
    }
    const valid = parsed.filter((id) => typeof id === 'string' && id.length > 0)
    if (valid.length === 0) {
      console.debug?.('[dsh-ui-kit/tab-order] readTabOrder ignored invalid entries', storageKey)
      return null
    }
    return valid
  } catch (err) {
    console.debug?.('[dsh-ui-kit/tab-order] readTabOrder failed', storageKey, err)
    return null
  }
}

/**
 * Safely persist tab order and notify listeners in the same window.
 * @param {string | undefined} storageKey
 * @param {readonly string[]} orderIds
 * @param {Pick<Storage, 'setItem'> | null} [storage]
 * @returns {boolean}
 */
export function writeTabOrder(storageKey, orderIds, storage) {
  if (typeof storageKey !== 'string' || !storageKey || !Array.isArray(orderIds)) return false
  const store = resolveStorage(storage)
  if (!store || typeof store.setItem !== 'function') return false
  const clean = orderIds.filter((id) => typeof id === 'string' && id.length > 0)
  try {
    store.setItem(storageKey, JSON.stringify(clean))
  } catch (err) {
    console.debug?.('[dsh-ui-kit/tab-order] writeTabOrder failed', storageKey, err)
    return false
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent(TAB_ORDER_CHANGE_EVENT, {
          detail: { storageKey, orderIds: clean },
        }),
      )
    }
  } catch (err) {
    console.debug?.('[dsh-ui-kit/tab-order] dispatch change event skipped', storageKey, err)
  }
  return true
}

/**
 * Resolve the initial active tab ID from a persisted order. When at least one
 * saved ID matches `defaultIds`, returns the first valid ID in saved order;
 * otherwise falls back to `fallbackId ?? defaultIds[0] ?? ''`.
 * @param {string | undefined} storageKey
 * @param {readonly string[]} defaultIds
 * @param {string} [fallbackId]
 * @param {Pick<Storage, 'getItem'> | null} [storage]
 * @returns {string}
 */
export function resolveInitialTabId(storageKey, defaultIds, fallbackId, storage) {
  const defaults = Array.isArray(defaultIds) ? defaultIds.map((id) => String(id)) : []
  const defaultFallback = fallbackId !== undefined ? String(fallbackId) : (defaults[0] ?? '')
  const saved = readTabOrder(storageKey, storage)
  if (!saved || defaults.length === 0) return defaultFallback
  const allowed = new Set(defaults)
  const hasValidSaved = saved.some((id) => allowed.has(id))
  if (!hasValidSaved) {
    console.debug?.('[dsh-ui-kit/tab-order] resolveInitialTabId ignored stale-only order', storageKey)
    return defaultFallback
  }
  return normalizeTabOrder(saved, defaults)[0] ?? defaultFallback
}

/**
 * Compute resting horizontal slot positions and translateX deltas for all items
 * in the initial snapshot order when the item at `fromIndex` moves to `overIndex`.
 * @param {readonly { left: number, width: number }[]} rects
 * @param {number} fromIndex
 * @param {number} overIndex
 * @param {number} gap
 * @returns {{ order: number[], slots: number[], shifts: number[], targetLeft: number }}
 */
export function computeDragReorderLayout(rects, fromIndex, overIndex, gap = 0) {
  const count = Array.isArray(rects) ? rects.length : 0
  if (count === 0) {
    return { order: [], slots: [], shifts: [], targetLeft: 0 }
  }
  const indices = Array.from({ length: count }, (_, i) => i)
  const safeFrom = Math.max(0, Math.min(count - 1, fromIndex))
  const safeOver = Math.max(0, Math.min(count - 1, overIndex))
  const order = indices.slice()
  if (safeFrom !== safeOver) {
    const [moved] = order.splice(safeFrom, 1)
    order.splice(safeOver, 0, moved)
  }
  const safeGap = Number.isFinite(gap) ? gap : 0
  const slots = new Array(count).fill(0)
  const shifts = new Array(count).fill(0)
  let cursor = rects[0].left
  for (const idx of order) {
    slots[idx] = cursor
    shifts[idx] = cursor - rects[idx].left
    cursor += rects[idx].width + safeGap
  }
  return {
    order,
    slots,
    shifts,
    targetLeft: slots[safeFrom],
  }
}

/**
 * Resolve the target slot index for a horizontally dragged variable-width item.
 * Directional threshold loops check the dragged edge against each neighbor's
 * visual midpoint in the current virtual layout, keeping a natural deadband
 * (at least `gap` pixels wide) between forward and backward crossings.
 * @param {readonly { left: number, width: number }[]} rects
 * @param {number} fromIndex
 * @param {number} currentOverIndex
 * @param {number} dragDx
 * @param {number} gap
 * @returns {number}
 */
export function resolveDragTargetIndex(rects, fromIndex, currentOverIndex, dragDx, gap = 0) {
  const count = Array.isArray(rects) ? rects.length : 0
  if (count <= 1) return 0
  const safeFrom = Math.max(0, Math.min(count - 1, fromIndex))
  let nextOver = Math.max(0, Math.min(count - 1, currentOverIndex))
  const dragged = rects[safeFrom]
  const dragLeft = dragged.left + dragDx
  const dragRight = dragLeft + dragged.width

  while (nextOver < count - 1) {
    const layout = computeDragReorderLayout(rects, safeFrom, nextOver, gap)
    const neighborIndex = layout.order[nextOver + 1]
    const neighborCenter = layout.slots[neighborIndex] + rects[neighborIndex].width / 2
    if (dragRight > neighborCenter) {
      nextOver += 1
    } else {
      break
    }
  }

  if (nextOver === currentOverIndex) {
    while (nextOver > 0) {
      const layout = computeDragReorderLayout(rects, safeFrom, nextOver, gap)
      const neighborIndex = layout.order[nextOver - 1]
      const neighborCenter = layout.slots[neighborIndex] + rects[neighborIndex].width / 2
      if (dragLeft < neighborCenter) {
        nextOver -= 1
      } else {
        break
      }
    }
  }

  return nextOver
}
