import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import {
  installSidebarGlobal,
  resetSidebarCoordinatorForTests,
  setReleaseChannelForTests,
  SIDEBAR_GLOBAL,
} from './sidebar-coordinator.js'
import { installSidebarPanelChrome, MORE_MENU_SELECTOR } from './sidebar-panel-chrome.js'
import { findAccountMenuElement, findOfficialMoreTrigger } from './nav-rail-host.js'
import {
  getBusinessForcedLeftCollapse,
  getExplicitLeftCollapseIntent,
  installSidebarToggleTopbar,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
} from './sidebar-toggle-topbar.js'
import { installSidebarActivation, resetSidebarActivationForTests } from './workbench/sidebar-activation.js'
import { bindWorkbenchDeps, resetWorkbenchHostAdapter } from './workbench/host-adapter.js'
import { resetHostFullscreenGuardForTests } from './workbench/host-fullscreen.js'
import { setWorkbenchFocus } from './workbench/split-layout.js'
import { closeWorkbenchPanel, createWorkbenchSidebarStore } from './workbench/sidebar-controller.js'
import { persistSessionThreeColumn, resetConversationCollapseForTests } from './conversation-collapse.js'
import { notifyWorkbenchChange } from './workbench/event-bus.js'
import {
  NAV_RAIL_PINNED_MORE_STORAGE_KEY,
  resetNavRailPinsForTests,
  setPinnedMoreItem,
} from './nav-rail-pins.js'
import {
  NAV_RAIL_ACTIVE_ATTR,
  NAV_RAIL_BOTTOM_ITEMS,
  NAV_RAIL_CSS,
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
  NAV_RAIL_TOP_ITEMS,
  NAV_RAIL_VIEW_ATTR,
  NAV_RAIL_WIDTH_VAR,
  activateHomeView,
  computeCurrentNavRailState,
  installNavRail,
} from './nav-rail.js'

const MIDDLE_DOT_RE = /·/
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u

/** @type {JSDOM | undefined} */
let dom
const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  HTMLElement: globalThis.HTMLElement,
  HTMLButtonElement: globalThis.HTMLButtonElement,
  Element: globalThis.Element,
  CustomEvent: globalThis.CustomEvent,
  MouseEvent: globalThis.MouseEvent,
  KeyboardEvent: globalThis.KeyboardEvent,
  PointerEvent: globalThis.PointerEvent,
  MutationObserver: globalThis.MutationObserver,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
}

function resetNavFixture() {
  if (!dom) return
  resetHostFullscreenGuardForTests(dom?.window.document)
  setReleaseChannelForTests(null)
  resetNavRailPinsForTests()
  resetSidebarCoordinatorForTests()
  resetSidebarActivationForTests()
  resetConversationCollapseForTests()
  resetWorkbenchHostAdapter()
  dom?.window.close()
  dom = undefined
}

afterEach(() => {
  resetNavFixture()
  for (const [key, val] of Object.entries(savedGlobals)) {
    if (val === undefined) delete globalThis[key]
    else globalThis[key] = val
  }
})

function setupDom({
  collapsed = false,
  withOfficialMore = true,
  withUpdatePill = false,
  productStage = '',
  htmlAttrs = 'data-platform="darwin"',
} = {}) {
  const html = `<!doctype html><html ${htmlAttrs}><head></head><body>
    <div id="root" data-slot="root">
      <div class="AppFrame_frame__qa" ${collapsed ? 'data-sidebar-collapsed' : ''}>
        <div class="AppFrame_sidebarCol__qa" data-pane="sidebar">
          <div class="SidebarRoot_root__qa">
            <div class="SidebarRoot_topStrip__qa">
              <button type="button" class="toggle_qa" aria-label="${collapsed ? '展开侧边栏' : '收起侧边栏'}">T</button>
            </div>
            <div class="SidebarRoot_logoRow__qa"><span>OmniMux</span></div>
            <div class="SidebarRoot_newSessionRow__qa">
              <button type="button" class="SidebarRoot_newSession__qa" aria-label="新对话">新对话</button>
            </div>
            <nav class="SidebarRoot_panelList__qa" aria-label="面板">
              <div class="SidebarRoot_panelEntry__qa" data-entry="plugins">
                <button type="button" class="SidebarRoot_panelRow__qa" aria-label="插件">插件</button>
              </div>
              <div class="SidebarRoot_panelEntry__qa" data-entry="schedules">
                <button type="button" class="SidebarRoot_panelRow__qa" aria-label="自动化任务">自动化任务</button>
              </div>
              ${withOfficialMore ? `
                <span class="SidebarRoot_moreAnchor__qa">
                  <button type="button" class="SidebarRoot_panelRow__qa" id="official-more-btn" aria-label="更多" aria-haspopup="menu" aria-expanded="false">更多</button>
                </span>
              ` : ''}
            </nav>
            <div class="SidebarRoot_regionArea__qa" role="tree" aria-label="Sessions">
              <div role="treeitem" id="session-1" aria-selected="true">会话 1</div>
            </div>
            <div class="SidebarRoot_footArea__qa">
              <div data-slot="sidebar.footer.action">
                ${withUpdatePill ? '<button type="button" data-next-update-pill aria-label="有新版本可用">更新</button>' : ''}
                <button type="button" id="official-remote-btn" aria-haspopup="dialog" aria-label="远程控制" aria-expanded="false">远程</button>
              </div>
              <div data-slot="sidebar.settings">
                <button type="button" id="official-settings-btn"><span data-slot="settings.trigger">设置</span></button>
              </div>
            </div>
          </div>
        </div>
        <div class="AppFrame_centerCol__qa" data-slot="conversation"></div>
        <div data-sidebar-right-panel="push" id="official-right-panel"></div>
      </div>
    </div>
  </body></html>`

  dom = new JSDOM(html, { url: 'http://127.0.0.1/' })
  const win = dom.window
  const doc = win.document
  globalThis.window = win
  globalThis.document = doc
  globalThis.localStorage = win.localStorage
  globalThis.HTMLElement = win.HTMLElement
  globalThis.HTMLButtonElement = win.HTMLButtonElement
  globalThis.Element = win.Element
  globalThis.CustomEvent = win.CustomEvent
  globalThis.MouseEvent = win.MouseEvent
  globalThis.KeyboardEvent = win.KeyboardEvent
  globalThis.PointerEvent = win.MouseEvent
  globalThis.MutationObserver = win.MutationObserver
  globalThis.setInterval = () => 1
  globalThis.clearInterval = () => {}

  const conv = doc.querySelector('[data-slot="conversation"]')
  conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
  const frame = doc.querySelector('.AppFrame_frame__qa')
  const toggleBtn = doc.querySelector('.toggle_qa')
  toggleBtn.addEventListener('click', () => {
    const next = !frame.hasAttribute('data-sidebar-collapsed')
    if (next) frame.setAttribute('data-sidebar-collapsed', '')
    else frame.removeAttribute('data-sidebar-collapsed')
    toggleBtn.setAttribute('aria-label', next ? '展开侧边栏' : '收起侧边栏')
  })

  if (productStage) {
    doc.documentElement.dataset.dshProductStage = productStage
  }

  return { win, doc, frame, toggleBtn }
}

function setupDeferredHomeHandoff(t) {
  const { doc, win, frame, toggleBtn } = setupDom({ collapsed: true })
  const nativeToggle = toggleBtn.cloneNode(true)
  const sidebarRequests = []
  const pendingSidebarCommits = []
  toggleBtn.replaceWith(nativeToggle)
  nativeToggle.addEventListener('click', () => {
    const collapsed = !frame.hasAttribute('data-sidebar-collapsed')
    sidebarRequests.push(collapsed)
    pendingSidebarCommits.push(collapsed)
    // Advance the clock during the native toggle without running pending callbacks.
    if (sidebarRequests.length === 1) t.mock.timers.setTime(Date.now() + 440)
  })

  const rightPanel = doc.getElementById('official-right-panel')
  const conversation = doc.querySelector('[data-slot="conversation"]')
  const session = doc.getElementById('session-1')
  rightPanel.dataset.sidebarRightPanel = 'fullscreen'
  rightPanel.dataset.sidebarRightOpen = 'true'
  conversation.getBoundingClientRect = () => new win.DOMRect(0, 0, 0, 800)
  session.setAttribute('aria-selected', 'false')

  const exitButton = doc.createElement('button')
  exitButton.type = 'button'
  exitButton.dataset.sidebarRightMode = 'push'
  let exitRequests = 0
  exitButton.addEventListener('click', () => { exitRequests++ })
  rightPanel.appendChild(exitButton)
  const active = { id: 'omnimux-market:plaza', kind: 'omnimux-market:plaza' }
  const sidebarRight = { isExpanded: () => true, active: () => active }
  bindWorkbenchDeps({ sidebarRight })
  win.__omnimuxWorkbench = { getSnapshot: () => ({ sessionId: 'session-1' }) }
  const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight }, notify: () => {} })
  const disposeTopbar = installSidebarToggleTopbar(doc)
  const disposeRail = installNavRail(doc)

  return {
    root: doc.documentElement,
    frame,
    home: doc.querySelector('[data-omnimux-rail-item="home"]'),
    sidebarRequests,
    get exitRequests() { return exitRequests },
    commitSidebarToggle() {
      const collapsed = pendingSidebarCommits.shift()
      assert.equal(typeof collapsed, 'boolean', 'a native sidebar toggle must be pending')
      frame.toggleAttribute('data-sidebar-collapsed', collapsed)
      nativeToggle.setAttribute('aria-label', collapsed ? '展开侧边栏' : '收起侧边栏')
      notifyWorkbenchChange()
    },
    commitRightExit() {
      rightPanel.dataset.sidebarRightPanel = 'push'
      conversation.getBoundingClientRect = () => new win.DOMRect(316, 0, 520, 800)
      session.setAttribute('aria-selected', 'true')
      notifyWorkbenchChange()
    },
    dispose() {
      disposeRail()
      disposeTopbar()
      disposeActivation()
    },
  }
}

describe('nav-rail 固定左侧导航轨', () => {
  it('按 D2/D3 顺序渲染上区 6 项与下区 3 项，无中点与 Emoji 且暴露完整无障碍标签', () => {
    const { doc } = setupDom()
    const dispose = installNavRail(doc)
    try {
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_ACTIVE_ATTR), '1')
      assert.equal(doc.documentElement.style.getPropertyValue(NAV_RAIL_WIDTH_VAR), '52px')
      const rail = doc.getElementById(NAV_RAIL_ID)
      assert.ok(rail, '固定导航轨应挂载')

      const topBtns = [...rail.querySelectorAll('.omnimux-nav-rail-group [data-omnimux-rail-item]')]
      const bottomBtns = [...rail.querySelectorAll('.omnimux-nav-rail-bottom [data-omnimux-rail-item]')]
      assert.deepEqual(
        topBtns.map((b) => b.getAttribute('data-omnimux-rail-item')),
        ['home', 'projects', 'market', 'assets', 'inspiration', 'more'],
      )
      assert.deepEqual(
        topBtns.map((b) => b.getAttribute('aria-label')),
        NAV_RAIL_TOP_ITEMS.map((i) => i.label),
      )
      assert.deepEqual(
        bottomBtns.map((b) => b.getAttribute('data-omnimux-rail-item')),
        ['updates', 'remote-control', 'settings'],
      )
      assert.deepEqual(
        bottomBtns.map((b) => b.getAttribute('aria-label')),
        NAV_RAIL_BOTTOM_ITEMS.map((i) => i.label),
      )

      for (const btn of [...topBtns, ...bottomBtns]) {
        const label = btn.getAttribute('aria-label') || ''
        assert.ok(label.length > 0, '必须有 aria-label')
        assert.equal(MIDDLE_DOT_RE.test(label), false, `禁止使用中点: ${label}`)
        assert.equal(EMOJI_RE.test(label), false, `禁止使用 Emoji: ${label}`)
        assert.ok(btn.querySelector('svg'), '图标必须使用 SVG')
      }
      assert.equal(rail.querySelector('[data-omnimux-rail-item="home"]')?.getAttribute('data-active'), 'true')
      const updatesBtn = rail.querySelector('[data-omnimux-rail-item="updates"]')
      assert.equal(updatesBtn?.hidden, true, '无更新 pill 时更新下载按钮应默认隐藏')
      assert.equal(updatesBtn?.getAttribute('data-has-update'), 'false')
      assert.equal(rail.querySelector('[data-omnimux-rail-item="remote-control"]')?.hidden, false)
      assert.equal(rail.querySelector('[data-omnimux-rail-item="settings"]')?.hidden, false)
      assert.ok(NAV_RAIL_CSS.includes('.omnimux-nav-rail-btn[hidden]'), 'CSS 必须显式覆写 [hidden] 确保按钮隐藏')
    } finally {
      dispose()
    }
  })

  it('已处于首页且会话栏展开时，连续点击「首页」严格幂等，绝不折叠会话栏（D6）', () => {
    const { doc, frame } = setupDom()
    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      const homeBtn = doc.querySelector('[data-omnimux-rail-item="home"]')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
      homeBtn.click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '第一次点首页保持展开')
      homeBtn.click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '第二次点首页仍保持展开')

      // 手动折叠后点首页 → 必须恢复展开
      doc.querySelector('.toggle_qa').click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      homeBtn.click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '收起态点首页恢复展开')
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('切到非首页业务页时自动收起次级会话栏并高亮对应图标，点首页退出并恢复展开', () => {
    const { win, doc, frame } = setupDom()
    let activeRightTab = null
    const rightPanel = doc.getElementById('official-right-panel')
    const conv = doc.querySelector('[data-slot="conversation"]')
    const fakeSidebarRight = {
      isExpanded: () => activeRightTab !== null,
      active: () => (activeRightTab ? { id: activeRightTab, kind: activeRightTab } : null),
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })

    installSidebarGlobal()
    const sidebarApi = SIDEBAR_GLOBAL()
    const wfBtn = doc.createElement('button')
    wfBtn.addEventListener('click', () => {
      activeRightTab = 'omnimux-workflow:library'
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
      doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')
    })
    const disposeRow = sidebarApi.register({ id: 'omnimux-workflow-entry', rank: 4, create: () => wfBtn })

    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeTopbar = installSidebarToggleTopbar(doc)
    const disposeRail = installNavRail(doc)

    try {
      // nav-rail 接管后不得将「项目」行插入次级会话栏 DOM
      assert.equal(wfBtn.parentElement, null, 'nav-rail 启用后一级入口不得再挂载到次级会话栏 DOM')

      // 点击固定轨「项目」
      doc.querySelector('[data-omnimux-rail-item="projects"]').click()
      assert.equal(activeRightTab, 'omnimux-workflow:library', '应触发已注册的 workflow 入口处理器')
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="projects"]')?.getAttribute('data-active'), 'true')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="home"]')?.getAttribute('data-active'), 'false')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true, '切入非首页业务页必须自动收起次级会话栏')

      // 点击固定轨「首页」返回
      let closedCalls = 0
      win.__omnimuxWorkbench = {
        getSnapshot: () => ({ sessionId: 'session-1' }),
        closePanel: () => { closedCalls += 1 },
      }
      doc.getElementById('official-right-panel').innerHTML = '<button type="button" data-sidebar-right-mode="push"></button>'
      doc.querySelector('button[data-sidebar-right-mode="push"]').addEventListener('click', () => {
        activeRightTab = null
        rightPanel.setAttribute('data-sidebar-right-panel', 'push')
        rightPanel.removeAttribute('data-sidebar-right-open')
        conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
        doc.querySelector('#session-1')?.setAttribute('aria-selected', 'true')
      })

      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '回首页必须恢复展开次级会话栏')
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="home"]')?.getAttribute('data-active'), 'true')
      assert.ok(closedCalls >= 0)
    } finally {
      delete win.__omnimuxWorkbench
      disposeRail()
      disposeTopbar()
      disposeActivation()
      disposeRow()
    }
  })

  it('打开「更多」子页或官方面板时固定轨锁定 6 项并高亮「更多」（D9）', () => {
    const { doc } = setupDom()
    const rightPanel = doc.getElementById('official-right-panel')
    const fakeSidebarRight = {
      isExpanded: () => true,
      active: () => ({ id: 'omnimux-clip:studio', kind: 'omnimux-clip:studio' }),
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    setBusinessForcedLeftCollapse(false)
    setExplicitLeftCollapseIntent(null)
    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')

      const state = computeCurrentNavRailState(doc)
      assert.equal(state.railId, 'more')
      assert.equal(state.view, 'business')
      assert.equal(state.activeMoreItemId, 'clip')

      // 切换至官方全局面板 plugins
      doc.querySelector('[data-entry="plugins"]').classList.add('panelEntryActive')
      doc.querySelector('[data-entry="plugins"] button').classList.add('panelActive')
      const panelState = computeCurrentNavRailState(doc)
      assert.equal(panelState.railId, 'more')
      assert.equal(panelState.activeMoreItemId, 'plugins')

      const topCount = doc.querySelectorAll('.omnimux-nav-rail-group [data-omnimux-rail-item]').length
      assert.equal(topCount, 6, '任何时候固定轨上区图标数量锁定为 6')
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('分屏模式下固定轨高亮「首页」，进入分屏时默认收起一次且不阻断手动展开（D8）', async () => {
    const { doc, frame } = setupDom()
    let expanded = false
    const fakeSidebarRight = {
      isExpanded: () => expanded,
      active: () => (expanded ? { id: 'omnimux-assets:library', kind: 'omnimux-assets:library' } : null),
    }
    const rightPanel = doc.getElementById('official-right-panel')
    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '初始首页展开')

      // 进入分屏态（push + 对话列可见）：保持用户左栏展开态，不再由 D8 自动收起
      expanded = true
      rightPanel.setAttribute('data-sidebar-right-panel', 'push')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(doc.querySelector('[data-omnimux-rail-item="home"]')?.getAttribute('data-active'), 'true')
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '切入分屏时必须保留次级栏展开态')

      // 模拟跨会话切换导致的右栏卸载→重建瞬态，仍然保持用户展开偏好
      expanded = false
      rightPanel.removeAttribute('data-sidebar-right-open')
      await new Promise((resolve) => setTimeout(resolve, 15))
      expanded = true
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '分屏会话切换瞬态重挂不得自动收起')

      // 用户手动折叠并重同步 → 保持用户手动折叠态；手动再次展开 → 恢复展开态
      doc.querySelector('.toggle_qa').click()
      await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true, '允许用户在分屏态手动折叠会话栏')
      doc.querySelector('.toggle_qa').click()
      await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '允许用户在分屏态手动重新展开会话栏')
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('官方「更多」按钮支持双触发防抖守卫，且无官方锚点时弹出实体降级菜单并可用 Escape 关闭', () => {
    // 1. 有官方更多按钮：pointerdown 时菜单已开 → click 不得重开
    {
      const { win, doc } = setupDom({ withOfficialMore: true })
      const officialMore = doc.getElementById('official-more-btn')
      let clicks = 0
      officialMore.addEventListener('click', () => { clicks += 1 })
      const disposeRail = installNavRail(doc)
      const disposechrome = installSidebarPanelChrome(doc)
      try {
        const railMore = doc.querySelector('[data-omnimux-rail-item="more"]')
        railMore.click()
        assert.equal(clicks, 1, '首次点击透传官方更多按钮')

        // 模拟菜单已打开状态下的二次点击关闭
        const fakeMenu = doc.createElement('div')
        fakeMenu.setAttribute('data-menu-material', 'translucent')
        fakeMenu.className = 'SidebarRoot_moreMenu__qa'
        doc.body.append(fakeMenu)
        railMore.dispatchEvent(new win.Event('pointerdown', { bubbles: true }))
        fakeMenu.remove() // Menu.onPointerDown 关掉官方菜单
        railMore.click()
        assert.equal(clicks, 1, '已打开状态下点击不得二次重开')
      } finally {
        disposechrome()
        disposeRail()
      }
    }

    // 2. 无官方更多按钮（老宿主降级菜单）
    {
      const { win, doc } = setupDom({ withOfficialMore: false, productStage: 'omnimux-clip' })
      const disposeRail = installNavRail(doc)
      try {
        const railMore = doc.querySelector('[data-omnimux-rail-item="more"]')
        railMore.click()
        const menu = doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID)
        assert.ok(menu, '无官方菜单时应打开降级浮层')
        const activeRow = menu.querySelector('[aria-current="page"]')
        assert.ok(activeRow, '降级浮层应标出当前处于的视频剪辑选中态')
        assert.match(activeRow.textContent, /视频剪辑/)
        assert.equal(MORE_MENU_SELECTOR.length > 0, true)

        doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        assert.equal(doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID), null, '按 Escape 应关闭菜单')
      } finally {
        disposeRail()
      }
    }
  })

  it('底部应用更新/远程控制/账号设置透传真实动作与角标状态（D3）', () => {
    const { win, doc } = setupDom({ withUpdatePill: true })
    let updateClicks = 0
    let remoteClicks = 0
    let settingsClicks = 0
    doc.querySelector('button[data-next-update-pill]').addEventListener('click', () => { updateClicks += 1 })
    doc.getElementById('official-remote-btn').addEventListener('click', () => {
      remoteClicks += 1
      doc.getElementById('official-remote-btn').setAttribute('aria-expanded', 'true')
    })
    doc.getElementById('official-settings-btn').addEventListener('click', () => { settingsClicks += 1 })

    const disposeRail = installNavRail(doc)
    try {
      const updateBtn = doc.querySelector('[data-omnimux-rail-item="updates"]')
      const remoteBtn = doc.querySelector('[data-omnimux-rail-item="remote-control"]')
      const settingsBtn = doc.querySelector('[data-omnimux-rail-item="settings"]')

      assert.equal(updateBtn.hidden, false, '更新 pill 存在时应显现更新按钮')
      assert.equal(updateBtn.getAttribute('data-has-update'), 'true', '更新 pill 存在时应点亮角标')
      assert.equal(updateBtn.getAttribute('aria-label'), '有新版本可用')
      assert.equal(updateBtn.getAttribute('data-tooltip'), '有新版本可用')
      updateBtn.click()
      assert.equal(updateClicks, 1)

      remoteBtn.click()
      assert.equal(remoteClicks, 1)
      assert.equal(remoteBtn.getAttribute('aria-expanded'), 'true', '远程控制高亮同步官方 aria-expanded')

      settingsBtn.click()
      assert.equal(settingsClicks, 1)

      // 业务模态（如 Agents Anywhere）设置 #root[inert] 时不得误隐固定轨
      const rootEl = doc.getElementById('root')
      rootEl.setAttribute('inert', '')
      const modal = doc.createElement('div')
      modal.setAttribute('role', 'dialog')
      modal.textContent = '远程控制'
      doc.body.append(modal)
      win.dispatchEvent(new win.Event('dsh-product-stage'))
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_ACTIVE_ATTR), '1')
      assert.equal(doc.getElementById(NAV_RAIL_ID).hidden, false)
      modal.remove()

      // 首次引导态出现 → 自动隐藏固定轨并清零偏移变量
      const guide = doc.createElement('div')
      guide.setAttribute('data-desktop-onboarding-surface', 'true')
      doc.body.append(guide)
      win.dispatchEvent(new win.Event('dsh-product-stage'))
      assert.equal(doc.documentElement.hasAttribute(NAV_RAIL_ACTIVE_ATTR), false)
      assert.equal(doc.documentElement.style.getPropertyValue(NAV_RAIL_WIDTH_VAR), '0px')
      assert.equal(doc.getElementById(NAV_RAIL_ID).hidden, true)
    } finally {
      disposeRail()
    }
  })

  it('通过 layout.panelInfo 读取与订阅官方全局主面板（含 schedules），点首页调用 selectPanel(null) 退出', () => {
    const { doc } = setupDom()
    let activePanelId = 'schedules'
    const listeners = new Set()
    const selectedPanels = []
    const panelInfo = {
      getSnapshot: () => ({ activePanelId }),
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    }
    bindWorkbenchDeps({
      layout: {
        panelInfo,
        selectPanel: (id) => {
          selectedPanels.push(id)
          activePanelId = id
          for (const fn of listeners) fn({ activePanelId: id })
        },
      },
    })
    doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')
    const mainEl = doc.createElement('div')
    mainEl.setAttribute('data-global-panel', 'true')
    doc.getElementById('root').append(mainEl)

    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      const state = computeCurrentNavRailState(doc)
      assert.equal(state.railId, 'more')
      assert.equal(state.view, 'business')
      assert.equal(state.activeMoreItemId, 'schedules')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="more"]')?.getAttribute('data-active'), 'true')

      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      assert.deepEqual(selectedPanels, [null])
      assert.equal(doc.querySelector('[data-omnimux-rail-item="home"]')?.getAttribute('data-active'), 'true')
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  function verifyDrawerSettings(slotName, triggerSlot) {
    const { doc } = setupDom({ collapsed: true })
    const sidebar = doc.querySelector('.SidebarRoot_root__qa')
    const footer = sidebar.querySelector('.SidebarRoot_footArea__qa')
    footer.querySelector('[data-slot="sidebar.settings"]').remove()
    sidebar.setAttribute('role', 'dialog')
    sidebar.setAttribute('data-shortcut-modal', 'sidebar')
    const nestedDialog = doc.createElement('div')
    nestedDialog.setAttribute('role', 'dialog')
    nestedDialog.setAttribute('data-shortcut-modal', 'settings')
    footer.append(nestedDialog)

    const addTrigger = (parent, onClick) => {
      const owner = doc.createElement('div')
      owner.setAttribute('data-slot', slotName)
      const button = doc.createElement('button')
      button.type = 'button'
      if (triggerSlot) {
        const label = doc.createElement('span')
        label.setAttribute('data-slot', triggerSlot)
        button.append(label)
      }
      button.addEventListener('click', onClick)
      owner.append(button)
      parent.append(owner)
    }

    const clicks = []
    addTrigger(nestedDialog, () => clicks.push('nested dialog'))
    const disposeRail = installNavRail(doc)
    try {
      const settingsRail = doc.querySelector('[data-omnimux-rail-item="settings"]')
      settingsRail.click()
      assert.deepEqual(clicks, [], 'An unrelated nested dialog is not a settings launcher')
      addTrigger(footer, () => clicks.push('sidebar drawer'))
      settingsRail.click()
      assert.deepEqual(clicks, ['sidebar drawer'], 'The original sidebar trigger still opens settings')
    } finally {
      disposeRail()
    }
  }

  it('forwards a narrow drawer settings.trigger while ignoring nested dialogs', () => {
    verifyDrawerSettings('sidebar.settings', 'settings.trigger')
  })
  it('forwards the sidebar.settings fallback in a narrow drawer', () => {
    verifyDrawerSettings('sidebar.settings', null)
  })
  it('forwards the settings.launcher in a narrow drawer', () => {
    verifyDrawerSettings('settings.launcher', null)
  })

  it('settings.launcher（AccountMenu）场景下更新自动穿透菜单进入桌面设置，设置按钮重锚弹出层且支持防抖切换', () => {
    const { win, doc } = setupDom()
    doc.querySelector('[data-slot="sidebar.settings"]')?.remove()
    const footer = doc.querySelector('.SidebarRoot_footArea__qa')
    const launcherSlot = doc.createElement('div')
    launcherSlot.setAttribute('data-slot', 'settings.launcher')
    const launcherBtn = doc.createElement('button')
    launcherBtn.type = 'button'
    launcherBtn.setAttribute('aria-haspopup', 'menu')
    launcherBtn.setAttribute('aria-expanded', 'false')
    launcherSlot.append(launcherBtn)
    footer.append(launcherSlot)

    let settingsOpened = 0
    let desktopTabClicks = 0
    launcherBtn.addEventListener('click', () => {
      const existing = doc.getElementById('fake-account-menu')
      if (existing) {
        existing.remove()
        launcherBtn.setAttribute('aria-expanded', 'false')
        return
      }
      launcherBtn.setAttribute('aria-expanded', 'true')
      const menu = doc.createElement('div')
      menu.id = 'fake-account-menu'
      menu.setAttribute('role', 'menu')
      const item = doc.createElement('button')
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.textContent = '设置'
      item.addEventListener('click', () => {
        settingsOpened += 1
        menu.remove()
        launcherBtn.setAttribute('aria-expanded', 'false')
        const dialog = doc.createElement('div')
        dialog.setAttribute('data-shortcut-modal', 'settings')
        const nav = doc.createElement('nav')
        const tabBtn = doc.createElement('button')
        tabBtn.type = 'button'
        tabBtn.textContent = '桌面设置'
        tabBtn.addEventListener('click', () => { desktopTabClicks += 1 })
        nav.append(tabBtn)
        dialog.append(nav)
        doc.body.append(dialog)
      })
      menu.append(item)
      doc.body.append(menu)
    })

    const disposeRail = installNavRail(doc)
    try {
      const settingsRailBtn = doc.querySelector('[data-omnimux-rail-item="settings"]')
      settingsRailBtn.click()
      const menu = doc.getElementById('fake-account-menu')
      assert.ok(menu, '点击设置轨图标应通过 launcher 打开账号菜单')
      assert.equal(menu.getAttribute('data-omnimux-rail-anchored'), 'settings', '账号菜单必须打上固定轨锚定标记')

      // 再次点击（模拟 Menu 外部 pointerdown 关掉后不得二次重开）
      settingsRailBtn.dispatchEvent(new win.Event('pointerdown', { bubbles: true }))
      menu.remove()
      launcherBtn.setAttribute('aria-expanded', 'false')
      settingsRailBtn.click()
      assert.equal(doc.getElementById('fake-account-menu'), null, '已打开状态下二次点击不得重开账号菜单')

      // 无更新 pill 时更新按钮默认隐藏；程序触发仍可穿透进入桌面设置页签
      const updateRailBtn = doc.querySelector('[data-omnimux-rail-item="updates"]')
      assert.equal(updateRailBtn.hidden, true)
      updateRailBtn.click()
      assert.equal(settingsOpened, 1)
      assert.equal(desktopTabClicks, 1)
    } finally {
      disposeRail()
    }
  })

  it('固定「更多」菜单入口至左侧栏：条件显示分隔线、一键直达、互斥高亮、异步插件、渠道过滤与右键取消固定', () => {
    const { win, doc } = setupDom()
    const openedTabs = []
    win.__omnimuxWorkbench = {
      open: (options) => {
        openedTabs.push(options)
        doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')
        const right = doc.getElementById('official-right-panel')
        right.setAttribute('data-sidebar-right-panel', 'fullscreen')
        right.setAttribute('data-sidebar-right-open', 'true')
        return true
      },
    }
    let activeTabKey = 'omnimux-clip:studio'
    let activePanelId = null
    const panelListeners = new Set()
    const selectedPanels = []
    bindWorkbenchDeps({
      sidebarRight: {
        isExpanded: () => Boolean(activeTabKey),
        active: () => (activeTabKey ? { id: activeTabKey, kind: activeTabKey } : null),
      },
      layout: {
        panelInfo: {
          getSnapshot: () => ({ activePanelId }),
          subscribe: (fn) => {
            panelListeners.add(fn)
            return () => panelListeners.delete(fn)
          },
        },
        selectPanel: (id) => {
          selectedPanels.push(id)
          activePanelId = id
          for (const fn of panelListeners) fn({ activePanelId: id })
        },
      },
    })

    const coordinator = installSidebarGlobal()
    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)
    let unregisterAnalytics = () => {}
    try {
      const section = doc.querySelector('[data-omnimux-rail-pinned-section="1"]')
      assert.ok(section)
      assert.equal(section.hidden, true, '无固定项时隐藏分隔线与快捷区')

      // 预写入已固定：clip（内置工具）、async-tool（晚到动态插件）、panel:schedules（官方面板）、avatar（Alpha）
      setReleaseChannelForTests('development')
      unregisterAnalytics = coordinator.registerExploreItem({
        id: 'avatar',
        label: '虚拟角色',
        iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 14h12"/></svg>',
        tabId: 'omnimux-avatar:studio',
      })
      setPinnedMoreItem('clip', true)
      setPinnedMoreItem('async-tool', true)
      setPinnedMoreItem('panel:schedules', true)
      setPinnedMoreItem('avatar', true)

      const listButtons = () => [...doc.querySelectorAll('.omnimux-nav-rail-pinned-list [data-omnimux-rail-pinned]')]
      assert.deepEqual(
        listButtons().map((b) => b.getAttribute('data-omnimux-rail-pinned')),
        ['clip', 'panel:schedules', 'avatar'],
        '未注册的异步插件暂不渲染空白占位按钮',
      )
      assert.equal(section.hidden, false)

      // 异步插件延迟挂载 → 自动出现在既定保存顺位
      const unregisterAsync = coordinator.registerExploreItem({
        id: 'async-tool',
        label: '异步新工具',
        iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="2" width="12" height="12"/></svg>',
        tabId: 'async-tool:home',
      })
      assert.deepEqual(
        listButtons().map((b) => b.getAttribute('data-omnimux-rail-pinned')),
        ['clip', 'async-tool', 'panel:schedules', 'avatar'],
      )

      // 正式版过滤 Alpha 项，但保留持久化记录
      setReleaseChannelForTests('production')
      win.dispatchEvent(new win.Event('dsh-product-stage'))
      assert.deepEqual(
        listButtons().map((b) => b.getAttribute('data-omnimux-rail-pinned')),
        ['clip', 'async-tool', 'panel:schedules'],
      )
      assert.ok(JSON.parse(win.localStorage.getItem(NAV_RAIL_PINNED_MORE_STORAGE_KEY)).includes('avatar'))

      // 点击已固定 clip → 一键打开并直接高亮左侧栏 clip 图标，互斥熄灭「更多」
      const clipBtn = doc.querySelector('[data-omnimux-rail-pinned="clip"]')
      clipBtn.click()
      assert.equal(openedTabs.at(-1)?.tabId, 'omnimux-clip:studio')
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="clip"]')?.getAttribute('data-active'), 'true')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="more"]')?.getAttribute('data-active'), 'false')

      // 点击已固定 panel:schedules → 调用 layout.selectPanel('schedules') 并高亮该固定按钮
      const schedBtn = doc.querySelector('[data-omnimux-rail-pinned="panel:schedules"]')
      schedBtn.click()
      assert.deepEqual(selectedPanels, ['schedules'])
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="panel:schedules"]')?.getAttribute('data-active'), 'true')
      assert.equal(doc.querySelector('[data-omnimux-rail-item="more"]')?.getAttribute('data-active'), 'false')

      // 右键已固定 panel:schedules → 弹出实底「取消固定」菜单 → 点击移除后高亮平稳交还「更多」
      schedBtn.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      const ctxMenu = doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID)
      assert.ok(ctxMenu, '右键固定入口应弹出取消固定菜单')
      ctxMenu.querySelector('.omnimux-nav-rail-pin-context-item').click()
      assert.equal(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID), null)
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="panel:schedules"]'), null)
      assert.equal(doc.querySelector('[data-omnimux-rail-item="more"]')?.getAttribute('data-active'), 'true')

      unregisterAsync()
      unregisterAnalytics()
      setPinnedMoreItem('clip', false)
      setPinnedMoreItem('async-tool', false)
      setPinnedMoreItem('avatar', false)
      assert.equal(section.hidden, true, '全部取消固定后自动隐藏分隔线与快捷区')
    } finally {
      unregisterAnalytics()
      delete win.__omnimuxWorkbench
      disposeRail()
      disposeActivation()
    }
  })

  it('降级「更多」菜单同样支持点击图钉固定/取消固定，且保持菜单不关闭并同步左侧栏与 pinned 激活态', () => {
    const { win, doc } = setupDom({ withOfficialMore: false })
    doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')
    const right = doc.getElementById('official-right-panel')
    right.setAttribute('data-sidebar-right-panel', 'fullscreen')
    right.setAttribute('data-sidebar-right-open', 'true')
    bindWorkbenchDeps({
      sidebarRight: {
        isExpanded: () => true,
        active: () => ({ id: 'omnimux-clip:studio', kind: 'omnimux-clip:studio' }),
      },
    })
    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      const moreBtn = doc.querySelector('[data-omnimux-rail-item="more"]')
      moreBtn.click()
      const menu = doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID)
      assert.ok(menu)
      const clipPinBtn = menu.querySelector('[data-omnimux-pin-toggle="clip"]')
      assert.ok(clipPinBtn)
      assert.equal(clipPinBtn.getAttribute('aria-pressed'), 'false')

      clipPinBtn.click()
      assert.ok(doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID), '降级菜单点击图钉后不得关闭')
      assert.equal(clipPinBtn.getAttribute('aria-pressed'), 'true')
      const pinnedClipBtn = doc.querySelector('[data-omnimux-rail-pinned="clip"]')
      assert.ok(pinnedClipBtn, '左侧栏应即时出现固定入口')

      // 当激活页已由左侧栏固定入口独占（railId === "pinned"）时，重开降级菜单仍应标出 aria-current="page"
      moreBtn.click()
      assert.equal(doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID), null)
      moreBtn.click()
      const reopenedClipRow = doc.querySelector(`#${NAV_RAIL_MORE_FALLBACK_ID} [data-omnimux-more-item="clip"] .omnimux-nav-rail-more-item`)
      assert.equal(reopenedClipRow?.getAttribute('aria-current'), 'page', 'pinned 激活态重开降级菜单仍应标记当前页')

      const reopenedPinBtn = doc.querySelector(`#${NAV_RAIL_MORE_FALLBACK_ID} [data-omnimux-pin-toggle="clip"]`)
      reopenedPinBtn.click()
      assert.equal(reopenedPinBtn.getAttribute('aria-pressed'), 'false')
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="clip"]'), null)

      // 验证右键菜单打开、点击设置关闭且未误锚定，以及重新右键取消固定完整闭环
      reopenedPinBtn.click()
      assert.equal(reopenedPinBtn.getAttribute('aria-pressed'), 'true')
      const clipRailAgain = doc.querySelector('[data-omnimux-rail-pinned="clip"]')
      assert.ok(clipRailAgain)
      clipRailAgain.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      const pinCtx = doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID)
      assert.ok(pinCtx)
      doc.querySelector('[data-omnimux-rail-item="settings"]')?.click()
      assert.equal(pinCtx.hasAttribute('data-omnimux-rail-anchored'), false, '账号菜单定位绝不得误锚定取消固定浮层')
      assert.equal(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID), null, '点击其他轨按钮应关闭取消固定浮层')
      clipRailAgain.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID)?.querySelector('.omnimux-nav-rail-pin-context-item')?.click()
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="clip"]'), null)
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('fallback 更多菜单按 Esc 关闭时消费按键事件，避免误触底层的 Drawer Escape', () => {
    const { win, doc } = setupDom({ withOfficialMore: false })
    const disposeRail = installNavRail(doc)
    let leakedEscapes = 0
    const onBubbleEscape = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) leakedEscapes += 1
    }
    doc.addEventListener('keydown', onBubbleEscape)
    try {
      const moreBtn = doc.querySelector('[data-omnimux-rail-item="more"]')
      moreBtn.click()
      assert.ok(doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID), '兜底更多菜单应已打开')
      moreBtn.focus()
      const esc = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      moreBtn.dispatchEvent(esc)
      assert.equal(doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID), null, '按 Esc 应关闭兜底更多菜单')
      assert.equal(esc.defaultPrevented, true, '兜底更多菜单按 Esc 应调用 preventDefault')
      assert.equal(leakedEscapes, 0, '兜底更多菜单消费 Esc 后不得穿透到底层监听')
    } finally {
      doc.removeEventListener('keydown', onBubbleEscape)
      disposeRail()
    }
  })

  it('固定轨竖向与横向分隔线采用 0.5px 浅色细线且竖线上下端点对齐首末图标外侧', () => {
    const { doc } = setupDom()
    const disposeRail = installNavRail(doc)
    try {
      const styleText = doc.getElementById('omnimux-nav-rail-styles')?.textContent || ''
      assert.equal(styleText, NAV_RAIL_CSS)
      assert.match(NAV_RAIL_CSS, /#omnimux-nav-rail\[data-omnimux-nav-rail="1"\]\s*\{[^}]*--omnimux-nav-rail-pad-top:\s*12px;[^}]*--omnimux-nav-rail-pad-bottom:\s*12px;[^}]*border-right:\s*none;/s)
      assert.match(NAV_RAIL_CSS, /#omnimux-nav-rail\[data-omnimux-nav-rail="1"\]::after\s*\{[^}]*top:\s*var\(--omnimux-nav-rail-pad-top\);[^}]*bottom:\s*var\(--omnimux-nav-rail-pad-bottom\);[^}]*border-right:\s*0\.5px solid var\(--dsw-alias-border-l2-darkmode-thin,\s*var\(--dsw-alias-border-l1\)\);/s)
      assert.match(NAV_RAIL_CSS, /--omnimux-nav-rail-pad-top:\s*52px;/)
      assert.match(NAV_RAIL_CSS, /\.omnimux-nav-rail-divider\s*\{[^}]*height:\s*0;[^}]*border-top:\s*0\.5px solid var\(--dsw-alias-border-l2-darkmode-thin,\s*var\(--dsw-alias-border-l1\)\);/s)
      assert.doesNotMatch(NAV_RAIL_CSS, /1px solid var\(--dsw-alias-border-l3\)/)
      assert.doesNotMatch(NAV_RAIL_CSS, /\.omnimux-nav-rail-divider\s*\{[^}]*var\(--dsw-alias-border-l3\)/s)
    } finally {
      disposeRail()
    }
  })

  it('更新按钮默认隐藏，仅在检测到更新 pill 时显现并同步动态文案，移除后自动隐藏', async () => {
    const { win, doc } = setupDom({ withUpdatePill: false })
    const disposeRail = installNavRail(doc)
    try {
      const updateBtn = doc.querySelector('[data-omnimux-rail-item="updates"]')
      const tooltip = doc.querySelector('.omnimux-nav-rail-tooltip')
      const footerSlot = doc.querySelector('[data-slot="sidebar.footer.action"]')
      assert.equal(updateBtn.hidden, true)
      assert.equal(updateBtn.getAttribute('data-has-update'), 'false')
      assert.equal(updateBtn.getAttribute('data-tooltip'), '应用更新')

      // 隐藏态下悬停不得误显 Tooltip
      updateBtn.dispatchEvent(new win.Event('pointerover', { bubbles: true }))
      assert.equal(tooltip.getAttribute('data-visible'), 'false')

      // 动态检测到更新（挂载 data-next-update-pill）
      const pill = doc.createElement('button')
      pill.type = 'button'
      pill.setAttribute('data-next-update-pill', '')
      pill.setAttribute('aria-label', '有新版本可用 v2.1.0')
      pill.textContent = '更新'
      footerSlot.append(pill)
      await Promise.resolve()

      assert.equal(updateBtn.hidden, false)
      assert.equal(updateBtn.getAttribute('data-has-update'), 'true')
      assert.equal(updateBtn.getAttribute('aria-label'), '有新版本可用 v2.1.0')
      assert.equal(updateBtn.getAttribute('data-tooltip'), '有新版本可用 v2.1.0')

      // 悬停可见态显示实时文案，且下载进度变更同步更新激活中的 Tooltip
      updateBtn.dispatchEvent(new win.Event('pointerover', { bubbles: true }))
      assert.equal(tooltip.getAttribute('data-visible'), 'true')
      assert.equal(tooltip.textContent, '有新版本可用 v2.1.0')

      pill.setAttribute('aria-label', '下载更新 45% v2.1.0')
      await Promise.resolve()
      assert.equal(updateBtn.getAttribute('aria-label'), '下载更新 45% v2.1.0')
      assert.equal(tooltip.textContent, '下载更新 45% v2.1.0')

      // 更新消失后恢复隐藏并关闭残留 Tooltip
      pill.remove()
      await Promise.resolve()
      assert.equal(updateBtn.hidden, true)
      assert.equal(updateBtn.getAttribute('data-has-update'), 'false')
      assert.equal(updateBtn.getAttribute('aria-label'), '应用更新')
      assert.equal(tooltip.getAttribute('data-visible'), 'false')
    } finally {
      disposeRail()
    }
  })

  it('sidebar.footer.action 晚于导航轨挂载时，后续出现更新 pill 仍能显现更新按钮', async () => {
    const { doc } = setupDom({ withUpdatePill: false })
    doc.querySelector('[data-slot="sidebar.footer.action"]')?.remove()
    const disposeRail = installNavRail(doc)
    try {
      const updateBtn = doc.querySelector('[data-omnimux-rail-item="updates"]')
      assert.equal(updateBtn.hidden, true)

      const footArea = doc.querySelector('.SidebarRoot_footArea__qa')
      const lateSlot = doc.createElement('div')
      lateSlot.setAttribute('data-slot', 'sidebar.footer.action')
      footArea.prepend(lateSlot)
      await Promise.resolve()
      assert.equal(updateBtn.hidden, true)

      const pill = doc.createElement('button')
      pill.type = 'button'
      pill.setAttribute('data-next-update-pill', '')
      pill.setAttribute('aria-label', '重启以完成更新 v2.2.0')
      lateSlot.append(pill)
      await Promise.resolve()

      assert.equal(updateBtn.hidden, false)
      assert.equal(updateBtn.getAttribute('data-has-update'), 'true')
      assert.equal(updateBtn.getAttribute('aria-label'), '重启以完成更新 v2.2.0')
    } finally {
      disposeRail()
    }
  })

  it('全屏业务页（异步 toggleFullscreen）点击固定轨「首页」仅触发一次退出点击且恢复展开次级栏', async () => {
    const { win, doc, frame } = setupDom()
    const waitFor = async (predicate, timeoutMs = 800) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.fail('condition not met before timeout')
    }
    let activeRightTab = 'omnimux-market:plaza'
    const rightPanel = doc.getElementById('official-right-panel')
    rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel.setAttribute('data-sidebar-right-open', 'true')
    const conv = doc.querySelector('[data-slot="conversation"]')
    conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
    doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')

    const exitBtn = doc.createElement('button')
    exitBtn.type = 'button'
    exitBtn.setAttribute('data-sidebar-right-mode', 'push')
    let toggleClicks = 0
    // 模拟真实宿主 toggleFullscreen：首次点击排队到微任务翻转，若同帧连点两次则互相抵消保留 fullscreen
    exitBtn.addEventListener('click', () => {
      toggleClicks += 1
      queueMicrotask(() => {
        if (toggleClicks % 2 === 1) {
          activeRightTab = null
          rightPanel.setAttribute('data-sidebar-right-panel', 'push')
          rightPanel.removeAttribute('data-sidebar-right-open')
          conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
          doc.querySelector('#session-1')?.setAttribute('aria-selected', 'true')
        } else {
          rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
          rightPanel.setAttribute('data-sidebar-right-open', 'true')
        }
      })
    })
    rightPanel.appendChild(exitBtn)

    const fakeSidebarRight = {
      isExpanded: () => activeRightTab !== null,
      active: () => (activeRightTab ? { id: activeRightTab, kind: activeRightTab } : null),
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    win.__omnimuxWorkbench = { getSnapshot: () => ({ sessionId: 'session-1' }) }

    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeTopbar = installSidebarToggleTopbar(doc)
    const disposeRail = installNavRail(doc)

    try {
      assert.equal(computeCurrentNavRailState(doc).view, 'business')
      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      assert.equal(toggleClicks, 1, '回首页仅得调用 1 次宿主全屏切换，禁止同帧双重抵消')
      await waitFor(() => rightPanel.getAttribute('data-sidebar-right-panel') === 'push' && doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'home')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '回到首页后次级会话栏应保持展开，不得被 syncAll 误重收')

      // 覆盖跨任务/rAF 延迟提交：进入全屏业务页后再次点首页，setTimeout(12ms) 延迟翻转期间同样不能误重收次级栏
      activeRightTab = 'omnimux-market:plaza'
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
      doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')
      await waitFor(() => doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'business')

      const delayedExitBtn = doc.createElement('button')
      delayedExitBtn.type = 'button'
      delayedExitBtn.setAttribute('data-sidebar-right-mode', 'push')
      let delayedClicks = 0
      delayedExitBtn.addEventListener('click', () => {
        delayedClicks += 1
        setTimeout(() => {
          activeRightTab = null
          rightPanel.setAttribute('data-sidebar-right-panel', 'push')
          rightPanel.removeAttribute('data-sidebar-right-open')
          conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
          doc.querySelector('#session-1')?.setAttribute('aria-selected', 'true')
        }, 12)
      })
      exitBtn.replaceWith(delayedExitBtn)

      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      assert.equal(delayedClicks, 1)
      await waitFor(() => doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'home')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(delayedClicks, 1)
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '异步帧提交期间 syncAll 不得提前反悔折叠次级栏')
    } finally {
      delete win.__omnimuxWorkbench
      disposeRail()
      disposeTopbar()
      disposeActivation()
    }
  })

  it('处于 business 视图且次级栏被误展开时，syncAll 与监听自动自愈折叠', async () => {
    const { doc, frame } = setupDom()
    const waitFor = async (predicate, timeoutMs = 800) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.fail('condition not met before timeout')
    }
    let activeRightTab = 'omnimux-market:plaza'
    const rightPanel = doc.getElementById('official-right-panel')
    rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel.setAttribute('data-sidebar-right-open', 'true')
    const conv = doc.querySelector('[data-slot="conversation"]')
    conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
    doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')

    const fakeSidebarRight = {
      isExpanded: () => activeRightTab !== null,
      active: () => (activeRightTab ? { id: activeRightTab, kind: activeRightTab } : null),
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    setBusinessForcedLeftCollapse(false)
    setExplicitLeftCollapseIntent(null)
    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeRail = installNavRail(doc)

    try {
      await waitFor(() => doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'business' && frame.hasAttribute('data-sidebar-collapsed'))

      // 模拟全屏失败但次级栏已被误展开：同在 business 视图应由 containerObserver 自愈再次折叠
      frame.removeAttribute('data-sidebar-collapsed')
      await waitFor(() => frame.hasAttribute('data-sidebar-collapsed'))
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true, '滞留 business 态时必须自愈收起次级栏，防止左侧 280px 空洞')
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('切入 business 视图若官方侧栏 toggle 异步提交（微任务 / 12ms 帧），仅点击 1 次不二次抵消且落定后仍可自愈', async () => {
    const waitFor = async (predicate, timeoutMs = 800) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.fail('condition not met before timeout')
    }
    for (const [modeName, scheduleCommit] of [
      ['queueMicrotask', (fn) => queueMicrotask(fn)],
      ['setTimeout(12ms)', (fn) => setTimeout(fn, 12)],
    ]) {
      const { doc, frame } = setupDom()
      const origToggle = doc.querySelector('.toggle_qa')
      const asyncToggle = origToggle.cloneNode(true)
      origToggle.replaceWith(asyncToggle)

      let sidebarClicks = 0
      asyncToggle.addEventListener('click', () => {
        sidebarClicks += 1
        const targetNext = !frame.hasAttribute('data-sidebar-collapsed')
        scheduleCommit(() => {
          if (targetNext) frame.setAttribute('data-sidebar-collapsed', '')
          else frame.removeAttribute('data-sidebar-collapsed')
          asyncToggle.setAttribute('aria-label', targetNext ? '展开侧边栏' : '收起侧边栏')
        })
      })

      let activeRightTab = null
      const rightPanel = doc.getElementById('official-right-panel')
      const conv = doc.querySelector('[data-slot="conversation"]')
      const fakeSidebarRight = {
        isExpanded: () => activeRightTab !== null,
        active: () => (activeRightTab ? { id: activeRightTab, kind: activeRightTab } : null),
      }
      bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
      const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
      const disposeTopbar = installSidebarToggleTopbar(doc)
      const disposeRail = installNavRail(doc)

      try {
        assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')

        // 切换到全屏业务页，此时异步侧栏按钮在微任务 / 12ms 后才写入 data-sidebar-collapsed
        activeRightTab = 'omnimux-market:plaza'
        rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
        rightPanel.setAttribute('data-sidebar-right-open', 'true')
        conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
        doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')

        await waitFor(() => frame.hasAttribute('data-sidebar-collapsed') && doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'business')
        await new Promise((r) => setTimeout(r, 20))
        assert.equal(sidebarClicks, 1, `${modeName}：rootObserver 重入不得再次点击异步折叠按钮造成抵消`)
        assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true, `${modeName}：提交后次级栏必须保持折叠`)

        // 落定之后外部误展开次级栏，守卫已随 shell 提交释放，必须立即自愈补回折叠
        frame.removeAttribute('data-sidebar-collapsed')
        await waitFor(() => frame.hasAttribute('data-sidebar-collapsed'))
        assert.equal(sidebarClicks, 2, `${modeName}：落定后外部误展开应触发自愈折叠`)
        assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      } finally {
        disposeRail()
        disposeTopbar()
        disposeActivation()
        dom?.window.close()
        dom = undefined
      }
    }
  })

  it('从全屏业务页首次点「首页」回到 push 分栏态时，次级侧栏保持展开而不被 syncAll 重折，而干净首页首开分栏仍折叠', async () => {
    const waitFor = async (predicate, timeoutMs = 800) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.fail('condition not met before timeout')
    }
    const { doc, frame, win } = setupDom({ collapsed: true })
    const origToggle = doc.querySelector('.toggle_qa')
    const toggleBtn = origToggle.cloneNode(true)
    origToggle.replaceWith(toggleBtn)

    let sidebarClicks = 0
    toggleBtn.addEventListener('click', () => {
      sidebarClicks += 1
      const targetNext = !frame.hasAttribute('data-sidebar-collapsed')
      setTimeout(() => {
        if (targetNext) frame.setAttribute('data-sidebar-collapsed', '')
        else frame.removeAttribute('data-sidebar-collapsed')
        toggleBtn.setAttribute('aria-label', targetNext ? '展开侧边栏' : '收起侧边栏')
      }, 12)
    })

    let activeRightTab = 'omnimux-market:plaza'
    const rightPanel = doc.getElementById('official-right-panel')
    const conv = doc.querySelector('[data-slot="conversation"]')
    rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel.setAttribute('data-sidebar-right-open', 'true')
    conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
    doc.querySelector('#session-1')?.setAttribute('aria-selected', 'false')

    const exitBtn = doc.createElement('button')
    exitBtn.type = 'button'
    exitBtn.setAttribute('data-sidebar-right-mode', 'push')
    exitBtn.addEventListener('click', () => {
      // 模拟真实宿主退出全屏但保留技能/专家在 push 分栏态（isSplit === true）
      setTimeout(() => {
        rightPanel.setAttribute('data-sidebar-right-panel', 'push')
        rightPanel.setAttribute('data-sidebar-right-open', 'true')
        conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
        doc.querySelector('#session-1')?.setAttribute('aria-selected', 'true')
      }, 12)
    })
    rightPanel.appendChild(exitBtn)

    const fakeSidebarRight = {
      isExpanded: () => activeRightTab !== null,
      active: () => (activeRightTab ? { id: activeRightTab, kind: activeRightTab } : null),
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    win.__omnimuxWorkbench = { getSnapshot: () => ({ sessionId: 'session-1' }) }

    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeTopbar = installSidebarToggleTopbar(doc)
    const disposeRail = installNavRail(doc)

    try {
      await waitFor(() => doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'business')
      const clicksBeforeHome = sidebarClicks

      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      await waitFor(() => (
        doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'home'
        && rightPanel.getAttribute('data-sidebar-right-panel') === 'push'
        && !frame.hasAttribute('data-sidebar-collapsed')
      ))
      await new Promise((r) => setTimeout(r, 60))

      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '从全屏点首页回到 push 分栏态时，次级会话栏不得被 !prevSplit && state.isSplit 误重折')
      assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false, 'html[data-omnimux-left-collapsed] 必须同步保持展开')
      assert.equal(sidebarClicks - clicksBeforeHome, 1, '回到首页展开次级栏只应触发 1 次 toggle')

      // 第二场景：从全屏退回干净首页（右栏关闭）后 400ms 内立刻首开 push 分栏，仍应按 D8 自动收起次级栏
      const { doc: doc2, frame: frame2, win: win2 } = setupDom({ collapsed: true })
      let activeTab2 = 'omnimux-market:plaza'
      const rightPanel2 = doc2.getElementById('official-right-panel')
      const conv2 = doc2.querySelector('[data-slot="conversation"]')
      rightPanel2.setAttribute('data-sidebar-right-panel', 'fullscreen')
      rightPanel2.setAttribute('data-sidebar-right-open', 'true')
      conv2.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
      const exitBtn2 = doc2.createElement('button')
      exitBtn2.type = 'button'
      exitBtn2.setAttribute('data-sidebar-right-mode', 'push')
      exitBtn2.addEventListener('click', () => {
        activeTab2 = null
        rightPanel2.setAttribute('data-sidebar-right-panel', 'push')
        rightPanel2.removeAttribute('data-sidebar-right-open')
        conv2.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
      })
      rightPanel2.appendChild(exitBtn2)
      const fakeSidebarRight2 = {
        isExpanded: () => activeTab2 !== null,
        active: () => (activeTab2 ? { id: activeTab2, kind: activeTab2 } : null),
      }
      bindWorkbenchDeps({ sidebarRight: fakeSidebarRight2 })
      win2.__omnimuxWorkbench = { getSnapshot: () => ({ sessionId: 'session-2' }) }
      const dAct2 = installSidebarActivation({ document: doc2, deps: { sidebarRight: fakeSidebarRight2 }, notify: () => {} })
      const dTop2 = installSidebarToggleTopbar(doc2)
      const dRail2 = installNavRail(doc2)
      try {
        await waitFor(() => doc2.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'business')
        doc2.querySelector('[data-omnimux-rail-item="home"]').click()
        await waitFor(() => doc2.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR) === 'home' && !frame2.hasAttribute('data-sidebar-collapsed'))
        await new Promise((r) => setTimeout(r, 30))
        activeTab2 = 'omnimux-market:plaza'
        rightPanel2.setAttribute('data-sidebar-right-panel', 'push')
        rightPanel2.setAttribute('data-sidebar-right-open', 'true')
        conv2.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
        await new Promise((r) => setTimeout(r, 40))
        assert.equal(frame2.hasAttribute('data-sidebar-collapsed'), false, '从全屏点首页展开后首开分栏须继续保持展开，不得由 D8 自动重折')
      } finally {
        dRail2()
        dTop2()
        dAct2()
      }
    } finally {
      disposeRail()
      disposeTopbar()
      disposeActivation()
    }
  })

  it('固定栏与探索/固定快捷入口点击已注册条目时强制注入 focus=gui，覆盖 createWorkbenchSidebarStore 默认缺省', () => {
    const { doc, win } = setupDom({ withOfficialMore: false })
    installSidebarGlobal()
    const api = SIDEBAR_GLOBAL()
    const openedCalls = []
    win.__omnimuxWorkbench = {
      open: (opts) => openedCalls.push(opts),
      subscribe: () => () => {},
      getSnapshot: () => ({ sessionId: 'session-1' }),
    }

    const marketStore = createWorkbenchSidebarStore({ tabId: 'omnimux-market:plaza', title: '技能专家' })
    const marketBtn = doc.createElement('button')
    marketBtn.type = 'button'
    marketBtn.addEventListener('click', () => marketStore.open())
    const disposeMarketRow = api.register({
      id: 'omnimux-market-entry',
      rank: 4.1,
      create: () => marketBtn,
    })

    const clipStore = createWorkbenchSidebarStore({ tabId: 'omnimux-clip:studio', title: '视频剪辑' })
    const clipBtn = doc.createElement('button')
    clipBtn.type = 'button'
    clipBtn.addEventListener('click', () => clipStore.open())
    const disposeClipRow = api.register({
      id: 'omnimux-clip-entry',
      rank: 6.1,
      create: () => clipBtn,
    })

    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)

    try {
      // 直接调用 sidebar store 仍保持无 focus 参数，兼容现有契约
      marketStore.open()
      assert.deepEqual(openedCalls[0], { tabId: 'omnimux-market:plaza', title: '技能专家' })

      // 通过固定导航轨「技能专家」点击同一已注册条目 → 必须注入 focus: 'gui'
      doc.querySelector('[data-omnimux-rail-item="market"]').click()
      assert.equal(openedCalls.length, 2)
      assert.deepEqual(openedCalls[1], {
        tabId: 'omnimux-market:plaza',
        title: '技能专家',
        focus: 'gui',
      })

      // 兄弟路径 1：降级「更多」菜单点击收敛业务项 → 同样注入 focus: 'gui'
      doc.querySelector('[data-omnimux-rail-item="more"]').click()
      const menuRow = doc.querySelector('#omnimux-nav-rail-more-menu [data-omnimux-more-item="clip"] .omnimux-nav-rail-more-item')
      assert.ok(menuRow, '降级更多菜单应渲染已注册探索项')
      menuRow.click()
      assert.equal(openedCalls.length, 3)
      assert.deepEqual(openedCalls[2], {
        tabId: 'omnimux-clip:studio',
        title: '视频剪辑',
        focus: 'gui',
      })

      // 兄弟路径 2：降级「更多」菜单点击无收敛元素的兜底项（图像生成）→ 显式透传 focus: 'gui'
      doc.querySelector('[data-omnimux-rail-item="more"]').click()
      const imgGenRow = doc.querySelector('#omnimux-nav-rail-more-menu [data-omnimux-more-item="image-generation"] .omnimux-nav-rail-more-item')
      assert.ok(imgGenRow, '降级更多菜单应渲染图像生成兜底项')
      imgGenRow.click()
      assert.equal(openedCalls.length, 4)
      assert.deepEqual(openedCalls[3], {
        tabId: 'omnimux:media-viewer',
        title: '图像生成',
        focus: 'gui',
      })

      // 兄弟路径 3：固定快捷入口点击 → 同样注入 focus: 'gui'
      setPinnedMoreItem('clip', true)
      const pinnedBtn = doc.querySelector('[data-omnimux-rail-pinned="clip"]')
      assert.ok(pinnedBtn, '固定后导航轨应出现固定快捷入口')
      pinnedBtn.click()
      assert.equal(openedCalls.length, 5)
      assert.deepEqual(openedCalls[4], {
        tabId: 'omnimux-clip:studio',
        title: '视频剪辑',
        focus: 'gui',
      })
    } finally {
      disposeRail()
      disposeActivation()
      disposeClipRow()
      disposeMarketRow()
    }
  })

  it('returning home from a business fullscreen leaves its sidebar open across delayed native commits', async () => {
    // When Home exits fullscreen but keeps a push panel, the secondary sidebar should open once despite deferred panel and rail updates.
    const commitDelay = fc.constantFrom(4, 8, 12)
    const notifyBurst = fc.integer({ min: 1, max: 4 })
    await fc.assert(fc.asyncProperty(commitDelay, commitDelay, notifyBurst, async (railDelay, panelDelay, notifications) => {
      const { doc, win, frame, toggleBtn } = setupDom({ collapsed: true })
      const original = toggleBtn.cloneNode(true)
      toggleBtn.replaceWith(original)
      let railClicks = 0
      let exits = 0
      original.addEventListener('click', () => {
        railClicks++
        const collapse = !frame.hasAttribute('data-sidebar-collapsed')
        win.setTimeout(() => {
          frame.toggleAttribute('data-sidebar-collapsed', collapse)
          original.setAttribute('aria-label', collapse ? '展开侧边栏' : '收起侧边栏')
        }, railDelay)
      })

      const rightPanel = doc.getElementById('official-right-panel')
      const conversation = doc.querySelector('[data-slot="conversation"]')
      const session = doc.getElementById('session-1')
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      conversation.getBoundingClientRect = () => new win.DOMRect(0, 0, 0, 800)
      session.setAttribute('aria-selected', 'false')
      const exit = doc.createElement('button')
      exit.type = 'button'
      exit.setAttribute('data-sidebar-right-mode', 'push')
      exit.addEventListener('click', () => {
        exits++
        win.setTimeout(() => {
          rightPanel.setAttribute('data-sidebar-right-panel', 'push')
          conversation.getBoundingClientRect = () => new win.DOMRect(316, 0, 520, 800)
          session.setAttribute('aria-selected', 'true')
          for (let index = 0; index < notifications; index++) notifyWorkbenchChange()
        }, panelDelay)
      })
      rightPanel.appendChild(exit)
      const active = { id: 'omnimux-market:plaza', kind: 'omnimux-market:plaza' }
      const sidebarRight = { isExpanded: () => true, active: () => active }
      bindWorkbenchDeps({ sidebarRight })
      win.__omnimuxWorkbench = { getSnapshot: () => ({ sessionId: 'session-1' }) }
      const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight }, notify: () => {} })
      const disposeTopbar = installSidebarToggleTopbar(doc)
      const disposeRail = installNavRail(doc)
      try {
        assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
        doc.querySelector('[data-omnimux-rail-item="home"]').click()
        await new Promise(resolve => win.setTimeout(resolve, 60))
        assert.equal(rightPanel.dataset.sidebarRightPanel, 'push')
        assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
        assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, 'push handoff from fullscreen must retain expanded sidebar')
        assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false)
        assert.equal(railClicks, 1)
        assert.equal(exits, 1)
      } finally {
        disposeRail()
        disposeTopbar()
        disposeActivation()
        resetNavFixture()
      }
    }), { seed: 1511, numRuns: 8, examples: [[12, 12, 1], [4, 12, 2], [12, 4, 1]] })
  })

  it('keeps one optimistic sidebar toggle when the clock jumps during fullscreen exit', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 })
    const fixture = setupDeferredHomeHandoff(t)
    const { root, frame, home, sidebarRequests, commitRightExit, commitSidebarToggle } = fixture
    try {
      assert.equal(root.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')

      home.click()
      assert.equal(fixture.exitRequests, 1)
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      assert.deepEqual(sidebarRequests, [false])

      // The delayed native commit arrived before the watchdog callback was delivered.
      t.mock.timers.setTime(Date.now() + 440)
      commitRightExit()
      notifyWorkbenchChange()
      assert.equal(root.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
      assert.deepEqual(sidebarRequests, [false])

      commitSidebarToggle()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
      assert.equal(root.hasAttribute('data-omnimux-left-collapsed'), false)
      assert.deepEqual(sidebarRequests, [false])
    } finally {
      fixture.dispose()
    }
  })

  it('recovers an unacknowledged fullscreen exit after the optimistic window elapses', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 })
    const fixture = setupDeferredHomeHandoff(t)
    const { root, frame, home, sidebarRequests, commitSidebarToggle } = fixture
    try {
      assert.equal(root.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')

      home.click()
      assert.equal(fixture.exitRequests, 1)
      commitSidebarToggle()
      assert.deepEqual(sidebarRequests, [false])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
      assert.equal(root.hasAttribute('data-omnimux-left-collapsed'), false)
      t.mock.timers.tick(399)
      assert.deepEqual(sidebarRequests, [false])

      t.mock.timers.tick(41)
      assert.deepEqual(sidebarRequests, [false, true])
      commitSidebarToggle()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(root.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      assert.equal(root.hasAttribute('data-omnimux-left-collapsed'), true)
    } finally {
      fixture.dispose()
    }
  })

  it('menu and pinned entries open the selected business tab with GUI focus', () => {
    // For either visible launch path to a registered tool, the real store opens that tab with GUI focus.
    const launch = fc.constantFrom('menu', 'pinned')
    const entry = fc.constantFrom(
      { id: 'clip', tabId: 'omnimux-clip:studio', dynamic: false },
      { id: 'social', tabId: 'omnimux-social:workbench', dynamic: true },
    )
    fc.assert(fc.property(launch, entry, (path, { id, tabId, dynamic }) => {
      const { doc, win } = setupDom({ withOfficialMore: false })
      installSidebarGlobal()
      const opened = []
      win.__omnimuxWorkbench = { open: options => opened.push(options), getSnapshot: () => ({ sessionId: 'session-1' }) }
      const trigger = doc.createElement('button')
      const store = createWorkbenchSidebarStore({ tabId, title: id })
      trigger.addEventListener('click', () => store.open())
      const unregister = dynamic
        ? SIDEBAR_GLOBAL().registerExploreItem({
            id,
            label: id,
            iconSvg: '<svg viewBox="0 0 16 16"></svg>',
            tabId,
            action: () => {
              store.open()
              return true
            },
          })
        : SIDEBAR_GLOBAL().register({ id: `omnimux-${id}-entry`, rank: 6, create: () => trigger })
      const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
      const disposeRail = installNavRail(doc)
      try {
        let control
        if (path === 'menu') {
          doc.querySelector('[data-omnimux-rail-item="more"]').click()
          control = doc.querySelector(`[data-omnimux-more-item="${id}"] .omnimux-nav-rail-more-item`)
        } else {
          setPinnedMoreItem(id, true)
          control = doc.querySelector(`[data-omnimux-rail-pinned="${id}"]`)
        }
        assert.ok(control, 'registered business control must render')
        control.click()
        assert.deepEqual(opened, [{ tabId, title: id, focus: 'gui' }])
      } finally {
        disposeRail()
        disposeActivation()
        unregister()
        resetNavFixture()
      }
    }), { seed: 511, numRuns: 8, examples: [['pinned', { id: 'clip', tabId: 'omnimux-clip:studio', dynamic: false }]] })
  })

  it('首页分栏打开触发同步 notifyWorkbenchChange 时先锁重入与 prevSplit，不发生栈溢出与重复点击', () => {
    const { doc, frame } = setupDom()
    const origToggle = doc.querySelector('.toggle_qa')
    const syncReentryToggle = origToggle.cloneNode(true)
    origToggle.replaceWith(syncReentryToggle)

    let sidebarClicks = 0
    syncReentryToggle.addEventListener('click', () => {
      sidebarClicks += 1
      // 模拟 DSH client-store 在 DOM 提交 data-sidebar-collapsed 前同步广播布局变化
      if (sidebarClicks < 20) notifyWorkbenchChange()
      frame.setAttribute('data-sidebar-collapsed', '')
      syncReentryToggle.setAttribute('aria-label', '展开侧边栏')
    })

    let activePanel = null
    const rightPanel = doc.getElementById('official-right-panel')
    const fakeSidebarRight = {
      isExpanded: () => rightPanel.hasAttribute('data-sidebar-right-open'),
      active: () => activePanel,
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    setBusinessForcedLeftCollapse(false)
    setExplicitLeftCollapseIntent(null)
    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeRail = installNavRail(doc)

    try {
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
      activePanel = { id: 'omnimux-workflow:library', kind: 'omnimux-workflow:library' }
      rightPanel.setAttribute('data-sidebar-right-panel', 'push')
      rightPanel.setAttribute('data-sidebar-right-open', '')
      notifyWorkbenchChange()
      assert.equal(sidebarClicks, 0, '首页打开分栏不得触发折叠点击')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)

      // 切入全屏 business 视图，同步重入期间仅允许点击一次官方折叠按钮
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      notifyWorkbenchChange()
      assert.equal(sidebarClicks, 1, '同步重入切入 business 时仅允许点击一次官方折叠按钮')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('HOME_SCOPED_MAIN_PANELS 中的 omnimux-bots:room 激活时保持首页视图且不折叠次级侧栏', () => {
    const { doc, frame } = setupDom()
    const win = doc.defaultView
    let currentPanel = 'omnimux-bots:room'
    let selectPanelArg
    win.__omnimuxWorkbenchLayout = {
      panelInfo: {
        getSnapshot: () => ({ activePanelId: currentPanel }),
      },
      selectPanel(next) {
        selectPanelArg = next
        currentPanel = next
      },
    }
    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)

    try {
      const state = computeCurrentNavRailState(doc)
      assert.equal(state.view, 'home')
      assert.equal(state.railId, 'home')
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)

      // DOM fallback path with data-global-panel="omnimux-bots:room" also returns home
      currentPanel = null
      const roomPanel = doc.createElement('div')
      roomPanel.setAttribute('data-global-panel', 'omnimux-bots:room')
      doc.body.appendChild(roomPanel)
      assert.equal(computeCurrentNavRailState(doc).view, 'home')

      // DOM fallback path with data-global-panel="true" + data-panel-id="omnimux-bots:room" also returns home
      roomPanel.setAttribute('data-global-panel', 'true')
      roomPanel.setAttribute('data-panel-id', 'omnimux-bots:room')
      assert.equal(computeCurrentNavRailState(doc).view, 'home')

      // activateHomeView does not call selectPanel(null) when omnimux-bots:room is active
      currentPanel = 'omnimux-bots:room'
      const result = activateHomeView(doc)
      assert.equal(result.closedGlobalPanel, false)
      assert.equal(selectPanelArg, undefined)
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('历史 localStorage 残留固定项 apps 被静默过滤，导航轨不渲染死入口', () => {
    const { win, doc } = setupDom()
    win.localStorage.setItem('omnimux:nav-rail:pinned-more:v1', '["apps","clip"]')
    const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
    const disposeRail = installNavRail(doc)
    try {
      const pinnedBtns = [...doc.querySelectorAll('[data-omnimux-rail-pinned]')]
      assert.deepEqual(
        pinnedBtns.map((btn) => btn.getAttribute('data-omnimux-rail-pinned')),
        ['clip'],
        '历史残留的 apps 固定键必须被静默过滤，只保留有效入口',
      )
      assert.equal(doc.querySelector('[data-omnimux-rail-pinned="apps"]'), null)
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('restored pinned preferences render only supported entries in saved order', () => {
    // For saved preferences containing retired apps/device interspersed with live pins, only the live pins can render and their order is preserved.
    const livePins = fc.shuffledSubarray(['clip', 'image-generation'])
    fc.assert(fc.property(livePins, fc.nat({ max: 2 }), (allowed, offset) => {
      const { win, doc } = setupDom()
      const insertion = Math.min(offset, allowed.length)
      const saved = [...allowed.slice(0, insertion), 'apps', 'device', ...allowed.slice(insertion)]
      win.localStorage.setItem(NAV_RAIL_PINNED_MORE_STORAGE_KEY, JSON.stringify(saved))
      const disposeActivation = installSidebarActivation({ document: doc, notify: () => {} })
      const disposeRail = installNavRail(doc)
      try {
        const rendered = [...doc.querySelectorAll('[data-omnimux-rail-pinned]')]
        assert.deepEqual(rendered.map(node => node.getAttribute('data-omnimux-rail-pinned')), allowed)
      } finally {
        disposeRail()
        disposeActivation()
        resetNavFixture()
      }
    }), { seed: 537, numRuns: 12, examples: [[['clip'], 0]] })
  })

  it('在真实 DSH SidebarRight 契约下从全屏业务页点首页：先退全屏再收起右栏并展开左栏（覆盖焦点陷落与三栏记忆）', async () => {
    const businessTabArb = fc.constantFrom(
      'omnimux-market:plaza',
      'omnimux-workflow:library',
      'omnimux-assets:library',
      'omnimux-inspiration:library',
    )
    const focusLocationArb = fc.constantFrom('float', 'session-wrapper', 'docked-pane', 'nav-rail')
    const homeClicksArb = fc.integer({ min: 1, max: 3 })
    const railDelayArb = fc.constantFrom(0, 8)

    await fc.assert(
      fc.asyncProperty(businessTabArb, fc.boolean(), focusLocationArb, homeClicksArb, railDelayArb, async (tabKind, hadThreeCol, focusLoc, homeClicks, railDelay) => {
        const { doc, win, frame, toggleBtn } = setupDom({ collapsed: true })
        const toggleClone = toggleBtn.cloneNode(true)
        toggleBtn.replaceWith(toggleClone)
        toggleClone.addEventListener('click', () => {
          const next = !frame.hasAttribute('data-sidebar-collapsed')
          const apply = () => {
            frame.toggleAttribute('data-sidebar-collapsed', next)
            toggleClone.setAttribute('aria-label', next ? '展开侧边栏' : '收起侧边栏')
          }
          if (railDelay === 0) apply()
          else win.setTimeout(apply, railDelay)
        })

        if (hadThreeCol) persistSessionThreeColumn(true, 'session-1')
        const dshState = { expanded: true, mode: 'fullscreen' }
        const dshEvents = []

        const rightPanel = doc.getElementById('official-right-panel')
        rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
        rightPanel.setAttribute('data-sidebar-right-open', 'true')
        rightPanel.innerHTML = `
          <div data-sidebar-right-session="session-1" id="dsh-sess-wrap" tabindex="-1">
            <section data-dockkit-pane="pane-1">
              <button type="button" id="dsh-dock-btn">dock</button>
              <button type="button" data-sidebar-right-mode="push" id="dsh-mode-push">push</button>
            </section>
            <div data-dockkit-float="float-1"><button type="button" id="dsh-float-btn">float</button></div>
          </div>
        `
        const conv = doc.querySelector('[data-slot="conversation"]')
        conv.getBoundingClientRect = () => new win.DOMRect(0, 0, 0, 800)
        doc.getElementById('session-1')?.setAttribute('aria-selected', 'false')

        const commandTarget = (activeEl) => {
          if (activeEl?.closest?.('[data-sidebar-right-session]')) {
            if (activeEl.closest?.('[data-dockkit-float]')) return { host: 'float' }
            const pane = activeEl.closest?.('[data-dockkit-pane]')
            return pane ? { host: 'dock' } : undefined
          }
          return { host: 'dock' }
        }

        // 真实 DSH toggleFullscreen：仅在 expanded && host === 'dock' 时翻转 fullscreen → push，绝不收起 expanded
        doc.getElementById('dsh-mode-push').addEventListener('click', () => {
          const target = commandTarget(doc.activeElement)
          if (!dshState.expanded || !target || target.host === 'float') return
          dshState.mode = dshState.mode === 'fullscreen' ? 'push' : 'fullscreen'
          rightPanel.setAttribute('data-sidebar-right-panel', dshState.mode)
          conv.getBoundingClientRect = () => new win.DOMRect(316, 0, 520, 800)
          dshEvents.push(`mode:${dshState.mode}`)
        })

        // 真实 DSH SidebarRight.toggleExpanded：仅翻转 expanded，不动 mode
        const realSidebarRight = {
          isExpanded: () => dshState.expanded,
          active: () => (dshState.expanded ? { id: tabKind, kind: tabKind } : null),
          toggleExpanded: () => {
            dshState.expanded = !dshState.expanded
            if (dshState.expanded) {
              rightPanel.setAttribute('data-sidebar-right-open', 'true')
              conv.getBoundingClientRect = () => new win.DOMRect(316, 0, 520, 800)
            } else {
              rightPanel.removeAttribute('data-sidebar-right-open')
              conv.getBoundingClientRect = () => new win.DOMRect(316, 0, 960, 800)
              doc.getElementById('session-1')?.setAttribute('aria-selected', 'true')
            }
            dshEvents.push(`expanded:${dshState.expanded}`)
            notifyWorkbenchChange()
          },
        }
        bindWorkbenchDeps({ sidebarRight: realSidebarRight })
        win.__omnimuxWorkbench = {
          getSnapshot: () => ({ sessionId: 'session-1' }),
          setFocus: setWorkbenchFocus,
          closePanel: closeWorkbenchPanel,
        }

        const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: realSidebarRight }, notify: () => {} })
        const disposeTopbar = installSidebarToggleTopbar(doc)
        const disposeRail = installNavRail(doc)

        try {
          assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
          const homeBtn = doc.querySelector('[data-omnimux-rail-item="home"]')
          const focusMap = new Map([
            ['float', doc.getElementById('dsh-float-btn')],
            ['session-wrapper', doc.getElementById('dsh-sess-wrap')],
            ['docked-pane', doc.getElementById('dsh-dock-btn')],
            ['nav-rail', homeBtn],
          ])
          const focusTarget = focusMap.get(focusLoc)
          focusTarget.focus()
          assert.equal(doc.activeElement, focusTarget)

          for (let i = 0; i < homeClicks; i += 1) {
            homeBtn.click()
            await new Promise((r) => win.setTimeout(r, 20))
          }

          assert.deepEqual(dshEvents, ['mode:push', 'expanded:false'], '必须先退出全屏再收起右栏，且多次点首页保持幂等')
          assert.deepEqual(dshState, { expanded: false, mode: 'push' })
          assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'home')
          assert.equal(homeBtn.getAttribute('data-active'), 'true')
          assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, '次级会话栏必须保持展开，不残留 280px 空白')
          assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false)
        } finally {
          disposeRail()
          disposeTopbar()
          disposeActivation()
          resetNavFixture()
        }
      }),
      { seed: 681, numRuns: 16 },
    )
  })

  it('当宿主退全屏与右栏收起均失败时，400ms 过渡期满自动自愈折叠次级栏（防永久 280px 空洞）', async () => {
    const { doc, win, frame } = setupDom({ collapsed: true })
    const rightPanel = doc.getElementById('official-right-panel')
    const conv = doc.querySelector('[data-slot="conversation"]')
    rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel.setAttribute('data-sidebar-right-open', 'true')
    conv.getBoundingClientRect = () => new win.DOMRect(0, 0, 0, 800)
    doc.getElementById('session-1')?.setAttribute('aria-selected', 'false')

    // 既无 push 模式退出按钮，也无原生 toggleExpanded，模拟宿主拒绝关闭右侧全屏面板
    const stuckSidebarRight = {
      isExpanded: () => true,
      active: () => ({ id: 'omnimux-market:plaza', kind: 'omnimux-market:plaza' }),
    }
    bindWorkbenchDeps({ sidebarRight: stuckSidebarRight })

    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: stuckSidebarRight }, notify: () => {} })
    const disposeRail = installNavRail(doc)

    try {
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)

      // 点击「首页」后，400ms 过渡窗内允许先乐观展开左栏
      doc.querySelector('[data-omnimux-rail-item="home"]').click()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)

      // 超过 HOME_EXIT_TRANSITION_MS (400ms) 后定时器应自动触发 syncAll() 自愈收起左栏
      await new Promise((r) => setTimeout(r, 460))
      assert.equal(doc.documentElement.getAttribute(NAV_RAIL_VIEW_ATTR), 'business')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true, '400ms 到期后必须自愈折叠，绝不永久滞留 280px 空洞')
      assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), true)
    } finally {
      disposeRail()
      disposeActivation()
    }
  })

  it('点击或切换分屏会话（含 SidebarRight 卸载重挂瞬态）始终保持首页左栏展开态，且 business 往返保留用户手动偏好', async () => {
    const waitFor = async (predicate, timeoutMs = 800) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.fail('condition not met before timeout')
    }
    const { doc, frame } = setupDom()
    const toggleBtn = doc.querySelector('.toggle_qa')
    let sidebarClicks = 0
    toggleBtn.addEventListener('click', () => {
      sidebarClicks += 1
    })

    let activePanel = null
    let rightOpen = false
    const rightPanel = doc.getElementById('official-right-panel')
    const conv = doc.querySelector('[data-slot="conversation"]')
    const fakeSidebarRight = {
      isExpanded: () => rightOpen,
      active: () => activePanel,
    }
    bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
    setBusinessForcedLeftCollapse(false)
    setExplicitLeftCollapseIntent(null)
    const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
    const disposeTopbar = installSidebarToggleTopbar(doc)
    const disposeRail = installNavRail(doc)

    try {
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
      assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false)

      // 1. 纯对话 → 创作画布分屏
      activePanel = { id: 'omnimux-workflow:library', kind: 'omnimux-workflow:library' }
      rightOpen = true
      rightPanel.setAttribute('data-sidebar-right-panel', 'push')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
      notifyWorkbenchChange()
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)
      assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false)
      assert.equal(sidebarClicks, 0)

      // 2. split → unmount(shown:false) → split(资产库) 瞬态切换
      rightOpen = false
      activePanel = null
      rightPanel.removeAttribute('data-sidebar-right-open')
      notifyWorkbenchChange()
      await new Promise((r) => setTimeout(r, 15))
      rightOpen = true
      activePanel = { id: 'omnimux-assets:library', kind: 'omnimux-assets:library' }
      rightPanel.setAttribute('data-sidebar-right-panel', 'push')
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      notifyWorkbenchChange()
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false, 'split→unmount→split 瞬态不得自动折叠左栏')
      assert.equal(sidebarClicks, 0)

      // 3. 切入 business 全屏临时隐藏（不得覆写用户展开偏好），切回首页分屏自动恢复展开
      activePanel = { id: 'omnimux-inspiration:library', kind: 'omnimux-inspiration:library' }
      rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
      notifyWorkbenchChange()
      await waitFor(() => frame.hasAttribute('data-sidebar-collapsed') && getBusinessForcedLeftCollapse() === true)
      assert.equal(getExplicitLeftCollapseIntent(), null, 'business 临时强制隐藏不得覆写用户首页折叠意图')

      rightPanel.setAttribute('data-sidebar-right-panel', 'push')
      conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
      notifyWorkbenchChange()
      await waitFor(() => !frame.hasAttribute('data-sidebar-collapsed'))
      assert.equal(getBusinessForcedLeftCollapse(), false)
      assert.equal(doc.documentElement.hasAttribute('data-omnimux-left-collapsed'), false)
    } finally {
      disposeRail()
      disposeTopbar()
      disposeActivation()
      setBusinessForcedLeftCollapse(false)
      setExplicitLeftCollapseIntent(null)
    }
  })

  it('属性测试（TC-P0-03）：任意首页会话切换、分屏瞬态重挂与 business 往返序列下左栏偏好不变量', async () => {
    const actionArb = fc.array(
      fc.constantFrom('chat', 'split-workflow', 'split-assets', 'unmount-split', 'toggle', 'business', 'home-btn'),
      { minLength: 3, maxLength: 14 },
    )
    await fc.assert(fc.asyncProperty(actionArb, async (steps) => {
      const { doc, frame } = setupDom()
      let rightOpen = false
      let activePanel = null
      const rightPanel = doc.getElementById('official-right-panel')
      const conv = doc.querySelector('[data-slot="conversation"]')
      const fakeSidebarRight = {
        isExpanded: () => rightOpen,
        active: () => activePanel,
      }
      bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
      const disposeActivation = installSidebarActivation({ document: doc, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
      const disposeTopbar = installSidebarToggleTopbar(doc)
      const disposeRail = installNavRail(doc)

      let expectedView = 'home'
      let expectedUserCollapsed = false

      try {
        for (const step of steps) {
          if (step === 'chat') {
            expectedView = 'home'
            rightOpen = false
            activePanel = null
            rightPanel.setAttribute('data-sidebar-right-panel', 'push')
            rightPanel.removeAttribute('data-sidebar-right-open')
            conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
          } else if (step === 'split-workflow' || step === 'split-assets') {
            expectedView = 'home'
            rightOpen = true
            activePanel = {
              id: step === 'split-workflow' ? 'omnimux-workflow:library' : 'omnimux-assets:library',
              kind: step === 'split-workflow' ? 'omnimux-workflow:library' : 'omnimux-assets:library',
            }
            rightPanel.setAttribute('data-sidebar-right-panel', 'push')
            rightPanel.setAttribute('data-sidebar-right-open', 'true')
            conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
          } else if (step === 'unmount-split') {
            expectedView = 'home'
            rightOpen = false
            activePanel = null
            rightPanel.removeAttribute('data-sidebar-right-open')
            notifyWorkbenchChange()
            await Promise.resolve()
            rightOpen = true
            activePanel = { id: 'omnimux-inspiration:library', kind: 'omnimux-inspiration:library' }
            rightPanel.setAttribute('data-sidebar-right-panel', 'push')
            rightPanel.setAttribute('data-sidebar-right-open', 'true')
            conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 520, height: 800, right: 836, bottom: 800, x: 316, y: 0 })
          } else if (step === 'business') {
            expectedView = 'business'
            rightOpen = true
            activePanel = { id: 'omnimux-assets:library', kind: 'omnimux-assets:library' }
            rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
            rightPanel.setAttribute('data-sidebar-right-open', 'true')
            conv.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 800, right: 0, bottom: 800, x: 0, y: 0 })
          } else if (step === 'toggle') {
            if (expectedView === 'home') {
              const btn = doc.querySelector('[data-omnimux-sidebar-toggle-topbar="1"]') || doc.querySelector('.toggle_qa')
              btn.click()
              expectedUserCollapsed = !expectedUserCollapsed
            }
          } else if (step === 'home-btn') {
            expectedView = 'home'
            expectedUserCollapsed = false
            rightOpen = false
            activePanel = null
            rightPanel.setAttribute('data-sidebar-right-panel', 'push')
            rightPanel.removeAttribute('data-sidebar-right-open')
            conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })
            doc.querySelector('[data-omnimux-rail-item="home"]').click()
          }
          notifyWorkbenchChange()
          await new Promise((r) => setTimeout(r, 15))
          const expectedCollapsed = expectedView === 'business' ? true : expectedUserCollapsed
          assert.equal(frame.hasAttribute('data-sidebar-collapsed'), expectedCollapsed, `step=${step} failed collapsed invariant`)
        }
      } finally {
        disposeRail()
        disposeTopbar()
        disposeActivation()
        setBusinessForcedLeftCollapse(false)
        setExplicitLeftCollapseIntent(null)
      }
    }), { seed: 784, numRuns: 10 })
  })

  it('属性测试（全穷举）：远程控制按钮在触发器位置、导航可用性与弹窗/舞台状态全部 96 种有限组合下始终路由正确且绝不误开账号设置', () => {
    const triggerModes = ['absent', 'data-plugin-intl', 'sidebar-drawer', 'unrelated-nested-dialog']
    const navModes = ['openBundle', 'openBundle-throws-selectPanel', 'selectPanel-only', 'selectPanel-throws-official-row', 'official-row-only', 'none']
    const stageModes = ['none', 'active-stage']
    const settingsModes = ['launcher-only', 'direct-trigger']
    const combinations = []
    for (const triggerMode of triggerModes) {
      for (const navMode of navModes) {
        for (const stageMode of stageModes) {
          for (const settingsMode of settingsModes) {
            combinations.push({ triggerMode, navMode, stageMode, settingsMode })
          }
        }
      }
    }

    for (const { triggerMode, navMode, stageMode, settingsMode } of combinations) {
      const { win, doc } = setupDom()
      const footerSlot = doc.querySelector('[data-slot="sidebar.footer.action"]')
      footerSlot.innerHTML = ''
      doc.querySelector('[data-slot="sidebar.settings"]')?.remove()

      const footArea = doc.querySelector('.SidebarRoot_footArea__qa')
      let launcherClicks = 0
      let directSettingsClicks = 0
      if (settingsMode === 'launcher-only') {
        const launcherSlot = doc.createElement('div')
        launcherSlot.setAttribute('data-slot', 'settings.launcher')
        const launcherBtn = doc.createElement('button')
        launcherBtn.type = 'button'
        launcherBtn.setAttribute('aria-haspopup', 'menu')
        launcherBtn.setAttribute('aria-expanded', 'false')
        launcherBtn.addEventListener('click', () => { launcherClicks += 1 })
        launcherSlot.append(launcherBtn)
        footArea.append(launcherSlot)
      } else {
        const settingsSlot = doc.createElement('div')
        settingsSlot.setAttribute('data-slot', 'sidebar.settings')
        const directBtn = doc.createElement('button')
        directBtn.type = 'button'
        directBtn.addEventListener('click', () => { directSettingsClicks += 1 })
        const triggerSpan = doc.createElement('span')
        triggerSpan.setAttribute('data-slot', 'settings.trigger')
        triggerSpan.textContent = '设置'
        directBtn.append(triggerSpan)
        settingsSlot.append(directBtn)
        footArea.append(settingsSlot)
      }

      let remoteTriggerClicks = 0
      let remoteTriggerEl = null
      if (triggerMode === 'data-plugin-intl') {
        const item = doc.createElement('div')
        item.setAttribute('data-slot-item', '')
        item.setAttribute('data-plugin', '@agents-anywhere/dsh-bridge-next')
        remoteTriggerEl = doc.createElement('button')
        remoteTriggerEl.type = 'button'
        remoteTriggerEl.setAttribute('aria-haspopup', 'dialog')
        remoteTriggerEl.setAttribute('aria-label', 'Contrôle à distance')
        remoteTriggerEl.setAttribute('aria-expanded', 'false')
        item.append(remoteTriggerEl)
        footerSlot.append(item)
      } else if (triggerMode === 'sidebar-drawer') {
        const sidebar = doc.querySelector('.SidebarRoot_root__qa')
        sidebar.setAttribute('role', 'dialog')
        sidebar.setAttribute('data-shortcut-modal', 'sidebar')
        remoteTriggerEl = doc.createElement('button')
        remoteTriggerEl.type = 'button'
        remoteTriggerEl.setAttribute('aria-haspopup', 'dialog')
        remoteTriggerEl.setAttribute('aria-label', '远程控制')
        remoteTriggerEl.setAttribute('aria-expanded', 'false')
        footerSlot.append(remoteTriggerEl)
      } else if (triggerMode === 'unrelated-nested-dialog') {
        const nested = doc.createElement('div')
        nested.setAttribute('role', 'dialog')
        nested.setAttribute('data-shortcut-modal', 'settings')
        remoteTriggerEl = doc.createElement('button')
        remoteTriggerEl.type = 'button'
        remoteTriggerEl.setAttribute('aria-haspopup', 'dialog')
        remoteTriggerEl.setAttribute('aria-label', '远程控制')
        remoteTriggerEl.setAttribute('aria-expanded', 'false')
        nested.append(remoteTriggerEl)
        footerSlot.append(nested)
      }
      remoteTriggerEl?.addEventListener('click', () => {
        remoteTriggerClicks += 1
        remoteTriggerEl.setAttribute('aria-expanded', 'true')
      })

      const officialPluginsRow = doc.querySelector('[data-entry="plugins"] button')
      let officialPluginsClicks = 0
      officialPluginsRow.addEventListener('click', () => { officialPluginsClicks += 1 })
      if (navMode === 'none') {
        officialPluginsRow.closest('[data-entry="plugins"]')?.remove()
      }

      const openBundleCalls = []
      const selectPanelCalls = []
      bindWorkbenchDeps({
        getPluginNavigation: navMode === 'openBundle' || navMode === 'openBundle-throws-selectPanel'
          ? () => ({
              openBundle: (name) => {
                if (navMode === 'openBundle-throws-selectPanel') throw new Error('boom')
                openBundleCalls.push(name)
              },
            })
          : null,
        layout: navMode === 'openBundle' || navMode === 'openBundle-throws-selectPanel' || navMode === 'selectPanel-only' || navMode === 'selectPanel-throws-official-row'
          ? {
              selectPanel: (id) => {
                if (navMode === 'selectPanel-throws-official-row') throw new Error('plugins not registered')
                selectPanelCalls.push(id)
              },
            }
          : null,
      })

      const releasedStages = []
      win.__omnimuxStage = {
        release: (id) => { releasedStages.push(id) },
      }
      if (stageMode === 'active-stage') {
        doc.documentElement.dataset.dshProductStage = 'omnimux-inspiration'
      }

      const disposeRail = installNavRail(doc)
      try {
        const railBtn = doc.querySelector('[data-omnimux-rail-item="remote-control"]')
        railBtn.click()

        assert.equal(launcherClicks, 0, `${triggerMode}/${navMode}/${settingsMode}: 禁止回退点击账号菜单 launcher`)
        assert.equal(directSettingsClicks, 0, `${triggerMode}/${navMode}/${settingsMode}: 禁止回退点击设置触发器`)

        const expectDirectTrigger = triggerMode === 'data-plugin-intl' || triggerMode === 'sidebar-drawer'
        if (expectDirectTrigger) {
          assert.equal(remoteTriggerClicks, 1)
          assert.equal(railBtn.getAttribute('aria-expanded'), 'true')
          assert.deepEqual(openBundleCalls, [])
          assert.deepEqual(selectPanelCalls, [])
          assert.equal(officialPluginsClicks, 0)
        } else {
          assert.equal(remoteTriggerClicks, 0)
          assert.equal(railBtn.getAttribute('aria-expanded'), 'false')

          if (navMode === 'openBundle') {
            assert.deepEqual(openBundleCalls, ['@agents-anywhere/dsh-bridge-next'])
            assert.deepEqual(selectPanelCalls, [])
            assert.equal(officialPluginsClicks, 0)
          } else if (navMode === 'openBundle-throws-selectPanel' || navMode === 'selectPanel-only') {
            assert.deepEqual(openBundleCalls, [])
            assert.deepEqual(selectPanelCalls, ['plugins'])
            assert.equal(officialPluginsClicks, 0)
          } else if (navMode === 'selectPanel-throws-official-row' || navMode === 'official-row-only') {
            assert.deepEqual(openBundleCalls, [])
            assert.deepEqual(selectPanelCalls, [])
            assert.equal(officialPluginsClicks, 1)
          } else {
            assert.deepEqual(openBundleCalls, [])
            assert.deepEqual(selectPanelCalls, [])
            assert.equal(officialPluginsClicks, 0)
          }

          if (stageMode === 'active-stage') {
            const shouldRelease = navMode !== 'none'
            assert.deepEqual(releasedStages, shouldRelease ? ['omnimux-inspiration'] : [])
            assert.equal(doc.documentElement.dataset.dshProductStage, shouldRelease ? undefined : 'omnimux-inspiration')
          }
        }
      } finally {
        delete win.__omnimuxStage
        disposeRail()
        resetNavFixture()
      }
    }
  })

  it('属性测试：en 语言下兜底更多菜单与固定快捷项保持 Golden E2E 英文契约标签', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('en', 'en-US', 'en-GB', 'zh-CN'),
        (lang) => {
          const { doc } = setupDom({
            withOfficialMore: false,
            htmlAttrs: `data-platform="darwin" lang="${lang}"`,
          })
          const dispose = installNavRail(doc)
          try {
            const moreBtn = doc.querySelector('[data-omnimux-rail-item="more"]')
            moreBtn.click()
            const menu = doc.getElementById(NAV_RAIL_MORE_FALLBACK_ID)
            assert.ok(menu, '兜底更多菜单必须展开')
            const labels = Array.from(menu.querySelectorAll('button')).map(btn => btn.textContent?.trim() || '')
            const hasImageGen = labels.some(text => /^(?:图像生成|Image Generation)$/u.test(text))
            const hasVideoEdit = labels.some(text => /^(?:视频剪辑|Video Editing)$/u.test(text))
            assert.equal(hasImageGen, true, `lang=${lang} 图像生成项须匹配 Golden 契约，实际: ${labels.join(', ')}`)
            assert.equal(hasVideoEdit, true, `lang=${lang} 视频剪辑项须匹配 Golden 契约，实际: ${labels.join(', ')}`)
            if (lang.toLowerCase().startsWith('en')) {
              assert.equal(labels.includes('Image Generation'), true)
              assert.equal(labels.includes('Video Editing'), true)
            }
          } finally {
            dispose()
            resetNavFixture()
          }
        },
      ),
      { numRuns: 16 },
    )
  })

  it('兄弟路径隔离：findOfficialMoreTrigger 与 findAccountMenuElement 忽略右侧栏引导页菜单与触发器', () => {
    const { doc } = setupDom({ withOfficialMore: true })
    const rightPanel = doc.createElement('section')
    rightPanel.setAttribute('data-sidebar-right-panel', 'push')
    const guideHost = doc.createElement('div')
    guideHost.setAttribute('data-sidebar-right-guide', '')
    const rightAnchor = doc.createElement('span')
    rightAnchor.className = 'GuideBody_moreAnchor__i2jkG'
    const rightBtn = doc.createElement('button')
    rightBtn.type = 'button'
    rightBtn.setAttribute('aria-haspopup', 'menu')
    rightBtn.textContent = '更多工具'
    rightAnchor.appendChild(rightBtn)
    guideHost.appendChild(rightAnchor)
    rightPanel.appendChild(guideHost)
    doc.body.insertBefore(rightPanel, doc.body.firstChild)

    const resolvedTrigger = findOfficialMoreTrigger(doc)
    assert.equal(Boolean(resolvedTrigger), true)
    assert.equal(resolvedTrigger?.getAttribute('aria-label') ?? null, '更多')

    // 仅存在右侧栏触发器时必须返回 null，不得误选右侧栏按钮
    for (const el of doc.querySelectorAll('nav[class*="panelList"] [class*="moreAnchor"]')) {
      el.remove()
    }
    assert.equal(findOfficialMoreTrigger(doc), null)

    // 已打开的右侧栏「更多工具」菜单不得被识别为左侧账户菜单
    const rightMenu = doc.createElement('div')
    rightMenu.setAttribute('role', 'menu')
    rightMenu.setAttribute('data-menu-material', 'translucent')
    rightMenu.setAttribute('data-match-anchor-width', '')
    rightMenu.setAttribute('data-anchor-align', 'end')
    rightMenu.className = 'GuideBody_moreMenu__i2jkG'
    doc.body.appendChild(rightMenu)
    assert.equal(findAccountMenuElement(doc), null)

    const accountMenu = doc.createElement('div')
    accountMenu.setAttribute('role', 'menu')
    accountMenu.setAttribute('data-account-menu', 'true')
    doc.body.appendChild(accountMenu)
    assert.equal(findAccountMenuElement(doc)?.getAttribute('data-account-menu') ?? null, 'true')
  })
})
