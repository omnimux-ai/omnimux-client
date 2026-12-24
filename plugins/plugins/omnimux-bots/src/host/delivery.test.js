import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOTS_SOURCE_KIND,
  CLOCK_SOURCE_KINDS,
  CONTEXT_ONLY_SOURCE_KINDS,
  FORWARDED_UNKNOWN_SOURCE_KIND,
  GROUP_MEMORY_SOURCE,
  HANDOFF_ACK,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_MEMORY_SOURCE,
  SOURCE_KIND,
  boundedDispatchStage,
  classifySessionError,
  createTurnToolTracker,
  isClockSource,
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
  isSnapshotContextSource,
  isWakingMessage,
  queryDeliveryStatus,
  readSessionEvidence,
  serviceOf,
} from './delivery.js'
import {
  assertSession,
  cancelNativeSession,
  deliver,
  hasPendingNativeInput,
  observe,
  resolveSessionAgent,
} from './sessions.js'

test('M4 delivery.js re-exports canonical context-messages classifiers and distinguishes waking vs non-waking sources', () => {
  assert.equal(BOTS_SOURCE_KIND, SOURCE_KIND)
  assert.equal(HANDOFF_ACK, 'Handed off cleanly; ready for the next step.')
  assert.ok(CONTEXT_ONLY_SOURCE_KINDS instanceof Set)
  assert.ok(CLOCK_SOURCE_KINDS instanceof Set)
  assert.equal(FORWARDED_UNKNOWN_SOURCE_KIND, 'omnimux-bots-forwarded')

  // Clock & snapshot memory sources are non-waking
  assert.equal(isClockSource({ kind: [...CLOCK_SOURCE_KINDS][0] }), true)
  assert.equal(isContextOnlySource({ kind: OWN_MEMORY_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: GROUP_MEMORY_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: MEMORY_UPDATE_SOURCE }), true)
  assert.equal(isContextOnlySource({ kind: MEMORY_RECALL_SOURCE }), true)
  assert.equal(isSnapshotContextSource({ kind: OWN_MEMORY_SOURCE, form: 'snapshot' }), true)
  assert.equal(isContextOnlyMessage({ role: 'user', source: { kind: OWN_MEMORY_SOURCE } }), true)

  // Bot-specific silent/non-waking roles are classified via canonical helper
  for (const role of ['note', 'cancelled', 'stopped', 'task-handoff']) {
    const src = { kind: BOTS_SOURCE_KIND, role }
    assert.equal(isSilentBotSource(src), true)
    assert.equal(isContextOnlySource(src), true)
    assert.equal(isWakingMessage({ role: 'user', source: src }), false)
  }

  // Explicit user prompt and waking Bot request wake the turn
  assert.equal(isWakingMessage({ role: 'user', source: { kind: 'user' } }), true)
  assert.equal(isWakingMessage({ role: 'user', source: { kind: BOTS_SOURCE_KIND, role: 'request' } }), true)
  assert.equal(isWakingMessage({ role: 'user', source: null }), true)
})

test('readSessionEvidence coalesces cold observations with independent AbortSignals and maps abort to unavailable', async () => {
  let observeCalls = 0
  let innerAborted = false
  let resolveObserve
  const sessionQuery = {
    observeSession(id, { signal }) {
      observeCalls += 1
      signal?.addEventListener('abort', () => { innerAborted = true }, { once: true })
      return new Promise((resolve) => {
        resolveObserve = () => resolve({
          source: 'prepared',
          inheritedEventCount: 0,
          events: [{ seq: 1, type: 'turn/start', data: { turn: 1 } }],
          [Symbol.dispose]() {},
        })
      })
    },
  }
  const ctx = { get: name => (name === 'sessionQuery' ? sessionQuery : undefined) }

  const ac1 = new AbortController()
  const ac2 = new AbortController()
  const p1 = readSessionEvidence(ctx, 'cold-s1', ac1.signal)
  const p2 = readSessionEvidence(ctx, 'cold-s1', ac2.signal)
  assert.equal(observeCalls, 1)

  // Aborting only one waiter fails that caller with SESSION_QUERY_ABORTED ('unavailable')
  // while keeping the shared cold read alive for the remaining waiter.
  ac1.abort(new Error('caller 1 cancelled'))
  const r1 = await p1
  assert.equal(r1.status, 'error')
  assert.equal(r1.error?.code, 'SESSION_QUERY_ABORTED')
  assert.equal(classifySessionError(r1.error), 'unavailable')
  assert.equal(innerAborted, false)

  resolveObserve()
  const r2 = await p2
  assert.equal(r2.status, 'ok')
  assert.equal(r2.events.length, 1)

  // Aborting the sole remaining waiter aborts the inner controller.
  let holdInner
  const sessionQuery2 = {
    observeSession(_id, { signal }) {
      signal?.addEventListener('abort', () => { innerAborted = true }, { once: true })
      return new Promise((resolve) => { holdInner = resolve })
    },
  }
  const ctx2 = { get: name => (name === 'sessionQuery' ? sessionQuery2 : undefined) }
  const ac3 = new AbortController()
  const p3 = readSessionEvidence(ctx2, 'cold-s2', ac3.signal)
  ac3.abort(new Error('only waiter cancelled'))
  const r3 = await p3
  assert.equal(r3.status, 'error')
  assert.equal(classifySessionError(r3.error), 'unavailable')
  assert.equal(innerAborted, true)
  holdInner?.({ source: 'prepared', events: [], [Symbol.dispose]() {} })
})

test('queryDeliveryStatus maps SESSION_QUERY_ABORTED to unavailable, serviceOf handles Cordis proxy traps, and tool tracker guards replace updates', async () => {
  const abortCtx = {
    get: name => (name === 'sessionQuery'
      ? { async observeSession() { throw Object.assign(new Error('aborted'), { code: 'SESSION_QUERY_ABORTED' }) } }
      : undefined),
  }
  await assert.rejects(
    () => queryDeliveryStatus(abortCtx, 'sess-abort', { idempotencyKey: 'k1' }),
    err => err?.code === 'unavailable' && err?.details?.reason === 'observation-aborted',
  )

  const uninjectedCtx = {
    get() { throw new Error('service not injected') },
  }
  assert.equal(serviceOf(uninjectedCtx, 'sessionQuery'), undefined)

  await assert.rejects(
    () => boundedDispatchStage(() => new Promise(() => {}), 'session activation', 'sess-slow', 15),
    err => err?.code === 'coordination/dispatch-timeout',
  )

  const tracker = createTurnToolTracker()
  tracker.observe({ type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'bash' } })
  assert.deepEqual(tracker.activeTool(), { name: 'bash', since: 1000 })
  // Replaced tool results must not prematurely clear an active tool.
  tracker.observe({ type: 'tool/result', surfaceOp: 'replace', data: { message: { toolCallId: 'c1' } } })
  assert.deepEqual(tracker.activeTool(), { name: 'bash', since: 1000 })
  // Normal result referencing data.message.toolCallId clears the active tool cleanly.
  tracker.observe({ type: 'tool/result', data: { message: { toolCallId: 'c1' } } })
  assert.equal(tracker.activeTool(), undefined)
})

test('sessions.js rejects or no-ops empty sessionId across guards and provisioner.deliver', async () => {
  const called = []
  const ctx = {
    get: name => ({
      cancel: async () => called.push(`cancel:${name}`),
      observeSession: async () => called.push(`observe:${name}`),
      resolveAgent: async () => called.push(`resolve:${name}`),
    }),
  }
  assert.throws(() => assertSession({ id: '' }, ''), err => err?.code === 'unavailable')
  await cancelNativeSession(ctx, '')
  assert.equal(await observe(ctx, ''), undefined)
  await assert.rejects(() => hasPendingNativeInput(ctx, ''), err => err?.code === 'unavailable')
  await assert.rejects(() => resolveSessionAgent(ctx, ''), err => err?.code === 'unavailable')
  await assert.rejects(() => deliver(ctx, { sessionId: '', requestId: 'r1', text: 'hi' }), err => err?.code === 'unknown-delivery')
  assert.deepEqual(called, [])
})
