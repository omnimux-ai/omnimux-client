/**
 * Single authoritative owner of the sidebar "extra rows" block under 新会话.
 *
 * The four OmniMux plugins used to each mount their own MutationObserver on
 * `document.body` (subtree) plus a second observer on the sidebar root plus a
 * 2s retry interval. Any one row's insertion mutated the sidebar root, which
 * re-fired every other plugin's root observer, which re-placed its row, which
 * mutated the root again — an unbounded cross-plugin re-placement cascade that
 * wedged the renderer on load. (Root cause: the sidebar-row mount was
 * copy-pasted into each plugin instead of shared.)
 *
 * This module is the single owner instead. It installs `window.__omnimuxSidebar`
 * at import time (same global-singleton pattern as `__omnimuxStage`) and owns
 * exactly one sidebar-column subtree observer (body only as a boot fallback),
 * one collapsed-attribute observer and one retry interval. Plugins `register()`
 * a row with a fixed `rank`; on every change the coordinator runs a single
 * idempotent `placeAll()` that walks rows in rank order and re-inserts a row
 * only when it is out of place. Because the walker never mutates an
 * already-correct tree, a placement does not re-trigger its own observer, so
 * there is no feedback loop. Product-stage overlays must never be observed.
 *
 * 架构收敛（Architecture Convergence）：
 * 1. 排除核心常驻项：`omnimux-workflow`（项目）、`omnimux-assets`（资产库）、`omnimux-inspiration`（灵感社区）以及 inline 的新建项目，继续挂载在侧栏；
 * 2. 排除技能专家（`omnimux-market`，在底部 footer）；
 * 3. 其余所有插件（包括 Alpha 插件 analytics 以及垂直插件 video, products, clip, apps 等）全部收敛，不再作为独立行渲染在侧边栏；
 * 4. 收敛项的渲染面是官方「更多」菜单（seat `sidebar.panellist.actions`，注册点在 `explore-more-menu.jsx`）：本模块只提供清单真源与激活委托，不再自绘侧栏行或浮动菜单；
 * 5. 清单严格按照产品 Spec 白名单（2 项内置：图像生成、视频剪辑；社媒运营 `omnimux-social` 由插件动态注册为统一入口，内含账号矩阵/内容发布/数据分析/风控守卫/运行环境/本地移动设备管理），带纯矢量 SVG 图标；旧 accounts / publish / pibrowse / forms / social-harvest / apps / device 已退役，数据分析独立入口已合并入社媒运营，产品库已并入资产库，均不再单列；
 * 6. 入口可见性按发布渠道区分：开发版（development）全部保留；正式版（production）只过滤 `isAlphaEntry()` 标为 Alpha 的测试版入口（含 `plugin-lifecycle.json` 与仓外内测入口补集）。
 */

import {
  ALPHA_DESCRIPTION,
  EXPLORE_MENU_ITEMS,
  RELEASE_CHANNEL,
  activeChannel,
  filterExploreItemsForChannel,
  isAlphaEntry,
  isAlphaExploreItem,
  isConvergedEntry,
  isPinnedSidebarEntry,
  registerExploreItemRecord,
  resetExploreRegistryForTests,
  resolveExploreMenuItemsFromRegistry,
  setReleaseChannelForTests,
  subscribeExploreItems,
} from './sidebar-explore-registry.js'
import {
  bindCollapsedNewMenu,
  closeNewMenu,
  computeNewMenuPosition,
  openNewMenu,
  resetCollapsedNewMenuForTests,
} from './sidebar-collapsed-new-menu.js'
import { getForcedWorkbenchFocus } from './workbench/forced-focus.js'

export {
  ALPHA_DESCRIPTION,
  EXPLORE_MENU_ITEMS,
  RELEASE_CHANNEL,
  computeNewMenuPosition,
  filterExploreItemsForChannel,
  isAlphaEntry,
  isAlphaExploreItem,
  isConvergedEntry,
  isPinnedSidebarEntry,
  setReleaseChannelForTests,
  subscribeExploreItems,
}

const ALPHA_STYLES = `
.omnimux-sidebar-alpha-badge {
  flex: none; margin-left: auto; padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px; line-height: 16px; font-weight: 400;
  white-space: nowrap;
}
[data-sidebar-collapsed] .omnimux-sidebar-alpha-badge { display: none; }
[data-release-stage="alpha"] { display: none !important; }
`

/**
 * Annotate the existing entry without changing its activation or auth handlers.
 * @param {string} id
 * @param {HTMLElement} element
 */
function markAlphaEntry(id, element) {
  if (!isAlphaEntry(id)) return
  injectStyles(ALPHA_STYLES, 'omnimux-sidebar-alpha-styles')
  element.dataset.releaseStage = 'alpha'
  element.setAttribute('aria-description', ALPHA_DESCRIPTION)
  element.title = ALPHA_DESCRIPTION
  if (element.querySelector('.omnimux-sidebar-alpha-badge')) return
  const badge = document.createElement('span')
  badge.className = 'omnimux-sidebar-alpha-badge'
  badge.textContent = 'Alpha'
  badge.setAttribute('aria-label', 'Alpha 内测')
  element.append(badge)
}

export const SIDEBAR_GLOBAL_KEY = '__omnimuxSidebar'
export const SIDEBAR_GLOBAL = () => (typeof window !== 'undefined' ? window[SIDEBAR_GLOBAL_KEY] : undefined)

const ROWS = []
const INLINE_ROWS = []
const PINNED_ROWS = new Map()
const CONVERGED_ROWS = new Map()
const seen = new Set()

function isNavRailActive() {
  return typeof document !== 'undefined' && Boolean(document.documentElement?.hasAttribute?.('data-omnimux-nav-rail-active'))
}

/** Coordinator-owned chrome for the inline row (并排「新建会话」). */
const INLINE_STYLES = `
.omnimux-sidebar-inline-row {
  display: flex; align-items: stretch; gap: 8px;
  margin: 0 2px 8px;
}
.omnimux-sidebar-inline-row > .omnimux-sidebar-inline-btn {
  flex: 1 1 0; min-width: 0;
}
.omnimux-sidebar-inline-row > .omnimux-sidebar-inline-new-session {
  flex: 1 1 0; min-width: 0; margin: 0;
}
/* 收起轨 56px、官方加号 36px。并排第二颗会挤爆，改成一份加号 + 菜单。
   display:contents 把 wrapper 拆掉，好让官方 .collapsed .newSession 当列的直接子。
   但不能把展开时的 flex:1 一起带进竖列 —— 否则加号会吃掉 regionArea 的高度，
   变成截图那种竖条。 */
[data-sidebar-collapsed] .omnimux-sidebar-inline-row {
  display: contents;
}
[data-sidebar-collapsed] .omnimux-sidebar-inline-btn {
  display: none !important;
}
[data-sidebar-collapsed] .omnimux-sidebar-inline-row > .omnimux-sidebar-inline-new-session {
  flex: none;
  align-self: flex-start;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  padding: 0;
  margin: 0 0 12px;
}
.omnimux-sidebar-new-menu {
  position: fixed; z-index: 400; min-width: 168px; padding: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-primary, inherit);
}
.omnimux-sidebar-new-menu[hidden] { display: none !important; }
.omnimux-sidebar-new-menu button {
  display: block; width: 100%; box-sizing: border-box;
  margin: 0; padding: 8px 10px; border: 0; border-radius: 8px;
  background: transparent; color: inherit; cursor: pointer;
  font: var(--dsw-font-s-14, 14px/20px system-ui); text-align: left;
}
.omnimux-sidebar-new-menu button:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
`

/** 合并内置白名单与运行时注册项；id 冲突时内置项优先，注册项被忽略。 */
export function resolveExploreMenuItems() {
  return resolveExploreMenuItemsFromRegistry()
}

/**
 * 激活一个菜单项（渲染面为官方「更多」菜单）：
 * 1. 执行 item 特化 action（如有）；
 * 2. 委托调用收敛插件已注册的按钮 click 处理器（保持原有鉴权与逻辑）；
 * 3. 兜底通过 window.__omnimuxWorkbench.open 打开对应的 Workbench Tab。
 * 关菜单由菜单 owner 负责（官方 `onDismiss()`），本函数不碰 DOM。
 */
export function activateExploreItem(item) {
  if (typeof item.action === 'function') {
    const handled = item.action(CONVERGED_ROWS)
    if (handled !== false) {
      return
    }
  }
  const registered = CONVERGED_ROWS.get(item.entryId)
    ?? CONVERGED_ROWS.get(item.pluginId)
  if (registered?.element && typeof registered.element.click === 'function') {
    registered.element.click()
    return
  }
  if (item.tabId && typeof window !== 'undefined' && window.__omnimuxWorkbench?.open) {
    const focus = getForcedWorkbenchFocus()
    window.__omnimuxWorkbench.open({
      tabId: item.tabId,
      title: item.label,
      ...(focus ? { focus } : {}),
    })
  }
}

/**
 * 激活固定导航轨迁移后的一级入口：
 * 优先触发插件原有注册按钮的 click 处理器，保留鉴权、埋点与状态逻辑；
 * 未就绪或未注册时兜底打开对应的全屏 Workbench Tab。
 * @param {string} entryId
 * @param {string} [fallbackTabId]
 * @param {string} [fallbackTitle]
 * @returns {boolean}
 */
export function activatePinnedEntry(entryId, fallbackTabId, fallbackTitle) {
  const registered = typeof entryId === 'string' ? PINNED_ROWS.get(entryId) : undefined
  if (registered?.element && typeof registered.element.click === 'function') {
    registered.element.click()
    return true
  }
  if (fallbackTabId && typeof window !== 'undefined' && typeof window.__omnimuxWorkbench?.open === 'function') {
    window.__omnimuxWorkbench.open({ tabId: fallbackTabId, title: fallbackTitle, focus: 'gui' })
    return true
  }
  return false
}

/** Inner pane/col first; desktop shell wrappers are fallback only. */
function querySidebarColumn() {
  const inner = document.querySelector('[data-pane="sidebar"], [class*="sidebarCol"]')
  if (inner instanceof HTMLElement) return inner
  const shell = document.querySelector('.dshDesktopSidebarSurface, .dshDesktopUpstreamSidebar')
  return shell instanceof HTMLElement ? shell : undefined
}

function sidebarRoot() {
  const column = querySidebarColumn()
  if (!(column instanceof HTMLElement)) return undefined
  const logoOwner = column.querySelector('[class*="logoRow"]')?.parentElement
  return logoOwner ?? (column.firstElementChild instanceof HTMLElement ? column.firstElementChild : undefined)
}

function railCollapsed() {
  return Boolean(document.querySelector('[data-sidebar-collapsed]'))
}

/**
 * Open the collapsed 「新建会话 / 新建项目」 menu anchored to a visible control
 * (topbar new-session icon or rail plus). Returns false when the rail is
 * expanded or the official triggers are missing.
 * @param {HTMLElement | null | undefined} anchor
 * @returns {boolean}
 */
export function openCollapsedNewMenuAt(anchor) {
  if (!(anchor instanceof HTMLElement)) return false
  if (!railCollapsed()) return false
  const root = sidebarRoot()
  const sessionBtn = root ? newSessionButton(root) : undefined
  if (!(sessionBtn instanceof HTMLElement)) return false
  const projectBtn = INLINE_ROWS[0]?.element
  openNewMenu(anchor, sessionBtn, projectBtn instanceof HTMLElement ? projectBtn : null)
  return true
}

function isButtonEl(el) {
  return el instanceof HTMLElement && typeof el.click === 'function' && el.tagName === 'BUTTON'
}

const NEW_SESSION_LABEL_RE = /新会话|新建会话|新对话|新建对话|new session|new chat/i

/**
 * Official 新对话 / New Session control. Never the logoRow brand/logo button:
 * a comma-list querySelector hits `*_brand` first in tree order.
 * @param {Element | null | undefined} el
 */
function looksLikeNewSessionButton(el) {
  if (!isButtonEl(el)) return false
  if (el.hasAttribute('data-omnimux-projects-new-session') || el.hasAttribute('data-omnimux-topbar-new-session')) return false
  const cls = typeof el.className === 'string' ? el.className : String(el.className ?? '')
  if (/(?:^|\s)[\w-]*_brand(?:\s|$)/.test(cls)) return false
  if (/newSession/i.test(cls)) return true
  const aria = el.getAttribute?.('aria-label') || ''
  const text = `${aria} ${el.textContent || ''}`
  return NEW_SESSION_LABEL_RE.test(text)
}

function newSessionButton(root) {
  const nested = root.querySelector('button[class*="newSession"]')
  if (looksLikeNewSessionButton(nested)) return nested
  for (const child of root.children) {
    if (looksLikeNewSessionButton(child)) return child
  }
  const byAria = root.querySelector(
    'button[aria-label="新建会话"], button[aria-label="New Session"], button[aria-label*="新会话"], button[aria-label*="new session" i], button[aria-label*="新对话"], button[aria-label*="新建对话"], button[aria-label*="New chat" i]',
  )
  if (looksLikeNewSessionButton(byAria)) return byAria
  return [...root.querySelectorAll('button')].find((button) => looksLikeNewSessionButton(button))
}

/** Lift a nested control to the `root` child that owns it so insertBefore stays legal. */
function directChildOf(root, node) {
  if (!(node instanceof HTMLElement) || node === root) return undefined
  let current = node
  while (current.parentElement !== null && current.parentElement !== root) {
    current = current.parentElement
  }
  return current.parentElement === root ? current : undefined
}

/** Optional external family rows (taskboard/atb/ssh) that precede our block. */
function externalAnchor(container) {
  return [...container.children].find(
    (el) => el instanceof HTMLElement && el.matches('[data-dsh-taskboard-entry], [data-dsh-atb-entry], [data-dsh-ssh-entry]'),
  )
}

/**
 * 宿主 `ui-sidebar` 全局导航列表（`nav[class*="panelList"]`）。
 * 0.2.2-rc.5 起宿主把顶距（12px）迁到 `.scrollRegion` + `.scrollArea` 首行占位，
 * 面板与「更多」位于 `.panelList`（`gap: 2px`）。将常驻自定义行挂入 `panelList`
 * 头部以复用宿主顶距、行间 `gap: 2px` 与滚动交接；无 `panelList` 时回退到 `.root`。
 */
function findPanelList(root) {
  const nav = root.querySelector('nav[class*="panelList"]')
  return nav instanceof HTMLElement ? nav : undefined
}

function injectStyles(styleText, styleId) {
  if (!styleText) return
  if (document.getElementById(styleId)) return
  const style = document.createElement('style')
  style.id = styleId
  style.textContent = styleText
  document.head.append(style)
}

let waitObserver
let collapsedAttrObserver
let collapsedHost
let retry
let observedRoot
let placeScheduled = false
let placeCount = 0
let placeGeneration = 0

function enqueuePlaceAll() {
  if (placeScheduled) return
  placeScheduled = true
  const generation = placeGeneration
  const enqueue = typeof requestAnimationFrame === 'function'
    ? (fn) => requestAnimationFrame(fn)
    : (fn) => setTimeout(fn, 0)
  enqueue(() => {
    if (generation !== placeGeneration) return
    placeScheduled = false
    runPlaceAll()
  })
}

function bindWaitObserver() {
  const column = querySidebarColumn()
  const target = column instanceof HTMLElement
    ? column
    : (document.body instanceof HTMLElement ? document.body : undefined)
  if (!(target instanceof HTMLElement)) return
  if (observedRoot === target) return
  observedRoot = target
  waitObserver?.disconnect()
  waitObserver = new MutationObserver(() => {
    enqueuePlaceAll()
    if (observedRoot === document.body && sidebarRoot() !== undefined) {
      bindWaitObserver()
    }
  })
  waitObserver.observe(target, { childList: true, subtree: true })
}

function collapsedHostNode() {
  const column = querySidebarColumn()
  if (column instanceof HTMLElement) {
    const marked = column.closest('[data-sidebar-collapsed]')
    if (marked instanceof HTMLElement) return marked
    if (column.parentElement instanceof HTMLElement) return column.parentElement
    const slot = column.closest('[data-slot="root"]')
    if (slot instanceof HTMLElement) return slot
  }
  const marked = document.querySelector('[data-sidebar-collapsed]')
  if (marked instanceof HTMLElement) return marked
  const slot = document.querySelector('[data-slot="root"]')
  if (slot instanceof HTMLElement) return slot
  return undefined
}

function bindCollapsedAttrObserver() {
  const host = collapsedHostNode()
  if (!(host instanceof HTMLElement)) return
  if (host === collapsedHost) return
  collapsedHost = host
  collapsedAttrObserver?.disconnect()
  collapsedAttrObserver = new MutationObserver(() => { runPlaceAll() })
  const subtree = host.matches('[data-slot="root"]') && !host.hasAttribute('data-sidebar-collapsed')
  collapsedAttrObserver.observe(host, {
    attributes: true,
    attributeFilter: ['data-sidebar-collapsed'],
    subtree,
  })
}

function runPlaceAll() {
  placeCount += 1
  bindWaitObserver()
  bindCollapsedAttrObserver()
  const root = sidebarRoot()
  if (root === undefined) return
  placeBelow(root)
  placeInline(root)
  if (!railCollapsed()) closeNewMenu()
}

/**
 * Below rows：按 rank 升序挂载。
 * 优先挂进宿主 `nav[class*="panelList"]` 头部（「更多」与隐藏面板行之前），
 * 复用宿主顶距、行间 `gap: 2px` 及滚动交接；无 `panelList` 时回退到「新建会话」下方。
 */
function placeBelow(root) {
  const sorted = [...ROWS].sort((a, b) => a.rank - b.rank)
  if (sorted.length === 0) return
  if (isNavRailActive()) {
    for (const row of sorted) {
      if (row.element.parentElement !== null) row.element.remove()
    }
    return
  }
  const panelList = findPanelList(root)
  const container = panelList ?? root
  let anchor = panelList ? null : directChildOf(root, newSessionButton(root))
  if (!panelList && anchor === undefined) return
  let slotExternal = true
  for (const row of sorted) {
    if (row.rank >= 3 && slotExternal) {
      const ext = externalAnchor(container)
      if (ext instanceof HTMLElement) anchor = ext
      slotExternal = false
    }
    const el = row.element
    if (anchor === null) {
      if (el.parentElement === container && el.previousElementSibling === null) {
        anchor = el
        continue
      }
      container.insertBefore(el, container.firstElementChild)
      anchor = el
      continue
    }
    if (el.parentElement === container && el.previousElementSibling === anchor) {
      anchor = el
      continue
    }
    container.insertBefore(el, anchor.nextElementSibling ?? null)
    anchor = el
  }
}

/**
 * Inline rows：与「新建会话」并排。用一个 coordinator 自有的 wrapper 包裹
 * 新建会话按钮 + inline 按钮。
 */
function placeInline(root) {
  if (INLINE_ROWS.length === 0) return
  const session = newSessionButton(root)
  if (isNavRailActive()) {
    const existingWrapper = root.querySelector('[data-omnimux-inline-row]')
    if (existingWrapper instanceof HTMLElement) {
      if (session instanceof HTMLElement && session.parentElement === existingWrapper) {
        session.classList.remove('omnimux-sidebar-inline-new-session')
        existingWrapper.before(session)
      }
      existingWrapper.remove()
    }
    for (const row of INLINE_ROWS) {
      if (row.element.parentElement !== null) row.element.remove()
    }
    closeNewMenu()
    return
  }
  if (session === undefined || session.parentElement === null) return
  let wrapper = root.querySelector('[data-omnimux-inline-row]')
  if (!(wrapper instanceof HTMLElement)) {
    wrapper = document.createElement('div')
    wrapper.dataset.omnimuxInlineRow = ''
    wrapper.className = 'omnimux-sidebar-inline-row'
    session.before(wrapper)
    wrapper.append(session)
  } else if (session.parentElement !== wrapper) {
    wrapper.append(session)
  }
  session.classList.add('omnimux-sidebar-inline-new-session')
  let prev = session
  for (const row of INLINE_ROWS) {
    const el = row.element
    if (el.parentElement === wrapper && el.previousElementSibling === prev) {
      prev = el
      continue
    }
    wrapper.insertBefore(el, prev.nextElementSibling ?? null)
    prev = el
  }
  bindCollapsedNewMenu(session, {
    isCollapsed: railCollapsed,
    getProjectButton: () => INLINE_ROWS[0]?.element,
  })
}

function createApi() {
  return {
    register(row) {
      const id = row.id
      if (seen.has(id)) return () => {}
      seen.add(id)

      // kind:'inline' → 并排「新建会话」
      if (row.kind === 'inline') {
        if (row.styles) injectStyles(row.styles, row.styleId)
        const element = row.create()
        markAlphaEntry(id, element)
        injectStyles(INLINE_STYLES, 'omnimux-sidebar-inline-styles')
        element.classList.add('omnimux-sidebar-inline-btn')
        INLINE_ROWS.push({ id, element })
        runPlaceAll()
        return () => {
          const i = INLINE_ROWS.findIndex((r) => r.id === id)
          if (i >= 0) INLINE_ROWS.splice(i, 1)
          seen.delete(id)
          element.remove()
          runPlaceAll()
        }
      }

      // 正式版渠道只暴露非 Alpha 入口：Alpha 插件在发布包里通常已不加载，
      // 这里兜底不创建元素、不挂载、不进「更多」菜单（开发版照旧全开）。
      if (activeChannel() === 'production' && isAlphaEntry(id)) {
        // 不创建元素、不挂载、不进「更多」菜单；注销时清掉 seen 以保持幂等。
        return () => { seen.delete(id) }
      }

      // 收敛至探索菜单的插件：包含所有 Alpha 内测插件与垂直插件
      // 不再作为独立行渲染在侧边栏，收敛记录到 CONVERGED_ROWS 便于探索菜单委托激活
      if (isAlphaEntry(id) || isConvergedEntry(id)) {
        if (row.styles) injectStyles(row.styles, row.styleId)
        const element = row.create()
        markAlphaEntry(id, element)
        CONVERGED_ROWS.set(id, { id, row, element })
        return () => {
          CONVERGED_ROWS.delete(id)
          seen.delete(id)
          element.remove()
        }
      }

      // 核心常驻项（omnimux-workflow, omnimux-assets, omnimux-inspiration）及普通 below 行
      if (row.styles) injectStyles(row.styles, row.styleId)
      const element = row.create()
      markAlphaEntry(id, element)
      const entry = { id, rank: row.rank, element }
      ROWS.push(entry)
      PINNED_ROWS.set(id, entry)
      runPlaceAll()
      return () => {
        const i = ROWS.findIndex((r) => r.id === id)
        if (i >= 0) ROWS.splice(i, 1)
        PINNED_ROWS.delete(id)
        seen.delete(id)
        element.remove()
        runPlaceAll()
      }
    },
    place: runPlaceAll,
    activatePinnedEntry,
    registerExploreItem: registerExploreItemRecord,
    /**
     * Alpha 判定与统一内测说明（只读）：
     * 插件自行注册到官方「更多」菜单的行（如 omnimux-avatar）用它们渲染与中枢清单
     * 一致的 Alpha 角标，避免复制第二份 Alpha 名单或另写文案。
     */
    isAlphaEntry,
    alphaDescription: ALPHA_DESCRIPTION,
  }
}

function install() {
  const existing = SIDEBAR_GLOBAL()
  if (existing) return existing
  const api = createApi()
  waitObserver?.disconnect()
  collapsedAttrObserver?.disconnect()
  collapsedHost = undefined
  observedRoot = undefined
  placeScheduled = false
  placeCount = 0
  placeGeneration += 1
  bindWaitObserver()
  bindCollapsedAttrObserver()
  retry = setInterval(() => {
    runPlaceAll()
    if (sidebarRoot() !== undefined) {
      clearInterval(retry)
      retry = undefined
    }
  }, 2000)
  Object.defineProperty(window, SIDEBAR_GLOBAL_KEY, { value: api, configurable: true })
  const EventCtor = typeof window.Event === 'function' ? window.Event : (typeof Event === 'function' ? Event : undefined)
  if (typeof window.dispatchEvent === 'function' && EventCtor) {
    window.dispatchEvent(new EventCtor('omnimux:sidebar-ready'))
  }
  return api
}

/** Call at module top level of the hub client (mirrors installStageGlobal). */
export function installSidebarGlobal() {
  return install()
}

/** Test-only: node currently observed for extra-row placement. */
export function getSidebarObserverTargetForTests() {
  return observedRoot
}

export function getPlaceCountForTests() {
  return placeCount
}

export function getConvergedRowsForTests() {
  return CONVERGED_ROWS
}

export function getPinnedRowsForTests() {
  return PINNED_ROWS
}

/**
 * Test-only: drop the singleton so a later case can re-install against a new DOM.
 * Not exposed on the window global.
 */
export function resetSidebarCoordinatorForTests() {
  resetExploreRegistryForTests()
  waitObserver?.disconnect()
  collapsedAttrObserver?.disconnect()
  waitObserver = undefined
  collapsedAttrObserver = undefined
  collapsedHost = undefined
  observedRoot = undefined
  placeScheduled = false
  placeCount = 0
  placeGeneration += 1
  if (retry) {
    clearInterval(retry)
    retry = undefined
  }
  ROWS.length = 0
  INLINE_ROWS.length = 0
  PINNED_ROWS.clear()
  CONVERGED_ROWS.clear()
  seen.clear()
  resetCollapsedNewMenuForTests()
  if (typeof window !== 'undefined') {
    try {
      delete window[SIDEBAR_GLOBAL_KEY]
    } catch {
      window[SIDEBAR_GLOBAL_KEY] = undefined
    }
  }
}
