import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { createEditorSession } from './live/editor-session.js'
import { createClipPersistence } from './live/persistence.js'
import {
  bindWorkbenchDeps,
  clearPendingNativeOpensForTests,
} from '../../../omnimux/src/client/workbench/host-adapter.js'
import {
  installWorkbenchGlobal,
  openWorkbench,
  resetWorkbenchForTests,
} from '../../../omnimux/src/client/workbench.js'

function makeStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

describe('single-page Clip Studio end-to-end flow', () => {
  it('reuses one studio tab via openWorkbench, bumps metaRevision on repeat external open without requestId, and auto-saves dirty B before switching back to A', async (t) => {
    const dom = new JSDOM('<div data-sidebar-right-session="s-1"></div>', { url: 'https://example.test/' })
    const localStorage = makeStorage()
    const sessionStorage = makeStorage()
    Object.defineProperty(dom.window, 'localStorage', { value: localStorage, configurable: true })
    Object.defineProperty(dom.window, 'sessionStorage', { value: sessionStorage, configurable: true })
    const prevWindow = globalThis.window
    globalThis.window = dom.window

    const openTabsList = []
    const focusCalls = []
    let openCalls = 0
    let activeTabId = null
    const sidebarRight = {
      mounted: { getSnapshot: () => 's-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [...openTabsList], subscribe: () => () => {} },
      active: () => {
        const row = openTabsList.find((item) => item.tabId === activeTabId)
        return row ? { id: row.tabId, kind: row.kind, title: row.title } : undefined
      },
      openTab(kind, opts) {
        openCalls += 1
        const tabId = `studio-${openCalls}`
        openTabsList.push({ sessionId: 's-1', tabId, kind, title: opts?.params?.title })
        activeTabId = tabId
      },
      focus(tabId) {
        focusCalls.push(tabId)
        activeTabId = tabId
      },
      isExpanded: () => true,
      toggleExpanded() {},
    }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-clip:studio'
        ? { id: 'omnimux-tab:omnimux-clip:studio', kind, multiple: false }
        : undefined),
    }

    resetWorkbenchForTests(dom.window)
    clearPendingNativeOpensForTests()
    const wb = installWorkbenchGlobal(dom.window)
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs })

    const storage = createClipPersistence(dom.window)
    const hostWrites = []
    const revisions = new Map([['proj-a', 1], ['proj-b', 1]])
    storage.readHost = async (id) => ({ project: { id, name: id }, revision: revisions.get(id) ?? 1 })
    storage.readLocal = async () => null
    storage.writeLocal = async () => {}
    storage.writeHost = async (record) => {
      const nextRev = (revisions.get(record.project.id) ?? 0) + 1
      revisions.set(record.project.id, nextRev)
      hostWrites.push({ id: record.project.id, revision: nextRev })
      return { revision: nextRev }
    }

    let activeProjectId = null
    let dirty = false
    let onNativeChange = null
    const native = {
      projectId: () => activeProjectId,
      capture: () => (activeProjectId
        ? { project: { id: activeProjectId, name: activeProjectId }, fingerprint: `${activeProjectId}:${dirty ? '1' : '0'}`, media: {} }
        : null),
      suspend() {},
      welcome: async () => { activeProjectId = null; dirty = false },
      load: async (record) => { activeProjectId = record.project.id; dirty = false },
      subscribe: (fn) => { onNativeChange = fn; return () => { onNativeChange = null } },
      subscribeContext: () => () => {},
      isEditorReady: () => Boolean(activeProjectId),
    }

    const session = createEditorSession({
      storage,
      native,
      debounce: 60_000,
      document: dom.window.document,
      workbench: () => wb,
    })
    t.after(() => {
      session.dispose()
      resetWorkbenchForTests(dom.window)
      clearPendingNativeOpensForTests()
      globalThis.window = prevWindow
    })

    // First external open for proj-a (no requestId).
    assert.equal(await openWorkbench({
      tabId: 'omnimux-clip:studio',
      title: 'Project A',
      meta: { clip: { mode: 'standalone', projectId: 'proj-a' } },
      preserveLayout: true,
    }), true)
    assert.equal(openCalls, 1)
    assert.equal(openTabsList.length, 1)
    const tabId = openTabsList[0].tabId

    const detach = session.add({
      id: 'seat-1',
      tabId: 'omnimux-clip:studio',
      mode: 'standalone',
      sessionId: 's-1',
      tabInstanceId: tabId,
      isVisible: () => true,
      getStudioRequest: () => {
        const clip = wb.getTabOverlay(tabId)?.meta?.clip
        const metaRev = wb.getTabMetaRevision(tabId)
        if (!clip?.projectId) return undefined
        return { projectId: clip.projectId, key: clip.requestId ?? (metaRev > 0 ? `${clip.projectId}#${metaRev}` : clip.projectId) }
      },
    })
    t.after(detach)
    await session.getWaiting()
    assert.equal(session.getSnapshot().projectId, 'proj-a')

    // User switches to proj-b in ProjectSwitcher; title-only overlay update must NOT snap back to proj-a.
    assert.equal(session.selectStudioProject('proj-b'), true)
    await session.getWaiting()
    assert.equal(session.getSnapshot().projectId, 'proj-b')
    wb.updateTab(tabId, { title: 'Project A Renamed' })
    session.reconcile()
    await session.getWaiting()
    assert.equal(session.getSnapshot().projectId, 'proj-b')

    // Mark proj-b dirty, then re-open proj-a externally WITHOUT requestId.
    dirty = true
    onNativeChange?.()
    assert.equal(await openWorkbench({
      tabId: 'omnimux-clip:studio',
      title: 'Project A',
      meta: { clip: { mode: 'standalone', projectId: 'proj-a' } },
      preserveLayout: true,
    }), true)
    assert.equal(openCalls, 1)
    assert.deepEqual(focusCalls, [tabId])
    session.reconcile()
    await session.getWaiting()
    assert.equal(hostWrites.some((entry) => entry.id === 'proj-b'), true, 'dirty proj-b must auto-save before switching back to proj-a')
    assert.equal(session.getSnapshot().projectId, 'proj-a')
  })
})
