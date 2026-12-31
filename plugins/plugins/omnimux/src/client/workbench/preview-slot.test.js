import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  clearPreviewSlotRetries,
  getPreviewSlotTabId,
  getReplaceablePreviewTabId,
  installPreviewChipDblClickPin,
  isPreviewTabPinned,
  isTabInFloat,
  pinPreviewTab,
  reconcilePreviewSlot,
  resetPreviewSlotForTests,
  togglePreviewTabPin,
  unpinPreviewTab,
} from './preview-slot.js'

function createStorage() {
  const data = new Map()
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)) },
    removeItem: (k) => { data.delete(k) },
    dump: () => Object.fromEntries(data.entries()),
  }
}

function createHarness(html = '<div data-sidebar-right-session="sess-a"></div>', sessionId = 'sess-a') {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://example.test/' })
  const storage = createStorage()
  Object.defineProperty(dom.window, 'localStorage', { value: storage, configurable: true })
  const openTabs = []
  const closed = []
  let activeSession = sessionId
  const sidebarRight = {
    mounted: { getSnapshot: () => activeSession, subscribe: () => () => {} },
    openTabs: { getSnapshot: () => [...openTabs], subscribe: () => () => {} },
    close: (tabId) => {
      closed.push(tabId)
      const idx = openTabs.findIndex((t) => t.tabId === tabId)
      if (idx >= 0) openTabs.splice(idx, 1)
    },
  }
  return {
    dom,
    doc: dom.window.document,
    storage,
    openTabs,
    closed,
    sidebarRight,
    setSession: (next) => { activeSession = next },
  }
}

afterEach(() => {
  resetPreviewSlotForTests()
})

describe('preview-slot manager', () => {
  it('replaces unpinned preview slot A -> B and preserves pinned tabs (pin A, open B, open C)', () => {
    const h = createHarness(`
      <div data-sidebar-right-session="sess-a">
        <button data-dockkit-tab="t1"><span data-dockkit-tab-title>A</span></button>
        <div data-dockkit-content="t1"></div>
      </div>
    `)
    try {
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't1', kind: 'text' })
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 0)
      assert.equal(getPreviewSlotTabId('sess-a'), 't1')
      assert.equal(h.doc.querySelector('[data-dockkit-tab="t1"]')?.getAttribute('data-omnimux-preview-slot'), 'true')

      // Open B while A is unpinned -> closes A and tracks B.
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't2', kind: 'text' })
      const chip2 = h.doc.createElement('button')
      chip2.setAttribute('data-dockkit-tab', 't2')
      h.doc.querySelector('[data-sidebar-right-session="sess-a"]').appendChild(chip2)
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 1)
      assert.deepEqual(h.closed, ['t1'])
      assert.equal(getPreviewSlotTabId('sess-a'), 't2')
      assert.equal(chip2.getAttribute('data-omnimux-preview-slot'), 'true')

      // Pin B -> open C keeps B and makes C the new preview slot.
      pinPreviewTab('sess-a', 't2', { doc: h.doc })
      assert.equal(isPreviewTabPinned('sess-a', 't2', { doc: h.doc }), true)
      assert.equal(chip2.getAttribute('data-omnimux-preview-pinned'), 'true')
      assert.equal(chip2.getAttribute('data-omnimux-preview-slot'), null)
      assert.equal(getReplaceablePreviewTabId('sess-a', { sidebarRight: h.sidebarRight, doc: h.doc }), undefined)

      h.openTabs.push({ sessionId: 'sess-a', tabId: 't3', kind: 'text' })
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 0)
      assert.deepEqual(h.closed, ['t1'])
      assert.equal(getPreviewSlotTabId('sess-a'), 't3')

      // Open D -> replaces C while keeping pinned B.
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't4', kind: 'text' })
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 1)
      assert.deepEqual(h.closed, ['t1', 't3'])
      assert.equal(getPreviewSlotTabId('sess-a'), 't4')
      assert.equal(isPreviewTabPinned('sess-a', 't2', { doc: h.doc }), true)
    } finally {
      h.dom.window.close()
    }
  })

  it('persists pins in localStorage, isolates sessions, and prunes closed tabs', () => {
    const h = createHarness()
    try {
      h.openTabs.push({ sessionId: 'sess-a', tabId: 'pa', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc })
      pinPreviewTab('sess-a', 'pa', { doc: h.doc })
      assert.deepEqual(JSON.parse(h.storage.getItem('omnimux:preview-pins:v1:sess-a')), ['pa'])
      assert.equal(isPreviewTabPinned('sess-b', 'pa', { doc: h.doc }), false)

      // Simulate reload by resetting in-memory maps while keeping localStorage intact.
      resetPreviewSlotForTests()
      assert.equal(isPreviewTabPinned('sess-a', 'pa', { doc: h.doc }), true)

      // Closing pa prunes it from persisted storage.
      h.openTabs.length = 0
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc })
      assert.equal(h.storage.getItem('omnimux:preview-pins:v1:sess-a'), null)

      // Toggle & unpin round-trip.
      assert.equal(togglePreviewTabPin('sess-a', 'px', { doc: h.doc }), true)
      assert.equal(unpinPreviewTab('sess-a', 'px', { doc: h.doc }), true)
      assert.equal(getPreviewSlotTabId('sess-a'), 'px')
    } finally {
      h.dom.window.close()
    }
  })

  it('never closes restored multi-tab sessions or batch opens (> 1 added)', () => {
    const h = createHarness()
    try {
      h.openTabs.push(
        { sessionId: 'sess-a', tabId: 'r1', kind: 'text' },
        { sessionId: 'sess-a', tabId: 'r2', kind: 'text' },
      )
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 0)
      assert.deepEqual(h.closed, [])
      assert.equal(getPreviewSlotTabId('sess-a'), undefined)

      // Batch open of 2 tabs at once must not close either.
      h.openTabs.push(
        { sessionId: 'sess-a', tabId: 'b1', kind: 'text' },
        { sessionId: 'sess-a', tabId: 'b2', kind: 'text' },
      )
      assert.equal(reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc }), 0)
      assert.deepEqual(h.closed, [])
    } finally {
      h.dom.window.close()
    }
  })

  it('auto-pins floating tabs and pins text tabs on chip double-click', () => {
    const h = createHarness(`
      <div data-sidebar-right-session="sess-a">
        <button data-dockkit-tab="t-dock"><span data-dockkit-tab-title>Dock</span></button>
        <button data-dockkit-tab="t-other"><span data-dockkit-tab-title>Other</span></button>
        <div data-dockkit-host="float" data-dockkit-float="pane-f">
          <div data-dockkit-content="t-float"></div>
        </div>
      </div>
    `)
    const dispose = installPreviewChipDblClickPin(h.doc, {
      getSessionId: () => 'sess-a',
      getSidebarRight: () => h.sidebarRight,
    })
    try {
      assert.ok(h.doc.getElementById('omnimux-preview-slot-styles'))
      h.openTabs.push(
        { sessionId: 'sess-a', tabId: 't-float', kind: 'text' },
        { sessionId: 'sess-a', tabId: 't-dock', kind: 'text' },
        { sessionId: 'sess-a', tabId: 't-other', kind: 'omnimux-clip:studio' },
      )
      assert.equal(isTabInFloat('t-float', h.doc), true)
      assert.equal(isTabInFloat('t-dock', h.doc), false)

      // Seed with t-dock only, then move it into float and query replaceable tab -> auto-pins.
      h.openTabs.length = 0
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't-dock', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc })
      assert.equal(getReplaceablePreviewTabId('sess-a', { sidebarRight: h.sidebarRight, doc: h.doc }), 't-dock')

      // Double-click on text chip pins it; double-click on non-text chip ignores.
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't-other', kind: 'omnimux-clip:studio' })
      h.doc.querySelector('[data-dockkit-tab="t-dock"] [data-dockkit-tab-title]')
        .dispatchEvent(new h.dom.window.MouseEvent('dblclick', { bubbles: true }))
      h.doc.querySelector('[data-dockkit-tab="t-other"] [data-dockkit-tab-title]')
        .dispatchEvent(new h.dom.window.MouseEvent('dblclick', { bubbles: true }))
      assert.equal(isPreviewTabPinned('sess-a', 't-dock', { doc: h.doc }), true)
      assert.equal(isPreviewTabPinned('sess-a', 't-other', { doc: h.doc }), false)

      // Add floating t-float -> auto-pinned immediately.
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't-float', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: h.sidebarRight, doc: h.doc })
      assert.equal(isPreviewTabPinned('sess-a', 't-float', { doc: h.doc }), true)
    } finally {
      dispose()
      dispose()
      assert.equal(h.doc.getElementById('omnimux-preview-slot-styles'), null)
      h.dom.window.close()
    }
  })

  it('isolates float detection per session, ignores null snapshots, ref-counts style, and ignores close button dblclick', async () => {
    const h = createHarness(`
      <div data-sidebar-right-session="sess-a" hidden>
        <div data-dockkit-host="float" data-dockkit-float="fa"><div data-dockkit-content="tab2"></div></div>
      </div>
      <div data-sidebar-right-session="sess-b">
        <button data-dockkit-tab="tab2"><span data-dockkit-tab-title>B2</span><span data-dockkit-tab-close>x</span></button>
        <div data-dockkit-content="tab2"></div>
      </div>
    `, 'sess-b')
    const dispose1 = installPreviewChipDblClickPin(h.doc, {
      getSessionId: () => 'sess-b',
      getSidebarRight: () => h.sidebarRight,
    })
    const dispose2 = installPreviewChipDblClickPin(h.doc, {
      getSessionId: () => 'sess-b',
      getSidebarRight: () => h.sidebarRight,
    })
    try {
      // Cross-session tab2 floating in sess-a must NOT mark sess-b tab2 as floating.
      assert.equal(isTabInFloat('tab2', 'sess-a', h.doc), true)
      assert.equal(isTabInFloat('tab2', 'sess-b', h.doc), false)
      h.openTabs.push({ sessionId: 'sess-b', tabId: 'tab2', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-b', sidebarRight: h.sidebarRight, doc: h.doc })
      assert.equal(getPreviewSlotTabId('sess-b'), 'tab2')
      assert.equal(isPreviewTabPinned('sess-b', 'tab2', { doc: h.doc }), false)

      // Post-commit microtask sync marks chip even if chip arrived after reconcile.
      await Promise.resolve()
      assert.equal(h.doc.querySelector('[data-sidebar-right-session="sess-b"] [data-dockkit-tab="tab2"]')?.getAttribute('data-omnimux-preview-slot'), 'true')

      // Double-clicking close icon must NOT pin tab2.
      h.doc.querySelector('[data-dockkit-tab-close]').dispatchEvent(new h.dom.window.MouseEvent('dblclick', { bubbles: true }))
      assert.equal(isPreviewTabPinned('sess-b', 'tab2', { doc: h.doc }), false)

      // Null openTabs snapshot (throwing getter) must NOT wipe persisted pins.
      pinPreviewTab('sess-b', 'tab2', { doc: h.doc })
      const throwingSidebar = {
        mounted: { getSnapshot: () => 'sess-b', subscribe: () => () => {} },
        openTabs: { getSnapshot: () => { throw new Error('boom') }, subscribe: () => () => {} },
        close: () => {},
      }
      reconcilePreviewSlot({ sessionId: 'sess-b', sidebarRight: throwingSidebar, doc: h.doc })
      assert.equal(isPreviewTabPinned('sess-b', 'tab2', { doc: h.doc }), true)
      assert.deepEqual(JSON.parse(h.storage.getItem('omnimux:preview-pins:v1:sess-b')), ['tab2'])

      // Disposing first installer keeps shared style alive for second installer.
      dispose1()
      assert.ok(h.doc.getElementById('omnimux-preview-slot-styles'))
      dispose2()
      assert.equal(h.doc.getElementById('omnimux-preview-slot-styles'), null)
    } finally {
      dispose1()
      dispose2()
      h.dom.window.close()
    }
  })

  it('retries close on seat-unmounted error and clears timers on cleanup', async () => {
    const h = createHarness()
    let failOnce = true
    const flakySidebar = {
      mounted: { getSnapshot: () => 'sess-a', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [...h.openTabs], subscribe: () => () => {} },
      close: (tabId) => {
        if (failOnce) {
          failOnce = false
          throw new Error('sidebarRight: no session surface is mounted')
        }
        h.closed.push(tabId)
        const idx = h.openTabs.findIndex((t) => t.tabId === tabId)
        if (idx >= 0) h.openTabs.splice(idx, 1)
      },
    }
    try {
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't1', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: flakySidebar, doc: h.doc })
      h.openTabs.push({ sessionId: 'sess-a', tabId: 't2', kind: 'text' })
      reconcilePreviewSlot({ sessionId: 'sess-a', sidebarRight: flakySidebar, doc: h.doc })
      await new Promise((r) => setTimeout(r, 90))
      assert.deepEqual(h.closed, ['t1'])
      assert.equal(getPreviewSlotTabId('sess-a'), 't2')
    } finally {
      clearPreviewSlotRetries('sess-a')
      h.dom.window.close()
    }
  })
})
