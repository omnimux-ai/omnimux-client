import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'

import { registerAgentRoutes } from './http.js'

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

function register(deps) {
  const handlers = new Map()
  registerAgentRoutes({
    register(route) {
      handlers.set(route.path, route.handler)
      return () => handlers.delete(route.path)
    },
  }, Object.assign({
    authProbe: async () => ({ state: 'unknown', method: 'none' }),
    getConnection: () => ({ requestRejection: () => undefined }),
  }, deps))
  return handlers
}

const ROW = {
  id: 'codex',
  name: 'Codex CLI',
  installed: true,
  version: 'codex-cli 0.167.0',
  models: ['gpt-live'],
  modelsSource: 'live',
}

describe('agent routes · live model provenance', () => {
  it('keeps modelsSource on every scanned row', async () => {
    const handlers = register({ scan: async () => [ROW] })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents'), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().agents[0].modelsSource, 'live')
    assert.deepEqual(res.body().agents[0].models, ['gpt-live'])
  })

  it('scans without a cache bypass and forwards refresh only for ?refresh=1', async () => {
    const calls = []
    const handlers = register({
      scan: async (options) => {
        calls.push(options)
        return [ROW]
      },
    })
    const watched = handlers.get('/omnimux/agents')
    await watched(withUrl(fakeReq('GET'), '/omnimux/agents'), fakeRes())
    await watched(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), fakeRes())
    assert.deepEqual(calls, [{ refresh: false }, { refresh: true }])
  })

  it('does not let the update check read a stale scan', async () => {
    const scans = []
    const handlers = register({
      scan: async (options) => {
        scans.push(options)
        return [ROW]
      },
      updateCheck: async () => ({ checkedAt: 1, updates: {} }),
    })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates?refresh=1'), res)
    assert.equal(res.status, 200)
    assert.deepEqual(scans, [{ refresh: true, includeModels: false }])
  })

  it('forwards modelsMode=cached, skips ACP auth spawn on pending rows, and preserves cliOwned routes', async () => {
    const scans = []
    let authCalls = 0
    let routeRemoved = false
    const handlers = register({
      scan: async (options) => {
        scans.push(options)
        return [
          { id: 'codex', name: 'Codex CLI', installed: true, version: 'codex-cli 0.167.0', models: [], modelsSource: 'pending' },
          { id: 'antigravity', name: 'Antigravity CLI', installed: true, version: '1.5.31', models: [], modelsSource: 'pending' },
        ]
      },
      authProbe: async (id) => {
        authCalls += 1
        return { state: id === 'codex' ? 'signed-in' : 'unknown', method: 'command' }
      },
      settings: {
        describe: () => [
          { ns: 'omnimux', value: { cliCatalogSources: { codex: 'cli' }, localCliChatAgents: ['antigravity'] } },
          { ns: 'llm-pi-ai', value: { providers: { 'openai-codex': { models: [{ id: 'gpt-6.3-astra' }] } } } },
        ],
      },
      configEditor: {
        entries: () => [{ options: { id: 'llm-pi-ai' }, config: { providers: { 'openai-codex': { models: [{ id: 'gpt-6.3-astra' }] } } } }],
        edit: async () => { routeRemoved = true },
      },
      credentials: {
        readRecord: async () => ({ kind: 'oauth', payload: { access: 'tok' } }),
      },
      getComposerCatalog: async () => ({
        default: { provider: 'openai-codex', model: 'gpt-6.3-astra' },
        groups: [{ id: 'openai-codex', models: [{ id: 'gpt-6.3-astra' }] }],
      }),
    })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?models=cached'), res)
    assert.equal(res.status, 200)
    assert.deepEqual(scans, [{ refresh: false, modelsMode: 'cached' }])
    assert.equal(authCalls, 1, 'pending ACP row must not invoke authProbe during fast scan')
    assert.equal(routeRemoved, false, 'pending row must not deactivate an existing cliOwned route')
    const codex = res.body().agents.find((row) => row.id === 'codex')
    const agy = res.body().agents.find((row) => row.id === 'antigravity')
    assert.equal(codex.cliModelsSource, 'pending')
    assert.equal(codex.subscription.connected, true)
    assert.equal(agy.modelsSource, 'pending')
    assert.equal(agy.cliModelsSource, 'pending')
    assert.equal(agy.subscription.routeConfigured, true)
  })

  it('probes one agent via GET /omnimux/agents/models and rejects unknown IDs with 400', async () => {
    const scanOneCalls = []
    const handlers = register({
      scanOne: async (id, options) => {
        scanOneCalls.push({ id, refresh: options.refresh })
        return { ...ROW, id }
      },
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
    })
    const bad = fakeRes()
    await handlers.get('/omnimux/agents/models')(withUrl(fakeReq('GET'), '/omnimux/agents/models?id=unknown-cli'), bad)
    assert.equal(bad.status, 400)
    assert.equal(bad.body().error, 'unknown-agent')

    const ok = fakeRes()
    await handlers.get('/omnimux/agents/models')(withUrl(fakeReq('GET'), '/omnimux/agents/models?id=codex&refresh=1'), ok)
    assert.equal(ok.status, 200)
    assert.equal(ok.body().ok, true)
    assert.equal(ok.body().agent.id, 'codex')
    assert.equal(ok.body().agent.modelsSource, 'live')
    assert.deepEqual(scanOneCalls, [{ id: 'codex', refresh: true }])
  })

  it('pre-warms only installed ACP, signed-in, importable, or configured CLIs and cancels cleanly on dispose', async () => {
    const warmed = []
    const unmount = (() => {
      const handlers = new Map()
      const dispose = registerAgentRoutes({
        register(route) {
          handlers.set(route.path, route.handler)
          return () => handlers.delete(route.path)
        },
      }, {
        prewarm: true,
        prewarmDelayMs: 10,
        getConnection: () => ({ requestRejection: () => undefined }),
        settings: {
          describe: () => [{ ns: 'omnimux', value: { runtimeAgentId: 'kimi' } }],
        },
        scan: async () => [
          { id: 'claude', name: 'Claude', installed: false, version: '', models: [], modelsSource: 'unavailable' },
          { id: 'codex', name: 'Codex', installed: true, version: '0.167.0', models: [], modelsSource: 'pending' },
          { id: 'kimi', name: 'Kimi', installed: true, version: '0.34.0', models: [], modelsSource: 'pending' },
          { id: 'qwen', name: 'Qwen', installed: true, version: '1.0.0', models: [], modelsSource: 'pending' },
          { id: 'antigravity', name: 'AGY', installed: true, version: '1.5.31', models: [], modelsSource: 'pending' },
        ],
        scanOne: async (id) => {
          warmed.push(id)
          return { id, name: id, installed: true, version: '1.0.0', models: ['m1'], modelsSource: 'live' }
        },
        authProbe: async (id) => ({
          state: id === 'codex' ? 'signed-in' : id === 'qwen' || id === 'kimi' ? 'signed-out' : 'unknown',
          method: 'file',
        }),
      })
      return dispose
    })()

    await new Promise((resolve) => setTimeout(resolve, 60))
    unmount()
    assert.deepEqual(warmed.sort(), ['antigravity', 'codex', 'kimi'])

    // Verify dispose before delay prevents pre-warm from firing.
    const cancelledWarms = []
    const unmountImmediate = registerAgentRoutes({
      register() { return () => {} },
    }, {
      prewarm: true,
      prewarmDelayMs: 25,
      getConnection: () => ({ requestRejection: () => undefined }),
      scan: async () => {
        cancelledWarms.push('scan')
        return []
      },
      scanOne: async (id) => {
        cancelledWarms.push(id)
        return null
      },
    })
    unmountImmediate()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(cancelledWarms, [])
  })

  it('aborts in-flight pre-warm before authProbe, route deactivation, or notifyCliAgents after dispose', async () => {
    const started = Promise.withResolvers()
    const finishScanOne = Promise.withResolvers()
    let scanOneEntered = false
    let signalAborted = false
    let authCallsAfterScanOne = 0
    let notifyCalls = 0
    let routeRemoved = false

    const unmount = registerAgentRoutes({
      register() { return () => {} },
    }, {
      prewarm: true,
      prewarmDelayMs: 5,
      getConnection: () => ({ requestRejection: () => undefined }),
      settings: {
        describe: () => [
          { ns: 'omnimux', value: { cliCatalogSources: { codex: 'cli' } } },
          { ns: 'llm-pi-ai', value: { providers: { 'openai-codex': { models: [{ id: 'gpt-6.3-astra' }] } } } },
        ],
      },
      configEditor: {
        entries: () => [{ options: { id: 'llm-pi-ai' }, config: { providers: { 'openai-codex': { models: [{ id: 'gpt-6.3-astra' }] } } } }],
        edit: async () => { routeRemoved = true },
      },
      credentials: {
        readRecord: async () => ({ kind: 'oauth', payload: { access: 'tok' } }),
      },
      notifyLlmModelsUpdated: () => { notifyCalls += 1 },
      scan: async () => [
        { id: 'codex', name: 'Codex', installed: true, version: '0.167.0', models: [], modelsSource: 'pending' },
      ],
      scanOne: async (id, options) => {
        scanOneEntered = true
        options.signal?.addEventListener('abort', () => { signalAborted = true }, { once: true })
        started.resolve()
        await finishScanOne.promise
        return { id, name: 'Codex', installed: true, version: '0.167.0', models: [], modelsSource: 'unavailable' }
      },
      authProbe: async () => {
        if (scanOneEntered) authCallsAfterScanOne += 1
        return { state: 'signed-in', method: 'command' }
      },
    })

    await started.promise
    unmount()
    finishScanOne.resolve()
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(signalAborted, true)
    assert.equal(authCallsAfterScanOne, 0)
    assert.equal(notifyCalls, 0)
    assert.equal(routeRemoved, false)
  })
})
