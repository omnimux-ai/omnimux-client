import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createBotTaskTools } from './bot-tasks-tools.js'
import { createBotRuntime } from './index.js'

async function makeVisibilityHarness(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-vis-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const privDir = join(rootDir, 'priv')
  for (const d of [dshHome, wsDir, privDir]) mkdirSync(d, { recursive: true })

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop-vis', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  const prompts = []
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [], snapshotEvents: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        ctx: scope.ctx,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  let savedState
  const fakeCtx = {
    get: name => {
      if (name === 'dshHome') return dshHome
      if (name === 'systemPrompt') return root.systemPrompt
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: wsDir }) }
      return undefined
    },
    systemPrompt: root.systemPrompt,
    logger: { warn() {} },
    tools: root.tools,
    on: () => () => {},
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => sessionsMap.get(id), async flush() { return true } },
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
      create: async ({ sessionId, cwd }) => {
        makeAgent(sessionId, cwd)
        return { sessionId }
      },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async (req) => {
        prompts.push(req)
        return { accepted: true, deferred: true }
      },
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())
  return { root, runtime, agentsMap, prompts, wsDir, privDir }
}

test('delegation visibility distinguishes queued vs running, surfaces blockers on both sides, flags stale waits, and keeps cancelled work stopped', async (t) => {
  const h = await makeVisibilityHarness(t)
  const chief = await h.runtime.run({ requestId: 'v-main', action: 'createBot', name: 'Chief', main: true, workDir: h.wsDir, role: 'Lead', instructions: 'Lead' })
  const builder = await h.runtime.run({ requestId: 'v-bld', action: 'createBot', name: 'Builder', workDir: h.wsDir, role: 'Build', instructions: 'Build' })
  const animator = await h.runtime.run({ requestId: 'v-ani', action: 'createBot', name: 'Animator', workDir: h.wsDir, role: 'Anim', instructions: 'Anim' })
  const observer = await h.runtime.run({ requestId: 'v-obs', action: 'createBot', name: 'Observer', workDir: h.wsDir, role: 'Obs', instructions: 'Obs' })
  const priv = await h.runtime.run({ requestId: 'v-priv', action: 'createBot', name: 'Vault', workDir: h.privDir, private: true, role: 'Guard', instructions: 'Private' })

  const chiefAgent = h.agentsMap.get(chief.sessionId)
  const animatorAgent = h.agentsMap.get(animator.sessionId)
  const builderAgent = h.agentsMap.get(builder.sessionId)
  const observerAgent = h.agentsMap.get(observer.sessionId)
  const db = h.runtime.scheduler.coordDb

  // Empty-output invariance for omnimux_bot_task_list when no tasks or delegations exist
  const observerTaskList = h.root.tools.get('omnimux_bot_task_list', observerAgent)
  assert.equal(await observerTaskList.execute({}, { agent: observerAgent, callId: 'tl-empty' }), 'No background tasks.')

  // Seed an active write-locked work on Builder holding wsDir
  const { work: blockerWork } = db.createWork({
    workId: 'w_blocker',
    workRef: 'W0',
    botId: builder.botId,
    kind: 'task',
    status: 'running',
    workspaceDir: h.wsDir,
    workspaceMode: 'write',
    sessionId: builder.sessionId,
    title: 'Active render job',
  })
  h.runtime.scheduler.activeClaims.set(builder.sessionId, { workId: blockerWork.workId, claimToken: 'tok-0' })

  // Delegate work to Animator sharing wsDir with when='queue' -> blocked behind Builder #W0 write lock
  const delegateTool = h.root.tools.get('omnimux_bot_delegate', chiefAgent)
  const receipt = await delegateTool.execute({
    to: 'Animator',
    goal: 'Render villa sequence',
    deliver_to: 'me',
    when: 'queue',
  }, { agent: chiefAgent, callId: 'del-1' })

  assert.match(receipt, /^Queued work #W/)
  assert.match(receipt, /stage: queued, not yet claimed or running/)
  assert.match(receipt, /workspace_write_lock/)
  assert.match(receipt, /Builder #W0/)

  const queuedWork = db.listWorks({ botId: animator.botId, activeOnly: true }).find(w => w.kind === 'task')
  assert.ok(queuedWork)
  assert.equal(queuedWork.status, 'queued')

  // Callee sees queued incoming delegation inside omnimux_bot_task_list
  const taskListTool = h.root.tools.get('omnimux_bot_task_list', animatorAgent)
  const calleeView = await taskListTool.execute({}, { agent: animatorAgent, callId: 'tl-1' })
  assert.match(calleeView, /Incoming & active delegations:/)
  assert.match(calleeView, new RegExp(`#${queuedWork.workRef}`))
  assert.match(calleeView, /stage: queued/)
  assert.match(calleeView, /workspace_write_lock/)
  assert.match(calleeView, /Builder #W0/)

  // Room-scoped kind='task' work and originKind='request_dedup' must NOT leak into 1v1 omnimux_bot_task_list
  db.createWork({
    workId: 'w_room_task',
    workRef: 'W77',
    botId: animator.botId,
    kind: 'task',
    status: 'queued',
    roomId: 'room-xyz',
    title: 'Secret room task',
  })
  db.createWork({
    workId: 'w_dedup',
    workRef: 'W78',
    botId: animator.botId,
    kind: 'task',
    status: 'queued',
    originKind: 'request_dedup',
    title: 'Dedup marker',
  })
  const calleeFiltered = await taskListTool.execute({}, { agent: animatorAgent, callId: 'tl-filter' })
  assert.equal(calleeFiltered.includes('W77'), false)
  assert.equal(calleeFiltered.includes('W78'), false)

  // Self-started task work must NOT appear under Incoming & active delegations
  db.createWork({
    workId: 'task:self-1',
    workRef: 'W79',
    botId: animator.botId,
    kind: 'task',
    status: 'running',
    originKind: 'task',
    title: 'Self task',
  })
  const calleeDeduped = await taskListTool.execute({}, { agent: animatorAgent, callId: 'tl-dedup' })
  assert.equal(calleeDeduped.includes('W79'), false)

  // Caller and callee query the exact same #W... via per-agent omnimux_bot_list handles
  const chiefListTool = h.root.tools.get('omnimux_bot_list', chiefAgent)
  const animatorListTool = h.root.tools.get('omnimux_bot_list', animatorAgent)
  const builderListTool = h.root.tools.get('omnimux_bot_list', builderAgent)
  const observerListTool = h.root.tools.get('omnimux_bot_list', observerAgent)

  const callerDetail = await chiefListTool.execute({ work: `#${queuedWork.workRef}` }, { agent: chiefAgent, callId: 'bl-1' })
  assert.match(callerDetail, /stage: queued/)
  assert.match(callerDetail, /workspace_write_lock/)
  assert.match(callerDetail, /Builder #W0/)

  const calleeDetail = await animatorListTool.execute({ work: queuedWork.workRef }, { agent: animatorAgent, callId: 'bl-callee' })
  assert.match(calleeDetail, /stage: queued/)
  assert.match(calleeDetail, /workspace_write_lock/)
  assert.match(calleeDetail, /Builder #W0/)

  // Unrelated non-Main Bot cannot inspect Chief->Animator work
  await assert.rejects(
    () => observerListTool.execute({ work: queuedWork.workRef }, { agent: observerAgent, callId: 'bl-obs' }),
    { code: 'forbidden' },
  )

  // Age queued work beyond 120s default staleWaitMs (via ready.enqueued_at) -> both queries emit [STALE]
  const rawSql = new DatabaseSync(h.runtime.scheduler.dbPath)
  try {
    const aged = Date.now() - 180_000
    rawSql.prepare('UPDATE works SET created_at = ? WHERE work_id = ?').run(aged, queuedWork.workId)
    rawSql.prepare('UPDATE ready SET enqueued_at = ? WHERE work_id = ?').run(aged, queuedWork.workId)
  } finally {
    rawSql.close()
  }
  const staleCallerView = await chiefListTool.execute({ work: queuedWork.workRef }, { agent: chiefAgent, callId: 'bl-2' })
  assert.match(staleCallerView, /\[STALE\]/)
  const staleCalleeView = await taskListTool.execute({}, { agent: animatorAgent, callId: 'tl-2' })
  assert.match(staleCalleeView, /\[STALE\]/)

  // Private Bot work redaction & zero existence oracle (for both non-Main AND Main Bot)
  const { work: privWork } = db.createWork({
    workId: 'w_priv',
    workRef: 'W99',
    botId: priv.botId,
    kind: 'task',
    status: 'running',
    workspaceDir: h.privDir,
    workspaceMode: 'write',
    sessionId: priv.sessionId,
    visibility: 'private',
    privacyScoped: true,
    title: 'Private task',
  })
  await assert.rejects(
    () => builderListTool.execute({ work: privWork.workRef }, { agent: builderAgent, callId: 'bl-p1' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => builderListTool.execute({ work: 'W_MISSING' }, { agent: builderAgent, callId: 'bl-p2' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => chiefListTool.execute({ work: privWork.workRef }, { agent: chiefAgent, callId: 'bl-p3' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => chiefListTool.execute({ work: 'W_MISSING' }, { agent: chiefAgent, callId: 'bl-p4' }),
    { code: 'forbidden' },
  )

  // omnimux_bot_list({}) includes Active delegations and excludes private/dedup works
  const mainRosterView = await chiefListTool.execute({}, { agent: chiefAgent, callId: 'bl-all' })
  assert.match(mainRosterView, /Active delegations:/)
  assert.match(mainRosterView, new RegExp(`#${queuedWork.workRef}`))
  assert.equal(mainRosterView.includes('W99'), false)
  assert.equal(mainRosterView.includes('W78'), false)

  // Blocker name redaction when a Private Bot holds a running lock
  h.runtime.scheduler.activeClaims.delete(builder.sessionId)
  const privBlockerDiag = h.runtime.scheduler.explainQueuedWork(
    { ...queuedWork, workspaceDir: h.privDir },
    { viewerBotId: animator.botId },
  )
  assert.equal(privBlockerDiag.waitingReason, 'workspace_write_lock')
  assert.equal(privBlockerDiag.blockerBotName, 'private Bot')
  assert.equal(privBlockerDiag.blockerWorkRef, null)

  // privacyScoped work on a non-private Bot must also be redacted from unrelated viewers
  const { work: scopedBlocker } = db.createWork({
    workId: 'w_scoped_blk',
    workRef: 'W98',
    botId: builder.botId,
    kind: 'task',
    status: 'running',
    workspaceDir: h.wsDir,
    workspaceMode: 'write',
    sessionId: builder.sessionId,
    visibility: 'private',
    privacyScoped: true,
    title: 'Scoped delegated task',
  })
  h.runtime.scheduler.activeClaims.set(builder.sessionId, { workId: scopedBlocker.workId, claimToken: 'tok-s' })
  const scopedDiag = h.runtime.scheduler.explainQueuedWork(queuedWork, { viewerBotId: animator.botId })
  assert.equal(scopedDiag.waitingReason, 'workspace_write_lock')
  assert.equal(scopedDiag.blockerBotName, 'private Bot')
  assert.equal(scopedDiag.blockerWorkRef, null)
  h.runtime.scheduler.activeClaims.delete(builder.sessionId)
  db.settleWork({ workId: scopedBlocker.workId, outcome: 'done', force: true })

  // Settle w_blocker, then verify SQLite holdsWorkspace blocker is detected even with empty activeClaims
  db.settleWork({ workId: blockerWork.workId, outcome: 'done', force: true })
  const { work: holdWork } = db.createWork({
    workId: 'w_hold',
    workRef: 'W95',
    botId: builder.botId,
    kind: 'task',
    status: 'needs_verification',
    workspaceDir: h.wsDir,
    workspaceMode: 'write',
    sessionId: builder.sessionId,
    title: 'Unverified write work',
  })
  const rawHold = new DatabaseSync(h.runtime.scheduler.dbPath)
  try {
    rawHold.prepare("UPDATE works SET pause_reason = 'delivery_probe_timeout' WHERE work_id = ?").run(holdWork.workId)
  } finally {
    rawHold.close()
  }
  const holdDiag = h.runtime.scheduler.explainQueuedWork(queuedWork, { viewerBotId: animator.botId })
  assert.equal(holdDiag.waitingReason, 'workspace_write_lock')
  assert.equal(holdDiag.blockerBotName, 'Builder')
  assert.equal(holdDiag.blockerWorkRef, 'W95')

  // Session verification hold on the same session takes precedence
  const sameSessionHoldDiag = h.runtime.scheduler.explainQueuedWork(
    { ...queuedWork, sessionId: builder.sessionId, workspaceDir: h.privDir },
    { viewerBotId: animator.botId },
  )
  assert.equal(sameSessionHoldDiag.waitingReason, 'session_verification_hold')
  assert.equal(sameSessionHoldDiag.blockerBotName, 'Builder')
  db.settleWork({ workId: holdWork.workId, outcome: 'done', force: true })

  // Stage distinctions: submitted (idle), claimed (running without liveTurn), pending_session_bind, target_session_busy
  assert.equal(h.runtime.scheduler.explainQueuedWork({ ...queuedWork, status: 'idle' }).stage, 'submitted')
  assert.equal(h.runtime.scheduler.explainQueuedWork({ ...queuedWork, status: 'running' }).stage, 'claimed')
  assert.equal(
    h.runtime.scheduler.explainQueuedWork({ ...queuedWork, meta: { pendingSessionBind: true } }).waitingReason,
    'pending_session_bind',
  )
  const busyAgent = h.agentsMap.get(animator.sessionId)
  busyAgent.status = 'running'
  assert.equal(
    h.runtime.scheduler.explainQueuedWork({ ...queuedWork, sessionId: animator.sessionId, workspaceMode: 'read' }).waitingReason,
    'target_session_busy',
  )
  busyAgent.status = 'idle'

  // Cancel queued work while all SQLite blockers are settled -> both targeted and broad kicks MUST NOT start it
  const cancelTool = h.root.tools.get('omnimux_bot_cancel_work', chiefAgent)
  await cancelTool.execute({ target: queuedWork.workRef, reason: 'Avoid duplicate render' }, { agent: chiefAgent, callId: 'cw-1' })
  assert.equal(db.getWork(queuedWork.workId).status, 'stopped')
  const promptsBefore = h.prompts.length
  await h.runtime.scheduler.kickScheduler({ workId: queuedWork.workId })
  await h.runtime.scheduler.kickScheduler()
  assert.equal(db.getWork(queuedWork.workId).status, 'stopped')
  assert.equal(h.prompts.length, promptsBefore)

  // Closed coordDb reports coordination_db_unavailable instead of ready_pending_dispatch
  db.settleWork({ workId: privWork.workId, outcome: 'done', force: true })
  const closedSched = h.runtime.scheduler
  const origClosed = db.isClosed
  db.isClosed = () => true
  try {
    assert.equal(closedSched.explainQueuedWork(queuedWork).waitingReason, 'coordination_db_unavailable')
  } finally {
    db.isClosed = origClosed
  }
})

test('omnimux_bot_task_list merges peer handoff task delegations inline using task object lookup', async () => {
  const peerTask = {
    id: 't-peer',
    title: 'Peer delegated render',
    status: 'queued',
    workId: 'w_peer_1',
    startedAt: Date.now() - 5_000,
  }
  const selfTask = {
    id: 't-self',
    title: 'Self background scan',
    status: 'running',
    startedAt: Date.now() - 2_000,
  }
  const bot = { id: 'b-ani', name: 'Animator', tasks: [peerTask, selfTask] }
  const works = [
    {
      workId: 'w_peer_1',
      workRef: 'W50',
      botId: bot.id,
      kind: 'task',
      originKind: 'bot',
      status: 'queued',
      title: 'Peer delegated render',
    },
    {
      workId: 'task:t-self',
      workRef: 'W79',
      botId: bot.id,
      kind: 'task',
      originKind: 'task',
      status: 'running',
      title: 'Self background scan',
    },
  ]
  const taskWorkIdOf = task => {
    if (!task) return undefined
    return task.workId ?? task.exchangeId ?? `task:${task.id}`
  }
  const { definitions } = createBotTaskTools({
    ctx: {},
    botOf: id => (id === bot.id ? bot : undefined),
    scheduler: {
      explainQueuedWork: w => ({
        stage: w.status,
        waitingReason: w.status === 'queued' ? 'workspace_write_lock' : null,
        blockerBotName: w.status === 'queued' ? 'Builder' : null,
        blockerWorkRef: w.status === 'queued' ? 'W10' : null,
        queuedMs: 5_000,
        staleWait: false,
      }),
    },
    hasCoordDb: () => true,
    coordDb: () => ({
      listWorks: () => works,
      listCalls: () => [],
      getWork: () => undefined,
    }),
    isTaskCaller: () => false,
    callerScopeOf: () => ({ bot, roomId: undefined }),
    taskWorkIdOf,
    needInputWorksFor: () => [],
  })
  const taskListDef = definitions.find(d => d.name === 'omnimux_bot_task_list')
  const output = await taskListDef.execute({}, { agent: { id: 's-ani' }, callId: 'tl-inline' })
  assert.match(output, /^t-peer \| Peer delegated render \| queued \| started .+ \| #W50 \| stage: queued \| waiting: workspace_write_lock \(Builder #W10\)/m)
  assert.equal((output.match(/#W50/g) ?? []).length, 1)
  assert.equal(output.includes('Incoming & active delegations:'), false)
  assert.equal(output.includes('#W79'), false)
})
