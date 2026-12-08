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
import {
  CONVERSATION_MIN_CHAT_PX,
  CONVERSATION_RATIO_DEFAULT,
  conversationStageWidthPx,
  conversationWidthFromRatio,
  ratioFromConversationWidth,
} from './conversation-ratio.js'
import { getWorkbenchLayout } from './workbench/host-adapter.js'
import { isHostRightSidebarFullscreen } from './workbench/host-fullscreen.js'
import {
  getChatRatioWriteRevision,
  migrateChatRatioFromAuthoredGeometry,
  persistChatRatioNow,
  readChatRatio,
  schedulePersistChatRatio,
} from './workbench/workspace-layout-store.js'

/**
 * DOM best-effort boundary for this module.
 *
 * Every call site here is chrome probing/injection/removal/listener teardown: a
 * hostile or mid-teardown host can make any single DOM read/write throw, and the
 * caller already owns the degraded result (next probe stage, safe default, or
 * "continue the remaining cleanup"). Letting one throw escape would abort the
 * rest of the cleanup/geometry pass and leave the injected chrome half-applied.
 *
 * Scope is deliberately local: DOM probing, injection, removal and
 * listener/observer teardown only. Auth, credential, network and product write
 * paths must keep their real errors visible — never route those through here.
 *
 * @template T
 * @param {() => T} fn best-effort DOM operation
 * @param {T} [fallback] value the caller already used after the old `catch`
 * @returns {T}
 */
function safeDom(fn, fallback) {
  try {
    return fn()
  } catch {
    // 只吞 DOM best-effort 的失败：返回调用方原有的降级值，让后续探测/清理继续。
    return fallback
  }
}

export const SIDEBAR_TOGGLE_TOPBAR_ATTR = 'data-omnimux-sidebar-toggle-topbar'
export const SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR = 'data-omnimux-sidebar-toggle-topbar'
export const LEFT_COLLAPSED_HTML_ATTR = 'data-omnimux-left-collapsed'
/** Marks the hidden official AppFrame toggle used as the programmatic trigger. */
export const SIDEBAR_ORIGINAL_TOGGLE_ATTR = 'data-omnimux-original-sidebar-toggle'
/** Injected topbar "new session" control (collapsed rail only). */
export const TOPBAR_NEW_SESSION_ATTR = 'data-omnimux-topbar-new-session'
/** Injected projects section header "new session" control. */
export const PROJECTS_NEW_SESSION_ATTR = 'data-omnimux-projects-new-session'
/** Injected topbar right sidebar expand button (shown when right panel is closed). */
export const TOPBAR_RIGHT_EXPAND_ATTR = 'data-omnimux-topbar-right-expand'

/** Web gutter; the macOS desktop marker reserves its native window controls. */
export const TOPBAR_TOGGLE_LEFT_PX = 8
export const TOPBAR_MACOS_INSET_PX = 84
export const TOPBAR_TOGGLE_SIZE_PX = 32
export const TOPBAR_TOGGLE_GAP_PX = 8
export const TOPBAR_TOGGLE_RIGHT_MARGIN_PX = 8
export const TOPBAR_TOGGLE_TOP_PX = 4
export const TOPBAR_DARWIN_WINDOWED_SIZE_PX = 28
export const TOPBAR_DARWIN_WINDOWED_TOP_PX = 10
export const TOPBAR_TOGGLE_Z_INDEX = 310
export const NAV_RAIL_WIDTH_FALLBACK_PX = 52

/**
 * 当前生效的最左侧固定导航轨宽度（未安装或引导态隐藏时为 0）。
 * @param {Document | null | undefined} doc
 * @returns {number}
 */
export function readNavRailWidthPx(doc) {
  const root = doc?.documentElement
  if (!root || typeof root.hasAttribute !== 'function' || !root.hasAttribute('data-omnimux-nav-rail-active')) {
    return 0
  }
  const parsed = Number.parseFloat(root.style?.getPropertyValue?.('--omnimux-nav-rail-width') || '')
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : NAV_RAIL_WIDTH_FALLBACK_PX
}

/**
 * Trigger click robustly penetrating React 17/18 synthetic event props.
 * @param {HTMLElement | null | undefined} el
 */
export function triggerClick(el) {
  if (!el) return
  // 三段式降级：React synthetic props → dispatchEvent → click。任何一段抛错只代表
  // 「该段在这个宿主上不可用」，必须继续尝试下一段（safeDom 只保证异常不外溢）。
  const viaReactProps = safeDom(() => {
    const propKey = Object.keys(el).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'))
    if (!propKey || typeof el[propKey]?.onClick !== 'function') return false
    el[propKey].onClick({
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
      target: el,
      currentTarget: el,
    })
    return true
  }, false)
  if (viaReactProps) return
  if (safeDom(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
    return true
  }, false)) return
  safeDom(() => {
    el.click()
    return true
  })
}

const TOGGLE_ARIA_LABELS = Object.freeze([
  '打开侧边栏',
  '展开侧边栏',
  '收起侧边栏',
  'Open sidebar',
  'Expand sidebar',
  'Collapse sidebar',
])

const NEW_SESSION_ARIA_LABELS = Object.freeze([
  '新建会话',
  '新会话',
  '新对话',
  '新建对话',
  'New session',
  'New Session',
  'New chat',
  'New Chat',
])

/** Shown while the sidebar is expanded (action = collapse). */
const COLLAPSE_ICON_SVG = `<svg data-omnimux-sidebar-toggle-icon="collapse" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="6.8" y1="2.5" x2="6.8" y2="13.5"/><path d="M11.5 8h-1.3"/><path d="M11.4 6.9l-1.2 1.1 1.2 1.1"/></svg>`

/** Shown while the sidebar is collapsed (action = expand). */
const EXPAND_ICON_SVG = `<svg data-omnimux-sidebar-toggle-icon="expand" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="9.8" y1="2.5" x2="9.8" y2="13.5"/><path d="M9.8 8h1.3"/><path d="M9.9 6.9l1.2 1.1-1.2 1.1"/></svg>`

/** Official ic_ds_new_chat_outline_16 path (ui-primitives IconNewChatOutline16). */
const NEW_SESSION_ICON_SVG = `<svg data-omnimux-topbar-new-session-icon width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8.00003 0.3237C3.76075 0.3237 0.32373 3.76072 0.32373 8C0.32373 9.17603 0.589121 10.2922 1.0632 11.2901L1.35291 11.8989L2.5705 11.3205L2.28079 10.7117C1.89079 9.89074 1.67301 8.97167 1.67301 8C1.67301 4.50546 4.50549 1.67298 8.00003 1.67298C11.4946 1.67298 14.3271 4.50546 14.3271 8C14.3271 11.4945 11.4946 14.327 8.00003 14.327C7.28473 14.327 6.76077 14.277 6.29621 14.1487C5.83857 14.0224 5.40441 13.8109 4.88514 13.4488C4.12569 12.919 3.03778 12.7316 2.141 13.2978L2.12682 13.307L2.11264 13.3171L1.34886 13.854L1.79659 15.188L2.86122 14.4384C3.19068 14.2305 3.68325 14.2542 4.11326 14.5539C4.72789 14.9826 5.30042 15.2724 5.93762 15.4484C6.56803 15.6224 7.22776 15.6763 8.00003 15.6763C12.2393 15.6763 15.6763 12.2393 15.6763 8C15.6763 3.76072 12.2393 0.3237 8.00003 0.3237ZM7.32033 4.82535V7.32536H4.82538V8.67464H7.32033V11.1747H8.6696V8.67464H11.1747V7.32536H8.6696V4.82535H7.32033Z" fill="currentColor"/></svg>`

/** Right sidebar expand icon (the "展开右侧侧边栏" glyph). */
export const RIGHT_EXPAND_ICON_SVG = `<svg data-omnimux-right-expand-icon width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="1.5" y="2" width="13" height="12" rx="2.5" stroke="currentColor" stroke-width="1.5"/><rect x="10.5" y="3.25" width="2.75" height="9.5" rx="1" fill="currentColor" stroke="none"/></svg>`

/**
 * @param {Document | null | undefined} doc
 * @returns {HTMLElement | null}
 */
function collectOfficialSidebarToggleCandidates(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return []
  // Never match our own injected topbar toggle (would cause click recursion).
  const notInjected = `:not([${SIDEBAR_TOGGLE_TOPBAR_ATTR}])`
  const seen = new Set()
  const out = []
  const push = (el) => {
    if (el instanceof HTMLElement && !seen.has(el)) {
      seen.add(el)
      out.push(el)
    }
  }
  for (const label of TOGGLE_ARIA_LABELS) {
    for (const el of doc.querySelectorAll(`button[aria-label="${label}"]${notInjected}`)) push(el)
  }
  for (const el of doc.querySelectorAll(`button[data-sidebar-toggle]${notInjected}, button[data-sidebar-opener]${notInjected}`)) push(el)
  for (const el of doc.querySelectorAll(`button.x-Wl6W_toggle${notInjected}, .x-Wl6W_toggle${notInjected}`)) push(el)
  for (const el of doc.querySelectorAll(
    `[class*="sidebarCol"] [class*="topStrip"] [class*="toggle"]${notInjected}, [class*="sidebarCol"] [class*="topStrip"] button[class*="toggle"]${notInjected}, [class*="sidebarCol"] [class*="logoRow"] [class*="toggle"]${notInjected}, [class*="sidebarCol"] [class*="logoRow"] button[class*="toggle"]${notInjected}, [data-shell-leading] [class*="toggle"]${notInjected}, [data-shell-leading] button[class*="toggle"]${notInjected}`,
  )) push(el)
  return out
}

export function findOfficialSidebarToggle(doc) {
  return collectOfficialSidebarToggleCandidates(doc)[0] ?? null
}

/**
 * Visible native toggle only (#67 AC-4)：隐藏 bottomPanel 里的同标签按钮可能在
 * 文档序更前，只隐藏第一个会隐藏错对象，留下可见原生按钮与注入按钮双显。
 * @param {Document | null | undefined} doc
 * @returns {HTMLElement | null}
 */
export function findVisibleOfficialSidebarToggle(doc) {
  for (const el of collectOfficialSidebarToggleCandidates(doc)) {
    if (isNativeControlVisible(el, doc)) return el
  }
  return null
}

/**
 * Official sidebar "New session" control (expanded row or collapsed rail icon).
 * Never returns our injected topbar new-session button.
 * @param {Document | null | undefined} doc
 * @returns {HTMLElement | null}
 */
export function findOfficialNewSessionButton(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  const notInjected = `:not([${TOPBAR_NEW_SESSION_ATTR}]):not([${PROJECTS_NEW_SESSION_ATTR}])`
  for (const label of NEW_SESSION_ARIA_LABELS) {
    const byAria = doc.querySelector(`button[aria-label="${label}"]${notInjected}`)
    if (byAria instanceof HTMLElement) return byAria
  }
  const byClass = doc.querySelector(
    `[class*="sidebarCol"] button[class*="newSession"]${notInjected}, [data-pane="sidebar"] button[class*="newSession"]${notInjected}, .dshDesktopSidebarSurface button[class*="newSession"]${notInjected}`,
  )
  if (byClass instanceof HTMLElement) return byClass
  // Text fallback for localized labels without exact aria match.
  return safeDom(() => {
    for (const btn of doc.querySelectorAll(`button${notInjected}`)) {
      if (!(btn instanceof HTMLElement)) continue
      const text = `${btn.getAttribute('aria-label') || ''} ${btn.textContent || ''}`
      if (/新会话|新建会话|新对话|新建对话|new session/i.test(text)) return btn
    }
    return null
  }, null)
}

/**
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
export function findSidebarCollapsedHost(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  const column = doc.querySelector(
    '[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface, [class*="dshDesktopSidebarSurface"]',
  )
  if (column && typeof column.closest === 'function') {
    const marked = safeDom(() => column.closest('[data-sidebar-collapsed]'), null)
    if (marked) return marked
  }
  return doc.querySelector(
    '[class*="frame"][data-sidebar-collapsed], .dshDesktopFrame[data-sidebar-collapsed], [data-sidebar-collapsed]',
  )
}

/**
 * 官方 AppFrame 把 `data-sidebar-collapsed` 写在 frame 根节点，不是 `<html>`。
 * 监听必须覆盖真正带该属性的节点。优先绑 sidebar 列祖先里「已经带属性」
 * 的节点，展开时属性不在则绑列的 parent（即 AppFrame）。不要对 html/body
 * 做全树 attributes 或 childList subtree。
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
export function collapsedHostNode(doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  const column = doc.querySelector(
    '[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface, [class*="dshDesktopSidebarSurface"]',
  )
  if (column instanceof HTMLElement) {
    const marked = column.closest('[data-sidebar-collapsed]')
    if (marked instanceof HTMLElement) return marked
    if (column.parentElement instanceof HTMLElement) return column.parentElement
    const slot = column.closest('[data-slot="root"]')
    if (slot instanceof HTMLElement) return slot
  }
  const marked = doc.querySelector(
    '[class*="frame"][data-sidebar-collapsed], .dshDesktopFrame[data-sidebar-collapsed], [data-sidebar-collapsed]',
  )
  if (marked instanceof HTMLElement) return marked
  const slot = doc.querySelector('[data-slot="root"]')
  if (slot instanceof HTMLElement) return slot
  return null
}

/**
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isLeftSidebarCollapsed(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return false
  const column = doc.querySelector(
    '[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface, [class*="dshDesktopSidebarSurface"]',
  )
  if (column && typeof column.closest === 'function') {
    if (safeDom(() => column.closest('[data-sidebar-collapsed]'), null)) return true
  }
  // Next/rc.3 新壳不再写 data-sidebar-collapsed：折叠态只写在侧栏根 class 上
  // （实测 `x-Wl6W_root x-Wl6W_collapsed x-Wl6W_railIn x-Wl6W_quietBars`，宽 20px）。
  // 只看 attribute 会把折叠一直判成展开，new-session 永远不注入。
  const isShellCollapsed = (el) => {
    if (!el || el.nodeType !== 1) return false
    const cls = typeof el.className === 'string' ? el.className : ''
    if (!/collapsed/i.test(cls)) return false
    if (/railIn/i.test(cls)) return true
    const box = safeDom(() => el.getBoundingClientRect?.(), null)
    return Boolean(box && Number(box.width) > 0 && Number(box.width) <= 24)
  }
  const scanAll = (selector) => (typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll(selector) : [])
  if (column) {
    if (isShellCollapsed(column)) return true
    if (typeof column.querySelectorAll === 'function') {
      for (const el of column.querySelectorAll('[class*="railIn"], [class*="collapsed"]')) {
        if (isShellCollapsed(el)) return true
      }
    }
  }
  // 侧栏根可能不在 sidebarCol 之下：railIn + collapsed 同时出现即认定为 rail 折叠。
  for (const el of scanAll('[class*="railIn"]')) {
    if (/collapsed/i.test(String(el.className || ''))) return true
  }
  // 兜底：任何宽 <=24px 且 class 含 collapsed 的根节点都视为折叠 rail。
  for (const el of scanAll('[class*="collapsed"]')) {
    const box = safeDom(() => el.getBoundingClientRect?.(), null)
    if (box && Number(box.width) > 0 && Number(box.width) <= 24) return true
  }
  return Boolean(
    doc.querySelector(
      '[class*="frame"][data-sidebar-collapsed], .dshDesktopFrame[data-sidebar-collapsed]',
    ),
  )
}

/**
 * Explicit user collapse intent. Protects against official AppFrame's
 * SIDEBAR_AUTO_COLLAPSE (1024px) heuristic from flipping the left sidebar
 * open when dragging the right workbench divider.
 * @type {boolean | null}
 */
let explicitLeftCollapseIntent = null
let businessForcedLeftCollapse = false

export function setExplicitLeftCollapseIntent(val) {
  explicitLeftCollapseIntent = typeof val === 'boolean' ? val : null
}

export function getExplicitLeftCollapseIntent() {
  return explicitLeftCollapseIntent
}

export function setBusinessForcedLeftCollapse(val) {
  businessForcedLeftCollapse = Boolean(val)
}

export function getBusinessForcedLeftCollapse() {
  return businessForcedLeftCollapse
}

/**
 * Mirror frame `data-sidebar-collapsed` onto html for icon + blue-dot CSS.
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function syncLeftCollapsedHtmlAttr(doc) {
  const root = doc?.documentElement
  if (!root || typeof root.setAttribute !== 'function') return false
  const isDragging = Boolean(
    doc.body?.hasAttribute?.('data-dsh-sidebar-dragging') ||
    doc.querySelector?.('[data-dragging]')
  )
  const effectiveIntent = businessForcedLeftCollapse ? true : explicitLeftCollapseIntent
  let collapsed = isLeftSidebarCollapsed(doc)
  if (effectiveIntent === true) {
    if (isDragging || !collapsed) collapsed = true
  } else if (effectiveIntent === false) {
    if (isDragging && collapsed) collapsed = false
  }
  if (collapsed) {
    if (!root.hasAttribute(LEFT_COLLAPSED_HTML_ATTR)) {
      root.setAttribute(LEFT_COLLAPSED_HTML_ATTR, '')
    }
  } else if (root.hasAttribute(LEFT_COLLAPSED_HTML_ATTR)) {
    root.removeAttribute(LEFT_COLLAPSED_HTML_ATTR)
  }
  return collapsed
}

/**
 * True when the left sidebar is effectively collapsed — either natively by the
 * shell or held collapsed via `explicitLeftCollapseIntent` (`html[data-omnimux-left-collapsed]`).
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
function isEffectivelyLeftCollapsed(doc) {
  return Boolean(
    isLeftSidebarCollapsed(doc)
    || doc?.documentElement?.hasAttribute?.(LEFT_COLLAPSED_HTML_ATTR),
  )
}

/**
 * Visible right workbench panel (not the hidden off-screen clone, not the
 * bottom drawer, not panelBody/Resize). Used to dock tab labels to overlap
 * with the topbar toggle instead of a collapsed-boolean padding hack.
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
export function findVisibleWorkbenchPanel(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null
  const vw = (() => {
    try {
      const w = doc.defaultView?.innerWidth
      return typeof w === 'number' && w > 0 ? w : 1e9
    } catch {
      return 1e9
    }
  })()
  const nodes = doc.querySelectorAll(
    '[data-dsh-better-sidebar] [data-dsh-panel-host] > [class*="_panel"]',
  )
  for (const el of nodes) {
    const cls = typeof el.className === 'string' ? el.className : String(el.className || '')
    // Official right panel class fragment is `_panel` (CSS-module hashed).
    if (!/(^|[\s_])panel($|[\s_])/i.test(cls)) continue
    if (/panelHidden|bottomPanel|panelResize|panelBody|panelHost/i.test(cls)) continue
    const visible = safeDom(() => {
      const box = el.getBoundingClientRect?.()
      if (!box) return false
      return box.width > 40 && box.height > 40 && box.left < vw - 8
    }, false)
    if (visible) return el
  }
  return null
}

/**
 * 顶栏控件/锚点是否真的可见（#67 AC-4）。
 *
 * 只看 `querySelector` 会被文档序坑：隐藏 bottomPanel 的 tabBar 在 DOM 里更靠前，
 * 结果按钮被注入到视口下方、`visibility:hidden` 的底栏里（实测 anchor rect
 * `{x:280,y:845,w:1000,h:34}`，viewport 840 高）。这里统一按「祖先无
 * display:none / visibility:hidden + rect 与视口相交」判定。
 *
 * 无布局信息的环境（jsdom 或刚插入尚未布局）rect 全 0，此时交给显隐样式判定，
 * 避免把「还没量到」误判成隐藏；真实浏览器里被隐藏祖先裁掉的节点会拿到 0 尺寸，
 * 而它的祖先样式已经先被上面拦掉。
 *
 * @param {Element | null | undefined} el
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isTopbarElementVisible(el, doc) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false
  const win = doc?.defaultView
  let cur = el
  while (cur && cur.nodeType === 1) {
    const style = safeDom(() => win?.getComputedStyle?.(cur), null)
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) return false
    cur = cur.parentElement
  }
  const rect = safeDom(() => el.getBoundingClientRect(), null)
  if (!rect) return false
  const left = Number(rect.left) || 0
  const top = Number(rect.top) || 0
  const width = Number(rect.width) || 0
  const height = Number(rect.height) || 0
  // 零尺寸一律不可见：实测 `[data-dsh-better-sidebar]` 是 0 高 portal 宿主
  // （rect y=840 h=0），把它当锚点会把按钮插进隐藏层。
  if (width <= 0 || height <= 0) return false
  const vw = Number(win?.innerWidth) || 0
  const vh = Number(win?.innerHeight) || 0
  if (!vw || !vh) return true
  const right = typeof rect.right === 'number' ? rect.right : left + width
  const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height
  return right > 0 && bottom > 0 && left < vw && top < vh
}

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

/**
 * 原生控件是否可见。真实浏览器按自身 rect + 祖先显隐判定；jsdom / 尚未布局
 * （rect 全 0）时按最近容器判定，但自身 display:none / visibility:hidden 仍必须
 * 先被拦掉——否则会把隐藏面板里的同标签按钮误当成可见。
 * @param {Element | null | undefined} el
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isNativeControlVisible(el, doc) {
  if (!el) return false
  const style = safeDom(() => doc?.defaultView?.getComputedStyle?.(el), null)
  if (style && (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse')) return false
  const box = safeDom(() => el.getBoundingClientRect?.(), null)
  const hasBox = box && (Number(box.width) > 0 || Number(box.height) > 0)
  if (hasBox) return isTopbarElementVisible(el, doc)
  return isTopbarElementVisible(el.parentElement, doc)
}

/** Rail narrower than this while expanded is a poisoned reading, never a layout. */
export const LEFT_RAIL_MIN_PX = 64

/**
 * `<html>` marker owned by `conversation-collapse.js` (the middle-pane collapse).
 * Read-only here: this file must not import that module, which owns the state —
 * the coupling the module's hard-constraint test forbids.
 */
const CONVERSATION_COLLAPSED_MARKER = 'data-omnimux-conversation-collapsed'

/** Published before the shell exposes an authored split; also the CSS fallback. */
export const CONVERSATION_WIDTH_FALLBACK_PX = 380
/**
 * 展开态左栏基线兜底（外壳 `SIDEBAR_DEFAULT`）。
 *
 * 分母在收起态要锁「展开态左栏」，而外壳在收起态 authored 的第一轨是**收起**宽度
 * （macOS advanced 90px），不能当基线用。正常路径下 `computeChromeLayout` 会把
 * `lastGoodLeftRailW`（最后一次展开态宽度）传进来，只有「冷启动即处于收起态」才走到本兜底。
 * 数值与 `workbench/geometry.js` 的 `WORKBENCH_LEFT_RAIL_EXPANDED_FALLBACK_PX` 一致；
 * 本模块按硬约束不得依赖 workbench 几何模块（其传递依赖 conversation-collapse.js）。
 */
export const CONVERSATION_RAIL_BASELINE_FALLBACK_PX = 280

/** Last plausible expanded rail width; repairs a poisoned reading (see below). */
let lastGoodLeftRailW = 0

/**
 * 本会话是否观察到外壳分隔线拖拽（`data-dragging` 或 `body[data-dsh-sidebar-dragging]` 出现过）。
 *
 * 这两个标记只有用户手势会写，插件的协调写不会产生它们，因此它是「用户亲手定过版式」的
 * 可用信号之一（另一个是首次读到的 `panels.rightbar`，见 {@link hasUserAuthoredPanelWidth}）。
 */
let shellSplitDragObserved = false

/**
 * 观察到拖拽的累计次数（每次几何同步命中拖拽标记即自增）。
 *
 * 与布尔标记的区别：布尔只回答「本会话拖过没有」（迁移判据），计数供**消费方**取下降沿——
 * 结算必须只发生在「一次真实拖拽结束」之后，而不是任意一次指针释放（H-5）。
 */
let shellSplitDragObservations = 0

/**
 * 本插件写外壳 `panels.rightbar` 的次数。
 *
 * 协调写（`reconcileRightbarFromRatio`）与健康宽度兜底（`ensureHealthySplitWidth`）都会
 * 写这个字段，写出去的数字会在下一帧被读回来——若不登记，迁移探针会把**自己写出的几何**
 * 当成「用户亲手定过的版式」反推（H-1 的自证读数）。>0 即视为该字段已被污染。
 */
let pluginPanelWidthWrites = 0

/**
 * 首次读到的外壳面板宽基线（`null` = 外壳尚未就绪，不判定、留给下一帧）。
 * 取值时机必须在**本插件第一次写**之前，否则读到的是自己的写值。
 * @type {{ userAuthored: boolean } | null}
 */
let shellPanelWidthBaseline = null

/**
 * 解析结果缓存。几何同步每帧都会问一次比例，而真源是 localStorage（读盘）+ 一次性迁移探针；
 * 缓存按存储的写入版本号失效——任何一次真实落盘（本模块结算、迁移、或别处的写）都会让
 * 下一次解析重新读盘（M-3 / H-4）。
 * @type {number | null}
 */
let cachedConversationRatio = null
/** 缓存对应的落盘版本号；`-1` 表示尚无缓存。 */
let cachedConversationRatioRevision = -1

/**
 * 记住解析结果，并绑定当前的落盘版本号。
 * @param {number} ratio
 */
function rememberResolvedRatio(ratio) {
  cachedConversationRatio = ratio
  cachedConversationRatioRevision = getChatRatioWriteRevision()
}

/**
 * 登记「本插件写了外壳面板宽」。协调写与健康宽度兜底在真正调用 `setRightbar` 后必须调用它，
 * 否则迁移探针会把自证读数当成老用户版式（H-1）。
 */
export function notePluginPanelWidthWrite() {
  pluginPanelWidthWrites += 1
}

/**
 * 登记「观察到外壳分隔线拖拽」。仅由用户手势触发的标记，供结算与迁移判据消费（H-5 / H-1）。
 */
export function noteShellSplitDragObserved() {
  shellSplitDragObserved = true
  shellSplitDragObservations += 1
}

/** Marker on <html> while plugin-owned capture drag of the rightbar divider is active. */
export const PLUGIN_RIGHTBAR_DRAGGING_ATTR = 'data-omnimux-rightbar-dragging'

/**
 * Whether plugin-owned capture drag of `[data-side="rightbar"]` is active.
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isPluginRightbarDragging(doc) {
  return Boolean(doc?.documentElement?.hasAttribute?.(PLUGIN_RIGHTBAR_DRAGGING_ATTR))
}

/**
 * Update the in-memory ratio cache directly after a plugin-owned drag commits.
 * @param {number} ratio
 */
export function syncResolvedConversationRatio(ratio) {
  if (typeof ratio === 'number' && Number.isFinite(ratio)) {
    rememberResolvedRatio(ratio)
  }
}

/**
 * Last remembered expanded left-rail baseline width (or product default fallback).
 * @returns {number}
 */
export function getExpandedLeftRailBaselinePx() {
  return lastGoodLeftRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX
}

/**
 * 观察到拖拽的累计次数。消费方（`split-layout` 的结算入口）用「计数是否前进」取下降沿：
 * 只有前进过才说明本次指针释放结束了一次真实拖拽（H-5）。
 * @returns {number}
 */
export function getShellSplitDragObservationCount() {
  return shellSplitDragObservations
}

/**
 * 外壳分隔线是否正在被拖动。
 *
 * 拖拽期是「authored 几何权威」的判据（方案 D3）：此时宽度必须由外壳当帧写出的内联栅格
 * 派生，比例不得参与任何写入路径——否则等价于把「记忆式基准」重新钉回轨道，#2097 原样复发。
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isShellSplitDragging(doc) {
  if (!doc) return false
  if (isPluginRightbarDragging(doc)) return true
  if (doc.body?.hasAttribute?.('data-dsh-sidebar-dragging')) return true
  const frame = readFrame(doc)
  if (!frame) return false
  if (frame.querySelector?.('[data-side="rightbar"][data-dragging]')) return true
  // Left-sidebar divider drags set [data-dragging] on [data-side="sidebar"] and on
  // the frame itself; do not mistake left-rail resizing for rightbar split dragging.
  if (frame.querySelector?.('[data-side="sidebar"][data-dragging]')) return false
  return Boolean(
    frame.hasAttribute?.('data-dragging') ||
    frame.querySelector?.('[data-dragging]'),
  )
}

/**
 * 幂等写判据：几何不变时不得重复 `setProperty`。
 *
 * 外壳 frame 的 `style` 是每次 render 重建的新对象，插件又用 `style` MutationObserver 盯它，
 * 非幂等写会形成「外壳写 → 观察者 → 插件写 → 再触发观察者」的自激回路（契约 E-2 / 禁改清单 §5）。
 * @param {string} current 变量当前值（如 `"492px"`）
 * @param {number} nextPx 期望的像素值
 * @returns {boolean} true 表示差异小于 1px，可跳过写入
 */
export function isSamePxValue(current, nextPx) {
  const parsed = Number.parseFloat(current)
  return Number.isFinite(parsed) && Math.abs(parsed - nextPx) < 1
}

/**
 * The desktop shell's frame element — the grid host both of us write to.
 * @param {Document | null | undefined} doc
 * @returns {Element | null}
 */
export function readFrame(doc) {
  return doc?.querySelector?.('.dshDesktopFrame:has([data-sidebar-right-panel]), [class*="frame"]:has([data-sidebar-right-panel])')
    || doc?.querySelector?.('.dshDesktopFrame')
    || doc?.querySelector?.('[class*="frame"]')
    || null
}

/**
 * Split a CSS `grid-template-columns` track list at top-level whitespace
 * (preserving spaces inside `minmax(...)` / `calc(...)`).
 * @param {string} grid
 * @returns {string[]}
 */
function splitGridTrackTokens(grid) {
  const tracks = []
  let depth = 0
  let current = ''
  for (let i = 0; i < grid.length; i += 1) {
    const ch = grid[i]
    if (ch === '(') {
      depth += 1
      current += ch
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1)
      current += ch
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tracks.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) tracks.push(current)
  return tracks
}

/**
 * The split the shell authored, as `{ rail, right }` px (null when absent).
 *
 * `conversation-box.js` pins the frame's rails with `!important`, so a *measured*
 * column width is a function of the value we are about to write — a
 * self-confirming reading. The inline `grid-template-columns` is authored by the
 * shell and survives that override, which makes it the authoritative split
 * input. Supports both Legacy (`280px minmax(0px, 1fr) 778px`) and Next
 * (`280px minmax(400px, 1fr) minmax(0px, 778px)`) track formats.
 * @param {Document | null | undefined} doc
 * @returns {{ rail: number | null, right: number | null }}
 */
export function readShellSplitPx(doc) {
  const grid = String(readFrame(doc)?.style?.gridTemplateColumns || '').trim()
  if (!grid) return { rail: null, right: null }
  const tracks = splitGridTrackTokens(grid)
  /** @param {string | undefined} token */
  const parseTrackPx = (token) => {
    const raw = String(token || '').trim()
    const bare = /^(\d+(?:\.\d+)?)px$/.exec(raw)
    if (bare) {
      const px = Math.round(Number(bare[1]))
      return Number.isFinite(px) ? px : null
    }
    const minmax = /^minmax\(\s*0(?:px)?\s*,\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(raw)
    if (minmax) {
      const px = Math.round(Number(minmax[1]))
      return Number.isFinite(px) ? px : null
    }
    return null
  }
  return {
    rail: parseTrackPx(tracks[0]),
    right: tracks.length >= 3 ? parseTrackPx(tracks[tracks.length - 1]) : null,
  }
}

/**
 * Conversation-column width for the current shell state.
 *
 * 两个状态，两条权威链（方案 D3，唯一硬约束）：
 *
 * - **稳态（默认）**：比例权威。宽度 = `conversationWidthFromRatio(舞台, 比例)`，
 *   舞台 = 窗口内容宽 − 左栏（收起态锁展开态基线）。窗口缩放按同一比例重算，
 *   多出来的宽度不再全部落进中栏（#2316 的荒原）。
 * - **拖拽期**（`body[data-dsh-sidebar-dragging]` 或外壳 `[data-dragging]`）：外壳
 *   authored 内联栅格是唯一权威，与 #2097 修复后的实现逐字一致。本函数是**纯派生**，不产生
 *   任何写入副作用；拖拽期的「比例只记录」由装配层
 *   （`applyTopbarToggleCssVars` → `recordDraggingConversationRatio`）在同一帧完成，
 *   且记录值绝不回流到本函数的宽度算式——用测量值或比例反推宽度再写回就是自证读数，
 *   会让渲染被钉住、整段拖拽零写入，松手后再展开跳变（#2097）。
 *
 * 收起左栏的保宽（契约 INV-1/INV-2）在两条链上都成立：稳态靠基线分母，拖拽期靠
 * `releasedRailW` 把释放宽度还给中栏，同一表达式在两种状态下给出同一数值。
 * @param {Document | null | undefined} doc
 * @param {boolean} collapsed
 * @param {number} leftRailW visible rail width (0 while collapsed)
 * @param {number} [expandedRailW] last trustworthy expanded rail width
 * @param {{ chatRatio?: number }} [env] 显式比例（单测 / 诊断用）；缺省走持久化真源
 * @returns {number}
 */
export function deriveConversationWidthPx(doc, collapsed, leftRailW, expandedRailW = 0, env = {}) {
  const { rail, right } = readShellSplitPx(doc)
  const railW = collapsed ? 0 : (rail ?? leftRailW ?? 0)
  const dragging = isShellSplitDragging(doc)

  // 口径与外壳同源：外壳 `computeDesktopColumns` 与右分隔把手 `left = viewport − rightbar`
  // 用的都是 frame 实测宽（`AdvancedFrame` 的 ResizeObserver 读的就是 frame），不是
  // `innerWidth`。两者混用会让「拖拽期派生」与「稳态比例」各算一套（M-5）。
  const viewportW = readFrameWidthPx(doc)

  // 拖拽期：authored 权威（与 #2097 修复后的实现逐字一致）。本分支必须排在视口守卫之前，
  // 否则视口不可测（宿主未挂载 / 边缘帧）时会把拖拽期退化成固定常量（M-4）。
  if (dragging) {
    const authored = viewportW > 0
      ? authoredConversationWidthPx({
        viewportWidth: viewportW,
        railVisiblePx: railW,
        rightTrackPx: right,
        releasedRailPx: collapsed ? (expandedRailW || 0) : 0,
      })
      : null
    return authored ?? CONVERSATION_WIDTH_FALLBACK_PX
  }

  if (viewportW <= 0) return CONVERSATION_WIDTH_FALLBACK_PX

  // 稳态：比例权威。分母在收起态锁定展开态左栏基线，使收起动作对中栏宽度成为恒等变换。
  const stage = conversationStageWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    railBaselinePx: expandedRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
    collapsed,
  })
  return conversationWidthFromRatio(stage, resolveConversationRatio(doc, env))
}

/**
 * 视口内容宽（外壳把手的 `viewport` 口径为 frame 实测宽，此处保留窗口口径供几何推导；
 * 需要与外壳完全同口径时用 {@link readFrameWidthPx}）。
 * @param {Document | null | undefined} doc
 * @returns {number} 整数像素；不可测时为 0
 */
function readViewportWidthPx(doc) {
  return Math.round(doc?.defaultView?.innerWidth || doc?.documentElement?.clientWidth || 0)
}

/**
 * 外壳 frame 的实测宽度 —— 外壳 `computeDesktopColumns(viewport, …)` 与把手
 * `left = viewport − normal.rightbar` 用的就是这个口径（`AdvancedFrame.tsx`）。
 * 回写 `panels.rightbar` 时必须与外壳同口径，否则夹紧结果与把手位置各算一套。
 * @param {Document | null | undefined} doc
 * @returns {number} 整数像素；测不到时退回窗口内容宽
 */
export function readFrameWidthPx(doc) {
  const frame = readFrame(doc)
  const measured = safeDom(() => {
    const width = frame?.getBoundingClientRect?.().width
    return typeof width === 'number' && Number.isFinite(width) && width > 0 ? Math.round(width) : null
  }, null)
  if (measured !== null) return measured
  return readViewportWidthPx(doc)
}

/**
 * 拖拽期宽度算式（纯函数）：`视口 − 可见左栏 − 外壳 authored 第三轨 − 收起释放宽`。
 *
 * 抽成纯函数是为了让「拖拽期发布什么值」与「松手后反推什么比例」共用同一个表达式：
 * 两处若各写一遍，结算出的比例就会与用户实际拖到的宽度差一截（AC-7 比例记忆 ±0.005）。
 *
 * 地板与稳态同源（`CONVERSATION_MIN_CHAT_PX` = 360）：拖到 `[320, 360)` 时若这里用 320，
 * 结算得 `ratio = chatWidth / stage`，稳态重算 `clamp(round(stage × ratio), 360, …)` 会
 * 跳回 360 —— 松手瞬间中栏跳 30–40px，与「重算对可见宽度是恒等变换」相矛盾（H-3）。
 * @param {{ viewportWidth?: number, railVisiblePx?: number, rightTrackPx?: number | null, releasedRailPx?: number }} geometry
 * @returns {number | null} 无可用第三轨（右栏收起 / 外壳未 authored）时返回 `null`
 */
export function authoredConversationWidthPx(geometry = {}) {
  const viewportW = Number(geometry.viewportWidth)
  const right = Number(geometry.rightTrackPx)
  if (!Number.isFinite(viewportW)) return null
  if (!Number.isFinite(right) || right <= 0) return null
  const railW = Math.max(0, Number(geometry.railVisiblePx) || 0)
  const releasedRailW = Math.max(0, Number(geometry.releasedRailPx) || 0)
  return Math.max(CONVERSATION_MIN_CHAT_PX, Math.round(viewportW) - railW - Math.round(right) - releasedRailW)
}

/**
 * 当前生效的比例：存储 → 老用户迁移 → 产品默认。
 *
 * 显式注入的 `env.chatRatio` 优先（单测与诊断用），其余走持久化真源，并按
 * {@link cachedConversationRatio} 缓存：几何同步每帧都会问一次，而真源是 localStorage
 * 读盘 + 一次性迁移探针（M-3）。只有「外壳尚未就绪」时不缓存，留给下一帧重试。
 *
 * 本函数是**唯一**的比例解析真源：`workbench/geometry.js` 必须调它，不得自己实现一套
 * （两侧一个算中栏、一个算右栏，比例不同源则「三栏之和 = 视口」当场破裂，H-4）。
 * @param {Document | null | undefined} doc
 * @param {{ chatRatio?: number }} [env]
 * @returns {number}
 */
export function resolveConversationRatio(doc, env = {}) {
  if (typeof env.chatRatio === 'number' && Number.isFinite(env.chatRatio)) return env.chatRatio
  if (cachedConversationRatio !== null && cachedConversationRatioRevision === getChatRatioWriteRevision()) {
    return cachedConversationRatio
  }
  const stored = readChatRatio()
  if (stored !== null) {
    rememberResolvedRatio(stored)
    return stored
  }
  const migrated = migrateConversationRatioOnce(doc)
  if (migrated !== null) {
    rememberResolvedRatio(migrated)
    return migrated
  }
  // 迁移判定已完成（本会话无可迁移版式）才缓存默认值；外壳未就绪时不得缓存，否则
  // 迁移探针被一个「还没轮到它说话」的帧永久跳过。
  if (ratioMigrationSettled) {
    rememberResolvedRatio(CONVERSATION_RATIO_DEFAULT)
    return CONVERSATION_RATIO_DEFAULT
  }
  return CONVERSATION_RATIO_DEFAULT
}

/** 迁移只允许发生一次；失败（外壳几何尚未就绪）不置位，留给下一帧重试。 */
let ratioMigrationSettled = false

/**
 * 老用户首跑迁移：只在**外壳已持有用户自己写出的面板宽**时反推。
 *
 * 判据见 {@link hasUserAuthoredPanelWidth}：外壳 `panels.rightbar` 的初值是 `null`，
 * 用户手势（拖分隔线）与**本插件的协调写**都会把它写成数字，因此单看「它是数字」会把
 * 插件自己刚写出去的几何当成用户版式反推（H-1 的自证读数）——全新用户于是拿不到产品
 * 默认 30%（规格 §10），还会被外壳 `CENTER_MIN` 的夹紧值持久化成非默认版式。
 *
 * 判定一旦作出即置位 `ratioMigrationSettled`：本会话没有可迁移版式时不再每帧重入探针（M-3）。
 * @param {Document | null | undefined} doc
 * @returns {number | null} 落盘的比例；不满足迁移前提时为 `null`
 */
function migrateConversationRatioOnce(doc) {
  if (ratioMigrationSettled) return null
  const snapshot = getWorkbenchLayout()?.getSnapshot?.()
  if (!snapshot) return null
  if (!hasUserAuthoredPanelWidth(snapshot)) {
    ratioMigrationSettled = true
    return null
  }
  const viewportW = readFrameWidthPx(doc)
  const collapsed = isLeftSidebarCollapsed(doc)
  const { rail, right } = readShellSplitPx(doc)
  const migrated = migrateChatRatioFromAuthoredGeometry({
    viewportWidth: viewportW,
    railVisiblePx: collapsed ? 0 : (rail ?? lastGoodLeftRailW ?? 0),
    railBaselinePx: lastGoodLeftRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
    collapsed,
    rightTrackPx: right,
  })
  if (migrated !== null) ratioMigrationSettled = true
  return migrated
}

/**
 * 「外壳面板宽是用户自己写出的」判据（H-1）。两个独立信号，任一成立即放行：
 *
 * 1. 本会话观察到外壳分隔线拖拽（`data-dragging` 只有用户手势会写）；
 * 2. 首次读到的 `panels.rightbar` 已是数字，**且那一刻本插件尚未写过该字段**
 *    （{@link notePluginPanelWidthWrite}）。
 *
 * 信号 2 的基线只在第一次取到时锁定：插件随后的协调写不会把它改写成「用户版式」，
 * 因此全新用户在任何帧序下都不会被自证读数反推。
 * @param {{ rightbar?: number | null }} snapshot
 * @returns {boolean}
 */
function hasUserAuthoredPanelWidth(snapshot) {
  if (shellSplitDragObserved) return true
  // Next 壳（DSH 0.2.2-rc.5 + DP-007）在 openRightbar 首开时会把 layoutInfo.rightbar
  // 种子化为 45% 并标 rightbarAuthored: false；该默认种子绝不能当成老用户版式迁移（H-1）。
  if (snapshot?.rightbarAuthored === false) return false
  // 若首帧外壳尚未 authored 出数字宽度（rightbar 为 null/undefined），不提前锁定基线，
  // 留给后续就绪帧；仅当首次观察到数字宽度时锁定基线（M-4）。
  if (typeof snapshot?.rightbar === 'number') {
    if (shellPanelWidthBaseline === null) {
      shellPanelWidthBaseline = {
        userAuthored: pluginPanelWidthWrites === 0,
      }
    }
    return shellPanelWidthBaseline.userAuthored
  }
  return shellPanelWidthBaseline?.userAuthored ?? false
}

/**
 * 拖拽期「比例只记录」的采样（契约第八节 `dragging` 行：250ms 防抖写，M-1）。
 *
 * 放在装配层而不是 `deriveConversationWidthPx` 里：后者是纯派生，被每帧同步与单测调用，
 * 不应产生定时器副作用。算式与拖拽分支逐字一致（同一个 `authoredConversationWidthPx` +
 * `conversationStageWidthPx`），保证「拖拽中记录的比例」与「松手结算的比例」同源。
 *
 * 单栏态（中栏收起 / gui）不记录：那时中栏列宽被 `!important` 钉成 0，反推出来的比例
 * 不代表任何可见版式（H-5 的同类守卫）。
 * @param {Document | null | undefined} doc
 * @param {{ collapsed?: boolean, leftRailW?: number }} [layout]
 * @returns {number | null} 记录的比例；无可用 authored 第三轨时为 `null`
 */
function recordDraggingConversationRatio(doc, layout = {}) {
  if (!isShellSplitDragging(doc)) return null
  noteShellSplitDragObserved()
  if (doc?.documentElement?.hasAttribute?.(CONVERSATION_COLLAPSED_MARKER) === true) return null
  const viewportW = readFrameWidthPx(doc)
  if (!(viewportW > 0)) return null
  const { rail, right } = readShellSplitPx(doc)
  const collapsed = layout.collapsed === true
  const railW = collapsed ? 0 : (rail ?? layout.leftRailW ?? 0)
  const chatWidth = authoredConversationWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    rightTrackPx: right,
    releasedRailPx: collapsed ? (lastGoodLeftRailW || 0) : 0,
  })
  if (chatWidth === null) return null
  const stage = conversationStageWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    railBaselinePx: lastGoodLeftRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
    collapsed,
  })
  if (!(stage > 0)) return null
  const ratio = ratioFromConversationWidth(stage, chatWidth)
  schedulePersistChatRatio(ratio)
  return ratio
}

/**
 * 拖拽结算：把用户刚拖到的宽度反推成比例并**立即落盘**（跳过防抖），随后按稳态重算一次。
 *
 * 结算读的是外壳 authored 栅格而不是我们刚写出去的 CSS 变量：读自己的写值等于自证读数
 * （INV-4），一旦外壳当帧的几何与我们的写入不同步，落盘的比例就会悄悄偏掉。
 *
 * 中栏收起（含 gui 单栏态）一律不结算：那时中栏列宽被 `!important` 钉成 0，反推出来的
 * 比例不代表任何可见版式，落盘会覆盖用户既有比例（H-5）。
 * @param {Document | null | undefined} doc
 * @returns {number | null} 落盘的比例；无可用 authored 第三轨时为 `null`
 */
export function settleConversationRatioFromAuthoredGeometry(doc) {
  if (doc?.documentElement?.hasAttribute?.(CONVERSATION_COLLAPSED_MARKER) === true) return null
  const frame = readFrame(doc)
  if (!frame) return null
  // 分栏显示态自守卫（M-5）：右栏收起或全屏等非三栏分栏态严禁结算反推落盘
  if (frame.getAttribute?.('data-rightbar-collapsed') === 'true'
    || doc?.querySelector?.('.dshDesktopFrame[data-rightbar-collapsed="true"], [class*="frame"][data-rightbar-collapsed="true"]')) {
    return null
  }
  if (frame.getAttribute?.('data-rightbar-fullscreen') === 'true'
    || doc?.querySelector?.('.dshDesktopFrame[data-rightbar-fullscreen="true"], [class*="frame"][data-rightbar-fullscreen="true"]')
    || isHostRightSidebarFullscreen(doc)) {
    return null
  }
  const viewportW = readFrameWidthPx(doc)
  if (viewportW <= 0) return null
  const layout = computeChromeLayout(doc)
  const { rail, right } = readShellSplitPx(doc)
  const collapsed = layout.collapsed
  const railW = collapsed ? 0 : (rail ?? layout.leftRailW ?? 0)
  const chatWidth = authoredConversationWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    rightTrackPx: right,
    releasedRailPx: collapsed ? (lastGoodLeftRailW || 0) : 0,
  })
  if (chatWidth === null) return null
  const stage = conversationStageWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    railBaselinePx: lastGoodLeftRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
    collapsed,
  })
  if (!(stage > 0)) return null
  const ratio = ratioFromConversationWidth(stage, chatWidth)
  persistChatRatioNow(ratio)
  // 结算即真源：缓存立刻跟上，否则下一次几何同步还会用旧比例（M-3）。
  rememberResolvedRatio(ratio)
  // 结算即回到稳态：比例已等于拖拽结果，重算对可见宽度是恒等变换（无跳变）。
  // 重算失败不吞掉已落盘的比例：下一帧的观察者同步会补上。
  safeDom(() => applyTopbarToggleCssVars(doc))
  return ratio
}

/**
 * 测试专用：复位「迁移已结算」记忆与缓存/基线，避免用例之间互相污染。
 */
export function resetConversationRatioAuthorityForTests() {
  ratioMigrationSettled = false
  shellSplitDragObserved = false
  shellSplitDragObservations = 0
  pluginPanelWidthWrites = 0
  shellPanelWidthBaseline = null
  cachedConversationRatio = null
  cachedConversationRatioRevision = -1
}

/**
 * The rail width the shell itself asked for, read from a source our own
 * stylesheet cannot rewrite.
 *
 * `conversation-box.js` pins the frame's first grid track to
 * `var(--omnimux-sidebar-width)` while the middle column is collapsed, so the
 * sidebar column's measured width is a function of the value we are about to
 * write — a poisoned reading would confirm itself every frame. The frame's
 * inline `grid-template-columns` is authored by the desktop shell and survives
 * our `!important` override (inline style is the declaration, not the computed
 * value), which makes it the authoritative rail width.
 * @param {Document | null | undefined} doc
 * @returns {number | null} rounded px, or null when the shell exposes none.
 */
export function readShellRailWidthPx(doc) {
  return readShellSplitPx(doc).rail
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
  const effectiveIntent = businessForcedLeftCollapse ? true : explicitLeftCollapseIntent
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
      : (readShellRailWidthPx(doc) ?? (lastGoodLeftRailW || 0))
    if (leftRailW >= LEFT_RAIL_MIN_PX) lastGoodLeftRailW = leftRailW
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
  const derivedConversationWidth = deriveConversationWidthPx(doc, collapsed, leftRailW, lastGoodLeftRailW)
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
  // 4) null。`[data-dsh-better-sidebar]` 实测是 0 高 portal 宿主，不能当锚点。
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
    btn.setAttribute('aria-label', '收起侧边栏')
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
    btn.setAttribute('aria-label', '新建会话')
    btn.setAttribute('title', '新建会话')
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
/* 1. 修复创作画布等 Tab 标题文字被关闭按钮“x”遮挡及官方 mask-image 遮罩虚化截断 */
[data-dockkit-strip] [data-dockkit-tab-title],
[class*="_tabTitle"] {
  width: auto !important;
  min-width: max-content !important;
  max-width: 200px !important;
  margin-right: 6px !important;
  padding-right: 0 !important;
  mask-image: none !important;
  -webkit-mask-image: none !important;
  overflow: visible !important;
  white-space: nowrap !important;
}

/* 2. 确保 Tab 容器留足右侧关闭按钮空间与最小呼吸留白 */
[data-dockkit-tab],
[data-dockkit-strip] [role="tab"],
[class*="_tab_"] {
  min-width: max-content !important;
  padding-right: 28px !important;
  position: relative !important;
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
`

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
  const label = collapsed ? '打开侧边栏' : '收起侧边栏'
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
  const TOPBAR_ANCHOR_APPEAR_SELECTOR = '[data-dsh-better-sidebar], [class*="tabBar"], [class*="topStrip"], [class*="logoRow"]'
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
  const TOPBAR_CHROME_SELECTOR = '[data-dsh-better-sidebar], [class*="tabBar"], [class*="topStrip"], [class*="logoRow"], [class*="toggleCluster"], [data-dsh-toggle-cluster], [data-omnimux-sidebar-toggle-topbar], [data-omnimux-topbar-new-session]'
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
    const anchor = doc.querySelector('[data-dsh-better-sidebar]')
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
    for (const bar of doc.querySelectorAll('[data-dsh-better-sidebar] [class*="tabBar"]:not([class*="Plus"])')) {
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
