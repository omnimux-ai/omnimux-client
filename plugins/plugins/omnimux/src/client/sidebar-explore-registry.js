/**
 * Explore-menu registry & entry visibility classification for sidebar-coordinator.
 *
 * Pure state and classification module (no DOM access):
 * - Alpha entry classification from `plugin-lifecycle.json` + out-of-tree alpha set
 * - Release-channel visibility filtering (`development` vs `production` fail-closed)
 * - Built-in explore whitelist & runtime `registerExploreItem` collection/listeners
 */

import pluginLifecycle from '../plugin-lifecycle.json' with { type: 'json' }
import releaseChannel from '../release-channel.json' with { type: 'json' }

/** Alpha 内测说明：侧栏行与官方「更多」菜单行共用同一份文案真源。 */
export const ALPHA_DESCRIPTION = 'Alpha 内测：开发阶段优先完善非 Alpha 功能；正式版不包含此功能。'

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
 * 发布渠道单一真源：源码与开发目标为 `development`，发布入口把
 * `src/release-channel.json` 写成 `production`（客户端构建时随包内联）。
 * 与 `src/gate/guard.js` 的 Alpha 工具门控读同一份文件，不建第二套渠道判断。
 * 未知/缺失渠道按 fail-closed 当 `production`（宁可对用户隐藏 Alpha，也不静默暴露）。
 */
export const RELEASE_CHANNEL = releaseChannel?.channel === 'development' ? 'development' : 'production'

/** 测试钩子：仅用于单测切换渠道，运行时必须为 null。 */
let channelForTests = null
export function activeChannel() {
  return channelForTests ?? RELEASE_CHANNEL
}
export function setReleaseChannelForTests(channel) {
  channelForTests = channel === 'production' || channel === 'development' ? channel : null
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

/**
 * 探索菜单项白名单（3 项内置：图像生成、视频剪辑、移动设备；社媒运营由 omnimux-social 动态注册，内含账号矩阵/内容发布/数据分析/风控守卫/运行环境）。
 * （legacy accounts / publish / pibrowse、自动化、任务表单、社交采收已退役/下线；数据分析独立入口已合并入社媒运营；产品库已并入资产库，均不再单列）
 * 统一带纯矢量 SVG 图标，严禁 Emoji、零冗余徽章、零副标题、零同义重复。
 * 产品库已并入资产库（specs/products-into-assets.spec.md），不再单独占一项。
 */
export const EXPLORE_MENU_ITEMS = [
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
    id: 'device',
    pluginId: 'omnimux-device',
    entryId: 'omnimux-device-entry',
    label: '移动设备',
    tabId: 'omnimux-device:library',
    iconSvg: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="2"/><circle cx="8" cy="11.5" r="0.75" fill="currentColor" stroke="none"/></svg>',
    dividerAfter: true,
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
export function resolveExploreMenuItemsFromRegistry() {
  const builtin = new Set(EXPLORE_MENU_ITEMS.map((item) => item.id))
  return filterExploreItemsForChannel([
    ...EXPLORE_MENU_ITEMS,
    ...EXTRA_EXPLORE_ITEMS.filter((item) => !builtin.has(item.id)),
  ])
}

/**
 * 把一项注册进官方「更多」菜单（第三方 / 个人插件唯一合法入口，替代自挂一级行）。
 * 非法形状或与内置 id 冲突时不注册且不抛错；返回注销函数。
 * 只接受白名单字段（id / label / iconSvg / tabId / action）：注册项不得借
 * `entryId` / `pluginId` 委托到已挂载行，避免冒充其它插件的入口。
 * 注册 / 注销只改集合，不碰 DOM：官方菜单每次展开重新挂载即读取最新集合。
 */
export function registerExploreItemRecord(item) {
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
}

/** Test-only: reset runtime explore-item registrations, listeners, and test channel override. */
export function resetExploreRegistryForTests() {
  channelForTests = null
  EXTRA_EXPLORE_ITEMS.length = 0
  EXPLORE_ITEM_LISTENERS.clear()
}
