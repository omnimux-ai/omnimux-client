/**
 * Normalize plain JS values into lossless JSON (matching `@deepseek-ai/dsh-util-values` rules)
 * using structural sharing when a subtree already satisfies all constraints:
 * - Drops own `undefined` / non-JSON keys on plain records
 * - Normalizes `-0` -> `0` and non-finite numbers (`NaN`, `Infinity`) -> `null`
 * - Converts sparse/non-plain arrays to dense arrays and custom objects to plain objects
 * - Never emits cycles
 */
function hasPlainObjectPrototype(value) {
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function hasPlainArrayPrototype(value) {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
}

function sanitizeArray(arr, seen) {
  const plainProto = hasPlainArrayPrototype(arr)
  const ownKeysClean = plainProto && Reflect.ownKeys(arr).length === arr.length + 1
  let changed = !ownKeysClean
  const out = new Array(arr.length)
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(arr, i)) {
      changed = true
      out[i] = null
      continue
    }
    const raw = arr[i]
    const next = sanitizeValue(raw, seen)
    const normalized = next === undefined ? null : next
    if (!Object.is(normalized, raw)) changed = true
    out[i] = normalized
  }
  return changed ? out : arr
}

function sanitizeObject(obj, seen) {
  const plainProto = hasPlainObjectPrototype(obj)
  const rawOwnKeys = Reflect.ownKeys(obj)
  const hasBadOwnKey = rawOwnKeys.some(
    (key) => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(obj, key),
  )
  let changed = !plainProto || hasBadOwnKey
  const out = {}
  for (const key of Object.keys(obj)) {
    const raw = obj[key]
    const next = sanitizeValue(raw, seen)
    if (next === undefined) {
      changed = true
      continue
    }
    if (!Object.is(next, raw)) changed = true
    Object.defineProperty(out, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return changed ? out : obj
}

function sanitizeValue(value, seen) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return 0
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'object') {
    return undefined
  }
  if (seen.has(value)) {
    return null
  }
  seen.add(value)
  try {
    return Array.isArray(value) ? sanitizeArray(value, seen) : sanitizeObject(value, seen)
  } finally {
    seen.delete(value)
  }
}

/**
 * Test whether a value satisfies lossless JSON rules (matching `@deepseek-ai/dsh-util-values`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isLosslessJson(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return false
      if (Reflect.ownKeys(value).length !== value.length + 1) return false
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) return false
        if (!isLosslessJson(value[i], seen)) return false
      }
      return true
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return false
    const own = Reflect.ownKeys(value)
    for (const key of own) {
      if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) return false
      if (!isLosslessJson(value[key], seen)) return false
    }
    return true
  } finally {
    seen.delete(value)
  }
}

/**
 * Convert a tool payload into lossless JSON with structural sharing for clean subtrees.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function sanitizeLosslessJson(value) {
  const result = sanitizeValue(value, new WeakSet())
  return result === undefined ? null : result
}
