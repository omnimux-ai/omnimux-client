import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBotsScrollWheelHandler, formatGroupSubtitle, orderUnifiedSidebarEntries } from './sidebar-order.js'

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
