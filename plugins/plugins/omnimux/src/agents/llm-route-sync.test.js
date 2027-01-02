import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  describeSettingsCached,
  markSettingsEventBacked,
  unmarkSettingsEventBacked,
} from '../settings/describe-cache.js'
import {
  activateSubscriptionRoute,
  byokPiAiApiFor,
  byokPiAiRouteId,
  deactivateSubscriptionRoute,
  isCliOwnedSubscriptionRoute,
  reconcileSubscriptionRoutes,
  removeByokTextRoute,
  syncByokTextRoute,
  syncLocalCliGrant,
} from './llm-route-sync.js'

function createFakePiAiSettings(initialUserProviders = {}, { failFirstMutateConflict = false, omnimuxValue = {} } = {}) {
  let revision = 1
  let conflictRemaining = failFirstMutateConflict ? 1 : 0
  const baseProviders = {
    omnimux: {
      displayName: 'OmniMux',
      api: 'openai-completions',
      baseURL: 'https://api.omnimux.ai/v1',
      apiKeyEnv: 'OMNIMUX_API_KEY',
      models: [{ id: 'gemini-3.8-flash' }],
    },
  }
  const userProviders = structuredClone(initialUserProviders)

  const effectiveProviders = () => ({ ...baseProviders, ...userProviders })

  return {
    get revision() { return revision },
    get userProviders() { return structuredClone(userProviders) },
    get baseProviders() { return structuredClone(baseProviders) },
    describe: () => [
      { ns: 'omnimux', revision: 1, value: structuredClone(omnimuxValue) },
      {
        ns: 'llm-pi-ai',
        revision,
        base: { providers: structuredClone(baseProviders) },
        user: { providers: structuredClone(userProviders) },
        value: { providers: effectiveProviders() },
      },
    ],
    mutate: async (ns, ops, expectedRevision) => {
      assert.equal(ns, 'llm-pi-ai')
      if (conflictRemaining > 0) {
        conflictRemaining -= 1
        revision += 1
        throw Object.assign(new Error('revision conflict'), { code: 'SETTINGS_CONFLICT' })
      }
      assert.equal(expectedRevision, revision)
      for (const op of ops) {
        const [section, key] = op.path
        assert.equal(section, 'providers')
        if (op.op === 'set') userProviders[key] = structuredClone(op.value)
        else if (op.op === 'unset') delete userProviders[key]
      }
      revision += 1
    },
  }
}

function createFakeCredentials(records = []) {
  const store = new Map(records)
  return {
    store,
    describeRecord: async (key) => ({ configured: store.has(key) }),
    readRecord: async (key) => store.get(key),
    deleteRecord: async (key) => { store.delete(key) },
  }
}

describe('llm-route-sync · subscription routes', () => {

  it('aborts route activation if OAuth is cancelled during the final credential read', async () => {
    const controller = new AbortController()
    const credentialRead = Promise.withResolvers()
    const credentialReady = Promise.withResolvers()
    let reads = 0
    const operation = activateSubscriptionRoute({
      settings: createFakePiAiSettings(),
      credentials: {
        describeRecord: async () => {
          if (++reads === 1) return { configured: true }
          credentialRead.resolve()
          return credentialReady.promise
        },
      },
      llm: { listModels: async () => [{ id: 'fixture-chat-model' }] },
      agentId: 'codex',
      signal: controller.signal,
    })
    await credentialRead.promise
    controller.abort()
    credentialReady.resolve({ configured: true })
    await assert.rejects(operation, { name: 'AbortError' })
  })

  it('activates openai-codex with transport=sse, preserves providers.omnimux, and returns the ready default model', async () => {
    const settings = createFakePiAiSettings({}, { failFirstMutateConflict: true })
    const credentials = createFakeCredentials([['llm-pi-ai/openai-codex', { kind: 'grant', payload: { type: 'oauth' } }]])
    const llm = {
      listModels: async (providerId) => providerId === 'openai-codex'
        ? [{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' }, { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }]
        : [],
    }

    const res = await activateSubscriptionRoute({
      settings,
      credentials,
      llm,
      agentId: 'codex',
    })

    assert.equal(res.ok, true)
    assert.equal(res.providerId, 'openai-codex')
    assert.equal(res.defaultModel, 'gpt-6.2-sol')
    assert.deepEqual(res.models, ['gpt-5.6-sol', 'gpt-6.2-sol'])
    assert.deepEqual(settings.userProviders['openai-codex'], { displayName: 'Codex', transport: 'sse' })
    assert.equal(settings.baseProviders.omnimux.apiKeyEnv, 'OMNIMUX_API_KEY')
  })

  it('refuses activation when credential record is missing and never writes empty route', async () => {
    const settings = createFakePiAiSettings()
    const credentials = createFakeCredentials()
    const res = await activateSubscriptionRoute({
      settings,
      credentials,
      agentId: 'codex',
    })
    assert.deepEqual(res, { ok: false, error: 'credential-missing', providerId: 'openai-codex' })
    assert.deepEqual(settings.userProviders, {})
  })

  it('refuses to overwrite an existing explicit apiKeyEnv route on anthropic', async () => {
    const settings = createFakePiAiSettings({
      anthropic: { displayName: 'Anthropic API', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    })
    const credentials = createFakeCredentials([['llm-pi-ai/anthropic', { kind: 'grant', payload: { type: 'oauth' } }]])

    const res = await activateSubscriptionRoute({
      settings,
      credentials,
      agentId: 'claude',
    })
    assert.deepEqual(res, { ok: false, error: 'api-key-route-exists', providerId: 'anthropic' })
    assert.equal(settings.userProviders.anthropic.apiKeyEnv, 'ANTHROPIC_API_KEY')
  })

  it('deactivates keyless subscription route + credential while sparing apiKeyEnv routes', async () => {
    const settings = createFakePiAiSettings({
      'openai-codex': { displayName: 'Codex', transport: 'sse' },
      anthropic: { displayName: 'Anthropic API', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    })
    const credentials = createFakeCredentials([
      ['llm-pi-ai/openai-codex', { kind: 'grant' }],
      ['llm-pi-ai/anthropic', { kind: 'grant' }],
    ])

    const codexOut = await deactivateSubscriptionRoute({ settings, credentials, agentId: 'codex', deleteCredential: true })
    assert.equal(codexOut.ok, true)
    assert.equal(codexOut.routeRemoved, true)
    assert.equal('openai-codex' in settings.userProviders, false)
    assert.equal(credentials.store.has('llm-pi-ai/openai-codex'), false)

    const claudeOut = await deactivateSubscriptionRoute({ settings, credentials, agentId: 'claude', deleteCredential: true })
    assert.equal(claudeOut.ok, true)
    assert.equal(claudeOut.routeRemoved, false)
    assert.equal(settings.userProviders.anthropic.apiKeyEnv, 'ANTHROPIC_API_KEY')
  })

  it('reconcileSubscriptionRoutes removes zombie keyless routes when credentials were deleted externally', async () => {
    const settings = createFakePiAiSettings({
      'openai-codex': { displayName: 'Codex', transport: 'sse' },
      'kimi-coding': { displayName: 'Kimi Code' },
      anthropic: { displayName: 'Anthropic API', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    })
    const credentials = createFakeCredentials([['llm-pi-ai/kimi-coding', { kind: 'grant' }]])

    const removed = await reconcileSubscriptionRoutes({ settings, credentials })
    assert.deepEqual(removed, ['openai-codex'])
    assert.equal('openai-codex' in settings.userProviders, false)
    assert.ok(settings.userProviders['kimi-coding'])
    assert.equal(settings.userProviders.anthropic.apiKeyEnv, 'ANTHROPIC_API_KEY')
  })
})

describe('llm-route-sync · BYOK text route sync', () => {
  it('writes collision-free byok-* routes with right protocol and removes cleanly', async () => {
    const settings = createFakePiAiSettings({
      anthropic: { displayName: 'Claude' },
    })
    const defaults = []

    assert.equal(byokPiAiRouteId('anthropic'), 'byok-anthropic')
    assert.equal(byokPiAiApiFor('anthropic'), 'anthropic-messages')
    assert.equal(byokPiAiApiFor('openai'), 'openai-completions')

    const synced = await syncByokTextRoute({
      settings,
      agentDefaultModel: { saveSelection: async (sel) => defaults.push(sel) },
      provider: 'anthropic',
      endpoint: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-6',
      credentialRef: 'OMNIMUX_MEDIA_KEY_ANTHROPIC',
      bindAsDefault: true,
    })
    assert.deepEqual(synced, { ok: true, routeId: 'byok-anthropic', model: 'claude-sonnet-4-6' })
    assert.deepEqual(settings.userProviders['byok-anthropic'], {
      displayName: 'Anthropic (BYOK)',
      api: 'anthropic-messages',
      baseURL: 'https://api.anthropic.com',
      apiKeyEnv: 'OMNIMUX_MEDIA_KEY_ANTHROPIC',
      models: [{ id: 'claude-sonnet-4-6' }],
    })
    assert.deepEqual(settings.userProviders.anthropic, { displayName: 'Claude' })
    assert.deepEqual(defaults, [{ provider: 'byok-anthropic', model: 'claude-sonnet-4-6' }])

    const removed = await removeByokTextRoute({ settings, provider: 'anthropic' })
    assert.equal(removed.ok, true)
    assert.equal('byok-anthropic' in settings.userProviders, false)
    assert.deepEqual(settings.userProviders.anthropic, { displayName: 'Claude' })
  })
})

describe('llm-route-sync · reconcile resilience on transient credential errors', () => {
  it('preserves keyless subscription routes when credentials.describeRecord throws transiently', async () => {
    const settings = createFakePiAiSettings({
      'openai-codex': { displayName: 'Codex', transport: 'sse' },
    })
    const removed = await reconcileSubscriptionRoutes({
      settings,
      credentials: {
        describeRecord: async () => { throw new Error('transient-io-error') },
      },
    })
    assert.deepEqual(removed, [])
    assert.deepEqual(settings.userProviders['openai-codex'], { displayName: 'Codex', transport: 'sse' })
  })

  it('skips providers whose activateSubscriptionRoute is still committing credentials.modifyRecord', async () => {
    const settings = createFakePiAiSettings({
      'kimi-coding': { displayName: 'Kimi Code' },
    })
    const records = new Map()
    const modifyEntered = Promise.withResolvers()
    const releaseModify = Promise.withResolvers()
    const credentials = {
      describeRecord: async (key) => ({ configured: records.has(key) }),
      readRecord: async (key) => records.get(key),
      modifyRecord: async (key, mutate) => {
        modifyEntered.resolve()
        await releaseModify.promise
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return next
      },
    }
    const cliGrant = { kind: 'grant', payload: { type: 'oauth', access: 'tok', refresh: 'rt', accountId: 'acct-1' } }
    const activation = activateSubscriptionRoute({
      settings,
      credentials,
      llm: { listModels: async () => [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] },
      agentId: 'codex',
      cliModels: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
      cliGrant,
      previousGrant: undefined,
    })

    await modifyEntered.promise
    // Route is written while the grant is not yet committed; orphan kimi-coding is still cleaned up.
    assert.ok(settings.userProviders['openai-codex'])
    const removedDuringActivation = await reconcileSubscriptionRoutes({ settings, credentials })
    assert.deepEqual(removedDuringActivation, ['kimi-coding'])
    assert.ok(settings.userProviders['openai-codex'], 'in-flight route must not be deleted by reconcile')

    releaseModify.resolve()
    const result = await activation
    assert.equal(result.ok, true)
    assert.equal(result.providerId, 'openai-codex')
    assert.equal(records.has('llm-pi-ai/openai-codex'), true)

    // Once activation completes and if its grant is later deleted externally, reconcile resumes cleanup.
    records.delete('llm-pi-ai/openai-codex')
    const removedAfterDelete = await reconcileSubscriptionRoutes({ settings, credentials })
    assert.deepEqual(removedAfterDelete, ['openai-codex'])
    assert.equal('openai-codex' in settings.userProviders, false)
  })

  it('re-checks active activation after describeRecord resolves to prevent TOCTOU deletion', async () => {
    const settings = createFakePiAiSettings({
      'openai-codex': { displayName: 'Codex', transport: 'sse' },
    })
    const describeEntered = Promise.withResolvers()
    const releaseDescribe = Promise.withResolvers()
    const modifyEntered = Promise.withResolvers()
    const releaseModify = Promise.withResolvers()
    const records = new Map()
    const credentials = {
      describeRecord: async () => {
        describeEntered.resolve()
        await releaseDescribe.promise
        return { configured: false }
      },
      readRecord: async (key) => records.get(key),
      modifyRecord: async (key, mutate) => {
        modifyEntered.resolve()
        await releaseModify.promise
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return next
      },
    }

    const reconcilePromise = reconcileSubscriptionRoutes({ settings, credentials })
    await describeEntered.promise

    const activationPromise = activateSubscriptionRoute({
      settings,
      credentials,
      llm: { listModels: async () => [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] },
      agentId: 'codex',
      cliModels: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
      cliGrant: { kind: 'grant', payload: { type: 'oauth', access: 'tok', refresh: 'rt', accountId: 'acct-1' } },
      previousGrant: undefined,
    })
    await modifyEntered.promise

    releaseDescribe.resolve()
    const removed = await reconcilePromise
    assert.deepEqual(removed, [])
    assert.ok(settings.userProviders['openai-codex'], 'reconcile must re-check active activations after await')

    releaseModify.resolve()
    const activated = await activationPromise
    assert.equal(activated.ok, true)
  })
})

describe('llm-route-sync · syncLocalCliGrant & reconcile CLI token rotation', () => {
  const NOW = 1_800_000_000_000
  const grant = (overrides = {}) => ({
    kind: 'grant',
    payload: {
      type: 'oauth',
      access: 'at-old',
      refresh: 'rt-old',
      expires: NOW - 60_000,
      accountId: 'acct-1',
      ...overrides,
    },
  })

  function createMutableCredentials(entries = [], onModify) {
    const store = new Map(entries)
    return {
      store,
      describeRecord: async (key) => ({ configured: store.has(key) }),
      readRecord: async (key) => store.get(key),
      deleteRecord: async (key) => { store.delete(key) },
      modifyRecord: async (key, mutate) => {
        if (onModify) await onModify(key, store)
        const next = await mutate(store.get(key))
        if (next !== undefined) store.set(key, next)
        return store.get(key)
      },
    }
  }

  it('syncs fresher CLI grants for codex, claude, and kimi during reconcile while preserving non-CLI routes', async () => {
    const staleCodex = grant()
    const freshCodex = grant({ access: 'codex-new', refresh: 'codex-rt-new', expires: NOW + 600_000 })
    const staleClaude = grant({ accountId: undefined, access: 'claude-old', refresh: 'claude-rt-old' })
    const freshClaude = grant({ accountId: undefined, access: 'claude-new', refresh: 'claude-rt-new', expires: NOW + 600_000 })
    const staleKimi = grant({ accountId: undefined, access: 'kimi-old', refresh: 'kimi-rt-old' })
    const freshKimi = grant({ accountId: undefined, access: 'kimi-new', refresh: 'kimi-rt-new', expires: NOW + 600_000 })

    const settings = createFakePiAiSettings(
      {
        'openai-codex': { displayName: 'Codex', transport: 'sse' },
        anthropic: { displayName: 'Claude' },
        'kimi-coding': { displayName: 'Kimi Code' },
      },
      { omnimuxValue: { cliCatalogSources: { codex: 'cli', claude: 'cli', kimi: 'cli' } } },
    )
    const credentials = createMutableCredentials([
      ['llm-pi-ai/openai-codex', staleCodex],
      ['llm-pi-ai/anthropic', staleClaude],
      ['llm-pi-ai/kimi-coding', staleKimi],
    ])
    const byAgent = new Map([['codex', freshCodex], ['claude', freshClaude], ['kimi', freshKimi]])

    const removed = await reconcileSubscriptionRoutes({
      settings,
      credentials,
      readCliGrant: async (id) => ({ ok: true, grant: byAgent.get(id) }),
      now: () => NOW,
    })

    assert.deepEqual(removed, [])
    assert.deepEqual(credentials.store.get('llm-pi-ai/openai-codex'), freshCodex)
    assert.deepEqual(credentials.store.get('llm-pi-ai/anthropic'), freshClaude)
    assert.deepEqual(credentials.store.get('llm-pi-ai/kimi-coding'), freshKimi)

    // Non-CLI oauth route and apiKeyEnv route remain untouched in the same reconcile pass.
    const mixedSettings = createFakePiAiSettings(
      {
        'openai-codex': { displayName: 'Codex', transport: 'sse' },
        anthropic: { displayName: 'Claude', apiKeyEnv: 'ANTHROPIC_API_KEY' },
        'kimi-coding': { displayName: 'Kimi Code' },
      },
      { omnimuxValue: { cliCatalogSources: { codex: 'cli', kimi: 'oauth' } } },
    )
    const mixedCreds = createMutableCredentials([
      ['llm-pi-ai/openai-codex', staleCodex],
      ['llm-pi-ai/anthropic', staleClaude],
      ['llm-pi-ai/kimi-coding', staleKimi],
    ])
    await reconcileSubscriptionRoutes({
      settings: mixedSettings,
      credentials: mixedCreds,
      readCliGrant: async (id) => ({ ok: true, grant: byAgent.get(id) }),
      now: () => NOW,
    })
    assert.deepEqual(mixedCreds.store.get('llm-pi-ai/openai-codex'), freshCodex)
    assert.deepEqual(mixedCreds.store.get('llm-pi-ai/anthropic'), staleClaude)
    assert.deepEqual(mixedCreds.store.get('llm-pi-ai/kimi-coding'), staleKimi)
  })

  it('skips oauth-owned, unset, apiKeyEnv, cross-account, and in-flight activation routes', async () => {
    const stale = grant()
    const fresh = grant({ access: 'at-new', refresh: 'rt-new', expires: NOW + 600_000 })
    const otherAcct = grant({ accountId: 'acct-other', access: 'at-other', refresh: 'rt-other', expires: NOW + 900_000 })

    const oauthSettings = createFakePiAiSettings(
      { 'openai-codex': { displayName: 'Codex', transport: 'sse' } },
      { omnimuxValue: { cliCatalogSources: { codex: 'oauth' } } },
    )
    assert.equal(isCliOwnedSubscriptionRoute(oauthSettings, null, 'codex'), false)
    const oauthCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]])
    const oauthRes = await syncLocalCliGrant({
      settings: oauthSettings,
      credentials: oauthCreds,
      agentId: 'codex',
      readCliGrant: async () => ({ ok: true, grant: fresh }),
      now: () => NOW,
    })
    assert.equal(oauthRes.updated, false)
    assert.equal(oauthRes.reason, 'not-cli-owned')
    assert.deepEqual(oauthCreds.store.get('llm-pi-ai/openai-codex'), stale)

    const unsetSettings = createFakePiAiSettings({ 'openai-codex': { displayName: 'Codex', transport: 'sse' } })
    assert.equal(isCliOwnedSubscriptionRoute(unsetSettings, null, 'codex'), false)

    const apiKeySettings = createFakePiAiSettings(
      { 'openai-codex': { displayName: 'Codex', apiKeyEnv: 'CODEX_API_KEY' } },
      { omnimuxValue: { cliCatalogSources: { codex: 'cli' } } },
    )
    assert.equal(isCliOwnedSubscriptionRoute(apiKeySettings, null, 'codex'), false)

    const cliSettings = createFakePiAiSettings(
      { 'openai-codex': { displayName: 'Codex', transport: 'sse' } },
      { omnimuxValue: { cliCatalogSources: { codex: 'cli' } } },
    )
    const crossCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]])
    const crossRes = await syncLocalCliGrant({
      settings: cliSettings,
      credentials: crossCreds,
      agentId: 'codex',
      forceOnAuthFailure: true,
      readCliGrant: async () => ({ ok: true, grant: otherAcct }),
      now: () => NOW,
    })
    assert.equal(crossRes.updated, false)
    assert.deepEqual(crossCreds.store.get('llm-pi-ai/openai-codex'), stale)

    // Active activation must block syncLocalCliGrant until released.
    const modifyEntered = Promise.withResolvers()
    const releaseModify = Promise.withResolvers()
    const activationCreds = {
      describeRecord: async () => ({ configured: true }),
      readRecord: async () => stale,
      modifyRecord: async (_key, mutate) => {
        modifyEntered.resolve()
        await releaseModify.promise
        return mutate(stale)
      },
    }
    const pendingActivation = activateSubscriptionRoute({
      settings: cliSettings,
      credentials: activationCreds,
      llm: { listModels: async () => [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] },
      agentId: 'codex',
      cliModels: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
      cliGrant: fresh,
      previousGrant: stale,
    })
    await modifyEntered.promise
    const duringActivation = await syncLocalCliGrant({
      settings: cliSettings,
      credentials: activationCreds,
      agentId: 'codex',
      readCliGrant: async () => ({ ok: true, grant: fresh }),
      now: () => NOW,
    })
    assert.equal(duringActivation.reason, 'activation-in-flight')
    releaseModify.resolve()
    await pendingActivation
  })

  it('re-checks freshness under credentials.modifyRecord lock and preserves a grant refreshed concurrently by pi-ai', async () => {
    const stale = grant()
    const cliFresh = grant({ access: 'cli-mid', refresh: 'cli-rt-mid', expires: NOW + 300_000 })
    const piAiNewer = grant({ access: 'pi-newer', refresh: 'pi-rt-newer', expires: NOW + 900_000 })
    const settings = createFakePiAiSettings(
      { 'openai-codex': { displayName: 'Codex', transport: 'sse' } },
      { omnimuxValue: { cliCatalogSources: { codex: 'cli' } } },
    )
    const credentials = createMutableCredentials([['llm-pi-ai/openai-codex', stale]], async (key, store) => {
      // Simulate pi-ai completing an OAuth refresh just before syncLocalCliGrant acquires the lock.
      store.set(key, piAiNewer)
    })

    const res = await syncLocalCliGrant({
      settings,
      credentials,
      agentId: 'codex',
      forceOnAuthFailure: true,
      readCliGrant: async () => ({ ok: true, grant: cliFresh }),
      now: () => NOW,
    })

    assert.equal(res.ok, true)
    assert.equal(res.updated, false)
    assert.equal(res.reason, 'stored-fresher')
    assert.deepEqual(credentials.store.get('llm-pi-ai/openai-codex'), piAiNewer)

    // In-lock CLI re-read detects cross-account switch or ownership flip while waiting on the lock.
    let readCount = 0
    const switchCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]])
    const switchRes = await syncLocalCliGrant({
      settings,
      credentials: switchCreds,
      agentId: 'codex',
      readCliGrant: async () => ({
        ok: true,
        grant: (++readCount === 1
          ? cliFresh
          : grant({ accountId: 'acct-other', access: 'other-at', refresh: 'other-rt', expires: NOW + 999_000 })),
      }),
      now: () => NOW,
    })
    assert.equal(switchRes.updated, false)
    assert.deepEqual(switchCreds.store.get('llm-pi-ai/openai-codex'), stale)

    let cliSource = 'cli'
    const dynamicSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: cliSource } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } } } },
      ],
    }
    const flipCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]], async () => {
      cliSource = 'oauth'
    })
    const flipRes = await syncLocalCliGrant({
      settings: dynamicSettings,
      credentials: flipCreds,
      agentId: 'codex',
      readCliGrant: async () => ({ ok: true, grant: cliFresh }),
      now: () => NOW,
    })
    assert.equal(flipRes.updated, false)
    assert.deepEqual(flipCreds.store.get('llm-pi-ai/openai-codex'), stale)
  })

  it('bypasses a warm event-backed describe cache on syncLocalCliGrant lock checks and reconcileSubscriptionRoutes', async () => {
    const stale = grant({ accountId: 'acct-1', access: 'old-at', refresh: 'old-rt', expires: NOW - 10_000 })
    const cliFresh = grant({ accountId: 'acct-1', access: 'new-at', refresh: 'new-rt', expires: NOW + 7200_000 })

    // (a) apiKeyEnv added inside credentials.modifyRecord while describe cache is warm (30s event-backed TTL)
    let apiKeyProviders = { 'openai-codex': { displayName: 'Codex', transport: 'sse' } }
    const apiKeySettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: structuredClone(apiKeyProviders) } },
      ],
    }
    markSettingsEventBacked(apiKeySettings)
    try {
      describeSettingsCached(apiKeySettings)
      const apiKeyCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]], async () => {
        apiKeyProviders = { 'openai-codex': { displayName: 'Codex', apiKeyEnv: 'OPENAI_API_KEY' } }
      })
      const apiKeyRes = await syncLocalCliGrant({
        settings: apiKeySettings,
        credentials: apiKeyCreds,
        agentId: 'codex',
        readCliGrant: async () => ({ ok: true, grant: cliFresh }),
        now: () => NOW,
      })
      assert.equal(apiKeyRes.updated, false)
      assert.deepEqual(apiKeyCreds.store.get('llm-pi-ai/openai-codex'), stale)
    } finally {
      unmarkSettingsEventBacked(apiKeySettings)
    }

    // (b) Route removed inside credentials.modifyRecord while describe cache is warm
    let removableProviders = { 'openai-codex': { displayName: 'Codex', transport: 'sse' } }
    const removableSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: structuredClone(removableProviders) } },
      ],
    }
    markSettingsEventBacked(removableSettings)
    try {
      describeSettingsCached(removableSettings)
      const removableCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]], async () => {
        removableProviders = {}
      })
      const removableRes = await syncLocalCliGrant({
        settings: removableSettings,
        credentials: removableCreds,
        agentId: 'codex',
        readCliGrant: async () => ({ ok: true, grant: cliFresh }),
        now: () => NOW,
      })
      assert.equal(removableRes.updated, false)
      assert.deepEqual(removableCreds.store.get('llm-pi-ai/openai-codex'), stale)
    } finally {
      unmarkSettingsEventBacked(removableSettings)
    }

    // (c) apiKeyEnv added before reconcileSubscriptionRoutes while describe cache is warm -> syncCliGrant not invoked
    let reconcileProviders = { 'openai-codex': { displayName: 'Codex', transport: 'sse' } }
    const reconcileSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: structuredClone(reconcileProviders) } },
      ],
    }
    markSettingsEventBacked(reconcileSettings)
    try {
      describeSettingsCached(reconcileSettings)
      reconcileProviders = { 'openai-codex': { displayName: 'Codex', apiKeyEnv: 'OPENAI_API_KEY' } }
      const reconcileCreds = createMutableCredentials([['llm-pi-ai/openai-codex', stale]])
      let syncedCalls = 0
      await reconcileSubscriptionRoutes({
        settings: reconcileSettings,
        credentials: reconcileCreds,
        syncCliGrant: async () => {
          syncedCalls += 1
          return { ok: true, updated: false }
        },
        now: () => NOW,
      })
      assert.equal(syncedCalls, 0)
    } finally {
      unmarkSettingsEventBacked(reconcileSettings)
    }
  })
})
