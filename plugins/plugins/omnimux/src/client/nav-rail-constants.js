/**
 * 固定左侧 52px 导航轨常量、 DOM ID / 属性契约与一级/系统入口定义。
 */

export const NAV_RAIL_ID = 'omnimux-nav-rail'
export const NAV_RAIL_STYLE_ID = 'omnimux-nav-rail-styles'
export const NAV_RAIL_ACTIVE_ATTR = 'data-omnimux-nav-rail-active'
export const NAV_RAIL_VIEW_ATTR = 'data-omnimux-nav-view'
export const NAV_RAIL_WIDTH_VAR = '--omnimux-nav-rail-width'
export const NAV_RAIL_WIDTH_PX = 52
export const NAV_RAIL_MORE_FALLBACK_ID = 'omnimux-nav-rail-more-menu'
export const NAV_RAIL_PIN_CONTEXT_MENU_ID = 'omnimux-nav-rail-pin-context-menu'

export const OFFICIAL_PANEL_IDS = Object.freeze(['plugins', 'schedules'])
export const DESKTOP_SETTINGS_TAB_RE = /^(桌面设置|Desktop settings)$/u
export const REMOTE_CONTROL_BUNDLE_NAME = '@agents-anywhere/dsh-bridge-next'
export const REMOTE_CONTROL_BUTTON_SELECTOR = [
  `[data-slot="sidebar.footer.action"] [data-plugin="${REMOTE_CONTROL_BUNDLE_NAME}"] button[aria-haspopup="dialog"]`,
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="远程控制"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Remote Control"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Mobile connection"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="手机连接"]',
  '[data-slot="sidebar.footer.action"] button[aria-haspopup="dialog"][aria-label="Agents Anywhere"]',
].join(', ')

export const UPDATE_PILL_SELECTOR = 'button[data-next-update-pill]'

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
