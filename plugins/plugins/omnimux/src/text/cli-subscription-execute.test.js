import assert from 'node:assert/strict'
import { test } from 'node:test'
import { executeOmnimuxText } from './execute.js'

function fixture({ agentId = 'codex', source = 'cli', savedModel, models = [], configured = true, omitLlm = false } = {}) {
  const settings = {
    runtimeMode: 'agent',
    runtimeAgentId: agentId,
    runtimeAgentModel: savedModel,
    runtimeAgentVerified: true,
    cliCatalogSources: source === null ? {} : { [agentId]: source },
  }
  const streamCalls = []
  const cliCalls = []
  const request = {
    prompt: 'Summarize the fixture',
    settings: { get: (namespace) => namespace === 'omnimux' ? settings : undefined },
    credentials: { describeRecord: async () => ({ configured }) },
    agentRun: async (options) => {
      cliCalls.push(options)
      return 'Local CLI response'
    },
    llm: omitLlm ? undefined : {
      listModels: async () => models.map((id) => ({ id })),
      async *stream(options) {
        streamCalls.push(options)
        yield { type: 'text-delta', text: 'Host subscription response' }
      },
    },
  }
  return { request, streamCalls, cliCalls }
}

test('imported CLI with an unavailable host subscription never uses the subprocess', async () => {
  for (const unavailable of [{}, { models: ['available'], configured: false }, { omitLlm: true }]) {
    const { request, streamCalls, cliCalls } = fixture({ savedModel: 'available', ...unavailable })
    await assert.rejects(executeOmnimuxText(request), { code: 'omnimux-unconfigured' })
    assert.deepEqual(streamCalls, [])
    assert.deepEqual(cliCalls, [])
  }
})

test('imported subscriptions reject retired choices and use the exact available model', async () => {
  for (const [agentId, provider] of [['codex', 'openai-codex'], ['claude', 'anthropic'], ['kimi', 'kimi-coding']]) {
    const { request, streamCalls, cliCalls } = fixture({ agentId, savedModel: 'retired', models: ['available'] })
    await assert.rejects(executeOmnimuxText(request), { code: 'unknown-model' })
    await assert.rejects(executeOmnimuxText({ ...request, model: 'explicit-retired@agent' }), { code: 'unknown-model' })
    assert.deepEqual(streamCalls, [])
    assert.deepEqual(cliCalls, [])

    const result = await executeOmnimuxText({ ...request, model: 'available@agent' })
    assert.equal(result.model, `${provider}:available`)
    assert.equal(result.text, 'Host subscription response')
    assert.equal(streamCalls[0].model, 'available')
    assert.deepEqual(cliCalls, [])
  }
})

test('native OAuth and legacy CLI retain their existing selection and fallback behavior', async () => {
  const native = fixture({ source: 'oauth', savedModel: 'retired', models: ['available'] })
  assert.equal((await executeOmnimuxText(native.request)).model, 'openai-codex:available')
  assert.deepEqual(native.cliCalls, [])

  const legacy = fixture({ source: null, savedModel: 'available' })
  const result = await executeOmnimuxText(legacy.request)
  assert.deepEqual(result, { mode: 'live', model: 'codex', text: 'Local CLI response', agentModel: 'available' })
  assert.equal(legacy.cliCalls.length, 1)
})
