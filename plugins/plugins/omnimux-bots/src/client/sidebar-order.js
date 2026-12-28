import { markdownPreviewText } from '../preview-text.js'

/**
 * Order entries inside a single unified `Bots` bucket (custom section or ungrouped):
 * Main Bot(s) first, then pinned Bots, then group chats, then remaining Bots, preserving order within each tier.
 * @param {{ bots?: Array<object>, rooms?: Array<object>, mainBotIds?: Array<string> }} [input]
 * @returns {Array<{ kind: 'bot', bot: object, isMain: boolean } | { kind: 'group', room: object }>}
 */
export function orderUnifiedSidebarEntries({ bots = [], rooms = [], mainBotIds = [] } = {}) {
  const mainSet = new Set(Array.isArray(mainBotIds) ? mainBotIds : [])
  const mainBots = []
  const pinnedBots = []
  const otherBots = []

  for (const bot of Array.isArray(bots) ? bots : []) {
    if (!bot) continue
    if (mainSet.has(bot.id)) {
      mainBots.push({ kind: 'bot', bot, isMain: true })
    } else if (bot.pinned === true) {
      pinnedBots.push({ kind: 'bot', bot, isMain: false })
    } else {
      otherBots.push({ kind: 'bot', bot, isMain: false })
    }
  }

  const groupEntries = []
  for (const room of Array.isArray(rooms) ? rooms : []) {
    if (!room) continue
    groupEntries.push({ kind: 'group', room })
  }

  return [...mainBots, ...pinnedBots, ...groupEntries, ...otherBots]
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
