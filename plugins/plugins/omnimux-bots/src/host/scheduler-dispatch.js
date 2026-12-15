import { randomUUID } from 'node:crypto'
import { foregroundAddress } from '../vendor/threads.js'
import { BotError } from './state.js'
import {
  BOTS_SOURCE_KIND,
  deliverPrompt,
  detectSupersededRevisionWarning,
  listWorkInbox,
  queryDeliveryStatus,
  readSessionEvidence,
  targetRevisionOf,
  textOf,
} from './delivery.js'
import {
  TERMINAL_WORK_STATUSES,
  canonicalDir,
  enforceSecureDbPermissions,
} from './scheduler-infra.js'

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
    for (const agent of ctx.agents?.list?.() ?? []) {
      if (agent?.status === 'running' && agent.id) busy.add(agent.id)
    }
    for (const sid of liveTurns.keys()) busy.add(sid)
    return busy
  }

  function hasCanonicalWorkspaceConflict(work) {
    if (work.kind === 'foreground' || work.workspaceMode !== 'write' || !work.workspaceDir) return false
    const targetDir = canonicalDir(work.workspaceDir)
    if (!targetDir) return false
    for (const active of activeClaims.values()) {
      const runningWork = coordDb.getWork(active.workId)
      if (!runningWork || runningWork.workId === work.workId) continue
      if (runningWork.kind === 'foreground' || runningWork.workspaceMode !== 'write') continue
      if (canonicalDir(runningWork.workspaceDir) === targetDir) return true
    }
    return false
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
    const explicitSessionId = work.kind === 'foreground'
      ? unreadMessages.find(m => typeof m.payload?.sessionId === 'string' && m.payload.sessionId !== '')?.payload?.sessionId
      : undefined
    let sessionId = explicitSessionId ?? resolveLogicalSession?.(work.logicalAddress) ?? work.sessionId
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
          ? (resolveLogicalSession?.(foregroundAddress(work.botId)) ?? chatOf?.(work.botId))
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

    const liveAgent = ctx.agents?.get?.(sessionId)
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

    const deliveredSeqs = unreadMessages.map(m => m?.seq).filter(Number.isInteger)
    const throughSeq = deliveredSeqs.reduce((max, seq) => (seq > max ? seq : max), 0)
    const { deliveryKey, work: attempt } = coordDb.beginDeliveryAttempt({
      workId: work.workId,
      claimToken,
      throughSeq,
      sessionId,
    })

    onAttempt?.(attempt)
    const isCurrentAttempt = () => isCurrentDelivery(attempt, { allowTurnStart: true })
    const claimRecord = {
      workId: work.workId,
      claimToken,
      claimedRevision,
      claimedInboxSeq,
      deliveryKey,
      throughSeq,
      deliveredSeqs,
      logicalAddress: work.logicalAddress,
      delivering: true,
    }
    activeClaims.set(sessionId, claimRecord)
    activeWorkClaims.set(work.workId, sessionId)

    const body = formatInboxBatch(work, unreadMessages)
    const lastMsg = unreadMessages.at(-1)
    const msgPayload = lastMsg?.payload ?? {}
    const extraSource = msgPayload.source && typeof msgPayload.source === 'object' ? msgPayload.source : {}
    const resolvedRole = msgPayload.role
      ?? msgPayload.callMeta?.role
      ?? msgPayload.workMeta?.role
      ?? (lastMsg?.kind === 'ask' ? 'ask_back' : lastMsg?.kind === 'answer' ? 'answer' : lastMsg?.kind === 'result' ? 'reply' : 'request')
    const exchangeId = msgPayload.exchangeId ?? deliveryKey
    const sourceMeta = {
      ...extraSource,
      kind: BOTS_SOURCE_KIND,
      form: 'relay',
      role: resolvedRole,
      exchangeId,
      idempotencyKey: deliveryKey,
      coordWorkId: work.workId,
      coordThroughSeq: throughSeq,
      coordDeliveredSeqs: deliveredSeqs,
      coordRevision: claimedRevision,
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
        try {
          while (!isStopped() && (runtime.pendingPumpAll || pendingWorkIds.size > 0 || pendingBotIds.size > 0)) {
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
                dispatched += 1
                return true
              } catch (error) {
                if (runtime.disposed || error?.code === 'coordination/closed') return false
                throw error
              }
            }

            for (const [index, targetWorkId] of runWorkIds.entries()) {
              if (dispatched >= maxBatch) {
                for (const workId of runWorkIds.slice(index)) pendingWorkIds.add(workId)
                break
              }
              await claimAndDispatch({ workId: targetWorkId })
            }
            if (!runAll) {
              for (const targetBotId of runBotIds) {
                while (dispatched < maxBatch) {
                  const more = await claimAndDispatch({ botId: targetBotId })
                  if (!more) break
                }
              }
            } else {
              while (dispatched < maxBatch) {
                const more = await claimAndDispatch({})
                if (!more) break
              }
            }
          }
        } finally {
          pumping = null
        }
      })
    }

    if (!listenerEntry) return pumping
    return pumping.finally(() => {
      const set = dispatchListeners.get(workId)
      set?.delete(listenerEntry)
      if (set?.size === 0) dispatchListeners.delete(workId)
    }).then(() => {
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
      bodyPreview: opts.bodyPreview ?? renderedText.slice(0, 400),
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
      const list = ctx.get?.('jobs')?.list?.(sessionId)
      if (!Array.isArray(list)) return 0
      return list.filter(j => j && !['completed', 'failed', 'killed', 'exited', 'done', 'stopped'].includes(j.status)).length
    } catch {
      return 0
    }
  }

  return {
    collectBusySessions,
    hasCanonicalWorkspaceConflict,
    dispatchClaimedWork,
    kickScheduler,
    yieldToolTurn,
    dispatchNote,
    recordDirectDeliveryAttempt,
    runningJobsCount,
  }
}
