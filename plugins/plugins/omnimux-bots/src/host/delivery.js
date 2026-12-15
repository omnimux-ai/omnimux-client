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

export const BOTS_SOURCE_KIND = SOURCE_KIND
export const HANDOFF_ACK = 'Handed off cleanly; ready for the next step.'
export const TASK_FOLLOW_UP_DELIVERY_PREFIX = 'task-follow-up:'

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

export function headOf(text, limit = 2000) {
  const str = String(text ?? '')
  return str.length <= limit ? str : str.slice(0, limit)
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
      openTools.set(callId ?? Symbol(), String(event.data?.name ?? 'tool'))
    } else if (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch') {
      const callId = event.type === 'tool/ptc-dispatch'
        ? dispatchKey(event.data)
        : directKey(event.data?.message?.source?.callId ?? event.data?.callId)
      const toolName = (callId !== undefined ? openTools.get(callId) : undefined)
        ?? event.data?.message?.source?.toolName
        ?? event.data?.name
        ?? 'tool'
      if (callId !== undefined) openTools.delete(callId)
      const errCode = event.data?.error?.code
      if (typeof errCode === 'string' && INTERRUPTED_TOOL_ERROR_CODES.has(errCode)) {
        explicitInterruptedTools.push(String(toolName))
      }
    }
  }
  return { observe, get count() { return currentToolCalls }, interrupted: collectInterruptedTools }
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

export async function queryDeliveryStatus(ctx, sessionId, query, { dshHome, home, liveStatus, signal } = {}) {
  if (typeof sessionId !== 'string' || sessionId === '') {
    return { status: 'not_found', consumed: false, toolCalls: 0, interruptedTools: [] }
  }
  const persistenceRoot = ctx.get?.('sessionPersistence')?.root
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

  const liveAgent = ctx.agents?.get?.(sessionId) ?? ctx.get?.('agents')?.get?.(sessionId)
  const effectiveLiveStatus = liveStatus ?? (liveAgent ? liveAgent.status : 'idle')
  const liveSession = liveAgent?.session ?? ctx.sessions?.get?.(sessionId)
  const inspect = async (events, inheritedEventCount, live) => {
    const receipt = inspectDeliveryStatusFromEvents(events, query, {
      inheritedEventCount, liveStatus: effectiveLiveStatus, liveInbox: liveAgent?.inbox,
    })
    // The live cut can include turn/end before the JSONL writer drains it.
    // Flush the exact session after taking the cut, never a replacement.
    if (live && receipt.consumed && ['completed', 'failed'].includes(receipt.status)) {
      if (!liveSession || await ctx.sessions?.flush?.(liveSession) !== true) {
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

  const sessionQuery = ctx.sessionQuery ?? ctx.get?.('sessionQuery')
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
      throw error
    } finally {
      obs?.[Symbol.dispose]?.()
    }
  }

  if (typeof ctx.sessionController?.page === 'function') {
    const pages = []
    let beforeSeq
    try {
      for (let i = 0; i < 20; i += 1) {
        const page = await ctx.sessionController.page({
          sessionId,
          address: { kind: 'session', sessionId },
          ...(beforeSeq !== undefined ? { beforeSeq } : {}),
          limit: 200,
          maxMessages: 200,
        }, signal)
        signal?.throwIfAborted?.()
        const events = (page.records ?? []).map(r => r.event ?? r).filter(Boolean)
        if (events.length > 0) pages.push(events)
        if (!page.hasMore || events.length === 0) break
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

export async function readSessionEvidence(ctx, sessionId, signal) {
  if (typeof sessionId !== 'string' || sessionId === '') return { status: 'not_found', events: [] }
  const liveSession = ctx.agents?.get?.(sessionId)?.session ?? ctx.sessions?.get?.(sessionId)
  const liveEvents = typeof liveSession?.snapshotEvents === 'function'
    ? liveSession.snapshotEvents()
    : (Array.isArray(liveSession?.events) ? liveSession.events : undefined)
  if (Array.isArray(liveEvents)) {
    return { status: 'ok', events: liveEvents, inheritedEventCount: liveSession?.inheritedEventCount ?? 0 }
  }
  const sessionQuery = ctx.sessionQuery ?? ctx.get?.('sessionQuery')
  if (typeof sessionQuery?.observeSession === 'function') {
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
} = {}) {
  signal?.throwIfAborted?.()
  const parts = Array.isArray(content) && content.length > 0
    ? content
    : [{ type: 'text', text: String(text ?? '') }]
  const liveAgent = ctx.agents?.get?.(sessionId)
  const resolved = liveAgent
    ? { agent: liveAgent }
    : await ctx.sessionController?.resolveAgent?.(sessionId)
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
    await ctx.sessionController.prompt({ sessionId, requestId, mode, content: parts }, signal)
    receipt = { accepted: true, mode, via: 'controller' }
  }

  if (!flush) return receipt
  try {
    const session = canDirectInbox ? agent.session : ctx.sessions?.get?.(sessionId)
    // The pinned SessionStore returns false when no durability listener ran.
    const confirmed = session && await ctx.sessions?.flush?.(session) === true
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
  const agent = ctx.agents?.get?.(sessionId)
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
  return await ctx.sessions?.flush?.(agent.session) === true
}
