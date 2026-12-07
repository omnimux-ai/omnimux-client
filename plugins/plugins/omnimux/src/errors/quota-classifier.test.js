import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyQuotaFailure, hasQuotaEvidence } from './quota-classifier.js'
import { SAFE_CHANNEL_MESSAGE } from './channel-classifier.js'

test('classifies quota evidence and preserves auth priority', () => {
  assert.equal(classifyQuotaFailure({ status: 402 }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ status: 403, body: { error: { code: 'insufficient_user_quota' } } }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ status: 401, message: 'quota exceeded' }).kind, 'needs-omnimux')
  assert.equal(classifyQuotaFailure({ status: 403 }).kind, 'other')
  assert.equal(classifyQuotaFailure({ status: 429 }).kind, 'other')
  assert.equal(hasQuotaEvidence({ cause: new Error('预扣费额度失败') }), true)
  assert.equal(hasQuotaEvidence({ code: 'QUOTA' }), true)
})

test('never exposes secret-bearing text', () => {
  const result = classifyQuotaFailure({ status: 402, message: 'sk-secret token prompt quota exceeded' })
  assert.equal(result.message, '当前操作需要更多额度，充值后即可继续使用 OmniMux。')
  assert.equal(result.message.includes('sk-'), false)
})

test('channel failures are sanitized while explicit auth and quota retain priority', () => {
  const message = '分组 auto 下模型 grok 无可用渠道 (distributor) (request id: secret)'
  const classified = classifyQuotaFailure({ status: 503, body: { error: { message } } })
  assert.equal(classified.kind, 'channel-unavailable')
  assert.equal(classified.code, 'CHANNEL_UNAVAILABLE')
  assert.equal(classified.message, '该模型当前不可用，请换一个试试')
  assert.doesNotMatch(JSON.stringify(classified), /distributor|request id|分组 auto|secret/)
  assert.equal(classifyQuotaFailure({ status: 401, message }).kind, 'needs-omnimux')
  assert.equal(classifyQuotaFailure({ status: 402, message }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ message, code: 'quota-exceeded' }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ error: new Error('Adapter failed', { cause: Object.assign(new Error(message), { status: 401 }) }) }).kind, 'needs-omnimux')
  assert.equal(classifyQuotaFailure({ error: Object.assign(new Error(message), { code: 'needs-omnimux' }) }).kind, 'needs-omnimux')
})

test('requires explicit quota evidence', () => {
  assert.equal(classifyQuotaFailure({ reason: 'quota-exceeded' }).kind, 'other')
  assert.equal(classifyQuotaFailure({ data: { code: 'insufficient_user_quota' } }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ status: 403, message: '预扣费额度失败' }).kind, 'quota-exceeded')
  assert.equal(classifyQuotaFailure({ code: 'QUOTA_PER_USD' }).kind, 'other')
  assert.equal(classifyQuotaFailure({ status: 403, message: 'quota' }).kind, 'other')
  assert.equal(hasQuotaEvidence({ code: 'ADAPTER_FAILED', cause: new Error('预扣费额度失败') }), true)
})

test('property: upstream vendor channel balance errors classify as channel-unavailable instead of user quota-exceeded', () => {
  const vendorTypes = ['apimart_error', 'upstream_error', 'shell_api_error', 'kling_error', 'provider_error']
  const balanceMessages = [
    '[token_id=12345] insufficient balance (current: 0.04 USD, required: 0.05 USD). Please top up to continue (request id: req-test-123)',
    'upstream provider insufficient credits to process request',
    'channel account arrearage / AccountOverdueError',
  ]
  const statuses = [undefined, 400, 402, 403, 429, 500, 502, 503]

  for (const type of vendorTypes) {
    for (const msg of balanceMessages) {
      const payload = { error: { code: type === 'upstream_error' ? 'bad_response_status_code' : '', message: msg, param: '', type } }
      const rawJson = JSON.stringify(payload)
      const envelopes = [
        () => ({ body: rawJson }),
        () => ({ body: payload }),
        () => ({ error: Object.assign(new Error(`Adapter openai-compatible failed: ${rawJson}`), { code: 'ADAPTER_FAILED' }) }),
        () => ({ error: Object.assign(new Error('Adapter openai-compatible failed'), { code: 'ADAPTER_FAILED', cause: new Error(rawJson) }) }),
      ]
      for (const status of statuses) {
        for (const makeEnvelope of envelopes) {
          const input = { ...(status === undefined ? {} : { status }), ...makeEnvelope() }
          assert.equal(hasQuotaEvidence(input), false, `expected hasQuotaEvidence=false for type=${type} status=${status}`)
          const classified = classifyQuotaFailure(input)
          assert.equal(classified.kind, 'channel-unavailable', `expected channel-unavailable for type=${type} status=${status}`)
          assert.equal(classified.code, 'CHANNEL_UNAVAILABLE')
          assert.equal(classified.message, SAFE_CHANNEL_MESSAGE)
          assert.equal(classified.retryable, true)
          assert.doesNotMatch(JSON.stringify(classified), /apimart_error|token_id|req-test-123|0\.04 USD/)
        }
      }
    }
  }

  // Non-balance vendor errors remain 'other', never falsely treated as channel unavailable or user quota.
  for (const status of [400, 500]) {
    const nonBalance = classifyQuotaFailure({
      status,
      body: { error: { type: 'apimart_error', message: 'invalid size parameter' } },
    })
    assert.equal(nonBalance.kind, 'other')
  }

  // Auth 401 retains highest priority even when vendor balance wording appears.
  const authResult = classifyQuotaFailure({
    status: 401,
    body: { error: { type: 'apimart_error', message: '[token_id=12345] insufficient balance' } },
  })
  assert.equal(authResult.kind, 'needs-omnimux')

  // Explicit OmniMux user quota and standard new_api_error 402 always remain quota-exceeded.
  for (const userQuotaCase of [
    { status: 402, body: { error: { type: 'new_api_error', message: 'insufficient balance' } } },
    { status: 403, body: { error: { type: 'apimart_error', code: 'insufficient_user_quota', message: 'insufficient balance' } } },
    { status: 500, error: Object.assign(new Error('Adapter failed'), { code: 'ADAPTER_FAILED', cause: new Error('预扣费额度失败') }) },
    { status: 402, body: { error: { type: 'one_api_error', code: 'quota-exceeded', message: 'insufficient quota' } } },
  ]) {
    assert.equal(classifyQuotaFailure(userQuotaCase).kind, 'quota-exceeded')
  }

  // User prompt content must never trigger upstream or user quota classification, and cycles must not hang.
  assert.equal(classifyQuotaFailure({
    prompt: JSON.stringify({ error: { type: 'apimart_error', message: '[token_id=12345] insufficient balance' } }),
  }).kind, 'other')

  const cyclic = { error: { type: 'apimart_error', message: '[token_id=12345] insufficient balance' } }
  cyclic.cause = cyclic
  assert.equal(classifyQuotaFailure(cyclic).kind, 'channel-unavailable')
})
