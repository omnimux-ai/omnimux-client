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
  workbenchDefaultWidthPx,
  workbenchGuiWidthPx,
  workbenchSplitMaxPanelPx,
} from './geometry.js'
import {
  bindWorkbenchDeps,
  resetWorkbenchHostAdapter,
  setAttachedStore,
} from './host-adapter.js'

const EXPECTED_SPLIT_EXPORTS = [
  'WORKBENCH_SPLIT_MIN_CSS',
  'WORKBENCH_SPLIT_MIN_STYLE_ID',
  'applyDefaultWidth',
  'clampLiveSplitDom',
  'clampStoreOnPointerUp',
  'ensureSplitMinChrome',
  'installSplitConversationMin',
  'persistClampedSplitWidth',
  'reconcileRightbarFromRatio',
  'resetSplitReconciliationForTests',
  'resetWorkbenchWidthMemory',
  'setSplitResizeHandler',
  'setWorkbenchFocus',
  'settleConversationRatioAfterDrag',
  'syncSplitMaxCssVar',
  'tagWorkbenchPanel',
  'uninstallSplitConversationMin',
  'wrapStoreReduce',
]

function setupWorkbenchDom() {
  const dom = new JSDOM(`<!doctype html>
    <html>
      <body>
        <div class="dshDesktopFrame" style="width: 1440px; height: 900px;">
          <aside class="dshDesktopSidebarSurface" style="width: 280px;"></aside>
          <main class="dshDesktopConversationSurface" style="width: 600px;"></main>
          <aside class="dshDesktopRightbarSurface" style="width: 560px;">
            <div class="panelBox" data-sidebar-right-panel="push" data-sidebar-right-open="true" style="width: 950px;">
              <div class="panelResize_handle"></div>
            </div>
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

function makeFakeStore({ sessionId = 's-split-517', tabId = 'omnimux-assets:library', width = 600, panelOpen = true } = {}) {
  let state = {
    panelOpen,
    width,
    activePane: 'pane-1',
    splits: {
      kind: 'split',
      children: [{ kind: 'leaf', id: 'pane-1', active: tabId, tabs: [{ id: tabId, type: tabId }] }],
    },
  }
  let reduceCalls = 0
  return {
    getSnapshot: () => ({ sessionId, state }),
    reduce: (fn) => {
      reduceCalls += 1
      state = fn(state)
      return state
    },
    getState: () => state,
    getReduceCalls: () => reduceCalls,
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
    assert.equal(splitLayout.wrapStoreReduce, splitMinChrome.wrapStoreReduce)
    assert.equal(splitLayout.clampStoreOnPointerUp, splitMinChrome.clampStoreOnPointerUp)
    assert.equal(splitLayout.persistClampedSplitWidth, splitFocusWidth.persistClampedSplitWidth)
    assert.equal(splitLayout.setWorkbenchFocus, splitFocusWidth.setWorkbenchFocus)
    assert.equal(splitLayout.resetWorkbenchWidthMemory, splitFocusWidth.resetWorkbenchWidthMemory)
    assert.equal(splitLayout.applyDefaultWidth, splitFocusWidth.applyDefaultWidth)
  })

  it('split-min-chrome injects styles idempotently, tags panel cleanly, and clamps store + DOM widths', () => {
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

    const env = { viewportWidth: 1440, officialSidebarWidth: 280 }
    const store = makeFakeStore({ width: 950, panelOpen: true })
    setAttachedStore(store)
    focusRecordForTab(store.getSnapshot().sessionId, 'omnimux-assets:library').mode = WORKBENCH_FOCUS.split

    const maxPx = workbenchSplitMaxPanelPx(store.getState(), env)
    assert.ok(maxPx < 950)

    const wrapped = splitMinChrome.wrapStoreReduce(store)
    assert.equal(splitMinChrome.wrapStoreReduce(wrapped), wrapped)
    wrapped.reduce((cur) => ({ ...cur, width: 1200 }))
    assert.equal(store.getState().width, maxPx)

    doc.documentElement.style.setProperty('--dsh-sidebar-width', '1100px')
    panel.style.width = '1150px'
    splitMinChrome.clampLiveSplitDom(store.getState(), env)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), `${maxPx}px`)
    assert.equal(doc.documentElement.style.getPropertyValue('--dsh-sidebar-width'), `${maxPx}px`)
    assert.equal(panel.style.width, `${maxPx}px`)

    // Verify clampStoreOnPointerUp clamps an unwrapped oversized store snapshot
    const rawOversizedStore = makeFakeStore({ sessionId: 's-raw-517', width: 1120, panelOpen: true })
    setAttachedStore(rawOversizedStore)
    focusRecordForTab('s-raw-517', 'omnimux-assets:library').mode = WORKBENCH_FOCUS.split
    splitMinChrome.clampStoreOnPointerUp()
    assert.equal(rawOversizedStore.getState().width, workbenchSplitMaxPanelPx(rawOversizedStore.getState()))
    assert.equal(splitMinChrome.syncSplitMaxCssVar({ panelOpen: false }, env), false)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), '')

    assert.equal(splitMinChrome.syncSplitMaxCssVar(rawOversizedStore.getState(), env), true)
    assert.equal(doc.documentElement.style.getPropertyValue(WORKBENCH_SPLIT_MAX_CSS_VAR), `${maxPx}px`)
  })

  it('split-focus-width manages focus modes, split width persistence, and session default width application', () => {
    activeEnv = setupWorkbenchDom()
    const { doc } = activeEnv
    const env = { doc, viewportWidth: 1440, officialSidebarWidth: 280 }
    const sessionId = 's-focus-517'
    const tabId = 'omnimux-assets:library'
    const store = makeFakeStore({ sessionId, tabId, width: 520, panelOpen: true })
    setAttachedStore(store)

    let changes = 0
    const unsub = subscribeWorkbench(() => {
      changes += 1
    })

    assert.equal(splitFocusWidth.setWorkbenchFocus('invalid-mode', store, env, tabId), false)

    const guiWidth = workbenchGuiWidthPx(store.getState(), env)
    const guiRecord = { mode: WORKBENCH_FOCUS.gui }
    splitFocusWidth.persistClampedSplitWidth({ state: { panelOpen: true, width: 520 }, record: guiRecord, sessionId, tabId, env })
    assert.equal(guiRecord.splitWidth, undefined)

    const nearGuiRecord = { mode: WORKBENCH_FOCUS.split }
    splitFocusWidth.persistClampedSplitWidth({ state: { panelOpen: true, width: guiWidth }, record: nearGuiRecord, sessionId, tabId, env })
    assert.equal(nearGuiRecord.splitWidth, undefined)

    const splitRecord = focusRecordForTab(sessionId, tabId)
    splitRecord.mode = WORKBENCH_FOCUS.split
    splitFocusWidth.persistClampedSplitWidth({ state: { panelOpen: true, width: 1200 }, record: splitRecord, sessionId, tabId, env })
    const clampedSplit = workbenchSplitMaxPanelPx({ panelOpen: true, width: 1200 }, env)
    assert.equal(splitRecord.splitWidth, clampedSplit)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.gui, store, env, tabId), true)
    assert.equal(store.getState().width, guiWidth)
    assert.equal(getConversationCollapsed(), true)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.split, store, env, tabId), true)
    assert.equal(store.getState().panelOpen, true)
    assert.equal(getConversationCollapsed(), false)

    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.chat, store, env, tabId), true)
    assert.equal(store.getState().panelOpen, false)

    // Without an attached store, chat focus notifies workbench listeners and returns host collapse state
    bindWorkbenchDeps({})
    assert.equal(splitFocusWidth.setWorkbenchFocus(WORKBENCH_FOCUS.chat, null, env, tabId), false)
    assert.ok(changes >= 4)
    unsub()

    // applyDefaultWidth applies once per session+tab unless reset or forced
    const defaultStore = makeFakeStore({ sessionId: 's-default-517', tabId, width: 320, panelOpen: true })
    focusRecordForTab('s-default-517', tabId).mode = WORKBENCH_FOCUS.split
    const expectedDefault = Math.min(
      workbenchDefaultWidthPx(defaultStore.getState(), env),
      workbenchSplitMaxPanelPx(defaultStore.getState(), env),
    )
    const applied = splitFocusWidth.applyDefaultWidth(null, 's-default-517', defaultStore, env, false, tabId)
    assert.equal(applied, expectedDefault)
    assert.equal(defaultStore.getState().width, expectedDefault)
    assert.equal(splitFocusWidth.applyDefaultWidth(null, 's-default-517', defaultStore, env, false, tabId), null)

    splitFocusWidth.resetWorkbenchWidthMemory()
    assert.equal(splitFocusWidth.applyDefaultWidth(null, 's-default-517', defaultStore, env, false, tabId), expectedDefault)
  })
})
