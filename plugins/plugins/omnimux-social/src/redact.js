const SECRET_KEYS = new Set([
  'password',
  'passphrase',
  'secret',
  'secretKey',
  'secret_key',
  'orgKey',
  'orgKeyB64',
  'org_key',
  'wrapped_private_key',
  'wrappedPrivateKeyB64',
  'wrapped_ork',
  'wrappedOrkB64',
  'token',
  'session_token',
  'access_token',
  'refresh_token',
  'cookie',
  'cookies',
  'authorization',
  'Authorization',
])

/**
 * @param {unknown} line
 * @returns {string}
 */
export function redactLogLine(line) {
  let out = String(line ?? '')
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
  out = out.replace(/((?:socks5|https?):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3')
  out = out.replace(/("(?:password|token|secret|cookie|authorization|orgKeyB64|wrappedOrkB64|wrappedPrivateKeyB64)"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3')
  return out
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function containsLeakedSecret(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (!text) return false
  if (/-----BEGIN (?:[A-Z ]+)?PRIVATE KEY-----/.test(text)) return true
  if (/"orgKeyB64"\s*:\s*"[A-Za-z0-9+/=]{16,}"/.test(text)) return true
  if (/"password"\s*:\s*"(?!\[REDACTED\])[^"]+"/.test(text)) return true
  return false
}

/**
 * @param {unknown} input
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
export function redactAny(input, seen = new WeakSet()) {
  if (input === null || input === undefined) return input
  if (typeof input === 'string') return redactLogLine(input)
  if (typeof input !== 'object') return input
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) return '[REDACTED_BYTES]'
  if (seen.has(input)) return '[Circular]'
  seen.add(input)
  if (Array.isArray(input)) {
    return input.map((item) => redactAny(item, seen))
  }
  const out = {}
  for (const [key, val] of Object.entries(input)) {
    if (SECRET_KEYS.has(key)) {
      if (val !== null && val !== undefined && val !== '') {
        out[key] = '[REDACTED]'
      } else {
        out[key] = null
      }
      continue
    }
    out[key] = redactAny(val, seen)
  }
  return out
}

/**
 * @param {object} profile
 * @returns {object}
 */
export function redactProfile(profile) {
  if (!profile || typeof profile !== 'object') return profile
  const clean = redactAny(profile)
  if (clean && typeof clean === 'object' && clean.proxy) {
    clean.proxy = redactProxy(clean.proxy)
  }
  return clean
}

/**
 * @param {object} proxy
 * @returns {object}
 */
export function redactProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return proxy
  const out = { ...proxy }
  if (out.password) {
    out.hasPassword = true
    out.password = '[REDACTED]'
  } else {
    out.hasPassword = Boolean(out.hasPassword)
    out.password = null
  }
  if (typeof out.rotate_url === 'string' && out.rotate_url) {
    out.rotate_url = redactLogLine(out.rotate_url)
  }
  return out
}

/**
 * Lossless JSON normalization (preserving BigInt / Dates / stripping undefined).
 * @param {unknown} value
 * @returns {unknown}
 */
export function toLosslessJson(value) {
  if (typeof value === 'bigint') return value.toString()
  if (value === undefined || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => toLosslessJson(item))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue
    out[k] = toLosslessJson(v)
  }
  return out
}
