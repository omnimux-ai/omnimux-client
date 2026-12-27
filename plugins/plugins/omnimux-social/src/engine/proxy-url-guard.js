import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import {
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isBlockedIp,
  isPrivateHostname,
  normalizeHostname,
  resolvePublicHost,
} from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f\s]/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

/**
 * Synchronous syntax-level SSRF validation for proxy action URLs (`rotate_url`, HTTP `checker_url`).
 * Rejects non-HTTP(S) schemes, whitespace/control chars, loopback/private/CGNAT/reserved literals,
 * alternative numeric IPv4 forms, non-dotted/internal hostnames, and non-standard ports.
 */
export function assertSafeProxyActionUrlSyntax(rawUrl, { label = 'rotate_url' } = {}) {
  const value = String(rawUrl ?? '').trim()
  if (!value) {
    throw new SocialError('insecure-endpoint', `${label} must not be empty`)
  }
  if (CONTROL_CHAR_RE.test(value) || value.includes('|')) {
    throw new SocialError('insecure-endpoint', `${label} must not contain whitespace, pipe delimiters, or control characters`)
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new SocialError('insecure-endpoint', `${label} is not a valid URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SocialError('insecure-endpoint', `${label} must use http:// or https://`)
  }
  if (parsed.username || parsed.password) {
    throw new SocialError('insecure-endpoint', `${label} must not embed URL credentials`)
  }
  const hostname = normalizeHostname(parsed.hostname)
  if (!hostname) {
    throw new SocialError('insecure-endpoint', `${label} is missing hostname`)
  }
  const isSingleLabelHost = !hostname.includes('.') && !hostname.includes(':')
  if (isSingleLabelHost || isAlternativeNumericIpv4(hostname) || isPrivateHostname(hostname, { allowPublicIpv6Literal: true })) {
    throw new SocialError('insecure-endpoint', `${label} targets a blocked private or loopback host`)
  }
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80)
  if (!isAllowedPublicPort(parsed.protocol, port)) {
    throw new SocialError('insecure-endpoint', `${label} uses a disallowed non-standard port`)
  }
  return parsed
}

/**
 * Async DNS-verified SSRF validation before invoking `proxies.rotate` or warmup URL navigation.
 * Uses host-kit `resolvePublicHost` with standard ports enforced and synthetic proxy IPs disallowed.
 */
export async function assertSafeProxyActionUrlResolved(rawUrl, { label = 'rotate_url', lookup } = {}) {
  const parsed = assertSafeProxyActionUrlSyntax(rawUrl, { label })
  try {
    const resolved = await resolvePublicHost(parsed.toString(), {
      allowHttp: true,
      enforceStandardPort: true,
      requireDotInHostname: true,
      allowSyntheticProxy: false,
      ...(typeof lookup === 'function' ? { lookup } : {}),
    })
    return resolved
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new SocialError('insecure-endpoint', `${label} blocked by SSRF policy: ${reason}`)
  }
}

/**
 * Validate a host/port target before invoking credential-free `proxies.sniff`.
 * Blocks RFC1918/CGNAT/link-local/metadata/multicast/internal hosts and DNS rebinding.
 * Literal loopback (`127.0.0.1`, `::1`, `localhost`) is permitted ONLY when
 * `allowLocalLoopback === true` AND `port >= 1024`.
 */
export async function assertSafeProxySniffTarget({ host, port, allowLocalLoopback = false, lookup } = {}) {
  const rawHost = String(host ?? '').trim()
  if (!rawHost || CONTROL_CHAR_RE.test(rawHost) || rawHost.includes('|') || rawHost.includes('/')) {
    throw new SocialError('insecure-endpoint', 'Proxy sniff host is missing or contains forbidden characters')
  }
  const rawPortStr = typeof port === 'number' && Number.isInteger(port) ? String(port) : String(port ?? '').trim()
  if (!/^\d+$/.test(rawPortStr)) {
    throw new SocialError('invalid-input', 'Proxy sniff port must be an integer between 1 and 65535')
  }
  const portNum = Number(rawPortStr)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new SocialError('invalid-input', 'Proxy sniff port must be an integer between 1 and 65535')
  }

  const stripped = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (stripped.includes(':') && isIP(stripped) === 0) {
    throw new SocialError('insecure-endpoint', 'Proxy sniff host must not embed ports or non-IP colons')
  }
  const normalized = normalizeHostname(stripped)
  if (!normalized) {
    throw new SocialError('insecure-endpoint', 'Proxy sniff host is empty')
  }

  const isLoopback = LOOPBACK_HOSTS.has(normalized)
  if (isLoopback) {
    if (allowLocalLoopback !== true) {
      throw new SocialError('insecure-endpoint', 'Sniffing loopback proxy hosts requires explicit UI opt-in')
    }
    if (portNum < 1024) {
      throw new SocialError('insecure-endpoint', 'Loopback proxy sniffing is restricted to unprivileged ports (>= 1024)')
    }
    return { host: normalized, port: portNum, localLoopback: true }
  }

  const isSingleLabelHost = !normalized.includes('.') && !normalized.includes(':')
  if (isSingleLabelHost || isAlternativeNumericIpv4(normalized) || isPrivateHostname(normalized, { allowPublicIpv6Literal: true })) {
    throw new SocialError('insecure-endpoint', 'Proxy sniff target is a blocked private, loopback, or reserved host')
  }

  if (isIP(normalized) === 0) {
    const resolveFn = typeof lookup === 'function' ? lookup : (hostname, opts) => dnsLookup(hostname, opts)
    let records
    try {
      const raw = await resolveFn(normalized, { all: true, verbatim: true })
      records = Array.isArray(raw) ? raw : (raw ? [raw] : [])
    } catch (err) {
      throw new SocialError('insecure-endpoint', `Proxy sniff DNS lookup failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (records.length === 0) {
      throw new SocialError('insecure-endpoint', 'Proxy sniff DNS lookup returned no addresses')
    }
    for (const rec of records) {
      const addr = typeof rec === 'string' ? rec : rec?.address
      const cleanAddr = normalizeHostname(String(addr || ''))
      if (!cleanAddr || isBlockedIp(cleanAddr)) {
        throw new SocialError('insecure-endpoint', `Proxy sniff host resolved to a blocked address (${addr || 'empty'})`)
      }
    }
  }

  return { host: normalized, port: portNum, localLoopback: false }
}

/**
 * Validate and deduplicate warmup/farm target URLs against strict public HTTP(S) SSRF rules.
 */
export async function assertSafeWarmupUrls(urls, { maxUrls = 20, lookup } = {}) {
  if (!Array.isArray(urls) || urls.length === 0) {
    throw new SocialError('invalid-input', 'At least one warmup URL is required')
  }
  if (urls.length > maxUrls) {
    throw new SocialError('invalid-input', `Warmup URL count exceeds maximum of ${maxUrls}`)
  }
  const deduped = []
  const seen = new Set()
  for (const raw of urls) {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) continue
    await assertSafeProxyActionUrlResolved(trimmed, { label: 'warmup_url', lookup })
    const normalized = new URL(trimmed).toString()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      deduped.push(normalized)
    }
  }
  if (deduped.length === 0) {
    throw new SocialError('invalid-input', 'At least one valid public HTTP(S) warmup URL is required')
  }
  if (deduped.length > maxUrls) {
    throw new SocialError('invalid-input', `Warmup URL count exceeds maximum of ${maxUrls}`)
  }
  return deduped
}
