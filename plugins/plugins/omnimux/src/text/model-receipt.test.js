import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizePricingPayload } from '../catalog/cloud/snapshot.js'
import { mountHeadlessSkill } from '../headless/mount.js'
import { parseTextConfig } from './catalog.js'
import { completeTextViaChat } from './chat.js'
import { executeOmnimuxText } from './execute.js'
import { mountTextComplete } from './mount.js'

const model = 'gpt-6.3-astra'
const otherModel = 'gpt-6.2-astra'
const accepted = { requestedModel: model, returnedModel: model }
const outputSchema = {
  type: 'object',
  required: ['title'],
  properties: { title: { type: 'string' } },
}
const jsonText = '{"title":"A new topic"}'

function completion(reply = {}) {
  return Response.json({
    choices: [{ message: { content: jsonText } }],
    ...reply,
  })
}

function chunks(...events) {
  return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function gatewaySnapshot() {
  return normalizePricingPayload({
    data: [{
      model_name: model,
      supported_endpoint_types: ['openai'],
      enable_groups: ['default'],
      billing_mode: 'tiered_expr',
      model_price: 0,
      model_ratio: 1,
      quota_type: 0,
      billing_expr: 'tier("base", p + c)',
      contract: {
        model_id: model,
        schemaVersion: '2.0',
        contractVersion: 'v2-fixture',
        execution_status: 'live',
        family: 'llm',
        status: 'documented',
        operation_ids: ['chat'],
        operations: [{
          id: 'chat',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          output: { type: 'text' },
        }],
      },
    }],
    usable_group: { default: 'Default' },
    group_ratio: { default: 1 },
  }).snapshot
}

function headless(execute) {
  const api = mountHeadlessSkill({}, {
    skills: { get: async () => ({ content: 'Return a topic.' }) },
    textComplete: { execute },
  })
  return (options) => api.run({
    skillName: 'product-topics',
    input: 'Propose a new topic',
    outputSchema,
    model,
    requireModelReceipt: true,
    ...options,
  })
}

test('headless receives an exact model receipt from the catalog-backed execution path', async () => {
  const requested = []
  const textComplete = mountTextComplete({ tools: { register: () => () => {} } }, { text: parseTextConfig() }, null, assert.fail, {
    resolveOfficialApiKey: async () => 'fixture-key',
  })
  const run = headless((input) => textComplete.execute({
    ...input,
    env: {},
    snapshot: gatewaySnapshot(),
    fetcher: async (_url, init) => {
      requested.push(JSON.parse(init.body).model)
      return completion({ model })
    },
  }))
  const result = await run()
  assert.deepEqual(requested, [model])
  assert.deepEqual(result.modelReceipt, accepted)
  assert.equal(result.model, model)
  assert.deepEqual(result.data, { title: 'A new topic' })
})

test('headless rejects unset model identity and ignores a legacy result model field as receipt evidence', async () => {
  let calls = 0
  const run = headless(async () => {
    calls++
    return { mode: 'live', model, text: jsonText }
  })
  await assert.rejects(run({ model: undefined }), { code: 'headless-skill-invalid-request' })
  await assert.rejects(run(), { code: 'omnimux-model-receipt-missing' })
  assert.equal(calls, 1)
})

test('the first completion and schema repair each require a matching receipt', async () => {
  for (const variant of [
    { receipt: accepted },
    { receipt: { requestedModel: model, returnedModel: otherModel }, code: 'omnimux-model-receipt-mismatch' },
    { receipt: undefined, code: 'omnimux-model-receipt-missing' },
    { receipt: { requestedModel: otherModel, returnedModel: model }, code: 'omnimux-model-receipt-mismatch' },
  ]) {
    const observed = []
    const run = headless(async (req) => {
      observed.push({ model: req.model, requireModelReceipt: req.requireModelReceipt })
      const first = observed.length === 1
      return {
        mode: 'live',
        model,
        text: first ? '{}' : jsonText,
        modelReceipt: first ? accepted : variant.receipt,
      }
    })
    if (variant.code) {
      await assert.rejects(run(), { code: variant.code })
    } else {
      const result = await run()
      assert.equal(result.repaired, true)
      assert.deepEqual(result.modelReceipt, accepted)
    }
    assert.deepEqual(observed, [
      { model, requireModelReceipt: true },
      { model, requireModelReceipt: true },
    ])
  }
})

test('strict calls deduplicate with identical strict calls only', async () => {
  let calls = 0
  const { promise, resolve } = Promise.withResolvers()
  const run = headless(async (req) => {
    calls++
    await promise
    return {
      mode: 'live', model, text: jsonText,
      ...(req.requireModelReceipt ? { modelReceipt: accepted } : {}),
    }
  })
  const key = { ownerPlugin: 'test-product', targetId: 'first-round', inputFingerprint: 'same-prompt' }
  const normal = run({ ...key, requireModelReceipt: false })
  const strict = run(key)
  const duplicate = run(key)
  resolve()
  const [ordinaryResult, strictResult, strictDuplicate] = await Promise.all([normal, strict, duplicate])
  assert.equal(calls, 2)
  assert.notEqual(ordinaryResult.jobId, strictResult.jobId)
  assert.equal(ordinaryResult.modelReceipt, undefined)
  assert.equal(strictResult.jobId, strictDuplicate.jobId)
  assert.deepEqual(strictResult.modelReceipt, accepted)
})

test('chat receipts distinguish the routed request, upstream JSON fields, and assistant content', async () => {
  const args = {
    model,
    requiredModel: model,
    prompt: 'Generate',
    maxTokens: 100,
    env: {},
    apiKey: 'fixture-key',
  }
  const success = await completeTextViaChat({ ...args, fetcher: async () => completion({ model }) })
  assert.deepEqual(success.modelReceipt, accepted)
  await assert.rejects(completeTextViaChat({
    ...args,
    fetcher: async () => completion({ choices: [{ message: { content: JSON.stringify({ model }) } }] }),
  }), { code: 'omnimux-model-receipt-missing' })
  await assert.rejects(completeTextViaChat({
    ...args,
    fetcher: async () => completion({ model: otherModel }),
  }), { code: 'omnimux-model-receipt-mismatch' })
  await assert.rejects(completeTextViaChat({
    ...args,
    fetcher: async () => completion({ model, error: { message: 'completion failed' } }),
  }), { code: 'omnimux-failed' })

  const routed = []
  const grouped = await completeTextViaChat({
    ...args,
    candidates: [otherModel + '@older', model + '@first', model + '@second'],
    fetcher: async (_url, { body }) => {
      routed.push(JSON.parse(body).model)
      return routed.length === 1 ? Response.json({}, { status: 429 }) : completion({ model })
    },
  })
  assert.deepEqual(routed, [model + '@first', model + '@second'])
  assert.deepEqual(grouped.modelReceipt, accepted)
  await assert.rejects(completeTextViaChat({
    ...args,
    candidates: [otherModel + '@older'],
    fetcher: async () => assert.fail('must not submit another model'),
  }), { code: 'omnimux-model-receipt-mismatch' })
})

test('SSE accepts one consistent reported model and rejects conflicting or missing model receipts', async () => {
  const withText = { choices: [{ delta: { content: jsonText } }] }
  const run = (...events) => completeTextViaChat({
    model, requiredModel: model, prompt: 'Generate', maxTokens: 100, apiKey: 'fixture-key', env: {},
    fetcher: async () => chunks(...events),
  })
  assert.deepEqual((await run({ model, object: 'chat.completion.chunk' }, withText, { model, choices: [] })).modelReceipt, accepted)
  await assert.rejects(run(withText), { code: 'omnimux-model-receipt-missing' })
  await assert.rejects(run({ model }, withText), { code: 'omnimux-model-receipt-missing' })
  await assert.rejects(run({ ...withText, model }, { model: otherModel, choices: [] }), { code: 'omnimux-model-receipt-mismatch' })
})

test('a configured Codex subscription provides its independent upstream model receipt', async () => {
  const requests = []
  const settings = {
    runtimeMode: 'agent',
    runtimeAgentId: 'codex',
    runtimeAgentModel: otherModel,
    runtimeAgentVerified: true,
    cliCatalogSources: { codex: 'oauth' },
  }
  let responseModel = model
  let liveModels = [model, otherModel]
  const input = {
    prompt: 'Generate',
    model: model + '@agent',
    requireModelReceipt: true,
    env: {},
    settings: { get: (namespace) => namespace === 'omnimux' ? settings : undefined },
    credentials: { describeRecord: async () => ({ configured: true }) },
    llm: {
      async listModels() {
        return liveModels.map((id) => ({ id }))
      },
      async *stream(options) {
        requests.push(options.model)
        yield { type: 'text-delta', text: jsonText }
        yield {
          type: 'finish',
          reason: { kind: 'stop' },
          replayState: {
            response: { kind: 'pi-ai', version: 2, model: options.model, responseModel },
          },
        }
      },
    },
    agentRun: async () => assert.fail('must not run an agent that lacks model receipts'),
  }
  assert.deepEqual((await executeOmnimuxText(input)).modelReceipt, accepted)
  responseModel = undefined
  await assert.rejects(executeOmnimuxText(input), { code: 'omnimux-model-receipt-missing' })
  responseModel = otherModel
  await assert.rejects(executeOmnimuxText(input), { code: 'omnimux-model-receipt-mismatch' })
  liveModels = [otherModel]
  await assert.rejects(executeOmnimuxText(input), { code: 'unknown-model' })
  liveModels = []
  await assert.rejects(executeOmnimuxText(input), { code: 'omnimux-model-receipt-missing' })
  assert.deepEqual(requests, [model, model, model])
})
