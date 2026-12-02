import assert from 'node:assert/strict'
import test from 'node:test'
import { createBotClient, isMainBot } from './store.js'

const events = { subscribe: () => () => {} }
const snapshot = {
  bots: [{ id: 'bot-parent', name: 'Chief', sessionId: 'session-chief', segments: [], tasks: [] }],
  mainBotIds: ['bot-parent'],
  sections: [{ id: 'sec-1', name: 'Editorial', order: 0 }],
  rooms: [],
  privateArchives: [],
  prefs: { notifyMode: 'all' },
  ownedSessionIds: ['session-chief'],
  blockedSessionIds: [],
}

test('a recreated tab client retries unconfirmed task creation with the original request ID', async t => {
  const saved = new Map()
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value) },
    removeItem: key => { saved.delete(key) },
  }
  const input = { action: 'createTask', botId: 'bot-parent', title: 'Opening scene', brief: 'Review the draft' }
  const received = []
  const result = { botId: 'bot-parent', taskId: 'task-review', sessionId: 'session-review' }
  function mount() {
    const client = createBotClient({ events, readStorage: () => storage, async fetcher(_path, options) {
      if (!options.body) return Response.json({ ok: true, snapshot })
      received.push(JSON.parse(options.body))
      if (received.length === 1) throw new Error('Response lost after acceptance')
      return Response.json({ ok: true, result })
    } })
    t.after(() => client.dispose())
    return client
  }
  const original = mount()
  await assert.rejects(original.run(input), { code: 'network' })
  original.dispose()
  assert.equal(saved.size, 1)
  const [[key, id]] = saved
  assert.match(key, /^omnimux:bots:pending:[a-f0-9]{64}$/u)
  assert.match(id, /^[0-9a-f-]{36}$/u)
  const reloaded = mount()
  assert.deepEqual(await reloaded.run(input), result)
  assert.deepEqual(received[1], received[0])
  assert.equal(saved.size, 0)
  await reloaded.run(input)
  assert.notEqual(received[2].requestId, id)
})

test('store retains v2 snapshot fields and provides isMainBot helper', async t => {
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher() {
      return Response.json({ ok: true, snapshot })
    },
  })
  t.after(() => client.dispose())
  await client.refresh()
  const state = client.getSnapshot()
  assert.equal(state.phase, 'ready')
  assert.deepEqual(state.mainBotIds, ['bot-parent'])
  assert.deepEqual(state.sections, [{ id: 'sec-1', name: 'Editorial', order: 0 }])
  assert.deepEqual(state.prefs, { notifyMode: 'all' })
  assert.equal(isMainBot(state, 'bot-parent'), true)
  assert.equal(isMainBot(state, 'bot-other'), false)
})

test('run routes payloads larger than 24 KB to /omnimux/bots/actions while keeping idempotency', async t => {
  const calls = []
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      calls.push({ path, method: options?.method ?? 'GET' })
      if (!options?.body) return Response.json({ ok: true, snapshot })
      return Response.json({ ok: true, result: { bot: { id: 'b-big' } } })
    },
  })
  t.after(() => client.dispose())

  await client.run({ action: 'createBot', name: 'Small', workspaceId: 'ws-1' })
  const largeInstructions = 'x'.repeat(26 * 1024)
  await client.run({ action: 'createBot', name: 'Large', workspaceId: 'ws-1', instructions: largeInstructions })

  const postCalls = calls.filter(c => c.method === 'POST')
  assert.deepEqual(postCalls.map(c => c.path), ['/omnimux/bots', '/omnimux/bots/actions'])
})

test('readCatalogs fetches /omnimux/bots/catalogs with query params, deduplicates in-flight calls, and surfaces errors', async t => {
  const urls = []
  let releaseFirst
  let failNext = false
  const client = createBotClient({
    events,
    readStorage: () => undefined,
    async fetcher(path, options) {
      if (path === '/omnimux/bots' && !options?.body) return Response.json({ ok: true, snapshot })
      urls.push(path)
      if (failNext) {
        return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
      }
      if (urls.length === 1) {
        await new Promise(resolve => { releaseFirst = resolve })
      }
      return Response.json({
        ok: true,
        result: {
          models: [{ ref: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', selectable: true }],
          agentPresets: [{ id: 'writer', name: 'Writer' }],
          permissions: { options: [{ value: 'ask', name: 'Ask' }], defaultPreset: 'ask' },
        },
      })
    },
  })
  t.after(() => client.dispose())

  const p1 = client.readCatalogs({ fresh: true, fit: true })
  const p2 = client.readCatalogs({ fresh: true, fit: true })
  assert.equal(p1, p2)
  assert.equal(urls.length, 1)
  assert.equal(urls[0], '/omnimux/bots/catalogs?fresh=1&fit=1')
  releaseFirst()
  const catalog = await p1
  assert.equal(catalog.models.length, 1)
  assert.equal(catalog.agentPresets[0].id, 'writer')
  assert.equal(catalog.permissions.defaultPreset, 'ask')

  failNext = true
  await assert.rejects(() => client.readCatalogs({ fresh: false, fit: false }), { code: 'forbidden' })
})
