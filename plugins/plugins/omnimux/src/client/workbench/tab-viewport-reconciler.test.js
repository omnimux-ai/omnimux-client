/**
 * 页面级视窗模式调和器单元测试（Issue #2516）。
 *
 * 1. 未记录偏好的页签已是全屏：不得拆回三栏（图 1）
 * 2. 用户亲手切分栏：写入 explicit + 会话三栏钥匙
 * 3. 同会话内部换页签：锁当前布局
 * 4. 面板收起：静默
 * 5. 生命周期
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { WORKBENCH_FOCUS } from './focus-state.js'
import {
  createTabViewportReconciler,
  installTabViewportReconciler,
  resolveCurrentTabId,
} from './tab-viewport-reconciler.js'
import { bindWorkbenchDeps, resetWorkbenchHostAdapter } from './host-adapter.js'
import { enterHostRightSidebarFullscreen, resetHostFullscreenGuardForTests } from './host-fullscreen.js'
import { ensureConversationVisible } from './ensure-conversation-visible.js'
import { setWorkbenchFocus } from './split-layout.js'
import { resetConversationCollapseForTests } from '../conversation-collapse.js'

let dom
const previousWindow = globalThis.window
const previousDocument = globalThis.document

afterEach(() => {
  resetHostFullscreenGuardForTests(dom?.window.document)
  resetWorkbenchHostAdapter()
  resetConversationCollapseForTests()
  dom?.window.close()
  dom = undefined
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
  if (previousDocument === undefined) delete globalThis.document
  else globalThis.document = previousDocument
})

function setupDom(body = '') {
  dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`)
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  return dom.window.document
}

const OPEN_PANEL = '<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="fullscreen" id="enter"></button></div>'
const FULLSCREEN_PANEL = '<div data-sidebar-right-panel="fullscreen" data-sidebar-right-open></div>'

function harness(doc, initial) {
  const state = { tab: initial.tab, isFs: initial.isFs }
  const enters = []
  const exits = []
  const storage = {}
  const threeColumn = {}
  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    getSessionId: () => 'sess-1',
    getTabId: () => state.tab,
    getFocusRecord: (sess, tab) => storage[tab] || { mode: WORKBENCH_FOCUS.gui, explicit: false },
    persistFocus: (sess, tab, patch) => {
      storage[tab] = { ...(storage[tab] || { mode: WORKBENCH_FOCUS.gui, explicit: false }), ...patch }
    },
    persistSessionThreeColumn: (val) => { threeColumn.val = val },
    isFullscreen: () => state.isFs,
    enterFullscreen: () => {
      enters.push(state.tab)
      state.isFs = true
    },
    exitFullscreen: () => {
      exits.push(state.tab)
      state.isFs = false
    },
  })
  return { state, enters, exits, storage, threeColumn, reconciler }
}

test('resolveCurrentTabId prioritizes sidebarRight active record, then snapshot, then DOM', () => {
  const doc = setupDom('<div role="tab" aria-selected="true" data-dockkit-tab="dom-tab"></div>')
  assert.equal(resolveCurrentTabId(doc, null), 'dom-tab')
  const mockSidebar = { active: () => ({ kind: 'omnimux-assets:library' }) }
  assert.equal(resolveCurrentTabId(doc, mockSidebar), 'omnimux-assets:library')
})

test('AC-1 未记录偏好的页签已是全屏：不得拆回三栏（图 1）', () => {
  const doc = setupDom(FULLSCREEN_PANEL)
  doc.documentElement.setAttribute('data-omnimux-conversation-collapsed', '')
  const { exits, state, reconciler } = harness(doc, { tab: 'omnimux-assets:library', isFs: true })

  reconciler.sync()

  assert.deepEqual(exits, [], '默认全屏不得被调和器拆掉')
  assert.equal(state.isFs, true)
  assert.equal(doc.documentElement.hasAttribute('data-omnimux-conversation-collapsed'), true)
})

test('AC-2 未记录偏好的页签处于分栏：调和器不自动进全屏（进全屏由打开序列负责）', () => {
  const doc = setupDom(OPEN_PANEL)
  const { enters, exits, reconciler } = harness(doc, { tab: 'omnimux-assets:library', isFs: false })

  reconciler.sync()

  assert.deepEqual(enters, [])
  assert.deepEqual(exits, [])
})

test('AC-3 用户在同一页签切到分栏：记录 explicit 与会话三栏钥匙', async () => {
  const doc = setupDom(FULLSCREEN_PANEL)
  const { state, storage, threeColumn, reconciler } = harness(doc, { tab: 'omnimux-assets:library', isFs: true })

  reconciler.sync()
  state.isFs = false
  reconciler.sync()

  assert.equal(storage['omnimux-assets:library']?.mode, WORKBENCH_FOCUS.split)
  assert.equal(storage['omnimux-assets:library']?.explicit, true)
  assert.equal(threeColumn.val, true)
  await new Promise((r) => setTimeout(r, 20))
})

test('AC-4 同会话内部换页签：锁当前分栏，不按目标页默认弹全屏', () => {
  const doc = setupDom(OPEN_PANEL)
  const { state, storage, enters, reconciler } = harness(doc, { tab: 'omnimux-assets:library', isFs: false })
  storage['omnimux-workflow:library'] = { mode: WORKBENCH_FOCUS.gui, explicit: true }

  reconciler.sync()
  state.tab = 'omnimux-workflow:library'
  reconciler.sync()

  assert.deepEqual(enters, [])
  assert.equal(state.isFs, false)
})

test('AC-5 同会话内部换页签：锁当前全屏，不因目标页无记忆而退出', () => {
  const doc = setupDom(FULLSCREEN_PANEL)
  const { state, exits, reconciler } = harness(doc, { tab: 'omnimux-workflow:library', isFs: true })

  reconciler.sync()
  state.tab = 'omnimux-assets:library'
  reconciler.sync()

  assert.equal(state.isFs, true)
  assert.deepEqual(exits, [])
})

test('AC-6 面板收起时保持静默', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push"></div>')
  let triggered = 0
  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    enterFullscreen: () => { triggered += 1 },
    exitFullscreen: () => { triggered += 1 },
  })
  reconciler.sync()
  assert.equal(triggered, 0)
})

test('AC-7 切到无三栏记忆的会话：收起右侧，不把全屏带过去', () => {
  const doc = setupDom(FULLSCREEN_PANEL)
  const closes = []
  const focus = []
  let session = 'sess-a'
  let isFs = true
  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    getSessionId: () => session,
    getTabId: () => 'omnimux-assets:library',
    isFullscreen: () => isFs,
    loadSessionThreeColumn: (id) => id === 'sess-a',
    closePanel: () => { closes.push(session); isFs = false },
    setFocus: (mode) => { focus.push(mode) },
  })
  reconciler.sync()
  assert.deepEqual(closes, [])
  session = 'sess-b'
  reconciler.sync()
  assert.deepEqual(closes, ['sess-b'])
  assert.ok(focus.includes('chat'))
})

test('AC-8 程序化进全屏不得写成 explicit', () => {
  const doc = setupDom(OPEN_PANEL)
  const { state, storage, reconciler } = harness(doc, { tab: 'omnimux-assets:library', isFs: false })
  reconciler.sync()
  reconciler.beginProgrammatic()
  state.isFs = true
  reconciler.sync()
  assert.equal(storage['omnimux-assets:library']?.explicit, undefined)
})

test('installTabViewportReconciler lifecycle: install and uninstall without leak', () => {
  const doc = setupDom(OPEN_PANEL)
  const unsub = installTabViewportReconciler(doc)
  assert.equal(typeof unsub, 'function')
  const win = doc.defaultView
  assert.equal(typeof win.__omnimuxEnterRightSidebarFullscreen, 'function', '安装后必须暴露官方全屏公开缝')
  assert.equal(win.__omnimuxEnterRightSidebarFullscreen, enterHostRightSidebarFullscreen, '公开缝必须就是中枢唯一实现')
  unsub()
  assert.equal(win.__omnimuxEnterRightSidebarFullscreen, undefined, '卸载后公开缝必须按身份回收')
})

test('ensureConversationVisible 程序化退出全屏回到分栏态时受调和器程序化锁保护，不误写 explicit=split', async () => {
  const doc = setupDom(
    '<div data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true"><button data-sidebar-right-mode="push" id="exit"></button></div>',
  )
  const { state, storage, reconciler } = harness(doc, { tab: 'omnimux-market:plaza', isFs: true })
  doc.defaultView.__omnimuxTabViewport = reconciler
  reconciler.sync()

  const panel = doc.querySelector('[data-sidebar-right-panel]')
  doc.getElementById('exit').addEventListener('click', () => {
    panel.setAttribute('data-sidebar-right-panel', 'push')
    state.isFs = false
    reconciler.sync()
  })

  const result = ensureConversationVisible(
    doc,
    { setFocus: () => {} },
    { sessionId: 'sess-1' },
  )
  reconciler.sync()

  assert.equal(result.hostFullscreenExited, true)
  assert.equal(storage['omnimux-market:plaza'], undefined, '点击首页程序化退出全屏绝不得写成用户手势 explicit=split')

  await new Promise((r) => setTimeout(r, 95))
  // 程序化锁超时释放后，真实用户后续手动进入全屏并退出分栏仍可正常记录
  state.isFs = true
  reconciler.sync()
  state.isFs = false
  reconciler.sync()
  assert.equal(storage['omnimux-market:plaza']?.mode, WORKBENCH_FOCUS.split)
  assert.equal(storage['omnimux-market:plaza']?.explicit, true)
  reconciler.reset()
})

test('ensureConversationVisible 退出全屏仅抑制同会话手势，不得阻断跨会话切换恢复', () => {
  const doc = setupDom(
    '<div data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true"><button data-sidebar-right-mode="push" id="exit"></button></div>',
  )
  const closes = []
  const focusCalls = []
  let session = 'sess-a'
  let isFs = true
  const panel = doc.querySelector('[data-sidebar-right-panel]')
  doc.getElementById('exit').addEventListener('click', () => {
    panel.setAttribute('data-sidebar-right-panel', 'push')
    isFs = false
  })

  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    getSessionId: () => session,
    getTabId: () => 'omnimux-market:plaza',
    isFullscreen: () => isFs,
    loadSessionThreeColumn: (id) => id === 'sess-a',
    closePanel: () => { closes.push(session); isFs = false },
    setFocus: (mode) => { focusCalls.push(mode) },
  })
  doc.defaultView.__omnimuxTabViewport = reconciler
  reconciler.sync()

  // 模拟 conversation-box 在 capture 阶段触发 ensureConversationVisible，紧接着 React 切到 sess-b
  ensureConversationVisible(doc, { setFocus: () => {} }, { sessionId: 'sess-b', newSession: false })
  isFs = true
  panel.setAttribute('data-sidebar-right-panel', 'fullscreen')
  session = 'sess-b'
  reconciler.sync()

  assert.deepEqual(closes, ['sess-b'], '跨会话切换必须继续执行目标会话关闭/恢复，不得被程序化退全屏抑制')
  assert.ok(focusCalls.includes('chat'))
  reconciler.reset()
})

test('跨会话切到无三栏记忆会话：调和器先退出全屏再调用原生 toggleExpanded 收起右栏', () => {
  const doc = setupDom(`
    <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true" id="panel">
      <section data-dockkit-pane="pane-1">
        <button type="button" data-sidebar-right-mode="push" id="mode-push"></button>
      </section>
    </div>
  `)
  const panel = doc.getElementById('panel')
  const state = { expanded: true, mode: 'fullscreen', session: 'sess-a' }
  const events = []

  doc.getElementById('mode-push').addEventListener('click', () => {
    if (!state.expanded) return
    state.mode = 'push'
    panel.setAttribute('data-sidebar-right-panel', 'push')
    events.push('exit-fullscreen')
  })

  bindWorkbenchDeps({
    sidebarRight: {
      isExpanded: () => state.expanded,
      toggleExpanded: () => {
        state.expanded = !state.expanded
        if (!state.expanded) panel.removeAttribute('data-sidebar-right-open')
        events.push(`toggle-expanded:${state.expanded}`)
      },
    },
  })

  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    getSessionId: () => state.session,
    getTabId: () => 'omnimux-market:plaza',
    isFullscreen: () => state.mode === 'fullscreen' && state.expanded,
    loadSessionThreeColumn: (id) => id === 'sess-a',
    closePanel: () => setWorkbenchFocus('chat', null, { doc }),
    setFocus: (mode) => setWorkbenchFocus(mode, null, { doc }),
  })

  reconciler.sync()
  assert.deepEqual(events, [])

  state.session = 'sess-b'
  reconciler.sync()

  assert.equal(state.mode, 'push')
  assert.equal(state.expanded, false)
  assert.deepEqual(events, ['exit-fullscreen', 'toggle-expanded:false'])
  reconciler.reset()
})

test('E2E 回归（04-bots-m1 / 07-bots-m4）：经收起会话切到新会话后再点开 push 原生面板（如 Bot 详情）不得被旧会话身份误关', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" id="panel"></div>')
  const panel = doc.getElementById('panel')
  const state = { expanded: true, session: 'bot-main' }
  let toggleCalls = 0
  panel.setAttribute('data-sidebar-right-open', 'true')

  bindWorkbenchDeps({
    sidebarRight: {
      isExpanded: () => state.expanded,
      toggleExpanded: () => {
        toggleCalls += 1
        state.expanded = !state.expanded
        if (state.expanded) panel.setAttribute('data-sidebar-right-open', 'true')
        else panel.removeAttribute('data-sidebar-right-open')
      },
    },
  })

  const reconciler = createTabViewportReconciler({
    getDoc: () => doc,
    getSessionId: () => state.session,
    getTabId: () => 'omnimux-bots:inspector',
    isFullscreen: () => false,
    loadSessionThreeColumn: () => false,
    closePanel: () => setWorkbenchFocus('chat', null, { doc }),
    setFocus: (mode) => setWorkbenchFocus(mode, null, { doc }),
  })

  // 1. 会话 A（主助理）打开 Bot 详情后，reconciler 记录 lastSessionId = bot-main
  reconciler.sync()
  assert.equal(toggleCalls, 0)

  // 2. 切到无右侧打开面板的会话 B（策划编辑 / M4整理Bot）
  state.session = 'bot-worker'
  state.expanded = false
  panel.removeAttribute('data-sidebar-right-open')
  reconciler.sync()
  assert.equal(toggleCalls, 0)

  // 3. 在会话 B 手动点「Bot 详情」打开 push 原生面板后，reconciler 再次 sync 不得误关
  state.expanded = true
  panel.setAttribute('data-sidebar-right-open', 'true')
  reconciler.sync()
  assert.equal(toggleCalls, 0, '收起态已更新 lastSessionId，打开 push 面板后不得调用 toggleExpanded 误关')
  assert.equal(state.expanded, true)

  // 4. 直接从有 push 面板的会话 B 切到也有 push 面板的会话 C，同样不得误关 push 原生面板
  state.session = 'bot-worker-2'
  reconciler.sync()
  assert.equal(toggleCalls, 0, '跨会话 push 分栏按会话独立保存，不得调用 toggleExpanded 误关')
  assert.equal(state.expanded, true)
  reconciler.reset()
})
