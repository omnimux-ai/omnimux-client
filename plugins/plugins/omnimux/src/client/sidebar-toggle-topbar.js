/**
 * Relocate the left-sidebar toggle into the topbar (traffic-light safe inset →
 * toggle → [collapsed: new-session] → workbench tab bar / session title).
 * Plugin CSS + DOM only — never touch harness packages, better-sidebar,
 * middle-pane hide toggle, or conversation collapse APIs.
 *
 * The official AppFrame toggle is trapped in the sidebar's low stacking context
 * (logoRow z-index 11 inside a transformed fixed shell), so it cannot be fixed
 * over the full-width workbench tab bar (better-sidebar subtree stacks above
 * the app root). Instead we inject our OWN toggle button as a child of the
 * better-sidebar `tabBar` (guaranteed on top + hit-testable) and drive the
 * official sidebar action by programmatically clicking the (hidden) official
 * button. Icons + blue-dot mirror the collapse flag on `<html>`.
 *
 * While the left rail is collapsed, a second fixed control (new session) sits
 * immediately to the toggle's right and opens the coordinator new-menu anchored
 * to that visible control (not the hidden rail button, which caused the menu
 * to "split" away from the icon).
 */

// desktop-patch:DP-004 — topbar toggle / new-session fixed geometry and safe inset.
// See docs/desktop-patches.md for ownership and removal conditions.

import { openCollapsedNewMenuAt } from './sidebar-coordinator.js'
import { safeDom, triggerClick } from './dom-click.js'

const isEnTopbarLocale = (doc) => Boolean(doc?.documentElement?.lang?.toLowerCase().startsWith('en'))
export { triggerClick } from './dom-click.js'
import { CONVERSATION_MIN_CHAT_PX } from './conversation-ratio.js'
import { isHostRightSidebarFullscreen } from './workbench/host-fullscreen.js'
import {
  COLLAPSE_ICON_SVG,
  CONVERSATION_COLLAPSED_MARKER,
  CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
  CONVERSATION_WIDTH_FALLBACK_PX,
  EXPAND_ICON_SVG,
  LEFT_COLLAPSED_HTML_ATTR,
  LEFT_RAIL_MIN_PX,
  NAV_RAIL_WIDTH_FALLBACK_PX,
  NEW_SESSION_ICON_SVG,
  PLUGIN_RIGHTBAR_DRAGGING_ATTR,
  PROJECTS_NEW_SESSION_ATTR,
  RIGHT_EXPAND_ICON_SVG,
  SIDEBAR_ORIGINAL_TOGGLE_ATTR,
  SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR,
  TOPBAR_DARWIN_WINDOWED_SIZE_PX,
  TOPBAR_DARWIN_WINDOWED_TOP_PX,
  TOPBAR_MACOS_INSET_PX,
  TOPBAR_RIGHT_EXPAND_ATTR,
  TOPBAR_TOGGLE_GAP_PX,
  TOPBAR_TOGGLE_LEFT_PX,
  TOPBAR_TOGGLE_RIGHT_MARGIN_PX,
  TOPBAR_TOGGLE_SIZE_PX,
  TOPBAR_TOGGLE_TOP_PX,
  TOPBAR_TOGGLE_Z_INDEX,
} from './sidebar-topbar-constants.js'
import {
  collapsedHostNode,
  findOfficialNewSessionButton,
  findOfficialSidebarToggle,
  findSidebarCollapsedHost,
  findVisibleOfficialSidebarToggle,
  findVisibleWorkbenchPanel,
  getBusinessForcedLeftCollapse,
  getExplicitLeftCollapseIntent,
  isEffectivelyLeftCollapsed,
  isLeftSidebarCollapsed,
  isNativeControlVisible,
  isTopbarElementVisible,
  readNavRailWidthPx,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
  syncLeftCollapsedHtmlAttr,
} from './sidebar-collapse-state.js'
import {
  authoredConversationWidthPx,
  deriveConversationWidthPx as deriveRatioConversationWidthPx,
  getExpandedLeftRailBaselinePx,
  getLastGoodLeftRailW,
  getShellSplitDragObservationCount,
  isPluginRightbarDragging,
  isSamePxValue,
  isShellSplitDragging,
  notePluginPanelWidthWrite,
  noteShellSplitDragObserved,
  readFrame,
  readFrameWidthPx,
  readShellRailWidthPx,
  readShellSplitPx,
  recordDraggingConversationRatio,
  recordGoodLeftRailW,
  resetConversationRatioAuthorityForTests,
  resolveConversationRatio,
  settleConversationRatioForLayout,
  syncResolvedConversationRatio,
} from './conversation-ratio-authority.js'

export {
  CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
  CONVERSATION_WIDTH_FALLBACK_PX,
  LEFT_COLLAPSED_HTML_ATTR,
  LEFT_RAIL_MIN_PX,
  NAV_RAIL_WIDTH_FALLBACK_PX,
  PLUGIN_RIGHTBAR_DRAGGING_ATTR,
  PROJECTS_NEW_SESSION_ATTR,
  RIGHT_EXPAND_ICON_SVG,
  SIDEBAR_ORIGINAL_TOGGLE_ATTR,
  SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR,
  TOPBAR_DARWIN_WINDOWED_SIZE_PX,
  TOPBAR_DARWIN_WINDOWED_TOP_PX,
  TOPBAR_MACOS_INSET_PX,
  TOPBAR_RIGHT_EXPAND_ATTR,
  TOPBAR_TOGGLE_GAP_PX,
  TOPBAR_TOGGLE_LEFT_PX,
  TOPBAR_TOGGLE_RIGHT_MARGIN_PX,
  TOPBAR_TOGGLE_SIZE_PX,
  TOPBAR_TOGGLE_TOP_PX,
  TOPBAR_TOGGLE_Z_INDEX,
  authoredConversationWidthPx,
  collapsedHostNode,
  findOfficialNewSessionButton,
  findOfficialSidebarToggle,
  findSidebarCollapsedHost,
  findVisibleOfficialSidebarToggle,
  findVisibleWorkbenchPanel,
  getBusinessForcedLeftCollapse,
  getExpandedLeftRailBaselinePx,
  getExplicitLeftCollapseIntent,
  getShellSplitDragObservationCount,
  isLeftSidebarCollapsed,
  isNativeControlVisible,
  isPluginRightbarDragging,
  isSamePxValue,
  isShellSplitDragging,
  isTopbarElementVisible,
  notePluginPanelWidthWrite,
  noteShellSplitDragObserved,
  readFrame,
  readFrameWidthPx,
  readNavRailWidthPx,
  readShellRailWidthPx,
  readShellSplitPx,
  resetConversationRatioAuthorityForTests,
  resolveConversationRatio,
  setBusinessForcedLeftCollapse,
  setExplicitLeftCollapseIntent,
  syncLeftCollapsedHtmlAttr,
  syncResolvedConversationRatio,
}

// desktop-patch:DP-004 anchors: literal export declarations audited by desktop-patch-audit.mjs
export const SIDEBAR_TOGGLE_TOPBAR_ATTR = 'data-omnimux-sidebar-toggle-topbar'
export const TOPBAR_NEW_SESSION_ATTR = 'data-omnimux-topbar-new-session'

/**
 * 注入控件是否算「可见」。刚插入尚未布局（rect 全 0）时按锚点判定，避免把
 * 新节点误判成失败；真实浏览器里被隐藏祖先裁掉的按钮 rect 非 0，会走
 * isTopbarElementVisible 的祖先/视口检查。
 * @param {Element | null | undefined} el
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isInjectedControlVisible(el, doc, fallbackAnchor = null) {
  if (!el) return false
  const style = safeDom(() => doc?.defaultView?.getComputedStyle?.(el), null)
  if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) return false
  const box = safeDom(() => el.getBoundingClientRect(), null)
  if (box && (Number(box.width) > 0 || Number(box.height) > 0)) return isTopbarElementVisible(el, doc)
  if (isTopbarElementVisible(el.parentElement, doc)) return true
  if (el.parentElement === doc?.body) {
    const candidate = fallbackAnchor || findTopbarAnchor(doc)
    if (candidate && candidate !== doc.body) return isTopbarElementVisible(candidate, doc)
  }
  return false
}

export function deriveConversationWidthPx(doc, collapsed, leftRailW, expandedRailW = 0, env = {}) {
  return deriveRatioConversationWidthPx(doc, collapsed, leftRailW, expandedRailW, env)
}

/**
 * 拖拽结算：把用户刚拖到的宽度反推成比例并**立即落盘**（跳过防抖），随后按稳态重算一次。
 * @param {Document | null | undefined} doc
 * @returns {number | null} 落盘的比例；无可用 authored 第三轨时为 `null`
 */
export function settleConversationRatioFromAuthoredGeometry(doc) {
  return settleConversationRatioForLayout(
    doc,
    () => computeChromeLayout(doc),
    () => safeDom(() => applyTopbarToggleCssVars(doc)),
  )
}

/**
 * Single chrome layout snapshot. Tab padding is the horizontal overlap
 * between the fixed toggle and the visible workbench panel — NOT a function
 * of the collapsed boolean alone (collapsed+split must not shove tabs right).
 * @param {Document | null | undefined} doc
 * @returns {{
 *   collapsed: boolean,
 *   leftRailW: number,
 *   toggleLeft: number,
 *   toggleEnd: number,
 *   newSessionLeft: number | null,
 *   panelLeft: number | null,
 *   tabPadLeft: number,
 * }}
 */
export function computeChromeLayout(doc) {
  const isDragging = isShellSplitDragging(doc)
  const effectiveIntent = getBusinessForcedLeftCollapse() ? true : getExplicitLeftCollapseIntent()
  let collapsed = isLeftSidebarCollapsed(doc)
  if (effectiveIntent === true && (isDragging || !collapsed)) {
    collapsed = true
  } else if (effectiveIntent === false && (isDragging || collapsed)) {
    collapsed = false
  }
  let leftRailW = 0
  if (!collapsed) {
    const col = findSidebarColumn(doc)
    let measured = 0
    if (col) {
      try {
        measured = col.offsetWidth || Math.round(col.getBoundingClientRect().width) || 0
      } catch {
        measured = 0
      }
    }
    // Conversation-hidden and rightbar-closed CSS both consume our rail variable.
    // Use the shell's inline track under either override to avoid reading our own
    // width back; otherwise retain live measurements for divider dragging.
    const railWidthForced = doc?.documentElement?.hasAttribute?.(CONVERSATION_COLLAPSED_MARKER) === true ||
      Boolean(doc?.querySelector?.('.dshDesktopFrame[data-rightbar-collapsed="true"], [class*="frame"][data-rightbar-collapsed="true"]'))
    leftRailW = !railWidthForced && measured >= LEFT_RAIL_MIN_PX
      ? measured
      : (readShellRailWidthPx(doc) ?? (getLastGoodLeftRailW() || 0))
    recordGoodLeftRailW(leftRailW)
  }
  // Recognize both Next shell (`html[data-platform="darwin"]` set by preload-platform.ts)
  // and legacy shell (`body[data-dsh-desktop-mode][data-dsh-desktop-platform="darwin"]`).
  const isNextDarwin = doc?.documentElement?.getAttribute?.('data-platform') === 'darwin'
  const isDarwinDesktop = Boolean(
    isNextDarwin ||
    doc?.body?.matches?.('[data-dsh-desktop-mode][data-dsh-desktop-platform="darwin"]'),
  )
  const isFullscreen = doc?.documentElement?.hasAttribute?.('data-fullscreen') === true
  const isDarwinWindowed = isDarwinDesktop && !isFullscreen
  const isNextDarwinWindowed = isNextDarwin && !isFullscreen
  const toggleSize = isNextDarwinWindowed ? TOPBAR_DARWIN_WINDOWED_SIZE_PX : TOPBAR_TOGGLE_SIZE_PX
  const toggleTop = isNextDarwinWindowed ? TOPBAR_DARWIN_WINDOWED_TOP_PX : TOPBAR_TOGGLE_TOP_PX
  const navRailW = readNavRailWidthPx(doc)
  // macOS native fullscreen hides traffic lights (html[data-fullscreen]) and
  // 0.2.2-rc.5 AppFrame lowers --dsh-frame-leading-clearance from 160px to 84px
  // (ConversationRoot title starts at 20 + 140 = 160px windowed, 20 + 64 = 84px
  // fullscreen). In windowed darwin mode we align the controls to the traffic-light
  // vertical axis and native leadingSeat (28x28 @ top: 10px, centerY = 24px).
  const leftInset = navRailW > 0
    ? (isDarwinWindowed
      ? Math.max(TOPBAR_MACOS_INSET_PX, navRailW + TOPBAR_TOGGLE_LEFT_PX)
      : navRailW + TOPBAR_TOGGLE_LEFT_PX)
    : (isDarwinWindowed
      ? TOPBAR_MACOS_INSET_PX
      : TOPBAR_TOGGLE_LEFT_PX)
  const toggleLeft = collapsed
    ? leftInset
    : (navRailW > 0
      ? (isDarwinWindowed
        ? leftInset
        : Math.max(leftInset, Math.round(navRailW + leftRailW - toggleSize - TOPBAR_TOGGLE_RIGHT_MARGIN_PX)))
      : Math.max(leftInset, Math.round(leftRailW - toggleSize - TOPBAR_TOGGLE_RIGHT_MARGIN_PX)))
  // Cluster end clears toggle alone when expanded; when collapsed it also
  // clears the new-session control sitting to the toggle's right (same size + gap).
  const clusterExtra = collapsed ? toggleSize + TOPBAR_TOGGLE_GAP_PX : 0
  const newSessionLeft = collapsed
    ? toggleLeft + toggleSize + TOPBAR_TOGGLE_GAP_PX
    : null
  const toggleEnd = toggleLeft + toggleSize + TOPBAR_TOGGLE_GAP_PX + clusterExtra
  const panel = findVisibleWorkbenchPanel(doc)
  let panelLeft = null
  if (panel) {
    try {
      panelLeft = Math.round(panel.getBoundingClientRect().left)
    } catch {
      panelLeft = null
    }
  }
  const inBusinessView = navRailW > 0 && doc?.documentElement?.getAttribute?.('data-omnimux-nav-view') === 'business'
  const tabPadLeft = inBusinessView
    ? (isDarwinWindowed ? Math.max(0, 86 - navRailW) : 0)
    : (panelLeft == null ? 0 : Math.max(0, toggleEnd - panelLeft))
  const derivedConversationWidth = deriveConversationWidthPx(doc, collapsed, leftRailW, getLastGoodLeftRailW())
  // A host-fullscreen right panel reserves the minimum conversation rail by
  // design. The split ratio can still say ~670px from the last split gesture;
  // using it here would put a 610px composer under the right-anchored panel,
  // leaving its right half unclickable. Keep the authored fullscreen panel and
  // the 360px conversation floor, both of which are already the shell contract.
  const conversationWidth = !collapsed && isHostRightSidebarFullscreen(doc)
    ? Math.min(CONVERSATION_MIN_CHAT_PX, derivedConversationWidth)
    : derivedConversationWidth
  return { collapsed, leftRailW, toggleLeft, toggleSize, toggleTop, toggleEnd, newSessionLeft, panelLeft, tabPadLeft, conversationWidth }
}

/**
 * Where the topbar toggle sits horizontally (CSS px). Collapsed rail → a small
 * top-left offset (over the full-width tab bar). Expanded rail → the sidebar's
 * top-right corner (measured sidebar width minus toggle size + margin).
 * @param {Document | null | undefined} doc
 * @returns {number}
 */
export function computeToggleLeftPx(doc) {
  return computeChromeLayout(doc).toggleLeft
}

/**
 * Left padding the open workbench tabBar needs so labels clear the fixed toggle.
 * Zero when the panel already starts to the right of toggleEnd (split / expanded).
 * @param {Document | null | undefined} doc
 * @returns {number}
 */
export function computeTabBarPadLeft(doc) {
  return computeChromeLayout(doc).tabPadLeft
}

/**
 * The official left sidebar column (the width we dock the toggle against).
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
export function findSidebarColumn(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  return doc.querySelector('[class*="sidebarCol"], [data-pane="sidebar"]')
    || doc.querySelector('.dshDesktopSidebarSurface, .dshDesktopUpstreamSidebar')
}

/**
 * Reserve only the part of each tab strip covered by the visible right controls.
 * @param {Document | null | undefined} doc
 */
export function syncTopbarTabClearance(doc) {
  const cluster = doc?.querySelector?.('[data-dsh-toggle-cluster], [class*="toggleCluster"]')
  const controls = cluster?.getBoundingClientRect?.()
  const panel = findVisibleWorkbenchPanel(doc)
  if (!panel) return
  for (const bar of panel.querySelectorAll('[class*="tabBar"]:not([class*="Plus"])')) {
    const box = bar.getBoundingClientRect()
    const pane = bar.parentElement.getBoundingClientRect()
    const overlaps = controls && controls.width > 0 && controls.height > 0
      && box.top < controls.bottom && box.bottom > controls.top
      && pane.left < controls.right && pane.right > controls.left
    const padding = overlaps
      ? Math.min(pane.width, Math.max(0, pane.right - controls.left) + TOPBAR_TOGGLE_GAP_PX)
      : 0
    const value = `${Math.ceil(padding)}px`
    if (bar.style.getPropertyValue('--omnimux-tabbar-pad-right') !== value) {
      bar.style.setProperty('--omnimux-tabbar-pad-right', value)
    }
  }
}

/**
 * Write geometry CSS variables used by tabBar padding and the fixed toggle.
 * @param {Document | null | undefined} doc
 * @param {{ left?: number, size?: number, gap?: number, top?: number }} [geom]
 */
export function applyTopbarToggleCssVars(doc, geom = {}) {
  const root = doc?.documentElement
  if (!root?.style?.setProperty) return
  const layout = computeChromeLayout(doc)
  const pluginDragging = isPluginRightbarDragging(doc)
  // 拖拽期「比例只记录」：插件主导拖拽时由拖拽控制器直接按实际宽度记录，不从旧外壳栅格反推。
  if (!pluginDragging) {
    recordDraggingConversationRatio(doc, layout)
  }
  const left = typeof geom.left === 'number' ? geom.left : layout.toggleLeft
  const size = typeof geom.size === 'number' ? geom.size : layout.toggleSize
  const gap = typeof geom.gap === 'number' ? geom.gap : TOPBAR_TOGGLE_GAP_PX
  const top = typeof geom.top === 'number' ? geom.top : layout.toggleTop
  // Prefer layout.toggleEnd so collapsed cluster (toggle + new-session) is included.
  // Custom geom without end still expands by one control when collapsed.
  let end
  if (typeof geom.end === 'number') {
    end = geom.end
  } else if (typeof geom.left === 'number' || typeof geom.size === 'number' || typeof geom.gap === 'number') {
    const extra = layout.collapsed ? size + gap : 0
    end = left + size + gap + extra
  } else {
    end = layout.toggleEnd
  }
  const tabPad = typeof geom.tabPadLeft === 'number' ? geom.tabPadLeft : layout.tabPadLeft
  const newSessionLeft = typeof geom.newSessionLeft === 'number'
    ? geom.newSessionLeft
    : layout.newSessionLeft
  root.style.setProperty('--omnimux-topbar-toggle-left', `${left}px`)
  root.style.setProperty('--omnimux-topbar-toggle-size', `${size}px`)
  root.style.setProperty('--omnimux-topbar-toggle-gap', `${gap}px`)
  root.style.setProperty('--omnimux-topbar-toggle-top', `${top}px`)
  root.style.setProperty('--omnimux-topbar-toggle-end', `${end}px`)
  root.style.setProperty('--omnimux-tabbar-pad-left', `${Math.max(0, Math.round(tabPad))}px`)
  const nativeFrame = doc?.querySelector?.('.dshDesktopFrame:has([data-sidebar-right-panel]), [class*="frame"]:has([data-sidebar-right-panel])')
  // 收起意图优先于壳层读数：宿主收起后仍保留一条原生窄栏（真机 90px），照抄这条读数会让
  // 右侧栏收起规则 `grid-template-columns: var(--omnimux-sidebar-width) minmax(0px,1fr) 0px`
  // 把框架首列钉成 90px，屏左留下死带；全屏面板左缘与输入框投射也一并偏移 90px。
  // 本产品要求「收起即完全收起」，故 layout.collapsed 为真时一律镜像 0（Issue #2077）。
  const expandedRailWidth = (nativeFrame ? readShellRailWidthPx(doc) : null)
    ?? Math.max(0, layout.leftRailW || 280)
  const inBusinessView = readNavRailWidthPx(doc) > 0 && root.getAttribute('data-omnimux-nav-view') === 'business'
  const sidebarWidth = (layout.collapsed || inBusinessView) ? 0 : expandedRailWidth
  root.style.setProperty('--omnimux-sidebar-width', `${sidebarWidth}px`)
  const convW = layout.conversationWidth ?? CONVERSATION_WIDTH_FALLBACK_PX
  // 插件主导右分隔线拖拽时，`--omnimux-conversation-width` 由指针 rAF 控制器直写；
  // ResizeObserver 触发的同步不得用外壳旧 authored 栅格把它覆写回去。
  if (!pluginDragging && !isSamePxValue(root.style.getPropertyValue('--omnimux-conversation-width'), convW)) {
    root.style.setProperty('--omnimux-conversation-width', `${convW}px`)
  }
  syncTopbarTabClearance(doc)
  if (typeof newSessionLeft === 'number') {
    root.style.setProperty('--omnimux-topbar-new-session-left', `${newSessionLeft}px`)
  } else {
    safeDom(() => root.style.removeProperty('--omnimux-topbar-new-session-left'))
  }
}

/** @type {((doc: Document) => void) | null} 窗口缩放后的几何协调钩子（由装配层注入）。 */
let topbarGeometryHook = null

/**
 * 注册「窗口缩放后」的几何协调钩子。
 *
 * 顶栏模块只负责把中栏变量写到最新视口；右栏面板宽与分隔线把手由工作台侧协调
 * （方案 D7-S1′）。两者必须挂在同一次 resize 上，否则缩放后中栏按新比例、面板仍按旧宽度，
 * 把手与真实列边界当场错位。装配层注入、模块自身不反向依赖工作台几何。
 * @param {((doc: Document) => void) | null} hook
 */
export function setTopbarGeometryHook(hook) {
  topbarGeometryHook = typeof hook === 'function' ? hook : null
}

function runTopbarGeometryHook(doc) {
  if (!topbarGeometryHook) return
  // 协调失败不得中断顶栏几何同步（面板宽最多滞后一帧）。
  safeDom(() => topbarGeometryHook(doc))
}

/**
 * The better-sidebar workbench tab bar is the highest-stacking chrome in the
 * workspace; a fixed toggle child of it is guaranteed on top + clickable.
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
/**
 * @param {Document | null | undefined} doc
 * @param {{ skipCollapsedSidebarAnchors?: boolean }} [options]
 * @returns {Element | null}
 */
export function findTopbarAnchor(doc, options = {}) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  // 只认可见锚点（#67 AC-4）：
  // 1) 可见 workbench panel 的 tabBar；
  // 2) 可见 sidebarCol 内的 topStrip（真实壳里左侧可见侧栏的顶栏）；
  // 3) 可见 topStrip / logoRow；
  // 4) null。不把 0 高 portal 宿主当作锚点。
  const panel = findVisibleWorkbenchPanel(doc)
  if (panel) {
    const bar = panel.querySelector('[class*="tabBar"]:not([class*="Plus"])')
    if (bar instanceof HTMLElement && isTopbarElementVisible(bar, doc)) return bar
  }
  // 可见 tabBar（panel 判定不到的壳，或 panel 自身还没可见时）：rect/显隐都验过，
  // 隐藏 bottomPanel tabBar 会被 isTopbarElementVisible 拒掉。
  for (const bar of doc.querySelectorAll('[class*="tabBar"]:not([class*="Plus"])')) {
    if (bar instanceof HTMLElement && isTopbarElementVisible(bar, doc)) return bar
  }
  // 左栏折叠态且允许 body fallback 时，跳过 sidebarCol 内的 topStrip/logoRow：
  // 挂上 html[data-omnimux-sidebar-toggle-topbar] 后 CSS 会立刻 display:none 隐藏
  // sidebarCol，选它作锚点会在「可见→挂标→隐藏→摘标」间 60fps 震荡。
  if (!(options.skipCollapsedSidebarAnchors === true && isEffectivelyLeftCollapsed(doc))) {
    for (const selector of ['[class*="sidebarCol"] [class*="topStrip"]', '[class*="topStrip"]', '[class*="logoRow"]']) {
      for (const el of doc.querySelectorAll(selector)) {
        if (el instanceof HTMLElement && isTopbarElementVisible(el, doc)) return el
      }
    }
  }
  return null
}

/** True while any first-run guide layer is on screen (#67). */
export function isOnboardingGuideActive(doc) {
  if (!doc) return false
  try {
    if (typeof doc.querySelector === 'function'
      && doc.querySelector('[data-omnimux-runtime-guide], [data-omnimux-native-runtime], [data-desktop-onboarding-surface], #root[inert]')) {
      return true
    }
    const root = typeof doc.getElementById === 'function' ? doc.getElementById('root') : null
    return Boolean(root && (root.inert === true || (typeof root.hasAttribute === 'function' && root.hasAttribute('inert'))))
  } catch (error) {
    console.debug('[omnimux-topbar] onboarding guide check failed', error)
    return false
  }
}

function removeInjectedTopbarControls(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return
  for (const selector of [`[${SIDEBAR_TOGGLE_TOPBAR_ATTR}="1"]`, `[${TOPBAR_NEW_SESSION_ATTR}="1"]`]) {
    const el = doc.querySelector(selector)
    if (el && typeof el.remove === 'function') safeDom(() => el.remove())
  }
  // 引导分支同样要摘掉 html marker：只移除控件会留下「已注入」的 CSS 状态。
  if (doc.documentElement) safeDom(() => doc.documentElement.removeAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR))
}

/**
 * Body fallback（#67 AC-4）：新壳折叠时整个侧栏 `display:none`，topStrip 0×0，
 * `findTopbarAnchor()` 必然为 null；此时把 fixed 定位的控件挂到 body 上仍可见。
 * 只在引导已结束且调用方明确放行时使用；引导态继续由 `isOnboardingGuideActive`
 * 早退，绝不把按钮带回引导页左上角。
 * @param {Document | null | undefined} doc
 * @param {boolean} allow
 * @returns {HTMLElement | null}
 */
function resolveBodyFallbackAnchor(doc, allow) {
  if (!allow || !doc || isOnboardingGuideActive(doc)) return null
  const body = doc.body
  if (!body || typeof body.appendChild !== 'function') return null
  return body
}

/**
 * Resolve the actual DOM mount host for fixed topbar controls.
 *
 * macOS Electron composes `-webkit-app-region` strictly by DOM order and
 * element boxes (ignoring `z-index`). In DSH Next (`SidebarRoot`), `.topStrip`
 * precedes `.logoRow[data-window-drag]` which is lifted over the top 52px bar;
 * any control mounted inside `.topStrip` (or before any `[data-window-drag]`)
 * gets overwritten by that drag box and becomes unclickable. Mounting directly
 * as a child of `document.body` after `#root` places the control's `no-drag`
 * box last in document order without creating a full-viewport `body > :not(#root)`
 * wrapper that would erase dragging elsewhere.
 *
 * @param {Document | null | undefined} doc
 * @param {Element | null | undefined} anchor
 * @returns {Element | null | undefined}
 */
export function resolveTopbarMountHost(doc, anchor) {
  if (!anchor || anchor === doc?.body) return anchor
  const isSidebarAnchor = Boolean(
    safeDom(
      () => anchor.closest?.(
        '[class*="sidebarCol"], [data-pane="sidebar"], .dshDesktopSidebarSurface, [class*="topStrip"], [class*="logoRow"]',
      ),
      null,
    ),
  )
  const overlapsWindowDragOrder = Boolean(safeDom(() => anchor.closest?.('[data-window-drag]'), null))
    || Boolean(safeDom(() => {
      if (typeof anchor.compareDocumentPosition !== 'function' || typeof doc?.querySelectorAll !== 'function') {
        return false
      }
      for (const dragEl of doc.querySelectorAll('[data-window-drag]')) {
        if (anchor.compareDocumentPosition(dragEl) & 4) return true
      }
      return false
    }, false))
  if ((isSidebarAnchor || overlapsWindowDragOrder) && doc?.body && typeof doc.body.appendChild === 'function') {
    return doc.body
  }
  return anchor
}

/**
 * Idempotently attach a fixed topbar control to `mountHost`, keeping body-mounted
 * controls after `#root` in DOM order without disturbing existing click/hover state.
 * @param {HTMLElement | null | undefined} btn
 * @param {Element | null | undefined} mountHost
 * @param {Document | null | undefined} doc
 */
function mountTopbarControl(btn, mountHost, doc) {
  if (!btn || !mountHost || typeof mountHost.appendChild !== 'function') return
  let shouldMove = btn.parentElement !== mountHost
  if (!shouldMove && mountHost === doc?.body) {
    const rootEl = safeDom(() => doc.getElementById?.('root'), null)
    if (rootEl && typeof btn.compareDocumentPosition === 'function' && (btn.compareDocumentPosition(rootEl) & 4)) {
      shouldMove = true
    }
  }
  if (shouldMove) {
    mountHost.appendChild(btn)
  }
}

/**
 * Inject (idempotently) our own topbar toggle button into the better-sidebar
 * tab bar (or body after `#root` when the anchor sits inside sidebar chrome or
 * precedes a `[data-window-drag]` strip). Its click drives the official button's
 * programmatic click.
 * @param {Document | null | undefined} doc
 * @param {{ allowBodyFallback?: boolean }} [options]
 * @returns {HTMLElement | null}
 */
export function injectTopbarToggleButton(doc, options = {}) {
  if (isOnboardingGuideActive(doc)) {
    removeInjectedTopbarControls(doc)
    return null
  }
  const anchor = findTopbarAnchor(doc, { skipCollapsedSidebarAnchors: options.allowBodyFallback === true })
    || resolveBodyFallbackAnchor(doc, options.allowBodyFallback === true)
  if (!anchor) return null
  const mountHost = resolveTopbarMountHost(doc, anchor)
  if (!mountHost || typeof mountHost.appendChild !== 'function') return null
  let btn = doc.querySelector(`[${SIDEBAR_TOGGLE_TOPBAR_ATTR}="1"]`)
  if (!btn) {
    btn = doc.createElement('button')
    btn.setAttribute('type', 'button')
    btn.setAttribute(SIDEBAR_TOGGLE_TOPBAR_ATTR, '1')
    btn.setAttribute('aria-label', isEnTopbarLocale(doc) ? 'Collapse sidebar' : '收起侧边栏')
    btn.innerHTML = COLLAPSE_ICON_SVG + EXPAND_ICON_SVG
    btn.addEventListener('click', (event) => {
      safeDom(() => event.preventDefault())
      safeDom(() => event.stopPropagation())
      const shellCollapsed = isLeftSidebarCollapsed(doc)
      const effectiveCollapsed = shellCollapsed || Boolean(doc.documentElement?.hasAttribute?.(LEFT_COLLAPSED_HTML_ATTR))
      const willCollapse = !effectiveCollapsed
      setBusinessForcedLeftCollapse(false)
      setExplicitLeftCollapseIntent(willCollapse)
      // 仅在宿主当前折叠态与目标态不一致时才触发原生按钮；若窗口从 <1024px 拉宽到 >=1024px
      // 时宿主已自动展开、仅由 explicitLeftCollapseIntent 保持折叠，则直接重同步展开即可，
      // 避免反向点击原生按钮又把宿主折回去。
      if (shellCollapsed !== willCollapse) {
        // 优先点我们自己标记的那一个原生 trigger（它才是当前可见侧栏的按钮；
        // 注入后它被 display:none 隐藏，所以不能只按可见性找）。
        const marked = doc.querySelector(`[${SIDEBAR_ORIGINAL_TOGGLE_ATTR}="1"]`)
        const official = marked || findVisibleOfficialSidebarToggle(doc) || findOfficialSidebarToggle(doc)
        if (official) triggerClick(official)
      } else {
        ensureSidebarToggleTopbar(doc)
      }
    })
  }
  mountTopbarControl(btn, mountHost, doc)
  applyButtonChrome(btn)
  return btn
}

/**
 * Inject (idempotently) the collapsed-only topbar new-session button.
 * @param {Document | null | undefined} doc
 * @param {boolean} collapsed
 * @param {{ allowBodyFallback?: boolean }} [options]
 * @returns {HTMLElement | null}
 */
export function injectTopbarNewSessionButton(doc, collapsed, options = {}) {
  if (!doc) return null
  if (isOnboardingGuideActive(doc)) {
    removeInjectedTopbarControls(doc)
    return null
  }
  let btn = doc.querySelector(`[${TOPBAR_NEW_SESSION_ATTR}="1"]`)
  if (!collapsed) {
    if (btn instanceof HTMLElement) {
      safeDom(() => btn.remove())
    }
    return null
  }
  const anchor = findTopbarAnchor(doc, { skipCollapsedSidebarAnchors: options.allowBodyFallback === true })
    || resolveBodyFallbackAnchor(doc, options.allowBodyFallback === true)
  if (!anchor) return null
  const mountHost = resolveTopbarMountHost(doc, anchor)
  if (!mountHost || typeof mountHost.appendChild !== 'function') return null
  if (!btn) {
    btn = doc.createElement('button')
    btn.setAttribute('type', 'button')
    btn.setAttribute(TOPBAR_NEW_SESSION_ATTR, '1')
    const newSessionLabel = isEnTopbarLocale(doc) ? 'New chat' : '新建对话'
    btn.setAttribute('aria-label', newSessionLabel)
    btn.setAttribute('title', newSessionLabel)
    btn.innerHTML = NEW_SESSION_ICON_SVG
    btn.addEventListener('click', (event) => {
      safeDom(() => event.preventDefault())
      safeDom(() => event.stopPropagation())
      // Anchor the coordinator menu to THIS visible topbar control. Clicking the
      // official newSession button would open the menu at the hidden rail rect
      // (x≈0) and split it away from the icon.
      // Fall through to official click if coordinator is not ready.
      if (!doc.documentElement?.hasAttribute?.('data-omnimux-nav-rail-active')
        && safeDom(() => openCollapsedNewMenuAt(btn), false)) return
      const official = findOfficialNewSessionButton(doc)
      if (official) triggerClick(official)
    })
  }
  mountTopbarControl(btn, mountHost, doc)
  applyButtonChrome(btn)
  return btn
}

/**
 * Defense in depth: inline no-drag + z-index + pointer-events (CSS also sets
 * these; Electron app-region needs no-drag + a high z-index to be clickable).
 * @param {HTMLElement} btn
 */
function applyButtonChrome(btn) {
  const inlineChrome = [
    'position:fixed',
    'top:var(--omnimux-topbar-toggle-top,4px)',
    `-webkit-app-region:no-drag`,
    `z-index:${TOPBAR_TOGGLE_Z_INDEX}`,
    'pointer-events:auto',
  ].join(';')
  safeDom(() => {
    btn.style.setProperty('position', 'fixed', 'important')
    btn.style.setProperty('top', 'var(--omnimux-topbar-toggle-top, 4px)', 'important')
    btn.style.setProperty('-webkit-app-region', 'no-drag', 'important')
    btn.style.setProperty('z-index', String(TOPBAR_TOGGLE_Z_INDEX), 'important')
    btn.style.setProperty('pointer-events', 'auto', 'important')
  })
  safeDom(() => {
    const prev = btn.getAttribute('style') || ''
    if (!/-webkit-app-region\s*:\s*no-drag/i.test(prev)) {
      btn.setAttribute('style', `${prev};${inlineChrome}`.replace(/^;/, ''))
    }
  })
}

/**
 * Hide the official AppFrame toggle (it is only used as the programmatic
 * trigger). Also mark it so its own React onClick still fires on .click().
 * @param {Document | null | undefined} doc
 * @returns {HTMLElement | null}
 */
function hideOriginalToggle(doc) {
  // 只隐藏可见的原生 toggle：隐藏 bottomPanel 里的同标签按钮可能排在文档序更前，
  // 隐藏错对象会留下可见原生按钮与注入按钮双显（#67 AC-4）。
  const btn = findVisibleOfficialSidebarToggle(doc)
  if (!btn) return null
  btn.setAttribute(SIDEBAR_ORIGINAL_TOGGLE_ATTR, '1')
  safeDom(() => btn.style.setProperty('display', 'none', 'important'))
  return btn
}

/**
 * 注入失败时恢复原生 toggle（#67 AC-4）：CSS 按
 * `[data-omnimux-original-sidebar-toggle="1"]` 隐藏，所以先摘标记再清 inline display。
 * @param {Document | null | undefined} doc
 */
function restoreOriginalToggle(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return
  const btn = doc.querySelector(`[${SIDEBAR_ORIGINAL_TOGGLE_ATTR}="1"]`)
  if (!btn) return
  btn.removeAttribute(SIDEBAR_ORIGINAL_TOGGLE_ATTR)
  safeDom(() => btn.style.removeProperty('display'))
}

const RIGHTBAR_CHROME_STYLES_ID = 'omnimux-rightbar-chrome-styles'
const RIGHTBAR_CHROME_STYLES = `
/* 1. 限制右侧栏 Tab 标题最大宽度并单行省略截断，避免长网页/长文件名无限撑宽，同时保留短标题清晰显示（取消官方对短标题也虚化的 mask-image） */
[data-dockkit-strip] [data-dockkit-tab-title],
[data-dockkit-float-title] [data-dockkit-tab-title] {
  display: block !important;
  flex: 0 1 auto !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: 100% !important;
  margin-right: 0 !important;
  padding-right: 0 !important;
  mask-image: none !important;
  -webkit-mask-image: none !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}

/* 1b. 标题改为 block 以启用原生省略号后，标题内前置图标改用 inline-block 与文本同行居中对齐（覆盖宿主 svg { display: block } 并补齐原 flex gap: 5px） */
[data-dockkit-strip] [data-dockkit-tab-title] svg,
[data-dockkit-float-title] [data-dockkit-tab-title] svg {
  display: inline-block !important;
  vertical-align: -0.22em !important;
  margin-right: 5px !important;
}

/* 1c. 终端等标题内的前置徽章保持同行对齐；重命名编辑态恢复 flex 布局避免徽章+输入框右侧被裁切 */
[data-dockkit-strip] [data-dockkit-tab-title] [class*="_badge"],
[data-dockkit-float-title] [data-dockkit-tab-title] [class*="_badge"] {
  margin-right: 5px !important;
  vertical-align: middle !important;
}
[data-dockkit-strip] [data-dockkit-tab-title]:has(input),
[data-dockkit-float-title] [data-dockkit-tab-title]:has(input) {
  display: flex !important;
  align-items: center !important;
  gap: 5px !important;
}
[data-dockkit-strip] [data-dockkit-tab-title]:has(input) svg,
[data-dockkit-float-title] [data-dockkit-tab-title]:has(input) svg,
[data-dockkit-strip] [data-dockkit-tab-title]:has(input) [class*="_badge"],
[data-dockkit-float-title] [data-dockkit-tab-title]:has(input) [class*="_badge"] {
  flex: none !important;
  margin-right: 0 !important;
}
[data-dockkit-strip] [data-dockkit-tab-title] input,
[data-dockkit-float-title] [data-dockkit-tab-title] input {
  flex: 1 1 0 !important;
  width: auto !important;
  min-width: 48px !important;
  max-width: 100% !important;
  vertical-align: middle !important;
}

/* 2. 限制右侧栏 Tab 胶囊最大宽度（200px）并留足右侧关闭按钮空间，窄栏时允许收缩至 80px 后横向滚动 */
[data-dockkit-tab],
[data-dockkit-strip] [role="tab"],
[data-dockkit-strip] [class*="_tab_"] {
  box-sizing: border-box !important;
  min-width: 80px !important;
  max-width: 200px !important;
  padding-right: 28px !important;
  position: relative !important;
}

/* 2b. 无内嵌关闭按钮的静默单标签与浮窗标题对称留白并同样受最大宽度约束 */
[data-dockkit-tab][data-dockkit-tab-quiet],
[data-dockkit-float-title] {
  box-sizing: border-box !important;
  min-width: 0 !important;
  max-width: 200px !important;
  padding-right: 10px !important;
}

/* 3. 关闭按钮绝对定位居右并垂直居中，绝不压在标题字上 */
[data-dockkit-tab-close],
[class*="_tabClose"] {
  position: absolute !important;
  right: 6px !important;
  top: 50% !important;
  transform: translateY(-50%) !important;
  width: 18px !important;
  height: 18px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  z-index: 2 !important;
}

/* 4. 增强原生右上角按钮无拖拽穿透与交互 */
button[data-dockkit-split-button],
button[data-sidebar-right-mode],
button[data-sidebar-right-toggle],
button[data-sidebar-right-expand] {
  -webkit-app-region: no-drag !important;
}

/* 5. 修复右侧栏顶栏 strip 在 border-box 盒模型下高度塌陷（28px）导致 Tab 选项卡被下方内容页面遮挡：
   明确高度为 40px 并居中对齐，为选项卡胶囊提供上下各 6px 的正常呼吸间距，确保底部圆角完整展现且与内容保持优雅间距 */
[data-dockkit-strip],
[class*="_tabStrip"] {
  height: 40px !important;
  box-sizing: border-box !important;
  padding: 6px 6px 6px 10px !important;
  align-items: center !important;
}

/* 只有全屏态需要视口右锚的 fixed 定位；分栏态（push）必须留在原生三列网格里。
   外壳把面板作为第三列的网格项渲染，拖拽分割线时按列宽实时定位。此前这条规则
   对分栏态也生效，面板被改成 fixed 元素后脱离网格不再跟随列宽 —— CDP 实测拖拽中
   面板左缘最多落后分割线 71px（黑缝），松手后才回弹；同时它给面板声明的 0.3s
   宽度过渡不在外壳 data-dragging 的中和范围内（那只覆盖帧与手柄），面板只能
   以 300ms 缓动追赶指针，跟手彻底丢失。分栏态的定位、宽度与过渡一律归还原生。 */
[class*="frame"] [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open],
.dshDesktopFrame [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open] {
  position: fixed !important;
  left: auto !important;
  right: 0 !important;
  box-sizing: border-box !important;
  transition: width var(--ds-transition-duration-slow) var(--ds-ease-in-out),
              transform var(--ds-transition-duration-slow) var(--ds-ease-in-out) !important;
}
@media (prefers-reduced-motion: reduce) {
  [class*="frame"] [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open],
  .dshDesktopFrame [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open] {
    transition: none !important;
  }
}

/* 6. 右侧侧边栏全屏业务逻辑重构：工作区级铺满，与左侧侧边栏解耦联动 */
/* 5.1 默认全屏态（左侧侧边栏展开时）：只铺满右侧主区域，完整保留左侧侧边栏 */
[data-sidebar-right-panel="fullscreen"],
[class*="_panel"][data-sidebar-right-panel="fullscreen"] {
  position: fixed !important;
  top: 0 !important;
  bottom: 0 !important;
  right: 0 !important;
  left: var(--omnimux-sidebar-width, 280px) !important;
  width: calc(100vw - var(--omnimux-sidebar-width, 280px)) !important;
  box-sizing: border-box !important;
  z-index: 30 !important;
  border-left: 0.5px solid var(--dsw-alias-border-l4) !important;
  transition: left var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)),
              width var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)) !important;
}
@media (prefers-reduced-motion: reduce) {
  [data-sidebar-right-panel="fullscreen"],
  [class*="_panel"][data-sidebar-right-panel="fullscreen"] {
    transition: none !important;
  }
}

/* 5.2 真正的全屏态（左侧侧边栏折叠/隐藏时）：铺满整个 100vw 视口 */
html[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-left-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"],
[class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"],
[class*="frame"][data-sidebar-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"],
.dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"],
.dshDesktopFrame[data-sidebar-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"] {
  left: auto !important;
  width: calc(100vw - var(--omnimux-sidebar-width, 0px)) !important;
  border-left: none !important;
}

/* 5.3 确保左侧侧边栏在层级上始终置顶并可完全交互 */
.dshDesktopSidebarSurface,
[class*="sidebarCol"],
[data-pane="sidebar"] {
  z-index: 35 !important;
  position: relative !important;
}

/* 5.4 桌面端在全屏且左侧收起时，给顶栏 strip 预留避让操作按钮组（自适应对接 --omnimux-topbar-toggle-end，macOS 下基准避让交通灯及两按钮共 164px） */
html[data-omnimux-left-collapsed] body[data-dsh-desktop-platform="darwin"] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-left-collapsed] body[data-dsh-desktop-platform="darwin"] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
body[data-dsh-desktop-platform="darwin"] .dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
body[data-dsh-desktop-platform="darwin"] .dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
html[data-platform="darwin"][data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-platform="darwin"][data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
html[data-platform="darwin"] [class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-platform="darwin"] [class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"] {
  padding-left: var(--omnimux-topbar-toggle-end, 164px) !important;
}
html[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
.dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
.dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
[class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
[class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"] {
  padding-left: var(--omnimux-topbar-toggle-end, 88px) !important;
}

/* 5.5 desktop-patch:DP-004 — 隐藏 0.2.2-rc.5 官方根级 [data-shell-leading]，避免与注入顶栏
   两按钮重叠双显；作用域限定在 html[data-omnimux-sidebar-toggle-topbar]，引导页/卸载摘标后自动恢复。 */
html[data-omnimux-sidebar-toggle-topbar] [data-shell-leading] {
  display: none !important;
  pointer-events: none !important;
}

/* 5.6 固定导航轨启用态（52px）：全屏工作台左右坐标、宽度及 tabStrip 内边距同步扣除固定轨 */
html[data-omnimux-nav-rail-active="1"] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"] [class*="_panel"][data-sidebar-right-panel="fullscreen"] {
  left: calc(var(--omnimux-nav-rail-width, 52px) + var(--omnimux-sidebar-width, 280px)) !important;
  width: calc(100vw - var(--omnimux-nav-rail-width, 52px) - var(--omnimux-sidebar-width, 280px)) !important;
}
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"])[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"])[data-omnimux-left-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) [class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) [class*="frame"][data-sidebar-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) .dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) .dshDesktopFrame[data-sidebar-collapsed] [class*="_panel"][data-sidebar-right-panel="fullscreen"] {
  left: auto !important;
  width: calc(100vw - var(--omnimux-nav-rail-width, 52px) - var(--omnimux-sidebar-width, 0px)) !important;
}
html[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [data-sidebar-right-panel="fullscreen"],
html[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [class*="_panel"][data-sidebar-right-panel="fullscreen"] {
  left: var(--omnimux-nav-rail-width, 52px) !important;
  width: calc(100vw - var(--omnimux-nav-rail-width, 52px)) !important;
  border-left: none !important;
}
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"])[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"])[data-omnimux-left-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) .dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) .dshDesktopFrame[data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) [class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-nav-rail-active="1"]:not([data-omnimux-nav-view="business"]) [class*="frame"][data-sidebar-collapsed] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"] {
  padding-left: calc(max(10px, var(--omnimux-topbar-toggle-end, 164px) - var(--omnimux-nav-rail-width, 52px))) !important;
}
html[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"] {
  padding-left: 10px !important;
}
html[data-platform="darwin"]:not([data-fullscreen])[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html[data-platform="darwin"]:not([data-fullscreen])[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"],
html:not([data-fullscreen])[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] body[data-dsh-desktop-platform="darwin"] [data-sidebar-right-panel="fullscreen"] [data-dockkit-strip],
html:not([data-fullscreen])[data-omnimux-nav-rail-active="1"][data-omnimux-nav-view="business"] body[data-dsh-desktop-platform="darwin"] [data-sidebar-right-panel="fullscreen"] [class*="_tabStrip"] {
  padding-left: 34px !important;
}

/* 5.7 右栏收起时，宿主通过 [data-dockkit-host="dock"] 的 visibility:hidden 隐藏停靠内容。
   React Flow（.react-flow__node 内联 style="visibility:visible"、SVG edge text）等子元素
   显式声明 visibility:visible 会穿透父级隐藏；在收起态改为 inherit，关闭滑出过渡期间随父级
   保持可见，过渡结束父级切为 hidden 后同步隐藏，且不波及独立浮窗 [data-dockkit-float]。 */
[data-sidebar-right-panel]:not([data-sidebar-right-open]) [data-dockkit-host="dock"] :is(
  .react-flow__node:not([style*="hidden"]),
  [style*="visibility: visible"],
  [style*="visibility:visible"],
  [visibility="visible"],
  .wf-handle__plus,
  .wf-slot-wells svg,
  .omnimux-inspiration-card-overlay
) {
  visibility: inherit !important;
}

/* 5.8 全屏面板未展开时隐藏左边界细线，避免收起后在会话区留下静止竖线 */
[data-sidebar-right-panel="fullscreen"]:not([data-sidebar-right-open]),
[class*="_panel"][data-sidebar-right-panel="fullscreen"]:not([data-sidebar-right-open]) {
  border-left-color: transparent !important;
}
`

/**
 * Mirror full tab title text into the native `title` tooltip only when truncated.
 * Skips rename inputs so an active editor does not show a stale hover tooltip.
 * @param {Element | null | undefined} titleEl
 */
export function syncTabTitleTooltip(titleEl) {
  if (!titleEl) return
  if (typeof titleEl.querySelector === 'function' && titleEl.querySelector('input')) {
    safeDom(() => titleEl.removeAttribute('title'))
    return
  }
  const scrollWidth = Number(titleEl.scrollWidth) || 0
  const clientWidth = Number(titleEl.clientWidth) || 0
  if (scrollWidth > clientWidth + 1) {
    const labelNode = typeof titleEl.querySelector === 'function'
      ? titleEl.querySelector('[class*="_title_"]')
      : null
    const rawText = labelNode ? labelNode.textContent : titleEl.textContent
    const fullText = String(rawText || '').replace(/\s+/g, ' ').trim()
    if (fullText) {
      if (titleEl.getAttribute('title') !== fullText) {
        safeDom(() => titleEl.setAttribute('title', fullText))
      }
    } else if (titleEl.hasAttribute?.('title')) {
      safeDom(() => titleEl.removeAttribute('title'))
    }
  } else if (titleEl.hasAttribute?.('title')) {
    safeDom(() => titleEl.removeAttribute('title'))
  }
}

function ensureRightbarChromeStyles(doc) {
  if (!doc) return
  let style = doc.getElementById(RIGHTBAR_CHROME_STYLES_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = RIGHTBAR_CHROME_STYLES_ID
    const target = doc.head || doc.documentElement
    if (!target) return
    target.appendChild(style)
  }
  if (style.textContent !== RIGHTBAR_CHROME_STYLES) {
    style.textContent = RIGHTBAR_CHROME_STYLES
  }
}

/**
 * Removes plugin-owned duplicate buttons and applies shared chrome styles.
 * Native control placement and actions remain owned by SidebarRight.
 * @param {Document | null | undefined} doc
 */
export function syncNativeRightbarControls(doc) {
  if (!doc) return

  // 1. 移除我们自定义注入的重复按钮，彻底保留原生
  const injected = doc.querySelectorAll(`[${TOPBAR_RIGHT_EXPAND_ATTR}]`)
  injected.forEach((el) => safeDom(() => el.remove()))

  // 2. 注入全局样式补丁（修复 Tab 标题文字遮挡）
  ensureRightbarChromeStyles(doc)

  // SidebarRight owns expansion and mode, including its header-corner expand
  // seat. Keep React-managed controls in their native tree and let each click
  // reach the owner's handler exactly once. Conversation visibility is derived
  // from the committed panel state by split-compact-layout.
}

/**
 * Kept for backwards compatibility; now delegated to syncNativeRightbarControls.
 * @param {Document | null | undefined} doc
 * @returns {null}
 */
export function injectTopbarRightExpandButton(doc) {
  syncNativeRightbarControls(doc)
  return null
}

/**
 * Wire the topbar toggle + collapsed mirror. Returns the injected toggle button.
 * @param {Document | null | undefined} doc
 * @param {{ allowBodyFallback?: boolean }} [options]
 * @returns {HTMLElement | null}
 */
export function ensureSidebarToggleTopbar(doc, options = {}) {
  if (!doc?.documentElement) return null
  if (isOnboardingGuideActive(doc)) {
    removeInjectedTopbarControls(doc)
    restoreOriginalToggle(doc)
    return null
  }
  const root = doc.documentElement
  const collapsed = syncLeftCollapsedHtmlAttr(doc)
  // 几何变量与注入成败无关：拖动/缩放每帧都要发布中栏宽度，不能因暂无可见锚点而停。
  safeDom(() => applyTopbarToggleCssVars(doc))
  const inBusinessNavView = root.getAttribute('data-omnimux-nav-rail-active') === '1'
    && root.getAttribute('data-omnimux-nav-view') === 'business'
  const btn = injectTopbarToggleButton(doc, options)
  if (!inBusinessNavView && !btn) {
    removeInjectedTopbarControls(doc)
    restoreOriginalToggle(doc)
    return null
  }
  // 先挂上 html marker 让 PRODUCT_STAGE_CHROME 的 position:fixed / left / width 规则在
  // getBoundingClientRect() 测量前生效，避免挂载到 body 的静态按钮落在 100vh #root 下方而被误判越界。
  if (btn && !root.hasAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR)) {
    root.setAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR, '')
  }
  // 只有注入成功且可见才隐藏原生 toggle / 保持 html marker；否则摘除并恢复原生（#67 AC-4）。
  // 非首页全屏业务页下 NAV_RAIL_CSS 主动隐藏顶栏折叠钮，不得反向摘除 marker 并放出原生钮。
  if (!inBusinessNavView && (!btn || !isInjectedControlVisible(btn, doc))) {
    removeInjectedTopbarControls(doc)
    restoreOriginalToggle(doc)
    return null
  }
  if (!root.hasAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR)) {
    root.setAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR, '')
  }
  hideOriginalToggle(doc)
  injectTopbarNewSessionButton(doc, inBusinessNavView ? false : collapsed, options)
  syncNativeRightbarControls(doc)
  if (!btn) return null
  // Guard against the observer's aria-label attribute filter: setting the same
  // value would still fire a MutationRecord and loop forever.
  const en = isEnTopbarLocale(doc)
  const label = collapsed
    ? (en ? 'Open sidebar' : '打开侧边栏')
    : (en ? 'Collapse sidebar' : '收起侧边栏')
  if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label)
  return btn
}

/**
 * Install MutationObserver to keep the injected toggle present and collapsed
 * attr mirrored. Uses targeted host observers and rAF/debouncing to prevent
 * microtask starvation and observer oscillations.
 * @param {Document | null | undefined} [doc]
 * @returns {() => void}
 */
export function installSidebarToggleTopbar(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc) return () => {}
  ensureSidebarToggleTopbar(doc)

  /** @type {MutationObserver | null} */
  let collapsedObserver = null
  /** @type {MutationObserver | null} */
  let anchorObserver = null
  /** @type {MutationObserver | null} */
  let desktopObserver = null
  /** @type {MutationObserver | null} */
  let frameObserver = null
  /** @type {MutationObserver | null} */
  let guideObserver = null
  /** @type {ResizeObserver | null} */
  let widthObserver = null
  /** @type {((this: Window, ev: UIEvent) => void) | null} */
  let resizeListener = null
  /** @type {((ev: Event) => void) | null} */
  let tabTooltipListener = null

  /** @type {number | any} */
  let pendingSchedule = null
  let isEnsuring = false
  let lastHookLeftCollapsed = isEffectivelyLeftCollapsed(doc)
  let lastHookSidebarWidth = doc.documentElement?.style?.getPropertyValue?.('--omnimux-sidebar-width') || ''

  // Track mounted controls and leaf panes so split dragging updates overlap.
  const syncGeometry = () => {
    safeDom(() => applyTopbarToggleCssVars(doc))
    lastHookLeftCollapsed = isEffectivelyLeftCollapsed(doc)
    lastHookSidebarWidth = doc.documentElement?.style?.getPropertyValue?.('--omnimux-sidebar-width') || ''
    runTopbarGeometryHook(doc)
  }
  /** @type {Set<Element>} */
  let observedTargets = new Set()
  const ensureObserveTargets = () => {
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null)
    const ResizeObserverClass = win?.ResizeObserver || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined)
    if (!ResizeObserverClass) return
    // Writes must not happen inside the ResizeObserver delivery cycle: mutating
    // layout there re-arms the observer and yields the browser's
    // `ResizeObserver loop completed with undelivered notifications.` warning
    // (same rule split-compact-layout.js documents). `scheduleSync` coalesces
    // into one rAF pass.
    if (!widthObserver) widthObserver = new ResizeObserverClass(scheduleSync)
    const panel = findVisibleWorkbenchPanel(doc)
    const bars = panel?.querySelectorAll('[class*="tabBar"]:not([class*="Plus"])') || []
    /** @type {(Element | null)[]} */
    const candidates = [
      findSidebarColumn(doc), panel,
      doc.querySelector('[data-dsh-toggle-cluster], [class*="toggleCluster"]'),
      ...Array.from(bars, bar => bar.parentElement),
    ]
    /** @type {Set<Element>} */
    const targets = new Set(candidates.filter(target => target !== null))
    for (const target of observedTargets) if (!targets.has(target)) widthObserver.unobserve(target)
    for (const target of targets) if (!observedTargets.has(target)) widthObserver.observe(target)
    observedTargets = targets
  }

  const scheduleSync = () => {
    // A host can close its document while a hostile observer refuses to
    // disconnect (covered by the E2E cleanup contract). Never schedule work
    // against a closed window: its globals/constructors are gone with it.
    if (doc.defaultView?.closed === true) return
    if (pendingSchedule !== null) return
    let isCancelled = false
    const runner = () => {
      if (isCancelled) return
      pendingSchedule = null
      if (isEnsuring) return
      isEnsuring = true
      try {
        // 折叠态（侧栏 display:none / topStrip 0×0）没有可见锚点，直接允许 body fallback；
        // 展开态等可见锚点重试窗口耗尽后同样放行，避免外壳晚挂载时无限等不到控件。
        const retryExhausted = topbarRetryTimer === null
          && topbarRetryAttempt >= TOPBAR_RETRY_BACKOFF_MS.length
        const allowBodyFallback = isEffectivelyLeftCollapsed(doc) || retryExhausted
        ensureSidebarToggleTopbar(doc, { allowBodyFallback })
        const nextLeftCollapsed = isEffectivelyLeftCollapsed(doc)
        const nextSidebarWidth = doc.documentElement?.style?.getPropertyValue?.('--omnimux-sidebar-width') || ''
        if (nextLeftCollapsed !== lastHookLeftCollapsed || nextSidebarWidth !== lastHookSidebarWidth) {
          lastHookLeftCollapsed = nextLeftCollapsed
          lastHookSidebarWidth = nextSidebarWidth
          if (!isPluginRightbarDragging(doc)) runTopbarGeometryHook(doc)
        }
        ensureObserveTargets()
        rebindHostObservers()
        watchTopbarAnchorAppearance()
      } catch {
        // Best-effort chrome sync: a host may tear down its document while a
        // hostile observer is still queued (covered by the E2E cleanup test).
      } finally {
        isEnsuring = false
        // 引导退出与外壳挂载不在同一次提交里：控件缺失时补跑（成功/回引导即停）。
        armTopbarRetry()
      }
    }

    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null)
    if (win && typeof win.requestAnimationFrame === 'function') {
      const id = win.requestAnimationFrame(runner)
      pendingSchedule = () => {
        isCancelled = true
        safeDom(() => win.cancelAnimationFrame(id))
      }
    } else if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(runner)
      pendingSchedule = () => {
        isCancelled = true
        safeDom(() => cancelAnimationFrame(id))
      }
    } else if (typeof queueMicrotask === 'function') {
      pendingSchedule = () => { isCancelled = true }
      queueMicrotask(runner)
    } else {
      const timer = setTimeout(runner, 0)
      pendingSchedule = () => {
        isCancelled = true
        safeDom(() => clearTimeout(timer))
      }
    }
  }

  const ObserverClass = doc.defaultView?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined)

  /**
   * #67 AC-4：引导退出与工作区外壳挂载是两次独立提交。跳过引导后 tabBar /
   * better-sidebar 可能晚一步才挂上，而现有观察者只覆盖「已经存在的宿主」，
   * 于是控件可能一直不注入（实测偶发跳过 30s 后仍为 0）。这里补一条有限、
   * 可取消的自愈链：引导已结束且控件确实缺失时按退避重排，注入成功即停。
   * 展开态不要求 new-session（它只在左栏收起时存在），避免白跑满窗口。
   */
  const TOPBAR_RETRY_BACKOFF_MS = Object.freeze([0, 60, 150, 300, 600, 1000, 1400])
  /** @type {ReturnType<typeof setTimeout> | null} */
  let topbarRetryTimer = null
  let topbarRetryAttempt = 0

  const topbarControlMissing = () => {
    const root = doc.documentElement
    if (root?.getAttribute?.('data-omnimux-nav-rail-active') === '1'
      && root?.getAttribute?.('data-omnimux-nav-view') === 'business') {
      return false
    }
    // 存在但不可见（例如落在隐藏 bottomPanel tabBar 里）同样算缺失，继续自愈。
    const toggle = doc.querySelector(`[${SIDEBAR_TOGGLE_TOPBAR_ATTR}="1"]`)
    if (!toggle || !isInjectedControlVisible(toggle, doc)) return true
    if (!isEffectivelyLeftCollapsed(doc)) return false
    const newSession = doc.querySelector(`[${TOPBAR_NEW_SESSION_ATTR}="1"]`)
    return !newSession || !isInjectedControlVisible(newSession, doc)
  }

  const cancelTopbarRetry = () => {
    if (topbarRetryTimer !== null) {
      safeDom(() => clearTimeout(topbarRetryTimer))
      topbarRetryTimer = null
    }
    topbarRetryAttempt = 0
  }

  const armTopbarRetry = () => {
    if (topbarRetryTimer !== null) return
    if (doc.defaultView?.closed === true) return
    // 引导再现（重新登录、回到引导）时整条链取消：此时控件就该不在。
    if (isOnboardingGuideActive(doc) || !topbarControlMissing()) {
      topbarRetryAttempt = 0
      return
    }
    if (topbarRetryAttempt >= TOPBAR_RETRY_BACKOFF_MS.length) return
    const delay = TOPBAR_RETRY_BACKOFF_MS[topbarRetryAttempt]
    topbarRetryAttempt += 1
    topbarRetryTimer = setTimeout(() => {
      topbarRetryTimer = null
      if (doc.defaultView?.closed === true) return
      // 每个 tick 仍走 scheduleSync：与观察者共用同一次 rAF 合并，不直接调 ensure。
      scheduleSync()
    }, delay)
  }

  /**
   * 自愈链只等有限时间；外壳若在 `#root` 里晚一步插入 tabBar / better-sidebar，
   * 用一次性过滤观察立刻接住，绑到即断开，不留全树观察。
   */
  const TOPBAR_ANCHOR_APPEAR_SELECTOR = '[data-sidebar-right-panel], [data-sidebar-right-session], [class*="tabBar"], [class*="topStrip"], [class*="logoRow"]'
  /** @type {MutationObserver | null} */
  let anchorWatchObserver = null
  /** @type {Element | null} */
  let observedAnchorWatchRoot = null

  const stopAnchorWatch = () => {
    if (anchorWatchObserver) {
      safeDom(() => anchorWatchObserver.disconnect())
      anchorWatchObserver = null
    }
    observedAnchorWatchRoot = null
  }

  const watchTopbarAnchorAppearance = () => {
    if (!ObserverClass) return
    // 只有「可见锚点已就绪且控件不再缺失」才停观察；锚点存在但注入失败时继续等。
    if (findTopbarAnchor(doc) && !topbarControlMissing()) {
      stopAnchorWatch()
      return
    }
    const root = doc.getElementById?.('root')
    if (!root) return
    // #root 自身被替换时旧 observer 绑在死节点上：换根就重绑。
    if (anchorWatchObserver && observedAnchorWatchRoot === root) return
    stopAnchorWatch()
    observedAnchorWatchRoot = root
    anchorWatchObserver = new ObserverClass((records) => {
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node.nodeType !== 1) continue
          if (node.matches?.(TOPBAR_ANCHOR_APPEAR_SELECTOR) || node.querySelector?.(TOPBAR_ANCHOR_APPEAR_SELECTOR)) {
            // 隐藏 tabBar / topStrip 不算命中：只有「可见锚点 + 控件已恢复」才撤销观察。
            if (findTopbarAnchor(doc) && !topbarControlMissing()) stopAnchorWatch()
            scheduleSync()
            return
          }
        }
      }
    })
    anchorWatchObserver.observe(root, { childList: true, subtree: true })
  }

  /**
   * 观察目标绑稳定的 better-sidebar 宿主（tabBar 整体替换也能看到），注入目标
   * 仍走 findTopbarAnchor() 的 tabBar 叶子——两者是不同变量。宿主子树包含工作区
   * 内容，回调只在「外壳节点增删」时同步，避免正文流式渲染每帧重跑一次注入
   * （ensure 幂等，但几何读取代价高）。
   */
  const TOPBAR_CHROME_SELECTOR = '[data-sidebar-right-panel], [data-sidebar-right-session], [class*="tabBar"], [class*="topStrip"], [class*="logoRow"], [class*="toggleCluster"], [data-dsh-toggle-cluster], [data-omnimux-sidebar-toggle-topbar], [data-omnimux-topbar-new-session]'
  const isTopbarChromeMutation = (records) => {
    for (const record of records) {
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node.nodeType !== 1) continue
        if (node.matches?.(TOPBAR_CHROME_SELECTOR) || node.querySelector?.(TOPBAR_CHROME_SELECTOR)) return true
      }
      const target = record.target
      if (target && typeof target.closest === 'function' && target.closest('[class*="tabBar"], [class*="topStrip"], [class*="logoRow"]')) return true
    }
    return false
  }

  let observedCollapsedHost = null
  const bindCollapsedObserver = () => {
    if (!ObserverClass) return
    const host = collapsedHostNode(doc)
    if (!host || host === observedCollapsedHost) return
    if (collapsedObserver) {
      safeDom(() => collapsedObserver.disconnect())
      collapsedObserver = null
    }
    observedCollapsedHost = host
    collapsedObserver = new ObserverClass(() => {
      scheduleSync()
    })
    const isSlot = typeof host.matches === 'function' && host.matches('[data-slot="root"]')
    const subtree = Boolean(isSlot && !host.hasAttribute('data-sidebar-collapsed'))
    collapsedObserver.observe(host, {
      attributes: true,
      attributeFilter: ['data-sidebar-collapsed', 'data-rightbar-collapsed'],
      subtree,
    })
  }

  let observedAnchor = null
  const bindAnchorObserver = () => {
    if (!ObserverClass) return
    // 观察绑稳定的宿主：better-sidebar 整体子树、或 sidebar 列；tabBar / topStrip
    // 被整体替换时仍能收到信号并重注入。注入仍走 findTopbarAnchor() 的叶子，
    // 观察目标与注入目标分开。
    const leaf = findTopbarAnchor(doc)
    const anchor = doc.querySelector('[data-sidebar-right-session], [data-sidebar-right-panel]')
      || findSidebarColumn(doc)
      || (leaf && leaf.parentElement)
      || leaf
    if (!anchor || anchor === observedAnchor) return
    if (anchorObserver) {
      safeDom(() => anchorObserver.disconnect())
      anchorObserver = null
    }
    observedAnchor = anchor
    anchorObserver = new ObserverClass((records) => {
      if (isTopbarChromeMutation(records)) scheduleSync()
    })
    anchorObserver.observe(anchor, {
      childList: true,
      subtree: true,
    })
  }

  const bindDesktopObserver = () => {
    if (desktopObserver || !ObserverClass) return
    desktopObserver = new ObserverClass(() => {
      scheduleSync()
    })
    const rootFilter = [
      'data-dsh-desktop-mode',
      'data-dsh-desktop-platform',
      'data-platform',
      'data-fullscreen',
      'data-omnimux-nav-rail-active',
      'data-omnimux-nav-view',
    ]
    const bodyFilter = ['data-dsh-desktop-mode', 'data-dsh-desktop-platform']
    if (doc.documentElement) {
      desktopObserver.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: rootFilter,
        subtree: false,
      })
    }
    if (doc.body) {
      desktopObserver.observe(doc.body, {
        attributes: true,
        attributeFilter: bodyFilter,
        subtree: false,
      })
    }
  }

  let observedGuideBody = null
  let observedGuideRoot = null
  /**
   * First-run guides are portaled to `body` (or mounted inside `#root`) and
   * `#root[inert]` toggles with the same lifecycle. Observe only the two
   * concrete hosts and the root inert attribute: a full document subtree
   * observer would also see our own tabBar injections and re-arm itself.
   */
  const bindGuideObserver = () => {
    if (!ObserverClass) return
    const body = doc.body
    const root = doc.getElementById('root')
    if (guideObserver && observedGuideBody === body && observedGuideRoot === root) return
    if (guideObserver) {
      safeDom(() => guideObserver.disconnect())
      guideObserver = null
    }
    observedGuideBody = body
    observedGuideRoot = root
    const isSelfTopbarControl = (node) => Boolean(
      node?.nodeType === 1
      && (node.hasAttribute?.(SIDEBAR_TOGGLE_TOPBAR_ATTR) || node.hasAttribute?.(TOPBAR_NEW_SESSION_ATTR)),
    )
    guideObserver = new ObserverClass((records) => {
      const onlySelfMutations = records.length > 0 && records.every((record) => {
        if (record.type !== 'childList' || record.target !== body) return false
        const touched = [...record.addedNodes, ...record.removedNodes]
        return touched.length > 0 && touched.every(isSelfTopbarControl)
      })
      if (onlySelfMutations) return
      scheduleSync()
    })
    if (body) {
      guideObserver.observe(body, { childList: true, subtree: false })
    }
    if (root) {
      guideObserver.observe(root, {
        attributes: true,
        attributeFilter: ['inert'],
        childList: true,
        subtree: false,
      })
    }
  }

  let observedFrame = null
  /**
   * The shell rewrites its authored grid on every splitter frame. Without this
   * signal a collapsed-rail pin would freeze the drag itself: it holds the
   * workbench box constant, so no ResizeObserver fires and the derived width
   * would never follow the pointer (measured: zero writes during a whole drag).
   */
  const bindFrameObserver = () => {
    if (!ObserverClass) return
    const frame = readFrame(doc)
    if (!frame || frame === observedFrame) return
    if (frameObserver) {
      safeDom(() => frameObserver.disconnect())
      frameObserver = null
    }
    observedFrame = frame
    frameObserver = new ObserverClass(() => {
      scheduleSync()
    })
    frameObserver.observe(frame, {
      attributes: true,
      attributeFilter: ['style'],
      subtree: false,
    })
  }

  const rebindHostObservers = () => {
    bindCollapsedObserver()
    bindAnchorObserver()
    bindDesktopObserver()
    bindGuideObserver()
    bindFrameObserver()
  }

  rebindHostObservers()
  ensureObserveTargets()
  watchTopbarAnchorAppearance()
  armTopbarRetry()
  safeDom(() => {
    const win = doc.defaultView
    if (win?.addEventListener) {
      resizeListener = () => { syncGeometry() }
      win.addEventListener('resize', resizeListener)
    }
  })
  safeDom(() => {
    if (typeof doc.addEventListener === 'function') {
      tabTooltipListener = (event) => {
        const rawTarget = event?.target
        const target = rawTarget && typeof rawTarget.closest === 'function'
          ? rawTarget
          : rawTarget?.parentElement
        if (!target || typeof target.closest !== 'function') return
        const titleEl = target.closest('[data-dockkit-tab-title]')
          || target.closest('[data-dockkit-tab], [data-dockkit-float-title]')?.querySelector?.('[data-dockkit-tab-title]')
        if (titleEl) syncTabTitleTooltip(titleEl)
      }
      doc.addEventListener('mouseover', tabTooltipListener)
    }
  })

  return () => {
    // 先停自愈链与一次性观察，避免 teardown 后仍有排队中的 sync。
    cancelTopbarRetry()
    stopAnchorWatch()
    if (typeof pendingSchedule === 'function') {
      safeDom(() => pendingSchedule())
      pendingSchedule = null
    }
    if (collapsedObserver) {
      safeDom(() => collapsedObserver.disconnect())
      collapsedObserver = null
    }
    if (anchorObserver) {
      safeDom(() => anchorObserver.disconnect())
      anchorObserver = null
    }
    if (desktopObserver) {
      safeDom(() => desktopObserver.disconnect())
      desktopObserver = null
    }
    if (frameObserver) {
      safeDom(() => frameObserver.disconnect())
      frameObserver = null
    }
    if (guideObserver) {
      safeDom(() => guideObserver.disconnect())
      guideObserver = null
    }
    observedCollapsedHost = null
    observedAnchor = null
    observedFrame = null
    observedGuideBody = null
    observedGuideRoot = null
    if (widthObserver) {
      safeDom(() => widthObserver.disconnect())
      widthObserver = null
    }
    if (resizeListener) {
      safeDom(() => doc.defaultView?.removeEventListener?.('resize', resizeListener))
      resizeListener = null
    }
    if (tabTooltipListener) {
      safeDom(() => doc.removeEventListener?.('mouseover', tabTooltipListener))
      tabTooltipListener = null
    }
    setExplicitLeftCollapseIntent(null)
    setBusinessForcedLeftCollapse(false)
    const root = doc.documentElement
    if (root) {
      root.removeAttribute(SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR)
      root.removeAttribute(LEFT_COLLAPSED_HTML_ATTR)
      for (const k of [
        '--omnimux-topbar-toggle-left',
        '--omnimux-topbar-toggle-size',
        '--omnimux-topbar-toggle-gap',
        '--omnimux-topbar-toggle-top',
        '--omnimux-topbar-toggle-end',
        '--omnimux-tabbar-pad-left',
        '--omnimux-topbar-new-session-left',
      ]) {
        safeDom(() => root.style.removeProperty(k))
      }
    }
    for (const bar of doc.querySelectorAll('[data-sidebar-right-panel] [class*="tabBar"]:not([class*="Plus"]), [data-sidebar-right-session] [class*="tabBar"]:not([class*="Plus"])')) {
      bar.style.removeProperty('--omnimux-tabbar-pad-right')
    }
    const injected = doc.querySelector?.(`[${SIDEBAR_TOGGLE_TOPBAR_ATTR}="1"]`)
    if (injected instanceof HTMLElement) {
      safeDom(() => injected.remove())
    }
    const newSession = doc.querySelector?.(`[${TOPBAR_NEW_SESSION_ATTR}="1"]`)
    if (newSession instanceof HTMLElement) {
      safeDom(() => newSession.remove())
    }
    const rightExpand = doc.querySelector?.(`[${TOPBAR_RIGHT_EXPAND_ATTR}="1"]`)
    if (rightExpand instanceof HTMLElement) {
      safeDom(() => rightExpand.remove())
    }
    const official = doc.querySelector?.(`[${SIDEBAR_ORIGINAL_TOGGLE_ATTR}="1"]`)
    if (official instanceof HTMLElement) {
      official.removeAttribute(SIDEBAR_ORIGINAL_TOGGLE_ATTR)
      safeDom(() => official.style.removeProperty('display'))
    }
  }
}
