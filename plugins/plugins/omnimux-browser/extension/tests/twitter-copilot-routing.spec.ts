// @vitest-environment jsdom
// @ts-nocheck
//
// 断言使用 node:assert/strict，且本文件不使用 TS 专有语法（guard-anti-cheat 与
// test-authoring-inspection 会对新测试文件执行 acorn 静态解析）。
import { beforeEach, describe, it, vi } from 'vitest'
import assert from 'node:assert/strict'

const runtimeHarness = vi.hoisted(() => {
  const sendMessageCalls = []
  let responder = async () => ({ ok: false, message: 'unhandled test message' })

  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        sendMessageCalls.push(msg)
        return responder(msg)
      },
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  }

  return {
    sendMessageCalls,
    setResponder: (fn) => {
      responder = fn
    },
  }
})

import { COPILOT_MENU_ITEMS } from '../src/content/twitter-copilot/prompts.ts'
import { extractTwitterContext, findAnchorComposerContainer } from '../src/content/twitter-copilot/extractor.ts'
import { injectTweetText } from '../src/content/twitter-copilot/injector.ts'
import { toggleCopilotMenu, disposeCopilotListeners } from '../src/content/twitter-copilot/menu.ts'
import {
  DEDICATED_BADGE_LABEL,
  DEDICATED_CLOUD_ICON_SVG,
  buildSeedSourceText,
  formatTweetWriterError,
  resolveTweetWriterRoute,
  shouldShowDedicatedBadge,
} from '../src/content/twitter-copilot/routing.ts'

const EXPECTED_DEDICATED = new Set([
  'REPLY_DETAIL:ai-tweet-reply-high',
  'REPLY_DETAIL:ai-tweet-comment',
  'REPLY_DETAIL:twitter-reply-en',
  'POST_NEW:ai-hot-tweets',
  'POST_NEW:twitter-post-en',
  'POST_QUOTE:ai-retweet',
  'POST_QUOTE:ai-quote-debate',
])

const EXPECTED_COUNT_BY_SCENE = {
  POST_NEW: 5,
  POST_QUOTE: 4,
  REPLY_DETAIL: 5,
  REPLY_FEED: 3,
}

const SAMPLE_SEED = {
  author: 'systems_builder',
  text: 'Single-loop agents with strict contracts outperform deeply nested multi-agent graphs.',
  stat: '24 replies, 41 reposts, 610 likes',
  quotedAuthor: 'ml_ops',
  quotedText: 'Schema checks caught 90% of regressions before deploy.',
}

async function flushAsync(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 10)
    })
  }
}

async function closeMenuAndSettle() {
  await new Promise((resolve) => {
    setTimeout(resolve, 35)
  })
  disposeCopilotListeners()
  await new Promise((resolve) => {
    setTimeout(resolve, 240)
  })
}

describe('twitter-copilot Plan A routing, badges, and Fail-Loud behavior', () => {
  beforeEach(async () => {
    await closeMenuAndSettle()
    document.body.innerHTML = ''
    document.documentElement.lang = 'zh-CN'
    runtimeHarness.sendMessageCalls.length = 0
    runtimeHarness.setResponder(async () => ({ ok: false, message: 'unexpected runtime message' }))
    try {
      localStorage.removeItem('dsh_configured_locale')
      localStorage.removeItem('omnimux_locale')
    } catch {
      // ignore storage errors in jsdom
    }
    if (!globalThis.requestAnimationFrame) {
      globalThis.requestAnimationFrame = (cb) => {
        cb(0)
        return 1
      }
    }
  })

  it('routes all 4 scenes x 17 items strictly according to Plan A matrix', () => {
    assert.equal(COPILOT_MENU_ITEMS.length, 17)

    for (const scene of ['POST_NEW', 'POST_QUOTE', 'REPLY_DETAIL', 'REPLY_FEED']) {
      const items = COPILOT_MENU_ITEMS.filter((it) => it.scenes.includes(scene))
      assert.equal(items.length, EXPECTED_COUNT_BY_SCENE[scene], `unexpected item count for ${scene}`)

      for (const item of items) {
        const key = `${scene}:${item.id}`
        const isDedicated = EXPECTED_DEDICATED.has(key)

        // Empty-composer state with full context available
        const readyCtx = {
          draftText: '',
          targetTweetText: 'Why verification checks matter in agent orchestration.',
          quotedTweetText: 'Edge inference can replace specialized cloud pipelines.',
          feedHotTweets: [SAMPLE_SEED],
        }
        const route = resolveTweetWriterRoute(scene, item, readyCtx, 'zh')

        if (isDedicated) {
          assert.equal(route.engine, 'tweet-writer', `${key} must route to tweet-writer when empty+ready`)
          if (scene === 'POST_NEW') {
            assert.equal(route.mode, 'remake')
            assert.equal('spark' in route, false, `${key} remake must omit spark`)
            assert.equal(route.sourceText.includes('[Quoted post by @ml_ops]'), true)
          } else {
            assert.equal(route.mode, 'reply')
          }
          if (item.id === 'twitter-reply-en' || item.id === 'twitter-post-en') {
            assert.equal(route.lang, 'en', `${key} must lock lang='en'`)
            assert.equal(route.enableRank, false, `${key} must disable rank bias`)
          } else {
            assert.equal(route.lang, 'zh')
            assert.equal(route.enableRank, true)
          }
        } else {
          assert.equal(route.engine, 'session', `${key} must stay on session`)
          assert.equal(route.reason, 'plan-a-session-route')
        }

        // Badge gating vs draft state
        assert.equal(
          shouldShowDedicatedBadge(scene, item.id, false),
          isDedicated,
          `empty-draft badge mismatch for ${key}`,
        )
        const expectedWithDraft = scene === 'POST_NEW' ? false : isDedicated
        assert.equal(
          shouldShowDedicatedBadge(scene, item.id, true),
          expectedWithDraft,
          `filled-draft badge mismatch for ${key}`,
        )
      }
    }

    // Missing seed in POST_NEW falls back deterministically to session before RPC dispatch
    const noSeedHot = resolveTweetWriterRoute(
      'POST_NEW',
      { id: 'ai-hot-tweets' },
      { draftText: '', feedHotTweets: [] },
      'zh',
    )
    assert.deepEqual(noSeedHot, { engine: 'session', reason: 'no-feed-seed' })

    // Missing quoted tweet in POST_QUOTE falls back to session reason
    const noQuote = resolveTweetWriterRoute(
      'POST_QUOTE',
      { id: 'ai-retweet' },
      { draftText: '', quotedTweetText: '' },
      'zh',
    )
    assert.deepEqual(noQuote, { engine: 'session', reason: 'missing-quoted-text' })

    // Missing target tweet in REPLY_DETAIL falls back to session reason
    const noReplyTarget = resolveTweetWriterRoute(
      'REPLY_DETAIL',
      { id: 'ai-tweet-reply-high' },
      { draftText: '', targetTweetText: '' },
      'zh',
    )
    assert.deepEqual(noReplyTarget, { engine: 'session', reason: 'missing-target-text' })

    // Quoted feed seed text formatting keeps quoted context when main body is empty
    const quotedOnlySource = buildSeedSourceText({
      author: 'curator',
      text: '',
      stat: '0 replies',
      quotedAuthor: 'author_x',
      quotedText: 'Core insight here.',
    })
    assert.equal(quotedOnlySource, '[Quoted post by @author_x]\nCore insight here.')
  })

  it('supports T27 nested home composer lookup, toggles POST_NEW badges in zh/en, and rejects orphan buttons', async () => {
    document.body.innerHTML = `
      <main>
        <div data-testid="primaryColumn">
          <div class="home-composer-outer">
            <div class="composer-top-row">
              <div class="input-cell">
                <div data-testid="tweetTextarea_0_label">
                  <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true"></div>
                </div>
              </div>
            </div>
            <div class="composer-bottom-row">
              <div data-testid="toolBar">
                <button type="button" class="omnimux-copilot-anchor-btn" id="home-btn">G</button>
                <button type="button" data-testid="tweetButtonInline">发帖</button>
              </div>
            </div>
          </div>
          <button type="button" id="orphan-btn">孤立按钮</button>
        </div>
      </main>
    `

    const homeBtn = document.getElementById('home-btn')
    const orphanBtn = document.getElementById('orphan-btn')
    const textarea = document.querySelector('div[data-testid="tweetTextarea_0"]')

    assert.equal(findAnchorComposerContainer(homeBtn)?.className, 'home-composer-outer')
    assert.equal(findAnchorComposerContainer(orphanBtn), null)

    // 1. Empty draft in Chinese UI -> shows 2 dedicated cloud SVG icons with bilingual accessible labels
    assert.equal(DEDICATED_CLOUD_ICON_SVG.includes('<svg '), true)
    assert.equal(DEDICATED_BADGE_LABEL.zh, 'OmniMux 云端推文接口')
    assert.equal(DEDICATED_BADGE_LABEL.en, 'OmniMux Cloud Tweet Engine')
    const emptyCtx = extractTwitterContext(homeBtn, 'POST_NEW')
    assert.equal(emptyCtx.draftText, '')
    toggleCopilotMenu(homeBtn, 'POST_NEW')
    let badges = Array.from(document.querySelectorAll('.omnimux-copilot-menu-item__badge'))
    assert.deepEqual(
      badges.map((el) => el.closest('.omnimux-copilot-menu-item')?.getAttribute('data-item-id')),
      ['ai-hot-tweets', 'twitter-post-en'],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('data-engine')),
      ['tweet-writer', 'tweet-writer'],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('role')),
      ['img', 'img'],
    )
    assert.deepEqual(
      badges.map((el) => Boolean(el.querySelector('svg'))),
      [true, true],
    )
    assert.deepEqual(
      badges.map((el) => el.textContent?.trim()),
      ['', ''],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('aria-label')),
      [DEDICATED_BADGE_LABEL.zh, DEDICATED_BADGE_LABEL.zh],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('title')),
      [DEDICATED_BADGE_LABEL.zh, DEDICATED_BADGE_LABEL.zh],
    )
    assert.equal(document.querySelector('.omnimux-copilot-dropdown')?.textContent?.includes('·'), false)

    // Close menu and switch UI to English ('en' locale -> 'OmniMux Cloud Tweet Engine')
    await closeMenuAndSettle()
    document.documentElement.lang = 'en'
    const nativeBtn = document.querySelector('[data-testid="tweetButtonInline"]')
    nativeBtn.textContent = 'Post'
    const langSpy = vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US')
    const langsSpy = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US', 'en'])
    toggleCopilotMenu(homeBtn, 'POST_NEW')
    badges = Array.from(document.querySelectorAll('.omnimux-copilot-menu-item__badge'))
    assert.deepEqual(
      badges.map((el) => Boolean(el.querySelector('svg'))),
      [true, true],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('role')),
      ['img', 'img'],
    )
    assert.deepEqual(
      badges.map((el) => el.textContent?.trim()),
      ['', ''],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('aria-label')),
      [DEDICATED_BADGE_LABEL.en, DEDICATED_BADGE_LABEL.en],
    )
    assert.deepEqual(
      badges.map((el) => el.getAttribute('title')),
      [DEDICATED_BADGE_LABEL.en, DEDICATED_BADGE_LABEL.en],
    )
    langSpy.mockRestore()
    langsSpy.mockRestore()
    await closeMenuAndSettle()

    // 2. Filled draft in T27 nested home composer -> extractTwitterContext reads draftText & menu renders 0 badges
    textarea.textContent = '写一个关于模型评测与测试成本的观点'
    const filledCtx = extractTwitterContext(homeBtn, 'POST_NEW')
    assert.equal(filledCtx.draftText, '写一个关于模型评测与测试成本的观点')
    assert.deepEqual(
      resolveTweetWriterRoute('POST_NEW', { id: 'ai-hot-tweets' }, filledCtx, 'zh'),
      { engine: 'session', reason: 'draft-present' },
    )
    toggleCopilotMenu(homeBtn, 'POST_NEW')
    assert.equal(document.querySelectorAll('.omnimux-copilot-menu-item__badge').length, 0)
  })

  it('preserves multi-paragraph dedicated formatting without banned-phrase double-charge retries', async () => {
    const longMultiParagraph = [
      '第一段先把真实瓶颈点透：系统卡住通常不在模型智力，而在上下文污染与无约束的重试风暴。',
      '',
      '此外，值得注意的是，把验证门槛前置到每次构建之后，能把八成回归拦截在合并前；真正需要高并发时再独立 Worker 队列也不迟。',
    ].join('\n')

    document.body.innerHTML = `
      <main>
        <article data-testid="tweet" tabindex="-1">
          <div data-testid="User-Name"><a role="link" href="/arch">@arch</a></div>
          <div data-testid="tweetText">多智能体系统到底该不该一上来就拆成十个节点？</div>
        </article>
        <div class="reply-box">
          <div data-testid="tweetTextarea_0_label">
            <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true"></div>
          </div>
          <div data-testid="toolBar">
            <button type="button" class="omnimux-copilot-anchor-btn" id="reply-btn">G</button>
            <button type="button" data-testid="tweetButtonInline">回复</button>
          </div>
        </div>
      </main>
    `

    const replyBtn = document.getElementById('reply-btn')
    const ta = document.querySelector('div[data-testid="tweetTextarea_0"]')

    // Direct preserveFormatting check keeps >= 100 char multi-paragraph content intact
    const ok = await injectTweetText(`"${longMultiParagraph}"`, replyBtn, 'zh', { preserveFormatting: true })
    assert.equal(ok, true)
    assert.equal(ta.textContent, longMultiParagraph)
    assert.equal(ta.textContent.includes('\n\n'), true)
    assert.equal(ta.textContent.length > 100, true)

    // Clear textarea and click ai-tweet-reply-high through real menu dispatch:
    // Response contains "此外，值得注意的是" -> must NOT double-charge retry or hit DSH_TWITTER_COPILOT_GENERATE
    ta.textContent = ''
    let tweetWriterCalls = 0
    runtimeHarness.setResponder(async (msg) => {
      if (msg.type === 'DSH_TWITTER_COPILOT_TWEET_WRITER') {
        tweetWriterCalls += 1
        return {
          ok: true,
          outcome: {
            status: 'ok',
            taskId: 'xtw_multi_1',
            mode: 'reply',
            lang: 'zh',
            winner: longMultiParagraph,
            candidateCount: 3,
            topScore: 92.1,
          },
        }
      }
      if (msg.type === 'DSH_TWITTER_COPILOT_LOG') return { ok: true, persisted: true }
      return { ok: false, message: 'unexpected message' }
    })

    toggleCopilotMenu(replyBtn, 'REPLY_DETAIL')
    const itemBtn = document.querySelector('.omnimux-copilot-menu-item[data-item-id="ai-tweet-reply-high"]')
    itemBtn.click()
    await flushAsync()

    assert.equal(tweetWriterCalls, 1)
    assert.equal(
      runtimeHarness.sendMessageCalls.some((m) => m.type === 'DSH_TWITTER_COPILOT_GENERATE'),
      false,
      'dedicated path must never invoke local/session fallback',
    )
    const twPayload = runtimeHarness.sendMessageCalls.find((m) => m.type === 'DSH_TWITTER_COPILOT_TWEET_WRITER')?.payload
    assert.equal(twPayload.mode, 'reply')
    assert.equal(twPayload.lang, 'zh')
    assert.equal(twPayload.enableRank, true)
    assert.equal(ta.textContent, longMultiParagraph)

    const logCall = runtimeHarness.sendMessageCalls.find((m) => m.type === 'DSH_TWITTER_COPILOT_LOG')
    assert.equal(logCall.entry.generation.engine, 'tweet-writer')
    assert.equal(logCall.entry.generation.retried, false)
  })

  it('fails loudly across all non-ok outcomes without falling back to DSH_TWITTER_COPILOT_GENERATE', async () => {
    const bilingualCases = [
      {
        outcome: { status: 'needs-auth', code: 'official-credential-required', message: 'raw' },
        zh: '请在 OmniMux 设置中启用账号调用密钥后重试。',
        en: 'Enable your OmniMux API key in Settings before using Tweet AI.',
      },
      {
        outcome: { status: 'needs-auth', code: 'needs-omnimux', message: 'raw' },
        zh: '请先登录 OmniMux 账号后使用推文专用接口。',
        en: 'Sign in to OmniMux first to use Tweet AI.',
      },
      {
        outcome: { status: 'quota-exceeded', message: 'raw' },
        zh: 'OmniMux 额度不足，请充值后继续使用。',
        en: 'Insufficient OmniMux credits for Tweet AI generation.',
      },
      {
        outcome: { status: 'similarity-rejected', message: 'raw' },
        zh: '复刻草稿与原帖过于接近，未通过原创度检查，请更换热帖或先写草稿。',
        en: 'Remake draft was too close to the source tweet. Try another trending post or write a draft.',
      },
      {
        outcome: { status: 'timeout', message: 'raw' },
        zh: '推文专用接口响应超时，请稍后重试。',
        en: 'Tweet AI timed out, please retry.',
      },
      {
        outcome: { status: 'unavailable', message: '' },
        zh: '推文专用接口暂不可用，请确认桌面端版本并检查服务状态。',
        en: 'Tweet AI service is unavailable. Check OmniMux desktop status and version.',
      },
      {
        outcome: { status: 'failed', code: 'gateway-502', message: '' },
        zh: '推文专用接口调用失败，请稍后重试。',
        en: 'Tweet AI request failed, please retry.',
      },
    ]

    for (const c of bilingualCases) {
      const zhMsg = formatTweetWriterError(c.outcome, 'zh')
      const enMsg = formatTweetWriterError(c.outcome, 'en')
      assert.equal(zhMsg, c.zh)
      assert.equal(enMsg, c.en)
      assert.equal(zhMsg.includes('·'), false)
      assert.equal(enMsg.includes('·'), false)

      // Drive real POST_QUOTE click flow through menu.ts for each error status
      await closeMenuAndSettle()
      document.body.innerHTML = `
        <div role="dialog">
          <div data-testid="tweetTextarea_0_label">
            <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true"></div>
          </div>
          <div data-testid="attachments">
            <div data-testid="quoteTweet">
              <div data-testid="User-Name"><a role="link" href="/quoted_author">@quoted_author</a></div>
              <div data-testid="tweetText">Original post quoted for debate and practitioner evidence.</div>
            </div>
          </div>
          <div data-testid="toolBar">
            <button type="button" class="omnimux-copilot-anchor-btn" id="quote-btn">G</button>
            <button type="button" data-testid="tweetButton">发帖</button>
          </div>
        </div>
      `
      runtimeHarness.sendMessageCalls.length = 0
      runtimeHarness.setResponder(async (msg) => {
        if (msg.type === 'DSH_TWITTER_COPILOT_TWEET_WRITER') {
          return { ok: true, outcome: c.outcome }
        }
        if (msg.type === 'DSH_TWITTER_COPILOT_LOG') return { ok: true, persisted: true }
        return { ok: false, message: 'unexpected' }
      })

      const quoteBtn = document.getElementById('quote-btn')
      toggleCopilotMenu(quoteBtn, 'POST_QUOTE')
      document.querySelector('.omnimux-copilot-menu-item[data-item-id="ai-retweet"]').click()
      await flushAsync()

      const toast = document.getElementById('omnimux-copilot-toast')
      assert.equal(toast?.textContent, c.zh)
      assert.equal(document.querySelector('div[data-testid="tweetTextarea_0"]')?.textContent, '')
      assert.equal(
        runtimeHarness.sendMessageCalls.some((m) => m.type === 'DSH_TWITTER_COPILOT_GENERATE'),
        false,
      )
    }
  })
})
