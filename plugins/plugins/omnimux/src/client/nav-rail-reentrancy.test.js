import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import { resetSidebarCoordinatorForTests, setReleaseChannelForTests } from './sidebar-coordinator.js'
import { setBusinessForcedLeftCollapse, setExplicitLeftCollapseIntent } from './sidebar-toggle-topbar.js'
import { resetSidebarActivationForTests } from './workbench/sidebar-activation.js'
import { resetWorkbenchHostAdapter } from './workbench/host-adapter.js'
import { notifyWorkbenchChange } from './workbench/event-bus.js'
import { resetNavRailPinsForTests } from './nav-rail-pins.js'
import { installNavRail } from './nav-rail.js'

/** @type {JSDOM | undefined} */
let dom
const savedGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  HTMLElement: globalThis.HTMLElement,
  HTMLButtonElement: globalThis.HTMLButtonElement,
  Element: globalThis.Element,
  CustomEvent: globalThis.CustomEvent,
  MouseEvent: globalThis.MouseEvent,
  KeyboardEvent: globalThis.KeyboardEvent,
  PointerEvent: globalThis.PointerEvent,
  MutationObserver: globalThis.MutationObserver,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
}

function resetReentrancyDom() {
  if (!dom) return
  setReleaseChannelForTests(null)
  setBusinessForcedLeftCollapse(false)
  setExplicitLeftCollapseIntent(null)
  resetNavRailPinsForTests()
  resetSidebarCoordinatorForTests()
  resetSidebarActivationForTests()
  resetWorkbenchHostAdapter()
  dom?.window.close()
  dom = undefined
}

afterEach(() => {
  resetReentrancyDom()
  for (const [key, val] of Object.entries(savedGlobals)) {
    if (val === undefined) delete globalThis[key]
    else globalThis[key] = val
  }
})

function setupReentrancyDom({ deferDomCommit = false } = {}) {
  const html = `<!doctype html><html data-platform="darwin"><head></head><body>
    <div id="root" data-slot="root">
      <div class="AppFrame_frame__qa">
        <div class="AppFrame_sidebarCol__qa" data-pane="sidebar">
          <div class="SidebarRoot_root__qa">
            <div class="SidebarRoot_topStrip__qa">
              <button type="button" class="toggle_qa" aria-label="收起侧边栏">T</button>
            </div>
            <div class="SidebarRoot_logoRow__qa"><span>OmniMux</span></div>
            <nav class="SidebarRoot_panelList__qa" aria-label="面板"></nav>
            <div class="SidebarRoot_regionArea__qa" role="tree" aria-label="Sessions">
              <div role="treeitem" id="session-1" aria-selected="true">会话 1</div>
            </div>
            <div class="SidebarRoot_footArea__qa">
              <div data-slot="sidebar.footer.action"></div>
              <div data-slot="sidebar.settings">
                <button type="button" id="official-settings-btn"><span data-slot="settings.trigger">设置</span></button>
              </div>
            </div>
          </div>
        </div>
        <div class="AppFrame_centerCol__qa" data-slot="conversation"></div>
        <div data-sidebar-right-panel="push" id="official-right-panel"></div>
      </div>
    </div>
  </body></html>`

  dom = new JSDOM(html, { url: 'http://127.0.0.1/' })
  const win = dom.window
  const doc = win.document
  globalThis.window = win
  globalThis.document = doc
  globalThis.localStorage = win.localStorage
  globalThis.HTMLElement = win.HTMLElement
  globalThis.HTMLButtonElement = win.HTMLButtonElement
  globalThis.Element = win.Element
  globalThis.CustomEvent = win.CustomEvent
  globalThis.MouseEvent = win.MouseEvent
  globalThis.KeyboardEvent = win.KeyboardEvent
  globalThis.PointerEvent = win.MouseEvent
  globalThis.MutationObserver = win.MutationObserver
  globalThis.setInterval = () => 1
  globalThis.clearInterval = () => {}

  const conv = doc.querySelector('[data-slot="conversation"]')
  conv.getBoundingClientRect = () => ({ left: 316, top: 0, width: 900, height: 800, right: 1216, bottom: 800, x: 316, y: 0 })

  const frame = doc.querySelector('.AppFrame_frame__qa')
  const rightPanel = doc.getElementById('official-right-panel')
  const toggleBtn = doc.querySelector('.toggle_qa')
  let clickCount = 0
  const commitCollapsed = () => {
    const next = !frame.hasAttribute('data-sidebar-collapsed')
    if (next) frame.setAttribute('data-sidebar-collapsed', '')
    else frame.removeAttribute('data-sidebar-collapsed')
    toggleBtn.setAttribute('aria-label', next ? '展开侧边栏' : '收起侧边栏')
  }

  toggleBtn.addEventListener('click', () => {
    clickCount += 1
    // Simulate Host layout store notifying subscribers synchronously before DOM attributes update.
    notifyWorkbenchChange()
    if (!deferDomCommit) {
      commitCollapsed()
    }
  })

  return { doc, frame, rightPanel, commitCollapsed, getClickCount: () => clickCount }
}

describe('nav-rail synchronous re-entrancy guard', () => {
  it('collapses secondary sidebar once without recursive RangeError when toggle synchronously emits notifyWorkbenchChange', () => {
    const { doc, frame, getClickCount } = setupReentrancyDom()
    const capturedErrors = []
    const origError = console.error
    console.error = (...args) => {
      capturedErrors.push(args.map(a => String(a)).join(' '))
    }

    const dispose = installNavRail(doc)
    try {
      doc.documentElement.dataset.dshProductStage = 'omnimux-assets'
      notifyWorkbenchChange()

      assert.deepEqual(capturedErrors, [])
      assert.equal(getClickCount(), 1)
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      assert.equal(doc.documentElement.getAttribute('data-omnimux-nav-view'), 'business')
    } finally {
      console.error = origError
      dispose()
    }
  })

  it('prevents duplicate collapse clicks across re-entrant notifications while DOM commit is deferred and on split entry', () => {
    const { doc, frame, rightPanel, commitCollapsed, getClickCount } = setupReentrancyDom({ deferDomCommit: true })
    const capturedErrors = []
    const origError = console.error
    console.error = (...args) => {
      capturedErrors.push(args.map(a => String(a)).join(' '))
    }

    const dispose = installNavRail(doc)
    try {
      // Split entry inside Home preserves user sidebar state with 0 collapse clicks
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      notifyWorkbenchChange()
      assert.deepEqual(capturedErrors, [])
      assert.equal(getClickCount(), 0, 'split entry in Home must not trigger collapse clicks')
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), false)

      // Business entry with deferred DOM commit deduplicates re-entrant collapse clicks
      doc.documentElement.dataset.dshProductStage = 'omnimux-assets'
      notifyWorkbenchChange()
      notifyWorkbenchChange()

      assert.deepEqual(capturedErrors, [])
      assert.equal(getClickCount(), 1, 'pendingSecondaryCollapseClicks must block duplicate clicks before DOM commit')

      commitCollapsed()
      notifyWorkbenchChange()
      assert.equal(frame.hasAttribute('data-sidebar-collapsed'), true)
      assert.equal(getClickCount(), 1)
    } finally {
      console.error = origError
      dispose()
    }
  })

  it('bounds synchronous syncAll re-entry from coordinator place hooks without RangeError', () => {
    const { doc } = setupReentrancyDom()
    const capturedErrors = []
    const origError = console.error
    console.error = (...args) => {
      capturedErrors.push(args.map(a => String(a)).join(' '))
    }

    const dispose = installNavRail(doc)
    let placeCalls = 0
    try {
      doc.defaultView.__omnimuxSidebar = {
        place() {
          placeCalls += 1
          notifyWorkbenchChange()
        },
      }
      notifyWorkbenchChange()

      assert.deepEqual(capturedErrors, [])
      assert.equal(placeCalls, 4)
    } finally {
      delete doc.defaultView?.__omnimuxSidebar
      console.error = origError
      dispose()
    }
  })

  it('bounds nested coordinator work independently of the number of synchronous notifications', () => {
    // A synchronous place() burst must finish without nested place() calls regardless of how many notifications it emits.
    const notificationBurst = fc.integer({ min: 1, max: 8 })
    fc.assert(fc.property(notificationBurst, notifications => {
      const { doc } = setupReentrancyDom()
      const dispose = installNavRail(doc)
      let depth = 0
      let maxDepth = 0
      let placeCalls = 0
      try {
        doc.defaultView.__omnimuxSidebar = {
          place() {
            placeCalls++
            depth++
            maxDepth = Math.max(maxDepth, depth)
            // Keep the historic implementation bounded long enough to report the nesting.
            if (depth === 1) {
              for (let index = 0; index < notifications; index++) notifyWorkbenchChange()
            }
            depth--
          },
        }
        notifyWorkbenchChange()
        assert.equal(maxDepth, 1, 'coordinator callbacks must never synchronously re-enter place()')
        assert.ok(placeCalls > 0 && placeCalls <= 4)
      } finally {
        delete doc.defaultView.__omnimuxSidebar
        dispose()
        resetReentrancyDom()
      }
    }), { seed: 526, numRuns: 8, examples: [[1]] })
  })
})
