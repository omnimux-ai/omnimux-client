import { safeDom } from './dom-click.js'
import {
  LEFT_COLLAPSED_HTML_ATTR,
  NAV_RAIL_WIDTH_FALLBACK_PX,
  NEW_SESSION_ARIA_LABELS,
  PROJECTS_NEW_SESSION_ATTR,
  SIDEBAR_TOGGLE_TOPBAR_ATTR,
  TOGGLE_ARIA_LABELS,
  TOPBAR_NEW_SESSION_ATTR,
} from './sidebar-topbar-constants.js'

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
 * @param {Document | null | undefined} doc
 * @returns {HTMLElement[]}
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
    doc.querySelector?.('[data-dragging]'),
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
export function isEffectivelyLeftCollapsed(doc) {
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
  if (width <= 0 || height <= 0) return false
  const vw = Number(win?.innerWidth) || 0
  const vh = Number(win?.innerHeight) || 0
  if (!vw || !vh) return true
  const right = typeof rect.right === 'number' ? rect.right : left + width
  const bottom = typeof rect.bottom === 'number' ? rect.bottom : top + height
  return right > 0 && bottom > 0 && left < vw && top < vh
}

/**
 * 原生控件是否可见。真实浏览器按自身 rect + 祖先显隐判定；jsdom / 尚未布局
 * （rect 全 0）时按最近容器判定，但自身 display:none / visibility:hidden 仍必须先被拦掉。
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
