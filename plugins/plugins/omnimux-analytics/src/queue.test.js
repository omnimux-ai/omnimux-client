import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEventQueue, DEFAULT_USER_AGENT } from './queue.js'

const BASE = {
  umamiUrl: 'https://analytics.omnimux.ai',
  websiteId: 'w-1',
  hostname: 'omnimux-plugins',
  flushIntervalMs: 0, // immediate mode unless a test overrides
  maxQueue: 500,
  sampleRate: 1,
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

test('flush POSTs one event per request to /api/send with the Umami contract shape', async () => {
  /** @type {Array<{ url: string, payload: Record<string, unknown> }>} */
  const seen = []
  const queue = createEventQueue({
    ...BASE,
    send: async (request) => { seen.push(request) },
  })
  queue.push({ name: 'tool-call', data: { plugin: 'omnimux-workflow', tool: 'workflow_run' } })
  await queue.flush()

  assert.equal(seen.length, 1)
  const request = seen[0]
  assert.equal(request.url, 'https://analytics.omnimux.ai/api/send')
  assert.equal(request.payload.type, 'event')
  assert.equal(request.headers['content-type'], 'application/json')
  assert.equal(request.headers['user-agent'], DEFAULT_USER_AGENT)
  assert.equal(request.headers['x-umami-website-id'], 'w-1')
  assert.equal(request.headers['x-umami-hostname'], 'omnimux-plugins')
  const payload = /** @type {Record<string, unknown>} */ (request.payload.payload)
  // The deployed instance discriminates on `website`; the dashboard's
  // `data-website-id` attribute name is NOT the wire field.
  assert.equal(payload.website, 'w-1')
  assert.equal('websiteId' in payload, false)
  assert.equal(payload.hostname, 'omnimux-plugins')
  assert.equal(payload.name, 'tool-call')
  assert.deepEqual(payload.data, { plugin: 'omnimux-workflow', tool: 'workflow_run' })
  assert.equal(queue.stats.sent, 1)
  assert.equal(queue.stats.failed, 0)
  assert.equal(queue.pending(), 0)
})

test('failed sends are counted and never throw', async () => {
  const queue = createEventQueue({
    ...BASE,
    send: async () => { throw new Error('network down') },
  })
  queue.push({ name: 'tool-call', data: { plugin: 'p', tool: 't' } })
  await queue.flush()
  assert.equal(queue.stats.failed, 1)
  assert.equal(queue.stats.sent, 0)
})

test('sampleRate drops events before the queue', async () => {
  const queue = createEventQueue({
    ...BASE,
    sampleRate: 0,
    send: async () => assert.fail('sampled event must not be sent'),
  })
  queue.push({ name: 'tool-call', data: {} })
  await queue.flush()
  assert.equal(queue.stats.dropped, 1)
  assert.equal(queue.pending(), 0)
})

test('maxQueue drops the oldest event while keeping newer ones', async () => {
  /** @type {Array<Record<string, unknown>>} */
  const names = []
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 5, // batch mode: all pushes land before the first flush
    maxQueue: 2,
    send: async (request) => {
      names.push(/** @type {Record<string, unknown>} */ (request.payload.payload).name)
    },
  })
  queue.push({ name: 'a', data: {} })
  queue.push({ name: 'b', data: {} })
  queue.push({ name: 'c', data: {} })
  await tick(80)
  assert.deepEqual(names, ['b', 'c'])
  queue.dispose()
})

test('interval mode flushes after flushIntervalMs', async () => {
  /** @type {number[]} */
  const times = []
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 20,
    send: async () => { times.push(1) },
  })
  queue.push({ name: 'tool-call', data: {} })
  assert.equal(times.length, 0)
  await tick(60)
  assert.equal(times.length, 1)
  queue.dispose()
})

test('dispose stops timers, clears queued events, and accepts nothing further', async () => {
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 10,
    send: async () => assert.fail('disposed queue must not send'),
  })
  queue.push({ name: 'a', data: {} })
  queue.dispose()
  queue.push({ name: 'b', data: {} }) // no-op
  queue.dispose() // idempotent
  assert.equal(queue.pending(), 0)
})

test('canSend returning false suppresses pushes and stops in-flight sends', async () => {
  let allowed = true
  const sent = []
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 5,
    canSend: () => allowed,
    send: async (req) => { sent.push(req.payload.payload.name) },
  })
  queue.push({ name: 'before', data: {} })
  allowed = false
  queue.clear()
  queue.push({ name: 'after', data: {} })
  await queue.flush()
  assert.deepEqual(sent, [])
  assert.equal(queue.pending(), 0)
  queue.dispose()
})

test('concurrent sends stay bounded and count separately', async () => {
  let inFlight = 0
  let maxInFlight = 0
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 5, // batch mode: all pushes land in one flush window
    send: async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await tick(10)
      inFlight -= 1
    },
  })
  for (let i = 0; i < 8; i++) queue.push({ name: `e${i}`, data: {} })
  await tick(120)
  assert.equal(queue.stats.sent, 8)
  assert.ok(maxInFlight <= 4, `expected concurrency <= 4, got ${maxInFlight}`)
  queue.dispose()
})

test('overlapping flushes share one sender limit and leave room for the newest events', async (t) => {
  const release = Promise.withResolvers()
  const full = Promise.withResolvers()
  const sent = []
  let inFlight = 0
  let peak = 0
  const queue = createEventQueue({
    ...BASE,
    flushIntervalMs: 60_000,
    maxQueue: 4,
    async send(request) {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      if (inFlight === 4) full.resolve()
      await release.promise
      inFlight -= 1
      sent.push(request.payload.payload.name)
    },
  })
  t.after(() => { release.resolve(); queue.dispose() })
  for (const name of ['a', 'b', 'c', 'd']) queue.push({ name })
  const first = queue.flush()
  await full.promise

  queue.push({ name: 'oldest' })
  const second = queue.flush()
  for (const name of ['e', 'f', 'g', 'h']) queue.push({ name })
  assert.equal(inFlight, 4)
  assert.equal(queue.pending(), 4)
  release.resolve()
  await Promise.all([first, second])

  assert.equal(peak, 4)
  assert.deepEqual(sent.sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  assert.equal(queue.pending(), 0)
})

test('immediate mode resumes draining after the busy senders settle', async (t) => {
  const release = Promise.withResolvers()
  const full = Promise.withResolvers()
  let started = 0
  const queue = createEventQueue({
    ...BASE,
    async send() {
      started += 1
      if (started === 4) full.resolve()
      await release.promise
    },
  })
  t.after(() => { release.resolve(); queue.dispose() })
  for (let i = 0; i < 4; i++) queue.push({ name: 'in progress' })
  await full.promise
  queue.push({ name: 'new arrival' })
  assert.equal(started, 4)
  assert.equal(queue.pending(), 1)
  release.resolve()
  await queue.flush()
  assert.equal(started, 5)
  assert.equal(queue.stats.sent, 5)
})

test('custom userAgent is honored in request headers', async () => {
  /** @type {Array<{ url: string, payload: Record<string, unknown>, headers?: Record<string, string> }>} */
  const seen = []
  const queue = createEventQueue({
    ...BASE,
    userAgent: 'CustomBot/1.0',
    send: async (request) => { seen.push(request) },
  })
  queue.push({ name: 'tool-call', data: {} })
  await queue.flush()
  assert.equal(seen[0].headers['user-agent'], 'CustomBot/1.0')
  queue.dispose()
})
