import { randomUUID } from 'node:crypto'
import { ACTIVE_TASK_STATUSES, foregroundAddress, roomMemberAddress, taskAddress } from '../vendor/threads.js'
import { BOTS_SOURCE_KIND, TASK_FOLLOW_UP_DELIVERY_PREFIX, deliverPrompt, headOf, serviceOf } from './delivery.js'
import { checkDirectoryOverlap, cleanWorkDir, within } from './folders.js'
import { canonicalDir } from './scheduler.js'
import { cancelNativeSession, deliver, provisionSession, verifySessionDirectory, workspaceDirectoryOf } from './sessions.js'
import { inferCancelCause, normalizeCancelCause, normalizeTaskSendMode } from '../protocol.js'
import { BotError, findBot, hash } from './state.js'
import {
  BRIEF_KEPT,
  TERMINAL_TASK_STATUSES,
  TEXT_KEPT,
  TITLE_MAX,
  oneLine,
  summarizeRecentSessionContext,
} from './bot-tasks-helpers.js'

export function createBotTaskLifecycle({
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
  steeringInterrupts = new Map(),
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
  clearLostUserPrompt,
  recoverLostPrompts,
  currentSessionBind,
  reconcileSettledWork,
}) {
  async function openTaskSession(bot, fromSessionId, baseTask, { workDir, fork, binding } = {}) {
    let sessionId
    let forked = false
    let checkWorkspaceBinding
    const controller = serviceOf(ctx, 'sessionController')

    if (fork && typeof controller?.fork === 'function') {
      try {
        const res = await controller.fork({ sessionId: fromSessionId })
        if (typeof res?.sessionId === 'string' && res.sessionId !== '') {
          sessionId = res.sessionId
          forked = true
          await controller?.rename?.({ sessionId, title: baseTask.title }).catch(() => {})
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
      checkWorkspaceBinding = await provisionSession(ctx, {
        getState,
        privateBotId: bot.private === true ? bot.id : undefined,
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
      // Session creation runs outside this lock. Another Bot may have
      // reserved the directory before this task acquired ownership.
      const session = serviceOf(ctx, 'sessions')?.get(sessionId)
      await verifySessionDirectory(state, session?.header.cwd, latestBot.private === true ? latestBot.id : undefined)
      const rejection = checkWorkspaceBinding?.()
      if (rejection) await rejection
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
      const session = serviceOf(ctx, 'sessions')?.get?.(sessionId) ?? serviceOf(ctx, 'agents')?.get?.(sessionId)?.session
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
      if (runtime.disposed || isUnavailable()) return undefined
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

    const model = bot?.appliedModel ?? bot?.model
    const effort = bot?.appliedEffort ?? bot?.effort
    const modelPart = status === 'done' && model
      ? ` | model: ${model}${effort ? `, effort: ${effort}` : ''}`
      : ''
    const tag = status === 'done'
      ? 'completed'
      : (status === 'stopped' && task.cancelCause === 'user' ? 'stopped by user' : status)
    const userStopNote = status === 'stopped' && task.cancelCause === 'user'
      ? '\nDo not restart unless the user asks.'
      : ''
    const body = text
      ? `[Background task "${task.title}" (${task.id}) ${tag}${modelPart}]\n${text}${userStopNote}`
      : `[Background task "${task.title}" (${task.id}) ${tag}${modelPart}${error ? `: ${error}` : ''}]${userStopNote}`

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
    text = '', error, cancelCause, notifyForeground = true, settleWork = true, stateLockHeld = false, stopCoordinatedWork, onDurableStop, onDeliveryResult,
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
        if (runtime.disposed || isUnavailable()) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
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
        const resolvedCancelCause = status === 'stopped'
          ? (normalizeCancelCause(cancelCause)
              ?? normalizeCancelCause(dbWork?.apiMeta?.cancelCause)
              ?? normalizeCancelCause(dbWork?.resultMeta?.cancelCause)
              ?? inferCancelCause({
                reason: error ?? dbWork?.error?.message,
                code: dbWork?.error?.code,
                hasParent: Boolean(latestTask.parentWorkId),
              }))
          : undefined
        if (resolvedCancelCause && dbWork && writableCoordDb() && typeof coordDb().updateApiMeta === 'function'
          && !normalizeCancelCause(dbWork.apiMeta?.cancelCause)) {
          try {
            coordDb().updateApiMeta(workId, { cancelCause: resolvedCancelCause })
          } catch (metaErr) {
            warn('omnimux-bots: failed to stamp cancelCause metadata', metaErr)
          }
        }
        const reportFile = text ? writeReportFile(task.id, text) : latestTask.reportFile
        const nextTask = {
          ...latestTask, status, endedAt: now, updatedAt: now,
          ...(resolvedCancelCause ? { cancelCause: resolvedCancelCause } : {}),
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
          resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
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

  function admitTaskFollowUp(task, { text, steer, deliveryKey, promptRequestId = deliveryKey, signal }) {
    const role = 'task-followup'
    const workId = taskWorkIdOf(task)
    let reviseSeq
    if (writableCoordDb() && coordDb().getWork(workId)) {
      coordDb().transaction(() => {
        coordDb().rebindSession(workId, task.sessionId)
        const received = coordDb().receiveMessage({
          workId, kind: 'revise', bodyPreview: oneLine(text, 200), payload: { text, role },
          dshIdempotencyKey: promptRequestId, wake: false,
        })
        if (!received.accepted) throw new BotError('stale', 'This Bot work has already ended.')
        reviseSeq = received.message.seq
        scheduler.recordDirectDeliveryAttempt({
          workId, idempotencyKey: promptRequestId, sessionId: task.sessionId,
          meta: { coordWorkId: workId, coordExactSeq: reviseSeq, role },
        })
      })
    }
    // Preserve steer vs. queue and the coordination metadata. `deliver` checks
    // the matching native event and flushes its original writer before success.
    return deliverPrompt(ctx, {
      sessionId: task.sessionId, requestId: promptRequestId, text, mode: steer ? 'steer' : 'queue', flush: false, signal,
      source: {
        kind: BOTS_SOURCE_KIND, form: 'relay', role, taskId: task.id, idempotencyKey: promptRequestId,
        coordWorkId: workId,
        ...(Number.isInteger(reviseSeq) ? { coordExactSeq: reviseSeq } : {}),
      },
    })
  }

  let steeringInterruptSeq = 0

  function isOrdinaryDelegation(work) {
    return work?.kind === 'task' && work.originKind === 'bot' && work.roomId == null
  }

  async function interruptRunningTurn(sessionId, task) {
    if (!sessionId || !task) return { interrupted: false, token: null }
    const direct = serviceOf(ctx, 'agents')?.get?.(sessionId)
    const resolved = direct
      ?? (await serviceOf(ctx, 'sessionController')?.resolveAgent?.(sessionId)
        ?.catch(err => {
          warn('omnimux-bots: resolveAgent before turn interrupt failed', err)
          return undefined
        }))
    const agent = resolved?.agent ?? resolved
    if (!agent || agent.status !== 'running') return { interrupted: false, token: null }

    const token = {
      gen: ++steeringInterruptSeq,
      taskId: task.id,
      workId: taskWorkIdOf(task),
      at: Date.now(),
      delivered: false,
      consumed: false,
    }
    steeringInterrupts.set(sessionId, token)
    try {
      if (typeof agent.cancel === 'function') {
        await agent.cancel({ kind: 'hook', reason: 'omnimux-bots/turn-interrupt' }, { keepInbox: true })
      } else {
        await cancelNativeSession(ctx, sessionId)
      }
      return { interrupted: true, token }
    } catch (cause) {
      if (steeringInterrupts.get(sessionId)?.gen === token.gen) {
        steeringInterrupts.delete(sessionId)
      }
      throw new BotError('unavailable', 'Could not interrupt the active task turn.', { cause })
    }
  }

  function saveDelegatedTaskFollowUp(task, operation, { text, steer, deliveryKey }) {
    if (runtime.disposed || isUnavailable() || !writableCoordDb()) {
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

  async function deliverToTask(taskId, { text, steer = true, mode, requestId = randomUUID(), sourceAgent, signal } = {}) {
    const cleanText = String(text ?? '').trim()
    if (!cleanText) throw new BotError('invalid', 'Message text cannot be empty.')
    const resolvedMode = normalizeTaskSendMode(mode, steer)
    if (!resolvedMode) {
      throw new BotError('invalid', 'Invalid task send mode; expected queue, steer, or interrupt.')
    }
    const hasExplicitMode = typeof mode === 'string' && mode.trim().length > 0
    const effectiveSteer = resolvedMode !== 'queue'
    if (!sourceAgent && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,160}$/u.test(requestId))) {
      throw new BotError('invalid', 'Invalid Bot request identity.')
    }
    const sourceSession = sourceAgent?.id ?? sourceAgent?.session?.id
    const key = hash(JSON.stringify(['sendTask', sourceSession, requestId]))
    const fingerprint = hash(JSON.stringify({
      taskId,
      text: cleanText,
      steer: effectiveSteer,
      ...(resolvedMode === 'interrupt' ? { mode: 'interrupt' } : {}),
    }))
    const deliveryKey = `${TASK_FOLLOW_UP_DELIVERY_PREFIX}${key}`

    return runWithStateLock(async () => {
      signal?.throwIfAborted()
      if (runtime.disposed || isUnavailable()) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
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
      const baseResult = {
        botId: operation.botId,
        taskId,
        sessionId: operation.sessionId,
        ...(hasExplicitMode ? { mode: resolvedMode } : {}),
      }
      if (operation.stage === 'complete') return baseResult
      if (operation.stage === 'ready') {
        // Persist the receipt policy before admission. Older dispatching
        // operations still recover only their original native delivery.
        if (!recover) {
          await commitState({ ...state, operations: { ...state.operations, [key]: operation } })
        }
        saveDelegatedTaskFollowUp(task, operation, { text: cleanText, steer: effectiveSteer, deliveryKey })
        let interruptedTurn = false
        if (resolvedMode === 'interrupt' && !recover) {
          const intRes = await interruptRunningTurn(operation.sessionId, task)
          interruptedTurn = intRes.interrupted
          if (intRes.token) {
            if (intRes.token.consumed && steeringInterrupts.get(operation.sessionId)?.gen === intRes.token.gen) {
              steeringInterrupts.delete(operation.sessionId)
            } else {
              intRes.token.delivered = true
            }
          }
          if (interruptedTurn) {
            void scheduler.kickScheduler({ workId: taskWorkIdOf(task) })
              .catch(error => warn('omnimux-bots: interrupted delegated follow-up could not be scheduled', error))
          }
        }
        const latest = getState()
        await commitState({ ...latest, operations: { ...latest.operations, [key]: { ...operation, stage: 'complete' } } })
        return { ...baseResult, ...(interruptedTurn ? { interruptedTurn: true } : {}) }
      }

      delivering.add(taskId)
      try {
        await sendAdmissions?.ensureLoaded?.()
        if (!recover) {
          await commitState({ ...state, operations: { ...state.operations, [key]: operation } })
        }
        let interruptToken = null
        let interruptedTurn = false
        if (resolvedMode === 'interrupt' && !recover) {
          const intRes = await interruptRunningTurn(operation.sessionId, task)
          interruptToken = intRes.token
          interruptedTurn = intRes.interrupted
        }
        const activeKey = resolveReissuedRpcId?.(bot.id, operation.sessionId, deliveryKey) ?? deliveryKey
        const burned = recover && inspectBurnedPrompt
          ? await inspectBurnedPrompt(operation.sessionId, activeKey, {
              checkCold: true,
              freshAttempt: false,
              ownerKey: bot.id,
            })
          : { burned: false }
        const reissued = burned?.burned === true
        const promptRequestId = reissued
          ? `${deliveryKey}:r:${randomUUID().slice(0, 8)}`
          : activeKey
        const effectiveRecover = reissued ? false : recover
        const aliasRequestIds = collectReissuedSourceIds?.(bot.id, operation.sessionId, promptRequestId) ?? [deliveryKey]
        void sendAdmissions?.recordSendAttempt?.({
          ownerKey: bot.id,
          sessionId: operation.sessionId,
          requestId: deliveryKey,
          ...(promptRequestId !== deliveryKey ? { promptRequestId } : {}),
        })
        if (reissued) {
          noteReissuedPrompt?.(bot.id, operation.sessionId, activeKey, promptRequestId)
        }
        clearLostUserPrompt?.(operation.sessionId, { unlessRpcId: promptRequestId })
        try {
          await deliver(ctx, {
            sessionId: operation.sessionId, requestId: promptRequestId, aliasRequestIds,
            text: cleanText, recover: effectiveRecover,
            allowSeeded: true, sourceKinds: ['user', BOTS_SOURCE_KIND],
            admit: signal => admitTaskFollowUp(task, { text: cleanText, steer: effectiveSteer, deliveryKey, promptRequestId, signal }),
            timeoutMs: deliveryTimeoutMs,
          })
        } catch (error) {
          if (interruptToken && steeringInterrupts.get(operation.sessionId)?.gen === interruptToken.gen) {
            steeringInterrupts.delete(operation.sessionId)
          }
          throw error
        }
        if (interruptToken) {
          if (interruptToken.consumed && steeringInterrupts.get(operation.sessionId)?.gen === interruptToken.gen) {
            steeringInterrupts.delete(operation.sessionId)
          } else {
            interruptToken.delivered = true
          }
        }
        const latest = getState()
        const tasks = bot.tasks.map(entry => entry === task && ACTIVE_TASK_STATUSES.has(entry.status) && entry.sessionId === operation.sessionId
          ? { ...entry, status: 'running', updatedAt: Date.now() } : entry)
        await commitState({
          ...latest,
          bots: { ...latest.bots, [bot.id]: { ...bot, tasks } },
          operations: { ...latest.operations, [key]: { ...operation, stage: 'complete' } },
        })
        onStateChanged?.()
        return { ...baseResult, ...(interruptedTurn ? { interruptedTurn: true } : {}) }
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
      const agent = serviceOf(ctx, 'agents')?.get?.(sessionId)
        ?? (await serviceOf(ctx, 'sessionController')?.resolveAgent?.(sessionId).catch(() => undefined))?.agent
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
    notifyForeground = false, stateLockHeld = false, cascadeChildren = false, actorId, wholeBot = false, cancelCause,
  } = {}) {
    if (scheduler?.isReadOnly?.()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    const bot = typeof botOrId === 'string' ? botOf?.(botOrId) : botOrId
    const task = typeof taskOrId === 'string' ? findTaskScoped(bot, taskOrId, undefined) ?? (bot?.tasks ?? []).find(t => t.id === taskOrId) : taskOrId
    if (!bot || !task) throw new BotError('not-found', 'Task not found.')
    const sessionId = task.sessionId
    steeringInterrupts.delete(sessionId)
    const resolvedCause = normalizeCancelCause(cancelCause)
      ?? inferCancelCause({ reason, actorId, hasParent: Boolean(task.parentWorkId) })
    let stoppedChildren = []
    const stopCoordinatedWork = wholeBot ? workId => {
      const stopped = handoffs?.cancelWork?.(workId, { reason, by: actorId, cascadeChildren, cancelCause: resolvedCause })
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
      const jobsSvc = serviceOf(ctx, 'jobs')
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
      if (runtime.disposed || isUnavailable() || owner?.bot.id !== bot.id || owner.task.id !== task.id || !pendingNativeStop(owner.task)) {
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
      error: reason, cancelCause: resolvedCause, notifyForeground, stateLockHeld, stopCoordinatedWork, onDurableStop: cancelOriginal,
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
      steeringInterrupts.delete(bot.sessionId)
      pendingAutoHandoffMsgs.delete(bot.sessionId)
      claimedAutoHandoffMsgs.delete(bot.sessionId)
      pendingStripAutoHandoffMsgs.delete(bot.sessionId)
      strippedEmptyTurnSessions.delete(bot.sessionId)
    }
    for (const task of bot.tasks ?? []) {
      if (task.sessionId) {
        steeringInterrupts.delete(task.sessionId)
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

  return {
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
  }
}
