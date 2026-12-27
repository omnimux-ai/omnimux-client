import { createHash } from 'node:crypto'
import {
  requiresDeliveryProof,
  requiresToolVerification,
} from '../vendor/coordination-db.js'
import { foregroundAddress } from '../vendor/threads.js'
import { BotError } from './state.js'
import {
  TASK_FOLLOW_UP_DELIVERY_PREFIX,
  queryDeliveryStatus,
  readSessionEvidence,
  serviceOf,
  wakeSingleQueuedInput,
} from './delivery.js'
import { canonicalDir } from './scheduler-infra.js'

export function createSchedulerRecovery({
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
  kickSchedulerSafe = kickScheduler,
  runningJobsCount,
  reconcileReceipt,
}) {
  function isCurrentDelivery(work, { allowTurnStart = false, allowRevisionAdvance = false } = {}) {
    if (isStopped()) return false
    const current = coordDb.getWork(work.workId)
    if (!current) return false
    // The same keyed input can acquire its first turn during send, timeout or
    // the one deferred evidence read. A different existing turn never matches.
    const rechecking = work.pauseReason === 'delivery_probe_timeout'
    const sameTurn = current.activeTurn === work.activeTurn
      || ((allowTurnStart || rechecking) && work.activeDeliveryKey && work.activeTurn == null && Number.isInteger(current.activeTurn))
    // A newer revision can remain unread behind the same native input.
    // Only do this for keyed activation/holds, never for stale result reads.
    const sameRevision = current.revision === work.revision
      || (allowRevisionAdvance && work.activeDeliveryKey && current.revision > work.revision)
    return current.status === work.status && current.pauseReason === work.pauseReason && current.sessionId === work.sessionId
      && current.activeDeliveryKey === work.activeDeliveryKey && sameTurn
      && current.claimToken === work.claimToken && sameRevision
      && current.deliveryAttempt === work.deliveryAttempt && current.lastDeliveredSeq === work.lastDeliveredSeq
  }

  function bindActiveDelivery(work, sessionId) {
    const activeDelivery = work.meta?.activeDelivery && typeof work.meta.activeDelivery === 'object'
      && work.meta.activeDelivery.idempotencyKey === work.activeDeliveryKey
      ? work.meta.activeDelivery
      : undefined
    const nonConsumingDelivery = activeDelivery?.consumesInbox === false
    const exactSeq = nonConsumingDelivery ? null : (Number.isInteger(activeDelivery?.exactSeq) ? activeDelivery.exactSeq : null)
    const claimRecord = {
      workId: work.workId,
      claimToken: work.claimToken,
      claimedRevision: work.claimedRevision ?? work.revision,
      claimedInboxSeq: exactSeq !== null ? (work.lastConsumedSeq ?? 0) : (work.claimedInboxSeq ?? work.lastDeliveredSeq ?? 0),
      deliveryKey: work.activeDeliveryKey,
      throughSeq: nonConsumingDelivery || exactSeq !== null
        ? 0
        : (Number.isInteger(activeDelivery?.throughSeq) ? activeDelivery.throughSeq : (work.lastDeliveredSeq ?? work.claimedInboxSeq ?? 0)),
      exactSeq,
      ...(activeDelivery?.consumesInbox !== undefined ? { consumesInbox: activeDelivery.consumesInbox === true } : {}),
      logicalAddress: work.logicalAddress,
    }
    activeClaims.set(sessionId, claimRecord)
    activeWorkClaims.set(work.workId, sessionId)
    return claimRecord
  }

  function holdParkedDelivery(work, sessionId, { retryMessageId, code, nativeQueue = false } = {}) {
    if (work.status !== 'running') return
    const held = coordDb.pauseWork(work.workId, {
      status: 'needs_verification',
      reason: nativeQueue ? 'native_claim_returned' : 'delegate_delivery_unknown',
      detail: {
        sessionId, deliveryKey: work.activeDeliveryKey, code,
        ...(retryMessageId ? { recheckPending: true, retryMessageId } : {}),
      },
    })
    applyDeliveryEffects(held)
    if (held.paused && retryMessageId) scheduleRecheck(held.work)
  }

  function holdUnconfirmedWake(work, sessionId, claim) {
    if (activeClaims.get(sessionId) !== claim) return false
    activeClaims.delete(sessionId)
    if (activeWorkClaims.get(work.workId) === sessionId) activeWorkClaims.delete(work.workId)
    if (!isCurrentDelivery(work, { allowTurnStart: true, allowRevisionAdvance: true })) return false
    holdParkedDelivery(work, sessionId, { nativeQueue: true })
    return true
  }

  function reclaimForAdoption(work, wakeQueuedInput = false) {
    if (work.status !== 'needs_verification') return work
    const resumed = coordDb.resumeWork(work.workId, {
      resumeChain: false, reclaimDeliveryKey: work.activeDeliveryKey, reclaimTurn: work.activeTurn, wakeQueuedInput,
    })
    return resumed.resumed ? resumed.work : undefined
  }

  function queueWakeWasIssued(work) {
    return Boolean(work?.activeDeliveryKey && work.apiMeta?.issuedQueueWakeKey === work.activeDeliveryKey)
  }

  function needsNativeQueueHold(work, proof) {
    if (!work?.activeDeliveryKey || proof.consumed) return false
    // DSH restores an interrupted, unopened claim on attachment. Cold
    // observation sees an aborted turn until the inbox is restored.
    if (proof.status === 'aborted' && proof.messageId &&
        (proof.turnEndKind === 'interrupted' || proof.cancelCause === 'interrupted')) return true
    return queueWakeWasIssued(work) && ['queued', 'aborted', 'not_found'].includes(proof.status)
  }

  function claimQueuedWake(work) {
    return coordDb.transaction(() => {
      const adopted = reclaimForAdoption(work, true)
      if (!adopted) return
      // The native inbox can still look queued after the Host exits mid-wake.
      // Keep one key per work and commit it before touching that inbox.
      coordDb.updateApiMeta(work.workId, { issuedQueueWakeKey: work.activeDeliveryKey })
      return adopted
    })
  }

  function activateParkedWithDeadline(work, sessionId, proof) {
    let attempt = work
    return withDeadline(
      signal => activateParkedDelivery(work, sessionId, proof, signal, resumed => { attempt = resumed }),
      () => holdTimedOut(attempt, sessionId, { allowRevisionAdvance: true }),
    )
  }

  async function activateParkedDelivery(work, sessionId, proof, signal, onWake) {
    const key = work.activeDeliveryKey
    const expectedId = proof.messageId
    const current = (allowRevisionAdvance = true) => !signal.aborted
      && isCurrentDelivery(work, { allowRevisionAdvance }) && !activeWorkClaims.has(work.workId)
    const available = () => !activeClaims.has(sessionId)
      && !inputBlocked?.(sessionId) && !isTaskFinishing?.(sessionId)
    if (!current()) return
    if (!available() || !key || !expectedId) {
      holdParkedDelivery(work, sessionId)
      return
    }

    let resolved
    try {
      const agentsSvc = serviceOf(ctx, 'agents')
      const live = agentsSvc?.get?.(sessionId)
      resolved = live ? { agent: live } : await serviceOf(ctx, 'sessionController')?.resolveAgent?.(sessionId)
    } catch (error) {
      resolved = { error }
    }
    if (!current()) return
    const { agent, error } = resolved ?? {}
    if (!available() || agent?.session?.header?.id !== sessionId || agent !== serviceOf(ctx, 'agents')?.get?.(sessionId)) {
      // DSH resolution does not enqueue or wake. Only these resolution failures
      // justify one more attempt, and only after checking the original queue.
      const retryable = available() && ['gateway/internal', 'session/writer-held'].includes(error?.code)
        && work.apiMeta?.lastRecheckedDelivery !== key
      holdParkedDelivery(work, sessionId, { code: error?.code, retryMessageId: retryable ? expectedId : undefined })
      return
    }
    const matches = item => item?.id === expectedId && (item.source?.idempotencyKey === key || item.source?.rpcId === key)
    const parked = agent.inbox?.nextStep?.some(matches) || agent.inbox?.nextTurn?.some(matches)
    if (agent.status === 'running' && parked) {
      const adopted = reclaimForAdoption(work)
      if (adopted) bindActiveDelivery(adopted, sessionId)
      return
    }
    if (!parked || agent.status !== 'idle') {
      // The driver may have consumed the message during attachment. A stale
      // queue event alone cannot establish a live claim on an empty inbox.
      let receipt
      try {
        receipt = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: key }, { dshHome, signal })
      } catch (error) {
        if (current()) holdParkedDelivery(work, sessionId, { code: error?.code })
        return
      }
      if (!current()) return
      if (!available()) {
        holdParkedDelivery(work, sessionId)
        return
      }
      const running = receipt.status === 'running' && agent.status === 'running' && serviceOf(ctx, 'agents')?.get?.(sessionId) === agent
      const terminal = receipt.consumed && ['completed', 'failed'].includes(receipt.status)
      if (!running && !terminal && !hasUncertainTools(work, receipt)) {
        holdParkedDelivery(work, sessionId)
        return
      }
      if (!running && !current(false)) {
        holdParkedDelivery(work, sessionId)
        return
      }
      const result = coordDb.transaction(() => {
        if (!reclaimForAdoption(work)) return
        return reconcileReceipt({ workId: work.workId, deliveryStatus: receipt, autoSettle: true, resumePending: true })
      })
      if (result?.action === 'adopt_live') bindActiveDelivery(result.work, sessionId)
      if (result) applyDeliveryEffects(result)
      if (result?.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      if (result && work.status === 'needs_verification') {
        queueMicrotask(() => { kickSchedulerSafe() })
      }
      return
    }

    if (queueWakeWasIssued(coordDb.getWork(work.workId))
      || hasNativeActivity(sessionId, expectedId) || hasCanonicalWorkspaceConflict(work)) {
      holdParkedDelivery(work, sessionId, { nativeQueue: true })
      return
    }
    let adopted
    try {
      adopted = claimQueuedWake(work)
    } catch (error) {
      // The transaction rolled back before the native inbox was touched.
      // Hold this delivery without aborting recovery of unrelated sessions.
      warn('omnimux-bots: queued wake registration failed', error)
      if (current()) holdParkedDelivery(work, sessionId, { nativeQueue: true, code: error?.code })
      return
    }
    if (!adopted) return
    const claim = bindActiveDelivery(adopted, sessionId)
    onWake(adopted)
    // A failed wake may already have reached the native driver. Do not retry
    // it automatically or mistake a missing durability receipt for success.
    const woken = await wakeSingleQueuedInput(ctx, sessionId, key, expectedId).catch(() => false)
    if (!woken && !signal.aborted) holdUnconfirmedWake(adopted, sessionId, claim)
  }

  function hasUncertainTools(work, proof) {
    return work.kind === 'task' && work.originKind === 'bot' && proof.consumed
      && requiresToolVerification(proof, work.roomId == null)
  }

  async function resumeReturnedWork(work) {
    const { activeDeliveryKey: key, activeTurn, workId } = work
    const sessionId = work.pauseDetail?.sessionId ?? work.sessionId
    const unavailable = () => new BotError('unknown-delivery', 'The original queued delivery cannot be resumed safely.')
    if (!sessionId || (!key && !Number.isInteger(activeTurn)) || isStopped() || inputBlocked?.(sessionId)) throw unavailable()
    const agent = serviceOf(ctx, 'agents')?.get?.(sessionId) ?? (await serviceOf(ctx, 'sessionController')?.resolveAgent?.(sessionId))?.agent
    const proof = await queryDeliveryStatus(ctx, sessionId, key ? { idempotencyKey: key } : { turn: activeTurn }, { dshHome })
    if (!isCurrentDelivery(work) || !agent || agent !== serviceOf(ctx, 'agents')?.get?.(sessionId) || agent.status !== 'idle' ||
        inputBlocked?.(sessionId) || hasLiveActivity(sessionId, workId, proof.status === 'queued' ? proof.messageId : undefined) ||
        hasCanonicalWorkspaceConflict(work)) throw unavailable()
    const completed = hasUncertainTools(work, proof) || (proof.consumed && !proof.interruptedTools?.length
      && ['completed', 'max-tokens', 'error', 'blocked'].includes(proof.turnEndKind))
    if ((!key || proof.status !== 'queued') && !completed) throw unavailable()
    if (completed) {
      const result = coordDb.transaction(() => {
        if (!coordDb.resumeWork(workId, { resumeChain: false, reclaimDeliveryKey: key, reclaimTurn: activeTurn }).resumed) throw unavailable()
        return reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
      })
      if (result.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      kickSchedulerSafe()
      if (result.action === 'needs_verification') {
        return { resumed: false, resumedWorkIds: [], queuedWorkIds: [], work: result.work }
      }
      return { resumed: true, resumedWorkIds: [workId], queuedWorkIds: result.action === 'requeue' ? [workId] : [], work: result.work }
    }
    if (work.status !== 'needs_verification') throw unavailable()
    const adopted = claimQueuedWake(work)
    if (!adopted) throw unavailable()
    const claim = bindActiveDelivery(adopted, sessionId)
    const woken = await wakeSingleQueuedInput(ctx, sessionId, key, proof.messageId).catch(() => false)
    if (isStopped() || (!woken && holdUnconfirmedWake(adopted, sessionId, claim))) throw unavailable()
    return { resumed: true, resumedWorkIds: [workId], queuedWorkIds: [], work: coordDb.getWork(workId) }
  }

  function hasLiveActivity(sessionId, workId, expectedQueuedId) {
    if (activeWorkClaims.has(workId) || activeClaims.has(sessionId) || liveTurns.has(sessionId)) return true
    return hasNativeActivity(sessionId, expectedQueuedId)
  }

  function hasNativeActivity(sessionId, expectedQueuedId) {
    const agent = serviceOf(ctx, 'agents')?.get?.(sessionId)
    const pending = item => !expectedQueuedId || item?.id !== expectedQueuedId
    if (agent?.status === 'running' || agent?.inbox?.nextStep?.some(pending) || agent?.inbox?.nextTurn?.some(pending)
      || waitsForApproval?.(sessionId) === true || runningJobsCount(sessionId) > 0) return true
    const subagents = serviceOf(ctx, 'subagents')
    if (!agent || !subagents?.capacityOf) return false
    try {
      return subagents.capacityOf(agent)?.running > 0
    } catch {
      return true
    }
  }

  // An idle driver may have persisted turn/end without notifying the scheduler.
  // Check only the original delivery and never wait for disk on the dispatch pump.
  function checkMissedEnd(work, retry = false) {
    const { workId, sessionId, activeDeliveryKey: key } = work
    if (!sessionId || !key || key.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)) return
    const pending = checkingReceipts.get(workId)
    if (pending) {
      if (pending.timer === undefined) {
        pending.requested = true
        return
      }
      clearTimeout(pending.timer)
      checkingReceipts.delete(workId)
    }
    const claim = activeClaims.get(sessionId)
    const turn = liveTurns.get(sessionId)
    const agentsSvc = serviceOf(ctx, 'agents')
    const sessionsSvc = serviceOf(ctx, 'sessions')
    const agent = agentsSvc?.get?.(sessionId)
    const session = agent?.session ?? sessionsSvc?.get?.(sessionId)
    if (claim && (claim.delivering || claim.workId !== workId || claim.deliveryKey !== key || claim.claimToken !== work.claimToken)) return
    if (turn && (!claim || turn.info?.coordWorkId !== workId || turn.turn !== work.activeTurn
      || (turn.info.idempotencyKey ?? turn.info.rpcId) !== key)) return
    const detachedReply = work.hasReply && !claim && !turn
    const canCheck = () => isCurrentDelivery(work) && !recoveringSessions.has(sessionId)
      && activeClaims.get(sessionId) === claim && liveTurns.get(sessionId) === turn
      && activeWorkClaims.get(workId) === (claim ? sessionId : undefined)
      && agentsSvc?.get?.(sessionId) === agent && (!agent || agent.status === 'idle')
      && (agent?.session ?? sessionsSvc?.get?.(sessionId)) === session
      && !isTaskFinishing?.(sessionId) && !hasNativeActivity(sessionId)
      && (detachedReply || (!inputBlocked?.(sessionId)
        && (resolveLogicalSession?.(work.logicalAddress) || sessionId) === sessionId))
    if (!canCheck()) return
    const check = { requested: false }
    let retryAfterTimeout = false
    checkingReceipts.set(workId, check)
    void probe(sessionId, () => withDeadline(async signal => {
      if (!canCheck()) return
      // An answer or result may need the original queue/hold policy. Share
      // the same per-session slot and deadline with missing-end probes.
      if (detachedReply) return recoverRunningWithNewInput(work, signal, canCheck)
      const proof = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: key }, { dshHome, signal })
      if (signal.aborted || !canCheck() || !proof.consumed || proof.idempotencyKey !== key
        || (Number.isInteger(work.activeTurn) && proof.turn !== work.activeTurn)) return
      // Required dependencies still block settlement. A verified tool interruption
      // must hold this delivery even when the turn yielded for an open question.
      if (!hasUncertainTools(work, proof)) {
        if (!['completed', 'failed'].includes(proof.status)) return
        if ((proof.yielded && !work.hasReply) || coordDb.hasBlockingWaits(workId)) {
          // A question registered before turn/end can now transition to waiting.
          // Reconciliation preserves open waits and dispatches an early answer once.
          if (proof.status !== 'completed' || !coordDb.listWaits({ workId, kind: 'ask', status: 'open', limit: 1 }).length) return
        }
      }
      const result = reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
      if (claim) {
        activeClaims.delete(sessionId)
        activeWorkClaims.delete(workId)
        pendingDeliveryMeta.delete(key)
      }
      if (turn) {
        liveTurns.delete(sessionId)
        pendingFallbackNoteAcks.delete(sessionId)
        strippedEmptyTurns.delete(sessionId)
        fallbackYieldedSessions.delete(sessionId)
      }
      applyDeliveryEffects(result)
      if (result.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      return true
    }, () => {
      if (!canCheck()) return
      if (detachedReply) holdTimedOut(work, sessionId)
      else retryAfterTimeout = !retry
    })).catch(error => {
      warn('omnimux-bots: recovery of missing turn end failed', error)
    }).then(changed => {
      checkingReceipts.delete(workId)
      if (isStopped()) return
      if (changed) return kickScheduler()
      // The new idle driver can publish its only wakeup during the old read.
      // Coalesce concurrent requests into one fresh check with new ownership.
      const latest = coordDb.getWork(workId)
      if (latest?.status !== 'running') return
      if (check.requested || latest.revision !== work.revision || (!work.hasReply && coordDb.listRecoverableRunning({ workId })[0]?.hasReply)) {
        return kickScheduler({ workId })
      }
      if (retryAfterTimeout) {
        // The idle driver might never emit another event. Release the probe slot
        // now and give this exact delivery one more read after its writer drains.
        check.timer = setTimeout(() => {
          if (checkingReceipts.get(workId) !== check) return
          checkingReceipts.delete(workId)
          try {
            if (canCheck()) checkMissedEnd(work, true)
          } catch (error) {
            warn('omnimux-bots: retrying a missing turn end failed', error)
          }
        }, recoveryRetryMs)
        check.timer.unref?.()
        checkingReceipts.set(workId, check)
      }
    }).catch(error => warn('omnimux-bots: scheduling after receipt recovery failed', error))
  }

  async function recoverRunningWithNewInput(work, signal, canCheck) {
    if (isStopped()) return
    const sessionId = work.sessionId ?? resolveLogicalSession?.(work.logicalAddress)
    const routedSession = resolveLogicalSession?.(work.logicalAddress)
    const canRecover = () => !isStopped() && !isTaskFinishing?.(sessionId)
      && !hasLiveActivity(sessionId, work.workId)
      && (!routedSession || routedSession === sessionId || !hasLiveActivity(routedSession, work.workId))
    if (!sessionId || !canRecover()) return
    if (!work.activeDeliveryKey && !Number.isInteger(work.activeTurn)) {
      if (!inputBlocked?.(sessionId)) coordDb.recoverDetachedRunning(work)
      return
    }
    const followUpKey = work.activeDeliveryKey?.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)
    // Direct task follow-ups already have separate receipt recovery. Retain their original owner.
    if (followUpKey) return
    const query = work.activeDeliveryKey ? { idempotencyKey: work.activeDeliveryKey } : { turn: work.activeTurn }
    const isCurrent = () => !signal?.aborted && canRecover() && (canCheck ? canCheck() : isCurrentDelivery(work))
    let status
    try {
      status = await queryDeliveryStatus(ctx, sessionId, query, { dshHome, signal })
    } catch (error) {
      if (!isCurrent()) return
      applyDeliveryEffects(coordDb.pauseWork(work.workId, {
        status: 'needs_verification',
        reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
        detail: { sessionId, query, code: error?.code ?? null },
      }))
      return true
    }
    if (!isCurrent()) return
    if (needsNativeQueueHold(work, status)) {
      holdParkedDelivery(work, sessionId, { nativeQueue: true })
      return true
    }
    if ((status.status === 'queued' && !status.claimReturned) || status.status === 'running') return
    const interrupted = status.status === 'aborted' && ['interrupted', 'disposed'].includes(status.cancelCause)
    const hasProof = status.status !== 'not_found' && (status.status === 'aborted' ? interrupted : status.consumed === true)
    const verificationHold = inputBlocked?.(sessionId) || !hasProof
      ? { reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unverified', detail: { sessionId, query, status: status.status } }
      : undefined
    const reconciled = reconcileReceipt({
      workId: work.workId, deliveryStatus: status, autoSettle: true, resumePending: true, verificationHold,
    })
    applyDeliveryEffects(reconciled)
    if (reconciled.settled) emitWorkSettled({ outcome: reconciled.work?.status, ...reconciled })
    return reconciled.work?.status !== 'running'
  }

  // D2 Cold Crash Recovery on startup.
  async function adoptLiveWork({ reconcileTasks, recoverBinding } = {}) {
    if (isStopped()) return { skipped: true }

    // 1. Cancel orphan `approval` waits from before host restart.
    try {
      const liveApprovalIds = new Set(
        (approvalsView?.() ?? [])
          .filter(item => item?.answerable !== false && typeof item?.id === 'string')
          .map(item => item.id),
      )
      const openApprovalWaits = coordDb.listWaits({ kind: 'approval', status: 'open', limit: 500 })
      if (openApprovalWaits.length > 0) {
        coordDb.transaction(() => {
          for (const wait of openApprovalWaits) {
            const apprId = typeof wait.meta?.approvalId === 'string'
              ? wait.meta.approvalId
              : (typeof wait.targetId === 'string' && wait.targetId.startsWith('approval:')
                  ? wait.targetId.slice('approval:'.length)
                  : undefined)
            if (apprId !== undefined && liveApprovalIds.has(apprId)) continue
            coordDb.resolveWait({
              waitId: wait.waitId,
              status: 'cancelled',
              resolution: { reason: 'host_restarted' },
              wake: false,
            })
            const openReq = coordDb.listWaits({ workId: wait.workId, status: 'open', limit: 20 })
              .filter(item => item.required)
            if (openReq.length === 0) {
              const work = coordDb.getWork(wait.workId)
              if (work && (work.status === 'waiting' || work.status === 'idle')) {
                const unreadWaking = coordDb.listInbox(wait.workId, { unreadOnly: true, includeNotes: false, limit: 1 })
                if (unreadWaking.length > 0) {
                  coordDb.requeueInterruptedWork(wait.workId, { reason: 'orphan_approval_cleared' })
                }
              }
            }
          }
        })
      }
    } catch (error) {
      warn('omnimux-bots: cleaning orphan approval waits failed', error)
    }

    // 2. Ensure every Bot has its permanent foreground work bound to its latest session.
    const state = getState?.()
    for (const [id, bot] of Object.entries(state?.bots ?? {})) {
      if (!bot || typeof bot !== 'object') continue
      const botId = typeof bot.id === 'string' && bot.id !== '' ? bot.id : id
      const fgSession = chatOf?.(botId) ?? bot.sessionId ?? botId
      const { work } = coordDb.ensureForegroundWork({
        botId,
        workId: `fg:${botId}`,
        logicalAddress: foregroundAddress(botId),
        sessionId: fgSession,
        workspaceDir: canonicalDir(bot.workDir ?? teamDirOf?.()),
        privacyScoped: bot.private === true,
      })
      if (fgSession && work.sessionId !== fgSession && !work.activeDeliveryKey && !Number.isInteger(work.activeTurn)) {
        coordDb.rebindSession(work.workId, fgSession)
      }
    }

    // 3. Repair stale barriers before reconciling interrupted owners with their cold logs.
    coordDb.reconcileOrphanWaits()
    const liveTaskSessions = new Set()
    for (const agent of serviceOf(ctx, 'agents')?.list?.() ?? []) {
      if (agent?.status === 'running' && agent.id) liveTaskSessions.add(agent.id)
    }

    const bindings = coordDb.listWorks({ kind: 'task', activeOnly: true, limit: -1 })
      .filter(work => work.meta?.pendingSessionBind)
    const bySession = new Map()
    for (const work of [...bindings, ...coordDb.listInterruptedWorks()]) {
      if (work.kind === 'room_work' && work.originKind === 'group') continue
      const followUpKey = work.activeDeliveryKey?.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)
        ? work.activeDeliveryKey.slice(TASK_FOLLOW_UP_DELIVERY_PREFIX.length) : undefined
      const originalSession = followUpKey === undefined ? undefined : getState?.()?.operations?.[followUpKey]?.sessionId
      const sessionId = work.meta?.pendingSessionId ?? originalSession ?? work.sessionId ?? resolveLogicalSession?.(work.logicalAddress)
      const group = sessionId ?? work.workId
      if (!bySession.has(group)) bySession.set(group, [])
      bySession.get(group).push({ work, sessionId, followUpKey })
      if (sessionId) recoveringSessions.add(sessionId)
    }

    // Idle events and newly released write locks use the same two activation slots.
    const scheduled = new Map()
    const notifiedGroups = new Set()
    runtime.startupDispatch = () => {
      if (isStopped()) return Promise.resolve()
      for (const { workId } of coordDb.peekReady({ limit: -1 })) {
        if (scheduled.has(workId) || notifiedGroups.has(workId)) continue
        const running = activate(workId, () => dispatchStartupReady(workId, notifiedGroups))
          .finally(() => scheduled.delete(workId))
        scheduled.set(workId, running)
      }
      return Promise.all(scheduled.values())
    }
    try {
      const reads = Array.from(bySession, async ([key, items]) => {
        for (const item of items) {
          const { work, sessionId } = item
          const parked = await probe(key, async () => {
            const allowRevisionAdvance = !work.meta?.pendingSessionBind && (work.status === 'running' || Boolean(retryMessageId(work)))
            if (!isCurrentDelivery(work, { allowRevisionAdvance }) || activeWorkClaims.has(work.workId)) return
            if (requiresDeliveryProof(work.pauseReason)) {
              scheduleRecheck(work)
              return
            }
            if (work.meta?.pendingSessionBind) {
              if (!recoverBinding) return
              await withDeadline(signal => recoverBinding(work, { signal }), () => {
                if (isCurrentDelivery(work) && coordDb.getWork(work.workId).meta?.pendingSessionBind) {
                  applyDeliveryEffects(coordDb.pauseWork(work.workId, { status: 'needs_verification', reason: 'session_bind_unknown' }))
                }
              })
              return
            }
            return withDeadline(
              signal => reconcileInterrupted(item, signal),
              () => holdTimedOut(work, sessionId, { allowRevisionAdvance }),
            )
          })
          if (parked) {
            // Keep this session fenced while its original input waits for a driver slot.
            // The read slot is free and the wake has its own deadline once admitted.
            await activate(key, () => activateParkedWithDeadline(parked.work, sessionId, parked.deliveryStatus))
          }
        }
        recoveringSessions.delete(items[0].sessionId)
        // Do not occupy a probe slot while waiting on an unrelated driver.
        void runtime.startupDispatch?.().catch(error => warn('omnimux-bots: early activation failed', error))
      })
      await Promise.all([...reads, runtime.startupDispatch()])
      await Promise.all(scheduled.values())
      if (isStopped()) return { skipped: true }
      // Include newly admitted tasks before the retirement pass inspects idle drivers.
      for (const sessionId of activeClaims.keys()) liveTaskSessions.add(sessionId)
      await reconcileTasks?.(liveTaskSessions)
      if (isStopped()) return { skipped: true }
      await runtime.startupDispatch()
      return { skipped: false }
    } finally {
      runtime.startupDispatch = undefined
      recoveringSessions.clear()
    }
  }

  // A host implementation can ignore cancellation. Bound the caller's wait as
  // well, then fence each late write against both the signal and the delivery.
  async function withDeadline(run, onTimeout) {
    const controller = new AbortController()
    const { signal } = controller
    recoveryControllers.add(controller)
    const expired = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    const timer = setTimeout(() => controller.abort(), recoveryTimeoutMs)
    try {
      const result = await Promise.race([run(signal), expired])
      if (!signal.aborted) return result
      if (!isStopped()) onTimeout?.()
    } finally {
      clearTimeout(timer)
      recoveryControllers.delete(controller)
    }
  }

  async function dispatchStartupReady(workId, notifiedGroups) {
    if (isStopped()) return
    const work = coordDb.getWork(workId)
    if (work?.kind === 'room_work' && work.originKind === 'group') {
      notifiedGroups.add(workId)
      if (work.status === 'queued') onGroupWorkReady?.(work)
      return
    }
    const claim = coordDb.claimReady({
      workId, respectWorkspaceLock: true, recoveringSessions, excludeSessionIds: collectBusySessions(),
    })
    if (claim) return dispatchWithDeadline(claim)
  }

  function dispatchWithDeadline(claim) {
    if (!isCurrentDelivery(claim.work)) return 'stopped'
    let attempt
    return withDeadline(
      signal => dispatchClaimedWork(claim, { signal, onAttempt: work => { attempt = work } }),
      () => { if (attempt) holdTimedOut(attempt, attempt.sessionId) },
    )
  }

  function holdTimedOut(work, sessionId, { allowRevisionAdvance = false } = {}) {
    const claim = activeClaims.get(sessionId)
    const ownsAttempt = claim?.workId === work.workId && claim.deliveryKey === work.activeDeliveryKey
    // Starting the first native turn does not complete the outstanding flush.
    if (work.status !== 'running' || !isCurrentDelivery(work, { allowTurnStart: ownsAttempt, allowRevisionAdvance })) return
    if (ownsAttempt) {
      activeClaims.delete(sessionId)
      activeWorkClaims.delete(work.workId)
      pendingDeliveryMeta.delete(claim.deliveryKey)
    }
    const identity = work.activeDeliveryKey ?? work.activeTurn
    const held = coordDb.pauseWork(work.workId, {
      status: 'needs_verification', reason: 'delivery_probe_timeout',
      detail: { sessionId, recheckPending: identity != null && work.apiMeta?.lastRecheckedDelivery !== identity },
    })
    applyDeliveryEffects(held)
    scheduleRecheck(held.work)
  }

  function retryMessageId(work) {
    const id = work.pauseDetail?.retryMessageId
    return work.pauseReason === 'delegate_delivery_unknown' && typeof id === 'string' && id !== '' ? id : undefined
  }

  function scheduleRecheck(work) {
    if (!work.pauseDetail?.recheckPending || recoveryRetries.has(work.workId)) return
    if (work.pauseReason !== 'delivery_probe_timeout' && !retryMessageId(work)) return
    const sessionId = work.pauseDetail.sessionId
    const timer = setTimeout(() => {
      void probe(sessionId, () => {
        if (isCurrentDelivery(work, { allowRevisionAdvance: Boolean(retryMessageId(work)) })) {
          return withDeadline(signal => recheckOriginal(work, signal))
        }
      }).then(proof => {
        if (proof) return activate(sessionId, () => activateParkedWithDeadline(work, sessionId, proof))
      }).catch(error => warn('omnimux-bots: original delivery remains unverified', error))
        .finally(() => recoveryRetries.delete(work.workId))
    }, recoveryRetryMs)
    timer.unref?.()
    recoveryRetries.set(work.workId, timer)
  }

  async function recheckOriginal(work, signal) {
    const { workId, activeDeliveryKey: key, activeTurn, pauseDetail } = work
    const { sessionId } = pauseDetail
    // Consume the single retry before I/O. Reopening the Host cannot rearm it.
    coordDb.transaction(() => {
      coordDb.updateApiMeta(workId, { lastRecheckedDelivery: key ?? activeTurn })
      coordDb.pauseWork(workId, {
        status: 'needs_verification', reason: work.pauseReason, detail: { ...pauseDetail, recheckPending: false },
      })
    })
    const proof = await queryDeliveryStatus(ctx, sessionId, key ? { idempotencyKey: key } : { turn: activeTurn }, { dshHome, signal })
    // Timeouts and possibly accepted wakes only get a read. An explicit
    // pre-wake activation failure may retry the exact original queue item.
    const expectedId = retryMessageId(work)
    const allowRevisionAdvance = Boolean(expectedId && proof.status === 'queued')
    if (signal.aborted || !isCurrentDelivery(work, { allowRevisionAdvance }) || inputBlocked?.(sessionId) || activeClaims.has(sessionId)) return
    if (expectedId && key && proof.idempotencyKey === key && !queueWakeWasIssued(coordDb.getWork(workId))
      && proof.status === 'queued' && !proof.claimReturned && proof.messageId === expectedId) return proof
    const done = proof.consumed && ['completed', 'failed'].includes(proof.status) && !proof.interruptedTools?.length
    if (!done && proof.status !== 'running' && !hasUncertainTools(work, proof)) return
    const result = coordDb.transaction(() => {
      if (!coordDb.resumeWork(workId, { resumeChain: false, reclaimDeliveryKey: key, reclaimTurn: activeTurn }).resumed) return
      return reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
    })
    if (result?.action === 'adopt_live') bindActiveDelivery(result.work, sessionId)
    if (result?.settled) emitWorkSettled({ outcome: result.work.status, ...result })
    if (result) await kickScheduler()
  }

  async function reconcileInterrupted({ work, sessionId, followUpKey }, signal) {
    const canReconcile = (allowRevisionAdvance = false) => !signal.aborted
      && isCurrentDelivery(work, { allowRevisionAdvance }) && !activeWorkClaims.has(work.workId)
    if (!sessionId) {
      if (work.kind !== 'foreground') {
        const settled = coordDb.settleWork({
          workId: work.workId, outcome: 'failed', force: true,
          error: { code: 'coordination/session_missing', message: `Session for ${work.logicalAddress} is gone after restart` },
        })
        if (settled.settled) emitWorkSettled({ outcome: 'failed', ...settled })
      }
      return
    }
    const query = work.activeDeliveryKey
      ? { idempotencyKey: work.activeDeliveryKey }
      : (Number.isInteger(work.activeTurn) ? { turn: work.activeTurn } : undefined)
    if (!query) {
      if (hasLiveActivity(sessionId, work.workId)) return
      if (work.kind === 'task' && coordDb.listInbox(work.workId, { unreadOnly: true, includeNotes: false, limit: 1 }).length === 0) return
      coordDb.requeueInterruptedWork(work.workId, { reason: 'restart_no_delivery_key' })
      return
    }
    let deliveryStatus
    try {
      deliveryStatus = await queryDeliveryStatus(ctx, sessionId, query, { dshHome, signal })
    } catch (error) {
      if (canReconcile(true)) applyDeliveryEffects(coordDb.pauseWork(work.workId, {
        status: 'needs_verification', reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
        detail: { sessionId, query, code: error?.code ?? null, message: String(error?.message ?? error) },
      }))
      return
    }
    const unconfirmedWake = needsNativeQueueHold(coordDb.getWork(work.workId), deliveryStatus)
    const allowRevisionAdvance = deliveryStatus.status === 'queued' || unconfirmedWake
    if (!canReconcile(allowRevisionAdvance)) return
    const blocked = inputBlocked?.(sessionId) === true
    const followUpUnknown = followUpKey !== undefined
      && (deliveryStatus.status === 'not_found' || deliveryStatus.status === 'aborted'
        || (blocked && ['running', 'queued'].includes(deliveryStatus.status)))
    const receiptMissing = deliveryStatus.status === 'not_found'
      && (blocked || work.originKind === 'bot' || (await readSessionEvidence(ctx, sessionId, signal)).status !== 'ok')
    if (!canReconcile(allowRevisionAdvance)) return
    const reason = unconfirmedWake ? 'native_claim_returned' : followUpUnknown ? 'follow_up_delivery_unknown'
      : work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unverified'
    const verificationHold = unconfirmedWake || followUpUnknown || receiptMissing || (blocked && ['queued', 'running', 'aborted'].includes(deliveryStatus.status))
      ? { reason, detail: { sessionId, query } }
      : undefined
    const reconciled = reconcileReceipt({
      workId: work.workId, deliveryStatus, autoSettle: true, resumePending: true, verificationHold,
    })
    if (reconciled.action === 'adopt_live') {
      if (deliveryStatus.status === 'queued') return { work: reconciled.work, deliveryStatus }
      if (activeClaims.has(sessionId)) holdParkedDelivery(reconciled.work, sessionId)
      else bindActiveDelivery(reconciled.work, sessionId)
    } else if (reconciled.settled) {
      emitWorkSettled({ outcome: reconciled.work.status, ...reconciled })
    }
  }

  async function abortWorkExecution(workOrId, { reason = 'Stopped', by, cascadeChildren = false } = {}) {
    const workId = typeof workOrId === 'string' ? workOrId : (workOrId?.workId ?? workOrId?.id)
    let sessionId = typeof workOrId === 'object' ? (workOrId?.sessionId ?? workOrId?.toSession) : undefined
    let settledResult

    if (workId && !isStopped()) {
      const existing = coordDb.getWork(workId)
      if (existing) {
        if (existing.meta?.pendingSessionBind) sessionId = undefined
        else sessionId ??= resolveLogicalSession?.(existing.logicalAddress) ?? existing.sessionId
        settledResult = coordDb.stopWork(workId, { reason, by, cascadeChildren })
        if (settledResult.settled) {
          emitWorkSettled({ outcome: 'stopped', ...settledResult })
        }
        for (const childId of settledResult.stoppedChildren ?? []) {
          const childWork = coordDb.getWork(childId)
          emitWorkSettled({
            outcome: 'stopped', workId: childId, status: childWork?.status ?? 'stopped', work: childWork,
          })
        }
      }
    }

    const mappedSession = workId ? activeWorkClaims.get(workId) : undefined
    sessionId ??= mappedSession
    if (mappedSession) {
      activeWorkClaims.delete(workId)
      if (activeClaims.get(mappedSession)?.workId === workId) activeClaims.delete(mappedSession)
    }

    if (typeof sessionId === 'string' && sessionId !== '') {
      strippedEmptyTurns.delete(sessionId)
      const jobsSvc = serviceOf(ctx, 'jobs')
      if (typeof jobsSvc?.list === 'function' && typeof jobsSvc?.kill === 'function') {
        for (const job of jobsSvc.list(sessionId) ?? []) {
          try { jobsSvc.kill(job.id, sessionId, reason) } catch {}
        }
      }
      const agent = serviceOf(ctx, 'agents')?.get?.(sessionId)
        ?? (typeof serviceOf(ctx, 'sessionController')?.resolveAgent === 'function'
          ? (await serviceOf(ctx, 'sessionController').resolveAgent(sessionId).catch(() => undefined))?.agent
          : undefined)
      if (agent) {
        if (agent.status === 'running') {
          try { agent.cancel?.({ kind: 'hook', reason: 'omnimux-bots/stopped' }, { keepInbox: false }) } catch {}
        }
        for (const msg of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
          if (workId && (msg?.source?.coordWorkId === workId || msg?.source?.exchangeId === workId)) {
            agent.inbox?.remove?.(msg.id)
          }
        }
      }
    }

    for (const childId of settledResult?.stoppedChildren ?? []) {
      await abortWorkExecution(childId, { reason, by, cascadeChildren: false }).catch(() => {})
    }

    queueMicrotask(() => { kickSchedulerSafe() })
    return { stopped: Boolean(settledResult?.settled || sessionId), work: settledResult?.work }
  }

  async function sweepSilentWorks(now = Date.now()) {
    if (
      isStopped()
      || !Number.isFinite(silentCheckMs)
      || silentCheckMs <= 0
      || typeof onSilentWorkStalled !== 'function'
    ) {
      return []
    }
    const notified = []
    const runningWorks = coordDb.listWorks({ status: 'running', limit: 200 })
    for (const work of runningWorks) {
      if (isStopped()) break
      if (!work || (work.kind !== 'task' && work.originKind !== 'bot')) continue
      if (typeof work.sessionId !== 'string' || work.sessionId === '') continue
      if (waitsForApproval?.(work.sessionId) === true) continue
      const openWaits = coordDb.listWaits({ workId: work.workId, status: 'open', limit: 20 })
      if (openWaits.some(w => w.required !== false)) continue
      const activeJobs = typeof runningJobsOfSession === 'function'
        ? (runningJobsOfSession(work.sessionId) ?? 0)
        : runningJobsCount(work.sessionId)
      if (activeJobs > 0) continue

      const turnLastAt = liveTurns.get(work.sessionId)?.lastActivityAt ?? 0
      const localCli = typeof hasActiveLocalCliActivity === 'function'
        ? hasActiveLocalCliActivity(work.sessionId)
        : undefined
      const lastActivityAt = Math.max(
        Number(work.updatedAt ?? 0) || 0,
        turnLastAt,
        Number(localCli?.lastActivityAt ?? 0) || 0,
      )
      const silentMs = now - lastActivityAt
      if (silentMs < silentCheckMs) continue

      const rawStallKey = `${work.workId}:r${work.revision ?? 0}:${work.activeDeliveryKey ?? work.updatedAt ?? 0}`
      const stallKey = rawStallKey.length <= 200
        ? rawStallKey
        : `stall_${createHash('sha256').update(rawStallKey).digest('hex').slice(0, 32)}`
      if (getStallNotified?.()?.[stallKey] !== undefined || stallAlertInFlight.has(stallKey)) continue

      stallAlertInFlight.add(stallKey)
      try {
        if (typeof markStallNotified === 'function') {
          await markStallNotified(stallKey, now)
        }
        await onSilentWorkStalled({ work, silentMs, stallKey })
        notified.push({ workId: work.workId, stallKey, silentMs })
      } catch (err) {
        warn('omnimux-bots: silent work check-in failed', err)
      } finally {
        stallAlertInFlight.delete(stallKey)
      }
    }
    return notified
  }

  return {
    isCurrentDelivery,
    checkMissedEnd,
    recoverRunningWithNewInput,
    dispatchWithDeadline,
    adoptLiveWork,
    resumeReturnedWork,
    abortWorkExecution,
    sweepSilentWorks,
  }
}
