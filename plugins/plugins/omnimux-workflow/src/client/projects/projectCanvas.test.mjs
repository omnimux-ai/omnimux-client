import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  activateProjectCanvas,
  APP_TAB_ID,
  bindNativeSidebar,
  CANVAS_SENTINEL_PATH,
  CANVAS_TAB_ID,
  enterFullscreenWhenBlankConversation,
  focusSessionForCanvas,
  getNativeSidebarRight,
  openAppTab,
  resolveSessionNavigation,
} from './projectCanvas.js'

describe('projectCanvas isolation', () => {
  it('bindNativeSidebar cleans normalized undefined on its original window only', () => {
    const binding = undefined
    const previous = globalThis.window
    const original = {}
    globalThis.window = original
    const dispose = bindNativeSidebar(binding)
    assert.equal(Object.hasOwn(original, '__omnimuxBetterSidebar'), false)
    assert.equal(typeof original.__omnimuxOpenAppTab, 'function')
    const replacement = { __omnimuxOpenAppTab: () => {} }
    globalThis.window = replacement
    try {
      dispose()
      assert.equal(Object.hasOwn(original, '__omnimuxOpenAppTab'), false)
      assert.equal(typeof replacement.__omnimuxOpenAppTab, 'function')
    } finally {
      dispose()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('bindNativeSidebar cleans normalized null on its original window only', () => {
    const binding = null
    const previous = globalThis.window
    const original = {}
    globalThis.window = original
    const dispose = bindNativeSidebar(binding)
    assert.equal(Object.hasOwn(original, '__omnimuxBetterSidebar'), false)
    assert.equal(typeof original.__omnimuxOpenAppTab, 'function')
    const replacement = { __omnimuxOpenAppTab: () => {} }
    globalThis.window = replacement
    try {
      dispose()
      assert.equal(Object.hasOwn(original, '__omnimuxOpenAppTab'), false)
      assert.equal(typeof replacement.__omnimuxOpenAppTab, 'function')
    } finally {
      dispose()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('bindNativeSidebar cleans normalized empty object on its original window only', () => {
    const binding = {}
    const previous = globalThis.window
    const original = {}
    globalThis.window = original
    const dispose = bindNativeSidebar(binding)
    assert.equal(Object.hasOwn(original, '__omnimuxBetterSidebar'), false)
    assert.equal(typeof original.__omnimuxOpenAppTab, 'function')
    const replacement = { __omnimuxOpenAppTab: () => {} }
    globalThis.window = replacement
    try {
      dispose()
      assert.equal(Object.hasOwn(original, '__omnimuxOpenAppTab'), false)
      assert.equal(typeof replacement.__omnimuxOpenAppTab, 'function')
    } finally {
      dispose()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('normalized empty binding preserves an external replacement', () => {
    const previous = globalThis.window
    const win = {}
    globalThis.window = win
    const dispose = bindNativeSidebar(undefined)
    const externalOpen = () => {}
    win.__omnimuxOpenAppTab = externalOpen
    try {
      dispose()
      assert.equal(win.__omnimuxOpenAppTab, externalOpen)
    } finally {
      dispose()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })
  it('getNativeSidebarRight: Proxy 未 inject 不炸，回落到 bind', () => {
    bindNativeSidebar(null)
    const forbidden = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'sidebarRight') throw new Error('cannot get property "sidebarRight" without inject')
        return undefined
      },
    })
    assert.equal(getNativeSidebarRight(forbidden), null)
    const service = { openTab() {} }
    bindNativeSidebar({ sidebarRight: service })
    assert.equal(getNativeSidebarRight(forbidden), service)
    bindNativeSidebar(null)
  })

  it('activateProjectCanvas closes official details and opens native canvas', async () => {
    const opened = []
    const details = []
    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
      openTab(kind, opts) { opened.push({ kind, opts }) },
      active: () => undefined,
      isExpanded: () => true,
    }
    const sidebarRightTabs = { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) }
    const ok = await activateProjectCanvas({
      sidebarRight,
      sidebarRightTabs,
      layout: { closeDetails: () => { details.push('close') } },
      t: (key) => key,
    }, { sessionId: 'sess-1', cwd: '/tmp/ws', timeoutMs: 0 })

    assert.equal(ok, true)
    assert.deepEqual(details, ['close'])
    assert.equal(opened.length, 1)
    assert.equal(opened[0].kind, CANVAS_TAB_ID)
    assert.equal(opened[0].opts.params.path, CANVAS_SENTINEL_PATH)
    assert.equal(opened[0].opts.params.scope.sessionId, 'sess-1')
  })

  it('activateProjectCanvas 传递 canvasWorkspaceId 到 scope、meta、updateTab', async () => {
    const opened = []
    const updated = []
    const dispatchedEvents = []
    const previousWin = globalThis.window

    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-page-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [{ sessionId: 'sess-page-1', tabId: 'native-canvas-p1', kind: CANVAS_TAB_ID }] },
      active: () => ({ id: 'native-canvas-p1', kind: CANVAS_TAB_ID }),
      openTab(kind, opts) { opened.push({ kind, opts }) },
      isExpanded: () => true,
    }
    const sidebarRightTabs = { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) }

    class MockCustomEvent {
      constructor(name, init) {
        this.name = name
        this.type = name
        this.detail = init?.detail
      }
    }

    const previousCustomEvent = globalThis.CustomEvent
    globalThis.CustomEvent = MockCustomEvent
    globalThis.window = {
      CustomEvent: MockCustomEvent,
      dispatchEvent(e) {
        dispatchedEvents.push(e)
        return true
      },
      __omnimuxWorkbench: {
        updateTab(tabId, data) { updated.push({ tabId, data }); return true },
      },
    }

    try {
      const ok = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs,
        t: (key) => key,
      }, {
        sessionId: 'sess-page-1',
        cwd: '/tmp/project-path',
        title: '创作页 2',
        canvasWorkspaceId: 'ws_canvas_page_2',
        timeoutMs: 0,
      })

      assert.equal(ok, true)
      assert.equal(opened.length, 1)
      assert.equal(opened[0].opts.params.meta?.canvasWorkspaceId, 'ws_canvas_page_2')
      assert.equal(opened[0].opts.params.title, '创作页 2')
      assert.equal(opened[0].opts.params.scope?.canvasWorkspaceId, 'ws_canvas_page_2')

      // 单例 updateTab 穿透 overlay
      assert.equal(updated.length, 1)
      assert.equal(updated[0].tabId, 'native-canvas-p1')
      assert.equal(updated[0].data?.meta?.canvasWorkspaceId, 'ws_canvas_page_2')
      assert.equal(updated[0].data?.meta?.canvasSessionId, 'sess-page-1')

      // 不再派发全局画布事件。
      assert.equal(dispatchedEvents.length, 0)
    } finally {
      globalThis.window = previousWin
      globalThis.CustomEvent = previousCustomEvent
    }
  })

  it('activateProjectCanvas uncollapses conversation and forces split after opening canvas', async () => {
    const order = []
    const previous = globalThis.window
    let focus = 'gui'
    globalThis.window = {
      __omnimuxWorkbench: {
        getFocus() { return focus },
        setConversationCollapsed(next, opts) {
          order.push(`collapsed:${next}:${opts?.sessionId || ''}`)
        },
        setFocus(mode) {
          focus = mode
          order.push(`focus:${mode}`)
        },
      },
    }
    try {
      const opened = []
      const ok = await activateProjectCanvas({
        sidebarRight: {
          mounted: { getSnapshot: () => 'sess-enter', subscribe: () => () => {} },
          active: () => undefined,
          isExpanded: () => true,
          openTab(kind, opts) {
            opened.push({ kind, opts })
            order.push('openTab')
          },
        },
        sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
        layout: { closeDetails() {} },
        t: (key) => key,
      }, { sessionId: 'sess-enter', cwd: '/tmp/ws', timeoutMs: 0 })

      assert.equal(ok, true)
      assert.equal(opened.length, 1)
      assert.ok(order.indexOf('openTab') >= 0)
      assert.ok(order.indexOf('collapsed:false:sess-enter') > order.indexOf('openTab'))
      assert.ok(order.indexOf('focus:split') > order.indexOf('openTab'))
      assert.equal(focus, 'split')
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('resolveSessionNavigation prefers uiWorkspace over the removed sessions.open', () => {
    const viaGetter = resolveSessionNavigation({ getSessionNavigation: () => ({ openSession() {} }) })
    assert.equal(typeof viaGetter?.openSession, 'function')
    const viaService = resolveSessionNavigation({
      uiWorkspace: { openSession() {} },
      sessions: { open() {} },
    })
    assert.equal(typeof viaService?.openSession, 'function')
    const viaCordis = resolveSessionNavigation({ get: (name) => (name === 'uiWorkspace' ? { openSession() {} } : undefined) })
    assert.equal(typeof viaCordis?.openSession, 'function')
    const legacyOnly = resolveSessionNavigation({ sessions: { open() {} } })
    assert.equal(typeof legacyOnly?.open, 'function')
    assert.equal(resolveSessionNavigation({ sessions: {} }), null)
    assert.equal(resolveSessionNavigation(undefined), null)
  })

  it('focusSessionForCanvas switches through uiWorkspace.openSession and skips when already foreground', () => {
    const calls = []
    const sidebarRight = { mounted: { getSnapshot: () => 'sess-old' } }
    const switched = focusSessionForCanvas({
      sessionNavigation: { openSession: (id) => calls.push(id) },
    }, 'sess-target', sidebarRight)
    assert.equal(switched, true)
    assert.deepEqual(calls, ['sess-target'])

    const foreground = focusSessionForCanvas({
      sessionNavigation: { openSession: (id) => calls.push(`again:${id}`) },
    }, 'sess-old', sidebarRight)
    assert.equal(foreground, true)
    assert.deepEqual(calls, ['sess-target'], '已在前台时不得重复切换')
  })

  it('focusSessionForCanvas falls back to legacy sessions.open, and fails loudly without any seam', () => {
    const legacyCalls = []
    const legacy = {
      sessions: { open: (id) => legacyCalls.push(id) },
    }
    assert.equal(focusSessionForCanvas(legacy, 'sess-legacy', { mounted: { getSnapshot: () => 'sess-old' } }), true)
    assert.deepEqual(legacyCalls, ['sess-legacy'])

    assert.equal(focusSessionForCanvas({}, 'sess-target', { mounted: { getSnapshot: () => 'sess-old' } }), false)
    assert.equal(focusSessionForCanvas({}, '', { mounted: { getSnapshot: () => 'sess-old' } }), true)
  })

  it('activateProjectCanvas switches the main session before opening the canvas tab', async () => {
    const order = []
    const opened = []
    let currentSessionId = 'sess-current'
    const listeners = new Set()
    const sidebarRight = {
      mounted: {
        getSnapshot: () => currentSessionId,
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      },
      active: () => undefined,
      isExpanded: () => true,
      openTab(kind, opts) { order.push('openTab'); opened.push({ kind, opts }) },
    }
    const ok = await activateProjectCanvas({
      sidebarRight,
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessionNavigation: {
        openSession: (id) => {
          order.push(`openSession:${id}`)
          currentSessionId = id
          for (const fn of [...listeners]) fn()
        },
      },
      t: (key) => key,
    }, { sessionId: 'sess-project', cwd: '/tmp/ws', timeoutMs: 0, alignmentTimeoutMs: 500 })

    assert.equal(ok, true)
    assert.deepEqual(order.slice(0, 2), ['openSession:sess-project', 'openTab'])
    assert.equal(opened[0].opts.params.scope.sessionId, 'sess-project')
  })

  it('activateProjectCanvas refuses to open a hidden canvas when the session switch fails', async () => {
    const opened = []
    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-current', subscribe: () => () => {} },
      openTab(kind) { opened.push(kind) },
    }
    const ok = await activateProjectCanvas({
      sidebarRight,
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessionNavigation: {
        openSession() { throw new Error('session-gone') },
      },
      t: (key) => key,
    }, { sessionId: 'sess-project', timeoutMs: 0 })

    assert.equal(ok, false, '切换失败必须返回失败，阻止调用方弹成功')
    assert.equal(opened.length, 0, '不能把画布排进看不见的会话')
  })

  it('activateProjectCanvas refuses when no session navigation seam exists', async () => {
    const opened = []
    const ok = await activateProjectCanvas({
      sidebarRight: {
        mounted: { getSnapshot: () => 'sess-current', subscribe: () => () => {} },
        openTab(kind) { opened.push(kind) },
      },
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessions: {},
      t: (key) => key,
    }, { sessionId: 'sess-project', timeoutMs: 0 })
    assert.equal(ok, false)
    assert.equal(opened.length, 0)
  })

  it('activateProjectCanvas refuses when canvas tab is not registered yet', async () => {
    const opened = []
    const ok = await activateProjectCanvas({
      sidebarRight: {
        mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
        openTab(kind) { opened.push(kind) },
      },
      sidebarRightTabs: { get: () => undefined },
    }, { sessionId: 'sess-1', timeoutMs: 0 })
    assert.equal(ok, false)
    assert.equal(opened.length, 0)
  })

  it('activateProjectCanvas no-ops tab mutations when sidebar service is missing', async () => {
    const details = []
    const ok = await activateProjectCanvas({
      layout: { closeDetails: () => { details.push('close') } },
    }, { sessionId: 'sess-1', timeoutMs: 0 })
    assert.equal(ok, false)
    // 失败前不碰宿主布局：缺右侧栏服务时关掉 details 只会让用户丢面板。
    assert.deepEqual(details, [])
  })

  it('APP_TAB_ID constant is correctly defined', () => {
    assert.equal(APP_TAB_ID, 'omnimux-workflow:app')
  })

  it('bindNativeSidebar mounts openAppTab onto globalThis.window', () => {
    const previous = globalThis.window
    const fakeWin = {}
    globalThis.window = fakeWin
    try {
      const mockService = { openTab: () => {} }
      bindNativeSidebar({ sidebarRight: mockService })
      assert.equal(Object.hasOwn(fakeWin, '__omnimuxBetterSidebar'), false)
      assert.equal(typeof fakeWin.__omnimuxOpenAppTab, 'function')
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
      bindNativeSidebar(null)
    }
  })

  it('binding disposer preserves a newer different-service owner', () => {
    const sameService = false
    const previous = globalThis.window
    const fakeWin = {}
    globalThis.window = fakeWin
    const oldCalls = []
    const newCalls = []
    const oldService = { openTab(kind, opts) { oldCalls.push({ kind, opts }) }, active: () => undefined, isExpanded: () => true }
    const newService = sameService ? oldService : { openTab(kind, opts) { newCalls.push({ kind, opts }) }, active: () => undefined, isExpanded: () => true }
    let disposeOld
    let disposeNew
    try {
      disposeOld = bindNativeSidebar({ sidebarRight: oldService })
      disposeNew = bindNativeSidebar({ sidebarRight: newService })
      disposeOld()
      assert.equal(getNativeSidebarRight(), newService)
      assert.equal(fakeWin.__omnimuxOpenAppTab, openAppTab)
      assert.equal(fakeWin.__omnimuxOpenAppTab({ appId: 'new-owner' }), true)
      assert.equal((sameService ? oldCalls : newCalls).length, 1)
      if (!sameService) assert.equal(oldCalls.length, 0)
      disposeNew()
      assert.equal(getNativeSidebarRight(), null)
      assert.equal(Object.hasOwn(fakeWin, '__omnimuxOpenAppTab'), false)
      assert.equal(openAppTab({ appId: 'disposed' }), false)
      disposeOld()
      disposeNew()
      assert.equal(getNativeSidebarRight(), null, 'disposal remains idempotent')
    } finally {
      disposeNew?.()
      disposeOld?.()
      const reset = bindNativeSidebar(null)
      reset()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('binding disposer preserves a newer same-service owner', () => {
    const sameService = true
    const previous = globalThis.window
    const fakeWin = {}
    globalThis.window = fakeWin
    const oldCalls = []
    const newCalls = []
    const oldService = { openTab(kind, opts) { oldCalls.push({ kind, opts }) }, active: () => undefined, isExpanded: () => true }
    const newService = sameService ? oldService : { openTab(kind, opts) { newCalls.push({ kind, opts }) }, active: () => undefined, isExpanded: () => true }
    let disposeOld
    let disposeNew
    try {
      disposeOld = bindNativeSidebar({ sidebarRight: oldService })
      disposeNew = bindNativeSidebar({ sidebarRight: newService })
      disposeOld()
      assert.equal(getNativeSidebarRight(), newService)
      assert.equal(fakeWin.__omnimuxOpenAppTab, openAppTab)
      assert.equal(fakeWin.__omnimuxOpenAppTab({ appId: 'new-owner' }), true)
      assert.equal((sameService ? oldCalls : newCalls).length, 1)
      if (!sameService) assert.equal(oldCalls.length, 0)
      disposeNew()
      assert.equal(getNativeSidebarRight(), null)
      assert.equal(Object.hasOwn(fakeWin, '__omnimuxOpenAppTab'), false)
      assert.equal(openAppTab({ appId: 'disposed' }), false)
      disposeOld()
      disposeNew()
      assert.equal(getNativeSidebarRight(), null, 'disposal remains idempotent')
    } finally {
      disposeNew?.()
      disposeOld?.()
      const reset = bindNativeSidebar(null)
      reset()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('binding disposer does not remove globals replaced by another publisher', () => {
    const previous = globalThis.window
    const fakeWin = {}
    globalThis.window = fakeWin
    const ownedService = { openTab() {} }
    const otherOpen = () => 'other-owner'
    const dispose = bindNativeSidebar({ sidebarRight: ownedService })
    try {
      fakeWin.__omnimuxOpenAppTab = otherOpen
      dispose()
      assert.equal(fakeWin.__omnimuxOpenAppTab, otherOpen)
    } finally {
      dispose()
      const reset = bindNativeSidebar(null)
      reset()
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('openAppTab opens app tab with APP_TAB_ID and manifest details', () => {
    const opened = []
    const mockService = {
      openTab(kind, opts) {
        opened.push({ kind, opts })
      },
      active: () => undefined,
      isExpanded: () => true,
    }
    bindNativeSidebar({ sidebarRight: mockService })
    try {
      const manifest = {
        appId: 'app_creative_video_01',
        metadata: {
          name: '爆款创意短视频',
          category: 'video',
        },
      }
      const ok = openAppTab(manifest, { scope: { sessionId: 'sess-test-app' } })
      assert.equal(ok, true)
      assert.equal(opened.length, 1)
      assert.equal(opened[0].kind, APP_TAB_ID)
      assert.equal(opened[0].opts.params.title, '爆款创意短视频')
      assert.equal(opened[0].opts.params.path, 'app://app_creative_video_01')
      assert.deepEqual(opened[0].opts.params.extra, { manifest, appId: 'app_creative_video_01' })
      assert.deepEqual(opened[0].opts.params.scope, { sessionId: 'sess-test-app' })
    } finally {
      bindNativeSidebar(null)
    }
  })

  it('openAppTab supports fallback and opts parameters when manifest fields are missing', () => {
    const opened = []
    const mockService = {
      openTab(kind, opts) {
        opened.push({ kind, opts })
      },
      active: () => undefined,
      isExpanded: () => true,
    }
    bindNativeSidebar({ sidebarRight: mockService })
    try {
      const ok = openAppTab({}, { appId: 'custom_id_99', title: '自定义标题' })
      assert.equal(ok, true)
      assert.equal(opened.length, 1)
      assert.equal(opened[0].kind, APP_TAB_ID)
      assert.equal(opened[0].opts.params.title, '自定义标题')
      assert.equal(opened[0].opts.params.path, 'app://custom_id_99')
      assert.equal(opened[0].opts.params.extra.appId, 'custom_id_99')
    } finally {
      bindNativeSidebar(null)
    }
  })

  it('openAppTab returns false when sidebar service is missing or lacks openTab', () => {
    bindNativeSidebar(null)
    assert.equal(openAppTab({ appId: 'no_service' }), false)
    bindNativeSidebar({ sidebarRight: {} })
    assert.equal(openAppTab({ appId: 'no_open_tab' }), false)
    bindNativeSidebar(null)
  })

  it('window.__omnimuxOpenAppTab delegates to openAppTab', () => {
    const previous = globalThis.window
    const fakeWin = {}
    globalThis.window = fakeWin
    const opened = []
    const mockService = {
      openTab(kind, opts) {
        opened.push({ kind, opts })
      },
      active: () => undefined,
      isExpanded: () => true,
    }
    try {
      bindNativeSidebar({ sidebarRight: mockService })
      assert.equal(typeof fakeWin.__omnimuxOpenAppTab, 'function')
      const ok = fakeWin.__omnimuxOpenAppTab({ appId: 'from_window_global', metadata: { name: '全局打开测试' } })
      assert.equal(ok, true)
      assert.equal(opened.length, 1)
      assert.equal(opened[0].kind, APP_TAB_ID)
      assert.equal(opened[0].opts.params.title, '全局打开测试')
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
      bindNativeSidebar(null)
    }
  })

  it('activateProjectCanvas 会话未对齐时不写入当前会话，挂起等待前台切换', async () => {
    const previous = globalThis.window
    const previousCustomEvent = globalThis.CustomEvent
    const opened = []
    const updated = []
    const events = []
    const listeners = new Set()
    class MockCustomEvent {
      constructor(name, init) {
        this.name = name
        this.type = name
        this.detail = init?.detail
      }
    }
    globalThis.CustomEvent = MockCustomEvent
    globalThis.window = {
      CustomEvent: MockCustomEvent,
      dispatchEvent(event) { events.push(event); return true },
      __omnimuxWorkbench: {
        updateTab(tabId, data) { updated.push({ tabId, data }); return true },
      },
    }
    try {
      const sidebarRight = {
        mounted: {
          getSnapshot: () => 'sess-foreground',
          subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        },
        openTab(kind, opts) { opened.push({ kind, opts }) },
        isExpanded: () => true,
      }
      const ok = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-target',
        cwd: '/tmp/ws',
        canvasWorkspaceId: 'ws_target',
        timeoutMs: 0,
        alignmentTimeoutMs: 0,
      })

      assert.equal(ok, true)
      assert.equal(opened.length, 0, 'native openTab 不得在会话未对齐时写入当前会话')
      assert.equal(updated.length, 0, '会话未对齐时不得把 meta 写进当前会话')
      assert.equal(events.length, 0, '会话未对齐时不得广播')
      assert.equal(listeners.size, 1)
    } finally {
      bindNativeSidebar(null)
      globalThis.CustomEvent = previousCustomEvent
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('activateProjectCanvas 等 mounted 切到目标会话后才 openTab + 写 overlay meta', async () => {
    const previous = globalThis.window
    const previousCustomEvent = globalThis.CustomEvent
    const order = []
    const opened = []
    const updated = []
    const events = []
    const listeners = new Set()
    class MockCustomEvent {
      constructor(name, init) {
        this.name = name
        this.type = name
        this.detail = init?.detail
      }
    }
    globalThis.CustomEvent = MockCustomEvent
    globalThis.window = {
      CustomEvent: MockCustomEvent,
      dispatchEvent(event) { events.push(event); return true },
      __omnimuxWorkbench: {
        updateTab(tabId, data) { order.push('updateTab'); updated.push({ tabId, data }); return true },
      },
    }
    let currentSessionId = 'sess-background'
    const sidebarRight = {
      mounted: {
        getSnapshot: () => currentSessionId,
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      },
      openTabs: { getSnapshot: () => (opened.length > 0 ? [{ sessionId: currentSessionId, tabId: 'native-canvas-a', kind: CANVAS_TAB_ID }] : []) },
      active: () => (opened.length > 0 ? { id: 'native-canvas-a', kind: CANVAS_TAB_ID } : undefined),
      openTab(kind, opts) { order.push('openTab'); opened.push({ kind, opts }) },
      isExpanded: () => true,
    }
    const flip = setTimeout(() => {
      currentSessionId = 'sess-target'
      for (const fn of [...listeners]) fn()
    }, 30)
    try {
      const ok = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-target',
        cwd: '/tmp/ws',
        canvasWorkspaceId: 'ws_target',
        alignmentTimeoutMs: 1000,
      })

      assert.equal(ok, true)
      assert.deepEqual(order, ['openTab', 'updateTab'])
      assert.equal(opened.length, 1)
      assert.equal(opened[0].opts.params.scope.sessionId, 'sess-target')
      assert.equal(updated.length, 1)
      assert.equal(updated[0].data.meta.canvasWorkspaceId, 'ws_target')
      assert.equal(updated[0].data.meta.canvasSessionId, 'sess-target')
      assert.equal(events.length, 0, '不再派发全局画布事件')
    } finally {
      clearTimeout(flip)
      bindNativeSidebar(null)
      globalThis.CustomEvent = previousCustomEvent
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })
})

describe('空会话打开应用自动全屏', () => {
  function fakeDoc({ hero }) {
    return {
      querySelector(selector) {
        if (selector === '[data-phase="hero"]') return hero ? { nodeType: 1 } : null
        return null
      },
    }
  }

  it('hero 阶段 + 中枢缝就绪：在程序化保护内调用缝一次', () => {
    const calls = []
    const guard = []
    const doc = fakeDoc({ hero: true })
    const win = {
      document: doc,
      __omnimuxEnterRightSidebarFullscreen: (arg) => { calls.push(arg); return true },
      __omnimuxTabViewport: {
        beginProgrammatic() { guard.push('begin') },
        endProgrammatic() { guard.push('end') },
      },
    }
    assert.equal(enterFullscreenWhenBlankConversation(win), true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0], doc)
    assert.deepEqual(guard, ['begin', 'end'], '必须包在调和器程序化保护内，且成对出现')
  })

  it('非 hero 阶段（已有对话）：不调用缝，返回 false', () => {
    const calls = []
    const win = {
      document: fakeDoc({ hero: false }),
      __omnimuxEnterRightSidebarFullscreen: () => { calls.push(1); return true },
    }
    assert.equal(enterFullscreenWhenBlankConversation(win), false)
    assert.equal(calls.length, 0)
  })

  it('中枢缝缺失或抛错：安静降级 false，绝不阻断', () => {
    assert.equal(enterFullscreenWhenBlankConversation({ document: fakeDoc({ hero: true }) }), false)
    const win = {
      document: fakeDoc({ hero: true }),
      __omnimuxEnterRightSidebarFullscreen: () => { throw new Error('boom') },
    }
    assert.equal(enterFullscreenWhenBlankConversation(win), false)
    assert.equal(enterFullscreenWhenBlankConversation(null), false)
  })

  it('openAppTab 在空会话页打开应用后自动全屏；非空会话不触发', () => {
    const previous = globalThis.window
    const mockService = { openTab() { return true } }
    const enterCalls = []
    const guard = []
    const makeWin = (hero) => ({
      document: fakeDoc({ hero }),
      dispatchEvent() {},
      CustomEvent: class {},
      __omnimuxEnterRightSidebarFullscreen: () => { enterCalls.push(1); return true },
      __omnimuxTabViewport: {
        beginProgrammatic() { guard.push('begin') },
        endProgrammatic() { guard.push('end') },
      },
    })
    try {
      globalThis.window = makeWin(true)
      bindNativeSidebar({ sidebarRight: mockService })
      assert.equal(openAppTab({ appId: 'hero_app' }), true)
      assert.equal(enterCalls.length, 1, '空会话页打开应用必须自动进入全屏')
      assert.deepEqual(guard, ['begin', 'end'], '自动全屏必须包在调和器程序化保护内')

      enterCalls.length = 0
      guard.length = 0
      globalThis.window = makeWin(false)
      assert.equal(openAppTab({ appId: 'active_app' }), true)
      assert.equal(enterCalls.length, 0, '已有对话时打开应用不得动布局')
      assert.deepEqual(guard, [], '非空会话不得进入程序化保护')
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
      bindNativeSidebar(null)
    }
  })
})

describe('P0 画布打开：右栏 seat 挂载后才允许 openTab（Issue #3928）', () => {
  function createMountedStore(initial) {
    let value = initial
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      set(next) {
        value = next
        for (const listener of [...listeners]) listener()
      },
    }
  }

  it('首次 openTab 被「右栏没有挂载会话」拒绝时，等 seat 挂载后重试并成功', async () => {
    const mounted = createMountedStore('sess-other')
    const opened = []
    let attempts = 0
    const started = Date.now()
    const sidebarRight = {
      mounted,
      isExpanded: () => true,
      active: () => undefined,
      openTab(kind, opts) {
        attempts += 1
        if (attempts === 1) throw new Error('sidebarRight: no session surface is mounted')
        opened.push({ kind, opts })
      },
    }
    const ctx = {
      sidebarRight,
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessionNavigation: { openSession() {} },
      t: (key) => key,
    }
    const timer = setTimeout(() => mounted.set('sess-target'), 30)
    try {
      const ok = await activateProjectCanvas(ctx, { sessionId: 'sess-target', timeoutMs: 0, alignmentTimeoutMs: 1000, seatTimeoutMs: 1000 })
      assert.equal(ok, true, 'seat 挂载后重试必须成功')
      assert.equal(attempts, 2, '必须恰好重试一次')
      assert.ok(Date.now() - started >= 30, '必须异步等待 mounted 对齐与 seat 退避重试')
      assert.equal(opened.length, 1)
      assert.equal(opened[0].opts.params.scope.sessionId, 'sess-target')
    } finally {
      clearTimeout(timer)
    }
  })

  it('两次都被拒绝时返回 false，不把宿主异常抛给点击调用方', async () => {
    const mounted = createMountedStore('sess-target')
    const ctx = {
      sidebarRight: {
        mounted,
        openTab() { throw new Error('sidebarRight: no session surface is mounted') },
      },
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessionNavigation: { openSession() {} },
      t: (key) => key,
    }
    const ok = await activateProjectCanvas(ctx, { sessionId: 'sess-target', timeoutMs: 0, alignmentTimeoutMs: 0, seatTimeoutMs: 200 })

    assert.equal(ok, false, '画布没打开必须返回失败，由调用方给出可见错误')
  })

  it('没有 mounted 读面时保持原有同步 openTab 行为', async () => {
    const opened = []
    const ok = await activateProjectCanvas({
      sidebarRight: {
        isExpanded: () => true,
        active: () => undefined,
        openTab(kind, opts) { opened.push({ kind, opts }) },
      },
      sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
      sessionNavigation: { openSession() {} },
      t: (key) => key,
    }, { sessionId: 'sess-current', timeoutMs: 0 })

    assert.equal(ok, true)
    assert.equal(opened.length, 1)
  })

  it('activateProjectCanvas and openAppTab preserve this when calling sidebarRight.active and openTabs.getSnapshot', async () => {
    const previous = globalThis.window
    const updates = []
    globalThis.window = {
      __omnimuxWorkbench: {
        updateTab(tabId, data) { updates.push({ tabId, data }); return true },
      },
    }
    const openTabs = {
      _rows: [{ sessionId: 'sess-bound', tabId: 'canvas-bound-1', kind: CANVAS_TAB_ID }],
      getSnapshot() {
        return this._rows
      },
    }
    const sidebarRight = {
      mountedSurface: {
        activeTab: undefined,
      },
      mounted: {
        getSnapshot: () => 'sess-bound',
        subscribe: () => () => {},
      },
      openTabs,
      active() {
        return this.mountedSurface.activeTab
      },
      isExpanded: () => true,
      openTab(kind) {
        this.mountedSurface.activeTab = {
          id: kind === CANVAS_TAB_ID ? 'canvas-bound-1' : 'app-bound-1',
          kind,
        }
      },
    }
    try {
      const okCanvas = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-bound',
        cwd: '/tmp/ws',
        canvasWorkspaceId: 'ws_bound',
      })
      assert.equal(okCanvas, true)
      assert.equal(updates.length, 1)
      assert.equal(updates[0].tabId, 'canvas-bound-1')

      // Fallback path: when active() returns undefined, findCanvasTabId calls openTabs.getSnapshot()
      // and must still preserve `this` on openTabs.
      sidebarRight.mountedSurface.activeTab = undefined
      sidebarRight.openTab = () => {}
      const okFallback = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs: { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) },
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-bound',
        cwd: '/tmp/ws',
        canvasWorkspaceId: 'ws_bound_fallback',
      })
      assert.equal(okFallback, true)
      assert.equal(updates.length, 2)
      assert.equal(updates[1].tabId, 'canvas-bound-1')

      sidebarRight.openTab = (kind) => {
        sidebarRight.mountedSurface.activeTab = {
          id: kind === CANVAS_TAB_ID ? 'canvas-bound-1' : 'app-bound-1',
          kind,
        }
      }
      sidebarRight.mountedSurface.activeTab = undefined
      const okApp = openAppTab(
        { appId: 'app-bound', title: 'Bound App' },
        { sidebarRight, sidebarRightTabs: { get: (id) => (id === 'omnimux-workflow:app' ? { id } : undefined) } },
      )
      assert.equal(okApp, true)
      assert.equal(updates.length, 3)
      assert.equal(updates[2].tabId, 'app-bound-1')
    } finally {
      bindNativeSidebar(null)
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('activateProjectCanvas focuses an existing canvas tab across panes/floats instead of opening a duplicate', async () => {
    const previous = globalThis.window
    const updates = []
    const opened = []
    const focused = []
    globalThis.window = {
      __omnimuxWorkbench: {
        updateTab(tabId, patch) { updates.push({ tabId, patch }) },
        setConversationCollapsed() {},
        setFocus() {},
      },
    }
    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-reuse', subscribe: () => () => {} },
      openTabs: {
        getSnapshot: () => [{ sessionId: 'sess-reuse', tabId: 'canvas-existing', kind: CANVAS_TAB_ID }],
      },
      active: () => ({ id: 'other-tab', kind: 'guide' }),
      focus(tabId, options) { focused.push({ tabId, options }) },
      openTab(kind, opts) { opened.push({ kind, opts }) },
      isExpanded: () => true,
    }
    const sidebarRightTabs = { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) }
    try {
      const ok = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs,
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-reuse',
        cwd: '/tmp/ws',
        canvasWorkspaceId: 'ws_target',
        pageId: 'page_target',
      })
      assert.equal(ok, true)
      assert.equal(opened.length, 0)
      assert.deepEqual(focused, [{ tabId: 'canvas-existing', options: { reveal: true } }])
      assert.equal(updates.length, 1)
      assert.equal(updates[0].tabId, 'canvas-existing')
      assert.equal(updates[0].patch.meta.canvasWorkspaceId, 'ws_target')
      assert.equal(updates[0].patch.meta.pageId, 'page_target')
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })

  it('activateProjectCanvas retries focus on SEAT_UNMOUNTED and preserves collapsed dock for floating canvas', async () => {
    const previous = globalThis.window
    let toggleCalls = 0
    let focusAttempts = 0
    const opened = []
    const dom = new JSDOM(`
      <div data-sidebar-right-session="other-session">
        <div data-dockkit-host="float">
          <section data-dockkit-float="pane-other" data-dockkit-content="canvas-float"></section>
        </div>
      </div>
      <div data-sidebar-right-session="sess-float" id="sess-float-root">
        <div data-dockkit-host="float">
          <section data-dockkit-float="pane-float" data-dockkit-content="canvas-float"></section>
        </div>
      </div>
    `)
    assert.equal(dom.window.document.querySelectorAll('[data-dockkit-host="float"][data-dockkit-content]').length, 0)
    globalThis.window = {
      document: dom.window.document,
      __omnimuxWorkbench: {
        updateTab() {},
        setConversationCollapsed() {},
        setFocus() {},
      },
    }
    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-float', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [{ sessionId: 'sess-float', tabId: 'canvas-float', kind: CANVAS_TAB_ID }] },
      active: () => undefined,
      focus() {
        focusAttempts += 1
        if (focusAttempts === 1) throw new Error('sidebarRight: no session surface is mounted')
      },
      openTab(kind, opts) { opened.push({ kind, opts }) },
      isExpanded: () => false,
      toggleExpanded() { toggleCalls += 1 },
    }
    const sidebarRightTabs = { get: (id) => (id === CANVAS_TAB_ID ? { id } : undefined) }
    try {
      const ok = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs,
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-float',
        cwd: '/tmp/ws',
        seatTimeoutMs: 400,
      })
      assert.equal(ok, true)
      assert.equal(focusAttempts, 2)
      assert.equal(opened.length, 0)
      assert.equal(toggleCalls, 0)

      // Negative control: other-session float with same tabId must NOT suppress expanding sess-float's dock.
      dom.window.document.getElementById('sess-float-root').innerHTML =
        '<div data-dockkit-host="dock"><section data-dockkit-pane="pane-d" data-dockkit-content="canvas-float"></section></div>'
      const okDock = await activateProjectCanvas({
        sidebarRight,
        sidebarRightTabs,
        sessionNavigation: { openSession() {} },
        t: (key) => key,
      }, {
        sessionId: 'sess-float',
        cwd: '/tmp/ws',
        seatTimeoutMs: 400,
      })
      assert.equal(okDock, true)
      assert.equal(toggleCalls, 1)
    } finally {
      if (previous === undefined) delete globalThis.window
      else globalThis.window = previous
    }
  })
})
