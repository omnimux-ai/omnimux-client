import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  bindWorkbenchDeps,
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

  it('opens natively registered tabs via sidebarRight', async () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({
      tabs: ['omnimux-assets:library'],
    })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

    const ok = await openWorkbench({
      tabId: 'omnimux-assets:library',
      title: '资产库',
      meta: { filterType: 'character' },
      preserveLayout: true,
    })
    assert.equal(ok, true)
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

  it('returns false when tab kind is not registered natively', async () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({ tabs: [] })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

    const ok = await openWorkbench({ tabId: 'omnimux-social:workbench', preserveLayout: true, timeoutMs: 0 })
    assert.equal(ok, false)
    assert.equal(calls.openTab.length, 0)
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
    const closed = sweepRetiredWorkbenchTabs()
    assert.equal(closed, 1)
    assert.deepEqual(calls.close, ['t-retired', 't-retired-2'])
  })

  it('switches chat/gui/split focus natively without attached better-sidebar store or recursion', () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv()
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

    assert.equal(setWorkbenchFocus('gui'), true)
    assert.equal(calls.enterFullscreen, 1)
    assert.equal(sidebarRight.isFullscreen(), true)

    assert.equal(setWorkbenchFocus('split'), true)
    assert.equal(calls.exitFullscreen, 1)
    assert.equal(sidebarRight.isFullscreen(), false)

    assert.equal(setWorkbenchFocus('chat'), true)
    assert.equal(sidebarRight.isExpanded(), false)

    // With no fullscreen button and no sidebarRight.enterFullscreen, gui must not recurse.
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight: null, sidebarRightTabs, sessions })
    assert.equal(setWorkbenchFocus('gui'), false)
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

  it('prefers native tab when registered asynchronously', async () => {
    const { sidebarRight, sessions, calls } = makeNativeEnv({ tabs: [] })
    const registered = new Map()
    const sidebarRightTabs = { get: (kind) => registered.get(kind) }
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })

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

  it('sweeps retired native tabs without mutating unrelated objects', () => {
    const { sidebarRight, sidebarRightTabs, sessions, calls } = makeNativeEnv({
      openTabs: [{ sessionId: 's-1', tabId: 't-native-retired', kind: 'omnimux-forms:tasks', contentId: 'page://r' }],
    })
    globalThis.window.__omnimuxWorkbench.bind({ sidebarRight, sidebarRightTabs, sessions })
    const unrelated = { marker: true }
    assert.equal(sweepRetiredWorkbenchTabs(unrelated), 0)
    assert.deepEqual(calls.close, ['t-native-retired'])
    assert.equal(unrelated.marker, true)
  })

  it('Issue #1881: scopes __omnimuxWorkbench overlay APIs by sessionId and defaults omitted sessionId to currentSessionId', () => {
    const { sidebarRight, sidebarRightTabs, sessions } = makeNativeEnv({
      initialMounted: 's-1',
      openTabs: [
        { sessionId: 's-1', tabId: 'tab1', kind: 'omnimux-workflow:library', contentId: 'sidebar://omnimux-workflow:library' },
        { sessionId: 's-2', tabId: 'tab1', kind: 'omnimux-workflow:canvas', contentId: 'sidebar://omnimux-workflow:canvas' },
        { sessionId: 's-2', tabId: 'tab2', kind: 'omnimux-workflow:library', contentId: 'sidebar://omnimux-workflow:library' },
      ],
    })
    sidebarRight.setExpanded(true)
    const wb = globalThis.window.__omnimuxWorkbench
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })

    const ac1 = new AbortController()
    const ac2 = new AbortController()
    assert.equal(wb.syncNativeTabNavigation('tab1', { revision: 1, params: { title: '项目', meta: { origin: 's1' } } }, ac1.signal, 's-1'), true)
    assert.equal(wb.syncNativeTabNavigation('tab1', { revision: 1, params: { title: '创作画布', meta: { origin: 's2' } } }, ac2.signal, 's-2'), true)
    assert.equal(wb.syncNativeTabNavigation('tab2', { revision: 1, params: { title: '项目' } }, new AbortController().signal, 's-2'), true)

    // Switch active session to s-2 and verify omitted sessionId scopes to s-2 only.
    sidebarRight.setMounted('s-2')
    assert.equal(wb.updateTab('tab1', { meta: { activeOnly: true } }), true)
    assert.equal(wb.getTabOverlay('tab1', 's-1').title, '项目')
    assert.equal(wb.getTabOverlay('tab1', 's-1').meta.activeOnly, undefined)
    assert.equal(wb.getTabOverlay('tab1', 's-2').title, '创作画布')
    assert.equal(wb.getTabOverlay('tab1', 's-2').meta.activeOnly, true)

    // getUiContext() must read s-2 tab titles without inheriting s-1's tab1.
    const env = getUiContext()
    assert.deepEqual(env.surface.openedTabs.map((row) => row.title), ['创作画布', '项目'])

    // Aborting s-1 tab1 must leave s-2 tab1 intact.
    ac1.abort()
    assert.equal(wb.getTabOverlay('tab1', 's-1'), undefined)
    assert.equal(wb.getTabOverlay('tab1', 's-2').title, '创作画布')
    ac2.abort()
  })
})
