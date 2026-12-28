import { ACTIVE_TASK_STATUSES, foregroundAddress, pushThreadPart, taskAddress } from '../vendor/threads.js'
import { BOTS_SOURCE_KIND, headOf, serviceOf } from './delivery.js'
import { assertSession, flushNativeSession, observe, provisionSession, verifySessionDirectory, workspaceDirectoryOf } from './sessions.js'
import { BotError, findBot } from './state.js'
import {
  BRIEF_KEPT,
  TERMINAL_TASK_STATUSES,
  TEXT_KEPT,
  TITLE_MAX,
  oneLine,
} from './bot-tasks-helpers.js'

export function createBotTaskHandoff({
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
}) {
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
    if (runtime.disposed || isUnavailable() || signal?.aborted || !writableCoordDb()) return undefined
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
      ?? (entry.workspaceId ? workspaceDirectoryOf(ctx, entry.workspaceId) : getTeamDir?.())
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
    await verifySessionDirectory(getState(), workspaceDir)
    guard()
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
      let checkWorkspaceBinding
      let abandonFreshSession

      async function rejectReplacement(error) {
        try {
          await abandonFreshSession?.()
        } catch (cause) {
          warn('omnimux-bots: failed to archive an unclaimed foreground session', { code: cause?.code })
        }
        throw error
      }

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

      const controller = serviceOf(ctx, 'sessionController')
      const sessions = serviceOf(ctx, 'sessions')
      const privateBotId = bot.private === true ? bot.id : undefined
      if (typeof controller?.fork === 'function') {
        const liveSource = sessions?.get(oldSid)
        const observed = liveSource ? undefined : await observe(ctx, oldSid)
        const header = liveSource?.header ?? observed?.header
        observed?.[Symbol.dispose]()
        if (header) {
          // A fork inherits the source directory and history.
          assertSession(header, oldSid, { allowSeeded: true })
          await verifySessionDirectory(getState(), header.cwd, privateBotId)
          try {
            const res = await controller.fork({ sessionId: oldSid })
            if (res?.sessionId) {
              actualNewSid = res.sessionId
              forked = true
            }
          } catch (error) {
            if (error?.code !== 'session/fork-unavailable' && error?.code !== 'session/not-found') {
              warn('omnimux-bots: foreground session fork failed', { code: error?.code })
            }
          }
        }
      }
      if (forked) {
        if (actualNewSid === oldSid || ownerOf?.(actualNewSid)) {
          throw new BotError('conflict', 'The new foreground session already has an owner.')
        }
        await controller.rename?.({ sessionId: actualNewSid, title: bot.name }).catch(error => {
          warn('omnimux-bots: foreground session rename failed', { code: error?.code })
        })
      } else {
        const cwd = bot.workDir ?? (bot.workspaceId === undefined && !bot.private ? getTeamDir?.() : undefined)
        checkWorkspaceBinding = await provisionSession(ctx, {
          getState,
          privateBotId,
          sessionId: actualNewSid,
          workspaceId: cwd === undefined ? bot.workspaceId : undefined,
          cwd,
          title: bot.name,
          agentPreset: bot.agentPreset,
          onNewSession: cleanup => { abandonFreshSession = cleanup },
        }).catch(rejectReplacement)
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
        const replacement = sessions?.get(actualNewSid)
        assertSession(replacement?.header, actualNewSid, { allowSeeded: forked })
        const directory = replacement.header.cwd
        await verifySessionDirectory(latestState, directory, latestBot.private === true ? latestBot.id : undefined)
        if (sessions?.get(actualNewSid) !== replacement || replacement.header.cwd !== directory) {
          throw new BotError('stale', 'The new foreground session directory changed.')
        }
        if (actualNewSid === oldSid || ownerOf?.(actualNewSid)) {
          throw new BotError('conflict', 'The new foreground session already has an owner.')
        }
        const rejection = checkWorkspaceBinding?.()
        if (rejection) await rejection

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

        // A failed commit can leave a durable ownership record for the replacement.
        abandonFreshSession = undefined
        await commitState({
          ...latestState,
          bots: { ...latestState.bots, [latestBot.id]: updatedBot },
          operations: nextOperations,
          completedMoveOps: nextCompletedOps,
        }, { sessionId: actualNewSid })
        return updatedBot
      }).catch(rejectReplacement)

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

  return {
    shouldSpawnPeerTask,
    isPendingSessionBind,
    reserveHandoffTask,
    currentSessionBind,
    recoverPendingSessionBind,
    spawnBotHandoffTask,
    markStrippedEmptySession,
    findPeerWorkOnSession,
    mustIsolateHiddenWork,
    moveForegroundToBackground,
  }
}
