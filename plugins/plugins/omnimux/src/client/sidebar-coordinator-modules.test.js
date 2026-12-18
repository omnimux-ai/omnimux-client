import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import * as coordinator from './sidebar-coordinator.js'
import * as registry from './sidebar-explore-registry.js'
import * as collapsedMenu from './sidebar-collapsed-new-menu.js'

const EXPECTED_COORDINATOR_EXPORTS = [
  'ALPHA_DESCRIPTION',
  'EXPLORE_MENU_ITEMS',
  'RELEASE_CHANNEL',
  'SIDEBAR_GLOBAL',
  'SIDEBAR_GLOBAL_KEY',
  'activateExploreItem',
  'activatePinnedEntry',
  'computeNewMenuPosition',
  'filterExploreItemsForChannel',
  'getConvergedRowsForTests',
  'getPinnedRowsForTests',
  'getPlaceCountForTests',
  'getSidebarObserverTargetForTests',
  'installSidebarGlobal',
  'isAlphaEntry',
  'isAlphaExploreItem',
  'isConvergedEntry',
  'isPinnedSidebarEntry',
  'openCollapsedNewMenuAt',
  'resetSidebarCoordinatorForTests',
  'resolveExploreMenuItems',
  'setReleaseChannelForTests',
  'subscribeExploreItems',
]

const SAMPLE_ICON_SVG = '<svg viewBox="0 0 16 16" width="14" height="14"></svg>'

function setupDom(rect = { left: 20, top: 40, bottom: 72, width: 36, height: 32 }) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const win = dom.window
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevHTMLElement = globalThis.HTMLElement
  const prevElement = globalThis.Element
  const prevEvent = globalThis.Event
  const prevMouseEvent = globalThis.MouseEvent
  const prevKeyboardEvent = globalThis.KeyboardEvent

  globalThis.window = win
  globalThis.document = win.document
  globalThis.HTMLElement = win.HTMLElement
  globalThis.Element = win.Element
  globalThis.Event = win.Event
  globalThis.MouseEvent = win.MouseEvent
  globalThis.KeyboardEvent = win.KeyboardEvent

  win.innerWidth = 1280
  win.innerHeight = 800
  const anchor = win.document.createElement('button')
  anchor.type = 'button'
  anchor.getBoundingClientRect = () => ({ ...rect })
  win.document.body.append(anchor)

  return {
    win,
    anchor,
    teardown() {
      collapsedMenu.resetCollapsedNewMenuForTests()
      dom.window.close()
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
      globalThis.Element = prevElement
      globalThis.Event = prevEvent
      globalThis.MouseEvent = prevMouseEvent
      globalThis.KeyboardEvent = prevKeyboardEvent
    },
  }
}

describe('sidebar-coordinator split modules', () => {
  let activeDom = null

  afterEach(() => {
    registry.resetExploreRegistryForTests()
    if (activeDom) {
      activeDom.teardown()
      activeDom = null
    }
  })

  it('preserves 1:1 export parity and canonical re-export identity', () => {
    assert.deepEqual(Object.keys(coordinator).sort(), EXPECTED_COORDINATOR_EXPORTS)
    assert.equal(coordinator.ALPHA_DESCRIPTION, registry.ALPHA_DESCRIPTION)
    assert.equal(coordinator.EXPLORE_MENU_ITEMS, registry.EXPLORE_MENU_ITEMS)
    assert.equal(coordinator.isAlphaEntry, registry.isAlphaEntry)
    assert.equal(coordinator.isPinnedSidebarEntry, registry.isPinnedSidebarEntry)
    assert.equal(coordinator.isConvergedEntry, registry.isConvergedEntry)
    assert.equal(coordinator.subscribeExploreItems, registry.subscribeExploreItems)
    assert.equal(coordinator.filterExploreItemsForChannel, registry.filterExploreItemsForChannel)
    assert.equal(coordinator.computeNewMenuPosition, collapsedMenu.computeNewMenuPosition)
  })

  it('validates, deduplicates, filters by channel, and resets explore registry records', () => {
    assert.equal(registry.isAlphaEntry('omnimux-device'), false)
    assert.equal(registry.isAlphaEntry('omnimux-device-entry'), false)
    assert.equal(registry.isAlphaEntry('omnimux-analytics'), true)
    assert.equal(registry.isAlphaEntry('omnimux-avatar'), true)
    assert.equal(registry.isAlphaEntry(''), false)
    assert.equal(registry.isAlphaEntry(null), false)
    assert.equal(registry.isPinnedSidebarEntry('omnimux-workflow-entry'), true)
    assert.equal(registry.isConvergedEntry('omnimux-workflow-entry'), false)
    assert.equal(registry.isConvergedEntry('omnimux-custom-plugin'), true)
    assert.equal(registry.isConvergedEntry('third-party-widget'), false)

    let notifications = 0
    const unsub = registry.subscribeExploreItems(() => {
      notifications += 1
    })

    const badDispose = registry.registerExploreItemRecord({ id: '', label: 'Bad', iconSvg: SAMPLE_ICON_SVG })
    badDispose()
    const collisionDispose = registry.registerExploreItemRecord({ id: 'clip', label: 'Dup', iconSvg: SAMPLE_ICON_SVG })
    collisionDispose()
    assert.equal(notifications, 0)

    const disposeFirst = registry.registerExploreItemRecord({
      id: 'partner-plugin',
      label: 'First Label',
      iconSvg: SAMPLE_ICON_SVG,
      tabId: 'partner-plugin:home',
      entryId: 'spoofed-entry',
    })
    assert.equal(notifications, 1)

    const disposeSecond = registry.registerExploreItemRecord({
      id: 'partner-plugin',
      label: 'Second Label',
      iconSvg: SAMPLE_ICON_SVG,
      tabId: 'partner-plugin:home',
    })
    assert.equal(notifications, 2)

    const disposeAlpha = registry.registerExploreItemRecord({
      id: 'analytics',
      label: '数据分析',
      iconSvg: SAMPLE_ICON_SVG,
      tabId: 'omnimux-analytics:library',
    })
    assert.equal(notifications, 3)

    registry.setReleaseChannelForTests('development')
    const devItems = registry.resolveExploreMenuItemsFromRegistry()
    const partnerItem = devItems.find((item) => item.id === 'partner-plugin')
    assert.equal(partnerItem?.label, 'Second Label')
    assert.equal(Object.hasOwn(partnerItem || {}, 'entryId'), false)
    assert.equal(devItems.some((item) => item.id === 'device'), false)
    assert.equal(devItems.some((item) => item.id === 'analytics'), true)

    registry.setReleaseChannelForTests('production')
    const prodItems = registry.resolveExploreMenuItemsFromRegistry()
    assert.equal(prodItems.some((item) => item.id === 'device'), false)
    assert.equal(prodItems.some((item) => item.id === 'analytics'), false)
    assert.equal(prodItems.some((item) => item.id === 'partner-plugin'), true)

    disposeFirst()
    assert.equal(notifications, 3)
    disposeAlpha()
    assert.equal(notifications, 4)
    disposeSecond()
    disposeSecond()
    assert.equal(notifications, 5)

    unsub()
    registry.resetExploreRegistryForTests()
    const restored = registry.resolveExploreMenuItemsFromRegistry()
    assert.equal(restored.some((item) => item.id === 'partner-plugin'), false)
  })

  it('positions, opens, guards topbar clicks, dismisses on Escape, and binds collapsed new-menu', () => {
    activeDom = setupDom({ left: 1200, top: 750, bottom: 780, width: 32, height: 30 })
    const { win, anchor } = activeDom

    const clamped = collapsedMenu.computeNewMenuPosition(anchor, { innerWidth: 1280, innerHeight: 800 })
    assert.deepEqual(clamped, { left: 1092, top: 648 })

    anchor.dataset.omnimuxTopbarNewSession = '1'
    const iconChild = win.document.createElement('span')
    anchor.append(iconChild)

    let sessionClicks = 0
    let projectClicks = 0
    const sessionBtn = win.document.createElement('button')
    sessionBtn.type = 'button'
    sessionBtn.textContent = 'New Session'
    sessionBtn.addEventListener('click', () => {
      sessionClicks += 1
    })

    const projectBtn = win.document.createElement('button')
    projectBtn.type = 'button'
    projectBtn.textContent = 'New Project'
    projectBtn.addEventListener('click', () => {
      projectClicks += 1
    })

    collapsedMenu.openNewMenu(anchor, sessionBtn, projectBtn)
    const menu = win.document.getElementById('omnimux-sidebar-new-menu')
    assert.ok(menu)
    assert.equal(menu.querySelectorAll('button').length, 2)

    iconChild.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true }))
    assert.ok(win.document.getElementById('omnimux-sidebar-new-menu'))

    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(win.document.getElementById('omnimux-sidebar-new-menu'), null)

    collapsedMenu.openNewMenu(anchor, sessionBtn, null)
    const singleMenu = win.document.getElementById('omnimux-sidebar-new-menu')
    assert.ok(singleMenu)
    assert.equal(singleMenu.querySelectorAll('button').length, 1)
    singleMenu.querySelector('button')?.click()
    assert.equal(sessionClicks, 1)
    assert.equal(win.document.getElementById('omnimux-sidebar-new-menu'), null)

    let collapsed = true
    collapsedMenu.bindCollapsedNewMenu(sessionBtn, {
      isCollapsed: () => collapsed,
      getProjectButton: () => projectBtn,
    })
    assert.equal(sessionBtn.dataset.omnimuxCollapsedMenu, '1')

    // One-shot skip after clicking sessionItem lets the next programmatic click pass through.
    sessionBtn.click()
    assert.equal(sessionClicks, 2)
    assert.equal(win.document.getElementById('omnimux-sidebar-new-menu'), null)

    // Subsequent collapsed click opens the 2-item menu and suppresses direct click.
    sessionBtn.click()
    assert.equal(sessionClicks, 2)
    const boundMenu = win.document.getElementById('omnimux-sidebar-new-menu')
    assert.ok(boundMenu)
    const buttons = boundMenu.querySelectorAll('button')
    buttons.item(1)?.click()
    assert.equal(projectClicks, 1)

    collapsed = false
    collapsedMenu.openNewMenu(anchor, sessionBtn, projectBtn)
    assert.ok(win.document.getElementById('omnimux-sidebar-new-menu'))
    collapsedMenu.resetCollapsedNewMenuForTests()
    assert.equal(win.document.getElementById('omnimux-sidebar-new-menu'), null)
  })
})
