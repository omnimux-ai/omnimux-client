import { AUTOMATION_ERROR_CODES } from '../constants.js'
import { SocialError } from '../errors.js'

const ENGLISH_PRINTABLE_RE = /^[\x20-\x7E]+$/

/**
 * Create an in-memory promise serializer so read-modify-write JSON store
 * mutations execute sequentially without losing tail errors or causing silent catches.
 */
export function createSerializedQueue() {
  let tail = Promise.resolve()
  return function serialize(fn) {
    const next = tail.then(fn, fn)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}

/**
 * Normalize a list of keyword strings: trim, drop empty lines, deduplicate preserving order,
 * and enforce a hard upper bound so persisted JSON files stay bounded.
 */
export function normalizeKeywordList(items, { maxItems = 500, fieldName = 'keywords' } = {}) {
  if (items === undefined || items === null) return []
  if (!Array.isArray(items)) {
    throw new SocialError('invalid-input', `${fieldName} must be an array of strings`)
  }
  const seen = new Set()
  const result = []
  for (const raw of items) {
    if (typeof raw !== 'string') {
      throw new SocialError('invalid-input', `${fieldName} entries must be strings`)
    }
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length > maxItems) {
      throw new SocialError('invalid-input', `${fieldName} exceeds maximum limit of ${maxItems} items`, {
        fieldName,
        maxItems,
      })
    }
  }
  return result
}

/**
 * Verify a non-empty string contains only printable ASCII characters (codes 0x20-0x7E).
 * Used to fail fast with error code 20008 on non-English search keywords or comments.
 */
export function isEnglishPrintableText(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  return ENGLISH_PRINTABLE_RE.test(trimmed)
}

/**
 * Return a random integer in [min, max] inclusive using the supplied RNG.
 */
export function randomIntInclusive(min, max, rng = Math.random) {
  const lo = Math.ceil(Math.min(min, max))
  const hi = Math.floor(Math.max(min, max))
  if (hi <= lo) return lo
  const roll = typeof rng === 'function' ? Number(rng()) : Math.random()
  const bounded = Number.isFinite(roll) ? Math.min(0.999999999999, Math.max(0, roll)) : 0
  return lo + Math.floor(bounded * (hi - lo + 1))
}

/**
 * Convert an arbitrary numeric/string array or single string into a unique trimmed string ID list.
 */
export function normalizeUniqueIdList(value, fieldName, { required = false, maxItems = 100 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new SocialError('invalid-input', `${fieldName} is required`)
    return []
  }
  if (!Array.isArray(value)) {
    throw new SocialError('invalid-input', `${fieldName} must be an array`)
  }
  const seen = new Set()
  const out = []
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new SocialError('invalid-input', `${fieldName} contains an empty or non-string identifier`)
    }
    const id = raw.trim()
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  if (required && out.length === 0) {
    throw new SocialError('invalid-input', `${fieldName} must contain at least one item`)
  }
  if (out.length > maxItems) {
    throw new SocialError('invalid-input', `${fieldName} exceeds maximum limit of ${maxItems} items`, {
      fieldName,
      maxItems,
    })
  }
  return out
}

/**
 * Sleep up to `ms` milliseconds while rejecting immediately with error code 20002 if `signal` aborts.
 */
export function abortableSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(
      new SocialError('conflict', '自动化任务已取消', {
        errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
      }),
    )
  }
  const waitMs = Number(ms)
  if (!Number.isFinite(waitMs) || waitMs <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(
        new SocialError('conflict', '自动化任务已取消', {
          errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
        }),
      )
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, waitMs)
    timer.unref?.()
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}
