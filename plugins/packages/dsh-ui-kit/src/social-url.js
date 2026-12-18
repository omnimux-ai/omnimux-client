/**
 * Pure (zero-DOM, zero-Node-I/O) social platform dialect converters,
 * dot-boundary host matchers, URL/ID extractors, and canonical permalink
 * synthesis shared across `dsh-ui-kit`, host plugins, and client bundles.
 */

/** Canonical domain table keyed by the `social` dialect (`xhs`, `wechat-channels`). */
export const PLATFORM_HOST_DOMAINS = Object.freeze({
  tiktok: Object.freeze(['tiktok.com']),
  x: Object.freeze(['x.com', 'twitter.com']),
  youtube: Object.freeze(['youtube.com', 'youtu.be']),
  instagram: Object.freeze(['instagram.com', 'instagr.am']),
  facebook: Object.freeze(['facebook.com', 'fb.watch', 'fb.com']),
  douyin: Object.freeze(['douyin.com', 'iesdouyin.com']),
  xhs: Object.freeze(['xiaohongshu.com', 'xhslink.com', 'xhslink.cn']),
  kuaishou: Object.freeze(['kuaishou.com', 'kwai.com', 'chenzhongtech.com', 'gifshow.com']),
  'wechat-channels': Object.freeze(['channels.weixin.qq.com', 'weixin.qq.com']),
  bilibili: Object.freeze(['bilibili.com', 'b23.tv']),
  threads: Object.freeze(['threads.net', 'threads.com']),
  linkedin: Object.freeze(['linkedin.com']),
  substack: Object.freeze(['substack.com']),
})

const SOCIAL_DIALECT_ALIASES = Object.freeze({
  twitter: 'x',
  wechat_channels: 'wechat-channels',
  wechat_video: 'wechat-channels',
  shipinhao: 'wechat-channels',
  channels: 'wechat-channels',
  xiaohongshu: 'xhs',
  rednote: 'xhs',
  bili: 'bilibili',
})

const CONTENT_DIALECT_ALIASES = Object.freeze({
  twitter: 'x',
  xhs: 'xiaohongshu',
  rednote: 'xiaohongshu',
  wechat_channels: 'wechat-channels',
  wechat_video: 'wechat-channels',
  shipinhao: 'wechat-channels',
  channels: 'wechat-channels',
  bili: 'bilibili',
})

const WORKFLOW_DIALECT_ALIASES = Object.freeze({
  twitter: 'x',
  xhs: 'xiaohongshu',
  rednote: 'xiaohongshu',
  'wechat-channels': 'wechat_channels',
  wechat_video: 'wechat_channels',
  shipinhao: 'wechat_channels',
  channels: 'wechat_channels',
  bili: 'bilibili',
})

const YOUTUBE_RESERVED_SEGMENTS = new Set([
  'feed',
  'watch',
  'shorts',
  'live',
  'results',
  'playlist',
  'channel',
  'c',
  'user',
  'about',
  'hashtag',
  'explore',
  'gaming',
  'music',
  'premium',
  'kids',
  'tv',
])

function normalizeDialect(raw, aliasMap) {
  if (typeof raw !== 'string') return ''
  const key = raw.trim().toLowerCase()
  if (!key) return ''
  return aliasMap[key] ?? key
}

/**
 * Convert raw/historical platform identifiers into the `social` store dialect
 * (`twitter` -> `x`, `xiaohongshu`/`rednote` -> `xhs`, `wechat_channels` -> `wechat-channels`).
 * @param {unknown} raw
 * @returns {string}
 */
export function toSocialPlatformId(raw) {
  return normalizeDialect(raw, SOCIAL_DIALECT_ALIASES)
}

/**
 * Convert raw/historical platform identifiers into the `content` catalog dialect
 * (`twitter` -> `x`, `xhs`/`rednote` -> `xiaohongshu`, preserving `threads`, `linkedin`, `substack`, etc.).
 * @param {unknown} raw
 * @returns {string}
 */
export function toContentPlatformId(raw) {
  return normalizeDialect(raw, CONTENT_DIALECT_ALIASES)
}

/**
 * Convert raw/historical platform identifiers into the `workflow` extraction dialect
 * (`twitter` -> `x`, `xhs`/`rednote` -> `xiaohongshu`, `wechat-channels` -> `wechat_channels`).
 * @param {unknown} raw
 * @returns {string}
 */
export function toWorkflowPlatformId(raw) {
  return normalizeDialect(raw, WORKFLOW_DIALECT_ALIASES)
}

function applyPlatformDialect(socialId, dialect = 'social') {
  if (dialect === 'content') return toContentPlatformId(socialId)
  if (dialect === 'workflow') return toWorkflowPlatformId(socialId)
  return toSocialPlatformId(socialId)
}

/**
 * Normalize a raw hostname or http(s) URL into a clean lowercase hostname.
 * Rejects leading dots, consecutive dots, and non-http(s) URL schemes.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeSocialHostname(raw) {
  if (typeof raw !== 'string') return ''
  let candidate = raw.trim()
  if (!candidate) return ''
  if (candidate.includes('://')) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
      candidate = parsed.hostname
    } catch {
      return ''
    }
  }
  const lower = candidate.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!lower || lower.startsWith('.') || lower.includes('..') || /\.{2,}$/.test(lower)) {
    return ''
  }
  return lower.replace(/\.$/, '')
}

/**
 * Dot-boundary hostname match (`host === domain || host.endsWith('.' + domain)`).
 * Prevents substring spoofing such as `netflix.com` matching `x.com` or `evil-tiktok.com` matching `tiktok.com`.
 * @param {unknown} hostname
 * @param {unknown} domain
 * @returns {boolean}
 */
export function hostMatchesDomain(hostname, domain) {
  const host = normalizeSocialHostname(hostname)
  const target = normalizeSocialHostname(domain)
  if (!host || !target) return false
  return host === target || host.endsWith(`.${target}`)
}

/** Domains that must match on exact host only (so `mp.weixin.qq.com` never matches `wechat-channels`). */
const EXACT_MATCH_ONLY_DOMAINS = new Set(['weixin.qq.com'])

function domainMatchesHost(host, domain) {
  return EXACT_MATCH_ONLY_DOMAINS.has(domain)
    ? normalizeSocialHostname(host) === domain
    : hostMatchesDomain(host, domain)
}

function parseHttpUrl(rawUrl, allowSchemeless = false) {
  if (typeof rawUrl !== 'string') return null
  const raw = rawUrl.trim()
  if (!raw) return null
  if (!raw.includes('://') && !allowSchemeless) return null
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Parse an HTTP(S) URL and verify its hostname matches one of `domains` using dot boundaries.
 * @param {unknown} rawUrl
 * @param {ReadonlyArray<string>} domains
 * @param {{ allowSchemeless?: boolean }} [opts]
 * @returns {boolean}
 */
export function urlMatchesDomains(rawUrl, domains, opts = {}) {
  if (!Array.isArray(domains) || domains.length === 0) return false
  const parsed = parseHttpUrl(rawUrl, opts.allowSchemeless === true)
  if (!parsed) return false
  return domains.some((domain) => hostMatchesDomain(parsed.hostname, domain))
}

/**
 * Detect platform slug from a hostname or URL using strict dot-boundary domain matching.
 * @param {unknown} hostname
 * @param {{ dialect?: 'social' | 'content' | 'workflow', allowedPlatforms?: Iterable<string> }} [opts]
 * @returns {string}
 */
export function detectPlatformFromHost(hostname, opts = {}) {
  const host = normalizeSocialHostname(hostname)
  if (!host) return ''
  const dialect = opts.dialect ?? 'social'
  const allowed = opts.allowedPlatforms
    ? new Set(Array.from(opts.allowedPlatforms, (entry) => String(entry).trim().toLowerCase()))
    : null

  for (const [socialId, domains] of Object.entries(PLATFORM_HOST_DOMAINS)) {
    if (!domains.some((domain) => domainMatchesHost(host, domain))) continue
    const mapped = applyPlatformDialect(socialId, dialect)
    if (allowed && !allowed.has(mapped)) return ''
    return mapped
  }
  return ''
}

/**
 * Detect platform slug from an HTTP(S) URL using strict dot-boundary host matching.
 * @param {unknown} rawUrl
 * @param {{ dialect?: 'social' | 'content' | 'workflow', allowedPlatforms?: Iterable<string>, allowSchemeless?: boolean }} [opts]
 * @returns {string}
 */
export function detectPlatformFromUrl(rawUrl, opts = {}) {
  const parsed = parseHttpUrl(rawUrl, opts.allowSchemeless === true)
  if (!parsed) return ''
  return detectPlatformFromHost(parsed.hostname, opts)
}

function parsePlatformUrl(raw, hostPattern, domainList) {
  const allowSchemeless = hostPattern.test(raw)
  const parsed = parseHttpUrl(raw, allowSchemeless)
  if (!parsed) return null
  if (!domainList.some((domain) => hostMatchesDomain(parsed.hostname, domain))) return null
  return parsed
}

function hasLengthInRange(text, minLen, maxLen) {
  return text.length >= minLen && text.length <= maxLen
}

/**
 * Extract TikTok post id and media kind (`video` or `photo`) from a TikTok URL (or optional bare numeric ID).
 * @param {unknown} value
 * @param {{ allowBareId?: boolean, minDigits?: number, maxDigits?: number, bareMinDigits?: number, allowShareParam?: boolean }} [opts]
 * @returns {{ id: string, kind: 'video' | 'photo' } | null}
 */
export function extractTikTokPost(value, opts = {}) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const minDigits = opts.minDigits ?? 1
  const maxDigits = opts.maxDigits ?? 25
  const bareMinDigits = opts.bareMinDigits ?? 5
  const allowShareParam = opts.allowShareParam !== false

  if (opts.allowBareId && /^\d+$/.test(raw) && hasLengthInRange(raw, bareMinDigits, maxDigits)) {
    return { id: raw, kind: 'video' }
  }

  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*tiktok\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.tiktok,
  )
  if (!parsed) return null

  const pathMatch = parsed.pathname.match(
    /(?:^|\/)(?:(?:@?[^/]+\/)?(video|photo)|v|player\/v1)\/(\d+)(?:\.html)?(?:\/|$)/i,
  )
  if (pathMatch?.[2] && hasLengthInRange(pathMatch[2], minDigits, maxDigits)) {
    return {
      id: pathMatch[2],
      kind: pathMatch[1]?.toLowerCase() === 'photo' ? 'photo' : 'video',
    }
  }

  if (allowShareParam) {
    const shareId = String(parsed.searchParams.get('share_item_id') || '').trim()
    if (/^\d+$/.test(shareId) && hasLengthInRange(shareId, Math.max(minDigits, 5), maxDigits)) {
      return { id: shareId, kind: 'video' }
    }
  }
  return null
}

/**
 * Extract TikTok video/photo post ID from a URL or optional bare numeric ID.
 * @param {unknown} value
 * @param {{ allowBareId?: boolean, minDigits?: number, maxDigits?: number, bareMinDigits?: number, allowShareParam?: boolean }} [opts]
 * @returns {string}
 */
export function extractTikTokVideoId(value, opts = {}) {
  return extractTikTokPost(value, opts)?.id || ''
}

/**
 * Extract X/Twitter status ID from an `x.com` / `twitter.com` status URL (or optional bare numeric ID).
 * @param {unknown} value
 * @param {{ allowBareId?: boolean, minDigits?: number, maxDigits?: number, bareMinDigits?: number }} [opts]
 * @returns {string}
 */
export function extractTweetId(value, opts = {}) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const minDigits = opts.minDigits ?? 1
  const maxDigits = opts.maxDigits ?? 25
  const bareMinDigits = opts.bareMinDigits ?? 5

  if (opts.allowBareId && /^\d+$/.test(raw) && hasLengthInRange(raw, bareMinDigits, maxDigits)) {
    return raw
  }

  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:x|twitter)\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.x,
  )
  if (!parsed) return ''

  const match = parsed.pathname.match(/^\/(?:[^/]+|i\/web)\/status(?:es)?\/(\d+)(?:\/|$)/i)
  if (match?.[1] && hasLengthInRange(match[1], minDigits, maxDigits)) {
    return match[1]
  }
  return ''
}

/**
 * Extract YouTube video ID from `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, or `/live/` URLs.
 * @param {unknown} value
 * @param {{ allowBareId?: boolean, minLength?: number, maxLength?: number, exactLength?: number, bareMinLength?: number }} [opts]
 * @returns {string}
 */
export function extractYouTubeVideoId(value, opts = {}) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const minLength = opts.exactLength ?? opts.minLength ?? 6
  const maxLength = opts.exactLength ?? opts.maxLength ?? 32
  const bareMinLength = opts.exactLength ?? opts.bareMinLength ?? minLength

  const isValidId = (candidate, minLen = minLength) =>
    typeof candidate === 'string'
    && /^[A-Za-z0-9_-]+$/.test(candidate)
    && hasLengthInRange(candidate, minLen, maxLength)

  if (opts.allowBareId && !raw.includes('://') && isValidId(raw, bareMinLength)) {
    return raw
  }

  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be)(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.youtube,
  )
  if (!parsed) return ''

  if (hostMatchesDomain(parsed.hostname, 'youtu.be')) {
    const seg = parsed.pathname.split('/').filter(Boolean)[0] || ''
    return isValidId(seg) ? seg : ''
  }

  const queryV = parsed.searchParams.get('v') || ''
  if (isValidId(queryV)) return queryV

  const pathMatch = parsed.pathname.match(/(?:^|\/)(?:shorts|embed|live)\/([A-Za-z0-9_-]+)(?:\/|$)/i)
  if (pathMatch?.[1] && isValidId(pathMatch[1])) {
    return pathMatch[1]
  }
  return ''
}

/**
 * Extract YouTube channel ID (`UC...`) or `@handle` from a YouTube URL or bare ID.
 * @param {unknown} value
 * @param {{ allowBareId?: boolean, fallbackToRaw?: boolean }} [opts]
 * @returns {string}
 */
export function extractYouTubeChannelId(value, opts = {}) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  if (opts.allowBareId !== false && /^(UC[\w-]{20,}|@[\w.-]+)$/.test(raw) && !raw.includes('://')) {
    return raw
  }
  const parsed = parseHttpUrl(raw, true)
  if (parsed && hostMatchesDomain(parsed.hostname, 'youtube.com')) {
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments[0] === 'channel' && segments[1]) return segments[1]
    if (segments[0]?.startsWith('@')) return segments[0]
    if ((segments[0] === 'c' || segments[0] === 'user') && segments[1]) return `@${segments[1]}`
    if (segments.length === 1 && !YOUTUBE_RESERVED_SEGMENTS.has(segments[0].toLowerCase())) {
      return `@${segments[0]}`
    }
  }
  return opts.fallbackToRaw ? raw : ''
}

/**
 * Extract Instagram post type (`p` | `reel` | `reels` | `tv`) and shortcode from an `instagram.com` URL.
 * @param {unknown} value
 * @returns {{ type: 'p' | 'reel' | 'reels' | 'tv', shortcode: string } | null}
 */
export function extractInstagramPost(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:instagram\.com|instagr\.am)(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.instagram,
  )
  if (!parsed) return null
  const match = parsed.pathname.match(/(?:^|\/)(?:[^/]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/i)
  if (!match?.[1] || !match[2]) return null
  const kind = /** @type {'p' | 'reel' | 'reels' | 'tv'} */ (match[1].toLowerCase())
  return { type: kind, shortcode: match[2] }
}

/**
 * Extract Instagram shortcode from a post/reel/TV URL.
 * @param {unknown} value
 * @returns {string}
 */
export function extractInstagramShortcode(value) {
  return extractInstagramPost(value)?.shortcode || ''
}

/**
 * Extract Douyin video or note ID from `douyin.com` / `iesdouyin.com` URLs.
 * @param {unknown} value
 * @param {{ minDigits?: number, maxDigits?: number }} [opts]
 * @returns {string}
 */
export function extractDouyinVideoId(value, opts = {}) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const minDigits = opts.minDigits ?? 5
  const maxDigits = opts.maxDigits ?? 25
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:douyin|iesdouyin)\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.douyin,
  )
  if (!parsed) return ''
  const match = parsed.pathname.match(/\/(?:share\/)?(?:video|note)\/(\d+)(?:\/|$)/i)
  if (match?.[1] && hasLengthInRange(match[1], minDigits, maxDigits)) {
    return match[1]
  }
  const modalId = String(parsed.searchParams.get('modal_id') || '').trim()
  if (/^\d+$/.test(modalId) && hasLengthInRange(modalId, minDigits, maxDigits)) {
    return modalId
  }
  return ''
}

/**
 * Extract Xiaohongshu note ID from `/explore/<id>`, `/discovery/item/<id>`,
 * `/item/<id>`, or `/user/profile/<uid>/<id>`.
 * @param {unknown} value
 * @param {{ pattern?: RegExp }} [opts]
 * @returns {string}
 */
export function extractXhsNoteId(value, opts = {}) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*xiaohongshu\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.xhs,
  )
  if (!parsed) return ''
  const match = parsed.pathname.match(
    /(?:\/(?:explore|discovery\/item|item)|^\/user\/profile\/[^/]+)\/([A-Za-z0-9]+)(?:\/|$)/i,
  )
  const noteId = match?.[1] || ''
  if (!noteId) return ''
  if (opts.pattern && !opts.pattern.test(noteId)) return ''
  return noteId
}

/**
 * Extract WeChat Channels share code from exact `weixin.qq.com/sph/<code>`.
 * Rejects other subdomains (such as `mp.weixin.qq.com` or `channels.weixin.qq.com`) and non-`/sph/` paths.
 * @param {unknown} value
 * @returns {string}
 */
export function extractWeChatChannelsCode(value) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const parsed = parseHttpUrl(raw, /^weixin\.qq\.com(?:\/|\?|$)/i.test(raw))
  if (!parsed) return ''
  if (normalizeSocialHostname(parsed.hostname) !== 'weixin.qq.com') return ''
  const match = parsed.pathname.match(/^\/sph\/([A-Za-z0-9_-]{4,64})\/?$/)
  return match?.[1] || ''
}

/**
 * Extract Kuaishou video ID from `/short-video/<id>`, `/fw/photo/<id>`, or `/photo/<id>`.
 * @param {unknown} value
 * @returns {string}
 */
export function extractKuaishouVideoId(value) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:kuaishou|kwai|chenzhongtech|gifshow)\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.kuaishou,
  )
  if (!parsed) return ''
  const match = parsed.pathname.match(/^\/(?:short-video|fw\/photo|photo)\/([A-Za-z0-9_-]{6,32})(?:\/|$)/i)
  return match?.[1] || ''
}

/**
 * Extract Bilibili video ID (`BV...` or `av<digits>`) and optional part page (`1..999`).
 * Returns `null` for non-video URLs or out-of-range `?p=` parameters.
 * @param {unknown} value
 * @returns {{ id: string, page: number } | null}
 */
export function extractBilibiliVideoId(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*bilibili\.com(?:\/|\?|$)/i,
    ['bilibili.com'],
  )
  if (!parsed) return null
  let id = ''
  const bv = parsed.pathname.match(/^\/video\/(BV[A-Za-z0-9]{10})(?:\/|$)/)
  if (bv?.[1]) {
    id = bv[1]
  } else {
    const av = parsed.pathname.match(/^\/video\/av(\d{1,16})(?:\/|$)/i)
    if (av?.[1]) id = `av${av[1]}`
  }
  if (!id) return null
  const rawPage = String(parsed.searchParams.get('p') ?? '').trim()
  let page = 1
  if (rawPage) {
    if (!/^[1-9]\d{0,2}$/.test(rawPage)) return null
    page = Number(rawPage)
    if (page < 1 || page > 999) return null
  }
  return { id, page }
}

/**
 * Whether `value` is a TikTok share short link (`vm.tiktok.com/...`, `vt.tiktok.com/...`, or `tiktok.com/t/...`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTikTokShortUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*tiktok\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.tiktok,
  )
  if (!parsed) return false
  const host = normalizeSocialHostname(parsed.hostname)
  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  if (!trimmedPath) return false
  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return true
  return /^\/t\/[^/]+/i.test(parsed.pathname)
}

/**
 * Whether `value` is a Douyin short share link (`v.douyin.com/<code>`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDouyinShortUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  const parsed = parseHttpUrl(raw, /^v\.douyin\.com(?:\/|\?|$)/i.test(raw))
  if (!parsed) return false
  return normalizeSocialHostname(parsed.hostname) === 'v.douyin.com'
    && /^\/[A-Za-z0-9_-]{4,32}\/?$/.test(parsed.pathname)
}

/**
 * Whether `value` is a Xiaohongshu short link (`xhslink.com/...` or `xhslink.cn/...`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isXhsShortUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  const parsed = parseHttpUrl(raw, /^(?:xhslink\.(?:com|cn))(?:\/|\?|$)/i.test(raw))
  if (!parsed) return false
  const host = normalizeSocialHostname(parsed.hostname)
  return (host === 'xhslink.com' || host === 'xhslink.cn')
    && parsed.pathname.replace(/\//g, '').length > 0
}

/**
 * Whether `value` is a Kuaishou short share link (`v.kuaishou.com/...` or `/f/...`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isKuaishouShortUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  const parsed = parsePlatformUrl(
    raw,
    /^(?:[a-z0-9-]+\.)*(?:kuaishou|kwai|chenzhongtech|gifshow)\.com(?:\/|\?|$)/i,
    PLATFORM_HOST_DOMAINS.kuaishou,
  )
  if (!parsed) return false
  const host = normalizeSocialHostname(parsed.hostname)
  const trimmedPath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  if (!trimmedPath) return false
  if (host === 'v.kuaishou.com') return true
  return parsed.pathname.startsWith('/f/') && trimmedPath.length > 2
}

/**
 * Whether `value` is a Bilibili short link (`b23.tv/<code>`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isBilibiliShortUrl(value) {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false
  const parsed = parseHttpUrl(raw, /^b23\.tv(?:\/|\?|$)/i.test(raw))
  if (!parsed) return false
  return normalizeSocialHostname(parsed.hostname) === 'b23.tv'
    && /^\/[A-Za-z0-9_-]{4,32}\/?$/.test(parsed.pathname)
}

/**
 * Extract the embedded HTTP(S) URL from pasted social share copy (while leaving
 * standalone URLs or non-URL strings untouched).
 * @param {unknown} value
 * @returns {string}
 */
export function extractUrlFromShareText(value) {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  if (/^https?:\/\/\S+$/i.test(raw)) {
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return raw
    } catch {
      // fall through to embedded extraction
    }
  }
  const match = raw.match(/https?:\/\/[^\s\u4e00-\u9fa5<>'"()[\]{}]+/i)
  if (match?.[0]) {
    return match[0].replace(/[.,;!?)>。，；！？）》]+$/, '')
  }
  return raw
}

/**
 * Canonical post permalink synthesized from a known `(platform, id)` pair.
 * Deliberately limited to unambiguous formats (`youtube`, `tiktok`, `instagram`, `x`);
 * returns `''` otherwise so callers never fabricate broken links.
 * @param {unknown} platform
 * @param {unknown} rawId
 * @returns {string}
 */
export function synthesizedPostUrl(platform, rawId) {
  const slug = toContentPlatformId(platform)
  const id = typeof rawId === 'string' ? rawId.trim() : String(rawId ?? '').trim()
  if (!slug || !id) return ''
  if (slug === 'youtube') {
    return /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : ''
  }
  if (slug === 'tiktok') {
    return /^\d{15,25}$/.test(id) ? `https://www.tiktok.com/video/${id}` : ''
  }
  if (slug === 'instagram') {
    return /^[A-Za-z0-9_-]{5,}$/.test(id) && !/^\d+$/.test(id)
      ? `https://www.instagram.com/p/${id}`
      : ''
  }
  if (slug === 'x') {
    return /^\d{5,}$/.test(id) ? `https://x.com/i/status/${id}` : ''
  }
  return ''
}
