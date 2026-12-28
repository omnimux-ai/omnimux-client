import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { REPLY_KIND } from '../vendor/context-pack.js'
import { createContextRuntime } from './context-runtime.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK } from './delivery.js'
import { createBotRuntime } from './index.js'
import { historyEntry, install as installParts } from './parts.js'

test('a workspace stop batch restores archived Bot sessions without reopening active or project sessions', async t => {
  const home = mkdtempSync(join(tmpdir(), 'omx-parts-stop-'))
  const ctx = new Context()
  const archivedSessionIds = ['bot-main', 'bot-room', 'project']
  const restored = []
  ctx.provide('workspaceRegistry', {
    archivedSessionIds,
    async unarchiveSession(sessionId) { restored.push(sessionId) },
  })
  const parts = installParts({
    ctx,
    home,
    config: {},
    state: { bots: {}, rooms: {} },
    warn() {},
    isBotSession: id => id === 'bot-main' || id === 'bot-unarchived',
    roomOwners: new Map([['bot-room', 'room']]),
  })
  t.after(() => {
    parts.close()
    rmSync(home, { recursive: true, force: true })
  })

  await ctx.parallel('workspace/session-stop', { sessionIds: ['bot-main', 'bot-room', 'bot-unarchived', 'project'] })
  assert.deepEqual(restored, ['bot-main', 'bot-room'])
})

test('M4 parts compaction hook disables auto/manual DSH compaction, routes summarize to writeCheckpoint, and restores cleanly on close', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-parts-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))

  const originalIfNeeded = async target => ({ original: true, sid: target.session.id })
  const originalNow = async target => ({ manual: true, sid: target.session.id })
  const originalSummarize = async () => ({ summary: [{ type: 'text', text: 'orig' }] })
  const sharedEngine = {
    compactIfNeeded: originalIfNeeded,
    compactNow: originalNow,
    compactRegion: async () => ({ ok: true }),
    summarize: originalSummarize,
  }

  const auxCalls = []
  const zeroHandlers = []
  const renewed = []
  const listeners = new Map()
  const prunerCalls = []

  const bridge = {
    async resolveModelInfo() {
      return { context: { contextWindow: 80_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [{ id: 'off' }] } }
    },
    async completeAuxiliary(opts) {
      auxCalls.push(opts)
      return {
        text: '## Goals\nFinish parity.\n\n## Progress\nStep 1 done.\n\n## Next step\nVerify tests.',
        blocks: [{ type: 'text', text: 'Checkpoint summary text' }],
        finish: { kind: 'stop' },
        usage: { outputTokens: 42 },
      }
    },
    registerZeroLlmInterceptor(predicate, fixedReply) {
      zeroHandlers.push({ predicate, fixedReply })
      return () => {}
    },
  }

  const botSession = {
    id: 'bot-s1',
    seq: 4,
    header: { id: 'bot-s1', cwd: rootDir },
    requestHeader: () => ({ config: { provider: 'mock', model: 'm1', maxTokens: 4096 } }),
    deriveMessages: () => [
      { role: 'user', content: [{ type: 'text', text: 'Check repo' }], source: { kind: 'user' } },
      { role: 'assistant', content: [{ type: 'tool-call', name: 'read_file', arguments: { path: 'a.js' } }, { type: 'text', text: 'Checking' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'file contents' }] },
    ],
    eventAt: seq => (seq === 1 ? { type: 'turn/start', seq: 1 } : { type: 'assistant/message', seq }),
    surface: { nodes: [2, 3] },
    append() { return { seq: 4 } },
  }
  const projectSession = {
    id: 'proj-s1',
    seq: 1,
    header: { id: 'proj-s1', cwd: rootDir },
    deriveMessages: () => [],
  }
  const botAgent = { id: 'bot-s1', sessionId: 'bot-s1', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: botSession, async runMaintenance(fn) { return fn(new AbortController().signal) } }
  const projectAgent = { id: 'proj-s1', sessionId: 'proj-s1', status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: projectSession }

  const ctx = {
    get: name => (
      name === 'compaction' ? sharedEngine
        : name === 'omnimuxBotLlmBridge' ? bridge
          : name === 'toolResultPruner' ? { pruneSession(sess) { prunerCalls.push(sess.id); return { pruned: [{ seq: 2 }] } } }
            : name === 'agents' ? { turnBoundaryOf: () => ({ openTurnStartSeq: 1 }) }
              : name === 'tokenMeter' ? { measure: () => ({ totalTokens: 20_000, nodes: [] }), estimateMessage: m => Math.ceil(JSON.stringify(m).length / 4) }
                : undefined
    ),
    logger: { info() {}, warn() {} },
    sessions: { async flush() { return true } },
    workspaceRegistry: { async archiveSession() {}, async unarchiveSession() {} },
    on(event, fn) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
  }

  const state = { bots: { b1: { id: 'b1', name: 'Alpha', sessionId: 'bot-s1', segments: [], tasks: [], createdAt: 1000 } }, rooms: {}, switching: {}, contextParts: {} }
  const createdSessions = []
  const deliveries = []
  const rt = {
    ctx,
    config: {},
    home: rootDir,
    state,
    readOnly: () => undefined,
    load: async () => {},
    save: async () => {},
    warn() {},
    botOf: id => state.bots[id],
    roomOf: id => state.rooms[id],
    selfOf: sid => (sid === 'bot-s1' || sid === 'bot-s2' ? 'b1' : undefined),
    isBotSession: sid => sid === 'bot-s1' || sid === 'bot-s2',
    chatOf: () => 'bot-s1',
    workDirOf: () => rootDir,
    createSession: async (title) => { createdSessions.push(title); return 'bot-s2' },
    chatOwners: new Map([['bot-s1', 'b1']]),
    groupOwners: new Map(),
    roomOwners: new Map(),
    taskOwners: new Map(),
    pastOwners: new Map(),
    eventsBackwards: async function* (sid) {
      if (sid === 'bot-s1') {
        yield { seq: 3, time: 3000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Done reading a.js' }] } } }
        yield { seq: 1, time: 1000, type: 'user/message', data: { content: [{ type: 'text', text: 'Inspect a.js' }], source: { kind: 'user' } } }
      }
    },
    renewMemory: sid => renewed.push(sid),
  }

  // Intercept deliverPrompt via ctx.sessionController
  ctx.sessionController = {
    resolveAgent: async sid => ({ agent: sid === 'bot-s2' ? { id: 'bot-s2', sessionId: 'bot-s2', status: 'idle', inbox: { nextTurn: [], nextStep: [] } } : botAgent }),
    prompt: async req => { deliveries.push(req); return { accepted: true } },
  }

  rt.contextRuntime = createContextRuntime(ctx, { getState: () => state, botOf: id => state.bots[id] })
  const parts = installParts(rt)

  // Lazy adoption on agent/created
  for (const fn of listeners.get('agent/created') ?? []) fn({ agent: botAgent })

  // Non-Bot project session compaction remains untouched; Bot session auto-compaction returns null & manual /compact rejects
  assert.deepEqual(await sharedEngine.compactIfNeeded(projectAgent, 'auto'), { original: true, sid: 'proj-s1' })
  assert.equal(await sharedEngine.compactIfNeeded(botAgent, 'auto'), null)
  await assert.rejects(() => sharedEngine.compactNow(botAgent), /makes room on its own/)

  // Summarize routes through writeCheckpoint -> completeAuxiliary with serialized tool blocks
  const ck = await sharedEngine.summarize({ messages: botSession.deriveMessages() }, botAgent, new AbortController().signal)
  assert.match(ck.summary[0].text, /\[Checkpoint 1\]/)
  assert.equal(auxCalls.length, 1)
  assert.equal(auxCalls[0].purpose, 'compaction')
  assert.equal(auxCalls[0].tools, undefined)

  // Prune tool results runs cleanly through toolResultPruner
  const pruned = await parts.pruneToolResults(botAgent, { inTurn: false })
  assert.equal(pruned.pruned, 1)
  assert.deepEqual(prunerCalls, ['bot-s1'])

  // Condense bumps context epoch + calls renewMemory
  const condensed = await parts.condense(botAgent, { check: 30_000, hard: 60_000, usable: 70_000 }, { inTurn: false })
  assert.equal(condensed, true)
  assert.ok(renewed.includes('bot-s1'))
  assert.equal(rt.contextRuntime.epochOf('bot-s1'), 1)

  // Zero-LLM HANDOFF_ACK predicate matches bare handoff and skips normal user/resume messages without mutating options
  assert.equal(zeroHandlers.length, 1)
  const bareOpts = Object.freeze({
    sessionId: 'bot-s2',
    messages: Object.freeze([
      Object.freeze({ role: 'user', content: [{ type: 'text', text: '[Handoff]...' }], source: Object.freeze({ kind: BOTS_SOURCE_KIND, handoff: true }) }),
    ]),
  })
  const resumeOpts = Object.freeze({
    sessionId: 'bot-s2',
    messages: Object.freeze([
      Object.freeze({ role: 'user', content: [{ type: 'text', text: '[Handoff]...' }], source: Object.freeze({ kind: BOTS_SOURCE_KIND, handoff: true, resume: true }) }),
    ]),
  })
  assert.equal(zeroHandlers[0].predicate(bareOpts), true)
  assert.equal(zeroHandlers[0].predicate(resumeOpts), false)
  assert.equal(zeroHandlers[0].fixedReply, HANDOFF_ACK)

  // startSwitch creates replacement session, persists segment-notes/<safe>.md, updates segments & delivers [Handoff]
  const switched = await parts.startSwitch(botAgent, { hard: true })
  assert.equal(switched, true)
  assert.equal(state.bots.b1.sessionId, 'bot-s2')
  assert.equal(state.bots.b1.segments.length, 1)
  assert.equal(state.bots.b1.segments[0].hasNote, true)
  assert.equal(existsSync(join(rootDir, 'segment-notes', 'bot-s1.md')), true)
  assert.match(readFileSync(join(rootDir, 'segment-notes', 'bot-s1.md'), 'utf8'), /Finish parity\./)
  assert.ok(deliveries.some(d => d.sessionId === 'bot-s2' && (d.text ?? d.content?.[0]?.text ?? '').includes('[Handoff]')))

  // close() restores original compaction methods cleanly!
  parts.close()
  assert.equal(sharedEngine.compactIfNeeded, originalIfNeeded)
  assert.equal(sharedEngine.compactNow, originalNow)
  assert.equal(sharedEngine.summarize, originalSummarize)
})

test('M4 REPLY_KIND and historyEntry support data.content and data.message.content fallback', () => {
  assert.equal(REPLY_KIND, 'user-question-reply')
  const directReply = historyEntry({
    type: 'user/message',
    data: { source: { kind: REPLY_KIND }, content: [{ type: 'text', text: '{"questions":[{"id":"q1","question":"Pick"}],"answers":[{"id":"q1","selected":["A"]}]}' }] },
  }, false)
  assert.match(directReply?.text ?? '', /Answer: A/)

  const nestedReply = historyEntry({
    type: 'user/message',
    data: { source: { kind: REPLY_KIND }, message: { content: [{ type: 'text', text: '{"questions":[{"id":"q2","question":"Env"}],"answers":[{"id":"q2","selected":["prod"]}]}' }] } },
  }, false)
  assert.match(nestedReply?.text ?? '', /Answer: prod/)

  const nestedUser = historyEntry({
    type: 'user/message',
    data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: 'Nested user body' }] } },
  }, false)
  assert.equal(nestedUser?.text, 'Nested user body')
  assert.equal(nestedUser?.who, 'user')
})

test('M4 parts.startSwitch integrates with real createBotRuntime (provisionSession, C16, private isolation, runningJobs, transactional updateState)', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-parts-rt-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const extraDir = join(rootDir, 'extra-ro')
  const privDir = join(rootDir, 'priv')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })
  mkdirSync(extraDir, { recursive: true })
  mkdirSync(privDir, { recursive: true })

  let savedState
  const createdSessions = []
  const selectedModels = []
  const permissionApplies = []
  const writableRoots = []
  const agentsMap = new Map()
  const sessionsMap = new Map()

  const makeSession = (sid, cwd = wsDir) => {
    const sess = {
      id: sid,
      seq: 2,
      header: { id: sid, cwd },
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
      deriveMessages: () => [{ role: 'user', content: [{ type: 'text', text: 'Continue work' }], source: { kind: 'user' } }],
      surface: { nodes: [] },
    }
    sessionsMap.set(sid, sess)
    agentsMap.set(sid, { id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, session: sess })
    return sess
  }

  const fakeBridge = {
    async resolveModelInfo() {
      return { context: { contextWindow: 100_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }
    },
    async completeAuxiliary() {
      return {
        text: [
          '## Goals\nSwitch cleanly.',
          '## Progress\nHalf done.',
          '## Next step\nKeep going.',
        ].join('\n\n'),
        finish: { kind: 'stop' },
      }
    },
    registerZeroLlmInterceptor() { return () => {} },
  }

  const fakeCtx = {
    get: name => (
      name === 'dshHome' ? dshHome
        : name === 'omnimuxBotLlmBridge' ? fakeBridge
          : name === 'sandboxPolicy' ? {
              registerWritableRoot: (session, dir) => {
                writableRoots.push({ sessionId: session?.id ?? session, dir })
                return () => {}
              },
            }
            : name === 'permissionPresets' ? {
                names: ['allow_all'],
                resolve: preset => preset,
                set: (session, mode) => {
                  permissionApplies.push({ sid: session?.id ?? session, mode })
                  return () => {}
                },
              }
              : name === 'jobs' ? {
                  list: () => [
                    { id: 'job-running', status: 'running' },
                    { id: 'job-done', status: 'completed' },
                  ],
                }
                : undefined
    ),
    logger: { warn() {}, info() {} },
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
      async create(opts) {
        createdSessions.push(opts)
        makeSession(opts.sessionId, opts.cwd ?? wsDir)
        return { sessionId: opts.sessionId }
      },
      async resolveAgent(id) { return { agent: agentsMap.get(id) ?? (makeSession(id), agentsMap.get(id)) } },
      async selectModel(opts) {
        selectedModels.push(opts)
        return {}
      },
      async rename() {},
      async cancel() {},
      async prompt() { return { accepted: true, deferred: true } },
      async events() { return { records: [], hasMore: false } },
    },
  }

  const runtime = await createBotRuntime(fakeCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const bot = await runtime.run({
    requestId: 'c1',
    action: 'createBot',
    name: 'SwitchBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'p/m',
    permission: 'allow_all',
    extraDirs: [extraDir],
    role: 'Lead',
    instructions: 'Lead',
  })
  const privBot = await runtime.run({
    requestId: 'c2',
    action: 'createBot',
    name: 'PrivBot',
    private: true,
    workDir: privDir,
    model: 'p/m',
    role: 'Priv',
    instructions: 'Priv',
  })

  // Start a real running task and verify runningJobs filters active vs terminal works
  const startTaskTool = fakeCtx.tools.tools.get('omnimux_bot_start_task').def
  const startMsg = await startTaskTool.execute({ title: 'Active job', brief: 'Do work' }, { agent: agentsMap.get(bot.sessionId), callId: 'st-1' })
  assert.match(startMsg, /Started background task/)
  assert.equal(runtime.botTasks.runningJobs(bot.sessionId).length, 1)

  const preSwitchCount = createdSessions.length
  const ok = await runtime.parts.startSwitch(agentsMap.get(bot.sessionId), { hard: true })
  assert.equal(ok, true)

  const snapAfter = runtime.snapshot()
  const updatedBot = snapAfter.bots.find(b => b.id === bot.botId)
  assert.notEqual(updatedBot.sessionId, bot.sessionId)
  assert.equal(updatedBot.segments.length, 1)
  assert.equal(updatedBot.segments[0].sessionId, bot.sessionId)
  assert.ok(createdSessions.length > preSwitchCount)
  assert.ok(selectedModels.some(m => m.sessionId === updatedBot.sessionId && m.provider === 'p' && m.model === 'm'))
  assert.ok(permissionApplies.some(p => p.sid === updatedBot.sessionId && p.mode === 'allow_all'))
  assert.ok(writableRoots.some(r => r.sessionId === updatedBot.sessionId && r.dir === realpathSync(extraDir)))

  // Concurrent startSwitch on PrivBot must not leak extraDirs writable roots
  const writableBeforePriv = writableRoots.length
  const okPriv = await runtime.parts.startSwitch(agentsMap.get(privBot.sessionId), { hard: true })
  assert.equal(okPriv, true)
  const updatedPriv = runtime.snapshot().bots.find(b => b.id === privBot.botId)
  assert.notEqual(updatedPriv.sessionId, privBot.sessionId)
  assert.equal(writableRoots.slice(writableBeforePriv).some(r => r.sessionId === updatedPriv.sessionId), false)
})
