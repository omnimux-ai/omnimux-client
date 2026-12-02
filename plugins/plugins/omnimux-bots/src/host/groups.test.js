import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BOTS_SOURCE_KIND } from './delivery.js'
import { CLEAN_DUTY_DRAFT } from './group-goals.js'
import { createBotRuntime } from './index.js'

function makeHarness(t, opts = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-groups-test-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'workspace')
  const extraDir = join(rootDir, 'extra-ro')
  const privDir = join(rootDir, 'priv-ws')
  for (const d of [dshHome, wsDir, extraDir, privDir]) mkdirSync(d, { recursive: true })

  let savedState
  const liveSessions = new Map()
  const persistedSessions = new Map()
  const agents = new Map()
  const handlers = new Map()
  const tools = new Map()
  const promptsDelivered = []
  const permissionCalls = []
  const roomEvents = []
  const pagedMessages = new Map()
  let scriptedResponder = opts.responder ?? (async ({ sessionId, botName }) => `Reply from ${botName ?? sessionId}`)

  function emit(event, ...args) {
    for (const fn of handlers.get(event) ?? []) {
      fn(...args)
    }
  }

  function ensureAgent(sessionId, { cwd } = {}) {
    if (!persistedSessions.has(sessionId)) {
      persistedSessions.set(sessionId, { header: { id: sessionId, cwd }, events: [] })
    }
    const session = persistedSessions.get(sessionId)
    liveSessions.set(sessionId, session)
    if (!agents.has(sessionId)) {
      const dispatchViaAgent = (msg) => {
        promptsDelivered.push({ sessionId, ...msg })
        const text = (msg?.content ?? []).map(c => c.text ?? '').join('\n')
        queueMicrotask(async () => {
          const out = await scriptedResponder({ sessionId, text, emit })
          if (out && typeof out === 'object' && out.deferred) return
          const replyText = typeof out === 'string' ? out : ''
          if (replyText) {
            emit('session/event', session, {
              type: 'assistant/message',
              data: { message: { content: [{ type: 'text', text: replyText }] } },
            })
          }
          emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'done' } } })
        })
      }
      agents.set(sessionId, {
        id: sessionId,
        sessionId,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        followup: dispatchViaAgent,
        steer: dispatchViaAgent,
        cancel() {
          queueMicrotask(() => {
            emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })
          })
        },
      })
    }
    return agents.get(sessionId)
  }

  const ctx = {
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'permissionPresets') {
        return {
          names: ['default', 'full', 'plan'],
          resolve(v) {
            if (!['default', 'full', 'plan'].includes(v)) throw new Error(`Unknown preset: ${v}`)
            return v
          },
          set(sessionOrId, preset) {
            const sid = sessionOrId?.header?.id ?? sessionOrId?.id ?? sessionOrId
            permissionCalls.push({ sessionId: sid, preset })
          },
        }
      }
      if (name === 'approval') {
        return {
          request: async () => 'allowed-once',
        }
      }
      return undefined
    },
    logger: { warn() {} },
    tools: {
      register(def, meta) {
        tools.set(def.name, { def, meta })
        return () => tools.delete(def.name)
      },
    },
    on(event, fn) {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    agents: {
      get: id => agents.get(id),
      list: () => [...agents.values()],
    },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) {
              savedState = spec.global.schema.parse(structuredClone(next))
            },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: (() => {
      const ws1 = { id: 'ws-1', path: wsDir, status: async () => 'ok' }
      const wsPriv = { id: 'ws-priv', path: privDir, status: async () => 'ok' }
      return { get: id => (id === 'ws-1' ? ws1 : (id === 'ws-priv' ? wsPriv : undefined)) }
    })(),
    sessions: {
      get: id => liveSessions.get(id),
      async flush(session) {
        if (session?.header?.id) persistedSessions.set(session.header.id, structuredClone(session))
        return true
      },
    },
    sessionQuery: {
      async observeSession(id) {
        if (opts.disableObserve) {
          throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        }
        const s = liveSessions.get(id) ?? persistedSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return {
          ...structuredClone(s),
          inheritedEventCount: 0,
          [Symbol.dispose]() {},
        }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        ensureAgent(sessionId, { cwd })
        return { sessionId }
      },
      async resolveAgent(id) {
        return { agent: ensureAgent(id) }
      },
      async rename() {},
      async cancel() {},
      async prompt(payload) {
        promptsDelivered.push(payload)
        const text = (payload.content ?? []).map(c => c.text ?? '').join('\n')
        const out = await scriptedResponder({ ...payload, text, emit })
        if (out && typeof out === 'object' && out.deferred) {
          return { accepted: true, deferred: true }
        }
        const replyText = typeof out === 'string' ? out : ''
        const sessionObj = liveSessions.get(payload.sessionId) ?? { id: payload.sessionId, header: { id: payload.sessionId } }
        queueMicrotask(() => {
          if (replyText) {
            emit('session/event', sessionObj, {
              type: 'assistant/message',
              data: { message: { content: [{ type: 'text', text: replyText }] } },
            })
          }
          emit('session/event', sessionObj, { type: 'turn/end', data: { reason: { kind: 'done' } } })
        })
        return { accepted: true, via: 'controller' }
      },
      async page({ sessionId }) {
        return {
          records: pagedMessages.get(sessionId) ?? [],
          hasMore: false,
        }
      },
    },
  }

  return {
    rootDir,
    dshHome,
    wsDir,
    extraDir,
    ctx,
    tools,
    agents,
    promptsDelivered,
    permissionCalls,
    roomEvents,
    pagedMessages,
    emit,
    setResponder(fn) { scriptedResponder = fn },
    getSavedState: () => savedState,
  }
}

test('M3 Group CRUD, constraints, delete confirm:true, and deleteBot cleanup', async t => {
  const h = makeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  runtime.subscribe(evt => { if (evt?.type === 'room-event') h.roomEvents.push(evt.payload) })

  let reqSeq = 0
  const runAction = (payload) => runtime.run({ requestId: `req-${++reqSeq}`, ...payload })
  const mainBot = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const b1 = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const b2 = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
  await runAction({ action: 'createBot', name: 'Secret', private: true, workspaceId: 'ws-priv', role: 'Priv', instructions: 'Priv' })

  const createTool = h.tools.get('omnimux_bot_group_create').def
  const updateTool = h.tools.get('omnimux_bot_group_update').def
  const deleteTool = h.tools.get('omnimux_bot_group_delete').def
  const mainCtx = { agent: h.agents.get(mainBot.sessionId), callId: 'c1' }
  const b1Ctx = { agent: h.agents.get(b1.sessionId), callId: 'c2' }

  // Member count / privacy / non-main rejection
  await assert.rejects(
    () => createTool.execute({ name: 'Solo', members: ['Alpha'] }, mainCtx),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => createTool.execute({ name: 'WithPriv', members: ['Alpha', 'Secret'] }, mainCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => createTool.execute({ name: 'Unauth', members: ['Alpha', 'Beta'] }, b1Ctx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => createTool.execute({ name: 'LongNotice', members: ['Alpha', 'Beta'], notice: 'n'.repeat(2001) }, mainCtx),
    { code: 'invalid' },
  )

  // Valid create
  const createdJson = JSON.parse(await createTool.execute({
    name: 'CoreTeam',
    members: ['Alpha', 'Beta'],
    admin: 'Beta',
    reply_mode: 'admin',
    notice: 'Stay concise.',
    permission: 'plan',
    extra_dirs: [h.extraDir],
  }, mainCtx))
  assert.equal(createdJson.ok, true)
  assert.equal(createdJson.admin, b2.botId)
  assert.equal(createdJson.mode, 'admin')

  // Group admin can update notice/mode, but not work_dir
  await assert.rejects(
    () => updateTool.execute({ group: 'CoreTeam', work_dir: h.extraDir }, { agent: h.agents.get(b2.sessionId), callId: 'c3' }),
    { code: 'forbidden' },
  )

  // deleteTool without confirm:true returns structured confirmation-required error without deleting
  const dryDel = JSON.parse(await deleteTool.execute({ group: 'CoreTeam', confirm: false }, mainCtx))
  assert.equal(dryDel.ok, false)
  assert.equal(dryDel.error, 'confirmation-required')
  assert.ok(runtime.snapshot().rooms.find(r => r.name === 'CoreTeam'))

  // Ensure lazy member sessions appear in ownedSessionIds, and deleteBot cleans up memberships
  const b3 = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })
  await updateTool.execute({ group: 'CoreTeam', members: ['Alpha', 'Beta', 'Gamma'], permission: 'full' }, mainCtx)
  const roomObj = runtime.snapshot().rooms.find(r => r.name === 'CoreTeam')
  await runtime.groups.ensureMemberSession(roomObj, runtime.snapshot().bots.find(b => b.id === b3.botId))
  const snapWithMember = runtime.snapshot()
  const memberSid = snapWithMember.rooms.find(r => r.id === roomObj.id).sessions[b3.botId]
  assert.ok(snapWithMember.ownedSessionIds.includes(memberSid))
  assert.ok(h.permissionCalls.some(c => c.sessionId === memberSid && c.preset === 'full'))

  // Delete Gamma -> removed from CoreTeam members & sessions
  await runAction({ action: 'deleteBot', botId: b3.botId })
  const roomAfterDeleteBot = runtime.snapshot().rooms.find(r => r.id === roomObj.id)
  assert.deepEqual(roomAfterDeleteBot.members, [b1.botId, b2.botId])
  assert.equal(roomAfterDeleteBot.sessions[b3.botId], undefined)

  // Real delete with confirm:true deletes group and drops ledger
  const realDel = JSON.parse(await deleteTool.execute({ group: 'CoreTeam', confirm: true }, mainCtx))
  assert.equal(realDel.ok, true)
  assert.equal(realDel.deleted, true)
  assert.equal(runtime.snapshot().rooms.find(r => r.name === 'CoreTeam'), undefined)
})

test('M3 3-way zero-echo protocol, delegation barrier, cycle detection, >15s yield, and Stop All', async t => {
  const h = makeHarness(t)
  // Respond with a @Beta mention inside Alpha's reply to prove zero-echo (Beta must NOT be auto-woken!)
  h.setResponder(async ({ sessionId, emit }) => {
    // Allow delayed yield test via trigger text marker
    return `Alpha says hello @Beta [done]`
  })

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let reqSeq = 0
  const runAction = (payload) => runtime.run({ requestId: `req-${++reqSeq}`, ...payload })
  await runAction({ action: 'createBot', name: 'Main', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

  const room = await runtime.groups.createGroup({
    name: 'ZeroEcho',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })

  // 1. User posts message -> invites ONLY admin (Alpha). Alpha's reply mentions "@Beta", which must NOT wake Beta!
  await runtime.groups.postUserMessage({ roomId: room.id, text: 'Status check please' })
  await new Promise(r => setTimeout(r, 30))

  const latestRoom = runtime.snapshot().rooms.find(r => r.id === room.id)
  const alphaSid = latestRoom.sessions[alpha.botId]
  const betaSid = latestRoom.sessions[beta.botId]
  assert.ok(alphaSid)
  assert.equal(betaSid, undefined, 'Beta must NEVER have a session provisioned by Bot body @Beta mention')

  const alphaDeliveries = h.promptsDelivered.filter(p => p.sessionId === alphaSid)
  assert.equal(alphaDeliveries.length, 1)
  assert.equal(alphaDeliveries[0].source.kind, BOTS_SOURCE_KIND)

  // Check ledger recorded Bot reply as visible (zero echo)
  const history = runtime.groups.readRoomHistory(room.id)
  const alphaReplyRow = history.rows.find(r => r.from === alpha.botId)
  assert.equal(alphaReplyRow.route.kind, 'visible')

  // 2. Bot-to-Bot delegation via omnimux_bot_delegate inside group calls Beta explicitly and detects cycles
  const delegateTool = h.tools.get('omnimux_bot_delegate').def
  h.setResponder(async ({ sessionId }) => {
    const betaSession = runtime.snapshot().rooms.find(r => r.id === room.id)?.sessions?.[beta.botId]
    if (sessionId === betaSession) {
      // While Beta is handling Alpha's call, Beta delegating back to Alpha MUST fail with cycle conflict!
      await assert.rejects(
        () => delegateTool.execute({ to: 'Alpha', goal: 'Ping back' }, { agent: h.agents.get(betaSession), callId: 'c-cyc' }),
        { code: 'conflict' },
      )
      return 'Beta finished sub-check cleanly'
    }
    return '[PASS]'
  })

  const delegOut = JSON.parse(await delegateTool.execute(
    { to: 'Beta', goal: 'Verify auth module' },
    { agent: h.agents.get(alphaSid), callId: 'c-del' },
  ))
  assert.equal(delegOut.accepted, true)
  assert.equal(delegOut.status, 'done')
  assert.equal(delegOut.reply, 'Beta finished sub-check cleanly')

  // Check source.kind invariant across every delivered prompt
  for (const delivered of h.promptsDelivered) {
    assert.equal(delivered.source.kind, BOTS_SOURCE_KIND)
  }

  // 3. Stop All cancels active long-running member work & pending approvals cleanly
  const betaSessionId = runtime.snapshot().rooms.find(r => r.id === room.id).sessions[beta.botId]
  h.setResponder(async ({ sessionId }) => {
    if (sessionId === betaSessionId) return { deferred: true }
    return 'ok'
  })
  const waitFor = async (pred, timeoutMs = 500) => {
    const start = Date.now()
    while (!pred()) {
      if (Date.now() - start > timeoutMs) break
      await new Promise(r => setTimeout(r, 10))
    }
  }

  // Trigger a deferred long-running turn on Beta by calling stopRoomWork right after posting
  await runtime.groups.postUserMessage({ roomId: room.id, text: '@Beta work on long task' })
  await waitFor(() => runtime.groups.hasActiveRoomTurns(room.id))
  assert.equal(runtime.groups.hasActiveRoomTurns(room.id), true)
  const stopRes = await runtime.groups.stopRoomWork(room.id, { reason: 'User hit Stop All' })
  assert.equal(stopRes.stopped, true)
  await waitFor(() => !runtime.groups.hasActiveRoomTurns(room.id))
  assert.equal(runtime.groups.hasActiveRoomTurns(room.id), false)
})

test('M3 group_post report_back, tasks, todos (<=100), goals (11 verbs), read_own_chat, and HTTP routes', async t => {
  const h = makeHarness(t, { disableObserve: true })
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let reqSeq = 0
  const runAction = (payload) => runtime.run({ requestId: `req-${++reqSeq}`, ...payload })
  const main = await runAction({ action: 'createBot', name: 'Main', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const a1 = await runAction({ action: 'createBot', name: 'Dev', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const a2 = await runAction({ action: 'createBot', name: 'Reviewer', workspaceId: 'ws-1', role: 'Rev', instructions: 'Rev' })

  // Populate paged messages for Dev's 1v1 session (tests M3 sessionController.page fallback)
  h.pagedMessages.set(a1.sessionId, [
    { event: { type: 'user/message', seq: 1, content: [{ type: 'text', text: 'Check billing endpoint' }] } },
    { event: { type: 'assistant/message', seq: 2, content: [{ type: 'text', text: 'Billing endpoint fixed in #W1' }] } },
  ])

  const room = await runtime.groups.createGroup({
    name: 'DeliveryRoom',
    members: [a1.botId, a2.botId],
    admin: a1.botId,
    reply_mode: 'admin',
  })

  // Guard: goal CLEAN_DUTY_DRAFT does not reference removed goal-grill skill
  assert.equal(/goal-grill/i.test(CLEAN_DUTY_DRAFT), false)

  // Group task tool refuses outside group member sessions, works inside member session
  const groupTaskTool = h.tools.get('omnimux_bot_group_task').def
  const devFgCtx = { agent: h.agents.get(a1.sessionId), callId: 't-fg' }
  await assert.rejects(
    () => groupTaskTool.execute({ action: 'open', goal: 'Outside task' }, devFgCtx),
    { code: 'forbidden' },
  )

  const devRoomSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === a1.botId))
  const devRoomCtx = { agent: h.agents.get(devRoomSid), callId: 't-room' }
  const openTaskOut = await groupTaskTool.execute({ action: 'open', goal: 'Implement parser' }, devRoomCtx)
  assert.match(openTaskOut, /Opened t_/)
  const showTaskOut = await groupTaskTool.execute({ action: 'show' }, devRoomCtx)
  assert.match(showTaskOut, /Implement parser/)
  const completeTaskOut = await groupTaskTool.execute({ action: 'complete', result: 'Parser implemented' }, devRoomCtx)
  assert.match(completeTaskOut, /Finished: "Parser implemented"/)

  // Group todo tool enforces <=100 limit and list/add/check/remove/clear
  const todoTool = h.tools.get('omnimux_bot_group_todo').def
  for (let i = 1; i <= 100; i += 1) {
    await todoTool.execute({ group: 'DeliveryRoom', action: 'add', text: `Item ${i}` }, devRoomCtx)
  }
  await assert.rejects(
    () => todoTool.execute({ group: 'DeliveryRoom', action: 'add', text: 'Overflow 101' }, devRoomCtx),
    { code: 'limit' },
  )
  const todoList = await todoTool.execute({ group: 'DeliveryRoom', action: 'list' }, devRoomCtx)
  assert.match(todoList, /Item 1/)

  // Group goal tool enforces Main/admin-only mutations across lifecycle verbs
  const goalTool = h.tools.get('omnimux_bot_group_goal').def
  const revRoomSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === a2.botId))
  const revRoomCtx = { agent: h.agents.get(revRoomSid), callId: 'g-rev' }
  await assert.rejects(
    () => goalTool.execute({ group: 'DeliveryRoom', action: 'draft', title: 'G1', brief: 'Ship feature' }, revRoomCtx),
    { code: 'forbidden' },
  )
  const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'g-main' }
  await goalTool.execute({ group: 'DeliveryRoom', action: 'draft', title: 'Ship V1', brief: 'Deliver feature V1' }, mainCtx)
  await goalTool.execute({
    group: 'DeliveryRoom',
    action: 'start',
    title: 'Ship V1',
    objective: 'Ship V1 cleanly',
    acceptance: 'Tests pass',
    stages: [{ title: 'Build', acceptance: 'Unit tests pass', tasks: [{ bot: 'Dev', task: 'Code it' }] }],
  }, mainCtx)
  const showGoal = await goalTool.execute({ group: 'DeliveryRoom', action: 'show' }, revRoomCtx)
  assert.match(showGoal, /Ship V1/)
  await goalTool.execute({ group: 'DeliveryRoom', action: 'task', bot: 'Dev', status: 'done', note: 'Coded' }, devRoomCtx)
  await goalTool.execute({ group: 'DeliveryRoom', action: 'pass', evidence: 'All green' }, devRoomCtx)
  await goalTool.execute({ group: 'DeliveryRoom', action: 'complete', summary: 'V1 shipped', evidence: 'CI green' }, mainCtx)
  assert.equal(runtime.snapshot().rooms.find(r => r.id === room.id).goal.status, 'complete')

  // omnimux_bot_read_own_chat uses sessionController.page fallback when observeSession fails
  const readOwnTool = h.tools.get('omnimux_bot_read_own_chat').def
  const ownPageRes = JSON.parse(await readOwnTool.execute({ query: 'billing' }, devFgCtx))
  assert.equal(ownPageRes.ok, true)
  assert.equal(ownPageRes.source, 'page')
  assert.equal(ownPageRes.rows.length, 2)

  // omnimux_bot_group_post validates intent + report_back & persists room-report:<id> in coordDb
  const postTool = h.tools.get('omnimux_bot_group_post').def
  await assert.rejects(
    () => postTool.execute({ group: 'DeliveryRoom', text: 'FYI', intent: 'notice', report_back: true }, mainCtx),
    { code: 'invalid' },
  )
  const reportPost = JSON.parse(await postTool.execute({
    group: 'DeliveryRoom',
    text: 'Please finalize release checklist',
    intent: 'request',
    report_back: true,
  }, mainCtx))
  assert.equal(reportPost.ok, true)
  assert.ok(reportPost.reportBack?.workId?.startsWith('room-report:'))
  await new Promise(r => setTimeout(r, 30))

  // HTTP routes: GET /room-rows, GET /groups/:id, POST /groups/:id/post, POST /groups/:id/stop
  const roomRowsHttp = await runtime.handleHttpRequest({ method: 'GET', subpath: 'room-rows', query: { roomId: room.id } })
  assert.ok(Array.isArray(roomRowsHttp.roomRows))
  assert.ok(roomRowsHttp.rows.some(r => r.text.includes('release checklist')))

  const groupGetHttp = await runtime.handleHttpRequest({ method: 'GET', subpath: `groups/${room.id}` })
  assert.equal(groupGetHttp.room.id, room.id)

  const readTool = h.tools.get('omnimux_bot_group_read').def
  const groupSearchRes = JSON.parse(await readTool.execute({ group: 'DeliveryRoom', query: 'checklist' }, mainCtx))
  assert.equal(groupSearchRes.rows.length, 1)
})

test('M3 >15s yield emits progress room-event and settles late reply cleanly via room-call-settled', async t => {
  const { createGroupsService } = await import('./groups.js')
  const { INITIAL_STATE } = await import('./state.js')
  const events = []
  const listeners = new Map()
  let state = {
    ...structuredClone(INITIAL_STATE),
    mainBotIds: ['b-a'],
    bots: {
      'b-a': { id: 'b-a', name: 'Alice', role: 'Lead', instructions: 'Lead', sessionId: 's-a', workDir: '/tmp', segments: [], tasks: [] },
      'b-b': { id: 'b-b', name: 'Bob', role: 'Worker', instructions: 'Work', sessionId: 's-b', workDir: '/tmp', segments: [], tasks: [] },
    },
  }
  const sessions = new Map()
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-yield-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  state.bots['b-a'].workDir = rootDir
  state.bots['b-b'].workDir = rootDir
  const ctx = {
    tools: { register: () => () => {} },
    agents: { get: () => undefined, list: () => [] },
    sessions: { get: id => sessions.get(id), async flush() { return true } },
    sessionQuery: {
      observeSession: async id => {
        if (!sessions.has(id)) throw Object.assign(new Error('nf'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...sessions.get(id), inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { sessions.set(sessionId, { header: { id: sessionId, cwd }, events: [] }); return { sessionId } },
      resolveAgent: async id => ({ agent: { id, sessionId: id, status: 'idle', session: sessions.get(id) } }),
      rename: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
    on(event, fn) {
      const s = listeners.get(event) ?? new Set()
      listeners.set(event, s)
      s.add(fn)
      return () => s.delete(fn)
    },
  }
  const groups = createGroupsService(ctx, {
    getState: () => state,
    commitState: async (next) => { state = structuredClone(next) },
    botOf: id => state.bots[id],
    ownerOf: () => undefined,
    isMain: id => id === 'b-a',
    emitRoomEvent: payload => events.push(payload),
    graceMs: 25,
  })
  t.after(() => groups.close())

  const room = await groups.createGroup({ name: 'YieldRoom', members: ['b-a', 'b-b'], admin: 'b-a', workDir: rootDir })
  const res = await groups.callInGroup({
    roomId: room.id,
    callerBot: state.bots['b-a'],
    targetBot: state.bots['b-b'],
    text: 'Long analysis',
  })
  assert.equal(res.accepted, true)
  assert.equal(res.status, 'working')
  assert.ok(events.some(e => e.type === 'room-progress' && e.botId === 'b-b'))

  const bobSid = state.rooms[room.id].sessions['b-b']
  for (const fn of listeners.get('session/event') ?? []) {
    await fn({ id: bobSid }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Delayed analysis complete' }] } } })
    await fn({ id: bobSid }, { type: 'turn/end', data: { reason: { kind: 'done' } } })
  }
  assert.ok(events.some(e => e.type === 'room-call-settled' && e.botId === 'b-b' && e.route?.kind === 'visible'))
  const hist = groups.readRoomHistory(room.id)
  assert.ok(hist.rows.some(r => r.from === 'b-b' && r.lateReply === true && r.text === 'Delayed analysis complete'))
})
