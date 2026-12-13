/**
 * Reviewed social-media CDN allowlists (RFC 2544 fake-IP exemption) and
 * TikTok Shop product URL/ID/region parsers shared across Node Host plugins.
 */
import { isIP } from 'node:net'
import { isPrivateHostname, normalizeHostname } from './ssrf.js'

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

/**
 * Compiled-in official TikTok Shop static media CDN hosts, a strict subset of
 * `REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES` eligible for RFC 2544 fake-IP exemption.
 */
export const TIKTOK_SHOP_CDN_SUFFIXES = Object.freeze([
  'ttcdn-us.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'ibyteimg.com',
  'byteimg.com',
  'ibytedtos.com',
])

const SHOP_HOST_RE = /(?:^|\.)shop\.tiktok\.com$/i
const SHOP_PRODUCT_PATH_RE = /\/(?:pdp|product)(?:\/[^/?#]+)?\/(\d{5,})/i

function matchesReviewedCdnSuffixes(hostname, suffixes) {
  if (typeof hostname !== 'string') return false
  const raw = hostname.trim().toLowerCase()
  if (!raw || /[\[\]%]/.test(raw) || raw.startsWith('.') || raw.includes('..') || /\.{2,}$/.test(raw)) return false
  const host = normalizeHostname(raw)
  if (!host || isIP(host) !== 0 || isPrivateHostname(host, { allowPublicIpv6Literal: true })) {
    return false
  }
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

/**
 * Whether `hostname` belongs to the compiled-in allowlist of reviewed social
 * media static CDNs eligible for `198.18.0.0/15` proxy fake-IP resolution.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isReviewedSocialMediaCdnHost(hostname) {
  return matchesReviewedCdnSuffixes(hostname, REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES)
}

/**
 * Whether `hostname` belongs to the compiled-in official TikTok Shop static
 * media CDN allowlist.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isTikTokShopCdnHost(hostname) {
  return matchesReviewedCdnSuffixes(hostname, TIKTOK_SHOP_CDN_SUFFIXES)
}

/**
 * Whether `url` targets a TikTok Shop PDP or product view URL.
 * @param {unknown} url
 * @returns {boolean}
 */
export function isTikTokShopProductUrl(url) {
  const raw = String(url ?? '').trim()
  if (!raw) return false
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`)
    if (!SHOP_HOST_RE.test(parsed.hostname)) return false
    return SHOP_PRODUCT_PATH_RE.test(parsed.pathname) || /\/view\/product\//i.test(parsed.pathname)
  } catch {
    return SHOP_HOST_RE.test(raw) && SHOP_PRODUCT_PATH_RE.test(raw)
  }
}

/**
 * Extract numeric TikTok Shop product ID from a PDP/view URL (including slugged
 * `/pdp/<slug>/<id>`) or a bare numeric product ID.
 * @param {unknown} value
 * @returns {string}
 */
export function extractTikTokShopProductId(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^\d{5,}$/.test(raw)) return raw
  const match = raw.match(SHOP_PRODUCT_PATH_RE)
  return match?.[1] || ''
}

/**
 * Extract uppercase 2-letter region code from a TikTok Shop URL (`?region=`
 * query param or `/<region>/(pdp|view)/...` path segment).
 * @param {unknown} value
 * @returns {string}
 */
export function extractTikTokShopRegion(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`)
    const q = parsed.searchParams.get('region')
    if (q && /^[a-zA-Z]{2}$/.test(q)) return q.toUpperCase()
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts[0] && /^[a-z]{2}$/i.test(parts[0]) && (parts[1] === 'pdp' || parts[1] === 'view')) {
      return parts[0].toUpperCase()
    }
  } catch {
    const qMatch = raw.match(/[?&]region=([a-zA-Z]{2})\b/)
    if (qMatch) return qMatch[1].toUpperCase()
    const pMatch = raw.match(/shop\.tiktok\.com\/([a-z]{2})\//i)
    if (pMatch) return pMatch[1].toUpperCase()
  }
  return ''
}
