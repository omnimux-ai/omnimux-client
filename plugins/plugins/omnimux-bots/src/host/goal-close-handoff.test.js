import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { describeGoalPendingConfirmation } from '../vendor/goals-reducer.js'
import { createBotRuntime } from './index.js'

test('describeGoalPendingConfirmation classifies none, awaiting_final_confirmation, and delivered_pending_user_confirmation deterministically', () => {
  assert.deepEqual(describeGoalPendingConfirmation(undefined), { required: false, status: 'none' })
  assert.deepEqual(describeGoalPendingConfirmation({ status: 'drafting', stages: [] }), { required: false, status: 'none' })
  assert.deepEqual(describeGoalPendingConfirmation({ status: 'active', stages: [{ status: 'active' }] }), { required: false, status: 'none' })
  assert.deepEqual(describeGoalPendingConfirmation({ status: 'stopped', stages: [{ status: 'passed' }] }), { required: false, status: 'none' })

  const passed = describeGoalPendingConfirmation({
    status: 'active',
    stages: [{ status: 'passed' }, { status: 'passed' }],
  })
  assert.equal(passed.required, true)
  assert.equal(passed.status, 'awaiting_final_confirmation')
  assert.match(passed.guidance, /direct user confirmation/i)

  const complete = describeGoalPendingConfirmation({
    status: 'complete',
    stages: [{ status: 'passed' }],
  })
  assert.equal(complete.required, true)
  assert.equal(complete.status, 'delivered_pending_user_confirmation')
  assert.equal(complete.reason, 'non_human_report_cannot_close_session_goal')
  assert.match(complete.guidance, /non-human report turn/i)
})

test('goal outcome notification, goal show, room report, and team readiness surface pendingUserConfirmation guidance', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-goal-handoff-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  for (const d of [dshHome, wsDir]) mkdirSync(d, { recursive: true })

  let savedState
  const agents = new Map()
  const sessions = new Map()
  const tools = new Map()
  const promptsDelivered = []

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
      prompt: async (req) => {
        promptsDelivered.push(req)
        return { accepted: true, deferred: true }
      },
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())

  const main = await runtime.run({ requestId: 'h-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const admin = await runtime.run({ requestId: 'h-admin', action: 'createBot', name: 'Admin', workspaceId: 'ws-1', role: 'Admin', instructions: 'Admin' })
  const dev = await runtime.run({ requestId: 'h-dev', action: 'createBot', name: 'Dev', workspaceId: 'ws-1', role: 'Dev', instructions: 'Build' })

  const room = await runtime.groups.createGroup({
    name: 'HandoffRoom',
    members: [admin.botId, dev.botId],
    admin: admin.botId,
    reply_mode: 'admin',
  })

  const botOf = id => runtime.snapshot().bots.find(b => b.id === id)
  const adminSid = await runtime.groups.ensureMemberSession(room, botOf(admin.botId))
  const mainCtx = { agent: makeAgent(main.sessionId), callId: 'c-main' }
  const adminCtx = { agent: makeAgent(adminSid), callId: 'c-admin' }
  const goalTool = tools.get('omnimux_bot_group_goal').def

  // Active goal with unpassed stage reports pendingUserConfirmation.required === false
  await goalTool.execute({
    group: 'HandoffRoom',
    action: 'start',
    title: 'Ship Release',
    objective: 'Finish release deliverables',
    acceptance: 'All checks pass',
    stages: [{ title: 'Build', acceptance: 'Green build', tasks: [{ bot: 'Dev', task: 'Build artifact' }] }],
  }, mainCtx)

  const midReadiness = await runtime.handleHttpRequest({ method: 'GET', subpath: `teams/${room.id}/readiness` })
  assert.deepEqual(midReadiness.pendingUserConfirmation, { required: false, status: 'none' })
  const midShow = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: 'user' })
  assert.deepEqual(midShow.pendingUserConfirmation, { required: false, status: 'none' })

  // Passing the final stage transitions to awaiting_final_confirmation
  await goalTool.execute({ action: 'pass', evidence: 'Build green' }, adminCtx)
  const passedReadiness = await runtime.handleHttpRequest({ method: 'GET', subpath: `teams/${room.id}/readiness` })
  assert.equal(passedReadiness.pendingUserConfirmation.required, true)
  assert.equal(passedReadiness.pendingUserConfirmation.status, 'awaiting_final_confirmation')
  const passedShowText = await goalTool.execute({ group: 'HandoffRoom', action: 'show' }, mainCtx)
  assert.match(passedShowText, /Pending user confirmation \(awaiting_final_confirmation\)/)

  // Open a tracked room report before completing the goal so room-reports delivers the handoff guidance
  const openedReport = runtime.roomReports.openRoomReportCall(room, {
    botId: main.botId,
    name: 'Chief',
    status: 'tracking',
    fromSeq: (runtime.snapshot().rooms.find(r => r.id === room.id).seq ?? 0) + 1,
  })
  assert.ok(openedReport)

  await goalTool.execute({
    action: 'complete',
    summary: 'Release packaged cleanly',
    evidence: 'All tests passed',
  }, adminCtx)

  const completeReadiness = await runtime.handleHttpRequest({ method: 'GET', subpath: `teams/${room.id}/readiness` })
  assert.equal(completeReadiness.pendingUserConfirmation.required, true)
  assert.equal(completeReadiness.pendingUserConfirmation.status, 'delivered_pending_user_confirmation')

  const completeShow = await runtime.groupGoals.applyGoalAction(room.id, { action: 'show' }, { actor: main.botId })
  assert.equal(completeShow.pendingUserConfirmation.status, 'delivered_pending_user_confirmation')
  assert.match(completeShow.text, /Pending user confirmation \(delivered_pending_user_confirmation\)/)

  const waitUntil = Date.now() + 1500
  while (
    !promptsDelivered.some(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Pending user confirmation')))
    && Date.now() < waitUntil
  ) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  const reportPrompt = promptsDelivered.find(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Pending user confirmation')))
  assert.ok(reportPrompt, 'room report must include pending user confirmation handoff guidance')
  assert.match(reportPrompt.content[0].text, /non-human report turn/i)
})

test('notifyMainGoalOutcome directly includes pending user confirmation guidance when no room report is waiting', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-goal-handoff-direct-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  for (const d of [dshHome, wsDir]) mkdirSync(d, { recursive: true })

  let savedState
  const agents = new Map()
  const sessions = new Map()
  const tools = new Map()
  const promptsDelivered = []
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agents.has(sid)) {
      const session = { id: sid, header: { id: sid, cwd }, events: [] }
      sessions.set(sid, session)
      agents.set(sid, {
        id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
        session, cancel() {}, whenIdle: async () => {},
      })
    }
    return agents.get(sid)
  }
  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    on: () => () => {},
    tools: { register(def, opts) { tools.set(def.name, { def, opts }); return () => tools.delete(def.name) } },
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
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {}, cancel: async () => {},
      prompt: async (req) => { promptsDelivered.push(req); return { accepted: true, deferred: true } },
    },
  }
  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  const main = await runtime.run({ requestId: 'd-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const admin = await runtime.run({ requestId: 'd-admin', action: 'createBot', name: 'Admin', workspaceId: 'ws-1', role: 'Admin', instructions: 'Admin' })
  const dev = await runtime.run({ requestId: 'd-dev', action: 'createBot', name: 'Dev', workspaceId: 'ws-1', role: 'Dev', instructions: 'Build' })
  const room = await runtime.groups.createGroup({ name: 'DirectRoom', members: [admin.botId, dev.botId], admin: admin.botId, reply_mode: 'admin' })
  const botOf = id => runtime.snapshot().bots.find(b => b.id === id)
  const adminSid = await runtime.groups.ensureMemberSession(room, botOf(admin.botId))
  const mainCtx = { agent: makeAgent(main.sessionId), callId: 'dc-main' }
  const adminCtx = { agent: makeAgent(adminSid), callId: 'dc-admin' }
  const goalTool = tools.get('omnimux_bot_group_goal').def

  await goalTool.execute({
    group: 'DirectRoom',
    action: 'start',
    title: 'Direct Outcome',
    objective: 'Test direct notification',
    acceptance: 'Done',
    stages: [{ title: 'S1', acceptance: 'Done', tasks: [{ bot: 'Dev', task: 'Run' }] }],
  }, mainCtx)
  await goalTool.execute({ action: 'pass', evidence: 'OK' }, adminCtx)
  await goalTool.execute({ action: 'complete', summary: 'Done', evidence: 'All green' }, adminCtx)

  const directWait = Date.now() + 1500
  while (
    !promptsDelivered.some(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Session goal handoff (pending user confirmation)')))
    && Date.now() < directWait
  ) {
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  const directPrompt = promptsDelivered.find(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Session goal handoff (pending user confirmation)')))
  assert.ok(directPrompt, 'notifyMainGoalOutcome must include pending user confirmation guidance')
})
