import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { AcpCliAdapter } from '../agents/acp-cli.js'
import { getAcpAgent } from '../agents/cli-registry.js'
import { executeOmnimuxText } from './execute.js'
import { registerTextCompleteRoutes } from './http.js'
import { mountTextComplete } from './mount.js'

const QWEN_ACP = getAcpAgent('qwen')
const QWEN_CLI_PROVIDER = QWEN_ACP.providerId

const model = 'qwen-route:v1:synthetic-model'
const reply = 'Fixture response from the selected Qwen model'
const mockAcp = `
  const readline = require('node:readline')
  const [model, answer] = process.argv.slice(1)
  const sessionId = 'fixture-session'
  function send(frame) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n')
  }
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    let result
    if (method === 'initialize') result = { protocolVersion: 1 }
    if (method === 'session/new') result = {
      sessionId,
      models: { availableModels: [{ modelId: model, name: 'Qwen Fixture' }] },
    }
    if (method === 'session/set_config_option') {
      result = { configOptions: [{ id: 'model', currentValue: params.value === model ? model : 'unexpected-model' }] }
    }
    if (method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer },
      } } })
      result = { stopReason: 'end_turn' }
    }
    send({ id, result })
  })
`

function fixtureLlm(calls = []) {
  const adapter = new AcpCliAdapter({
    spec: QWEN_ACP,
    listModels: async () => [{ id: model, name: 'Qwen Fixture' }],
    resolveCommand: async () => ({ bin: process.execPath }),
    spawnProcess: (bin, _args, options) => spawn(bin, ['-e', mockAcp, model, reply], options),
  })
  return {
    listModels: (provider) => adapter.listModels(provider),
    stream(options) {
      calls.push(options)
      return adapter.stream(options)
    },
  }
}

test('Qwen tool calls follow the active ACP model without a default output cap', async () => {
  const calls = []
  const services = {
    llm: fixtureLlm(calls),
    agents: { get(id) {
      assert.equal(id, 'active-session')
      return { model: { current: () => ({ provider: QWEN_CLI_PROVIDER, model }) } }
    } },
  }
  let tool
  mountTextComplete({
    tools: { register(value) { tool = value } },
    get: (name) => services[name],
  }, { text: { maxTokens: 4096 } }, {}, (error) => { throw error })
  const result = await tool.execute(
    { prompt: 'Summarize the fixture', reason: 'Exercise the active session model' },
    { agent: { session: { id: 'active-session' } } },
  )
  assert.deepEqual(result, { mode: 'live', model: `${QWEN_CLI_PROVIDER}:${model}`, text: reply })
  assert.equal(calls[0].maxTokens, undefined)
})

test('Qwen configured tool models and explicit native routes share the output-cap policy', async () => {
  const routes = [
    { toolModel: `${QWEN_CLI_PROVIDER}:${model}` },
    { model: `${model}@agent`, settings: { get: () => ({
      runtimeAgentId: 'qwen', runtimeAgentVerified: true, qwenCliConnected: true,
    }) } },
  ]
  for (const route of routes) {
    const calls = []
    const request = { ...route, prompt: 'Summarize the fixture', text: { maxTokens: 4096 }, llm: fixtureLlm(calls) }
    const result = await executeOmnimuxText(request)
    assert.deepEqual(result, { mode: 'live', model: `${QWEN_CLI_PROVIDER}:${model}`, text: reply })
    assert.equal(calls[0].maxTokens, undefined)
    await assert.rejects(executeOmnimuxText({ ...request, maxTokens: 57 }), { code: 'UNSUPPORTED_OPTION' })
    assert.equal(calls[1].maxTokens, 57)
  }
})

function fixtureHttpRequest(llm, selection) {
  const services = { llm, agentDefaultModel: { currentSelection: () => selection } }
  const textComplete = mountTextComplete({
    tools: { register() {} },
    get: (name) => services[name],
  }, { text: { maxTokens: 4096 } }, {}, (error) => { throw error })
  let handle
  registerTextCompleteRoutes({ register(route) { handle = route.handler } }, {
    getConnection: () => ({ requestRejection: () => undefined }),
    textComplete,
  })
  return async (maxTokens) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ prompt: 'Summarize the fixture', maxTokens }))])
    req.method = 'POST'
    let status, body
    await handle(req, {
      writeHead(code) { status = code },
      end(data) { body = JSON.parse(data) },
    })
    return { status, body }
  }
}

test('HTTP Qwen text passes only actual caller caps to the adapter', async () => {
  const calls = []
  const request = fixtureHttpRequest(fixtureLlm(calls), { provider: QWEN_CLI_PROVIDER, model })
  assert.deepEqual(await request(), { status: 200, body: { ok: true, text: reply } })
  assert.equal(calls[0].maxTokens, undefined)
  assert.equal((await request(57)).body.code, 'UNSUPPORTED_OPTION')
  assert.equal(calls[1].maxTokens, 57)
})

test('HTTP keeps the 1000-token default for other providers', async () => {
  const calls = []
  const request = fixtureHttpRequest({
    async *stream(options) {
      calls.push(options)
      yield { type: 'text-delta', text: reply }
    },
  }, { provider: 'fixture-provider', model: 'fixture-model' })
  assert.equal((await request()).status, 200)
  assert.equal(calls[0].maxTokens, 1000)
  assert.equal((await request(57)).status, 200)
  assert.equal(calls[1].maxTokens, 57)
})
