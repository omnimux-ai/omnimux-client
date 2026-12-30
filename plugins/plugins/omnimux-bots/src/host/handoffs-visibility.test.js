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
  const priv = await h.runtime.run({ requestId: 'v-priv', action: 'createBot', name: 'Vault', workDir: h.privDir, private: true, role: 'Guard', instructions: 'Private' })

  const chiefAgent = h.agentsMap.get(chief.sessionId)
  const animatorAgent = h.agentsMap.get(animator.sessionId)
  const builderAgent = h.agentsMap.get(builder.sessionId)
  const db = h.runtime.scheduler.coordDb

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

  // Caller and callee query the exact same #W... via omnimux_bot_list
  const listTool = h.root.tools.get('omnimux_bot_list', chiefAgent)
  const callerDetail = await listTool.execute({ work: `#${queuedWork.workRef}` }, { agent: chiefAgent, callId: 'bl-1' })
  assert.match(callerDetail, /stage: queued/)
  assert.match(callerDetail, /workspace_write_lock/)
  assert.match(callerDetail, /Builder #W0/)

  // Age queued work beyond 120s default staleWaitMs -> both queries emit [STALE]
  const rawSql = new DatabaseSync(h.runtime.scheduler.dbPath)
  try {
    rawSql.prepare('UPDATE works SET created_at = ? WHERE work_id = ?').run(Date.now() - 180_000, queuedWork.workId)
  } finally {
    rawSql.close()
  }
  const staleCallerView = await listTool.execute({ work: queuedWork.workRef }, { agent: chiefAgent, callId: 'bl-2' })
  assert.match(staleCallerView, /\[STALE\]/)
  const staleCalleeView = await taskListTool.execute({}, { agent: animatorAgent, callId: 'tl-2' })
  assert.match(staleCalleeView, /\[STALE\]/)

  // Private Bot work redaction: non-participant Builder cannot inspect Vault's work
  const { work: privWork } = db.createWork({
    workId: 'w_priv',
    workRef: 'W99',
    botId: priv.botId,
    kind: 'task',
    status: 'queued',
    workspaceDir: h.privDir,
    workspaceMode: 'write',
    sessionId: priv.sessionId,
    privacyScoped: true,
    title: 'Private task',
  })
  await assert.rejects(
    () => listTool.execute({ work: privWork.workRef }, { agent: builderAgent, callId: 'bl-p1' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => listTool.execute({ work: 'W_MISSING' }, { agent: builderAgent, callId: 'bl-p2' }),
    { code: 'forbidden' },
  )
  // Blocker name redaction when a Private Bot holds a lock
  h.runtime.scheduler.activeClaims.delete(builder.sessionId)
  const privBlockerDiag = h.runtime.scheduler.explainQueuedWork(
    { ...queuedWork, workspaceDir: h.privDir },
    { viewerBotId: animator.botId },
  )
  assert.equal(privBlockerDiag.waitingReason, 'ready_pending_dispatch')
  h.runtime.scheduler.activeClaims.set(priv.sessionId, { workId: privWork.workId, claimToken: 'tok-p' })
  const privLockedDiag = h.runtime.scheduler.explainQueuedWork(
    { ...queuedWork, workspaceDir: h.privDir },
    { viewerBotId: animator.botId },
  )
  assert.equal(privLockedDiag.waitingReason, 'workspace_write_lock')
  assert.equal(privLockedDiag.blockerBotName, 'private Bot')
  assert.equal(privLockedDiag.blockerWorkRef, null)
  h.runtime.scheduler.activeClaims.delete(priv.sessionId)

  // Cancel queued work before releasing blocker -> scheduler kick MUST NOT start it
  const cancelTool = h.root.tools.get('omnimux_bot_cancel_work', chiefAgent)
  await cancelTool.execute({ target: queuedWork.workRef, reason: 'Avoid duplicate render' }, { agent: chiefAgent, callId: 'cw-1' })
  assert.equal(db.getWork(queuedWork.workId).status, 'stopped')
  const promptsBefore = h.prompts.length
  await h.runtime.scheduler.kickScheduler({ workId: queuedWork.workId })
  assert.equal(db.getWork(queuedWork.workId).status, 'stopped')
  assert.equal(h.prompts.length, promptsBefore)
})
