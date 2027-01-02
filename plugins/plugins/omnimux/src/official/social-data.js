import {
  extractTikTokShopProductId,
  extractTikTokShopRegion as extractShopRegion,
} from '../../lib/host-kit.js'
import {
  extractTikTokVideoId,
  extractTweetId as extractTweetIdCore,
  extractUrlFromShareText,
  extractYouTubeChannelId as extractYouTubeChannelIdCore,
  extractYouTubeVideoId as extractYouTubeVideoIdCore,
  hostMatchesDomain,
  isTikTokShortUrl,
  toContentPlatformId,
} from 'dsh-ui-kit/social-platforms'
import { fetchPublicTweet } from './public-tweet.js'
import { RESEARCH_PRIMARY_PLATFORMS, fetchResearchVideo } from './research-video.js'
import { OmnimuxError, clientVersionTooOldError } from '../errors/omnimux-error.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'

export { extractShopRegion, extractTikTokShopProductId }

/** Complete catalog. Model ids match OmniMux social-data L3 pages. */
export const SOCIAL_DATA_CATALOG = Object.freeze({
  tiktok: Object.freeze({
    video: 'tiktok-video',
    user: 'tiktok-user',
    posts: 'tiktok-posts',
    search: 'tiktok-search',
    shop_product_link: 'tiktok-shop-product-link',
    shop_product: 'tiktok-shop-product-v3',
    shop_product_v1: 'tiktok-shop-product',
    shop_search: 'tiktok-shop-search',
    shop_seller_products: 'tiktok-shop-seller-products',
    shop_reviews: 'tiktok-shop-reviews',
    shop_shop_link: 'tiktok-shop-shop-link',
    shop_reviews_v2: 'tiktok-shop-reviews-v2',
    shop_categories: 'tiktok-shop-categories',
    shop_category_products: 'tiktok-shop-category-products',
    shop_live_products: 'tiktok-shop-live-products',
    shop_live_products_v2: 'tiktok-shop-live-products-v2',
    shop_creator: 'tiktok-shop-creator',
    live_room_id: 'tiktok-live-room-id',
    shop_search_v2: 'tiktok-shop-search-v2',
    shop_search_suggest: 'tiktok-shop-search-suggest',
    shop_seller_products_v2: 'tiktok-shop-seller-products-v2',
    creator_milestones: 'tiktok-creator-milestones',
    creator_search_insights: 'tiktok-creator-search-insights',
    creator_search_detail: 'tiktok-creator-search-detail',
    creator_search_trend: 'tiktok-creator-search-trend',
    creator_search_videos: 'tiktok-creator-search-videos',
  }),
  instagram: Object.freeze({
    post: 'instagram-post',
    user: 'instagram-user',
    posts: 'instagram-posts',
    search: 'instagram-search',
  }),
  youtube: Object.freeze({
    video: 'youtube-video',
    user: 'youtube-user',
    posts: 'youtube-posts',
    search: 'youtube-search',
  }),
  x: Object.freeze({
    tweet: 'x-tweet',
    user: 'x-user',
    posts: 'x-posts',
    search: 'x-search',
  }),
})

/**
 * Official docs put business params as top-level Chat Completions body fields
 * (not inside `messages`). Values come from tool `url` / `id` / `query`.
 *
 * Shop product detail needs both product_id and region — see
 * SOCIAL_DATA_EXTRA_FIELDS.
 */
export const SOCIAL_DATA_BUSINESS_FIELDS = Object.freeze({
  'tiktok/video': 'aweme_id',
  'tiktok/user': 'uniqueId',
  'tiktok/posts': 'unique_id',
  'tiktok/search': 'keyword',
  'tiktok/shop_product_link': 'share_link',
  'tiktok/shop_product': 'product_id',
  'tiktok/shop_product_v1': 'product_id',
  'tiktok/shop_search': 'search_word',
  'tiktok/shop_seller_products': 'seller_id',
  'tiktok/shop_reviews': 'product_id',
  'tiktok/shop_shop_link': 'share_link',
  'tiktok/shop_reviews_v2': 'product_id',
  'tiktok/shop_categories': 'region',
  'tiktok/shop_category_products': 'category_id',
  'tiktok/shop_live_products': 'room_id',
  'tiktok/shop_live_products_v2': 'room_id',
  'tiktok/shop_creator': 'creator_uid',
  'tiktok/live_room_id': 'live_room_url',
  'tiktok/shop_search_v2': 'search_word',
  'tiktok/shop_search_suggest': 'search_word',
  'tiktok/shop_seller_products_v2': 'seller_id',
  'tiktok/creator_milestones': 'user_id',
  'tiktok/creator_search_insights': 'keyword',
  'tiktok/creator_search_detail': 'query_id_str',
  'tiktok/creator_search_trend': 'query_id_str',
  'tiktok/creator_search_videos': 'keyword',
  'instagram/post': 'url',
  'instagram/user': 'username',
  'instagram/posts': 'username',
  'instagram/search': 'query',
  'youtube/video': 'video_id',
  'youtube/user': 'channel_id',
  'youtube/posts': 'channel_id',
  'youtube/search': 'search_query',
  'x/tweet': 'tweet_id',
  'x/user': 'screen_name',
  'x/posts': 'screen_name',
  'x/search': 'keyword',
})

/** Optional extra top-level body fields beyond the primary business field. */
export const SOCIAL_DATA_EXTRA_FIELDS = Object.freeze({
  'tiktok/posts': Object.freeze(['cursor']),
  'x/posts': Object.freeze(['cursor']),
  'youtube/posts': Object.freeze(['continuation_token']),
  'tiktok/shop_product': Object.freeze(['region']),
  'tiktok/shop_product_v1': Object.freeze(['region']),
  'tiktok/shop_search': Object.freeze(['region']),
  'tiktok/shop_seller_products': Object.freeze(['region']),
  'tiktok/shop_reviews': Object.freeze(['region']),
  'tiktok/shop_reviews_v2': Object.freeze(['region']),
  'tiktok/shop_search_v2': Object.freeze(['region']),
  'tiktok/shop_search_suggest': Object.freeze(['region']),
  'tiktok/shop_seller_products_v2': Object.freeze(['region']),
  'tiktok/shop_category_products': Object.freeze(['region']),
  'tiktok/shop_live_products': Object.freeze(['author_id']),
  'tiktok/shop_live_products_v2': Object.freeze(['author_id']),
})

const X_RESERVED_PATHS = new Set([
  'i',
  'home',
  'search',
  'explore',
  'intent',
  'share',
  'hashtag',
  'settings',
  'notifications',
  'messages',
  'compose',
  'login',
  'signup',
  'tos',
  'privacy',
])

/**
 * Extract a bare handle from a TikTok or X/Twitter profile URL.
 * Returns empty string for non-URLs, unknown hosts, or reserved app routes.
 * @param {'tiktok' | 'x'} platform
 * @param {string} value
 * @returns {string}
 */
export function extractSocialHandle(platform, value) {
  const raw = String(value || '').trim()
  if (!raw || !/^https?:\/\//i.test(raw)) return ''
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    return ''
  }
  const host = parsed.hostname.toLowerCase()
  if (platform === 'tiktok') {
    if (!hostMatchesDomain(host, 'tiktok.com')) return ''
    const match = /^\/@([^/?#]+)/.exec(parsed.pathname)
    return match?.[1] ? match[1].trim() : ''
  }
  if (platform === 'x') {
    if (!hostMatchesDomain(host, 'x.com') && !hostMatchesDomain(host, 'twitter.com')) return ''
    const seg = parsed.pathname.split('/').filter(Boolean)[0] || ''
    const clean = seg.replace(/^@/, '').trim()
    if (!clean || X_RESERVED_PATHS.has(clean.toLowerCase())) return ''
    return clean
  }
  return ''
}

const DEFAULT_SHOP_REGION = 'SG'
export const SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE = '社媒数据通道暂不可用，请稍后重试'

/**
 * @param {{ platform?: string, capability?: string, id?: string, url?: string, query?: string, region?: string, cursor?: string, continuation_token?: string }} args
 */
export function resolveSocialDataModel(args) {
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  const platform = String(safeArgs.platform || '').trim()
  const capability = String(safeArgs.capability || '').trim()
  const model = SOCIAL_DATA_CATALOG[platform]?.[capability]
  if (!model) {
    const validCaps = Object.keys(SOCIAL_DATA_CATALOG[platform] ?? {})
    const hint = validCaps.length > 0
      ? ` Valid capabilities for ${platform}: ${validCaps.join(', ')}.`
      : ` Valid platforms: ${Object.keys(SOCIAL_DATA_CATALOG).join(', ')}.`
    throw new OmnimuxError(
      'omnimux-invalid-request',
      `unsupported social data pair ${platform || '?'}/${capability || '?'}.${hint}`,
    )
  }
  const field = SOCIAL_DATA_BUSINESS_FIELDS[`${platform}/${capability}`]
  if (!field) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      `missing business field mapping for ${platform}/${capability}`,
    )
  }
  const value = resolveBusinessValue({ platform, capability, field, args: safeArgs })
  if (!value) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      `url, id, or query is required for ${platform}/${capability} (maps to ${field})`,
    )
  }
  const extras = resolveExtraFields({ platform, capability, args: safeArgs, value })
  return { model, platform, capability, field, value, extras }
}

/**
 * @param {{
 *   platform: string,
 *   capability: string,
 *   field: string,
 *   args: { id?: string, url?: string, query?: string, region?: string },
 * }} input
 */
export function resolveBusinessValue(input) {
  const id = String(input.args.id || '').trim()
  const url = String(input.args.url || '').trim()
  const query = String(input.args.query || '').trim()
  const { platform, capability, field } = input

  if (field === 'url') return url || id || ''
  if (field === 'share_link') return normalizeShopShareLink(url || id || query || '')
  if (field === 'region') return resolveShopRegion(input.args) || id || query || url || DEFAULT_SHOP_REGION
  if (field === 'live_room_url') return url || id || query || ''
  if (field === 'query' || field === 'keyword' || field === 'search_query' || field === 'search_word') {
    return query || id || url || ''
  }

  if (platform === 'x' && capability === 'tweet') {
    return extractTweetId(id) || extractTweetId(url) || id || ''
  }
  if (platform === 'tiktok' && capability === 'video') {
    return extractDigitsId(id) || extractTikTokAwemeId(url) || id || ''
  }
  if ((platform === 'x' || platform === 'tiktok') && capability === 'posts') {
    if (id) return id.replace(/^@/, '')
    if (url) {
      const extracted = extractSocialHandle(platform, url)
      if (extracted) return extracted
      return /^https?:\/\//i.test(url) ? '' : url.replace(/^@/, '')
    }
    return ''
  }
  if ((platform === 'x' || platform === 'tiktok') && capability === 'user') {
    if (id) return id.replace(/^@/, '')
    if (query) return query.replace(/^@/, '')
    if (url) {
      const extracted = extractSocialHandle(platform, url)
      if (extracted) return extracted
      return /^https?:\/\//i.test(url) ? '' : url.replace(/^@/, '')
    }
    return ''
  }
  if (platform === 'youtube' && capability === 'video') {
    return extractYouTubeVideoId(id) || extractYouTubeVideoId(url) || id || ''
  }
  if (platform === 'youtube' && (capability === 'user' || capability === 'posts')) {
    return extractYouTubeChannelId(id) || extractYouTubeChannelId(url) || id || url || ''
  }
  if (platform === 'tiktok' && (
    capability === 'shop_product' ||
    capability === 'shop_product_v1' ||
    capability === 'shop_reviews' ||
    capability === 'shop_reviews_v2'
  )) {
    return extractDigitsId(id) || extractTikTokShopProductId(url) || extractDigitsId(query) || id || ''
  }

  // profile / channel / seller style fields prefer bare id, then url/query fallback
  return id || query || url || ''
}

/**
 * @param {{
 *   platform: string,
 *   capability: string,
 *   args: { id?: string, url?: string, query?: string, region?: string, author_id?: string, authorId?: string },
 *   value: string,
 * }} input
 * @returns {Record<string, string>}
 */
export function resolveExtraFields(input) {
  const keys = SOCIAL_DATA_EXTRA_FIELDS[`${input.platform}/${input.capability}`] || []
  /** @type {Record<string, string>} */
  const out = {}
  for (const key of keys) {
    if (key === 'region') {
      const region = resolveShopRegion(input.args)
      if (region) out.region = region
    }
    if (key === 'author_id') {
      out.author_id = String(input.args?.author_id ?? input.args?.authorId ?? '0').trim()
    }
    if (key === 'cursor') {
      const cursor = String(input.args?.cursor ?? '').trim()
      if (cursor) out.cursor = cursor
    }
    if (key === 'continuation_token') {
      const token = String(input.args?.continuation_token ?? '').trim()
      if (token) out.continuation_token = token
    }
  }
  return out
}

/**
 * @param {{ id?: string, url?: string, query?: string, region?: string }} args
 */
export function resolveShopRegion(args) {
  const explicit = String(args.region || '').trim().toUpperCase()
  if (/^[A-Z]{2}$/.test(explicit)) return explicit
  const fromUrl = extractShopRegion(String(args.url || args.id || args.query || ''))
  if (fromUrl) return fromUrl
  return DEFAULT_SHOP_REGION
}

/**
 * Prefer a view/product link for the gateway product-link model: plain sg/pdp
 * share links often 400 upstream.
 * @param {string} value
 */
export function normalizeShopShareLink(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const productId = extractTikTokShopProductId(raw)
  if (!productId) return raw
  if (/shop\.tiktok\.com\/view\/product\//i.test(raw)) return raw
  const region = (extractShopRegion(raw) || DEFAULT_SHOP_REGION).toLowerCase()
  return `https://shop.tiktok.com/view/product/${productId}?region=${region}&locale=en`
}

/**
 * @param {string} value
 */
export function extractTweetId(value) {
  return extractTweetIdCore(value, { allowBareId: true, bareMinDigits: 5, minDigits: 1, maxDigits: 64 })
}

/**
 * @param {string} value
 */
export function extractTikTokAwemeId(value) {
  return extractTikTokVideoId(value, {
    allowBareId: true,
    bareMinDigits: 5,
    minDigits: 1,
    maxDigits: 64,
    allowShareParam: true,
  })
}

/**
 * @param {string} value
 */
export function extractYouTubeVideoId(value) {
  return extractYouTubeVideoIdCore(value, { allowBareId: true, minLength: 1, bareMinLength: 6, maxLength: 128 })
}

/**
 * Extract channel ID or handle from YouTube channel URL or bare id.
 * @param {string} value
 */
export function extractYouTubeChannelId(value) {
  return extractYouTubeChannelIdCore(value, { allowBareId: true, fallbackToRaw: true })
}

/**
 * @param {string} value
 */
function extractDigitsId(value) {
  const raw = String(value || '').trim()
  return /^\d{5,}$/.test(raw) ? raw : ''
}

const RETRY_WITH_RESEARCH_CODES = new Set([
  'omnimux-unconfigured',
  'CHANNEL_UNAVAILABLE',
  'omnimux-request-failed',
])

function isPublicHttpTarget(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * @param {{ withSk: Function, withPat?: Function, siteBaseUrl?: string }} client
 * @param {{ platform?: string, capability?: string, id?: string, url?: string, query?: string, region?: string, quality?: string }} args
 * @param {{ fetcher?: typeof fetch, signal?: AbortSignal, allowPublicTweet?: boolean, group?: string }} [options]
 */
export async function fetchSocialData(client, args, options = {}) {
  options.signal?.throwIfAborted()
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  const normalizedPlatform = toContentPlatformId(safeArgs.platform)
  const rawCapability = String(safeArgs.capability || '').trim()
  const capabilityOrDefault = rawCapability || 'video'
  const cleanUrl = extractUrlFromShareText(safeArgs.url || '')

  if (
    RESEARCH_PRIMARY_PLATFORMS.has(normalizedPlatform)
    && (capabilityOrDefault === 'video' || capabilityOrDefault === 'post')
  ) {
    return fetchResearchVideo(
      client,
      {
        ...safeArgs,
        platform: normalizedPlatform,
        capability: rawCapability || 'video',
        url: cleanUrl || safeArgs.url || safeArgs.id,
      },
      options,
    )
  }

  const hasExplicitId = Boolean(String(safeArgs.id || '').trim())
  let cleanHostname = ''
  if (cleanUrl) {
    try {
      cleanHostname = new URL(cleanUrl).hostname.toLowerCase()
    } catch {
      cleanHostname = ''
    }
  }
  const isResearchPreferredShortUrl = !hasExplicitId && Boolean(cleanUrl) && (
    (normalizedPlatform === 'tiktok' && capabilityOrDefault === 'video' && isTikTokShortUrl(cleanUrl))
    || (normalizedPlatform === 'instagram'
      && (capabilityOrDefault === 'post' || capabilityOrDefault === 'video')
      && hostMatchesDomain(cleanHostname, 'instagr.am'))
  )
  if (isResearchPreferredShortUrl && typeof client?.withPat === 'function') {
    try {
      return await fetchResearchVideo(
        client,
        {
          ...safeArgs,
          platform: normalizedPlatform,
          capability: rawCapability || (normalizedPlatform === 'instagram' ? 'post' : 'video'),
          url: cleanUrl,
        },
        options,
      )
    } catch (error) {
      if (options.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error
      if (error?.code !== 'needs-omnimux' && error?.code !== 'omnimux-unconfigured') {
        throw error
      }
      // Allow callers without an active PAT session (`needs-omnimux`) to keep
      // falling back through the legacy relay or workflow extractor.
    }
  }

  const { model, platform, capability, field, value, extras } = resolveSocialDataModel(safeArgs)
  if (platform === 'x' && capability === 'tweet' && options.allowPublicTweet !== false) {
    try {
      const data = await fetchPublicTweet(value, options)
      return { platform, capability, model, field, value, extras: extras || {}, source: 'x-public-embed', data }
    } catch (error) {
      if (options.signal?.aborted) options.signal.throwIfAborted()
      // Public embeds can be unavailable; keep the configured cloud resolver.
      if (error?.code !== 'omnimux-request-failed') throw error
    }
  }
  options.signal?.throwIfAborted()
  const explicitGroup = typeof options.group === 'string' ? options.group.trim() : ''
  try {
    const raw = await client.withSk('/v1/chat/completions', {
      method: 'POST',
      ...(explicitGroup ? { headers: { 'X-Omnimux-Group': explicitGroup } } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      body: {
        model,
        messages: [{ role: 'user', content: '.' }],
        [field]: value,
        ...(extras && typeof extras === 'object' ? extras : {}),
      },
    })
    return {
      platform,
      capability,
      model,
      field,
      value,
      extras: extras || {},
      data: pickSocialPayload(raw),
    }
  } catch (error) {
    if (options.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      throw error
    }
    let normalizedErr = error
    if (error?.code === 'CHANNEL_UNAVAILABLE') {
      normalizedErr = new OmnimuxError('CHANNEL_UNAVAILABLE', SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE, {
        status: error.status || 503,
        retryable: true,
      })
    } else if (error?.status === 405) {
      const remediation = `${platform}/${capability} (${model}) failed because the gateway route rejected the HTTP method (HTTP 405). Do not retry with modified queries or shell workarounds; report the server-side ${model} route method mismatch.`
      const rawMsg = typeof error?.message === 'string' && error.message.trim()
        ? error.message.trim()
        : 'Method Not Allowed'
      const msgBase = /\bHTTP\s+405\b/i.test(rawMsg) ? rawMsg : `${rawMsg} (HTTP 405)`
      normalizedErr = new OmnimuxError(error.code || 'omnimux-request-failed', `${msgBase}: ${remediation}`, {
        status: 405,
        retryable: false,
        remediation,
      })
    }
    const canFallbackToResearch = RETRY_WITH_RESEARCH_CODES.has(normalizedErr?.code)
      && normalizedErr?.retryable !== false
      && (platform === 'tiktok' || platform === 'instagram' || platform === 'x')
      && (capability === 'video' || capability === 'post' || capability === 'tweet')
      && isPublicHttpTarget(cleanUrl)
      && !(platform === 'tiktok' && /\/photo\/\d+/i.test(cleanUrl))
      && typeof client?.withPat === 'function'
    if (canFallbackToResearch) {
      try {
        return await fetchResearchVideo(client, { ...args, platform, capability, url: cleanUrl }, options)
      } catch (researchErr) {
        if (options.signal?.aborted || researchErr?.name === 'AbortError' || researchErr?.code === 'ABORT_ERR') {
          throw researchErr
        }
        // Preserve the original `withSk` error if the PAT fallback also fails.
      }
    }
    throw normalizedErr
  }
}

/**
 * Live OmniMux social-data often returns a TikHub-style envelope `{ code, data }`
 * rather than OpenAI `choices[].message.content`. Prefer `data`, then chat JSON.
 * @param {unknown} raw
 */
export function pickSocialPayload(raw) {
  const row = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {}
  const statuses = [row.code, row.status, row.status_code]
  const code = statuses.map(Number).find((value) => value >= 400 && value <= 599)
  const failedStatus = statuses.some((value) => {
    const numeric = Number(value)
    return numeric < 0 || numeric >= 400
      || /^(?:error|failed|failure|denied|forbidden|unauthorized|needs-omnimux|quota-exceeded|omnimux-unconfigured|client[-_]version[-_]too[-_]old|cli_version_too_old)$/i.test(String(value || '').trim())
  })
  const hasError = row.error && typeof row.error === 'object' ? Object.keys(row.error).length > 0 : Boolean(row.error)
  const failed = row.success === false || row.ok === false || failedStatus || hasError
  if (failed) {
    const failure = classifyQuotaFailure({ status: code, body: row })
    if (failure.kind === 'client-version-too-old') {
      throw clientVersionTooOldError(failure, { status: failure.status || 426 })
    }
    if (failure.kind === 'channel-unavailable') {
      throw new OmnimuxError(failure.code, SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE, {
        status: failure.status || 503,
        retryable: true,
      })
    }
    if (failure.kind === 'other' && failure.status === 405) {
      throw new OmnimuxError(failure.code, 'Method Not Allowed (HTTP 405)', {
        status: 405,
        retryable: false,
      })
    }
    throw new OmnimuxError(failure.code,
      failure.kind === 'other' ? '社媒采集服务返回失败，请稍后重试' : failure.message,
      { status: failure.status || 502 })
  }
  if (row.data && typeof row.data === 'object') return row.data

  const choices = Array.isArray(row.choices) ? row.choices : []
  const message = choices[0] && typeof choices[0] === 'object'
    ? /** @type {Record<string, unknown>} */ (choices[0]).message
    : undefined
  const content = message && typeof message === 'object'
    ? /** @type {Record<string, unknown>} */ (message).content
    : undefined
  if (typeof content === 'string' && content.trim()) {
    try {
      return JSON.parse(content)
    } catch {
      return { text: content }
    }
  }
  return { text: null }
}
