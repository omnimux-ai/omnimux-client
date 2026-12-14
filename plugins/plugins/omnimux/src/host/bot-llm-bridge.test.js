import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { createBotLlmBridge } from './bot-llm-bridge.js'
import { apply } from './apply.js'

const require = createRequire(import.meta.url)
const llmRequire = createRequire(require.resolve('@deepseek-ai/dsh-llm/package.json'))
const { Context } = llmRequire('@deepseek-ai/cordis')

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj)
    for (const val of Object.values(obj)) deepFreeze(val)
  }
  return obj
}

test('createBotLlmBridge does not touch ctx.llm eagerly during construction', () => {
  let getCalls = 0
  const bridge = createBotLlmBridge({
    get() {
      getCalls += 1
      return undefined
    },
  })
  assert.equal(getCalls, 0)
  assert.equal(typeof bridge.listSelectableModels, 'function')
  assert.equal(typeof bridge.resolveCallConfig, 'function')
  assert.equal(typeof bridge.completeAuxiliary, 'function')
  assert.equal(typeof bridge.registerLocalAgentAdapter, 'function')
  assert.equal(typeof bridge.registerZeroLlmInterceptor, 'function')
})

test('listSelectableModels merges live providers, resolveModelInfo, and catalog without leaking credentials', async () => {
  const resolveCalls = []
  const llm = {
    listProviders: () => [
      { id: 'deepseek', name: 'DeepSeek' },
      { id: 'local-claude-code', name: 'Claude Code' },
      { id: 'unconfigured', name: 'Unconfigured' },
    ],
    listModels: async (provider) => {
      if (provider === 'deepseek') {
        return [{ id: 'deepseek-chat', name: 'DeepSeek Chat', inputModalities: ['text', 'image'] }]
      }
      if (provider === 'local-claude-code') {
        return [{ id: 'sonnet', name: 'Claude Sonnet' }]
      }
      return [{ id: 'hidden-model', name: 'Hidden', needsKey: true }]
    },
    resolveModelInfo: async (provider, model) => {
      resolveCalls.push(`${provider}/${model}`)
      if (provider === 'deepseek') {
        return {
          context: { contextWindow: 128_000 },
          defaultMaxTokens: 8192,
          reasoning: {
            efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
            defaultEffort: 'low',
          },
        }
      }
      return {}
    },
  }
  const bridge = createBotLlmBridge(
    { get: (name) => (name === 'llm' ? llm : undefined) },
    {
      listCatalog: () => ({
        tools: [
          { id: 'deepseek:deepseek-chat', label: 'DeepSeek Chat (Gateway)' },
          { id: 'unconfigured:hidden-model', needsKey: true, missingKeyReason: 'API key missing', apiKey: 'secret-never-leak' },
        ],
      }),
    },
  )

  const selectable = await bridge.listSelectableModels()
  assert.equal(selectable.length, 2)
  assert.deepEqual(selectable[0], {
    ref: 'deepseek/deepseek-chat',
    id: 'deepseek-chat',
    provider: 'deepseek',
    providerName: 'DeepSeek',
    name: 'DeepSeek Chat',
    label: 'DeepSeek Chat (Gateway)',
    input: ['text', 'image'],
    supportsImage: true,
    isLocalCli: false,
    reasoning: {
      efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
      defaultEffort: 'low',
    },
    contextWindow: 128_000,
    defaultMaxTokens: 8192,
    selectable: true,
  })
  assert.equal(selectable[1].ref, 'local-claude-code/sonnet')
  assert.equal(selectable[1].isLocalCli, true)
  assert.equal(JSON.stringify(selectable).includes('secret-never-leak'), false)

  // Cached hit avoids repeating resolveModelInfo unless fresh: true
  const countBeforeCache = resolveCalls.length
  await bridge.listSelectableModels()
  assert.equal(resolveCalls.length, countBeforeCache)

  const all = await bridge.listSelectableModels({ fresh: true, includeUnavailable: true })
  assert.equal(all.length, 3)
  assert.equal(all[2].needsKey, true)
  assert.equal(all[2].selectable, false)
  assert.equal(all[2].missingKeyReason, 'API key missing')
  assert.equal(JSON.stringify(all).includes('secret-never-leak'), false)
})

test('completeAuxiliary assembles text chunks, skips reasoning, and retries transient errors', async () => {
  let attempts = 0
  const requests = []
  const llm = {
    providerRetryPolicy: () => ({
      mode: 'normal',
      maxRetries: 2,
      initialDelayMs: 1,
      maxDelayMs: 5,
      jitterRatio: 0,
      retryableCodes: ['TRANSPORT', 'TIMEOUT'],
    }),
    stream(options) {
      requests.push(options)
      attempts += 1
      return (async function* () {
        if (attempts === 1) {
          yield { type: 'text-delta', index: 0, text: 'partial garbage' }
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'socket reset' } } }
          return
        }
        if (attempts === 2) {
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: { code: 'PI_AI_ERROR', message: 'Provider stopped with: MALFORMED_FUNCTION_CALL' },
            },
          }
          return
        }
        yield { type: 'reasoning-delta', index: 0, text: 'internal thoughts' }
        yield { type: 'block-start', index: 1, blockType: 'text' }
        yield { type: 'text-delta', index: 1, text: 'Final summary' }
        yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Final summary' } }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const bridge = createBotLlmBridge({ get: (name) => (name === 'llm' ? llm : undefined) })
  const res = await bridge.completeAuxiliary({
    provider: 'deepseek',
    model: 'deepseek-chat',
    system: 'Summarize cleanly.',
    prompt: 'Hello',
    maxTokens: 128,
    reasoningEffort: 'low',
    cacheKey: 'aux:mem-1',
    purpose: 'memory-review',
    backoff: { initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 },
  })
  assert.equal(attempts, 3)
  assert.equal(res.text, 'Final summary')
  assert.deepEqual(res.usage, { inputTokens: 10, outputTokens: 5 })
  assert.equal(requests[0].sessionId, 'aux:mem-1')
  assert.equal(requests[0].reasoningEffort, 'low')

  // Non-retryable error throws immediately without retry
  const authLlm = {
    providerRetryPolicy: () => ({ mode: 'always', initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 }),
    stream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'bad key' } } }
      })()
    },
  }
  const authBridge = createBotLlmBridge({ get: (name) => (name === 'llm' ? authLlm : undefined) })
  await assert.rejects(
    authBridge.completeAuxiliary({ provider: 'deepseek', model: 'deepseek-chat', prompt: 'hi' }),
    (err) => err.code === 'AUTH',
  )
})

test('registerLocalAgentAdapter delegates lazily and returns disposer', () => {
  const registered = []
  const llm = {
    registerAdapter(providers, adapter) {
      registered.push({ providers, adapter })
      return () => { registered.push({ disposed: true }) }
    },
  }
  const bridge = createBotLlmBridge({ get: (name) => (name === 'llm' ? llm : undefined) })
  const dispose = bridge.registerLocalAgentAdapter(['local-claude-code'], { stream: () => {} })
  assert.equal(registered.length, 1)
  assert.deepEqual(registered[0].providers, ['local-claude-code'])
  dispose()
  assert.equal(registered[1].disposed, true)
})

test('registerZeroLlmInterceptor intercepts without mutating deep-frozen options', async () => {
  const listeners = new Set()
  const bridge = createBotLlmBridge({
    on(event, fn) {
      if (event === 'llm/stream') {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
      return () => {}
    },
  })

  const off = bridge.registerZeroLlmInterceptor(
    (options) => options.messages.some((m) => m.role === 'user' && m.content === 'HANDOFF_ACK'),
    'Noted. I have my handoff note and carry on from here.',
  )

  const frozenMatch = deepFreeze({
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'HANDOFF_ACK' }],
  })
  const [handler] = listeners
  let nextCalled = false
  const chunks = []
  for await (const chunk of handler(frozenMatch, () => { nextCalled = true; return (async function* () {})() })) {
    chunks.push(chunk)
  }
  assert.equal(nextCalled, false)
  assert.equal(chunks.find((c) => c.type === 'text-delta')?.text, 'Noted. I have my handoff note and carry on from here.')
  assert.equal(chunks.at(-1)?.type, 'finish')

  const frozenMiss = deepFreeze({
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'Normal message' }],
  })
  const fallbackChunks = []
  for await (const chunk of handler(frozenMiss, () => {
    nextCalled = true
    return (async function* () { yield { type: 'text-delta', index: 0, text: 'live' } })()
  })) {
    fallbackChunks.push(chunk)
  }
  assert.equal(nextCalled, true)
  assert.equal(fallbackChunks[0].text, 'live')

  off()
  assert.equal(listeners.size, 0)
})

test('apply mounts omnimuxBotLlmBridge via reflect.provide and forwards typed Bot hubEvents', async (t) => {
  const root = new Context()
  const subscribers = new Set()
  const registeredRoutes = []
  const receivedEvents = []

  const hostServices = root.plugin({
    name: 'test-host',
    apply(c) {
      c.provide('tools', { register: () => () => {} })
      c.provide('systemPrompt', { section: () => () => {}, context: () => () => {} })
      c.provide('agents', { list: () => [], get: () => undefined })
      c.provide('llm', { listProviders: () => [], listModels: async () => [] })
      c.provide('webServer', {
        register(route) {
          registeredRoutes.push(route)
          return () => {}
        },
        registerUpgrade() { return () => {} },
      })
      c.provide('omnimuxBots', {
        snapshot: () => ({ bots: [], ownedSessionIds: [], blockedSessionIds: [] }),
        subscribe(fn) {
          subscribers.add(fn)
          return () => subscribers.delete(fn)
        },
        run: async () => ({}),
      })
    },
  })
  await hostServices

  const hubFiber = root.plugin({
    name: 'omnimux-test',
    inject: ['tools', 'systemPrompt', 'agents', 'llm'],
    apply: (ctx) => apply(ctx, { official: { mount: false }, catalog: { remote: false }, apps: { remote: false } }),
  })
  await hubFiber

  t.after(async () => {
    await hubFiber.dispose()
    await hostServices.dispose()
  })

  const bridge = root.get('omnimuxBotLlmBridge')
  assert.ok(bridge, 'omnimuxBotLlmBridge must be registered on Cordis root')
  assert.equal(typeof bridge.completeAuxiliary, 'function')

  const hubEvents = root.get('hubEvents')
  const off = hubEvents.subscribe((ev) => receivedEvents.push(ev))
  t.after(off)

  for (const sub of subscribers) {
    sub({ type: 'room-event', payload: { roomId: 'r1', seq: 1 } })
    sub({ type: 'approval', payload: { approvalId: 'a1' } })
    sub({ revision: 2, bots: [] })
  }

  assert.deepEqual(receivedEvents.map(({ type, payload }) => ({ type, payload })), [
    { type: 'omnimux:bots-room-event', payload: { roomId: 'r1', seq: 1 } },
    { type: 'omnimux:bots-approval', payload: { approvalId: 'a1' } },
    { type: 'omnimux:bots-changed', payload: {} },
  ])
  assert.equal(registeredRoutes.some((r) => r.path === '/omnimux/bots' && r.kind === 'prefix'), true)
  assert.equal(registeredRoutes.some((r) => r.path === '/omnimux/bots' && r.kind === 'exact'), true)
})

test('late Bot registration refreshes connected clients after routes and subscription are ready', async t => {
  const root = new Context()
  const routes = new Set()
  let subscribed = false
  const host = root.plugin({
    name: 'early-host',
    apply(c) {
      c.provide('tools', { register: () => () => {} })
      c.provide('systemPrompt', { section: () => () => {}, context: () => () => {} })
      c.provide('agents', { list: () => [], get: () => undefined })
      c.provide('llm', { listProviders: () => [], listModels: async () => [] })
      c.provide('webServer', {
        register(route) {
          if (route.path === '/omnimux/bots') routes.add(route.kind)
          return () => { if (route.path === '/omnimux/bots') routes.delete(route.kind) }
        },
        registerUpgrade() { return () => {} },
      })
    },
  })
  await host
  const hub = root.plugin({
    name: 'test-hub',
    inject: ['tools', 'systemPrompt', 'agents', 'llm'],
    apply: ctx => apply(ctx, { official: { mount: false }, catalog: { remote: false }, apps: { remote: false } }),
  })
  await hub
  const seen = []
  const off = root.get('hubEvents').subscribe(event => {
    if (event.type === 'omnimux:bots-changed') seen.push({ routes: [...routes].sort(), subscribed, payload: event.payload })
  })
  t.after(async () => { off(); await hub.dispose(); await host.dispose() })
  const ready = { routes: ['exact', 'prefix'], subscribed: true, payload: {} }
  for (let i = 0; i < 2; i++) {
    assert.equal(routes.size, 0)
    assert.equal(subscribed, false)
    assert.equal(seen.length, i)
    const bots = root.plugin({
      name: 'restored-bots',
      apply(c) {
        c.provide('omnimuxBots', {
          subscribe() {
            subscribed = true
            return () => { subscribed = false }
          },
        })
      },
    })
    await bots
    try {
      assert.equal(seen.length, i + 1)
      assert.deepEqual(seen.at(-1), ready)
    } finally {
      await bots.dispose()
    }
  }
})

test('completeAuxiliary accumulates multi-block text responses without overwriting earlier blocks', async () => {
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'First. ' } }
        yield { type: 'block-start', index: 1, blockType: 'text' }
        yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Second block.' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const bridge = createBotLlmBridge({ get: (name) => (name === 'llm' ? llm : undefined) })
  const res = await bridge.completeAuxiliary({ provider: 'deepseek', model: 'deepseek-chat', prompt: 'hi' })
  assert.equal(res.text, 'First. Second block.')
  assert.equal(res.blocks.length, 2)

  // Also test multi-block with text-delta + block-end and unindexed chunks
  const llmDelta = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'Alpha ' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Alpha ' } }
        yield { type: 'text-delta', index: 1, text: 'Beta' }
        yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Beta' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const bridgeDelta = createBotLlmBridge({ get: (name) => (name === 'llm' ? llmDelta : undefined) })
  const resDelta = await bridgeDelta.completeAuxiliary({ provider: 'deepseek', model: 'deepseek-chat', prompt: 'hi' })
  assert.equal(resDelta.text, 'Alpha Beta')
})

test('apply forwards memory-changed to omnimux:bots-memory-changed hubEvent', async (t) => {
  const root = new Context()
  const subscribers = new Set()
  const receivedEvents = []

  const hostServices = root.plugin({
    name: 'test-host-memory-ev',
    apply(c) {
      c.provide('tools', { register: () => () => {} })
      c.provide('systemPrompt', { section: () => () => {}, context: () => () => {} })
      c.provide('agents', { list: () => [], get: () => undefined })
      c.provide('llm', { listProviders: () => [], listModels: async () => [] })
      c.provide('webServer', {
        register: () => () => {},
        registerUpgrade() { return () => {} },
      })
      c.provide('omnimuxBots', {
        snapshot: () => ({ bots: [], ownedSessionIds: [], blockedSessionIds: [] }),
        subscribe(fn) {
          subscribers.add(fn)
          return () => subscribers.delete(fn)
        },
        run: async () => ({}),
      })
    },
  })
  await hostServices

  const hubFiber = root.plugin({
    name: 'omnimux-test-memory-ev',
    inject: ['tools', 'systemPrompt', 'agents', 'llm'],
    apply: (ctx) => apply(ctx, { official: { mount: false }, catalog: { remote: false }, apps: { remote: false } }),
  })
  await hubFiber

  t.after(async () => {
    await hubFiber.dispose()
    await hostServices.dispose()
  })

  const hubEvents = root.get('hubEvents')
  const off = hubEvents.subscribe((ev) => receivedEvents.push(ev))
  t.after(off)

  for (const sub of subscribers) {
    sub({ type: 'memory-changed', payload: { botId: 'b1', scope: 'own' } })
  }

  assert.deepEqual(receivedEvents.map(({ type, payload }) => ({ type, payload })), [
    { type: 'omnimux:bots-memory-changed', payload: { botId: 'b1', scope: 'own' } },
  ])
})

test('completeAuxiliary normalizes prompt and string message content to ContentBlock arrays required by dsh-llm-pi-ai', async () => {
  const seenMessages = []
  const llm = {
    stream(options) {
      for (const msg of options.messages ?? []) {
        // Mirrors dsh-llm-pi-ai/src/context.ts assertSupportedHistory(messages)
        if (!Array.isArray(msg.content)) {
          throw new TypeError('content.some is not a function')
        }
        msg.content.some((block) => block.type === 'tool-addition')
        seenMessages.push(msg)
      }
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'OK' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const bridge = createBotLlmBridge({ get: (name) => (name === 'llm' ? llm : undefined) })
  const res1 = await bridge.completeAuxiliary({
    provider: 'byok-openai',
    model: 'gpt-6.1-sol',
    system: 'Summarize.',
    prompt: 'Hello prompt',
  })
  assert.equal(res1.text, 'OK')
  assert.deepEqual(seenMessages[0], { role: 'user', content: [{ type: 'text', text: 'Hello prompt' }] })

  const res2 = await bridge.completeAuxiliary({
    provider: 'byok-openai',
    model: 'gpt-6.1-sol',
    messages: [{ role: 'user', content: 'Hello string message' }],
  })
  assert.equal(res2.text, 'OK')
  assert.deepEqual(seenMessages[1], { role: 'user', content: [{ type: 'text', text: 'Hello string message' }] })
})

test('registerLocalAgentAdapter wraps plain objects in LlmAdapter and exposes notifyModelsUpdated + listRegisteredProviders', async (t) => {
  const events = []
  const registered = []
  const llm = {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'local-claude-code', name: 'Claude Code' }],
    registerAdapter(providers, adapter) {
      registered.push({ providers, adapter })
      return () => {}
    },
  }
  const bridge = createBotLlmBridge({
    get: (name) => (name === 'llm' ? llm : undefined),
    emit: (ev, arg) => events.push([ev, arg]),
  })
  bridge.registerLocalAgentAdapter(['local-claude-code'], {
    providerInfo: (id) => ({ id, name: 'Claude Code' }),
    stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })(),
  })
  const wrapped = registered[0].adapter
  assert.equal(typeof wrapped.providerInfo, 'function')
  assert.equal(typeof wrapped.providerRetryPolicy, 'function')
  assert.equal(typeof wrapped.imageRequestPricing, 'function')
  assert.equal(typeof wrapped.imageRequestTarget, 'function')
  assert.equal(typeof wrapped.listModels, 'function')
  assert.deepEqual(await wrapped.listModels('local-claude-code'), [])
  assert.equal(typeof wrapped.resolveModel, 'function')
  assert.equal(typeof wrapped.prepareCall, 'function')
  assert.equal(typeof wrapped.stream, 'function')
  const prep = await wrapped.prepareCall('local-claude-code', 'default')
  assert.equal(prep.model.provider, 'local-claude-code')
  assert.equal(typeof prep.stream, 'function')

  bridge.notifyModelsUpdated('local-claude-code')
  assert.deepEqual(events, [['llm/models-updated', 'local-claude-code']])
  assert.deepEqual(bridge.listRegisteredProviders().map((p) => p.id), ['deepseek', 'local-claude-code'])

  // Verify apply() forwards local-agents-changed AND skips local-* providers in toolModel catalog
  const root = new Context()
  const subscribers = new Set()
  const receivedEvents = []
  const hostServices = root.plugin({
    name: 'test-host-local-ev',
    apply(c) {
      c.provide('tools', { register: () => () => {} })
      c.provide('systemPrompt', { section: () => () => {}, context: () => () => {} })
      c.provide('agents', { list: () => [], get: () => undefined })
      c.provide('llm', {
        listProviders: () => [{ id: 'local-claude-code', name: 'Claude Code' }],
        listModels: async () => [{ id: 'sonnet', name: 'Sonnet' }],
      })
      c.provide('webServer', { register: () => () => {}, registerUpgrade: () => () => {} })
      c.provide('omnimuxBots', {
        snapshot: () => ({ bots: [], ownedSessionIds: [], blockedSessionIds: [] }),
        subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn) },
        run: async () => ({}),
      })
    },
  })
  await hostServices
  const hubFiber = root.plugin({
    name: 'omnimux-test-local-ev',
    inject: ['tools', 'systemPrompt', 'agents', 'llm'],
    apply: (ctx) => apply(ctx, { official: { mount: false }, catalog: { remote: false }, apps: { remote: false } }),
  })
  await hubFiber
  t.after(async () => {
    await hubFiber.dispose()
    await hostServices.dispose()
  })

  const hubEvents = root.get('hubEvents')
  const off = hubEvents.subscribe((ev) => receivedEvents.push(ev))
  t.after(off)
  for (const sub of subscribers) {
    sub({ type: 'local-agents-changed', payload: { route: 'local-claude-code' } })
  }
  assert.deepEqual(receivedEvents.map(({ type, payload }) => ({ type, payload })), [
    { type: 'omnimux:bots-local-agents-changed', payload: { route: 'local-claude-code' } },
  ])
  const modelCatalog = root.get('modelCatalog').list()
  assert.equal((modelCatalog.tools ?? []).some((item) => String(item.id).startsWith('local-')), false)
})

test('bridge + real DSH LlmRuntime lists and resolves registered local-* routes', async (t) => {
  const root = new Context()
  const llmFiber = root.plugin(LlmRuntime)
  await llmFiber
  t.after(async () => {
    await llmFiber.dispose()
  })

  const bridge = createBotLlmBridge(root)
  const dispose = bridge.registerLocalAgentAdapter(['local-codex-cli', 'local-claude-code'], {
    providerInfo: (id) => ({ id, name: id === 'local-codex-cli' ? 'Codex CLI' : 'Claude Code' }),
    isRouteInstalled: (provider) => provider === 'local-codex-cli',
    listModels: async (provider) => (
      provider === 'local-codex-cli'
        ? [{ provider, id: 'default', name: 'CLI default', localInstalled: true }]
        : [{ provider, id: 'sonnet', name: 'Sonnet', localInstalled: false }]
    ),
    resolveModel: async (provider, model) => ({
      provider,
      id: model,
      name: model === 'default' ? 'CLI default' : 'Sonnet',
      context: { contextWindow: 200_000 },
      reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
    }),
    stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })(),
  })
  t.after(dispose)

  const globalCodex = await root.llm.listModels('local-codex-cli')
  const globalClaude = await root.llm.listModels('local-claude-code')
  assert.deepEqual(globalCodex, [])
  assert.deepEqual(globalClaude, [])

  const selectable = await bridge.listSelectableModels({ fresh: true })
  assert.deepEqual(
    selectable.map((entry) => ({
      ref: entry.ref,
      isLocalCli: entry.isLocalCli,
      localInstalled: entry.localInstalled,
      selectable: entry.selectable,
    })),
    [
      { ref: 'local-codex-cli/default', isLocalCli: true, localInstalled: true, selectable: true },
    ],
  )
  const allEntries = await bridge.listSelectableModels({ fresh: true, includeUnavailable: true })
  assert.deepEqual(
    allEntries.map((entry) => ({
      ref: entry.ref,
      isLocalCli: entry.isLocalCli,
      localInstalled: entry.localInstalled,
      selectable: entry.selectable,
    })),
    [
      { ref: 'local-codex-cli/default', isLocalCli: true, localInstalled: true, selectable: true },
      { ref: 'local-claude-code/sonnet', isLocalCli: true, localInstalled: false, selectable: false },
    ],
  )
  const resolved = await bridge.resolveModelInfo('local-codex-cli', 'default')
  assert.equal(resolved.provider, 'local-codex-cli')
  assert.equal(resolved.id, 'default')
  const resolvedCall = await bridge.resolveCallConfig({ provider: 'local-codex-cli', model: 'default' })
  assert.equal(resolvedCall.provider, 'local-codex-cli')
  assert.equal(resolvedCall.model, 'default')
  assert.equal(resolvedCall.reasoningEffort, 'high')
  await assert.rejects(
    () => bridge.resolveCallConfig({ provider: 'local-codex-cli', model: 'default', reasoningEffort: 'unsupported' }),
    { code: 'UNSUPPORTED_REASONING_EFFORT' },
  )
  const prepared = await root.llm.prepareCall({ provider: 'local-codex-cli', model: 'default' })
  assert.equal(prepared.config.provider, 'local-codex-cli')
})

test('global LLM catalog hides registered local-* CLI routes while keeping cloud routes and Bots selection intact', async (t) => {
  const root = new Context()
  const llmFiber = root.plugin(LlmRuntime)
  await llmFiber
  t.after(async () => {
    await llmFiber.dispose()
  })

  class CloudAdapter extends LlmAdapter {
    providerInfo() { return { id: 'omnimux', name: 'OmniMux Cloud' } }
    listModels() { return Promise.resolve([{ provider: 'omnimux', id: 'seed-evolving', name: 'Seed Evolving' }]) }
    resolveModel() { return Promise.resolve({ provider: 'omnimux', id: 'seed-evolving', name: 'Seed Evolving' }) }
    stream() { return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })() }
  }
  const cloudDispose = root.llm.registerAdapter(['omnimux'], new CloudAdapter())
  t.after(cloudDispose)

  const bridge = createBotLlmBridge(root)
  const localRoutes = ['local-opencode', 'local-cline', 'local-grok-cli', 'local-kimi-cli']
  const localDispose = bridge.registerLocalAgentAdapter(localRoutes, {
    providerInfo: (id) => ({ id, name: id }),
    isRouteInstalled: (id) => id === 'local-grok-cli',
    listModels: async (id) => [{ provider: id, id: 'default', name: 'CLI default', localInstalled: id === 'local-grok-cli' }],
    resolveModel: async (id, model) => ({ provider: id, id: model, name: 'CLI default' }),
    stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })(),
  })
  t.after(localDispose)

  // Global DSH catalog (buildModelCatalog) lists providers whose llm.listModels() is non-empty.
  const globalVisible = []
  for (const p of root.llm.listProviders()) {
    const models = await root.llm.listModels(p.id)
    if (models.length > 0) globalVisible.push(p.id)
  }
  assert.deepEqual(globalVisible, ['omnimux'])

  const botSelectable = await bridge.listSelectableModels({ fresh: true })
  assert.deepEqual(
    botSelectable.map((entry) => entry.ref),
    ['omnimux/seed-evolving', 'local-grok-cli/default'],
  )
})
