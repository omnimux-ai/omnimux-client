/**
 * Cross-layer compatibility gate against the real installed Next-channel
 * `@deepseek-ai/dsh-llm-pi-ai`, `@deepseek-ai/dsh-llm`, and
 * `@deepseek-ai/dsh-api-settings-controller` runtimes.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { AcpCliAdapter, probeAcpCliSession } from '../../plugins/plugins/omnimux/src/agents/acp-cli.js'
import { SUBSCRIPTION_PROVIDERS } from '../../plugins/plugins/omnimux/src/agents/cli-credential-import.js'
import { probeClaudeCliModels, probeKimiCliModels } from '../../plugins/plugins/omnimux/src/agents/cli-subscription-models.js'
import { registerAgentRoutes } from '../../plugins/plugins/omnimux/src/agents/http.js'
import { probeAgentModelsDetailed } from '../../plugins/plugins/omnimux/src/agents/local.js'
import { parseSettingsSection } from '../../plugins/plugins/omnimux/src/settings/schema.js'

const appRoot = resolve(import.meta.dirname, '..')
const nextDir = resolve(appRoot, 'dsh-desktop-next')
const installAnchor = join(nextDir, 'package.json')

function resolveInNext(specifier) {
  try {
    return createRequire(installAnchor).resolve(specifier)
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND' && String(error.message).includes(`'${specifier}'`)) return undefined
    throw error
  }
}

const cordisEntry = resolveInNext('@deepseek-ai/cordis')
const llmEntry = resolveInNext('@deepseek-ai/dsh-llm')
const piAiEntry = resolveInNext('@deepseek-ai/dsh-llm-pi-ai')
const settingsControllerEntry = resolveInNext('@deepseek-ai/dsh-api-settings-controller')

const skip = (!cordisEntry || !llmEntry || !piAiEntry || !settingsControllerEntry)
  && 'DSH Next runtime packages are not installed in app/dsh-desktop-next; run `cd app && corepack yarn install --immutable`'

async function startPiAiHarness(t, providers) {
  const [{ Context }, { LlmRuntime }, piAi, { ModelController }] = await Promise.all([
    import(pathToFileURL(cordisEntry).href),
    import(pathToFileURL(llmEntry).href),
    import(pathToFileURL(piAiEntry).href),
    import(pathToFileURL(settingsControllerEntry).href),
  ])

  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  await llmFiber
  const piAiFiber = ctx.plugin(piAi, { providers })
  await piAiFiber
  t.after(async () => {
    await piAiFiber.dispose()
    await llmFiber.dispose()
  })

  async function buildCatalog(defaultSelection) {
    return ModelController.prototype.catalog.call({
      ctx: {
        llm: ctx.llm,
        agentDefaultModel: {
          currentSelection: () => defaultSelection,
        },
      },
    })
  }

  return { ctx, piAi, buildCatalog }
}

const ACP_COMPAT_SCRIPT = `
import { createInterface } from 'node:readline'

const input = createInterface({ input: process.stdin })
const modeOpt = {
  id: 'session-mode',
  category: 'mode',
  type: 'select',
  currentValue: 'ask',
  options: [{ value: 'ask', name: 'Ask' }, { value: 'plan', name: 'Plan' }],
}

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n')
}

for await (const line of input) {
  const frame = JSON.parse(line)
  const reply = (result) => send({ id: frame.id, result })
  if (frame.method === 'initialize') {
    reply({ protocolVersion: 1 })
  } else if (frame.method === 'session/new') {
    const mode = process.argv[1]
    if (mode === 'antigravity') {
      reply({
        sessionId: 'compat-anti',
        models: {
          currentModelId: 'gemini-4-neon-medium',
          availableModels: [
            { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon' },
            { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon' },
            { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon' },
            { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon' },
            { modelId: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator' },
          ],
        },
        configOptions: [
          modeOpt,
          {
            id: 'model-picker',
            category: 'model',
            type: 'select',
            currentValue: 'gemini-4-neon',
            options: [
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              { value: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator' },
            ],
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
              { value: 'xhigh', name: 'Extra High' },
            ],
          },
        ],
      })
    } else {
      reply({
        sessionId: 'compat-grok',
        models: {
          currentModelId: 'grok-4.7',
          availableModels: [
            {
              modelId: 'grok-4.7',
              name: 'Grok 4.7',
              _meta: { reasoningEfforts: ['xhigh', 'high', 'medium', 'low'], reasoningEffort: 'high' },
            },
            {
              modelId: 'grok-plain',
              name: 'Grok Plain',
              _meta: { supportsReasoningEffort: false },
            },
          ],
        },
        configOptions: [
          { ...modeOpt, currentValue: 'plan', options: [{ value: 'plan', name: 'Plan' }] },
          {
            id: 'model-picker',
            category: 'model',
            type: 'select',
            currentValue: 'grok-4.7',
            options: [
              { value: 'grok-4.7', name: 'Grok 4.7' },
              { value: 'grok-plain', name: 'Grok Plain' },
            ],
          },
          {
            id: 'reasoning_effort',
            category: 'thought_level',
            type: 'select',
            currentValue: 'high',
            options: [
              { value: 'xhigh', name: 'Extra High' },
              { value: 'high', name: 'High' },
              { value: 'medium', name: 'Medium' },
              { value: 'low', name: 'Low' },
            ],
          },
        ],
      })
    }
  }
}
`

test('dsh-llm-pi-ai + dsh-api-settings-controller preserve reasoning.efforts for unseen Codex, Claude, and Kimi CLI models', { skip }, async (t) => {
  const codexModels = await probeAgentModelsDetailed('codex', {
    command: { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: '/fixture/codex-home' } },
    run: async (_bin, args) => {
      if (args[2] === '--bundled') return { stdout: JSON.stringify({ models: [{ slug: 'bundled-only', visibility: 'list' }] }) }
      return {
        stdout: JSON.stringify({
          models: [
            {
              slug: 'gpt-6.2-astra',
              display_name: 'GPT-6.2 Astra',
              visibility: 'list',
              context_window: 272000,
              input_modalities: ['text', 'image'],
              supported_reasoning_levels: [
                { effort: 'low' },
                { effort: 'medium' },
                { effort: 'high' },
                { effort: 'xhigh' },
                { effort: 'max' },
                { effort: 'ultra' },
              ],
            },
            {
              slug: 'gpt-6.3-astra',
              display_name: 'GPT-6.3 Astra',
              visibility: 'list',
              context_window: 400000,
              input_modalities: ['text', 'image'],
              supported_reasoning_levels: [
                { effort: 'none' },
                { effort: 'low' },
                { effort: 'medium' },
                { effort: 'high' },
                { effort: 'xhigh' },
                { effort: 'max' },
                { effort: 'ultra' },
              ],
            },
          ],
        }),
      }
    },
  })

  const claudeModels = await probeClaudeCliModels({ bin: 'claude', env: process.env }, () => {
    const child = new EventEmitter()
    const stdout = new PassThrough()
    const stdin = new PassThrough()
    child.stdin = stdin
    child.stdout = stdout
    child.exitCode = null
    child.signalCode = null
    child.kill = () => {
      if (child.exitCode !== null) return
      child.exitCode = 0
      stdout.end()
      child.emit('close', 0, null)
    }
    stdin.on('data', (chunk) => {
      const req = JSON.parse(String(chunk).trim())
      stdout.end(JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: req.request_id,
          response: {
            models: [
              {
                value: 'opus',
                resolvedModel: 'claude-opus-6-future',
                displayName: 'Claude Opus 6 Future',
                supportsEffort: true,
                supportedEffortLevels: ['low', 'medium', 'high', 'max'],
              },
              {
                value: 'haiku',
                resolvedModel: 'claude-haiku-4-5',
                displayName: 'Claude Haiku 4.5 No Effort',
                supportsEffort: false,
                supportedEffortLevels: ['low', 'high'],
              },
            ],
          },
        },
      }) + '\n')
      child.exitCode = 0
      child.emit('close', 0, null)
    })
    return child
  })

  const kimiModels = await probeKimiCliModels({ bin: 'kimi', env: process.env }, async () => ({
    stdout: JSON.stringify({
      providers: { 'managed:kimi-code': { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } } },
      models: {
        'kimi-code/k4-future': {
          provider: 'managed:kimi-code',
          model: 'k4-future',
          displayName: 'Kimi K4 Future',
          maxContextSize: 262144,
          capabilities: ['thinking', 'image_in'],
          supportEfforts: ['low', 'high', 'max'],
        },
        'kimi-code/kimi-plain-unseen': {
          provider: 'managed:kimi-code',
          model: 'kimi-plain-unseen',
          displayName: 'Kimi Plain Unseen',
        },
      },
    }),
  }))

  const { ctx, buildCatalog } = await startPiAiHarness(t, {
    'openai-codex': { ...SUBSCRIPTION_PROVIDERS.codex.profile, models: codexModels },
    anthropic: { ...SUBSCRIPTION_PROVIDERS.claude.profile, models: claudeModels },
    'kimi-coding': { ...SUBSCRIPTION_PROVIDERS.kimi.profile, models: kimiModels },
  })

  const catalog = await buildCatalog({ provider: 'openai-codex', model: 'gpt-6.3-astra' })
  assert.deepEqual(catalog.failures, [])

  const findModel = (providerId, modelId) => catalog.groups
    .find((group) => group.id === providerId)
    ?.models.find((entry) => entry.id === modelId)

  const gpt62 = findModel('openai-codex', 'gpt-6.2-astra')
  assert.deepEqual(gpt62?.reasoning?.efforts.map((effort) => effort.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal((await ctx.llm.resolveModelInfo('openai-codex', 'gpt-6.2-astra')).context.contextWindow, 272000)
  assert.deepEqual((await ctx.llm.resolveModelInfo('openai-codex', 'gpt-6.2-astra')).inputModalities, ['text', 'image'])

  const gpt63 = findModel('openai-codex', 'gpt-6.3-astra')
  assert.deepEqual(gpt63?.reasoning?.efforts.map((effort) => effort.id), ['off', 'low', 'medium', 'high', 'xhigh', 'max'])

  const claudeOpus = findModel('anthropic', 'claude-opus-6-future')
  assert.deepEqual(claudeOpus?.reasoning?.efforts.map((effort) => effort.id), ['low', 'medium', 'high', 'max'])
  assert.equal(findModel('anthropic', 'claude-haiku-4-5')?.reasoning, undefined)

  const k4Future = findModel('kimi-coding', 'k4-future')
  assert.deepEqual(k4Future?.reasoning?.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
  assert.deepEqual((await ctx.llm.resolveModelInfo('kimi-coding', 'k4-future')).inputModalities, ['text', 'image'])
  assert.equal(findModel('kimi-coding', 'kimi-plain-unseen')?.reasoning, undefined)

  const resolvedConfig = await ctx.llm.resolveCallConfig({
    provider: 'openai-codex',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'xhigh',
  })
  assert.equal(resolvedConfig.reasoningEffort, 'xhigh')

  await assert.rejects(
    ctx.llm.resolveCallConfig({
      provider: 'openai-codex',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'ultra',
    }),
    (error) => error?.code === 'UNSUPPORTED_REASONING_EFFORT',
  )
})

test('dsh-llm-pi-ai omits reasoning without reasoningEfforts and rejects un-sanitized ultra levels', { skip }, async (t) => {
  const { piAi, buildCatalog } = await startPiAiHarness(t, {
    'openai-codex': {
      ...SUBSCRIPTION_PROVIDERS.codex.profile,
      models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }],
    },
  })

  const bareCatalog = await buildCatalog({ provider: 'openai-codex', model: 'gpt-6.3-astra' })
  const bareModel = bareCatalog.groups.find((group) => group.id === 'openai-codex')?.models
    .find((entry) => entry.id === 'gpt-6.3-astra')
  assert.equal(bareModel?.reasoning, undefined)

  assert.throws(() => piAi.Config({
    providers: {
      'openai-codex': {
        ...SUBSCRIPTION_PROVIDERS.codex.profile,
        models: [{ id: 'gpt-6.3-astra', reasoningEfforts: { high: 'high', ultra: 'ultra' } }],
      },
    },
  }))
})

test('dsh-api-settings-controller ModelController catalog preserves ACP per-model reasoning efforts and enforces validation', { skip }, async (t) => {
  const { ctx, buildCatalog } = await startPiAiHarness(t, {})

  const makeAcp = (mode) => {
    const spec = { name: `Compat (${mode})`, args: ['acp'], safeModes: ['ask', 'plan'] }
    const spawnProcess = (_bin, _args, options) => spawn(
      process.execPath,
      ['--input-type=module', '--eval', ACP_COMPAT_SCRIPT, '--', mode],
      options,
    )
    return new AcpCliAdapter({
      spec,
      listModels: async () => (await probeAcpCliSession({
        bin: `fixture-${mode}`,
        env: process.env,
        spawnProcess,
      }, spec)).models,
      resolveCommand: () => ({ bin: `fixture-${mode}`, env: process.env }),
      spawnProcess,
    })
  }

  const disposeAnti = ctx.llm.registerAdapter(['antigravity-cli'], makeAcp('antigravity'))
  const disposeGrok = ctx.llm.registerAdapter(['grok-cli'], makeAcp('grok'))
  t.after(() => {
    disposeAnti()
    disposeGrok()
  })

  const catalog = await buildCatalog({ provider: 'antigravity-cli', model: 'gemini-4-neon' })
  assert.deepEqual(catalog.failures, [])

  const findModel = (providerId, modelId) => catalog.groups
    .find((group) => group.id === providerId)
    ?.models.find((entry) => entry.id === modelId)

  const neon = findModel('antigravity-cli', 'gemini-4-neon')
  assert.deepEqual(neon?.reasoning, {
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'Extra High' },
    ],
    defaultEffort: 'medium',
  })
  assert.equal(findModel('antigravity-cli', 'gemini-pro-orchestrator-neon')?.reasoning, undefined)

  const grok47 = findModel('grok-cli', 'grok-4.7')
  assert.deepEqual(grok47?.reasoning, {
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'Xhigh' },
    ],
    defaultEffort: 'high',
  })
  assert.equal(findModel('grok-cli', 'grok-plain')?.reasoning, undefined)

  const valid = await ctx.llm.resolveCallConfig({
    provider: 'grok-cli',
    model: 'grok-4.7',
    reasoningEffort: 'xhigh',
  })
  assert.equal(valid.reasoningEffort, 'xhigh')

  await assert.rejects(
    ctx.llm.resolveCallConfig({
      provider: 'antigravity-cli',
      model: 'gemini-pro-orchestrator-neon',
      reasoningEffort: 'high',
    }),
    (error) => error?.code === 'UNSUPPORTED_REASONING_EFFORT',
  )
})

test('GET /omnimux/agents?refresh=1 is idempotent even when real dsh-llm-pi-ai Config materializes defaults on descriptor.value', { skip }, async () => {
  const piAi = await import(pathToFileURL(piAiEntry).href)
  const grant = { kind: 'grant', payload: { accountId: 'acct-compat-refresh' } }
  const detailedModels = [
    {
      id: 'gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
    },
  ]

  let omnimuxRev = 1
  let piAiRev = 1
  let piAiWriteCount = 0
  const omnimuxState = parseSettingsSection({ cliCatalogSources: { codex: 'cli' } })
  const userProviders = {
    'openai-codex': {
      displayName: 'Codex',
      transport: 'sse',
      models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }],
    },
  }
  const materializedProviders = () => {
    const validated = piAi.Config({ providers: structuredClone(userProviders) })
    const resolved = typeof validated?.providers?.get === 'function' ? validated.providers.get() : validated.providers
    return JSON.parse(JSON.stringify(resolved))
  }

  assert.equal(Array.isArray(materializedProviders()['openai-codex'].models[0].input), true)

  const settings = {
    describe: () => [
      { ns: 'omnimux', revision: omnimuxRev, value: structuredClone(omnimuxState) },
      {
        ns: 'llm-pi-ai',
        revision: piAiRev,
        base: { providers: {} },
        user: { providers: structuredClone(userProviders) },
        value: { providers: materializedProviders() },
      },
    ],
    get: async (ns) => (ns === 'omnimux' ? structuredClone(omnimuxState) : { providers: materializedProviders() }),
    mutate: async (ns, ops, expectedRev) => {
      assert.equal(ns, 'llm-pi-ai')
      assert.equal(expectedRev, piAiRev)
      for (const op of ops) {
        if (op.op === 'set') userProviders[op.path[1]] = structuredClone(op.value)
        else if (op.op === 'unset') delete userProviders[op.path[1]]
      }
      piAiRev += 1
      piAiWriteCount += 1
    },
  }
  const credRecords = new Map([['llm-pi-ai/openai-codex', grant]])
  const credentials = {
    describeRecord: async (key) => ({ configured: credRecords.has(key) }),
    readRecord: async (key) => credRecords.get(key),
    modifyRecord: async (key, mutator) => {
      const next = await mutator(credRecords.get(key))
      if (next !== undefined) credRecords.set(key, next)
    },
    deleteRecord: async (key) => { credRecords.delete(key) },
  }
  const llm = {
    listProviders: () => [{ id: 'openai-codex', name: 'Codex' }],
    listModels: async () => structuredClone(userProviders['openai-codex']?.models ?? []),
  }
  const handlers = new Map()
  registerAgentRoutes(
    { register(route) { handlers.set(route.path, route.handler); return () => {} } },
    {
      settings,
      credentials,
      llm,
      agentDefaultModel: { currentSelection: () => undefined, saveSelection: async () => {} },
      authorization: { describe: () => ({ methods: [{ id: 'oauth' }] }), begin: async () => ({ status: 'authorized' }), cancel: () => {} },
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
      getConnection: () => ({ requestRejection: () => undefined }),
      async getComposerCatalog() {
        return { default: undefined, groups: [{ id: 'openai-codex', models: await llm.listModels('openai-codex') }] }
      },
      probe: async () => ({ installed: true, version: '0.118.0' }),
      probeModels: async () => detailedModels,
      scan: async () => [{
        id: 'codex',
        name: 'Codex CLI',
        installed: true,
        version: '0.118.0',
        bin: 'codex',
        binPath: '/usr/local/bin/codex',
        models: detailedModels.map((m) => m.id),
        modelEntries: detailedModels,
        modelsSource: 'live',
      }],
      readCliGrant: () => ({ ok: true, grant }),
    },
  )

  const fakeRes = () => ({ status: 0, text: '', writeHead(status) { this.status = status }, end(text) { this.text = text } })
  const makeGet = () => {
    const req = Readable.from([])
    req.method = 'GET'
    req.headers = {}
    req.url = '/omnimux/agents?refresh=1'
    return req
  }

  const first = fakeRes()
  await handlers.get('/omnimux/agents')(makeGet(), first)
  assert.equal(first.status, 200, first.text)
  assert.deepEqual(userProviders['openai-codex'].models, detailedModels)
  assert.equal(piAiWriteCount, 1)

  // Materialized descriptor.value still injects defaults (`input: []`, `compat`), yet refresh must not rewrite.
  assert.equal(Array.isArray(materializedProviders()['openai-codex'].models[0].input), true)
  const second = fakeRes()
  await handlers.get('/omnimux/agents')(makeGet(), second)
  assert.equal(second.status, 200, second.text)
  assert.equal(piAiWriteCount, 1)
})
