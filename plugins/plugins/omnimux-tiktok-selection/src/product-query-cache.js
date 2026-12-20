export const DEFAULT_RANK_QUERIES = Object.freeze([
  'Beauty & Personal Care',
  'Home Supplies',
  'Phones & Electronics',
])

export const TERMINAL_SOCIAL_ERROR_CODES = new Set([
  'needs-omnimux',
  'omnimux-unconfigured',
  'official-credential-required',
  'quota-exceeded',
  'CHANNEL_UNAVAILABLE',
])

export const DEFAULT_CACHE_LIMITS = Object.freeze({
  maxEntries: 100,
  listTtlMs: 15 * 60 * 1000,
  detailTtlMs: 15 * 60 * 1000,
  detailInvalidTtlMs: 5 * 60 * 1000,
  videosTtlMs: 30 * 60 * 1000,
  reviewsTtlMs: 30 * 60 * 1000,
})

const SELECTION_CHANNEL_UNAVAILABLE_QUERY_MESSAGE =
  '实时选品数据源暂不可用，请稍后重试或先导入 CSV/JSON 快照'
const SELECTION_CHANNEL_UNAVAILABLE_DETAIL_MESSAGE =
  '实时选品数据源暂不可用，请稍后重试'
const SELECTION_UNCONFIGURED_QUERY_MESSAGE =
  '请先登录 OmniMux 账号或配置 API 密钥后重试，或先导入 CSV/JSON 快照'
const SELECTION_UNCONFIGURED_DETAIL_MESSAGE =
  '请先登录 OmniMux 账号或配置 API 密钥后重试'

/**
 * Sort normalized product items by metric field, falling back to totalSales
 * when `periodSales` / `sales7d` is absent across all rows.
 */
export function sortProducts(list, sortField = 'periodSales', sortDir = 'desc') {
  const mult = sortDir === 'asc' ? 1 : -1
  let effectiveField = sortField
  if (
    (sortField === 'periodSales' || sortField === 'sales7d') &&
    list.length > 0 &&
    list.every((item) => item[sortField] === null || item[sortField] === undefined)
  ) {
    effectiveField = 'totalSales'
  }
  const valOf = (item) => {
    const v = item[effectiveField]
    if (v === null || v === undefined) return mult > 0 ? Infinity : -Infinity
    return Number(v)
  }
  return [...list].sort((a, b) => (valOf(a) - valOf(b)) * mult)
}

/**
 * Filter normalized product rows by keyword, category, numeric metric bounds,
 * shopType, and fulfillment tags.
 */
export function applyProductFilters(list, filter = {}) {
  let out = [...list]
  if (filter.keyword) {
    const q = String(filter.keyword).trim().toLowerCase()
    out = out.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.shopName || '').toLowerCase().includes(q)
    )
  }
  if (filter.category) {
    const q = String(filter.category).trim().toLowerCase()
    out = out.filter((p) => (p.category || '').toLowerCase().includes(q))
  }
  const rangeCheck = (val, min, max) => {
    if (min !== null && min !== undefined && min !== '' && (val === null || val < Number(min))) return false
    if (max !== null && max !== undefined && max !== '' && (val === null || val > Number(max))) return false
    return true
  }
  out = out.filter((p) => {
    const salesMetric = p.sales7d ?? p.periodSales ?? p.totalSales
    if (!rangeCheck(salesMetric, filter.salesMin, filter.salesMax)) return false
    if (!rangeCheck(p.commissionRate, filter.commissionMin, filter.commissionMax)) return false
    if (!rangeCheck(p.creatorsCount, filter.creatorsMin, filter.creatorsMax)) return false
    if (filter.shopType && filter.shopType !== 'all') {
      const st = (p.shopType || '').toLowerCase()
      if (filter.shopType === 'cross_border' && !st.includes('跨境') && !st.includes('cross')) return false
      if (filter.shopType === 'local' && !st.includes('本土') && !st.includes('local')) return false
    }
    if (Array.isArray(filter.tags) && filter.tags.length > 0) {
      for (const tag of filter.tags) {
        if (tag === 'free_shipping' && p.freeShipping === false) return false
        if (tag === 'fully_managed' && p.fullyManaged === false) return false
        if (!['free_shipping', 'fully_managed'].includes(tag) && Array.isArray(p.tags) && p.tags.length > 0 && !p.tags.includes(tag)) {
          return false
        }
      }
    }
    return true
  })
  return out
}

/**
 * Format upstream socialData failures into selection-specific actionable messages.
 * @param {unknown} err
 * @param {string} fallback
 * @param {{ suggestSnapshot?: boolean }} [options]
 * @returns {string}
 */
export function formatSocialDataErrorMessage(err, fallback, { suggestSnapshot = false } = {}) {
  if (err?.code === 'CHANNEL_UNAVAILABLE') {
    return suggestSnapshot
      ? SELECTION_CHANNEL_UNAVAILABLE_QUERY_MESSAGE
      : SELECTION_CHANNEL_UNAVAILABLE_DETAIL_MESSAGE
  }
  if (err?.code === 'omnimux-unconfigured') {
    return suggestSnapshot
      ? SELECTION_UNCONFIGURED_QUERY_MESSAGE
      : SELECTION_UNCONFIGURED_DETAIL_MESSAGE
  }
  if (err?.code === 'official-credential-required') {
    return err.message || (suggestSnapshot ? SELECTION_UNCONFIGURED_QUERY_MESSAGE : SELECTION_UNCONFIGURED_DETAIL_MESSAGE)
  }
  return err?.message || fallback
}

/**
 * Create a bounded LRU + TTL cache keyed by string.
 */
export function createTtlCache(maxEntries = 100, nowFn = () => Date.now()) {
  const entries = new Map()
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return null
      if (nowFn() >= entry.expiresAt) {
        entries.delete(key)
        return null
      }
      // Refresh LRU insertion order
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value, ttlMs) {
      if (ttlMs <= 0) return
      entries.delete(key)
      while (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey === undefined) break
        entries.delete(oldestKey)
      }
      entries.set(key, {
        value,
        expiresAt: nowFn() + ttlMs,
      })
    },
    delete(key) {
      entries.delete(key)
    },
    clear() {
      entries.clear()
    },
  }
}

/**
 * Coalesce concurrent in-flight promises under the same cache key.
 */
export function dedupeInFlight(inFlightMap, key, runner) {
  const existing = inFlightMap.get(key)
  if (existing) return existing
  const promise = Promise.resolve().then(runner).finally(() => {
    if (inFlightMap.get(key) === promise) {
      inFlightMap.delete(key)
    }
  })
  inFlightMap.set(key, promise)
  return promise
}

/**
 * Identify sparse metric fields missing across all items in a result set.
 */
export function computeUnavailableFields(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return ['sales7d', 'sales28d', 'commissionRate', 'channelMetrics']
  }
  const missing = []
  if (items.every((p) => p.sales7d === null || p.sales7d === undefined)) missing.push('sales7d')
  if (items.every((p) => p.sales28d === null || p.sales28d === undefined)) missing.push('sales28d')
  if (items.every((p) => p.periodGmv === null || p.periodGmv === undefined)) missing.push('periodGmv')
  if (items.every((p) => p.commissionRate === null || p.commissionRate === undefined)) missing.push('commissionRate')
  if (items.every((p) => p.creatorsCount === null || p.creatorsCount === undefined)) missing.push('creatorsCount')
  if (items.every((p) => !p.channelMetrics)) missing.push('channelMetrics')
  return missing
}

/**
 * Merge refreshed live detail fields onto a cached/library product record.
 */
export function mergeProductWithLive(baseProduct, liveNormalized) {
  if (!liveNormalized) return baseProduct
  if (!baseProduct) return liveNormalized
  return {
    ...liveNormalized,
    ...baseProduct,
    priceMin: liveNormalized.priceMin ?? baseProduct.priceMin,
    priceMax: liveNormalized.priceMax ?? baseProduct.priceMax,
    currency: liveNormalized.priceMin !== null ? liveNormalized.currency : baseProduct.currency,
    priceDisplay: liveNormalized.priceMin !== null ? liveNormalized.priceDisplay : baseProduct.priceDisplay,
    shopName: liveNormalized.shopName || baseProduct.shopName,
    shopId: liveNormalized.shopId || baseProduct.shopId,
    category: baseProduct.category || liveNormalized.category,
    rating: liveNormalized.rating ?? baseProduct.rating,
    reviewCount: liveNormalized.reviewCount ?? baseProduct.reviewCount,
    totalSales: liveNormalized.totalSales ?? baseProduct.totalSales,
    skuCount: liveNormalized.skuCount ?? baseProduct.skuCount,
    coverUrl: baseProduct.coverUrl || liveNormalized.coverUrl,
  }
}
