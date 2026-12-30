import { randomUUID } from 'node:crypto'
import {
  addressedMembers,
  classifyBotGroupSpeech,
  roomVisible,
} from '../vendor/room-message.js'
import { roomMemberAddress } from '../vendor/threads.js'
import {
  BOTS_SOURCE_KIND,
  deliverPrompt,
  headOf,
  textOf,
  wakeSingleQueuedInput,
} from './delivery.js'
import { BotError } from './state.js'
import { createRoomJobTracker } from './room-jobs.js'
import {
  isExplicitRoomStop,
  recoverInvitation,
} from './room-recovery.js'
import {
  digest,
  invitationId,
} from './room-posts.js'
import {
  TERMINAL_STATUSES,
  errorTextOf,
  groupBook,
  isUnsupportedMediaError,
  normalizeRoomFiles,
  parseBotText,
  parseMentions,
} from './groups-helpers.js'

const STOP_REASON_MAX = 200
const PARTIAL_PREVIEW_MAX = 300

function sanitizeSingleLine(raw, maxLen) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned
}

function classifyGroupStop({ stoppedByRequest = false, stoppedByJob = false, error } = {}) {
  const reason = sanitizeSingleLine(errorTextOf(error, ''), STOP_REASON_MAX)
  const lower = reason.toLowerCase()
  let stopCause = 'unknown'
  if (stoppedByJob || lower.includes('timed out') || lower.includes('timeout')) {
    stopCause = 'timeout'
  } else if (stoppedByRequest || lower.includes('user stopped') || lower.includes('group member stopped')) {
    stopCause = 'user'
  } else if (lower.includes('discarded from inbox')) {
    stopCause = 'inbox_discarded'
  } else if (lower.includes('cancel') || lower.includes('abort') || lower.includes('upstream')) {
    stopCause = 'upstream_cancelled'
  }
  const stopReason = reason || (
    stopCause === 'timeout' ? 'Timed out waiting for completion'
      : stopCause === 'inbox_discarded' ? 'Discarded from inbox'
        : stopCause === 'user' ? 'Stopped by request'
          : stopCause === 'upstream_cancelled' ? 'Cancelled upstream'
            : 'Stopped before finishing'
  )
  return { stopCause, stopReason }
}

export function createGroupTurns({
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
  stoppedRoomTurns = new Set(),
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
  stopGroupWorks,
  canDispatch,
  suspendDelivery,
  queueInvitation,
}) {
  function registerTurnListener() {
    if (typeof ctx.on !== 'function') return () => {}
    return ctx.on('session/event', async (sessionOrEvent, maybeEvent) => {
      try {
        const hasSessionArg = maybeEvent !== undefined
        const session = hasSessionArg ? sessionOrEvent : undefined
        const event = hasSessionArg ? maybeEvent : sessionOrEvent
        const sid = session?.id ?? session?.header?.id ?? event?.sessionId
        if (!sid || !event) return
        const waiter = sessionWaiters.get(sid)
        if (!waiter) return
        const kind = event.type ?? event.kind
        if (waiter.recheck) {
          if (kind === 'turn/end' || kind === 'turn/error' || kind === 'turn/cancelled' ||
              (waiter.jobs && (kind === 'job/settled' || (kind === 'user/message' && event.data?.source?.kind === 'tool-jobs')))) await waiter.recheck()
          return
        }
        if (waiter.jobs) {
          waiter.jobs.observe(event)
          const result = waiter.jobs.result()
          if (result) {
            if (result.status === 'running') return waiter.waitForJob(result.deadline)
            return await waiter.settle(result)
          }
        }
        if (kind === 'turn/start') {
          waiter.bound = false
          delete waiter.claimedTurn
          delete waiter.claimedId
          return
        }
        if (kind === 'user/message') {
          const src = event.data?.source
          if (src?.idempotencyKey === waiter.key || src?.rpcId === waiter.key) waiter.bound = true
          return
        }
        if (waiter.bound === false) {
          if (kind === 'agent/inbox/spliced' && waiter.claimedId &&
              event.data?.inserted?.some(m => m.id === waiter.claimedId &&
                (m.source?.idempotencyKey === waiter.key || m.source?.rpcId === waiter.key))) return waiter.hold()
          // Only an explicit rejection or stop can settle a claim without user/message.
          if (kind !== 'turn/end' || waiter.claimedTurn === undefined || waiter.claimedTurn !== event.data?.turn) return
          if (!['blocked', 'error', 'aborted'].includes(event.data?.reason?.kind)) return waiter.hold()
        }
        if (kind === 'assistant/message' || kind === 'text') {
          const rawContent = event.data?.message?.content ?? event.data?.message ?? event.text ?? event.content
          const chunk = typeof rawContent === 'string' ? rawContent : textOf(rawContent)
          if (chunk) waiter.chunks.push(chunk)
        } else if (kind === 'turn/end' || kind === 'turn/error' || kind === 'turn/cancelled') {
          const reasonKind = event.data?.reason?.kind
          const stoppedByTurnGuard = Boolean(waiter.key && stoppedRoomTurns.delete(waiter.key))
          if (!stoppedByTurnGuard && (reasonKind === 'interrupted' || (reasonKind === 'aborted' && !isExplicitRoomStop(event.data?.reason?.reason?.kind)))) {
            return waiter.hold()
          }
          sessionWaiters.delete(sid)
          const status = stoppedByTurnGuard || kind === 'turn/cancelled' || reasonKind === 'aborted'
            ? 'stopped'
            : (kind === 'turn/error' || reasonKind === 'error' || reasonKind === 'blocked' ? 'failed' : 'done')
          const partialText = waiter.chunks.join('') || (typeof event.text === 'string' ? event.text : '')
          await waiter.settle({
            status,
            text: stoppedByTurnGuard ? '' : partialText,
            error: stoppedByTurnGuard ? 'Stopped' : (event.error ?? event.data?.reason?.error ?? undefined),
            ...(stoppedByTurnGuard ? { stoppedByRequest: true, ...(partialText ? { partialText } : {}) } : {}),
          })
        }
      } catch (error) {
        warn(`groups turn listener error: ${error?.message ?? String(error)}`)
      }
    })
  }

  const offTurnEvents = registerTurnListener()
  const offClaim = ctx.on?.('agent/inbox/claimed', ({ agent, message, turn } = {}) => {
    const waiter = sessionWaiters.get(agent?.id)
    const src = message?.source
    if (waiter && !waiter.recheck && (src?.idempotencyKey === waiter.key || src?.rpcId === waiter.key)) {
      waiter.claimedTurn = turn
      waiter.claimedId = message.id
      if (
        src?.form === 'relay'
        && src?.role === 'room'
        && src.silent !== true
        && src.handoff !== true
        && src.resume !== true
        && src.resumed !== true
        && src.retried !== true
        && Number.isInteger(turn)
      ) {
        waiter.touchOnClaim?.()
      }
    }
  })
  // A rejected or failed preceding turn can leave the driver idle with our
  // message still queued. Let the driver finish any latched wake first.
  const offIdle = ctx.on?.('agent/status', ({ agent, status } = {}) => {
    if (status !== 'idle') return
    const waiter = sessionWaiters.get(agent?.id)
    if (!waiter) return
    queueMicrotask(() => {
      if (runtime.disposed || sessionWaiters.get(agent.id) !== waiter || ctx.agents?.get?.(agent.id) !== agent || agent.status !== 'idle') return
      const matches = m => m?.source?.idempotencyKey === waiter.key || m?.source?.rpcId === waiter.key
      if (agent.inbox?.nextTurn?.some(matches) || agent.inbox?.nextStep?.some(matches)) {
        void waiter.wake().catch(error => warn('Group queue wake failed', error))
      }
    })
  })
  const offDiscarded = ctx.on?.('agent/inbox/discarded', ({ agent, message } = {}) => {
    if (runtime.disposed) return
    const src = message?.source
    if (src?.kind !== BOTS_SOURCE_KIND || typeof src.roomId !== 'string' || typeof src.botId !== 'string') return
    const discardSid = agent?.id ?? agent?.session?.id
    const msgKey = src.idempotencyKey ?? src.rpcId
    const waiter = discardSid !== undefined ? sessionWaiters.get(discardSid) : undefined
    const matchesWaiter = waiter !== undefined
      && waiter.botId === src.botId
      && waiter.roomId === src.roomId
      && (
        (msgKey !== undefined && waiter.key === msgKey)
        || (src.coordWorkId !== undefined && waiter.workId === src.coordWorkId)
      )
    if (matchesWaiter) {
      if (waiter.isMoving?.() || waiter.bound === true || waiter.claimedTurn !== undefined) return
      const stoppedByGuard = Boolean(msgKey && stoppedRoomTurns.delete(msgKey))
      sessionWaiters.delete(discardSid)
      if (waiter.recheck) {
        void waiter.recheck().catch(error => warn('Discarded group recovery recheck failed', error))
      } else {
        void waiter.settle({
          status: 'stopped',
          text: waiter.chunks?.join('') ?? '',
          error: 'Discarded from inbox',
          stoppedByRequest: stoppedByGuard || isMemberStopping(src.roomId, src.botId),
        }).catch(error => warn('Discarded group waiter settlement failed', error))
      }
      return
    }
    if (waiter !== undefined && waiter.botId === src.botId && waiter.roomId === src.roomId && waiter.isMoving?.()) {
      return
    }
    if (src.coordWorkId && writableCoordDb() && discardSid !== undefined) {
      const db = coordDb()
      const work = db.getWork(src.coordWorkId)
      if (
        work
        && work.kind === 'room_work'
        && work.originKind === 'group'
        && work.roomId === src.roomId
        && work.botId === src.botId
        && work.sessionId === discardSid
        && !TERMINAL_STATUSES.has(work.status)
        && (!msgKey || !work.activeDeliveryKey || work.activeDeliveryKey === msgKey)
      ) {
        const stoppedByGuard = Boolean(msgKey && stoppedRoomTurns.delete(msgKey))
        const active = activeSpeakers.get(`${src.roomId}:${src.botId}`)
        if (active && active.workId === work.workId && active.settle) {
          void active.settle({
            status: 'stopped',
            text: '',
            error: 'Discarded from inbox',
            stoppedByRequest: stoppedByGuard || isMemberStopping(src.roomId, src.botId),
          }).catch(error => warn('Discarded active group turn settlement failed', error))
          return
        }
        const stopped = db.stopWork(work.workId, {
          reason: 'Discarded from inbox',
          by: 'system',
          resultMeta: { stopCause: 'inbox_discarded', stopReason: 'Discarded from inbox' },
        })
        for (const pId of stopped?.wokenParents ?? []) {
          const pw = db.getWork(pId)
          if (pw?.kind === 'room_work' && pw.originKind === 'group') void scheduleGroupParentWake(pId)
          else void scheduler?.kickScheduler?.({ workId: pId })
        }
        void roomReports()?.settleRoomReports?.(src.roomId)?.catch?.(err => warn('Discarded group report settlement failed', err))
      }
    }
  })

  // A caller may get a progress response before the turn ends. Keep the
  // member's slot until the actual waiter settles, including calls and goals.
  function runMemberTurn(input) {
    const key = input.roomId + ':' + input.botId
    const queueKey = 'turn:' + key
    const ready = roomQueues.get(queueKey) ?? Promise.resolve()
    const progress = { yielded: false, workId: input.workId }
    const isCurrent = memberStopGuard(input.roomId, input.botId)
    const stopped = () => {
      if (!runtime.disposed && input.workId) stopGroupWorks(input.roomId, [input.botId], 'Group member stopped', 'user', input.workId)
      return { status: 'stopped', text: '' }
    }
    const started = ready.then(async () => {
      if (!isCurrent()) return stopped()
      if (!input.restoreRow) return startMemberTurn(input, progress, isCurrent)
      // Reserve the member slot before reading a potentially slow transcript.
      const work = coordDb().getWork(input.workId)
      if (work?.status !== 'idle') return
      const room = findRoom(getState(), input.roomId)
      const restored = room && await awaitRecovery(key,
        signal => recoverInvitation(ctx, room, work, input.restoreRow, signal))
      if (!isCurrent()) return stopped()
      if (coordDb().getWork(input.workId)?.status !== 'idle') return
      if (!restored) return suspendDelivery(input.workId)
      return startMemberTurn(restored, progress, isCurrent)
    }).catch(error => {
      if (!runtime.disposed && input.routeKind === 'call' && input.workId && !input.recovery && writableCoordDb()) {
        const work = coordDb().getWork(input.workId)
        if (work && !TERMINAL_STATUSES.has(work.status)) {
          if (!failUnsentCall(work)) suspendDelivery(input.workId)
        }
      }
      if (!progress.yielded) throw error
      warn('Queued group turn failed', error)
    })
    const finished = started.then(() => activeSpeakers.get(key)?.completion, () => undefined)
    roomQueues.set(queueKey, finished)
    void finished.then(() => {
      if (roomQueues.get(queueKey) === finished) roomQueues.delete(queueKey)
    })
    // The caller's time budget includes time spent behind another turn.
    // Yielding must not release the recipient's slot or replace its waiter.
    const waitMs = input.waitGraceMs ?? graceMs
    if (waitMs <= 0 || input.recovery) return started
    const since = Date.now()
    let timer
    const grace = new Promise(resolve => {
      timer = setTimeout(() => {
        if (!isCurrent()) {
          resolve({ status: 'stopped', text: '' })
          return
        }
        progress.yielded = true
        const { roomId, botId, callId } = input
        const { workId, sessionId } = progress
        emitRoomEvent({ type: 'room-progress', roomId, botId, workId, callId, status: 'working', elapsedMs: Date.now() - since })
        resolve({ accepted: true, status: 'working', yielded: true, workId, callId, sessionId })
      }, waitMs)
      timer.unref?.()
    })
    return Promise.race([started, grace]).finally(() => clearTimeout(timer))
  }

  async function startMemberTurn({
    roomId,
    botId,
    triggerText,
    senderLabel,
    routeKind = 'invite',
    callId,
    parentWorkId,
    askedBy,
    callerName,
    workId: providedWorkId,
    recovery, resultSeqs, claimedInvitation,
    files,
    contentParts,
    extraContextTexts,
  }, progress, isCurrent) {
    if (!isCurrent()) return { status: 'stopped', text: '' }
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    const bot = stateObj.bots?.[botId]
    if (!room || !bot || !(room.members ?? []).includes(botId)) {
      return { status: 'failed', text: '', error: 'Group or member not found.' }
    }

    const activeKey = `${roomId}:${botId}`
    if (routeKind === 'call' && providedWorkId && !recovery) {
      const work = coordDb().getWork(providedWorkId)
      if (!canDispatch(work, room) || room.sessions?.[botId] !== work.sessionId) {
        if (work && !TERMINAL_STATUSES.has(work.status)) failUnsentCall(work)
        return { status: 'stopped', text: '' }
      }
    }
    if (routeKind === 'invite' && providedWorkId && !recovery) {
      const work = coordDb().getWork(providedWorkId)
      if (work?.status !== (claimedInvitation ? 'running' : 'idle') || work.activeDeliveryKey || work.apiMeta?.attempted) {
        return { status: 'stopped', text: '' }
      }
      if (!canDispatch(work, room)) {
        coordDb().stopWork(providedWorkId, { reason: 'Group or recipient changed' })
        return { status: 'stopped', text: '' }
      }
    }
    const postKey = providedWorkId && coordDb()?.getWork(providedWorkId)?.meta?.postKey
    const opening = postKey && ledger?.findByPostKey(groupBook(roomId), postKey)
    const report = opening?.reportId && roomReports()?.getReportById(opening.reportId)
    const forReport = report?.status === 'tracking' && report.roomId === roomId &&
      opening.route?.to?.includes(botId) && (!report.ids || report.ids.includes(botId))
    const jobLimits = forReport ? { jobNoticeMs, jobTimeoutMs } : undefined
    const abortController = new AbortController()
    let activeMemberSessionId = recovery?.sessionId
    if (!activeMemberSessionId) {
      try {
        activeMemberSessionId = await ensureMemberSession(room, bot)
      } catch (error) {
        if (!isCurrent()) return { status: 'stopped', text: '' }
        throw error
      }
    }
    if (!isCurrent()) return { status: 'stopped', text: '' }

    let deliveryKey = recovery?.activeDeliveryKey ?? `room-turn-${roomId}-${botId}-${randomUUID()}`
    let workId = providedWorkId
    if (!workId && writableCoordDb()) {
      const created = coordDb().createWork({
        botId,
        kind: 'room_work',
        originKind: 'group',
        roomId,
        logicalAddress: roomMemberAddress(roomId, botId),
        parentWorkId,
        status: 'idle',
        sessionId: activeMemberSessionId,
        workspaceDir: room.workDir || undefined,
        title: `${room.name}: ${bot.name}`,
        meta: {
          callId,
          askedBy,
          routeKind,
          exchangeId: deliveryKey,
          ...(routeKind === 'invite' && !askedBy ? { callerExchangeId: deliveryKey } : {}),
        },
      })
      workId = created.work.workId
    }

    const latestRoomSnap = findRoom(getState(), roomId) ?? room
    const { text: promptText, latestSeq } = recovery ? {} : buildMemberPrompt(latestRoomSnap, bot, {
      triggerText,
      senderLabel,
      routeKind,
      callId,
      callerName,
      files,
      extraContextTexts,
      throughSeq: routeKind === 'invite' && workId ? coordDb().getWork(workId)?.meta?.postSeq : undefined,
    })

    if (!recovery) await mutateRoom(roomId, (target) => {
      if (!target.seen || typeof target.seen !== 'object') target.seen = {}
      target.seen[botId] = Math.max(target.seen[botId] ?? 0, latestSeq ?? 0)
    })

    if (!isCurrent() || getState().rooms?.[roomId]?.sessions?.[botId] !== activeMemberSessionId ||
        (workId && !canDispatch(coordDb().getWork(workId), getState().rooms?.[roomId]))) {
      return { status: 'stopped', text: '' }
    }
    if (workId && !recovery) {
      const db = coordDb()
      db.transaction(() => {
        db.recordDirectDeliveryAttempt({ workId, idempotencyKey: deliveryKey, sessionId: activeMemberSessionId })
        db.updateApiMeta(workId, {
          attempted: true,
          ...(resultSeqs ? { synthesis: { deliveryKey, resultSeqs } } : {}),
        })
      })
    }

    progress.workId = workId
    progress.sessionId = activeMemberSessionId
    let settleTurnPromise
    const settledPromise = new Promise((resolve) => {
      settleTurnPromise = resolve
    })
    let jobTimer
    const clearJobTimer = () => clearTimeout(jobTimer)
    const turnState = {
      roomId,
      reportId: opening?.reportId,
      botId,
      sessionId: activeMemberSessionId,
      workId,
      callId,
      askedBy,
      startedAt: Date.now(),
      claimedAt: undefined,
      abortController,
      settled: false,
      mediaFallbackTried: false,
      deliveryKey,
      completion: settledPromise,
    }
    activeSpeakers.set(activeKey, turnState)
    emitRoomEvent({ type: 'room-speaker', roomId, botId, status: 'working', callId, workId })
    let handedOff = false
    try {
      if (!recovery) await groupGoals()?.goalTaskWorking?.(roomId, botId)?.catch?.(() => {})
      if (!isCurrent() || abortController.signal.aborted) return { status: 'stopped', text: '' }

      const mediaParts = Array.isArray(contentParts) ? contentParts.filter(p => p && typeof p === 'object') : []
      const nonImageParts = mediaParts.filter(p => p.type !== 'image')
      const hasImageMedia = mediaParts.some(p => p.type === 'image')
      const attachmentNames = normalizeRoomFiles(files).map(f => f.name).filter(Boolean)
      const fallbackNote = attachmentNames.length > 0
        ? `\n\n[User attached file(s)/image(s): ${attachmentNames.join(', ')}]`
        : '\n\n[User attached image/file omitted for text-only model compatibility.]'
      const fallbackText = `${promptText}${fallbackNote}`

      let initialMediaMode = mediaParts.length > 0 ? 'all' : 'none'
      if (hasImageMedia) {
        // An ordered post also holds the room queue until this preparation
        // returns. A model catalog lookup may outlive a successful stop.
        const { signal } = abortController
        const interrupted = Promise.withResolvers()
        signal.addEventListener('abort', interrupted.resolve, { once: true })
        let supportsImages
        try {
          supportsImages = await Promise.race([
            Promise.resolve().then(() => runtimeConfig?.sessionSupportsImages?.(activeMemberSessionId, bot.model)).catch(() => undefined),
            interrupted.promise,
          ])
        } finally {
          signal.removeEventListener('abort', interrupted.resolve)
        }
        if (supportsImages === false) {
          initialMediaMode = nonImageParts.length > 0 ? 'non-image' : 'none'
          turnState.mediaFallbackTried = nonImageParts.length === 0
        }
      }

      if (!isCurrent() || abortController.signal.aborted) return { status: 'stopped', text: '' }
      let dispatchMemberPrompt
      let wakePending = false
      let earlyResult

      const retryTextOnlyFallback = async () => {
        turnState.mediaFallbackTried = true
        const poisonedSid = activeMemberSessionId
        sessionWaiters.delete(poisonedSid)
        const freshRoom = findRoom(getState(), roomId) ?? latestRoomSnap
        const nextSid = await ensureMemberSession(freshRoom, bot, { forceRotateFrom: poisonedSid })
        if (!isCurrent() || turnState.settled || abortController.signal.aborted) {
          if (!turnState.settled) {
            await finalizeTurn({ status: 'stopped', error: 'Stopped during media fallback', stoppedByRequest: true })
          }
          return
        }
        activeMemberSessionId = nextSid
        turnState.sessionId = nextSid
        deliveryKey += '-fallback'
        turnState.deliveryKey = deliveryKey
        if (workId) coordDb().recordDirectDeliveryAttempt({ workId, idempotencyKey: deliveryKey, sessionId: nextSid })
        dispatchMemberPrompt({ mediaMode: 'none', targetSessionId: nextSid, reqKey: deliveryKey })
      }

      // Bound both a silent producer and the gap between job/settled and
      // delivery of its notice. A slow answer is subject only to the total cap.
      let jobDeadline
      if (jobLimits) abortController.signal.addEventListener('abort', clearJobTimer, { once: true })
      const waitForJob = deadline => {
        if (jobDeadline === deadline) return
        clearJobTimer()
        jobDeadline = deadline
        const expire = () => {
          if (!runtime.disposed && !turnState.settled && sessionWaiters.get(activeMemberSessionId)?.key === deliveryKey) {
            return finalizeTurn({ status: 'stopped', stoppedByJob: true, error: 'Background job reply timed out' })
          }
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) return expire()
        jobTimer = setTimeout(expire, remaining)
        jobTimer.unref?.()
      }

      const replyKey = () => digest(['room-reply', workId, deliveryKey])
      const logReply = (entry, stoppedByRequest = false) => mutateRoom(roomId, async target => {
        if (!isCurrent() && !stoppedByRequest) return { __skipSave: true }
        const postKey = replyKey()
        const existing = ledger?.findByPostKey(groupBook(roomId), postKey)
        if (existing && existing.seq > (target.seq ?? 0)) await reconcileLedger(target)
        return existing ?? appendRoomRow(target, {
          ...entry, postKey, ...(forReport ? { replyForReportId: report.id } : {}),
        })
      })

      const commitTurn = async ({ status = 'done', text = '', error, stoppedByRequest = false, stoppedByJob = false, partialText } = {}) => {
        if (turnState.settled || runtime.disposed) return
        if (!isCurrent() && status !== 'stopped') {
          status = 'stopped'
          text = ''
        }
        if (status === 'failed' && mediaParts.length > 0 && !turnState.mediaFallbackTried && isUnsupportedMediaError(error)) {
          await retryTextOnlyFallback()
          return
        }
        clearJobTimer()
        turnState.settled = true
        stoppedRoomTurns.delete(deliveryKey)
        if (activeSpeakers.get(activeKey) === turnState) activeSpeakers.delete(activeKey)
        if (sessionWaiters.get(activeMemberSessionId)?.key === deliveryKey) sessionWaiters.delete(activeMemberSessionId)

      const parsed = parseBotText(text)
      const stopDiag = status === 'stopped'
        ? (() => {
            const { stopCause, stopReason } = classifyGroupStop({ stoppedByRequest, stoppedByJob, error })
            const partialParsed = partialText !== undefined ? parseBotText(partialText) : parsed
            const rawPartial = partialParsed.passed ? '' : (partialParsed.text || (partialText ?? text))
            const partialPreview = sanitizeSingleLine(rawPartial, PARTIAL_PREVIEW_MAX)
            return { stopCause, stopReason, partialPreview }
          })()
        : null
      const currentRoom = findRoom(getState(), roomId)
      let loggedRow = null

      const synthesis = workId && writableCoordDb() ? coordDb().getWork(workId)?.apiMeta?.synthesis : null
      if (status === 'done' && synthesis?.deliveryKey === deliveryKey) {
        coordDb().transaction(() => {
          for (const seq of synthesis.resultSeqs) coordDb().ackInboxSeq(workId, seq)
        })
      }
      const openWaitsBefore = workId && writableCoordDb()
        ? coordDb().listWaits({ workId, status: 'open' }).filter(w => w.required)
        : []
      const unreadResultsBefore = workId && writableCoordDb() && openWaitsBefore.length === 0
        ? coordDb().listInbox(workId, { unreadOnly: true, includeNotes: false }).filter(m => m.kind === 'result' || m.kind === 'answer')
        : []
      const willParkOrSynthesize = status === 'done' && (openWaitsBefore.length > 0 || unreadResultsBefore.length > 0)

      if (status === 'done' && !parsed.passed && parsed.text && currentRoom) {
        const route = willParkOrSynthesize
          ? roomVisible()
          : classifyBotGroupSpeech({
              resultRef: undefined,
              activeCallId: callId,
              askedBy,
            })
        const mentions = parseMentions(parsed.text, (currentRoom.members ?? []).map(id => botOf?.(id)).filter(Boolean))
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: parsed.text,
          route,
          ...(callId ? { callId } : {}),
          ...(mentions.found.length ? { mentions: mentions.found.map(m => m.id) } : {}),
          ...(progress.yielded ? { lateReply: true } : {}),
        })
        if (!willParkOrSynthesize && isCurrent()) {
          await groupGoals()?.goalTaskReported?.(roomId, botId)?.catch?.(() => {})
        }
      } else if (status === 'done' && parsed.passed && currentRoom && !willParkOrSynthesize) {
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: '[PASS]',
          passed: true,
          kind: 'passed',
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        })
      } else if (status === 'failed' && currentRoom) {
        const errText = errorTextOf(error, 'Turn failed')
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: `[Error: ${errText}]`,
          error: errText,
          kind: 'failed',
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        })
        if (isCurrent()) await groupGoals()?.goalTaskReset?.(roomId, botId, errText)?.catch?.(() => {})
      } else if (status === 'stopped' && currentRoom && !currentRoom.stoppedAt && (isCurrent() || stoppedByRequest)) {
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: '[Stopped]',
          kind: 'stopped',
          stopCause: stopDiag.stopCause,
          stopReason: stopDiag.stopReason,
          ...(stopDiag.partialPreview ? { partialPreview: stopDiag.partialPreview } : {}),
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        }, stoppedByRequest)
      }

      if (status !== 'stopped' && !isCurrent()) {
        settleTurnPromise({ status: 'stopped', text: '', workId, callId })
        return
      }

      const wokenGroupParents = []
      const wokenOtherParents = []
      let needsSelfSynthesis = false

      if (workId && writableCoordDb()) {
        const db = coordDb()
        try {
          if (status === 'stopped') {
            const res = db.stopWork(workId, {
              reason: stopDiag.stopReason,
              by: stopDiag.stopCause === 'user' ? 'user' : 'system',
              resultMeta: {
                stopCause: stopDiag.stopCause,
                stopReason: stopDiag.stopReason,
                ...(stopDiag.partialPreview ? { partialPreview: stopDiag.partialPreview } : {}),
              },
            })
            for (const pId of res?.wokenParents ?? []) {
              const pw = db.getWork(pId)
              if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
              else wokenOtherParents.push(pId)
            }
          } else if (status === 'done') {
            const openWaits = db.listWaits({ workId, status: 'open' }).filter(w => w.required)
            const unreadResults = openWaits.length === 0
              ? db.listInbox(workId, { unreadOnly: true, includeNotes: false }).filter(m => m.kind === 'result' || m.kind === 'answer')
              : []
            if (openWaits.length > 0) {
              db.parkWaiting(workId)
            } else if (unreadResults.length > 0) {
              needsSelfSynthesis = true
            } else {
              const settled = db.settleWork({
                workId,
                outcome: 'done',
                summary: parsed.passed ? '[PASS]' : (parsed.text || status),
                force: true,
              })
              for (const pId of settled?.wokenParents ?? []) {
                const pw = db.getWork(pId)
                if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
                else wokenOtherParents.push(pId)
              }
            }
          } else {
            const settled = db.settleWork({
              workId,
              outcome: 'failed',
              summary: errorTextOf(error, status),
              force: true,
            })
            for (const pId of settled?.wokenParents ?? []) {
              const pw = db.getWork(pId)
              if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
              else wokenOtherParents.push(pId)
            }
          }
        } catch (err) {
          throw new BotError('unknown-delivery', 'Group settlement failed.', { cause: err })
        }
      }

      if (callId && progress.yielded && currentRoom && !parsed.passed && parsed.text) {
        emitRoomEvent({
          type: 'room-call-settled',
          roomId,
          callId,
          botId,
          status,
          route: roomVisible(),
        })
      }

      emitRoomEvent({ type: 'room-speaker', roomId, botId, status, callId, workId })
      const refreshed = findRoom(getState(), roomId)
      if (refreshed) {
        const worked = status === 'done' && !parsed.passed && Boolean(parsed.text)
        roomReports()?.recordRoundOnReports?.(refreshed, {
          replyForReportId: forReport ? report.id : undefined,
          worked,
          slots: [{ id: bot.id, worked }],
          passed: status === 'done' && parsed.passed ? [bot.name] : [],
          failed: status === 'failed' ? [bot.name] : [],
        })
      }
      await roomReports()?.settleRoomReports?.(roomId)
      const finalError = error === undefined || error === null ? error : errorTextOf(error)
      settleTurnPromise({ status, text: parsed.text, passed: parsed.passed, row: loggedRow, workId, callId, error: finalError })

      if (needsSelfSynthesis && workId) {
        void scheduleGroupParentWake(workId)
      }
      for (const pId of wokenGroupParents) {
        void scheduleGroupParentWake(pId)
      }
      for (const pId of wokenOtherParents) {
        void scheduler?.kickScheduler?.({ workId: pId })
      }
      if (writableCoordDb()) {
        const deferred = coordDb().listWorks({ botId, kind: 'room_work', roomId, status: 'queued', limit: 20 })
          .filter(w => w.originKind === 'group' && w.workId !== workId)
        for (const dw of deferred) {
          const hasUnread = coordDb().listInbox(dw.workId, { unreadOnly: true, includeNotes: false })
            .some(m => m.kind === 'result' || m.kind === 'answer')
          if (hasUnread) {
            void scheduleGroupParentWake(dw.workId)
          }
        }
      }
    }

    const holdTurn = () => {
      clearJobTimer()
      turnState.settled = true
      stoppedRoomTurns.delete(deliveryKey)
      if (activeSpeakers.get(activeKey) === turnState) activeSpeakers.delete(activeKey)
      if (sessionWaiters.get(activeMemberSessionId)?.workId === workId) sessionWaiters.delete(activeMemberSessionId)
      settleTurnPromise({ status: 'needs_verification', workId, callId })
      if (workId && isCurrent()) suspendDelivery(workId)
    }

    // The driver may finish synchronously while the wake's flush is still
    // pending. A live result cannot replace that durability confirmation.
    const finalizeTurn = async result => {
      if (wakePending && !result.stoppedByRequest) {
        earlyResult ??= result
        return
      }
      try {
        await commitTurn(result)
      } catch (error) {
        holdTurn()
        warn('The group reply requires verification', error)
      }
    }
    turnState.settle = finalizeTurn

    const wake = async () => {
      if (!isCurrent() || turnState.settled || turnState.rearmed) return
      if (ctx.agents?.get?.(activeMemberSessionId)?.status === 'running') return
      turnState.rearmed = true
      wakePending = true
      let woken = false
      try {
        discardStoppedMemberInput(roomId, botId, activeMemberSessionId)
        // A restart can find the original item still queued after a wake.
        // Record the exact key before touching the native inbox, as for delegates.
        const claimWake = () => {
          if (!isCurrent() || turnState.settled) return false
          if (!workId) return true
          const db = coordDb()
          const work = db.getWork(workId)
          if (work?.sessionId !== activeMemberSessionId || work.activeDeliveryKey !== deliveryKey ||
              work.apiMeta?.issuedQueueWakeKey === deliveryKey || !canDispatch(work, getState().rooms?.[roomId])) return false
          db.updateApiMeta(workId, { issuedQueueWakeKey: deliveryKey })
          return true
        }
        woken = await awaitRecovery(activeKey,
          () => wakeSingleQueuedInput(ctx, activeMemberSessionId, deliveryKey, undefined, claimWake))
      } catch (error) {
        warn('Could not resume the native group inbox', error)
      } finally {
        wakePending = false
      }
      if (turnState.settled || !isCurrent()) return
      if (!woken) holdTurn()
      else if (earlyResult) await finalizeTurn(earlyResult)
    }

    const registerWaiter = (targetSessionId) => {
      let claimTouched = false
      sessionWaiters.set(targetSessionId, {
        roomId,
        botId,
        workId,
        callId,
        key: deliveryKey,
        jobs: jobLimits ? createRoomJobTracker(targetSessionId, deliveryKey, jobLimits) : undefined,
        waitForJob,
        bound: false,
        chunks: [],
        isMoving: () => wakePending,
        wake: recovery ? () => roomProbes(roomId, wake) : wake,
        touchOnClaim() {
          if (turnState.settled || claimTouched) return false
          claimTouched = true
          turnState.claimedAt = Date.now()
          if (typeof jobDeadline === 'number' && jobLimits?.jobTimeoutMs) {
            waitForJob(turnState.claimedAt + jobLimits.jobTimeoutMs)
          }
          return true
        },
        hold: holdTurn,
        settle: finalizeTurn,
      })
    }

    dispatchMemberPrompt = ({ mediaMode, targetSessionId = activeMemberSessionId, reqKey }) => {
      const effectiveParts = mediaMode === 'all' ? mediaParts : (mediaMode === 'non-image' ? nonImageParts : [])
      const messageText = mediaMode === 'all' || !mediaParts.length ? promptText : fallbackText
      registerWaiter(targetSessionId)
      Promise.resolve()
        .then(() => deliverPrompt(ctx, {
          sessionId: targetSessionId,
          requestId: reqKey,
          text: messageText,
          ...(effectiveParts.length > 0
            ? { content: [{ type: 'text', text: messageText }, ...effectiveParts] }
            : {}),
          mode: 'wait',
          source: {
            kind: BOTS_SOURCE_KIND,
            form: 'relay',
            role: 'room',
            exchangeId: deliveryKey,
            userOriginated: routeKind === 'invite' && !askedBy,
            botId,
            roomId,
            ...(callId ? { callId } : {}),
            ...(workId ? { coordWorkId: workId } : {}),
          },
          signal: abortController.signal,
          canSend: () => {
            if (!isCurrent()) return false
            discardStoppedMemberInput(roomId, botId, targetSessionId)
            return true
          },
        }))
        .then(async (res) => {
          if (turnState.settled) return
          if (res?.deferred === true || sessionWaiters.get(targetSessionId)?.jobs?.result()) return
          if (res && (typeof res.text === 'string' || res.status || res.ok !== undefined)) {
            const textOut = typeof res.text === 'string'
              ? res.text
              : (headOf(res) ?? sessionWaiters.get(targetSessionId)?.chunks?.join('') ?? '')
            const outcomeStatus = res.ok === false || res.error ? 'failed' : 'done'
            await finalizeTurn({ status: outcomeStatus, text: textOut, error: res.error })
          }
        })
        .catch(async (err) => {
          if (turnState.settled) return
          if (err?.delivered) {
            holdTurn()
            return
          }
          const isAbort = err?.name === 'AbortError' || abortController.signal.aborted
          await finalizeTurn({
            status: isAbort ? 'stopped' : 'failed',
            text: sessionWaiters.get(targetSessionId)?.chunks?.join('') ?? '',
            error: isAbort ? errorTextOf(err, 'Stopped') : err,
          })
        })
    }

    if (recovery) {
      // Install before the final read so completion during startup is not missed.
      const recheck = async () => {
        const isCurrentTurn = () => isCurrent() && !turnState.settled
        if (!isCurrentTurn()) return
        const proof = await readTurn(activeKey, activeMemberSessionId, deliveryKey, isCurrentTurn, jobLimits).catch(() => undefined)
        if (!isCurrentTurn()) return
        if (!proof) return holdTurn()
        if (proof.status === 'queued') return wake()
        if (proof.deadline !== undefined) return waitForJob(proof.deadline)
        if (!TERMINAL_STATUSES.has(proof.status)) return
        // A previously issued wake can still be running during adoption.
        // Confirm its writer at the final read, including later turn events.
        if (proof.liveHeader && (turnState.rearmed || recovery.apiMeta?.issuedQueueWakeKey === deliveryKey)) {
          const live = ctx.sessions?.get?.(activeMemberSessionId)
          if (live?.header !== proof.liveHeader) return holdTurn()
          const saved = await awaitRecovery(activeKey, () => ctx.sessions.flush(live)).catch(error => {
            warn('Could not verify the previous group wake', error)
            return false
          })
          if (!isCurrentTurn()) return
          if (saved !== true || ctx.sessions.get(activeMemberSessionId) !== live) return holdTurn()
        }
        await finalizeTurn(proof)
      }
      // A terminal event can arrive inside wake(). Re-read it in this
      // room's current slot before allowing the next post to overtake it.
      let probing = false
      let pending = false
      const checkTurn = async () => {
        probing = true
        try {
          do {
            pending = false
            await recheck()
          } while (pending && !turnState.settled)
        } finally {
          probing = false
        }
      }
      registerWaiter(activeMemberSessionId)
      sessionWaiters.get(activeMemberSessionId).recheck = () => {
        if (probing) {
          pending = true
          return
        }
        return roomProbes(roomId, checkTurn)
      }
      await checkTurn()
      handedOff = true
      return { status: turnState.settled ? coordDb().getWork(workId).status : 'running' }
    }
    dispatchMemberPrompt({ mediaMode: initialMediaMode, targetSessionId: activeMemberSessionId, reqKey: deliveryKey })

    handedOff = true
    return await settledPromise
    } finally {
      if (!handedOff && !turnState.settled) {
        clearJobTimer()
        turnState.settled = true
        stoppedRoomTurns.delete(deliveryKey)
        if (activeSpeakers.get(activeKey) === turnState) activeSpeakers.delete(activeKey)
        if (sessionWaiters.get(activeMemberSessionId)?.key === deliveryKey) sessionWaiters.delete(activeMemberSessionId)
        const stopped = !isCurrent() || abortController.signal.aborted
        if (workId && writableCoordDb()) {
          const db = coordDb()
          const currentWork = db.getWork(workId)
          if (currentWork && !TERMINAL_STATUSES.has(currentWork.status)) {
            if (stopped) {
              const res = db.stopWork(workId, { reason: 'Group member stopped', by: 'user' })
              for (const pId of res?.wokenParents ?? []) {
                const pw = db.getWork(pId)
                if (pw?.kind === 'room_work' && pw.originKind === 'group') void scheduleGroupParentWake(pId)
                else void scheduler?.kickScheduler?.({ workId: pId })
              }
            } else {
              suspendDelivery(workId)
            }
          }
        }
        emitRoomEvent({ type: 'room-speaker', roomId, botId, status: stopped ? 'stopped' : 'failed', callId, workId })
        void roomReports()?.settleRoomReports?.(roomId)?.catch?.(err => warn('omnimux-bots: settling room reports failed', err))
        settleTurnPromise({ status: stopped ? 'stopped' : 'failed', text: '', workId, callId })
      }
    }
  }

  // Only calls created with the atomic attempt marker can prove no handoff
  // occurred. End those explicitly so the parent can act on the failure.
  function failUnsentCall(work) {
    if (!work.meta?.callSeq || work.activeDeliveryKey || work.apiMeta?.attempted) return false
    const result = coordDb().settleWork({
      workId: work.workId, outcome: 'failed', summary: 'Group delegation interrupted before dispatch.', force: true,
    })
    for (const id of result.wokenParents) void scheduleGroupParentWake(id)
    return true
  }

  async function scheduleGroupParentWake(parentWorkId) {
    if (runtime.adopting && parentWorkId) {
      startupWakes.add(parentWorkId)
      return
    }
    if (runtime.disposed || !parentWorkId || wakingParents.has(parentWorkId) || !writableCoordDb()) return
    const db = coordDb()
    const parentWork = db.getWork(parentWorkId)
    if (!parentWork || !['running', 'idle', 'queued', 'waiting'].includes(parentWork.status)) return
    if (parentWork.kind !== 'room_work' || parentWork.originKind !== 'group') return
    if (isMemberStopping(parentWork.roomId, parentWork.botId)) return
    const openWaits = db.listWaits({ workId: parentWorkId, status: 'open' }).filter(w => w.required)
    if (openWaits.length > 0) {
      if (!parentWork.activeDeliveryKey && (parentWork.status === 'running' || parentWork.status === 'queued')) {
        db.parkWaiting(parentWorkId)
      }
      return
    }
    const unreadResults = db.listInbox(parentWorkId, { unreadOnly: true, includeNotes: false })
      .filter(m => m.kind === 'result' || m.kind === 'answer')
    if (unreadResults.length === 0) return
    const room = findRoom(getState(), parentWork.roomId)
    const bot = getState().bots?.[parentWork.botId]
    if (!room || !bot || !(room.members ?? []).includes(bot.id)) {
      db.stopWork(parentWorkId, { reason: 'Group or caller left before late results arrived' })
      return
    }
    if (isSpeakingInRoom(bot.id, room.id)) return
    wakingParents.add(parentWorkId)
    try {
      if (parentWork.status === 'waiting' || parentWork.status === 'idle') {
        db.requeueInterruptedWork(parentWorkId, { reason: 'group_wake' })
      }
      const latest = db.getWork(parentWorkId)
      if (latest?.status === 'queued') {
        db.claimReady({ workId: parentWorkId, owner: 'groups:round' })
      }
      const lines = unreadResults.map((msg) => {
        const peerName = botOf?.(msg.senderBotId)?.name ?? 'Teammate'
        const outcome = msg.payload?.outcome ?? 'done'
        const body = msg.bodyPreview || msg.payload?.renderedText || outcome
        return `- ${peerName} (${outcome}): ${body}`
      })
      const triggerText = [
        `Delegation results received in group "${room.name}":`,
        ...lines,
        '',
        'Synthesize these results and provide your final response to the group.',
      ].join('\n')
      await runMemberTurn({
        roomId: room.id,
        botId: bot.id,
        triggerText,
        senderLabel: 'Delegation Results',
        routeKind: 'result',
        resultSeqs: unreadResults.map(m => m.seq),
        callId: parentWork.meta?.callId,
        parentWorkId: parentWork.parentWorkId,
        askedBy: parentWork.meta?.askedBy ?? parentWork.meta?.callerBotId,
        workId: parentWorkId,
        waitGraceMs: 0,
      })
    } catch (error) {
      suspendDelivery(parentWorkId)
      warn('Group result delivery requires verification', error)
    } finally {
      wakingParents.delete(parentWorkId)
    }
  }

  function enqueueRoomWork(roomId, fn) {
    const prev = roomQueues.get(roomId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    roomQueues.set(roomId, next)
    const cleanup = () => {
      if (roomQueues.get(roomId) === next) roomQueues.delete(roomId)
    }
    next.then(cleanup, cleanup)
    return next
  }

  async function wakeInvitedSpeakers({ room, inviteRoute, postKey, triggerText, senderLabel, ordered = false, files, contentParts, extraContextTexts }) {
    const stateObj = getState()
    const memberBots = (room.members ?? []).map(id => stateObj.bots?.[id]).filter(Boolean)
    const recipients = addressedMembers(inviteRoute, memberBots, null)
    if (recipients.length === 0) return []

    const runOne = (bot) => queueInvitation({
      workId: invitationId(postKey, bot.id),
      roomId: room.id,
      botId: bot.id,
      triggerText,
      senderLabel,
      routeKind: 'invite',
      files,
      contentParts,
      extraContextTexts,
    })

    if (ordered || inviteRoute.ordered) {
      const results = []
      await enqueueRoomWork(room.id, async () => {
        for (const bot of recipients) {
          const latestRoom = findRoom(getState(), room.id)
          if (!latestRoom || latestRoom.stoppedAt) break
          results.push(await runOne(bot))
        }
      })
      return results
    }

    return Promise.all(recipients.map(runOne))
  }

  return {
    offTurnEvents,
    offClaim,
    offIdle,
    offDiscarded,
    runMemberTurn,
    failUnsentCall,
    scheduleGroupParentWake,
    enqueueRoomWork,
    wakeInvitedSpeakers,
  }
}
