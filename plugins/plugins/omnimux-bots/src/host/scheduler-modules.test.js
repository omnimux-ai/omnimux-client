import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import * as scheduler from './scheduler.js'
import * as schedulerInfra from './scheduler-infra.js'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { createSchedulerDispatch } from './scheduler-dispatch.js'
import { createSchedulerEvents } from './scheduler-events.js'
import { createSchedulerRecovery } from './scheduler-recovery.js'

const EXPECTED_SCHEDULER_EXPORTS = [
  'acquireHostLock',
  'canonicalDir',
  'createScheduler',
  'enforceSecureDbPermissions',
  'sessionQueue',
]

const EXPECTED_SERVICE_KEYS = [
  'abortWorkExecution',
  'activeClaims',
  'activeToolOfSession',
  'addWorkHeldListener',
  'addWorkSettledListener',
  'adoptLiveWork',
  'close',
  'coordDb',
  'dbPath',
  'dispatchNote',
  'explainQueuedWork',
  'handleSessionEvent',
  'isLiveTurn',
  'isReadOnly',
  'isWorkActive',
  'kickScheduler',
  'liveTurnEntry',
  'liveTurnInfo',
  'lockPath',
  'markStrippedEmptyTurn',
  'noteTurnInfo',
  'notifyWorkHeld',
  'notifyWorkSettled',
  'recordDirectDeliveryAttempt',
  'resumeReturnedWork',
  'staleWaitMs',
  'sweepSilentWorks',
  'yieldToolTurn',
]

test('scheduler.js preserves exact 5-export surface, helper identity, and 28-key service API', () => {
  assert.deepEqual(Object.keys(scheduler).sort(), EXPECTED_SCHEDULER_EXPORTS)
  assert.strictEqual(scheduler.sessionQueue, schedulerInfra.sessionQueue)
  assert.strictEqual(scheduler.acquireHostLock, schedulerInfra.acquireHostLock)
  assert.strictEqual(scheduler.enforceSecureDbPermissions, schedulerInfra.enforceSecureDbPermissions)
  assert.strictEqual(scheduler.canonicalDir, schedulerInfra.canonicalDir)

  const root = mkdtempSync(join(tmpdir(), 'sched-mod-api-'))
  try {
    const svc = scheduler.createScheduler({}, { dshHome: root })
    assert.deepEqual(Object.keys(svc).sort(), EXPECTED_SERVICE_KEYS)
    assert.equal(svc.isReadOnly(), false)
    assert.equal(svc.isLiveTurn('missing-session'), false)
    assert.equal(svc.isWorkActive('missing-work'), false)
    svc.close()
    assert.equal(svc.coordDb.isClosed(), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scheduler-infra enforces sessionQueue serialization, host lock ownership, and canonicalDir fallback', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sched-infra-'))
  try {
    const events = []
    const queue = schedulerInfra.sessionQueue(2)
    await Promise.all([
      queue('s-1', async () => {
        events.push('s1-start')
        await new Promise(resolve => setTimeout(resolve, 10))
        events.push('s1-end')
      }),
      queue('s-1', async () => {
        events.push('s1-second')
      }),
    ])
    assert.deepEqual(events, ['s1-start', 's1-end', 's1-second'])

    const lockPath = join(root, 'host.lock')
    const lock = schedulerInfra.acquireHostLock(lockPath)
    assert.equal(lock.claim(), undefined)
    assert.equal(lock.owns(), true)
    assert.equal((statSync(lockPath).mode & 0o777) === 0o600, true)
    lock.release()
    assert.equal(lock.owns(), false)

    const realDir = join(root, 'real-dir')
    mkdirSync(realDir)
    assert.equal(schedulerInfra.canonicalDir(realDir).endsWith('real-dir'), true)
    assert.equal(schedulerInfra.canonicalDir('   '), undefined)
    assert.equal(schedulerInfra.canonicalDir(join(root, 'missing-dir')), join(root, 'missing-dir'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scheduler-dispatch and scheduler-events wire delivery metadata, stripped turns, and listeners cleanly', () => {
  const pendingDeliveryMeta = new Map()
  const strippedEmptyTurns = new Map()
  const fallbackYieldedSessions = new Map()
  const liveTurns = new Map()
  const listeners = new Map()
  const runtime = { disposed: false, startupDispatch: undefined, pendingPumpAll: false }

  const dispatch = createSchedulerDispatch({
    ctx: { agents: { get: () => undefined } },
    dshHome: '/tmp/dsh',
    botOf: () => undefined,
    chatOf: () => undefined,
    teamDirOf: () => '/tmp/team',
    resolveLogicalSession: () => undefined,
    inputBlocked: () => false,
    isTaskFinishing: () => false,
    onGroupWorkReady: () => {},
    warn: () => {},
    coordDb: {
      recordDirectDeliveryAttempt: () => {},
    },
    dbPath: '/tmp/dsh/coordination.sqlite',
    readOnly: true,
    runtime,
    activeClaims: new Map(),
    activeWorkClaims: new Map(),
    liveTurns,
    fallbackYieldedSessions,
    pendingDeliveryMeta,
    dispatchListeners: new Map(),
    recoveringSessions: new Set(),
    activate: (_id, fn) => fn(),
    pendingBotIds: new Set(),
    pendingWorkIds: new Set(),
    isStopped: () => runtime.disposed,
    emitWorkSettled: () => {},
    applyDeliveryEffects: () => {},
    reconcileReceipt: () => ({}),
    checkMissedEnd: () => {},
    dispatchWithDeadline: () => {},
    isCurrentDelivery: () => true,
    recoverRunningWithNewInput: async () => false,
  })

  dispatch.recordDirectDeliveryAttempt({
    workId: 'w-1',
    idempotencyKey: 'k-1',
    sessionId: 's-1',
    meta: { custom: true },
  })
  assert.deepEqual(pendingDeliveryMeta.get('k-1'), { custom: true })
  assert.equal(dispatch.runningJobsCount('s-1'), 0)

  const events = createSchedulerEvents({
    ctx: {
      on: (eventName, fn) => {
        listeners.set(eventName, fn)
        return () => { listeners.delete(eventName) }
      },
      agents: { get: () => undefined },
    },
    getState: () => ({ bots: {}, sessions: {} }),
    botOf: () => undefined,
    inputBlocked: () => false,
    isTaskFinishing: () => false,
    waitsForApproval: () => false,
    answerText: () => '',
    keepResultFile: () => {},
    coordDb: {
      isClosed: () => false,
    },
    activeClaims: new Map(),
    activeWorkClaims: new Map(),
    liveTurns,
    fallbackYieldedSessions,
    strippedEmptyTurns,
    pendingFallbackNoteAcks: new Map(),
    pendingDeliveryMeta,
    isStopped: () => runtime.disposed,
    emitWorkSettled: () => {},
    applyDeliveryEffects: () => {},
    kickScheduler: async () => {},
    runningJobsCount: dispatch.runningJobsCount,
  })

  assert.equal(listeners.size, 4)
  events.markStrippedEmptyTurn('s-1', 4)
  assert.equal(strippedEmptyTurns.get('s-1')?.turn, 4)
  events.offPreStep()
  events.offSessionEvent()
  events.offAgentStatus()
  assert.equal(listeners.size, 0)
})

test('scheduler-events retires uncommitted foreground aborts/failures without acking unread inbox and handles agent/inbox/discarded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-sched-ev-'))
  try {
    const db = openCoordinationDb({ path: join(dir, 'coord.sqlite') })
    const work = db.createWork({
      workId: 'fg:bot-1',
      botId: 'bot-1',
      kind: 'foreground',
      logicalAddress: 'foreground:bot-1',
      sessionId: 'fg-1',
      status: 'idle',
    }).work
    const msg = db.receiveMessage({ workId: work.workId, kind: 'request', bodyPreview: 'unread question', wake: true }).message
    const claim = db.claimReady({ workId: work.workId })
    const { deliveryKey } = db.beginDeliveryAttempt({
      workId: work.workId,
      claimToken: claim.claimToken,
      exactSeq: msg.seq,
    })

    const listeners = new Map()
    const activeClaims = new Map([[
      'fg-1',
      {
        workId: work.workId,
        claimToken: claim.claimToken,
        claimedRevision: claim.claimedRevision,
        claimedInboxSeq: 0,
        deliveryKey,
        exactSeq: msg.seq,
      },
    ]])
    const activeWorkClaims = new Map([[work.workId, 'fg-1']])
    const settled = []
    const events = createSchedulerEvents({
      ctx: {
        on(ev, fn) {
          const set = listeners.get(ev) ?? new Set()
          listeners.set(ev, set)
          set.add(fn)
          return () => {
            set.delete(fn)
            if (set.size === 0) listeners.delete(ev)
          }
        },
        get: () => undefined,
      },
      coordDb: db,
      isStopped: () => false,
      activeClaims,
      activeWorkClaims,
      liveTurns: new Map([['fg-1', { turn: 1, texts: [], tools: { count: 0, interrupted: () => [] } }]]),
      fallbackYieldedSessions: new Map(),
      strippedEmptyTurns: new Map(),
      pendingFallbackNoteAcks: new Map(),
      pendingDeliveryMeta: new Map(),
      steeringInterrupts: new Map(),
      recoveringSessions: new Set(),
      reconcileReceipt: opts => db.reconcileDeliveryStatus(opts),
      applyDeliveryEffects: () => {},
      emitWorkSettled: ev => settled.push(ev),
      kickScheduler: () => {},
      runningJobsCount: () => 0,
    })

    // Uncommitted failed turn before user/message must preserve unread inbox row and requeue
    for (const fn of listeners.get('session/event') ?? []) {
      fn({ id: 'fg-1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'prestep boom' } } } })
    }
    assert.deepEqual(db.listInbox(work.workId, { unreadOnly: true }).map(r => r.seq), [msg.seq])
    assert.equal(db.getWork(work.workId).status, 'queued')

    // Now test agent/inbox/discarded retiring uncommitted non-room task delivery
    const taskWork = db.createWork({
      workId: 'task:d1',
      botId: 'bot-1',
      kind: 'task',
      originKind: 'bot',
      logicalAddress: 'task:d1',
      sessionId: 'sess-t1',
      status: 'idle',
    }).work
    const req = db.receiveMessage({ workId: taskWork.workId, kind: 'request', bodyPreview: 'do thing', wake: true }).message
    const taskClaim = db.claimReady({ workId: taskWork.workId })
    const { deliveryKey: taskKey } = db.beginDeliveryAttempt({
      workId: taskWork.workId,
      claimToken: taskClaim.claimToken,
      exactSeq: req.seq,
    })
    for (const fn of listeners.get('agent/inbox/discarded') ?? []) {
      fn({
        agent: { id: 'sess-t1' },
        message: { id: taskKey, source: { kind: 'omnimux-bots', coordWorkId: taskWork.workId, idempotencyKey: taskKey } },
        reason: 'dropped',
      })
    }
    await new Promise(resolve => queueMicrotask(resolve))
    assert.deepEqual(db.listInbox(taskWork.workId, { unreadOnly: true }).map(r => r.seq), [req.seq])
    assert.equal(db.getWork(taskWork.workId).activeDeliveryKey, null)

    events.offPreStep()
    events.offSessionEvent()
    events.offAgentStatus()
    assert.equal(listeners.size, 0)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scheduler-recovery verifies current delivery guards, adopts live work, and guards stopped silent sweep', async () => {
  const runtime = { disposed: false, startupDispatch: undefined, pendingPumpAll: false }
  const dbStub = {
    isClosed: () => false,
    getWork: (id) => (id === 'w-active' ? { workId: 'w-active', activeTurn: 3, revision: 1 } : undefined),
    listWaits: () => [],
    listWorks: () => [],
    listInterruptedWorks: () => [],
    reconcileOrphanWaits: () => {},
    peekReady: () => [],
  }

  const recovery = createSchedulerRecovery({
    ctx: { agents: { list: () => [] } },
    dshHome: '/tmp/dsh',
    getState: () => ({ bots: {} }),
    chatOf: () => undefined,
    teamDirOf: () => '/tmp/team',
    resolveLogicalSession: () => undefined,
    inputBlocked: () => false,
    isTaskFinishing: () => false,
    waitsForApproval: () => false,
    onGroupWorkReady: () => {},
    onSilentWorkStalled: () => {},
    runningJobsOfSession: () => 0,
    hasActiveLocalCliActivity: () => false,
    getStallNotified: () => false,
    markStallNotified: () => {},
    silentCheckMs: 60_000,
    approvalsView: () => [],
    recoveryTimeoutMs: 500,
    recoveryRetryMs: 100,
    warn: () => {},
    coordDb: dbStub,
    runtime,
    activeClaims: new Map(),
    activeWorkClaims: new Map(),
    liveTurns: new Map(),
    fallbackYieldedSessions: new Map(),
    strippedEmptyTurns: new Map(),
    pendingFallbackNoteAcks: new Map(),
    pendingDeliveryMeta: new Map(),
    recoveryControllers: new Set(),
    recoveryRetries: new Map(),
    checkingReceipts: new Map(),
    recoveringSessions: new Set(),
    stallAlertInFlight: new Set(),
    probe: (_id, fn) => fn(),
    activate: (_id, fn) => fn(),
    isStopped: () => runtime.disposed,
    emitWorkSettled: () => {},
    applyDeliveryEffects: () => {},
    collectBusySessions: () => new Set(),
    hasCanonicalWorkspaceConflict: () => false,
    dispatchClaimedWork: async () => {},
    kickScheduler: async () => {},
    runningJobsCount: () => 0,
    reconcileReceipt: () => ({}),
  })

  assert.equal(recovery.isCurrentDelivery({ workId: 'w-active', activeTurn: 3, revision: 1 }), true)
  assert.equal(recovery.isCurrentDelivery({ workId: 'w-active', activeTurn: 4, revision: 1 }), false)
  assert.equal(recovery.isCurrentDelivery({ workId: 'w-missing', activeTurn: 1, revision: 1 }), false)

  await recovery.adoptLiveWork()
  assert.equal(runtime.startupDispatch, undefined)

  runtime.disposed = true
  const notified = await recovery.sweepSilentWorks()
  assert.deepEqual(notified, [])
})
