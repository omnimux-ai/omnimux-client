import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createGuideStore } from '@omnimux/client-shared/session-guide-state'
import { guideZh, guideEn } from './catalog.js'

const guideZhMap = new Map(Object.entries(guideZh))

async function loadBundledModule(relPath) {
  const output = await build({
    entryPoints: [new URL(relPath, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react'],
    alias: {
      'dsh-ui-kit/duration-control': new URL('../../../../packages/dsh-ui-kit/lib/duration-control.js', import.meta.url).pathname,
    },
  })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports)
  return module.exports
}

const { SessionGuide } = await loadBundledModule('./SessionGuide.jsx')
const { MarketingInsightModal } = await loadBundledModule('./MarketingInsightModal.jsx')
const { UrlToVideoModal } = await loadBundledModule('./UrlToVideoModal.jsx')
const { RecreateViralAdsModal } = await loadBundledModule('./RecreateViralAdsModal.jsx')
const { BulkCreateAdsModal } = await loadBundledModule('./BulkCreateAdsModal.jsx')

/** 加载会话附件 Store：复刻板块写入的就是这个全局单例，断言看到的是真实挂载结果。 */
async function loadAttachmentStore() {
  const output = await build({ entryPoints: [new URL('../../../../packages/client-shared/src/attachments-store.js', import.meta.url).pathname], bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react'] })
  const attachments = { exports: {} }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(createRequire(import.meta.url), attachments, attachments.exports)
  return attachments.exports
}

/** 刷新微任务队列，让真源拉取的 promise 与 React 提交都落地。 */
async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
  })
}

test('session guide switches drafts without a reference panel or send interception', async () => {
  const dom = new JSDOM('<div id="root" data-phase="hero"><div id="guide"></div><div data-composer-input="true" contenteditable="true"></div><button data-send-button>Send</button></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const store = createGuideStore()
  const root = createRoot(document.querySelector('#guide'))
  let owner = 'A'
  let draft = ''
  let phase = 'plain'
  let blank = true
  let writes = 0
  let sends = 0
  let workbenchSnapshot = { sessionId: 'A', state: { panelOpen: false } }
  const listeners = new Set()
  const workbench = { subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }, getSnapshot: () => workbenchSnapshot }
  const setPanel = (sessionId, panelOpen) => act(async () => {
    workbenchSnapshot = { sessionId, state: { panelOpen } }
    for (const listener of listeners) listener()
  })
  const props = () => ({ sessionId: owner, useSession: selector => selector({ blank }), useConversation: selector => selector({ activeTargets: new Set() }),
    useInput: selector => selector({ draft, phase }), inputActions: { setDraft(value) { draft = value; writes++ } },
    getCurrentSessionId: () => owner, store, workbench, t: key => key,
  })
  const render = () => act(async () => root.render(React.createElement(SessionGuide, props())))
  const click = async selector => act(async () => document.querySelector(selector).click())
  document.querySelector('[data-send-button]').addEventListener('click', () => sends++)
  try {
    await render()
    assert.equal(document.querySelectorAll('.omnimux-pill-btn').length, 0, '首页不再渲染四个快捷按钮')
    assert.ok(document.querySelector('[data-omnimux-explore-section]'), '探索模板仍在')
    assert.equal(sends, 0, 'choosing a task never submits')
    draft += '\nkeep this edit'
    await render()
    const savedDraft = draft
    const savedState = store.get(owner)
    const savedWrites = writes
    await setPanel(owner, true)
    // 面板打开 ⇒ 分栏紧凑态：卡片流撤场，但简洁模式宿主仍在（#1591 契约）。
    assert.equal(document.querySelector('[data-omnimux-explore-section]'), null, '面板打开时收回完整卡片流')
    assert.ok(
      Boolean(document.querySelector('[data-omnimux-starter-guide].is-compact')),
      '面板打开时必须保留会话栏简洁模式宿主',
    )
    assert.ok(
      Boolean(document.querySelector('[data-omnimux-starter-host]')),
      '简洁模式仍要挂 starter-host，输入框才能贴底',
    )
    await setPanel(owner, false)
    assert.ok(document.querySelector('[data-omnimux-explore-section]'), '面板关闭后探索模板回归')
    assert.ok(document.querySelector('[data-omnimux-starter-host]'))
    assert.equal(draft, savedDraft)
    assert.equal(store.get(owner), savedState)
    assert.equal(writes, savedWrites)
    await setPanel('another-session', true)
    assert.equal(document.querySelector('[data-omnimux-explore-section]'), null, 'workbench 全局分栏打开时不渲染完整卡片')
    assert.ok(
      document.querySelector('[data-omnimux-starter-guide].is-compact'),
      '分栏紧凑态下必须保留会话栏简洁模式宿主与输入框',
    )
    await setPanel('another-session', false)
    assert.ok(document.querySelector('[data-omnimux-explore-section]'), '分栏关闭后探索模板回归')
    await click('[data-send-button]')
    assert.equal(sends, 1, 'normal send needs no extra synchronization gesture')
    owner = 'B'
    draft = ''
    await render()
    assert.equal(document.querySelector('.omnimux-starter-materials'), null)
    assert.equal(store.get('B').selectedId, null)
    blank = false
    await render()
    assert.equal(document.querySelector('[data-omnimux-starter-guide]'), null)
    assert.equal(document.querySelector('[data-omnimux-starter-host]'), null)
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('popular starters render 4 cards and marketing insight modal flows draft into input', async () => {
  const dom = new JSDOM('<div id="root" data-phase="hero"><div id="guide"></div><div data-composer-input="true" contenteditable="true"></div></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const store = createGuideStore()
  const root = createRoot(document.querySelector('#guide'))
  let draft = ''
  let writes = 0
  const workbenchSnapshot = { sessionId: 'A', state: { panelOpen: false } }
  const workbench = { subscribe: () => () => {}, getSnapshot: () => workbenchSnapshot }
  const props = (localeMap = guideZh) => {
    const table = new Map(Object.entries(localeMap))
    return {
      sessionId: 'A', useSession: s => s({ blank: true }), useConversation: s => s({ activeTargets: new Set() }),
      useInput: s => s({ draft, phase: 'plain' }), inputActions: { setDraft(v) { draft = v; writes++ } },
      getCurrentSessionId: () => 'A', store, workbench, t: key => table.get(key) || key,
    }
  }
  const render = (localeMap = guideZh) => act(async () => root.render(React.createElement(SessionGuide, props(localeMap))))
  const click = async sel => act(async () => document.querySelector(sel).click())

  try {
    // 1. 中文环境渲染与验证
    await render(guideZh)
    // 验证 4 个卡片均已呈现
    const popularCards = document.querySelectorAll('[data-popular-starter-id]')
    assert.equal(popularCards.length, 4)
    assert.equal(popularCards[0].dataset.popularStarterId, 'marketing-insight')
    assert.equal(popularCards[1].dataset.popularStarterId, 'url-to-video')
    assert.equal(popularCards[2].dataset.popularStarterId, 'recreate-viral-ads')
    assert.equal(popularCards[3].dataset.popularStarterId, 'bulk-create-ads')

    // 2. 点击批量创建广告卡片打开全功能模态框
    await click('[data-popular-starter-id="bulk-create-ads"]')
    await render(guideZh)
    assert.ok(document.querySelector('.omnimux-bulk-modal'))
    // 输入简报并提交
    const briefInput = document.querySelector('.omnimux-bulk-textarea')
    await act(async () => {
      const propKey = Object.keys(briefInput).find(k => k.startsWith('__reactProps$'))
      if (propKey && briefInput[propKey]?.onChange) {
        briefInput[propKey].onChange({ target: { value: '智能发光降噪耳机快速开箱测评' } })
      }
    })
    await click('.omnimux-bulk-submit-btn')
    await render(guideZh)
    assert.equal(document.querySelector('.omnimux-bulk-modal'), null)
    assert.ok(draft.includes('智能发光降噪耳机快速开箱测评'))
    assert.equal(writes, 1)

    // 3. 点击营销洞察卡片打开模态框，验证结构化表单与必填/选填标识
    await click('[data-popular-starter-id="marketing-insight"]')
    await render(guideZh)
    const modal = document.querySelector('.omnimux-insight-modal')
    assert.ok(modal, 'modal should open')
    const items = document.querySelectorAll('[data-insight-id]')
    assert.equal(items.length, 6)
    
    // 验证当前选中的 TikTok 创作者场景表单渲染
    assert.ok(document.querySelector('.omnimux-insight-form-container'))
    const productField = document.querySelector('[data-insight-field="product"]')
    assert.ok(productField, 'product input field should be present')
    const reqTags = document.querySelectorAll('.omnimux-insight-required-tag')
    assert.ok(reqTags.length >= 1, 'required tags should be rendered')
    const optTags = document.querySelectorAll('.omnimux-insight-optional-tag')
    assert.equal(optTags.length, 0, 'optional pills should be omitted')

    // 4. 未填必填项直接提交，触发校验提示
    await click('.omnimux-insight-submit')
    await render(guideZh)
    assert.ok(document.querySelector('.omnimux-insight-error-banner'), 'validation error banner should be visible')
    assert.equal(writes, 1, 'no draft write should happen on validation failure')

    // 5. 填写必填项并提交
    await act(async () => {
      const prodProps = Object.keys(productField).find(k => k.startsWith('__reactProps$'))
      if (prodProps && productField[prodProps]?.onChange) {
        productField[prodProps].onChange({ target: { value: '智能骨传导运动耳机' } })
      }
      const marketField = document.querySelector('[data-insight-field="market"]')
      const mktProps = Object.keys(marketField).find(k => k.startsWith('__reactProps$'))
      if (mktProps && marketField[mktProps]?.onChange) {
        marketField[mktProps].onChange({ target: { value: '欧美市场' } })
      }
    })
    await click('.omnimux-insight-submit')
    await render(guideZh)
    assert.equal(document.querySelector('.omnimux-insight-modal'), null, 'modal should close')
    assert.ok(draft.includes('智能骨传导运动耳机'), 'draft should contain entered product')
    assert.ok(draft.includes('欧美市场'), 'draft should contain entered market')
    assert.equal(writes, 2)

    // 6. 再次打开并切换到第2项（广告ROAS分析），验证场景表单字段联动切换
    await click('[data-popular-starter-id="marketing-insight"]')
    await render(guideZh)
    await click(`[data-insight-id="${items[1].dataset.insightId}"]`)
    await render(guideZh)
    const platformField = document.querySelector('[data-insight-field="platform"]')
    assert.ok(platformField, 'platform input should be present for ads-roas')
    await click('.omnimux-insight-close')
    await render(guideZh)
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('marketing insight modal flows draft into input when mounted directly', async () => {
  const dom = new JSDOM('<div id="root"><div id="modal"></div></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.querySelector('#modal'))
  let draft = ''
  let writes = 0
  let isOpen = true
  const t = key => guideZhMap.get(key) || key
  const render = () => act(async () => root.render(React.createElement(MarketingInsightModal, {
    isOpen,
    onClose: () => { isOpen = false },
    t,
    onSubmitDraft: (prompt) => {
      draft = prompt
      writes++
      isOpen = false
    },
  })))
  const click = async sel => act(async () => document.querySelector(sel).click())

  try {
    await render()
    const modal = document.querySelector('.omnimux-insight-modal')
    assert.ok(modal, 'modal should open')
    const items = document.querySelectorAll('[data-insight-id]')
    assert.equal(items.length, 6)

    assert.ok(document.querySelector('.omnimux-insight-form-container'))
    const productField = document.querySelector('[data-insight-field="product"]')
    assert.ok(productField, 'product input field should be present')
    const reqTags = document.querySelectorAll('.omnimux-insight-required-tag')
    assert.ok(reqTags.length >= 1, 'required tags should be rendered')
    const optTags = document.querySelectorAll('.omnimux-insight-optional-tag')
    assert.equal(optTags.length, 0, 'optional pills should be omitted')

    await click('.omnimux-insight-submit')
    await render()
    assert.ok(document.querySelector('.omnimux-insight-error-banner'), 'validation error banner should be visible')
    assert.equal(writes, 0, 'no draft write should happen on validation failure')

    await act(async () => {
      const prodProps = Object.keys(productField).find(k => k.startsWith('__reactProps$'))
      if (prodProps && productField[prodProps]?.onChange) {
        productField[prodProps].onChange({ target: { value: '智能骨传导运动耳机' } })
      }
      const marketField = document.querySelector('[data-insight-field="market"]')
      const mktProps = Object.keys(marketField).find(k => k.startsWith('__reactProps$'))
      if (mktProps && marketField[mktProps]?.onChange) {
        marketField[mktProps].onChange({ target: { value: '欧美市场' } })
      }
    })
    await click('.omnimux-insight-submit')
    await render()
    assert.equal(document.querySelector('.omnimux-insight-modal'), null, 'modal should close')
    assert.ok(draft.includes('智能骨传导运动耳机'), 'draft should contain entered product')
    assert.ok(draft.includes('欧美市场'), 'draft should contain entered market')
    assert.equal(writes, 1)

    isOpen = true
    await render()
    await click(`[data-insight-id="${items[1].dataset.insightId}"]`)
    await render()
    const platformField = document.querySelector('[data-insight-field="platform"]')
    assert.ok(platformField, 'platform input should be present for ads-roas')
    await click('.omnimux-insight-close')
    await render()
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('url to video modal renders carousel and submits video ad prompt', async () => {
  const dom = new JSDOM('<div id="root"><div id="modal"></div></div>', { url: 'http://localhost/' })
  dom.window.HTMLInputElement.prototype.attachEvent = () => {}
  dom.window.HTMLTextAreaElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.Element.prototype.attachEvent = () => {}
  dom.window.Element.prototype.detachEvent = () => {}
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.querySelector('#modal'))
  let draft = ''
  let writes = 0
  let isOpen = true
  const t = key => guideZhMap.get(key) || key
  const render = () => act(async () => root.render(React.createElement(UrlToVideoModal, {
    isOpen,
    onClose: () => { isOpen = false },
    t,
    onSubmitDraft: (prompt) => {
      draft = prompt
      writes++
      isOpen = false
    },
  })))
  const click = async sel => act(async () => document.querySelector(sel).click())

  try {
    await render()
    const modal = document.querySelector('.omnimux-u2v-modal')
    assert.ok(modal, 'url-to-video modal should open')

    const cards = document.querySelectorAll('.omnimux-u2v-card')
    assert.ok(cards.length >= 1)

    await click('.omnimux-u2v-submit')
    await render()
    assert.ok(document.querySelector('.omnimux-u2v-error'))
    assert.equal(writes, 0)

    const input = document.querySelector('.omnimux-u2v-input')
    await act(async () => {
      const propKey = Object.keys(input).find(k => k.startsWith('__reactProps$'))
      if (propKey && input[propKey]?.onChange) {
        input[propKey].onChange({ target: { value: 'https://www.amazon.com/dp/B09XYZ1234' } })
      }
    })

    const autoBtn = document.querySelector('.omnimux-u2v-auto-btn')
    const durationControl = document.querySelector('[data-dsh-duration-control="true"]')
    const slider = durationControl.querySelector('input[type="range"]')
    const durationInput = durationControl.querySelector('input[type="text"]')
    assert.equal(slider.disabled, false, 'slider must never be disabled in auto mode')
    assert.equal(autoBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(durationControl.getAttribute('data-muted'), 'true')
    assert.equal(durationInput.value.trim(), '自动')

    await act(async () => {
      const sliderProps = Object.keys(slider).find(k => k.startsWith('__reactProps$'))
      if (sliderProps && slider[sliderProps]?.onChange) {
        slider[sliderProps].onChange({ target: { value: '30' } })
      }
    })
    await render()
    assert.equal(autoBtn.getAttribute('aria-pressed'), 'false', 'auto mode should be toggled off after dragging slider')
    assert.equal(durationControl.getAttribute('data-muted'), 'false')
    assert.equal(durationInput.value.trim(), '30', 'duration numeric input should update to 30')

    const styleBtns = document.querySelectorAll('.omnimux-u2v-style-btn')
    assert.equal(styleBtns.length, 9)
    await click('.omnimux-u2v-style-btn:nth-child(7)')

    const ratioBtns = document.querySelectorAll('.omnimux-u2v-ratio-btn')
    assert.equal(ratioBtns.length, 6)
    await click('.omnimux-u2v-ratio-btn:nth-child(2)')

    await click('.omnimux-u2v-submit')
    await render()
    assert.equal(document.querySelector('.omnimux-u2v-modal'), null, 'modal should close')
    assert.ok(draft.includes('https://www.amazon.com/dp/B09XYZ1234'))
    assert.ok(draft.includes('16:9'))
    assert.equal(writes, 1)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('recreate viral ads modal allows mode selection, handles file selection and submits prompt', async () => {
  const dom = new JSDOM('<div id="root"><div id="modal"></div></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.querySelector('#modal'))
  let draft = ''
  let submittedAttachments = []
  let writes = 0
  let isOpen = true
  const t = key => guideZhMap.get(key) || key
  const render = () => act(async () => root.render(React.createElement(RecreateViralAdsModal, {
    isOpen,
    onClose: () => { isOpen = false },
    t,
    uploadAttachment: async (file) => ({
      id: `exp_${file.name}`,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size || 10,
      path: `/managed/explore-uploads/${file.name}`,
      url: `/omnimux/inspiration/local/media/explore-uploads/${file.name}`,
    }),
    onSubmitDraft: (prompt, options) => {
      draft = prompt
      submittedAttachments = options?.attachments || []
      writes++
      isOpen = false
    },
  })))
  const click = async sel => act(async () => document.querySelector(sel).click())

  try {
    await render()
    const modal = document.querySelector('.omnimux-recreate-modal')
    assert.ok(modal, 'recreate viral ads modal should open')

    const closeBtn = document.querySelector('.omnimux-split-modal-close')
    assert.ok(closeBtn, 'external close button should be present')
    await click('.omnimux-split-modal-close')
    await render()
    assert.equal(document.querySelector('.omnimux-recreate-modal'), null, 'modal should close on close button click')

    isOpen = true
    await render()

    const navDown = document.querySelector('.omnimux-recreate-nav-down')
    assert.ok(navDown)
    await click('.omnimux-recreate-nav-down')
    await render()

    const modeCards = document.querySelectorAll('.omnimux-clone-mode-card')
    assert.equal(modeCards.length, 2)
    await click('.omnimux-clone-mode-card:nth-child(1)')
    await render()
    assert.ok(document.querySelector('.omnimux-clone-mode-card:nth-child(1)').classList.contains('active'))

    await click('.omnimux-recreate-submit-btn')
    await render()
    assert.ok(document.querySelector('.omnimux-recreate-error-msg'))
    assert.equal(writes, 0)

    const videoInput = document.querySelector('input[type="file"][accept*="video"]')
    assert.ok(videoInput)
    const fakeVideoFile = new dom.window.File(['video bytes'], 'viral-hook-sample.mp4', { type: 'video/mp4' })
    await act(async () => {
      const propKey = Object.keys(videoInput).find(k => k.startsWith('__reactProps$'))
      if (propKey && videoInput[propKey]?.onChange) {
        videoInput[propKey].onChange({ target: { files: [fakeVideoFile], value: '' } })
      }
    })
    await render()
    assert.ok(document.querySelector('.omnimux-recreate-selected-file-card'))
    assert.ok(document.querySelector('.omnimux-recreate-file-name').textContent.includes('viral-hook-sample.mp4'))

    const textarea = document.querySelector('.omnimux-recreate-textarea')
    assert.ok(textarea)
    await act(async () => {
      const propKey = Object.keys(textarea).find(k => k.startsWith('__reactProps$'))
      if (propKey && textarea[propKey]?.onChange) {
        textarea[propKey].onChange({ target: { value: '替换为轻奢女装产品展示，突出优雅剪裁与面料垂坠感' } })
      }
    })
    await render()

    const refInput = document.querySelectorAll('input[type="file"]')[1]
    assert.ok(refInput)
    const fakeImageFile = new dom.window.File(['img bytes'], 'dress-ref-1.jpg', { type: 'image/jpeg' })
    await act(async () => {
      const propKey = Object.keys(refInput).find(k => k.startsWith('__reactProps$'))
      if (propKey && refInput[propKey]?.onChange) {
        refInput[propKey].onChange({ target: { files: [fakeImageFile], value: '' } })
      }
    })
    await render()
    assert.equal(document.querySelectorAll('.omnimux-recreate-ref-pill').length, 1)

    await click('.omnimux-recreate-submit-btn')
    await render()
    assert.equal(document.querySelector('.omnimux-recreate-modal'), null, 'modal should close')
    assert.ok(draft.includes('viral-hook-sample.mp4'))
    assert.ok(draft.includes('重现结构'))
    assert.ok(draft.includes('替换为轻奢女装产品展示'))
    assert.ok(draft.includes('dress-ref-1.jpg'))
    assert.equal(submittedAttachments.length, 2)
    assert.equal(writes, 1)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('bulk create ads modal allows brief, references, ratio, duration, stepper and submits prompt', async () => {
  const dom = new JSDOM('<div id="root"><div id="modal"></div></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.querySelector('#modal'))
  let draft = ''
  let bulkAttachments = []
  let writes = 0
  let isOpen = true
  const t = key => guideZhMap.get(key) || key
  const render = () => act(async () => root.render(React.createElement(BulkCreateAdsModal, {
    isOpen,
    onClose: () => { isOpen = false },
    t,
    uploadAttachment: async (file) => ({
      id: `exp_${file.name}`,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size || 10,
      path: `/managed/explore-uploads/${file.name}`,
      url: `/omnimux/inspiration/local/media/explore-uploads/${file.name}`,
    }),
    onSubmitDraft: (prompt, options) => {
      draft = prompt
      bulkAttachments = options?.attachments || []
      writes++
      isOpen = false
    },
  })))
  const click = async sel => act(async () => document.querySelector(sel).click())

  try {
    await render()
    const modal = document.querySelector('.omnimux-bulk-modal')
    assert.ok(modal, 'bulk create ads modal should open')

    const closeBtn = document.querySelector('.omnimux-split-modal-close')
    assert.ok(closeBtn)
    await click('.omnimux-split-modal-close')
    await render()
    assert.equal(document.querySelector('.omnimux-bulk-modal'), null)

    isOpen = true
    await render()

    await click('.omnimux-bulk-nav-next')
    await render()

    await click('.omnimux-bulk-submit-btn')
    await render()
    assert.ok(document.querySelector('.omnimux-bulk-error-msg'))
    assert.equal(writes, 0)

    const textarea = document.querySelector('.omnimux-bulk-textarea')
    assert.ok(textarea)
    await act(async () => {
      const propKey = Object.keys(textarea).find(k => k.startsWith('__reactProps$'))
      if (propKey && textarea[propKey]?.onChange) {
        textarea[propKey].onChange({ target: { value: '智能温感保温杯，突出长效锁温与极简外观' } })
      }
    })
    await render()

    const fileInput = document.querySelector('input[type="file"]')
    assert.ok(fileInput)
    const fakeFile = new dom.window.File(['ref'], 'cup-spec.png', { type: 'image/png' })
    await act(async () => {
      const propKey = Object.keys(fileInput).find(k => k.startsWith('__reactProps$'))
      if (propKey && fileInput[propKey]?.onChange) {
        fileInput[propKey].onChange({ target: { files: [fakeFile], value: '' } })
      }
    })
    await render()
    assert.equal(document.querySelectorAll('.omnimux-bulk-ref-pill').length, 1)

    const ratioBtns = document.querySelectorAll('.omnimux-bulk-ratio-btn')
    assert.equal(ratioBtns.length, 5)
    await click('.omnimux-bulk-ratio-btn:nth-child(1)')
    await render()

    const stepperPlus = document.querySelectorAll('.omnimux-bulk-stepper-btn')[1]
    assert.ok(stepperPlus)
    await click('.omnimux-bulk-stepper-btn:nth-child(3)')
    await render()
    assert.equal(document.querySelector('.omnimux-bulk-stepper-value').textContent, '5')

    await click('.omnimux-bulk-submit-btn')
    await render()
    assert.equal(document.querySelector('.omnimux-bulk-modal'), null, 'modal should close')
    assert.ok(draft.includes('智能温感保温杯'))
    assert.ok(draft.includes('16:9'))
    assert.ok(draft.includes('5 条独立创意变体'))
    assert.ok(draft.includes('cup-spec.png'))
    assert.equal(bulkAttachments.length, 1)
    assert.equal(writes, 1)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

// ─────────────────────────────────────────────────────────────
// 复刻吸底：回执交给界面本体（附件缩略图 + 技能药丸），不再叠弹窗
// ─────────────────────────────────────────────────────────────

/** 灵感库真实行：复刻对象要能从真源映射出封面、标题与时长。 */
const REPLICATE_TRENDING_ROWS = [
  {
    id: 'insp_us_beauty',
    title: 'US beauty hook',
    country_code: 'US',
    category: 'beauty',
    cover_url: '/omnimux/inspiration/local/media/covers/us-beauty.jpg',
    source_url: '/omnimux/inspiration/local/media/videos/us-beauty.mp4',
    stats: { likes: 300000, comments: 20000, shares: 5000, views: 12000000 },
    deconstruction: { hook_highlight: '开场 3 秒反差' },
  },
]

const TRENDING_PATH = '/omnimux/inspiration?sort=views&page=1&page_size=48&projection=lean'

test('首页爆款趋势按需加载，仅从可见卡片预填并撤回复刻', async () => {
  const dom = new JSDOM(
    '<div data-phase="hero"><div id="guide"></div><div data-composer-card><div data-composer-input="true" contenteditable="true"></div><button data-send-button>Send</button></div></div>',
    { url: 'http://localhost/' },
  )
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
    fetch: globalThis.fetch,
    CustomEvent: globalThis.CustomEvent,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const trendRequests = []
  globalThis.fetch = async (url) => {
    if (url.startsWith('/omnimux/inspiration?')) trendRequests.push(url)
    if (url !== TRENDING_PATH) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ data: { items: REPLICATE_TRENDING_ROWS, total: REPLICATE_TRENDING_ROWS.length } }) }
  }

  const attachmentStore = (await loadAttachmentStore()).getGlobalAttachmentStore()
  const store = createGuideStore()
  const root = createRoot(document.querySelector('#guide'))
  const drafts = new Map()
  const writes = []
  const listeners = new Set()
  let sessionId = 'sess-trend-a'
  let sends = 0
  let panelOpen = false
  const workbench = {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => ({ sessionId, state: { panelOpen } }),
  }
  const props = () => ({
    sessionId,
    useSession: (selector) => selector({ blank: true }),
    useConversation: (selector) => selector({ activeTargets: new Set() }),
    useInput: (selector) => selector({ draft: drafts.get(sessionId) || '', phase: 'plain' }),
    inputActions: { setDraft(value) { drafts.set(sessionId, value); writes.push(value) } },
    getCurrentSessionId: () => sessionId,
    store,
    workbench,
    t: (key, fallback) => guideZhMap.get(key) || fallback || key,
  })
  const render = () => act(async () => root.render(React.createElement(SessionGuide, props())))
  const setPanelOpen = (value) => act(async () => {
    panelOpen = value
    for (const listener of listeners) listener()
  })
  const click = async (selector) => {
    const button = document.querySelector(selector)
    assert.ok(button, selector)
    await act(async () => button.click())
    await flushMicrotasks()
  }
  const tab = '[data-omnimux-explore-section] [data-primary-tab="trending"]'
  const selector = '[data-omnimux-explore-section] [data-trending-id="insp_us_beauty"] .omnimux-trending-recreate-btn'
  const entities = (owner) => attachmentStore.getSnapshot(owner).map((item) => item.entityId)
  document.querySelector('[data-send-button]').addEventListener('click', () => sends++)
  attachmentStore.setActiveSessionId(sessionId)
  try {
    attachmentStore.addAttachment(sessionId, { sourcePlugin: 'omnimux-assets', kind: 'asset', entityId: 'other-reference', title: 'Other reference' })
    await render()
    await flushMicrotasks()
    assert.deepEqual(trendRequests, [], '精选页不请求隐藏趋势列表')
    assert.equal(document.querySelectorAll('[data-trending-id]').length, 0)

    await click(tab)
    assert.deepEqual(trendRequests, [TRENDING_PATH])
    assert.equal(document.querySelectorAll('[data-trending-id]').length, 1)
    assert.equal(document.querySelector(tab).getAttribute('aria-selected'), 'true')
    await click(selector)
    assert.match(drafts.get(sessionId), /灵感文件 #insp_us_beauty（US beauty hook/)
    assert.equal(writes.length, 1)
    assert.equal(sends, 0)
    assert.deepEqual(entities(sessionId), ['other-reference', 'insp_us_beauty'])
    const reference = attachmentStore.getSnapshot(sessionId).at(-1)
    assert.equal(reference.kind, 'inspiration')
    assert.equal(reference.previewUrl, '/omnimux/inspiration/local/media/covers/us-beauty.jpg')
    assert.equal(document.querySelector('[data-omnimux-dock-open]') !== null, true)
    assert.equal(document.querySelector('.omnimux-toast-pill') !== null, false)

    await click(selector)
    assert.equal(drafts.get(sessionId), '')
    assert.deepEqual(entities(sessionId), ['other-reference'])
    assert.equal(document.querySelector('[data-omnimux-dock-open]') !== null, false)
    assert.equal(sends, 0)

    await click(selector)
    await setPanelOpen(true)
    assert.equal(document.querySelector('[data-omnimux-explore-section]') !== null, false)
    assert.equal(document.querySelector('[data-omnimux-starter-guide].is-compact') !== null, true)
    assert.match(drafts.get(sessionId), /insp_us_beauty/)
    assert.deepEqual(entities(sessionId), ['other-reference', 'insp_us_beauty'])
    await setPanelOpen(false)
    assert.equal(document.querySelector(tab) !== null, true)
    await click('[data-send-button]')
    assert.equal(sends, 1)

    sessionId = 'sess-trend-b'
    attachmentStore.setActiveSessionId(sessionId)
    await render()
    assert.deepEqual(entities(sessionId), [])
    assert.equal(drafts.has(sessionId), false)
    assert.deepEqual(entities('sess-trend-a'), ['other-reference', 'insp_us_beauty'])
  } finally {
    await act(async () => root.unmount())
    attachmentStore.clear('sess-trend-a')
    attachmentStore.clear('sess-trend-b')
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
    globalThis.fetch = previous.fetch
    globalThis.CustomEvent = previous.CustomEvent
  }
})
// ─────────────────────────────────────────────────────────────
// 分栏（中间栏）：只保留简洁对话模式，不渲染完整引导卡片
// ─────────────────────────────────────────────────────────────

/** jsdom 没有布局，宽度只能按元素打桩。 */
function stubWidth(node, read) {
  Object.defineProperty(node, 'getBoundingClientRect', {
    configurable: true,
    value: () => {
      const width = read()
      return { width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0 }
    },
  })
}

test('分栏中间栏收回完整卡片：右栏展开 / 会话列挤窄 / 输入框紧凑档任一命中', async () => {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div class="dshDesktopFrame" data-rightbar-collapsed="true">
      <div class="frame_centerCol">
        <div id="root" data-phase="hero"><div id="guide"></div><div data-composer-input="true" contenteditable="true"></div></div>
      </div>
      <div class="frame_rightbarCol" data-rightbar-col></div>
    </div>
  </body></html>`, { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const frame = document.querySelector('.dshDesktopFrame')
  const widths = { rightbar: 1028, column: 1200 }
  stubWidth(document.querySelector('[data-rightbar-col]'), () => widths.rightbar)
  stubWidth(document.querySelector('.frame_centerCol'), () => widths.column)
  const store = createGuideStore()
  const root = createRoot(document.querySelector('#guide'))
  const workbench = { subscribe: () => () => {}, getSnapshot: () => ({ sessionId: 'A', state: { panelOpen: false } }) }
  const props = {
    sessionId: 'A', useSession: (selector) => selector({ blank: true }), useConversation: (selector) => selector({ activeTargets: new Set() }),
    useInput: (selector) => selector({ draft: '', phase: 'plain' }), inputActions: { setDraft() {} },
    getCurrentSessionId: () => 'A', store, workbench, t: (key) => key,
  }
  const render = () => act(async () => root.render(React.createElement(SessionGuide, props)))
  /** 让 MutationObserver 的微任务与 React 提交都落地。 */
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const guideMounted = () => document.querySelectorAll('.omnimux-pill-btn').length === 0
    && Boolean(document.querySelector('[data-omnimux-explore-section]'))
    && Boolean(document.querySelector('[data-omnimux-starter-host]'))
  const guideCompact = () => document.querySelector('[data-omnimux-explore-section]') === null
    && Boolean(document.querySelector('[data-omnimux-starter-guide].is-compact'))
    && Boolean(document.querySelector('[data-omnimux-starter-host]'))

  try {
    await render()
    assert.ok(guideMounted(), '全宽空白会话仍要渲染完整引导卡片（零回退基线）')
    assert.equal(document.documentElement.hasAttribute('data-omnimux-split-compact'), false)

    // 1) 右侧侧栏真实展开（内存 panelOpen 仍是 false）
    await act(async () => { frame.removeAttribute('data-rightbar-collapsed') })
    await settle()
    assert.ok(guideCompact(), '右侧侧栏展开时必须正常展示会话栏简洁模式')
    assert.equal(
      document.documentElement.getAttribute('data-omnimux-split-compact'),
      'true',
      '分栏判定必须镜像到 html，供 CSS 兜底',
    )

    // 2) 收起右侧侧栏：完整卡片平滑回归
    await act(async () => { frame.setAttribute('data-rightbar-collapsed', 'true') })
    await settle()
    assert.ok(guideMounted(), '侧栏收起后必须恢复完整引导卡片')
    assert.equal(document.documentElement.hasAttribute('data-omnimux-split-compact'), false)

    // 3) 侧栏收起但会话被挤成中间栏窄列
    await act(async () => {
      widths.column = 680
      dom.window.dispatchEvent(new dom.window.Event('resize'))
    })
    await settle()
    assert.ok(guideCompact(), '中间栏窄列同样正常展示会话栏简洁模式')

    // 4) 会话列回到全宽
    await act(async () => {
      widths.column = 1200
      dom.window.dispatchEvent(new dom.window.Event('resize'))
    })
    await settle()
    assert.ok(guideMounted(), '会话列回到全宽后必须恢复完整引导卡片')

    // 5) 输入框降到紧凑档：分栏紧凑态同样收回卡片保留简洁模式
    await act(async () => { document.documentElement.setAttribute('data-omnimux-composer-density', 'icon') })
    await settle()
    assert.ok(guideCompact(), '输入框紧凑档下正常展示会话栏简洁模式')
    await act(async () => { document.documentElement.setAttribute('data-omnimux-composer-density', 'full') })
    await settle()
    assert.ok(guideMounted(), '输入框回到全档后必须恢复完整引导卡片')
  } finally {
    await act(async () => root.unmount())
    document.documentElement.removeAttribute('data-omnimux-composer-density')
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('陈旧的 panelOpen 拦不住引导：官方右栏收起后必须按 DOM 实测放行', async () => {
  // 复刻 #1588 的卡死路径：右栏打开过「技能/专家」→ 工作台把 panelOpen 写成 true；
  // 官方右栏随后被原生折叠，没有任何观察者把这次折叠写回 store —— panelOpen 仍是 true。
  // 门控必须以 DOM 实测为准，否则引导与卡片会被永久挡在门外。
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div class="dshDesktopFrame">
      <div class="frame_centerCol">
        <div id="root" data-phase="hero"><div id="guide"></div><div data-composer-input="true" contenteditable="true"></div></div>
      </div>
      <div class="frame_rightbarCol" data-rightbar-col></div>
    </div>
  </body></html>`, { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const frame = document.querySelector('.dshDesktopFrame')
  const widths = { rightbar: 778, column: 1448 }
  stubWidth(document.querySelector('[data-rightbar-col]'), () => widths.rightbar)
  stubWidth(document.querySelector('.frame_centerCol'), () => widths.column)
  const store = createGuideStore()
  const root = createRoot(document.querySelector('#guide'))
  let panelOpen = true
  const listeners = new Set()
  const workbench = {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => ({ sessionId: 'A', state: { panelOpen } }),
  }
  const props = {
    sessionId: 'A', useSession: (selector) => selector({ blank: true }), useConversation: (selector) => selector({ activeTargets: new Set() }),
    useInput: (selector) => selector({ draft: '', phase: 'plain' }), inputActions: { setDraft() {} },
    getCurrentSessionId: () => 'A', store, workbench, t: (key) => key,
  }
  const render = () => act(async () => root.render(React.createElement(SessionGuide, props)))
  /** 让 MutationObserver 的微任务与 React 提交都落地。 */
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const guideMounted = () => document.querySelectorAll('.omnimux-pill-btn').length === 0
    && Boolean(document.querySelector('[data-omnimux-explore-section]'))
    && Boolean(document.querySelector('[data-omnimux-starter-host]'))
  const guideCompact = () => document.querySelector('[data-omnimux-explore-section]') === null
    && Boolean(document.querySelector('[data-omnimux-starter-guide].is-compact'))

  try {
    // 1) 右栏真展开 + panelOpen=true（技能/专家已打开）：完整卡片必须让位
    await render()
    await settle()
    assert.ok(guideCompact(), '右栏展开且工作台面板打开时只保留会话栏简洁模式')
    assert.equal(document.documentElement.getAttribute('data-omnimux-split-compact'), 'true')

    // 2) 官方右栏收起，panelOpen 保持陈旧的 true：实测已折叠 → 完整卡片必须回归
    await act(async () => { frame.setAttribute('data-rightbar-collapsed', 'true') })
    await settle()
    assert.equal(panelOpen, true, '本用例固定走陈旧内存态路径：panelOpen 全程不被写回')
    assert.ok(guideMounted(), '内存残留的 panelOpen 不得覆盖 DOM 实测，引导与卡片必须回归')
    assert.equal(document.documentElement.hasAttribute('data-omnimux-split-compact'), false)

    // 3) 右栏再次展开：panelOpen 依旧 true，完整卡片必须重新让位（不许过度放行）
    await act(async () => { frame.removeAttribute('data-rightbar-collapsed') })
    await settle()
    assert.ok(guideCompact(), '右栏重新展开后必须再次收回完整卡片')

    // 4) 内存把面板关掉（新会话走 reconcile/closePanel）：收起态完整卡片回归
    await act(async () => {
      panelOpen = false
      for (const listener of listeners) listener()
      frame.setAttribute('data-rightbar-collapsed', 'true')
    })
    await settle()
    assert.ok(guideMounted(), 'panelOpen 与实测都不再打开时完整卡片必须回归')
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})

test('SessionGuide hides all blank starters and explore templates in bot-room-relay-* group rooms', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const store = createGuideStore()

  try {
    await act(async () => root.render(React.createElement(SessionGuide, {
      sessionId: 'bot-room-relay-room-9',
      useSession: (selector) => selector({ id: 'bot-room-relay-room-9', blank: true, running: false }),
      useConversation: (selector) => selector({ activeTargets: new Set() }),
      useInput: (selector) => selector({ draft: '', phase: 'plain' }),
      inputActions: { setDraft() {} },
      getCurrentSessionId: () => 'bot-room-relay-room-9',
      store,
      t: (key) => key,
    })))
    assert.equal(document.getElementById('root').innerHTML, '')
    assert.equal(document.querySelector('[data-omnimux-starter-guide]'), null)
    assert.equal(document.querySelector('[data-omnimux-explore-section]'), null)
  } finally {
    await act(async () => root.unmount())
    store.dispose()
    dom.window.close()
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
  }
})
