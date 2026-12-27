import { randomUUID } from 'node:crypto'
import { ACTIVE_TASK_STATUSES } from '../vendor/threads.js'
import { inferCancelCause, normalizeCancelCause } from '../protocol.js'
import { createBotUserMessage, deliverPrompt, isWakingMessage, readSessionEvidence, serviceOf, textOf } from './delivery.js'
import { workSignalsForWork } from './handoffs-work.js'
import { BotError } from './state.js'
import {
  REPORT_DEFAULT_LIMIT,
  REPORT_MAX_LIMIT,
  TERMINAL_TASK_STATUSES,
  extractLastReply,
} from './bot-tasks-helpers.js'

export function createBotTaskEvents({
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
  steeringInterrupts = new Map(),
  handoffing,
  pendingAutoHandoffMsgs,
  claimedAutoHandoffMsgs,
  pendingStripAutoHandoffMsgs,
  strippedEmptyTurnSessions,
  turnEndDepth,
  activeTurnEndPromises,
  deferredSettledBySession,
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
}) {
  const MAX_LOST_USER_PROMPTS = 64
  const MAX_AUTO_REPLAYED_RPC_IDS = 512
  const claimedUserBySession = new Map()
  const lostUserPrompts = new Map()
  const lostPromptRecovery = new Map()
  const lostPromptEpoch = new Map()
  const replayingLostRpcIds = new Map()
  const replayingLostTurnSessions = new Set()
  const autoReplayedRpcIds = new Set()

  function rememberAutoReplayedRpcId(rpcId) {
    if (typeof rpcId !== 'string' || rpcId === '') return
    autoReplayedRpcIds.delete(rpcId)
    autoReplayedRpcIds.add(rpcId)
    while (autoReplayedRpcIds.size > MAX_AUTO_REPLAYED_RPC_IDS) {
      autoReplayedRpcIds.delete(autoReplayedRpcIds.values().next().value)
    }
  }

  function bumpLostPromptEpoch(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    if (lostPromptRecovery.has(sessionId)) {
      lostPromptEpoch.set(sessionId, (lostPromptEpoch.get(sessionId) ?? 0) + 1)
    } else {
      lostPromptEpoch.delete(sessionId)
    }
  }

  function clearReplayingLostRpcIds(sessionId) {
    for (const [rpcId, sid] of replayingLostRpcIds) {
      if (sid === sessionId) replayingLostRpcIds.delete(rpcId)
    }
  }

  function dropLostUserPrompt(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    lostUserPrompts.delete(sessionId)
    clearReplayingLostRpcIds(sessionId)
    bumpLostPromptEpoch(sessionId)
  }

  function rememberLostUserPrompt(sessionId, items) {
    if (typeof sessionId !== 'string' || sessionId === '' || !Array.isArray(items) || items.length === 0) return
    lostUserPrompts.delete(sessionId)
    lostUserPrompts.set(sessionId, items)
    while (lostUserPrompts.size > MAX_LOST_USER_PROMPTS) {
      lostUserPrompts.delete(lostUserPrompts.keys().next().value)
    }
    bumpLostPromptEpoch(sessionId)
  }

  function clearLostUserPrompt(sessionId, { unlessRpcId } = {}) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    if (unlessRpcId !== undefined) {
      const existing = lostUserPrompts.get(sessionId)
      if (existing?.some(item => item.rpcId === unlessRpcId)) return
    }
    dropLostUserPrompt(sessionId)
  }

  async function withLostPromptRecovery(sessionId, fn) {
    const key = typeof sessionId === 'string' && sessionId !== '' ? sessionId : ''
    const previous = lostPromptRecovery.get(key) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(() => fn())
    lostPromptRecovery.set(key, run)
    try {
      return await run
    } finally {
      if (lostPromptRecovery.get(key) === run) {
        lostPromptRecovery.delete(key)
        lostPromptEpoch.delete(key)
      }
    }
  }

  async function recoverLostPrompts(sessionId, { botId, auto = false } = {}) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (!lostUserPrompts.has(sessionId) && !lostPromptRecovery.has(sessionId)) return false
    let replayedAny = false
    await withLostPromptRecovery(sessionId, async () => {
      const lost = lostUserPrompts.get(sessionId)
      if (!Array.isArray(lost) || lost.length === 0) return
      const epoch = lostPromptEpoch.get(sessionId) ?? 0
      lostUserPrompts.delete(sessionId)
      const stillHeld = () => !runtime.disposed
        && !isUnavailable()
        && (lostPromptEpoch.get(sessionId) ?? 0) === epoch
        && (!botId || botOf?.(botId)?.sessionId === sessionId)
      const replayRpcIds = new Set()
      const dispatchedReplayRpcIds = new Set()
      let nextIndex = 0
      let keptPartialTail = false
      try {
        if (!stillHeld()) return
        const agentsSvc = serviceOf(ctx, 'agents')
        const controller = serviceOf(ctx, 'sessionController')
        const agent = agentsSvc?.get?.(sessionId) ?? (await controller?.resolveAgent?.(sessionId))?.agent
        if (!agent || !stillHeld() || typeof agent.followup !== 'function') return
        for (; nextIndex < lost.length; nextIndex += 1) {
          if (!stillHeld()) break
          const item = lost[nextIndex]
          const freshRpcId = randomUUID()
          replayRpcIds.add(freshRpcId)
          replayingLostRpcIds.set(freshRpcId, sessionId)
          if (auto) rememberAutoReplayedRpcId(freshRpcId)
          await Promise.resolve(agent.followup(createBotUserMessage({
            content: item.content,
            source: { kind: 'user', rpcId: freshRpcId },
          })))
          dispatchedReplayRpcIds.add(freshRpcId)
          replayedAny = true
          if (typeof item.rpcId === 'string' && item.rpcId !== '') {
            noteReissuedPrompt?.(botId, sessionId, item.rpcId, freshRpcId)
            void sendAdmissions?.recordSendAttempt?.({
              ownerKey: botId ?? sessionId,
              sessionId,
              requestId: item.rpcId,
              promptRequestId: freshRpcId,
            })
          }
        }
      } catch (error) {
        const remaining = lost.slice(nextIndex).map(item => (auto ? { ...item, autoReplayed: true } : item))
        if (remaining.length > 0 && !lostUserPrompts.has(sessionId) && stillHeld()) {
          rememberLostUserPrompt(sessionId, remaining)
          keptPartialTail = true
        }
        throw error
      } finally {
        for (const rpcId of replayRpcIds) {
          if (!keptPartialTail || !dispatchedReplayRpcIds.has(rpcId)) replayingLostRpcIds.delete(rpcId)
        }
      }
    })
    return replayedAny
  }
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

  const offInboxClaimedRaw = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/claimed', ({ agent, message } = {}) => {
      const id = agent?.id ?? agent?.session?.id
      if (!id || !message) return
      if (message.id && pendingAutoHandoffMsgs.get(id)?.has(message.id)) {
        addSessionMsgId(claimedAutoHandoffMsgs, id, message.id)
        addSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
      }
      const source = message.source
      if (source?.kind === 'user' && Array.isArray(message.content) && message.content.length > 0) {
        const owner = ownerOf?.(id)
        if (!owner?.foreground || owner.blocked || !owner.bot) return
        const rpcId = typeof source.rpcId === 'string' && source.rpcId !== '' ? source.rpcId : undefined
        if (
          source.handoff === true
          || source.principal !== undefined
          || (rpcId !== undefined && (rpcId.startsWith('im:') || rpcId.startsWith('api:')))
        ) return
        let list = claimedUserBySession.get(id)
        if (!list) {
          if (claimedUserBySession.size >= 200) claimedUserBySession.delete(claimedUserBySession.keys().next().value)
          list = []
          claimedUserBySession.set(id, list)
        }
        const autoReplayed = rpcId !== undefined && autoReplayedRpcIds.delete(rpcId)
        if (rpcId === undefined || !list.some(item => item.rpcId === rpcId)) {
          list.push({
            rpcId,
            ...(autoReplayed ? { autoReplayed: true } : {}),
            content: message.content.map(block => (block !== null && typeof block === 'object' ? { ...block } : block)),
          })
        }
      }
    })
    : () => {}

  const offInboxDiscarded = typeof ctx.on === 'function'
    ? ctx.on('agent/inbox/discarded', ({ agent, message } = {}) => {
      const id = agent?.id ?? agent?.session?.id
      if (!id || !message) return
      if (message?.source?.kind === 'user') {
        if (typeof message.source?.rpcId === 'string') autoReplayedRpcIds.delete(message.source.rpcId)
        if (claimedUserBySession.has(id)) {
          const list = claimedUserBySession.get(id)
          const rpcId = message.source?.rpcId
          const next = rpcId !== undefined
            ? list.filter(item => item.rpcId !== rpcId)
            : list.slice(1)
          if (next.length === 0) claimedUserBySession.delete(id)
          else claimedUserBySession.set(id, next)
        }
      }
      const owner = ownerOf?.(id)
      if (!owner?.bot || !handoffing.has(owner.bot.id)) {
        deleteSessionMsgId(pendingAutoHandoffMsgs, id, message.id)
        deleteSessionMsgId(claimedAutoHandoffMsgs, id, message.id)
        deleteSessionMsgId(pendingStripAutoHandoffMsgs, id, message.id)
      }
    })
    : () => {}

  const offInboxClaimed = () => {
    offInboxClaimedRaw()
    offInboxDiscarded()
  }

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
      if (event?.type === 'user/message') {
        const src = event.data?.source
        if (src?.kind === 'user') {
          const list = claimedUserBySession.get(id)
          if (Array.isArray(list) && list.length > 0) {
            const next = src.rpcId !== undefined
              ? list.filter(item => item.rpcId !== src.rpcId)
              : list.slice(1)
            if (next.length === 0) claimedUserBySession.delete(id)
            else claimedUserBySession.set(id, next)
          }
          if (typeof src.rpcId === 'string' && src.rpcId !== '' && replayingLostRpcIds.delete(src.rpcId)) {
            replayingLostTurnSessions.add(id)
          } else {
            dropLostUserPrompt(id)
          }
        }
        return
      }
      if (event?.type === 'turn/start') {
        claimedUserBySession.delete(id)
        replayingLostTurnSessions.delete(id)
        const steerTok = steeringInterrupts.get(id)
        if (steerTok && steerTok.delivered && !delivering.has(steerTok.taskId)) {
          steeringInterrupts.delete(id)
        }
        const turnNum = event.data?.turn
        const prevStripped = strippedEmptyTurnSessions.get(id)
        if (prevStripped && Number.isInteger(turnNum) && Number.isInteger(prevStripped.turn) && prevStripped.turn !== turnNum) {
          strippedEmptyTurnSessions.delete(id)
        }
        const found = taskBySession(id)
        if (found?.task?.status === 'waiting_work') {
          queueMicrotask(() => {
            if (runtime.disposed || !scheduler?.isLiveTurn?.(id)) return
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
      const currentSession = serviceOf(ctx, 'sessions')?.get?.(id)
      const currentTurn = scheduler?.liveTurnEntry?.(id)?.turn
      if ((currentSession && currentSession !== session)
          || (Number.isInteger(currentTurn) && Number.isInteger(event.data?.turn) && currentTurn !== event.data.turn)) return
      const claimedUser = claimedUserBySession.get(id) ?? []
      claimedUserBySession.delete(id)
      const replayingLostTurn = replayingLostTurnSessions.delete(id)
      const reason = event.data?.reason
      if (reason?.kind === 'error' || reason?.kind === 'blocked') {
        if (claimedUser.length > 0) {
          rememberLostUserPrompt(id, claimedUser)
          const errCode = reason?.error?.code ?? reason?.failure?.code
          const pausedError = errCode === 'AUTH' || errCode === 'HTTP_401' || errCode === 'HTTP_403'
            || errCode === 'RATE_LIMIT' || errCode === 'QUOTA' || errCode === 'BUDGET'
            || errCode === 'CONTEXT_WINDOW_EXCEEDED' || errCode === 'REQUEST_TOO_LARGE' || errCode === 'paused'
          if (reason?.kind === 'error' && !pausedError && claimedUser.some(item => item.autoReplayed !== true)) {
            const owner = ownerOf?.(id)
            if (owner?.foreground && owner.bot && !owner.blocked && !owner.archived && !isUnavailable()) {
              queueMicrotask(() => {
                if (runtime.disposed || isUnavailable() || ownerOf?.(id)?.blocked || (lostUserPrompts.get(id)?.length ?? 0) === 0) return
                void recoverLostPrompts(id, { botId: owner.bot.id, auto: true })
                  .catch(err => warn('omnimux-bots: recovering lost prompt failed', err))
              })
            }
          }
        }
      } else if (reason?.kind === 'completed' || reason?.kind === 'yielded') {
        if (!replayingLostTurn) dropLostUserPrompt(id)
      }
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
      if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') return
      if (reason?.kind === 'aborted' && !stopPendingSessions?.has(id)) {
        const steerTok = steeringInterrupts.get(id)
        if (steerTok && steerTok.taskId === found.task.id) {
          steerTok.consumed = true
          steeringInterrupts.delete(id)
          return
        }
      }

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
    if (runtime.disposed) return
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
      if (runtime.disposed || settling.has(task.id) || delivering.has(task.id)) continue
      const sid = task.sessionId
      if (
        sid && (
          (turnEndDepth.get(sid) ?? 0) > 0
          || scheduler?.isLiveTurn?.(sid)
          || (scheduler?.activeClaims?.has(sid) && serviceOf(ctx, 'agents')?.get?.(sid)?.status === 'running')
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
      if (runtime.disposed || isUnavailable() || !hasCoordDb()) return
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
    if (runtime.disposed) return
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
    await sendAdmissions?.flush?.()
  }

  async function handleTaskTurnEnd(bot, task, reason, { strippedEmptyTurn = false } = {}) {
    if (runtime.disposed || settling.has(task.id) || delivering.has(task.id)) return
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
    if (abortedTurn) {
      const steerTok = steeringInterrupts.get(currentTask.sessionId)
      if (steerTok && steerTok.taskId === currentTask.id && !stopPendingSessions?.has(currentTask.sessionId)) {
        steerTok.consumed = true
        steeringInterrupts.delete(currentTask.sessionId)
        return
      }
    }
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
        const liveAgent = serviceOf(ctx, 'agents')?.get?.(sid)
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
        const signals = hasCoordDb() ? workSignalsForWork(coordDb(), taskWorkIdOf(task)) : {}
        const cancelCause = normalizeCancelCause(task.cancelCause)
          ?? (task.status === 'stopped'
            ? (signals.cancelCause ?? inferCancelCause({ reason: task.error, hasParent: Boolean(task.parentWorkId) }))
            : undefined)
        const askState = ACTIVE_TASK_STATUSES.has(task.status) ? signals.askState : undefined
        const model = bot.appliedModel ?? bot.model
        const effort = bot.appliedEffort ?? bot.effort
        const liveTurn = task.status === 'running' && task.sessionId
          ? scheduler?.liveTurnEntry?.(task.sessionId)
          : undefined
        const turnStartedAt = Number.isFinite(liveTurn?.since) ? liveTurn.since : undefined
        const jobCount = ACTIVE_TASK_STATUSES.has(task.status) && task.sessionId
          ? (runningJobs?.(task.sessionId)?.length ?? 0)
          : 0
        const liveTool = task.status === 'running' && task.sessionId
          ? scheduler?.activeToolOfSession?.(task.sessionId)
          : undefined
        out.push({
          id: task.id,
          botId: bot.id,
          sessionId: task.sessionId,
          title: task.title,
          status: task.status,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
          ...(jobCount > 0 ? { runningJobCount: jobCount } : {}),
          ...(liveTool ? { liveTool } : {}),
          ...(cancelCause ? { cancelCause } : {}),
          ...(askState ? { askState } : {}),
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

  return {
    offInboxInserted,
    offInboxClaimed,
    offInboxDiscarded,
    offAutoHandoffPreStep,
    offTaskTurnEnd,
    reconcileSettledWork,
    offWorkSettled,
    offWorkHeld,
    flushSettled,
    reconcileTasksAfterRestart,
    tasksView,
    readTaskReportContent,
    recoverLostPrompts,
    clearLostUserPrompt,
    hasLostUserPrompts: sessionId => (lostUserPrompts.get(sessionId)?.length ?? 0) > 0,
    clearLostPromptState() {
      claimedUserBySession.clear()
      lostUserPrompts.clear()
      lostPromptRecovery.clear()
      lostPromptEpoch.clear()
      replayingLostRpcIds.clear()
      replayingLostTurnSessions.clear()
      autoReplayedRpcIds.clear()
    },
  }
}
