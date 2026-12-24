import assert from 'node:assert/strict'
import test from 'node:test'
import { createGroupLedger } from './groups-ledger.js'
import { createGroupTurns } from './groups-turns.js'
import { createGroupRecovery } from './groups-recovery.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'

test('groups-ledger readRoomHistory uses incremental index cache and reconcileLedger respects persistedSnapshot', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ seq: i + 1, from: 'user', text: `row-${i + 1}` }))
  const room = { id: 'r-idx', name: 'Indexed', seq: 60, log: rows, members: ['a', 'b'] }
  const createdWorks = []
  const dbStub = {
    listWorks: () => [],
    transaction: fn => fn(),
    createWork: w => createdWorks.push(w.workId),
  }
  const unpersistedPostId = ['unsaved', 'row', '61'].join('-')
  const unpersistedRow = {
    seq: 61,
    openingPost: true,
    postKey: unpersistedPostId,
    intent: 'request',
    route: { to: ['a'] },
    from: 'user',
    text: 'unpersisted',
  }
  const persistedRow = {
    seq: 62,
    openingPost: true,
    postKey: 'persisted-62',
    intent: 'request',
    route: { to: ['a'] },
    from: 'user',
    text: 'persisted',
  }
  const ledgerStub = {
    records: () => rows,
    reconcileRoom: async (_book, target) => ({ ...target, seq: 62 }),
    after: () => [unpersistedRow, persistedRow],
    persistedSnapshot: () => rec => rec === persistedRow,
  }
  const groupLedger = createGroupLedger({
    ctx: {},
    getState: () => ({ bots: {}, rooms: { 'r-idx': room } }),
    scheduler: { coordDb: dbStub },
    ledger: ledgerStub,
    getTeamDir: () => '/tmp/team',
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    onRoomRowsChanged: () => {},
    graceMs: 100,
    warn: () => {},
    runtime: { disposed: false, adopting: true, startupDeadline: undefined },
    memberStops: new Map(),
    roomSessionInflight: new Map(),
    runLocked: fn => Promise.resolve().then(fn),
    roomReports: () => undefined,
    findRoom: (s, id) => s.rooms[id],
    coordDb: () => dbStub,
    writableCoordDb: () => true,
    mutateRoom: async (_id, fn) => fn(room),
    watchMemberRead: () => () => {},
    resolveRoomTargetLocation: () => ({ cwd: '/tmp/team' }),
    restoreOpeningPost: () => {},
  })

  assert.deepEqual(groupLedger.readRoomHistory('r-idx', { seq: 30, limit: 3 }).rows.map(r => r.seq), [29, 30, 31])
  const before = groupLedger.readRoomHistory('r-idx', { beforeSeq: 20, limit: 3 })
  assert.deepEqual(before.rows.map(r => r.seq), [17, 18, 19])
  assert.equal(before.hasMore, true)

  // Grow array in-place and verify incremental cache picks up new seqs.
  rows.push({ seq: 61, from: 'user', text: 'row-61' })
  const after = groupLedger.readRoomHistory('r-idx', { afterSeq: 59, limit: 5 })
  assert.deepEqual(after.rows.map(r => r.seq), [60, 61])
  assert.equal(after.hasMore, false)

  await groupLedger.reconcileLedger(room, 'other')
  assert.equal(createdWorks.length, 1)
  assert.ok(createdWorks[0].includes('persisted-62'))
})

test('groups-recovery roomRowsView skips clean-cache writes when stopping and invalidates on stop', () => {
  const room = {
    id: 'r-cache',
    name: 'Cached Room',
    admin: 'a',
    mode: 'admin',
    members: ['a', 'b'],
    seq: 1,
    log: [{ seq: 1, text: 'hello' }],
    createdAt: 100,
  }
  let stopping = false
  const cleanRoomViewCache = new Map()
  const activeSpeakers = new Map()
  const recovery = createGroupRecovery({
    ctx: { agents: new Map() },
    getState: () => ({ bots: {}, rooms: { 'r-cache': room } }),
    botOf: () => undefined,
    scheduler: { coordDb: { listWorks: () => [] } },
    ledger: undefined,
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    recoveryTimeoutMs: 500,
    warn: () => {},
    runtime: { disposed: false, adopting: false, startupDeadline: undefined },
    activeSpeakers,
    sessionWaiters: new Map(),
    cleanRoomViewCache,
    roomProbes: (_k, fn) => fn(),
    startupWakes: new Set(),
    groupTasks: () => undefined,
    groupGoals: () => undefined,
    roomReports: () => undefined,
    findRoom: (s, id) => s.rooms[id],
    coordDb: () => ({ listWorks: () => [] }),
    hasCoordDb: () => false,
    writableCoordDb: () => true,
    mutateRoom: async () => ({ __skipSave: true }),
    isSpeakingInRoom: () => false,
    memberStopGuard: () => () => true,
    awaitRecovery: async () => undefined,
    readTurn: async () => undefined,
    withStoppingMembers: async (_r, _b, fn) => fn(),
    isMemberStopping: () => stopping,
    listActiveRoomSpeakers: () => [...activeSpeakers.values()].map(s => ({ botId: s.botId })),
    reconcileLedger: async () => {},
    appendRoomRow: async () => ({}),
    runMemberTurn: async () => ({ status: 'done', text: '' }),
    failUnsentCall: () => false,
    scheduleGroupParentWake: async () => {},
    enqueueRoomWork: () => {},
  })

  // Clean read populates cache; activeSpeakers still updates live.
  const first = recovery.roomRowsView()
  assert.equal(cleanRoomViewCache.has('r-cache'), true)
  assert.equal(first[0].activeSpeakers.length, 0)
  activeSpeakers.set('r-cache:a', { botId: 'a' })
  assert.equal(recovery.roomRowsView()[0].activeSpeakers.length, 1)

  // While stopping, cleanRoomViewCache is evicted and not repopulated.
  stopping = true
  recovery.roomRowsView()
  assert.equal(cleanRoomViewCache.has('r-cache'), false)

  // When stoppedAt is set, clean cache stays empty.
  stopping = false
  room.stoppedAt = Date.now()
  recovery.roomRowsView()
  assert.equal(cleanRoomViewCache.has('r-cache'), false)
})

test('groups-turns finally cleanup frees activeSpeakers and coordDb work when startMemberTurn throws before dispatch', async t => {
  const db = openCoordinationDb({ path: ':memory:' })
  t.after(() => db.close())
  const room = {
    id: 'r-err',
    name: 'ErrRoom',
    members: ['a', 'b'],
    sessions: { a: 'sess-a' },
    seq: 0,
    log: [],
  }
  const bots = {
    a: { id: 'a', name: 'Alpha', model: 'm1' },
    b: { id: 'b', name: 'Beta', model: 'm1' },
  }
  const activeSpeakers = new Map()
  const sessionWaiters = new Map()
  const roomQueues = new Map()
  const speakerEvents = []
  let settleReportsCount = 0

  const turns = createGroupTurns({
    ctx: { on: () => () => {}, agents: new Map() },
    getState: () => ({ bots, rooms: { 'r-err': room } }),
    botOf: id => bots[id],
    scheduler: {},
    runtimeConfig: undefined,
    ledger: undefined,
    emitRoomEvent: ev => {
      if (ev.type === 'room-speaker') speakerEvents.push(ev.status)
    },
    graceMs: 0,
    jobNoticeMs: 1_000,
    jobTimeoutMs: 5_000,
    warn: () => {},
    runtime: { disposed: false, adopting: false, startupDeadline: undefined },
    activeSpeakers,
    roomQueues,
    sessionWaiters,
    wakingParents: new Set(),
    roomProbes: (_k, fn) => fn(),
    startupWakes: new Set(),
    groupGoals: () => ({
      goalTaskWorking() {
        throw new Error('sync goal hook boom')
      },
    }),
    roomReports: () => ({
      settleRoomReports: async () => { settleReportsCount += 1 },
    }),
    findRoom: (s, id) => s.rooms[id],
    coordDb: () => db,
    writableCoordDb: () => true,
    mutateRoom: async (_id, fn) => fn(room),
    isSpeakingInRoom: (botId, roomId) => activeSpeakers.has(`${roomId}:${botId}`),
    memberStopGuard: () => () => true,
    awaitRecovery: async () => undefined,
    readTurn: async () => undefined,
    isMemberStopping: () => false,
    discardStoppedMemberInput: () => {},
    buildMemberPrompt: () => ({ text: 'hi', latestSeq: 0 }),
    reconcileLedger: async () => {},
    appendRoomRow: async (_t, e) => ({ ...e, seq: ++room.seq }),
    ensureMemberSession: async () => 'sess-a',
    stopGroupWorks: () => {},
    canDispatch: () => true,
    suspendDelivery: id => db.pauseWork(id, { status: 'needs_verification', reason: 'room_delivery_unknown' }),
    queueInvitation: async () => {},
  })
  t.after(() => {
    turns.offTurnEvents()
    turns.offClaim?.()
    turns.offIdle?.()
    turns.offDiscarded?.()
  })

  const { work } = db.createWork({
    botId: 'a',
    kind: 'room_work',
    originKind: 'group',
    roomId: 'r-err',
    sessionId: 'sess-a',
    status: 'idle',
  })

  await assert.rejects(
    turns.runMemberTurn({
      roomId: 'r-err',
      botId: 'a',
      workId: work.workId,
      triggerText: 'check image',
      contentParts: [{ type: 'image', url: 'x' }],
    }),
    /sync goal hook boom/,
  )

  assert.equal(activeSpeakers.size, 0, 'activeSpeakers must not stay wedged after error')
  assert.equal(sessionWaiters.size, 0)
  assert.equal(roomQueues.size, 0)
  assert.deepEqual(speakerEvents, ['working', 'failed'])
  assert.equal(db.getWork(work.workId).status, 'needs_verification')
  assert.ok(settleReportsCount >= 1)
})

test('groups-turns agent/inbox/discarded settles unclaimed matching waiter, waiterless room_work, and ignores moving/bound/stopped guards', async t => {
  const db = openCoordinationDb({ path: ':memory:' })
  t.after(() => db.close())
  const listeners = new Map()
  const room = {
    id: 'r-disc',
    name: 'DiscardRoom',
    members: ['a', 'b'],
    sessions: { a: 'sess-a', b: 'sess-b' },
    seq: 0,
    log: [],
  }
  const bots = {
    a: { id: 'a', name: 'Alpha' },
    b: { id: 'b', name: 'Beta' },
  }
  const activeSpeakers = new Map()
  const sessionWaiters = new Map()
  const stoppedRoomTurns = new Set()
  let reportSettleCalls = 0
  let kickedParents = []

  const turns = createGroupTurns({
    ctx: {
      on: (ev, fn) => {
        const list = listeners.get(ev) ?? []
        list.push(fn)
        listeners.set(ev, list)
        return () => {
          const cur = listeners.get(ev)
          if (cur) listeners.set(ev, cur.filter(f => f !== fn))
        }
      },
      agents: new Map([['sess-a', { id: 'sess-a', session: { header: { id: 'sess-a' } } }], ['sess-b', { id: 'sess-b', session: { header: { id: 'sess-b' } } }]]),
    },
    getState: () => ({ bots, rooms: { 'r-disc': room } }),
    botOf: id => bots[id],
    scheduler: {
      kickScheduler: async ({ workId }) => { kickedParents.push(workId) },
    },
    runtimeConfig: undefined,
    ledger: undefined,
    emitRoomEvent: () => {},
    graceMs: 0,
    jobNoticeMs: 1_000,
    jobTimeoutMs: 5_000,
    warn: () => {},
    runtime: { disposed: false, adopting: false, startupDeadline: undefined },
    activeSpeakers,
    roomQueues: new Map(),
    sessionWaiters,
    stoppedRoomTurns,
    wakingParents: new Set(),
    roomProbes: (_k, fn) => fn(),
    startupWakes: new Set(),
    groupGoals: () => undefined,
    roomReports: () => ({
      recordRoundOnReports: () => {},
      settleRoomReports: async () => { reportSettleCalls += 1 },
    }),
    findRoom: (s, id) => s.rooms[id],
    coordDb: () => db,
    writableCoordDb: () => true,
    mutateRoom: async (_id, fn) => fn(room),
    isSpeakingInRoom: (botId, roomId) => activeSpeakers.has(`${roomId}:${botId}`),
    memberStopGuard: () => () => true,
    awaitRecovery: async () => undefined,
    readTurn: async () => undefined,
    isMemberStopping: () => false,
    discardStoppedMemberInput: () => {},
    buildMemberPrompt: () => ({ text: 'hi', latestSeq: 0 }),
    reconcileLedger: async () => {},
    appendRoomRow: async (_t, e) => ({ ...e, seq: ++room.seq }),
    ensureMemberSession: async () => 'sess-a',
    stopGroupWorks: () => {},
    canDispatch: () => true,
    suspendDelivery: () => {},
    queueInvitation: async () => {},
  })
  t.after(() => {
    turns.offTurnEvents()
    turns.offClaim?.()
    turns.offIdle?.()
    turns.offDiscarded?.()
  })

  const emitDiscarded = (sid, source) => {
    for (const fn of listeners.get('agent/inbox/discarded') ?? []) {
      fn({ agent: { id: sid, session: { id: sid } }, message: { id: 'msg-1', source } })
    }
  }

  // 1) Moving waiter (wakePending) is NOT settled by synchronous discard during move.
  const movingSettled = []
  sessionWaiters.set('sess-a', {
    roomId: 'r-disc',
    botId: 'a',
    workId: 'w-moving',
    key: 'k-moving',
    bound: false,
    chunks: [],
    isMoving: () => true,
    settle: async res => movingSettled.push(res),
  })
  emitDiscarded('sess-a', { kind: 'omnimux-bots', roomId: 'r-disc', botId: 'a', coordWorkId: 'w-moving', idempotencyKey: 'k-moving' })
  assert.equal(sessionWaiters.has('sess-a'), true)
  assert.equal(movingSettled.length, 0)

  // 2) Unclaimed matching waiter IS settled when not moving.
  const unclaimedSettled = []
  sessionWaiters.set('sess-a', {
    roomId: 'r-disc',
    botId: 'a',
    workId: 'w-unclaimed',
    key: 'k-unclaimed',
    bound: false,
    chunks: [],
    isMoving: () => false,
    settle: async res => unclaimedSettled.push(res),
  })
  emitDiscarded('sess-a', { kind: 'omnimux-bots', roomId: 'r-disc', botId: 'a', coordWorkId: 'w-unclaimed', idempotencyKey: 'k-unclaimed' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sessionWaiters.has('sess-a'), false)
  assert.equal(unclaimedSettled.length, 1)
  assert.equal(unclaimedSettled[0].status, 'stopped')

  // 3) Waiterless queued room_work is stopped in coordDb and wakes parent / settles roomReports.
  const parent = db.createWork({ workId: 'parent-task', botId: 'b', kind: 'task', status: 'waiting' }).work
  const child = db.createWork({
    workId: 'w-waiterless',
    botId: 'b',
    kind: 'room_work',
    originKind: 'group',
    roomId: 'r-disc',
    parentWorkId: parent.workId,
    sessionId: 'sess-b',
    status: 'running',
  }).work
  db.recordDirectDeliveryAttempt({ workId: child.workId, idempotencyKey: 'k-waiterless', sessionId: 'sess-b' })
  db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: 'b', calleeBotId: 'b' })
  emitDiscarded('sess-b', { kind: 'omnimux-bots', roomId: 'r-disc', botId: 'b', coordWorkId: child.workId, idempotencyKey: 'k-waiterless' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(db.getWork(child.workId).status, 'stopped')
  assert.ok(reportSettleCalls >= 1)

  // 4) stoppedRoomTurns guard converts uncommitted claimed turn/end error into stoppedByRequest stop.
  const stoppedResults = []
  stoppedRoomTurns.add('k-stopped-claim')
  sessionWaiters.set('sess-a', {
    roomId: 'r-disc',
    botId: 'a',
    workId: 'w-stopped-claim',
    key: 'k-stopped-claim',
    bound: false,
    claimedTurn: 3,
    chunks: ['partial'],
    settle: async res => stoppedResults.push(res),
  })
  for (const fn of listeners.get('session/event') ?? []) {
    await fn({ id: 'sess-a' }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } } })
  }
  assert.equal(stoppedResults.length, 1)
  assert.equal(stoppedResults[0].status, 'stopped')
  assert.equal(stoppedResults[0].stoppedByRequest, true)
  assert.equal(stoppedResults[0].text, '')
  assert.equal(stoppedRoomTurns.has('k-stopped-claim'), false)
})
