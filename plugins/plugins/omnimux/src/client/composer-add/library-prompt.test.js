import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import fc from 'fast-check'
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  removeLibraryPrompt,
} from '@omnimux/client-shared/library-prompt'

const bridgeOutput = await build({
  entryPoints: [new URL('./AttachmentSubmitBridge.jsx', import.meta.url).pathname],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['react'],
})
const bridgeModule = { exports: {} }
new Function('require', 'module', 'exports', bridgeOutput.outputFiles[0].text)(
  createRequire(import.meta.url),
  bridgeModule,
  bridgeModule.exports,
)
const { AttachmentSubmitBridge } = bridgeModule.exports

const nonEmptyPromptArb = fc
  .string({ minLength: 1, maxLength: 60 })
  .map((s) => s.replace(/[\r\n]/g, ' ').trim())
  .filter((s) => s.length > 0)

const draftLinesArb = fc
  .array(fc.string({ maxLength: 40 }).map((s) => s.replace(/[\r\n]/g, ' ')), { maxLength: 6 })
  .map((lines) => lines.join('\n'))

test('property: mergeLibraryPrompt & removeLibraryPrompt satisfy inclusion, idempotence, and lossless removal', () => {
  fc.assert(
    fc.property(draftLinesArb, nonEmptyPromptArb, (draft, prompt) => {
      const merged = mergeLibraryPrompt(draft, prompt)
      assert.equal(draftContainsLibraryPrompt(merged, prompt), true)
      assert.equal(mergeLibraryPrompt(merged, prompt), merged)

      const originalNonEmpty = draft
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      const mergedLines = merged.split('\n').map((line) => line.trim())
      for (const line of originalNonEmpty) {
        assert.ok(mergedLines.includes(line), `missing original line: ${line}`)
      }

      if (!draftContainsLibraryPrompt(draft, prompt)) {
        const removed = removeLibraryPrompt(merged, prompt)
        assert.equal(draftContainsLibraryPrompt(removed, prompt), false)
        const removedLines = removed
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
        assert.deepEqual(removedLines, originalNonEmpty)
      }
    }),
    { seed: 733, numRuns: 50 },
  )
})

async function mountBridge({
  sessionId = 'sess-active',
  activeSessionId = sessionId,
  initialDraft = '',
  phase = 'plain',
  occurrences = [],
  draftRev = 1,
  acceptMutation = true,
} = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><body><div data-phase="conversation"><div data-composer-card><div id="bridge"></div><div data-composer-input="true" contenteditable="true" tabindex="0"></div><button data-send-button>Send</button></div></div></body></html>',
    { url: 'http://127.0.0.1/' },
  )
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    CustomEvent: globalThis.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  let state = { draft: initialDraft, phase, occurrences, draftRev }
  const setDraftCalls = []
  const insertTextCalls = []
  const draftChangedEvents = []
  let currentId = activeSessionId

  const onDraftChanged = (event) => {
    draftChangedEvents.push(event.detail)
  }
  dom.window.addEventListener(COMPOSER_DRAFT_CHANGED_EVENT, onDraftChanged)

  const root = createRoot(dom.window.document.querySelector('#bridge'))
  const render = async () => {
    await act(async () => {
      root.render(
        React.createElement(AttachmentSubmitBridge, {
          sessionId,
          useInput: (selector) => selector(state),
          inputActions: {
            setDraft: (value) => {
              setDraftCalls.push(value)
              if (!acceptMutation) return false
              state = { ...state, draft: value, draftRev: state.draftRev + 1 }
              return true
            },
          },
          insertText: (text, span) => {
            insertTextCalls.push({ text, span })
            if (!acceptMutation) return false
            state = { ...state, draft: state.draft + text, draftRev: state.draftRev + 1 }
            return true
          },
          attachmentStore: { getSnapshot: () => [] },
          attachmentAdmission: { arm() {} },
          getCurrentSessionId: () => currentId,
          t: (key) => key,
        }),
      )
    })
  }

  await render()

  return {
    dom,
    setDraftCalls,
    insertTextCalls,
    draftChangedEvents,
    getState: () => state,
    setCurrentSessionId: (next) => { currentId = next },
    publish: async (next) => {
      state = { ...state, ...next }
      await render()
    },
    dispatchPrompt: async (detail) => {
      let ev
      await act(async () => {
        ev = new dom.window.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
          detail,
          cancelable: true,
        })
        dom.window.dispatchEvent(ev)
      })
      return ev
    },
    async close() {
      dom.window.removeEventListener(COMPOSER_DRAFT_CHANGED_EVENT, onDraftChanged)
      await act(async () => root.unmount())
      dom.window.close()
      globalThis.window = saved.window
      globalThis.document = saved.document
      globalThis.CustomEvent = saved.CustomEvent
      globalThis.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT
    },
  }
}

test('AttachmentSubmitBridge consumes LIBRARY_STAGE_PROMPT_EVENT in active session, supports consecutive append & toggle remove, and focuses editor', async () => {
  const env = await mountBridge({ sessionId: 'sess-1', initialDraft: '已有用户草稿' })
  try {
    const p1 = '请基于模板「拍摄与投放揭示」，结合我的产品卖点生成对应视频脚本。'
    const p2 = '请基于模板「秘密货架测试」，结合我的产品卖点生成对应视频脚本。'

    // 1. 快速连续派发两条提示词（未触发 React 重渲染前也能依次追加，不互相覆盖）
    let ev1
    let ev2
    await act(async () => {
      ev1 = new env.dom.window.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
        detail: { prompt: p1, sessionId: 'sess-1' },
        cancelable: true,
      })
      ev2 = new env.dom.window.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
        detail: { prompt: p2, sessionId: 'sess-1' },
        cancelable: true,
      })
      env.dom.window.dispatchEvent(ev1)
      env.dom.window.dispatchEvent(ev2)
    })

    assert.equal(ev1.defaultPrevented, true)
    assert.equal(ev2.defaultPrevented, true)
    assert.deepEqual(env.setDraftCalls, [
      `已有用户草稿\n${p1}`,
      `已有用户草稿\n${p1}\n${p2}`,
    ])
    assert.equal(
      env.dom.window.document.activeElement,
      env.dom.window.document.querySelector('[data-composer-input="true"]'),
    )
    assert.equal(env.draftChangedEvents.at(-1)?.draft, `已有用户草稿\n${p1}\n${p2}`)

    // 2. 同步状态后派发 remove 仅撤回第一条
    await env.publish({ draft: `已有用户草稿\n${p1}\n${p2}` })
    const evRemove = await env.dispatchPrompt({ prompt: p1, sessionId: 'sess-1', mode: 'remove' })
    assert.equal(evRemove.defaultPrevented, true)
    assert.equal(env.getState().draft, `已有用户草稿\n${p2}`)
    assert.equal(env.draftChangedEvents.at(-1)?.draft, `已有用户草稿\n${p2}`)
  } finally {
    await env.close()
  }
})

test('AttachmentSubmitBridge respects native occurrences, phase guards, and session isolation', async () => {
  const refText = '参考视频：https://example.com/v'
  const env = await mountBridge({
    sessionId: 'sess-A',
    initialDraft: `需求 ${refText}`,
    draftRev: 5,
    occurrences: [
      { source: 'omnimux-video-link', ref: 'https://example.com/v', offset: 3, length: refText.length },
    ],
  })
  try {
    const prompt = '请基于模板「微距质感」，结合我的产品卖点生成对应视频脚本。'

    // 1. 异会话事件被忽略
    const wrongSession = await env.dispatchPrompt({ prompt, sessionId: 'sess-B' })
    assert.equal(wrongSession.defaultPrevented, false)
    assert.equal(env.insertTextCalls.length, 0)
    assert.equal(env.setDraftCalls.length, 0)

    // 2. 'default' 会话视作未指定，由当前活跃会话接管，且带 occurrences 走 insertText（绝不扁平化引用）
    const defaultEv = await env.dispatchPrompt({ prompt, sessionId: 'default' })
    assert.equal(defaultEv.defaultPrevented, true)
    assert.equal(env.setDraftCalls.length, 0)
    assert.equal(env.insertTextCalls.length, 1)
    assert.equal(env.insertTextCalls[0].text, `\n${prompt}`)
    assert.deepEqual(env.insertTextCalls[0].span, { start: 4, end: 4, draftRev: 5 })

    // 3. occurrences 草稿下 remove 不调用 setDraft 覆写引用
    await env.publish({ draft: `${env.getState().draft}` })
    const removeEv = await env.dispatchPrompt({ prompt, sessionId: 'sess-A', mode: 'remove' })
    assert.equal(removeEv.defaultPrevented, false)
    assert.equal(env.setDraftCalls.length, 0)

    // 4. 非 plain 相位（busy / claimed）均拒绝写入
    await env.publish({ phase: 'busy', occurrences: [] })
    const busyEv = await env.dispatchPrompt({ prompt: '另一句提示词', sessionId: 'sess-A' })
    assert.equal(busyEv.defaultPrevented, false)
    assert.equal(env.setDraftCalls.length, 0)

    await env.publish({ phase: 'claimed', occurrences: [] })
    const claimedEv = await env.dispatchPrompt({ prompt: 'claimed 阶段提示词', sessionId: 'sess-A' })
    assert.equal(claimedEv.defaultPrevented, false)
    assert.equal(env.setDraftCalls.length, 0)
  } finally {
    await env.close()
  }
})
