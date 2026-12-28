import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { registerAgentRoutes } from './http.js'
import { parseSettingsSection } from '../settings/schema.js'

function fakeRes() {
  return { status: 0, text: '', writeHead(status) { this.status = status }, end(text) { this.text = text }, body() { return JSON.parse(this.text) } }
}
function fakeReq(method, body, headers = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.headers = headers
  return stream
}
function fakeSettings(initial = {}) {
  let value = parseSettingsSection(initial)
  let revision = 1
  const updates = []
  return {
    updates,
    get value() { return structuredClone(value) },
    get revision() { return revision },
    get: async () => structuredClone(value),
    describe: () => [{ ns: 'omnimux', revision, value: structuredClone(value) }],
    update: async (ns, patch, expectedRevision) => {
      assert.equal(ns, 'omnimux')
      assert.equal(expectedRevision, revision)
      updates.push(structuredClone(patch))
      value = parseSettingsSection(Object.assign({}, value, patch))
      revision += 1
    },
  }
}
function register(deps) {
  const handlers = new Map()
  registerAgentRoutes({ register(route) { handlers.set(route.path, route.handler); return () => handlers.delete(route.path) } }, Object.assign({
    authProbe: async () => ({ state: 'unknown', method: 'none' }),
    getConnection: () => ({ requestRejection: () => undefined }),
    async getComposerCatalog() {
      const ids = deps.llm?.listProviders?.().map((provider) => provider.id)
        ?? ['openai-codex', 'anthropic', 'kimi-coding', 'qwen-cli']
      return {
        default: deps.agentDefaultModel?.currentSelection?.(),
        groups: await Promise.all(ids.map(async (id) => ({ id, models: await deps.llm?.listModels?.(id) ?? [] }))),
      }
    },
  }, deps))
  return handlers
}

const NPM_CLAUDE_PATH = '/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude'
function agentRow(overrides = {}) {
  const id = overrides.id || 'claude'
  return Object.assign({ id, name: id, installed: true, version: '2.1.223 (Claude Code)', models: [], bin: id, binPath: NPM_CLAUDE_PATH }, overrides)
}
function fakeAuthProbe(byId = {}) {
  const seen = []
  const entries = new Map(Object.entries(byId))
  const probe = async (target) => {
    const id = typeof target === 'string' ? target : target?.id
    seen.push(id)
    return Object.assign({}, entries.get(id) || { state: 'unknown', method: 'none' })
  }
  probe.seen = seen
  return probe
}
function withUrl(req, url) { req.url = url; return req }
function deadline(ms, message) {
  return new Promise((unused, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}
function installedProbe(version = '2.1.223') { return async () => ({ installed: true, version }) }
const CROSS_ORIGIN = { origin: 'https://evil.example' }

describe('agent routes', () => {
  it('GET lists scanned agents', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [{ id: 'claude', name: 'Claude Code', installed: true, version: '2.1' }] })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().agents.length, 1)
    assert.equal(res.body().agents[0].installed, true)
  })
  it('select marks a probed agent verified and changes only the text binding', async () => {
    const settings = fakeSettings({ scenarioBindings: { text: { channel: 'official' }, image: { channel: 'byok', provider: 'openai' }, video: { channel: 'byok', provider: 'fal' } } })
    const before = settings.value.scenarioBindings
    const handlers = register({ settings, probe: async () => ({ installed: true, version: '2.1' }) })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().saved, true)
    assert.equal(settings.value.runtimeAgentId, 'claude')
    assert.equal(settings.value.runtimeAgentVerified, true)
    assert.deepEqual(settings.value.scenarioBindings.text, { channel: 'agent' })
    assert.deepEqual(settings.value.scenarioBindings.image, before.image)
    assert.deepEqual(settings.value.scenarioBindings.video, before.video)
    assert.deepEqual(settings.value.scenarioBindings.audio, before.audio)
    assert.deepEqual(settings.value.scenarioBindings.analysis, before.analysis)
    assert.equal(settings.updates.length, 1)
  })
  it('select on a missing binary preserves the previously confirmed choice', async () => {
    const settings = fakeSettings({ runtimeAgentId: 'claude', runtimeAgentVerified: true, scenarioBindings: { text: { channel: 'agent' }, image: { channel: 'byok', provider: 'openai' } } })
    const before = settings.value
    const handlers = register({ settings, probe: async () => ({ installed: false, version: '' }) })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'kimi' }), res)
    assert.equal(res.status, 200)
    assert.deepEqual(res.body(), { ok: false, error: 'not-installed' })
    assert.deepEqual(settings.value, before)
    assert.equal(settings.value.runtimeAgentId, 'claude')
    assert.equal(settings.value.runtimeAgentVerified, true)
    assert.deepEqual(settings.updates, [])
  })
  it('select rejects an unknown agent id', async () => {
    const handlers = register({ settings: fakeSettings() })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'nope' }), res)
    assert.equal(res.status, 400)
  })
  it('GET refuses a cross-origin read (machine fingerprint)', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [{ id: 'claude', name: 'Claude Code', installed: true, version: '2.1' }] })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET', undefined, CROSS_ORIGIN), res)
    assert.equal(res.status, 403)
  })
  it('select refuses a cross-origin write', async () => {
    const settings = fakeSettings()
    const handlers = register({ settings })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude' }, CROSS_ORIGIN), res)
    assert.equal(res.status, 403)
    assert.deepEqual(settings.updates, [])
  })
  it('checkOnly probes installation without changing any saved choice', async () => {
    const settings = fakeSettings({ runtimeAgentId: 'kimi', runtimeAgentVerified: true })
    const before = settings.value
    const probed = []
    const handlers = register({ settings, probe: async (bin) => { probed.push(bin); return { installed: true, version: '2.1' } } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude', checkOnly: true }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().checkType, 'installed-program')
    assert.equal(res.body().saved, false)
    assert.deepEqual(probed, ['claude'])
    assert.deepEqual(settings.value, before)
    assert.deepEqual(settings.updates, [])
  })
  it('late installed probe rejects a revision change without overwriting the newer choice', async () => {
    const settings = fakeSettings()
    const handlers = register({ settings, probe: async () => {
      await settings.update('omnimux', { runtimeAgentId: 'kimi', runtimeAgentVerified: true }, settings.revision)
      return { installed: true, version: '2.1' }
    } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 409)
    assert.equal(settings.value.runtimeAgentId, 'kimi')
    assert.equal(settings.updates.length, 1)
  })
})

describe('agent routes · sign-in state', () => {
  it('GET /omnimux/agents carries auth state and login support per row', async () => {
    const authProbe = fakeAuthProbe({ claude: { state: 'signed-in', method: 'command' }, qwen: { state: 'signed-out', method: 'file' } })
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' }), agentRow({ id: 'qwen' })], authProbe })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), res)
    assert.equal(res.status, 200)
    const claude = res.body().agents.find((row) => row.id === 'claude')
    const qwen = res.body().agents.find((row) => row.id === 'qwen')
    assert.equal(claude.auth.state, 'signed-in')
    assert.equal(claude.auth.method, 'command')
    assert.equal(claude.auth.loginSupported, true)
    assert.equal(qwen.auth.state, 'signed-out')
    assert.equal(qwen.auth.method, 'file')
    assert.equal(qwen.auth.loginSupported, false)
  })
  it('GET /omnimux/agents never probes an agent that is not installed', async () => {
    const authProbe = fakeAuthProbe({ claude: { state: 'signed-in', method: 'command' } })
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' }), agentRow({ id: 'codex', installed: false, version: '' })], authProbe })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), res)
    assert.equal(res.status, 200)
    const codex = res.body().agents.find((row) => row.id === 'codex')
    assert.equal(codex.auth.state, 'unknown')
    assert.equal(codex.auth.method, 'none')
    assert.equal(authProbe.seen.includes('codex'), false)
  })
  it('GET /omnimux/agents reports unknown instead of guessing when the probe fails', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], authProbe: async () => { throw new Error('probe exploded') } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().agents[0].auth.state, 'unknown')
    assert.notEqual(res.body().agents[0].auth.state, 'signed-out')
  })
})

describe('agent routes · update state', () => {
  it('GET /omnimux/agents/updates returns the checker payload', async () => {
    const payload = { checkedAt: 1760000000000, updates: { claude: { state: 'available', current: '2.1.223', latest: '2.1.289', channel: 'npm', installShape: 'npm', supported: true } } }
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], updateCheck: async () => payload })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates'), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().checkedAt, payload.checkedAt)
    assert.equal(res.body().updates.claude.state, 'available')
    assert.equal(res.body().updates.claude.latest, '2.1.289')
    assert.equal(res.body().updates.claude.supported, true)
  })
  it('GET /omnimux/agents/updates forwards ?refresh=1 and only then', async () => {
    const seen = []
    const scans = []
    const handlers = register({
      settings: fakeSettings(),
      scan: async (options) => { scans.push(options); return [agentRow({ id: 'claude' })] },
      updateCheck: async (...args) => { seen.push(args); return { checkedAt: 1, updates: {} } },
    })
    const askedForRefresh = (args) => args.some((arg) => arg && typeof arg === 'object' && Boolean(arg.refresh))
    const plain = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates'), plain)
    assert.equal(seen.length, 1)
    assert.equal(askedForRefresh(seen[0]), false)
    const refreshed = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates?refresh=1'), refreshed)
    assert.equal(seen.length, 2)
    assert.equal(askedForRefresh(seen[1]), true)
    assert.deepEqual(scans, [{ refresh: false, includeModels: false }, { refresh: true, includeModels: false }])
  })
})

describe('agent routes · login', () => {
  it('POST /omnimux/agents/login rejects an unknown agent id', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], probe: installedProbe() })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/login')(fakeReq('POST', { id: 'nope' }), res)
    assert.equal(res.status, 400)
    assert.equal(res.body().ok, false)
    assert.equal(res.body().error, 'unknown-agent')
  })
  it('POST /omnimux/agents/login reports a missing install', async () => {
    let launched = false
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude', installed: false, version: '' })], probe: async () => ({ installed: false, version: '' }), login: async () => { launched = true; return { ok: true, launched: true, mode: 'terminal' } } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/login')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, false)
    assert.equal(res.body().error, 'not-installed')
    assert.equal(launched, false)
  })
  it('POST /omnimux/agents/login launches the CLI login', async () => {
    const launched = []
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], probe: installedProbe(), login: async (target) => { launched.push(typeof target === 'string' ? target : target?.id); return { ok: true, launched: true, mode: 'terminal' } } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/login')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().launched, true)
    assert.deepEqual(launched, ['claude'])
  })
})

describe('agent routes · update', () => {
  it('POST /omnimux/agents/update rejects an unknown agent id', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], probe: installedProbe(), installShape: () => 'npm' })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'nope' }), res)
    assert.equal(res.status, 400)
    assert.equal(res.body().ok, false)
  })
  it('POST /omnimux/agents/update reports a missing install', async () => {
    let ran = false
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude', installed: false, version: '' })], probe: async () => ({ installed: false, version: '' }), installShape: () => 'npm', update: async () => { ran = true; return { ok: true, version: '2.1.289' } } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, false)
    assert.equal(res.body().error, 'not-installed')
    assert.equal(ran, false)
  })
  it('POST /omnimux/agents/update returns the re-probed version', async () => {
    const calls = []
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], probe: installedProbe(), installShape: () => 'npm', update: async (target, options) => { calls.push({ id: typeof target === 'string' ? target : target?.id, options }); return { ok: true, version: '2.1.289 (Claude Code)' } } })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'claude' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().version, '2.1.289 (Claude Code)')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].id, 'claude')
    assert.equal(calls[0].options.shape, 'npm')
  })
  it('POST /omnimux/agents/update refuses a concurrent second call for the same id', async () => {
    let release = null
    let started = null
    const startedPromise = new Promise((resolve) => { started = resolve })
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], probe: installedProbe(), installShape: () => 'npm', update: async () => { started(); await new Promise((resolve) => { release = resolve }); return { ok: true, version: '2.1.289' } } })
    const first = fakeRes()
    const pending = handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'claude' }), first)
    await Promise.race([startedPromise, deadline(2000, 'the update route never reached the injected update seam')])
    const second = fakeRes()
    await handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'claude' }), second)
    assert.equal(second.status, 409)
    assert.equal(second.body().ok, false)
    assert.equal(second.body().error, 'update-in-progress')
    release()
    await pending
    assert.equal(first.status, 200)
    assert.equal(first.body().ok, true)
    assert.equal(first.body().version, '2.1.289')
  })
})

describe('agent routes · same-origin protection on the new routes', () => {
  it('GET /omnimux/agents still refuses a cross-origin read with not-local', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })] })
    const res = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET', undefined, CROSS_ORIGIN), res)
    assert.equal(res.status, 403)
    assert.equal(res.body().error, 'not-local')
  })
  it('GET /omnimux/agents/updates refuses a cross-origin read', async () => {
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], updateCheck: async () => ({ checkedAt: 1, updates: {} }) })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET', undefined, CROSS_ORIGIN), '/omnimux/agents/updates'), res)
    assert.equal(res.status, 403)
    assert.equal(res.body().error, 'not-local')
  })
  it('POST /omnimux/agents/login refuses a cross-origin write', async () => {
    const handlers = register({ settings: fakeSettings(), probe: installedProbe(), login: async () => ({ ok: true, launched: true, mode: 'terminal' }) })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/login')(fakeReq('POST', { id: 'claude' }, CROSS_ORIGIN), res)
    assert.equal(res.status, 403)
    assert.equal(res.body().error, 'not-local')
  })
  it('POST /omnimux/agents/update refuses a cross-origin write', async () => {
    const handlers = register({ settings: fakeSettings(), probe: installedProbe(), installShape: () => 'npm', update: async () => ({ ok: true, version: '2.1.289' }) })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/update')(fakeReq('POST', { id: 'claude' }, CROSS_ORIGIN), res)
    assert.equal(res.status, 403)
    assert.equal(res.body().error, 'not-local')
  })
  it('all Route 1 + Route 2 subscription endpoints refuse cross-origin requests with not-local', async () => {
    const handlers = register({ settings: fakeSettings() })
    for (const [method, routePath] of [
      ['POST', '/omnimux/agents/import-auth'],
      ['POST', '/omnimux/agents/oauth/start'],
      ['GET', '/omnimux/agents/oauth/status'],
      ['POST', '/omnimux/agents/oauth/submit'],
      ['POST', '/omnimux/agents/oauth/cancel'],
      ['POST', '/omnimux/agents/disconnect'],
    ]) {
      const res = fakeRes()
      const req = withUrl(fakeReq(method, method === 'POST' ? { id: 'codex' } : undefined, CROSS_ORIGIN), routePath)
      await handlers.get(routePath)(req, res)
      assert.equal(res.status, 403, routePath)
      assert.equal(res.body().error, 'not-local', routePath)
    }
  })
})

function createFusionHarness({ initialSettings = {}, initialPiAi = {}, initialCreds = [], authImpl = null, liveModelsByProvider = {} } = {}) {
  let omnimuxValue = parseSettingsSection(initialSettings)
  let omnimuxRev = 1
  let piAiRev = 1
  const piAiMap = new Map(Object.entries(structuredClone(initialPiAi)))
  const liveModelsMap = new Map(Object.entries(liveModelsByProvider))
  const credRecords = new Map(initialCreds)
  const defaultSelections = []
  const hubEvents = []
  const snapshotPiAi = () => Object.fromEntries(Array.from(piAiMap.entries(), ([k, v]) => [k, structuredClone(v)]))

  function applySetting(object, operation, [key, ...rest]) {
    const target = new Map(Object.entries(object ?? {}))
    if (rest.length) target.set(key, applySetting(target.get(key), operation, rest))
    else if (operation.op === 'set') target.set(key, structuredClone(operation.value))
    else target.delete(key)
    return Object.fromEntries(target)
  }

  const settings = {
    get omnimuxValue() { return structuredClone(omnimuxValue) },
    get piAiUser() { return snapshotPiAi() },
    get: async (ns) => (ns === 'omnimux' ? structuredClone(omnimuxValue) : { providers: snapshotPiAi() }),
    describe: () => [
      { ns: 'omnimux', revision: omnimuxRev, value: structuredClone(omnimuxValue) },
      { ns: 'llm-pi-ai', revision: piAiRev, base: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' } } }, user: { providers: snapshotPiAi() }, value: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' }, ...snapshotPiAi() } } },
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
    },
    mutate: async (ns, ops, expectedRev) => {
      if (ns === 'omnimux') {
        assert.equal(expectedRev, omnimuxRev)
        const state = settings.describe().find((row) => row.ns === 'omnimux').value
        omnimuxValue = parseSettingsSection(ops.reduce((current, op) => applySetting(current, op, op.path), state))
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
    listModels: async (providerId) => piAiMap.get(providerId)?.models || liveModelsMap.get(providerId) || [],
  }
  const agentDefaultModel = {
    selections: defaultSelections,
    currentSelection: () => defaultSelections.at(-1),
    saveSelection: async (sel) => { defaultSelections.push(sel) },
  }
  const authorization = authImpl || {
    describe: () => ({ methods: [{ id: 'oauth' }] }),
    begin: async () => ({ status: 'authorized' }),
    cancel: () => {},
  }
  const providerForAgent = new Map([['codex', 'openai-codex'], ['claude', 'anthropic'], ['kimi', 'kimi-coding']])
  return { settings, credentials, llm, agentDefaultModel, authorization,
    probeModels: async (id) => liveModelsMap.get(providerForAgent.get(id)) || [],
    hubEvents: { list: hubEvents, emit: (ev) => hubEvents.push(ev) },
  }
}

describe('agent routes · Route 1 + Route 2 subscription fusion', () => {
  it('keeps imported authorization recoverable until the real composer offers its models', async () => {
    const providerId = 'openai-codex'
    const model = { id: 'fixture-chat-model' }
    const grant = { kind: 'grant', payload: { accountId: 'cli-fixture' } }
    const harness = createFusionHarness({ liveModelsByProvider: { 'openai-codex': [model] } })
    let visibleModels = []
    const handlers = register({
      ...harness,
      probe: installedProbe(),
      readCliGrant: () => ({ ok: true, grant }),
      scan: async () => [agentRow({ id: 'codex', models: [model.id], modelsSource: 'live' })],
      getComposerCatalog: async () => ({ groups: [
        { id: providerId, models: visibleModels },
        { id: 'unrelated', models: [{ id: 'different-provider-model' }] },
      ] }),
    })
    const imported = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex', onboarding: true }), imported)
    assert.equal(imported.status, 503)
    assert.equal(imported.body().error, 'composer-models-unavailable')
    assert.equal(harness.credentials.records.has('llm-pi-ai/openai-codex'), true)
    assert.equal(harness.settings.omnimuxValue.runtimeAgentSetupPending, true)
    assert.deepEqual(harness.agentDefaultModel.selections, [])
    const scan = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), scan)
    assert.equal(scan.body().agents[0].subscription.connected, false)
    assert.deepEqual(scan.body().agents[0].models, [])
    assert.deepEqual(scan.body().agents[0].cliModels, [model.id])
    assert.equal(scan.body().agents[0].cliModelsSource, 'live')

    visibleModels = [model]
    const retried = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: true, onboarding: true }), retried)
    assert.equal(retried.body().composerConnected, true)
    assert.deepEqual(retried.body().models, [model.id])
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: providerId, model: model.id }])
  })

  it('keeps the chosen CLI tool when chat authorization comes from Settings', async () => {
    for (const path of ['/omnimux/agents/import-auth', '/omnimux/agents/oauth/start']) {
      const key = 'llm-pi-ai/openai-codex'
      const grant = { kind: 'grant', payload: { accountId: 'fixture' } }
      const harness = createFusionHarness({
        liveModelsByProvider: { 'openai-codex': [{ id: 'chat-model' }] },
        authImpl: {
          describe: () => ({ methods: [{ id: 'oauth' }] }),
          begin: async () => {
            harness.credentials.records.set(key, grant)
            return { status: 'authorized' }
          },
        },
      })
      const handlers = register({ ...harness, probe: installedProbe(), readCliGrant: () => ({ ok: true, grant }) })
      const saved = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen', requireComposer: false, model: '' }), saved)
      assert.equal(saved.body().saved, true)
      assert.equal(harness.settings.omnimuxValue.qwenCliConnected, false)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentUseCli, true)
      const result = fakeRes()
      await handlers.get(path)(fakeReq('POST', { id: 'codex', composerOnly: true }), result)
      assert.equal(result.body().connected, true, path)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentId, 'qwen', path)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, '', path)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentUseCli, true, path)
      assert.ok(harness.settings.omnimuxValue.cliCatalogSources.codex)
    }
  })

  it('requires an installed program for an explicitly local text binding even with a subscription grant', async () => {
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { kind: 'grant', payload: { accountId: 'fixture' } }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'chat-model' }] },
    })
    const handlers = register({ ...harness, probe: async () => ({ installed: false, version: '' }) })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
      id: 'codex', requireComposer: false, model: '',
    }), response)
    assert.deepEqual(response.body(), { ok: false, error: 'not-installed' })
    assert.equal(harness.settings.omnimuxValue.runtimeAgentId, '')
    assert.deepEqual(harness.agentDefaultModel.selections, [])
  })

  it('keeps a selectable current chat default when Settings authorizes or retries without a model choice', async () => {
    const key = 'llm-pi-ai/openai-codex'
    const grant = { kind: 'grant', payload: { accountId: 'fixture' } }
    const chatDefault = { provider: 'openai-codex', model: 'current-chat-model' }
    for (const path of ['/omnimux/agents/import-auth', '/omnimux/agents/oauth/start', '/omnimux/agents/select']) {
      const harness = createFusionHarness({
        initialSettings: { runtimeAgentId: 'codex', runtimeAgentModel: 'first-cli-model', runtimeAgentUseCli: true },
        initialCreds: [[key, grant]],
        liveModelsByProvider: { 'openai-codex': [{ id: 'first-cli-model' }, { id: chatDefault.model }] },
      })
      await harness.agentDefaultModel.saveSelection(chatDefault)
      const handlers = register({ ...harness, probe: installedProbe(), readCliGrant: () => ({ ok: true, grant }) })
      const result = fakeRes()
      await handlers.get(path)(fakeReq('POST', { id: 'codex', composerOnly: true }), result)
      assert.equal(result.body().defaultModel, chatDefault.model, path)
      assert.deepEqual(harness.agentDefaultModel.selections, [chatDefault], path)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, 'first-cli-model', path)
    }
  })

  it('leaves the previous default when an explicit Settings chat model has disappeared', async () => {
    const chatDefault = { provider: 'openai-codex', model: 'current-chat-model' }
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { kind: 'grant', payload: { accountId: 'fixture' } }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'selected-chat-model' }, { id: chatDefault.model }] },
    })
    await harness.agentDefaultModel.saveSelection(chatDefault)
    const handlers = register({ ...harness, probe: async () => ({ installed: false, version: '' }) })
    const withdrawn = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
      id: 'codex', composerOnly: true, model: 'withdrawn-chat-model',
    }), withdrawn)
    assert.equal(withdrawn.status, 422)
    assert.equal(withdrawn.body().error, 'composer-model-unavailable')
    assert.deepEqual(harness.agentDefaultModel.selections, [chatDefault])
    const selected = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
      id: 'codex', composerOnly: true, model: 'selected-chat-model',
    }), selected)
    assert.equal(selected.body().defaultModel, 'selected-chat-model')
    assert.deepEqual(harness.agentDefaultModel.selections.at(-1), { provider: 'openai-codex', model: 'selected-chat-model' })
  })

  it('saves only a currently selectable model for explicitly local text', async () => {
    const selected = 'working-model'
    const harness = createFusionHarness()
    const handlers = register({
      ...harness, probe: installedProbe(), probeModels: async () => [{ id: selected }],
    })
    for (const model of ['retired-model', 'invalid model']) {
      const result = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: false, model }), result)
      assert.equal(result.status, 422)
      assert.equal(result.body().error, 'cli-model-unavailable')
      assert.equal(harness.settings.omnimuxValue.runtimeAgentVerified, false)
    }
    const saved = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
      id: 'codex', requireComposer: false, model: selected,
    }), saved)
    assert.equal(saved.body().saved, true)
    assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, selected)
  })

  it('leaves setup recoverable when saving the default model fails', async () => {
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { kind: 'grant', payload: { accountId: 'oauth-fixture' } }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'chat-model' }] },
    })
    const save = harness.agentDefaultModel.saveSelection
    harness.agentDefaultModel.saveSelection = async () => { throw new Error('fixture write rejection') }
    const handlers = register({ ...harness, probe: installedProbe() })
    const request = { id: 'codex', requireComposer: true, onboarding: true }
    const failed = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', request), failed)
    assert.equal(failed.status, 503)
    assert.equal(failed.body().error, 'composer-default-unavailable')
    assert.equal(harness.settings.omnimuxValue.runtimeAgentSetupPending, true)
    harness.agentDefaultModel.saveSelection = save
    const retried = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', request), retried)
    assert.equal(retried.body().composerConnected, true)
  })

  it('reports a setup settings conflict without changing the previous authorization or default model', async () => {
    const key = 'llm-pi-ai/openai-codex'
    const previousGrant = { kind: 'grant', payload: { accountId: 'previous-account' } }
    const cliGrant = { kind: 'grant', payload: { accountId: 'cli-fixture' } }
    const originalDefault = { provider: 'omnimux', model: 'current-default' }
    const harness = createFusionHarness({
      initialCreds: [[key, previousGrant]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'chat-model' }] },
    })
    await harness.agentDefaultModel.saveSelection(originalDefault)
    harness.settings.update = async () => {
      throw Object.assign(new Error('fixture settings conflict'), { code: 'SETTINGS_CONFLICT' })
    }
    const handlers = register({ ...harness, readCliGrant: () => ({ ok: true, grant: cliGrant }) })
    const imported = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), imported)
    assert.equal(imported.status, 409)
    assert.equal(imported.body().error, 'runtime-settings-conflict')
    assert.deepEqual(harness.credentials.records.get(key), previousGrant)
    assert.deepEqual(harness.agentDefaultModel.selections, [originalDefault])
  })

  it('returns the active OAuth attempt when cancellation arrives during the default model write', async () => {
    const key = 'llm-pi-ai/openai-codex'
    const startedWrite = Promise.withResolvers()
    const finishWrite = Promise.withResolvers()
    const harness = createFusionHarness({
      liveModelsByProvider: { 'openai-codex': [{ id: 'chat-model' }] },
      authImpl: {
        begin: async () => {
          harness.credentials.records.set(key, { kind: 'grant', payload: { accountId: 'fixture-account' } })
          return { status: 'authorized' }
        },
      },
    })
    const save = harness.agentDefaultModel.saveSelection
    harness.agentDefaultModel.saveSelection = async (selection) => {
      startedWrite.resolve()
      await finishWrite.promise
      return save(selection)
    }
    const handlers = register(harness)
    const started = fakeRes()
    try {
      const starting = handlers.get('/omnimux/agents/oauth/start')(fakeReq('POST', { id: 'codex' }), started)
      await Promise.race([startedWrite.promise, deadline(2000, 'the default model write did not start')])
      await starting
      const cancelled = fakeRes()
      await handlers.get('/omnimux/agents/oauth/cancel')(fakeReq('POST', { attemptId: started.body().attemptId }), cancelled)
      assert.equal(cancelled.body().status, 'exchanging')
      assert.equal(cancelled.body().cancelled, false)
      assert.equal(cancelled.body().cancellable, false)
    } finally {
      finishWrite.resolve()
    }
    await new Promise((resolve) => setImmediate(resolve))
    const status = fakeRes()
    const request = withUrl(fakeReq('GET'), `/omnimux/agents/oauth/status?attemptId=${started.body().attemptId}`)
    await handlers.get('/omnimux/agents/oauth/status')(request, status)
    assert.equal(status.body().attempt.status, 'authorized')
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'chat-model' }])
  })

  it('keeps the composer default chosen while a browser OAuth attempt was awaiting the user', async () => {
    const oauth = Promise.withResolvers()
    const settled = Promise.withResolvers()
    const harness = createFusionHarness({
      liveModelsByProvider: { 'openai-codex': [{ id: 'codex-model' }] },
      authImpl: {
        async begin({ interaction, key }) {
          interaction.notify({ message: 'Authorize fixture', url: 'https://example.com/authorize' })
          await oauth.promise
          harness.credentials.records.set(key, { kind: 'grant', payload: { accountId: 'fixture' } })
          return { status: 'authorized' }
        },
      },
    })
    const handlers = register({ ...harness, hubEvents: { emit(event) {
      if (['authorized', 'failed'].includes(event.payload?.status)) settled.resolve(event.payload)
    } } })
    const started = fakeRes()
    try {
      await handlers.get('/omnimux/agents/oauth/start')(fakeReq('POST', { id: 'codex' }), started)
      assert.equal(started.body().status, 'awaiting_user')
      await harness.agentDefaultModel.saveSelection({ provider: 'grok-cli', model: 'grok-model' })
    } finally {
      oauth.resolve()
    }
    const outcome = await Promise.race([settled.promise, deadline(2000, 'OAuth attempt did not settle')])
    assert.equal(outcome.status, 'failed')
    assert.equal(outcome.error, 'runtime-settings-conflict')
    assert.deepEqual(harness.agentDefaultModel.currentSelection(), { provider: 'grok-cli', model: 'grok-model' })
  })

  it('shares only the actual CLI catalogue between setup and the composer after import and reselection', async () => {
    const cases = [
      ['codex', 'openai-codex', 'gpt-6.2-sol'],
      ['claude', 'anthropic', 'claude-test-release'],
      ['kimi', 'kimi-coding', 'kimi-test-release'],
    ]
    for (const [id, providerId, model] of cases) {
      const entries = [{ id: model }, { id: `${model}-other` }]
      const harness = createFusionHarness({
        liveModelsByProvider: Object.fromEntries([[providerId, [{ id: 'bundled-only' }]]]),
      })
      const handlers = register({
        ...harness,
        scan: async () => [agentRow({ id, models: entries.map((entry) => entry.id), modelsSource: 'live' })],
        probe: installedProbe(),
        probeModels: async () => entries,
        readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { type: 'oauth', accountId: id } } }),
      })
      const imported = fakeRes()
      await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id, model }), imported)
      assert.deepEqual(imported.body().models, entries.map((entry) => entry.id), `${id} import`)
      assert.equal(imported.body().defaultModel, model)
      const selected = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id, model }), selected)
      assert.equal(selected.body().defaultModel, model)
      const scanned = fakeRes()
      await handlers.get('/omnimux/agents')(fakeReq('GET'), scanned)
      assert.deepEqual(scanned.body().agents[0].models, (await harness.llm.listModels(providerId)).map((entry) => entry.id))
      assert.deepEqual(scanned.body().agents[0].models, entries.map((entry) => entry.id))
    }
  })

  it('keeps an empty CLI catalogue from importing a grant or activating bundled models', async () => {
    const harness = createFusionHarness()
    const handlers = register({
      ...harness,
      probeModels: async () => [],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { type: 'oauth' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.body().error, 'cli-models-unavailable')
    assert.equal(harness.credentials.records.size, 0)
    assert.deepEqual(harness.settings.piAiUser, {})
  })

  it('keeps both panes empty when the connected host route cannot serve any models', async () => {
    const harness = createFusionHarness({
      initialPiAi: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } },
      initialCreds: [['llm-pi-ai/openai-codex', { kind: 'grant', payload: {} }]],
    })
    const handlers = register({
      ...harness,
      scan: async () => [agentRow({ id: 'codex', models: ['cli-only'], modelsSource: 'live' })],
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), response)
    assert.deepEqual(response.body().agents[0].models, [])
    assert.equal(response.body().agents[0].modelsSource, 'unavailable')
  })

  it('refreshes a subscription on reselection only when it was imported from the matching CLI', async () => {
    const recordKey = 'llm-pi-ai/openai-codex'
    for (const { source, same } of [{ source: 'cli', same: true }, { source: 'cli', same: false },
      { source: 'oauth', same: true }, { source: undefined, same: true }]) {
      const harness = createFusionHarness({
        initialSettings: { cliCatalogSources: { codex: source } },
        initialPiAi: { 'openai-codex': { displayName: 'Codex', transport: 'sse', models: [{ id: 'previous-model' }] } },
        initialCreds: [[recordKey, { kind: 'grant', payload: { type: 'oauth', accountId: 'active-account' } }]],
        liveModelsByProvider: { 'openai-codex': [{ id: 'bundled-only' }] },
      })
      const handlers = register({
        ...harness,
        probe: installedProbe(),
        probeModels: async () => [{ id: 'gpt-6.2-sol' }],
        readCliGrant: () => ({
          ok: true, grant: { kind: 'grant', payload: { accountId: same ? 'active-account' : 'other-account' } },
        }),
      })
      const response = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: 'gpt-6.2-sol' }), response)
      assert.deepEqual(response.body().models, source === 'cli' && same ? ['gpt-6.2-sol'] : ['previous-model'])
      assert.equal(harness.credentials.records.get(recordKey).payload.accountId, 'active-account')
    }
  })

  it('applies a refreshed CLI catalogue, withdraws an empty list, and rediscovers models', async () => {
    const providerId = 'openai-codex'
    const grant = { kind: 'grant', payload: { accountId: 'linked-cli' } }
    const harness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli' } },
      initialPiAi: { 'openai-codex': { displayName: 'Codex', transport: 'sse', models: [{ id: 'retired' }] } },
      initialCreds: [['llm-pi-ai/openai-codex', grant]],
    })
    let ids
    const handlers = register({
      ...harness,
      scan: async () => [agentRow({ id: 'codex', models: ids, modelsSource: ids.length ? 'live' : 'unavailable' })],
      readCliGrant: () => ({ ok: true, grant }),
    })
    for (const available of [['replacement'], [], ['recovered']]) {
      ids = available
      const response = fakeRes()
      await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), response)
      assert.deepEqual(response.body().agents[0].models, available)
      assert.deepEqual((await harness.llm.listModels(providerId)).map(({ id }) => id), available)
      assert.equal(response.body().agents[0].subscription.connected, available.length > 0)
      assert.deepEqual(harness.credentials.records.get('llm-pi-ai/openai-codex'), grant)
    }
    assert.deepEqual(harness.agentDefaultModel.selections, [])
  })

  it('withdraws the connected CLI catalogue after local sign-out', async () => {
    const providerId = 'openai-codex'
    const key = 'llm-pi-ai/openai-codex'
    const grant = { kind: 'grant', payload: { accountId: 'linked-cli' } }
    for (const url of ['/omnimux/agents', '/omnimux/agents?refresh=1']) {
      const harness = createFusionHarness({
        initialSettings: { cliCatalogSources: { codex: 'cli' } },
        initialPiAi: { 'openai-codex': { models: [{ id: 'previous-catalogue-model' }] } },
        initialCreds: [[key, grant]],
      })
      const handlers = register({
        ...harness,
        scan: async () => [agentRow({ id: 'codex', models: [], modelsSource: 'unavailable' })],
        authProbe: async () => ({ state: 'signed-out', method: 'command' }),
        readCliGrant: () => ({ ok: false, reason: 'missing' }),
      })
      const response = fakeRes()
      await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), url), response)
      assert.equal(response.body().agents[0].modelsSource, 'unavailable', url)
      assert.deepEqual(response.body().agents[0].models, [], url)
      assert.deepEqual(await harness.llm.listModels(providerId), [], url)
      assert.deepEqual(harness.credentials.records.get(key), grant, url)
    }
  })

  it('keeps an older account discovery from overwriting a new explicit import', async () => {
    const recordKey = 'llm-pi-ai/openai-codex'
    const accountA = { kind: 'grant', payload: { accountId: 'account-a' } }
    const accountB = { kind: 'grant', payload: { accountId: 'account-b' } }
    const harness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli' } },
      initialPiAi: { 'openai-codex': { models: [{ id: 'initial-a-model' }] } },
      initialCreds: [[recordKey, accountA]],
    })
    let cli = accountA
    const started = Promise.withResolvers()
    const stale = Promise.withResolvers()
    const handlers = register({
      ...harness,
      scan: () => { started.resolve(); return stale.promise },
      readCliGrant: () => ({ ok: true, grant: cli }),
      probeModels: async () => [{ id: 'new-b-model' }],
    })
    const refreshed = fakeRes()
    const pending = handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), refreshed)
    await started.promise
    cli = accountB
    const imported = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), imported)
    assert.equal(imported.body().ok, true)
    stale.resolve([agentRow({ id: 'codex', models: ['stale-a-model'] })])
    await pending
    assert.deepEqual(refreshed.body().agents[0].models, ['new-b-model'])
    assert.deepEqual(harness.settings.piAiUser['openai-codex'].models, [{ id: 'new-b-model' }])
    assert.deepEqual(harness.credentials.records.get(recordKey), accountB)
  })

  it('keeps a late refresh from re-registering a retired model for the same account', async () => {
    const providerId = 'openai-codex'
    const grant = { kind: 'grant', payload: { accountId: 'linked-cli' } }
    const harness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli' } },
      initialPiAi: { 'openai-codex': { models: [{ id: 'retired' }] } },
      initialCreds: [['llm-pi-ai/openai-codex', grant]],
    })
    const started = Promise.withResolvers()
    const retired = Promise.withResolvers()
    let calls = 0
    const handlers = register({
      ...harness,
      scan() {
        calls += 1
        if (calls > 1) return Promise.resolve([agentRow({ id: 'codex', models: [] })])
        started.resolve()
        return retired.promise
      },
      readCliGrant: () => ({ ok: true, grant }),
    })
    const refresh = (response) => handlers.get('/omnimux/agents')(
      withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), response,
    )
    const lateResponse = fakeRes()
    const pending = refresh(lateResponse)
    await started.promise
    const latestResponse = fakeRes()
    await refresh(latestResponse)
    assert.deepEqual(latestResponse.body().agents[0].models, [])
    assert.deepEqual(await harness.llm.listModels(providerId), [])
    retired.resolve([agentRow({ id: 'codex', models: ['retired'] })])
    await pending
    assert.deepEqual(lateResponse.body().agents[0].models, [])
    assert.deepEqual(await harness.llm.listModels(providerId), [])
  })

  it('rejects a CLI import if the account changed during its model probe', async () => {
    const harness = createFusionHarness()
    const started = Promise.withResolvers()
    const cliModels = Promise.withResolvers()
    let accountId = 'account-a'
    const handlers = register({
      ...harness,
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId } } }),
      probeModels: () => { started.resolve(); return cliModels.promise },
    })
    const response = fakeRes()
    const importing = handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    await started.promise
    accountId = 'account-b'
    cliModels.resolve([{ id: 'account-b-model' }])
    await importing
    assert.equal(response.status, 409)
    assert.equal(response.body().error, 'cli-account-changed')
    assert.deepEqual(harness.settings.piAiUser, {})
    assert.equal(harness.credentials.records.size, 0)
  })

  it('restores the original grant and route if CLI registration is unsuccessful', async () => {
    const key = 'llm-pi-ai/openai-codex'
    const oldGrant = { kind: 'grant', payload: { accountId: 'previous-account' } }
    const oldRoute = { displayName: 'Codex existing', transport: 'sse', models: [{ id: 'previous-model' }] }
    for (const wasConnected of [true, false]) {
      const harness = createFusionHarness({
        initialPiAi: wasConnected ? { 'openai-codex': oldRoute } : {},
        initialCreds: wasConnected ? [[key, oldGrant]] : [],
      })
      const handlers = register({
        ...harness,
        llm: { listModels: async () => [] },
        probeModels: async () => [{ id: 'new-catalogue-model' }],
        readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'replacement-account' } } }),
      })
      const response = fakeRes()
      await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
      assert.equal(response.body().error, 'cli-models-not-registered')
      assert.deepEqual(harness.credentials.records.get(key), wasConnected ? oldGrant : undefined)
      assert.deepEqual(harness.settings.piAiUser['openai-codex'], wasConnected ? oldRoute : undefined)
    }
  })

  it('keeps an OAuth grant written while a fresh CLI registration is failing', async () => {
    const recordKey = 'llm-pi-ai/openai-codex'
    const newer = { kind: 'grant', payload: { accountId: 'newer-oauth' } }
    const harness = createFusionHarness()
    const record = harness.credentials.records
    let storedOnDisk
    let modifications = 0
    const modifyRecord = harness.credentials.modifyRecord
    harness.credentials.modifyRecord = async (key, mutate) => {
      modifications += 1
      return modifyRecord(key, mutate)
    }
    // DSH readRecord is an in-memory snapshot. Its queued delete reloads disk first.
    harness.credentials.deleteRecord = async (key) => {
      if (storedOnDisk) record.set(key, storedOnDisk)
      record.delete(key)
      storedOnDisk = undefined
    }
    const handlers = register({
      ...harness,
      llm: { listModels: async () => { storedOnDisk = newer; return [] } },
      probeModels: async () => [{ id: 'new-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.body().error, 'cli-models-not-registered')
    assert.deepEqual(storedOnDisk, newer)
    assert.equal(modifications, 0)
    assert.deepEqual(harness.settings.piAiUser, {})
  })

  it('keeps a grant written by another authorization before the CLI grant commits', async () => {
    const harness = createFusionHarness()
    const key = 'llm-pi-ai/openai-codex'
    const newer = { kind: 'grant', payload: { accountId: 'concurrent-oauth' } }
    const modifyRecord = harness.credentials.modifyRecord
    harness.credentials.modifyRecord = async (recordKey, mutate) => {
      harness.credentials.records.set(key, newer)
      return modifyRecord(recordKey, mutate)
    }
    const handlers = register({
      ...harness,
      probeModels: async () => [{ id: 'cli-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.status, 409)
    assert.deepEqual(harness.credentials.records.get(key), newer)
    assert.deepEqual(harness.settings.piAiUser, {})
    assert.deepEqual(harness.settings.omnimuxValue.cliCatalogSources, {})
  })

  it('restores settings and route when the prepared CLI grant cannot be stored', async () => {
    const harness = createFusionHarness({
      initialSettings: { runtimeAgentId: 'qwen', qwenCliConnected: true, runtimeAgentUseCli: true },
    })
    const previous = harness.settings.omnimuxValue
    const handlers = register({
      ...harness,
      credentials: { ...harness.credentials, async modifyRecord(key, mutate) {
        await mutate(harness.credentials.records.get(key))
        throw new Error('fixture credential storage failed')
      } },
      probeModels: async () => [{ id: 'cli-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.status, 500)
    assert.deepEqual(harness.settings.omnimuxValue, previous)
    assert.deepEqual(harness.settings.piAiUser, {})
    assert.equal(harness.credentials.records.size, 0)
  })

  it('rolls back only the failed CLI binding when another settings write succeeds', async () => {
    const harness = createFusionHarness({ initialSettings: { runtimeAgentId: 'qwen', qwenCliConnected: true } })
    const previous = harness.settings.omnimuxValue
    const handlers = register({
      ...harness,
      credentials: { ...harness.credentials, async modifyRecord(key, mutate) {
        await mutate(harness.credentials.records.get(key))
        const descriptor = harness.settings.describe().find((row) => row.ns === 'omnimux')
        await harness.settings.update('omnimux', { allowOfficialMediaFallback: true }, descriptor.revision)
        throw new Error('fixture credential storage failed')
      } },
      probeModels: async () => [{ id: 'cli-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.status, 500)
    assert.deepEqual(harness.settings.omnimuxValue, { ...previous, allowOfficialMediaFallback: true })
    assert.deepEqual(harness.settings.piAiUser, {})
    assert.equal(harness.credentials.records.size, 0)
  })

  it('restores a prior API text binding when the effective settings retained its provider', async () => {
    const harness = createFusionHarness({ initialSettings: { scenarioBindings: { text: { channel: 'byok', provider: 'custom' } } } })
    const previous = harness.settings.omnimuxValue
    const describe = harness.settings.describe
    // DSH merges fields inside the text binding, retaining the untouched provider.
    harness.settings.describe = () => describe().map((row) => row.ns === 'omnimux' ? {
      ...row,
      value: { ...row.value, scenarioBindings: { ...row.value.scenarioBindings, text: { ...row.value.scenarioBindings.text, provider: 'custom' } } },
    } : row)
    const handlers = register({
      ...harness,
      credentials: { ...harness.credentials, async modifyRecord(key, mutate) {
        await mutate(harness.credentials.records.get(key))
        throw new Error('fixture credential storage failed')
      } },
      probeModels: async () => [{ id: 'cli-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.status, 500)
    assert.deepEqual(harness.settings.omnimuxValue, previous)
    assert.deepEqual(harness.settings.piAiUser, {})
  })

  it('preserves a newer explicit API route when the CLI grant fails to commit', async () => {
    const harness = createFusionHarness()
    const newerRoute = { displayName: 'User configured', apiKeyEnv: 'FIXTURE_API_KEY' }
    const handlers = register({
      ...harness,
      credentials: { ...harness.credentials, async modifyRecord(key, mutate) {
        await mutate(harness.credentials.records.get(key))
        const descriptor = harness.settings.describe().find((row) => row.ns === 'llm-pi-ai')
        await harness.settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', 'openai-codex'], value: newerRoute },
        ], descriptor.revision)
        throw new Error('fixture credential storage failed')
      } },
      probeModels: async () => [{ id: 'cli-catalogue-model' }],
      readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
    assert.equal(response.status, 500)
    assert.deepEqual(harness.settings.piAiUser['openai-codex'], newerRoute)
    assert.deepEqual(harness.settings.omnimuxValue.cliCatalogSources, {})
  })

  it('refuses to bind a concurrent API route with the same model as a CLI subscription', async () => {
    for (const phase of ['registration', 'binding']) {
      const harness = createFusionHarness()
      const models = [{ id: 'shared-model-id' }]
      const newerRoute = { displayName: 'User configured', apiKeyEnv: 'FIXTURE_API_KEY', models }
      const replaceRoute = async () => {
        const descriptor = harness.settings.describe().find((row) => row.ns === 'llm-pi-ai')
        await harness.settings.mutate('llm-pi-ai', [
          { op: 'set', path: ['providers', 'openai-codex'], value: newerRoute },
        ], descriptor.revision)
      }
      const update = harness.settings.update
      harness.settings.update = async (ns, patch, revision) => {
        await update(ns, patch, revision)
        if (phase === 'binding' && ns === 'omnimux') await replaceRoute()
      }
      const handlers = register({
        ...harness,
        llm: { listModels: async () => {
          if (phase === 'registration') await replaceRoute()
          return models
        } },
        probeModels: async () => models,
        readCliGrant: () => ({ ok: true, grant: { kind: 'grant', payload: { accountId: 'from-cli' } } }),
      })
      const response = fakeRes()
      await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
      assert.equal(response.status, 409, phase)
      assert.equal(response.body().error, 'api-key-route-exists', phase)
      assert.equal(harness.credentials.records.size, 0, phase)
      assert.deepEqual(harness.settings.piAiUser['openai-codex'], newerRoute, phase)
      assert.deepEqual(harness.settings.omnimuxValue.cliCatalogSources, {}, phase)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentVerified, false, phase)
    }
  })

  it('reports a conflict when the API route takes over during the credential commit', async () => {
    const key = 'llm-pi-ai/openai-codex'
    const cliGrant = { kind: 'grant', payload: { accountId: 'from-cli' } }
    const previousGrant = { kind: 'grant', payload: { accountId: 'previous-account' } }
    for (const previouslyLinked of [true, false]) {
      const harness = createFusionHarness({
        initialSettings: { cliCatalogSources: previouslyLinked ? { codex: 'oauth' } : {} },
        initialCreds: previouslyLinked ? [[key, previousGrant]] : [],
      })
      const models = [{ id: 'shared-model-id' }]
      const newerRoute = { displayName: 'User configured', apiKeyEnv: 'FIXTURE_API_KEY', models }
      const modifyRecord = harness.credentials.modifyRecord
      harness.credentials.modifyRecord = async (recordKey, mutate) => modifyRecord(recordKey, async (current) => {
        const next = await mutate(current)
        if (next === cliGrant) {
          const descriptor = harness.settings.describe().find((row) => row.ns === 'llm-pi-ai')
          await harness.settings.mutate('llm-pi-ai', [
            { op: 'set', path: ['providers', 'openai-codex'], value: newerRoute },
          ], descriptor.revision)
        }
        return next
      })
      const handlers = register({ ...harness, probeModels: async () => models, readCliGrant: () => ({ ok: true, grant: cliGrant }) })
      const response = fakeRes()
      await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), response)
      assert.equal(response.status, 409)
      assert.equal(response.body().error, 'api-key-route-exists')
      assert.deepEqual(harness.settings.piAiUser['openai-codex'], newerRoute)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentVerified, false)
      assert.deepEqual(harness.credentials.records.get(key), previouslyLinked ? previousGrant : cliGrant)
      assert.equal(harness.settings.omnimuxValue.cliCatalogSources.codex, previouslyLinked ? 'oauth' : 'cli')
    }
  })

  it('refuses to reconnect Qwen when a disconnect completed during model discovery', async () => {
    const harness = createFusionHarness({ initialSettings: { qwenCliConnected: true, runtimeAgentId: 'qwen' } })
    const started = Promise.withResolvers()
    const catalog = Promise.withResolvers()
    const handlers = register({
      ...harness,
      llm: { listProviders: () => [{ id: 'qwen-cli' }] },
      probe: installedProbe(),
      probeModels: () => { started.resolve(); return catalog.promise },
    })
    const selected = fakeRes()
    const pending = handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen' }), selected)
    await started.promise
    const disconnected = fakeRes()
    await handlers.get('/omnimux/agents/disconnect')(fakeReq('POST', { id: 'qwen' }), disconnected)
    catalog.resolve([{ id: 'fixture-chat(openai)' }])
    await pending
    assert.equal(disconnected.body().connected, false)
    assert.equal(selected.status, 409)
    assert.equal(harness.settings.omnimuxValue.qwenCliConnected, false)
    assert.deepEqual(harness.agentDefaultModel.selections, [])
  })

  async function verifyLocalCliChat(id, providerId, otherId) {
    const idBefore = 'codex'
    const modelBefore = 'retained-local-model'
    const settings = fakeSettings({
      runtimeAgentId: idBefore, runtimeAgentUseCli: true, runtimeAgentModel: modelBefore,
      localCliChatAgents: [otherId], qwenCliConnected: true,
    })
    const cliModel = `${id}-test-model (account)`
    const models = [{ id: cliModel, name: 'Account model' }]
    let authState = 'signed-in'
    let catalogReady = id !== 'antigravity'
    let selected = { provider: 'deepseek', model: 'current-default' }
    const notifications = []
    const handlers = register({
      settings,
      probe: installedProbe(),
      probeModels: async () => models,
      authProbe: async () => ({ state: authState, method: 'acp' }),
      scan: async () => [agentRow({ id, models: [cliModel], modelsSource: 'live' })],
      llm: { listProviders: () => [{ id: providerId }] },
      getComposerCatalog: async () => ({
        default: selected,
        groups: catalogReady && settings.value.localCliChatAgents.includes(id) ? [{ id: providerId, models }] : [],
      }),
      agentDefaultModel: {
        currentSelection: () => selected,
        saveSelection: async (choice) => { selected = choice },
      },
      notifyLlmModelsUpdated: (provider) => notifications.push(provider),
    })

    const before = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), before)
    assert.equal(before.body().agents[0].subscription.usesLocalCli, true)
    assert.equal(before.body().agents[0].subscription.connected, false)
    assert.deepEqual(before.body().agents[0].cliModels, [cliModel])

    const connect = async (model = cliModel) => {
      const res = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
        id, model, requireComposer: true, composerOnly: true,
      }), res)
      return res
    }
    if (!catalogReady) {
      const pending = await connect()
      assert.equal(pending.status, 503)
      assert.equal(pending.body().error, 'composer-models-unavailable')
      assert.deepEqual(selected, { provider: 'deepseek', model: 'current-default' })
      assert.ok(settings.value.localCliChatAgents.includes(id))
      catalogReady = true
    }
    const connected = await connect()
    assert.equal(connected.status, 200, connected.text)
    assert.equal(connected.body().composerConnected, true)
    assert.deepEqual(selected, { provider: providerId, model: cliModel })
    assert.equal(settings.value.runtimeAgentId, idBefore)
    assert.equal(settings.value.runtimeAgentModel, modelBefore)
    assert.ok(notifications.includes(providerId))

    const withdrawn = await connect('withdrawn-test-model')
    assert.equal(withdrawn.status, 422)
    assert.deepEqual(selected, { provider: providerId, model: cliModel })

    authState = 'signed-out'
    const countBeforeLogout = notifications.length
    const signedOut = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), signedOut)
    assert.equal(signedOut.body().agents[0].subscription.connected, false)
    assert.equal(signedOut.body().agents[0].subscription.routeConfigured, true)
    assert.deepEqual(signedOut.body().agents[0].cliModels, [])
    assert.equal(signedOut.body().agents[0].cliModelsSource, 'unavailable')
    assert.deepEqual(notifications.slice(countBeforeLogout), [providerId])

    const wrongLocalSave = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id, requireComposer: false }), wrongLocalSave)
    assert.equal(wrongLocalSave.status, 409)
    assert.equal(settings.value.runtimeAgentId, idBefore)

    const signedOutConnect = await connect()
    assert.equal(signedOutConnect.status, 409)
    assert.equal(signedOutConnect.body().error, 'authorization-required')
    assert.deepEqual(selected, { provider: providerId, model: cliModel })

    const disconnected = fakeRes()
    await handlers.get('/omnimux/agents/disconnect')(fakeReq('POST', { id }), disconnected)
    assert.equal(disconnected.status, 200, disconnected.text)
    assert.deepEqual(settings.value.localCliChatAgents, [otherId])
    assert.equal(settings.value.qwenCliConnected, true)
    assert.equal(settings.value.runtimeAgentModel, modelBefore)
  }

  it('uses the actual composer catalog and keeps the local tool independent for cursor', () =>
    verifyLocalCliChat('cursor', 'cursor-cli', 'grok'))
  it('uses the actual composer catalog and keeps the local tool independent for antigravity', () =>
    verifyLocalCliChat('antigravity', 'antigravity-cli', 'cursor'))
  it('uses the actual composer catalog and keeps the local tool independent for grok', () =>
    verifyLocalCliChat('grok', 'grok-cli', 'antigravity'))

  it('keeps a later chat default when an older connection resumes after validation', async () => {
    for (const race of ['catalog', 'cli', 'composer-selection', 'composer-reselected', 'composer-confirmed']) {
      const start = Promise.withResolvers()
      const resume = Promise.withResolvers()
      const settings = fakeSettings({ localCliChatAgents: ['cursor', 'grok'] })
      const grok = { provider: 'grok-cli', model: 'grok-model' }
      const previous = { provider: 'unrelated', model: 'original' }
      const groups = ['cursor', 'grok'].map((id) => ({ id: id + '-cli', models: [{ id: id + '-model' }] }))
      let current = race === 'cli' ? grok : previous
      let firstCatalog = true
      let defaultRevision = 0
      let notifyComposerSelection = () => {}
      const describe = settings.describe
      const entry = { options: { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model' } }
      settings.describe = () => [...describe(), { ns: entry.options.id, revision: defaultRevision, value: current }]
      const editor = {
        entries: () => [entry],
        async edit(target, change) {
          assert.equal(target, entry)
          const next = change(current)
          if (JSON.stringify(next) !== JSON.stringify(current)) defaultRevision++
          current = next
        },
      }
      const agentDefaultModel = { currentSelection: () => current, saveSelection: (selection) => editor.edit(entry, () => selection) }
      const handlers = register({
        settings,
        probe: installedProbe(),
        authProbe: async () => ({ state: 'signed-in' }),
        llm: { listProviders: () => groups },
        async probeModels(id) {
          if (id === 'cursor' && race === 'cli') {
            start.resolve()
            await resume.promise
          }
          return [{ id: id + '-model' }]
        },
        async getComposerCatalog() {
          if (firstCatalog && race !== 'cli') {
            firstCatalog = false
            start.resolve()
            await resume.promise
          }
          return { groups, default: current }
        },
        agentDefaultModel,
        getComposerDefaultEditor: () => editor,
        onComposerSelection: (changed) => { notifyComposerSelection = changed },
      })
      const select = async (id) => {
        const response = fakeRes()
        await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id, composerOnly: true, model: id + '-model' }), response)
        return response
      }
      const earlier = select('cursor')
      try {
        await start.promise
        if (race === 'composer-selection') await agentDefaultModel.saveSelection(grok)
        else if (race === 'composer-reselected') {
          await agentDefaultModel.saveSelection(grok)
          await agentDefaultModel.saveSelection(previous)
        } else if (race === 'composer-confirmed') {
          notifyComposerSelection()
          await agentDefaultModel.saveSelection(previous)
          assert.equal(defaultRevision, 0, 'the composer confirmation made no configuration change')
        } else assert.equal((await select('grok')).status, 200, race)
      } finally {
        resume.resolve()
      }
      const stale = await earlier
      assert.equal(stale.status, 409, race)
      assert.equal(stale.body().error, 'runtime-settings-conflict', race)
      assert.deepEqual(current, ['composer-reselected', 'composer-confirmed'].includes(race) ? previous : grok, race)
    }
  })

  it('uses the live DSH provider scope for chat readiness even while another catalog is blocked', async () => {
    const stalled = Promise.withResolvers()
    const model = 'grok-model'
    const providerId = 'grok-cli'
    const groups = [{ id: providerId, models: [{ id: model, name: 'Fixture Grok' }] }]
    const reads = []
    let aggregateReads = 0
    let current = { provider: 'unrelated', model: 'original' }
    const llm = {
      listProviders: () => [...groups, { id: 'antigravity-cli' }],
      async listModels(id) {
        reads.push(id)
        if (id === 'antigravity-cli') await stalled.promise
        return groups.find((group) => group.id === id)?.models ?? []
      },
      async resolveModelInfo(id, selected) { reads.push([id, selected]) },
    }
    const handlers = register({
      settings: fakeSettings({ localCliChatAgents: ['antigravity'] }),
      probe: installedProbe(),
      authProbe: async () => ({ state: 'signed-in' }),
      probeModels: async () => [...groups[0].models, { id: 'withdrawn-sibling', name: 'Withdrawn' }],
      llm,
      getComposerLlm: () => llm,
      async getComposerCatalog() {
        aggregateReads++
        await llm.listModels('antigravity-cli')
        return { groups, default: current }
      },
      refreshLiveLlmSnapshot: () => stalled.promise,
      agentDefaultModel: {
        currentSelection: () => current,
        saveSelection: async (selection) => { current = selection },
      },
    })
    const connected = fakeRes()
    try {
      await Promise.race([
        handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'grok', composerOnly: true, model }), connected),
        deadline(1000, 'Grok connection waited for an unrelated catalog'),
      ])
    } finally {
      stalled.resolve()
    }
    assert.equal(connected.status, 200, connected.text)
    assert.equal(connected.body().composerConnected, true)
    assert.deepEqual(current, { provider: providerId, model })
    assert.deepEqual(reads, [providerId, [providerId, model]])
    assert.equal(aggregateReads, 0)
  })

  it('checks the expected default inside the profile write queue before saving a CLI default', async () => {
    for (const updateValues of [true, false]) {
      const listing = Promise.withResolvers()
      const resume = Promise.withResolvers()
      const grokWrite = Promise.withResolvers()
      const releaseGrokWrite = Promise.withResolvers()
      const cursorQueued = Promise.withResolvers()
      const grok = { provider: 'grok-cli', model: 'grok-model' }
      const entry = { options: { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model' } }
      const providerId = 'cursor-cli'
      const models = [{ id: 'cursor-model', name: 'Fixture Cursor' }]
      let current = { provider: providerId, model: models[0].id, reasoningEffort: 'fixture-effort' }
      const laterSelection = updateValues ? grok : current
      let notifyComposerSelection = () => {}
      let defaultRevision = 0
      let writes = 0
      let queuedWrite = Promise.resolve()
      const settings = fakeSettings({ localCliChatAgents: ['cursor'] })
      const describe = settings.describe
      settings.describe = () => [...describe(), { ns: entry.options.id, revision: defaultRevision, value: current }]
      const editor = {
        entries: () => [entry],
        edit(target, change) {
          assert.equal(target, entry)
          const write = ++writes
          if (write === 2) cursorQueued.resolve()
          const update = queuedWrite.then(async () => {
            const next = change(current)
            if (write === 1) {
              grokWrite.resolve()
              await releaseGrokWrite.promise
            }
            if (JSON.stringify(next) !== JSON.stringify(current)) defaultRevision++
            current = next
          })
          queuedWrite = update.catch(() => {})
          return update
        },
      }
      const defaults = { currentSelection: () => current, saveSelection: (selection) => editor.edit(entry, () => selection) }
      const handlers = register({
        settings,
        probe: installedProbe(),
        authProbe: async () => ({ state: 'signed-in' }),
        probeModels: async () => models,
        llm: { listProviders: () => [{ id: providerId }] },
        async getComposerCatalog() {
          listing.resolve()
          await resume.promise
          return { default: current, groups: [{ id: providerId, models }] }
        },
        agentDefaultModel: defaults,
        getComposerDefaultEditor: () => editor,
        onComposerSelection: (changed) => { notifyComposerSelection = changed },
      })
      const response = fakeRes()
      const selecting = handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'cursor', composerOnly: true, model: models[0].id }), response)
      await listing.promise
      const directComposerSave = defaults.saveSelection(laterSelection)
      try {
        await grokWrite.promise
        resume.resolve()
        const entered = await Promise.race([
          cursorQueued.promise.then(() => true),
          selecting.then(() => false),
          deadline(1000, 'the CLI default write did not enter the profile queue'),
        ])
        assert.equal(entered, true, 'an already-selected model still needs the shared write lock')
        if (!updateValues) notifyComposerSelection()
      } finally {
        releaseGrokWrite.resolve()
      }
      await Promise.all([selecting, directComposerSave])
      assert.equal(response.status, 409)
      assert.equal(response.body().error, 'runtime-settings-conflict')
      assert.deepEqual(current, laterSelection)
    }
  })

  it('rejects a retired model selected during CLI onboarding before changing settings', async () => {
    const settings = fakeSettings({ runtimeAgentId: 'codex', runtimeAgentModel: 'previous-local' })
    const original = { provider: 'deepseek', model: 'previous-default' }
    let selection = { ...original }
    const providerId = 'cursor-cli'
    const models = [{ id: 'catalog-model-still-available' }]
    const handlers = register({
      settings,
      probe: installedProbe(),
      probeModels: async () => models,
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
      llm: { listProviders: () => [{ id: providerId }] },
      getComposerCatalog: async () => ({ groups: [{ id: providerId, models }] }),
      agentDefaultModel: { currentSelection: () => selection, saveSelection: async (choice) => { selection = choice } },
    })
    const result = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', {
      id: 'cursor', requireComposer: true, onboarding: true, model: 'withdrawn-model-picked-in-setup',
    }), result)
    assert.equal(result.status, 422, result.text)
    assert.equal(result.body().error, 'composer-model-unavailable')
    assert.deepEqual(settings.updates, [])
    assert.deepEqual(selection, original)
  })

  it('reads one composer catalog for all configured CLI cards in a scan', async () => {
    const ids = ['cursor', 'antigravity', 'grok']
    const settings = fakeSettings({ localCliChatAgents: ids })
    let reads = 0
    const handlers = register({
      settings,
      scan: async () => ids.map((id) => agentRow({ id, models: [id + '-model'] })),
      authProbe: async () => ({ state: 'signed-in', method: 'acp' }),
      getComposerCatalog: async () => {
        reads++
        return { groups: ids.map((id) => ({ id: id + '-cli', models: [{ id: id + '-model' }] })) }
      },
    })
    const result = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), result)
    assert.ok(result.body().agents.every(({ subscription }) => subscription.connected))
    assert.equal(reads, 1)
  })

  it('connects Qwen using its opaque CLI model ID and releases only the host route on disconnect', async () => {
    const harness = createFusionHarness()
    const cliModel = 'fixture-chat(openai)'
    const notifications = []
    const handlers = register({
      ...harness,
      llm: { listProviders: () => [{ id: 'qwen-cli' }], listModels: async () => [{ id: cliModel }] },
      probe: installedProbe(),
      probeModels: async () => [{ id: cliModel }],
      scan: async () => [agentRow({ id: 'qwen', models: [cliModel], modelsSource: 'live' })],
      notifyLlmModelsUpdated: (provider) => notifications.push(provider),
    })
    const response = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen', model: cliModel }), response)
    assert.equal(response.body().providerId, 'qwen-cli')
    assert.deepEqual(response.body().models, [cliModel])
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'qwen-cli', model: cliModel }])
    assert.equal(harness.settings.omnimuxValue.qwenCliConnected, true)
    assert.deepEqual(notifications, ['qwen-cli'])
    const scan = fakeRes()
    await handlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), scan)
    assert.deepEqual(scan.body().agents[0].subscription.liveModels, [cliModel])
    assert.deepEqual(notifications, ['qwen-cli', 'qwen-cli'])
    const disconnected = fakeRes()
    await handlers.get('/omnimux/agents/disconnect')(fakeReq('POST', { id: 'qwen' }), disconnected)
    assert.equal(disconnected.body().connected, false)
    assert.equal(harness.settings.omnimuxValue.qwenCliConnected, false)
    assert.equal(harness.settings.omnimuxValue.scenarioBindings.text.channel, 'pending')
    assert.equal(harness.credentials.records.size, 0)
  })

  it('keeps the explicitly saved Qwen tool when disconnecting main chat', async () => {
    const selected = 'fixture-chat(openai)'
    const harness = createFusionHarness({
      initialSettings: { runtimeAgentId: 'qwen', qwenCliConnected: true, runtimeAgentUseCli: true, runtimeAgentModel: selected },
    })
    const handlers = register(harness)
    const response = fakeRes()
    await handlers.get('/omnimux/agents/disconnect')(fakeReq('POST', { id: 'qwen' }), response)
    assert.equal(response.body().connected, false)
    assert.equal(harness.settings.omnimuxValue.qwenCliConnected, false)
    assert.equal(harness.settings.omnimuxValue.runtimeAgentId, 'qwen')
    assert.equal(harness.settings.omnimuxValue.runtimeAgentUseCli, true)
    assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, selected)
  })

  it('POST /omnimux/agents/import-auth imports Codex grant, sets transport=sse, binds default model, and never leaks tokens', async () => {
    const SENTINEL = 'SENTINEL-CODEX-TOKEN-88412'
    const harness = createFusionHarness({
      liveModelsByProvider: { 'openai-codex': [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }] },
    })
    const handlers = register({
      ...harness,
      scan: async () => [agentRow({ id: 'codex', name: 'Codex' })],
      inspectCliCredential: () => ({ supported: true, importable: true, source: 'file', reason: 'file' }),
      readCliGrant: () => ({
        ok: true,
        source: 'file',
        expiresAt: 1_900_000_000_000,
        grant: {
          kind: 'grant',
          payload: { type: 'oauth', access: SENTINEL, refresh: `${SENTINEL}-rt`, expires: 1_900_000_000_000, accountId: 'acct-1' },
        },
      }),
    })

    const res = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), res)
    assert.equal(res.status, 200)
    const body = res.body()
    assert.equal(body.ok, true)
    assert.equal(body.connected, true)
    assert.equal(body.source, 'cli-import')
    assert.equal(body.providerId, 'openai-codex')
    assert.deepEqual(body.models, ['gpt-6.1-sol'])
    assert.equal(body.defaultModel, 'gpt-6.1-sol')
    assert.equal(res.text.includes(SENTINEL), false)
    assert.equal(harness.credentials.records.get('llm-pi-ai/openai-codex').payload.access, SENTINEL)
    assert.deepEqual(harness.settings.piAiUser['openai-codex'], {
      displayName: 'Codex', transport: 'sse', models: [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }],
    })
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'gpt-6.1-sol' }])
    assert.equal(harness.settings.omnimuxValue.runtimeAgentId, 'codex')

    // GET /omnimux/agents now reports connected + live models
    const scanRes = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), scanRes)
    const codex = scanRes.body().agents[0]
    assert.equal(codex.subscription.connected, true)
    assert.deepEqual(codex.models, ['gpt-6.1-sol'])
    assert.equal(codex.modelsSource, 'live')

    // Disconnect removes credential + keyless route
    const discRes = fakeRes()
    await handlers.get('/omnimux/agents/disconnect')(fakeReq('POST', { id: 'codex' }), discRes)
    assert.equal(discRes.status, 200)
    assert.equal(discRes.body().ok, true)
    assert.equal(discRes.body().connected, false)
    assert.equal(discRes.body().routeRemoved, true)
    assert.equal(harness.credentials.records.has('llm-pi-ai/openai-codex'), false)
    assert.equal('openai-codex' in harness.settings.piAiUser, false)
  })

  it('POST /omnimux/agents/import-auth returns 409 when an explicit apiKeyEnv route already exists and fallbackOAuth for keyring', async () => {
    const conflictHarness = createFusionHarness({
      initialPiAi: { anthropic: { displayName: 'Anthropic API', apiKeyEnv: 'ANTHROPIC_API_KEY' } },
    })
    const conflictHandlers = register({
      ...conflictHarness,
      readCliGrant: () => ({ ok: true, source: 'file', expiresAt: 0, grant: { kind: 'grant', payload: { type: 'oauth' } } }),
    })
    const conflictRes = fakeRes()
    await conflictHandlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'claude' }), conflictRes)
    assert.equal(conflictRes.status, 409)
    assert.equal(conflictRes.body().error, 'api-key-route-exists')

    const keyringHarness = createFusionHarness()
    const keyringHandlers = register({
      ...keyringHarness,
      readCliGrant: () => ({ ok: false, reason: 'keyring-or-external' }),
    })
    const keyringRes = fakeRes()
    await keyringHandlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'claude' }), keyringRes)
    assert.equal(keyringRes.status, 200)
    assert.equal(keyringRes.body().ok, false)
    assert.equal(keyringRes.body().error, 'keyring-or-external')
    assert.equal(keyringRes.body().fallbackOAuth, true)
  })

  it('Route 1 OAuth HTTP endpoints drive start -> status -> manual submit -> authorized route activation', async () => {
    let capturedCode = ''
    const harness = createFusionHarness({
      liveModelsByProvider: { anthropic: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] },
      authImpl: {
        describe: () => ({ methods: [{ id: 'oauth' }] }),
        begin: async ({ interaction }) => {
          interaction.notify({ message: 'Authorize', url: 'https://claude.ai/oauth/authorize?x=1' })
          capturedCode = await interaction.prompt({ kind: 'text', message: 'Paste code' })
          harness.credentials.records.set('llm-pi-ai/anthropic', { kind: 'grant', payload: { type: 'oauth' } })
          return { status: 'authorized' }
        },
        cancel: () => {},
      },
    })
    const handlers = register({ ...harness })

    const startRes = fakeRes()
    await handlers.get('/omnimux/agents/oauth/start')(fakeReq('POST', { id: 'claude', mode: 'copy_code' }), startRes)
    assert.equal(startRes.status, 200)
    const started = startRes.body()
    assert.equal(started.ok, true)
    assert.equal(started.status, 'awaiting_user')
    assert.ok(started.pendingPrompt?.promptId)

    const submitRes = fakeRes()
    await handlers.get('/omnimux/agents/oauth/submit')(fakeReq('POST', {
      attemptId: started.attemptId,
      promptId: started.pendingPrompt.promptId,
      value: 'my-auth-code',
    }), submitRes)
    assert.equal(submitRes.status, 200)
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(capturedCode, 'my-auth-code')

    const statusRes = fakeRes()
    await handlers.get('/omnimux/agents/oauth/status')(withUrl(fakeReq('GET'), `/omnimux/agents/oauth/status?attemptId=${started.attemptId}`), statusRes)
    assert.equal(statusRes.status, 200)
    assert.equal(statusRes.body().attempt.status, 'authorized')
    assert.equal(statusRes.body().attempt.connected, true)
    assert.deepEqual(harness.settings.piAiUser.anthropic, { displayName: 'Claude' })
  })

  it('POST /omnimux/agents/select succeeds without local binary when subscription credential is already stored', async () => {
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { kind: 'grant', payload: { type: 'oauth' } }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }] },
    })
    const handlers = register({
      ...harness,
      probe: async () => ({ installed: false, version: '' }),
    })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().checkType, 'subscription-oauth')
    assert.equal(res.body().composerConnected, true)
    assert.equal(res.body().providerId, 'openai-codex')
    assert.deepEqual(harness.settings.piAiUser['openai-codex'], { displayName: 'Codex', transport: 'sse' })
  })

  it('POST /omnimux/agents/import-auth rejects a stale cross-agent model id and persists the validated defaultModel', async () => {
    const harness = createFusionHarness({
      liveModelsByProvider: { anthropic: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] },
    })
    const handlers = register({
      ...harness,
      scan: async () => [agentRow({ id: 'claude', name: 'Claude Code' })],
      readCliGrant: () => ({
        ok: true,
        source: 'file',
        expiresAt: 1_900_000_000_000,
        grant: { kind: 'grant', payload: { type: 'oauth', access: 'tok', refresh: 'ref', expires: 1_900_000_000_000 } },
      }),
    })
    const res = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'claude', model: 'gpt-6.1-sol' }), res)
    assert.equal(res.status, 200)
    assert.equal(res.body().ok, true)
    assert.equal(res.body().defaultModel, 'claude-sonnet-4-6')
    assert.equal(harness.settings.omnimuxValue.runtimeAgentId, 'claude')
    assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, 'claude-sonnet-4-6')
  })

  it('GET /omnimux/agents and POST /omnimux/agents/select sync stale Codex and rotated Claude/Kimi CLI grants without dropping CLI-owned routes', async () => {
    const now = Date.now()
    const staleCodex = { kind: 'grant', payload: { type: 'oauth', access: 'codex-old', refresh: 'codex-rt-old', expires: now - 60_000, accountId: 'acct-1' } }
    const freshCodex = { kind: 'grant', payload: { type: 'oauth', access: 'codex-new', refresh: 'codex-rt-new', expires: now + 600_000, accountId: 'acct-1' } }
    const otherCodex = { kind: 'grant', payload: { type: 'oauth', access: 'codex-other', refresh: 'codex-rt-other', expires: now + 900_000, accountId: 'acct-2' } }
    const staleClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-old', refresh: 'claude-rt-old', expires: now - 60_000 } }
    const freshClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-new', refresh: 'claude-rt-new', expires: now + 600_000 } }
    const staleKimi = { kind: 'grant', payload: { type: 'oauth', access: 'kimi-old', refresh: 'kimi-rt-old', expires: now - 60_000 } }
    const freshKimi = { kind: 'grant', payload: { type: 'oauth', access: 'kimi-new', refresh: 'kimi-rt-new', expires: now + 600_000 } }

    // 1. Default GET /omnimux/agents heals stale Codex + rotated Claude/Kimi grants.
    const scanHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli', claude: 'cli', kimi: 'cli' } },
      initialPiAi: {
        'openai-codex': { displayName: 'Codex', transport: 'sse', models: [{ id: 'gpt-6.3-astra' }] },
        anthropic: { displayName: 'Claude', models: [{ id: 'claude-sonnet-4-6' }] },
        'kimi-coding': { displayName: 'Kimi Code', models: [{ id: 'k3' }] },
      },
      initialCreds: [
        ['llm-pi-ai/openai-codex', staleCodex],
        ['llm-pi-ai/anthropic', staleClaude],
        ['llm-pi-ai/kimi-coding', staleKimi],
      ],
    })
    const cliByAgent = new Map([['codex', freshCodex], ['claude', freshClaude], ['kimi', freshKimi]])
    const scanHandlers = register({
      ...scanHarness,
      scan: async () => [
        agentRow({ id: 'codex', models: ['gpt-6.3-astra'], modelsSource: 'live' }),
        agentRow({ id: 'claude', name: 'Claude Code', models: ['claude-sonnet-4-6'], modelsSource: 'live' }),
        agentRow({ id: 'kimi', name: 'Kimi CLI', models: ['k3'], modelsSource: 'live' }),
      ],
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
      readCliGrant: (id) => ({ ok: true, grant: cliByAgent.get(id) }),
    })
    const getRes = fakeRes()
    await scanHandlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents'), getRes)
    assert.equal(getRes.status, 200)
    assert.deepEqual(scanHarness.credentials.records.get('llm-pi-ai/openai-codex'), freshCodex)
    assert.deepEqual(scanHarness.credentials.records.get('llm-pi-ai/anthropic'), freshClaude)
    assert.deepEqual(scanHarness.credentials.records.get('llm-pi-ai/kimi-coding'), freshKimi)
    assert.ok(scanHarness.settings.piAiUser['openai-codex'])
    assert.ok(scanHarness.settings.piAiUser.anthropic)
    assert.ok(scanHarness.settings.piAiUser['kimi-coding'])

    // 2. ?refresh=1 keeps rotated Claude/Kimi routes active with refreshed grants.
    const rotatedClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-rot', refresh: 'claude-rt-rot', expires: now + 900_000 } }
    cliByAgent.set('claude', rotatedClaude)
    const refreshRes = fakeRes()
    await scanHandlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), refreshRes)
    assert.equal(refreshRes.status, 200)
    assert.deepEqual(scanHarness.credentials.records.get('llm-pi-ai/anthropic'), rotatedClaude)
    assert.ok(scanHarness.settings.piAiUser.anthropic)

    // 3. POST /omnimux/agents/select syncs stale Codex grant, ignores cross-account CLI grant, and never touches oauth routes.
    const selectHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'cli' } },
      initialPiAi: { 'openai-codex': { displayName: 'Codex', transport: 'sse', models: [{ id: 'gpt-6.3-astra' }] } },
      initialCreds: [['llm-pi-ai/openai-codex', staleCodex]],
    })
    let selectCli = freshCodex
    const selectHandlers = register({
      ...selectHarness,
      probe: installedProbe(),
      probeModels: async () => [{ id: 'gpt-6.3-astra' }],
      readCliGrant: () => ({ ok: true, grant: selectCli }),
    })
    const selRes = fakeRes()
    await selectHandlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: 'gpt-6.3-astra' }), selRes)
    assert.equal(selRes.status, 200)
    assert.deepEqual(selectHarness.credentials.records.get('llm-pi-ai/openai-codex'), freshCodex)

    selectCli = otherCodex
    const crossRes = fakeRes()
    await selectHandlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: 'gpt-6.3-astra' }), crossRes)
    assert.equal(crossRes.status, 200)
    assert.deepEqual(selectHarness.credentials.records.get('llm-pi-ai/openai-codex'), freshCodex)

    const oauthHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { codex: 'oauth' } },
      initialPiAi: { 'openai-codex': { displayName: 'Codex', transport: 'sse', models: [{ id: 'gpt-6.3-astra' }] } },
      initialCreds: [['llm-pi-ai/openai-codex', staleCodex]],
    })
    const oauthHandlers = register({
      ...oauthHarness,
      probe: installedProbe(),
      probeModels: async () => [{ id: 'gpt-6.3-astra' }],
      readCliGrant: () => ({ ok: true, grant: freshCodex }),
    })
    const oauthRes = fakeRes()
    await oauthHandlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: 'gpt-6.3-astra' }), oauthRes)
    assert.equal(oauthRes.status, 200)
    assert.deepEqual(oauthHarness.credentials.records.get('llm-pi-ai/openai-codex'), staleCodex)

    // 4. Stored-fresher Claude/Kimi route is kept active (never dropped by sameCliAccount token mismatch).
    const fresherClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-newer', refresh: 'claude-rt-newer', expires: now + 1_200_000 } }
    const olderClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-older', refresh: 'claude-rt-older', expires: now + 300_000 } }
    const fresherHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { claude: 'cli' } },
      initialPiAi: { anthropic: { displayName: 'Claude', models: [{ id: 'claude-sonnet-4-6' }] } },
      initialCreds: [['llm-pi-ai/anthropic', fresherClaude]],
    })
    const fresherHandlers = register({
      ...fresherHarness,
      scan: async () => [agentRow({ id: 'claude', name: 'Claude Code', models: ['claude-sonnet-4-6'], modelsSource: 'live' })],
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
      readCliGrant: () => ({ ok: true, grant: olderClaude }),
    })
    const fresherRes = fakeRes()
    await fresherHandlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), fresherRes)
    assert.equal(fresherRes.status, 200)
    assert.deepEqual(fresherHarness.credentials.records.get('llm-pi-ai/anthropic'), fresherClaude)
    assert.ok(fresherHarness.settings.piAiUser.anthropic)

    // 5. Mid-scan Claude rotation during ?refresh=1 syncs new tokens without dropping the route.
    let midScanClaude = freshClaude
    const midScanHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { claude: 'cli' } },
      initialPiAi: { anthropic: { displayName: 'Claude', models: [{ id: 'claude-sonnet-4-6' }] } },
      initialCreds: [['llm-pi-ai/anthropic', staleClaude]],
    })
    const midScanHandlers = register({
      ...midScanHarness,
      scan: async () => {
        midScanClaude = { kind: 'grant', payload: { type: 'oauth', access: 'claude-mid', refresh: 'claude-rt-mid', expires: now + 1_500_000 } }
        return [agentRow({ id: 'claude', name: 'Claude Code', models: ['claude-stale-scan'], modelsSource: 'live' })]
      },
      authProbe: async () => ({ state: 'signed-in', method: 'command' }),
      readCliGrant: () => ({ ok: true, grant: midScanClaude }),
    })
    const midScanRes = fakeRes()
    await midScanHandlers.get('/omnimux/agents')(withUrl(fakeReq('GET'), '/omnimux/agents?refresh=1'), midScanRes)
    assert.equal(midScanRes.status, 200)
    assert.deepEqual(midScanHarness.credentials.records.get('llm-pi-ai/anthropic'), midScanClaude)
    assert.ok(midScanHarness.settings.piAiUser.anthropic)
    assert.deepEqual(midScanHarness.settings.piAiUser.anthropic.models, [{ id: 'claude-sonnet-4-6' }])

    // 6. POST /omnimux/agents/select syncs rotated Claude/Kimi grants cleanly.
    const claudeSelectHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { claude: 'cli' } },
      initialPiAi: { anthropic: { displayName: 'Claude', models: [{ id: 'claude-sonnet-4-6' }] } },
      initialCreds: [['llm-pi-ai/anthropic', staleClaude]],
    })
    const claudeSelectHandlers = register({
      ...claudeSelectHarness,
      probe: installedProbe(),
      probeModels: async () => [{ id: 'claude-sonnet-4-6' }],
      readCliGrant: () => ({ ok: true, grant: freshClaude }),
    })
    const claudeSelRes = fakeRes()
    await claudeSelectHandlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude', model: 'claude-sonnet-4-6' }), claudeSelRes)
    assert.equal(claudeSelRes.status, 200)
    assert.deepEqual(claudeSelectHarness.credentials.records.get('llm-pi-ai/anthropic'), freshClaude)

    // 7. POST /omnimux/agents/select preserves a stored-fresher Claude grant and route without 409.
    const claudeFresherSelectHarness = createFusionHarness({
      initialSettings: { cliCatalogSources: { claude: 'cli' } },
      initialPiAi: { anthropic: { displayName: 'Claude', models: [{ id: 'claude-sonnet-4-6' }] } },
      initialCreds: [['llm-pi-ai/anthropic', fresherClaude]],
    })
    const claudeFresherSelectHandlers = register({
      ...claudeFresherSelectHarness,
      probe: installedProbe(),
      probeModels: async () => [{ id: 'claude-sonnet-4-6' }],
      readCliGrant: () => ({ ok: true, grant: olderClaude }),
    })
    const claudeFresherSelRes = fakeRes()
    await claudeFresherSelectHandlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'claude', model: 'claude-sonnet-4-6' }), claudeFresherSelRes)
    assert.equal(claudeFresherSelRes.status, 200)
    assert.deepEqual(claudeFresherSelectHarness.credentials.records.get('llm-pi-ai/anthropic'), fresherClaude)
    assert.ok(claudeFresherSelectHarness.settings.piAiUser.anthropic)
  })
})
