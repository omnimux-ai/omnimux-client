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
  activatePinnedEntry,
  subscribeExploreItems,
} from './sidebar-coordinator.js'
import {
  EXPLORE_MORE_PIN_CSS,
  subscribePinnedMoreItems,
} from './nav-rail-pins.js'
import { MORE_MENU_SELECTOR } from './sidebar-panel-chrome.js'
import {
  LEFT_COLLAPSED_HTML_ATTR,
  triggerClick,
} from './sidebar-toggle-topbar.js'
import { subscribeWorkbench } from './workbench/event-bus.js'
import { hostWindow } from './workbench/host-adapter.js'
import { requestRailActivationSync } from './workbench/sidebar-activation.js'
import { withForcedWorkbenchFocus } from './workbench/sidebar-controller.js'
import {
  NAV_RAIL_ACTIVE_ATTR,
  NAV_RAIL_BOTTOM_ITEMS,
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
  NAV_RAIL_STYLE_ID,
  NAV_RAIL_TOP_ITEMS,
  NAV_RAIL_VIEW_ATTR,
  NAV_RAIL_WIDTH_PX,
  NAV_RAIL_WIDTH_VAR,
  UPDATE_PILL_SELECTOR,
} from './nav-rail-constants.js'
import {
  activatePinnedShortcut,
  createHostSystemTriggers,
  findAccountMenuElement,
  findOfficialMoreTrigger,
  findRemoteControlTrigger,
  findSettingsLauncherTrigger,
  isNavRailOnboardingActive,
  openRemoteControlPluginsEntry,
  resolveDoc,
  resolvePinnedRailEntries,
} from './nav-rail-host.js'
import {
  activateHomeView,
  clearDocNavRailState,
  clearHomeExitTransition,
  computeCurrentNavRailState,
  reconcileSecondarySidebarView,
  setHomeExitSyncHandler,
  setSecondarySidebarCollapsed,
} from './nav-rail-state.js'
import {
  createNavRailOverlays,
  ensureNavRailDom,
} from './nav-rail-menus.js'

export {
  NAV_RAIL_ACTIVE_ATTR,
  NAV_RAIL_BOTTOM_ITEMS,
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
  NAV_RAIL_STYLE_ID,
  NAV_RAIL_TOP_ITEMS,
  NAV_RAIL_VIEW_ATTR,
  NAV_RAIL_WIDTH_PX,
  NAV_RAIL_WIDTH_VAR,
  activateHomeView,
  computeCurrentNavRailState,
  isNavRailOnboardingActive,
  setSecondarySidebarCollapsed,
}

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
  const rail = ensureNavRailDom(doc)

  const pinnedSection = rail.querySelector('[data-omnimux-rail-pinned-section="1"]')
  const pinnedList = rail.querySelector('.omnimux-nav-rail-pinned-list')
  let renderedPinnedEntries = []
  let renderedPinnedSignature = ''
  let wasMoreMenuOpenOnPointerDown = false
  let wasSettingsMenuOpenOnPointerDown = false
  let prevView = null
  let observedFooter = null
  let bindFooterObserver = null
  let syncing = false
  let syncDirty = false
  let syncAll = () => {}

  const overlays = createNavRailOverlays(doc, win, {
    onSync: () => syncAll(),
    onBeforeExploreActivate: () => clearHomeExitTransition(doc),
  })
  const hostTriggers = createHostSystemTriggers(doc, win)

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
      overlays.closeFallbackMoreMenu()
      overlays.closePinContextMenu()
      hostTriggers.cancelSettingsAnchor()
      overlays.hideTooltip()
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

    const oldView = prevView
    prevView = state.view
    reconcileSecondarySidebarView(doc, oldView, state.view)

    for (const item of NAV_RAIL_TOP_ITEMS) {
      const btn = rail.querySelector(`[data-omnimux-rail-item="${item.id}"]`)
      if (!btn) continue
      const isActive = state.railId === item.id
      btn.setAttribute('data-active', isActive ? 'true' : 'false')
      if (item.id === 'more') {
        const officialMore = findOfficialMoreTrigger(doc)
        const expanded = Boolean(
          overlays.isFallbackMoreMenuOpen()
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
      overlays.syncActiveTooltipLabel(updateBtn, nextLabel, hasUpdate)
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

  syncAll = () => {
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
  setHomeExitSyncHandler(doc, syncAll)

  const handleMoreClick = (btn) => {
    if (wasMoreMenuOpenOnPointerDown) {
      wasMoreMenuOpenOnPointerDown = false
      overlays.closeFallbackMoreMenu()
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
    if (overlays.isFallbackMoreMenuOpen()) {
      overlays.closeFallbackMoreMenu()
    } else {
      const state = computeCurrentNavRailState(doc)
      const activeMoreId = state.railId === 'more' || state.railId === 'pinned' ? state.activeMoreItemId : null
      overlays.openFallbackMoreMenu(btn, activeMoreId)
    }
    syncAll()
  }

  const handleRemoteControlClick = () => {
    const remoteBtn = findRemoteControlTrigger(doc)
    if (remoteBtn) {
      triggerClick(remoteBtn)
      syncAll()
      return
    }
    if (openRemoteControlPluginsEntry(doc, () => clearHomeExitTransition(doc))) {
      requestRailActivationSync()
      syncAll()
    }
  }

  const handleSettingsClick = () => {
    if (wasSettingsMenuOpenOnPointerDown) {
      wasSettingsMenuOpenOnPointerDown = false
      hostTriggers.cancelSettingsAnchor()
      return
    }
    hostTriggers.openSettings()
  }

  const onPointerDownMore = () => {
    const officialMore = findOfficialMoreTrigger(doc)
    wasMoreMenuOpenOnPointerDown = Boolean(
      overlays.isFallbackMoreMenuOpen()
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
    overlays.hideTooltip()
    overlays.closePinContextMenu()
    const pinnedId = btn.getAttribute('data-omnimux-rail-pinned')
    if (pinnedId) {
      overlays.closeFallbackMoreMenu()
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
      overlays.closeFallbackMoreMenu()
      activateHomeView(doc)
      syncAll()
      return
    }
    const pinnedItem = NAV_RAIL_TOP_ITEMS.find((entry) => entry.id === id && entry.tabId)
    if (pinnedItem) {
      overlays.closeFallbackMoreMenu()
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
      overlays.closeFallbackMoreMenu()
      hostTriggers.openUpdates()
      return
    }
    if (id === 'remote-control') {
      overlays.closeFallbackMoreMenu()
      handleRemoteControlClick()
      return
    }
    if (id === 'settings') {
      overlays.closeFallbackMoreMenu()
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
    overlays.hideTooltip()
    overlays.openPinContextMenu(pinnedBtn, pinnedId)
  }

  const onPointerOver = (event) => {
    const btn = event.target?.closest?.('[data-omnimux-rail-item]')
    if (btn && rail.contains(btn)) overlays.showTooltipFor(btn)
  }
  const onPointerOut = (event) => {
    const related = event.relatedTarget
    if (related && related.closest?.('[data-omnimux-rail-item]') && rail.contains(related)) return
    overlays.hideTooltip()
  }
  const onFocusIn = (event) => {
    const btn = event.target?.closest?.('[data-omnimux-rail-item]')
    if (btn && rail.contains(btn) && btn.matches?.(':focus-visible')) overlays.showTooltipFor(btn)
  }
  const onFocusOut = () => {
    overlays.hideTooltip()
  }

  rail.addEventListener('click', onRailClick)
  rail.addEventListener('contextmenu', onRailContextMenu)
  rail.addEventListener('pointerover', onPointerOver)
  rail.addEventListener('pointerout', onPointerOut)
  rail.addEventListener('focusin', onFocusIn)
  rail.addEventListener('focusout', onFocusOut)

  const unsubWorkbench = subscribeWorkbench(() => syncAll())
  const unsubPinnedMore = subscribePinnedMoreItems(() => {
    overlays.syncFallbackMoreMenuPinStates()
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
    overlays.dispose()
    hostTriggers.dispose()
    for (const observer of observers) observer.disconnect()
    footerObserver?.disconnect()
    footerObserver = null
    stopFooterWaitObserver()
    observedFooter = null
    clearDocNavRailState(doc, syncAll)
    rail.remove()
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
