/**
 * 固定最左侧 52px 图标导航轨与「首页 = Agent 会话工作区」联动控制器。
 *
 * 设计约束（specs/left-nav-rail.spec.md D1–D9）：
 *   1. 最左 52px 固定轨全生命周期常驻（引导页除外），上区 6 项固定为
 *      「首页 → 项目 → 技能/专家 → 资产库 → 灵感社区 → 更多」，数量恒定不变；
 *   2. 下区固定承载「应用更新（带红点）→ 远程控制 → 账号设置」，并清空首页次级会话栏底部；
 *   3. 仅「首页（含对话 + 右栏分屏）」展示次级 Agent 会话栏，切换至任何非首页业务页
 *      （项目 / 技能专家 / 资产库 / 灵感社区 / 更多子页 / 官方插件或自动化面板）时
 *      自动收起次级会话栏并隐藏顶栏折叠钮；
 *   4. 点击固定轨「首页」严格幂等：退出全屏业务页/全局面板并强制展开会话栏（已在首页时不误触收起）；
 *   5. 全量样式消费白名单 `--dsw-*` / `--omnimux-motion-*` 令牌并配对 Legacy / Next 双壳选择器。
 */

import {
  ALPHA_DESCRIPTION,
  activateExploreItem,
  activatePinnedEntry,
  isAlphaEntry,
  resolveExploreMenuItems,
  subscribeExploreItems,
} from './sidebar-coordinator.js'
import {
  EXPLORE_MORE_PIN_CSS,
  PIN_FILL_ICON_SVG,
  PIN_OUTLINE_ICON_SVG,
  parsePanelPinId,
  readPinnedMoreIds,
  resolveOfficialPanelMeta,
  setPinnedMoreItem,
  subscribePinnedMoreItems,
  togglePinnedMoreItem,
} from './nav-rail-pins.js'
import { MORE_MENU_SELECTOR } from './sidebar-panel-chrome.js'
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
import { subscribeWorkbench } from './workbench/event-bus.js'
import {
  currentSessionId,
  getWorkbenchLayout,
  getWorkbenchPluginNavigation,
  hostDocument,
  hostWindow,
} from './workbench/host-adapter.js'
import {
  HOME_SCOPED_MAIN_PANELS,
  readFreshRailActivation,
  requestRailActivationSync,
  resolveFixedRailState,
} from './workbench/sidebar-activation.js'
import {
  releaseCurrentProductStage,
  withForcedWorkbenchFocus,
} from './workbench/sidebar-controller.js'

export const NAV_RAIL_ID = 'omnimux-nav-rail'
export const NAV_RAIL_STYLE_ID = 'omnimux-nav-rail-styles'
export const NAV_RAIL_ACTIVE_ATTR = 'data-omnimux-nav-rail-active'
export const NAV_RAIL_VIEW_ATTR = 'data-omnimux-nav-view'
export const NAV_RAIL_WIDTH_VAR = '--omnimux-nav-rail-width'
export const NAV_RAIL_WIDTH_PX = 52
export const NAV_RAIL_MORE_FALLBACK_ID = 'omnimux-nav-rail-more-menu'
export const NAV_RAIL_PIN_CONTEXT_MENU_ID = 'omnimux-nav-rail-pin-context-menu'

const OFFICIAL_PANEL_IDS = Object.freeze(['plugins', 'schedules'])
const DESKTOP_SETTINGS_TAB_RE = /^(桌面设置|Desktop settings)$/u
const REMOTE_CONTROL_BUNDLE_NAME = '@agents-anywhere/dsh-bridge-next'
const REMOTE_CONTROL_BUTTON_SELECTOR = [
  `[data-slot="sidebar.footer.action"] [data-plugin="${REMOTE_CONTROL_BUNDLE_NAME}"] button[aria-haspopup="dialog"]`,
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="远程控制"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Remote Control"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Mobile connection"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="手机连接"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Agents Anywhere"]',
].join(', ')

const UPDATE_PILL_SELECTOR = 'button[data-next-update-pill]'

/** 固定轨上区一级入口定义（顺序与数量严格锁定，绝不动态增减）。 */
export const NAV_RAIL_TOP_ITEMS = Object.freeze([
  Object.freeze({
    id: 'home',
    label: '首页',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8.2 9 2.8l6.5 5.4"/><path d="M4.2 7.2V15h3.5v-4.2h2.6V15h3.5V7.2"/></svg>',
  }),
  Object.freeze({
    id: 'projects',
    label: '项目',
    entryId: 'omnimux-workflow-entry',
    tabId: 'omnimux-workflow:library',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.2a1.7 1.7 0 0 1 1.7-1.7h3.1l1.5 1.7h5a1.7 1.7 0 0 1 1.7 1.7v6.4a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7V5.2Z"/></svg>',
  }),
  Object.freeze({
    id: 'market',
    label: '技能/专家',
    entryId: 'omnimux-market-entry',
    tabId: 'omnimux-market:plaza',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1.4"/><rect x="10" y="2.5" width="5.5" height="5.5" rx="1.4"/><rect x="2.5" y="10" width="5.5" height="5.5" rx="1.4"/><rect x="10" y="10" width="5.5" height="5.5" rx="1.4"/></svg>',
  }),
  Object.freeze({
    id: 'assets',
    label: '资产库',
    entryId: 'omnimux-assets-entry',
    tabId: 'omnimux-assets:library',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 14.5h8a3 3 0 0 0 .5-5.95 4.3 4.3 0 0 0-8.4-.7A3.4 3.4 0 0 0 5.2 14.5Z"/></svg>',
  }),
  Object.freeze({
    id: 'inspiration',
    label: '灵感社区',
    entryId: 'omnimux-inspiration-entry',
    tabId: 'omnimux-inspiration:library',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="2.5" width="8.5" height="13" rx="1.8"/><path d="m14.8 5.2-3.3 1.4v4.8l3.3 1.4V5.2Z"/></svg>',
  }),
  Object.freeze({
    id: 'more',
    label: '更多',
    hasPopup: 'menu',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.4"/><circle cx="9" cy="9" r="1.4"/><circle cx="14" cy="9" r="1.4"/></svg>',
  }),
])

/** 固定轨下区全局系统入口定义。 */
export const NAV_RAIL_BOTTOM_ITEMS = Object.freeze([
  Object.freeze({
    id: 'updates',
    label: '应用更新',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3.2v7.8"/><path d="m5.8 8.2 3.2 3.2 3.2-3.2"/><path d="M3.5 14.2h11"/></svg>',
  }),
  Object.freeze({
    id: 'remote-control',
    label: '远程控制',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="2.4" width="8" height="13.2" rx="2"/><circle cx="9" cy="12.6" r="0.8" fill="currentColor" stroke="none"/></svg>',
  }),
  Object.freeze({
    id: 'settings',
    label: '账号设置',
    iconSvg: '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="6.2" r="2.7"/><path d="M3.6 14.8a5.4 5.4 0 0 1 10.8 0"/><circle cx="13.8" cy="12.6" r="1.5" fill="none"/></svg>',
  }),
])

/** 白名单令牌 CSS：严格避免裸色值、transition: all，并与 Next/Legacy 双壳配对。 */
export const NAV_RAIL_CSS = `
html[${NAV_RAIL_ACTIVE_ATTR}="1"] #root:not(:has([role="dialog"][aria-modal="true"]:not([data-shortcut-modal="sidebar"]))) {
  margin-left: var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) !important;
  width: calc(100vw - var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px)) !important;
  left: auto !important;
  right: auto !important;
  z-index: auto !important;
  box-sizing: border-box !important;
}

#${NAV_RAIL_ID}[data-omnimux-nav-rail="1"] {
  --omnimux-nav-rail-pad-top: 12px;
  --omnimux-nav-rail-pad-bottom: 12px;
  position: fixed;
  top: 0;
  bottom: 0;
  left: 0;
  width: var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px);
  z-index: 250;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--omnimux-nav-rail-pad-top) 0 var(--omnimux-nav-rail-pad-bottom);
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1));
  border-right: none;
  color: var(--dsw-alias-label-secondary);
  user-select: none;
  overflow: visible;
}

/* The rail's flex layout overrides the browser's default [hidden] style. */
#${NAV_RAIL_ID}[data-omnimux-nav-rail="1"][hidden] {
  display: none;
}

#${NAV_RAIL_ID}[data-omnimux-nav-rail="1"]::after {
  content: "";
  position: absolute;
  top: var(--omnimux-nav-rail-pad-top);
  bottom: var(--omnimux-nav-rail-pad-bottom);
  right: 0;
  width: 0;
  border-right: 0.5px solid var(--dsw-alias-border-l2-darkmode-thin, var(--dsw-alias-border-l1));
  pointer-events: none;
}

/* macOS 窗口顶部留出 48px 红绿灯安全区（含窗口拖拽区域，按钮本身豁免拖拽） */
html[data-platform="darwin"]:not([data-fullscreen]) #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"],
html:not([data-fullscreen]) body[data-dsh-desktop-platform="darwin"][data-dsh-desktop-mode] #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"] {
  --omnimux-nav-rail-pad-top: 52px;
}

html[data-platform="darwin"]:not([data-fullscreen]) #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"]::before,
html:not([data-fullscreen]) body[data-dsh-desktop-platform="darwin"][data-dsh-desktop-mode] #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"]::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 48px;
  -webkit-app-region: drag;
  pointer-events: auto;
}

/* macOS 桌面端统一左侧视觉表面：以宿主 data-next-material 为单一真源，清除 .sidebarCol 蓝紫 wash 渐变，
   让 52px 导航轨与工作区侧边栏共享同一连续中性底色，消除红绿灯下方颜色断层；[data-sidebar-drawer] 维持实底浮层。 */
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) [class*="frame"]:not([data-sidebar-drawer]) [class*="sidebarCol"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) .dshDesktopFrame:not([data-sidebar-drawer]) [class*="sidebarCol"] {
  background: color-mix(in srgb, var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1)) 82%, transparent);
}

html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"][data-next-material="off"] #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"][data-next-material="off"] [class*="frame"]:not([data-sidebar-drawer]) [class*="sidebarCol"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"][data-next-material="off"] .dshDesktopFrame:not([data-sidebar-drawer]) [class*="sidebarCol"] {
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1));
}

@media (prefers-reduced-transparency: reduce) {
  html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) #${NAV_RAIL_ID}[data-omnimux-nav-rail="1"],
  html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) [class*="frame"]:not([data-sidebar-drawer]) [class*="sidebarCol"],
  html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-platform="darwin"]:not([data-next-material="off"]) .dshDesktopFrame:not([data-sidebar-drawer]) [class*="sidebarCol"] {
    background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1));
  }
}

.omnimux-nav-rail-group {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.omnimux-nav-rail-pinned-section {
  flex: 0 1 auto;
  min-height: 0;
  width: 100%;
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: hidden;
}

.omnimux-nav-rail-pinned-section[hidden] {
  display: none !important;
}

.omnimux-nav-rail-pinned-list {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  padding: 2px 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  overflow-y: auto;
  scrollbar-width: none;
}

.omnimux-nav-rail-pinned-list::-webkit-scrollbar {
  display: none;
}

.omnimux-nav-rail-pinned-list .omnimux-nav-rail-btn {
  flex: none;
}

.omnimux-nav-rail-bottom {
  flex: none;
  margin-top: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding-top: 6px;
}

.omnimux-nav-rail-divider {
  width: 24px;
  height: 0;
  box-sizing: content-box;
  margin: 4px 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2-darkmode-thin, var(--dsw-alias-border-l1));
}

.omnimux-nav-rail-btn {
  position: relative;
  appearance: none;
  box-sizing: border-box;
  width: 36px;
  height: 36px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-nav-rail-btn[hidden] {
  display: none !important;
}

.omnimux-nav-rail-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.omnimux-nav-rail-btn:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}

.omnimux-nav-rail-btn[data-active="true"],
.omnimux-nav-rail-btn[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
}

.omnimux-nav-rail-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-label-primary));
  outline-offset: 2px;
}

.omnimux-nav-rail-btn svg {
  display: block;
  width: 18px;
  height: 18px;
  pointer-events: none;
}

.omnimux-nav-rail-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-warn-primary);
  box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base));
  opacity: 0;
  transform: scale(0.5);
  pointer-events: none;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-nav-rail-btn[data-has-update="true"] .omnimux-nav-rail-dot {
  opacity: 1;
  transform: scale(1);
}

.omnimux-nav-rail-tooltip {
  position: fixed;
  left: calc(var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) + 8px);
  z-index: 1200;
  pointer-events: none;
  padding: 5px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-tooltip-bg, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-tooltip-label, var(--dsw-alias-label-primary));
  box-shadow: var(--dsw-shadow-lv2);
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
  opacity: 0;
  transform: translateX(-4px);
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

.omnimux-nav-rail-tooltip[data-visible="true"] {
  opacity: 1;
  transform: translateX(0);
}

@media (prefers-reduced-motion: reduce) {
  .omnimux-nav-rail-btn,
  .omnimux-nav-rail-dot,
  .omnimux-nav-rail-tooltip {
    transition: none !important;
  }
}

/* 隐藏次级会话栏内的官方 nav.panelList 与底部 footArea（保留挂载供命令代理触发与模态弹出） */
html[${NAV_RAIL_ACTIVE_ATTR}="1"] :is(.dshDesktopSidebarSurface, [data-pane="sidebar"], [class*="sidebarCol"]) nav[class*="panelList"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"] :is(.dshDesktopSidebarSurface, [data-pane="sidebar"], [class*="sidebarCol"]) [class*="footArea"]:not(:has([role="dialog"][aria-modal="true"])) {
  display: none !important;
}

/* 确保产品舞台与工作区内容不受次级栏折叠缝隙影响（挂载双分栏时交由 projects-collapse 管理 4 行网格） */
html[${NAV_RAIL_ACTIVE_ATTR}="1"] :is(.dshDesktopSidebarSurface, [data-pane="sidebar"], [class*="sidebarCol"]) [class*="scrollArea"]:not(:has(.omx-sidebar-split)) {
  grid-template-rows: max-content !important;
}

/* 非首页全屏业务页：隐藏顶栏会话栏折叠钮与新对话钮，主区占满 100vw - 52px */
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"] [data-omnimux-sidebar-toggle-topbar="1"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"] [data-omnimux-topbar-new-session="1"] {
  display: none !important;
  pointer-events: none !important;
}

/* 非首页业务页与折叠态下彻底归零次级会话栏，排除展开态窄屏抽屉 */
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"] [class*="frame"]:not([data-sidebar-drawer]) [class*="sidebarCol"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"] .dshDesktopFrame:not([data-sidebar-drawer]) .dshDesktopSidebarSurface,
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${LEFT_COLLAPSED_HTML_ATTR}] [class*="frame"]:not([data-sidebar-drawer]) [class*="sidebarCol"],
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${LEFT_COLLAPSED_HTML_ATTR}] .dshDesktopFrame:not([data-sidebar-drawer]) .dshDesktopSidebarSurface {
  width: 0 !important;
  min-width: 0 !important;
  max-width: 0 !important;
  overflow: hidden !important;
  border: none !important;
  padding: 0 !important;
  display: none !important;
}
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"]:not([data-omnimux-conversation-collapsed]) [class*="frame"]:not([data-sidebar-drawer]),
html[${NAV_RAIL_ACTIVE_ATTR}="1"][${NAV_RAIL_VIEW_ATTR}="business"]:not([data-omnimux-conversation-collapsed]) .dshDesktopFrame:not([data-sidebar-drawer]) {
  grid-template-columns: 0px minmax(0px, 1fr) 0px !important;
}

/* 对话收起且次级会话栏收起时，右侧未标注模式的旧版面板扣除 52px 固定轨宽度 */
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-omnimux-conversation-collapsed][${LEFT_COLLAPSED_HTML_ATTR}] .dshDesktopRightbarSurface [class*="_panel"]:not([data-sidebar-right-panel]):not([class*="bottom"]):not([class*="Hidden"]),
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-omnimux-conversation-collapsed][${LEFT_COLLAPSED_HTML_ATTR}] [data-rightbar-col] > [class*="_panel"]:not([data-sidebar-right-panel]):not([class*="bottom"]):not([class*="Hidden"]),
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-omnimux-conversation-collapsed][${LEFT_COLLAPSED_HTML_ATTR}] [class*="rightbarCol"] > [class*="_panel"]:not([data-sidebar-right-panel]):not([class*="bottom"]):not([class*="Hidden"]),
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-omnimux-conversation-collapsed][${LEFT_COLLAPSED_HTML_ATTR}] [data-rightbar-col] [data-dsh-panel-host] > [class*="_panel"]:not([data-sidebar-right-panel]):not([class*="bottom"]):not([class*="Hidden"]),
html[${NAV_RAIL_ACTIVE_ATTR}="1"][data-omnimux-conversation-collapsed][${LEFT_COLLAPSED_HTML_ATTR}] [class*="rightbarCol"] [data-dsh-panel-host] > [class*="_panel"]:not([data-sidebar-right-panel]):not([class*="bottom"]):not([class*="Hidden"]) {
  width: calc(100vw - var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px)) !important;
}

/* 降级版「更多」弹出菜单（老宿主未挂载官方 sidebar.panellist.actions 时使用，实体不透明底） */
#${NAV_RAIL_MORE_FALLBACK_ID} {
  position: fixed;
  left: calc(var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) + 8px);
  z-index: 1100;
  min-width: 224px;
  max-width: calc(100vw - var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) - 20px);
  max-height: calc(100vh - 24px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 6px;
  border-radius: var(--dsw-radius-md, 12px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row {
  position: relative;
  display: flex;
  align-items: center;
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-item {
  width: 100%;
  appearance: none;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: inherit;
  min-height: 32px;
  padding: 6px 34px 6px 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row:hover .omnimux-nav-rail-more-item,
#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-item[aria-current="page"] {
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 500;
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-pin-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  appearance: none;
  box-sizing: border-box;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row:hover .omnimux-nav-rail-more-pin-btn,
#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row:focus-within .omnimux-nav-rail-more-pin-btn,
#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row[data-pinned="true"] .omnimux-nav-rail-more-pin-btn {
  opacity: 1;
  pointer-events: auto;
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-row[data-pinned="true"] .omnimux-nav-rail-more-pin-btn {
  color: var(--dsw-alias-label-secondary);
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-pin-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

#${NAV_RAIL_PIN_CONTEXT_MENU_ID} {
  position: fixed;
  left: calc(var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) + 8px);
  z-index: 1150;
  min-width: 140px;
  box-sizing: border-box;
  padding: 4px;
  border-radius: var(--dsw-radius-sm, 10px);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv2);
  display: flex;
  flex-direction: column;
}

#${NAV_RAIL_PIN_CONTEXT_MENU_ID} .omnimux-nav-rail-pin-context-item {
  appearance: none;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: inherit;
  min-height: 32px;
  padding: 6px 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

#${NAV_RAIL_PIN_CONTEXT_MENU_ID} .omnimux-nav-rail-pin-context-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

${EXPLORE_MORE_PIN_CSS}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--dsw-alias-border-l2);
}

#${NAV_RAIL_MORE_FALLBACK_ID} .omnimux-nav-rail-more-alpha {
  margin-left: auto;
  padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 4px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}

/* 账号设置 Launcher 菜单：锚点位于已隐藏的 .footArea 内，弹出后重锚到固定轨设置按钮右侧 */
html[${NAV_RAIL_ACTIVE_ATTR}="1"] [role="menu"][data-omnimux-rail-anchored="settings"] {
  position: fixed !important;
  position-anchor: none !important;
  left: calc(var(${NAV_RAIL_WIDTH_VAR}, ${NAV_RAIL_WIDTH_PX}px) + 8px) !important;
  bottom: 12px !important;
  top: auto !important;
  right: auto !important;
  translate: none !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  --dsw-menu-surface-fill: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  --dsw-menu-backdrop-filter: none;
  box-shadow: var(--dsw-shadow-lv2) !important;
  z-index: 1100 !important;
}
`

function resolveDoc(doc) {
  return doc || hostDocument()
}

/**
 * 判断当前是否处于首启引导态：仅存在显式引导标记，或 #root[inert] 且尚未挂载工作区与模态框时隐藏固定轨。
 * Agents Anywhere（远程控制）与设置弹窗等业务模态也会标记 #root[inert]，不得误判为引导。
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isNavRailOnboardingActive(doc) {
  if (!doc) return false
  try {
    if (doc.querySelector?.('[data-omnimux-runtime-guide], [data-omnimux-native-runtime], [data-desktop-onboarding-surface]')) {
      return true
    }
    const rootEl = typeof doc.getElementById === 'function' ? doc.getElementById('root') : null
    const rootInert = Boolean(
      rootEl && (rootEl.inert === true || (typeof rootEl.hasAttribute === 'function' && rootEl.hasAttribute('inert'))),
    )
    if (!rootInert) return false
    if (doc.querySelector?.('[role="dialog"], [data-shortcut-modal]')) return false
    if (doc.querySelector?.('[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface')) return false
    return true
  } catch (error) {
    console.debug('[omnimux-nav-rail] onboarding check failed', error)
    return false
  }
}

function readOfficialGlobalPanelId(doc) {
  try {
    const layout = getWorkbenchLayout()
    if (typeof layout?.panelInfo?.getSnapshot === 'function') {
      const info = layout.panelInfo.getSnapshot()
      if (info && typeof info === 'object' && 'activePanelId' in info) {
        const panelId = typeof info.activePanelId === 'string' ? info.activePanelId.trim() : ''
        return panelId && panelId !== 'conversation' && !HOME_SCOPED_MAIN_PANELS.has(panelId) ? panelId : null
      }
    }
    const snap = layout?.getSnapshot?.()
    if (typeof snap?.activePanel === 'string' && OFFICIAL_PANEL_IDS.includes(snap.activePanel)) {
      return snap.activePanel
    }
    if (typeof snap?.panelId === 'string' && OFFICIAL_PANEL_IDS.includes(snap.panelId)) {
      return snap.panelId
    }
    if (typeof snap?.mainPanel === 'string' && OFFICIAL_PANEL_IDS.includes(snap.mainPanel)) {
      return snap.mainPanel
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] read layout snapshot for activePanel failed', error)
  }
  try {
    const activePanelEl = doc?.querySelector?.('[data-global-panel]:not([hidden])')
    const attrPanel = activePanelEl?.getAttribute?.('data-global-panel')
    const attrPanelId = activePanelEl?.getAttribute?.('data-panel-id')
    if (
      (typeof attrPanel === 'string' && HOME_SCOPED_MAIN_PANELS.has(attrPanel.trim()))
      || (typeof attrPanelId === 'string' && HOME_SCOPED_MAIN_PANELS.has(attrPanelId.trim()))
    ) {
      return null
    }
    if (typeof attrPanel === 'string' && OFFICIAL_PANEL_IDS.includes(attrPanel)) {
      return attrPanel
    }
    const activeRow = doc?.querySelector?.(
      '[class*="panelList"] [class*="panelEntryActive"] [class*="panelRow"], [class*="panelList"] [class*="panelRow"][class*="panelActive"]',
    )
    if (activeRow) {
      const entryHost = activeRow.closest?.('[data-entry], [data-panel-id]')
      const entryId = entryHost?.getAttribute?.('data-entry') || entryHost?.getAttribute?.('data-panel-id')
      if (typeof entryId === 'string' && HOME_SCOPED_MAIN_PANELS.has(entryId.trim())) {
        return null
      }
      if (typeof entryId === 'string' && OFFICIAL_PANEL_IDS.includes(entryId)) {
        return entryId
      }
      const label = String(activeRow.getAttribute?.('aria-label') || activeRow.textContent || '').trim()
      if (/^(插件|Plugins)$/i.test(label)) return 'plugins'
      if (/^(自动化任务|自动化|Schedules|Automations)$/i.test(label)) return 'schedules'
    }
    if (activePanelEl && attrPanel !== 'false') {
      return 'global-panel'
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] read DOM official panel state failed', error)
  }
  return null
}

function resolvePinnedRailEntries(doc, exploreItems = resolveExploreMenuItems()) {
  const pinnedIds = readPinnedMoreIds()
  if (pinnedIds.length === 0) return []
  const layout = getWorkbenchLayout()
  const hasSelectPanel = typeof layout?.selectPanel === 'function'
  const hasPanelList = Boolean(doc?.querySelector?.('nav[class*="panelList"]'))
  const byId = new Map()
  for (const item of exploreItems) {
    if (item?.id) byId.set(item.id, item)
  }
  const resolved = []
  for (const pinId of pinnedIds) {
    const panelId = parsePanelPinId(pinId)
    if (panelId) {
      if (!OFFICIAL_PANEL_IDS.includes(panelId)) continue
      const meta = resolveOfficialPanelMeta(panelId, doc)
      if (!meta.remembered && !meta.inDom && !hasPanelList && !hasSelectPanel) continue
      resolved.push({ pinId, kind: 'panel', panelId, label: meta.label, iconSvg: meta.iconSvg })
      continue
    }
    const item = byId.get(pinId)
    if (!item) continue
    resolved.push({ pinId, kind: 'explore', item, label: item.label, iconSvg: item.iconSvg || '' })
  }
  return resolved
}

function findOfficialPanelTrigger(doc, panelId) {
  if (!doc?.querySelector) return null
  const byData = doc.querySelector(
    `nav[class*="panelList"] [data-entry="${panelId}"] [class*="panelRow"], nav[class*="panelList"] [data-panel-id="${panelId}"] [class*="panelRow"]`,
  )
  if (byData) return byData
  const rows = doc.querySelectorAll?.('nav[class*="panelList"] [class*="panelRow"]:not([aria-haspopup="menu"])') || []
  const labelRe = panelId === 'schedules'
    ? /^(自动化任务|自动化|Schedules|Automations)$/i
    : /^(插件|Plugins)$/i
  for (const row of rows) {
    const text = String(row.getAttribute?.('aria-label') || row.textContent || '').trim()
    if (labelRe.test(text)) return row
  }
  return null
}

function activatePinnedShortcut(doc, entry) {
  if (!entry) return false
  if (entry.kind === 'panel') {
    try {
      const layout = getWorkbenchLayout()
      if (typeof layout?.selectPanel === 'function') {
        layout.selectPanel(entry.panelId)
        return true
      }
    } catch (error) {
      console.debug('[omnimux-nav-rail] selectPanel on pinned shortcut failed', error)
    }
    const row = findOfficialPanelTrigger(doc, entry.panelId)
    if (row) {
      triggerClick(row)
      return true
    }
    return false
  }
  return withForcedWorkbenchFocus('gui', () => {
    activateExploreItem(entry.item)
    return true
  })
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

const HOME_EXIT_TRANSITION_MS = 400
const homeExitTransitions = new WeakMap()
const homeExitSyncHandlers = new WeakMap()

function clearHomeExitTransition(doc) {
  const transition = homeExitTransitions.get(doc)
  if (!transition) return
  homeExitTransitions.delete(doc)
  if (transition.timer !== undefined) clearTimeout(transition.timer)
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

function isSettingsTrigger(button) {
  // Narrow layouts render the same sidebar settings slots inside a navigation dialog.
  return button && !button.closest('[role="dialog"]:not([data-shortcut-modal="sidebar"])')
}

function findDirectSettingsTrigger(doc) {
  for (const slot of doc.querySelectorAll('[data-slot="settings.trigger"]')) {
    const button = slot.closest('button')
    if (isSettingsTrigger(button)) return button
  }
  return Array.from(doc.querySelectorAll('[data-slot="sidebar.settings"] button'))
    .find((button) => isSettingsTrigger(button) && !button.closest('[data-slot="settings.launcher"]')) ?? null
}

function findSettingsLauncherTrigger(doc) {
  return Array.from(doc.querySelectorAll('[data-slot="settings.launcher"] button'))
    .find(isSettingsTrigger) ?? null
}

function findAccountMenuElement(doc) {
  const menus = doc?.querySelectorAll?.('[role="menu"]') || []
  for (const menu of menus) {
    if (menu.id === NAV_RAIL_MORE_FALLBACK_ID || menu.id === NAV_RAIL_PIN_CONTEXT_MENU_ID) continue
    if (menu.closest?.(`#${NAV_RAIL_MORE_FALLBACK_ID}`) || menu.closest?.(`#${NAV_RAIL_PIN_CONTEXT_MENU_ID}`)) continue
    if (menu.matches?.(MORE_MENU_SELECTOR) || menu.closest?.(MORE_MENU_SELECTOR)) continue
    return menu
  }
  return null
}

function findRemoteControlTrigger(doc) {
  const candidates = doc?.querySelectorAll?.(REMOTE_CONTROL_BUTTON_SELECTOR) || []
  for (const btn of candidates) {
    if (isSettingsTrigger(btn)) return btn
  }
  const byPlugin = doc?.querySelectorAll?.(
    `[data-slot="sidebar.footer.action"] [data-plugin="${REMOTE_CONTROL_BUNDLE_NAME}"] button`,
  ) || []
  for (const btn of byPlugin) {
    if (isSettingsTrigger(btn)) return btn
  }
  return Array.from(doc?.querySelectorAll?.('[data-slot="sidebar.footer.action"] button') || [])
    .find((btn) => isSettingsTrigger(btn) && /远程控制|Remote Control|Mobile connection|手机连接|Agents Anywhere/i.test(
      `${btn.getAttribute?.('aria-label') || ''} ${btn.textContent || ''}`,
    ))
    || null
}

function findOfficialMoreTrigger(doc) {
  const candidates = doc?.querySelectorAll?.('[class*="panelList"] [class*="moreAnchor"] button[aria-haspopup="menu"], [class*="moreAnchor"] button[aria-haspopup="menu"]') || []
  for (const el of candidates) {
    if (!el.closest?.(`#${NAV_RAIL_ID}`)) return el
  }
  return null
}

function selectDesktopUpdatesSettingsTab(doc) {
  const dialog = doc.querySelector('[data-shortcut-modal="settings"]')
  if (!dialog) return false
  const desktopBtn = Array.from(dialog.querySelectorAll('nav button'))
    .find((btn) => DESKTOP_SETTINGS_TAB_RE.test(String(btn.textContent || '').trim()))
  if (desktopBtn) {
    triggerClick(desktopBtn)
    return true
  }
  return false
}

function ensureNavRailStyles(doc) {
  if (!doc?.head) return null
  let style = doc.getElementById(NAV_RAIL_STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = NAV_RAIL_STYLE_ID
    style.textContent = NAV_RAIL_CSS
    doc.head.append(style)
  } else if (style.textContent !== NAV_RAIL_CSS) {
    style.textContent = NAV_RAIL_CSS
  }
  return style
}

/**
 * 安装固定 52px 左侧导航轨并接管双栏状态联动。
 * @param {Document} [doc]
 * @returns {() => void} 卸载清理函数
 */
export function installNavRail(doc = resolveDoc()) {
  if (!doc?.documentElement || !doc?.body) return () => {}
  const root = doc.documentElement
  const win = doc.defaultView || hostWindow()

  ensureNavRailStyles(doc)

  let rail = doc.getElementById(NAV_RAIL_ID)
  if (!rail) {
    rail = doc.createElement('aside')
    rail.id = NAV_RAIL_ID
    rail.setAttribute('data-omnimux-nav-rail', '1')
    rail.setAttribute('aria-label', '主导航')

    const topGroup = doc.createElement('div')
    topGroup.className = 'omnimux-nav-rail-group'
    for (const item of NAV_RAIL_TOP_ITEMS) {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = 'omnimux-nav-rail-btn'
      btn.setAttribute('data-omnimux-rail-item', item.id)
      btn.setAttribute('data-tooltip', item.label)
      btn.setAttribute('aria-label', item.label)
      if (item.hasPopup) {
        btn.setAttribute('aria-haspopup', item.hasPopup)
        btn.setAttribute('aria-expanded', 'false')
      }
      btn.innerHTML = item.iconSvg
      topGroup.append(btn)
    }

    const pinnedSection = doc.createElement('div')
    pinnedSection.className = 'omnimux-nav-rail-pinned-section'
    pinnedSection.setAttribute('data-omnimux-rail-pinned-section', '1')
    pinnedSection.hidden = true

    const pinnedDivider = doc.createElement('div')
    pinnedDivider.className = 'omnimux-nav-rail-divider'
    pinnedDivider.setAttribute('aria-hidden', 'true')

    const pinnedList = doc.createElement('div')
    pinnedList.className = 'omnimux-nav-rail-pinned-list'
    pinnedList.setAttribute('role', 'group')
    pinnedList.setAttribute('aria-label', '已固定快捷入口')
    pinnedSection.append(pinnedDivider, pinnedList)

    const bottomGroup = doc.createElement('div')
    bottomGroup.className = 'omnimux-nav-rail-bottom'
    const divider = doc.createElement('div')
    divider.className = 'omnimux-nav-rail-divider'
    divider.setAttribute('aria-hidden', 'true')
    bottomGroup.append(divider)

    for (const item of NAV_RAIL_BOTTOM_ITEMS) {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = 'omnimux-nav-rail-btn'
      btn.setAttribute('data-omnimux-rail-item', item.id)
      btn.setAttribute('data-tooltip', item.label)
      btn.setAttribute('aria-label', item.label)
      if (item.id === 'updates') {
        btn.hidden = true
        btn.setAttribute('data-has-update', 'false')
      }
      btn.innerHTML = item.id === 'updates'
        ? `${item.iconSvg}<span class="omnimux-nav-rail-dot" aria-hidden="true"></span>`
        : item.iconSvg
      bottomGroup.append(btn)
    }

    rail.append(topGroup, pinnedSection, bottomGroup)
    doc.body.prepend(rail)
  }

  const pinnedSection = rail.querySelector('[data-omnimux-rail-pinned-section="1"]')
  const pinnedList = rail.querySelector('.omnimux-nav-rail-pinned-list')
  let renderedPinnedEntries = []
  let renderedPinnedSignature = ''

  let tooltip = doc.querySelector('.omnimux-nav-rail-tooltip')
  if (!tooltip) {
    tooltip = doc.createElement('div')
    tooltip.className = 'omnimux-nav-rail-tooltip'
    tooltip.setAttribute('role', 'tooltip')
    tooltip.setAttribute('aria-hidden', 'true')
    tooltip.setAttribute('data-visible', 'false')
    doc.body.append(tooltip)
  }

  let fallbackMenu = null
  let fallbackMenuCleanup = null
  let pinContextMenu = null
  let pinContextCleanup = null
  let updatesWaitCleanup = null
  let settingsAnchorCleanup = null
  let wasMoreMenuOpenOnPointerDown = false
  let wasSettingsMenuOpenOnPointerDown = false
  let prevView = null
  let activeTooltipBtn = null
  let observedFooter = null
  let bindFooterObserver = null

  const closePinContextMenu = () => {
    pinContextCleanup?.()
    pinContextCleanup = null
    pinContextMenu?.remove()
    pinContextMenu = null
  }

  const openPinContextMenu = (anchorBtn, pinId) => {
    closePinContextMenu()
    closeFallbackMoreMenu()
    const menu = doc.createElement('div')
    menu.id = NAV_RAIL_PIN_CONTEXT_MENU_ID
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '快捷入口操作')

    const unpinBtn = doc.createElement('button')
    unpinBtn.type = 'button'
    unpinBtn.className = 'omnimux-nav-rail-pin-context-item'
    unpinBtn.setAttribute('role', 'menuitem')
    const iconSpan = doc.createElement('span')
    iconSpan.setAttribute('aria-hidden', 'true')
    iconSpan.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;'
    iconSpan.innerHTML = PIN_OUTLINE_ICON_SVG
    const labelSpan = doc.createElement('span')
    labelSpan.textContent = '取消固定'
    unpinBtn.append(iconSpan, labelSpan)
    unpinBtn.addEventListener('click', () => {
      closePinContextMenu()
      setPinnedMoreItem(pinId, false)
      syncAll()
    })
    menu.append(unpinBtn)
    doc.body.append(menu)
    pinContextMenu = menu

    const anchorTop = Math.round(anchorBtn.getBoundingClientRect().top || 200)
    const vh = win?.innerHeight || 800
    const menuHeight = Math.round(menu.getBoundingClientRect().height || 40)
    menu.style.top = `${Math.max(12, Math.min(anchorTop, Math.max(12, vh - 12 - menuHeight)))}px`

    const onPointerDownDoc = (event) => {
      const target = event.target
      if (target && menu.contains(target)) return
      closePinContextMenu()
    }
    const onKeyDownDoc = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePinContextMenu()
        anchorBtn.focus?.()
      }
    }
    doc.addEventListener('pointerdown', onPointerDownDoc, true)
    doc.addEventListener('keydown', onKeyDownDoc, true)
    pinContextCleanup = () => {
      doc.removeEventListener('pointerdown', onPointerDownDoc, true)
      doc.removeEventListener('keydown', onKeyDownDoc, true)
    }
  }

  const syncFallbackMoreMenuPinStates = () => {
    if (!fallbackMenu) return
    const pinnedSet = new Set(readPinnedMoreIds())
    for (const rowWrap of fallbackMenu.querySelectorAll('[data-omnimux-more-item]')) {
      const pinId = rowWrap.getAttribute('data-omnimux-more-item')
      const itemBtn = rowWrap.querySelector('.omnimux-nav-rail-more-item')
      const label = itemBtn?.getAttribute('data-item-label') || ''
      const pinned = Boolean(pinId && pinnedSet.has(pinId))
      rowWrap.setAttribute('data-pinned', pinned ? 'true' : 'false')
      const pinBtn = rowWrap.querySelector('.omnimux-nav-rail-more-pin-btn')
      if (pinBtn) {
        pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false')
        pinBtn.setAttribute('aria-label', pinned ? `取消固定${label}` : `固定${label}到左侧边栏`)
        pinBtn.title = pinned ? '取消固定' : '固定到左侧边栏'
        pinBtn.innerHTML = pinned ? PIN_FILL_ICON_SVG : PIN_OUTLINE_ICON_SVG
      }
    }
  }

  const closeFallbackMoreMenu = () => {
    fallbackMenuCleanup?.()
    fallbackMenuCleanup = null
    fallbackMenu?.remove()
    fallbackMenu = null
  }

  const openFallbackMoreMenu = (anchorBtn, activeMoreItemId) => {
    closeFallbackMoreMenu()
    closePinContextMenu()
    const items = resolveExploreMenuItems()
    const pinnedSet = new Set(readPinnedMoreIds())
    const menu = doc.createElement('div')
    menu.id = NAV_RAIL_MORE_FALLBACK_ID
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '更多工具')

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (i > 0 && items[i - 1]?.dividerAfter === true) {
        const sep = doc.createElement('div')
        sep.className = 'omnimux-nav-rail-more-sep'
        sep.setAttribute('role', 'separator')
        menu.append(sep)
      }
      const pinned = pinnedSet.has(item.id)
      const rowWrap = doc.createElement('div')
      rowWrap.className = 'omnimux-nav-rail-more-row'
      rowWrap.setAttribute('data-omnimux-more-item', item.id)
      rowWrap.setAttribute('data-pinned', pinned ? 'true' : 'false')

      const row = doc.createElement('button')
      row.type = 'button'
      row.className = 'omnimux-nav-rail-more-item'
      row.setAttribute('role', 'menuitem')
      row.setAttribute('data-item-label', item.label)
      if (activeMoreItemId && activeMoreItemId === item.id) {
        row.setAttribute('aria-current', 'page')
      }
      const iconWrap = doc.createElement('span')
      iconWrap.setAttribute('aria-hidden', 'true')
      iconWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;'
      iconWrap.innerHTML = item.iconSvg || ''
      const labelSpan = doc.createElement('span')
      labelSpan.textContent = item.label
      row.append(iconWrap, labelSpan)

      const isAlpha = isAlphaEntry(item.entryId) || isAlphaEntry(item.pluginId) || isAlphaEntry(item.id)
      if (isAlpha) {
        const badge = doc.createElement('span')
        badge.className = 'omnimux-nav-rail-more-alpha'
        badge.title = ALPHA_DESCRIPTION
        badge.textContent = 'Alpha'
        row.append(badge)
      }

      row.addEventListener('click', () => {
        closeFallbackMoreMenu()
        clearHomeExitTransition(doc)
        withForcedWorkbenchFocus('gui', () => {
          activateExploreItem(item)
        })
        requestRailActivationSync()
        syncAll()
      })

      const pinBtn = doc.createElement('button')
      pinBtn.type = 'button'
      pinBtn.className = 'omnimux-nav-rail-more-pin-btn'
      pinBtn.setAttribute('data-omnimux-pin-toggle', item.id)
      pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false')
      pinBtn.setAttribute('aria-label', pinned ? `取消固定${item.label}` : `固定${item.label}到左侧边栏`)
      pinBtn.title = pinned ? '取消固定' : '固定到左侧边栏'
      pinBtn.innerHTML = pinned ? PIN_FILL_ICON_SVG : PIN_OUTLINE_ICON_SVG
      pinBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        togglePinnedMoreItem(item.id)
        syncFallbackMoreMenuPinStates()
        syncAll()
      })

      rowWrap.append(row, pinBtn)
      menu.append(rowWrap)
    }

    doc.body.append(menu)
    fallbackMenu = menu

    const anchorTop = Math.round(anchorBtn.getBoundingClientRect().top || 200)
    const vh = win?.innerHeight || 800
    const menuHeight = Math.round(menu.getBoundingClientRect().height || items.length * 36)
    const clampedTop = Math.max(12, Math.min(anchorTop, Math.max(12, vh - 12 - menuHeight)))
    menu.style.top = `${clampedTop}px`

    const onPointerDownDoc = (event) => {
      const target = event.target
      if (target && (menu.contains(target) || anchorBtn.contains(target))) return
      closeFallbackMoreMenu()
      syncAll()
    }
    const onKeyDownDoc = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeFallbackMoreMenu()
        syncAll()
        anchorBtn.focus?.()
      }
    }
    doc.addEventListener('pointerdown', onPointerDownDoc, true)
    doc.addEventListener('keydown', onKeyDownDoc, true)
    fallbackMenuCleanup = () => {
      doc.removeEventListener('pointerdown', onPointerDownDoc, true)
      doc.removeEventListener('keydown', onKeyDownDoc, true)
    }
  }

  const showTooltipFor = (btn) => {
    if (!btn || btn.hidden) return
    const label = btn.getAttribute?.('data-tooltip') || ''
    if (!label) return
    activeTooltipBtn = btn
    const rect = btn.getBoundingClientRect?.()
    tooltip.textContent = label
    tooltip.style.top = `${Math.round((rect?.top ?? 0) + ((rect?.height ?? 36) - 26) / 2)}px`
    tooltip.setAttribute('data-visible', 'true')
  }

  const hideTooltip = () => {
    activeTooltipBtn = null
    tooltip.setAttribute('data-visible', 'false')
  }

  const syncPinnedShortcuts = () => {
    renderedPinnedEntries = resolvePinnedRailEntries(doc)
    if (!pinnedSection || !pinnedList) return renderedPinnedEntries
    const nextSignature = renderedPinnedEntries.map((entry) => `${entry.pinId}:${entry.label}:${entry.iconSvg}`).join('|')
    if (nextSignature !== renderedPinnedSignature) {
      renderedPinnedSignature = nextSignature
      pinnedList.replaceChildren()
      for (const entry of renderedPinnedEntries) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = 'omnimux-nav-rail-btn'
        btn.setAttribute('data-omnimux-rail-item', `pinned:${entry.pinId}`)
        btn.setAttribute('data-omnimux-rail-pinned', entry.pinId)
        btn.setAttribute('data-tooltip', entry.label)
        btn.setAttribute('aria-label', entry.label)
        btn.setAttribute('data-active', 'false')
        btn.innerHTML = entry.iconSvg
        pinnedList.append(btn)
      }
    }
    pinnedSection.hidden = renderedPinnedEntries.length === 0
    return renderedPinnedEntries
  }

  const syncOnboardingMode = () => {
    const onboarding = isNavRailOnboardingActive(doc)
    if (onboarding) {
      if (root.hasAttribute(NAV_RAIL_ACTIVE_ATTR)) root.removeAttribute(NAV_RAIL_ACTIVE_ATTR)
      if (root.hasAttribute(NAV_RAIL_VIEW_ATTR)) root.removeAttribute(NAV_RAIL_VIEW_ATTR)
      if (root.style.getPropertyValue(NAV_RAIL_WIDTH_VAR) !== '0px') {
        root.style.setProperty(NAV_RAIL_WIDTH_VAR, '0px')
      }
      rail.hidden = true
      closeFallbackMoreMenu()
      closePinContextMenu()
      settingsAnchorCleanup?.()
      hideTooltip()
      return true
    }
    rail.hidden = false
    if (root.getAttribute(NAV_RAIL_ACTIVE_ATTR) !== '1') {
      root.setAttribute(NAV_RAIL_ACTIVE_ATTR, '1')
    }
    const railWidthValue = `${NAV_RAIL_WIDTH_PX}px`
    if (root.style.getPropertyValue(NAV_RAIL_WIDTH_VAR) !== railWidthValue) {
      root.style.setProperty(NAV_RAIL_WIDTH_VAR, railWidthValue)
    }
    return false
  }

  let syncing = false
  let syncDirty = false

  const runSyncPass = () => {
    if (syncOnboardingMode()) return
    if (!observedFooter || !observedFooter.isConnected) {
      bindFooterObserver?.()
    }
    const pinnedEntries = syncPinnedShortcuts()
    const state = computeCurrentNavRailState(doc, pinnedEntries.map((entry) => entry.pinId))
    if (root.getAttribute(NAV_RAIL_VIEW_ATTR) !== state.view) {
      root.setAttribute(NAV_RAIL_VIEW_ATTR, state.view)
    }

    // 若宿主已异步提交预期折叠态，立即释放防重入窗口，以便后续真实外部展开能瞬时自愈
    const pendingCollapse = getPendingSecondaryCollapse(doc)
    if (pendingCollapse && isLeftSidebarCollapsed(doc) === pendingCollapse.target) {
      clearPendingSecondaryCollapse(doc)
    }

    // 仅对 business 全屏视图做临时强制隐藏并隔离保存首页偏好；首页切会话或进/切分屏不再自动折叠次级栏
    const wasHomeExit = homeExitTransitions.has(doc)
    const oldView = prevView
    prevView = state.view
    if (state.view !== 'business') {
      clearHomeExitTransition(doc)
    }
    if (oldView !== state.view) {
      const leavingHome = oldView === 'home' || oldView === null
      if (state.view === 'business' && leavingHome) {
        if (oldView === 'home') {
          const explicitIntent = getExplicitLeftCollapseIntent()
          userHomeCollapsedByDoc.set(doc, explicitIntent !== null ? explicitIntent : isLeftSidebarCollapsed(doc))
        }
        setSecondarySidebarCollapsed(doc, true, { source: 'business' })
      } else if (state.view === 'home' && oldView === 'business') {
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
    } else if (state.view === 'business' && !isLeftSidebarCollapsed(doc) && !wasHomeExit) {
      setSecondarySidebarCollapsed(doc, true, { source: 'business' })
    } else if (state.view === 'home' && getBusinessForcedLeftCollapse()) {
      setBusinessForcedLeftCollapse(false)
    }

    for (const item of NAV_RAIL_TOP_ITEMS) {
      const btn = rail.querySelector(`[data-omnimux-rail-item="${item.id}"]`)
      if (!btn) continue
      const isActive = state.railId === item.id
      btn.setAttribute('data-active', isActive ? 'true' : 'false')
      if (item.id === 'more') {
        const officialMore = findOfficialMoreTrigger(doc)
        const expanded = Boolean(
          fallbackMenu
          || officialMore?.getAttribute?.('aria-expanded') === 'true'
          || doc.querySelector(MORE_MENU_SELECTOR),
        )
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false')
      }
    }

    if (pinnedList) {
      for (const btn of pinnedList.querySelectorAll('[data-omnimux-rail-pinned]')) {
        const pinId = btn.getAttribute('data-omnimux-rail-pinned')
        const isActive = state.railId === 'pinned' && state.pinnedRailId === pinId
        btn.setAttribute('data-active', isActive ? 'true' : 'false')
      }
    }

    const updateBtn = rail.querySelector('[data-omnimux-rail-item="updates"]')
    if (updateBtn) {
      const pill = doc.querySelector(UPDATE_PILL_SELECTOR)
      const hasUpdate = Boolean(pill)
      const pillLabel = hasUpdate
        ? String(pill.getAttribute?.('aria-label') || pill.getAttribute?.('title') || '').trim()
        : ''
      const nextLabel = pillLabel || '应用更新'
      updateBtn.hidden = !hasUpdate
      updateBtn.setAttribute('data-has-update', hasUpdate ? 'true' : 'false')
      updateBtn.setAttribute('data-tooltip', nextLabel)
      updateBtn.setAttribute('aria-label', nextLabel)
      if (!hasUpdate && activeTooltipBtn === updateBtn) {
        hideTooltip()
      } else if (hasUpdate && activeTooltipBtn === updateBtn) {
        tooltip.textContent = nextLabel
      }
    }

    const remoteBtn = rail.querySelector('[data-omnimux-rail-item="remote-control"]')
    if (remoteBtn) {
      const officialRemote = findRemoteControlTrigger(doc)
      const expanded = officialRemote?.getAttribute?.('aria-expanded') === 'true'
      remoteBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false')
    }

    // 保底让 coordinator 撤掉未移除的次级栏并排或一级行
    try {
      win?.__omnimuxSidebar?.place?.()
    } catch (error) {
      console.debug('[omnimux-nav-rail] coordinator place during sync failed', error)
    }
  }

  const syncAll = () => {
    if (syncing) {
      syncDirty = true
      return
    }
    syncing = true
    let passes = 0
    try {
      do {
        syncDirty = false
        runSyncPass()
        passes += 1
      } while (syncDirty && passes < 4)
    } finally {
      syncing = false
    }
  }
  homeExitSyncHandlers.set(doc, syncAll)

  const handleMoreClick = (btn) => {
    if (wasMoreMenuOpenOnPointerDown) {
      wasMoreMenuOpenOnPointerDown = false
      closeFallbackMoreMenu()
      syncAll()
      return
    }
    const officialMore = findOfficialMoreTrigger(doc)
    if (officialMore) {
      const isOpen = officialMore.getAttribute('aria-expanded') === 'true' || Boolean(doc.querySelector(MORE_MENU_SELECTOR))
      if (!isOpen) {
        triggerClick(officialMore)
      }
      syncAll()
      return
    }
    if (fallbackMenu) {
      closeFallbackMoreMenu()
    } else {
      const state = computeCurrentNavRailState(doc)
      const activeMoreId = state.railId === 'more' || state.railId === 'pinned' ? state.activeMoreItemId : null
      openFallbackMoreMenu(btn, activeMoreId)
    }
    syncAll()
  }

  const handleUpdatesClick = () => {
    const pill = doc.querySelector(UPDATE_PILL_SELECTOR)
    if (pill) {
      triggerClick(pill)
      return
    }
    if (selectDesktopUpdatesSettingsTab(doc)) return
    const directTrigger = findDirectSettingsTrigger(doc)
    const launcherTrigger = directTrigger ? null : findSettingsLauncherTrigger(doc)
    const trigger = directTrigger || launcherTrigger
    if (!trigger) return
    updatesWaitCleanup?.()
    let menuOpened = Boolean(launcherTrigger)
    const stepThroughLauncher = () => {
      if (selectDesktopUpdatesSettingsTab(doc)) return true
      if (menuOpened) {
        const menu = findAccountMenuElement(doc)
        const entry = menu?.querySelector?.('button[role="menuitem"], [role="menuitem"]')
        if (entry) {
          menuOpened = false
          triggerClick(entry)
          if (selectDesktopUpdatesSettingsTab(doc)) return true
        }
      }
      return false
    }
    const Observer = win?.MutationObserver || globalThis.MutationObserver
    if (typeof Observer === 'function') {
      let done = false
      let timer = null
      const observer = new Observer(() => {
        if (done) return
        if (stepThroughLauncher()) {
          finishWait()
        }
      })
      const finishWait = () => {
        if (done) return
        done = true
        observer.disconnect()
        if (timer !== null) clearTimeout(timer)
        if (updatesWaitCleanup === finishWait) updatesWaitCleanup = null
      }
      updatesWaitCleanup = finishWait
      observer.observe(doc.body, { childList: true, subtree: true })
      timer = setTimeout(finishWait, 4000)
    }
    triggerClick(trigger)
    if (stepThroughLauncher()) {
      updatesWaitCleanup?.()
    }
  }

  const openRemoteControlPluginsEntry = () => {
    try {
      const pluginNav = getWorkbenchPluginNavigation()?.()
      if (typeof pluginNav?.openBundle === 'function') {
        pluginNav.openBundle(REMOTE_CONTROL_BUNDLE_NAME)
        clearHomeExitTransition(doc)
        releaseCurrentProductStage()
        return true
      }
    } catch (error) {
      console.debug('[omnimux-nav-rail] pluginNavigation.openBundle failed for remote control', error)
    }
    const layout = getWorkbenchLayout()
    if (typeof layout?.selectPanel === 'function') {
      try {
        layout.selectPanel('plugins')
        clearHomeExitTransition(doc)
        releaseCurrentProductStage()
        return true
      } catch (error) {
        console.debug('[omnimux-nav-rail] layout.selectPanel("plugins") failed for remote control', error)
      }
    }
    const pluginsRow = findOfficialPanelTrigger(doc, 'plugins')
    if (pluginsRow) {
      clearHomeExitTransition(doc)
      releaseCurrentProductStage()
      triggerClick(pluginsRow)
      return true
    }
    return false
  }

  const handleRemoteControlClick = () => {
    const remoteBtn = findRemoteControlTrigger(doc)
    if (remoteBtn) {
      triggerClick(remoteBtn)
      syncAll()
      return
    }
    if (openRemoteControlPluginsEntry()) {
      requestRailActivationSync()
      syncAll()
    }
  }

  const stampAccountSettingsMenuAnchor = () => {
    const menu = findAccountMenuElement(doc)
    if (!menu) return false
    if (menu.getAttribute('data-omnimux-rail-anchored') !== 'settings') {
      menu.setAttribute('data-omnimux-rail-anchored', 'settings')
    }
    return true
  }

  const handleSettingsClick = () => {
    if (wasSettingsMenuOpenOnPointerDown) {
      wasSettingsMenuOpenOnPointerDown = false
      settingsAnchorCleanup?.()
      return
    }
    const directTrigger = findDirectSettingsTrigger(doc)
    if (directTrigger) {
      triggerClick(directTrigger)
      return
    }
    const launcherTrigger = findSettingsLauncherTrigger(doc)
    if (!launcherTrigger) return
    settingsAnchorCleanup?.()
    const Observer = win?.MutationObserver || globalThis.MutationObserver
    if (typeof Observer === 'function') {
      let timer = null
      const observer = new Observer(() => {
        stampAccountSettingsMenuAnchor()
        if (!findAccountMenuElement(doc) && doc.querySelector('[data-shortcut-modal="settings"]')) {
          finishAnchorWait()
        }
      })
      const finishAnchorWait = () => {
        observer.disconnect()
        if (timer !== null) clearTimeout(timer)
        if (settingsAnchorCleanup === finishAnchorWait) settingsAnchorCleanup = null
      }
      settingsAnchorCleanup = finishAnchorWait
      observer.observe(doc.body, { childList: true, subtree: true })
      timer = setTimeout(finishAnchorWait, 4000)
    }
    triggerClick(launcherTrigger)
    stampAccountSettingsMenuAnchor()
  }

  const onPointerDownMore = () => {
    const officialMore = findOfficialMoreTrigger(doc)
    wasMoreMenuOpenOnPointerDown = Boolean(
      fallbackMenu
      || doc.querySelector(MORE_MENU_SELECTOR)
      || officialMore?.getAttribute?.('aria-expanded') === 'true',
    )
  }

  const onPointerDownSettings = () => {
    const launcherTrigger = findSettingsLauncherTrigger(doc)
    wasSettingsMenuOpenOnPointerDown = Boolean(
      findAccountMenuElement(doc)
      || launcherTrigger?.getAttribute?.('aria-expanded') === 'true',
    )
  }

  const moreRailBtn = rail.querySelector('[data-omnimux-rail-item="more"]')
  moreRailBtn?.addEventListener('pointerdown', onPointerDownMore)
  const settingsRailBtn = rail.querySelector('[data-omnimux-rail-item="settings"]')
  settingsRailBtn?.addEventListener('pointerdown', onPointerDownSettings)

  const onRailClick = (event) => {
    const target = event.target
    const btn = target?.closest?.('[data-omnimux-rail-item]')
    if (!btn || !rail.contains(btn)) return
    hideTooltip()
    closePinContextMenu()
    const pinnedId = btn.getAttribute('data-omnimux-rail-pinned')
    if (pinnedId) {
      closeFallbackMoreMenu()
      clearHomeExitTransition(doc)
      const entry = renderedPinnedEntries.find((item) => item.pinId === pinnedId)
      if (entry) {
        activatePinnedShortcut(doc, entry)
        requestRailActivationSync()
      }
      syncAll()
      return
    }
    const id = btn.getAttribute('data-omnimux-rail-item')
    if (id === 'home') {
      closeFallbackMoreMenu()
      activateHomeView(doc)
      syncAll()
      return
    }
    const pinnedItem = NAV_RAIL_TOP_ITEMS.find((entry) => entry.id === id && entry.tabId)
    if (pinnedItem) {
      closeFallbackMoreMenu()
      clearHomeExitTransition(doc)
      withForcedWorkbenchFocus('gui', () => {
        activatePinnedEntry(pinnedItem.entryId, pinnedItem.tabId, pinnedItem.label)
      })
      requestRailActivationSync()
      syncAll()
      return
    }
    if (id === 'more') {
      handleMoreClick(btn)
      return
    }
    if (id === 'updates') {
      closeFallbackMoreMenu()
      handleUpdatesClick()
      return
    }
    if (id === 'remote-control') {
      closeFallbackMoreMenu()
      handleRemoteControlClick()
      return
    }
    if (id === 'settings') {
      closeFallbackMoreMenu()
      handleSettingsClick()
    }
  }

  const onRailContextMenu = (event) => {
    const pinnedBtn = event.target?.closest?.('[data-omnimux-rail-pinned]')
    if (!pinnedBtn || !rail.contains(pinnedBtn)) return
    const pinnedId = pinnedBtn.getAttribute('data-omnimux-rail-pinned')
    if (!pinnedId) return
    event.preventDefault()
    event.stopPropagation()
    hideTooltip()
    openPinContextMenu(pinnedBtn, pinnedId)
  }

  const onPointerOver = (event) => {
    const btn = event.target?.closest?.('[data-omnimux-rail-item]')
    if (btn && rail.contains(btn)) showTooltipFor(btn)
  }
  const onPointerOut = (event) => {
    const related = event.relatedTarget
    if (related && related.closest?.('[data-omnimux-rail-item]') && rail.contains(related)) return
    hideTooltip()
  }
  const onFocusIn = (event) => {
    const btn = event.target?.closest?.('[data-omnimux-rail-item]')
    if (btn && rail.contains(btn) && btn.matches?.(':focus-visible')) showTooltipFor(btn)
  }
  const onFocusOut = () => {
    hideTooltip()
  }

  rail.addEventListener('click', onRailClick)
  rail.addEventListener('contextmenu', onRailContextMenu)
  rail.addEventListener('pointerover', onPointerOver)
  rail.addEventListener('pointerout', onPointerOut)
  rail.addEventListener('focusin', onFocusIn)
  rail.addEventListener('focusout', onFocusOut)

  const unsubWorkbench = subscribeWorkbench(() => syncAll())
  const unsubPinnedMore = subscribePinnedMoreItems(() => {
    syncFallbackMoreMenuPinStates()
    syncAll()
  })
  const unsubExploreItems = subscribeExploreItems(() => {
    syncAll()
  })
  const onStageEvent = () => syncAll()
  win?.addEventListener?.('dsh-product-stage', onStageEvent)

  const Observer = win?.MutationObserver || globalThis.MutationObserver
  const observers = []
  let observedPanelList = null
  let footerObserver = null
  let footerWaitObserver = null

  const stopFooterWaitObserver = () => {
    footerWaitObserver?.disconnect()
    footerWaitObserver = null
  }

  bindFooterObserver = () => {
    if (typeof Observer !== 'function') return
    const footerSlot = doc.querySelector('[data-slot="sidebar.footer.action"]')
    if (footerSlot && footerSlot === observedFooter && observedFooter.isConnected) {
      stopFooterWaitObserver()
      return
    }
    if (footerObserver) {
      footerObserver.disconnect()
      footerObserver = null
    }
    observedFooter = null
    if (!footerSlot) {
      if (!footerWaitObserver) {
        const waitRoot = doc.getElementById('root') || doc.body
        if (waitRoot) {
          footerWaitObserver = new Observer((mutations) => {
            if (!mutations.some((m) => m.addedNodes && m.addedNodes.length > 0)) return
            if (!doc.querySelector('[data-slot="sidebar.footer.action"]')) return
            bindFooterObserver()
            syncAll()
          })
          footerWaitObserver.observe(waitRoot, { childList: true, subtree: true })
        }
      }
      return
    }
    stopFooterWaitObserver()
    observedFooter = footerSlot
    footerObserver = new Observer(() => syncAll())
    footerObserver.observe(footerSlot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-expanded', 'data-next-update-pill', 'aria-label', 'title'],
    })
  }

  const bindPanelListObserver = () => {
    if (typeof Observer !== 'function') return
    const panelList = doc.querySelector('nav[class*="panelList"]')
    if (!panelList || panelList === observedPanelList) return
    observedPanelList = panelList
    const panelListObserver = new Observer(() => syncAll())
    panelListObserver.observe(panelList, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-expanded', 'aria-current'],
    })
    observers.push(panelListObserver)
  }

  if (typeof Observer === 'function') {
    const rootObserver = new Observer(() => {
      bindFooterObserver()
      bindPanelListObserver()
      syncAll()
    })
    rootObserver.observe(root, {
      attributes: true,
      attributeFilter: [
        'data-dsh-product-stage',
        LEFT_COLLAPSED_HTML_ATTR,
        'data-omnimux-conversation-collapsed',
        'data-platform',
        'data-fullscreen',
      ],
    })
    observers.push(rootObserver)

    const rootContainer = doc.getElementById('root')
    if (rootContainer) {
      const containerObserver = new Observer(() => {
        bindFooterObserver()
        bindPanelListObserver()
        syncAll()
      })
      containerObserver.observe(rootContainer, {
        attributes: true,
        subtree: true,
        attributeFilter: [
          'data-global-panel',
          'inert',
          'data-sidebar-collapsed',
          'data-sidebar-right-panel',
          'data-sidebar-right-open',
          'data-sidebar-right-mode',
          'data-rightbar-fullscreen',
          'data-rightbar-collapsed',
        ],
      })
      observers.push(containerObserver)
    }

    bindFooterObserver()
    bindPanelListObserver()
  }

  syncAll()

  return () => {
    moreRailBtn?.removeEventListener('pointerdown', onPointerDownMore)
    settingsRailBtn?.removeEventListener('pointerdown', onPointerDownSettings)
    rail.removeEventListener('click', onRailClick)
    rail.removeEventListener('contextmenu', onRailContextMenu)
    rail.removeEventListener('pointerover', onPointerOver)
    rail.removeEventListener('pointerout', onPointerOut)
    rail.removeEventListener('focusin', onFocusIn)
    rail.removeEventListener('focusout', onFocusOut)
    win?.removeEventListener?.('dsh-product-stage', onStageEvent)
    unsubWorkbench?.()
    unsubPinnedMore?.()
    unsubExploreItems?.()
    closeFallbackMoreMenu()
    closePinContextMenu()
    updatesWaitCleanup?.()
    settingsAnchorCleanup?.()
    for (const observer of observers) observer.disconnect()
    footerObserver?.disconnect()
    footerObserver = null
    stopFooterWaitObserver()
    observedFooter = null
    clearPendingSecondaryCollapse(doc)
    userHomeCollapsedByDoc.delete(doc)
    setBusinessForcedLeftCollapse(false)
    clearHomeExitTransition(doc)
    if (homeExitSyncHandlers.get(doc) === syncAll) {
      homeExitSyncHandlers.delete(doc)
    }
    rail.remove()
    tooltip.remove()
    doc.getElementById(NAV_RAIL_STYLE_ID)?.remove()
    root.removeAttribute(NAV_RAIL_ACTIVE_ATTR)
    root.removeAttribute(NAV_RAIL_VIEW_ATTR)
    root.style.removeProperty(NAV_RAIL_WIDTH_VAR)
    try {
      win?.__omnimuxSidebar?.place?.()
    } catch (error) {
      console.debug('[omnimux-nav-rail] coordinator place on nav-rail uninstall failed', error)
    }
  }
}
