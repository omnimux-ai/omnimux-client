const DEFAULT_DESCRIBE_CACHE_TTL_MS = 500

/** @type {WeakMap<object, { expiresAt: number, descriptors: unknown }>} */
const describeCache = new WeakMap()

/**
 * Read `settings.describe()` with a short-lived per-service cache.
 * Mutations and conflict retries must keep calling `settings.describe()` directly.
 *
 * @param {any} settings
 * @param {{ ttlMs?: number }} [options]
 * @returns {unknown}
 */
export function describeSettingsCached(settings, { ttlMs = DEFAULT_DESCRIBE_CACHE_TTL_MS } = {}) {
  if (!settings || typeof settings.describe !== 'function') return undefined
  if (typeof settings !== 'object') return settings.describe()
  const now = Date.now()
  const cached = describeCache.get(settings)
  if (cached && cached.expiresAt > now) {
    return cached.descriptors
  }
  const descriptors = settings.describe()
  if (ttlMs > 0) {
    describeCache.set(settings, { expiresAt: now + ttlMs, descriptors })
  }
  return descriptors
}

/**
 * Evict cached `settings.describe()` output for one service instance.
 * @param {any} settings
 */
export function invalidateDescribeCache(settings) {
  if (settings && typeof settings === 'object') {
    describeCache.delete(settings)
  }
}
