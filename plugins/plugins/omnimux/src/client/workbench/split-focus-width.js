/**
 * Workbench Focus Mode Transitions for native DSH ui-sidebar-right.
 * Manages split/gui/chat focus switching and per-tab focus intent persistence.
 */

import { setConversationCollapsed } from '../conversation-collapse.js'
import {
  activeNativeTab,
  currentSessionId,
  getWorkbenchSidebarRight,
  hostDocument,
  hostWindow,
} from './host-adapter.js'
import {
  WORKBENCH_FOCUS,
  focusRecordForTab,
  persistSessionFocus,
} from './focus-state.js'
import { notifyWorkbenchChange } from './event-bus.js'
import {
  collapseHostRightSidebar,
  enterHostRightSidebarFullscreen,
  exitHostRightSidebarFullscreen,
  isHostRightSidebarFullscreen,
} from './host-fullscreen.js'
import { syncSplitMaxCssVar } from './split-min-chrome.js'

function syncConversationCollapsedForFocus(mode, sessionId) {
  if (mode === WORKBENCH_FOCUS.gui) {
    setConversationCollapsed(true, { sessionId })
  } else {
    setConversationCollapsed(false, { sessionId })
  }
}

function updateFocusRecord(mode, sessionId, effectiveTabId, persistUserIntent) {
  const record = focusRecordForTab(sessionId, effectiveTabId)
  if (mode !== WORKBENCH_FOCUS.chat && effectiveTabId) {
    if (persistUserIntent) {
      record.mode = mode
      record.explicit = true
      if (sessionId) persistSessionFocus(sessionId, effectiveTabId, { mode, explicit: true })
    } else if (record.explicit === true) {
      if (sessionId) persistSessionFocus(sessionId, effectiveTabId, { mode: record.mode, explicit: true })
    } else {
      record.mode = mode
      if (sessionId) persistSessionFocus(sessionId, effectiveTabId, { mode, explicit: false })
    }
  }
  return record
}

/**
 * Switch focus directly on native DSH `ui-sidebar-right`. Never unmounts conversation.
 * @param {'split' | 'gui' | 'chat'} mode
 * @param {object | null | undefined} [env]
 * @param {string | undefined} [targetTabId]
 * @param {{ persistUserIntent?: boolean, collapseNativeRightbar?: boolean, syncNativeFullscreen?: boolean }} [opts]
 * @returns {boolean}
 */
export function setWorkbenchFocus(mode, env = {}, targetTabId = undefined, opts = {}) {
  if (mode !== WORKBENCH_FOCUS.split && mode !== WORKBENCH_FOCUS.gui && mode !== WORKBENCH_FOCUS.chat) {
    return false
  }

  const resolvedEnv = (env && typeof env === 'object') ? env : {}
  const resolvedTargetTabId = typeof targetTabId === 'string' ? targetTabId : undefined
  const resolvedOpts = (opts && typeof opts === 'object') ? opts : {}

  const persistUserIntent = resolvedOpts.persistUserIntent !== false
  const nativeSidebarRight = getWorkbenchSidebarRight()
  const sessionId = currentSessionId()
  const activeNative = activeNativeTab(nativeSidebarRight)
  const effectiveTabId = resolvedTargetTabId || activeNative?.kind || activeNative?.id

  updateFocusRecord(mode, sessionId, effectiveTabId, persistUserIntent)
  syncConversationCollapsedForFocus(mode, sessionId)

  let changed = false
  const doc = resolvedEnv?.doc || hostDocument()
  if (mode === WORKBENCH_FOCUS.chat && resolvedOpts.collapseNativeRightbar !== false) {
    const exited = (isHostRightSidebarFullscreen(doc) || nativeSidebarRight?.isFullscreen?.())
      ? exitHostRightSidebarFullscreen(doc, { allowFallback: false, sidebarRight: nativeSidebarRight })
      : false
    changed = collapseHostRightSidebar(doc, { sidebarRight: nativeSidebarRight }) || exited
  } else if (mode === WORKBENCH_FOCUS.gui && resolvedOpts.syncNativeFullscreen !== false) {
    changed = enterHostRightSidebarFullscreen(doc, { allowFallback: false, sidebarRight: nativeSidebarRight })
  } else if (mode === WORKBENCH_FOCUS.split) {
    if (isHostRightSidebarFullscreen(doc) || nativeSidebarRight?.isFullscreen?.()) {
      changed = exitHostRightSidebarFullscreen(doc, { allowFallback: false, sidebarRight: nativeSidebarRight }) || changed
    }
    if (typeof nativeSidebarRight?.isExpanded === 'function'
      && !nativeSidebarRight.isExpanded()
      && typeof nativeSidebarRight.toggleExpanded === 'function') {
      try {
        nativeSidebarRight.toggleExpanded()
        changed = true
      } catch (error) {
        console.debug('[omnimux-workbench] sidebarRight expand for split failed', error)
      }
    }
    const reconcile = hostWindow()?.__omnimuxWorkbench?.reconcileRightbar
    if (typeof reconcile === 'function' && reconcile(resolvedEnv) === 'written') {
      changed = true
    }
  }
  notifyWorkbenchChange()
  syncSplitMaxCssVar(undefined, resolvedEnv)
  return changed
}
