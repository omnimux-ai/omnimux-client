import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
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

  // Clearing blocker via empty string syncs immediately
  await goalTool.execute({ action: 'report', task_id: 't1', blocker: '' }, devCtx)
  const afterClear = await goalTool.execute({ group: 'PlanRoom', action: 'show' }, mainCtx)
  assert.equal(afterClear.includes('Waiting for staging quota confirmation'), false)
  assert.match(afterClear, /deliverable: src\/bridge\.js and 8 passing tests/)

  // Admin rework clears stale deliverable and blocker
  await goalTool.execute({ action: 'rework', bot: 'Dev', reason: 'Add edge-case check' }, adminCtx)
  const afterRework = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: f.main.botId })
  const reworkedTask = afterRework.plan.stages[0].tasks.find(item => item.id === 't1')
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
    stages: [{
      title: 'S1',
      acceptance: 'Done',
      tasks: [
        { bot: 'Dev', task: 'Task A' },
        { bot: 'Admin', task: 'Task B' },
      ],
    }],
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
  const privDirect = await catchErr(() => runtime.groupGoals.executeGoalAction(room.id, { action: 'show' }, { actor: f.priv.botId }))
  assert.equal(privExisting?.code, 'forbidden')
  assert.deepEqual(privExisting, privMissing)
  assert.equal(privDirect?.code, 'forbidden')

  // Main Bot receives not-found for nonexistent valid group names
  await assert.rejects(
    () => goalTool.execute({ group: 'DoesNotExistRoom', action: 'show' }, mainCtx),
    { code: 'not-found' },
  )

  // Passing a session-local tree_... ID returns actionable session-scope-mismatch
  const treeGroupErr = await catchErr(() => goalTool.execute({ group: 'tree_local123', action: 'show' }, devCtx))
  assert.equal(treeGroupErr?.code, 'session-scope-mismatch')
  assert.match(treeGroupErr?.message ?? '', /session-local task tree ID/i)
  assert.match(treeGroupErr?.message ?? '', /omnimux_bot_group_goal/)

  const treeTaskErr = await catchErr(() => goalTool.execute({ action: 'report', task_id: 'tree_step9', deliverable: 'x' }, devCtx))
  assert.equal(treeTaskErr?.code, 'session-scope-mismatch')
  assert.match(treeTaskErr?.message ?? '', /omnimux_bot_group_goal/)

  const treeHttpErr = await catchErr(() => runtime.groupGoals.executeGoalAction('tree_http456', { action: 'show' }, { actor: 'user' }))
  assert.equal(treeHttpErr?.code, 'session-scope-mismatch')

  const treePrivErr = await catchErr(() => goalTool.execute({ group: 'tree_priv789', action: 'show' }, privCtx))
  assert.equal(treePrivErr?.code, 'session-scope-mismatch')
})
