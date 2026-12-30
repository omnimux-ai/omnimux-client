import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { taskAddress } from '../vendor/threads.js'
import { readSessionEvidence, serviceOf } from './delivery.js'
import {
  FORK_CONTEXT_RATIO_LIMIT,
  FORK_EVENT_COUNT_LIMIT,
  MAX_REISSUED_RPC_IDS,
  TEXT_KEPT,
  createSendAdmissionsIndex,
  extractContextOccupancy,
  promptBurnedInEvents,
} from './bot-tasks-helpers.js'
import { createBotTaskLifecycle } from './bot-tasks-lifecycle.js'
import { createBotTaskHandoff } from './bot-tasks-handoff.js'
import { createBotTaskEvents } from './bot-tasks-events.js'
import { createBotTaskTools } from './bot-tasks-tools.js'

export {
  summarizeRecentSessionContext,
  extractLastReply,
  extractContextOccupancy,
} from './bot-tasks-helpers.js'

export function createBotTasksService(ctx, {
  dshHome,
  getState,
  commitState,
  withStateLock,
  deliveryTimeoutMs,
  isUnavailable = () => false,
  ownerOf,
  botOf,
  roomOf,
  runtimeConfig,
  extraFolders,
  scheduler,
  handoffs,
  approvals,
  getTeamDir,
  getDataRoots,
  mintId,
  onSideChatFailureAlert,
  onStateChanged,
  steeringInterrupts = new Map(),
  warn = () => {},
} = {}) {
  const botsDir = typeof dshHome === 'string' && dshHome !== '' ? join(dshHome, 'omnimux', 'bots') : ''
  const reportsDir = botsDir ? join(botsDir, 'task-reports') : ''
  const sendAdmissions = createSendAdmissionsIndex({
    path: botsDir ? join(botsDir, 'send-admissions.jsonl') : undefined,
    warn,
  })
  const settling = new Set()
  const stopPendingSessions = new Set()
  const delivering = new Set()
  const handoffing = new Map()
  const pendingAutoHandoffMsgs = new Map()
  const claimedAutoHandoffMsgs = new Map()
  const pendingStripAutoHandoffMsgs = new Map()
  const strippedEmptyTurnSessions = new Map()
  const turnEndDepth = new Map()
  const activeTurnEndPromises = new Set()
  const deferredSettledBySession = new Map()
  const pendingReconciles = new Set()
  const replacedIds = new Set()
  const skipInterceptIds = new Set()
  const startCallMemo = new Map()
  const reissuedRpcIds = new Map()
  const followUpToolRequests = new WeakMap()
  let localStateChain = Promise.resolve()
  const runtime = { disposed: false }

  function noteReissuedPrompt(ownerKey, sid, fromRpcId, toRpcId) {
    const scope = ownerKey ?? (typeof sid === 'string' && sid !== '' ? sid : undefined)
    if (!scope || typeof fromRpcId !== 'string' || fromRpcId === ''
      || typeof toRpcId !== 'string' || toRpcId === '' || fromRpcId === toRpcId) return
    let map = reissuedRpcIds.get(scope)
    if (map === undefined) {
      map = new Map()
      reissuedRpcIds.set(scope, map)
    }
    map.delete(fromRpcId)
    map.set(fromRpcId, toRpcId)
    while (map.size > MAX_REISSUED_RPC_IDS) {
      map.delete(map.keys().next().value)
    }
  }

  function resolveReissuedRpcId(ownerKey, sid, requestId) {
    const durable = ownerKey ? sendAdmissions.resolveReissuedRpcId(ownerKey, requestId) : requestId
    if (durable && durable !== requestId) return durable
    const scopes = []
    if (ownerKey) scopes.push(ownerKey)
    if (typeof sid === 'string' && sid !== '' && sid !== ownerKey) scopes.push(sid)
    let current = requestId
    const seen = new Set()
    while (current !== undefined && !seen.has(current)) {
      seen.add(current)
      let next
      for (const scope of scopes) {
        next = reissuedRpcIds.get(scope)?.get(current)
        if (next !== undefined) break
      }
      if (next === undefined) break
      current = next
    }
    return current
  }

  function collectReissuedSourceIds(ownerKey, sid, rpcId) {
    const seen = new Set()
    const ids = []
    const pushUnique = (id) => {
      if (typeof id === 'string' && id !== '' && !seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
    if (ownerKey) {
      for (const id of sendAdmissions.collectReissuedSourceIds(ownerKey, rpcId)) pushUnique(id)
    }
    const scopes = []
    if (ownerKey) scopes.push(ownerKey)
    if (typeof sid === 'string' && sid !== '' && sid !== ownerKey) scopes.push(sid)
    const reverse = new Map()
    for (const scope of scopes) {
      const map = reissuedRpcIds.get(scope)
      if (!map) continue
      for (const [from, to] of map) {
        if (typeof from === 'string' && from !== '' && typeof to === 'string' && to !== '') reverse.set(to, from)
      }
    }
    let current = rpcId
    const walkSeen = new Set()
    while (typeof current === 'string' && current !== '' && !walkSeen.has(current)) {
      walkSeen.add(current)
      pushUnique(current)
      current = reverse.get(current)
    }
    return ids
  }

  async function inspectBurnedPrompt(sid, requestId, { checkCold = false, freshAttempt = false, ownerKey } = {}) {
    if (typeof sid !== 'string' || sid === '' || typeof requestId !== 'string' || requestId === '') {
      return { burned: false }
    }
    const agent = serviceOf(ctx, 'agents')?.get?.(sid)
    if (agent !== undefined) {
      for (const list of [agent.inbox?.nextStep ?? [], agent.inbox?.nextTurn ?? []]) {
        if (list.some(msg => msg?.id === requestId || msg?.source?.rpcId === requestId || msg?.source?.idempotencyKey === requestId)) {
          return { burned: false }
        }
      }
    }
    const session = agent?.session ?? serviceOf(ctx, 'sessions')?.get?.(sid)
    if (session !== undefined) {
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : session.events
      return promptBurnedInEvents(events, requestId, { running: agent?.status === 'running' })
    }
    if (!checkCold) return { burned: false }
    if (freshAttempt === true && !requestId.startsWith('im:') && !requestId.startsWith('api:')) {
      const healthy = await sendAdmissions.ensureLoaded()
      if (healthy && ownerKey && !sendAdmissions.hasRecorded(ownerKey, requestId)) {
        return { burned: false }
      }
    }
    try {
      const read = await readSessionEvidence(ctx, sid, AbortSignal.timeout(15_000))
      if (read?.status !== 'ok') return { burned: false }
      return promptBurnedInEvents(read.events, requestId, { running: false })
    } catch {
      return { burned: false }
    }
  }

  function addSessionMsgId(map, sessionId, msgId) {
    let set = map.get(sessionId)
    if (!set) {
      if (map.size >= 200) map.delete(map.keys().next().value)
      set = new Set()
      map.set(sessionId, set)
    }
    if (set.size >= 500) set.delete(set.values().next().value)
    set.add(msgId)
    return set
  }

  function deleteSessionMsgId(map, sessionId, msgId) {
    const set = map.get(sessionId)
    if (!set) return false
    const deleted = set.delete(msgId)
    if (set.size === 0) map.delete(sessionId)
    return deleted
  }

  const runWithStateLock = typeof withStateLock === 'function'
    ? withStateLock
    : (fn) => {
        const next = localStateChain.then(() => fn())
        localStateChain = next.then(() => undefined, () => undefined)
        return next
      }

  const coordDb = () => scheduler?.coordDb
  const hasCoordDb = () => {
    const db = coordDb()
    return db != null && !db.isClosed?.()
  }
  const writableCoordDb = () => hasCoordDb() && coordDb().readonly !== true && scheduler?.isReadOnly?.() !== true

  const reportPath = file => join(reportsDir, file)
  const cleanReportName = (file) => {
    if (typeof file !== 'string') return undefined
    const base = file.startsWith('task-reports/') ? file.slice('task-reports/'.length) : file
    return /^[A-Za-z0-9_-]+\.txt$/.test(base) ? base : undefined
  }

  function writeReportFile(taskId, text) {
    const body = String(text ?? '')
    if (body.length <= TEXT_KEPT) return undefined
    const name = `${String(taskId).replace(/[^A-Za-z0-9_-]/g, '_')}.txt`
    const target = reportPath(name)
    const temp = `${target}.${process.pid}.tmp`
    try {
      mkdirSync(reportsDir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, body, { encoding: 'utf8', mode: 0o600 })
      try { chmodSync(temp, 0o600) } catch {}
      renameSync(temp, target)
      try { chmodSync(target, 0o600) } catch {}
      return name
    } catch (error) {
      warn('omnimux-bots: task report file write failed', error)
      try { rmSync(temp, { force: true }) } catch {}
      return undefined
    }
  }

  function readReportFile(file) {
    const name = cleanReportName(file)
    if (!name) return undefined
    try {
      return readFileSync(reportPath(name), 'utf8')
    } catch {
      return undefined
    }
  }

  function dropReportFile(file) {
    const name = cleanReportName(file)
    if (!name) return
    try { unlinkSync(reportPath(name)) } catch {}
  }

  function buildTaskOwnersMap() {
    const map = new Map()
    const state = getState?.()
    for (const bot of Object.values(state?.bots ?? {})) {
      for (const task of bot?.tasks ?? []) {
        if (!task) continue
        if (task.sessionId) map.set(task.sessionId, { botId: bot.id, taskId: task.id, ...(task.roomId ? { roomId: task.roomId } : {}) })
      }
    }
    return map
  }

  function findTaskGlobal(ref) {
    const key = String(ref ?? '').trim()
    if (!key) return undefined
    const state = getState?.()
    for (const bot of Object.values(state?.bots ?? {})) {
      for (const task of bot?.tasks ?? []) {
        if (task?.id === key || task?.title === key) return { bot, task }
      }
    }
    return undefined
  }

  function findTaskScoped(bot, ref, roomId) {
    const key = String(ref ?? '').trim()
    if (!bot || !key) return undefined
    const scoped = (bot.tasks ?? []).filter(t => (roomId === undefined ? t.roomId === undefined : t.roomId === roomId))
    return scoped.find(t => t.id === key) ?? scoped.findLast(t => t.title === key)
  }

  function taskBySession(sessionId) {
    if (!sessionId) return undefined
    const state = getState?.()
    for (const bot of Object.values(state?.bots ?? {})) {
      const task = (bot?.tasks ?? []).find(t => t?.sessionId === sessionId)
      if (task) return { bot, task }
    }
    return undefined
  }

  function taskWorkIdOf(task) {
    if (!task) return undefined
    return task.workId ?? task.exchangeId ?? taskAddress(task.id)
  }

  function isLocalCliBot(bot) {
    const ref = bot?.appliedModel ?? bot?.model ?? ''
    return typeof ref === 'string' && ref.startsWith('local-')
  }

  function runningJobs(sessionId) {
    try {
      const list = serviceOf(ctx, 'jobs')?.list?.(sessionId)
      if (!Array.isArray(list)) return []
      return list.filter(j => j && !['completed', 'failed', 'killed', 'exited', 'done', 'stopped'].includes(j.status))
    } catch {
      return []
    }
  }

  function isTaskCaller(agent) {
    const id = agent?.id ?? agent?.session?.id
    if (!id) return false
    const owner = ownerOf?.(id)
    if (owner?.task && !owner.foreground) return true
    return buildTaskOwnersMap().has(id)
  }

  function callerScopeOf(agent) {
    const id = agent?.id ?? agent?.session?.id
    if (!id || isTaskCaller(agent)) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const live = serviceOf(ctx, 'agents')?.get?.(id)
    if (live && live !== agent) return undefined
    if (owner.groupMember && owner.room) {
      return { bot: owner.bot, roomId: owner.room.id, sessionId: id }
    }
    if (owner.foreground) {
      return { bot: owner.bot, roomId: undefined, sessionId: id }
    }
    return undefined
  }

  async function resolveContextWindow(bot, sessionId) {
    const session = serviceOf(ctx, 'sessions')?.get?.(sessionId) ?? serviceOf(ctx, 'agents')?.get?.(sessionId)?.session
    const reqCtxWindow = session?.requestContext?.()?.contextWindow
    if (typeof reqCtxWindow === 'number' && reqCtxWindow > 0) return reqCtxWindow
    const bridge = serviceOf(ctx, 'omnimuxBotLlmBridge')
    const modelRef = bot?.appliedModel ?? bot?.model
    if (typeof bridge?.listSelectableModels === 'function' && modelRef) {
      try {
        const list = await bridge.listSelectableModels({ includeUnavailable: true })
        const hit = list.find(m => m.ref === modelRef)
        if (typeof hit?.contextWindow === 'number' && hit.contextWindow > 0) return hit.contextWindow
      } catch {}
    }
    return undefined
  }

  async function shouldForkTask(bot, fromSessionId, resolvedDir) {
    if (isLocalCliBot(bot)) return { fork: false, events: [] }
    if (resolvedDir !== undefined && resolvedDir !== null && resolvedDir !== (bot.workDir ?? getTeamDir?.())) {
      return { fork: false, events: [] }
    }
    if (typeof serviceOf(ctx, 'sessionController')?.fork !== 'function') {
      return { fork: false, events: [] }
    }
    const evidence = await readSessionEvidence(ctx, fromSessionId)
    const events = evidence.status === 'ok' ? evidence.events : []
    const contextWindow = await resolveContextWindow(bot, fromSessionId)
    const { ratio, ownEvents, hasCompletedTurn } = extractContextOccupancy(events, contextWindow)
    if (!hasCompletedTurn) return { fork: false, events }
    const withinBudget = ratio !== undefined
      ? ratio <= FORK_CONTEXT_RATIO_LIMIT
      : ownEvents <= FORK_EVENT_COUNT_LIMIT
    return { fork: withinBudget, events }
  }

  let handoff
  let events

  const {
    openTaskSession,
    applyTaskConfig,
    settleTask,
    startTask,
    isOrdinaryDelegation,
    deliverToTask,
    pendingNativeStop,
    stopTask,
    stopAllTasksOfBot,
    forgetBotTasks,
  } = createBotTaskLifecycle({
    ctx,
    getState,
    commitState,
    deliveryTimeoutMs,
    isUnavailable,
    ownerOf,
    botOf,
    roomOf,
    runtimeConfig,
    extraFolders,
    scheduler,
    handoffs,
    approvals,
    getTeamDir,
    getDataRoots,
    mintId,
    onStateChanged,
    warn,
    runtime,
    settling,
    stopPendingSessions,
    delivering,
    steeringInterrupts,
    pendingAutoHandoffMsgs,
    claimedAutoHandoffMsgs,
    pendingStripAutoHandoffMsgs,
    strippedEmptyTurnSessions,
    runWithStateLock,
    coordDb,
    hasCoordDb,
    writableCoordDb,
    writeReportFile,
    dropReportFile,
    buildTaskOwnersMap,
    findTaskGlobal,
    findTaskScoped,
    taskBySession,
    taskWorkIdOf,
    isLocalCliBot,
    runningJobs,
    callerScopeOf,
    shouldForkTask,
    sendAdmissions,
    inspectBurnedPrompt,
    noteReissuedPrompt,
    resolveReissuedRpcId,
    collectReissuedSourceIds,
    clearLostUserPrompt: (...args) => events?.clearLostUserPrompt?.(...args),
    recoverLostPrompts: (...args) => events?.recoverLostPrompts?.(...args),
    currentSessionBind: (...args) => handoff.currentSessionBind(...args),
    reconcileSettledWork: (...args) => events.reconcileSettledWork(...args),
  })

  handoff = createBotTaskHandoff({
    ctx,
    getState,
    commitState,
    isUnavailable,
    ownerOf,
    botOf,
    runtimeConfig,
    extraFolders,
    scheduler,
    approvals,
    getTeamDir,
    mintId,
    onStateChanged,
    warn,
    runtime,
    handoffing,
    strippedEmptyTurnSessions,
    runWithStateLock,
    coordDb,
    hasCoordDb,
    writableCoordDb,
    taskWorkIdOf,
    runningJobs,
    openTaskSession,
    applyTaskConfig,
  })

  const {
    shouldSpawnPeerTask,
    isPendingSessionBind,
    reserveHandoffTask,
    recoverPendingSessionBind,
    spawnBotHandoffTask,
    markStrippedEmptySession,
    findPeerWorkOnSession,
    mustIsolateHiddenWork,
    moveForegroundToBackground,
  } = handoff

  events = createBotTaskEvents({
    ctx,
    getState,
    commitState,
    isUnavailable,
    ownerOf,
    botOf,
    scheduler,
    approvals,
    onSideChatFailureAlert,
    warn,
    runtime,
    settling,
    stopPendingSessions,
    delivering,
    handoffing,
    pendingAutoHandoffMsgs,
    claimedAutoHandoffMsgs,
    pendingStripAutoHandoffMsgs,
    strippedEmptyTurnSessions,
    turnEndDepth,
    activeTurnEndPromises,
    deferredSettledBySession,
    steeringInterrupts,
    pendingReconciles,
    replacedIds,
    skipInterceptIds,
    addSessionMsgId,
    deleteSessionMsgId,
    runWithStateLock,
    coordDb,
    hasCoordDb,
    writableCoordDb,
    readReportFile,
    findTaskGlobal,
    findTaskScoped,
    taskBySession,
    taskWorkIdOf,
    runningJobs,
    settleTask,
    findPeerWorkOnSession,
    markStrippedEmptySession,
    moveForegroundToBackground,
    mustIsolateHiddenWork,
    sendAdmissions,
    noteReissuedPrompt,
    collectReissuedSourceIds,
  })

  const {
    offInboxInserted,
    offInboxClaimed,
    offAutoHandoffPreStep,
    offTaskTurnEnd,
    offWorkSettled,
    offWorkHeld,
    flushSettled,
    reconcileTasksAfterRestart,
    tasksView,
    readTaskReportContent,
    recoverLostPrompts,
    clearLostUserPrompt,
    hasLostUserPrompts,
    clearLostPromptState,
  } = events

  const { definitions, disposers } = createBotTaskTools({
    ctx,
    botOf,
    scheduler,
    startCallMemo,
    followUpToolRequests,
    coordDb,
    hasCoordDb,
    needInputWorksFor: botId => handoffs?.needInputWorksFor?.(botId) ?? [],
    findTaskScoped,
    taskWorkIdOf,
    isTaskCaller,
    callerScopeOf,
    startTask,
    isOrdinaryDelegation,
    deliverToTask,
    pendingNativeStop,
    stopTask,
    readTaskReportContent,
    runningJobs,
  })

  function close() {
    if (runtime.disposed) return
    runtime.disposed = true
    offWorkSettled?.()
    offWorkHeld?.()
    offInboxInserted()
    offInboxClaimed()
    offAutoHandoffPreStep()
    offTaskTurnEnd()
    for (const release of disposers.reverse()) {
      try { release?.() } catch {}
    }
    pendingAutoHandoffMsgs.clear()
    claimedAutoHandoffMsgs.clear()
    pendingStripAutoHandoffMsgs.clear()
    strippedEmptyTurnSessions.clear()
    turnEndDepth.clear()
    activeTurnEndPromises.clear()
    deferredSettledBySession.clear()
    steeringInterrupts.clear()
    replacedIds.clear()
    skipInterceptIds.clear()
    startCallMemo.clear()
    reissuedRpcIds.clear()
    stopPendingSessions.clear()
    clearLostPromptState()
    sendAdmissions.dispose()
  }

  return {
    definitions,
    startTask,
    deliverToTask,
    stopTask,
    isStopPending: sessionId => stopPendingSessions.has(sessionId),
    stopAllTasksOfBot,
    forgetBotTasks,
    shouldSpawnPeerTask,
    isPendingSessionBind,
    reserveHandoffTask,
    spawnBotHandoffTask,
    recoverPendingSessionBind,
    mustIsolateHiddenWork,
    moveForegroundToBackground,
    reconcileTasksAfterRestart,
    flushSettled,
    tasksView,
    readTaskReportContent,
    recoverLostPrompts,
    clearLostUserPrompt,
    hasLostUserPrompts,
    taskBySession,
    runningJobs,
    isTaskSession: sid => buildTaskOwnersMap().has(sid),
    close,
  }
}
