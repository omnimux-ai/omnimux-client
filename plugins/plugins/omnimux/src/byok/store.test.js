import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createByokService } from './store.js'

function createMemorySettings(initial = {}) {
  let revision = 1
  let value = structuredClone(initial)
  return {
    describe() {
      return [{ ns: 'omnimux', revision, value: structuredClone(value), user: structuredClone(value) }]
    },
    async get() {
      return structuredClone(value)
    },
    async update(_ns, patch, expectedRev) {
      if (expectedRev !== revision) {
        const err = new Error('conflict')
        err.code = 'SETTINGS_CONFLICT'
        throw err
      }
      value = { ...value, ...structuredClone(patch) }
      revision += 1
    },
  }
}

function createMemoryCredentials() {
  const store = new Map()
  return {
    async describe(ref) {
      return { configured: store.has(ref), source: store.has(ref) ? 'store' : null, writable: true }
    },
    async set(ref, secret) {
      store.set(ref, secret)
    },
    async resolve(ref) {
      return store.has(ref) ? { value: store.get(ref), source: 'store' } : null
    },
    async unset(ref) {
      store.delete(ref)
    },
  }
}

describe('byok/store createByokService (#875)', () => {
  it('saves, tests, updates runtime mode, checks revision conflicts, and detaches listeners on dispose', async () => {
    const settings = createMemorySettings()
    const credentials = createMemoryCredentials()
    const events = []
    let listener = null
    let detached = false

    const service = createByokService({
      settings,
      credentials,
      hubEvents: { emit: (ev) => events.push(ev) },
      onCredentialUpdated: (cb) => {
        listener = cb
        return () => {
          detached = true
          listener = null
        }
      },
    })

    const initial = await service.configView()
    assert.equal(initial.revision, 1)
    assert.deepEqual(initial.providers, [])

    const saved = await service.saveProvider({
      expectedRevision: 1,
      provider: 'openai',
      endpoint: 'https://api.openai.com/v1/',
      models: { text: 'gpt-5-mini' },
      apiKey: 'sk-test-1',
    })
    assert.equal(saved.saved, true)
    assert.equal(saved.provider, 'openai')
    assert.equal(saved.credential, 'confirmed')
    assert.equal(saved.providers.length, 1)
    assert.equal(saved.providers[0].endpoint, 'https://api.openai.com/v1')

    await assert.rejects(
      () => service.saveProvider({
        expectedRevision: 1,
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        models: { text: 'gpt-5-mini' },
      }),
      (err) => err?.status === 409,
    )

    listener?.('OMNIMUX_MEDIA_KEY_OPENAI')
    assert.equal(events.length, 1)

    const tested = await service.testProvider({ provider: 'openai', expectedRevision: saved.revision })
    assert.equal(tested.ok, true)
    assert.equal(tested.configured, true)
    assert.equal(tested.credentialVersion, 1)

    const modeRes = await service.setRuntimeMode({ mode: 'official' })
    assert.deepEqual(modeRes, { ok: true, mode: 'official' })

    const analysisRes = await service.setAnalysisOfficial({
      channel: 'official',
      expectedRevision: saved.revision + 1,
    })
    assert.equal(analysisRes.channel, 'official')

    service.dispose()
    assert.equal(detached, true)
  })
})
