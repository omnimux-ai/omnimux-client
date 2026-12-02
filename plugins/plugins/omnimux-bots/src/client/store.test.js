import assert from 'node:assert/strict'
import test from 'node:test'
import { createBotClient } from './store.js'

const events = { subscribe: () => () => {} }
const snapshot = { bots: [], ownedSessionIds: [], blockedSessionIds: [] }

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
