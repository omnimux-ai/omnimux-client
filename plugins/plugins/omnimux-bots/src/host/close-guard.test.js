import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createBotRuntime } from './index.js'

function createCloseGuardFixture(t) {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-close-guard-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))
  const projectDir = join(dshHome, 'project')
  mkdirSync(projectDir, { recursive: true })

  const state = {
    saved: undefined,
    controllers: new Map(),
    live: new Map(),
    persisted: new Map(),
    handlers: new Map(),
    rootTools: new Map(),
  }

  class NativeSession {
    append(type, data) {
      append(this, type, data)
    }
  }

  function append(session, type, data) {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const listener of state.handlers.get('internal/dispatch') ?? []) {
      listener('emit', 'session/event', [session, event])
    }
    for (const listener of state.handlers.get('session/event') ?? []) {
      listener(session, event)
    }
    session.events.push(event)
  }

  function resume(session) {
    if (state.controllers.has(session.header.id)) return state.controllers.get(session.header.id)
    const id = session.header.id
    session = Object.assign(new NativeSession(), session, { id })
    const agent = {
      id,
      session,
      status: 'idle',
      activeTurn: undefined,
      inbox: { nextTurn: [], nextStep: [] },
      whenIdle: async () => {},
      cancel(reason, { keepInbox = true } = {}) {
        const wasRunning = agent.status === 'running'
        const turn = agent.activeTurn
        agent.status = 'idle'
        agent.activeTurn = undefined
        if (!keepInbox) {
          agent.inbox.nextTurn.length = 0
          agent.inbox.nextStep.length = 0
        }
        if (wasRunning && Number.isInteger(turn)) {
          append(agent.session, 'turn/end', { turn, reason: { kind: 'aborted', reason } })
        }
      },
    }
    state.controllers.set(id, agent)
    state.live.set(id, session)
    return agent
  }

  const ctx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      return undefined
    },
    logger: { warn() {} },
    tools: {
      register(definition, options) {
        state.rootTools.set(definition.name, { definition, options })
        return () => state.rootTools.delete(definition.name)
      },
    },
    on(event, listener, opts) {
      const list = state.handlers.get(event) ?? []
      state.handlers.set(event, list)
      if (opts?.prepend) list.unshift(listener)
      else list.push(listener)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    agents: { get: id => state.controllers.get(id), list: () => [...state.controllers.values()] },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(state.saved ?? spec.global.initial),
            async set(snapshot) {
              state.saved = spec.global.schema.parse(structuredClone(snapshot))
            },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': projectDir }),
    sessions: {
      get: id => state.live.get(id),
      async flush(session) {
        state.persisted.set(session.header.id, structuredClone(session))
        return true
      },
    },
    sessionQuery: {
      async observeSession(id) {
        const s = state.live.get(id) ?? state.persisted.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: state.live.has(id) ? 'live' : 'prepared', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const session = { header: { id: sessionId, cwd, isSeeded: false }, events: [] }
        state.persisted.set(sessionId, structuredClone(session))
        resume(session)
        return { sessionId }
      },
      async resolveAgent(id) {
        return { agent: resume(structuredClone(state.persisted.get(id))) }
      },
      async rename() {},
      async prompt(input) {
        const session = state.live.get(input.sessionId) ?? resume(structuredClone(state.persisted.get(input.sessionId))).session
        append(session, 'agent/inbox/spliced', {
          target: input.mode === 'steer' ? 'next-step' : 'next-turn',
          start: 0,
          inserted: [{ id: input.requestId, content: input.content, source: { kind: 'user', rpcId: input.requestId } }],
        })
        return { accepted: true }
      },
    },
  }

  async function triggerApproval(agent, { toolName = 'edit_file', reason = 'Edit config' } = {}) {
    const chain = [...(state.handlers.get('approval/request') ?? [])]
    const request = { agent, toolName, reason, signal: new AbortController().signal }
    const next = () => Promise.resolve('allowed-once')
    agent.status = 'running'
    try {
      return await chain.reduceRight((acc, fn) => () => fn(request, acc), next)()
    } finally {
      agent.status = 'idle'
    }
  }

  return { ctx, state, triggerApproval }
}

test('Close Guard blocks finishTask on open calls, required waits, and pending approvals, then allows after settlement', async t => {
  const f = createCloseGuardFixture(t)
  const runtime = await createBotRuntime(f.ctx)
  t.after(() => runtime.close())

  const bot = await runtime.run({ action: 'createBot', requestId: 'b1', name: 'Lead', workspaceId: 'ws-1' })
  const helper = await runtime.run({ action: 'createBot', requestId: 'b2', name: 'Helper', workspaceId: 'ws-1' })
  const task = await runtime.run({ action: 'createTask', requestId: 't1', botId: bot.botId, title: 'Parent task' })
  const workId = `task:${task.taskId}`
  const db = runtime.scheduler.coordDb
  db.createWork({
    workId,
    botId: bot.botId,
    kind: 'task',
    logicalAddress: workId,
    sessionId: task.sessionId,
    status: 'running',
    title: 'Parent task',
  })

  // 1. Open delegated call blocks finishTask
  const childWorkId = 'w_child_1'
  db.createWork({
    workId: childWorkId,
    botId: helper.botId,
    kind: 'task',
    originKind: 'bot',
    logicalAddress: `foreground:${helper.botId}`,
    sessionId: helper.sessionId,
    status: 'running',
    title: 'Subtask A',
  })
  const callRes = db.createCall({
    parentWorkId: workId,
    childWorkId,
    callerBotId: bot.botId,
    calleeBotId: helper.botId,
    initialMessage: { kind: 'request', senderBotId: bot.botId, bodyPreview: 'Do work' },
  })
  const errCall = await runtime.run({
    action: 'finishTask',
    requestId: 'fin-1',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
  }).then(() => null, err => err)
  assert.equal(errCall?.code, 'busy')
  assert.equal(errCall?.details?.kind, 'close_guard')
  assert.equal(errCall?.details?.openCalls.length, 1)
  assert.equal(errCall?.details?.openCalls[0].childWorkId, childWorkId)

  // Settle child call -> openCalls clears, now test required wait
  db.settleWork({ workId: childWorkId, outcome: 'done', force: true, summary: 'Finished' })
  const wait = db.addWait({ workId, kind: 'user_question', targetId: 'ext-1', required: true }).wait
  const errWait = await runtime.run({
    action: 'finishTask',
    requestId: 'fin-2',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
  }).then(() => null, err => err)
  assert.equal(errWait?.code, 'busy')
  assert.equal(errWait?.details?.openWaits.length, 1)
  assert.equal(errWait?.details?.openWaits[0].waitId, wait.waitId)

  // Resolve wait -> openWaits clears, now test pending approval
  db.resolveWait({ waitId: wait.waitId, status: 'resolved', resolution: { ok: true }, wake: false })
  const taskAgent = f.state.controllers.get(task.sessionId)
  const approvalPromise = f.triggerApproval(taskAgent, { toolName: 'bash', reason: 'Run deploy' })
  assert.equal(taskAgent.status, 'running')
  const errApproval = await runtime.run({
    action: 'finishTask',
    requestId: 'fin-3',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
  }).then(() => null, err => err)
  assert.equal(errApproval?.code, 'busy')
  assert.equal(errApproval?.details?.kind, 'close_guard')
  assert.equal(errApproval?.details?.pendingApprovals.length, 1)
  assert.equal(errApproval?.details?.pendingApprovals[0].toolName, 'bash')

  // Allow approval -> finishTask succeeds cleanly without force
  const approvalId = runtime.approvals.approvalsView()[0].id
  runtime.approvals.resolveApproval(approvalId, 'allowed-once')
  assert.equal(await approvalPromise, 'allowed-once')
  assert.equal(taskAgent.status, 'idle')

  const finished = await runtime.run({
    action: 'finishTask',
    requestId: 'fin-4',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
  })
  assert.equal(finished.sessionId, task.sessionId)
  assert.equal(db.getWork(workId).status, 'done')
})

test('Close Guard force:true cascades cancellation to pending approvals, open child calls, and active child tasks without deadlocking', async t => {
  const f = createCloseGuardFixture(t)
  const runtime = await createBotRuntime(f.ctx)
  t.after(() => runtime.close())

  const bot = await runtime.run({ action: 'createBot', requestId: 'b1', name: 'Lead', workspaceId: 'ws-1' })
  const helper = await runtime.run({ action: 'createBot', requestId: 'b2', name: 'Helper', workspaceId: 'ws-1' })
  const task = await runtime.run({ action: 'createTask', requestId: 't1', botId: bot.botId, title: 'Parent task' })
  const workId = `task:${task.taskId}`
  const db = runtime.scheduler.coordDb
  db.createWork({
    workId,
    botId: bot.botId,
    kind: 'task',
    logicalAddress: workId,
    sessionId: task.sessionId,
    status: 'waiting',
    title: 'Parent task',
  })

  // Open child call
  const childWorkId = 'w_child_2'
  db.createWork({
    workId: childWorkId,
    botId: helper.botId,
    kind: 'task',
    originKind: 'bot',
    logicalAddress: `foreground:${helper.botId}`,
    sessionId: helper.sessionId,
    status: 'waiting',
    title: 'Subtask B',
  })
  db.createCall({
    parentWorkId: workId,
    childWorkId,
    callerBotId: bot.botId,
    calleeBotId: helper.botId,
    initialMessage: { kind: 'request', senderBotId: bot.botId, bodyPreview: 'Running' },
  })
  // Open active child task linked via parentWorkId
  const childTask = await runtime.run({ action: 'createTask', requestId: 't2', botId: bot.botId, title: 'Child task' })
  // Inject parentWorkId and active waiting_work state before simulated host restart
  const nextState = structuredClone(f.state.saved)
  const storedChild = nextState.bots[bot.botId].tasks.find(item => item.id === childTask.taskId)
  storedChild.parentWorkId = workId
  storedChild.status = 'waiting_work'
  f.state.saved = nextState
  await runtime.close()
  const runtime2 = await createBotRuntime(f.ctx)
  t.after(() => runtime2.close())

  const taskAgent = await f.ctx.sessionController.resolveAgent(task.sessionId).then(r => r.agent)
  taskAgent.activeTurn = 1
  taskAgent.session.append('turn/start', { turn: 1 })
  taskAgent.session.append('user/message', {
    id: 'msg-parent-turn-1',
    source: { kind: 'omnimux-bots', coordWorkId: workId, idempotencyKey: 'parent-k1' },
    content: [{ type: 'text', text: 'Run parent turn' }],
  })
  const approvalPromise = f.triggerApproval(taskAgent, { toolName: 'write_file', reason: 'Write file' })
  taskAgent.inbox.nextTurn.push({ id: 'queued-1', content: [{ type: 'text', text: 'pending turn' }] })
  assert.equal(taskAgent.status, 'running')

  // Without force: blocked by close_guard even when agent.status === 'running'
  const blockedErr = await runtime2.run({
    action: 'finishTask',
    requestId: 'fin-block',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
  }).then(() => null, err => err)
  assert.equal(blockedErr?.code, 'busy')
  assert.equal(blockedErr?.details?.kind, 'close_guard')
  assert.equal(blockedErr?.details?.openCalls.length, 1)
  assert.equal(blockedErr?.details?.pendingApprovals.length, 1)
  assert.equal(blockedErr?.details?.activeChildTasks.length, 1)

  // With force:true -> cancels pending approval & active turn, passes saveClosingPart, cascades stop, settles done
  const forced = await runtime2.run({
    action: 'finishTask',
    requestId: 'fin-force',
    botId: bot.botId,
    taskId: task.taskId,
    expectedSessionId: task.sessionId,
    force: true,
  })
  assert.equal(forced.sessionId, task.sessionId)
  assert.equal(await approvalPromise, 'cancelled')
  assert.equal(taskAgent.status, 'idle')
  assert.equal(taskAgent.inbox.nextTurn.length, 0)
  assert.equal(runtime2.scheduler.coordDb.getWork(childWorkId).status, 'stopped')
  assert.equal(runtime2.scheduler.coordDb.getWork(workId).status, 'done')
  const latestChild = f.state.saved.bots[bot.botId].tasks.find(item => item.id === childTask.taskId)
  assert.equal(latestChild.status, 'stopped')
})
