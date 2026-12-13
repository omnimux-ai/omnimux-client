import {
  readOfficialGlobalPanelId,
  resolveDoc,
  resolvePinnedRailEntries,
} from './nav-rail-host.js'
import { resolveExploreMenuItems } from './sidebar-coordinator.js'
import {
  ensureSidebarToggleTopbar,
  findOfficialSidebarToggle,
  findVisibleOfficialSidebarToggle,
  getBusinessForcedLeftCollapse,
  getExplicitLeftCollapseIntent,
  isLeftSidebarCollapsed,
  LEFT_COLLAPSED_HTML_ATTR,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
  SIDEBAR_ORIGINAL_TOGGLE_ATTR,
  syncLeftCollapsedHtmlAttr,
  triggerClick,
} from './sidebar-toggle-topbar.js'
import { ensureConversationVisible } from './workbench/ensure-conversation-visible.js'
import { isHostRightSidebarFullscreen } from './workbench/host-fullscreen.js'
import {
  currentSessionId,
  getWorkbenchLayout,
  hostWindow,
} from './workbench/host-adapter.js'
import {
  readFreshRailActivation,
  requestRailActivationSync,
  resolveFixedRailState,
} from './workbench/sidebar-activation.js'
import { releaseCurrentProductStage } from './workbench/sidebar-controller.js'

const SECONDARY_COLLAPSE_PENDING_MS = 400
const pendingSecondaryCollapseClicks = new WeakMap()

function getPendingSecondaryCollapse(doc) {
  if (!doc || typeof doc !== 'object') return null
  const entry = pendingSecondaryCollapseClicks.get(doc)
  if (!entry) return null
  if (entry.until > Date.now()) return entry
  pendingSecondaryCollapseClicks.delete(doc)
  return null
}

function clearPendingSecondaryCollapse(doc) {
  if (doc && typeof doc === 'object') {
    pendingSecondaryCollapseClicks.delete(doc)
  }
}

const userHomeCollapsedByDoc = new WeakMap()

const HOME_EXIT_TRANSITION_MS = 400
const homeExitTransitions = new WeakMap()
const homeExitSyncHandlers = new WeakMap()

export function clearHomeExitTransition(doc) {
  const transition = homeExitTransitions.get(doc)
  if (!transition) return
  homeExitTransitions.delete(doc)
  if (transition.timer !== undefined) clearTimeout(transition.timer)
}

export function setHomeExitSyncHandler(doc, syncFn) {
  if (doc && typeof doc === 'object') {
    homeExitSyncHandlers.set(doc, syncFn)
  }
}

function beginHomeExitTransition(doc) {
  clearHomeExitTransition(doc)
  // Synchronous native handlers can re-enter rail sync before Home finishes.
  const transition = { timer: undefined }
  homeExitTransitions.set(doc, transition)
  return transition
}

function armHomeExitTransition(doc, transition) {
  if (homeExitTransitions.get(doc) !== transition) return
  // Let native commits already queued ahead of the watchdog resolve the transition.
  transition.timer = setTimeout(() => {
    if (homeExitTransitions.get(doc) !== transition) return
    homeExitTransitions.delete(doc)
    const onExpire = homeExitSyncHandlers.get(doc)
    if (typeof onExpire === 'function') {
      try {
        onExpire()
      } catch (error) {
        console.debug('[omnimux-nav-rail] home exit expiry self-heal sync failed', error)
      }
    }
  }, HOME_EXIT_TRANSITION_MS + 20)
  transition.timer?.unref?.()
}

/**
 * 读取当前固定导航轨的单一状态裁决。
 * @param {Document} [doc]
 * @param {Iterable<string>} [pinnedMoreIds]
 */
export function computeCurrentNavRailState(doc = resolveDoc(), pinnedMoreIds) {
  const exploreItems = resolveExploreMenuItems()
  const activePinnedIds = pinnedMoreIds ?? resolvePinnedRailEntries(doc, exploreItems).map((entry) => entry.pinId)
  const productStageId = doc?.documentElement?.dataset?.dshProductStage || null
  const officialPanelId = readOfficialGlobalPanelId(doc)
  const { verdict, signals } = readFreshRailActivation(doc)
  return resolveFixedRailState({
    verdict,
    signals,
    officialPanelId,
    productStageId,
    exploreItems,
    pinnedMoreIds: activePinnedIds,
  })
}

/**
 * 同步设置次级 Agent 会话栏的折叠态，区分「business 临时强制收起」与「用户首页偏好」。
 * 含异步提交窗口防重入守卫：宿主侧栏 toggle 异步提交前不会二次点击造成 `false → true → false` 抵消。
 * @param {Document} doc
 * @param {boolean} collapsed
 * @param {{ source?: 'user' | 'home' | 'home-restore' | 'business' }} [options]
 * @returns {boolean}
 */
export function setSecondarySidebarCollapsed(doc, collapsed, options = {}) {
  if (!doc?.documentElement) return false
  const targetCollapsed = Boolean(collapsed)
  const source = options?.source ?? 'user'
  if (source === 'business') {
    setBusinessForcedLeftCollapse(targetCollapsed)
  } else {
    setBusinessForcedLeftCollapse(false)
    setExplicitLeftCollapseIntent(targetCollapsed)
    if (source !== 'home-restore') {
      userHomeCollapsedByDoc.set(doc, targetCollapsed)
    }
  }
  const shellCollapsed = isLeftSidebarCollapsed(doc)
  const domCollapsed = doc.documentElement.hasAttribute(LEFT_COLLAPSED_HTML_ATTR)
  if (shellCollapsed === targetCollapsed) {
    clearPendingSecondaryCollapse(doc)
  } else {
    const pending = getPendingSecondaryCollapse(doc)
    if (pending && pending.target === targetCollapsed) {
      if (domCollapsed !== targetCollapsed) {
        syncLeftCollapsedHtmlAttr(doc)
        ensureSidebarToggleTopbar(doc, { allowBodyFallback: targetCollapsed })
      }
      return false
    }
    const marked = doc.querySelector(`[${SIDEBAR_ORIGINAL_TOGGLE_ATTR}="1"]`)
    const official = marked || findVisibleOfficialSidebarToggle(doc) || findOfficialSidebarToggle(doc)
    if (official) {
      // Write re-entrancy guard before synchronous host listeners can re-enter syncAll().
      pendingSecondaryCollapseClicks.set(doc, {
        target: targetCollapsed,
        until: Date.now() + SECONDARY_COLLAPSE_PENDING_MS,
      })
      triggerClick(official)
      syncLeftCollapsedHtmlAttr(doc)
      ensureSidebarToggleTopbar(doc, { allowBodyFallback: targetCollapsed })
      return true
    }
  }
  if (domCollapsed !== targetCollapsed) {
    syncLeftCollapsedHtmlAttr(doc)
    ensureSidebarToggleTopbar(doc, { allowBodyFallback: targetCollapsed })
    return true
  }
  return false
}

/**
 * 协调 `home` 与 `business` 视图切换时的次级会话栏折叠态及用户偏好恢复。
 * @param {Document} doc
 * @param {string | null} oldView
 * @param {string} nextView
 */
export function reconcileSecondarySidebarView(doc, oldView, nextView) {
  // 若宿主已异步提交预期折叠态，立即释放防重入窗口，以便后续真实外部展开能瞬时自愈
  const pendingCollapse = getPendingSecondaryCollapse(doc)
  if (pendingCollapse && isLeftSidebarCollapsed(doc) === pendingCollapse.target) {
    clearPendingSecondaryCollapse(doc)
  }

  // 仅对 business 全屏视图做临时强制隐藏并隔离保存首页偏好；首页切会话或进/切分屏不再自动折叠次级栏
  const wasHomeExit = homeExitTransitions.has(doc)
  if (nextView !== 'business') {
    clearHomeExitTransition(doc)
  }
  if (oldView !== nextView) {
    const leavingHome = oldView === 'home' || oldView === null
    if (nextView === 'business' && leavingHome) {
      if (oldView === 'home') {
        const explicitIntent = getExplicitLeftCollapseIntent()
        userHomeCollapsedByDoc.set(doc, explicitIntent !== null ? explicitIntent : isLeftSidebarCollapsed(doc))
      }
      setSecondarySidebarCollapsed(doc, true, { source: 'business' })
    } else if (nextView === 'home' && oldView === 'business') {
      setBusinessForcedLeftCollapse(false)
      if (!wasHomeExit) {
        const preferredCollapsed = userHomeCollapsedByDoc.has(doc) ? userHomeCollapsedByDoc.get(doc) : false
        if (!preferredCollapsed && isLeftSidebarCollapsed(doc)) {
          setSecondarySidebarCollapsed(doc, false, { source: 'home-restore' })
        } else {
          syncLeftCollapsedHtmlAttr(doc)
          ensureSidebarToggleTopbar(doc, { allowBodyFallback: isLeftSidebarCollapsed(doc) })
        }
      } else {
        ensureSidebarToggleTopbar(doc, { allowBodyFallback: isLeftSidebarCollapsed(doc) })
      }
    }
  } else if (nextView === 'business' && !isLeftSidebarCollapsed(doc) && !wasHomeExit) {
    setSecondarySidebarCollapsed(doc, true, { source: 'business' })
  } else if (nextView === 'home' && getBusinessForcedLeftCollapse()) {
    setBusinessForcedLeftCollapse(false)
  }
}

export function clearDocNavRailState(doc, syncFn) {
  clearPendingSecondaryCollapse(doc)
  userHomeCollapsedByDoc.delete(doc)
  setBusinessForcedLeftCollapse(false)
  clearHomeExitTransition(doc)
  if (homeExitSyncHandlers.get(doc) === syncFn) {
    homeExitSyncHandlers.delete(doc)
  }
}

/**
 * 幂等切换回「首页 = Agent 会话工作区」（D6）：
 *   1. 若有官方全局面板 / 遗留产品舞台 / 全屏工作台，退出并回到对话主区；
 *   2. 强制确保次级会话栏处于展开状态（已在首页且展开时不折叠、不闪烁）。
 * @param {Document} [doc]
 * @returns {{ closedGlobalPanel: boolean, releasedStage: boolean, exitedFullscreen: boolean, expandedSidebar: boolean }}
 */
export function activateHomeView(doc = resolveDoc()) {
  if (!doc?.documentElement) {
    return { closedGlobalPanel: false, releasedStage: false, exitedFullscreen: false, expandedSidebar: false }
  }
  const win = doc.defaultView || hostWindow()
  let closedGlobalPanel = false
  try {
    const layout = getWorkbenchLayout()
    const officialPanel = readOfficialGlobalPanelId(doc)
    if (officialPanel && typeof layout?.selectPanel === 'function') {
      layout.selectPanel(null)
      closedGlobalPanel = true
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] selectPanel(null) on Home click failed', error)
  }

  let releasedStage = false
  try {
    releasedStage = Boolean(releaseCurrentProductStage())
  } catch (error) {
    console.debug('[omnimux-nav-rail] releaseCurrentProductStage on Home click failed', error)
  }

  const currentState = computeCurrentNavRailState(doc)
  const leavingFullscreen = currentState.view === 'business' || isHostRightSidebarFullscreen(doc)
  const transition = leavingFullscreen ? beginHomeExitTransition(doc) : null
  let exitedFullscreen = false
  try {
    if (transition) {
      try {
        const convResult = ensureConversationVisible(doc, win?.__omnimuxWorkbench, {
          sessionId: currentSessionId(),
          forceCloseRightSidebar: true,
        })
        exitedFullscreen = Boolean(convResult?.hostFullscreenExited || convResult?.rightSidebarCollapsed)
      } catch (error) {
        console.debug('[omnimux-nav-rail] ensureConversationVisible on Home click failed', error)
      }
    }

    const expandedSidebar = setSecondarySidebarCollapsed(doc, false, { source: 'home' })
    requestRailActivationSync()
    return { closedGlobalPanel, releasedStage, exitedFullscreen, expandedSidebar }
  } finally {
    if (transition) armHomeExitTransition(doc, transition)
  }
}
