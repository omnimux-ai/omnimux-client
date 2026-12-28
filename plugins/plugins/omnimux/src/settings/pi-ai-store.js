/**
 * Canonical settings store helpers for the `llm-pi-ai` namespace:
 * descriptor lookup, effective/stored provider profile reading (without
 * resurrecting removed base providers), `configEditor` fallback, and
 * `SETTINGS_CONFLICT` single-retry orchestration.
 */

import { describeSettingsCached, invalidateDescribeCache } from './describe-cache.js'

export const PI_AI_NAMESPACE = 'llm-pi-ai'
export const OMNIMUX_PROVIDER = 'omnimux'

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function ownPlainEntry(record, key) {
  if (!isPlainObject(record) || !key || !Object.prototype.hasOwnProperty.call(record, key)) {
    return null
  }
  const entry = record[key]
  return isPlainObject(entry) ? entry : null
}

/**
 * The settings descriptor for one namespace, or `null`.
 *
 * @param {unknown} descriptors
 * @param {string} ns
 * @returns {any}
 */
export function findDescriptor(descriptors, ns) {
  for (const descriptor of Array.isArray(descriptors) ? descriptors : []) {
    if (descriptor && typeof descriptor === 'object' && descriptor.ns === ns) return descriptor
  }
  return null
}

/**
 * Locate the `llm-pi-ai` editable entry on `configEditor`, returning `null`
 * safely if absent or if `entries()` throws.
 *
 * @param {any} configEditor
 * @param {{ onError?: (error: unknown) => void }} [options]
 * @returns {any}
 */
export function findPiAiConfigEntry(configEditor, { onError } = {}) {
  if (!configEditor || typeof configEditor.entries !== 'function') return null
  try {
    const rows = configEditor.entries()
    return Array.isArray(rows)
      ? rows.find((row) => row && row.options && row.options.id === PI_AI_NAMESPACE) ?? null
      : null
  } catch (error) {
    onError?.(error)
    return null
  }
}

/**
 * Extract a provider profile from one `llm-pi-ai` settings descriptor.
 * When `descriptor.value.providers` exists and `layer === 'effective'`, it is
 * authoritative so deleted base providers/fields are never resurrected.
 *
 * @param {any} descriptor
 * @param {string} routeId
 * @param {{ layer?: 'effective' | 'stored' }} [options]
 * @returns {Record<string, unknown> | null}
 */
export function extractPiAiProfileFromDescriptor(descriptor, routeId, { layer = 'effective' } = {}) {
  if (!descriptor || typeof descriptor !== 'object' || !routeId) return null
  if (layer === 'stored') {
    return ownPlainEntry(descriptor.user?.providers, routeId)
      ?? ownPlainEntry(descriptor.base?.providers, routeId)
  }
  if (isPlainObject(descriptor.value) && isPlainObject(descriptor.value.providers)) {
    return ownPlainEntry(descriptor.value.providers, routeId)
  }
  const base = ownPlainEntry(descriptor.base?.providers, routeId)
  const user = ownPlainEntry(descriptor.user?.providers, routeId)
  if (!base && !user) return null
  return { ...(base ?? {}), ...(user ?? {}) }
}

/**
 * Read one `llm-pi-ai` provider profile across `settings.describe`, optional
 * `settings.get`, and `configEditor.entries()` without throwing on unavailability.
 *
 * @param {any} settings
 * @param {any} configEditor
 * @param {string} routeId
 * @param {{
 *   layer?: 'effective' | 'stored',
 *   allowGet?: boolean,
 *   fresh?: boolean,
 *   onError?: (stage: 'describe' | 'get' | 'configEditor', error: unknown) => void,
 * }} [options]
 * @returns {Record<string, unknown> | null}
 */
export function readPiAiProviderProfile(settings, configEditor, routeId, { layer = 'effective', allowGet = false, fresh = false, onError } = {}) {
  if (!routeId) return null
  if (settings && typeof settings.describe === 'function') {
    try {
      const descriptors = fresh ? settings.describe() : describeSettingsCached(settings)
      const descriptor = findDescriptor(descriptors, PI_AI_NAMESPACE)
      if (descriptor) {
        return extractPiAiProfileFromDescriptor(descriptor, routeId, { layer })
      }
    } catch (error) {
      onError?.('describe', error)
    }
  }
  if (allowGet && settings && typeof settings.get === 'function') {
    try {
      const raw = settings.get(PI_AI_NAMESPACE)
      const entry = ownPlainEntry(raw?.providers, routeId)
      if (entry) return entry
    } catch (error) {
      onError?.('get', error)
    }
  }
  const entry = findPiAiConfigEntry(configEditor, {
    onError: (error) => onError?.('configEditor', error),
  })
  return ownPlainEntry(entry?.options?.config?.providers, routeId)
}

/**
 * Execute an async read-check-write `llm-pi-ai` settings descriptor mutation,
 * retrying automatically once (or `attempts - 1` times) on `SETTINGS_CONFLICT`.
 *
 * @template T
 * @param {any} settings
 * @param {(descriptor: any, attempt: number) => Promise<T>} action
 * @param {{
 *   attempts?: number,
 *   onDescribeError?: (error: unknown) => void,
 *   onConflict?: (error: unknown, attempt: number) => void,
 * }} [options]
 * @returns {Promise<
 *   | { status: 'ok', value: T }
 *   | { status: 'absent' }
 *   | { status: 'describe-failed', error: unknown }
 *   | { status: 'write-failed', error: unknown }
 * >}
 */
export async function withPiAiDescriptorRetry(settings, action, { attempts = 2, onDescribeError, onConflict } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let descriptor = null
    try {
      descriptor = findDescriptor(settings.describe(), PI_AI_NAMESPACE)
    } catch (error) {
      onDescribeError?.(error)
      return { status: 'describe-failed', error }
    }
    if (!descriptor) {
      return { status: 'absent' }
    }
    try {
      const value = await action(descriptor, attempt)
      invalidateDescribeCache(settings)
      return { status: 'ok', value }
    } catch (error) {
      invalidateDescribeCache(settings)
      if (error && typeof error === 'object' && error.code === 'SETTINGS_CONFLICT' && attempt + 1 < attempts) {
        onConflict?.(error, attempt)
        continue
      }
      return { status: 'write-failed', error }
    }
  }
  return { status: 'absent' }
}
