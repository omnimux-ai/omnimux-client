import {
  CONVERSATION_MIN_CHAT_PX,
  CONVERSATION_RATIO_DEFAULT,
  conversationStageWidthPx,
  conversationWidthFromRatio,
  ratioFromConversationWidth,
} from './conversation-ratio.js'
import { safeDom } from './dom-click.js'
import { isLeftSidebarCollapsed } from './sidebar-collapse-state.js'
import {
  CONVERSATION_COLLAPSED_MARKER,
  CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
  CONVERSATION_WIDTH_FALLBACK_PX,
  LEFT_RAIL_MIN_PX,
  PLUGIN_RIGHTBAR_DRAGGING_ATTR,
} from './sidebar-topbar-constants.js'
import { getWorkbenchLayout } from './workbench/host-adapter.js'
import { isHostRightSidebarFullscreen } from './workbench/host-fullscreen.js'
import {
  getChatRatioWriteRevision,
  migrateChatRatioFromAuthoredGeometry,
  persistChatRatioNow,
  readChatRatio,
  schedulePersistChatRatio,
} from './workbench/workspace-layout-store.js'

/** Last plausible expanded rail width; repairs a poisoned reading. */
let lastGoodLeftRailW = 0

/**
 * 本会话是否观察到外壳分隔线拖拽（`data-dragging` 或 `body[data-dsh-sidebar-dragging]` 出现过）。
 */
let shellSplitDragObserved = false

/** 观察到拖拽的累计次数（每次几何同步命中拖拽标记即自增）。 */
let shellSplitDragObservations = 0

/** 本插件写外壳 `panels.rightbar` 的次数。 */
let pluginPanelWidthWrites = 0

/**
 * 首次读到的外壳面板宽基线（`null` = 外壳尚未就绪，不判定、留给下一帧）。
 * @type {{ userAuthored: boolean } | null}
 */
let shellPanelWidthBaseline = null

/**
 * 解析结果缓存。
 * @type {number | null}
 */
let cachedConversationRatio = null
/** 缓存对应的落盘版本号；`-1` 表示尚无缓存。 */
let cachedConversationRatioRevision = -1

/** 迁移只允许发生一次；失败（外壳几何尚未就绪）不置位，留给下一帧重试。 */
let ratioMigrationSettled = false

export function getLastGoodLeftRailW() {
  return lastGoodLeftRailW
}

export function recordGoodLeftRailW(px) {
  if (typeof px === 'number' && px >= LEFT_RAIL_MIN_PX) {
    lastGoodLeftRailW = px
  }
}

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
 * The rail width the shell itself asked for, read from a source our own
 * stylesheet cannot rewrite.
 * @param {Document | null | undefined} doc
 * @returns {number | null} rounded px, or null when the shell exposes none.
 */
export function readShellRailWidthPx(doc) {
  return readShellSplitPx(doc).rail
}

/**
 * 视口内容宽（整数像素；不可测时为 0）。
 * @param {Document | null | undefined} doc
 * @returns {number}
 */
function readViewportWidthPx(doc) {
  return Math.round(doc?.defaultView?.innerWidth || doc?.documentElement?.clientWidth || 0)
}

/**
 * 外壳 frame 的实测宽度 —— 与外壳 `computeDesktopColumns` 同口径。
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
 * 「外壳面板宽是用户自己写出的」判据（H-1）。
 * @param {{ rightbar?: number | null, rightbarAuthored?: boolean }} snapshot
 * @returns {boolean}
 */
function hasUserAuthoredPanelWidth(snapshot) {
  if (shellSplitDragObserved) return true
  if (snapshot?.rightbarAuthored === false) return false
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
 * 老用户首跑迁移：只在**外壳已持有用户自己写出的面板宽**时反推。
 * @param {Document | null | undefined} doc
 * @returns {number | null}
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
 * 当前生效的比例：存储 → 老用户迁移 → 产品默认。
 * 本函数是**唯一**的比例解析真源。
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
  if (ratioMigrationSettled) {
    rememberResolvedRatio(CONVERSATION_RATIO_DEFAULT)
    return CONVERSATION_RATIO_DEFAULT
  }
  return CONVERSATION_RATIO_DEFAULT
}

/**
 * Conversation-column width for the current shell state (稳态走比例权威，拖拽期走 authored 权威)。
 * @param {Document | null | undefined} doc
 * @param {boolean} collapsed
 * @param {number} leftRailW
 * @param {number} [expandedRailW]
 * @param {{ chatRatio?: number }} [env]
 * @returns {number}
 */
export function deriveConversationWidthPx(doc, collapsed, leftRailW, expandedRailW = 0, env = {}) {
  const { rail, right } = readShellSplitPx(doc)
  const railW = collapsed ? 0 : (rail ?? leftRailW ?? 0)
  const dragging = isShellSplitDragging(doc)
  const viewportW = readFrameWidthPx(doc)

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

  const stage = conversationStageWidthPx({
    viewportWidth: viewportW,
    railVisiblePx: railW,
    railBaselinePx: expandedRailW || CONVERSATION_RAIL_BASELINE_FALLBACK_PX,
    collapsed,
  })
  return conversationWidthFromRatio(stage, resolveConversationRatio(doc, env))
}

/**
 * 拖拽期「比例只记录」的采样（契约第八节 `dragging` 行：250ms 防抖写，M-1）。
 * @param {Document | null | undefined} doc
 * @param {{ collapsed?: boolean, leftRailW?: number }} [layout]
 * @returns {number | null}
 */
export function recordDraggingConversationRatio(doc, layout = {}) {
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
 * 拖拽结算：把用户刚拖到的宽度反推成比例并**立即落盘**，随后通知上层重算稳态 CSS 变量。
 * @param {Document | null | undefined} doc
 * @param {() => { collapsed: boolean, leftRailW: number }} resolveLayout
 * @param {() => void} [onSettled]
 * @returns {number | null}
 */
export function settleConversationRatioForLayout(doc, resolveLayout, onSettled) {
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
  const layout = resolveLayout()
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
  onSettled?.()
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
