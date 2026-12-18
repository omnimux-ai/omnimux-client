/**
 * Normalizes URLs and extracts platform-specific canonical keys
 * to prevent duplicate social media inspirations.
 */

import {
  PLATFORM_HOST_DOMAINS,
  detectPlatformFromHost,
  extractBilibiliVideoId,
  extractDouyinVideoId,
  extractInstagramShortcode,
  extractKuaishouVideoId,
  extractTikTokPost,
  extractTweetId,
  extractWeChatChannelsCode,
  extractXhsNoteId,
  extractYouTubeVideoId,
  hostMatchesDomain,
  urlMatchesDomains,
} from 'dsh-ui-kit/social-platforms'

export { hostMatchesDomain }

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'igsh',
  'is_from_webapp',
  'sender_device',
  'sender_web_id',
  'feature',
  'si',
  't',
  's',
  'ref',
  'source',
  'share_app_id',
  'share_item_id',
  'share_link_id',
])

const INSPIRATION_KNOWN_PLATFORMS = Object.freeze(
  new Set([
    'tiktok',
    'instagram',
    'youtube',
    'x',
    'douyin',
    'xiaohongshu',
    'kuaishou',
    'bilibili',
    'wechat-channels',
    'facebook',
    'threads',
  ]),
)

/**
 * Host -> platform table exported for callers that inspect known inspiration hosts.
 */
export const PLATFORM_PATTERNS = Object.freeze([
  ...PLATFORM_HOST_DOMAINS.tiktok.map((test) => ({ test, platform: 'tiktok' })),
  ...PLATFORM_HOST_DOMAINS.instagram.map((test) => ({ test, platform: 'instagram' })),
  ...PLATFORM_HOST_DOMAINS.youtube.map((test) => ({ test, platform: 'youtube' })),
  ...PLATFORM_HOST_DOMAINS.x.map((test) => ({ test, platform: 'x' })),
  ...PLATFORM_HOST_DOMAINS.douyin.map((test) => ({ test, platform: 'douyin' })),
  ...PLATFORM_HOST_DOMAINS.xhs.map((test) => ({ test, platform: 'xiaohongshu' })),
  ...PLATFORM_HOST_DOMAINS.kuaishou.map((test) => ({ test, platform: 'kuaishou' })),
  ...PLATFORM_HOST_DOMAINS.bilibili.map((test) => ({ test, platform: 'bilibili' })),
  ...PLATFORM_HOST_DOMAINS['wechat-channels'].map((test) => ({ test, platform: 'wechat-channels' })),
  ...PLATFORM_HOST_DOMAINS.facebook.map((test) => ({ test, platform: 'facebook' })),
  ...PLATFORM_HOST_DOMAINS.threads.map((test) => ({ test, platform: 'threads' })),
])

/** Backwards-compatible alias for the shared pattern table. */
export const KNOWN_PLATFORM_PATTERNS = PLATFORM_PATTERNS

/**
 * Clean tracking query parameters and lowercase domain.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    parsed.hash = ''
    parsed.protocol = parsed.protocol.toLowerCase()
    parsed.hostname = parsed.hostname.toLowerCase()

    // Canonicalize common host aliases
    if (parsed.hostname === 'twitter.com' || parsed.hostname === 'www.twitter.com' || parsed.hostname === 'mobile.twitter.com') {
      parsed.hostname = 'x.com'
    }
    if (parsed.hostname === 'www.x.com' || parsed.hostname === 'mobile.x.com') {
      parsed.hostname = 'x.com'
    }
    if (parsed.hostname === 'm.tiktok.com' || parsed.hostname === 'vt.tiktok.com' || parsed.hostname === 'vm.tiktok.com') {
      // keep subdomain if shortlink, but clean query
    }
    if (parsed.hostname === 'm.facebook.com' || parsed.hostname === 'web.facebook.com') {
      parsed.hostname = 'www.facebook.com'
    }
    if (parsed.hostname === 'm.threads.net') {
      parsed.hostname = 'www.threads.net'
    }

    const paramsToRemove = []
    for (const key of parsed.searchParams.keys()) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith('utm_')) {
        paramsToRemove.push(key)
      }
    }
    for (const key of paramsToRemove) {
      parsed.searchParams.delete(key)
    }

    // Remove trailing slash from pathname if not root
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1)
    }

    return parsed.toString()
  } catch {
    return trimmed.replace(/[?#].*$/, '').replace(/\/+$/, '')
  }
}

const FACEBOOK_VIDEO_PATTERNS = [
  /facebook\.com\/(?:[^/?#]+\/videos|videos)\/(\d{6,})/i,
  /facebook\.com\/reel\/(\d{6,})/i,
  /facebook\.com\/(?:watch|video\.php)\?(?:[^#]*&)?v=(\d{6,})/i,
]

/**
 * Extract the canonical Facebook video identity.
 * Falls back to the `fb.watch` short code when no numeric video id is present.
 * @param {string} clean normalized URL
 * @returns {{ id: string, canonicalUrl: string } | null}
 */
function facebookVideoKey(clean) {
  for (const pattern of FACEBOOK_VIDEO_PATTERNS) {
    const match = clean.match(pattern)
    if (match && match[1]) {
      return { id: match[1], canonicalUrl: `https://www.facebook.com/watch/?v=${match[1]}` }
    }
  }
  const shortMatch = clean.match(/fb\.watch\/([A-Za-z0-9_-]{4,})/i)
  if (shortMatch && shortMatch[1]) {
    return { id: shortMatch[1], canonicalUrl: `https://fb.watch/${shortMatch[1]}` }
  }
  return null
}

/**
 * Extract platform slug from hostname or URL (e.g. www.bilibili.com -> bilibili).
 * Strips www. / m. / mobile. prefixes, multi-part and single TLDs.
 * @param {string} hostname
 * @returns {string}
 */
export function extractDomainSlug(hostname) {
  if (!hostname || typeof hostname !== 'string') return ''
  let host = hostname.toLowerCase().trim()
  if (host.includes('://') || host.includes('/')) {
    try {
      const parsed = new URL(host.includes('://') ? host : `https://${host}`)
      host = parsed.hostname.toLowerCase()
    } catch {
      host = host.replace(/^https?:\/\//, '').split('/')[0].split('?')[0].split('#')[0]
    }
  }
  host = host.split(':')[0]
  host = host.replace(/^(www\d*|mobile|m)\./i, '')

  // 互斥分支：剥离多级 TLD 与单级 TLD
  const multiTldRegex = /\.(com|co|net|org|edu|gov)\.[a-z]{2}$/i
  if (multiTldRegex.test(host)) {
    host = host.replace(multiTldRegex, '')
  } else {
    host = host.replace(/\.[a-z0-9-]+$/i, '')
  }

  if (!host) return ''
  const parts = host.split('.')
  const rawSlug = parts[parts.length - 1]
  const slug = rawSlug ? rawSlug.replace(/[^a-z0-9_-]/g, '') : ''
  return slug || ''
}

/**
 * Detect social platform from URL. Known platforms take precedence,
 * and unknown valid URLs are dynamically self-registered by domain slug.
 * Fallback to 'unknown' for invalid or unparseable URLs.
 * @param {string} url
 * @returns {string}
 */
export function detectPlatformFromUrl(url) {
  if (!url || typeof url !== 'string') return 'unknown'
  const trimmed = url.trim()
  if (!trimmed) return 'unknown'

  let parsed
  try {
    parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  } catch {
    return 'unknown'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'unknown'
  }
  const hostname = parsed.hostname.toLowerCase()

  const hit = detectPlatformFromHost(hostname, {
    dialect: 'content',
    allowedPlatforms: INSPIRATION_KNOWN_PLATFORMS,
  })
  if (hit) return hit

  if (!hostname || !hostname.includes('.')) {
    return 'unknown'
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return 'unknown'
  }
  const slug = extractDomainSlug(hostname)
  return slug || 'unknown'
}

/**
 * Extract platform and unique canonical key from social URL.
 * @param {string} rawUrl
 * @returns {{ platform: string, key: string, canonicalUrl: string }}
 */
export function getCanonicalItemKey(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return { platform: 'unknown', key: '', canonicalUrl: '' }
  const clean = normalizeUrl(rawUrl)
  if (!clean) return { platform: 'unknown', key: '', canonicalUrl: '' }

  // 1. TikTok video/photo post
  const tiktokPost = extractTikTokPost(clean, { minDigits: 15, maxDigits: 25 })
    || extractTikTokPost(rawUrl, { minDigits: 15, maxDigits: 25 })
  if (tiktokPost) {
    return {
      platform: 'tiktok',
      key: `tiktok:video:${tiktokPost.id}`,
      canonicalUrl: `https://www.tiktok.com/@creator/${tiktokPost.kind}/${tiktokPost.id}`,
    }
  }

  // 2. Instagram: /reel/, /reels/, /p/, or /tv/
  const igCode = extractInstagramShortcode(clean)
  if (igCode) {
    return {
      platform: 'instagram',
      key: `instagram:media:${igCode}`,
      canonicalUrl: `https://www.instagram.com/p/${igCode}`,
    }
  }

  // 3. YouTube: 11-char ID across watch?v=, youtu.be/, /shorts/, /embed/, /live/
  const ytId = extractYouTubeVideoId(clean, { exactLength: 11 })
  if (ytId) {
    return {
      platform: 'youtube',
      key: `youtube:video:${ytId}`,
      canonicalUrl: `https://www.youtube.com/watch?v=${ytId}`,
    }
  }

  // 4. X / Twitter: /user/status/(\d+)
  const tweetId = extractTweetId(clean)
  if (tweetId) {
    return {
      platform: 'x',
      key: `x:tweet:${tweetId}`,
      canonicalUrl: `https://x.com/i/status/${tweetId}`,
    }
  }

  // 5. Facebook: /videos/<id>, /watch/?v=<id>, /reel/<id>, fb.watch/<code>
  if (urlMatchesDomains(clean, PLATFORM_HOST_DOMAINS.facebook)) {
    const facebook = facebookVideoKey(clean)
    if (facebook) {
      return {
        platform: 'facebook',
        key: `facebook:video:${facebook.id}`,
        canonicalUrl: facebook.canonicalUrl,
      }
    }
  }

  // 6. Threads: /@user/post/<code> or /t/<code>
  const threadsMatch = urlMatchesDomains(clean, PLATFORM_HOST_DOMAINS.threads)
    ? clean.match(/threads\.(?:net|com)\/(?:@[^/?#]+\/post|t)\/([A-Za-z0-9_-]+)/i)
    : null
  if (threadsMatch?.[1]) {
    return {
      platform: 'threads',
      key: `threads:post:${threadsMatch[1]}`,
      canonicalUrl: `https://www.threads.net/t/${threadsMatch[1]}`,
    }
  }

  // 7. Douyin: /video/<aweme_id>, /note/<id>, /share/video/<id>
  // 短链（v.douyin.com、iesdouyin share 之外的短码）没有作品 id，保留下面的 url key。
  const douyinId = extractDouyinVideoId(clean, { minDigits: 5 })
  if (douyinId) {
    return {
      platform: 'douyin',
      key: `douyin:video:${douyinId}`,
      canonicalUrl: `https://www.douyin.com/video/${douyinId}`,
    }
  }

  // 8. Xiaohongshu: /explore/<note_id>, /discovery/item/<id>, /item/<id>, /user/profile/<uid>/<id>
  // query 里的 xsec_token / xsec_source 只用于签名，不进 canonical key。
  const xhsId = extractXhsNoteId(clean)
  if (xhsId) {
    return {
      platform: 'xiaohongshu',
      key: `xiaohongshu:note:${xhsId}`,
      canonicalUrl: `https://www.xiaohongshu.com/explore/${xhsId}`,
    }
  }

  // 9. WeChat Channels: weixin.qq.com/sph/<code>
  const wechatCode = extractWeChatChannelsCode(clean)
  if (wechatCode) {
    return {
      platform: 'wechat-channels',
      key: `wechat-channels:video:${wechatCode}`,
      canonicalUrl: `https://weixin.qq.com/sph/${wechatCode}`,
    }
  }

  // 10. Kuaishou: /short-video/<id>, /fw/photo/<id>, /photo/<id>
  const kuaishouId = extractKuaishouVideoId(clean)
  if (kuaishouId) {
    return {
      platform: 'kuaishou',
      key: `kuaishou:video:${kuaishouId}`,
      canonicalUrl: `https://www.kuaishou.com/short-video/${kuaishouId}`,
    }
  }

  // 11. Bilibili: /video/BV... or /video/av... (with optional ?p=1..999)
  const bili = extractBilibiliVideoId(clean)
  if (bili) {
    const suffix = bili.page > 1 ? `:p${bili.page}` : ''
    const querySuffix = bili.page > 1 ? `?p=${bili.page}` : ''
    return {
      platform: 'bilibili',
      key: `bilibili:video:${bili.id}${suffix}`,
      canonicalUrl: `https://www.bilibili.com/video/${bili.id}${querySuffix}`,
    }
  }

  // 12. Dynamic self-registered platform from URL (known platforms above take precedence)
  const detected = detectPlatformFromUrl(clean || rawUrl)
  if (detected && detected !== 'unknown') {
    return {
      platform: detected,
      key: `${detected}:url:${clean}`,
      canonicalUrl: clean,
    }
  }

  // Generic fallback
  return {
    platform: 'unknown',
    key: `url:${clean}`,
    canonicalUrl: clean,
  }
}

/**
 * Check if two URLs represent the exact same social media content.
 * @param {string} urlA
 * @param {string} urlB
 * @returns {boolean}
 */
export function isSameSocialContent(urlA, urlB) {
  if (!urlA || !urlB) return false
  if (urlA.trim() === urlB.trim()) return true

  const keyA = getCanonicalItemKey(urlA)
  const keyB = getCanonicalItemKey(urlB)

  if (keyA.key && keyB.key && keyA.key === keyB.key) {
    return true
  }

  return normalizeUrl(urlA) === normalizeUrl(urlB)
}
