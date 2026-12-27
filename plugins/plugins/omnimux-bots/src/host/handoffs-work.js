import { randomUUID } from 'node:crypto'
import { CoordinationError, requiresDeliveryProof } from '../vendor/coordination-db.js'
import { fenceQuotedText } from '../vendor/quoted-text-fence.js'
import { foregroundAddress, roomMemberAddress, taskAddress } from '../vendor/threads.js'
import { detectSupersededRevisionWarning, headOf, listWorkInbox } from './delivery.js'
import { TERMINAL_STATUSES, TEXT_KEPT } from './handoffs-receipts.js'
import { canonicalDir } from './scheduler.js'
import { inferCancelCause, normalizeCancelCause } from '../protocol.js'
import { BotError } from './state.js'
import { workspaceDirectoryOf } from './sessions.js'

export function projectWorkCancelCause(work, db) {
  if (!work) return undefined
  const explicit = normalizeCancelCause(work.apiMeta?.cancelCause)
    ?? normalizeCancelCause(work.resultMeta?.cancelCause)
  if (explicit) return explicit
  if (work.status !== 'stopped') return undefined
  const reasonText = String(work.error?.message ?? '')
  if (work.error?.code === 'work/timeout' || /\btime(?:d)?\s*out\b/i.test(reasonText)) return 'timeout'
  if (/force[-_\s]?finish/i.test(reasonText)) return 'force_finish'
  if (work.parentWorkId && db?.getWork?.(work.parentWorkId)?.status === 'stopped') return 'parent_cancel'
  return inferCancelCause({
    reason: work.error?.message,
    by: work.error?.by,
    code: work.error?.code,
    hasParent: Boolean(work.parentWorkId),
  })
}

export function projectWorkAskState(db, workId) {
  if (!db || db.isClosed?.() || !workId) return undefined
  if (typeof db.listWaits === 'function'
    && db.listWaits({ workId, kind: 'ask', status: 'open', limit: 1 }).length > 0) {
    return 'awaiting-answer'
  }
  if (typeof db.listInbox === 'function') {
    const unread = db.listInbox(workId, { unreadOnly: true, limit: 20 })
    if (unread.some(msg => msg.kind === 'answer' && msg.payload?.role === 'answer')) {
      return 'answered-delivered'
    }
  }
  return undefined
}

export function workSignalsForWork(db, workId) {
  if (!db || db.isClosed?.() || !workId) return {}
  const work = db.getWork(workId)
  if (!work) return {}
  const cancelCause = projectWorkCancelCause(work, db)
  const askState = !TERMINAL_STATUSES.has(work.status) ? projectWorkAskState(db, work.workId) : undefined
  return {
    ...(cancelCause ? { cancelCause } : {}),
    ...(askState ? { askState } : {}),
  }
}

export function recentStoppedWorksFromDb(db, { limit = 20 } = {}) {
  if (!db || db.isClosed?.()) return []
  const bounded = Math.max(1, Math.min(50, Math.floor(Number(limit) || 20)))
  const out = []
  for (const work of db.listWorks({ statuses: ['stopped'], limit: bounded * 2 })) {
    if (work.kind === 'foreground' || work.originKind === 'request_dedup') continue
    const call = db.listCalls({ childWorkId: work.workId, limit: 1 })[0]
    const parentWork = work.parentWorkId ? db.getWork(work.parentWorkId) : undefined
    const cancelCause = projectWorkCancelCause(work, db)
    out.push({
      workId: work.workId,
      ref: work.workRef ?? null,
      kind: work.kind,
      fromBotId: call?.callerBotId ?? parentWork?.botId ?? null,
      toBotId: work.botId,
      sessionId: work.sessionId ?? null,
      status: 'stopped',
      ...(cancelCause ? { cancelCause } : {}),
      ...(work.roomId ? { roomId: work.roomId } : {}),
      ...(work.visibility ? { visibility: work.visibility } : {}),
      ...(typeof work.privacyScoped === 'boolean' ? { privacyScoped: work.privacyScoped } : {}),
      ...(work.title ? { title: work.title } : {}),
      ...(work.createdAt !== undefined ? { createdAt: work.createdAt } : {}),
      ...(work.finishedAt !== undefined && work.finishedAt !== null ? { endedAt: work.finishedAt } : {}),
      rootWorkId: work.rootWorkId ?? work.workId,
      updatedAt: work.updatedAt ?? work.createdAt,
    })
    if (out.length >= bounded) break
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

export function createHandoffsWork({
  ctx,
  ownerOf,
  botOf,
  roomOf,
  scheduler,
  getBotTasks,
  teamDirOf,
  onStateChanged,
  coordDb,
  hasCoordDb,
  writableCoordDb,
  requests,
  nameOf,
  resultName,
  keptName,
  readResultFile,
  readResultReceipt,
}) {
  const heldAnswers = new Map()
  let workRefSeq = null

  function nextWorkRef() {
    if (workRefSeq === null) {
      let maxSeq = 0
      if (hasCoordDb()) {
        for (const work of coordDb().listWorks({ limit: 10_000 })) {
          const match = /^W(\d+)$/i.exec(String(work.workRef ?? ''))
          if (match !== null) {
            const n = Number.parseInt(match[1], 10)
            if (Number.isInteger(n) && n > maxSeq) maxSeq = n
          }
        }
      }
      workRefSeq = maxSeq
    }
    workRefSeq += 1
    return `W${workRefSeq}`
  }

  const normalizeRef = (ref) => {
    const text = String(ref ?? '').trim()
    const match = /^#?(w\d+)$/i.exec(text)
    return match === null ? undefined : match[1].toUpperCase()
  }

  function workspaceOf(bot) {
    return bot?.workDir ?? (bot?.workspaceId ? workspaceDirectoryOf(ctx, bot.workspaceId) : teamDirOf?.())
  }

  function ensureForegroundWorkForBot(botId) {
    if (!hasCoordDb() || typeof botId !== 'string' || botId === '') return undefined
    const db = coordDb()
    const existing = db.getForegroundWork(botId)
    if (existing !== undefined) return existing
    if (!writableCoordDb()) return undefined
    const bot = botOf?.(botId)
    return db.ensureForegroundWork({
      botId,
      workId: `fg:${botId}`,
      logicalAddress: foregroundAddress(botId),
      sessionId: bot?.sessionId ?? botId,
      workspaceDir: canonicalDir(workspaceOf(bot)),
      privacyScoped: bot?.private === true,
    }).work
  }

  function mapWorkCompat(work, call) {
    if (work === undefined) return undefined
    const db = hasCoordDb() ? coordDb() : null
    const incoming = call ?? (db !== null
      ? (db.listCalls({ childWorkId: work.workId, status: 'open', limit: 1 })[0]
        ?? db.listCalls({ childWorkId: work.workId, limit: 1 })[0])
      : undefined)
    const openAsk = db !== null && !TERMINAL_STATUSES.has(work.status)
      ? db.listWaits({ workId: work.workId, kind: 'ask', status: 'open', limit: 1 })[0]
      : undefined
    const legacyState = TERMINAL_STATUSES.has(work.status)
      ? (work.status === 'stopped' ? 'cancelled' : work.status === 'done' ? 'closed' : 'failed')
      : work.status === 'paused' || work.status === 'needs_verification'
        ? 'paused'
        : openAsk !== undefined
          ? 'need_input'
          : 'open'
    return {
      ...work,
      id: work.workId,
      ref: work.workRef ?? undefined,
      from: incoming?.callerBotId ?? (work.parentWorkId && db !== null ? db.getWork(work.parentWorkId)?.botId : undefined),
      to: work.botId,
      parent: work.parentWorkId ?? undefined,
      room: work.roomId ?? undefined,
      toSession: work.sessionId ?? undefined,
      goal: work.title ?? undefined,
      state: legacyState,
      ...(openAsk?.meta?.question ? { question: openAsk.meta.question } : {}),
      ...(incoming ? { callId: incoming.callId, returnAddress: incoming.returnAddress } : {}),
    }
  }

  function findDbWork(refOrId) {
    if (!hasCoordDb()) return undefined
    const db = coordDb()
    const key = String(refOrId ?? '').trim()
    if (key === '') return undefined
    const direct = db.getWork(key)
      ?? db.getWork(`handoff:${key}`)
      ?? db.getWork(`task:${key}`)
      ?? db.getWorkByLogicalAddress(key)
    if (direct !== undefined) return direct
    const ref = normalizeRef(key)
    if (ref !== undefined) {
      const byRef = db.getWorkByRef(ref)
      if (byRef !== undefined) return byRef
    }
    const call = db.getCall(key)
    if (call !== undefined) return db.getWork(call.childWorkId)
    return undefined
  }

  function resolveWork(refOrId) {
    const work = findDbWork(refOrId)
    if (work === undefined || TERMINAL_STATUSES.has(work.status)) return undefined
    return { id: work.workId, work: mapWorkCompat(work), dbWork: work }
  }

  function closedWorkOf(refOrId) {
    const work = findDbWork(refOrId)
    if (work === undefined || !TERMINAL_STATUSES.has(work.status)) return undefined
    const compat = mapWorkCompat(work)
    return {
      id: work.workId,
      ref: work.workRef ?? undefined,
      from: compat.from,
      to: work.botId,
      status: work.status === 'stopped' ? 'cancelled' : work.status === 'done' ? 'closed' : 'failed',
      at: work.finishedAt ?? work.updatedAt,
      work: compat,
    }
  }

  function resolveWorkForSession(sessionId, { ensureForeground = true } = {}) {
    if (typeof sessionId !== 'string' || sessionId === '' || !hasCoordDb()) return undefined
    const db = coordDb()
    const liveInfo = scheduler?.liveTurnInfo?.(sessionId)
    const activeId = liveInfo?.workId ?? (typeof liveInfo?.coordWorkId === 'string' && !liveInfo.coordWorkId.startsWith('fg:') ? liveInfo.coordWorkId : undefined)
    if (activeId !== undefined) {
      const fromLive = findDbWork(activeId)
      if (fromLive !== undefined && !TERMINAL_STATUSES.has(fromLive.status)) return fromLive
    }
    const owner = ownerOf?.(sessionId)
    if (owner?.task?.id) {
      const taskWork = db.getWork(`task:${owner.task.id}`) ?? db.getWorkBySessionId(sessionId)
      if (taskWork !== undefined && !TERMINAL_STATUSES.has(taskWork.status)) return taskWork
    }
    // A user-invited room turn can share its session and logical address
    // with several unfinished callers. Only the current exchange owns it.
    if (owner?.room && owner?.bot && liveInfo?.role === 'room' && liveInfo.askedBy === undefined && liveInfo.exchangeId) {
      const matched = db.listWorks({
        botId: owner.bot.id,
        kind: 'room_work',
        roomId: owner.room.id,
        activeOnly: true,
        limit: 20,
      }).find(w => w.activeDeliveryKey === liveInfo.exchangeId
        || w.meta?.exchangeId === liveInfo.exchangeId
        || w.meta?.callerExchangeId === liveInfo.exchangeId)
      return matched && !TERMINAL_STATUSES.has(matched.status) ? matched : undefined
    }
    const bySession = db.getWorkBySessionId(sessionId)
    if (bySession !== undefined && !TERMINAL_STATUSES.has(bySession.status)) return bySession
    if (owner?.room && owner?.bot) {
      const roomWork = db.getWorkByLogicalAddress(roomMemberAddress(owner.room.id, owner.bot.id))
      if (roomWork !== undefined && !TERMINAL_STATUSES.has(roomWork.status)) return roomWork
    }
    if (owner?.bot) {
      const fg = db.getForegroundWork(owner.bot.id)
      if (fg !== undefined) return fg
      if (ensureForeground) return ensureForegroundWorkForBot(owner.bot.id)
    }
    return undefined
  }

  function upstreamOf(workIds) {
    const bots = new Set()
    if (!hasCoordDb()) return bots
    const db = coordDb()
    const queue = []
    const visited = new Set()
    for (const rawId of workIds ?? []) {
      const work = findDbWork(rawId)
      if (work !== undefined && !visited.has(work.workId)) {
        visited.add(work.workId)
        queue.push(work.workId)
      }
    }
    while (queue.length > 0) {
      const currentId = queue.shift()
      for (const wait of db.listWaits({ targetWorkId: currentId, kind: 'call', status: 'open', limit: 200 })) {
        const parent = db.getWork(wait.workId)
        if (parent !== undefined && !TERMINAL_STATUSES.has(parent.status)) {
          if (parent.botId) bots.add(parent.botId)
          if (!visited.has(parent.workId)) {
            visited.add(parent.workId)
            queue.push(parent.workId)
          }
        }
      }
      for (const call of db.listCalls({ childWorkId: currentId, status: 'open', limit: 200 })) {
        if (call.callerBotId) bots.add(call.callerBotId)
        if (call.parentWorkId && !visited.has(call.parentWorkId)) {
          visited.add(call.parentWorkId)
          queue.push(call.parentWorkId)
        }
      }
    }
    return bots
  }

  function createCall({
    workId,
    callId,
    parentWorkId,
    callerBotId,
    calleeBotId,
    returnAddr,
    visibleScope,
    roomId,
    explicitPublish = false,
    title,
    priority = 'interactive',
    workspaceDir,
    workspaceMode,
    initialMessage,
    meta,
    sessionId,
    assignRef = true,
  }) {
    if (!writableCoordDb()) {
      throw new CoordinationError('coordination/readonly', 'Coordination database is not writable')
    }
    const db = coordDb()
    const callerBot = botOf?.(callerBotId)
    const calleeBot = botOf?.(calleeBotId)
    const privacyScoped = Boolean(callerBot?.private === true || calleeBot?.private === true)
    const effectiveScope = visibleScope ?? (privacyScoped ? 'private' : (roomId ? 'room' : 'direct'))

    return db.transaction(() => {
      const parent = (parentWorkId ? db.getWork(parentWorkId) : undefined)
        ?? ensureForegroundWorkForBot(callerBotId)
      if (parent === undefined) {
        throw new CoordinationError('coordination/not_found', `Parent work for caller ${callerBotId} not found`)
      }
      const waitingBots = upstreamOf([parent.workId])
      if (waitingBots.has(calleeBotId)) {
        throw new CoordinationError(
          'coordination/wait_cycle',
          `Delegation from ${callerBotId} (${parent.workId}) to ${calleeBotId} would form a wait cycle`,
          { suggestedAction: 'ask', upstreamBotId: calleeBotId, parentWorkId: parent.workId },
        )
      }

      const id = workId ?? `w_${randomUUID()}`
      const cId = callId ?? `c_${id}`
      const ref = assignRef && roomId === undefined ? nextWorkRef() : undefined
      const effectiveReturn = returnAddr ?? parent.logicalAddress ?? foregroundAddress(callerBotId)
      const childAddress = roomId ? roomMemberAddress(roomId, calleeBotId) : taskAddress(id)
      const childPrivacy = privacyScoped || parent.privacyScoped === true
      const callScope = childPrivacy && !explicitPublish ? 'private' : effectiveScope
      const pendingSessionBind = meta?.pendingSessionBind === true
      const effectiveSessionId = pendingSessionBind
        ? undefined
        : (sessionId ?? (roomId ? roomOf?.(roomId)?.sessions?.[calleeBotId] : calleeBot?.sessionId))
      const callerDisplayName = callerBot?.name ?? 'teammate'
      const canonDir = canonicalDir(workspaceDir ?? workspaceOf(calleeBot))

      const { work: childWork } = db.createWork({
        workId: id,
        ...(ref !== undefined ? { workRef: ref } : {}),
        botId: calleeBotId,
        kind: roomId ? 'room_work' : 'task',
        logicalAddress: childAddress,
        status: 'idle',
        priority,
        parentWorkId: parent.workId,
        ...(roomId ? { roomId } : {}),
        ...(typeof title === 'string' && title.trim() !== '' ? { title: headOf(title.trim().replace(/\s+/g, ' '), 80) } : {}),
        originKind: roomId ? 'group' : 'bot',
        visibility: childPrivacy ? 'private' : effectiveScope,
        privacyScoped: childPrivacy,
        ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
        workspaceDir: canonDir,
        workspaceMode: workspaceMode ?? (pendingSessionBind || canonDir ? 'write' : 'isolated'),
        meta: {
          ...(meta ?? {}),
          callerBotId,
          returnAddress: effectiveReturn,
        },
      })

      const initPayload = initialMessage?.payload ?? {}
      const initText = typeof initPayload.text === 'string' ? initPayload.text : (initialMessage?.bodyPreview ?? '')
      const defaultRendered = initText !== ''
        ? `[Work${ref ? ` #${ref}` : ''} from ${callerDisplayName} | reply closes work; call omnimux_bot_ask_back if blocked]\n${initText}`
        : undefined
      const callRes = db.createCall({
        callId: cId,
        parentWorkId: parent.workId,
        childWorkId: childWork.workId,
        callerBotId,
        calleeBotId,
        returnAddress: effectiveReturn,
        visibleScope: callScope,
        ...(roomId ? { roomId } : {}),
        explicitPublish,
        initialMessage: initialMessage === undefined
          ? undefined
          : {
              ...initialMessage,
              ...(pendingSessionBind ? { wake: false } : {}),
              senderAddress: initialMessage.senderAddress ?? effectiveReturn,
              senderBotId: initialMessage.senderBotId ?? callerBotId,
              payload: {
                ...initPayload,
                ...(initPayload.renderedText === undefined && defaultRendered !== undefined ? { renderedText: defaultRendered } : {}),
                source: {
                  senderName: callerDisplayName,
                  ...(initPayload.source ?? {}),
                },
                workId: childWork.workId,
                callId: cId,
                ...(ref ? { workRef: ref } : {}),
                returnAddress: effectiveReturn,
              },
            },
        meta,
      })

      return {
        ...callRes,
        work: callRes.childWork,
        workId: childWork.workId,
        workRef: ref,
        returnAddress: effectiveReturn,
      }
    })
  }

  function askBackWork(idOrRef, question, { bodyRef, bodyPreview, payload, meta } = {}) {
    if (!writableCoordDb()) return { error: 'readonly' }
    const db = coordDb()
    const work = findDbWork(idOrRef)
    if (work === undefined) return { error: 'not_found' }
    if (TERMINAL_STATUSES.has(work.status)) return { error: `state_${work.status}`, work: mapWorkCompat(work) }
    const call = db.listCalls({ childWorkId: work.workId, status: 'open', limit: 1 })[0]
    const targetWorkId = call?.parentWorkId ?? work.parentWorkId
    if (!targetWorkId) return { error: 'no_caller', work: mapWorkCompat(work) }
    const targetWork = db.getWork(targetWorkId)
    if (targetWork === undefined || TERMINAL_STATUSES.has(targetWork.status)) {
      return { error: 'caller_terminal', work: mapWorkCompat(work) }
    }
    const fullQuestion = String(question ?? '').trim()
    const boundedQuestion = headOf(fullQuestion, 400)
    const workerName = nameOf(work.botId) ?? 'teammate'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    try {
      const res = db.askBack({
        askerWorkId: work.workId,
        targetWorkId,
        bodyRef,
        bodyPreview: bodyPreview ?? boundedQuestion,
        payload: {
          role: 'ask_back',
          askWork: work.workId,
          ...(work.workRef ? { workRef: work.workRef } : {}),
          question: fullQuestion,
          renderedText: `[Work${tag} | ${workerName} asks before continuing | call omnimux_bot_answer_work to unblock or omnimux_bot_cancel_work to stop]\n${payload?.text ?? fullQuestion}`,
          source: {
            askWork: work.workId,
            senderName: workerName,
            ...(work.workRef ? { workRef: work.workRef } : {}),
            ...(payload?.source ?? {}),
          },
          ...(payload ?? {}),
        },
        meta: {
          question: boundedQuestion,
          askedRevision: work.revision,
          askedAtSeq: work.lastDeliveredSeq ?? 0,
          ...(call ? { callId: call.callId, callerBotId: call.callerBotId } : {}),
          ...(meta ?? {}),
        },
      })
      // The open ask already blocks the worker. A scheduler-owned delegation
      // still needs its claim and original key until the tool turn actually ends.
      if (work.status !== 'running' || work.originKind !== 'bot' || work.kind !== 'task' || !work.activeDeliveryKey) {
        db.parkWaiting(work.workId)
      }
      return {
        status: 'asked',
        id: work.workId,
        work: mapWorkCompat(db.getWork(work.workId), call),
        wait: res.wait,
        message: res.message,
        targetWorkId,
        callerBotId: call?.callerBotId ?? targetWork.botId,
      }
    } catch (error) {
      if (error?.code === 'coordination/ask_cycle') {
        return {
          error: 'ask_cycle',
          suggestedAction: error.details?.suggestedAction ?? 'user_question',
          cycle: error.details?.cycle ?? [],
          work: mapWorkCompat(work, call),
        }
      }
      throw error
    }
  }

  function answerWork(idOrRef, answer, { senderBotId, senderAddress, bodyRef, payload } = {}) {
    if (!writableCoordDb()) return { error: 'readonly' }
    const db = coordDb()
    const work = findDbWork(idOrRef)
    if (work === undefined) return { error: 'not_found' }
    if (TERMINAL_STATUSES.has(work.status)) return { error: `state_${work.status}`, work: mapWorkCompat(work) }
    const askWait = db.listWaits({ workId: work.workId, kind: 'ask', status: 'open', limit: 1 })[0]
    if (askWait === undefined) return { error: `state_${work.status}`, work: mapWorkCompat(work) }
    const text = String(answer ?? '').trim()
    if (!text) return { error: 'empty_answer', work: mapWorkCompat(work) }
    const callerName = (senderBotId ? nameOf(senderBotId) : undefined) ?? 'the caller'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    const asked = typeof askWait.meta?.question === 'string' ? askWait.meta.question.trim() : ''
    const questionBlock = asked ? `The question:\n${fenceQuotedText(asked)}\nThe answer:\n` : ''
    const inboxMessages = listWorkInbox(db, work.workId)
    const supersededWarning = detectSupersededRevisionWarning({
      work,
      answeredSeq: askWait.meta?.askedAtSeq,
      answeredRevision: askWait.meta?.askedRevision,
      inboxMessages,
      senderBotId,
    })
    const warningLine = supersededWarning ? `${supersededWarning}\n` : ''
    const res = db.resolveWait({
      waitId: askWait.waitId,
      status: 'resolved',
      resolution: { answerPreview: headOf(text, 400) },
      inboxMessage: {
        kind: 'answer',
        senderBotId,
        senderAddress,
        ...(Number.isInteger(askWait.meta?.askedRevision) ? { targetRevision: askWait.meta.askedRevision } : {}),
        bodyRef,
        bodyPreview: headOf(text, 400),
        payload: {
          role: 'answer',
          work: work.workId,
          ...(work.workRef ? { workRef: work.workRef } : {}),
          ...(Number.isInteger(askWait.meta?.askedRevision) ? { askedRevision: askWait.meta.askedRevision } : {}),
          ...(asked ? { answeredQuestion: asked } : {}),
          text,
          renderedText: `[Work${tag} | ${callerName} answered your question | continue and reply when done]\n${warningLine}${questionBlock}${text}`,
          source: {
            work: work.workId,
            senderName: callerName,
            ...(work.workRef ? { workRef: work.workRef } : {}),
            ...(payload?.source ?? {}),
          },
          ...(payload ?? {}),
        },
      },
    })
    if (!res.resolved) return { error: 'wait_already_resolved', work: mapWorkCompat(res.work) }
    return {
      status: 'answered',
      id: work.workId,
      work: mapWorkCompat(res.work),
      wait: res.wait,
      workWoken: res.workWoken,
      ...(supersededWarning ? { supersededWarning } : {}),
    }
  }

  function cancelWork(idOrRef, { reason = '', by, cascadeChildren = true, cancelCause } = {}) {
    if (!writableCoordDb()) return undefined
    const db = coordDb()
    const work = findDbWork(idOrRef)
    if (work === undefined || TERMINAL_STATUSES.has(work.status)) return undefined
    const incoming = db.listCalls({ childWorkId: work.workId, status: 'open', limit: 1 })[0]
    const cleanReason = String(reason ?? '').trim() || 'Cancelled'
    const resolvedCause = normalizeCancelCause(cancelCause)
      ?? inferCancelCause({ reason: cleanReason, by, hasParent: Boolean(work.parentWorkId) })
    const targetName = nameOf(work.botId) ?? work.title ?? 'The other Bot'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    const renderedStop = resolvedCause === 'user'
      ? `[Work${tag} stopped by user | ${targetName}]\n${cleanReason}\nDo not restart or re-delegate this work unless the user asks.`
      : `[Work${tag} stopped | ${targetName}]\n${cleanReason}`
    let res
    db.transaction(() => {
      res = db.stopWork(work.workId, {
        reason: cleanReason,
        by,
        cascadeChildren,
        summary: cleanReason,
        ...(typeof by === 'string' && by !== '' && by !== 'user' && by !== 'system' ? { suppressParentBotId: by } : {}),
        resultMeta: {
          role: 'reply',
          replyTo: work.workId,
          ...(work.workRef ? { workRef: work.workRef } : {}),
          cancelCause: resolvedCause,
          senderName: targetName,
          renderedText: renderedStop,
          source: {
            replyTo: work.workId,
            ...(work.workRef ? { workRef: work.workRef } : {}),
            senderName: targetName,
          },
        },
      })
      if (res.settled && typeof db.updateApiMeta === 'function') {
        db.updateApiMeta(work.workId, { cancelCause: resolvedCause })
        const cascadedCause = resolvedCause === 'force_finish' ? 'force_finish' : 'parent_cancel'
        for (const childId of res.stoppedChildren ?? []) {
          db.updateApiMeta(childId, { cancelCause: cascadedCause })
        }
      }
    })
    if (res.settled) {
      scheduler?.notifyWorkSettled?.({ outcome: 'stopped', ...res })
      for (const childId of res.stoppedChildren ?? []) {
        const childWork = db.getWork(childId)
        scheduler?.notifyWorkSettled?.({
          outcome: 'stopped',
          workId: childId,
          status: childWork?.status ?? 'stopped',
          work: childWork,
        })
      }
    }
    if (res.wokenParents?.length > 0 || res.wokenAskers?.length > 0) {
      void scheduler?.kickScheduler?.().catch(() => {})
    }
    onStateChanged?.()
    return {
      id: work.workId,
      workId: work.workId,
      ref: work.workRef ?? undefined,
      from: incoming?.callerBotId ?? (work.parentWorkId ? db.getWork(work.parentWorkId)?.botId : undefined),
      to: work.botId,
      room: work.roomId ?? undefined,
      parent: work.parentWorkId ?? undefined,
      toSession: work.sessionId ?? undefined,
      state: work.status,
      cancelCause: resolvedCause,
      work: res.work,
      settledCalls: res.settledCalls,
      wokenParents: res.wokenParents,
      wokenAskers: res.wokenAskers,
      stoppedChildren: res.stoppedChildren,
    }
  }

  function resumePausedWork(idOrRef, { resumeChain = true, resetProgress = true, reason = 'user_resume' } = {}) {
    if (!writableCoordDb()) return { resumed: false, resumedWorkIds: [], queuedWorkIds: [] }
    const db = coordDb()
    const work = findDbWork(idOrRef)
    if (work === undefined) throw new BotError('not-found', `Work "${idOrRef}" not found.`)
    if (work.meta?.pendingSessionBind && work.pauseReason === 'session_bind_unknown') {
      return resumePendingBind(work).finally(() => onStateChanged?.())
    }
    if (requiresDeliveryProof(work.pauseReason)) {
      return scheduler.resumeReturnedWork(work).finally(() => onStateChanged?.())
    }
    const res = db.resumeWork(work.workId, { resumeChain, resetProgress, reason })
    if (res.resumed) {
      void scheduler?.kickScheduler?.().catch(() => {})
      onStateChanged?.()
    }
    return res
  }

  async function resumePendingBind(work) {
    const { workId } = work
    const task = await getBotTasks().recoverPendingSessionBind(work)
    if (!task) {
      const current = coordDb().getWork(workId)
      if (TERMINAL_STATUSES.has(current?.status)) {
        return { resumed: false, resumedWorkIds: [], queuedWorkIds: [], work: current }
      }
      throw new BotError('unknown-delivery', 'The original background session could not be verified.')
    }
    await scheduler.kickScheduler({ workId })
    const current = coordDb().getWork(workId)
    return { resumed: true, resumedWorkIds: [workId], queuedWorkIds: current.status === 'queued' ? [workId] : [], work: current }
  }

  async function cancelWorkByUser(idOrRef, { reason = 'Cancelled by user' } = {}) {
    if (!writableCoordDb()) throw new BotError('conflict', 'Coordination database is read-only.')
    const found = findDbWork(idOrRef)
    if (found === undefined) throw new BotError('not-found', `Work "${idOrRef}" not found.`)
    if (TERMINAL_STATUSES.has(found.status)) return { cancelled: false, workId: found.workId }
    const snap = cancelWork(found.workId, { reason, by: 'user', cascadeChildren: true, cancelCause: 'user' })
    await scheduler?.abortWorkExecution?.(found.workId, { reason, by: 'user', cascadeChildren: true }).catch(() => {})
    for (const childId of snap?.stoppedChildren ?? []) {
      await scheduler?.abortWorkExecution?.(childId, { reason, by: 'user', cascadeChildren: false }).catch(() => {})
    }
    await getBotTasks?.()?.flushSettled?.()
    onStateChanged?.()
    return { cancelled: Boolean(snap), ...(snap ?? { workId: found.workId }) }
  }

  function recordWorkProgress({
    workId,
    unresolvedKey,
    workspaceDigest = '',
    outputDigest = '',
    errorSignature = '',
    revision,
    threshold,
    pauseOnStagnation = true,
    reason,
  }) {
    if (!writableCoordDb()) return { progressed: true, stagnant: false, paused: false, pausedWorkIds: [] }
    const work = findDbWork(workId)
    if (work === undefined) return { progressed: true, stagnant: false, paused: false, pausedWorkIds: [] }
    const res = coordDb().recordProgressCheck({
      workId: work.workId,
      unresolvedKey,
      workspaceDigest,
      outputDigest,
      errorSignature,
      ...(revision !== undefined ? { revision } : {}),
      ...(threshold !== undefined ? { threshold } : {}),
      pauseOnStagnation,
      reason,
    })
    if (res?.paused) {
      for (const pausedId of res.pausedWorkIds ?? []) {
        const pausedWork = coordDb().getWork(pausedId)
        if (pausedWork) scheduler?.notifyWorkHeld?.({ paused: true, work: pausedWork })
      }
      onStateChanged?.()
    }
    return res
  }

  function holdWork(workId, text) {
    if (!workId || !text) return
    heldAnswers.set(workId, headOf(String(text), TEXT_KEPT))
    if (heldAnswers.size > 100) heldAnswers.delete(heldAnswers.keys().next().value)
  }

  const hasHeldWork = workId => heldAnswers.has(workId)

  function answerText(workId, reply, botName) {
    const said = reply !== '' ? reply : (heldAnswers.get(workId) ?? '')
    if (!hasCoordDb()) return said || `${botName} finished without a reply.`
    const db = coordDb()
    const work = findDbWork(workId)
    if (work === undefined) return said || `${botName} finished without a reply.`
    const settledChildren = db.listCalls({ parentWorkId: work.workId, limit: 50 })
      .filter(call => call.status !== 'open' && !String(call.childWorkId ?? '').startsWith('room-report:'))
    const results = settledChildren.map((call) => {
      const childWork = db.getWork(call.childWorkId)
      const childName = nameOf(call.calleeBotId) ?? childWork?.title ?? 'teammate'
      const length = childWork?.apiMeta?.resultLength ?? call.meta?.resultLength
      const fromDisk = keptName(call.resultRef) === resultName(call.childWorkId)
        ? readResultFile(call.resultRef) : undefined
      let body = call.resultSummary ?? ''
      if (fromDisk !== undefined && (length === undefined ||
          (fromDisk.length === length && headOf(fromDisk, TEXT_KEPT).toWellFormed() === body))) {
        body = fromDisk
      } else if (length !== undefined && (!Number.isSafeInteger(length) || length < body.length)) {
        body += '\n[cut; the full result length could not be verified]'
      } else if (length !== undefined && body.length < length) {
        body = readResultReceipt(db, work, call, childWork, length)
          ?? `${body}\n[cut; ${length} characters in all, the rest was not kept]`
      }
      return `${childName}:\n${body}`
    })
    return results.length === 0
      ? (said || `${botName} finished without a reply.`)
      : [said || `${botName} finished and wrote nothing more.`, `[Handed back to ${botName} for this work]`, ...results].join('\n\n')
  }

  function needInputWorksFor(callerId) {
    if (!hasCoordDb() || !callerId) return []
    const db = coordDb()
    const openAsks = db.listWaits({ kind: 'ask', status: 'open', limit: 200 })
    const out = []
    for (const askWait of openAsks) {
      const target = askWait.targetWorkId ? db.getWork(askWait.targetWorkId) : undefined
      if (target?.botId !== callerId) continue
      const askerWork = db.getWork(askWait.workId)
      if (askerWork === undefined || TERMINAL_STATUSES.has(askerWork.status)) continue
      out.push({ id: askerWork.workId, work: mapWorkCompat(askerWork), wait: askWait })
    }
    return out
  }

  function openWorksBetween(fromId, toId) {
    if (!hasCoordDb() || !fromId || !toId) return []
    const db = coordDb()
    const openCalls = db.listCalls({ status: 'open', limit: 500 })
      .filter(call => call.callerBotId === fromId && call.calleeBotId === toId)
    const out = []
    for (const call of openCalls) {
      const child = db.getWork(call.childWorkId)
      if (child !== undefined && !TERMINAL_STATUSES.has(child.status)) {
        out.push({ id: child.workId, work: mapWorkCompat(child, call), call })
      }
    }
    return out
  }

  function forgetBotWork(botId) {
    requests.forgetBotRequests(botId)
    if (!writableCoordDb() || !botId) return []
    const db = coordDb()
    const active = db.listWorks({ botId, activeOnly: true, limit: 500 })
    const stoppedIds = []
    for (const work of active) {
      if (work.originKind === 'request_dedup') continue
      const res = db.stopWork(work.workId, { reason: 'Bot was deleted', by: botId, cascadeChildren: false })
      if (res.settled) scheduler?.notifyWorkSettled?.({ outcome: 'stopped', ...res })
      stoppedIds.push(work.workId)
    }
    const outgoingCalls = db.listCalls({ status: 'open', limit: 500 })
      .filter(call => call.callerBotId === botId && call.calleeBotId !== botId)
    for (const call of outgoingCalls) {
      const snap = cancelWork(call.childWorkId, { by: botId, reason: 'The calling Bot was deleted.' })
      if (snap) {
        void scheduler?.abortWorkExecution?.(call.childWorkId, { reason: 'The calling Bot was deleted.', by: botId, cascadeChildren: false }).catch(() => {})
        for (const childId of snap.stoppedChildren ?? []) {
          void scheduler?.abortWorkExecution?.(childId, { reason: 'The calling Bot was deleted.', by: botId, cascadeChildren: false }).catch(() => {})
        }
      }
    }
    void scheduler?.kickScheduler?.().catch(() => {})
    return stoppedIds
  }

  function waitingView() {
    const view = {}
    if (!hasCoordDb()) return view
    const db = coordDb()
    const add = (list, id) => { if (id !== undefined && !list.includes(id)) list.push(id) }
    for (const wait of db.listWaits({ status: 'open', limit: 500 })) {
      if (wait.kind !== 'call' && wait.kind !== 'ask' && wait.kind !== 'approval') continue
      if (wait.kind === 'call' && db.getCall(wait.targetId)?.status !== 'open') continue
      const ownerWork = db.getWork(wait.workId)
      if (ownerWork === undefined || ownerWork.kind === 'foreground' || TERMINAL_STATUSES.has(ownerWork.status)) continue
      if (wait.kind !== 'approval' && ownerWork.status === 'running') continue
      const owner = ownerWork.botId
      if (wait.kind === 'approval') {
        const entry = view[owner] ??= { bots: [], rooms: [], for: [], waits: [] }
        const approvalSince = typeof wait.meta?.at === 'number' ? wait.meta.at : wait.createdAt
        const approvalSession = wait.meta?.sessionId ?? ownerWork.sessionId
        entry.waits.push({
          id: wait.targetId ?? wait.waitId,
          kind: 'approval',
          ...(ownerWork.workRef ? { ref: ownerWork.workRef } : {}),
          ...(approvalSession ? { sessionId: approvalSession } : {}),
          ...(wait.meta?.reason || wait.meta?.tool ? { title: wait.meta?.reason || wait.meta?.tool } : {}),
          ...(typeof approvalSince === 'number' ? { since: approvalSince } : {}),
        })
        continue
      }
      const targetWork = wait.targetWorkId ? db.getWork(wait.targetWorkId) : undefined
      if (targetWork === undefined || TERMINAL_STATUSES.has(targetWork.status)) continue
      const entry = view[owner] ??= { bots: [], rooms: [], for: [], waits: [] }
      const waitMeta = {
        id: targetWork.workId,
        kind: wait.kind,
        ...(targetWork.workRef ? { ref: targetWork.workRef } : {}),
        ...(targetWork.sessionId ? { sessionId: targetWork.sessionId } : {}),
        ...(targetWork.title ? { title: targetWork.title } : {}),
        ...(typeof wait.createdAt === 'number'
          ? { since: wait.createdAt }
          : (typeof (targetWork.updatedAt ?? targetWork.createdAt) === 'number' ? { since: targetWork.updatedAt ?? targetWork.createdAt } : {})),
      }
      if (targetWork.roomId) {
        add(entry.rooms, targetWork.roomId)
        entry.waits.push({ ...waitMeta, room: targetWork.roomId, name: roomOf?.(targetWork.roomId)?.name })
      } else {
        add(entry.bots, targetWork.botId)
        entry.waits.push({ ...waitMeta, to: targetWork.botId, name: nameOf(targetWork.botId) ?? targetWork.title })
      }
      const incoming = db.listCalls({ childWorkId: ownerWork.workId, status: 'open', limit: 1 })[0]
      if (incoming?.callerBotId && incoming.callerBotId !== owner) add(entry.for, incoming.callerBotId)
    }
    return view
  }

  function pausedWorksView() {
    if (!hasCoordDb()) return []
    const db = coordDb()
    const out = []
    for (const work of db.listWorks({ statuses: ['paused', 'needs_verification'], limit: 200 })) {
      if (work.originKind === 'request_dedup') continue
      const call = db.listCalls({ childWorkId: work.workId, limit: 1 })[0]
      const parentWork = work.parentWorkId ? db.getWork(work.parentWorkId) : undefined
      const from = call?.callerBotId ?? parentWork?.botId ?? null
      const detail = work.pauseDetail ?? {}
      out.push({
        id: work.workId,
        ref: work.workRef ?? null,
        from,
        fromName: from ? (nameOf(from) ?? null) : null,
        to: work.botId ?? null,
        toName: nameOf(work.botId) ?? null,
        ...(work.sessionId ? { sessionId: work.sessionId } : {}),
        reason: work.pauseReason ?? (work.status === 'needs_verification' ? 'interrupted_tools' : 'paused'),
        kind: detail.kind ?? (work.status === 'needs_verification' ? 'needs_verification' : 'no_progress'),
        goal: work.title ?? headOf(detail.message ?? detail.text ?? '', 200),
        ...(detail.question ? { question: headOf(detail.question, 200) } : {}),
        ...(detail.count !== undefined ? { bounces: detail.count } : {}),
        ...(work.roomId ? { roomId: work.roomId } : {}),
        ...(work.visibility ? { visibility: work.visibility } : {}),
        ...(typeof work.privacyScoped === 'boolean' ? { privacyScoped: work.privacyScoped } : {}),
        at: typeof detail.at === 'number' ? detail.at : (work.updatedAt ?? work.createdAt),
      })
    }
    return out.sort((a, b) => a.at - b.at)
  }

  function worksView() {
    if (!hasCoordDb()) return []
    const db = coordDb()
    const out = []
    for (const work of db.listWorks({ activeOnly: true, limit: 200 })) {
      if (work.kind === 'foreground' || work.originKind === 'request_dedup') continue
      const call = db.listCalls({ childWorkId: work.workId, limit: 1 })[0]
      const parentWork = work.parentWorkId ? db.getWork(work.parentWorkId) : undefined
      const askState = projectWorkAskState(db, work.workId)
      const workerBot = botOf?.(work.botId)
      const model = workerBot?.appliedModel ?? workerBot?.model
      const effort = workerBot?.appliedEffort ?? workerBot?.effort
      const liveTurn = work.status === 'running' && work.sessionId
        ? scheduler?.liveTurnEntry?.(work.sessionId)
        : undefined
      const turnStartedAt = Number.isFinite(liveTurn?.since) ? liveTurn.since : undefined
      const liveTool = work.status === 'running' && work.sessionId
        ? scheduler?.activeToolOfSession?.(work.sessionId)
        : undefined
      out.push({
        workId: work.workId,
        ref: work.workRef ?? null,
        kind: work.kind,
        fromBotId: call?.callerBotId ?? parentWork?.botId ?? null,
        toBotId: work.botId,
        sessionId: work.sessionId ?? null,
        status: work.status,
        rootWorkId: work.rootWorkId ?? work.workId,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
        ...(liveTool ? { liveTool } : {}),
        ...(work.pauseReason ? { pauseReason: work.pauseReason } : {}),
        ...(askState ? { askState } : {}),
        ...(work.roomId ? { roomId: work.roomId } : {}),
        ...(work.visibility ? { visibility: work.visibility } : {}),
        ...(typeof work.privacyScoped === 'boolean' ? { privacyScoped: work.privacyScoped } : {}),
        ...(work.title ? { title: work.title } : {}),
        ...(work.createdAt !== undefined ? { createdAt: work.createdAt } : {}),
        ...(work.finishedAt !== undefined && work.finishedAt !== null ? { endedAt: work.finishedAt } : {}),
        updatedAt: work.updatedAt ?? work.createdAt,
      })
    }
    return out
  }

  function recentStoppedWorksView(limit = 20) {
    if (!hasCoordDb()) return []
    return recentStoppedWorksFromDb(coordDb(), { limit })
  }

  function clearHeldAnswer(workId) {
    heldAnswers.delete(workId)
  }

  function clearAllHeldAnswers() {
    heldAnswers.clear()
  }

  return {
    nextWorkRef,
    workspaceOf,
    ensureForegroundWorkForBot,
    createCall,
    findDbWork,
    resolveWork,
    closedWorkOf,
    resolveWorkForSession,
    upstreamOf,
    askBackWork,
    answerWork,
    cancelWork,
    resumePausedWork,
    cancelWorkByUser,
    recordWorkProgress,
    holdWork,
    hasHeldWork,
    answerText,
    needInputWorksFor,
    openWorksBetween,
    forgetBotWork,
    waitingView,
    pausedWorksView,
    worksView,
    clearHeldAnswer,
    clearAllHeldAnswers,
  }
}
