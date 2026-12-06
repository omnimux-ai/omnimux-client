import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { test } from 'node:test'
import { AcpCliAdapter, probeAcpCliSession, runAcpCliText } from './acp-cli.js'

const modelId = 'fixture/provider:model(revision 2)'
const defaultId = 'fixture/default'
const modes = { safeModes: ['plan'], requireSafeMode: true }
const fixtureName = 'Fixture Agent'
const fixtureArgv = ['acp', '--fixture']
const sessionId = 'fixture-session'

async function serveAcpFixture() {
  const { createInterface } = await import('node:readline')
  const { realpath } = await import('node:fs/promises')
  const [scenario, defaultId, modelId, sessionId] = process.argv.slice(1)
  const input = createInterface({ input: process.stdin })
  const legacy = scenario.startsWith('legacy')
  const approved = { id: 'plan', name: 'Plan' }
  const unrestricted = { id: 'agent', name: 'Agent' }
  const offer = { value: modelId, name: 'Fixture Model' }
  let model = defaultId
  let mode = unrestricted.id
  let pendingPrompt = null
  const received = new Map()

  function config() {
    return [
      {
        id: 'session-mode', category: 'mode', type: 'select', currentValue: mode,
        options: (scenario === 'missing-safe-mode' ? [unrestricted] : [unrestricted, approved])
          .map(({ id, name }) => ({ value: id, name })),
      },
      {
        id: 'model-picker', category: 'model', type: 'select', currentValue: model,
        options: scenario === 'empty' ? [] : [
          { value: defaultId, name: 'Fixture Default' },
          { name: 'Provider', options: [offer, offer, { value: 'invalid\nid' }] },
        ],
      },
    ]
  }

  function send(message) {
    const line = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'
    process.stdout.write(line.slice(0, 12))
    process.stdout.write(line.slice(12))
  }

  function notify(text, sid = sessionId) {
    send({ method: 'session/update', params: {
      sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } })
  }

  function maybeFinishPrompt() {
    if (pendingPrompt === null || received.size !== 2) return
    const denied = received.get('permission')?.result?.outcome?.outcome === 'cancelled'
      && received.get('terminal')?.error?.code === -32601
    if (denied) notify('Reply from ' + model)
    send({ id: pendingPrompt, result: { stopReason: denied ? 'end_turn' : 'refusal' } })
    pendingPrompt = null
  }

  for await (const line of input) {
    const frame = JSON.parse(line)
    assertFixture(frame?.jsonrpc === '2.0')
    const reply = (result) => send({ id: frame.id, result })
    const fail = (code) => send({
      id: frame.id, error: { code, message: 'Private fixture diagnostic must not surface' },
    })
    switch (frame.method) {
      case 'initialize':
        assertFixture(frame.params.protocolVersion === 1)
        assertFixture(Object.keys(frame.params.clientCapabilities).length === 0)
        reply({ protocolVersion: 1 })
        break
      case 'session/new': {
        assertFixture(await realpath(frame.params.cwd) === await realpath(process.cwd()))
        assertFixture(frame.params.mcpServers.length === 0)
        if (scenario === 'signed-out') { fail(-32000); break }
        if (scenario === 'unknown-failure') { fail(-32603); break }
        const models = { currentModelId: model, availableModels: [
          { modelId: defaultId, name: 'Fixture Default' },
          { modelId, name: 'Fixture Model' },
        ] }
        if (legacy) reply({ sessionId, models, modes: { currentModeId: mode, availableModes: [unrestricted, approved] } })
        else reply({ sessionId, configOptions: config(), models })
        break
      }
      case 'session/set_config_option':
        if (frame.params.configId === 'session-mode') {
          assertFixture(frame.params.value === 'plan')
          if (scenario !== 'wrong-mode') mode = approved.id
        } else {
          assertFixture(mode === approved.id)
          assertFixture(frame.params.configId === 'model-picker')
          assertFixture(frame.params.value === modelId)
          if (scenario !== 'wrong-model') model = modelId
          if (scenario === 'model-resets-mode') mode = unrestricted.id
        }
        reply({ configOptions: config() })
        break
      case 'session/set_mode':
        assertFixture(legacy && frame.params.modeId === 'plan')
        mode = approved.id
        reply({})
        break
      case 'session/set_model':
        assertFixture(legacy && mode === approved.id && frame.params.modelId === modelId)
        if (scenario === 'legacy-reject') fail(-32601)
        else {
          model = modelId
          reply({})
        }
        break
      case 'session/prompt':
        assertFixture(mode === approved.id)
        assertFixture(frame.params.prompt[0].type === 'text')
        if (scenario === 'abort') {
          notify('Partial reply')
          break
        }
        pendingPrompt = frame.id
        notify('Wrong session', 'different-session')
        send({ id: 'permission', method: 'session/request_permission', params: { sessionId } })
        send({ id: 'terminal', method: 'terminal/create', params: { sessionId } })
        break
      case 'session/cancel':
        assertFixture(frame.params.sessionId === sessionId)
        break
      case undefined:
        received.set(frame.id, frame)
        maybeFinishPrompt()
        break
      default:
        fail(-32601)
    }
  }

  function assertFixture(condition) {
    if (!condition) throw new Error('Unexpected fixture RPC')
  }
}

const script = '(' + serveAcpFixture.toString() + ')()'

function cliFixture(t, scenario) {
  const state = { requests: [] }
  const spec = { name: fixtureName, args: fixtureArgv, ...modes }
  function spawnProcess(bin, args, options) {
    assert.equal(bin, 'fixture-cli')
    assert.deepEqual(args, fixtureArgv)
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore'])
    state.cwd = options.cwd
    state.child = spawn(process.execPath,
      ['--input-type=module', '--eval', script, '--', scenario, defaultId, modelId, sessionId], options)
    const write = state.child.stdin.write.bind(state.child.stdin)
    state.child.stdin.write = (chunk) => {
      state.requests.push(JSON.parse(chunk))
      return write(chunk)
    }
    return state.child
  }
  t.after(() => {
    if (state.child?.exitCode === null && state.child.signalCode === null) state.child.kill()
  })
  const adapter = new AcpCliAdapter({
    spec, listModels: async () => [{ id: modelId, name: 'Fixture Model' }],
    resolveCommand: () => ({ bin: 'fixture-cli' }), spawnProcess,
  })
  return { state, spec, adapter, launch: { bin: 'fixture-cli', spawnProcess } }
}

function options(model = modelId) {
  return { provider: 'fixture-cli', model, messages: [{ role: 'user', content: [{ type: 'text', text: 'Test message' }] }] }
}

async function collect(iteration) {
  const chunks = []
  for await (const chunk of iteration) chunks.push(chunk)
  return chunks
}

test('ACP discovery applies a reported safe mode and projects only account models from the semantic selector', async (t) => {
  const { state, spec, launch } = cliFixture(t, 'ready')
  assert.deepEqual(await probeAcpCliSession(launch, spec), {
    models: [
      { id: defaultId, name: 'Fixture Default' },
      { id: modelId, name: 'Fixture Model' },
    ],
    authState: 'signed-in',
  })
  assert.deepEqual(state.requests.map(({ method, params }) => ({ method, params })), [
    { method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } },
    { method: 'session/new', params: { cwd: state.cwd, mcpServers: [] } },
    { method: 'session/set_config_option', params: { sessionId, configId: 'session-mode', value: 'plan' } },
  ])
  assert.equal(state.child.exitCode, 0)
  await assert.rejects(stat(state.cwd), { code: 'ENOENT' })
})

test('ACP discovery distinguishes exact auth failure from unknown and never substitutes the legacy catalog for an empty selector', async (t) => {
  for (const [scenario, authState] of [
    ['signed-out', 'signed-out'],
    ['unknown-failure', 'unknown'],
    ['empty', 'unknown'],
    ['missing-safe-mode', 'unknown'],
    ['wrong-mode', 'unknown'],
  ]) {
    const { launch, spec, state } = cliFixture(t, scenario)
    assert.deepEqual(await probeAcpCliSession(launch, spec), { models: [], authState }, scenario)
    assert.equal(state.child.exitCode, 0, scenario)
    assert.equal(state.requests.some(({ method }) => method === 'session/prompt'), false, scenario)
  }
})

test('ACP composer verifies the exact selected model, declines permission, and emits only this session’s text', async (t) => {
  const { state, adapter } = cliFixture(t, 'ready')
  assert.deepEqual(await adapter.resolveModel('fixture-cli', modelId), {
    provider: 'fixture-cli', id: modelId, name: 'Fixture Model', inputModalities: ['text'],
  })
  assert.deepEqual(await collect(adapter.stream(options())), [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'Reply from ' + modelId },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'Reply from ' + modelId } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.deepEqual(state.requests.find(({ params }) => params?.configId === 'model-picker')?.params, {
    sessionId, configId: 'model-picker', value: modelId,
  })
  assert.deepEqual(state.requests.find(({ id }) => id === 'permission')?.result, { outcome: { outcome: 'cancelled' } })
  assert.equal(state.requests.find(({ id }) => id === 'terminal')?.error?.code, -32601)
})

test('ACP composer rejects empty, stale, or rejected model selection and a reverted required mode before sending a prompt', async (t) => {
  for (const [scenario, model, code] of [
    ['ready', '', 'UNKNOWN_MODEL'],
    ['ready', 'retired', 'UNKNOWN_MODEL'],
    ['wrong-model', modelId, 'INVALID_RESPONSE'],
    ['model-resets-mode', modelId, 'INVALID_RESPONSE'],
    ['missing-safe-mode', modelId, 'UNSUPPORTED_OPTION'],
    ['legacy-reject', modelId, 'INVALID_RESPONSE'],
    ['signed-out', modelId, 'ACCOUNT_SIGN_IN_REQUIRED'],
  ]) {
    const { adapter, state } = cliFixture(t, scenario)
    await assert.rejects(collect(adapter.stream(options(model))), (error) => (
      error?.code === code && !error.message.includes('Private fixture diagnostic')
    ), scenario)
    assert.equal(state.requests.some(({ method }) => method === 'session/prompt'), false, scenario)
  }
})

test('older ACP agents acknowledge mode and model writes using their dedicated methods', async (t) => {
  const { state, launch, spec } = cliFixture(t, 'legacy')
  assert.equal(await runAcpCliText(launch, spec, { prompt: 'Test message', model: modelId }), 'Reply from ' + modelId)
  assert.deepEqual(state.requests.find(({ method }) => method === 'session/set_mode')?.params, {
    sessionId, modeId: 'plan',
  })
  assert.deepEqual(state.requests.find(({ method }) => method === 'session/set_model')?.params, {
    sessionId, modelId,
  })
})

test('one-shot local ACP text can use the CLI default without changing the model selector', async (t) => {
  const { state, launch, spec } = cliFixture(t, 'ready')
  assert.equal(await runAcpCliText(launch, spec, { prompt: 'Test message' }), 'Reply from ' + defaultId)
  assert.equal(state.requests.some(({ params }) => params?.configId === 'model-picker'), false)
})

test('aborting or leaving ACP streaming cancels once, closes the child, and removes its private cwd', async (t) => {
  for (const close of ['signal', 'iterator']) {
    const { state, adapter } = cliFixture(t, 'abort')
    const controller = new AbortController()
    const stream = adapter.stream({ ...options(), signal: controller.signal })
    assert.equal((await stream.next()).value.type, 'block-start')
    assert.equal((await stream.next()).value.text, 'Partial reply')
    if (close === 'signal') {
      controller.abort()
      await assert.rejects(stream.next(), { code: 'ABORTED' })
    } else {
      await stream.return()
    }
    assert.deepEqual(state.requests.filter(({ method }) => method === 'session/cancel'), [
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } },
    ])
    assert.equal(state.child.exitCode, 0)
    await assert.rejects(stat(state.cwd), { code: 'ENOENT' })
  }
})

function catalogAdapter(listModels, now) {
  return new AcpCliAdapter({ spec: { name: fixtureName, args: fixtureArgv }, listModels, now })
}

test('ACP model enumeration reads the CLI catalog once for all sixteen DSH lookups', async () => {
  let reads = 0
  let catalog = Array.from({ length: 16 }, (_, index) => ({ id: 'model-' + index, name: 'Model ' + index }))
  const adapter = catalogAdapter(async () => {
    reads++
    return catalog
  })
  const provider = 'fixture-cli'
  // The DSH composer lists the provider before resolving each advertised model.
  const listed = await adapter.listModels(provider)
  assert.equal(listed.length, 16)
  assert.deepEqual(await Promise.all(listed.map(({ id }) => adapter.resolveModel(provider, id))), listed)
  assert.equal(reads, 1)

  const withdrawn = catalog[0].id
  catalog = catalog.slice(1)
  const refreshed = await adapter.listModels(provider)
  assert.equal(reads, 2)
  assert.equal(refreshed.some(({ id }) => id === withdrawn), false)
  await assert.rejects(adapter.resolveModel(provider, withdrawn), { code: 'UNKNOWN_MODEL' })
  assert.equal(reads, 3)
})

test('ACP model enumeration invalidates unconsumed models on empty or failed newer reads', async () => {
  const provider = 'fixture-cli'
  for (const result of ['empty', 'failure']) {
    const failure = new Error('Failed to read fixture catalog')
    let next = [{ id: modelId, name: 'Fixture Model' }]
    const adapter = catalogAdapter(async () => {
      if (next === failure) throw failure
      return next
    })
    assert.equal((await adapter.listModels(provider)).length, 1)
    if (result === 'failure') {
      next = failure
      await assert.rejects(adapter.listModels(provider), failure)
    } else {
      next = []
      assert.deepEqual(await adapter.listModels(provider), [])
    }
    next = []
    await assert.rejects(adapter.resolveModel(provider, modelId), { code: 'UNKNOWN_MODEL' })
  }
})

test('ACP model enumeration does not renew a snapshot with an older concurrent response', async () => {
  const provider = 'fixture-cli'
  const { promise, resolve } = Promise.withResolvers()
  let read = 0
  const adapter = catalogAdapter(async () => {
    read++
    return read === 1 ? promise : []
  })
  const older = adapter.listModels(provider)
  assert.deepEqual(await adapter.listModels(provider), [])
  resolve([{ id: modelId }])
  assert.equal((await older).length, 1)
  await assert.rejects(adapter.resolveModel(provider, modelId), { code: 'UNKNOWN_MODEL' })
  assert.equal(read, 3)
})

test('ACP model enumeration expires unconsumed entries and direct resolution always reads afresh', async () => {
  const provider = 'fixture-cli'
  let now = 0
  let reads = 0
  let catalog = [{ id: modelId }]
  const adapter = catalogAdapter(async () => {
    reads++
    return catalog
  }, () => now)
  for (let index = 0; index < 2; index++) {
    assert.equal((await adapter.resolveModel(provider, modelId)).id, modelId)
  }
  assert.equal(reads, 2)

  await adapter.listModels(provider)
  now += 60_000
  catalog = []
  await assert.rejects(adapter.resolveModel(provider, modelId), { code: 'UNKNOWN_MODEL' })
  assert.equal(reads, 4)
})

test('ACP streaming opens a new session and rejects a model withdrawn after enumeration', async (t) => {
  const { adapter, state } = cliFixture(t, 'empty')
  assert.equal((await adapter.listModels('fixture-cli'))[0].id, modelId)
  await assert.rejects(collect(adapter.stream(options())), { code: 'UNKNOWN_MODEL' })
  assert.equal(state.requests.some(({ method }) => method === 'session/new'), true)
  assert.equal(state.requests.some(({ method }) => method === 'session/prompt'), false)
})
