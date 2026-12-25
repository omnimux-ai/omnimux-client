import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  clearPendingNativeOpensForTests,
  flushPendingNativeOpens,
  queueNativeBackgroundOpen,
} from './host-adapter.js'
import {
  installWorkbenchGlobal,
  resetWorkbenchForTests,
} from '../workbench.js'
import { getUiContext } from './context.js'
import {
  closeWorkbenchTab,
  isWorkbenchOpen,
  openWorkbench,
  sweepRetiredWorkbenchTabs,
} from './sidebar-controller.js'
import { setWorkbenchFocus } from './split-focus-width.js'

function makeNativeEnv({ initialMounted = 's-1', tabs = [], openTabs = [] } = {}) {
  let mountedId = initialMounted
  let expanded = false
  let fullscreen = false
  const mountedListeners = new Set()
  const openTabsList = [...openTabs]
  const registered = new Map(tabs.map((kind) => [kind, { id: `omnimux-tab:${kind}`, kind }]))
  const calls = { openTab: [], close: [], toggleExpanded: 0, enterFullscreen: 0, exitFullscreen: 0 }

  const sidebarRight = {
    mounted: {
      getSnapshot: () => mountedId,
      subscribe(fn) {
        mountedListeners.add(fn)
        return () => mountedListeners.delete(fn)
      },
    },
    openTabs: {
      getSnapshot: () => [...openTabsList],
      subscribe: () => () => {},
    },
    active() {
      const current = openTabsList.find((row) => row.sessionId === mountedId)
      return current ? { id: current.tabId, kind: current.kind, title: current.title || current.kind } : undefined
    },
    openTab(kind, opts) {
      calls.openTab.push({ kind, opts, sessionId: mountedId })
      const tabId = `native:${kind}:${calls.openTab.length}`
      openTabsList.push({ sessionId: mountedId, tabId, kind, contentId: `page://${kind}` })
      expanded = true
    },
    close(tabId) {
      calls.close.push(tabId)
      const idx = openTabsList.findIndex((row) => row.tabId === tabId)
      if (idx >= 0) openTabsList.splice(idx, 1)
    },
    isExpanded: () => expanded,
    toggleExpanded() {
      calls.toggleExpanded += 1
      expanded = !expanded
    },
    isFullscreen: () => fullscreen,
    enterFullscreen() {
      calls.enterFullscreen += 1
      fullscreen = true
      expanded = true
    },
    exitFullscreen() {
      calls.exitFullscreen += 1
      fullscreen = false
    },
    setMounted(next) {
      mountedId = next
      for (const fn of mountedListeners) fn()
    },
    setExpanded(next) { expanded = next },
  }

  const sidebarRightTabs = {
    get: (kind) => registered.get(kind),
  }

  const sessions = {
    list: {
      getSnapshot: () => ({ current: mountedId, ids: ['s-1', 's-2'], byId: { 's-1': {}, 's-2': {} } }),
    },
  }

  return { sidebarRight, sidebarRightTabs, sessions, calls, openTabsList }
}

describe('native-first dual-stack workbench', () => {
  let prevWindow

  beforeEach(() => {
    prevWindow = globalThis.window
    globalThis.window = {
      document: {
        documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} }, hasAttribute: () => false, getAttribute: () => null },
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      dispatchEvent() {},
      CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    }
    resetWorkbenchForTests(globalThis.window)
    clearPendingNativeOpensForTests()
    installWorkbenchGlobal(globalThis.window)
  })

  afterEach(() => {
    resetWorkbenchForTests(globalThis.window)
    clearPendingNativeOpensForTests()
    globalThis.window = prevWindow
  })

  it('opens natively registered tabs via sidebarRight without calling betterSidebar', async () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({
      tabs: ['omnimux-assets:library'],
    })
    let legacyCalls = 0
    const betterSidebar = {
      getTab: () => undefined,
      openTab: () => { legacyCalls += 1 },
      getSnapshot: () => ({ sessionId: 's-1', state: {} }),
    }
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions, betterSidebar })

    const ok = await openWorkbench({
      tabId: 'omnimux-assets:library',
      title: '资产库',
      meta: { filterType: 'character' },
      preserveLayout: true,
    })
    assert.equal(ok, true)
    assert.equal(legacyCalls, 0)
    assert.equal(calls.openTab.length, 1)
    assert.equal(calls.openTab[0].kind, 'omnimux-assets:library')
    assert.deepEqual(calls.openTab[0].opts, {
      params: { title: '资产库', meta: { filterType: 'character' } },
    })
    assert.equal(isWorkbenchOpen('omnimux-assets:library'), true)
    assert.equal(closeWorkbenchTab('omnimux-assets:library'), true)
    assert.equal(calls.close.length, 1)
    assert.equal(isWorkbenchOpen('omnimux-assets:library'), false)
  })

  it('falls back to betterSidebar when tab kind is not registered natively yet', async () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({ tabs: [] })
    const legacyOpened = []
    const betterSidebar = {
      getTab: (id) => (id === 'omnimux-social:workbench' ? { id, title: 'Social' } : undefined),
      openTab: (payload, scope) => { legacyOpened.push({ payload, scope }); return true },
      getSnapshot: () => ({ sessionId: 's-1', state: { panelOpen: true, splits: { kind: 'leaf', id: 'p', tabs: [] } } }),
    }
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions, betterSidebar })

    const ok = await openWorkbench({ tabId: 'omnimux-social:workbench', preserveLayout: true })
    assert.equal(ok, true)
    assert.equal(calls.openTab.length, 0)
    assert.equal(legacyOpened.length, 1)
    assert.equal(legacyOpened[0].payload.type, 'omnimux-social:workbench')
  })

  it('queues background native opens for non-mounted sessions and flushes only when that session mounts', () => {
    const { sidebarRight, sidebarRightTabs, calls } = makeNativeEnv({
      initialMounted: 's-1',
      tabs: ['omnimux-clip:studio'],
    })
    assert.equal(queueNativeBackgroundOpen({
      sessionId: 's-2',
      kind: 'omnimux-clip:studio',
      params: { title: 'Clip A', meta: { projectId: 'p-1' } },
      dedupeKey: 'clip:p-1',
    }), true)
    assert.equal(flushPendingNativeOpens('s-1', { sidebarRight, sidebarRightTabs }), 0)
    assert.equal(flushPendingNativeOpens('s-2', { sidebarRight, sidebarRightTabs }), 0)
    assert.equal(calls.openTab.length, 0)

    sidebarRight.setMounted('s-2')
    assert.equal(flushPendingNativeOpens('s-2', { sidebarRight, sidebarRightTabs }), 1)
    assert.equal(calls.openTab.length, 1)
    assert.equal(calls.openTab[0].sessionId, 's-2')
    assert.equal(calls.openTab[0].kind, 'omnimux-clip:studio')
    assert.equal(flushPendingNativeOpens('s-2', { sidebarRight, sidebarRightTabs }), 0)
  })

  it('sweeps retired tab kinds from native openTabs', () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls, openTabsList } = makeNativeEnv({
      openTabs: [
        { sessionId: 's-1', tabId: 't-retired', kind: 'omnimux-forms:tasks', contentId: 'page://r' },
        { sessionId: 's-1', tabId: 't-live', kind: 'omnimux-assets:library', contentId: 'page://a' },
      ],
    })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })
    assert.deepEqual(calls.close, ['t-retired'])
    assert.equal(openTabsList.length, 1)

    openTabsList.push({ sessionId: 's-1', tabId: 't-retired-2', kind: 'omnimux-device:library', contentId: 'page://r2' })
    const closed = sweepRetiredWorkbenchTabs(null)
    assert.equal(closed, 1)
    assert.deepEqual(calls.close, ['t-retired', 't-retired-2'])
  })

  it('switches chat/gui/split focus natively without attached better-sidebar store or recursion', () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv()
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

    assert.equal(setWorkbenchFocus('gui', null), true)
    assert.equal(calls.enterFullscreen, 1)
    assert.equal(sidebarRight.isFullscreen(), true)

    assert.equal(setWorkbenchFocus('split', null), true)
    assert.equal(calls.exitFullscreen, 1)
    assert.equal(sidebarRight.isFullscreen(), false)

    assert.equal(setWorkbenchFocus('chat', null), true)
    assert.equal(sidebarRight.isExpanded(), false)

    // With no fullscreen button and no sidebarRight.enterFullscreen, gui must not recurse.
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight: null, sidebarRightTabs, sessions })
    assert.equal(setWorkbenchFocus('gui', null), false)
  })

  it('projects native openTabs and overlay titles into getUiContext()', () => {
    const { sidebarRight, sidebarRightTabs, sessions } = makeNativeEnv({
      openTabs: [
        { sessionId: 's-1', tabId: 'tab-app-1', kind: 'omnimux-workflow:app', contentId: 'page://app/1' },
        { sessionId: 's-1', tabId: 'tab-assets', kind: 'omnimux-assets:library', contentId: 'page://assets' },
      ],
    })
    sidebarRight.setExpanded(true)
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })
    globalThis.window.__omnimuxWorkbench.updateTab('tab-app-1', { title: 'My Custom App' })

    const env = getUiContext()
    assert.equal(env.surface.panelOpen, true)
    assert.equal(env.surface.openedTabs.length, 2)
    assert.equal(env.surface.openedTabs[0].title, 'My Custom App')
    assert.equal(env.surface.openedTabs[1].title, '资产库')
  })

  it('clears an existing product stage and still enters native fullscreen for gui-mode native tabs', async () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({
      tabs: ['omnimux-assets:library'],
    })
    globalThis.window.document.documentElement.dataset.dshProductStage = 'omnimux-assets'
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

    const ok = await openWorkbench({
      tabId: 'omnimux-assets:library',
      focus: 'gui',
      timeoutMs: 100,
    })
    assert.equal(ok, true)
    assert.equal(globalThis.window.document.documentElement.dataset.dshProductStage, undefined)
    assert.equal(calls.openTab.length, 1)
    assert.equal(calls.enterFullscreen, 1)
    assert.equal(sidebarRight.isFullscreen(), true)
  })

  it('prefers native tab when registered asynchronously even while betterSidebar is mounted', async () => {
    const { sidebarRight, sessions, calls } = makeNativeEnv({ tabs: [] })
    const registered = new Map()
    const sidebarRightTabs = { get: (kind) => registered.get(kind) }
    let legacyCalls = 0
    const betterSidebar = {
      getTab: () => undefined,
      openTab: () => { legacyCalls += 1 },
      getSnapshot: () => ({ sessionId: 's-1', state: {} }),
    }
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions, betterSidebar })

    const timer = setTimeout(() => {
      registered.set('omnimux-assets:library', { id: 'omnimux-tab:omnimux-assets:library', kind: 'omnimux-assets:library' })
    }, 60)
    try {
      const ok = await openWorkbench({
        tabId: 'omnimux-assets:library',
        preserveLayout: true,
        timeoutMs: 500,
      })
      assert.equal(ok, true)
      assert.equal(legacyCalls, 0)
      assert.equal(calls.openTab.length, 1)
      assert.equal(calls.openTab[0].kind, 'omnimux-assets:library')
    } finally {
      clearTimeout(timer)
    }
  })

  it('retries flushPendingNativeOpens automatically when mounted fires before session seat renders', async () => {
    const { sidebarRight, sidebarRightTabs, calls } = makeNativeEnv({
      initialMounted: 's-1',
      tabs: ['omnimux-clip:studio'],
    })
    let seatReady = false
    const origOpenTab = sidebarRight.openTab.bind(sidebarRight)
    sidebarRight.openTab = (kind, opts) => {
      if (!seatReady) throw new Error('sidebarRight: no session surface is mounted')
      return origOpenTab(kind, opts)
    }
    queueNativeBackgroundOpen({
      sessionId: 's-2',
      kind: 'omnimux-clip:studio',
      params: { title: 'Queued Clip' },
      dedupeKey: 'clip:q1',
    })
    sidebarRight.setMounted('s-2')
    assert.equal(flushPendingNativeOpens('s-2', { sidebarRight, sidebarRightTabs }), 0)
    assert.equal(calls.openTab.length, 0)

    seatReady = true
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(calls.openTab.length, 1)
    assert.equal(calls.openTab[0].kind, 'omnimux-clip:studio')
  })

  it('returns false instead of rejecting on non-seat openTab errors and prefers active id in multi-instance getUiContext()', async () => {
    const { sidebarRight, sidebarRightTabs, sessions } = makeNativeEnv({
      tabs: ['omnimux-workflow:app'],
      openTabs: [
        { sessionId: 's-1', tabId: 'app-tab-1', kind: 'omnimux-workflow:app', contentId: 'page://app/1' },
        { sessionId: 's-1', tabId: 'app-tab-2', kind: 'omnimux-workflow:app', contentId: 'page://app/2' },
      ],
    })
    sidebarRight.setExpanded(true)
    sidebarRight.active = () => ({ id: 'app-tab-2', kind: 'omnimux-workflow:app', title: 'App Two' })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })
    globalThis.window.__omnimuxWorkbench.updateTab('app-tab-1', { title: 'App One' })
    globalThis.window.__omnimuxWorkbench.updateTab('app-tab-2', { title: 'App Two' })

    const env = getUiContext()
    assert.equal(env.surface.title, 'App Two')

    sidebarRight.openTab = () => { throw new Error('unloaded during open') }
    const ok = await openWorkbench({ tabId: 'omnimux-workflow:app', preserveLayout: true, timeoutMs: 50 })
    assert.equal(ok, false)
  })

  it('does not mark legacy betterSidebar swept when only native retired tabs closed', () => {
    const { sidebarRight, sidebarRightTabs, sessions } = makeNativeEnv({
      openTabs: [{ sessionId: 's-1', tabId: 't-native-retired', kind: 'omnimux-forms:tasks', contentId: 'page://r' }],
    })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })
    const legacyService = {
      getSnapshot: () => ({ sessionId: 's-1', state: { splits: { kind: 'leaf', id: 'p', tabs: [] } } }),
      closeTab: () => {},
    }
    sweepRetiredWorkbenchTabs(legacyService)
    assert.equal(legacyService.__omnimuxRetiredTabsSweptSessions?.has('s-1') ?? false, false)
  })
})
