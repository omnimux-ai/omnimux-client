import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { createHandoffsService } from './handoffs.js'
import { createBotRuntime } from './index.js'
import { createRuntimeConfig } from './runtime-config.js'

function createWave3RuntimeHarness(t, { permissionPresets, approval, sandboxPolicy } = {}) {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-wave3-rt-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))
  const projectDir = join(dshHome, 'project')
  mkdirSync(projectDir, { recursive: true })

  const state = {
    saved: undefined,
    controllers: new Map(),
    live: new Map(),
    persisted: new Map(),
    handlers: new Map(),
    tools: new Map(),
    activeJobsBySession: new Map(),
    killedJobs: [],
    prompts: [],
    cancelCalls: [],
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

  function emitTurn(sessionId, type, data) {
    const session = state.live.get(sessionId)
    assert.ok(session, `Expected live session ${sessionId}`)
    append(session, type, data)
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
      inbox: {
        nextTurn: [],
        nextStep: [],
        remove(msgId) {
          for (const bucket of [this.nextStep, this.nextTurn]) {
            const idx = bucket.findIndex(item => item?.id === msgId)
            if (idx !== -1) {
              bucket.splice(idx, 1)
              return true
            }
          }
          return false
        },
      },
      steer(msg, opts) {
        state.prompts.push({ sessionId: id, mode: 'steer', msg, opts })
        agent.inbox.nextStep.push(msg)
        append(agent.session, 'agent/inbox/spliced', { target: 'next-step', inserted: [msg] })
      },
      followup(msg, opts) {
        state.prompts.push({ sessionId: id, mode: 'queue', msg, opts })
        agent.inbox.nextTurn.push(msg)
        append(agent.session, 'agent/inbox/spliced', { target: 'next-turn', inserted: [msg] })
      },
      whenIdle: async () => {},
      async cancel(reason, opts = { keepInbox: true }) {
        const keepInbox = opts?.keepInbox !== false
        state.cancelCalls.push({ sessionId: id, reason, opts: { ...opts, keepInbox } })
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
      if (name === 'jobs') {
        return {
          list: sid => state.activeJobsBySession.get(sid) ?? [],
          kill: (jobId, sid, reason) => {
            state.killedJobs.push({ jobId, sid, reason })
            state.activeJobsBySession.set(
              sid,
              (state.activeJobsBySession.get(sid) ?? []).filter(job => job.id !== jobId),
            )
          },
        }
      }
      if (name === 'permissionPresets') return permissionPresets
      if (name === 'approval') return approval
      if (name === 'sandboxPolicy') return sandboxPolicy
      return undefined
    },
    logger: { warn() {} },
    tools: {
      register(def, opts) {
        state.tools.set(def.name, { def, opts })
        return () => state.tools.delete(def.name)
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
        return {
          ...structuredClone(s),
          header: s.header,
          source: state.live.has(id) ? 'live' : 'prepared',
          inheritedEventCount: 0,
          [Symbol.dispose]() {},
        }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const session = { id: sessionId, header: { id: sessionId, cwd, isSeeded: false }, events: [] }
        state.persisted.set(sessionId, structuredClone(session))
        resume(session)
        return { sessionId }
      },
      async resolveAgent(id) {
        const live = state.controllers.get(id)
        if (live) return { agent: live }
        return { agent: resume(structuredClone(state.persisted.get(id))) }
      },
      async rename() {},
      async prompt(input) {
        state.prompts.push(input)
        const s = state.live.get(input.sessionId)
        if (s) {
          s.events.push({
            seq: s.events.length,
            type: 'agent/inbox/spliced',
            data: {
              target: input.mode === 'steer' ? 'next-step' : 'next-turn',
              inserted: [{ id: input.requestId, content: input.content, source: { kind: 'user', rpcId: input.requestId } }],
            },
          })
          const agent = state.controllers.get(input.sessionId)
          if (agent) {
            const targetBucket = input.mode === 'steer' ? agent.inbox.nextStep : agent.inbox.nextTurn
            targetBucket.push({ id: input.requestId, content: input.content })
          }
        }
        return { accepted: true }
      },
      async cancel({ sessionId }) {
        await state.controllers.get(sessionId)?.cancel({ kind: 'user' }, { keepInbox: false })
        return true
      },
    },
  }

  return { ctx, state, emitTurn }
}

test('W3-2: mode interrupt cancels only active turn with keepInbox, preserves jobs, absorbs aborted turn/end, and settles next turn done', async t => {
  const { ctx, state, emitTurn } = createWave3RuntimeHarness(t)
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const { botId } = await runtime.run({ action: 'createBot', requestId: 'w3-c-bot', name: 'Chief', workspaceId: 'ws-1', main: true })
  const { taskId, sessionId: taskSid } = await runtime.run({ action: 'createTask', requestId: 'w3-c-task', botId, title: 'Long Audit' })

  const agent = state.controllers.get(taskSid)
  agent.status = 'running'
  agent.activeTurn = 1
  state.activeJobsBySession.set(taskSid, [{ id: 'job-dev-server', command: 'npm run dev' }])
  emitTurn(taskSid, 'turn/start', { turn: 1 })

  // 1. Interrupt active turn while keeping running shell jobs and inbox
  const interruptRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `tasks/${taskId}/send`,
    body: { text: 'Switch focus to API tests', mode: 'interrupt', requestId: 'req-int-1' },
  })
  assert.equal(interruptRes.taskId, taskId)
  assert.equal(interruptRes.mode, 'interrupt')
  assert.equal(interruptRes.interruptedTurn, true)

  assert.equal(state.cancelCalls.length, 1)
  assert.deepEqual(state.cancelCalls[0].opts, { keepInbox: true })
  assert.equal(state.killedJobs.length, 0)
  assert.equal((state.activeJobsBySession.get(taskSid) ?? []).length, 1)

  const sentPrompt = state.prompts.at(-1)
  assert.equal(sentPrompt.mode, 'steer')
  assert.equal(sentPrompt.msg.content[0].text, 'Switch focus to API tests')
  assert.ok(agent.inbox.nextStep.length >= 1)

  await new Promise(r => setTimeout(r, 10))
  const midTask = runtime.snapshot().tasks.find(item => item.id === taskId)
  assert.equal(midTask.status, 'running')

  // 2. Subsequent turn consumes inbox, shell job finishes cleanly, and turn/end completed settles done
  agent.inbox.nextStep.length = 0
  agent.inbox.nextTurn.length = 0
  state.activeJobsBySession.delete(taskSid)
  agent.status = 'running'
  agent.activeTurn = 2
  emitTurn(taskSid, 'turn/start', { turn: 2 })
  emitTurn(taskSid, 'assistant/message', { message: { content: [{ type: 'text', text: 'API tests done.' }] } })
  agent.status = 'idle'
  agent.activeTurn = undefined
  emitTurn(taskSid, 'turn/end', { turn: 2, reason: { kind: 'completed' } })

  await new Promise(r => setTimeout(r, 20))
  const doneTask = runtime.snapshot().tasks.find(item => item.id === taskId)
  assert.equal(doneTask.status, 'done')
})

test('W3-2: queue/steer modes, invalid mode validation, async aborted turn absorption, and explicit stopTask clearing', async t => {
  const { ctx, state, emitTurn } = createWave3RuntimeHarness(t)
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const { botId } = await runtime.run({ action: 'createBot', requestId: 'w3-c2-bot', name: 'Planner', workspaceId: 'ws-1', main: true })
  const fgSid = runtime.snapshot().bots.find(b => b.id === botId).sessionId
  const fgAgent = state.controllers.get(fgSid)

  const { taskId, sessionId: taskSid } = await runtime.run({ action: 'createTask', requestId: 'w3-c2-task', botId, title: 'Worker' })
  const taskAgent = state.controllers.get(taskSid)
  taskAgent.status = 'running'
  taskAgent.activeTurn = 1
  emitTurn(taskSid, 'turn/start', { turn: 1 })

  // Invalid modes rejected over HTTP and direct API
  await assert.rejects(
    () => runtime.handleHttpRequest({
      method: 'POST',
      subpath: `tasks/${taskId}/send`,
      body: { text: 'Bad', mode: 123 },
    }),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => runtime.handleHttpRequest({
      method: 'POST',
      subpath: `tasks/${taskId}/send`,
      body: { text: 'Bad', mode: 'explode' },
    }),
    { code: 'invalid' },
  )

  // Queue & steer modes do NOT trigger cancel
  const qRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `tasks/${taskId}/send`,
    body: { text: 'Next check', mode: 'queue', requestId: 'req-q-1' },
  })
  assert.equal(qRes.mode, 'queue')
  assert.equal(state.prompts.at(-1).mode, 'queue')
  assert.equal(state.cancelCalls.length, 0)

  const sRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `tasks/${taskId}/send`,
    body: { text: 'Nudge', mode: 'steer', requestId: 'req-s-1' },
  })
  assert.equal(sRes.mode, 'steer')
  assert.equal(state.prompts.at(-1).mode, 'steer')
  assert.equal(state.cancelCalls.length, 0)

  // Async aborted turn/end arriving AFTER interrupt turn/end suppression still leaves task running
  let holdAbort = true
  const origCancel = taskAgent.cancel.bind(taskAgent)
  taskAgent.cancel = async (reason, opts) => {
    state.cancelCalls.push({ sessionId: taskSid, reason, opts: { ...opts, keepInbox: opts?.keepInbox !== false } })
    taskAgent.status = 'idle'
    taskAgent.activeTurn = undefined
    if (!holdAbort) {
      await origCancel(reason, opts)
    }
  }

  const sendTool = state.tools.get('omnimux_bot_task_send')?.def
  const modeSchema = sendTool?.parameters?.properties?.mode ?? sendTool?.parameters?.mode
  assert.ok(modeSchema?.enum?.includes('interrupt'))
  const toolReply = await sendTool.execute(
    { task: taskId, text: 'Redirect via tool', mode: 'interrupt' },
    { agent: fgAgent, token: Symbol('call-1') },
  )
  assert.match(toolReply, /Worker/)
  assert.equal(state.cancelCalls.at(-1).opts.keepInbox, true)

  // Now simulate delayed turn/end aborted arriving asynchronously after deliverToTask finished
  emitTurn(taskSid, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } })
  await new Promise(r => setTimeout(r, 15))
  assert.equal(runtime.snapshot().tasks.find(item => item.id === taskId).status, 'running')

  // Next turn starts (clears steering token), then explicit stopTask settles stopped and clears jobs
  taskAgent.cancel = origCancel
  taskAgent.status = 'running'
  taskAgent.activeTurn = 2
  emitTurn(taskSid, 'turn/start', { turn: 2 })
  state.activeJobsBySession.set(taskSid, [{ id: 'job-bg-1', command: 'tail -f' }])

  await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `tasks/${taskId}/stop`,
    body: { reason: 'User stop' },
  })
  await new Promise(r => setTimeout(r, 15))
  const stoppedTask = runtime.snapshot().tasks.find(item => item.id === taskId)
  assert.equal(stoppedTask.status, 'stopped')
  assert.equal(state.killedJobs.length, 1)
  assert.equal(state.cancelCalls.at(-1).opts.keepInbox, false)
})

test('W3-3: listPermissionPresets exposes defaultPresetName from catalog, resolve, and fallback', async t => {
  const { ctx } = createWave3RuntimeHarness(t, {
    permissionPresets: {
      catalog: () => ({
        defaultPreset: 'workspace-write',
        options: [
          { value: 'read-only', name: '只读沙盒' },
          { value: 'workspace-write', name: '工作区可写' },
        ],
      }),
      resolve: value => ({ value, name: value === 'workspace-write' ? '工作区可写' : value }),
    },
  })
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const permRes = await runtime.handleHttpRequest({ method: 'GET', subpath: 'permissions' })
  assert.equal(permRes.defaultPreset, 'workspace-write')
  assert.equal(permRes.defaultPresetName, '工作区可写')

  const catRes = await runtime.handleHttpRequest({ method: 'GET', subpath: 'catalogs' })
  assert.equal(catRes.permissions.defaultPreset, 'workspace-write')
  assert.equal(catRes.permissions.defaultPresetName, '工作区可写')

  // Fallback via resolve() and raw defaultPreset when omitted from catalog options
  const resolveRc = createRuntimeConfig({
    get: name => (name === 'permissionPresets'
      ? {
          defaultPreset: 'hidden-default',
          names: ['read-only'],
          resolve: preset => (preset === 'hidden-default' ? { name: 'Resolved Preset Name' } : undefined),
        }
      : undefined),
  }, { getState: () => ({}) })
  assert.equal(resolveRc.listPermissionPresets().defaultPresetName, 'Resolved Preset Name')

  const rawFallbackRc = createRuntimeConfig({
    get: name => (name === 'permissionPresets'
      ? { defaultPreset: 'custom-slug', names: ['custom-slug'] }
      : undefined),
  }, { getState: () => ({}) })
  assert.equal(rawFallbackRc.listPermissionPresets().defaultPresetName, 'custom-slug')
})

test('W3-3: waitingView enriches call and approval waits with kind, ref, sessionId, title, and since', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-w3-wait-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openCoordinationDb({ path: join(dir, 'coord.sqlite') })
  t.after(() => db.close())

  const parentAt = 1_700_000_000_000
  const approvalAt = 1_700_000_050_000
  db.createWork({
    workId: 'w-parent',
    botId: 'bot-lead',
    kind: 'task',
    logicalAddress: 'task:t-parent',
    title: 'Coordinator task',
    status: 'waiting',
    sessionId: 's-parent',
    createdAt: parentAt,
  })
  db.createWork({
    workId: 'w-child',
    workRef: 'W-88',
    botId: 'bot-dev',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'work:w-child',
    title: 'Implement auth patch',
    status: 'running',
    sessionId: 's-child',
    parentWorkId: 'w-parent',
    createdAt: parentAt,
  })
  db.createCall({
    callId: 'c-1',
    parentWorkId: 'w-parent',
    callerBotId: 'bot-lead',
    calleeBotId: 'bot-dev',
    childWorkId: 'w-child',
    waitId: 'wt-call-1',
  })
  db.addWait({
    waitId: 'wt-app-1',
    workId: 'w-child',
    kind: 'approval',
    targetId: 'approval:app-1',
    required: true,
    meta: { approvalId: 'app-1', tool: 'bash', reason: 'Run database migration', sessionId: 's-child', botId: 'bot-dev', at: approvalAt },
    createdAt: approvalAt,
  })

  const bots = new Map([
    ['bot-lead', { id: 'bot-lead', name: '主编' }],
    ['bot-dev', { id: 'bot-dev', name: '研发' }],
  ])
  const handoffs = createHandoffsService({ logger: { warn() {} } }, {
    dshHome: dir,
    scheduler: { coordDb: db, isReadOnly: () => false },
    botOf: id => bots.get(id),
    roomOf: () => undefined,
  })

  const view = handoffs.waitingView()
  assert.deepEqual(view['bot-lead'].bots, ['bot-dev'])
  assert.equal(view['bot-lead'].waits.length, 1)
  assert.equal(view['bot-lead'].waits[0].id, 'w-child')
  assert.equal(view['bot-lead'].waits[0].kind, 'call')
  assert.equal(view['bot-lead'].waits[0].ref, 'W-88')
  assert.equal(view['bot-lead'].waits[0].sessionId, 's-child')
  assert.equal(view['bot-lead'].waits[0].title, 'Implement auth patch')
  assert.equal(view['bot-lead'].waits[0].to, 'bot-dev')
  assert.equal(view['bot-lead'].waits[0].name, '研发')
  assert.equal(typeof view['bot-lead'].waits[0].since, 'number')

  assert.ok(view['bot-dev'])
  assert.equal(view['bot-dev'].waits.length, 1)
  assert.deepEqual(view['bot-dev'].waits[0], {
    id: 'approval:app-1',
    kind: 'approval',
    ref: 'W-88',
    sessionId: 's-child',
    title: 'Run database migration',
    since: approvalAt,
  })
})

test('W3-2 B2 regression: mode interrupt on scheduler-claimed bot-handoff delegation yields claim, avoids stopped/needs_verification, and delivers revision on next turn', async t => {
  const { ctx, state, emitTurn } = createWave3RuntimeHarness(t)
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const { botId: leadBotId } = await runtime.run({ action: 'createBot', requestId: 'bh-lead', name: 'Lead', workspaceId: 'ws-1', main: true })
  const { botId: workerBotId } = await runtime.run({ action: 'createBot', requestId: 'bh-worker', name: 'Worker', workspaceId: 'ws-1', main: false })

  const snap0 = runtime.snapshot()
  const leadSid = snap0.bots.find(b => b.id === leadBotId).sessionId
  const workerFgSid = snap0.bots.find(b => b.id === workerBotId).sessionId
  const leadAgent = state.controllers.get(leadSid)
  const workerFgAgent = state.controllers.get(workerFgSid)

  // Make worker foreground busy so delegate spawns a bot-handoff background task managed by scheduler
  workerFgAgent.status = 'running'

  const delegateDef = state.tools.get('omnimux_bot_delegate')?.def
  assert.ok(delegateDef)
  const delegateReply = await delegateDef.execute(
    { to: 'Worker', goal: 'Initial task', deliver_to: 'me', request_id: 'del-bh-int-1' },
    { agent: leadAgent, callId: 'call-bh-1' },
  )
  assert.match(delegateReply, /Delegated work #W|working/)

  let workerTask
  let workRow
  for (let i = 0; i < 40; i++) {
    const snap = runtime.snapshot()
    workerTask = snap.bots.find(b => b.id === workerBotId)?.tasks?.find(item => item.origin === 'bot-handoff')
    workRow = workerTask?.workId ? runtime.scheduler.coordDb.getWork(workerTask.workId) : undefined
    if (workerTask?.sessionId && workRow?.status === 'running' && workRow?.activeDeliveryKey) break
    await new Promise(r => setTimeout(r, 15))
  }
  assert.ok(workerTask?.sessionId)
  assert.ok(workerTask?.workId)
  assert.equal(workRow?.status, 'running')

  const taskSid = workerTask.sessionId
  const taskAgent = state.controllers.get(taskSid)
  const workId = workerTask.workId
  const firstPromptCount = state.prompts.filter(p => p.sessionId === taskSid).length
  assert.ok(firstPromptCount >= 1)

  taskAgent.inbox.nextTurn.length = 0
  taskAgent.inbox.nextStep.length = 0
  taskAgent.status = 'running'
  taskAgent.activeTurn = 1
  const turnSource = { kind: 'omnimux-bots', form: 'relay', role: 'request', coordWorkId: workId, idempotencyKey: workRow.activeDeliveryKey }
  emitTurn(taskSid, 'turn/start', { turn: 1 })
  emitTurn(taskSid, 'user/message', { source: turnSource })
  runtime.scheduler.noteTurnInfo(taskSid, turnSource)

  const cancelBefore = state.cancelCalls.length
  const intRes = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `tasks/${workerTask.id}/send`,
    body: { text: 'Revised instruction', mode: 'interrupt', requestId: 'req-bh-int-1' },
  })
  assert.equal(intRes.mode, 'interrupt')
  assert.equal(intRes.interruptedTurn, true)
  assert.equal(state.cancelCalls.length, cancelBefore + 1)
  assert.deepEqual(state.cancelCalls.at(-1).opts, { keepInbox: true })

  let revisedPrompt
  for (let i = 0; i < 40; i++) {
    revisedPrompt = state.prompts.find(p => p.sessionId === taskSid && p.msg?.content?.[0]?.text?.includes('Revised instruction'))
    const latestWork = runtime.scheduler.coordDb.getWork(workId)
    if (revisedPrompt && latestWork?.status === 'running') break
    await new Promise(r => setTimeout(r, 15))
  }
  assert.ok(revisedPrompt, 'Expected scheduler to re-claim work and deliver revised instruction after turn interrupt')

  const midWork = runtime.scheduler.coordDb.getWork(workId)
  const midTask = runtime.snapshot().tasks.find(item => item.id === workerTask.id)
  assert.equal(midWork.status, 'running')
  assert.equal(midTask.status, 'running')

  taskAgent.inbox.nextTurn.length = 0
  taskAgent.inbox.nextStep.length = 0
  taskAgent.status = 'running'
  taskAgent.activeTurn = 2
  const turn2Source = {
    kind: 'omnimux-bots',
    form: 'relay',
    role: 'revise',
    coordWorkId: workId,
    idempotencyKey: midWork.activeDeliveryKey,
  }
  emitTurn(taskSid, 'turn/start', { turn: 2 })
  emitTurn(taskSid, 'user/message', { source: turn2Source })
  runtime.scheduler.noteTurnInfo(taskSid, turn2Source)
  emitTurn(taskSid, 'assistant/message', { message: { content: [{ type: 'text', text: 'Completed revised instruction.' }] } })
  taskAgent.status = 'idle'
  taskAgent.activeTurn = undefined
  emitTurn(taskSid, 'turn/end', { turn: 2, reason: { kind: 'completed' } })

  for (let i = 0; i < 40; i++) {
    const doneWork = runtime.scheduler.coordDb.getWork(workId)
    const doneTask = runtime.snapshot().tasks.find(item => item.id === workerTask.id)
    if (doneWork?.status === 'done' && doneTask?.status === 'done') break
    await new Promise(r => setTimeout(r, 15))
  }
  assert.equal(runtime.scheduler.coordDb.getWork(workId).status, 'done')
  assert.equal(runtime.snapshot().tasks.find(item => item.id === workerTask.id).status, 'done')
})
