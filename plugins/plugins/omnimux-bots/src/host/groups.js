import { BOTS_SOURCE_KIND } from './delivery.js'
import { sessionQueue } from './scheduler.js'
import { waitForSignal } from './sessions.js'
import { BotError } from './state.js'
import { roomTurnEvidence } from './room-recovery.js'
import {
  ROOM_WORK_GRACE_MS,
  createGroupValidators,
  pickRoom,
} from './groups-helpers.js'
import { createGroupLedger } from './groups-ledger.js'
import { createGroupTurns } from './groups-turns.js'
import { createGroupRecovery } from './groups-recovery.js'
import { createGroupCrudActions } from './groups-crud.js'
import { createGroupTools } from './groups-tools.js'

export {
  MAX_GROUP_MEMBERS,
  MAX_NOTICE_CHARS,
  MAX_ROOM_NAME_CHARS,
  MIN_GROUP_MEMBERS,
  ROOM_LOG_CACHE_MAX,
  ROOM_WORK_GRACE_MS,
  groupBook,
  pickRoom,
} from './groups-helpers.js'

export function createGroupsService(ctx, {
  getState,
  commitState,
  withStateLock,
  botOf,
  ownerOf,
  isMain,
  roster,
  privacy,
  scheduler,
  approvals,
  extraFolders,
  runtimeConfig,
  ledger,
  getTeamDir,
  getDataRoots,
  getGroupTasks,
  getGroupGoals,
  getRoomReports,
  emitRoomEvent = () => {},
  onStateChanged = () => {},
  onGroupSkillsChanged = () => {},
  onRoomRowsChanged = () => {},
  onGroupDeleted,
  graceMs = ROOM_WORK_GRACE_MS,
  recoveryTimeoutMs = 3_000,
  jobNoticeMs = 15_000,
  jobTimeoutMs = 600_000,
  warn = () => {},
} = {}) {
  const activeSpeakers = new Map() // `${roomId}:${botId}` -> state
  const roomQueues = new Map() // roomId -> Promise
  const memberReads = new Map() // Member key -> pending reads, including concurrent calls.
  const memberStops = new Map() // roomId or roomId:botId -> current stop record
  const roomSessionInflight = new Map() // roomId -> Promise
  const sessionWaiters = new Map() // sessionId -> { roomId, botId, workId, callId, chunks, settle }
  const stoppedRoomTurns = new Set()
  const cleanRoomViewCache = new Map()
  const wakingParents = new Set()
  let localLock = Promise.resolve()
  const runtime = {
    disposed: false,
    adopting: true,
    startupDeadline: undefined,
  }
  // An adopted turn can finish while other rooms are still being restored.
  // Its event-driven checks share slots with the initial reads.
  const roomProbes = sessionQueue(3)
  const startupWakes = new Set()

  const runLocked = typeof withStateLock === 'function'
    ? withStateLock
    : (fn) => {
        const next = localLock.then(() => fn())
        localLock = next.then(() => undefined, () => undefined)
        return next
      }

  const groupTasks = () => getGroupTasks?.()
  const groupGoals = () => getGroupGoals?.()
  const roomReports = () => getRoomReports?.()
  const findRoom = (stateObj, roomId) => stateObj?.rooms?.[roomId]
  const coordDb = () => scheduler?.coordDb
  const hasCoordDb = () => {
    const db = coordDb()
    return db != null && !db.isClosed?.()
  }
  const writableCoordDb = () => hasCoordDb() && coordDb().readonly !== true && scheduler?.isReadOnly?.() !== true

  async function mutateState(fn, { sessionId } = {}) {
    return runLocked(async () => {
      const current = getState()
      const draft = structuredClone(current)
      if (!draft.rooms || typeof draft.rooms !== 'object') draft.rooms = {}
      const result = await fn(draft)
      if (result?.__skipSave) return result.value
      await commitState(draft, sessionId ? { sessionId } : undefined)
      return result
    })
  }

  async function mutateRoom(roomId, fn, opts) {
    return mutateState(async (draft) => {
      const target = draft.rooms?.[roomId]
      if (!target) return { __skipSave: true, value: undefined }
      return fn(target, draft)
    }, opts)
  }

  function isSpeakingInRoom(botId, roomId) {
    if (!botId || !roomId) return false
    return activeSpeakers.has(`${roomId}:${botId}`)
  }

  function memberStopGuard(roomId, botId) {
    const key = `${roomId}:${botId}`
    const roomStop = memberStops.get(roomId)
    const memberStop = memberStops.get(key)
    const available = !roomStop?.pending && !memberStop?.pending
    return () => available && !runtime.disposed && memberStops.get(roomId) === roomStop && memberStops.get(key) === memberStop
  }

  function watchMemberRead(key, cancel) {
    const pending = memberReads.get(key) ?? new Set()
    memberReads.set(key, pending)
    pending.add(cancel)
    return () => {
      pending.delete(cancel)
      if (!pending.size) memberReads.delete(key)
    }
  }

  // Bound native waits even for an observer that ignores cancellation. Only
  // evidence reads may retry, once during startup, never an inbox mutation.
  async function awaitRecovery(key, run, retryRead = false) {
    const attempts = retryRead && runtime.startupDeadline ? 2 : 1
    for (let i = 0; i < attempts && !runtime.disposed; i++) {
      const remaining = runtime.startupDeadline ? runtime.startupDeadline - performance.now() : recoveryTimeoutMs
      if (remaining <= 0) return
      const controller = new AbortController()
      const release = watchMemberRead(key, () => controller.abort())
      const expired = new DOMException('Group recovery timed out.', 'TimeoutError')
      const timer = setTimeout(() => controller.abort(expired), Math.min(remaining, recoveryTimeoutMs))
      try {
        return await waitForSignal(controller.signal, () => run(controller.signal))
      } catch (error) {
        if (!controller.signal.aborted) throw error
        if (controller.signal.reason !== expired) return
      } finally {
        clearTimeout(timer)
        release()
      }
    }
  }

  function readTurn(key, sessionId, deliveryKey, isCurrent, jobLimits) {
    return awaitRecovery(key, signal => roomTurnEvidence(ctx, sessionId, deliveryKey,
      () => !signal.aborted && isCurrent(), signal, jobLimits), true)
  }

  async function withStoppingMembers(roomId, botIds, stop, { all = false } = {}) {
    const keys = [...new Set(botIds)].map(botId => `${roomId}:${botId}`)
    if (all) keys.push(roomId) // Members may join during an outstanding cancellation.
    for (const key of keys) {
      const previous = memberStops.get(key)
      // Replace the record to invalidate work that started before this stop.
      memberStops.set(key, { pending: (previous?.pending ?? 0) + 1 })
      // An active recovery can await more evidence even after its waiter was
      // stopped. Leave session provisioning serialized for the next turn.
      for (const cancel of memberReads.get(key) ?? []) cancel()
      if (activeSpeakers.has(key)) roomQueues.delete('turn:' + key)
    }
    try {
      return await stop()
    } finally {
      for (const key of keys) memberStops.get(key).pending -= 1
    }
  }

  function isMemberStopping(roomId, botId) {
    return Boolean(memberStops.get(roomId)?.pending || memberStops.get(`${roomId}:${botId}`)?.pending)
  }

  function discardStoppedMemberInput(roomId, botId, sessionId) {
    const agent = ctx.agents?.get?.(sessionId)
    if (agent?.session?.header?.id !== sessionId || !hasCoordDb()) return
    const db = coordDb()
    // A cold Session can still hold an input from before the stop. Remove only
    // this member's definitively stopped work before an enqueue wakes the driver.
    for (const message of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
      const source = message.source
      if (source?.kind !== BOTS_SOURCE_KIND || source.roomId !== roomId || source.botId !== botId || !source.coordWorkId) continue
      const work = db.getWork(source.coordWorkId)
      if (work?.status !== 'stopped' || work.kind !== 'room_work' || work.originKind !== 'group' ||
          work.roomId !== roomId || work.botId !== botId || work.sessionId !== sessionId) continue
      if (!agent.inbox.remove?.(message.id)) {
        throw new BotError('unknown-delivery', 'A stopped group message is still in the native inbox.')
      }
    }
  }

  function listActiveRoomSpeakers(roomId) {
    const out = []
    for (const [key, entry] of activeSpeakers) {
      if (key.startsWith(`${roomId}:`)) {
        out.push({ botId: entry.botId, workId: entry.workId, callId: entry.callId, startedAt: entry.startedAt })
      }
    }
    return out
  }

  const {
    validateMembers,
    validatePermission,
    resolveRoomWorkDirs,
    resolveRoomTargetLocation,
    roomBySessionId,
    roomSessionForMemberSession,
    resolveGroupSession,
    buildMemberPrompt,
  } = createGroupValidators({
    ctx,
    getState,
    privacy,
    runtimeConfig,
    ledger,
    getTeamDir,
    getDataRoots,
  })

  let recovery

  const {
    reconcileLedger,
    appendRoomRow,
    publishRow,
    readRelayReceipt,
    readRelayCoverage,
    discardRelayContexts,
    logRoomRow,
    readRoomHistory,
    ensureMemberSession,
    ensureRoomSession,
  } = createGroupLedger({
    ctx,
    getState,
    scheduler,
    extraFolders,
    runtimeConfig,
    ledger,
    getTeamDir,
    emitRoomEvent,
    onStateChanged,
    onRoomRowsChanged,
    graceMs,
    warn,
    runtime,
    memberStops,
    roomSessionInflight,
    runLocked,
    roomReports,
    findRoom,
    coordDb,
    writableCoordDb,
    mutateRoom,
    watchMemberRead,
    resolveRoomTargetLocation,
    restoreOpeningPost: (...args) => recovery.restoreOpeningPost(...args),
  })

  const {
    offTurnEvents,
    offClaim,
    offIdle,
    offDiscarded,
    runMemberTurn,
    failUnsentCall,
    scheduleGroupParentWake,
    enqueueRoomWork,
    wakeInvitedSpeakers,
  } = createGroupTurns({
    ctx,
    getState,
    botOf,
    scheduler,
    runtimeConfig,
    ledger,
    emitRoomEvent,
    graceMs,
    jobNoticeMs,
    jobTimeoutMs,
    warn,
    runtime,
    activeSpeakers,
    roomQueues,
    sessionWaiters,
    stoppedRoomTurns,
    wakingParents,
    roomProbes,
    startupWakes,
    groupGoals,
    roomReports,
    findRoom,
    coordDb,
    writableCoordDb,
    mutateRoom,
    isSpeakingInRoom,
    memberStopGuard,
    awaitRecovery,
    readTurn,
    isMemberStopping,
    discardStoppedMemberInput,
    buildMemberPrompt,
    reconcileLedger,
    appendRoomRow,
    ensureMemberSession,
    stopGroupWorks: (...args) => recovery.stopGroupWorks(...args),
    canDispatch: (...args) => recovery.canDispatch(...args),
    suspendDelivery: (...args) => recovery.suspendDelivery(...args),
    queueInvitation: (...args) => recovery.queueInvitation(...args),
  })

  recovery = createGroupRecovery({
    ctx,
    getState,
    botOf,
    scheduler,
    approvals,
    ledger,
    emitRoomEvent,
    onStateChanged,
    recoveryTimeoutMs,
    warn,
    runtime,
    activeSpeakers,
    sessionWaiters,
    stoppedRoomTurns,
    cleanRoomViewCache,
    roomProbes,
    startupWakes,
    groupTasks,
    groupGoals,
    roomReports,
    findRoom,
    coordDb,
    hasCoordDb,
    writableCoordDb,
    mutateRoom,
    isSpeakingInRoom,
    memberStopGuard,
    awaitRecovery,
    readTurn,
    withStoppingMembers,
    isMemberStopping,
    listActiveRoomSpeakers,
    reconcileLedger,
    appendRoomRow,
    runMemberTurn,
    failUnsentCall,
    scheduleGroupParentWake,
    enqueueRoomWork,
  })

  const {
    stopMembers,
    assertStopped,
    stopRoomMember,
    stopRoomWork,
    stopOtherRoomWork,
    triggerGoalTurn,
    onBotDeleted,
    recheckRoomWork,
    adoptRoomWorks,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
    activeInRoom,
    roomRowsView,
  } = recovery

  const {
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    callInGroup,
  } = createGroupCrudActions({
    ctx,
    getState,
    ownerOf,
    isMain,
    roster,
    privacy,
    scheduler,
    approvals,
    extraFolders,
    runtimeConfig,
    ledger,
    emitRoomEvent,
    onStateChanged,
    onGroupSkillsChanged,
    onGroupDeleted,
    getTeamDir,
    getDataRoots,
    graceMs,
    warn,
    memberStops,
    groupTasks,
    groupGoals,
    roomReports,
    findRoom,
    coordDb,
    writableCoordDb,
    mutateState,
    mutateRoom,
    memberStopGuard,
    withStoppingMembers,
    isMemberStopping,
    validateMembers,
    validatePermission,
    resolveRoomWorkDirs,
    reconcileLedger,
    appendRoomRow,
    publishRow,
    ensureMemberSession,
    ensureRoomSession,
    runMemberTurn,
    wakeInvitedSpeakers,
    stopMembers,
    assertStopped,
    stopRoomWork,
  })

  const { tools, disposers } = createGroupTools({
    ctx,
    getState,
    ownerOf,
    isMain,
    privacy,
    coordDb,
    hasCoordDb,
    isSpeakingInRoom,
    readRoomHistory,
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
  })

  return {
    pickRoom: (ref) => pickRoom(ref, getState()),
    appendRoomRow,
    logRoomRow,
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    readRelayReceipt,
    readRelayCoverage,
    discardRelayContexts,
    readRoomHistory,
    ensureMemberSession,
    ensureRoomSession,
    roomBySessionId,
    roomSessionForMemberSession,
    resolveGroupSession,
    callInGroup,
    stopRoomMember,
    stopRoomWork,
    stopOtherRoomWork,
    triggerGoalTurn,
    wakeGroupParent: scheduleGroupParentWake,
    roomRowsView,
    isSpeakingInRoom,
    listActiveRoomSpeakers,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
    activeInRoom,
    onBotDeleted,
    adoptRoomWorks,
    recheckRoomWork,
    tools,
    close() {
      runtime.disposed = true
      offTurnEvents()
      offClaim?.()
      offIdle?.()
      offDiscarded?.()
      for (const active of activeSpeakers.values()) {
        active.abortController?.abort?.()
      }
      for (const pending of memberReads.values()) {
        for (const cancel of pending) cancel()
      }
      memberReads.clear()
      activeSpeakers.clear()
      sessionWaiters.clear()
      stoppedRoomTurns.clear()
      cleanRoomViewCache.clear()
      for (const off of disposers.splice(0)) {
        try { off() } catch { /* ignore */ }
      }
    },
  }
}
