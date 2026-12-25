/**
 * Workbench Focus Mode Transitions & Default Width Policy.
 * Manages split/gui/chat focus switching, per-tab split width persistence,
 * and one-shot session default GUI width application.
 */

import { setConversationCollapsed } from '../conversation-collapse.js'
import {
  activeTabId,
  currentSessionId,
  getAttachedStore,
  getWorkbenchSidebarRight,
  hostDocument,
  hostWindow,
  liveSnapshot,
} from './host-adapter.js'
import {
  WORKBENCH_FOCUS,
  focusRecordForTab,
  persistSessionFocus,
} from './focus-state.js'
import {
  clampSplitPanelWidth,
  nearPx,
  workbenchDefaultWidthPx,
  workbenchGuiWidthPx,
  workbenchSplitMaxPanelPx,
} from './geometry.js'
import { notifyWorkbenchChange } from './event-bus.js'
import {
  collapseHostRightSidebar,
  enterHostRightSidebarFullscreen,
  exitHostRightSidebarFullscreen,
  isHostRightSidebarFullscreen,
} from './host-fullscreen.js'
import { syncSplitMaxCssVar } from './split-min-chrome.js'

const appliedWidthSessions = new Set()

function isStateWidthValid(state) {
  if (!state || state.panelOpen === false) return false
  return typeof state.width === 'number' && Number.isFinite(state.width)
}

function saveSessionFocusWidth(sessionId, tabId, width) {
  if (sessionId && tabId) {
    persistSessionFocus(sessionId, tabId, { splitWidth: width })
  }
}

/**
 * Persist clamped split width into session focus record.
 * @param {{ state?: object, record?: object, sessionId?: string, tabId?: string, env?: object }} opts
 */
export function persistClampedSplitWidth(opts = {}) {
  const record = opts.record
  if (!record || record.mode === WORKBENCH_FOCUS.gui) return
  const state = opts.state
  if (!isStateWidthValid(state)) return

  const env = opts.env || {}
  const width = clampSplitPanelWidth(state.width, state, env)
  if (nearPx(width, workbenchGuiWidthPx(state, env))) return

  record.splitWidth = width
  saveSessionFocusWidth(opts.sessionId, opts.tabId, width)
}

function computeFocusWidth(current, options) {
  const mode = options.mode
  const record = options.record
  const env = options.env
  const sessionId = options.sessionId

  if (mode === WORKBENCH_FOCUS.gui) {
    return workbenchGuiWidthPx(current, env)
  }
  let width = typeof record?.splitWidth === 'number'
    ? record.splitWidth
    : workbenchDefaultWidthPx(current, env)
  if (mode === WORKBENCH_FOCUS.split) {
    width = clampSplitPanelWidth(width, { ...current, panelOpen: true }, { ...env, sessionId })
  }
  return width
}

function resolveNextFocusState(current, options) {
  if (options.mode === WORKBENCH_FOCUS.chat) {
    if (current?.panelOpen === false) return current
    return { ...current, panelOpen: false }
  }
  const nextWidth = computeFocusWidth(current, options)
  const isIdentical = current?.panelOpen === true
    && typeof current.width === 'number'
    && Math.abs(current.width - nextWidth) < 1
  if (isIdentical) return current
  return {
    ...current,
    panelOpen: true,
    width: nextWidth,
  }
}

function syncConversationCollapsedForFocus(mode, sessionId) {
  if (mode === WORKBENCH_FOCUS.gui) {
    setConversationCollapsed(true, { sessionId })
  } else {
    setConversationCollapsed(false, { sessionId })
  }
}

function updateFocusRecord(mode, sessionId, effectiveTabId, persistUserIntent) {
  const record = focusRecordForTab(sessionId, effectiveTabId)
  if (mode !== WORKBENCH_FOCUS.chat && sessionId && effectiveTabId) {
    if (persistUserIntent) {
      record.mode = mode
      record.explicit = true
      persistSessionFocus(sessionId, effectiveTabId, { mode, explicit: true })
    } else if (record.explicit === true) {
      persistSessionFocus(sessionId, effectiveTabId, { mode: record.mode, explicit: true })
    } else {
      record.mode = mode
      persistSessionFocus(sessionId, effectiveTabId, { mode, explicit: false })
    }
  }
  return record
}

/**
 * Switch focus by writing better-sidebar geometry. Never unmounts conversation.
 * @param {'split' | 'gui' | 'chat'} mode
 * @param {object} [store]
 * @param {object} [env]
 * @param {string} [targetTabId]
 * @param {{ persistUserIntent?: boolean, collapseNativeRightbar?: boolean }} [opts] 默认打开 / 智能体打开不得写成用户选择。
 * @returns {boolean}
 */
export function setWorkbenchFocus(mode, store = getAttachedStore(), env = {}, targetTabId = undefined, opts = {}) {
  if (mode !== WORKBENCH_FOCUS.split && mode !== WORKBENCH_FOCUS.gui && mode !== WORKBENCH_FOCUS.chat) {
    return false
  }

  const persistUserIntent = opts.persistUserIntent !== false
  const snapshot = liveSnapshot(store)
  const state = snapshot?.state
  const nativeSidebarRight = getWorkbenchSidebarRight()
  const sessionId = snapshot?.sessionId || currentSessionId()
  const activeNative = nativeSidebarRight?.active?.()
  const prevTabId = activeTabId(state) || activeNative?.kind || activeNative?.id
  const prevRecord = focusRecordForTab(sessionId, prevTabId)
  persistClampedSplitWidth({ state, record: prevRecord, sessionId, tabId: prevTabId, env })

  const effectiveTabId = targetTabId || prevTabId
  const record = updateFocusRecord(mode, sessionId, effectiveTabId, persistUserIntent)
  syncConversationCollapsedForFocus(mode, sessionId)

  if (!store || typeof store.reduce !== 'function') {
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
    return changed
  }
  const options = { mode, record, env, sessionId }
  store.reduce((current) => resolveNextFocusState(current, options))
  notifyWorkbenchChange()
  syncSplitMaxCssVar(liveSnapshot(store)?.state, env)
  return true
}

export function resetWorkbenchWidthMemory() {
  appliedWidthSessions.clear()
}

function computeNextDefaultWidth(state, env) {
  const splitMax = workbenchSplitMaxPanelPx(state, env)
  let nextWidth = workbenchDefaultWidthPx(state, env)
  if (nextWidth > splitMax) {
    nextWidth = splitMax
  }
  return nextWidth
}

function resolveSnapshot(service, store) {
  if (typeof store?.getSnapshot === 'function') {
    return store.getSnapshot()
  }
  if (typeof service?.getSnapshot === 'function') {
    return service.getSnapshot()
  }
  return null
}

function shouldSkipDefaultWidth(sessionKey, sessionId, force) {
  if (!sessionId) return true
  if (!force && appliedWidthSessions.has(sessionKey)) return true
  return false
}

function resolveSplitRecord(sessionId, state, targetTabId, force) {
  const tabId = targetTabId || activeTabId(state)
  const record = focusRecordForTab(sessionId, tabId)
  if (!force && record.mode !== WORKBENCH_FOCUS.split) {
    return null
  }
  return record
}

function updateStoreWithDefaultWidth(store, nextWidth) {
  store.reduce((currentState) => {
    if (typeof currentState?.width === 'number' && Math.abs(currentState.width - nextWidth) < 1) {
      return currentState
    }
    let panelOpen = currentState?.panelOpen
    if (panelOpen === false) {
      panelOpen = true
    }
    return { ...currentState, width: nextWidth, panelOpen }
  })
}

function canReduceSnapshot(snapshot, store, sessionId) {
  if (!snapshot || snapshot.sessionId !== sessionId) return false
  return typeof store?.reduce === 'function'
}

function isWidthMatching(currentWidth, targetWidth) {
  if (typeof currentWidth !== 'number') return false
  return Math.abs(currentWidth - targetWidth) < 1
}

function commitDefaultWidth(store, sessionKey, nextWidth) {
  updateStoreWithDefaultWidth(store, nextWidth)
  appliedWidthSessions.add(sessionKey)
  notifyWorkbenchChange()
  return nextWidth
}

/**
 * Write the default GUI width through the tab store.
 * @returns {number | null | undefined} number = applied; null = skip; undefined = wait
 */
export function applyDefaultWidth(service, sessionId, store = getAttachedStore(), env = {}, force = false, targetTabId = undefined) {
  const tabSuffix = targetTabId || ''
  const sessionKey = `${sessionId}:${tabSuffix}`
  if (shouldSkipDefaultWidth(sessionKey, sessionId, force)) return null

  const snapshot = resolveSnapshot(service, store)
  const state = snapshot?.state
  if (!state) return undefined

  const record = resolveSplitRecord(sessionId, state, targetTabId, force)
  if (!record) return null

  if (!canReduceSnapshot(snapshot, store, sessionId)) return undefined

  const nextWidth = computeNextDefaultWidth(state, env)
  if (isWidthMatching(state.width, nextWidth)) {
    appliedWidthSessions.add(sessionKey)
    return nextWidth
  }

  return commitDefaultWidth(store, sessionKey, nextWidth)
}
