import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createChatIndexService } from './chat-index.js'
import { readSessionHistoryPage } from './delivery.js'
import { createBotRuntime } from './index.js'

test('M4 chat-index FTS5 trigram, CJK bigram, tool call_id pagination, hidden/throughSeq bounds, and replacement stub skip', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-chat-index-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const state = {
    bots: {
      b1: {
        id: 'b1',
        name: 'Alpha',
        createdAt: 1000,
        sessionId: 's-cur',
        segments: [{ sessionId: 's-old', endedAt: 5000, hasNote: true }],
        tasks: [
          {
            id: 't1',
            title: 'Task1',
            status: 'running',
            sessionId: 's-task',
            segments: [],
            inheritedSegments: [{ sessionId: 's-old', throughSeq: 2, endedAt: 5000 }],
          },
        ],
      },
    },
    rooms: {},
    hiddenSessions: {},
  }

  const sessions = new Map([
    ['s-old', [
      { seq: 0, time: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Check 中文分词检索 pipeline' }], source: { kind: 'user' } } },
      { seq: 1, time: 2000, type: 'tool/call', data: { callId: 'call-1', name: 'read_file', arguments: { path: 'app.js' } } },
      { seq: 2, time: 2001, type: 'tool/result', data: { message: { toolCallId: 'call-1', ok: true, content: [{ type: 'text', text: `ToolLineAlpha\nToolLineBeta\n${['sk', '1234567890', 'abcdefghijklmnop'].join('-')}` }] } } },
      { seq: 3, time: 3000, type: 'user/message', data: { content: [{ type: 'text', text: 'Post-branch secret marker SHOULD_NOT_LEAK_TO_TASK' }], source: { kind: 'user' } } },
    ]],
    ['s-cur', [
      { seq: 0, time: 6000, type: 'user/message', data: { content: [{ type: 'text', text: 'Current part AlphaKeyword_XYZ' }], source: { kind: 'user' } } },
      { seq: 1, time: 6500, type: 'tool/result', data: { message: { toolCallId: 'call-pruned', ok: true, content: [{ type: 'text', text: '[pruned: replaced old tool output]' }] } }, surfaceOp: { op: 'replace' } },
    ]],
    ['s-task', [
      { seq: 0, time: 7000, type: 'user/message', data: { content: [{ type: 'text', text: 'Task session starts' }], source: { kind: 'user' } } },
    ]],
  ])

  const ctx = {
    sessionController: {
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const list = sessions.get(sessionId) ?? []
        return { records: list.map(ev => ({ event: ev })), hasMore: false }
      },
    },
  }

  const chatIndex = createChatIndexService(ctx, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    isBotSession: sid => ['s-old', 's-cur', 's-task'].includes(sid),
  })
  t.after(() => chatIndex.close())

  // Search across current + sealed parts using FTS5 trigram and CJK terms
  const ftsHit = await chatIndex.searchOwnChat('b1', 'AlphaKeyword_XYZ')
  assert.equal(ftsHit.every, true)
  assert.ok(ftsHit.lines.some(l => l.includes('AlphaKeyword_XYZ')))

  const cjkHit = await chatIndex.searchOwnChat('b1', '中文分词')
  assert.ok(cjkHit.lines.some(l => l.includes('中文分词检索')))

  // Short <3 char LIKE fallback
  const shortHit = await chatIndex.searchOwnChat('b1', '检索')
  assert.ok(shortHit.lines.some(l => l.includes('中文分词检索')))

  // Recall tool output by call_id & verify secret redaction + pruned replacement exclusion
  const recalled = await chatIndex.recallToolOutput('b1', 'call-1')
  assert.equal(recalled.found, true)
  assert.match(recalled.text, /ToolLineAlpha/)
  assert.equal(recalled.text.includes('sk-1234567890'), false)

  const pruned = await chatIndex.recallToolOutput('b1', 'call-pruned')
  assert.equal(pruned.found, false)

  // Task inherited segment throughSeq=2 MUST exclude seq=3 from s-old!
  const leaked = await chatIndex.searchOwnChat('b1', 'SHOULD_NOT_LEAK_TO_TASK', { askingId: 's-task' })
  assert.equal(leaked.lines.length, 0)
  const allowed = await chatIndex.searchOwnChat('b1', '中文分词', { askingId: 's-task' })
  assert.ok(allowed.lines.some(l => l.includes('中文分词检索')))

  // aroundOwnChat opens surrounding context
  const around = await chatIndex.aroundOwnChat('b1', 'part 1 #0')
  assert.equal(around.exact, true)
  assert.ok(around.lines.some(l => l.includes('中文分词检索')))
})

test('M4 native history adds a required read signal and preserves caller cancellation', async () => {
  const event = { seq: 1, type: 'user/message' }
  const controller = {
    async events(_request, signal) {
      signal.throwIfAborted()
      return { records: [{ event }], hasMore: false }
    },
  }

  await assert.rejects(controller.events({ address: { kind: 'session', sessionId: 's-cur' } }), TypeError)
  const page = await readSessionHistoryPage(controller, 's-cur', { maxMessages: 1 })
  assert.deepEqual(page, { events: [event], hasMore: false })

  const cancellation = new Error('History read cancelled')
  const signal = AbortSignal.abort(cancellation)
  await assert.rejects(readSessionHistoryPage(controller, 's-cur', { signal, maxMessages: 1 }), cancellation)
})

test('M4 read_own_chat falls back cleanly when SQLite is unavailable and reads externalized segment-notes', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-roc-fallback-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  let savedState
  const makeAgent = (sid) => {
    if (!agentsMap.has(sid)) {
      const session = { id: sid, header: { id: sid, cwd: wsDir }, events: [], deriveMessages: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, { id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session })
    }
    return agentsMap.get(sid)
  }

  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    tools: {
      tools: new Map(),
      register(def, opts) { this.tools.set(def.name, { def, opts }); return () => this.tools.delete(def.name) },
    },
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
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId }) => { makeAgent(sessionId); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true }),
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const evs = sessionsMap.get(sessionId)?.events ?? []
        return { records: evs.map(event => ({ event })), hasMore: false }
      },
    },
  }

  const runtime = await createBotRuntime(fakeCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  const b1 = await runtime.run({ requestId: 'b1', action: 'createBot', name: 'Alpha', main: true, workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })

  // Seed a closed part 1 with externalized segment-notes/<safe>.md
  const notesDir = join(dshHome, 'omnimux', 'bots', 'segment-notes')
  mkdirSync(notesDir, { recursive: true })
  writeFileSync(join(notesDir, 'part-1-seg.md'), '## Goals\nBuild parity M4 cleanly.', 'utf8')
  const stateNext = structuredClone(savedState)
  stateNext.bots[b1.botId].segments.push({ sessionId: 'part-1-seg', endedAt: Date.now() - 1000, hasNote: true })
  savedState = stateNext
  // Re-open runtime to pick up updated state cleanly
  await runtime.close()

  const runtime2 = await createBotRuntime(fakeCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime2.close())
  const readOwnDef = fakeCtx.tools.tools.get('omnimux_bot_read_own_chat').def
  const agent = agentsMap.get(b1.sessionId)
  const partOut = await readOwnDef.execute({ part: 1 }, { agent })
  assert.match(partOut, /Build parity M4 cleanly\./)
})

test('M4 chat-index enforces hiddenSessions, open turn/start exclusion, SQLite-unavailable recallToolOutput fallback, and task caller.sessionId throughSeq', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ci-bounds-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(join(dshHome, 'omnimux', 'bots'), { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  // Force SQLite unavailable fallback by placing a non-empty directory at chat-index.sqlite
  mkdirSync(join(dshHome, 'omnimux', 'bots', 'chat-index.sqlite', 'blocker'), { recursive: true })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  let savedState
  const makeAgent = (sid) => {
    if (!agentsMap.has(sid)) {
      const session = { id: sid, header: { id: sid, cwd: wsDir }, events: [], deriveMessages: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, { id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session })
    }
    return agentsMap.get(sid)
  }

  const fallbackCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    tools: {
      tools: new Map(),
      register(def, opts) { this.tools.set(def.name, { def, opts }); return () => this.tools.delete(def.name) },
    },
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
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId }) => { makeAgent(sessionId); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
      async events({ address: { sessionId: sid } }, signal) {
        signal.throwIfAborted()
        const evs = sessionsMap.get(sid)?.events ?? []
        return { records: evs.map(event => ({ event })), hasMore: false }
      },
    },
  }

  const runtime = await createBotRuntime(fallbackCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  const b1 = await runtime.run({ requestId: 'ci-b1', action: 'createBot', name: 'BoundsBot', main: true, workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })

  // Seed events including completed turn, hidden/post-branch turn, tool output, and open unclosed turn/start
  const fgSession = sessionsMap.get(b1.sessionId)
  fgSession.events = [
    { seq: 0, ts: '2026-01-01T00:00:00.000Z', type: 'turn/start' },
    { seq: 1, ts: '2026-01-01T00:00:01.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'Visible baseline message' }], source: { kind: 'user' } } },
    { seq: 2, ts: '2026-01-01T00:00:02.000Z', type: 'tool/result', data: { callId: 'call-fb-1', name: 'bash', ok: true, content: [{ type: 'text', text: `FallbackToolBody: ${['sk', '1234567890', 'abcdefghijklmnop'].join('-')}` }] } },
    { seq: 3, ts: '2026-01-01T00:00:03.000Z', type: 'turn/end' },
    { seq: 4, ts: '2026-01-01T00:00:04.000Z', type: 'turn/start' },
    { seq: 5, ts: '2026-01-01T00:00:05.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'UNCOMMITTED_OPEN_TURN_SECRET' }], source: { kind: 'user' } } },
  ]

  // Open turn seq 5 must be excluded by eventsBackwards + searchOwnChat + aroundOwnChat
  const searchOpen = await runtime.chatIndex.searchOwnChat(b1.botId, 'UNCOMMITTED_OPEN_TURN_SECRET')
  assert.equal(searchOpen.lines.length, 0)
  const searchVisible = await runtime.chatIndex.searchOwnChat(b1.botId, 'Visible baseline')
  assert.ok(searchVisible.lines.some(l => l.includes('Visible baseline message')))

  // recallToolOutput falls back to eventsBackwards when SQLite is unavailable, both unpinned & pinned around
  const toolFallback = await runtime.chatIndex.recallToolOutput(b1.botId, 'call-fb-1')
  assert.equal(toolFallback.found, true)
  assert.match(toolFallback.text, /FallbackToolBody:/)
  assert.equal(toolFallback.text.includes('sk-1234567890'), false)
  const toolPinned = await runtime.chatIndex.recallToolOutput(b1.botId, 'call-fb-1', { around: 'part 1 #2' })
  assert.equal(toolPinned.found, true)
  const toolWrongPin = await runtime.chatIndex.recallToolOutput(b1.botId, 'call-fb-1', { around: 'part 1 #99' })
  assert.equal(toolWrongPin.found, false)

  // Spawn background task via omnimux_bot_start_task (records caller.sessionId + inherits parent throughSeq)
  const startTaskDef = fallbackCtx.tools.tools.get('omnimux_bot_start_task').def
  const startOut = await startTaskDef.execute({ title: 'TaskReadCheck', brief: 'Check history' }, { agent: agentsMap.get(b1.sessionId), callId: 'st-2' })
  assert.match(startOut, /Started background task/)
  const taskStarted = (savedState.bots[b1.botId].tasks ?? []).find(x => x.title === 'TaskReadCheck')
  const taskAgent = agentsMap.get(taskStarted.sessionId)
  assert.ok(taskAgent)

  // Add a post-branch message on b1.sessionId AFTER task creation (closed turn so normally visible to parent)
  fgSession.events = [
    { seq: 0, ts: '2026-01-01T00:00:00.000Z', type: 'turn/start' },
    { seq: 1, ts: '2026-01-01T00:00:01.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'Visible baseline message' }], source: { kind: 'user' } } },
    { seq: 2, ts: '2026-01-01T00:00:02.000Z', type: 'tool/result', data: { callId: 'call-fb-1', name: 'bash', ok: true, content: [{ type: 'text', text: 'ToolOut' }] } },
    { seq: 3, ts: '2026-01-01T00:00:03.000Z', type: 'turn/end' },
    { seq: 4, ts: '2026-01-01T00:00:04.000Z', type: 'turn/start' },
    { seq: 5, ts: '2026-01-01T00:00:05.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'POST_TASK_BRANCH_SECRET' }], source: { kind: 'user' } } },
    { seq: 6, ts: '2026-01-01T00:00:06.000Z', type: 'turn/end' },
  ]
  // Update task inheritedSegments throughSeq to 2 explicitly so task is isolated from seq 5 even when fgSession has closed seq 5
  const liveState = savedState
  const taskEntry = (liveState.bots[b1.botId].tasks ?? []).find(x => x.id === taskStarted.id)
  taskEntry.inheritedSegments = [{ sessionId: b1.sessionId, throughSeq: 2, endedAt: Date.now() }]
  await runtime.close()

  const runtimeTask = await createBotRuntime(fallbackCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtimeTask.close())
  const readOwnDef = fallbackCtx.tools.tools.get('omnimux_bot_read_own_chat').def
  const reloadedTaskAgent = agentsMap.get(taskStarted.sessionId)
  const leakedTaskRead = await readOwnDef.execute({ query: 'POST_TASK_BRANCH_SECRET' }, { agent: reloadedTaskAgent })
  assert.match(leakedTaskRead, /Nothing in .* mentions/)
  const allowedTaskRead = await readOwnDef.execute({ query: 'Visible baseline' }, { agent: reloadedTaskAgent })
  assert.match(allowedTaskRead, /Visible baseline message/)
  await runtimeTask.close()

  // Test aroundOwnChat hiddenSessions bound directly with an isolated chatIndex service
  const hiddenState = {
    bots: { b1: { id: 'b1', name: 'Alpha', createdAt: 1000, sessionId: 's-cur', segments: [], tasks: [] } },
    rooms: {},
    hiddenSessions: { 's-ask': { session: 's-cur', from: 2 } },
  }
  const hiddenSessionsMap = new Map([
    ['s-cur', [
      { seq: 0, ts: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Allowed before hidden' }], source: { kind: 'user' } } },
      { seq: 1, ts: 2000, type: 'user/message', data: { content: [{ type: 'text', text: 'Allowed boundary line' }], source: { kind: 'user' } } },
      { seq: 2, ts: 3000, type: 'user/message', data: { content: [{ type: 'text', text: 'HIDDEN_SEQ_2' }], source: { kind: 'user' } } },
    ]],
  ])
  const ci2 = createChatIndexService({
    sessionController: {
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const evs = hiddenSessionsMap.get(sessionId) ?? []
        return { records: evs.map(event => ({ event })), hasMore: false }
      },
    },
  }, {
    dshHome,
    getState: () => hiddenState,
    botOf: id => hiddenState.bots[id],
    roomOf: id => hiddenState.rooms[id],
    isBotSession: sid => sid === 's-cur',
  })
  t.after(() => ci2.close())
  const hiddenAround = await ci2.aroundOwnChat('b1', '#2', 's-ask')
  assert.equal(hiddenAround.lines.length, 0)
  const visibleAround = await ci2.aroundOwnChat('b1', '#1', 's-ask')
  assert.ok(visibleAround.lines.some(l => l.includes('Allowed boundary line')))
  assert.equal(visibleAround.lines.some(l => l.includes('HIDDEN_SEQ_2')), false)
})

test('M4 chat-index SQLite mode excludes open turn/start until turn/end across recallToolOutput (first call), searchOwnChat, latestOwnChat, and aroundOwnChat', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ci-sqlite-open-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const state = {
    bots: {
      b1: { id: 'b1', name: 'Alpha', createdAt: 1000, sessionId: 's-cur', segments: [], tasks: [] },
    },
    rooms: {},
    hiddenSessions: {},
  }
  const sCurEvents = [
    { seq: 0, time: 1000, type: 'turn/start' },
    { seq: 1, time: 1100, type: 'user/message', data: { content: [{ type: 'text', text: 'Closed visible alpha' }], source: { kind: 'user' } } },
    { seq: 2, time: 1200, type: 'tool/call', data: { callId: 'call-closed', name: 'read_file', arguments: { path: 'a.js' } } },
    { seq: 3, time: 1300, type: 'tool/result', data: { message: { toolCallId: 'call-closed', ok: true, content: [{ type: 'text', text: 'CLOSED_TOOL_BODY' }] } } },
    { seq: 4, time: 1400, type: 'turn/end' },
    { seq: 5, time: 2000, type: 'turn/start' },
    { seq: 6, time: 2100, type: 'user/message', data: { content: [{ type: 'text', text: 'OPEN_TURN_USER_SECRET' }], source: { kind: 'user' } } },
    { seq: 7, time: 2200, type: 'tool/result', data: { callId: 'call-open', name: 'bash', ok: true, content: [{ type: 'text', text: 'OPEN_TURN_TOOL_SECRET' }] } },
  ]

  const chatIndex = createChatIndexService({
    sessionController: {
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const list = sessionId === 's-cur' ? sCurEvents : []
        return { records: list.map(ev => ({ event: ev })), hasMore: false }
      },
    },
  }, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    isBotSession: sid => sid === 's-cur',
  })
  t.after(() => chatIndex.close())

  // First call on fresh instance MUST be recallToolOutput -> must exclude open turn!
  const openRecallAsked = await chatIndex.recallToolOutput('b1', 'call-open', { askingId: 's-cur' })
  assert.equal(openRecallAsked.found, false)
  const openRecallUnasked = await chatIndex.recallToolOutput('b1', 'call-open')
  assert.equal(openRecallUnasked.found, false)
  const openRecallPinned = await chatIndex.recallToolOutput('b1', 'call-open', { askingId: 's-cur', around: '#7' })
  assert.equal(openRecallPinned.found, false)

  const closedRecall = await chatIndex.recallToolOutput('b1', 'call-closed', { askingId: 's-cur' })
  assert.equal(closedRecall.found, true)
  assert.equal(closedRecall.name, 'read_file')
  assert.match(closedRecall.text, /CLOSED_TOOL_BODY/)

  const searchOpenAsked = await chatIndex.searchOwnChat('b1', 'OPEN_TURN_USER_SECRET', { askingId: 's-cur' })
  assert.equal(searchOpenAsked.lines.length, 0)
  const searchOpenUnasked = await chatIndex.searchOwnChat('b1', 'OPEN_TURN_USER_SECRET')
  assert.equal(searchOpenUnasked.lines.length, 0)
  const searchClosed = await chatIndex.searchOwnChat('b1', 'Closed visible')
  assert.equal(searchClosed.lines.length, 1)

  const latestAsked = await chatIndex.latestOwnChat('b1', { askingId: 's-cur' })
  const latestUnasked = await chatIndex.latestOwnChat('b1')
  for (const lines of [latestAsked, latestUnasked]) {
    assert.ok(lines.some(l => l.includes('Closed visible alpha')))
    assert.equal(lines.some(l => l.includes('OPEN_TURN_USER_SECRET')), false)
  }

  assert.deepEqual(await chatIndex.aroundOwnChat('b1', '#6', 's-cur'), { lines: [], exact: false })
  assert.deepEqual(await chatIndex.aroundOwnChat('b1', '#5', 's-cur'), { lines: [], exact: false })
  const aroundClosed = await chatIndex.aroundOwnChat('b1', '#1', 's-cur')
  assert.equal(aroundClosed.exact, true)
  assert.equal(aroundClosed.lines.some(l => l.includes('OPEN_TURN_USER_SECRET')), false)

  // Close the turn and re-verify visibility across all 4 query paths
  sCurEvents.push({ seq: 8, time: 2300, type: 'turn/end' })
  const afterCloseRecall = await chatIndex.recallToolOutput('b1', 'call-open', { askingId: 's-cur' })
  assert.equal(afterCloseRecall.found, true)
  assert.match(afterCloseRecall.text, /OPEN_TURN_TOOL_SECRET/)
  const afterCloseSearch = await chatIndex.searchOwnChat('b1', 'OPEN_TURN_USER_SECRET', { askingId: 's-cur' })
  assert.equal(afterCloseSearch.lines.length, 1)
  const afterCloseLatest = await chatIndex.latestOwnChat('b1', { askingId: 's-cur' })
  assert.ok(afterCloseLatest.some(l => l.includes('OPEN_TURN_USER_SECRET')))
  const afterCloseAround = await chatIndex.aroundOwnChat('b1', '#6', 's-cur')
  assert.equal(afterCloseAround.exact, true)
  assert.ok(afterCloseAround.lines.some(l => l.includes('OPEN_TURN_USER_SECRET')))
})

test('M4 omnimux_bot_read_own_chat hides first-turn-only open turn with SQLite enabled (no readPrivateChat leak)', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ci-first-open-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  let savedState
  const makeAgent = (sid) => {
    if (!agentsMap.has(sid)) {
      const session = { id: sid, header: { id: sid, cwd: wsDir }, events: [], deriveMessages: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, { id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session })
    }
    return agentsMap.get(sid)
  }

  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : undefined),
    logger: { warn() {} },
    tools: {
      tools: new Map(),
      register(def, opts) { this.tools.set(def.name, { def, opts }); return () => this.tools.delete(def.name) },
    },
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
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId }) => { makeAgent(sessionId); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true }),
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const evs = sessionsMap.get(sessionId)?.events ?? []
        return { records: evs.map(event => ({ event })), hasMore: false }
      },
    },
  }

  const runtime = await createBotRuntime(fakeCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  const b1 = await runtime.run({ requestId: 'fo-1', action: 'createBot', name: 'FirstOpen', main: true, workspaceId: 'ws-1', role: 'Dev', instructions: 'Dev' })

  sessionsMap.get(b1.sessionId).events = [
    { seq: 0, ts: '2026-01-01T00:00:00.000Z', type: 'turn/start' },
    { seq: 1, ts: '2026-01-01T00:00:01.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'FIRST_OPEN_SECRET' }], source: { kind: 'user' } } },
  ]

  const readOwnDef = fakeCtx.tools.tools.get('omnimux_bot_read_own_chat').def
  const agent = agentsMap.get(b1.sessionId)

  const qOut = await readOwnDef.execute({ query: 'FIRST_OPEN_SECRET' }, { agent })
  assert.match(qOut, /Nothing in .* mentions/)
  assert.equal(qOut.includes('FIRST_OPEN_SECRET') && !qOut.includes('"FIRST_OPEN_SECRET"'), false)

  const latestOut = await readOwnDef.execute({}, { agent })
  assert.match(latestOut, /is empty/)
  assert.equal(latestOut.includes('FIRST_OPEN_SECRET'), false)

  const aroundOut = await readOwnDef.execute({ around: '#1' }, { agent })
  assert.match(aroundOut, /Nothing was said/)
  assert.equal(aroundOut.includes('FIRST_OPEN_SECRET'), false)

  const callOut = await readOwnDef.execute({ call_id: 'call-first' }, { agent })
  assert.match(callOut, /No saved tool output/)
})

test('M4 chat-index SQLite combined hiddenSessions + openTurn, task s-cur isolation, group roomId scope, and >200-event pagination', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ci-scope-pag-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const state = {
    bots: {
      b1: {
        id: 'b1',
        name: 'Alpha',
        createdAt: 1000,
        sessionId: 's-cur',
        segments: [{ sessionId: 's-old', endedAt: 4000 }],
        tasks: [
          {
            id: 't1',
            title: 'Task1',
            status: 'running',
            sessionId: 's-task',
            segments: [],
            inheritedSegments: [{ sessionId: 's-old', throughSeq: 1, endedAt: 4000 }],
          },
        ],
      },
    },
    rooms: {
      r1: {
        id: 'r1',
        name: 'Room1',
        createdAt: 5000,
        members: ['b1'],
        segments: { b1: [{ sessionId: 's-grp-old', endedAt: 6000 }] },
        sessions: { b1: 's-grp-cur' },
      },
    },
    hiddenSessions: {
      's-ask': { session: 's-cur', from: 10 },
    },
  }

  // Build 250-event session for pagination test + scoped sessions
  const sPagEvents = Array.from({ length: 250 }, (_, seq) => ({
    seq,
    time: 10_000 + seq,
    type: 'user/message',
    data: { content: [{ type: 'text', text: `PaginatedLine_${seq}_marker` }], source: { kind: 'user' } },
  }))
  sPagEvents.unshift({ seq: -1, time: 9999, type: 'turn/start' })
  sPagEvents.shift() // keep 0..249 clean user/message so seq 0..249 are all closed

  const sessions = new Map([
    ['s-old', [
      { seq: 0, time: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Old inherited visible' }], source: { kind: 'user' } } },
      { seq: 1, time: 1100, type: 'user/message', data: { content: [{ type: 'text', text: 'Old boundary line' }], source: { kind: 'user' } } },
      { seq: 2, time: 1200, type: 'user/message', data: { content: [{ type: 'text', text: 'OLD_POST_BRANCH_SECRET' }], source: { kind: 'user' } } },
    ]],
    ['s-cur', [
      { seq: 0, time: 2000, type: 'turn/start' },
      { seq: 1, time: 2100, type: 'user/message', data: { content: [{ type: 'text', text: 'FG_CLOSED_BEFORE_OPEN' }], source: { kind: 'user' } } },
      { seq: 2, time: 2200, type: 'turn/end' },
      { seq: 5, time: 2500, type: 'turn/start' },
      { seq: 6, time: 2600, type: 'user/message', data: { content: [{ type: 'text', text: 'COMBINED_OPEN_HIDDEN_SECRET' }], source: { kind: 'user' } } },
    ]],
    ['s-task', [
      { seq: 0, time: 3000, type: 'user/message', data: { content: [{ type: 'text', text: 'Task own line' }], source: { kind: 'user' } } },
    ]],
    ['s-grp-old', [
      { seq: 0, time: 5100, type: 'user/message', data: { content: [{ type: 'text', text: 'GROUP_OLD_PART_FACT' }], source: { kind: 'user' } } },
      { seq: 1, time: 5200, type: 'tool/result', data: { callId: 'call-grp', name: 'grep', ok: true, content: [{ type: 'text', text: 'GROUP_TOOL_OUTPUT' }] } },
    ]],
    ['s-grp-cur', [
      { seq: 0, time: 6100, type: 'user/message', data: { content: [{ type: 'text', text: 'GROUP_CUR_PART_FACT' }], source: { kind: 'user' } } },
    ]],
    ['s-pag', sPagEvents],
  ])

  state.bots.b2 = { id: 'b2', name: 'PagBot', createdAt: 9000, sessionId: 's-pag', segments: [], tasks: [] }

  const chatIndex = createChatIndexService({
    sessionController: {
      // Simulate real DSH backwards pagination: filter seq < beforeSeq, return last `maxMessages` ascending
      async events({ address: { sessionId }, beforeSeq, maxMessages }, signal) {
        signal.throwIfAborted()
        const all = sessions.get(sessionId) ?? []
        const filtered = beforeSeq !== undefined ? all.filter(ev => ev.seq < beforeSeq) : all
        const slice = filtered.slice(-maxMessages)
        return {
          records: slice.map(ev => ({ event: ev })),
          hasMore: filtered.length > slice.length,
        }
      },
    },
  }, {
    dshHome,
    getState: () => state,
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    isBotSession: sid => sessions.has(sid),
  })
  t.after(() => chatIndex.close())

  // 1. Combined hiddenSessions (from: 10) + openTurn (turn/start at 5) still hides seq 6
  const combSearch = await chatIndex.searchOwnChat('b1', 'COMBINED_OPEN_HIDDEN_SECRET', { askingId: 's-ask' })
  assert.equal(combSearch.lines.length, 0)

  // 2. Task s-task cannot see closed FG_CLOSED_BEFORE_OPEN in bot.sessionId (s-cur)
  const taskFgLeak = await chatIndex.searchOwnChat('b1', 'FG_CLOSED_BEFORE_OPEN', { askingId: 's-task' })
  assert.equal(taskFgLeak.lines.length, 0)

  // 3. Group roomId 'r1' searches/reads/recalls r1.segments.b1 + r1.sessions.b1, never 1v1 b1.sessionId
  const grpSearchOld = await chatIndex.searchOwnChat('b1', 'GROUP_OLD_PART_FACT', { roomId: 'r1' })
  assert.equal(grpSearchOld.lines.length, 1)
  const grpSearch1v1Leak = await chatIndex.searchOwnChat('b1', 'FG_CLOSED_BEFORE_OPEN', { roomId: 'r1' })
  assert.equal(grpSearch1v1Leak.lines.length, 0)
  const grpLatest = await chatIndex.latestOwnChat('b1', { roomId: 'r1' })
  assert.ok(grpLatest.some(l => l.includes('GROUP_CUR_PART_FACT')))
  assert.equal(grpLatest.some(l => l.includes('FG_CLOSED_BEFORE_OPEN')), false)
  const grpAround = await chatIndex.aroundOwnChat('b1', 'part 1 #0', undefined, { roomId: 'r1' })
  assert.equal(grpAround.exact, true)
  const grpRecall = await chatIndex.recallToolOutput('b1', 'call-grp', { roomId: 'r1' })
  assert.equal(grpRecall.found, true)
  assert.match(grpRecall.text, /GROUP_TOOL_OUTPUT/)

  // 4. 250-event backwards pagination indexes 0..249 completely in SQLite
  const pagFirst = await chatIndex.searchOwnChat('b2', 'PaginatedLine_0_marker')
  assert.equal(pagFirst.lines.length, 1)
  const pagLast = await chatIndex.searchOwnChat('b2', 'PaginatedLine_249_marker')
  assert.equal(pagLast.lines.length, 1)
  const pagAround0 = await chatIndex.aroundOwnChat('b2', '#0')
  assert.equal(pagAround0.exact, true)
})

test('SM2: chat-index ownerOfSession defense-in-depth excludes foreign private Bot and privateArchive sessions', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-ci-privacy-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  const state = {
    bots: {
      pub: { id: 'pub', name: 'Public', sessionId: 's-pub', segments: [], tasks: [] },
    },
    rooms: {},
  }
  const sessions = new Map([
    ['s-pub', [
      { seq: 0, time: 1000, type: 'turn/start' },
      { seq: 1, time: 1100, type: 'user/message', data: { content: [{ type: 'text', text: 'PUBLIC_OK_FACT' }], source: { kind: 'user' } } },
      { seq: 2, time: 1200, type: 'turn/end' },
    ]],
    ['s-priv-leaked', [
      { seq: 0, time: 2000, type: 'turn/start' },
      { seq: 1, time: 2100, type: 'user/message', data: { content: [{ type: 'text', text: 'PRIVATE_VAULT_LEAK' }], source: { kind: 'user' } } },
      { seq: 2, time: 2200, type: 'tool/result', data: { callId: 'call-priv-leak', name: 'read', ok: true, content: [{ type: 'text', text: 'SECRET_TOOL_OUTPUT' }] } },
      { seq: 3, time: 2300, type: 'turn/end' },
    ]],
  ])

  const chatIndex = createChatIndexService({
    sessionController: {
      async events({ address: { sessionId } }, signal) {
        signal.throwIfAborted()
        const list = sessions.get(sessionId) ?? []
        return { records: list.map(ev => ({ event: ev })), hasMore: false }
      },
    },
  }, {
    dshHome,
    getState: () => state,
    botOf: id => (id === 'pub' ? state.bots.pub : undefined),
    roomOf: () => undefined,
    isBotSession: sid => sessions.has(sid),
    // Simulate stale partsOf accidentally returning a foreign private session
    partsOf: () => [
      { sessionId: 's-priv-leaked', number: 1, startedAt: 1000, endedAt: 2500 },
      { sessionId: 's-pub', number: 2, startedAt: 3000 },
    ],
    ownerOfSession: async sid => (sid === 's-priv-leaked' ? { id: 'priv-arch', name: 'Vault' } : undefined),
  })
  t.after(() => chatIndex.close())

  const searchLeak = await chatIndex.searchOwnChat('pub', 'PRIVATE_VAULT_LEAK')
  assert.equal(searchLeak.lines.length, 0)
  const searchPub = await chatIndex.searchOwnChat('pub', 'PUBLIC_OK_FACT')
  assert.equal(searchPub.lines.length, 1)
  const recallLeak = await chatIndex.recallToolOutput('pub', 'call-priv-leak')
  assert.equal(recallLeak.found, false)
  const latest = await chatIndex.latestOwnChat('pub')
  assert.equal(latest.some(l => l.includes('PRIVATE_VAULT_LEAK')), false)
  const aroundLeak = await chatIndex.aroundOwnChat('pub', 'part 1 #1')
  assert.equal(aroundLeak.lines.length, 0)
})
