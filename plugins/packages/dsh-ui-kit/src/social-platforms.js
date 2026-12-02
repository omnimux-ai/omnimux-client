/**
 * Canonical social platform identifiers and display metadata shared across
 * accounts, publish, analytics, and hub plugins. Pure JS (zero DOM/Node I/O).
 */

export const CANONICAL_PLATFORMS = Object.freeze([
  'tiktok',
  'instagram',
  'youtube',
  'x',
  'facebook',
])

const PLATFORM_ALIASES = Object.freeze({
  twitter: 'x',
  wechat_channels: 'wechat-channels',
  wechat_video: 'wechat-channels',
})

const NEUTRAL_COLOR = 'var(--dsw-alias-label-secondary)'

/** @typedef {'solid' | 'accent'} PlatformTone */
/** @typedef {{ id: string, label: string, color: string, tone: PlatformTone }} PlatformMeta */

/**
 * Brand colors follow the documented third-party platform exception (UI03).
 * No undefined `--dsw-platform-*` CSS variables are emitted here.
 * @type {Readonly<Record<string, PlatformMeta>>}
 */
export const PLATFORM_BRAND_META = Object.freeze({
  tiktok: Object.freeze({ id: 'tiktok', label: 'TikTok', color: '#2C2C2A', tone: 'solid' }), // exempt-ui03 官方品牌色
  instagram: Object.freeze({ id: 'instagram', label: 'Instagram', color: '#E1306C', tone: 'accent' }), // exempt-ui03 官方品牌色
  youtube: Object.freeze({ id: 'youtube', label: 'YouTube', color: '#FF0000', tone: 'accent' }), // exempt-ui03 官方品牌色
  x: Object.freeze({ id: 'x', label: 'X', color: '#2C2C2A', tone: 'solid' }), // exempt-ui03 官方品牌色
  facebook: Object.freeze({ id: 'facebook', label: 'Facebook', color: '#1877F2', tone: 'accent' }), // exempt-ui03 官方品牌色
})

/**
 * Normalize historical/external platform aliases into canonical client IDs
 * (`twitter` -> `x`, `wechat_channels`/`wechat_video` -> `wechat-channels`).
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizePlatformId(raw) {
  if (typeof raw !== 'string') return ''
  const key = raw.trim().toLowerCase()
  if (!key) return ''
  return PLATFORM_ALIASES[key] ?? key
}

/**
 * Convert a canonical platform ID into the analytics gateway wire ID
 * (Zernio analytics endpoints still expect `twitter` instead of `x`).
 * @param {unknown} platform
 * @returns {string}
 */
export function toAnalyticsPlatformId(platform) {
  const canonical = normalizePlatformId(platform)
  return canonical === 'x' ? 'twitter' : canonical
}

/**
 * Look up platform visual metadata after alias normalization.
 * Unknown platforms return a safe neutral accent metadata entry.
 * @param {unknown} platform
 * @returns {PlatformMeta}
 */
export function getPlatformMeta(platform) {
  const id = normalizePlatformId(platform)
  return PLATFORM_BRAND_META[id] ?? {
    id: id || 'unknown',
    label: id ? id.toUpperCase() : 'Unknown',
    color: NEUTRAL_COLOR,
    tone: 'accent',
  }
}
