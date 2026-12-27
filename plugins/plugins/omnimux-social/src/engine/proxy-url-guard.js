import {
  isAllowedPublicPort,
  isAlternativeNumericIpv4,
  isPrivateHostname,
  normalizeHostname,
  resolvePublicHost,
} from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f\s]/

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
 * Async DNS-verified SSRF validation before invoking `proxies.rotate`.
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
