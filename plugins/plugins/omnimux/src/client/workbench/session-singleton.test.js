import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  clearNativeTabDedupeKeysForTests,
  registerNativeTabDedupeKey,
} from '@omnimux/client-shared/native-workbench-tab'
import {
  clearSessionSingletonRetries,
  isSessionSingletonKind,
  reconcileSessionSingletonTabs,
} from './session-singleton.js'

function makeFakeSidebar({ mounted = 's-1', tabs = [], activeId = undefined, onClose = undefined } = {}) {
  const rows = [...tabs]
  const closed = []
  const api = {
    closed,
    rows,
    mounted: { getSnapshot: () => mounted },
    openTabs: { getSnapshot: () => [...rows] },
    active: () => {
      const hit = rows.find((row) => row.tabId === activeId)
      return hit ? { id: hit.tabId, kind: hit.kind } : undefined
    },
    close(tabId) {
      closed.push(tabId)
      const idx = rows.findIndex((row) => row.tabId === tabId)
      if (idx >= 0) rows.splice(idx, 1)
      onClose?.(tabId, api)
    },
  }
  return api
}

describe('session-singleton reconciler', () => {
  afterEach(() => {
    clearNativeTabDedupeKeysForTests()
  })

  it('classifies OmniMux single-page kinds and excludes DSH built-ins, multiple:true, and dedupeKey kinds', () => {
    const disposeDedupe = registerNativeTabDedupeKey('omnimux-test:dedupe', (tab) => tab?.meta?.id)
    try {
      const registry = {
        get: (kind) => ({
          'omnimux-assets:library': { id: 'omnimux-tab:omnimux-assets:library', kind: 'omnimux-assets:library', multiple: false },
          'omnimux-workflow:canvas': { id: 'omnimux-tab:omnimux-workflow:canvas', kind: 'omnimux-workflow:canvas' },
          'omnimux-clip:studio': { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', multiple: true },
          'omnimux-test:dedupe': { id: 'omnimux-tab:omnimux-test:dedupe', kind: 'omnimux-test:dedupe', multiple: false },
          guide: { id: '@deepseek-ai/dsh-client-ui-sidebar-right/guide', kind: 'guide' },
          text: { id: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview', kind: 'text' },
          files: { id: '@deepseek-ai/dsh-client-ui-sidebar-files', kind: 'files' },
          browser: { id: '@deepseek-ai/dsh-client-ui-sidebar-browser', kind: 'browser', multiple: true },
          terminal: { id: '@deepseek-ai/dsh-client-ui-sidebar-terminal', kind: 'terminal', multiple: true },
        }[kind]),
      }

      assert.equal(isSessionSingletonKind('omnimux-assets:library', registry), true)
      assert.equal(isSessionSingletonKind('omnimux-workflow:canvas', registry), true)
      assert.equal(isSessionSingletonKind('omnimux-clip:studio', registry), false)
      assert.equal(isSessionSingletonKind('omnimux-test:dedupe', registry), false)
      assert.equal(isSessionSingletonKind('guide', registry), false)
      assert.equal(isSessionSingletonKind('text', registry), false)
      assert.equal(isSessionSingletonKind('files', registry), false)
      assert.equal(isSessionSingletonKind('browser', registry), false)
      assert.equal(isSessionSingletonKind('terminal', registry), false)
      assert.equal(isSessionSingletonKind('unknown:kind', registry), false)
    } finally {
      disposeDedupe()
    }
  })

  it('keeps the active duplicate for singleton OmniMux kinds and never closes built-in or multiple:true tabs', () => {
    const registry = {
      get: (kind) => ({
        'omnimux-assets:library': { id: 'omnimux-tab:omnimux-assets:library', kind: 'omnimux-assets:library', multiple: false },
        'omnimux-clip:studio': { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', multiple: true },
        text: { id: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview', kind: 'text' },
        browser: { id: '@deepseek-ai/dsh-client-ui-sidebar-browser', kind: 'browser', multiple: true },
        guide: { id: '@deepseek-ai/dsh-client-ui-sidebar-right/guide', kind: 'guide' },
      }[kind]),
    }

    const sidebarRight = makeFakeSidebar({
      mounted: 's-1',
      activeId: 'asset-2',
      tabs: [
        { sessionId: 's-1', tabId: 'asset-1', kind: 'omnimux-assets:library' },
        { sessionId: 's-1', tabId: 'asset-2', kind: 'omnimux-assets:library' },
        { sessionId: 's-1', tabId: 'asset-3', kind: 'omnimux-assets:library' },
        { sessionId: 's-1', tabId: 'text-1', kind: 'text' },
        { sessionId: 's-1', tabId: 'text-2', kind: 'text' },
        { sessionId: 's-1', tabId: 'browser-1', kind: 'browser' },
        { sessionId: 's-1', tabId: 'browser-2', kind: 'browser' },
        { sessionId: 's-1', tabId: 'guide-1', kind: 'guide' },
        { sessionId: 's-1', tabId: 'guide-2', kind: 'guide' },
        { sessionId: 's-1', tabId: 'clip-1', kind: 'omnimux-clip:studio' },
        { sessionId: 's-1', tabId: 'clip-2', kind: 'omnimux-clip:studio' },
        { sessionId: 's-2', tabId: 'other-asset-1', kind: 'omnimux-assets:library' },
        { sessionId: 's-2', tabId: 'other-asset-2', kind: 'omnimux-assets:library' },
      ],
    })

    const closedCount = reconcileSessionSingletonTabs({
      sessionId: 's-1',
      sidebarRight,
      sidebarRightTabs: registry,
    })

    assert.equal(closedCount, 2)
    assert.deepEqual(sidebarRight.closed, ['asset-1', 'asset-3'])
    assert.ok(sidebarRight.rows.some((row) => row.tabId === 'asset-2'))
    assert.equal(sidebarRight.rows.filter((row) => row.kind === 'text').length, 2)
    assert.equal(sidebarRight.rows.filter((row) => row.kind === 'browser').length, 2)
    assert.equal(sidebarRight.rows.filter((row) => row.kind === 'guide').length, 2)
    assert.equal(sidebarRight.rows.filter((row) => row.kind === 'omnimux-clip:studio').length, 2)
    assert.equal(sidebarRight.rows.filter((row) => row.sessionId === 's-2').length, 2)
  })

  it('keeps the first duplicate when active tab is another kind, skips unmounted session, and guards re-entrancy', () => {
    const registry = {
      get: (kind) => (kind === 'omnimux-workflow:canvas'
        ? { id: 'omnimux-tab:omnimux-workflow:canvas', kind, multiple: false }
        : undefined),
    }

    let nestedClosed = -1
    const sidebarRight = makeFakeSidebar({
      mounted: 's-1',
      activeId: 'guide-1',
      tabs: [
        { sessionId: 's-1', tabId: 'canvas-1', kind: 'omnimux-workflow:canvas' },
        { sessionId: 's-1', tabId: 'canvas-2', kind: 'omnimux-workflow:canvas' },
        { sessionId: 's-1', tabId: 'guide-1', kind: 'guide' },
      ],
      onClose(_tabId, api) {
        nestedClosed = reconcileSessionSingletonTabs({
          sessionId: 's-1',
          sidebarRight: api,
          sidebarRightTabs: registry,
        })
      },
    })

    assert.equal(reconcileSessionSingletonTabs({
      sessionId: 's-2',
      sidebarRight,
      sidebarRightTabs: registry,
    }), 0)

    const closedCount = reconcileSessionSingletonTabs({
      sessionId: 's-1',
      sidebarRight,
      sidebarRightTabs: registry,
    })

    assert.equal(closedCount, 1)
    assert.equal(nestedClosed, 0)
    assert.deepEqual(sidebarRight.closed, ['canvas-2'])
    assert.ok(sidebarRight.rows.some((row) => row.tabId === 'canvas-1'))
  })

  it('retries persisted duplicate reconciliation after SEAT_UNMOUNTED resolves and respects late registry getter', async () => {
    let adopted = false
    let registered = false
    const registry = {
      get: (kind) => (registered && kind === 'omnimux-assets:library'
        ? { id: 'omnimux-tab:omnimux-assets:library', kind, multiple: false }
        : undefined),
    }
    const sidebarRight = makeFakeSidebar({
      mounted: 's-1',
      activeId: 'asset-2',
      tabs: [
        { sessionId: 's-1', tabId: 'asset-1', kind: 'omnimux-assets:library' },
        { sessionId: 's-1', tabId: 'asset-2', kind: 'omnimux-assets:library' },
      ],
    })
    const realClose = sidebarRight.close.bind(sidebarRight)
    sidebarRight.close = (tabId) => {
      if (!adopted) throw new Error('sidebarRight: no session surface is mounted')
      realClose(tabId)
    }

    try {
      // Late registration: returns 0 without scheduling error while unregistered
      assert.equal(reconcileSessionSingletonTabs({
        sessionId: 's-1',
        sidebarRight,
        getSidebarRightTabs: () => registry,
      }), 0)

      // Now registered, but not yet adopted: schedules retry
      registered = true
      assert.equal(reconcileSessionSingletonTabs({
        sessionId: 's-1',
        sidebarRight,
        getSidebarRightTabs: () => registry,
      }), 0)
      assert.equal(sidebarRight.rows.length, 2)

      // Seat adopts before retry fires -> retry closes asset-1 and keeps active asset-2
      adopted = true
      await new Promise((r) => setTimeout(r, 90))
      assert.deepEqual(sidebarRight.closed, ['asset-1'])
      assert.equal(sidebarRight.rows.length, 1)
      assert.equal(sidebarRight.rows[0].tabId, 'asset-2')
    } finally {
      clearSessionSingletonRetries()
    }
  })
})
