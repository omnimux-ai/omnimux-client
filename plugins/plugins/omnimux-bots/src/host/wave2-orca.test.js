import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { openCoordinationDb } from '../vendor/coordination-db.js'
import { createApprovalsService } from './approvals.js'
import { createHandoffsService } from './handoffs.js'
import { recentStoppedWorksFromDb, workSignalsForWork } from './handoffs-work.js'
import { createBotRuntime } from './index.js'
import { createScheduler } from './scheduler.js'

function createRuntimeHarness(t) {
  const dshHome = mkdtempSync(join(tmpdir(), 'omx-wave2-rt-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))
  const projectDir = join(dshHome, 'project')
  mkdirSync(projectDir, { recursive: true })

  const state = {
    saved: undefined,
    controllers: new Map(),
    live: new Map(),
    persisted: new Map(),
    handlers: new Map(),
    steers: [],
    prompts: [],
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
      steer(msg, opts) {
        state.steers.push({ sessionId: id, msg, opts })
        agent.inbox.nextStep.push(msg)
      },
      followup(msg, opts) {
        state.prompts.push({ sessionId: id, msg, opts })
        agent.inbox.nextTurn.push(msg)
      },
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
      register() {
        return () => {}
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
      async prompt() {
        return { accepted: true }
      },
      async cancel({ sessionId }) {
        state.controllers.get(sessionId)?.cancel({ kind: 'user' })
        return true
      },
    },
  }

  return { ctx, state, resume }
}

test('G5: resolveApproval forwards rejection reason while keeping DSH outcome strictly rejected and handles cold/allow/invalid boundaries', async t => {
  const { ctx, state } = createRuntimeHarness(t)
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const { botId } = await runtime.run({ action: 'createBot', requestId: 'c-bot', name: 'Chief', workspaceId: 'ws-1', main: true })
  const { taskId, sessionId: taskSid } = await runtime.run({ action: 'createTask', requestId: 'c-task', botId, title: 'Audit' })
  runtime.scheduler.coordDb.createWork({
    workId: `task:${taskId}`,
    botId,
    kind: 'task',
    logicalAddress: `task:${taskId}`,
    status: 'running',
    sessionId: taskSid,
  })

  const approvalEvents = []
  const offSub = runtime.subscribe(ev => {
    if (ev?.type === 'approval') approvalEvents.push(ev.payload)
  })
  t.after(offSub)

  const runApproval = req => {
    const chain = [...(state.handlers.get('approval/request') ?? [])]
    return chain.reduceRight((next, fn) => () => fn(req, next), () => Promise.resolve('next'))()
  }

  const taskAgent = state.controllers.get(taskSid)

  // 1. Live rejection with reason via HTTP POST /approvals/:id/resolve
  const pending1 = runApproval({ agent: taskAgent, toolName: 'bash', reason: 'Run rm' })
  await Promise.resolve()
  const open1 = runtime.approvals.approvalsView()[0]
  assert.ok(open1)

  await assert.rejects(
    () => runtime.handleHttpRequest({
      method: 'POST',
      subpath: `approvals/${open1.id}/resolve`,
      body: { decision: 'rejected', reason: 12345 },
    }),
    { code: 'invalid' },
  )

  const res1 = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `approvals/${open1.id}/resolve`,
    body: { decision: 'rejected', reason: '  范围不对  ' },
  })
  assert.equal(res1.outcome, 'rejected')
  assert.equal(res1.reason, '范围不对')
  assert.equal(await pending1, 'rejected')

  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(state.steers.length, 1)
  assert.equal(state.steers[0].sessionId, taskSid)
  assert.match(state.steers[0].msg.content[0].text, /\[Approval rejected \(bash\)\] User reason: 范围不对/)
  const resolvedEvt = approvalEvents.find(e => e.action === 'resolved' && e.approval?.id === open1.id)
  assert.equal(resolvedEvt.rejectionReason, '范围不对')

  const settledWait1 = runtime.scheduler.coordDb.listWaits({ workId: `task:${taskId}`, targetId: `approval:${open1.id}`, limit: 1 })[0]
  assert.equal(settledWait1.meta.approvalId, open1.id)
  const approvalMsg1 = runtime.scheduler.coordDb.listInbox(`task:${taskId}`, { limit: 10 }).find(m => m.dedupKey === `approval:${open1.id}`)
  assert.equal(approvalMsg1.payload.rejectionReason, '范围不对')
  assert.match(approvalMsg1.bodyPreview, /User reason: 范围不对/)

  // 2. Live rejection with blank reason does NOT inject empty steer note
  const steersBeforeBlank = state.steers.length
  const pending2 = runApproval({ agent: taskAgent, toolName: 'write', reason: 'Write file' })
  await Promise.resolve()
  const open2 = runtime.approvals.approvalsView()[0]
  const res2 = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `approvals/${open2.id}/resolve`,
    body: { decision: 'rejected', reason: '   ' },
  })
  assert.equal(res2.outcome, 'rejected')
  assert.equal(res2.reason, undefined)
  assert.equal(await pending2, 'rejected')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(state.steers.length, steersBeforeBlank)

  // 3. Allowed decision ignores stray reason and never triggers onApprovalRejected
  const pending3 = runApproval({ agent: taskAgent, toolName: 'read', reason: 'Read file' })
  await Promise.resolve()
  const open3 = runtime.approvals.approvalsView()[0]
  const res3 = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `approvals/${open3.id}/resolve`,
    body: { decision: 'allowed-once', reason: 'should be ignored' },
  })
  assert.equal(res3.outcome, 'allowed-once')
  assert.equal(res3.reason, undefined)
  assert.equal(await pending3, 'allowed-once')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(state.steers.length, steersBeforeBlank)

  // 4. Cold coord-only wait resolution records rejectionReason and notifies onApprovalRejected
  const dbRoot = mkdtempSync(join(tmpdir(), 'omx-wave2-cold-'))
  t.after(() => rmSync(dbRoot, { recursive: true, force: true }))
  const db = openCoordinationDb({ path: join(dbRoot, 'coord.sqlite') })
  t.after(() => db.close())
  db.createWork({ workId: 'task:cold-t', botId: 'b-cold', kind: 'task', logicalAddress: 'task:cold-t', status: 'waiting', sessionId: 'sess-cold' })
  db.addWait({
    waitId: 'wt_cold_1',
    workId: 'task:cold-t',
    kind: 'approval',
    targetId: 'approval:cold-app-1',
    required: true,
    meta: { approvalId: 'cold-app-1', tool: 'bash', reason: 'Deploy', sessionId: 'sess-cold', botId: 'b-cold', at: 100 },
  })
  const rejectedCallbacks = []
  const coldApprovals = createApprovalsService({ logger: { warn() {} } }, {
    ownerOf: () => undefined,
    getCoordDb: () => db,
    getReadOnly: () => false,
    onApprovalRejected: info => rejectedCallbacks.push(info),
  })
  t.after(() => coldApprovals.close())
  const coldRes = coldApprovals.resolveApproval('cold-app-1', 'rejected', { reason: '先给方案' })
  assert.equal(coldRes.outcome, 'rejected')
  assert.equal(coldRes.reason, '先给方案')
  assert.equal(rejectedCallbacks.length, 1)
  assert.equal(rejectedCallbacks[0].reason, '先给方案')
  const coldMsg = db.listInbox('task:cold-t', { limit: 10 }).find(m => m.dedupKey === 'approval:cold-app-1')
  assert.equal(coldMsg.payload.rejectionReason, '先给方案')
})

test('G6: typed cancelCause and askState project accurately across handoffs, tasksView, pausedWorksView, and force finishTask', async t => {
  const { ctx, state } = createRuntimeHarness(t)
  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const { botId } = await runtime.run({ action: 'createBot', requestId: 'g6-bot', name: 'Lead', workspaceId: 'ws-1', main: true })
  const tStop = await runtime.run({ action: 'createTask', requestId: 'g6-t1', botId, title: 'Stopped by user task' })
  const tForce = await runtime.run({ action: 'createTask', requestId: 'g6-t2', botId, title: 'Force finish task' })

  await runtime.botTasks.stopTask(botId, tStop.taskId, 'Cancelled manually by user', { cancelCause: 'user' })
  const stoppedTaskView = runtime.botTasks.tasksView(botId).find(item => item.id === tStop.taskId)
  assert.equal(stoppedTaskView.status, 'stopped')
  assert.equal(stoppedTaskView.cancelCause, 'user')

  const db = runtime.scheduler.coordDb
  db.createWork({
    workId: `task:${tForce.taskId}`,
    botId,
    kind: 'task',
    logicalAddress: `task:${tForce.taskId}`,
    status: 'running',
    sessionId: tForce.sessionId,
  })
  db.createWork({
    workId: 'w-child-force',
    botId,
    kind: 'task',
    logicalAddress: `task:${tForce.taskId}:child`,
    status: 'queued',
    parentWorkId: `task:${tForce.taskId}`,
    rootWorkId: `task:${tForce.taskId}`,
    title: 'Blocked child',
  })
  db.createCall({
    callId: 'call-force-1',
    parentWorkId: `task:${tForce.taskId}`,
    childWorkId: 'w-child-force',
    callerBotId: botId,
    calleeBotId: botId,
    mode: 'delegate',
  })

  await runtime.run({
    action: 'finishTask',
    requestId: 'g6-finish-force',
    botId,
    taskId: tForce.taskId,
    expectedSessionId: tForce.sessionId,
    force: true,
  })
  const forceTaskView = runtime.botTasks.tasksView(botId).find(item => item.id === tForce.taskId)
  assert.equal(forceTaskView.status, 'done')
  assert.equal(forceTaskView.cancelCause, 'force_finish')

  const snapAfterForce = runtime.snapshot()
  const stoppedChild = snapAfterForce.recentStoppedWorks.find(w => w.workId === 'w-child-force')
  assert.ok(stoppedChild)
  assert.equal(stoppedChild.cancelCause, 'force_finish')

  // Verify standalone handoffs projection for user, cascaded parent_cancel, timeout, pausedWorksView.sessionId, and askState lifecycle
  const root = mkdtempSync(join(tmpdir(), 'omx-wave2-hf-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  mkdirSync(teamDir, { recursive: true })
  const hBots = new Map([
    ['b-lead', { id: 'b-lead', name: 'Lead', workDir: teamDir, sessionId: 's-lead', main: true, tasks: [] }],
    ['b-dev', { id: 'b-dev', name: 'Dev', workDir: teamDir, sessionId: 's-dev', tasks: [] }],
    ['b-qa', { id: 'b-qa', name: 'QA', workDir: teamDir, sessionId: 's-qa', tasks: [] }],
  ])
  const hState = { bots: Object.fromEntries(hBots), rooms: {} }
  const hScheduler = createScheduler({
    on: () => () => {},
    tools: { register: () => () => {} },
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: () => undefined },
    sessionQuery: { async observeSession() { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {},
    logger: { warn() {} },
  }, {
    dshHome: root,
    getState: () => hState,
    botOf: id => hBots.get(id),
    chatOf: id => hBots.get(id)?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: addr => (addr?.startsWith('foreground:') ? hBots.get(addr.slice(11))?.sessionId : undefined),
    answerText: () => '',
    inputBlocked: () => false,
  })
  t.after(() => hScheduler.close())

  const handoffs = createHandoffsService({
    on: () => () => {},
    tools: { register: () => () => {} },
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: () => undefined },
    sessionController: {},
    logger: { warn() {} },
  }, {
    dshHome: root,
    getState: () => hState,
    ownerOf: () => undefined,
    botOf: id => hBots.get(id),
    roster: { isMain: id => id === 'b-lead', resolveBotRef: ref => hBots.get(ref) },
    scheduler: hScheduler,
    resolveLogicalSession: addr => (addr?.startsWith('foreground:') ? hBots.get(addr.slice(11))?.sessionId : undefined),
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  const hdb = hScheduler.coordDb
  hdb.createWork({ workId: 'w-root-user', workRef: 'W10', botId: 'b-dev', kind: 'task', logicalAddress: 'task:u', sessionId: 's-u', status: 'queued' })
  hdb.createWork({ workId: 'w-cascade-child', workRef: 'W11', botId: 'b-qa', kind: 'task', logicalAddress: 'task:uc', sessionId: 's-uc', status: 'queued', parentWorkId: 'w-root-user', rootWorkId: 'w-root-user' })
  hdb.createCall({ callId: 'call-uc', parentWorkId: 'w-root-user', childWorkId: 'w-cascade-child', callerBotId: 'b-dev', calleeBotId: 'b-qa', mode: 'delegate' })
  await handoffs.cancelWorkByUser('w-root-user', { reason: 'No longer needed' })

  hdb.createWork({ workId: 'w-timeout', workRef: 'W12', botId: 'b-dev', kind: 'task', logicalAddress: 'task:to', sessionId: 's-to', status: 'running' })
  handoffs.cancelWork('w-timeout', { reason: 'Turn timed out after 30m', cancelCause: 'timeout' })

  const stoppedList = recentStoppedWorksFromDb(hdb)
  assert.equal(stoppedList.find(w => w.workId === 'w-root-user')?.cancelCause, 'user')
  assert.equal(stoppedList.find(w => w.workId === 'w-cascade-child')?.cancelCause, 'parent_cancel')
  assert.equal(stoppedList.find(w => w.workId === 'w-timeout')?.cancelCause, 'timeout')

  // pausedWorksView exposes sessionId
  hdb.createWork({ workId: 'w-paused-sid', workRef: 'W13', botId: 'b-dev', kind: 'task', logicalAddress: 'task:ps', sessionId: 's-paused-13', status: 'running' })
  hdb.pauseWork('w-paused-sid', { status: 'needs_verification', reason: 'interrupted_tools', detail: { message: 'Verify tools' } })
  const pausedRow = handoffs.pausedWorksView().find(p => p.id === 'w-paused-sid')
  assert.equal(pausedRow.sessionId, 's-paused-13')

  // askState transitions: awaiting-answer -> answered-delivered -> undefined after ack
  hdb.createWork({ workId: 'w-ask-parent', botId: 'b-lead', kind: 'foreground', logicalAddress: 'foreground:b-lead', status: 'idle' })
  hdb.createWork({ workId: 'w-ask-child', workRef: 'W14', botId: 'b-dev', kind: 'task', logicalAddress: 'task:ask14', sessionId: 's-ask14', status: 'waiting', parentWorkId: 'w-ask-parent', rootWorkId: 'w-ask-parent' })
  hdb.addWait({ waitId: 'wt-ask-14', workId: 'w-ask-child', kind: 'ask', targetId: 'fg:b-lead', targetWorkId: 'w-ask-parent', required: true, meta: { askedAtSeq: 1 } })

  assert.equal(handoffs.worksView().find(w => w.workId === 'w-ask-child')?.askState, 'awaiting-answer')
  assert.equal(workSignalsForWork(hdb, 'w-ask-child').askState, 'awaiting-answer')

  const ans = handoffs.answerWork('w-ask-child', 'Use Postgres instead', { senderBotId: 'b-lead', senderAddress: 'foreground:b-lead' })
  assert.equal(ans.status, 'answered')
  assert.equal(handoffs.worksView().find(w => w.workId === 'w-ask-child')?.askState, 'answered-delivered')
  assert.equal(workSignalsForWork(hdb, 'w-ask-child').askState, 'answered-delivered')

  const ansInbox = hdb.listInbox('w-ask-child', { unreadOnly: true, limit: 10 }).at(-1)
  hdb.ackInboxSeq('w-ask-child', ansInbox.seq)
  assert.equal(handoffs.worksView().find(w => w.workId === 'w-ask-child')?.askState, undefined)
})
