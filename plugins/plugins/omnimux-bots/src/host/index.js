import { randomUUID } from 'node:crypto'
import { foregroundAddress, resolveLogicalSession, taskAddress } from '../vendor/threads.js'
import { mountBotAgentScopes } from './agent-scopes.js'
import { createApprovalsService } from './approvals.js'
import { createBotTasksService } from './bot-tasks.js'
import { createCrossBoundaryGuard } from './cross-boundary-guard.js'
import { BOTS_SOURCE_KIND, deliverPrompt, readSessionEvidence, sliceSafe } from './delivery.js'
import { installExtraFolders } from './extra-folders.js'
import { createFirstRunTracker } from './first-run.js'
import { dshHomeOf, realBeyond, within } from './folders.js'
import { createGroupGoalsService } from './group-goals.js'
import { createGroupTasksService } from './group-tasks.js'
import { createGroupsService } from './groups.js'
import { createHandoffsService } from './handoffs.js'
import { createRuntimeActions, mint } from './index-actions.js'
import { createRuntimeHttpHandler } from './index-http.js'
import { createM4RuntimeBridge, mountM4Services } from './index-m4-bridge.js'
import { createRuntimeSnapshot } from './index-snapshot.js'
import { createLedgerService } from './ledger.js'
import { createPrivacyService } from './privacy.js'
import { mountBotPrompts } from './prompt.js'
import { createReadOwnChatService } from './read-own-chat.js'
import { createRoomRelayService } from './room-relay.js'
import { createRoomReportsService } from './room-reports.js'
import { createRosterService } from './roster.js'
import { createRuntimeConfig } from './runtime-config.js'
import { MAX_ENV_PROFILES, checkEnvProfile, validateEnvProfile } from './runtime-env.js'
import { createScheduler } from './scheduler.js'
import { createTeamBlueprintService } from './team-blueprint.js'
import { createSideChatFailureAlerter, pruneTimestampMap } from './side-chat-failure-alert.js'
import { installToolResultNormalizer } from './tool-result-normalize.js'
import { deliver, provisionSession, workspaceDirectoryOf } from './sessions.js'
import { BotError, botDomain, indexSessions, migrateStateV1ToV2 } from './state.js'
import { mountBotTeamTools } from './tools.js'
import { searchWorkspace } from './workspace-search.js'
import { resolveEffectiveBotSkillDirs, scanMultipleSkillDirs, scanWorkspaceSkills } from './workspace-skills.js'

/** Create and mount the Bot host runtime for the current DSH plugin context. */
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
    resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
  })
  if (wasV1 && Object.keys(state.bots ?? {}).length > 0) {
    await domain.global.set(state).catch(() => {})
  }
  let owned = indexSessions(state)
  let quarantined = false
  let closing = false
  let chain = Promise.resolve()
  let disposal
  const listeners = new Set()
  const services = {}
  let actions
  let roomRelay
  let scopes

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
        const directory = workspaceDirectoryOf(ctx, bot.workspaceId)
        if (directory) return directory
      }
      if (bot.workDir) return bot.workDir
    }
    const namedDefault = ctx.workspaceRegistry?.get?.('ws-team')
      ?? ctx.workspaceRegistry?.get?.('ws-1')
      ?? ctx.workspaceRegistry?.get?.('default')
    const namedDirectory = workspaceDirectoryOf(ctx, namedDefault?.id)
    if (namedDirectory) return namedDirectory
    const listed = typeof ctx.workspaceRegistry?.list === 'function'
      ? ctx.workspaceRegistry.list()
      : undefined
    if (Array.isArray(listed) && listed.length > 0) {
      const protectedDirs = [
        ...Object.values(state.bots ?? {}).filter(b => b?.private === true).flatMap(b => [b.workDir, ...(b.extraDirs ?? [])]),
        ...(state.privateArchives ?? []).flatMap(a => [a?.workDir, a?.archivePath, ...(a?.extraDirs ?? [])]),
      ].filter(Boolean)
      const safeListed = listed.flatMap(workspace => {
        const directory = workspaceDirectoryOf(ctx, workspace.id)
        return directory && !protectedDirs.some(pd => within(directory, pd) || within(pd, directory))
          ? [{ workspace, directory }]
          : []
      })
      const preferred = safeListed.find(({ workspace }) =>
        workspace.isDefault === true || ['ws-team', 'ws-1', 'default'].includes(workspace.id),
      )
      return (preferred ?? safeListed.at(-1))?.directory
    }
    return undefined
  }
  const getDataRoots = () => [getDshHome()]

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

  const pickRoomForBot = (ref, botId) => {
    const room = services.groups?.pickRoom?.(ref)
    if (!room) return undefined
    if (botId && botId !== 'user' && !services.roster.isMain(botId) && !(room.members ?? []).includes(botId)) {
      return undefined
    }
    return room
  }

  const snapshotRuntime = createRuntimeSnapshot(ctx, {
    getState: () => state,
    getOwned: () => owned,
    isQuarantined: () => quarantined,
    getRoomRelay: () => roomRelay,
    services,
    onActivityHydrated: () => {
      if (!closing && !quarantined) notifySubscribers()
    },
  })
  const { snapshot } = snapshotRuntime
  const firstRunTracker = createFirstRunTracker({
    ownerOf: sid => owned.get(sid),
    onCompleteFirstRun: botId => {
      if (closing || quarantined) return undefined
      return serialize(() => services.roster?.completeFirstRun?.(botId))
    },
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  const offPreviewEvent = typeof ctx.on === 'function'
    ? ctx.on('session/event', (session, event) => {
      const sid = session?.id
      const owner = sid ? owned.get(sid) : undefined
      if (owner && !owner.blocked) snapshotRuntime.recordSessionEvent(sid, event)
      firstRunTracker.recordSessionEvent(session, event)
    })
    : undefined

  function notifySubscribers() {
    for (const listener of listeners) {
      try {
        listener(snapshot())
      } catch {
        ctx.logger.warn('A Bot snapshot subscriber failed.')
      }
    }
  }

  let toolNotifyTimer
  function scheduleToolActivityNotify() {
    if (closing || quarantined || toolNotifyTimer !== undefined) return
    toolNotifyTimer = setTimeout(() => {
      toolNotifyTimer = undefined
      if (!closing && !quarantined) notifySubscribers()
    }, 100)
    toolNotifyTimer.unref?.()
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

  function serialize(work) {
    const queued = chain.then(() => work())
    chain = queued.then(() => undefined, () => undefined)
    return queued
  }

  function inputBlocked(sessionId) {
    const owner = owned.get(sessionId)
    return (actions?.isClosingPart(sessionId) ?? false) || services.botTasks?.isStopPending(sessionId) === true
      || services.botTasks?.isPendingSessionBind(sessionId) === true || Boolean(owner && (owner.blocked || quarantined))
  }

  actions = createRuntimeActions(ctx, {
    options,
    getState: () => state,
    getOwned: () => owned,
    isClosing: () => closing,
    isQuarantined: () => quarantined,
    getTeamDir,
    getDataRoots,
    save,
    commitDirect,
    serialize,
    inputBlocked,
    services,
  })

  const m4Rt = createM4RuntimeBridge(ctx, {
    options,
    getDshHome,
    getState: () => state,
    getOwned: () => owned,
    getTeamDir,
    resolveBotByRef,
    serialize,
    commitDirect,
    emitBotEvent,
    services,
  })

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
  roomRelay = createRoomRelayService(ctx, {
    getGroups: () => services.groups,
    getRoom: id => state.rooms?.[id],
    getPending: () => state.relayPending ?? {},
    setPending: (record, keep, earlier = []) => serialize(async () => {
      if (closing || services.scheduler?.isReadOnly()) throw new BotError('readonly', 'The group relay is unavailable for writing.')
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
    writable: () => !closing && services.scheduler?.isReadOnly() === false,
    onChanged: notifySubscribers,
  })
  const offRoomRelay = ctx.on('agent/pre-step', async ({ agent, step = 1, signal }, next) => {
    const room = agent?.id ? services.groups?.roomBySessionId?.(agent.id) : undefined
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
    resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
    getCoordDb: () => services.scheduler?.coordDb,
    getWorkForSession: (sid) => {
      const db = services.scheduler?.coordDb
      const live = services.scheduler?.liveTurnInfo?.(sid)
      const claim = services.scheduler?.activeClaims?.get?.(sid)
      const activeWorkId = claim?.workId ?? live?.workId ?? live?.coordWorkId
      if (activeWorkId && db && !db.isClosed?.()) {
        const w = db.getWork?.(activeWorkId)
        if (w && w.status !== 'done' && w.status !== 'failed' && w.status !== 'stopped') return w
      }
      return services.handoffs?.resolveWorkForSession?.(sid, { ensureForeground: false })
    },
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.privacy = privacy

  // Mount approvals BEFORE extraFolders so extraFolders ({ prepend: true }) prepends ahead
  // of approvals and still auto-approves covered extraDirs escalations first.
  const approvals = createApprovalsService(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    getState: () => state,
    getCoordDb: () => services.scheduler?.coordDb,
    getReadOnly: () => services.scheduler?.isReadOnly?.() === true,
    onApprovalEvent: (payload) => {
      emitBotEvent({ type: 'approval', payload })
      if ((payload?.action === 'resolved' || payload?.action === 'cancelled') && payload?.approval?.roomId) {
        void services.roomReports?.settleRoomReports?.(payload.approval.roomId)?.catch?.(() => {})
      }
    },
    onApprovalRejected: ({ approval, reason, ownerSessionId } = {}) => {
      const sid = approval?.sessionId
      if (!sid || !reason || closing || quarantined || services.scheduler?.isReadOnly?.()) return
      const owner = owned.get(ownerSessionId ?? approval?.ownerSessionId ?? sid)
      if (!owner || owner.blocked) return
      if (!ctx.agents?.get?.(sid) && typeof ctx.sessionController?.resolveAgent !== 'function' && typeof ctx.sessionController?.prompt !== 'function') {
        return
      }
      const toolTag = approval?.toolName ? ` (${approval.toolName})` : ''
      const text = `[Approval rejected${toolTag}] User reason: ${reason}`
      void Promise.resolve().then(() => deliverPrompt(ctx, {
        sessionId: sid,
        requestId: `approval-reject:${approval.id}`,
        text,
        mode: 'steer',
        flush: false,
        source: {
          kind: BOTS_SOURCE_KIND,
          form: 'relay',
          role: 'approval-reject',
          approvalId: approval.id,
        },
      })).catch(err => ctx.logger?.warn?.('omnimux-bots: failed to deliver approval rejection reason', err))
    },
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.approvals = approvals

  const extraFolders = installExtraFolders(ctx, {
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    getTeamDir,
    getDataRoots,
    isLocalSession: (sid, bot) => Boolean(
      services.localAgents?.isLocalAgentSession?.(sid)
      || (bot?.model && services.localAgents?.isLocalAgentRoute?.(String(bot.model).split('/')[0])),
    ),
  })
  services.extraFolders = extraFolders

  const steeringInterrupts = new Map()

  const scheduler = createScheduler(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    botOf: botId => state.bots?.[botId],
    chatOf: botId => state.bots?.[botId]?.sessionId,
    teamDirOf: getTeamDir,
    resolveLogicalSession: addr => resolveLogicalSession({ state, existingCoordDb: () => services.scheduler?.coordDb }, addr),
    inputBlocked,
    steeringInterrupts,
    isTaskFinishing: id => actions.closingPartAction(id) === 'finishTask' || owned.get(id)?.pendingFinish === true,
    isQuarantined: () => quarantined,
    waitsForApproval: sid => approvals.waitsForApproval(sid),
    approvalsView: () => approvals.approvalsView(),
    onGroupWorkReady: (work) => {
      if (work?.workId) {
        void services.groups?.wakeGroupParent?.(work.workId)?.catch?.(() => {})
      }
    },
    answerText: (workId, reply, name) => services.handoffs?.answerText(workId, reply, name),
    keepResultFile: (id, text) => services.handoffs?.keepResultFile(id, text),
    onToolActivityChanged: () => scheduleToolActivityNotify(),
    onUnrecoveredWorkFailure: (work) => {
      if (!work?.botId || !work?.sessionId) return
      const bot = state.bots?.[work.botId]
      const task = bot?.tasks?.find(t => t.sessionId === work.sessionId || (t.workId ?? t.exchangeId ?? taskAddress(t.id)) === work.workId)
      const failureId = `${work.workId}:${work.revision}:${work.pauseReason}:${work.activeDeliveryKey ?? work.updatedAt ?? ''}`
      void services.sideChatFailureAlerter?.alertUnrecoveredFailure({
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
    runningJobsOfSession: sid => services.botTasks?.runningJobs?.(sid)?.length ?? 0,
    hasActiveLocalCliActivity: sid => services.localAgents?.localAgentActivity?.(sid),
    getStallNotified: () => state.stallNotified ?? {},
    markStallNotified: (stallKey, ts) => serialize(async () => {
      if (closing || quarantined || services.scheduler?.isReadOnly?.() === true) return
      if (state.stallNotified?.[stallKey] !== undefined) return
      const nextStallNotified = pruneTimestampMap({ ...(state.stallNotified ?? {}), [stallKey]: ts }, 400)
      await commitDirect({ ...state, stallNotified: nextStallNotified })
    }),
    onSilentWorkStalled: async ({ work, silentMs, stallKey }) => {
      if (closing || quarantined || services.scheduler?.isReadOnly?.() === true) return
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
        canSend: () => !closing && !quarantined && services.scheduler?.isReadOnly?.() !== true && state.bots?.[bot.id]?.sessionId === bot.sessionId,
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
  services.scheduler = scheduler

  const runtimeConfig = createRuntimeConfig(ctx, {
    getState: () => state,
    isLocalAgentRoute: route => services.localAgents?.isLocalAgentRoute?.(route) === true,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.runtimeConfig = runtimeConfig

  const roster = createRosterService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    runtimeConfig,
    extraFolders,
    privacy,
    localAgents: {
      isLocalAgentRoute: route => services.localAgents?.isLocalAgentRoute?.(route) === true,
      labelFor: route => services.localAgents?.adapter?.providerInfo?.(route)?.name,
      forgetSession: sessionId => services.localAgents?.forgetLocalAgentSession?.(sessionId),
    },
    getParts: () => services.parts,
    getCoordSessionIds: (botId) => {
      if (!scheduler?.coordDb || scheduler.coordDb.isClosed?.() || scheduler.isReadOnly?.()) return []
      return scheduler.coordDb.listWorks({ botId, limit: 1000 })
        .map(w => w?.sessionId)
        .filter(sid => typeof sid === 'string' && sid.length > 0)
    },
    getTeamDir,
    getDataRoots,
    provisionSession,
    // The roster commits creation before sending its optional welcome brief or
    // first-run kickoff. First-run kickoffs carry an explicit producer source so
    // turn completion tracking can distinguish them from the owner's first turn.
    deliverMessage: ({ sessionId, requestId, text, source }) => source
      ? deliverPrompt(ctx, { sessionId, requestId, text, mode: 'queue', source, flush: true })
      : deliver(ctx, { sessionId, requestId, text, recover: false, timeoutMs: null }),
    stopTask: (botId, taskId, reason, opts) => services.botTasks.stopTask(botId, taskId, reason, {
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
          const snap = services.handoffs.cancelWork(w.workId, {
            by: actorId,
            reason,
            cascadeChildren: true,
            cancelCause: actorId === 'user' ? 'user' : 'parent_cancel',
          })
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
      actions.forgetBotReceipts(deletedBotId)
      firstRunTracker.forgetSession(bot?.sessionId)
      approvals.cancelApprovalsForBot(deletedBotId)
      services.botTasks.forgetBotTasks(bot)
      services.handoffs.forgetBotWork(deletedBotId)
      void services.groups?.onBotDeleted?.(deletedBotId, touchedRoomIds ?? [])?.catch?.(err => ctx.logger?.warn?.('omnimux-bots: groups.onBotDeleted failed', err))
      const archivePromise = Promise.resolve(services.memory?.archiveBotMemory?.(deletedBotId, bot))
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
      services.parts?.forgetBotParts?.(bot)
    },
    onPrivateEnabled: botId => services.memory?.migratePrivateJournal?.(botId),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.roster = roster

  const handoffs = createHandoffsService(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    roster,
    privacy,
    scheduler,
    getBotTasks: () => services.botTasks,
    getGroups: () => services.groups,
    resolveLogicalSession: addr => resolveLogicalSession({ state, existingCoordDb: () => scheduler?.coordDb }, addr),
    teamDirOf: getTeamDir,
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.handoffs = handoffs

  const botTasks = createBotTasksService(ctx, {
    dshHome: getDshHome(),
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    deliveryTimeoutMs: options.deliveryTimeoutMs,
    isUnavailable: () => closing || quarantined,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    steeringInterrupts,
    roomOf: roomId => state.rooms?.[roomId],
    runtimeConfig,
    extraFolders,
    scheduler,
    handoffs,
    approvals,
    getTeamDir,
    getDataRoots,
    mintId: mint,
    onSideChatFailureAlert: info => services.sideChatFailureAlerter?.alertUnrecoveredFailure(info),
    onStateChanged: () => notifySubscribers(),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.botTasks = botTasks

  const sideChatFailureAlerter = createSideChatFailureAlerter(ctx, {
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
  services.sideChatFailureAlerter = sideChatFailureAlerter

  const ledger = createLedgerService({
    dshHome: getDshHome(),
    openAppendFile: options.openLedgerFile,
    isReadOnly: () => scheduler?.isReadOnly?.() === true,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.ledger = ledger

  const roomReports = createRoomReportsService({
    getCoordDb: () => scheduler?.coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    ledger,
    approvals,
    botTasks,
    handoffs,
    scheduler,
    hasActiveRoomTurns: (roomId, reportId) => services.groups?.hasActiveRoomTurns?.(roomId, reportId) ?? false,
    hasActiveRoomCalls: (roomId, opts) => services.groups?.hasActiveRoomCalls?.(roomId, opts) ?? false,
    markGoalIdleOnStartup: roomId => services.groupGoals?.markGoalIdleOnStartup?.(roomId),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.roomReports = roomReports

  const groupTasks = createGroupTasksService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    resolveBotRef: resolveBotByRef,
    isMain: botId => roster.isMain(botId),
    isAdminOf: (room, botId) => room?.admin === botId,
    pickRoom: pickRoomForBot,
    emitRoomEvent: payload => emitBotEvent({ type: 'room-event', payload }),
    onStateChanged: () => notifySubscribers(),
  })
  services.groupTasks = groupTasks

  const groupGoals = createGroupGoalsService(ctx, {
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    roomOf: roomId => state.rooms?.[roomId],
    resolveBotRef: resolveBotByRef,
    isMain: botId => roster.isMain(botId),
    isAdminOf: (room, botId) => room?.admin === botId,
    pickRoom: pickRoomForBot,
    logRoom: (roomOrId, entry) => {
      if (roomOrId && typeof roomOrId === 'object') {
        return services.groups?.appendRoomRow?.(roomOrId, {
          from: entry?.from ?? 'system',
          fromName: entry?.fromName ?? entry?.who ?? 'OmniMux Bots',
          route: entry?.route ?? { kind: 'visible' },
          ...entry,
        })
      }
      return services.groups?.logRoomRow?.(roomOrId, entry)
    },
    emitRoomEvent: payload => emitBotEvent({ type: 'room-event', payload }),
    onStateChanged: () => notifySubscribers(),
    getRoomReports: () => roomReports,
    getGroups: () => services.groups,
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
            bodyPreview: sliceSafe(text, 400),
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
  services.groupGoals = groupGoals

  const groups = createGroupsService(ctx, {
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
    onGroupSkillsChanged: roomId => scopes?.invalidateSkills?.({ roomId }),
    onGroupDeleted: async (room) => {
      roomRelay.forget(room.id)
      await services.memory?.archiveGroupMemory?.(room)
      services.parts?.forgetGroupParts?.(room)
    },
    recoveryTimeoutMs: options?.groupRecoveryTimeoutMs,
    jobNoticeMs: options?.groupJobNoticeMs,
    jobTimeoutMs: options?.groupJobTimeoutMs,
    ...(Number.isFinite(options?.groupGraceMs) ? { graceMs: options.groupGraceMs } : {}),
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.groups = groups

  const readOwnChat = createReadOwnChatService(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    botOf: botId => state.bots?.[botId],
    isMain: botId => roster.isMain(botId),
    getGroups: () => groups,
    getChatIndex: () => services.chatIndex,
    getParts: () => services.parts,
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
    resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
    getWorkForSession: sid => handoffs?.resolveWorkForSession?.(sid, { ensureForeground: false }),
    getLiveTurnInfo: sid => scheduler?.liveTurnInfo?.(sid),
    resolveWork: ref => handoffs?.resolveWork?.(ref),
    needInputWorksFor: botId => handoffs?.needInputWorksFor?.(botId) ?? [],
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  }))

  const { localAgents, contextRuntime, parts, chatIndex, memory } = mountM4Services(ctx, m4Rt, {
    options,
    getDshHome,
    getState: () => state,
    getOwned: () => owned,
    serialize,
    commitDirect,
    services,
  })

  const losslessEnabled = options.losslessTokenCompaction !== false
  const offToolResultNorm = losslessEnabled ? installToolResultNormalizer(m4Rt) : () => {}

  const offWorkSettled = scheduler.addWorkSettledListener((settled) => {
    void privacy.onWorkSettled?.(settled)?.catch?.(err => ctx.logger?.warn?.('omnimux-bots: privacy.onWorkSettled failed', err))
    try {
      const work = settled?.work
      const status = settled?.status ?? work?.status ?? settled?.outcome
      if (status === 'done' || status === 'failed' || status === 'stopped') {
        const bus = ctx.get?.('hubEvents')
        if (bus && typeof bus.emit === 'function') {
          const startedAt = typeof work?.startedAt === 'number'
            ? work.startedAt
            : typeof work?.createdAt === 'number'
              ? work.createdAt
              : undefined
          const finishedAt = typeof work?.finishedAt === 'number'
            ? work.finishedAt
            : typeof work?.updatedAt === 'number'
              ? work.updatedAt
              : undefined
          const durationMs = startedAt !== undefined && finishedAt !== undefined
            ? Math.max(0, finishedAt - startedAt)
            : undefined
          const errorCode = typeof work?.error?.code === 'string'
            ? work.error.code
            : typeof settled?.error?.code === 'string'
              ? settled.error.code
              : undefined
          bus.emit({
            type: 'omnimux:funnel',
            payload: {
              event: 'funnel-bot-task',
              status,
              kind: typeof work?.kind === 'string' ? work.kind : 'other',
              ...(durationMs !== undefined ? { durationMs } : {}),
              ...(errorCode ? { errorCode } : {}),
            },
          })
        }
      }
    } catch (err) {
      ctx.logger?.debug?.('omnimux-bots: funnel emit failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
    const roomId = settled?.roomId ?? settled?.work?.roomId
    if (roomId) {
      void roomReports.settleRoomReports(roomId).catch(err => ctx.logger?.warn?.('omnimux-bots: settleRoomReports failed', err))
    }
  })

  const workspaceSkills = {
    resolveEffectiveBotSkillDirs,
    async scanPath(targetPath, { botId, roomId, signal } = {}) {
      const bot = botId ? state.bots?.[botId] : undefined
      if (botId && !bot) throw new BotError('not-found', `Bot "${botId}" not found.`)
      if (roomId && !state.rooms?.[roomId]) throw new BotError('not-found', `Group "${roomId}" not found.`)
      return scanWorkspaceSkills(targetPath, {
        signal,
        teamDir: getTeamDir(),
        dataRoots: getDataRoots(),
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
        isPrivate: bot?.private === true,
        excludeBotId: bot?.id,
        resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
      })
    },
    async scanForTarget({ botId, roomId, signal } = {}) {
      const bot = botId ? state.bots?.[botId] : undefined
      if (botId && !bot) throw new BotError('not-found', `Bot "${botId}" not found.`)
      const room = roomId ? state.rooms?.[roomId] : undefined
      if (roomId && !room) throw new BotError('not-found', `Group "${roomId}" not found.`)
      const dirs = bot
        ? resolveEffectiveBotSkillDirs(bot, room)
        : (Array.isArray(room?.skillDirs) ? room.skillDirs : [])
      const scanned = await scanMultipleSkillDirs(dirs, {
        signal,
        teamDir: getTeamDir(),
        dataRoots: getDataRoots(),
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
        isPrivate: bot?.private === true,
        excludeBotId: bot?.id,
        resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
      })
      return { skillDirs: dirs, ...scanned }
    },
  }
  services.workspaceSkills = workspaceSkills

  const envProfileEpochs = new Map()
  const envProfileCheckSeqs = new Map()
  let envCheckCounter = 0
  const bumpEnvEpoch = (profileId) => {
    envProfileEpochs.set(profileId, (envProfileEpochs.get(profileId) ?? 0) + 1)
  }

  const runtimeEnv = {
    list() {
      return Object.values(state.envProfiles ?? {}).map(item => structuredClone(item))
    },
    get(profileId) {
      const key = String(profileId ?? '').trim()
      if (!key || !Object.hasOwn(state.envProfiles ?? {}, key)) return undefined
      return structuredClone(state.envProfiles[key])
    },
    async save(rawProfile) {
      if (services.scheduler?.isReadOnly?.()) {
        throw new BotError('readonly', 'The Bot runtime is read-only.')
      }
      return serialize(async () => {
        if (closing || quarantined) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
        if (services.scheduler?.isReadOnly?.()) {
          throw new BotError('readonly', 'The Bot runtime is read-only.')
        }
        const validated = await validateEnvProfile(rawProfile, {
          teamDir: getTeamDir(),
          dataRoots: getDataRoots(),
          bots: state.bots,
          privateArchives: state.privateArchives,
          resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
        })
        const prevMap = state.envProfiles ?? {}
        const existing = Object.hasOwn(prevMap, validated.id) ? prevMap[validated.id] : undefined
        if (!existing && Object.keys(prevMap).length >= MAX_ENV_PROFILES) {
          throw new BotError('limit', `At most ${MAX_ENV_PROFILES} runtime env profiles are allowed.`)
        }
        const nextUpdatedAt = existing
          ? Math.max(validated.updatedAt, (existing.updatedAt ?? 0) + 1)
          : validated.updatedAt
        const definitionUnchanged = existing
          && JSON.stringify(existing.pathPrepend) === JSON.stringify(validated.pathPrepend)
          && JSON.stringify(existing.envVars) === JSON.stringify(validated.envVars)
          && JSON.stringify(existing.probes) === JSON.stringify(validated.probes)
        const nextProfile = definitionUnchanged && existing.lastCheck
          ? { ...validated, updatedAt: nextUpdatedAt, lastCheck: structuredClone(existing.lastCheck) }
          : { ...validated, updatedAt: nextUpdatedAt }
        await commitDirect({
          ...state,
          envProfiles: { ...prevMap, [nextProfile.id]: nextProfile },
        })
        bumpEnvEpoch(nextProfile.id)
        return structuredClone(nextProfile)
      })
    },
    async delete(profileId, { confirm } = {}) {
      if (services.scheduler?.isReadOnly?.()) {
        throw new BotError('readonly', 'The Bot runtime is read-only.')
      }
      if (confirm !== true) {
        throw new BotError('invalid', 'Deleting an env profile requires confirm: true.')
      }
      const key = String(profileId ?? '').trim()
      return serialize(async () => {
        if (closing || quarantined) throw new BotError('unavailable', 'The Bot runtime is unavailable.')
        if (services.scheduler?.isReadOnly?.()) {
          throw new BotError('readonly', 'The Bot runtime is read-only.')
        }
        const prevMap = state.envProfiles ?? {}
        if (!key || !Object.hasOwn(prevMap, key)) {
          throw new BotError('not-found', `Runtime env profile "${key}" not found.`)
        }
        const nextProfiles = { ...prevMap }
        delete nextProfiles[key]
        const nextBots = { ...state.bots }
        let clearedBots = 0
        for (const [botId, entry] of Object.entries(nextBots)) {
          if (entry?.envProfileId === key) {
            const copy = { ...entry }
            delete copy.envProfileId
            nextBots[botId] = copy
            if (entry.private !== true) clearedBots += 1
          }
        }
        const nextRooms = { ...(state.rooms ?? {}) }
        let clearedRooms = 0
        for (const [roomId, entry] of Object.entries(nextRooms)) {
          if (entry?.envProfileId === key) {
            const copy = { ...entry }
            delete copy.envProfileId
            nextRooms[roomId] = copy
            clearedRooms += 1
          }
        }
        await commitDirect({
          ...state,
          envProfiles: nextProfiles,
          bots: nextBots,
          rooms: nextRooms,
        })
        bumpEnvEpoch(key)
        return { ok: true, deleted: true, id: key, clearedBots, clearedRooms }
      })
    },
    async check(profileId, { timeoutMs, signal } = {}) {
      if (services.scheduler?.isReadOnly?.()) {
        throw new BotError('readonly', 'The Bot runtime is read-only.')
      }
      const key = String(profileId ?? '').trim()
      const target = this.get(key)
      if (!target) throw new BotError('not-found', `Runtime env profile "${key}" not found.`)
      const startEpoch = envProfileEpochs.get(key) ?? 0
      const checkSeq = ++envCheckCounter
      envProfileCheckSeqs.set(key, checkSeq)
      // Execute declarative subprocess probes outside the serialized state lock.
      const result = await checkEnvProfile(target, {
        dataRoots: getDataRoots(),
        teamDir: getTeamDir(),
        bots: structuredClone(state.bots),
        privateArchives: structuredClone(state.privateArchives ?? []),
        resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(signal ? { signal } : {}),
      })
      return serialize(async () => {
        if (closing || quarantined || services.scheduler?.isReadOnly?.()) return { ...result, stale: true }
        const prevMap = state.envProfiles ?? {}
        const current = Object.hasOwn(prevMap, key) ? prevMap[key] : undefined
        const currentEpoch = envProfileEpochs.get(key) ?? 0
        if (
          !current
          || currentEpoch !== startEpoch
          || current.updatedAt !== target.updatedAt
          || envProfileCheckSeqs.get(key) !== checkSeq
          || signal?.aborted
        ) {
          return { ...result, stale: true }
        }
        const updatedProfile = { ...current, lastCheck: result }
        await commitDirect({
          ...state,
          envProfiles: { ...prevMap, [key]: updatedProfile },
        })
        return result
      })
    },
    effectiveProfileOf(sessionId) {
      const owner = owned.get(sessionId)
      if (!owner || owner.blocked || !owner.bot) return undefined
      const map = state.envProfiles ?? {}
      if (owner.bot.envProfileId && Object.hasOwn(map, owner.bot.envProfileId)) {
        return map[owner.bot.envProfileId]
      }
      if (owner.bot.private === true) return undefined
      if (owner.groupMember && owner.room?.envProfileId && Object.hasOwn(map, owner.room.envProfileId)) {
        return map[owner.room.envProfileId]
      }
      return undefined
    },
  }
  services.runtimeEnv = runtimeEnv

  const serializedRoster = Object.freeze({
    ...roster,
    createBot: (input, opts) => serialize(() => roster.createBot(input, opts)),
    retryKickoff: (botId, opts) => serialize(() => roster.retryKickoff(botId, opts)),
    completeFirstRun: botId => serialize(() => roster.completeFirstRun(botId)),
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
    deleteEmptySection: (id, opts) => serialize(() => roster.deleteEmptySection(id, opts)),
    reorderSections: ids => serialize(() => roster.reorderSections(ids)),
    setFlags: (botId, input) => serialize(() => roster.setFlags(botId, input)),
  })

  const teamBlueprint = createTeamBlueprintService({
    ctx,
    getState: () => state,
    commitState: commitDirect,
    withStateLock: serialize,
    roster: serializedRoster,
    groups,
    extraFolders,
    runtimeConfig,
    runtimeEnv,
    workspaceSkills,
    scheduler,
    deliverMessage: ({ sessionId, requestId, text, source }) => source
      ? deliverPrompt(ctx, { sessionId, requestId, text, mode: 'queue', source, flush: true })
      : deliver(ctx, { sessionId, requestId, text, recover: false, timeoutMs: null }),
    getTeamDir,
    getDataRoots,
    warn: (msg, err) => ctx.logger?.warn?.(msg, err),
  })
  services.teamBlueprint = teamBlueprint

  const workspaceSearch = Object.freeze({
    async search(params = {}, { actorBot, room, signal } = {}) {
      const isPrivateActor = actorBot?.private === true
      const excludeBotId = isPrivateActor ? actorBot.id : undefined
      const containWithinRoot = isPrivateActor
        ? (actorBot.workDir ? await realBeyond(actorBot.workDir) : undefined)
        : undefined
      if (isPrivateActor && !containWithinRoot) {
        throw new BotError('forbidden', 'Private Bot has no dedicated working directory to search.')
      }
      let rootPath = typeof params.path === 'string' && params.path.trim()
        ? params.path.trim()
        : (typeof params.rootPath === 'string' && params.rootPath.trim() ? params.rootPath.trim() : '')
      if (!actorBot && (params.botId || params.roomId)) {
        if (params.botId) {
          if (!Object.hasOwn(state.bots ?? {}, params.botId)) {
            throw new BotError('not-found', `Bot "${params.botId}" not found.`)
          }
          const targetBot = state.bots[params.botId]
          if (targetBot?.private === true) {
            throw new BotError('forbidden', 'Access to private Bot directory refused.')
          }
          if (!rootPath) {
            rootPath = targetBot?.workDir
              ?? (targetBot?.workspaceId ? workspaceDirectoryOf(ctx, targetBot.workspaceId) : undefined)
              ?? getTeamDir()
          }
        } else if (params.roomId) {
          if (!Object.hasOwn(state.rooms ?? {}, params.roomId)) {
            throw new BotError('not-found', `Group "${params.roomId}" not found.`)
          }
          const targetRoom = state.rooms[params.roomId]
          if (!rootPath) {
            rootPath = targetRoom?.workDir ?? getTeamDir()
          }
        }
      }
      if (!rootPath && actorBot) {
        rootPath = isPrivateActor
          ? containWithinRoot
          : (actorBot.workDir
            ?? (actorBot.workspaceId ? workspaceDirectoryOf(ctx, actorBot.workspaceId) : undefined)
            ?? room?.workDir
            ?? getTeamDir())
      }
      if (!rootPath) {
        throw new BotError('invalid', 'path is required to search workspace files.')
      }
      return searchWorkspace(
        { ...params, rootPath },
        {
          dataRoots: getDataRoots(),
          teamDir: getTeamDir(),
          bots: structuredClone(state.bots),
          privateArchives: structuredClone(state.privateArchives ?? []),
          excludeBotId,
          containWithinRoot,
          resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
          signal,
        },
      )
    },
  })
  services.workspaceSearch = workspaceSearch

  const { handleHttpRequest } = createRuntimeHttpHandler({
    snapshot,
    run: actions.run,
    getRoomRelay: () => roomRelay,
    services,
  })

  const prompts = mountBotPrompts(ctx, {
    ownerOf: sessionId => owned.get(sessionId),
    isMain: botId => roster.isMain(botId),
    extraDirsOfSession: extraFolders.extraDirsOfSession,
    botOf: botId => state.bots?.[botId],
    effectiveEnvProfileOf: sid => runtimeEnv.effectiveProfileOf(sid),
  })
  const teamTools = mountBotTeamTools(ctx, {
    getState: () => state,
    ownerOf: sessionId => owned.get(sessionId),
    roster: serializedRoster,
    runtimeConfig,
    runtimeEnv,
    teamBlueprint,
    workspaceSearch,
    scheduler,
    extraFolders,
    getTeamDir,
    getDataRoots,
    botMemoryEntryCount: botId => m4Rt.botMemoryEntryCount?.(botId) ?? 0,
    needInputWorksFor: botId => handoffs?.needInputWorksFor?.(botId) ?? [],
    runningJobs: sid => services.botTasks?.runningJobs?.(sid) ?? [],
  })
  scopes = mountBotAgentScopes(ctx, sessionId => owned.get(sessionId), actions.run, {
    isMain: botId => roster.isMain(botId),
    useGlobalPrompts: prompts.globalRegistered,
    extraFolders,
    botOf: botId => state.bots?.[botId],
    getState: () => state,
    getTeamDir,
    getDataRoots,
    resolveWorkspacePath: id => workspaceDirectoryOf(ctx, id),
  })
  const offBotSkillUpdate = roster.onBotUpdate((nextBot, prevBot) => {
    const prevSkills = JSON.stringify(prevBot?.skillDirs ?? [])
    const nextSkills = JSON.stringify(nextBot?.skillDirs ?? [])
    const prevExtras = JSON.stringify(prevBot?.extraDirs ?? [])
    const nextExtras = JSON.stringify(nextBot?.extraDirs ?? [])
    const privacyChanged = prevBot?.private !== nextBot?.private
    const dirChanged = prevBot?.workDir !== nextBot?.workDir || prevExtras !== nextExtras
    if (privacyChanged || (dirChanged && (nextBot?.private === true || prevBot?.private === true))) {
      // Privacy or private-folder boundary changes can invalidate overlapping caches across other Bots.
      scopes.invalidateSkills?.()
    } else if (prevSkills !== nextSkills || prevBot?.workDir !== nextBot?.workDir) {
      scopes.invalidateSkills?.({ botId: nextBot.id })
    }
  })

  // D2 Cold Crash Recovery on startup (writer window only).
  if (!scheduler.isReadOnly()) {
    for (const [key, operation] of Object.entries(state.operations)) {
      if (operation.action === 'finishTask' && (operation.stage === 'ready' || (operation.stage === 'complete' && operation.outcome === undefined))) {
        await serialize(() => actions.recoverFinishTask(key, operation)).catch(cause => ctx.logger.warn('Bot task completion is still pending.', cause))
      }
    }
  }
  await scheduler.adoptLiveWork({
    recoverBinding: (work, opts) => botTasks.recoverPendingSessionBind(work, opts),
    reconcileTasks: keep => botTasks.reconcileTasksAfterRestart(keep),
  })
  await groups.adoptRoomWorks()
  await roomReports.settleRoomReports(undefined, { startup: true })
  await memory.recoverMemory?.().then(() => memory.pruneMemorySnapshots?.()).catch(() => {})
  await parts.heldBack?.().catch(() => {})

  return {
    snapshot,
    run: (input, signal) => actions.run(input, signal),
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
      localAgents?.dispose?.()
      if (toolNotifyTimer !== undefined) {
        clearTimeout(toolNotifyTimer)
        toolNotifyTimer = undefined
      }
      disposal = chain.then(async () => {
        listeners.clear()
        offPreviewEvent?.()
        firstRunTracker.dispose()
        snapshotRuntime.dispose()
        offWorkSettled()
        offToolResultNorm?.()
        offBotSkillUpdate?.()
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
