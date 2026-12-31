import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeState, buildQuestions, executeJevDecision } from './execute.js'
import { resolveGatewayApiKey, resolveDecisionsBaseUrl, DEFAULT_JEV_MODEL } from './client.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { JSON_TOOL_OUTPUT, isLosslessJson, objectParams } from '../../lib/host-kit.js'
import { mountDecisions } from './mount.js'

function collectLosslessJsonIssues(value, path = '$', seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return []
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return [`${path}: negative-zero`]
    return Number.isFinite(value) ? [] : [`${path}: non-finite-number`]
  }
  if (typeof value !== 'object') return [`${path}: ${typeof value}`]
  if (seen.has(value)) return [`${path}: cycle`]
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const issues = []
      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i)) {
          issues.push(`${path}.${i}: sparse-hole`)
        } else {
          for (const issue of collectLosslessJsonIssues(value.at(i), `${path}.${i}`, seen)) {
            issues.push(issue)
          }
        }
      }
      return issues
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return [`${path}: non-plain-object`]
    const issues = []
    for (const [key, entry] of Object.entries(value)) {
      for (const issue of collectLosslessJsonIssues(entry, `${path}.${key}`, seen)) {
        issues.push(issue)
      }
    }
    return issues
  } finally {
    seen.delete(value)
  }
}

test('normalizeState validates required state', () => {
  assert.throws(() => normalizeState(''), /state is required/)
  assert.throws(() => normalizeState(null), /state is required/)
  assert.throws(() => normalizeState(undefined), /state is required/)
  assert.equal(normalizeState('hello world'), 'hello world')
  const obj = { foo: 'bar' }
  assert.deepEqual(normalizeState(obj), obj)
})

test('buildQuestions constructs choice question properly', () => {
  const qDict = buildQuestions({
    choices: { approve: 'Pass review', reject: 'Request changes' },
    instructions: 'Evaluate thoroughly',
  })
  assert.equal(qDict.decision.type, 'choice')
  assert.equal(qDict.decision.instructions, 'Evaluate thoroughly')
  assert.deepEqual(qDict.decision.criteria, { approve: 'Pass review', reject: 'Request changes' })

  const qList = buildQuestions({
    choices: ['A', 'B'],
  })
  assert.equal(qList.decision.type, 'choice')
  assert.deepEqual(qList.decision.criteria, { A: 'A', B: 'B' })
})

test('buildQuestions constructs score question properly', () => {
  const q = buildQuestions({
    score_criteria: ['Poor', 'Fair', 'Good', 'Excellent'],
  })
  assert.equal(q.score.type, 'score')
  assert.deepEqual(q.score.criteria, ['Poor', 'Fair', 'Good', 'Excellent'])
})

test('buildQuestions fails when no questions provided', () => {
  assert.throws(() => buildQuestions({}), /At least one question must be specified/)
})

test('resolveDecisionsBaseUrl formats gateway base properly', () => {
  assert.equal(resolveDecisionsBaseUrl(undefined), 'https://api.omnimux.ai/v1')
  assert.equal(resolveDecisionsBaseUrl(''), 'https://api.omnimux.ai/v1')
  assert.equal(resolveDecisionsBaseUrl('https://custom.gateway/v1'), 'https://custom.gateway/v1')
  assert.equal(resolveDecisionsBaseUrl('https://custom.gateway'), 'https://custom.gateway/v1')
})

test('resolveGatewayApiKey resolves key precedence', async () => {
  const fromResolver = await resolveGatewayApiKey({
    resolveApiKey: () => 'sk-from-resolver',
    env: { OMNIMUX_API_KEY: 'sk-from-env' },
  })
  assert.equal(fromResolver, 'sk-from-resolver')

  const fromEnvKey = await resolveGatewayApiKey({
    env: { OMNIMUX_API_KEY: 'sk-from-env' },
  })
  assert.equal(fromEnvKey, 'sk-from-env')

  const fromEnvToken = await resolveGatewayApiKey({
    env: { OMNIMUX_TOKEN: 'sk-from-token' },
  })
  assert.equal(fromEnvToken, 'sk-from-token')

  const fromCred = await resolveGatewayApiKey({
    env: {},
    credentialsPath: '/nonexistent/cred.yaml',
    credentials: {
      resolve: async (ref) => (ref === 'OMNIMUX_API_KEY' ? { value: 'sk-from-cred' } : undefined),
    },
  })
  assert.equal(fromCred, 'sk-from-cred')

  await assert.rejects(
    () => resolveGatewayApiKey({ env: {}, credentialsPath: '/nonexistent/cred.yaml' }),
    (err) => err instanceof OmnimuxError && err.code === 'omnimux-unconfigured',
  )
})

test('executeJevDecision calls gateway decisions endpoint with default jev model', async () => {
  let capturedUrl = null
  let capturedHeaders = null
  let capturedBody = null

  const mockFetcher = async (url, init) => {
    capturedUrl = url
    capturedHeaders = init.headers
    capturedBody = JSON.parse(init.body)
    return {
      ok: true,
      json: async () => ({
        model: 'jev-1.13.0',
        answers: {
          decision: {
            type: 'choice',
            choice: 'approve',
            probabilities: { approve: 0.95, reject: 0.05 },
            confidence: 0.9,
          },
        },
        usage: { input_tokens: 120, output_tokens: 10 },
        id: 'gen-test-123',
        provider: 'OmniMux',
      }),
    }
  }

  const res = await executeJevDecision(
    { fetcher: mockFetcher, env: { OMNIMUX_API_KEY: 'sk-test-gateway' } },
    {
      state: 'All test suites passed with 100% code coverage.',
      choices: { approve: 'Approve', reject: 'Reject' },
    },
  )

  assert.equal(capturedUrl, 'https://api.omnimux.ai/v1/systemone')
  assert.equal(capturedHeaders['Authorization'], 'Bearer sk-test-gateway')
  assert.equal(capturedHeaders['Accept'], 'application/json')
  assert.equal(capturedBody.model, DEFAULT_JEV_MODEL)
  assert.equal(capturedBody.model, 'jev')
  assert.equal(capturedBody.state, 'All test suites passed with 100% code coverage.')

  assert.equal(res.mode, 'live')
  assert.equal(res.model, 'jev-1.13.0')
  assert.equal(res.decision, 'approve')
  assert.equal(res.confidence, 0.9)
  assert.equal(res.provider, 'OmniMux')
})

test('executeJevDecision handles score question correctly', async () => {
  const mockFetcher = async () => ({
    ok: true,
    json: async () => ({
      model: 'jev-1.13.0',
      answers: {
        score: {
          type: 'score',
          score: 4.5,
          probabilities: { '0': 0.0, '1': 0.0, '2': 0.1, '3': 0.3, '4': 0.6 },
          confidence: 0.8,
        },
      },
      usage: { input_tokens: 150, output_tokens: 15 },
      id: 'gen-test-456',
    }),
  })

  const res = await executeJevDecision(
    { fetcher: mockFetcher, env: { OMNIMUX_API_KEY: 'sk-test' } },
    {
      state: 'Quality evaluation',
      score_criteria: ['1', '2', '3', '4', '5'],
    },
  )

  assert.equal(res.score, 4.5)
  assert.equal(res.confidence, 0.8)
})

test('executeJevDecision handles gateway quota failure with classified error', async () => {
  const mockFetcher = async () => ({
    ok: false,
    status: 402,
    text: async () => JSON.stringify({ error: { message: 'insufficient user quota' } }),
  })

  await assert.rejects(
    () =>
      executeJevDecision(
        { fetcher: mockFetcher, env: { OMNIMUX_API_KEY: 'sk-test' } },
        {
          state: 'Quota check',
          choices: ['A', 'B'],
        },
      ),
    (err) => err instanceof OmnimuxError && err.code === 'quota-exceeded',
  )
})

test('executeJevDecision maps upstream vendor balance exhaustion to sanitized CHANNEL_UNAVAILABLE', async () => {
  const mockFetcher = async () => ({
    ok: false,
    status: 500,
    text: async () => JSON.stringify({
      error: {
        type: 'apimart_error',
        message: '[token_id=12345] insufficient balance (current: 0.04 USD, required: 0.05 USD)',
      },
    }),
  })

  await assert.rejects(
    () =>
      executeJevDecision(
        { fetcher: mockFetcher, env: { OMNIMUX_API_KEY: 'sk-test' } },
        {
          state: 'Channel check',
          choices: ['A', 'B'],
        },
      ),
    (err) => err instanceof OmnimuxError
      && err.code === 'CHANNEL_UNAVAILABLE'
      && err.retryable === true
      && !err.message.includes('token_id')
      && !err.message.includes('12345'),
  )
})

test('executeJevDecision returns lossless JSON when gateway omits id or emits non-lossless values', async () => {
  const cases = [
    {
      name: 'minimal response omitting id, model, usage, and provider',
      payload: {
        answers: {
          decision: { value: 'approve', confidence: 0.9 },
        },
      },
      assertExtra(res) {
        assert.equal(Object.hasOwn(res, 'id'), false)
        assert.equal(res.model, 'jev')
        assert.equal(res.provider, 'OmniMux')
        assert.deepEqual(res.usage, {})
      },
    },
    {
      name: 'choice response omitting id with negative zero in probabilities and usage',
      payload: JSON.parse('{"model":"jev-1.13.0","answers":{"decision":{"type":"choice","choice":"A","probabilities":{"A":0.7,"B":0.3,"C":-0},"confidence":0.7}},"usage":{"input_tokens":40,"cost":-0}}'),
      assertExtra(res) {
        assert.equal(Object.hasOwn(res, 'id'), false)
        assert.equal(res.decision, 'A')
        assert.equal(res.confidence, 0.7)
        assert.equal(Object.is(res.answers.decision.probabilities.C, 0), true)
        assert.equal(Object.is(res.usage.cost, 0), true)
      },
    },
    {
      name: 'explicit null id stays preserved as lossless JSON',
      payload: {
        id: null,
        answers: {
          decision: { type: 'choice', choice: 'B', probabilities: { A: 0.2, B: 0.8 }, confidence: 0.8 },
        },
      },
      assertExtra(res) {
        assert.equal(Object.hasOwn(res, 'id'), true)
        assert.equal(res.id, null)
        assert.equal(res.decision, 'B')
      },
    },
    {
      name: 'score response preserves explicit id and normalizes negative zero',
      payload: JSON.parse('{"id":"gen-keep-id","answers":{"score":{"type":"score","score":-0,"confidence":-0,"probabilities":{"0":1}}}}'),
      assertExtra(res) {
        assert.equal(res.id, 'gen-keep-id')
        assert.equal(Object.is(res.score, 0), true)
        assert.equal(Object.is(res.confidence, 0), true)
      },
    },
    {
      name: 'choice response missing choice, confidence, and id omits undefined keys',
      payload: {
        answers: {
          decision: { type: 'choice' },
        },
      },
      assertExtra(res) {
        assert.equal(Object.hasOwn(res, 'id'), false)
        assert.equal(Object.hasOwn(res, 'decision'), false)
        assert.equal(Object.hasOwn(res, 'confidence'), false)
      },
    },
    {
      name: 'non-finite numbers and undefined nested fields are sanitized',
      payload: {
        answers: {
          score: { type: 'score', score: Number.NaN, confidence: Number.POSITIVE_INFINITY },
        },
        usage: { input_tokens: 12, extra: undefined },
      },
      assertExtra(res) {
        assert.equal(Object.hasOwn(res, 'id'), false)
        assert.equal(res.score, null)
        assert.equal(res.confidence, null)
        assert.equal(Object.hasOwn(res.usage, 'extra'), false)
      },
    },
  ]

  for (const item of cases) {
    const mockFetcher = async () => ({
      ok: true,
      json: async () => item.payload,
    })
    const res = await executeJevDecision(
      { fetcher: mockFetcher, env: { OMNIMUX_API_KEY: 'sk-test' } },
      {
        state: 'Compare layout candidates',
        choices: { A: 'Title top', B: 'Split card', C: 'Poster crop' },
        instructions: 'Select the clearest mobile layout.',
      },
    )
    const issues = collectLosslessJsonIssues(res)
    assert.deepEqual(issues, [], `${item.name}: ${issues.join(', ')}`)
    assert.equal(isLosslessJson(res), true, `${item.name}: isLosslessJson must be true`)
    item.assertExtra(res)
  }
})

test('mountDecisions tool execute returns lossless JSON across object and array choices', async () => {
  const registered = new Map()
  const fakeCtx = {
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
      },
    },
    provide() {},
    get() {
      return undefined
    },
  }
  const mockFetcher = async () => ({
    ok: true,
    json: async () => JSON.parse('{"model":"jev-1.13.0","answers":{"decision":{"type":"choice","choice":"A","probabilities":{"A":0.6,"B":0.4,"C":-0},"confidence":0.6}},"usage":{"input_tokens":50,"output_tokens":5}}'),
  })

  mountDecisions(fakeCtx, {
    env: { OMNIMUX_API_KEY: 'sk-test' },
    fetcher: mockFetcher,
    objectParams,
    jsonOut: JSON_TOOL_OUTPUT,
    rethrow(error) {
      throw error
    },
  })

  const tool = registered.get('omnimux_jev_decision')
  assert.ok(tool)

  for (const choices of [{ A: 'Title top', B: 'Split card', C: 'Poster crop' }, ['A', 'B', 'C']]) {
    const output = await tool.execute(
      {
        state: 'Compare layout candidates',
        choices,
        instructions: 'Select the clearest mobile layout.',
      },
      {},
    )
    assert.deepEqual(collectLosslessJsonIssues(output), [])
    assert.equal(isLosslessJson(output), true)
    assert.equal(Object.hasOwn(output, 'id'), false)
    assert.equal(Object.is(output.answers.decision.probabilities.C, 0), true)
    const blocks = JSON_TOOL_OUTPUT.render({}, output)
    assert.equal(blocks.length, 1)
    assert.equal(JSON.parse(blocks.at(0).text).decision, 'A')
  }
})
