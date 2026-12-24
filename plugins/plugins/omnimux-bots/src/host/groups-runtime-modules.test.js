import test from 'node:test'
import assert from 'node:assert/strict'

import * as groups from './groups.js'
import { createGroupLedger } from './groups-ledger.js'
import { createGroupTurns } from './groups-turns.js'
import { createGroupRecovery } from './groups-recovery.js'
import { registerInvitations } from './room-posts.js'
import { createRoomReportsService } from './room-reports.js'
import { createHandoffsReceipts } from './handoffs-receipts.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'

function reportHarness(t, callerTasks = [], scheduler) {
  const db = openCoordinationDb({ path: ':memory:' })
  t.after(() => db.close())
  const room = { id: 'target', name: 'Target', seq: 0, members: ['worker'] }
  const rows = new Map()
  const reports = createRoomReportsService({
    getCoordDb: () => db,
    scheduler,
    ledger: { record: (book, seq) => book === 'group-target' ? rows.get(seq) : undefined },
    roomOf: () => room,
    botOf: id => ({ id, name: id, sessionId: 'session:' + id, tasks: id === 'caller' ? callerTasks : [] }),
  })
  const register = (id, reportOrigin) => {
    const row = {
      roomId: room.id, openingPost: true, postKey: id, seq: ++room.seq, intent: 'request',
      from: 'caller', route: { to: ['worker'] }, reportOrigin,
      reportId: id, reportWorkId: 'room-report:' + id,
    }
    rows.set(row.seq, row)
    registerInvitations(db, room, row, reports)
    return row.reportWorkId
  }
  return { db, room, reports, register, rows }
}

test('recovered group post with a closed or missing background caller never reports to foreground', async t => {
  const { db, room, reports, register } = reportHarness(t)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const workIds = []
  for (const state of ['done', 'failed', 'stopped', 'missing']) {
    const parentWorkId = 'task:' + state
    if (state !== 'missing') {
      db.createWork({ workId: parentWorkId, botId: 'caller', kind: 'task', logicalAddress: parentWorkId, status: state })
    }
    const reportOrigin = { parentWorkId, fromTaskId: state }
    const reportId = 'post-' + state
    workIds.push(register(reportId, reportOrigin))
    register(reportId, reportOrigin)
  }
  await reports.settleRoomReports(room.id, { startup: true })

  assert.equal(db.listInbox(foreground.workId).length, 0)
  assert.deepEqual(workIds.map(id => db.getWork(id).status), ['stopped', 'stopped', 'stopped', 'stopped'])
  assert.equal(db.listWorks({ botId: 'worker' }).length, 4)
  assert.equal(db.listCalls({ parentWorkId: foreground.workId }).length, 0)
})

test('group reports never substitute a newer room turn or another Bot for the original caller', async t => {
  const { db, room, reports, register } = reportHarness(t)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const newer = db.createWork({
    workId: 'room-turn:newer', botId: 'caller', roomId: 'source', kind: 'room_work', logicalAddress: 'room:source:caller',
  }).work
  const other = db.createWork({ workId: 'task:other', botId: 'other', kind: 'task', logicalAddress: 'task:other' }).work
  const wrongRoom = register('missing-room-work', { parentWorkId: 'room-turn:gone', fromRoomId: 'source' })
  const noWorkId = register('unbound-room-work', { fromRoomId: 'source' })
  const wrongBot = register('wrong-owner', { parentWorkId: other.workId, fromTaskId: 'other' })
  const wrongForeground = register('foreground-fallback', { parentWorkId: foreground.workId, fromTaskId: 'missing-task' })
  await reports.settleRoomReports(room.id, { startup: true })

  for (const workId of [foreground.workId, newer.workId, other.workId]) {
    assert.equal(db.listInbox(workId).length, 0)
  }
  for (const workId of [wrongRoom, noWorkId, wrongBot, wrongForeground]) {
    assert.equal(db.getWork(workId).status, 'stopped')
  }
})

test('recovered group reports wake only the original task, room turn, or foreground caller', async t => {
  const { db, room, reports, register } = reportHarness(t)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const delegated = db.createWork({
    workId: 'delegation:task', botId: 'caller', kind: 'task', apiMeta: { taskId: 'active-task' },
  }).work
  const roomTurn = db.createWork({
    workId: 'room-turn:origin', botId: 'caller', kind: 'room_work', roomId: 'source', logicalAddress: 'room:source:caller',
  }).work
  const taskReport = register('task', { parentWorkId: delegated.workId, fromTaskId: 'active-task' })
  const roomReport = register('room', { parentWorkId: roomTurn.workId, fromRoomId: 'source' })
  const frontReport = register('foreground', {})
  await reports.settleRoomReports(room.id, { startup: true })
  await reports.settleRoomReports(room.id, { startup: true })

  assert.deepEqual(db.listInbox(delegated.workId).map(row => row.payload.replyTo), ['task'])
  assert.deepEqual(db.listInbox(roomTurn.workId).map(row => row.payload.replyTo), ['room'])
  assert.deepEqual(db.listInbox(foreground.workId).map(row => row.payload.replyTo), ['foreground'])
  for (const workId of [taskReport, roomReport, frontReport]) {
    assert.equal(db.getWork(workId).status, 'done')
  }
})

test('recovered group report keeps the original work of a moved foreground turn now owned by a task', async t => {
  const tasks = [
    { id: 'moved-task', workId: 'peer:original', status: 'running' },
    { id: 'closed-task', exchangeId: 'peer:closed', status: 'stopped' },
  ]
  const { db, room, reports, register } = reportHarness(t, tasks)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const original = db.createWork({ workId: 'peer:original', botId: 'caller', kind: 'task' }).work
  const closedTaskWork = db.createWork({ workId: 'peer:closed', botId: 'caller', kind: 'task' }).work
  const movedReport = register('moved', { parentWorkId: original.workId, fromTaskId: 'moved-task' })
  const closedReport = register('closed-task', { parentWorkId: closedTaskWork.workId, fromTaskId: 'closed-task' })
  await reports.settleRoomReports(room.id, { startup: true })

  assert.deepEqual(db.listInbox(original.workId).map(row => row.payload.replyTo), ['moved'])
  assert.equal(db.listInbox(foreground.workId).length, 0)
  assert.equal(db.listInbox(closedTaskWork.workId).length, 0)
  assert.equal(db.getWork(movedReport).status, 'done')
  assert.equal(db.getWork(closedReport).status, 'stopped')
})

test('older group report cannot wake a replacement turn in the same room even with a stored call', async t => {
  for (const original of ['turn:original', undefined]) {
    const { db, room, reports, rows } = reportHarness(t)
    const newer = db.createWork({
      workId: 'turn:newer', botId: 'caller', roomId: 'source', kind: 'room_work', logicalAddress: 'room:source:caller',
    }).work
    const report = db.createWork({
      workId: 'room-report:old', botId: 'caller', kind: 'room_work', roomId: room.id,
      parentWorkId: newer.workId, status: 'waiting', meta: { fromRoomId: 'source', fromSeq: 2 },
    }).work
    db.createCall({ parentWorkId: newer.workId, childWorkId: report.workId, callerBotId: 'caller', calleeBotId: 'caller' })
    room.seq = 1
    rows.set(1, {
      openingPost: true, roomId: room.id, seq: 1, from: 'caller', reportId: 'old', reportWorkId: report.workId,
      reportOrigin: { fromRoomId: 'source', parentWorkId: original },
    })
    await reports.settleRoomReports(room.id, { startup: true })
    assert.equal(db.listInbox(newer.workId, { unreadOnly: true }).length, 0)
    assert.equal(db.listInbox(newer.workId).some(message => message.payload.renderedText), false)
    assert.equal(db.getWork(report.workId).status, 'stopped')
  }
})

test('older group report releases a parked caller without losing other results or bypassing its waits', async t => {
  for (const scenario of ['unread', 'waiting', 'empty', 'foreground']) {
    const kicks = []
    const { db, room, reports } = reportHarness(t, [], { async kickScheduler({ workId }) { kicks.push(workId) } })
    const parent = scenario === 'foreground'
      ? db.ensureForegroundWork({ botId: 'caller' }).work
      : db.createWork({ workId: 'turn:new', botId: 'caller', roomId: 'source', kind: 'room_work', originKind: 'group' }).work
    const report = db.createWork({
      workId: 'room-report:old', botId: 'caller', kind: 'room_work', roomId: room.id,
      parentWorkId: parent.workId, status: 'waiting', meta: { fromTaskId: 'gone' },
    }).work
    db.createCall({ parentWorkId: parent.workId, childWorkId: report.workId, callerBotId: 'caller', calleeBotId: 'caller' })
    if (scenario === 'unread' || scenario === 'waiting') {
      const child = db.createWork({ botId: 'worker' }).work
      db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: 'caller', calleeBotId: 'worker' })
      if (scenario === 'unread') db.settleWork({ workId: child.workId, outcome: 'done', force: true, summary: 'valid result' })
    }
    db.parkWaiting(parent.workId)
    assert.equal(db.getWork(parent.workId).status, 'waiting')
    await reports.settleRoomReports(room.id)
    await reports.settleRoomReports(room.id)
    const expected = scenario === 'unread' ? 'queued' : scenario === 'waiting' ? 'waiting'
      : scenario === 'foreground' ? 'idle' : 'needs_verification'
    assert.equal(db.getWork(parent.workId).status, expected)
    assert.equal(db.getWork(report.workId).status, 'stopped')
    assert.equal(db.listWaits({ workId: parent.workId, status: 'open' }).length, scenario === 'waiting' ? 1 : 0)
    assert.deepEqual(db.listInbox(parent.workId, { unreadOnly: true }).map(m => m.bodyPreview),
      scenario === 'unread' ? ['valid result'] : [])
    assert.deepEqual(kicks, scenario === 'unread' ? [parent.workId] : [])
  }
})

test('older group report checks ownership before writing long replies and after attachment storage', async t => {
  for (const stage of ['before', 'during', 'valid']) {
    const { db, room } = reportHarness(t)
    const parent = db.createWork({ workId: 'task:old', kind: 'task', botId: 'caller' }).work
    const report = db.createWork({
      workId: 'room-report:long', botId: 'caller', kind: 'room_work', roomId: room.id,
      parentWorkId: parent.workId, status: 'waiting', meta: { fromTaskId: 'old', fromSeq: 2 },
    }).work
    let saves = 0
    const attachments = {
      async saveFile() {
        saves++
        if (stage === 'during') db.stopWork(parent.workId)
        return { id: 'saved' }
      },
    }
    const reports = createRoomReportsService({
      getCoordDb: () => db, roomOf: () => room, botOf: id => ({ id, name: id }),
      ledger: { range: () => [{ from: 'worker', text: 'x'.repeat(21_000) }] },
      handoffs: createHandoffsReceipts({ ctx: { get: name => name === 'attachments' ? attachments : undefined } }),
    })
    if (stage === 'before') db.stopWork(parent.workId)
    await reports.settleRoomReports(room.id)
    assert.equal(saves, stage === 'before' ? 0 : 1)
    assert.equal(db.getWork(report.workId).status, stage === 'valid' ? 'done' : 'stopped')
    assert.equal(db.listInbox(parent.workId).length, stage === 'valid' ? 1 : 0)
  }
})

test('recovered group report archives an existing call when the correctly bound task has finished', async t => {
  const { db, room, reports, register } = reportHarness(t)
  const parent = db.createWork({ workId: 'task:old', kind: 'task', botId: 'caller' }).work
  const report = register('finish-later', { fromTaskId: 'old', parentWorkId: parent.workId })
  db.settleWork({ workId: parent.workId, outcome: 'done', force: true })
  await reports.settleRoomReports(room.id)
  assert.equal(db.getWork(report).status, 'done')
  assert.equal(db.listCalls({ childWorkId: report })[0].deliveryStatus, 'archived')
  assert.equal(db.listInbox(parent.workId, { unreadOnly: true }).length, 0)
})

test('older group report already linked to the wrong foreground cannot wake it or expose the reply', async t => {
  const { db, room, reports } = reportHarness(t)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const report = db.createWork({
    workId: 'room-report:misrouted', botId: 'caller', kind: 'room_work', roomId: room.id,
    parentWorkId: foreground.workId, status: 'waiting', meta: { fromTaskId: 'gone' },
  }).work
  db.createCall({ parentWorkId: foreground.workId, childWorkId: report.workId, callerBotId: 'caller', calleeBotId: 'caller' })
  await reports.settleRoomReports(room.id, { startup: true })

  assert.equal(db.listInbox(foreground.workId, { unreadOnly: true }).length, 0)
  assert.equal(db.listInbox(foreground.workId).some(message => message.payload.renderedText), false)
  assert.equal(db.listWaits({ workId: foreground.workId, status: 'open' }).length, 0)
  assert.equal(db.getWork(report.workId).status, 'stopped')
})

test('older group report without a coordination call cannot fall back to foreground after its task stops', async t => {
  const { db, room, reports } = reportHarness(t)
  const foreground = db.ensureForegroundWork({ botId: 'caller' }).work
  const task = db.createWork({
    workId: 'task:closed', botId: 'caller', kind: 'task', logicalAddress: 'task:closed', status: 'stopped',
  }).work
  const report = db.createWork({
    workId: 'room-report:older', botId: 'caller', kind: 'room_work', roomId: room.id,
    parentWorkId: task.workId, status: 'waiting', meta: { fromTaskId: 'closed' },
  }).work
  const misboundReport = db.createWork({
    workId: 'room-report:misbound', botId: 'caller', kind: 'room_work', roomId: room.id,
    parentWorkId: foreground.workId, status: 'waiting', meta: { fromTaskId: 'closed' },
  }).work
  await reports.settleRoomReports(room.id, { startup: true })

  assert.equal(db.listInbox(foreground.workId).length, 0)
  assert.equal(db.getWork(report.workId).status, 'stopped')
  assert.equal(db.getWork(misboundReport.workId).status, 'stopped')
})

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
  assert.equal(typeof groupTurns.offDiscarded, 'function')
  assert.equal(listeners.size, 4)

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
  groupTurns.offDiscarded()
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
