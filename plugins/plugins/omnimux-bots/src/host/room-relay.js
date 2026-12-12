import { textOf } from './delivery.js'
import { assertSession, flushNativeSession, observe } from './sessions.js'
import { BotError, hash } from './state.js'

const CONTEXT_KINDS = new Set(['omnimux-workbench', 'skill-invocation', 'session-reference'])
const isDirect = message => message?.source?.kind === 'user' || message?.source?.kind === 'retry'
const isContext = message => {
  const kind = message?.source?.kind
  return typeof kind === 'string' && (CONTEXT_KINDS.has(kind) || kind.startsWith('skill-'))
}

function collectBatch(messages) {
  const sourceMessages = []
  const userMessages = []
  const text = []
  const files = []
  const contentParts = []
  const extraContextTexts = new Set()
  for (const message of messages) {
    if (isDirect(message)) {
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          text.push(part.text)
        } else if (part?.type === 'image' || part?.type === 'file') {
          contentParts.push(part)
          const attachment = part.attachment ?? {}
          files.push({
            kind: part.type,
            name: part.name ?? attachment.name ?? part.type,
            mimeType: part.mimeType ?? attachment.mediaType ?? attachment.mimeType,
            size: attachment.size,
            attachmentId: attachment.id ?? attachment.attachmentId,
            source: part.type,
          })
        }
      }
      sourceMessages.push(message)
      userMessages.push(message)
    } else if (isContext(message)) {
      const context = textOf(message.content).trim()
      if (context && !extraContextTexts.has(context)) {
        extraContextTexts.add(context)
        sourceMessages.push(message)
      }
    }
  }
  if (!(text.length || files.length || extraContextTexts.size)) return undefined
  if (sourceMessages.some(message => typeof message.id !== 'string' || !message.id)) {
    throw new BotError('unavailable', 'The native group message identity could not be verified.')
  }
  const input = {
    text: text.join('\n').trim(), files, contentParts, extraContextTexts: [...extraContextTexts],
  }
  return { sourceMessages, userMessages, input, fingerprint: hash(JSON.stringify(input)) }
}

function relayRecord(room, batch) {
  const messageIds = batch.sourceMessages.map(message => message.id)
  const userIds = batch.userMessages.map(message => message.id)
  // The native user identities own the send. Prepared context can receive a
  // fresh synthetic ID when the host prepares the same input again.
  const requestIds = userIds.length ? userIds : messageIds
  return {
    id: `native-${hash(JSON.stringify([room.sessionId, requestIds])).slice(0, 48)}`,
    roomId: room.id, sessionId: room.sessionId, messageIds, userIds, fingerprint: batch.fingerprint,
  }
}

function messagesById({ events, inheritedCount, end }, ids) {
  const wanted = new Set(ids)
  const found = new Map()
  for (let i = end - 1; i >= inheritedCount && found.size < wanted.size; i--) {
    const event = events[i]
    const messages = event?.type === 'agent/inbox/spliced' ? event.data?.inserted
      : event?.type === 'user/message' ? [event.data] : []
    for (const message of messages ?? []) {
      if (wanted.has(message?.id) && !found.has(message.id)) found.set(message.id, message)
    }
  }
  return found
}

async function readOwnEvents(ctx, sessionId, signal, expectedSession) {
  const observed = await observe(ctx, sessionId, signal)
  try {
    assertSession(observed?.header, sessionId, { allowSeeded: true })
    if (expectedSession && (ctx.sessions?.get?.(sessionId) !== expectedSession
      || observed.source !== 'live' || observed.header !== expectedSession.header)) {
      throw new BotError('stale', 'The original group session was replaced.')
    }
    const events = observed.events
    const inheritedCount = observed.inheritedEventCount
    const end = observed.source === 'live' ? events?.length : observed.persistedEventCount
    if (!Array.isArray(events) || !Number.isSafeInteger(inheritedCount)
      || !Number.isSafeInteger(end) || inheritedCount < 0 || end < inheritedCount || end > events.length) {
      throw new BotError('unknown-delivery', 'The native group transcript could not be verified.')
    }
    return { events, inheritedCount, end }
  } finally {
    observed?.[Symbol.dispose]()
  }
}

/** Recover exact context by native message identity. The caller checks the group and stored context digest. */
export async function readRelayContext(ctx, sessionId, messageIds, signal) {
  if (typeof sessionId !== 'string' || !sessionId || !Array.isArray(messageIds) || !messageIds.length
    || messageIds.some(id => typeof id !== 'string' || !id)) return null
  try {
    const found = messagesById(await readOwnEvents(ctx, sessionId, signal), messageIds)
    if (!messageIds.every(id => found.has(id))) return null
    const batch = collectBatch(messageIds.map(id => found.get(id)))
    if (!batch) return null
    const { contentParts, extraContextTexts } = batch.input
    return { contentParts, extraContextTexts }
  } catch {
    signal?.throwIfAborted()
    return null
  }
}

export function createRoomRelayService(ctx, {
  getGroups, getRoom, getPending, setPending, inputBlocked, writable, onChanged,
}) {
  const active = new Map()
  const failures = new Map()
  let disposed = false

  function assertCurrent(record) {
    if (disposed || !writable()) throw new BotError('readonly', 'The group relay is unavailable for writing.')
    if (getRoom(record.roomId)?.sessionId !== record.sessionId || inputBlocked(record.sessionId)) {
      throw new BotError('stale', 'The group conversation has moved.')
    }
  }

  function readReceipt(record) {
    return getGroups().readRelayReceipt?.({
      roomId: record.roomId, expectedRelaySessionId: record.sessionId, requestId: record.id,
    })
  }

  function recordFailure(record, code, batch) {
    if (!disposed && getRoom(record.roomId)?.sessionId === record.sessionId) {
      failures.set(record.id, { record, code, batch })
      onChanged()
    }
  }

  async function deliver(record, session, batch, signal) {
    if (active.has(record.id)) return active.get(record.id)
    const existingFailure = failures.get(record.id)
    const run = (async () => {
      try {
        signal?.throwIfAborted()
        assertCurrent(record)
        if (ctx.sessions?.get?.(record.sessionId) !== session || session?.header?.id !== record.sessionId) {
          throw new BotError('stale', 'The original group session is unavailable.')
        }
        const target = {
          roomId: record.roomId, expectedRelaySessionId: record.sessionId, requestId: record.id,
        }
        let result = readReceipt(record)
        const persisted = getPending()[record.id]
        const recovering = Boolean(result || persisted)
        if (!result) {
          if (!batch?.input || batch.fingerprint !== record.fingerprint) {
            throw new BotError('unknown-delivery', 'The original group input could not be reconstructed.')
          }
          if (!persisted) {
            // The pending marker points only to native inbox identities. Make
            // their source durable before publishing the marker.
            await flushNativeSession(ctx, session)
            await setPending(record, true)
          }
          signal?.throwIfAborted()
          assertCurrent(record)
          result = await getGroups().postUserMessage({
            ...target, ...batch.input,
            relayMessageIds: record.messageIds,
            fromBotId: null, authorName: 'User', intent: 'chat',
          })
          if (result?.ok !== true) throw new BotError('unknown-delivery', 'The group write could not be confirmed.')
        }
        const ids = new Set()
        if (record.userIds.length > 0 && (recovering || result.replay)) {
          const { events, inheritedCount, end } = await readOwnEvents(ctx, record.sessionId, undefined, session)
          const wanted = new Set(record.userIds)
          for (let i = end - 1; i >= inheritedCount && ids.size < wanted.size; i--) {
            const event = events[i]
            if (event.type === 'user/message' && isDirect(event.data) && wanted.has(event.data.id)) ids.add(event.data.id)
          }
        }
        assertCurrent(record)
        if (ctx.sessions?.get?.(record.sessionId) !== session) {
          throw new BotError('stale', 'The original group session was replaced.')
        }
        const missingEchoes = (batch?.userMessages ?? []).filter(message => !ids.has(message.id))
        const clearPending = Boolean(getPending()[record.id])
        if (missingEchoes.length && !clearPending && recovering) {
          // A valid group receipt can outlive a restored native transcript.
          await setPending(record, true)
          assertCurrent(record)
          if (ctx.sessions?.get?.(record.sessionId) !== session) {
            throw new BotError('stale', 'The original group session was replaced.')
          }
        }
        for (const message of missingEchoes) {
          session.append('user/message', message, { surfaceOp: 'append' })
          ids.add(message.id)
        }
        if (record.userIds.some(id => !ids.has(id))) {
          throw new BotError('unknown-delivery', 'The native group transcript is missing original messages.')
        }
        if (missingEchoes.length || clearPending) await flushNativeSession(ctx, session)
        if (getPending()[record.id]) await setPending(record, false)
        if (failures.delete(record.id)) onChanged()
        return result
      } catch (error) {
        const code = error?.code === 'unknown-delivery' ? 'unknown-delivery' : 'unavailable'
        recordFailure(record, code, batch?.fingerprint === record.fingerprint ? batch : existingFailure?.batch)
        throw error
      }
    })()
    active.set(record.id, run)
    try {
      return await run
    } finally {
      active.delete(record.id)
    }
  }

  function view() {
    const pending = getPending()
    const visible = new Map(Object.values(pending)
      .filter(record => !active.has(record.id))
      .map(record => [record.id, { record, code: 'unavailable' }]))
    for (const [id, failure] of failures) {
      const { roomId, sessionId } = failure.record
      if (getRoom(roomId)?.sessionId === sessionId) visible.set(id, failure)
      else failures.delete(id)
    }
    return [...visible.values()]
      .filter(({ record }) => getRoom(record.roomId)?.sessionId === record.sessionId)
      .map(({ record, code }) => ({ id: record.id, roomId: record.roomId, code }))
  }

  function relay(room, agent, messages, signal) {
    const batch = collectBatch(messages)
    if (!batch) return undefined
    const proposed = relayRecord(room, batch)
    const failure = failures.get(proposed.id)
    const record = getPending()[proposed.id] ?? failure?.record ?? proposed
    const exactBatch = batch.fingerprint === record.fingerprint ? batch : (failure?.batch ?? batch)
    return deliver(record, agent.session, exactBatch, signal)
  }

  async function retry(roomId, id, signal) {
    if (typeof id !== 'string' || !/^native-[0-9a-f]{48}$/u.test(id)) {
      throw new BotError('invalid', 'Invalid native group delivery ID.')
    }
    const failure = failures.get(id)
    signal?.throwIfAborted()
    const record = getPending()[id] ?? failure?.record
    if (!record) {
      const sessionId = getRoom(roomId)?.sessionId
      const receipt = sessionId ? readReceipt({ roomId, id, sessionId }) : undefined
      if (receipt) return receipt
    }
    if (!record || record.roomId !== roomId) throw new BotError('not-found', 'Group delivery not found.')
    if (active.has(id)) return active.get(id)
    assertCurrent(record)
    let batch = failure?.batch
    if (!batch) {
      try {
        const recovered = messagesById(await readOwnEvents(ctx, record.sessionId, signal), record.messageIds)
        if (record.messageIds.every(messageId => recovered.has(messageId))) {
          batch = collectBatch(record.messageIds.map(messageId => recovered.get(messageId)))
        }
        // A committed ledger receipt can repair just the transcript even when a
        // prepared context message was never stored in the native inbox.
        if (!batch || batch.fingerprint !== record.fingerprint) {
          batch = { userMessages: record.userIds.map(messageId => recovered.get(messageId)).filter(isDirect) }
        }
      } catch (error) {
        signal?.throwIfAborted()
        recordFailure(record, 'unknown-delivery')
        throw new BotError('unknown-delivery', 'The original group input could not be read.', { cause: error })
      }
    }
    if (!batch.input && !readReceipt(record)) {
      recordFailure(record, 'unknown-delivery')
      throw new BotError('unknown-delivery', 'The original group input could not be reconstructed.')
    }
    assertCurrent(record)
    let session = ctx.sessions?.get?.(record.sessionId)
    if (!session) {
      const resolved = await ctx.sessionController?.resolveAgent?.(record.sessionId)
      if (resolved?.error) throw resolved.error
      session = resolved?.agent?.session
    }
    return deliver(record, session, batch, signal)
  }

  return {
    relay,
    retry,
    view,
    forget(roomId) {
      for (const [id, failure] of failures) if (failure.record.roomId === roomId) failures.delete(id)
    },
    async close() {
      disposed = true
      await Promise.allSettled(active.values())
      failures.clear()
    },
  }
}
