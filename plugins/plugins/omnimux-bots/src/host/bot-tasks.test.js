import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createBotTasksService } from './bot-tasks.js'
import { createScheduler } from './scheduler.js'
import { indexSessions } from './state.js'

function createTasksFixture(root, { contextRatio = 0.25, forkErrorCode } = {}) {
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
        s?.events.push({ seq: s.events.length, type: 'agent/inbox/inserted', data: { target: input.mode === 'steer' ? 'next-step' : 'next-turn', inserted: [{ id: input.requestId, content: input.content, source: input.source }] } })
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

  const botTasks = createBotTasksService(ctx, {
    dshHome,
    getState: () => state,
    async commitState(next) {
      state = next
      owned = indexSessions(state)
    },
    ownerOf: sid => owned.get(sid),
    botOf: id => state.bots[id],
    runtimeConfig: {
      applyBotModel: async (b, opts) => { modelCalls.push({ botId: b.id, sessions: opts.sessions }) },
      applyPermission: async (b, sid) => { permissionCalls.push({ botId: b.id, permission: b.permission, sid }) },
    },
    extraFolders: { approveFolder: async () => ({ allowed: true, added: [] }) },
    scheduler,
    handoffs: {
      resolveWorkForSession: () => undefined,
      keepResultFile: () => undefined,
      needsConfirmationOf: () => undefined,
      resolveWork: () => undefined,
    },
    approvals: { cancelApprovalsForSession: sid => { cancelledApprovals.push(sid); return 0 } },
    getTeamDir: () => teamDir,
    mintId: kind => `${kind}-${++seq}`,
  })

  return {
    dshHome,
    teamDir,
    altDir,
    privDir,
    getState: () => state,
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
  const sendText = await sendTool.execute({ task: task.id, text: 'Also check stderr' }, { agent: h.agents.get('sess-fg'), callId: 'tc-send' })
  assert.match(sendText, /Sent follow-up/)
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
  assert.match(initPrompt, /Recent conversation context:/)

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

test('concurrent task completions on the same Bot serialize cleanly and failed auto fg-handoff does not drop inbox messages', async t => {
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
  let commitDelayMs = 0
  let failCommit = false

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
      if (commitDelayMs > 0) await new Promise(resolve => setTimeout(resolve, commitDelayMs))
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
  })
  t.after(() => botTasks.close())

  // 1. Start 2 tasks on the same Bot and complete them concurrently with async commitState delay
  const startTool = tools.get('omnimux_bot_start_task').def
  const fgExec = { agent: fgAgent, callId: 'c-1' }
  await startTool.execute({ title: 'Task A', brief: 'Work A' }, fgExec)
  await startTool.execute({ title: 'Task B', brief: 'Work B' }, { agent: fgAgent, callId: 'c-2' })
  const [taskA, taskB] = state.bots['bot-1'].tasks
  assert.equal(taskA.status, 'running')
  assert.equal(taskB.status, 'running')

  commitDelayMs = 15
  for (const fn of handlers.get('session/event') ?? []) {
    fn(sessions.get(taskA.sessionId), { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    fn(sessions.get(taskB.sessionId), { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  }
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(state.bots['bot-1'].tasks.find(x => x.id === taskA.id).status, 'done')
  assert.equal(state.bots['bot-1'].tasks.find(x => x.id === taskB.id).status, 'done')

  // 2. Auto fg-handoff failure must NOT remove user message from agent.inbox
  commitDelayMs = 0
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
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(fgInbox.nextTurn.length, 1)
  assert.equal(fgInbox.nextTurn[0].id, 'msg-keep-1')
  assert.equal(state.bots['bot-1'].sessionId, 'sess-fg')
})
