/**
 * 「让对话可见」统一实现：**两层状态**都必须处理。
 *
 * 关键回归：宿主右侧栏全屏态下插件折叠键通常是 `false`，
 * 此前「读到 false 就跳过」的写法会让宿主全屏永不被退出 ——
 * 用户看到的是「提示已添加，但会话栏不动」。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import { ensureConversationVisible } from './ensure-conversation-visible.js'
import { bindWorkbenchDeps, resetWorkbenchHostAdapter, setAttachedStore } from './host-adapter.js'
import { resetHostFullscreenGuardForTests } from './host-fullscreen.js'
import { setWorkbenchFocus } from './split-layout.js'
import { closeWorkbenchPanel } from './sidebar-controller.js'
import { persistSessionThreeColumn, resetConversationCollapseForTests } from '../conversation-collapse.js'

const previousWindow = globalThis.window
const previousDocument = globalThis.document
/** @type {JSDOM | undefined} */
let dom

afterEach(() => {
  resetHostFullscreenGuardForTests(dom?.window.document)
  resetWorkbenchHostAdapter()
  resetConversationCollapseForTests()
  dom?.window.close()
  dom = undefined
  globalThis.window = previousWindow
  globalThis.document = previousDocument
})

/** 造一个「宿主右侧栏全屏」文档：面板属性 + 官方 `push` 模式控件。 */
function createFullscreenDom() {
  dom = new JSDOM(`<!doctype html><html><body>
    <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true">
      <button data-sidebar-right-mode="push">push</button>
    </div>
  </body></html>`)
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  return dom.window.document
}

test('宿主全屏时：点击官方退出控件，且不依赖折叠键', () => {
  const doc = createFullscreenDom()
  let clicked = 0
  doc.querySelector('button[data-sidebar-right-mode="push"]').addEventListener('click', () => { clicked += 1 })

  const focusCalls = []
  const result = ensureConversationVisible(doc, {
    getConversationCollapsed: () => false, // 全屏态下折叠键恰恰是 false
    setFocus: (mode) => focusCalls.push(mode),
  })

  assert.equal(clicked, 1, '必须点了官方退出控件')
  assert.equal(result.hostFullscreenExited, true)
  assert.equal(result.sessionFullscreen, false, '无参数调用只让聊天可见，不收右侧')
  assert.deepEqual(focusCalls, ['split'])
})

test('无参数且折叠键为真：用 setFocus(split) 清粘性折叠', () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>')
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const focusCalls = []

  const result = ensureConversationVisible(dom.window.document, {
    getConversationCollapsed: () => true,
    setFocus: (mode) => focusCalls.push(mode),
  })

  assert.deepEqual(focusCalls, ['split'])
  assert.equal(result.sessionFullscreen, false)
  assert.equal(result.hostFullscreenExited, false)
})

test('全屏 + 折叠键同时成立：两件事都做', () => {
  const doc = createFullscreenDom()
  let clicked = 0
  doc.querySelector('button[data-sidebar-right-mode="push"]').addEventListener('click', () => { clicked += 1 })
  const focusCalls = []

  const result = ensureConversationVisible(doc, {
    getConversationCollapsed: () => true,
    setFocus: (mode) => focusCalls.push(mode),
  })

  assert.equal(clicked, 1)
  assert.deepEqual(focusCalls, ['split'])
  assert.equal(result.hostFullscreenExited, true)
  assert.equal(result.sessionFullscreen, false)
})

test('该会话有三栏记忆：退出全屏并 setFocus(split)', () => {
  const doc = createFullscreenDom()
  persistSessionThreeColumn(true, 'sess-three')
  let clicked = 0
  doc.querySelector('button[data-sidebar-right-mode="push"]').addEventListener('click', () => { clicked += 1 })
  const focusCalls = []

  const result = ensureConversationVisible(doc, {
    getConversationCollapsed: () => true,
    setFocus: (mode) => focusCalls.push(mode),
  }, { sessionId: 'sess-three' })

  assert.equal(clicked, 1)
  assert.deepEqual(focusCalls, ['split'])
  assert.equal(result.sessionFullscreen, false)
  assert.equal(result.hostFullscreenExited, true)
})

test('该会话有三栏记忆且当前已是聊天全屏：仍 setFocus(split)', () => {
  persistSessionThreeColumn(true, 'sess-three')
  dom = new JSDOM('<!doctype html><html><body></body></html>')
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const focusCalls = []
  const result = ensureConversationVisible(dom.window.document, {
    getConversationCollapsed: () => false,
    setFocus: (mode) => focusCalls.push(mode),
  }, { sessionId: 'sess-three' })

  assert.deepEqual(focusCalls, ['split'])
  assert.equal(result.sessionFullscreen, false)
  assert.equal(result.hostFullscreenExited, false)
})

test('新对话：进入会话全屏', () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>')
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const focusCalls = []

  const result = ensureConversationVisible(dom.window.document, {
    getConversationCollapsed: () => false,
    setFocus: (mode) => focusCalls.push(mode),
  }, { newSession: true })

  assert.deepEqual(focusCalls, ['chat'])
  assert.equal(result.sessionFullscreen, true)
})

test('点无三栏记忆的旧会话：进入会话全屏', () => {
  const doc = createFullscreenDom()
  const focusCalls = []
  const result = ensureConversationVisible(doc, {
    getConversationCollapsed: () => false,
    setFocus: (mode) => focusCalls.push(mode),
  }, { sessionId: 'sess-new' })

  assert.deepEqual(focusCalls, ['chat'])
  assert.equal(result.sessionFullscreen, true)
})

test('API 缺失或抛错：静默降级，绝不抛出', () => {
  const doc = createFullscreenDom()

  assert.doesNotThrow(() => ensureConversationVisible(doc, undefined))
  assert.doesNotThrow(() => ensureConversationVisible(doc, {
    getConversationCollapsed: () => { throw new Error('boom') },
    setFocus: () => { throw new Error('boom') },
  }))
  const result = ensureConversationVisible(doc, {
    getConversationCollapsed: () => { throw new Error('boom') },
  })
  assert.equal(result.sessionFullscreen, false)
})

test('无 api 的会话全屏：collapseCleared 不得谎报成功', () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>')
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const result = ensureConversationVisible(dom.window.document, undefined, { newSession: true })
  assert.equal(result.sessionFullscreen, true)
  assert.equal(result.collapseCleared, false)
})

test('Legacy focus success alone does not report native right sidebar collapse', () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>')
  const result = ensureConversationVisible(dom.window.document, { setFocus: () => true }, { forceCloseRightSidebar: true })
  assert.equal(result.collapseCleared, true)
  assert.equal(result.rightSidebarCollapsed, false)
})

/** 构造忠实于 DSH 0.2.3-alpha.2 `SidebarRight` 契约的测试夹具。 */
function setupRealDshRightbarFixture({ threeColumn = false } = {}) {
  dom = new JSDOM(`<!doctype html><html><body>
    <div data-sidebar-right-session="sess-1">
      <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true" id="right-panel">
        <section data-dockkit-pane="pane-1">
          <button type="button" data-sidebar-right-mode="push" id="mode-push">push</button>
        </section>
      </div>
    </div>
  </body></html>`)
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const doc = dom.window.document
  const panel = doc.getElementById('right-panel')

  const dshState = { expanded: true, mode: 'fullscreen' }
  const events = []
  if (threeColumn) persistSessionThreeColumn(true, 'sess-1')

  // toggleFullscreen 仅切换 mode（前提 isExpanded() === true），绝不收起面板
  doc.getElementById('mode-push').addEventListener('click', () => {
    if (!dshState.expanded) return
    dshState.mode = dshState.mode === 'fullscreen' ? 'push' : 'fullscreen'
    panel.setAttribute('data-sidebar-right-panel', dshState.mode)
    events.push(`mode:${dshState.mode}`)
  })

  // toggleExpanded 仅切换 expanded，绝不修改 mode
  const sidebarRight = {
    isExpanded: () => dshState.expanded,
    active: () => (dshState.expanded ? { id: 'omnimux-market:plaza', kind: 'omnimux-market:plaza' } : null),
    toggleExpanded: () => {
      dshState.expanded = !dshState.expanded
      if (dshState.expanded) panel.setAttribute('data-sidebar-right-open', 'true')
      else panel.removeAttribute('data-sidebar-right-open')
      events.push(`expanded:${dshState.expanded}`)
    },
  }
  bindWorkbenchDeps({ sidebarRight })
  return { doc, dshState, events, sidebarRight }
}

test('DSH 原生收起与顺序不变量：forceCloseRightSidebar、newSession 与 setFocus(chat)/closePanel 均先退全屏再调 toggleExpanded', () => {
  const apiVariant = fc.constantFrom('attached-workbench', 'real-workbench', 'minimal-api', 'undefined-api')
  const threeCol = fc.boolean()
  const triggerKind = fc.constantFrom('force-home', 'new-session')

  fc.assert(fc.property(apiVariant, threeCol, triggerKind, (variant, hadThreeColumn, kind) => {
    resetHostFullscreenGuardForTests(dom?.window.document)
    resetWorkbenchHostAdapter()
    resetConversationCollapseForTests()

    const { doc, dshState, events } = setupRealDshRightbarFixture({ threeColumn: hadThreeColumn })
    let storeState = { panelOpen: true, width: 600 }
    if (variant === 'attached-workbench') {
      // The product stage store controls its own panel state, independent of native expansion.
      setAttachedStore({
        getSnapshot: () => ({ sessionId: 'sess-1', state: storeState }),
        reduce: (update) => { storeState = update(storeState) },
      })
    }
    const api = variant === 'real-workbench' || variant === 'attached-workbench'
      ? { setFocus: setWorkbenchFocus, closePanel: closeWorkbenchPanel, getConversationCollapsed: () => false }
      : variant === 'minimal-api'
        ? { getSnapshot: () => ({ sessionId: 'sess-1' }) }
        : undefined
    const opts = kind === 'force-home'
      ? { sessionId: 'sess-1', forceCloseRightSidebar: true }
      : { newSession: true }

    try {
      const res = ensureConversationVisible(doc, api, opts)
      assert.equal(res.hostFullscreenExited, true, '必须先退出宿主全屏')
      assert.equal(res.sessionFullscreen, true, '会话必须进入主对话全屏')
      assert.equal(res.rightSidebarCollapsed, true, '必须通过原生 API 收起右栏')
      assert.deepEqual(dshState, { expanded: false, mode: 'push' }, '终态必须为 push + collapsed')
      if (variant === 'attached-workbench') assert.equal(storeState.panelOpen, false)
      assert.deepEqual(events, ['mode:push', 'expanded:false'], '必须严格先 mode:push 后 expanded:false，否则 toggleFullscreen 会早退或残留 mode=fullscreen')

      // 同帧内二次同步调用不得产生二次翻转重新打开
      const second = ensureConversationVisible(doc, api, opts)
      assert.equal(second.sessionFullscreen, true)
      assert.deepEqual(dshState, { expanded: false, mode: 'push' })
      assert.deepEqual(events, ['mode:push', 'expanded:false'])
    } finally {
      resetHostFullscreenGuardForTests(doc)
      resetWorkbenchHostAdapter()
      resetConversationCollapseForTests()
      dom?.window.close()
      dom = undefined
    }
  }), { seed: 683, numRuns: 24 })
})

test('无 legacy store 时 setWorkbenchFocus(chat) 与 closeWorkbenchPanel 通过原生 ctx.sidebarRight 收起右侧栏', () => {
  const { doc, dshState, events } = setupRealDshRightbarFixture()
  const changed = setWorkbenchFocus('chat', null, { doc })
  assert.equal(changed, true)
  assert.deepEqual(dshState, { expanded: false, mode: 'push' })
  assert.deepEqual(events, ['mode:push', 'expanded:false'])

  // 再次调用 closeWorkbenchPanel 严格幂等，不会把已收起的侧栏翻回展开
  resetHostFullscreenGuardForTests(doc)
  const closedAgain = closeWorkbenchPanel()
  assert.equal(closedAgain, false)
  assert.deepEqual(dshState, { expanded: false, mode: 'push' })
  assert.deepEqual(events, ['mode:push', 'expanded:false'])
})

test('push 模式原生右栏（如 Bot 详情 / Files）：会话点击与新对话不误关旧会话分栏，仅点首页强制收起', () => {
  dom = new JSDOM(`<!doctype html><html><body>
    <div data-sidebar-right-session="sess-bot">
      <div data-sidebar-right-panel="push" data-sidebar-right-open="true" id="right-panel"></div>
    </div>
  </body></html>`)
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const doc = dom.window.document
  const panel = doc.getElementById('right-panel')

  let expanded = true
  let toggleCalls = 0
  const sidebarRight = {
    isExpanded: () => expanded,
    active: () => (expanded ? { id: 'omnimux-bots:inspector', kind: 'omnimux-bots:inspector' } : null),
    toggleExpanded: () => {
      toggleCalls += 1
      expanded = !expanded
      if (expanded) panel.setAttribute('data-sidebar-right-open', 'true')
      else panel.removeAttribute('data-sidebar-right-open')
    },
  }
  bindWorkbenchDeps({ sidebarRight })
  const api = { setFocus: setWorkbenchFocus, closePanel: closeWorkbenchPanel, getConversationCollapsed: () => false }

  let storeState = { panelOpen: true, width: 600 }
  for (const store of [null, {
    getSnapshot: () => ({ sessionId: 'sess-bot', state: storeState }),
    reduce: (update) => { storeState = update(storeState) },
  }]) {
    setAttachedStore(store)
    const resNew = ensureConversationVisible(doc, api, { newSession: true })
    assert.equal(resNew.rightSidebarCollapsed, false)
    assert.equal(toggleCalls, 0, '捕获阶段新对话不得调用 toggleExpanded 误关旧会话 push 面板')
    assert.equal(expanded, true)

    const resOther = ensureConversationVisible(doc, api, { sessionId: 'other-sess', newSession: false })
    assert.equal(resOther.rightSidebarCollapsed, false)
    assert.equal(toggleCalls, 0, '捕获阶段点击普通会话行不得调用 toggleExpanded 误关旧会话 push 面板')
    assert.equal(expanded, true)
  }

  const resHome = ensureConversationVisible(doc, api, { sessionId: 'sess-bot', forceCloseRightSidebar: true })
  assert.equal(resHome.rightSidebarCollapsed, true)
  assert.equal(toggleCalls, 1, '首页点击传入 forceCloseRightSidebar=true 才收起 push 原生右栏')
  assert.equal(expanded, false)
})
