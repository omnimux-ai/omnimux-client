import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createChatIndexService } from './chat-index.js'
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
      async page({ sessionId }) {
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
    workspaceRegistry: (() => {
      const ws1 = { id: 'ws-1', path: wsDir, status: async () => 'ok' }
      return { get: id => (id === 'ws-1' ? ws1 : undefined) }
    })(),
    sessionQuery: { observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) } },
    sessionController: {
      create: async ({ sessionId }) => { makeAgent(sessionId); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true }),
      async page({ sessionId }) {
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
