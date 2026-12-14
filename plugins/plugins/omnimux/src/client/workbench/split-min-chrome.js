/**
 * Workbench Split Min-Chrome & Store Width Clamping.
 * Manages split-panel max-width CSS variables, DOM panel tagging,
 * inline style clamping, and store reducer width guards.
 */

import { CONVERSATION_COLLAPSED_ATTR } from '../conversation-collapse.js'
import {
  getAttachedStore,
  hostDocument,
  liveSnapshot,
} from './host-adapter.js'
import {
  WORKBENCH_PANEL_ATTR,
  WORKBENCH_SPLIT_MAX_CSS_VAR,
  clampSplitPanelWidth,
  findWorkbenchPanelElement,
  isWorkbenchPanelDragging,
  splitConversationMinApplies,
  workbenchSplitMaxPanelPx,
} from './geometry.js'

export const WORKBENCH_SPLIT_MIN_STYLE_ID = 'omnimux-split-conversation-min-chrome'

export const WORKBENCH_SPLIT_MIN_CSS = `
html:not([${CONVERSATION_COLLAPSED_ATTR}]) [${WORKBENCH_PANEL_ATTR}]:not([data-sidebar-right-panel="fullscreen"]){
  max-width:min(100vw,var(${WORKBENCH_SPLIT_MAX_CSS_VAR},100vw))!important;
}
`

const wrappedStores = new WeakSet()

/**
 * Stamp WORKBENCH_PANEL_ATTR on the resolved panel (idempotent) so
 * the split-min CSS max-width binds to the real right panel permanently.
 * @param {Document} [doc]
 * @returns {Element | null} the resolved panel
 */
export function tagWorkbenchPanel(doc = hostDocument()) {
  // 清理可能被误标的外层 AppFrame 节点，保证桌面外框永远不被 max-width 误截断
  try {
    doc?.querySelector?.('.dshDesktopFrame[' + WORKBENCH_PANEL_ATTR + '], [class*="frame"][' + WORKBENCH_PANEL_ATTR + ']')?.removeAttribute?.(WORKBENCH_PANEL_ATTR)
  } catch (error) {
    console.debug('[omnimux-split] frame panel attribute cleanup skipped', error)
  }
  const panel = findWorkbenchPanelElement(doc)
  if (panel && typeof panel.setAttribute === 'function' && !panel.hasAttribute?.(WORKBENCH_PANEL_ATTR)) {
    if (!panel.classList?.contains('dshDesktopFrame') && (typeof panel.matches !== 'function' || !panel.matches('.dshDesktopFrame, [class*="frame"]'))) {
      try {
        panel.setAttribute(WORKBENCH_PANEL_ATTR, '')
      } catch (error) {
        console.debug('[omnimux-split] panel attribute tagging skipped', error)
      }
    }
  }
  return panel
}

/**
 * Ensure split-min CSS stylesheet exists in document head.
 * @param {Document} [doc]
 * @returns {HTMLStyleElement | null}
 */
export function ensureSplitMinChrome(doc = hostDocument()) {
  if (!doc?.head) return null
  let style = typeof doc.getElementById === 'function' ? doc.getElementById(WORKBENCH_SPLIT_MIN_STYLE_ID) : null
  if (!style) {
    style = doc.createElement('style')
    style.id = WORKBENCH_SPLIT_MIN_STYLE_ID
    doc.head.append(style)
  }
  if (style.textContent !== WORKBENCH_SPLIT_MIN_CSS) {
    style.textContent = WORKBENCH_SPLIT_MIN_CSS
  }
  return style
}

/**
 * Sync the split maximum CSS variable on documentElement.
 * @param {object} [state]
 * @param {object} [env]
 * @returns {boolean}
 */
export function syncSplitMaxCssVar(state = liveSnapshot()?.state, env = {}) {
  const root = hostDocument()?.documentElement
  if (!root?.style?.setProperty) return false
  ensureSplitMinChrome()
  if (!splitConversationMinApplies(state, env)) {
    try {
      root.style.removeProperty(WORKBENCH_SPLIT_MAX_CSS_VAR)
    } catch (error) {
      console.debug('[omnimux-split] split max CSS var removal skipped', error)
    }
    return false
  }
  tagWorkbenchPanel(hostDocument())
  root.style.setProperty(WORKBENCH_SPLIT_MAX_CSS_VAR, `${workbenchSplitMaxPanelPx(state, env)}px`)
  return true
}

function clampStyleWidth(style, prop, max) {
  if (!style) return
  let raw = ''
  if (prop && typeof style.getPropertyValue === 'function') {
    raw = style.getPropertyValue(prop)
  } else {
    raw = style.width
  }
  const current = Number.parseFloat(raw)
  if (Number.isFinite(current) && current > max) {
    if (prop && typeof style.setProperty === 'function') {
      style.setProperty(prop, `${max}px`)
    } else {
      style.width = `${max}px`
    }
  }
}

/**
 * Clamp live DOM split widths to maximum ceiling.
 * @param {object} [state]
 * @param {object} [env]
 */
export function clampLiveSplitDom(state = liveSnapshot()?.state, env = {}) {
  syncSplitMaxCssVar(state, env)
  if (!splitConversationMinApplies(state, env)) return
  const doc = hostDocument()
  const panel = findWorkbenchPanelElement(doc)
  if (isWorkbenchPanelDragging(doc, panel)) return
  const max = workbenchSplitMaxPanelPx(state, env)
  clampStyleWidth(doc?.documentElement?.style, '--dsh-sidebar-width', max)
  clampStyleWidth(panel?.style, '', max)
}

function resolveStoreSessionId(store) {
  if (typeof store?.getSnapshot === 'function') {
    return store.getSnapshot()?.sessionId
  }
  return undefined
}

function clampReducedState(current, next, store) {
  if (!next || next === current) return next
  if (typeof next.width !== 'number' || !Number.isFinite(next.width)) return next
  const sessionId = resolveStoreSessionId(store)
  const clamped = clampSplitPanelWidth(next.width, next, { sessionId })
  if (clamped === next.width) return next
  return { ...next, width: clamped }
}

/**
 * Wrap store.reduce to intercept and clamp any oversized panel width.
 * @param {object} store
 * @returns {object} wrapped store
 */
export function wrapStoreReduce(store) {
  if (!store || typeof store.reduce !== 'function' || wrappedStores.has(store)) return store
  const original = store.reduce.bind(store)
  store.reduce = (reducer) => original((current) => {
    const next = typeof reducer === 'function' ? reducer(current) : current
    return clampReducedState(current, next, store)
  })
  wrappedStores.add(store)
  return store
}

function clampStoreReducer(current, sessionId) {
  if (typeof current?.width !== 'number') return current
  const next = clampSplitPanelWidth(current.width, current, { sessionId })
  if (next === current.width) return current
  return { ...current, width: next }
}

export function clampStoreOnPointerUp() {
  const store = getAttachedStore()
  const snapshot = liveSnapshot(store)
  const state = snapshot?.state
  if (!store || typeof store.reduce !== 'function' || !splitConversationMinApplies(state)) return
  const max = workbenchSplitMaxPanelPx(state)
  if (typeof state?.width !== 'number' || state.width <= max) return
  store.reduce((current) => clampStoreReducer(current, snapshot?.sessionId))
}
