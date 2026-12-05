// @vitest-environment jsdom
// @ts-nocheck
//
// 断言使用 node:assert/strict，且本文件不使用 TS 专有语法（guard-anti-cheat 与
// test-authoring-inspection 会对新测试文件执行 acorn 静态解析）。
import { beforeEach, describe, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import fc from 'fast-check'

const runtimeHarness = (() => {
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
})()

import {
  INJECTOR_COPY,
  findComposerTargetForAnchor,
  injectTweetText,
} from '../src/content/twitter-copilot/injector.ts'
import { disposeCopilotListeners, toggleCopilotMenu } from '../src/content/twitter-copilot/menu.ts'
import { formatTweetWriterError } from '../src/content/twitter-copilot/routing.ts'

async function flushAsync(ticks = 8) {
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
    setTimeout(resolve, 120)
  })
}

function makeReplyComposerHtml(boxId, initialText = '') {
  return `
    <div id="${boxId}">
      <div data-testid="tweetTextarea_0_label">
        <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true">${initialText}</div>
      </div>
      <div data-testid="toolBar">
        <button type="button" class="omnimux-copilot-anchor-btn" id="${boxId}-btn">G</button>
        <button type="button" data-testid="tweetButtonInline">回复</button>
      </div>
    </div>
  `
}

describe('Twitter Copilot detached-anchor injection & generic gateway failure localization', () => {
  const clipboardWrites = []

  beforeEach(async () => {
    await closeMenuAndSettle()
    document.body.innerHTML = ''
    document.documentElement.lang = 'zh-CN'
    runtimeHarness.sendMessageCalls.length = 0
    clipboardWrites.length = 0
    Object.assign(navigator, {
      clipboard: {
        writeText: async (text) => {
          clipboardWrites.push(text)
        },
      },
    })
  })

  it('injects directly into captured textarea when anchorButton detaches during async generation', async () => {
    document.body.innerHTML = makeReplyComposerHtml('reply-card')
    const anchorBtn = document.getElementById('reply-card-btn')
    const textarea = document.querySelector('#reply-card div[data-testid="tweetTextarea_0"]')

    const capturedTarget = findComposerTargetForAnchor(anchorBtn)
    assert.ok(capturedTarget)
    assert.equal(capturedTarget.textarea, textarea)

    // Simulate X unmounting the compact anchor node while async request runs
    anchorBtn.remove()
    assert.equal(anchorBtn.isConnected, false)
    assert.equal(anchorBtn.parentElement, null)

    const ok = await injectTweetText('段落一\n\n段落二', anchorBtn, 'zh', {
      preserveFormatting: true,
      capturedTarget,
    })

    assert.equal(ok, true)
    assert.equal(textarea.textContent, '段落一\n\n段落二')
    assert.deepEqual(clipboardWrites, [])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.injected.zh)
  })

  it('recovers replacement textarea inside the same connected container when both anchor and original textarea remounted', async () => {
    document.body.innerHTML = makeReplyComposerHtml('reply-card')
    const anchorBtn = document.getElementById('reply-card-btn')
    const labelWrap = document.querySelector('#reply-card [data-testid="tweetTextarea_0_label"]')
    const oldTextarea = document.querySelector('#reply-card div[data-testid="tweetTextarea_0"]')

    const capturedTarget = findComposerTargetForAnchor(anchorBtn)
    assert.ok(capturedTarget)

    anchorBtn.remove()
    oldTextarea.remove()
    const newTextarea = document.createElement('div')
    newTextarea.setAttribute('data-testid', 'tweetTextarea_0')
    newTextarea.setAttribute('role', 'textbox')
    newTextarea.setAttribute('contenteditable', 'true')
    labelWrap.appendChild(newTextarea)

    const ok = await injectTweetText('重建输入框后仍准确回填', anchorBtn, 'zh', {
      preserveFormatting: true,
      capturedTarget,
    })

    assert.equal(ok, true)
    assert.equal(newTextarea.textContent, '重建输入框后仍准确回填')
    assert.deepEqual(clipboardWrites, [])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.injected.zh)
  })

  it('keeps multi-composer isolation when detached btn2 belongs to box2', async () => {
    document.body.innerHTML = `${makeReplyComposerHtml('box1', '一号框原文')}${makeReplyComposerHtml('box2', '')}`
    const btn2 = document.getElementById('box2-btn')
    const ta1 = document.querySelector('#box1 div[data-testid="tweetTextarea_0"]')
    const ta2 = document.querySelector('#box2 div[data-testid="tweetTextarea_0"]')

    const capturedTarget = findComposerTargetForAnchor(btn2)
    assert.ok(capturedTarget)
    btn2.remove()

    const ok = await injectTweetText('二号框回复', btn2, 'zh', {
      preserveFormatting: true,
      capturedTarget,
    })

    assert.equal(ok, true)
    assert.equal(ta2.textContent, '二号框回复')
    assert.equal(ta1.textContent, '一号框原文')
    assert.deepEqual(clipboardWrites, [])
  })

  it('falls back safely to clipboard when captured container closes before completion (no cross-box injection)', async () => {
    document.body.innerHTML = `${makeReplyComposerHtml('box1', '首页输入框保持不变')}${makeReplyComposerHtml('dialog-box', '')}`
    const dialogBox = document.getElementById('dialog-box')
    const dialogBtn = document.getElementById('dialog-box-btn')
    const ta1 = document.querySelector('#box1 div[data-testid="tweetTextarea_0"]')

    const capturedTarget = findComposerTargetForAnchor(dialogBtn)
    assert.ok(capturedTarget)

    // User closes the modal entirely while generation is in flight
    dialogBox.remove()

    const ok = await injectTweetText('关闭弹窗后的安全剪贴板文案', dialogBtn, 'zh', {
      preserveFormatting: true,
      capturedTarget,
    })

    assert.equal(ok, true)
    assert.equal(ta1.textContent, '首页输入框保持不变')
    assert.deepEqual(clipboardWrites, ['关闭弹窗后的安全剪贴板文案'])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.copiedToClipboard.zh)
  })

  it('rejects global fallback for connected orphan button outside composer container', async () => {
    document.body.innerHTML = `
      <div id="composer">
        <div data-testid="tweetTextarea_0_label">
          <div data-testid="tweetTextarea_0" role="textbox" contenteditable="true">保持原文</div>
        </div>
      </div>
      <button type="button" class="omnimux-copilot-anchor-btn" id="orphan-btn">G</button>
    `
    const orphanBtn = document.getElementById('orphan-btn')
    const ta = document.querySelector('#composer div[data-testid="tweetTextarea_0"]')

    const capturedTarget = findComposerTargetForAnchor(orphanBtn)
    assert.equal(capturedTarget, null)

    const ok = await injectTweetText('孤立图标文案', orphanBtn, 'zh', { capturedTarget })
    assert.equal(ok, true)
    assert.equal(ta.textContent, '保持原文')
    assert.deepEqual(clipboardWrites, ['孤立图标文案'])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.copiedToClipboard.zh)
  })

  it('localizes generic Task request failed and server_error messages while preserving specific gateway errors', () => {
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'omnimux-request-failed', message: 'Task request failed' }, 'zh'),
      '推文专用接口调用失败，请稍后重试。',
    )
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'omnimux-request-failed', message: 'Task request failed' }, 'en'),
      'Tweet AI request failed, please retry.',
    )
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'server_error', message: 'server_error' }, 'zh'),
      '推文专用接口调用失败，请稍后重试。',
    )
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'server_error', message: 'server_error' }, 'en'),
      'Tweet AI request failed, please retry.',
    )
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'rate-limit', message: 'Upstream rate limit' }, 'zh'),
      'Upstream rate limit',
    )
    assert.equal(
      formatTweetWriterError({ status: 'failed', code: 'rate-limit', message: 'Upstream rate limit' }, 'en'),
      'Upstream rate limit',
    )
  })

  it('injects directly via menu click flow when anchorButton detaches mid-flight on both tweet-writer and session paths', async () => {
    const setupDetailPage = () => {
      document.body.innerHTML = `
        <main>
          <article data-testid="tweet" tabindex="-1">
            <div data-testid="User-Name"><a role="link" href="/tester">@tester</a></div>
            <div data-testid="tweetText">从零写渲染引擎看似自由，进入修改阶段才会暴露维护成本。</div>
          </article>
          ${makeReplyComposerHtml('inline-reply', '')}
        </main>
      `
    }

    // 1. Dedicated tweet-writer click path (ai-tweet-reply-high)
    setupDetailPage()
    const replyBtn1 = document.getElementById('inline-reply-btn')
    const ta1 = document.querySelector('#inline-reply div[data-testid="tweetTextarea_0"]')
    runtimeHarness.setResponder(async (msg) => {
      if (msg.type === 'DSH_TWITTER_COPILOT_TWEET_WRITER') {
        replyBtn1.remove()
        return {
          ok: true,
          outcome: {
            status: 'ok',
            taskId: 'xtw_detach_1',
            mode: 'reply',
            lang: 'zh',
            winner: '第一段观点\n\n第二段补充实战边界。',
            candidateCount: 3,
          },
        }
      }
      if (msg.type === 'DSH_TWITTER_COPILOT_LOG') return { ok: true, persisted: true }
      return { ok: false, message: 'unexpected' }
    })

    toggleCopilotMenu(replyBtn1, 'REPLY_DETAIL')
    document.querySelector('.omnimux-copilot-menu-item[data-item-id="ai-tweet-reply-high"]').click()
    await flushAsync()

    assert.equal(ta1.textContent, '第一段观点\n\n第二段补充实战边界。')
    assert.deepEqual(clipboardWrites, [])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.injected.zh)

    // 2. Sibling session click path (ai-tweet-reply-follow)
    await closeMenuAndSettle()
    setupDetailPage()
    clipboardWrites.length = 0
    const replyBtn2 = document.getElementById('inline-reply-btn')
    const ta2 = document.querySelector('#inline-reply div[data-testid="tweetTextarea_0"]')
    runtimeHarness.setResponder(async (msg) => {
      if (msg.type === 'DSH_TWITTER_COPILOT_GENERATE') {
        replyBtn2.remove()
        return { ok: true, text: '同感，我们上次在交付修改阶段也踩过同样的坑。' }
      }
      if (msg.type === 'DSH_TWITTER_COPILOT_LOG') return { ok: true, persisted: true }
      return { ok: false, message: 'unexpected' }
    })

    toggleCopilotMenu(replyBtn2, 'REPLY_DETAIL')
    document.querySelector('.omnimux-copilot-menu-item[data-item-id="ai-tweet-reply-follow"]').click()
    await flushAsync()

    assert.equal(ta2.textContent, '同感，我们上次在交付修改阶段也踩过同样的坑。')
    assert.deepEqual(clipboardWrites, [])
    assert.equal(document.getElementById('omnimux-copilot-toast')?.textContent, INJECTOR_COPY.injected.zh)
  })

  it('keeps generated reply completions scoped to the composer selected before the request (#573)', async () => {
    // For either reply route and any detachment, replacement or closure during generation, only the selected editor gets the reply, with clipboard fallback on closure.
    const routes = [
      { item: 'ai-tweet-reply-high', message: 'DSH_TWITTER_COPILOT_TWEET_WRITER' },
      { item: 'ai-tweet-reply-follow', message: 'DSH_TWITTER_COPILOT_GENERATE' },
    ]
    const schedule = fc.record({
      routeIndex: fc.integer({ min: 0, max: 1 }),
      change: fc.constantFrom('detach', 'replace', 'close'),
      targetFirst: fc.boolean(),
      replyId: fc.integer({ min: 1, max: 200 }),
    })

    vi.useFakeTimers()
    try {
      await fc.assert(fc.asyncProperty(schedule, async ({ routeIndex, change, targetFirst, replyId }) => {
        clipboardWrites.length = 0
        const route = routes.at(routeIndex)
        const reply = `交付以后再检查边界，样例 ${replyId}。`
        const targetHtml = makeReplyComposerHtml('property-target')
        const otherHtml = makeReplyComposerHtml('property-other', '原有草稿')
        document.body.innerHTML = `
          <main>
            <article data-testid="tweet" tabindex="-1">
              <div data-testid="User-Name"><a role="link" href="/tester">@tester</a></div>
              <div data-testid="tweetText">渲染引擎的维护成本需要真实的交付数据。</div>
            </article>
            ${targetFirst ? targetHtml + otherHtml : otherHtml + targetHtml}
          </main>
        `
        const anchor = document.getElementById('property-target-btn')
        const target = document.getElementById('property-target')
        const otherBox = document.querySelector('#property-other [role="textbox"]')
        let selectedBox = target.querySelector('[role="textbox"]')
        let generationCalls = 0
        runtimeHarness.setResponder(async (message) => {
          if (message.type === 'DSH_TWITTER_COPILOT_LOG') return { ok: true, persisted: true }
          assert.equal(message.type, route.message)
          generationCalls += 1
          anchor.remove()
          otherBox.focus()
          if (change === 'replace') {
            const replacement = selectedBox.cloneNode(false)
            selectedBox.replaceWith(replacement)
            selectedBox = replacement
          }
          if (change === 'close') target.remove()
          return routeIndex === 0
            ? { ok: true, outcome: { status: 'ok', taskId: 'reply', mode: 'reply', lang: 'zh', winner: reply, candidateCount: 3 } }
            : { ok: true, text: reply }
        })

        try {
          toggleCopilotMenu(anchor, 'REPLY_DETAIL')
          document.querySelector(`.omnimux-copilot-menu-item[data-item-id="${route.item}"]`).click()
          await vi.runAllTimersAsync()
          assert.equal(generationCalls, 1)
          assert.equal(otherBox.textContent, '原有草稿')
          assert.equal(selectedBox.textContent, change === 'close' ? '' : reply)
          assert.deepEqual(clipboardWrites, change === 'close' ? [reply] : [])
        } finally {
          disposeCopilotListeners()
          await vi.runAllTimersAsync()
        }
      }), {
        seed: 573,
        numRuns: 16,
        examples: [
          [{ routeIndex: 0, change: 'detach', targetFirst: true, replyId: 1 }],
          [{ routeIndex: 1, change: 'detach', targetFirst: true, replyId: 1 }],
          [{ routeIndex: 0, change: 'replace', targetFirst: false, replyId: 2 }],
          [{ routeIndex: 1, change: 'close', targetFirst: false, replyId: 2 }],
        ],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('localizes every generic gateway failure spelling and preserves diagnostic messages (#573)', () => {
    // For supported languages, blank or generic failed outcomes use actionable localized copy and specific messages remain available.
    const copy = { zh: '推文专用接口调用失败，请稍后重试。', en: 'Tweet AI request failed, please retry.' }
    const generic = fc.constantFrom('', 'Task request failed', 'server_error')
    const padding = fc.constantFrom('', ' ', '\t')
    fc.assert(fc.property(
      fc.constantFrom('zh', 'en'), generic, padding, padding, fc.boolean(), fc.integer({ min: 1, max: 599 }),
      (locale, message, prefix, suffix, uppercase, status) => {
        const normalizedMessage = uppercase ? message.toUpperCase() : message
        const failure = { status: 'failed', code: 'omnimux-request-failed' }
        assert.equal(formatTweetWriterError({ ...failure, message: prefix + normalizedMessage + suffix }, locale), locale === 'zh' ? copy.zh : copy.en)
        const diagnosis = `Upstream rejected the operation (${status})`
        assert.equal(formatTweetWriterError({ ...failure, message: prefix + diagnosis + suffix }, locale), diagnosis)
      },
    ), {
      seed: 573,
      numRuns: 28,
      examples: [['zh', 'Task request failed', '', '', false, 429], ['en', 'server_error', '', '', false, 429]],
    })
  })
})
