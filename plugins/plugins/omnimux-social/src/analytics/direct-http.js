import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../errors.js'
import { ANTI_BOT_CHALLENGE_SELECTOR, detectHumanAuthChallenge } from '../publish/adapters/common.js'
import { redactLogLine, sanitizeSafeHttpUrl } from '../redact.js'
import { cleanHandleSegment, parseHumanCount } from './collectors/common.js'
import { parseYouTubePayloads } from './collectors/youtube.js'

const MAX_HTML_BYTES = 6 * 1024 * 1024
const DEFAULT_FETCH_TIMEOUT_MS = 15_000
const YOUTUBE_HOSTS = Object.freeze(['youtube.com', 'youtu.be'])
const YOUTUBE_AUTH_GATE_HOSTS = Object.freeze(['accounts.google.com', 'consent.google.com'])

const DEFAULT_HEADERS = Object.freeze({
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
})

function hostMatchesDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function assertAllowedYouTubeUrl(rawUrl) {
  const safe = sanitizeSafeHttpUrl(rawUrl)
  if (!safe) {
    throw new SocialError('invalid-input', 'Valid YouTube URL is required for direct HTTP collection')
  }
  const parsed = new URL(safe)
  if (parsed.protocol !== 'https:') {
    throw new SocialError('insecure-endpoint', 'YouTube direct collection requires HTTPS URLs')
  }
  const host = parsed.hostname.toLowerCase()
  if (YOUTUBE_AUTH_GATE_HOSTS.some((domain) => hostMatchesDomain(host, domain)) || host === 'consent.youtube.com') {
    return { safeUrl: safe, preGateAuth: true }
  }
  if (!YOUTUBE_HOSTS.some((domain) => hostMatchesDomain(host, domain))) {
    throw new SocialError('invalid-input', `URL host "${host}" is outside YouTube allowlist`)
  }
  if (parsed.pathname.startsWith('/signin')) {
    return { safeUrl: safe, preGateAuth: true }
  }
  return { safeUrl: safe, preGateAuth: false }
}

function stripMarkupForAuthDetection(html) {
  return String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function readResponseTextBounded(response, maxBytes) {
  const reader = response?.body && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null
  if (!reader) {
    const html = await response.text()
    if (Buffer.byteLength(html, 'utf8') > maxBytes) {
      return { tooLarge: true, html: '' }
    }
    return { tooLarge: false, html }
  }
  const chunks = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength || value.length || 0
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { tooLarge: true, html: '' }
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock?.()
  }
  return { tooLarge: false, html: Buffer.concat(chunks).toString('utf8') }
}

function normalizeYouTubeChannelUrl(rawUrl) {
  const safe = sanitizeSafeHttpUrl(rawUrl)
  if (!safe) return ''
  try {
    const parsed = new URL(safe)
    const path = parsed.pathname.replace(/\/+$/, '') || '/'
    if (/^\/(?:@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)$/i.test(path)) {
      parsed.pathname = `${path}/videos`
    }
    return parsed.toString()
  } catch {
    return safe
  }
}

/**
 * Extract a balanced JSON object starting immediately after `marker` inside HTML/script text.
 */
export function extractBalancedJsonObject(text, marker) {
  if (typeof text !== 'string' || !marker) return null
  const idx = text.indexOf(marker)
  if (idx < 0) return null
  const openPos = text.indexOf('{', idx + marker.length)
  if (openPos < 0 || openPos - (idx + marker.length) > 48) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = openPos; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(openPos, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function decodeHtmlEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function readMetaContent(html, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const reA = new RegExp(`<meta[^>]+(?:property|name)=["']${escapedKey}["'][^>]+content=["']([^"']*)["']`, 'i')
  const reB = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escapedKey}["']`, 'i')
  const match = reA.exec(html) || reB.exec(html)
  return match ? decodeHtmlEntities(match[1]).trim() : ''
}

function readTitleTag(html) {
  const m = /<title[^>]*>([^<]*)<\/title>/i.exec(html)
  return m ? decodeHtmlEntities(m[1]).trim() : ''
}

function hasWafMarkup(html) {
  if (!html) return false
  const markerRe = /(?:class|id)=["'][^"']*(?:_wafchallengeid|waforiginalreid|cf-challenge-running|cf-turnstile)[^"']*["']|challenges\.cloudflare\.com|arkoselabs/i
  void ANTI_BOT_CHALLENGE_SELECTOR
  return markerRe.test(html)
}

function extractYouTubeVideoId(url) {
  try {
    const u = new URL(url)
    const v = u.searchParams.get('v')
    if (v && /^[A-Za-z0-9_-]{6,32}$/.test(v)) return v
    const m = u.pathname.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,32})/)
    if (m) return m[1]
    if (u.hostname.toLowerCase().includes('youtu.be')) {
      const seg = u.pathname.split('/').filter(Boolean)[0]
      if (seg && /^[A-Za-z0-9_-]{6,32}$/.test(seg)) return seg
    }
  } catch {
    return ''
  }
  return ''
}

async function fetchPublicHtml(fetchImpl, targetUrl, timeoutMs) {
  const check = assertAllowedYouTubeUrl(targetUrl)
  if (check.preGateAuth) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: 'YouTube 页面需要先通过登录或隐私确认，请完成账号授权后重试。',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetchImpl(check.safeUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: DEFAULT_HEADERS,
      signal: controller.signal,
    })
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'direct_http_network_error',
      message: redactLogLine(err instanceof Error ? err.message : String(err)),
    }
  } finally {
    clearTimeout(timer)
  }

  const finalUrl = response.url || check.safeUrl
  const finalCheck = assertAllowedYouTubeUrl(finalUrl)
  if (finalCheck.preGateAuth) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: 'YouTube 页面跳转至登录或同意确认页，需人工授权后重试。',
    }
  }

  if (response.status === 401 || response.status === 403 || response.status === 429) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: `YouTube 返回访问限制（HTTP ${response.status}），请在浏览器环境中登录或稍后重试。`,
    }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'direct_http_error',
      message: `YouTube HTTP 请求失败（HTTP ${response.status}）`,
    }
  }

  const contentLength = Number(response.headers?.get?.('content-length') || 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_HTML_BYTES) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'payload-too-large',
      message: 'YouTube 页面体积超出直接解析限制',
    }
  }

  const readOutcome = await readResponseTextBounded(response, MAX_HTML_BYTES)
  if (readOutcome.tooLarge) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'payload-too-large',
      message: 'YouTube 页面体积超出直接解析限制',
    }
  }
  const html = readOutcome.html

  const title = readTitleTag(html)
  const challenge = detectHumanAuthChallenge({
    url: finalUrl,
    title,
    text: stripMarkupForAuthDetection(html.slice(0, 16_000)).slice(0, 4_000),
    wafMarker: hasWafMarkup(html) ? 'anti_bot_waf_challenge' : '',
  })
  if (challenge.detected) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
    }
  }

  return { ok: true, url: finalUrl, title, html }
}

/**
 * Built-in pure-HTTP public adapter for YouTube channels & videos (0 browser launches).
 */
export function createYouTubeDirectAdapter({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  logger = undefined,
} = {}) {
  return {
    platform: 'youtube',

    async collectProfile({ target, safeProfileUrl, limit = 20 } = {}) {
      if (typeof fetchImpl !== 'function') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          message: 'HTTP fetch runtime unavailable',
        }
      }

      const rawUrl = safeProfileUrl || target?.profileUrl || ''
      const extId = cleanHandleSegment(target?.externalId)
      const handle = cleanHandleSegment(target?.handle || extId)
      const targetUrl = normalizeYouTubeChannelUrl(rawUrl)
        || (/^UC[\w-]{22}$/.test(extId)
          ? `https://www.youtube.com/channel/${extId}/videos`
          : (handle ? `https://www.youtube.com/@${encodeURIComponent(handle)}/videos` : ''))
      if (!targetUrl) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'invalid-input',
          message: 'Unable to resolve YouTube channel URL',
        }
      }

      const page = await fetchPublicHtml(fetchImpl, targetUrl, timeoutMs)
      if (!page.ok) return page

      const initialData = extractBalancedJsonObject(page.html, 'var ytInitialData =')
        || extractBalancedJsonObject(page.html, 'ytInitialData =')
      const parsed = initialData ? parseYouTubePayloads([], initialData, { target }) : { items: [], profileStats: null, profileInfo: null }
      const ogTitle = readMetaContent(page.html, 'og:title')
      const ogDesc = readMetaContent(page.html, 'og:description')
      const ogImg = sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:image'))
      const canonical = sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:url')) || targetUrl
      const canonicalMatch = canonical.match(/\/channel\/(UC[\w-]{22})/i)

      const profileInfo = {
        nickname: parsed.profileInfo?.nickname || ogTitle || null,
        handle: parsed.profileInfo?.handle || (handle ? `@${handle}` : null),
        avatarUrl: parsed.profileInfo?.avatarUrl || ogImg || null,
        bio: parsed.profileInfo?.bio || ogDesc || null,
        canonicalId: parsed.profileInfo?.canonicalId || canonicalMatch?.[1] || (/^UC[\w-]{22}$/.test(extId) ? extId : null),
        profileUrl: parsed.profileInfo?.profileUrl || canonical,
      }
      const profileStats = parsed.profileStats || {
        followerCount: null,
        followingCount: null,
        totalLikes: null,
        worksCount: null,
      }
      const items = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, limit)
      const hasProfile = Boolean(profileInfo.nickname || profileInfo.avatarUrl || profileInfo.canonicalId)
      const hasStats = profileStats.followerCount != null || profileStats.worksCount != null
      if (!hasProfile && !hasStats && items.length === 0) {
        logger?.debug?.('omnimux-social: youtube direct HTTP returned no structured payload', { targetUrl })
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_analytics_payload',
          message: 'YouTube 直连未解析出频道资料或作品数据',
        }
      }

      return {
        ok: true,
        status: 'ok',
        source: 'direct_http',
        reasonCode: null,
        profileStats,
        profileInfo,
        items,
        message: `Collected ${items.length} works from youtube via direct HTTP.`,
      }
    },

    async collectPost({ url } = {}) {
      if (typeof fetchImpl !== 'function') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          message: 'HTTP fetch runtime unavailable',
        }
      }

      const page = await fetchPublicHtml(fetchImpl, url, timeoutMs)
      if (!page.ok) return page

      const player = extractBalancedJsonObject(page.html, 'var ytInitialPlayerResponse =')
        || extractBalancedJsonObject(page.html, 'ytInitialPlayerResponse =')
      const initialData = extractBalancedJsonObject(page.html, 'var ytInitialData =')
        || extractBalancedJsonObject(page.html, 'ytInitialData =')
      const playabilityStatus = String(player?.playabilityStatus?.status || '').toUpperCase()
      if (playabilityStatus === 'LOGIN_REQUIRED' || playabilityStatus === 'UNPLAYABLE') {
        const reasonText = String(player?.playabilityStatus?.reason || '').trim()
        if (/sign in|login|confirm your age|bot/i.test(reasonText) || playabilityStatus === 'LOGIN_REQUIRED') {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: '该视频需要登录或人机验证后采集，请在「社媒运营」中登录对应账号后重试。',
          }
        }
      }

      const details = player?.videoDetails || null
      const parsed = initialData ? parseYouTubePayloads([], initialData) : { items: [], profileInfo: null }
      const wantedId = extractYouTubeVideoId(url) || String(details?.videoId || '').trim()
      const matchedItem = (wantedId
        ? (parsed.items || []).find((item) => String(item.itemId) === wantedId)
        : null) || (parsed.items || [])[0] || null

      const title = matchedItem?.title || details?.title || readMetaContent(page.html, 'og:title') || page.title || ''
      const text = matchedItem?.text || details?.shortDescription || readMetaContent(page.html, 'og:description') || title || ''
      const thumbs = details?.thumbnail?.thumbnails
      const detailThumb = Array.isArray(thumbs) && thumbs.length > 0
        ? sanitizeSafeHttpUrl(thumbs[thumbs.length - 1]?.url)
        : null
      const coverUrl = sanitizeSafeHttpUrl(matchedItem?.coverUrl)
        || detailThumb
        || sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:image'))
        || (wantedId ? `https://i.ytimg.com/vi/${wantedId}/hqdefault.jpg` : '')
      const videoUrl = sanitizeSafeHttpUrl(matchedItem?.videoUrl) || null
      const duration = matchedItem?.duration
        ?? (details?.lengthSeconds ? parseHumanCount(details.lengthSeconds) : null)
      const viewCount = matchedItem?.viewCount ?? (details?.viewCount ? parseHumanCount(details.viewCount) : null)

      if (!title && !text && !coverUrl && !details?.videoId) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_analytics_payload',
          message: '未能从 youtube 帖子页面直接解析出有效内容。',
        }
      }

      const authorName = details?.author || parsed.profileInfo?.nickname || readMetaContent(page.html, 'author') || ''
      const microformat = player?.microformat?.playerMicroformatRenderer || null
      const postedAtRaw = microformat?.publishDate || microformat?.uploadDate || null
      const postedAtMs = postedAtRaw ? Date.parse(postedAtRaw) : NaN

      return {
        ok: true,
        status: 'ok',
        source: 'direct_http',
        data: {
          title: String(title || '').trim(),
          text: String(text || '').trim(),
          cover_url: coverUrl,
          video_url: videoUrl,
          images: [],
          duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
          posted_at: Number.isFinite(postedAtMs) ? new Date(postedAtMs).toISOString() : null,
          type: 'video',
          author: {
            name: String(authorName || '').trim(),
            handle: parsed.profileInfo?.handle || cleanHandleSegment(authorName) || '',
            avatar: sanitizeSafeHttpUrl(parsed.profileInfo?.avatarUrl) || '',
          },
          stats: {
            views: viewCount ?? null,
            likes: matchedItem?.likeCount ?? null,
            comments: matchedItem?.commentCount ?? null,
            shares: matchedItem?.shareCount ?? null,
            saves: matchedItem?.collectCount ?? null,
          },
        },
      }
    },
  }
}

/**
 * Registry holding direct HTTP (browserless) platform adapters.
 * Ships with clean-room public YouTube support and allows compliant runtime
 * registration for additional private/external adapters without embedding
 * reverse-engineered signatures in the public repository.
 */
export function createDirectTransportRegistry({
  fetchImpl = globalThis.fetch,
  logger = undefined,
} = {}) {
  const adapters = new Map()
  adapters.set('youtube', createYouTubeDirectAdapter({ fetchImpl, logger }))

  return {
    register(platform, adapter) {
      const canonical = normalizePlatformId(platform)
      if (!canonical) {
        throw new SocialError('invalid-input', `Cannot register direct adapter for unknown platform "${platform}"`)
      }
      if (!adapter || (typeof adapter.collectProfile !== 'function' && typeof adapter.collectPost !== 'function')) {
        throw new SocialError('invalid-input', 'Direct transport adapter must implement collectProfile or collectPost')
      }
      adapters.set(canonical, adapter)
    },

    get(platform) {
      const canonical = normalizePlatformId(platform)
      return adapters.get(canonical) || null
    },

    has(platform, operation = 'target_profile') {
      const canonical = normalizePlatformId(platform)
      const adapter = adapters.get(canonical)
      if (!adapter) return false
      const op = String(operation || '').toLowerCase()
      if (op === 'target_post' || op === 'post' || op === 'collect_post') {
        return typeof adapter.collectPost === 'function'
      }
      return typeof adapter.collectProfile === 'function'
    },

    listPlatforms() {
      return [...adapters.keys()]
    },
  }
}
