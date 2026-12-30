import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openCoordinationDb } from '../vendor/coordination-db.js'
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
      findByPostKey: key => rows.find(r => r.postKey === key),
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
      findByPostKey: key => rows.find(r => r.postKey === key),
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
    { id: 'user-discard', error: 'Discarded from inbox', stoppedByRequest: true, expectedCause: 'user', expectedBy: 'user', partial: '[PASS]', expectPartial: false },
    { id: 'discard', error: 'Discarded from inbox', expectedCause: 'inbox_discarded', expectedBy: 'system', partial: 'partial note', expectPartial: true },
    { id: 'upstream', error: 'Upstream aborted request', expectedCause: 'upstream_cancelled', expectedBy: 'system', partial: '[PASS]', expectPartial: false },
    { id: 'unknown', error: 'Engine halted unexpectedly', expectedCause: 'unknown', expectedBy: 'system', partial: 'partial result', expectPartial: true },
  ]

  for (const c of cases) {
    const h = makeStopHarness(t, {
      onPrompt: async ({ req, emit, sessionWaiters }) => {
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
        void emit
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

  // Waiterless inbox_discarded stamps resultMeta.stopCause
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
})

test('room-reports preserves Stopped before finishing prefix and emits cause, reason, partial output, and non-pass guidance', async (t) => {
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
  })
  h.room.seq = 1
  h.rows.push({
    seq: 1,
    botId: 'a',
    from: 'a',
    fromName: 'Alpha',
    kind: 'stopped',
    text: '[Stopped]',
    stopCause: 'timeout',
    stopReason: 'Background job reply timed out',
    partialPreview: 'Completed frame 1-12',
    replyForReportId: report.id,
  })
  await h.reports.settleRoomReports(h.room.id)
  const reportWork = h.db.getWork(report.workId)
  assert.equal(reportWork.status, 'done')
  assert.match(reportWork.resultSummary, /Stopped before finishing: Alpha\./)
  assert.match(reportWork.resultSummary, /- Alpha: cause=timeout, reason=Background job reply timed out, partial="Completed frame 1-12"/)
  assert.match(reportWork.resultSummary, /Do not treat stopped work as \[PASS\] or blindly redispatch/)
})
