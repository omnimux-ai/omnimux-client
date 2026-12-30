/**
 * Extract one X/Twitter post payload for the share menu shortcut.
 *
 * Reuses `extractTweetCapture` as the single tweet-parsing truth source, with a
 * focal detail-page fallback when a status article omits its own permalink.
 *
 * @module
 */

import { hasPostBody } from '../tweet-body.ts'
import { titleFromText } from '../capture/helpers.ts'
import { extractTweetCapture } from '../twitter-capture/extractor.ts'
import { normalizePosterKey } from '../media-hover/video-source.ts'
import {
  canonicalizeXProfileUrl,
  isValidXProfileHandle,
  type XProfileMonitorPayload,
  type XShareTweetPayload,
} from '../../background/x-share-save.ts'

const STATUS_URL_RE = /^(?:https?:\/\/(?:[a-z0-9-]+\.)?(?:x\.com|twitter\.com))?\/([^/?#]+(?:\/web)?)\/status\/(\d+)/i
const PROFILE_ACTION_HANDLE_RE = /(?:分享|share|隐藏|隱藏|屏蔽|封鎖|举报|檢舉|mute|block|report|列表|list)[^@]{0,24}@([A-Za-z0-9_]{1,30})(?![A-Za-z0-9_])/i
const PROFILE_JA_HANDLE_RE = /@([A-Za-z0-9_]{1,30})さん/
const ANY_HANDLE_RE = /(?<![A-Za-z0-9_.-])@([A-Za-z0-9_]{1,30})(?![A-Za-z0-9_])/
const QUOTE_SELECTOR = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]'
const CARD_SELECTOR = '[data-testid="card.wrapper"]'

function canonicalStatusFromUrl(raw: string): { url: string; tweetId: string; handle: string } | null {
  const match = raw.match(STATUS_URL_RE)
  if (!match) return null
  const handleSeg = match[1] || ''
  const tweetId = match[2] || ''
  if (!/^\d{5,25}$/.test(tweetId)) return null
  const handle = handleSeg === 'i/web' || handleSeg === 'i' ? '' : handleSeg
  return {
    url: `https://x.com/${handleSeg}/status/${tweetId}`,
    tweetId,
    handle,
  }
}

function isInsideQuote(article: HTMLElement, el: Element): boolean {
  const quote = article.querySelector(QUOTE_SELECTOR)
  if (quote !== null && quote.contains(el)) return true
  const attachments = article.querySelector('[data-testid="attachments"]')
  if (attachments !== null && hasPostBody(attachments) && attachments.contains(el)) return true
  const owningArticle = el.closest('article, [role="article"]')
  return owningArticle !== null && owningArticle !== article && article.contains(owningArticle)
}

function isFocalDetailArticle(article: HTMLElement, pageStatus: { tweetId: string }): boolean {
  if (article.matches('article[tabindex="-1"][data-testid="tweet"]')) return true
  // Avoid hijacking replies on a detail page: reject articles carrying a different status id.
  for (const link of article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')) {
    if (isInsideQuote(article, link)) continue
    const match = (link.getAttribute('href') || '').match(/\/status\/(\d+)/)
    if (match && match[1] !== pageStatus.tweetId) return false
  }
  const main = article.ownerDocument?.querySelector('main')
  const firstArticle = main?.querySelector('article') ?? article.ownerDocument?.querySelector('article')
  return firstArticle === article
}

function videoPostersOf(article: HTMLElement): string[] {
  const seen = new Set<string>()
  const posters: string[] = []
  for (const video of article.querySelectorAll<HTMLVideoElement>('video')) {
    if (isInsideQuote(article, video)) continue
    const poster = (video.getAttribute('poster') || video.poster || '').trim()
    if (!/^https?:\/\//i.test(poster)) continue
    const key = normalizePosterKey(poster)
    if (seen.has(key)) continue
    seen.add(key)
    posters.push(poster)
  }
  return posters
}

function hasOwnVideo(article: HTMLElement): boolean {
  for (const video of article.querySelectorAll('video')) {
    if (!isInsideQuote(article, video)) return true
  }
  for (const player of article.querySelectorAll('[data-testid="videoPlayer"], [data-testid="videoComponent"]')) {
    if (!isInsideQuote(article, player)) return true
  }
  return false
}

function fallbackTitleOf(text: string, authorName: string, authorHandle: string): string {
  const fromText = titleFromText(text)
  if (fromText !== '') return fromText.slice(0, 120)
  if (authorName !== '') return `${authorName} on X`.slice(0, 120)
  if (authorHandle !== '') return `@${authorHandle} on X`.slice(0, 120)
  return 'X post'
}

/**
 * Build the background save payload from an owning tweet article.
 */
export function extractTweetForShareMenu(
  article: HTMLElement,
  pageUrl: string,
): XShareTweetPayload | null {
  let capture = extractTweetCapture(article)
  let status = capture !== null ? canonicalStatusFromUrl(capture.url) : null

  if (capture === null || status === null) {
    const pageStatus = canonicalStatusFromUrl(pageUrl)
    if (pageStatus === null || !isFocalDetailArticle(article, pageStatus)) return null
    status = pageStatus
    const posters = videoPostersOf(article)
    const videoPresent = hasOwnVideo(article)
    const photos: string[] = []
    const posterKeys = new Set(posters.map((p) => normalizePosterKey(p)))
    for (const img of article.querySelectorAll<HTMLImageElement>('img')) {
      if (isInsideQuote(article, img)) continue
      if (img.closest(CARD_SELECTOR) !== null) continue
      const src = (img.getAttribute('src') || '').trim()
      if (!/^https?:\/\//i.test(src)) continue
      if (!src.includes('pbs.twimg.com/media/')) continue
      if (posterKeys.has(normalizePosterKey(src))) continue
      if (!photos.includes(src)) photos.push(src)
    }
    let text = ''
    for (const candidate of article.querySelectorAll('[data-testid="tweetText"], [id$="-text"], div[dir="auto"].whitespace-pre-wrap')) {
      if (isInsideQuote(article, candidate)) continue
      if (candidate.closest('[id$="-author"]') !== null) continue
      const value = (candidate.textContent || '').trim()
      if (value !== '') {
        text = value
        break
      }
    }
    const authorHandle = pageStatus.handle
    const authorName = authorHandle
    const mediaUrls = videoPresent ? [...posters, ...photos] : photos
    capture = {
      shape: videoPresent ? 'video' : (photos.length > 1 ? 'gallery' : (photos.length === 1 ? 'photo' : 'text')),
      url: pageStatus.url,
      text,
      author: { name: authorName, handle: authorHandle, avatar: '', verified: false },
      postedAt: null,
      mediaUrls,
      coverUrl: posters[0] || photos[0] || '',
      stats: {},
    }
  }

  const videoPosters = videoPostersOf(article)
  const videoPresent = capture.shape === 'video' || hasOwnVideo(article)
  const posterKeys = new Set(videoPosters.map((p) => normalizePosterKey(p)))
  const photoUrls: string[] = []
  for (const url of capture.mediaUrls) {
    if (!/^https?:\/\//i.test(url)) continue
    if (posterKeys.has(normalizePosterKey(url))) continue
    if (url.includes('amplify_video_thumb/') || url.includes('ext_tw_video_thumb/')) continue
    if (!photoUrls.includes(url)) photoUrls.push(url)
  }

  const coverUrl = /^https?:\/\//i.test(capture.coverUrl)
    ? capture.coverUrl
    : (videoPosters[0] || photoUrls[0] || '')

  return {
    url: status.url,
    tweetId: status.tweetId,
    title: fallbackTitleOf(capture.text, capture.author.name, capture.author.handle),
    content: capture.text,
    shape: capture.shape,
    author: capture.author,
    postedAt: capture.postedAt,
    coverUrl,
    photoUrls,
    videoPosters,
    hasVideo: videoPresent,
    stats: capture.stats,
    ...(capture.quoted === undefined ? {} : { quoted: capture.quoted }),
    ...(capture.poll === undefined ? {} : { poll: capture.poll }),
  }
}

/**
 * Extract the target X profile payload from a profile More menu before it closes.
 * Prefers explicit profile action lines in the menu, then any valid `@handle`
 * mention in the menu, and finally canonicalizes the current page URL.
 */
export function extractProfileForMoreMenu(
  menu: HTMLElement,
  pageUrl: string,
): XProfileMonitorPayload | null {
  const texts = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    .map((item) => (item.textContent || '').replace(/\s+/g, ' ').trim())
    .filter((text) => text !== '')

  for (const text of texts) {
    const match = PROFILE_ACTION_HANDLE_RE.exec(text) ?? PROFILE_JA_HANDLE_RE.exec(text)
    if (match !== null && isValidXProfileHandle(match[1])) {
      return { url: `https://x.com/${match[1]}`, handle: match[1]! }
    }
  }
  for (const text of texts) {
    const match = ANY_HANDLE_RE.exec(text)
    if (match !== null && isValidXProfileHandle(match[1])) {
      return { url: `https://x.com/${match[1]}`, handle: match[1]! }
    }
  }
  return canonicalizeXProfileUrl(pageUrl)
}
