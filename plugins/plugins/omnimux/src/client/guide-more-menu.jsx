/**
 * 右侧栏引导页「更多工具」菜单注册点（seat `sidebar.right.tab.guide.actions`）。
 *
 * 宿主 `ui-entry-customization` 在 `region === 'rightbar'` 下只渲染「浏览更多插件」
 * 与「创建你的插件」；退役 `dsh-better-sidebar` 后，已注册的 OmniMux 工作台与
 * 第三方扩展页签不会再自动进入右侧栏引导页的「更多工具」菜单。本模块以负数 `order`
 * 注册到该 root list seat，动态汇聚：
 *   1. 宿主传来的未固定引导卡片（`entry.pinned === false`）；
 *   2. `sidebarRightTabs` 中已注册的扩展页签（无 `patterns`、`priority === 'extension'`、
 *      未声明 `guide` 卡片、非 `guide` 本身、且经发布渠道 Alpha 过滤）。
 *
 * 依赖注入：官方 `MenuItemButton` 由调用方（`index.js` 的 `apply()`）传入，
 * 不得顶层 import `@deepseek-ai/dsh-client-ui-primitives`。
 */
import { useEffect, useState } from 'react'
import { NAV_RAIL_TOP_ITEMS } from './nav-rail-constants.js'
import { OFFICIAL_PANEL_ICON_SVG } from './nav-rail-pins.js'
import {
  ALPHA_DESCRIPTION,
  activeChannel,
  isAlphaEntry,
  resolveExploreMenuItemsFromRegistry as resolveExploreMenuItems,
  subscribeExploreItems,
} from './sidebar-explore-registry.js'
import { getWorkbenchSidebarRight, getWorkbenchSidebarRightTabs } from './workbench/host-adapter.js'

/** 官方右侧栏引导页「更多工具」菜单的 seat 名（root 作用域 list）。 */
export const GUIDE_MORE_MENU_SLOT = 'sidebar.right.tab.guide.actions'
/** 本仓在该 seat 上的唯一注册 id。 */
export const GUIDE_MORE_MENU_ID = 'omnimux-guide-tools'
/** 排序早于官方 `entry-customization`（未声明 order 默认 0）。 */
export const GUIDE_MORE_MENU_ORDER = -10

/** 已知但无左侧栏图标真源的内置工作台页签矢量图标（14×14 纯描边 SVG）。 */
const KNOWN_TAB_ICONS = new Map([
  [
    'omnimux-workflow:canvas',
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.75" y="2.25" width="4.5" height="4.5" rx="1"/><rect x="9.75" y="2.25" width="4.5" height="4.5" rx="1"/><rect x="5.75" y="9.25" width="4.5" height="4.5" rx="1"/><path d="M6.25 4.5h3.5M4 6.75v1.25c0 .7.55 1.25 1.25 1.25H6.5M12 6.75v1.25c0 .7-.55 1.25-1.25 1.25H9.5"/></svg>',
  ],
  [
    'omnimux:asset-hub',
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2 14 5.2 8 8.4 2 5.2 8 2Z"/><path d="m2 8 6 3.2L14 8"/><path d="m2 10.8 6 3.2 6-3.2"/></svg>',
  ],
  [
    'omnimux-workflow:app',
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 5.75h12"/><path d="m6.5 9.25 1.5-1.5 1.5 1.5M8 7.75v3.5"/></svg>',
  ],
])

/** 工具展示优先级：常用创作与会话工作台在前，一级模块其次，其余扩展按注册顺序排列。 */
const TOOL_ORDER_RANK = new Map([
  ['omnimux-workflow:canvas', 10],
  ['omnimux:media-viewer', 20],
  ['omnimux-clip:studio', 30],
  ['omnimux:asset-hub', 40],
  ['omnimux-workflow:library', 50],
  ['omnimux-assets:library', 60],
  ['omnimux-market:plaza', 70],
  ['omnimux-inspiration:library', 80],
])

const NO_TABS = Object.freeze([])

function isRenderableComponent(value) {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null && typeof value.$$typeof === 'symbol'
}

function isEnLocale(doc) {
  const target = doc || (typeof document !== 'undefined' ? document : null)
  return Boolean(target?.documentElement?.lang?.toLowerCase().startsWith('en'))
}

function pluginPrefixOfKind(kind) {
  return typeof kind === 'string' && kind.includes(':') ? kind.split(':')[0] : kind
}

function isAlphaKind(kind) {
  const prefix = pluginPrefixOfKind(kind)
  return Boolean(isAlphaEntry(prefix) || isAlphaEntry(kind))
}

function safeResolveTitle(definition) {
  if (typeof definition?.title === 'function') {
    try {
      const value = definition.title('')
      if (typeof value === 'string' && value.trim()) return value.trim()
    } catch (error) {
      console.debug('[omnimux-guide-more-menu] title lookup failed for', definition?.kind, error)
    }
  } else if (typeof definition?.title === 'string' && definition.title.trim()) {
    return definition.title.trim()
  }
  return definition?.kind ?? ''
}

function resolveExploreItemsSafe(exploreItems) {
  if (Array.isArray(exploreItems)) return exploreItems
  return resolveExploreMenuItems()
}

/**
 * 为某个 tab kind 查找 14×14 单色矢量图标（依次匹配探索清单、左轨一级入口、已知工作台映射、通用面板图标）。
 * @param {string} kind
 * @param {readonly { tabId?: string, iconSvg?: string }[]} [exploreItems]
 * @returns {string}
 */
export function resolveGuideToolIconSvg(kind, exploreItems) {
  if (typeof kind === 'string' && kind) {
    const items = resolveExploreItemsSafe(exploreItems)
    const fromExplore = items.find((item) => item?.tabId === kind && typeof item.iconSvg === 'string' && item.iconSvg.trim())
    if (fromExplore) return fromExplore.iconSvg
    const fromRail = NAV_RAIL_TOP_ITEMS.find((item) => item?.tabId === kind && typeof item.iconSvg === 'string' && item.iconSvg.trim())
    if (fromRail) return fromRail.iconSvg
    const fromKnown = KNOWN_TAB_ICONS.get(kind)
    if (fromKnown) return fromKnown
  }
  return OFFICIAL_PANEL_ICON_SVG
}

function resolveGuideEntryKind(entryId, defs) {
  let matched = ''
  for (const def of defs) {
    const candidate = typeof def?.kind === 'string' ? def.kind.trim() : ''
    if (!candidate) continue
    if (entryId === candidate || entryId.startsWith(`${candidate}:`)) {
      if (candidate.length > matched.length) matched = candidate
    }
  }
  if (matched) return matched
  const lastColon = entryId.lastIndexOf(':')
  return lastColon > 0 ? entryId.slice(0, lastColon) : entryId
}

/**
 * 动态汇总右侧栏「更多工具」菜单项：先列未固定的宿主引导卡片，再列已注册扩展页签。
 * @param {{
 *   entries?: readonly { id: string, label: string, pinned?: boolean }[],
 *   sidebarRightTabs?: { entries?: () => readonly object[] } | null,
 *   exploreItems?: readonly { tabId?: string, iconSvg?: string }[],
 *   channel?: 'development' | 'production',
 * }} [input]
 * @returns {readonly {
 *   source: 'guide-unpinned' | 'extension-tab',
 *   id: string,
 *   kind: string,
 *   label: string,
 *   iconSvg: string,
 *   alpha: boolean,
 * }[]}
 */
export function resolveGuideMoreTools({
  entries,
  sidebarRightTabs,
  exploreItems,
  channel = activeChannel(),
} = {}) {
  const resolvedExplore = resolveExploreItemsSafe(exploreItems)
  let defs = NO_TABS
  if (typeof sidebarRightTabs?.entries === 'function') {
    try {
      const raw = sidebarRightTabs.entries()
      if (Array.isArray(raw)) defs = raw
    } catch (error) {
      console.debug('[omnimux-guide-more-menu] sidebarRightTabs.entries() failed', error)
    }
  }

  const unpinnedItems = []
  const seenKinds = new Set()
  const pinnedGuideKinds = new Set()

  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) continue
      const kind = resolveGuideEntryKind(entry.id, defs)
      if (!kind) continue
      if (entry.pinned === false) {
        if (typeof entry.label !== 'string' || !entry.label.trim()) continue
        const alpha = isAlphaKind(kind)
        if (channel === 'production' && alpha) continue
        if (seenKinds.has(kind)) continue
        seenKinds.add(kind)
        unpinnedItems.push({
          source: 'guide-unpinned',
          id: entry.id,
          kind,
          label: entry.label,
          iconSvg: resolveGuideToolIconSvg(kind, resolvedExplore),
          alpha,
        })
      } else {
        pinnedGuideKinds.add(kind)
      }
    }
  }

  const rankedExtensions = []
  let index = 0
  for (const def of defs) {
    const currentIndex = index
    index += 1
    const kind = typeof def?.kind === 'string' ? def.kind.trim() : ''
    if (!kind || kind === 'guide') continue
    if (seenKinds.has(kind) || pinnedGuideKinds.has(kind)) continue
    if (Array.isArray(def.patterns) && def.patterns.length > 0) continue
    if ((def.priority ?? 'extension') !== 'extension') continue
    if (Array.isArray(def.guide) && def.guide.length > 0) continue
    const alpha = isAlphaKind(kind)
    if (channel === 'production' && alpha) continue
    seenKinds.add(kind)
    rankedExtensions.push({
      rank: TOOL_ORDER_RANK.get(kind) ?? 1000,
      index: currentIndex,
      item: {
        source: 'extension-tab',
        id: `tab:${kind}`,
        kind,
        label: safeResolveTitle(def),
        iconSvg: resolveGuideToolIconSvg(kind, resolvedExplore),
        alpha,
      },
    })
  }

  rankedExtensions.sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
  return [...unpinnedItems, ...rankedExtensions.map((entry) => entry.item)]
}

/**
 * 打开一项右侧栏「更多工具」条目：先关闭菜单，再按来源委托 `onOpen` 或原位替换引导页。
 * @param {{
 *   item: { source: 'guide-unpinned' | 'extension-tab', id: string, kind: string, label: string },
 *   onDismiss?: () => void,
 *   onOpen?: (id: string) => void,
 *   sidebarRight?: { openTab?: Function, active?: Function, close?: Function } | null,
 *   workbench?: { open?: Function } | null,
 * }} input
 * @returns {boolean}
 */
export function openGuideToolItem({ item, onDismiss, onOpen, sidebarRight, workbench }) {
  onDismiss?.()
  if (!item) return false
  if (item.source === 'guide-unpinned') {
    if (typeof onOpen === 'function') {
      onOpen(item.id)
      return true
    }
    return false
  }
  if (sidebarRight && typeof sidebarRight.openTab === 'function') {
    // sidebar.right.tab.guide.actions 为 root 作用域 slot，宿主不传当前引导 tab；
    // 这里以 active() 为准（未聚焦分栏/浮窗中的引导页暂无法由该契约单独区分）。
    const activeTab = typeof sidebarRight.active === 'function' ? sidebarRight.active() : undefined
    const guideTabId = activeTab?.kind === 'guide' && typeof activeTab.id === 'string' && activeTab.id
      ? activeTab.id
      : undefined
    sidebarRight.openTab(item.kind, guideTabId ? { replaceTab: guideTabId } : undefined)
    // 与 DSH GuideBody 保持一致：目标页签已存在时 openTab 会揭示已有页签而不替换引导页，需显式关闭引导页。
    if (guideTabId && typeof sidebarRight.close === 'function') {
      sidebarRight.close(guideTabId)
    }
    return true
  }
  if (workbench && typeof workbench.open === 'function') {
    workbench.open({ tabId: item.kind, title: item.label })
    return true
  }
  return false
}

/**
 * 行图标渲染：与 `explore-more-menu.jsx` 同一信任边界，图标取自受信内置常量或同源
 * `registerExploreItem` 清单（14×14 纯矢量 SVG，无 Emoji）；行文案 `label` 一律作为纯文本交给 React。
 */
function guideToolIcon(iconSvg) {
  return (
    <span
      className="omnimux-guide-more-icon"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: iconSvg }}
    />
  )
}

function guideToolLabel(item) {
  if (!item.alpha) return item.label
  const alphaDesc = isEnLocale() ? 'Alpha preview: not included in stable builds.' : ALPHA_DESCRIPTION
  return (
    <span className="omnimux-explore-more-label">
      <span className="omnimux-explore-more-label-text">{item.label}</span>
      <span className="omnimux-explore-more-alpha" title={alphaDesc}>{'Alpha'}</span>
    </span>
  )
}

function readDefaultWorkbench() {
  return typeof globalThis !== 'undefined' && globalThis.window
    ? globalThis.window.__omnimuxWorkbench
    : undefined
}

/**
 * 创建右侧栏「更多工具」菜单内容组件。
 * @param {{
 *   MenuItemButton?: import('react').ComponentType<object>,
 *   getSidebarRightTabs?: () => ({ entries?: Function, subscribe?: Function } | null | undefined),
 *   getSidebarRight?: () => ({ openTab?: Function, active?: Function, close?: Function } | null | undefined),
 *   getWorkbench?: () => ({ open?: Function } | null | undefined),
 * }} [deps]
 */
export function createGuideMoreMenuContent({
  MenuItemButton,
  getSidebarRightTabs = getWorkbenchSidebarRightTabs,
  getSidebarRight = getWorkbenchSidebarRight,
  getWorkbench = readDefaultWorkbench,
} = {}) {
  function GuideMoreMenuContent({ entries, onOpen, onDismiss }) {
    const tabsRegistry = typeof getSidebarRightTabs === 'function' ? getSidebarRightTabs() : null
    const [, setVersion] = useState(0)
    useEffect(() => {
      const bump = () => { setVersion((n) => n + 1) }
      const offTabs = typeof tabsRegistry?.subscribe === 'function'
        ? tabsRegistry.subscribe(bump)
        : undefined
      const offExplore = subscribeExploreItems(bump)
      return () => {
        if (typeof offTabs === 'function') offTabs()
        if (typeof offExplore === 'function') offExplore()
      }
    }, [tabsRegistry])
    const items = resolveGuideMoreTools({
      entries,
      sidebarRightTabs: tabsRegistry,
    })
    if (items.length === 0) return null
    return (
      <>
        {items.map((item) => (
          <div
            key={item.id}
            className="omnimux-guide-more-row"
            data-omnimux-guide-more-item={item.kind}
          >
            <MenuItemButton
              icon={guideToolIcon(item.iconSvg)}
              onSelect={() => {
                openGuideToolItem({
                  item,
                  onDismiss,
                  onOpen,
                  sidebarRight: typeof getSidebarRight === 'function' ? getSidebarRight() : null,
                  workbench: typeof getWorkbench === 'function' ? getWorkbench() : null,
                })
              }}
            >
              {guideToolLabel(item)}
            </MenuItemButton>
          </div>
        ))}
        <div className="omnimux-guide-more-divider" role="separator" />
      </>
    )
  }
  return GuideMoreMenuContent
}

/**
 * 把右侧栏「更多工具」菜单注册进官方引导页。
 * 老宿主没有 `slots` 服务或没有可渲染的 `MenuItemButton` 时直接 no-op。
 * @param {{ slots?: { inject?: Function, register?: Function } }} [ctx]
 * @param {{ MenuItemButton?: unknown }} [primitives]
 * @returns {boolean}
 */
export function installGuideMoreMenu(ctx, primitives) {
  if (typeof ctx?.slots?.inject !== 'function') return false
  const { MenuItemButton } = primitives ?? {}
  if (!isRenderableComponent(MenuItemButton)) return false
  const Content = createGuideMoreMenuContent({ MenuItemButton })
  ctx.slots.inject(GUIDE_MORE_MENU_SLOT, () => ctx.slots.register({
    name: GUIDE_MORE_MENU_SLOT,
    id: GUIDE_MORE_MENU_ID,
    order: GUIDE_MORE_MENU_ORDER,
  }, Content))
  return true
}
