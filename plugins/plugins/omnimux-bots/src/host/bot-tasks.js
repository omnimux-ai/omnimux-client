import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { truncateUtf8Bytes } from '../vendor/handoff-budget.js'
import { ACTIVE_TASK_STATUSES, foregroundAddress, pushThreadPart, taskAddress } from '../vendor/threads.js'
import { BOTS_SOURCE_KIND, deliverPrompt, headOf, readSessionEvidence, textOf } from './delivery.js'
import { checkDirectoryOverlap, cleanWorkDir, within } from './folders.js'
import { canonicalDir } from './scheduler.js'
import { provisionSession } from './sessions.js'
import { BotError, findBot } from './state.js'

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

export function summarizeRecentSessionContext(events, { maxTurns = 10, maxChars = FALLBACK_SUMMARY_MAX_CHARS } = {}) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const entries = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (event.type === 'user/message') {
      const txt = textOf(event.data?.content).trim()
      if (txt) entries.push(`User: ${headOf(txt, 500)}`)
    } else if (event.type === 'assistant/message') {
      const txt = textOf(event.data?.message?.content ?? event.data?.content).trim()
      if (txt) entries.push(`Assistant: ${headOf(txt, 800)}`)
    }
  }
  if (entries.length === 0) return ''
  const recent = entries.slice(-maxTurns)
  const joined = recent.join('\n')
  const clipped = truncateUtf8Bytes(joined, maxChars)
  return `\n\nRecent conversation context:\n${clipped}`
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
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  const reportsDir = join(botsDir, 'task-reports')
  const settling = new Set()
  const delivering = new Set()
  const handoffing = new Map()
  const replacedIds = new Set()
  const skipInterceptIds = new Set()
  const startCallMemo = new Map()
  let disposed = false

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

  async function openTaskSession(bot, fromSessionId, baseTask, { workDir, fork } = {}) {
    const effectiveCwd = workDir ?? bot.workDir ?? (bot.workspaceId ? ctx.workspaceRegistry?.get?.(bot.workspaceId)?.path : undefined) ?? getTeamDir?.()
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
      sessionId = mintId('session-bot')
      const useExplicitCwd = workDir !== undefined || bot.workDir !== undefined
      await provisionSession(ctx, {
        sessionId,
        workspaceId: useExplicitCwd ? undefined : bot.workspaceId,
        cwd: useExplicitCwd ? effectiveCwd : undefined,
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
    const state = getState()
    const latestBot = findBot(state, bot.id)
    const nextBot = {
      ...latestBot,
      tasks: [...(latestBot.tasks ?? []), nextTask],
    }
    await commitState({
      ...state,
      bots: { ...state.bots, [latestBot.id]: nextBot },
    }, { sessionId })

    // Re-apply Bot model (C16-safe), permissions, and writable roots on forked or fresh task session.
    if (bot.model || bot.appliedModel) {
      await runtimeConfig?.applyBotModel?.(nextBot, { sessions: [sessionId] }).catch(err => warn('omnimux-bots: applyBotModel on task failed', err))
    }
    if (bot.permission || forked) {
      await runtimeConfig?.applyPermission?.(nextBot, sessionId).catch(err => warn('omnimux-bots: applyPermission on task failed', err))
    }
    const extraDirs = extraFolders?.extraDirsOfSession?.(sessionId) ?? bot.extraDirs ?? []
    if (extraDirs.length > 0 && bot.private !== true) {
      const session = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
      extraFolders?.syncWritableRoots?.(session, extraDirs)
    }

    return { sessionId, forked, task: nextTask, bot: nextBot }
  }

  async function deliverTaskResultToParent(bot, task, status, { text = '', error } = {}) {
    const parentTarget = task.parentWorkId
      ? handoffs?.resolveWork?.(task.parentWorkId)?.dbWork?.sessionId
      : (task.roomId ? roomOf?.(task.roomId)?.sessions?.[bot.id] : bot.sessionId)
    const targetSessionId = parentTarget ?? bot.sessionId
    if (!targetSessionId) return

    const tag = status === 'done' ? 'completed' : status
    const body = text
      ? `[Background task "${task.title}" (${task.id}) ${tag}]\n${text}`
      : `[Background task "${task.title}" (${task.id}) ${tag}${error ? `: ${error}` : ''}]`

    if (task.parentWorkId && writableCoordDb()) {
      const parentWork = coordDb().getWork(task.parentWorkId)
      if (parentWork && !TERMINAL_TASK_STATUSES.has(parentWork.status)) {
        // If parent work is waiting on this child work, settleWork handles waking parent via coordDb.
        return
      }
    }

    try {
      await deliverPrompt(ctx, {
        sessionId: targetSessionId,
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
    } catch (err) {
      warn('omnimux-bots: delivering task report to parent failed', err)
    }
  }

  async function settleTask(bot, task, nextStatus, { text = '', error, notifyForeground = true, settleWork = true } = {}) {
    if (!bot || !task || settling.has(task.id)) return
    const normalizedStatus = nextStatus === 'completed' || nextStatus === 'done'
      ? 'done'
      : (nextStatus === 'failed' ? 'failed' : 'stopped')
    settling.add(task.id)
    try {
      const reportFile = text ? writeReportFile(task.id, text) : task.reportFile
      const now = Date.now()
      const state = getState()
      const latestBot = state.bots?.[bot.id]
      if (latestBot) {
        const nextTasks = (latestBot.tasks ?? []).map((entry) => {
          if (entry.id !== task.id) return entry
          return {
            ...entry,
            status: normalizedStatus,
            endedAt: now,
            updatedAt: now,
            ...(text ? { summary: headOf(text, TEXT_KEPT) } : {}),
            ...(error ? { error: headOf(String(error), 1000) } : {}),
            ...(reportFile ? { reportFile } : {}),
          }
        })
        await commitState({
          ...state,
          bots: {
            ...state.bots,
            [latestBot.id]: { ...latestBot, tasks: nextTasks },
          },
        })
      }

      const coordWorkId = taskWorkIdOf(task)
      let wokenParents = []
      if (settleWork && coordWorkId && writableCoordDb()) {
        const dbWork = coordDb().getWork(coordWorkId)
        if (dbWork && !TERMINAL_TASK_STATUSES.has(dbWork.status)) {
          const res = coordDb().settleWork({
            workId: coordWorkId,
            outcome: normalizedStatus,
            force: true,
            summary: headOf(text || error || normalizedStatus, TEXT_KEPT),
            ...(error ? { error: { code: `task/${normalizedStatus}`, message: String(error) } } : {}),
          })
          wokenParents = res.wokenParents ?? []
          if (wokenParents.length > 0 || (res.wokenAskers?.length ?? 0) > 0) {
            void scheduler?.kickScheduler?.().catch(() => {})
          }
        }
      }

      if (notifyForeground && wokenParents.length === 0) {
        await deliverTaskResultToParent(bot, { ...task, reportFile }, normalizedStatus, { text, error })
      }
      onStateChanged?.()
    } finally {
      settling.delete(task.id)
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

    const deliveryKey = `task:${id}:${randomUUID().slice(0, 8)}`
    if (writableCoordDb()) {
      const db = coordDb()
      try {
        db.transaction(() => {
          if (db.getWork(taskWorkId) === undefined) {
            db.createWork({
              workId: taskWorkId,
              botId: bot.id,
              kind: 'task',
              logicalAddress: taskAddress(id),
              status: 'running',
              priority: 'background',
              ...(parentWorkId && db.getWork(parentWorkId) ? { parentWorkId } : {}),
              ...(owner.room ? { roomId: owner.room.id } : {}),
              title: name,
              originKind: 'task',
              sessionId,
              workspaceDir: canonicalDir(resolvedDir ?? bot.workDir ?? getTeamDir?.()),
              apiMeta: { taskId: id, origin: baseTask.origin },
            })
            if (parentWorkId && db.getWork(parentWorkId)) {
              db.createCall({
                callId: `c_${id}`,
                parentWorkId,
                childWorkId: taskWorkId,
                callerBotId: bot.id,
                calleeBotId: bot.id,
                returnAddress: foregroundAddress(bot.id),
                visibleScope: bot.private === true ? 'private' : 'direct',
              })
            }
          } else {
            db.rebindSession(taskWorkId, sessionId)
          }
          scheduler.recordDirectDeliveryAttempt({
            workId: taskWorkId,
            idempotencyKey: deliveryKey,
            sessionId,
            meta: { coordWorkId: taskWorkId, role: 'task', taskId: id },
          })
        })
      } catch (err) {
        warn('omnimux-bots: registering task work in coordDb failed', err)
      }
    }

    const contextNote = forked ? '' : summarizeRecentSessionContext(events)
    const dirNote = resolvedDir ? `\nWorking directory: ${resolvedDir}` : ''
    const reportDest = owner.room ? `your session in group "${owner.room.name}"` : 'your own chat'
    const prompt = `${detail}${dirNote}${contextNote}\n\nDo this work here. When you finish, your final reply is sent back to ${reportDest}, so make it complete and self-contained.`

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

  async function deliverToTask(taskId, { text, role = 'task-followup', steer = true } = {}) {
    const found = findTaskGlobal(taskId)
    if (!found) throw new BotError('not-found', `Task "${taskId}" not found.`)
    const { bot, task } = found
    if (!ACTIVE_TASK_STATUSES.has(task.status) || settling.has(task.id)) {
      throw new BotError('conflict', `Task "${task.title}" is ${task.status} and cannot receive messages.`)
    }
    const cleanText = String(text ?? '').trim()
    if (!cleanText) throw new BotError('invalid', 'Message text cannot be empty.')

    delivering.add(task.id)
    try {
      const state = getState()
      const latestBot = findBot(state, bot.id)
      const now = Date.now()
      await commitState({
        ...state,
        bots: {
          ...state.bots,
          [latestBot.id]: {
            ...latestBot,
            tasks: (latestBot.tasks ?? []).map(t => (t.id === task.id ? { ...t, status: 'running', updatedAt: now } : t)),
          },
        },
      })

      const deliveryKey = `task-send:${task.id}:${randomUUID().slice(0, 8)}`
      const coordWorkId = taskWorkIdOf(task)
      let reviseSeq
      if (writableCoordDb() && coordWorkId && coordDb().getWork(coordWorkId)) {
        try {
          coordDb().transaction(() => {
            coordDb().rebindSession(coordWorkId, task.sessionId)
            const recv = coordDb().receiveMessage({
              workId: coordWorkId,
              kind: 'revise',
              bodyPreview: oneLine(cleanText, 200),
              payload: { text: cleanText, role },
              dshIdempotencyKey: deliveryKey,
              wake: false,
            })
            reviseSeq = recv?.message?.seq
            scheduler.recordDirectDeliveryAttempt({
              workId: coordWorkId,
              idempotencyKey: deliveryKey,
              sessionId: task.sessionId,
              meta: { coordWorkId, coordExactSeq: reviseSeq, role },
            })
          })
        } catch {}
      }

      // Note: Do NOT kill running ctx.jobs on task_send!
      await deliverPrompt(ctx, {
        sessionId: task.sessionId,
        requestId: deliveryKey,
        text: cleanText,
        mode: steer ? 'steer' : 'queue',
        source: {
          kind: BOTS_SOURCE_KIND,
          form: 'relay',
          role,
          taskId: task.id,
          idempotencyKey: deliveryKey,
          ...(coordWorkId ? { coordWorkId } : {}),
          ...(Number.isInteger(reviseSeq) ? { coordExactSeq: reviseSeq } : {}),
        },
      })
      onStateChanged?.()
      return { botId: bot.id, taskId: task.id, sessionId: task.sessionId }
    } finally {
      delivering.delete(task.id)
    }
  }

  async function stopTask(botOrId, taskOrId, reason = 'Stopped by request', { notifyForeground = false } = {}) {
    const bot = typeof botOrId === 'string' ? botOf?.(botOrId) : botOrId
    const task = typeof taskOrId === 'string' ? findTaskScoped(bot, taskOrId, undefined) ?? (bot?.tasks ?? []).find(t => t.id === taskOrId) : taskOrId
    if (!bot || !task) throw new BotError('not-found', 'Task not found.')
    const wasActive = ACTIVE_TASK_STATUSES.has(task.status)
    const sessionId = task.sessionId
    try {
      if (wasActive) {
        await settleTask(bot, task, 'stopped', { error: reason, notifyForeground, settleWork: true })
      }
    } finally {
      approvals?.cancelApprovalsForSession?.(sessionId)
      const jobsSvc = ctx.get?.('jobs')
      if (typeof jobsSvc?.kill === 'function') {
        for (const job of runningJobs(sessionId)) {
          try { jobsSvc.kill(job.id, sessionId, reason) } catch {}
        }
      }
      const agent = ctx.agents?.get?.(sessionId)
        ?? (typeof ctx.sessionController?.resolveAgent === 'function'
          ? (await ctx.sessionController.resolveAgent(sessionId).catch(() => undefined))?.agent
          : undefined)
      if (typeof agent?.cancel === 'function') {
        try { agent.cancel({ kind: 'hook', reason: 'omnimux-bots/task-stopped' }, { keepInbox: false }) } catch {}
      } else if (typeof ctx.sessionController?.cancel === 'function') {
        await ctx.sessionController.cancel({ sessionId }).catch(() => {})
      }
    }
    return { stopped: wasActive, taskId: task.id, sessionId }
  }

  async function stopAllTasksOfBot(bot, reason = 'Bot stopped') {
    if (!bot) return
    for (const task of (bot.tasks ?? []).filter(t => ACTIVE_TASK_STATUSES.has(t.status))) {
      await stopTask(bot, task, reason, { notifyForeground: false }).catch(() => {})
    }
  }

  function forgetBotTasks(bot) {
    if (!bot) return
    for (const task of bot.tasks ?? []) {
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

  async function spawnBotHandoffTask(target, fromSessionId, {
    fromBot,
    fromPart,
    parentWork,
    text,
    exchangeId,
  } = {}) {
    const id = mintId('task')
    const now = Date.now()
    const title = oneLine(`From ${fromBot?.name ?? 'teammate'}: ${text}`, TITLE_MAX)
    const baseTask = {
      id,
      title,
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
    // Non-forked fresh session so target's foreground chat stays clean and isolated.
    const { sessionId, task } = await openTaskSession(target, fromSessionId, baseTask, { fork: false })
    if (writableCoordDb() && exchangeId && coordDb().getWork(exchangeId) !== undefined) {
      try {
        coordDb().transaction(() => {
          coordDb().rebindSession(exchangeId, sessionId)
          coordDb().updateApiMeta?.(exchangeId, { taskId: task.id, origin: 'bot-handoff' })
        })
      } catch {}
    }
    onStateChanged?.()
    return { ...task, sessionId }
  }

  function mustIsolateHiddenWork(bot, sessionId) {
    if (!bot || !sessionId || sessionId !== bot.sessionId) return false
    if (scheduler?.activeClaims?.has(sessionId)) {
      const claim = scheduler.activeClaims.get(sessionId)
      const w = hasCoordDb() ? coordDb().getWork(claim.workId) : undefined
      if (w && w.kind !== 'foreground') return true
    }
    const info = scheduler?.liveTurnInfo?.(sessionId)
    if (info && info.kind === BOTS_SOURCE_KIND && info.role === 'request' && info.audience !== 'user') {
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
      const movedTask = {
        id: taskId,
        title: oneLine(`Background: ${bot.name}`, TITLE_MAX),
        sessionId: oldSid,
        segments: [],
        origin: 'fg-handoff',
        status: 'running',
        startedAt: now,
        updatedAt: now,
      }

      const latestState = getState()
      const latestBot = findBot(latestState, bot.id)
      const nextBot = structuredClone(latestBot)
      if (!pushThreadPart(nextBot, oldSid, actualNewSid, { sessionId: oldSid, endedAt: now })) {
        // Ensure foreground switches cleanly even if segments array was empty.
        nextBot.segments = [...(nextBot.segments ?? []), { sessionId: oldSid, endedAt: now }]
        nextBot.sessionId = actualNewSid
      }
      // Note: do NOT keep oldSid in both bot.segments AND task.sessionId (indexSessions enforces uniqueness!).
      // Remove oldSid from bot.segments because movedTask owns oldSid!
      nextBot.segments = (nextBot.segments ?? []).filter(s => s.sessionId !== oldSid)
      nextBot.tasks = [...(nextBot.tasks ?? []), movedTask]

      const nextCompletedOps = { ...(latestState.completedMoveOps ?? {}) }
      const receipt = { sessionId: actualNewSid, taskId, moved: true }
      if (opKey) nextCompletedOps[opKey] = receipt

      await commitState({
        ...latestState,
        bots: { ...latestState.bots, [latestBot.id]: nextBot },
        completedMoveOps: nextCompletedOps,
      }, { sessionId: actualNewSid })

      if (writableCoordDb()) {
        const db = coordDb()
        try {
          db.transaction(() => {
            const fg = db.getForegroundWork(bot.id)
            if (fg) db.rebindSession(fg.workId, actualNewSid)
            const activeClaim = scheduler?.activeClaims?.get(oldSid)
            if (activeClaim) {
              db.rebindSession(activeClaim.workId, oldSid)
            }
          })
        } catch {}
      }

      if (bot.model || bot.appliedModel) {
        await runtimeConfig?.applyBotModel?.(nextBot, { sessions: [actualNewSid] }).catch(() => {})
      }
      if (bot.permission || forked) {
        await runtimeConfig?.applyPermission?.(nextBot, actualNewSid).catch(() => {})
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
      if (!agent.inbox.remove(message.id)) return

      const text = textOf(message.content)
      void moveForegroundToBackground({
        botId: owner.bot.id,
        expectedSessionId: id,
        operationId: `auto-fg:${message.id}`,
      }).then(async (res) => {
        if (res?.sessionId && text) {
          await deliverPrompt(ctx, {
            sessionId: res.sessionId,
            requestId: message.source?.rpcId ?? `fwd-${message.id}`,
            text,
            mode: 'queue',
          })
        }
      }).catch(err => warn('omnimux-bots: auto fg-handoff failed', err))
    })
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
      if (event?.type !== 'turn/end') return
      const found = taskBySession(id)
      if (!found || !ACTIVE_TASK_STATUSES.has(found.task.status)) return
      const reason = event.data?.reason
      if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') return
      if (reason?.kind === 'blocked') return

      queueMicrotask(() => {
        void handleTaskTurnEnd(found.bot, found.task, reason)
          .catch(err => warn('omnimux-bots: handleTaskTurnEnd failed', err))
      })
    })
    : () => {}

  async function handleTaskTurnEnd(bot, task, reason) {
    if (disposed || !ACTIVE_TASK_STATUSES.has(task.status) || settling.has(task.id) || delivering.has(task.id)) return
    const isBotHandoff = task.origin === 'bot-handoff'

    if (reason?.kind === 'aborted') {
      await settleTask(bot, task, 'stopped', {
        error: String(reason.reason?.reason ?? reason.reason?.kind ?? 'cancelled'),
        notifyForeground: !isBotHandoff,
        settleWork: !isBotHandoff,
      })
      return
    }

    const evidence = await readSessionEvidence(ctx, task.sessionId)
    const said = evidence.status === 'ok' ? extractLastReply(evidence.events) : ''

    if (reason?.kind === 'error') {
      const msg = reason.error?.message ?? reason.error?.code ?? 'model call failed'
      await settleTask(bot, task, 'failed', {
        text: said,
        error: msg,
        notifyForeground: !isBotHandoff,
        settleWork: !isBotHandoff,
      })
      return
    }

    if (runningJobs(task.sessionId).length > 0) return

    if (approvals?.waitsForApproval?.(task.sessionId)) {
      const state = getState()
      const latestBot = state.bots?.[bot.id]
      if (latestBot) {
        await commitState({
          ...state,
          bots: {
            ...state.bots,
            [latestBot.id]: {
              ...latestBot,
              tasks: (latestBot.tasks ?? []).map(t => (t.id === task.id ? { ...t, status: 'waiting_approval', updatedAt: Date.now() } : t)),
            },
          },
        }).catch(() => {})
      }
      return
    }

    const coordWorkId = taskWorkIdOf(task)
    const openWaits = coordWorkId && hasCoordDb()
      ? coordDb().listWaits({ workId: coordWorkId, status: 'open', limit: 20 }).filter(w => w.required)
      : []
    if (openWaits.length > 0) {
      if (writableCoordDb() && coordWorkId) {
        try { coordDb().parkWaiting(coordWorkId) } catch {}
      }
      const state = getState()
      const latestBot = state.bots?.[bot.id]
      if (latestBot) {
        await commitState({
          ...state,
          bots: {
            ...state.bots,
            [latestBot.id]: {
              ...latestBot,
              tasks: (latestBot.tasks ?? []).map(t => (t.id === task.id ? { ...t, status: 'waiting_work', updatedAt: Date.now() } : t)),
            },
          },
        }).catch(() => {})
      }
      return
    }

    await settleTask(bot, task, 'done', {
      text: said,
      notifyForeground: !isBotHandoff,
      settleWork: !isBotHandoff,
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
        if (dbWork) {
          if (dbWork.status === 'needs_verification' || dbWork.status === 'paused' || dbWork.status === 'waiting') {
            if (task.status !== 'waiting_work') {
              const cur = getState()
              const b = cur.bots?.[bot.id]
              if (b) {
                await commitState({
                  ...cur,
                  bots: { ...cur.bots, [b.id]: { ...b, tasks: b.tasks.map(t => (t.id === task.id ? { ...t, status: 'waiting_work', updatedAt: Date.now() } : t)) } },
                }).catch(() => {})
              }
            }
            continue
          }
          if (dbWork.status === 'queued' && coordDb().listInbox(coordWorkId, { unreadOnly: true, includeNotes: false, limit: 1 }).length > 0) {
            continue
          }
          if (TERMINAL_TASK_STATUSES.has(dbWork.status)) {
            await settleTask(bot, task, dbWork.status, {
              text: dbWork.resultSummary ?? '',
              error: dbWork.error?.message,
              notifyForeground: true,
              settleWork: false,
            })
            continue
          }
        }
        const liveAgent = ctx.agents?.get?.(sid)
        if (liveAgent?.status === 'running') continue
        // Preserve idle waiting_work tasks that have no active coordDb work record (e.g. manual M1 tasks).
        if (!dbWork && task.status === 'waiting_work') continue
        await settleTask(bot, task, 'stopped', { error: 'Interrupted by host restart', notifyForeground: true })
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
    description: 'Send a follow-up instruction or correction to an active background task without interrupting running shell jobs.',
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
      await deliverToTask(task.id, { text: args?.text, steer: true })
      return `Sent follow-up to task "${task.title}" (${task.id}).`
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
      if (!ACTIVE_TASK_STATUSES.has(task.status)) {
        return `Task "${task.title}" (${task.id}) is already ${task.status}.`
      }
      await stopTask(scope.bot, task, 'Stopped by the Bot', { notifyForeground: false })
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
    ? toolEntries.map(e => ctx.tools.register(e.def, { when: e.when }))
    : []

  function close() {
    if (disposed) return
    disposed = true
    offInboxInserted()
    offTaskTurnEnd()
    for (const release of disposers.reverse()) {
      try { release?.() } catch {}
    }
    replacedIds.clear()
    skipInterceptIds.clear()
    startCallMemo.clear()
  }

  return {
    definitions,
    startTask,
    deliverToTask,
    stopTask,
    stopAllTasksOfBot,
    forgetBotTasks,
    shouldSpawnPeerTask,
    spawnBotHandoffTask,
    mustIsolateHiddenWork,
    moveForegroundToBackground,
    reconcileTasksAfterRestart,
    tasksView,
    readTaskReportContent,
    taskBySession,
    isTaskSession: sid => buildTaskOwnersMap().has(sid),
    close,
  }
}
