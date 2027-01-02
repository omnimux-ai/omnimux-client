import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MAX_SAFE_MESSAGE_CHARS,
  classifyProviderChannel,
  createSessionFailureTracker,
  extractRetryAfterMs,
  mountSessionFailureTracker,
  sanitizeFailureRecord,
} from './failure-context.js'
import { SESSION_FAILURE_ROUTE, registerSessionFailureRoutes } from './failure-http.js'

describe('classifyProviderChannel', () => {
  it('separates byok-, official, local-cli, and unknown providers', () => {
    assert.deepEqual(classifyProviderChannel('byok-anthropic'), {
      channelType: 'byok',
      byokProvider: 'anthropic',
    })
    assert.deepEqual(classifyProviderChannel('byok-openai'), {
      channelType: 'byok',
      byokProvider: 'openai',
    })
    assert.deepEqual(classifyProviderChannel('omnimux'), {
      channelType: 'official',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('omnimux-cloud'), {
      channelType: 'official',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('account'), {
      channelType: 'official',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('openai-codex'), {
      channelType: 'local-cli',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('claude-code'), {
      channelType: 'local-cli',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('acp-custom'), {
      channelType: 'local-cli',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel('mystery-provider'), {
      channelType: 'unknown',
      byokProvider: null,
    })
    assert.deepEqual(classifyProviderChannel(''), {
      channelType: 'unknown',
      byokProvider: null,
    })
  })
})

describe('sanitizeFailureRecord', () => {
  it('redacts secrets, scrubs local paths, strips non-whitelisted fields, and caps message length', () => {
    const longSecret = `Authorization: Bearer super_secret_token_123 sk-proj-abcdefghijkl /Users/alice/secret/file.txt ${'x'.repeat(MAX_SAFE_MESSAGE_CHARS + 50)}`
    const rec = sanitizeFailureRecord({
      sessionId: 'sess-1',
      seq: 12,
      turn: 3,
      step: 1,
      code: 'AUTH',
      message: longSecret,
      provider: 'byok-anthropic',
      model: 'claude-sonnet-4-5',
      status: 401,
      durationMs: 412.6,
      rawBody: '{"secret":"must-not-leak"}',
      headers: { authorization: 'Bearer abc' },
    })

    assert.equal(rec.channelType, 'byok')
    assert.equal(rec.byokProvider, 'anthropic')
    assert.equal(rec.status, 401)
    assert.equal(rec.durationMs, 413)
    assert.ok(!('rawBody' in rec))
    assert.ok(!('headers' in rec))
    assert.ok(!rec.message.includes('super_secret_token_123'))
    assert.ok(!rec.message.includes('sk-proj-abcdefghijkl'))
    assert.ok(!rec.message.includes('/Users/alice/secret/file.txt'))
    assert.ok(rec.message.includes('[REDACTED_PATH]'))
    assert.ok(rec.message.length <= MAX_SAFE_MESSAGE_CHARS + 1)
  })

  it('preserves canonical DSH failure codes', () => {
    for (const code of ['CONTEXT_WINDOW_EXCEEDED', 'ACCOUNT_TOKEN_INVALID', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'UNKNOWN_MODEL', 'MODEL_NOT_FOUND']) {
      const tracker = createSessionFailureTracker()
      const saved = tracker.recordTurnEndError({ sessionId: 's-code', seq: 1, turn: 1, code })
      assert.equal(saved.code, code)
    }
  })

  it('normalizes HTTP 503 SERVER model_not_found to non-retryable UNKNOWN_MODEL in llm/stream while keeping transient SERVER intact', async () => {
    const handlers = new Map()
    const ctx = {
      on(event, fn) {
        handlers.set(event, fn)
        return () => handlers.delete(event)
      },
      effect(factory) { factory() },
    }
    const tracker = mountSessionFailureTracker(ctx)
    const streamHook = handlers.get('llm/stream')
    assert.equal(typeof streamHook, 'function')

    const collect = async (chunks) => {
      const out = []
      const iterable = streamHook({}, () => (async function* () {
        for (const chunk of chunks) yield chunk
      })())
      for await (const chunk of iterable) out.push(chunk)
      return out
    }

    const notFound = await collect([
      { type: 'text', delta: '' },
      {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'SERVER',
            status: 503,
            message: '503 {"error":{"message":"model_not_found: gpt-6.1-sol","type":"api_error"}}',
          },
        },
      },
    ])
    assert.equal(notFound[1].reason.failure.code, 'UNKNOWN_MODEL')

    const transient = await collect([
      {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { code: 'SERVER', status: 503, message: '503 upstream gateway timeout' },
        },
      },
    ])
    assert.equal(transient[0].reason.failure.code, 'SERVER')

    const thrownErr = Object.assign(new Error('503 model_not_found: gpt-6.1-sol'), {
      code: 'SERVER',
      status: 503,
      failure: { code: 'SERVER', status: 503, message: '503 model_not_found: gpt-6.1-sol' },
    })
    await assert.rejects(
      async () => {
        const iterable = streamHook({}, () => (async function* () {
          throw thrownErr
        })())
        for await (const _chunk of iterable) {
          // drain
        }
      },
      (err) => err.code === 'UNKNOWN_MODEL' && err.failure?.code === 'UNKNOWN_MODEL',
    )

    const transientThrown = Object.assign(new Error('503 upstream busy'), {
      code: 'SERVER',
      status: 503,
    })
    await assert.rejects(
      async () => {
        const iterable = streamHook({}, () => (async function* () {
          throw transientThrown
        })())
        for await (const _chunk of iterable) {
          // drain
        }
      },
      (err) => err.code === 'SERVER',
    )

    const saved = tracker.recordTurnEndError({
      sessionId: 's-mnf',
      seq: 2,
      turn: 1,
      code: 'SERVER',
      status: 503,
      message: '503 model_not_found: gpt-6.1-sol',
    })
    assert.equal(saved.code, 'UNKNOWN_MODEL')

    tracker.dispose()
    assert.equal(handlers.size, 0)
  })
})

describe('mountSessionFailureTracker', () => {
  it('merges agent/request-finish metadata into turn/end, preserves next(), enforces LRU, and cleans up on dispose', () => {
    const handlers = new Map()
    const effects = []
    const ctx = {
      on(event, fn) {
        handlers.set(event, fn)
        return () => handlers.delete(event)
      },
      effect(factory) {
        effects.push(factory())
      },
    }

    const tracker = mountSessionFailureTracker(ctx, { maxSessions: 2, now: () => '2026-12-29T10:00:00.000Z' })
    let nextCalled = false
    const nextResult = handlers.get('agent/request-finish')({
      agent: { session: { id: 's-1' } },
      turn: 2,
      step: 1,
      config: { provider: 'byok-anthropic', model: 'claude-sonnet-4-5' },
      reason: { kind: 'error', failure: { code: 'AUTH', message: 'Invalid key sk-1234567890', status: 401 } },
      durationMs: 620,
    }, () => {
      nextCalled = true
      return 'continued'
    })
    assert.equal(nextCalled, true)
    assert.equal(nextResult, 'continued')

    handlers.get('session/event')({ id: 's-1' }, {
      type: 'turn/end',
      seq: 20,
      data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', message: 'Auth failed' } } },
    })

    const saved = tracker.getFailure('s-1', { seq: 20 })
    assert.equal(saved.channelType, 'byok')
    assert.equal(saved.byokProvider, 'anthropic')
    assert.equal(saved.provider, 'byok-anthropic')
    assert.equal(saved.model, 'claude-sonnet-4-5')
    assert.equal(saved.status, 401)
    assert.equal(saved.durationMs, 620)
    assert.equal(saved.code, 'AUTH')

    // LRU cap of 2 sessions
    tracker.recordTurnEndError({ sessionId: 's-2', seq: 1, turn: 1, code: 'RATE_LIMIT' })
    tracker.recordTurnEndError({ sessionId: 's-3', seq: 2, turn: 1, code: 'TIMEOUT' })
    assert.equal(tracker.sessionCount(), 2)
    assert.equal(tracker.getFailure('s-1'), null)

    // session/disposed cleans up the session
    handlers.get('session/disposed')({ id: 's-2' })
    assert.equal(tracker.getFailure('s-2'), null)
    assert.equal(tracker.sessionCount(), 1)

    tracker.dispose()
    assert.equal(handlers.size, 0)
  })

  it('computes durationMs from startTime/endTime and clears pending request on non-error finish', () => {
    const handlers = new Map()
    const ctx = {
      on(event, fn) {
        handlers.set(event, fn)
        return () => handlers.delete(event)
      },
      effect(factory) { factory() },
    }
    const tracker = mountSessionFailureTracker(ctx)

    // First attempt errors with startTime/endTime
    handlers.get('agent/request-finish')({
      agent: { session: { id: 's-dur' } },
      turn: 1,
      step: 0,
      startTime: 1000,
      endTime: 2450,
      config: { provider: 'omnimux', model: 'gpt-5.2' },
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429 } },
    }, () => {})
    handlers.get('session/event')({ id: 's-dur' }, {
      type: 'turn/end',
      seq: 5,
      data: { turn: 1, reason: { kind: 'error', error: { code: 'RATE_LIMIT' } } },
    })
    assert.equal(tracker.getFailure('s-dur', { seq: 5 }).durationMs, 1450)

    // Attempt fails, then retry succeeds, then unrelated turn/end error must NOT inherit stale metadata
    handlers.get('agent/request-finish')({
      agent: { session: { id: 's-dur' } },
      turn: 2,
      step: 0,
      startTime: 3000,
      endTime: 3500,
      config: { provider: 'byok-openai', model: 'gpt-5' },
      reason: { kind: 'error', failure: { code: 'AUTH', status: 401 } },
    }, () => {})
    handlers.get('agent/request-finish')({
      agent: { session: { id: 's-dur' } },
      turn: 2,
      step: 0,
      startTime: 3600,
      endTime: 4000,
      config: { provider: 'omnimux', model: 'gpt-5.2' },
      reason: { kind: 'stop' },
    }, () => {})
    handlers.get('session/event')({ id: 's-dur' }, {
      type: 'turn/end',
      seq: 9,
      data: { turn: 2, reason: { kind: 'error', error: { code: 'INTERRUPTED' } } },
    })
    const turn2 = tracker.getFailure('s-dur', { seq: 9 })
    assert.equal(turn2.code, 'INTERRUPTED')
    assert.equal(turn2.provider, null)
    assert.equal(turn2.status, null)

    // Exact seq/turn lookup never falls back to latest when missing
    assert.equal(tracker.getFailure('s-dur', { seq: 999 }), null)
    assert.equal(tracker.getFailure('s-dur', { turn: 99 }), null)
    assert.equal(tracker.getFailure('s-dur').seq, 9)
  })
})

function makeMockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers || {}
    },
    end(payload) {
      this.body = payload || ''
    },
  }
}

describe('registerSessionFailureRoutes', () => {
  it('serves GET failure lookups, rejects missing sessionId, non-GET, and denied peers', async () => {
    let registeredRoute = null
    const tracker = createSessionFailureTracker({ now: () => '2026-12-29T10:00:00.000Z' })
    tracker.recordTurnEndError({
      sessionId: 'sess-a',
      seq: 7,
      turn: 1,
      code: 'RATE_LIMIT',
      provider: 'omnimux',
      model: 'gemini-2-5-pro',
    })
    tracker.recordTurnEndError({
      sessionId: 'sess-a',
      seq: 19,
      turn: 3,
      code: 'TIMEOUT',
      provider: 'omnimux',
      model: 'gpt-5-2',
    })

    let deniedCode = undefined
    const stop = registerSessionFailureRoutes({
      register(route) {
        registeredRoute = route
        return () => { registeredRoute = null }
      },
    }, {
      tracker,
      getConnection: () => ({ requestRejection: () => deniedCode }),
    })

    assert.equal(registeredRoute.path, SESSION_FAILURE_ROUTE)
    assert.equal(registeredRoute.auth, 'required')

    // Exact seq match
    let res = makeMockRes()
    await registeredRoute.handler({ method: 'GET', url: `${SESSION_FAILURE_ROUTE}?sessionId=sess-a&seq=7` }, res, {})
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.parse(res.body).failure.code, 'RATE_LIMIT')

    // Missing record returns null (no invented defaults)
    res = makeMockRes()
    await registeredRoute.handler({ method: 'GET', url: `${SESSION_FAILURE_ROUTE}?sessionId=sess-none` }, res, {})
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.parse(res.body).failure, null)

    // Missing sessionId returns 400
    res = makeMockRes()
    await registeredRoute.handler({ method: 'GET', url: SESSION_FAILURE_ROUTE }, res, {})
    assert.equal(res.statusCode, 400)

    // Non-GET returns 405
    res = makeMockRes()
    await registeredRoute.handler({ method: 'POST', url: `${SESSION_FAILURE_ROUTE}?sessionId=sess-a` }, res, {})
    assert.equal(res.statusCode, 405)

    // Cross-site request rejection returns 403
    res = makeMockRes()
    await registeredRoute.handler({
      method: 'GET',
      url: `${SESSION_FAILURE_ROUTE}?sessionId=sess-a`,
      headers: { 'sec-fetch-site': 'cross-site' },
    }, res, {})
    assert.equal(res.statusCode, 403)

    stop()
    assert.equal(registeredRoute, null)
  })
})

describe('extractRetryAfterMs', () => {
  it('extracts structured ms, Retry-After seconds/date headers, explicit message waits, clamps bounds, and returns null when absent', () => {
    const now = Date.parse('2026-12-30T01:00:00.000Z')
    assert.equal(extractRetryAfterMs({ retryAfterMs: 4500 }, now), 4500)
    assert.equal(extractRetryAfterMs({ retry_after_ms: '2500' }, now), 2500)
    assert.equal(extractRetryAfterMs({ headers: { 'Retry-After': '12' } }, now), 12_000)
    assert.equal(extractRetryAfterMs({ cause: { response: { headers: new Map([['retry-after', 'Wed, 30 Dec 2026 01:00:08 GMT']]) } } }, now), 8000)
    assert.equal(extractRetryAfterMs({ message: 'Rate limited, retry after 6 seconds' }, now), 6000)
    assert.equal(extractRetryAfterMs({ message: '请求过于频繁，请 9 秒后重试' }, now), 9000)
    assert.equal(extractRetryAfterMs({ retryAfterMs: 100 }, now), 1000)
    assert.equal(extractRetryAfterMs({ retryAfterMs: 9_999_999 }, now), 600_000)
    assert.equal(extractRetryAfterMs({ message: 'Too many requests' }, now), null)
    assert.equal(extractRetryAfterMs(null, now), null)
  })

  it('propagates retryAfterMs from agent/request-finish into turn/end failure metadata', () => {
    const tracker = createSessionFailureTracker()
    tracker.recordRequestFailure({
      sessionId: 's-rl',
      turn: 1,
      step: 0,
      code: 'RATE_LIMIT',
      status: 429,
      error: { headers: { 'retry-after': '7' } },
    })
    tracker.recordTurnEndError({
      sessionId: 's-rl',
      seq: 11,
      turn: 1,
      code: 'RATE_LIMIT',
    })
    assert.equal(tracker.getFailure('s-rl', { seq: 11 }).retryAfterMs, 7000)
  })
})
