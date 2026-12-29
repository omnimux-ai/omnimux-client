import { toHoursAlive, classifyTier, computeExposure } from './algorithm.ts'
import type { TweetVelocityData } from './types.ts'

/**
 * Parses the abbreviated counters X renders (`1.2K`, `3.4万`) into a number.
 *
 * Exported so the tweet capture reuses one parser rather than growing a second
 * copy of the unit table; the two would drift the moment X adds a suffix.
 */
export function parseMetricValue(raw: string): number {
  const cleaned = raw.replace(/,/g, '').trim()
  const match = cleaned.match(/^([\d.]+)\s*([kKmMbB万]?)$/)
  if (!match) return 0
  const num = Number(match[1])
  if (!Number.isFinite(num)) return 0
  const unit = match[2].toLowerCase()
  switch (unit) {
    case 'k':
      return num * 1_000
    case 'm':
      return num * 1_000_000
    case 'b':
      return num * 1_000_000_000
    case '万':
      return num * 10_000
    default:
      return num
  }
}

export function extractViews(tweet: HTMLElement): number {
  const analyticsLink = tweet.querySelector('a[href*="/analytics"]')
  const group = tweet.querySelector('div[role="group"]')
  const candidates = [
    analyticsLink?.textContent || '',
    analyticsLink?.getAttribute('aria-label') || '',
    group?.getAttribute('aria-label') || '',
  ]

  for (const text of candidates) {
    const match = text.match(/([\d.,]+(?:\s*[kKmMbB万])?)\s*(?:次查看|次观看|views?)/i)
    if (match) {
      const val = parseMetricValue(match[1])
      if (val > 0) return val
    }
  }

  // Fallback: check analyticsLink directly if only number
  if (analyticsLink?.textContent) {
    const val = parseMetricValue(analyticsLink.textContent.trim())
    if (val > 0) return val
  }
  return 0
}

export function extractReplies(tweet: HTMLElement): number {
  const replyBtn = tweet.querySelector('button[data-testid="reply"], div[data-testid="reply"]')
  const group = tweet.querySelector('div[role="group"]')
  const candidates = [
    replyBtn?.getAttribute('aria-label') || '',
    replyBtn?.textContent || '',
    group?.getAttribute('aria-label') || '',
  ]

  for (const text of candidates) {
    const match = text.match(/([\d.,]+(?:\s*[kKmMbB万])?)\s*(?:回复|repl(?:y|ies))/i)
    if (match) {
      const val = parseMetricValue(match[1])
      if (val >= 0) return val
    }
  }

  if (replyBtn?.textContent) {
    const val = parseMetricValue(replyBtn.textContent.trim())
    if (val >= 0) return val
  }
  return 0
}

export function extractCreatedAtMs(tweet: HTMLElement): number {
  const timeEl = tweet.querySelector('time[datetime]')
  if (!timeEl) return Date.now() - 3_600_000 // default 1h ago
  const datetime = timeEl.getAttribute('datetime')
  if (!datetime) return Date.now() - 3_600_000
  const parsed = new Date(datetime).getTime()
  return Number.isFinite(parsed) ? parsed : Date.now() - 3_600_000
}

const QUOTE_EXCLUDED_SELECTOR = '[data-testid="attachments"], [data-testid="quoteTweet"], [data-slot="embedded-tweet-frame"]'

function canonicalStatusUrl(href: string): { id: string; url: string } | null {
  const match = href.match(/^(?:https?:\/\/(?:[^/]+))?\/([^/?#]+(?:\/web)?)\/status\/(\d+)/i)
  if (match) {
    return { id: match[2], url: `https://x.com/${match[1]}/status/${match[2]}` }
  }
  const fallbackMatch = href.match(/\/status\/(\d+)/)
  if (!fallbackMatch) return null
  const fullUrl = href.startsWith('http') ? href.split(/[?#]/)[0] : `https://x.com${href.split(/[?#]/)[0]}`
  return { id: fallbackMatch[1], url: fullUrl }
}

function isNestedInsideInnerArticle(link: Element, tweet: HTMLElement): boolean {
  if (tweet.localName !== 'article') return false
  const owning = link.closest('article')
  return owning !== null && owning !== tweet
}

export function extractTweetIdAndUrl(tweet: HTMLElement): { id: string; url: string } {
  // 1. 优先取推文自身发布时间戳关联的 status 链接（避免误取推文内嵌引用卡片里的 /status/ 链接）
  const timeLink = tweet.querySelector('time')?.closest('a[href*="/status/"]')
  if (timeLink && !timeLink.closest(QUOTE_EXCLUDED_SELECTOR) && !isNestedInsideInnerArticle(timeLink, tweet)) {
    const canonical = canonicalStatusUrl(timeLink.getAttribute('href') || '')
    if (canonical) return canonical
  }

  // 1b. 新版 XDS 时间戳链接（无 <time> 标签，使用 id$="-time"）
  for (const xdsTimeLink of Array.from(tweet.querySelectorAll('a[id$="-time"][href*="/status/"]'))) {
    if (xdsTimeLink.closest(QUOTE_EXCLUDED_SELECTOR) || isNestedInsideInnerArticle(xdsTimeLink, tweet)) continue
    const canonical = canonicalStatusUrl(xdsTimeLink.getAttribute('href') || '')
    if (canonical) return canonical
  }

  // 2. 备用提取：扫描 status 链接，但严格排除引用转帖卡片与嵌套 article 内的链接
  const links = tweet.querySelectorAll('a[href*="/status/"]')
  for (const link of Array.from(links)) {
    if (link.closest(QUOTE_EXCLUDED_SELECTOR) || isNestedInsideInnerArticle(link, tweet)) continue
    const canonical = canonicalStatusUrl(link.getAttribute('href') || '')
    if (canonical) return canonical
  }
  return { id: `tweet-${Math.random().toString(36).slice(2, 8)}`, url: window.location.href }
}

export function extractAuthorAndText(tweet: HTMLElement): { author: string; text: string } {
  const userEl = tweet.querySelector('div[data-testid="User-Name"]')
  const author = userEl?.textContent?.replace(/\s+/g, ' ').trim() || '推特用户'

  const textEl = tweet.querySelector('div[data-testid="tweetText"]')
  const text = textEl?.textContent?.replace(/\s+/g, ' ').trim() || ''

  return { author, text }
}

export function extractTweetVelocityData(tweet: HTMLElement, nowMs = Date.now()): TweetVelocityData | null {
  const { id, url } = extractTweetIdAndUrl(tweet)
  const { author, text } = extractAuthorAndText(tweet)
  const views = extractViews(tweet)
  const replies = extractReplies(tweet)
  const createdAtMs = extractCreatedAtMs(tweet)

  const hoursAlive = toHoursAlive(nowMs, createdAtMs)
  if (hoursAlive <= 0) return null

  const pace = views / hoursAlive
  const tier = classifyTier(pace)
  const predictedExposure = computeExposure(pace, hoursAlive, replies)

  return {
    tweetId: id,
    author,
    url,
    text,
    views,
    replies,
    createdAtMs,
    hoursAlive,
    pace,
    tier,
    predictedExposure,
  }
}
