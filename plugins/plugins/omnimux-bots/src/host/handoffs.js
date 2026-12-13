import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { CoordinationError, requiresDeliveryProof } from '../vendor/coordination-db.js'
import { truncateUtf8Bytes, utf8Bytes } from '../vendor/handoff-budget.js'
import { foregroundAddress, ownChatSessions, returnAddress, roomMemberAddress, taskAddress } from '../vendor/threads.js'
import { detectSupersededRevisionWarning, headOf, listWorkInbox } from './delivery.js'

export { detectSupersededRevisionWarning }
import { createRequestsService, REQUEST_NAME_MAX } from './requests.js'
import { canonicalDir } from './scheduler.js'
import { BotError } from './state.js'

const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped'])
const TEXT_KEPT = 2000
const MESSAGE_INLINE_MAX = 20_000
const NAME_MAX = 64

export function createHandoffsService(ctx, {
  dshHome,
  getState,
  ownerOf,
  botOf,
  roomOf,
  roster,
  privacy,
  scheduler,
  getBotTasks,
  getGroups,
  resolveLogicalSession,
  teamDirOf,
  onStateChanged,
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  const resultsDir = join(botsDir, 'handoff-results')
  const heldAnswers = new Map()
  const activePrunes = new Set()
  let workRefSeq = null
  let disposed = false

  const coordDb = () => scheduler?.coordDb
  const hasCoordDb = () => {
    const db = coordDb()
    return db != null && !db.isClosed?.()
  }
  const writes = () => scheduler?.isReadOnly?.() !== true
  const writableCoordDb = () => hasCoordDb() && coordDb().readonly !== true && writes()

  const requests = createRequestsService({
    getCoordDb: coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
    warn,
  })

  const nameOf = id => botOf?.(id)?.name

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

  const resultPath = name => join(resultsDir, name)
  const resultName = (id) => {
    const text = String(id)
    return `${/^[A-Za-z0-9_-]{1,80}$/.test(text) ? text : createHash('sha256').update(text).digest('hex')}.txt`
  }
  const keptName = (file) => {
    if (typeof file !== 'string') return undefined
    const base = file.startsWith('handoff-results/') ? file.slice('handoff-results/'.length) : file
    return /^[A-Za-z0-9_-]+\.txt$/.test(base) ? base : undefined
  }

  function keepResultFile(id, text) {
    const body = String(text ?? '')
    if (body.length <= TEXT_KEPT || !writes()) return undefined
    const name = resultName(id)
    const path = resultPath(name)
    const temp = `${path}.${process.pid}.tmp`
    try {
      mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, body, { encoding: 'utf8', mode: 0o600 })
      try { chmodSync(temp, 0o600) } catch {}
      renameSync(temp, path)
      try { chmodSync(path, 0o600) } catch {}
      return name
    } catch (error) {
      warn('omnimux-bots: result file write failed', error)
      try { rmSync(temp, { force: true }) } catch {}
      return undefined
    }
  }

  function readResultFile(refOrName) {
    const name = keptName(refOrName)
    if (name === undefined) return undefined
    try {
      return readFileSync(resultPath(name), 'utf8')
    } catch {
      return undefined
    }
  }

  async function spillLongMessage(body, filenameHint = 'message.txt') {
    const str = String(body ?? '')
    if (utf8Bytes(str) <= MESSAGE_INLINE_MAX) {
      return { text: str, spilled: false, length: str.length }
    }
    const attachments = ctx.get?.('attachments')
    if (typeof attachments?.saveFile === 'function') {
      try {
        const saved = await attachments.saveFile({
          name: filenameHint,
          content: Buffer.from(str, 'utf8'),
          mimeType: 'text/plain',
        })
        if (saved) {
          const preview = truncateUtf8Bytes(str, TEXT_KEPT)
          return {
            text: `${preview}\n\n[Full message (${str.length} chars) saved as attachment ${saved.id ?? saved.path ?? filenameHint}]`,
            files: [saved],
            spilled: true,
            length: str.length,
          }
        }
      } catch {}
    }
    const spillId = `msg_${randomUUID()}`
    const file = keepResultFile(spillId, str)
    const preview = truncateUtf8Bytes(str, TEXT_KEPT)
    const fullPath = file ? resultPath(file) : undefined
    return {
      text: fullPath
        ? `${preview}\n\n[Full message (${str.length} chars) saved at ${fullPath}]`
        : preview,
      ...(file ? { bodyRef: file } : {}),
      spilled: true,
      length: str.length,
    }
  }

  function readResultReceipt(db, parent, call, child, length) {
    if (!Number.isSafeInteger(length) || length <= TEXT_KEPT || TERMINAL_STATUSES.has(parent.status)) return undefined
    if (call.status !== 'done' || call.deliveryStatus !== 'delivered' || call.parentWorkId !== parent.workId
      || child?.status !== 'done' || call.childWorkId !== child.workId || call.calleeBotId !== child.botId
      || call.targetRevision !== child.revision) return undefined

    // Settlement writes this key and the receipt in the same transaction as the call result.
    const receipt = db.getInboxByDedupKey(parent.workId, `call:${call.callId}:result`)
    if (receipt?.kind !== 'result' || receipt.workId !== parent.workId || receipt.callId !== call.callId
      || receipt.senderBotId !== child.botId || receipt.targetRevision !== call.targetRevision
      || receipt.createdAt !== call.settledAt || receipt.bodyPreview !== call.resultSummary) return undefined

    const { payload } = receipt
    if (payload?.outcome !== 'done' || payload.role !== 'reply' || payload.replyTo !== child.workId
      || payload.source?.replyTo !== child.workId || typeof payload.renderedText !== 'string') return undefined

    const headerEnd = payload.renderedText.indexOf('\n')
    if (headerEnd < 0) return undefined
    const text = payload.renderedText.slice(headerEnd + 1)
    // SQLite stores the preview as UTF-8, replacing any surrogate split by headOf.
    if (text.length === length && headOf(text, TEXT_KEPT).toWellFormed() === call.resultSummary) return text
    return undefined
  }

  function pruneOrphanResultFiles() {
    const run = (async () => {
      if (disposed || !writes()) return
      let entries
      try {
        entries = await readdir(resultsDir)
      } catch {
        return
      }
      if (entries.length === 0 || disposed || !writes() || !hasCoordDb()) return
      const db = coordDb()
      const used = new Set()
      const activeNonFg = new Set()
      try {
        for (const work of db.listWorks({ limit: 5000 })) {
          const isActive = !TERMINAL_STATUSES.has(work.status)
          if (isActive && work.kind !== 'foreground') activeNonFg.add(work.workId)
          if (isActive || work.parentWorkId === null) {
            const name = keptName(work.resultRef)
            if (name !== undefined) used.add(name)
          }
        }
        for (const call of db.listCalls({ limit: 5000 })) {
          if (!activeNonFg.has(call.parentWorkId)) continue
          const name = keptName(call.resultRef)
          if (name !== undefined) used.add(name)
        }
      } catch {
        return
      }
      for (const file of entries) {
        if (disposed || !writes()) return
        const name = keptName(file)
        if (name === undefined || used.has(name) || name.startsWith('msg_')) continue
        try { unlinkSync(resultPath(name)) } catch {}
      }
    })()
    activePrunes.add(run)
    run.then(() => activePrunes.delete(run), () => activePrunes.delete(run))
    return run
  }

  function workspaceOf(bot) {
    return bot?.workDir ?? (bot?.workspaceId ? ctx.workspaceRegistry?.get?.(bot.workspaceId)?.path : teamDirOf?.())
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
    const callerName = (senderBotId ? nameOf(senderBotId) : undefined) ?? 'the caller'
    const tag = work.workRef ? ` #${work.workRef}` : ''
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
          text,
          renderedText: `[Work${tag} | ${callerName} answered your question | continue and reply when done]\n${warningLine}${text}`,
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

  function cancelWork(idOrRef, { reason = '', by, cascadeChildren = true } = {}) {
    if (!writableCoordDb()) return undefined
    const db = coordDb()
    const work = findDbWork(idOrRef)
    if (work === undefined || TERMINAL_STATUSES.has(work.status)) return undefined
    const incoming = db.listCalls({ childWorkId: work.workId, status: 'open', limit: 1 })[0]
    const cleanReason = String(reason ?? '').trim() || 'Cancelled'
    const targetName = nameOf(work.botId) ?? work.title ?? 'The other Bot'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    const res = db.stopWork(work.workId, {
      reason: cleanReason,
      by,
      cascadeChildren,
      summary: cleanReason,
      ...(typeof by === 'string' && by !== '' && by !== 'user' && by !== 'system' ? { suppressParentBotId: by } : {}),
      resultMeta: {
        role: 'reply',
        replyTo: work.workId,
        ...(work.workRef ? { workRef: work.workRef } : {}),
        senderName: targetName,
        renderedText: `[Work${tag} stopped | ${targetName}]\n${cleanReason}`,
        source: {
          replyTo: work.workId,
          ...(work.workRef ? { workRef: work.workRef } : {}),
          senderName: targetName,
        },
      },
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
    const snap = cancelWork(found.workId, { reason, by: 'user', cascadeChildren: true })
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
      if (wait.kind !== 'call' && wait.kind !== 'ask') continue
      if (wait.kind === 'call' && db.getCall(wait.targetId)?.status !== 'open') continue
      const ownerWork = db.getWork(wait.workId)
      if (ownerWork === undefined || ownerWork.kind === 'foreground' || TERMINAL_STATUSES.has(ownerWork.status)) continue
      if (ownerWork.status === 'running') continue
      const owner = ownerWork.botId
      const targetWork = wait.targetWorkId ? db.getWork(wait.targetWorkId) : undefined
      if (targetWork === undefined || TERMINAL_STATUSES.has(targetWork.status)) continue
      const entry = view[owner] ??= { bots: [], rooms: [], for: [], waits: [] }
      if (targetWork.roomId) {
        add(entry.rooms, targetWork.roomId)
        entry.waits.push({ id: targetWork.workId, room: targetWork.roomId, name: roomOf?.(targetWork.roomId)?.name })
      } else {
        add(entry.bots, targetWork.botId)
        entry.waits.push({ id: targetWork.workId, to: targetWork.botId, name: nameOf(targetWork.botId) ?? targetWork.title })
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
        reason: work.pauseReason ?? (work.status === 'needs_verification' ? 'interrupted_tools' : 'paused'),
        kind: detail.kind ?? (work.status === 'needs_verification' ? 'needs_verification' : 'no_progress'),
        goal: work.title ?? headOf(detail.message ?? detail.text ?? '', 200),
        ...(detail.question ? { question: headOf(detail.question, 200) } : {}),
        ...(detail.count !== undefined ? { bounces: detail.count } : {}),
        ...(work.roomId ? { roomId: work.roomId } : {}),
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
      out.push({
        workId: work.workId,
        ref: work.workRef ?? null,
        kind: work.kind,
        fromBotId: call?.callerBotId ?? parentWork?.botId ?? null,
        toBotId: work.botId,
        sessionId: work.sessionId ?? null,
        status: work.status,
        rootWorkId: work.rootWorkId ?? work.workId,
        ...(work.pauseReason ? { pauseReason: work.pauseReason } : {}),
        updatedAt: work.updatedAt ?? work.createdAt,
      })
    }
    return out
  }

  const offSettled = scheduler?.addWorkSettledListener?.(({ work } = {}) => {
    if (work) {
      heldAnswers.delete(work.workId)
      void pruneOrphanResultFiles().catch(() => {})
    }
    onStateChanged?.()
  })

  // --- Tool execution helpers ---

  const resolveCaller = (agent) => {
    const id = agent?.id ?? agent?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const liveAgent = ctx.agents?.get?.(id)
    if (liveAgent && liveAgent !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  async function dispatchReceipt({ target, workId, workRef, backgroundTitle, toUser = false }) {
    const ref = `${workRef ? `#${workRef} ` : ''}(${workId})`
    let delivery
    try {
      delivery = await scheduler.kickScheduler({ workId, reportDelivery: true })
    } catch (error) {
      warn('omnimux-bots: scheduling delegated work failed', error)
    }
    let work
    try {
      if (hasCoordDb()) work = coordDb().getWork(workId)
    } catch (error) {
      warn('omnimux-bots: reading delegate delivery receipt failed', error)
    }
    onStateChanged?.()

    const needsVerification = `Work ${ref} delivery needs verification. Check this work before sending anything again.`
    if (work?.status === 'done') return `Work ${ref} already completed on ${target.name}.`
    if (work?.status === 'failed' || work?.status === 'stopped') {
      const reason = typeof work.error?.message === 'string' ? headOf(work.error.message, 200) : ''
      return `Work ${ref} ${work.status}.${reason ? ` ${reason}` : ''}`
    }
    if (work?.status === 'stopping') return `Work ${ref} is being stopped.`
    if (delivery?.durabilityUnconfirmed) {
      return `Work ${ref} was accepted by ${target.name}, but durability is unconfirmed. Do not send it again.`
    }
    if (work?.status === 'needs_verification') return needsVerification
    if (work?.status === 'paused') return `Work ${ref} is paused. Check its status before continuing.`
    if (delivery?.accepted) {
      if (toUser) return `Sent ${ref} to ${target.name} to answer the user directly in its own chat.`
      const background = backgroundTitle ? ` in background task "${backgroundTitle}"` : ''
      return `Delegated work ${ref} to ${target.name}${background}. Its reply will return automatically when finished.`
    }
    if (work?.status === 'queued') return `Queued work ${ref} for ${target.name}.`
    if (work?.meta?.pendingSessionBind === true) {
      return `Work ${ref} is waiting for its background session.`
    }
    return needsVerification
  }

  async function dispatchDelegation({
    sender,
    target,
    text,
    fromSessionId,
    fromPart,
    parentWorkId,
    parentPrivacyScoped = false,
    roomId,
    taskId,
    follows,
    toUser,
    when,
  }) {
    const groups = roomId && !toUser ? getGroups?.() : undefined
    if (groups?.callInGroup) {
      const res = await groups.callInGroup({
        roomId,
        callerBot: sender,
        targetBot: target,
        text,
        parentWorkId,
        follows,
      })
      return typeof res === 'string' ? res : JSON.stringify(res)
    }

    const long = await spillLongMessage(text, `Request from ${sender.name}.txt`)
    const priority = when === 'queue' ? 'background' : 'interactive'
    const targetTasks = getBotTasks?.()
    const useBotHandoff = !toUser
      && when !== 'queue'
      && typeof targetTasks?.shouldSpawnPeerTask === 'function'
      && targetTasks.shouldSpawnPeerTask(target.id)
    const callerReturnAddr = returnAddress(
      { state: getState?.(), existingCoordDb: coordDb },
      {
        sessionId: fromSessionId,
        botId: sender.id,
        workId: parentWorkId,
        ...(roomId ? { roomId } : {}),
        ...(taskId ? { taskId } : {}),
      },
    ) ?? foregroundAddress(sender.id)

    if (useBotHandoff) {
      const workId = `w_${randomUUID()}`
      const res = createCall({
        workId,
        parentWorkId: parentWorkId ?? ensureForegroundWorkForBot(sender.id)?.workId,
        callerBotId: sender.id,
        calleeBotId: target.id,
        returnAddr: callerReturnAddr,
        title: headOf(text.trim(), 80),
        priority,
        initialMessage: {
          kind: 'request',
          senderBotId: sender.id,
          bodyPreview: headOf(long.text, 400),
          ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
          payload: {
            role: 'request',
            text: long.text,
            ...(long.files?.length ? { files: long.files } : {}),
            ...(long.length !== undefined ? { length: long.length } : {}),
            ...(follows ? { follows } : {}),
          },
        },
        meta: { ...targetTasks.reserveHandoffTask(target), ...(fromPart ? { fromPart } : {}) },
      })
      const spawned = await targetTasks.spawnBotHandoffTask(target, fromSessionId, {
        fromBot: sender,
        fromPart,
        parentWork: parentWorkId,
        text: long.text,
        exchangeId: res.workId,
      })
      return dispatchReceipt({ target, workId: res.workId, workRef: res.workRef, backgroundTitle: spawned?.title })
    }

    if (toUser) {
      const targetFg = ensureForegroundWorkForBot(target.id)
      const workId = `w_${randomUUID()}`
      const db = coordDb()
      const ref = nextWorkRef()
      const fgSession = target.sessionId
      const scopedPrivacy = Boolean(sender.private === true || target.private === true || parentPrivacyScoped === true)
      db.createWork({
        workId,
        workRef: ref,
        botId: target.id,
        kind: 'task',
        logicalAddress: foregroundAddress(target.id),
        status: 'idle',
        priority,
        title: headOf(text.trim(), 80),
        originKind: 'bot',
        visibility: scopedPrivacy ? 'private' : 'direct',
        privacyScoped: scopedPrivacy,
        sessionId: fgSession,
        workspaceDir: canonicalDir(workspaceOf(target)),
        meta: { callerBotId: sender.id, deliverTo: 'user' },
      })
      db.receiveMessage({
        workId,
        kind: 'request',
        senderAddress: foregroundAddress(sender.id),
        senderBotId: sender.id,
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'request',
          audience: 'user',
          text: long.text,
          renderedText: `[Request from ${sender.name} | reply directly to the user in your own chat]\n${long.text}`,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
        wake: true,
      })
      return dispatchReceipt({ target, workId, workRef: ref, toUser: true })
    }

    const res = createCall({
      parentWorkId: parentWorkId ?? ensureForegroundWorkForBot(sender.id)?.workId,
      callerBotId: sender.id,
      calleeBotId: target.id,
      returnAddr: callerReturnAddr,
      title: headOf(text.trim(), 80),
      priority,
      initialMessage: {
        kind: 'request',
        senderBotId: sender.id,
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'request',
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
          ...(follows ? { follows } : {}),
        },
      },
      meta: { ...(fromPart ? { fromPart } : {}) },
    })
    return dispatchReceipt({ target, workId: res.workId, workRef: res.workRef })
  }

  // --- 5 M2 Handoff Tools ---

  const textOutput = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  }

  const delegateTool = defineTool({
    name: 'omnimux_bot_delegate',
    description: 'Delegate a concrete task or specific question to another teammate Bot, opening tracked work (#W...) whose reply returns automatically.',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot id or name from omnimux_bot_list.' },
      goal: { type: 'string', required: true, description: 'Self-contained task or question; target cannot see this chat.' },
      follow_up_to: { type: 'string', description: 'Cite completed work ref (e.g. W1) when delegating a follow-up from a result turn.' },
      deliver_to: { type: 'string', enum: ['me', 'user'], description: '"me" returns reply here; "user" answers user in target chat.' },
      when: { type: 'string', enum: ['now', 'queue'], description: '"now" runs promptly (spawns background task if busy); "queue" runs at background priority.' },
      request_id: { type: 'string', description: 'Optional unique idempotency key (<= 64 chars) for safe retries.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_delegate.')
      const { sessionId, owner, bot: sender } = caller
      if (owner.task && owner.task.roomId !== undefined) {
        throw new BotError('forbidden', 'Background tasks in a group chat cannot delegate directly.')
      }
      const target = roster.resolveBotRef(String(args?.to ?? '').trim())
      if (target.id === sender.id) throw new BotError('invalid', 'You cannot delegate work to yourself.')
      if (target.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot receive delegated work from other Bots.')
      }
      const rawGoal = String(args?.goal ?? '').trim()
      if (!rawGoal) throw new BotError('invalid', 'Specify a concrete goal or question to delegate.')
      const reqName = typeof args?.request_id === 'string' ? args.request_id.trim() : ''
      if (reqName.length > NAME_MAX || reqName.length > REQUEST_NAME_MAX) {
        throw new BotError('invalid', `request_id must be at most ${NAME_MAX} characters.`)
      }
      const deliverTo = args?.deliver_to === 'user' ? 'user' : 'me'
      const when = args?.when === 'queue' ? 'queue' : 'now'
      const followUp = String(args?.follow_up_to ?? '').trim().replace(/^#/, '').toUpperCase()

      const request = reqName === '' ? undefined : requests.requestIdentity({
        caller: sender.id,
        context: owner.room ? `room:${owner.room.id}` : 'chat',
        name: reqName,
        payload: {
          to: target.id,
          goal: rawGoal.replace(/\r\n?/g, '\n'),
          deliver_to: deliverTo,
          when,
          ...(followUp ? { followUp } : {}),
        },
      })

      const formatRequestOutcome = (outcome) => {
        if (outcome.status === 'replay') return outcome.receipt
        if (outcome.status === 'conflict') throw new BotError('conflict', `request_id "${reqName}" was already used for different work.`)
        if (outcome.status === 'uncertain') throw new BotError('unknown-delivery', `Outcome of request_id "${reqName}" is uncertain; check status before retrying.`)
        if (outcome.status === 'expired') return `Request "${reqName}" was already admitted earlier.`
        if (outcome.status === 'readonly') throw new BotError('conflict', 'This window is read-only and cannot admit new delegations.')
        return outcome.receipt
      }

      if (request !== undefined) {
        const seen = await requests.knownRequest(request)
        if (seen !== undefined) return formatRequestOutcome(seen)
      }

      const trigger = scheduler?.liveTurnInfo?.(sessionId)
      const resultRef = trigger?.resultRef ?? (trigger?.role === 'reply' ? (trigger.workRef ?? findDbWork(trigger.replyTo)?.workRef ?? trigger.replyTo) : undefined)
      const fromResult = Boolean(trigger?.role === 'reply' || trigger?.resultRef)
      const userTurn = trigger?.kind === 'user' && trigger?.role !== 'reply'
      if (fromResult && !userTurn && resultRef !== undefined) {
        const expected = String(resultRef).replace(/^#/, '').toUpperCase()
        if (!followUp) {
          throw new BotError('conflict', `This turn came from a completed result (${expected}); provide follow_up_to: "${expected}" for a distinct next task.`)
        }
        if (followUp !== expected) {
          throw new BotError('conflict', `follow_up_to must match the completed work that opened this turn (${expected}).`)
        }
      }

      const currentWork = resolveWorkForSession(sessionId, { ensureForeground: true })
      if ((sender.private === true || currentWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound delegation from a private Bot or privacy-scoped work requires user approval.')
      }
      const activeWorks = currentWork && currentWork.kind !== 'foreground' ? [currentWork.workId] : []
      if (upstreamOf(activeWorks).has(target.id)) {
        throw new BotError('conflict', `${target.name} is already waiting on your work. Call omnimux_bot_ask_back or reply with your result.`)
      }

      const parentWorkId = deliverTo === 'user' ? undefined : currentWork?.workId
      const send = () => dispatchDelegation({
        sender,
        target,
        text: rawGoal,
        fromSessionId: sessionId,
        fromPart: sessionId,
        parentWorkId,
        parentPrivacyScoped: currentWork?.privacyScoped === true,
        ...(owner.room?.id ? { roomId: owner.room.id } : {}),
        ...(owner.task?.id ? { taskId: owner.task.id } : {}),
        follows: followUp || undefined,
        toUser: deliverTo === 'user',
        when,
      })

      if (request === undefined) return await send()
      return formatRequestOutcome(await requests.admitRequest(request, send))
    },
  })

  const askBackTool = defineTool({
    name: 'omnimux_bot_ask_back',
    description: 'During delegated work (#W...), ask the calling Bot a blocking question without closing the work. Yields turn until answered.',
    parameters: {
      question: { type: 'string', required: true, description: 'Specific blocking question or decision needed from caller.' },
      work_id: { type: 'string', description: 'Optional work ref (e.g. W1) or id; defaults to current turn work.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_ask_back.')
      const { sessionId, bot: sender } = caller
      const question = String(args?.question ?? '').trim()
      if (!question) throw new BotError('invalid', 'Write the question you need answered.')
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const resolved = explicit !== undefined
        ? resolveWork(explicit)
        : (() => {
            const w = resolveWorkForSession(sessionId, { ensureForeground: false })
            return w && w.kind !== 'foreground' ? resolveWork(w.workId) : undefined
          })()
      if (resolved === undefined) {
        const closed = explicit !== undefined ? closedWorkOf(explicit) : undefined
        if (closed !== undefined) throw new BotError('stale', `Work #${closed.ref ?? closed.id} is already ${closed.status}.`)
        throw new BotError('not-found', 'No open delegated work found for this turn.')
      }
      if (resolved.work.to !== sender.id) {
        throw new BotError('forbidden', `Work #${resolved.work.ref ?? resolved.id} is not assigned to you.`)
      }
      if (resolved.dbWork.meta?.pendingSessionBind) {
        throw new BotError('busy', 'The background session is still being prepared.')
      }
      if (resolved.dbWork.apiMeta?.origin === 'bot-handoff' && resolved.dbWork.sessionId !== sessionId) {
        throw new BotError('forbidden', 'Only the assigned background session can ask about this work.')
      }
      const callerBot = botOf?.(resolved.work.from)
      if (!callerBot) throw new BotError('not-found', 'The calling Bot is no longer on the team.')
      if (callerBot.private === true && callerBot.id !== sender.id) {
        throw new BotError('forbidden', 'Private Bots cannot be contacted by other Bots.')
      }
      if ((sender.private === true || resolved.dbWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound ask_back from a private Bot or privacy-scoped work requires user approval.')
      }
      const long = await spillLongMessage(question, `Question from ${sender.name}.txt`)
      const outcome = askBackWork(resolved.id, question, {
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'ask_back',
          askWork: resolved.id,
          ...(resolved.work.ref ? { workRef: resolved.work.ref } : {}),
          fromId: sender.id,
          fromName: sender.name,
          toId: callerBot.id,
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      if (outcome?.error === 'ask_cycle') {
        throw new BotError('conflict', `Cannot ask ${callerBot.name} back because it is already waiting on your question; ask the user instead.`)
      }
      if (outcome?.error !== undefined) {
        throw new BotError('conflict', `Cannot ask back on work #${resolved.work.ref ?? resolved.id}: ${outcome.error}.`)
      }
      await scheduler?.kickScheduler?.({ botId: callerBot.id, workId: outcome.targetWorkId })
      scheduler?.yieldToolTurn?.(exec, 'waiting_ask_back')
      onStateChanged?.()
      const ref = resolved.work.ref ? `#${resolved.work.ref}` : resolved.id
      return `Sent blocking question on work ${ref} to ${callerBot.name}. Your turn is paused until answered or cancelled.`
    },
  })

  const answerWorkTool = defineTool({
    name: 'omnimux_bot_answer_work',
    description: 'Save an answer to a teammate Bot\'s ask_back question on work you delegated (#W...) and check its current dispatch status.',
    parameters: {
      answer: { type: 'string', required: true, description: 'Decision or information needed to unblock the waiting Bot.' },
      work_id: { type: 'string', description: 'Optional work ref (e.g. W1) or id; defaults to the single waiting question.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_answer_work.')
      const { sessionId, bot: sender } = caller
      const answer = String(args?.answer ?? '').trim()
      if (!answer) throw new BotError('invalid', 'Write the answer to send.')
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const trigger = scheduler?.liveTurnInfo?.(sessionId)
      let resolved
      if (explicit !== undefined) {
        resolved = resolveWork(explicit)
      } else if (trigger?.askWork !== undefined) {
        resolved = resolveWork(trigger.askWork)
      } else {
        const waiting = needInputWorksFor(sender.id)
        if (waiting.length === 1) resolved = waiting[0]
        else if (waiting.length > 1) {
          throw new BotError('conflict', `Multiple works need your answer (${waiting.map(item => `#${item.work.ref ?? item.id}`).join(', ')}); pass work_id.`)
        }
      }
      if (resolved === undefined) {
        const closed = explicit !== undefined ? closedWorkOf(explicit) : undefined
        if (closed !== undefined) throw new BotError('stale', `Work #${closed.ref ?? closed.id} is already ${closed.status}.`)
        throw new BotError('not-found', 'No work is currently waiting for your answer.')
      }
      if (resolved.work.from !== sender.id) {
        throw new BotError('forbidden', `Work #${resolved.work.ref ?? resolved.id} was not delegated by you.`)
      }
      if (resolved.work.state !== 'need_input') {
        throw new BotError('conflict', `Work #${resolved.work.ref ?? resolved.id} is ${resolved.work.state}, not waiting for an answer.`)
      }
      const worker = botOf?.(resolved.work.to)
      if (!worker) throw new BotError('not-found', 'The assigned Bot is no longer on the team.')
      if (worker.private === true && worker.id !== sender.id) {
        throw new BotError('forbidden', 'Private Bots cannot be contacted by other Bots.')
      }
      if ((sender.private === true || resolved.dbWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound answer_work from a private Bot or privacy-scoped work requires user approval.')
      }
      const long = await spillLongMessage(answer, `Answer from ${sender.name}.txt`)
      const outcome = answerWork(resolved.id, long.text, {
        senderBotId: sender.id,
        senderAddress: foregroundAddress(sender.id),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'answer',
          work: resolved.id,
          ...(resolved.work.ref ? { workRef: resolved.work.ref } : {}),
          fromId: sender.id,
          fromName: sender.name,
          toId: worker.id,
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      if (outcome?.error !== undefined) {
        throw new BotError('conflict', `Could not answer work #${resolved.work.ref ?? resolved.id}: ${outcome.error}.`)
      }
      let dispatchError
      try {
        await scheduler?.kickScheduler?.({ botId: worker.id, workId: resolved.id, throwOnError: true })
      } catch (error) {
        dispatchError = error
        warn('omnimux-bots: answer saved but dispatch failed', error)
      }
      onStateChanged?.()
      const ref = resolved.work.ref ? `#${resolved.work.ref}` : resolved.id
      const current = coordDb()?.getWork(resolved.id)
      const warningSuffix = outcome.supersededWarning ? ` ${outcome.supersededWarning}` : ''
      const saved = `Answered ${worker.name} on work ${ref}. The answer was saved.${warningSuffix}`
      if (current?.status === 'failed') return `${saved} The work failed during dispatch.`
      if (current?.status === 'stopped' || current?.status === 'done') return `${saved} The work is ${current.status}.`
      if (current?.status === 'paused' || current?.status === 'needs_verification') return `${saved} The work needs review before it can continue.`
      if (dispatchError) return `${saved} Dispatch could not be confirmed. Check the work status before retrying.`
      if (current?.status === 'queued') return `${saved} The work is queued.`
      if (current?.status === 'running' && scheduler?.isWorkActive?.(current.workId)) return `${saved} The work is active and the answer is available in its inbox.`
      return `${saved} Waiting for the work to resume.`
    },
  })

  const cancelWorkTool = defineTool({
    name: 'omnimux_bot_cancel_work',
    description: 'Silently cancel an open, waiting, or paused work (#W... or Bot name). Aborts execution and logs reason without waking the target.',
    parameters: {
      target: { type: 'string', required: true, description: 'Work ref (e.g. W1), work id, or exact Bot name.' },
      reason: { type: 'string', description: 'Optional brief reason logged silently in target context.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_cancel_work.')
      const { sessionId, bot: sender } = caller
      const key = String(args?.target ?? '').trim()
      if (!key) throw new BotError('invalid', 'Specify a work ref (e.g. W1), work id, or Bot name to cancel.')
      const reason = String(args?.reason ?? '').trim()

      const byRef = resolveWork(key)
      let matches = []
      if (byRef !== undefined) {
        const fromBot = botOf?.(byRef.work.from)
        const toBot = botOf?.(byRef.work.to)
        if ((fromBot?.private === true && fromBot.id !== sender.id) || (toBot?.private === true && toBot.id !== sender.id)) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        if (byRef.work.from !== sender.id && !roster.isMain(sender.id)) {
          throw new BotError('forbidden', `Only the caller or a Main Bot can cancel work #${byRef.work.ref ?? byRef.id}.`)
        }
        matches = [byRef]
      } else {
        const closed = closedWorkOf(key)
        if (closed !== undefined) return `Work #${closed.ref ?? closed.id} is already ${closed.status}; nothing left to cancel.`
        const targetBot = roster.resolveBotRef(key)
        if (targetBot.private === true && targetBot.id !== sender.id) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        matches = openWorksBetween(sender.id, targetBot.id)
        if (matches.length === 0 && roster.isMain(sender.id) && hasCoordDb()) {
          matches = coordDb().listWorks({ botId: targetBot.id, activeOnly: true, limit: 100 })
            .filter(w => w.kind !== 'foreground' && w.originKind !== 'request_dedup')
            .map(w => resolveWork(w.workId))
            .filter(Boolean)
        }
        if (matches.some(item => {
          const fromBot = botOf?.(item.work.from)
          const toBot = botOf?.(item.work.to)
          return (fromBot?.private === true && fromBot.id !== sender.id) || (toBot?.private === true && toBot.id !== sender.id)
        })) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        if (matches.length === 0) return `No open delegated work for ${targetBot.name}; nothing to cancel.`
      }
      const callerWork = resolveWorkForSession(sessionId, { ensureForeground: false })
      if (
        (sender.private === true || callerWork?.privacyScoped === true || matches.some(m => m.dbWork?.privacyScoped === true))
        && !privacy?.isOutboundApproved?.(exec)
      ) {
        throw new BotError('forbidden', 'Outbound cancel_work from a private Bot or privacy-scoped work requires user approval.')
      }

      const cancelledRefs = []
      for (const item of matches) {
        const snap = cancelWork(item.id, { by: sender.id, reason, cascadeChildren: true })
        if (!snap) continue
        cancelledRefs.push(snap.ref ? `#${snap.ref}` : snap.id)
        await scheduler?.abortWorkExecution?.(item.id, { reason, by: sender.id, cascadeChildren: true }).catch(() => {})
        for (const childId of snap.stoppedChildren ?? []) {
          await scheduler?.abortWorkExecution?.(childId, { reason, by: sender.id, cascadeChildren: false }).catch(() => {})
        }
        if (snap.to && botOf?.(snap.to) && snap.state !== 'paused') {
          const noteText = reason || `Work ${snap.ref ? `#${snap.ref} ` : ''}was cancelled.`
          scheduler?.dispatchNote?.(
            `fg:${snap.to}`,
            `[Cancelled ${snap.ref ? `#${snap.ref}` : snap.id} by ${sender.name}]\n${noteText}`,
            {
              senderBotId: sender.id,
              senderAddress: foregroundAddress(sender.id),
              dedupKey: `cancel:${item.id}`,
              payload: { role: 'cancelled', workRef: snap.ref },
            },
          )
        }
      }
      await getBotTasks?.()?.flushSettled?.()
      void scheduler?.kickScheduler?.().catch(() => {})
      onStateChanged?.()
      return `Cancelled ${cancelledRefs.join(', ')} silently. Target Bot was not woken.`
    },
  })

  const noteTool = defineTool({
    name: 'omnimux_bot_note',
    description: 'Leave a zero-wake silent FYI note in another Bot\'s foreground inbox without waking it or requesting a reply.',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot id or name from omnimux_bot_list.' },
      note: { type: 'string', required: true, description: 'Factual note stored silently until the target Bot\'s next waking turn.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_note.')
      const { owner, bot: sender } = caller
      if (owner.room) {
        throw new BotError('forbidden', 'omnimux_bot_note is only available in private chats, not group rooms.')
      }
      const target = roster.resolveBotRef(String(args?.to ?? '').trim())
      if (target.id === sender.id) throw new BotError('invalid', 'You cannot leave a note for yourself.')
      if (target.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot receive notes from other Bots.')
      }
      const callerWork = resolveWorkForSession(caller.sessionId, { ensureForeground: false })
      if ((sender.private === true || callerWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound note from a private Bot or privacy-scoped work requires user approval.')
      }
      const rawNote = String(args?.note ?? '').trim()
      if (!rawNote) throw new BotError('invalid', 'Write a note to leave.')
      const long = await spillLongMessage(rawNote, `Note from ${sender.name}.txt`)
      const renderedText = `[Note from ${sender.name} | silent FYI]\n${long.text}`
      scheduler?.dispatchNote?.(`fg:${target.id}`, renderedText, {
        senderBotId: sender.id,
        senderAddress: foregroundAddress(sender.id),
        bodyPreview: headOf(long.text, 400),
        payload: {
          role: 'note',
          fromId: sender.id,
          fromName: sender.name,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      return `Left a silent note for ${target.name}. It was not woken and will read it on its next waking turn.`
    },
  })

  const hasIncomingOpenWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    const w = resolveWorkForSession(caller.sessionId, { ensureForeground: false })
    return Boolean(w && w.kind !== 'foreground' && !TERMINAL_STATUSES.has(w.status))
  }

  const canAnswerWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    const trigger = scheduler?.liveTurnInfo?.(caller.sessionId)
    if (trigger?.askWork !== undefined) return true
    return needInputWorksFor(caller.bot.id).length > 0
  }

  const canCancelWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    if (roster.isMain(caller.bot.id)) return true
    if (!hasCoordDb()) return false
    return coordDb().listCalls({ status: 'open', limit: 200 }).some(c => c.callerBotId === caller.bot.id)
  }

  const toolEntries = [
    {
      def: delegateTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        if (!caller) return false
        return !(caller.owner.task && caller.owner.task.roomId !== undefined)
      },
    },
    { def: askBackTool, when: ({ agent }) => hasIncomingOpenWork(agent) },
    { def: answerWorkTool, when: ({ agent }) => canAnswerWork(agent) },
    { def: cancelWorkTool, when: ({ agent }) => canCancelWork(agent) },
    {
      def: noteTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        return Boolean(caller && !caller.owner.room)
      },
    },
  ]

  const definitions = toolEntries.map(e => e.def)
  const disposers = typeof ctx.tools?.register === 'function'
    ? toolEntries.map(e => registerBotTool(ctx.tools, e.def, e.when))
    : []

  function close() {
    if (disposed) return
    disposed = true
    offSettled?.()
    for (const release of disposers.reverse()) {
      try { release?.() } catch {}
    }
    heldAnswers.clear()
    requests.clearCache()
  }

  return {
    definitions,
    requests,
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
    keepResultFile,
    readResultFile,
    spillLongMessage,
    pruneOrphanResultFiles,
    close,
  }
}
