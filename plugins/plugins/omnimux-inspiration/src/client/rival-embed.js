/**
 * Official embed URLs for monitored posts (#3462).
 *
 * The detail dialog plays a post through the platform's own embed instead of a
 * static cover: TikTok/Instagram pages are often HEIC/portrait and cannot be
 * rendered as a plain <img> in Chromium, and X/YouTube already publish a
 * first-class embed. Pure string parsing so it is unit-testable offline.
 */

import {
  PLATFORM_HOST_DOMAINS,
  extractInstagramPost,
  extractTikTokVideoId,
  extractTweetId,
  extractYouTubeVideoId,
  toContentPlatformId,
  urlMatchesDomains,
} from 'dsh-ui-kit/social-platforms'

/**
 * @param {Record<string, any>} card
 * @returns {string|null} official iframe src, or null when the platform/url is unknown
 */
export function rivalEmbedUrl(card) {
  const platform = toContentPlatformId(card?.source_platform || card?.account?.platform || '')
  const allowedDomains = PLATFORM_HOST_DOMAINS[platform]
  if (!allowedDomains || !['tiktok', 'x', 'youtube', 'instagram'].includes(platform)) {
    return null
  }
  const raw = String(card?.source_url || card?.url || '')
  const fallbackId = String(card?.id || card?.post_id || '').split(':').pop() || ''
  // A URL on a wrong host or a non-http scheme is not evidence for this
  // platform; the card's own numeric id may still resolve for TikTok/X below.
  if (raw && !urlMatchesDomains(raw, allowedDomains)) return null

  if (platform === 'tiktok') {
    const id = (raw ? extractTikTokVideoId(raw) : '') || (/^\d+$/.test(fallbackId) ? fallbackId : '')
    return id ? `https://www.tiktok.com/player/v1/${encodeURIComponent(id)}` : null
  }
  if (platform === 'x') {
    const id = (raw ? extractTweetId(raw) : '') || (/^\d+$/.test(fallbackId) ? fallbackId : '')
    return id ? `https://platform.twitter.com/embed/Tweet.html?id=${encodeURIComponent(id)}` : null
  }
  if (platform === 'youtube') {
    const id = raw ? extractYouTubeVideoId(raw, { minLength: 1 }) : ''
    return id ? `https://www.youtube.com/embed/${encodeURIComponent(id)}?rel=0` : null
  }
  if (platform === 'instagram') {
    const ig = raw ? extractInstagramPost(raw) : null
    if (!ig) return null
    const embedType = ig.type === 'reels' ? 'reel' : ig.type
    return `https://www.instagram.com/${embedType}/${encodeURIComponent(ig.shortcode)}/embed/`
  }
  return null
}

/** X/Instagram embeds the whole card (header/body/actions), not one media box. */
export function rivalEmbedIsCard(card) {
  const platform = toContentPlatformId(card?.source_platform || card?.account?.platform || '')
  return platform === 'x' || platform === 'instagram'
}

/**
 * Parsed official embed target for one feed row (#3542, #855).
 *
 * The timeline mounts the platform's own embed where the source widget fits
 * cleanly into the host surface: `card` embeds replace the row body for
 * Instagram, and `player` embeds replace only the media block for
 * TikTok/YouTube. X/Twitter returns `null` so the timeline renders OmniMux's
 * borderless, theme-matched native `RivalTimelineRow` instead of X's hardcoded
 * `#15202B` dark-blue iframe frame; platforms without a public embed
 * (抖音/小红书) and unparseable URLs also return `null`.
 *
 * @param {Record<string, any>} card
 * @returns {{ platform: string, kind: 'card'|'player', id: string, url: string }|null}
 */
export function rivalEmbedTarget(card) {
  const canonical = toContentPlatformId(card?.source_platform || card?.account?.platform || '')
  if (canonical === 'x') return null
  const url = rivalEmbedUrl(card)
  if (!url) return null
  let id = ''
  if (canonical === 'tiktok') {
    id = url.match(/\/player\/v1\/([^/?#]+)/)?.[1] || ''
  } else if (canonical === 'youtube') {
    id = url.split('/embed/')[1]?.split(/[?&#]/)[0] || ''
  } else if (canonical === 'instagram') {
    id = url.match(/\/(?:p|reel|tv)\/([^/?#]+)\/embed/)?.[1] || ''
  }
  if (!id) return null
  return {
    platform: canonical,
    kind: rivalEmbedIsCard(card) ? 'card' : 'player',
    id: decodeURIComponent(id),
    url,
  }
}

/**
 * Player aspect ratio for media-style embeds (TikTok/YouTube): the measured
 * post ratio when sane, otherwise a platform-appropriate default.
 * @param {Record<string, any>} card
 * @returns {number} width / height
 */
export function rivalEmbedAspectRatio(card) {
  const ratio = Number(card?.ratio)
  if (Number.isFinite(ratio) && ratio >= 0.4 && ratio <= 2.5) return ratio
  const platform = toContentPlatformId(card?.source_platform || card?.account?.platform || '')
  if (platform === 'youtube' || platform === 'x') return 16 / 9
  return 9 / 16
}
