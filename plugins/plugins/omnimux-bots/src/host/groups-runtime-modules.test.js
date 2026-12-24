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
