/**
 * Plan A Precise Routing for OmniMux Dedicated X Tweet Writer (`x-tweet-writer`)
 */

import {
  TWEET_WRITER_MAX_SOURCE_CHARS,
  TWEET_WRITER_MAX_SPARK_CHARS,
  type TweetWriterOutcome,
} from 'omnimux-browser/src/protocol.ts'
import type { CopilotMenuItem, FeedHotTweet, TwitterCopilotScene, TwitterContext } from './types.ts'

export const DEDICATED_BADGE_LABEL = {
  zh: 'OmniMux 云端推文接口',
  en: 'OmniMux Cloud Tweet Engine',
} as const

export const DEDICATED_CLOUD_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.25 12.5H11.5a2.75 2.75 0 0 0 .71-5.41 4 4 0 0 0-7.96.31 2.55 2.55 0 0 0 0 5.1Z"/></svg>'

export interface TweetWriterRouteSpec {
  engine: 'tweet-writer'
  mode: 'remake' | 'reply'
  lang: 'zh' | 'en'
  sourceText: string
  spark?: string
  candidateCount: number
  enableRank: boolean
}

export interface SessionRouteSpec {
  engine: 'session'
  reason: string
}

export type CopilotExecutionRoute = TweetWriterRouteSpec | SessionRouteSpec

const REPLY_DETAIL_DEDICATED_IDS = new Set([
  'ai-tweet-reply-high',
  'ai-tweet-comment',
  'twitter-reply-en',
])

const POST_NEW_DEDICATED_IDS = new Set([
  'ai-hot-tweets',
  'twitter-post-en',
])

const POST_QUOTE_DEDICATED_IDS = new Set([
  'ai-retweet',
  'ai-quote-debate',
])

function clipText(raw: string | undefined, maxChars: number): string | undefined {
  const trimmed = (raw || '').trim()
  if (!trimmed) return undefined
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(0, maxChars)
}

/**
 * Whether a menu item should display the dedicated Tweet AI badge under the current scene and draft state.
 */
export function shouldShowDedicatedBadge(
  scene: TwitterCopilotScene,
  itemId: string,
  hasDraft: boolean,
): boolean {
  if (scene === 'REPLY_DETAIL') return REPLY_DETAIL_DEDICATED_IDS.has(itemId)
  if (scene === 'POST_QUOTE') return POST_QUOTE_DEDICATED_IDS.has(itemId)
  if (scene === 'POST_NEW') return !hasDraft && POST_NEW_DEDICATED_IDS.has(itemId)
  return false
}

/**
 * Empty-composer POST_NEW items that select a trending feed tweet as the remix seed.
 */
export function shouldPickSeedForItem(
  _scene: TwitterCopilotScene,
  item: Pick<CopilotMenuItem, 'id' | 'usesPerspective'>,
  isFreshInspiration: boolean,
): boolean {
  return isFreshInspiration && (item.usesPerspective === true || item.id === 'twitter-post-en')
}

/**
 * Build bounded `sourceText` from a selected feed seed (preserving quoted context when present).
 */
export function buildSeedSourceText(seed: FeedHotTweet): string {
  const main = (seed.text || '').trim()
  const quoted = (seed.quotedText || '').trim()
  if (!quoted) return clipText(main, TWEET_WRITER_MAX_SOURCE_CHARS) || ''
  const quotedBy = (seed.quotedAuthor || '').trim()
  const header = quotedBy ? `[Quoted post by @${quotedBy}]` : '[Quoted post]'
  const combined = main ? `${main}\n\n${header}\n${quoted}` : `${header}\n${quoted}`
  return clipText(combined, TWEET_WRITER_MAX_SOURCE_CHARS) || ''
}

function withOptionalAngle(draft: string | undefined, guidance: string): string {
  if (!draft) return guidance
  return clipText(`${draft}。${guidance}`, TWEET_WRITER_MAX_SPARK_CHARS) || draft
}

/**
 * Resolve whether an action routes to `x-tweet-writer` or stays on the general session model.
 */
export function resolveTweetWriterRoute(
  scene: TwitterCopilotScene,
  item: Pick<CopilotMenuItem, 'id'>,
  ctx: Pick<TwitterContext, 'draftText' | 'targetTweetText' | 'quotedTweetText' | 'feedHotTweets'>,
  locale: 'zh' | 'en',
): CopilotExecutionRoute {
  const draft = clipText(ctx.draftText, TWEET_WRITER_MAX_SPARK_CHARS)

  if (scene === 'REPLY_DETAIL' && REPLY_DETAIL_DEDICATED_IDS.has(item.id)) {
    const sourceText = clipText(ctx.targetTweetText, TWEET_WRITER_MAX_SOURCE_CHARS)
    if (!sourceText) return { engine: 'session', reason: 'missing-target-text' }

    if (item.id === 'ai-tweet-reply-high') {
      return {
        engine: 'tweet-writer',
        mode: 'reply',
        lang: locale,
        sourceText,
        ...(draft !== undefined ? { spark: draft } : {}),
        candidateCount: 3,
        enableRank: true,
      }
    }
    if (item.id === 'ai-tweet-comment') {
      const expertGuidance = locale === 'en'
        ? 'Provide structured engineering insights, architecture tradeoffs, or concrete implementation costs.'
        : '从系统架构、落地成本或工程边界条件补充结构化深度技术见解。'
      return {
        engine: 'tweet-writer',
        mode: 'reply',
        lang: locale,
        sourceText,
        spark: withOptionalAngle(draft, expertGuidance),
        candidateCount: 3,
        enableRank: true,
      }
    }
    // twitter-reply-en: lock lang to 'en' and bypass Chinese judge bias.
    return {
      engine: 'tweet-writer',
      mode: 'reply',
      lang: 'en',
      sourceText,
      ...(draft !== undefined ? { spark: draft } : {}),
      candidateCount: 3,
      enableRank: false,
    }
  }

  if (scene === 'POST_NEW' && POST_NEW_DEDICATED_IDS.has(item.id)) {
    if ((ctx.draftText || '').trim() !== '') {
      return { engine: 'session', reason: 'draft-present' }
    }
    const seed = ctx.feedHotTweets?.[0]
    const sourceText = seed ? buildSeedSourceText(seed) : ''
    if (!sourceText) {
      return { engine: 'session', reason: 'no-feed-seed' }
    }
    // Remake mode MUST NOT pass `spark`, otherwise stage-1 spark extraction from `source_text` is skipped.
    if (item.id === 'twitter-post-en') {
      return {
        engine: 'tweet-writer',
        mode: 'remake',
        lang: 'en',
        sourceText,
        candidateCount: 3,
        enableRank: false,
      }
    }
    return {
      engine: 'tweet-writer',
      mode: 'remake',
      lang: locale,
      sourceText,
      candidateCount: 3,
      enableRank: true,
    }
  }

  if (scene === 'POST_QUOTE' && POST_QUOTE_DEDICATED_IDS.has(item.id)) {
    const sourceText = clipText(ctx.quotedTweetText, TWEET_WRITER_MAX_SOURCE_CHARS)
    if (!sourceText) return { engine: 'session', reason: 'missing-quoted-text' }

    if (item.id === 'ai-retweet') {
      const valueAddGuidance = locale === 'en'
        ? 'Add concrete practitioner evidence, real-world case data, or an actionable extension beyond the quoted post.'
        : '在引用转发中补充一线实战案例、具体工程细节或可落地延伸观点，不复述原推。'
      return {
        engine: 'tweet-writer',
        mode: 'reply',
        lang: locale,
        sourceText,
        spark: withOptionalAngle(draft, valueAddGuidance),
        candidateCount: 3,
        enableRank: true,
      }
    }
    const debateGuidance = locale === 'en'
      ? 'Respectfully identify an engineering or business boundary condition where the quoted claim breaks down and offer an alternative tradeoff.'
      : '针对原推论点礼貌指出特定工程或业务边界条件下的局限性，并给出替代权衡解法。'
    return {
      engine: 'tweet-writer',
      mode: 'reply',
      lang: locale,
      sourceText,
      spark: withOptionalAngle(draft, debateGuidance),
      candidateCount: 3,
      enableRank: true,
    }
  }

  return { engine: 'session', reason: 'plan-a-session-route' }
}

const GENERIC_GATEWAY_FAILURE_RE = /^(?:task request failed|server_error)$/i

/**
 * Map a failed or non-ok {@link TweetWriterOutcome} into an actionable bilingual user toast.
 */
export function formatTweetWriterError(
  outcome: Exclude<TweetWriterOutcome, { status: 'ok' }>,
  locale: 'zh' | 'en',
): string {
  const en = locale === 'en'
  switch (outcome.status) {
    case 'needs-auth':
      if (outcome.code === 'official-credential-required') {
        return en
          ? 'Enable your OmniMux API key in Settings before using Tweet AI.'
          : '请在 OmniMux 设置中启用账号调用密钥后重试。'
      }
      return en
        ? 'Sign in to OmniMux first to use Tweet AI.'
        : '请先登录 OmniMux 账号后使用推文专用接口。'
    case 'quota-exceeded':
      return en
        ? 'Insufficient OmniMux credits for Tweet AI generation.'
        : 'OmniMux 额度不足，请充值后继续使用。'
    case 'similarity-rejected':
      return en
        ? 'Remake draft was too close to the source tweet. Try another trending post or write a draft.'
        : '复刻草稿与原帖过于接近，未通过原创度检查，请更换热帖或先写草稿。'
    case 'timeout':
      return en
        ? 'Tweet AI timed out, please retry.'
        : '推文专用接口响应超时，请稍后重试。'
    case 'unavailable':
      return outcome.message?.trim()
        || (en
          ? 'Tweet AI service is unavailable. Check OmniMux desktop status and version.'
          : '推文专用接口暂不可用，请确认桌面端版本并检查服务状态。')
    case 'cancelled':
      return en ? 'Tweet generation cancelled.' : '已取消推文生成。'
    case 'failed': {
      const rawMessage = outcome.message?.trim()
      if (!rawMessage || GENERIC_GATEWAY_FAILURE_RE.test(rawMessage)) {
        return en ? 'Tweet AI request failed, please retry.' : '推文专用接口调用失败，请稍后重试。'
      }
      return rawMessage
    }
  }
}
