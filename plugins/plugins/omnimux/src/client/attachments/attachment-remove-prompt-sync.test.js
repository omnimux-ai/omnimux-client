import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'
import { dshPrimitivesForTest } from '../../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createAttachmentStore } from '@omnimux/client-shared/attachments-store'
import { adaptCardToAttachmentPayload } from '@omnimux/client-shared/asset-hub-data'
import {
  draftContainsLibraryPrompt,
  removeLibraryPrompt,
  resolveAttachmentAutoPrompt,
} from '@omnimux/client-shared/library-prompt'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

async function loadBundle(relPath, externals = ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client']) {
  const output = await build({
    plugins: [dshPrimitivesForTest()],
    entryPoints: [new URL(relPath, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    external: externals,
  })
  const mod = { exports: {} }
  const req = createRequire(import.meta.url)
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(req, mod, mod.exports)
  return mod.exports
}

let AttachmentTray
let AttachmentSubmitBridge

async function ensureBundlesLoaded() {
  if (AttachmentTray && AttachmentSubmitBridge) return
  ;({ AttachmentTray } = await loadBundle('./AttachmentTray.tsx'))
  ;({ AttachmentSubmitBridge } = await loadBundle('../composer-add/AttachmentSubmitBridge.jsx'))
}

async function mountComposerFixture({ sessionId = 'sess-ui5', initialDraft = '' } = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><body><div data-phase="conversation"><div data-composer-card><div id="tray"></div><div id="bridge"></div><div data-composer-input="true" contenteditable="true" tabindex="0"></div><button data-send-button>Send</button></div></div></body></html>',
    { url: 'http://127.0.0.1/' },
  )
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    CustomEvent: globalThis.CustomEvent,
    navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    MutationObserver: globalThis.MutationObserver,
    matchMedia: globalThis.matchMedia,
  }
  const store = createAttachmentStore()
  store.setActiveSessionId(sessionId)
  dom.window.__omnimuxAttachments = store
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Node = dom.window.Node
  globalThis.MutationObserver = dom.window.MutationObserver

  await ensureBundlesLoaded()

  let state = { draft: initialDraft, phase: 'plain', occurrences: [], draftRev: 1 }
  const trayRoot = createRoot(dom.window.document.getElementById('tray'))
  const bridgeRoot = createRoot(dom.window.document.getElementById('bridge'))

  const render = async () => {
    await act(async () => {
      bridgeRoot.render(
        React.createElement(AttachmentSubmitBridge, {
          sessionId,
          useInput: (selector) => selector(state),
          inputActions: {
            setDraft(value) {
              state = { ...state, draft: value, draftRev: state.draftRev + 1 }
              return true
            },
          },
          attachmentStore: store,
          attachmentAdmission: { arm() {} },
          getCurrentSessionId: () => sessionId,
          t: (key) => key,
        }),
      )
      trayRoot.render(
        React.createElement(AttachmentTray, {
          sessionId,
          session: { sessionId, id: sessionId },
          useInput: (selector) => selector(state),
          t: (key) => key,
        }),
      )
    })
  }

  await render()
  return {
    dom,
    store,
    getDraft: () => state.draft,
    async setDraft(value) {
      state = { ...state, draft: value, draftRev: state.draftRev + 1 }
      await render()
    },
    async rerender() {
      await render()
    },
    async close() {
      await act(async () => {
        trayRoot.unmount()
        bridgeRoot.unmount()
      })
      dom.window.close()
      globalThis.window = saved.window
      globalThis.document = saved.document
      globalThis.CustomEvent = saved.CustomEvent
      globalThis.HTMLElement = saved.HTMLElement
      globalThis.Node = saved.Node
      globalThis.MutationObserver = saved.MutationObserver
    },
  }
}

test('resolveAttachmentAutoPrompt and multi-line library-prompt helpers behave accurately', () => {
  const multi = '第一行：场景描述\n第二行：产品卖点'
  const draft = `自定义前缀\n${multi}\n自定义后缀`
  assert.equal(draftContainsLibraryPrompt(draft, multi), true)
  assert.equal(removeLibraryPrompt(draft, multi), '自定义前缀\n自定义后缀')
  assert.equal(removeLibraryPrompt(multi, multi), '')
  assert.equal(draftContainsLibraryPrompt('用户已经改写过', multi), false)

  assert.equal(resolveAttachmentAutoPrompt({ metadata: { autoPrompt: '  显式预填  ', prompt: '旧值' } }), '显式预填')
  assert.equal(resolveAttachmentAutoPrompt({ metadata: { entityType: 'template', prompt: '模板提示词' } }), '模板提示词')
  assert.equal(resolveAttachmentAutoPrompt({ metadata: { entityType: 'featured_app', prompt: '应用提示词' } }), '应用提示词')
  assert.equal(resolveAttachmentAutoPrompt({ metadata: { entityType: 'product', prompt: '产品描述' } }), '')
  assert.equal(resolveAttachmentAutoPrompt(null), '')

  const tplPayload = adaptCardToAttachmentPayload({
    id: 'tpl-mic',
    lane: 'featured',
    title: '街头麦克风真实试用',
    promptZh: '用「街头麦克风真实试用」做一条竖屏短视频。',
  })
  assert.equal(tplPayload.metadata.autoPrompt, '用「街头麦克风真实试用」做一条竖屏短视频。')

  const productPayload = adaptCardToAttachmentPayload({
    id: 'prod-1',
    lane: 'products',
    title: '便携麦',
    autoPrompt: '请围绕便携麦撰写卖点脚本',
    raw: { id: 'prod-1', name: '便携麦', price: '199' },
  })
  assert.equal(productPayload.metadata.autoPrompt, '请围绕便携麦撰写卖点脚本')
})

test('AttachmentTray remove button clears unmodified auto-populated template prompt and preserves user edits', async () => {
  const prompt = '用「街头麦克风真实试用」做一条真人出镜、像朋友种草竖屏短视频。'
  const env = await mountComposerFixture({ sessionId: 'sess-ui5', initialDraft: prompt })
  try {
    const payload = adaptCardToAttachmentPayload({
      id: 'tpl-mic-1',
      lane: 'featured',
      title: '街头麦克风真实试用',
      promptZh: prompt,
    })

    // 1. Removing an unmodified Featured template chip clears both chip and auto-populated prompt
    await act(async () => { env.store.addAttachment('sess-ui5', payload) })
    await env.rerender()
    let removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 1)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 0)
    assert.equal(env.getDraft(), '')

    // 2. Removing after user edits the prompt clears chip while preserving the edited text verbatim
    await act(async () => { env.store.addAttachment('sess-ui5', payload) })
    await env.setDraft('我手动改写后的跑鞋视频要求')
    removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 1)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 0)
    assert.equal(env.getDraft(), '我手动改写后的跑鞋视频要求')

    // 3. Removing when user appended custom text on another line removes only the template line
    await act(async () => { env.store.addAttachment('sess-ui5', payload) })
    await env.setDraft(`${prompt}\n补充：加上防水卖点`)
    removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 1)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 0)
    assert.equal(env.getDraft(), '补充：加上防水卖点')

    // 4. Two attachments sharing the same autoPrompt: removing the first keeps prompt, second clears it
    await act(async () => {
      env.store.addAttachment('sess-ui5', { ...payload, entityId: 'tpl-mic-a' })
      env.store.addAttachment('sess-ui5', { ...payload, entityId: 'tpl-mic-b' })
    })
    await env.setDraft(prompt)
    removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 2)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 1)
    assert.equal(env.getDraft(), prompt)
    removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 1)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 0)
    assert.equal(env.getDraft(), '')

    // 5. Removing a plain product attachment without autoPrompt leaves draft untouched
    const plainProduct = adaptCardToAttachmentPayload({
      id: 'prod-plain',
      lane: 'products',
      title: '运动鞋',
      raw: { id: 'prod-plain', name: '运动鞋', price: '399' },
    })
    await act(async () => { env.store.addAttachment('sess-ui5', plainProduct) })
    await env.setDraft('围绕运动鞋写三段脚本')
    removeBtns = env.dom.window.document.querySelectorAll('.omx-att-card__remove-btn')
    assert.equal(removeBtns.length, 1)
    await act(async () => { removeBtns[0].click() })
    await env.rerender()
    assert.equal(env.store.getSnapshot('sess-ui5').length, 0)
    assert.equal(env.getDraft(), '围绕运动鞋写三段脚本')
  } finally {
    await env.close()
  }
})
