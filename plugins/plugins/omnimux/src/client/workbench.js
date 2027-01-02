/**
 * Workbench split: keep the official conversation column, put plugin GUI
 * in DSH native `ui-sidebar-right`, never claim a product-stage overlay.
 */

import {
  clearNativeTabDedupeKeysForTests,
  createNativeTabOverlayStore,
  getNativeTabDedupeKey,
  registerNativeTabDedupeKey,
} from '@omnimux/client-shared/native-workbench-tab'
import {
  CONVERSATION_COLLAPSED_ATTR,
  getConversationCollapsed,
  hydrateConversationCollapsed,
  resetConversationCollapseForTests,
  setConversationCollapsed,
} from './conversation-collapse.js'
import { ensureConversationVisible } from './workbench/ensure-conversation-visible.js'
import {
  activeNativeTab,
  bindWorkbenchDeps,
  currentSessionId,
  getActiveEmbeddedSessionId,
  getWorkbenchSidebarRight,
  hostDocument,
  hostWindow,
  listNativeOpenTabs,
  queueNativeBackgroundOpen,
  resetWorkbenchHostAdapter,
  setActiveEmbeddedSessionId,
  waitForNativeSidebarRight,
} from './workbench/host-adapter.js'
import {
  getWorkbenchFocus,
  inferWorkbenchFocus,
  isWorkbenchTab,
  resetWorkbenchFocusMemory,
  resolveDefaultFocus,
} from './workbench/focus-state.js'
import {
  resetWorkbenchGeometryMemory,
  workbenchSplitMaxPanelPx,
} from './workbench/geometry.js'
import {
  isHostRightSidebarFullscreen,
  enterHostRightSidebarFullscreen,
  exitHostRightSidebarFullscreen,
} from './workbench/host-fullscreen.js'
import {
  consumeClipTurnFreeze,
  formatCompactContextBlock,
  getActiveSurface,
  getClipMentionCatalog,
  getUiContext,
  notifyClipContextChanged,
  registerClipMentionCatalog,
  registerContextContributor,
  resetWorkbenchContextContributors,
  setClipContextOverrideProvider,
  subscribeClipContextChanged,
  subscribeClipMentionCatalog,
  unregisterContextContributor,
} from './workbench/context.js'
import {
  notifyWorkbenchChange,
  resetWorkbenchListeners,
  subscribeWorkbench,
} from './workbench/event-bus.js'
import {
  reconcileRightbarFromRatio,
  setWorkbenchFocus,
  installSplitConversationMin,
  uninstallSplitConversationMin,
} from './workbench/split-layout.js'
import {
  closeWorkbenchPanel,
  closeWorkbenchTab,
  createWorkbenchSidebarStore,
  installWorkbenchLeftRailObserver,
  isWorkbenchActive,
  isWorkbenchOpen,
  openWorkbench,
  resetSidebarControllerForTests,
  sweepRetiredWorkbenchTabs,
  syncWorkbenchGuiWidth,
  uninstallWorkbenchLeftRailObserver,
} from './workbench/sidebar-controller.js'
import {
  getRailVerdict,
  installSidebarActivation,
  isRailRowActive,
  requestRailActivationSync,
  resetSidebarActivationForTests,
  uninstallSidebarActivation,
} from './workbench/sidebar-activation.js'
import {
  getPreviewSlotTabId,
  getReplaceablePreviewTabId,
  isPreviewTabPinned,
  pinPreviewTab,
  resetPreviewSlotForTests,
  subscribePreviewSlot,
  togglePreviewTabPin,
  unpinPreviewTab,
} from './workbench/preview-slot.js'

export const WORKBENCH_GLOBAL_KEY = '__omnimuxWorkbench'
const nativeTabOverlayStore = createNativeTabOverlayStore()

export {
  getRailVerdict,
  installSidebarActivation,
  isRailRowActive,
  requestRailActivationSync,
  resolveSidebarActiveTarget,
  uninstallSidebarActivation,
} from './workbench/sidebar-activation.js'

export {
  getConversationCollapsed,
  setConversationCollapsed,
  hydrateConversationCollapsed,
  CONVERSATION_COLLAPSED_ATTR,
} from './conversation-collapse.js'

export {
  WORKBENCH_LEFT_RAIL_SYNC_DEBOUNCE_MS,
  WORKBENCH_LEFT_RAIL_SETTLE_MS,
  syncWorkbenchGuiWidth,
  installWorkbenchLeftRailObserver,
  uninstallWorkbenchLeftRailObserver,
  releaseCurrentProductStage,
  nudgeWorkbenchNeedsSession,
  openWorkbench,
  closeWorkbenchTab,
  closeWorkbenchPanel,
  sweepRetiredWorkbenchTabs,
  isWorkbenchOpen,
  isWorkbenchActive,
  createWorkbenchSidebarStore,
} from './workbench/sidebar-controller.js'

export {
  WORKBENCH_SPLIT_MIN_STYLE_ID,
  WORKBENCH_SPLIT_MIN_CSS,
  ensureSplitMinChrome,
  syncSplitMaxCssVar,
  installSplitConversationMin,
  uninstallSplitConversationMin,
  setWorkbenchFocus,
  reconcileRightbarFromRatio,
  settleConversationRatioAfterDrag,
} from './workbench/split-layout.js'

function bind(next = {}) {
  bindWorkbenchDeps(next)
  sweepRetiredWorkbenchTabs()
  notifyWorkbenchChange()
  reconcileRightbarFromRatio()
}

function resolveWorkbenchSnapshot() {
  const sidebarRight = getWorkbenchSidebarRight()
  if (!sidebarRight) return null
  const sessionId = currentSessionId()
  const activeTab = activeNativeTab(sidebarRight)
  const panelOpen = typeof sidebarRight.isExpanded === 'function' ? Boolean(sidebarRight.isExpanded()) : false
  const openTabs = sessionId ? (listNativeOpenTabs(sessionId, sidebarRight) || []) : []
  return { sessionId, activeTab, panelOpen, openTabs }
}

function resolveOverlaySession(sessionId) {
  if (typeof sessionId === 'string' && sessionId.trim()) return sessionId.trim()
  return currentSessionId() || ''
}

function createApi() {
  return {
    open: openWorkbench,
    openWorkbench,
    closeTab: closeWorkbenchTab,
    closePanel: closeWorkbenchPanel,
    updateTab: (tabId, patch, sessionId) => nativeTabOverlayStore.updateTab(tabId, patch, resolveOverlaySession(sessionId)),
    getTabOverlay: (tabId, sessionId) => nativeTabOverlayStore.get(tabId, resolveOverlaySession(sessionId)),
    getTabMetaRevision: (tabId, sessionId) => nativeTabOverlayStore.getMetaRevision?.(tabId, resolveOverlaySession(sessionId)) ?? 0,
    subscribeTabOverlay: (listener) => nativeTabOverlayStore.subscribe(listener),
    registerTabDedupeKey: registerNativeTabDedupeKey,
    getTabDedupeKey: getNativeTabDedupeKey,
    syncNativeTabNavigation: (tabId, navigation, signal, sessionId) => nativeTabOverlayStore.syncFromNavigation(tabId, navigation, signal, resolveOverlaySession(sessionId)),
    notifyNativeTabStateChange: () => {
      requestRailActivationSync()
      notifyWorkbenchChange()
    },
    queueBackgroundOpen: (entry) => queueNativeBackgroundOpen(entry),
    isPreviewTabPinned,
    pinPreviewTab,
    unpinPreviewTab,
    togglePreviewTabPin,
    getPreviewSlotTabId,
    getReplaceablePreviewTabId,
    subscribePreviewSlot,
    isOpen: isWorkbenchOpen,
    isActive: isWorkbenchActive,
    getActiveTab: () => activeNativeTab()?.kind ?? null,
    getRailVerdict: () => getRailVerdict(),
    isRailRowActive: (tabId) => isRailRowActive(tabId),
    syncActivation: () => requestRailActivationSync(),
    isWorkbenchTab,
    resolveDefaultFocus,
    subscribe: subscribeWorkbench,
    bind,
    createSidebarStore: createWorkbenchSidebarStore,
    getCurrentSessionId: () => currentSessionId(),
    setActiveEmbeddedSessionId,
    getActiveEmbeddedSessionId,
    waitForService: waitForNativeSidebarRight,
    getSnapshot: resolveWorkbenchSnapshot,
    getFocus: getWorkbenchFocus,
    setFocus: setWorkbenchFocus,
    inferFocus: inferWorkbenchFocus,
    syncGuiWidth: syncWorkbenchGuiWidth,
    splitMaxPx: workbenchSplitMaxPanelPx,
    reconcileRightbar: (env) => reconcileRightbarFromRatio(undefined, env),
    installLeftRailObserver: installWorkbenchLeftRailObserver,
    installSplitMin: installSplitConversationMin,
    getConversationCollapsed,
    setConversationCollapsed,
    isRightSidebarFullscreen: (doc) => isHostRightSidebarFullscreen(doc === undefined ? hostDocument() : doc),
    enterRightSidebarFullscreen: (doc, deps) => enterHostRightSidebarFullscreen(doc === undefined ? hostDocument() : doc, deps),
    exitRightSidebarFullscreen: (doc, deps) => exitHostRightSidebarFullscreen(doc === undefined ? hostDocument() : doc, deps),
    ensureConversationVisible: (opts = {}) => ensureConversationVisible(
      typeof document !== 'undefined' ? document : undefined,
      typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined,
      opts,
    ),
    hydrateConversationCollapsed,
    registerContextContributor,
    unregisterContextContributor,
    registerClipMentionCatalog,
    getClipMentionCatalog,
    subscribeClipMentionCatalog,
    notifyClipContextChanged,
    subscribeClipContextChanged,
    setClipContextOverrideProvider,
    consumeClipTurnFreeze,
    getActiveSurface,
    getUiContext,
    formatCompactContextBlock,
  }
}

/**
 * Install the shared workbench API on the window global. Idempotent.
 * @param {Window & { [WORKBENCH_GLOBAL_KEY]?: unknown }} [target]
 */
export function installWorkbenchGlobal(target = hostWindow()) {
  if (!target) return createApi()
  const existing = target[WORKBENCH_GLOBAL_KEY]
  if (existing !== undefined) {
    if (typeof existing.getConversationCollapsed === 'function') {
      // Preserve consumers' object identity while refreshing module-owned closures after HMR.
      Object.assign(existing, createApi())
      return existing
    }
    const api = createApi()
    target[WORKBENCH_GLOBAL_KEY] = api
    return api
  }
  const api = createApi()
  target[WORKBENCH_GLOBAL_KEY] = api
  return api
}

/**
 * Test-only: drop bound services, listeners, and the window singleton.
 * @param {Window & { [WORKBENCH_GLOBAL_KEY]?: unknown }} [target]
 */
export function resetWorkbenchForTests(target = hostWindow()) {
  uninstallWorkbenchLeftRailObserver()
  uninstallSplitConversationMin()
  resetSidebarActivationForTests()
  resetSidebarControllerForTests()
  resetWorkbenchHostAdapter()
  resetWorkbenchListeners()
  resetWorkbenchFocusMemory()
  resetWorkbenchGeometryMemory()
  resetConversationCollapseForTests()
  resetWorkbenchContextContributors()
  resetPreviewSlotForTests()
  nativeTabOverlayStore.clear()
  clearNativeTabDedupeKeysForTests()
  if (target && Object.prototype.hasOwnProperty.call(target, WORKBENCH_GLOBAL_KEY)) {
    try {
      delete target[WORKBENCH_GLOBAL_KEY]
    } catch {
      target[WORKBENCH_GLOBAL_KEY] = undefined
    }
  }
}

if (hostWindow()) {
  installWorkbenchGlobal(hostWindow())
}
