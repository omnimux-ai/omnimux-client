/**
 * AGPL-3.0 OmniMux Bots memory facade: agent tool surface, panel HTTP service,
 * auxiliary LLM completion helpers, and lifecycle wiring over `memory-store.js`
 * and `memory-recall.js`.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  MEMORY_LIMITS,
  addLink,
  cleanEntry,
  cleanTopic,
  formatEntry,
  insertEntry,
  isExpired,
  looksSecret,
  matchEntries,
  parseAsk,
  parseMemory,
  parseReview,
  removeLink,
  reviewEntries,
  splitMeta,
} from '../vendor/memory-entries.js'
import { writtenIn } from '../vendor/memory-copy.js'
import { splitRef } from './context-runtime.js'
import { SYSTEM_USER_ACTOR, TEAM_SCOPE, createMemoryStore } from './memory-store.js'
import { createMemoryRecall } from './memory-recall.js'
import { installReview } from './memory-review.js'
import { installTidy } from './memory-tidy.js'
import {
  SHUTDOWN_FLUSH_TIMEOUT_MS,
  disabledMemoryApi,
  fileDisplayName,
} from './memory-helpers.js'
import { createMemoryLlm } from './memory-llm.js'
import { createMemoryTools } from './memory-tools.js'
import { createMemoryPanel } from './memory-panel.js'

export {
  MEMORY_LIMITS,
  addLink,
  cleanEntry,
  cleanTopic,
  formatEntry,
  insertEntry,
  looksSecret,
  matchEntries,
  parseAsk,
  parseMemory,
  parseReview,
  removeLink,
  reviewEntries,
  splitMeta,
  writtenIn,
}

export function install(rt) {
  const ctx = rt.ctx
  const config = rt.config ?? {}
  if (config.memory === false) {
    const stub = disabledMemoryApi()
    Object.assign(rt, stub)
    rt.botMemoryEntryCount = async () => 0
    return stub
  }

  const root = join(rt.home, 'memory')
  try {
    mkdirSync(root, { recursive: true })
  } catch (err) {
    rt.warn('omnimux-bots: cannot prepare memory root %s: %s', root, err)
  }

  const summariesDir = join(root, 'summaries')
  let closed = false
  let panel

  const store = createMemoryStore(rt, {
    root,
    today: () => recall?.today?.() ?? new Date().toISOString().slice(0, 10),
    onBeforeArchiveBot: botId => {
      const chatSid = rt.chatOf?.(botId)
      const groupSids = rt.groupSessionsOf?.(botId) ?? []
      reviewSvc?.forgetBotReview?.(chatSid ? [chatSid, ...groupSids] : groupSids)
      tidySvc?.forgetScope?.(`bot:${botId}`)
      recall?.clearWindowForBot?.(botId)
      panel?.clearPanelSummary?.(botId)
    },
    onBeforeArchiveGroup: room => {
      const roomId = typeof room === 'string' ? room : room?.id
      const sessionIds = room && typeof room === 'object' ? Object.values(room.sessions ?? {}) : []
      reviewSvc?.forgetGroupReview?.(roomId, sessionIds)
      if (roomId) tidySvc?.forgetScope?.(`group:${roomId}`)
      panel?.clearPanelSummary?.(roomId)
    },
  })

  const scopeDisplayLabel = (scope, viewerBotId) => {
    if (scope.kind === 'team') return 'the team memory'
    if (scope.kind === 'group') return 'the group memory'
    if (viewerBotId && scope.botId === viewerBotId) return 'your memory'
    const owner = rt.botOf(scope.botId)
    return owner ? `${owner.name}'s memory` : 'that Bot\'s memory'
  }

  const {
    ownScope,
    groupScope,
    scopeKey,
    dirOf,
    keeperOf,
    mainLimit,
    writesTeam,
    writable,
    loadScope,
    searchEntries,
    allEntries,
    queued,
    settled,
    recover,
    recoverPending,
    publish,
    writeStep,
    removeStep,
    appendStep,
    truncateStep,
    writeText,
    changedSince,
    readdGuarded,
    secretEntry,
    entryProblem,
    addEntry,
    replaceEntry,
    removeEntry,
    archiveBotMemory,
    archiveGroupMemory,
    memoryNews,
  } = store

  const tagOfScope = (scope, viewerBotId) => {
    if (scope.kind === 'team') return 'team'
    if (scope.kind === 'group') return 'group'
    if (scope.botId === viewerBotId) return 'yours'
    return rt.botOf(scope.botId)?.name ?? '?'
  }

  let recall
  const {
    resolveModelForBot,
    currentLanguage,
    completeWithModel,
    botShot: baseBotShot,
    estimatePanelCharBudget,
    abortActiveControllers,
  } = createMemoryLlm({
    rt,
    ctx,
    noteWindow: (...args) => recall.noteWindow(...args),
    windowTokenCap: (...args) => recall.windowTokenCap(...args),
    isClosed: () => closed,
  })

  async function resolveShotRoute(bot, reviewRoute) {
    const configured = splitRef(bot?.model) ?? splitRef(bot?.appliedModel)
    const desired = typeof rt.desiredModel === 'function'
      ? await rt.desiredModel(bot)
      : (bot?.model ?? bot?.appliedModel)
    const own = splitRef(desired)
    const localOwn = rt.isLocalAgentRoute?.(own?.provider) === true
    if (reviewRoute !== undefined && !localOwn) {
      const fallbackRef = typeof rt.defaultModel === 'function' ? await rt.defaultModel() : undefined
      const authorizedProvider = configured?.provider ?? splitRef(fallbackRef)?.provider
      return { route: reviewRoute, authorizedProvider }
    }
    const resolvedRef = own ? desired : await resolveModelForBot(bot)
    const route = own ?? splitRef(resolvedRef)
    const authorizedProvider = configured?.provider ?? route?.provider
    return { route, authorizedProvider }
  }

  async function botShot(bot, systemPrompt, prompt, tag = {}, options = {}) {
    const {
      reviewRoute,
      signal,
      crossProviderText,
      onCrossProvider,
      forbidCrossProvider = false,
    } = options ?? {}
    signal?.throwIfAborted?.()
    if (crossProviderText === undefined && !forbidCrossProvider && reviewRoute === undefined) {
      return baseBotShot(bot, systemPrompt, prompt, tag)
    }
    const { route, authorizedProvider } = await resolveShotRoute(bot, reviewRoute)
    signal?.throwIfAborted?.()
    const payloadFor = (target) => {
      const different = authorizedProvider === undefined || target?.provider !== authorizedProvider
      if (different) {
        if (forbidCrossProvider) {
          onCrossProvider?.()
          const skipped = new Error('Skipped cross-provider auxiliary request')
          skipped.code = 'MEMORY_CROSS_PROVIDER_SKIPPED'
          throw skipped
        }
        if (crossProviderText !== undefined) {
          onCrossProvider?.()
          return crossProviderText
        }
      }
      return prompt
    }
    if (route && rt.isLocalAgentRoute?.(route.provider) === true && typeof rt.localAgentAsk === 'function') {
      const promptForRoute = (crossProviderText !== undefined || forbidCrossProvider)
        ? actualRoute => payloadFor({ provider: actualRoute })
        : undefined
      const initialPrompt = payloadFor(route)
      const text = await rt.localAgentAsk(bot, systemPrompt, initialPrompt, {
        ...tag,
        botId: bot.id,
        route: route.provider,
        ...(promptForRoute === undefined ? {} : { promptForRoute }),
      })
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Error('Local CLI auxiliary completion returned empty output.')
      }
      return text
    }
    const effectivePrompt = payloadFor(route)
    if (reviewRoute !== undefined && route) {
      return completeWithModel(`${route.provider}/${route.model}`, systemPrompt, effectivePrompt, { ...tag, botId: bot.id })
    }
    return baseBotShot(bot, systemPrompt, effectivePrompt, tag)
  }

  function isPrivacyRestrictedAuxiliary(bot, roomId) {
    if (bot?.private === true || rt.isPrivate?.(bot?.id) === true) return true
    if (roomId === undefined) return false
    const archivedPrivate = Array.isArray(rt.state?.privateArchives) ? rt.state.privateArchives : []
    const isArchivedId = id => archivedPrivate.some(entry => entry?.id === id)
    if (typeof roomId !== 'string' || roomId === '') return true
    const room = rt.roomOf?.(roomId)
    if (!room) return true
    if (!Array.isArray(room.members) || room.members.length === 0) return true
    for (const memberId of room.members) {
      if (isArchivedId(memberId)) return true
      const member = rt.botOf?.(memberId)
      if (!member || member.private === true || rt.isPrivate?.(memberId) === true) return true
    }
    const isPrivateOrArchivedId = id => (
      isArchivedId(id) || rt.isPrivate?.(id) === true || rt.botOf?.(id)?.private === true
    )
    if (Object.keys(room.sessions ?? {}).some(isPrivateOrArchivedId)) return true
    if (Object.keys(room.segments ?? {}).some(isPrivateOrArchivedId)) return true
    if (Array.isArray(room.log) && room.log.some(line => isPrivateOrArchivedId(line?.botId))) return true
    return false
  }

  function auxiliaryModelRoute(bot, { roomId, privacyRestricted = false, deferUnknownOwnProvider = false } = {}) {
    const route = splitRef(rt.state?.prefs?.auxiliaryModel)
    if (!route?.model || rt.isLocalAgentRoute?.(route.provider) === true || route.provider.startsWith('local-')) {
      return undefined
    }
    const ownRef = splitRef(bot?.model ?? bot?.appliedModel)
    const ownProvider = ownRef?.provider
    if (ownProvider !== undefined && (rt.isLocalAgentRoute?.(ownProvider) === true || ownProvider.startsWith('local-'))) {
      return undefined
    }
    const restricted = privacyRestricted === true || isPrivacyRestrictedAuxiliary(bot, roomId)
    if (restricted && ownProvider !== route.provider && !(deferUnknownOwnProvider && ownProvider === undefined)) {
      return undefined
    }
    if (ownRef !== undefined && ownRef.provider === route.provider && ownRef.model === route.model) {
      return undefined
    }
    return route
  }

  async function resolveAuxiliaryRoute(bot, { roomId, forbidCrossProvider = false, privacyRestricted = false } = {}) {
    const auxRoute = auxiliaryModelRoute(bot, { roomId, privacyRestricted, deferUnknownOwnProvider: true })
    if (auxRoute === undefined) return undefined
    const restricted = privacyRestricted === true || isPrivacyRestrictedAuxiliary(bot, roomId)
    if (bot === undefined) {
      if (forbidCrossProvider || restricted) return undefined
      return { route: auxRoute, authorizedProvider: undefined }
    }
    const ownInfo = await resolveShotRoute(bot).catch(() => undefined)
    if (ownInfo === undefined) return undefined
    const ownResolved = ownInfo.route
    if (forbidCrossProvider && (ownInfo.authorizedProvider === undefined || ownInfo.authorizedProvider !== auxRoute.provider)) {
      return undefined
    }
    if (restricted && (ownResolved?.provider !== auxRoute.provider || ownInfo.authorizedProvider !== auxRoute.provider)) {
      return undefined
    }
    if (ownResolved !== undefined) {
      if (rt.isLocalAgentRoute?.(ownResolved.provider) === true || ownResolved.provider.startsWith('local-')) {
        return undefined
      }
      if (ownResolved.provider === auxRoute.provider && ownResolved.model === auxRoute.model) {
        return undefined
      }
    }
    return { route: auxRoute, authorizedProvider: ownInfo.authorizedProvider }
  }

  async function auxiliaryShot(bot, systemPrompt, prompt, tag = {}, options = {}) {
    const {
      validate,
      fallbackText,
      fallbackSystem,
      fallbackCrossProviderText,
      onFallback,
      roomId,
      privacyRestricted = false,
      taskLabel = 'memory task',
      ...shotOpts
    } = options ?? {}
    const callBotShot = (...args) => (rt.botShot ?? botShot)(...args)
    const resolvedAux = await resolveAuxiliaryRoute(bot, {
      roomId,
      forbidCrossProvider: shotOpts.forbidCrossProvider === true,
      privacyRestricted,
    })
    const auxRoute = resolvedAux?.route
    const authorizedProvider = resolvedAux?.authorizedProvider
    const differentProvider = auxRoute !== undefined
      && (authorizedProvider === undefined || auxRoute.provider !== authorizedProvider)
    const resolveFallback = async (afterAuxiliary = false) => {
      onFallback?.({ afterAuxiliary })
      const nextText = typeof fallbackText === 'function' ? await fallbackText({ afterAuxiliary }) : (fallbackText ?? prompt)
      const nextSystem = typeof fallbackSystem === 'function' ? await fallbackSystem({ afterAuxiliary }) : (fallbackSystem ?? systemPrompt)
      const nextCrossProvider = typeof fallbackCrossProviderText === 'function'
        ? await fallbackCrossProviderText({ afterAuxiliary })
        : (fallbackCrossProviderText ?? shotOpts.crossProviderText)
      return {
        text: nextText,
        system: nextSystem,
        opts: nextCrossProvider === undefined ? shotOpts : { ...shotOpts, crossProviderText: nextCrossProvider },
      }
    }
    if (auxRoute === undefined || (differentProvider && shotOpts.forbidCrossProvider === true)) {
      const fb = await resolveFallback(false)
      return callBotShot(bot, fb.system, fb.text, tag, fb.opts)
    }
    shotOpts.signal?.throwIfAborted?.()
    const auxPrompt = differentProvider && shotOpts.crossProviderText !== undefined
      ? shotOpts.crossProviderText
      : prompt
    try {
      const reply = await completeWithModel(
        `${auxRoute.provider}/${auxRoute.model}`,
        systemPrompt,
        auxPrompt,
        { ...tag, ...(bot?.id ? { botId: bot.id } : {}) },
      )
      shotOpts.signal?.throwIfAborted?.()
      if (typeof validate === 'function' && !validate(reply)) {
        rt.warn?.('omnimux-bots: %s on auxiliary model %s/%s returned unparseable reply, falling back to Bot model', taskLabel, auxRoute.provider, auxRoute.model)
        const fb = await resolveFallback(true)
        return callBotShot(bot, fb.system, fb.text, tag, fb.opts)
      }
      if (differentProvider) shotOpts.onCrossProvider?.()
      return reply
    } catch (err) {
      if (shotOpts.signal?.aborted) throw err
      rt.warn?.('omnimux-bots: %s on auxiliary model %s/%s failed, falling back to Bot model: %s', taskLabel, auxRoute.provider, auxRoute.model, err?.message ?? err)
      const fb = await resolveFallback(true)
      return callBotShot(bot, fb.system, fb.text, tag, fb.opts)
    }
  }

  function reviewShot(bot, systemPrompt, prompt, tag = {}, options = {}) {
    const route = splitRef(rt.state?.prefs?.memoryReviewModel)
    const reviewRoute = route?.model && !rt.isLocalAgentRoute?.(route.provider) && !route.provider.startsWith('local-')
      ? route
      : undefined
    if (reviewRoute !== undefined) {
      return botShot(bot, systemPrompt, prompt, tag, { ...options, reviewRoute })
    }
    return auxiliaryShot(bot, systemPrompt, prompt, tag, { ...options, taskLabel: 'memory review' })
  }

  recall = createMemoryRecall(rt, store, rt.contextRuntime, {
    reviewOn: () => rt.state?.prefs?.memoryReview !== false,
    resolveModelForBot,
    tagOf: tagOfScope,
    roomIdOf: sid => rt.groupOwners?.get?.(sid)?.roomId,
  })

  const { today, noteWindow, windowUsable, renewMemory, freshMemoryView, pruneSnapshots } = recall

  const {
    resolveTaskOwner,
    definitions,
    disposeTools,
  } = createMemoryTools({
    rt,
    ctx,
    store,
    scopeDisplayLabel,
    tagOfScope,
    today,
  })

  const reviewSvc = installReview(rt, {
    root,
    reviewOn: () => rt.state?.prefs?.memoryReview !== false,
    mainLimit,
    TEAM: TEAM_SCOPE,
    ownScope,
    groupScope,
    keeperOf,
    writesTeam,
    labelOf: scopeDisplayLabel,
    fileName: fileDisplayName,
    today,
    writeText,
    settled,
    loadScope,
    addEntry,
    replaceEntry,
    removeEntry,
    entryProblem,
    secretEntry,
    botShot,
    reviewShot,
    languageNow: currentLanguage,
    taskOwnerOf: resolveTaskOwner,
  })

  function teamCoreLinesSync(budget = 3_000) {
    if (budget <= 0) return []
    const day = today()
    let teamMain
    try {
      ;[teamMain] = loadScope(TEAM_SCOPE)
    } catch {
      return []
    }
    if (!teamMain || !Array.isArray(teamMain.entries) || teamMain.entries.length === 0) return []
    const lines = []
    let used = 0
    for (const entry of teamMain.entries) {
      if (isExpired(entry, day)) continue
      if (String(entry.meta?.until ?? '').trim() !== '') continue
      const cost = entry.text.length + 3
      if (used + cost > budget) break
      lines.push(entry.text)
      used += cost
    }
    return lines
  }

  async function teamCoreLinesAsync(budget = 3_000) {
    if (budget <= 0) return []
    return settled(() => teamCoreLinesSync(budget)).catch(() => [])
  }

  function botMemoryEntryCount(botId) {
    if (rt.botOf?.(botId) === undefined) return 0
    const day = today()
    try {
      const entries = searchEntries(ownScope(botId))
      return entries.filter(entry => !isExpired(entry, day)).length
    } catch {
      return 0
    }
  }

  const tidySvc = installTidy(rt, {
    TEAM: TEAM_SCOPE,
    ownScope,
    groupScope,
    keeperOf,
    scopeKey,
    dirOf,
    today,
    queued,
    recoverPending,
    writable,
    settled,
    loadScope,
    searchEntries,
    publish,
    writeStep,
    removeStep,
    appendStep,
    truncateStep,
    writeText,
    botShot,
    auxiliaryShot,
    languageNow: currentLanguage,
    allEntries,
    entryProblem,
    USER: SYSTEM_USER_ACTOR,
    changedSince,
    noteWindow,
    windowUsable,
    readdGuarded,
    teamCoreLinesSync,
    teamCoreLinesAsync,
  })

  panel = createMemoryPanel({
    rt,
    store,
    summariesDir,
    scopeDisplayLabel,
    today,
    currentLanguage,
    botShot,
    estimatePanelCharBudget,
    tidySvc,
    isClosed: () => closed,
  })

  const {
    memoryView,
    memoryAsk,
    memoryForget,
    memoryEdit,
    memoryAdd,
    memoryLayer,
    memoryMove,
    memoryPin,
    memoryHistory,
    memoryRestore,
    memoryTidyUndo,
    memoryTidyRun,
    setMemoryConfig,
    memoryEndpoint,
    waitActiveSummaries,
  } = panel

  function close() {
    if (closed) return
    closed = true
    abortActiveControllers()
    recall?.close?.()
    reviewSvc?.close?.()
    tidySvc?.close?.()
    disposeTools()
  }

  async function flush({ timeoutMs } = {}) {
    const summaryWait = waitActiveSummaries()
    const capMs = typeof timeoutMs === 'number' && timeoutMs >= 0
      ? timeoutMs
      : (closed ? SHUTDOWN_FLUSH_TIMEOUT_MS : 0)
    const boundedSummaries = capMs > 0
      ? new Promise(resolve => {
          const timer = setTimeout(resolve, capMs)
          timer.unref?.()
          summaryWait.then(() => { clearTimeout(timer); resolve() })
        })
      : summaryWait
    await Promise.allSettled([store.flush(), boundedSummaries])
  }

  const api = {
    memoryEnabled: true,
    definitions,
    renewMemory,
    freshMemoryView,
    archiveBotMemory,
    archiveGroupMemory,
    migratePrivateJournal: botId => store.migratePrivateJournal(botId),
    memoryEndpoint,
    memoryView,
    memoryAsk,
    memoryAdd,
    memoryEdit,
    memoryForget,
    memoryPin,
    memoryLayer,
    memoryMove,
    memoryHistory,
    memoryRestore,
    memoryTidyUndo,
    memoryTidyRun,
    setMemoryConfig,
    memoryReviews: reviewSvc.memoryReviews,
    memoryNews,
    botShot,
    tidyMemoryNow: tidySvc.tidyNow,
    tidyMemoryTick: tidySvc.tidyTick,
    recoverMemory: recover,
    flush,
    pruneMemorySnapshots: pruneSnapshots,
    close,
  }
  Object.assign(rt, api)
  rt.botMemoryEntryCount = botMemoryEntryCount
  return api
}
