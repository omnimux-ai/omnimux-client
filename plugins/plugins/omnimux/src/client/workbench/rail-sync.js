/**
 * Workbench Left-Rail Synchronization.
 * Monitors left rail expand/collapse transitions and keeps workbench GUI width aligned.
 */

import { hostDocument, hostWindow } from './host-adapter.js'
import {
  findOfficialSidebarColumn,
  isWorkbenchPanelDragging,
  officialSidebarCollapsedHost,
} from './geometry.js'
import {
  reconcileRightbarFromRatio,
  setSplitResizeHandler,
  syncSplitMaxCssVar,
} from './split-layout.js'

export const WORKBENCH_LEFT_RAIL_SYNC_DEBOUNCE_MS = 50
export const WORKBENCH_LEFT_RAIL_SETTLE_MS = 320

/** @type {ResizeObserver | null} */
let leftRailResizeObserver = null
/** @type {MutationObserver | null} */
let leftRailAttrObserver = null
/** @type {number | null} */
let leftRailSyncTimer = null
/** @type {number | null} */
let leftRailSettleTimer = null
let leftRailObserverDoc = null

function clearTimer(handle) {
  if (handle == null) return
  const win = hostWindow()
  if (win && typeof win.clearTimeout === 'function') {
    win.clearTimeout(handle)
  } else {
    clearTimeout(handle)
  }
}

function scheduleGuiWidthSync() {
  clearTimer(leftRailSyncTimer)
  leftRailSyncTimer = null
  clearTimer(leftRailSettleTimer)
  leftRailSettleTimer = null

  const win = hostWindow()
  const schedule = (fn, ms) => {
    if (win && typeof win.setTimeout === 'function') {
      return win.setTimeout(fn, ms)
    }
    return setTimeout(fn, ms)
  }

  leftRailSyncTimer = schedule(() => {
    leftRailSyncTimer = null
    syncWorkbenchGuiWidth()
  }, WORKBENCH_LEFT_RAIL_SYNC_DEBOUNCE_MS)

  leftRailSettleTimer = schedule(() => {
    leftRailSettleTimer = null
    syncWorkbenchGuiWidth()
  }, WORKBENCH_LEFT_RAIL_SETTLE_MS)
}

function createRailResizeObserver(column, collapsedHost) {
  if (typeof ResizeObserver === 'undefined') return null
  const observer = new ResizeObserver(() => { scheduleGuiWidthSync() })
  if (column) observer.observe(column)
  if (collapsedHost && collapsedHost !== column) {
    try {
      observer.observe(collapsedHost)
    } catch {
      // ignore
    }
  }
  return observer
}

function resolveRailMutationTarget(doc, collapsedHost) {
  if (collapsedHost && collapsedHost.isConnected !== false) {
    return { target: collapsedHost, subtree: false }
  }
  const fallback = doc.documentElement || doc.body
  const isRootSlot = typeof fallback?.getAttribute === 'function' && fallback.getAttribute('data-slot') === 'root'
  const hasCollapsedAttr = typeof fallback?.hasAttribute === 'function' && fallback.hasAttribute('data-sidebar-collapsed')
  const subtree = !collapsedHost || (isRootSlot && !hasCollapsedAttr)
  return { target: fallback, subtree: Boolean(subtree) }
}

function createRailMutationObserver(doc, collapsedHost) {
  if (typeof MutationObserver === 'undefined') return null
  const observer = new MutationObserver(() => { scheduleGuiWidthSync() })
  const resolved = resolveRailMutationTarget(doc, collapsedHost)
  if (resolved.target) {
    observer.observe(resolved.target, {
      attributes: true,
      attributeFilter: ['data-sidebar-collapsed'],
      subtree: resolved.subtree,
    })
  }
  return observer
}

/**
 * Keep gui panel width glued to the official left rail as it expands/collapses.
 * @param {Document} [doc]
 * @returns {() => void} cleanup
 */
export function installWorkbenchLeftRailObserver(doc = hostDocument()) {
  if (!doc) return () => {}
  if (leftRailObserverDoc === doc && (leftRailResizeObserver || leftRailAttrObserver)) {
    return uninstallWorkbenchLeftRailObserver
  }
  uninstallWorkbenchLeftRailObserver()
  leftRailObserverDoc = doc

  const column = findOfficialSidebarColumn(doc)
  const collapsedHost = officialSidebarCollapsedHost(doc)
  leftRailResizeObserver = createRailResizeObserver(column, collapsedHost)
  leftRailAttrObserver = createRailMutationObserver(doc, collapsedHost)

  scheduleGuiWidthSync()
  return uninstallWorkbenchLeftRailObserver
}

export function uninstallWorkbenchLeftRailObserver() {
  if (leftRailResizeObserver) {
    try { leftRailResizeObserver.disconnect() } catch { /* ignore */ }
    leftRailResizeObserver = null
  }
  if (leftRailAttrObserver) {
    try { leftRailAttrObserver.disconnect() } catch { /* ignore */ }
    leftRailAttrObserver = null
  }
  clearTimer(leftRailSyncTimer)
  leftRailSyncTimer = null
  clearTimer(leftRailSettleTimer)
  leftRailSettleTimer = null
  leftRailObserverDoc = null
}

/**
 * Re-align split bounds and native rightbar width from the live left rail.
 * @param {object} [env]
 * @returns {boolean} whether reconciliation updated the shell layout
 */
export function syncWorkbenchGuiWidth(env = {}) {
  const doc = env?.doc || hostDocument()
  if (isWorkbenchPanelDragging(doc)) {
    syncSplitMaxCssVar(undefined, env)
    return false
  }
  syncSplitMaxCssVar(undefined, env)
  return reconcileRightbarFromRatio(undefined, { ...env, doc }) === 'written'
}

setSplitResizeHandler(() => {
  syncWorkbenchGuiWidth()
})
