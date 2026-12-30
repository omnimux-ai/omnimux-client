import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import {
  BOTS_HIDDEN_STORAGE_KEY,
  SIDEBAR_BOTS_HEIGHT_STORAGE_KEY,
  SIDEBAR_BOTS_KEYBOARD_STEP,
  SIDEBAR_BOTS_MIN_HEIGHT,
  SIDEBAR_PROJECTS_MIN_LIST_HEIGHT,
  SidebarBotsProjectsSplit,
  clampBotsSplitHeight,
  readPersistedBotsHeight,
  readPersistedBotsHidden,
  writePersistedBotsHeight,
  writePersistedBotsHidden,
} from './sidebar-split.js'
import { PROJECTS_COLLAPSE_CSS } from '../projects-collapse.js'

function withDomGlobals(dom, fn) {
  const keys = ['window', 'document', 'ResizeObserver', 'HTMLElement', 'MouseEvent', 'KeyboardEvent']
  const prev = new Map()
  for (const key of keys) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
  }
  const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, desc] of prev) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
  })
}

test('clampBotsSplitHeight enforces 88px floor and reserves 120px minimum Projects list height', () => {
  assert.equal(clampBotsSplitHeight(40, 500, 36), SIDEBAR_BOTS_MIN_HEIGHT)
  assert.equal(clampBotsSplitHeight(Number.NaN, 500, 36), SIDEBAR_BOTS_MIN_HEIGHT)
  assert.equal(clampBotsSplitHeight(200, 500, 36), 200)
  // 500 - 36 - 120 = 344 max
  assert.equal(clampBotsSplitHeight(480, 500, 36), 500 - 36 - SIDEBAR_PROJECTS_MIN_LIST_HEIGHT)
  // Tiny split height floors cleanly to 88
  assert.equal(clampBotsSplitHeight(200, 150, 36), SIDEBAR_BOTS_MIN_HEIGHT)
  // Unknown splitHeight (e.g. SSR) keeps >= 88
  assert.equal(clampBotsSplitHeight(50, 0, 36), SIDEBAR_BOTS_MIN_HEIGHT)
  assert.equal(clampBotsSplitHeight(220, 0, 36), 220)
})

test('persisted Bots height handles storage read, write, removal, and throwing storage gracefully', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  assert.equal(readPersistedBotsHeight(dom.window), null)
  writePersistedBotsHeight(dom.window, 240.6)
  assert.equal(dom.window.localStorage.getItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY), '241')
  assert.equal(readPersistedBotsHeight(dom.window), 241)

  dom.window.localStorage.setItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY, '-10')
  assert.equal(readPersistedBotsHeight(dom.window), null)

  writePersistedBotsHeight(dom.window, null)
  assert.equal(readPersistedBotsHeight(dom.window), null)

  const throwingWin = {
    localStorage: {
      getItem() { throw new Error('SecurityError') },
      setItem() { throw new Error('QuotaExceededError') },
      removeItem() { throw new Error('QuotaExceededError') },
    },
  }
  assert.equal(readPersistedBotsHeight(throwingWin), null)
  assert.doesNotThrow(() => writePersistedBotsHeight(throwingWin, 200))
  assert.doesNotThrow(() => writePersistedBotsHeight(throwingWin, null))
})

test('SidebarBotsProjectsSplit supports mouse drag clamp, persistence, keyboard arrows, Home, and double-click reset', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  dom.window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }

  await withDomGlobals(dom, async () => {
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarBotsProjectsSplit, {
        botsSlot: createElement('div', { className: 'bots-inner' }, 'Bots'),
        projectsSlot: createElement('div', { className: 'ws-inner' },
          createElement('div', { 'data-sidebar-workspace-header': '' }, 'Header'),
        ),
        resizeLabel: 'Resize split',
        resizeTooltip: 'Drag or double-click',
      }))
    })

    const splitEl = container.querySelector('.omx-sidebar-split')
    const botsPane = container.querySelector('.omx-sidebar-bots-pane')
    const handle = container.querySelector('.omx-sidebar-split-handle')
    const projectsHeader = container.querySelector('[data-sidebar-workspace-header]')

    splitEl.getBoundingClientRect = () => ({ width: 260, height: 600, top: 0, bottom: 600, left: 0, right: 260 })
    botsPane.getBoundingClientRect = () => ({ width: 260, height: 180, top: 0, bottom: 180, left: 0, right: 260 })
    projectsHeader.getBoundingClientRect = () => ({ width: 260, height: 36, top: 180, bottom: 216, left: 0, right: 260 })

    assert.equal(splitEl.getAttribute('data-omnimux-split-custom'), '0')
    assert.equal(handle.getAttribute('role'), 'separator')
    assert.equal(handle.getAttribute('aria-orientation'), 'horizontal')
    assert.equal(handle.getAttribute('aria-valuemin'), String(SIDEBAR_BOTS_MIN_HEIGHT))

    // Mouse drag +90px -> 180 + 90 = 270px
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 180 }))
    })
    assert.equal(handle.getAttribute('data-dragging'), 'true')

    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientY: 270 }))
    })
    assert.equal(splitEl.getAttribute('data-omnimux-split-custom'), '1')
    assert.equal(splitEl.style.getPropertyValue('--omnimux-sidebar-bots-height'), '270px')

    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientY: 270 }))
    })
    assert.equal(handle.hasAttribute('data-dragging'), false)
    assert.equal(dom.window.localStorage.getItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY), '270')

    // ArrowDown increases by 8px, ArrowUp decreases by 8px
    await act(async () => {
      handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    })
    assert.equal(splitEl.style.getPropertyValue('--omnimux-sidebar-bots-height'), `${270 + SIDEBAR_BOTS_KEYBOARD_STEP}px`)
    assert.equal(dom.window.localStorage.getItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY), String(270 + SIDEBAR_BOTS_KEYBOARD_STEP))

    await act(async () => {
      handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' }))
    })
    assert.equal(splitEl.style.getPropertyValue('--omnimux-sidebar-bots-height'), '270px')

    // Double-click resets back to auto 40%
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
    })
    assert.equal(splitEl.getAttribute('data-omnimux-split-custom'), '0')
    assert.equal(dom.window.localStorage.getItem(SIDEBAR_BOTS_HEIGHT_STORAGE_KEY), null)

    // Keyboard ArrowDown after reset steps from current height, then Home resets
    await act(async () => {
      handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    })
    assert.equal(splitEl.getAttribute('data-omnimux-split-custom'), '1')
    await act(async () => {
      handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Home' }))
    })
    assert.equal(splitEl.getAttribute('data-omnimux-split-custom'), '0')

    // Window blur mid-drag also settles dragging cleanly
    await act(async () => {
      handle.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 180 }))
    })
    assert.equal(handle.getAttribute('data-dragging'), 'true')
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event('blur'))
    })
    assert.equal(handle.hasAttribute('data-dragging'), false)

    await act(async () => { root.unmount() })
  })
})

test('persisted Bots hidden state handles storage read, write, event broadcast, restore button, and throwing storage', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  dom.window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  assert.equal(readPersistedBotsHidden(dom.window), false)
  writePersistedBotsHidden(dom.window, true)
  assert.equal(dom.window.localStorage.getItem(BOTS_HIDDEN_STORAGE_KEY), '1')
  assert.equal(readPersistedBotsHidden(dom.window), true)

  await withDomGlobals(dom, async () => {
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    await act(async () => {
      root.render(createElement(SidebarBotsProjectsSplit, {
        botsSlot: createElement('div', { className: 'bots-inner' }, 'Bots'),
        projectsSlot: createElement('div', { className: 'ws-inner' }, 'Projects'),
        resizeLabel: 'Resize split',
        resizeTooltip: 'Drag or double-click',
        restoreBotsLabel: '开启 Bots 栏',
      }))
    })
    const splitEl = container.querySelector('.omx-sidebar-split')
    assert.equal(splitEl.getAttribute('data-omnimux-bots-hidden'), 'true')
    const restoreBtn = container.querySelector('[data-omnimux-bots-restore="1"]')
    assert.ok(restoreBtn)
    assert.equal(restoreBtn.textContent, '开启 Bots 栏')

    await act(async () => { restoreBtn.click() })
    assert.equal(splitEl.getAttribute('data-omnimux-bots-hidden'), 'false')
    assert.equal(container.querySelector('[data-omnimux-bots-restore="1"]'), null)
    assert.equal(dom.window.localStorage.getItem(BOTS_HIDDEN_STORAGE_KEY), null)

    await act(async () => { writePersistedBotsHidden(dom.window, true) })
    assert.equal(splitEl.getAttribute('data-omnimux-bots-hidden'), 'true')
    await act(async () => { root.unmount() })
  })

  const throwingWin = {
    localStorage: {
      getItem() { throw new Error('SecurityError') },
      setItem() { throw new Error('QuotaExceededError') },
      removeItem() { throw new Error('QuotaExceededError') },
    },
  }
  assert.equal(readPersistedBotsHidden(throwingWin), false)
  assert.doesNotThrow(() => writePersistedBotsHidden(throwingWin, true))
})

test('PROJECTS_COLLAPSE_CSS includes dual-pane flex split, natural collapsed Projects height, bots-hidden rules, and zero forbidden tokens', () => {
  assert.match(PROJECTS_COLLAPSE_CSS, /\[data-sidebar-scrollport\]:has\(\.omx-sidebar-split\)/)
  assert.match(PROJECTS_COLLAPSE_CSS, /--omnimux-sidebar-bots-max,\s*40%/)
  assert.match(PROJECTS_COLLAPSE_CSS, /--omnimux-sidebar-bots-height/)
  assert.match(PROJECTS_COLLAPSE_CSS, /\[data-omnimux-projects-collapsed="true"\][^}]*flex:\s*none/)
  assert.equal(/\[data-omnimux-projects-collapsed="true"\]\)\s*>\s*\.omx-sidebar-projects-pane\s*\{[^}]*margin-top:\s*auto/.test(PROJECTS_COLLAPSE_CSS), false)
  assert.match(PROJECTS_COLLAPSE_CSS, /\[data-omnimux-bots-hidden="true"\]/)
  assert.match(PROJECTS_COLLAPSE_CSS, /\[data-omnimux-bots-collapsed="true"\]/)
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('!important'), false)
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(PROJECTS_COLLAPSE_CSS), false)
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('\u00b7'), false)
  assert.equal(PROJECTS_COLLAPSE_CSS.includes('.dshDesktop'), false)
})
