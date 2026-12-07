import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { FEATURED_APPS_LIST } from '../../../omnimux/src/templates/featured-apps-data.js'

const CREATIVE_TEMPLATES = JSON.parse(
  readFileSync(new URL('../../../omnimux/src/templates/creative-templates.json', import.meta.url), 'utf8'),
)
const FEATURED_SKILLS = JSON.parse(
  readFileSync(new URL('../../../omnimux/src/client/session-guide/skills/featured-skills.json', import.meta.url), 'utf8'),
)

const require = createRequire(import.meta.url)

async function bundleEntry(contents, resolveDir) {
  const out = await build({
    stdin: { contents, resolveDir, loader: 'jsx' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react', 'react-dom', 'react-dom/client'],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', out.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const assetHubDir = new URL('.', import.meta.url).pathname
const bridgeDir = new URL('../../../omnimux/src/client/composer-add/', import.meta.url).pathname
const guideDir = new URL('../../../omnimux-inspiration/src/explore/', import.meta.url).pathname

// 模拟真实运行时的三份独立插件 bundle（omnimux-assets / omnimux / omnimux-inspiration）
const assetHubBundle = await bundleEntry(
  `export { AssetHubPanel } from './AssetHubPanel.jsx'
   export { resetCreativeTemplates } from '../../../omnimux/src/client/session-guide/templates/creative-templates-client.js'
   export { getGlobalAssetHubNavStore } from '../../../omnimux/src/client/workbench/asset-hub-store.js'
   export { getGlobalAttachmentStore } from '../../../omnimux/src/client/attachments/store.ts'`,
  assetHubDir,
)
const bridgeBundle = await bundleEntry(
  `export { AttachmentSubmitBridge } from './AttachmentSubmitBridge.jsx'`,
  bridgeDir,
)
const guideBundle = await bundleEntry(
  `export { SessionGuide } from './SessionGuide.jsx'
   export { createGuideStore } from '../../../omnimux/src/client/session-guide/state.js'`,
  guideDir,
)

const TEMPLATE_SAMPLES = CREATIVE_TEMPLATES.slice(0, 4)
const DATA_VERSION_HASH = 'a'.repeat(64)

async function waitForSelector(root, selector, timeoutMs = 1500) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const nodes = root.querySelectorAll(selector)
    if (nodes.length > 0) return nodes
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
  throw new Error(`Timed out waiting for selector: ${selector}`)
}

async function mountWorkspace({
  sessionId = 'session-active-1',
  blankSession = false,
  sessionsCurrent = undefined,
  activeStoreSession = 'default',
  mountBridge = true,
  mountGuide = true,
  composerPhase = 'plain',
  fullscreen = false,
  initialDraft = '',
  initialOccurrences = [],
  prependHiddenComposer = false,
} = {}) {
  const hiddenComposerHtml = prependHiddenComposer
    ? `<div data-composer-card hidden aria-hidden="true"><div data-stale-editor contenteditable="true" role="textbox" tabindex="0"></div></div>`
    : ''
  const dom = new JSDOM(
    `<!doctype html><html><body>
      ${hiddenComposerHtml}
      <div data-phase="${blankSession ? 'hero' : 'conversation'}">
        <div data-composer-seat>
          <div data-composer-card data-active-composer>
            <div id="bridge"></div>
            <div id="guide"></div>
            <div contenteditable="true" role="textbox" tabindex="0"></div>
            <button data-send-button type="button">Send</button>
          </div>
        </div>
      </div>
      <aside id="asset-hub"></aside>
    </body></html>`,
    { url: 'https://omnimux.test/' },
  )

  const win = dom.window
  const doc = win.document
  if (fullscreen) {
    const rightPanel = doc.querySelector('#asset-hub')
    rightPanel?.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel?.setAttribute('data-sidebar-right-open', 'true')
  }

  const savedGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    CustomEvent: globalThis.CustomEvent,
    fetch: globalThis.fetch,
    MutationObserver: globalThis.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  Object.assign(globalThis, {
    window: win,
    document: doc,
    CustomEvent: win.CustomEvent,
    MutationObserver: win.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  })

  // 伪造网络返回真实模板快照与资产列表
  const fetchMock = async (url) => {
    const href = String(url || '')
    if (href.includes('/omnimux/templates/creative')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            schemaVersion: 1,
            dataVersion: DATA_VERSION_HASH,
            items: TEMPLATE_SAMPLES,
          }
        },
      }
    }
    if (href.includes('/omnimux/assets/library')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            assets: [
              { id: 'ast_coffee_1', name: '手冲咖啡分镜.mp4', type: 'video', duration: 8 },
            ],
          }
        },
      }
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { items: [] }
      },
    }
  }
  win.fetch = fetchMock
  globalThis.fetch = fetchMock

  assetHubBundle.resetCreativeTemplates()
  delete win.__omnimuxAssetHubNavStore
  delete win.__omnimuxAttachments
  delete win.__omnimuxComposerActions
  delete win.__omnimuxWorkbench

  const attachmentStore = assetHubBundle.getGlobalAttachmentStore()
  if (activeStoreSession && activeStoreSession !== 'default') {
    attachmentStore.setActiveSessionId(activeStoreSession)
  }

  const navStore = assetHubBundle.getGlobalAssetHubNavStore()
  navStore.reset()

  const wbListeners = new Set()
  const ensureConversationCalls = []
  let currentWorkbenchSessionId = sessionId
  const workbench = {
    subscribe(fn) {
      wbListeners.add(fn)
      return () => wbListeners.delete(fn)
    },
    getCurrentSessionId: () => currentWorkbenchSessionId,
    getSnapshot: () => ({ state: { panelOpen: true, activeTab: 'omnimux-assets:asset-hub' } }),
    ensureConversationVisible() {
      ensureConversationCalls.push(Date.now())
      const rightPanel = doc.querySelector('#asset-hub')
      rightPanel?.setAttribute('data-sidebar-right-panel', 'push')
      doc.documentElement.removeAttribute('data-rightbar-fullscreen')
      doc.documentElement.removeAttribute('data-omnimux-conversation-collapsed')
    },
    closePanel() {},
  }
  win.__omnimuxWorkbench = workbench

  let draftState = {
    draft: initialDraft,
    phase: composerPhase,
    occurrences: initialOccurrences,
    draftRev: 1,
  }
  const draftListeners = new Set()
  const emitDraftChange = () => {
    for (const fn of draftListeners) fn()
  }
  const useInput = (selector) => React.useSyncExternalStore(
    (listener) => {
      draftListeners.add(listener)
      return () => draftListeners.delete(listener)
    },
    () => selector(draftState),
    () => selector(draftState),
  )
  const setDraftCalls = []

  const sessionsProp = {
    list: {
      subscribe: () => () => {},
      getSnapshot: () => ({ current: sessionsCurrent }),
    },
  }

  const bridgeRoot = mountBridge ? createRoot(doc.querySelector('#bridge')) : null
  const guideRoot = mountGuide ? createRoot(doc.querySelector('#guide')) : null
  const hubRoot = createRoot(doc.querySelector('#asset-hub'))
  const guideStore = guideBundle.createGuideStore()

  const inputActions = {
    setDraft: (value) => {
      setDraftCalls.push(value)
      draftState = { ...draftState, draft: value, draftRev: draftState.draftRev + 1 }
      emitDraftChange()
      return true
    },
  }

  async function renderAll() {
    await act(async () => {
      if (bridgeRoot) {
        bridgeRoot.render(
          React.createElement(bridgeBundle.AttachmentSubmitBridge, {
            sessionId: currentWorkbenchSessionId,
            useInput,
            inputActions,
            attachmentStore,
            attachmentAdmission: { arm() {} },
            getCurrentSessionId: () => currentWorkbenchSessionId,
            t: (k) => k,
          }),
        )
      }
      if (guideRoot) {
        guideRoot.render(
          React.createElement(guideBundle.SessionGuide, {
            sessionId: currentWorkbenchSessionId,
            useSession: (sel) => sel(blankSession ? { id: currentWorkbenchSessionId, blank: true } : { id: currentWorkbenchSessionId, blank: false, running: false }),
            useConversation: (sel) => sel({ activeTargets: new Set(blankSession ? [] : ['msg-1']) }),
            useInput,
            inputActions,
            store: guideStore,
            t: (k) => k,
            getCurrentSessionId: () => currentWorkbenchSessionId,
            workbench,
          }),
        )
      }
      hubRoot.render(
        React.createElement(assetHubBundle.AssetHubPanel, {
          sessions: sessionsProp,
          workbench,
          isEn: false,
        }),
      )
    })
  }

  await renderAll()

  return {
    dom,
    doc,
    win,
    navStore,
    attachmentStore,
    setDraftCalls,
    ensureConversationCalls,
    getDraft: () => draftState.draft,
    async updateDraft(nextDraft, nextPhase = draftState.phase, nextOccurrences = draftState.occurrences) {
      draftState = { ...draftState, draft: nextDraft, phase: nextPhase, occurrences: nextOccurrences }
      await renderAll()
    },
    async clickElement(el) {
      await act(async () => {
        el.click()
      })
    },
    async close() {
      await act(async () => {
        bridgeRoot?.unmount()
        guideRoot?.unmount()
        hubRoot.unmount()
      })
      guideStore.dispose()
      assetHubBundle.resetCreativeTemplates()
      delete win.__omnimuxAssetHubNavStore
      delete win.__omnimuxAttachments
      delete win.__omnimuxComposerActions
      delete win.__omnimuxWorkbench
      dom.window.close()
      Object.assign(globalThis, savedGlobals)
    },
  }
}

test('E2E: 非空白活跃对话中点击「精选」应用卡与模板卡写入提示词、同步勾选态、支持反选并聚焦真实编辑器', async () => {
  // 同时回归 Issue #3806：sessions.list.current === undefined 且 store.activeSessionId === 'default'
  const env = await mountWorkspace({
    sessionId: 'sess-real-history',
    blankSession: false,
    sessionsCurrent: undefined,
    activeStoreSession: 'default',
  })

  try {
    // 确认 SessionGuide 在非空白会话下已卸载（仅剩桥接负责接收事件）
    assert.equal(env.doc.querySelector('[data-omnimux-starter-guide]'), null)

    const cards = await waitForSelector(env.doc, '.omx-inspiration-pick-card')
    assert.ok(cards.length >= FEATURED_APPS_LIST.length + TEMPLATE_SAMPLES.length)

    // 第 1 张精选应用卡 + 第 1 张精选创意模板卡（按标题查找，避免瀑布流多列顺序影响索引）
    const cardList = [...cards]
    const appCard = cardList.find(
      (c) => c.querySelector('.omx-inspiration-pick-card__title')?.textContent === FEATURED_APPS_LIST[0].titleZh,
    )
    assert.ok(appCard, '应渲染第 1 张精选应用卡')
    const appTitle = appCard.querySelector('.omx-inspiration-pick-card__title')?.textContent

    const tplCard = cardList.find(
      (c) => c.querySelector('.omx-inspiration-pick-card__title')?.textContent === TEMPLATE_SAMPLES[0].title,
    )
    assert.ok(tplCard, '应渲染第 1 张精选创意模板卡')
    const tplTitle = tplCard.querySelector('.omx-inspiration-pick-card__title')?.textContent

    // 1. 点击精选应用卡
    await env.clickElement(appCard)
    const appPrompt = `请基于模板「${appTitle}」，结合我的产品卖点生成对应视频脚本。`
    assert.equal(env.getDraft(), appPrompt)
    assert.equal(appCard.getAttribute('aria-checked'), 'true')
    assert.equal(appCard.getAttribute('data-selected'), 'true')
    assert.equal(
      env.doc.activeElement,
      env.doc.querySelector('[data-composer-card] [contenteditable="true"]'),
      '点击后应把焦点交回真实 contenteditable 编辑器',
    )

    // 2. 点击精选创意模板卡 -> 追加提示词且双卡同时保持勾选态
    await env.clickElement(tplCard)
    const tplPrompt = `请基于模板「${tplTitle}」，结合我的产品卖点生成对应视频脚本。`
    assert.equal(env.getDraft(), `${appPrompt}\n${tplPrompt}`)
    assert.equal(appCard.getAttribute('aria-checked'), 'true')
    assert.equal(tplCard.getAttribute('aria-checked'), 'true')

    // 3. 再次点击第一张精选卡 -> 精准反选撤回，保留第二张模板提示词
    await env.clickElement(appCard)
    assert.equal(env.getDraft(), tplPrompt)
    assert.equal(appCard.getAttribute('aria-checked'), 'false')
    assert.equal(tplCard.getAttribute('aria-checked'), 'true')

    // 4. 输入框清空（模拟发送或用户清空草稿）-> 卡片勾选态自动清除
    await env.updateDraft('')
    assert.equal(tplCard.getAttribute('aria-checked'), 'false')
    assert.equal(tplCard.getAttribute('data-selected'), 'false')
  } finally {
    await env.close()
  }
})

test('E2E: 兄弟路径「Skills」与「资产库」在非空白会话中均可点击写入并同步激活/附件状态', async () => {
  const env = await mountWorkspace({
    sessionId: 'sess-sibling-tabs',
    blankSession: false,
    sessionsCurrent: undefined,
  })

  try {
    await waitForSelector(env.doc, '.omx-inspiration-pick-card')

    // 1. 切换到 Skills Tab
    const skillsTab = env.doc.querySelector('[data-tab-id="skills"], button[role="tab"][aria-controls*="skills"]')
      || [...env.doc.querySelectorAll('button')].find((b) => b.textContent?.includes('Skills'))
    assert.ok(skillsTab, '应找到 Skills Tab 按钮')
    await env.clickElement(skillsTab)

    const skillCards = await waitForSelector(env.doc, '.omnimux-skill-card')
    const firstSkill = [...skillCards].find((c) => c.textContent.includes(FEATURED_SKILLS.skills[0].titleZh))
    const expectedSkillTitle = FEATURED_SKILLS.skills[0].titleZh
    assert.ok(firstSkill, '应找到首张精选技能卡')

    await env.clickElement(firstSkill)
    const skillPrompt = `为我运行技能「${expectedSkillTitle}」，指导下一步创作流程。`
    assert.equal(env.getDraft(), skillPrompt)
    assert.equal(firstSkill.getAttribute('data-skill-active'), 'true')

    // 再次点击取消激活
    await env.clickElement(firstSkill)
    assert.equal(env.getDraft(), '')
    assert.equal(firstSkill.getAttribute('data-skill-active'), 'false')

    // 2. 切换到资产库 Tab -> 点击注入附件并写入伴随提示词
    const assetsTab = [...env.doc.querySelectorAll('button')].find((b) => b.textContent?.includes('资产库'))
    assert.ok(assetsTab, '应找到资产库 Tab 按钮')
    await env.clickElement(assetsTab)

    const assetCards = await waitForSelector(env.doc, '.omx-asset-pick-card')
    await env.clickElement(assetCards[0])

    assert.equal(env.attachmentStore.getSnapshot('sess-sibling-tabs').length, 1)
    assert.equal(
      env.getDraft(),
      '请参考附件素材「手冲咖啡分镜.mp4」，进行风格对标与内容生成。',
    )
  } finally {
    await env.close()
  }
})

test('E2E: 空白对话双挂载不重复写入、全屏态选卡自动露出对话、无桥接时 fail-loud 且不虚标选中', async () => {
  // 1. 空白对话双挂载 + 全屏态
  const blankEnv = await mountWorkspace({
    sessionId: 'sess-blank-fs',
    blankSession: true,
    fullscreen: true,
    sessionsCurrent: undefined,
  })
  try {
    assert.ok(blankEnv.doc.querySelector('[data-omnimux-starter-guide]'))
    const cards = await waitForSelector(blankEnv.doc, '.omx-inspiration-pick-card')
    await blankEnv.clickElement(cards[0])

    assert.equal(blankEnv.setDraftCalls.length, 1, '空白会话下只允许写入一次，不得重复触发')
    assert.equal(blankEnv.ensureConversationCalls.length, 1, '全屏态选卡必须调用 ensureConversationVisible 露出对话栏')
    assert.equal(blankEnv.doc.querySelector('#asset-hub')?.getAttribute('data-sidebar-right-panel'), 'push')
    assert.equal(cards[0].getAttribute('aria-checked'), 'true')
  } finally {
    await blankEnv.close()
  }

  // 2. 无挂载输入框桥接时 fail-loud：不得虚标选中，并展示提示
  const orphanEnv = await mountWorkspace({
    sessionId: 'sess-no-bridge',
    blankSession: false,
    mountBridge: false,
    mountGuide: false,
  })
  try {
    const cards = await waitForSelector(orphanEnv.doc, '.omx-inspiration-pick-card')
    await orphanEnv.clickElement(cards[0])

    assert.equal(cards[0].getAttribute('aria-checked'), 'false')
    assert.equal(cards[0].getAttribute('data-selected'), 'false')
    assert.equal(
      orphanEnv.doc.querySelector('.omx-hub-notice-toast')?.textContent,
      '当前会话输入框未就绪',
    )
  } finally {
    await orphanEnv.close()
  }

  // 3. 空白对话带原生 occurrences 或 claimed 相位时，SessionGuide 兜底也不得调用 setDraft 覆写引用；
  //    同时存在隐藏 composer 容器时，聚焦不得被隐藏实例劫持，remove 失败给显式提示
  const featuredPrompt = `请基于模板「${FEATURED_APPS_LIST[0].title}」，结合我的产品卖点生成对应视频脚本。`
  const refText = '参考链接：https://example.com/a'
  const guardedEnv = await mountWorkspace({
    sessionId: 'sess-blank-guarded',
    blankSession: true,
    prependHiddenComposer: true,
    initialDraft: `需求 ${refText}\n${featuredPrompt}`,
    initialOccurrences: [
      { source: 'omnimux-video-link', ref: 'https://example.com/a', offset: 3, length: refText.length },
    ],
  })
  try {
    const cards = await waitForSelector(guardedEnv.doc, '.omx-inspiration-pick-card')
    assert.equal(cards[0].getAttribute('aria-checked'), 'true')
    await guardedEnv.clickElement(cards[0])

    assert.equal(guardedEnv.setDraftCalls.length, 0, '存在原生 occurrences 时 SessionGuide 不得调用 setDraft 扁平化引用')
    assert.equal(
      guardedEnv.doc.activeElement,
      guardedEnv.doc.querySelector('[data-active-composer] [contenteditable="true"]'),
      '聚焦应落在可见会话编辑器，而非前置 hidden 容器',
    )
    assert.equal(
      guardedEnv.doc.querySelector('.omx-hub-notice-toast')?.textContent,
      '当前输入框暂无法自动撤回，请手动编辑',
    )

    // claimed 相位（无 occurrences）同样不得由 SessionGuide 写入 setDraft
    await guardedEnv.updateDraft('已有文字', 'claimed', [])
    await guardedEnv.clickElement(cards[1])
    assert.equal(guardedEnv.setDraftCalls.length, 0, 'claimed 相位不得旁路调用 setDraft')
    assert.equal(
      guardedEnv.doc.querySelector('.omx-hub-notice-toast')?.textContent,
      '当前会话输入框未就绪',
    )
  } finally {
    await guardedEnv.close()
  }
})
