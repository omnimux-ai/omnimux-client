import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
} from './nav-rail-constants.js'
import {
  createHostSystemTriggers,
  findAccountMenuElement,
  findDirectSettingsTrigger,
  selectDesktopUpdatesSettingsTab,
} from './nav-rail-host.js'
import {
  createNavRailOverlays,
  ensureNavRailDom,
} from './nav-rail-menus.js'
import {
  clearDocNavRailState,
  reconcileSecondarySidebarView,
} from './nav-rail-state.js'
import {
  getBusinessForcedLeftCollapse,
  getExplicitLeftCollapseIntent,
  LEFT_COLLAPSED_HTML_ATTR,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
} from './sidebar-toggle-topbar.js'

/** @type {JSDOM | undefined} */
let activeDom

function setupDom(html = '<!doctype html><html><body><div id="root"></div></body></html>') {
  activeDom = new JSDOM(html, { url: 'http://localhost/' })
  const { window } = activeDom
  return { doc: window.document, win: window }
}

afterEach(() => {
  setBusinessForcedLeftCollapse(false)
  setExplicitLeftCollapseIntent(null)
  activeDom?.window?.close()
  activeDom = undefined
})

describe('nav-rail extracted modules (host, menus, state)', () => {
  it('filters sidebar settings triggers, ignores rail menus in account menu search, and selects desktop updates tab', () => {
    const { doc, win } = setupDom(`<!doctype html><html><body>
      <div role="dialog"><button><span data-slot="settings.trigger"></span></button></div>
      <div data-slot="sidebar.settings"><button id="direct-settings"><span data-slot="settings.trigger"></span></button></div>
      <div id="${NAV_RAIL_MORE_FALLBACK_ID}" role="menu"></div>
      <div id="${NAV_RAIL_PIN_CONTEXT_MENU_ID}" role="menu"></div>
      <div id="account-menu" role="menu"></div>
      <div data-shortcut-modal="settings">
        <nav>
          <button type="button">General</button>
          <button type="button" id="desktop-tab">桌面设置</button>
        </nav>
      </div>
    </body></html>`)

    assert.equal(findDirectSettingsTrigger(doc)?.id, 'direct-settings')
    assert.equal(findAccountMenuElement(doc)?.id, 'account-menu')

    let tabClicks = 0
    doc.getElementById('desktop-tab')?.addEventListener('click', () => {
      tabClicks += 1
    })
    assert.equal(selectDesktopUpdatesSettingsTab(doc), true)
    assert.equal(tabClicks, 1)

    const triggers = createHostSystemTriggers(doc, win)
    triggers.openSettings()
    triggers.cancelSettingsAnchor()
    triggers.dispose()
  })

  it('reuses nav rail DOM and manages pin context menu Escape/outside close, tooltip syncing, and teardown', () => {
    const { doc, win } = setupDom()
    const railFirst = ensureNavRailDom(doc)
    const railSecond = ensureNavRailDom(doc)
    assert.equal(railFirst, railSecond)
    assert.equal(doc.querySelectorAll(`#${NAV_RAIL_ID}`).length, 1)
    assert.equal(railFirst.querySelectorAll('[data-omnimux-rail-item]').length, 9)

    let syncCalls = 0
    const overlays = createNavRailOverlays(doc, win, {
      onSync: () => {
        syncCalls += 1
      },
    })

    const homeBtn = railFirst.querySelector('[data-omnimux-rail-item="home"]')
    const updatesBtn = railFirst.querySelector('[data-omnimux-rail-item="updates"]')
    assert.ok(homeBtn && updatesBtn)
    updatesBtn.hidden = false
    updatesBtn.setAttribute('data-tooltip', '更新可用')

    overlays.showTooltipFor(updatesBtn)
    const tooltip = doc.querySelector('.omnimux-nav-rail-tooltip')
    assert.equal(tooltip?.textContent, '更新可用')
    assert.equal(tooltip?.getAttribute('data-visible'), 'true')

    overlays.syncActiveTooltipLabel(homeBtn, '不应覆盖', true)
    assert.equal(tooltip?.textContent, '更新可用')

    overlays.syncActiveTooltipLabel(updatesBtn, '新版已就绪', true)
    assert.equal(tooltip?.textContent, '新版已就绪')

    overlays.syncActiveTooltipLabel(updatesBtn, '', false)
    assert.equal(tooltip?.getAttribute('data-visible'), 'false')

    overlays.openPinContextMenu(homeBtn, 'assets')
    assert.ok(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID))

    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    assert.equal(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID), null)

    overlays.openPinContextMenu(homeBtn, 'assets')
    assert.ok(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID))
    doc.body.dispatchEvent(new win.Event('pointerdown', { bubbles: true }))
    assert.equal(doc.getElementById(NAV_RAIL_PIN_CONTEXT_MENU_ID), null)
    assert.equal(syncCalls, 0)

    overlays.dispose()
    assert.equal(doc.querySelector('.omnimux-nav-rail-tooltip'), null)
  })

  it('tracks business forced collapse and home restore preference via reconcileSecondarySidebarView and clears state', () => {
    const { doc } = setupDom()
    const syncFn = () => {}

    reconcileSecondarySidebarView(doc, 'home', 'business')
    assert.equal(getBusinessForcedLeftCollapse(), true)
    assert.equal(doc.documentElement.hasAttribute(LEFT_COLLAPSED_HTML_ATTR), true)

    reconcileSecondarySidebarView(doc, 'business', 'home')
    assert.equal(getBusinessForcedLeftCollapse(), false)

    setExplicitLeftCollapseIntent(false)
    clearDocNavRailState(doc, syncFn)
    assert.equal(getBusinessForcedLeftCollapse(), false)
    assert.equal(getExplicitLeftCollapseIntent(), false)
  })
})
