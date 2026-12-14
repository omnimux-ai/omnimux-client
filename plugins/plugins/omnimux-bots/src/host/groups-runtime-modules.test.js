import test from 'node:test'
import assert from 'node:assert/strict'

import * as groups from './groups.js'
import { createGroupLedger } from './groups-ledger.js'
import { createGroupTurns } from './groups-turns.js'
import { createGroupRecovery } from './groups-recovery.js'

test('groups-ledger appends room rows, supports seq/beforeSeq/afterSeq reads, and gates restoreOpeningPost on runtime.adopting', async () => {
  const room = { id: 'room-1', seq: 0, log: [], members: ['main', 'worker'] }
  const events = []
  let stateChanged = 0
  let rowsChanged = 0
  const restoredRows = []
  const runtime = { disposed: false, adopting: true, startupDeadline: undefined }
  const createdWorks = []
  const dbStub = {
    listWorks: () => [],
    transaction: (fn) => fn(),
    createWork: (work) => { createdWorks.push(work.workId) },
  }
  const openingRow = {
    seq: 4,
    openingPost: true,
    postKey: 'post-4',
    intent: 'mention',
    route: { to: ['main'] },
    from: 'user',
    text: '@main check',
  }
  const fakeLedger = {
    lastSeq: () => 4,
    reconcileRoom: async (_book, target) => ({ ...target, seq: 4 }),
    after: () => [openingRow],
    appendDurable: async (_book, row) => row,
    records: () => undefined,
  }

  const groupLedger = createGroupLedger({
    ctx: {},
    getState: () => ({ bots: {}, rooms: { 'room-1': room } }),
    scheduler: { coordDb: dbStub },
    extraFolders: undefined,
    runtimeConfig: undefined,
    ledger: undefined,
    getTeamDir: () => '/tmp/team',
    emitRoomEvent: (ev) => events.push(ev),
    onStateChanged: () => { stateChanged += 1 },
    onRoomRowsChanged: () => { rowsChanged += 1 },
    graceMs: 100,
    warn: () => {},
    runtime,
    memberStops: new Map(),
    roomSessionInflight: new Map(),
    runLocked: (fn) => Promise.resolve().then(fn),
    roomReports: () => undefined,
    findRoom: (stateObj, id) => (id === 'room-1' ? stateObj.rooms['room-1'] : undefined),
    coordDb: () => dbStub,
    writableCoordDb: () => true,
    mutateRoom: async (_roomId, fn) => fn(room),
    watchMemberRead: () => () => {},
    resolveRoomTargetLocation: () => ({ workDir: '/tmp/room-1', dirScope: 'room' }),
    restoreOpeningPost: (_current, row) => { restoredRows.push(row.postKey) },
  })

  await groupLedger.appendRoomRow(room, { from: 'user', fromName: 'User', text: 'first' })
  await groupLedger.appendRoomRow(room, { from: 'main', fromName: 'Main', text: 'second' })
  await groupLedger.appendRoomRow(room, { from: 'worker', fromName: 'Worker', text: 'opening', openingPost: true })

  const afterPage = groupLedger.readRoomHistory('room-1', { afterSeq: 1, limit: 10 })
  assert.deepEqual(afterPage.rows.map(r => r.seq), [2, 3])
  const beforePage = groupLedger.readRoomHistory('room-1', { beforeSeq: 3, limit: 1 })
  assert.deepEqual(beforePage.rows.map(r => r.seq), [2])
  assert.equal(beforePage.hasMore, true)
  const centerPage = groupLedger.readRoomHistory('room-1', { seq: 2, limit: 1 })
  assert.deepEqual(centerPage.rows.map(r => r.seq), [2])
  assert.equal(events.length, 2)
  assert.equal(stateChanged, 0)
  assert.equal(rowsChanged, 2)

  const ledgerBacked = createGroupLedger({
    ctx: {},
    getState: () => ({ bots: {}, rooms: { 'room-1': room } }),
    scheduler: { coordDb: dbStub },
    extraFolders: undefined,
    runtimeConfig: undefined,
    ledger: fakeLedger,
    getTeamDir: () => '/tmp/team',
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    onRoomRowsChanged: () => {},
    graceMs: 100,
    warn: () => {},
    runtime,
    memberStops: new Map(),
    roomSessionInflight: new Map(),
    runLocked: (fn) => Promise.resolve().then(fn),
    roomReports: () => undefined,
    findRoom: (stateObj, id) => (id === 'room-1' ? stateObj.rooms['room-1'] : undefined),
    coordDb: () => dbStub,
    writableCoordDb: () => true,
    mutateRoom: async (_roomId, fn) => fn(room),
    watchMemberRead: () => () => {},
    resolveRoomTargetLocation: () => ({ workDir: '/tmp/room-1', dirScope: 'room' }),
    restoreOpeningPost: (_current, row) => { restoredRows.push(row.postKey) },
  })

  await ledgerBacked.reconcileLedger(room, 'other-key')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(restoredRows, [])
  assert.equal(createdWorks.length, 1)

  room.seq = 3
  runtime.adopting = false
  await ledgerBacked.reconcileLedger(room, 'other-key')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(restoredRows, ['post-4'])
})

test('groups-turns registers lifecycle listeners, skips startup parent wake while adopting, and honors runtime.disposed', async () => {
  const listeners = new Map()
  const runtime = { disposed: false, adopting: true, startupDeadline: undefined }
  const wakeAttempts = []

  const groupTurns = createGroupTurns({
    ctx: {
      on: (eventName, handler) => {
        const list = listeners.get(eventName) ?? []
        list.push(handler)
        listeners.set(eventName, list)
        return () => { listeners.delete(eventName) }
      },
      agents: new Map(),
    },
    getState: () => ({ bots: {}, rooms: {} }),
    botOf: () => undefined,
    scheduler: { wake: (id) => wakeAttempts.push(id) },
    runtimeConfig: undefined,
    ledger: undefined,
    emitRoomEvent: () => {},
    graceMs: 100,
    jobNoticeMs: 1_000,
    jobTimeoutMs: 5_000,
    warn: () => {},
    runtime,
    activeSpeakers: new Map(),
    roomQueues: new Map(),
    sessionWaiters: new Map(),
    wakingParents: new Set(),
    roomProbes: (fn) => fn(),
    startupWakes: new Set(),
    groupGoals: () => undefined,
    roomReports: () => undefined,
    findRoom: () => undefined,
    coordDb: () => undefined,
    writableCoordDb: () => false,
    mutateRoom: async () => undefined,
    isSpeakingInRoom: () => false,
    memberStopGuard: () => () => !runtime.disposed,
    awaitRecovery: async () => undefined,
    readTurn: async () => undefined,
    isMemberStopping: () => false,
    discardStoppedMemberInput: () => {},
    buildMemberPrompt: () => 'prompt',
    reconcileLedger: async () => {},
    appendRoomRow: async () => ({}),
    ensureMemberSession: async () => 'sess-1',
    stopGroupWorks: () => {},
    canDispatch: () => true,
    suspendDelivery: () => {},
    queueInvitation: () => {},
  })

  assert.equal(typeof groupTurns.offTurnEvents, 'function')
  assert.equal(typeof groupTurns.offClaim, 'function')
  assert.equal(typeof groupTurns.offIdle, 'function')
  assert.equal(listeners.size, 3)

  await groupTurns.scheduleGroupParentWake('work-startup')
  assert.deepEqual(wakeAttempts, [])

  runtime.disposed = true
  runtime.adopting = false
  await groupTurns.scheduleGroupParentWake('work-disposed')
  assert.deepEqual(wakeAttempts, [])

  const unsent = groupTurns.failUnsentCall({
    workId: 'w-non-call',
    meta: { routeKind: 'mention' },
  })
  assert.equal(unsent, false)

  groupTurns.offTurnEvents()
  groupTurns.offClaim()
  groupTurns.offIdle()
})

test('groups-recovery transitions adopting/startupDeadline on adoptRoomWorks and exposes roomRowsView & active queries', async () => {
  const runtime = { disposed: false, adopting: true, startupDeadline: undefined }
  const activeSpeakers = new Map([
    ['r-1:main', { roomId: 'r-1', botId: 'main', workId: 'w-1', callId: 'c-1', startedAt: 100 }],
  ])
  const dbStub = {
    listWorks: () => [],
  }

  const groupRecovery = createGroupRecovery({
    ctx: { agents: new Map() },
    getState: () => ({
      bots: {},
      rooms: {
        'r-1': {
          id: 'r-1',
          name: 'Alpha Room',
          admin: 'main',
          mode: 'admin',
          members: ['main', 'helper'],
          seq: 2,
          log: [{ seq: 1, text: 'hi' }, { seq: 2, text: 'next' }],
          goal: { status: 'active' },
          createdAt: 1000,
        },
      },
    }),
    botOf: () => undefined,
    scheduler: { coordDb: dbStub },
    approvals: undefined,
    ledger: undefined,
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    recoveryTimeoutMs: 500,
    warn: () => {},
    runtime,
    activeSpeakers,
    sessionWaiters: new Map(),
    roomProbes: (_key, fn) => fn(),
    startupWakes: new Set(),
    groupTasks: () => undefined,
    groupGoals: () => undefined,
    roomReports: () => undefined,
    findRoom: (stateObj, id) => (id === 'r-1' ? stateObj.rooms['r-1'] : undefined),
    coordDb: () => dbStub,
    hasCoordDb: () => false,
    writableCoordDb: () => true,
    mutateRoom: async () => ({ __skipSave: true }),
    isSpeakingInRoom: (botId, roomId) => activeSpeakers.has(`${roomId}:${botId}`),
    memberStopGuard: () => () => true,
    awaitRecovery: async () => undefined,
    readTurn: async () => undefined,
    withStoppingMembers: async (_r, _b, stop) => stop(),
    isMemberStopping: () => false,
    listActiveRoomSpeakers: () => [{ botId: 'main', workId: 'w-1', callId: 'c-1', startedAt: 100 }],
    reconcileLedger: async () => {},
    appendRoomRow: async () => ({}),
    runMemberTurn: async () => ({ status: 'done', text: '' }),
    failUnsentCall: () => false,
    scheduleGroupParentWake: async () => {},
    enqueueRoomWork: () => {},
  })

  await groupRecovery.adoptRoomWorks()
  assert.equal(runtime.adopting, false)
  assert.equal(runtime.startupDeadline, undefined)
  assert.equal(groupRecovery.hasActiveRoomTurns('r-1'), true)
  assert.equal(groupRecovery.hasActiveRoomCalls('r-1'), false)
  assert.deepEqual(groupRecovery.activeInRoom('r-1'), new Set(['main']))
  assert.equal(groupRecovery.activeInRoom('r-1', 'main'), true)
  assert.equal(groupRecovery.activeInRoom('r-1', 'helper'), false)

  const rows = groupRecovery.roomRowsView()
  assert.equal(rows.length, 1)
  assert.equal(rows.at(0)?.lastRow?.seq, 2)
  assert.equal(rows.at(0)?.activeSpeakers?.length, 1)
  assert.equal(rows.at(0)?.goalStatus, 'active')

  const service = groups.createGroupsService({}, { getState: () => ({ bots: {}, rooms: {} }) })
  await service.adoptRoomWorks()
  assert.doesNotThrow(() => service.close())
})
