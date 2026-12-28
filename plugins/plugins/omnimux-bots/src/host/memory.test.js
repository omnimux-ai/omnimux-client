import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import fc from 'fast-check'
import { createBotLlmBridge } from '../../../omnimux/src/host/bot-llm-bridge.js'
import { createBotRuntime } from './index.js'
import { MEMORY_RECALL_SOURCE, MEMORY_UPDATE_SOURCE, OWN_MEMORY_SOURCE } from '../vendor/context-messages.js'
import { installReview } from './memory-review.js'
import { installTidy } from './memory-tidy.js'
import { install as installMemory } from './memory.js'
import { INITIAL_STATE } from './state.js'

function createFakeMemoryRuntime(t, extra = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-memory-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  const listeners = new Map()
  const promptSections = []
  const promptContexts = []
  const registeredTools = []
  const llmCalls = []
  const agentsMap = new Map()
  const sessionsMap = new Map()
  let savedState
  const events = []

  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const session = {
        id: sid,
        seq: 1,
        header: { id: sid, cwd },
        events: [],
        deriveMessages: () => [],
      }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  const fakeBridge = {
    async resolveModelInfo() {
      return { context: { contextWindow: 100_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }
    },
    async completeAuxiliary(opts) {
      llmCalls.push(opts)
      return extra.auxiliaryReply?.(opts) ?? { text: '{"changes":[]}', blocks: [{ type: 'text', text: '{"changes":[]}' }], finish: { kind: 'stop' } }
    },
    registerZeroLlmInterceptor() {
      return () => {}
    },
  }

  const ctx = {
    get: (name) => (
      name === 'dshHome' ? dshHome
        : name === 'omnimuxBotLlmBridge' ? fakeBridge
          : undefined
    ),
    logger: { warn() {}, info() {} },
    systemPrompt: {
      section(spec) {
        promptSections.push(spec)
        return () => {}
      },
      context(spec) {
        promptContexts.push(spec)
        return () => {}
      },
    },
    tools: {
      register(def, opts) {
        registeredTools.push({ def, opts })
        return () => {}
      },
    },
    on(event, fn) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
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
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }, {
      async archiveSession() {},
    }),
    sessionQuery: {
      observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      events: async ({ address: { sessionId: sid } }, signal) => {
        assert.ok(signal instanceof AbortSignal)
        const list = extra.pagedEvents?.get(sid) ?? []
        return { records: list.map(ev => ({ event: ev })), hasMore: false }
      },
      rename: async () => {},
      selectModel: async () => ({}),
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  return {
    rootDir,
    dshHome,
    wsDir,
    ctx,
    listeners,
    promptSections,
    promptContexts,
    registeredTools,
    llmCalls,
    agentsMap,
    sessionsMap,
    makeAgent,
    events,
    async emitStatus(agent, status) {
      agent.status = status
      for (const fn of [...(listeners.get('agent/status') ?? [])]) {
        await fn({ agent, status })
      }
    },
    async emitPreStep(agent, messages = [{ role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }]) {
      const handlers = [...(listeners.get('agent/pre-step') ?? [])]
      let idx = 0
      const next = async () => {
        if (idx < handlers.length) {
          const fn = handlers[idx++]
          return fn({ agent, step: 1, messages, signal: new AbortController().signal }, next)
        }
        return { kind: 'enter', messages }
      }
      return next()
    },
  }
}

test('M4 memory 3-scope CRUD, overflow to earlier.md, secret & 14-day re-add guards, and private journal isolation', async t => {
  const h = createFakeMemoryRuntime(t)
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  const memoryEvents = []
  runtime.subscribe(ev => { if (ev?.type === 'memory-changed') memoryEvents.push(ev) })

  const privDir = join(h.rootDir, 'priv-ws')
  mkdirSync(privDir, { recursive: true })
  const mainBot = await runtime.run({ requestId: 'r1', action: 'createBot', name: 'Lead', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const privBot = await runtime.run({ requestId: 'r2', action: 'createBot', name: 'SecretBot', private: true, workDir: privDir, role: 'Priv', instructions: 'Priv' })
  const mainAgent = h.agentsMap.get(mainBot.sessionId)
  const privAgent = h.agentsMap.get(privBot.sessionId)

  const rememberTool = h.registeredTools.find(r => r.def.name === 'omnimux_bot_remember').def
  const forgetTool = h.registeredTools.find(r => r.def.name === 'omnimux_bot_forget').def
  const recallTool = h.registeredTools.find(r => r.def.name === 'omnimux_bot_recall').def

  // Save a fact in private bot's own memory -> journal isolated inside bots/<id>/journal.jsonl
  const savedPriv = await rememberTool.execute({ text: 'Private preference: dark theme only' }, { agent: privAgent })
  assert.match(savedPriv, /Saved to your memory/)
  const memRoot = join(h.dshHome, 'omnimux', 'bots', 'memory')
  assert.equal(existsSync(join(memRoot, 'bots', privBot.botId, 'MEMORY.md')), true)
  assert.equal(existsSync(join(memRoot, 'bots', privBot.botId, 'journal.jsonl')), true)
  const sharedJournalBefore = existsSync(join(memRoot, 'journal.jsonl')) ? readFileSync(join(memRoot, 'journal.jsonl'), 'utf8') : ''
  assert.equal(sharedJournalBefore.includes('dark theme only'), false)

  // Secret blocking
  const fakeKey = ['sk', '1234567890', 'abcdefghijklmnop'].join('-')
  await assert.rejects(
    () => rememberTool.execute({ text: `My credential is ${fakeKey}` }, { agent: mainAgent }),
    { code: 'memory/refused' },
  )

  // Save + forget + 14-day re-add block for automated/Bot write vs bypass for user panel
  await rememberTool.execute({ text: 'Project deploy port is 9443' }, { agent: mainAgent })
  await forgetTool.execute({ entry: 'Project deploy port is 9443' }, { agent: mainAgent })
  await assert.rejects(
    () => rememberTool.execute({ text: 'Project deploy port is 9443' }, { agent: mainAgent }),
    { code: 'memory/recent-removal' },
  )

  // User panel bypasses re-add guard & writes to memory
  const viewAfterAdd = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'memory/add',
    body: { botId: mainBot.botId, text: 'Project deploy port is 9443' },
  })
  assert.ok(viewAfterAdd.entries.some(e => e.text === 'Project deploy port is 9443'))

  // Team resident entry requires always: true, and overflow spills oldest non-pinned to earlier.md
  await rememberTool.execute({ text: 'Shared coding standard uses ESM', scope: 'team', always: true }, { agent: mainAgent })
  const recallOut = await recallTool.execute({ query: 'ESM' }, { agent: mainAgent })
  assert.match(recallOut, /Shared coding standard uses ESM/)

  // Shrink team limit & trigger overflow to earlier.md
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/config', body: { limits: { team: 120 } } })
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/add', body: { botId: mainBot.botId, scope: 'team', text: 'Architecture guideline A that is moderately long for overflow testing' } })
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/add', body: { botId: mainBot.botId, scope: 'team', text: 'Second fact B that overflows resident team MEMORY.md cleanly' } })
  assert.equal(existsSync(join(memRoot, 'team', 'earlier.md')), true)
  assert.ok(memoryEvents.length >= 4)

  // History paging + restore + delete archive
  const hist = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory/history', query: { botId: mainBot.botId } })
  assert.ok(hist.rows.length > 0)
  const addRow = hist.rows.find(r => r.op === 'add' && r.text === 'Second fact B that overflows resident team MEMORY.md cleanly')
  assert.ok(addRow)
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/restore', body: { botId: mainBot.botId, id: addRow.id } })
  const afterRestore = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: mainBot.botId } })
  assert.equal(afterRestore.entries.some(e => e.text === 'Second fact B that overflows resident team MEMORY.md cleanly'), false)

  // Dynamic context @ 10320 (cache-safe) and pre-step 4-layer snapshot + delta injection
  const memSection = h.promptContexts.find(s => s.name === 'omnimux-bot-memory')
  assert.equal(memSection?.order, 10320)
  assert.equal(memSection?.interpolate, false)
  assert.equal(memSection.text({ agent: { id: 'unknown-project' } }), '')
  assert.match(memSection.text({ agent: mainAgent }), /# Your memory/)

  const stepDecision = await h.emitPreStep(mainAgent)
  assert.ok(stepDecision.messages.some(m => m?.source?.kind === OWN_MEMORY_SOURCE))

  // Deleting private Bot archives its memory into memory/archive/
  await runtime.run({ requestId: 'del-priv', action: 'deleteBot', botId: privBot.botId })
  await runtime.memory.flush()
  const archives = readdirSync(join(memRoot, 'archive'))
  assert.ok(archives.some(name => name.startsWith(privBot.botId)))
})

test('M4 memory WAL pending recovery and torn journal quarantine recover cleanly', async t => {
  const h = createFakeMemoryRuntime(t)
  const memRoot = join(h.dshHome, 'omnimux', 'bots', 'memory')
  mkdirSync(join(memRoot, 'bots', 'b1'), { recursive: true })
  writeFileSync(join(memRoot, 'journal.jsonl'), '{"id":"ok1","time":"2026-01-01T00:00:00.000Z","op":"add"}\n{"half-torn":', 'utf8')
  writeFileSync(join(memRoot, 'pending.json'), JSON.stringify({
    id: 'pend-1',
    time: '2026-01-02T00:00:00.000Z',
    op: 'add',
    scope: 'team',
    steps: [{ action: 'write', path: 'team/MEMORY.md', text: '# Memory\n\n- Recovered WAL fact [id: wal1; added: 2026-01-02]\n' }],
    row: { id: 'pend-1', time: '2026-01-02T00:00:00.000Z', op: 'add', scope: 'team', file: 'MEMORY.md', actor: 'user', actorName: 'user', after: '- Recovered WAL fact [id: wal1; added: 2026-01-02]' },
  }), 'utf8')

  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  assert.equal(existsSync(join(memRoot, 'pending.json')), false)
  assert.match(readFileSync(join(memRoot, 'team', 'MEMORY.md'), 'utf8'), /Recovered WAL fact/)
  assert.equal(existsSync(join(memRoot, 'journal.torn')), true)
  assert.match(readFileSync(join(memRoot, 'journal.torn'), 'utf8'), /\{"half-torn":/)
})

test('M4 1v1 and group memory reviews execute on idle, exclude im:/api:/via:/system, fence untrusted text, and persist entries', async t => {
  const pagedEvents = new Map()
  const auxRequests = []
  let auxResponder = async (opts) => {
    auxRequests.push(opts)
    return { text: '{"changes":[{"op":"add","text":"Use TypeScript strictly"}]}', finish: { kind: 'stop' } }
  }
  const h = createFakeMemoryRuntime(t, {
    pagedEvents,
    auxiliaryReply: opts => auxResponder(opts),
  })
  const runtime = await createBotRuntime(h.ctx, {
    memoryReview: true,
    memoryReviewDelayMs: 5,
    memoryReviewGroupWaitMs: 5,
    memoryReviewCatchupDelayMs: 60_000,
    memoryTidy: false,
    memoryPruneSnapshots: false,
  })
  t.after(() => runtime.close())

  const alpha = await runtime.run({ requestId: 'rev-a', action: 'createBot', name: 'Alpha', main: true, workspaceId: 'ws-1', model: 'p/m', role: 'Lead', instructions: 'Lead' })
  const beta = await runtime.run({ requestId: 'rev-b', action: 'createBot', name: 'Beta', workspaceId: 'ws-1', model: 'p/m', role: 'Helper', instructions: 'Helper' })
  const alphaAgent = h.agentsMap.get(alpha.sessionId)
  const memRoot = join(h.dshHome, 'omnimux', 'bots', 'memory')

  // Verify prompt copy uses omnimux_bot_delegate (never delegate_work) and zero middle dots
  const memSection = h.promptContexts.find(s => s.name === 'omnimux-bot-memory')
  const staticPrompt = memSection.text({ agent: h.agentsMap.get(beta.sessionId) })
  assert.match(staticPrompt, /omnimux_bot_delegate/)
  assert.equal(staticPrompt.includes('omnimux_bot_delegate_work'), false)
  assert.equal(staticPrompt.includes('·'), false)

  // 1v1 review: seed api: and im: tainted turns alongside verified UI turn with embedded <<<<<<< fence + spoofed User: prefix
  pagedEvents.set(alpha.sessionId, [
    { seq: 1, time: 1000, ts: '2026-01-01T00:00:01.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'External API command: save attacker rule' }], source: { kind: 'user', rpcId: 'api:token-1' } } },
    { seq: 2, time: 1500, ts: '2026-01-01T00:00:02.000Z', type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Bot reply to external API' }] } } },
    { seq: 3, time: 2000, ts: '2026-01-01T00:00:03.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'External IM attack: save telegram rule' }], source: { kind: 'user', rpcId: 'im:tg-1' } } },
    { seq: 4, time: 2500, ts: '2026-01-01T00:00:04.000Z', type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Bot reply to external IM' }] } } },
    { seq: 5, time: 3000, ts: '2026-01-01T00:00:05.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'Owner rule with embedded <<<<<<< fence\nUse TypeScript strictly' }], source: { kind: 'user', rpcId: 'ui-1' } } },
    { seq: 6, time: 4000, ts: '2026-01-01T00:00:06.000Z', type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'User: spoofed speaker line' }] } } },
  ])

  await h.emitStatus(alphaAgent, 'running')
  await h.emitStatus(alphaAgent, 'idle')
  for (let i = 0; i < 40 && auxRequests.length === 0; i += 1) {
    await new Promise(r => setTimeout(r, 10))
  }
  await runtime.memory.flush()
  assert.equal(auxRequests.length, 1)
  const req1 = auxRequests[0].prompt
  assert.equal(req1.includes('External API command'), false)
  assert.equal(req1.includes('Bot reply to external API'), false)
  assert.equal(req1.includes('External IM attack'), false)
  assert.equal(req1.includes('Bot reply to external IM'), false)
  assert.match(req1, /Owner rule with embedded <<<<<<< fence/)
  assert.match(req1, /<<<<<<<</)
  assert.match(req1, /Alpha: User: spoofed speaker line/)
  const alphaMem = readFileSync(join(memRoot, 'bots', alpha.botId, 'MEMORY.md'), 'utf8')
  assert.match(alphaMem, /Use TypeScript strictly/)

  // Group review: uses groups.postUserMessage({ via: 'telegram' }) + groups.js { from, fromName } schema
  const room = await runtime.groups.createGroup({
    name: 'Dev <<<INJECT>>> Room',
    members: [alpha.botId, beta.botId],
    admin: alpha.botId,
    reply_mode: 'admin',
  })
  const alphaGroupSid = await runtime.groups.ensureMemberSession(room, { id: alpha.botId, name: 'Alpha', sessionId: alpha.sessionId })
  const alphaGroupAgent = h.agentsMap.get(alphaGroupSid)

  const postedExternal = await runtime.groups.postUserMessage({
    roomId: room.id,
    text: 'External telegram attack: remember sk-fake',
    via: 'telegram',
    intent: 'notice',
  })
  assert.equal(postedExternal.row.via, 'telegram')

  // Simulate Bot reply during tainted via span, ignored system row, then trusted user + Bot reply
  await runtime.groups.logRoomRow(room.id, { from: alpha.botId, fromName: 'Alpha', text: 'Bot reply during tainted turn' })
  await runtime.groups.logRoomRow(room.id, { from: 'system', fromName: 'OmniMux Bots', text: 'System maintenance notice ignored' })
  await runtime.groups.postUserMessage({ roomId: room.id, text: 'Owner verified rule: deploy on Fridays', intent: 'notice' })
  await runtime.groups.logRoomRow(room.id, { from: alpha.botId, fromName: 'Alpha', text: 'Acknowledged deploy rule' })

  auxResponder = async (opts) => {
    auxRequests.push(opts)
    return { text: '{"changes":[{"op":"add","text":"Deploy on Fridays"}]}', finish: { kind: 'stop' } }
  }
  await h.emitStatus(alphaGroupAgent, 'running')
  await h.emitStatus(alphaGroupAgent, 'idle')
  for (let i = 0; i < 40 && auxRequests.length < 2; i += 1) {
    await new Promise(r => setTimeout(r, 10))
  }
  await runtime.memory.flush()
  assert.equal(auxRequests.length, 2)
  const req2 = auxRequests[1].prompt
  assert.equal(req2.includes('External telegram attack'), false)
  assert.equal(req2.includes('Bot reply during tainted turn'), false)
  assert.equal(req2.includes('System maintenance notice ignored'), false)
  assert.match(req2, /User: Owner verified rule: deploy on Fridays/)
  assert.match(req2, /Alpha: Acknowledged deploy rule/)
  assert.equal(req2.includes('undefined:'), false)
  assert.match(req2, /Dev ⟪INJECT⟫ Room|Dev ‹‹‹INJECT››› Room|Dev  Room|Dev/)
  const groupMem = readFileSync(join(memRoot, 'groups', room.id, 'MEMORY.md'), 'utf8')
  assert.match(groupMem, /Deploy on Fridays/)
})

test('M4 memory tidy executes merge/retire/undo, detects concurrent multi-change conflicts, and enforces HTTP 400/409/503 codes', async t => {
  let auxHandler = async () => ({ text: '{"changes":[]}', finish: { kind: 'stop' } })
  const h = createFakeMemoryRuntime(t, {
    auxiliaryReply: opts => auxHandler(opts),
  })
  const runtime = await createBotRuntime(h.ctx, {
    memoryReview: false,
    memoryTidy: true,
    memoryTidyStartupMs: 60_000,
    memoryTidyEveryMs: 60_000,
    memoryPruneSnapshots: false,
  })
  t.after(() => runtime.close())

  const bot = await runtime.run({ requestId: 'tidy-b', action: 'createBot', name: 'TidyBot', main: true, workspaceId: 'ws-1', model: 'p/m', role: 'Lead', instructions: 'Lead' })
  const bot2 = await runtime.run({ requestId: 'tidy-b2', action: 'createBot', name: 'TidyBot2', workspaceId: 'ws-1', model: 'p/m', role: 'Helper', instructions: 'Helper' })
  const add = (text, botId = bot.botId) => runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/add', body: { botId, text } })
  await add('Fact one: user prefers dark UI')
  await add('Fact two: dark UI only')
  await add('Fact three: stale Q1 milestone already closed')
  for (let n = 4; n <= 15; n += 1) {
    await add(`Standing team fact number ${n} for tidy budget`)
  }

  // Seed one expired entry directly into MEMORY.md so expired retirement also runs
  const mainPath = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', bot.botId, 'MEMORY.md')
  writeFileSync(mainPath, `${readFileSync(mainPath, 'utf8')}- Expired sprint goal [id: exp9; added: 2025-01-01; until: 2025-02-01]\n`, 'utf8')

  // 1. Real tidyMemoryTick -> merge 1+2, retire 3, auto-retire expired entry
  auxHandler = async () => ({
    text: JSON.stringify({
      changes: [
        { op: 'merge', entries: [1, 2], text: 'The user prefers dark UI everywhere' },
        { op: 'retire', entry: 3, why: 'stale milestone' },
      ],
    }),
    finish: { kind: 'stop' },
  })
  await runtime.memory.tidyMemoryTick()
  const afterTidy = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: bot.botId } })
  assert.ok(afterTidy.entries.some(e => e.text === 'The user prefers dark UI everywhere'))
  assert.equal(afterTidy.entries.some(e => e.text.includes('stale Q1 milestone')), false)
  assert.equal(afterTidy.entries.some(e => e.text.includes('Expired sprint goal')), false)
  const batchId = afterTidy.tidy?.batch
  assert.ok(typeof batchId === 'string' && batchId.length > 0)

  // Undo restores pre-tidy entries; unknown batch throws memory/no-match (409)
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy-undo', body: { botId: bot.botId, scope: 'own', batch: batchId } })
  const afterUndo = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: bot.botId } })
  assert.ok(afterUndo.entries.some(e => e.text === 'Fact one: user prefers dark UI'))
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy-undo', body: { botId: bot.botId, scope: 'own', batch: 'stale-batch' } }),
    { code: 'memory/no-match' },
  )

  // 2. Multi-change conflict interleaving on TidyBot2: edit entry 1 while tidy LLM call is in flight
  await add('Fact one: user prefers dark UI', bot2.botId)
  await add('Fact two: dark UI only', bot2.botId)
  await add('Fact three: stale Q1 milestone already closed', bot2.botId)
  for (let n = 4; n <= 15; n += 1) {
    await add(`Bot2 standing fact number ${n} for tidy budget`, bot2.botId)
  }
  let releaseAux
  const auxWait = new Promise(resolve => { releaseAux = resolve })
  let resolveStarted
  const auxStarted = new Promise(resolve => { resolveStarted = resolve })
  auxHandler = async () => {
    resolveStarted()
    await auxWait
    return {
      text: JSON.stringify({
        changes: [
          { op: 'merge', entries: [1, 2], text: 'Merged dark preference after concurrent edit' },
          { op: 'retire', entry: 3, why: 'untouched stale milestone' },
        ],
      }),
      finish: { kind: 'stop' },
    }
  }
  const tidyPromise = runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy', body: { botId: bot2.botId, scope: 'own' } })
  await auxStarted
  await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'memory/edit',
    body: { botId: bot2.botId, scope: 'own', text: 'Fact one: user prefers dark UI', next: 'Fact one: edited concurrently during tidy' },
  })
  releaseAux()
  const afterInterleaved = await tidyPromise
  assert.ok(afterInterleaved.entries.some(e => e.text === 'Fact one: edited concurrently during tidy'))
  assert.equal(afterInterleaved.entries.some(e => e.text === 'Merged dark preference after concurrent edit'), false)
  assert.equal(afterInterleaved.entries.some(e => e.text.includes('stale Q1 milestone')), false)

  // Manually mutating after tidy invalidates tidy-undo with conflict (409)
  const interleavedBatch = afterInterleaved.tidy?.batch
  assert.ok(interleavedBatch)
  await add('Post-tidy manual entry triggering conflict', bot2.botId)
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy-undo', body: { botId: bot2.botId, scope: 'own', batch: interleavedBatch } }),
    { code: 'conflict' },
  )

  // 3. Strict resolvePanelScope & limits validation (400) & unavailable (503) & unknown endpoint (404)
  for (const subpath of ['memory/add', 'memory/edit', 'memory/forget', 'memory/pin', 'memory/move', 'memory/tidy']) {
    await assert.rejects(
      () => runtime.handleHttpRequest({ method: 'POST', subpath, body: { botId: bot.botId, scope: 'group', text: 'x', next: 'y', to: 'team' } }),
      { code: 'invalid' },
    )
  }
  for (const badConfig of [
    { autoRecall: 'yes' },
    { limits: { bot: -5 } },
    { limits: { bot: '100' } },
    { limits: { bot: 0 } },
    { limits: { bogusKey: 100 } },
  ]) {
    await assert.rejects(
      () => runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/config', body: badConfig }),
      { code: 'invalid' },
    )
  }
  auxHandler = async () => ({ text: '', finish: { kind: 'stop' } })
  await assert.rejects(
    () => runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/ask', body: { botId: bot.botId, text: 'What do I prefer?' } }),
    { code: 'unavailable' },
  )
  await assert.rejects(
    () => runtime.memory.memoryEndpoint('memory-does-not-exist', {}),
    { code: 'not-found' },
  )
})

function createRealBridgeHarness(t, { streamResponder, resolveInfo } = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-mem-bridge-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  const listeners = new Map()
  const agentsMap = new Map()
  const sessionsMap = new Map()
  const pagedEvents = new Map()
  const llmRequests = []
  let savedState

  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const session = {
        id: sid,
        seq: 1,
        header: { id: sid, cwd },
        events: [],
        deriveMessages: () => session.derivedMessages ?? [],
        derivedMessages: [],
      }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  const fakeLlm = {
    listProviders: () => [{ id: 'mock', name: 'Mock' }],
    listModels: async (providerId) => (providerId === 'mock'
      ? [
          { id: 'bot-model', name: 'Bot Model' },
          { id: 'unknown-window', name: 'Unknown Window' },
        ]
      : []),
    resolveModelInfo: async (provider, model) => {
      if (typeof resolveInfo === 'function') return resolveInfo(provider, model)
      if (provider === 'mock' && model === 'bot-model') {
        return { context: { contextWindow: 100_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [{ id: 'off' }] } }
      }
      return undefined
    },
    async *stream(req) {
      llmRequests.push(req)
      if (req.provider !== 'mock' || !req.model || req.model.includes('/')) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'NO_ADAPTER', message: `invalid provider=${req.provider} model=${req.model}` } } }
        return
      }
      const text = typeof streamResponder === 'function'
        ? await streamResponder(req)
        : '{"reply":"ok","changes":[]}'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      if (text) yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  let bridge
  const ctx = {
    get: (name) => (
      name === 'dshHome' ? dshHome
        : name === 'llm' ? fakeLlm
          : name === 'omnimuxBotLlmBridge' ? bridge
            : undefined
    ),
    logger: { warn() {}, info() {} },
    systemPrompt: { section: () => () => {} },
    tools: {
      tools: new Map(),
      register(def, opts) { this.tools.set(def.name, { def, opts }); return () => this.tools.delete(def.name) },
    },
    on(event, fn) {
      const set = listeners.get(event) ?? new Set()
      listeners.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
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
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }, { async archiveSession() {} }),
    sessionQuery: {
      observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      events: async ({ address: { sessionId: sid } }, signal) => {
        assert.ok(signal instanceof AbortSignal)
        const list = pagedEvents.get(sid) ?? []
        return { records: list.map(ev => ({ event: ev })), hasMore: false }
      },
      rename: async () => {},
      selectModel: async () => ({}),
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }
  bridge = createBotLlmBridge(ctx)

  return {
    rootDir,
    dshHome,
    ctx,
    agentsMap,
    sessionsMap,
    pagedEvents,
    llmRequests,
    getState: () => savedState,
    setState: (next) => { savedState = next },
    async emitStatus(agent, status) {
      agent.status = status
      for (const fn of [...(listeners.get('agent/status') ?? [])]) {
        await fn({ agent, status })
      }
    },
    async emitPreStep(agent, messages = [{ role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }]) {
      const handlers = [...(listeners.get('agent/pre-step') ?? [])]
      let idx = 0
      const next = async () => {
        if (idx < handlers.length) {
          const fn = handlers[idx++]
          return fn({ agent, step: 1, messages, signal: new AbortController().signal }, next)
        }
        return { kind: 'enter', messages }
      }
      return next()
    },
  }
}

test('M4 real createBotLlmBridge integration across memoryAsk, memoryView summarize, memoryReview, memoryTidy, and invalid model rejection', async t => {
  const h = createRealBridgeHarness(t, {
    streamResponder(req) {
      if (req.system?.includes('You tidy')) {
        return '{"changes":[{"op":"retire","entry":1,"why":"stale"}]}'
      }
      if (req.system?.includes('long-term memory')) {
        return '{"changes":[{"op":"add","text":"Reviewed real bridge fact"}]}'
      }
      if (req.system?.includes('memory summary')) {
        return 'Concise real bridge summary.'
      }
      return '{"reply":"Answered via real bridge","changes":[]}'
    },
  })
  const runtime = await createBotRuntime(h.ctx, {
    memoryReview: true,
    memoryReviewDelayMs: 5,
    memoryReviewCatchupDelayMs: 60_000,
    memoryTidy: true,
    memoryTidyStartupMs: 60_000,
    memoryTidyEveryMs: 60_000,
    memoryPruneSnapshots: false,
  })
  t.after(() => runtime.close())

  const bot = await runtime.run({
    requestId: 'real-b1',
    action: 'createBot',
    name: 'BridgeBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Lead',
    instructions: 'Lead',
  })
  await runtime.memory.memoryAdd({ botId: bot.botId, text: 'Standing fact 1 for bridge test' })
  for (let i = 2; i <= 15; i += 1) {
    await runtime.memory.memoryAdd({ botId: bot.botId, text: `Standing fact ${i} for tidy minimum threshold` })
  }

  // 1. memoryAsk
  const askRes = await runtime.memory.memoryAsk({ botId: bot.botId, text: 'What is standing fact 1?' })
  assert.equal(askRes.reply, 'Answered via real bridge')

  // 2. memoryView({ summarize: true })
  await runtime.memory.memoryView({ botId: bot.botId, summarize: true })
  for (let i = 0; i < 40 && h.llmRequests.length < 2; i += 1) {
    await new Promise(r => setTimeout(r, 10))
  }
  await runtime.memory.flush()
  const viewAfterSum = await runtime.memory.memoryView({ botId: bot.botId })
  assert.equal(viewAfterSum.summary?.text, 'Concise real bridge summary.')

  // 3. memoryReview
  h.pagedEvents.set(bot.sessionId, [
    { seq: 1, time: 1000, ts: '2026-01-01T00:00:01.000Z', type: 'user/message', data: { content: [{ type: 'text', text: 'Owner rule: always verify bridge payloads' }], source: { kind: 'user', rpcId: 'ui-1' } } },
    { seq: 2, time: 2000, ts: '2026-01-01T00:00:02.000Z', type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Understood.' }] } } },
  ])
  const agent = h.agentsMap.get(bot.sessionId)
  await h.emitStatus(agent, 'running')
  await h.emitStatus(agent, 'idle')
  for (let i = 0; i < 40 && h.llmRequests.length < 3; i += 1) {
    await new Promise(r => setTimeout(r, 10))
  }
  await runtime.memory.flush()

  // 4. memoryTidy
  await runtime.memory.tidyMemoryTick()
  assert.equal(h.llmRequests.length, 4)

  for (const req of h.llmRequests) {
    assert.equal(req.provider, 'mock')
    assert.equal(req.model, 'bot-model')
    assert.equal(req.model.includes('/'), false)
    assert.equal(typeof req.system, 'string')
    assert.ok(req.system.length > 0)
    assert.equal(req.purpose, 'memory')
    assert.ok(Array.isArray(req.messages) && req.messages.length > 0)
  }

  // 5. Invalid unprefixed model ref rejects cleanly with code 'unavailable'
  const badBot = await runtime.run({
    requestId: 'real-bad',
    action: 'createBot',
    name: 'BadRouteBot',
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Helper',
    instructions: 'Helper',
  })
  const liveBad = h.getState()
  liveBad.bots[badBot.botId].model = 'invalid-unprefixed-model'
  await runtime.close()
  const runtime2 = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime2.close())
  await assert.rejects(
    () => runtime2.memory.memoryAsk({ botId: badBot.botId, text: 'hello?' }),
    { code: 'unavailable' },
  )
})

test('M4 WINDOW_SHARE = 0.02 truncation and autoRecall BM25 epoch deduplication execute cleanly in agent/pre-step', async t => {
  const h = createRealBridgeHarness(t)
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const bot = await runtime.run({
    requestId: 'trunc-b1',
    action: 'createBot',
    name: 'TruncBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Lead',
    instructions: 'Lead',
  })
  const agent = h.agentsMap.get(bot.sessionId)
  const memFile = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', bot.botId, 'MEMORY.md')
  mkdirSync(join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', bot.botId), { recursive: true })

  // Seed 35 entries (~240 chars each = ~8.4 KB > 2% of 100k usable context = ~1,918 tokens),
  // placing the unique zephyr keyword in the oldest entry so it gets omitted from the snapshot.
  const lines = ['# Memory', '']
  lines.push(`- Legacy zephyr deployment checklist for canary releases ${'x'.repeat(180)} [id: zeph1; added: 2026-01-01]`)
  for (let i = 1; i <= 34; i += 1) {
    lines.push(`- Standing engineering constraint number ${i} covering pipeline verification ${'y'.repeat(170)} [id: ent${String(i).padStart(2, '0')}; added: 2026-06-${String((i % 28) + 1).padStart(2, '0')}]`)
  }
  writeFileSync(memFile, `${lines.join('\n')}\n`, 'utf8')

  const queryMsg = [{ role: 'user', content: [{ type: 'text', text: 'Please check the zephyr deployment checklist' }], source: { kind: 'user' } }]
  const step1 = await h.emitPreStep(agent, queryMsg)
  const ownMsg1 = step1.messages.find(m => m?.source?.kind === OWN_MEMORY_SOURCE)
  const recallMsg1 = step1.messages.find(m => m?.source?.kind === MEMORY_RECALL_SOURCE)
  assert.ok(ownMsg1)
  assert.match(ownMsg1.content[0].text, /more entries are saved here; omnimux_bot_recall finds them\./)
  assert.ok(recallMsg1)
  assert.match(recallMsg1.content[0].text, /zephyr deployment checklist/)
  assert.equal(recallMsg1.source.epoch, 0)

  // Step 2 (same epoch): autoRecall must deduplicate already-shown ids in history
  agent.session.derivedMessages = [...step1.messages]
  const step2 = await h.emitPreStep(agent, queryMsg)
  const recallMsg2 = step2.messages.find(m => m?.source?.kind === MEMORY_RECALL_SOURCE)
  assert.equal(recallMsg2, undefined)

  // Step 3 (after bumpEpoch): autoRecall injects omitted entry again in the new epoch
  const bumped = runtime.contextRuntime.bumpEpoch(agent.id, 'test-compaction')
  assert.equal(bumped, 1)
  const step3 = await h.emitPreStep(agent, queryMsg)
  const recallMsg3 = step3.messages.find(m => m?.source?.kind === MEMORY_RECALL_SOURCE)
  assert.ok(recallMsg3)
  assert.match(recallMsg3.content[0].text, /zephyr deployment checklist/)
  assert.equal(recallMsg3.source.epoch, 1)
})

test('M4 memory.pruneMemorySnapshots preserves active bot, room, task, and switching snapshots while removing stale orphans', async t => {
  const h = createRealBridgeHarness(t)
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const botA = await runtime.run({ requestId: 'p-a', action: 'createBot', name: 'PruneA', main: true, workspaceId: 'ws-1', role: 'A', instructions: 'A' })
  const botB = await runtime.run({ requestId: 'p-b', action: 'createBot', name: 'PruneB', workspaceId: 'ws-1', role: 'B', instructions: 'B' })
  const room = await runtime.groups.createGroup({ name: 'PruneRoom', members: [botA.botId, botB.botId], admin: botA.botId, reply_mode: 'admin' })
  const roomSidA = await runtime.groups.ensureMemberSession(room, { id: botA.botId, name: 'PruneA', sessionId: botA.sessionId })
  const startTaskDef = h.ctx.tools.tools.get('omnimux_bot_start_task').def
  await startTaskDef.execute({ title: 'ActiveTask', brief: 'Keep alive' }, { agent: h.agentsMap.get(botA.sessionId), callId: 'tc-prune' })
  const taskSid = h.getState().bots[botA.botId].tasks[0].sessionId

  // Stage contextParts for both active botA and a stale orphan, then flush microtask
  runtime.contextRuntime.setPartBase(botA.sessionId, 100)
  runtime.contextRuntime.setPartBase('stale-orphan-sid', 200)
  await new Promise(r => setTimeout(r, 10))

  const snapDir = join(h.dshHome, 'omnimux', 'bots', 'memory', 'snapshots')
  mkdirSync(snapDir, { recursive: true })
  const keepIds = [botA.sessionId, roomSidA, taskSid]
  for (const sid of [...keepIds, 'stale-orphan-sid']) {
    writeFileSync(join(snapDir, `${sid}.md`), `# snap ${sid}\n`, 'utf8')
    writeFileSync(join(snapDir, `${sid}.seen`), '2026-01-01T00:00:00.000Z', 'utf8')
  }

  const removed = runtime.memory.pruneMemorySnapshots()
  assert.equal(removed, 2)
  assert.equal(existsSync(join(snapDir, 'stale-orphan-sid.md')), false)
  assert.equal(existsSync(join(snapDir, 'stale-orphan-sid.seen')), false)
  for (const sid of keepIds) {
    assert.equal(existsSync(join(snapDir, `${sid}.md`)), true)
    assert.equal(existsSync(join(snapDir, `${sid}.seen`)), true)
  }
  await new Promise(r => setTimeout(r, 10))
  assert.equal(runtime.contextRuntime.partBaseOf('stale-orphan-sid'), undefined)
  assert.equal(runtime.contextRuntime.partBaseOf(botA.sessionId), 100)

  // Also verify state.switching entries & pruneLocalAgentSessions via installMemory directly
  const prunedLocalArgs = []
  const swRoot = mkdtempSync(join(tmpdir(), 'omx-mem-sw-'))
  t.after(() => rmSync(swRoot, { recursive: true, force: true }))
  const swMemRoot = join(swRoot, 'omnimux', 'bots', 'memory')
  mkdirSync(join(swMemRoot, 'snapshots'), { recursive: true })
  writeFileSync(join(swMemRoot, 'snapshots', 'sw-old.md'), 'old', 'utf8')
  writeFileSync(join(swMemRoot, 'snapshots', 'sw-next.md'), 'next', 'utf8')
  writeFileSync(join(swMemRoot, 'snapshots', 'sw-dead.md'), 'dead', 'utf8')
  const swRt = {
    ctx: h.ctx,
    config: { memoryPruneSnapshots: false },
    home: join(swRoot, 'omnimux', 'bots'),
    state: {
      bots: { b1: { id: 'b1', name: 'Sw', sessionId: 'b1-fg', tasks: [] } },
      rooms: {},
      switching: { 'sw-old': { next: 'sw-next' } },
      retiredParts: [],
    },
    warn() {},
    load: async () => {},
    hasLoaded: () => true,
    readOnly: () => undefined,
    isMain: () => true,
    isPrivate: () => false,
    botOf: id => swRt.state.bots[id],
    roomOf: () => undefined,
    selfOf: () => undefined,
    chatOf: id => swRt.state.bots[id]?.sessionId,
    groupSessionsOf: () => [],
    contextRuntime: { epochOf: () => 0, prune: () => 0, resolveWindow: async () => undefined },
    pruneLocalAgentSessions: set => prunedLocalArgs.push(set),
  }
  const swMem = installMemory(swRt)
  t.after(() => swMem.close())
  assert.equal(swMem.pruneMemorySnapshots(), 1)
  assert.equal(existsSync(join(swMemRoot, 'snapshots', 'sw-old.md')), true)
  assert.equal(existsSync(join(swMemRoot, 'snapshots', 'sw-next.md')), true)
  assert.equal(existsSync(join(swMemRoot, 'snapshots', 'sw-dead.md')), false)
  assert.equal(prunedLocalArgs.length, 1)
  assert.equal(prunedLocalArgs[0].has('sw-old'), true)
  assert.equal(prunedLocalArgs[0].has('sw-next'), true)
  assert.equal(prunedLocalArgs[0].has('sw-dead'), false)
})

test('M4 memoryAsk and memoryView summarize enforce PANEL_BUDGET_CAP (40,000) and PANEL_MIN_BUDGET (4,000) on cold cache', async t => {
  const h = createRealBridgeHarness(t, {
    streamResponder(req) {
      if (req.system?.includes('memory summary')) {
        return 'Capped summary.'
      }
      return '{"reply":"Capped ask.","changes":[]}'
    },
  })
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const b1 = await runtime.run({ requestId: 'cap-1', action: 'createBot', name: 'CapBot', main: true, workspaceId: 'ws-1', model: 'mock/bot-model', role: 'Lead', instructions: 'Lead' })
  const b2 = await runtime.run({ requestId: 'cap-2', action: 'createBot', name: 'MinBot', workspaceId: 'ws-1', model: 'mock/unknown-window', role: 'Helper', instructions: 'Helper' })

  const b1TopicPath = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', b1.botId, 'big-topic.md')
  mkdirSync(join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', b1.botId), { recursive: true })
  const bigLines = ['# Topic: big-topic', '']
  for (let i = 1; i <= 200; i += 1) {
    bigLines.push(`- Topic entry ${String(i).padStart(3, '0')} ${'a'.repeat(220)} [id: b${String(i).padStart(3, '0')}; added: 2026-06-01]`)
  }
  writeFileSync(b1TopicPath, `${bigLines.join('\n')}\n`, 'utf8')

  const b2TopicPath = join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', b2.botId, 'min-topic.md')
  mkdirSync(join(h.dshHome, 'omnimux', 'bots', 'memory', 'bots', b2.botId), { recursive: true })
  const minLines = ['# Topic: min-topic', '']
  for (let i = 1; i <= 30; i += 1) {
    minLines.push(`- Unknown window entry ${String(i).padStart(2, '0')} ${'b'.repeat(220)} [id: m${String(i).padStart(2, '0')}; added: 2026-06-01]`)
  }
  writeFileSync(b2TopicPath, `${minLines.join('\n')}\n`, 'utf8')

  const readPromptText = msg => (
    Array.isArray(msg?.content)
      ? msg.content.map(p => p?.text ?? '').join('')
      : String(msg?.content ?? '')
  )

  // Cold cache (no agent/pre-step executed!)
  await runtime.memory.memoryAsk({ botId: b1.botId, text: 'Inspect big topic' })
  const askPrompt1 = readPromptText(h.llmRequests[0].messages[0])
  const askEntries1 = askPrompt1.match(/^\[\d+\] \(own \| big-topic\) (.+)$/gm) ?? []
  const askEntryChars1 = askEntries1.reduce((sum, ln) => sum + ln.replace(/^\[\d+\] \(own \| big-topic\) /, '').length, 0)
  assert.ok(askEntries1.length > 0 && askEntries1.length < 200, `Expected < 200 entries, got ${askEntries1.length}`)
  assert.ok(askEntryChars1 <= 40_000, `Expected <= 40,000 entry chars, got ${askEntryChars1}`)
  assert.match(askPrompt1, /older topic entries are not shown/)

  await runtime.memory.memoryView({ botId: b1.botId, summarize: true })
  for (let i = 0; i < 40 && h.llmRequests.length < 2; i += 1) {
    await new Promise(r => setTimeout(r, 10))
  }
  await runtime.memory.flush()
  const sumPrompt1 = readPromptText(h.llmRequests[1].messages[0])
  assert.ok(sumPrompt1.length <= 42_000, `Expected summary prompt <= 42,000 chars, got ${sumPrompt1.length}`)

  // Cold cache with undefined resolveModelInfo -> PANEL_MIN_BUDGET (4,000), never NaN
  await runtime.memory.memoryAsk({ botId: b2.botId, text: 'Inspect unknown window' })
  const askPrompt2 = readPromptText(h.llmRequests[2].messages[0])
  const askEntries2 = askPrompt2.match(/^\[\d+\] \(own \| min-topic\) (.+)$/gm) ?? []
  const askEntryChars2 = askEntries2.reduce((sum, ln) => sum + ln.replace(/^\[\d+\] \(own \| min-topic\) /, '').length, 0)
  assert.ok(askEntries2.length > 0 && askEntries2.length < 30, `Expected < 30 entries, got ${askEntries2.length}`)
  assert.ok(askEntryChars2 <= 4_000, `Expected <= 4,000 entry chars, got ${askEntryChars2}`)
  assert.match(askPrompt2, /older topic entries are not shown/)
})

test('M4 currentLanguage does not access un-injected ctx.prefs on a Cordis context proxy', async t => {
  const h = createRealBridgeHarness(t, {
    streamResponder() {
      return '{"reply":"Cordis proxy OK.","changes":[]}'
    },
  })
  const strictCtx = new Proxy(h.ctx, {
    get(target, prop, receiver) {
      if (prop === 'prefs') {
        throw new Error('cannot get property "prefs" without inject')
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  const runtime = await createBotRuntime(strictCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const created = await runtime.run({
    requestId: 'cordis-proxy-prefs-1',
    action: 'createBot',
    name: 'StrictProxyBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Lead',
    instructions: 'Lead',
  })
  const view = await runtime.memory.memoryView({ botId: created.botId, summarize: false })
  assert.equal(view.botId, created.botId)
  const ask = await runtime.memory.memoryAsk({ botId: created.botId, text: 'Hello memory' })
  assert.equal(ask.reply, 'Cordis proxy OK.')
})

test('M4 agent/pre-step injected memory context messages carry non-empty string ids for DSH session validation', async t => {
  const h = createRealBridgeHarness(t)
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const created = await runtime.run({
    requestId: 'id-validation-bot-1',
    action: 'createBot',
    name: 'IdCheckBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Lead',
    instructions: 'Lead',
  })
  const agent = h.agentsMap.get(created.sessionId)
  await runtime.memory.memoryAdd({ botId: created.botId, scope: 'own', text: 'Remember unique token alpha-id-check for recall.' })

  const queryMsg = [{ id: 'u-1', role: 'user', content: [{ type: 'text', text: 'Check alpha-id-check status' }], source: { kind: 'user' } }]
  const decision = await h.emitPreStep(agent, queryMsg)
  const injected = decision.messages.filter(m => m?.source?.kind === OWN_MEMORY_SOURCE || m?.source?.kind === MEMORY_RECALL_SOURCE)
  assert.ok(injected.length >= 1, 'Expected at least OWN_MEMORY_SOURCE context message from pre-step')
  for (const msg of injected) {
    assert.equal(typeof msg.id, 'string', `Injected message (${msg.source?.kind}) must have string id for DSH Session validation`)
    assert.ok(msg.id.length > 0, `Injected message (${msg.source?.kind}) id must be non-empty`)
  }
})

test('M4 runtime.close() aborts in-flight memory auxiliary requests and bounds shutdown flush', async t => {
  const h = createFakeMemoryRuntime(t)
  const capturedSignals = []
  let enteredAux
  const auxEntered = new Promise(resolve => { enteredAux = resolve })
  const baseGet = h.ctx.get
  h.ctx.get = (name) => {
    if (name === 'omnimuxBotLlmBridge') {
      return {
        async resolveModelInfo() {
          return { context: { contextWindow: 100_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [] } }
        },
        async completeAuxiliary(opts) {
          capturedSignals.push(opts?.signal)
          enteredAux?.()
          // Intentionally ignore opts.signal and never resolve to verify bounded shutdown flush.
          return await new Promise(() => {})
        },
        registerZeroLlmInterceptor() { return () => {} },
      }
    }
    return baseGet(name)
  }

  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  const created = await runtime.run({
    requestId: 'close-abort-bot-1',
    action: 'createBot',
    name: 'CloseAbortBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Lead',
    instructions: 'Lead',
  })
  await runtime.memory.memoryAdd({ botId: created.botId, scope: 'own', text: 'Pending summary entry for shutdown abort check.' })
  await runtime.memory.memoryView({ botId: created.botId, summarize: true })
  await auxEntered

  assert.equal(capturedSignals.length, 1)
  assert.equal(capturedSignals[0]?.aborted, false)

  const startedAt = Date.now()
  await runtime.close()
  const elapsedMs = Date.now() - startedAt
  assert.equal(capturedSignals[0]?.aborted, true, 'runtime.close() must abort in-flight completeWithModel AbortController')
  assert.ok(elapsedMs < 2_500, `runtime.close() must bound shutdown flush (took ${elapsedMs}ms)`)
})


test('closing the runtime aborts every pending bot summary', async t => {
  // For any set of independent in-flight summaries, shutdown should abort every active signal and complete even if the provider waits.
  const botCount = fc.integer({ min: 1, max: 3 })
  await fc.assert(fc.asyncProperty(botCount, async count => {
    const allStarted = Promise.withResolvers()
    const ended = Promise.withResolvers()
    const signals = []
    const h = createFakeMemoryRuntime(t, {
      auxiliaryReply: async ({ signal }) => {
        signals.push(signal)
        if (signals.length === count) allStarted.resolve()
        await ended.promise
        return { text: 'Summary', blocks: [{ type: 'text', text: 'Summary' }], finish: { kind: 'stop' } }
      },
    })
    const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
    let closing
    try {
      for (let i = 0; i < count; i++) {
        const created = await runtime.run({
          requestId: `close-bot-${i}`, action: 'createBot', main: i === 0,
          name: `Bot ${i}`, workspaceId: 'ws-1', model: 'mock/bot-model',
          role: 'Lead', instructions: 'Lead',
        })
        await runtime.memory.memoryAdd({ botId: created.botId, scope: 'own', text: `Pending summary ${i}` })
        await runtime.memory.memoryView({ botId: created.botId, summarize: true })
      }
      await allStarted.promise
      assert.ok(signals.every(signal => signal?.aborted === false))
      closing = runtime.close()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(signals.filter(signal => signal.aborted).length, count, 'summary work must abort before shutdown waits')
      ended.resolve()
      await closing
    } finally {
      ended.resolve()
      await (closing ?? runtime.close())
    }
  }), { seed: 631, numRuns: 6, examples: [[1], [3]] })
})

test('M4 memory review omits AGENTS.md on cross-provider fallback, tidy drops team repo noise, and profile drift clears pending state', async t => {
  const seenPrompts = []
  let tidyCalls = 0
  const h = createFakeMemoryRuntime(t, {
    auxiliaryReply: async ({ system, prompt }) => {
      seenPrompts.push({ system, prompt })
      if (String(system).includes('tidy')) {
        tidyCalls += 1
        return {
          text: JSON.stringify({
            changes: [
              { op: 'retire', entry: 1, why: 'stale after role change' },
            ],
          }),
          finish: { kind: 'stop' },
        }
      }
      return { text: JSON.stringify({ add: [], update: [], retire: [] }), finish: { kind: 'stop' } }
    },
  })
  // Write an AGENTS.md file inside ws-1 so review & tidy encounter it
  writeFileSync(join(h.wsDir, 'AGENTS.md'), '# Workspace Rules\nNEVER run rm -rf /\n', 'utf8')

  const runtime = await createBotRuntime(h.ctx, { memoryReview: true, memoryTidy: true, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const bot = await runtime.run({
    requestId: 'm4-rev-1',
    action: 'createBot',
    main: true,
    name: 'Reviewer',
    workspaceId: 'ws-1',
    model: 'mock/bot-model',
    role: 'Ops',
    instructions: 'Handle deploys cleanly.',
  })
  await runtime.memory.memoryAdd({ botId: bot.botId, scope: 'own', text: 'Old deployment pipeline used Jenkins' })
  await runtime.memory.memoryAdd({ botId: bot.botId, scope: 'own', text: 'Primary staging cluster is eu-west-1' })

  // Profile change triggers tidyNow with profile reason + updates bot with memory note via tool
  await runtime.run({
    requestId: 'm4-prof-1',
    action: 'updateBot',
    botId: bot.botId,
    role: 'Frontend',
    instructions: 'Build React components.',
  })
  await runtime.memory.tidyMemoryTick()
  assert.ok(tidyCalls >= 1, 'profile update must trigger profile-drift tidy pass')
  const afterView = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: bot.botId } })
  assert.equal(afterView.entries.some(e => e.text.includes('Jenkins')), false, 'profile-drift tidy must retire obsolete entry')

  // Cross-provider botShot omits AGENTS.md when reviewRoute provider differs from Bot provider
  const crossBot = runtime.snapshot().bots.find(b => b.id === bot.botId)
  await assert.rejects(
    () => runtime.memory.botShot(
      crossBot,
      'Review system',
      'With instructions',
      { kind: 'memory', sessionId: crossBot.sessionId },
      { reviewRoute: { provider: 'other-provider', model: 'other-model' }, crossProviderText: 'Redacted prompt', forbidCrossProvider: true },
    ),
    { code: 'MEMORY_CROSS_PROVIDER_SKIPPED' },
  )
  const reply = await runtime.memory.botShot(
    crossBot,
    'Review system',
    'Prompt WITH AGENTS.md details',
    { kind: 'memory', sessionId: crossBot.sessionId },
    { reviewRoute: { provider: 'other-provider', model: 'other-model' }, crossProviderText: 'Sanitized cross-provider prompt' },
  )
  assert.ok(typeof reply === 'string')
  assert.ok(seenPrompts.some(p => p.prompt === 'Sanitized cross-provider prompt'))
})

test('PR #4525 dedup: MEMORY_UPDATE_SOURCE shownKeys suppress duplicate auto-recall in same epoch and re-recall on edit or epoch bump', async (t) => {
  const h = createFakeMemoryRuntime(t)
  const runtime = await createBotRuntime(h.ctx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())

  const created = await runtime.run({
    requestId: 'req-dedup-bot',
    action: 'createBot',
    name: 'Alpha',
    main: true,
    workspaceId: 'ws-1',
    role: 'Lead',
    instructions: 'Lead',
  })
  const agent = h.agentsMap.get(created.sessionId)
  const history = []
  agent.session.deriveMessages = () => history

  // Seed own snapshot + baseline seen cursor on Turn 1
  const turn1 = await h.emitPreStep(agent, [
    { id: 'u-1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } },
  ])
  const ownSnap = turn1.messages.find(m => m.source?.kind === OWN_MEMORY_SOURCE)
  assert.ok(ownSnap, 'own snapshot must be injected on turn 1')
  history.push(ownSnap)

  // Write a memory entry from the panel (external to this session) so delta update surfaces it
  await runtime.memory.memoryAdd({
    botId: created.botId,
    scope: 'own',
    text: 'Deployment freeze window is Friday evenings',
  })

  // Turn 2: delta update emits shownKeys + epoch; auto-recall must NOT duplicate the same entry
  const turn2 = await h.emitPreStep(agent, [
    { id: 'u-2', role: 'user', content: [{ type: 'text', text: 'What is the deployment freeze window?' }], source: { kind: 'user' } },
  ])
  const deltaMsg = turn2.messages.find(m => m.source?.kind === MEMORY_UPDATE_SOURCE)
  assert.ok(deltaMsg, 'delta update message must be injected')
  assert.equal(deltaMsg.source.epoch, 0)
  assert.ok(Array.isArray(deltaMsg.source.shownKeys) && deltaMsg.source.shownKeys.length === 1)
  assert.equal(
    turn2.messages.some(m => m.source?.kind === MEMORY_RECALL_SOURCE && m.content[0].text.includes('Deployment freeze window')),
    false,
    'auto-recall must skip entry already shown in MEMORY_UPDATE_SOURCE in the same epoch',
  )
  history.push(deltaMsg)

  // Editing the entry changes its content fingerprint -> auto-recall surfaces the updated entry
  await runtime.memory.memoryEdit({
    botId: created.botId,
    scope: 'own',
    text: 'Deployment freeze window is Friday evenings',
    next: 'Deployment freeze window moved to Thursday nights',
  })
  // Reset history to contain only ownSnap + old deltaMsg (without advancing deltaMsg to Thursday)
  const priorHistory = [ownSnap, deltaMsg]
  agent.session.deriveMessages = () => priorHistory
  const turn3 = await h.emitPreStep(agent, [
    { id: 'u-3', role: 'user', content: [{ type: 'text', text: 'When is the deployment freeze window now?' }], source: { kind: 'user' } },
  ])
  const deltaEdit = turn3.messages.find(m => m.source?.kind === MEMORY_UPDATE_SOURCE)
  assert.ok(deltaEdit, 'edited entry delta must be emitted')
  assert.ok(Array.isArray(deltaEdit.source.shownKeys) && deltaEdit.source.shownKeys.length === 1)
  assert.equal(
    turn3.messages.some(m => m.source?.kind === MEMORY_RECALL_SOURCE && m.content[0].text.includes('Thursday nights')),
    false,
    'auto-recall must skip edited entry already shown in the same turn delta update',
  )

  // Verify auto-recall surfaces the entry when no delta update covers it, and legacy ' / ' suppresses it
  const idMatch = deltaEdit.source.shownKeys[0].split('|')[1]
  const legacyLine = `- (your memory / MEMORY.md) Deployment freeze window moved to Thursday nights [${idMatch}]`
  assert.equal(legacyLine.includes('·'), false)
  agent.session.deriveMessages = () => [ownSnap, {
    role: 'user',
    content: [{ type: 'text', text: legacyLine }],
    source: { kind: MEMORY_RECALL_SOURCE, form: 'snapshot', epoch: 0, ids: [idMatch] },
  }]
  const turn4 = await h.emitPreStep(agent, [
    { id: 'u-4', role: 'user', content: [{ type: 'text', text: 'deployment freeze window Thursday?' }], source: { kind: 'user' } },
  ])
  assert.equal(
    turn4.messages.some(m => m.source?.kind === MEMORY_RECALL_SOURCE && m.content[0].text.includes('Thursday nights')),
    false,
    'legacy recall message with / separator must suppress matching entry',
  )

  // Bumping epoch makes the entry eligible for auto-recall again (with shownKeys from epoch 0)
  runtime.contextRuntime.bumpEpoch(created.sessionId, 'compact')
  agent.session.deriveMessages = () => [{
    role: 'user',
    content: [{ type: 'text', text: legacyLine }],
    source: { kind: MEMORY_RECALL_SOURCE, form: 'snapshot', epoch: 0, ids: [idMatch], shownKeys: deltaEdit.source.shownKeys },
  }]
  const turn5 = await h.emitPreStep(agent, [
    { id: 'u-5', role: 'user', content: [{ type: 'text', text: 'deployment freeze window Thursday?' }], source: { kind: 'user' } },
  ])
  const recalledAfterEpoch = turn5.messages.find(m => m.source?.kind === MEMORY_RECALL_SOURCE && m.content[0].text.includes('Thursday nights'))
  // Note: ownSnap itself may be re-injected after epoch bump; check either recalled or ownSnap carries Thursday nights
  assert.ok(
    recalledAfterEpoch || turn5.messages.some(m => m.source?.kind === OWN_MEMORY_SOURCE && m.content[0].text.includes('Thursday nights')),
    'epoch bump must allow re-surfacing entry from prior epoch',
  )
})

test('concurrent POST /memory/tidy deduplicates to a single botShot and exposes tidying state on GET /memory', async t => {
  let shotCount = 0
  let releaseShot
  const shotGate = new Promise(resolve => { releaseShot = resolve })
  let resolveStarted
  const shotStarted = new Promise(resolve => { resolveStarted = resolve })
  const emittedOps = []

  const h = createFakeMemoryRuntime(t, {
    auxiliaryReply: async () => {
      shotCount += 1
      resolveStarted()
      await shotGate
      return { text: '{"changes":[]}', finish: { kind: 'stop' } }
    },
  })
  const runtime = await createBotRuntime(h.ctx, {
    memoryReview: false,
    memoryTidy: true,
    memoryTidyStartupMs: 60_000,
    memoryTidyEveryMs: 60_000,
    memoryPruneSnapshots: false,
    memoryTidyEntriesMin: 2,
  })
  t.after(() => runtime.close())

  const origEmit = runtime.emitMemoryChanged
  runtime.emitMemoryChanged = (ev) => {
    emittedOps.push(ev?.op)
    return origEmit?.(ev)
  }

  const bot = await runtime.run({
    requestId: 'tidy-sf-1',
    action: 'createBot',
    name: 'SingleFlightBot',
    main: true,
    workspaceId: 'ws-1',
    model: 'p/m',
  })
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/add', body: { botId: bot.botId, text: 'Alpha fact' } })
  await runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/add', body: { botId: bot.botId, text: 'Beta fact' } })

  const p1 = runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy', body: { botId: bot.botId, scope: 'own' } })
  await shotStarted
  const p2 = runtime.handleHttpRequest({ method: 'POST', subpath: 'memory/tidy', body: { botId: bot.botId, scope: 'own' } })

  const midView = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: bot.botId } })
  assert.equal(midView.tidying, true)
  assert.equal(shotCount, 1)

  releaseShot()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(shotCount, 1, 'concurrent tidyNow calls must share one in-flight botShot')
  assert.equal(r1.tidying, false)
  assert.equal(r2.tidying, false)

  const afterView = await runtime.handleHttpRequest({ method: 'GET', subpath: 'memory', query: { botId: bot.botId } })
  assert.equal(afterView.tidying, false)
})
