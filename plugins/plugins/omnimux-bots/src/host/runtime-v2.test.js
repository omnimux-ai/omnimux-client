import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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
