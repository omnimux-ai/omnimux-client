/**
 * Extract one X/Twitter post payload for the share menu shortcut.
 *
 * Reuses `extractTweetCapture` as the single tweet-parsing truth source, with a
 * focal detail-page fallback when a status article omits its own permalink.
 *
 * @module
 */

import { titleFromText } from '../capture/helpers.ts'
import { extractTweetCapture } from '../twitter-capture/extractor.ts'
import { normalizePosterKey } from '../media-hover/video-source.ts'
import type { XShareTweetPayload } from '../../background/x-share-save.ts'

const STATUS_URL_RE = /^(?:https?:\/\/(?:[^/]+))?\/([^/?#]+(?:\/web)?)\/status\/(\d+)/i
const QUOTE_SELECTOR = '[data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]'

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
  return quote !== null && quote.contains(el)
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
    if (pageStatus === null) return null
    const isFocal = article.querySelector('[data-engagement-action="share"], [data-testid="share"]') !== null
      || article.ownerDocument?.querySelector('article') === article
    if (!isFocal) return null
    status = pageStatus
    const posters = videoPostersOf(article)
    const videoPresent = hasOwnVideo(article)
    const photos: string[] = []
    const posterKeys = new Set(posters.map((p) => normalizePosterKey(p)))
    for (const img of article.querySelectorAll<HTMLImageElement>('img')) {
      if (isInsideQuote(article, img)) continue
      const src = (img.getAttribute('src') || '').trim()
      if (!/^https?:\/\//i.test(src)) continue
      if (!src.includes('pbs.twimg.com/media/') && !src.includes('pbs.twimg.com/card_img/')) continue
      if (posterKeys.has(normalizePosterKey(src))) continue
      if (!photos.includes(src)) photos.push(src)
    }
    const textEl = article.querySelector('[data-testid="tweetText"], [id$="-text"], div[dir="auto"].whitespace-pre-wrap')
    const text = textEl && !isInsideQuote(article, textEl) ? (textEl.textContent || '').trim() : ''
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
