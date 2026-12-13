const SECRET_KEY_NAMES = new Set([
  'password',
  'passwd',
  'pass',
  'secret',
  'token',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'session_token',
  'sessiontoken',
  'lock_token',
  'locktoken',
  'challenge_token',
  'challengetoken',
  'totp',
  'totp_code',
  'totpcode',
  'totp_secret',
  'totpsecret',
  'org_key',
  'orgkey',
  'org_key_b64',
  'orgkeyb64',
  'ork',
  'org_root_key',
  'orgrootkey',
  'user_key',
  'userkey',
  'private_key',
  'privatekey',
  'secret_key',
  'secretkey',
  'profile_key',
  'profilekey',
  'cookie_key',
  'cookiekey',
  'os_crypt_key',
  'oscryptkey',
  'dek',
  'bundle_key',
  'bundlekey',
  'wrapped_private_key',
  'wrappedprivatekey',
  'wrapped_ork',
  'wrappedork',
  'wrapped_dek',
  'wrappeddek',
  'wrapped_proxy_dek',
  'wrappedproxydek',
  'wrapped_cookie_key',
  'wrappedcookiekey',
  'proxy_credentials_enc',
  'proxycredentialsenc',
  'credentials_enc',
  'credentialsenc',
  'authorization',
  'passcode',
  'device_passcode',
  'devicepasscode',
])

export const SECRET_VALUE_PATTERN =
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:https?|socks5h?|socks4a?):\/\/[^/\s:@"'`]+:(?!\*\*\*@)[^/\s@"'`]+@|(?:password|passwd|passcode|device_passcode|access_token|refresh_token|session_token|lock_token|rotate_url|api[_-]?key|client_secret|authorization|profile_key|cookie_key|org_root_key|private_key)\s*["']?\s*[:=]\s*["']?(?!\[REDACTED\])[A-Za-z0-9+/=._:-]{6,}/i

const PUBLIC_SIGNED_MEDIA_CDN_HOST_RE =
  /(?:^|\.)(?:tiktokcdn(?:-[a-z0-9]+)?\.com|ibyteimg\.com|byteimg\.com|douyinpic\.com|muscdn\.com)$/i

const SIGNING_EXPIRES_RE = /^\d{9,13}$/
const SIGNING_SIGNATURE_RE = /^[A-Za-z0-9+/=%_-]{8,128}$/
const BENIGN_CDN_REFRESH_TOKEN_RE = /^[A-Za-z0-9_-]{6,64}$/

function hasUnsafeWhitespaceOrControl(text) {
  if (/\s/.test(text)) return true
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function maskBenignSignedPublicMediaUrls(text) {
  if (typeof text !== 'string' || !text.includes('https://') || !/refresh_token/i.test(text)) {
    return text
  }
  return text.replace(/https:\/\/[^/\s"'`<>\\@,;)\]]+\/[^\s"'`<>\\,;)\]]*/gi, (candidate) => {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return candidate
      if (!PUBLIC_SIGNED_MEDIA_CDN_HOST_RE.test(parsed.hostname)) return candidate
      let hasSigningParam = false
      let hasRefreshToken = false
      for (const [key, val] of parsed.searchParams.entries()) {
        const lower = key.toLowerCase()
        if (lower === 'x-expires' && SIGNING_EXPIRES_RE.test(val)) hasSigningParam = true
        if (lower === 'x-signature' && SIGNING_SIGNATURE_RE.test(val)) hasSigningParam = true
        if (lower === 'refresh_token') hasRefreshToken = true
      }
      if (!hasSigningParam || !hasRefreshToken) return candidate
      const qIdx = candidate.indexOf('?')
      if (qIdx === -1) return candidate
      const head = candidate.slice(0, qIdx + 1)
      const queryAndHash = candidate.slice(qIdx + 1)
      const hIdx = queryAndHash.indexOf('#')
      const rawQuery = hIdx === -1 ? queryAndHash : queryAndHash.slice(0, hIdx)
      const rawHash = hIdx === -1 ? '' : queryAndHash.slice(hIdx)
      // Only neutralize benign CDN cache `refresh_token` values on allowlisted signed URLs so smuggled secrets fail.
      const maskedQuery = rawQuery.replace(
        /(^|&)(refresh_token)=([^&]*)/gi,
        (full, sep, key, val) => (
          BENIGN_CDN_REFRESH_TOKEN_RE.test(val) && !/^sk-/i.test(val) && !SECRET_VALUE_PATTERN.test(val)
            ? `${sep}${key}=[REDACTED]`
            : full
        ),
      )
      return `${head}${maskedQuery}${rawHash}`
    } catch {
      return candidate
    }
  })
}

export function sanitizeSafeHttpUrl(value, { maxLength = 2048 } = {}) {
  if (value === null || value === undefined || value === '') return null
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed.length > maxLength || hasUnsafeWhitespaceOrControl(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null
    if (parsed.username || parsed.password) return null
  } catch {
    return null
  }
  if (containsLeakedSecret(trimmed)) return null
  return trimmed
}

/**
 * Recursively convert any value into lossless JSON (zero `undefined` properties,
 * zero sparse array holes, no NaN/Infinity).
 */
export function toLosslessJson(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) {
    const out = []
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i]
      out.push(item === undefined ? null : toLosslessJson(item))
    }
    return out
  }
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      out[k] = toLosslessJson(v)
    }
    return out
  }
  return String(value)
}

/**
 * Strip inline credentials from proxy URLs such as `socks5://user:pass@host:port`,
 * `socks5h://`, `socks4://`, `socks4a://`, `http://`, or `https://`.
 */
export function redactUrlCredentials(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  return raw.replace(
    /(\b(?:https?|socks5h?|socks4a?):\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
    '$1$2:***@',
  )
}

/**
 * Redact a proxy record coming from `fury-agent` IPC or Team Server.
 * Never exposes plaintext proxy `password`, inline URL password, or `rotate_url`.
 */
export function redactProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return null
  const out = {}
  const hasPassword = Boolean(
    (typeof proxy.password === 'string' && proxy.password.length > 0 && proxy.password !== '[REDACTED]') ||
    proxy.has_password === true ||
    proxy.hasPassword === true ||
    (typeof proxy.url === 'string' && /:[^/\s@]+@/.test(proxy.url)) ||
    (typeof proxy.endpoint === 'string' && /:[^/\s@]+@/.test(proxy.endpoint)) ||
    (typeof proxy.server === 'string' && /:[^/\s@]+@/.test(proxy.server)),
  )
  const hasRotateUrl = Boolean(
    (typeof proxy.rotate_url === 'string' && proxy.rotate_url.length > 0) ||
    (typeof proxy.rotateUrl === 'string' && proxy.rotateUrl.length > 0) ||
    proxy.has_rotate_url === true ||
    proxy.hasRotateUrl === true,
  )
  for (const [key, value] of Object.entries(proxy)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (SECRET_KEY_NAMES.has(lower)) continue
    if (lower === 'rotate_url' || lower === 'rotateurl') continue
    out[key] = redactAny(value)
  }
  out.hasPassword = hasPassword
  out.hasRotateUrl = hasRotateUrl
  return out
}

/**
 * Redact a profile object returned from `fury-agent` IPC.
 */
export function redactProfile(profile) {
  if (!profile || typeof profile !== 'object') return null
  const out = {}
  for (const [key, value] of Object.entries(profile)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (SECRET_KEY_NAMES.has(lower)) continue
    if (lower === 'proxy' && value && typeof value === 'object') {
      out[key] = redactProxy(/** @type {Record<string, unknown>} */ (value))
      continue
    }
    out[key] = redactAny(value)
  }
  return out
}

/**
 * Deeply scrub secret keys and URL credentials from arbitrary payloads.
 */
export function redactAny(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return redactUrlCredentials(value)
  if (typeof value === 'number' || typeof value === 'boolean') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAny(item))
  }
  if (typeof value === 'object') {
    const rec = /** @type {Record<string, unknown>} */ (value)
    if (
      ('host' in rec || 'scheme' in rec || 'protocol' in rec || 'url' in rec || 'endpoint' in rec || 'server' in rec) &&
      ('password' in rec || 'rotate_url' in rec || 'rotateUrl' in rec || 'port' in rec)
    ) {
      return redactProxy(rec)
    }
    const out = {}
    for (const [key, v] of Object.entries(rec)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      const lower = key.toLowerCase()
      if (SECRET_KEY_NAMES.has(lower)) continue
      if (lower === 'rotate_url' || lower === 'rotateurl') {
        out.hasRotateUrl = typeof v === 'string' && v.length > 0
        continue
      }
      out[key] = redactAny(v)
    }
    return out
  }
  return String(value)
}

/**
 * Scrub a single log or error line of Bearer tokens, inline URL credentials,
 * and key/secret/rotate_url parameters.
 */
export function redactLogLine(line) {
  if (typeof line !== 'string') return ''
  return redactUrlCredentials(line)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(
      /((?:password|passwd|passcode|device_passcode|token|access_token|refresh_token|session_token|lock_token|challenge_token|secret|profile_key|cookie_key|org_key|private_key|rotate_url|ork|dek)\s*[:=]\s*["']?)[^\s"',}]+/gi,
      '$1[REDACTED]',
    )
}

/**
 * Guard serialized outbound JSON text or object against accidental secret emission.
 */
export function containsLeakedSecret(input) {
  if (input === null || input === undefined) return false
  if (typeof input === 'string') return SECRET_VALUE_PATTERN.test(maskBenignSignedPublicMediaUrls(input))
  try {
    return SECRET_VALUE_PATTERN.test(maskBenignSignedPublicMediaUrls(JSON.stringify(input) || ''))
  } catch {
    return SECRET_VALUE_PATTERN.test(maskBenignSignedPublicMediaUrls(String(input)))
  }
}
