/**
 * Canonical social platform identifiers and display metadata shared across
 * accounts, publish, analytics, and hub plugins. Pure JS (zero DOM/Node I/O).
 */
import {
  toSocialPlatformId,
} from './social-url.js'

export {
  SOCIAL_PLATFORM_ICONS,
  getPlatformIconSpec,
} from './social-platform-icons.js'

export {
  PLATFORM_HOST_DOMAINS,
  detectPlatformFromHost,
  detectPlatformFromUrl,
  extractBilibiliVideoId,
  extractDouyinVideoId,
  extractInstagramPost,
  extractInstagramShortcode,
  extractKuaishouVideoId,
  extractTikTokPost,
  extractTikTokVideoId,
  extractTweetId,
  extractUrlFromShareText,
  extractWeChatChannelsCode,
  extractXhsNoteId,
  extractYouTubeChannelId,
  extractYouTubeVideoId,
  hostMatchesDomain,
  isBilibiliShortUrl,
  isDouyinShortUrl,
  isKuaishouShortUrl,
  isTikTokShortUrl,
  isXhsShortUrl,
  normalizeSocialHostname,
  synthesizedPostUrl,
  toContentPlatformId,
  toSocialPlatformId,
  toWorkflowPlatformId,
  urlMatchesDomains,
} from './social-url.js'

export const CANONICAL_PLATFORMS = Object.freeze([
  'tiktok',
  'instagram',
  'youtube',
  'x',
  'facebook',
])

export const EXTENDED_SOCIAL_PLATFORMS = Object.freeze([
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'facebook',
  'douyin',
  'xhs',
  'kuaishou',
  'wechat-channels',
  'bilibili',
])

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
  douyin: Object.freeze({ id: 'douyin', label: '抖音', color: '#161823', tone: 'solid' }), // exempt-ui03 官方品牌色
  xhs: Object.freeze({ id: 'xhs', label: '小红书', color: '#FF2442', tone: 'accent' }), // exempt-ui03 官方品牌色
  kuaishou: Object.freeze({ id: 'kuaishou', label: '快手', color: '#FF4906', tone: 'accent' }), // exempt-ui03 官方品牌色
  'wechat-channels': Object.freeze({ id: 'wechat-channels', label: '视频号', color: '#FA9D3B', tone: 'accent' }), // exempt-ui03 官方品牌色
  bilibili: Object.freeze({ id: 'bilibili', label: '哔哩哔哩', color: '#00A1D6', tone: 'accent' }), // exempt-ui03 官方品牌色
})

/**
 * Normalize historical/external platform aliases into canonical client IDs
 * (`twitter` -> `x`, `wechat_channels`/`wechat_video` -> `wechat-channels`).
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizePlatformId(raw) {
  return toSocialPlatformId(raw)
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
