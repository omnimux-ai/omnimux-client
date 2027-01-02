import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { stat } from 'node:fs/promises'
import { delimiter, dirname } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { AcpCliAdapter, probeAcpCliSession } from './acp-cli.js'
import { getAcpAgent } from './cli-registry.js'
import { runAgentText } from './local.js'

const QWEN_ACP = getAcpAgent('qwen')
const probeQwenCliModels = async (launch) => (await probeAcpCliSession(launch, QWEN_ACP)).models

const sessionId = 'synthetic-session'
const model = 'qwen-route:v1:synthetic-model'
const models = [
  { modelId: model, name: 'Qwen Coding', _meta: { envKey: 'SYNTHETIC_ENV_NAME' } },
  { modelId: 'qwen-plus(openai)', name: 'Qwen Plus' },
]

function modelOption(currentValue, options = []) {
  return { configOptions: [{ id: 'model', type: 'select', currentValue, options }] }
}

function fakeProcess({ newSession, selected = model, onPrompt } = {}) {
  const sent = []
  const state = { closed: false }
  function spawnProcess(bin, args, options) {
    state.bin = bin
    state.args = args
    state.options = options
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    function send(frame) {
      const wire = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
      child.stdout.write(wire.subarray(0, 7))
      child.stdout.write(wire.subarray(7))
    }
    function close() {
      if (state.closed) return
      state.closed = true
      child.stdout.end()
      child.emit('close')
    }
    function onRequest(request) {
      sent.push(request)
      const reply = (result) => send({ id: request.id, result })
      switch (request.method) {
        case 'initialize':
          reply({ protocolVersion: 1 })
          break
        case 'session/new':
          if (newSession?.error) send({ id: request.id, error: newSession.error })
          else reply({ sessionId, ...(newSession ?? { models: { availableModels: models } }) })
          break
        case 'session/set_config_option':
          reply(modelOption(selected))
          break
        case 'session/prompt':
          onPrompt?.({ request, reply, send })
          break
      }
    }
    child.stdin = new Writable({
      write(chunk, _encoding, callback) {
        for (const line of chunk.toString().trim().split('\n')) onRequest(JSON.parse(line))
        callback()
      },
      final(callback) {
        close()
        callback()
      },
    })
    child.kill = close
    return child
  }
  return { spawnProcess, sent, state }
}

function adapterFor(process) {
  return new AcpCliAdapter({
    spec: QWEN_ACP,
    listModels: async () => [{ id: model, name: 'Qwen Coding' }],
    resolveCommand: async () => ({ bin: 'synthetic-qwen' }),
    spawnProcess: process.spawnProcess,
  })
}

function message(role, text) {
  return { role, content: [{ type: 'text', text }] }
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('discovery uses the authenticated ACP catalog in CLI order and projects only model data', async () => {
  const process = fakeProcess({
    newSession: { models: { availableModels: [...models, { modelId: model, name: 'Duplicate' }, { modelId: 'bad\nvalue' }] } },
  })
  const result = await probeQwenCliModels({ bin: 'synthetic-qwen', spawnProcess: process.spawnProcess })
  assert.deepEqual(result, [
    { id: model, name: 'Qwen Coding' },
    { id: 'qwen-plus(openai)', name: 'Qwen Plus' },
  ])
  assert.deepEqual(process.sent.map(({ method }) => method), ['initialize', 'session/new'])
  assert.deepEqual(process.state.args, ['--acp', '--chat-recording=false', '--safe-mode', '--approval-mode=plan', '--max-tool-calls=0'])
  assert.deepEqual(process.sent[1].params, { cwd: process.state.options.cwd, mcpServers: [] })
  assert.equal(process.state.closed, true)
  await assert.rejects(stat(process.state.options.cwd), { code: 'ENOENT' })
})

test('discovery reads ACP model config options and keeps an unavailable catalog empty', async () => {
  const options = modelOption(model, [{ name: 'Qwen routes', options: [{ value: model, name: 'Qwen Coding' }] }])
  const byOption = fakeProcess({ newSession: options })
  const signedOut = fakeProcess({ newSession: { error: { code: -32000, message: 'synthetic private account data' } } })
  assert.deepEqual(await probeQwenCliModels({ bin: 'synthetic-qwen', spawnProcess: byOption.spawnProcess }), [
    { id: model, name: 'Qwen Coding' },
  ])
  assert.deepEqual(await probeQwenCliModels({ bin: 'synthetic-qwen', spawnProcess: signedOut.spawnProcess }), [])
  assert.equal(signedOut.state.closed, true)
})

test('Qwen adapter selects the exact ACP ID and streams role-preserving conversation text', async () => {
  const process = fakeProcess({
    onPrompt({ send, reply }) {
      send({ id: 'permission', method: 'session/request_permission', params: { sessionId } })
      send({ id: 'file', method: 'fs/write_text_file', params: { sessionId } })
      for (const text of ['你好', '，收到。']) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
      }
      reply({ stopReason: 'end_turn' })
    },
  })
  const adapter = adapterFor(process)
  assert.deepEqual(await adapter.resolveModel('qwen-cli', model), {
    provider: 'qwen-cli', id: model, name: 'Qwen Coding', inputModalities: ['text'], context: { contextWindow: 128_000 },
  })
  const messages = [message('system', 'Be brief'), message('user', 'Say hello'), message('assistant', 'Hello'), message('user', 'Now answer in Chinese')]
  const chunks = await collect(adapter.stream({ provider: 'qwen-cli', model, messages, tools: [{ name: 'optional_fixture_tool' }] }))
  assert.deepEqual(process.sent.find(({ method }) => method === 'session/set_config_option').params, {
    sessionId, configId: 'model', value: model,
  })
  const promptText = process.sent.find(({ method }) => method === 'session/prompt').params.prompt[0].text
  assert.deepEqual(JSON.parse(promptText.slice(promptText.indexOf('\n') + 1)), messages.map(({ role, content }) => ({
    role, text: content[0].text,
  })))
  assert.deepEqual(process.sent.find(({ id }) => id === 'permission').result, { outcome: { outcome: 'cancelled' } })
  assert.equal(process.sent.find(({ id }) => id === 'file').error.code, -32601)
  assert.deepEqual(chunks, [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '你好' },
    { type: 'text-delta', index: 0, text: '，收到。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '你好，收到。' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('Qwen adapter never sends a prompt after a stale or rejected model selection', async () => {
  const selectedMissing = fakeProcess({
    selected: 'qwen-plus(openai)',
    onPrompt({ send, reply }) {
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Response from the wrong model' },
      } } })
      reply({ stopReason: 'end_turn' })
    },
  })
  const modelRemoved = fakeProcess({ newSession: { models: { availableModels: [models[1]] } } })
  const options = { provider: 'qwen-cli', model, messages: [message('user', 'Hello')] }
  await assert.rejects(collect(adapterFor(selectedMissing).stream(options)), { code: 'INVALID_RESPONSE' })
  await assert.rejects(collect(adapterFor(modelRemoved).stream(options)), { code: 'UNKNOWN_MODEL' })
  for (const process of [selectedMissing, modelRemoved]) {
    assert.equal(process.sent.some(({ method }) => method === 'session/prompt'), false)
    assert.equal(process.state.closed, true)
  }
})

test('running a saved Qwen model locally uses the resolved CLI and confirms the opaque ACP ID', async () => {
  const opaqueModel = 'qwen-plus(openai)'
  const binPath = '/fixture/cli-bin/qwen'
  const process = fakeProcess({
    selected: opaqueModel,
    onPrompt({ send, reply }) {
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Local answer' },
      } } })
      reply({ stopReason: 'end_turn' })
    },
  })
  const output = await runAgentText({
    id: 'qwen',
    prompt: 'Summarize the fixture',
    model: opaqueModel,
    binPath,
    env: { HOME: '/fixture/home', PATH: '/fixture/gui-bin' },
    run: () => assert.fail('the argv model filter would drop the opaque ACP ID'),
  }, {
    useQwenAcp: true,
    maxTokens: 16,
    spawnProcess: process.spawnProcess,
  })
  assert.equal(output, 'Local answer')
  assert.equal(process.state.bin, binPath)
  assert.equal(process.state.options.env.PATH.split(delimiter)[0], dirname(binPath))
  assert.deepEqual(process.sent.find(({ method }) => method === 'session/set_config_option').params, {
    sessionId, configId: 'model', value: opaqueModel,
  })
  assert.equal(process.state.closed, true)
})

test('unsupported text route inputs fail before spawning Qwen Code', async () => {
  const process = fakeProcess()
  const adapter = adapterFor(process)
  const options = { provider: 'qwen-cli', model, messages: [message('user', 'Hello')] }
  await assert.rejects(collect(adapter.stream({ ...options, toolChoice: 'required' })), { code: 'UNSUPPORTED_OPTION' })
  await assert.rejects(collect(adapter.stream({ ...options, messages: [{ role: 'user', content: [{ type: 'image' }] }] })), {
    code: 'UNSUPPORTED_CONTENT',
  })
  assert.deepEqual(process.sent, [])
})

test('an aborted prompt closes the child and removes its private workspace', async () => {
  const controller = new AbortController()
  const process = fakeProcess({
    onPrompt() {
      queueMicrotask(() => controller.abort())
    },
  })
  const options = { provider: 'qwen-cli', model, messages: [message('user', 'Hello')], signal: controller.signal }
  await assert.rejects(collect(adapterFor(process).stream(options)), { code: 'ABORTED' })
  assert.deepEqual(process.sent.at(-1), { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
  assert.equal(process.state.closed, true)
  await assert.rejects(stat(process.state.options.cwd), { code: 'ENOENT' })
})
