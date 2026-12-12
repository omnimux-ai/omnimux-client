/**
 * Download-target policy shared by the metadata extractor and the media
 * downloader.
 *
 * An imported social post is attacker-influenced input: the resolved `video_url`
 * comes from a third-party envelope, so a naive `fetch(url)` would let a crafted
 * payload point the downloader at the cloud metadata service, a loopback port, or
 * a local-network host.
 *
 * Two layers are exported, because the two call sites need different strength:
 *
 * - `isPublicHttpUrl` — protocol plus non-private *literal* host. Used by the
 *   structural extractor, which walks envelope fields that legitimately point at
 *   extension-less CDN streams (`play_addr.url_list`, `video_versions[]`,
 *   `variants[]`, `formats[]`). Applying a downloadability rule there would drop
 *   real TikTok/Instagram streams, so only the private-target refusal applies.
 * - `isDownloadableHttpUrl` / `assertDownloadableUrl` — the stricter gate for the
 *   flat direct-link fields and, above all, for the download entry point, where a
 *   hostname is also resolved and every answer is classified before a socket is
 *   opened.
 *
 * A literal hostname check alone is not enough: `localtest.me`, `127.0.0.1.nip.io`
 * and `instance-data` are ordinary public DNS names that resolve into loopback or
 * the metadata service (wildcard-DNS / rebinding bypass). `assertDownloadableUrl`
 * therefore also resolves the host and refuses a non-public answer.
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import {
  REDIRECT_STATUSES,
  isBlockedIp,
  isPrivateHostname as isPrivateHostCore,
  isSyntheticProxyIpv4,
} from '../lib/host-kit.js'

/** Only these protocols may be downloaded from. `file:`, `data:` and `ftp:` never are. */
const DOWNLOADABLE_PROTOCOLS = new Set(['http:', 'https:'])

/** Resolver shape `assertPublicResolvedHost` needs (a `dns.lookup` subset). */
const defaultResolver = dnsLookup

export { isSyntheticProxyIpv4 }

/**
 * Classify one address as non-public: loopback, private, link-local, unspecified,
 * CGNAT, IPv6 unique-local and IPv6 link-local are all refused.
 * @param {unknown} address
 * @returns {boolean} true when the address must not be connected to
 */
export function isPrivateAddress(address) {
  return isBlockedIp(address)
}

/**
 * Whether a hostname can only be reached from the local machine or a private
 * network, judged from the literal text alone. IPv6 literals are refused
 * wholesale: the URL parser keeps them bracketed, and the download paths in this
 * plugin are IPv4/CDN only.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isPrivateHostname(hostname) {
  return isPrivateHostCore(hostname, { allowPublicIpv6Literal: false })
}

/**
 * Lowercased hostname of a URL, or '' when it cannot be parsed.
 * @param {unknown} url
 * @returns {string}
 */
export function urlHostname(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Hostname without the IPv6 brackets, so it can be handed to a resolver.
 * @param {unknown} url
 * @returns {string}
 */
function resolverHostname(url) {
  return urlHostname(url).replace(/^\[|\]$/g, '')
}

/**
 * Whether a URL may be fetched at all: `http`/`https` on a host that is not a
 * private *literal*. This is the layer the structural extractor applies, so it
 * deliberately says nothing about the path or its extension.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isPublicHttpUrl(url) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return false
  }
  if (!DOWNLOADABLE_PROTOCOLS.has(parsed.protocol)) return false
  if (parsed.username || parsed.password) return false
  return !isPrivateHostname(parsed.hostname)
}

/**
 * Whether a URL may be downloaded from: `http`/`https` on a public host.
 * The literal-host layer of the policy; the resolved-address layer lives in
 * `assertDownloadableUrl`, which is the async download entry point.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isDownloadableHttpUrl(url) {
  return isPublicHttpUrl(url)
}

/**
 * Reviewed static media CDN host suffixes eligible for RFC 2544 fake-IP
 * (`198.18.0.0/15`) exemption during media downloads when a transparent TUN
 * proxy is active on the user's machine. Multi-tenant hosting suffixes are
 * deliberately excluded.
 */
export const REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES = Object.freeze([
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'ttcdn-us.com',
  'tiktokv.com',
  'tiktokv.us',
  'ibyteimg.com',
  'byteimg.com',
  'ibytedtos.com',
  'muscdn.com',
  'cdninstagram.com',
  'fbcdn.net',
  'twimg.com',
  'googlevideo.com',
  'ytimg.com',
  'ggpht.com',
  'douyinpic.com',
  'douyinvod.com',
  'douyincdn.com',
  'xhscdn.com',
  'omnimux.ai',
])

// `isSyntheticProxyIpv4` re-exported above from `@omnimux/host-kit`.

/**
 * Whether `hostname` belongs to the compiled-in allowlist of reviewed social
 * media static CDNs eligible for `198.18.0.0/15` proxy fake-IP resolution.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isReviewedSocialMediaCdnHost(hostname) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.trim().toLowerCase()
  if (!raw || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const host = raw.replace(/\.$/, '')
  if (!host || isIP(host) !== 0 || isPrivateHostname(host)) return false
  return REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

/**
 * Resolve a hostname and reject it when any answer is a non-public address.
 *
 * Every answer is inspected rather than just the first: a name that resolves to
 * one public and one loopback address must still be refused, because which answer
 * a connection uses is not under this code's control.
 *
 * A resolution failure (`ENOTFOUND`, `EAI_AGAIN`, a malformed name) is refused as
 * well. Fail-closed is the only safe reading here: this guard protects the cloud
 * metadata service and the loopback interface, and a name that will not resolve
 * is indistinguishable from one the resolver is deliberately refusing to answer
 * for. The download could not succeed either way, so nothing usable is lost —
 * only the error message changes, and it names the host that was refused.
 * @param {string} hostname
 * @param {{ resolver?: Function, allowSyntheticProxyForHostname?: (host: string) => boolean }} [deps]
 * @throws {Error} when the host does not resolve, or resolves to a non-public address
 * @returns {Promise<Array<{ address: string, family: 4 | 6 }>>}
 */
export async function assertPublicResolvedHost(hostname, deps = {}) {
  const host = typeof hostname === 'string' ? hostname.trim().toLowerCase() : ''
  if (!host) throw new Error('媒体下载地址为空')
  const allowCheck = typeof deps.allowSyntheticProxyForHostname === 'function'
    ? deps.allowSyntheticProxyForHostname
    : null
  const normalizedHost = host.replace(/\.+$/, '')
  const allowSyntheticProxy = Boolean(
    allowCheck
    && normalizedHost
    && isIP(normalizedHost) === 0
    && !isPrivateHostname(normalizedHost)
    && allowCheck(normalizedHost) === true,
  )
  const resolver = deps.resolver ?? defaultResolver
  let answers
  try {
    answers = await resolver(host, { all: true })
  } catch (err) {
    const reason = err && err.code ? err.code : (err && err.message) || 'unknown error'
    throw new Error(`拒绝下载无法解析的主机 (${host}): ${reason}`)
  }
  const addresses = Array.isArray(answers) ? answers : []
  if (addresses.length === 0) {
    throw new Error(`拒绝下载无法解析的主机 (${host}): 解析结果为空`)
  }
  const validated = []
  for (const answer of addresses) {
    const rawAddress = typeof answer === 'string' ? answer : answer && answer.address
    const rawFamily = typeof answer === 'object' && answer !== null && 'family' in answer ? answer.family : undefined
    const clean = typeof rawAddress === 'string' ? rawAddress.trim().replace(/^\[|\]$/g, '').split('%')[0] : ''
    if (!clean) {
      throw new Error(`拒绝下载本机/内网地址 (${host} → ${String(rawAddress)})，仅允许公网 http(s) 直链`)
    }
    const family = isIP(clean)
    if ((family !== 4 && family !== 6) || (rawFamily !== undefined && rawFamily !== family)) {
      throw new Error(`拒绝下载非法解析地址 (${host} → ${String(rawAddress)})`)
    }
    const allowedSynthetic = allowSyntheticProxy
      && family === 4
      && typeof rawAddress === 'string'
      && isSyntheticProxyIpv4(rawAddress)
    if (isPrivateAddress(clean) && !allowedSynthetic) {
      throw new Error(`拒绝下载本机/内网地址 (${host} → ${String(rawAddress)})，仅允许公网 http(s) 直链`)
    }
    validated.push({ address: clean, family })
  }
  return validated
}

/**
 * Guard used right before a download is started, and again for every redirect
 * hop. Applies both layers: the literal host must be public http(s), and the host
 * must resolve only to public addresses (or `198.18.0.0/15` proxy fake-IPs when
 * `deps.allowSyntheticProxyForHostname` approves a non-IP public host). Returns
 * validated resolved IP records so callers can pin socket connect to the exact
 * checked addresses.
 * @param {unknown} url
 * @param {{ resolver?: Function, allowSyntheticProxyForHostname?: (host: string) => boolean }} [deps]
 * @throws {Error} when the target is not a public http(s) URL
 * @returns {Promise<Array<{ address: string, family: 4 | 6 }>>}
 */
export async function assertDownloadableUrl(url, deps = {}) {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) throw new Error('媒体下载地址为空')
  if (!isDownloadableHttpUrl(raw)) {
    const host = urlHostname(raw)
    throw new Error(
      host
        ? `拒绝下载本机/内网地址 (${host})，仅允许公网 http(s) 直链`
        : `拒绝下载非 http(s) 的媒体地址: ${raw}`,
    )
  }
  return assertPublicResolvedHost(resolverHostname(raw), deps)
}

/**
 * @param {unknown} status
 * @returns {boolean}
 */
export function isRedirectStatus(status) {
  return REDIRECT_STATUSES.has(Number(status))
}

/**
 * Resolve a redirect `Location` against the URL it came from.
 * @param {unknown} location
 * @param {string} baseUrl
 * @returns {string} absolute target, or '' when the header is unusable
 */
export function resolveRedirectUrl(location, baseUrl) {
  const raw = typeof location === 'string' ? location.trim() : ''
  if (!raw) return ''
  try {
    return new URL(raw, baseUrl).toString()
  } catch {
    return ''
  }
}
