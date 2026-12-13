import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { MEMORY_LIMITS } from '../vendor/memory-entries.js'
import { foregroundAddress, isActiveTask, pushThreadPart, resolveLogicalSession, taskAddress } from '../vendor/threads.js'
import { mountBotAgentScopes } from './agent-scopes.js'
import { createApprovalsService } from './approvals.js'
import { createBotTasksService } from './bot-tasks.js'
import { createChatIndexService } from './chat-index.js'
import { createContextRuntime } from './context-runtime.js'
import { createCrossBoundaryGuard } from './cross-boundary-guard.js'
import { BOTS_SOURCE_KIND, deliverPrompt, readSessionEvidence, textOf } from './delivery.js'
import { installExtraFolders } from './extra-folders.js'
import { checkDirectoryOverlap, cleanWorkDir, dshHomeOf, realBeyond, within } from './folders.js'
import { createGroupGoalsService } from './group-goals.js'
import { createGroupTasksService } from './group-tasks.js'
import { createGroupsService } from './groups.js'
import { createHandoffsService } from './handoffs.js'
import { createLedgerService } from './ledger.js'
import { installLocalAgents } from './local-agents/index.js'
import { install as installMemory } from './memory.js'
import { historyEntry, install as installParts } from './parts.js'
import { createPrivacyService } from './privacy.js'
import { mountBotPrompts } from './prompt.js'
import { createReadOwnChatService } from './read-own-chat.js'
import { createRoomRelayService } from './room-relay.js'
import { createRoomReportsService } from './room-reports.js'
import { createRosterService } from './roster.js'
import { createRuntimeConfig } from './runtime-config.js'
import { createScheduler } from './scheduler.js'
import { createSideChatFailureAlerter, pruneTimestampMap } from './side-chat-failure-alert.js'
import { deliver, flushNativeSession, hasPendingNativeInput, provisionSession, resolveWorkspace } from './sessions.js'
import { BotError, botDomain, findBot, hash, indexSessions, migrateStateV1ToV2, parseInput } from './state.js'
import { mountBotTeamTools } from './tools.js'

const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])

function findTask(bot, taskId) {
  const task = bot.tasks.find(entry => entry.id === taskId)
  if (!task) throw new BotError('not-found', 'Bot task not found.')
  return task
}

function currentSession(state, bot, logicalAddress, expectedSessionId) {
  const ownerSessionId = logicalAddress === foregroundAddress(bot.id) ? bot.sessionId
    : bot.tasks.find(item => taskAddress(item.id) === logicalAddress)?.sessionId
  if (!ownerSessionId) throw new BotError('not-found', 'Bot conversation not found.')
  const sessionId = resolveLogicalSession(state, logicalAddress)
  if (!sessionId || sessionId !== ownerSessionId || sessionId !== expectedSessionId) {
    throw new BotError('stale', 'The Bot conversation has closed or moved to a different session.')
  }
  return sessionId
}

function receipt(operation) {
  const { action, botId, taskId, sessionId } = operation
  if (action === 'createBot') return { botId, sessionId }
  if (action === 'createTask') return { botId, taskId, sessionId }
  if (action === 'finishTask' && operation.outcome && operation.outcome !== 'done') {
    throw new BotError('stale', 'The Bot task already reached a different terminal state.')
  }
  return { sessionId }
}

function mint(kind) {
  return `${kind}-${randomUUID()}`
}

export async function createBotRuntime(ctx, options = {}) {
  const domain = await ctx.storageDomain.open(botDomain)
  try {
    return await mountRuntime(ctx, domain, options)
  } catch (cause) {
    await domain.close()
    throw cause
  }
}

async function mountRuntime(ctx, domain, options = {}) {
  const rawInitial = domain.global.get()
  const wasV1 = !Array.isArray(rawInitial?.mainBotIds)
  let state = migrateStateV1ToV2(rawInitial, {
    resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
  })
  if (wasV1 && Object.keys(state.bots ?? {}).length > 0) {
    await domain.global.set(state).catch(() => {})
  }
  let owned = indexSessions(state)
  let quarantined = false
  let closing = false
  let chain = Promise.resolve()
  let disposal
  const closingParts = new Map()
  const listeners = new Set()
  const runnerSignal = new AbortController().signal

  const getDshHome = () => ctx.get?.('dshHome') ?? dshHomeOf(process.env.DSH_HOME)
  const getTeamDir = () => {
    if (options?.teamDir) return options.teamDir
    const bots = Object.values(state.bots ?? {})
    const mainIds = Array.isArray(state.mainBotIds) ? state.mainBotIds : []
    const orderedBots = [
      ...mainIds.map(id => state.bots?.[id]).filter(Boolean),
      ...bots,
    ]
    for (const bot of orderedBots) {
      if (bot.private === true) continue
      if (bot.workspaceId) {
        const ws = ctx.workspaceRegistry?.get?.(bot.workspaceId)
        if (ws?.path) return ws.path
      }
      if (bot.workDir) return bot.workDir
    }
    const namedDefault = ctx.workspaceRegistry?.get?.('ws-team')
      ?? ctx.workspaceRegistry?.get?.('ws-1')
      ?? ctx.workspaceRegistry?.get?.('default')
    if (namedDefault?.path) return namedDefault.path
    const listed = typeof ctx.workspaceRegistry?.list === 'function'
      ? ctx.workspaceRegistry.list()
      : undefined
    if (Array.isArray(listed) && listed.length > 0) {
      const protectedDirs = [
        ...Object.values(state.bots ?? {}).filter(b => b?.private === true).flatMap(b => [b.workDir, ...(b.extraDirs ?? [])]),
        ...(state.privateArchives ?? []).flatMap(a => [a?.workDir, a?.archivePath, ...(a?.extraDirs ?? [])]),
      ].filter(Boolean)
      const safeListed = listed.filter((w) => {
        if (!w?.path) return false
        return !protectedDirs.some(pd => within(w.path, pd) || within(pd, w.path))
      })
      const preferred = safeListed.find(w => w?.isDefault === true || w?.id === 'ws-team' || w?.id === 'ws-1' || w?.id === 'default')
      return (preferred ?? safeListed.at(-1))?.path
    }
    return undefined
  }
  const getDataRoots = () => [getDshHome()]

  let scheduler
  let handoffs
  let botTasks
  let sideChatFailureAlerter
  let approvals
  let ledger
  let roomReports
  let groupTasks
  let groupGoals
  let groups
  let readOwnChat
  let chatIndex
  let localAgents
  let contextRuntime
  let parts
  let memory

  function eventTimeMs(ev) {
    const raw = ev?.ts ?? ev?.time
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    return Date.parse(String(raw ?? '')) || 0
  }

  function cleanPreviewText(raw) {
    const collapsed = String(raw ?? '')
      .replace(/<[^>]{1,120}>/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
    if (!collapsed || collapsed === '[PASS]' || collapsed === '[Stopped]' || collapsed === '[SILENT]') {
      return ''
    }
    return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed
  }

  function readInMemoryActivity(sessionId) {
    if (!sessionId) return { preview: '', at: 0 }
    const sess = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
    if (!sess) return { preview: '', at: 0 }
    const events = Array.isArray(sess.events) ? sess.events : []
    let preview = ''
    let at = Number(sess.updatedAt ?? sess.lastActivityAt ?? 0) || 0
    for (let idx = events.length - 1; idx >= 0; idx -= 1) {
      const ev = events[idx]
      const ts = eventTimeMs(ev)
      if (ts > at) at = ts
      if (!preview) {
        const entry = historyEntry(ev, false)
        if (entry?.text) {
          const cleaned = cleanPreviewText(entry.text)
          if (cleaned) preview = cleaned
        }
      }
      if (preview && at > 0) break
    }
    return { preview, at }
  }

  function isSessionRunning(sessionId) {
    if (!sessionId) return false
    return ctx.agents?.get?.(sessionId)?.status === 'running'
  }

  function buildBotActivity(bots, { tasks, works, pausedWorks, approvals }) {
    const activity = {}
    for (const bot of bots) {
      let runningTaskCount = isSessionRunning(bot.sessionId) ? 1 : 0
      for (const task of tasks) {
        if (task.botId === bot.id && (task.status === 'running' || isSessionRunning(task.sessionId))) {
          runningTaskCount += 1
        }
      }
      let pendingApprovalCount = 0
      for (const approval of approvals) {
        if (approval.botId === bot.id) pendingApprovalCount += 1
      }
      for (const paused of pausedWorks) {
        if (paused.from === bot.id || paused.to === bot.id) pendingApprovalCount += 1
      }
      let waitingWorkCount = 0
      for (const work of works) {
        if ((work.to === bot.id || work.from === bot.id) && !TERMINAL_WORK_STATUSES.has(work.status)) {
          waitingWorkCount += 1
        }
      }
      let lastMessagePreview = ''
      let lastActivityAt = Number(bot.updatedAt ?? bot.createdAt ?? 0) || 0
      const sessionIds = [bot.sessionId, ...(bot.tasks ?? []).map(t => t.sessionId)]
      for (const sid of sessionIds) {
        const info = readInMemoryActivity(sid)
        if (info.at > lastActivityAt) lastActivityAt = info.at
        if (!lastMessagePreview && info.preview) lastMessagePreview = info.preview
      }
      activity[bot.id] = {
        lastMessagePreview,
        lastActivityAt,
        runningTaskCount,
        pendingApprovalCount,
        waitingWorkCount,
      }
    }
    return activity
  }

  function snapshot() {
    if (quarantined) throw new BotError('unavailable', 'Bot storage must be reopened.')
    const bots = structuredClone(Object.values(state.bots))
    const tasks = botTasks?.tasksView?.() ?? []
    const works = handoffs?.worksView?.() ?? []
    const pausedWorks = handoffs?.pausedWorksView?.() ?? []
    const approvalList = approvals?.approvalsView?.() ?? []
    return {
      revision: state.revision,
      bots,
      mainBotIds: [...(state.mainBotIds ?? [])],
      sections: structuredClone(state.sections ?? []),
      rooms: structuredClone(Object.values(state.rooms ?? {})),
      roomRows: groups?.roomRowsView?.() ?? [],
      relayFailures: roomRelay.view(),
      privateArchives: structuredClone(state.privateArchives ?? []),
      prefs: structuredClone(state.prefs ?? {}),
      ownedSessionIds: [...owned.keys()],
      blockedSessionIds: [...owned].filter(([sessionId, owner]) => owner.blocked || botTasks?.isStopPending(sessionId)).map(([sessionId]) => sessionId),
      readOnly: scheduler?.isReadOnly?.() ?? false,
      tasks,
      works,
      pausedWorks,
      waiting: handoffs?.waitingView?.() ?? {},
      approvals: approvalList,
      botActivity: buildBotActivity(bots, { tasks, works, pausedWorks, approvals: approvalList }),
      localAgents: localAgents?.snapshotView?.() ?? { builtIn: [], custom: [], profiles: [], retiredProfiles: [], dirs: [], refreshedAt: null },
    }
  }

  function notifySubscribers() {
    for (const listener of listeners) {
      try {
        listener(snapshot())
      } catch {
        ctx.logger.warn('A Bot snapshot subscriber failed.')
      }
    }
  }

  function emitBotEvent(event) {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        ctx.logger.warn('A Bot event subscriber failed.')
      }
    }
  }

  async function persistNextState(nextCandidate, { attachSessionId } = {}) {
    if (nextCandidate.relayPending) {
      const entries = Object.entries(nextCandidate.relayPending)
      const current = entries.filter(([, record]) => nextCandidate.rooms?.[record.roomId]?.sessionId === record.sessionId)
      if (current.length === 0) {
        nextCandidate = { ...nextCandidate }
        delete nextCandidate.relayPending
      } else if (current.length !== entries.length) {
        nextCandidate = { ...nextCandidate, relayPending: Object.fromEntries(current) }
      }
    }
    const nextOwned = indexSessions(nextCandidate)
    try {
      await domain.global.set(nextCandidate)
    } catch (cause) {
      if (cause?.code === 'unknown-state') {
        quarantined = true
        owned = new Map([...owned, ...nextOwned])
      }
      throw new BotError('unavailable', 'Bot storage could not commit this change.', { cause })
    }
    state = nextCandidate
    owned = nextOwned
    if (attachSessionId) {
      scopes.attach(ctx.agents.get(attachSessionId))
    }
    notifySubscribers()
  }

  async function save(key, operation, bots = state.bots, extraState = {}) {
    const next = {
      ...state,
      ...extraState,
      revision: state.revision + 1,
      bots,
      operations: { ...state.operations, [key]: operation },
    }
    await persistNextState(next, { attachSessionId: operation.sessionId })
  }

  async function commitDirect(nextState, { sessionId } = {}) {
    const next = {
      ...nextState,
      revision: state.revision + 1,
    }
    await persistNextState(next, { attachSessionId: sessionId })
  }

  const completedReceipts = new Map()
  function serialize(work) {
    const queued = chain.then(() => work())
    chain = queued.then(() => undefined, () => undefined)
    return queued
  }

  function inputBlocked(sessionId) {
    const owner = owned.get(sessionId)
    return closingParts.has(sessionId) || botTasks?.isStopPending(sessionId) === true
      || botTasks?.isPendingSessionBind(sessionId) === true || Boolean(owner && (owner.blocked || quarantined))
  }

  // Register input block guards BEFORE scheduler / tasks / approvals so blocked or
  // quarantined sessions are always fenced first.
  const offInput = ctx.on('internal/dispatch', (mode, name, args) => {
    if (mode !== 'emit' || name !== 'session/event') return
    const [session, event] = args
    if (event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0
      && inputBlocked(session.id) && ctx.sessions.get(session.id) === session) {
      throw new BotError('stale', 'This Bot conversation has closed or moved to a different session.')
    }
  }, { global: true })
  const offStep = ctx.on('agent/pre-step', ({ agent }, next) => {
    return inputBlocked(agent.id) ? Promise.resolve({ kind: 'reject' }) : next()
  }, { prepend: true })
  const roomRelay = createRoomRelayService(ctx, {
    getGroups: () => groups,
    getRoom: id => state.rooms?.[id],
    getPending: () => state.relayPending ?? {},
    setPending: (record, keep, earlier = []) => serialize(async () => {
      if (closing || scheduler?.isReadOnly()) throw new BotError('readonly', 'The group relay is unavailable for writing.')
      if (state.rooms?.[record.roomId]?.sessionId !== record.sessionId || inputBlocked(record.sessionId)) {
        throw new BotError('stale', 'The group conversation has moved.')
      }
      const relayPending = { ...state.relayPending }
      if (keep) {
        // Publish the same-session prefix atomically. An older failed flush
        // must not move behind the first newer intent that reaches storage.
        for (const item of earlier) relayPending[item.id] = item
        relayPending[record.id] = record
      } else delete relayPending[record.id]
      await commitDirect({ ...state, relayPending })
    }),
    inputBlocked,
    writable: () => !closing && scheduler?.isReadOnly() === false,
    onChanged: notifySubscribers,
  })
  const offRoomRelay = ctx.on('agent/pre-step', async ({ agent, step = 1, signal }, next) => {
    const room = agent?.id ? groups?.roomBySessionId?.(agent.id) : undefined
    const decision = await next()
    if (!room || decision?.kind === 'reject' || signal?.aborted) return decision
    if (step === 1 && Array.isArray(decision?.messages)) {
      try {
        await roomRelay.relay(room, agent, decision.messages, signal)
      } catch (error) {
        ctx.logger?.warn?.('omnimux-bots: native group relay needs attention', { code: error?.code })
        return { kind: 'reject' }
      }
    }
    return { ...decision, __roomRelayed: true, kind: 'enter', messages: [] }
  }, { prepend: true })

  // Mount privacy BEFORE approvals and extraFolders so its { prepend: true }
  // tools/pre-execute and tools/execute listeners always run earliest.
  const privacy = createPrivacyService(ctx, {
    getState: () => state,
    updateState: (mutator, opts) => m4Rt.updateState(mutator, opts),
    ownerOf: sessionId => owned.get(sessionId),
    isMain: botId => Array.isArray(state.mainBotIds) && state.mainBotIds.includes(botId),
    getTeamDir,
    getDataRoots,
    resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
    getCoordDb: () => scheduler?.coordDb,
    getWorkForSession: (sid) => {
      const db = scheduler?.coordDb
      const live = scheduler?.liveTurnInfo?.(sid)
      const claim = scheduler?.activeClaims?.get?.(sid)
      const activeWorkId = claim?.workId ?? live?.workId ?? live?.coordWorkId
      if (activeWorkId && db && !db.isClosed?.()) {
        const w = db.getWork?.(activeWorkId)
        if (w && w.status !== 'done' && w.status !== 'failed' && w.status !== 'stopped') return w
      }
      return handoffs?.resolveWorkForSession?.(sid, { ensureForeground: false })
    },
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  // Mount approvals BEFORE extraFolders so extraFolders ({ prepend: true }) prepends ahead
  // of approvals and still auto-approves covered extraDirs escalations first.
  approvals = createApprovalsService(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    getCoordDb: () => scheduler?.coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
    onApprovalEvent: (payload) => {
      emitBotEvent({ type: 'approval', payload })
      if ((payload?.action === 'resolved' || payload?.action === 'cancelled') && payload?.approval?.roomId) {
        void roomReports?.settleRoomReports?.(payload.approval.roomId)?.catch?.(() => {})
      }
    },
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  const extraFolders = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    getTeamDir,
    getDataRoots,
    isLocalSession: (sid, bot) => Boolean(
      localAgents?.isLocalAgentSession?.(sid)
      || (bot?.model && localAgents?.isLocalAgentRoute?.(String(bot.model).split('/')[0])),
    ),
  })

  scheduler = createScheduler(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    botOf: botId => state.bots?.[botId],
    chatOf: botId => state.bots?.[botId]?.sessionId,
    teamDirOf: getTeamDir,
    resolveLogicalSession: addr => resolveLogicalSession({ state, existingCoordDb: () => scheduler?.coordDb }, addr),
    inputBlocked,
    isTaskFinishing: id => closingParts.get(id) === 'finishTask' || owned.get(id)?.pendingFinish === true,
    isQuarantined: () => quarantined,
    waitsForApproval: sid => approvals.waitsForApproval(sid),
    approvalsView: () => approvals.approvalsView(),
    onGroupWorkReady: (work) => {
      if (work?.workId) {
        void groups?.wakeGroupParent?.(work.workId)?.catch?.(() => {})
      }
    },
    answerText: (workId, reply, name) => handoffs?.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs?.keepResultFile(id, text),
    onUnrecoveredWorkFailure: (work) => {
      if (!work?.botId || !work?.sessionId) return
      const bot = state.bots?.[work.botId]
      const task = bot?.tasks?.find(t => t.sessionId === work.sessionId || (t.workId ?? t.exchangeId ?? taskAddress(t.id)) === work.workId)
      const failureId = `${work.workId}:${work.revision}:${work.pauseReason}:${work.activeDeliveryKey ?? work.updatedAt ?? ''}`
      void sideChatFailureAlerter?.alertUnrecoveredFailure({
        botId: work.botId,
        sessionId: work.sessionId,
        taskId: task?.id,
        taskTitle: task?.title ?? work.title,
        workId: work.workId,
        workRef: work.workRef,
        failureKind: work.pauseReason || work.status || 'needs_verification',
        failureId,
        reason: work.pauseDetail?.message || work.pauseDetail?.dispatchError || work.pauseReason || 'Work paused without recovery',
        occurredAt: work.updatedAt ?? Date.now(),
      })
    },
    runningJobsOfSession: sid => botTasks?.runningJobs?.(sid)?.length ?? 0,
    hasActiveLocalCliActivity: sid => localAgents?.localAgentActivity?.(sid),
    getStallNotified: () => state.stallNotified ?? {},
    markStallNotified: (stallKey, ts) => serialize(async () => {
      if (closing || quarantined || scheduler?.isReadOnly?.() === true) return
      if (state.stallNotified?.[stallKey] !== undefined) return
      const nextStallNotified = pruneTimestampMap({ ...(state.stallNotified ?? {}), [stallKey]: ts }, 400)
      await commitDirect({ ...state, stallNotified: nextStallNotified })
    }),
    onSilentWorkStalled: async ({ work, silentMs, stallKey }) => {
      if (closing || quarantined || scheduler?.isReadOnly?.() === true) return
      const bot = state.bots?.[work?.botId]
      if (!bot?.sessionId || bot.sessionId === work.sessionId || owned.get(bot.sessionId)?.blocked) return
      const task = bot.tasks?.find(t => t.sessionId === work.sessionId || (t.workId ?? t.exchangeId ?? taskAddress(t.id)) === work.workId)
      const label = task?.title ?? work.title ?? (work.workRef ? `#${work.workRef}` : work.workId)
      const refSuffix = work.workRef ? ` (#${work.workRef})` : ''
      const minutes = Math.max(1, Math.round(silentMs / 60_000))
      const text = [
        `[Silent check-in | "${label}"${refSuffix} has had no new activity for ${minutes} min]`,
        'It is still running without open approvals or shell jobs. Open the task session if you want to inspect or interrupt it.',
      ].join('\n')
      await deliverPrompt(ctx, {
        sessionId: bot.sessionId,
        canSend: () => !closing && !quarantined && scheduler?.isReadOnly?.() !== true && state.bots?.[bot.id]?.sessionId === bot.sessionId,
        requestId: `silent-checkin:${stallKey}`,
        text,
        mode: 'queue',
        source: {
          kind: BOTS_SOURCE_KIND,
          form: 'relay',
          role: 'silent-checkin',
          botId: bot.id,
          workId: work.workId,
          ...(task?.id !== undefined ? { taskId: task.id } : {}),
        },
      }).catch(err => {
        if (err?.delivered !== true) ctx.logger?.warn?.('omnimux-bots: silent check-in delivery failed', err)
      })
    },
    ...(Number.isFinite(options?.silentCheckMs) ? { silentCheckMs: options.silentCheckMs } : {}),
    ...(Number.isFinite(options?.silentSweepMs) ? { silentSweepMs: options.silentSweepMs } : {}),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  const runtimeConfig = createRuntimeConfig(ctx, {
    getState: () => state,
    isLocalAgentRoute: route => localAgents?.isLocalAgentRoute?.(route) === true,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  const roster = createRosterService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    runtimeConfig,
    extraFolders,
    privacy,
    localAgents: {
      isLocalAgentRoute: route => localAgents?.isLocalAgentRoute?.(route) === true,
      labelFor: route => localAgents?.adapter?.providerInfo?.(route)?.name,
      forgetSession: sessionId => localAgents?.forgetLocalAgentSession?.(sessionId),
    },
    getParts: () => parts,
    getCoordSessionIds: (botId) => {
      if (!scheduler?.coordDb || scheduler.coordDb.isClosed?.() || scheduler.isReadOnly?.()) return []
      return scheduler.coordDb.listWorks({ botId, limit: 1000 })
        .map(w => w?.sessionId)
        .filter(sid => typeof sid === 'string' && sid.length > 0)
    },
    getTeamDir,
    getDataRoots,
    provisionSession,
    // The roster commits creation before sending its optional welcome brief.
    // It has no dispatching receipt to reconcile a timeout against.
    deliverMessage: ({ sessionId, requestId, text }) => deliver(ctx, {
      sessionId, requestId, text, recover: false, timeoutMs: null,
    }),
    stopTask: (botId, taskId, reason, opts) => botTasks.stopTask(botId, taskId, reason, {
      ...opts, stateLockHeld: true, cascadeChildren: true,
    }),
    mintId: mint,
    async onBotStopped(botId, { reason, actorId, foregroundSessionId, bot } = {}) {
      approvals.cancelApprovalsForBot(botId)
      const jobsSvc = ctx.get?.('jobs')
      if (foregroundSessionId && typeof jobsSvc?.list === 'function' && typeof jobsSvc?.kill === 'function') {
        for (const job of jobsSvc.list(foregroundSessionId) ?? []) {
          try { jobsSvc.kill(job.id, foregroundSessionId, reason) } catch {}
        }
      }
      if (scheduler?.coordDb && !scheduler.isReadOnly()) {
        const activeWorks = scheduler.coordDb.listWorks({ botId, activeOnly: true, limit: 200 })
          .filter(w => w.kind !== 'foreground' && w.originKind !== 'request_dedup')
        for (const w of activeWorks) {
          const snap = handoffs.cancelWork(w.workId, { by: actorId, reason, cascadeChildren: true })
          await scheduler.abortWorkExecution(w.workId, { reason, by: actorId, cascadeChildren: true }).catch(() => {})
          for (const childId of snap?.stoppedChildren ?? []) {
            await scheduler.abortWorkExecution(childId, { reason, by: actorId, cascadeChildren: false }).catch(() => {})
          }
        }
      }
      if (actorId && actorId !== 'user' && bot) {
        const actorName = state.bots?.[actorId]?.name ?? 'Main Bot'
        scheduler.dispatchNote(`fg:${bot.id}`, `[Stopped by ${actorName}]\n${reason}`, {
          senderBotId: actorId,
          senderAddress: foregroundAddress(actorId),
          payload: { role: 'stopped' },
        })
      }
    },
    onBotDeleted(deletedBotId, { bot, touchedRoomIds } = {}) {
      for (const [k, entry] of completedReceipts) {
        if (entry?.botId === deletedBotId) completedReceipts.delete(k)
      }
      approvals.cancelApprovalsForBot(deletedBotId)
      botTasks.forgetBotTasks(bot)
      handoffs.forgetBotWork(deletedBotId)
      void groups?.onBotDeleted?.(deletedBotId, touchedRoomIds ?? [])?.catch?.(err => ctx.logger?.warn?.('omnimux-bots: groups.onBotDeleted failed', err))
      const archivePromise = Promise.resolve(memory?.archiveBotMemory?.(deletedBotId, bot))
      if (bot?.private === true) {
        void archivePromise.then(
          async (archiveDest) => {
            if (closing || quarantined) return
            await m4Rt.updateState((draft) => {
              const entry = (draft.privateArchives ?? []).find(item => item?.id === deletedBotId)
              if (!entry) return { __skipSave: true }
              if (typeof archiveDest === 'string' && archiveDest.trim() !== '') {
                entry.archivePath = archiveDest
              }
              delete entry.archiving
            })
          },
          (err) => {
            ctx.logger?.warn?.('omnimux-bots: archiveBotMemory failed for deleted private Bot', err)
            if (closing || quarantined) return
            void m4Rt.updateState((draft) => {
              const entry = (draft.privateArchives ?? []).find(item => item?.id === deletedBotId)
              if (!entry) return { __skipSave: true }
              delete entry.archiving
            }).catch(innerErr => ctx.logger?.warn?.('omnimux-bots: clearing archiving flag failed', innerErr))
          },
        )
      } else {
        void archivePromise.catch(err => ctx.logger?.warn?.('omnimux-bots: archiveBotMemory failed', err))
      }
      parts?.forgetBotParts?.(bot)
    },
    onPrivateEnabled: botId => memory?.migratePrivateJournal?.(botId),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  handoffs = createHandoffsService(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    roster,
    privacy,
    scheduler,
    getBotTasks: () => botTasks,
    getGroups: () => groups,
    resolveLogicalSession: addr => resolveLogicalSession({ state, existingCoordDb: () => scheduler?.coordDb }, addr),
    teamDirOf: getTeamDir,
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  botTasks = createBotTasksService(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    deliveryTimeoutMs: options.deliveryTimeoutMs,
    isUnavailable: () => closing || quarantined,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    runtimeConfig,
    extraFolders,
    scheduler,
    handoffs,
    approvals,
    getTeamDir,
    getDataRoots,
    mintId: mint,
    onSideChatFailureAlert: info => sideChatFailureAlerter?.alertUnrecoveredFailure(info),
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  sideChatFailureAlerter = createSideChatFailureAlerter(ctx, {
    getState: () => state,
    commitState: commitDirect,
    runWithStateLock: serialize,
    botOf: botId => state.bots?.[botId],
    ownerOf: sessionId => owned.get(sessionId),
    isSessionRunning: sid => ctx.agents?.get?.(sid)?.status === 'running',
    readSessionEvidence: (c, sid) => readSessionEvidence(c, sid),
    deliverPrompt,
    isUnavailable: () => closing || quarantined,
    isReadOnly: () => scheduler?.isReadOnly?.() === true,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  ledger = createLedgerService({
    dshHome: getDshHome(),
    isReadOnly: () => scheduler?.isReadOnly?.() === true,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  roomReports = createRoomReportsService({
    getCoordDb: () => scheduler?.coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    ledger,
    approvals,
    botTasks,
    handoffs,
    scheduler,
    hasActiveRoomTurns: roomId => groups?.hasActiveRoomTurns?.(roomId) ?? false,
    hasActiveRoomCalls: (roomId, opts) => groups?.hasActiveRoomCalls?.(roomId, opts) ?? false,
    activeInRoom: (room, botId, ignoreTaskId) => groups?.activeInRoom?.(room, botId, ignoreTaskId) ?? false,
    markGoalIdleOnStartup: roomId => groupGoals?.markGoalIdleOnStartup?.(roomId),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  const resolveBotByRef = (ref) => {
    const trimmed = String(ref ?? '').trim()
    if (!trimmed) return undefined
    if (state.bots?.[trimmed]) return state.bots[trimmed]
    const bots = Object.values(state.bots ?? {})
    const exact = bots.find(b => b.name === trimmed)
    if (exact) return exact
    const folded = trimmed.toLowerCase()
    return bots.find(b => String(b.name ?? '').trim().toLowerCase() === folded)
  }

  groupTasks = createGroupTasksService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    resolveBotRef: resolveBotByRef,
    isMain: botId => roster.isMain(botId),
    isAdminOf: (room, botId) => room?.admin === botId,
    pickRoom: (ref, botId) => {
      const room = groups?.pickRoom?.(ref)
      if (!room) return undefined
      if (botId && botId !== 'user' && !roster.isMain(botId) && !(room.members ?? []).includes(botId)) {
        return undefined
      }
      return room
    },
    emitRoomEvent: payload => emitBotEvent({ type: 'room-event', payload }),
    onStateChanged: () => notifySubscribers(),
  })

  groupGoals = createGroupGoalsService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    resolveBotRef: resolveBotByRef,
    isMain: botId => roster.isMain(botId),
    isAdminOf: (room, botId) => room?.admin === botId,
    pickRoom: (ref, botId) => {
      const room = groups?.pickRoom?.(ref)
      if (!room) return undefined
      if (botId && botId !== 'user' && !roster.isMain(botId) && !(room.members ?? []).includes(botId)) {
        return undefined
      }
      return room
    },
    logRoom: (roomOrId, entry) => {
      if (roomOrId && typeof roomOrId === 'object') {
        return groups?.appendRoomRow?.(roomOrId, {
          from: entry?.from ?? 'system',
          fromName: entry?.fromName ?? entry?.who ?? 'OmniMux Bots',
          route: entry?.route ?? { kind: 'visible' },
          ...entry,
        })
      }
      return groups?.logRoomRow?.(roomOrId, entry)
    },
    emitRoomEvent: payload => emitBotEvent({ type: 'room-event', payload }),
    onStateChanged: () => notifySubscribers(),
    getRoomReports: () => roomReports,
    getGroups: () => groups,
    deliverGoalOutcome: async ({ botId, roomId, text, note } = {}) => {
      const bot = state.bots?.[botId]
      const room = state.rooms?.[roomId]
      if (!bot || !text) return
      const renderedText = `[Group chat "${room?.name ?? roomId}" | ${note ?? 'goal outcome'}]\n${text}`
      if (scheduler?.coordDb && !scheduler.coordDb.isClosed?.() && !scheduler.isReadOnly?.()) {
        const fgWork = handoffs?.ensureForegroundWorkForBot?.(botId)
        if (fgWork) {
          const goalKey = `${room?.goal?.id ?? 'goal'}:${room?.goal?.status ?? 'done'}:${room?.goal?.revision ?? 0}`
          scheduler.coordDb.receiveMessage({
            workId: fgWork.workId,
            kind: 'result',
            dedupKey: `goal-outcome:${roomId}:${goalKey}`,
            senderAddress: `group-goal:${roomId}`,
            senderBotId: botId,
            bodyPreview: text.slice(0, 400),
            payload: {
              role: 'report',
              roomId,
              renderedText,
              source: { kind: BOTS_SOURCE_KIND, role: 'report', roomId },
            },
            wake: true,
          })
          await scheduler.kickScheduler({ botId, workId: fgWork.workId })
          return
        }
      }
      if (bot.sessionId) {
        await deliverPrompt(ctx, {
          sessionId: bot.sessionId,
          requestId: `goal-outcome:${roomId}:${randomUUID()}`,
          text: renderedText,
          mode: 'queue',
          source: { kind: BOTS_SOURCE_KIND, role: 'report', roomId },
        })
      }
    },
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  groups = createGroupsService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    botOf: botId => state.bots?.[botId],
    ownerOf: sessionId => owned.get(sessionId),
    isMain: botId => roster.isMain(botId),
    roster,
    privacy,
    scheduler,
    approvals,
    extraFolders,
    runtimeConfig,
    ledger,
    getTeamDir,
    getDataRoots,
    getGroupTasks: () => groupTasks,
    getGroupGoals: () => groupGoals,
    getRoomReports: () => roomReports,
    emitRoomEvent: payload => emitBotEvent({ type: 'room-event', payload }),
    onStateChanged: () => notifySubscribers(),
    onGroupDeleted: async (room) => {
      roomRelay.forget(room.id)
      await memory?.archiveGroupMemory?.(room)
      parts?.forgetGroupParts?.(room)
    },
    recoveryTimeoutMs: options?.groupRecoveryTimeoutMs,
    jobNoticeMs: options?.groupJobNoticeMs,
    jobTimeoutMs: options?.groupJobTimeoutMs,
    ...(Number.isFinite(options?.groupGraceMs) ? { graceMs: options.groupGraceMs } : {}),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })

  readOwnChat = createReadOwnChatService(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    isMain: botId => roster.isMain(botId),
    getGroups: () => groups,
    getChatIndex: () => chatIndex,
    getParts: () => parts,
    ledger,
  })

  privacy.setCrossBoundaryGuard(createCrossBoundaryGuard(ctx, {
    privacy,
    getState: () => state,
    botOf: botId => state.bots?.[botId],
    resolveBotRef: ref => roster.resolveBotRef(ref),
    pickRoom: ref => groups?.pickRoom?.(ref),
    ownerOf: sessionId => owned.get(sessionId),
    getCoordDb: () => scheduler?.coordDb,
    getTeamDir,
    resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
    getWorkForSession: sid => handoffs?.resolveWorkForSession?.(sid, { ensureForeground: false }),
    getLiveTurnInfo: sid => scheduler?.liveTurnInfo?.(sid),
    resolveWork: ref => handoffs?.resolveWork?.(ref),
    needInputWorksFor: botId => handoffs?.needInputWorksFor?.(botId) ?? [],
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  }))

  const formatWarn = (fmt, ...args) => {
    if (args.length === 0) return ctx.logger?.warn?.(String(fmt))
    let idx = 0
    const formatted = String(fmt).replace(/%[sdj]/g, () => (idx < args.length ? String(args[idx++]) : ''))
    return ctx.logger?.warn?.(formatted, ...args.slice(idx))
  }

  const m4Rt = {
    ctx,
    config: options,
    home: join(getDshHome(), 'omnimux', 'bots'),
    get state() { return state },
    teamTools: [],
    load: async () => {},
    hasLoaded: () => true,
    save: async () => serialize(() => commitDirect(structuredClone(state))),
    updateState: (mutator, { attachSessionId, sessionId } = {}) => serialize(async () => {
      const draft = structuredClone(state)
      const result = await mutator(draft)
      if (result?.__skipSave) return result.value
      await commitDirect(draft, { sessionId: attachSessionId ?? sessionId })
      return result
    }),
    updateMemoryPrefs: async (patch = {}) => {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new BotError('invalid', 'Memory configuration must be an object.')
      }
      if (patch.autoRecall !== undefined && typeof patch.autoRecall !== 'boolean') {
        throw new BotError('invalid', 'autoRecall must be a boolean.')
      }
      let nextLimits
      if (patch.limits !== undefined) {
        if (patch.limits === null || typeof patch.limits !== 'object' || Array.isArray(patch.limits)) {
          throw new BotError('invalid', 'Memory limits must be a plain object.')
        }
        const allowedKeys = new Set(Object.keys(MEMORY_LIMITS))
        nextLimits = {}
        for (const [key, value] of Object.entries(patch.limits)) {
          if (!allowedKeys.has(key)) {
            throw new BotError('invalid', `Unknown memory limit key "${key}".`)
          }
          const maxBound = key === 'topics' ? 500 : key === 'entry' ? 2000 : 1_000_000
          if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maxBound) {
            throw new BotError('invalid', `Memory limit "${key}" must be an integer between 1 and ${maxBound}.`)
          }
          nextLimits[key] = value
        }
      }
      return serialize(async () => {
        const draft = structuredClone(state)
        draft.prefs = {
          ...(draft.prefs ?? {}),
          ...(patch.autoRecall !== undefined ? { memoryAutoRecall: patch.autoRecall } : {}),
          ...(nextLimits !== undefined ? { memoryLimits: { ...(draft.prefs?.memoryLimits ?? {}), ...nextLimits } } : {}),
        }
        await commitDirect(draft)
      })
    },
    readOnly: () => (scheduler?.isReadOnly?.() === true ? 'Another window owns the Bot workspace lock.' : undefined),
    warn: formatWarn,
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    isMain: botId => roster.isMain(botId),
    isPrivate: botId => state.bots?.[botId]?.private === true,
    findBot: ref => resolveBotByRef(ref),
    ownerOf: sessionId => owned.get(sessionId),
    selfOf: sessionId => owned.get(sessionId)?.bot?.id,
    isBlockedSession: sessionId => owned.get(sessionId)?.blocked === true,
    isBotSession: sessionId => {
      const owner = owned.get(sessionId)
      return Boolean(owner && !owner.blocked)
    },
    chatOf: botId => state.bots?.[botId]?.sessionId,
    sessionOfRoom: room => room?.sessionId,
    groupSessionsOf: botId => Object.values(state.rooms ?? {}).map(r => r?.sessions?.[botId]).filter(Boolean),
    workDirOf: ({ botId, roomId } = {}) => {
      if (roomId) {
        const room = state.rooms?.[roomId]
        if (room?.workDir) return room.workDir
      }
      const bot = state.bots?.[botId]
      if (!bot) return undefined
      if (bot.private === true) return bot.workDir
      return bot.workDir ?? (bot.workspaceId ? ctx.workspaceRegistry?.get?.(bot.workspaceId)?.path : undefined)
    },
    createSession: async (title, { dir, bot, room } = {}) => {
      const sessionId = room && !bot
        ? mint('session-room')
        : room
          ? `bot-room-${randomUUID()}`
          : mint('session-bot')
      const explicitDir = typeof dir === 'string' && dir.trim() !== ''
        ? dir.trim()
        : (bot?.workDir ?? room?.workDir ?? (bot?.workspaceId ? undefined : getTeamDir?.()))
      await provisionSession(ctx, {
        sessionId,
        ...(explicitDir ? { cwd: explicitDir } : { workspaceId: bot?.workspaceId }),
        title,
        ...(bot?.agentPreset ? { agentPreset: bot.agentPreset } : {}),
      })
      return sessionId
    },
    configureSession: async (sessionId, { botId, roomId } = {}) => {
      const bot = botId ? state.bots?.[botId] : undefined
      const room = roomId ? state.rooms?.[roomId] : undefined
      if (!sessionId || !bot) return
      if (bot.model && (typeof ctx.sessionController?.selectModel === 'function' || typeof ctx.sessionController?.resolveAgent === 'function')) {
        const pendingSelections = {}
        await runtimeConfig.applyBotModel(structuredClone(bot), {
          sessions: [sessionId],
          sessionModelSelections: pendingSelections,
        }).catch(err => ctx.logger?.warn?.('omnimux-bots: applyBotModel on session switch failed', err))
        if (Object.keys(pendingSelections).length > 0) {
          await m4Rt.updateState((draft) => {
            draft.sessionModelSelections = { ...(draft.sessionModelSelections ?? {}), ...pendingSelections }
          }).catch(err => ctx.logger?.warn?.('omnimux-bots: persisting sessionModelSelections failed', err))
        }
      }
      if (bot.permission || room?.permission || bot.private === true) {
        await runtimeConfig.applyPermission(bot, sessionId, room)
          .catch(err => ctx.logger?.warn?.('omnimux-bots: applyPermission on session switch failed', err))
      }
      if (bot.private !== true) {
        const dirs = extraFolders.extraDirsOfSession(sessionId)
        if (dirs.length > 0) {
          const sessionObj = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session ?? sessionId
          extraFolders.syncWritableRoots(sessionObj, dirs)
        }
      }
    },
    runningJobs: sid => botTasks.runningJobs(sid),
    resolveAgent: async (sid) => {
      const resolved = await ctx.sessionController?.resolveAgent?.(sid)
      return resolved?.agent ?? resolved
    },
    desiredModel: async bot => bot?.model ?? bot?.appliedModel,
    defaultModel: async () => (await runtimeConfig?.listSelectableModels?.({ fresh: false }))?.[0]?.ref,
    llmBridge: () => ctx.get?.('omnimuxBotLlmBridge'),
    existingCoordDb: () => scheduler?.coordDb,
    emitMemoryChanged: payload => emitBotEvent({ type: 'memory-changed', payload }),
    emitLocalAgentsChanged: payload => emitBotEvent({ type: 'local-agents-changed', payload }),
    chatOwners: {
      get: (sid) => {
        const o = owned.get(sid)
        return o && !o.blocked && !o.task && !o.groupMember && !o.relay ? o.bot?.id : undefined
      },
      keys: () => [...owned].filter(([, o]) => o && !o.blocked && !o.task && !o.groupMember && !o.relay).map(([sid]) => sid),
    },
    groupOwners: {
      get: (sid) => {
        const o = owned.get(sid)
        return o?.groupMember && o.room ? { botId: o.bot?.id, roomId: o.room.id } : undefined
      },
      keys: () => [...owned].filter(([, o]) => o?.groupMember && o.room).map(([sid]) => sid),
    },
    roomOwners: {
      has: sid => Boolean(owned.get(sid)?.relay),
      keys: () => [...owned].filter(([, o]) => o?.relay).map(([sid]) => sid),
    },
    taskOwners: {
      get: (sid) => {
        const o = owned.get(sid)
        return o?.task ? { botId: o.bot?.id, taskId: o.task.id, ...(o.task.roomId ? { roomId: o.task.roomId } : {}) } : undefined
      },
      keys: () => [...owned].filter(([, o]) => o?.task).map(([sid]) => sid),
      [Symbol.iterator]: () => [...owned]
        .filter(([, o]) => o?.task)
        .map(([sid, o]) => [sid, { botId: o.bot?.id, taskId: o.task.id, ...(o.task.roomId ? { roomId: o.task.roomId } : {}) }])
        .values(),
    },
    pastOwners: {
      get: (sid) => {
        const o = owned.get(sid)
        return o?.blocked && o.bot ? { botId: o.bot.id, ...(o.room ? { roomId: o.room.id } : {}) } : undefined
      },
    },
    groupLinesAfter: async (roomId, since) => ledger?.after?.(`group-${roomId}`, since) ?? [],
    backfillGroupLog: async () => {},
    roomActive: roomId => groups?.hasActiveRoomTurns?.(roomId) === true || groups?.hasActiveRoomCalls?.(roomId) === true,
  }

  localAgents = installLocalAgents(m4Rt)
  localAgents.applyRoutes()
  Object.assign(m4Rt, {
    isLocalAgentRoute: localAgents.isLocalAgentRoute,
    isLocalAgentSession: localAgents.isLocalAgentSession,
    localAgentOf: localAgents.localAgentOf,
    localAgentSupportsFork: localAgents.localAgentSupportsFork,
    localAgentContext: localAgents.localAgentContext,
    localAgentActivity: localAgents.localAgentActivity,
    localAgentLaunchPreset: localAgents.localAgentLaunchPreset,
    localAgentCapability: localAgents.localAgentCapability,
    localAgentAsk: localAgents.localAgentAsk,
    localAgentCompact: localAgents.localAgentCompact,
    localAgentNote: localAgents.localAgentNote,
    notifyLocalAgentToolsChanged: localAgents.notifyLocalAgentToolsChanged,
    forgetLocalAgentSession: localAgents.forgetLocalAgentSession,
    pruneLocalAgentSessions: localAgents.pruneLocalAgentSessions,
  })

  contextRuntime = createContextRuntime(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sid => owned.get(sid),
    botOf: botId => state.bots?.[botId],
    desiredModel: async bot => bot?.model ?? bot?.appliedModel,
    isLocalAgentRoute: localAgents.isLocalAgentRoute,
    isLocalAgentSession: localAgents.isLocalAgentSession,
    localAgentSupportsFork: localAgents.localAgentSupportsFork,
    localAgentContext: localAgents.localAgentContext,
    localAgentOf: localAgents.localAgentOf,
    sessionTokens: session => parts?.sessionTokens?.(session),
    isReadOnly: () => scheduler?.isReadOnly?.() === true,
    checkRatio: options?.checkRatio,
    checkTokens: options?.checkTokens,
    warn: formatWarn,
  })
  m4Rt.contextRuntime = contextRuntime
  parts = installParts(m4Rt)
  chatIndex = createChatIndexService(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    isBotSession: sid => m4Rt.isBotSession(sid),
    isRetiring: sid => parts?.isSwitchingPart?.(sid) === true,
    ownerOfSession: (sid, opts) => privacy.ownerOfSession(sid, opts),
    partsOf: (botId, roomId) => parts.partsOf(botId, roomId),
    partsOfThread: (botId, sid) => parts.partsOfThread(botId, sid),
    partLines: (sid, signal, opts) => parts.partLines(sid, signal, opts),
    clock: parts.clock,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  m4Rt.eventsBackwards = (...args) => chatIndex.eventsBackwards(...args)
  m4Rt.forgetChatIndexSession = sid => chatIndex.forgetChatIndexSession(sid)
  memory = installMemory(m4Rt)

  const offWorkSettled = scheduler.addWorkSettledListener((settled) => {
    void privacy.onWorkSettled?.(settled)?.catch?.(err => ctx.logger?.warn?.('omnimux-bots: privacy.onWorkSettled failed', err))
    const roomId = settled?.roomId ?? settled?.work?.roomId
    if (roomId) {
      void roomReports.settleRoomReports(roomId).catch(err => ctx.logger?.warn?.('omnimux-bots: settleRoomReports failed', err))
    }
  })

  function requireIdle(agent, pending = false) {
    if (pending || agent?.status === 'running' || agent?.inbox.nextTurn.length || agent?.inbox.nextStep.length) {
      throw new BotError('busy', 'Wait for the current task session to settle.')
    }
  }

  async function saveClosingPart(key, operation, bot, closedSessionId, signal) {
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
      await save(key, operation, { ...state.bots, [bot.id]: bot })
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

  function hasV2CreateFields(input) {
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
      || input.sectionId !== undefined
      || input.section !== undefined
      || input.main !== undefined
      || input.brief !== undefined
      || input.pickModel !== undefined
      || input.private !== undefined
      || input.createdBy !== undefined
  }

  async function provision(input, key, operation, fingerprint, signal) {
    const bot = input.action === 'createBot' ? undefined : findBot(state, input.botId)
    const workspaceId = bot?.private === true ? undefined : (bot?.workspaceId ?? input.workspaceId)
    const task = input.action === 'nextPart' ? findTask(bot, input.taskId) : undefined
    let explicitCwd = typeof input.workDir === 'string' && input.workDir.trim() !== ''
      ? input.workDir.trim()
      : (task?.workDir ?? bot?.workDir)
    let taskExplicitWorkDir
    if (task) {
      currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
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
          await checkDirectoryOverlap({
            dir: candidate,
            isPrivate: true,
            teamDir,
            bots: state.bots,
            rooms: state.rooms,
            privateArchives: state.privateArchives,
            excludeBotId: bot.id,
            resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
          })
          explicitCwd = candidate
          taskExplicitWorkDir = candidate
        } else {
          explicitCwd = canonicalBotDir
        }
      } else if (typeof input.workDir === 'string' && input.workDir.trim() !== '') {
        const cleaned = await cleanWorkDir(input.workDir, { teamDir, dataRoots, requireExists: false })
        if (cleaned) {
          await checkDirectoryOverlap({
            dir: cleaned,
            isPrivate: false,
            teamDir,
            bots: state.bots,
            rooms: state.rooms,
            privateArchives: state.privateArchives,
            excludeBotId: bot.id,
            resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
          })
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
        const candidateDir = explicitCwd ?? resolvedWs?.path
        if (candidateDir) {
          await checkDirectoryOverlap({
            dir: candidateDir,
            isPrivate: false,
            teamDir: getTeamDir(),
            bots: state.bots,
            rooms: state.rooms,
            privateArchives: state.privateArchives,
            resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
          })
        }
      }
      signal?.throwIfAborted()
      const botId = bot?.id ?? mint('bot')
      const taskId = input.action === 'createTask' ? mint('task') : task?.id
      operation = {
        action: input.action, fingerprint, stage: 'provisioning', sessionId: mint('session-bot'), botId,
        logicalAddress: taskId === undefined ? foregroundAddress(botId) : taskAddress(taskId),
        ...(taskId === undefined ? {} : { taskId }),
      }
      await save(key, operation)
    }
    const { sessionId, botId, taskId, logicalAddress } = operation
    if (operation.stage === 'provisioning') {
      if (input.action === 'createBot') {
        const candidateDir = explicitCwd ?? (workspaceId !== undefined ? ctx.workspaceRegistry?.get?.(workspaceId)?.path : undefined)
        if (candidateDir) {
          try {
            await checkDirectoryOverlap({
              dir: candidateDir,
              isPrivate: false,
              teamDir: getTeamDir(),
              bots: state.bots,
              rooms: state.rooms,
              privateArchives: state.privateArchives,
              resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
            })
          } catch (cause) {
            if (cause?.code === 'conflict') await save(key, { ...operation, stage: 'invalidated' })
            throw cause
          }
        }
      }
      const title = input.name ?? input.title ?? task.title
      try {
        await provisionSession(ctx, {
          sessionId,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(explicitCwd !== undefined ? { cwd: explicitCwd } : {}),
          title,
        }, runnerSignal)
      } catch (cause) {
        if (cause?.code === 'conflict') await save(key, { ...operation, stage: 'invalidated' })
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
      operation = { ...operation, stage: input.brief === undefined ? 'complete' : 'ready' }
      if (task) {
        const segment = { sessionId: task.sessionId, endedAt: Date.now() }
        if (!pushThreadPart(nextBot, task.sessionId, sessionId, segment)) {
          throw new BotError('stale', 'The task session could not be replaced.')
        }
        await saveClosingPart(key, operation, nextBot, task.sessionId, runnerSignal)
      } else {
        const extraState = input.action === 'createBot'
          ? { mainBotIds: (state.mainBotIds ?? []).length === 0 ? [botId] : [...state.mainBotIds] }
          : {}
        await save(key, operation, { ...state.bots, [botId]: nextBot }, extraState)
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
      currentSession(state, findBot(state, botId), logicalAddress, sessionId)
      if (findBot(state, botId)?.private === true) {
        await privacy.enforceNonNeverPolicy(sessionId)
          .catch(err => ctx.logger?.warn?.('omnimux-bots: enforceNonNeverPolicy before brief failed', err))
      }
    }
    return post(key, operation, input.brief)
  }

  function inspectTaskCloseBlockers(bot, task) {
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
    if (scheduler.isReadOnly()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    let bot = findBot(state, operation.botId)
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
        }).catch(() => {})
      }
      bot = findBot(state, operation.botId)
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
    const tasks = bot.tasks.map(entry => entry === task ? { ...entry, status: outcome } : entry)
    const complete = { ...operation, stage: 'complete', outcome }
    await save(key, complete, { ...state.bots, [bot.id]: { ...bot, tasks } })
    if (dbWork) void scheduler.kickScheduler().catch(() => {})
    return complete
  }

  async function recoverFinishTask(key, operation) {
    if (operation.stage === 'ready') return completeFinishTask(key, operation)
    if (operation.outcome !== undefined || scheduler.isReadOnly()) return operation

    // Older versions could record a successful finish while the coordination
    // write failed. Only repair a receipt still bound to the original task part.
    const task = state.bots[operation.botId]?.tasks.find(entry => entry.id === operation.taskId)
    if (task?.sessionId !== operation.sessionId) return operation
    const work = scheduler.coordDb.getWork(task.workId ?? task.exchangeId ?? taskAddress(task.id))
    if (work && work.status !== task.status && (task.status === 'done' || TERMINAL_WORK_STATUSES.has(work.status))) {
      return completeFinishTask(key, operation)
    }
    return operation
  }

  async function finishTask(input, key, fingerprint, operation, signal) {
    if (operation?.stage === 'ready') return receipt(await completeFinishTask(key, operation))
    if (scheduler.isReadOnly()) throw new BotError('readonly', 'The Bot runtime is read-only.')
    let bot = findBot(state, input.botId)
    let task = findTask(bot, input.taskId)
    let sessionId = currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
    if (owned.get(sessionId)?.pendingFinish) throw new BotError('busy', 'The Bot task is finishing.')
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
    if (closing || quarantined) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
    signal?.throwIfAborted()
    if (input.requestId.startsWith('tool:') !== Boolean(sourceAgent)) {
      throw new BotError('invalid', 'Invalid Bot request identity.')
    }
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
    const prior = state.operations[key]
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
            const draft = structuredClone(state)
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
        await botTasks?.flushSettled?.()
      }
    }
  }

  function decodePathParam(raw) {
    try {
      return decodeURIComponent(raw)
    } catch (cause) {
      throw new BotError('invalid', 'Malformed URL path parameter.', { cause })
    }
  }

  async function handleHttpRequest({ method, subpath, query = {}, body, signal } = {}) {
    const cleanSubpath = String(subpath ?? '').replace(/^\/+|\/+$/g, '')
    if (method === 'GET') {
      if (cleanSubpath === 'state') return snapshot()
      if (cleanSubpath === 'models') {
        return {
          models: await runtimeConfig.listSelectableModels({
            fresh: query.fresh === '1' || query.fresh === 'true',
            includeUnavailable: query.includeUnavailable === '1' || query.includeUnavailable === 'true',
          }),
        }
      }
      if (cleanSubpath === 'presets') {
        return {
          agentPresets: await runtimeConfig.listAgentPresets({
            fit: query.fit === '1' || query.fit === 'true',
          }),
        }
      }
      if (cleanSubpath === 'permissions') {
        return runtimeConfig.listPermissionPresets()
      }
      if (cleanSubpath === 'catalogs') {
        const [models, agentPresets] = await Promise.all([
          runtimeConfig.listSelectableModels({ fresh: query.fresh === '1' || query.fresh === 'true' }),
          runtimeConfig.listAgentPresets({ fit: query.fit === '1' || query.fit === 'true' }),
        ])
        return {
          models,
          agentPresets,
          permissions: runtimeConfig.listPermissionPresets(),
        }
      }
      if (cleanSubpath === 'tasks') {
        return { tasks: botTasks.tasksView(query.botId) }
      }
      const reportMatch = /^tasks\/([^/]+)\/report$/.exec(cleanSubpath)
      if (reportMatch) {
        return botTasks.readTaskReportContent(decodePathParam(reportMatch[1]), {
          botId: query.botId,
          offset: query.offset,
          limit: query.limit,
        })
      }
      if (cleanSubpath === 'approvals') {
        return { approvals: approvals.approvalsView() }
      }
      if (cleanSubpath === 'private-archives') {
        return { archives: privacy.archivesView() }
      }
      if (cleanSubpath === 'room-rows') {
        const roomRows = groups.roomRowsView()
        if (query.roomId) {
          const history = groups.readRoomHistory(query.roomId, {
            seq: query.seq !== undefined ? Number(query.seq) : undefined,
            beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
            afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
            limit: query.limit !== undefined ? Number(query.limit) : undefined,
            query: query.query,
          })
          return { roomRows, ...history }
        }
        return { roomRows }
      }
      if (cleanSubpath === 'groups') {
        return { rooms: snapshot().rooms, roomRows: groups.roomRowsView() }
      }
      const groupRowsMatch = /^groups\/([^/]+)\/rows$/.exec(cleanSubpath)
      if (groupRowsMatch) {
        return groups.readRoomHistory(decodePathParam(groupRowsMatch[1]), {
          seq: query.seq !== undefined ? Number(query.seq) : undefined,
          beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
          afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
          limit: query.limit !== undefined ? Number(query.limit) : undefined,
          query: query.query,
        })
      }
      const groupGetMatch = /^groups\/([^/]+)$/.exec(cleanSubpath)
      if (groupGetMatch) {
        const room = groups.pickRoom(decodePathParam(groupGetMatch[1]))
        if (!room) throw new BotError('not-found', 'Group chat not found.')
        return {
          room: structuredClone(room),
          ...groups.readRoomHistory(room.id, {
            seq: query.seq !== undefined ? Number(query.seq) : undefined,
            beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
            afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
            limit: query.limit !== undefined ? Number(query.limit) : undefined,
            query: query.query,
          }),
        }
      }
      if (cleanSubpath === 'memory') {
        return memory.memoryView({
          botId: query.botId,
          roomId: query.roomId,
          summarize: query.summarize === '1' || query.summarize === 'true',
          regenerate: query.regenerate === '1' || query.regenerate === 'true',
        })
      }
      if (cleanSubpath === 'memory/history') {
        return memory.memoryHistory({
          botId: query.botId,
          roomId: query.roomId,
          before: query.before,
        })
      }
      if (cleanSubpath === 'local-agents') {
        return localAgents.localAgentsEndpoint('list', {
          probe: query.probe === '1' || query.probe === 'true',
          signal,
        })
      }
      if (cleanSubpath === 'local-agents/models') {
        return localAgents.localAgentsEndpoint('models', {
          route: query.route,
          cwd: query.cwd,
          fresh: query.fresh === '1' || query.fresh === 'true',
        })
      }
      return undefined
    }

    const requestId = body?.requestId ?? `http-${randomUUID()}`
    if (method === 'POST' && cleanSubpath === 'actions') {
      return run(body, signal)
    }
    if (method === 'POST' && cleanSubpath === 'bots') {
      return run({ ...(body ?? {}), action: 'createBot', requestId }, signal)
    }
    const botMatch = /^bots\/([^/]+)$/.exec(cleanSubpath)
    if (botMatch && method === 'PATCH') {
      return run({ ...(body ?? {}), action: 'updateBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
    }
    if (botMatch && method === 'DELETE') {
      return run({ action: 'deleteBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
    }
    const mainMatch = /^bots\/([^/]+)\/main$/.exec(cleanSubpath)
    if (mainMatch && method === 'POST') {
      return run({ ...(body ?? {}), action: 'setMain', botId: decodePathParam(mainMatch[1]), requestId }, signal)
    }
    const stopMatch = /^bots\/([^/]+)\/stop$/.exec(cleanSubpath)
    if (stopMatch && method === 'POST') {
      return run({
        action: 'stopBot',
        botId: decodePathParam(stopMatch[1]),
        ...(body?.taskId !== undefined ? { taskId: body.taskId } : {}),
        ...(body?.reason !== undefined ? { reason: body.reason } : {}),
        requestId,
      }, signal)
    }
    if (method === 'POST' && cleanSubpath === 'sections') {
      return run({ ...(body ?? {}), action: 'saveSection', requestId }, signal)
    }
    if (method === 'POST' && cleanSubpath === 'sections/reorder') {
      return run({ ...(body ?? {}), action: 'reorderSections', requestId }, signal)
    }
    const secMatch = /^sections\/([^/]+)$/.exec(cleanSubpath)
    if (secMatch && method === 'PATCH') {
      return run({ ...(body ?? {}), action: 'saveSection', id: decodePathParam(secMatch[1]), requestId }, signal)
    }
    if (secMatch && method === 'DELETE') {
      return run({ action: 'deleteSection', id: decodePathParam(secMatch[1]), requestId }, signal)
    }
    const taskSendMatch = /^tasks\/([^/]+)\/send$/.exec(cleanSubpath)
    if (taskSendMatch && method === 'POST') {
      return botTasks.deliverToTask(decodePathParam(taskSendMatch[1]), { text: body?.text, steer: body?.steer !== false, requestId, signal })
    }
    const taskStopMatch = /^tasks\/([^/]+)\/stop$/.exec(cleanSubpath)
    if (taskStopMatch && method === 'POST') {
      const taskId = decodePathParam(taskStopMatch[1])
      const target = botTasks.tasksView().find(t => t.id === taskId)
      if (!target) throw new BotError('not-found', `Task "${taskId}" not found.`)
      return botTasks.stopTask(target.botId, taskId, body?.reason ?? 'Stopped by user')
    }
    if (method === 'POST' && cleanSubpath === 'fg-handoff') {
      return botTasks.moveForegroundToBackground({
        botId: body?.botId,
        expectedSessionId: body?.expectedSessionId,
        operationId: body?.operationId ?? requestId,
      })
    }
    const workResumeMatch = /^works\/([^/]+)\/resume$/.exec(cleanSubpath)
    if (workResumeMatch && method === 'POST') {
      const ref = decodePathParam(workResumeMatch[1])
      const work = handoffs.findDbWork(ref)
      if (work?.pauseReason === 'room_delivery_unknown') return groups.recheckRoomWork(work)
      return handoffs.resumePausedWork(ref, body)
    }
    const workCancelMatch = /^works\/([^/]+)\/cancel$/.exec(cleanSubpath)
    if (workCancelMatch && method === 'POST') {
      return handoffs.cancelWorkByUser(decodePathParam(workCancelMatch[1]), body)
    }
    const approvalMatch = /^approvals\/([^/]+)(?:\/resolve)?$/.exec(cleanSubpath)
    if (approvalMatch && method === 'POST') {
      return approvals.resolveApproval(decodePathParam(approvalMatch[1]), body?.decision ?? body?.outcome)
    }
    const archiveReleaseMatch = /^private-archives\/([^/]+)\/release$/.exec(cleanSubpath)
    if (archiveReleaseMatch && method === 'POST') {
      return privacy.releaseArchive(decodePathParam(archiveReleaseMatch[1]), {
        confirmed: body?.confirmed === true,
      })
    }
    if (method === 'POST' && cleanSubpath === 'groups') {
      return groups.createGroup(body, { actor: 'user' })
    }
    const groupMatch = /^groups\/([^/]+)$/.exec(cleanSubpath)
    if (groupMatch && method === 'PATCH') {
      return groups.updateGroup(decodePathParam(groupMatch[1]), body, { actor: 'user' })
    }
    if (groupMatch && method === 'DELETE') {
      return groups.deleteGroup(decodePathParam(groupMatch[1]))
    }
    const groupSessionMatch = /^groups\/([^/]+)\/session$/.exec(cleanSubpath)
    if (groupSessionMatch && method === 'POST') {
      return groups.ensureRoomSession(decodePathParam(groupSessionMatch[1]), { signal })
    }
    const groupPostMatch = /^groups\/([^/]+)\/post$/.exec(cleanSubpath)
    if (groupPostMatch && method === 'POST') {
      const { text, to, intent } = body ?? {}
      return groups.postUserMessage({
        text, to, intent, requestId,
        roomId: decodePathParam(groupPostMatch[1]),
        fromBotId: null,
        authorName: 'User',
        report_back: false,
      })
    }
    const groupRelayRetryMatch = /^groups\/([^/]+)\/relay-retry$/.exec(cleanSubpath)
    if (groupRelayRetryMatch && method === 'POST') {
      return roomRelay.retry(decodePathParam(groupRelayRetryMatch[1]), body?.id, signal)
    }
    const groupStopMatch = /^groups\/([^/]+)\/stop$/.exec(cleanSubpath)
    if (groupStopMatch && method === 'POST') {
      const roomId = decodePathParam(groupStopMatch[1])
      if (body?.botId) return groups.stopRoomMember(roomId, body.botId, body)
      return groups.stopRoomWork(roomId, body)
    }
    const groupTaskMatch = /^groups\/([^/]+)\/tasks$/.exec(cleanSubpath)
    if (groupTaskMatch && method === 'POST') {
      const roomId = decodePathParam(groupTaskMatch[1])
      return groupTasks.applyTaskAction(roomId, body?.botId ?? 'user', body, { actorIsAdmin: true })
    }
    const groupTaskIdMatch = /^groups\/([^/]+)\/tasks\/([^/]+)$/.exec(cleanSubpath)
    if (groupTaskIdMatch && method === 'PATCH') {
      const roomId = decodePathParam(groupTaskIdMatch[1])
      const taskId = decodePathParam(groupTaskIdMatch[2])
      return groupTasks.applyTaskAction(roomId, body?.botId ?? 'user', {
        ...(body ?? {}),
        id: taskId,
        action: body?.action ?? 'update',
      }, { actorIsAdmin: true })
    }
    const groupTodosMatch = /^groups\/([^/]+)\/todos$/.exec(cleanSubpath)
    if (groupTodosMatch && method === 'POST') {
      return groupTasks.applyTodoAction(decodePathParam(groupTodosMatch[1]), body, body?.botId ?? 'user')
    }
    const groupGoalMatch = /^groups\/([^/]+)\/goal$/.exec(cleanSubpath)
    if (groupGoalMatch && method === 'POST') {
      return groupGoals.applyGoalAction(decodePathParam(groupGoalMatch[1]), body, { actor: body?.actor ?? 'user' })
    }
    if (method === 'POST' && cleanSubpath === 'memory/ask') return memory.memoryAsk(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/add') return memory.memoryAdd(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/edit') return memory.memoryEdit(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/forget') return memory.memoryForget(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/pin') return memory.memoryPin(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/layer') return memory.memoryLayer(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/move') return memory.memoryMove(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/restore') return memory.memoryRestore(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/tidy-undo') return memory.memoryTidyUndo(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/tidy') return memory.memoryTidyRun(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/config') return memory.setMemoryConfig(body ?? {})
    if (method === 'POST' && cleanSubpath === 'local-agents/refresh') {
      return localAgents.localAgentsEndpoint('refresh', { signal })
    }
    if (method === 'POST' && cleanSubpath === 'local-agents/custom') {
      return localAgents.localAgentsEndpoint('add-custom', body ?? {})
    }
    const localCustomMatch = /^local-agents\/custom\/([^/]+)$/.exec(cleanSubpath)
    if (localCustomMatch && method === 'DELETE') {
      return localAgents.localAgentsEndpoint('remove-custom', { id: decodePathParam(localCustomMatch[1]) })
    }
    if (method === 'POST' && cleanSubpath === 'local-agents/profiles') {
      return localAgents.localAgentsEndpoint('add-profile', body ?? {})
    }
    const localProfileMatch = /^local-agents\/profiles\/([^/]+)$/.exec(cleanSubpath)
    if (localProfileMatch && method === 'DELETE') {
      return localAgents.localAgentsEndpoint('remove-profile', { route: decodePathParam(localProfileMatch[1]) })
    }
    return undefined
  }

  const prompts = mountBotPrompts(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    isMain: botId => roster.isMain(botId),
    extraDirsOfSession: extraFolders.extraDirsOfSession,
  })
  const serializedRoster = Object.freeze({
    ...roster,
    createBot: (input, opts) => serialize(() => roster.createBot(input, opts)),
    updateBot: (input, opts) => serialize(() => roster.updateBot(input, opts)),
    deleteBot: async (botId) => {
      const out = await serialize(() => roster.deleteBot(botId))
      await botTasks?.flushSettled?.()
      return out
    },
    setMain: (botId, enabled, opts) => serialize(() => roster.setMain(botId, enabled, opts)),
    stopBot: async (botId, opts) => {
      try {
        return await serialize(() => roster.stopBot(botId, opts))
      } finally {
        await botTasks?.flushSettled?.()
      }
    },
    saveSection: input => serialize(() => roster.saveSection(input)),
    deleteSection: id => serialize(() => roster.deleteSection(id)),
    reorderSections: ids => serialize(() => roster.reorderSections(ids)),
    setFlags: (botId, input) => serialize(() => roster.setFlags(botId, input)),
  })
  const teamTools = mountBotTeamTools(ctx, {
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    roster: serializedRoster,
    runtimeConfig,
    extraFolders,
    getTeamDir,
    getDataRoots,
  })
  const scopes = mountBotAgentScopes(ctx, sessionId => owned.get(sessionId), run, {
    isMain: botId => roster.isMain(botId),
    useGlobalPrompts: prompts.globalRegistered,
    extraFolders,
  })

  // D2 Cold Crash Recovery on startup (writer window only).
  if (!scheduler.isReadOnly()) {
    for (const [key, operation] of Object.entries(state.operations)) {
      if (operation.action === 'finishTask' && (operation.stage === 'ready' || (operation.stage === 'complete' && operation.outcome === undefined))) {
        await serialize(() => recoverFinishTask(key, operation)).catch(cause => ctx.logger.warn('Bot task completion is still pending.', cause))
      }
    }
  }
  await scheduler.adoptLiveWork({
    recoverBinding: (work, options) => botTasks.recoverPendingSessionBind(work, options),
    reconcileTasks: keep => botTasks.reconcileTasksAfterRestart(keep),
  })
  await groups.adoptRoomWorks()
  await roomReports.settleRoomReports(undefined, { startup: true })
  await memory.recoverMemory?.().then(() => memory.pruneMemorySnapshots?.()).catch(() => {})
  await parts.heldBack?.().catch(() => {})

  return {
    snapshot,
    run: (input, signal) => run(input, signal),
    handleHttpRequest,
    roomSessionForMemberSession: sid => groups?.roomSessionForMemberSession?.(sid),
    privacy,
    scheduler,
    handoffs,
    botTasks,
    approvals,
    groups,
    groupTasks,
    groupGoals,
    roomReports,
    ledger,
    chatIndex,
    localAgents,
    contextRuntime,
    parts,
    memory,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      if (disposal) return disposal
      closing = true
      disposal = chain.then(async () => {
        listeners.clear()
        offWorkSettled()
        scopes.close()
        teamTools.close()
        memory.close()
        await memory.flush?.({ timeoutMs: 1_000 })
        parts.close()
        localAgents?.dispose?.()
        await chatIndex.close()
        readOwnChat.close()
        offRoomRelay()
        await roomRelay.close()
        groups.close()
        groupGoals.close()
        groupTasks.close()
        roomReports.close()
        prompts.close()
        sideChatFailureAlerter?.close?.()
        botTasks.close()
        handoffs.close()
        scheduler.close()
        extraFolders.close()
        approvals.close()
        privacy.close()
        await ledger.close()
        offStep()
        offInput()
        await domain.close()
      })
      return disposal
    },
  }
}
