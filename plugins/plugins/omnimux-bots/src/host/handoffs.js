import { join } from 'node:path'
import { detectSupersededRevisionWarning } from './delivery.js'
import { createRequestsService } from './requests.js'
import { createHandoffsReceipts } from './handoffs-receipts.js'
import { createHandoffsWork } from './handoffs-work.js'
import { createHandoffsDispatch } from './handoffs-dispatch.js'
import { createHandoffTools } from './handoffs-tools.js'

export { detectSupersededRevisionWarning }

export function createHandoffsService(ctx, {
  dshHome,
  getState,
  ownerOf,
  botOf,
  roomOf,
  roster,
  privacy,
  scheduler,
  getBotTasks,
  getGroups,
  teamDirOf,
  onStateChanged,
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  const resultsDir = join(botsDir, 'handoff-results')
  let disposed = false

  const coordDb = () => scheduler?.coordDb
  const hasCoordDb = () => {
    const db = coordDb()
    return db != null && !db.isClosed?.()
  }
  const writes = () => scheduler?.isReadOnly?.() !== true
  const writableCoordDb = () => hasCoordDb() && coordDb().readonly !== true && writes()

  const requests = createRequestsService({
    getCoordDb: coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
    warn,
  })

  const nameOf = id => botOf?.(id)?.name

  const {
    resultName,
    keptName,
    keepResultFile,
    readResultFile,
    spillLongMessage,
    readResultReceipt,
    pruneOrphanResultFiles,
  } = createHandoffsReceipts({
    ctx,
    resultsDir,
    coordDb,
    hasCoordDb,
    writes,
    isDisposed: () => disposed,
    warn,
  })

  const {
    nextWorkRef,
    workspaceOf,
    ensureForegroundWorkForBot,
    createCall,
    findDbWork,
    resolveWork,
    closedWorkOf,
    resolveWorkForSession,
    upstreamOf,
    askBackWork,
    answerWork,
    cancelWork,
    resumePausedWork,
    cancelWorkByUser,
    recordWorkProgress,
    holdWork,
    hasHeldWork,
    answerText,
    needInputWorksFor,
    openWorksBetween,
    forgetBotWork,
    waitingView,
    pausedWorksView,
    worksView,
    clearHeldAnswer,
    clearAllHeldAnswers,
  } = createHandoffsWork({
    ctx,
    ownerOf,
    botOf,
    roomOf,
    scheduler,
    getBotTasks,
    teamDirOf,
    onStateChanged,
    coordDb,
    hasCoordDb,
    writableCoordDb,
    requests,
    nameOf,
    resultName,
    keptName,
    readResultFile,
    readResultReceipt,
  })

  const {
    resolveCaller,
    dispatchDelegation,
  } = createHandoffsDispatch({
    ctx,
    getState,
    ownerOf,
    scheduler,
    getBotTasks,
    getGroups,
    onStateChanged,
    warn,
    coordDb,
    hasCoordDb,
    nextWorkRef,
    spillLongMessage,
    workspaceOf,
    ensureForegroundWorkForBot,
    createCall,
  })

  const {
    definitions,
    disposers,
  } = createHandoffTools({
    ctx,
    botOf,
    roster,
    privacy,
    scheduler,
    getBotTasks,
    onStateChanged,
    warn,
    coordDb,
    hasCoordDb,
    requests,
    spillLongMessage,
    findDbWork,
    resolveWork,
    closedWorkOf,
    resolveWorkForSession,
    upstreamOf,
    askBackWork,
    answerWork,
    cancelWork,
    needInputWorksFor,
    openWorksBetween,
    resolveCaller,
    dispatchDelegation,
  })

  const offSettled = scheduler?.addWorkSettledListener?.(({ work } = {}) => {
    if (work) {
      clearHeldAnswer(work.workId)
      void pruneOrphanResultFiles().catch(() => {})
    }
    onStateChanged?.()
  })

  function close() {
    if (disposed) return
    disposed = true
    offSettled?.()
    for (const release of disposers.reverse()) {
      try { release?.() } catch {}
    }
    clearAllHeldAnswers()
    requests.clearCache()
  }

  return {
    definitions,
    requests,
    ensureForegroundWorkForBot,
    createCall,
    findDbWork,
    resolveWork,
    closedWorkOf,
    resolveWorkForSession,
    upstreamOf,
    askBackWork,
    answerWork,
    cancelWork,
    resumePausedWork,
    cancelWorkByUser,
    recordWorkProgress,
    holdWork,
    hasHeldWork,
    answerText,
    needInputWorksFor,
    openWorksBetween,
    forgetBotWork,
    waitingView,
    pausedWorksView,
    worksView,
    keepResultFile,
    readResultFile,
    spillLongMessage,
    pruneOrphanResultFiles,
    close,
  }
}
