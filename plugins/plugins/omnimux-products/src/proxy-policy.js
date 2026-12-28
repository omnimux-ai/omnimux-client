/**
 * Zero-dependency proxy and domain eligibility rules for user-initiated
 * read-only product link imports.
 */
import { isIP } from 'node:net'
import { isAllowedPublicPort, isPrivateHost, normalizeHostname } from './public-host.js'

export const EXTRA_INTERNAL_HOST_SUFFIXES = Object.freeze([
  '.lan',
  '.corp',
  '.intranet',
  '.localnet',
  '.private',
  '.home',
  '.arpa',
])

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const SOCKS_SCHEME_RE = /^socks(?:4|4a|5|5h)?:$/i
const LOOPBACK_IPV4_RE = /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

/**
 * Only non-IP multi-label public domains are eligible for HTTPS Fake-IP or
 * upstream HTTP(S) proxy forwarding.
 *
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isPublicDomainForProxy(hostname) {
  const host = normalizeHostname(hostname)
  if (!host || host.length > 253) return false
  if (isIP(host) !== 0) return false
  if (isPrivateHost(host)) return false
  if (!host.includes('.')) return false
  if (EXTRA_INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false
  const labels = host.split('.')
  if (labels.length < 2) return false
  if (!labels.every((label) => DNS_LABEL_RE.test(label))) return false
  const tld = labels[labels.length - 1]
  return /[a-z]/i.test(tld)
}

/**
 * Controlled Fake-IP exemption applies only to encrypted HTTPS/WSS requests
 * targeting non-IP multi-label public domains.
 *
 * @param {unknown} protocol
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isHttpsSyntheticProxyAllowed(protocol, hostname) {
  const scheme = String(protocol ?? '').toLowerCase()
  return (scheme === 'https:' || scheme === 'wss:') && isPublicDomainForProxy(hostname)
}

/**
 * Check whether an env-lookup value matches a loopback host (always bypassed).
 *
 * @param {string} host
 * @returns {boolean}
 */
function isLoopbackBypassHost(host) {
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true
  return LOOPBACK_IPV4_RE.test(host)
}

/**
 * Read a lowercase env key first, falling back to uppercase only when the
 * lowercase value is absent or blank (matching `@deepseek-ai/dsh-http-proxy`).
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} lowerName
 * @returns {string | undefined}
 */
function readEnvPair(env, lowerName) {
  const upperName = lowerName.toUpperCase()
  const lower = typeof env[lowerName] === 'string' ? env[lowerName].trim() : ''
  if (lower) return lower
  const upper = typeof env[upperName] === 'string' ? env[upperName].trim() : ''
  return upper || undefined
}

/**
 * Split one `no_proxy` entry into host and optional port while preserving IPv6 literals.
 *
 * @param {string} entry
 * @returns {{ host: string, port?: string }}
 */
function splitNoProxyEntry(entry) {
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']')
    if (close !== -1) {
      const host = normalizeHostname(entry.slice(1, close))
      const rest = entry.slice(close + 1)
      return rest.startsWith(':') ? { host, port: rest.slice(1) } : { host }
    }
  }
  const colon = entry.indexOf(':')
  if (colon !== -1 && entry.indexOf(':', colon + 1) === -1) {
    return { host: normalizeHostname(entry.slice(0, colon)), port: entry.slice(colon + 1) }
  }
  return { host: normalizeHostname(entry) }
}

/**
 * Return `true` when `hostname:port` must bypass the configured HTTP(S) proxy.
 * Loopback and private hosts always bypass.
 *
 * @param {unknown} hostname
 * @param {unknown} port
 * @param {unknown} noProxyRaw
 * @returns {boolean}
 */
export function matchesNoProxy(hostname, port, noProxyRaw) {
  const host = normalizeHostname(hostname)
  if (isLoopbackBypassHost(host) || isPrivateHost(host)) return true
  if (typeof noProxyRaw !== 'string' || !noProxyRaw.trim()) return false
  const effectivePort = String(port ?? '').trim()
  const entries = noProxyRaw.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean)
  for (const rawEntry of entries) {
    if (rawEntry === '*') return true
    const { host: rawPattern, port: entryPort } = splitNoProxyEntry(rawEntry)
    if (!rawPattern) continue
    if (entryPort && effectivePort && entryPort !== effectivePort) continue
    if (entryPort && !effectivePort) continue
    const suffix = rawPattern.startsWith('*.')
      ? rawPattern.slice(1)
      : (rawPattern.startsWith('.') ? rawPattern : '')
    if (suffix) {
      const bare = suffix.slice(1)
      if (host === bare || host.endsWith(suffix)) return true
    } else if (host === rawPattern) {
      return true
    }
  }
  return false
}

/**
 * Validate one candidate proxy URL string. Only `http:` and `https:` proxy URLs
 * are accepted; SOCKS slots are explicitly rejected so callers do not fall back
 * across schemes.
 *
 * @param {string | undefined} raw
 * @returns {{ kind: 'absent' } | { kind: 'accepted', url: URL, proxyAuthorization: string | null } | { kind: 'unsupported', reason: 'socks' | 'invalid' }}
 */
function parseProxyCandidate(raw) {
  if (!raw) return { kind: 'absent' }
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return { kind: 'unsupported', reason: 'invalid' }
  }
  if (SOCKS_SCHEME_RE.test(parsed.protocol)) {
    return { kind: 'unsupported', reason: 'socks' }
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    return { kind: 'unsupported', reason: 'invalid' }
  }
  let proxyAuthorization = null
  if (parsed.username || parsed.password) {
    try {
      const user = decodeURIComponent(parsed.username)
      const pass = decodeURIComponent(parsed.password)
      proxyAuthorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
    } catch {
      return { kind: 'unsupported', reason: 'invalid' }
    }
  }
  return { kind: 'accepted', url: parsed, proxyAuthorization }
}

/**
 * Resolve the upstream HTTP(S) proxy for a validated target URL using the
 * host-published environment variables.
 *
 * @param {URL | string} targetInput
 * @param {Record<string, string | undefined> | null | undefined} env
 * @returns {{ kind: 'direct' } | { kind: 'proxy', url: URL, proxyAuthorization: string | null } | { kind: 'unsupported', reason: 'socks' | 'invalid' }}
 */
export function resolveEnvProxyForUrl(targetInput, env) {
  if (!env || typeof env !== 'object') return { kind: 'direct' }
  let target
  try {
    target = targetInput instanceof URL ? targetInput : new URL(String(targetInput))
  } catch {
    return { kind: 'direct' }
  }
  const scheme = target.protocol.toLowerCase()
  const lookupScheme = scheme === 'wss:' ? 'https:' : (scheme === 'ws:' ? 'http:' : scheme)
  if (lookupScheme !== 'http:' && lookupScheme !== 'https:') return { kind: 'direct' }
  if (target.username || target.password) return { kind: 'direct' }
  if (!isAllowedPublicPort(lookupScheme, target.port)) return { kind: 'direct' }
  if (isPrivateHost(target.hostname)) return { kind: 'direct' }
  const normalizedTarget = normalizeHostname(target.hostname)
  if (isIP(normalizedTarget) === 0 && !isPublicDomainForProxy(normalizedTarget)) {
    return { kind: 'direct' }
  }
  const effectivePort = target.port || (lookupScheme === 'https:' ? '443' : '80')
  const noProxy = readEnvPair(env, 'no_proxy')
  if (matchesNoProxy(normalizedTarget, effectivePort, noProxy)) {
    return { kind: 'direct' }
  }

  const allProxy = parseProxyCandidate(readEnvPair(env, 'all_proxy'))
  if (lookupScheme === 'https:') {
    const httpsOwn = parseProxyCandidate(readEnvPair(env, 'https_proxy'))
    if (httpsOwn.kind === 'accepted') return { kind: 'proxy', url: httpsOwn.url, proxyAuthorization: httpsOwn.proxyAuthorization }
    if (httpsOwn.kind === 'unsupported') return httpsOwn
    const httpFallback = parseProxyCandidate(readEnvPair(env, 'http_proxy'))
    if (httpFallback.kind === 'accepted') return { kind: 'proxy', url: httpFallback.url, proxyAuthorization: httpFallback.proxyAuthorization }
    if (httpFallback.kind === 'unsupported') return httpFallback
    if (allProxy.kind === 'accepted') return { kind: 'proxy', url: allProxy.url, proxyAuthorization: allProxy.proxyAuthorization }
    if (allProxy.kind === 'unsupported') return allProxy
    return { kind: 'direct' }
  }

  const httpOwn = parseProxyCandidate(readEnvPair(env, 'http_proxy'))
  if (httpOwn.kind === 'accepted') return { kind: 'proxy', url: httpOwn.url, proxyAuthorization: httpOwn.proxyAuthorization }
  if (httpOwn.kind === 'unsupported') return httpOwn
  if (allProxy.kind === 'accepted') return { kind: 'proxy', url: allProxy.url, proxyAuthorization: allProxy.proxyAuthorization }
  if (allProxy.kind === 'unsupported') return allProxy
  return { kind: 'direct' }
}
