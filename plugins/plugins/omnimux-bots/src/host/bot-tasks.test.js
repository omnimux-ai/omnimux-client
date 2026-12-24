import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApprovalsService } from './approvals.js'
import { createBotTasksService } from './bot-tasks.js'
import { createHandoffsService } from './handoffs.js'
import { createScheduler } from './scheduler.js'
import { indexSessions } from './state.js'

function createTasksFixture(root, { contextRatio = 0.25, forkErrorCode, beforeModel, beforeCommit, withStateLock, onSideChatFailureAlert } = {}) {
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  const altDir = join(root, 'worktree-alt')
  const privDir = join(root, 'priv')
  for (const d of [dshHome, teamDir, altDir, privDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const tools = new Map()
  const sessions = new Map()
  const agents = new Map()
  const prompts = []
  const killedJobs = []
  const activeJobsBySession = new Map()
  const cancelledApprovals = []
  const permissionCalls = []
  const modelCalls = []
  let seq = 0

  const bot = {
    id: 'bot-1',
    name: 'Reviewer',
    workspaceId: 'ws-team',
    workDir: teamDir,
    sessionId: 'sess-fg',
    model: 'deepseek/deepseek-chat',
    permission: 'ask',
    extraDirs: [],
    tasks: [],
    segments: [],
  }
  const privBot = {
    id: 'bot-priv',
    name: 'Private',
    workDir: privDir,
    sessionId: 'sess-priv',
    private: true,
    tasks: [],
    segments: [],
  }
  let state = {
    revision: 1,
    bots: { [bot.id]: bot, [privBot.id]: privBot },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const fgEvents = [
    { seq: 0, type: 'user/message', data: { content: [{ type: 'text', text: 'Check PR 10' }] } },
    { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Looking at files now.' }] }, usage: { inputTokens: Math.round(contextRatio * 100_000) } } },
    { seq: 2, type: 'turn/end', data: { usage: { inputTokens: Math.round(contextRatio * 100_000) } } },
  ]
  const fgSession = {
    id: 'sess-fg',
    header: { id: 'sess-fg', cwd: teamDir, isSeeded: false },
    events: fgEvents,
    requestContext: () => ({ contextWindow: 100_000 }),
  }
  sessions.set('sess-fg', fgSession)
  const fgAgent = { id: 'sess-fg', session: fgSession, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} }
  agents.set('sess-fg', fgAgent)

  const emitDispatch = (name, args) => {
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', name, args)
  }

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => {
        const cur = handlers.get(event) ?? []
        handlers.set(event, cur.filter(x => x !== fn))
      }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get(name) {
      if (name === 'jobs') {
        return {
          list: sid => activeJobsBySession.get(sid) ?? [],
          kill: (jobId, sid, reason) => {
            killedJobs.push({ jobId, sid, reason })
            activeJobsBySession.set(sid, (activeJobsBySession.get(sid) ?? []).filter(j => j.id !== jobId))
          },
        }
      }
      return undefined
    },
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), header: s.header, source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd: cwd ?? teamDir, isSeeded: false }, events: [] }
        sessions.set(sessionId, s)
        agents.set(sessionId, { id: sessionId, session: s, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
        return { sessionId }
      },
      async fork({ sessionId }) {
        if (forkErrorCode) throw Object.assign(new Error(forkErrorCode), { code: forkErrorCode })
        const forkedId = `fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...fgEvents] }
        sessions.set(forkedId, s)
        agents.set(forkedId, { id: forkedId, session: s, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
        return { sessionId: forkedId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        prompts.push(input)
        const s = sessions.get(input.sessionId)
        s?.events.push({ seq: s.events.length, type: 'agent/inbox/spliced', data: { target: input.mode === 'steer' ? 'next-step' : 'next-turn', inserted: [{ id: input.requestId, content: input.content, source: { kind: 'user', rpcId: input.requestId } }] } })
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    inputBlocked: () => false,
  })

  const handoffs = {
    resolveWorkForSession: () => undefined,
    keepResultFile: () => undefined,
    needsConfirmationOf: () => undefined,
    resolveWork: () => undefined,
  }
  const newBotTasksService = () => createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    withStateLock,
    async commitState(next) {
      await beforeCommit?.(next)
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roomOf: id => Object.values(state.rooms).find(room => room.id === id),
    runtimeConfig: {
      applyBotModel: async (b, opts) => {
        await beforeModel?.()
        modelCalls.push({ botId: b.id, sessions: opts.sessions })
        return { appliedModel: b.model }
      },
      applyPermission: async (b, sid) => {
        permissionCalls.push({ botId: b.id, permission: b.permission, sid })
        return b.permission
      },
    },
    extraFolders: { approveFolder: async () => ({ allowed: true, added: [] }) },
    scheduler,
    handoffs,
    approvals: { cancelApprovalsForSession: sid => { cancelledApprovals.push(sid); return 0 } },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
    onSideChatFailureAlert,
  })

  const botTasks = newBotTasksService()
  return {
    ctx,
    newBotTasksService,
    dshHome,
    teamDir,
    altDir,
    privDir,
    getState: () => state,
    updateState(mutate) {
      const next = structuredClone(state)
      mutate(next)
      owned = indexSessions(next)
      state = next
    },
    handoffs,
    tools,
    sessions,
    agents,
    prompts,
    killedJobs,
    activeJobsBySession,
    cancelledApprovals,
    permissionCalls,
    modelCalls,
    scheduler,
    botTasks,
    emitDispatch,
    emitSessionEvent(sessionId, event) {
      const session = sessions.get(sessionId)
      session.events.push({ ...event, seq: session.events.length })
      for (const handler of handlers.get('session/event') ?? []) handler(session, event)
    },
    cleanup() {
      botTasks.close()
      scheduler.close()
    },
  }
}

test('start_task forks <=60% context with C16 model+permission reapply, enforces 2-level hierarchy, sends without killing jobs, and paginates read', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-fork-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createTasksFixture(root, { contextRatio: 0.35 })
  t.after(() => h.cleanup())

  const startTool = h.tools.get('omnimux_bot_start_task').def
  const sendTool = h.tools.get('omnimux_bot_task_send').def
  const stopTool = h.tools.get('omnimux_bot_task_stop').def
  const listTool = h.tools.get('omnimux_bot_task_list').def
  const readTool = h.tools.get('omnimux_bot_task_read').def

  const fgExec = { agent: h.agents.get('sess-fg'), callId: 'tc-1' }
  const startedText = await startTool.execute({ title: 'Audit logs', brief: 'Inspect log truncation' }, fgExec)
  assert.equal(typeof startedText, 'string')
  assert.match(startedText, /with forked chat context/)
  assert.equal(startedText.includes('·'), false)

  const task = h.getState().bots['bot-1'].tasks[0]
  assert.equal(task.forked, true)
  assert.equal(h.modelCalls.some(c => c.sessions.includes(task.sessionId)), true)
  assert.equal(h.permissionCalls.some(c => c.sid === task.sessionId && c.permission === 'ask'), true)

  // Strict 2-level flat hierarchy: task agent gets when=false AND execute throws forbidden
  const taskAgent = h.agents.get(task.sessionId)
  const taskExec = { agent: taskAgent, callId: 'tc-nested' }
  for (const name of ['omnimux_bot_start_task', 'omnimux_bot_task_send', 'omnimux_bot_task_stop', 'omnimux_bot_task_list', 'omnimux_bot_task_read']) {
    const entry = h.tools.get(name)
    assert.equal(entry.opts.when({ agent: taskAgent }), false)
    await assert.rejects(entry.def.execute({ title: 'Nested', brief: 'No', task: task.id, text: 'Hi' }, taskExec), { code: 'forbidden' })
  }

  // task_send keeps running ctx.jobs alive
  h.activeJobsBySession.set(task.sessionId, [{ id: 'job-1', status: 'running' }])
  const sendInput = { task: task.id, text: 'Also check stderr' }
  const sendExec = { agent: h.agents.get('sess-fg'), callId: 'call-0', token: Symbol('dsh.tool.execution') }
  const sendText = await sendTool.execute(sendInput, sendExec)
  assert.match(sendText, /Sent follow-up/)
  const promptCount = h.prompts.length
  assert.equal(await sendTool.execute(sendInput, sendExec), sendText)
  assert.equal(h.prompts.length, promptCount)
  await assert.rejects(sendTool.execute({ ...sendInput, text: 'Changed' }, sendExec), { code: 'conflict' })
  await sendTool.execute(sendInput, { ...sendExec, token: Symbol('dsh.tool.execution') })
  assert.equal(h.prompts.length, promptCount + 1)
  assert.equal(h.killedJobs.length, 0)
  assert.equal(h.activeJobsBySession.get(task.sessionId).length, 1)

  // task_list & task_read pagination without middle dots
  const listText = await listTool.execute({}, { agent: h.agents.get('sess-fg'), callId: 'tc-list' })
  assert.match(listText, /Audit logs/)
  assert.equal(listText.includes('·'), false)

  const taskSess = h.sessions.get(task.sessionId)
  const bigReply = 'LINE-'.repeat(200)
  taskSess.events.push(
    { seq: taskSess.events.length, type: 'turn/start', data: {} },
    { seq: taskSess.events.length + 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: bigReply }] } } },
  )
  const page1 = await readTool.execute({ task: task.id, offset: 0, limit: 300 }, { agent: h.agents.get('sess-fg'), callId: 'tc-r1' })
  assert.match(page1, /Truncated at 300\//)
  const page2 = await readTool.execute({ task: task.id, offset: 300, limit: 800 }, { agent: h.agents.get('sess-fg'), callId: 'tc-r2' })
  assert.equal(page2.includes('Truncated at'), false)
  assert.equal(page1.includes('·'), false)

  // task_stop kills active ctx.jobs and cancels approvals
  const stopText = await stopTool.execute({ task: task.id, reason: 'No longer needed' }, { agent: h.agents.get('sess-fg'), callId: 'tc-stop' })
  assert.match(stopText, /Stopped task/)
  assert.equal(h.killedJobs.length, 1)
  assert.ok(h.cancelledApprovals.includes(task.sessionId))
  assert.equal(h.getState().bots['bot-1'].tasks[0].status, 'stopped')
})

test('start_task falls back cleanly when context > 60% or different workdir, and fg-handoff is idempotent', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-fallback-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const h = createTasksFixture(root, { contextRatio: 0.78 })
  t.after(() => h.cleanup())

  const startTool = h.tools.get('omnimux_bot_start_task').def
  const fgExec = { agent: h.agents.get('sess-fg'), callId: 'tc-over' }
  const overText = await startTool.execute({ title: 'Fresh context task', brief: 'Over threshold' }, fgExec)
  assert.match(overText, /fresh session with recent summary/)
  const task1 = h.getState().bots['bot-1'].tasks[0]
  assert.equal(task1.forked, false)
  // Fresh session prompt includes bounded recent conversation summary
  const initPrompt = h.prompts.find(p => p.sessionId === task1.sessionId)?.content?.[0]?.text ?? ''
  assert.match(initPrompt, /\[Recent context from your own chat\]/)

  // Separate workdir also uses fresh non-forked session & forbids overlapping private bot dir
  await assert.rejects(
    startTool.execute({ title: 'Priv overlap', brief: 'No', workdir: h.privDir }, { agent: h.agents.get('sess-fg'), callId: 'tc-priv' }),
    { code: 'conflict' },
  )
  await startTool.execute({ title: 'Alt dir task', brief: 'Worktree check', workdir: h.altDir }, { agent: h.agents.get('sess-fg'), callId: 'tc-alt' })
  const task2 = h.getState().bots['bot-1'].tasks[1]
  assert.equal(task2.workDir, realpathSync(h.altDir))
  assert.equal(task2.forked, false)

  // Manual fg-handoff swaps foreground session and replays idempotently via operationId
  const moved = await h.botTasks.moveForegroundToBackground({
    botId: 'bot-1',
    expectedSessionId: 'sess-fg',
    operationId: 'fg-op-1',
  })
  assert.equal(moved.moved, true)
  assert.notEqual(moved.sessionId, 'sess-fg')
  const replay = await h.botTasks.moveForegroundToBackground({
    botId: 'bot-1',
    expectedSessionId: 'sess-fg',
    operationId: 'fg-op-1',
  })
  assert.deepEqual(replay, moved)
  assert.equal(h.getState().bots['bot-1'].sessionId, moved.sessionId)
})

test('concurrent task completions on the same Bot serialize cleanly and failed auto fg-handoff does not drop inbox messages', { timeout: 3000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-race-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const tools = new Map()
  const sessions = new Map()
  const agents = new Map()
  let seq = 0
  let pauseNextCommit = false
  let failCommit = false
  const commitEntered = Promise.withResolvers()
  const resumeCommit = Promise.withResolvers()
  const handoffFailed = Promise.withResolvers()

  const bot = {
    id: 'bot-1',
    name: 'Reviewer',
    workspaceId: 'ws-team',
    workDir: teamDir,
    sessionId: 'sess-fg',
    tasks: [],
    segments: [],
  }
  let state = { revision: 1, bots: { [bot.id]: bot }, rooms: {}, operations: {}, completedMoveOps: {} }
  let owned = indexSessions(state)
  const fgSess = { id: 'sess-fg', header: { id: 'sess-fg', cwd: teamDir, isSeeded: false }, events: [] }
  sessions.set('sess-fg', fgSess)
  const fgInbox = {
    nextTurn: [],
    nextStep: [],
    remove(id) {
      const idx = this.nextTurn.findIndex(m => m.id === id)
      if (idx === -1) return false
      this.nextTurn.splice(idx, 1)
      return true
    },
  }
  const fgAgent = { id: 'sess-fg', session: fgSess, status: 'running', inbox: fgInbox, cancel() {} }
  agents.set('sess-fg', fgAgent)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: { register(def, opts) { tools.set(def.name, { def, opts }); return () => tools.delete(def.name) } },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd: cwd ?? teamDir, isSeeded: false }, events: [] }
        sessions.set(sessionId, s)
        agents.set(sessionId, { id: sessionId, session: s, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt() { return { accepted: true } },
    },
    logger: { warn() {} },
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    inputBlocked: () => false,
  })
  t.after(() => scheduler.close())

  const botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      if (pauseNextCommit) {
        pauseNextCommit = false
        commitEntered.resolve()
        await resumeCommit.promise
      }
      if (failCommit) throw new Error('Simulated commit failure')
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs: { resolveWorkForSession: () => undefined, keepResultFile: () => undefined, resolveWork: () => undefined },
    approvals: { cancelApprovalsForSession: () => 0 },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
    warn(message, error) {
      if (message === 'omnimux-bots: auto fg-handoff failed') handoffFailed.resolve(error)
    },
  })
  t.after(() => botTasks.close())

  // 1. Start 2 tasks on the same Bot and complete them concurrently while the first commit is pending.
  const startTool = tools.get('omnimux_bot_start_task').def
  const fgExec = { agent: fgAgent, callId: 'c-1' }
  await startTool.execute({ title: 'Task A', brief: 'Work A' }, fgExec)
  await startTool.execute({ title: 'Task B', brief: 'Work B' }, { agent: fgAgent, callId: 'c-2' })
  const [taskA, taskB] = state.bots['bot-1'].tasks
  assert.equal(taskA.status, 'running')
  assert.equal(taskB.status, 'running')

  pauseNextCommit = true
  const turnEnded = { type: 'turn/end', data: { reason: { kind: 'completed' } } }
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(taskA.sessionId), turnEnded)
  }
  await commitEntered.promise
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(taskB.sessionId), turnEnded)
  }
  resumeCommit.resolve()
  await botTasks.flushSettled()
  assert.equal(state.bots['bot-1'].tasks.find(x => x.id === taskA.id).status, 'done')
  assert.equal(state.bots['bot-1'].tasks.find(x => x.id === taskB.id).status, 'done')

  // 2. Auto fg-handoff failure must NOT remove user message from agent.inbox
  failCommit = true
  scheduler.coordDb.createWork({
    workId: 'w-peer-fail',
    botId: 'bot-1',
    kind: 'task',
    logicalAddress: 'task:w-peer-fail',
    status: 'running',
    originKind: 'bot',
    sessionId: 'sess-fg',
  })
  scheduler.activeClaims.set('sess-fg', { workId: 'w-peer-fail', claimToken: 'clm-1' })
  const usrMsg = { id: 'msg-keep-1', role: 'user', content: [{ type: 'text', text: 'Do not drop me' }], source: { kind: 'user', rpcId: 'rpc-keep-1' } }
  fgInbox.nextTurn.push(usrMsg)
  for (const fn of handlers.get('agent/inbox/inserted') ?? []) fn({ agent: fgAgent, message: usrMsg })
  assert.match((await handoffFailed.promise).message, /Simulated commit failure/)
  assert.equal(fgInbox.nextTurn.length, 1)
  assert.equal(fgInbox.nextTurn[0].id, 'msg-keep-1')
  assert.equal(state.bots['bot-1'].sessionId, 'sess-fg')
})

test('auto fg-handoff handles DSH ReactLoopInbox.claim() during pending fork() across next-step, next-turn, claimed-before-prestep, and blocked settlement', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-claim-race-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const prompts = []
  let seq = 0
  let blockedSessions = new Set()
  let pendingForkGate = null

  const createDshInbox = () => ({
    nextTurn: [],
    nextStep: [],
    claim(target, turn, agent, { emitClaimed = false } = {}) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) {
        claimed.push(...this.nextTurn.splice(0, 1))
      }
      if (emitClaimed) {
        for (const message of claimed) {
          for (const fn of handlers.get('agent/inbox/claimed') ?? []) {
            fn({ agent, message, turn })
          }
        }
      }
      return claimed
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const runPreStepWaterfall = (payload, terminal) => {
    const list = [...(handlers.get('agent/pre-step') ?? [])]
    let i = 0
    const next = () => {
      if (i < list.length) {
        const fn = list[i++]
        return fn(payload, next)
      }
      return terminal()
    }
    return Promise.resolve(next())
  }

  const bot = {
    id: 'bot-1',
    name: 'Worker',
    workspaceId: 'ws-team',
    workDir: teamDir,
    sessionId: 'sess-fg-1',
    tasks: [],
    segments: [],
  }
  let state = { revision: 1, bots: { [bot.id]: bot }, rooms: {}, operations: {}, completedMoveOps: {} }
  let owned = indexSessions(state)

  const makeSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    const a = { id, session: s, status: 'running', inbox: createDshInbox(), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeSession('sess-fg-1')

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: { register: () => () => {} },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async fork({ sessionId }) {
        if (pendingForkGate) await pendingForkGate()
        const forkedId = `sess-fg-fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...(sessions.get(sessionId)?.events ?? [])] }
        sessions.set(forkedId, s)
        agents.set(forkedId, { id: forkedId, session: s, status: 'idle', inbox: createDshInbox(), cancel() {} })
        return { sessionId: forkedId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        prompts.push(input)
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        if (input.mode === 'steer') a?.inbox.nextStep.push(msg)
        else a?.inbox.nextTurn.push(msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const inputBlocked = sid => blockedSessions.has(sid) || Boolean(owned.get(sid)?.blocked)
  // Mirror index.js { prepend: true } inputBlocked gate registered before scheduler & botTasks
  const offIndexGate = ctx.on('agent/pre-step', ({ agent }, next) => (
    inputBlocked(agent.id) ? Promise.resolve({ kind: 'reject' }) : next()
  ), { prepend: true })
  t.after(offIndexGate)

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    inputBlocked,
  })
  t.after(() => scheduler.close())

  const botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs: { resolveWorkForSession: () => undefined, keepResultFile: () => undefined, resolveWork: () => undefined },
    approvals: { cancelApprovalsForSession: () => 0 },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  // --- Case A: next-step steer (step > 1) during active peer work #W1 while fork() is pending ---
  const oldSidA = 'sess-fg-1'
  const agentA = agents.get(oldSidA)
  scheduler.coordDb.createWork({
    workId: 'w-peer-a',
    workRef: 'W1',
    botId: 'bot-1',
    kind: 'task',
    logicalAddress: 'task:w-peer-a',
    status: 'running',
    originKind: 'bot',
    sessionId: oldSidA,
  })
  scheduler.activeClaims.set(oldSidA, { workId: 'w-peer-a', claimToken: 'clm-a', claimedRevision: 0, claimedInboxSeq: 0, throughSeq: 0, deliveredSeqs: [], forceSettle: true })
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(oldSidA), { type: 'turn/start', data: { turn: 1 } })
  }

  let releaseForkA
  pendingForkGate = () => new Promise((resolve) => { releaseForkA = resolve })

  const steerMsg = { id: 'msg-steer-1', role: 'user', content: [{ type: 'text', text: 'User interrupt A' }], source: { kind: 'user', rpcId: 'rpc-steer-1' } }
  agentA.inbox.nextStep.push(steerMsg)
  for (const fn of handlers.get('agent/inbox/inserted') ?? []) fn({ agent: agentA, message: steerMsg })

  // DSH ReactLoopInbox.claim() pops steerMsg BEFORE agent/pre-step runs (step = 2)
  const claimedA = agentA.inbox.claim('next-step', 1, agentA)
  assert.equal(claimedA.length, 1)
  const preStepPromiseA = runPreStepWaterfall(
    { agent: agentA, messages: claimedA, turn: 1, step: 2 },
    () => ({ kind: 'enter', messages: [...claimedA] }),
  )

  await new Promise(resolve => setTimeout(resolve, 15))
  releaseForkA()
  const decisionA = await preStepPromiseA
  await new Promise(resolve => setTimeout(resolve, 25))

  assert.equal(decisionA.kind, 'enter')
  assert.deepEqual(decisionA.messages, [])
  const newFgSidA = state.bots['bot-1'].sessionId
  assert.notEqual(newFgSidA, oldSidA)
  assert.equal(prompts.filter(p => p.sessionId === newFgSidA).length, 1)
  assert.equal(prompts.find(p => p.sessionId === newFgSidA).content[0].text, 'User interrupt A')
  assert.equal(scheduler.coordDb.getWork('w-peer-a').status, 'running')

  // Active peer work #W1 completes normally without failing
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(oldSidA), { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Peer A done' }] } } })
    fn(sessions.get(oldSidA), { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(scheduler.coordDb.getWork('w-peer-a').status, 'done')
  assert.equal(state.bots['bot-1'].tasks.find(t => t.sessionId === oldSidA).status, 'done')

  // --- Case B: next-turn boundary (step === 1) while fork() is pending (+ runtime-context & unread note) ---
  const oldSidB = newFgSidA
  const agentB = agents.get(oldSidB)
  // Consume the forwarded Case A message on the new foreground session before Case B begins
  agentB.inbox.claim('next-turn', 1, agentB)
  scheduler.coordDb.createWork({
    workId: 'w-peer-b',
    workRef: 'W2',
    botId: 'bot-1',
    kind: 'task',
    logicalAddress: 'task:w-peer-b',
    status: 'running',
    originKind: 'bot',
    sessionId: oldSidB,
  })
  scheduler.activeClaims.set(oldSidB, { workId: 'w-peer-b', claimToken: 'clm-b', claimedRevision: 0, claimedInboxSeq: 0, throughSeq: 0, deliveredSeqs: [], forceSettle: true })
  scheduler.dispatchNote('w-peer-b', 'Silent unread context note')

  let releaseForkB
  pendingForkGate = () => new Promise((resolve) => { releaseForkB = resolve })

  const queueMsg = { id: 'msg-turn-1', role: 'user', content: [{ type: 'text', text: 'User queued B' }], source: { kind: 'user', rpcId: 'rpc-turn-1' } }
  agentB.inbox.nextTurn.push(queueMsg)
  for (const fn of handlers.get('agent/inbox/inserted') ?? []) fn({ agent: agentB, message: queueMsg })

  const claimedB = agentB.inbox.claim('next-turn', 2, agentB)
  const runtimeContextMsg = { id: 'ctx-1', role: 'user', content: [{ type: 'text', text: '<runtime/>' }], source: { kind: 'runtime-context' } }
  const preStepPromiseB = runPreStepWaterfall(
    { agent: agentB, messages: claimedB, turn: 2, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedB, runtimeContextMsg] }),
  )

  await new Promise(resolve => setTimeout(resolve, 15))
  releaseForkB()
  const decisionB = await preStepPromiseB
  await new Promise(resolve => setTimeout(resolve, 25))

  assert.equal(decisionB.kind, 'enter')
  assert.deepEqual(decisionB.messages, [])
  const newFgSidB = state.bots['bot-1'].sessionId
  assert.notEqual(newFgSidB, oldSidB)
  assert.equal(prompts.filter(p => p.sessionId === newFgSidB).length, 1)
  assert.equal(prompts.find(p => p.sessionId === newFgSidB).content[0].text, 'User queued B')
  assert.equal(scheduler.coordDb.getWork('w-peer-b').status, 'running')

  // Simulate turn/end { completed } (agent.ts:352) while work is parked/running, then legitimate blocked turn/end settles task
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(oldSidB), { type: 'turn/end', data: { reason: { kind: 'blocked' } } })
  }
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(scheduler.coordDb.getWork('w-peer-b').status, 'failed')
  assert.equal(state.bots['bot-1'].tasks.find(t => t.sessionId === oldSidB).status, 'failed')

  // --- Case C: agent/inbox/claimed fires while fork() finishes BEFORE agent/pre-step (tools.resolve() gap) ---
  const oldSidC = newFgSidB
  const agentC = agents.get(oldSidC)
  agentC.inbox.claim('next-turn', 1, agentC)
  scheduler.coordDb.createWork({
    workId: 'w-peer-c',
    workRef: 'W3',
    botId: 'bot-1',
    kind: 'task',
    logicalAddress: 'task:w-peer-c',
    status: 'running',
    originKind: 'bot',
    sessionId: oldSidC,
  })
  scheduler.activeClaims.set(oldSidC, { workId: 'w-peer-c', claimToken: 'clm-c', claimedRevision: 0, claimedInboxSeq: 0, throughSeq: 0, deliveredSeqs: [], forceSettle: true })

  let releaseForkC
  pendingForkGate = () => new Promise((resolve) => { releaseForkC = resolve })

  const gapMsg = { id: 'msg-gap-1', role: 'user', content: [{ type: 'text', text: 'User gap C' }], source: { kind: 'user', rpcId: 'rpc-gap-1' } }
  agentC.inbox.nextTurn.push(gapMsg)
  for (const fn of handlers.get('agent/inbox/inserted') ?? []) fn({ agent: agentC, message: gapMsg })

  // DSH claims synchronously and emits agent/inbox/claimed, then awaits tools.resolve() while fork() finishes
  const claimedC = agentC.inbox.claim('next-turn', 3, agentC, { emitClaimed: true })
  releaseForkC()
  await new Promise(resolve => setTimeout(resolve, 25))

  const newFgSidC = state.bots['bot-1'].sessionId
  assert.notEqual(newFgSidC, oldSidC)
  assert.equal(prompts.filter(p => p.sessionId === newFgSidC).length, 1)
  assert.equal(prompts.find(p => p.sessionId === newFgSidC).content[0].text, 'User gap C')

  // Now agent/pre-step fires after moveForegroundToBackground already settled: gapMsg must STILL be stripped!
  const decisionC = await runPreStepWaterfall(
    { agent: agentC, messages: claimedC, turn: 3, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedC, runtimeContextMsg] }),
  )
  assert.equal(decisionC.kind, 'enter')
  assert.deepEqual(decisionC.messages, [])

  // --- Case D: genuinely blocked/quarantined session still gets { kind: 'reject' } from index.js inputBlocked ---
  blockedSessions.add(newFgSidC)
  const blockedDecision = await runPreStepWaterfall(
    { agent: agents.get(newFgSidC), messages: [{ id: 'm-blk', role: 'user', content: [{ type: 'text', text: 'hi' }] }], turn: 1, step: 1 },
    () => ({ kind: 'enter', messages: [] }),
  )
  assert.deepEqual(blockedDecision, { kind: 'reject' })
})

test('auto fg-handoff preserves peer workId across Turn 1 ask_back ending during pending fork() and does not prematurely settle activeClaims on stripped step=1 empty turn/end', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-turn-races-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const tools = new Map()
  const prompts = []
  let seq = 0
  let pendingForkGate = null
  let pendingResolveGate = null

  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const createDshInbox = (agentRef) => ({
    nextTurn: [],
    nextStep: [],
    claim(target, turn) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) {
        claimed.push(...this.nextTurn.splice(0, 1))
      }
      for (const message of claimed) {
        for (const fn of handlers.get('agent/inbox/claimed') ?? []) {
          fn({ agent: agentRef(), message, turn })
        }
      }
      return claimed
    },
    insert(target, message) {
      if (target === 'next-step') this.nextStep.push(message)
      else this.nextTurn.push(message)
      for (const fn of handlers.get('agent/inbox/inserted') ?? []) {
        fn({ agent: agentRef(), message })
      }
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const runPreStepWaterfall = (payload, terminal) => {
    const list = [...(handlers.get('agent/pre-step') ?? [])]
    let i = 0
    const next = () => {
      if (i < list.length) {
        const fn = list[i++]
        return fn(payload, next)
      }
      return terminal()
    }
    return Promise.resolve(next())
  }

  const makeBotSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    let a
    a = { id, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeBotSession('sess-caller')
  makeBotSession('sess-worker-1')

  let state = {
    revision: 1,
    bots: {
      'bot-caller': { id: 'bot-caller', name: 'CallerB', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-caller', tasks: [], segments: [] },
      'bot-worker': { id: 'bot-worker', name: 'WorkerA', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-1', tasks: [], segments: [] },
    },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async fork({ sessionId }) {
        if (pendingForkGate) await pendingForkGate()
        const forkedId = `sess-fg-fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...(sessions.get(sessionId)?.events ?? [])] }
        sessions.set(forkedId, s)
        let a
        a = { id: forkedId, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
        agents.set(forkedId, a)
        return { sessionId: forkedId }
      },
      async resolveAgent(id) {
        if (pendingResolveGate) await pendingResolveGate(id)
        return { agent: agents.get(id) }
      },
      async rename() {},
      async prompt(input) {
        prompts.push(input)
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        a?.inbox.insert(input.mode === 'steer' ? 'next-step' : 'next-turn', msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const inputBlocked = sid => Boolean(owned.get(sid)?.blocked)
  const offIndexGate = ctx.on('agent/pre-step', ({ agent }, next) => (
    inputBlocked(agent.id) ? Promise.resolve({ kind: 'reject' }) : next()
  ), { prepend: true })
  t.after(offIndexGate)

  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const found = b.tasks.find(x => x.id === tid || x.workId === tid)
        if (found) return found.status === 'done' || found.status === 'failed' || found.status === 'stopped' ? undefined : found.sessionId
      }
    }
    return undefined
  }

  let botTasks
  let handoffs
  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked,
    answerText: (workId, reply, name) => handoffs.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
  })
  t.after(() => scheduler.close())

  handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-caller',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref),
    },
    scheduler,
    getBotTasks: () => botTasks,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs,
    approvals: { cancelApprovalsForSession: () => 0 },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const delegateTool = tools.get('omnimux_bot_delegate').def
  const askBackTool = tools.get('omnimux_bot_ask_back').def
  const answerTool = tools.get('omnimux_bot_answer_work').def

  // === Scenario (a) 1B_BUG: Turn 1 yields (ask_back) & ends while fork() is pending, then Turn 2 stripped empty turn/end ===
  const oldSid1 = state.bots['bot-worker'].sessionId
  await delegateTool.execute({ to: 'WorkerA', goal: 'Compute W1', request_id: 'req-1b-bug' }, { agent: agents.get('sess-caller'), callId: 'c-del-1' })
  const w1 = scheduler.coordDb.listWorks({ botId: 'bot-worker' }).find(w => w.kind === 'task')
  assert.ok(w1)

  const workerAgent1 = agents.get(oldSid1)
  const workerSess1 = sessions.get(oldSid1)
  const w1Claimed = workerAgent1.inbox.claim('next-turn', 1)
  assert.equal(w1Claimed.length, 1)
  emitEvent(workerSess1, 'turn/start', { turn: 1 })
  emitEvent(workerSess1, 'user/message', { source: w1Claimed[0].source })
  await askBackTool.execute({ question: 'Which format?' }, { agent: workerAgent1, callId: 'c-ask-1', concludeTurn() {} })

  let releaseFork1
  pendingForkGate = () => new Promise((resolve) => { releaseFork1 = resolve })
  const userMsg1 = { id: 'usr-1b-bug', role: 'user', content: [{ type: 'text', text: 'User chat during ask_back fork' }], source: { kind: 'user', rpcId: 'rpc-1b-bug' } }
  workerAgent1.inbox.insert('next-turn', userMsg1)

  // Turn 1 ends BEFORE fork() resolves!
  emitEvent(workerSess1, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'waiting')

  // Turn 2 opens (step === 1) for userMsg1, awaiting pending fork() inside offAutoHandoffPreStep
  emitEvent(workerSess1, 'turn/start', { turn: 2 })
  const claimedUser1 = workerAgent1.inbox.claim('next-turn', 2)
  const runtimeCtx = { id: 'ctx-1b', role: 'user', content: [{ type: 'text', text: '<runtime/>' }], source: { kind: 'runtime-context' } }
  const preStep2 = runPreStepWaterfall(
    { agent: workerAgent1, messages: claimedUser1, turn: 2, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedUser1, runtimeCtx] }),
  )

  await new Promise(resolve => setTimeout(resolve, 15))
  releaseFork1()
  const dec2 = await preStep2
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(dec2, { kind: 'enter', messages: [] })

  // Turn 2 emits stripped empty turn/end { completed } (DSH agent.ts:352, 418)
  emitEvent(workerSess1, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 30))

  const movedTask1 = state.bots['bot-worker'].tasks.find(tk => tk.sessionId === oldSid1)
  assert.ok(movedTask1)
  assert.equal(movedTask1.workId, w1.workId)
  assert.equal(movedTask1.status, 'waiting_work')
  assert.equal(owned.get(oldSid1)?.blocked, false)

  // CallerB calls omnimux_bot_answer_work -> wakes #W1 on oldSid1 and completes cleanly!
  await answerTool.execute({ work_id: w1.workRef, answer: 'Use JSON' }, { agent: agents.get('sess-caller'), callId: 'c-ans-1' })
  const ansMsg = workerAgent1.inbox.nextTurn.find(m => /Use JSON/.test(m.content?.[0]?.text ?? ''))
  assert.ok(ansMsg, 'answer must be delivered to oldSid1')
  const ansClaimed = workerAgent1.inbox.claim('next-turn', 3)
  emitEvent(workerSess1, 'turn/start', { turn: 3 })
  emitEvent(workerSess1, 'user/message', { source: ansClaimed[0].source })
  emitEvent(workerSess1, 'step/start', { turn: 3, step: 1 })
  emitEvent(workerSess1, 'assistant/message', { message: { content: [{ type: 'text', text: 'W1 JSON complete' }] } })
  emitEvent(workerSess1, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 30))

  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'done')
  assert.equal(state.bots['bot-worker'].tasks.find(tk => tk.id === movedTask1.id).status, 'done')

  // === Scenario (b) 1B_ADV: resolveAgent delayed, [userMsg, w1Msg] in next-turn, Turn 1 stripped empty turn/end ===
  pendingForkGate = null
  const oldSid2 = state.bots['bot-worker'].sessionId
  const workerAgent2 = agents.get(oldSid2)
  const workerSess2 = sessions.get(oldSid2)
  // Drain forwarded userMsg1 from new foreground session before Scenario (b)
  workerAgent2.inbox.claim('next-turn', 1)
  // Evict live agent from ctx.agents so deliverPrompt takes the resolveAgent() async path
  agents.delete(oldSid2)

  let releaseResolve2
  pendingResolveGate = (id) => (id === oldSid2 ? new Promise((resolve) => { releaseResolve2 = resolve }) : undefined)
  let releaseFork2
  pendingForkGate = () => new Promise((resolve) => { releaseFork2 = resolve })

  const del2Promise = delegateTool.execute({ to: 'WorkerA', goal: 'Compute W2', request_id: 'req-1b-adv' }, { agent: agents.get('sess-caller'), callId: 'c-del-2' })
  await new Promise(resolve => setTimeout(resolve, 15))
  const w2 = scheduler.coordDb.listWorks({ botId: 'bot-worker' }).find(w => w.workId !== w1.workId && w.kind === 'task')
  assert.ok(w2)

  // Re-attach agent2 so userMsg2 can enter inbox ahead of w2Msg before resolveAgent resolves
  agents.set(oldSid2, workerAgent2)
  const userMsg2 = { id: 'usr-1b-adv', role: 'user', content: [{ type: 'text', text: 'User arrives during resolveAgent' }], source: { kind: 'user', rpcId: 'rpc-1b-adv' } }
  workerAgent2.inbox.insert('next-turn', userMsg2)

  releaseResolve2()
  pendingResolveGate = null
  await del2Promise
  // Now nextTurn holds [userMsg2, w2Msg]!
  assert.equal(workerAgent2.inbox.nextTurn.length, 2)

  emitEvent(workerSess2, 'turn/start', { turn: 1 })
  const claimedTurn1Adv = workerAgent2.inbox.claim('next-turn', 1)
  assert.equal(claimedTurn1Adv[0].id, userMsg2.id)
  const preStepAdv1 = runPreStepWaterfall(
    { agent: workerAgent2, messages: claimedTurn1Adv, turn: 1, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedTurn1Adv, runtimeCtx] }),
  )
  await new Promise(resolve => setTimeout(resolve, 15))
  releaseFork2()
  const decAdv1 = await preStepAdv1
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(decAdv1, { kind: 'enter', messages: [] })

  // Turn 1 emits stripped empty turn/end { completed } while w2Msg is still in inbox!
  emitEvent(workerSess2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 30))

  // W2 MUST NOT be settled as 'done' with "finished without a reply."!
  const w2AfterTurn1 = scheduler.coordDb.getWork(w2.workId)
  assert.equal(w2AfterTurn1.status, 'running')
  assert.equal(scheduler.activeClaims.has(oldSid2), true)
  const movedTask2 = state.bots['bot-worker'].tasks.find(tk => tk.sessionId === oldSid2)
  assert.equal(movedTask2.workId, w2.workId)
  assert.equal(movedTask2.status, 'running')

  // Turn 2 executes w2Msg and settles W2 with its real reply!
  const claimedTurn2Adv = workerAgent2.inbox.claim('next-turn', 2)
  assert.equal(claimedTurn2Adv.length, 1)
  const decAdv2 = await runPreStepWaterfall(
    { agent: workerAgent2, messages: claimedTurn2Adv, turn: 2, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedTurn2Adv, runtimeCtx] }),
  )
  assert.equal(decAdv2.kind, 'enter')
  assert.ok(decAdv2.messages.some(m => m.id === claimedTurn2Adv[0].id))
  emitEvent(workerSess2, 'turn/start', { turn: 2 })
  emitEvent(workerSess2, 'user/message', { source: claimedTurn2Adv[0].source })
  emitEvent(workerSess2, 'step/start', { turn: 2, step: 1 })
  emitEvent(workerSess2, 'assistant/message', { message: { content: [{ type: 'text', text: 'Real W2 reply' }] } })
  emitEvent(workerSess2, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 30))

  const w2Done = scheduler.coordDb.getWork(w2.workId)
  assert.equal(w2Done.status, 'done')
  assert.equal(w2Done.resultSummary, 'Real W2 reply')
  assert.equal(state.bots['bot-worker'].tasks.find(tk => tk.id === movedTask2.id).status, 'done')
})

test('cancelling parked waiting work reconciles fg-handoff movedTask, bot-handoff task, cascade-stopped children, and pending approvals without a live turn (1G & 1I)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-cancel-parked-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  const teamDirB = join(root, 'team-b')
  for (const d of [dshHome, teamDir, teamDirB]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const tools = new Map()
  let seq = 0

  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const createDshInbox = (agentRef) => ({
    nextTurn: [],
    nextStep: [],
    claim(target, turn) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) {
        claimed.push(...this.nextTurn.splice(0, 1))
      }
      for (const message of claimed) {
        for (const fn of handlers.get('agent/inbox/claimed') ?? []) {
          fn({ agent: agentRef(), message, turn })
        }
      }
      return claimed
    },
    insert(target, message) {
      if (target === 'next-step') this.nextStep.push(message)
      else this.nextTurn.push(message)
      for (const fn of handlers.get('agent/inbox/inserted') ?? []) {
        fn({ agent: agentRef(), message })
      }
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const makeBotSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    let a
    a = { id, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeBotSession('sess-caller')
  makeBotSession('sess-worker-a')
  makeBotSession('sess-worker-b')

  let state = {
    revision: 1,
    bots: {
      'bot-caller': { id: 'bot-caller', name: 'CallerB', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-caller', tasks: [], segments: [] },
      'bot-a': { id: 'bot-a', name: 'WorkerA', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-a', tasks: [], segments: [] },
      'bot-b': { id: 'bot-b', name: 'WorkerB', workDir: teamDirB, sessionId: 'sess-worker-b', tasks: [], segments: [] },
    },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd: cwd ?? teamDir, isSeeded: false }, events: [] }
        sessions.set(sessionId, s)
        let a
        a = { id: sessionId, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
        agents.set(sessionId, a)
        return { sessionId }
      },
      async fork({ sessionId }) {
        const forkedId = `sess-fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...(sessions.get(sessionId)?.events ?? [])] }
        sessions.set(forkedId, s)
        let a
        a = { id: forkedId, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
        agents.set(forkedId, a)
        return { sessionId: forkedId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        a?.inbox.insert(input.mode === 'steer' ? 'next-step' : 'next-turn', msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const inputBlocked = sid => Boolean(owned.get(sid)?.blocked)
  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const found = b.tasks.find(x => x.id === tid || x.workId === tid)
        if (found) return found.status === 'done' || found.status === 'failed' || found.status === 'stopped' ? undefined : found.sessionId
      }
    }
    return undefined
  }

  let scheduler
  let handoffs
  let botTasks
  const approvals = createApprovalsService(ctx, {
    ownerOf: sid => owned.get(sid),
    getCoordDb: () => scheduler?.coordDb,
    getReadOnly: () => scheduler?.isReadOnly?.() === true,
  })
  t.after(() => approvals.close())

  scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked,
    waitsForApproval: sid => approvals.waitsForApproval(sid),
    approvalsView: () => approvals.approvalsView(),
    answerText: (workId, reply, name) => handoffs.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
  })
  t.after(() => scheduler.close())

  handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-caller',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref),
    },
    scheduler,
    getBotTasks: () => botTasks,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs,
    approvals,
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const delegateTool = tools.get('omnimux_bot_delegate').def
  const askBackTool = tools.get('omnimux_bot_ask_back').def
  const cancelWorkTool = tools.get('omnimux_bot_cancel_work').def

  // --- (i) 1G: fg-handoff movedTask parked in 'waiting_work' cancelled via omnimux_bot_cancel_work ---
  const oldFgA = state.bots['bot-a'].sessionId
  await delegateTool.execute({ to: 'WorkerA', goal: 'Task 1G', request_id: 'req-1g' }, { agent: agents.get('sess-caller'), callId: 'c-1g-del' })
  const w1 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.kind === 'task')
  assert.ok(w1)

  const a1 = agents.get(oldFgA)
  const s1 = sessions.get(oldFgA)
  const c1 = a1.inbox.claim('next-turn', 1)
  emitEvent(s1, 'turn/start', { turn: 1 })
  emitEvent(s1, 'user/message', { source: c1[0].source })
  await askBackTool.execute({ question: 'Need format for 1G' }, { agent: a1, callId: 'c-1g-ask', concludeTurn() {} })
  emitEvent(s1, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'waiting')

  const moveRes = await botTasks.moveForegroundToBackground({ botId: 'bot-a', expectedSessionId: oldFgA, operationId: 'op-1g' })
  const movedTask = state.bots['bot-a'].tasks.find(tk => tk.id === moveRes.taskId)
  assert.equal(movedTask.workId, w1.workId)
  assert.equal(movedTask.status, 'waiting_work')
  assert.equal(owned.get(oldFgA)?.blocked, false)

  // Open a pending hidden approval on movedTask.sessionId to verify it gets cancelled cleanly
  const approvalPromise = Promise.all((handlers.get('approval/request') ?? []).map(fn => fn({
    agent: agents.get(oldFgA),
    toolName: 'shell',
    reason: 'Pending while parked',
  }, () => Promise.resolve('allow'))))
  await Promise.resolve()
  assert.equal(approvals.waitsForApproval(oldFgA), true)

  // Cancel parked W1 via omnimux_bot_cancel_work (no live turn on oldFgA!)
  await cancelWorkTool.execute({ target: w1.workId, reason: 'Cancel parked 1G' }, { agent: agents.get('sess-caller'), callId: 'c-1g-cancel' })

  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'stopped')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === movedTask.id).status, 'stopped')
  assert.equal(owned.get(oldFgA)?.blocked, true)
  assert.equal(approvals.waitsForApproval(oldFgA), false)
  const approvalOutcomes = await approvalPromise
  assert.deepEqual(approvalOutcomes, ['cancelled'])

  // --- (ii) 1I: bot-handoff task parked in 'waiting_work' (ask_back) cancelled via cancelWorkByUser ---
  const fgA2 = agents.get(state.bots['bot-a'].sessionId)
  fgA2.status = 'running'
  await delegateTool.execute({ to: 'WorkerA', goal: 'Task 1I ask_back', request_id: 'req-1i-ask' }, { agent: agents.get('sess-caller'), callId: 'c-1i-del' })
  const w2 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.workId !== w1.workId && w.kind === 'task')
  assert.ok(w2)
  const botHandoffTaskA = state.bots['bot-a'].tasks.find(tk => tk.workId === w2.workId && tk.origin === 'bot-handoff')
  assert.ok(botHandoffTaskA)
  fgA2.status = 'idle'

  const taskAgentA = agents.get(botHandoffTaskA.sessionId)
  const taskSessA = sessions.get(botHandoffTaskA.sessionId)
  const c2 = taskAgentA.inbox.claim('next-turn', 1)
  emitEvent(taskSessA, 'turn/start', { turn: 1 })
  emitEvent(taskSessA, 'user/message', { source: c2[0].source })
  await askBackTool.execute({ question: 'Need clarification for 1I' }, { agent: taskAgentA, callId: 'c-1i-ask', concludeTurn() {} })
  emitEvent(taskSessA, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'waiting')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === botHandoffTaskA.id).status, 'waiting_work')

  const cancelRes = await handoffs.cancelWorkByUser(w2.workId, { reason: 'User cancelled parked 1I' })
  assert.equal(cancelRes.cancelled, true)
  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'stopped')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === botHandoffTaskA.id).status, 'stopped')
  assert.equal(owned.get(botHandoffTaskA.sessionId)?.blocked, true)

  // --- (iii) Cascade cancellation of parent bot-handoff + parked child bot-handoff task ---
  fgA2.status = 'running'
  await delegateTool.execute({ to: 'WorkerA', goal: 'Task 1I cascade parent', request_id: 'req-1i-parent' }, { agent: agents.get('sess-caller'), callId: 'c-1i-pdel' })
  const w2b = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.workId !== w1.workId && w.workId !== w2.workId && w.kind === 'task')
  assert.ok(w2b)
  const botHandoffTaskA2 = state.bots['bot-a'].tasks.find(tk => tk.workId === w2b.workId && tk.origin === 'bot-handoff')
  assert.ok(botHandoffTaskA2)
  fgA2.status = 'idle'

  const taskAgentA2 = agents.get(botHandoffTaskA2.sessionId)
  const taskSessA2 = sessions.get(botHandoffTaskA2.sessionId)
  const c2b = taskAgentA2.inbox.claim('next-turn', 1)
  emitEvent(taskSessA2, 'turn/start', { turn: 1 })
  emitEvent(taskSessA2, 'user/message', { source: c2b[0].source })

  const fgB = agents.get(state.bots['bot-b'].sessionId)
  fgB.status = 'running'
  await delegateTool.execute({ to: 'WorkerB', goal: 'Task 1I child', request_id: 'req-1i-child' }, { agent: taskAgentA2, callId: 'c-1i-child-del' })
  const w3 = scheduler.coordDb.listWorks({ botId: 'bot-b' }).find(w => w.kind === 'task')
  assert.ok(w3)
  const botHandoffTaskB = state.bots['bot-b'].tasks.find(tk => tk.workId === w3.workId && tk.origin === 'bot-handoff')
  assert.ok(botHandoffTaskB)
  fgB.status = 'idle'

  const taskAgentB = agents.get(botHandoffTaskB.sessionId)
  const taskSessB = sessions.get(botHandoffTaskB.sessionId)
  const c3 = taskAgentB.inbox.claim('next-turn', 1)
  emitEvent(taskSessB, 'turn/start', { turn: 1 })
  emitEvent(taskSessB, 'user/message', { source: c3[0].source })
  for (let i = 0; i < 6; i++) {
    handoffs.recordWorkProgress({
      workId: w3.workId,
      unresolvedKey: 'stalled-child',
      outputDigest: 'stuck',
      errorSignature: 'EAGAIN',
    })
  }
  emitEvent(taskSessB, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  emitEvent(taskSessA2, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(scheduler.coordDb.getWork(w2b.workId).status, 'paused')
  assert.equal(scheduler.coordDb.getWork(w3.workId).status, 'paused')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === botHandoffTaskA2.id).status, 'waiting_work')
  assert.equal(state.bots['bot-b'].tasks.find(tk => tk.id === botHandoffTaskB.id).status, 'waiting_work')

  const cascadeCancelRes = await handoffs.cancelWorkByUser(w2b.workId, { reason: 'User cancelled cascade 1I' })
  assert.equal(cascadeCancelRes.cancelled, true)
  assert.equal(scheduler.coordDb.getWork(w2b.workId).status, 'stopped')
  assert.equal(scheduler.coordDb.getWork(w3.workId).status, 'stopped')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === botHandoffTaskA2.id).status, 'stopped')
  assert.equal(state.bots['bot-b'].tasks.find(tk => tk.id === botHandoffTaskB.id).status, 'stopped')
  assert.equal(owned.get(botHandoffTaskA2.sessionId)?.blocked, true)
  assert.equal(owned.get(botHandoffTaskB.sessionId)?.blocked, true)
})

test('findPeerWorkOnSession prefers non-terminal queued work #W2 over terminal hint #W1 completed during fork() (1J)', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-1j-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const tools = new Map()
  let seq = 0
  let pendingForkGate = null

  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const createDshInbox = (agentRef) => ({
    nextTurn: [],
    nextStep: [],
    claim(target, turn) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) {
        claimed.push(...this.nextTurn.splice(0, 1))
      }
      for (const message of claimed) {
        for (const fn of handlers.get('agent/inbox/claimed') ?? []) {
          fn({ agent: agentRef(), message, turn })
        }
      }
      return claimed
    },
    insert(target, message) {
      if (target === 'next-step') this.nextStep.push(message)
      else this.nextTurn.push(message)
      for (const fn of handlers.get('agent/inbox/inserted') ?? []) {
        fn({ agent: agentRef(), message })
      }
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const runPreStepWaterfall = (payload, terminal) => {
    const list = [...(handlers.get('agent/pre-step') ?? [])]
    let i = 0
    const next = () => (i < list.length ? list[i++](payload, next) : terminal())
    return Promise.resolve(next())
  }

  const makeBotSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    let a
    a = { id, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeBotSession('sess-caller')
  makeBotSession('sess-worker-a')
  makeBotSession('sess-worker-b')

  let state = {
    revision: 1,
    bots: {
      'bot-caller': { id: 'bot-caller', name: 'CallerB', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-caller', tasks: [], segments: [] },
      'bot-a': { id: 'bot-a', name: 'WorkerA', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-a', tasks: [], segments: [] },
      'bot-b': { id: 'bot-b', name: 'WorkerB', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-b', tasks: [], segments: [] },
    },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async fork({ sessionId }) {
        if (pendingForkGate) await pendingForkGate()
        const forkedId = `sess-fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...(sessions.get(sessionId)?.events ?? [])] }
        sessions.set(forkedId, s)
        let a
        a = { id: forkedId, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
        agents.set(forkedId, a)
        return { sessionId: forkedId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        a?.inbox.insert(input.mode === 'steer' ? 'next-step' : 'next-turn', msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const inputBlocked = sid => Boolean(owned.get(sid)?.blocked)
  const offIndexGate = ctx.on('agent/pre-step', ({ agent }, next) => (
    inputBlocked(agent.id) ? Promise.resolve({ kind: 'reject' }) : next()
  ), { prepend: true })
  t.after(offIndexGate)

  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const found = b.tasks.find(x => x.id === tid || x.workId === tid)
        if (found) return found.status === 'done' || found.status === 'failed' || found.status === 'stopped' ? undefined : found.sessionId
      }
    }
    return undefined
  }

  let scheduler
  let handoffs
  let botTasks

  scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked,
    answerText: (workId, reply, name) => handoffs.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
  })
  t.after(() => scheduler.close())

  handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-caller',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref),
    },
    scheduler,
    getBotTasks: () => botTasks,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs,
    approvals: { cancelApprovalsForSession: () => 0 },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const delegateTool = tools.get('omnimux_bot_delegate').def
  const oldSid = 'sess-worker-a'
  const workerAgent = agents.get(oldSid)
  const workerSess = sessions.get(oldSid)

  // 1. Start #W1 on oldSid (isolated/read mode so WorkerB can concurrently hold teamDir write lock)
  const { work: w1 } = handoffs.createCall({
    workId: 'w-1j-1',
    callerBotId: 'bot-caller',
    calleeBotId: 'bot-a',
    title: 'W1 work',
    workspaceMode: 'isolated',
    initialMessage: { kind: 'request', bodyPreview: 'Run W1', payload: { role: 'request', text: 'Run W1' } },
  })
  await scheduler.kickScheduler({ botId: 'bot-a', workId: w1.workId })
  const w1Claim = workerAgent.inbox.claim('next-turn', 1)
  assert.equal(w1Claim.length, 1)
  emitEvent(workerSess, 'turn/start', { turn: 1 })
  emitEvent(workerSess, 'user/message', { source: w1Claim[0].source })
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'running')

  // 2. Acquire workspace-write lock on teamDir via WorkerB so #W2 stays 'queued' on oldSid
  await delegateTool.execute({ to: 'WorkerB', goal: 'Hold write lock', request_id: 'req-1j-lock' }, { agent: agents.get('sess-caller'), callId: 'c-lock' })
  const wLock = scheduler.coordDb.listWorks({ botId: 'bot-b' }).find(w => w.kind === 'task')
  assert.equal(scheduler.coordDb.getWork(wLock.workId).status, 'running')

  // 3. Queue #W2 (when: 'queue') on WorkerA -> deferred in 'queued' on oldSid due to workspace-write lock
  await delegateTool.execute({ to: 'WorkerA', goal: 'Queued W2', when: 'queue', request_id: 'req-1j-w2' }, { agent: agents.get('sess-caller'), callId: 'c-w2' })
  const w2 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.workId !== w1.workId && w.kind === 'task')
  assert.ok(w2)
  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'queued')
  assert.equal(scheduler.coordDb.getWork(w2.workId).sessionId, oldSid)

  // 4. Insert next-turn user message while fork() is pending
  let releaseFork
  pendingForkGate = () => new Promise((resolve) => { releaseFork = resolve })
  const userMsg = { id: 'usr-1j', role: 'user', content: [{ type: 'text', text: 'Interrupt user msg' }], source: { kind: 'user', rpcId: 'rpc-1j' } }
  workerAgent.inbox.insert('next-turn', userMsg)

  // 5. Complete #W1 BEFORE fork() resolves! (#W2 remains 'queued' due to WorkerB's write lock)
  emitEvent(workerSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'W1 done' }] } })
  emitEvent(workerSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'done')
  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'queued')

  // Open Turn 2 (userMsg claimed) and release fork()
  emitEvent(workerSess, 'turn/start', { turn: 2 })
  const claimedUser = workerAgent.inbox.claim('next-turn', 2)
  const runtimeCtx = { id: 'ctx-1j', role: 'user', content: [{ type: 'text', text: '<runtime/>' }], source: { kind: 'runtime-context' } }
  const preStep2 = runPreStepWaterfall(
    { agent: workerAgent, messages: claimedUser, turn: 2, step: 1 },
    () => ({ kind: 'enter', messages: [...claimedUser, runtimeCtx] }),
  )
  await new Promise(resolve => setTimeout(resolve, 15))
  releaseFork()
  const dec2 = await preStep2
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.deepEqual(dec2, { kind: 'enter', messages: [] })

  emitEvent(workerSess, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 25))

  // Verify movedTask is linked to #W2 (NOT terminal #W1!), is NOT 'done', and oldSid is NOT blocked
  const movedTask = state.bots['bot-a'].tasks.find(tk => tk.sessionId === oldSid)
  assert.ok(movedTask)
  assert.equal(movedTask.workId, w2.workId)
  assert.notEqual(movedTask.status, 'done')
  assert.equal(movedTask.status, 'running')
  assert.equal(owned.get(oldSid)?.blocked, false)

  // 6. Release WorkerB's write lock -> kickScheduler claims & delivers #W2 to oldSid, and #W2 completes normally!
  const lockAgent = agents.get('sess-worker-b')
  const lockSess = sessions.get('sess-worker-b')
  const lockClaim = lockAgent.inbox.claim('next-turn', 1)
  emitEvent(lockSess, 'turn/start', { turn: 1 })
  emitEvent(lockSess, 'user/message', { source: lockClaim[0].source })
  emitEvent(lockSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'Lock released' }] } })
  emitEvent(lockSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 35))

  assert.equal(scheduler.coordDb.getWork(wLock.workId).status, 'done')
  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'running')
  const w2Claim = workerAgent.inbox.claim('next-turn', 3)
  assert.equal(w2Claim.length, 1)
  assert.match(w2Claim[0].content[0].text, /Queued W2/)

  emitEvent(workerSess, 'turn/start', { turn: 3 })
  emitEvent(workerSess, 'user/message', { source: w2Claim[0].source })
  emitEvent(workerSess, 'step/start', { turn: 3, step: 1 })
  emitEvent(workerSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'W2 completed after lock' }] } })
  emitEvent(workerSess, 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 35))

  const w2Done = scheduler.coordDb.getWork(w2.workId)
  assert.equal(w2Done.status, 'done')
  assert.equal(w2Done.resultSummary, 'W2 completed after lock')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === movedTask.id).status, 'done')
})

test('ADV_cancel_during_handleTaskTurnEnd_waiting_work_race settles task to stopped when cancelled while setTaskStatus("waiting_work") commit is suspended', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-adv-cancel-race-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const tools = new Map()
  let seq = 0

  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const createInbox = () => ({
    nextTurn: [],
    nextStep: [],
    claim(target) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) claimed.push(...this.nextTurn.splice(0, 1))
      return claimed
    },
    insert(target, message) {
      if (target === 'next-step') this.nextStep.push(message)
      else this.nextTurn.push(message)
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const makeBotSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    const a = { id, session: s, status: 'idle', inbox: createInbox(), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeBotSession('sess-caller')
  makeBotSession('sess-worker-a')

  let state = {
    revision: 1,
    bots: {
      'bot-caller': { id: 'bot-caller', name: 'Caller', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-caller', tasks: [], segments: [] },
      'bot-a': { id: 'bot-a', name: 'WorkerA', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-a', tasks: [], segments: [] },
    },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId }) {
        makeBotSession(sessionId)
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        a?.inbox.insert(input.mode === 'steer' ? 'next-step' : 'next-turn', msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const found = b.tasks.find(x => x.id === tid || x.workId === tid)
        if (found) return found.status === 'done' || found.status === 'failed' || found.status === 'stopped' ? undefined : found.sessionId
      }
    }
    return undefined
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked: sid => Boolean(owned.get(sid)?.blocked),
    answerText: (workId, reply, name) => handoffs.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
  })
  t.after(() => scheduler.close())

  const approvals = createApprovalsService(ctx, {
    ownerOf: sid => owned.get(sid),
    getCoordDb: () => scheduler.coordDb,
  })
  t.after(() => approvals.close())

  let botTasks
  const handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-caller',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref),
    },
    scheduler,
    getBotTasks: () => botTasks,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  let pauseWaitingWorkCommit = false
  let onWaitingWorkCommitEntered
  const waitingWorkCommitEntered = new Promise((resolve) => { onWaitingWorkCommitEntered = resolve })
  let releaseWaitingWorkCommit
  const waitingWorkCommitGate = new Promise((resolve) => { releaseWaitingWorkCommit = resolve })

  botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      if (pauseWaitingWorkCommit && next.bots?.['bot-a']?.tasks?.some(tk => tk.status === 'waiting_work')) {
        pauseWaitingWorkCommit = false
        onWaitingWorkCommitEntered()
        await waitingWorkCommitGate
      }
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs,
    approvals,
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const delegateTool = tools.get('omnimux_bot_delegate').def
  const askBackTool = tools.get('omnimux_bot_ask_back').def
  const cancelWorkTool = tools.get('omnimux_bot_cancel_work').def

  // Keep WorkerA foreground running so delegation spawns a bot-handoff task
  agents.get('sess-worker-a').status = 'running'
  await delegateTool.execute(
    { to: 'WorkerA', goal: 'Race cancel during waiting_work commit', request_id: 'req-adv-race' },
    { agent: agents.get('sess-caller'), callId: 'c-adv-race-del' },
  )
  agents.get('sess-worker-a').status = 'idle'

  const w1 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.kind === 'task')
  assert.ok(w1)
  const task = state.bots['bot-a'].tasks.find(tk => tk.workId === w1.workId)
  assert.ok(task)
  const taskAgent = agents.get(task.sessionId)
  const taskSess = sessions.get(task.sessionId)
  const claimed = taskAgent.inbox.claim('next-turn', 1)
  emitEvent(taskSess, 'turn/start', { turn: 1 })
  emitEvent(taskSess, 'user/message', { source: claimed[0].source })
  await askBackTool.execute({ question: 'Need info?' }, { agent: taskAgent, callId: 'c-adv-race-ask', concludeTurn() {} })
  assert.equal(scheduler.coordDb.listWaits({ workId: w1.workId, kind: 'ask', status: 'open' }).length, 1)
  assert.ok(w1.activeDeliveryKey)
  assert.equal(scheduler.coordDb.getWork(w1.workId).activeDeliveryKey, w1.activeDeliveryKey)

  // Suspend commitState inside handleTaskTurnEnd's setTaskStatus('waiting_work')
  pauseWaitingWorkCommit = true
  emitEvent(taskSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'waiting')
  await waitingWorkCommitEntered

  // Open a hidden approval on task.sessionId while commitState('waiting_work') is suspended
  const approvalPromise = Promise.all((handlers.get('approval/request') ?? []).map(fn => fn({
    agent: taskAgent,
    toolName: 'shell',
    reason: 'Pending during turn/end race',
  }, () => Promise.resolve('allow'))))
  await Promise.resolve()

  // Cancel via omnimux_bot_cancel_work while turnEndDepth > 0 and commitState('waiting_work') is suspended
  const cancelPromise = cancelWorkTool.execute(
    { target: w1.workId, reason: 'Cancel mid-turnEnd commit' },
    { agent: agents.get('sess-caller'), callId: 'c-adv-race-cancel' },
  )
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'stopped')

  releaseWaitingWorkCommit()
  await cancelPromise

  assert.equal(scheduler.coordDb.getWork(w1.workId).status, 'stopped')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === task.id).status, 'stopped')
  assert.equal(owned.get(task.sessionId)?.blocked, true)
  assert.deepEqual(await approvalPromise, ['cancelled'])
})

test('ADV_w2_bound_to_movedTask_completes_while_w3_queued_on_oldSid rebinds W3 off oldSid onto live session and never delivers to blocked oldSid', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-adv-w3-rebind-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  for (const d of [dshHome, teamDir]) mkdirSync(d, { recursive: true })

  const handlers = new Map()
  const sessions = new Map()
  const agents = new Map()
  const tools = new Map()
  const deliveredPrompts = []
  let seq = 0

  const emitEvent = (session, type, data) => {
    const event = Object.freeze({ seq: session.events.length, type, data })
    for (const fn of handlers.get('session/event') ?? []) fn(session, event)
    for (const fn of handlers.get('internal/dispatch') ?? []) fn('emit', 'session/event', [session, event])
    session.events.push(event)
  }

  const createDshInbox = (agentRef) => ({
    nextTurn: [],
    nextStep: [],
    claim(target, turn) {
      const claimed = this.nextStep.splice(0, this.nextStep.length)
      if (target === 'next-turn' && this.nextTurn.length > 0) {
        claimed.push(...this.nextTurn.splice(0, 1))
      }
      for (const message of claimed) {
        for (const fn of handlers.get('agent/inbox/claimed') ?? []) fn({ agent: agentRef(), message, turn })
      }
      return claimed
    },
    insert(target, message) {
      if (target === 'next-step') this.nextStep.push(message)
      else this.nextTurn.push(message)
      for (const fn of handlers.get('agent/inbox/inserted') ?? []) fn({ agent: agentRef(), message })
    },
    remove(id) {
      for (const bucket of [this.nextStep, this.nextTurn]) {
        const idx = bucket.findIndex(m => m.id === id)
        if (idx !== -1) {
          bucket.splice(idx, 1)
          return true
        }
      }
      return false
    },
  })

  const runPreStepWaterfall = (payload, terminal) => {
    const list = [...(handlers.get('agent/pre-step') ?? [])]
    let i = 0
    const next = () => (i < list.length ? list[i++](payload, next) : terminal())
    return Promise.resolve(next())
  }

  const makeBotSession = (id) => {
    const s = { id, header: { id, cwd: teamDir, isSeeded: false }, events: [] }
    sessions.set(id, s)
    let a
    a = { id, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
    agents.set(id, a)
    return { s, a }
  }
  makeBotSession('sess-caller')
  makeBotSession('sess-worker-a')
  makeBotSession('sess-worker-b')

  let state = {
    revision: 1,
    bots: {
      'bot-caller': { id: 'bot-caller', name: 'Caller', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-caller', tasks: [], segments: [] },
      'bot-a': { id: 'bot-a', name: 'WorkerA', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-a', tasks: [], segments: [] },
      'bot-b': { id: 'bot-b', name: 'WorkerB', workspaceId: 'ws-team', workDir: teamDir, sessionId: 'sess-worker-b', tasks: [], segments: [] },
    },
    rooms: {},
    operations: {},
    completedMoveOps: {},
  }
  let owned = indexSessions(state)

  const ctx = {
    on(event, fn, opts) {
      const list = handlers.get(event) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      handlers.set(event, list)
      return () => { handlers.set(event, (handlers.get(event) ?? []).filter(x => x !== fn)) }
    },
    tools: {
      register(def, opts) {
        tools.set(def.name, { def, opts })
        return () => tools.delete(def.name)
      },
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    workspaceRegistry: { get: id => (id === 'ws-team' ? { id, path: teamDir, status: async () => 'ok' } : undefined) },
    get: () => undefined,
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async fork({ sessionId }) {
        const forkedId = `sess-fork-${++seq}`
        const s = { id: forkedId, header: { id: forkedId, cwd: teamDir, isSeeded: true }, events: [...(sessions.get(sessionId)?.events ?? [])] }
        sessions.set(forkedId, s)
        let a
        a = { id: forkedId, session: s, status: 'idle', inbox: createDshInbox(() => a), cancel() {} }
        agents.set(forkedId, a)
        return { sessionId: forkedId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        deliveredPrompts.push({ sessionId: input.sessionId, text: input.content?.[0]?.text ?? '', source: input.source })
        const a = agents.get(input.sessionId)
        const msg = { id: input.requestId, role: 'user', content: input.content, source: input.source }
        a?.inbox.insert(input.mode === 'steer' ? 'next-step' : 'next-turn', msg)
        return { accepted: true }
      },
    },
    logger: { warn() {} },
  }

  const inputBlocked = sid => Boolean(owned.get(sid)?.blocked)
  const offIndexGate = ctx.on('agent/pre-step', ({ agent }, next) => (
    inputBlocked(agent.id) ? Promise.resolve({ kind: 'reject' }) : next()
  ), { prepend: true })
  t.after(offIndexGate)

  const resolveLogical = (addr) => {
    if (addr?.startsWith('foreground:')) return state.bots[addr.slice('foreground:'.length)]?.sessionId
    if (addr?.startsWith('task:')) {
      const tid = addr.slice('task:'.length)
      for (const b of Object.values(state.bots)) {
        const found = b.tasks.find(x => x.id === tid || x.workId === tid)
        if (found) return found.status === 'done' || found.status === 'failed' || found.status === 'stopped' ? undefined : found.sessionId
      }
    }
    return undefined
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId,
    teamDirOf: () => teamDir,
    resolveLogicalSession: resolveLogical,
    inputBlocked,
    answerText: (workId, reply, name) => handoffs.answerText(workId, reply, name),
    keepResultFile: (id, text) => handoffs.keepResultFile(id, text),
  })
  t.after(() => scheduler.close())

  let botTasks
  const handoffs = createHandoffsService(ctx, {
    dshHome,
    getState: () => state,
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    roster: {
      isMain: id => id === 'bot-caller',
      resolveBotRef: ref => Object.values(state.bots).find(b => b.id === ref || b.name === ref),
    },
    scheduler,
    getBotTasks: () => botTasks,
    resolveLogicalSession: resolveLogical,
    teamDirOf: () => teamDir,
  })
  t.after(() => handoffs.close())

  botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    scheduler,
    handoffs,
    approvals: { cancelApprovalsForSession: () => 0 },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const delegateTool = tools.get('omnimux_bot_delegate').def
  const oldSid = 'sess-worker-a'
  const oldAgent = agents.get(oldSid)
  const oldSess = sessions.get(oldSid)

  // 1. Start #W2 running on oldSid
  await delegateTool.execute({ to: 'WorkerA', goal: 'Run W2', request_id: 'req-w2-run' }, { agent: agents.get('sess-caller'), callId: 'c-w2-run' })
  const w2 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.kind === 'task')
  assert.ok(w2)
  const w2Claim = oldAgent.inbox.claim('next-turn', 1)
  emitEvent(oldSess, 'turn/start', { turn: 1 })
  emitEvent(oldSess, 'user/message', { source: w2Claim[0].source })
  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'running')

  // 2. Queue #W3 (when: 'queue') on WorkerA while #W2 holds teamDir write lock -> #W3 is 'queued' on oldSid
  await delegateTool.execute({ to: 'WorkerA', goal: 'Queued W3', when: 'queue', request_id: 'req-w3-q' }, { agent: agents.get('sess-caller'), callId: 'c-w3-q' })
  const w3 = scheduler.coordDb.listWorks({ botId: 'bot-a' }).find(w => w.kind === 'task' && w.workId !== w2.workId)
  assert.ok(w3)
  assert.equal(scheduler.coordDb.getWork(w3.workId).status, 'queued')

  // 3. Move WorkerA foreground to background (movedTask binds to #W2 on oldSid)
  const moveRes = await botTasks.moveForegroundToBackground({ botId: 'bot-a', expectedSessionId: oldSid, operationId: 'op-w2-move' })
  const actualNewSid = moveRes.sessionId
  assert.notEqual(actualNewSid, oldSid)
  const movedTask = state.bots['bot-a'].tasks.find(tk => tk.id === moveRes.taskId)
  assert.equal(movedTask.workId, w2.workId)
  // #W3 must already be rebound off oldSid onto actualNewSid
  assert.equal(scheduler.coordDb.getWork(w3.workId).sessionId, actualNewSid)

  // 4. Complete #W2 on oldSid -> movedTask becomes 'done' and oldSid becomes blocked: true
  emitEvent(oldSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'W2 finished' }] } })
  emitEvent(oldSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 35))

  assert.equal(scheduler.coordDb.getWork(w2.workId).status, 'done')
  assert.equal(state.bots['bot-a'].tasks.find(tk => tk.id === movedTask.id).status, 'done')
  assert.equal(inputBlocked(oldSid), true)

  // 5. #W3 must NOT be delivered to blocked oldSid; it must be delivered to WorkerA's live actualNewSid and pass pre-step
  assert.equal(deliveredPrompts.some(p => p.sessionId === oldSid && /Queued W3/.test(p.text)), false)
  assert.equal(deliveredPrompts.some(p => p.sessionId === actualNewSid && /Queued W3/.test(p.text)), true)
  assert.equal(scheduler.coordDb.getWork(w3.workId).status, 'running')

  const newAgent = agents.get(actualNewSid)
  const newSess = sessions.get(actualNewSid)
  const w3Claim = newAgent.inbox.claim('next-turn', 1)
  assert.equal(w3Claim.length, 1)
  const preStepOutcome = await runPreStepWaterfall(
    { agent: newAgent, messages: w3Claim, turn: 1, step: 1 },
    () => ({ kind: 'enter', messages: w3Claim }),
  )
  assert.notEqual(preStepOutcome.kind, 'reject')
  assert.equal(preStepOutcome.kind, 'enter')

  emitEvent(newSess, 'turn/start', { turn: 1 })
  emitEvent(newSess, 'user/message', { source: w3Claim[0].source })
  emitEvent(newSess, 'assistant/message', { message: { content: [{ type: 'text', text: 'W3 finished on live session' }] } })
  emitEvent(newSess, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 35))

  assert.equal(scheduler.coordDb.getWork(w3.workId).status, 'done')
  assert.equal(scheduler.coordDb.getWork(w3.workId).resultSummary, 'W3 finished on live session')
})

test('SM2: private Bot startTask stamps privacyScoped and private visibility on coordination work', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-tasks-priv-work-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  const privDir = join(root, 'priv')
  for (const d of [dshHome, teamDir, privDir]) mkdirSync(d, { recursive: true })

  let seq = 0
  const sessions = new Map([['sess-priv', { id: 'sess-priv', header: { id: 'sess-priv', cwd: privDir }, events: [] }]])
  const agents = new Map([['sess-priv', { id: 'sess-priv', session: sessions.get('sess-priv'), status: 'idle', inbox: { nextTurn: [], nextStep: [] } }]])
  const state = {
    bots: {
      'bot-priv': { id: 'bot-priv', name: 'Vault', private: true, workDir: privDir, sessionId: 'sess-priv', tasks: [], segments: [] },
    },
    rooms: {},
    privateArchives: [],
  }
  const ctx = {
    on: () => () => {},
    tools: { register: () => () => {} },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    sessionQuery: {
      async observeSession(id) {
        const s = sessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...structuredClone(s), source: 'live', inheritedEventCount: 0 }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd }, events: [] }
        sessions.set(sessionId, s)
        agents.set(sessionId, { id: sessionId, session: s, status: 'idle', inbox: { nextTurn: [], nextStep: [] } })
        return { sessionId }
      },
      async rename() {},
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async prompt() { return { accepted: true } },
    },
    logger: { warn() {} },
  }

  const scheduler = createScheduler(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => (id === 'bot-priv' ? state.bots['bot-priv'] : undefined),
    chatOf: id => (id === 'bot-priv' ? state.bots['bot-priv']?.sessionId : undefined),
    teamDirOf: () => teamDir,
    inputBlocked: () => false,
  })
  t.after(() => scheduler.close())

  const botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async (next) => { Object.assign(state, next) },
    ownerOf: sid => (sid === 'sess-priv' ? { bot: state.bots['bot-priv'], foreground: true } : undefined),
    botOf: id => (id === 'bot-priv' ? state.bots['bot-priv'] : undefined),
    scheduler,
    getTeamDir: () => teamDir,
    getDataRoots: () => [dshHome],
    mintId: prefix => `${prefix}-${++seq}`,
  })
  t.after(() => botTasks.close())

  const started = await botTasks.startTask('sess-priv', { title: 'Audit', brief: 'Inspect vault', workdir: privDir })
  const dbWork = scheduler.coordDb.getWork(`task:${started.id}`)
  assert.equal(dbWork.privacyScoped, true)
  assert.equal(dbWork.visibility, 'private')
})


function startBackgroundDelegation(t, fixture, goal) {
  const db = fixture.scheduler.coordDb
  const sender = fixture.getState().bots['bot-priv']
  const target = fixture.getState().bots['bot-1']
  const agent = { id: sender.sessionId, status: 'idle' }
  fixture.agents.set(agent.id, agent)
  fixture.agents.get(target.sessionId).status = 'running'
  const handoffs = createHandoffsService(fixture.ctx, {
    dshHome: fixture.dshHome,
    getState: fixture.getState,
    ownerOf: sid => indexSessions(fixture.getState()).get(sid),
    botOf: id => Object.values(fixture.getState().bots).find(bot => bot.id === id),
    roster: { resolveBotRef: () => target },
    privacy: { isOutboundApproved: () => true },
    scheduler: fixture.scheduler,
    getBotTasks: () => fixture.botTasks,
    teamDirOf: () => fixture.teamDir,
  })
  t.after(() => handoffs.close())
  const submission = fixture.tools.get('omnimux_bot_delegate').def.execute(
    { to: target.id, goal },
    { agent, callId: 'background-delegation' },
  )
  submission.catch(() => {})
  return { db, handoffs, sender, target, submission, work: () => db.listWorks({ botId: target.id }).find(w => w.kind === 'task') }
}

function createBindingFixture(t, options) {
  const root = mkdtempSync(join(tmpdir(), 'omx-bind-'))
  const fixture = createTasksFixture(root, options)
  t.after(() => {
    fixture.cleanup()
    rmSync(root, { recursive: true, force: true })
  })
  return fixture
}

async function startTaskWithReport(t, { inRoom = true, parent = 'none' } = {}) {
  const h = createBindingFixture(t)
  const botId = 'bot-1'
  const roomId = 'room-1'
  const from = inRoom ? 'member-1' : 'sess-fg'
  if (inRoom) {
    await h.ctx.sessionController.create({ sessionId: from })
    h.updateState(state => {
      state.rooms['room-1'] = { id: roomId, name: 'Team', members: [botId], sessions: { 'bot-1': from }, segments: {} }
    })
  }
  const db = h.scheduler.coordDb
  let parentWork
  if (parent === 'missing') {
    h.handoffs.resolveWorkForSession = () => ({ workId: 'missing-parent', kind: 'room_work' })
  } else if (parent !== 'none') {
    const foreign = parent === 'foreign'
    parentWork = db.createWork({
      workId: 'room-parent',
      botId: foreign ? 'bot-priv' : botId,
      kind: 'room_work',
      originKind: 'group',
      roomId,
      logicalAddress: `room:${roomId}:${foreign ? 'bot-priv' : botId}`,
      sessionId: foreign ? 'sess-priv' : from,
      status: 'running',
    }).work
    h.handoffs.resolveWorkForSession = () => parentWork
  }
  const startTool = h.tools.get('omnimux_bot_start_task').def
  await startTool.execute({ title: 'Check the draft', brief: 'Use the current revision' }, { agent: h.agents.get(from) })
  const task = h.getState().bots['bot-1'].tasks[0]
  const report = 'Reviewed the current revision'
  if (parent === 'terminal') db.settleWork({ workId: parentWork.workId, outcome: 'done', force: true })
  const finish = async () => {
    h.emitSessionEvent(task.sessionId, { type: 'turn/start', data: { turn: 1 } })
    h.emitSessionEvent(task.sessionId, {
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: report }] } },
    })
    h.emitSessionEvent(task.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await h.botTasks.flushSettled()
  }
  const reportTargets = () => h.prompts.filter(p => p.content[0].text.includes(report)).map(p => p.sessionId)
  const verifySaved = async () => {
    const result = await h.botTasks.readTaskReportContent(task.id)
    assert.equal(result.status, 'done')
    assert.equal(result.content, report)
  }
  return { ...h, from, task, parentWork, db, finish, reportTargets, verifySaved }
}

test('background task reports follow only their original group membership', async t => {
  const cases = [
    { scenario: 'valid' },
    { scenario: 'removed' },
    { scenario: 'rejoined' },
    { scenario: 'no-session' },
    { scenario: 'missing-parent', parent: 'missing' },
    { scenario: 'foreign-parent', parent: 'foreign' },
    { scenario: 'rolled-over', parent: 'terminal' },
    { scenario: 'active-parent', parent: 'active' },
    { scenario: 'foreground' },
  ]
  for (const { scenario, parent } of cases) {
    await t.test(scenario, async t => {
      const h = await startTaskWithReport(t, { inRoom: scenario !== 'foreground', parent })
      const next = 'replacement-member'
      if (scenario === 'rejoined' || scenario === 'rolled-over' || scenario === 'foreground') {
        await h.ctx.sessionController.create({ sessionId: next })
      }
      h.updateState(state => {
        const room = state.rooms['room-1']
        if (scenario === 'removed') room.members = []
        if (scenario === 'no-session') delete room.sessions['bot-1']
        if (scenario === 'rejoined' || scenario === 'rolled-over') room.sessions['bot-1'] = next
        if (scenario === 'rolled-over') room.segments['bot-1'] = [{ sessionId: h.from }]
        if (scenario === 'foreground') {
          const bot = state.bots['bot-1']
          bot.segments.push({ sessionId: h.from })
          bot.sessionId = next
        }
      })
      await h.finish()
      await h.verifySaved()
      const expected = scenario === 'valid' ? [h.from] : (scenario === 'rolled-over' || scenario === 'foreground' ? [next] : [])
      assert.deepEqual(h.reportTargets(), expected)
      if (h.parentWork && scenario !== 'rolled-over') {
        const results = h.db.listInbox(h.parentWork.workId).filter(row => row.kind === 'result')
        assert.equal(results.length, scenario === 'active-parent' ? 1 : 0)
      }
    })
  }
})

test('background task reports recheck group ownership after a cold session lookup', async t => {
  const h = await startTaskWithReport(t)
  const original = h.agents.get(h.from)
  h.agents.delete(h.from)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const resolveAgent = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async sessionId => {
    if (sessionId !== h.from) return resolveAgent(sessionId)
    entered.resolve()
    await release.promise
    return { agent: original }
  }
  const finishing = h.finish()
  await entered.promise
  h.updateState(state => { delete state.rooms['room-1'] })
  release.resolve()
  await finishing
  await h.verifySaved()
  assert.deepEqual(h.reportTargets(), [])
})

test('background delegation keeps the task open when an old failure follows a hold or a queued revision', async t => {
  const cases = [
    { reason: 'error', coordinated: 'needs_verification', displayed: 'waiting_work' },
    { reason: 'blocked', coordinated: 'queued', displayed: 'running' },
  ]
  for (const { reason, coordinated, displayed } of cases) {
    await t.test(`${reason} after ${coordinated}`, async t => {
      const fixture = createBindingFixture(t)
      const run = startBackgroundDelegation(t, fixture, 'Review the original draft')
      await run.submission
      const work = run.work()
      const task = () => fixture.getState().bots['bot-1'].tasks.find(item => item.workId === work.workId)
      assert.equal(task().status, 'running')
      assert.equal(work.status, 'running')

      // The scheduler applied the durable decision before the task listener saw the old turn.
      fixture.scheduler.activeClaims.delete(work.sessionId)
      fixture.agents.get(work.sessionId).status = 'running'
      if (coordinated === 'needs_verification') {
        run.db.pauseWork(work.workId, { status: coordinated, reason: 'interrupted_tools' })
      } else {
        run.db.receiveMessage({ workId: work.workId, kind: 'revise', bodyPreview: 'Use the latest draft' })
        run.db.requeueInterruptedWork(work.workId)
      }
      fixture.emitSessionEvent(work.sessionId, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: reason, error: { code: 'TIMEOUT', message: 'Earlier turn timed out' } } },
      })
      await fixture.botTasks.flushSettled()

      assert.equal(run.work().status, coordinated)
      assert.equal(task().status, displayed)
      assert.equal(task().endedAt, undefined)
      assert.equal(task().error, undefined)
      assert.equal(indexSessions(fixture.getState()).get(work.sessionId).blocked, false)
      assert.equal(run.db.listCalls({ childWorkId: work.workId })[0].status, 'open')
      assert.equal(run.db.listInbox(work.parentWorkId).filter(row => row.kind === 'result').length, 0)
      assert.equal(fixture.prompts.filter(prompt => prompt.sessionId === work.sessionId).length, 1)
      assert.deepEqual(fixture.cancelledApprovals, [])
      if (coordinated === 'queued') {
        assert.equal(run.db.listInbox(work.workId, { unreadOnly: true }).find(row => row.kind === 'revise').bodyPreview, 'Use the latest draft')
      }
    })
  }
})

async function persistBackgroundToolFailure(t, h) {
  const run = startBackgroundDelegation(t, h, 'Review the original draft')
  await run.submission
  const work = run.work()
  const { sessionId, workId } = work
  const task = h.getState().bots['bot-1'].tasks.find(item => item.workId === workId)
  assert.equal(task.status, 'running')
  assert.equal(work.status, 'running')

  h.emitSessionEvent(sessionId, { type: 'turn/start', data: { turn: 1 } })
  h.emitSessionEvent(sessionId, {
    type: 'user/message',
    data: { source: { coordWorkId: workId, idempotencyKey: work.activeDeliveryKey } },
  })
  h.emitSessionEvent(sessionId, { type: 'tool/call', data: { callId: 'save', name: 'save' } })
  const events = h.sessions.get(sessionId).events
  events.push({
    seq: events.length,
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'TIMEOUT', message: 'Tool effects unknown' } } },
  })
  return { run, sessionId, workId, task }
}

test('background delegation with a missed tool failure projects the saved verification hold into the task list', async t => {
  const h = createBindingFixture(t)
  const { run, sessionId, workId, task } = await persistBackgroundToolFailure(t, h)
  await h.scheduler.kickScheduler({ workId })
  await new Promise(resolve => setImmediate(resolve))
  await h.botTasks.flushSettled()

  assert.equal(run.work().status, 'needs_verification')
  assert.equal(h.botTasks.tasksView().find(item => item.id === task.id).status, 'waiting_work')
  const saved = h.getState().bots['bot-1'].tasks.find(item => item.id === task.id)
  assert.equal(saved.status, 'waiting_work')
  assert.equal(saved.endedAt, undefined)
  assert.equal(run.db.listCalls({ childWorkId: workId })[0].status, 'open')
  assert.equal(h.prompts.filter(prompt => prompt.sessionId === sessionId).length, 1)
})

test('a verification hold waiting for the task state lock cannot hide work that has resumed', async t => {
  const release = Promise.withResolvers()
  let blockLock = false
  let lockWaiters = 0
  const h = createBindingFixture(t, {
    async withStateLock(fn) {
      if (blockLock) {
        lockWaiters++
        await release.promise
      }
      return fn()
    },
  })
  const { run, workId, task } = await persistBackgroundToolFailure(t, h)
  blockLock = true
  try {
    await h.scheduler.kickScheduler({ workId })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(lockWaiters, 1)
    assert.equal(run.work().status, 'needs_verification')
    assert.equal(run.db.resumeWork(workId, { resumeChain: false }).resumed, true)
  } finally {
    release.resolve()
  }
  await h.botTasks.flushSettled()
  assert.equal(h.botTasks.tasksView().find(item => item.id === task.id).status, 'running')
})

test('a native abort leaves returned delegation input waiting and a settled cancellation stopped', async t => {
  for (const returned of [true, false]) {
    await t.test(returned ? 'returned input' : 'settled cancellation', async t => {
      const h = createBindingFixture(t)
      const run = startBackgroundDelegation(t, h, 'Review the original draft')
      await run.submission
      const { sessionId, workId, activeDeliveryKey } = run.work()
      h.emitSessionEvent(sessionId, { type: 'turn/start', data: { turn: 1 } })
      if (returned) {
        const original = { id: activeDeliveryKey, source: { coordWorkId: workId, idempotencyKey: activeDeliveryKey } }
        h.agents.get(sessionId).inbox.nextTurn.push(original)
        h.emitSessionEvent(sessionId, {
          type: 'agent/inbox/spliced',
          data: { target: 'next-turn', start: 0, inserted: [original] },
        })
      }
      h.emitSessionEvent(sessionId, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
      await h.botTasks.flushSettled()

      assert.equal(run.work().status, returned ? 'needs_verification' : 'stopped')
      const task = h.botTasks.tasksView().find(item => item.sessionId === sessionId)
      assert.equal(task.status, returned ? 'waiting_work' : 'stopped')
      assert.equal(Boolean(task.endedAt), !returned)
      const [call] = run.db.listCalls({ childWorkId: workId })
      assert.equal(call.status === 'open', returned)
      assert.equal(h.prompts.filter(prompt => prompt.sessionId === sessionId).length, 1)
    })
  }
})

test('background delegation is unclaimable while creating the native session', { timeout: 3000 }, t =>
  verifyBindingBarrier(t, 'creating the native session'))

test('follow-ups to an executing delegation keep the original receipt until the turn settles', async t => {
  const cases = [
    { scenario: 'unknown tool effects', uncertain: true, steer: true },
    { scenario: 'completed turn with queue', uncertain: false, steer: false },
    { scenario: 'completed turn with steer', uncertain: false, steer: true },
  ]
  for (const { scenario, uncertain, steer } of cases) {
    await t.test(scenario, async t => {
      const h = createBindingFixture(t)
      const run = startBackgroundDelegation(t, h, 'Review the original draft')
      await run.submission
      const work = run.work()
      const { sessionId, workId, activeDeliveryKey } = work
      const task = h.getState().bots['bot-1'].tasks.find(item => item.workId === workId)
      const agent = h.agents.get(sessionId)
      agent.status = 'running'
      h.emitSessionEvent(sessionId, { type: 'turn/start', data: { turn: 1 } })
      h.emitSessionEvent(sessionId, {
        type: 'user/message',
        data: { source: { coordWorkId: workId, idempotencyKey: activeDeliveryKey, coordThroughSeq: work.lastDeliveredSeq } },
      })
      if (uncertain) h.emitSessionEvent(sessionId, { type: 'tool/call', data: { callId: 'save', name: 'save' } })

      const request = { text: 'Use the revised draft', requestId: 'revise-draft', steer }
      const receipt = { botId: run.target.id, taskId: task.id, sessionId }
      assert.deepEqual(await h.botTasks.deliverToTask(task.id, request), receipt)
      assert.equal(run.work().activeDeliveryKey, activeDeliveryKey)
      assert.equal(run.work().revision, work.revision + 1)
      assert.deepEqual(await h.botTasks.deliverToTask(task.id, request), receipt)
      await assert.rejects(h.botTasks.deliverToTask(task.id, { ...request, text: 'Wrong version' }), { code: 'conflict' })
      assert.equal(h.prompts.filter(prompt => prompt.sessionId === sessionId).length, 1)

      agent.status = 'idle'
      h.emitSessionEvent(sessionId, {
        type: 'turn/end',
        data: { turn: 1, reason: uncertain
          ? { kind: 'error', error: { code: 'TIMEOUT', message: 'Tool effects unknown' } }
          : { kind: 'completed' } },
      })
      await h.scheduler.kickScheduler()
      await h.botTasks.flushSettled()

      const revisions = run.db.listInbox(workId).filter(entry => entry.kind === 'revise')
      assert.equal(revisions.length, 1)
      assert.equal(revisions[0].bodyPreview, request.text)
      assert.equal(run.db.listCalls({ childWorkId: workId })[0].status, 'open')
      assert.equal(run.work().status, uncertain ? 'needs_verification' : 'running')
      assert.deepEqual(await h.botTasks.deliverToTask(task.id, request), receipt)
      const sent = h.prompts.filter(prompt => prompt.sessionId === sessionId)
      assert.equal(sent.length, uncertain ? 1 : 2)
      if (!uncertain) {
        assert.match(sent[1].content[0].text, /Use the revised draft/)
        assert.equal(sent[1].mode, steer ? 'steer' : 'queue')
      }
    })
  }
})

test('a reserved delegation follow-up recovers only a saved revision after the task changes parts', async t => {
  for (const saved of [true, false]) {
    await t.test(saved ? 'after ledger admission' : 'before ledger admission', async t => {
      let interruptReceipt
      const h = createBindingFixture(t, {
        beforeCommit: next => interruptReceipt?.(Object.values(next.operations).find(operation => operation.action === 'sendTask')),
      })
      const run = startBackgroundDelegation(t, h, 'Review the original draft')
      await run.submission
      const { sessionId, workId } = run.work()
      const task = h.getState().bots['bot-1'].tasks.find(item => item.workId === workId)
      const nextSessionId = 'replacement-part'
      await h.ctx.sessionController.create({ sessionId: nextSessionId })
      const request = { text: 'Use the revised draft', requestId: 'interrupted-follow-up' }
      interruptReceipt = operation => {
        if (saved && operation?.stage === 'complete') throw new Error('Receipt commit unavailable')
        if (!saved && operation?.stage === 'ready') run.db.rebindSession(workId, nextSessionId)
      }
      await assert.rejects(h.botTasks.deliverToTask(task.id, request),
        saved ? { message: 'Receipt commit unavailable' } : { code: 'stale' })
      const [reserved] = Object.values(h.getState().operations)
      assert.equal(reserved.stage, 'ready')
      assert.equal(run.db.listInbox(workId).filter(entry => entry.kind === 'revise').length, saved ? 1 : 0)

      interruptReceipt = undefined
      h.updateState(state => {
        const currentTask = state.bots['bot-1'].tasks.find(item => item.id === task.id)
        currentTask.segments.push({ sessionId })
        currentTask.sessionId = nextSessionId
      })
      run.db.rebindSession(workId, nextSessionId)
      h.botTasks.close()
      const restartedTasks = h.newBotTasksService()
      t.after(() => restartedTasks.close())
      if (saved) {
        assert.deepEqual(await restartedTasks.deliverToTask(task.id, request), {
          botId: run.target.id, taskId: task.id, sessionId,
        })
      } else {
        await assert.rejects(restartedTasks.deliverToTask(task.id, request), { code: 'stale' })
      }
      assert.equal(run.db.listInbox(workId).filter(entry => entry.kind === 'revise').length, saved ? 1 : 0)
      assert.equal(h.prompts.filter(prompt => prompt.content[0].text.includes(request.text)).length, 0)
    })
  }
})

test('task send acknowledges a saved delegation revision before the next turn starts', async t => {
  const h = createBindingFixture(t)
  const run = startBackgroundDelegation(t, h, 'Review the original draft')
  await run.submission
  const work = run.work()
  const task = h.getState().bots['bot-1'].tasks.find(item => item.workId === work.workId)
  h.agents.get(task.sessionId).status = 'running'
  const tool = h.tools.get('omnimux_bot_task_send').def
  const input = { task: task.id, text: 'Use the revised draft' }
  const exec = { agent: h.agents.get(run.target.sessionId), callId: 'follow-up', token: Symbol('follow-up') }
  const result = await tool.execute(input, exec)
  assert.match(result, /^Saved follow-up/)
  assert.equal(await tool.execute(input, exec), result)
  assert.equal(run.work().activeDeliveryKey, work.activeDeliveryKey)
  assert.equal(run.db.listInbox(work.workId).filter(entry => entry.kind === 'revise').length, 1)
  assert.equal(h.prompts.filter(prompt => prompt.sessionId === task.sessionId).length, 1)
})

test('background delegation is unclaimable while applying its configuration', { timeout: 3000 }, t =>
  verifyBindingBarrier(t, 'applying its configuration'))

async function verifyBindingBarrier(t, blockedAt) {
  const entered = Promise.withResolvers()
  const unblock = Promise.withResolvers()
  const suspend = async () => {
    entered.resolve()
    await unblock.promise
  }
  const h = createBindingFixture(t, { beforeModel: blockedAt === 'applying its configuration' ? suspend : undefined })
  if (blockedAt === 'creating the native session') {
    const create = h.ctx.sessionController.create
    h.ctx.sessionController.create = async args => {
      await suspend()
      return create(args)
    }
  }

  h.getState().bots['bot-priv'].private = false
  const askFromForeground = work => h.tools.get('omnimux_bot_ask_back').def.execute(
    { work_id: work.workRef, question: 'Who owns this task?' },
    { agent: h.agents.get('sess-fg'), callId: 'ask-before-binding' },
  )
  const goal = 'Inspect the delegated change'
  const run = startBackgroundDelegation(t, h, goal)
  try {
    await Promise.race([entered.promise, run.submission])
    const pending = run.work()
    assert.ok(pending)
    h.agents.get(run.target.sessionId).status = 'idle'
    await h.scheduler.kickScheduler({ botId: run.target.id })
    assert.equal(h.prompts.filter(p => p.content[0]?.text?.includes(goal)).length, 0)
    assert.equal(pending.sessionId, null)
    await assert.rejects(askFromForeground(pending), { code: 'busy' })
    assert.equal(run.db.listWaits({ workId: pending.workId, status: 'open' }).length, 0)
    assert.equal(run.db.claimReady({ botId: run.target.id }), undefined)
    if (blockedAt === 'applying its configuration') {
      const task = h.getState().bots['bot-1'].tasks[0]
      assert.equal(h.botTasks.isPendingSessionBind(task.sessionId), true)
      await assert.rejects(h.botTasks.deliverToTask(task.id, { text: 'This must wait' }), { code: 'busy' })
      assert.equal(Object.keys(h.getState().operations).length, 0)
    }
  } finally {
    unblock.resolve()
    await run.submission
  }

  const bound = run.work()
  const task = h.getState().bots['bot-1'].tasks.find(entry => entry.workId === bound.workId)
  assert.equal(bound.sessionId, task.sessionId)
  assert.equal(h.botTasks.isPendingSessionBind(task.sessionId), false)
  assert.equal(bound.apiMeta.taskId, task.id)
  await assert.rejects(askFromForeground(bound), { code: 'forbidden' })
  assert.equal(run.db.listInbox(bound.workId).filter(entry => entry.kind === 'request').length, 1)
  const accepted = h.prompts.filter(p => p.content[0]?.text?.includes(goal))
  assert.deepEqual(accepted.map(p => p.sessionId), [task.sessionId])
}


test('stopping an unbound background delegation during creation prevents late delivery', { timeout: 3000 }, t =>
  verifyCancellationBeforeBinding(t, 'creation'))

test('stopping an unbound background delegation during the ownership commit closes the task too', { timeout: 3000 }, t =>
  verifyCancellationBeforeBinding(t, 'commit'))

test('stopping an unbound background delegation during configuration prevents late delivery', { timeout: 3000 }, t =>
  verifyCancellationBeforeBinding(t, 'configuration'))

async function verifyCancellationBeforeBinding(t, stopAt) {
  const entered = Promise.withResolvers()
  const unblock = Promise.withResolvers()
  const suspend = async () => {
    entered.resolve()
    await unblock.promise
  }
  const h = createBindingFixture(t, {
    beforeCommit: stopAt === 'commit' ? suspend : undefined,
    beforeModel: stopAt === 'configuration' ? suspend : undefined,
  })
  if (stopAt === 'creation') {
    const create = h.ctx.sessionController.create
    h.ctx.sessionController.create = async args => {
      await suspend()
      return create(args)
    }
  }
  const goal = 'Do not deliver this cancelled work'
  const run = startBackgroundDelegation(t, h, goal)
  try {
    await Promise.race([entered.promise, run.submission])
    const pending = run.work()
    assert.ok(pending)
    await run.handoffs.cancelWorkByUser(pending.workId)
    assert.equal(run.work().status, 'stopped')
  } finally {
    unblock.resolve()
    assert.match(await run.submission, /stopped/i)
  }

  const stopped = run.work()
  assert.equal(stopped.sessionId, null)
  const tasks = h.getState().bots['bot-1'].tasks
  assert.deepEqual(tasks.map(task => task.status), stopAt === 'creation' ? [] : ['stopped'])
  assert.equal(run.db.listWaits({ workId: stopped.parentWorkId, status: 'open' }).length, 0)
  assert.equal(h.prompts.filter(p => p.content[0]?.text?.includes(goal)).length, 0)
}

test('background delegation with no native session settles failed and releases its caller once', async t => {
  const h = createBindingFixture(t)
  h.ctx.sessionController.create = async () => { throw new Error('Native creation failed before writing') }
  const run = startBackgroundDelegation(t, h, 'Native provisioning failure')
  assert.match(await run.submission, /failed/i)
  const failed = run.work()
  assert.equal(failed.status, 'failed')
  assert.deepEqual(h.prompts.map(p => p.sessionId), [run.sender.sessionId])
  assert.equal(failed.sessionId, null)
  assert.equal(run.db.listWaits({ workId: failed.parentWorkId, status: 'open' }).length, 0)
  await h.botTasks.recoverPendingSessionBind(failed)
  assert.equal(run.db.listInbox(failed.parentWorkId).filter(row => row.kind === 'result').length, 1)
  assert.equal(h.getState().bots['bot-1'].tasks.length, 0)
})

test('background delegation recovers the exact persisted task after configuration failed', async t => {
  let configAvailable = false
  const h = createBindingFixture(t, {
    beforeModel() {
      if (!configAvailable) throw new Error('Model configuration temporarily unavailable')
    },
  })
  const goal = 'Bind the original task after restart'
  const run = startBackgroundDelegation(t, h, goal)
  assert.match(await run.submission, /needs verification/i)
  const pending = run.work()
  const originalTask = h.getState().bots['bot-1'].tasks[0]
  assert.ok(originalTask)
  assert.equal(pending.sessionId, null)
  assert.equal(pending.pauseReason, 'session_bind_unknown')
  assert.equal(h.prompts.filter(p => p.content[0]?.text?.includes(goal)).length, 0)

  h.botTasks.close()
  configAvailable = true
  const resumed = h.newBotTasksService()
  t.after(() => resumed.close())
  const nativeAgent = h.agents.get(originalTask.sessionId)
  h.agents.delete(originalTask.sessionId)
  const resolveAgent = h.ctx.sessionController.resolveAgent
  const resolutions = []
  h.ctx.sessionController.resolveAgent = async sid => {
    resolutions.push(sid)
    if (sid === originalTask.sessionId) h.agents.set(sid, nativeAgent)
    return resolveAgent(sid)
  }
  await h.scheduler.adoptLiveWork({
    recoverBinding: (work, options) => resumed.recoverPendingSessionBind(work, options),
    reconcileTasks: keep => resumed.reconcileTasksAfterRestart(keep),
  })

  assert.deepEqual(resolutions, [originalTask.sessionId])
  assert.equal(run.work().sessionId, originalTask.sessionId)
  assert.equal(h.getState().bots['bot-1'].tasks.length, 1)
  assert.deepEqual(h.prompts.filter(p => p.content[0]?.text?.includes(goal)).map(p => p.sessionId), [originalTask.sessionId])
})

test('background delegation keeps a provisioned session without a persisted task owner on hold', async t => {
  const h = createBindingFixture(t, {
    beforeCommit() { throw new Error('Task ownership storage unavailable') },
  })
  const run = startBackgroundDelegation(t, h, 'Do not assume ownership')
  assert.match(await run.submission, /needs verification/i)
  const pending = run.work()
  assert.equal(pending.pauseReason, 'session_bind_unknown')
  assert.ok(h.sessions.has(pending.meta.pendingSessionId))
  assert.equal(h.getState().bots['bot-1'].tasks.length, 0)
  assert.equal(h.prompts.length, 0)
  assert.equal(run.db.resumeWork(pending.workId).resumed, false)
  await h.botTasks.recoverPendingSessionBind(pending)
  assert.equal(run.work().pauseReason, 'session_bind_unknown')
  assert.equal(h.prompts.length, 0)
})

test('manual continuation verifies the reserved owner before scheduling the original pending request', async t => {
  let configured = false
  const h = createBindingFixture(t, {
    beforeModel() {
      if (!configured) throw new Error('Model unavailable')
    },
  })
  const goal = 'Verify session ownership before continuing'
  const run = startBackgroundDelegation(t, h, goal)
  await run.submission
  const pending = run.work()
  await assert.rejects(async () => run.handoffs.resumePausedWork(pending.workId), { code: 'unknown-delivery' })
  assert.equal(h.prompts.length, 0)
  configured = true
  const resumed = await run.handoffs.resumePausedWork(pending.workId)
  assert.equal(resumed.resumed, true)
  assert.deepEqual(h.prompts.map(input => input.sessionId), [pending.meta.pendingSessionId])
  assert.equal(h.getState().bots['bot-1'].tasks.length, 1)
})

test('background delegation uses the team directory only for Bots without an assigned workspace', async t => {
  for (const mode of ['team', 'workspace', 'missing']) {
    const h = createBindingFixture(t)
    const target = h.getState().bots['bot-1']
    delete target.workDir
    if (mode === 'team') delete target.workspaceId
    if (mode === 'missing') target.workspaceId = 'removed'
    const workspace = { id: 'ws-team', path: h.altDir, status: async () => 'ok' }
    h.ctx.workspaceRegistry.get = id => id === workspace.id ? workspace : undefined
    const run = startBackgroundDelegation(t, h, 'Use only the assigned working directory')
    const receipt = await run.submission
    if (mode === 'missing') {
      assert.equal(run.work().status, 'failed')
      assert.equal(h.getState().bots['bot-1'].tasks.length, 0)
      continue
    }
    assert.match(receipt, /in background task/)
    assert.notEqual(run.work().sessionId, target.sessionId)
    const cwd = mode === 'team' ? h.teamDir : h.altDir
    assert.equal(h.sessions.get(run.work().sessionId).header.cwd, cwd)
    assert.equal(run.work().workspaceDir, realpathSync(cwd))
  }
})

test('background delegation holds the original task when the Bot preset changes during creation', async t => {
  const h = createBindingFixture(t)
  const target = h.getState().bots['bot-1']
  target.agentPreset = 'initial'
  const create = h.ctx.sessionController.create
  h.ctx.sessionController.create = async args => {
    const result = await create(args)
    target.agentPreset = 'replacement'
    return result
  }
  const run = startBackgroundDelegation(t, h, 'Use the selected preset')
  assert.match(await run.submission, /needs verification/i)
  assert.equal(run.work().pauseReason, 'session_bind_unknown')
  await h.botTasks.recoverPendingSessionBind(run.work())
  assert.equal(h.prompts.length, 0)
  assert.equal(run.work().sessionId, null)
})

test('continuing an unverified reservation reports confirmed absence and wakes the caller once', async t => {
  const h = createBindingFixture(t)
  const observe = h.ctx.sessionQuery.observeSession
  h.ctx.sessionController.create = async () => {
    h.ctx.sessionQuery.observeSession = async () => { throw new Error('Session storage offline') }
    throw new Error('Creation interrupted before writing')
  }
  const run = startBackgroundDelegation(t, h, 'Verify an interrupted reservation')
  assert.match(await run.submission, /needs verification/i)
  const pending = run.work()
  assert.equal(pending.pauseReason, 'session_bind_unknown')
  assert.equal(h.prompts.length, 0)
  h.ctx.sessionQuery.observeSession = observe
  const result = await run.handoffs.resumePausedWork(pending.workId)
  assert.equal(result.resumed, false)
  assert.equal(result.work.status, 'failed')
  assert.equal(run.db.listWaits({ workId: pending.parentWorkId, status: 'open' }).length, 0)
  assert.deepEqual(h.prompts.map(p => p.sessionId), [run.sender.sessionId])
  assert.equal(run.db.listInbox(pending.parentWorkId).filter(m => m.kind === 'result').length, 1)
})

test('handleTaskTurnEnd skips side-chat failure alert when deliverTaskResultToParent succeeds and triggers when parent delivery fails', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-task-alert-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const alerts = []
  const h = createTasksFixture(root, {
    onSideChatFailureAlert: info => { alerts.push(info) },
  })
  t.after(() => h.cleanup())

  const started1 = await h.botTasks.startTask('sess-fg', { title: 'Task A', brief: 'Run A' })
  h.emitSessionEvent(started1.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Boom 1' } } } })
  await h.botTasks.flushSettled()
  assert.equal(alerts.length, 0)
  assert.equal(h.prompts.filter(p => p.sessionId === 'sess-fg').length, 1)

  const started2 = await h.botTasks.startTask('sess-fg', { title: 'Task B', brief: 'Run B' })
  const origPrompt = h.ctx.sessionController.prompt
  h.ctx.sessionController.prompt = async (input) => {
    if (input.sessionId === 'sess-fg') throw new Error('Foreground offline')
    return origPrompt(input)
  }
  h.emitSessionEvent(started2.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Boom 2' } } } })
  await h.botTasks.flushSettled()
  h.ctx.sessionController.prompt = origPrompt
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].taskId, started2.id)
  assert.equal(alerts[0].failureKind, 'turn_failed')
  assert.equal(alerts[0].reason, 'Boom 2')

  // Live parent work receiving child failure via coordination does NOT trigger redundant Home Chat alert
  const parentWorkId = 'fg:bot-1'
  h.scheduler.coordDb.createWork({
    workId: parentWorkId,
    botId: 'bot-1',
    kind: 'foreground',
    logicalAddress: 'foreground:bot-1',
    sessionId: 'sess-fg',
    status: 'waiting',
    title: 'Foreground',
  })
  const childTask = await h.botTasks.startTask('sess-fg', { title: 'Child Task', brief: 'Run step' })
  const childWorkId = `task:${childTask.id}`
  h.scheduler.coordDb.createWork({
    workId: childWorkId,
    botId: 'bot-1',
    kind: 'task',
    originKind: 'task',
    logicalAddress: childWorkId,
    sessionId: childTask.sessionId,
    status: 'running',
    title: 'Child Task',
  })
  h.scheduler.coordDb.createCall({
    parentWorkId,
    childWorkId,
    callerBotId: 'bot-1',
    calleeBotId: 'bot-1',
    initialMessage: { kind: 'request', senderBotId: 'bot-1', bodyPreview: 'Run step' },
  })
  h.updateState((s) => {
    const tEntry = s.bots['bot-1'].tasks.find(x => x.id === childTask.id)
    if (tEntry) tEntry.parentWorkId = parentWorkId
  })
  const alertsBeforeChild = alerts.length
  h.emitSessionEvent(childTask.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Child failed' } } } })
  await h.botTasks.flushSettled()
  assert.equal(alerts.length, alertsBeforeChild)

  // Peer bot-handoff already settled to failed by coordination does NOT alert worker Home Chat
  await h.ctx.sessionController.create({ sessionId: 'sess-peer-fail', cwd: h.teamDir })
  h.scheduler.coordDb.createWork({
    workId: 'w_peer_caller',
    botId: 'bot-priv',
    kind: 'foreground',
    logicalAddress: 'foreground:bot-priv',
    sessionId: 'sess-priv',
    status: 'waiting',
    title: 'Caller',
  })
  h.scheduler.coordDb.createWork({
    workId: 'w_peer_fail',
    botId: 'bot-1',
    kind: 'task',
    originKind: 'bot',
    logicalAddress: 'task:peer-fail',
    sessionId: 'sess-peer-fail',
    status: 'running',
    title: 'Peer Work',
  })
  h.scheduler.coordDb.createCall({
    parentWorkId: 'w_peer_caller',
    childWorkId: 'w_peer_fail',
    callerBotId: 'bot-priv',
    calleeBotId: 'bot-1',
    initialMessage: { kind: 'request', senderBotId: 'bot-priv', bodyPreview: 'Help' },
  })
  h.scheduler.coordDb.settleWork({
    workId: 'w_peer_fail',
    outcome: 'failed',
    force: true,
    error: { code: 'turn/error', message: 'Peer failed' },
  })
  h.updateState((s) => {
    s.bots['bot-1'].tasks.push({
      id: 'task-peer-fail',
      title: 'Peer Work',
      sessionId: 'sess-peer-fail',
      origin: 'bot-handoff',
      workId: 'w_peer_fail',
      segments: [],
      status: 'running',
    })
  })
  h.emitSessionEvent('sess-peer-fail', { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Peer failed' } } } })
  await h.botTasks.flushSettled()
  assert.equal(alerts.length, alertsBeforeChild)
})

test('deliverToTask skips cold sessionQuery observation on fresh sends via async send-admissions.jsonl and reissues burned requestId', async t => {
  const { readFile } = await import('node:fs/promises')
  const root = mkdtempSync(join(tmpdir(), 'omx-send-adm-live-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  let observeCount = 0
  let currentSession
  const handlers = new Map()
  const prompts = []
  const agents = new Map()
  const sessions = new Map()

  const state = {
    bots: {
      'bot-1': {
        id: 'bot-1',
        name: 'Alpha',
        sessionId: 'sess-fg',
        workDir: teamDir,
        tasks: [],
      },
    },
    operations: {},
  }
  const { createBotTasksService } = await import('./bot-tasks.js')
  let failNextPrompt = false
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => agents.get(id), list: () => [...agents.values()] }
      if (name === 'sessions') return { get: id => sessions.get(id), flush: async () => true }
      if (name === 'sessionQuery') return {
        async observeSession(id) {
          observeCount += 1
          const events = currentSession?.id === id ? currentSession.events : []
          return {
            header: { id, cwd: teamDir },
            source: 'prepared',
            inheritedEventCount: 0,
            persistedEventCount: events.length,
            events,
            [Symbol.dispose]() {},
          }
        },
      }
      if (name === 'sessionController') return {
        async create({ sessionId, cwd }) {
          const sid = sessionId ?? 'sess-task-new'
          const sess = { id: sid, header: { id: sid, cwd: cwd ?? teamDir }, events: [] }
          sessions.set(sid, sess)
          currentSession = sess
          return { sessionId: sid }
        },
        async resolveAgent(id) {
          if (!agents.has(id)) {
            const sess = sessions.get(id) ?? { id, header: { id, cwd: teamDir }, events: [] }
            sessions.set(id, sess)
            agents.set(id, { id, session: sess, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {} })
          }
          return { agent: agents.get(id) }
        },
        async prompt(input) {
          prompts.push(input)
          if (failNextPrompt) {
            failNextPrompt = false
            throw new Error('dropped before ack')
          }
          if (currentSession?.id === input.sessionId) {
            currentSession.events.push({
              type: 'user/message',
              data: { source: { kind: 'user', rpcId: input.requestId }, content: input.content },
            })
          }
          return { accepted: true }
        },
      }
      return undefined
    },
  }

  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => {
      for (const bot of Object.values(state.bots)) {
        for (const task of bot.tasks ?? []) {
          if (task.sessionId === sid) return { bot, task }
        }
      }
      return undefined
    },
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })
  t.after(() => svc.close())

  await ctx.get('sessionController').create({ sessionId: 'sess-t1', cwd: teamDir })
  state.bots['bot-1'].tasks.push({
    id: 't1',
    title: 'Task 1',
    sessionId: 'sess-t1',
    status: 'running',
    origin: 'task',
    segments: [],
  })

  // Unload live session: a fresh send records in send-admissions.jsonl; simulate dropped ack on attempt 1,
  // then a cold retry detects the burned prompt via cold observation and reissues a fresh requestId.
  sessions.delete('sess-t1')
  agents.delete('sess-t1')
  failNextPrompt = true
  await assert.rejects(
    () => svc.deliverToTask('t1', { text: 'fresh follow-up', requestId: 'req-fresh-1' }),
    err => err?.code === 'unknown-delivery',
  )
  assert.equal(prompts.length, 1)
  const firstRequestId = prompts[0].requestId
  assert.ok(firstRequestId.startsWith('task-follow-up:'))

  await svc.flushSettled()
  const admRaw = await readFile(join(dshHome, 'omnimux', 'bots', 'send-admissions.jsonl'), 'utf8')
  assert.match(admRaw, new RegExp(firstRequestId))

  const beforeRetryObserve = observeCount
  // Now simulate pre-step burned event for firstRequestId in cold session and verify retry reissues a fresh rpcId
  currentSession = {
    id: 'sess-t1',
    events: [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'm-1', source: { kind: 'user', rpcId: firstRequestId }, content: [{ type: 'text', text: 'fresh follow-up' }] }] } },
      { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'Network burned' } } } },
    ],
  }
  sessions.delete('sess-t1')
  agents.delete('sess-t1')
  await svc.deliverToTask('t1', { text: 'fresh follow-up', requestId: 'req-fresh-1' })
  assert.ok(observeCount > beforeRetryObserve)
  assert.equal(prompts.length, 2)
  assert.notEqual(prompts[1].requestId, firstRequestId)
})

test('createBotTasksService exposes and runs lost pre-step user prompt recovery end-to-end across non-paused/paused turns and close()', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-lost-e2e-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const handlers = new Map()
  const followups = []
  let blocked = false
  const fgSession = { id: 'sess-fg', header: { id: 'sess-fg', cwd: teamDir }, events: [] }
  const fgAgent = {
    id: 'sess-fg',
    session: fgSession,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    cancel() {},
    async followup(msg) { followups.push(msg) },
  }
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Alpha', sessionId: 'sess-fg', workDir: teamDir, tasks: [] },
    },
    operations: {},
  }
  const emit = (ev, ...args) => {
    for (const fn of handlers.get(ev) ?? []) fn(...args)
  }

  const { createBotTasksService } = await import('./bot-tasks.js')
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => (id === 'sess-fg' ? fgAgent : undefined), list: () => [fgAgent] }
      if (name === 'sessions') return { get: id => (id === 'sess-fg' ? fgSession : undefined), flush: async () => true }
      return undefined
    },
  }
  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => (sid === 'sess-fg' ? { foreground: true, blocked, bot: state.bots['bot-1'] } : undefined),
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })

  // 1. Non-paused transient turn error captures lost user prompt and auto-recovers via microtask
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-1', source: { kind: 'user', rpcId: 'rpc-auto-1' }, content: [{ type: 'text', text: 'auto recover me' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'transient' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(followups.length, 1)
  assert.equal(followups[0].content[0].text, 'auto recover me')
  assert.notEqual(followups[0].source.rpcId, 'rpc-auto-1')
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // 2. Paused AUTH error holds lost prompt until explicit recoverLostPrompts() after unblocking
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-2', source: { kind: 'user', rpcId: 'rpc-auth-2' }, content: [{ type: 'text', text: 'paused prompt' }] },
  })
  blocked = true
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', message: '401' } } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  assert.equal(followups.length, 1)

  blocked = false
  assert.equal(await svc.recoverLostPrompts('sess-fg', { botId: 'bot-1' }), true)
  assert.equal(followups.length, 2)
  assert.equal(followups[1].content[0].text, 'paused prompt')
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // 3. clearLostUserPrompt & close() clear lost prompt state cleanly
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-3', source: { kind: 'user', rpcId: 'rpc-clear-3' }, content: [{ type: 'text', text: 'to clear' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 3, reason: { kind: 'blocked', error: { code: 'AUTH' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.clearLostUserPrompt('sess-fg', { unlessRpcId: 'rpc-clear-3' })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.clearLostUserPrompt('sess-fg', { unlessRpcId: 'rpc-other' })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-4', source: { kind: 'user', rpcId: 'rpc-close-4' }, content: [{ type: 'text', text: 'clear on close' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 4, reason: { kind: 'blocked', error: { code: 'AUTH' } } } })
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)
  svc.close()
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)
})

test('lost pre-step auto-recovery fires at most once on consecutive non-paused failures without looping', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-lost-bounded-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dshHome = join(root, 'dsh')
  const teamDir = join(root, 'team')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const handlers = new Map()
  const followups = []
  const fgSession = { id: 'sess-fg', header: { id: 'sess-fg', cwd: teamDir }, events: [] }
  const fgAgent = {
    id: 'sess-fg',
    session: fgSession,
    status: 'idle',
    inbox: { nextTurn: [], nextStep: [] },
    cancel() {},
    async followup(msg) { followups.push(msg) },
  }
  const state = {
    bots: {
      'bot-1': { id: 'bot-1', name: 'Alpha', sessionId: 'sess-fg', workDir: teamDir, tasks: [] },
    },
    operations: {},
  }
  const emit = (ev, ...args) => {
    for (const fn of handlers.get(ev) ?? []) fn(...args)
  }

  const { createBotTasksService } = await import('./bot-tasks.js')
  const ctx = {
    on(ev, fn) {
      const set = handlers.get(ev) ?? new Set()
      handlers.set(ev, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    get(name) {
      if (name === 'agents') return { get: id => (id === 'sess-fg' ? fgAgent : undefined), list: () => [fgAgent] }
      if (name === 'sessions') return { get: id => (id === 'sess-fg' ? fgSession : undefined), flush: async () => true }
      return undefined
    },
  }
  const svc = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    commitState: async next => Object.assign(state, next),
    runWithStateLock: fn => fn(),
    botOf: id => state.bots[id],
    ownerOf: sid => (sid === 'sess-fg' ? { foreground: true, blocked: false, bot: state.bots['bot-1'] } : undefined),
    resolveBotModel: () => 'gpt',
    resolveBotWorkDir: () => teamDir,
    teamDirOf: () => teamDir,
    isUnavailable: () => false,
    isPrivateLocked: () => false,
    onStateChanged: () => {},
    warn: () => {},
  })
  t.after(() => svc.close())

  // Failure 1 (non-paused SERVER error): auto-replays once
  emit('agent/inbox/claimed', {
    agent: fgAgent,
    message: { id: 'm-persist', source: { kind: 'user', rpcId: 'rpc-persist-1' }, content: [{ type: 'text', text: 'persistent failure prompt' }] },
  })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'SERVER', message: '502' } } } })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(followups.length, 1)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)

  // Failure 2 on the auto-replayed prompt (another non-paused SERVER error): must NOT auto-replay a 2nd time
  emit('agent/inbox/claimed', { agent: fgAgent, message: followups[0] })
  emit('session/event', fgSession, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'SERVER', message: '502' } } } })
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(followups.length, 1)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), true)

  // Manual explicit recovery still works afterwards
  assert.equal(await svc.recoverLostPrompts('sess-fg', { botId: 'bot-1' }), true)
  assert.equal(followups.length, 2)
  assert.equal(svc.hasLostUserPrompts('sess-fg'), false)
})
