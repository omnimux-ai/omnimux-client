import {
  BOTS_SOURCE_KIND,
  createBotUserMessage,
  createTurnToolTracker,
  headOf,
  isContextOnlySource,
  isWakingMessage,
  serviceOf,
  textOf,
} from './delivery.js'
import {
  TERMINAL_WORK_STATUSES,
  TEXT_KEPT,
} from './scheduler-infra.js'

function formatBotModelTag(bot) {
  const model = bot?.appliedModel ?? bot?.model
  if (!model) return ''
  const effort = bot?.appliedEffort ?? bot?.effort
  return `model: ${model}${effort ? `, effort: ${effort}` : ''}`
}

export function createSchedulerEvents({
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
  kickSchedulerSafe = kickScheduler,
  runningJobsCount,
  onToolActivityChanged,
  warn,
}) {
  function buildResultMeta(work, outcome, bodyText, failure) {
    const bot = botOf?.(work.botId)
    const senderName = bot?.name ?? 'The other Bot'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    const parentWork = work.parentWorkId ? coordDb.getWork(work.parentWorkId) : undefined
    const grandAsker = parentWork && parentWork.kind !== 'foreground'
      ? botOf?.(coordDb.listCalls({ childWorkId: parentWork.workId, status: 'open', limit: 1 })[0]?.callerBotId)?.name
      : undefined
    const goesOn = grandAsker === undefined
      ? ''
      : ` | for the work ${grandAsker} asked you for; your answer goes to ${grandAsker} once everything you handed on is back`
    const modelTag = outcome === 'done' ? formatBotModelTag(bot) : ''
    const modelPart = modelTag ? ` | ${modelTag}` : ''
    const stopCause = outcome === 'stopped'
      ? (failure?.cancelCause ?? work.apiMeta?.cancelCause ?? work.resultMeta?.cancelCause)
      : undefined
    let renderedText
    if (outcome === 'done') {
      const header = `[Work${tag} completed by ${senderName} | closed${modelPart}${goesOn}; reply [PASS] if nothing needs to be told to the user]`
      renderedText = typeof bodyText === 'string' && bodyText !== '' ? `${header}\n${bodyText}` : header
    } else if (outcome === 'failed') {
      const errDetail = failure?.code
        ? ` (${failure.code}${failure.message ? `: ${failure.message}` : ''})`
        : ''
      renderedText = `[Work${tag} failed | ${senderName}]\n${senderName} could not complete this work${errDetail}.`
    } else if (stopCause === 'user') {
      renderedText = `[Work${tag} stopped by user | ${senderName}]\nThe user stopped this work before it finished. Do not restart or re-delegate it unless the user asks.`
    } else {
      renderedText = `[Work${tag} stopped | ${senderName}]\n${senderName} was stopped before this work finished.`
    }
    return {
      role: 'reply',
      replyTo: work.workId,
      ...(work.workRef ? { workRef: work.workRef } : {}),
      senderName,
      renderedText,
      source: {
        replyTo: work.workId,
        ...(work.workRef ? { workRef: work.workRef } : {}),
        senderName,
      },
    }
  }

  function prepareAnswer(work, text) {
    const senderName = botOf?.(work.botId)?.name ?? 'The other Bot'
    const fullText = answerText?.(work.workId, text, senderName) ?? text
    const parent = work.parentWorkId ? coordDb.getWork(work.parentWorkId) : undefined
    const resultRef = parent && parent.kind !== 'foreground' ? keepResultFile?.(work.workId, fullText) : undefined
    if (fullText.length > TEXT_KEPT) coordDb.updateApiMeta(work.workId, { resultLength: fullText.length })
    return { summary: headOf(fullText, TEXT_KEPT), resultRef, resultMeta: buildResultMeta(work, 'done', fullText) }
  }

  function reconcileReceipt(options) {
    return coordDb.reconcileDeliveryStatus({
      ...options,
      prepareResult(work, text, outcome, error) {
        if (work.kind !== 'task' || work.originKind !== 'bot') return
        if (outcome === 'failed') return { resultMeta: buildResultMeta(work, outcome, '', error) }
        return prepareAnswer(work, text)
      },
    })
  }

  function markStrippedEmptyTurn(sessionId, turn) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    const entry = liveTurns.get(sessionId)
    const effectiveTurn = Number.isInteger(turn) ? turn : entry?.turn
    if (strippedEmptyTurns.size >= 200) {
      strippedEmptyTurns.delete(strippedEmptyTurns.keys().next().value)
    }
    strippedEmptyTurns.set(sessionId, { turn: effectiveTurn, at: Date.now() })
    if (entry && (effectiveTurn === undefined || entry.turn === undefined || entry.turn === effectiveTurn)) {
      entry.strippedEmpty = true
    }
  }

  function handleSessionEvent(session, event) {
    if (!session || !event) return
    const sessionId = session.id ?? session.header?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    const existingTurn = liveTurns.get(sessionId)
    if (existingTurn && event.type !== 'turn/end') {
      existingTurn.lastActivityAt = Date.now()
    }

    if (event.type === 'turn/start') {
      fallbackYieldedSessions.delete(sessionId)
      const turnNum = event.data?.turn
      const existing = liveTurns.get(sessionId)
      const strippedMark = strippedEmptyTurns.get(sessionId)
      if (strippedMark && Number.isInteger(turnNum) && Number.isInteger(strippedMark.turn) && strippedMark.turn !== turnNum) {
        strippedEmptyTurns.delete(sessionId)
      }
      liveTurns.set(sessionId, {
        turn: turnNum,
        since: existing?.since ?? Date.now(),
        lastActivityAt: Date.now(),
        texts: [],
        steps: 0,
        tools: createTurnToolTracker(),
        info: existing?.info,
        strippedEmpty: false,
      })
      if (!isStopped()) {
        const active = activeClaims.get(sessionId)
        if (active && Number.isInteger(turnNum)) {
          try { coordDb.recordActiveTurn(active.workId, turnNum, { claimToken: active.claimToken }) } catch {}
        }
      }
      return
    }

    if (event.type === 'step/start') {
      strippedEmptyTurns.delete(sessionId)
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry) {
        turnEntry.steps = (turnEntry.steps ?? 0) + 1
        turnEntry.strippedEmpty = false
      }
      return
    }

    if (event.type?.startsWith('tool/')) {
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry) {
        const prevTool = turnEntry.tools.activeTool?.()?.name
        turnEntry.tools.observe(event)
        const nextTool = turnEntry.tools.activeTool?.()?.name
        if (prevTool !== nextTool && (activeClaims.has(sessionId) || turnEntry.info?.taskId !== undefined)) {
          onToolActivityChanged?.(sessionId)
        }
      }
      return
    }

    if (event.type === 'user/message') {
      const rawSrc = event.data?.source
      const fallbackMeta = rawSrc?.rpcId ? pendingDeliveryMeta.get(rawSrc.rpcId) : undefined
      const src = fallbackMeta
        ? { ...fallbackMeta, ...rawSrc, kind: fallbackMeta.kind ?? rawSrc?.kind }
        : rawSrc
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry && src) {
        if (!turnEntry.info || (isContextOnlySource(turnEntry.info) && !isContextOnlySource(src))) {
          turnEntry.info = src
        }
      }
      if (!isStopped()) {
        const currentTurn = turnEntry?.turn
        if (src?.coordWorkId && Number.isInteger(src.coordNoteSeq)) {
          try { coordDb.ackInboxSeq(src.coordWorkId, src.coordNoteSeq, { turn: currentTurn }) } catch (err) {
            ctx?.logger?.warn?.('omnimux-bots: failed to ack coordNoteSeq', err)
          }
        }
        if (src?.coordWorkId && Number.isInteger(src.coordExactSeq)) {
          try { coordDb.ackInboxSeq(src.coordWorkId, src.coordExactSeq, { turn: currentTurn }) } catch (err) {
            ctx?.logger?.warn?.('omnimux-bots: failed to ack coordExactSeq', err)
          }
        }
        if (src?.coordWorkId && Array.isArray(src.coordDeliveredSeqs)) {
          for (const seq of src.coordDeliveredSeqs) {
            if (Number.isInteger(seq)) {
              try { coordDb.ackInboxSeq(src.coordWorkId, seq, { turn: currentTurn }) } catch (err) {
                ctx?.logger?.warn?.('omnimux-bots: failed to ack delivered seq', err)
              }
            }
          }
        } else if (src?.coordWorkId && Number.isInteger(src.coordThroughSeq) && src.coordThroughSeq > 0) {
          try { coordDb.ackInbox(src.coordWorkId, src.coordThroughSeq, { turn: currentTurn, includeNotes: false }) } catch (err) {
            ctx?.logger?.warn?.('omnimux-bots: failed to ack coordThroughSeq', err)
          }
        }
      }
      const pendingAck = pendingFallbackNoteAcks.get(sessionId)
      if (pendingAck && src?.coordNoteSeq !== undefined && Array.isArray(pendingAck.entries)) {
        const remaining = pendingAck.entries.filter(e => !(e.workId === src.coordWorkId && e.seq === src.coordNoteSeq))
        if (remaining.length === 0) pendingFallbackNoteAcks.delete(sessionId)
        else pendingAck.entries = remaining
      }
      return
    }

    if (event.type === 'assistant/message') {
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry) {
        const txt = textOf(event.data?.message?.content).trim()
        if (txt !== '') turnEntry.texts.push(txt)
      }
      return
    }

    if (event.type === 'turn/end') {
      const turnEntry = liveTurns.get(sessionId)
      const eventTurn = event.data?.turn
      const currentSession = serviceOf(ctx, 'sessions')?.get?.(sessionId)
      if (currentSession && currentSession !== session) return
      // Receipt recovery can already have dispatched a newer revision. Do
      // not remove its claim, tool state or deferred acknowledgements.
      if (Number.isInteger(eventTurn)) {
        if (Number.isInteger(turnEntry?.turn) && eventTurn !== turnEntry.turn) return
        const claim = activeClaims.get(sessionId)
        if (!turnEntry && claim?.deliveryKey && !isStopped()) {
          const claimed = coordDb.getWork(claim.workId)
          if (claimed?.originKind === 'bot' && claimed.kind === 'task' && claimed.activeTurn !== eventTurn) return
        }
      }
      const hadLiveTool = Boolean(turnEntry?.tools?.activeTool?.())
      const shouldNotifyToolClear = hadLiveTool && (activeClaims.has(sessionId) || turnEntry?.info?.taskId !== undefined)
      liveTurns.delete(sessionId)
      if (shouldNotifyToolClear) onToolActivityChanged?.(sessionId)
      const fallbackYield = fallbackYieldedSessions.get(sessionId)
      if (fallbackYield !== undefined) fallbackYieldedSessions.delete(sessionId)
      pendingFallbackNoteAcks.delete(sessionId)
      const strippedMark = strippedEmptyTurns.get(sessionId)
      if (strippedMark !== undefined) strippedEmptyTurns.delete(sessionId)

      if (isStopped()) return

      const reason = event.data?.reason
      if (reason?.kind === 'aborted' && reason?.reason?.kind === 'disposed') return

      let active = activeClaims.get(sessionId)
      if (!active && turnEntry?.info?.coordWorkId) {
        const dbWork = coordDb.getWork(turnEntry.info.coordWorkId)
        if (dbWork && dbWork.kind !== 'foreground' && dbWork.kind !== 'room_work' && !TERMINAL_WORK_STATUSES.has(dbWork.status)) {
          active = {
            workId: dbWork.workId,
            claimToken: dbWork.claimToken,
            claimedRevision: dbWork.claimedRevision ?? dbWork.revision,
            claimedInboxSeq: dbWork.claimedInboxSeq ?? dbWork.lastDeliveredSeq ?? 0,
            deliveryKey: dbWork.activeDeliveryKey,
            throughSeq: turnEntry.info.coordThroughSeq ?? dbWork.lastDeliveredSeq ?? 0,
            logicalAddress: dbWork.logicalAddress,
            forceSettle: true,
          }
        }
      }
      if (!active) {
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      const matchesStrippedTurn = strippedMark !== undefined && (
        strippedMark.turn === undefined
        || (turnEntry?.turn ?? eventTurn) === undefined
        || strippedMark.turn === (turnEntry?.turn ?? eventTurn)
      )
      const isStrippedEmptyTurn = Boolean(
        (matchesStrippedTurn || turnEntry?.strippedEmpty === true)
        && (turnEntry?.steps ?? 0) === 0
        && (turnEntry?.texts?.length ?? 0) === 0
        && (turnEntry?.tools.count ?? 0) === 0,
      )
      const ranForActive = Boolean(
        turnEntry?.info?.coordWorkId === active.workId
        || (active.deliveryKey && turnEntry?.info?.idempotencyKey === active.deliveryKey)
        || (turnEntry?.info === undefined && ((turnEntry?.texts?.length ?? 0) > 0 || (turnEntry?.tools.count ?? 0) > 0)),
      )
      const liveAgent = serviceOf(ctx, 'agents')?.get?.(sessionId)
      const activeMsgPendingInInbox = Boolean(
        liveAgent?.inbox && (
          (liveAgent.inbox.nextStep ?? []).some(m =>
            (active.deliveryKey && (m?.source?.idempotencyKey === active.deliveryKey || m?.source?.rpcId === active.deliveryKey))
            || m?.source?.coordWorkId === active.workId)
          || (liveAgent.inbox.nextTurn ?? []).some(m =>
            (active.deliveryKey && (m?.source?.idempotencyKey === active.deliveryKey || m?.source?.rpcId === active.deliveryKey))
            || m?.source?.coordWorkId === active.workId)
        ),
      )

      const work = coordDb.getWork(active.workId)
      const isYielded = fallbackYield !== undefined || reason?.kind === 'yielded'
      if (
        !active.forceSettle
        && !isYielded
        && work
        && work.kind !== 'foreground'
        && !TERMINAL_WORK_STATUSES.has(work.status)
        && reason?.kind !== 'error'
        && reason?.kind !== 'blocked'
        && reason?.kind !== 'aborted'
        && !ranForActive
        && (isStrippedEmptyTurn || active.delivering === true || activeMsgPendingInInbox)
      ) {
        // Turn ended without running this work's own prompt (e.g. a stripped empty step===1
        // user-handoff turn while #W1 is still queued in agent.inbox or delivery is in-flight).
        // Preserve activeClaims / pendingDeliveryMeta so Turn 2 executes and settles it.
        return
      }

      activeClaims.delete(sessionId)
      if (activeWorkClaims.get(active.workId) === sessionId) activeWorkClaims.delete(active.workId)
      if (active.deliveryKey) pendingDeliveryMeta.delete(active.deliveryKey)

      if (!work || TERMINAL_WORK_STATUSES.has(work.status)) return

      const ackDeliveredForActive = (turn) => {
        if (Number.isInteger(active.exactSeq)) {
          try { coordDb.ackInboxSeq(active.workId, active.exactSeq, Number.isInteger(turn) ? { turn } : undefined) } catch (err) {
            ctx?.logger?.warn?.('omnimux-bots: failed to ack exactSeq during yield', err)
          }
          return undefined
        }
        if (!Array.isArray(active.deliveredSeqs)) return active.throughSeq
        const hasUnreadInterleavedNote = coordDb.listInbox(active.workId, { unreadOnly: true, includeNotes: true })
          .some(m => m.kind === 'note' && m.seq <= (active.throughSeq ?? 0))
        if (!hasUnreadInterleavedNote) return active.throughSeq
        for (const seq of active.deliveredSeqs) {
          if (Number.isInteger(seq)) {
            try { coordDb.ackInboxSeq(active.workId, seq) } catch (err) {
              ctx?.logger?.warn?.('omnimux-bots: failed to ack seq during yield', err)
            }
          }
        }
        return undefined
      }

      const steerTok = steeringInterrupts?.get(sessionId)
      const isSteeringTurnInterrupt = reason?.kind === 'aborted'
        && !isTaskFinishing?.(sessionId)
        && (
          (steerTok && (!steerTok.workId || steerTok.workId === active.workId))
          || reason?.reason?.reason === 'omnimux-bots/turn-interrupt'
        )
      if (isSteeringTurnInterrupt) {
        if (steerTok) steerTok.consumed = true
        if (active.claimToken) {
          coordDb.yieldWork({
            workId: active.workId,
            claimToken: active.claimToken,
            nextStatus: undefined,
            expectedRevision: active.claimedRevision,
            expectedInboxSeq: active.claimedInboxSeq,
            ackThroughSeq: ranForActive ? ackDeliveredForActive(turnEntry?.turn) : undefined,
            releaseOnConflict: true,
          })
        }
        queueMicrotask(() => { kickSchedulerSafe({ workId: active.workId }) })
        return
      }

      // DSH 0.3 can put the claimed input back before publishing turn/end.
      // A failure of that attempt does not terminate the still-queued job.
      if (activeMsgPendingInInbox && !ranForActive && work.kind !== 'foreground' && work.status !== 'stopping' &&
          ['error', 'blocked', 'aborted'].includes(reason?.kind)) {
        if (reason?.kind === 'aborted' && isTaskFinishing?.(sessionId)) return
        applyDeliveryEffects(coordDb.pauseWork(work.workId, {
          status: 'needs_verification', reason: 'native_claim_returned',
          detail: { sessionId, deliveryKey: active.deliveryKey },
        }))
        return
      }

      const failed = reason?.kind === 'error' || reason?.kind === 'blocked'
      const failure = failed ? reason.error ?? { code: 'turn/failed', message: 'Turn failed' } : undefined
      const key = active.deliveryKey
      const delegated = work.kind === 'task' && work.originKind === 'bot' && work.status === 'running'
        && key && key === work.activeDeliveryKey && turnEntry?.info?.coordWorkId === work.workId
        && (turnEntry.info.idempotencyKey ?? turnEntry.info.rpcId) === key
      const interruptedTools = delegated ? turnEntry.tools.interrupted() : []
      if (delegated && (failed || (interruptedTools.length && reason?.kind !== 'aborted'))) {
        // A yield can requeue a revision. Check unknown tool effects before releasing the claim.
        // Use the same verification policy for a live event and a recovered receipt.
        const res = reconcileReceipt({
          workId: work.workId, autoSettle: true, resumePending: true,
          deliveryStatus: {
            status: failed ? 'failed' : 'completed', consumed: true, idempotencyKey: key,
            turn: turnEntry.turn, error: failure, toolCalls: turnEntry.tools.count, interruptedTools,
          },
        })
        applyDeliveryEffects(res)
        if (res.settled) emitWorkSettled({ outcome: res.work.status, ...res })
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      // If a turn failed or aborted BEFORE `user/message` was logged (`!ranForActive`),
      // retire the unconsumed pending delivery via `reconcileReceipt` so unread inbox rows
      // are never marked read and can be re-dispatched with a fresh delivery key.
      // Only foreground re-queues on `!activeMsgPendingInInbox` aborts; delegated tasks
      // settle `'stopped'` unless their input was returned to inbox.
      if (!ranForActive && !active.forceSettle && (failed || reason?.kind === 'aborted')
        && (work.kind === 'foreground' || (failed && work.kind === 'task' && work.originKind === 'bot'))) {
        if (reason?.kind === 'aborted' && isTaskFinishing?.(sessionId)) return
        const res = reconcileReceipt({
          workId: work.workId,
          autoSettle: work.kind !== 'foreground',
          resumePending: true,
          deliveryStatus: {
            status: failed ? 'failed' : 'aborted',
            consumed: false,
            ...(key ? { idempotencyKey: key } : {}),
            ...(failure !== undefined ? { error: failure } : {}),
          },
        })
        applyDeliveryEffects(res)
        if (res.settled) emitWorkSettled({ outcome: res.work.status, ...res })
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      if (isYielded || work.kind === 'foreground') {
        const ackBound = ranForActive ? ackDeliveredForActive(turnEntry?.turn) : undefined
        if (active.claimToken) {
          coordDb.yieldWork({
            workId: active.workId,
            claimToken: active.claimToken,
            nextStatus: isYielded ? 'waiting' : 'idle',
            expectedRevision: active.claimedRevision,
            expectedInboxSeq: active.claimedInboxSeq,
            ackThroughSeq: ackBound,
          })
        } else {
          if (isYielded && work.kind !== 'foreground') {
            try {
              coordDb.parkWaiting(active.workId)
            } catch (parkError) {
              warn?.('omnimux-bots: failed to park waiting work %s during fallback yield (%s)', active.workId, parkError?.message ?? parkError)
            }
          }
        }
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      if (failed) {
        const res = coordDb.settleWork({
          workId: active.workId,
          outcome: 'failed',
          force: true,
          error: failure,
          resultMeta: buildResultMeta(work, 'failed', '', failure),
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      if (reason?.kind === 'aborted') {
        if (isTaskFinishing?.(sessionId)) return
        const res = coordDb.settleWork({
          workId: active.workId,
          outcome: 'stopped',
          force: true,
          error: { code: 'turn/aborted', message: String(reason?.reason?.reason ?? reason?.reason?.kind ?? 'Turn aborted') },
          resultMeta: buildResultMeta(work, 'stopped', ''),
        })
        if (res.settled) emitWorkSettled({ outcome: 'stopped', ...res })
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      const openReqWaits = coordDb.listWaits({ workId: active.workId, status: 'open' }).filter(w => w.required)
      const hasJobs = runningJobsCount(sessionId) > 0
      const hasApproval = waitsForApproval?.(sessionId) === true
      if (openReqWaits.length > 0 || hasJobs || hasApproval) {
        const ackBound = ranForActive ? ackDeliveredForActive(turnEntry?.turn) : undefined
        if (active.claimToken) {
          coordDb.yieldWork({
            workId: active.workId,
            claimToken: active.claimToken,
            nextStatus: 'waiting',
            expectedRevision: active.claimedRevision,
            expectedInboxSeq: active.claimedInboxSeq,
            ackThroughSeq: ackBound,
          })
        } else {
          if (ranForActive) ackDeliveredForActive(turnEntry?.turn)
          try { coordDb.parkWaiting(active.workId) } catch (err) {
            ctx?.logger?.warn?.('omnimux-bots: failed to park waiting work', err)
          }
        }
        queueMicrotask(() => { kickSchedulerSafe() })
        return
      }

      // If this work is owned by a standalone background task (originKind === 'task' / 'fg-handoff' / 'api'),
      // bot-tasks.js handles full report persistence & task settlement on turn/end if not settled here.
      if (work.kind === 'task' && work.originKind === 'task') {
        return
      }

      const rawText = (turnEntry?.texts ?? []).join('\n\n').trim()
      const res = coordDb.settleWork({
        workId: active.workId,
        outcome: 'done',
        ...(active.forceSettle ? { force: true } : {
          claimToken: active.claimToken,
          expectedRevision: active.claimedRevision,
          expectedInboxSeq: active.claimedInboxSeq,
        }),
        ackThroughSeq: ackDeliveredForActive(turnEntry?.turn),
        summary: rawText,
        prepareResult: prepareAnswer,
      })
      if (res.settled) emitWorkSettled({ outcome: 'done', ...res })
      queueMicrotask(() => { kickSchedulerSafe() })
    }
  }

  // D1 + D4 pre-step hook (runs AFTER index.js inputBlocked check!).
  const offPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent, step = 1, messages, signal }, next) => {
      const id = agent?.id ?? agent?.session?.id
      if (id !== undefined && inputBlocked?.(id)) {
        return { kind: 'reject' }
      }
      if (id !== undefined && step > 1 && fallbackYieldedSessions.has(id)) {
        return { kind: 'enter', messages: [] }
      }
      const decision = await next()
      if (decision?.kind === 'reject' || signal?.aborted || !Array.isArray(decision?.messages)) {
        return decision
      }
      if (step !== 1 || id === undefined) return decision
      const hasWakingDecision = decision.messages.some(isWakingMessage)
      const hasWakingRaw = !Array.isArray(messages) || messages.some(isWakingMessage)
      if (!hasWakingDecision || !hasWakingRaw) return decision

      if (!coordDb || coordDb.isClosed?.()) return decision

      const noteWorks = []
      const seenWorkIds = new Set()
      const addNoteWork = (w) => {
        if (w && !seenWorkIds.has(w.workId)) {
          seenWorkIds.add(w.workId)
          noteWorks.push(w)
        }
      }
      const state = getState?.()
      for (const b of Object.values(state?.bots ?? {})) {
        if (b?.sessionId === id) {
          addNoteWork(coordDb.getForegroundWork(b.id))
          break
        }
      }
      addNoteWork(coordDb.getWorkBySessionId(id))
      if (noteWorks.length === 0) return decision

      const unreadNotes = []
      for (const w of noteWorks) {
        for (const m of coordDb.listInbox(w.workId, { unreadOnly: true, includeNotes: true })) {
          if (m.kind === 'note') unreadNotes.push({ workId: w.workId, note: m })
        }
      }
      if (unreadNotes.length === 0) return decision

      const alreadyKeys = new Set(
        decision.messages.map(m => m?.source?.idempotencyKey ?? m?.source?.exchangeId).filter(Boolean),
      )
      const toPrepend = []
      const attachedEntries = []
      for (const { workId: noteWorkId, note } of unreadNotes) {
        const key = note.dshIdempotencyKey ?? note.dedupKey ?? `coord-note:${noteWorkId}:${note.seq}`
        if (alreadyKeys.has(key)) continue
        alreadyKeys.add(key)
        const text = note.payload?.renderedText ?? note.bodyPreview ?? ''
        if (text === '') continue
        toPrepend.push(createBotUserMessage({
          text,
          source: {
            kind: BOTS_SOURCE_KIND,
            form: 'relay',
            role: 'note',
            silent: true,
            idempotencyKey: key,
            coordWorkId: noteWorkId,
            coordNoteSeq: note.seq,
            ...(note.senderBotId ? { senderSessionId: note.senderBotId } : {}),
          },
        }))
        attachedEntries.push({ workId: noteWorkId, seq: note.seq })
      }
      if (toPrepend.length === 0) return decision
      pendingFallbackNoteAcks.set(id, { entries: attachedEntries })
      return {
        ...decision,
        messages: [...toPrepend, ...decision.messages],
      }
    })
    : () => {}

  const offSessionEventRaw = typeof ctx.on === 'function'
    ? ctx.on('session/event', (session, event) => {
      handleSessionEvent(session, event)
    })
    : () => {}

  // Retire uncommitted pending non-room Bot deliveries when an inbox item is discarded
  // before `user/message` / turn execution, so works never remain wedged in `running`.
  const offDiscarded = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/discarded', ({ agent, message } = {}) => {
      if (isStopped()) return
      const src = message?.source
      if (src?.kind !== BOTS_SOURCE_KIND || typeof src.roomId === 'string') return
      const discardSid = agent?.id ?? agent?.session?.id
      const msgKey = src.idempotencyKey ?? src.rpcId
      if (typeof discardSid !== 'string' || discardSid === '' || !src.coordWorkId || !msgKey) return
      if (isTaskFinishing?.(discardSid)) return
      if (activeClaims.get(discardSid)?.delivering === true) return
      queueMicrotask(() => {
        if (isStopped() || !coordDb || coordDb.isClosed?.()) return
        const liveAgent = serviceOf(ctx, 'agents')?.get?.(discardSid)
        const stillInInbox = Boolean(
          liveAgent?.inbox && (
            (liveAgent.inbox.nextStep ?? []).some(m => m?.id === message.id || m?.source?.idempotencyKey === msgKey || m?.source?.rpcId === msgKey)
            || (liveAgent.inbox.nextTurn ?? []).some(m => m?.id === message.id || m?.source?.idempotencyKey === msgKey || m?.source?.rpcId === msgKey)
          ),
        )
        if (stillInInbox) return
        const work = coordDb.getWork(src.coordWorkId)
        if (!work || TERMINAL_WORK_STATUSES.has(work.status)) return
        if (work.kind === 'room_work' && work.originKind === 'group') return
        if (work.sessionId !== discardSid || work.activeDeliveryKey !== msgKey || work.activeTurn != null) return
        const claim = activeClaims.get(discardSid)
        if (claim && claim.workId === work.workId && claim.deliveryKey === msgKey) {
          activeClaims.delete(discardSid)
          if (activeWorkClaims.get(work.workId) === discardSid) activeWorkClaims.delete(work.workId)
        }
        pendingDeliveryMeta.delete(msgKey)
        const res = reconcileReceipt({
          workId: work.workId,
          deliveryStatus: { status: 'aborted', consumed: false, idempotencyKey: msgKey },
          autoSettle: work.kind !== 'foreground',
          resumePending: true,
        })
        applyDeliveryEffects(res)
        if (res.settled) emitWorkSettled({ outcome: res.work.status, ...res })
        kickSchedulerSafe()
      })
    })
    : () => {}

  const offSessionEvent = () => {
    offSessionEventRaw()
    offDiscarded()
  }

  // DSH emits session/event turn/end inside AgentLoop.turn() before kick() transitions
  // agent.status to 'idle', so microtask kicks from turn/end can still observe
  // liveAgent.status === 'running'. Re-kick once agent/status publishes 'idle'.
  const offAgentStatus = typeof ctx.on === 'function'
    ? ctx.on('agent/status', ({ agent, status } = {}) => {
      if (status !== 'idle' || isStopped()) return
      const sid = agent?.id ?? agent?.session?.id
      if (sid) {
        queueMicrotask(() => { kickSchedulerSafe() })
      }
    })
    : () => {}

  return {
    reconcileReceipt,
    markStrippedEmptyTurn,
    handleSessionEvent,
    offPreStep,
    offSessionEvent,
    offAgentStatus,
  }
}
