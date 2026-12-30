import { randomUUID } from 'node:crypto'
import { foregroundAddress, isActiveTask, pushThreadPart, resolveLogicalSession, taskAddress } from '../vendor/threads.js'
import { checkDirectoryOverlap, cleanWorkDir, realBeyond, within } from './folders.js'
import { TERMINAL_WORK_STATUSES } from './index-snapshot.js'
import { deliver, flushNativeSession, hasPendingNativeInput, provisionSession, resolveWorkspace, workspaceDirectoryOf, WorkspaceProvisionInvalidated } from './sessions.js'
import { BotError, findBot, hash, parseInput } from './state.js'

/** Look up a Bot task by ID or throw a structured not-found error. */
export function findTask(bot, taskId) {
  const task = bot.tasks.find(entry => entry.id === taskId)
  if (!task) throw new BotError('not-found', 'Bot task not found.')
  return task
}

/** Verify current session against both Bot state ownership and coordination logical address map. */
export function currentSession(state, bot, logicalAddress, expectedSessionId) {
  const ownerSessionId = logicalAddress === foregroundAddress(bot.id) ? bot.sessionId
    : bot.tasks.find(item => taskAddress(item.id) === logicalAddress)?.sessionId
  if (!ownerSessionId) throw new BotError('not-found', 'Bot conversation not found.')
  const sessionId = resolveLogicalSession(state, logicalAddress)
  if (!sessionId || sessionId !== ownerSessionId || sessionId !== expectedSessionId) {
    throw new BotError('stale', 'The Bot conversation has closed or moved to a different session.')
  }
  return sessionId
}

/** Build the stable public receipt payload for a completed runtime operation. */
export function receipt(operation) {
  const { action, botId, taskId, sessionId } = operation
  if (action === 'createBot') return { botId, sessionId }
  if (action === 'createTask') return { botId, taskId, sessionId }
  if (action === 'finishTask' && operation.outcome && operation.outcome !== 'done') {
    throw new BotError('stale', 'The Bot task already reached a different terminal state.')
  }
  return { sessionId }
}

/** Mint a prefixed random UUID identifier for runtime entities and sessions. */
export function mint(kind) {
  return `${kind}-${randomUUID()}`
}

/** Return whether a createBot payload includes v2 Bot configuration fields handled by roster. */
export function hasV2CreateFields(input) {
  return input.role !== undefined
    || input.instructions !== undefined
    || input.color !== undefined
    || input.avatar !== undefined
    || input.model !== undefined
    || input.effort !== undefined
    || input.agentPreset !== undefined
    || input.permission !== undefined
    || input.workDir !== undefined
    || input.extraDirs !== undefined
    || input.skillDirs !== undefined
    || input.envProfileId !== undefined
    || input.sectionId !== undefined
    || input.section !== undefined
    || input.main !== undefined
    || input.brief !== undefined
    || input.pickModel !== undefined
    || input.private !== undefined
    || input.createdBy !== undefined
    || input.templateId !== undefined
    || input.firstRun !== undefined
    || input.readOnlyStart !== undefined
}

/** Reject part switch or task close operations while a native agent still has active or queued work. */
export function requireIdle(agent, pending = false) {
  if (pending || agent?.status === 'running' || agent?.inbox.nextTurn.length || agent?.inbox.nextStep.length) {
    throw new BotError('busy', 'Wait for the current task session to settle.')
  }
}

/** Encapsulate serialized runtime actions, session provisioning, close guards, and idempotent receipts. */
export function createRuntimeActions(ctx, {
  options,
  getState,
  getOwned,
  isClosing,
  isQuarantined,
  getTeamDir,
  getDataRoots,
  save,
  commitDirect,
  serialize,
  inputBlocked,
  services,
}) {
  const closingParts = new Map()
  const completedReceipts = new Map()
  const runnerSignal = new AbortController().signal

  async function verifyDirectoryOverlap(dir, { isPrivate, teamDir, excludeBotId }) {
    const state = getState()
    await checkDirectoryOverlap({
      dir,
      isPrivate,
      teamDir,
      bots: state.bots,
      rooms: state.rooms,
      privateArchives: state.privateArchives,
      ...(excludeBotId !== undefined ? { excludeBotId } : {}),
      resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
    })
  }

  async function saveClosingPart(key, operation, bot, closedSessionId, signal, checkWorkspaceBinding) {
    let agent = ctx.agents.get(closedSessionId)
    requireIdle(agent)
    closingParts.set(closedSessionId, operation.action)
    try {
      if (!agent) {
        const pending = await hasPendingNativeInput(ctx, closedSessionId, signal, { allowSeeded: true })
        agent = ctx.agents.get(closedSessionId)
        requireIdle(agent, pending)
      }
      const session = ctx.sessions.get(closedSessionId)
      if (session !== agent?.session) {
        throw new BotError('busy', 'Wait for the native task session to settle.')
      }
      if (session) {
        await flushNativeSession(ctx, session)
        if (ctx.sessions.get(closedSessionId) !== session || ctx.agents.get(closedSessionId) !== agent) {
          throw new BotError('busy', 'The native task session changed while saving.')
        }
        requireIdle(agent)
      }
      signal?.throwIfAborted()
      const rejection = checkWorkspaceBinding?.()
      if (rejection) await rejection
      await save(key, operation, { ...getState().bots, [bot.id]: bot })
    } finally {
      closingParts.delete(closedSessionId)
    }
  }

  async function post(key, operation, text) {
    const recover = operation.stage === 'dispatching'
    if (!recover) {
      operation = { ...operation, stage: 'dispatching' }
      await save(key, operation)
    }
    await deliver(ctx, {
      sessionId: operation.sessionId, requestId: `omnimux-bot:${key}`, text, recover, allowSeeded: true,
      timeoutMs: options.deliveryTimeoutMs,
    })
    const complete = { ...operation, stage: 'complete' }
    await save(key, complete)
    return receipt(complete)
  }

  async function provision(input, key, operation, fingerprint, signal) {
    const { roster, runtimeConfig, privacy } = services
    const initialState = getState()
    const bot = input.action === 'createBot' ? undefined : findBot(initialState, input.botId)
    const workspaceId = bot?.private === true ? undefined : (bot?.workspaceId ?? input.workspaceId)
    const task = input.action === 'nextPart' ? findTask(bot, input.taskId) : undefined
    let explicitCwd = typeof input.workDir === 'string' && input.workDir.trim() !== ''
      ? input.workDir.trim()
      : (task?.workDir ?? bot?.workDir)
    let taskExplicitWorkDir
    if (task) {
      currentSession(initialState, bot, taskAddress(task.id), input.expectedSessionId)
      if (inputBlocked(task.sessionId)) throw new BotError('busy', 'Wait for the current task session to settle.')
      const live = ctx.agents.get(task.sessionId)
      const pending = !live && await hasPendingNativeInput(ctx, task.sessionId, operation ? runnerSignal : signal, { allowSeeded: true })
      requireIdle(live ?? ctx.agents.get(task.sessionId), pending)
    }

    if (input.action === 'createBot' && hasV2CreateFields(input)) {
      const created = await roster.createBot(input, {
        actor: 'user',
        operation: { key, fingerprint },
      })
      const out = { botId: created.id, sessionId: created.sessionId }
      completedReceipts.set(key, { fingerprint, botId: created.id, result: out })
      return out
    }

    if (input.action === 'createTask' && (!operation || operation.stage === 'provisioning')) {
      const teamDir = getTeamDir()
      const dataRoots = getDataRoots()
      if (bot?.private === true) {
        if (!bot.workDir) {
          throw new BotError('forbidden', 'Private Bots require a dedicated working folder.')
        }
        const canonicalBotDir = await realBeyond(bot.workDir)
        if (typeof input.workDir === 'string' && input.workDir.trim() !== '') {
          const cleaned = await cleanWorkDir(input.workDir, { teamDir, dataRoots, requireExists: false })
          const candidate = cleaned ?? (teamDir ? await realBeyond(teamDir) : await realBeyond(input.workDir.trim()))
          if (!within(candidate, canonicalBotDir)) {
            throw new BotError('forbidden', `${bot.name} is a private Bot and its tasks must stay inside ${bot.workDir}.`)
          }
          await verifyDirectoryOverlap(candidate, { isPrivate: true, teamDir, excludeBotId: bot.id })
          explicitCwd = candidate
          taskExplicitWorkDir = candidate
        } else {
          explicitCwd = canonicalBotDir
        }
      } else if (typeof input.workDir === 'string' && input.workDir.trim() !== '') {
        const cleaned = await cleanWorkDir(input.workDir, { teamDir, dataRoots, requireExists: false })
        if (cleaned) {
          await verifyDirectoryOverlap(cleaned, { isPrivate: false, teamDir, excludeBotId: bot.id })
        }
        explicitCwd = cleaned ?? teamDir
        if (explicitCwd) taskExplicitWorkDir = explicitCwd
      }
    }

    if (!operation) {
      let resolvedWs
      if (workspaceId !== undefined || !explicitCwd) {
        resolvedWs = await resolveWorkspace(ctx, workspaceId)
      }
      if (input.action === 'createBot') {
        const candidateDir = explicitCwd ?? resolvedWs?.directory
        if (candidateDir) {
          await verifyDirectoryOverlap(candidateDir, { isPrivate: false, teamDir: getTeamDir() })
        }
      }
      signal?.throwIfAborted()
      const botId = bot?.id ?? mint('bot')
      const taskId = input.action === 'createTask' ? mint('task') : task?.id
      operation = {
        action: input.action, fingerprint, stage: 'provisioning', sessionId: mint('session-bot'), botId,
        directoryFingerprint: hash(explicitCwd ?? resolvedWs.directory),
        logicalAddress: taskId === undefined ? foregroundAddress(botId) : taskAddress(taskId),
        ...(taskId === undefined ? {} : { taskId }),
      }
      await save(key, operation)
    }
    const { sessionId, botId, taskId, logicalAddress } = operation
    if (operation.stage === 'provisioning') {
      const { directoryFingerprint, ...receiptFields } = operation
      const title = input.name ?? input.title ?? task.title
      let checkWorkspaceBinding
      try {
        checkWorkspaceBinding = await provisionSession(ctx, {
          getState,
          privateBotId: bot?.private === true ? bot.id : undefined,
          sessionId,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(explicitCwd !== undefined ? { cwd: explicitCwd } : {}),
          reservation: { directoryFingerprint },
          title,
        }, runnerSignal)
        const rejection = checkWorkspaceBinding()
        if (rejection) await rejection
      } catch (cause) {
        if (cause?.code === 'conflict' || cause instanceof WorkspaceProvisionInvalidated) {
          await save(key, { ...receiptFields, stage: 'invalidated' })
        }
        throw cause
      }
      const nextBot = bot ? structuredClone(bot) : {
        id: botId, name: input.name, workspaceId, sessionId, segments: [], tasks: [],
      }
      if (input.action === 'createTask') {
        nextBot.tasks.push({
          id: taskId,
          title: input.title,
          sessionId,
          segments: [],
          status: 'waiting_work',
          ...(taskExplicitWorkDir !== undefined ? { workDir: taskExplicitWorkDir } : {}),
        })
      }
      operation = { ...receiptFields, stage: input.brief === undefined ? 'complete' : 'ready' }
      if (task) {
        const segment = { sessionId: task.sessionId, endedAt: Date.now() }
        if (!pushThreadPart(nextBot, task.sessionId, sessionId, segment)) {
          throw new BotError('stale', 'The task session could not be replaced.')
        }
        try {
          await saveClosingPart(key, operation, nextBot, task.sessionId, runnerSignal, checkWorkspaceBinding)
        } catch (cause) {
          if (cause instanceof WorkspaceProvisionInvalidated) await save(key, { ...operation, stage: 'invalidated' })
          throw cause
        }
      } else {
        const currentState = getState()
        const extraState = input.action === 'createBot'
          ? { mainBotIds: (currentState.mainBotIds ?? []).length === 0 ? [botId] : [...currentState.mainBotIds] }
          : {}
        await save(key, operation, { ...currentState.bots, [botId]: nextBot }, extraState)
      }
      if (nextBot.private === true || nextBot.permission) {
        await runtimeConfig.applyPermission(nextBot, sessionId)
          .catch(err => ctx.logger?.warn?.('omnimux-bots: applyPermission on provision failed', err))
        if (nextBot.private === true) {
          await privacy.enforceNonNeverPolicy(sessionId)
            .catch(err => ctx.logger?.warn?.('omnimux-bots: enforceNonNeverPolicy on provision failed', err))
        }
      }
    }
    if (operation.stage === 'complete') return receipt(operation)
    if (operation.stage === 'ready') {
      const latestState = getState()
      currentSession(latestState, findBot(latestState, botId), logicalAddress, sessionId)
      if (findBot(latestState, botId)?.private === true) {
        await privacy.enforceNonNeverPolicy(sessionId)
          .catch(err => ctx.logger?.warn?.('omnimux-bots: enforceNonNeverPolicy before brief failed', err))
      }
    }
    return post(key, operation, input.brief)
  }

  function inspectTaskCloseBlockers(bot, task) {
    const { scheduler, approvals } = services
    const workId = task.workId ?? task.exchangeId ?? taskAddress(task.id)
    const hasDb = Boolean(scheduler?.coordDb && !scheduler.coordDb.isClosed?.())
    const openCalls = hasDb
      ? scheduler.coordDb.listCalls({ parentWorkId: workId, status: 'open', limit: 200 })
          .filter(call => {
            const child = scheduler.coordDb.getWork(call.childWorkId)
            return !child || !TERMINAL_WORK_STATUSES.has(child.status)
          })
          .map(call => ({
            callId: call.callId,
            childWorkId: call.childWorkId,
            targetBotId: call.calleeBotId,
            summary: call.title ?? call.goal ?? call.childWorkId,
          }))
      : []
    const openWaits = hasDb
      ? scheduler.coordDb.listWaits({ workId, status: 'open', limit: 200 })
          .filter(w => w.required !== false)
          .map(w => ({
            waitId: w.waitId,
            kind: w.kind,
            targetId: w.targetId,
            targetWorkId: w.targetWorkId,
          }))
      : []
    const pendingApprovals = (approvals.approvalsView?.() ?? [])
      .filter(a => a.taskId === task.id || a.sessionId === task.sessionId)
      .map(a => ({
        id: a.id,
        toolName: a.toolName,
        summary: a.summary,
      }))
    const activeChildTasks = (bot.tasks ?? [])
      .filter(entry => entry.id !== task.id && entry.parentWorkId === workId && isActiveTask(entry))
      .map(entry => ({
        id: entry.id,
        title: entry.title,
        status: entry.status,
      }))
    const blocked = openCalls.length > 0 || openWaits.length > 0 || pendingApprovals.length > 0 || activeChildTasks.length > 0
    return { blocked, openCalls, openWaits, pendingApprovals, activeChildTasks }
  }

  async function completeFinishTask(key, operation) {
    const { scheduler, approvals, handoffs, botTasks } = services
    if (scheduler.isReadOnly()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    let bot = findBot(getState(), operation.botId)
    let task = findTask(bot, operation.taskId)
    if (task.sessionId !== operation.sessionId) throw new BotError('stale', 'The Bot conversation has moved to a different session.')

    // Preserve a terminal result already committed by coordination. The ready
    // operation fences the session and lets recovery complete the other store.
    const workId = task.workId ?? task.exchangeId ?? taskAddress(task.id)
    if (operation.force === true) {
      approvals.cancelApprovalsForSession(operation.sessionId)
      const hasDb = Boolean(scheduler?.coordDb && !scheduler.coordDb.isClosed?.())
      if (hasDb) {
        const openCalls = scheduler.coordDb.listCalls({ parentWorkId: workId, status: 'open', limit: 200 })
        for (const call of openCalls) {
          const snap = handoffs.cancelWork(call.childWorkId, {
            reason: 'Parent task force-finished',
            by: 'user',
            cascadeChildren: true,
            cancelCause: 'force_finish',
          })
          if (!snap) continue
          await scheduler.abortWorkExecution(call.childWorkId, {
            reason: 'Parent task force-finished',
            by: 'user',
            cascadeChildren: false,
          }).catch(() => {})
          for (const childId of snap?.stoppedChildren ?? []) {
            await scheduler.abortWorkExecution(childId, {
              reason: 'Parent task force-finished',
              by: 'user',
              cascadeChildren: false,
            }).catch(() => {})
          }
        }
      }
      const childTasks = (bot.tasks ?? []).filter(entry => entry.id !== task.id && entry.parentWorkId === workId && isActiveTask(entry))
      for (const childTask of childTasks) {
        await botTasks.stopTask(bot.id, childTask.id, 'Parent task force-finished', {
          stateLockHeld: true,
          cascadeChildren: true,
          cancelCause: 'force_finish',
        }).catch(() => {})
      }
      bot = findBot(getState(), operation.botId)
      task = findTask(bot, operation.taskId)
    }

    const dbWork = scheduler.coordDb.getWork(workId)
    let outcome = isActiveTask(task) ? 'done' : task.status
    if (dbWork) {
      if (TERMINAL_WORK_STATUSES.has(dbWork.status)) {
        outcome = dbWork.status
      } else {
        const settled = scheduler.coordDb.settleWork({ workId, outcome, force: true, summary: task.summary ?? outcome })
        outcome = settled.work.status
      }
    }
    const tasks = bot.tasks.map(entry => entry === task
      ? { ...entry, status: outcome, ...(operation.force === true ? { cancelCause: 'force_finish' } : {}) }
      : entry)
    const complete = { ...operation, stage: 'complete', outcome }
    await save(key, complete, { ...getState().bots, [bot.id]: { ...bot, tasks } })
    if (dbWork) void scheduler.kickScheduler().catch(() => {})
    return complete
  }

  async function recoverFinishTask(key, operation) {
    const { scheduler } = services
    if (operation.stage === 'ready') return completeFinishTask(key, operation)
    if (operation.outcome !== undefined || scheduler.isReadOnly()) return operation

    // Older versions could record a successful finish while the coordination
    // write failed. Only repair a receipt still bound to the original task part.
    const task = getState().bots[operation.botId]?.tasks.find(entry => entry.id === operation.taskId)
    if (task?.sessionId !== operation.sessionId) return operation
    const work = scheduler.coordDb.getWork(task.workId ?? task.exchangeId ?? taskAddress(task.id))
    if (work && work.status !== task.status && (task.status === 'done' || TERMINAL_WORK_STATUSES.has(work.status))) {
      return completeFinishTask(key, operation)
    }
    return operation
  }

  async function finishTask(input, key, fingerprint, operation, signal) {
    const { scheduler, approvals } = services
    if (operation?.stage === 'ready') return receipt(await completeFinishTask(key, operation))
    if (scheduler.isReadOnly()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    let state = getState()
    let bot = findBot(state, input.botId)
    let task = findTask(bot, input.taskId)
    let sessionId = currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
    if (getOwned().get(sessionId)?.pendingFinish) throw new BotError('busy', 'The Bot task is finishing.')
    const blockers = inspectTaskCloseBlockers(bot, task)
    if (blockers.blocked && input.force !== true) {
      throw new BotError('busy', 'Task cannot be finished while delegated work, waits, or approvals remain open.', {
        details: { kind: 'close_guard', ...blockers },
      })
    }
    let forceClosingSid
    if (input.force === true) {
      forceClosingSid = sessionId
      closingParts.set(forceClosingSid, input.action)
      try {
        approvals.cancelApprovalsForSession(sessionId)
        const jobsSvc = ctx.get?.('jobs')
        if (typeof jobsSvc?.list === 'function' && typeof jobsSvc?.kill === 'function') {
          for (const job of jobsSvc.list(sessionId) ?? []) {
            try { jobsSvc.kill(job.id, sessionId, 'Parent task force-finished') } catch {}
          }
        }
        let liveAgent = ctx.agents.get(sessionId)
        if (!liveAgent && typeof ctx.sessionController?.resolveAgent === 'function') {
          const pending = await hasPendingNativeInput(ctx, sessionId, signal, { allowSeeded: true }).catch(() => false)
          if (pending) {
            liveAgent = (await ctx.sessionController.resolveAgent(sessionId, signal).catch(() => undefined))?.agent
          }
        }
        if (typeof liveAgent?.cancel === 'function'
          && (liveAgent.status === 'running' || liveAgent.inbox?.nextTurn?.length || liveAgent.inbox?.nextStep?.length)) {
          await liveAgent.cancel({ kind: 'hook', reason: 'omnimux-bots/task-force-finished' }, { keepInbox: false })
          await liveAgent.whenIdle?.().catch(() => {})
        } else if (!liveAgent && await hasPendingNativeInput(ctx, sessionId, signal, { allowSeeded: true }).catch(() => false)) {
          await ctx.sessionController?.cancel?.({ sessionId }).catch(() => {})
        }
        state = getState()
        bot = findBot(state, input.botId)
        task = findTask(bot, input.taskId)
        sessionId = currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
      } catch (err) {
        closingParts.delete(forceClosingSid)
        throw err
      }
    }
    operation = {
      action: input.action, fingerprint, stage: 'ready', botId: bot.id, taskId: task.id,
      logicalAddress: taskAddress(task.id), sessionId,
      ...(input.force ? { force: true } : {}),
    }
    try {
      signal?.throwIfAborted()
      await saveClosingPart(key, operation, bot, sessionId, signal)
    } finally {
      if (forceClosingSid !== undefined) closingParts.delete(forceClosingSid)
    }
    return receipt(await completeFinishTask(key, operation))
  }

  function send(input, key, fingerprint, operation, signal) {
    if (!operation || operation.stage === 'ready') {
      const state = getState()
      const bot = findBot(state, input.botId)
      const sessionId = currentSession(state, bot, input.logicalAddress, input.expectedSessionId)
      if (inputBlocked(sessionId)) throw new BotError('busy', 'Wait for the current task session to settle.')
      operation ??= {
        action: input.action, fingerprint, stage: 'ready', botId: bot.id,
        logicalAddress: input.logicalAddress, sessionId,
      }
      signal?.throwIfAborted()
    }
    return post(key, operation, input.text)
  }

  async function execute(input, signal, sourceAgent) {
    const { roster, privacy } = services
    if (isClosing() || isQuarantined()) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
    signal?.throwIfAborted()
    if (input.requestId.startsWith('tool:') !== Boolean(sourceAgent)) {
      throw new BotError('invalid', 'Invalid Bot request identity.')
    }
    const owned = getOwned()
    if (sourceAgent) {
      const owner = owned.get(sourceAgent.id)
      if (!owner?.foreground || owner.bot.id !== input.botId || ctx.agents.get(sourceAgent.id) !== sourceAgent) {
        throw new BotError('stale', 'The Bot foreground session is no longer current.')
      }
    }
    const key = hash(input.requestId)
    const fingerprint = hash(JSON.stringify(input))
    const priorReceipt = completedReceipts.get(key)
    if (priorReceipt) {
      if (priorReceipt.fingerprint !== fingerprint) {
        throw new BotError('conflict', 'This request identity was already used for different Bot work.')
      }
      return structuredClone(priorReceipt.result)
    }
    const prior = getState().operations[key]
    if (prior && prior.fingerprint !== fingerprint) {
      throw new BotError('conflict', 'This request identity was already used for different Bot work.')
    }
    if (prior?.stage === 'complete') {
      return receipt(prior.action === 'finishTask' ? await recoverFinishTask(key, prior) : prior)
    }
    if (prior?.stage === 'invalidated') throw new BotError('conflict', 'The reserved Bot session could not be verified.')
    const actor = sourceAgent ? owned.get(sourceAgent.id)?.bot?.id : 'user'

    switch (input.action) {
      case 'createBot':
      case 'createTask':
      case 'nextPart':
        return provision(input, key, prior, fingerprint, signal)
      case 'finishTask':
        return finishTask(input, key, fingerprint, prior, signal)
      case 'send':
        return send(input, key, fingerprint, prior, signal)
      case 'updateBot': {
        const updated = await roster.updateBot(input, { actor })
        const out = { bot: structuredClone(updated) }
        completedReceipts.set(key, { fingerprint, botId: updated.id, result: out })
        return out
      }
      case 'deleteBot': {
        const out = await roster.deleteBot(input.botId)
        completedReceipts.set(key, { fingerprint, result: out })
        return out
      }
      case 'setMain': {
        const mainBotIds = await roster.setMain(input.botId, input.main, { primary: input.primary, replace: input.replace })
        const out = { mainBotIds }
        completedReceipts.set(key, { fingerprint, botId: input.botId, result: out })
        return out
      }
      case 'stopBot': {
        const out = await roster.stopBot(input.botId, {
          taskId: input.taskId,
          reason: input.reason,
          actorId: actor,
        })
        completedReceipts.set(key, { fingerprint, botId: out.botId, result: out })
        return out
      }
      case 'retryKickoff': {
        if (sourceAgent) {
          throw new BotError('forbidden', 'Only the user can retry Bot startup kickoff.')
        }
        const updated = await roster.retryKickoff(input.botId, { requestId: input.requestId })
        const out = { bot: structuredClone(updated) }
        completedReceipts.set(key, { fingerprint, botId: updated.id, result: out })
        return out
      }
      case 'saveSection': {
        const sec = await roster.saveSection(input)
        const out = { section: structuredClone(sec) }
        completedReceipts.set(key, { fingerprint, result: out })
        return out
      }
      case 'deleteSection': {
        const out = await roster.deleteSection(input.id)
        completedReceipts.set(key, { fingerprint, result: out })
        return out
      }
      case 'reorderSections': {
        const sections = await roster.reorderSections(input.ids)
        const out = { sections: structuredClone(sections) }
        completedReceipts.set(key, { fingerprint, result: out })
        return out
      }
      case 'setFlags': {
        const updated = await roster.setFlags(input.botId, input)
        const out = { bot: structuredClone(updated) }
        completedReceipts.set(key, { fingerprint, botId: updated.id, result: out })
        return out
      }
      case 'releasePrivateArchive': {
        if (sourceAgent) {
          throw new BotError('forbidden', 'Only the user can release a protected private archive.')
        }
        const out = await privacy.releaseArchive(input.archiveId, {
          confirmed: input.confirmed === true,
          mutator: async (fn) => {
            const draft = structuredClone(getState())
            const res = await fn(draft)
            if (res?.__skipSave) return res.value
            await commitDirect(draft)
            return res
          },
        })
        completedReceipts.set(key, { fingerprint, result: out })
        return out
      }
    }
  }

  async function run(input, signal, sourceAgent) {
    const parsed = parseInput(input)
    const queued = serialize(() => execute(parsed, signal, sourceAgent))
    try {
      return await queued
    } catch (cause) {
      if (cause instanceof BotError || (signal?.aborted && cause === signal.reason)) throw cause
      throw new BotError('unavailable', 'The Bot session operation failed.', { cause })
    } finally {
      if (parsed.action === 'stopBot' || parsed.action === 'deleteBot' || (parsed.action === 'finishTask' && parsed.force)) {
        await services.botTasks?.flushSettled?.()
      }
    }
  }

  return {
    run,
    recoverFinishTask,
    inspectTaskCloseBlockers,
    isClosingPart: id => closingParts.has(id),
    closingPartAction: id => closingParts.get(id),
    forgetBotReceipts(botId) {
      for (const [k, entry] of completedReceipts) {
        if (entry?.botId === botId) completedReceipts.delete(k)
      }
    },
  }
}
