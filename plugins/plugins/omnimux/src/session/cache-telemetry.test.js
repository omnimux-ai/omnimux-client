import test from 'node:test'
import assert from 'node:assert/strict'
import { createCacheTelemetry, mountCacheTelemetry } from './cache-telemetry.js'

test('createCacheTelemetry computes disjoint DSH cacheHitRatio without logging secrets', () => {
  const logs = []
  const telemetry = createCacheTelemetry({
    maxSessions: 2,
    logger: { debug: (msg, payload) => logs.push({ msg, payload }) },
  })
  // promptTokens = 200 + 800 + 0 = 1000 -> 0.8
  const r1 = telemetry.record('session-secret-uuid-999', {
    inputTokens: 200,
    cacheReadTokens: 800,
    cacheWriteTokens: 0,
    outputTokens: 50,
  }, 1)
  assert.equal(r1, 0.8)
  // promptTokens = 100 + 100 + 200 = 400 -> 0.25
  const r2 = telemetry.record('session-secret-uuid-999', {
    inputTokens: 100,
    cacheReadTokens: 100,
    cacheWriteTokens: 200,
    outputTokens: 40,
  }, 2)
  assert.equal(r2, 0.25)

  const stats = telemetry.getSessionStats('session-secret-uuid-999')
  assert.equal(stats.steps, 2)
  assert.equal(stats.promptTokens, 1400)
  assert.equal(stats.cacheReadTokens, 900)
  assert.equal(stats.cacheHitRatio, 0.6429)
  assert.equal(logs[0].payload.sessionPrefix, 'session-secr')
  assert.equal('prompt' in logs[0].payload, false)

  // LRU bounded at 2 sessions
  telemetry.record('s2', { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 })
  telemetry.record('s3', { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 })
  assert.equal(telemetry.sessionCount(), 2)
  assert.equal(telemetry.getSessionStats('session-secret-uuid-999'), null)
})

test('mountCacheTelemetry listens to assistant/message events and clears on session/disposed', () => {
  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const tel = mountCacheTelemetry(ctx)
  handlers.get('session/event')({ id: 'abc' }, { type: 'user/message', data: { text: 'secret prompt' } })
  assert.equal(tel.getSessionStats('abc'), null)

  handlers.get('session/event')({ id: 'abc' }, {
    type: 'assistant/message',
    step: 3,
    usage: { inputTokens: 50, cacheReadTokens: 150, cacheWriteTokens: 0, outputTokens: 20 },
  })
  assert.equal(tel.getSessionStats('abc').cacheHitRatio, 0.75)
  assert.equal(tel.getAggregateStats().steps, 1)

  handlers.get('session/event')({ id: 'stream-sess' }, {
    type: 'assistant/message',
    data: {
      step: 1,
      stream: [
        { type: 'chunk', chunk: { type: 'block-start', index: 0 } },
        { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 0, outputTokens: 10 } } },
        { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    },
  })
  assert.equal(tel.getSessionStats('stream-sess').cacheHitRatio, 0.8)

  handlers.get('session/disposed')({ id: 'abc' })
  assert.equal(tel.getSessionStats('abc'), null)
  tel.dispose()
  tel.dispose()
})
