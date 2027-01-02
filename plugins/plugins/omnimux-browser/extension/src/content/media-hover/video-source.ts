/**
 * Real video-source resolution behind a media element.
 *
 * Modern players hand the page a `blob:` Media Source handle: on X the `<video>`
 * carries no `http(s)` playable address at all, only a poster thumbnail. A
 * download that trusts the element therefore saves a jpg and believes it saved
 * a video. The actual bytes live elsewhere — progressive `video/mp4` variants
 * come from the public syndication payload (fetched by the background worker,
 * keyed by the tweet id), while the page's own resource timings expose the HLS
 * playlists the player is streaming.
 *
 * This module turns those inputs into candidates and answers one question:
 * which URL is the video? It is pure data in, pure data out — no `chrome.*`, no
 * global `document`, no network, no `performance` reads unless a caller omits
 * the entry list. The caller owns the fetch, the choice and the download.
 *
 * A candidate describes its `kind`, not its downloadability. HLS is reported as
 * `hls` even when it is the only source: a playlist is not a video file, and the
 * caller must decide to show a page-reference hint rather than save it as one.
 *
 * @module
 */

import { isFetchableUrl, toAbsoluteUrl } from './payload.ts'

/** One address a media element can be downloaded from. */
export interface VideoSourceCandidate {
  /** Absolute `http(s)` address. */
  url: string
  kind: 'mp4' | 'hls'
  /** Where the address was observed; only `x-syndication` comes from a network call. */
  origin: 'x-syndication' | 'meta' | 'element' | 'performance'
  width?: number
  height?: number
  bitrate?: number
}

/** One progressive/HLS stream offered by the syndication `video_info`. */
export interface XVideoVariant {
  url: string
  contentType: string
  /** Bits per second; `0` when the payload omits it (HLS playlists do). */
  bitrate: number
}

/** Content types that identify a playlist rather than a progressive file. */
const HLS_CONTENT_TYPES = new Set(['application/x-mpegurl', 'application/vnd.apple.mpegurl'])

/** The only progressive container this module claims to download. */
const MP4_CONTENT_TYPE = 'video/mp4'

/** Poster path segment that encodes the X media id of a tweet video. */
const X_MEDIA_ID_PATTERN = /(?:amplify_video_thumb|ext_tw_video_thumb)\/(\d+)(?:\/|$)/

/** The tweet id segment of an X status link. Snowflake ids are 15–20 digits. */
const X_STATUS_ID_PATTERN = /\/status\/(\d{15,20})(?!\d)/

/**
 * Tweet containers in both legacy (`article[data-testid="tweet"]`) and current
 * X markup (`<div role="article">`, `<article>`, and embedded quote cards
 * marked by `[data-slot="embedded-tweet-frame"]` / `[role="link"][data-href]`).
 */
const X_TWEET_CONTAINER_SELECTOR = [
  'article[data-testid="tweet"]',
  '[data-slot="embedded-tweet-frame"]',
  '[role="link"][data-href*="/status/"]',
  'article',
  '[role="article"]',
].join(', ')

/** Nested tweet boundaries whose own status links must not be claimed by an outer tweet. */
const X_NESTED_TWEET_SELECTOR = [
  'article[data-testid="tweet"]',
  '[data-slot="embedded-tweet-frame"]',
  '[role="link"][data-href*="/status/"]',
  'article',
  '[role="article"]',
].join(', ')

/** Explicit per-tweet boundaries that never inherit an enclosing outer tweet's id. */
const X_STRICT_TWEET_BOUNDARY_SELECTOR = [
  'article[data-testid="tweet"]',
  '[data-slot="embedded-tweet-frame"]',
  '[role="link"][data-href*="/status/"]',
].join(', ')

/** Trailing image format extension stripped when matching X poster URLs. */
const POSTER_IMAGE_EXTENSION_PATTERN = /\.(?:jpe?g|png|webp)$/i

/** The first status link inside a tweet container is the tweet's own permalink. */
const X_STATUS_LINK_SELECTOR = 'a[href*="/status/"]'

/** The resource-timing init segment lives under `/0/0/` and is not a video. */
const INIT_SEGMENT_PATTERN = /\/0\/0(?:\/|$)/

/** Dimensions embedded in a CDN path such as `.../avc1/1920x1080/...`. */
const PATH_DIMENSIONS_PATTERN = /(?:^|\/)(\d{2,5})x(\d{2,5})(?:\/|$)/

/**
 * Video declarations, in the order the page exposes them.
 *
 * `og:video:secure_url` outranks `og:video:url` / `og:video`, and the Twitter
 * player stream is checked last because it is frequently an embed URL rather
 * than a file.
 */
const META_VIDEO_SELECTORS = [
  'meta[property="og:video:secure_url"]',
  'meta[property="og:video:url"]',
  'meta[property="og:video"]',
  'meta[name="twitter:player:stream"]',
] as const

/** Lower bound used when a candidate has no measured dimension. */
const MISSING_METRIC = -1

/**
 * Extracts the X media id encoded in a video poster.
 *
 * @param poster - Absolute or relative poster address.
 * @returns The numeric media id, or `null` when the poster is not an X video thumbnail.
 */
export function xMediaIdFromPoster(poster: string): string | null {
  const match = X_MEDIA_ID_PATTERN.exec(poster.trim())
  return match === null ? null : (match[1] ?? null)
}

/**
 * Reads the tweet id the hovered video belongs to.
 *
 * Checks an enclosing direct `/status/` link first (media grids), then walks
 * upward from the nearest tweet container — supporting both legacy
 * `article[data-testid="tweet"]` and current X `<article>` / `[role="article"]`
 * / `[data-slot="embedded-tweet-frame"]` cards without letting an outer post
 * claim a nested quote's link or vice versa. Without an enclosing tweet card
 * (or on a focal status article without a self-link), the page address is used.
 *
 * @param video - The hovered `<video>` or poster `<img>` element.
 * @param pageUrl - Address of the page the element was found on.
 * @returns The tweet id, or `null` when neither the card nor the page has one.
 */
export function xTweetIdOf(video: Element, pageUrl: string): string | null {
  const directLink = video.closest(X_STATUS_LINK_SELECTOR)
  if (directLink !== null) {
    const directId = statusIdOf(directLink.getAttribute('href') ?? '')
    if (directId !== null) return directId
  }

  let cursor: Element | null = video.closest(X_TWEET_CONTAINER_SELECTOR)
  let insideStrictBoundary = false
  let insideNestedArticle = false
  while (cursor !== null) {
    const id = statusIdInTweetContainer(cursor)
    if (id !== null) return id

    if (cursor.matches(X_STRICT_TWEET_BOUNDARY_SELECTOR)) {
      insideStrictBoundary = true
      break
    }

    const parentContainer = cursor.parentElement?.closest(X_TWEET_CONTAINER_SELECTOR) ?? null
    const cursorIsRoleArticle = cursor.matches('[role="article"]')
    const parentIsArticleBoundary = parentContainer !== null
      && (parentContainer.localName === 'article' || parentContainer.matches('[role="article"]'))
    if (
      (cursor.localName === 'article' && parentContainer !== null && parentContainer.localName === 'article')
      || (cursorIsRoleArticle && parentIsArticleBoundary)
    ) {
      insideNestedArticle = true
      break
    }
    cursor = parentContainer
  }

  if (insideStrictBoundary || insideNestedArticle) return null
  return statusIdOf(pageUrl)
}

/**
 * Canonical comparison key for a poster address.
 *
 * X serves live `<video poster>` URLs as `.../img/abc?format=jpg&name=medium`
 * (no path extension), while the syndication `media_url_https` reports
 * `.../img/abc.jpg`. Stripping query/hash and trailing image extensions aligns
 * both spellings without colliding distinct media entries.
 */
export function normalizePosterKey(url: string): string {
  return stripQueryAndHash(url.trim()).replace(POSTER_IMAGE_EXTENSION_PATTERN, '')
}

/**
 * Lists the video variants the syndication payload offers for one poster.
 *
 * The poster is the identity key: `mediaDetails[].media_url_https` names it
 * (with or without `.jpg` / query string), which is how a multi-video tweet is
 * disambiguated. When no entry in `mediaDetails` matches, an exact poster match
 * inside `quoted_tweet.mediaDetails` is checked next; otherwise a payload with
 * exactly one `video_info` is unambiguous and is used.
 *
 * @param payload - Parsed `tweet-result` JSON, of unknown shape on purpose.
 * @param poster - The hovered video's poster address.
 * @returns The variants, or `[]` when the payload cannot identify a video.
 */
export function xVariantsOfTweetResult(payload: unknown, poster: string): XVideoVariant[] {
  const root = asRecord(payload)
  if (root === null) return []

  const posterKey = normalizePosterKey(poster)
  const posterMediaId = xMediaIdFromPoster(poster)
  const primary = matchMediaDetails(root.mediaDetails, posterKey, posterMediaId)
  if (primary.matched) return primary.variants

  if (posterKey !== '' || posterMediaId !== null) {
    const quoted = asRecord(root.quoted_tweet)
    if (quoted !== null) {
      const fromQuoted = matchMediaDetails(quoted.mediaDetails, posterKey, posterMediaId)
      if (fromQuoted.matched) return fromQuoted.variants
    }
  }

  return primary.unclaimed.length === 1 ? (primary.unclaimed[0] ?? []) : []
}

/**
 * Picks the best variant offered by a syndication payload.
 *
 * Preference is progressive mp4 first (highest bitrate), then the HLS manifest
 * — never the other way around, because a playlist cannot be saved as a video.
 *
 * @param variants - Variants parsed from {@link xVariantsOfTweetResult}.
 * @returns The chosen variant, or `null` when none is an `http(s)` stream.
 */
export function pickXVideoVariant(variants: readonly XVideoVariant[]): XVideoVariant | null {
  let bestMp4: XVideoVariant | null = null
  let bestHls: XVideoVariant | null = null
  for (const variant of variants) {
    if (!isFetchableUrl(variant.url)) continue
    const contentType = baseContentType(variant.contentType)
    if (contentType === MP4_CONTENT_TYPE) {
      if (bestMp4 === null || variant.bitrate > bestMp4.bitrate) bestMp4 = variant
    } else if (HLS_CONTENT_TYPES.has(contentType)) {
      if (bestHls === null || variant.bitrate > bestHls.bitrate) bestHls = variant
    }
  }
  return bestMp4 ?? bestHls
}

/**
 * Collects video addresses the element itself (or its page head) declares.
 *
 * Covers the direct `<video src>` / `currentSrc`, every `<source>` with its
 * `type` hint, and the page's `og:video` / `twitter:player:stream` metadata.
 * Relative addresses resolve against the page, not the extension origin. Blob
 * and data URLs are rejected: they are page-scoped handles, not downloads.
 *
 * @param video - The hovered `<video>` element (any element is tolerated).
 * @param pageUrl - Address of the containing page, used to absolutise.
 * @returns Candidates in declaration order, de-duplicated by address.
 */
export function videoCandidatesFromElement(video: Element, pageUrl: string): VideoSourceCandidate[] {
  const candidates: VideoSourceCandidate[] = []
  const seen = new Set<string>()
  const dimensions = intrinsicVideoSize(video)

  const push = (
    raw: string | null,
    origin: VideoSourceCandidate['origin'],
    contentTypeHint: string | null,
    size?: { width?: number; height?: number },
  ): void => {
    if (raw === null || raw.trim() === '') return
    const url = toAbsoluteUrl(raw, pageUrl)
    if (url === '' || !isFetchableUrl(url) || seen.has(url)) return
    const kind = candidateKindOf(url, contentTypeHint)
    if (kind === null) return
    seen.add(url)
    candidates.push({ url, kind, origin, ...size })
  }

  for (const raw of directVideoSources(video)) {
    push(raw, 'element', null, dimensions)
  }
  for (const source of video.querySelectorAll('source')) {
    push(source.getAttribute('src'), 'element', source.getAttribute('type'))
  }

  const document = video.ownerDocument
  if (document !== null) {
    for (const selector of META_VIDEO_SELECTORS) {
      const meta = document.querySelector(selector)
      if (meta === null) continue
      push(meta.getAttribute('content'), 'meta', null)
    }
  }
  return candidates
}

/**
 * Collects video resources the page has already fetched.
 *
 * On X the player streams HLS, so `performance` resource timings are the only
 * page-local trace of the video. Filtering by the poster's media id keeps the
 * four `<video>` elements on one status page from claiming each other's
 * resources; without a media id (a generic site) the extension filter is the
 * only discriminator. The `/0/0/` segment is an fMP4 init segment — 904 bytes
 * on the real page — never a downloadable video.
 *
 * @param video - The hovered `<video>` element, read for its poster.
 * @param entryNames - Resource names, usually `performance.getEntriesByType('resource')`.
 * @param pageUrl - Address of the containing page, used to absolutise.
 * @returns Candidates with progressive mp4 first, then HLS.
 */
export function videoCandidatesFromResourceTiming(
  video: Element,
  entryNames: readonly string[],
  pageUrl: string,
): VideoSourceCandidate[] {
  const mediaId = xMediaIdFromPoster(posterOf(video))
  const seen = new Set<string>()
  const mp4: VideoSourceCandidate[] = []
  const hls: VideoSourceCandidate[] = []

  for (const entryName of entryNames) {
    if (typeof entryName !== 'string' || entryName.trim() === '') continue
    const url = toAbsoluteUrl(entryName, pageUrl)
    if (url === '' || !isFetchableUrl(url)) continue
    const pathname = pathnameOf(url)
    if (pathname === null) continue
    const lowerPath = pathname.toLowerCase()
    const kind = lowerPath.endsWith('.m3u8') ? 'hls' : lowerPath.endsWith('.mp4') ? 'mp4' : null
    if (kind === null) continue
    if (INIT_SEGMENT_PATTERN.test(pathname)) continue
    if (mediaId !== null && !url.includes(mediaId)) continue
    if (seen.has(url)) continue
    seen.add(url)
    const candidate: VideoSourceCandidate = {
      url,
      kind,
      origin: 'performance',
      ...dimensionsFromPath(pathname),
    }
    if (kind === 'mp4') mp4.push(candidate)
    else hls.push(candidate)
  }

  return [...mp4, ...hls]
}

/**
 * Picks the candidate a download should use.
 *
 * Progressive mp4 wins by quality: tallest first, then widest, then highest
 * bitrate, so an unknown-dimension candidate never outranks a measured 1080p
 * one. HLS is only returned when there is no mp4 at all — the caller is
 * expected to treat `kind: 'hls'` as "not directly downloadable".
 *
 * @param candidates - Candidates from any source, in any order.
 * @returns The chosen candidate, or `null` when there is nothing usable.
 */
export function pickDownloadCandidate(
  candidates: readonly VideoSourceCandidate[],
): VideoSourceCandidate | null {
  let bestMp4: VideoSourceCandidate | null = null
  let firstHls: VideoSourceCandidate | null = null

  for (const candidate of candidates) {
    if (!isFetchableUrl(candidate.url)) continue
    if (candidate.kind === 'hls') {
      if (firstHls === null) firstHls = candidate
      continue
    }
    if (bestMp4 === null || isHigherQuality(candidate, bestMp4)) bestMp4 = candidate
  }

  return bestMp4 ?? firstHls
}

/**
 * Gathers every video source discoverable without a network round trip.
 *
 * The X syndication payload is fetched by the background worker and is not part
 * of this list: this function is the synchronous fallback used while that
 * request is in flight, fails, or on sites with no syndication endpoint.
 *
 * @param video - The hovered `<video>` element.
 * @param pageUrl - Address of the containing page.
 * @param entryNames - Resource names to inspect; defaults to the element's own
 *   document's performance entries.
 * @returns Element, metadata and resource-timing candidates, de-duplicated.
 */
export function resolveSyncVideoCandidates(
  video: Element,
  pageUrl: string,
  entryNames?: readonly string[],
): VideoSourceCandidate[] {
  const resources = entryNames ?? resourceNamesOf(video)
  const combined = [
    ...videoCandidatesFromElement(video, pageUrl),
    ...videoCandidatesFromResourceTiming(video, resources, pageUrl),
  ]
  const seen = new Set<string>()
  return combined.filter((candidate) => {
    if (seen.has(candidate.url)) return false
    seen.add(candidate.url)
    return true
  })
}

/** Reads the tweet id out of a URL's `/status/<id>` segment. */
function statusIdOf(url: string): string | null {
  const match = X_STATUS_ID_PATTERN.exec(url)
  return match === null ? null : (match[1] ?? null)
}

/** Reads the status id directly owned by one tweet container, skipping nested tweets. */
function statusIdInTweetContainer(container: Element): string | null {
  const dataHref = container.getAttribute('data-href')
  if (dataHref !== null) {
    const fromDataHref = statusIdOf(dataHref)
    if (fromDataHref !== null) return fromDataHref
  }
  for (const link of container.querySelectorAll(X_STATUS_LINK_SELECTOR)) {
    const owner = link.closest(X_NESTED_TWEET_SELECTOR)
    if (owner !== null && owner !== container && container.contains(owner)) continue
    const href = link.getAttribute('href')
    if (href === null) continue
    const id = statusIdOf(href)
    if (id !== null) return id
  }
  return null
}

/** Searches one `mediaDetails` array for an exact poster/media-id match or unclaimed videos. */
function matchMediaDetails(
  rawDetails: unknown,
  posterKey: string,
  posterMediaId: string | null,
): { matched: true; variants: XVideoVariant[] } | { matched: false; unclaimed: XVideoVariant[][] } {
  if (!Array.isArray(rawDetails)) return { matched: false, unclaimed: [] }
  const unclaimed: XVideoVariant[][] = []
  let mediaIdMatch: XVideoVariant[] | null = null
  for (const rawMedia of rawDetails) {
    const media = asRecord(rawMedia)
    if (media === null) continue
    const mediaUrl = asString(media.media_url_https)
    if (mediaUrl !== null && posterKey !== '' && normalizePosterKey(mediaUrl) === posterKey) {
      // The poster names this media entry: it is either a video or not a video
      // at all, and in neither case may another entry be substituted for it.
      return { matched: true, variants: readVariants(media.video_info) ?? [] }
    }
    const variants = readVariants(media.video_info)
    if (posterMediaId !== null && mediaIdMatch === null) {
      const marker = `/${posterMediaId}/`
      const idMatches = asString(media.id_str) === posterMediaId
        || (mediaUrl !== null && xMediaIdFromPoster(mediaUrl) === posterMediaId)
        || (variants !== null && variants.some((variant) => variant.url.includes(marker)))
      if (idMatches) {
        mediaIdMatch = variants ?? []
      }
    }
    if (variants !== null) unclaimed.push(variants)
  }
  if (mediaIdMatch !== null) return { matched: true, variants: mediaIdMatch }
  return { matched: false, unclaimed }
}

/** Parses the variants of one `video_info`, or `null` when this is not a video. */
function readVariants(videoInfo: unknown): XVideoVariant[] | null {
  const info = asRecord(videoInfo)
  if (info === null) return null
  const rawVariants = info.variants
  if (!Array.isArray(rawVariants)) return null

  const variants: XVideoVariant[] = []
  for (const rawVariant of rawVariants) {
    const variant = asRecord(rawVariant)
    if (variant === null) continue
    const url = asString(variant.url)
    const contentType = asString(variant.content_type)
    if (url === null || contentType === null || !isFetchableUrl(url)) continue
    variants.push({ url, contentType, bitrate: asFiniteNumber(variant.bitrate) ?? 0 })
  }
  return variants
}

/** The element's own playable addresses, in preference order (only for `<video>`). */
function directVideoSources(video: Element): string[] {
  if (video.localName !== 'video') return []
  const sources: string[] = []
  const currentSrc = stringProperty(video, 'currentSrc')
  if (currentSrc !== '') sources.push(currentSrc)
  const propertySrc = stringProperty(video, 'src')
  if (propertySrc !== '') sources.push(propertySrc)
  const attributeSrc = video.getAttribute('src')
  if (attributeSrc !== null) sources.push(attributeSrc)
  return sources
}

/** The hovered video's poster, preferring the raw attribute (portable). */
function posterOf(video: Element): string {
  const attribute = video.getAttribute('poster')
  if (attribute !== null && attribute.trim() !== '') return attribute
  const property = stringProperty(video, 'poster')
  if (property !== '') return property
  if (video.localName === 'img') {
    return stringProperty(video, 'currentSrc') || video.getAttribute('src') || ''
  }
  return ''
}

/** Intrinsic size, available only after the browser has loaded metadata. */
function intrinsicVideoSize(video: Element): { width?: number; height?: number } {
  const width = positiveNumberProperty(video, 'videoWidth')
  const height = positiveNumberProperty(video, 'videoHeight')
  return width !== null && height !== null ? { width, height } : {}
}

/** Maps an address (and an optional `<source type>`) to a candidate kind. */
function candidateKindOf(url: string, contentTypeHint: string | null): VideoSourceCandidate['kind'] | null {
  if (contentTypeHint !== null) {
    const hint = baseContentType(contentTypeHint)
    if (HLS_CONTENT_TYPES.has(hint)) return 'hls'
    if (hint === MP4_CONTENT_TYPE) return 'mp4'
    // A known non-mp4 video container cannot be represented by this contract;
    // omitting it beats downloading a webm under an mp4 label.
    if (hint.startsWith('video/')) return null
  }
  const pathname = stripQueryAndHash(url).toLowerCase()
  if (pathname.endsWith('.m3u8')) return 'hls'
  // Any remaining `http(s)` media address is treated as a progressive file:
  // a <video src> that names no playlist is the only thing that can play.
  return 'mp4'
}

/** Lower-cased media type without parameters such as `; codecs=...`. */
function baseContentType(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase()
}

/** Whether `candidate` outranks `current` on height, then width, then bitrate. */
function isHigherQuality(candidate: VideoSourceCandidate, current: VideoSourceCandidate): boolean {
  const height = (candidate.height ?? MISSING_METRIC) - (current.height ?? MISSING_METRIC)
  if (height !== 0) return height > 0
  const width = (candidate.width ?? MISSING_METRIC) - (current.width ?? MISSING_METRIC)
  if (width !== 0) return width > 0
  return (candidate.bitrate ?? MISSING_METRIC) > (current.bitrate ?? MISSING_METRIC)
}

/** Reads `width x height` out of a CDN path, if it carries one. */
function dimensionsFromPath(pathname: string): { width?: number; height?: number } {
  const match = PATH_DIMENSIONS_PATTERN.exec(pathname)
  if (match === null) return {}
  const width = Number.parseInt(match[1] ?? '', 10)
  const height = Number.parseInt(match[2] ?? '', 10)
  return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : {}
}

/** The pathname of an already-absolutised URL, or `null` when unparsable. */
function pathnameOf(url: string): string | null {
  try {
    return new URL(url).pathname
  } catch {
    return null
  }
}

/** Drops a query string and fragment so two spellings of one address compare equal. */
function stripQueryAndHash(url: string): string {
  const cut = url.search(/[?#]/)
  return cut === -1 ? url : url.slice(0, cut)
}

/** The element's document's resource names, when a live Performance API exists. */
function resourceNamesOf(video: Element): string[] {
  const pageWindow = video.ownerDocument === null ? null : video.ownerDocument.defaultView
  const performance = pageWindow === null ? undefined : pageWindow.performance
  if (performance === undefined || typeof performance.getEntriesByType !== 'function') return []
  try {
    return performance.getEntriesByType('resource').map((entry) => entry.name)
  } catch {
    // Pages may stub or partially implement Performance; a sniffing failure
    // must degrade to the element candidates instead of escaping the listener.
    return []
  }
}

/** A string-valued DOM property, read without depending on a concrete element class. */
function stringProperty(element: Element, name: string): string {
  const value = (element as unknown as Record<string, unknown>)[name]
  return typeof value === 'string' ? value : ''
}

/** A positive finite DOM property, read without depending on a concrete element class. */
function positiveNumberProperty(element: Element, name: string): number | null {
  const value = (element as unknown as Record<string, unknown>)[name]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** Narrows an unknown JSON value to a plain object. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/** Narrows an unknown JSON value to a non-empty trimmed string. */
function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** Narrows an unknown JSON value to a finite number. */
function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
