import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { parseHubConfig } from '../config.js'
import { mountHubHttp } from './http.js'

function fakeReq(method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = url
  req.headers = { 'content-type': 'application/json' }
  return req
}

function fakeRes() {
  const res = {
    status: 0,
    headers: {},
    text: '',
    setHeader(key, value) { this.headers[key.toLowerCase()] = value },
    writeHead(status, headers = {}) {
      this.status = status
      for (const [key, value] of Object.entries(headers)) this.headers[key.toLowerCase()] = value
    },
    end(chunk = '') { this.text = String(chunk) },
    body() { return JSON.parse(this.text || '{}') },
  }
  return res
}

function createMountedRoutes(services, { models = [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] } = {}) {
  const tempHome = mkdtempSync(join(tmpdir(), 'omnimux-http-catalog-'))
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
    'openai-codex': { displayName: 'Codex', transport: 'sse', models },
  }
  let omnimuxRev = 1
  let piAiRev = 1
  const settings = {
    describe: () => [
      { ns: 'omnimux', revision: omnimuxRev, base: {}, user: structuredClone(omnimuxState), value: structuredClone(omnimuxState) },
      { ns: 'llm-pi-ai', revision: piAiRev, base: { providers: {} }, user: { providers: structuredClone(piAiProviders) }, value: { providers: structuredClone(piAiProviders) } },
    ],
    get: async (ns) => (ns === 'omnimux' ? structuredClone(omnimuxState) : { providers: structuredClone(piAiProviders) }),
    mutate: async () => { piAiRev += 1 },
    update: async () => { omnimuxRev += 1 },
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
  const llm = {
    listProviders: () => [{ id: 'openai-codex', name: 'Codex' }],
    listModels: async (providerId) => (providerId === 'openai-codex' ? models : []),
    resolveModelInfo: async (providerId, modelId) => ({ provider: providerId, id: modelId, name: modelId }),
  }
  const serviceMap = new Map(Object.entries(services))
  serviceMap.set('settings', settings)
  serviceMap.set('credentials', credentials)
  serviceMap.set('llm', llm)
  const httpCtx = {
    webServer,
    get: (name) => serviceMap.get(name),
  }
  mountHubHttp(httpCtx, {
    store: { load: () => null },
    identity: { status: async () => ({ logged_in: false }) },
    siteBaseUrl: 'https://omnimux.ai',
    clientName: 'omnimux-test',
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
    getLlm: () => llm,
    prewarmAgents: false,
  })
  return {
    routes,
    cleanup() {
      rmSync(tempHome, { recursive: true, force: true })
    },
  }
}

describe('host/http composer catalog resolution on the installed DSH', () => {
  it('prefers modelController.catalog() when sessionController lacks modelCatalog()', async () => {
    let calls = 0
    const modelController = {
      tag: 'model-controller',
      catalog() {
        assert.equal(this.tag, 'model-controller')
        calls += 1
        return Promise.resolve({
          default: { provider: 'openai-codex', model: 'gpt-6.3-astra' },
          groups: [{ id: 'openai-codex', models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] }],
        })
      },
    }
    const mounted = createMountedRoutes({
      modelController,
      sessionController: {},
    })
    try {
      const res = fakeRes()
      await mounted.routes.get('/omnimux/agents')(fakeReq('GET', '/omnimux/agents'), res)
      assert.equal(res.status, 200, res.text)
      const codex = res.body().agents.find((row) => row.id === 'codex')
      assert.ok(codex)
      assert.equal(codex.subscription.connected, true)
      assert.deepEqual(codex.subscription.liveModels, ['gpt-6.3-astra'])
      assert.equal(codex.subscription.isChatDefault, true)
      assert.equal(calls, 1)
    } finally {
      mounted.cleanup()
    }
  })

  it('falls back to legacy sessionController.modelCatalog() when modelController is absent', async () => {
    let calls = 0
    const sessionController = {
      tag: 'legacy-session-controller',
      modelCatalog() {
        assert.equal(this.tag, 'legacy-session-controller')
        calls += 1
        return Promise.resolve({
          default: { provider: 'openai-codex', model: 'gpt-6.3-astra' },
          groups: [{ id: 'openai-codex', models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] }],
        })
      },
    }
    const mounted = createMountedRoutes({ sessionController })
    try {
      const res = fakeRes()
      await mounted.routes.get('/omnimux/agents')(fakeReq('GET', '/omnimux/agents'), res)
      assert.equal(res.status, 200, res.text)
      const codex = res.body().agents.find((row) => row.id === 'codex')
      assert.equal(codex.subscription.connected, true)
      assert.deepEqual(codex.subscription.liveModels, ['gpt-6.3-astra'])
      assert.equal(calls, 1)
    } finally {
      mounted.cleanup()
    }
  })

  it('fails closed with empty liveModels when neither catalog controller is available', async () => {
    const mounted = createMountedRoutes({ sessionController: {} })
    try {
      const res = fakeRes()
      await mounted.routes.get('/omnimux/agents')(fakeReq('GET', '/omnimux/agents'), res)
      assert.equal(res.status, 200, res.text)
      const codex = res.body().agents.find((row) => row.id === 'codex')
      assert.equal(codex.subscription.connected, false)
      assert.deepEqual(codex.subscription.liveModels, [])
      assert.equal(codex.subscription.isChatDefault, false)
    } finally {
      mounted.cleanup()
    }
  })
})
