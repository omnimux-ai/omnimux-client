import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { installWorkspaceLinkIntercept } from '../workspace-link-intercept.js'
import {
  getPreviewSlotTabId,
  installPreviewChipDblClickPin,
  isPreviewTabPinned,
  pinPreviewTab,
  reconcilePreviewSlot,
  resetPreviewSlotForTests,
} from './preview-slot.js'

function createStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

afterEach(() => {
  resetPreviewSlotForTests()
})

describe('single-slot preview end-to-end flow', () => {
  it('handles relative link open -> replace -> pin -> open second -> float auto-pin -> close cleanup', async () => {
    const dom = new JSDOM(`<!doctype html><html><body>
      <a id="link-a" href="./docs/a.md">a</a>
      <a id="link-b" href="./docs/b.md">b</a>
      <a id="link-c" href="./docs/c.md">c</a>
      <a id="link-d" href="./docs/d.md">d</a>
      <div data-sidebar-right-session="sess-e2e" id="session"></div>
    </body></html>`, { url: 'http://127.0.0.1:43120/' })
    const doc = dom.window.document
    const storage = createStorage()
    Object.defineProperty(dom.window, 'localStorage', { value: storage, configurable: true })

    const openTabs = []
    const resourceCalls = []
    let seq = 0
    const sessionEl = doc.getElementById('session')

    const renderChip = (tabId, title) => {
      const btn = doc.createElement('button')
      btn.setAttribute('data-dockkit-tab', tabId)
      const span = doc.createElement('span')
      span.setAttribute('data-dockkit-tab-title', '')
      span.textContent = title
      btn.appendChild(span)
      const content = doc.createElement('div')
      content.setAttribute('data-dockkit-content', tabId)
      sessionEl.appendChild(btn)
      sessionEl.appendChild(content)
      return { btn, content }
    }

    const closeTab = (tabId) => {
      const idx = openTabs.findIndex((t) => t.tabId === tabId)
      if (idx >= 0) openTabs.splice(idx, 1)
      doc.querySelector(`[data-dockkit-tab="${tabId}"]`)?.remove()
      doc.querySelector(`[data-dockkit-content="${tabId}"]`)?.remove()
    }

    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-e2e', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [...openTabs], subscribe: () => () => {} },
      close: closeTab,
      openResource: (address, opts) => {
        resourceCalls.push({ address, opts })
        const tabId = `tab-${++seq}`
        if (opts?.replaceTab) closeTab(opts.replaceTab)
        openTabs.push({ sessionId: 'sess-e2e', tabId, kind: 'text', address })
        // Match real DSH timing: reconcile fires before React commits the new chip node.
        reconcilePreviewSlot({ sessionId: 'sess-e2e', sidebarRight, doc })
        renderChip(tabId, address.split('/').pop() || tabId)
      },
    }

    const disposeLinks = installWorkspaceLinkIntercept(doc, {
      selfOrigin: 'http://127.0.0.1:43120',
      getSidebarRight: () => sidebarRight,
      getSessionId: () => 'sess-e2e',
    })
    const disposeDblClick = installPreviewChipDblClickPin(doc, {
      getSessionId: () => 'sess-e2e',
      getSidebarRight: () => sidebarRight,
    })

    const clickLink = (id) => doc.getElementById(id).dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    )

    try {
      // 1. Open A -> preview slot = tab-1 (italic chip applied post-commit via MutationObserver).
      clickLink('link-a')
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(openTabs.map((t) => t.tabId), ['tab-1'])
      assert.equal(getPreviewSlotTabId('sess-e2e'), 'tab-1')
      assert.equal(doc.querySelector('[data-dockkit-tab="tab-1"]')?.getAttribute('data-omnimux-preview-slot'), 'true')

      // 2. Open B -> replaces tab-1 with tab-2 via openResource({ replaceTab: 'tab-1' }).
      clickLink('link-b')
      assert.deepEqual(openTabs.map((t) => t.tabId), ['tab-2'])
      assert.deepEqual(resourceCalls.at(-1), {
        address: 'dsh-resource://file/session/sess-e2e/docs/b.md',
        opts: { replaceTab: 'tab-1' },
      })

      // 3. Double-click tab-2 chip -> pinned (no longer italic).
      doc.querySelector('[data-dockkit-tab="tab-2"] [data-dockkit-tab-title]')
        .dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
      assert.equal(isPreviewTabPinned('sess-e2e', 'tab-2', { doc }), true)
      assert.equal(doc.querySelector('[data-dockkit-tab="tab-2"]')?.getAttribute('data-omnimux-preview-slot'), null)

      // 4. Open C -> keeps pinned tab-2, omits replaceTab, tab-3 becomes preview slot.
      clickLink('link-c')
      assert.deepEqual(openTabs.map((t) => t.tabId), ['tab-2', 'tab-3'])
      assert.equal(resourceCalls.at(-1)?.opts, undefined)
      assert.equal(getPreviewSlotTabId('sess-e2e'), 'tab-3')

      // 5. Simulate edit auto-pin on tab-3 -> open D keeps tab-2 & tab-3, creates tab-4.
      pinPreviewTab('sess-e2e', 'tab-3', { doc })
      clickLink('link-d')
      assert.deepEqual(openTabs.map((t) => t.tabId), ['tab-2', 'tab-3', 'tab-4'])

      // 6. Float tab-4 -> auto-pins on reconcile.
      const floatWrap = doc.createElement('div')
      floatWrap.setAttribute('data-dockkit-host', 'float')
      const content4 = doc.querySelector('[data-dockkit-content="tab-4"]')
      sessionEl.appendChild(floatWrap)
      floatWrap.appendChild(content4)
      reconcilePreviewSlot({ sessionId: 'sess-e2e', sidebarRight, doc })
      assert.equal(isPreviewTabPinned('sess-e2e', 'tab-4', { doc }), true)
      assert.equal(getPreviewSlotTabId('sess-e2e'), undefined)

      // 7. Close pinned tabs -> persisted localStorage set cleans up completely.
      closeTab('tab-2')
      closeTab('tab-3')
      closeTab('tab-4')
      reconcilePreviewSlot({ sessionId: 'sess-e2e', sidebarRight, doc })
      assert.equal(storage.getItem('omnimux:preview-pins:v1:sess-e2e'), null)
    } finally {
      disposeLinks()
      disposeDblClick()
      dom.window.close()
    }
  })
})
