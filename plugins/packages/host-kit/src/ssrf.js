/**
 * Fail-closed SSRF guard, IPv4/IPv6 CIDR classifiers, standard port validation,
 * and DNS-pinned lookup utilities for Node Host runtimes.
 */
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export const BLOCKED_HOSTNAMES = Object.freeze([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'instance-data',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  '0.0.0.0',
])
const BLOCKED_HOSTNAME_SET = new Set(BLOCKED_HOSTNAMES)

export const BLOCKED_HOST_SUFFIXES = Object.freeze([
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
])

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export const ALLOWED_PUBLIC_PORTS = Object.freeze({
  'http:': 80,
  'https:': 443,
  'ws:': 80,
  'wss:': 443,
})

function hostKitError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}

/**
 * Canonical form of a hostname: trimmed, lowercased, brackets & zone ID removed,
 * and trailing DNS root dots stripped.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeHostname(raw) {
  let host = String(raw ?? '').trim().toLowerCase()
  host = host.replace(/^\[/, '').replace(/\]$/, '')
  const zoneIdx = host.indexOf('%')
  if (zoneIdx >= 0) host = host.slice(0, zoneIdx)
  while (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

/**
 * Expand an IPv6 literal (including trailing dotted-quad IPv4) into eight 16-bit
 * integer words. Returns `null` when malformed (fail-closed).
 * @param {unknown} raw
 * @returns {number[] | null}
 */
export function expandIpv6Words(raw) {
  let text = normalizeHostname(raw)
  if (!text || !text.includes(':')) return null
  const lastColon = text.lastIndexOf(':')
  const tail = lastColon >= 0 ? text.slice(lastColon + 1) : ''
  if (tail.includes('.')) {
    const octets = tail.split('.').map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parseSide = (side) => {
    if (!side) return []
    const out = []
    for (const token of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null
      out.push(Number.parseInt(token, 16))
    }
    return out
  }
  if (halves.length === 1) {
    const words = parseSide(halves[0])
    return words && words.length === 8 ? words : null
  }
  const left = parseSide(halves[0])
  const right = parseSide(halves[1])
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  return missing >= 1 ? [...left, ...new Array(missing).fill(0), ...right] : null
}

/**
 * Parse a 1–4 part decimal, hex, or octal IPv4 literal into bytes plus whether
 * it uses strict canonical dotted-quad notation.
 * @param {string} host
 * @returns {{ bytes: number[], canonical: boolean } | null}
 */
export function parseNumericIpv4(host) {
  if (typeof host !== 'string' || !host) return null
  const parts = host.split('.')
  if (parts.length > 4) return null
  const numbers = []
  for (const part of parts) {
    if (/^0[xX][0-9a-fA-F]+$/.test(part)) {
      numbers.push(Number.parseInt(part.slice(2), 16))
      continue
    }
    if (/^0[0-7]+$/.test(part)) {
      numbers.push(Number.parseInt(part.slice(1), 8))
      continue
    }
    if (/^\d+$/.test(part)) {
      numbers.push(Number.parseInt(part, 10))
      continue
    }
    return null
  }
  if (numbers.length === 0 || numbers.some((value) => !Number.isFinite(value) || value < 0)) return null
  const last = Number(numbers.pop())
  const byteCount = 4 - numbers.length
  if (numbers.some((value) => value > 255)) return null
  if (last >= 2 ** (8 * byteCount)) return null
  const bytes = [...numbers]
  for (let shift = byteCount - 1; shift >= 0; shift -= 1) bytes.push((last >> (8 * shift)) & 0xff)
  const canonical = parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && !/^0\d/.test(part))
  return { bytes, canonical }
}

/**
 * Detect non-canonical numeric IPv4 encodings (integer, hex, octal, short forms).
 * @param {unknown} host
 * @returns {boolean}
 */
export function isAlternativeNumericIpv4(host) {
  if (typeof host !== 'string') return false
  const parsed = parseNumericIpv4(host)
  return parsed !== null && !parsed.canonical
}

/**
 * Classify 4 IPv4 octets as private, loopback, link-local, CGNAT, documentation,
 * benchmark, multicast, or reserved.
 * @param {number[]} bytes
 * @returns {boolean}
 */
export function isBlockedIpv4Bytes(bytes) {
  if (!Array.isArray(bytes) || bytes.length !== 4) return true
  const [a, b, c] = bytes
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  return a >= 224
}

/**
 * @param {unknown} ip
 * @returns {boolean}
 */
export function isBlockedIpv4(ip) {
  const parsed = typeof ip === 'string' ? parseNumericIpv4(ip.trim()) : null
  if (!parsed || !parsed.canonical) return true
  return isBlockedIpv4Bytes(parsed.bytes)
}

/**
 * Fail-closed IPv6 address classifier: permits only global unicast `2000::/3`
 * (excluding IETF protocol assignments `2001::/23`, documentation `2001:db8::/32`
 * & `3fff::/20`, and 6to4 `2002::/16`) plus public IPv4 inside `::ffff:0:0/96`.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isBlockedIpv6(raw) {
  const words = expandIpv6Words(raw)
  if (!words) return true
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words
  const zeroPrefix = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0
  if (zeroPrefix && w5 === 0xffff) {
    return isBlockedIpv4Bytes([(w6 >> 8) & 0xff, w6 & 0xff, (w7 >> 8) & 0xff, w7 & 0xff])
  }
  if ((w0 & 0xe000) !== 0x2000) return true
  if (w0 === 0x2001 && w1 < 0x0200) return true
  if (w0 === 0x2001 && w1 === 0x0db8) return true
  if (w0 === 0x2002) return true
  if (w0 === 0x3fff && w1 < 0x1000) return true
  return false
}

/**
 * Fail-closed IP address classifier for resolved DNS answers and IP literals.
 * @param {unknown} rawIp
 * @returns {boolean}
 */
export function isBlockedIp(rawIp) {
  const clean = normalizeHostname(rawIp)
  if (!clean) return true
  const version = isIP(clean)
  if (version === 4) return isBlockedIpv4(clean)
  if (version === 6) return isBlockedIpv6(clean)
  return true
}

/**
 * Strict RFC 2544 benchmark range (`198.18.0.0/15`) used by transparent TUN fake-IP
 * proxies. Matches only canonical dotted-quad IPv4 strings.
 * @param {unknown} address
 * @returns {boolean}
 */
export function isSyntheticProxyIpv4(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return false
  const parsed = parseNumericIpv4(address)
  if (!parsed || !parsed.canonical) return false
  const [a, b] = parsed.bytes
  return a === 198 && (b === 18 || b === 19)
}

/**
 * Classify whether a literal hostname is local, private, metadata, or otherwise
 * disallowed as an outbound SSRF target.
 * @param {unknown} hostname
 * @param {{ allowPublicIpv6Literal?: boolean }} [opts]
 * @returns {boolean}
 */
export function isPrivateHostname(hostname, opts = {}) {
  const raw = typeof hostname === 'string' ? hostname.trim().toLowerCase() : String(hostname ?? '').trim().toLowerCase()
  if (!raw || raw.includes('..') || raw.startsWith('.')) return true
  const allowPublicIpv6Literal = opts.allowPublicIpv6Literal !== false
  const host = normalizeHostname(raw)
  if (!host) return true
  if (BLOCKED_HOSTNAME_SET.has(host)) return true
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  if (raw.startsWith('[') || host.includes(':')) {
    if (!allowPublicIpv6Literal) return true
    return isBlockedIpv6(host)
  }
  const numeric = parseNumericIpv4(host)
  if (numeric) {
    if (!numeric.canonical) return true
    return isBlockedIpv4Bytes(numeric.bytes)
  }
  return false
}

/**
 * Permit only standard web ports matching the URL scheme. Empty/null port stands
 * for the scheme default port.
 * @param {unknown} protocol
 * @param {unknown} port
 * @returns {boolean}
 */
export function isAllowedPublicPort(protocol, port) {
  const scheme = String(protocol ?? '').toLowerCase()
  const expected = Object.hasOwn(ALLOWED_PUBLIC_PORTS, scheme) ? ALLOWED_PUBLIC_PORTS[scheme] : 0
  if (!expected) return false
  if (port === undefined || port === null || port === '') return true
  const raw = String(port).trim()
  if (!/^\d+$/.test(raw)) return false
  return Number.parseInt(raw, 10) === expected
}

/**
 * Permit only standard HTTP(S) ports (80 / 443) for CONNECT tunnels.
 * @param {unknown} port
 * @returns {boolean}
 */
export function isAllowedConnectPort(port) {
  const raw = typeof port === 'number' ? String(port) : String(port ?? '').trim()
  if (!/^\d+$/.test(raw)) return false
  const numeric = Number.parseInt(raw, 10)
  return numeric === 80 || numeric === 443
}

/**
 * Create a Node `http`/`https` `lookup` callback pinned to validated addresses,
 * preventing DNS rebinding between validation and socket connect.
 * @param {Array<{ address: string, family: number }>} addresses
 */
export function createPinnedLookup(addresses) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new TypeError('createPinnedLookup requires at least one resolved address')
  }
  return (_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb
    const all = typeof opts === 'object' && opts !== null && opts.all === true
    if (all) {
      callback(null, addresses.map((entry) => ({ address: entry.address, family: entry.family })))
    } else {
      callback(null, addresses[0].address, addresses[0].family)
    }
  }
}

/**
 * Validate a target HTTP(S) URL, resolve DNS if the host is a name, fail closed on
 * private/non-public addresses, and return `{ url, host, addresses }` for socket pinning.
 * @param {unknown} rawUrl
 * @param {{
 *   lookup?: typeof dnsLookup,
 *   allowPublicIpv6Literal?: boolean,
 *   requireDotInHostname?: boolean,
 *   enforceStandardPort?: boolean,
 *   allowSyntheticProxy?: boolean | ((host: string) => boolean),
 * }} [opts]
 */
export async function resolvePublicHost(rawUrl, opts = {}) {
  const raw = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!raw) throw hostKitError('invalid-url', 'target URL must not be empty')
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw hostKitError('invalid-url', `invalid URL: ${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw hostKitError('disallowed-protocol', `URL must use http(s): ${raw}`)
  }
  if (parsed.username || parsed.password) {
    throw hostKitError('credentials-not-allowed', 'URL must not contain embedded credentials')
  }
  if (opts.enforceStandardPort && !isAllowedPublicPort(parsed.protocol, parsed.port)) {
    throw hostKitError('disallowed-port', `disallowed port: ${parsed.port}`)
  }
  const allowPublicIpv6Literal = opts.allowPublicIpv6Literal !== false
  const rawHost = parsed.hostname.toLowerCase()
  const host = normalizeHostname(rawHost)
  if (!host || isPrivateHostname(rawHost, { allowPublicIpv6Literal })) {
    throw hostKitError('private-host', `host is not allowed: ${host}`, { host })
  }
  const literalVer = isIP(host)
  if (opts.requireDotInHostname && literalVer === 0 && !host.includes('.')) {
    throw hostKitError('private-host', `host is not a public domain: ${host}`, { host })
  }
  if (literalVer === 4 || literalVer === 6) {
    return { url: parsed, host, addresses: [{ address: host, family: literalVer }] }
  }
  const lookup = opts.lookup ?? dnsLookup
  let answers
  try {
    answers = await lookup(host, { all: true, verbatim: true })
  } catch (err) {
    throw hostKitError('dns-lookup-failed', `DNS lookup failed for ${host}`, { host, cause: err })
  }
  if (!Array.isArray(answers) || answers.length === 0) {
    throw hostKitError('dns-empty', `DNS returned no addresses for ${host}`, { host })
  }
  const allowProxy = typeof opts.allowSyntheticProxy === 'function'
    ? opts.allowSyntheticProxy(host) === true
    : opts.allowSyntheticProxy === true
  const addresses = []
  for (const entry of answers) {
    const rawAddress = typeof entry === 'string' ? entry : entry?.address
    const rawFamily = typeof entry === 'object' && entry !== null && 'family' in entry ? entry.family : undefined
    const clean = normalizeHostname(rawAddress)
    const family = isIP(clean)
    if (family !== 4 && family !== 6 || (rawFamily !== undefined && rawFamily !== family)) {
      throw hostKitError('non-public-ip', `resolved address is invalid IP for ${host}`, { host, address: String(rawAddress) })
    }
    const syntheticAllowed = allowProxy
      && family === 4
      && typeof rawAddress === 'string'
      && isSyntheticProxyIpv4(rawAddress)
    if (isBlockedIp(clean) && !syntheticAllowed) {
      throw hostKitError('non-public-ip', `host resolved to non-public IP: ${host} -> ${clean}`, { host, address: clean })
    }
    addresses.push({ address: clean, family })
  }
  return { url: parsed, host, addresses }
}
