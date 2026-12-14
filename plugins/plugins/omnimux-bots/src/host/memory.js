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
    botShot,
    estimatePanelCharBudget,
    abortActiveControllers,
  } = createMemoryLlm({
    rt,
    ctx,
    noteWindow: (...args) => recall.noteWindow(...args),
    windowTokenCap: (...args) => recall.windowTokenCap(...args),
    isClosed: () => closed,
  })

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
    languageNow: currentLanguage,
    taskOwnerOf: resolveTaskOwner,
  })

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
    languageNow: currentLanguage,
    allEntries,
    entryProblem,
    USER: SYSTEM_USER_ACTOR,
    changedSince,
    noteWindow,
    windowUsable,
    readdGuarded,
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
  return api
}
