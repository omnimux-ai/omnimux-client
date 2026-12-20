import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createIdentity } from './identity.js'
import { createAccountModelKeyService } from './model-key.js'
import { createTokenStore } from './store.js'
import { createPendingStore } from './pending.js'
import { createAuthDispatcher } from './http-routes.js'
import { createCloudChatRouteSync, OMNIMUX_CLOUD_API_KEY_REF, OMNIMUX_EXPLICIT_API_KEY_REF } from './cloud-chat-sync.js'
import { composeComposerModels } from '../catalog/composer-list.js'

const KEY_1 = 'sk-' + '1'.repeat(48)
const KEY_2 = 'sk-' + '2'.repeat(48)
const KEY_EXPLICIT = 'sk-' + 'e'.repeat(48)

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function mergeLayers(under, over) {
  if (!under || typeof under !== 'object' || Array.isArray(under) || !over || typeof over !== 'object' || Array.isArray(over)) {
    return over
  }
  const merged = { ...under }
  for (const [k, v] of Object.entries(over)) {
    merged[k] = Object.hasOwn(merged, k) ? mergeLayers(merged[k], v) : v
  }
  return merged
}

function applyPathOp(doc, op) {
  const clone = structuredClone(doc && typeof doc === 'object' ? doc : {})
  let cur = clone
  for (let i = 0; i < op.path.length - 1; i += 1) {
    const key = op.path[i]
    if (!cur[key] || typeof cur[key] !== 'object' || Array.isArray(cur[key])) {
      cur[key] = {}
    }
    cur = cur[key]
  }
  const leaf = op.path[op.path.length - 1]
  if (op.op === 'set') cur[leaf] = op.value
  else delete cur[leaf]
  return clone
}

function createHarness({
  baseOmnimux = {
    apiKeyEnv: OMNIMUX_EXPLICIT_API_KEY_REF,
    baseURL: 'https://api.omnimux.ai/v1',
    api: 'openai-completions',
    models: [
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'claude-4.5-sonnet', name: 'Claude 4.5 Sonnet' },
    ],
  },
  userOmnimux = undefined,
  extraProviders = {
    'openai-codex': {
      apiKeyEnv: 'CODEX_TOKEN',
      models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
    },
  },
  initialCreds = [['CODEX_TOKEN', 'codex-oauth']],
} = {}) {
  const homeDir = mkdtempSync(join(tmpdir(), 'omnimux-cloud-chat-'))
  const configDir = mkdtempSync(join(tmpdir(), 'omnimux-cloud-cfg-'))
  const creds = new Map(initialCreds)
  const credSetCalls = []
  const credUnsetCalls = []
  const credentials = {
    resolve: async (ref) => (creds.has(ref) ? { value: creds.get(ref) } : undefined),
    describe: async (ref) => ({ configured: creds.has(ref), writable: true }),
    set: async (ref, value) => {
      credSetCalls.push({ ref, value })
      creds.set(ref, value)
    },
    unset: async (ref) => {
      credUnsetCalls.push(ref)
      creds.delete(ref)
    },
  }

  const base = {
    providers: {
      ...(baseOmnimux ? { omnimux: structuredClone(baseOmnimux) } : {}),
      ...structuredClone(extraProviders),
    },
  }
  let user = userOmnimux === undefined ? {} : { providers: { omnimux: structuredClone(userOmnimux) } }
  let revision = 1
  const settings = {
    describe: () => [{
      ns: 'llm-pi-ai',
      revision,
      base: structuredClone(base),
      user: structuredClone(user),
      value: mergeLayers(base, user),
    }],
    mutate: async (ns, ops, expectedRevision) => {
      assert.equal(ns, 'llm-pi-ai')
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        const err = new Error('SETTINGS_CONFLICT')
        err.code = 'SETTINGS_CONFLICT'
        throw err
      }
      for (const op of ops) {
        user = applyPathOp(user, op)
      }
      revision += 1
    },
    update: async (ns, patch, expectedRevision) => {
      assert.equal(ns, 'llm-pi-ai')
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        const err = new Error('SETTINGS_CONFLICT')
        err.code = 'SETTINGS_CONFLICT'
        throw err
      }
      user = mergeLayers(user, patch)
      revision += 1
    },
  }

  // Faithful PiAiAdapter.listModels double: returns [] on MISSING_CREDENTIAL
  async function piAiListModels(providerId) {
    const descriptor = settings.describe()[0]
    const profile = descriptor.value.providers[providerId]
    if (!profile) return []
    const ref = typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : ''
    if (!ref) return []
    const resolved = await credentials.resolve(ref)
    const token = resolved?.value?.trim()
    if (!token) return [] // MISSING_CREDENTIAL -> []
    return Array.isArray(profile.models) ? profile.models : []
  }

  const store = createTokenStore({ credentials, homeDir, configDir })
  const pending = createPendingStore()

  return {
    homeDir,
    configDir,
    creds,
    credSetCalls,
    credUnsetCalls,
    credentials,
    settings,
    store,
    pending,
    piAiListModels,
    dispose: () => {
      rmSync(homeDir, { recursive: true, force: true })
      rmSync(configDir, { recursive: true, force: true })
    },
  }
}

describe('cloud chat route synchronization', () => {
  it('AC-1 & AC-2: auto-binds best usable sk- key on cloud login and coexists with CLI models without creating keys', async () => {
    const h = createHarness()
    const requests = []
    let postCreateCalls = 0
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      requests.push(`${init.method || 'GET'} ${new URL(target).pathname}${new URL(target).search}`)
      if (target.endsWith('/api/user/device/code')) {
        return jsonRes(200, { success: true, data: { device_code: 'dc-1', user_code: 'UC-1', verification_uri_complete: 'https://omnimux.ai/login', expires_in: 600, interval: 5 } })
      }
      if (target.endsWith('/api/user/device/token')) {
        return jsonRes(200, { success: true, data: { access_token: 'pat-u7', user_id: 7, username: 'ada' } })
      }
      if (target.endsWith('/api/user/self')) {
        return jsonRes(200, { success: true, data: { id: 7, username: 'ada', display_name: 'Ada' } })
      }
      if (target.includes('/api/token/?')) {
        return jsonRes(200, {
          success: true,
          data: [
            { id: 10, name: 'disabled', status: 2, expired_time: -1, remain_quota: 500, unlimited_quota: false },
            { id: 11, name: 'expired', status: 1, expired_time: 1000, remain_quota: 500, unlimited_quota: false },
            { id: 12, name: 'finite-low', status: 1, expired_time: -1, remain_quota: 100, unlimited_quota: false },
            { id: 13, name: 'unlimited', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true },
          ],
        })
      }
      if (target.endsWith('/api/token/13')) {
        return jsonRes(200, { success: true, data: { id: 13, name: 'unlimited', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true } })
      }
      if (target.endsWith('/api/token/13/key') && init.method === 'POST') {
        return jsonRes(200, { success: true, data: { key: KEY_1 } })
      }
      if (target.endsWith('/api/token/12')) {
        return jsonRes(200, { success: true, data: { id: 12, name: 'finite-low', status: 1, expired_time: -1, remain_quota: 100, unlimited_quota: false } })
      }
      if (target.endsWith('/api/token/12/key') && init.method === 'POST') {
        return jsonRes(200, { success: true, data: { key: KEY_2 } })
      }
      if (target.endsWith('/api/token/') && init.method === 'POST') {
        postCreateCalls += 1
        return jsonRes(500, { success: false })
      }
      return jsonRes(404, { success: false })
    }

    try {
      // Before cloud sign-in: omnimux returns [], openai-codex still returns CLI models
      assert.deepEqual(await h.piAiListModels('omnimux'), [])
      assert.deepEqual((await h.piAiListModels('openai-codex')).map((m) => m.id), ['gpt-5.3-codex'])

      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const notified = []
      const syncLogs = []
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
        notifyModelsUpdated: (provider) => notified.push(provider),
        log: (event, detail) => syncLogs.push({ event, detail }),
      })

      const dispatcher = createAuthDispatcher({
        store: h.store,
        pending: h.pending,
        siteBaseUrl: 'https://omnimux.ai',
        identity,
        modelKeys,
        fetcher,
        onCloudAuthChanged: async (reason) => {
          if (reason === 'logout' || reason === 'token-invalid') await sync.clear()
          else if (reason === 'status-logged-in') await sync.syncIfPending()
          else if (reason === 'model-key-selected') await sync.sync({ autoSelect: false, verify: false })
          else await sync.sync({ autoSelect: true, verify: true })
        },
      })

      const loginRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/login' })
      const pollRes = await dispatcher.dispatch({
        method: 'POST',
        url: '/omnimux/auth/poll',
        body: { flow_id: loginRes.body.flow_id },
      })
      assert.equal(pollRes.status, 200)
      assert.equal(pollRes.body.logged_in, true)

      assert.equal(h.creds.get(OMNIMUX_CLOUD_API_KEY_REF), KEY_1)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_CLOUD_API_KEY_REF)
      assert.deepEqual((await h.piAiListModels('omnimux')).map((m) => m.id), ['gemini-3.8-flash', 'claude-4.5-sonnet'])
      assert.deepEqual((await h.piAiListModels('openai-codex')).map((m) => m.id), ['gpt-5.3-codex'])
      assert.equal(postCreateCalls, 0)
      assert.deepEqual(notified, ['omnimux'])
      assert.equal(syncLogs[0]?.event, 'cloud-chat-route-synced')
      assert.equal(syncLogs[0]?.detail?.selectedId, 13)

      // Repeated /status polling must NOT re-list /api/token/ or rewrite credentials when already synced
      const beforeStatusCount = requests.filter((r) => r.includes('/api/token/')).length
      const statusRes = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/auth/status' })
      assert.equal(statusRes.status, 200)
      const pendingProbe = await sync.syncIfPending()
      assert.equal(pendingProbe.ok, true)
      assert.equal(pendingProbe.selectedId, 13)
      assert.equal(pendingProbe.changed, false)
      assert.equal(requests.filter((r) => r.includes('/api/token/')).length, beforeStatusCount)

      // Manual switch in Profile (/omnimux/auth/model-key) updates OMNIMUX_CLOUD_API_KEY to the newly chosen key
      const switchRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/model-key', body: { id: 12 } })
      assert.equal(switchRes.status, 200)
      assert.equal(h.creds.get(OMNIMUX_CLOUD_API_KEY_REF), KEY_2)
      assert.deepEqual((await h.piAiListModels('omnimux')).map((m) => m.id), ['gemini-3.8-flash', 'claude-4.5-sonnet'])

      // Logout clears managed key and restores OMNIMUX_API_KEY without touching CLI routes
      const logoutRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/auth/logout' })
      assert.equal(logoutRes.status, 200)
      assert.equal(h.creds.has(OMNIMUX_CLOUD_API_KEY_REF), false)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_EXPLICIT_API_KEY_REF)
      assert.deepEqual(await h.piAiListModels('omnimux'), [])
      assert.deepEqual((await h.piAiListModels('openai-codex')).map((m) => m.id), ['gpt-5.3-codex'])
    } finally {
      h.dispose()
    }
  })

  it('AC-3: explicit OMNIMUX_API_KEY/OMNIMUX_TOKEN takes precedence, avoids /api/token/, and clears stale managed route', async () => {
    const h = createHarness({
      userOmnimux: { apiKeyEnv: OMNIMUX_CLOUD_API_KEY_REF },
      initialCreds: [
        ['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in'],
        [OMNIMUX_CLOUD_API_KEY_REF, KEY_1],
        ['OMNIMUX_TOKEN', KEY_EXPLICIT],
      ],
    })
    let tokenApiCalls = 0
    const fetcher = async (url) => {
      if (String(url).includes('/api/token')) tokenApiCalls += 1
      return jsonRes(200, { success: true, data: { id: 9, username: 'ada' } })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const res = await sync.sync()
      assert.equal(res.state, 'explicit')
      assert.equal(tokenApiCalls, 0)
      assert.equal(h.creds.has(OMNIMUX_CLOUD_API_KEY_REF), false)
      assert.equal(h.creds.get('OMNIMUX_TOKEN'), KEY_EXPLICIT)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_EXPLICIT_API_KEY_REF)
    } finally {
      h.dispose()
    }
  })

  it('AC-3: refuses foreign baseURL and user-custom apiKeyEnv without mutating provider config', async () => {
    for (const [label, userOmnimux, expectedState] of [
      ['foreign-base-url', { baseURL: 'https://custom-proxy.example.invalid/v1', apiKeyEnv: 'OMNIMUX_API_KEY' }, 'foreign-base-url'],
      ['custom-api-key-env', { apiKeyEnv: 'MY_CUSTOM_GATEWAY_KEY' }, 'custom-api-key-env'],
    ]) {
      const h = createHarness({
        userOmnimux,
        initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in']],
      })
      const fetcher = async (url, init = {}) => {
        const target = String(url)
        if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 7, username: 'ada' } })
        if (target.includes('/api/token/?')) return jsonRes(200, { success: true, data: [{ id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }] })
        if (target.endsWith('/api/token/13')) return jsonRes(200, { success: true, data: { id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 } })
        if (target.endsWith('/api/token/13/key') && init.method === 'POST') return jsonRes(200, { success: true, data: { key: KEY_1 } })
        return jsonRes(404, { success: false })
      }
      try {
        const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
        const modelKeys = createAccountModelKeyService({
          store: h.store,
          identity,
          siteBaseUrl: 'https://omnimux.ai',
          catalogGatewayBaseUrl: 'https://api.omnimux.ai',
          credentials: h.credentials,
          env: {},
          fetcher,
        })
        const sync = createCloudChatRouteSync({
          modelKeys,
          siteBaseUrl: 'https://omnimux.ai',
          catalogGatewayBaseUrl: 'https://api.omnimux.ai',
          getCredentials: () => h.credentials,
          getSettings: () => h.settings,
          getConfigEditor: () => undefined,
        })
        const res = await sync.sync({ verify: true })
        assert.equal(res.state, expectedState, label)
        assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, userOmnimux.apiKeyEnv, label)
        assert.equal(h.creds.has(OMNIMUX_CLOUD_API_KEY_REF), false, label)
      } finally {
        h.dispose()
      }
    }
  })

  it('AC-4: concurrent clear / account-switch fences prevent superseded keys from landing on the route', async () => {
    const h = createHarness({
      initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in']],
    })
    let releaseKeyFetch
    const keyFetchGate = new Promise((resolve) => { releaseKeyFetch = resolve })
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 7, username: 'ada' } })
      if (target.includes('/api/token/?')) return jsonRes(200, { success: true, data: [{ id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }] })
      if (target.endsWith('/api/token/13')) return jsonRes(200, { success: true, data: { id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 } })
      if (target.endsWith('/api/token/13/key') && init.method === 'POST') {
        await keyFetchGate
        return jsonRes(200, { success: true, data: { key: KEY_1 } })
      }
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const inFlight = sync.sync({ verify: true })
      await new Promise((r) => setTimeout(r, 20))
      const cleared = sync.clear()
      await h.store.unset()
      identity.invalidate()
      releaseKeyFetch()

      const [syncResult, clearResult] = await Promise.all([inFlight, cleared])
      assert.equal(syncResult.state, 'superseded')
      assert.equal(clearResult.ok, true)
      assert.equal(h.creds.has(OMNIMUX_CLOUD_API_KEY_REF), false)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_EXPLICIT_API_KEY_REF)
    } finally {
      h.dispose()
    }
  })

  it('AC-4 (offline safety): transient self failure on cold startup preserves already-synced cloud route instead of clearing', async () => {
    const h = createHarness({
      userOmnimux: { apiKeyEnv: OMNIMUX_CLOUD_API_KEY_REF },
      initialCreds: [
        ['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in'],
        [OMNIMUX_CLOUD_API_KEY_REF, KEY_1],
      ],
    })
    const fetcher = async (url) => {
      if (String(url).endsWith('/api/user/self')) return jsonRes(503, { success: false })
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const res = await sync.sync({ verify: false })
      assert.equal(res.state, 'unavailable')
      assert.equal(h.creds.get(OMNIMUX_CLOUD_API_KEY_REF), KEY_1)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_CLOUD_API_KEY_REF)
      assert.deepEqual((await h.piAiListModels('omnimux')).map((m) => m.id), ['gemini-3.8-flash', 'claude-4.5-sonnet'])
    } finally {
      h.dispose()
    }
  })

  it('AC-6: degrades cleanly when zero usable keys exist, never creates cloud keys, and suppresses repeated scans', async () => {
    const h = createHarness({
      userOmnimux: { apiKeyEnv: OMNIMUX_CLOUD_API_KEY_REF },
      initialCreds: [
        ['OMNIMUX_ACCESS_TOKEN', 'pat-no-keys'],
        [OMNIMUX_CLOUD_API_KEY_REF, KEY_1],
      ],
    })
    let tokenListCalls = 0
    let createCalls = 0
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 88, username: 'nokey' } })
      if (target.includes('/api/token/?')) {
        tokenListCalls += 1
        return jsonRes(200, {
          success: true,
          data: [
            { id: 1, name: 'disabled', status: 2, expired_time: -1, remain_quota: 0, unlimited_quota: true },
            { id: 2, name: 'depleted', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: false },
          ],
        })
      }
      if (target.endsWith('/api/token/') && init.method === 'POST') {
        createCalls += 1
        return jsonRes(200, { success: true })
      }
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const first = await sync.sync({ verify: true })
      assert.equal(first.state, 'no-usable-key')
      assert.equal(createCalls, 0)
      assert.equal(h.creds.has(OMNIMUX_CLOUD_API_KEY_REF), false)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_EXPLICIT_API_KEY_REF)

      const callsAfterFirst = tokenListCalls
      const second = await sync.syncIfPending()
      assert.equal(second.state, 'no-usable-key')
      assert.equal(tokenListCalls, callsAfterFirst)

      // Also verify composer model filtering removes jev*/non-streaming & unselectable rows before listing
      const composed = composeComposerModels({
        hubText: [
          { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', executionProfile: { streaming: true } },
          { id: 'gemini-4-argon', label: 'Argon', selectable: false },
          { id: 'jev-decision', label: 'Decision', selectable: false, executionProfile: { streaming: false } },
          { id: 'byok-openai', label: 'BYOK', source: 'custom' },
        ],
        shippedModels: h.settings.describe()[0].value.providers.omnimux.models,
      })
      assert.deepEqual(composed.map((m) => m.id), ['gemini-3.8-flash'])
    } finally {
      h.dispose()
    }
  })

  it('serializes syncIfPending behind in-flight sync without superseding or rescanning /api/token/', async () => {
    const h = createHarness({
      initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in']],
    })
    let listCalls = 0
    let releaseList
    const listGate = new Promise((resolve) => { releaseList = resolve })
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 7, username: 'ada' } })
      if (target.includes('/api/token/?')) {
        listCalls += 1
        await listGate
        return jsonRes(200, { success: true, data: [{ id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }] })
      }
      if (target.endsWith('/api/token/13')) return jsonRes(200, { success: true, data: { id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 } })
      if (target.endsWith('/api/token/13/key') && init.method === 'POST') return jsonRes(200, { success: true, data: { key: KEY_1 } })
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const first = sync.sync({ verify: true })
      await new Promise((r) => setTimeout(r, 20))
      const overlappedPending = sync.syncIfPending()
      releaseList()

      const [firstRes, pendingRes] = await Promise.all([first, overlappedPending])
      assert.equal(firstRes.ok, true)
      assert.equal(firstRes.state, 'cloud')
      assert.equal(firstRes.selectedId, 13)
      assert.equal(pendingRes.ok, true)
      assert.equal(pendingRes.state, 'cloud')
      assert.equal(pendingRes.selectedId, 13)
      assert.equal(pendingRes.changed, false)
      assert.equal(listCalls, 1)
    } finally {
      h.dispose()
    }
  })

  it('preserves existing cloud route when a superseding sync encounters transient unavailability', async () => {
    const h = createHarness({
      userOmnimux: { apiKeyEnv: OMNIMUX_CLOUD_API_KEY_REF },
      initialCreds: [
        ['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in'],
        [OMNIMUX_CLOUD_API_KEY_REF, KEY_1],
      ],
    })
    let selfCalls = 0
    let releaseFirstSelf
    const firstSelfGate = new Promise((resolve) => { releaseFirstSelf = resolve })
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) {
        selfCalls += 1
        if (selfCalls === 1) {
          await firstSelfGate
          return jsonRes(200, { success: true, data: { id: 7, username: 'ada' } })
        }
        return jsonRes(503, { success: false })
      }
      if (target.includes('/api/token/?')) return jsonRes(200, { success: true, data: [{ id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }] })
      if (target.endsWith('/api/token/13/key') && init.method === 'POST') return jsonRes(200, { success: true, data: { key: KEY_1 } })
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const p1 = sync.sync({ verify: true })
      await new Promise((r) => setTimeout(r, 20))
      const p2 = sync.sync({ verify: true })
      releaseFirstSelf()

      const [r1, r2] = await Promise.all([p1, p2])
      assert.equal(r1.state, 'superseded')
      assert.equal(r2.state, 'unavailable')
      assert.equal(h.creds.get(OMNIMUX_CLOUD_API_KEY_REF), KEY_1)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_CLOUD_API_KEY_REF)
    } finally {
      h.dispose()
    }
  })

  it('strips incompatible route-level reasoning when configEditor.edit writes apiKeyEnv alongside heterogeneous models', async () => {
    const h = createHarness({
      baseOmnimux: {
        apiKeyEnv: OMNIMUX_EXPLICIT_API_KEY_REF,
        baseURL: 'https://api.omnimux.ai/v1',
        api: 'openai-completions',
        reasoning: 'max',
        models: [
          { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
          { id: 'seed-evolving', name: 'seed-evolving' },
        ],
      },
      initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-signed-in']],
    })
    let persistedConfig = {
      providers: {
        omnimux: {
          apiKeyEnv: OMNIMUX_EXPLICIT_API_KEY_REF,
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          reasoning: 'max',
          models: [
            { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
            { id: 'seed-evolving', name: 'seed-evolving' },
          ],
        },
      },
    }
    const configEditor = {
      entries: () => [{ options: { id: 'llm-pi-ai', config: structuredClone(persistedConfig) } }],
      edit: async (_entry, change) => {
        persistedConfig = change(
          structuredClone(persistedConfig),
          structuredClone({ providers: persistedConfig.providers }),
        )
      },
    }
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 7, username: 'ada' } })
      if (target.includes('/api/token/?')) return jsonRes(200, { success: true, data: [{ id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 }] })
      if (target.endsWith('/api/token/13')) return jsonRes(200, { success: true, data: { id: 13, status: 1, expired_time: -1, unlimited_quota: true, remain_quota: 0 } })
      if (target.endsWith('/api/token/13/key') && init.method === 'POST') return jsonRes(200, { success: true, data: { key: KEY_1 } })
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => undefined,
        getConfigEditor: () => configEditor,
      })

      const res = await sync.sync({ verify: true })
      assert.equal(res.ok, true)
      assert.equal(res.state, 'cloud')
      assert.equal(persistedConfig.providers.omnimux.apiKeyEnv, OMNIMUX_CLOUD_API_KEY_REF)
      assert.equal(Object.hasOwn(persistedConfig.providers.omnimux, 'reasoning'), false)
    } finally {
      h.dispose()
    }
  })

  it('auto-provisions exactly one default key for 0-key accounts, serializes concurrent syncs, and refuses recreation when all keys are unusable', async () => {
    const h = createHarness({
      initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-zero-key']],
    })
    let rows = []
    let createCalls = 0
    let createdPayload = null
    let nextId = 500
    const fetcher = async (url, init = {}) => {
      const target = String(url)
      if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 91, username: 'fresh' } })
      if (target.includes('/api/token/?')) return jsonRes(200, { success: true, data: { items: rows, total: rows.length } })
      if (target.endsWith('/api/token/') && init.method === 'POST') {
        createCalls += 1
        createdPayload = JSON.parse(String(init.body || '{}'))
        await new Promise((resolve) => setTimeout(resolve, 15))
        rows = [{ id: nextId++, name: createdPayload.name, status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: true }]
        return jsonRes(200, { success: true, message: '' })
      }
      if (/\/api\/token\/\d+$/.test(target)) {
        const id = Number(target.split('/').pop())
        const match = rows.find((item) => item.id === id)
        return match ? jsonRes(200, { success: true, data: match }) : jsonRes(404, { success: false })
      }
      if (/\/api\/token\/\d+\/key$/.test(target) && init.method === 'POST') {
        return jsonRes(200, { success: true, data: { key: KEY_1 } })
      }
      return jsonRes(404, { success: false })
    }
    try {
      const identity = createIdentity({ store: h.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
      const modelKeys = createAccountModelKeyService({
        store: h.store,
        identity,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        credentials: h.credentials,
        env: {},
        fetcher,
      })
      const sync = createCloudChatRouteSync({
        modelKeys,
        siteBaseUrl: 'https://omnimux.ai',
        catalogGatewayBaseUrl: 'https://api.omnimux.ai',
        getCredentials: () => h.credentials,
        getSettings: () => h.settings,
        getConfigEditor: () => undefined,
      })

      const [r1, r2] = await Promise.all([
        modelKeys.resolveChatKey({ verify: false }),
        modelKeys.resolveChatKey({ verify: false }),
      ])
      assert.equal(createCalls, 1)
      assert.deepEqual(createdPayload, {
        name: 'OmniMux Desktop',
        expired_time: -1,
        remain_quota: 0,
        unlimited_quota: true,
        model_limits_enabled: false,
        model_limits: '',
        group: '',
      })
      assert.equal(r1.kind, 'account')
      assert.equal(r2.kind, 'account')
      assert.equal(r1.key, KEY_1)
      assert.equal(r2.key, KEY_1)

      const synced = await sync.sync({ verify: false })
      assert.equal(synced.ok, true)
      assert.equal(synced.state, 'cloud')
      assert.equal(createCalls, 1)
      assert.equal(h.creds.get(OMNIMUX_CLOUD_API_KEY_REF), KEY_1)
      assert.equal(h.settings.describe()[0].value.providers.omnimux.apiKeyEnv, OMNIMUX_CLOUD_API_KEY_REF)

      // All existing keys unusable (disabled / expired / depleted) -> 0 POST /api/token/ calls
      const unusableCases = [
        [{ id: 1, name: 'disabled', status: 2, expired_time: -1, remain_quota: 0, unlimited_quota: true }],
        [{ id: 2, name: 'expired', status: 1, expired_time: 100, remain_quota: 0, unlimited_quota: true }],
        [{ id: 3, name: 'depleted', status: 1, expired_time: -1, remain_quota: 0, unlimited_quota: false }],
      ]
      for (const caseRows of unusableCases) {
        rows = caseRows
        const h2 = createHarness({ initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-unusable']] })
        try {
          const id2 = createIdentity({ store: h2.store, siteBaseUrl: 'https://omnimux.ai', fetcher })
          const mk2 = createAccountModelKeyService({
            store: h2.store,
            identity: id2,
            siteBaseUrl: 'https://omnimux.ai',
            catalogGatewayBaseUrl: 'https://api.omnimux.ai',
            credentials: h2.credentials,
            env: {},
            fetcher,
          })
          const beforeCreate = createCalls
          const res = await mk2.resolveChatKey({ verify: false })
          assert.equal(res.kind, 'no-usable-key')
          assert.equal(createCalls, beforeCreate)
        } finally {
          h2.dispose()
        }
      }

      // 403 on POST /api/token/ degrades to no-usable-key and suppresses repeat scans
      rows = []
      const h403 = createHarness({ initialCreds: [['OMNIMUX_ACCESS_TOKEN', 'pat-no-write']] })
      let deniedListCalls = 0
      let deniedCreateCalls = 0
      const fetcher403 = async (url, init = {}) => {
        const target = String(url)
        if (target.endsWith('/api/user/self')) return jsonRes(200, { success: true, data: { id: 92, username: 'legacy' } })
        if (target.includes('/api/token/?')) {
          deniedListCalls += 1
          return jsonRes(200, { success: true, data: { items: [], total: 0 } })
        }
        if (target.endsWith('/api/token/') && init.method === 'POST') {
          deniedCreateCalls += 1
          return jsonRes(403, { success: false, message: 'forbidden' })
        }
        return jsonRes(404, { success: false })
      }
      try {
        const id403 = createIdentity({ store: h403.store, siteBaseUrl: 'https://omnimux.ai', fetcher: fetcher403 })
        const mk403 = createAccountModelKeyService({
          store: h403.store,
          identity: id403,
          siteBaseUrl: 'https://omnimux.ai',
          catalogGatewayBaseUrl: 'https://api.omnimux.ai',
          credentials: h403.credentials,
          env: {},
          fetcher: fetcher403,
        })
        const sync403 = createCloudChatRouteSync({
          modelKeys: mk403,
          siteBaseUrl: 'https://omnimux.ai',
          catalogGatewayBaseUrl: 'https://api.omnimux.ai',
          getCredentials: () => h403.credentials,
          getSettings: () => h403.settings,
          getConfigEditor: () => undefined,
        })
        const first403 = await sync403.sync({ verify: false })
        assert.equal(first403.state, 'no-usable-key')
        assert.equal(deniedCreateCalls, 1)
        const listAfterFirst = deniedListCalls
        const second403 = await sync403.syncIfPending()
        assert.equal(second403.state, 'no-usable-key')
        assert.equal(deniedListCalls, listAfterFirst)
        assert.equal(deniedCreateCalls, 1)
      } finally {
        h403.dispose()
      }
    } finally {
      h.dispose()
    }
  })
})
