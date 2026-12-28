import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  CLOCK_SOURCE_KINDS,
  CONTEXT_ONLY_SOURCE_KINDS,
  FORWARDED_UNKNOWN_SOURCE_KIND,
  GROUP_MEMORY_SOURCE,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_MEMORY_SOURCE,
  SOURCE_KIND,
  isClockSource,
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
  isSnapshotContextSource,
} from '../vendor/context-messages.js'
import { BotError } from './state.js'

export const BOTS_SOURCE_KIND = SOURCE_KIND
export const HANDOFF_ACK = 'Handed off cleanly; ready for the next step.'
export const TASK_FOLLOW_UP_DELIVERY_PREFIX = 'task-follow-up:'
export const DISPATCH_ACTIVATION_TIMEOUT_MS = 30_000
export const DISPATCH_FLUSH_TIMEOUT_MS = 10_000
export const SESSION_OBSERVATION_ABORT_MESSAGE = 'Reading session history timed out. Try again.'

export function serviceOf(ctx, name) {
  if (!ctx || typeof ctx !== 'object') return undefined
  const readDirect = () => {
    try {
      return ctx[name]
    } catch {
      return undefined
    }
  }
  try {
    const found = ctx.get?.(name)
    if (found !== undefined) return found
  } catch {
    return readDirect()
  }
  return readDirect()
}

export function isSessionObservationAbort(error) {
  let current = error
  for (let depth = 0; current && typeof current === 'object' && depth < 4; depth += 1) {
    if (current.code === 'SESSION_QUERY_ABORTED') return true
    if (typeof current.message === 'string' && /^session observation was aborted$/i.test(current.message.trim())) return true
    current = current.cause
  }
  return false
}

export function classifySessionError(error) {
  if (isSessionObservationAbort(error)) return 'unavailable'
  return typeof error?.code === 'string' && error.code !== '' ? error.code : undefined
}

export function positiveTimeoutMs(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.max(1, n) : fallback
}

export function dispatchStageTimeout(stage, sessionId, timeoutMs) {
  return Object.assign(
    new Error(`Dispatch ${stage} for ${sessionId} did not finish within ${timeoutMs}ms`),
    { code: 'coordination/dispatch-timeout', stage, sessionId, timeoutMs },
  )
}

/**
 * Bound an async dispatch stage by `timeoutMs` without leaking unhandled rejections
 * or cancelling background work when `degradeOnTimeout` is enabled.
 */
export function boundedDispatchStage(work, stage, sessionId, timeoutMs, options = {}) {
  const {
    degradeOnTimeout = false,
    signal,
    onTimeout,
    onLateRejection,
  } = options

  let workPromise
  if (typeof work === 'function') {
    try {
      workPromise = Promise.resolve(work())
    } catch (error) {
      return Promise.reject(error)
    }
  } else {
    workPromise = Promise.resolve(work)
  }

  if ((!Number.isFinite(timeoutMs) || timeoutMs <= 0) && !signal) {
    return workPromise
  }

  let settled = false
  let timedOut = false
  let timer
  let onAbort
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    }
    if (signal) {
      if (signal.aborted) {
        settled = true
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
        return
      }
      onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        timedOut = true
        cleanup()
        try { onTimeout?.({ stage, sessionId, timeoutMs }) } catch (err) {
          options.warn?.('omnimux-bots: dispatch timeout hook failed', err)
        }
        if (degradeOnTimeout) resolve(undefined)
        else reject(dispatchStageTimeout(stage, sessionId, timeoutMs))
      }, timeoutMs)
      timer.unref?.()
    }

    workPromise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (error) => {
        if (settled) {
          if (timedOut) {
            try { onLateRejection?.(error, { stage, sessionId, timeoutMs }) } catch (err) {
              options.warn?.('omnimux-bots: dispatch late rejection hook failed', err)
            }
          }
          return
        }
        settled = true
        cleanup()
        reject(error)
      },
    )
  })
}

export {
  CLOCK_SOURCE_KINDS,
  CONTEXT_ONLY_SOURCE_KINDS,
  FORWARDED_UNKNOWN_SOURCE_KIND,
  GROUP_MEMORY_SOURCE,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_MEMORY_SOURCE,
  SOURCE_KIND,
  isClockSource,
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
  isSnapshotContextSource,
}

const INTERRUPTED_TOOL_ERROR_CODES = new Set(['TOOL_OUTCOME_UNKNOWN', 'TOOL_NOT_STARTED'])

export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
}

/** Slice a string without splitting a UTF-16 surrogate pair at the trailing boundary. */
export function sliceSafe(text, limit) {
  const str = String(text ?? '')
  if (limit <= 0) return ''
  if (str.length <= limit) return str
  const last = str.charCodeAt(limit - 1)
  const next = str.charCodeAt(limit)
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    return str.slice(0, limit - 1)
  }
  return str.slice(0, limit)
}

/** Slice the trailing `limit` UTF-16 code units without splitting a surrogate pair at the start. */
export function sliceTailSafe(text, limit) {
  const str = String(text ?? '')
  if (limit <= 0) return ''
  if (str.length <= limit) return str
  let start = str.length - limit
  if (start > 0) {
    const first = str.charCodeAt(start)
    const prev = str.charCodeAt(start - 1)
    if (prev >= 0xd800 && prev <= 0xdbff && first >= 0xdc00 && first <= 0xdfff) {
      start += 1
    }
  }
  return str.slice(start)
}

export function headOf(text, limit = 2000) {
  return sliceSafe(text, limit)
}

/**
 * Format open `ask_back` questions visible to the caller scope.
 * Never leaks privacy-scoped, private, or cross-room questions into a group room,
 * and omits pending questions inside background task callers.
 */
export function formatPendingQuestionsSection(pending, { roomId, isTaskCaller = false, botOf } = {}) {
  if (isTaskCaller || !Array.isArray(pending) || pending.length === 0) return ''
  const visible = pending.filter((entry) => {
    const w = entry?.work ?? entry
    if (roomId !== undefined) {
      if (w?.privacyScoped === true || w?.visibility === 'private') return false
      if ((w?.roomId || undefined) !== roomId) return false
    }
    return true
  })
  if (visible.length === 0) return ''
  const lines = visible.map((entry) => {
    const w = entry?.work ?? entry
    const ref = w?.ref ? `#${w.ref}` : (w?.id ?? entry?.id ?? 'work')
    const fromBot = w?.to ? botOf?.(w.to) : undefined
    const fromName = fromBot?.name ?? w?.to ?? 'teammate'
    const rawQ = String(entry?.wait?.meta?.question ?? w?.question ?? '').replace(/\s+/g, ' ').trim()
    const excerpt = rawQ.length > 120 ? `${sliceSafe(rawQ, 117)}...` : rawQ
    return `- ${ref} (from ${fromName})${excerpt ? `: ${excerpt}` : ''} — use omnimux_bot_answer_work`
  })
  return `\n\nPending questions awaiting your answer:\n${lines.join('\n')}`
}

/**
 * Return the target work revision associated with a coordination inbox item,
 * falling back to payload.askedRevision when resolveWait stores it in payload.
 */
export function targetRevisionOf(msg) {
  if (Number.isInteger(msg?.targetRevision)) return msg.targetRevision
  if (Number.isInteger(msg?.payload?.askedRevision)) return msg.payload.askedRevision
  return undefined
}

/**
 * Read a bounded paginated slice of inbox messages for a work without silently
 * truncating long histories at a small first-page limit.
 */
export function listWorkInbox(db, workId, { afterSeq = 0, pageSize = 500, maxPages = 10 } = {}) {
  if (!db || typeof db.listInbox !== 'function' || typeof workId !== 'string' || !workId) return []
  const out = []
  let cursor = Math.max(0, Math.trunc(afterSeq))
  for (let page = 0; page < maxPages; page++) {
    const batch = db.listInbox(workId, { afterSeq: cursor, limit: pageSize })
    if (!Array.isArray(batch) || batch.length === 0) break
    out.push(...batch)
    if (batch.length < pageSize) break
    const lastSeq = batch[batch.length - 1]?.seq
    if (!Number.isInteger(lastSeq) || lastSeq <= cursor) break
    cursor = lastSeq
  }
  return out
}

/**
 * Detect whether an answer or unread inbox item is replying against a superseded
 * revision on the same work when a newer revision arrived from another actor.
 */
export function detectSupersededRevisionWarning({
  work,
  answeredSeq,
  answeredRevision,
  inboxMessages = [],
  unreadMessages = [],
  senderBotId,
} = {}) {
  if (!work || !Number.isInteger(work.revision)) return undefined
  const refLabel = work.workRef ? `#${work.workRef}` : work.workId
  const sameWorkMsgs = (Array.isArray(inboxMessages) ? inboxMessages : [])
    .filter(m => m && (!m.workId || m.workId === work.workId))
  const sameWorkUnread = (Array.isArray(unreadMessages) ? unreadMessages : [])
    .filter(m => m && (!m.workId || m.workId === work.workId))

  const hasNewerRevisionFromOther = sameWorkMsgs.some((msg) => {
    if (msg.kind !== 'revise') return false
    if (senderBotId !== undefined && msg.senderBotId === senderBotId) return false
    const newerBySeq = Number.isInteger(answeredSeq) && Number.isInteger(msg.seq) && msg.seq > answeredSeq
    const newerByRev = Number.isInteger(answeredRevision)
      && (Number.isInteger(msg.targetRevision) ? msg.targetRevision > answeredRevision : work.revision > answeredRevision)
    return newerBySeq || newerByRev
  })
  if (hasNewerRevisionFromOther) {
    return `[Warning: revision #${work.revision} arrived on work ${refLabel} after the earlier message; verify against the latest instructions.]`
  }

  const hasSupersededUnread = sameWorkUnread.some((msg) => {
    const rev = targetRevisionOf(msg)
    if (!Number.isInteger(rev) || rev >= work.revision) return false
    if (senderBotId !== undefined && msg.senderBotId === senderBotId) return false
    if (sameWorkMsgs.length > 0) {
      return sameWorkMsgs.some(m =>
        m.kind === 'revise'
        && (m.targetRevision ?? work.revision) > rev
        && m.senderBotId !== msg.senderBotId,
      )
    }
    return true
  })
  if (hasSupersededUnread) {
    return `[Warning: revision #${work.revision} arrived on work ${refLabel} after the earlier message; verify against the latest instructions.]`
  }
  return undefined
}

export function isWakingMessage(msg) {
  const src = msg?.source
  if (src === undefined || src === null) return true
  return !isContextOnlySource(src)
}

function sanitizeJsonObject(obj) {
  if (!obj || typeof obj !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

export function createBotUserMessage({ text, content, source } = {}) {
  const parts = Array.isArray(content) && content.length > 0
    ? content
    : [{ type: 'text', text: String(text ?? '') }]
  const cleanedSource = sanitizeJsonObject(source)
  const rawKind = typeof cleanedSource.kind === 'string' && cleanedSource.kind.trim() !== '' && cleanedSource.kind !== 'plugin'
    ? cleanedSource.kind
    : BOTS_SOURCE_KIND
  const frozenSource = Object.freeze({
    ...cleanedSource,
    kind: rawKind,
  })
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze(parts.map(p => (p && typeof p === 'object' ? Object.freeze({ ...p }) : p))),
    source: frozenSource,
  })
}

const matchesIdempotency = (source, key) => {
  if (!source || typeof key !== 'string' || key === '') return false
  return source.idempotencyKey === key || source.rpcId === key || source.exchangeId === key
}

export const isNotFoundSessionError = (error) => (
  error?.code === 'session/not-found'
  || error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND'
  || error?.name === 'WorkspaceUnknownSessionError'
  || error?.name === 'SessionPersistenceNotFoundError'
)

export const isCorruptSessionError = (error) => (
  error?.code === 'SESSION_QUERY_CORRUPT_SESSION'
  || error?.code === 'session/log_unreadable'
  || error?.code === 'EACCES'
  || error?.code === 'EPERM'
  || error?.name === 'SessionPersistenceCorruptionError'
)

// Count native and nested calls the same way for a live failure and a saved receipt.
export function createTurnToolTracker() {
  let currentToolCalls = 0
  const openTools = new Map()
  const openToolTimes = new Map()
  const explicitInterruptedTools = []

  const collectInterruptedTools = () => [...explicitInterruptedTools, ...openTools.values()]
  const directKey = id => id == null ? undefined : JSON.stringify([id])
  const dispatchKey = data => data?.parentCallId && data.subCallId
    ? JSON.stringify([data.parentCallId, data.subCallId])
    : undefined

  function observe(event) {
    if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
      currentToolCalls += 1
      const callId = event.type === 'tool/ptc-dispatch-start' ? dispatchKey(event.data) : directKey(event.data?.callId)
      const key = callId ?? Symbol()
      openTools.set(key, String(event.data?.name ?? 'tool'))
      openToolTimes.set(key, Number.isFinite(event.time) ? event.time : Date.now())
    } else if (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch') {
      if (event.surfaceOp === 'replace' || event.surfaceOp?.op === 'replace') return
      const callId = event.type === 'tool/ptc-dispatch'
        ? dispatchKey(event.data)
        : directKey(event.data?.message?.toolCallId ?? event.data?.message?.source?.callId ?? event.data?.callId)
      const toolName = (callId !== undefined ? openTools.get(callId) : undefined)
        ?? event.data?.message?.source?.toolName
        ?? event.data?.name
        ?? 'tool'
      if (callId !== undefined) {
        openTools.delete(callId)
        openToolTimes.delete(callId)
      }
      const errCode = event.data?.error?.code
      if (typeof errCode === 'string' && INTERRUPTED_TOOL_ERROR_CODES.has(errCode)) {
        explicitInterruptedTools.push(String(toolName))
      }
    }
  }
  const activeTool = () => {
    const entries = [...openTools.entries()]
    if (entries.length === 0) return undefined
    const [key, name] = entries[entries.length - 1]
    const since = openToolTimes.get(key)
    return { name, ...(Number.isFinite(since) ? { since } : {}) }
  }
  return { observe, get count() { return currentToolCalls }, interrupted: collectInterruptedTools, activeTool }
}

/**
 * Pure D2 delivery status inspector over a session's event log (+ optional live inbox).
 * Matches DSH 0.2.3-alpha.2 event schema:
 * - `agent/inbox/spliced`: `{ target: 'next-step' | 'next-turn' | 'note', start, removedCount, inserted, outcome }`
 * - `session/end-seed`: `{ inherited: true }` clears inherited `note` queue across fork boundary
 * - `tool/result`: `data.message.source.callId` and `data.error?.code`
 */
export function inspectDeliveryStatusFromEvents(events, query, options = {}) {
  const inheritedCount = Number.isInteger(options.inheritedEventCount) && options.inheritedEventCount > 0
    ? options.inheritedEventCount
    : 0
  const liveStatus = options.liveStatus
  const liveInbox = options.liveInbox
  const wantedKey = typeof query?.idempotencyKey === 'string' && query.idempotencyKey !== '' ? query.idempotencyKey : undefined
  const wantedTurn = Number.isInteger(query?.turn) ? query.turn : undefined
  const allEvents = Array.isArray(events) ? events : []

  const findInLiveInbox = () => {
    if (!wantedKey || !liveInbox) return undefined
    for (const bucket of [liveInbox.nextStep, liveInbox.nextTurn, liveInbox.notes, liveInbox.note]) {
      for (const msg of Array.isArray(bucket) ? bucket : []) {
        if (matchesIdempotency(msg?.source, wantedKey)) return msg
      }
    }
    return undefined
  }

  const queues = {
    'next-step': [],
    'next-turn': [],
    note: [],
  }

  let matchedMessageId
  let state = 'not_found'
  let consumed = false
  let targetTurn = wantedTurn
  let currentTurn
  let currentTurnStartSeq
  let currentAssistantTexts = []
  let tools = createTurnToolTracker()
  let boundTurnSummary

  const finalizeBoundTurn = (reason, endSeq) => {
    const kind = reason?.kind
    const interruptedTools = tools.interrupted()
    const assistantText = currentAssistantTexts.join('\n\n').trim() || undefined
    if (kind === 'completed' || kind === 'yielded' || kind === 'max-tokens') {
      boundTurnSummary = {
        status: 'completed',
        consumed,
        ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
        ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
        turn: currentTurn,
        turnStartSeq: currentTurnStartSeq,
        turnEndSeq: endSeq,
        turnEndKind: kind,
        yielded: kind === 'yielded',
        ...(kind === 'yielded' && reason?.reason ? { yieldReason: reason.reason } : {}),
        ...(assistantText !== undefined ? { assistantText } : {}),
        toolCalls: tools.count,
        interruptedTools,
      }
    } else if (kind === 'error' || kind === 'blocked') {
      boundTurnSummary = {
        status: 'failed',
        consumed,
        ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
        ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
        turn: currentTurn,
        turnStartSeq: currentTurnStartSeq,
        turnEndSeq: endSeq,
        turnEndKind: kind,
        ...(reason?.error !== undefined ? { error: reason.error } : {}),
        ...(assistantText !== undefined ? { assistantText } : {}),
        toolCalls: tools.count,
        interruptedTools,
      }
    } else {
      boundTurnSummary = {
        status: 'aborted',
        consumed,
        ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
        ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
        turn: currentTurn,
        turnStartSeq: currentTurnStartSeq,
        turnEndSeq: endSeq,
        turnEndKind: kind,
        ...(reason?.reason?.kind ? { cancelCause: reason.reason.kind } : {}),
        ...(assistantText !== undefined ? { assistantText } : {}),
        toolCalls: tools.count,
        interruptedTools,
      }
    }
  }

  for (let index = 0; index < allEvents.length; index += 1) {
    const event = allEvents[index]
    if (!event || typeof event !== 'object') continue
    const ownEvent = index >= inheritedCount

    if (event.type === 'session/end-seed' && event.data?.inherited === true) {
      queues.note.length = 0
      continue
    }

    if (event.type === 'agent/inbox/spliced' || event.type === 'agent/inbox/note-spliced') {
      const targetName = event.type === 'agent/inbox/note-spliced' ? 'note' : event.data?.target
      const queue = queues[targetName]
      const inserted = Array.isArray(event.data?.inserted) ? event.data.inserted : []
      let removed = []
      if (queue !== undefined) {
        const start = Number.isInteger(event.data?.start) && event.data.start >= 0 ? event.data.start : 0
        const removedCount = Number.isInteger(event.data?.removedCount) && event.data.removedCount >= 0 ? event.data.removedCount : 0
        removed = queue.splice(start, removedCount, ...inserted)
      }
      if (ownEvent && wantedKey !== undefined) {
        for (const msg of removed) {
          if (matchesIdempotency(msg?.source, wantedKey) || (matchedMessageId !== undefined && msg?.id === matchedMessageId)) {
            matchedMessageId ??= msg.id
            if (!consumed) {
              if (event.data?.outcome === 'canceled' || event.data?.outcome === 'cancelled') {
                state = 'aborted'
              } else if (currentTurn !== undefined) {
                targetTurn = currentTurn
                state = 'claimed'
              }
            }
          }
        }
        for (const msg of inserted) {
          if (matchesIdempotency(msg?.source, wantedKey)) {
            // DSH can return an unopened claim before an error/cancellation,
            // or restore it after persisting an interruption on attachment.
            const sameClaim = !consumed && msg.id && matchedMessageId === msg.id
            const returned = sameClaim && currentTurn !== undefined && targetTurn === currentTurn
            if (returned) targetTurn = undefined
            if (sameClaim && boundTurnSummary?.turnEndKind === 'interrupted') boundTurnSummary = undefined
            matchedMessageId = msg.id
            if (!consumed) state = returned ? 'returned' : 'queued'
          }
        }
      }
      continue
    }

    if (!ownEvent) continue

    if (event.type === 'turn/start') {
      currentTurn = event.data?.turn
      currentTurnStartSeq = event.seq
      currentAssistantTexts = []
      tools = createTurnToolTracker()
      if (wantedTurn !== undefined && currentTurn === wantedTurn) {
        state = 'running'
        consumed = true
      }
      continue
    }

    if (event.type === 'user/message') {
      const src = event.data?.source
      if (wantedKey !== undefined && matchesIdempotency(src, wantedKey)) {
        consumed = true
        state = 'running'
        if (currentTurn !== undefined) targetTurn = currentTurn
      }
      continue
    }

    if (currentTurn !== undefined && (targetTurn === currentTurn || wantedTurn === currentTurn)) {
      tools.observe(event)
      if (event.type === 'assistant/message') {
        const text = textOf(event.data?.message?.content).trim()
        if (text !== '') currentAssistantTexts.push(text)
      }
    }

    if (event.type === 'turn/end') {
      if (targetTurn !== undefined && currentTurn === targetTurn) {
        finalizeBoundTurn(event.data?.reason, event.seq)
        // Turn numbers can repeat across driver lifetimes. A later turn
        // must present the same delivery key to replace this receipt.
        if (wantedKey !== undefined) targetTurn = undefined
      }
      currentTurn = undefined
    }
  }

  if (boundTurnSummary !== undefined) return boundTurnSummary

  if (currentTurn !== undefined && (targetTurn === currentTurn || wantedTurn === currentTurn)) {
    const assistantText = currentAssistantTexts.join('\n\n').trim() || undefined
    if (liveStatus !== 'running') {
      return {
        status: 'aborted',
        consumed,
        ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
        ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
        turn: currentTurn,
        turnStartSeq: currentTurnStartSeq,
        cancelCause: 'interrupted',
        ...(assistantText !== undefined ? { assistantText } : {}),
        toolCalls: tools.count,
        interruptedTools: tools.interrupted(),
      }
    }
    return {
      status: 'running',
      consumed,
      ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
      ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
      turn: currentTurn,
      turnStartSeq: currentTurnStartSeq,
      ...(assistantText !== undefined ? { assistantText } : {}),
      toolCalls: tools.count,
      interruptedTools: [],
    }
  }

  const liveMsg = findInLiveInbox()
  if (liveMsg !== undefined) {
    return {
      status: 'queued',
      ...(state === 'returned' ? { claimReturned: true } : {}),
      consumed: false,
      messageId: liveMsg.id,
      ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
      toolCalls: 0,
      interruptedTools: [],
    }
  }

  if (state === 'queued' || state === 'returned' || state === 'aborted') {
    return {
      status: state === 'returned' ? 'queued' : state,
      ...(state === 'returned' ? { claimReturned: true } : {}),
      consumed: false,
      ...(matchedMessageId !== undefined ? { messageId: matchedMessageId } : {}),
      ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
      toolCalls: 0,
      interruptedTools: [],
    }
  }

  return {
    status: 'not_found',
    consumed: false,
    ...(wantedKey !== undefined ? { idempotencyKey: wantedKey } : {}),
    toolCalls: 0,
    interruptedTools: [],
  }
}

/**
 * Fail-closed check for persisted session logs on disk so corrupt/EACCES JSONL
 * files never masquerade as `not_found`.
 */
export function hasPersistedSessionFileOnDisk(dshHome, sessionId, { sessionPersistenceRoot, home } = {}) {
  if (typeof sessionId !== 'string' || sessionId === '') return false
  const roots = new Set()
  if (typeof sessionPersistenceRoot === 'string' && sessionPersistenceRoot !== '') roots.add(sessionPersistenceRoot)
  if (typeof dshHome === 'string' && dshHome !== '') roots.add(join(dshHome, 'sessions'))
  if (typeof home === 'string' && home !== '') {
    roots.add(join(home, 'sessions'))
    roots.add(join(dirname(home), 'sessions'))
  }
  const matchesSessionFile = (name) => (
    name === `${sessionId}.jsonl`
    || name.startsWith(`${sessionId}.jsonl.`)
    || name.endsWith(`-${sessionId}.jsonl`)
    || name.endsWith(`_${sessionId}.jsonl`)
    || name.includes(`-${sessionId}.jsonl.`)
    || name.includes(`_${sessionId}.jsonl.`)
  )
  const hasJsonlInDir = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).some(
        item => item.isFile() && (item.name.endsWith('.jsonl') || item.name.includes('.jsonl.')),
      )
    } catch (err) {
      return err?.code === 'EACCES' || err?.code === 'EPERM'
    }
  }
  const scanDir = (dir, depth) => {
    if (depth > 3 || !existsSync(dir)) return false
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      return err?.code === 'EACCES' || err?.code === 'EPERM'
    }
    for (const entry of entries) {
      if (entry.isFile() && matchesSessionFile(entry.name)) return true
      if (entry.isDirectory()) {
        const full = join(dir, entry.name)
        if (entry.name === sessionId && hasJsonlInDir(full)) return true
        if (scanDir(full, depth + 1)) return true
      }
    }
    return false
  }
  for (const root of roots) {
    if (scanDir(root, 0)) return true
  }
  return false
}

// Single-flight coalescing for cold `sessionQuery.observeSession` reads, scoped per
// `sessionQuery` service instance so concurrent cold misses share one parse while honoring
// each caller's independent AbortSignal.
const coldObservationsByQuery = new WeakMap() // sessionQuery -> Map<sessionId, flight>

function abortedObservationResult(signal) {
  return {
    status: 'error',
    error: Object.assign(new Error('session observation was aborted'), {
      code: 'SESSION_QUERY_ABORTED',
      cause: signal?.reason,
    }),
  }
}

function liveSessionEvents(ctx, sessionId) {
  const agentsSvc = serviceOf(ctx, 'agents')
  const sessionsSvc = serviceOf(ctx, 'sessions')
  const liveAgent = agentsSvc?.get?.(sessionId)
  const liveSession = liveAgent?.session ?? sessionsSvc?.get?.(sessionId)
  if (typeof liveSession?.snapshotEvents === 'function') {
    return {
      liveAgent,
      liveSession,
      events: liveSession.snapshotEvents(),
      inheritedEventCount: liveSession.inheritedEventCount ?? 0,
      live: true,
    }
  }
  if (Array.isArray(liveSession?.events)) {
    return {
      liveAgent,
      liveSession,
      events: liveSession.events,
      inheritedEventCount: liveSession.inheritedEventCount ?? 0,
      live: true,
    }
  }
  return { liveAgent, liveSession, events: undefined, inheritedEventCount: 0, live: false }
}

function awaitColdObservationFlight(ctx, flightsMap, sessionId, flight, signal) {
  if (signal?.aborted) return Promise.resolve(abortedObservationResult(signal))
  flight.waiters += 1
  return new Promise((resolve) => {
    let settled = false
    let onAbort
    const release = () => {
      if (settled) return
      settled = true
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      flight.waiters -= 1
      if (flight.waiters <= 0 && !flight.done) {
        flight.done = true
        if (flightsMap.get(sessionId) === flight) flightsMap.delete(sessionId)
        try { flight.controller.abort(signal?.reason) } catch (err) {
          serviceOf(ctx, 'logger')?.warn?.('omnimux-bots: aborting cold observation failed', err)
        }
      }
    }
    onAbort = signal ? () => {
      release()
      resolve(abortedObservationResult(signal))
    } : null
    if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true })
    flight.promise.then((result) => {
      if (settled) return
      release()
      resolve(result)
    })
  })
}

async function observeColdSessionCoalesced(ctx, sessionQuery, sessionId, signal) {
  if (signal?.aborted) return abortedObservationResult(signal)
  let flightsMap = coldObservationsByQuery.get(sessionQuery)
  if (flightsMap === undefined) {
    flightsMap = new Map()
    coldObservationsByQuery.set(sessionQuery, flightsMap)
  }
  let flight = flightsMap.get(sessionId)
  if (flight === undefined || flight.query !== sessionQuery || flight.done) {
    const controller = new AbortController()
    flight = { query: sessionQuery, controller, waiters: 0, done: false, promise: null }
    flightsMap.set(sessionId, flight)
    const currentFlight = flight
    currentFlight.promise = (async () => {
      let obs
      try {
        obs = await sessionQuery.observeSession(sessionId, { projectionMode: 'none', signal: controller.signal })
        const events = Array.isArray(obs?.events)
          ? [...obs.events]
          : (Array.isArray(obs?.records) ? obs.records.map(r => r.event) : [])
        const source = obs?.source === 'prepared' ? 'persisted' : (obs?.source === 'live' ? 'live' : 'unknown')
        return {
          status: 'ok',
          events,
          inheritedEventCount: obs?.inheritedEventCount ?? 0,
          source,
          rawSource: obs?.source,
        }
      } catch (error) {
        return { status: 'error', error }
      } finally {
        currentFlight.done = true
        if (flightsMap.get(sessionId) === currentFlight) {
          flightsMap.delete(sessionId)
        }
        try { obs?.[Symbol.dispose]?.() } catch (err) {
          serviceOf(ctx, 'logger')?.warn?.('omnimux-bots: disposing cold observation failed', err)
        }
      }
    })()
  }
  const shared = await awaitColdObservationFlight(ctx, flightsMap, sessionId, flight, signal)
  if (shared.status === 'ok' || (shared.status === 'error' && isNotFoundSessionError(shared.error))) {
    const newer = liveSessionEvents(ctx, sessionId)
    if (Array.isArray(newer.events)) {
      return {
        status: 'ok',
        events: [...newer.events],
        inheritedEventCount: newer.inheritedEventCount,
        source: 'live',
        rawSource: 'live',
      }
    }
  }
  return shared
}

export async function queryDeliveryStatus(ctx, sessionId, query, { dshHome, home, liveStatus, signal } = {}) {
  if (typeof sessionId !== 'string' || sessionId === '') {
    return { status: 'not_found', consumed: false, toolCalls: 0, interruptedTools: [] }
  }
  const persistenceRoot = serviceOf(ctx, 'sessionPersistence')?.root
  const failUnreadable = (error) => {
    throw Object.assign(
      new Error(`Persisted session log for ${sessionId} exists on disk but could not be read/indexed`),
      { code: 'session/log_unreadable', cause: error },
    )
  }
  const handleNotFound = (error) => {
    if (hasPersistedSessionFileOnDisk(dshHome, sessionId, { sessionPersistenceRoot: persistenceRoot, home })) {
      failUnreadable(error)
    }
    return { status: 'not_found', consumed: false, toolCalls: 0, interruptedTools: [] }
  }

  const agentsSvc = serviceOf(ctx, 'agents')
  const sessionsSvc = serviceOf(ctx, 'sessions')
  const liveAgent = agentsSvc?.get?.(sessionId)
  const effectiveLiveStatus = liveStatus ?? (liveAgent ? liveAgent.status : 'idle')
  const liveSession = liveAgent?.session ?? sessionsSvc?.get?.(sessionId)
  const inspect = async (events, inheritedEventCount, live) => {
    const receipt = inspectDeliveryStatusFromEvents(events, query, {
      inheritedEventCount, liveStatus: effectiveLiveStatus, liveInbox: liveAgent?.inbox,
    })
    // The live cut can include turn/end before the JSONL writer drains it.
    // Flush the exact session after taking the cut, never a replacement.
    if (live && receipt.consumed && ['completed', 'failed'].includes(receipt.status)) {
      if (!liveSession || await sessionsSvc?.flush?.(liveSession) !== true) {
        throw Object.assign(new Error('Could not confirm persistence of the original turn.'), { code: 'session/flush_unconfirmed' })
      }
      signal?.throwIfAborted?.()
    }
    return receipt
  }
  if (typeof liveAgent?.session?.snapshotEvents === 'function') {
    return inspect(liveSession.snapshotEvents(), liveSession.inheritedEventCount ?? 0, true)
  }
  if (Array.isArray(liveAgent?.session?.events)) {
    return inspect(liveSession.events, liveSession.inheritedEventCount ?? 0, true)
  }

  const sessionQuery = serviceOf(ctx, 'sessionQuery')
  if (typeof sessionQuery?.observeSession === 'function') {
    let obs
    try {
      obs = await sessionQuery.observeSession(sessionId, { projectionMode: 'none', signal })
      signal?.throwIfAborted?.()
      const events = Array.isArray(obs?.events)
        ? obs.events
        : (Array.isArray(obs?.records) ? obs.records.map(r => r.event) : [])
      return inspect(events, obs?.inheritedEventCount ?? 0, obs?.source === 'live')
    } catch (error) {
      if (isCorruptSessionError(error)) failUnreadable(error)
      if (isNotFoundSessionError(error)) return handleNotFound(error)
      if (isSessionObservationAbort(error)) {
        throw new BotError('unavailable', SESSION_OBSERVATION_ABORT_MESSAGE, {
          details: { reason: 'observation-aborted' },
          cause: error,
        })
      }
      throw error
    } finally {
      obs?.[Symbol.dispose]?.()
    }
  }

  const sessionController = serviceOf(ctx, 'sessionController')
  if (typeof sessionController?.events === 'function') {
    const pages = []
    let beforeSeq
    const readSignal = signal ?? AbortSignal.timeout(20_000)
    try {
      for (let i = 0; i < 20; i += 1) {
        const { events, hasMore } = await readSessionHistoryPage(sessionController, sessionId, {
          signal: readSignal, beforeSeq, maxMessages: 200,
        })
        if (events.length > 0) pages.push(events)
        if (!hasMore || events.length === 0) break
        beforeSeq = events[0].seq
      }
    } catch (error) {
      if (isCorruptSessionError(error)) failUnreadable(error)
      if (isNotFoundSessionError(error)) return handleNotFound(error)
      throw error
    }
    return inspect(pages.reverse().flat(), 0, Boolean(liveSession))
  }

  return handleNotFound(new Error('No sessionQuery available'))
}

/** Read a passive Alpha history page with the caller's exact sequence bounds. */
export async function readSessionHistoryPage(controller, sessionId, { signal, throughSeq, beforeSeq, maxMessages }) {
  const readSignal = signal ?? AbortSignal.timeout(20_000)
  const page = await controller.events({
    address: { kind: 'session', sessionId },
    ...(throughSeq === undefined ? {} : { throughSeq }),
    ...(beforeSeq === undefined ? {} : { beforeSeq }),
    maxMessages,
  }, readSignal)
  readSignal.throwIfAborted()
  return { events: page.records.map(record => record.event), hasMore: page.hasMore }
}

export async function readSessionEvidence(ctx, sessionId, signal) {
  if (typeof sessionId !== 'string' || sessionId === '') return { status: 'not_found', events: [] }
  const { liveSession, events: liveEvents, inheritedEventCount } = liveSessionEvents(ctx, sessionId)
  if (Array.isArray(liveEvents)) {
    return { status: 'ok', events: liveEvents, inheritedEventCount }
  }
  const sessionQuery = serviceOf(ctx, 'sessionQuery')
  if (typeof sessionQuery?.observeSession === 'function') {
    if (liveSession === undefined) {
      const shared = await observeColdSessionCoalesced(ctx, sessionQuery, sessionId, signal)
      if (shared.status === 'ok') {
        return {
          status: 'ok',
          events: [...shared.events],
          inheritedEventCount: shared.inheritedEventCount ?? 0,
        }
      }
      if (isNotFoundSessionError(shared.error)) return { status: 'not_found', events: [] }
      return { status: 'error', error: shared.error }
    }
    let obs
    try {
      obs = await sessionQuery.observeSession(sessionId, { projectionMode: 'none', signal })
      signal?.throwIfAborted?.()
      const events = Array.isArray(obs?.events)
        ? obs.events
        : (Array.isArray(obs?.records) ? obs.records.map(r => r.event) : [])
      return { status: 'ok', events, inheritedEventCount: obs?.inheritedEventCount ?? 0 }
    } catch (error) {
      if (isNotFoundSessionError(error)) return { status: 'not_found', events: [] }
      return { status: 'error', error }
    } finally {
      obs?.[Symbol.dispose]?.()
    }
  }
  return { status: 'not_found', events: [] }
}

/**
 * Deliver a prompt/message to a DSH Session with clean pre-enqueue rollback vs
 * post-enqueue durability preservation (`error.delivered = true`).
 */
export async function deliverPrompt(ctx, {
  sessionId,
  requestId,
  text,
  content,
  mode = 'queue',
  source,
  signal,
  canSend,
  flush = true,
  activationTimeoutMs,
  flushTimeoutMs,
} = {}) {
  signal?.throwIfAborted?.()
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new BotError('invalid', 'Delivery sessionId must be a non-empty string.')
  }
  const parts = Array.isArray(content) && content.length > 0
    ? content
    : [{ type: 'text', text: String(text ?? '') }]
  const agentsSvc = serviceOf(ctx, 'agents')
  const sessionController = serviceOf(ctx, 'sessionController')
  const sessionsSvc = serviceOf(ctx, 'sessions')
  const liveAgent = agentsSvc?.get?.(sessionId)
  const resolved = liveAgent
    ? { agent: liveAgent }
    : await boundedDispatchStage(
      () => sessionController?.resolveAgent?.(sessionId),
      'session activation',
      sessionId,
      activationTimeoutMs,
      { signal },
    )
  const agent = resolved?.agent

  // Resolving a cold driver may outlive the claim or the startup deadline.
  signal?.throwIfAborted?.()
  if (canSend && !canSend()) throw new Error('Delivery claim is no longer active')
  const canDirectInbox = agent && (mode === 'steer'
    ? typeof agent.steer === 'function'
    : typeof agent.followup === 'function')

  let receipt
  if (canDirectInbox) {
    const msg = createBotUserMessage({
      content: parts,
      source: {
        ...(source ?? {}),
        kind: source?.kind && source.kind !== 'plugin' ? source.kind : BOTS_SOURCE_KIND,
        idempotencyKey: requestId,
        rpcId: requestId,
      },
    })
    if (mode === 'steer') agent.steer(msg, { idempotencyKey: requestId })
    else agent.followup(msg, { idempotencyKey: requestId })
    receipt = { accepted: true, messageId: msg.id, mode, via: 'agent' }
  } else {
    await sessionController.prompt({ sessionId, requestId, mode, content: parts }, signal)
    receipt = { accepted: true, mode, via: 'controller' }
  }

  if (!flush) return receipt
  try {
    const session = canDirectInbox ? agent.session : sessionsSvc?.get?.(sessionId)
    // The pinned SessionStore returns false when no durability listener ran.
    const confirmed = session && await boundedDispatchStage(
      () => sessionsSvc?.flush?.(session),
      'flush',
      sessionId,
      flushTimeoutMs,
      { signal },
    ) === true
    return confirmed ? receipt : { ...receipt, durabilityUnconfirmed: true }
  } catch (cause) {
    // The inbox may already be executing this input. Preserve its acceptance
    // even when a flush listener rejects with a non-Error or frozen value.
    throw Object.assign(new Error('Could not confirm persistence of the accepted Bot delivery.', { cause }), {
      delivered: true,
      code: cause?.code,
    })
  }
}

// resolveAgent attaches an idle driver without waking its restored inbox.
// Re-arm only that exact queued item, with its original identity and key.
export async function wakeSingleQueuedInput(ctx, sessionId, key, expectedId, beforeWake) {
  if (typeof sessionId !== 'string' || sessionId === '') return false
  const agent = serviceOf(ctx, 'agents')?.get?.(sessionId)
  if (agent?.status !== 'idle' || agent.session?.header?.id !== sessionId) return false
  const { inbox } = agent
  // A wake appends the message, then consumes all steering plus the first
  // queued turn. Removing and re-adding one of several items changes order.
  if (!Array.isArray(inbox?.nextStep) || !Array.isArray(inbox.nextTurn) ||
      inbox.nextStep.length + inbox.nextTurn.length !== 1) return false
  const matches = m => m?.source?.idempotencyKey === key || m?.source?.rpcId === key
  const step = inbox?.nextStep?.find(matches)
  const item = step ?? inbox?.nextTurn?.find(matches)
  const send = step ? agent.steer : agent.followup
  if (!item?.id || (expectedId && item.id !== expectedId) || typeof send !== 'function') return false
  if ((beforeWake && !beforeWake()) || !inbox.remove?.(item.id)) return false
  send.call(agent, item)
  return await serviceOf(ctx, 'sessions')?.flush?.(agent.session) === true
}
