import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { AcpCliAdapter, probeAcpCliSession } from './acp-cli.js'
import { probeClaudeCliModels, probeKimiCliModels } from './cli-subscription-models.js'
import { registerAgentRoutes } from './http.js'
import { activateSubscriptionRoute } from './llm-route-sync.js'
import { probeAgentModelsDetailed } from './local.js'
import { parseSettingsSection } from '../settings/schema.js'

const require = createRequire(import.meta.url)
const llmRequire = createRequire(require.resolve('@deepseek-ai/dsh-llm/package.json'))
const { Context } = llmRequire('@deepseek-ai/cordis')

function fakeRes() {
  return {
    status: 0,
    text: '',
    writeHead(status) { this.status = status },
    end(text) { this.text = text },
    body() { return JSON.parse(this.text) },
  }
}

function fakeReq(method, body, headers = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.headers = headers
  return stream
}

function withUrl(req, url) {
  req.url = url
  return req
}

function createFusionHarness({ initialSettings = {}, initialPiAi = {}, initialCreds = [] } = {}) {
  let omnimuxValue = parseSettingsSection(initialSettings)
  let omnimuxRev = 1
  let piAiRev = 1
  let piAiWriteCount = 0
  const piAiMap = new Map(Object.entries(structuredClone(initialPiAi)))
  const credRecords = new Map(initialCreds)
  const defaultSelections = []
  const snapshotPiAi = () => Object.fromEntries(Array.from(piAiMap.entries(), ([k, v]) => [k, structuredClone(v)]))
  const materializePiAi = () => Object.fromEntries(
    Array.from(piAiMap.entries(), ([k, v]) => [k, {
      ...structuredClone(v),
      ...(Array.isArray(v?.models)
        ? {
            models: v.models.map((m) => ({
              ...structuredClone(m),
              input: m.input ?? [],
              compat: m.compat ?? { chatTemplateKwargs: {}, chatTemplateArgs: {} },
            })),
          }
        : {}),
    }]),
  )

  const settings = {
    get omnimuxValue() { return structuredClone(omnimuxValue) },
    get piAiUser() { return snapshotPiAi() },
    get piAiWriteCount() { return piAiWriteCount },
    get: async (ns) => (ns === 'omnimux' ? structuredClone(omnimuxValue) : { providers: snapshotPiAi() }),
    describe: () => [
      { ns: 'omnimux', revision: omnimuxRev, value: structuredClone(omnimuxValue) },
      {
        ns: 'llm-pi-ai',
        revision: piAiRev,
        base: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' } } },
        user: { providers: snapshotPiAi() },
        value: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' }, ...materializePiAi() } },
      },
    ],
    update: async (ns, patch, expectedRev) => {
      if (ns === 'omnimux') {
        assert.equal(expectedRev, omnimuxRev)
        omnimuxValue = parseSettingsSection(Object.assign({}, omnimuxValue, patch))
        omnimuxRev += 1
        return
      }
      assert.equal(ns, 'llm-pi-ai')
      assert.equal(expectedRev, piAiRev)
      for (const [k, v] of Object.entries(patch.providers || {})) {
        piAiMap.set(k, structuredClone(v))
      }
      piAiRev += 1
      piAiWriteCount += 1
    },
    mutate: async (ns, ops, expectedRev) => {
      if (ns === 'omnimux') {
        assert.equal(expectedRev, omnimuxRev)
        const state = settings.describe().find((row) => row.ns === 'omnimux').value
        const next = { ...state }
        for (const op of ops) {
          if (op.path.length === 1 && op.op === 'set') next[op.path[0]] = structuredClone(op.value)
        }
        omnimuxValue = parseSettingsSection(next)
        omnimuxRev += 1
        return
      }
      assert.equal(ns, 'llm-pi-ai')
      assert.equal(expectedRev, piAiRev)
      for (const op of ops) {
        const [, key] = op.path
        if (op.op === 'set') piAiMap.set(key, structuredClone(op.value))
        else if (op.op === 'unset') piAiMap.delete(key)
      }
      piAiRev += 1
      piAiWriteCount += 1
    },
  }
  const credentials = {
    records: credRecords,
    describeRecord: async (key) => ({ configured: credRecords.has(key) }),
    readRecord: async (key) => credRecords.get(key),
    modifyRecord: async (key, mutator) => {
      const next = await mutator(credRecords.get(key))
      if (next !== undefined) credRecords.set(key, next)
    },
    deleteRecord: async (key) => { credRecords.delete(key) },
  }
  const llm = {
    listProviders: () => Array.from(piAiMap.keys(), (id) => ({ id, name: id })),
    listModels: async (providerId) => structuredClone(piAiMap.get(providerId)?.models || []),
  }
  const agentDefaultModel = {
    selections: defaultSelections,
    currentSelection: () => defaultSelections.at(-1),
    saveSelection: async (sel) => { defaultSelections.push(sel) },
  }
  return {
    settings,
    credentials,
    llm,
    agentDefaultModel,
    authorization: {
      describe: () => ({ methods: [{ id: 'oauth' }] }),
      begin: async () => ({ status: 'authorized' }),
      cancel: () => {},
    },
  }
}

async function createCodexFixtureHome(t, accountId = 'acct-fixture') {
  const rawDir = await mkdtemp(join(tmpdir(), 'omnimux-codex-home-'))
  t.after(() => rm(rawDir, { recursive: true, force: true }))
  const dir = await realpath(rawDir)
  const payload = Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  })).toString('base64url')
  const jwt = `e30.${payload}.sig`
  await writeFile(join(dir, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      access_token: jwt,
      refresh_token: 'synthetic-codex-refresh-token',
      account_id: accountId,
      id_token: jwt,
    },
  }), 'utf8')
  return dir
}

const ACP_FIXTURE_SCRIPT = `
import { createInterface } from 'node:readline'

const [scenario, sessionId] = process.argv.slice(1)
const input = createInterface({ input: process.stdin })

function configOptionsFor(currentMode, currentModel, currentThought) {
  if (scenario.startsWith('antigravity')) {
    const modeOpt = {
      id: 'session-mode',
      category: 'mode',
      type: 'select',
      currentValue: currentMode,
      options: [{ value: 'ask', name: 'Ask' }, { value: 'plan', name: 'Plan' }],
    }
    const modelOpt = {
      id: 'model-picker',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        { value: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator' },
      ],
    }
    if (currentModel === 'gemini-pro-orchestrator-neon') {
      return [modeOpt, modelOpt]
    }
    const thoughtOptions = currentModel === 'gemini-4-carbon'
      ? [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }]
      : [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra High' }]
    return [
      modeOpt,
      modelOpt,
      { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: currentThought, options: thoughtOptions },
    ]
  }
  if (scenario.startsWith('grok-meta')) {
    const modeOpt = {
      id: 'session-mode',
      category: 'mode',
      type: 'select',
      currentValue: currentMode,
      options: [{ value: 'plan', name: 'Plan' }],
    }
    const modelOpt = {
      id: 'model-picker',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
      options: [
        { value: 'grok-4.7', name: 'Grok 4.7' },
        { value: 'grok-4.5', name: 'Grok 4.5' },
        { value: 'grok-plain', name: 'Grok Plain' },
      ],
    }
    if (currentModel === 'grok-plain' && scenario !== 'grok-meta-sticky') return [modeOpt, modelOpt]
    const effortOptions = currentModel === 'grok-4.5'
      ? [{ value: 'high', name: 'High' }, { value: 'medium', name: 'Medium' }, { value: 'low', name: 'Low' }]
      : [{ value: 'xhigh', name: 'Extra High' }, { value: 'high', name: 'High' }, { value: 'medium', name: 'Medium' }, { value: 'low', name: 'Low' }]
    return [
      modeOpt,
      modelOpt,
      { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: currentThought, options: effortOptions },
    ]
  }
  return [
    {
      id: 'session-mode',
      category: 'mode',
      type: 'select',
      currentValue: currentMode,
      options: [{ value: 'plan', name: 'Plan' }],
    },
    {
      id: 'model-picker',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
      options: [{ value: 'generic-alpha', name: 'Generic Alpha' }],
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: currentThought,
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    },
  ]
}

function initialModels() {
  if (scenario.startsWith('antigravity')) {
    return {
      currentModelId: 'gemini-4-neon-medium',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon' },
        { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon' },
        { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon' },
        { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon' },
        { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon' },
        { modelId: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator' },
      ],
    }
  }
  if (scenario.startsWith('grok-meta')) {
    return {
      currentModelId: 'grok-4.7',
      availableModels: [
        {
          modelId: 'grok-4.7',
          name: 'Grok 4.7',
          _meta: { reasoningEfforts: ['xhigh', 'high', 'medium', 'low'], reasoningEffort: 'high' },
        },
        {
          modelId: 'grok-4.5',
          name: 'Grok 4.5',
          _meta: {
            reasoningEfforts: [
              { value: 'high', label: 'High' },
              { value: 'medium', label: 'Medium' },
              { value: 'low', label: 'Low', default: true },
            ],
          },
        },
        {
          modelId: 'grok-plain',
          name: 'Grok Plain',
          _meta: { supportsReasoningEffort: false },
        },
      ],
    }
  }
  return undefined
}

let currentMode = scenario.startsWith('antigravity') ? 'ask' : 'plan'
let currentModel = scenario.startsWith('antigravity')
  ? 'gemini-4-neon'
  : (scenario.startsWith('grok-meta') ? 'grok-4.7' : 'generic-alpha')
let currentThought = scenario.startsWith('grok-meta') ? 'high' : (scenario === 'generic-thought' ? 'low' : 'medium')

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
}

for await (const line of input) {
  const frame = JSON.parse(line)
  const reply = (result) => send({ id: frame.id, result })
  if (frame.method === 'initialize') {
    reply({ protocolVersion: 1 })
  } else if (frame.method === 'session/new') {
    const models = initialModels()
    reply({
      sessionId,
      ...(models ? { models } : {}),
      configOptions: configOptionsFor(currentMode, currentModel, currentThought),
    })
  } else if (frame.method === 'session/set_config_option') {
    const { configId, value } = frame.params
    if (configId === 'session-mode') {
      currentMode = value
    } else if (configId === 'model-picker') {
      currentModel = value
    } else if (configId === 'thought_level' || configId === 'reasoning_effort') {
      currentThought = value
      if (scenario === 'antigravity-revert-mode') {
        currentMode = 'unsafe-agent'
      }
    }
    reply({ configOptions: configOptionsFor(currentMode, currentModel, currentThought) })
  } else if (frame.method === 'session/prompt') {
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'model=' + currentModel + ' effort=' + currentThought },
        },
      },
    })
    reply({ stopReason: 'end_turn' })
  }
}
`

function acpFixture(t, scenario, specOverrides = {}) {
  const state = { requests: [] }
  const spec = {
    name: `Fixture (${scenario})`,
    args: ['acp', '--fixture'],
    safeModes: ['ask', 'plan'],
    ...specOverrides,
  }
  function spawnProcess(bin, args, options) {
    assert.equal(bin, 'fixture-acp-cli')
    assert.deepEqual(args, spec.args)
    const child = spawn(process.execPath, ['--input-type=module', '--eval', ACP_FIXTURE_SCRIPT, '--', scenario, 'acp-sess-1'], options)
    state.child = child
    const write = child.stdin.write.bind(child.stdin)
    child.stdin.write = (chunk) => {
      for (const raw of String(chunk).split('\n')) {
        if (raw.trim()) state.requests.push(JSON.parse(raw))
      }
      return write(chunk)
    }
    return child
  }
  t.after(() => {
    if (state.child?.exitCode === null && state.child.signalCode === null) state.child.kill()
  })
  const adapter = new AcpCliAdapter({
    spec,
    listModels: async () => (await probeAcpCliSession({
      bin: 'fixture-acp-cli',
      env: process.env,
      spawnProcess,
    }, spec)).models,
    resolveCommand: () => ({ bin: 'fixture-acp-cli', env: process.env }),
    spawnProcess,
  })
  return { state, spec, adapter }
}

async function mountLlmRuntime(t) {
  const root = new Context()
  const fiber = root.plugin(LlmRuntime)
  await fiber
  t.after(async () => {
    await fiber.dispose()
  })
  return root
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('CLI & ACP reasoning effort contract gates', () => {
  it('preserves normalized Codex reasoningEfforts, contextWindow, and input modalities from debug models', async () => {
    const models = await probeAgentModelsDetailed('codex', {
      command: { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: '/fixture/codex-home' } },
      run: async (_bin, args) => {
        if (args[2] === '--bundled') {
          return { stdout: JSON.stringify({ models: [{ slug: 'bundled-only', visibility: 'list' }] }) }
        }
        return {
          stdout: JSON.stringify({
            models: [
              {
                slug: 'gpt-6.2-sol',
                display_name: 'GPT-6.2 Sol',
                visibility: 'list',
                context_window: 272000,
                input_modalities: ['text', 'image', 'audio'],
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
                input_modalities: ['image', 'text'],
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
              {
                slug: 'gpt-no-thinking',
                display_name: 'No Thinking',
                visibility: 'list',
                supported_reasoning_levels: [{ effort: 'none' }, { effort: 'ultra' }],
              },
            ],
          }),
        }
      },
    })

    assert.deepEqual(models, [
      {
        id: 'gpt-6.2-sol',
        name: 'GPT-6.2 Sol',
        contextWindow: 272000,
        input: ['text', 'image'],
        reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      {
        id: 'gpt-6.3-astra',
        name: 'GPT-6.3 Astra',
        contextWindow: 400000,
        input: ['text', 'image'],
        reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      {
        id: 'gpt-no-thinking',
        name: 'No Thinking',
        reasoningEfforts: false,
      },
    ])
  })

  it('preserves normalized Codex reasoningEfforts from fetchCodexAccountModels fallback', async (t) => {
    const codexHome = await createCodexFixtureHome(t, 'acct-fallback')
    let fetchedUrl = ''
    const bundledStdout = JSON.stringify({ models: [{ slug: 'bundled-only', visibility: 'list' }] })
    const models = await probeAgentModelsDetailed('codex', {
      command: { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: codexHome } },
      cliVersion: '0.118.0',
      run: async () => ({ stdout: bundledStdout }),
      fetchImpl: async (url) => {
        fetchedUrl = String(url)
        return new Response(JSON.stringify({
          models: [
            {
              slug: 'gpt-6.3-astra',
              display_name: 'GPT-6.3 Astra',
              visibility: 'list',
              context_window: 272000,
              input_modalities: ['text', 'image'],
              supported_reasoning_levels: [
                { effort: 'none' },
                { effort: 'low' },
                { effort: 'high' },
                { effort: 'ultra' },
              ],
            },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })

    assert.match(fetchedUrl, /client_version=0\.118\.0/)
    assert.deepEqual(models, [
      {
        id: 'gpt-6.3-astra',
        name: 'GPT-6.3 Astra',
        contextWindow: 272000,
        input: ['text', 'image'],
        reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
      },
    ])
  })

  it('preserves Claude supportedEffortLevels and omits efforts when supportsEffort is false', async () => {
    const models = await probeClaudeCliModels({ bin: 'claude', env: process.env }, () => {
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
                  displayName: 'Opus 6',
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'medium', 'high', 'max', 'ultra'],
                },
                {
                  value: 'haiku',
                  resolvedModel: 'claude-haiku-fixed',
                  displayName: 'Haiku Fixed',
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

    assert.deepEqual(models, [
      {
        id: 'claude-opus-6-future',
        name: 'Opus 6',
        reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
      },
      {
        id: 'claude-haiku-fixed',
        name: 'Haiku Fixed',
        reasoningEfforts: false,
      },
    ])
  })

  it('preserves Kimi supportEfforts, maxContextSize, and image_in modality', async () => {
    const models = await probeKimiCliModels({ bin: 'kimi', env: process.env }, async () => ({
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
          'kimi-code/plain': {
            provider: 'managed:kimi-code',
            model: 'kimi-for-coding',
            maxContextSize: 131072,
            capabilities: [],
          },
        },
      }),
    }))

    assert.deepEqual(models, [
      {
        id: 'k4-future',
        name: 'Kimi K4 Future',
        contextWindow: 262144,
        input: ['text', 'image'],
        reasoningEfforts: { low: 'low', high: 'high', max: 'max' },
      },
      {
        id: 'kimi-for-coding',
        contextWindow: 131072,
      },
    ])
  })

  it('writes reasoningEfforts via activateSubscriptionRoute and upgrades stale routes cleanly on refresh', async () => {
    const grant = { kind: 'grant', payload: { accountId: 'acct-upgrade' } }
    const detailedModels = [
      {
        id: 'gpt-6.2-sol',
        name: 'GPT-6.2 Sol',
        contextWindow: 272000,
        input: ['text', 'image'],
        reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
    ]

    const syncHarness = createFusionHarness({ initialCreds: [['llm-pi-ai/openai-codex', grant]] })
    const activated = await activateSubscriptionRoute({
      ...syncHarness,
      agentId: 'codex',
      cliModels: detailedModels,
      cliGrant: grant,
      previousGrant: grant,
    })
    assert.equal(activated.ok, true)
    assert.deepEqual(syncHarness.settings.piAiUser['openai-codex'].models, detailedModels)

    const upgradeHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli' } },
      initialPiAi: {
        'openai-codex': {
          displayName: 'Codex',
          transport: 'sse',
          models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }],
        },
      },
      initialCreds: [['llm-pi-ai/openai-codex', grant]],
    })
    const handlers = new Map()
    registerAgentRoutes(
      { register(route) { handlers.set(route.path, route.handler); return () => {} } },
      {
        ...upgradeHarness,
        authProbe: async () => ({ state: 'signed-in', method: 'command' }),
        getConnection: () => ({ requestRejection: () => undefined }),
        async getComposerCatalog() {
          const ids = upgradeHarness.llm.listProviders().map((provider) => provider.id)
          return {
            default: upgradeHarness.agentDefaultModel.currentSelection(),
            groups: await Promise.all(ids.map(async (id) => ({ id, models: await upgradeHarness.llm.listModels(id) }))),
          }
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

    const firstRes = fakeRes()
    await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), firstRes)
    assert.equal(firstRes.status, 200, firstRes.text)
    assert.deepEqual(upgradeHarness.settings.piAiUser['openai-codex'].models, detailedModels)
    assert.equal(upgradeHarness.settings.piAiWriteCount, 1)

    const secondRes = fakeRes()
    await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), secondRes)
    assert.equal(secondRes.status, 200, secondRes.text)
    assert.equal(upgradeHarness.settings.piAiWriteCount, 1)
  })

  it('exposes per-model ACP reasoning across Antigravity splits, Grok _meta, and generic thought_level via LlmRuntime', async (t) => {
    const root = await mountLlmRuntime(t)
    const antigravity = acpFixture(t, 'antigravity')
    const grok = acpFixture(t, 'grok-meta')
    const generic = acpFixture(t, 'generic-thought')

    const disposeA = root.llm.registerAdapter(['antigravity-cli'], antigravity.adapter)
    const disposeG = root.llm.registerAdapter(['grok-cli'], grok.adapter)
    const disposeT = root.llm.registerAdapter(['generic-cli'], generic.adapter)
    t.after(() => {
      disposeA()
      disposeG()
      disposeT()
    })

    const antiListed = await root.llm.listModels('antigravity-cli')
    assert.deepEqual(antiListed.map((m) => m.id), [
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-pro-orchestrator-neon',
    ])
    const neonInfo = await root.llm.resolveModelInfo('antigravity-cli', 'gemini-4-neon')
    assert.deepEqual(neonInfo.reasoning, {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
        { id: 'xhigh', name: 'Extra High' },
      ],
      defaultEffort: 'medium',
    })
    const carbonInfo = await root.llm.resolveModelInfo('antigravity-cli', 'gemini-4-carbon')
    assert.deepEqual(carbonInfo.reasoning, {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'medium',
    })
    const orchestratorInfo = await root.llm.resolveModelInfo('antigravity-cli', 'gemini-pro-orchestrator-neon')
    assert.equal(orchestratorInfo.reasoning, undefined)

    await root.llm.listModels('grok-cli')
    const grok47 = await root.llm.resolveModelInfo('grok-cli', 'grok-4.7')
    assert.deepEqual(grok47.reasoning, {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
        { id: 'xhigh', name: 'Xhigh' },
      ],
      defaultEffort: 'high',
    })
    const grok45 = await root.llm.resolveModelInfo('grok-cli', 'grok-4.5')
    assert.deepEqual(grok45.reasoning, {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'medium', name: 'Medium' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'low',
    })
    const grokPlain = await root.llm.resolveModelInfo('grok-cli', 'grok-plain')
    assert.equal(grokPlain.reasoning, undefined)

    await root.llm.listModels('generic-cli')
    const genericInfo = await root.llm.resolveModelInfo('generic-cli', 'generic-alpha')
    assert.deepEqual(genericInfo.reasoning, {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'low',
    })

    const resolvedConfig = await root.llm.resolveCallConfig({
      provider: 'antigravity-cli',
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
    })
    assert.equal(resolvedConfig.reasoningEffort, 'xhigh')

    await assert.rejects(
      root.llm.resolveCallConfig({
        provider: 'antigravity-cli',
        model: 'gemini-4-neon',
        reasoningEffort: 'max',
      }),
      (err) => err?.code === 'UNSUPPORTED_REASONING_EFFORT',
    )
  })

  it('orders ACP model selection before reasoningEffort, guards safeModes, and rejects unsupported efforts before prompt', async (t) => {
    const valid = acpFixture(t, 'antigravity')
    const chunks = await collect(valid.adapter.stream({
      provider: 'antigravity-cli',
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Explain' }] }],
    }))
    assert.equal(chunks.at(-1)?.reason?.kind, 'stop')
    assert.ok(chunks.some((c) => c.type === 'text-delta' && c.text === 'model=gemini-4-neon effort=xhigh'))
    const configWrites = valid.state.requests
      .filter((req) => req.method === 'session/set_config_option')
      .map((req) => [req.params.configId, req.params.value])
    assert.deepEqual(configWrites, [
      ['model-picker', 'gemini-4-neon'],
      ['thought_level', 'xhigh'],
    ])

    const orchestrator = acpFixture(t, 'antigravity')
    await assert.rejects(
      collect(orchestrator.adapter.stream({
        provider: 'antigravity-cli',
        model: 'gemini-pro-orchestrator-neon',
        reasoningEffort: 'high',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      })),
      (err) => err?.code === 'UNSUPPORTED_REASONING_EFFORT',
    )
    assert.equal(orchestrator.state.requests.some((req) => req.method === 'session/prompt'), false)

    const reverted = acpFixture(t, 'antigravity-revert-mode')
    await assert.rejects(
      collect(reverted.adapter.stream({
        provider: 'antigravity-cli',
        model: 'gemini-4-neon',
        reasoningEffort: 'xhigh',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      })),
      (err) => err?.code === 'INVALID_RESPONSE',
    )
    assert.equal(reverted.state.requests.some((req) => req.method === 'session/prompt'), false)

    const grokSticky = acpFixture(t, 'grok-meta-sticky', { safeModes: ['plan'] })
    await assert.rejects(
      collect(grokSticky.adapter.stream({
        provider: 'grok-cli',
        model: 'grok-plain',
        reasoningEffort: 'high',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      })),
      (err) => err?.code === 'UNSUPPORTED_REASONING_EFFORT',
    )
    assert.equal(grokSticky.state.requests.some((req) => req.method === 'session/prompt'), false)
  })
})
