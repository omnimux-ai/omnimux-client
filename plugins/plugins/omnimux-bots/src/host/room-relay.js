import { textOf } from './delivery.js'
import { assertSession, flushNativeSession, observe } from './sessions.js'
import { BotError, hash } from './state.js'
import { postReceipt } from './room-posts.js'

const CONTEXT_KINDS = new Set(['omnimux-workbench', 'skill-invocation', 'session-reference'])
const ownedIds = record => record.userIds.length ? record.userIds : record.messageIds
const contextIds = record => record.messageIds.filter(id => !record.userIds.includes(id))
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
      // Deduplicate the payload text, never the identities needed for replay checks.
      if (context) {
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
  const sessionTails = new Map()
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

  // A failed flush or state write can leave the only copy of an intent in
  // memory. It has the same ownership rules as a persisted retry.
  function pendingRecords() {
    const records = { ...getPending() }
    for (const { record } of failures.values()) records[record.id] = record
    return records
  }

  async function deliver(record, session, batch, signal, proposed = record) {
    // Two simultaneous preparations of one user input can have different references.
    // Serialize those preparations even though the post receipt is shared.
    const references = new Set([...contextIds(record), ...contextIds(proposed)])
    const inFlight = active.get(record.id)
    if (inFlight && !references.size) return inFlight
    const previous = sessionTails.get(record.sessionId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      // Keep the original request and failure. If the post already exists,
      // a concurrent preparation can still add references to the pending check.
      const priorFailed = inFlight && await inFlight.then(() => false, () => true)
      const existingFailure = failures.get(record.id)
      if (priorFailed) {
        if (!existingFailure) return inFlight
        record = existingFailure.record
        batch = existingFailure.batch
        for (const id of contextIds(record)) references.add(id)
      }
      let subsumedByPending = priorFailed
      let retryRecord = record
      try {
        signal?.throwIfAborted()
        const assertOriginal = () => {
          assertCurrent(record)
          if (ctx.sessions?.get?.(record.sessionId) !== session || session?.header?.id !== record.sessionId) {
            throw new BotError('stale', 'The original group session is unavailable.')
          }
        }
        assertOriginal()
        const target = { roomId: record.roomId, expectedRelaySessionId: record.sessionId }
        const pending = Object.values(pendingRecords()).filter(item =>
          item.roomId === record.roomId && item.sessionId === record.sessionId)
        const at = pending.findIndex(item => item.id === record.id)
        const earlier = at === -1 ? pending : pending.slice(0, at)
        const sourceIds = new Set(record.messageIds)
        const siblings = pending.filter(item => item.id !== record.id && ownedIds(item).some(id => sourceIds.has(id)))
        const own = ownedIds(record)
        const related = [record, ...siblings]
        const directIds = new Set(related.flatMap(item => item.userIds))
        const covered = await getGroups().readRelayCoverage({
          ...target,
          messageIds: [...new Set([...related.flatMap(item => item.messageIds), ...references])],
          contextIds: new Set([...related.flatMap(contextIds), ...references].filter(id => !directIds.has(id))),
        })
        assertOriginal()
        signal?.throwIfAborted()
        const allCovered = own.every(id => covered.has(id))
        // A discarded reference is covered for filtering but carries no receipt
        // for a context-only step.
        const posted = allCovered && own.map(id => covered.get(id)).find(row =>
          row.relayMessageIds?.some(id => own.includes(id)))
        const stored = readReceipt(record) ?? (posted ? postReceipt(posted, true) : undefined)
        const recovering = Boolean(stored || pending.some(item => item.id === record.id) || own.some(id => covered.has(id)))
        const persistIntent = async (intent = record) => {
          if (getPending()[record.id]) return
          // Keep the source durable before publishing its IDs for manual retry.
          await flushNativeSession(ctx, session)
          await setPending(intent, true, earlier)
        }

        let result = stored
        if (stored && record.userIds.length && references.size) {
          // Do not detach a context still owned by an earlier unconfirmed batch.
          const discarded = [...references].filter(id => !covered.has(id) && !directIds.has(id)
            && !pending.some(item => item.id !== record.id && item.messageIds.includes(id)))
          if (discarded.length) {
            // The post already exists. Retiring IDs needs no new transcript
            // or payload. Keep a retry only if the marker write fails.
            const holdReferences = async () => {
              subsumedByPending = false
              retryRecord = { ...record, messageIds: [...new Set([...record.messageIds, ...discarded])] }
              await setPending(retryRecord, true, earlier)
            }
            if (priorFailed) {
              try {
                await holdReferences()
              } catch (error) {
                // The marker writer may have recovered before the state writer.
                // Protect the entire unresolved set, including the first replay.
                assertOriginal()
                await getGroups().discardRelayContexts({ ...target, messageIds: discarded })
                throw error
              }
              recordFailure(retryRecord, existingFailure.code, batch)
              return inFlight
            }
            try {
              const marker = await getGroups().discardRelayContexts({ ...target, messageIds: discarded })
              for (const id of discarded) covered.set(id, marker)
            } catch (error) {
              await holdReferences()
              throw error
            }
          }
        }
        if (priorFailed) return inFlight
        if (!result && !allCovered) {
          if (!batch?.input || batch.fingerprint !== record.fingerprint) {
            throw new BotError('unknown-delivery', 'The original group input could not be reconstructed.')
          }
          // An earlier durable intent owns any of its unconfirmed messages. A
          // re-batched delivery with additional input can itself be recovered
          // later, once the earlier intent no longer owns the overlap.
          // Splitting a pending batch does not establish who owns its prepared
          // context. Keep one recovery record and require a freshly prepared input.
          if (batch.sourceMessages.some(message => isContext(message) && !covered.has(message.id)
            && earlier.some(item => item.messageIds.includes(message.id)))) {
            subsumedByPending = true
            throw new BotError('unknown-delivery', 'Recover the original group delivery before reusing its context.')
          }
          const earlierIds = new Set(earlier.flatMap(item => {
            const originalIds = ownedIds(item)
            const outstanding = originalIds.filter(id => !covered.has(id))
            // A recovered mixed batch can retry only its remaining messages
            // when a later native step prepares exactly those identities.
            const isolated = outstanding.length < originalIds.length
              && own.length === outstanding.length && outstanding.every(id => own.includes(id))
            return isolated ? [] : outstanding
          }))
          const unconfirmed = own.filter(id => !covered.has(id))
          if (unconfirmed.some(id => earlierIds.has(id))) {
            subsumedByPending = unconfirmed.every(id => earlierIds.has(id))
            if (!subsumedByPending) await persistIntent()
            throw new BotError('unknown-delivery', 'Recover the original group delivery before posting these messages.')
          }

          let postBatch = batch
          if (batch.sourceMessages.some(message => covered.has(message.id))) {
            const remaining = batch.sourceMessages.filter(message => !covered.has(message.id))
            if (record.userIds.length && unconfirmed.length < own.length && remaining.some(isContext)) {
              // A prepared context without a proved owner cannot be attached
              // to a different user message.
              await persistIntent()
              throw new BotError('unknown-delivery', 'The group message context owner could not be verified.')
            }
            postBatch = collectBatch(remaining)
            if (!postBatch) throw new BotError('unknown-delivery', 'The new group messages could not be reconstructed.')
          }
          await persistIntent()
          signal?.throwIfAborted()
          assertOriginal()
          const messageIds = postBatch.sourceMessages.map(message => message.id)
          const postedIds = new Set(messageIds)
          // When a freshly prepared step finishes a split intent, remember any
          // rejected context IDs in the same durable row as the replacement.
          // Recovery only reconstructs and forwards relayMessageIds.
          const discardedRelayContextIds = [...new Set([...related, proposed]
            .filter(item => item.userIds.length > 0 && item.userIds.every(id => covered.has(id) || postedIds.has(id)))
            .flatMap(contextIds)
            .filter(id => !directIds.has(id) && !covered.has(id) && !postedIds.has(id)))]
          result = await getGroups().postUserMessage({
            ...target, requestId: record.id, ...postBatch.input, relayMessageIds: messageIds,
            ...(discardedRelayContextIds.length ? { discardedRelayContextIds } : {}),
            fromBotId: null, authorName: 'User', intent: 'chat',
          })
          if (result?.ok !== true) throw new BotError('unknown-delivery', 'The group write could not be confirmed.')
          for (const id of [...messageIds, ...(result.row?.discardedRelayContextIds ?? [])]) covered.set(id, result.row)
        }

        const ids = new Set()
        if (record.userIds.length > 0 && (recovering || result.replay || siblings.length)) {
          const { events, inheritedCount, end } = await readOwnEvents(ctx, record.sessionId, undefined, session)
          const wanted = new Set([...record.userIds, ...siblings.flatMap(item => item.userIds)])
          for (let i = end - 1; i >= inheritedCount && ids.size < wanted.size; i--) {
            const event = events[i]
            if (event.type === 'user/message' && isDirect(event.data) && wanted.has(event.data.id)) ids.add(event.data.id)
          }
        }
        assertOriginal()
        const missingEchoes = (batch?.userMessages ?? []).filter(message => !ids.has(message.id))
        if (missingEchoes.length && recovering && !getPending()[record.id]) {
          // This marker is only for user echoes. A recreated context message
          // is not content left to post once there is a durable receipt.
          await persistIntent({ ...record, messageIds: record.userIds })
          assertOriginal()
        }
        for (const message of missingEchoes) {
          if (ids.has(message.id)) continue
          session.append('user/message', message, { surfaceOp: 'append' })
          ids.add(message.id)
        }
        if (record.userIds.some(id => !ids.has(id))) {
          throw new BotError('unknown-delivery', 'The native group transcript is missing original messages.')
        }
        const confirmed = related.filter(item => {
          const saved = failures.get(item.id)?.record ?? getPending()[item.id]
          return item.userIds.every(id => ids.has(id))
            && (!saved || saved.messageIds.every(id => covered.has(id)))
        })
        if (missingEchoes.length || confirmed.some(item => getPending()[item.id])) await flushNativeSession(ctx, session)
        for (const item of confirmed) {
          if (getPending()[item.id]) await setPending(item, false)
          if (failures.delete(item.id)) onChanged()
        }
        return result
      } catch (error) {
        if (!subsumedByPending) {
          const code = error?.code === 'unknown-delivery' ? 'unknown-delivery' : 'unavailable'
          recordFailure(retryRecord, code, batch?.fingerprint === record.fingerprint ? batch : existingFailure?.batch)
        }
        throw error
      }
    })
    active.set(record.id, run)
    sessionTails.set(record.sessionId, run)
    try {
      return await run
    } finally {
      if (active.get(record.id) === run) active.delete(record.id)
      if (sessionTails.get(record.sessionId) === run) sessionTails.delete(record.sessionId)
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
    const record = failure?.record ?? getPending()[proposed.id] ?? proposed
    const exactBatch = batch.fingerprint === record.fingerprint ? batch : (failure?.batch ?? batch)
    return deliver(record, agent.session, exactBatch, signal, proposed)
  }

  async function retry(roomId, id, signal) {
    if (typeof id !== 'string' || !/^native-[0-9a-f]{48}$/u.test(id)) {
      throw new BotError('invalid', 'Invalid native group delivery ID.')
    }
    const failure = failures.get(id)
    signal?.throwIfAborted()
    const record = failure?.record ?? getPending()[id]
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
      const coverage = await getGroups().readRelayCoverage({
        roomId: record.roomId, expectedRelaySessionId: record.sessionId, messageIds: ownedIds(record),
        contextIds: new Set(contextIds(record)),
      })
      if (!ownedIds(record).every(messageId => coverage.has(messageId))) {
        recordFailure(record, 'unknown-delivery')
        throw new BotError('unknown-delivery', 'The original group input could not be reconstructed.')
      }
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
