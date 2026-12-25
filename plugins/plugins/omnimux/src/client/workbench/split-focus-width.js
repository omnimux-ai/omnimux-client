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
 * Accepts both `(mode, env, targetTabId, opts)` and legacy placeholder
 * `(mode, undefined|null, env, targetTabId, opts)`.
 * @param {'split' | 'gui' | 'chat'} mode
 * @param {object | null | undefined} [storeOrEnv]
 * @param {object | string | undefined} [maybeEnvOrTabId]
 * @param {string | object | undefined} [maybeTargetTabId]
 * @param {{ persistUserIntent?: boolean, collapseNativeRightbar?: boolean, syncNativeFullscreen?: boolean }} [maybeOpts]
 * @returns {boolean}
 */
export function setWorkbenchFocus(mode, storeOrEnv = undefined, maybeEnvOrTabId = undefined, maybeTargetTabId = undefined, maybeOpts = undefined) {
  if (mode !== WORKBENCH_FOCUS.split && mode !== WORKBENCH_FOCUS.gui && mode !== WORKBENCH_FOCUS.chat) {
    return false
  }

  let env = {}
  let targetTabId = undefined
  let opts = {}
  // Normalize 4-arg native calls vs 5-arg legacy calls carrying a null/undefined store slot.
  const isFourArgWithEmptyEnv = (storeOrEnv === null || storeOrEnv === undefined) && typeof maybeEnvOrTabId === 'string'
  const isLegacyFiveArg = !isFourArgWithEmptyEnv && (
    storeOrEnv === null
    || storeOrEnv === undefined
    || typeof storeOrEnv?.getSnapshot === 'function'
    || typeof storeOrEnv?.reduce === 'function'
  )
  if (isLegacyFiveArg) {
    env = (maybeEnvOrTabId && typeof maybeEnvOrTabId === 'object') ? maybeEnvOrTabId : {}
    targetTabId = typeof maybeTargetTabId === 'string' ? maybeTargetTabId : undefined
    opts = (maybeOpts && typeof maybeOpts === 'object') ? maybeOpts : {}
  } else {
    env = (storeOrEnv && typeof storeOrEnv === 'object') ? storeOrEnv : {}
    targetTabId = typeof maybeEnvOrTabId === 'string' ? maybeEnvOrTabId : undefined
    opts = (maybeTargetTabId && typeof maybeTargetTabId === 'object') ? maybeTargetTabId : {}
  }

  const persistUserIntent = opts.persistUserIntent !== false
  const nativeSidebarRight = getWorkbenchSidebarRight()
  const sessionId = currentSessionId()
  const activeNative = activeNativeTab(nativeSidebarRight)
  const effectiveTabId = targetTabId || activeNative?.kind || activeNative?.id

  updateFocusRecord(mode, sessionId, effectiveTabId, persistUserIntent)
  syncConversationCollapsedForFocus(mode, sessionId)

  let changed = false
  const doc = env?.doc || hostDocument()
  if (mode === WORKBENCH_FOCUS.chat && opts.collapseNativeRightbar !== false) {
    const exited = (isHostRightSidebarFullscreen(doc) || nativeSidebarRight?.isFullscreen?.())
      ? exitHostRightSidebarFullscreen(doc, { allowFallback: false, sidebarRight: nativeSidebarRight })
      : false
    changed = collapseHostRightSidebar(doc, { sidebarRight: nativeSidebarRight }) || exited
  } else if (mode === WORKBENCH_FOCUS.gui && opts.syncNativeFullscreen !== false) {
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
    if (typeof reconcile === 'function' && reconcile(env) === 'written') {
      changed = true
    }
  }
  notifyWorkbenchChange()
  syncSplitMaxCssVar(undefined, env)
  return changed
}

export function resetWorkbenchWidthMemory() {
  // No per-session better-sidebar width cache remains on native ui-sidebar-right.
}
