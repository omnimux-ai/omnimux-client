import { randomUUID } from 'node:crypto'
import { foregroundAddress } from '../vendor/threads.js'
import { isSqliteBusyError } from '../vendor/coordination-db.js'
import { BotError } from './state.js'
import {
  BOTS_SOURCE_KIND,
  DISPATCH_ACTIVATION_TIMEOUT_MS,
  DISPATCH_FLUSH_TIMEOUT_MS,
  deliverPrompt,
  detectSupersededRevisionWarning,
  listWorkInbox,
  queryDeliveryStatus,
  readSessionEvidence,
  serviceOf,
  sliceSafe,
  targetRevisionOf,
  textOf,
} from './delivery.js'
import {
  TERMINAL_WORK_STATUSES,
  canonicalDir,
  enforceSecureDbPermissions,
} from './scheduler-infra.js'

const CARD_RECEIPT_ROLES = new Set(['secret', 'connector', 'mail', 'answer'])

function isCardReceiptInboxMessage(msg) {
  return CARD_RECEIPT_ROLES.has(msg?.payload?.role)
    && ((typeof msg.payload.callId === 'string' && msg.payload.callId !== '')
      || (typeof msg.payload.rootCallId === 'string' && msg.payload.rootCallId !== ''))
}

function partitionInboxParts(unreadMessages) {
  const parts = []
  let batch = []
  const flushBatch = () => {
    if (batch.length > 0) parts.push({ messages: batch.splice(0), receipt: false })
  }
  for (const msg of unreadMessages) {
    if (isCardReceiptInboxMessage(msg)) {
      flushBatch()
      parts.push({ messages: [msg], receipt: true })
    } else {
      batch.push(msg)
    }
  }
  flushBatch()
  if (parts.length === 0) parts.push({ messages: [], receipt: false })
  return parts
}

export function createSchedulerDispatch({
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
  staleWaitMs = 120_000,
  isStopped,
  emitWorkSettled,
  applyDeliveryEffects,
  reconcileReceipt,
  checkMissedEnd,
  dispatchWithDeadline,
  isCurrentDelivery,
  recoverRunningWithNewInput,
}) {
  let pumping = null
  let retryTimer = null
  let retryAttempt = 0
  const BUSY_RETRY_INITIAL_MS = 50
  const BUSY_RETRY_MAX_MS = 2_000
  const LOGGED_SCHEDULER_ERROR = Symbol('omnimuxBotsLoggedSchedulerError')

  const markLoggedSchedulerError = (error) => {
    if (error && typeof error === 'object' && Object.isExtensible(error)) {
      error[LOGGED_SCHEDULER_ERROR] = true
    }
    return error
  }

  function clearRetryTimer() {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function resetRetryBackoff() {
    retryAttempt = 0
    clearRetryTimer()
  }

  function scheduleBusyRetry({ madeProgress = false, forceRetry = false } = {}) {
    if (isStopped()) {
      clearRetryTimer()
      return
    }
    if (madeProgress) retryAttempt = 0
    let hasReady = forceRetry
    if (!hasReady) {
      try {
        hasReady = coordDb.peekReady({ limit: 1 }).length > 0
      } catch (error) {
        if (isSqliteBusyError(error)) {
          warn('omnimux-bots: peeking ready coordination work hit SQLite lock contention', error)
          hasReady = true
        } else {
          hasReady = false
        }
      }
    }
    if (!hasReady) {
      resetRetryBackoff()
      return
    }
    if (retryTimer !== null) return
    const delayMs = Math.min(BUSY_RETRY_MAX_MS, BUSY_RETRY_INITIAL_MS * (2 ** retryAttempt))
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!isStopped()) kickSchedulerSafe()
    }, delayMs)
    retryTimer.unref?.()
  }

  function kickSchedulerSafe(options) {
    try {
      const promise = kickScheduler(options)
      if (promise && typeof promise.catch === 'function') {
        void promise.catch((error) => {
          if (!isStopped() && !isSqliteBusyError(error) && error?.[LOGGED_SCHEDULER_ERROR] !== true) {
            warn('omnimux-bots: pumping coordination scheduler failed', error)
          }
        })
      }
    } catch (error) {
      if (!isStopped() && !isSqliteBusyError(error) && error?.[LOGGED_SCHEDULER_ERROR] !== true) {
        warn('omnimux-bots: kicking coordination scheduler failed', error)
      }
    }
  }

  function formatInboxBatch(work, unreadMessages) {
    const parts = []
    const hasSupersededCandidate = Number.isInteger(work?.revision)
      && unreadMessages.some((msg) => {
        const rev = targetRevisionOf(msg)
        return Number.isInteger(rev) && rev < work.revision
      })
    if (hasSupersededCandidate) {
      const inboxMessages = coordDb && !coordDb.isClosed?.()
        ? listWorkInbox(coordDb, work.workId)
        : []
      const warning = detectSupersededRevisionWarning({ work, unreadMessages, inboxMessages })
      if (warning) parts.push(warning)
    }
    for (const msg of unreadMessages) {
      const payloadText = typeof msg.payload?.text === 'string' && msg.payload.text !== '' ? msg.payload.text : undefined
      const fallbackText = payloadText ?? msg.bodyPreview ?? msg.bodyRef ?? ''
      if (typeof msg.payload?.renderedText === 'string' && msg.payload.renderedText !== '') {
        parts.push(msg.payload.renderedText)
      } else if (msg.kind === 'revise') {
        parts.push(`[Revision #${msg.targetRevision ?? work.revision}]\n${fallbackText}`)
      } else if (msg.kind === 'ask') {
        parts.push(`[Question from ${msg.senderAddress ?? 'teammate'} | wait ${msg.waitId ?? ''}]\n${fallbackText}`)
      } else if (msg.kind === 'answer') {
        parts.push(`[Answer | wait ${msg.waitId ?? ''}]\n${fallbackText}`)
      } else if (msg.kind === 'result') {
        parts.push(`[Result for call ${msg.callId ?? ''}]\n${fallbackText}`)
      } else {
        parts.push(fallbackText)
      }
    }
    return parts.filter(Boolean).join('\n\n')
  }

  function pruneStaleActiveClaim(sessionId) {
    const claim = activeClaims.get(sessionId)
    if (claim === undefined) return undefined
    if (coordDb && !coordDb.isClosed?.()) {
      const w = coordDb.getWork(claim.workId)
      if (!w || TERMINAL_WORK_STATUSES.has(w.status)) {
        activeClaims.delete(sessionId)
        if (activeWorkClaims.get(claim.workId) === sessionId) activeWorkClaims.delete(claim.workId)
        return undefined
      }
    }
    return claim
  }

  function collectBusySessions() {
    const busy = new Set()
    for (const sid of [...activeClaims.keys()]) {
      if (pruneStaleActiveClaim(sid) !== undefined) busy.add(sid)
    }
    for (const agent of serviceOf(ctx, 'agents')?.list?.() ?? []) {
      if (agent?.status === 'running' && agent.id) busy.add(agent.id)
    }
    for (const sid of liveTurns.keys()) busy.add(sid)
    return busy
  }

  function findCanonicalWorkspaceBlocker(work) {
    if (!work || work.kind === 'foreground' || work.workspaceMode !== 'write' || !work.workspaceDir) return undefined
    const targetDir = canonicalDir(work.workspaceDir)
    if (!targetDir) return undefined
    const dbOpen = Boolean(coordDb && !coordDb.isClosed?.())
    if (dbOpen) {
      for (const sid of [...activeClaims.keys()]) {
        const active = pruneStaleActiveClaim(sid)
        if (!active) continue
        const runningWork = coordDb.getWork(active.workId)
        if (!runningWork || runningWork.status !== 'running' || runningWork.workId === work.workId) continue
        if (runningWork.kind === 'foreground' || runningWork.workspaceMode !== 'write') continue
        if (canonicalDir(runningWork.workspaceDir) === targetDir) return runningWork
      }
      return coordDb.findWorkspaceWriteConflict?.(work.workspaceDir, work.workId)
    }
    return undefined
  }

  function hasCanonicalWorkspaceConflict(work) {
    return Boolean(findCanonicalWorkspaceBlocker(work))
  }

  function describeBlocker(blockerWork, viewerBotId) {
    if (!blockerWork) return { blockerBotName: null, blockerWorkRef: null }
    const blockerBot = blockerWork.botId ? botOf?.(blockerWork.botId) : undefined
    const isPrivateWork = blockerWork.privacyScoped === true || blockerWork.visibility === 'private'
    const isSelf = Boolean(viewerBotId && blockerWork.botId === viewerBotId)
    if (!blockerBot) {
      return {
        blockerBotName: (isPrivateWork && !isSelf) ? 'private Bot' : 'former Bot',
        blockerWorkRef: null,
      }
    }
    if (!isSelf && (blockerBot.private === true || isPrivateWork)) {
      return { blockerBotName: 'private Bot', blockerWorkRef: null }
    }
    return {
      blockerBotName: blockerBot.name || 'former Bot',
      blockerWorkRef: blockerWork.workRef ?? blockerWork.workId,
    }
  }

  /** Explain live delegation execution stage and queue blocker without mutating scheduler state. */
  function explainQueuedWork(work, { now = Date.now(), viewerBotId } = {}) {
    if (!work) return null
    const dbOpen = Boolean(coordDb && !coordDb.isClosed?.())
    const liveTurn = work.sessionId ? liveTurns.get(work.sessionId) : undefined
    let stage = work.status
    if (work.status === 'idle') {
      stage = 'submitted'
    } else if (work.status === 'running') {
      stage = liveTurn?.info?.coordWorkId === work.workId ? 'running' : 'claimed'
    }
    let waitingReason = null
    let blockerWorkRef = null
    let blockerBotName = null
    if (stage === 'queued') {
      if (!dbOpen) {
        waitingReason = 'coordination_db_unavailable'
      } else if (work.meta?.pendingSessionBind === true) {
        waitingReason = 'pending_session_bind'
      } else {
        const sessionHold = work.sessionId ? coordDb.getSessionHold?.(work.sessionId, work.workId) : undefined
        if (sessionHold) {
          waitingReason = 'session_verification_hold'
          ;({ blockerBotName, blockerWorkRef } = describeBlocker(sessionHold, viewerBotId))
        } else if (work.sessionId && recoveringSessions?.has(work.sessionId)) {
          waitingReason = 'session_recovering'
        } else {
          const wsBlocker = findCanonicalWorkspaceBlocker(work)
          if (wsBlocker) {
            waitingReason = 'workspace_write_lock'
            ;({ blockerBotName, blockerWorkRef } = describeBlocker(wsBlocker, viewerBotId))
          } else if (work.sessionId && collectBusySessions().has(work.sessionId)) {
            waitingReason = 'target_session_busy'
            const claim = activeClaims.get(work.sessionId)
            const busyWork = claim ? coordDb.getWork(claim.workId) : undefined
            if (busyWork && busyWork.workId !== work.workId) {
              ;({ blockerBotName, blockerWorkRef } = describeBlocker(busyWork, viewerBotId))
            }
          } else {
            waitingReason = 'ready_pending_dispatch'
          }
        }
      }
    }
    const readyEntry = (stage === 'queued' && dbOpen) ? coordDb.getReadyEntry?.(work.workId) : undefined
    const anchorAt = Number.isFinite(readyEntry?.enqueuedAt)
      ? readyEntry.enqueuedAt
      : (Number.isFinite(work.createdAt) ? work.createdAt : (Number.isFinite(work.updatedAt) ? work.updatedAt : now))
    const queuedMs = stage === 'queued' ? Math.max(0, now - anchorAt) : 0
    const staleWait = stage === 'queued' && Number.isFinite(staleWaitMs) && staleWaitMs > 0 && queuedMs >= staleWaitMs
    return {
      workId: work.workId,
      workRef: work.workRef ?? null,
      botId: work.botId,
      stage,
      waitingReason,
      blockerWorkRef,
      blockerBotName,
      queuedMs,
      staleWait,
    }
  }

  function reportDispatch(workId, result) {
    for (const listener of dispatchListeners.get(workId) ?? []) listener(result)
  }

  async function dispatchClaimedWork(claim, { signal, onAttempt } = {}) {
    if (isStopped()) return 'stopped'
    const { work, claimToken, claimedRevision, claimedInboxSeq, unreadMessages } = claim
    if (work.meta?.pendingSessionBind) return 'deferred'
    if (work.kind === 'room_work' && work.originKind === 'group') {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'group_owned' })
      onGroupWorkReady?.(work)
      return 'deferred'
    }
    if (work.kind === 'foreground' && unreadMessages.length === 0) {
      coordDb.yieldWork({
        workId: work.workId,
        claimToken,
        nextStatus: 'idle',
        expectedRevision: claimedRevision,
        expectedInboxSeq: claimedInboxSeq,
      })
      return 'yielded'
    }
    const inboxParts = partitionInboxParts(unreadMessages)
    const isPartialDelivery = inboxParts.length > 1
    const selectedPart = isPartialDelivery
      ? (inboxParts.find(part => part.receipt) ?? inboxParts[0])
      : inboxParts[0]
    const partMessages = selectedPart.messages
    const exactSeq = isPartialDelivery && partMessages.length === 1 && Number.isInteger(partMessages[0]?.seq)
      ? partMessages[0].seq
      : null

    const explicitSessionId = work.kind === 'foreground'
      ? (partMessages.find(m => typeof m.payload?.sessionId === 'string' && m.payload.sessionId !== '')?.payload?.sessionId
        ?? (isPartialDelivery ? undefined : unreadMessages.find(m => typeof m.payload?.sessionId === 'string' && m.payload.sessionId !== '')?.payload?.sessionId))
      : undefined
    let sessionId = explicitSessionId || resolveLogicalSession?.(work.logicalAddress) || work.sessionId
    if (work.apiMeta?.origin === 'bot-handoff' && sessionId === chatOf?.(work.botId)) {
      sessionId = undefined
    }
    if (sessionId && isTaskFinishing?.(sessionId)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'task_finishing' })
      return 'deferred'
    }
    if (sessionId && inputBlocked?.(sessionId)) {
      if (work.kind !== 'foreground') {
        const bot = botOf?.(work.botId)
        const ownsDedicatedTask = work.originKind === 'task'
          || Boolean(work.apiMeta?.taskId)
          || Boolean(bot?.tasks?.some(t => t?.workId === work.workId || t?.id === work.workId))
        const liveFgSid = !ownsDedicatedTask && !work.roomId
          ? (resolveLogicalSession?.(foregroundAddress(work.botId)) || chatOf?.(work.botId))
          : undefined
        if (liveFgSid && !inputBlocked?.(liveFgSid)) {
          sessionId = liveFgSid
          if (sessionId !== work.sessionId) {
            coordDb.rebindSession(work.workId, sessionId)
          }
        } else {
          sessionId = undefined
        }
      } else {
        sessionId = undefined
      }
    }
    if (!sessionId) {
      if (work.kind !== 'foreground') {
        const res = coordDb.settleWork({
          workId: work.workId,
          outcome: 'failed',
          force: true,
          error: { code: 'coordination/unresolvable_address', message: `No active session for ${work.logicalAddress}` },
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
      } else {
        coordDb.yieldWork({
          workId: work.workId,
          claimToken,
          nextStatus: 'idle',
          expectedRevision: claimedRevision,
          expectedInboxSeq: claimedInboxSeq,
        })
      }
      return 'settled'
    }

    const liveAgent = serviceOf(ctx, 'agents')?.get?.(sessionId)
    if (pruneStaleActiveClaim(sessionId) !== undefined || liveAgent?.status === 'running' || liveTurns.has(sessionId)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'session_busy' })
      return 'deferred'
    }
    if (hasCanonicalWorkspaceConflict(work)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'workspace_write_busy' })
      return 'deferred'
    }

    if (!explicitSessionId && sessionId !== work.sessionId) {
      coordDb.rebindSession(work.workId, sessionId)
    }

    const deliveredSeqs = partMessages.map(m => m?.seq).filter(Number.isInteger)
    const throughSeq = exactSeq !== null ? 0 : deliveredSeqs.reduce((max, seq) => (seq > max ? seq : max), 0)
    const effectiveClaimedInboxSeq = exactSeq !== null ? (work.lastConsumedSeq ?? 0) : claimedInboxSeq
    const { deliveryKey, work: attempt } = coordDb.beginDeliveryAttempt({
      workId: work.workId,
      claimToken,
      throughSeq,
      ...(exactSeq !== null ? { exactSeq } : {}),
      sessionId,
    })

    onAttempt?.(attempt)
    const isCurrentAttempt = () => isCurrentDelivery(attempt, { allowTurnStart: true })
    const claimRecord = {
      workId: work.workId,
      claimToken,
      claimedRevision,
      claimedInboxSeq: effectiveClaimedInboxSeq,
      deliveryKey,
      throughSeq,
      exactSeq,
      deliveredSeqs,
      logicalAddress: work.logicalAddress,
      delivering: true,
    }
    activeClaims.set(sessionId, claimRecord)
    activeWorkClaims.set(work.workId, sessionId)

    const body = formatInboxBatch(work, partMessages)
    const lastMsg = partMessages.at(-1)
    const msgPayload = lastMsg?.payload ?? {}
    const extraSource = msgPayload.source && typeof msgPayload.source === 'object' ? msgPayload.source : {}
    const resolvedRole = msgPayload.role
      ?? msgPayload.callMeta?.role
      ?? msgPayload.workMeta?.role
      ?? (lastMsg?.kind === 'ask' ? 'ask_back' : lastMsg?.kind === 'answer' ? 'answer' : lastMsg?.kind === 'result' ? 'reply' : 'request')
    const exchangeId = msgPayload.exchangeId ?? deliveryKey
    const resolvedCallId = typeof msgPayload.callId === 'string' && msgPayload.callId !== '' ? msgPayload.callId : undefined
    const resolvedRootCallId = typeof msgPayload.rootCallId === 'string' && msgPayload.rootCallId !== '' ? msgPayload.rootCallId : undefined
    const sourceMeta = {
      ...extraSource,
      kind: BOTS_SOURCE_KIND,
      form: 'relay',
      role: resolvedRole,
      exchangeId,
      idempotencyKey: deliveryKey,
      coordWorkId: work.workId,
      ...(exactSeq !== null ? { coordExactSeq: exactSeq } : { coordThroughSeq: throughSeq }),
      coordDeliveredSeqs: exactSeq !== null ? [exactSeq] : deliveredSeqs,
      coordRevision: claimedRevision,
      ...(resolvedCallId !== undefined ? { callId: resolvedCallId } : {}),
      ...(resolvedRootCallId !== undefined ? { rootCallId: resolvedRootCallId } : {}),
      ...(work.kind !== 'foreground' ? { work: work.workId } : (typeof msgPayload.work === 'string' ? { work: msgPayload.work } : {})),
      ...(work.workRef ? { workRef: work.workRef } : {}),
      ...(msgPayload.replyTo ? { replyTo: msgPayload.replyTo } : {}),
      ...(msgPayload.askWork ? { askWork: msgPayload.askWork } : {}),
      ...(lastMsg?.senderBotId ? { senderSessionId: lastMsg.senderBotId } : {}),
    }

    pendingDeliveryMeta.set(deliveryKey, sourceMeta)

    try {
      const delivered = await deliverPrompt(ctx, {
        sessionId,
        requestId: deliveryKey,
        signal,
        activationTimeoutMs: DISPATCH_ACTIVATION_TIMEOUT_MS,
        flushTimeoutMs: DISPATCH_FLUSH_TIMEOUT_MS,
        canSend: () => !isStopped() && activeClaims.get(sessionId) === claimRecord &&
          coordDb.getWork(work.workId)?.activeDeliveryKey === deliveryKey,
        text: body || '(continue work)',
        mode: msgPayload.steer === true ? 'steer' : 'queue',
        source: sourceMeta,
      })
      if (signal?.aborted || isStopped()) return 'stopped'
      claimRecord.delivering = false
      reportDispatch(work.workId, { accepted: true, durabilityUnconfirmed: delivered.durabilityUnconfirmed })
      if (!readOnly) enforceSecureDbPermissions(dbPath)
      return 'dispatched'
    } catch (error) {
      if (signal?.aborted || isStopped()) return 'stopped'
      claimRecord.delivering = false
      if (error?.delivered === true) {
        warn('omnimux-bots: post-enqueue flush failed for work', error)
        reportDispatch(work.workId, { accepted: true, durabilityUnconfirmed: true, error })
        return 'dispatched'
      }
      // Keep ownership across the evidence read. A foreground result can otherwise
      // wake the original native input before its verification hold is durable.
      const releaseAttempt = () => {
        pendingDeliveryMeta.delete(deliveryKey)
        if (activeClaims.get(sessionId) !== claimRecord) return
        activeClaims.delete(sessionId)
        if (activeWorkClaims.get(work.workId) === sessionId) activeWorkClaims.delete(work.workId)
      }
      if (isStopped() || error?.code === 'coordination/closed') {
        releaseAttempt()
        return 'stopped'
      }
      warn('omnimux-bots: dispatching work failed', error)
      reportDispatch(work.workId, { accepted: false, error })
      if (!isCurrentAttempt()) {
        releaseAttempt()
        return 'stopped'
      }
      if (work.kind !== 'foreground' && (error?.code === 'not-found' || error?.code === 'session/not-found')) {
        releaseAttempt()
        const res = coordDb.settleWork({
          workId: work.workId,
          outcome: 'failed',
          force: true,
          error: { code: error.code, message: error.message },
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
        return 'failed'
      }

      let status
      try {
        status = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: deliveryKey }, { dshHome, signal })
        if (status.status === 'not_found' && (await readSessionEvidence(ctx, sessionId, signal)).status !== 'ok') {
          throw new BotError('unknown-delivery', 'Original session is unavailable.')
        }
      } catch (statusError) {
        if (signal?.aborted || !isCurrentAttempt()) return 'stopped'
        applyDeliveryEffects(coordDb.pauseWork(work.workId, {
          status: 'needs_verification',
          reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
          detail: {
            sessionId,
            deliveryKey,
            dispatchError: String(error?.message ?? error),
            statusError: String(statusError?.message ?? statusError),
          },
        }))
        return 'paused'
      } finally {
        releaseAttempt()
      }

      if (signal?.aborted || !isCurrentAttempt()) return 'stopped'
      if (status.consumed || status.status === 'running') {
        reportDispatch(work.workId, { accepted: true })
      }
      if (status.status === 'running') {
        activeClaims.set(sessionId, claimRecord)
        activeWorkClaims.set(work.workId, sessionId)
      } else {
        // Native insertion can succeed before the driver throws while waking.
        // Keep the original item available for an explicit proof-based resume.
        const verificationHold = status.status === 'queued' && !status.claimReturned
          ? { reason: 'delegate_delivery_unknown', detail: { sessionId, queuedAfterSendError: true } }
          : undefined
        const reconciled = reconcileReceipt({
          workId: work.workId,
          deliveryStatus: status,
          autoSettle: true,
          resumePending: true,
          verificationHold,
        })
        applyDeliveryEffects(reconciled)
        if (reconciled.settled) emitWorkSettled({ outcome: reconciled.work.status, ...reconciled })
      }
      return 'reconciled'
    }
  }

  function kickScheduler({ botId, workId, throwOnError = false, reportDelivery = false } = {}) {
    if (isStopped()) return Promise.resolve()

    if (runtime.startupDispatch && !workId) return runtime.startupDispatch()
    if (typeof workId === 'string' && workId !== '') pendingWorkIds.add(workId)
    else if (typeof botId === 'string' && botId !== '') pendingBotIds.add(botId)
    else runtime.pendingPumpAll = true

    const receipt = { accepted: false }
    let listenerEntry
    if ((throwOnError || reportDelivery) && typeof workId === 'string' && workId !== '') {
      listenerEntry = result => Object.assign(receipt, result)
      let set = dispatchListeners.get(workId)
      if (set === undefined) dispatchListeners.set(workId, set = new Set())
      set.add(listenerEntry)
    }

    if (pumping === null) {
      // Store the pump promise before SQLite can fail synchronously in its first pass.
      pumping = Promise.resolve().then(async () => {
        let madeProgress = false
        let sawSqliteBusy = false
        let busyError
        try {
          while (!isStopped() && !sawSqliteBusy && (runtime.pendingPumpAll || pendingWorkIds.size > 0 || pendingBotIds.size > 0)) {
            const runAll = runtime.pendingPumpAll
            const runWorkIds = [...pendingWorkIds]
            const runBotIds = [...pendingBotIds]
            runtime.pendingPumpAll = false
            pendingWorkIds.clear()
            pendingBotIds.clear()

            for (const repairedWorkId of coordDb.reconcileOrphanWaits()) {
              if (!runWorkIds.includes(repairedWorkId)) runWorkIds.push(repairedWorkId)
            }
            const candidates = new Map()
            const addCandidates = filter => {
              for (const work of coordDb.listRecoverableRunning(filter)) candidates.set(work.workId, work)
            }
            if (runAll) {
              addCandidates({})
            } else {
              for (const workId of runWorkIds) addCandidates({ workId })
              for (const botId of runBotIds) addCandidates({ botId })
            }
            for (const work of candidates.values()) {
              // A new explicit answer can supersede a cold read. A broad pump cannot.
              if (!recoveringSessions.has(work.sessionId) || runWorkIds.includes(work.workId)) {
                if (work.originKind === 'bot' && work.kind === 'task' && work.activeDeliveryKey && work.sessionId
                  && !recoveringSessions.has(work.sessionId)) {
                  checkMissedEnd(work)
                } else if (work.hasReply && !activeWorkClaims.has(work.workId)) {
                  await recoverRunningWithNewInput(work)
                }
              }
            }

            const deferredWorkIds = new Set()
            const maxBatch = 64
            let dispatched = 0

            const claimAndDispatch = async (filter) => {
              if (isStopped()) return false
              try {
                if (filter.workId) {
                  const targetWork = coordDb.getWork(filter.workId)
                  if (targetWork?.kind === 'room_work' && targetWork?.originKind === 'group') {
                    if (targetWork.status === 'queued') {
                      onGroupWorkReady?.(targetWork)
                    }
                    return false
                  }
                } else {
                  const readyItems = coordDb.peekReady({
                    ...(filter.botId ? { botId: filter.botId } : {}),
                    limit: 200,
                  })
                  for (const item of readyItems) {
                    if (deferredWorkIds.has(item.workId)) continue
                    const w = coordDb.getWork(item.workId)
                    if (w?.kind === 'room_work' && w?.originKind === 'group') {
                      deferredWorkIds.add(item.workId)
                      if (w.status === 'queued') {
                        onGroupWorkReady?.(w)
                      }
                    }
                  }
                }
                const claim = coordDb.claimReady({
                  ...filter,
                  respectWorkspaceLock: true,
                  excludeWorkIds: deferredWorkIds,
                  excludeSessionIds: collectBusySessions(),
                  recoveringSessions: runWorkIds.includes(filter.workId) && candidates.has(filter.workId) ? undefined : recoveringSessions,
                })
                if (!claim) return false
                const outcome = runtime.startupDispatch
                  ? await activate(claim.work.workId, () => dispatchWithDeadline(claim))
                  : await dispatchClaimedWork(claim)
                if (outcome === 'stopped') return false
                if (outcome === 'deferred' || outcome === 'reconciled') deferredWorkIds.add(claim.work.workId)
                else madeProgress = true
                dispatched += 1
                return true
              } catch (error) {
                if (runtime.disposed || error?.code === 'coordination/closed') return false
                if (isSqliteBusyError(error)) {
                  sawSqliteBusy = true
                  busyError = error
                  warn('omnimux-bots: coordination scheduler hit transient SQLite lock contention', error)
                  return false
                }
                throw error
              }
            }

            for (const [index, targetWorkId] of runWorkIds.entries()) {
              if (dispatched >= maxBatch || sawSqliteBusy) {
                for (const workId of runWorkIds.slice(index)) pendingWorkIds.add(workId)
                break
              }
              await claimAndDispatch({ workId: targetWorkId })
            }
            if (!sawSqliteBusy) {
              if (!runAll) {
                for (const targetBotId of runBotIds) {
                  while (dispatched < maxBatch && !sawSqliteBusy) {
                    const more = await claimAndDispatch({ botId: targetBotId })
                    if (!more) break
                  }
                  if (sawSqliteBusy) break
                }
              } else {
                while (dispatched < maxBatch && !sawSqliteBusy) {
                  const more = await claimAndDispatch({})
                  if (!more) break
                }
              }
            }
          }
        } catch (error) {
          if (isSqliteBusyError(error)) {
            sawSqliteBusy = true
            busyError = error
            warn('omnimux-bots: coordination scheduler pump deferred on SQLite lock contention', error)
          } else {
            warn('omnimux-bots: coordination scheduler pump failed', error)
            throw markLoggedSchedulerError(error)
          }
        } finally {
          pumping = null
          if (sawSqliteBusy) {
            if (typeof workId === 'string' && workId !== '') pendingWorkIds.add(workId)
            else if (typeof botId === 'string' && botId !== '') pendingBotIds.add(botId)
            else runtime.pendingPumpAll = true
          }
          scheduleBusyRetry({ madeProgress, forceRetry: sawSqliteBusy })
        }
        if (sawSqliteBusy && busyError !== undefined) {
          return { busyError }
        }
        return undefined
      })
    }

    if (!listenerEntry) {
      return pumping.then((res) => {
        if (throwOnError && res?.busyError !== undefined) {
          throw markLoggedSchedulerError(res.busyError)
        }
      })
    }
    return pumping.finally(() => {
      const set = dispatchListeners.get(workId)
      set?.delete(listenerEntry)
      if (set?.size === 0) dispatchListeners.delete(workId)
    }).then((res) => {
      if (throwOnError && res?.busyError !== undefined) {
        throw markLoggedSchedulerError(res.busyError)
      }
      if (throwOnError && receipt.error !== undefined) throw receipt.error
      if (reportDelivery) return receipt
    })
  }

  // D4: Deterministic turn yield for ask_back (DSH 0.2.3-alpha.2 lacks native yieldTurn).
  function yieldToolTurn(exec, reason = 'waiting_ask_back') {
    if (typeof exec?.yieldTurn === 'function') {
      exec.yieldTurn(reason)
      return
    }
    exec?.concludeTurn?.()
    const sessionId = exec?.sessionId ?? exec?.agent?.id ?? exec?.agent?.session?.id ?? exec?.session?.id
    if (typeof sessionId === 'string' && sessionId !== '') {
      fallbackYieldedSessions.set(sessionId, { reason, at: Date.now() })
    }
  }

  // D1: Zero-wake silent note (no scheduler wake!).
  function dispatchNote(target, msgSpec, opts = {}) {
    if (isStopped()) {
      return { delivered: false, queuedInDb: false, readonly: true }
    }
    const idempotencyKey = opts.idempotencyKey
      ?? opts.dedupKey
      ?? msgSpec?.source?.idempotencyKey
      ?? `note_${randomUUID()}`

    let workId = opts.workId
    let sessionId = opts.sessionId
    if (!workId) {
      if (typeof target === 'string' && target !== '') {
        const byId = coordDb.getWork(target)
        const byAddr = byId ?? coordDb.getWorkByLogicalAddress(target)
        const bySess = byAddr ?? coordDb.getWorkBySessionId(target)
        workId = bySess?.workId
        sessionId ??= bySess?.sessionId
        if (!workId) {
          const fgBotId = target.startsWith('fg:') ? target.slice(3)
            : (target.startsWith('foreground:') ? target.slice('foreground:'.length) : undefined)
          const fgBot = fgBotId ? botOf?.(fgBotId) : undefined
          if (fgBot !== undefined) {
            const ensured = coordDb.ensureForegroundWork({
              botId: fgBot.id,
              sessionId: sessionId ?? chatOf?.(fgBot.id) ?? fgBot.sessionId ?? null,
              workspaceDir: canonicalDir(fgBot.workDir ?? teamDirOf?.()),
              privacyScoped: fgBot.private === true,
            }).work
            workId = ensured.workId
            sessionId ??= ensured.sessionId
          }
        }
      }
    }
    if (!workId) {
      return { delivered: false, queuedInDb: false, idempotencyKey }
    }
    const renderedText = typeof msgSpec === 'string'
      ? msgSpec
      : (typeof msgSpec?.text === 'string' ? msgSpec.text : textOf(msgSpec?.content))
    const recv = coordDb.receiveMessage({
      workId,
      kind: 'note',
      dedupKey: opts.dedupKey ?? idempotencyKey,
      senderAddress: opts.senderAddress,
      senderBotId: opts.senderBotId,
      bodyPreview: opts.bodyPreview ?? sliceSafe(renderedText, 400),
      payload: { ...(opts.payload ?? {}), renderedText },
      dshIdempotencyKey: idempotencyKey,
      wake: false,
    })
    return {
      delivered: false,
      queuedInDb: true,
      idempotencyKey,
      workId,
      seq: recv?.message?.seq,
      deduplicated: Boolean(recv?.deduplicated),
    }
  }

  function recordDirectDeliveryAttempt({ workId, idempotencyKey, sessionId, meta } = {}) {
    if (isStopped() || !workId || !idempotencyKey) return
    coordDb.recordDirectDeliveryAttempt({ workId, idempotencyKey, sessionId })
    if (meta) pendingDeliveryMeta.set(idempotencyKey, meta)
  }

  function runningJobsCount(sessionId) {
    try {
      const list = serviceOf(ctx, 'jobs')?.list?.(sessionId)
      if (!Array.isArray(list)) return 0
      return list.filter(j => j && !['completed', 'failed', 'killed', 'exited', 'done', 'stopped'].includes(j.status)).length
    } catch {
      return 0
    }
  }

  return {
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
  }
}
