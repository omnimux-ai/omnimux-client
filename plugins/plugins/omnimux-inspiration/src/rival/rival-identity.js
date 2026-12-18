/**
 * Profile-URL identity parsing for the rival-accounts module.
 *
 * Shared by Host (import endpoint) and client (the inline import dialog echoes
 * what it resolved before submitting), so it is pure and side-effect free: no
 * `fs`, no `fetch`, no clock.
 *
 * The parse never guesses. A URL it cannot classify as a profile answers
 * `{ kind: 'content' }` and is handed to the existing import pipeline unchanged,
 * and a profile URL whose identity cannot be read answers
 * `{ kind: 'unknown' }` rather than being stored under an invented key.
 */

import {
  extractBilibiliVideoId,
  extractDouyinVideoId,
  extractInstagramPost,
  extractKuaishouVideoId,
  extractUrlFromShareText,
  extractWeChatChannelsCode,
  extractXhsNoteId,
  hostMatchesDomain,
  isBilibiliShortUrl,
  isKuaishouShortUrl,
  isTikTokShortUrl,
} from 'dsh-ui-kit/social-platforms'
import { detectPlatformFromUrl, normalizeUrl } from '../url-normalizer.js'

/** Path segments that are pages, not profile handles. */
const RESERVED_SEGMENTS = new Set([
  'about', 'account', 'accounts', 'ads', 'api', 'blog', 'business', 'channel', 'c',
  'clips', 'discover', 'embed', 'explore', 'feed', 'following', 'foryou', 'gaming',
  'hashtag', 'home', 'help', 'i', 'intent', 'jobs', 'legal', 'live', 'login',
  'messages', 'music', 'notifications', 'p', 'place', 'playlist', 'press',
  'privacy', 'reel', 'reels', 'results', 'search', 'settings', 'share', 'shorts',
  'signup', 'status', 'stories', 'terms', 'trending', 'tweet', 'upload', 'user',
  'video', 'videos', 'watch', 'who_to_follow',
])

/** @type {Record<string, { profileBase: string, idKind: string }>} */
const PLATFORM_META = {
  tiktok: { profileBase: 'https://www.tiktok.com/', idKind: 'username' },
  instagram: { profileBase: 'https://www.instagram.com/', idKind: 'username' },
  youtube: { profileBase: 'https://www.youtube.com/', idKind: 'handle-unverified' },
  x: { profileBase: 'https://x.com/', idKind: 'username' },
}

/**
 * Profile pages of the two UID-addressed platforms. Their identity is an opaque
 * id read from a fixed path rather than an `@handle`, and their profile URL is
 * not `base + @id`, so they cannot share the `PLATFORM_META` branch below.
 * A single free path segment is a short-link code (`v.douyin.com/<code>`), never
 * a profile.
 * @type {Record<string, { profileBase: string, profilePaths: string[][], idKind: string }>}
 */
const UID_PLATFORM_META = {
  douyin: { profileBase: 'https://www.douyin.com', profilePaths: [['user'], ['share', 'user']], idKind: 'uid' },
  xiaohongshu: { profileBase: 'https://www.xiaohongshu.com', profilePaths: [['user', 'profile']], idKind: 'uid' },
}

/**
 * Platforms whose *content* links this module hands to the existing inspiration
 * pipeline, and which have no monitorable `@handle` identity. The UID platforms
 * above return their own content answer before this gate; a host outside both
 * sets (facebook/threads/any other domain) is refused rather than stored as an
 * "unknown platform" row.
 */
const CONTENT_PLATFORMS = new Set(Object.keys(PLATFORM_META))

/**
 * Platforms that store their `external_id` in the `@handle` form. TikTok and
 * YouTube already did; Instagram and X stored the bare name, which is the
 * divergence requirement 2's dedup key tripped over.
 *
 * The `@`-prefixed form wins because it is the one the module *shows*
 * (`handle`) and the one two of the established platforms already persist — so
 * the fix adds a form rather than migrating away from one, and no existing row
 * has to change. Comparison never depends on it: `identityKey` in the store
 * strips the prefix, so a `@bar` row and a `bar` row are the same account
 * either way.
 */
const AT_PREFIXED_PLATFORMS = new Set(['tiktok', 'instagram', 'x'])

/**
 * The handle with its `@` decoration removed. Idempotent, and a YouTube
 * channel id (`UC…`, never stored with a `@`) passes through unchanged — which
 * is what keeps `external_id_canonical` meaningful, since this only ever runs
 * on `external_id` and never on the canonical value.
 * @param {unknown} value
 * @returns {string}
 */
function bareHandle(value) {
  return typeof value === 'string' ? value.trim().replace(/^@+/, '').trim() : ''
}

/**
 * Stored identity form of `platform` + bare handle.
 * @param {string} platform
 * @param {string} handle bare, already validated by `isHandleLike`
 * @returns {string}
 */
function externalIdFor(platform, handle) {
  return AT_PREFIXED_PLATFORMS.has(platform) ? `@${handle}` : handle
}

/**
 * @typedef {Object} RivalIdentity
 * @property {string} platform
 * @property {string} external_id
 * @property {string} external_id_kind
 * @property {string} handle
 * @property {string} profile_url
 */

/**
 * Classify a pasted URL.
 *
 * `account` — a profile page this module can monitor.
 * `content` — a post/video page, i.e. the existing import pipeline's input.
 * `unknown` — the URL could not be parsed at all.
 * @param {unknown} url
 * @returns {{ kind: 'account' | 'content' | 'unknown', platform: string, identity?: RivalIdentity }}
 */
export function detectInputKind(url) {
  const extracted = extractUrlFromShareText(url)
  const raw = typeof extracted === 'string' ? extracted.trim() : ''
  if (!raw) return { kind: 'unknown', platform: 'unknown' }
  let parsed
  try {
    parsed = new URL(raw.includes('://') ? raw : `https://${raw}`)
  } catch {
    return { kind: 'unknown', platform: 'unknown' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { kind: 'unknown', platform: 'unknown' }
  }
  const normalizedUrl = parsed.toString()
  const platform = detectPlatformFromUrl(normalizedUrl)
  const segments = parsed.pathname.split('/').map((part) => decodeURIComponent(part)).filter(Boolean)

  if (platform === 'youtube') {
    const youtube = parseYouTube(parsed, segments)
    if (youtube) return { kind: 'account', platform, identity: youtube }
    return { kind: 'content', platform }
  }

  if (platform === 'wechat-channels') {
    return extractWeChatChannelsCode(normalizedUrl)
      ? { kind: 'content', platform: 'wechat-channels' }
      : { kind: 'unknown', platform }
  }

  if (platform === 'kuaishou') {
    return extractKuaishouVideoId(normalizedUrl) || isKuaishouShortUrl(normalizedUrl)
      ? { kind: 'content', platform: 'kuaishou' }
      : { kind: 'unknown', platform }
  }

  if (platform === 'bilibili') {
    return extractBilibiliVideoId(normalizedUrl) || isBilibiliShortUrl(normalizedUrl)
      ? { kind: 'content', platform: 'bilibili' }
      : { kind: 'unknown', platform }
  }

  // 抖音/小红书：作品或带 `?modal_id=` / `/user/profile/<uid>/<noteId>` 的作品 URL 优先判作内容；
  // 其余固定路径 + 不透明 uid 解析为对标账号；短链与其余页面作为作品交给灵感库。
  if (UID_PLATFORM_META[platform]) {
    if (platform === 'douyin' && extractDouyinVideoId(normalizedUrl, { minDigits: 5 })) {
      return { kind: 'content', platform }
    }
    if (platform === 'xiaohongshu' && extractXhsNoteId(normalizedUrl)) {
      return { kind: 'content', platform }
    }
    const uidIdentity = parseUidProfile(platform, segments)
    if (uidIdentity) return { kind: 'account', platform, identity: uidIdentity }
    return { kind: 'content', platform }
  }

  if (platform === 'tiktok' && isTikTokShortUrl(normalizedUrl)) {
    return { kind: 'content', platform }
  }

  if (platform === 'instagram') {
    if (extractInstagramPost(normalizedUrl)) {
      return { kind: 'content', platform }
    }
    if (hostMatchesDomain(parsed.hostname, 'instagr.am')) {
      return { kind: 'unknown', platform }
    }
  }

  const meta = PLATFORM_META[platform]
  if (meta && segments.length === 1 && isHandleLike(segments[0])) {
    const handle = bareHandle(segments[0])
    return {
      kind: 'account',
      platform,
      identity: {
        platform,
        external_id: externalIdFor(platform, handle),
        external_id_kind: meta.idKind,
        handle: `@${handle}`,
        profile_url: `${meta.profileBase}@${handle}`,
      },
    }
  }
  if (platform === 'tiktok' && segments.length === 2 && segments[0] === 'user' && isHandleLike(segments[1])) {
    const handle = bareHandle(segments[1])
    return {
      kind: 'account',
      platform,
      identity: {
        platform,
        external_id: externalIdFor(platform, handle),
        external_id_kind: meta.idKind,
        handle: `@${handle}`,
        profile_url: `${meta.profileBase}@${handle}`,
      },
    }
  }
  // facebook / threads / any other host has no content parser here and no
  // monitorable identity, so it is refused. The message the user sees is not
  // carried on this value: `classifyInput` turns an `unknown` into the
  // `unrecognized-url` service error, and the dialog renders that error's
  // `body.error` — a key returned here would only ever be overwritten by the
  // throw before any caller could read it.
  if (!CONTENT_PLATFORMS.has(platform)) {
    return { kind: 'unknown', platform }
  }
  return { kind: 'content', platform }
}

/**
 * Whether a path segment can be a handle: letters, digits, `.`, `_`, `-`, and
 * not one of the platform's own pages.
 * @param {string} segment
 * @returns {boolean}
 */
export function isHandleLike(segment) {
  const text = typeof segment === 'string' ? segment.replace(/^@+/, '') : ''
  if (!text || text.length > 40) return false
  if (!/^[A-Za-z0-9._-]+$/.test(text)) return false
  return !RESERVED_SEGMENTS.has(text.toLowerCase())
}

/**
 * Whether a segment is a douyin `sec_uid` / xiaohongshu `user_id`: an opaque,
 * long base64-ish or hex id. Deliberately not `isHandleLike` — those ids exceed
 * its 40-character cap and are not usernames. Stored verbatim as the dedup key.
 * @param {unknown} segment
 * @returns {boolean}
 */
function isUidLike(segment) {
  return typeof segment === 'string' && /^[A-Za-z0-9_.-]{3,80}$/.test(segment)
}

/**
 * Identity of a UID platform profile URL, or `null` when the path is not one of
 * its profile shapes (`/user/<sec_uid>`, `/share/user/<sec_uid>`,
 * `/user/profile/<user_id>`).
 * @param {string} platform
 * @param {string[]} segments
 * @returns {RivalIdentity | null}
 */
function parseUidProfile(platform, segments) {
  const meta = UID_PLATFORM_META[platform]
  if (!meta) return null
  for (const pathParts of meta.profilePaths) {
    if (segments.length < pathParts.length + 1) continue
    if (!pathParts.every((part, index) => segments[index] === part)) continue
    const id = segments[pathParts.length]
    if (!isUidLike(id)) continue
    return {
      platform,
      external_id: id,
      external_id_kind: meta.idKind,
      // 云端未接入前拿不到昵称，这两个 id 也不是用户名：账号行先显示原始 id。
      handle: id,
      // `/share/user/<id>` 归一成规范主页，重新导入时 profile_url 不随分享形式变化。
      profile_url: `${meta.profileBase}/${meta.profilePaths[0].join('/')}/${id}`,
    }
  }
  return null
}

/**
 * Identity of a profile URL, or `null` when the URL is not a profile page.
 * @param {unknown} url
 * @returns {RivalIdentity | null}
 */
export function parseRivalIdentity(url) {
  const classified = detectInputKind(url)
  return classified.kind === 'account' ? classified.identity ?? null : null
}

/**
 * @param {URL} parsed
 * @param {string[]} segments
 * @returns {RivalIdentity | null}
 */
function parseYouTube(parsed, segments) {
  const base = 'https://www.youtube.com'
  if (segments.length >= 2 && segments[0] === 'channel' && /^UC[\w-]{22}$/.test(segments[1])) {
    const id = segments[1]
    return { platform: 'youtube', external_id: id, external_id_kind: 'channel_id', handle: id, profile_url: `${base}/channel/${id}` }
  }
  if (segments.length >= 1 && segments[0].startsWith('@')) {
    const handle = bareHandle(segments[0])
    if (!isHandleLike(handle)) return null
    return { platform: 'youtube', external_id: `@${handle}`, external_id_kind: 'handle-unverified', handle: `@${handle}`, profile_url: `${base}/@${handle}` }
  }
  if (segments.length >= 2 && (segments[0] === 'c' || segments[0] === 'user') && isHandleLike(segments[1])) {
    const handle = bareHandle(segments[1])
    return {
      platform: 'youtube',
      external_id: `@${handle}`,
      external_id_kind: 'handle-unverified',
      handle: `@${handle}`,
      profile_url: `${base}/${segments[0]}/${handle}`,
    }
  }
  // A bare `youtube.com/<name>` is a legacy custom URL: accepted, and marked
  // unverified because the handle has to be confirmed by the first refresh.
  // `youtu.be/<code>` is a *video* short link, never a profile, so the host is
  // checked before its only path segment is read as a handle.
  if (segments.length === 1 && parsed.hostname.toLowerCase().endsWith('youtube.com')
    && isHandleLike(segments[0]) && parsed.searchParams.get('v') === null) {
    const handle = bareHandle(segments[0])
    return { platform: 'youtube', external_id: `@${handle}`, external_id_kind: 'handle-unverified', handle: `@${handle}`, profile_url: `${base}/@${handle}` }
  }
  return null
}

/**
 * The `user` call's identity value.
 *
 * `external_id_canonical` wins once a first refresh has proven it: a `@handle`
 * that the cloud accepted is then refreshed through its resolved channel id, so
 * later refreshes stop depending on the unverified form.
 *
 * The value is handed over exactly as stored. Making this function rewrite it
 * would silently change which business field the hub seam receives, and that
 * mapping (`uniqueId` / `username` / `screen_name` / `channel_id`) is owned by
 * the hub — this module only decides what identity it recorded.
 * @param {{ external_id?: string, external_id_canonical?: string | null }} account
 * @returns {string}
 */
export function rivalIdentityValue(account) {
  const canonical = typeof account?.external_id_canonical === 'string' ? account.external_id_canonical.trim() : ''
  return canonical || (typeof account?.external_id === 'string' ? account.external_id.trim() : '')
}

/**
 * Normalized profile URL of an account, for display and re-import matching.
 * @param {{ platform?: string, external_id?: string, profile_url?: string }} account
 * @returns {string}
 */
export function rivalProfileUrl(account) {
  const stored = normalizeUrl(account?.profile_url || '')
  if (stored) return stored
  const platform = typeof account?.platform === 'string' ? account.platform : ''
  const externalId = typeof account?.external_id === 'string' ? account.external_id : ''
  const uidMeta = UID_PLATFORM_META[platform]
  if (uidMeta && externalId) {
    return `${uidMeta.profileBase}/${uidMeta.profilePaths[0].join('/')}/${externalId.replace(/^@+/, '')}`
  }
  const meta = PLATFORM_META[platform]
  if (!meta || !externalId) return ''
  return `${meta.profileBase}${externalId.startsWith('@') ? externalId : `@${externalId}`}`
}
