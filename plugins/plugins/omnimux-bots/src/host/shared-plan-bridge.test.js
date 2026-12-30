import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { registerBotRoutes } from '../../../omnimux/src/host/bot-http.js'
import { ERROR_CODES } from '../protocol.js'
import { createBotRuntime } from './index.js'

async function setupSharedPlanFixture(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-shared-plan-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const privDir = join(rootDir, 'priv')
  for (const d of [dshHome, wsDir, privDir]) mkdirSync(d, { recursive: true })

  let savedState
  const agents = new Map()
  const sessions = new Map()
  const tools = new Map()
  const roomEvents = []

  const makeAgent = (sid, cwd = wsDir) => {
    if (!agents.has(sid)) {
      const session = { id: sid, header: { id: sid, cwd }, events: [] }
      sessions.set(sid, session)
      agents.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agents.get(sid)
  }

  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    on: () => () => {},
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) { savedState = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }),
    sessionQuery: {
      observeSession: async () => {
        throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  runtime.subscribe?.(event => {
    if (event?.type === 'room-event' && event.payload?.kind === 'goal') roomEvents.push(event.payload)
  })

  const main = await runtime.run({ requestId: 'r-main', action: 'createBot', name: 'Main', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const admin = await runtime.run({ requestId: 'r-admin', action: 'createBot', name: 'Admin', workspaceId: 'ws-1', role: 'Admin', instructions: 'Admin' })
  const dev = await runtime.run({ requestId: 'r-dev', action: 'createBot', name: 'Dev', workspaceId: 'ws-1', role: 'Dev', instructions: 'Build' })
  const observer = await runtime.run({ requestId: 'r-obs', action: 'createBot', name: 'Observer', workspaceId: 'ws-1', role: 'Obs', instructions: 'Observe' })
  const outsider = await runtime.run({ requestId: 'r-out', action: 'createBot', name: 'Outsider', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })
  const priv = await runtime.run({ requestId: 'r-priv', action: 'createBot', name: 'Vault', workDir: privDir, private: true, role: 'Private', instructions: 'Secret' })

  const room = await runtime.groups.createGroup({
    name: 'PlanRoom',
    members: [admin.botId, dev.botId, observer.botId],
    admin: admin.botId,
    reply_mode: 'admin',
  })

  const botRecord = id => runtime.snapshot().bots.find(b => b.id === id)
  const adminSid = await runtime.groups.ensureMemberSession(room, botRecord(admin.botId))
  const devSid = await runtime.groups.ensureMemberSession(room, botRecord(dev.botId))
  const obsSid = await runtime.groups.ensureMemberSession(room, botRecord(observer.botId))

  const goalEntry = tools.get('omnimux_bot_group_goal')
  assert.ok(goalEntry, 'omnimux_bot_group_goal must be registered')

  return {
    runtime,
    room,
    roomEvents,
    goalTool: goalEntry.def,
    goalWhen: goalEntry.opts?.when,
    main,
    admin,
    dev,
    observer,
    outsider,
    priv,
    mainCtx: { agent: makeAgent(main.sessionId), callId: 'c-main' },
    adminCtx: { agent: makeAgent(adminSid), callId: 'c-admin' },
    devCtx: { agent: makeAgent(devSid), callId: 'c-dev' },
    obsCtx: { agent: makeAgent(obsSid), callId: 'c-obs' },
    outsiderCtx: { agent: makeAgent(outsider.sessionId), callId: 'c-out' },
    privCtx: { agent: makeAgent(priv.sessionId), callId: 'c-priv' },
  }
}

test('authorized member sees assigned_to_me, ownership, deliverable, blocker and syncs report to Main Bot view', async t => {
  const f = await setupSharedPlanFixture(t)
  const { runtime, room, roomEvents, goalTool, mainCtx, adminCtx, devCtx, obsCtx } = f

  await goalTool.execute({
    group: 'PlanRoom',
    action: 'start',
    title: 'Shared Rollout',
    objective: 'Bridge member execution with group goals',
    acceptance: 'Deliverable verified and blocker resolved',
    stages: [
      {
        title: 'Build',
        acceptance: 'Code and docs ready',
        tasks: [
          { bot: 'Dev', task: 'Implement API bridge' },
          { bot: 'Admin', task: 'Review architecture' },
        ],
      },
      {
        title: 'Verify',
        acceptance: 'Regression checks pass',
        tasks: [
          { bot: 'Observer', task: 'Confirm rollout checklist' },
        ],
      },
    ],
  }, mainCtx)

  const initialShow = await goalTool.execute({ action: 'show' }, devCtx)
  assert.match(initialShow, /assigned_to_me:/)
  assert.match(initialShow, /Dev \(t1\): Implement API bridge \[not started\]/)
  assert.match(initialShow, /Current stage tasks:/)
  assert.match(initialShow, /Admin \(t2\): Review architecture \[not started\]/)

  const observerShow = await goalTool.execute({ action: 'show' }, obsCtx)
  assert.match(observerShow, /assigned_to_me: none in this stage\./)

  const beforeEvents = roomEvents.length
  const reportText = await goalTool.execute({
    action: 'report',
    task_id: 't1',
    status: 'reported',
    note: 'Endpoint ready for review',
    deliverable: 'src/bridge.js and 8 passing tests',
    blocker: 'Waiting for staging quota confirmation',
  }, devCtx)
  assert.match(reportText, /deliverable: src\/bridge\.js and 8 passing tests/)
  assert.match(reportText, /blocker: Waiting for staging quota confirmation/)
  assert.ok(roomEvents.length > beforeEvents, 'report must emit goal room-event')

  const mainShow = await goalTool.execute({ group: 'PlanRoom', action: 'show' }, mainCtx)
  assert.match(mainShow, /Dev \(t1\): Implement API bridge \[reported\]/)
  assert.match(mainShow, /deliverable: src\/bridge\.js and 8 passing tests/)
  assert.match(mainShow, /blocker: Waiting for staging quota confirmation/)

  const httpView = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: f.dev.botId })
  assert.equal(httpView.plan.currentStage, 1)
  assert.equal(httpView.plan.assigned_to_me.length, 1)
  assert.equal(httpView.plan.assigned_to_me[0].id, 't1')
  assert.equal(httpView.plan.assigned_to_me[0].deliverable, 'src/bridge.js and 8 passing tests')
  assert.equal(httpView.plan.assigned_to_me[0].blocker, 'Waiting for staging quota confirmation')
  assert.equal(httpView.plan.stages[0].tasks.find(item => item.id === 't2').ownerName, 'Admin')
  assert.equal(httpView.plan.stages[0].tasks.find(item => item.id === 't2').assignedToMe, false)

  // Clearing deliverable and blocker via empty string syncs immediately
  await goalTool.execute({ action: 'report', task_id: 't1', deliverable: '', blocker: '' }, devCtx)
  const afterClear = await goalTool.execute({ group: 'PlanRoom', action: 'show' }, mainCtx)
  assert.equal(afterClear.includes('Waiting for staging quota confirmation'), false)
  assert.equal(afterClear.includes('src/bridge.js and 8 passing tests'), false)

  // Restore deliverable/blocker, verify reviseGoal preserves them on unchanged tasks, and verify taskGoal supports them
  await goalTool.execute({ action: 'report', task_id: 't1', status: 'reported', deliverable: 'src/bridge.js', blocker: 'pending review' }, devCtx)
  await goalTool.execute({
    action: 'revise',
    reason: 'Clarify stage 2 only',
    stages: [
      {
        title: 'Build',
        acceptance: 'Code and docs ready',
        tasks: [
          { bot: 'Dev', task: 'Implement API bridge' },
          { bot: 'Admin', task: 'Review architecture' },
        ],
      },
      {
        title: 'Verify',
        acceptance: 'Regression checks pass',
        tasks: [
          { bot: 'Observer', task: 'Confirm rollout checklist' },
        ],
      },
    ],
  }, adminCtx)
  const afterRevise = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: f.main.botId })
  const keptDevTask = afterRevise.plan.stages[0].tasks.find(item => item.ownerName === 'Dev')
  assert.equal(keptDevTask.status, 'reported')
  assert.equal(keptDevTask.deliverable, 'src/bridge.js')
  assert.equal(keptDevTask.blocker, 'pending review')

  await goalTool.execute({ action: 'task', bot: 'Dev', deliverable: 'src/bridge-v2.js', blocker: 'awaiting signoff' }, adminCtx)
  const afterAdminTask = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: f.main.botId })
  assert.equal(afterAdminTask.plan.stages[0].tasks.find(item => item.ownerName === 'Dev').deliverable, 'src/bridge-v2.js')
  assert.equal(afterAdminTask.plan.stages[0].tasks.find(item => item.ownerName === 'Dev').blocker, 'awaiting signoff')

  // Admin rework clears stale deliverable and blocker
  await goalTool.execute({ action: 'rework', bot: 'Dev', reason: 'Add edge-case check' }, adminCtx)
  const afterRework = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: f.main.botId })
  const reworkedTask = afterRework.plan.stages[0].tasks.find(item => item.ownerName === 'Dev')
  assert.equal(reworkedTask.status, 'pending')
  assert.equal(reworkedTask.deliverable, undefined)
  assert.equal(reworkedTask.blocker, undefined)
})

test('member report rejects cross-member mutations, done status, unassigned members, and admin verbs with forbidden', async t => {
  const f = await setupSharedPlanFixture(t)
  const { goalTool, mainCtx, devCtx, obsCtx } = f

  await goalTool.execute({
    group: 'PlanRoom',
    action: 'start',
    title: 'Guarded Plan',
    objective: 'Test strict ownership rules',
    acceptance: 'No unauthorized edits',
    stages: [
      {
        title: 'S1',
        acceptance: 'Done',
        tasks: [
          { bot: 'Dev', task: 'Task A' },
          { bot: 'Admin', task: 'Task B' },
        ],
      },
      {
        title: 'S2',
        acceptance: 'Verified',
        tasks: [
          { bot: 'Dev', task: 'Task Follow-up' },
        ],
      },
    ],
  }, mainCtx)

  await assert.rejects(
    () => goalTool.execute({ action: 'report', task_id: 't2', note: 'hijack' }, devCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'report', bot: 'Admin', note: 'hijack' }, devCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'report', task_id: 't1', status: 'done' }, devCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'report', status: 'working', note: 'no task' }, obsCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'pass', evidence: 'self-approve' }, devCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'report', task_id: 't999', note: 'missing' }, devCtx),
    { code: 'not-found' },
  )
  // Cannot report on future stage 2 while stage 1 is active
  await assert.rejects(
    () => goalTool.execute({ action: 'report', stage: 2, deliverable: 'early' }, devCtx),
    { code: 'forbidden' },
  )
  // Main Bot (non-member) and user calling report are pointed toward action="task"
  await assert.rejects(
    () => goalTool.execute({ group: 'PlanRoom', action: 'report', deliverable: 'x' }, mainCtx),
    { code: 'forbidden', message: /action="task"/ },
  )
  // Deliverable / blocker bounds and non-string type guards
  await assert.rejects(
    () => goalTool.execute({ action: 'report', task_id: 't1', deliverable: 'x'.repeat(501) }, devCtx),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => goalTool.execute({ action: 'report', task_id: 't1', blocker: 'y'.repeat(301) }, devCtx),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => f.runtime.groupGoals.executeGoalAction(f.room.id, { action: 'report', task_id: 't1', deliverable: null }, { actor: f.dev.botId }),
    { code: 'invalid' },
  )
  // Pass stage 1 and confirm member cannot reopen passed stage 1
  await goalTool.execute({ action: 'pass', evidence: 'Stage 1 verified' }, f.adminCtx)
  await assert.rejects(
    () => goalTool.execute({ action: 'report', stage: 1, task_id: 't1', status: 'pending', blocker: 'late' }, devCtx),
    { code: 'forbidden' },
  )

  // Non-admin member with multiple tasks in the same stage must specify task_id
  await goalTool.execute({
    group: 'PlanRoom',
    action: 'revise',
    reason: 'Add second task for Dev',
    stages: [{
      title: 'S1',
      acceptance: 'Done',
      tasks: [
        { bot: 'Dev', task: 'Task A' },
        { bot: 'Dev', task: 'Task C' },
      ],
    }],
  }, mainCtx)
  await assert.rejects(
    () => goalTool.execute({ action: 'report', status: 'working', note: 'ambiguous' }, devCtx),
    { code: 'invalid' },
  )
})

test('separates session-scope-mismatch, forbidden without existence oracle, and not-found', async t => {
  const f = await setupSharedPlanFixture(t)
  const { runtime, room, goalTool, goalWhen, mainCtx, devCtx, outsiderCtx, privCtx } = f

  await goalTool.execute({
    group: 'PlanRoom',
    action: 'start',
    title: 'Scope Check',
    objective: 'Prevent cross-group leaks',
    acceptance: 'Uniform forbidden errors',
    stages: [{ title: 'S1', acceptance: 'OK', tasks: [{ bot: 'Dev', task: 'Work' }] }],
  }, mainCtx)

  // Private Bot cannot see the tool or access any group goal directly
  assert.equal(goalWhen?.(privCtx), false)

  // Capture non-member errors for existing vs nonexistent groups to confirm zero existence oracle
  const catchErr = async (fn) => {
    try {
      await fn()
      return undefined
    } catch (err) {
      return { code: err?.code, message: err?.message }
    }
  }

  const outExisting = await catchErr(() => goalTool.execute({ group: 'PlanRoom', action: 'show' }, outsiderCtx))
  const outMissing = await catchErr(() => goalTool.execute({ group: 'DoesNotExistRoom', action: 'show' }, outsiderCtx))
  const outWithTreeTask = await catchErr(() => goalTool.execute({ group: 'PlanRoom', action: 'show', task_id: 'tree_secret' }, outsiderCtx))
  assert.equal(outExisting?.code, 'forbidden')
  assert.deepEqual(outExisting, outMissing)
  assert.deepEqual(outWithTreeTask, outExisting)

  const privExisting = await catchErr(() => goalTool.execute({ group: 'PlanRoom', action: 'show' }, privCtx))
  const privMissing = await catchErr(() => goalTool.execute({ group: 'DoesNotExistRoom', action: 'show' }, privCtx))
  const privNoGroup = await catchErr(() => goalTool.execute({ action: 'show' }, privCtx))
  const privDirect = await catchErr(() => runtime.groupGoals.executeGoalAction(room.id, { action: 'show' }, { actor: f.priv.botId }))
  const privDirectMissing = await catchErr(() => runtime.groupGoals.executeGoalAction('nonexistent-room', { action: 'show' }, { actor: f.priv.botId }))
  const outDirectExisting = await catchErr(() => runtime.groupGoals.executeGoalAction(room.id, { action: 'show' }, { actor: f.outsider.botId }))
  const outDirectMissing = await catchErr(() => runtime.groupGoals.executeGoalAction('nonexistent-room', { action: 'show' }, { actor: f.outsider.botId }))
  assert.equal(privExisting?.code, 'forbidden')
  assert.deepEqual(privExisting, privMissing)
  assert.equal(privNoGroup?.code, 'forbidden')
  assert.equal(privDirect?.code, 'forbidden')
  assert.deepEqual(privDirect, privDirectMissing)
  assert.equal(outDirectExisting?.code, 'forbidden')
  assert.deepEqual(outDirectExisting, outDirectMissing)

  // Main Bot receives not-found for nonexistent valid group names
  await assert.rejects(
    () => goalTool.execute({ group: 'DoesNotExistRoom', action: 'show' }, mainCtx),
    { code: 'not-found' },
  )

  // Passing a session-local tree_... ID returns actionable session-scope-mismatch
  assert.ok(ERROR_CODES.includes('session-scope-mismatch'))
  const treeGroupErr = await catchErr(() => goalTool.execute({ group: 'tree_local123', action: 'show' }, devCtx))
  assert.equal(treeGroupErr?.code, 'session-scope-mismatch')
  assert.match(treeGroupErr?.message ?? '', /session-local task tree ID/i)
  assert.match(treeGroupErr?.message ?? '', /omnimux_bot_group_goal/)

  const treeTaskErr = await catchErr(() => goalTool.execute({ action: 'report', task_id: 'tree_step9', deliverable: 'x' }, devCtx))
  assert.equal(treeTaskErr?.code, 'session-scope-mismatch')
  assert.match(treeTaskErr?.message ?? '', /omnimux_bot_group_goal/)

  const treePrivErr = await catchErr(() => goalTool.execute({ group: 'tree_priv789', action: 'show' }, privCtx))
  assert.equal(treePrivErr?.code, 'session-scope-mismatch')

  // Verify real HTTP boundary maps session-scope-mismatch to HTTP 400 (never 500 internal)
  const routes = new Map()
  const webServer = {
    register(spec) {
      routes.set(`${spec.kind}:${spec.path}`, spec.handler)
      return () => routes.delete(`${spec.kind}:${spec.path}`)
    },
  }
  let internalErrors = 0
  const unregister = registerBotRoutes(webServer, runtime, () => { internalErrors += 1 })
  t.after(() => unregister())
  const prefixHandler = routes.get('prefix:/omnimux/bots')
  assert.ok(prefixHandler)
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'show' }))])
  req.method = 'POST'
  req.url = '/omnimux/bots/groups/tree_http456/goal'
  req.headers = {
    host: '127.0.0.1:4000',
    origin: 'http://127.0.0.1:4000',
    'content-type': 'application/json',
    'sec-fetch-site': 'same-origin',
  }
  req.socket = { encrypted: false }
  const res = new EventEmitter()
  res.headersSent = false
  res.writableEnded = false
  res.statusCode = 200
  res.setHeader = () => {}
  res.writeHead = (status) => {
    res.statusCode = status
    res.headersSent = true
  }
  res.end = (chunk) => {
    res.writableEnded = true
    res.headersSent = true
    res.body = JSON.parse(String(chunk))
  }
  await prefixHandler(req, res, { principal: { kind: 'owner' } })
  assert.equal(internalErrors, 0)
  assert.equal(res.statusCode, 400)
  assert.deepEqual(res.body, { ok: false, code: 'session-scope-mismatch' })
})
