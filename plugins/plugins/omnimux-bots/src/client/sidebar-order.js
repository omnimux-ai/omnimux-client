import { markdownPreviewText } from '../preview-text.js'

export const BOT_SIDEBAR_VIEW_STORAGE_KEY = 'omnimux:bots:sidebar-view'
export const BOT_MANUAL_ORDER_STORAGE_KEY = 'omnimux:bots:manual-order'
export const BOTS_HIDDEN_STORAGE_KEY = 'omnimux:sidebar:bots-hidden'
export const BOTS_VISIBILITY_EVENT = 'omnimux:bots-visibility-changed'
export const BOT_SIDEBAR_SORT_MODES = Object.freeze(['smart', 'manual', 'recent', 'name'])
const BOT_SIDEBAR_SORT_SET = new Set(BOT_SIDEBAR_SORT_MODES)
export const DEFAULT_SIDEBAR_VIEW = Object.freeze({
  sortBy: 'smart',
  hideIdleBots: false,
  hideIdleTasks: false,
})

function safeWin(win) {
  return win ?? (typeof window !== 'undefined' ? window : undefined)
}

export function normalizeSidebarView(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    sortBy: BOT_SIDEBAR_SORT_SET.has(obj.sortBy) ? obj.sortBy : DEFAULT_SIDEBAR_VIEW.sortBy,
    hideIdleBots: obj.hideIdleBots === true,
    hideIdleTasks: obj.hideIdleTasks === true,
  }
}

export function readSidebarView(win) {
  try {
    const raw = safeWin(win)?.localStorage?.getItem(BOT_SIDEBAR_VIEW_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SIDEBAR_VIEW }
    return normalizeSidebarView(JSON.parse(raw))
  } catch (error) {
    console.debug?.('omnimux-bots: readSidebarView failed', error?.message)
    return { ...DEFAULT_SIDEBAR_VIEW }
  }
}

export function writeSidebarView(win, view) {
  try {
    const normalized = normalizeSidebarView(view)
    safeWin(win)?.localStorage?.setItem(BOT_SIDEBAR_VIEW_STORAGE_KEY, JSON.stringify(normalized))
  } catch (error) {
    console.debug?.('omnimux-bots: writeSidebarView failed', error?.message)
  }
}

export function readManualEntryOrder(win) {
  try {
    const raw = safeWin(win)?.localStorage?.getItem(BOT_MANUAL_ORDER_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(item => typeof item === 'string' && item.length > 0)
  } catch (error) {
    console.debug?.('omnimux-bots: readManualEntryOrder failed', error?.message)
    return []
  }
}

export function writeManualEntryOrder(win, keys) {
  try {
    const storage = safeWin(win)?.localStorage
    if (!storage) return
    if (!Array.isArray(keys) || keys.length === 0) {
      storage.removeItem(BOT_MANUAL_ORDER_STORAGE_KEY)
      return
    }
    const clean = keys.filter(item => typeof item === 'string' && item.length > 0)
    storage.setItem(BOT_MANUAL_ORDER_STORAGE_KEY, JSON.stringify(clean))
  } catch (error) {
    console.debug?.('omnimux-bots: writeManualEntryOrder failed', error?.message)
  }
}

export function readBotsHidden(win) {
  try {
    return safeWin(win)?.localStorage?.getItem(BOTS_HIDDEN_STORAGE_KEY) === '1'
  } catch (error) {
    console.debug?.('omnimux-bots: readBotsHidden failed', error?.message)
    return false
  }
}

export function writeBotsHidden(win, hidden) {
  const target = safeWin(win)
  const next = Boolean(hidden)
  try {
    const storage = target?.localStorage
    if (storage) {
      if (next) storage.setItem(BOTS_HIDDEN_STORAGE_KEY, '1')
      else storage.removeItem(BOTS_HIDDEN_STORAGE_KEY)
    }
  } catch (error) {
    console.debug?.('omnimux-bots: writeBotsHidden failed', error?.message)
  }
  try {
    if (typeof target?.dispatchEvent === 'function' && typeof target?.CustomEvent === 'function') {
      target.dispatchEvent(new target.CustomEvent(BOTS_VISIBILITY_EVENT, { detail: { hidden: next } }))
    }
  } catch (error) {
    console.debug?.('omnimux-bots: dispatch BOTS_VISIBILITY_EVENT failed', error?.message)
  }
}

export function sidebarEntryKey(entry) {
  if (!entry) return ''
  if (entry.kind === 'section' || entry.kind === 'folder') {
    const secId = entry.section?.id ?? entry.id
    return secId ? `section:${secId}` : ''
  }
  return entry.kind === 'group' ? `group:${entry.room.id}` : `bot:${entry.bot.id}`
}

export function countActiveSidebarFilters(view) {
  const v = normalizeSidebarView(view)
  return Number(v.hideIdleBots) + Number(v.hideIdleTasks)
}

function smartPriorityOf(entry, meta) {
  const status = meta?.liveStatus
  if (status === 'waitingApproval') return 0
  if (status === 'running') return 1
  if (entry.kind === 'bot' && entry.isMain) return 2
  if (entry.kind === 'group') return 3
  if (status === 'failed') return 4
  return 5
}

/**
 * Compute updated manual entry order when dragging `sourceKey` before/after `targetKey`.
 * Seeds from `currentVisibleKeys` when dragging out of a non-manual sort so visual positions stay predictable.
 */
export function reorderEntryKeys(currentVisibleKeys = [], savedManualOrder = [], sourceKey, targetKey, position = 'before') {
  if (!sourceKey || !targetKey || sourceKey === targetKey) {
    return Array.isArray(savedManualOrder) ? [...savedManualOrder] : []
  }
  const merged = []
  const seen = new Set()
  for (const key of currentVisibleKeys) {
    if (typeof key === 'string' && key && !seen.has(key)) {
      seen.add(key)
      merged.push(key)
    }
  }
  for (const key of savedManualOrder) {
    if (typeof key === 'string' && key && !seen.has(key)) {
      seen.add(key)
      merged.push(key)
    }
  }
  const remaining = merged.filter(key => key !== sourceKey)
  const targetIdx = remaining.indexOf(targetKey)
  if (targetIdx === -1) return Array.isArray(savedManualOrder) ? [...savedManualOrder] : []
  const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx
  remaining.splice(insertIdx, 0, sourceKey)
  return remaining
}

/**
 * Filter and sort unified sidebar entries according to active sidebar view preferences.
 * Never hides group chats, the currently selected Bot, or individually pinned Bots when `hideIdleBots` is enabled.
 */
export function arrangeSidebarEntries({
  entries = [],
  view = DEFAULT_SIDEBAR_VIEW,
  manualOrder = [],
  pinnedKeys = [],
  getEntryMeta = () => ({}),
} = {}) {
  const normalized = normalizeSidebarView(view)
  const pinnedSet = pinnedKeys instanceof Set ? pinnedKeys : new Set(Array.isArray(pinnedKeys) ? pinnedKeys : [])
  const kept = []
  let hiddenByFilterCount = 0

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    const meta = getEntryMeta(entry) || {}
    const entryKey = sidebarEntryKey(entry)
    if (
      normalized.hideIdleBots
      && entry.kind === 'bot'
      && (meta.liveStatus ?? 'idle') === 'idle'
      && !meta.isSelected
      && !pinnedSet.has(entryKey)
    ) {
      hiddenByFilterCount += 1
      continue
    }
    kept.push({ entry, meta, index })
  }

  if (normalized.sortBy === 'manual') {
    const rankByKey = new Map()
    if (Array.isArray(manualOrder)) {
      manualOrder.forEach((key, idx) => {
        if (!rankByKey.has(key)) rankByKey.set(key, idx)
      })
    }
    kept.sort((a, b) => {
      const ra = rankByKey.has(sidebarEntryKey(a.entry)) ? rankByKey.get(sidebarEntryKey(a.entry)) : Number.MAX_SAFE_INTEGER
      const rb = rankByKey.has(sidebarEntryKey(b.entry)) ? rankByKey.get(sidebarEntryKey(b.entry)) : Number.MAX_SAFE_INTEGER
      return ra - rb || a.index - b.index
    })
  } else if (normalized.sortBy === 'name') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
    kept.sort((a, b) => {
      const na = a.entry.kind === 'group' ? (a.entry.room?.name ?? '') : (a.entry.bot?.name ?? '')
      const nb = b.entry.kind === 'group' ? (b.entry.room?.name ?? '') : (b.entry.bot?.name ?? '')
      return collator.compare(na, nb) || a.index - b.index
    })
  } else if (normalized.sortBy === 'recent') {
    kept.sort((a, b) => {
      const ta = Number(a.meta?.lastActivityAt) || 0
      const tb = Number(b.meta?.lastActivityAt) || 0
      return tb - ta || a.index - b.index
    })
  } else {
    kept.sort((a, b) => {
      const pa = smartPriorityOf(a.entry, a.meta)
      const pb = smartPriorityOf(b.entry, b.meta)
      if (pa !== pb) return pa - pb
      const ta = Number(a.meta?.lastActivityAt) || 0
      const tb = Number(b.meta?.lastActivityAt) || 0
      return tb - ta || a.index - b.index
    })
  }

  return {
    visible: kept.map(item => item.entry),
    hiddenByFilterCount,
  }
}

/**
 * Filter child tasks inside a Bot row when `hideIdleTasks` is enabled.
 * Keeps active tasks (running, waitingApproval, waiting) and the currently selected task.
 */
export function filterVisibleTasks(tasks = [], {
  hideIdleTasks = false,
  selectedSessionId,
  statuses,
  approvals = [],
  taskStatus,
} = {}) {
  if (!hideIdleTasks || typeof taskStatus !== 'function') return tasks
  return tasks.filter(task => {
    if (!task) return false
    if (selectedSessionId && task.sessionId === selectedSessionId) return true
    if (Array.isArray(approvals) && approvals.some(a => (
      (task.id != null && a?.taskId === task.id)
      || (task.sessionId != null && a?.sessionId === task.sessionId)
    ))) return true
    const rawState = taskStatus(task, statuses?.get?.(task.sessionId))
    return rawState !== 'done' && rawState !== 'stopped' && rawState !== 'failed'
  })
}

/**
 * Order entries inside a single unified `Bots` bucket (custom section or ungrouped):
 * Main Bot(s) first, then group chats, then remaining Bots, preserving order within each tier.
 * Top-level pinned placement is handled uniformly by `arrangePinnedSidebarRows`.
 * @param {{ bots?: Array<object>, rooms?: Array<object>, mainBotIds?: Array<string> }} [input]
 * @returns {Array<{ kind: 'bot', bot: object, isMain: boolean } | { kind: 'group', room: object }>}
 */
export function orderUnifiedSidebarEntries({ bots = [], rooms = [], mainBotIds = [] } = {}) {
  const mainSet = new Set(Array.isArray(mainBotIds) ? mainBotIds : [])
  const mainBots = []
  const otherBots = []

  for (const bot of Array.isArray(bots) ? bots : []) {
    if (!bot) continue
    if (mainSet.has(bot.id)) {
      mainBots.push({ kind: 'bot', bot, isMain: true })
    } else {
      otherBots.push({ kind: 'bot', bot, isMain: false })
    }
  }

  const groupEntries = []
  for (const room of Array.isArray(rooms) ? rooms : []) {
    if (!room) continue
    groupEntries.push({ kind: 'group', room })
  }

  return [...mainBots, ...groupEntries, ...otherBots]
}

/**
 * Derive a concise, middle-dot-free subtitle for a unified sidebar group row.
 * Priority: pending approvals -> active speakers -> latest message text -> member names.
 */
export function formatGroupSubtitle({
  room,
  roomRow,
  botsById,
  speakers = [],
  urgentCount = 0,
  t,
} = {}) {
  if (urgentCount > 0) {
    return {
      subtitle: t('sidebarPendingCount', { count: urgentCount }),
      urgent: true,
    }
  }
  if (speakers.length > 0) {
    return {
      subtitle: speakers.length > 1
        ? t('sidebarRunningTasks', { count: speakers.length })
        : t('running'),
      urgent: false,
    }
  }
  const rawLastText = typeof roomRow?.lastRow?.text === 'string'
    ? markdownPreviewText(roomRow.lastRow.text, 80)
    : ''
  if (rawLastText) {
    return { subtitle: rawLastText, urgent: false }
  }
  const sep = typeof t === 'function' ? t('groupSubtitleSep') : ', '
  const membersText = (room?.members ?? [])
    .map(memberId => botsById?.get?.(memberId)?.name || memberId)
    .filter(Boolean)
    .join(sep)
  return { subtitle: membersText, urgent: false }
}

/**
 * Create a native wheel handler for `.omx-bots-scroll` so overflowing Bot lists
 * stop propagation before DSH's bubble-phase scrollArea handoff hijacks scrolling.
 */
export function createBotsScrollWheelHandler(scroller) {
  return event => {
    if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) {
      event?.stopPropagation?.()
    }
  }
}
