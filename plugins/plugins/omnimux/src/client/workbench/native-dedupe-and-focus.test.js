import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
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
import { createEventsClient } from '../events-client.js'
import { openWorkbench } from './sidebar-controller.js'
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

describe('native dedupeKey, rebound retry, and focus session fallback', () => {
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
    installWorkbenchGlobal(globalThis.window)
  })

  afterEach(() => {
    resetWorkbenchForTests(globalThis.window)
    clearPendingNativeOpensForTests()
    globalThis.window = prevWindow
  })

  it('does not reopen the panel when it collapses while the growth review waits for a native seat', async (t) => {
    const tabId = 'omnimux-social:workbench'
    const env = makeNativeEnv({ tabs: [tabId] })
    const { sidebarRight, calls } = env
    sidebarRight.setExpanded(true)
    const open = sidebarRight.openTab
    let attempts = 0
    sidebarRight.openTab = (kind, options) => {
      if (++attempts === 1) {
        sidebarRight.setExpanded(false)
        throw new Error('sidebarRight: no session surface is mounted')
      }
      open(kind, options)
    }
    bindWorkbenchDeps(env)
    const acks = []
    const client = createEventsClient({
      getWorkbench: () => ({
        open: openWorkbench,
        getCurrentSessionId: () => 's-1',
        getUiContext: () => ({ sessionId: 's-1', surface: { tabId, panelOpen: sidebarRight.isExpanded() } }),
      }),
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
    })
    t.after(() => client.disconnect())
    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { tabId, sessionId: 's-1', requestId: 'delayed-review', view: { pageId: 'analytics' } },
    })
    assert.equal(attempts, 1)
    assert.equal(calls.openTab.length, 0)
    assert.equal(sidebarRight.isExpanded(), false)
    assert.equal(acks[0].applied, false)
    assert.equal(acks[0].background, true)
  })

  it('focuses existing multiple:true tab on matching dedupeKey and opens second tab on different projectId', async () => {
    const { sidebarRight, sessions, calls, openTabsList } = makeNativeEnv({
      tabs: [],
    })
    const focused = []
    sidebarRight.focus = (tabId) => { focused.push(tabId) }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-test:multi'
        ? { id: `omnimux-tab:${kind}`, kind, multiple: true }
        : undefined),
    }
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })
    const disposeDedupe = globalThis.window.__omnimuxWorkbench.registerTabDedupeKey(
      'omnimux-test:multi',
      (tab) => (tab?.meta?.clip?.projectId ? `clip:${tab.meta.clip.projectId}` : undefined),
    )

    try {
      const firstOk = await openWorkbench({
        tabId: 'omnimux-test:multi',
        title: 'Project A',
        meta: { clip: { mode: 'standalone', projectId: 'proj-a' } },
        preserveLayout: true,
      })
      assert.equal(firstOk, true)
      assert.equal(calls.openTab.length, 1)
      const firstTabId = openTabsList[0].tabId

      // Re-opening same projectId focuses existing tab and updates overlay instead of minting a duplicate.
      const dupOk = await openWorkbench({
        tabId: 'omnimux-test:multi',
        title: 'Project A Updated',
        meta: { clip: { mode: 'standalone', projectId: 'proj-a', requestId: 'r2' } },
        preserveLayout: true,
      })
      assert.equal(dupOk, true)
      assert.equal(calls.openTab.length, 1)
      assert.deepEqual(focused, [firstTabId])
      assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay(firstTabId)?.title, 'Project A Updated')

      // Opening a different projectId opens a second tab.
      const secondOk = await openWorkbench({
        tabId: 'omnimux-test:multi',
        title: 'Project B',
        meta: { clip: { mode: 'standalone', projectId: 'proj-b' } },
        preserveLayout: true,
      })
      assert.equal(secondOk, true)
      assert.equal(calls.openTab.length, 2)
      assert.equal(openTabsList.length, 2)
    } finally {
      disposeDedupe()
    }
  })

  it('re-reads rebound deps.sidebarRight inside flushPendingNativeOpens retry timer when called without explicit overrides', async () => {
    const first = makeNativeEnv({ initialMounted: 's-2', tabs: ['omnimux-clip:studio'] })
    first.sidebarRight.openTab = () => { throw new Error('sidebarRight: no session surface is mounted') }
    const second = makeNativeEnv({ initialMounted: 's-2', tabs: ['omnimux-clip:studio'] })
    bindWorkbenchDeps({
      sidebarRight: first.sidebarRight,
      sidebarRightTabs: first.sidebarRightTabs,
      sessions: first.sessions,
    })

    queueNativeBackgroundOpen({
      sessionId: 's-2',
      kind: 'omnimux-clip:studio',
      params: { title: 'Rebound Clip' },
      dedupeKey: 'clip:rebound',
    })
    assert.equal(flushPendingNativeOpens('s-2'), 0)

    bindWorkbenchDeps({
      sidebarRight: second.sidebarRight,
      sidebarRightTabs: second.sidebarRightTabs,
      sessions: second.sessions,
    })
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(second.calls.openTab.length, 1)
    assert.equal(second.calls.openTab[0].kind, 'omnimux-clip:studio')
  })

  it('falls back to currentSessionId() when setWorkbenchFocus runs in native-only mode', () => {
    const { sidebarRight, sidebarRightTabs, sessions } = makeNativeEnv({
      initialMounted: 's-native-1',
      openTabs: [{ sessionId: 's-native-1', tabId: 'tab-native-1', kind: 'omnimux-assets:library', contentId: 'page://a' }],
    })
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })
    assert.equal(setWorkbenchFocus('gui'), true)
    assert.equal(globalThis.window.document.documentElement.hasAttribute('data-omnimux-conversation-collapsed'), true)
  })

  it('reuses and focuses an existing single-page tab across panes/floats and updates its overlay', async () => {
    const { sidebarRight, sessions, calls, openTabsList } = makeNativeEnv({
      initialMounted: 's-1',
      tabs: [],
      openTabs: [
        { sessionId: 's-1', tabId: 'assets-float-1', kind: 'omnimux-assets:library', contentId: 'sidebar://omnimux-assets:library' },
      ],
    })
    const focusCalls = []
    sidebarRight.focus = (tabId, options) => { focusCalls.push({ tabId, options }) }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-assets:library'
        ? { id: `omnimux-tab:${kind}`, kind, multiple: false }
        : undefined),
    }
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })

    const ok = await openWorkbench({
      tabId: 'omnimux-assets:library',
      title: 'Assets Refreshed',
      meta: { section: 'generated' },
      preserveLayout: true,
    })
    assert.equal(ok, true)
    assert.equal(calls.openTab.length, 0)
    assert.deepEqual(focusCalls, [{ tabId: 'assets-float-1', options: { reveal: true } }])
    assert.equal(openTabsList.length, 1)
    assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay('assets-float-1')?.title, 'Assets Refreshed')
    assert.deepEqual(globalThis.window.__omnimuxWorkbench.getTabOverlay('assets-float-1')?.meta, { section: 'generated' })
  })

  it('flushPendingNativeOpens focuses an existing single-page tab instead of calling openTab again', () => {
    const { sidebarRight, sessions, calls } = makeNativeEnv({
      initialMounted: 's-1',
      tabs: [],
      openTabs: [
        { sessionId: 's-1', tabId: 'canvas-split-1', kind: 'omnimux-workflow:canvas', contentId: 'sidebar://omnimux-workflow:canvas' },
      ],
    })
    const focusCalls = []
    sidebarRight.focus = (tabId, options) => { focusCalls.push({ tabId, options }) }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-workflow:canvas'
        ? { id: `omnimux-tab:${kind}`, kind, multiple: false }
        : undefined),
    }
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })

    queueNativeBackgroundOpen({
      sessionId: 's-1',
      kind: 'omnimux-workflow:canvas',
      params: { title: 'Canvas Updated', meta: { pageId: 'page-2' } },
      dedupeKey: 's-1:omnimux-workflow:canvas',
    })
    const opened = flushPendingNativeOpens('s-1')
    assert.equal(opened, 1)
    assert.equal(calls.openTab.length, 0)
    assert.deepEqual(focusCalls, [{ tabId: 'canvas-split-1', options: { reveal: true } }])
    assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay('canvas-split-1')?.title, 'Canvas Updated')
    assert.deepEqual(globalThis.window.__omnimuxWorkbench.getTabOverlay('canvas-split-1')?.meta, { pageId: 'page-2' })
  })

  it('retries focus() on SEAT_UNMOUNTED and preserves collapsed docked column when reusing a floating singleton tab', async () => {
    const { sidebarRight, sessions, calls } = makeNativeEnv({
      initialMounted: 's-1',
      openTabs: [
        { sessionId: 's-1', tabId: 'tab1', kind: 'omnimux-assets:library', contentId: 'sidebar://omnimux-assets:library' },
      ],
    })
    sidebarRight.setExpanded(false)
    // Start with only another session floating tab1; s-1 mounts its float only after SEAT_UNMOUNTED resolves.
    const dom = new JSDOM(`
      <div data-sidebar-right-session="s-2">
        <div data-dockkit-host="float">
          <section data-dockkit-float="pane-f2" data-dockkit-content="tab1">
            <div data-sidebar-right-tab="tab1"></div>
          </section>
        </div>
      </div>
      <div data-sidebar-right-session="s-1" id="mount-s1"></div>
    `)
    assert.equal(dom.window.document.querySelectorAll('[data-dockkit-host="float"][data-dockkit-content]').length, 0)
    const prevDoc = globalThis.window.document
    globalThis.window.document = dom.window.document

    let focusAttempts = 0
    sidebarRight.focus = (tabId, options) => {
      focusAttempts += 1
      if (focusAttempts === 1) throw new Error('sidebarRight: no session surface is mounted')
      if (focusAttempts === 2) {
        const s1Root = dom.window.document.getElementById('mount-s1')
        s1Root.innerHTML = '<div data-dockkit-host="float"><section data-dockkit-float="pane-f1" data-dockkit-content="tab1"></section></div>'
      }
      calls.focusCalls = calls.focusCalls || []
      calls.focusCalls.push({ tabId, options })
    }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-assets:library'
        ? { id: `omnimux-tab:${kind}`, kind, multiple: false }
        : undefined),
    }
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })

    try {
      const ok = await openWorkbench({
        tabId: 'omnimux-assets:library',
        title: 'Assets Float',
        preserveLayout: true,
      })
      assert.equal(ok, true)
      assert.equal(focusAttempts, 2)
      assert.equal(calls.openTab.length, 0)
      assert.equal(calls.toggleExpanded, 0)

      // Negative control: when only s-2 floats tab1 and s-1 holds a docked tab1, docked column expands.
      dom.window.document.getElementById('mount-s1').innerHTML =
        '<div data-dockkit-host="dock"><section data-dockkit-pane="pane-d1" data-dockkit-content="tab1"></section></div>'
      const okDock = await openWorkbench({
        tabId: 'omnimux-assets:library',
        title: 'Assets Dock',
        preserveLayout: true,
      })
      assert.equal(okDock, true)
      assert.equal(calls.toggleExpanded, 1)
    } finally {
      globalThis.window.document = prevDoc
    }
  })

  it('does not hijack DSH built-in kinds (guide, text, files) as OmniMux singletons', async () => {
    const { sidebarRight, sessions, calls } = makeNativeEnv({
      initialMounted: 's-1',
      openTabs: [
        { sessionId: 's-1', tabId: 'guide-1', kind: 'guide', contentId: 'sidebar://guide' },
        { sessionId: 's-1', tabId: 'files-1', kind: 'files', contentId: 'sidebar://files' },
      ],
    })
    const focusCalls = []
    sidebarRight.focus = (tabId, options) => { focusCalls.push({ tabId, options }) }
    const builtins = new Map([
      ['guide', { id: '@deepseek-ai/dsh-client-ui-sidebar-right/guide', kind: 'guide' }],
      ['files', { id: '@deepseek-ai/dsh-client-ui-sidebar-files', kind: 'files' }],
    ])
    const sidebarRightTabs = {
      get: (kind) => builtins.get(kind),
    }
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs, sessions })

    assert.equal(await openWorkbench({ tabId: 'guide', preserveLayout: true }), true)
    queueNativeBackgroundOpen({ sessionId: 's-1', kind: 'files', dedupeKey: 's-1:files' })
    assert.equal(flushPendingNativeOpens('s-1'), 1)
    assert.equal(focusCalls.length, 0)
    assert.equal(calls.openTab.length, 2)
  })
})
