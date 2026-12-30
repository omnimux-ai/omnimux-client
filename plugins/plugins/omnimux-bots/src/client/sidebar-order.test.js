import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOT_MANUAL_ORDER_STORAGE_KEY,
  BOT_SIDEBAR_VIEW_STORAGE_KEY,
  BOTS_HIDDEN_STORAGE_KEY,
  arrangeSidebarEntries,
  countActiveSidebarFilters,
  createBotsScrollWheelHandler,
  filterVisibleTasks,
  formatGroupSubtitle,
  orderUnifiedSidebarEntries,
  readBotsHidden,
  readManualEntryOrder,
  readSidebarView,
  reorderEntryKeys,
  sidebarEntryKey,
  writeBotsHidden,
  writeManualEntryOrder,
  writeSidebarView,
} from './sidebar-order.js'

const tZh = (key, params = {}) => {
  const dict = new Map([
    ['sidebarPendingCount', `${params.count} 项待确认`],
    ['sidebarRunningTasks', `${params.count} 项执行中`],
    ['running', '执行中'],
    ['groupSubtitleSep', '、'],
  ])
  return dict.get(key) ?? key
}

const tEn = (key, params = {}) => {
  const dict = new Map([
    ['sidebarPendingCount', `${params.count} pending`],
    ['sidebarRunningTasks', `${params.count} running`],
    ['running', 'Running'],
    ['groupSubtitleSep', ', '],
  ])
  return dict.get(key) ?? key
}

test('orderUnifiedSidebarEntries places Main Bot(s), then Group chats, then Other Bots while preserving order', () => {
  const bots = [
    { id: 'b-other-1', name: 'Writer' },
    { id: 'b-main-1', name: 'Chief' },
    { id: 'b-other-2', name: 'Editor' },
    { id: 'b-main-2', name: 'Deputy' },
  ]
  const rooms = [
    { id: 'r-1', name: 'Daily Sync' },
    { id: 'r-2', name: 'Release Room' },
  ]

  const ordered = orderUnifiedSidebarEntries({
    bots,
    rooms,
    mainBotIds: ['b-main-1', 'b-main-2'],
  })

  assert.deepEqual(
    ordered.map(entry => (entry.kind === 'group' ? `group:${entry.room.id}` : `bot:${entry.bot.id}:${entry.isMain}`)),
    [
      'bot:b-main-1:true',
      'bot:b-main-2:true',
      'group:r-1',
      'group:r-2',
      'bot:b-other-1:false',
      'bot:b-other-2:false',
    ],
  )

  const noMain = orderUnifiedSidebarEntries({ bots, rooms, mainBotIds: [] })
  assert.deepEqual(noMain.slice(0, 2).map(e => e.kind), ['group', 'group'])

  const noRooms = orderUnifiedSidebarEntries({ bots, rooms: [], mainBotIds: ['b-main-1'] })
  assert.equal(noRooms[0].bot.id, 'b-main-1')
  assert.equal(noRooms[0].isMain, true)
  assert.equal(noRooms.length, 4)
})

test('formatGroupSubtitle respects urgent > speakers > last message > members priority and uses zero middle dots', () => {
  const botsById = new Map([
    ['b1', { id: 'b1', name: '主助理' }],
    ['b2', { id: 'b2', name: '策划' }],
  ])
  const room = { id: 'r1', name: '核心群', members: ['b1', 'b2'] }

  const urgent = formatGroupSubtitle({
    room,
    roomRow: { lastRow: { text: '晚点同步' } },
    botsById,
    speakers: [{ botId: 'b1' }],
    urgentCount: 2,
    t: tZh,
  })
  assert.deepEqual(urgent, { subtitle: '2 项待确认', urgent: true })

  const twoSpeakers = formatGroupSubtitle({
    room,
    roomRow: { lastRow: { text: '晚点同步' } },
    botsById,
    speakers: [{ botId: 'b1' }, { botId: 'b2' }],
    urgentCount: 0,
    t: tZh,
  })
  assert.deepEqual(twoSpeakers, { subtitle: '2 项执行中', urgent: false })

  const oneSpeaker = formatGroupSubtitle({
    room,
    botsById,
    speakers: [{ botId: 'b1' }],
    urgentCount: 0,
    t: tEn,
  })
  assert.deepEqual(oneSpeaker, { subtitle: 'Running', urgent: false })

  const lastMessage = formatGroupSubtitle({
    room,
    roomRow: { lastRow: { text: '  已整理\n第一版排期  ' } },
    botsById,
    speakers: [],
    urgentCount: 0,
    t: tZh,
  })
  assert.deepEqual(lastMessage, { subtitle: '已整理 第一版排期', urgent: false })

  const fallbackZh = formatGroupSubtitle({ room, botsById, t: tZh })
  assert.deepEqual(fallbackZh, { subtitle: '主助理、策划', urgent: false })
  assert.equal(fallbackZh.subtitle.includes('\u00b7'), false)

  const fallbackEn = formatGroupSubtitle({ room, botsById, t: tEn })
  assert.deepEqual(fallbackEn, { subtitle: '主助理, 策划', urgent: false })
  assert.equal(fallbackEn.subtitle.includes('\u00b7'), false)
})

test('createBotsScrollWheelHandler stops propagation only when the Bots list overflows', () => {
  let stopped = 0
  const fakeEvent = { stopPropagation() { stopped += 1 } }

  createBotsScrollWheelHandler({ scrollHeight: 420, clientHeight: 180 })(fakeEvent)
  assert.equal(stopped, 1)

  createBotsScrollWheelHandler({ scrollHeight: 181, clientHeight: 180 })(fakeEvent)
  createBotsScrollWheelHandler({ scrollHeight: 180, clientHeight: 180 })(fakeEvent)
  assert.equal(stopped, 1)
})

test('arrangeSidebarEntries handles smart, manual, recent, name sort and idle-bot filter without hiding groups or selected bot', () => {
  const entries = [
    { kind: 'bot', bot: { id: 'b-idle', name: 'Zebra' }, isMain: false },
    { kind: 'bot', bot: { id: 'b-selected-idle', name: 'Alpha' }, isMain: false },
    { kind: 'bot', bot: { id: 'b-run', name: 'Delta' }, isMain: false },
    { kind: 'bot', bot: { id: 'b-wait', name: 'Beta' }, isMain: false },
    { kind: 'group', room: { id: 'r-team', name: 'Gamma Team' } },
  ]
  const metaMap = new Map([
    ['bot:b-idle', { liveStatus: 'idle', isSelected: false, lastActivityAt: 100 }],
    ['bot:b-selected-idle', { liveStatus: 'idle', isSelected: true, lastActivityAt: 200 }],
    ['bot:b-run', { liveStatus: 'running', isSelected: false, lastActivityAt: 50 }],
    ['bot:b-wait', { liveStatus: 'waitingApproval', isSelected: false, lastActivityAt: 10 }],
    ['group:r-team', { liveStatus: 'idle', isSelected: false, lastActivityAt: 300 }],
  ])
  const getEntryMeta = e => metaMap.get(sidebarEntryKey(e))

  // Smart sort: waitingApproval > running > group > idle (then recency desc)
  const smart = arrangeSidebarEntries({ entries, view: { sortBy: 'smart' }, getEntryMeta })
  assert.deepEqual(
    smart.visible.map(sidebarEntryKey),
    ['bot:b-wait', 'bot:b-run', 'group:r-team', 'bot:b-selected-idle', 'bot:b-idle'],
  )
  assert.equal(smart.hiddenByFilterCount, 0)

  // hideIdleBots hides only unselected, unpinned idle bot
  const filtered = arrangeSidebarEntries({
    entries,
    view: { sortBy: 'smart', hideIdleBots: true },
    getEntryMeta,
  })
  assert.deepEqual(
    filtered.visible.map(sidebarEntryKey),
    ['bot:b-wait', 'bot:b-run', 'group:r-team', 'bot:b-selected-idle'],
  )
  assert.equal(filtered.hiddenByFilterCount, 1)

  // Individually pinned idle bot remains visible under hideIdleBots
  const withPinnedIdle = arrangeSidebarEntries({
    entries,
    view: { sortBy: 'smart', hideIdleBots: true },
    pinnedKeys: ['bot:b-idle'],
    getEntryMeta,
  })
  assert.equal(withPinnedIdle.visible.some(e => sidebarEntryKey(e) === 'bot:b-idle'), true)
  assert.equal(withPinnedIdle.hiddenByFilterCount, 0)
  assert.equal(sidebarEntryKey({ kind: 'section', section: { id: 'sec-1' } }), 'section:sec-1')
  assert.equal(sidebarEntryKey({ kind: 'folder', id: 'sec-2' }), 'section:sec-2')

  // Manual sort respects saved order and appends unseen keys stably
  const manual = arrangeSidebarEntries({
    entries,
    view: { sortBy: 'manual' },
    manualOrder: ['group:r-team', 'bot:b-idle'],
    getEntryMeta,
  })
  assert.deepEqual(
    manual.visible.map(sidebarEntryKey),
    ['group:r-team', 'bot:b-idle', 'bot:b-selected-idle', 'bot:b-run', 'bot:b-wait'],
  )

  // Recent sort orders strictly by lastActivityAt desc
  const recent = arrangeSidebarEntries({ entries, view: { sortBy: 'recent' }, getEntryMeta })
  assert.deepEqual(
    recent.visible.map(sidebarEntryKey),
    ['group:r-team', 'bot:b-selected-idle', 'bot:b-idle', 'bot:b-run', 'bot:b-wait'],
  )

  // Name sort orders alphabetically
  const byName = arrangeSidebarEntries({ entries, view: { sortBy: 'name' }, getEntryMeta })
  assert.deepEqual(
    byName.visible.map(sidebarEntryKey),
    ['bot:b-selected-idle', 'bot:b-wait', 'bot:b-run', 'group:r-team', 'bot:b-idle'],
  )

  // Idle Main Bot ranks ahead of Group chats in smart sort, behind waiting/running Bots
  const withMain = arrangeSidebarEntries({
    entries: [
      { kind: 'group', room: { id: 'r-team', name: 'Team' } },
      { kind: 'bot', bot: { id: 'b-main', name: 'Main' }, isMain: true },
      { kind: 'bot', bot: { id: 'b-run', name: 'Runner' }, isMain: false },
    ],
    view: { sortBy: 'smart' },
    getEntryMeta: e => ({
      liveStatus: e.kind === 'bot' && e.bot.id === 'b-run' ? 'running' : 'idle',
      lastActivityAt: 100,
    }),
  })
  assert.deepEqual(withMain.visible.map(sidebarEntryKey), ['bot:b-run', 'bot:b-main', 'group:r-team'])

  // Active/urgent Group ranks ahead of idle Main Bot in smart sort
  const withActiveGroup = arrangeSidebarEntries({
    entries: [
      { kind: 'bot', bot: { id: 'b-main', name: 'Main' }, isMain: true },
      { kind: 'group', room: { id: 'r-urgent', name: 'Urgent Team' } },
      { kind: 'group', room: { id: 'r-speaking', name: 'Speaking Team' } },
    ],
    view: { sortBy: 'smart' },
    getEntryMeta: e => {
      if (e.kind === 'group' && e.room.id === 'r-urgent') return { liveStatus: 'waitingApproval', lastActivityAt: 50 }
      if (e.kind === 'group' && e.room.id === 'r-speaking') return { liveStatus: 'running', lastActivityAt: 40 }
      return { liveStatus: 'idle', lastActivityAt: 100 }
    },
  })
  assert.deepEqual(withActiveGroup.visible.map(sidebarEntryKey), ['group:r-urgent', 'group:r-speaking', 'bot:b-main'])
})

test('reorderEntryKeys seeds from visible order and places moved item before or after target', () => {
  const before = reorderEntryKeys(['a', 'b', 'c'], ['x'], 'c', 'a', 'before')
  assert.deepEqual(before, ['c', 'a', 'b', 'x'])
  const after = reorderEntryKeys(['a', 'b', 'c'], [], 'a', 'c', 'after')
  assert.deepEqual(after, ['b', 'c', 'a'])
  assert.deepEqual(reorderEntryKeys(['a', 'b'], ['a', 'b'], 'a', 'a', 'before'), ['a', 'b'])
})

test('filterVisibleTasks hides done/stopped/failed tasks while preserving active, approved, and selected tasks', () => {
  const tasks = [
    { id: 't-run', sessionId: 's-run', status: 'running' },
    { id: 't-done', sessionId: 's-done', status: 'done' },
    { id: 't-selected-done', sessionId: 's-sel', status: 'done' },
    { id: 't-approved-done', sessionId: 's-app', status: 'failed' },
    { id: 't-stop', sessionId: 's-stop', status: 'stopped' },
  ]
  const taskStatus = task => task.status
  const kept = filterVisibleTasks(tasks, {
    hideIdleTasks: true,
    selectedSessionId: 's-sel',
    approvals: [{ taskId: 't-approved-done' }],
    taskStatus,
  })
  assert.deepEqual(kept.map(t => t.id), ['t-run', 't-selected-done', 't-approved-done'])
  assert.equal(countActiveSidebarFilters({ sortBy: 'smart', hideIdleBots: true, hideIdleTasks: true }), 2)
})

test('sidebar view, manual order, and hidden storage helpers survive malformed JSON and throwing storage', () => {
  const store = new Map()
  const events = []
  const win = {
    localStorage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: k => store.delete(k),
    },
    CustomEvent: class {
      constructor(type, init) { this.type = type; this.detail = init?.detail }
    },
    dispatchEvent: ev => events.push(ev),
  }
  assert.deepEqual(readSidebarView(win), { sortBy: 'smart', hideIdleBots: false, hideIdleTasks: false })
  writeSidebarView(win, { sortBy: 'name', hideIdleBots: true, hideIdleTasks: false })
  assert.deepEqual(readSidebarView(win), { sortBy: 'name', hideIdleBots: true, hideIdleTasks: false })
  store.set(BOT_SIDEBAR_VIEW_STORAGE_KEY, '{bad')
  assert.deepEqual(readSidebarView(win), { sortBy: 'smart', hideIdleBots: false, hideIdleTasks: false })

  writeManualEntryOrder(win, ['bot:a', 'group:b'])
  assert.deepEqual(readManualEntryOrder(win), ['bot:a', 'group:b'])
  store.set(BOT_MANUAL_ORDER_STORAGE_KEY, 'not-array')
  assert.deepEqual(readManualEntryOrder(win), [])

  assert.equal(readBotsHidden(win), false)
  writeBotsHidden(win, true)
  assert.equal(store.get(BOTS_HIDDEN_STORAGE_KEY), '1')
  assert.equal(readBotsHidden(win), true)
  assert.equal(events.at(-1)?.detail?.hidden, true)
  writeBotsHidden(win, false)
  assert.equal(readBotsHidden(win), false)
  assert.equal(events.at(-1)?.detail?.hidden, false)

  // Throwing localStorage degrades gracefully to defaults without crashing
  const throwingWin = {
    localStorage: {
      getItem() { throw new Error('SecurityError') },
      setItem() { throw new Error('QuotaExceededError') },
      removeItem() { throw new Error('QuotaExceededError') },
    },
  }
  assert.deepEqual(readSidebarView(throwingWin), { sortBy: 'smart', hideIdleBots: false, hideIdleTasks: false })
  assert.deepEqual(readManualEntryOrder(throwingWin), [])
  assert.equal(readBotsHidden(throwingWin), false)
  assert.doesNotThrow(() => writeSidebarView(throwingWin, { sortBy: 'name', hideIdleBots: true, hideIdleTasks: false }))
  assert.doesNotThrow(() => writeManualEntryOrder(throwingWin, ['bot:a']))
  assert.doesNotThrow(() => writeBotsHidden(throwingWin, true))
})
