import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { ACTIVE_TASK_STATUSES } from '../vendor/threads.js'
import { formatPendingQuestionsSection } from './delivery.js'
import { BotError } from './state.js'
import { TITLE_MAX } from './bot-tasks-helpers.js'

export function createBotTaskTools({
  ctx,
  botOf,
  scheduler,
  startCallMemo,
  followUpToolRequests,
  coordDb,
  hasCoordDb,
  needInputWorksFor,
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
}) {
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
      const wantedTitle = String(args?.title ?? '').trim().toLowerCase()
      const duplicateActive = wantedTitle
        ? (scope.bot.tasks ?? []).find(t => (
            ACTIVE_TASK_STATUSES.has(t.status)
            && (scope.roomId === undefined ? t.roomId === undefined : t.roomId === scope.roomId)
            && String(t.title ?? '').trim().toLowerCase() === wantedTitle
          ))
        : undefined
      const task = await startTask(scope.sessionId, args, exec)
      const mode = task.forked ? 'with forked chat context' : 'in a fresh session with recent summary'
      const dupWarning = duplicateActive
        ? `\nWarning: Active task "${duplicateActive.title}" (${duplicateActive.id}) already uses this title; target tasks by id or stop one if duplicated.`
        : ''
      const text = `Started background task "${task.title}" (${task.id}) ${mode}. Its result will return automatically when finished.${dupWarning}`
      if (memoKey) startCallMemo.set(memoKey, text)
      return text
    },
  })

  const taskSendTool = defineTool({
    name: 'omnimux_bot_task_send',
    description: 'Send a follow-up to an active background task. Supports steer (default), queue, or turn-only interrupt (abort active turn without killing running shell jobs). For a Bot delegation, saves a revision for the next turn.',
    parameters: {
      task: { type: 'string', required: true, description: 'Task id or exact title from omnimux_bot_task_list.' },
      text: { type: 'string', required: true, description: 'Follow-up instruction for the running background task.' },
      mode: {
        type: 'string',
        enum: ['queue', 'steer', 'interrupt'],
        description: "Optional delivery mode: 'steer' (default), 'queue', or 'interrupt' (abort only the active turn while keeping the task and shell jobs running).",
      },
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
      await deliverToTask(task.id, {
        text: args?.text,
        ...(args?.mode !== undefined ? { mode: args.mode } : {}),
        sourceAgent: exec.agent,
        requestId,
        signal: exec.signal,
      })
      const acknowledgement = isOrdinaryDelegation(work) ? 'Saved follow-up for' : 'Sent follow-up to'
      const openAsks = hasCoordDb() && work
        ? coordDb().listWaits({ workId: work.workId, kind: 'ask', status: 'open', limit: 20 })
        : []
      const askWarning = openAsks.length > 0
        ? `\nWarning: ${work.workRef ? `#${work.workRef}` : work.workId} has ${openAsks.length} open blocking question(s) still awaiting omnimux_bot_answer_work; this follow-up did not answer the question.`
        : ''
      return `${acknowledgement} task "${task.title}" (${task.id}).${askWarning}`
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
    description: 'List active and recent background tasks and incoming active delegations in this chat with stage and wait diagnosis.',
    parameters: {
    },
    isConcurrencySafe: () => true,
    output: textOutput,
    async execute(_args, exec) {
      if (isTaskCaller(exec?.agent)) {
        throw new BotError('forbidden', 'Background tasks cannot manage other background tasks.')
      }
      const scope = callerScopeOf(exec?.agent)
      if (!scope) throw new BotError('stale', 'Only active Bot chats can list background tasks.')
      const scoped = (scope.bot.tasks ?? []).filter(t => (scope.roomId === undefined ? t.roomId === undefined : t.roomId === scope.roomId))
      const scopedByWorkId = new Map()
      const scopedByTaskId = new Map()
      for (const t of scoped) {
        scopedByTaskId.set(t.id, t)
        const twId = typeof taskWorkIdOf === 'function' ? taskWorkIdOf(t) : (t.workId ?? t.exchangeId ?? `task:${t.id}`)
        if (twId) scopedByWorkId.set(twId, t)
      }
      const inlineDelegationByTaskId = new Map()
      const pending = typeof needInputWorksFor === 'function' ? needInputWorksFor(scope.bot.id) : []
      const pendingSection = formatPendingQuestionsSection(pending, { roomId: scope.roomId, botOf })
      let delegationsSection = ''
      if (hasCoordDb?.()) {
        const db = coordDb()
        const activeDelegations = (db.listWorks({ botId: scope.bot.id, activeOnly: true, order: 'asc', limit: 100 }) ?? [])
          .filter(w => {
            if (!w || w.kind === 'foreground' || w.originKind === 'request_dedup') return false
            if (scope.roomId === undefined) return w.roomId == null && w.kind !== 'room_work'
            return w.roomId === scope.roomId && w.privacyScoped !== true && w.visibility !== 'private'
          })
        const standaloneLines = []
        for (const w of activeDelegations) {
          const diag = typeof scheduler?.explainQueuedWork === 'function'
            ? scheduler.explainQueuedWork(w, { viewerBotId: scope.bot.id })
            : { stage: w.status, waitingReason: null, blockerBotName: null, blockerWorkRef: null, queuedMs: 0, staleWait: false }
          const ref = w.workRef ? `#${w.workRef}` : w.workId
          const blocker = diag?.blockerBotName
            ? ` (${diag.blockerBotName}${diag.blockerWorkRef ? ` #${String(diag.blockerWorkRef).replace(/^#/, '')}` : ''})`
            : ''
          const waitPart = diag?.waitingReason ? ` | waiting: ${diag.waitingReason}${blocker}` : ''
          const agePart = diag?.stage === 'queued' ? ` | queued ${Math.round((diag.queuedMs ?? 0) / 1000)}s` : ''
          const stalePart = diag?.staleWait ? ' [STALE]' : ''

          const matchedTask = scopedByWorkId.get(w.workId)
            ?? (w.apiMeta?.taskId ? scopedByTaskId.get(w.apiMeta.taskId) : undefined)
          if (matchedTask) {
            if (w.originKind !== 'task') {
              inlineDelegationByTaskId.set(matchedTask.id, ` | ${ref} | stage: ${diag?.stage ?? w.status}${waitPart}${agePart}${stalePart}`)
            }
            continue
          }
          if (w.originKind === 'task') continue

          const incomingCall = typeof db.listCalls === 'function'
            ? (db.listCalls({ childWorkId: w.workId, limit: 1 }) ?? [])[0]
            : undefined
          const callerId = incomingCall?.callerBotId
            ?? (w.parentWorkId ? db.getWork(w.parentWorkId)?.botId : undefined)
            ?? w.meta?.callerBotId
          const callerBot = callerId ? botOf?.(callerId) : undefined
          const forcePrivate = w.privacyScoped === true || w.visibility === 'private'
          const callerLabel = callerBot
            ? (callerBot.private === true && callerBot.id !== scope.bot.id ? 'private Bot' : callerBot.name)
            : (callerId ? (forcePrivate ? 'private Bot' : 'former Bot') : (forcePrivate ? 'private Bot' : 'system'))
          standaloneLines.push(`${ref} | ${w.title ?? w.kind} | stage: ${diag?.stage ?? w.status} | from: ${callerLabel}${waitPart}${agePart}${stalePart}`)
        }
        if (standaloneLines.length > 0) {
          delegationsSection = `\n\nIncoming & active delegations:\n${standaloneLines.join('\n')}`
        }
      }
      if (scoped.length === 0) {
        if (!pendingSection && !delegationsSection) return 'No background tasks.'
        return `No background tasks.${delegationsSection}${pendingSection}`
      }
      return scoped
        .map(t => {
          const jobCount = ACTIVE_TASK_STATUSES.has(t.status) && t.sessionId
            ? (runningJobs?.(t.sessionId)?.length ?? 0)
            : 0
          const jobSuffix = jobCount > 0 ? ` | background jobs: ${jobCount}` : ''
          const delegationSuffix = inlineDelegationByTaskId.get(t.id) ?? ''
          return `${t.id} | ${t.title} | ${t.status} | started ${new Date(t.startedAt ?? t.updatedAt ?? Date.now()).toISOString()}${jobSuffix}${delegationSuffix}`
        })
        .join('\n') + delegationsSection + pendingSection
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
    isConcurrencySafe: () => true,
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

  return {
    definitions,
    disposers,
  }
}
