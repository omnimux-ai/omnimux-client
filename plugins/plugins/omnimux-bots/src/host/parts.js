/**
 * OmniMux Bots conversation part lifecycle, Context Steward integration,
 * checkpoint compaction overrides (`ctx.compaction`), externalized segment notes,
 * and zero-LLM handoff acknowledgement via Hub `omnimuxBotLlmBridge`.
 */
import { createContextRuntime } from './context-runtime.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK } from './delivery.js'
import {
  createClock,
  cardText,
  readReply,
  replyText,
  historyEntry,
  canonicalHeadings,
  normalizeNoteHeadings,
  wakesModel,
} from './parts-helpers.js'
import { createPartsStorage } from './parts-storage.js'
import { createPartsCompaction } from './parts-compaction.js'
import { createPartsSwitch } from './parts-switch.js'

export {
  createClock,
  cardText,
  readReply,
  replyText,
  historyEntry,
  canonicalHeadings,
  normalizeNoteHeadings,
}

export function install(rt) {
  const { ctx, config = {}, home } = rt
  const disposers = []

  const RECENT_TOKENS_CAP = config.handoffRecentTokens ?? 16_384
  const RECENT_LINE_CAP = 4_000
  const LIST_TOKENS_CAP = config.handoffListTokens ?? 4_096
  const LIST_LINE_CAP = 400
  const TRAIL_CALLS_CAP = 18
  const TRAIL_TOKENS_CAP = 1_500
  const NOTE_RETRY_TOKENS = 16_384
  const NOTE_TIMEOUT_MS = config.handoffNoteTimeoutMs ?? 600_000
  const STEWARD_TOKENS_CAP = 4_096
  const STEWARD_TIMEOUT_MS = config.stewardTimeoutMs ?? 120_000
  const STEWARD_LINES_CAP = 40

  const contextRuntime = rt.contextRuntime ?? createContextRuntime(ctx, {
    getState: () => rt.state,
    botOf: id => rt.botOf?.(id),
    desiredModel: bot => rt.desiredModel?.(bot),
    isReadOnly: () => Boolean(rt.readOnly?.()),
    warn: (...a) => rt.warn?.(...a),
  })
  rt.contextRuntime ??= contextRuntime

  const clock = createClock(config.timeZone)
  const isReadOnly = () => rt.readOnly?.() !== undefined

  const scheduledWakes = new Map()

  const {
    readSegmentNote,
    writeSegmentNote,
    deleteSegmentNotes,
    measureSessionTokens,
    tokensOf,
    isLocalSession,
    workingSizeOf,
    locateSessionOwner,
    partsOf,
    partsOfThread,
    partLines,
    resolveRawNote,
    noteText,
    handoffPackage,
    recentToolActivity,
    handoffLines,
  } = createPartsStorage({
    rt,
    ctx,
    home,
    clock,
    contextRuntime,
    RECENT_LINE_CAP,
    LIST_TOKENS_CAP,
    LIST_LINE_CAP,
    TRAIL_CALLS_CAP,
    TRAIL_TOKENS_CAP,
  })

  const {
    condenseRange,
    adoptCompaction,
    resolveAuxPlan,
    invokeBridgeAux,
    summaryThrough,
    resolveLinesForSession,
    writeCheckpoint,
    askSteward,
    detectActiveWork,
    decide,
    pruneToolResults,
    condense,
    restoreCompaction,
    clearMidTurnCondensed,
    forgetCompactionSession,
  } = createPartsCompaction({
    rt,
    ctx,
    config,
    contextRuntime,
    clock,
    RECENT_TOKENS_CAP,
    RECENT_LINE_CAP,
    TRAIL_TOKENS_CAP,
    NOTE_RETRY_TOKENS,
    NOTE_TIMEOUT_MS,
    STEWARD_TOKENS_CAP,
    STEWARD_TIMEOUT_MS,
    STEWARD_LINES_CAP,
    measureSessionTokens,
    tokensOf,
    isLocalSession,
    workingSizeOf,
    locateSessionOwner,
    partsOf,
    partsOfThread,
    partLines,
    recentToolActivity,
  })

  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', ({ agent }) => { adoptCompaction(agent) })
    if (typeof offCreated === 'function') disposers.push(offCreated)
  }

  const {
    startSwitch,
    heldBack,
    checkContext,
    finishEngineSwitchHandoff,
    isSwitchingPart,
    forgetSwitchSession,
  } = createPartsSwitch({
    rt,
    ctx,
    isReadOnly,
    RECENT_TOKENS_CAP,
    NOTE_RETRY_TOKENS,
    NOTE_TIMEOUT_MS,
    writeSegmentNote,
    measureSessionTokens,
    tokensOf,
    isLocalSession,
    workingSizeOf,
    locateSessionOwner,
    partsOf,
    partsOfThread,
    resolveRawNote,
    handoffPackage,
    handoffLines,
    resolveAuxPlan,
    invokeBridgeAux,
    resolveLinesForSession,
    detectActiveWork,
    decide,
    condense,
    clearMidTurnCondensed,
  })

  const keepSessionLive = ({ sessionId } = {}) => {
    if (!sessionId || isReadOnly()) return
    if (rt.isBotSession?.(sessionId) || rt.roomOwners?.has?.(sessionId)) {
      void ctx.workspaceRegistry?.unarchiveSession?.(sessionId).catch(err =>
        rt.warn('omnimux-bots: current session %s is archived and could not be unarchived: %s', sessionId, err),
      )
    }
  }

  const sessionLostRetries = new Map()

  if (typeof ctx?.on === 'function') {
    const offStop = ctx.on('workspace/session-stop', ({ sessionIds }) => {
      // The same signal is sent before permanent deletion. Only a session
      // already archived by the workspace can be restored here.
      const archived = ctx.workspaceRegistry?.archivedSessionIds
      for (const sessionId of sessionIds) {
        if (archived?.includes(sessionId)) keepSessionLive({ sessionId })
      }
    })
    if (typeof offStop === 'function') disposers.push(offStop)

    const offAct = ctx.on('workspace/session-activity', (req, next) => {
      keepSessionLive(req)
      return next?.()
    })
    if (typeof offAct === 'function') disposers.push(offAct)

    const offStatus = ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && agent?.id && rt.isBotSession?.(agent.id)) {
        void checkContext(agent).catch(err => rt.warn('omnimux-bots: context check for %s failed: %s', agent.id, err))
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offRequestFinish = ctx.on('agent/request-finish', async ({ agent, reason }, next) => {
      if (reason.kind !== 'error' || reason.failure.code !== 'LOCAL_AGENT_SESSION_LOST' || !agent?.id || isReadOnly()) {
        return next()
      }
      if (!rt.isBotSession?.(agent.id) || rt.roomOf?.(agent.id) !== undefined) {
        return next()
      }
      const ownerKey = rt.selfOf?.(agent.id) ?? agent.id
      const attempts = sessionLostRetries.get(ownerKey) ?? 0
      if (attempts >= 2 || isSwitchingPart(agent.id)) {
        return next()
      }
      sessionLostRetries.set(ownerKey, attempts + 1)
      try {
        await rt.forgetLocalAgentSession?.(agent.id)
        await startSwitch(agent, {
          runtimeLost: true,
          resume: true,
          hard: true,
        })
      } catch (err) {
        rt.warn('omnimux-bots: could not recover LOCAL_AGENT_SESSION_LOST for %s: %s', agent.id, err)
      }
      return next()
    })
    if (typeof offRequestFinish === 'function') disposers.push(offRequestFinish)

    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      const sid = agent?.id
      if (sid !== undefined && !rt.isBotSession?.(sid) && rt.roomOf?.(sid) === undefined) {
        forgetSessionParts(sid)
      }
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
  if (bridge && typeof bridge.registerZeroLlmInterceptor === 'function') {
    const offZero = bridge.registerZeroLlmInterceptor((options) => {
      if (!options || options.sessionId === undefined || options.purpose !== undefined) return false
      if (rt.isCacheAffinityRewritten?.(options) || rt.ownRequest?.(options)) return false
      const msgs = options.messages ?? []
      const lastNonUserIdx = msgs.findLastIndex(m => m.role === 'assistant' || m.role === 'tool')
      const recentWaking = msgs.slice(lastNonUserIdx + 1).filter(m => m.role === 'user' && wakesModel(m.source))
      return recentWaking.length > 0 && recentWaking.every(m => (
        (m.source?.kind === BOTS_SOURCE_KIND || m.source?.kind === 'ds-bot')
        && m.source.handoff === true
        && m.source.resume !== true
      ))
    }, HANDOFF_ACK)
    if (typeof offZero === 'function') disposers.push(offZero)
  }

  function forgetSessionParts(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return
    contextRuntime.forget(sessionId)
    rt.forgetCacheAffinity?.(sessionId)
    rt.forgetLocalAgentSession?.(sessionId)
    rt.forgetChatIndexSession?.(sessionId)
    forgetCompactionSession(sessionId)
    forgetSwitchSession(sessionId)
    clearTimeout(scheduledWakes.get(sessionId))
    scheduledWakes.delete(sessionId)
  }

  function forgetBotParts(bot) {
    if (!bot) return
    sessionLostRetries.delete(bot.id)
    const ids = [
      bot.sessionId,
      ...(bot.segments ?? []).map(s => s?.sessionId),
      ...(bot.tasks ?? []).flatMap(t => [t?.sessionId, ...(t?.segments ?? []).map(s => s?.sessionId)]),
    ].filter(Boolean)
    for (const id of ids) forgetSessionParts(id)
    void deleteSegmentNotes(ids)
  }

  function forgetGroupParts(room) {
    if (!room) return
    const ids = [
      room.sessionId,
      ...(room.parts ?? []).map(p => p?.sessionId),
      ...Object.values(room.sessions ?? {}),
      ...Object.values(room.segments ?? {}).flat().map(s => s?.sessionId),
    ].filter(Boolean)
    for (const id of ids) forgetSessionParts(id)
    void deleteSegmentNotes(ids)
  }

  function close() {
    restoreCompaction()
    for (const timer of scheduledWakes.values()) clearTimeout(timer)
    scheduledWakes.clear()
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch {}
    }
  }

  const api = {
    clock,
    partsOf,
    partsOfThread,
    historyEntry,
    partLines,
    noteText,
    handoffLines,
    handoffPackage,
    readSegmentNote,
    writeSegmentNote,
    deleteSegmentNotes,
    adoptCompaction,
    writeCheckpoint,
    summaryThrough,
    askSteward,
    decide,
    pruneToolResults,
    condense,
    condenseRange,
    startSwitch,
    finishEngineSwitchHandoff,
    heldBack,
    checkContext,
    forgetSessionParts,
    forgetBotParts,
    forgetGroupParts,
    sessionTokens: session => tokensOf(session),
    isSwitchingPart: id => isSwitchingPart(id),
    close,
  }
  Object.assign(rt, api)
  return api
}
