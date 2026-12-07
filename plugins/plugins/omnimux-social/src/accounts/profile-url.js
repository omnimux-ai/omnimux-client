import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../errors.js'

export const PLATFORM_HOME_URLS = Object.freeze({
  tiktok: 'https://www.tiktok.com/',
  x: 'https://x.com/home',
  youtube: 'https://www.youtube.com/',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/me',
  douyin: 'https://www.douyin.com/user/self',
  xhs: 'https://creator.xiaohongshu.com/new/home',
  kuaishou: 'https://cp.kuaishou.com/profile',
  'wechat-channels': 'https://channels.weixin.qq.com/platform',
  bilibili: 'https://space.bilibili.com/',
})

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function resolveUsableHandle(rawHandle, platform, platformUid) {
  const cleaned = String(rawHandle || '').trim().replace(/^@+/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  if (/[\s/\\?#@]/.test(cleaned)) return ''
  const lower = cleaned.toLowerCase()
  if (lower === `${platform}_user`) return ''
  if (platformUid && lower === `${platform}_${platformUid.toLowerCase()}`) return ''
  if (new RegExp(`^${escapeRegExp(platform)}_\\d{6,}$`, 'i').test(cleaned)) return ''
  return cleaned
}

/**
 * Validate an optional explicit URL for interactive browser launch.
 * Returns null when omitted/blank; otherwise enforces http(s).
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function validateNavigationUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) return null
  const text = String(rawUrl).trim()
  if (!text) return null
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new SocialError('invalid-input', 'Browser launch url must be a valid http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SocialError('invalid-input', 'Browser launch url must be a valid http(s) URL')
  }
  return parsed.toString()
}

/**
 * Resolve the platform homepage URL for a social account entity across all 10 supported platforms.
 * Falls back to the authenticated platform landing page when a usable handle or UID is absent.
 * @param {object | null | undefined} account
 * @returns {string | null}
 */
export function resolveAccountProfileUrl(account) {
  if (!account || typeof account !== 'object') return null
  const platform = normalizePlatformId(account.platform)
  if (!platform || !Object.hasOwn(PLATFORM_HOME_URLS, platform)) return null

  const platformUid = String(account.platformUid || '').trim()
  const cleanHandle = resolveUsableHandle(account.handle, platform, platformUid)

  switch (platform) {
    case 'tiktok':
      return cleanHandle ? `https://www.tiktok.com/@${encodeURIComponent(cleanHandle)}` : PLATFORM_HOME_URLS.tiktok
    case 'x':
      return cleanHandle ? `https://x.com/${encodeURIComponent(cleanHandle)}` : PLATFORM_HOME_URLS.x
    case 'youtube':
      return cleanHandle ? `https://www.youtube.com/@${encodeURIComponent(cleanHandle)}` : PLATFORM_HOME_URLS.youtube
    case 'instagram':
      return cleanHandle ? `https://www.instagram.com/${encodeURIComponent(cleanHandle)}/` : PLATFORM_HOME_URLS.instagram
    case 'facebook':
      if (cleanHandle) return `https://www.facebook.com/${encodeURIComponent(cleanHandle)}`
      return /^\d+$/.test(platformUid)
        ? `https://www.facebook.com/profile.php?id=${encodeURIComponent(platformUid)}`
        : PLATFORM_HOME_URLS.facebook
    case 'douyin':
      return PLATFORM_HOME_URLS.douyin
    case 'xhs':
      return /^[A-Za-z0-9_-]{6,64}$/.test(platformUid)
        ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(platformUid)}`
        : PLATFORM_HOME_URLS.xhs
    case 'kuaishou':
      return PLATFORM_HOME_URLS.kuaishou
    case 'wechat-channels':
      return PLATFORM_HOME_URLS['wechat-channels']
    case 'bilibili':
      return /^\d+$/.test(platformUid)
        ? `https://space.bilibili.com/${encodeURIComponent(platformUid)}`
        : PLATFORM_HOME_URLS.bilibili
    default:
      return null
  }
}
