import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  clearNativeTabDedupeKeysForTests,
  registerNativeTabDedupeKey,
} from '@omnimux/client-shared/native-workbench-tab'
import { installWorkbenchGlobal, resetWorkbenchForTests } from '../workbench.js'
import {
  bindWorkbenchDeps,
  clearPendingNativeOpensForTests,
  flushPendingNativeOpens,
  queueNativeBackgroundOpen,
} from './host-adapter.js'
import { openWorkbench } from './sidebar-controller.js'
import { clearSessionSingletonRetries, reconcileSessionSingletonTabs } from './session-singleton.js'

function createSimulatedHost({ initialMounted = 's-1', tabs = [] } = {}) {
  let mountedId = initialMounted
  let expanded = false
  let activeId
  let nextSeq = 1
  const openTabsList = [...tabs]
  const openTabsListeners = new Set()
  const mountedListeners = new Set()
  const calls = { openTab: [], focus: [], close: [] }

  const registry = {
    get: (kind) => ({
      'omnimux-assets:library': { id: 'omnimux-tab:omnimux-assets:library', kind, multiple: false },
      'omnimux-workflow:canvas': { id: 'omnimux-tab:omnimux-workflow:canvas', kind, multiple: false },
      'omnimux-clip:studio': { id: 'omnimux-tab:omnimux-clip:studio', kind, multiple: true },
      guide: { id: '@deepseek-ai/dsh-client-ui-sidebar-right/guide', kind: 'guide' },
      text: { id: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview', kind: 'text' },
      browser: { id: '@deepseek-ai/dsh-client-ui-sidebar-browser', kind: 'browser', multiple: true },
      terminal: { id: '@deepseek-ai/dsh-client-ui-sidebar-terminal', kind: 'terminal', multiple: true },
    }[kind]),
  }

  const notifyOpenTabs = () => {
    for (const fn of openTabsListeners) fn()
  }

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
      subscribe(fn) {
        openTabsListeners.add(fn)
        return () => openTabsListeners.delete(fn)
      },
    },
    active() {
      const hit = openTabsList.find((row) => row.sessionId === mountedId && row.tabId === activeId)
      return hit ? { id: hit.tabId, kind: hit.kind, title: hit.kind } : undefined
    },
    openTab(kind, opts) {
      calls.openTab.push({ kind, opts, sessionId: mountedId })
      const tabId = `tab-${nextSeq++}`
      openTabsList.push({
        sessionId: mountedId,
        tabId,
        kind,
        contentId: `sidebar://${kind}`,
      })
      activeId = tabId
      expanded = true
      notifyOpenTabs()
    },
    focus(tabId, options) {
      calls.focus.push({ tabId, options })
      activeId = tabId
      if (options?.reveal) expanded = true
    },
    close(tabId) {
      calls.close.push(tabId)
      const idx = openTabsList.findIndex((row) => row.sessionId === mountedId && row.tabId === tabId)
      if (idx >= 0) {
        openTabsList.splice(idx, 1)
        if (activeId === tabId) activeId = openTabsList.find((row) => row.sessionId === mountedId)?.tabId
        notifyOpenTabs()
      }
    },
    isExpanded: () => expanded,
    toggleExpanded() { expanded = !expanded },
    isFullscreen: () => false,
    enterFullscreen() { expanded = true },
    exitFullscreen() {},
    injectDuplicate(kind, sessionId = mountedId, { activate = false } = {}) {
      const tabId = `dup-${nextSeq++}`
      openTabsList.push({ sessionId, tabId, kind, contentId: `sidebar://${kind}` })
      if (activate) activeId = tabId
      notifyOpenTabs()
      return tabId
    },
    switchSession(nextSessionId) {
      mountedId = nextSessionId
      activeId = openTabsList.find((row) => row.sessionId === mountedId)?.tabId
      for (const fn of mountedListeners) fn()
    },
  }

  const sessions = {
    list: {
      getSnapshot: () => ({ current: mountedId, ids: ['s-1', 's-2'], byId: { 's-1': {}, 's-2': {} } }),
    },
  }

  const unsub = sidebarRight.openTabs.subscribe(() => {
    const sid = sidebarRight.mounted.getSnapshot()
    if (sid) reconcileSessionSingletonTabs({ sessionId: sid, sidebarRight, sidebarRightTabs: registry })
  })

  return { sidebarRight, registry, sessions, calls, openTabsList, dispose: unsub }
}

describe('E2E: session-wide singleton workbench tab lifecycle', () => {
  let prevWindow

  beforeEach(() => {
    prevWindow = globalThis.window
    const attrs = new Map()
    globalThis.window = {
      document: {
        documentElement: {
          dataset: {},
          style: { setProperty() {}, removeProperty() {} },
          hasAttribute: (name) => attrs.has(name),
          getAttribute: (name) => attrs.get(name) ?? null,
          setAttribute: (name, value) => { attrs.set(name, String(value)) },
          removeAttribute: (name) => { attrs.delete(name) },
        },
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      dispatchEvent() {},
      CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    }
    resetWorkbenchForTests(globalThis.window)
    clearPendingNativeOpensForTests()
    clearNativeTabDedupeKeysForTests()
    installWorkbenchGlobal(globalThis.window)
  })

  afterEach(() => {
    resetWorkbenchForTests(globalThis.window)
    clearPendingNativeOpensForTests()
    clearNativeTabDedupeKeysForTests()
    globalThis.window = prevWindow
  })

  it('prevents duplicate singleton tabs across repeated opens, background queue flush, and injected split/float duplicates while preserving built-in and multiple:true tabs', async () => {
    const host = createSimulatedHost({ initialMounted: 's-1' })
    const disposeDedupe = registerNativeTabDedupeKey(
      'omnimux-clip:studio',
      (tab) => (tab?.meta?.clip?.projectId ? `clip:${tab.meta.clip.projectId}` : undefined),
    )
    bindWorkbenchDeps({
      sidebarRight: host.sidebarRight,
      sidebarRightTabs: host.registry,
      sessions: host.sessions,
    })

    try {
      // 1. Open built-in multi-instance tabs and a multiple:true clip tab
      host.sidebarRight.openTab('text')
      host.sidebarRight.openTab('text')
      host.sidebarRight.openTab('browser')
      host.sidebarRight.openTab('browser')
      host.sidebarRight.openTab('terminal')
      host.sidebarRight.openTab('terminal')
      host.sidebarRight.openTab('omnimux-clip:studio')
      host.sidebarRight.openTab('omnimux-clip:studio')

      // 2. Open single-page assets tab twice via openWorkbench
      assert.equal(await openWorkbench({ tabId: 'omnimux-assets:library', title: 'Assets 1', preserveLayout: true }), true)
      const firstAssetId = host.openTabsList.find((row) => row.kind === 'omnimux-assets:library').tabId
      assert.equal(await openWorkbench({ tabId: 'omnimux-assets:library', title: 'Assets 2', preserveLayout: true }), true)
      assert.equal(host.openTabsList.filter((row) => row.kind === 'omnimux-assets:library').length, 1)
      assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay(firstAssetId)?.title, 'Assets 2')

      // 3. Inject an active duplicate (simulating split/float race); reconciler keeps active and closes the older copy
      const dupAssetId = host.sidebarRight.injectDuplicate('omnimux-assets:library', 's-1', { activate: true })
      assert.equal(host.openTabsList.filter((row) => row.kind === 'omnimux-assets:library').length, 1)
      assert.equal(host.openTabsList.find((row) => row.kind === 'omnimux-assets:library').tabId, dupAssetId)
      assert.ok(host.calls.close.includes(firstAssetId))

      // 4. Queue background open for same session & kind; flush focuses existing tab instead of creating a duplicate
      const openCallsBeforeFlush = host.calls.openTab.length
      queueNativeBackgroundOpen({
        sessionId: 's-1',
        kind: 'omnimux-assets:library',
        params: { title: 'Assets From Queue' },
      })
      assert.equal(flushPendingNativeOpens('s-1'), 1)
      assert.equal(host.calls.openTab.length, openCallsBeforeFlush)
      assert.equal(host.openTabsList.filter((row) => row.kind === 'omnimux-assets:library').length, 1)
      assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay(dupAssetId)?.title, 'Assets From Queue')

      // 5. Verify built-in and multiple:true tabs were never touched
      assert.equal(host.openTabsList.filter((row) => row.kind === 'text').length, 2)
      assert.equal(host.openTabsList.filter((row) => row.kind === 'browser').length, 2)
      assert.equal(host.openTabsList.filter((row) => row.kind === 'terminal').length, 2)
      assert.equal(host.openTabsList.filter((row) => row.kind === 'omnimux-clip:studio').length, 2)
    } finally {
      disposeDedupe()
      clearSessionSingletonRetries()
      host.dispose()
    }
  })

  it('recovers persisted duplicates after delayed seat adoption and late tab registration', async () => {
    let adopted = false
    let assetsRegistered = false
    const tabListeners = new Set()
    const registry = {
      get: (kind) => (assetsRegistered && kind === 'omnimux-assets:library'
        ? { id: 'omnimux-tab:omnimux-assets:library', kind, multiple: false }
        : undefined),
      subscribe(fn) {
        tabListeners.add(fn)
        return () => tabListeners.delete(fn)
      },
      registerAssets() {
        assetsRegistered = true
        for (const fn of tabListeners) fn()
      },
    }
    const host = createSimulatedHost({
      initialMounted: 's-persisted',
      tabs: [
        { sessionId: 's-persisted', tabId: 'persisted-a', kind: 'omnimux-assets:library' },
        { sessionId: 's-persisted', tabId: 'persisted-b', kind: 'omnimux-assets:library' },
      ],
    })
    const realClose = host.sidebarRight.close.bind(host.sidebarRight)
    host.sidebarRight.close = (tabId) => {
      if (!adopted) throw new Error('sidebarRight: no session surface is mounted')
      realClose(tabId)
    }
    const unsubTabs = registry.subscribe(() => {
      reconcileSessionSingletonTabs({
        sessionId: host.sidebarRight.mounted.getSnapshot(),
        sidebarRight: host.sidebarRight,
        getSidebarRightTabs: () => registry,
      })
    })
    try {
      // Simulate plugin registering after sidebarRightTabs service exists while seat is not yet adopted
      registry.registerAssets()
      assert.equal(host.openTabsList.length, 2)
      adopted = true
      await new Promise((r) => setTimeout(r, 90))
      assert.equal(host.openTabsList.length, 1)
      assert.equal(host.openTabsList[0].tabId, 'persisted-a')
    } finally {
      unsubTabs()
      clearSessionSingletonRetries()
      host.dispose()
    }
  })
})
