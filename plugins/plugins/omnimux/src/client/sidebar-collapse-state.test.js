import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { CONVERSATION_MIN_CHAT_PX } from './conversation-ratio.js'
import {
  authoredConversationWidthPx,
  getExpandedLeftRailBaselinePx,
  getLastGoodLeftRailW,
  isSamePxValue,
  readShellSplitPx,
  recordGoodLeftRailW,
  resetConversationRatioAuthorityForTests,
} from './conversation-ratio-authority.js'
import {
  findVisibleOfficialSidebarToggle,
  isLeftSidebarCollapsed,
  readNavRailWidthPx,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
  syncLeftCollapsedHtmlAttr,
} from './sidebar-collapse-state.js'
import {
  CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
  LEFT_COLLAPSED_HTML_ATTR,
  NAV_RAIL_WIDTH_FALLBACK_PX,
} from './sidebar-topbar-constants.js'

/** @type {JSDOM | undefined} */
let activeDom

function setupDom(html = '<!doctype html><html><body></body></html>') {
  activeDom = new JSDOM(html, { url: 'http://localhost/' })
  globalThis.window = activeDom.window
  globalThis.document = activeDom.window.document
  globalThis.HTMLElement = activeDom.window.HTMLElement
  return { doc: activeDom.window.document, win: activeDom.window }
}

afterEach(() => {
  setBusinessForcedLeftCollapse(false)
  setExplicitLeftCollapseIntent(null)
  resetConversationRatioAuthorityForTests()
  activeDom?.window?.close()
  activeDom = undefined
  delete globalThis.window
  delete globalThis.document
  delete globalThis.HTMLElement
})

describe('sidebar-collapse-state & conversation-ratio-authority modules', () => {
  it('reads active nav-rail width and collapses sidebar across attribute, Next shell classes, and intent overrides', () => {
    const { doc } = setupDom(`<!doctype html><html><body>
      <div class="dshDesktopFrame">
        <div data-pane="sidebar" class="x-Wl6W_root"></div>
      </div>
    </body></html>`)

    assert.equal(readNavRailWidthPx(doc), 0)
    doc.documentElement.setAttribute('data-omnimux-nav-rail-active', '1')
    assert.equal(readNavRailWidthPx(doc), NAV_RAIL_WIDTH_FALLBACK_PX)
    doc.documentElement.style.setProperty('--omnimux-nav-rail-width', '64px')
    assert.equal(readNavRailWidthPx(doc), 64)

    const col = doc.querySelector('[data-pane="sidebar"]')
    assert.equal(isLeftSidebarCollapsed(doc), false)
    col.className = 'x-Wl6W_root x-Wl6W_collapsed x-Wl6W_railIn'
    assert.equal(isLeftSidebarCollapsed(doc), true)

    assert.equal(syncLeftCollapsedHtmlAttr(doc), true)
    assert.equal(doc.documentElement.hasAttribute(LEFT_COLLAPSED_HTML_ATTR), true)

    col.className = 'x-Wl6W_root'
    setExplicitLeftCollapseIntent(true)
    assert.equal(syncLeftCollapsedHtmlAttr(doc), true)
    setExplicitLeftCollapseIntent(false)
    setBusinessForcedLeftCollapse(true)
    assert.equal(syncLeftCollapsedHtmlAttr(doc), true)
  })

  it('finds only visible native sidebar toggles and skips hidden ones', () => {
    const { doc } = setupDom(`<!doctype html><html><body>
      <button id="hidden-toggle" aria-label="收起侧边栏" style="display: none;">hidden</button>
      <div id="visible-host"><button id="visible-toggle" aria-label="收起侧边栏">open</button></div>
    </body></html>`)

    const stubRect = () => ({ left: 10, top: 10, right: 38, bottom: 38, width: 28, height: 28 })
    doc.getElementById('visible-host').getBoundingClientRect = stubRect
    doc.getElementById('visible-toggle').getBoundingClientRect = stubRect

    assert.equal(findVisibleOfficialSidebarToggle(doc)?.id, 'visible-toggle')
  })

  it('parses Legacy and Next grid tracks, clamps authored conversation width, and compares px idempotently', () => {
    const { doc } = setupDom(`<!doctype html><html><body>
      <div class="dshDesktopFrame" style="grid-template-columns: 280px minmax(400px, 1fr) minmax(0px, 778px);">
        <div data-sidebar-right-panel="true"></div>
      </div>
    </body></html>`)

    assert.deepEqual(readShellSplitPx(doc), { rail: 280, right: 778 })

    const frame = doc.querySelector('.dshDesktopFrame')
    frame.style.gridTemplateColumns = '260px minmax(0px, 1fr) 520px'
    assert.deepEqual(readShellSplitPx(doc), { rail: 260, right: 520 })

    assert.equal(authoredConversationWidthPx({ viewportWidth: 1440, railVisiblePx: 260, rightTrackPx: 520 }), 660)
    assert.equal(authoredConversationWidthPx({ viewportWidth: 900, railVisiblePx: 260, rightTrackPx: 520 }), CONVERSATION_MIN_CHAT_PX)
    assert.equal(authoredConversationWidthPx({ viewportWidth: 1440, railVisiblePx: 260, rightTrackPx: 0 }), null)

    assert.equal(isSamePxValue('492.4px', 492), true)
    assert.equal(isSamePxValue('490px', 492), false)

    const prev = getLastGoodLeftRailW()
    recordGoodLeftRailW(300)
    assert.equal(getLastGoodLeftRailW(), 300)
    assert.equal(getExpandedLeftRailBaselinePx(), 300)
    recordGoodLeftRailW(20)
    assert.equal(getLastGoodLeftRailW(), 300)
    if (prev === 0) assert.ok(CONVERSATION_RAIL_BASELINE_FALLBACK_PX === 280)
  })
})
