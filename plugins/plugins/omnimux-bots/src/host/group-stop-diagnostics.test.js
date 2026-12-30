import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { classifyGroupStop, sanitizeSingleLine } from './groups-helpers.js'
import { createGroupRecovery } from './groups-recovery.js'
import { createGroupTurns } from './groups-turns.js'
import { createRoomReportsService } from './room-reports.js'

function makeStopHarness(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'omx-stop-diag-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openCoordinationDb({ path: join(dir, 'coord.sqlite'), home: dir })
  t.after(() => db.close())

  const room = { id: 'r-stop', name: 'StopRoom', members: ['a', 'b'], sessions: { a: 'sess-a', b: 'sess-b' }, seq: 0, reports: [] }
  const bots = {
    main: { id: 'main', name: 'Lead', main: true },
    a: { id: 'a', name: 'Alpha' },
    b: { id: 'b', name: 'Beta' },
  }
  const listeners = new Map()
  const rows = []
  const sessionWaiters = new Map()
  const stoppedRoomTurns = new Set()
  const activeSpeakers = new Map()
  const agentsMap = new Map()

  const makeAgent = (sid) => {
    const agent = {
      id: sid,
      session: { id: sid, header: { id: sid } },
      status: 'idle',
      inbox: { nextTurn: [], nextStep: [] },
    }
    agentsMap.set(sid, agent)
    return agent
  }
  makeAgent('sess-a')
  makeAgent('sess-b')
  makeAgent('sess-main')

  const reports = createRoomReportsService({
    getCoordDb: () => db,
    getReadOnly: () => false,
    botOf: id => bots[id],
    roomOf: id => (id === room.id ? room : undefined),
    ledger: {
      range: (_bookId, from, to) => rows.filter(r => r.seq >= from && r.seq <= to),
      findByPostKey: (_bookId, key) => rows.find(r => r.postKey === key),
    },
    scheduler: { coordDb: db, kickScheduler: async () => {} },
    hasActiveRoomTurns: () => false,
    hasActiveRoomCalls: () => false,
  })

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
      agents: {
        get: id => agentsMap.get(id),
        list: () => [...agentsMap.values()],
      },
      sessionController: {
        prompt: async (req) => {
          if (opts.onPrompt) return opts.onPrompt({ req, emit, stoppedRoomTurns, sessionWaiters })
          return { accepted: true, deferred: true }
        },
      },
      sessions: {
        get: id => agentsMap.get(id)?.session,
      },
    },
    getState: () => ({ bots, rooms: { [room.id]: room } }),
    botOf: id => bots[id],
    scheduler: { kickScheduler: async () => {} },
    runtimeConfig: undefined,
    ledger: {
      range: (_bookId, from, to) => rows.filter(r => r.seq >= from && r.seq <= to),
      findByPostKey: (_bookId, key) => rows.find(r => r.postKey === key),
    },
    emitRoomEvent: () => {},
    graceMs: 0,
    jobNoticeMs: opts.jobNoticeMs ?? 1_000,
    jobTimeoutMs: opts.jobTimeoutMs ?? 5_000,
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
    roomReports: () => reports,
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
    buildMemberPrompt: () => ({ text: 'do work', latestSeq: 0 }),
    reconcileLedger: async () => {},
    appendRoomRow: async (_t, entry) => {
      const row = { ...entry, seq: ++room.seq }
      rows.push(row)
      return row
    },
    ensureMemberSession: async (_r, bot) => `sess-${bot.id}`,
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

  const emit = async (ev, payload) => {
    for (const fn of listeners.get(ev) ?? []) await fn(payload)
  }

  return { db, room, bots, rows, sessionWaiters, stoppedRoomTurns, reports, turns, emit }
}

test('stoppedRoomTurns preserves empty returned text while forwarding partialPreview and stopCause=user', async (t) => {
  const h = makeStopHarness(t)
  const settled = []
  h.stoppedRoomTurns.add('k-user-stop')
  h.sessionWaiters.set('sess-a', {
    roomId: h.room.id,
    botId: 'a',
    workId: 'w-user-stop',
    key: 'k-user-stop',
    bound: false,
    claimedTurn: 3,
    chunks: ['Step 1 done\n', 'Step 2 half written'],
    settle: async (res) => { settled.push(res) },
  })
  await h.emit('session/event', {
    sessionId: 'sess-a',
    type: 'turn/end',
    data: { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } },
  })
  assert.equal(settled.length, 1)
  assert.equal(settled[0].status, 'stopped')
  assert.equal(settled[0].stoppedByRequest, true)
  assert.equal(settled[0].text, '')
  assert.equal(settled[0].partialText, 'Step 1 done\nStep 2 half written')
})

test('group stop records typed stopCause, truncated single-line stopReason/partialPreview, and waiterless inbox_discarded metadata', async (t) => {
  const longReason = `Background job\ntimed out after waiting   ${'x'.repeat(240)}`
  const longPartial = `Rendered shot 1\nRendered shot 2   ${'y'.repeat(340)}`
  const cases = [
    { id: 'timeout', error: longReason, stoppedByJob: true, expectedCause: 'timeout', expectedBy: 'system', partial: longPartial, expectPartial: true },
    { id: 'user', error: 'User stopped Alpha', stoppedByRequest: true, expectedCause: 'user', expectedBy: 'user', partial: 'draft plan', expectPartial: true },
    { id: 'user-timeout-msg', error: 'User stopped after checking timeout logs', stoppedByRequest: true, expectedCause: 'user', expectedBy: 'user', partial: 'checked logs', expectPartial: true },
    { id: 'user-discard', error: 'Discarded from inbox', stoppedByRequest: true, expectedCause: 'user', expectedBy: 'user', partial: '[PASS]', expectPartial: false },
    { id: 'discard', error: 'Discarded from inbox', expectedCause: 'inbox_discarded', expectedBy: 'system', partial: 'partial note', expectPartial: true },
    { id: 'upstream', error: 'Upstream aborted request', expectedCause: 'upstream_cancelled', expectedBy: 'system', partial: '[PASS]', expectPartial: false },
    { id: 'unknown', error: 'Engine halted unexpectedly', expectedCause: 'unknown', expectedBy: 'system', partial: 'partial result', expectPartial: true },
  ]

  for (const c of cases) {
    const h = makeStopHarness(t, {
      onPrompt: async ({ req, sessionWaiters }) => {
        const sid = req.sessionId
        queueMicrotask(() => {
          const waiter = sessionWaiters.get(sid)
          if (!waiter) return
          if (c.partial) waiter.chunks.push(c.partial)
          void waiter.settle({
            status: 'stopped',
            text: c.stoppedByRequest ? '' : c.partial,
            ...(c.stoppedByRequest ? { partialText: c.partial } : {}),
            error: c.error,
            stoppedByRequest: Boolean(c.stoppedByRequest),
            stoppedByJob: Boolean(c.stoppedByJob),
          })
        })
        return { deferred: true }
      },
    })
    h.db.createWork({
      workId: `w-${c.id}`,
      botId: 'a',
      kind: 'room_work',
      originKind: 'group',
      roomId: h.room.id,
      status: 'running',
    })
    const res = await h.turns.runMemberTurn({
      roomId: h.room.id,
      botId: 'a',
      triggerText: 'run task',
      senderLabel: 'Lead',
      routeKind: 'request',
      workId: `w-${c.id}`,
      waitGraceMs: 0,
    })
    assert.equal(res.status, 'stopped', c.id)

    const stoppedRow = h.rows.find(r => r.kind === 'stopped')
    assert.ok(stoppedRow, `${c.id} ledger row`)
    assert.equal(stoppedRow.stopCause, c.expectedCause, c.id)
    assert.equal(/[\r\n]/.test(stoppedRow.stopReason), false, `${c.id} single-line reason`)
    assert.ok(stoppedRow.stopReason.length <= 200, `${c.id} reason len <= 200`)
    if (c.expectPartial) {
      assert.ok(stoppedRow.partialPreview, `${c.id} partialPreview present`)
      assert.equal(/[\r\n]/.test(stoppedRow.partialPreview), false, `${c.id} single-line partial`)
      assert.ok(stoppedRow.partialPreview.length <= 300, `${c.id} partial len <= 300`)
    } else {
      assert.equal(stoppedRow.partialPreview, undefined, `${c.id} [PASS] omitted from partialPreview`)
    }

    const dbWork = h.db.getWork(`w-${c.id}`)
    assert.equal(dbWork.status, 'stopped')
    assert.equal(dbWork.error?.stopCause, c.expectedCause, c.id)
    assert.equal(dbWork.error?.by, c.expectedBy, c.id)
    assert.equal(dbWork.error?.stopReason, stoppedRow.stopReason, c.id)
    if (c.expectPartial) {
      assert.equal(dbWork.error?.partialPreview, stoppedRow.partialPreview, c.id)
    } else {
      assert.equal(dbWork.error?.partialPreview, undefined, c.id)
    }
  }

  // Waiterless inbox_discarded stamps resultMeta.stopCause (and stoppedRoomTurns overrides to user)
  const hDisc = makeStopHarness(t)
  hDisc.db.createWork({
    workId: 'w-disc-waiterless',
    botId: 'b',
    kind: 'room_work',
    originKind: 'group',
    roomId: hDisc.room.id,
    status: 'running',
    sessionId: 'sess-b',
  })
  await hDisc.emit('agent/inbox/discarded', {
    agent: { id: 'sess-b', session: { id: 'sess-b' } },
    message: { id: 'm-1', source: { kind: 'omnimux-bots', roomId: hDisc.room.id, botId: 'b', coordWorkId: 'w-disc-waiterless' } },
  })
  assert.equal(hDisc.db.getWork('w-disc-waiterless').error?.stopCause, 'inbox_discarded')
  assert.equal(hDisc.db.getWork('w-disc-waiterless').error?.by, 'system')

  hDisc.db.createWork({
    workId: 'w-disc-guarded',
    botId: 'b',
    kind: 'room_work',
    originKind: 'group',
    roomId: hDisc.room.id,
    status: 'running',
    sessionId: 'sess-b',
    activeDeliveryKey: 'k-disc-guard',
  })
  hDisc.stoppedRoomTurns.add('k-disc-guard')
  await hDisc.emit('agent/inbox/discarded', {
    agent: { id: 'sess-b', session: { id: 'sess-b' } },
    message: { id: 'm-2', source: { kind: 'omnimux-bots', roomId: hDisc.room.id, botId: 'b', coordWorkId: 'w-disc-guarded', idempotencyKey: 'k-disc-guard' } },
  })
  assert.equal(hDisc.db.getWork('w-disc-guarded').error?.stopCause, 'user')
  assert.equal(hDisc.db.getWork('w-disc-guarded').error?.by, 'user')

  // Keyword beyond 200 chars still classifies correctly; tab collapses; ellipsis applied
  const longTimeout = classifyGroupStop({ error: `${'prefix '.repeat(35)}request timeout` })
  assert.equal(longTimeout.stopCause, 'timeout')
  assert.ok(longTimeout.stopReason.length <= 200 && longTimeout.stopReason.endsWith('...'))
  assert.equal(sanitizeSingleLine('a\tb\nc', 50), 'a b c')

  // turn/cancelled without explicit error defaults to upstream_cancelled
  const hCancel = makeStopHarness(t)
  const cancelSettled = []
  hCancel.sessionWaiters.set('sess-a', {
    roomId: hCancel.room.id,
    botId: 'a',
    workId: 'w-cancel',
    key: 'k-cancel',
    bound: true,
    chunks: ['halfway'],
    settle: async (res) => { cancelSettled.push(res) },
  })
  await hCancel.emit('session/event', { sessionId: 'sess-a', type: 'turn/cancelled', data: {} })
  assert.equal(cancelSettled.length, 1)
  assert.equal(classifyGroupStop({ error: cancelSettled[0].error }).stopCause, 'upstream_cancelled')

  // cascadeChildren propagates stopCause/stopReason without parent partialPreview
  hDisc.db.createWork({ workId: 'w-parent', botId: 'a', kind: 'room_work', originKind: 'group', roomId: hDisc.room.id, status: 'running' })
  hDisc.db.createWork({ workId: 'w-child', botId: 'b', kind: 'room_work', originKind: 'group', roomId: hDisc.room.id, status: 'running', parentWorkId: 'w-parent' })
  hDisc.db.createCall({ callId: 'c-casc', parentWorkId: 'w-parent', childWorkId: 'w-child', callerBotId: 'a', calleeBotId: 'b', returnAddress: 'room:r-stop:a', visibleScope: 'room' })
  hDisc.db.stopWork('w-parent', {
    reason: 'Parent stopped',
    by: 'user',
    cascadeChildren: true,
    resultMeta: { stopCause: 'user', stopReason: 'Parent stopped', partialPreview: 'parent only' },
  })
  assert.equal(hDisc.db.getWork('w-child').error?.stopCause, 'user')
  assert.equal(hDisc.db.getWork('w-child').error?.stopReason, 'Parent stopped')
  assert.equal(hDisc.db.getWork('w-child').error?.partialPreview, undefined)
})

test('stopRoomMember persists partialPreview and stopCause synchronously into coordDb before commitTurn completes', async (t) => {
  const h = makeStopHarness(t)
  h.db.createWork({
    workId: 'w-live-stop',
    botId: 'a',
    kind: 'room_work',
    originKind: 'group',
    roomId: h.room.id,
    status: 'running',
    sessionId: 'sess-a',
  })
  const settleArgs = []
  const activeSpeakers = new Map([[`${h.room.id}:a`, {
    sessionId: 'sess-a',
    deliveryKey: 'k-live',
    abortController: new AbortController(),
    settle: async (args) => {
      settleArgs.push(args)
      await new Promise(r => setTimeout(r, 30))
    },
  }]])
  h.sessionWaiters.set('sess-a', {
    roomId: h.room.id,
    botId: 'a',
    workId: 'w-live-stop',
    key: 'k-live',
    chunks: ['Partial frame 1\t', '"quoted"'],
  })
  const recovery = createGroupRecovery({
    ctx: { agents: { get: () => ({ cancel: async () => {} }) } },
    getState: () => ({ bots: h.bots, rooms: { [h.room.id]: h.room } }),
    botOf: id => h.bots[id],
    scheduler: { kickScheduler: async () => {} },
    warn: () => {},
    runtime: { disposed: false },
    activeSpeakers,
    sessionWaiters: h.sessionWaiters,
    stoppedRoomTurns: h.stoppedRoomTurns,
    cleanRoomViewCache: new Map(),
    groupGoals: () => undefined,
    groupTasks: () => undefined,
    emitRoomEvent: () => {},
    onStateChanged: () => {},
    roomReports: () => undefined,
    findRoom: (s, id) => s.rooms[id],
    coordDb: () => h.db,
    writableCoordDb: () => true,
    mutateRoom: async (_id, fn) => fn(h.room),
    withStoppingMembers: async (_r, _b, fn) => fn(),
    reconcileLedger: async () => {},
    appendRoomRow: async (_t, e) => e,
  })
  await recovery.stopRoomMember(h.room.id, 'a', { reason: 'User stopped Alpha' })
  assert.equal(settleArgs.length, 1)
  assert.equal(settleArgs[0].partialText, 'Partial frame 1\t"quoted"')
  const work = h.db.getWork('w-live-stop')
  assert.equal(work.status, 'stopped')
  assert.equal(work.error?.stopCause, 'user')
  assert.equal(work.error?.by, 'user')
  assert.equal(work.error?.stopReason, 'User stopped Alpha')
  assert.equal(work.error?.partialPreview, 'Partial frame 1 "quoted"')
})

test('waitForJob timeout clears stale pre-job Turn 1 chunks while preserving follow-up chunks', async (t) => {
  const runJobTimeoutCase = async ({ followUpText }) => {
    const h = makeStopHarness(t, { jobNoticeMs: 200, jobTimeoutMs: 60 })
    h.db.createWork({
      workId: 'fg-main',
      botId: 'main',
      kind: 'foreground',
      status: 'idle',
      sessionId: 'sess-main',
    })
    const report = h.reports.openRoomReportCall(h.room, {
      id: 'rep-job-1',
      botId: 'main',
      status: 'tracking',
      fromSeq: 2,
      ids: ['a'],
    })
    h.room.seq = 1
    h.rows.push({
      seq: 1,
      postKey: 'pk-open-job',
      reportId: report.id,
      route: { to: ['a'] },
    })
    h.db.createWork({
      workId: 'w-job-timeout',
      botId: 'a',
      kind: 'room_work',
      originKind: 'group',
      roomId: h.room.id,
      status: 'running',
      meta: { postKey: 'pk-open-job' },
    })
    let deliveryKey
    const turnPromise = h.turns.runMemberTurn({
      roomId: h.room.id,
      botId: 'a',
      triggerText: 'run long job',
      senderLabel: 'Lead',
      routeKind: 'request',
      workId: 'w-job-timeout',
      waitGraceMs: 0,
    })
    // Wait for waiter registration
    for (let i = 0; i < 40 && !h.sessionWaiters.has('sess-a'); i += 1) {
      await new Promise(r => setTimeout(r, 5))
    }
    const waiter = h.sessionWaiters.get('sess-a')
    assert.ok(waiter)
    deliveryKey = waiter.key
    const emitJob = (type, data) => h.emit('session/event', { sessionId: 'sess-a', type, data })
    await emitJob('turn/start', { turn: 7 })
    await emitJob('user/message', { source: { kind: 'omnimux-bots', idempotencyKey: deliveryKey }, content: [{ type: 'text', text: 'go' }] })
    await emitJob('assistant/message', { message: { content: [{ type: 'text', text: 'initial update' }] } })
    await emitJob('tool/call', { turn: 7, callId: 'j1', name: 'bash' })
    await emitJob('job/registered', { jobId: 'j1', owner: 'sess-a', kind: 'bash', toolCall: { callId: 'j1', rootCallId: 'j1' } })
    await emitJob('tool/result', { message: { source: { callId: 'j1' }, content: [] } })
    await emitJob('turn/end', { turn: 7, reason: { kind: 'completed' } })
    if (followUpText) {
      await emitJob('job/settled', { jobId: 'j1', owner: 'sess-a', kind: 'bash', status: 'completed', cause: 'producer', toolCall: { callId: 'j1', rootCallId: 'j1' } })
      await emitJob('turn/start', { turn: 8 })
      await emitJob('user/message', { source: { kind: 'tool-jobs', form: 'notice' }, content: [{ type: 'text', text: 'background job j1 (bash: check)' }] })
      await emitJob('assistant/message', { message: { content: [{ type: 'text', text: followUpText }] } })
    }
    const res = await turnPromise
    assert.equal(res.status, 'stopped')
    return {
      row: h.rows.find(r => r.kind === 'stopped'),
      work: h.db.getWork('w-job-timeout'),
    }
  }

  const staleCase = await runJobTimeoutCase({ followUpText: undefined })
  assert.equal(staleCase.work.error?.stopCause, 'timeout')
  assert.equal(staleCase.row?.stopCause, 'timeout')
  assert.equal(staleCase.row?.partialPreview, undefined)
  assert.equal(staleCase.work.error?.partialPreview, undefined)

  const followUpCase = await runJobTimeoutCase({ followUpText: 'follow-up half done' })
  assert.equal(followUpCase.work.error?.stopCause, 'timeout')
  assert.equal(followUpCase.row?.partialPreview, 'follow-up half done')
  assert.equal(followUpCase.work.error?.partialPreview, 'follow-up half done')
})

test('room-reports preserves Stopped before finishing prefix, escapes quotes, filters report.ids, and keeps details on room stop', async (t) => {
  const h = makeStopHarness(t)
  h.db.createWork({
    workId: 'fg-main',
    botId: 'main',
    kind: 'foreground',
    status: 'idle',
    sessionId: 'sess-main',
  })
  const report = h.reports.openRoomReportCall(h.room, {
    id: 'rep-stop-1',
    botId: 'main',
    status: 'tracking',
    fromSeq: 1,
    ids: ['a'],
  })
  h.room.seq = 3
  h.rows.push(
    {
      seq: 1,
      botId: 'a',
      from: 'a',
      fromName: 'Alpha',
      kind: 'stopped',
      text: '[Stopped]',
      stopCause: 'timeout',
      stopReason: 'Background job reply timed out',
      partialPreview: 'Completed "frame 1-12"',
      replyForReportId: report.id,
    },
    {
      seq: 2,
      botId: 'b',
      from: 'b',
      fromName: 'Beta',
      kind: 'stopped',
      text: '[Stopped]',
      stopCause: 'user',
      stopReason: 'Excluded by report.ids',
      replyForReportId: report.id,
    },
    {
      seq: 3,
      botId: 'a',
      from: 'a',
      fromName: 'Alpha',
      kind: 'stopped',
      text: '[Stopped]',
      replyForReportId: report.id,
    },
  )
  await h.reports.settleRoomReports(h.room.id)
  const reportWork = h.db.getWork(report.workId)
  assert.equal(reportWork.status, 'done')
  assert.match(reportWork.resultSummary, /Stopped before finishing: Alpha\./)
  assert.match(reportWork.resultSummary, /- Alpha: cause=timeout, reason=Background job reply timed out, partial="Completed \\"frame 1-12\\""/)
  assert.equal(reportWork.resultSummary.includes('Beta'), false)
  assert.match(reportWork.resultSummary, /Do not treat stopped work as \[PASS\] or blindly redispatch/)

  // report.stopped === true (via stopRoomReports) still surfaces member stoppedDetails
  const roomStopReport = h.reports.openRoomReportCall(h.room, {
    id: 'rep-stop-all',
    botId: 'main',
    status: 'tracking',
    fromSeq: 1,
  })
  h.rows[0].replyForReportId = roomStopReport.id
  h.reports.stopRoomReports(h.room.id)
  await h.reports.settleRoomReports(h.room.id)
  const roomStopWork = h.db.getWork(roomStopReport.workId)
  assert.match(roomStopWork.resultSummary, /Work in "StopRoom" was stopped before finishing\./)
  assert.match(roomStopWork.resultSummary, /- Alpha: cause=timeout/)
  assert.match(roomStopWork.resultSummary, /Do not treat stopped work as \[PASS\]/)
})
