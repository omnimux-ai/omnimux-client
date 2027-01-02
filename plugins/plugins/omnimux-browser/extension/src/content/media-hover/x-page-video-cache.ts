/**
 * Page-local X/Twitter video variant cache shared between the passive MAIN-world
 * observer (`x-media-main.ts`) and the isolated content script (`actions.ts`).
 *
 * Layer 1 avoids any external API call when the page has already loaded tweet
 * data through its own GraphQL responses or SSR `<script data-graphql-request-stream>`
 * chunks, covering private/protected tweets, multi-video posts, and quotes.
 *
 * @module
 */

import { normalizePosterKey, xMediaIdFromPoster, type XVideoVariant } from './video-source.ts'

/** Element id holding the sanitized JSON cache inside the document. */
export const X_PAGE_VIDEO_CACHE_ID = 'omnimux-x-video-cache'

/** Bounded cache size so long feed scrolls never bloat the DOM node. */
export const MAX_CACHED_X_VIDEOS = 250

/** One cached video media entry extracted from X's own GraphQL/SSR payloads. */
export interface CachedXVideoEntry {
  tweetId: string
  poster: string
  mediaId?: string
  variants: XVideoVariant[]
}

const MAX_TRAVERSAL_DEPTH = 40
const SNOWFLAKE_ID_RE = /^\d{15,20}$/
const VARIANT_MEDIA_ID_RE = /\/(?:amplify_video|ext_tw_video)\/(\d{10,22})\//
const MP4_TYPE = 'video/mp4'
const HLS_TYPES = new Set(['application/x-mpegurl', 'application/vnd.apple.mpegurl'])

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

function baseContentType(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase()
}

function isSnowflakeId(value: unknown): value is string {
  return typeof value === 'string' && SNOWFLAKE_ID_RE.test(value.trim())
}

function readOwnTweetId(node: Record<string, unknown>): string | null {
  const legacy = asRecord(node.legacy)
  const isMediaNode = node.video_info !== undefined || node.media_url_https !== undefined
  if (isMediaNode) return null

  const isExplicitTweet = node.__typename === 'Tweet'
  const hasTweetLegacy = legacy !== null && (
    legacy.full_text !== undefined
    || legacy.extended_entities !== undefined
    || legacy.conversation_id_str !== undefined
  )
  const hasTweetText = node.full_text !== undefined || (typeof node.text === 'string' && node.id_str !== undefined)

  if (!isExplicitTweet && !hasTweetLegacy && !hasTweetText) return null

  if (isSnowflakeId(node.rest_id)) return node.rest_id.trim()
  if (legacy !== null && isSnowflakeId(legacy.id_str)) return legacy.id_str.trim()
  if (isSnowflakeId(node.id_str)) return node.id_str.trim()
  return null
}

function mediaIdFromVariants(variants: readonly XVideoVariant[]): string | null {
  for (const variant of variants) {
    const match = VARIANT_MEDIA_ID_RE.exec(variant.url)
    if (match !== null && match[1] !== undefined) return match[1]
  }
  return null
}

function readSafeVariants(videoInfo: Record<string, unknown>): XVideoVariant[] {
  const rawVariants = videoInfo.variants
  if (!Array.isArray(rawVariants)) return []
  const variants: XVideoVariant[] = []
  for (const raw of rawVariants) {
    const rec = asRecord(raw)
    if (rec === null) continue
    const url = asTrimmedString(rec.url)
    const contentType = asTrimmedString(rec.content_type)
    if (!isFetchableHttpUrl(url) || contentType === '') continue
    const baseType = baseContentType(contentType)
    if (baseType !== MP4_TYPE && !HLS_TYPES.has(baseType)) continue
    const rawBitrate = rec.bitrate
    const bitrate = typeof rawBitrate === 'number' && Number.isFinite(rawBitrate) && rawBitrate >= 0
      ? rawBitrate
      : 0
    variants.push({ url, contentType, bitrate })
  }
  return variants
}

function entryKey(entry: CachedXVideoEntry): string {
  return `${entry.tweetId}|${normalizePosterKey(entry.poster)}|${entry.mediaId ?? ''}`
}

function matchesMediaId(entry: CachedXVideoEntry, mediaId: string): boolean {
  if (entry.mediaId === mediaId) return true
  if (entry.poster !== '' && xMediaIdFromPoster(entry.poster) === mediaId) return true
  const marker = `/${mediaId}/`
  return entry.variants.some((variant) => variant.url.includes(marker))
}

function isValidCachedEntry(value: unknown): value is CachedXVideoEntry {
  const rec = asRecord(value)
  if (rec === null) return false
  if (typeof rec.tweetId !== 'string' || typeof rec.poster !== 'string') return false
  if (rec.mediaId !== undefined && typeof rec.mediaId !== 'string') return false
  if (!Array.isArray(rec.variants) || rec.variants.length === 0) return false
  for (const raw of rec.variants) {
    const variant = asRecord(raw)
    if (variant === null) return false
    const url = asTrimmedString(variant.url)
    const contentType = asTrimmedString(variant.contentType)
    const bitrate = variant.bitrate
    if (!isFetchableHttpUrl(url) || contentType === '') return false
    if (typeof bitrate !== 'number' || !Number.isFinite(bitrate) || bitrate < 0) return false
  }
  return true
}

/**
 * Extracts video media entries from any X GraphQL or SSR JSON payload.
 *
 * Tracks the active tweet id strictly on tweet-shaped nodes so user `rest_id`
 * and media `id_str` values never overwrite the owning tweet id.
 */
export function extractXVideosFromGraphqlPayload(payload: unknown): CachedXVideoEntry[] {
  const out: CachedXVideoEntry[] = []
  const seen = new Set<string>()
  const visited = new WeakSet<object>()

  const walk = (node: unknown, tweetId: string, depth: number): void => {
    if (depth > MAX_TRAVERSAL_DEPTH || node === null || typeof node !== 'object') return
    if (visited.has(node)) return
    visited.add(node)

    if (Array.isArray(node)) {
      for (const item of node) walk(item, tweetId, depth + 1)
      return
    }

    const rec = node as Record<string, unknown>
    const activeTweetId = readOwnTweetId(rec) ?? tweetId

    const videoInfo = asRecord(rec.video_info)
    if (videoInfo !== null) {
      const variants = readSafeVariants(videoInfo)
      if (variants.length > 0) {
        const rawPoster = asTrimmedString(rec.media_url_https)
        const poster = isFetchableHttpUrl(rawPoster) ? rawPoster : ''
        const rawMediaId = asTrimmedString(rec.id_str)
        const mediaId = /^\d{10,22}$/.test(rawMediaId)
          ? rawMediaId
          : (xMediaIdFromPoster(poster) ?? mediaIdFromVariants(variants) ?? '')
        const entry: CachedXVideoEntry = {
          tweetId: activeTweetId,
          poster,
          ...(mediaId !== '' ? { mediaId } : {}),
          variants,
        }
        const key = entryKey(entry)
        if (!seen.has(key)) {
          seen.add(key)
          out.push(entry)
        }
      }
      // Do not recurse into already-extracted video_info variants.
      for (const [key, value] of Object.entries(rec)) {
        if (key === 'video_info') continue
        walk(value, activeTweetId, depth + 1)
      }
      return
    }

    for (const value of Object.values(rec)) {
      walk(value, activeTweetId, depth + 1)
    }
  }

  walk(payload, '', 0)
  return out
}

/**
 * Merges incoming entries into the existing bounded cache, refreshing existing
 * keys to the end (LRU order) and evicting oldest entries past `limit`.
 */
export function mergeXVideoCache(
  existing: readonly CachedXVideoEntry[],
  incoming: readonly CachedXVideoEntry[],
  limit = MAX_CACHED_X_VIDEOS,
): CachedXVideoEntry[] {
  const byKey = new Map<string, CachedXVideoEntry>()
  for (const entry of existing) {
    byKey.set(entryKey(entry), entry)
  }
  for (const entry of incoming) {
    const key = entryKey(entry)
    byKey.delete(key)
    byKey.set(key, entry)
  }
  const merged = [...byKey.values()]
  if (merged.length <= limit) return merged
  return merged.slice(merged.length - limit)
}

/**
 * Reads and validates the page-local X video variant cache populated by
 * `x-media-main.js`. Returns `[]` when missing or unreadable.
 */
export function readPageXVideoCache(doc: Document | null): CachedXVideoEntry[] {
  if (doc === null) return []
  const node = doc.getElementById(X_PAGE_VIDEO_CACHE_ID)
  if (node === null) return []
  const raw = node.textContent
  if (typeof raw !== 'string' || raw.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    console.debug('[omnimux-browser] failed to parse page X video cache:', error)
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter(isValidCachedEntry)
}

/**
 * Looks up variants for one hovered X video from the page-local cache.
 *
 * Priority 1 matches within the owning `tweetId` (exact poster key, then exact
 * media id, then unambiguous single entry when media id does not conflict).
 * Priority 2 matches across tweets by exact poster key or exact media id
 * (handles reposts and media grids where wrapper link differs from origin id).
 */
export function xVariantsFromPageCache(
  entries: readonly CachedXVideoEntry[],
  tweetId: string | null,
  poster: string,
): XVideoVariant[] {
  if (entries.length === 0) return []
  const posterKey = normalizePosterKey(poster)
  const posterMediaId = xMediaIdFromPoster(poster)

  if (tweetId !== null && tweetId !== '') {
    const byTweet = entries.filter((entry) => entry.tweetId === tweetId)
    if (posterKey !== '') {
      const exactPoster = byTweet.find((entry) => entry.poster !== '' && normalizePosterKey(entry.poster) === posterKey)
      if (exactPoster !== undefined) return exactPoster.variants
    }
    if (posterMediaId !== null) {
      const exactMedia = byTweet.find((entry) => matchesMediaId(entry, posterMediaId))
      if (exactMedia !== undefined) return exactMedia.variants
    }
    if (byTweet.length === 1) {
      const only = byTweet[0]!
      if (posterMediaId === null || only.mediaId === undefined || only.mediaId === posterMediaId) {
        return only.variants
      }
    }
  }

  if (posterKey !== '') {
    const exactPoster = entries.find((entry) => entry.poster !== '' && normalizePosterKey(entry.poster) === posterKey)
    if (exactPoster !== undefined) return exactPoster.variants
  }
  if (posterMediaId !== null) {
    const exactMedia = entries.find((entry) => matchesMediaId(entry, posterMediaId))
    if (exactMedia !== undefined) return exactMedia.variants
  }
  return []
}
