import { inspectDeliveryStatusFromEvents } from './delivery.js'
import { digest, invitationId } from './room-posts.js'
import { readRelayContext } from './room-relay.js'
import { assertSession, observe } from './sessions.js'

export function isExplicitRoomStop(cause) {
  return ['user', 'parent', 'hook'].includes(cause)
}

// A cold observation can include synthetic end events. Only the persisted
// prefix of the original session can prove consumption or completion.
export async function roomTurnEvidence(ctx, sessionId, idempotencyKey) {
  if (!sessionId || !idempotencyKey) return
  const agent = ctx.agents?.get?.(sessionId)
  let observed
  try {
    const session = agent?.session
    if (!session) observed = await observe(ctx, sessionId)
    const source = session ?? observed
    assertSession(source?.header, sessionId, { allowSeeded: true })
    const events = source.snapshotEvents?.() ?? source.events
    const inherited = source.inheritedEventCount ?? 0
    const end = session || observed.source === 'live' ? events?.length : observed.persistedEventCount
    if (!Array.isArray(events) || !Number.isSafeInteger(end) || end > events.length ||
        !Number.isSafeInteger(inherited) || inherited < 0 || end < inherited) return
    const result = inspectDeliveryStatusFromEvents(events.slice(inherited, end), { idempotencyKey }, {
      liveStatus: agent?.status, liveInbox: agent?.inbox,
    })
    // A returned pre-step input can still execute. Do not override an
    // intentional keepInbox stop or start a retry loop on a failing hook.
    if (result.interruptedTools?.length || result.claimReturned) return
    if (result.status === 'completed' && result.consumed && ['completed', 'max-tokens'].includes(result.turnEndKind)) {
      return { status: 'done', text: result.assistantText ?? '' }
    }
    // Match live settlement for explicit endings. A synthetic interruption,
    // disposal or unrecognized extension cannot establish a user decision.
    // A matched inbox claim followed by a pre-step rejection has a turn
    // ending and original message ID, but no user/message event.
    const identified = result.consumed || (result.messageId && Number.isSafeInteger(result.turn))
    if (result.status === 'failed' && identified) {
      return { status: 'failed', text: '', error: result.turnEndKind === 'blocked' ? 'Turn blocked' : result.error ?? 'Turn failed' }
    }
    if (result.turnEndKind === 'aborted' && identified && isExplicitRoomStop(result.cancelCause)) {
      return { status: 'stopped', text: '' }
    }
    if (result.status === 'running' && identified) return { status: 'running' }
    const interruptedClaim = !result.consumed && identified &&
      (result.cancelCause === 'interrupted' || result.turnEndKind === 'interrupted')
    if (!agent && (interruptedClaim || result.status === 'queued')) {
      // Attachment lets the native driver restore unstarted claims. Only
      // a subsequent observation of the original item can authorize a wake.
      const resolved = await ctx.sessionController?.resolveAgent?.(sessionId)
      if (!resolved?.agent || ctx.agents?.get?.(sessionId) !== resolved.agent) return
      return roomTurnEvidence(ctx, sessionId, idempotencyKey)
    }
    if (result.status === 'queued') return { status: 'queued' }
  } finally {
    observed?.[Symbol.dispose]?.()
  }
}

// A durable invitation without an attempt is the only replayable input.
// Never infer a route from the current room settings or from message text.
export async function recoverInvitation(ctx, room, work, row) {
  if (!row?.openingPost || !row.postKey || !row.route?.to?.includes(work.botId) ||
      row.roomId !== room.id || row.intent === 'notice' || row.seq !== work.meta?.postSeq ||
      invitationId(row.postKey, work.botId) !== work.workId ||
      (work.meta.relay && work.meta.relay !== room.sessionId) ||
      (row.relaySessionId !== undefined && row.relaySessionId !== room.sessionId) ||
      (row.relayMessageIds?.length && !row.relaySessionId)) return
  let media
  if (row.contextDigest) {
    if (!row.relaySessionId) return
    media = await readRelayContext(ctx, row.relaySessionId, row.relayMessageIds)
    if (!media || digest([media.contentParts, media.extraContextTexts]) !== row.contextDigest) return
  }
  return {
    roomId: room.id, botId: work.botId, workId: work.workId, routeKind: 'invite',
    senderLabel: row.fromName, triggerText: row.text, files: row.files, ...media,
  }
}

// resolveAgent attaches an idle driver without waking its restored inbox.
// Re-arm only that exact queued item, with its original identity and key.
export async function wakeParkedRoomTurn(ctx, sessionId, key) {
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
  if (!item?.id || typeof send !== 'function' || !inbox.remove?.(item.id)) return false
  send.call(agent, item)
  return await ctx.sessions?.flush?.(agent.session) !== false
}
