import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import * as splitLayout from './split-layout.js'
import * as splitMinChrome from './split-min-chrome.js'
import * as splitFocusWidth from './split-focus-width.js'
import {
  getConversationCollapsed,
  resetConversationCollapseForTests,
} from '../conversation-collapse.js'
import { subscribeWorkbench } from './event-bus.js'
import {
  WORKBENCH_FOCUS,
  focusRecordForTab,
  resetWorkbenchFocusMemory,
} from './focus-state.js'
import {
  WORKBENCH_PANEL_ATTR,
  WORKBENCH_SPLIT_MAX_CSS_VAR,
  workbenchSplitMaxPanelPx,
} from './geometry.js'
import {
  bindWorkbenchDeps,
  resetWorkbenchHostAdapter,
} from './host-adapter.js'
import { resetHostFullscreenGuardForTests } from './host-fullscreen.js'

const EXPECTED_SPLIT_EXPORTS = [
  'WORKBENCH_SPLIT_MIN_CSS',
  'WORKBENCH_SPLIT_MIN_STYLE_ID',
  'clampLiveSplitDom',
  'ensureSplitMinChrome',
  'installSplitConversationMin',
  'reconcileRightbarFromRatio',
  'resetSplitReconciliationForTests',
  'resetWorkbenchWidthMemory',
  'setSplitResizeHandler',
  'setWorkbenchFocus',
  'settleConversationRatioAfterDrag',
  'syncSplitMaxCssVar',
  'tagWorkbenchPanel',
  'uninstallSplitConversationMin',
]

function setupWorkbenchDom() {
  const dom = new JSDOM(`<!doctype html>
    <html>
      <body>
        <div class="dshDesktopFrame" style="width: 1440px; height: 900px;">
          <aside class="dshDesktopSidebarSurface" style="width: 280px;"></aside>
          <main class="dshDesktopConversationSurface" style="width: 600px;"></main>
          <aside class="dshDesktopRightbarSurface" style="width: 560px;">
            <div class="panelBox" data-sidebar-right-panel="push" data-sidebar-right-open="true" style="width: 950px;"></div>
          </aside>
        </div>
      </body>
    </html>`, {
    url: 'http://127.0.0.1/',
  })
  const win = dom.window
  win.innerWidth = 1440

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevHTMLElement = globalThis.HTMLElement

  globalThis.window = win
  globalThis.document = win.document
  globalThis.HTMLElement = win.HTMLElement

  const doc = win.document
  const sidebar = doc.querySelector('.dshDesktopSidebarSurface')
  const panel = doc.querySelector('.panelBox')
  if (sidebar) {
    sidebar.getBoundingClientRect = () => ({ left: 0, right: 280, width: 280, top: 0, bottom: 900, height: 900 })
  }
  if (panel) {
    panel.getBoundingClientRect = () => ({ left: 880, right: 1440, width: 560, top: 0, bottom: 900, height: 900 })
  }

  return {
    dom,
    win,
    doc,
    teardown() {
      dom.window.close()
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
    },
  }
}

describe('workbench/split-layout split modules', () => {
  let activeEnv = null

  afterEach(() => {
    resetWorkbenchHostAdapter()
    splitFocusWidth.resetWorkbenchWidthMemory()
    splitLayout.resetSplitReconciliationForTests()
    resetConversationCollapseForTests()
    resetWorkbenchFocusMemory()
    if (activeEnv) {
      activeEnv.teardown()
      activeEnv = null
    }
  })

  it('preserves 1:1 export parity and re-export identity across split modules', () => {
    assert.deepEqual(Object.keys(splitLayout).sort(), EXPECTED_SPLIT_EXPORTS)
    assert.equal(splitLayout.WORKBENCH_SPLIT_MIN_STYLE_ID, splitMinChrome.WORKBENCH_SPLIT_MIN_STYLE_ID)
    assert.equal(splitLayout.WORKBENCH_SPLIT_MIN_CSS, splitMinChrome.WORKBENCH_SPLIT_MIN_CSS)
    assert.equal(splitLayout.tagWorkbenchPanel, splitMinChrome.tagWorkbenchPanel)
    assert.equal(splitLayout.ensureSplitMinChrome, splitMinChrome.ensureSplitMinChrome)
    assert.equal(splitLayout.syncSplitMaxCssVar, splitMinChrome.syncSplitMaxCssVar)
    assert.equal(splitLayout.clampLiveSplitDom, splitMinChrome.clampLiveSplitDom)
    assert.equal(splitLayout.setWorkbenchFocus, splitFocusWidth.setWorkbenchFocus)
    assert.equal(splitLayout.resetWorkbenchWidthMemory, splitFocusWidth.resetWorkbenchWidthMemory)
  })

  it('split-min-chrome injects styles idempotently, tags native panel cleanly, and clamps DOM widths', () => {
    activeEnv = setupWorkbenchDom()
    const { doc } = activeEnv
    const frame = doc.querySelector('.dshDesktopFrame')
    const panel = doc.querySelector('.panelBox')
    assert.ok(frame)
    assert.ok(panel)

    const firstStyle = splitMinChrome.ensureSplitMinChrome(doc)
    const secondStyle = splitMinChrome.ensureSplitMinChrome(doc)
    assert.ok(firstStyle)
    assert.equal(secondStyle, firstStyle)
    assert.equal(doc.querySelectorAll(`#${splitMinChrome.WORKBENCH_SPLIT_MIN_STYLE_ID}`).length, 1)

    frame.setAttribute(WORKBENCH_PANEL_ATTR, '')
    const tagged = splitMinChrome.tagWorkbenchPanel(doc)
    assert.equal(tagged, panel)
    assert.equal(frame.hasAttribute(WORKBENCH_PANEL_ATTR), false)
    assert.equal(panel.hasAttribute(WORKBENCH_PANEL_ATTR), true)

    const env = { doc, viewportWidth: 1440, officialSidebarWidth: 280 }
    const state = { panelOpen: true, width: 950 }
    const maxPx = workbenchSplitMaxPanelPx(state, env)
    assert.ok(maxPx < 950)

    panel.style.width = '1150px'
    splitMinChrome.clampLiveSplitDom(state, env)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), `${maxPx}px`)
    assert.equal(panel.style.width, `${maxPx}px`)

    assert.equal(splitMinChrome.syncSplitMaxCssVar({ panelOpen: false }, env), false)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), '')

    assert.equal(splitMinChrome.syncSplitMaxCssVar(state, env), true)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), `${maxPx}px`)
  })

  it('split-focus-width switches native sidebarRight focus modes and persists user intent', () => {
    activeEnv = setupWorkbenchDom()
    const { doc } = activeEnv
    const env = { doc, viewportWidth: 1440, officialSidebarWidth: 280 }
    const sessionId = 's-focus-517'
    const tabId = 'omnimux-assets:library'
    let expanded = true
    let fullscreen = false
    const panel = doc.querySelector('.panelBox')
    const syncDom = () => {
      panel.setAttribute('data-sidebar-right-panel', fullscreen ? 'fullscreen' : 'push')
      if (expanded) panel.setAttribute('data-sidebar-right-open', 'true')
      else panel.removeAttribute('data-sidebar-right-open')
    }
    syncDom()
    bindWorkbenchDeps({
      sidebarRight: {
        mounted: { getSnapshot: () => sessionId, subscribe: () => () => {} },
        active: () => (expanded ? { id: 'tab-1', kind: tabId } : null),
        isExpanded: () => expanded,
        isFullscreen: () => fullscreen,
        enterFullscreen: () => { expanded = true; fullscreen = true; syncDom() },
        exitFullscreen: () => { fullscreen = false; syncDom() },
        toggleExpanded: () => { expanded = !expanded; if (!expanded) fullscreen = false; syncDom() },
      },
    })

    let changes = 0
    const unsub = subscribeWorkbench(() => {
      changes += 1
    })

    assert.equal(splitFocusWidth.setWorkbenchFocus('invalid-mode', env, tabId), false)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.gui, env, tabId), true)
    assert.equal(fullscreen, true)
    assert.equal(getConversationCollapsed(), true)
    assert.equal(focusRecordForTab(sessionId, tabId).mode, WORKBENCH_FOCUS.gui)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.split, env, tabId), true)
    assert.equal(expanded, true)
    assert.equal(fullscreen, false)
    assert.equal(getConversationCollapsed(), false)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.chat, env, tabId), true)
    assert.equal(expanded, false)

    bindWorkbenchDeps({ sidebarRight: null })
    panel.removeAttribute('data-sidebar-right-open')
    resetHostFullscreenGuardForTests(doc)
    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.chat, env, tabId), false)
    assert.ok(changes >= 4)
    unsub()
  })
})
