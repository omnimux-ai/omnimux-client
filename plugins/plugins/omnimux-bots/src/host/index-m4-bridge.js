import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { MEMORY_LIMITS } from '../vendor/memory-entries.js'
import { createChatIndexService } from './chat-index.js'
import { createContextRuntime, splitRef } from './context-runtime.js'
import { isGuardedDataDir, realBeyond } from './folders.js'
import { mint } from './index-actions.js'
import { installLocalAgents } from './local-agents/index.js'
import { install as installMemory } from './memory.js'
import { install as installParts } from './parts.js'
import { provisionSession, workspaceDirectoryOf } from './sessions.js'
import { BotError } from './state.js'

/** Create printf-style logger warning formatter matching vendor M4/M6 expectations. */
export function createFormatWarn(ctx) {
  return (fmt, ...args) => {
    if (args.length === 0) return ctx.logger?.warn?.(String(fmt))
    let idx = 0
    const formatted = String(fmt).replace(/%[sdj]/g, () => (idx < args.length ? String(args[idx++]) : ''))
    return ctx.logger?.warn?.(formatted, ...args.slice(idx))
  }
}

/** Validate a partial memory preferences patch before writing state.prefs. */
export function validateMemoryPrefsPatch(patch = {}, { isLocalAgentRoute } = {}) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new BotError('invalid', 'Memory configuration must be an object.')
  }
  if (patch.autoRecall !== undefined && typeof patch.autoRecall !== 'boolean') {
    throw new BotError('invalid', 'autoRecall must be a boolean.')
  }
  let auxiliaryModel
  if (patch.auxiliaryModel !== undefined) {
    if (patch.auxiliaryModel !== null && typeof patch.auxiliaryModel !== 'string') {
      throw new BotError('invalid', 'Choose a model API for auxiliary tasks.')
    }
    const raw = patch.auxiliaryModel === null ? '' : patch.auxiliaryModel.trim()
    if (raw === '') {
      auxiliaryModel = null
    } else {
      const parsed = splitRef(raw)
      if (
        !parsed?.provider
        || !parsed?.model
        || isLocalAgentRoute?.(parsed.provider) === true
        || parsed.provider.startsWith('local-')
      ) {
        throw new BotError('invalid', 'Choose a model API for auxiliary tasks.')
      }
      auxiliaryModel = `${parsed.provider}/${parsed.model}`
    }
  }
  let nextLimits
  if (patch.limits !== undefined) {
    if (patch.limits === null || typeof patch.limits !== 'object' || Array.isArray(patch.limits)) {
      throw new BotError('invalid', 'Memory limits must be a plain object.')
    }
    const allowedKeys = new Set(Object.keys(MEMORY_LIMITS))
    nextLimits = {}
    for (const [key, value] of Object.entries(patch.limits)) {
      if (!allowedKeys.has(key)) {
        throw new BotError('invalid', `Unknown memory limit key "${key}".`)
      }
      const maxBound = key === 'topics' ? 500 : key === 'entry' ? 2000 : 1_000_000
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maxBound) {
        throw new BotError('invalid', `Memory limit "${key}" must be an integer between 1 and ${maxBound}.`)
      }
      nextLimits[key] = value
    }
  }
  return {
    autoRecall: patch.autoRecall,
    ...(auxiliaryModel !== undefined ? { auxiliaryModel } : {}),
    nextLimits,
  }
}

/** Build the M4/M6 runtime bridge object backed lazily by host runtime state and services. */
export function createM4RuntimeBridge(ctx, {
  options,
  getDshHome,
  getState,
  getOwned,
  getTeamDir,
  resolveBotByRef,
  serialize,
  commitDirect,
  emitBotEvent,
  services,
}) {
  const formatWarn = createFormatWarn(ctx)
  const m4Rt = {
    ctx,
    config: options,
    home: join(getDshHome(), 'omnimux', 'bots'),
    get state() { return getState() },
    teamTools: [],
    load: async () => {},
    hasLoaded: () => true,
    save: async () => serialize(() => commitDirect(structuredClone(getState()))),
    updateState: (mutator, { attachSessionId, sessionId } = {}) => serialize(async () => {
      const draft = structuredClone(getState())
      const result = await mutator(draft)
      if (result?.__skipSave) return result.value
      await commitDirect(draft, { sessionId: attachSessionId ?? sessionId })
      return result
    }),
    updateMemoryPrefs: async (patch = {}) => {
      const { autoRecall, auxiliaryModel, nextLimits } = validateMemoryPrefsPatch(patch, {
        isLocalAgentRoute: m4Rt.isLocalAgentRoute,
      })
      return serialize(async () => {
        const draft = structuredClone(getState())
        const nextPrefs = {
          ...(draft.prefs ?? {}),
          ...(autoRecall !== undefined ? { memoryAutoRecall: autoRecall } : {}),
          ...(nextLimits !== undefined ? { memoryLimits: { ...(draft.prefs?.memoryLimits ?? {}), ...nextLimits } } : {}),
        }
        if (auxiliaryModel === null) delete nextPrefs.auxiliaryModel
        else if (auxiliaryModel !== undefined) nextPrefs.auxiliaryModel = auxiliaryModel
        draft.prefs = nextPrefs
        await commitDirect(draft)
      })
    },
    readOnly: () => (services.scheduler?.isReadOnly?.() === true ? 'Another window owns the Bot workspace lock.' : undefined),
    warn: formatWarn,
    botOf: botId => getState().bots?.[botId],
    roomOf: roomId => getState().rooms?.[roomId],
    isMain: botId => services.roster.isMain(botId),
    isPrivate: botId => getState().bots?.[botId]?.private === true,
    findBot: ref => resolveBotByRef(ref),
    ownerOf: sessionId => getOwned().get(sessionId),
    selfOf: sessionId => getOwned().get(sessionId)?.bot?.id,
    isBlockedSession: sessionId => getOwned().get(sessionId)?.blocked === true,
    isBotSession: (sessionId) => {
      const owner = getOwned().get(sessionId)
      return Boolean(owner && !owner.blocked)
    },
    chatOf: botId => getState().bots?.[botId]?.sessionId,
    sessionOfRoom: room => room?.sessionId,
    groupSessionsOf: botId => Object.values(getState().rooms ?? {}).map(r => r?.sessions?.[botId]).filter(Boolean),
    workDirOf: ({ botId, roomId } = {}) => {
      const state = getState()
      if (roomId) {
        const room = state.rooms?.[roomId]
        if (room?.workDir) return room.workDir
      }
      const bot = state.bots?.[botId]
      if (!bot) return undefined
      if (bot.private === true) return bot.workDir
      return bot.workDir ?? (bot.workspaceId ? workspaceDirectoryOf(ctx, bot.workspaceId) : undefined)
    },
    teamFolder: () => getTeamDir?.(),
    defaultTeamFolder: () => getTeamDir?.(),
    sessionFolder: session => session?.header?.cwd,
    extraDirsOf: ({ botId } = {}) => getState().bots?.[botId]?.extraDirs ?? [],
    real: targetPath => realBeyond(targetPath),
    inData: targetPath => isGuardedDataDir(targetPath, { dataRoots: [getDshHome()], teamDir: getTeamDir?.() }),
    isPrivatePathBlocked: async (targetPath, botId) => Boolean(
      await services.privacy?.ownerOfPath?.(targetPath, { self: botId, search: true }),
    ),
    onBotUpdate: hook => services.roster?.onBotUpdate?.((bot, prev) => hook({ bot, prev })),
    createSession: async (title, { dir, bot, room } = {}) => {
      const sessionId = room && !bot
        ? mint('session-room')
        : room
          ? `bot-room-${randomUUID()}`
          : mint('session-bot')
      const explicitDir = typeof dir === 'string' && dir.trim() !== ''
        ? dir.trim()
        : (bot?.workDir ?? room?.workDir ?? (bot?.workspaceId ? undefined : getTeamDir?.()))
      await provisionSession(ctx, {
        getState,
        privateBotId: bot?.private === true ? bot.id : undefined,
        sessionId,
        ...(explicitDir ? { cwd: explicitDir } : { workspaceId: bot?.workspaceId }),
        title,
        ...(bot?.agentPreset ? { agentPreset: bot.agentPreset } : {}),
      })
      return sessionId
    },
    configureSession: async (sessionId, { botId, roomId } = {}) => {
      const state = getState()
      const bot = botId ? state.bots?.[botId] : undefined
      const room = roomId ? state.rooms?.[roomId] : undefined
      if (!sessionId || !bot) return
      const { runtimeConfig, extraFolders } = services
      if (bot.model && (typeof ctx.sessionController?.selectModel === 'function' || typeof ctx.sessionController?.resolveAgent === 'function')) {
        const pendingSelections = {}
        await runtimeConfig.applyBotModel(structuredClone(bot), {
          sessions: [sessionId],
          sessionModelSelections: pendingSelections,
        }).catch(err => ctx.logger?.warn?.('omnimux-bots: applyBotModel on session switch failed', err))
        if (Object.keys(pendingSelections).length > 0) {
          await m4Rt.updateState((draft) => {
            draft.sessionModelSelections = { ...(draft.sessionModelSelections ?? {}), ...pendingSelections }
          }).catch(err => ctx.logger?.warn?.('omnimux-bots: persisting sessionModelSelections failed', err))
        }
      }
      if (bot.permission || room?.permission || bot.private === true) {
        await runtimeConfig.applyPermission(bot, sessionId, room)
          .catch(err => ctx.logger?.warn?.('omnimux-bots: applyPermission on session switch failed', err))
      }
      if (bot.private !== true) {
        const dirs = extraFolders.extraDirsOfSession(sessionId)
        if (dirs.length > 0) {
          const sessionObj = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session ?? sessionId
          extraFolders.syncWritableRoots(sessionObj, dirs)
        }
      }
    },
    runningJobs: sid => services.botTasks.runningJobs(sid),
    resolveAgent: async (sid) => {
      const resolved = await ctx.sessionController?.resolveAgent?.(sid)
      return resolved?.agent ?? resolved
    },
    desiredModel: async bot => bot?.model ?? bot?.appliedModel,
    defaultModel: async () => (await services.runtimeConfig?.listSelectableModels?.({ fresh: false }))?.[0]?.ref,
    llmBridge: () => ctx.get?.('omnimuxBotLlmBridge'),
    existingCoordDb: () => services.scheduler?.coordDb,
    emitMemoryChanged: payload => emitBotEvent({ type: 'memory-changed', payload }),
    emitLocalAgentsChanged: payload => emitBotEvent({ type: 'local-agents-changed', payload }),
    chatOwners: {
      get: (sid) => {
        const o = getOwned().get(sid)
        return o && !o.blocked && !o.task && !o.groupMember && !o.relay ? o.bot?.id : undefined
      },
      keys: () => [...getOwned()].filter(([, o]) => o && !o.blocked && !o.task && !o.groupMember && !o.relay).map(([sid]) => sid),
    },
    groupOwners: {
      get: (sid) => {
        const o = getOwned().get(sid)
        return o?.groupMember && o.room ? { botId: o.bot?.id, roomId: o.room.id } : undefined
      },
      keys: () => [...getOwned()].filter(([, o]) => o?.groupMember && o.room).map(([sid]) => sid),
    },
    roomOwners: {
      has: sid => Boolean(getOwned().get(sid)?.relay),
      keys: () => [...getOwned()].filter(([, o]) => o?.relay).map(([sid]) => sid),
    },
    taskOwners: {
      get: (sid) => {
        const o = getOwned().get(sid)
        return o?.task ? { botId: o.bot?.id, taskId: o.task.id, ...(o.task.roomId ? { roomId: o.task.roomId } : {}) } : undefined
      },
      keys: () => [...getOwned()].filter(([, o]) => o?.task).map(([sid]) => sid),
      [Symbol.iterator]: () => [...getOwned()]
        .filter(([, o]) => o?.task)
        .map(([sid, o]) => [sid, { botId: o.bot?.id, taskId: o.task.id, ...(o.task.roomId ? { roomId: o.task.roomId } : {}) }])
        .values(),
    },
    pastOwners: {
      get: (sid) => {
        const o = getOwned().get(sid)
        return o?.blocked && o.bot ? { botId: o.bot.id, ...(o.room ? { roomId: o.room.id } : {}) } : undefined
      },
    },
    groupLinesAfter: async (roomId, since) => services.ledger?.after?.(`group-${roomId}`, since) ?? [],
    backfillGroupLog: async () => {},
    roomActive: roomId => services.groups?.hasActiveRoomTurns?.(roomId) === true || services.groups?.hasActiveRoomCalls?.(roomId) === true,
  }
  return m4Rt
}

/** Mount localAgents, contextRuntime, parts, chatIndex, and memory onto m4Rt and services in exact order. */
export function mountM4Services(ctx, m4Rt, {
  options,
  getDshHome,
  getState,
  getOwned,
  serialize,
  commitDirect,
  services,
}) {
  const localAgents = installLocalAgents(m4Rt)
  localAgents.applyRoutes()
  Object.assign(m4Rt, {
    isLocalAgentRoute: localAgents.isLocalAgentRoute,
    isLocalAgentSession: localAgents.isLocalAgentSession,
    localAgentOf: localAgents.localAgentOf,
    localAgentSupportsFork: localAgents.localAgentSupportsFork,
    localAgentContext: localAgents.localAgentContext,
    localAgentActivity: localAgents.localAgentActivity,
    hasWarmLocalAgentSession: localAgents.hasWarmLocalAgentSession,
    localAgentLaunchPreset: localAgents.localAgentLaunchPreset,
    localAgentCapability: localAgents.localAgentCapability,
    localAgentAsk: localAgents.localAgentAsk,
    localAgentCompact: localAgents.localAgentCompact,
    localAgentNote: localAgents.localAgentNote,
    notifyLocalAgentToolsChanged: localAgents.notifyLocalAgentToolsChanged,
    forgetLocalAgentSession: localAgents.forgetLocalAgentSession,
    pruneLocalAgentSessions: localAgents.pruneLocalAgentSessions,
  })

  const contextRuntime = createContextRuntime(ctx, {
    getState,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sid => getOwned().get(sid),
    botOf: botId => getState().bots?.[botId],
    desiredModel: async bot => bot?.model ?? bot?.appliedModel,
    isLocalAgentRoute: localAgents.isLocalAgentRoute,
    isLocalAgentSession: localAgents.isLocalAgentSession,
    localAgentSupportsFork: localAgents.localAgentSupportsFork,
    localAgentContext: localAgents.localAgentContext,
    localAgentOf: localAgents.localAgentOf,
    sessionTokens: session => services.parts?.sessionTokens?.(session),
    isReadOnly: () => services.scheduler?.isReadOnly?.() === true,
    checkRatio: options?.checkRatio,
    checkTokens: options?.checkTokens,
    warn: m4Rt.warn,
  })
  m4Rt.contextRuntime = contextRuntime
  const parts = installParts(m4Rt)
  const chatIndex = createChatIndexService(ctx, {
    dshHome: getDshHome(),
    getState,
    botOf: botId => getState().bots?.[botId],
    roomOf: roomId => getState().rooms?.[roomId],
    isBotSession: sid => m4Rt.isBotSession(sid),
    isRetiring: sid => parts?.isSwitchingPart?.(sid) === true,
    ownerOfSession: (sid, opts) => services.privacy.ownerOfSession(sid, opts),
    partsOf: (botId, roomId) => parts.partsOf(botId, roomId),
    partsOfThread: (botId, sid) => parts.partsOfThread(botId, sid),
    partLines: (sid, signal, opts) => parts.partLines(sid, signal, opts),
    clock: parts.clock,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  m4Rt.eventsBackwards = (...args) => chatIndex.eventsBackwards(...args)
  m4Rt.forgetChatIndexSession = sid => chatIndex.forgetChatIndexSession(sid)
  const memory = installMemory(m4Rt)

  Object.assign(services, { localAgents, contextRuntime, parts, chatIndex, memory })
  return { localAgents, contextRuntime, parts, chatIndex, memory }
}
