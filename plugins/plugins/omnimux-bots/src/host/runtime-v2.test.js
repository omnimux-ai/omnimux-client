import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { realBeyond } from './folders.js'
import { createBotRuntime } from './index.js'

test('createBotRuntime migrates v1 persisted state on open and serves v2 actions and HTTP subroutes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-runtime-v2-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  mkdirSync(teamDir, { recursive: true })

  let saved = {
    revision: 3,
    bots: {
      'bot-v1': {
        id: 'bot-v1',
        name: 'LegacyBot',
        workspaceId: 'ws-team',
        sessionId: 'sess-v1',
        tasks: [],
        segments: [],
      },
    },
    operations: {},
  }
  const liveSessions = new Map([
    ['sess-v1', { id: 'sess-v1', header: { id: 'sess-v1', cwd: teamDir, isSeeded: false }, events: [] }],
  ])
  const agents = new Map([
    ['sess-v1', { id: 'sess-v1', session: liveSessions.get('sess-v1'), status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {}, whenIdle: async () => {} }],
  ])

  const dshHome = join(root, 'dsh-home')
  const ctx = {
    logger: { warn() {} },
    on: () => () => {},
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: {
      get: id => liveSessions.get(id),
      async flush() { return true },
    },
    workspaceRegistry: {
      get: (() => {
        const ws = { id: 'ws-team', path: teamDir, status: async () => 'ok' }
        return id => (id === 'ws-team' ? ws : undefined)
      })(),
      async archiveSession() {},
    },
    sessionQuery: {
      async observeSession(id) {
        const s = liveSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...s, source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd, isSeeded: false }, events: [] }
        liveSessions.set(sessionId, s)
        agents.set(sessionId, { id: sessionId, session: s, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {}, whenIdle: async () => {} })
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt() { return { accepted: true } },
      async selectModel(sel) { return { selected: sel } },
    },
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'omnimuxBotLlmBridge') {
        return { listSelectableModels: async () => [{ ref: 'deepseek/deepseek-chat', id: 'deepseek-chat', provider: 'deepseek', providerName: 'DeepSeek', name: 'DeepSeek Chat', supportsImage: true, isLocalCli: false }] }
      }
      if (name === 'permissionPresets') {
        return { names: ['read-only', 'ask'], defaultPreset: 'read-only', set: () => {} }
      }
      return undefined
    },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(saved),
            async set(next) { saved = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
  }

  const runtime = await createBotRuntime(ctx)
  t.after(() => runtime.close())

  const snap = runtime.snapshot()
  assert.deepEqual(snap.mainBotIds, ['bot-v1'])
  assert.equal(snap.bots[0].workDir, teamDir)

  // GET /omnimux/bots/models & /permissions & /state
  const models = await runtime.handleHttpRequest({ method: 'GET', subpath: 'models' })
  assert.equal(models.models[0].ref, 'deepseek/deepseek-chat')
  const perms = await runtime.handleHttpRequest({ method: 'GET', subpath: 'permissions' })
  assert.deepEqual(perms.options.map(o => o.value), ['read-only', 'ask'])

  // POST /omnimux/bots/bots creates v2 Bot
  const created = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'bots',
    body: { name: 'Analyst', workspaceId: 'ws-team', role: '分析', instructions: 'Analyze data' },
  })
  assert.ok(created.botId)

  // PATCH /omnimux/bots/bots/:id updates Bot
  const updated = await runtime.handleHttpRequest({
    method: 'PATCH',
    subpath: `bots/${created.botId}`,
    body: { role: '主笔' },
  })
  assert.equal(updated.bot.role, '主笔')

  // POST /omnimux/bots/sections & reorder
  const sec = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'sections',
    body: { name: 'Team A', items: [created.botId] },
  })
  assert.equal(sec.section.name, 'Team A')
  assert.equal(runtime.snapshot().bots.find(b => b.id === created.botId).sectionId, sec.section.id)

  // POST /omnimux/bots/bots/:id/stop
  const stopped = await runtime.handleHttpRequest({
    method: 'POST',
    subpath: `bots/${created.botId}/stop`,
    body: { reason: 'Pause' },
  })
  assert.equal(stopped.botId, created.botId)

  // DELETE /omnimux/bots/bots/:id
  const deleted = await runtime.handleHttpRequest({
    method: 'DELETE',
    subpath: `bots/${created.botId}`,
  })
  assert.equal(deleted.deletedBotId, created.botId)
  assert.equal(await runtime.handleHttpRequest({ method: 'GET', subpath: 'nonexistent' }), undefined)
})

test('createBotRuntime fixes deleteBot with operations, v2 idempotency, cold-resume extraDirs, model persistence, stop serialization, and %ZZ 400', async t => {
  const root = mkdtempSync(join(tmpdir(), 'omx-runtime-v2-fixes-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const teamDir = join(root, 'team')
  const extraDir = join(root, 'extra')
  const dshHome = join(root, 'dsh-home')
  mkdirSync(teamDir, { recursive: true })
  mkdirSync(extraDir, { recursive: true })

  let saved = {
    revision: 0,
    bots: {},
    operations: {},
    mainBotIds: [],
    sections: [],
    rooms: {},
    privateArchives: [],
    localAgents: {},
    prefs: {},
    sessionModelSelections: {},
  }
  const liveSessions = new Map()
  const agents = new Map()
  const handlers = new Map()
  const writableGrants = new Map()
  const registeredTools = new Map()
  let nextGrant = 0
  let releaseIdle

  const makeCtx = () => ({
    logger: { warn() {} },
    on(event, fn) {
      const set = handlers.get(event) ?? new Set()
      handlers.set(event, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    sessions: {
      get: id => liveSessions.get(id),
      async flush() { return true },
    },
    workspaceRegistry: {
      get: (() => {
        const ws = { id: 'ws-team', path: teamDir, status: async () => 'ok' }
        return id => (id === 'ws-team' ? ws : undefined)
      })(),
      async archiveSession() {},
    },
    sessionQuery: {
      async observeSession(id) {
        const s = liveSessions.get(id)
        if (!s) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { ...s, source: 'live', inheritedEventCount: 0, [Symbol.dispose]() {} }
      },
    },
    sessionController: {
      async create({ sessionId, cwd }) {
        const s = { id: sessionId, header: { id: sessionId, cwd, isSeeded: false }, events: [] }
        liveSessions.set(sessionId, s)
        const agent = {
          id: sessionId,
          session: s,
          status: 'idle',
          inbox: { nextTurn: [], nextStep: [] },
          cancel() {},
          whenIdle: () => (releaseIdle ? releaseIdle() : Promise.resolve()),
        }
        agents.set(sessionId, agent)
        for (const fn of handlers.get('agent/created') ?? []) fn({ agent })
        return { sessionId }
      },
      async resolveAgent(id) { return { agent: agents.get(id) } },
      async rename() {},
      async prompt(input) {
        const s = liveSessions.get(input.sessionId)
        const ev = {
          seq: s.events.length,
          type: 'agent/inbox/spliced',
          data: { target: 'next-turn', start: 0, inserted: [{ id: input.requestId, content: input.content, source: { kind: 'user', rpcId: input.requestId } }] },
        }
        for (const fn of handlers.get('internal/dispatch') ?? []) {
          fn('emit', 'session/event', [s, ev])
        }
        s.events.push(ev)
        return { accepted: true }
      },
      async selectModel(sel) { return { selected: sel } },
    },
    systemPrompt: { section: () => () => {} },
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => { registeredTools.delete(def.name) }
      },
    },
    get(name) {
      if (name === 'dshHome') return dshHome
      if (name === 'omnimuxBotLlmBridge') {
        return {
          listSelectableModels: async () => [
            { ref: 'deepseek/deepseek-chat', id: 'deepseek-chat', provider: 'deepseek', providerName: 'DeepSeek', name: 'DeepSeek Chat', supportsImage: true, isLocalCli: false, reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
          ],
        }
      }
      if (name === 'sandboxPolicy') {
        return {
          resolve: () => ({ mode: 'workspace-write', workspaceRoot: teamDir }),
          registerWritableRoot(session, dir) {
            const id = ++nextGrant
            writableGrants.set(id, { sessionId: session.id, dir })
            return () => { writableGrants.delete(id) }
          },
        }
      }
      return undefined
    },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(saved),
            async set(next) { saved = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
  })

  const rt1 = await createBotRuntime(makeCtx())

  // 1. v2 createBot requestId idempotency + appliedModel persistence + extraDirs grant
  const v2Payload = {
    action: 'createBot',
    requestId: 'idem-v2-1',
    name: 'Chief',
    workDir: teamDir,
    role: 'Main',
    model: 'deepseek/deepseek-chat',
    effort: 'high',
    extraDirs: [extraDir],
  }
  const canonicalExtraDir = await realBeyond(extraDir)
  const first = await rt1.run(v2Payload)
  const retry = await rt1.run(v2Payload)
  assert.deepEqual(retry, first)
  await assert.rejects(() => rt1.run({ ...v2Payload, role: 'Changed' }), { code: 'conflict' })
  assert.equal([...writableGrants.values()].some(g => g.sessionId === first.sessionId && g.dir === canonicalExtraDir), true)
  assert.equal(saved.bots[first.botId].appliedModel, 'deepseek/deepseek-chat')
  assert.equal(saved.bots[first.botId].appliedEffort, 'high')
  assert.ok(saved.sessionModelSelections[first.sessionId])

  // 2. Cold restart re-registers extraDirs on agent/created and preserves appliedModel + idempotency
  await rt1.close()
  agents.clear()
  writableGrants.clear()

  const rt2 = await createBotRuntime(makeCtx())
  t.after(() => rt2.close())
  assert.equal(rt2.snapshot().bots[0].appliedModel, 'deepseek/deepseek-chat')
  assert.deepEqual(await rt2.run(v2Payload), first)

  // Simulate cold resume of session
  const resumedSession = liveSessions.get(first.sessionId)
  const resumedAgent = { id: first.sessionId, session: resumedSession, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, cancel() {}, whenIdle: async () => {} }
  agents.set(first.sessionId, resumedAgent)
  for (const fn of handlers.get('agent/created') ?? []) fn({ agent: resumedAgent })
  assert.equal([...writableGrants.values()].some(g => g.sessionId === first.sessionId && g.dir === canonicalExtraDir), true)

  // 3. Malformed %ZZ path returns BotError('invalid')
  await assert.rejects(
    () => rt2.handleHttpRequest({ method: 'PATCH', subpath: 'bots/%ZZ', body: { role: 'x' } }),
    { code: 'invalid' },
  )

  // 4. Create worker, send message (creates state.operations entry), test concurrent stopBot + updateBot serialization, then deleteBot
  const worker = await rt2.run({ action: 'createBot', requestId: 'create-w', name: 'Worker', workspaceId: 'ws-team' })
  await rt2.run({
    action: 'send',
    requestId: 'send-w-1',
    botId: worker.botId,
    logicalAddress: `foreground:${worker.botId}`,
    expectedSessionId: worker.sessionId,
    text: 'Do work',
  })

  let resumeIdle
  let idleStartedResolve
  const idleStarted = new Promise(resolve => { idleStartedResolve = resolve })
  releaseIdle = () => new Promise(resolve => {
    resumeIdle = resolve
    idleStartedResolve()
  })
  const stopping = rt2.handleHttpRequest({ method: 'POST', subpath: `bots/${worker.botId}/stop`, body: { reason: 'Pause' } })
  await idleStarted
  const updating = rt2.run({ action: 'updateBot', requestId: 'upd-after-stop', botId: worker.botId, role: 'UpdatedRole' })
  const toolUpdate = registeredTools.get('omnimux_bot_update').execute(
    { bot_id: worker.botId, instructions: 'Serialized via tool' },
    { agent: resumedAgent, callId: 'tool-upd-1' },
  )
  resumeIdle()
  releaseIdle = undefined
  await Promise.all([stopping, updating, toolUpdate])
  const updatedWorker = rt2.snapshot().bots.find(b => b.id === worker.botId)
  assert.equal(updatedWorker.role, 'UpdatedRole')
  assert.equal(updatedWorker.instructions, 'Serialized via tool')

  // deleteBot succeeds cleanly despite prior send/createBot operations in state.operations
  const delRes = await rt2.run({ action: 'deleteBot', requestId: 'del-w', botId: worker.botId })
  assert.equal(delRes.deletedBotId, worker.botId)
  assert.equal(rt2.snapshot().bots.some(b => b.id === worker.botId), false)
})
