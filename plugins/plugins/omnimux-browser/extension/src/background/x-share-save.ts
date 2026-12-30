/**
 * Background save coordinator for the X/Twitter share menu shortcut.
 *
 * Pure and dependency-injected so every branch (photo capture, video syndication
 * MP4 capture, video fallback to import-url and direct create, text/quote/poll
 * direct create, duplicate handling, 431 header overflow, unauthorized, offline
 * and dead-cache re-discovery) can be tested deterministically.
 *
 * @module
 */

import {
  pickXVideoVariant,
  xVariantsOfTweetResult,
} from '../content/media-hover/video-source.ts'
import type { QuotedTweet, TweetAuthor, TweetPoll, TweetShape, TweetStats } from '../content/twitter-capture/types.ts'
import {
  INSPIRATION_CAPTURE_PATH,
  buildCaptureRequestBody,
  readCaptureSaveOutcome,
  type CaptureMediaBody,
} from './capture-save.ts'
import { IMPORT_URL_PATH } from './media-export.ts'
import { readAccountImportOutcome } from './save-target.ts'
import type { XVariantLookup } from './x-video-variants.ts'

/** Runtime message name sent from the X share menu content script to the worker. */
export const X_SHARE_TO_INSPIRATION_MESSAGE = 'DSH_X_SHARE_TO_INSPIRATION'

/** Runtime message name sent from the X profile More menu to add an account to monitoring. */
export const X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE = 'DSH_X_PROFILE_TO_ACCOUNT_MONITOR'

/** Inspiration plugin endpoint for adding a monitored account. */
export const RIVAL_ACCOUNTS_PATH = '/omnimux/inspiration/local/rival-accounts'

const LOCAL_CREATE_PATH = '/omnimux/inspiration/local'
const STATUS_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:x\.com|twitter\.com)\/.*\/status\/(\d+)/i
const TWEET_ID_RE = /^\d{5,25}$/
const X_PROFILE_HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/
const CAPTURE_TIMEOUT_MS = 30_000
const IMPORT_TIMEOUT_MS = 15_000
const CREATE_TIMEOUT_MS = 10_000
const ACCOUNT_IMPORT_TIMEOUT_MS = 10_000

const X_RESERVED_PROFILE_SEGMENTS = new Set([
  'about', 'account', 'accounts', 'ads', 'api', 'blog', 'bookmarks', 'business',
  'c', 'channel', 'clips', 'communities', 'compose', 'discover', 'download',
  'embed', 'explore', 'feed', 'following', 'foryou', 'gaming', 'hashtag', 'help',
  'home', 'i', 'intent', 'jobs', 'legal', 'lists', 'live', 'login', 'logout',
  'messages', 'moments', 'music', 'notifications', 'p', 'place', 'playlist',
  'premium', 'press', 'privacy', 'reel', 'reels', 'results', 'search', 'settings',
  'share', 'shorts', 'signup', 'status', 'stories', 'terms', 'topics', 'tos',
  'trending', 'tweet', 'upload', 'user', 'verified', 'video', 'videos', 'watch',
  'who_to_follow',
])

const X_PROFILE_SUBTABS = new Set([
  'with_replies', 'highlights', 'articles', 'media', 'likes', 'superfollows',
  'subs', 'affiliates', 'followers', 'following', 'verified_followers',
  'followers_you_follow', 'lists', 'topics', 'about', 'photo', 'header_photo',
])

/** Normalized tweet payload sent from the X share menu content script. */
export interface XShareTweetPayload {
  url: string
  tweetId: string
  title: string
  content: string
  shape: TweetShape
  author: TweetAuthor
  postedAt: string | null
  coverUrl: string
  photoUrls: string[]
  videoPosters: string[]
  hasVideo: boolean
  stats: TweetStats
  quoted?: QuotedTweet
  poll?: TweetPoll
}

/** Normalized profile payload sent from the X profile More menu to the worker. */
export interface XProfileMonitorPayload {
  url: string
  handle: string
}

/** Structured outcome returned to the content script to pick toast copy. */
export type XShareSaveOutcome =
  | { ok: true; code: 'saved' | 'duplicate'; target?: 'inspiration' | 'account'; handle?: string }
  | {
    ok: false
    code: 'invalid-request' | 'unreachable' | 'unauthorized' | 'header-overflow' | 'timeout' | 'rejected'
    target?: 'inspiration' | 'account'
    detail?: string
  }

/** Extracted media and fallback metadata from a public X syndication payload. */
export interface SyndicationTweetData {
  videoUrls: string[]
  photoUrls: string[]
  text: string
  postedAt: string | null
  authorName: string
  authorHandle: string
  authorAvatar: string
}

/** Injectable dependencies for {@link saveXProfileToHost}. */
export interface XProfileSaveDeps {
  resolveHostBase: (options?: { forceProbe?: boolean }) => Promise<string | null>
  clearCachedHostBase: () => void
  getBridgeToken: () => Promise<string>
  fetchImpl: typeof fetch
}

/** Injectable dependencies for {@link saveXTweetToHost}. */
export interface XShareSaveDeps extends XProfileSaveDeps {
  lookupXVariant: (tweetId: string) => Promise<XVariantLookup>
  cacheSavedPost: (post: {
    url: string
    title: string
    content: string
    type: 'video' | 'image'
    coverUrl: string
  }) => Promise<void>
  userAgent: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function httpUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return /^https?:\/\//i.test(trimmed) ? trimmed : ''
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const url = httpUrl(item)
    if (url === '' || seen.has(url)) continue
    seen.add(url)
    out.push(url)
  }
  return out
}

function readAuthor(value: unknown): TweetAuthor {
  const rec = isRecord(value) ? value : {}
  return {
    name: typeof rec.name === 'string' ? rec.name.trim() : '',
    handle: typeof rec.handle === 'string' ? rec.handle.trim().replace(/^@+/, '') : '',
    avatar: httpUrl(rec.avatar),
    verified: rec.verified === true,
  }
}

function readStats(value: unknown): TweetStats {
  const stats: TweetStats = {}
  if (!isRecord(value)) return stats
  for (const key of ['likes', 'comments', 'shares', 'views'] as const) {
    const raw = value[key]
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      stats[key] = raw
    }
  }
  return stats
}

const VALID_SHAPES = new Set<TweetShape>([
  'text',
  'photo',
  'gallery',
  'video',
  'quote',
  'repost',
  'thread',
  'article',
  'poll',
  'link',
])

function isXHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')
}

/** Validate a bare or `@`-prefixed X profile handle, rejecting reserved site paths. */
export function isValidXProfileHandle(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const bare = raw.trim().replace(/^@+/, '')
  if (!X_PROFILE_HANDLE_RE.test(bare)) return false
  return !X_RESERVED_PROFILE_SEGMENTS.has(bare.toLowerCase())
}

/**
 * Canonicalize an X/Twitter profile URL (including supported profile sub-tabs)
 * into `{ url: "https://x.com/<handle>", handle }`. Rejects status links,
 * reserved pages, and non-X hosts.
 */
export function canonicalizeXProfileUrl(raw: unknown): XProfileMonitorPayload | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '') return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    console.debug('[omnimux-browser] invalid X profile URL:', error)
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!isXHostname(parsed.hostname)) return null
  let segments: string[]
  try {
    segments = parsed.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
  } catch (error) {
    console.debug('[omnimux-browser] failed to decode X profile path:', error)
    return null
  }
  if (segments.length === 0 || segments.length > 2) return null
  if (segments.length === 2 && !X_PROFILE_SUBTABS.has(segments[1]!.toLowerCase())) return null
  const bareHandle = segments[0]!.trim().replace(/^@+/, '')
  if (!isValidXProfileHandle(bareHandle)) return null
  return {
    url: `https://x.com/${bareHandle}`,
    handle: bareHandle,
  }
}

/** Strictly validate an incoming runtime message carrying an X profile monitor payload. */
export function readXProfileMonitorPayload(message: unknown): XProfileMonitorPayload | null {
  if (!isRecord(message)) return null
  const raw = isRecord(message.payload) ? message.payload : null
  if (raw === null) return null
  return canonicalizeXProfileUrl(raw.url)
}

/** Strictly validate an incoming runtime message carrying an X share payload. */
export function readXShareTweetPayload(message: unknown): XShareTweetPayload | null {
  if (!isRecord(message)) return null
  const raw = isRecord(message.payload) ? message.payload : null
  if (raw === null) return null
  const url = httpUrl(raw.url)
  if (url === '' || !STATUS_URL_RE.test(url)) return null
  const tweetId = typeof raw.tweetId === 'string' ? raw.tweetId.trim() : ''
  if (!TWEET_ID_RE.test(tweetId)) return null
  const shape = typeof raw.shape === 'string' && VALID_SHAPES.has(raw.shape as TweetShape)
    ? (raw.shape as TweetShape)
    : 'text'
  const postedAt = typeof raw.postedAt === 'string' && raw.postedAt.trim() !== ''
    ? raw.postedAt.trim()
    : null
  const title = typeof raw.title === 'string' && raw.title.trim() !== ''
    ? raw.title.trim().slice(0, 120)
    : url.slice(0, 120)
  const quoted = isRecord(raw.quoted) ? (raw.quoted as unknown as QuotedTweet) : undefined
  const poll = isRecord(raw.poll) ? (raw.poll as unknown as TweetPoll) : undefined
  return {
    url,
    tweetId,
    title,
    content: typeof raw.content === 'string' ? raw.content : '',
    shape,
    author: readAuthor(raw.author),
    postedAt,
    coverUrl: httpUrl(raw.coverUrl),
    photoUrls: stringList(raw.photoUrls),
    videoPosters: stringList(raw.videoPosters),
    hasVideo: raw.hasVideo === true,
    stats: readStats(raw.stats),
    ...(quoted === undefined ? {} : { quoted }),
    ...(poll === undefined ? {} : { poll }),
  }
}

/**
 * Extract progressive MP4 URLs, fallback photos, and missing metadata from a
 * syndication `tweet-result` JSON payload.
 */
export function extractSyndicationMedia(
  result: unknown,
  videoPosters: readonly string[],
): SyndicationTweetData {
  const empty: SyndicationTweetData = {
    videoUrls: [],
    photoUrls: [],
    text: '',
    postedAt: null,
    authorName: '',
    authorHandle: '',
    authorAvatar: '',
  }
  if (!isRecord(result)) return empty

  const videoUrls: string[] = []
  const seenVideos = new Set<string>()
  const pushVideo = (url: string): void => {
    if (url === '' || seenVideos.has(url)) return
    seenVideos.add(url)
    videoUrls.push(url)
  }

  for (const poster of videoPosters) {
    const picked = pickXVideoVariant(xVariantsOfTweetResult(result, poster))
    if (picked !== null && picked.contentType.toLowerCase().includes('mp4')) {
      pushVideo(picked.url)
    }
  }

  const photoUrls: string[] = []
  const seenPhotos = new Set<string>()
  const mediaDetails = Array.isArray(result.mediaDetails) ? result.mediaDetails : []
  for (const rawMedia of mediaDetails) {
    if (!isRecord(rawMedia)) continue
    const mediaType = typeof rawMedia.type === 'string' ? rawMedia.type.toLowerCase() : ''
    const videoInfo = isRecord(rawMedia.video_info) ? rawMedia.video_info : null
    if (videoInfo !== null && Array.isArray(videoInfo.variants)) {
      const variants = videoInfo.variants
        .filter((v): v is Record<string, unknown> => isRecord(v))
        .map((v) => ({
          url: typeof v.url === 'string' ? v.url.trim() : '',
          contentType: typeof v.content_type === 'string' ? v.content_type.trim() : '',
          bitrate: typeof v.bitrate === 'number' && Number.isFinite(v.bitrate) ? v.bitrate : 0,
        }))
      const picked = pickXVideoVariant(variants)
      if (picked !== null && picked.contentType.toLowerCase().includes('mp4')) {
        pushVideo(picked.url)
      }
      continue
    }
    if (mediaType === 'photo') {
      const mediaUrl = httpUrl(rawMedia.media_url_https)
      if (mediaUrl !== '' && !seenPhotos.has(mediaUrl)) {
        seenPhotos.add(mediaUrl)
        photoUrls.push(mediaUrl)
      }
    }
  }

  const text = typeof result.text === 'string' ? result.text.trim() : ''
  const rawCreatedAt = typeof result.created_at === 'string' ? result.created_at : ''
  const parsedDate = rawCreatedAt ? Date.parse(rawCreatedAt) : Number.NaN
  const postedAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : null
  const user = isRecord(result.user) ? result.user : {}
  const authorName = typeof user.name === 'string' ? user.name.trim() : ''
  const authorHandle = typeof user.screen_name === 'string' ? user.screen_name.trim().replace(/^@+/, '') : ''
  const authorAvatar = httpUrl(user.profile_image_url_https)

  return { videoUrls, photoUrls, text, postedAt, authorName, authorHandle, authorAvatar }
}

function mapCaptureShape(shape: TweetShape, media: readonly CaptureMediaBody[]): string {
  if (media.some((item) => item.type === 'video')) return 'video'
  if (shape === 'gallery' || media.filter((item) => item.type === 'image').length > 1) return 'gallery'
  if (shape === 'photo' || media.some((item) => item.type === 'image')) return 'photo'
  if (shape === 'article') return 'article'
  return 'text'
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json()
    return isRecord(parsed) ? parsed : null
  } catch (error) {
    console.debug('[omnimux-browser] x-share-save JSON parse skipped:', error)
    return null
  }
}

function errorDetailOf(body: Record<string, unknown> | null, status: number): string {
  const message = typeof body?.error === 'string' ? body.error.trim() : ''
  return message !== '' ? message : `HTTP ${status}`
}

function mapStatusFailure(status: number, body: Record<string, unknown> | null): XShareSaveOutcome {
  if (status === 431) return { ok: false, code: 'header-overflow' }
  if (status === 401 || status === 403) return { ok: false, code: 'unauthorized' }
  return { ok: false, code: 'rejected', detail: errorDetailOf(body, status) }
}

async function postWithReconnect(
  deps: XProfileSaveDeps,
  initialBase: string,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  bridgeToken: string,
): Promise<{ response: Response; base: string } | { outcome: XShareSaveOutcome }> {
  let base = initialBase
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (bridgeToken !== '') headers['X-OmniMux-Bridge-Token'] = bridgeToken
    try {
      const response = await deps.fetchImpl(`${base}${path}`, {
        method: 'POST',
        credentials: 'omit',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      return { response, base }
    } catch (error) {
      if (isTimeoutError(error)) {
        return { outcome: { ok: false, code: 'timeout' } }
      }
      console.debug('[omnimux-browser] x-share-save request failed:', error)
      if (attempt === 0) {
        deps.clearCachedHostBase()
        const refreshed = await deps.resolveHostBase({ forceProbe: true })
        if (refreshed !== null) {
          base = refreshed
          continue
        }
      }
      return { outcome: { ok: false, code: 'unreachable' } }
    }
  }
  return { outcome: { ok: false, code: 'unreachable' } }
}

/**
 * Save one X/Twitter post into the local OmniMux inspiration library.
 */
export async function saveXTweetToHost(
  payload: XShareTweetPayload,
  deps: XShareSaveDeps,
): Promise<XShareSaveOutcome> {
  const initialBase = await deps.resolveHostBase()
  if (initialBase === null) return { ok: false, code: 'unreachable' }
  const bridgeToken = (await deps.getBridgeToken()).trim()

  let content = payload.content.trim()
  let postedAt = payload.postedAt
  let photoUrls = [...payload.photoUrls]
  let videoUrls: string[] = []
  let author: TweetAuthor = { ...payload.author }
  let coverUrl = payload.coverUrl

  if (payload.hasVideo || content === '') {
    try {
      const lookup = await deps.lookupXVariant(payload.tweetId)
      if (lookup.ok) {
        const syn = extractSyndicationMedia(lookup.result, payload.videoPosters)
        videoUrls = syn.videoUrls
        if (photoUrls.length === 0 && syn.photoUrls.length > 0) {
          photoUrls = syn.photoUrls
        }
        if (content === '' && syn.text !== '') content = syn.text
        if (postedAt === null && syn.postedAt !== null) postedAt = syn.postedAt
        if (author.name === '' && syn.authorName !== '') author.name = syn.authorName
        if (author.handle === '' && syn.authorHandle !== '') author.handle = syn.authorHandle
        if (author.avatar === '' && syn.authorAvatar !== '') author.avatar = syn.authorAvatar
      } else {
        console.debug('[omnimux-browser] x-share-save syndication miss:', lookup.error.code)
      }
    } catch (error) {
      console.debug('[omnimux-browser] x-share-save syndication failed:', error)
    }
  }

  if (coverUrl === '') {
    coverUrl = payload.videoPosters[0] || photoUrls[0] || ''
  }

  const title = payload.title.trim() !== ''
    ? payload.title.trim().slice(0, 120)
    : (content !== '' ? content.replace(/\s+/g, ' ').slice(0, 80) : payload.url.slice(0, 120))

  const media: Array<{ type: 'video' | 'image'; url: string }> = [
    ...videoUrls.map((url) => ({ type: 'video' as const, url })),
    ...photoUrls.map((url) => ({ type: 'image' as const, url })),
  ]

  let base = initialBase

  // 1. Video tweets with unresolved MP4 try host import-url first so mixed
  //    video+photo posts do not silently drop the video.
  if (payload.hasVideo && videoUrls.length === 0) {
    const sent = await postWithReconnect(
      deps,
      base,
      IMPORT_URL_PATH,
      { url: payload.url, auto_analyze: false },
      IMPORT_TIMEOUT_MS,
      bridgeToken,
    )
    if ('outcome' in sent) {
      if (sent.outcome.code === 'unreachable') return sent.outcome
      // On timeout, fall through to capture (if photos exist) or direct create.
      console.debug('[omnimux-browser] x-share-save import-url timed out; falling back')
    } else {
      base = sent.base
      const body = await readJsonSafe(sent.response)
      if (sent.response.status === 409 || body?.is_duplicate === true) {
        return { ok: true, code: 'duplicate' }
      }
      if (sent.response.ok || sent.response.status === 200 || sent.response.status === 201 || sent.response.status === 202) {
        await deps.cacheSavedPost({
          url: payload.url,
          title,
          content,
          type: 'video',
          coverUrl,
        })
        return { ok: true, code: 'saved' }
      }
      if (sent.response.status === 431) return { ok: false, code: 'header-overflow' }
      if (sent.response.status === 401 || sent.response.status === 403) return { ok: false, code: 'unauthorized' }
      console.debug('[omnimux-browser] x-share-save import-url rejected; falling back:', sent.response.status)
    }
  }

  // 2. Media-bearing posts (photos, or video with resolved MP4) go through `/capture` so host downloads locally.
  if (media.length > 0) {
    const captureBody = buildCaptureRequestBody(
      {
        platform: 'x',
        source_url: payload.url,
        title,
        content,
        content_shape: mapCaptureShape(payload.shape, media) as 'text' | 'photo' | 'gallery' | 'video',
        author,
        media,
        ...(coverUrl !== '' ? { cover_url: coverUrl } : {}),
        ...(Object.keys(payload.stats).length > 0 ? { stats: payload.stats } : {}),
        ...(postedAt !== null ? { posted_at: postedAt } : {}),
      },
      payload.url,
      deps.userAgent,
    )
    if (captureBody !== null) {
      const sent = await postWithReconnect(deps, base, INSPIRATION_CAPTURE_PATH, captureBody as unknown as Record<string, unknown>, CAPTURE_TIMEOUT_MS, bridgeToken)
      if ('outcome' in sent) return sent.outcome
      base = sent.base
      const body = await readJsonSafe(sent.response)
      if (sent.response.ok || sent.response.status === 200 || sent.response.status === 201 || sent.response.status === 202) {
        const outcome = readCaptureSaveOutcome(body)
        await deps.cacheSavedPost({
          url: payload.url,
          title,
          content,
          type: videoUrls.length > 0 ? 'video' : 'image',
          coverUrl,
        })
        return { ok: true, code: outcome.existing ? 'duplicate' : 'saved' }
      }
      return mapStatusFailure(sent.response.status, body)
    }
  }

  // 3. Text / quote / poll / link / video fallback: direct create preserves full tweet fields.
  const createBody: Record<string, unknown> = {
    title,
    type: payload.hasVideo ? 'video' : (coverUrl !== '' ? 'image' : 'link'),
    source_platform: 'x',
    source_url: payload.url,
    cover_url: coverUrl,
    media_urls: [],
    content: content.slice(0, 2000),
    content_shape: payload.shape,
    author,
    stats: payload.stats,
    posted_at: postedAt,
    ...(payload.quoted === undefined ? {} : { quoted: payload.quoted }),
    ...(payload.poll === undefined ? {} : { poll: payload.poll }),
    auto_analyze: false,
    tags: ['灵感采集', 'x'],
  }
  const sent = await postWithReconnect(deps, base, LOCAL_CREATE_PATH, createBody, CREATE_TIMEOUT_MS, bridgeToken)
  if ('outcome' in sent) return sent.outcome
  const body = await readJsonSafe(sent.response)
  if (sent.response.ok || sent.response.status === 200 || sent.response.status === 201 || sent.response.status === 202) {
    await deps.cacheSavedPost({
      url: payload.url,
      title,
      content,
      type: payload.hasVideo ? 'video' : 'image',
      coverUrl,
    })
    return { ok: true, code: 'saved' }
  }
  return mapStatusFailure(sent.response.status, body)
}

/**
 * Add one X/Twitter profile strictly through the account monitoring endpoint.
 * Never falls back to inspiration post endpoints or writes to media cache.
 */
export async function saveXProfileToHost(
  payload: XProfileMonitorPayload,
  deps: XProfileSaveDeps,
): Promise<XShareSaveOutcome> {
  const initialBase = await deps.resolveHostBase()
  if (initialBase === null) return { ok: false, code: 'unreachable', target: 'account' }
  const bridgeToken = (await deps.getBridgeToken()).trim()
  const sent = await postWithReconnect(
    deps,
    initialBase,
    RIVAL_ACCOUNTS_PATH,
    { url: payload.url, background: true },
    ACCOUNT_IMPORT_TIMEOUT_MS,
    bridgeToken,
  )
  if ('outcome' in sent) return { ...sent.outcome, target: 'account' }
  const body = await readJsonSafe(sent.response)
  if (sent.response.status === 409) {
    const outcome = readAccountImportOutcome(body)
    return {
      ok: true,
      code: 'duplicate',
      target: 'account',
      handle: outcome.handle ?? `@${payload.handle}`,
    }
  }
  if (
    sent.response.ok
    || sent.response.status === 200
    || sent.response.status === 201
    || sent.response.status === 202
  ) {
    const outcome = readAccountImportOutcome(body)
    return {
      ok: true,
      code: outcome.existing ? 'duplicate' : 'saved',
      target: 'account',
      handle: outcome.handle ?? `@${payload.handle}`,
    }
  }
  return { ...mapStatusFailure(sent.response.status, body), target: 'account' }
}
