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
 * 3. 其余所有插件（包括 Alpha 插件 accounts, publish, analytics 以及垂直插件 video, products, device, clip, apps 等）全部收敛，不再作为独立行渲染在侧边栏；
 * 4. 收敛项的渲染面是官方「更多」菜单（seat `sidebar.panellist.actions`，注册点在 `explore-more-menu.jsx`）：本模块只提供清单真源与激活委托，不再自绘侧栏行或浮动菜单；
 * 5. 清单严格按照产品 Spec 白名单（7项：应用、图像生成、视频剪辑、发布、账号、手机管理、数据分析），带纯矢量 SVG 图标；自动化、任务表单与社交采收已退役，产品库已并入资产库，均不再单列；
 * 6. 入口可见性按发布渠道区分：开发版（development）全部保留；正式版（production）只过滤 `isAlphaEntry()` 标为 Alpha 的测试版入口（含 `plugin-lifecycle.json` 与仓外内测入口补集）。
 */

import pluginLifecycle from '../plugin-lifecycle.json' with { type: 'json' }
import releaseChannel from '../release-channel.json' with { type: 'json' }
import { triggerClick } from './sidebar-toggle-topbar.js'
import { getForcedWorkbenchFocus } from './workbench/forced-focus.js'

/** Alpha 内测说明：侧栏行与官方「更多」菜单行共用同一份文案真源。 */
export const ALPHA_DESCRIPTION = 'Alpha 内测：开发阶段优先完善非 Alpha 功能；正式版不包含此功能。'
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
 * 仓外内测入口补集：尚未迁入 `plugins/plugins/` 的内测插件不能写入
 * `plugin-lifecycle.json`（桌面预设打包 `stage-preset-profile.ts` 要求
 * lifecycle 中每个键都对应仓内源码目录），统一在此并入 `isAlphaEntry()`，
 * 让官方「更多」菜单与插件自注册行（经 `window.__omnimuxSidebar.isAlphaEntry`）
 * 共享同一套 Alpha 判定与正式版渠道过滤。
 */
const EXTERNAL_ALPHA_PLUGINS = new Set([
  'omnimux-device',
  'omnimux-avatar',
])

/**
 * Alpha 判定：入口 id（`omnimux-<plugin>-entry`）或插件 id 都接受。
 * 运行时注册项可以没有 `entryId`，非字符串一律视为非 Alpha，不抛错。
 * @param {unknown} id
 * @returns {boolean}
 */
export function isAlphaEntry(id) {
  if (typeof id !== 'string' || id === '') return false
  const pluginId = id.endsWith('-entry') ? id.slice(0, -6) : id
  return pluginLifecycle[pluginId]?.stage === 'alpha' || EXTERNAL_ALPHA_PLUGINS.has(pluginId)
}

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

/**
 * 发布渠道单一真源：源码与开发目标为 `development`，发布入口把
 * `src/release-channel.json` 写成 `production`（客户端构建时随包内联）。
 * 与 `src/gate/guard.js` 的 Alpha 工具门控读同一份文件，不建第二套渠道判断。
 * 未知/缺失渠道按 fail-closed 当 `production`（宁可对用户隐藏 Alpha，也不静默暴露）。
 */
export const RELEASE_CHANNEL = releaseChannel?.channel === 'development' ? 'development' : 'production'

/** 测试钩子：仅用于单测切换渠道，运行时必须为 null。 */
let channelForTests = null
function activeChannel() {
  return channelForTests ?? RELEASE_CHANNEL
}
export function setReleaseChannelForTests(channel) {
  channelForTests = channel === 'production' || channel === 'development' ? channel : null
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

/** 核心常驻侧栏项白名单（除 inline 新建项目外） */
const PINNED_ENTRY_PREFIXES = ['omnimux-workflow', 'omnimux-market', 'omnimux-assets', 'omnimux-inspiration', 'omnimux-avatar']

export function isPinnedSidebarEntry(id) {
  const pluginId = id.endsWith('-entry') ? id.slice(0, -6) : id
  return PINNED_ENTRY_PREFIXES.includes(pluginId) || PINNED_ENTRY_PREFIXES.includes(id)
}

/**
 * 判断是否应收敛到官方「更多」菜单，不再作为独立行渲染在侧边栏。
 * 排除核心常驻项（workflow, market, assets, inspiration, avatar）和非 omnimux 夹具；
 * 其余所有 omnimux 功能插件均收敛。
 */
export function isConvergedEntry(id) {
  if (isPinnedSidebarEntry(id)) return false
  const pluginId = id.endsWith('-entry') ? id.slice(0, -6) : id
  // 白名单是单一真源，避免两处清单漂移。
  if (PINNED_ENTRY_PREFIXES.includes(pluginId)) return false
  if (id.startsWith('omnimux-') || pluginId.startsWith('omnimux-')) {
    return true
  }
  return false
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

/**
 * 探索菜单项白名单（7项，逐字锁定）：
 * 应用、图像生成、视频剪辑、发布、账号、手机管理、数据分析
 * （自动化、任务表单、社交采收已退役；产品库已并入资产库，均不再单列）
 * 统一带纯矢量 SVG 图标，严禁 Emoji、零冗余徽章、零副标题、零同义重复。
 * 产品库已并入资产库（specs/products-into-assets.spec.md），不再单独占一项。
 */
export const EXPLORE_MENU_ITEMS = [
  {
    id: 'apps',
    pluginId: 'omnimux-apps',
    entryId: 'omnimux-apps-entry',
    label: '应用',
    tabId: 'omnimux:apps',
    action: (converged) => {
      const el = converged.get('omnimux-apps-entry')?.element
      if (el && typeof el.click === 'function') {
        el.click()
        return true
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('omnimux-app-open', { detail: { id: 'apps' } }))
      }
      return true
    },
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="1.5" width="5" height="5" rx="1"/><rect x="9.5" y="1.5" width="5" height="5" rx="1"/><rect x="1.5" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/></svg>',
  },
  {
    id: 'image-generation',
    label: '图像生成',
    tabId: 'omnimux:media-viewer',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2"/><circle cx="5.5" cy="6" r="1.2"/><path d="m2.5 12 3.8-3.8 2.6 2.6 2.2-2.2 2.4 2.4"/></svg>',
  },
  {
    id: 'clip',
    pluginId: 'omnimux-clip',
    entryId: 'omnimux-clip-entry',
    label: '视频剪辑',
    tabId: 'omnimux-clip:studio',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.75"/><path d="M6.4 5.6v4.8L10.6 8 6.4 5.6Z" fill="currentColor" stroke="none"/></svg>',
    dividerAfter: true,
  },
  {
    id: 'publish',
    pluginId: 'omnimux-publish',
    entryId: 'omnimux-publish-entry',
    label: '发布',
    tabId: 'omnimux-publish:library',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 1.5 7 9M14.5 1.5 10 14.5l-3-4.5-4.5-3 12-5.5z"/></svg>',
  },
  {
    id: 'accounts',
    pluginId: 'omnimux-accounts',
    entryId: 'omnimux-accounts-entry',
    label: '账号',
    tabId: 'omnimux-accounts:library',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="5" r="3"/><path d="M2.5 14a5.5 5.5 0 0 1 11 0"/></svg>',
  },
  {
    id: 'device',
    pluginId: 'omnimux-device',
    entryId: 'omnimux-device-entry',
    label: '移动设备',
    tabId: 'omnimux-device:library',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="2"/><circle cx="8" cy="11.5" r="0.75" fill="currentColor" stroke="none"/></svg>',
    dividerAfter: true,
  },
  {
    id: 'analytics',
    pluginId: 'omnimux-analytics',
    entryId: 'omnimux-analytics-entry',
    label: '数据分析',
    tabId: 'omnimux-analytics:library',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 14h12"/><path d="M4 11l3-4 3 2 4-5"/></svg>',
  },
]

/**
 * 运行时注册的菜单项（第三方 / 个人插件经 `registerExploreItem` 注册），
 * 渲染面是官方「更多」菜单（`sidebar.panellist.actions`）。
 * 内置白名单保持只读；未注册即不渲染 —— 产品基线不会出现指向未安装插件的死条目。
 */
const EXTRA_EXPLORE_ITEMS = []
const EXPLORE_ITEM_LISTENERS = new Set()

function notifyExploreItemsChanged() {
  for (const listener of [...EXPLORE_ITEM_LISTENERS]) {
    try {
      listener()
    } catch (error) {
      console.debug('[omnimux-sidebar-coordinator] explore item listener failed', error)
    }
  }
}

/**
 * 订阅运行期扩展「更多」菜单清单变化（注册 / 注销时触发，供固定左侧导航轨增量刷新）。
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeExploreItems(listener) {
  if (typeof listener !== 'function') return () => {}
  EXPLORE_ITEM_LISTENERS.add(listener)
  return () => {
    EXPLORE_ITEM_LISTENERS.delete(listener)
  }
}

/** 菜单项身份键：非空字符串 id，其余一律视为非法。 */
function exploreItemId(item) {
  return typeof item?.id === 'string' ? item.id.trim() : ''
}

/** 最小形状校验：缺 id / label / iconSvg 一律拒绝，非法输入不抛错。 */
function isValidExploreItem(item) {
  if (!item || typeof item !== 'object') return false
  if (!exploreItemId(item)) return false
  if (typeof item.label !== 'string' || !item.label.trim()) return false
  if (typeof item.iconSvg !== 'string' || !item.iconSvg.trim()) return false
  return true
}

/**
 * 按发布渠道过滤入口：正式版只过滤 `isAlphaEntry()` 标为 Alpha 的
 * 测试版入口（含 `plugin-lifecycle.json` 与仓外内测入口补集），其余保留；开发版全部保留。
 * 判定复用 `isAlphaEntry()`，不维护第二份 Alpha 名单。
 * @template {{ id?: string, entryId?: string, pluginId?: string }} T
 * @param {T[]} items
 * @param {'development' | 'production'} [channel]
 * @returns {T[]}
 */
export function isAlphaExploreItem(item) {
  const tabPluginId = typeof item?.tabId === 'string' && item.tabId.includes(':')
    ? item.tabId.split(':')[0]
    : null
  return Boolean(
    isAlphaEntry(item?.entryId)
    || isAlphaEntry(item?.pluginId)
    || isAlphaEntry(tabPluginId)
    || isAlphaEntry(item?.id)
  )
}

export function filterExploreItemsForChannel(items, channel = activeChannel()) {
  if (channel !== 'production') return items
  return items.filter((item) => !isAlphaExploreItem(item))
}

/** 合并内置白名单与运行时注册项；id 冲突时内置项优先，注册项被忽略。 */
export function resolveExploreMenuItems() {
  const builtin = new Set(EXPLORE_MENU_ITEMS.map((item) => item.id))
  return filterExploreItemsForChannel([
    ...EXPLORE_MENU_ITEMS,
    ...EXTRA_EXPLORE_ITEMS.filter((item) => !builtin.has(item.id)),
  ])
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

function sessionLabel(button) {
  const raw = button?.getAttribute?.('aria-label') || button?.textContent || ''
  const text = String(raw).trim()
  if (/new session/i.test(text)) return 'New Session'
  if (/新对话|新建对话/i.test(text)) return '新对话'
  if (text) return text
  return '新对话'
}

function projectLabel(button) {
  const raw = button?.getAttribute?.('aria-label') || button?.textContent || ''
  const text = String(raw).trim()
  if (/new project/i.test(text)) return 'New Project'
  if (text) return text
  return '新建项目'
}

let skipNextCollapsedClick = false
let menuDocCleanup

function closeNewMenu() {
  menuDocCleanup?.()
  menuDocCleanup = undefined
  document.getElementById('omnimux-sidebar-new-menu')?.remove()
}

/**
 * Place the collapsed new-menu under (preferred) or beside the anchor.
 * Topbar cluster anchors must not use the hidden rail button's rect — that
 * left the menu floating far from the visible control ("分裂").
 * @param {HTMLElement} anchor
 * @returns {{ left: number, top: number }}
 */
export function computeNewMenuPosition(anchor, viewport = typeof window !== 'undefined' ? window : undefined) {
  const rect = anchor.getBoundingClientRect()
  const vw = viewport?.innerWidth ?? 1280
  const vh = viewport?.innerHeight ?? 800
  const menuW = 180
  const menuH = 96
  const gap = 6
  let left = Math.round(rect.left)
  let top = Math.round(rect.bottom + gap)
  if (left + menuW > vw - 8) left = Math.max(8, vw - menuW - 8)
  if (left < 8) left = 8
  if (top + menuH > vh - 8) {
    top = Math.max(8, Math.round(rect.top - menuH - gap))
  }
  return { left, top }
}

function openNewMenu(anchor, sessionBtn, projectBtn) {
  closeNewMenu()
  const menu = document.createElement('div')
  menu.id = 'omnimux-sidebar-new-menu'
  menu.className = 'omnimux-sidebar-new-menu'
  menu.setAttribute('role', 'menu')
  const sessionItem = document.createElement('button')
  sessionItem.type = 'button'
  sessionItem.setAttribute('role', 'menuitem')
  sessionItem.textContent = sessionLabel(sessionBtn)
  sessionItem.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closeNewMenu()
    skipNextCollapsedClick = true
    sessionBtn.click()
  })
  const projectItem = document.createElement('button')
  projectItem.type = 'button'
  projectItem.setAttribute('role', 'menuitem')
  projectItem.textContent = projectLabel(projectBtn)
  projectItem.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closeNewMenu()
    projectBtn.click()
  })
  menu.append(sessionItem, projectItem)
  document.body.append(menu)
  const { left, top } = computeNewMenuPosition(anchor)
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  const onDoc = (event) => {
    if (menu.contains(event.target) || event.target === anchor) return
    if (event.target instanceof Element && event.target.closest?.('[data-omnimux-topbar-new-session="1"]') === anchor) return
    closeNewMenu()
  }
  const onKey = (event) => {
    if (event.key !== 'Escape') return
    closeNewMenu()
  }
  document.addEventListener('mousedown', onDoc, true)
  document.addEventListener('keydown', onKey, true)
  menuDocCleanup = () => {
    document.removeEventListener('mousedown', onDoc, true)
    document.removeEventListener('keydown', onKey, true)
  }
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
  const projectBtn = INLINE_ROWS[0]?.element
  if (!(sessionBtn instanceof HTMLElement)) return false
  if (!(projectBtn instanceof HTMLElement)) {
    closeNewMenu()
    const menu = document.createElement('div')
    menu.id = 'omnimux-sidebar-new-menu'
    menu.className = 'omnimux-sidebar-new-menu'
    menu.setAttribute('role', 'menu')
    const sessionItem = document.createElement('button')
    sessionItem.type = 'button'
    sessionItem.setAttribute('role', 'menuitem')
    sessionItem.textContent = sessionLabel(sessionBtn)
    sessionItem.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeNewMenu()
      skipNextCollapsedClick = true
      triggerClick(sessionBtn)
    })
    menu.append(sessionItem)
    document.body.append(menu)
    const { left, top } = computeNewMenuPosition(anchor)
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
    const onDoc = (event) => {
      if (menu.contains(event.target) || event.target === anchor) return
      closeNewMenu()
    }
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      closeNewMenu()
    }
    document.addEventListener('mousedown', onDoc, true)
    document.addEventListener('keydown', onKey, true)
    menuDocCleanup = () => {
      document.removeEventListener('mousedown', onDoc, true)
      document.removeEventListener('keydown', onKey, true)
    }
    return true
  }
  openNewMenu(anchor, sessionBtn, projectBtn)
  return true
}

function onCollapsedNewSessionClick(event) {
  if (skipNextCollapsedClick) {
    skipNextCollapsedClick = false
    return
  }
  if (!railCollapsed()) return
  const projectBtn = INLINE_ROWS[0]?.element
  if (!(projectBtn instanceof HTMLElement)) return
  event.preventDefault()
  event.stopPropagation()
  const sessionBtn = event.currentTarget
  if (!(sessionBtn instanceof HTMLElement)) return
  openNewMenu(sessionBtn, sessionBtn, projectBtn)
}

function bindCollapsedNewMenu(sessionBtn) {
  if (!(sessionBtn instanceof HTMLElement)) return
  if (sessionBtn.dataset.omnimuxCollapsedMenu === '1') return
  sessionBtn.dataset.omnimuxCollapsedMenu = '1'
  sessionBtn.addEventListener('click', onCollapsedNewSessionClick, true)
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
 * 头部以复用宿主顶距、行距与滚动交接；旧宿主缺失时回退到 `.root`。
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
  bindCollapsedNewMenu(session)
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
      if (isAlphaEntry(id)) {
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

      if (isConvergedEntry(id)) {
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
    /**
     * 把一项注册进官方「更多」菜单（第三方 / 个人插件唯一合法入口，替代自挂一级行）。
     * 非法形状或与内置 id 冲突时不注册且不抛错；返回注销函数。
     * 只接受白名单字段（id / label / iconSvg / tabId / action）：注册项不得借
     * `entryId` / `pluginId` 委托到已挂载行，避免冒充其它插件的入口。
     * 注册 / 注销只改集合，不碰 DOM：官方菜单每次展开重新挂载即读取最新集合。
     */
    registerExploreItem(item) {
      if (!isValidExploreItem(item)) return () => {}
      const id = exploreItemId(item)
      if (EXPLORE_MENU_ITEMS.some((builtin) => builtin.id === id)) return () => {}
      const previous = EXTRA_EXPLORE_ITEMS.findIndex((extra) => extra.id === id)
      if (previous >= 0) EXTRA_EXPLORE_ITEMS.splice(previous, 1)
      const record = { id, label: item.label, iconSvg: item.iconSvg }
      if (typeof item.tabId === 'string' && item.tabId.trim()) record.tabId = item.tabId
      if (typeof item.action === 'function') record.action = item.action
      EXTRA_EXPLORE_ITEMS.push(record)
      notifyExploreItemsChanged()
      return () => {
        const index = EXTRA_EXPLORE_ITEMS.indexOf(record)
        if (index >= 0) {
          EXTRA_EXPLORE_ITEMS.splice(index, 1)
          notifyExploreItemsChanged()
        }
      }
    },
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
  channelForTests = null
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
  EXTRA_EXPLORE_ITEMS.length = 0
  EXPLORE_ITEM_LISTENERS.clear()
  seen.clear()
  closeNewMenu()
  if (typeof window !== 'undefined') {
    try {
      delete window[SIDEBAR_GLOBAL_KEY]
    } catch {
      window[SIDEBAR_GLOBAL_KEY] = undefined
    }
  }
}
