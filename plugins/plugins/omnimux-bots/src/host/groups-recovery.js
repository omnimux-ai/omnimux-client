import { isDeepStrictEqual } from 'node:util'
import { roomVisible } from '../vendor/room-message.js'
import { cancelNativeSession } from './sessions.js'
import { BotError } from './state.js'
import { recoverInvitation } from './room-recovery.js'
import { invitationId } from './room-posts.js'
import {
  PARTIAL_PREVIEW_MAX,
  TERMINAL_STATUSES,
  assertWritable,
  classifyGroupStop,
  groupBook,
  parseBotText,
  pickRoom,
  resolveMemberBot,
  sanitizeSingleLine,
} from './groups-helpers.js'

export function createGroupRecovery({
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
  stoppedRoomTurns = new Set(),
  cleanRoomViewCache = new Map(),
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
}) {
  function sameRoomLog(a, b) {
    if (a === b) return true
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i] && !isDeepStrictEqual(a[i], b[i])) return false
    }
    return true
  }

  // Include intents durable in the ledger but not yet checkpointed in SQLite.
  // The post-commit recovery callbacks must see the stop before they can run.
  async function stopPendingInvitations(roomId, botIds, reason) {
    if (!ledger || !writableCoordDb()) return
    await mutateRoom(roomId, async target => {
      const behind = ledger.lastSeq(groupBook(roomId)) > (target.seq ?? 0)
      if (behind) await reconcileLedger(target)
      const db = coordDb()
      for (const work of db.listWorks({ roomId, kind: 'room_work', status: 'idle', limit: -1 })) {
        if (work.meta?.postKey && botIds.includes(work.botId)) db.stopWork(work.workId, { reason, by: 'user' })
      }
      if (!behind) return { __skipSave: true }
    })
  }

  function stopGroupWorks(roomId, botIds, reason, by, workId, stopMeta) {
    if (!writableCoordDb()) return
    const db = coordDb()
    const works = workId
      ? [db.getWork(workId)]
      : db.listWorks({ roomId, kind: 'room_work', activeOnly: true, limit: -1 })
    const { stopCause, stopReason } = classifyGroupStop({
      stoppedByRequest: by === 'user',
      error: reason,
    })
    const resultMeta = {
      stopCause: stopMeta?.stopCause ?? stopCause,
      stopReason: stopMeta?.stopReason ?? stopReason,
      ...(stopMeta?.partialPreview ? { partialPreview: stopMeta.partialPreview } : {}),
    }
    const stopBy = resultMeta.stopCause === 'user' ? 'user' : 'system'
    for (const work of works) {
      if (work?.kind !== 'room_work' || work.originKind !== 'group' || work.roomId !== roomId || !botIds.includes(work.botId) ||
          TERMINAL_STATUSES.has(work.status)) continue
      const result = db.stopWork(work.workId, { reason: resultMeta.stopReason, by: stopBy, resultMeta })
      for (const id of result.wokenParents) {
        const parent = db.getWork(id)
        if (parent?.originKind === 'group') void scheduleGroupParentWake(id)
        else void scheduler?.kickScheduler?.({ workId: id })?.catch(error => warn('Could not wake the caller of stopped group work', error))
      }
    }
  }

  async function stopMemberExecution(roomId, botId, reason, by) {
    const key = `${roomId}:${botId}`
    cleanRoomViewCache.delete(roomId)
    const active = activeSpeakers.get(key)
    if (active?.deliveryKey) stoppedRoomTurns.add(active.deliveryKey)
    if (writableCoordDb()) {
      for (const w of coordDb().listWorks({ roomId, kind: 'room_work', activeOnly: true, limit: -1 })) {
        if (w.originKind === 'group' && w.botId === botId && w.activeDeliveryKey) {
          stoppedRoomTurns.add(w.activeDeliveryKey)
        }
      }
    }
    let settlement
    let partialPreview = ''
    if (active) {
      const waiter = sessionWaiters.get(active.sessionId)
      const partialText = waiter?.jobs?.partialText?.() || waiter?.chunks?.join('') || ''
      const partialParsed = parseBotText(partialText)
      partialPreview = partialParsed.passed ? '' : sanitizeSingleLine(partialParsed.text || partialText, PARTIAL_PREVIEW_MAX)
      active.abortController?.abort?.()
      sessionWaiters.delete(active.sessionId)
      if (active.settle) {
        settlement = active.settle({
          status: 'stopped',
          error: reason,
          stoppedByRequest: true,
          ...(partialText ? { partialText } : {}),
        })
      } else {
        activeSpeakers.delete(key)
      }
    }
    // A rejected ledger write must not leave an already delivered turn running.
    const stopWorks = async () => stopGroupWorks(roomId, [botId], reason, by, undefined, partialPreview ? { partialPreview } : undefined)

    const current = findRoom(getState(), roomId)?.sessions?.[botId]
    const sessions = new Set([active?.sessionId, current].filter(Boolean))
    const cancel = async sessionId => {
      approvals?.cancelApprovalsForSession?.(sessionId)
      const agent = ctx.agents?.get?.(sessionId)
      if (typeof agent?.cancel === 'function') {
        await agent.cancel({ kind: 'hook', reason }, { keepInbox: false })
      } else {
        await cancelNativeSession(ctx, sessionId)
      }
    }
    const results = await Promise.allSettled([settlement, stopWorks(), ...Array.from(sessions, cancel)])
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
    if (failures.length) throw new AggregateError(failures, 'Could not cancel the group member session.')
  }

  async function stopMembers(roomId, botIds, reason, { by = 'user', all = false } = {}) {
    cleanRoomViewCache.delete(roomId)
    const failures = []
    try {
      await stopPendingInvitations(roomId, botIds, reason)
    } catch (error) {
      failures.push(error)
    }
    if (all) {
      try {
        roomReports()?.stopRoomReports?.(roomId)
      } catch (error) {
        failures.push(error)
      }
    }
    const results = await Promise.allSettled(botIds.map(botId => stopMemberExecution(roomId, botId, reason, by)))
    for (const result of results) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
    return failures
  }

  function assertStopped(failures) {
    if (failures.length) {
      throw new BotError('unavailable', 'Some group work could not be stopped. Try stopping the group again.', {
        cause: new AggregateError(failures),
      })
    }
  }

  async function stopRoomMember(roomRef, botRef, { reason = 'Stopped by user', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)
    const bot = resolveMemberBot(stateObj, botRef)
    if (!bot || !room.members.includes(bot.id)) throw new BotError('not-found', `Bot "${String(botRef ?? '')}" is not a group member.`)

    return withStoppingMembers(room.id, [bot.id], async () => {
      const failures = await stopMembers(room.id, [bot.id], reason)
      if (!quiet) {
        if (!failures.length) {
          await mutateRoom(room.id, (target) => appendRoomRow(target, {
            from: 'system',
            fromName: 'System',
            text: `${bot.name} stopped (${reason}).`,
            route: roomVisible(),
          }))
        }
        await groupGoals()?.goalTaskReset?.(room.id, bot.id, reason)?.catch?.(() => {})
        await groupTasks()?.blockTasks?.(room.id, bot.id, { cause: 'stopped' })?.catch?.(() => {})
        onStateChanged()
        if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, botId: bot.id, reason })
        void roomReports()?.settleRoomReports?.(room.id)?.catch?.(err => warn('omnimux-bots: settling room reports failed', err))
      }
      assertStopped(failures)
      return { stopped: true, roomId: room.id, botId: bot.id }
    })
  }

  async function stopRoomWork(roomRef, { reason = 'Stopped all group work', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    return withStoppingMembers(room.id, room.members, async () => {
      const now = Date.now()
      const failures = await stopMembers(room.id, room.members, reason, { all: true })
      await mutateRoom(room.id, async target => {
        target.stoppedAt = now
        if (!quiet && !failures.length) {
          await appendRoomRow(target, {
            from: 'system',
            fromName: 'System',
            text: `Group work stopped (${reason}).`,
            route: roomVisible(),
          })
        }
      })
      await groupGoals()?.goalUserStopped?.(room.id)?.catch?.(() => {})
      await groupTasks()?.blockTasks?.(room.id, undefined, { cause: 'stopped' })?.catch?.(() => {})
      if (!quiet) {
        onStateChanged()
        if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, all: true, reason })
        void roomReports()?.settleRoomReports?.(room.id)?.catch?.(err => warn('omnimux-bots: settling room reports failed', err))
      }
      assertStopped(failures)
      return { stopped: true, roomId: room.id }
    }, { all: true })
  }

  async function stopOtherRoomWork(roomRef, keepBotId, { reason = 'Goal stopped' } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) return { stopped: false }
    const others = (room.members ?? []).filter(id => id !== keepBotId)
    return withStoppingMembers(room.id, others, async () => {
      const failures = await stopMembers(room.id, others, reason, { by: keepBotId })
      for (const otherId of others) {
        await groupTasks()?.blockTasks?.(room.id, otherId, { cause: 'stopped' })?.catch?.(() => {})
      }
      onStateChanged()
      if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, keepBotId, reason })
      assertStopped(failures)
      return { stopped: true, roomId: room.id, keepBotId }
    })
  }

  async function triggerGoalTurn(roomId, kindOrOpts, promptArg) {
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    if (!room) return null
    const opts = typeof kindOrOpts === 'object' && kindOrOpts !== null ? kindOrOpts : {}
    const targetBotId = opts.botId || room.admin || room.members?.[0]
    if (!targetBotId) return null
    const prompt = opts.prompt ?? promptArg ?? 'Review the current group goal state and take the next step.'
    return runMemberTurn({
      roomId: room.id,
      botId: targetBotId,
      triggerText: prompt,
      senderLabel: 'Goal Coordinator',
      routeKind: 'goal',
    })
  }

  async function onBotDeleted(deletedBotId, touchedRoomIds = []) {
    for (const roomId of touchedRoomIds) {
      cleanRoomViewCache.delete(roomId)
      const room = findRoom(getState(), roomId)
      const currentSid = room?.sessions?.[deletedBotId]
      if (currentSid) approvals?.cancelApprovalsForSession?.(currentSid)
      for (const seg of room?.segments?.[deletedBotId] ?? []) {
        const segId = seg?.sessionId
        if (segId && segId !== currentSid) approvals?.cancelApprovalsForSession?.(segId)
      }
      const key = `${roomId}:${deletedBotId}`
      const active = activeSpeakers.get(key)
      if (active) {
        active.abortController?.abort?.()
        activeSpeakers.delete(key)
      }
      await groupGoals()?.goalMemberRemoved?.(roomId, deletedBotId)?.catch?.(() => {})
      await groupTasks()?.cancelMemberTasks?.(roomId, deletedBotId, 'Bot deleted')?.catch?.(() => {})
    }
    if (writableCoordDb()) {
      const activeWorks = coordDb().listWorks({ botId: deletedBotId, kind: 'room_work', activeOnly: true })
        .filter(w => w.originKind === 'group')
      for (const work of activeWorks) {
        try {
          coordDb().stopWork(work.workId, { reason: 'Bot deleted', by: 'system' })
        } catch { /* ignore */ }
      }
    }
    const touchedRooms = touchedRoomIds.map(id => findRoom(getState(), id)).filter(Boolean)
    await roomReports()?.forgetBotRoomReports?.(deletedBotId, touchedRooms)
    for (const roomId of touchedRoomIds) {
      await roomReports()?.settleRoomReports?.(roomId)
    }
  }

  function canDispatch(work, room) {
    return work && ['idle', 'running', 'queued', 'waiting'].includes(work.status) &&
      room?.members?.includes(work.botId) && !room.stoppedAt && !botOf(work.botId)?.private &&
      !isMemberStopping(room.id, work.botId) &&
      (!work.meta?.relay || work.meta.relay === room.sessionId)
  }

  function suspendDelivery(id) {
    if (!writableCoordDb()) return
    coordDb().pauseWork(id, { status: 'needs_verification', reason: 'room_delivery_unknown' })
    onStateChanged()
  }

  async function queueInvitation(input, claimedInvitation = false) {
    try {
      return await runMemberTurn({ ...input, claimedInvitation, waitGraceMs: 0 })
    } catch (error) {
      suspendDelivery(input.workId)
      warn('Group invitation requires verification', error)
    }
  }

  function restoreOpeningPost(room, row) {
    for (const id of row.route.to) {
      const work = coordDb().getWork(invitationId(row.postKey, id))
      if (work?.status === 'idle') restoreInvitation(room, work, row)
    }
  }

  function restoreInvitation(room, work, row) {
    const run = () => queueInvitation({
      roomId: room.id, botId: work.botId, workId: work.workId, restoreRow: row,
    })
    const pending = row.route.ordered ? enqueueRoomWork(room.id, run) : run()
    void pending.catch(error => {
      suspendDelivery(work.workId)
      warn('Group invitation could not be restored', error)
    })
  }

  async function recoverWork(work, manual = false, isCurrent = memberStopGuard(work.roomId, work.botId)) {
    const db = coordDb()
    const { workId, roomId, botId, activeDeliveryKey, sessionId } = work
    const isCurrentDelivery = () => {
      if (!isCurrent()) return false
      const latest = db.getWork(workId)
      return latest?.status === work.status && latest.activeDeliveryKey === activeDeliveryKey && latest.sessionId === sessionId
    }
    if (!isCurrentDelivery()) return
    const room = findRoom(getState(), roomId)
    if (!room || !room.members.includes(botId) || !botOf(botId) || botOf(botId).private || room.stoppedAt ||
        (work.meta?.relay && work.meta.relay !== room.sessionId) ||
        (sessionId && room.sessions?.[botId] !== sessionId)) {
      db.stopWork(workId, { reason: 'Original group or recipient is no longer available' })
      return
    }
    const required = db.listWaits({ workId, status: 'open' }).some(w => w.required)
    if (!activeDeliveryKey) {
      if (failUnsentCall(work)) return
      if (required) {
        db.parkWaiting(workId)
        return
      }
      if (db.listInbox(workId, { unreadOnly: true, includeNotes: false }).some(m => ['answer', 'result'].includes(m.kind))) {
        return 'synthesize'
      }
      if (work.meta?.postKey && !work.apiMeta?.attempted) {
        const row = ledger.findByPostKey(groupBook(roomId), work.meta.postKey)
        if (!manual && work.status === 'idle' && row?.openingPost && row.route?.to?.includes(botId)) return row
        if (manual && row?.seq <= room.seq) {
          const input = await awaitRecovery(roomId + ':' + botId, signal => recoverInvitation(ctx, room, work, row, signal))
          if (!input || !isCurrentDelivery()) return
          db.transaction(() => {
            db.resumeWork(workId, { resumeChain: false, resetProgress: false })
            if (!db.claimReady({ workId, owner: 'groups:verify' })) throw new BotError('conflict', 'Invitation is no longer pending.')
          })
          void queueInvitation(input, true)
          return
        }
      }
      return suspendDelivery(workId)
    }
    const proof = await readTurn(roomId + ':' + botId, sessionId, activeDeliveryKey, isCurrentDelivery)
    if (!isCurrentDelivery()) return
    // An open wait proves a dependency, not that the parent turn finished.
    // Parking it would erase the only key capable of verifying that turn.
    if (!proof || isSpeakingInRoom(botId, roomId)) return suspendDelivery(workId)
    if (manual) {
      const resumed = db.resumeWork(workId, { resumeChain: false, resetProgress: false })
      if (resumed.work.status === 'queued') db.claimReady({ workId, owner: 'groups:verify' })
    }
    await runMemberTurn({
      roomId, botId, workId, recovery: work, callId: work.meta?.callId,
      askedBy: work.meta?.askedBy ?? work.meta?.callerBotId, routeKind: work.meta?.routeKind,
    })
  }

  async function recheckRoomWork(work) {
    assertWritable(scheduler?.isReadOnly)
    if (work?.originKind !== 'group' || work.pauseReason !== 'room_delivery_unknown') {
      throw new BotError('conflict', 'This group delivery is no longer pending verification.')
    }
    const isCurrent = memberStopGuard(work.roomId, work.botId)
    try {
      const recovered = await recoverWork(work, true, isCurrent)
      if (recovered === 'synthesize' && isCurrent()) {
        const db = coordDb()
        const current = db.getWork(work.workId)
        if (current.status === 'needs_verification' && !current.activeDeliveryKey &&
            current.pauseReason === 'room_delivery_unknown') {
          db.resumeWork(work.workId, { resumeChain: false, resetProgress: false })
          void scheduleGroupParentWake(work.workId).catch(error => {
            suspendDelivery(work.workId)
            warn('Could not resume group result delivery', error)
          })
        }
      }
    } catch (error) {
      warn('Group delivery evidence unavailable', error)
      if (isCurrent()) suspendDelivery(work.workId)
    }
    const current = coordDb().getWork(work.workId)
    if (!isCurrent() || current.status === 'stopped') {
      return { resumed: false, work: current, resumedWorkIds: [], queuedWorkIds: [] }
    }
    if (current.status === 'needs_verification') {
      throw new BotError('unknown-delivery', 'The original group delivery still cannot be verified.')
    }
    onStateChanged()
    return { resumed: true, work: current, resumedWorkIds: [work.workId], queuedWorkIds: [] }
  }

  async function adoptRoomWorks() {
    if (!writableCoordDb()) return
    const db = coordDb()
    const blocked = new Set()
    const deferred = new Set()
    async function repair(roomId) {
      try {
        await mutateRoom(roomId, async target => {
          const before = target.seq
          const previous = target.log
          try {
            await reconcileLedger(target)
          } catch (error) {
            // Only retry ledger reconciliation, never a failed state commit.
            // An uncertain write is reported separately as unknown-delivery.
            if (error?.code !== 'EIO' || deferred.has(roomId)) throw error
            deferred.add(roomId)
            return { __skipSave: true }
          }
          if (target.seq === before && sameRoomLog(previous, target.log)) return { __skipSave: true }
        })
      } catch (error) {
        blocked.add(roomId)
        warn('Group history could not be reconciled', error)
      }
    }
    for (const room of Object.values(getState().rooms ?? {})) await repair(room.id)
    if (deferred.size) {
      // One shared delay outside the state lock, before any invitations run.
      await new Promise(resolve => setTimeout(resolve, 50))
      for (const roomId of deferred) {
        if (runtime.disposed || !writableCoordDb()) return
        await repair(roomId)
      }
    }
    const works = db.listWorks({ kind: 'room_work', activeOnly: true, limit: -1 })
      .filter(w => w.originKind === 'group' && (['running', 'queued', 'waiting', 'idle'].includes(w.status) ||
        (w.pauseReason === 'room_delivery_unknown' && w.activeDeliveryKey)))
      .sort((a, b) => (a.meta?.postSeq ?? 0) - (b.meta?.postSeq ?? 0))
    const invitations = new Map()
    // Ledger repair stays serialized. After it commits, independent room
    // probes share one startup budget and each room keeps its post order.
    runtime.startupDeadline = performance.now() + 3 * recoveryTimeoutMs
    await Promise.all(works.map(candidate => roomProbes(candidate.roomId, async () => {
      const work = db.getWork(candidate.workId)
      if (!work || TERMINAL_STATUSES.has(work.status)) return
      try {
        if (blocked.has(work.roomId)) {
          suspendDelivery(work.workId)
          return
        }
        const recovered = await recoverWork(work, work.pauseReason === 'room_delivery_unknown')
        if (recovered?.openingPost) invitations.set(recovered.postKey, recovered)
        if (recovered === 'synthesize') startupWakes.add(work.workId)
      } catch (error) {
        warn('Interrupted group work requires verification', error)
        suspendDelivery(work.workId)
      }
    })))
    runtime.startupDeadline = undefined
    runtime.adopting = false
    for (const id of startupWakes) void scheduleGroupParentWake(id)
    startupWakes.clear()
    for (const row of invitations.values()) {
      restoreOpeningPost(findRoom(getState(), row.roomId), row)
    }
    for (const roomId of new Set(works.map(w => w.roomId))) {
      if (hasActiveRoomCalls(roomId) || hasActiveRoomTurns(roomId)) continue
      if (db.listWorks({ roomId, status: 'needs_verification', kind: 'room_work' }).length) {
        await groupGoals()?.markGoalIdleOnStartup?.(roomId)
        await groupTasks()?.blockTasks?.(roomId, undefined, { cause: 'restarted' })
      }
    }
  }

  function hasActiveRoomTurns(roomId, reportId) {
    for (const turn of activeSpeakers.values()) {
      if (turn.roomId === roomId && (!reportId || !turn.reportId || turn.reportId === reportId)) return true
    }
    return false
  }

  function hasActiveRoomCalls(roomId, { memberIds, ignoreTaskId, ignoreBotId, reportId } = {}) {
    if (!hasCoordDb()) return false
    const works = coordDb().listWorks({ kind: 'room_work', roomId, activeOnly: true })
    const ignoredBotIdle = ignoreTaskId !== undefined && ignoreBotId !== undefined && !isSpeakingInRoom(ignoreBotId, roomId)
    return works.some((w) => {
      if (w.originKind !== 'group') return false
      if (w.status === 'paused' || w.status === 'needs_verification' || w.status === 'stopping') return false
      if (Array.isArray(memberIds) && !memberIds.includes(w.botId)) return false
      if (ignoredBotIdle && w.botId === ignoreBotId) return false
      if (reportId && w.meta?.postKey) {
        const opening = ledger.findByPostKey(groupBook(roomId), w.meta.postKey)
        if (opening?.reportId && opening.reportId !== reportId) return false
      }
      return true
    })
  }

  function activeInRoom(roomOrId, botId, _ignoreTaskId) {
    if (botId === undefined) {
      const rid = typeof roomOrId === 'string' ? roomOrId : roomOrId?.id
      return new Set(listActiveRoomSpeakers(rid).map(s => s.botId))
    }
    const room = typeof roomOrId === 'string' ? findRoom(getState(), roomOrId) : roomOrId
    if (!room || !(room.members ?? []).includes(botId)) return false
    return isSpeakingInRoom(botId, room.id)
  }

  function roomRowsView() {
    const stateObj = getState()
    const rooms = Object.values(stateObj.rooms ?? {})
    const activeIds = new Set()
    const out = rooms.map(room => {
      activeIds.add(room.id)
      const bookRows = ledger?.records?.(groupBook(room.id))
      const rows = Array.isArray(bookRows) && bookRows.length > 0 ? bookRows : (room.log ?? [])
      const last = rows.at(-1) ?? null
      const activeSpeakersList = listActiveRoomSpeakers(room.id)
      const stopInProgress = isMemberStopping(room.id)
        || (room.members ?? []).some(id => isMemberStopping(room.id, id))
        || Boolean(room.stoppedAt)
        || runtime.disposed
      const cached = cleanRoomViewCache.get(room.id)
      const goalStatus = room.goal?.status ?? null
      const memberCount = (room.members ?? []).length
      const mode = room.mode ?? 'admin'
      const admin = room.admin ?? null
      if (
        !stopInProgress
        && cached !== undefined
        && cached.roomRef === room
        && cached.seq === (room.seq ?? 0)
        && cached.name === room.name
        && cached.goalStatus === goalStatus
        && cached.memberCount === memberCount
        && cached.mode === mode
        && cached.admin === admin
        && cached.ledgerRef === rows
        && cached.ledgerLen === rows.length
        && cached.lastRow === last
      ) {
        return {
          ...cached.baseView,
          members: [...cached.baseView.members],
          activeSpeakers: activeSpeakersList,
        }
      }
      const baseView = {
        id: room.id,
        name: room.name,
        avatar: room.avatar ?? null,
        sectionId: room.sectionId ?? null,
        admin,
        mode,
        memberCount,
        members: [...(room.members ?? [])],
        seq: room.seq ?? 0,
        lastRow: last,
        goalStatus,
        createdAt: room.createdAt ?? null,
      }
      if (stopInProgress) {
        cleanRoomViewCache.delete(room.id)
      } else {
        cleanRoomViewCache.set(room.id, {
          roomRef: room,
          seq: room.seq ?? 0,
          name: room.name,
          goalStatus,
          memberCount,
          mode,
          admin,
          ledgerRef: rows,
          ledgerLen: rows.length,
          lastRow: last,
          baseView,
        })
      }
      return {
        ...baseView,
        members: [...baseView.members],
        activeSpeakers: activeSpeakersList,
      }
    })
    for (const id of cleanRoomViewCache.keys()) {
      if (!activeIds.has(id)) cleanRoomViewCache.delete(id)
    }
    return out
  }

  return {
    stopGroupWorks,
    stopMembers,
    assertStopped,
    stopRoomMember,
    stopRoomWork,
    stopOtherRoomWork,
    triggerGoalTurn,
    onBotDeleted,
    canDispatch,
    suspendDelivery,
    queueInvitation,
    restoreOpeningPost,
    recheckRoomWork,
    adoptRoomWorks,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
    activeInRoom,
    roomRowsView,
  }
}
