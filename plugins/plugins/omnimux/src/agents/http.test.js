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

  it('can restore CLI default model without discarding an omitted model preference', async () => {
    const settings = fakeSettings({ runtimeAgentId: 'qwen', runtimeAgentModel: 'qwen-plus' })
    const handlers = register({ settings, probe: installedProbe() })
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen' }), fakeRes())
    assert.equal(settings.value.runtimeAgentModel, 'qwen-plus')
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen', model: '' }), fakeRes())
    assert.equal(settings.value.runtimeAgentModel, '')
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
    const handlers = register({ settings: fakeSettings(), scan: async () => [agentRow({ id: 'claude' })], updateCheck: async (...args) => { seen.push(args); return { checkedAt: 1, updates: {} } } })
    const askedForRefresh = (args) => args.some((arg) => arg && typeof arg === 'object' && Boolean(arg.refresh))
    const plain = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates'), plain)
    assert.equal(seen.length, 1)
    assert.equal(askedForRefresh(seen[0]), false)
    const refreshed = fakeRes()
    await handlers.get('/omnimux/agents/updates')(withUrl(fakeReq('GET'), '/omnimux/agents/updates?refresh=1'), refreshed)
    assert.equal(seen.length, 2)
    assert.equal(askedForRefresh(seen[1]), true)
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

function createFusionHarness({ initialPiAi = {}, initialCreds = [], authImpl = null, liveModelsByProvider = {} } = {}) {
  let omnimuxValue = parseSettingsSection({})
  let omnimuxRev = 1
  let piAiRev = 1
  const piAiMap = new Map(Object.entries(structuredClone(initialPiAi)))
  const liveModelsMap = new Map(Object.entries(liveModelsByProvider))
  const credRecords = new Map(initialCreds)
  const defaultSelections = []
  const hubEvents = []
  const snapshotPiAi = () => Object.fromEntries(Array.from(piAiMap.entries(), ([k, v]) => [k, structuredClone(v)]))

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
      if (next === undefined) credRecords.delete(key)
      else credRecords.set(key, next)
    },
    deleteRecord: async (key) => { credRecords.delete(key) },
  }
  const composer = {
    getCatalog: async () => ({
      groups: [...liveModelsMap].map(([id, models]) => ({ id, models })),
      default: defaultSelections.at(-1),
    }),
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
  return { settings, credentials, composer, getComposerCatalog: () => composer.getCatalog(), agentDefaultModel, authorization, hubEvents: { list: hubEvents, emit: (ev) => hubEvents.push(ev) } }
}

describe('agent routes · Route 1 + Route 2 subscription fusion', () => {


  it('allows an installed CLI tool choice even when its subscription catalog is empty', async () => {
    const harness = createFusionHarness({ initialCreds: [['llm-pi-ai/openai-codex', { fixture: true }]] })
    let catalogReads = 0
    harness.composer.getCatalog = async () => { catalogReads += 1; return { groups: [] } }
    const handlers = register({ ...harness, probe: installedProbe() })
    const custom = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: 'cli-custom' }), custom)
    assert.equal(custom.body().saved, true)
    const defaults = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: '' }), defaults)
    assert.equal(defaults.body().saved, true)
    assert.equal(defaults.body().composerConnected, false)
    assert.equal(harness.settings.describe().find(({ ns }) => ns === 'omnimux').value.runtimeAgentModel, '')
    assert.equal(catalogReads, 0)
    assert.deepEqual(harness.agentDefaultModel.selections, [])
  })

  it('can set the chat default without overwriting the installed CLI tool model', async () => {
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { fixture: true }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'chat-only-fixture' }] },
    })
    const handlers = register({ ...harness, probe: installedProbe(), scan: async () => [agentRow({ id: 'codex' })] })
    for (const model of ['', 'cli-only-fixture']) {
      const saved = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model }), saved)
      assert.equal(saved.body().saved, true)
      const chat = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: true, composerOnly: true }), chat)
      assert.equal(chat.body().composerConnected, true)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, model)
      const scan = fakeRes()
      await handlers.get('/omnimux/agents')(fakeReq('GET'), scan)
      assert.equal(scan.body().agents[0].subscription.isChatDefault, true)
    }
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'chat-only-fixture' }])
  })

  it('reports a failed default-model write and lets chat connection retry without reauthorizing', async () => {
    const harness = createFusionHarness({
      initialCreds: [['llm-pi-ai/openai-codex', { fixture: true }]],
      liveModelsByProvider: { 'openai-codex': [{ id: 'fixture-chat-model' }] },
    })
    const save = harness.agentDefaultModel.saveSelection
    harness.agentDefaultModel.saveSelection = async () => { throw new Error('fixture write failure') }
    const handlers = register({ ...harness, probe: installedProbe() })
    const request = { id: 'codex', requireComposer: true, onboarding: true }
    const failed = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', request), failed)
    assert.equal(failed.status, 503)
    assert.equal(failed.body().error, 'composer-default-unavailable')
    assert.equal(failed.body().composerConnected === true, false)
    assert.deepEqual(harness.agentDefaultModel.selections, [])
    assert.equal(harness.settings.omnimuxValue.runtimeAgentSetupPending, true)

    harness.agentDefaultModel.saveSelection = save
    const retried = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', request), retried)
    assert.equal(retried.body().composerConnected, true)
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'fixture-chat-model' }])
  })

  it('preserves the local CLI preference during initial chat-only import or OAuth', async () => {
    for (const path of ['/omnimux/agents/import-auth', '/omnimux/agents/oauth/start']) {
      const recordKey = 'llm-pi-ai/openai-codex'
      const harness = createFusionHarness({
        liveModelsByProvider: { 'openai-codex': [{ id: 'chat-fixture' }] },
        authImpl: {
          describe: () => ({ methods: [{ id: 'oauth' }] }),
          begin: async () => {
            harness.credentials.records.set(recordKey, { fixture: true })
            return { status: 'authorized' }
          },
        },
      })
      const handlers = register({ ...harness, probe: installedProbe(), readCliGrant: () => ({ ok: true, grant: { fixture: true } }) })
      const saved = fakeRes()
      await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', model: '' }), saved)
      assert.equal(saved.body().saved, true)

      const authorized = fakeRes()
      await handlers.get(path)(fakeReq('POST', { id: 'codex', composerOnly: true }), authorized)
      assert.equal(authorized.body().connected, true)
      assert.equal(harness.settings.omnimuxValue.runtimeAgentModel, '')
      assert.equal(harness.settings.omnimuxValue.runtimeAgentSetupPending, false)
      assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'chat-fixture' }])
    }
  })

  it('does not change the composer default if a newer tool choice wins during catalog loading', async () => {
    const harness = createFusionHarness({ initialCreds: [['llm-pi-ai/openai-codex', { fixture: true }]] })
    const catalogRead = Promise.withResolvers()
    const catalogReady = Promise.withResolvers()
    harness.composer.getCatalog = () => {
      catalogRead.resolve()
      return catalogReady.promise
    }
    const handlers = register({ ...harness, probe: installedProbe() })
    const older = fakeRes()
    const olderRequest = handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: true }), older)
    await catalogRead.promise
    const newer = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'qwen', model: 'qwen-plus' }), newer)
    catalogReady.resolve({ groups: [{ id: 'openai-codex', models: [{ id: 'fixture-chat-model' }] }] })
    await olderRequest

    assert.equal(newer.body().saved, true)
    assert.equal(older.status, 409)
    assert.equal(harness.settings.describe().find(({ ns }) => ns === 'omnimux').value.runtimeAgentId, 'qwen')
    assert.deepEqual(harness.agentDefaultModel.selections, [])
  })

  async function checkConflictCanRetry(mode) {
    const recordKey = 'llm-pi-ai/openai-codex'
    const harness = createFusionHarness({
      liveModelsByProvider: { 'openai-codex': [{ id: 'fixture-chat-model' }] },
      authImpl: {
        describe: () => ({ methods: [{ id: 'oauth' }] }),
        begin: async () => {
          harness.credentials.records.set(recordKey, { fixture: true })
          return { status: 'authorized' }
        },
      },
    })
    const update = harness.settings.update
    harness.settings.update = async (namespace, patch, revision) => {
      if (namespace === 'omnimux') throw Object.assign(new Error('revision conflict'), { code: 'SETTINGS_CONFLICT' })
      return update(namespace, patch, revision)
    }
    const handlers = register({
      ...harness,
      probe: installedProbe(),
      readCliGrant: () => ({ ok: true, grant: { fixture: true } }),
    })

    const result = fakeRes()
    const route = mode === 'cli-import' ? '/omnimux/agents/import-auth' : '/omnimux/agents/oauth/start'
    await handlers.get(route)(fakeReq('POST', { id: 'codex' }), result)
    const body = result.body()
    assert.equal(body.error, 'runtime-settings-conflict')
    assert.equal(body.connected === true, false)
    if (mode === 'cli-import') assert.equal(result.status, 409)
    else assert.equal(body.status, 'failed')
    assert.equal(harness.credentials.records.has(recordKey), true)
    assert.deepEqual(harness.agentDefaultModel.selections, [])

    harness.settings.update = update
    const retried = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: true }), retried)
    assert.equal(retried.body().composerConnected, true)
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'fixture-chat-model' }])
  }

  it('keeps CLI import authorization retryable after a settings conflict', async () => {
    await checkConflictCanRetry('cli-import')
  })

  it('keeps OAuth authorization retryable after a settings conflict', async () => {
    await checkConflictCanRetry('oauth')
  })

  it('keeps imported sign-in recoverable until the composer has a live model', async () => {
    const harness = createFusionHarness()
    let models = []
    harness.composer.getCatalog = async () => ({ groups: [
      { id: 'openai-codex', models },
      { id: 'unrelated', models: [{ id: 'another-model' }] },
    ] })
    const handlers = register({
      ...harness,
      scan: async () => [agentRow({ id: 'codex', models: ['cli-only-preset'] })],
      probe: async () => ({ installed: true, version: 'codex fixture' }),
      readCliGrant: () => ({ ok: true, grant: { fixture: true } }),
    })

    const imported = fakeRes()
    await handlers.get('/omnimux/agents/import-auth')(fakeReq('POST', { id: 'codex' }), imported)
    assert.equal(imported.body().ok, false, 'saving authorization must not complete composer setup')
    assert.equal(imported.body().error, 'composer-models-unavailable')
    assert.equal(harness.agentDefaultModel.selections.length, 0)

    const pending = fakeRes()
    await handlers.get('/omnimux/agents')(fakeReq('GET'), pending)
    const subscription = pending.body().agents[0].subscription
    assert.equal(subscription.credentialStored, true)
    assert.equal(subscription.connected, false, 'CLI model hints must not count as composer models')

    models = [{ id: 'fixture-chat-model', name: 'Fixture chat model' }]
    const retried = fakeRes()
    await handlers.get('/omnimux/agents/select')(fakeReq('POST', { id: 'codex', requireComposer: true }), retried)
    assert.equal(retried.body().composerConnected, true)
    assert.deepEqual(retried.body().models, ['fixture-chat-model'])
    assert.deepEqual(harness.agentDefaultModel.selections, [{ provider: 'openai-codex', model: 'fixture-chat-model' }])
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
    assert.deepEqual(harness.settings.piAiUser['openai-codex'], { displayName: 'Codex', transport: 'sse' })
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
})
