import {
  BOTS_SOURCE_KIND,
  isClockSource,
  isContextOnlySource,
  isSilentBotSource,
} from './delivery.js'

const NON_CLEAN_TURN_REASONS = new Set([
  'error',
  'aborted',
  'cancelled',
  'interrupted',
  'blocked',
  'failed',
  'timeout',
])

/**
 * Determine whether a `user/message` event belongs to synthetic kickoff/internal traffic
 * rather than the owner's first real message.
 */
export function isKickoffOrInternalUserMessage(eventData, bot) {
  if (!eventData || typeof eventData !== 'object') return false
  const source = eventData.source ?? eventData.message?.source
  if (source && typeof source === 'object') {
    if (source.kind === BOTS_SOURCE_KIND) return true
    if (isContextOnlySource(source) || isSilentBotSource(source) || isClockSource(source)) return true
    const kickoffReqId = bot?.firstRunKickoff?.requestId
    if (kickoffReqId && (source.idempotencyKey === kickoffReqId || source.rpcId === kickoffReqId)) {
      return true
    }
  }
  const kickoffReqId = bot?.firstRunKickoff?.requestId
  if (kickoffReqId && eventData.requestId === kickoffReqId) return true
  return false
}

/** Return true only when a `turn/end` event completed cleanly without error or cancellation. */
export function isCleanFirstRunTurnEnd(event) {
  if (event?.type !== 'turn/end') return false
  const data = event.data
  if (data && typeof data === 'object') {
    if (data.aborted === true || data.cancelled === true) return false
    const rawReason = data.reason
    if (typeof rawReason === 'string') {
      return !NON_CLEAN_TURN_REASONS.has(rawReason.trim().toLowerCase())
    }
    if (rawReason && typeof rawReason === 'object') {
      const kind = typeof rawReason.kind === 'string' ? rawReason.kind.trim().toLowerCase() : ''
      if (kind && NON_CLEAN_TURN_REASONS.has(kind)) return false
    }
  }
  return true
}

function scanTurnForOwnerMessage(session, bot) {
  const events = typeof session?.snapshotEvents === 'function'
    ? session.snapshotEvents()
    : (Array.isArray(session?.events) ? session.events : undefined)
  if (!Array.isArray(events) || events.length === 0) return false
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (!ev) continue
    if (ev.type === 'turn/start') break
    if (ev.type === 'user/message' && !isKickoffOrInternalUserMessage(ev.data, bot)) {
      return true
    }
  }
  return false
}

/**
 * Track foreground first-run turns so synthetic kickoff replies keep `firstRun: true`,
 * while the owner's first clean non-error turn flips `firstRun` to `false`.
 */
export function createFirstRunTracker({ ownerOf, onCompleteFirstRun, warn } = {}) {
  const activeTurns = new Map()
  const completingBots = new Set()
  let disposed = false

  function recordSessionEvent(session, event) {
    if (disposed || !session?.id || !event?.type) return
    const sid = session.id
    const owner = ownerOf?.(sid)
    if (!owner || owner.blocked || !owner.foreground || owner.task || owner.groupMember || owner.bot?.firstRun !== true) {
      if (event.type === 'turn/end' || event.type === 'turn/cancelled' || event.type === 'turn/error') {
        activeTurns.delete(sid)
      }
      return
    }

    if (event.type === 'turn/start') {
      activeTurns.set(sid, { turn: event.data?.turn, hasOwnerMessage: false })
      return
    }

    if (event.type === 'user/message') {
      if (!isKickoffOrInternalUserMessage(event.data, owner.bot)) {
        const entry = activeTurns.get(sid) ?? { turn: undefined, hasOwnerMessage: false }
        entry.hasOwnerMessage = true
        activeTurns.set(sid, entry)
      }
      return
    }

    if (event.type === 'turn/cancelled' || event.type === 'turn/error') {
      const prev = activeTurns.get(sid)
      activeTurns.set(sid, { ...(prev ?? {}), aborted: true })
      return
    }

    if (event.type === 'turn/end') {
      const entry = activeTurns.get(sid)
      activeTurns.delete(sid)
      if (entry?.aborted === true) return
      const hasOwnerMessage = entry ? entry.hasOwnerMessage : scanTurnForOwnerMessage(session, owner.bot)
      if (!hasOwnerMessage || !isCleanFirstRunTurnEnd(event)) return
      const botId = owner.bot.id
      if (completingBots.has(botId) || typeof onCompleteFirstRun !== 'function') return
      completingBots.add(botId)
      void Promise.resolve()
        .then(() => {
          if (disposed) return undefined
          return onCompleteFirstRun(botId)
        })
        .catch(err => warn?.('omnimux-bots: failed to exit first-run state', err))
        .finally(() => {
          completingBots.delete(botId)
        })
    }
  }

  return {
    recordSessionEvent,
    forgetSession(sessionId) {
      if (sessionId) activeTurns.delete(sessionId)
    },
    dispose() {
      disposed = true
      activeTurns.clear()
      completingBots.clear()
    },
  }
}
