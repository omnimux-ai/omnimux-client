import { randomUUID } from 'node:crypto'
import { foregroundAddress, pushThreadPart, resolveLogicalSession, taskAddress } from '../vendor/threads.js'
import { mountBotAgentScopes } from './agent-scopes.js'
import { deliver, flushNativeSession, hasPendingNativeInput, provisionSession, resolveWorkspace } from './sessions.js'
import { BotError, botDomain, findBot, hash, indexSessions, parseInput } from './state.js'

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
  return { sessionId }
}

function mint(kind) {
  return `${kind}-${randomUUID()}`
}

export async function createBotRuntime(ctx) {
  const domain = await ctx.storageDomain.open(botDomain)
  try {
    return mountRuntime(ctx, domain)
  } catch (cause) {
    await domain.close()
    throw cause
  }
}

function mountRuntime(ctx, domain) {
  let state = domain.global.get()
  let owned = indexSessions(state)
  let quarantined = false
  let closing = false
  let chain = Promise.resolve()
  let disposal
  const closingParts = new Set()
  const listeners = new Set()
  const runnerSignal = new AbortController().signal

  function snapshot() {
    if (quarantined) throw new BotError('unavailable', 'Bot storage must be reopened.')
    return {
      revision: state.revision,
      bots: structuredClone(Object.values(state.bots)),
      ownedSessionIds: [...owned.keys()],
      blockedSessionIds: [...owned].filter(([, owner]) => owner.blocked).map(([sessionId]) => sessionId),
    }
  }

  async function save(key, operation, bots = state.bots) {
    const next = {
      revision: state.revision + 1, bots, operations: { ...state.operations, [key]: operation },
    }
    const nextOwned = indexSessions(next)
    try {
      await domain.global.set(next)
    } catch (cause) {
      if (cause?.code === 'unknown-state') {
        quarantined = true
        owned = new Map([...owned, ...nextOwned])
      }
      throw new BotError('unavailable', 'Bot storage could not commit this change.', { cause })
    }
    state = next
    owned = nextOwned
    scopes.attach(ctx.agents.get(operation.sessionId))
    for (const listener of listeners) {
      try {
        listener(snapshot())
      } catch {
        ctx.logger.warn('A Bot snapshot subscriber failed.')
      }
    }
  }

  function requireIdle(agent, pending = false) {
    if (pending || agent?.status === 'running' || agent?.inbox.nextTurn.length || agent?.inbox.nextStep.length) {
      throw new BotError('busy', 'Wait for the current task session to settle.')
    }
  }

  async function saveClosingPart(key, operation, bot, closedSessionId, signal) {
    let agent = ctx.agents.get(closedSessionId)
    requireIdle(agent)
    // Keep admission closed until both the native log and Bot state are durable.
    closingParts.add(closedSessionId)
    try {
      if (!agent) {
        const pending = await hasPendingNativeInput(ctx, closedSessionId, signal)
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
    await deliver(ctx, { sessionId: operation.sessionId, requestId: `omnimux-bot:${key}`, text, recover }, runnerSignal)
    const complete = { ...operation, stage: 'complete' }
    await save(key, complete)
    return receipt(complete)
  }

  async function provision(input, key, operation, fingerprint, signal) {
    const bot = input.action === 'createBot' ? undefined : findBot(state, input.botId)
    const workspaceId = bot?.workspaceId ?? input.workspaceId
    const task = input.action === 'nextPart' ? findTask(bot, input.taskId) : undefined
    if (task) {
      currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
      const live = ctx.agents.get(task.sessionId)
      const pending = !live && await hasPendingNativeInput(ctx, task.sessionId, operation ? runnerSignal : signal)
      requireIdle(live ?? ctx.agents.get(task.sessionId), pending)
    }

    if (!operation) {
      await resolveWorkspace(ctx, workspaceId)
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
      const title = input.name ?? input.title ?? task.title
      try {
        await provisionSession(ctx, { sessionId, workspaceId, title }, runnerSignal)
      } catch (cause) {
        if (cause?.code === 'conflict') await save(key, { ...operation, stage: 'invalidated' })
        throw cause
      }
      const nextBot = bot ? structuredClone(bot) : {
        id: botId, name: input.name, workspaceId, sessionId, segments: [], tasks: [],
      }
      if (input.action === 'createTask') {
        nextBot.tasks.push({ id: taskId, title: input.title, sessionId, segments: [], status: 'waiting_work' })
      }
      operation = { ...operation, stage: input.brief === undefined ? 'complete' : 'ready' }
      if (task) {
        const segment = { sessionId: task.sessionId, endedAt: Date.now() }
        if (!pushThreadPart(nextBot, task.sessionId, sessionId, segment)) {
          throw new BotError('stale', 'The task session could not be replaced.')
        }
        await saveClosingPart(key, operation, nextBot, task.sessionId, runnerSignal)
      } else {
        await save(key, operation, { ...state.bots, [botId]: nextBot })
      }
    }
    if (operation.stage === 'complete') return receipt(operation)
    if (operation.stage === 'ready') {
      currentSession(state, findBot(state, botId), logicalAddress, sessionId)
    }
    return post(key, operation, input.brief)
  }

  function finishTask(input, key, fingerprint, signal) {
    const bot = findBot(state, input.botId)
    const task = findTask(bot, input.taskId)
    const sessionId = currentSession(state, bot, taskAddress(task.id), input.expectedSessionId)
    const tasks = bot.tasks.map(entry => entry === task ? { ...entry, status: 'done' } : entry)
    const operation = {
      action: input.action, fingerprint, stage: 'complete', botId: bot.id, taskId: task.id,
      logicalAddress: taskAddress(task.id), sessionId,
    }
    signal?.throwIfAborted()
    return saveClosingPart(key, operation, { ...bot, tasks }, sessionId, signal).then(() => receipt(operation))
  }

  function send(input, key, fingerprint, operation, signal) {
    if (!operation || operation.stage === 'ready') {
      const bot = findBot(state, input.botId)
      const sessionId = currentSession(state, bot, input.logicalAddress, input.expectedSessionId)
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
    const prior = state.operations[key]
    if (prior && prior.fingerprint !== fingerprint) {
      throw new BotError('conflict', 'This request identity was already used for different Bot work.')
    }
    if (prior?.stage === 'complete') return receipt(prior)
    if (prior?.stage === 'invalidated') throw new BotError('conflict', 'The reserved Bot session could not be verified.')
    switch (input.action) {
      case 'createBot':
      case 'createTask':
      case 'nextPart':
        return provision(input, key, prior, fingerprint, signal)
      case 'finishTask':
        return finishTask(input, key, fingerprint, signal)
      case 'send':
        return send(input, key, fingerprint, prior, signal)
    }
  }

  async function run(input, signal, sourceAgent) {
    const parsed = parseInput(input)
    const queued = chain.then(() => execute(parsed, signal, sourceAgent))
    // A detached caller does not cancel a reservation, and a rejected mutation
    // must not poison the admission chain for later callers.
    chain = queued.then(() => undefined, () => undefined)
    try {
      return await queued
    } catch (cause) {
      if (cause instanceof BotError || (signal?.aborted && cause === signal.reason)) throw cause
      throw new BotError('unavailable', 'The Bot session operation failed.', { cause })
    }
  }

  function inputBlocked(sessionId) {
    const owner = owned.get(sessionId)
    return closingParts.has(sessionId) || Boolean(owner && (owner.blocked || quarantined))
  }

  // The pinned Session resolves dispatch callbacks synchronously before log.push.
  // Rejecting there preserves the native prompt receipt and attachment rollback semantics.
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
  const scopes = mountBotAgentScopes(ctx, sessionId => owned.get(sessionId), run)

  return {
    snapshot,
    run: (input, signal) => run(input, signal),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      if (disposal) return disposal
      closing = true
      disposal = chain.then(async () => {
        listeners.clear()
        scopes.close()
        offStep()
        offInput()
        await domain.close()
      })
      return disposal
    },
  }
}
