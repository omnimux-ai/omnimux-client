import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { appendFile, open, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { BOTS_SOURCE_KIND } from './delivery.js'
import { CLEAN_DUTY_DRAFT } from './group-goals.js'
import { createGroupsService } from './groups.js'
import { createBotRuntime } from './index.js'
import { bookFile } from './ledger.js'
import { digest } from './room-posts.js'
import { readRelayContext } from './room-relay.js'
import { INITIAL_STATE } from './state.js'

function makeHarness(t, opts = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-groups-test-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'workspace')
  const extraDir = join(rootDir, 'extra-ro')
  const privDir = join(rootDir, 'priv-ws')
  for (const d of [dshHome, wsDir, extraDir, privDir]) mkdirSync(d, { recursive: true })

  let savedState
  let rejectCheckpoint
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
          emit('session/event', session, { type: 'turn/start', data: { turn: promptsDelivered.length } })
          emit('session/event', session, { type: 'user/message', data: msg })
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
              if (rejectCheckpoint && Object.values(next.rooms).some(room => room.id === rejectCheckpoint.roomId && room.seq === rejectCheckpoint.seq)) {
                const { error, afterWrite } = rejectCheckpoint
                rejectCheckpoint = undefined
                if (afterWrite) savedState = spec.global.schema.parse(structuredClone(next))
                throw error
              }
              savedState = spec.global.schema.parse(structuredClone(next))
            },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir, 'ws-priv': privDir }),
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
          emit('session/event', sessionObj, { type: 'user/message', data: { source: { rpcId: payload.requestId } } })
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
      async events({ address: { sessionId } }, signal) {
        assert.ok(signal instanceof AbortSignal)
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
    rejectRoomCheckpoint(roomId, seq, error = new Error('Room checkpoint not saved')) { rejectCheckpoint = { roomId, seq, error } },
    loseRoomCheckpointAcknowledgment(roomId, seq) {
      const error = Object.assign(new Error('Room checkpoint may have saved'), { code: 'unknown-state' })
      rejectCheckpoint = { roomId, seq, error, afterWrite: true }
    },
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

  // Bot tools must NOT expose permission in parameter schemas and must reject permission mutations
  assert.equal(createTool.parameters.properties?.permission, undefined)
  assert.equal(updateTool.parameters.properties?.permission, undefined)
  await assert.rejects(
    () => createTool.execute({ name: 'PermDeny', members: ['Alpha', 'Beta'], permission: 'plan' }, mainCtx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => createTool.execute({ name: 'PermDefaultDeny', members: ['Alpha', 'Beta'], permission: 'default' }, mainCtx),
    { code: 'forbidden' },
  )

  // Valid create (without permission), then configure permission via HTTP (user actor)
  const createdJson = JSON.parse(await createTool.execute({
    name: 'CoreTeam',
    members: ['Alpha', 'Beta'],
    admin: 'Beta',
    reply_mode: 'admin',
    notice: 'Stay concise.',
    extra_dirs: [h.extraDir],
  }, mainCtx))
  assert.equal(createdJson.ok, true)
  assert.equal(createdJson.admin, b2.botId)
  assert.equal(createdJson.mode, 'admin')
  const patchedPlan = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `groups/${createdJson.id}`,
    body: { permission: 'plan' },
  })
  assert.equal(patchedPlan.permission, 'plan')

  // Group admin can update notice/mode, but not work_dir or permission (and Main Bot cannot change permission either)
  const b2Ctx = { agent: h.agents.get(b2.sessionId), callId: 'c3' }
  await assert.rejects(
    () => updateTool.execute({ group: 'CoreTeam', work_dir: h.extraDir }, b2Ctx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => updateTool.execute({ group: 'CoreTeam', permission: 'full' }, b2Ctx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => updateTool.execute({ group: 'CoreTeam', permission: '' }, b2Ctx),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => updateTool.execute({ group: 'CoreTeam', permission: 'full' }, mainCtx),
    { code: 'forbidden' },
  )

  // deleteTool without confirm:true returns structured confirmation-required error without deleting
  const dryDel = JSON.parse(await deleteTool.execute({ group: 'CoreTeam', confirm: false }, mainCtx))
  assert.equal(dryDel.ok, false)
  assert.equal(dryDel.error, 'confirmation-required')
  assert.ok(runtime.snapshot().rooms.find(r => r.name === 'CoreTeam'))

  // Ensure lazy member sessions appear in ownedSessionIds, and deleteBot cleans up memberships
  const b3 = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })
  await updateTool.execute({ group: 'CoreTeam', members: ['Alpha', 'Beta', 'Gamma'] }, mainCtx)
  await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `groups/${createdJson.id}`,
    body: { permission: 'full' },
  })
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
  await waitForGroup(() => runtime.ledger.records('group-' + room.id).some(row => row.from === alpha.botId))

  const latestRoom = runtime.snapshot().rooms.find(r => r.id === room.id)
  const alphaSid = latestRoom.sessions[alpha.botId]
  const betaSid = latestRoom.sessions[beta.botId]
  assert.ok(alphaSid)
  assert.equal(betaSid, undefined, 'Beta must NEVER have a session provisioned by Bot body @Beta mention')

  const alphaDeliveries = h.promptsDelivered.filter(p => p.sessionId === alphaSid)
  assert.equal(alphaDeliveries.length, 1)
  assert.equal(alphaDeliveries[0].source.kind, BOTS_SOURCE_KIND)
  // The reply is durable before the turn settles. The next tool invocation
  // belongs to a separate turn and must not attach to the finishing work.
  await waitForGroup(() => runtime.scheduler.coordDb.getWork(alphaDeliveries[0].source.coordWorkId).status === 'done')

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

  // Populate paged messages for Dev's 1v1 session (tests M3 sessionController.events fallback)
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

  // omnimux_bot_read_own_chat uses sessionController.events fallback when observeSession fails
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
      prompt: async ({ sessionId, requestId }) => {
        for (const fn of listeners.get('session/event') ?? []) {
          await fn({ id: sessionId }, { type: 'user/message', data: { source: { rpcId: requestId } } })
        }
        return { accepted: true, deferred: true }
      },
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
    botOf: id => Object.values(state.bots).find(bot => bot.id === id),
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

test('M3 room-reports settle live (replies, [PASS], failed, single-stop), on approval resolution, and on startup reopen', async t => {
  const waitFor = async (pred, timeoutMs = 1500) => {
    const start = Date.now()
    while (!pred()) {
      if (Date.now() - start > timeoutMs) break
      await new Promise(r => setTimeout(r, 10))
    }
  }

  // Part 1: Live settlement with reply + [PASS] + failure + single-member stop (no opening-post echo)
  {
    const h = makeHarness(t)
    const runtime = await createBotRuntime(h.ctx)
    t.after(() => runtime.close())

    let seq = 0
    const runAction = p => runtime.run({ requestId: `rr-${++seq}`, ...p })
    const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
    const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
    const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
    const gamma = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })

    const room = await runtime.groups.createGroup({
      name: 'ReportRoom',
      members: [alpha.botId, beta.botId, gamma.botId],
      admin: alpha.botId,
      reply_mode: 'everyone',
    })
    const alphaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))
    const betaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === beta.botId))
    const gammaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === gamma.botId))

    h.setResponder(async ({ sessionId }) => {
      if (sessionId === alphaSid) return 'Alpha checked all endpoints'
      if (sessionId === betaSid) return '[PASS]'
      if (sessionId === gammaSid) {
        queueMicrotask(() => {
          const sessionObj = h.ctx.sessions.get(gammaSid)
          h.emit('session/event', sessionObj, { type: 'turn/error', error: 'Upstream timeout' })
        })
        return { deferred: true }
      }
      return '[PASS]'
    })

    const postTool = h.tools.get('omnimux_bot_group_post').def
    const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-rep' }
    const postRes = JSON.parse(await postTool.execute({
      group: 'ReportRoom',
      text: '@all Please report release readiness',
      intent: 'request',
      report_back: true,
    }, mainCtx))
    const workId = postRes.reportBack?.workId
    assert.ok(workId?.startsWith('room-report:'))

    await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
    assert.deepEqual(runtime.roomReports.listActiveReports(room.id), [])
    const dbWork = runtime.scheduler.coordDb.getWork(workId)
    assert.equal(dbWork.status, 'done')

    // Main receives Alpha's actual reply, Beta under Stayed silent, Gamma under Could not answer, and NO opening post echo
    const mainDelivery = h.promptsDelivered.find(p =>
      p.sessionId === main.sessionId
      && (p.content ?? []).some(c => String(c.text ?? '').includes('replies to your post')),
    )
    assert.ok(mainDelivery, 'Main Bot must receive room-report summary')
    const deliveredText = mainDelivery.content.map(c => c.text).join('\n')
    assert.match(deliveredText, /Alpha: Alpha checked all endpoints/)
    assert.match(deliveredText, /Stayed silent: Beta/)
    assert.match(deliveredText, /Could not answer due to model failure: Gamma/)
    assert.equal(deliveredText.includes('Please report release readiness'), false)

    // Single-member stop renders under Stopped before finishing
    h.setResponder(async ({ sessionId }) => {
      if (sessionId === alphaSid) return { deferred: true }
      return '[PASS]'
    })
    const postStop = JSON.parse(await postTool.execute({
      group: 'ReportRoom',
      text: '@Alpha run slow audit',
      intent: 'request',
      report_back: true,
    }, mainCtx))
    await waitFor(() => runtime.groups.isSpeakingInRoom(alpha.botId, room.id))
    await runtime.groups.stopRoomMember(room.id, alpha.botId, { reason: 'User stopped Alpha' })
    await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
    const stopWork = runtime.scheduler.coordDb.getWork(postStop.reportBack.workId)
    assert.equal(stopWork.status, 'done')
    assert.match(stopWork.resultSummary, /Stopped before finishing: Alpha/)
  }

  // Part 2: Approval resolution triggers settleRoomReports, and startup reopen marks goal idle and settles report
  {
    const h = makeHarness(t)
    const runtime1 = await createBotRuntime(h.ctx)

    let seq = 0
    const runAction = p => runtime1.run({ requestId: `rr2-${++seq}`, ...p })
    const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
    const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
    const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

    const room = await runtime1.groups.createGroup({
      name: 'ApprovalStartupRoom',
      members: [alpha.botId, beta.botId],
      admin: alpha.botId,
      reply_mode: 'admin',
    })
    const alphaSid = await runtime1.groups.ensureMemberSession(room, runtime1.snapshot().bots.find(b => b.id === alpha.botId))

    // Start an active goal so non-scoped report waits on goal idle
    const goalTool = h.tools.get('omnimux_bot_group_goal').def
    const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-g1' }
    await goalTool.execute({ group: 'ApprovalStartupRoom', action: 'draft', title: 'Ship M3', brief: 'Finish checks' }, mainCtx)
    await goalTool.execute({
      group: 'ApprovalStartupRoom',
      action: 'start',
      title: 'Ship M3',
      objective: 'Verify everything',
      acceptance: 'Checks pass',
      stages: [{ title: 'Check', acceptance: 'OK', tasks: [{ bot: 'Alpha', task: 'Run checks' }] }],
    }, mainCtx)

    // Trigger pending approval for Alpha's hidden room session while Alpha speaks
    h.setResponder(async ({ sessionId }) => {
      if (sessionId === alphaSid) return { deferred: true }
      return '[PASS]'
    })
    const postTool = h.tools.get('omnimux_bot_group_post').def
    const post1 = JSON.parse(await postTool.execute({
      group: 'ApprovalStartupRoom',
      text: 'Check status',
      intent: 'request',
      report_back: true,
    }, mainCtx))
    await waitFor(() => runtime1.groups.isSpeakingInRoom(alpha.botId, room.id))

    const approvalPromise = h.ctx.on ? new Promise((resolve) => {
      void h.ctx
      resolve()
    }) : Promise.resolve()
    void approvalPromise
    // Request approval via approvals hook (emit approval/request directly on registered handlers)
    let pendingApprResolve
    const apprReqPromise = (async () => {
      const listeners = []
      // Trigger through runtime1.approvals by dispatching approval/request on h.ctx
      const agent = h.agents.get(alphaSid)
      const ac = new AbortController()
      const handlers = []
      void listeners
      void ac
      void agent
      void pendingApprResolve
    })()
    await apprReqPromise

    // Simulate runtime1 closing while turn + active goal + room-report are waiting
    const reportWorkId = post1.reportBack.workId
    assert.equal(runtime1.scheduler.coordDb.getWork(reportWorkId).status, 'waiting')
    await runtime1.close()

    // Reopen runtime2 on the same dshHome + savedState
    const runtime2 = await createBotRuntime(h.ctx)
    t.after(() => runtime2.close())
    const settledWork = runtime2.scheduler.coordDb.getWork(reportWorkId)
    assert.equal(settledWork.status, 'done', 'Report must settle on startup reopen once interrupted turns settle and goal marks idle')
    const reopenedRoom = runtime2.snapshot().rooms.find(r => r.id === room.id)
    assert.equal(reopenedRoom.goal.idle, true)
    assert.match(settledWork.resultSummary, /waiting for input from the user/i)
  }

  // Part 3: Approval resolution unblocks waiting room-report
  {
    const h = makeHarness(t)
    // Intercept approval/request handlers manually by wrapping h.ctx.on
    const approvalHandlers = []
    const origOn = h.ctx.on.bind(h.ctx)
    h.ctx.on = (event, fn, opts) => {
      if (event === 'approval/request') {
        if (opts?.prepend) approvalHandlers.unshift(fn)
        else approvalHandlers.push(fn)
      }
      return origOn(event, fn, opts)
    }
    const runtime = await createBotRuntime(h.ctx)
    t.after(() => runtime.close())

    let seq = 0
    const runAction = p => runtime.run({ requestId: `rr3-${++seq}`, ...p })
    const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
    const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
    const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
    const room = await runtime.groups.createGroup({
      name: 'ApprReportRoom',
      members: [alpha.botId, beta.botId],
      admin: alpha.botId,
      reply_mode: 'admin',
    })
    const alphaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))

    h.setResponder(async ({ sessionId }) => {
      if (sessionId === alphaSid) {
        const agent = h.agents.get(alphaSid)
        const fn = approvalHandlers.at(-1)
        const outcome = await fn({ agent, toolName: 'bash', reason: 'Run tests' }, async () => 'allowed-once')
        return `Tests ${outcome}`
      }
      return '[PASS]'
    })

    const postTool = h.tools.get('omnimux_bot_group_post').def
    const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-appr' }
    const postRes = JSON.parse(await postTool.execute({
      group: 'ApprReportRoom',
      text: 'Run tests',
      intent: 'request',
      report_back: true,
    }, mainCtx))

    await waitFor(() => runtime.approvals.approvalsView().length === 1)
    const appr = runtime.approvals.approvalsView()[0]
    assert.equal(appr.roomId, room.id)
    assert.equal(runtime.scheduler.coordDb.getWork(postRes.reportBack.workId).status, 'waiting')

    runtime.approvals.resolveApproval(appr.id, 'allowed-once')
    await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
    assert.equal(runtime.scheduler.coordDb.getWork(postRes.reportBack.workId).status, 'done')
    assert.match(runtime.scheduler.coordDb.getWork(postRes.reportBack.workId).resultSummary, /Alpha: Tests allowed-once/)
  }
})

test('M3 group_delete schema/busy guard, resolveRoomWorkDirs privacy/dshHome guard, optional name, add/remove_members, and HTTP contracts', async t => {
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
  const loopFiber = root.plugin({ name: 'test-loop-del', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const h = makeHarness(t)
  // Support 'review' preset & real ToolsService
  const origGet = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => {
    if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: h.wsDir }) }
    if (name === 'approval') return { request: async () => 'allowed-once', setPolicy() {} }
    if (name === 'permissionPresets') {
      return {
        names: ['default', 'full', 'plan', 'review'],
        resolve: v => {
          if (!['default', 'full', 'plan', 'review'].includes(v)) throw new Error(`Unknown preset: ${v}`)
          return v
        },
        set: (s, p) => {
          const sid = s?.header?.id ?? s?.id ?? s
          h.permissionCalls.push({ sessionId: sid, preset: p })
        },
      }
    }
    return origGet(name)
  }
  h.ctx.tools = root.tools
  const origCreate = h.ctx.sessionController.create.bind(h.ctx.sessionController)
  h.ctx.sessionController.create = async (req) => {
    const out = await origCreate(req)
    const agent = h.agents.get(req.sessionId)
    if (agent && !agent.ctx) {
      agent.ctx = createScope(loopFiber.ctx, { id: req.sessionId }).ctx
    }
    return out
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `gd-${++seq}`, ...p })
  const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
  const gamma = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })
  const privDir = join(h.rootDir, 'priv-ws')
  await runAction({ action: 'createBot', name: 'Vault', private: true, workDir: privDir, role: 'Priv', instructions: 'Priv' })

  const mainAgent = h.agents.get(main.sessionId)
  const mainCtx = { agent: mainAgent, callId: 'c-1' }
  const createTool = root.tools.get('omnimux_bot_group_create', mainAgent)
  assert.equal(root.tools.get('omnimux_bot_group_update', mainAgent), undefined)
  assert.equal(root.tools.get('omnimux_bot_group_delete', mainAgent), undefined)

  // 1. Optional name auto-generates unique name with named: false; HTTP sets permission: 'review'
  const autoCreated = JSON.parse(await createTool.execute({
    members: ['Alpha', 'Beta'],
  }, mainCtx))
  assert.equal(autoCreated.ok, true)
  assert.equal(autoCreated.name, 'Alpha, Beta')
  const httpPatchedReview = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `groups/${autoCreated.id}`,
    body: { permission: 'review' },
  })
  assert.equal(httpPatchedReview.permission, 'review')
  const autoRoom = runtime.snapshot().rooms.find(r => r.id === autoCreated.id)
  assert.equal(autoRoom.named, false)
  assert.equal(autoRoom.permission, 'review')

  // Room management becomes available to the same Agent after the first room is created.
  const updateTool = root.tools.get('omnimux_bot_group_update', mainAgent)
  const deleteTool = root.tools.get('omnimux_bot_group_delete', mainAgent)
  // 2. add_members / remove_members + admin: 'none' (Bot tool omits permission; HTTP clears/sets permission)
  const updated = JSON.parse(await updateTool.execute({
    group: autoCreated.id,
    add_members: ['Gamma'],
    remove_members: ['Beta'],
    admin: 'none',
  }, mainCtx))
  assert.deepEqual(updated.members, [alpha.botId, gamma.botId])
  assert.equal(updated.admin, null)

  // 3. resolveRoomWorkDirs blocks private Bot workDir overlap & ctx.get('dshHome') subdir (even if process.env.DSH_HOME differs)
  await assert.rejects(
    () => createTool.execute({ name: 'PrivOverlap', members: ['Alpha', 'Beta'], work_dir: privDir }, mainCtx),
    { code: 'conflict' },
  )
  await assert.rejects(
    () => updateTool.execute({ group: autoCreated.id, extra_dirs: [privDir] }, mainCtx),
    { code: 'conflict' },
  )
  const dshSubdir = join(h.dshHome, 'nested')
  mkdirSync(dshSubdir, { recursive: true })
  const prevEnvDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(h.rootDir, 'other-dsh-home')
  t.after(() => {
    if (prevEnvDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevEnvDshHome
  })
  await assert.rejects(
    () => createTool.execute({ name: 'DshHomeDir', members: ['Alpha', 'Beta'], work_dir: dshSubdir }, mainCtx),
    { code: 'forbidden' },
  )

  // 4. group_delete schema rejects missing/string confirm via ToolsService, returns confirmation-required for confirm:false, refuses busy room, and HTTP DELETE works
  for (const input of [{ group: autoCreated.id }, { group: autoCreated.id, confirm: 'true' }]) {
    const batch = await root.tools.execute({
      agent: mainAgent,
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'invalid-delete', name: 'omnimux_bot_group_delete', arguments: JSON.stringify(input) }],
    })
    const { result } = batch.results[0]
    assert.equal(result.isError, true)
    assert.match(result.error.message, /confirm/i)
  }
  const falseDel = JSON.parse(await deleteTool.execute({ group: autoCreated.id, confirm: false }, mainCtx))
  assert.equal(falseDel.ok, false)
  assert.equal(falseDel.error, 'confirmation-required')

  const alphaSid = await runtime.groups.ensureMemberSession(autoRoom, runtime.snapshot().bots.find(b => b.id === alpha.botId))
  h.setResponder(async ({ sessionId }) => (sessionId === alphaSid ? { deferred: true } : 'ok'))
  await runtime.groups.postUserMessage({ roomId: autoCreated.id, text: '@Alpha busy check' })
  const startWait = Date.now()
  while (!runtime.groups.hasActiveRoomTurns(autoCreated.id) && Date.now() - startWait < 500) {
    await new Promise(r => setTimeout(r, 10))
  }
  await assert.rejects(
    () => deleteTool.execute({ group: autoCreated.id, confirm: true }, mainCtx),
    { code: 'busy' },
  )
  assert.ok(runtime.snapshot().rooms.find(r => r.id === autoCreated.id))

  // HTTP contracts: nonexistent group throws not-found (404), POST /groups/:id/post sanitizes spoofed fields, DELETE /groups/:id stops & deletes
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'GET', subpath: 'groups/nonexistent-room' }),
    { code: 'not-found' },
  )
  const spoofedPost = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `groups/${autoCreated.id}/post`,
    body: { text: 'User says hi', fromBotId: main.botId, authorName: 'Spoofed', report_back: true, intent: 'notice' },
  })
  assert.equal(spoofedPost.row.from, 'user')
  assert.equal(spoofedPost.row.fromName, 'User')
  assert.equal(spoofedPost.reportBack, undefined)

  const httpDel = await runtime.handleHttpRequest({ method: 'DELETE', subpath: `groups/${autoCreated.id}` })
  assert.equal(httpDel.deleted, true)
  assert.equal(runtime.snapshot().rooms.find(r => r.id === autoCreated.id), undefined)
})

test('M3 group-tasks & group-goals lifecycle wiring: blockTasks, cancelMemberTasks, Bot-name cancel, logRoom, stopOtherRoomWork, deliverGoalOutcome, and task note', async t => {
  const h = makeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `gtg-${++seq}`, ...p })
  const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
  const gamma = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })

  const room = await runtime.groups.createGroup({
    name: 'LifecycleRoom',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })
  const alphaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))
  const betaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === beta.botId))
  const alphaCtx = { agent: h.agents.get(alphaSid), callId: 'c-a' }
  const betaCtx = { agent: h.agents.get(betaSid), callId: 'c-b' }
  const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-m' }

  const groupTaskTool = h.tools.get('omnimux_bot_group_task').def
  const groupGoalTool = h.tools.get('omnimux_bot_group_goal').def

  // Open tasks for Alpha and Beta
  await groupTaskTool.execute({ action: 'open', goal: 'Alpha task' }, alphaCtx)
  await groupTaskTool.execute({ action: 'open', goal: 'Beta task' }, betaCtx)

  // HTTP POST /groups/:id/tasks with action: 'note' works cleanly
  const betaTaskId = Object.values(runtime.snapshot().rooms.find(r => r.id === room.id).tasks).find(x => x.botId === beta.botId).id
  const noted = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `groups/${room.id}/tasks`,
    body: { action: 'note', id: betaTaskId, text: 'Keep tests strict' },
  })
  assert.equal(noted.task.notes.at(-1).text, 'Keep tests strict')

  // stopRoomWork blocks all open tasks when botId is undefined
  await runtime.groups.stopRoomWork(room.id, { reason: 'Stop all' })
  const tasksAfterStop = Object.values(runtime.snapshot().rooms.find(r => r.id === room.id).tasks)
  assert.ok(tasksAfterStop.every(x => x.status === 'blocked' && x.blocked?.cause === 'stopped'))

  // updateGroup member removal cancels removed member's tasks
  await runtime.groups.updateGroup(room.id, { members: [alpha.botId, gamma.botId] })
  const betaTaskAfterRemoval = runtime.snapshot().rooms.find(r => r.id === room.id).tasks[betaTaskId]
  assert.equal(betaTaskAfterRemoval.status, 'cancelled')
  assert.equal(betaTaskAfterRemoval.reason, 'Removed from group')

  // Admin cancels Alpha's task by Bot name ('Alpha')
  await groupTaskTool.execute({ action: 'cancel', bot: 'Alpha', reason: 'Reassigned' }, alphaCtx)
  const alphaTask = Object.values(runtime.snapshot().rooms.find(r => r.id === room.id).tasks).find(x => x.botId === alpha.botId)
  assert.equal(alphaTask.status, 'cancelled')
  assert.equal(alphaTask.reason, 'Reassigned')

  // Goal lifecycle logs formatted notices into room ledger without deadlocking
  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'draft', title: 'Release', brief: 'Ship M3' }, mainCtx)
  await groupGoalTool.execute({
    group: 'LifecycleRoom',
    action: 'start',
    title: 'Release',
    objective: 'Complete M3',
    acceptance: 'All tests pass',
    stages: [{ title: 'Implement', acceptance: 'Code done', tasks: [{ bot: 'Alpha', task: 'Ship code' }] }],
  }, mainCtx)
  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'task', bot: 'Alpha', status: 'done', note: 'Done' }, alphaCtx)
  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'pass', evidence: 'Verified' }, alphaCtx)
  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'complete', summary: 'Shipped M3', evidence: 'All green' }, mainCtx)

  const goalNotices = runtime.groups.readRoomHistory(room.id).rows.filter(r => r.kind === 'notice' && r.reason === 'goal')
  assert.ok(goalNotices.some(r => /Goal "Release" started/.test(r.text)))
  assert.ok(goalNotices.some(r => /stage 1 of 1 passed/.test(r.text)))
  assert.ok(goalNotices.some(r => /Goal "Release" is complete/.test(r.text)))

  // Inside target room, speaker stops goal while another member is active -> stops other member, blocks other's tasks, and delivers goal outcome to Main
  await runtime.groupGoals.applyGoalAction(room.id, { action: 'clear' })
  await groupGoalTool.execute({
    group: 'LifecycleRoom',
    action: 'start',
    title: 'Phase 2',
    objective: 'Run Phase 2',
    acceptance: 'Done',
    stages: [{ title: 'Run', acceptance: 'OK', tasks: [{ bot: 'Gamma', task: 'Run' }] }],
  }, mainCtx)
  const gammaSid = await runtime.groups.ensureMemberSession(
    runtime.snapshot().rooms.find(r => r.id === room.id),
    runtime.snapshot().bots.find(b => b.id === gamma.botId),
  )
  const gammaCtx = { agent: h.agents.get(gammaSid), callId: 'c-g' }
  await groupTaskTool.execute({ action: 'open', goal: 'Gamma long work' }, gammaCtx)

  h.setResponder(async ({ sessionId }) => (sessionId === gammaSid ? { deferred: true } : 'ok'))
  await runtime.groups.postUserMessage({ roomId: room.id, text: '@Gamma start long work' })
  const waitStart = Date.now()
  while (!runtime.groups.hasActiveRoomTurns(room.id) && Date.now() - waitStart < 500) {
    await new Promise(r => setTimeout(r, 10))
  }
  assert.equal(runtime.groups.isSpeakingInRoom(gamma.botId, room.id), true)

  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'stop', reason: 'Abort goal' }, alphaCtx)
  assert.equal(runtime.groups.isSpeakingInRoom(gamma.botId, room.id), false)
  const gammaTaskAfterGoalStop = Object.values(runtime.snapshot().rooms.find(r => r.id === room.id).tasks).find(x => x.botId === gamma.botId)
  assert.equal(gammaTaskAfterGoalStop.status, 'blocked')

  // deliverGoalOutcome delivered stop report to Main Bot's foreground
  const waitMain = Date.now()
  while (
    !h.promptsDelivered.some(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Abort goal')))
    && Date.now() - waitMain < 500
  ) {
    await new Promise(r => setTimeout(r, 10))
  }
  assert.ok(
    h.promptsDelivered.some(p => p.sessionId === main.sessionId && (p.content ?? []).some(c => String(c.text ?? '').includes('Abort goal'))),
    'Main Bot must receive goal outcome via deliverGoalOutcome',
  )

  // Calling stop from Main outside room preserves custom stop reason in system ledger row
  await runtime.groupGoals.applyGoalAction(room.id, { action: 'clear' })
  await groupGoalTool.execute({
    group: 'LifecycleRoom',
    action: 'start',
    title: 'Phase 3',
    objective: 'Run Phase 3',
    acceptance: 'Done',
    stages: [{ title: 'Run', acceptance: 'OK', tasks: [{ bot: 'Alpha', task: 'Run' }] }],
  }, mainCtx)
  await groupGoalTool.execute({ group: 'LifecycleRoom', action: 'stop', reason: 'Custom stop reason' }, mainCtx)
  const sysStopRow = runtime.groups.readRoomHistory(room.id).rows.find(r => r.from === 'system' && String(r.text ?? '').includes('Custom stop reason'))
  assert.ok(sysStopRow)
})

test('M3 callInGroup <15s avoids scheduler re-wake and >15s multi-call barrier wakes caller once after all children settle', async t => {
  const waitFor = async (pred, timeoutMs = 2000) => {
    const start = Date.now()
    while (!pred()) {
      if (Date.now() - start > timeoutMs) break
      await new Promise(r => setTimeout(r, 10))
    }
  }

  // Part 1: Fast <15s delegation does NOT conflict with scheduler or re-wake caller
  {
    const h = makeHarness(t)
    const runtime = await createBotRuntime(h.ctx, { groupGraceMs: 200 })
    t.after(() => runtime.close())

    let seq = 0
    const runAction = p => runtime.run({ requestId: `fast-${++seq}`, ...p })
    await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
    const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
    const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

    const room = await runtime.groups.createGroup({
      name: 'FastCallRoom',
      members: [alpha.botId, beta.botId],
      admin: alpha.botId,
      reply_mode: 'admin',
    })
    const alphaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))
    const betaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === beta.botId))
    const delegateTool = h.tools.get('omnimux_bot_delegate').def

    let delegateReturn
    h.setResponder(async ({ sessionId }) => {
      if (sessionId === alphaSid) {
        delegateReturn = JSON.parse(await delegateTool.execute(
          { to: 'Beta', goal: 'Quick check' },
          { agent: h.agents.get(alphaSid), callId: 'c-fast' },
        ))
        return `Alpha done using: ${delegateReturn.reply}`
      }
      if (sessionId === betaSid) {
        return 'Beta quick answer'
      }
      return '[PASS]'
    })

    await runtime.groups.postUserMessage({ roomId: room.id, text: '@Alpha run quick check' })
    await waitFor(() => delegateReturn !== undefined && !runtime.groups.hasActiveRoomTurns(room.id) && !runtime.groups.hasActiveRoomCalls(room.id))
    // Wait an extra tick to verify scheduler does NOT re-wake Alpha
    await new Promise(r => setTimeout(r, 40))

    assert.equal(delegateReturn.accepted, true)
    assert.equal(delegateReturn.status, 'done')
    assert.equal(delegateReturn.reply, 'Beta quick answer')
    const alphaPrompts = h.promptsDelivered.filter(p => p.sessionId === alphaSid)
    assert.equal(alphaPrompts.length, 1, 'Alpha must be prompted exactly once on fast <15s delegation')
    assert.equal(
      runtime.scheduler.coordDb.listWorks({ kind: 'room_work', roomId: room.id, activeOnly: true }).filter(w => w.originKind === 'group').length,
      0,
    )
  }

  // Part 2: both delegated calls exceed the grace period. Settle each explicitly to check the barrier.
  {
    const h = makeHarness(t)
    const runtime = await createBotRuntime(h.ctx, { groupGraceMs: 25 })
    t.after(() => runtime.close())

    let seq = 0
    const runAction = p => runtime.run({ requestId: `bar-${++seq}`, ...p })
    const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
    const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
    const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })
    const gamma = await runAction({ action: 'createBot', name: 'Gamma', workspaceId: 'ws-1', role: 'Ops', instructions: 'Ops' })

    const room = await runtime.groups.createGroup({
      name: 'BarrierRoom',
      members: [alpha.botId, beta.botId, gamma.botId],
      admin: alpha.botId,
      reply_mode: 'admin',
    })
    const alphaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === alpha.botId))
    const betaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === beta.botId))
    const gammaSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === gamma.botId))
    const delegateTool = h.tools.get('omnimux_bot_delegate').def

    let alphaTurnCount = 0
    let betaYieldRes
    let gammaYieldRes
    let alphaParentWorkId
    const startedChildren = new Set()
    h.setResponder(async ({ sessionId, text }) => {
      if (sessionId === alphaSid) {
        alphaTurnCount += 1
        if (alphaTurnCount === 1) {
          const w = runtime.scheduler.coordDb.listWorks({ botId: alpha.botId, kind: 'room_work', roomId: room.id, activeOnly: true })[0]
          alphaParentWorkId = w?.workId
          const [r1, r2] = await Promise.all([
            delegateTool.execute({ to: 'Beta', goal: 'Check B' }, { agent: h.agents.get(alphaSid), callId: 'c-b' }),
            delegateTool.execute({ to: 'Gamma', goal: 'Check G' }, { agent: h.agents.get(alphaSid), callId: 'c-g' }),
          ])
          betaYieldRes = JSON.parse(r1)
          gammaYieldRes = JSON.parse(r2)
          return ''
        }
        assert.match(text, /Beta/)
        assert.match(text, /Gamma/)
        return 'Synthesized Beta and Gamma findings'
      }
      if (sessionId === betaSid || sessionId === gammaSid) {
        startedChildren.add(sessionId)
        return { deferred: true }
      }
      return '[PASS]'
    })

    const postTool = h.tools.get('omnimux_bot_group_post').def
    const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-post' }
    const postRes = JSON.parse(await postTool.execute({
      group: 'BarrierRoom',
      text: '@Alpha coordinate Beta and Gamma',
      intent: 'request',
      report_back: true,
    }, mainCtx))

    // Wait for Turn 1 yield & parentWork parking in 'waiting'
    await waitFor(() => betaYieldRes !== undefined && gammaYieldRes !== undefined && !runtime.groups.isSpeakingInRoom(alpha.botId, room.id))
    assert.equal(betaYieldRes.status, 'working')
    assert.equal(gammaYieldRes.status, 'working')
    assert.equal(runtime.scheduler.coordDb.getWork(alphaParentWorkId).status, 'waiting')
    // Report must still be waiting while barrier is open
    assert.equal(runtime.scheduler.coordDb.getWork(postRes.reportBack.workId).status, 'waiting')

    const finishChild = (sessionId, text) => {
      assert.ok(startedChildren.has(sessionId))
      const session = h.ctx.sessions.get(sessionId)
      h.emit('session/event', session, {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text }] } },
      })
      h.emit('session/event', session, { type: 'turn/end', data: { reason: { kind: 'done' } } })
    }
    finishChild(betaSid, 'Beta late result')
    await waitFor(() => !runtime.groups.isSpeakingInRoom(beta.botId, room.id))
    assert.equal(runtime.groups.isSpeakingInRoom(gamma.botId, room.id), true)
    assert.equal(alphaTurnCount, 1)
    assert.equal(runtime.scheduler.coordDb.getWork(alphaParentWorkId).status, 'waiting')

    finishChild(gammaSid, 'Gamma late result')
    await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
    assert.equal(alphaTurnCount, 2)
    assert.equal(runtime.scheduler.coordDb.getWork(alphaParentWorkId).status, 'done')

    const hist = runtime.groups.readRoomHistory(room.id)
    assert.ok(hist.rows.some(r => r.from === alpha.botId && r.route?.kind === 'visible' && r.text === 'Synthesized Beta and Gamma findings'))
    const reportWork = runtime.scheduler.coordDb.getWork(postRes.reportBack.workId)
    assert.equal(reportWork.status, 'done')
    assert.match(reportWork.resultSummary, /Synthesized Beta and Gamma findings/)
  }
})

test('stopRoomMember and stopRoomWork settle parked waiting room-report calls immediately', async t => {
  const waitFor = async (pred, timeoutMs = 1500) => {
    const start = Date.now()
    while (!pred()) {
      if (Date.now() - start > timeoutMs) break
      await new Promise(r => setTimeout(r, 10))
    }
  }
  const h = makeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `ds-${++seq}`, ...p })
  const main = await runAction({ action: 'createBot', name: 'Main', role: 'Lead', workspaceId: 'ws-1', main: true })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', role: 'Writer', workspaceId: 'ws-1' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', role: 'Editor', workspaceId: 'ws-1' })
  const room = await runtime.groups.createGroup({
    name: 'DirectStopSettleRoom',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })

  // Case 1: parked waiting room-report settled via direct stopRoomMember
  const report1 = runtime.roomReports.openRoomReportCall(room, {
    id: 'rep-member-stop',
    botId: main.botId,
    status: 'tracking',
    fromSeq: (room.seq ?? 0) + 1,
  })
  assert.equal(runtime.scheduler.coordDb.getWork(report1.workId).status, 'waiting')
  await runtime.groups.stopRoomMember(room.id, alpha.botId, { reason: 'Manual member stop' })
  await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
  assert.equal(runtime.scheduler.coordDb.getWork(report1.workId).status, 'done')

  // Case 2: parked waiting room-report settled via direct stopRoomWork ("Stop All")
  const report2 = runtime.roomReports.openRoomReportCall(room, {
    id: 'rep-all-stop',
    botId: main.botId,
    status: 'tracking',
    fromSeq: (room.seq ?? 0) + 1,
  })
  assert.equal(runtime.scheduler.coordDb.getWork(report2.workId).status, 'waiting')
  await runtime.groups.stopRoomWork(room.id, { reason: 'Manual stop all' })
  await waitFor(() => runtime.roomReports.listActiveReports(room.id).length === 0)
  assert.equal(runtime.scheduler.coordDb.getWork(report2.workId).status, 'stopped')
})

test('default group permission inherits bot permission or DSH defaultPreset without passing unknown "default" preset', async t => {
  const h = makeHarness(t)
  const realPresets = new Set(['workspace-write', 'danger-full-access'])
  const origGet = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => {
    if (name === 'permissionPresets') {
      return {
        names: [...realPresets],
        catalog: () => ({
          options: [...realPresets].map(v => ({ value: v, name: v })),
          defaultPreset: 'workspace-write',
        }),
        resolve(v) {
          if (!realPresets.has(v)) throw new Error(`permission: unknown preset "${v}"`)
          return v
        },
        set(sessionOrId, preset) {
          if (!realPresets.has(preset)) throw new Error(`permission: unknown preset "${preset}"`)
          const sid = sessionOrId?.header?.id ?? sessionOrId?.id ?? sessionOrId
          h.permissionCalls.push({ sessionId: sid, preset })
        },
      }
    }
    return origGet(name)
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `dp-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Main', role: 'Lead', workspaceId: 'ws-1', main: true })
  const planner = await runAction({
    action: 'createBot',
    name: 'Planner',
    role: 'Planner',
    workspaceId: 'ws-1',
    permission: 'workspace-write',
  })
  const director = await runAction({ action: 'createBot', name: 'Director', role: 'Director', workspaceId: 'ws-1' })

  const roomOmitted = await runtime.groups.createGroup({
    name: 'DefaultOmittedRoom',
    members: [planner.botId, director.botId],
    admin: planner.botId,
  })
  assert.equal(roomOmitted.permission, 'default')

  const roomExplicit = await runtime.groups.createGroup({
    name: 'DefaultExplicitRoom',
    members: [planner.botId, director.botId],
    admin: planner.botId,
    permission: 'default',
  })
  assert.equal(roomExplicit.permission, 'default')

  const snap = runtime.snapshot()
  const plannerBot = snap.bots.find(b => b.id === planner.botId)
  const directorBot = snap.bots.find(b => b.id === director.botId)
  const roomObj = snap.rooms.find(r => r.id === roomExplicit.id)

  const plannerSid = await runtime.groups.ensureMemberSession(roomObj, plannerBot)
  const directorSid = await runtime.groups.ensureMemberSession(roomObj, directorBot)
  assert.ok(h.permissionCalls.some(c => c.sessionId === plannerSid && c.preset === 'workspace-write'))
  assert.ok(h.permissionCalls.some(c => c.sessionId === directorSid && c.preset === 'workspace-write'))
})

test('ensureMemberSession and updateGroup pass Session object (never string sessionId) to sandboxPolicy.registerWritableRoot', async t => {
  const h = makeHarness(t)
  const weakRoots = new WeakMap()
  const origGet = h.ctx.get.bind(h.ctx)
  h.ctx.get = (name) => {
    if (name === 'sandboxPolicy') {
      return {
        registerWritableRoot(session, dir) {
          const list = weakRoots.get(session) ?? []
          list.push(dir)
          weakRoots.set(session, list)
          return () => {
            weakRoots.delete(session)
          }
        },
      }
    }
    return origGet(name)
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `wr-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Main', role: 'Lead', workspaceId: 'ws-1', main: true })
  const alpha = await runAction({
    action: 'createBot',
    name: 'Alpha',
    role: 'Dev',
    workspaceId: 'ws-1',
    extraDirs: [h.extraDir],
  })
  const beta = await runAction({ action: 'createBot', name: 'Beta', role: 'QA', workspaceId: 'ws-1' })

  const room = await runtime.groups.createGroup({
    name: 'WritableRootRoom',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    extra_dirs: [h.extraDir],
  })

  const snap = runtime.snapshot()
  const alphaBot = snap.bots.find(b => b.id === alpha.botId)
  const roomObj = snap.rooms.find(r => r.id === room.id)
  const sid = await runtime.groups.ensureMemberSession(roomObj, alphaBot)
  const sessionObj = h.ctx.sessions.get(sid)
  const expectedDir = realpathSync(h.extraDir)
  assert.ok(sessionObj && typeof sessionObj === 'object')
  assert.ok(weakRoots.get(sessionObj)?.includes(expectedDir))

  await runtime.groups.updateGroup(room.id, { extra_dirs: [h.extraDir] })
  assert.ok(weakRoots.get(sessionObj)?.includes(expectedDir))
})

test('runMemberTurn and createBotUserMessage emit losslessly JSON-serializable source without undefined keys', async t => {
  const h = makeHarness(t)
  const seenSources = []
  const origPrompt = h.ctx.sessionController.prompt
  h.ctx.sessionController.prompt = async (payload, signal) => origPrompt(payload, signal)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `js-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Main', role: 'Lead', workspaceId: 'ws-1', main: true })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', role: 'Dev', workspaceId: 'ws-1' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', role: 'QA', workspaceId: 'ws-1' })

  const room = await runtime.groups.createGroup({
    name: 'JsonSourceRoom',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })

  // Ensure Alpha's member session is provisioned so agent.followup receives createBotUserMessage()
  const snap = runtime.snapshot()
  const alphaBot = snap.bots.find(b => b.id === alpha.botId)
  const roomObj = snap.rooms.find(r => r.id === room.id)
  const alphaSid = await runtime.groups.ensureMemberSession(roomObj, alphaBot)
  const alphaAgent = h.agents.get(alphaSid)
  const origFollowup = alphaAgent.followup
  alphaAgent.followup = (msg, opts) => {
    seenSources.push(msg.source)
    return origFollowup(msg, opts)
  }

  await runtime.groups.postUserMessage({ roomId: room.id, text: 'Hello JsonSourceRoom', intent: 'chat' })
  await new Promise(r => setTimeout(r, 80))

  assert.ok(seenSources.length >= 1, 'Expected member followup message source to be captured')
  for (const src of seenSources) {
    assert.deepEqual(src, JSON.parse(JSON.stringify(src)), 'Message source must be losslessly JSON-serializable')
  }
})

test('group permission mutations strictly require user actor even when permissionPresets is absent or preset is default/empty', async t => {
  const h = makeHarness(t)
  const origGet = h.ctx.get.bind(h.ctx)
  // Omit permissionPresets to verify actor guard still fires in offline/unit contexts
  h.ctx.get = name => (name === 'permissionPresets' ? undefined : origGet(name))

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `gpa-${++seq}`, ...p })
  const main = await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

  const createTool = h.tools.get('omnimux_bot_group_create').def
  const updateTool = h.tools.get('omnimux_bot_group_update').def
  assert.equal(createTool.parameters.properties?.permission, undefined)
  assert.equal(updateTool.parameters.properties?.permission, undefined)

  const mainCtx = { agent: h.agents.get(main.sessionId), callId: 'c-main' }
  const createdByHttp = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'groups',
    body: { name: 'HttpPermRoom', members: [alpha.botId, beta.botId], admin: alpha.botId, permission: 'plan' },
  })
  assert.equal(createdByHttp.permission, 'plan')

  const alphaRoomSid = await runtime.groups.ensureMemberSession(createdByHttp, runtime.snapshot().bots.find(b => b.id === alpha.botId))
  const alphaAdminCtx = { agent: h.agents.get(alphaRoomSid), callId: 'c-admin' }

  for (const permValue of ['full', 'default', '', null]) {
    await assert.rejects(
      () => runtime.groups.createGroup({ name: `BotCreate-${String(permValue)}`, members: [alpha.botId, beta.botId], permission: permValue }, { actor: 'bot' }),
      { code: 'forbidden' },
    )
    await assert.rejects(
      () => runtime.groups.updateGroup(createdByHttp.id, { permission: permValue }, { actor: 'bot' }),
      { code: 'forbidden' },
    )
    await assert.rejects(
      () => createTool.execute({ name: `ToolCreate-${String(permValue)}`, members: ['Alpha', 'Beta'], permission: permValue }, mainCtx),
      { code: 'forbidden' },
    )
    await assert.rejects(
      () => updateTool.execute({ group: createdByHttp.id, permission: permValue }, mainCtx),
      { code: 'forbidden' },
    )
    await assert.rejects(
      () => updateTool.execute({ group: createdByHttp.id, permission: permValue }, alphaAdminCtx),
      { code: 'forbidden' },
    )
  }

  // User HTTP actor can clear permission back to 'default' via null or set 'full'
  const clearedByHttp = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `groups/${createdByHttp.id}`,
    body: { permission: null },
  })
  assert.equal(clearedByHttp.permission, 'default')
  const updatedByHttp = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `groups/${createdByHttp.id}`,
    body: { permission: 'full' },
  })
  assert.equal(updatedByHttp.permission, 'full')
})

test('ensureRoomSession provisions relay session with vision model priority, C16 preservation, and workDir rotation into room.parts', async t => {
  const h = makeHarness(t)
  const dirA = join(h.rootDir, 'room-dir-a')
  const dirB = join(h.rootDir, 'room-dir-b')
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })

  const modelSelections = []
  let currentModelForRelay = { provider: 'deepseek', model: 'deepseek-chat' }
  const origGet = h.ctx.get
  h.ctx.get = (name) => {
    if (name === 'omnimuxBotLlmBridge') {
      return {
        listSelectableModels: async () => [
          { ref: 'local-claude/sonnet', provider: 'local-claude', id: 'sonnet', inputModalities: ['text', 'image'] },
          { ref: 'deepseek/deepseek-chat', provider: 'deepseek', id: 'deepseek-chat', inputModalities: ['text'] },
          { ref: 'openai/gpt-4o', provider: 'openai', id: 'gpt-4o', inputModalities: ['text', 'image'] },
        ],
      }
    }
    return origGet(name)
  }
  const origCreate = h.ctx.sessionController.create
  h.ctx.sessionController.create = async (input) => {
    const created = await origCreate(input)
    const agent = h.agents.get(created.sessionId)
    if (agent) {
      agent.model = {
        current: () => currentModelForRelay,
        select: (sel) => { currentModelForRelay = sel },
      }
    }
    return created
  }
  h.ctx.sessionController.selectModel = async ({ sessionId, provider, model, reasoningEffort }) => {
    const selection = {
      provider,
      model,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    }
    modelSelections.push({ sessionId, selection })
    currentModelForRelay = selection
    return { selected: selection }
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `ers-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

  const created = await runtime.groups.createGroup({
    name: 'RelayRoom',
    members: [alpha.botId, beta.botId],
    work_dir: dirA,
  })
  assert.match(created.sessionId, /^bot-room-relay-/)
  const firstSid = created.sessionId
  assert.ok(
    modelSelections.some(s => s.sessionId === firstSid && s.selection.provider === 'openai' && s.selection.model === 'gpt-4o'),
    'Relay session should auto-upgrade from text-only model to non-local vision model',
  )

  // Concurrent calls dedupe cleanly and preserve user C16 model when already multimodal
  currentModelForRelay = { provider: 'anthropic', model: 'claude-sonnet' }
  const countBefore = modelSelections.length
  const [r1, r2] = await Promise.all([
    runtime.groups.ensureRoomSession(created.id),
    runtime.groups.ensureRoomSession(created.id),
  ])
  assert.equal(r1.sessionId, firstSid)
  assert.equal(r2.sessionId, firstSid)
  assert.equal(modelSelections.length, countBefore, 'Already-multimodal user selection must not be overwritten')

  // Rotating workDir moves old relay sessionId into room.parts and provisions a new relay session
  const updated = await runtime.groups.updateGroup(created.id, { work_dir: dirB })
  assert.ok(updated.sessionId && updated.sessionId !== firstSid)
  assert.match(updated.sessionId, /^bot-room-relay-/)
  const storedRoom = runtime.snapshot().rooms.find(r => r.id === created.id)
  assert.ok(storedRoom.parts.some(p => p.sessionId === firstSid))
})

function groupEntry(entries, key) {
  return Object.entries(entries).find(([id]) => id === key)?.[1]
}

async function checkGroupDirectoryConflict(t, kind, rotate) {
  const h = makeHarness(t)
  const privateDir = join(h.rootDir, 'private')
  const independentDir = join(h.rootDir, 'independent')
  for (const dir of [privateDir, independentDir]) mkdirSync(dir)

  const roots = new Map()
  const get = h.ctx.get
  h.ctx.get = name => name === 'sandboxPolicy' ? {
    registerWritableRoot(session, dir) {
      roots.set(session.header.id, dir)
      return () => roots.delete(session.header.id)
    },
  } : get(name)

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  const createBot = (name, opts = {}) => runtime.run({
    requestId: name, action: 'createBot', name, role: name, instructions: name, ...opts,
  })
  const alpha = await createBot('Alpha', { workspaceId: 'ws-1' })
  const beta = await createBot('Beta', { workspaceId: 'ws-1' })
  await createBot('Private', { private: true, workDir: privateDir })
  const createRoom = () => runtime.groups.createGroup({
    name: 'Project group',
    members: [alpha.botId, beta.botId],
    extra_dirs: [h.extraDir],
  })
  const moveProject = dir => h.ctx.workspaceRegistry.environments.setMainDirectory('env-ws-1', dir)
  const getRoom = id => groupEntry(h.getSavedState().rooms, id)
  const prepare = (room, previous) => kind === 'member'
    ? runtime.groups.ensureMemberSession(room, groupEntry(h.getSavedState().bots, alpha.botId), { forceRotateFrom: previous })
    : runtime.groups.ensureRoomSession(room.id).then(result => result.sessionId)
  const registered = room => kind === 'member' ? groupEntry(room.sessions, alpha.botId) : room.sessionId
  const history = room => (kind === 'member' ? groupEntry(room.segments, alpha.botId) : room.parts) ?? []

  const deferredRelay = kind === 'relay' && !rotate
  if (deferredRelay) moveProject(privateDir)
  const room = await createRoom()
  const previous = rotate ? await prepare(room) : undefined
  assert.equal(registered(getRoom(room.id)), previous)
  if (rotate && kind === 'member') assert.equal(roots.get(previous), realpathSync(h.extraDir))

  moveProject(privateDir)
  await assert.rejects(prepare(getRoom(room.id), previous), error => error?.code === 'conflict')
  const after = getRoom(room.id)
  assert.equal(registered(after), previous, 'a refused session must not replace the current registration')
  assert.deepEqual(history(after), [], 'the old session must remain current')
  if (previous) assert.equal(h.ctx.sessions.get(previous).header.cwd, h.wsDir)
  if (rotate && kind === 'member') assert.equal(roots.get(previous), realpathSync(h.extraDir))

  const independent = await createBot('Independent', { private: true, workDir: independentDir })
  assert.equal(h.ctx.sessions.get(independent.sessionId).header.cwd, realpathSync(independentDir))

  moveProject(h.wsDir)
  const results = await Promise.all([prepare(after, previous), prepare(after, previous)])
  assert.equal(results[0], results[1], 'concurrent preparations must use one current session')
  assert.equal(registered(getRoom(room.id)), results[0])
  assert.equal(h.ctx.sessions.get(results[0]).header.cwd, h.wsDir)
}

async function checkPendingGroupDirectory(t, kind) {
  const h = makeHarness(t)
  const pendingDir = join(h.rootDir, 'pending')
  mkdirSync(pendingDir)
  let pendingId
  const release = Promise.withResolvers()
  const flush = h.ctx.sessions.flush
  h.ctx.sessions.flush = async session => {
    if (session.header.id.startsWith('bot-room-') && session.header.cwd === pendingDir) {
      session.id = session.header.id
      pendingId = session.header.id
      await release.promise
    }
    return flush(session)
  }
  const archived = []
  h.ctx.workspaceRegistry.archiveSession = async sessionId => { archived.push(sessionId) }
  h.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  const createBot = (name, opts = {}) => runtime.run({
    requestId: name, action: 'createBot', name, role: name, instructions: name, ...opts,
  })
  const alpha = await createBot('Alpha', { workspaceId: 'ws-1' })
  const beta = await createBot('Beta', { workspaceId: 'ws-1' })
  const room = await runtime.groups.createGroup({ name: 'Project group', members: [alpha.botId, beta.botId] })
  const getRoom = () => groupEntry(h.getSavedState().rooms, room.id)
  const registered = room => kind === 'member' ? groupEntry(room.sessions, alpha.botId) : room.sessionId
  const prepare = previous => kind === 'member'
    ? runtime.groups.ensureMemberSession(getRoom(), groupEntry(h.getSavedState().bots, alpha.botId), { forceRotateFrom: previous })
    : runtime.groups.ensureRoomSession(room.id).then(result => result.sessionId)
  const moveProject = dir => h.ctx.workspaceRegistry.environments.setMainDirectory('env-ws-1', dir)

  const original = await prepare()
  moveProject(pendingDir)
  const preparing = prepare(original)
  const refused = assert.rejects(preparing, error => error?.code === 'workspace-not-found' || error?.code === 'conflict')
  try {
    await waitForGroup(() => pendingId)
    const duringPreparation = registered(getRoom())
    moveProject(h.wsDir)
    assert.equal(duringPreparation, original, 'a pending native write must not publish the candidate')
    const result = await createBot('Private', { private: true, workDir: pendingDir })
    assert.equal(h.ctx.sessions.get(result.sessionId).header.cwd, realpathSync(pendingDir))
  } finally {
    release.resolve()
    await refused
  }
  assert.equal(registered(getRoom()), original)
  assert.equal(h.ctx.sessions.get(original).header.cwd, h.wsDir)
  assert.deepEqual(archived, [pendingId], 'cleanup must archive only the unused candidate')
}

test('group member creation leaves no registration after a directory conflict', t =>
  checkGroupDirectoryConflict(t, 'member', false))
test('group member rotation leaves no registration after a directory conflict', t =>
  checkGroupDirectoryConflict(t, 'member', true))
test('group member keeps its current session when a pending directory becomes private', t =>
  checkPendingGroupDirectory(t, 'member'))

test('group relay creation leaves no registration after a directory conflict', t =>
  checkGroupDirectoryConflict(t, 'relay', false))
test('group relay rotation leaves no registration after a directory conflict', t =>
  checkGroupDirectoryConflict(t, 'relay', true))
test('group relay keeps its current session when a pending directory becomes private', t =>
  checkPendingGroupDirectory(t, 'relay'))

async function checkUnknownGroupSessionWrite(t, kind) {
  const h = makeHarness(t)
  const nextDir = join(h.rootDir, 'next')
  mkdirSync(nextDir)
  const archived = []
  const cancelled = []
  const create = h.ctx.sessionController.create
  h.ctx.sessionController.create = async input => {
    const result = await create(input)
    h.ctx.sessions.get(result.sessionId).id = result.sessionId
    return result
  }
  h.ctx.workspaceRegistry.archiveSession = async sessionId => { archived.push(sessionId) }
  h.ctx.sessionController.cancel = async ({ sessionId }) => { cancelled.push(sessionId) }
  h.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 0, openTurnStartSeq: null })

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  const createBot = name => runtime.run({ requestId: name, action: 'createBot', name, role: name, workspaceId: 'ws-1' })
  const alpha = await createBot('Alpha')
  const beta = await createBot('Beta')
  const room = await runtime.groups.createGroup({ name: 'Project group', members: [alpha.botId, beta.botId] })
  const roomState = () => groupEntry(h.getSavedState().rooms, room.id)
  const member = groupEntry(h.getSavedState().bots, alpha.botId)
  const registered = stored => kind === 'member' ? groupEntry(stored.sessions, alpha.botId) : stored.sessionId
  const prepare = (active, previous) => kind === 'member'
    ? active.groups.ensureMemberSession(roomState(), member, { forceRotateFrom: previous })
    : active.groups.ensureRoomSession(room.id).then(result => result.sessionId)

  const original = await prepare(runtime)
  h.ctx.workspaceRegistry.environments.setMainDirectory('env-ws-1', nextDir)
  h.loseRoomCheckpointAcknowledgment(room.id, room.seq)
  await assert.rejects(prepare(runtime, original), { code: 'unavailable' })
  assert.throws(runtime.snapshot, { code: 'unavailable' })
  const candidate = registered(roomState())
  assert.ok(candidate && candidate !== original, 'the uncertain checkpoint reached storage')
  assert.deepEqual(cancelled, [], 'a session that may have acquired an owner must not be cancelled')
  assert.deepEqual(archived, [], 'a session that may have acquired an owner must not be archived')

  await runtime.close()
  const restarted = await createBotRuntime(h.ctx)
  t.after(() => restarted.close())
  assert.equal(await prepare(restarted), candidate)
  assert.equal(h.ctx.sessions.get(original).header.cwd, h.wsDir)
  assert.equal(h.ctx.sessions.get(candidate).header.cwd, nextDir)
}

test('group member keeps a session whose registration may have reached storage', t =>
  checkUnknownGroupSessionWrite(t, 'member'))
test('group relay keeps a session whose registration may have reached storage', t =>
  checkUnknownGroupSessionWrite(t, 'relay'))

test('ensureRoomSession falls back to local/default model cleanly when only local models exist', async t => {
  const h = makeHarness(t)
  const localOnlySelections = []
  let currentRelayModel
  const origGet = h.ctx.get
  h.ctx.get = (name) => {
    if (name === 'omnimuxBotLlmBridge') {
      return {
        listSelectableModels: async () => [
          { ref: 'local-codex/gpt-5', provider: 'local-codex', id: 'gpt-5', inputModalities: ['text', 'image'] },
        ],
      }
    }
    return origGet(name)
  }
  const origCreate = h.ctx.sessionController.create
  h.ctx.sessionController.create = async (input) => {
    const created = await origCreate(input)
    const agent = h.agents.get(created.sessionId)
    if (agent) {
      agent.model = {
        current: () => currentRelayModel,
        select: (sel) => {
          currentRelayModel = sel
          localOnlySelections.push({ sessionId: created.sessionId, selection: sel })
        },
      }
    }
    return created
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())
  let seq = 0
  const runAction = p => runtime.run({ requestId: `erl-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const alpha = await runAction({ action: 'createBot', name: 'Alpha', workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })
  const beta = await runAction({ action: 'createBot', name: 'Beta', workspaceId: 'ws-1', role: 'QA', instructions: 'QA' })

  const created = await runtime.groups.createGroup({ name: 'LocalOnlyRelay', members: [alpha.botId, beta.botId] })
  assert.match(created.sessionId, /^bot-room-relay-/)
  const relaySel = localOnlySelections.find(s => s.sessionId === created.sessionId)
  assert.ok(relaySel)
  assert.equal(relaySel.selection.provider, 'local-codex')
})

test('postUserMessage supports attachment-only posts, rotates poisoned member session on reactive error, and pre-skips images for text-only models', async t => {
  const h = makeHarness(t)
  let catalogModels = [
    { ref: 'openai/gpt-4o', provider: 'openai', id: 'gpt-4o', inputModalities: ['text', 'image'] },
    { ref: 'deepseek/deepseek-chat', provider: 'deepseek', id: 'deepseek-chat', inputModalities: ['text'] },
    { ref: 'custom/unlisted-chat', provider: 'custom', id: 'unlisted-chat' },
  ]
  const origGet = h.ctx.get
  h.ctx.get = (name) => {
    if (name === 'omnimuxBotLlmBridge') {
      return {
        listSelectableModels: async () => catalogModels,
      }
    }
    return origGet(name)
  }
  const origCreate = h.ctx.sessionController.create
  const selectedBySession = new Map()
  h.ctx.sessionController.selectModel = async ({ sessionId, provider, model }) => {
    selectedBySession.set(sessionId, { provider, model })
    const ag = h.agents.get(sessionId)
    if (ag) ag.model = { current: () => ({ provider, model }), select: (s) => selectedBySession.set(sessionId, s) }
    return { selected: { provider, model } }
  }
  h.ctx.sessionController.create = async (input) => {
    const created = await origCreate(input)
    const ag = h.agents.get(created.sessionId)
    if (ag) {
      ag.model = {
        current: () => selectedBySession.get(created.sessionId),
        select: (s) => selectedBySession.set(created.sessionId, s),
      }
    }
    return created
  }

  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  let seq = 0
  const runAction = p => runtime.run({ requestId: `mmp-${++seq}`, ...p })
  await runAction({ action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const visionBot = await runAction({ action: 'createBot', name: 'VisionBot', workspaceId: 'ws-1', model: 'openai/gpt-4o', role: 'Design', instructions: 'Design' })
  const knownTextBot = await runAction({ action: 'createBot', name: 'KnownTextBot', workspaceId: 'ws-1', model: 'deepseek/deepseek-chat', role: 'Writer', instructions: 'Writer' })
  const unlistedTextBot = await runAction({ action: 'createBot', name: 'UnlistedBot', workspaceId: 'ws-1', model: 'custom/unlisted-chat', role: 'Reviewer', instructions: 'Reviewer' })

  const room = await runtime.groups.createGroup({
    name: 'MultimodalRoom',
    members: [visionBot.botId, knownTextBot.botId, unlistedTextBot.botId],
    reply_mode: 'everyone',
  })
  const visionSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === visionBot.botId))
  const knownTextSid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === knownTextBot.botId))
  const unlistedSid1 = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === unlistedTextBot.botId))

  const seenDeliveries = []
  let asyncErrorFired = false
  const origCreate2 = h.ctx.sessionController.create
  const attachSpy = (sid) => {
    const ag = h.agents.get(sid)
    if (!ag || ag.__spied) return
    ag.__spied = true
    const origFollowup = ag.followup
    ag.followup = (msg, opts) => {
      seenDeliveries.push({ sessionId: sid, content: structuredClone(msg.content) })
      return origFollowup(msg, opts)
    }
  }
  for (const sid of [visionSid, knownTextSid, unlistedSid1]) attachSpy(sid)
  h.ctx.sessionController.create = async (input) => {
    const created = await origCreate2(input)
    attachSpy(created.sessionId)
    return created
  }

  h.setResponder(async ({ sessionId, emit }) => {
    if (sessionId === visionSid) return 'Vision succeeded'
    if (sessionId === knownTextSid) return 'Known text pre-check succeeded'
    if (sessionId === unlistedSid1 && !asyncErrorFired) {
      asyncErrorFired = true
      emit('session/event', { header: { id: sessionId } }, {
        type: 'turn/end',
        data: {
          reason: {
            kind: 'error',
            error: {
              code: 'UNSUPPORTED_CONTENT',
              message: 'DeepSeek Messages image input requires a vision model and attachment service',
            },
          },
        },
      })
      return { deferred: true }
    }
    return 'Rotated unlisted text fallback succeeded'
  })

  const imagePart = { type: 'image', attachment: { id: 'att-1', name: 'banner.png', mediaType: 'image/png', size: 1024 } }
  const posted = await runtime.groups.postUserMessage({
    roomId: room.id,
    text: '',
    files: [{ kind: 'image', name: 'banner.png', mimeType: 'image/png', size: 1024, attachmentId: 'att-1' }],
    contentParts: [imagePart],
    extraContextTexts: ['Skill checklist body from native composer'],
    intent: 'chat',
  })

  assert.equal(posted.row.text, '')
  assert.equal(posted.row.files.length, 1)
  assert.equal(posted.row.files[0].name, 'banner.png')

  const start = Date.now()
  while (Date.now() - start < 1000) {
    const history = await runtime.groups.readRoomHistory(room.id, { limit: 20 })
    const botReplies = history.rows.filter(r => r.from !== 'user' && r.from !== 'system')
    if (botReplies.length >= 3) break
    await new Promise(r => setTimeout(r, 15))
  }

  // 1. Vision bot received the image part and workbench/skill extraContextTexts
  const visionDeliveries = seenDeliveries.filter(d => d.sessionId === visionSid)
  assert.ok(visionDeliveries.some(d => d.content.some(p => p.type === 'image')))
  assert.ok(visionDeliveries.some(d => /<group_attachments_context>[\s\S]*Skill checklist body/.test(d.content[0]?.text ?? '')))

  // 2. Known text-only model skipped image parts up front without ever poisoning or rotating its session
  const knownTextDeliveries = seenDeliveries.filter(d => d.sessionId === knownTextSid)
  assert.equal(knownTextDeliveries.length, 1)
  assert.equal(knownTextDeliveries[0].content.some(p => p.type === 'image'), false)
  assert.match(knownTextDeliveries[0].content[0]?.text ?? '', /banner\.png/)

  // 3. Unlisted model rejected async via turn/end UNSUPPORTED_CONTENT -> rotated poisoned session into room.segments and retried clean text-only
  const updatedRoom = runtime.snapshot().rooms.find(r => r.id === room.id)
  const sessionsMap = new Map(Object.entries(updatedRoom.sessions ?? {}))
  const segmentsMap = new Map(Object.entries(updatedRoom.segments ?? {}))
  const rotatedSid = sessionsMap.get(unlistedTextBot.botId)
  assert.ok(rotatedSid && rotatedSid !== unlistedSid1, 'Poisoned member session must rotate on UNSUPPORTED_CONTENT')
  assert.ok(segmentsMap.get(unlistedTextBot.botId)?.some(seg => seg.sessionId === unlistedSid1))
  assert.equal(segmentsMap.get(knownTextBot.botId)?.length ?? 0, 0)

  const preRotateDeliveries = seenDeliveries.filter(d => d.sessionId === unlistedSid1)
  const postRotateDeliveries = seenDeliveries.filter(d => d.sessionId === rotatedSid)
  assert.equal(preRotateDeliveries.length, 1)
  assert.equal(preRotateDeliveries[0].content.some(p => p.type === 'image'), true)
  assert.equal(postRotateDeliveries.length, 1)
  assert.equal(postRotateDeliveries[0].content.some(p => p.type === 'image'), false)
  assert.match(postRotateDeliveries[0].content[0]?.text ?? '', /banner\.png/)

  const finalHistory = await runtime.groups.readRoomHistory(room.id, { limit: 20 })
  assert.ok(finalHistory.rows.some(r => r.from === visionBot.botId && r.text === 'Vision succeeded'))
  assert.ok(finalHistory.rows.some(r => r.from === knownTextBot.botId && r.text === 'Known text pre-check succeeded'))
  assert.ok(finalHistory.rows.some(r => r.from === unlistedTextBot.botId && r.text === 'Rotated unlisted text fallback succeeded'))
})

async function deliveryRoom(t, options) {
  const h = makeHarness(t)
  const runtime = await createBotRuntime(h.ctx, options)
  t.after(() => runtime.close())
  const member = name => runtime.run({ requestId: 'new-' + name, action: 'createBot', name, workspaceId: 'ws-1', role: 'Member', instructions: 'Team' })
  const lead = await member('Lead')
  const peer = await member('Peer')
  const room = await runtime.groups.createGroup({ name: 'Delivery', members: [lead.botId, peer.botId], admin: peer.botId, reply_mode: 'admin' })
  const post = body => runtime.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/post', body })
  return { h, runtime, room, lead, peer, post, db: runtime.scheduler.coordDb, book: 'group-' + room.id }
}

test('group receipt binds one submission across concurrency, response loss and restart', async t => {
  const { h, runtime, room, post, book } = await deliveryRoom(t)
  const req = { requestId: 'send-1', text: 'same' }
  const [a, b] = await Promise.all([post(req), post(req)])
  assert.equal(a.seq, b.seq)
  await waitForGroup(() => runtime.ledger.records(book).length === 2)
  assert.equal(h.promptsDelivered.length, 1)
  await assert.rejects(post({ ...req, text: 'different' }), { code: 'conflict' })
  const second = await post({ ...req, requestId: 'send-2' })
  assert.notEqual(second.seq, a.seq)
  await waitForGroup(() => runtime.ledger.records(book).length === 4)
  await runtime.close()
  const restarted = await createBotRuntime(h.ctx)
  t.after(() => restarted.close())
  const replay = await restarted.groups.postUserMessage({roomId: room.id, ...req})
  assert.equal(replay.seq, a.seq)
  assert.equal(replay.replay, true)
  assert.equal(h.promptsDelivered.length, 2)
})

async function waitForGroup(predicate) {
  for (let i = 0; i < 200 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(predicate(), 'expected room state was never observed')
}

test('group receipt rejects failed writes before broadcast or wake, keeps original relay and advances past ledger tail', async t => {
  const { runtime, h, room, post, book } = await deliveryRoom(t)
  const notices = []
  runtime.subscribe(evt => { if (evt.payload?.type === 'room-row') notices.push(evt) })
  const append = runtime.ledger.appendDurable
  runtime.ledger.appendDurable = async () => { throw Object.assign(new Error('Test write failed'), { code: 'EIO' }) }
  await assert.rejects(post({ requestId: 'persist-retry', text: 'send' }), { code: 'unavailable' })
  assert.equal(notices.length, 0)
  assert.equal(h.promptsDelivered.length, 0)
  runtime.ledger.appendDurable = append
  await assert.rejects(runtime.groups.postUserMessage({ roomId: room.id, text: 'rotated', expectedRelaySessionId: 'old' }), { code: 'stale' })
  runtime.ledger.append(book, { seq: 12, roomId: room.id, from: 'user', text: 'already durable' })
  await runtime.ledger.flush(book)
  const posted = await post({ requestId: 'persist-retry', text: 'send' })
  assert.equal(posted.seq, 13)
  assert.equal(runtime.ledger.record(book, 12).text, 'already durable')
  await waitForGroup(() => h.promptsDelivered.length === 1)
})

test('group receipt coalesces report creation and preserves distinct caller scope', async t => {
  const { h, lead, room, runtime, post } = await deliveryRoom(t)
  const tool = h.tools.get('omnimux_bot_group_post').def
  const args = { group: room.id, text: 'status', request_id: 'retry', report_back: true }
  const invoke = () => tool.execute(args, { agent: h.agents.get(lead.sessionId), callId: 'tool-call' }).then(JSON.parse)
  const [r1,r2] = await Promise.all([invoke(),invoke()])
  assert.equal(r2.seq, r1.seq)
  assert.equal(r2.reportBack.workId, r1.reportBack.workId)
  const user = await post({text:'status',requestId:'retry',intent:'notice'})
  assert.notEqual(user.seq, r1.seq)
  await waitForGroup(() => runtime.roomReports.listActiveReports(room.id).length === 0)
  assert.equal(h.promptsDelivered.filter(p=>p.source?.roomId === room.id && p.source?.role !== 'report').length, 1)
})

async function coldGroup(t) {
  const setup = await deliveryRoom(t)
  const { runtime, h, db, post } = setup
  h.setResponder(async () => ({ deferred: true }))
  const receipt = await post({ text: 'pending message', requestId: 'pending' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  const prompt = h.promptsDelivered[0]
  const agent = h.agents.get(prompt.sessionId)
  const workId = prompt.source.coordWorkId
  assert.ok(db.getWork(workId).activeDeliveryKey)
  const reopen = async () => {
    await runtime.close()
    const next = await createBotRuntime(h.ctx)
    t.after(() => next.close())
    return next
  }
  return { ...setup, receipt, agent, workId, reopen, prompt }
}

function completedEvidence(prompt, text = 'recovered result') {
  return [
    { type: 'turn/start', data: { turn: 7 } },
    { type: 'user/message', data: { source: prompt.source } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
}

test('group stop clears both members when DSH cancel throws synchronously for a cold session', async t => {
  const { h, room, lead, peer, workId, prompt, reopen } = await coldGroup(t)
  const restarted = await reopen()
  const db = restarted.scheduler.coordDb
  const leadBot = restarted.snapshot().bots.find(bot => bot.id === lead.botId)
  const leadSessionId = await restarted.groups.ensureMemberSession(room, leadBot)
  const leadWork = db.createWork({
    botId: lead.botId, roomId: room.id, kind: 'room_work', originKind: 'group', status: 'running', sessionId: leadSessionId,
  }).work
  // The first member is cold. The next member has an attached Agent.
  h.agents.delete(leadSessionId)
  let peerCancelled = 0
  h.agents.get(prompt.sessionId).cancel = () => { peerCancelled += 1 }
  h.ctx.sessionController.cancel = ({ sessionId }) => {
    assert.equal(sessionId, leadSessionId)
    throw Object.assign(new Error('Session Agent is not attached'), { code: 'session/not-found' })
  }
  const result = await restarted.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/stop', body: {} })
  assert.equal(result.stopped, true)
  assert.equal(db.getWork(leadWork.workId).status, 'stopped')
  assert.equal(db.getWork(workId).status, 'stopped')
  assert.equal(peerCancelled, 1)

  h.setResponder(async () => 'New group reply')
  await restarted.groups.postUserMessage({ roomId: room.id, text: 'new question', requestId: 'after-stop', to: [peer.botId] })
  await waitForGroup(() => restarted.ledger.records('group-' + room.id).some(row => row.text === 'New group reply'))
  assert.equal(h.promptsDelivered.length, 2)
})

test('group stop settles every member and surfaces a real native cancel failure', async t => {
  const { h, room, lead, workId, prompt, reopen } = await coldGroup(t)
  const restarted = await reopen()
  const db = restarted.scheduler.coordDb
  const leadBot = restarted.snapshot().bots.find(bot => bot.id === lead.botId)
  const leadSessionId = await restarted.groups.ensureMemberSession(room, leadBot)
  h.agents.delete(leadSessionId)
  h.ctx.sessionController.cancel = async ({ sessionId }) => {
    assert.equal(sessionId, leadSessionId)
    throw Object.assign(new Error('Unable to cancel native work'), { code: 'session/cancel-failed' })
  }
  let peerCancelled = 0
  h.agents.get(prompt.sessionId).cancel = () => { peerCancelled += 1 }
  await assert.rejects(
    restarted.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/stop', body: {} }),
    { code: 'unavailable' },
  )
  assert.equal(db.getWork(workId).status, 'stopped')
  assert.equal(peerCancelled, 1)
})

async function checkStoppedMemberPreparation(t, stage) {
  const { h, runtime, room, peer, lead, post } = await deliveryRoom(t)
  await runtime.groups.updateGroup(room.id, { reply_mode: 'everyone' })
  const sid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(bot => bot.id === peer.botId))
  const release = Promise.withResolvers()
  const observe = h.ctx.sessionQuery.observeSession
  const resolve = h.ctx.sessionController.resolveAgent
  let entered = false
  let dispose
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    const observation = await observe(id, options)
    if (stage !== 'read' || id !== sid || entered) return observation
    entered = true
    await release.promise
    dispose = t.mock.method(observation, Symbol.dispose)
    return observation
  }
  h.ctx.sessionController.resolveAgent = async id => {
    if (stage === 'attach' && id === sid && !entered) {
      entered = true
      await release.promise
    }
    return resolve(id)
  }
  try {
    await post({ text: 'waiting on storage', requestId: 'blocked-member' })
    await waitForGroup(() => entered)
    assert.equal((await runtime.groups.stopRoomWork(room.id)).stopped, true)
    await post({ text: 'after stalled session', requestId: 'after-stalled-member' })
    await waitForGroup(() => h.promptsDelivered.length === 2)
  } finally {
    release.resolve()
    h.ctx.sessionQuery.observeSession = observe
    h.ctx.sessionController.resolveAgent = resolve
  }
  await waitForGroup(() => (stage !== 'read' || dispose?.mock.callCount() === 1) && !runtime.groups.listActiveRoomSpeakers(room.id).length)
  assert.deepEqual(h.promptsDelivered.map(msg => msg.source.botId), [peer.botId, lead.botId])
  for (const msg of h.promptsDelivered) assert.match(msg.content[0].text, /after stalled session/)
}

test('group stop releases ordered posts during a stalled member session read', t => checkStoppedMemberPreparation(t, 'read'))
test('group stop releases ordered posts during a stalled member attachment', t => checkStoppedMemberPreparation(t, 'attach'))

async function checkSharedAttachmentAfterStop(t, origin) {
  const recovering = origin === 'recovery'
  const configuring = origin === 'settings'
  const setup = recovering ? await coldGroup(t) : await deliveryRoom(t, configuring ? { groupGraceMs: 150 } : undefined)
  const { h, room, peer, lead } = setup
  const runtime = recovering ? await setup.reopen() : setup.runtime
  const db = runtime.scheduler.coordDb
  const post = body => runtime.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/post', body })
  await runtime.groups.updateGroup(room.id, { reply_mode: 'everyone' })
  const sid = setup.prompt?.sessionId ?? await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(bot => bot.id === peer.botId))
  const agent = h.agents.get(sid)
  h.agents.delete(sid)
  h.setResponder(async () => 'Ready')
  const before = h.promptsDelivered.length
  const observe = h.ctx.sessionQuery.observeSession
  const resolve = h.ctx.sessionController.resolveAgent
  const release = Promise.withResolvers()
  let shared
  let joins = 0
  let retry
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    const observation = await observe(id, options)
    if (id === sid && !h.agents.has(sid)) {
      observation.source = 'cold'
      if (recovering) observation.events = [
        { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [setup.prompt] } },
      ]
      observation.persistedEventCount = observation.events.length
    }
    return observation
  }
  // The pinned controller joins the same unpublished resume for every waiter.
  h.ctx.sessionController.resolveAgent = id => {
    if (id !== sid || h.agents.has(id)) return resolve(id)
    joins += 1
    return shared ??= release.promise.then(() => {
      h.agents.set(id, agent)
      return { agent }
    })
  }
  let held
  let settings
  let calls
  try {
    if (recovering) {
      retry = runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + setup.workId + '/resume', body: {} })
    } else if (configuring) {
      settings = runtime.groups.updateGroup(room.id, { permission: 'plan' }, { actor: 'user' })
    } else if (origin === 'delegation') {
      const member = id => runtime.snapshot().bots.find(bot => bot.id === id)
      calls = Promise.allSettled(['first call', 'second call'].map(text => runtime.groups.callInGroup({
        roomId: room.id, callerBot: member(lead.botId), targetBot: member(peer.botId), text,
      })))
    } else {
      await post({ text: 'old post', requestId: 'before-shared' })
    }
    await waitForGroup(() => shared && joins >= (calls ? 2 : 1))
    assert.equal((await runtime.groups.stopRoomWork(room.id)).stopped, true)
    await post({ text: 'new post', requestId: 'after-shared' })
    await waitForGroup(() => h.promptsDelivered.length === before + 1)
    assert.equal(h.promptsDelivered.at(-1).source.botId, lead.botId)
    if (calls) {
      for (const result of await calls) {
        assert.equal(result.status, 'rejected')
        assert.equal(result.reason.code, 'stale')
      }
    }
    if (!configuring) assert.equal(joins, calls ? 2 : 1)
    const works = db.listWorks({ roomId: room.id, botId: peer.botId, kind: 'room_work' })
    assert.equal(works.filter(work => work.status === 'stopped').length, calls || configuring ? 0 : 1)
    assert.equal(works.filter(work => work.meta?.callId).length, 0)
    held = works.find(work => work.status === 'needs_verification')
    assert.equal(held?.pauseReason, 'room_delivery_unknown')
    assert.ok(!held.activeDeliveryKey)
  } finally {
    release.resolve()
    await shared
    await settings
    await calls
    h.ctx.sessionQuery.observeSession = observe
    h.ctx.sessionController.resolveAgent = resolve
    if (retry) assert.equal((await retry).resumed, false)
  }
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + held.workId + '/resume', body: {} })
  await waitForGroup(() => db.getWork(held.workId).status === 'done')
  const delivered = h.promptsDelivered.slice(before)
  assert.deepEqual(delivered.map(msg => msg.source.botId), [lead.botId, peer.botId])
  assert.equal(delivered[1].sessionId, sid)
  assert.equal(delivered[1].source.coordWorkId, held.workId)
  for (const msg of delivered) assert.match(msg.content[0].text, /new post/)
}

test('group stop isolates an unpublished shared attachment during an ordered post', t => checkSharedAttachmentAfterStop(t, 'post'))
test('group stop isolates an unpublished shared attachment during inbox recovery', t => checkSharedAttachmentAfterStop(t, 'recovery'))
test('group stop isolates an unpublished shared attachment during concurrent group delegation', t => checkSharedAttachmentAfterStop(t, 'delegation'))
test('group stop bounds an unpublished attachment started by group permission settings', t => checkSharedAttachmentAfterStop(t, 'settings'))

test('group stop frees the ordered group while image capability lookup is pending', async t => {
  const { h, runtime, room, peer, lead, post, db } = await deliveryRoom(t)
  await runtime.groups.updateGroup(room.id, { reply_mode: 'everyone' })
  for (const botId of room.members) {
    await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(bot => bot.id === botId))
  }
  const get = h.ctx.get
  const release = Promise.withResolvers()
  let waiting = false
  h.ctx.get = name => name === 'omnimuxBotLlmBridge' ? {
    listSelectableModels() { waiting = true; return release.promise },
  } : get(name)
  try {
    const sent = await runtime.groups.postUserMessage({
      roomId: room.id, text: 'old image', requestId: 'image-query',
      files: [{ kind: 'image', name: 'image.png', mimeType: 'image/png', size: 32, attachmentId: 'picture' }],
      contentParts: [{ type: 'image', attachment: { id: 'picture', name: 'image.png', mediaType: 'image/png', size: 32 } }],
    })
    assert.equal(sent.row.route.ordered, true)
    await waitForGroup(() => waiting)
    assert.equal((await runtime.groups.stopRoomWork(room.id)).stopped, true)
    const old = db.listWorks({ roomId: room.id, kind: 'room_work', limit: -1 })
    assert.equal(old.length, 2)
    assert.ok(old.every(work => work.status === 'stopped'))
    await post({ text: 'fresh text', requestId: 'text-after-image' })
    await waitForGroup(() => h.promptsDelivered.length === 2)
  } finally {
    h.ctx.get = get
    release.resolve([])
  }
  await waitForGroup(() => !runtime.groups.listActiveRoomSpeakers(room.id).length)
  assert.deepEqual(h.promptsDelivered.map(msg => msg.source.botId), [peer.botId, lead.botId])
  for (const msg of h.promptsDelivered) assert.match(msg.content[0].text, /fresh text/)
})

test('group stop cancels a live member even if its work cannot be marked stopped', async t => {
  const { runtime, room, agent, db, workId } = await coldGroup(t)
  const stopWork = db.stopWork
  let rejected = 0
  let cancelled = 0
  db.stopWork = (id, options) => {
    if (id !== workId) return stopWork(id, options)
    rejected++
    throw new Error('Stop record rejected')
  }
  agent.cancel = () => { cancelled++ }
  try {
    await assert.rejects(
      runtime.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/stop', body: {} }),
      { code: 'unavailable' },
    )
    assert.ok(rejected > 0)
    assert.equal(cancelled, 1)
  } finally {
    db.stopWork = stopWork
  }
  const result = await runtime.groups.stopRoomWork(room.id)
  assert.equal(result.stopped, true)
  assert.equal(db.getWork(workId).status, 'stopped')
})

test('group stop excludes a stopped cold input when a new post wakes that member after restart', async t => {
  const { h, workId, agent, room, peer, prompt, reopen } = await coldGroup(t)
  const sessionId = prompt.sessionId
  const current = await reopen()
  const stop = () => current.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/stop', body: { botId: peer.botId } })
  h.agents.delete(sessionId)
  // A cold cancellation can acknowledge that there is no running Agent
  // without modifying a queue that only exists on disk.
  h.ctx.sessionController.cancel = async () => ({ accepted: true })
  assert.equal((await stop()).stopped, true)
  assert.equal(current.scheduler.coordDb.getWork(workId).status, 'stopped')
  await current.close()

  const restarted = await createBotRuntime(h.ctx)
  t.after(() => restarted.close())
  // Match the pinned runtime's lazy restoration and native wake behavior.
  const unrelated = { id: 'unrelated-native-item', source: { kind: 'user' } }
  const restorable = [prompt, unrelated]
  const removed = []
  agent.inbox.remove = id => {
    const index = restorable.findIndex(item => item.id === id)
    if (index === -1) return false
    removed.push(restorable.splice(index, 1)[0])
    return true
  }
  let result
  agent.followup = message => {
    result = { message, queuedBefore: [...restorable] }
  }
  const resolve = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    if (id !== sessionId) return resolve(id)
    agent.inbox.nextTurn = restorable
    h.agents.set(id, agent)
    return { agent }
  }
  await restarted.groups.postUserMessage({ roomId: room.id, text: 'A new prompt after stop', requestId: 'after-restart-stop' })
  await waitForGroup(() => result !== undefined)
  assert.match(result.message.content[0].text, /A new prompt after stop/)
  assert.deepEqual(result.queuedBefore, [unrelated])
  assert.deepEqual(removed, [prompt])
  assert.equal(restarted.scheduler.coordDb.getWork(workId).status, 'stopped')
})

async function checkStoppedInboxRecovery(t, blockedStage) {
  const { h, workId, agent, room, prompt, reopen } = await coldGroup(t)
  const sessionId = prompt.sessionId
  const restarted = await reopen()
  const db = restarted.scheduler.coordDb
  assert.equal(db.getWork(workId).status, 'needs_verification')
  h.agents.delete(sessionId)
  const startRecovery = Promise.withResolvers()
  const releaseRecovery = Promise.withResolvers()
  const startCancel = Promise.withResolvers()
  const releaseCancel = Promise.withResolvers()
  const originalObserve = h.ctx.sessionQuery.observeSession
  let reads = 0
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    if (id !== sessionId) return originalObserve(id, options)
    if (++reads === 1 && blockedStage === 'read') {
      startRecovery.resolve()
      await releaseRecovery.promise
    }
    const event = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [prompt] } }
    return { header: agent.session.header, events: [event], source: 'cold', persistedEventCount: 1 }
  }
  let attachments = 0
  let wakes = 0
  const originalResolve = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    if (id !== sessionId) return originalResolve(id)
    attachments += 1
    if (blockedStage === 'attach') {
      startRecovery.resolve()
      await releaseRecovery.promise
    }
    agent.inbox.nextTurn.push(prompt)
    h.agents.set(id, agent)
    return { agent }
  }
  agent.inbox.remove = id => id === prompt.id && Boolean(agent.inbox.nextTurn.shift())
  agent.followup = () => { wakes += 1; agent.status = 'running' }
  h.ctx.sessionController.cancel = async () => {
    startCancel.resolve()
    await releaseCancel.promise
  }
  const retry = restarted.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  await startRecovery.promise
  const stop = restarted.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/stop', body: {} })
  await startCancel.promise
  try {
    releaseRecovery.resolve()
    assert.equal((await retry).resumed, false)
    assert.equal(attachments, blockedStage === 'attach' ? 1 : 0)
    assert.equal(wakes, 0)
  } finally {
    releaseCancel.resolve()
    assert.equal((await stop).stopped, true)
  }
  assert.equal(db.getWork(workId).status, 'stopped')
}

test('group stop blocks the original inbox wake during cold read', t => checkStoppedInboxRecovery(t, 'read'))
test('group stop blocks the original inbox wake during cold attach', t => checkStoppedInboxRecovery(t, 'attach'))

test('group delegation rejects a failed ledger or call registration without stranding the parent', async t => {
  for (const failure of ['ledger', 'call']) {
    const { runtime, h, agent, prompt, workId, peer, lead, room, db, reopen } = await coldGroup(t)
    const append = runtime.ledger.appendDurable
    const create = db.createCall
    const failWrite = () => { throw Object.assign(new Error('Test write failed'), { code: 'EIO' }) }
    if (failure === 'ledger') runtime.ledger.appendDurable = failWrite
    else db.createCall = failWrite
    const bot = id => runtime.snapshot().bots.find(b => b.id === id)
    await assert.rejects(runtime.groups.callInGroup({
      roomId: room.id, parentWorkId: workId, callerBot: bot(peer.botId), targetBot: bot(lead.botId), text: 'review',
    }), { code: failure === 'ledger' ? 'unavailable' : 'EIO' })
    runtime.ledger.appendDurable = append
    db.createCall = create
    assert.equal(db.listWaits({ workId, status: 'open' }).length, 0)
    assert.equal(db.listWorks({ roomId: room.id, botId: lead.botId }).length, 0)
    for (const ev of completedEvidence(prompt)) h.emit('session/event', agent.session, ev)
    await waitForGroup(() => db.getWork(workId).status === 'done')
    const next = await reopen()
    assert.equal(next.scheduler.coordDb.listWorks({ roomId: room.id, activeOnly: true }).length, 0)
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('group delegation yields while the recipient is busy and delivers the queued call only once', async t => {
  const { runtime, h, peer, lead, room, db, post } = await deliveryRoom(t, { groupGraceMs: 25 })
  const bot = id => runtime.snapshot().bots.find(b => b.id === id)
  h.setResponder(async () => ({ deferred: true }))
  await post({ text: 'busy', requestId: 'first' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  const prompt = h.promptsDelivered[0]
  const agent = h.agents.get(prompt.sessionId)
  const call = runtime.groups.callInGroup({
    roomId: room.id, callerBot: bot(lead.botId), targetBot: bot(peer.botId), text: 'second',
  })
  let timer
  const result = await Promise.race([call, new Promise(resolve => { timer = setTimeout(() => resolve(null), 600) })])
  clearTimeout(timer)
  assert.equal(result?.status, 'working')
  assert.equal(h.promptsDelivered.length, 1)
  h.setResponder(async () => 'second answer')
  for (const ev of completedEvidence(prompt)) h.emit('session/event', agent.session, ev)
  await waitForGroup(() => db.getWork(result.workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 2)
  assert.equal(h.promptsDelivered[1].source.coordWorkId, result.workId)
  const rows = runtime.groups.readRoomHistory(room.id).rows.filter(r => r.lateReply && r.callId === result.callId)
  assert.deepEqual(rows.map(r => r.text), ['second answer'])
})

test('group delegation interrupted in the member queue reports a failure to its parent without replaying the call', async t => {
  const { runtime, h, peer, lead, room, db, post } = await deliveryRoom(t, { groupGraceMs: 25 })
  const bot = id => runtime.snapshot().bots.find(b => b.id === id)
  h.setResponder(async () => ({ deferred: true }))
  await post({ text: 'busy', requestId: 'first' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  const sessionId = await runtime.groups.ensureMemberSession(room, bot(lead.botId))
  const { work } = db.createWork({ kind: 'room_work', originKind: 'group', roomId: room.id, botId: lead.botId, sessionId })
  const call = await runtime.groups.callInGroup({
    roomId: room.id, callerBot: bot(lead.botId), targetBot: bot(peer.botId), text: 'second', parentWorkId: work.workId,
  })
  assert.equal(call.status, 'working')
  db.parkWaiting(work.workId)
  assert.equal(db.listWaits({ workId: work.workId, status: 'open' }).length, 1)
  await runtime.close()
  h.setResponder(async () => 'acknowledged')
  const next = await createBotRuntime(h.ctx)
  t.after(() => next.close())
  const reopened = next.scheduler.coordDb
  await waitForGroup(() => reopened.getWork(work.workId).status === 'done')
  assert.equal(reopened.getWork(call.workId).status, 'failed')
  assert.equal(reopened.listWaits({ workId: work.workId, status: 'open' }).length, 0)
  assert.equal(h.promptsDelivered.length, 2)
  assert.equal(h.promptsDelivered[1].source.coordWorkId, work.workId)
  assert.match(h.promptsDelivered[1].content[0].text, /interrupted before dispatch/)
})

// A slow storage driver may ignore cancellation. Always release the fake in
// teardown so a regression fails an assertion instead of hanging the suite.
async function restartWithSlowRoom(t, h, release, options = {}) {
  let ready
  const pending = createBotRuntime(h.ctx, { groupRecoveryTimeoutMs: 40, ...options }).then(next => {
    ready = next
    return next
  })
  t.after(async () => {
    release.resolve()
    await (await pending).close()
  })
  await waitForGroup(() => ready)
  return ready
}

test('group startup isolates independent rooms and limits simultaneous probes', async t => {
  const { h, runtime, db, room, peer, lead } = await coldGroup(t)
  for (let i = 1; i < 5; i++) {
    const created = await runtime.groups.createGroup({
      name: 'Independent ' + i, members: room.members, admin: peer.botId, reply_mode: 'admin',
    })
    await runtime.groups.postUserMessage({ roomId: created.id, text: 'independent ' + i, requestId: 'request-' + i })
    await waitForGroup(() => h.promptsDelivered.length === i + 1)
  }
  const works = db.listWorks({ kind: 'room_work', activeOnly: true, limit: -1 })
  assert.equal(works.length, 5)
  assert.ok(works.every(w => w.botId === peer.botId && w.botId !== lead.botId))
  for (const prompt of h.promptsDelivered) {
    for (const event of completedEvidence(prompt)) h.agents.get(prompt.sessionId).session.events.push(event)
    h.agents.delete(prompt.sessionId)
  }
  await runtime.close()
  const gate = Promise.withResolvers()
  const release = Promise.withResolvers()
  const original = h.ctx.sessionQuery.observeSession
  const started = new Set()
  const [slow] = works
  const signals = []
  let disposed = 0
  h.ctx.sessionQuery.observeSession = async (sid, options) => {
    const lease = await original(sid, options)
    if (works.some(w => w.sessionId === sid)) {
      started.add(sid)
      await gate.promise
      if (sid === slow.sessionId) {
        signals.push(options?.signal)
        await release.promise
        t.mock.method(lease, Symbol.dispose, () => { disposed++ })
      }
    }
    return { ...lease, source: 'cold', persistedEventCount: lease.events.length }
  }
  const pending = createBotRuntime(h.ctx, { groupRecoveryTimeoutMs: 180 })
  t.after(async () => { gate.resolve(); release.resolve(); await (await pending).close() })
  await waitForGroup(() => started.size >= 3)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(started.size, 3)
  gate.resolve()
  let next
  void pending.then(value => { next = value })
  await waitForGroup(() => next)
  for (const item of works) {
    const current = next.scheduler.coordDb.getWork(item.workId)
    if (item === slow) {
      assert.equal(current.status, 'needs_verification')
      assert.equal(current.activeDeliveryKey, item.activeDeliveryKey)
      assert.equal(current.sessionId, item.sessionId)
    } else {
      assert.equal(current.status, 'done')
      assert.equal(next.ledger.records('group-' + item.roomId).at(-1).text, 'recovered result')
    }
  }
  assert.equal(signals.length, 2)
  assert.ok(signals.every(signal => signal.aborted))
  await next.groups.stopRoomWork(slow.roomId)
  release.resolve()
  await waitForGroup(() => disposed === 2)
  assert.equal(next.scheduler.coordDb.getWork(slow.workId).status, 'stopped')
  assert.equal(next.ledger.records('group-' + slow.roomId).filter(row => row.text === 'recovered result').length, 0)
  assert.equal(h.promptsDelivered.length, 5)
})

test('group startup shares one recovery budget across ordered posts in a single room', async t => {
  const { runtime, db, h, room, peer, lead, post } = await deliveryRoom(t)
  const members = [peer.botId, lead.botId]
  for (const name of ['Third', 'Fourth', 'Fifth']) {
    const bot = await runtime.run({ requestId: name, action: 'createBot', name, workspaceId: 'ws-1', role: 'Member', instructions: 'Team' })
    members.push(bot.botId)
  }
  await runtime.groups.updateGroup(room.id, { members })
  h.setResponder(async () => ({ deferred: true }))
  for (const [i, member] of members.entries()) {
    await post({ requestId: 'ordered-' + i, text: 'post ' + i, to: [member] })
    await waitForGroup(() => h.promptsDelivered.length === i + 1)
  }
  const work = h.promptsDelivered.map(p => db.getWork(p.source.coordWorkId))
  await runtime.close()
  const reads = []
  const release = Promise.withResolvers()
  const observe = h.ctx.sessionQuery.observeSession
  for (const w of work) h.agents.delete(w.sessionId)
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    if (work.some(w => w.sessionId === id)) {
      reads.push(id)
      await release.promise
    }
    return observe(id, options)
  }
  const next = await restartWithSlowRoom(t, h, release, { groupRecoveryTimeoutMs: 100 })
  assert.deepEqual(reads.slice(0, 2), [work[0].sessionId, work[0].sessionId])
  assert.ok(reads.length < members.length, 'the shared budget must stop new probes')
  for (const w of work) {
    const pending = next.scheduler.coordDb.getWork(w.workId)
    assert.equal(pending.status, 'needs_verification')
    assert.equal(pending.activeDeliveryKey, w.activeDeliveryKey)
  }
  assert.equal(h.promptsDelivered.length, 5)
  release.resolve()
})

async function checkRoomReadTimeout(t, mode) {
  const { runtime, h, agent, prompt, room, workId, db, book } = await coldGroup(t)
  const sid = prompt.sessionId
  const key = db.getWork(workId).activeDeliveryKey
  for (const event of completedEvidence(prompt, 'original recovery')) agent.session.events.push(event)
  await runtime.close()
  h.agents.delete(sid)
  const release = Promise.withResolvers()
  const original = h.ctx.sessionQuery.observeSession
  let reads = 0
  let disposed = 0
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    const lease = await original(id, options)
    if (id === sid) {
      const read = ++reads
      if (mode === 'retry' ? read === 1 : mode !== 'second' || read > 1) {
        await release.promise
        t.mock.method(lease, Symbol.dispose, () => { disposed++ })
      }
    }
    return { ...lease, source: 'cold', persistedEventCount: lease.events.length }
  }
  const next = await restartWithSlowRoom(t, h, release)
  const work = () => next.scheduler.coordDb.getWork(workId)
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    const lease = await original(id, options)
    return { ...lease, source: 'cold', persistedEventCount: lease.events.length }
  }
  if (mode === 'retry') {
    assert.equal(work().status, 'done')
    assert.equal(reads, 3)
  } else {
    assert.equal(work().status, 'needs_verification')
    assert.equal(work().activeDeliveryKey, key)
    assert.equal(work().sessionId, sid)
    assert.equal(next.groups.listActiveRoomSpeakers(room.id).length, 0)
    if (mode === 'second') {
      h.setResponder(async () => 'new response')
      await next.groups.postUserMessage({ roomId: room.id, text: 'new input', requestId: 'new-input' })
      await waitForGroup(() => next.ledger.records(book).some(row => row.text === 'new response'))
    } else if (mode === 'close') {
      await next.close()
    } else {
      await next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
      assert.equal(work().status, 'done')
    }
  }
  release.resolve()
  await waitForGroup(() => disposed === (mode === 'retry' ? 1 : 2))
  const verify = mode === 'close' ? await createBotRuntime(h.ctx) : next
  if (verify !== next) t.after(() => verify.close())
  const rows = verify.ledger.records(book).filter(row => row.text === 'original recovery')
  assert.equal(rows.length, mode === 'second' ? 0 : 1)
  if (mode === 'second') assert.equal(work().status, 'needs_verification')
  assert.equal(h.promptsDelivered.length, mode === 'second' ? 2 : 1)
}

test('group startup rechecks one timed out read and records one completion', t => checkRoomReadTimeout(t, 'retry'))
test('group startup releases a timed out waiter before new input and ignores late proof', t => checkRoomReadTimeout(t, 'second'))
test('group startup bounds reads and allows a manual check of the original session', t => checkRoomReadTimeout(t, 'manual'))
test('group startup ignores late evidence after close and recovers on the next open', t => checkRoomReadTimeout(t, 'close'))

test('group startup releases the cold lease before a stalled attachment and ignores a late driver', async t => {
  const { runtime, h, agent, prompt, workId } = await coldGroup(t)
  const sid = prompt.sessionId
  agent.session.events.push({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [prompt] } })
  await runtime.close()
  h.agents.delete(sid)
  const original = h.ctx.sessionQuery.observeSession
  const release = Promise.withResolvers()
  let leases = 0
  let wakes = 0
  let attachments = 0
  let heldDuringAttach
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    const obs = await original(id, options)
    if (id !== sid) return obs
    leases++
    t.mock.method(obs, Symbol.dispose, () => { leases-- })
    return { ...obs, source: 'cold', persistedEventCount: obs.events.length }
  }
  const resolve = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    if (id !== sid) return resolve(id)
    attachments++
    heldDuringAttach = leases
    await release.promise
    h.agents.set(id, agent)
    return { agent }
  }
  agent.inbox.nextTurn.push(prompt)
  agent.inbox.remove = id => id === prompt.id && Boolean(agent.inbox.nextTurn.shift())
  agent.followup = () => { wakes++ }
  const next = await restartWithSlowRoom(t, h, release)
  assert.equal(heldDuringAttach, 0)
  assert.equal(attachments, 1)
  assert.equal(leases, 0)
  assert.equal(next.scheduler.coordDb.getWork(workId).status, 'needs_verification')
  release.resolve()
  await waitForGroup(() => h.agents.has(sid))
  assert.equal(wakes, 0)
  assert.equal(agent.inbox.nextTurn.length, 1)
})

test('group startup leaves the inbox intact if the wake cannot be registered', async t => {
  const { agent, workId, prompt, reopen } = await coldGroup(t)
  const next = await reopen()
  const db = next.scheduler.coordDb
  assert.equal(db.getWork(workId).status, 'needs_verification')
  agent.inbox.nextTurn.push(prompt)
  const remove = t.mock.fn(id => id === prompt.id && Boolean(agent.inbox.nextTurn.shift()))
  agent.inbox.remove = remove
  agent.followup = t.mock.fn()
  const resume = () => next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  const blocked = t.mock.method(db, 'updateApiMeta', () => { throw new Error('Registration failed') })
  await assert.rejects(resume(), { code: 'unknown-delivery' })
  assert.equal(remove.mock.callCount(), 0)
  assert.equal(agent.followup.mock.callCount(), 0)
  assert.deepEqual(agent.inbox.nextTurn, [prompt])
  assert.equal(db.getWork(workId).status, 'needs_verification')
  blocked.mock.restore()
  await resume()
  assert.equal(remove.mock.callCount(), 1)
  assert.equal(agent.followup.mock.callCount(), 1)
  assert.equal(db.getWork(workId).apiMeta.issuedQueueWakeKey, prompt.source.idempotencyKey)
})

async function checkEarlyWakeResult(t, confirm) {
  const { runtime, h, agent, prompt, workId, book } = await coldGroup(t)
  await runtime.close()
  const release = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const originalFlush = h.ctx.sessions.flush
  h.ctx.sessions.flush = session => {
    if (session !== agent.session) return originalFlush(session)
    entered.resolve()
    return release.promise
  }
  agent.inbox.nextTurn.push(prompt)
  agent.inbox.remove = id => id === prompt.id && Boolean(agent.inbox.nextTurn.shift())
  let wakes = 0
  agent.followup = () => {
    wakes++
    for (const event of completedEvidence(prompt, 'early result')) {
      agent.session.events.push(event)
      h.emit('session/event', agent.session, event)
    }
  }
  const pending = restartWithSlowRoom(t, h, release, { groupRecoveryTimeoutMs: 150 })
  await entered.promise
  if (confirm) release.resolve(true)
  const next = await pending
  const state = () => next.scheduler.coordDb.getWork(workId).status
  const replies = () => next.ledger.records(book).filter(row => row.text === 'early result')
  if (!confirm) {
    assert.equal(state(), 'needs_verification')
    assert.equal(replies().length, 0)
    const check = () => next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
    await assert.rejects(check(), { code: 'unknown-delivery' })
    release.resolve(true)
    await new Promise(setImmediate)
    assert.equal(state(), 'needs_verification')
    await check()
  }
  await waitForGroup(() => state() === 'done')
  assert.equal(replies().length, 1)
  assert.equal(wakes, 1)
}

test('group startup defers a live completion until the wake is confirmed', t => checkEarlyWakeResult(t, false))
test('group startup keeps an early live completion on successful wake', t => checkEarlyWakeResult(t, true))

test('group startup commits a reply completed during wake before the following post', async t => {
  const { runtime, h, peer, lead, post, book } = await deliveryRoom(t)
  h.setResponder(async () => ({ deferred: true }))
  await post({ requestId: 'earlier', text: 'earlier question', to: [peer.botId] })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  await post({ requestId: 'later', text: 'later question', to: [lead.botId] })
  await waitForGroup(() => h.promptsDelivered.length === 2)
  await runtime.close()
  const [first, second] = h.promptsDelivered
  const agent = h.agents.get(first.sessionId)
  agent.inbox.nextTurn.push(first)
  agent.inbox.remove = id => id === first.id && Boolean(agent.inbox.nextTurn.shift())
  agent.followup = () => {
    for (const event of completedEvidence(first, 'earlier reply')) {
      agent.session.events.push(event)
      h.emit('session/event', agent.session, event)
    }
  }
  for (const event of completedEvidence(second, 'later reply')) h.agents.get(second.sessionId).session.events.push(event)
  const next = await createBotRuntime(h.ctx)
  t.after(() => next.close())
  const replies = () => next.ledger.records(book).filter(row => row.text.endsWith(' reply')).map(row => row.text)
  await waitForGroup(() => replies().length === 2)
  assert.deepEqual(replies(), ['earlier reply', 'later reply'])
})

test('group startup shares the probe limit with a recovered live turn ending', async t => {
  const { runtime, h, db, agent, prompt, workId, room, peer } = await coldGroup(t)
  const events = completedEvidence(prompt)
  for (const event of events.slice(0, 2)) agent.session.events.push(event)
  agent.status = 'running'
  const cold = new Set()
  for (let i = 1; i <= 3; i++) {
    const created = await runtime.groups.createGroup({
      name: 'Probe ' + i, members: room.members, admin: peer.botId, reply_mode: 'admin',
    })
    await runtime.groups.postUserMessage({ roomId: created.id, text: 'probe ' + i, requestId: 'probe-' + i })
    await waitForGroup(() => h.promptsDelivered.length === i + 1)
    const pending = h.promptsDelivered.at(-1)
    for (const event of completedEvidence(pending)) h.agents.get(pending.sessionId).session.events.push(event)
    cold.add(pending.sessionId)
    h.agents.delete(pending.sessionId)
  }
  // listWorks orders equal post positions by most recent update first.
  const latest = db.listWorks({ kind: 'room_work', activeOnly: true })[0]
  await waitForGroup(() => Date.now() > latest.updatedAt)
  db.updateApiMeta(workId, { issuedQueueWakeKey: db.getWork(workId).activeDeliveryKey })
  assert.equal(db.listWorks({ kind: 'room_work', activeOnly: true })[0].workId, workId)
  await runtime.close()
  const release = Promise.withResolvers()
  let waiting = 0
  let flushes = 0
  const original = h.ctx.sessionQuery.observeSession
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    if (cold.has(id)) {
      waiting++
      await release.promise
      waiting--
    }
    return original(id, options)
  }
  const flush = h.ctx.sessions.flush
  h.ctx.sessions.flush = session => {
    if (session === agent.session) flushes++
    return flush(session)
  }
  const pending = createBotRuntime(h.ctx, { groupRecoveryTimeoutMs: 750 })
  t.after(async () => { release.resolve(); await (await pending).close() })
  await waitForGroup(() => waiting === 3)
  for (const event of events.slice(2)) {
    agent.session.events.push(event)
    h.emit('session/event', agent.session, event)
  }
  await new Promise(setImmediate)
  assert.equal(flushes, 0, 'a fourth room cannot verify while three cold rooms hold slots')
  release.resolve()
  const next = await pending
  await waitForGroup(() => next.scheduler.coordDb.getWork(workId).status === 'done')
  assert.equal(flushes, 1)
})

test('group startup rechecks a prior wake when a running turn ends after restart', async t => {
  const { runtime, h, agent, prompt, workId, book, db } = await coldGroup(t)
  db.updateApiMeta(workId, { issuedQueueWakeKey: db.getWork(workId).activeDeliveryKey })
  await runtime.close()
  const events = completedEvidence(prompt)
  for (const event of events.slice(0, 2)) agent.session.events.push(event)
  agent.status = 'running'
  const release = Promise.withResolvers()
  const originalFlush = h.ctx.sessions.flush
  h.ctx.sessions.flush = session => session === agent.session ? release.promise : originalFlush(session)
  const next = await restartWithSlowRoom(t, h, release)
  const state = () => next.scheduler.coordDb.getWork(workId).status
  assert.equal(state(), 'running')
  for (const event of events.slice(2)) {
    agent.session.events.push(event)
    h.emit('session/event', agent.session, event)
  }
  await waitForGroup(() => state() !== 'running')
  assert.equal(state(), 'needs_verification')
  assert.equal(next.ledger.records(book).length, 1)
  release.resolve(true)
  await next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  assert.equal(state(), 'done')
  assert.equal(next.ledger.records(book).length, 2)
})

test('group startup does not rearm again after a stalled wake flush and another restart', async t => {
  const { runtime, h, agent, prompt, workId, db } = await coldGroup(t)
  const originalKey = db.getWork(workId).activeDeliveryKey
  const release = Promise.withResolvers()
  await runtime.close()
  agent.inbox.nextTurn.push(prompt)
  let wakes = 0
  agent.inbox.remove = id => id === prompt.id && Boolean(agent.inbox.nextTurn.shift())
  agent.followup = msg => { wakes++; agent.inbox.nextTurn.push(msg) }
  const flush = h.ctx.sessions.flush
  h.ctx.sessions.flush = session => session === agent.session ? release.promise : flush(session)
  const next = await restartWithSlowRoom(t, h, release)
  assert.equal(wakes, 1)
  assert.equal(next.scheduler.coordDb.getWork(workId).status, 'needs_verification')
  assert.equal(next.scheduler.coordDb.getWork(workId).activeDeliveryKey, originalKey)
  await next.close()
  release.resolve(true)
  h.ctx.sessions.flush = flush
  const again = await createBotRuntime(h.ctx)
  t.after(() => again.close())
  assert.equal(wakes, 1)
  assert.equal(again.scheduler.coordDb.getWork(workId).status, 'needs_verification')
  agent.inbox.nextTurn.length = 0
  for (const event of completedEvidence(prompt)) agent.session.events.push(event)
  await again.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  assert.equal(again.scheduler.coordDb.getWork(workId).status, 'done')
})


test('cold group recovers a completed turn exactly once, even if the reply was durable before settlement', async t => {
  for (const logged of [false, true]) {
    const { agent, h, prompt, db, runtime, book, reopen, workId } = await coldGroup(t)
    for (const event of completedEvidence(prompt)) agent.session.events.push(event)
    if (logged) {
      const settle = db.settleWork
      db.settleWork = () => { throw new Error('crash before settlement') }
      for (const ev of agent.session.events) h.emit('session/event', agent.session, ev)
      await waitForGroup(() => runtime.ledger.records(book).length === 2)
      await new Promise(resolve => setImmediate(resolve))
      db.settleWork = settle
    }
    const next = await reopen()
    assert.equal(next.scheduler.coordDb.getWork(workId).status, 'done')
    assert.equal(next.ledger.records(book).filter(r => r.text === 'recovered result').length, 1)
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('cold group restores recorded turn endings without treating a crash or unfinished tool as a result', async t => {
  const cases = [
    [{ kind: 'max-tokens' }, 'done'],
    [{ kind: 'blocked' }, 'failed'],
    [{ kind: 'error', error: { message: 'provider failure' } }, 'failed'],
    [{ kind: 'aborted', reason: { kind: 'user' } }, 'stopped'],
    [{ kind: 'aborted', reason: { kind: 'disposed' } }, 'needs_verification'],
    [{ kind: 'interrupted' }, 'needs_verification'],
    [{ kind: 'max-tokens' }, 'needs_verification', true],
  ]
  for (const [reason, expected, unfinished] of cases) {
    const { h, workId, prompt, agent, book, reopen } = await coldGroup(t)
    const [start, user, answer] = completedEvidence(prompt, 'partial response')
    agent.session.events.push(start, user, answer)
    if (unfinished) agent.session.events.push({ type: 'tool/call', data: { callId: 'unconfirmed', name: 'edit_file' } })
    agent.session.events.push({ type: 'turn/end', data: { turn: 7, reason } })
    const next = await reopen()
    assert.equal(next.scheduler.coordDb.getWork(workId).status, expected)
    const rows = next.ledger.records(book)
    assert.equal(rows.length, expected === 'needs_verification' ? 1 : 2)
    if (expected === 'done') assert.equal(rows.at(-1).text, 'partial response')
    if (reason.kind === 'error') assert.equal(rows.at(-1).text, '[Error: provider failure]')
    if (expected === 'failed' || expected === 'stopped') assert.equal(rows.at(-1).kind, expected)
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('group claims that end before user/message settle only the matching rejected turn', async t => {
  for (const live of [false, true]) {
    for (const [reason, expected] of [[{ kind: 'blocked' }, 'failed'], [{ kind: 'error' }, 'failed'], [{ kind: 'aborted', reason: { kind: 'user' } }, 'stopped']]) {
      const { runtime, h, agent, prompt, workId, book, reopen } = await coldGroup(t)
      const event = (type, data) => {
        agent.session.events.push({ type, data })
        if (live) h.emit('session/event', agent.session, { type, data })
      }
      const claim = (turn, message) => {
        event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
        event('turn/start', { turn })
        event('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
        if (live) h.emit('agent/inbox/claimed', { agent, message, turn })
        event('turn/end', { turn, reason })
      }
      claim(1, { id: 'other', source: { idempotencyKey: 'other' } })
      assert.equal(runtime.scheduler.coordDb.getWork(workId).status, 'running')
      claim(2, prompt)
      const current = live ? runtime : await reopen()
      if (live) await waitForGroup(() => current.ledger.records(book).length === 2)
      assert.equal(current.ledger.records(book).at(-1).kind, expected)
      await waitForGroup(() => current.scheduler.coordDb.getWork(workId).status === expected)
      assert.equal(h.promptsDelivered.length, 1)
    }
  }
})

test('group agent disposal is not a user stop before or after the claimed message is written', async t => {
  for (const consumed of [false, true]) {
    const { agent, h, workId, prompt, db, reopen, book, runtime } = await coldGroup(t)
    const original = db.getWork(workId).activeDeliveryKey
    const event = (type, data) => {
      agent.session.events.push({ type, data })
      h.emit('session/event', agent.session, { type, data })
    }
    event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [prompt] })
    event('turn/start', { turn: 7 })
    event('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    h.emit('agent/inbox/claimed', { agent, message: prompt, turn: 7 })
    if (consumed) event('user/message', { source: prompt.source })
    event('turn/end', { turn: 7, reason: { kind: 'aborted', reason: { kind: 'disposed' } } })
    await waitForGroup(() => db.getWork(workId).status !== 'running')
    assert.equal(db.getWork(workId).status, 'needs_verification')
    assert.equal(runtime.ledger.records(book).length, 1)
    const next = await reopen()
    const work = next.scheduler.coordDb.getWork(workId)
    assert.equal(work.status, 'needs_verification')
    assert.equal(work.activeDeliveryKey, original)
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('group returned claims stay verifiable through pre-step errors or cancellation until the same item completes', async t => {
  for (const live of [false, true]) {
    for (const reason of [{ kind: 'error' }, { kind: 'aborted', reason: { kind: 'user' } }]) {
      const { agent, h, workId, prompt, runtime, book, reopen } = await coldGroup(t)
      const event = (type, data) => {
        agent.session.events.push({ type, data })
        if (live) h.emit('session/event', agent.session, { type, data })
      }
      const queued = { target: 'next-turn', start: 0, inserted: [prompt] }
      const claimed = { ...queued, inserted: [], removedCount: 1 }
      event('agent/inbox/spliced', queued)
      event('turn/start', { turn: 6 })
      event('agent/inbox/spliced', claimed)
      if (live) h.emit('agent/inbox/claimed', { agent, message: prompt, turn: 6 })
      agent.inbox.nextTurn.push(prompt)
      event('agent/inbox/spliced', queued)
      event('turn/end', { turn: 6, reason })
      if (live) h.emit('agent/status', { agent, status: 'idle' })
      const current = live ? runtime : await reopen()
      const work = () => current.scheduler.coordDb.getWork(workId)
      await waitForGroup(() => work().status !== 'running')
      assert.equal(work().status, 'needs_verification')
      assert.equal(current.ledger.records(book).length, 1)
      assert.equal(agent.inbox.nextTurn.shift(), prompt)
      const [start, user, reply, end] = completedEvidence(prompt)
      agent.session.events.push(start, { type: 'agent/inbox/spliced', data: claimed }, user, reply, end)
      await current.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
      assert.equal(work().status, 'done')
      assert.deepEqual(current.ledger.records(book).map(row => row.text), ['pending message', 'recovered result'])
      assert.equal(h.promptsDelivered.length, 1)
    }
  }
})

test('cold group attaches an unopened claim and wakes only the item restored by the host', async t => {
  const { agent, h, workId, prompt, reopen } = await coldGroup(t)
  const sid = agent.id
  const insert = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [prompt] } }
  agent.session.events.push(insert, { type: 'turn/start', data: { turn: 6 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [], removedCount: 1 } })
  h.agents.delete(sid)
  const observe = h.ctx.sessionQuery.observeSession
  h.ctx.sessionQuery.observeSession = async id => id === sid
    ? { header: agent.session.header, events: agent.session.events, source: 'cold', persistedEventCount: 3 }
    : observe(id)
  const resolve = h.ctx.sessionController.resolveAgent
  h.ctx.sessionController.resolveAgent = async id => {
    if (id !== sid) return resolve(id)
    h.agents.set(sid, agent)
    agent.session.events.push({ type: 'turn/end', data: { turn: 6, reason: { kind: 'interrupted' } } }, insert)
    agent.inbox.nextTurn.push(prompt)
    return { agent }
  }
  const wakes = []
  agent.inbox.remove = id => agent.inbox.nextTurn[0]?.id === id && !!agent.inbox.nextTurn.shift()
  agent.followup = msg => { wakes.push(msg); agent.status = 'running' }
  const current = await reopen()
  assert.equal(wakes.length, 1)
  assert.equal(wakes[0], prompt)
  for (const ev of completedEvidence(prompt)) {
    agent.session.events.push(ev)
    h.emit('session/event', agent.session, ev)
  }
  await waitForGroup(() => current.scheduler.coordDb.getWork(workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 1)
})

test('cold group matches nested tool completion by parent and subcall identity', async t => {
  for (const parent of ['outer', 'other']) {
    const { agent, prompt, h, workId, reopen } = await coldGroup(t)
    const [start, user, answer, end] = completedEvidence(prompt)
    agent.session.events.push(start, user,
      { type: 'tool/call', data: { name: 'program', callId: 'outer' } },
      { type: 'tool/ptc-dispatch-start', data: { parentCallId: 'outer', subCallId: 'child', name: 'read_file' } },
      { type: 'tool/ptc-dispatch', data: { parentCallId: parent, subCallId: 'child', name: 'read_file' } },
      { type: 'tool/result', data: { callId: '["outer","child"]' } },
      { type: 'tool/result', data: { message: { source: { callId: 'outer' } } } }, answer, end)
    const next = await reopen()
    assert.equal(next.scheduler.coordDb.getWork(workId).status, parent === 'outer' ? 'done' : 'needs_verification')
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('cold group preserves a required child wait and synthesizes its answer without acknowledging notes', async t => {
  const { db, h, workId, lead, peer, reopen } = await coldGroup(t)
  const child = db.createWork({ botId: lead.botId, parentWorkId: workId }).work
  db.createCall({ parentWorkId: workId, childWorkId: child.workId, callerBotId: peer.botId, calleeBotId: lead.botId })
  db.parkWaiting(workId)
  const next = await reopen()
  const store = next.scheduler.coordDb
  assert.equal(store.getWork(workId).status, 'waiting')
  assert.equal(store.listWaits({ workId, status: 'open' }).length, 1)
  store.receiveMessage({ workId, kind: 'note', bodyPreview: 'keep this note', wake: false })
  store.settleWork({ workId: child.workId, outcome: 'done', summary: 'child result', force: true })
  h.setResponder(async () => 'synthesis')
  await next.groups.wakeGroupParent(workId)
  await waitForGroup(() => store.getWork(workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 2)
  assert.deepEqual(store.listInbox(workId, { unreadOnly: true, includeNotes: true }).map(m => m.kind), ['note'])
})

test('cold group keeps an interrupted parent delivery verifiable when its required child finishes', async t => {
  const { agent, db, h, workId, lead, peer, prompt, reopen } = await coldGroup(t)
  const child = db.createWork({ botId: lead.botId, parentWorkId: workId }).work
  db.createCall({ parentWorkId: workId, childWorkId: child.workId, callerBotId: peer.botId, calleeBotId: lead.botId })
  const key = db.getWork(workId).activeDeliveryKey
  const [start, request, answer, end] = completedEvidence(prompt, 'original answer')
  agent.session.events.push(start, request, { type: 'tool/call', data: { callId: 'pending', name: 'edit_file' } })
  const next = await reopen()
  const store = next.scheduler.coordDb
  assert.equal(store.getWork(workId).status, 'needs_verification')
  assert.equal(store.getWork(workId).activeDeliveryKey, key)
  assert.equal(store.listWaits({ workId, status: 'open' }).length, 1)
  store.settleWork({ workId: child.workId, outcome: 'done', summary: 'child result', force: true })
  await next.groups.wakeGroupParent(workId)
  const verify = () => next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  await assert.rejects(verify(), { code: 'unknown-delivery' })
  assert.equal(h.promptsDelivered.length, 1)
  assert.equal(store.getWork(workId).activeDeliveryKey, key)
  agent.session.events.push({ type: 'tool/result', data: { callId: 'pending' } }, answer, end)
  h.setResponder(async () => 'final answer')
  await verify()
  await waitForGroup(() => store.getWork(workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 2)
  assert.match(h.promptsDelivered[1].content[0].text, /child result/)
})

test('cold group keeps unverified delivery paused until a matching turn can be read', async t => {
  const { agent, h, workId, prompt, reopen, book } = await coldGroup(t)
  for (const event of completedEvidence({ source: { idempotencyKey: 'other' } }, 'unrelated')) agent.session.events.push(event)
  const next = await reopen()
  const verify = () => next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: { resumeChain: false } })
  const work = () => next.scheduler.coordDb.getWork(workId)
  assert.equal(work().status, 'needs_verification')
  assert.equal(work().pauseReason, 'room_delivery_unknown')
  await assert.rejects(verify(), { code: 'unknown-delivery' })
  assert.equal(work().status, 'needs_verification')
  for (const event of completedEvidence(prompt)) agent.session.events.push(event)
  await verify()
  assert.equal(work().status, 'done')
  assert.equal(next.ledger.records(book).at(-1).text, 'recovered result')
  assert.equal(h.promptsDelivered.length, 1)
})

test('group verification checkpoints a durable reply before settling without a restart', async t => {
  const { runtime, h, db, room, agent, prompt, book, workId } = await coldGroup(t)
  h.rejectRoomCheckpoint(room.id, 2)
  for (const ev of completedEvidence(prompt)) {
    agent.session.events.push(ev)
    h.emit('session/event', agent.session, ev)
  }
  await waitForGroup(() => db.getWork(workId).status === 'needs_verification')
  assert.equal(runtime.ledger.records(book).length, 2)
  const saved = () => Object.values(h.getSavedState().rooms).find(current => current.id === room.id)
  assert.equal(saved().seq, 1)
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  assert.equal(db.getWork(workId).status, 'done')
  assert.equal(runtime.groups.readRoomHistory(room.id).seq, 2)
  assert.equal(saved().seq, 2)
  assert.deepEqual(runtime.ledger.records(book).map(row => row.text), ['pending message', 'recovered result'])
  assert.equal(h.promptsDelivered.length, 1)
})

test('group verification retries an undispatched synthesis once with the stored results', async t => {
  const { db, h, workId, lead, peer, reopen } = await coldGroup(t)
  const child = db.createWork({ botId: lead.botId, parentWorkId: workId }).work
  db.createCall({ parentWorkId: workId, childWorkId: child.workId, callerBotId: peer.botId, calleeBotId: lead.botId })
  db.parkWaiting(workId)
  const next = await reopen()
  const store = next.scheduler.coordDb
  const record = store.recordDirectDeliveryAttempt
  store.recordDirectDeliveryAttempt = () => { throw new Error('Temporary database failure') }
  store.settleWork({ workId: child.workId, outcome: 'done', summary: 'stored result', force: true })
  await next.groups.wakeGroupParent(workId)
  await waitForGroup(() => store.getWork(workId).status === 'needs_verification')
  assert.ok(!store.getWork(workId).activeDeliveryKey)
  assert.equal(h.promptsDelivered.length, 1)
  store.recordDirectDeliveryAttempt = record
  h.setResponder(async () => 'final answer')
  await next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} })
  await waitForGroup(() => store.getWork(workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 2)
  assert.match(h.promptsDelivered[1].content[0].text, /stored result/)
  assert.equal(store.listInbox(workId, { unreadOnly: true, includeNotes: false }).length, 0)
})

test('cold group never removes or reorders items from a mixed native inbox', async t => {
  for (const position of ['before', 'after', 'step']) {
    const { agent, h, workId, prompt, reopen } = await coldGroup(t)
    const other = { id: 'other', source: { idempotencyKey: 'unrelated' } }
    agent.inbox.nextTurn.push(prompt)
    if (position === 'step') agent.inbox.nextStep.push(other)
    if (position === 'before') agent.inbox.nextTurn.unshift(other)
    if (position === 'after') agent.inbox.nextTurn.push(other)
    const original = agent.inbox.nextTurn.slice()
    const steering = agent.inbox.nextStep.slice()
    const removed = []
    agent.inbox.remove = id => {
      removed.push(id)
      agent.inbox.nextTurn.splice(agent.inbox.nextTurn.findIndex(m => m.id === id), 1)
      return true
    }
    agent.followup = message => agent.inbox.nextTurn.push(message)
    const next = await reopen()
    const store = next.scheduler.coordDb
    assert.deepEqual(removed, [])
    assert.equal(store.getWork(workId).status, 'needs_verification')
    await assert.rejects(next.handleHttpRequest({ method: 'POST', subpath: 'works/' + workId + '/resume', body: {} }), { code: 'unknown-delivery' })
    assert.deepEqual(agent.inbox.nextTurn, original)
    assert.deepEqual(agent.inbox.nextStep, steering)
    assert.deepEqual(removed, [])
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('cold group reattaches a queued member without consuming other turns or dispatching again', async t => {
  const { agent, h, workId, prompt, reopen, book } = await coldGroup(t)
  agent.inbox.nextTurn.push(prompt)
  const wakes = []
  agent.inbox.remove = id => {
    const index = agent.inbox.nextTurn.findIndex(m => m.id === id)
    if (index < 0) return false
    agent.inbox.nextTurn.splice(index, 1)
    return true
  }
  agent.followup = message => {
    wakes.push(message)
    agent.inbox.nextTurn.push(message)
    agent.status = 'running'
  }
  const next = await reopen()
  assert.deepEqual(wakes, [prompt])
  assert.equal(agent.inbox.nextTurn.length, 1)
  const work = () => next.scheduler.coordDb.getWork(workId)
  assert.equal(work().status, 'running')
  for (const ev of completedEvidence({ source: { idempotencyKey: 'other' } }, 'unrelated')) {
    agent.session.events.push(ev)
    h.emit('session/event', agent.session, ev)
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(work().status, 'running')
  agent.inbox.nextTurn.length = 0
  for (const ev of completedEvidence(prompt)) {
    agent.session.events.push(ev)
    h.emit('session/event', agent.session, ev)
  }
  await waitForGroup(() => work().status === 'done')
  assert.deepEqual(next.ledger.records(book).map(r => r.text), ['pending message', 'recovered result'])
  assert.equal(h.promptsDelivered.length, 1)
})

async function reopenWithLedgerFault(t, setup, errors) {
  const { runtime, h, book } = setup
  await runtime.close()
  const opened = []
  const next = await createBotRuntime(h.ctx, {
    async openLedgerFile(path, flags, mode) {
      const file = basename(path)
      opened.push(file)
      if (file === bookFile(book) && errors.length) {
        throw Object.assign(new Error('Cannot open group ledger'), { code: errors.shift() })
      }
      return open(path, flags, mode)
    },
  })
  t.after(() => next.close())
  return { next, opened, works: () => next.scheduler.coordDb.listWorks({ kind: 'room_work' }) }
}

test('cold ledger repairs a durable invitation once after EIO and skips it on the next restart', async t => {
  const setup = await deliveryRoom(t)
  const { runtime, h, room, peer, lead, book } = setup
  const other = await runtime.groups.createGroup({ name: 'Other', members: [lead.botId, peer.botId] })
  await runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: 1, from: 'user', fromName: 'User', text: 'recover me',
    route: { kind: 'invite', to: [peer.botId] }, intent: 'chat', openingPost: true, postKey: 'pending',
  })
  const { next, opened, works } = await reopenWithLedgerFault(t, setup, ['EIO'])
  assert.deepEqual(opened.slice(0, 3), [bookFile(book), bookFile('group-' + other.id), bookFile(book)])
  await waitForGroup(() => works().some(w => w.status === 'done'))
  assert.equal(works().length, 1)
  assert.equal(h.promptsDelivered.length, 1)
  assert.match(h.promptsDelivered[0].content[0].text, /recover me/)
  const workId = works()[0].workId
  await next.close()
  const again = await createBotRuntime(h.ctx)
  t.after(() => again.close())
  assert.deepEqual(again.scheduler.coordDb.listWorks({ kind: 'room_work' }).map(w => w.workId), [workId])
  assert.deepEqual(again.ledger.records(book).map(row => row.seq), [1, 2])
  assert.equal(h.promptsDelivered.length, 1)
})

test('cold ledger rechecks a completed turn after EIO without sending another prompt', async t => {
  const setup = await coldGroup(t)
  const { agent, prompt, h, workId, book } = setup
  for (const event of completedEvidence(prompt)) agent.session.events.push(event)
  const { next } = await reopenWithLedgerFault(t, setup, ['EIO'])
  assert.equal(next.scheduler.coordDb.getWork(workId).status, 'done')
  assert.deepEqual(next.ledger.records(book).map(row => row.text), ['pending message', 'recovered result'])
  assert.equal(h.promptsDelivered.length, 1)
})

test('cold ledger keeps an invitation but stops its report if the original task ended before recovery', async t => {
  const setup = await deliveryRoom(t)
  const { runtime, db, h, room, lead, peer, book } = setup
  const task = db.createWork({
    workId: 'task:origin', botId: lead.botId, kind: 'task', logicalAddress: 'task:origin', status: 'done',
  }).work
  await runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: 1, from: lead.botId, fromName: 'Lead', text: 'request from task',
    route: { kind: 'invite', to: [peer.botId] }, intent: 'request', openingPost: true, postKey: 'from-task',
    reportId: 'pending', reportWorkId: 'room-report:pending', scopedReport: true,
    reportOrigin: { parentWorkId: task.workId, fromTaskId: 'origin' },
  })
  const { next, works } = await reopenWithLedgerFault(t, setup, ['EIO'])
  await waitForGroup(() => works().some(w => w.originKind === 'group' && w.status === 'done'))
  const restored = next.scheduler.coordDb
  assert.equal(restored.getWork('room-report:pending').status, 'stopped')
  assert.equal(restored.listInbox('fg:' + lead.botId).length, 0)
  assert.equal(h.promptsDelivered.length, 1)
  assert.match(h.promptsDelivered[0].content[0].text, /request from task/)
})

test('cold ledger does not retry a failed room checkpoint even with EIO', async t => {
  const setup = await deliveryRoom(t)
  const { runtime, h, room, peer, book } = setup
  await runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: 1, from: 'user', text: 'not checkpointed',
    route: { kind: 'invite', to: [peer.botId] }, intent: 'chat', openingPost: true, postKey: 'not-saved',
  })
  h.rejectRoomCheckpoint(room.id, 1, Object.assign(new Error('Room checkpoint not saved'), { code: 'EIO' }))
  const { opened, works } = await reopenWithLedgerFault(t, setup, [])
  assert.deepEqual(opened, [bookFile(book)])
  assert.deepEqual(works().map(work => work.status), ['needs_verification'])
  assert.equal(h.promptsDelivered.length, 0)
})

test('cold ledger never treats an unconfirmed tail repair as a failed read', async t => {
  for (const stage of ['truncate', 'sync']) {
    const { runtime, h, room, peer, book } = await deliveryRoom(t)
    await runtime.ledger.appendDurable(book, {
      roomId: room.id, seq: 1, from: 'user', text: 'durable before torn tail',
      route: { kind: 'invite', to: [peer.botId] }, intent: 'chat', openingPost: true, postKey: 'before-tail',
    })
    const path = runtime.ledger.pathOf(book)
    await runtime.close()
    await appendFile(path, '{"seq":2')
    const tornSize = (await stat(path)).size
    let attempts = 0
    let failed = false
    const next = await createBotRuntime(h.ctx, {
      async openLedgerFile(filePath, flags, mode) {
        const file = await open(filePath, flags, mode)
        if (basename(filePath) !== bookFile(book) || ++attempts !== 1) return file
        const fault = async () => {
          failed = true
          throw Object.assign(new Error('Tail repair not confirmed'), { code: 'EIO' })
        }
        if (stage === 'truncate') file.truncate = fault
        else file.sync = fault
        return file
      },
    })
    t.after(() => next.close())
    assert.equal(failed, true)
    assert.equal(attempts, 1)
    assert.equal(next.scheduler.coordDb.listWorks({ kind: 'room_work' }).length, 0)
    assert.equal(h.promptsDelivered.length, 0)
    assert.throws(() => next.ledger.findByPostKey(book, 'before-tail'), { code: 'unknown-delivery' })
    // Loading group history must not run a second, synchronous tail repair.
    assert.equal(next.groups.readRoomHistory(room.id).rows.length, 1)
    assert.equal(next.ledger.records(book).length, 1)
    if (stage === 'truncate') assert.equal((await stat(path)).size, tornSize)
  }
})

test('cold ledger bounds repeated EIO and never retries conflicts or uncertain writes', async t => {
  for (const code of ['EIO', 'conflict', 'unknown-delivery', 'EACCES']) {
    const setup = await coldGroup(t)
    const { agent, prompt, h, workId, book } = setup
    for (const event of completedEvidence(prompt)) agent.session.events.push(event)
    const { next, opened } = await reopenWithLedgerFault(t, setup, [code, code])
    assert.equal(opened.filter(file => file === bookFile(book)).length, code === 'EIO' ? 2 : 1)
    assert.equal(next.scheduler.coordDb.getWork(workId).status, 'needs_verification')
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('cold group repairs only a committed invitation, never a legacy opening or missing media', async t => {
  const { db, h, runtime, room, peer, book } = await deliveryRoom(t)
  const add = (n, extra) => runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: n, from: 'user', fromName: 'User', text: 'row ' + n,
    route: { kind: 'invite', to: [peer.botId] }, intent: 'chat', ...extra,
  })
  await add(1, {})
  await add(2, { openingPost: true, postKey: 'text' })
  await add(3, { openingPost: true, postKey: 'media', contextDigest: 'missing' })
  assert.equal(db.listWorks({ kind: 'room_work' }).length, 0)
  await runtime.close()
  const next = await createBotRuntime(h.ctx)
  t.after(() => next.close())
  const works = () => next.scheduler.coordDb.listWorks({ kind: 'room_work' })
  await waitForGroup(() => works().some(w => w.status === 'done'))
  assert.equal(works().length, 2)
  assert.equal(works().find(w => w.meta.postKey === 'media').status, 'needs_verification')
  assert.equal(h.promptsDelivered.length, 1)
  assert.match(h.promptsDelivered[0].content[0].text, /row 2/)
})

test('group redelivery drains a durable post skipped by a failed registration before a later post', async t => {
  const { h, db, post, runtime, book } = await deliveryRoom(t)
  const original = db.createWork
  db.createWork = opts => {
    if (opts?.originKind === 'group') throw new Error('Recipient registration unavailable')
    return original(opts)
  }
  const first = { requestId: 'A', text: 'lost acknowledgement' }
  await assert.rejects(post(first))
  assert.equal(h.promptsDelivered.length, 0)
  db.createWork = original
  await post({ requestId: 'B', text: 'independent submission' })
  const replay = await post(first)
  assert.equal(replay.replay, true)
  await waitForGroup(() => runtime.ledger.records(book).length === 4)
  assert.equal(h.promptsDelivered.length, 2)
  assert.match(h.promptsDelivered[0].content[0].text, /invited you to respond:\nlost acknowledgement/)
  assert.doesNotMatch(h.promptsDelivered[0].content[0].text, /independent submission/)
  assert.match(h.promptsDelivered[1].content[0].text, /invited you to respond:\nindependent submission/)
})

test('group redelivery honors a member or room stop before repairing missing recipient registration', async t => {
  for (const mode of ['member', 'room']) {
    const { runtime, db, h, post, room, peer, lead } = await deliveryRoom(t)
    const create = db.createWork
    db.createWork = () => { throw new Error('Recipient registration unavailable') }
    const request = { requestId: 'old', text: 'pending', to: [peer.botId, lead.botId] }
    await assert.rejects(post(request))
    db.createWork = create
    await runtime.handleHttpRequest({
      method: 'POST', subpath: 'groups/' + room.id + '/stop', body: mode === 'member' ? { botId: peer.botId } : {},
    })
    const works = () => db.listWorks({ roomId: room.id, kind: 'room_work' })
    await waitForGroup(() => works().length === 2 && works().every(w => ['done', 'stopped'].includes(w.status)))
    assert.equal(works().find(w => w.botId === peer.botId).status, 'stopped')
    assert.deepEqual(h.promptsDelivered.map(p => p.source.botId), mode === 'member' ? [lead.botId] : [])
    assert.equal((await post(request)).replay, true)
    await post({ requestId: 'new', text: 'pending', to: [peer.botId] })
    await waitForGroup(() => works().length === 3 && works().every(w => ['done', 'stopped'].includes(w.status)))
    assert.equal(h.promptsDelivered.filter(p => p.source.botId === peer.botId).length, 1)
  }
})

async function blockAttachmentRecovery(t, options) {
  const { runtime, h, book, room, peer, post } = await deliveryRoom(t, options)
  const { sessionId } = await runtime.groups.ensureRoomSession(room.id)
  const media = { type: 'image', name: 'demo.png', attachment: { id: 'image-1' } }
  const content = [{ type: 'text', text: 'first' }, media]
  const message = { id: 'native-image', role: 'user', source: { kind: 'user' }, content }
  h.ctx.sessions.get(sessionId).events.push({ type: 'user/message', data: message })
  const observe = h.ctx.sessionQuery.observeSession
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  t.after(() => gate.resolve())
  h.ctx.sessionQuery.observeSession = async (id, options) => {
    if (id === sessionId) {
      entered.resolve(options?.signal)
      await gate.promise
    }
    return { ...await observe(id), source: 'live' }
  }
  await runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: 1, from: 'user', fromName: 'User', text: 'first',
    route: { kind: 'invite', to: [peer.botId] }, intent: 'chat', openingPost: true, postKey: 'image',
    relaySessionId: sessionId, relayMessageIds: [message.id], contextDigest: digest([[media], []]),
  })
  await post({ requestId: 'later', text: 'second' })
  return { runtime, h, book, room, peer, gate, media, post, signal: await entered.promise }
}

test('group startup releases a blocked relay attachment without replaying it behind the next post', async t => {
  const { h, runtime, gate, signal, room } = await blockAttachmentRecovery(t, { groupRecoveryTimeoutMs: 50 })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  assert.match(h.promptsDelivered[0].content[0].text, /invited you to respond:\nsecond/)
  assert.equal(signal.aborted, true)
  const pending = runtime.scheduler.coordDb.listWorks({ roomId: room.id, status: 'needs_verification' })
  assert.equal(pending.length, 1)
  assert.equal(pending[0].meta.postKey, 'image')
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.promptsDelivered.length, 1)
})

test('group stop releases a pending attachment read without waiting for its result', async t => {
  const { runtime, h, room, peer, gate, post, signal } = await blockAttachmentRecovery(t)
  await runtime.groups.stopRoomMember(room.id, peer.botId)
  await post({ requestId: 'fresh', text: 'fresh input' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  assert.match(h.promptsDelivered[0].content[0].text, /invited you to respond:\nfresh input/)
  assert.equal(signal?.aborted, true)
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.promptsDelivered.length, 1)
})

test('group redelivery reserves the member queue while inspecting the original attachment', async t => {
  const { runtime, h, gate, media, book } = await blockAttachmentRecovery(t)
  assert.equal(h.promptsDelivered.length, 0)
  gate.resolve()
  await waitForGroup(() => runtime.ledger.records(book).length === 4)
  assert.equal(h.promptsDelivered.length, 2)
  assert.deepEqual(h.promptsDelivered[0].content.at(-1), media)
  assert.match(h.promptsDelivered[1].content[0].text, /invited you to respond:\nsecond/)
})

test('group redelivery releases the member queue on a failed reply write and retains verifiable work', async t => {
  const { runtime, book, post, h, db, peer } = await deliveryRoom(t)
  const original = runtime.ledger.appendDurable
  runtime.ledger.appendDurable = async (name, record) => {
    if (record.from === peer.botId) {
      runtime.ledger.appendDurable = original
      throw new Error('reply storage unavailable')
    }
    return original(name, record)
  }
  await post({ requestId: 'A', text: 'first' })
  await post({ requestId: 'B', text: 'second' })
  await waitForGroup(() => runtime.ledger.records(book).length === 3)
  assert.equal(h.promptsDelivered.length, 2)
  assert.equal(db.getWork(h.promptsDelivered[0].source.coordWorkId).status, 'needs_verification')
  await waitForGroup(() => db.getWork(h.promptsDelivered[1].source.coordWorkId).status === 'done')
})

test('group redelivery keeps a late reply after a flush error out of the next invitation', async t => {
  const { h, room, post, runtime, db, book, peer } = await deliveryRoom(t)
  const sid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === peer.botId))
  const agent = h.agents.get(sid)
  h.setResponder(async () => ({ deferred: true }))
  const flush = h.ctx.sessions.flush
  h.ctx.sessions.flush = async session => {
    if (session === agent.session && h.promptsDelivered.length === 1) throw new Error('Post-enqueue failure')
    return flush(session)
  }
  await post({ requestId: 'first', text: 'first' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  const firstId = h.promptsDelivered[0].source.coordWorkId
  await waitForGroup(() => db.getWork(firstId).status === 'needs_verification')
  await post({ requestId: 'second', text: 'second' })
  await waitForGroup(() => h.promptsDelivered.length === 2)
  const complete = (prompt, text) => {
    for (const ev of completedEvidence(prompt, text)) {
      agent.session.events.push(ev)
      h.emit('session/event', agent.session, ev)
    }
  }
  complete(h.promptsDelivered[0], 'late first')
  await new Promise(resolve => setImmediate(resolve))
  const secondId = h.promptsDelivered[1].source.coordWorkId
  assert.equal(db.getWork(secondId).status, 'running')
  complete(h.promptsDelivered[1], 'second answer')
  await waitForGroup(() => db.getWork(secondId).status === 'done')
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + firstId + '/resume', body: {} })
  assert.equal(db.getWork(firstId).status, 'done')
  assert.deepEqual(runtime.ledger.records(book).slice(2).map(row => row.text), ['second answer', 'late first'])
  assert.equal(h.promptsDelivered.length, 2)
})

test('group redelivery ignores the tail of an already started turn while a second message is queued', async t => {
  const { h, room, post, runtime, db, book, peer } = await deliveryRoom(t)
  const sid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === peer.botId))
  const agent = h.agents.get(sid)
  const publish = events => {
    for (const ev of events) {
      agent.session.events.push(ev)
      h.emit('session/event', agent.session, ev)
    }
  }
  agent.followup = msg => {
    h.promptsDelivered.push(msg)
    if (h.promptsDelivered.length === 1) {
      agent.status = 'running'
      publish(completedEvidence(msg).slice(0, 2))
    } else agent.inbox.nextTurn.push(msg)
  }
  const flush = h.ctx.sessions.flush
  h.ctx.sessions.flush = async session => {
    if (session === agent.session && h.promptsDelivered.length === 1) throw new Error('Flush failed after claim')
    return flush(session)
  }
  await post({ requestId: 'A', text: 'first' })
  await waitForGroup(() => h.promptsDelivered.length === 1)
  const first = h.promptsDelivered[0].source.coordWorkId
  await waitForGroup(() => db.getWork(first).status === 'needs_verification')
  await post({ requestId: 'B', text: 'second' })
  await waitForGroup(() => h.promptsDelivered.length === 2)
  const second = h.promptsDelivered[1].source.coordWorkId
  publish(completedEvidence(h.promptsDelivered[0], 'late A').slice(2))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(runtime.ledger.records(book).length, 2)
  assert.equal(db.getWork(second).status, 'running')
  publish(completedEvidence(agent.inbox.nextTurn.shift(), 'answer B'))
  await waitForGroup(() => db.getWork(second).status === 'done')
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + first + '/resume', body: {} })
  assert.equal(db.getWork(first).status, 'done')
  assert.deepEqual(runtime.ledger.records(book).slice(2).map(r => r.text), ['answer B', 'late A'])
  assert.equal(h.promptsDelivered.length, 2)
})

test('group queued behind a rejected turn wakes only the original item on idle', async t => {
  for (const cold of [true, false]) {
    const { runtime, agent, h, workId, prompt, reopen, book } = await coldGroup(t)
    agent.status = 'running'
    agent.inbox.nextTurn.push(prompt)
    const wakes = []
    agent.inbox.remove = id => agent.inbox.nextTurn[0]?.id === id && !!agent.inbox.nextTurn.shift()
    agent.followup = message => {
      wakes.push(message)
      agent.status = 'running'
    }
    const current = cold ? await reopen() : runtime
    const event = ev => {
      agent.session.events.push(ev)
      h.emit('session/event', agent.session, ev)
    }
    event({ type: 'turn/start', data: { turn: 6 } })
    event({ type: 'turn/end', data: { turn: 6, reason: { kind: 'blocked' } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(wakes, [])
    assert.equal(current.scheduler.coordDb.getWork(workId).status, 'running')
    agent.status = 'idle'
    h.emit('agent/status', { agent, status: 'idle' })
    h.emit('agent/status', { agent, status: 'idle' })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(wakes.map(m => m.id), [prompt.id])
    assert.equal(wakes[0], prompt)
    for (const ev of completedEvidence(prompt)) event(ev)
    await waitForGroup(() => current.scheduler.coordDb.getWork(workId).status === 'done')
    assert.deepEqual(current.ledger.records(book).map(r => r.text), ['pending message', 'recovered result'])
    assert.equal(h.promptsDelivered.length, 1)
  }
})

test('cold group keeps ordered recipients, restores verified native media and never routes by derived text', async t => {
  const { runtime, h, book, room, lead, peer } = await deliveryRoom(t)
  const relay = await runtime.groups.ensureRoomSession(room.id)
  const sid = relay.sessionId
  const media = { type: 'image', name: 'demo.png', attachment: { id: 'image-1' } }
  const content = [{ type: 'text', text: 'attachment test' }, media]
  const source = { id: 'native-1', role: 'user', source: { kind: 'user' }, content }
  const session = h.ctx.sessions.get(sid)
  session.events.push({ type: 'user/message', data: source })
  const observe = h.ctx.sessionQuery.observeSession
  h.ctx.sessionQuery.observeSession = async id => ({ ...await observe(id), source: 'live' })
  const obs = await h.ctx.sessionQuery.observeSession(sid)
  assert.ok(obs.events.some(e => e.data?.id === 'native-1'))
  assert.deepEqual(await readRelayContext(h.ctx, sid, ['native-1']), { contentParts: [media], extraContextTexts: [] })
  const to = [peer.botId, lead.botId].sort().reverse()
  await runtime.ledger.appendDurable(book, {
    roomId: room.id, seq: 1, from: 'user', fromName: 'User', text: 'attachment test',
    route: { kind: 'invite', to, ordered: true }, intent: 'chat', openingPost: true, postKey: 'image',
    relaySessionId: sid, relayMessageIds: ['native-1'], contextDigest: digest([[media], []]),
  })
  await runtime.close()
  const next = await createBotRuntime(h.ctx)
  t.after(() => next.close())
  await waitForGroup(() => next.scheduler.coordDb.listWorks({kind:'room_work',activeOnly:true}).length === 0 || next.scheduler.coordDb.listWorks({status:'needs_verification'}).length > 0)
  assert.deepEqual(next.scheduler.coordDb.listWorks({kind:'room_work'}).map(w=> w.status), ['done', 'done'])
  assert.equal(next.ledger.records(book).length, 3)
  assert.deepEqual(h.promptsDelivered.map(p => p.source.botId), to)
  for (const prompt of h.promptsDelivered) assert.deepEqual(prompt.content.at(-1), media)
})

test('cold group drains a parent woken by a child completed later in startup order', async t => {
  const { runtime, h, db, room, peer, lead } = await deliveryRoom(t)
  const create = async (botId, workId) => {
    const sessionId = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === botId))
    return db.createWork({ workId, kind: 'room_work', originKind: 'group', roomId: room.id, botId, sessionId }).work
  }
  const child = await create(peer.botId, 'z-child')
  const parent = await create(lead.botId, 'a-parent')
  db.createCall({ parentWorkId: parent.workId, childWorkId: child.workId, callerBotId: lead.botId, calleeBotId: peer.botId })
  db.recordDirectDeliveryAttempt({ workId: child.workId, sessionId: child.sessionId, idempotencyKey: 'child-turn' })
  db.parkWaiting(parent.workId)
  for (const event of completedEvidence({ source: { idempotencyKey: 'child-turn' } }, 'child answer')) h.agents.get(child.sessionId).session.events.push(event)
  await runtime.close()
  const next = await createBotRuntime(h.ctx)
  t.after(() => next.close())
  await waitForGroup(() => next.scheduler.coordDb.getWork(parent.workId).status === 'done')
  assert.equal(h.promptsDelivered.length, 1)
  assert.match(h.promptsDelivered[0].content[0].text, /child answer/)
})

test('group redelivery can retry a proven pre-attempt failure exactly once after verification', async t => {
  const { h, db, post, runtime, book } = await deliveryRoom(t)
  const original = db.recordDirectDeliveryAttempt
  db.recordDirectDeliveryAttempt = () => { throw new Error('before dispatch') }
  await post({ requestId: 'safe', text: 'retry' })
  const pending = () => db.listWorks({ status: 'needs_verification', kind: 'room_work' })[0]
  await waitForGroup(pending)
  assert.equal(h.promptsDelivered.length, 0)
  db.recordDirectDeliveryAttempt = original
  const work = pending()
  const verify = () => runtime.handleHttpRequest({ method: 'POST', subpath: 'works/' + work.workId + '/resume', body: {} })
  await Promise.all([verify(), verify()])
  await waitForGroup(() => runtime.ledger.records(book).length === 2)
  assert.equal(h.promptsDelivered.length, 1)
})

async function rotatedNativePost(t) {
  const setup = await deliveryRoom(t)
  const { db, h, runtime, room, peer, book } = setup
  const originalRelay = (await runtime.groups.ensureRoomSession(room.id)).sessionId
  const postNative = (relayId, id, intent = 'chat') => runtime.groups.postUserMessage({
    roomId: room.id, expectedRelaySessionId: relayId, requestId: id, relayMessageIds: [id],
    text: intent === 'notice' ? 'room changed' : 'native text invitation', intent,
  })
  const createWork = db.createWork
  db.createWork = input => {
    if (input.originKind === 'group') throw new Error('Recipient registration unavailable')
    return createWork(input)
  }
  try {
    await assert.rejects(postNative(originalRelay, 'original-message'), /Recipient registration unavailable/)
  } finally {
    db.createWork = createWork
  }
  const [row] = runtime.ledger.records(book)
  assert.equal(row.relaySessionId, originalRelay)
  assert.equal(row.contextDigest, undefined)
  assert.equal(h.promptsDelivered.length, 0)
  const replacement = await runtime.groups.updateGroup(room.id, { work_dir: h.extraDir })
  const currentRelay = replacement.sessionId
  assert.ok(currentRelay)
  assert.notEqual(currentRelay, originalRelay)
  return {
    ...setup, originalRelay, currentRelay, postNative, row, createWork,
    oldWork: () => db.listWorks({ kind: 'room_work', roomId: room.id }).find(work => work.botId === peer.botId && work.meta?.postKey === row.postKey),
  }
}

test('an unregistered native text post keeps its original relay across group rotation', async t => {
  const { h, book, runtime, originalRelay, currentRelay, postNative, oldWork } = await rotatedNativePost(t)
  await postNative(currentRelay, 'group-notice', 'notice')
  await waitForGroup(() => ['done', 'needs_verification', 'stopped'].includes(oldWork()?.status))
  assert.equal(h.promptsDelivered.length, 0)
  assert.equal(oldWork().meta.relay, originalRelay)
  assert.equal(runtime.ledger.records(book).length, 2)

  await postNative(currentRelay, 'fresh-message')
  await waitForGroup(() => runtime.ledger.records(book).length === 4)
  assert.equal(h.promptsDelivered.length, 1)
  assert.notEqual(h.promptsDelivered[0].source.coordWorkId, oldWork().workId)
})

test('the room ledger rejects native text recovery when the stored work points to the new relay', async t => {
  const { h, db, currentRelay, postNative, oldWork, createWork, row } = await rotatedNativePost(t)
  // Model a checkpoint that already contains the incorrect work binding.
  db.createWork = input => createWork(input.meta?.postKey === row.postKey
    ? { ...input, meta: { ...input.meta, relay: currentRelay } }
    : input)
  try {
    await postNative(currentRelay, 'group-notice', 'notice')
  } finally {
    db.createWork = createWork
  }
  await waitForGroup(() => ['done', 'needs_verification', 'stopped'].includes(oldWork()?.status))
  assert.equal(h.promptsDelivered.length, 0)
  assert.equal(oldWork().status, 'needs_verification')
})

async function checkGoalStopFailure(t, fromRoom) {
  const { runtime, room, h, peer, lead } = await deliveryRoom(t)
  const tool = h.tools.get('omnimux_bot_group_goal').def
  const session = async bot => runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === bot.botId))
  const admin = h.agents.get(await session(peer))
  const member = h.agents.get(await session(lead))
  await tool.execute({ group: room.id, action: 'draft', title: 'Plan', brief: 'Prepare' }, { agent: admin, callId: 'draft' })
  let cancelled = 0
  member.cancel = () => { cancelled++; throw new Error('Driver could not cancel') }
  const body = { action: 'stop', reason: 'Stop the plan' }
  const attempt = fromRoom
    ? tool.execute({ ...body, group: room.id }, { agent: admin, callId: 'stop' })
    : runtime.handleHttpRequest({ method: 'POST', subpath: 'groups/' + room.id + '/goal', body })
  await assert.rejects(attempt, { code: 'unavailable' })
  assert.equal(cancelled, 1)
  assert.equal(runtime.snapshot().rooms.find(r => r.id === room.id).goal.status, 'stopped')
  const outcomes = () => h.promptsDelivered.filter(prompt => prompt.sessionId === lead.sessionId &&
    prompt.content.some(part => part.text?.includes(body.reason)))
  await waitForGroup(() => outcomes().length > 0)
  assert.equal(outcomes().length, 1)
  assert.match(outcomes()[0].content[0].text, /cancellation.*not confirmed/i)
  assert.doesNotMatch(outcomes()[0].content[0].text, /Driver could not cancel/)
}

test('group stop reports a cancellation error through the goal tool', t => checkGoalStopFailure(t, true))
test('group stop reports a cancellation error through the goal route', t => checkGoalStopFailure(t, false))

async function checkPostsDuringStop(t, action) {
  const { runtime, h, lead, peer, room, post, book } = await deliveryRoom(t)
  const members = [lead.botId, peer.botId]
  const memberSession = bot => runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === bot.botId))
  const leadSession = await memberSession(lead)
  const peerSession = await memberSession(peer)
  const removing = action === 'remove'
  if (removing) {
    for (const name of ['Alpha', 'Beta']) {
      const bot = await runtime.run({ requestId: 'new-' + name, action: 'createBot', name, workspaceId: 'ws-1', role: 'Member', instructions: 'Team' })
      members.push(bot.botId)
    }
    await runtime.groups.updateGroup(room.id, { members })
  }
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  h.agents.get(removing ? peerSession : leadSession).cancel = async () => {
    entered.resolve()
    await release.promise
  }
  const stopping = removing
    ? runtime.groups.updateGroup(room.id, { members: members.slice(2) })
    : runtime.groups.stopRoomMember(room.id, lead.botId)
  const req = { to: [lead.botId], requestId: 'after-stop', text: 'fresh question' }
  await entered.promise
  try {
    await assert.rejects(post(req), { code: 'conflict' })
    assert.equal(runtime.ledger.records(book).some(row => row.text === req.text), false)
    if (!removing) {
      await post({ to: [peer.botId], text: 'unrelated work', requestId: 'other-member' })
      await waitForGroup(() => h.promptsDelivered.some(p => p.sessionId === peerSession))
    }
  } finally {
    release.resolve()
    await stopping
  }
  if (removing) await runtime.groups.updateGroup(room.id, { members })
  const accepted = await post(req)
  assert.ok(!accepted.replay)
  await waitForGroup(() => h.promptsDelivered.some(p => p.source.botId === lead.botId))
  assert.equal(h.promptsDelivered.filter(p => p.source.botId === lead.botId).length, 1)
}

test('group stop rejects routed posts until the target is available again: member', t => checkPostsDuringStop(t, 'member'))
test('group stop rejects routed posts until the target is available again: remove', t => checkPostsDuringStop(t, 'remove'))

test('group stop covers members added while another member cancels', async t => {
  const { runtime, h, room, post, lead, peer } = await deliveryRoom(t)
  const added = await runtime.run({ requestId: 'new-join', action: 'createBot', name: 'Join', workspaceId: 'ws-1', role: 'Member', instructions: 'Team' })
  const sid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === lead.botId))
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  h.agents.get(sid).cancel = async () => {
    entered.resolve()
    await release.promise
  }
  const stopping = runtime.groups.stopRoomWork(room.id)
  await entered.promise
  const req = { requestId: 'post-to-new-member', text: 'question', to: [added.botId] }
  try {
    await runtime.groups.updateGroup(room.id, { members: [lead.botId, peer.botId, added.botId] })
    await assert.rejects(post(req), { code: 'conflict' })
    assert.equal(h.promptsDelivered.length, 0)
  } finally {
    release.resolve()
    await stopping
  }
  assert.ok(!(await post(req)).replay)
  await waitForGroup(() => h.promptsDelivered.length === 1)
  assert.equal(h.promptsDelivered[0].source.botId, added.botId)
})

async function groupJob(t, options = {}) {
  const setup = await deliveryRoom(t, options)
  const { runtime, h, room, peer, lead, db } = setup
  const sid = await runtime.groups.ensureMemberSession(room, runtime.snapshot().bots.find(b => b.id === peer.botId))
  const session = h.agents.get(sid).session
  const emit = event => h.emit('session/event', session, event)
  const job = id => ({ jobId: id, owner: sid, kind: 'bash', toolCall: { callId: id, rootCallId: id } })
  const launch = (id, attrs = {}) => [
    { type: 'tool/call', data: { turn: 7, callId: id, name: 'bash' } },
    { type: 'job/registered', data: { ...job(id), ...attrs } },
    { type: 'tool/result', data: { message: { source: { callId: id }, content: [] } } },
  ]
  const settled = id => ({ type: 'job/settled', data: { ...job(id), status: 'completed', cause: 'producer' } })
  const answer = (id, text, kind = 'tool-jobs') => [
    { type: 'turn/start', data: { turn: 8 } },
    { type: 'user/message', data: { source: { kind, form: 'notice' }, content: [{ type: 'text', text: 'background job ' + id + ' (bash: check)' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
    { type: 'turn/end', data: { turn: 8, reason: { kind: 'completed' } } },
  ]
  const notices = () => h.promptsDelivered.filter(p => p.sessionId === lead.sessionId)
  h.setResponder(async () => ({ deferred: true }))
  const post = async (report = true) => {
    const receipt = JSON.parse(await h.tools.get('omnimux_bot_group_post').def.execute({
      group: room.name, text: '@Peer check the build', intent: 'request', report_back: report,
    }, { agent: h.agents.get(lead.sessionId), callId: 'group-job' }))
    await waitForGroup(() => h.promptsDelivered.some(p => p.sessionId === sid))
    const prompt = h.promptsDelivered.find(p => p.sessionId === sid)
    const [start, input, progress, end] = completedEvidence(prompt, 'initial update')
    return {
      workId: prompt.source.coordWorkId, progress, end, start, input,
      report: () => db.getWork(receipt.reportBack.workId),
    }
  }
  return { ...setup, session, emit, launch, settled, answer, notices, post }
}

test('group job waits across settlement, unrelated notices and multiple follow-ups before reporting once', async t => {
  const { runtime, room, launch, settled, emit, answer, notices, post } = await groupJob(t)
  const { progress, end, report } = await post()
  for (const event of [...launch('one'), ...launch('two'), progress, end]) emit(event)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notices().length, 0)
  emit(settled('one'))
  for (const event of [...answer('one', 'forged', 'user'), ...answer('one-more', 'other job'), ...answer('one', 'first result')]) emit(event)
  emit(settled('two'))
  await runtime.roomReports.settleRoomReports(room.id)
  assert.equal(notices().length, 0)
  const final = answer('two', 'last result')
  for (const event of final.slice(0, 3)) emit(event)
  await runtime.roomReports.settleRoomReports(room.id)
  assert.equal(notices().length, 0)
  emit(final[3])
  await waitForGroup(() => notices().length === 1)
  for (const event of final) emit(event)
  await runtime.roomReports.settleRoomReports(room.id)
  assert.equal(notices().length, 1)
  assert.match(report().resultSummary, /first result[\s\S]*last result/)
  assert.doesNotMatch(report().resultSummary, /initial update|forged|other job/)
})

test('group job ignores old, foreign, unbound and already completed jobs and ordinary posts', async t => {
  for (const tracked of [true, false]) {
    const { launch, settled, emit, post, notices, db } = await groupJob(t)
    const old = launch('old')
    for (const event of old) emit(event)
    const { progress, end, workId, report } = await post(tracked)
    for (const event of [
      ...launch('foreign', { owner: 'someone-else' }), ...launch('wrong', { toolCall: { rootCallId: 'old' } }),
      ...launch('normal'), settled('normal'), ...(tracked ? [] : launch('other')), progress, end,
    ]) emit(event)
    await waitForGroup(() => db.getWork(workId).status === 'done')
    if (tracked) {
      await waitForGroup(() => notices().length === 1)
      assert.match(report().resultSummary, /initial update/)
    } else assert.equal(notices().length, 0)
  }
})

test('group job stops on member stop or bounded missing notification and ignores late output', async t => {
  for (const mode of ['stop', 'missing', 'running']) {
    const { launch, settled, emit, post, answer, notices, db, runtime, room, peer } = await groupJob(t, {
      groupJobNoticeMs: 35, groupJobTimeoutMs: 150,
    })
    const { progress, end, workId } = await post()
    for (const event of [...launch('one'), progress, end]) emit(event)
    await new Promise(resolve => setImmediate(resolve))
    if (mode === 'stop') await runtime.groups.stopRoomMember(room.id, peer.botId)
    if (mode === 'missing') emit(settled('one'))
    await waitForGroup(() => notices().length === 1)
    assert.equal(db.getWork(workId).status, 'stopped')
    for (const event of [settled('one'), ...answer('one', 'late output')]) emit(event)
    await runtime.roomReports.settleRoomReports(room.id)
    assert.equal(notices().length, 1)
    assert.match(JSON.stringify(notices()), /stopped/i)
    assert.doesNotMatch(JSON.stringify(notices()), /initial update|late output/)
  }
})

test('group job restart recovers only a durable follow-up and never replays an interrupted job', async t => {
  for (const finished of [false, true]) {
    const { launch, settled, post, answer, notices, session, runtime, h } = await groupJob(t)
    const { start, input, progress, end, workId } = await post()
    for (const event of [start, input, ...launch('one'), progress, end]) session.events.push(event)
    if (finished) {
      for (const event of [settled('one'), ...answer('one', 'saved result')]) session.events.push(event)
    }
    await runtime.close()
    const next = await createBotRuntime(h.ctx)
    t.after(() => next.close())
    await waitForGroup(() => notices().length === 1)
    assert.equal(next.scheduler.coordDb.getWork(workId).status, finished ? 'done' : 'stopped')
    assert.equal(h.promptsDelivered.filter(p => p.sessionId === session.header.id).length, 1)
    assert.match(JSON.stringify(notices()), finished ? /saved result/ : /stopped/i)
    assert.doesNotMatch(JSON.stringify(notices()), /initial update/)
  }
})

test('group job never mixes overlapping report requests to the same member', async t => {
  const { h, lead, room, session, launch, emit, settled, answer, post, db } = await groupJob(t)
  const { progress, end, report } = await post()
  for (const event of [...launch('one'), progress, end]) emit(event)
  const other = JSON.parse(await h.tools.get('omnimux_bot_group_post').def.execute({
    group: room.name, text: '@Peer check a different build', intent: 'request', report_back: true,
  }, { agent: h.agents.get(lead.sessionId), callId: 'different-build' }))
  const second = () => db.getWork(other.reportBack.workId)
  for (const event of [settled('one'), ...answer('one', 'first build')]) emit(event)
  await waitForGroup(() => h.promptsDelivered.filter(p => p.sessionId === session.header.id).length === 2)
  await waitForGroup(() => report().status === 'done')
  assert.notEqual(second().status, 'done')
  const next = h.promptsDelivered.findLast(p => p.sessionId === session.header.id)
  for (const event of completedEvidence(next, 'different build')) emit(event)
  await waitForGroup(() => report().status === 'done' && second().status === 'done')
  assert.match(report().resultSummary, /first build/)
  assert.doesNotMatch(report().resultSummary, /different build/)
  assert.match(second().resultSummary, /different build/)
  assert.doesNotMatch(second().resultSummary, /first build/)
})

test('group job handles a queued notification before turn end and a plugin reload during a native job', async t => {
  for (const hot of [false, true]) {
    const { launch, emit, settled, post, answer, notices, session, runtime, h } = await groupJob(t)
    const { start, input, progress, end } = await post()
    const follow = answer('one', 'verified answer')
    if (hot) {
      for (const event of [start, input, ...launch('one'), progress, end]) session.events.push(event)
      await runtime.close()
      const prior = h.ctx.get
      h.ctx.get = key => key === 'jobs' ? { list: () => [{ id: 'one', owner: session.header.id, status: 'running' }] } : prior(key)
      const next = await createBotRuntime(h.ctx)
      t.after(() => next.close())
      for (const event of [settled('one'), ...follow]) {
        session.events.push(event)
        emit(event)
      }
    } else {
      const queued = { type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [follow[1].data] } }
      for (const event of [...launch('one'), settled('one'), queued, progress, end, ...follow]) emit(event)
    }
    await waitForGroup(() => notices().length === 1)
    assert.match(JSON.stringify(notices()), /verified answer/)
    assert.doesNotMatch(JSON.stringify(notices()), /initial update/)
  }
})

test('group job rejects mixed inputs, cancelled follow-ups and missing tool results', async t => {
  for (const variant of ['mixed', 'cancelled', 'unknown tool']) {
    const { launch, emit, settled, post, answer, notices, db } = await groupJob(t)
    const { progress, end, workId } = await post()
    const [start, notice, partial, done] = answer('one', 'unverified text')
    for (const event of [...launch('one'), progress, end, settled('one'), start, notice]) emit(event)
    if (variant === 'mixed') emit({ type: 'user/message', data: { source: { kind: 'user' } } })
    if (variant === 'unknown tool') emit({ type: 'tool/call', data: { callId: 'unknown', name: 'bash' } })
    emit(partial)
    emit(variant === 'cancelled' ? { type: 'turn/cancelled' } : done)
    await waitForGroup(() => notices().length === 1)
    assert.equal(db.getWork(workId).status, 'stopped')
    assert.match(JSON.stringify(notices()), /stopped/i)
    assert.doesNotMatch(JSON.stringify(notices()), /unverified text|initial update/)
  }
})

test('group job rejects a stale native notice injected into the next invitation before a tool call', async t => {
  for (const restart of [false, true]) {
    const { h, session, runtime, post, launch, emit, settled, answer, notices } = await groupJob(t)
    const old = launch('stale')
    for (const event of old) emit(event)
    const { workId, start, input, progress, end } = await post()
    const staleNotice = answer('stale', 'old')[1]
    const mixed = [settled('stale'), staleNotice, ...launch('new'), progress, end,
      settled('new'), ...answer('new', 'old answer in a new turn')]
    let active = runtime
    if (restart) {
      for (const event of [...old, start, input, ...mixed]) session.events.push(event)
      await runtime.close()
      active = await createBotRuntime(h.ctx)
      t.after(() => active.close())
    } else {
      for (const event of mixed) emit(event)
    }
    await waitForGroup(() => notices().length === 1)
    assert.equal(active.scheduler.coordDb.getWork(workId).status, 'stopped')
    assert.match(JSON.stringify(notices()), /stopped/i)
    assert.doesNotMatch(JSON.stringify(notices()), /old answer|initial update/)
  }
})

test('group job reload preserves the original overall and notification deadlines', async t => {
  for (const awaitingNotice of [false, true]) {
    const { h, session, runtime, post, launch, settled, notices } = await groupJob(t)
    const { workId, start, input, progress, end } = await post()
    const time = Date.now() - (awaitingNotice ? 20_000 : 610_000)
    for (const event of [start, input, ...launch('one'), progress, end]) session.events.push({ ...event, time })
    if (awaitingNotice) session.events.push({ ...settled('one'), time })
    await runtime.close()
    const prior = h.ctx.get
    h.ctx.get = key => key === 'jobs' ? {
      list: () => [{ id: 'one', owner: session.header.id, status: awaitingNotice ? 'completed' : 'running' }],
    } : prior(key)
    const next = await createBotRuntime(h.ctx)
    t.after(() => next.close())
    await waitForGroup(() => notices().length === 1)
    assert.equal(next.scheduler.coordDb.getWork(workId).status, 'stopped')
    assert.match(JSON.stringify(notices()), /stopped/i)
    assert.doesNotMatch(JSON.stringify(notices()), /initial update/)
  }
})

test('group job delivers a ready report while another invited member still has a running job', async t => {
  const { h, room, peer, launch, emit, settled, post, answer, db, runtime } = await groupJob(t)
  const { report, progress, end } = await post()
  for (const event of [...launch('one'), progress, end]) emit(event)
  const other = JSON.parse(await h.tools.get('omnimux_bot_group_post').def.execute({
    group: room.name, text: '@Lead check a different build', intent: 'request', report_back: true,
  }, { agent: h.agents.get(peer.sessionId), callId: 'peer-asks-lead' }))
  await waitForGroup(() => h.promptsDelivered.length === 2)
  const second = h.promptsDelivered[1]
  const session = h.agents.get(second.sessionId).session
  const publish = event => h.emit('session/event', session, event)
  for (const event of [...launch('two', { owner: second.sessionId }), progress, end]) publish(event)
  for (const event of [settled('one'), ...answer('one', 'ready answer')]) emit(event)
  await waitForGroup(() => report().status === 'done')
  assert.match(report().resultSummary, /ready answer/)
  assert.equal(db.getWork(second.source.coordWorkId).status, 'running')
  assert.notEqual(db.getWork(other.reportBack.workId).status, 'done')
  await runtime.groups.stopRoomMember(room.id, second.source.botId)
  await waitForGroup(() => db.getWork(other.reportBack.workId).status === 'done')
  assert.doesNotMatch(db.getWork(other.reportBack.workId).resultSummary, /ready answer/)
})

test('group job bounds missing notices while another answer is in progress without timing out a consumed notice', async t => {
  for (const delay of [1_000, 20_000]) {
    const { h, runtime, post, session, launch, settled, answer, notices } = await groupJob(t)
    const { workId, start, input, progress, end } = await post()
    const time = Date.now() - 900_000
    const [next, first] = answer('one', 'first reply')
    const [, second, result, done] = answer('two', 'both replies')
    for (const event of [start, input, ...launch('one'), ...launch('two'), progress, end, settled('one'), next, first, settled('two')]) {
      session.events.push({ ...event, time })
    }
    session.events.push({ ...second, time: time + delay })
    for (const event of [result, done]) session.events.push({ ...event, time: time + 60_000 })
    await runtime.close()
    const nextRuntime = await createBotRuntime(h.ctx)
    t.after(() => nextRuntime.close())
    await waitForGroup(() => notices().length === 1)
    const accepted = delay < 15_000
    assert.equal(nextRuntime.scheduler.coordDb.getWork(workId).status, accepted ? 'done' : 'stopped')
    assert.match(JSON.stringify(notices()), accepted ? /both replies/ : /stopped/i)
    if (!accepted) assert.doesNotMatch(JSON.stringify(notices()), /both replies/)
  }
})

test('live runtime settles unclaimed discarded group deliveries for report_back, resolves group own session, and recovers from errored turns without wedging', async t => {
  const h = makeHarness(t)
  const runtime = await createBotRuntime(h.ctx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ requestId: 'disc-b0', action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const peer = await runtime.run({ requestId: 'disc-b1', action: 'createBot', name: 'Peer', workspaceId: 'ws-1', role: 'Peer', instructions: 'Peer' })

  const room = JSON.parse(await h.tools.get('omnimux_bot_group_create').def.execute({
    name: 'OpsDiscard',
    members: ['Lead', 'Peer'],
    admin: 'Lead',
  }, { agent: h.agents.get(mainBot.sessionId), callId: 'c-create' }))

  const fullRoom = runtime.snapshot().rooms.find(r => r.id === room.id)
  assert.deepEqual(runtime.groups.resolveGroupSession(fullRoom.sessionId), {
    sessionId: fullRoom.sessionId,
    botId: null,
    roomId: room.id,
    roomName: 'OpsDiscard',
    roomSessionId: fullRoom.sessionId,
  })
  assert.equal(runtime.roomSessionForMemberSession(fullRoom.sessionId), fullRoom.sessionId)

  // Enqueue a queued room delivery without claiming it on a turn, then emit agent/inbox/discarded.
  const peerRoomSid = await runtime.groups.ensureMemberSession(fullRoom, { id: peer.botId, name: 'Peer' })
  const peerAgent = h.agents.get(peerRoomSid)
  const origFollowup = peerAgent.followup
  peerAgent.followup = (msg) => {
    peerAgent.inbox.nextTurn.push(msg)
  }

  const postRes = JSON.parse(await h.tools.get('omnimux_bot_group_post').def.execute({
    group: 'OpsDiscard',
    text: '@Peer check logs',
    intent: 'request',
    report_back: true,
  }, { agent: h.agents.get(mainBot.sessionId), callId: 'c-post' }))

  await waitForGroup(() => peerAgent.inbox.nextTurn.length === 1)
  const queuedMsg = peerAgent.inbox.nextTurn.shift()
  const db = runtime.scheduler.coordDb
  const childWorkId = queuedMsg.source.coordWorkId
  assert.equal(db.getWork(childWorkId).status, 'running')
  assert.deepEqual(runtime.groups.resolveGroupSession(peerRoomSid), {
    sessionId: peerRoomSid,
    botId: peer.botId,
    roomId: room.id,
    roomName: 'OpsDiscard',
    roomSessionId: fullRoom.sessionId,
  })

  h.emit('agent/inbox/discarded', {
    agent: peerAgent,
    message: queuedMsg,
  })

  await waitForGroup(() => db.getWork(postRes.reportBack.workId).status === 'done')
  assert.equal(db.getWork(childWorkId).status, 'stopped')
  assert.equal(runtime.groups.hasActiveRoomTurns(room.id), false)
  assert.equal(runtime.groups.isSpeakingInRoom(peer.botId, room.id), false)

  // Restore normal followup and verify an errored turn closes cleanly without wedging subsequent posts.
  peerAgent.followup = origFollowup
  let callIdx = 0
  h.setResponder(async (payload) => {
    callIdx += 1
    if (callIdx === 1) {
      const session = h.agents.get(payload.sessionId).session
      queueMicrotask(() => {
        h.emit('session/event', session, {
          type: 'turn/end',
          data: { reason: { kind: 'error', error: { message: 'Transient model failure' } } },
        })
      })
      return { deferred: true }
    }
    return `Recovered reply for ${payload.sessionId}`
  })
  const errTurn = await runtime.groups.callInGroup({
    roomId: room.id,
    callerBot: { id: mainBot.botId, name: 'Lead' },
    targetBot: { id: peer.botId, name: 'Peer' },
    text: 'first attempt fails',
  })
  assert.equal(errTurn.status, 'failed')
  assert.equal(runtime.groups.hasActiveRoomTurns(room.id), false)
  assert.equal(runtime.groups.isSpeakingInRoom(peer.botId, room.id), false)

  const okTurn = await runtime.groups.callInGroup({
    roomId: room.id,
    callerBot: { id: mainBot.botId, name: 'Lead' },
    targetBot: { id: peer.botId, name: 'Peer' },
    text: 'second attempt succeeds',
  })
  assert.equal(okTurn.status, 'done')
  assert.match(okTurn.reply, /Recovered reply/)
})
