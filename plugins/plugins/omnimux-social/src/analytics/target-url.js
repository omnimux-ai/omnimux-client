import {
  PLATFORM_HOST_DOMAINS,
  detectPlatformFromUrl,
  extractDouyinVideoId,
  extractInstagramShortcode,
  extractTikTokVideoId,
  extractTweetId,
  extractXhsNoteId,
  extractYouTubeVideoId,
  hostMatchesDomain,
  normalizePlatformId,
} from 'dsh-ui-kit/social-platforms'
import { isPrivateHostname } from '../../lib/host-kit.js'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { sanitizeSafeHttpUrl } from '../redact.js'

export const TARGET_DATA_PLATFORMS = Object.freeze([
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'douyin',
  'xhs',
])

const TARGET_PLATFORM_SET = new Set(TARGET_DATA_PLATFORMS)
const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)

export function normalizePlatform(rawPlatform) {
  const canonical = normalizePlatformId(rawPlatform)
  if (!canonical || !PLATFORM_SET.has(canonical)) {
    throw new SocialError('platform-unsupported', `Unsupported social platform "${rawPlatform}"`)
  }
  return canonical
}

export function normalizeTargetPlatform(rawPlatform) {
  const canonical = normalizePlatform(rawPlatform)
  if (!TARGET_PLATFORM_SET.has(canonical)) {
    throw new SocialError('platform-unsupported', `Target data collection is not supported for platform "${canonical}"`)
  }
  return canonical
}

function hasControlChar(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

export function assertSafeSegment(raw, label, { stripLeadingAt = false } = {}) {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  const seg = stripLeadingAt ? trimmed.replace(/^@+/, '') : trimmed
  if (!seg) {
    throw new SocialError('invalid-input', `Target ${label} must not be empty`)
  }
  if (/[/\\?#\s]/.test(seg) || seg.includes('..') || hasControlChar(seg)) {
    throw new SocialError('invalid-input', `Target ${label} contains unsafe path or query characters`)
  }
  return seg
}

export function normalizeSocialProfileUrl(canonicalPlatform, validatedUrl) {
  if (canonicalPlatform !== 'x' && canonicalPlatform !== 'instagram') return validatedUrl
  const parsed = new URL(validatedUrl)
  const match = /^\/(?:@|%40)+([A-Za-z0-9._-]+)\/?$/i.exec(parsed.pathname)
  if (!match || match[1] === '.' || match[1] === '..') return validatedUrl
  parsed.pathname = canonicalPlatform === 'instagram' ? `/${match[1]}/` : `/${match[1]}`
  return parsed.toString()
}

export function resolveValidatedTargetUrl(canonicalPlatform, { profileUrl, handle, externalId }) {
  if (profileUrl !== undefined && profileUrl !== null && String(profileUrl).trim() !== '') {
    return normalizeSocialProfileUrl(canonicalPlatform, assertPlatformTargetUrl(canonicalPlatform, profileUrl))
  }
  let built = ''
  if (canonicalPlatform === 'douyin') {
    if (!externalId) {
      throw new SocialError('invalid-input', 'Douyin target collection requires profileUrl or externalId')
    }
    built = `https://www.douyin.com/user/${encodeURIComponent(externalId)}`
  } else if (canonicalPlatform === 'xhs') {
    if (!externalId) {
      throw new SocialError('invalid-input', 'Xiaohongshu target collection requires profileUrl or externalId')
    }
    built = `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(externalId)}`
  } else if (canonicalPlatform === 'youtube') {
    if (/^UC[\w-]{22}$/.test(externalId)) {
      built = `https://www.youtube.com/channel/${externalId}/videos`
    } else if (handle || externalId) {
      built = `https://www.youtube.com/@${encodeURIComponent(handle || externalId)}/videos`
    }
  } else if (canonicalPlatform === 'tiktok') {
    const seg = handle || externalId
    if (seg) built = `https://www.tiktok.com/@${encodeURIComponent(seg)}`
  } else if (canonicalPlatform === 'x') {
    const seg = handle || externalId
    if (seg) built = `https://x.com/${encodeURIComponent(seg)}`
  } else if (canonicalPlatform === 'instagram') {
    const seg = handle || externalId
    if (seg) built = `https://www.instagram.com/${encodeURIComponent(seg)}/`
  }
  if (!built) {
    throw new SocialError('invalid-input', `Unable to resolve target profile URL for platform "${canonicalPlatform}"`)
  }
  return normalizeSocialProfileUrl(canonicalPlatform, assertPlatformTargetUrl(canonicalPlatform, built))
}

export function inferPlatformFromUrl(rawUrl) {
  return detectPlatformFromUrl(rawUrl, { dialect: 'social', allowedPlatforms: PLATFORM_SET })
}

/**
 * Validate a target URL against SSRF rules and the platform's public domain allowlist.
 * @param {string} platform
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function assertPlatformTargetUrl(platform, rawUrl) {
  const canonical = normalizePlatform(platform)
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!text) {
    throw new SocialError('invalid-input', 'Target URL is required')
  }
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new SocialError('invalid-input', 'Target URL must be a valid http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SocialError('invalid-input', 'Target URL must use http(s) protocol')
  }
  if (parsed.username || parsed.password) {
    throw new SocialError('invalid-input', 'Target URL must not embed credentials')
  }
  const host = parsed.hostname.toLowerCase()
  if (isPrivateHostname(host, { allowPublicIpv6Literal: true })) {
    throw new SocialError('invalid-input', 'Refusing private or loopback target URL')
  }
  const allowed = PLATFORM_HOST_DOMAINS[canonical] || []
  if (!allowed.some((domain) => hostMatchesDomain(host, domain))) {
    throw new SocialError('invalid-input', `Target host "${host}" does not match platform "${canonical}"`)
  }
  return parsed.toString()
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

export function extractPostIdFromUrl(platform, url) {
  if (platform === 'tiktok') {
    return extractTikTokVideoId(url, { minDigits: 6, maxDigits: 25, allowShareParam: false })
  }
  if (platform === 'douyin') {
    return extractDouyinVideoId(url, { minDigits: 6, maxDigits: 25 })
  }
  if (platform === 'x') {
    return extractTweetId(url, { minDigits: 5, maxDigits: 25 })
  }
  if (platform === 'youtube') {
    return extractYouTubeVideoId(url, { minLength: 6, maxLength: 32 })
  }
  if (platform === 'instagram') {
    return extractInstagramShortcode(url)
  }
  if (platform === 'xhs') {
    return extractXhsNoteId(url, { pattern: /^[a-f0-9]{16,32}$/i })
  }
  return ''
}

export function accountPriorityScore(acc) {
  const activeRank = acc.status === 'active' ? 0 : 10
  const loginRank = acc.loginState === 'logged_in'
    ? 0
    : acc.loginState === 'unknown' || !acc.loginState
      ? 2
      : 5
  return activeRank + loginRank
}

export function formatCarrier(carrier) {
  if (!carrier) return null
  return {
    kind: carrier.kind,
    accountId: carrier.accountId || null,
    profileId: carrier.profileId || null,
    handle: carrier.handle || null,
  }
}

export function buildProfileSuccessResponse({
  canonicalPlatform,
  publicCarrier,
  safeProfileUrl,
  safeHandle,
  safeLimit,
  outcome,
  collectedAt,
}) {
  const info = outcome.profileInfo || {}
  const st = outcome.profileStats || {}
  const profile = {
    nickname: typeof info.nickname === 'string' && info.nickname.trim() ? info.nickname.trim() : null,
    handle: typeof info.handle === 'string' && info.handle.trim()
      ? info.handle.trim()
      : (safeHandle ? `@${safeHandle}` : null),
    avatar_url: sanitizeSafeHttpUrl(info.avatarUrl),
    bio: typeof info.bio === 'string' && info.bio.trim() ? info.bio.trim() : null,
    followers: st.followerCount ?? null,
    following: st.followingCount ?? null,
    total_likes: st.totalLikes ?? null,
    posts_count: st.worksCount ?? null,
    external_id_canonical: typeof info.canonicalId === 'string' && info.canonicalId.trim()
      ? info.canonicalId.trim()
      : null,
    profile_url: sanitizeSafeHttpUrl(info.profileUrl) || safeProfileUrl || null,
  }

  const posts = (Array.isArray(outcome.items) ? outcome.items : [])
    .slice(0, safeLimit)
    .map((item) => {
      const id = String(item?.itemId || '').trim()
      if (!id) return null
      const title = typeof item.title === 'string' ? item.title.trim() : ''
      const text = typeof item.text === 'string' && item.text.trim() ? item.text.trim() : title
      const coverUrl = sanitizeSafeHttpUrl(item.coverUrl) || ''
      const videoUrl = sanitizeSafeHttpUrl(item.videoUrl) || null
      const images = Array.isArray(item.images)
        ? item.images.map((u) => sanitizeSafeHttpUrl(u)).filter(Boolean)
        : []
      const type = item.mediaType === 'image'
        ? 'image'
        : item.mediaType === 'text'
          ? 'text'
          : (videoUrl ? 'video' : (images.length > 0 ? 'image' : 'video'))
      return {
        id,
        short_code: typeof item.shortCode === 'string' && item.shortCode ? item.shortCode : id,
        url: sanitizeSafeHttpUrl(item.url) || '',
        title,
        text,
        posted_at: item.publishedAtMs ? new Date(item.publishedAtMs).toISOString() : null,
        type,
        cover_url: coverUrl,
        video_url: videoUrl,
        images,
        duration: typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : null,
        ratio: typeof item.ratio === 'number' && Number.isFinite(item.ratio) && item.ratio > 0 ? item.ratio : null,
        stats: {
          views: item.viewCount ?? null,
          likes: item.likeCount ?? null,
          comments: item.commentCount ?? null,
          shares: item.shareCount ?? null,
          saves: item.collectCount ?? null,
        },
      }
    })
    .filter(Boolean)

  return {
    ok: true,
    status: 'ok',
    source: outcome.source || 'local_browser',
    channel: 'omnimux_social',
    platform: canonicalPlatform,
    carrier: publicCarrier,
    profile,
    posts,
    collected_at: collectedAt,
    message: outcome.message || `Collected ${posts.length} posts from ${canonicalPlatform}.`,
  }
}
