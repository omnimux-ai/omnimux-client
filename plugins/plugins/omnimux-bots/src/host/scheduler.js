import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { isSqliteBusyError, openCoordinationDb } from '../vendor/coordination-db.js'
import {
  acquireHostLock,
  enforceSecureDbPermissions,
  sessionQueue,
} from './scheduler-infra.js'
import { createSchedulerDispatch } from './scheduler-dispatch.js'
import { createSchedulerEvents } from './scheduler-events.js'
import { createSchedulerRecovery } from './scheduler-recovery.js'

export {
  sessionQueue,
  acquireHostLock,
  enforceSecureDbPermissions,
  canonicalDir,
} from './scheduler-infra.js'

export function createScheduler(ctx, {
  dshHome,
  getState,
  botOf,
  chatOf,
  teamDirOf,
  resolveLogicalSession,
  inputBlocked,
  steeringInterrupts,
  isTaskFinishing,
  isQuarantined,
  waitsForApproval,
  onWorkSettled,
  onGroupWorkReady,
  onUnrecoveredWorkFailure,
  onSilentWorkStalled,
  onToolActivityChanged,
  runningJobsOfSession,
  hasActiveLocalCliActivity,
  getStallNotified,
  markStallNotified,
  silentCheckMs = 30 * 60 * 1000,
  silentSweepMs = 60_000,
  answerText,
  keepResultFile,
  approvalsView,
  lockOptions,
  busyTimeoutMs = 5000,
  recoveryTimeoutMs = 30_000,
  recoveryRetryMs = 3_000,
  staleWaitMs = 120_000,
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  mkdirSync(botsDir, { recursive: true, mode: 0o700 })
  try { chmodSync(botsDir, 0o700) } catch {}

  const lockPath = join(botsDir, 'host.lock')
  const dbPath = join(botsDir, 'coordination.sqlite')
  const lock = acquireHostLock(lockPath, lockOptions)
  const foreignHolder = lock.claim()
  let readOnly = foreignHolder !== undefined || Boolean(isQuarantined?.())

  let coordDb
  try {
    coordDb = openCoordinationDb({
      path: dbPath,
      home: botsDir,
      readonly: readOnly,
      busyTimeoutMs,
      logger: warn,
    })
  } catch (error) {
    if (!readOnly && (error?.code === 'SQLITE_READONLY' || error?.code === 'EACCES')) {
      readOnly = true
      lock.release()
      coordDb = openCoordinationDb({
        path: dbPath,
        home: botsDir,
        readonly: true,
        busyTimeoutMs,
        logger: warn,
      })
    } else {
      lock.release()
      throw error
    }
  }
  if (!readOnly) enforceSecureDbPermissions(dbPath)

  const workSettledListeners = new Set()
  const workHeldListeners = new Set()
  if (typeof onWorkSettled === 'function') workSettledListeners.add(onWorkSettled)
  const activeClaims = new Map()
  const activeWorkClaims = new Map()
  const liveTurns = new Map()
  const fallbackYieldedSessions = new Map()
  const strippedEmptyTurns = new Map()
  const pendingFallbackNoteAcks = new Map()
  const pendingDeliveryMeta = new Map()
  const dispatchListeners = new Map()
  const recoveryControllers = new Set()
  const recoveryRetries = new Map()
  const checkingReceipts = new Map()
  const recoveringSessions = new Set()
  const stallAlertInFlight = new Set()
  const probe = sessionQueue(3)
  const activate = sessionQueue(2)
  let silentSweepTimer
  const runtime = {
    disposed: false,
    startupDispatch: undefined,
    pendingPumpAll: false,
  }
  const pendingBotIds = new Set()
  const pendingWorkIds = new Set()

  const isReadOnly = () => Boolean(readOnly || isQuarantined?.() || !lock.owns())
  const isStopped = () => runtime.disposed || !coordDb || coordDb.isClosed?.() || isReadOnly()

  const emitWorkSettled = (payload = {}) => {
    if (runtime.disposed) return
    const work = payload.work
    const workId = payload.workId ?? work?.workId
    const status = payload.status ?? work?.status ?? payload.outcome
    const normalized = {
      ...payload,
      ...(workId !== undefined ? { workId } : {}),
      ...(status !== undefined ? { status } : {}),
    }
    for (const listener of workSettledListeners) {
      try { listener(normalized) } catch (err) { warn('omnimux-bots: work settled listener failed', err) }
    }
  }

  const UNRECOVERED_HOLD_REASONS = new Set([
    'delivery_probe_timeout',
    'interrupted_tools',
    'delegate_delivery_unknown',
    'delivery_status_unreadable',
    'session_bind_unknown',
    'native_claim_returned',
    'follow_up_delivery_unknown',
    'delivery_status_unverified',
    'idle_loop',
    'ask_back_limit',
    'rework_limit',
    'no_progress',
  ])

  function applyDeliveryEffects(effect) {
    for (const workId of effect.wokenParents ?? []) pendingWorkIds.add(workId)
    for (const workId of effect.wokenAskers ?? []) pendingWorkIds.add(workId)
    // A hold is not a settlement. In particular, privacy and group listeners
    // must not release the original call when its tool outcome is unknown.
    if ((effect.paused && (effect.work?.status === 'needs_verification' || effect.work?.status === 'paused')) || effect.work?.status === 'waiting') {
      for (const listener of workHeldListeners) {
        try { listener(effect) } catch (err) { warn('omnimux-bots: work hold listener failed', err) }
      }
    }
    if (
      effect?.paused === true
      && effect.work
      && effect.work.kind !== 'foreground'
      && (effect.work.status === 'needs_verification' || effect.work.status === 'paused')
      && UNRECOVERED_HOLD_REASONS.has(effect.work.pauseReason)
      && typeof onUnrecoveredWorkFailure === 'function'
    ) {
      try { onUnrecoveredWorkFailure(effect.work) } catch (err) { warn('omnimux-bots: unrecovered failure alert callback failed', err) }
    }
  }

  function addWorkSettledListener(listener) {
    workSettledListeners.add(listener)
    return () => workSettledListeners.delete(listener)
  }

  let events
  let recovery

  const {
    collectBusySessions,
    hasCanonicalWorkspaceConflict,
    explainQueuedWork,
    dispatchClaimedWork,
    kickScheduler,
    kickSchedulerSafe,
    clearRetryTimer,
    yieldToolTurn,
    dispatchNote,
    recordDirectDeliveryAttempt,
    runningJobsCount,
  } = createSchedulerDispatch({
    ctx,
    dshHome,
    botOf,
    chatOf,
    teamDirOf,
    resolveLogicalSession,
    inputBlocked,
    isTaskFinishing,
    onGroupWorkReady,
    warn,
    coordDb,
    dbPath,
    readOnly,
    runtime,
    activeClaims,
    activeWorkClaims,
    liveTurns,
    fallbackYieldedSessions,
    pendingDeliveryMeta,
    dispatchListeners,
    recoveringSessions,
    activate,
    pendingBotIds,
    pendingWorkIds,
    staleWaitMs,
    isStopped,
    emitWorkSettled,
    applyDeliveryEffects,
    reconcileReceipt: (...args) => events.reconcileReceipt(...args),
    checkMissedEnd: (...args) => recovery.checkMissedEnd(...args),
    dispatchWithDeadline: (...args) => recovery.dispatchWithDeadline(...args),
    isCurrentDelivery: (...args) => recovery.isCurrentDelivery(...args),
    recoverRunningWithNewInput: (...args) => recovery.recoverRunningWithNewInput(...args),
  })

  events = createSchedulerEvents({
    ctx,
    getState,
    botOf,
    inputBlocked,
    steeringInterrupts,
    isTaskFinishing,
    waitsForApproval,
    answerText,
    keepResultFile,
    coordDb,
    activeClaims,
    activeWorkClaims,
    liveTurns,
    fallbackYieldedSessions,
    strippedEmptyTurns,
    pendingFallbackNoteAcks,
    pendingDeliveryMeta,
    isStopped,
    emitWorkSettled,
    applyDeliveryEffects,
    kickScheduler,
    kickSchedulerSafe,
    runningJobsCount,
    onToolActivityChanged,
    warn,
  })

  const {
    reconcileReceipt,
    markStrippedEmptyTurn,
    handleSessionEvent,
    offPreStep,
    offSessionEvent,
    offAgentStatus,
  } = events

  recovery = createSchedulerRecovery({
    ctx,
    dshHome,
    getState,
    chatOf,
    teamDirOf,
    resolveLogicalSession,
    inputBlocked,
    isTaskFinishing,
    waitsForApproval,
    onGroupWorkReady,
    onSilentWorkStalled,
    runningJobsOfSession,
    hasActiveLocalCliActivity,
    getStallNotified,
    markStallNotified,
    silentCheckMs,
    approvalsView,
    recoveryTimeoutMs,
    recoveryRetryMs,
    warn,
    coordDb,
    runtime,
    activeClaims,
    activeWorkClaims,
    liveTurns,
    fallbackYieldedSessions,
    strippedEmptyTurns,
    pendingFallbackNoteAcks,
    pendingDeliveryMeta,
    recoveryControllers,
    recoveryRetries,
    checkingReceipts,
    recoveringSessions,
    stallAlertInFlight,
    probe,
    activate,
    isStopped,
    emitWorkSettled,
    applyDeliveryEffects,
    collectBusySessions,
    hasCanonicalWorkspaceConflict,
    dispatchClaimedWork,
    kickScheduler,
    kickSchedulerSafe,
    runningJobsCount,
    reconcileReceipt,
  })

  const {
    adoptLiveWork,
    resumeReturnedWork,
    abortWorkExecution,
    sweepSilentWorks,
  } = recovery

  if (!isStopped() && typeof onSilentWorkStalled === 'function' && Number.isFinite(silentSweepMs) && silentSweepMs > 0) {
    silentSweepTimer = setInterval(() => {
      void sweepSilentWorks().catch(err => warn('omnimux-bots: silent work sweep failed', err))
    }, silentSweepMs)
    silentSweepTimer.unref?.()
  }

  function close() {
    if (runtime.disposed) return
    runtime.disposed = true
    if (silentSweepTimer !== undefined) {
      clearInterval(silentSweepTimer)
      silentSweepTimer = undefined
    }
    stallAlertInFlight.clear()
    for (const controller of recoveryControllers) controller.abort()
    for (const timer of recoveryRetries.values()) clearTimeout(timer)
    recoveryRetries.clear()
    clearRetryTimer()
    offPreStep()
    offSessionEvent()
    offAgentStatus()
    activeClaims.clear()
    activeWorkClaims.clear()
    liveTurns.clear()
    fallbackYieldedSessions.clear()
    strippedEmptyTurns.clear()
    pendingFallbackNoteAcks.clear()
    pendingDeliveryMeta.clear()
    pendingBotIds.clear()
    pendingWorkIds.clear()
    runtime.pendingPumpAll = false
    dispatchListeners.clear()
    workSettledListeners.clear()
    workHeldListeners.clear()
    for (const check of checkingReceipts.values()) clearTimeout(check.timer)
    checkingReceipts.clear()
    try { coordDb?.close?.() } catch {}
    if (!readOnly) enforceSecureDbPermissions(dbPath)
    lock.release()
  }

  return {
    coordDb,
    dbPath,
    lockPath,
    isReadOnly,
    isWorkActive: workId => activeWorkClaims.has(workId) || [...liveTurns.values()].some(turn => turn.info?.coordWorkId === workId),
    isLiveTurn: sessionId => liveTurns.has(sessionId),
    liveTurnInfo: sessionId => liveTurns.get(sessionId)?.info,
    liveTurnEntry: sessionId => liveTurns.get(sessionId),
    activeToolOfSession: sessionId => liveTurns.get(sessionId)?.tools?.activeTool?.(),
    noteTurnInfo(sessionId, info) {
      const entry = liveTurns.get(sessionId)
      if (entry) entry.info = info
    },
    activeClaims,
    explainQueuedWork,
    staleWaitMs,
    kickScheduler,
    yieldToolTurn,
    markStrippedEmptyTurn,
    dispatchNote,
    recordDirectDeliveryAttempt,
    handleSessionEvent,
    adoptLiveWork,
    resumeReturnedWork,
    abortWorkExecution,
    sweepSilentWorks,
    addWorkSettledListener,
    addWorkHeldListener(listener) {
      workHeldListeners.add(listener)
      return () => workHeldListeners.delete(listener)
    },
    notifyWorkHeld: applyDeliveryEffects,
    notifyWorkSettled: emitWorkSettled,
    close,
  }
}
