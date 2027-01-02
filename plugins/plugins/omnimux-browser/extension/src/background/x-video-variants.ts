/**
 * Worker-side lookup of one X post's public media payload.
 *
 * Why this lives in the worker: both `cdn.syndication.twimg.com` (refuses
 * non-embed origins) and the public FxTwitter fallback are fetched from the
 * background worker with `credentials: 'omit'`.
 *
 * Layer 2 resolution order:
 *   1. `https://api.fxtwitter.com/i/status/<id>` (public, no-key JSON, normalized
 *      into the canonical `mediaDetails` / `quoted_tweet` shape).
 *   2. `https://cdn.syndication.twimg.com/tweet-result?id=<id>&token=...&lang=en`
 *      retained as secondary fallback if FxTwitter fails.
 *
 * Only a successful lookup is cached: a transient failure never pins the user's
 * next press to a remembered error.
 *
 * @module
 */

/** Public tweet-payload endpoint used by X's embedded timelines (secondary fallback). */
const SYNDICATION_ENDPOINT = 'https://cdn.syndication.twimg.com/tweet-result'

/** Public no-key tweet-payload endpoint (primary Layer 2 source while syndication returns 403). */
const FXTWITTER_ENDPOINT = 'https://api.fxtwitter.com/i/status'

/** How long one successful payload stays cached, in ms. */
const CACHE_TTL_MS = 60_000

/** How many posts stay cached; the oldest entry is evicted first. */
const CACHE_LIMIT = 24

/** Budget for the primary FxTwitter request, in ms. */
const FXTWITTER_TIMEOUT_MS = 5_000

/** Budget for the secondary syndication fallback request, in ms. */
const SYNDICATION_TIMEOUT_MS = 4_000

/** Everything the lookup needs from the environment. */
export interface XVariantLookupDeps {
  /** `fetch` bound to the worker's global scope. */
  fetch: typeof fetch
  /** Clock; tests inject a fake. */
  now?: () => number
}

/** The answer one lookup produces. */
export type XVariantLookup =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: 'invalid-request' | 'fetch-failed' } }

/** Whether a value is a plausible X post id. */
export function isValidTweetId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{5,25}$/.test(value)
}

/**
 * The public syndication token for one post id.
 *
 * X's embedder derives it from the numeric id, so it is a pure function of the
 * id and needs no secret.
 */
export function syndicationToken(tweetId: string): string {
  return ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '')
}

/** The absolute syndication payload URL for one post. */
export function tweetResultUrl(tweetId: string, lang = 'en'): string {
  return `${SYNDICATION_ENDPOINT}?id=${encodeURIComponent(tweetId)}&token=${syndicationToken(tweetId)}&lang=${lang}`
}

/** The absolute FxTwitter status URL for one post. */
export function fxTwitterStatusUrl(tweetId: string): string {
  return `${FXTWITTER_ENDPOINT}/${encodeURIComponent(tweetId)}`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isFetchableHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function normalizeFxMediaVariants(item: Record<string, unknown>): Array<{ url: string; content_type: string; bitrate: number }> {
  const variants: Array<{ url: string; content_type: string; bitrate: number }> = []
  if (Array.isArray(item.variants) && item.variants.length > 0) {
    for (const raw of item.variants) {
      const rec = asRecord(raw)
      if (rec === null) continue
      const url = asTrimmedString(rec.url)
      const contentType = asTrimmedString(rec.content_type)
      if (!isFetchableHttpUrl(url) || contentType === '') continue
      const bitrate = typeof rec.bitrate === 'number' && Number.isFinite(rec.bitrate) && rec.bitrate >= 0
        ? rec.bitrate
        : 0
      variants.push({ url, content_type: contentType, bitrate })
    }
    if (variants.length > 0) return variants
  }

  if (Array.isArray(item.formats) && item.formats.length > 0) {
    for (const raw of item.formats) {
      const rec = asRecord(raw)
      if (rec === null) continue
      const url = asTrimmedString(rec.url)
      if (!isFetchableHttpUrl(url)) continue
      const container = asTrimmedString(rec.container).toLowerCase()
      const contentType = container === 'm3u8'
        ? 'application/x-mpegURL'
        : container === 'mp4' || container === ''
          ? 'video/mp4'
          : `video/${container}`
      const bitrate = typeof rec.bitrate === 'number' && Number.isFinite(rec.bitrate) && rec.bitrate >= 0
        ? rec.bitrate
        : 0
      variants.push({ url, content_type: contentType, bitrate })
    }
    if (variants.length > 0) return variants
  }

  const directUrl = asTrimmedString(item.url)
  if (isFetchableHttpUrl(directUrl)) {
    const rawFormat = asTrimmedString(item.format)
    variants.push({ url: directUrl, content_type: rawFormat !== '' ? rawFormat : 'video/mp4', bitrate: 0 })
  }
  return variants
}

function normalizeFxTweetNode(node: Record<string, unknown>, depth: number): Record<string, unknown> {
  const mediaContainer = asRecord(node.media)
  const rawItems: unknown[] = []
  if (mediaContainer !== null) {
    if (Array.isArray(mediaContainer.all)) {
      rawItems.push(...mediaContainer.all)
    } else {
      if (Array.isArray(mediaContainer.videos)) rawItems.push(...mediaContainer.videos)
      if (Array.isArray(mediaContainer.photos)) rawItems.push(...mediaContainer.photos)
    }
  }

  const mediaDetails: Record<string, unknown>[] = []
  for (const rawItem of rawItems) {
    const item = asRecord(rawItem)
    if (item === null) continue
    const itemType = asTrimmedString(item.type).toLowerCase()
    if (itemType === 'video' || itemType === 'gif' || itemType === 'animated_gif') {
      const variants = normalizeFxMediaVariants(item)
      const thumbnailUrl = asTrimmedString(item.thumbnail_url)
      const mediaId = asTrimmedString(item.id)
      const durationSec = item.duration
      const videoInfo: Record<string, unknown> = { variants }
      if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
        videoInfo.duration_millis = Math.round(durationSec * 1000)
      }
      mediaDetails.push({
        type: itemType === 'video' ? 'video' : 'animated_gif',
        ...(mediaId !== '' ? { id_str: mediaId } : {}),
        ...(isFetchableHttpUrl(thumbnailUrl) ? { media_url_https: thumbnailUrl } : {}),
        video_info: videoInfo,
      })
    } else if (itemType === 'photo') {
      const photoUrl = asTrimmedString(item.url)
      if (isFetchableHttpUrl(photoUrl)) {
        mediaDetails.push({ type: 'photo', media_url_https: photoUrl })
      }
    }
  }

  const idStr = asTrimmedString(node.id)
  const rawText = asRecord(node.raw_text)
  const text = asTrimmedString(node.text) || asTrimmedString(rawText?.text)
  const createdAt = asTrimmedString(node.created_at)
  const author = asRecord(node.author)

  const normalized: Record<string, unknown> = {
    ...(idStr !== '' ? { id_str: idStr } : {}),
    ...(text !== '' ? { text } : {}),
    ...(createdAt !== '' ? { created_at: createdAt } : {}),
    mediaDetails,
  }
  if (author !== null) {
    const name = asTrimmedString(author.name)
    const screenName = asTrimmedString(author.screen_name)
    const avatarUrl = asTrimmedString(author.avatar_url)
    normalized.user = {
      ...(name !== '' ? { name } : {}),
      ...(screenName !== '' ? { screen_name: screenName } : {}),
      ...(isFetchableHttpUrl(avatarUrl) ? { profile_image_url_https: avatarUrl } : {}),
    }
  }
  if (depth === 0) {
    const quote = asRecord(node.quote)
    if (quote !== null) {
      normalized.quoted_tweet = normalizeFxTweetNode(quote, 1)
    }
  }
  return normalized
}

/**
 * Normalizes an FxTwitter status JSON payload into the canonical `tweet-result`
 * shape consumed by `xVariantsOfTweetResult` and `extractSyndicationMedia`.
 *
 * Returns `null` when the payload reports a non-200 status, omits tweet data,
 * or carries a mismatched tweet id.
 */
export function normalizeFxTwitterToTweetResult(
  payload: unknown,
  expectedTweetId?: string,
): Record<string, unknown> | null {
  const root = asRecord(payload)
  if (root === null) return null
  if (root.code !== undefined && root.code !== 200) return null
  const tweetNode = asRecord(root.tweet) ?? asRecord(root.status)
  if (tweetNode === null) return null
  if (expectedTweetId !== undefined) {
    const actualId = asTrimmedString(tweetNode.id)
    if (actualId !== '' && actualId !== expectedTweetId) return null
  }
  return normalizeFxTweetNode(tweetNode, 0)
}

function isUsableSyndicationResult(payload: unknown): payload is Record<string, unknown> {
  const root = asRecord(payload)
  if (root === null) return false
  return typeof root.id_str === 'string' || Array.isArray(root.mediaDetails)
}

/**
 * Creates the cached lookup the worker routes `DSH_X_VIDEO_VARIANTS` through.
 *
 * Tries FxTwitter first (credential-free) and falls back to the public
 * syndication endpoint. Only a successful fetch is cached.
 */
export function createXVariantLookup(
  deps: XVariantLookupDeps,
  options: { cacheTtlMs?: number; cacheLimit?: number } = {},
): (tweetId: unknown) => Promise<XVariantLookup> {
  const ttl = options.cacheTtlMs ?? CACHE_TTL_MS
  const limit = options.cacheLimit ?? CACHE_LIMIT
  const now = deps.now ?? (() => Date.now())
  const cache = new Map<string, { at: number; result: unknown }>()

  const fetchJson = async (url: string, timeoutMs: number): Promise<unknown | null> => {
    let response: Response
    try {
      response = await deps.fetch(url, {
        credentials: 'omit',
        signal: timeoutSignal(timeoutMs),
        headers: { accept: 'application/json' },
      })
    } catch (error) {
      console.debug('[omnimux-browser] X variant fetch failed:', url, error)
      return null
    }
    if (!response.ok) {
      console.debug('[omnimux-browser] X variant fetch returned non-OK status:', url, response.status)
      return null
    }
    try {
      return await response.json()
    } catch (error) {
      console.debug('[omnimux-browser] X variant response was invalid JSON:', url, error)
      return null
    }
  }

  return async (tweetId: unknown): Promise<XVariantLookup> => {
    if (!isValidTweetId(tweetId)) return { ok: false, error: { code: 'invalid-request' } }

    const cached = cache.get(tweetId)
    if (cached !== undefined && now() - cached.at < ttl) return { ok: true, result: cached.result }

    let result: Record<string, unknown> | null = null
    const fxRaw = await fetchJson(fxTwitterStatusUrl(tweetId), FXTWITTER_TIMEOUT_MS)
    if (fxRaw !== null) {
      result = normalizeFxTwitterToTweetResult(fxRaw, tweetId)
    }

    if (result === null) {
      const syndRaw = await fetchJson(tweetResultUrl(tweetId), SYNDICATION_TIMEOUT_MS)
      if (isUsableSyndicationResult(syndRaw)) {
        result = syndRaw
      }
    }

    if (result === null) return { ok: false, error: { code: 'fetch-failed' } }

    cache.delete(tweetId)
    cache.set(tweetId, { at: now(), result })
    while (cache.size > limit) {
      const oldest = cache.keys().next()
      if (oldest.done === true) break
      cache.delete(oldest.value)
    }
    return { ok: true, result }
  }
}

/** An abort signal that fires after `ms`, or `undefined` where unsupported. */
function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms)
  }
  return undefined
}
