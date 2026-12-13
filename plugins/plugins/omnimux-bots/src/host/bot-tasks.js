import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { buildFallbackContext } from '../vendor/context-pack.js'
import { ACTIVE_TASK_STATUSES, foregroundAddress, pushThreadPart, roomMemberAddress, taskAddress } from '../vendor/threads.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, TASK_FOLLOW_UP_DELIVERY_PREFIX, deliverPrompt, headOf, isWakingMessage, readSessionEvidence, textOf } from './delivery.js'
import { checkDirectoryOverlap, cleanWorkDir, within } from './folders.js'
import { canonicalDir } from './scheduler.js'
import { assertSession, cancelNativeSession, deliver, flushNativeSession, observe, provisionSession } from './sessions.js'
import { BotError, findBot, hash } from './state.js'

const TITLE_MAX = 80
const BRIEF_KEPT = 4000
const TEXT_KEPT = 2000
const FORK_CONTEXT_RATIO_LIMIT = 0.6
const FORK_EVENT_COUNT_LIMIT = 600
const FALLBACK_SUMMARY_MAX_CHARS = 4000
const REPORT_DEFAULT_LIMIT = 8000
const REPORT_MAX_LIMIT = 16000
const TERMINAL_TASK_STATUSES = new Set(['done', 'failed', 'stopped'])

function oneLine(text, limit = TITLE_MAX) {
  return headOf(String(text ?? '').trim().replace(/\s+/g, ' '), limit)
}

function toBlockArrayContent(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw !== '') return [{ type: 'text', text: raw }]
  return []
}

export function summarizeRecentSessionContext(events, { maxTurns = 10, maxChars = FALLBACK_SUMMARY_MAX_CHARS, label = 'your own chat' } = {}) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const normalized = events
    .filter(event => event && typeof event === 'object')
    .map((event) => {
      if (event.type === 'user/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            content: blocks,
            ...(event.data?.message ? { message: { ...event.data.message, content: blocks } } : {}),
          },
        }
      }
      if (event.type === 'assistant/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            message: { ...(event.data?.message ?? {}), content: blocks },
          },
        }
      }
      return event
    })
  return buildFallbackContext({
    events: normalized,
    label,
    maxChars,
    maxItems: maxTurns,
    sourceKind: BOTS_SOURCE_KIND,
    handoffAck: HANDOFF_ACK,
  })
}

export function extractLastReply(events) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const lastStart = events.findLastIndex(e => e?.type === 'turn/start')
  const slice = lastStart === -1 ? events : events.slice(lastStart)
  return slice
    .filter(e => e?.type === 'assistant/message')
    .map(e => textOf(e.data?.message?.content ?? e.data?.content ?? []).trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

export function extractContextOccupancy(events, contextWindow) {
  if (!Array.isArray(events) || events.length === 0) {
    return { ratio: undefined, ownEvents: 0, hasCompletedTurn: false }
  }
  let hasCompletedTurn = false
  let lastUsage
  for (const ev of events) {
    if (ev?.type === 'turn/end') hasCompletedTurn = true
    if (ev?.type === 'assistant/message' || ev?.type === 'turn/end') {
      const u = ev.data?.usage ?? ev.data?.message?.usage
      if (u && typeof u === 'object') lastUsage = u
    }
  }
  let ratio
  if (lastUsage && typeof contextWindow === 'number' && contextWindow > 0) {
    const inputTokens = Number(lastUsage.inputTokens ?? lastUsage.promptTokens ?? 0)
    const cacheRead = Number(lastUsage.cacheReadInputTokens ?? lastUsage.cachedTokens ?? 0)
    const cacheWrite = Number(lastUsage.cacheCreationInputTokens ?? 0)
    const total = Number.isFinite(lastUsage.totalContextTokens)
      ? lastUsage.totalContextTokens
      : (inputTokens + cacheRead + cacheWrite)
    if (Number.isFinite(total) && total >= 0) {
      ratio = total / contextWindow
    }
  }
  return { ratio, ownEvents: events.length, hasCompletedTurn }
}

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
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  const reportsDir = join(botsDir, 'task-reports')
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
  const followUpToolRequests = new WeakMap()
  let localStateChain = Promise.resolve()
  let disposed = false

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
      const list = ctx.get?.('jobs')?.list?.(sessionId)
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
    const live = ctx.agents?.get?.(id)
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
    const session = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
    const reqCtxWindow = session?.requestContext?.()?.contextWindow
    if (typeof reqCtxWindow === 'number' && reqCtxWindow > 0) return reqCtxWindow
    const bridge = ctx.get?.('omnimuxBotLlmBridge')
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
    if (typeof ctx.sessionController?.fork !== 'function') {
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

  async function openTaskSession(bot, fromSessionId, baseTask, { workDir, fork, binding } = {}) {
    let sessionId
    let forked = false

    if (fork && typeof ctx.sessionController?.fork === 'function') {
      try {
        const res = await ctx.sessionController.fork({ sessionId: fromSessionId })
        if (typeof res?.sessionId === 'string' && res.sessionId !== '') {
          sessionId = res.sessionId
          forked = true
          await ctx.sessionController?.rename?.({ sessionId, title: baseTask.title }).catch(() => {})
        }
      } catch (error) {
        if (error?.code !== 'session/fork-unavailable' && error?.code !== 'session/not-found') {
          warn('omnimux-bots: sessionController.fork failed, falling back to fresh session', error)
        }
      }
    }

    if (!sessionId) {
      sessionId = binding?.meta.pendingSessionId ?? mintId('session-bot')
      // Match foreground provisioning. Never substitute the team folder for a missing assigned workspace.
      const cwd = workDir ?? bot.workDir ?? (bot.workspaceId === undefined && !bot.private ? getTeamDir?.() : undefined)
      await provisionSession(ctx, {
        sessionId,
        workspaceId: cwd === undefined ? bot.workspaceId : undefined,
        cwd,
        title: baseTask.title,
        agentPreset: bot.agentPreset,
      })
      forked = false
    }

    const nextTask = {
      ...baseTask,
      sessionId,
      segments: [],
      forked,
      ...(workDir !== undefined ? { workDir } : {}),
    }

    // Commit task state BEFORE applying model/permission/writable roots so indexSessions sees ownership.
    const nextBot = await runWithStateLock(async () => {
      const state = getState()
      const latestBot = findBot(state, bot.id)
      if (binding && !currentSessionBind(binding)) {
        throw new BotError('stale', 'The background delegation is no longer awaiting its session.')
      }
      const updatedBot = {
        ...latestBot,
        tasks: [...(latestBot.tasks ?? []), nextTask],
      }
      await commitState({
        ...state,
        bots: { ...state.bots, [latestBot.id]: updatedBot },
      }, { sessionId })
      return updatedBot
    })

    if (binding) {
      // A stop notification may have run before this task became visible to the listener.
      const current = hasCoordDb() ? coordDb().getWork(binding.workId) : undefined
      if (TERMINAL_TASK_STATUSES.has(current?.status)) {
        await reconcileSettledWork({ work: current })
        throw new BotError('stale', 'The background delegation ended while saving its task.')
      }
    } else {
      await applyTaskConfig(nextBot, sessionId, { forked })
    }
    return { sessionId, forked, task: nextTask, bot: nextBot }
  }

  async function applyTaskConfig(bot, sessionId, { forked = false, guard } = {}) {
    async function apply(operation, label) {
      guard?.()
      try {
        await operation()
      } catch (error) {
        if (guard) throw error
        warn(label, error)
      }
    }
    if (bot.model || bot.appliedModel) {
      await apply(async () => {
        const result = await runtimeConfig?.applyBotModel?.(bot, { sessions: [sessionId] })
        if (guard && bot.model && result?.appliedModel !== bot.model) {
          throw new BotError('unavailable', 'The selected model could not be applied to the background session.')
        }
      }, 'omnimux-bots: applyBotModel on task failed')
    }
    if (bot.permission || forked || bot.private === true) {
      await apply(async () => {
        const result = await runtimeConfig?.applyPermission?.(bot, sessionId)
        if (guard && (bot.private === true || (bot.permission && bot.permission !== 'auto')) && !result) {
          throw new BotError('unavailable', 'The permissions could not be applied to the background session.')
        }
      }, 'omnimux-bots: applyPermission on task failed')
    }
    guard?.()
    const extraDirs = extraFolders?.extraDirsOfSession?.(sessionId) ?? bot.extraDirs ?? []
    if (extraDirs.length > 0 && bot.private !== true) {
      const session = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
      const roots = extraFolders?.syncWritableRoots?.(session, extraDirs)
      if (guard && !isLocalCliBot(bot) && roots?.length !== extraDirs.length) {
        throw new BotError('unavailable', 'The writable roots could not be applied to the background session.')
      }
    }
  }

  function taskReportThread(botId, task) {
    const bot = botOf?.(botId)
    if (!bot) return undefined
    const room = task.roomId ? roomOf?.(task.roomId) : undefined
    if (task.roomId && !room?.members?.includes(botId)) return undefined
    const sessionId = room ? room.sessions?.[botId] : bot.sessionId
    if (!sessionId) return undefined
    const owner = ownerOf?.(sessionId)
    if (owner?.bot?.id !== botId || owner.blocked) return undefined
    if (room ? !owner.groupMember || owner.room?.id !== task.roomId : !owner.foreground) return undefined
    const segments = room ? room.segments?.[botId] : bot.segments
    const hasPart = id => Boolean(id && (id === sessionId || segments?.some(part => part.sessionId === id)))
    // A new membership cannot inherit reports from a session removed from the group.
    if (room && !hasPart(task.from)) return undefined
    return { sessionId, hasPart }
  }

  function matchesReportParent(parent, botId, task, thread) {
    return Boolean(thread && parent && parent.botId === botId
      && (parent.roomId ?? undefined) === task.roomId && thread.hasPart(parent.sessionId)
      && (!task.roomId || parent.logicalAddress === roomMemberAddress(task.roomId, botId)))
  }

  async function deliverTaskResultToParent(bot, task, status, { text = '', error } = {}) {
    const DELEGATED_TO_PARENT = 'delegated_to_parent'
    const target = () => {
      if (disposed || isUnavailable()) return undefined
      const thread = taskReportThread(bot.id, task)
      if (task.parentWorkId) {
        const parent = hasCoordDb() ? coordDb().getWork(task.parentWorkId) : undefined
        // Live parents receive the result through their existing coordination call.
        if (!matchesReportParent(parent, bot.id, task, thread)) return undefined
        if (!TERMINAL_TASK_STATUSES.has(parent.status)) return DELEGATED_TO_PARENT
      }
      return thread?.sessionId
    }
    const resolvedTarget = target()
    if (resolvedTarget === DELEGATED_TO_PARENT) return 'delegated_to_parent'
    const targetSessionId = resolvedTarget
    if (!targetSessionId) return false

    const tag = status === 'done' ? 'completed' : status
    const body = text
      ? `[Background task "${task.title}" (${task.id}) ${tag}]\n${text}`
      : `[Background task "${task.title}" (${task.id}) ${tag}${error ? `: ${error}` : ''}]`

    try {
      await deliverPrompt(ctx, {
        sessionId: targetSessionId,
        canSend: () => target() === targetSessionId,
        requestId: `task-report:${task.id}:${Date.now()}`,
        text: headOf(body, 20_000),
        mode: 'queue',
        source: {
          kind: BOTS_SOURCE_KIND,
          form: 'relay',
          role: 'task-report',
          taskId: task.id,
          botId: bot.id,
        },
      })
      return true
    } catch (err) {
      if (err?.delivered === true) return true
      warn('omnimux-bots: delivering task report to parent failed', err)
      return false
    }
  }

  async function settleTask(bot, task, nextStatus, {
    text = '', error, notifyForeground = true, settleWork = true, stateLockHeld = false, stopCoordinatedWork, onDurableStop, onDeliveryResult,
  } = {}) {
    if (!bot || !task) return
    const ownsSettlement = !settling.has(task.id)
    if (!ownsSettlement && !stateLockHeld) return
    const normalizedStatus = nextStatus === 'completed' || nextStatus === 'done'
      ? 'done'
      : (nextStatus === 'failed' ? 'failed' : 'stopped')
    if (ownsSettlement) settling.add(task.id)
    let durableStop = false
    try {
      const settleLocked = async () => {
        if (disposed || isUnavailable()) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
        const state = getState()
        const latestBot = state.bots?.[bot.id]
        const latestTask = latestBot?.tasks?.find(entry => entry.id === task.id)
        if (!latestTask || latestTask.sessionId !== task.sessionId || !ACTIVE_TASK_STATUSES.has(latestTask.status)
          || ownerOf?.(latestTask.sessionId)?.pendingFinish) return

        const workId = taskWorkIdOf(latestTask)
        const dbWork = workId && hasCoordDb() ? coordDb().getWork(workId) : undefined
        let settled
        let status = normalizedStatus
        if (dbWork && TERMINAL_TASK_STATUSES.has(dbWork.status)) {
          status = dbWork.status
          if (status !== normalizedStatus) {
            text = dbWork.resultSummary ?? ''
            error = dbWork.error?.message
          }
        } else if (dbWork && settleWork) {
          if (!writableCoordDb()) throw new BotError('readonly', 'The Bot task cannot be settled in a read-only runtime.')
          settled = stopCoordinatedWork?.(workId) ?? coordDb().settleWork({
            workId, outcome: status, force: true, summary: headOf(text || error || status, TEXT_KEPT),
            ...(error ? { error: { code: `task/${status}`, message: String(error) } } : {}),
          })
          status = settled.work.status
        }
        durableStop = onDurableStop !== undefined && dbWork !== undefined && status === 'stopped'
        if (durableStop) stopPendingSessions.add(latestTask.sessionId)

        const now = Date.now()
        const reportFile = text ? writeReportFile(task.id, text) : latestTask.reportFile
        const nextTask = {
          ...latestTask, status, endedAt: now, updatedAt: now,
          ...(text ? { summary: headOf(text, TEXT_KEPT) } : {}),
          ...(error ? { error: headOf(String(error), 1000) } : {}),
          ...(reportFile ? { reportFile } : {}),
        }
        await commitState({
          ...state,
          bots: {
            ...state.bots,
            [latestBot.id]: { ...latestBot, tasks: latestBot.tasks.map(entry => entry === latestTask ? nextTask : entry) },
          },
        })
        stopPendingSessions.delete(latestTask.sessionId)
        return { bot: latestBot, task: nextTask, settled, alreadyTerminal: dbWork && TERMINAL_TASK_STATUSES.has(dbWork.status) }
      }
      const result = await (stateLockHeld ? settleLocked() : runWithStateLock(settleLocked))
      if (!result) return
      const { settled, alreadyTerminal } = result
      const status = result.task.status
      if (settled?.settled) scheduler?.notifyWorkSettled?.({ outcome: status, ...settled })
      const hasWokenParents = (settled?.wokenParents?.length ?? 0) > 0
      if (hasWokenParents || (settled?.wokenAskers?.length ?? 0) > 0 || alreadyTerminal) {
        void scheduler?.kickScheduler?.().catch(() => {})
      }
      if (hasWokenParents) {
        onDeliveryResult?.(true)
      } else if (notifyForeground) {
        const delivered = await deliverTaskResultToParent(result.bot, result.task, status, { text, error })
        onDeliveryResult?.(delivered === true || delivered === 'delegated_to_parent')
      }
      onStateChanged?.()
      return status
    } catch (cause) {
      if (durableStop) {
        await onDurableStop().catch(error => warn('omnimux-bots: failed to cancel the stopped task session', error))
        if (!isUnavailable()) onStateChanged?.()
      }
      throw cause
    } finally {
      if (ownsSettlement) settling.delete(task.id)
    }
  }

  async function startTask(fromSessionId, { title, brief, workdir } = {}, exec, options = {}) {
    if (buildTaskOwnersMap().has(fromSessionId)) {
      throw new BotError('forbidden', 'Background tasks cannot start nested background tasks.')
    }
    const owner = ownerOf?.(fromSessionId)
    if (!owner || owner.blocked || !owner.bot || (!owner.foreground && !owner.groupMember)) {
      throw new BotError('forbidden', 'Only a Bot\'s main chat or a group member session can start background tasks.')
    }
    const bot = owner.bot
    const name = oneLine(title, TITLE_MAX)
    const detail = String(brief ?? '').trim()
    if (!name || !detail) {
      throw new BotError('invalid', 'A task needs both a title and a brief.')
    }

    let resolvedDir
    if (workdir !== undefined && String(workdir).trim() !== '') {
      const teamDir = getTeamDir?.()
      const dataRoots = getDataRoots?.()
      const cleaned = await cleanWorkDir(String(workdir).trim(), { teamDir, dataRoots, requireExists: true })
      const candidate = cleaned ?? teamDir
      if (candidate && bot.private === true && bot.workDir) {
        if (!within(canonicalDir(candidate), canonicalDir(bot.workDir))) {
          throw new BotError('forbidden', `${bot.name} is a private Bot and its tasks must stay inside ${bot.workDir}.`)
        }
      }
      if (cleaned !== undefined) {
        const state = getState()
        await checkDirectoryOverlap({
          dir: cleaned,
          isPrivate: bot.private === true,
          teamDir,
          bots: state.bots,
          rooms: state.rooms,
          privateArchives: state.privateArchives,
          excludeBotId: bot.id,
          resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
        })
        if (exec !== undefined && typeof extraFolders?.approveFolder === 'function') {
          await extraFolders.approveFolder(exec, {
            path: cleaned,
            who: { en: `${bot.name}'s background task`, zh: `${bot.name} 的后台任务` },
          })
        }
        resolvedDir = cleaned
      }
    }

    const id = mintId('task')
    const now = Date.now()
    const liveWork = handoffs?.resolveWorkForSession?.(fromSessionId, { ensureForeground: false })
    const parentWorkId = liveWork && liveWork.kind !== 'foreground' ? liveWork.workId : undefined
    const taskWorkId = taskAddress(id)

    const baseTask = {
      id,
      title: name,
      brief: headOf(detail, BRIEF_KEPT),
      from: fromSessionId,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      origin: options.origin ?? 'task',
      ...(owner.room ? { roomId: owner.room.id } : {}),
      ...(parentWorkId ? { workId: taskWorkId, parentWorkId } : { workId: taskWorkId }),
    }

    const { fork, events } = await shouldForkTask(bot, fromSessionId, resolvedDir)
    const { sessionId, forked, task } = await openTaskSession(bot, fromSessionId, baseTask, { workDir: resolvedDir, fork })

    const contextNote = forked ? '' : summarizeRecentSessionContext(events)
    const dirNote = resolvedDir ? `\nWorking directory: ${resolvedDir}` : ''
    const reportDest = owner.room ? `your session in group "${owner.room.name}"` : 'your own chat'
    const prompt = `${detail}${dirNote}${contextNote}\n\nDo this work here. When you finish, your final reply is sent back to ${reportDest}, so make it complete and self-contained.`

    const deliveryKey = `task:${id}:${randomUUID().slice(0, 8)}`
    let exactSeq
    const taskPrivacyScoped = Boolean(bot.private === true || liveWork?.privacyScoped === true)
    if (writableCoordDb()) {
      const db = coordDb()
      try {
        db.transaction(() => {
          if (db.getWork(taskWorkId) === undefined) {
            const candidateParent = parentWorkId ? db.getWork(parentWorkId) : undefined
            const linkedParent = matchesReportParent(candidateParent, bot.id, task, taskReportThread(bot.id, task))
              && !TERMINAL_TASK_STATUSES.has(candidateParent.status) ? candidateParent : undefined
            db.createWork({
              workId: taskWorkId,
              botId: bot.id,
              kind: 'task',
              logicalAddress: taskAddress(id),
              status: 'running',
              priority: 'background',
              ...(linkedParent ? { parentWorkId: linkedParent.workId } : {}),
              ...(owner.room ? { roomId: owner.room.id } : {}),
              title: name,
              originKind: 'task',
              visibility: taskPrivacyScoped ? 'private' : 'direct',
              privacyScoped: taskPrivacyScoped,
              sessionId,
              workspaceDir: canonicalDir(resolvedDir ?? bot.workDir ?? getTeamDir?.()),
              apiMeta: { taskId: id, origin: baseTask.origin },
            })
            if (linkedParent) {
              db.createCall({
                callId: `c_${id}`,
                parentWorkId,
                childWorkId: taskWorkId,
                callerBotId: bot.id,
                calleeBotId: bot.id,
                returnAddress: foregroundAddress(bot.id),
                visibleScope: taskPrivacyScoped ? 'private' : 'direct',
              })
            }
          } else {
            db.rebindSession(taskWorkId, sessionId)
          }
          const recv = db.receiveMessage({
            workId: taskWorkId,
            kind: 'request',
            senderAddress: foregroundAddress(bot.id),
            senderBotId: bot.id,
            bodyPreview: headOf(prompt, 400),
            payload: { role: 'task', taskId: id, text: prompt, renderedText: prompt },
            dshIdempotencyKey: deliveryKey,
            wake: false,
          })
          exactSeq = recv?.message?.seq
          scheduler.recordDirectDeliveryAttempt({
            workId: taskWorkId,
            idempotencyKey: deliveryKey,
            sessionId,
            meta: { coordWorkId: taskWorkId, ...(Number.isInteger(exactSeq) ? { coordExactSeq: exactSeq } : {}), role: 'task', taskId: id },
          })
        })
      } catch (err) {
        warn('omnimux-bots: registering task work in coordDb failed', err)
      }
    }

    try {
      await deliverPrompt(ctx, {
        sessionId,
        requestId: deliveryKey,
        text: prompt,
        mode: 'queue',
        source: {
          kind: BOTS_SOURCE_KIND,
          form: 'relay',
          role: 'task',
          taskId: id,
          coordWorkId: taskWorkId,
          ...(Number.isInteger(exactSeq) ? { coordExactSeq: exactSeq } : {}),
          idempotencyKey: deliveryKey,
        },
      })
    } catch (error) {
      await settleTask(bot, task, 'failed', { error: error?.message ?? String(error), notifyForeground: false })
      throw error
    }

    onStateChanged?.()
    return { ...task, sessionId, forked }
  }

  function admitTaskFollowUp(task, { text, steer, deliveryKey, signal }) {
    const role = 'task-followup'
    const workId = taskWorkIdOf(task)
    let reviseSeq
    if (writableCoordDb() && coordDb().getWork(workId)) {
      coordDb().transaction(() => {
        coordDb().rebindSession(workId, task.sessionId)
        const received = coordDb().receiveMessage({
          workId, kind: 'revise', bodyPreview: oneLine(text, 200), payload: { text, role },
          dshIdempotencyKey: deliveryKey, wake: false,
        })
        if (!received.accepted) throw new BotError('stale', 'This Bot work has already ended.')
        reviseSeq = received.message.seq
        scheduler.recordDirectDeliveryAttempt({
          workId, idempotencyKey: deliveryKey, sessionId: task.sessionId,
          meta: { coordWorkId: workId, coordExactSeq: reviseSeq, role },
        })
      })
    }
    // Preserve steer vs. queue and the coordination metadata. `deliver` checks
    // the matching native event and flushes its original writer before success.
    return deliverPrompt(ctx, {
      sessionId: task.sessionId, requestId: deliveryKey, text, mode: steer ? 'steer' : 'queue', flush: false, signal,
      source: {
        kind: BOTS_SOURCE_KIND, form: 'relay', role, taskId: task.id, idempotencyKey: deliveryKey,
        coordWorkId: workId,
        ...(Number.isInteger(reviseSeq) ? { coordExactSeq: reviseSeq } : {}),
      },
    })
  }

  function isOrdinaryDelegation(work) {
    return work?.kind === 'task' && work.originKind === 'bot' && work.roomId == null
  }

  function saveDelegatedTaskFollowUp(task, operation, { text, steer, deliveryKey }) {
    if (disposed || isUnavailable() || !writableCoordDb()) {
      throw new BotError('unavailable', 'Bot coordination is unavailable.')
    }
    const db = coordDb()
    const workId = taskWorkIdOf(task)
    const work = db.getWork(workId)
    if (!isOrdinaryDelegation(work) || work.botId !== operation.botId) {
      throw new BotError('stale', 'This Bot delegation is no longer assigned to the original task.')
    }
    // Recover the original admission even if the task has since closed or
    // changed parts. A reserved request without a ledger row cannot reroute.
    if (!db.getInboxByDedupKey(workId, deliveryKey)) {
      if (task.sessionId !== operation.sessionId || work.sessionId !== operation.sessionId
        || ownerOf?.(task.sessionId)?.blocked || work.meta?.pendingSessionBind) {
        throw new BotError('stale', 'This Bot task session has changed.')
      }
      const received = db.receiveMessage({
        workId, kind: 'revise', bodyPreview: oneLine(text, 200), payload: { text, steer, role: 'task-followup' },
        dedupKey: deliveryKey,
      })
      if (!received.accepted) throw new BotError('stale', 'This Bot work has already ended.')
    }
    void scheduler.kickScheduler({ workId })
      .catch(error => warn('omnimux-bots: saved task follow-up could not be scheduled', error))
  }

  async function deliverToTask(taskId, { text, steer = true, requestId = randomUUID(), sourceAgent, signal } = {}) {
    const cleanText = String(text ?? '').trim()
    if (!cleanText) throw new BotError('invalid', 'Message text cannot be empty.')
    if (!sourceAgent && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,160}$/u.test(requestId))) {
      throw new BotError('invalid', 'Invalid Bot request identity.')
    }
    const sourceSession = sourceAgent?.id ?? sourceAgent?.session?.id
    const key = hash(JSON.stringify(['sendTask', sourceSession, requestId]))
    const fingerprint = hash(JSON.stringify({ taskId, text: cleanText, steer }))
    const deliveryKey = `${TASK_FOLLOW_UP_DELIVERY_PREFIX}${key}`

    return runWithStateLock(async () => {
      signal?.throwIfAborted()
      if (disposed || isUnavailable()) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
      if (scheduler?.isReadOnly?.()) throw new BotError('readonly', 'The Bot runtime is read-only.')
      const state = getState()
      let operation = state.operations[key]
      const recover = operation !== undefined
      if (operation && operation.fingerprint !== fingerprint) {
        throw new BotError('conflict', 'This request identity was already used for different Bot work.')
      }
      const found = findTaskGlobal(taskId)
      if (!found) throw new BotError('not-found', `Task "${taskId}" not found.`)
      const { bot, task } = found
      if (sourceAgent) {
        const scope = callerScopeOf(sourceAgent)
        if (!scope || findTaskScoped(scope.bot, taskId, scope.roomId)?.id !== taskId) {
          throw new BotError('stale', 'This Bot chat can no longer send to the task.')
        }
      }
      if (!operation) {
        if (!ACTIVE_TASK_STATUSES.has(task.status) || settling.has(task.id) || ownerOf?.(task.sessionId)?.blocked) {
          throw new BotError('conflict', `Task "${task.title}" cannot receive messages.`)
        }
        const work = hasCoordDb() ? coordDb().getWork(taskWorkIdOf(task)) : undefined
        if (work && TERMINAL_TASK_STATUSES.has(work.status)) throw new BotError('stale', 'This Bot work has already ended.')
        if (work?.meta?.pendingSessionBind) throw new BotError('busy', 'This Bot task is still waiting for its background session.')
        if (work?.status === 'paused' || work?.status === 'needs_verification' || work?.status === 'stopping') {
          throw new BotError('busy', 'This Bot work must resume before receiving another follow-up.')
        }
        operation = {
          action: 'sendTask', fingerprint, botId: bot.id, taskId, sessionId: task.sessionId,
          logicalAddress: taskAddress(taskId), stage: isOrdinaryDelegation(work) ? 'ready' : 'dispatching',
        }
      }
      const result = { botId: operation.botId, taskId, sessionId: operation.sessionId }
      if (operation.stage === 'complete') return result
      if (operation.stage === 'ready') {
        // Persist the receipt policy before admission. Older dispatching
        // operations still recover only their original native delivery.
        if (!recover) {
          await commitState({ ...state, operations: { ...state.operations, [key]: operation } })
        }
        saveDelegatedTaskFollowUp(task, operation, { text: cleanText, steer, deliveryKey })
        const latest = getState()
        await commitState({ ...latest, operations: { ...latest.operations, [key]: { ...operation, stage: 'complete' } } })
        return result
      }

      delivering.add(taskId)
      try {
        if (!recover) {
          await commitState({ ...state, operations: { ...state.operations, [key]: operation } })
        }
        await deliver(ctx, {
          sessionId: operation.sessionId, requestId: deliveryKey, text: cleanText, recover,
          allowSeeded: true, sourceKinds: ['user', BOTS_SOURCE_KIND],
          admit: signal => admitTaskFollowUp(task, { text: cleanText, steer, deliveryKey, signal }),
          timeoutMs: deliveryTimeoutMs,
        })
        const latest = getState()
        const tasks = bot.tasks.map(entry => entry === task && ACTIVE_TASK_STATUSES.has(entry.status) && entry.sessionId === operation.sessionId
          ? { ...entry, status: 'running', updatedAt: Date.now() } : entry)
        await commitState({
          ...latest,
          bots: { ...latest.bots, [bot.id]: { ...bot, tasks } },
          operations: { ...latest.operations, [key]: { ...operation, stage: 'complete' } },
        })
        onStateChanged?.()
        return result
      } finally {
        delivering.delete(taskId)
      }
    })
  }

  function pendingNativeStop(task) {
    return task.status === 'stopped' && stopPendingSessions.has(task.sessionId)
  }

  async function cancelTaskSession(sessionId) {
    try {
      const agent = ctx.agents?.get?.(sessionId)
        ?? (await ctx.sessionController?.resolveAgent?.(sessionId).catch(() => undefined))?.agent
      if (typeof agent?.cancel === 'function') {
        if (agent.status === 'running' || agent.inbox?.nextTurn?.length || agent.inbox?.nextStep?.length) {
          await agent.cancel({ kind: 'hook', reason: 'omnimux-bots/task-stopped' }, { keepInbox: false })
        }
      } else {
        await cancelNativeSession(ctx, sessionId)
      }
    } catch (cause) {
      stopPendingSessions.add(sessionId)
      onStateChanged?.()
      throw new BotError('unavailable', 'The task was marked stopped, but session cancellation failed. Retry stopping this task.', { cause })
    }
  }

  async function stopTask(botOrId, taskOrId, reason = 'Stopped by request', {
    notifyForeground = false, stateLockHeld = false, cascadeChildren = false, actorId, wholeBot = false,
  } = {}) {
    if (scheduler?.isReadOnly?.()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    const bot = typeof botOrId === 'string' ? botOf?.(botOrId) : botOrId
    const task = typeof taskOrId === 'string' ? findTaskScoped(bot, taskOrId, undefined) ?? (bot?.tasks ?? []).find(t => t.id === taskOrId) : taskOrId
    if (!bot || !task) throw new BotError('not-found', 'Task not found.')
    const sessionId = task.sessionId
    let stoppedChildren = []
    const stopCoordinatedWork = wholeBot ? workId => {
      const stopped = handoffs?.cancelWork?.(workId, { reason, by: actorId, cascadeChildren })
      stoppedChildren = stopped?.stoppedChildren ?? []
      return stopped
    } : undefined
    const cancelOriginal = async () => {
      approvals?.cancelApprovalsForSession?.(sessionId)
      const workId = taskWorkIdOf(task)
      if (cascadeChildren && hasCoordDb() && coordDb().getWork(workId)) {
        await scheduler.abortWorkExecution({ workId, sessionId }, { reason, by: actorId, cascadeChildren: true })
        for (const childId of stoppedChildren) {
          await scheduler.abortWorkExecution(childId, { reason, by: actorId, cascadeChildren: false }).catch(() => {})
        }
        return
      }
      const jobsSvc = ctx.get?.('jobs')
      if (typeof jobsSvc?.kill === 'function') {
        for (const job of runningJobs(sessionId)) {
          try { jobsSvc.kill(job.id, sessionId, reason) } catch {}
        }
      }
      await cancelTaskSession(sessionId)
    }

    // The terminal state won the first stop. Only repeat the unconfirmed
    // native cancellation, never settlement, child cleanup or reporting.
    if (pendingNativeStop(task)) {
      const owner = taskBySession(sessionId)
      if (disposed || isUnavailable() || owner?.bot.id !== bot.id || owner.task.id !== task.id || !pendingNativeStop(owner.task)) {
        throw new BotError('stale', 'The stopped task no longer owns this session.')
      }
      if (settling.has(task.id)) throw new BotError('busy', 'Task cancellation is in progress.')
      settling.add(task.id)
      try {
        await cancelTaskSession(sessionId)
        stopPendingSessions.delete(sessionId)
        onStateChanged?.()
        return { stopped: true, taskId: task.id, sessionId }
      } finally {
        settling.delete(task.id)
      }
    }
    const stopped = await settleTask(bot, task, 'stopped', {
      error: reason, notifyForeground, stateLockHeld, stopCoordinatedWork, onDurableStop: cancelOriginal,
    }) === 'stopped'
    if (stopped) await cancelOriginal()
    return { stopped, taskId: task.id, sessionId }
  }

  async function stopAllTasksOfBot(bot, reason = 'Bot stopped') {
    if (!bot) return
    for (const task of (bot.tasks ?? []).filter(t => ACTIVE_TASK_STATUSES.has(t.status))) {
      await stopTask(bot, task, reason, { notifyForeground: false }).catch(() => {})
    }
  }

  function forgetBotTasks(bot) {
    if (!bot) return
    if (bot.sessionId) {
      pendingAutoHandoffMsgs.delete(bot.sessionId)
      claimedAutoHandoffMsgs.delete(bot.sessionId)
      pendingStripAutoHandoffMsgs.delete(bot.sessionId)
      strippedEmptyTurnSessions.delete(bot.sessionId)
    }
    for (const task of bot.tasks ?? []) {
      if (task.sessionId) {
        stopPendingSessions.delete(task.sessionId)
        pendingAutoHandoffMsgs.delete(task.sessionId)
        claimedAutoHandoffMsgs.delete(task.sessionId)
        pendingStripAutoHandoffMsgs.delete(task.sessionId)
        strippedEmptyTurnSessions.delete(task.sessionId)
      }
      approvals?.cancelApprovalsForSession?.(task.sessionId)
      dropReportFile(task.reportFile)
    }
  }

  function shouldSpawnPeerTask(botId) {
    const bot = botOf?.(botId)
    if (!bot) return false
    const fgSid = bot.sessionId
    const agent = ctx.agents?.get?.(fgSid)
    if (agent?.status === 'running' || scheduler?.isLiveTurn?.(fgSid)) return true
    if (runningJobs(fgSid).length > 0) return true
    if (hasCoordDb()) {
      const fgWork = coordDb().getForegroundWork(botId)
      if (fgWork && (fgWork.status === 'running' || fgWork.status === 'queued')) return true
    }
    return false
  }

  function isPendingSessionBind(sessionId) {
    const task = ownerOf?.(sessionId)?.task
    return task?.origin === 'bot-handoff' && hasCoordDb()
      && coordDb().getWork(taskWorkIdOf(task))?.meta?.pendingSessionBind === true
  }

  function reserveHandoffTask(target) {
    return {
      pendingSessionBind: true,
      pendingAgentPreset: target.agentPreset ?? null,
      pendingTaskId: mintId('task'),
      pendingSessionId: mintId('session-bot'),
    }
  }

  function currentSessionBind(work, signal) {
    if (disposed || isUnavailable() || signal?.aborted || !writableCoordDb()) return undefined
    const current = coordDb().getWork(work.workId)
    if (!current?.meta?.pendingSessionBind || current.botId !== work.botId
      || current.meta.pendingTaskId !== work.meta.pendingTaskId
      || current.meta.pendingSessionId !== work.meta.pendingSessionId
      || (current.status !== 'idle' && (current.status !== 'needs_verification' || current.pauseReason !== 'session_bind_unknown'))) {
      return undefined
    }
    return current
  }

  function handoffTaskCandidates(work) {
    return Object.values(getState().bots).flatMap(bot => (bot.tasks ?? [])
      .filter(task => task.id === work.meta.pendingTaskId || task.sessionId === work.meta.pendingSessionId
        || task.workId === work.workId || task.exchangeId === work.workId)
      .map(task => ({ bot, task })))
  }

  function requireHandoffTask(work, signal) {
    if (!currentSessionBind(work, signal)) {
      throw new BotError('stale', 'The background delegation is no longer awaiting its session.')
    }
    const candidates = handoffTaskCandidates(work)
    const { bot, task } = candidates[0] ?? {}
    const owner = ownerOf?.(work.meta.pendingSessionId)
    if (candidates.length !== 1 || bot?.id !== work.botId || bot.sessionId === work.meta.pendingSessionId || bot.private === true
      || (bot.agentPreset ?? null) !== work.meta.pendingAgentPreset
      || task.id !== work.meta.pendingTaskId || task.sessionId !== work.meta.pendingSessionId
      || task.origin !== 'bot-handoff' || task.workId !== work.workId || task.exchangeId !== work.workId
      || !ACTIVE_TASK_STATUSES.has(task.status) || owner?.bot?.id !== bot.id || owner?.task?.id !== task.id || owner.blocked) {
      throw new BotError('conflict', 'The background delegation does not have a unique active task session.')
    }
    return { bot, task }
  }

  async function completeHandoffBind(work, { signal } = {}) {
    const { task } = requireHandoffTask(work, signal)
    const { sessionId } = task
    // Resolve only this reserved session. The recovery path never provisions a replacement.
    const resolved = ctx.agents?.get?.(sessionId) ?? (await ctx.sessionController?.resolveAgent?.(sessionId))?.agent
    const session = ctx.sessions?.get?.(sessionId)
    assertSession(session?.header, sessionId)
    if (resolved?.id !== sessionId || resolved.session !== session) {
      throw new BotError('unavailable', 'The native background agent identity could not be verified.')
    }
    const { bot } = requireHandoffTask(work, signal)
    const expectedCwd = entry => entry.workDir
      ?? (entry.workspaceId ? ctx.workspaceRegistry?.get?.(entry.workspaceId)?.path : getTeamDir?.())
    const workspaceDir = session.header.cwd
    if (!workspaceDir || workspaceDir !== expectedCwd(bot)) {
      throw new BotError('conflict', 'The background session directory no longer matches the Bot workspace.')
    }
    const runtimeInputs = entry => JSON.stringify([
      entry.model, entry.effort, entry.permission, entry.private, entry.extraDirs, entry.agentPreset, entry.workDir, entry.workspaceId, expectedCwd(entry),
    ])
    const inputs = runtimeInputs(bot)
    const guard = () => {
      const current = requireHandoffTask(work, signal)
      if (ctx.sessions?.get?.(sessionId) !== session || session.header.cwd !== workspaceDir || runtimeInputs(current.bot) !== inputs) {
        throw new BotError('stale', 'The native background session or its setup changed.')
      }
    }
    await applyTaskConfig({ ...bot }, sessionId, { guard })
    guard()
    await flushNativeSession(ctx, session)
    guard()
    if (!coordDb().bindPendingSession(work.workId, { botId: bot.id, taskId: task.id, sessionId, workspaceDir })) {
      throw new BotError('conflict', 'The delegation no longer matches its reserved session.')
    }
    return task
  }

  function holdHandoffBind(work, error, signal) {
    if (!currentSessionBind(work, signal)) return
    warn('omnimux-bots: background task session binding is unverified', { code: error?.code })
    const held = coordDb().pauseWork(work.workId, {
      status: 'needs_verification',
      reason: 'session_bind_unknown',
      detail: { message: 'The original background session needs verification.' },
    })
    if (held?.paused) scheduler?.notifyWorkHeld?.(held)
  }

  async function recoverPendingSessionBind(work, { signal } = {}) {
    if (!currentSessionBind(work, signal)) return
    const { pendingSessionId, pendingTaskId } = work.meta
    try {
      if (!pendingSessionId || !pendingTaskId) {
        throw new BotError('conflict', 'The background delegation is missing its reservation.')
      }
      if (handoffTaskCandidates(work).length > 0) {
        return await completeHandoffBind(work, { signal })
      }
      if (ownerOf?.(pendingSessionId)) {
        throw new BotError('conflict', 'The reserved background session has another owner.')
      }
      const observed = await observe(ctx, pendingSessionId, signal)
      if (observed) {
        observed[Symbol.dispose]()
        throw new BotError('conflict', 'The reserved background session has no persisted task owner.')
      }
      if (!currentSessionBind(work, signal)) return
      const settled = coordDb().settleWork({
        workId: work.workId,
        outcome: 'failed',
        force: true,
        error: { code: 'coordination/session_bind_failed', message: 'The background task session was not created.' },
      })
      if (settled.settled) {
        scheduler?.notifyWorkSettled?.({ outcome: 'failed', ...settled })
        // During startup the bounded activation pass owns newly ready parents.
        if (!signal) {
          for (const workId of settled.wokenParents) {
            await scheduler.kickScheduler({ workId }).catch(error => {
              warn('omnimux-bots: could not dispatch the failed delegation result', { code: error?.code })
            })
          }
        }
      }
    } catch (error) {
      holdHandoffBind(work, error, signal)
    }
  }

  async function spawnBotHandoffTask(target, fromSessionId, {
    fromBot,
    fromPart,
    parentWork,
    text,
    exchangeId,
  } = {}) {
    const work = hasCoordDb() ? coordDb().getWork(exchangeId) : undefined
    if (!work?.meta?.pendingSessionBind || !currentSessionBind(work) || work.botId !== target.id) return undefined
    const now = Date.now()
    const baseTask = {
      id: work.meta.pendingTaskId,
      title: oneLine(`From ${fromBot?.name ?? 'teammate'}: ${text}`, TITLE_MAX),
      brief: headOf(text, BRIEF_KEPT),
      from: fromSessionId,
      origin: 'bot-handoff',
      exchangeId,
      workId: exchangeId,
      ...(parentWork ? { parentWorkId: parentWork } : {}),
      ...(fromPart ? { fromPart } : {}),
      status: 'running',
      startedAt: now,
      updatedAt: now,
    }
    try {
      if (ownerOf?.(work.meta.pendingSessionId) || handoffTaskCandidates(work).length > 0) {
        throw new BotError('conflict', 'The reserved background session already has an owner.')
      }
      // A new session keeps the delegate's foreground history isolated.
      await openTaskSession(target, fromSessionId, baseTask, { fork: false, binding: work })
    } catch (error) {
      warn('omnimux-bots: preparing background task session failed', { code: error?.code })
      return await recoverPendingSessionBind(work)
    }
    try {
      return await completeHandoffBind(work)
    } catch (error) {
      holdHandoffBind(work, error)
    } finally {
      onStateChanged?.()
    }
  }

  function markStrippedEmptySession(sessionId, turn) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    const effectiveTurn = Number.isInteger(turn) ? turn : scheduler?.liveTurnEntry?.(sessionId)?.turn
    if (strippedEmptyTurnSessions.size >= 200) {
      strippedEmptyTurnSessions.delete(strippedEmptyTurnSessions.keys().next().value)
    }
    strippedEmptyTurnSessions.set(sessionId, { turn: effectiveTurn, at: Date.now() })
  }

  function findPeerWorkOnSession(botId, sessionId, ...hintWorkIds) {
    if (!hasCoordDb() || !sessionId) return undefined
    const db = coordDb()
    const isPeerCandidate = w => Boolean(
      w
      && w.kind !== 'foreground'
      && w.originKind !== 'request_dedup'
      && w.meta?.deliverTo !== 'user',
    )
    const isNonTerminalPeer = w => isPeerCandidate(w) && !TERMINAL_TASK_STATUSES.has(w.status)

    let firstTerminalHint
    for (const candidateId of hintWorkIds) {
      if (typeof candidateId !== 'string' || candidateId === '' || candidateId.startsWith('fg:')) continue
      const w = db.getWork(candidateId)
      if (isNonTerminalPeer(w)) return w
      if (firstTerminalHint === undefined && isPeerCandidate(w)) {
        firstTerminalHint = w
      }
    }
    if (typeof botId === 'string' && botId !== '') {
      const activeForBot = db.listWorks({ botId, activeOnly: true, limit: 200 })
      const hit = activeForBot.find(w => isNonTerminalPeer(w) && w.sessionId === sessionId)
      if (hit) return hit
    }
    const activeAll = db.listWorks({ activeOnly: true, limit: 200 })
    const anyHit = activeAll.find(w => isNonTerminalPeer(w) && w.sessionId === sessionId)
    if (anyHit) return anyHit
    const bySess = db.getWorkBySessionId(sessionId)
    if (isNonTerminalPeer(bySess)) {
      return bySess
    }
    return firstTerminalHint
  }

  function mustIsolateHiddenWork(bot, sessionId) {
    if (!bot || !sessionId || sessionId !== bot.sessionId) return false
    if (scheduler?.activeClaims?.has(sessionId)) {
      const claim = scheduler.activeClaims.get(sessionId)
      const w = hasCoordDb() ? coordDb().getWork(claim.workId) : undefined
      if (w && w.kind !== 'foreground' && w.meta?.deliverTo !== 'user') return true
    }
    const info = scheduler?.liveTurnInfo?.(sessionId)
    if (info && info.kind === BOTS_SOURCE_KIND && info.role === 'request' && info.audience !== 'user') {
      return true
    }
    if (findPeerWorkOnSession(bot.id, sessionId)) {
      return true
    }
    return false
  }

  async function moveForegroundToBackground({ botId, expectedSessionId, operationId } = {}) {
    const opKey = typeof operationId === 'string' && operationId !== '' ? operationId : undefined
    const existingState = getState()
    if (opKey && existingState.completedMoveOps?.[opKey]) {
      const done = existingState.completedMoveOps[opKey]
      if (done.stale) throw new BotError('stale', 'This conversation has already moved on.')
      return { sessionId: done.sessionId, taskId: done.taskId ?? null, moved: Boolean(done.moved) }
    }
    const bot = findBot(existingState, botId)
    const oldSid = bot.sessionId
    if (expectedSessionId !== undefined && expectedSessionId !== oldSid) {
      throw new BotError('stale', 'This conversation has already moved on.')
    }
    if (handoffing.has(bot.id)) {
      return handoffing.get(bot.id)
    }

    const work = (async () => {
      const taskId = mintId('task')
      const freshSid = mintId('session-bot')
      let actualNewSid = freshSid
      let forked = false

      // Capture live claim/turn & peer work BEFORE awaiting fork()/provisionSession()
      // so Turn 1 yielding/ending during fork() never drops activePeerWork linkage.
      const preClaim = scheduler?.activeClaims?.get(oldSid)
      const preLive = scheduler?.liveTurnInfo?.(oldSid)
      const prePeerWork = findPeerWorkOnSession(
        bot.id,
        oldSid,
        preClaim?.workId,
        typeof preLive?.coordWorkId === 'string' ? preLive.coordWorkId : undefined,
      )

      if (typeof ctx.sessionController?.fork === 'function') {
        try {
          const res = await ctx.sessionController.fork({ sessionId: oldSid })
          if (res?.sessionId) {
            actualNewSid = res.sessionId
            forked = true
            await ctx.sessionController?.rename?.({ sessionId: actualNewSid, title: bot.name }).catch(() => {})
          }
        } catch {}
      }
      if (!forked) {
        const effectiveCwd = bot.workDir ?? (bot.workspaceId ? ctx.workspaceRegistry?.get?.(bot.workspaceId)?.path : undefined) ?? getTeamDir?.()
        const useExplicitCwd = bot.workDir !== undefined
        await provisionSession(ctx, {
          sessionId: actualNewSid,
          workspaceId: useExplicitCwd ? undefined : bot.workspaceId,
          cwd: useExplicitCwd ? effectiveCwd : undefined,
          title: bot.name,
          agentPreset: bot.agentPreset,
        })
      }

      const now = Date.now()
      const postClaim = scheduler?.activeClaims?.get(oldSid)
      const postLive = scheduler?.liveTurnInfo?.(oldSid)
      const activePeerWork = findPeerWorkOnSession(
        bot.id,
        oldSid,
        postClaim?.workId,
        typeof postLive?.coordWorkId === 'string' ? postLive.coordWorkId : undefined,
        prePeerWork?.workId,
        preClaim?.workId,
        typeof preLive?.coordWorkId === 'string' ? preLive.coordWorkId : undefined,
      )
      let initialTaskStatus = 'running'
      if (activePeerWork && TERMINAL_TASK_STATUSES.has(activePeerWork.status)) {
        initialTaskStatus = activePeerWork.status
      } else if (
        activePeerWork?.status === 'waiting'
        || activePeerWork?.status === 'paused'
        || activePeerWork?.status === 'needs_verification'
      ) {
        initialTaskStatus = 'waiting_work'
      } else if (approvals?.waitsForApproval?.(oldSid)) {
        initialTaskStatus = 'waiting_approval'
      }
      const movedTask = {
        id: taskId,
        title: oneLine(`Background: ${bot.name}`, TITLE_MAX),
        sessionId: oldSid,
        segments: [],
        origin: 'fg-handoff',
        ...(activePeerWork ? { workId: activePeerWork.workId } : {}),
        ...(activePeerWork?.parentWorkId ? { parentWorkId: activePeerWork.parentWorkId } : {}),
        status: initialTaskStatus,
        startedAt: now,
        updatedAt: now,
        ...(TERMINAL_TASK_STATUSES.has(initialTaskStatus) ? { endedAt: now } : {}),
        ...(TERMINAL_TASK_STATUSES.has(initialTaskStatus) && activePeerWork?.resultSummary
          ? { summary: headOf(activePeerWork.resultSummary, TEXT_KEPT) }
          : {}),
        ...(TERMINAL_TASK_STATUSES.has(initialTaskStatus) && activePeerWork?.error?.message
          ? { error: headOf(String(activePeerWork.error.message), 1000) }
          : {}),
      }

      const receipt = { sessionId: actualNewSid, taskId, moved: true }
      const nextBot = await runWithStateLock(async () => {
        const latestState = getState()
        const latestBot = findBot(latestState, bot.id)
        if (latestBot.sessionId !== oldSid) {
          throw new BotError('stale', 'This conversation has already moved on.')
        }
        const updatedBot = structuredClone(latestBot)
        if (!pushThreadPart(updatedBot, oldSid, actualNewSid, { sessionId: oldSid, endedAt: now })) {
          // Ensure foreground switches cleanly even if segments array was empty.
          updatedBot.segments = [...(updatedBot.segments ?? []), { sessionId: oldSid, endedAt: now }]
          updatedBot.sessionId = actualNewSid
        }
        // Note: do NOT keep oldSid in both bot.segments AND task.sessionId (indexSessions enforces uniqueness!).
        // Remove oldSid from bot.segments because movedTask owns oldSid!
        updatedBot.segments = (updatedBot.segments ?? []).filter(s => s.sessionId !== oldSid)
        updatedBot.tasks = [...(updatedBot.tasks ?? []), movedTask]

        // Migrate any Bot operations (e.g. createBot / send) pointing at oldSid as foreground:<botId>
        // so indexSessions recognizes oldSid's new ownership under task:<taskId> while preserving idempotency.
        const fgAddr = foregroundAddress(latestBot.id)
        const taskAddr = taskAddress(taskId)
        const nextOperations = {}
        for (const [opKeyIter, op] of Object.entries(latestState.operations ?? {})) {
          if (op && op.botId === latestBot.id && op.sessionId === oldSid && op.logicalAddress === fgAddr) {
            nextOperations[opKeyIter] = {
              ...op,
              logicalAddress: taskAddr,
              taskId,
            }
          } else {
            nextOperations[opKeyIter] = op
          }
        }

        const nextCompletedOps = { ...(latestState.completedMoveOps ?? {}) }
        if (opKey) nextCompletedOps[opKey] = receipt

        await commitState({
          ...latestState,
          bots: { ...latestState.bots, [latestBot.id]: updatedBot },
          operations: nextOperations,
          completedMoveOps: nextCompletedOps,
        }, { sessionId: actualNewSid })
        return updatedBot
      })

      if (writableCoordDb()) {
        const db = coordDb()
        try {
          db.transaction(() => {
            const fg = db.getForegroundWork(bot.id)
            if (fg) db.rebindSession(fg.workId, actualNewSid)
            if (activePeerWork && !TERMINAL_TASK_STATUSES.has(activePeerWork.status)) {
              db.rebindSession(activePeerWork.workId, oldSid)
            }
            const taskOwnedWorkIds = new Set(
              (nextBot.tasks ?? []).flatMap(t => [t.workId, t.exchangeId, t.id].filter(Boolean)),
            )
            for (const w of db.listWorks({ botId: bot.id, activeOnly: true, limit: 200 })) {
              if (w.workId === activePeerWork?.workId) continue
              if (w.kind === 'foreground' || w.originKind === 'request_dedup') continue
              if (w.meta?.deliverTo === 'user') continue
              if (TERMINAL_TASK_STATUSES.has(w.status)) continue
              if (w.sessionId === oldSid && !taskOwnedWorkIds.has(w.workId)) {
                db.rebindSession(w.workId, actualNewSid)
              }
            }
          })
        } catch {}
      }

      if (bot.model || bot.appliedModel) {
        await runtimeConfig?.applyBotModel?.(nextBot, { sessions: [actualNewSid] }).catch(() => {})
      }
      if (bot.permission || forked || bot.private === true) {
        await runtimeConfig?.applyPermission?.(nextBot, actualNewSid).catch(err => warn('omnimux-bots: applyPermission on handoff failed', err))
      }
      const extraDirs = bot.extraDirs ?? []
      if (extraDirs.length > 0 && bot.private !== true) {
        const session = ctx.sessions?.get?.(actualNewSid) ?? ctx.agents?.get?.(actualNewSid)?.session
        extraFolders?.syncWritableRoots?.(session, extraDirs)
      }

      onStateChanged?.()
      return receipt
    })()

    handoffing.set(bot.id, work)
    try {
      return await work
    } finally {
      if (handoffing.get(bot.id) === work) handoffing.delete(bot.id)
    }
  }

  // Intercept user messages inserted into a foreground session while a hidden peer-Bot work is active.
  const offInboxInserted = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/inserted', ({ agent, message } = {}) => {
      const id = agent?.id ?? agent?.session?.id
      if (!id || !message || replacedIds.delete(message.id) || skipInterceptIds.has(message.id)) return
      if (message?.source?.kind !== 'user') return
      const owner = ownerOf?.(id)
      if (!owner?.foreground || !owner.bot) return
      if (!mustIsolateHiddenWork(owner.bot, id)) return
      if (typeof agent?.inbox?.remove !== 'function') return

      addSessionMsgId(pendingAutoHandoffMsgs, id, message.id)

      const text = textOf(message.content)
      void moveForegroundToBackground({
        botId: owner.bot.id,
        expectedSessionId: id,
        operationId: `auto-fg:${message.id}`,
      }).then(async (res) => {
        if (!res?.sessionId) {
          deleteSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
          return
        }
        const removed = agent.inbox.remove(message.id)
        const claimed = deleteSessionMsgId(claimedAutoHandoffMsgs, id, message.id)
        if (!removed && !claimed) {
          deleteSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
          return
        }
        if (text || (Array.isArray(message.content) && message.content.length > 0)) {
          await deliverPrompt(ctx, {
            sessionId: res.sessionId,
            requestId: message.source?.rpcId ?? `fwd-${message.id}`,
            content: message.content,
            text,
            mode: 'queue',
            source: { ...(message.source ?? {}), kind: message.source?.kind ?? 'user' },
          })
        }
      }).catch((err) => {
        deleteSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
        warn('omnimux-bots: auto fg-handoff failed', err)
      }).finally(() => {
        deleteSessionMsgId(pendingAutoHandoffMsgs, id, message.id)
        deleteSessionMsgId(claimedAutoHandoffMsgs, id, message.id)
      })
    })
    : () => {}

  const offInboxClaimed = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/claimed', ({ agent, message } = {}) => {
      const id = agent?.id ?? agent?.session?.id
      if (id && message?.id && pendingAutoHandoffMsgs.get(id)?.has(message.id)) {
        addSessionMsgId(claimedAutoHandoffMsgs, id, message.id)
        addSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
      }
    })
    : () => {}

  // Prepend so intercepted auto fg-handoff messages are tracked before scheduler's
  // pre-step short-circuits (e.g. fallbackYieldedSessions), while still delegating via
  // next() so index.js inputBlocked continues to reject genuinely blocked/quarantined sessions.
  const offAutoHandoffPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent, messages, turn, step = 1 } = {}, next) => {
      const id = agent?.id ?? agent?.session?.id
      if (id && (pendingAutoHandoffMsgs.has(id) || pendingStripAutoHandoffMsgs.has(id))) {
        const pendingIds = pendingAutoHandoffMsgs.get(id)
        const stripIds = pendingStripAutoHandoffMsgs.get(id)
        const interceptedIds = new Set()
        if (Array.isArray(messages)) {
          for (const m of messages) {
            if (!m?.id) continue
            if (pendingIds?.has(m.id)) {
              interceptedIds.add(m.id)
              addSessionMsgId(claimedAutoHandoffMsgs, id, m.id)
            }
            if (stripIds?.has(m.id)) {
              interceptedIds.add(m.id)
              deleteSessionMsgId(pendingStripAutoHandoffMsgs, id, m.id)
            }
          }
        }
        if (interceptedIds.size > 0) {
          const owner = ownerOf?.(id)
          const pendingMove = owner?.bot ? handoffing.get(owner.bot.id) : undefined
          if (pendingMove) {
            await pendingMove.catch(() => {})
          }
          const postOwner = ownerOf?.(id)
          const decision = typeof next === 'function' ? await next() : { kind: 'enter', messages: [] }
          if (!postOwner?.task || decision?.kind !== 'enter' || !Array.isArray(decision?.messages)) {
            return decision
          }
          const stripped = decision.messages.filter(m => !m?.id || !interceptedIds.has(m.id))
          if (step === 1 && !stripped.some(isWakingMessage)) {
            markStrippedEmptySession(id, turn)
            scheduler?.markStrippedEmptyTurn?.(id, turn)
            return { kind: 'enter', messages: [] }
          }
          return { ...decision, messages: stripped }
        }
      }
      return typeof next === 'function' ? next() : { kind: 'enter', messages: [] }
    }, { prepend: true })
    : () => {}

  const offTaskTurnEnd = typeof ctx.on === 'function'
    ? ctx.on('session/event', (session, event) => {
      const id = session?.id ?? session?.header?.id
      if (!id) return
      if (event?.type === 'agent/inbox/spliced') {
        if ((event.data?.removedCount ?? 0) > 0 && (event.data?.inserted?.length ?? 0) > 0) {
          for (const msg of event.data.inserted) {
            if (msg?.id) {
              if (replacedIds.size >= 500) replacedIds.delete(replacedIds.values().next().value)
              replacedIds.add(msg.id)
            }
          }
        }
        return
      }
      if (event?.type === 'step/start') {
        strippedEmptyTurnSessions.delete(id)
        return
      }
      if (event?.type === 'turn/start') {
        const turnNum = event.data?.turn
        const prevStripped = strippedEmptyTurnSessions.get(id)
        if (prevStripped && Number.isInteger(turnNum) && Number.isInteger(prevStripped.turn) && prevStripped.turn !== turnNum) {
          strippedEmptyTurnSessions.delete(id)
        }
        const found = taskBySession(id)
        if (found?.task?.status === 'waiting_work') {
          queueMicrotask(() => {
            if (disposed || !scheduler?.isLiveTurn?.(id)) return
            void runWithStateLock(async () => {
              const state = getState()
              const latestBot = state.bots?.[found.bot.id]
              const latestTask = latestBot?.tasks?.find(t => t.id === found.task.id)
              if (!latestBot || latestTask?.status !== 'waiting_work' || !scheduler?.isLiveTurn?.(id)) return
              await commitState({
                ...state,
                bots: {
                  ...state.bots,
                  [latestBot.id]: {
                    ...latestBot,
                    tasks: (latestBot.tasks ?? []).map(t => (t.id === found.task.id ? { ...t, status: 'running', updatedAt: Date.now() } : t)),
                  },
                },
              }).catch(() => {})
            })
          })
        }
        return
      }
      if (event?.type !== 'turn/end') return
      const currentSession = ctx.sessions?.get?.(id)
      const currentTurn = scheduler?.liveTurnEntry?.(id)?.turn
      if ((currentSession && currentSession !== session)
          || (Number.isInteger(currentTurn) && Number.isInteger(event.data?.turn) && currentTurn !== event.data.turn)) return
      pendingStripAutoHandoffMsgs.delete(id)
      const strippedMark = strippedEmptyTurnSessions.get(id)
      if (strippedMark !== undefined) strippedEmptyTurnSessions.delete(id)
      const eventTurn = event.data?.turn
      const strippedEmptyTurn = strippedMark !== undefined && (
        strippedMark.turn === undefined
        || eventTurn === undefined
        || strippedMark.turn === eventTurn
      )
      const found = taskBySession(id)
      if (!found || !ACTIVE_TASK_STATUSES.has(found.task.status)) {
        deferredSettledBySession.delete(id)
        return
      }
      const reason = event.data?.reason
      if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') return

      turnEndDepth.set(id, (turnEndDepth.get(id) ?? 0) + 1)
      let turnEndPromise
      turnEndPromise = Promise.resolve()
        .then(() => handleTaskTurnEnd(found.bot, found.task, reason, { strippedEmptyTurn }))
        .catch(err => warn('omnimux-bots: handleTaskTurnEnd failed', err))
        .finally(() => {
          const left = (turnEndDepth.get(id) ?? 1) - 1
          if (left <= 0) {
            turnEndDepth.delete(id)
            const deferred = deferredSettledBySession.get(id)
            if (deferred && deferred.length > 0) {
              deferredSettledBySession.delete(id)
              for (const ev of deferred) {
                enqueueReconcile(ev)
              }
            }
          } else {
            turnEndDepth.set(id, left)
          }
          activeTurnEndPromises.delete(turnEndPromise)
        })
      activeTurnEndPromises.add(turnEndPromise)
    })
    : () => {}

  async function reconcileSettledWork(event = {}) {
    if (disposed) return
    const settledWorkId = event.workId ?? event.work?.workId
    if (typeof settledWorkId !== 'string' || settledWorkId === '') return
    const rawStatus = event.status ?? event.work?.status ?? event.outcome
    const terminalStatus = rawStatus === 'completed' || rawStatus === 'done'
      ? 'done'
      : (rawStatus === 'failed'
          ? 'failed'
          : (rawStatus === 'stopped' || rawStatus === 'cancelled' ? 'stopped' : undefined))
    if (!terminalStatus || !TERMINAL_TASK_STATUSES.has(terminalStatus)) return

    const state = getState?.()
    if (!state?.bots) return

    const matches = []
    for (const bot of Object.values(state.bots)) {
      if (!bot) continue
      for (const task of bot.tasks ?? []) {
        if (!task || !ACTIVE_TASK_STATUSES.has(task.status)) continue
        if (task.origin !== 'fg-handoff' && task.origin !== 'bot-handoff' && task.origin !== 'task') continue
        if (taskWorkIdOf(task) !== settledWorkId) continue
        matches.push({ bot, task })
      }
    }

    for (const { bot, task } of matches) {
      if (disposed || settling.has(task.id) || delivering.has(task.id)) continue
      const sid = task.sessionId
      if (
        sid && (
          (turnEndDepth.get(sid) ?? 0) > 0
          || scheduler?.isLiveTurn?.(sid)
          || (scheduler?.activeClaims?.has(sid) && ctx.agents?.get?.(sid)?.status === 'running')
        )
      ) {
        let list = deferredSettledBySession.get(sid)
        if (!list) {
          if (deferredSettledBySession.size >= 200) {
            deferredSettledBySession.delete(deferredSettledBySession.keys().next().value)
          }
          list = []
          deferredSettledBySession.set(sid, list)
        }
        if (!list.some(e => (e.workId ?? e.work?.workId) === settledWorkId)) {
          list.push(event)
        }
        continue
      }

      const work = event.work ?? (hasCoordDb() ? coordDb().getWork(settledWorkId) : undefined)
      const text = terminalStatus === 'done' ? (work?.resultSummary ?? '') : ''
      const error = terminalStatus !== 'done'
        ? (work?.error?.message ?? (terminalStatus === 'stopped' ? 'Stopped' : 'Failed'))
        : undefined
      await settleTask(bot, task, terminalStatus, {
        text,
        error,
        notifyForeground: false,
        settleWork: false,
      })
      if (sid) approvals?.cancelApprovalsForSession?.(sid)
    }
  }

  async function reconcileHeldWork({ work } = {}) {
    if (!work?.sessionId) return
    await runWithStateLock(async () => {
      if (disposed || isUnavailable() || !hasCoordDb()) return
      const held = coordDb().getWork(work.workId)
      if (!['needs_verification', 'waiting'].includes(held?.status)
        || held.sessionId !== work.sessionId || held.botId !== work.botId) return

      const state = getState()
      const bot = state.bots?.[held.botId]
      const task = bot?.tasks?.find(item => item.sessionId === held.sessionId && taskWorkIdOf(item) === held.workId)
      if (!task || !ACTIVE_TASK_STATUSES.has(task.status) || task.status === 'waiting_work'
        || ownerOf?.(task.sessionId)?.pendingFinish) return

      await commitState({
        ...state,
        bots: {
          ...state.bots,
          [bot.id]: {
            ...bot,
            tasks: bot.tasks.map(item => (item.id === task.id ? { ...item, status: 'waiting_work', updatedAt: Date.now() } : item)),
          },
        },
      })
    })
  }

  function enqueueReconcile(event = {}, reconcile = reconcileSettledWork) {
    if (disposed) return
    const p = Promise.resolve()
      .then(() => reconcile(event))
      .catch(err => warn('omnimux-bots: coordinated task update failed', err))
      .finally(() => { pendingReconciles.delete(p) })
    pendingReconciles.add(p)
  }

  const offWorkSettled = scheduler?.addWorkSettledListener?.(enqueueReconcile)
  const offWorkHeld = scheduler?.addWorkHeldListener?.(event => enqueueReconcile(event, reconcileHeldWork))

  async function flushSettled() {
    while (pendingReconciles.size > 0 || activeTurnEndPromises.size > 0) {
      if (activeTurnEndPromises.size > 0) {
        await Promise.allSettled([...activeTurnEndPromises])
      }
      if (pendingReconciles.size > 0) {
        await Promise.allSettled([...pendingReconciles])
      }
    }
  }

  async function handleTaskTurnEnd(bot, task, reason, { strippedEmptyTurn = false } = {}) {
    if (disposed || settling.has(task.id) || delivering.has(task.id)) return
    const initialState = getState()
    const currentBot = initialState?.bots?.[bot.id] ?? bot
    const currentTask = currentBot?.tasks?.find(t => t.id === task.id) ?? task
    if (currentTask.sessionId !== task.sessionId || !ACTIVE_TASK_STATUSES.has(currentTask.status)) return

    const coordWorkId = taskWorkIdOf(currentTask)
    const fallbackPeerWork = !currentTask.workId && currentTask.origin === 'fg-handoff' && hasCoordDb()
      ? findPeerWorkOnSession(currentBot.id, currentTask.sessionId)
      : undefined
    const effectiveWorkId = currentTask.workId ?? fallbackPeerWork?.workId ?? coordWorkId
    const dbWork = effectiveWorkId && hasCoordDb() ? coordDb().getWork(effectiveWorkId) : undefined
    const isPeerWork = currentTask.origin === 'bot-handoff'
      || (currentTask.origin === 'fg-handoff' && Boolean(currentTask.workId || fallbackPeerWork) && dbWork?.originKind !== 'task')

    const abortedTurn = reason?.kind === 'aborted'
    if (abortedTurn && !isPeerWork) {
      await settleTask(currentBot, currentTask, 'stopped', {
        error: String(reason.reason?.reason ?? reason.reason?.kind ?? 'cancelled'),
      })
      return
    }

    const evidence = abortedTurn ? undefined : await readSessionEvidence(ctx, currentTask.sessionId)
    const said = evidence?.status === 'ok' ? extractLastReply(evidence.events) : ''

    const failedTurn = reason?.kind === 'error' || reason?.kind === 'blocked'
    if (failedTurn && !isPeerWork) {
      const msg = reason.error?.message ?? reason.error?.code ?? (reason.kind === 'blocked' ? 'Turn blocked' : 'model call failed')
      let deliveredToParent = false
      const settledStatus = await settleTask(currentBot, currentTask, 'failed', {
        text: said,
        error: msg,
        onDeliveryResult: (ok) => { deliveredToParent = Boolean(ok) },
      })
      if (settledStatus === 'failed' && !deliveredToParent && typeof onSideChatFailureAlert === 'function') {
        void onSideChatFailureAlert({
          botId: currentBot.id,
          sessionId: currentTask.sessionId,
          taskId: currentTask.id,
          taskTitle: currentTask.title,
          workId: effectiveWorkId,
          failureKind: reason?.kind === 'blocked' ? 'turn_blocked' : 'turn_failed',
          failureId: `turn:${currentTask.sessionId}:${reason?.turn ?? currentTask.updatedAt ?? 'err'}`,
          failureTurn: reason?.turn,
          reason: msg,
        })
      }
      return
    }
    const interruptedPeerTurn = isPeerWork && (failedTurn || abortedTurn)

    const setTaskStatus = async (pickStatus) => {
      let settledTerminalWork
      await runWithStateLock(async () => {
        const state = getState()
        const latestBot = state.bots?.[currentBot.id]
        const latestTask = latestBot?.tasks?.find(t => t.id === currentTask.id)
        if (latestTask?.sessionId !== currentTask.sessionId || !ACTIVE_TASK_STATUSES.has(latestTask.status)
          || ownerOf?.(latestTask.sessionId)?.pendingFinish) return
        const checkWorkId = latestTask.workId ?? effectiveWorkId
        const latestWork = checkWorkId && hasCoordDb() ? coordDb().getWork(checkWorkId) : undefined
        if (interruptedPeerTurn && latestWork?.sessionId !== latestTask.sessionId) return
        if (latestWork && TERMINAL_TASK_STATUSES.has(latestWork.status)) {
          settledTerminalWork = latestWork
          return
        }
        const status = pickStatus(latestWork)
        if (status === undefined || latestTask.status === status) return
        await commitState({
          ...state,
          bots: {
            ...state.bots,
            [latestBot.id]: {
              ...latestBot,
              tasks: (latestBot.tasks ?? []).map(t => (t.id === currentTask.id ? { ...t, status, updatedAt: Date.now() } : t)),
            },
          },
        }).catch(() => {})
      })
      if (settledTerminalWork) {
        await settleTask(currentBot, currentTask, settledTerminalWork.status, {
          text: settledTerminalWork.resultSummary || said,
          error: settledTerminalWork.error?.message ?? (settledTerminalWork.status === 'stopped' ? 'Stopped' : undefined),
          notifyForeground: false,
          settleWork: false,
        })
        if (settledTerminalWork.status === 'stopped') {
          approvals?.cancelApprovalsForSession?.(currentTask.sessionId)
        }
      }
    }

    if (interruptedPeerTurn) {
      // The scheduler decides whether the input was returned, resumed or ended.
      await setTaskStatus(work => {
        if (['waiting', 'paused', 'needs_verification'].includes(work?.status)) return 'waiting_work'
        if (work?.status === 'queued' || work?.status === 'running') return 'running'
      })
      if (failedTurn && typeof onSideChatFailureAlert === 'function') {
        const afterWork = effectiveWorkId && hasCoordDb() ? coordDb().getWork(effectiveWorkId) : undefined
        const afterStatus = afterWork?.status
        const movedSession = Boolean(afterWork?.sessionId && afterWork.sessionId !== currentTask.sessionId)
        const handledByCoordState = ['queued', 'running', 'paused', 'needs_verification', 'done', 'stopped'].includes(afterStatus)
        const reportedToCaller = afterStatus === 'failed'
          && (afterWork?.originKind === 'bot' || (hasCoordDb() && coordDb().listCalls({ childWorkId: afterWork.workId, limit: 1 }).length > 0))
        if (!movedSession && !handledByCoordState && !reportedToCaller) {
          const msg = reason.error?.message ?? reason.error?.code ?? (reason.kind === 'blocked' ? 'Turn blocked' : 'model call failed')
          void onSideChatFailureAlert({
            botId: currentBot.id,
            sessionId: currentTask.sessionId,
            taskId: currentTask.id,
            taskTitle: currentTask.title,
            workId: effectiveWorkId,
            workRef: afterWork?.workRef ?? dbWork?.workRef,
            failureKind: reason?.kind === 'blocked' ? 'turn_blocked' : 'turn_failed',
            failureId: `turn:${currentTask.sessionId}:${reason?.turn ?? currentTask.updatedAt ?? 'err'}`,
            failureTurn: reason?.turn,
            reason: msg,
          })
        }
      }
      return
    }

    if (runningJobs(currentTask.sessionId).length > 0) return

    if (approvals?.waitsForApproval?.(currentTask.sessionId)) {
      await setTaskStatus(() => 'waiting_approval')
      return
    }

    const latestDbWork = effectiveWorkId && hasCoordDb() ? coordDb().getWork(effectiveWorkId) : undefined
    const openWaits = effectiveWorkId && hasCoordDb()
      ? coordDb().listWaits({ workId: effectiveWorkId, status: 'open', limit: 20 }).filter(w => w.required)
      : []
    if (openWaits.length > 0 || latestDbWork?.status === 'waiting' || latestDbWork?.status === 'paused' || latestDbWork?.status === 'needs_verification') {
      if (openWaits.length > 0 && writableCoordDb() && effectiveWorkId && !isPeerWork) {
        try { coordDb().parkWaiting(effectiveWorkId) } catch {}
      }
      await setTaskStatus(() => 'waiting_work')
      return
    }

    if ((isPeerWork || strippedEmptyTurn) && latestDbWork && (latestDbWork.status === 'queued' || latestDbWork.status === 'running')) {
      if (currentTask.status === 'waiting_work') {
        await setTaskStatus(() => 'running')
      }
      return
    }

    if (strippedEmptyTurn) {
      const liveWorkOnSession = findPeerWorkOnSession(currentBot.id, currentTask.sessionId, effectiveWorkId)
      if (liveWorkOnSession && !TERMINAL_TASK_STATUSES.has(liveWorkOnSession.status)) {
        if (
          liveWorkOnSession.status === 'waiting'
          || liveWorkOnSession.status === 'paused'
          || liveWorkOnSession.status === 'needs_verification'
        ) {
          await setTaskStatus(() => 'waiting_work')
        } else if (currentTask.status === 'waiting_work') {
          await setTaskStatus(() => 'running')
        }
        return
      }
    }

    if (latestDbWork && TERMINAL_TASK_STATUSES.has(latestDbWork.status)) {
      await settleTask(currentBot, currentTask, latestDbWork.status, {
        text: latestDbWork.resultSummary || said,
        error: latestDbWork.error?.message,
        notifyForeground: false,
        settleWork: false,
      })
      if (latestDbWork.status === 'stopped') {
        approvals?.cancelApprovalsForSession?.(currentTask.sessionId)
      }
      return
    }

    await settleTask(currentBot, currentTask, 'done', {
      text: said,
      notifyForeground: !isPeerWork,
      settleWork: !isPeerWork,
    })
  }

  async function reconcileTasksAfterRestart(keepSessions = new Set()) {
    if (scheduler?.isReadOnly?.()) return
    const keep = keepSessions instanceof Set ? keepSessions : new Set(keepSessions)
    const state = getState()
    for (const bot of Object.values(state.bots ?? {})) {
      for (const task of (bot.tasks ?? []).filter(t => ACTIVE_TASK_STATUSES.has(t.status))) {
        const sid = task.sessionId
        if (keep.has(sid)) continue
        if (scheduler?.isLiveTurn?.(sid) || runningJobs(sid).length > 0) continue

        const coordWorkId = taskWorkIdOf(task)
        const dbWork = coordWorkId && hasCoordDb() ? coordDb().getWork(coordWorkId) : undefined
        const isPeerWork = task.origin === 'bot-handoff'
          || (task.origin === 'fg-handoff' && Boolean(task.workId) && dbWork?.originKind !== 'task')
        if (dbWork) {
          if (dbWork.status === 'needs_verification' || dbWork.status === 'paused' || dbWork.status === 'waiting') {
            if (task.status !== 'waiting_work') {
              await runWithStateLock(async () => {
                const cur = getState()
                const b = cur.bots?.[bot.id]
                if (b) {
                  await commitState({
                    ...cur,
                    bots: { ...cur.bots, [b.id]: { ...b, tasks: b.tasks.map(t => (t.id === task.id ? { ...t, status: 'waiting_work', updatedAt: Date.now() } : t)) } },
                  }).catch(() => {})
                }
              })
            }
            continue
          }
          if (dbWork.meta?.pendingSessionBind && !TERMINAL_TASK_STATUSES.has(dbWork.status)) continue
          if (dbWork.status === 'queued' && coordDb().listInbox(coordWorkId, { unreadOnly: true, includeNotes: false, limit: 1 }).length > 0) {
            continue
          }
          if (TERMINAL_TASK_STATUSES.has(dbWork.status)) {
            await settleTask(bot, task, dbWork.status, {
              text: dbWork.resultSummary ?? '',
              error: dbWork.error?.message,
              notifyForeground: !isPeerWork,
              settleWork: false,
            })
            continue
          }
        }
        const liveAgent = ctx.agents?.get?.(sid)
        if (liveAgent?.status === 'running') continue
        // Preserve idle waiting_work tasks that have no active coordDb work record (e.g. manual M1 tasks).
        if (!dbWork && task.status === 'waiting_work') continue
        await settleTask(bot, task, 'stopped', { error: 'Interrupted by host restart', notifyForeground: !isPeerWork })
      }
    }
  }

  function tasksView(botId) {
    const state = getState?.()
    const bots = botId ? [state?.bots?.[botId]].filter(Boolean) : Object.values(state?.bots ?? {})
    const out = []
    for (const bot of bots) {
      for (const task of bot.tasks ?? []) {
        out.push({
          id: task.id,
          botId: bot.id,
          sessionId: task.sessionId,
          title: task.title,
          status: task.status,
          startedAt: task.startedAt ?? task.updatedAt ?? 0,
          ...(task.endedAt ? { endedAt: task.endedAt } : {}),
          origin: task.origin ?? 'task',
          ...(task.workDir ? { workDir: task.workDir } : {}),
          ...(task.parentWorkId ? { parentWorkId: task.parentWorkId } : {}),
          ...(task.roomId ? { roomId: task.roomId } : {}),
          hasReport: Boolean(task.reportFile || task.summary),
        })
      }
    }
    return out
  }

  async function readTaskReportContent(taskRef, { botId, offset = 0, limit = REPORT_DEFAULT_LIMIT } = {}) {
    const found = botId
      ? (() => {
          const b = botOf?.(botId)
          const t = findTaskScoped(b, taskRef, undefined) ?? (b?.tasks ?? []).find(x => x.id === taskRef)
          return b && t ? { bot: b, task: t } : undefined
        })()
      : findTaskGlobal(taskRef)
    if (!found) throw new BotError('not-found', `Task "${taskRef}" not found.`)
    const { task } = found
    const saved = readReportFile(task.reportFile)
    let fullText = saved
    if (fullText === undefined) {
      const evidence = await readSessionEvidence(ctx, task.sessionId)
      const latest = evidence.status === 'ok' ? extractLastReply(evidence.events) : ''
      fullText = latest || task.summary || (task.error ? `Error: ${task.error}` : '(No output recorded yet.)')
    }
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0))
    const safeLimit = Math.min(REPORT_MAX_LIMIT, Math.max(1, Math.floor(Number(limit) || REPORT_DEFAULT_LIMIT)))
    const chunk = fullText.slice(safeOffset, safeOffset + safeLimit)
    const hasMore = safeOffset + chunk.length < fullText.length
    return {
      taskId: task.id,
      title: task.title,
      status: task.status,
      totalLength: fullText.length,
      offset: safeOffset,
      limit: safeLimit,
      hasMore,
      content: chunk,
    }
  }

  // --- 5 M2 Task Tools ---

  const textOutput = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  }

  const startTaskTool = defineTool({
    name: 'omnimux_bot_start_task',
    description: 'Start a background task in a separate session while this chat stays free. Forks context when <= 60% full, else summarizes.',
    parameters: {
      title: { type: 'string', required: true, description: `Short task name (<= ${TITLE_MAX} chars).` },
      brief: { type: 'string', required: true, description: 'Clear goal, scope, and what to report back.' },
      workdir: { type: 'string', description: 'Optional separate working folder path (e.g. git worktree).' },
    },
    output: textOutput,
    async execute(args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot start nested background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) {
        throw new BotError('stale', 'Only a Bot main chat or group member session can start background tasks.')
      }
      const memoKey = typeof exec?.callId === 'string' && exec.callId !== ''
        ? `${scope.sessionId}:${exec.callId}`
        : undefined
      if (memoKey && startCallMemo.has(memoKey)) {
        return startCallMemo.get(memoKey)
      }
      const task = await startTask(scope.sessionId, args, exec)
      const mode = task.forked ? 'with forked chat context' : 'in a fresh session with recent summary'
      const text = `Started background task "${task.title}" (${task.id}) ${mode}. Its result will return automatically when finished.`
      if (memoKey) startCallMemo.set(memoKey, text)
      return text
    },
  })

  const taskSendTool = defineTool({
    name: 'omnimux_bot_task_send',
    description: 'Send a follow-up to an active background task without interrupting running shell jobs. For a Bot delegation, save it as a revision for the next available turn.',
    parameters: {
      task: { type: 'string', required: true, description: 'Task id or exact title from omnimux_bot_task_list.' },
      text: { type: 'string', required: true, description: 'Follow-up instruction for the running background task.' },
    },
    output: textOutput,
    async execute(args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot manage other background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) throw new BotError('stale', 'Only active Bot chats can send to background tasks.')
      const task = findTaskScoped(scope.bot, args?.task, scope.roomId)
      if (!task) throw new BotError('not-found', 'Task not found in this chat. Check omnimux_bot_task_list.')
      // The provider's call ID may recur in a different turn. DSH mints a new
      // token for each invocation and exposes no durable invocation ID here.
      let requestId
      if (typeof exec.token === 'symbol') {
        requestId = followUpToolRequests.get(exec.token) ?? randomUUID()
        followUpToolRequests.set(exec.token, requestId)
      }
      const work = hasCoordDb() ? coordDb().getWork(taskWorkIdOf(task)) : undefined
      await deliverToTask(task.id, { text: args?.text, sourceAgent: exec.agent, requestId, signal: exec.signal })
      const acknowledgement = isOrdinaryDelegation(work) ? 'Saved follow-up for' : 'Sent follow-up to'
      return `${acknowledgement} task "${task.title}" (${task.id}).`
    },
  })

  const taskStopTool = defineTool({
    name: 'omnimux_bot_task_stop',
    description: 'Immediately stop one active background task, cancel its pending approvals, and kill any background shell jobs.',
    parameters: {
      task: { type: 'string', required: true, description: 'Task id or exact title from omnimux_bot_task_list.' },
    },
    output: textOutput,
    async execute(args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot manage other background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) throw new BotError('stale', 'Only active Bot chats can stop background tasks.')
      const task = findTaskScoped(scope.bot, args?.task, scope.roomId)
      if (!task) throw new BotError('not-found', 'Task not found in this chat. Check omnimux_bot_task_list.')
      if (!ACTIVE_TASK_STATUSES.has(task.status) && !pendingNativeStop(task)) {
        return `Task "${task.title}" (${task.id}) is already ${task.status}.`
      }
      const result = await stopTask(scope.bot, task, 'Stopped by the Bot', { notifyForeground: false })
      if (!result.stopped) {
        const current = botOf?.(scope.bot.id)?.tasks.find(entry => entry.id === task.id)
        if (current && !ACTIVE_TASK_STATUSES.has(current.status)) {
          return `Task "${task.title}" (${task.id}) is already ${current.status}.`
        }
        throw new BotError('busy', 'Wait for the current task session to settle.')
      }
      return `Stopped task "${task.title}" (${task.id}).`
    },
  })

  const taskListTool = defineTool({
    name: 'omnimux_bot_task_list',
    description: 'List active and recent background tasks in this chat with id, title, status, and start timestamp.',
    parameters: {
    },
    output: textOutput,
    async execute(_args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot manage other background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) throw new BotError('stale', 'Only active Bot chats can list background tasks.')
      const scoped = (scope.bot.tasks ?? []).filter(t => (scope.roomId === undefined ? t.roomId === undefined : t.roomId === scope.roomId))
      if (scoped.length === 0) return 'No background tasks.'
      return scoped
        .map(t => `${t.id} | ${t.title} | ${t.status} | started ${new Date(t.startedAt ?? t.updatedAt ?? Date.now()).toISOString()}`)
        .join('\n')
    },
  })

  const taskReadTool = defineTool({
    name: 'omnimux_bot_task_read',
    description: 'Read the full report or latest reply of a background task in this chat with optional offset and limit pagination.',
    parameters: {
      task: { type: 'string', required: true, description: 'Task id or exact title from omnimux_bot_task_list.' },
      offset: { type: 'number', description: 'Optional character offset (default 0).' },
      limit: { type: 'number', description: 'Optional max characters per page (default 8000, max 16000).' },
    },
    output: textOutput,
    async execute(args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot manage other background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) throw new BotError('stale', 'Only active Bot chats can read background tasks.')
      const task = findTaskScoped(scope.bot, args?.task, scope.roomId)
      if (!task) throw new BotError('not-found', 'Task not found in this chat. Check omnimux_bot_task_list.')
      const res = await readTaskReportContent(task.id, {
        botId: scope.bot.id,
        offset: args?.offset,
        limit: args?.limit,
      })
      const header = `${res.taskId} | ${res.title} | ${res.status}`
      const footer = res.hasMore ? `\n\n[Truncated at ${res.offset + res.content.length}/${res.totalLength} chars; call with offset=${res.offset + res.content.length}]` : ''
      return `${header}\n\n${res.content}${footer}`
    },
  })

  const toolEntries = [
    { def: startTaskTool, when: ({ agent }) => Boolean(callerScopeOf(agent)) },
    { def: taskSendTool, when: ({ agent }) => Boolean(callerScopeOf(agent)) },
    { def: taskStopTool, when: ({ agent }) => Boolean(callerScopeOf(agent)) },
    { def: taskListTool, when: ({ agent }) => Boolean(callerScopeOf(agent)) },
    { def: taskReadTool, when: ({ agent }) => Boolean(callerScopeOf(agent)) },
  ]

  const definitions = toolEntries.map(e => e.def)
  const disposers = typeof ctx.tools?.register === 'function'
    ? toolEntries.map(e => registerBotTool(ctx.tools, e.def, e.when))
    : []

  function close() {
    if (disposed) return
    disposed = true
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
    replacedIds.clear()
    skipInterceptIds.clear()
    startCallMemo.clear()
    stopPendingSessions.clear()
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
    taskBySession,
    runningJobs,
    isTaskSession: sid => buildTaskOwnersMap().has(sid),
    close,
  }
}
