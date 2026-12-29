/**
 * Canonical agent tool schema, lossless-JSON output, and confirmation-guard
 * helpers shared across OmniMux host plugins. Pure JS (zero Node builtins).
 */

function hasPlainObjectPrototype(value) {
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function hasPlainArrayPrototype(value) {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
}

/**
 * Compile a flat field table into a JSON Schema `object` definition.
 *
 * When a field's `required` is a `string[]`, it belongs to a nested object schema
 * and passes through onto that property untouched; only boolean `required: true`
 * marks a top-level field required.
 *
 * @param {Record<string, Record<string, unknown> & { required?: boolean | string[] }>} fields
 * @param {{ additionalProperties?: boolean }} [opts]
 */
export function objectParams(fields, opts = undefined) {
  let additionalProperties = false
  if (opts !== undefined) {
    if (typeof opts !== 'object' || opts === null || Array.isArray(opts)) {
      throw new TypeError('objectParams options must be a plain object ({ additionalProperties?: boolean }); mark required fields with required: true on each field')
    }
    for (const key of Object.keys(opts)) {
      if (key !== 'additionalProperties') {
        throw new TypeError(`objectParams does not support option "${key}"; mark required fields with required: true on each field`)
      }
    }
    if (opts.additionalProperties !== undefined) {
      if (typeof opts.additionalProperties !== 'boolean') {
        throw new TypeError('objectParams additionalProperties option must be a boolean')
      }
      additionalProperties = opts.additionalProperties
    }
  }
  /** @type {Record<string, unknown>} */
  const properties = {}
  /** @type {string[]} */
  const required = []
  for (const [key, spec] of Object.entries(fields ?? {})) {
    const { required: isRequired, ...rest } = spec ?? {}
    if (Array.isArray(isRequired)) {
      properties[key] = { ...rest, required: isRequired }
    } else {
      properties[key] = rest
      if (isRequired === true) required.push(key)
    }
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties,
  }
}

export const JSON_TOOL_OUTPUT = Object.freeze({
  schema: Object.freeze({ type: 'object', additionalProperties: true }),
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
})

/**
 * Test whether a value satisfies lossless JSON rules (matching `@deepseek-ai/dsh-util-values`).
 *
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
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
      if (!hasPlainArrayPrototype(value)) return false
      if (Reflect.ownKeys(value).length !== value.length + 1) return false
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) return false
        if (!isLosslessJson(value[i], seen)) return false
      }
      return true
    }
    if (!hasPlainObjectPrototype(value)) return false
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) {
        return false
      }
      if (!isLosslessJson(value[key], seen)) return false
    }
    return true
  } finally {
    seen.delete(value)
  }
}

function sanitizeArray(arr, seen, undefinedProperty) {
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
    const next = sanitizeValue(raw, seen, undefinedProperty)
    const normalized = next === undefined ? null : next
    if (!Object.is(normalized, raw)) changed = true
    out[i] = normalized
  }
  return changed ? out : arr
}

function sanitizeObject(obj, seen, undefinedProperty) {
  const plainProto = hasPlainObjectPrototype(obj)
  const rawOwnKeys = Reflect.ownKeys(obj)
  const hasBadOwnKey = rawOwnKeys.some(
    (key) => typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(obj, key),
  )
  let changed = !plainProto || hasBadOwnKey
  const out = {}
  for (const key of Object.keys(obj)) {
    const raw = obj[key]
    let next = sanitizeValue(raw, seen, undefinedProperty)
    if (next === undefined) {
      if (undefinedProperty === 'null') {
        next = null
        changed = true
      } else {
        changed = true
        continue
      }
    } else if (!Object.is(next, raw)) {
      changed = true
    }
    Object.defineProperty(out, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return changed ? out : obj
}

function sanitizeValue(value, seen, undefinedProperty) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return 0
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'bigint') {
    return value.toString()
  }
  if (typeof value !== 'object') {
    return undefined
  }
  if (seen.has(value)) {
    return null
  }
  seen.add(value)
  try {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString()
    }
    return Array.isArray(value)
      ? sanitizeArray(value, seen, undefinedProperty)
      : sanitizeObject(value, seen, undefinedProperty)
  } finally {
    seen.delete(value)
  }
}

/**
 * Normalize a value into lossless JSON (with structural sharing for already-clean subtrees):
 * - Drops (default `'omit'`) or nullifies (`'null'`) non-JSON `undefined` / `function` / `symbol` fields
 * - Converts `-0` -> `0`, `NaN`/`Infinity` -> `null`, `bigint` -> string, valid `Date` -> ISO string
 * - Converts sparse/non-plain arrays to dense arrays, custom objects to plain objects, cycles -> `null`
 *
 * @template T
 * @param {T} value
 * @param {{ undefinedProperty?: 'omit' | 'null', nullishFallback?: unknown }} [opts]
 * @returns {T}
 */
export function sanitizeLosslessJson(value, opts = {}) {
  const fallback = Object.hasOwn(opts, 'nullishFallback') ? opts.nullishFallback : null
  if (value === undefined || value === null) return fallback
  const undefinedProperty = opts.undefinedProperty === 'null' ? 'null' : 'omit'
  const result = sanitizeValue(value, new WeakSet(), undefinedProperty)
  return result === undefined ? fallback : result
}

/**
 * Guard a destructive agent tool execution on explicit `confirm === true`.
 *
 * @param {unknown} confirm
 * @param {string} actionLabel
 * @param {{ message?: string }} [opts]
 * @returns {{ ok: false, error: 'confirmation-required', message: string } | null}
 */
export function requireConfirm(confirm, actionLabel, opts = {}) {
  if (confirm === true) return null
  const custom = typeof opts?.message === 'string' ? opts.message.trim() : ''
  const label = typeof actionLabel === 'string' && actionLabel.trim() ? actionLabel.trim() : 'operation'
  return {
    ok: false,
    error: 'confirmation-required',
    message: custom || `Destructive operation "${label}" requires explicit confirm: true`,
  }
}

/**
 * Gate a plugin's `systemPrompt.section` text provider on the Hub's
 * `omnimuxToolDomains` service when present and scoped to a managed `omni-agent`.
 *
 * Unscoped assemblies (e.g. budget probes), standalone plugin tests without the
 * Hub service, and non-`omni-agent` presets receive the full prompt unchanged.
 *
 * @param {{ get?: (name: string) => unknown }} ctx
 * @param {string} domain
 * @param {string | ((assemble?: unknown) => string)} text
 * @returns {(assemble?: { agent?: unknown, scope?: unknown }) => string}
 */
export function createDomainGatedPromptText(ctx, domain, text) {
  const render = typeof text === 'function' ? text : () => String(text ?? '')
  const provider = (assemble) => {
    const service = typeof ctx?.get === 'function' ? ctx.get('omnimuxToolDomains') : undefined
    if (!service || typeof service.isDomainActive !== 'function') {
      return render(assemble)
    }
    const scope = assemble?.agent ?? assemble?.scope
    if (scope === undefined) {
      return render(assemble)
    }
    return service.isDomainActive(scope, domain) ? render(assemble) : ''
  }
  Object.defineProperty(provider, '__omnimuxDomainGated', { value: domain })
  return provider
}
