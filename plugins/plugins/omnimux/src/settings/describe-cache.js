const DEFAULT_DESCRIBE_CACHE_TTL_MS = 500
const EVENT_BACKED_DESCRIBE_CACHE_TTL_MS = 30_000

/** @type {WeakMap<object, { expiresAt: number, descriptors: unknown }>} */
const describeCache = new WeakMap()
/** @type {WeakSet<object>} */
const eventBackedKeys = new WeakSet()

/**
 * Resolve a stable WeakMap key across distinct Cordis service Proxy wrappers
 * that delegate to the same underlying settings instance.
 *
 * @param {any} settings
 * @returns {object | null}
 */
function resolveSettingsCacheKey(settings) {
  if (!settings || typeof settings !== 'object') return null
  if (settings.ownerContext && typeof settings.ownerContext === 'object') return settings.ownerContext
  if (settings.revisions && typeof settings.revisions === 'object') return settings.revisions
  return settings
}

/**
 * Mark a settings service as wired to `settings/document-updated` invalidation
 * so reads can safely reuse cached descriptors for a longer window.
 *
 * @param {any} settings
 */
export function markSettingsEventBacked(settings) {
  const key = resolveSettingsCacheKey(settings)
  if (key) eventBackedKeys.add(key)
}

/**
 * Remove the event-invalidated marker when the listener coordinator is disposed.
 * @param {any} settings
 */
export function unmarkSettingsEventBacked(settings) {
  const key = resolveSettingsCacheKey(settings)
  if (key) eventBackedKeys.delete(key)
}

/**
 * Whether a settings service has been marked as event-invalidated.
 * @param {any} settings
 * @returns {boolean}
 */
export function isSettingsEventBacked(settings) {
  const key = resolveSettingsCacheKey(settings)
  return Boolean(key && eventBackedKeys.has(key))
}

/**
 * Read `settings.describe()` with a per-instance cache keyed on the underlying
 * settings owner. Mutations and conflict retries must keep calling
 * `settings.describe()` directly.
 *
 * @param {any} settings
 * @param {{ ttlMs?: number }} [options]
 * @returns {unknown}
 */
export function describeSettingsCached(settings, { ttlMs } = {}) {
  if (!settings || typeof settings.describe !== 'function') return undefined
  const key = resolveSettingsCacheKey(settings)
  if (!key) return settings.describe()
  const effectiveTtlMs = ttlMs !== undefined
    ? ttlMs
    : (eventBackedKeys.has(key) ? EVENT_BACKED_DESCRIBE_CACHE_TTL_MS : DEFAULT_DESCRIBE_CACHE_TTL_MS)
  const now = Date.now()
  const cached = describeCache.get(key)
  if (cached && cached.expiresAt > now) {
    return cached.descriptors
  }
  const descriptors = settings.describe()
  if (effectiveTtlMs > 0) {
    describeCache.set(key, { expiresAt: now + effectiveTtlMs, descriptors })
  }
  return descriptors
}

/**
 * Evict cached `settings.describe()` output for one service instance.
 * @param {any} settings
 */
export function invalidateDescribeCache(settings) {
  const key = resolveSettingsCacheKey(settings)
  if (key) {
    describeCache.delete(key)
  }
}
