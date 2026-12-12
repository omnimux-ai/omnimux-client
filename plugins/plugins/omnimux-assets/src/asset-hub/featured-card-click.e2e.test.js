import assert from 'node:assert/strict'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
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
    plugins: [dshPrimitivesForTest()],
    stdin: { contents, resolveDir, loader: 'jsx' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', out.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const assetHubDir = new URL('.', import.meta.url).pathname
const bridgeDir = new URL('../../../omnimux/src/client/composer-add/', import.meta.url).pathname
const trayDir = new URL('../../../omnimux/src/client/attachments/', import.meta.url).pathname
const guideDir = new URL('../../../omnimux-inspiration/src/explore/', import.meta.url).pathname

let assetHubBundle
let bridgeBundle
let trayBundle
let guideBundle

async function loadClientBundles() {
  if (guideBundle) return
  // 模拟真实运行时的独立插件 bundle（omnimux-assets / omnimux / omnimux-inspiration）
  assetHubBundle = await bundleEntry(
    `export { AssetHubPanel } from './AssetHubPanel.jsx'
     export { resetCreativeTemplates } from '../../../omnimux/src/client/session-guide/templates/creative-templates-client.js'
     export { getGlobalAssetHubNavStore } from '../../../omnimux/src/client/workbench/asset-hub-store.js'
     export { getGlobalAttachmentStore, MAX_ATTACHMENTS_PER_SESSION } from '../../../omnimux/src/client/attachments/store.ts'
     export { buildAttachedContextBlock } from '../../../omnimux/src/client/attachments/prompt-assembly.ts'`,
    assetHubDir,
  )
  bridgeBundle = await bundleEntry(
    `export { AttachmentSubmitBridge } from './AttachmentSubmitBridge.jsx'`,
    bridgeDir,
  )
  trayBundle = await bundleEntry(
    `export { AttachmentTray } from './AttachmentTray.tsx'`,
    trayDir,
  )
  guideBundle = await bundleEntry(
    `export { SessionGuide } from './SessionGuide.jsx'
     export { createGuideStore } from '../../../omnimux/src/client/session-guide/state.js'`,
    guideDir,
  )
}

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
            <div id="tray"></div>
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
  win.IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(globalThis, {
    window: win,
    document: doc,
    CustomEvent: win.CustomEvent,
    MutationObserver: win.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  })

  await loadClientBundles()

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
  const trayRoot = mountBridge ? createRoot(doc.querySelector('#tray')) : null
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
      if (trayRoot) {
        trayRoot.render(
          React.createElement(trayBundle.AttachmentTray, {
            sessionId: currentWorkbenchSessionId,
            session: { sessionId: currentWorkbenchSessionId, id: currentWorkbenchSessionId },
            useInput,
            t: (k) => k,
          }),
        )
      }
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
        trayRoot?.unmount()
        bridgeRoot?.unmount()
        guideRoot?.unmount()
        hubRoot.unmount()
      })
      guideStore.dispose()
      assetHubBundle.resetCreativeTemplates()
      delete win.__omnimuxAssetHubNavStore
      delete win.__omnimuxAttachments
      delete win.__omnimuxActiveSkill
      delete win.__omnimuxComposerActions
      delete win.__omnimuxWorkbench
      dom.window.close()
      Object.assign(globalThis, savedGlobals)
    },
  }
}

test('E2E: 非空白活跃对话中点击「精选」应用卡与模板卡挂入输入框附件托盘、写入提示词并支持双向取消同步', async () => {
  // 同时回归 Issue #3806：sessions.list.current === undefined 且 store.activeSessionId === 'default'
  const env = await mountWorkspace({
    sessionId: 'sess-real-history',
    blankSession: false,
    sessionsCurrent: undefined,
    activeStoreSession: 'default',
  })

  try {
    // 确认 SessionGuide 在非空白会话下已卸载（仅剩桥接与托盘负责接收）
    assert.equal(env.doc.querySelector('[data-omnimux-starter-guide]'), null)

    const revealEvents = []
    env.win.addEventListener('omnimux:attachments:reveal', (ev) => {
      revealEvents.push(ev.detail)
    })

    const cards = await waitForSelector(env.doc, '.omx-inspiration-pick-card')
    assert.ok(cards.length >= FEATURED_APPS_LIST.length + TEMPLATE_SAMPLES.length)

    // 第 1 张、第 2 张精选应用卡 + 第 1 张精选创意模板卡
    const cardList = [...cards]
    const appCard1 = cardList.find(
      (c) => c.querySelector('.omx-inspiration-pick-card__title')?.textContent === FEATURED_APPS_LIST[0].titleZh,
    )
    const appCard2 = cardList.find(
      (c) => c.querySelector('.omx-inspiration-pick-card__title')?.textContent === FEATURED_APPS_LIST[1].titleZh,
    )
    const tplCard = cardList.find(
      (c) => c.querySelector('.omx-inspiration-pick-card__title')?.textContent === TEMPLATE_SAMPLES[0].title,
    )
    assert.ok(appCard1, '应渲染第 1 张精选应用卡')
    assert.ok(appCard2, '应渲染第 2 张精选应用卡')
    assert.ok(tplCard, '应渲染第 1 张精选创意模板卡')

    const appTitle1 = appCard1.querySelector('.omx-inspiration-pick-card__title')?.textContent
    const appTitle2 = appCard2.querySelector('.omx-inspiration-pick-card__title')?.textContent
    const tplTitle = tplCard.querySelector('.omx-inspiration-pick-card__title')?.textContent

    // 1. 点击第 1 张精选应用卡 -> 挂入输入框 AttachmentTray 封面缩略图卡片 + 写入提示词 + 勾选 + 聚焦编辑器
    await env.clickElement(appCard1)
    const appPrompt1 = `请基于模板「${appTitle1}」，结合我的产品卖点生成对应视频脚本。`
    assert.equal(env.getDraft(), appPrompt1)
    assert.equal(appCard1.getAttribute('aria-checked'), 'true')
    assert.equal(appCard1.getAttribute('data-selected'), 'true')
    assert.equal(revealEvents.length, 1)
    assert.equal(revealEvents[0]?.sessionId, 'sess-real-history')

    let trayCards = env.doc.querySelectorAll('[data-omnimux-attachments-dock="true"] .omx-att-card--media')
    assert.equal(trayCards.length, 1, '第 1 张精选卡片点击后应在输入框附件托盘渲染媒体封面卡')
    assert.equal(trayCards[0].querySelector('img')?.getAttribute('alt'), FEATURED_APPS_LIST[0].titleZh)
    assert.equal(trayCards[0].querySelector('img')?.getAttribute('src'), FEATURED_APPS_LIST[0].coverUrl)
    assert.ok(trayCards[0].querySelector('.omx-att-card__play-icon'), '视频预览类模板卡应带播放角标')
    assert.equal(
      env.doc.activeElement,
      env.doc.querySelector('[data-composer-card] [contenteditable="true"]'),
      '点击后应把焦点交回真实 contenteditable 编辑器',
    )

    // 2. 再选第 2 张精选应用卡与第 1 张创意模板卡 -> 托盘累计 3 项且保留完整模板上下文
    await env.clickElement(appCard2)
    await env.clickElement(tplCard)
    const appPrompt2 = `请基于模板「${appTitle2}」，结合我的产品卖点生成对应视频脚本。`
    const tplPrompt = `请基于模板「${tplTitle}」，结合我的产品卖点生成对应视频脚本。`
    assert.equal(env.getDraft(), `${appPrompt1}\n${appPrompt2}\n${tplPrompt}`)
    trayCards = env.doc.querySelectorAll('[data-omnimux-attachments-dock="true"] .omx-att-card--media')
    assert.equal(trayCards.length, 3, '连续点击 3 张精选卡应在附件托盘按顺序保留全部 3 项')
    assert.equal(appCard2.getAttribute('aria-checked'), 'true')
    assert.equal(tplCard.getAttribute('aria-checked'), 'true')

    const snapshot = env.attachmentStore.getSnapshot('sess-real-history')
    assert.deepEqual(
      snapshot.map((row) => row.entityId),
      [FEATURED_APPS_LIST[0].appId, FEATURED_APPS_LIST[1].appId, TEMPLATE_SAMPLES[0].id],
    )
    assert.equal(snapshot[0].extension, 'TPL')
    const attachedBlock = assetHubBundle.buildAttachedContextBlock(snapshot, 'sess-real-history')
    assert.match(attachedBlock, /手机与网页交互实机演示/)
    assert.match(attachedBlock, /巨型商品撞屏与荒诞追逐/)

    // 3. 在输入框托盘直接点第 2 张卡片的「×」移除 -> 托盘少 1 项且右侧对应卡片实时取消勾选
    const removeBtn2 = trayCards[1].querySelector('.omx-att-card__remove-btn')
    assert.ok(removeBtn2, '托盘缩略图卡片应提供移除按钮')
    await env.clickElement(removeBtn2)
    assert.equal(env.doc.querySelectorAll('[data-omnimux-attachments-dock="true"] .omx-att-card').length, 2)
    assert.equal(appCard2.getAttribute('aria-checked'), 'false')
    assert.equal(appCard1.getAttribute('aria-checked'), 'true')
    assert.equal(tplCard.getAttribute('aria-checked'), 'true')

    // 4. 在右侧工作台再次点击已选中的第 1 张卡片 -> 同时撤下托盘附件并移除对应提示词行
    await env.clickElement(appCard1)
    assert.equal(env.doc.querySelectorAll('[data-omnimux-attachments-dock="true"] .omx-att-card').length, 1)
    assert.equal(appCard1.getAttribute('aria-checked'), 'false')
    assert.equal(env.getDraft(), `${appPrompt2}\n${tplPrompt}`)

    // 5. 清空草稿但未移除托盘附件 -> 已选模板卡仍保留在托盘并维持勾选态
    await env.updateDraft('')
    assert.equal(tplCard.getAttribute('aria-checked'), 'true')
    assert.equal(env.doc.querySelectorAll('[data-omnimux-attachments-dock="true"] .omx-att-card').length, 1)

    // 6. 移除最后一项附件 -> 附件托盘收起，卡片失活
    await env.clickElement(tplCard)
    assert.equal(tplCard.getAttribute('aria-checked'), 'false')
    assert.equal(tplCard.getAttribute('data-selected'), 'false')
    assert.equal(env.doc.querySelector('[data-omnimux-attachments-dock="true"]'), null)
  } finally {
    await env.close()
  }
})

test('E2E: 兄弟路径「Skills」同步底部技能胶囊、「资产库」双向撤回及精选 20 项上限拦截', async () => {
  const env = await mountWorkspace({
    sessionId: 'sess-sibling-tabs',
    blankSession: false,
    sessionsCurrent: undefined,
  })

  try {
    const skillAttachRequests = []
    env.win.addEventListener('omnimux:skill:attach-request', (ev) => {
      skillAttachRequests.push(ev.detail?.skill)
    })

    await waitForSelector(env.doc, '.omx-inspiration-pick-card')

    // 1. 切换到 Skills Tab -> 仅写提示词并激活底部技能胶囊，不生成附件卡片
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
    assert.equal(env.attachmentStore.getSnapshot('sess-sibling-tabs').length, 0, 'Skills 不得写入物理附件托盘')
    assert.equal(env.win.__omnimuxActiveSkill?.title, expectedSkillTitle)
    assert.equal(skillAttachRequests.length, 1)

    // 再次点击取消激活并清空底部技能胶囊
    await env.clickElement(firstSkill)
    assert.equal(env.getDraft(), '')
    assert.equal(firstSkill.getAttribute('data-skill-active'), 'false')
    assert.equal(env.win.__omnimuxActiveSkill, null)

    // 2. 切换到资产库 Tab -> 注入附件并写入伴随提示词，再次点击撤回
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
    await env.clickElement(assetCards[0])
    assert.equal(env.attachmentStore.getSnapshot('sess-sibling-tabs').length, 0)
    assert.equal(env.getDraft(), '')

    // 3. 切回精选页签并填满 MAX_ATTACHMENTS_PER_SESSION (20 项) 上限 -> 第 21 项失败显式提示且不写入草稿或虚标选中
    const maxAttachments = assetHubBundle.MAX_ATTACHMENTS_PER_SESSION
    assert.equal(maxAttachments, 20)
    const featuredTab = [...env.doc.querySelectorAll('button')].find((b) => b.textContent?.includes('精选'))
    await env.clickElement(featuredTab)
    const featuredCards = await waitForSelector(env.doc, '.omx-inspiration-pick-card')
    await act(async () => {
      for (let i = 0; i < maxAttachments; i++) {
        env.attachmentStore.addAttachment('sess-sibling-tabs', {
          sourcePlugin: 'omnimux',
          kind: 'image',
          entityId: `prefill-${i}`,
          title: `占位-${i}.png`,
          relativePath: `materials/prefill-${i}.png`,
        })
      }
    })
    await env.clickElement(featuredCards[0])
    assert.equal(env.attachmentStore.getSnapshot('sess-sibling-tabs').length, maxAttachments)
    assert.equal(featuredCards[0].getAttribute('aria-checked'), 'false')
    assert.equal(env.getDraft(), '')
    assert.equal(env.doc.querySelector('.omx-hub-notice-toast')?.textContent, '附件数量已达上限')
  } finally {
    await env.close()
  }
})

test('E2E: 空白对话双挂载不重复写入、全屏态选卡自动露出对话、无桥接与写保护场景', async () => {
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
    assert.equal(blankEnv.attachmentStore.getSnapshot('sess-blank-fs').length, 1, '空白会话选卡也应挂入附件托盘')
    assert.equal(blankEnv.ensureConversationCalls.length, 1, '全屏态选卡必须调用 ensureConversationVisible 露出对话栏')
    assert.equal(blankEnv.doc.querySelector('#asset-hub')?.getAttribute('data-sidebar-right-panel'), 'push')
    assert.equal(cards[0].getAttribute('aria-checked'), 'true')
  } finally {
    await blankEnv.close()
  }

  // 2. 无挂载输入框桥接时点击 Skills（纯 Prompt）fail-loud：不得虚标选中，并展示提示
  const orphanEnv = await mountWorkspace({
    sessionId: 'sess-no-bridge',
    blankSession: false,
    mountBridge: false,
    mountGuide: false,
  })
  try {
    await waitForSelector(orphanEnv.doc, '.omx-inspiration-pick-card')
    const skillsTab = [...orphanEnv.doc.querySelectorAll('button')].find((b) => b.textContent?.includes('Skills'))
    await orphanEnv.clickElement(skillsTab)
    const skillCards = await waitForSelector(orphanEnv.doc, '.omnimux-skill-card')
    await orphanEnv.clickElement(skillCards[0])

    assert.equal(skillCards[0].getAttribute('data-skill-active'), 'false')
    assert.equal(
      orphanEnv.doc.querySelector('.omx-hub-notice-toast')?.textContent,
      '当前会话输入框未就绪',
    )
  } finally {
    await orphanEnv.close()
  }

  // 3. 空白对话带原生 occurrences 或 claimed 相位时，SessionGuide 兜底也不得调用 setDraft 覆写引用；
  //    同时存在隐藏 composer 容器时，聚焦不得被隐藏实例劫持，remove 失败给显式提示
  const featuredPrompt = `请基于模板「${FEATURED_APPS_LIST[0].titleZh}」，结合我的产品卖点生成对应视频脚本。`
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
    // 预挂第 1 张精选卡片到托盘，模拟带原生引用状态下再次点击反选撤回
    const cards = await waitForSelector(guardedEnv.doc, '.omx-inspiration-pick-card')
    await act(async () => {
      guardedEnv.attachmentStore.addAttachment('sess-blank-guarded', {
        sourcePlugin: 'omnimux',
        kind: 'inspiration',
        entityId: FEATURED_APPS_LIST[0].appId,
        title: FEATURED_APPS_LIST[0].titleZh,
        extension: 'TPL',
        relativePath: `materials/templates/${FEATURED_APPS_LIST[0].appId}.tpl`,
        previewUrl: FEATURED_APPS_LIST[0].coverUrl,
      })
    })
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

    // claimed 相位下点 Skills（无 occurrences）同样不得由 SessionGuide 写入 setDraft
    const skillsTab = [...guardedEnv.doc.querySelectorAll('button')].find((b) => b.textContent?.includes('Skills'))
    await guardedEnv.clickElement(skillsTab)
    const skillCards = await waitForSelector(guardedEnv.doc, '.omnimux-skill-card')
    await guardedEnv.updateDraft('已有文字', 'claimed', [])
    await guardedEnv.clickElement(skillCards[0])
    assert.equal(guardedEnv.setDraftCalls.length, 0, 'claimed 相位不得旁路调用 setDraft')
    assert.equal(
      guardedEnv.doc.querySelector('.omx-hub-notice-toast')?.textContent,
      '当前会话输入框未就绪',
    )
  } finally {
    await guardedEnv.close()
  }
})
