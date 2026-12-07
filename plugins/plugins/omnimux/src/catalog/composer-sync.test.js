import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PI_AI_NAMESPACE,
  OMNIMUX_PROVIDER,
  createComposerListSync,
  findDescriptor,
  providerModels,
  providerReasoning,
} from './composer-sync.js'

/** The composition layer `cordis.patch.yml` writes. */
function baseLayer(models) {
  return {
    providers: {
      [OMNIMUX_PROVIDER]: {
        apiKeyEnv: 'OMNIMUX_API_KEY',
        baseURL: 'https://api.omnimux.ai/v1',
        api: 'openai-completions',
        models,
      },
    },
  }
}

function hub(...ids) {
  return ids.map((id) => ({ id, label: `Label ${id}` }))
}

/** A config-editor double for the host that cannot expose llm-pi-ai through settings.describe. */
function fakeConfigEditor(models = [{ id: 'alpha', name: 'Alpha' }]) {
  const state = {
    config: {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_API_KEY',
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          models: structuredClone(models),
        },
      },
    },
  }
  const writes = []
  return {
    state,
    writes,
    entries: () => [{ options: { id: PI_AI_NAMESPACE, config: state.config } }],
    edit: async (entry, change) => {
      state.config = change(structuredClone(entry.options.config))
      writes.push(structuredClone(state.config))
    },
  }
}

/**
 * A settings provider double that records writes and serves descriptors.
 * @param {{ base?: unknown, user?: unknown, revision?: number, update?: Function, describe?: Function }} [options]
 */
function fakeSettings(options = {}) {
  const state = {
    base: options.base ?? baseLayer([{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }]),
    user: options.user,
    revision: options.revision ?? 3,
  }
  const writes = []
  return {
    state,
    writes,
    describe: options.describe ?? (() => [{
      ns: PI_AI_NAMESPACE,
      base: state.base,
      ...state.user === undefined ? {} : { user: state.user },
      revision: state.revision,
      value: {},
    }]),
    update: options.update ?? (async (ns, patch, revision) => {
      writes.push({ ns, patch, revision })
      state.user = patch
    }),
  }
}

describe('findDescriptor', () => {
  it('finds by namespace and tolerates junk', () => {
    const descriptors = [null, { ns: 'other' }, { ns: PI_AI_NAMESPACE, revision: 1 }]
    assert.equal(findDescriptor(descriptors, PI_AI_NAMESPACE).revision, 1)
    assert.equal(findDescriptor(descriptors, 'missing'), null)
    assert.equal(findDescriptor(undefined, PI_AI_NAMESPACE), null)
  })
})

describe('providerModels', () => {
  it('reads a provider route list, and reports [] for anything else', () => {
    assert.deepEqual(providerModels(baseLayer([{ id: 'a' }])).map((row) => row.id), ['a'])
    assert.deepEqual(providerModels(undefined), [])
    assert.deepEqual(providerModels({ providers: {} }), [])
    assert.deepEqual(providerModels({ providers: { omnimux: { models: 'nope' } } }), [])
  })
})

describe('createComposerListSync', () => {
  it('writes the composed list under the omnimux route', async () => {
    const settings = fakeSettings()
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('beta') })

    assert.equal(result.written, true)
    assert.equal(result.reason, 'written')
    assert.deepEqual(result.modelIds, ['beta'])
    assert.equal(settings.writes.length, 1)
    assert.equal(settings.writes[0].ns, PI_AI_NAMESPACE)
    assert.equal(settings.writes[0].revision, 3)
    // Only the model list is written: the route's credential, address and wire
    // protocol are never re-declared by this sync.
    assert.deepEqual(settings.writes[0].patch, { providers: { omnimux: { models: [{ id: 'beta', name: 'Beta' }] } } })
  })

  it('does not rewrite an already-matching list', async () => {
    const settings = fakeSettings()
    const sync = createComposerListSync({ settings })
    await sync.sync({ hubText: hub('alpha', 'beta') })
    const before = settings.writes.length
    const second = await sync.sync({ hubText: hub('alpha', 'beta') })

    assert.equal(second.written, false)
    assert.equal(second.reason, 'unchanged')
    assert.equal(settings.writes.length, before)
  })

  it('keeps the last accepted list when the hub bucket is empty', async () => {
    const settings = fakeSettings()
    const sync = createComposerListSync({ settings })
    for (const hubText of [[], undefined, null, [{ id: '  ' }]]) {
      const result = await sync.sync({ hubText })
      assert.equal(result.written, false)
      assert.equal(result.reason, 'hub-empty')
    }
    assert.equal(settings.writes.length, 0)
  })

  it('refuses to write an empty list when the user hid every hub-listed model', async () => {
    const settings = fakeSettings()
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha', 'beta'), hiddenIds: ['alpha', 'beta'] })
    assert.equal(result.written, false)
    assert.equal(result.reason, 'hidden-all')
    assert.equal(settings.writes.length, 0)
  })

  it('reports an absent namespace instead of inventing one', async () => {
    const settings = fakeSettings({ describe: () => [{ ns: 'other', revision: 1 }] })
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha') })
    assert.equal(result.written, false)
    assert.equal(result.reason, 'namespace-absent')
  })

  it('never throws out of sync when the settings surface is unusable', async () => {
    for (const settings of [undefined, {}, { describe: () => [] }]) {
      const sync = createComposerListSync({ settings })
      const result = await sync.sync({ hubText: hub('alpha') })
      assert.equal(result.written, false)
      assert.equal(result.reason, 'settings-unavailable')
    }
  })

  it('reports a describe failure without writing', async () => {
    const settings = fakeSettings({ describe: () => { throw new Error('boom') } })
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha') })
    assert.equal(result.written, false)
    assert.equal(result.reason, 'describe-failed')
  })

  it('re-reads and recomposes once when the revision moved under it', async () => {
    let attempt = 0
    const settings = fakeSettings({
      update: async () => {
        attempt += 1
        if (attempt === 1) {
          const error = new Error('settings namespace moved')
          error.code = 'SETTINGS_CONFLICT'
          throw error
        }
      },
    })
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha') })
    assert.equal(attempt, 2)
    assert.equal(result.written, true)
    assert.equal(result.reason, 'written')
  })

  it('gives up after a repeated conflict and leaves the list serving', async () => {
    const settings = fakeSettings({
      update: async () => {
        const error = new Error('settings namespace moved')
        error.code = 'SETTINGS_CONFLICT'
        throw error
      },
    })
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha') })
    assert.equal(result.written, false)
    assert.equal(result.reason, 'conflict')
  })

  it('reports a refused write without retrying a smaller list', async () => {
    const attempts = []
    const settings = fakeSettings({
      update: async () => {
        attempts.push(1)
        throw new Error('settings provider is read-only')
      },
    })
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha', 'beta') })
    assert.equal(result.written, false)
    assert.equal(result.reason, 'write-failed')
    assert.equal(attempts.length, 1)
  })

  it('applies the user hidden set on top of the hub bucket', async () => {
    const settings = fakeSettings()
    const sync = createComposerListSync({ settings })
    const result = await sync.sync({ hubText: hub('alpha', 'beta'), hiddenIds: ['alpha'] })
    assert.deepEqual(result.modelIds, ['beta'])
  })

  it('logs a write and a refusal, and stays silent otherwise', async () => {
    const events = []
    const ok = fakeSettings()
    await createComposerListSync({ settings: ok, log: (event) => events.push(event) }).sync({ hubText: hub('alpha') })
    assert.deepEqual(events, ['composer-list-written'])

    events.length = 0
    await createComposerListSync({ settings: fakeSettings(), log: (event) => events.push(event) }).sync({ hubText: [] })
    assert.deepEqual(events, [])
  })

  it('supports retry recovery when llm-pi-ai registration is lagged/deferred', async () => {
    let callCount = 0
    const settings = {
      describe: () => {
        callCount += 1
        if (callCount === 1) {
          // First attempt: pi-ai not yet registered
          return [{ ns: 'other', revision: 1 }]
        }
        return [{
          ns: PI_AI_NAMESPACE,
          base: baseLayer([{ id: 'alpha', name: 'Alpha' }]),
          revision: 2,
          value: {},
        }]
      },
      update: async (ns, patch, revision) => {
        assert.equal(ns, PI_AI_NAMESPACE)
        assert.equal(revision, 2)
      },
    }
    const sync = createComposerListSync({ settings })
    const res1 = await sync.sync({ hubText: hub('alpha') })
    assert.equal(res1.written, false)
    assert.equal(res1.reason, 'namespace-absent')

    // Second attempt (simulating retry after deferral/event): succeeds
    const res2 = await sync.sync({ hubText: hub('alpha') })
    assert.equal(res2.written, true)
    assert.equal(res2.reason, 'written')
    assert.deepEqual(res2.modelIds, ['alpha'])
  })

  it('falls back to configEditor when settings.describe omits llm-pi-ai', async () => {
    const settings = fakeSettings({ describe: () => [{ ns: 'other', revision: 1 }] })
    const configEditor = fakeConfigEditor()
    const sync = createComposerListSync({ settings, configEditor })
    const result = await sync.sync({ hubText: hub('alpha', 'beta') })
    assert.equal(result.written, true)
    assert.equal(result.reason, 'written')
    assert.deepEqual(result.modelIds, ['alpha', 'beta'])
    assert.deepEqual(configEditor.state.config.providers.omnimux.models.map((row) => row.id), ['alpha', 'beta'])
    assert.equal(configEditor.state.config.providers.omnimux.baseURL, 'https://api.omnimux.ai/v1')
  })

  it('falls back to configEditor when the settings form refuses the write', async () => {
    const settings = fakeSettings({
      base: baseLayer([{ id: 'alpha', name: 'Alpha' }]),
      update: async () => { throw new Error('Plugin entry "llm-pi-ai" has no volatile fields') },
    })
    const configEditor = fakeConfigEditor()
    const sync = createComposerListSync({ settings, configEditor })
    const result = await sync.sync({ hubText: hub('alpha', 'beta') })
    assert.equal(result.written, true)
    assert.equal(result.reason, 'written')
    assert.deepEqual(result.modelIds, ['alpha', 'beta'])
    assert.equal(configEditor.state.config.providers.omnimux.apiKeyEnv, 'OMNIMUX_API_KEY')
  })

  it('preserves OMNIMUX_CLOUD_API_KEY and sibling CLI providers when filtering and merging (raw, inherited)', async () => {
    // 1. settings.update path
    const cloudBase = {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_CLOUD_API_KEY',
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          models: [{ id: 'alpha', name: 'Alpha' }],
        },
        'openai-codex': {
          apiKeyEnv: 'CODEX_TOKEN',
          models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
        },
      },
    }
    const settings = fakeSettings({
      base: cloudBase,
      user: { providers: { omnimux: { apiKeyEnv: 'OMNIMUX_CLOUD_API_KEY' } } },
    })
    const settingsSync = createComposerListSync({ settings })
    const sRes = await settingsSync.sync({
      hubText: [
        { id: 'alpha', label: 'Alpha', executionProfile: { streaming: true } },
        { id: 'jev-router', label: 'Router', executionProfile: { streaming: false } },
        { id: 'gemini-4-argon', label: 'Argon', selectable: false },
        { id: 'byok-x', label: 'BYOK', source: 'custom' },
      ],
    })
    assert.equal(sRes.written, true)
    assert.deepEqual(sRes.modelIds, ['alpha'])
    assert.deepEqual(settings.writes[0].patch, { providers: { omnimux: { models: [{ id: 'alpha', name: 'Alpha' }] } } })

    // 2. configEditor.edit (raw, inherited) path
    const rawConfig = {
      providers: {
        'openai-codex': { apiKeyEnv: 'CODEX_TOKEN', models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }] },
      },
    }
    const inheritedConfig = cloudBase
    let persisted = null
    const configEditor = {
      entries: () => [{ options: { id: PI_AI_NAMESPACE, config: { providers: { omnimux: cloudBase.providers.omnimux } } } }],
      edit: async (_entry, change) => {
        persisted = change(structuredClone(rawConfig), structuredClone(inheritedConfig))
      },
    }
    const editorSync = createComposerListSync({
      settings: fakeSettings({ describe: () => [] }),
      configEditor,
    })
    const eRes = await editorSync.sync({
      hubText: [
        { id: 'alpha', label: 'Alpha' },
        { id: 'beta', label: 'Beta' },
        { id: 'jev-nonstream', label: 'Non-streaming', executionProfile: { streaming: false } },
      ],
    })
    assert.equal(eRes.written, true)
    assert.deepEqual(eRes.modelIds, ['alpha', 'beta'])
    assert.equal(persisted.providers.omnimux.apiKeyEnv, 'OMNIMUX_CLOUD_API_KEY')
    assert.deepEqual(persisted.providers['openai-codex'], rawConfig.providers['openai-codex'])

    // 3. all ineligible rows -> hub-empty without overwriting
    const emptyRes = await editorSync.sync({
      hubText: [
        { id: 'jev-only', executionProfile: { streaming: false } },
        { id: 'byok-only', source: 'custom' },
      ],
    })
    assert.equal(emptyRes.written, false)
    assert.equal(emptyRes.reason, 'hub-empty')
  })

  it('clears incompatible route-level reasoning: max on upgraded profiles across settings.mutate and configEditor even when models match', async () => {
    const hubText = [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        executionProfile: { source: 'gateway', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
      },
      {
        id: 'seed-evolving',
        label: 'seed-evolving',
        executionProfile: { source: 'gateway' },
      },
    ]
    const expectedModels = [
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
      { id: 'seed-evolving', name: 'seed-evolving' },
    ]

    // 1. settings.mutate path: models already match, user layer still has stale reasoning: max
    let userLayer = {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_CLOUD_API_KEY',
          reasoning: 'max',
          models: structuredClone(expectedModels),
        },
        'openai-codex': { apiKeyEnv: 'CODEX_TOKEN', models: [{ id: 'gpt-5.3-codex' }] },
      },
    }
    const baseLayerWithoutReasoning = {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_API_KEY',
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
        },
      },
    }
    const mutatedOps = []
    const settingsMutate = {
      describe: () => [{
        ns: PI_AI_NAMESPACE,
        base: baseLayerWithoutReasoning,
        user: structuredClone(userLayer),
        value: {
          providers: {
            ...baseLayerWithoutReasoning.providers,
            omnimux: {
              ...baseLayerWithoutReasoning.providers.omnimux,
              ...userLayer.providers.omnimux,
            },
          },
        },
        revision: 4,
      }],
      update: async () => {
        throw new Error('update should not be called when unsetting reasoning')
      },
      mutate: async (ns, ops, revision) => {
        assert.equal(ns, PI_AI_NAMESPACE)
        assert.equal(revision, 4)
        mutatedOps.push(...ops)
        for (const op of ops) {
          if (op.op === 'unset' && op.path.join('.') === 'providers.omnimux.reasoning') {
            delete userLayer.providers.omnimux.reasoning
          }
          if (op.op === 'set' && op.path.join('.') === 'providers.omnimux.models') {
            userLayer.providers.omnimux.models = op.value
          }
        }
      },
    }
    const mutateRes = await createComposerListSync({ settings: settingsMutate }).sync({ hubText })
    assert.equal(mutateRes.written, true)
    assert.equal(mutateRes.reason, 'written')
    assert.deepEqual(mutatedOps, [{ op: 'unset', path: ['providers', 'omnimux', 'reasoning'] }])
    assert.equal(providerReasoning({ providers: userLayer.providers }), undefined)
    assert.equal(userLayer.providers.omnimux.apiKeyEnv, 'OMNIMUX_CLOUD_API_KEY')
    assert.deepEqual(userLayer.providers['openai-codex'].models, [{ id: 'gpt-5.3-codex' }])

    // Second sync immediately converges as unchanged (no repeat mutations)
    const mutateResAgain = await createComposerListSync({ settings: settingsMutate }).sync({ hubText })
    assert.equal(mutateResAgain.written, false)
    assert.equal(mutateResAgain.reason, 'unchanged')

    // 1b. Incompatible base reasoning without configEditor must NOT loop via settings.mutate unset
    let baseMutateCalls = 0
    const baseIncompatibleSettings = {
      describe: () => [{
        ns: PI_AI_NAMESPACE,
        base: {
          providers: {
            omnimux: {
              apiKeyEnv: 'OMNIMUX_API_KEY',
              baseURL: 'https://api.omnimux.ai/v1',
              api: 'openai-completions',
              reasoning: 'max',
              models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
            },
          },
        },
        user: {
          providers: {
            omnimux: {
              models: structuredClone(expectedModels),
            },
          },
        },
        value: {
          providers: {
            omnimux: {
              apiKeyEnv: 'OMNIMUX_API_KEY',
              baseURL: 'https://api.omnimux.ai/v1',
              api: 'openai-completions',
              reasoning: 'max',
              models: structuredClone(expectedModels),
            },
          },
        },
        revision: 5,
      }],
      update: async () => {
        throw new Error('update should not run when models already match')
      },
      mutate: async () => {
        baseMutateCalls += 1
      },
    }
    const baseBlockedRes = await createComposerListSync({ settings: baseIncompatibleSettings }).sync({ hubText })
    assert.equal(baseBlockedRes.written, false)
    assert.equal(baseBlockedRes.reason, 'reasoning-unset-unsupported')
    assert.equal(baseMutateCalls, 0)

    // 2. configEditor-only host: clears incompatible reasoning: max even when models match
    const editorConfig = {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_CLOUD_API_KEY',
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          reasoning: 'max',
          models: structuredClone(expectedModels),
        },
      },
    }
    let editedConfig = null
    const configEditor = {
      entries: () => [{ options: { id: PI_AI_NAMESPACE, config: structuredClone(editorConfig) } }],
      edit: async (_entry, change) => {
        editedConfig = change(structuredClone(editorConfig), structuredClone(baseLayerWithoutReasoning))
      },
    }
    const editorRes = await createComposerListSync({
      settings: fakeSettings({ describe: () => [] }),
      configEditor,
    }).sync({ hubText })
    assert.equal(editorRes.written, true)
    assert.equal(providerReasoning(editedConfig), undefined)
    assert.equal(editedConfig.providers.omnimux.apiKeyEnv, 'OMNIMUX_CLOUD_API_KEY')

    // 3. Compatible route-level reasoning (e.g. high when every model offers high) stays intact
    const highConfig = {
      providers: {
        omnimux: {
          apiKeyEnv: 'OMNIMUX_CLOUD_API_KEY',
          baseURL: 'https://api.omnimux.ai/v1',
          api: 'openai-completions',
          reasoning: 'high',
          models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } }],
        },
      },
    }
    const compatibleEditor = {
      entries: () => [{ options: { id: PI_AI_NAMESPACE, config: structuredClone(highConfig) } }],
      edit: async () => {
        throw new Error('compatible route reasoning must not be rewritten')
      },
    }
    const compatibleRes = await createComposerListSync({
      settings: fakeSettings({ describe: () => [] }),
      configEditor: compatibleEditor,
    }).sync({ hubText: [hubText[0]] })
    assert.equal(compatibleRes.written, false)
    assert.equal(compatibleRes.reason, 'unchanged')
  })

  it('clears stale incompatible agentDefaultModel.reasoningEffort on omnimux while preserving valid or foreign defaults', async () => {
    const hubText = [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        executionProfile: { source: 'gateway', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
      },
      { id: 'seed-evolving', label: 'seed-evolving', executionProfile: { source: 'gateway' } },
    ]
    const makeDefaults = (selection) => {
      const saved = []
      return {
        saved,
        currentSelection: () => selection,
        saveSelection: async (next) => { saved.push(next) },
      }
    }

    // Stale seed-evolving + max -> cleared to { provider: 'omnimux', model: 'seed-evolving' }
    const seedDefaults = makeDefaults({ provider: 'omnimux', model: 'seed-evolving', reasoningEffort: 'max' })
    await createComposerListSync({ settings: fakeSettings(), agentDefaultModel: seedDefaults }).sync({ hubText })
    assert.deepEqual(seedDefaults.saved, [{ provider: 'omnimux', model: 'seed-evolving' }])

    // Stale seed-evolving + off -> also cleared because dsh-llm rejects any explicit effort when reasoning metadata is absent
    const seedOffDefaults = makeDefaults({ provider: 'omnimux', model: 'seed-evolving', reasoningEffort: 'off' })
    await createComposerListSync({ settings: fakeSettings(), agentDefaultModel: seedOffDefaults }).sync({ hubText })
    assert.deepEqual(seedOffDefaults.saved, [{ provider: 'omnimux', model: 'seed-evolving' }])

    // Stale gemini-3.8-flash + max -> cleared
    const geminiBadDefaults = makeDefaults({ provider: 'omnimux', model: 'gemini-3.8-flash', reasoningEffort: 'max' })
    await createComposerListSync({ settings: fakeSettings(), agentDefaultModel: geminiBadDefaults }).sync({ hubText })
    assert.deepEqual(geminiBadDefaults.saved, [{ provider: 'omnimux', model: 'gemini-3.8-flash' }])

    // Valid gemini-3.8-flash + high -> preserved untouched
    const geminiGoodDefaults = makeDefaults({ provider: 'omnimux', model: 'gemini-3.8-flash', reasoningEffort: 'high' })
    await createComposerListSync({ settings: fakeSettings(), agentDefaultModel: geminiGoodDefaults }).sync({ hubText })
    assert.deepEqual(geminiGoodDefaults.saved, [])

    // Foreign provider (e.g. openai-codex) -> never touched
    const foreignDefaults = makeDefaults({ provider: 'openai-codex', model: 'gpt-5.3-codex', reasoningEffort: 'max' })
    await createComposerListSync({ settings: fakeSettings(), agentDefaultModel: foreignDefaults }).sync({ hubText })
    assert.deepEqual(foreignDefaults.saved, [])
  })
})
