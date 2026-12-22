/**
 * Cross-layer compatibility tests against the real installed Next-channel
 * `@deepseek-ai/cordis`, `@deepseek-ai/cordis-plugin-loader`,
 * `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-llm-pi-ai`, and
 * `@deepseek-ai/dsh-api-settings-controller` runtimes.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Config as OmnimuxConfig, parseHubConfig } from '../../plugins/plugins/omnimux/src/config.js'
import { mountHubHttp } from '../../plugins/plugins/omnimux/src/host/http.js'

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
const loaderEntry = resolveInNext('@deepseek-ai/cordis-plugin-loader')
const llmEntry = resolveInNext('@deepseek-ai/dsh-llm')
const piAiEntry = resolveInNext('@deepseek-ai/dsh-llm-pi-ai')
const settingsControllerEntry = resolveInNext('@deepseek-ai/dsh-api-settings-controller')

test('real cordis-plugin-loader commits omnimux volatile runtime settings in place without restarting the plugin', async (t) => {
  assert.ok(cordisEntry && loaderEntry, 'DSH Next runtime packages must be installed in app/dsh-desktop-next')
  const [{ Context }, { Entry }] = await Promise.all([
    import(pathToFileURL(cordisEntry).href),
    import(pathToFileURL(loaderEntry).href),
  ])
  const ctx = new Context()
  const volatilePaths = []
  let applyCount = 0
  let disposeCount = 0
  const plugin = {
    name: 'omnimux-volatile-compat-probe',
    Config: OmnimuxConfig,
    apply(innerCtx) {
      applyCount += 1
      innerCtx.effect(() => () => { disposeCount += 1 })
      innerCtx.on('loader/volatile-update', (paths) => { volatilePaths.push(paths) })
    },
  }
  const initialConfig = { productName: 'OmniMux' }
  const entry = new Entry({
    ctx,
    entries: [],
    import: async () => plugin,
  })
  entry.parent = { ctx, tree: entry.loader }
  entry.options = { id: 'omnimux', name: 'omnimux', config: initialConfig }
  entry.fiber = ctx.plugin(plugin, initialConfig)
  await entry.fiber
  t.after(async () => { await entry.fiber?.dispose() })

  assert.equal(applyCount, 1)
  assert.equal(disposeCount, 0)
  await entry.update({
    config: {
      productName: 'OmniMux',
      runtimeAgentId: 'codex',
      runtimeAgentVerified: true,
      runtimeAgentUseCli: false,
      runtimeAgentSetupPending: true,
      runtimeAgentModel: 'gpt-6.3-astra',
      cliCatalogSources: { codex: 'cli' },
    },
  })
  assert.equal(applyCount, 1, 'volatile settings update must not re-apply omnimux')
  assert.equal(disposeCount, 0, 'volatile settings update must not dispose omnimux')
  assert.equal(volatilePaths.length, 1, 'loader/volatile-update must fire once')
  assert.equal(entry.fiber.effectiveConfig.runtimeAgentId.get(), 'codex')
  assert.equal(entry.fiber.effectiveConfig.runtimeAgentSetupPending.get(), true)
  assert.deepEqual(entry.fiber.effectiveConfig.cliCatalogSources.get(), { codex: 'cli' })
})

test('mountHubHttp serves Codex composer models through real DSH 0.3.0-alpha.1 ModelController without sessionController.modelCatalog', async (t) => {
  assert.ok(
    cordisEntry && llmEntry && piAiEntry && settingsControllerEntry,
    'DSH Next runtime packages must be installed in app/dsh-desktop-next',
  )
  const [{ Context }, { LlmRuntime }, piAi, { ModelController }] = await Promise.all([
    import(pathToFileURL(cordisEntry).href),
    import(pathToFileURL(llmEntry).href),
    import(pathToFileURL(piAiEntry).href),
    import(pathToFileURL(settingsControllerEntry).href),
  ])
  const codexModels = [
    {
      id: 'gpt-6.3-astra',
      name: 'GPT-6.3-Astra',
      contextWindow: 272000,
      input: ['text', 'image'],
      reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    },
  ]
  const ctx = new Context()
  const llmFiber = ctx.plugin(LlmRuntime)
  await llmFiber
  const piAiFiber = ctx.plugin(piAi, {
    providers: {
      'openai-codex': { displayName: 'Codex', transport: 'sse', models: codexModels },
    },
  })
  await piAiFiber
  t.after(async () => {
    await piAiFiber.dispose()
    await llmFiber.dispose()
  })

  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-model-controller-'))
  t.after(() => { rmSync(tempHome, { recursive: true, force: true }) })

  const routes = new Map()
  const webServer = {
    register(route) {
      routes.set(route.path, route.handler)
      return () => { routes.delete(route.path) }
    },
  }
  const omnimuxState = {
    runtimeAgentId: 'codex',
    runtimeAgentVerified: true,
    runtimeAgentUseCli: false,
    runtimeAgentSetupPending: true,
    runtimeAgentModel: 'gpt-6.3-astra',
    cliCatalogSources: { codex: 'cli' },
    scenarioBindings: { text: { channel: 'agent' } },
  }
  const piAiProviders = {
    'openai-codex': { displayName: 'Codex', transport: 'sse', models: codexModels },
  }
  const settings = {
    describe: () => [
      { ns: 'omnimux', revision: 1, base: {}, user: structuredClone(omnimuxState), value: structuredClone(omnimuxState) },
      { ns: 'llm-pi-ai', revision: 1, base: { providers: {} }, user: { providers: structuredClone(piAiProviders) }, value: { providers: structuredClone(piAiProviders) } },
    ],
    get: async (ns) => (ns === 'omnimux' ? structuredClone(omnimuxState) : { providers: structuredClone(piAiProviders) }),
    mutate: async () => {},
    update: async () => {},
  }
  const records = new Map([['llm-pi-ai/openai-codex', { kind: 'grant', payload: { type: 'oauth' } }]])
  const credentials = {
    describeRecord: async (key) => ({ configured: records.has(key) }),
    readRecord: async (key) => records.get(key),
    modifyRecord: async (key, mutate) => {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return next
    },
  }
  const modelController = {
    catalog: () => ModelController.prototype.catalog.call({
      ctx: {
        llm: ctx.llm,
        agentDefaultModel: {
          currentSelection: () => ({ provider: 'openai-codex', model: 'gpt-6.3-astra' }),
        },
      },
    }),
  }
  const services = new Map([
    ['modelController', modelController],
    ['sessionController', {}],
    ['settings', settings],
    ['credentials', credentials],
    ['llm', ctx.llm],
  ])
  mountHubHttp(
    { webServer, get: (name) => services.get(name) },
    {
      store: { load: () => null },
      identity: { status: async () => ({ logged_in: false }) },
      siteBaseUrl: 'https://omnimux.ai',
      clientName: 'omnimux-compat-test',
      hub: parseHubConfig({}),
      brand: parseHubConfig({}),
      homeDir: tempHome,
      profile: 'test',
      appsStore: { view: () => ({ apps: [] }) },
      tabsStore: { remove: () => {} },
      accountMetaStore: {},
      avatarStore: {},
      getConnection: () => ({ requestRejection: () => undefined }),
      settings,
      credentials,
      getLlm: () => ctx.llm,
    },
  )

  const req = Readable.from([])
  req.method = 'GET'
  req.url = '/omnimux/agents'
  req.headers = {}
  const res = {
    status: 0,
    text: '',
    setHeader() {},
    writeHead(status) { this.status = status },
    end(text) { this.text = String(text) },
  }
  await routes.get('/omnimux/agents')(req, res)
  assert.equal(res.status, 200, res.text)
  const payload = JSON.parse(res.text)
  const codex = payload.agents.find((row) => row.id === 'codex')
  assert.ok(codex)
  assert.equal(codex.subscription.connected, true)
  assert.deepEqual(codex.subscription.liveModels, ['gpt-6.3-astra'])
  assert.equal(codex.subscription.isChatDefault, true)
})
