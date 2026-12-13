import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  availableOAuthMethodsFor,
  bindAgentTextSettings,
  connectionErrorStatus,
  requireSameCliAccount,
  sameCliAccount,
} from './text-binding.js'

describe('agents/text-binding (#875)', () => {
  it('compares CLI accounts safely and exposes deterministic connection error statuses', () => {
    assert.equal(
      sameCliAccount(
        { kind: 'grant', payload: { accountId: 'acct-1', access: 'a' } },
        { payload: { accountId: 'acct-1', access: 'b' } },
      ),
      true,
    )
    assert.equal(
      sameCliAccount(
        { kind: 'grant', payload: { accountId: 'acct-1' } },
        { payload: { accountId: 'acct-2' } },
      ),
      false,
    )
    assert.throws(
      () => requireSameCliAccount(
        { grant: { kind: 'grant', payload: { accountId: 'acct-1' } } },
        { ok: true, grant: { payload: { accountId: 'acct-2' } } },
      ),
      (err) => err?.status === 409,
    )

    assert.equal(connectionErrorStatus({ error: 'composer-model-unavailable' }), 422)
    assert.equal(connectionErrorStatus({ error: 'authorization-required' }), 409)
    assert.equal(connectionErrorStatus({ error: 'unknown' }), 500)

    assert.deepEqual(
      availableOAuthMethodsFor(
        { recordKey: 'k1', oauthMethods: ['browser', 'device_code'] },
        {
          begin() {},
          describe() { return { methods: [{ id: 'oauth' }] } },
        },
      ),
      ['browser', 'device_code'],
    )
    assert.deepEqual(
      availableOAuthMethodsFor(
        { recordKey: 'k1', oauthMethods: ['browser'] },
        { begin() {}, describe() { return { methods: [] } } },
      ),
      [],
    )
  })

  it('binds text settings and restores previous state cleanly while retrying on SETTINGS_CONFLICT', async () => {
    let revision = 1
    let state = { runtimeAgentId: 'old-agent', runtimeAgentModel: 'old-model', cliCatalogSources: { codex: 'oauth' } }
    let conflictMutateOnce = true

    const settings = {
      describe() {
        return [{ ns: 'omnimux', revision, value: structuredClone(state), user: structuredClone(state) }]
      },
      async update(_ns, patch, expectedRev) {
        if (expectedRev !== revision) {
          const err = new Error('conflict')
          err.code = 'SETTINGS_CONFLICT'
          throw err
        }
        state = { ...state, ...structuredClone(patch) }
        revision += 1
      },
      async mutate(_ns, ops, expectedRev) {
        if (conflictMutateOnce) {
          conflictMutateOnce = false
          revision += 1
          const err = new Error('conflict')
          err.code = 'SETTINGS_CONFLICT'
          throw err
        }
        assert.equal(expectedRev, revision)
        for (const op of ops) {
          if (op.op === 'unset' && op.path.length === 1) delete state[op.path[0]]
          else if (op.op === 'set' && op.path.length === 1) state[op.path[0]] = op.value
          else if (op.op === 'set' && op.path.length === 2 && op.path[0] === 'cliCatalogSources') {
            state.cliCatalogSources = { ...state.cliCatalogSources, [op.path[1]]: op.value }
          }
        }
        revision += 1
      },
    }

    const rollback = await bindAgentTextSettings(settings, 'codex', 'gpt-5-codex', { source: 'cli' })
    assert.equal(typeof rollback, 'function')
    assert.equal(state.runtimeAgentId, 'codex')
    assert.equal(state.runtimeAgentModel, 'gpt-5-codex')
    assert.equal(state.cliCatalogSources.codex, 'cli')

    await rollback()
    assert.equal(state.runtimeAgentId, 'old-agent')
    assert.equal(state.runtimeAgentModel, 'old-model')
    assert.equal(state.cliCatalogSources.codex, 'oauth')
  })
})
