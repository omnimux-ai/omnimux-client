/**
 * Cross-layer regression & property test against the real Next-channel
 * `@deepseek-ai/dsh-llm-pi-ai`, `@deepseek-ai/dsh-llm`,
 * `@deepseek-ai/dsh-api-remotes`, `@deepseek-ai/dsh-api-settings-controller`, and
 * `@deepseek-ai/dsh-client-ui-settings-models` runtimes.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

const appRoot = resolve(import.meta.dirname, '..')
const upstream = JSON.parse(readFileSync(join(appRoot, 'upstream.json'), 'utf8'))
const nextDir = resolve(appRoot, upstream.channels?.next?.package ?? 'dsh-desktop-next')
const installAnchor = join(nextDir, 'package.json')
const req = createRequire(installAnchor)

function resolveInNext(specifier) {
  try {
    return req.resolve(specifier)
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND' && String(error.message).includes(`'${specifier}'`)) return undefined
    throw error
  }
}

function resolveOptional(specifier) {
  for (const base of [installAnchor, join(appRoot, 'package.json')]) {
    try {
      return createRequire(base).resolve(specifier)
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  return undefined
}

const cordisEntry = resolveInNext('@deepseek-ai/cordis')
const llmEntry = resolveInNext('@deepseek-ai/dsh-llm')
const llmTypertEntry = resolveInNext('@deepseek-ai/dsh-llm/typert')
const llmRemoteEntry = resolveInNext('@deepseek-ai/dsh-llm/remote')
const piAiEntry = resolveInNext('@deepseek-ai/dsh-llm-pi-ai')
const settingsControllerEntry = resolveInNext('@deepseek-ai/dsh-api-settings-controller')
const apiRemotesClientEntry = resolveInNext('@deepseek-ai/dsh-api-remotes/client')
const uiSettingsModelsClientEntry = resolveInNext('@deepseek-ai/dsh-client-ui-settings-models/client')
const tsEntry = resolveInNext('typescript')
const fcEntry = resolveOptional('fast-check')

const plain = value => JSON.parse(JSON.stringify(value))

const skip = (!cordisEntry || !llmEntry || !llmTypertEntry || !llmRemoteEntry || !piAiEntry
  || !settingsControllerEntry || !apiRemotesClientEntry || !uiSettingsModelsClientEntry || !tsEntry || !fcEntry)
  && 'DSH Next runtime packages are not installed in app/dsh-desktop-next; run `cd app && corepack yarn install --immutable`'

async function withMockModelsServer(t, handler) {
  const server = createServer((httpReq, res) => handler(httpReq, res))
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => server.close(resolveClose)))
  const address = server.address()
  return `http://127.0.0.1:${address.port}`
}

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

  async function buildCatalog() {
    return ModelController.prototype.catalog.call({
      ctx: {
        llm: ctx.llm,
        agentDefaultModel: {
          currentSelection: () => undefined,
        },
      },
    })
  }

  return { ctx, buildCatalog }
}

async function loadDiscoverResultSchemas() {
  const [hostMod, clientMod] = await Promise.all([
    import(pathToFileURL(llmTypertEntry).href),
    import(pathToFileURL(llmRemoteEntry).href),
  ])
  const hostInv = hostMod.TYPERT.invocations.find(item => item.id === 'llm/discoverModels' || item.method === 'discoverModels')
  assert.ok(hostInv, 'Expected llm/discoverModels invocation on @deepseek-ai/dsh-llm/typert')
  const hostSchema = hostInv.result.create()

  const remoteSpec = clientMod.TYPERT_REMOTE.spec.methods['llm/discoverModels']
  assert.ok(remoteSpec, 'Expected llm/discoverModels method spec on @deepseek-ai/dsh-llm/remote')
  const remoteClientSchema = remoteSpec.result.create()

  const arCode = readFileSync(apiRemotesClientEntry, 'utf8')
  let loaded
  runInNewContext(arCode, {
    window: { __ModuleLoader__: { load(spec) { loaded = spec.factory(req) } } },
    exports: {},
    module: { exports: {} },
  })
  const contributions = []
  await loaded.apply({
    effect(fn) { fn() },
    remote: {
      $mount(contribution) {
        contributions.push(contribution)
        return () => {}
      },
    },
  })
  const arHit = contributions.find(c => (c.spec?.methods ?? c.methods)?.['llm/discoverModels'])
  assert.ok(arHit, 'Expected llm/discoverModels contribution in @deepseek-ai/dsh-api-remotes/client')
  const apiRemotesSchema = (arHit.spec?.methods ?? arHit.methods)['llm/discoverModels'].result.create()

  return { hostSchema, remoteClientSchema, apiRemotesSchema }
}

function loadSettingsModelsHelpers() {
  const ts = req(tsEntry)
  const code = readFileSync(uiSettingsModelsClientEntry, 'utf8')
  const file = ts.createSourceFile(
    uiSettingsModelsClientEntry,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  )

  const findFunction = (name) => {
    const matches = []
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === name) matches.push(node)
      ts.forEachChild(node, visit)
    }
    visit(file)
    assert.equal(matches.length, 1, `Expected one compiled ${name} function in ui-settings-models/lib/client.js`)
    return matches[0].getText(file)
  }

  const formatCapacitySrc = findFunction('formatCapacity')
  const capacitySpellingSrc = findFunction('capacitySpelling')
  const adoptReasoningEffortsSrc = findFunction('adoptReasoningEfforts')
  const adoptSrc = findFunction('adopt')
  const backfillDiscoveredRowSrc = findFunction('backfillDiscoveredRow')
  const modelListEditorSrc = findFunction('ModelListEditor')

  const helpers = runInNewContext(
    `(() => { ${formatCapacitySrc}\n${capacitySpellingSrc}\n${adoptReasoningEffortsSrc}\n${adoptSrc}\n${backfillDiscoveredRowSrc}\nreturn { adopt, adoptReasoningEfforts, backfillDiscoveredRow }; })()`,
  )

  return { ...helpers, modelListEditorSrc }
}

test('discoverModels parses reasoningEfforts and inputModalities across gateway formats and preserves catalog routes', { skip }, async (t) => {
  const origin = await withMockModelsServer(t, (httpReq, res) => {
    const url = new URL(httpReq.url, 'http://127.0.0.1')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/v1/models') {
      res.end(JSON.stringify({
        data: [
          {
            id: 'codex/gpt-6.3-astra',
            display_name: 'GPT-6.3 Astra',
            context_window: 272000,
            max_output_tokens: 128000,
            reasoning: true,
            supported_reasoning_levels: [
              { effort: 'none' },
              { effort: 'low' },
              { effort: 'medium' },
              { effort: 'high' },
              { effort: 'xhigh' },
              { effort: 'max' },
              { effort: 'ultra' },
            ],
            modalities: { input: ['text', 'image'] },
          },
          {
            id: 'custom/default-none',
            default_reasoning_level: 'none',
            supported_reasoning_levels: [
              { effort: 'none' },
              { effort: 'low' },
              { effort: 'high' },
            ],
            modalities: { input: ['text'] },
          },
          {
            id: 'custom/default-medium',
            default_reasoning_level: 'medium',
            supported_reasoning_levels: ['none', 'low', 'medium', 'high'],
          },
          {
            id: 'custom/chat-only',
            reasoning: false,
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
            modalities: { input: ['text'] },
          },
          {
            id: 'custom/off-only',
            default_reasoning_level: 'none',
            supported_reasoning_levels: [{ effort: 'none' }],
          },
          {
            id: 'custom/dict-efforts',
            reasoning_efforts: { off: 'none', minimal: 'minimal', max: 'max', bad: '', unknown: 'foo' },
            architecture: { input_modalities: ['IMAGE', 'text', 'audio'] },
          },
          {
            id: 'custom/dict-default-off',
            default_reasoning_effort: 'off',
            reasoning_efforts: { off: null, low: 'low', high: 'high' },
          },
          {
            id: 'custom/string-efforts',
            supported_reasoning_efforts: ['LOW', 'high'],
            input_modalities: ['text', 'image'],
          },
        ],
      }))
      return
    }
    if (url.pathname === '/v1beta/models') {
      res.end(JSON.stringify({
        models: [
          {
            name: 'models/gemini-4-custom',
            displayName: 'Gemini 4 Custom',
            inputTokenLimit: 1000000,
            outputTokenLimit: 65536,
            supportedGenerationMethods: ['generateContent'],
            supported_reasoning_levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            input_modalities: ['text', 'image'],
          },
        ],
      }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })

  const { ctx } = await startPiAiHarness(t, {})
  const schemas = await loadDiscoverResultSchemas()

  const discovered = await ctx.llm.discoverModels('llm-pi-ai', {
    baseURL: `${origin}/v1`,
    api: 'openai-responses',
    apiKey: 'test-key',
  })

  const byId = new Map(discovered.map(item => [item.id, item]))
  assert.deepEqual(byId.get('codex/gpt-6.3-astra')?.reasoningEfforts, {
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  })
  assert.deepEqual(byId.get('codex/gpt-6.3-astra')?.inputModalities, ['text', 'image'])
  assert.equal(byId.get('codex/gpt-6.3-astra')?.contextWindow, 272000)
  assert.equal(byId.get('codex/gpt-6.3-astra')?.maxTokens, 128000)

  assert.deepEqual(byId.get('custom/default-none')?.reasoningEfforts, {
    off: 'none',
    low: 'low',
    high: 'high',
  })
  assert.deepEqual(byId.get('custom/default-medium')?.reasoningEfforts, {
    low: 'low',
    medium: 'medium',
    high: 'high',
  })
  assert.equal(byId.get('custom/chat-only')?.reasoningEfforts, undefined)
  assert.deepEqual(byId.get('custom/chat-only')?.inputModalities, ['text'])
  assert.equal(byId.get('custom/off-only')?.reasoningEfforts, undefined)
  assert.deepEqual(byId.get('custom/dict-efforts')?.reasoningEfforts, { minimal: 'minimal', max: 'max' })
  assert.deepEqual(byId.get('custom/dict-efforts')?.inputModalities, ['text', 'image'])
  assert.deepEqual(byId.get('custom/dict-default-off')?.reasoningEfforts, { off: null, low: 'low', high: 'high' })
  assert.deepEqual(byId.get('custom/string-efforts')?.reasoningEfforts, { low: 'low', high: 'high' })
  assert.deepEqual(byId.get('custom/string-efforts')?.inputModalities, ['text', 'image'])

  for (const [label, schema] of Object.entries(schemas)) {
    const parsed = schema.parse(discovered)
    assert.deepEqual(
      parsed.find(item => item.id === 'codex/gpt-6.3-astra')?.reasoningEfforts,
      { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      `${label} must preserve reasoningEfforts across Typert Zod parsing`,
    )
    assert.deepEqual(
      parsed.find(item => item.id === 'custom/default-none')?.reasoningEfforts,
      { off: 'none', low: 'low', high: 'high' },
      `${label} must preserve explicit default-none off mapping across Typert Zod parsing`,
    )
    assert.deepEqual(
      parsed.find(item => item.id === 'codex/gpt-6.3-astra')?.inputModalities,
      ['text', 'image'],
      `${label} must preserve inputModalities across Typert Zod parsing`,
    )
  }

  const geminiDiscovered = await ctx.llm.discoverModels('llm-pi-ai', {
    baseURL: `${origin}/v1beta`,
    api: 'google-generative-ai',
    apiKey: 'test-key',
  })
  assert.deepEqual(geminiDiscovered[0]?.reasoningEfforts, {
    minimal: 'minimal',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
  })
  assert.deepEqual(geminiDiscovered[0]?.inputModalities, ['text', 'image'])

  const catalogDiscovered = await ctx.llm.discoverModels('llm-pi-ai', { provider: 'openai' })
  assert.ok(catalogDiscovered.length > 0, 'Catalog provider discovery stays intact')
  assert.equal(catalogDiscovered.every(item => item.reasoningEfforts === undefined), true, 'Catalog route omits custom reasoningEfforts')
})

test('ui-settings-models adopt and backfillDiscoveredRow preserve reasoningEfforts & input without overwriting user overrides', { skip }, async (t) => {
  const { adopt, adoptReasoningEfforts, backfillDiscoveredRow, modelListEditorSrc } = loadSettingsModelsHelpers()
  const openaiLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

  const candidate = {
    id: 'codex/gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    contextWindow: 272000,
    maxTokens: 128000,
    inputModalities: ['text', 'image'],
    reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  }
  const defaultNoneCandidate = {
    id: 'custom/default-none',
    name: 'Default None Model',
    contextWindow: 128000,
    maxTokens: 16384,
    inputModalities: ['text'],
    reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
  }

  const adopted = plain(adopt(candidate, openaiLevels, false))
  const adoptedDefaultNone = plain(adopt(defaultNoneCandidate, openaiLevels, false))
  assert.deepEqual(adopted, {
    id: 'codex/gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    contextWindow: 272000,
    maxTokens: 128000,
    input: ['text', 'image'],
    reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  })

  const geminiAdopted = plain(adopt(
    {
      id: 'gemini-4-custom',
      reasoningEfforts: { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
    ['minimal', 'low', 'medium', 'high', 'xhigh'],
    true,
  ))
  assert.deepEqual(geminiAdopted.reasoningEfforts, {
    minimal: 'minimal',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
  })

  // Backfill kept custom row missing reasoningEfforts & input while keeping custom name/capacity
  const keptMissing = {
    id: 'codex/gpt-6.3-astra',
    name: 'Custom Astra Label',
    contextWindow: 272000,
    maxTokens: 128000,
  }
  const backfilled = plain(backfillDiscoveredRow(keptMissing, candidate, openaiLevels, false))
  assert.deepEqual(backfilled, {
    id: 'codex/gpt-6.3-astra',
    name: 'Custom Astra Label',
    contextWindow: 272000,
    maxTokens: 128000,
    input: ['text', 'image'],
    reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  })

  // Never override existing user-tuned reasoningEfforts or input
  const keptCustomTuned = {
    id: 'codex/gpt-6.3-astra',
    input: ['text'],
    reasoningEfforts: { high: 'high' },
  }
  assert.deepEqual(plain(backfillDiscoveredRow(keptCustomTuned, candidate, openaiLevels, false)), keptCustomTuned)

  // Never override explicit reasoningEfforts: false
  const keptExplicitOff = {
    id: 'codex/gpt-6.3-astra',
    input: ['text'],
    reasoningEfforts: false,
  }
  assert.deepEqual(plain(backfillDiscoveredRow(keptExplicitOff, candidate, openaiLevels, false)), keptExplicitOff)

  // ModelListEditor guards backfill exclusively to custom routes (`catalogProvider === void 0`)
  const guardedCall = /catalogProvider===void 0\?backfillDiscoveredRow\(/.test(modelListEditorSrc)
    || /catalogProvider === undefined \? backfillDiscoveredRow\(/.test(modelListEditorSrc)
  assert.equal(guardedCall, true, 'ModelListEditor must invoke backfillDiscoveredRow only when catalogProvider === undefined')

  // Mount adopted custom model into real dsh-llm-pi-ai + ModelController.catalog()
  const prevMagpieKey = process.env.MAGPIE_TEST_KEY
  process.env.MAGPIE_TEST_KEY = 'magpie-test-key'
  t.after(() => {
    if (prevMagpieKey === undefined) delete process.env.MAGPIE_TEST_KEY
    else process.env.MAGPIE_TEST_KEY = prevMagpieKey
  })
  const { ctx, buildCatalog } = await startPiAiHarness(t, {
    'magpie-responses': {
      displayName: 'Magpie Responses',
      api: 'openai-responses',
      baseURL: 'https://gateway.example/v1',
      apiKeyEnv: 'MAGPIE_TEST_KEY',
      models: [
        adopted,
        adoptedDefaultNone,
        { id: 'custom/chat-only', contextWindow: 128000, maxTokens: 8192, input: ['text'] },
      ],
    },
  })

  const catalog = await buildCatalog()
  assert.deepEqual(catalog.failures, [])
  const provider = catalog.groups.find(item => item.id === 'magpie-responses')
  assert.ok(provider, 'Expected magpie-responses provider group in ModelController catalog')
  const astra = provider.models.find(model => model.id === 'codex/gpt-6.3-astra')
  assert.ok(astra?.reasoning, 'Adopted codex/gpt-6.3-astra must expose reasoning in catalog')
  assert.deepEqual(astra.reasoning.efforts.map(e => e.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(astra.reasoning.defaultEffort, undefined, 'Omitting off keeps Default as unset effort')
  const defaultNone = provider.models.find(model => model.id === 'custom/default-none')
  assert.ok(defaultNone?.reasoning, 'Explicit default-none model must expose reasoning in catalog')
  assert.deepEqual(defaultNone.reasoning.efforts.map(e => e.id), ['off', 'low', 'high'])
  assert.equal(defaultNone.reasoning.defaultEffort, 'off', 'Explicit default_reasoning_level=none preserves off as defaultEffort')
  assert.deepEqual((await ctx.llm.resolveModelInfo('magpie-responses', 'codex/gpt-6.3-astra')).inputModalities, ['text', 'image'])
  const chatOnly = provider.models.find(model => model.id === 'custom/chat-only')
  assert.equal(chatOnly?.reasoning, undefined, 'Non-reasoning model must omit reasoning in catalog')

  assert.equal(adoptReasoningEfforts({ off: 'none' }, undefined, false), undefined)
  assert.equal(adoptReasoningEfforts(null, undefined, false), undefined)
})

test('property: arbitrary endpoint model listings yield valid LlmDiscoveredModel & pi-ai materializable configs', { skip }, async (t) => {
  const fc = await import(pathToFileURL(fcEntry).href).then(m => m.default ?? m)
  const schemas = await loadDiscoverResultSchemas()
  const { adopt, adoptReasoningEfforts } = loadSettingsModelsHelpers()
  const prevPropKey = process.env.PROP_TEST_KEY
  process.env.PROP_TEST_KEY = 'prop-test-key'
  t.after(() => {
    if (prevPropKey === undefined) delete process.env.PROP_TEST_KEY
    else process.env.PROP_TEST_KEY = prevPropKey
  })

  const apiArb = fc.constantFrom('openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai')
  const effortItemArb = fc.oneof(
    fc.constantFrom('none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'auto', '', '  HIGH '),
    fc.record({
      effort: fc.constantFrom('none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', ''),
      wire: fc.option(fc.constantFrom('none', 'high', '', 'custom-wire'), { nil: undefined }),
    }),
  )
  const rowArb = fc.record({
    id: fc.stringMatching(/^[a-z0-9][a-z0-9._:/-]{0,18}$/).filter(s => !s.startsWith('models/')),
    name: fc.option(fc.string({ minLength: 1, maxLength: 32 }), { nil: undefined }),
    reasoning: fc.option(fc.boolean(), { nil: undefined }),
    default_reasoning_level: fc.option(fc.constantFrom('none', 'off', 'low', 'medium', 'high', ''), { nil: undefined }),
    default_reasoning_effort: fc.option(fc.constantFrom('none', 'off', 'low', 'medium', 'high', ''), { nil: undefined }),
    supported_reasoning_levels: fc.option(fc.array(effortItemArb, { maxLength: 8 }), { nil: undefined }),
    reasoning_efforts: fc.option(fc.dictionary(
      fc.constantFrom('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'bogus'),
      fc.oneof(fc.string({ maxLength: 12 }), fc.constant(null)),
    ), { nil: undefined }),
    modalities: fc.option(fc.record({
      input: fc.array(fc.constantFrom('text', 'IMAGE', 'audio', 'video', 'pdf'), { maxLength: 4 }),
    }), { nil: undefined }),
    context_window: fc.option(fc.integer({ min: 1024, max: 2000000 }), { nil: undefined }),
    max_output_tokens: fc.option(fc.integer({ min: 256, max: 200000 }), { nil: undefined }),
  })

  await fc.assert(
    fc.asyncProperty(apiArb, fc.uniqueArray(rowArb, { minLength: 1, maxLength: 5, selector: r => r.id }), async (api, rawRows) => {
      let currentPayload
      const server = createServer((_req, res) => {
        res.setHeader('content-type', 'application/json')
        res.end(currentPayload)
      })
      await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
      try {
        const port = server.address().port
        currentPayload = api === 'google-generative-ai'
          ? JSON.stringify({
            models: rawRows.map(row => ({
              name: `models/${row.id}`,
              displayName: row.name,
              inputTokenLimit: row.context_window,
              outputTokenLimit: row.max_output_tokens,
              supportedGenerationMethods: ['generateContent'],
              ...(row.reasoning === undefined ? {} : { reasoning: row.reasoning }),
              ...(row.default_reasoning_level === undefined ? {} : { default_reasoning_level: row.default_reasoning_level }),
              ...(row.default_reasoning_effort === undefined ? {} : { default_reasoning_effort: row.default_reasoning_effort }),
              ...(row.supported_reasoning_levels ? { supported_reasoning_levels: row.supported_reasoning_levels } : {}),
              ...(row.reasoning_efforts ? { reasoning_efforts: row.reasoning_efforts } : {}),
              ...(row.modalities ? { modalities: row.modalities } : {}),
            })),
          })
          : JSON.stringify({ data: rawRows })

        const [{ Context }, { LlmRuntime }, piAi] = await Promise.all([
          import(pathToFileURL(cordisEntry).href),
          import(pathToFileURL(llmEntry).href),
          import(pathToFileURL(piAiEntry).href),
        ])

        const ctx = new Context()
        const llmFiber = ctx.plugin(LlmRuntime)
        await llmFiber
        const piAiFiber = ctx.plugin(piAi, { providers: {} })
        await piAiFiber
        try {
          const discovered = await ctx.llm.discoverModels('llm-pi-ai', {
            baseURL: `http://127.0.0.1:${port}`,
            api,
            apiKey: 'prop-test-key',
          })

          // Invariant 1: Every discovered model passes Host, Remote-Client, and Api-Remotes Zod schemas identically
          const parsedHost = schemas.hostSchema.parse(discovered)
          const parsedRemote = schemas.remoteClientSchema.parse(discovered)
          const parsedApi = schemas.apiRemotesSchema.parse(discovered)
          assert.deepEqual(parsedHost, discovered)
          assert.deepEqual(parsedRemote, discovered)
          assert.deepEqual(parsedApi, discovered)

          // Invariant 2: Declared reasoningEfforts always obey allowed keys + >=1 non-off level
          // Invariant 4: off is omitted unless default_reasoning_level / default_reasoning_effort explicitly names none or off
          const rawById = new Map(rawRows.map(row => [row.id, row]))
          for (const model of discovered) {
            const raw = rawById.get(model.id)
            const firstNonEmpty = [raw?.default_reasoning_level, raw?.default_reasoning_effort]
              .find(v => typeof v === 'string' && v.trim().length > 0)
            const allowsOff = firstNonEmpty ? ['none', 'off'].includes(firstNonEmpty.trim().toLowerCase()) : false
            if (model.reasoningEfforts !== undefined) {
              const keys = Object.keys(model.reasoningEfforts)
              assert.equal(keys.some(k => k !== 'off'), true)
              if (!allowsOff) assert.equal(Object.hasOwn(model.reasoningEfforts, 'off'), false)
              for (const k of keys) {
                assert.ok(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(k))
                if (api === 'google-generative-ai') {
                  assert.ok(['minimal', 'low', 'medium', 'high', 'xhigh'].includes(k))
                  assert.equal(model.reasoningEfforts[k], k)
                }
              }
            }
          }

          // Invariant 3: Materializing into real dsh-llm-pi-ai succeeds cleanly without validation rejection
          const levels = api === 'google-generative-ai'
            ? ['minimal', 'low', 'medium', 'high', 'xhigh']
            : ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
          const levelsOnly = api === 'google-generative-ai'
          const adopted = discovered.map(item => plain({
            ...adopt(item, levels, levelsOnly),
            contextWindow: item.contextWindow ?? 128000,
            maxTokens: item.maxTokens ?? 16384,
            ...adoptReasoningEfforts(item.reasoningEfforts, levels, levelsOnly)
              ? { reasoningEfforts: plain(adoptReasoningEfforts(item.reasoningEfforts, levels, levelsOnly)) }
              : {},
          }))

          const customCtx = new Context()
          const customLlm = customCtx.plugin(LlmRuntime)
          await customLlm
          const customPiAi = customCtx.plugin(piAi, {
            providers: {
              'prop-route': {
                displayName: 'Prop Route',
                api,
                baseURL: `http://127.0.0.1:${port}`,
                apiKeyEnv: 'PROP_TEST_KEY',
                models: adopted,
              },
            },
          })
          await customPiAi
          try {
            const listed = await customCtx.llm.listModels('prop-route')
            assert.equal(listed.length, adopted.length)
          } finally {
            await customPiAi.dispose()
            await customLlm.dispose()
          }
        } finally {
          await piAiFiber.dispose()
          await llmFiber.dispose()
        }
      } finally {
        await new Promise(resolveClose => server.close(resolveClose))
      }
    }),
    { numRuns: 15 },
  )
})
