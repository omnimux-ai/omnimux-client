import { inspectDeliveryStatusFromEvents } from './delivery.js'
import { createRoomJobTracker } from './room-jobs.js'
import { digest, invitationId } from './room-posts.js'
import { readRelayContext } from './room-relay.js'
import { assertSession, observe, resolveSessionAgent } from './sessions.js'

export function isExplicitRoomStop(cause) {
  return ['user', 'parent', 'hook'].includes(cause)
}

// A cold observation can include synthetic end events. Only the persisted
// prefix of the original session can prove consumption or completion.
export async function roomTurnEvidence(ctx, sessionId, idempotencyKey, isCurrent, signal, jobLimits) {
  if (!sessionId || !idempotencyKey || !isCurrent()) return
  const agent = ctx.agents?.get?.(sessionId)
  let observed
  try {
    const session = agent?.session
    if (!session) observed = await observe(ctx, sessionId, signal)
    if (!isCurrent()) return
    const source = session ?? observed
    assertSession(source?.header, sessionId, { allowSeeded: true })
    const events = source.snapshotEvents?.() ?? source.events
    const inherited = source.inheritedEventCount ?? 0
    const end = session || observed.source === 'live' ? events?.length : observed.persistedEventCount
    if (!Array.isArray(events) || !Number.isSafeInteger(end) || end > events.length ||
        !Number.isSafeInteger(inherited) || inherited < 0 || end < inherited) return
    const own = events.slice(inherited, end)
    const result = inspectDeliveryStatusFromEvents(own, { idempotencyKey }, {
      liveStatus: agent?.status, liveInbox: agent?.inbox,
    })
    // A returned pre-step input can still execute. Do not override an
    // intentional keepInbox stop or start a retry loop on a failing hook.
    if (result.interruptedTools?.length || result.claimReturned) return
    const liveHeader = session || observed.source === 'live' ? source.header : undefined
    if (result.status === 'completed' && result.consumed && ['completed', 'max-tokens'].includes(result.turnEndKind)) {
      if (jobLimits) {
        const jobs = createRoomJobTracker(sessionId, idempotencyKey, jobLimits)
        for (const event of own) jobs.observe(event)
        const reply = jobs.result()
        if (reply) {
          // Native jobs are process-local. A plugin reload may still have
          // the owner, but after a cold start never relaunch the original.
          if (reply.status === 'running') {
            const current = agent && ctx.get?.('jobs')?.list?.(sessionId)
            const attached = reply.following ? agent?.status === 'running'
              : jobs.jobIds().every(id => current?.some(job => job.owner === sessionId && job.id === id))
            if (!attached) return { status: 'stopped', stoppedByJob: true, liveHeader, error: 'Background job reply interrupted' }
          }
          return { ...reply, liveHeader }
        }
      }
      return { status: 'done', liveHeader, text: result.assistantText ?? '' }
    }
    // Match live settlement for explicit endings. A synthetic interruption,
    // disposal or unrecognized extension cannot establish a user decision.
    // A matched inbox claim followed by a pre-step rejection has a turn
    // ending and original message ID, but no user/message event.
    const identified = result.consumed || (result.messageId && Number.isSafeInteger(result.turn))
    if (result.status === 'failed' && identified) {
      return { status: 'failed', liveHeader, text: '', error: result.turnEndKind === 'blocked' ? 'Turn blocked' : result.error ?? 'Turn failed' }
    }
    if (result.turnEndKind === 'aborted' && identified && isExplicitRoomStop(result.cancelCause)) {
      return { status: 'stopped', liveHeader, text: '' }
    }
    if (result.status === 'running' && identified) return { status: 'running' }
    const interruptedClaim = !result.consumed && identified &&
      (result.cancelCause === 'interrupted' || result.turnEndKind === 'interrupted')
    if (!agent && (interruptedClaim || result.status === 'queued')) {
      // Attachment lets the native driver restore unstarted claims. Only
      // a subsequent observation of the original item can authorize a wake.
      // Release the transcript before an attachment that may never return.
      observed?.[Symbol.dispose]?.()
      observed = undefined
      const resolved = await resolveSessionAgent(ctx, sessionId, isCurrent)
      if (!resolved?.agent || ctx.agents?.get?.(sessionId) !== resolved.agent) return
      return roomTurnEvidence(ctx, sessionId, idempotencyKey, isCurrent, signal, jobLimits)
    }
    if (result.status === 'queued') return { status: 'queued' }
  } finally {
    observed?.[Symbol.dispose]?.()
  }
}

// A durable invitation without an attempt is the only replayable input.
// Never infer a route from the current room settings or from message text.
export async function recoverInvitation(ctx, room, work, row, signal) {
  if (!row?.openingPost || !row.postKey || !row.route?.to?.includes(work.botId) ||
      row.roomId !== room.id || row.intent === 'notice' || row.seq !== work.meta?.postSeq ||
      invitationId(row.postKey, work.botId) !== work.workId ||
      (work.meta.relay && work.meta.relay !== room.sessionId) ||
      (row.relaySessionId !== undefined && row.relaySessionId !== room.sessionId) ||
      (row.relayMessageIds?.length && !row.relaySessionId)) return
  let media
  if (row.contextDigest) {
    if (!row.relaySessionId) return
    media = await readRelayContext(ctx, row.relaySessionId, row.relayMessageIds, signal)
    if (!media || digest([media.contentParts, media.extraContextTexts]) !== row.contextDigest) return
  }
  return {
    roomId: room.id, botId: work.botId, workId: work.workId, routeKind: 'invite',
    senderLabel: row.fromName, triggerText: row.text, files: row.files, ...media,
  }
}
