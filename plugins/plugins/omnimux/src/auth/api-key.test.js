import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { createHubOfficialClient } from '../official/client.js'
import { OFFICIAL_API_KEY_REFS, resolveExplicitOfficialApiKey } from './api-key.js'
import { isAdminProfile } from './omnimux-auth.js'

describe('canonical official API key, admin profile, and Hub client factory', () => {
  it('resolves official keys in env-first priority and applies accept filter', async () => {
    assert.deepEqual(OFFICIAL_API_KEY_REFS, ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN'])

    assert.equal(
      await resolveExplicitOfficialApiKey({
        env: { OMNIMUX_API_KEY: '  sk-primary  ', OMNIMUX_TOKEN: 'sk-secondary' },
        credentials: { resolve: async () => ({ value: 'sk-cred' }) },
      }),
      'sk-primary',
    )

    assert.equal(
      await resolveExplicitOfficialApiKey({
        env: { OMNIMUX_TOKEN: '  sk-from-token  ' },
        credentials: { resolve: async () => ({ value: 'sk-cred' }) },
      }),
      'sk-from-token',
    )

    assert.equal(
      await resolveExplicitOfficialApiKey({
        env: { OMNIMUX_API_KEY: 'not-sk-prefixed' },
        credentials: { resolve: async (ref) => (ref === 'OMNIMUX_TOKEN' ? { value: 'sk-cred-token' } : undefined) },
        accept: (value) => value.startsWith('sk-'),
      }),
      'sk-cred-token',
    )

    assert.equal(await resolveExplicitOfficialApiKey({ env: {}, credentials: {} }), undefined)
  })

  it('routes credential resolution errors to warn or fail-closed callbacks', async () => {
    const logged = []
    const warnResult = await resolveExplicitOfficialApiKey({
      env: {},
      credentials: {
        resolve: async (ref) => {
          if (ref === 'OMNIMUX_API_KEY') throw new Error('keyring locked')
          return { value: 'sk-fallback' }
        },
      },
      onCredentialError: (ref, error) => logged.push(`${ref}:${error.message}`),
    })
    assert.equal(warnResult, 'sk-fallback')
    assert.deepEqual(logged, ['OMNIMUX_API_KEY:keyring locked'])

    await assert.rejects(
      () => resolveExplicitOfficialApiKey({
        env: {},
        credentials: { resolve: async () => { throw new Error('boom') } },
        onCredentialError: () => {
          throw new OmnimuxError('official-credential-unavailable', 'credential store failure')
        },
      }),
      { code: 'official-credential-unavailable' },
    )
  })

  it('identifies admin profiles uniformly via isAdminProfile', () => {
    assert.equal(isAdminProfile({ is_admin: true }), true)
    assert.equal(isAdminProfile({ role: 10 }), true)
    assert.equal(isAdminProfile({ role: 99 }), true)
    assert.equal(isAdminProfile({ role: 9, is_admin: false }), false)
    assert.equal(isAdminProfile(null), false)
    assert.equal(isAdminProfile(undefined), false)
  })

  it('builds Hub official client with default credential lookup and PAT guards', async () => {
    const requests = []
    const client = createHubOfficialClient({
      env: { OMNIMUX_BASE_URL: 'https://gateway.example/v1' },
      siteBaseUrl: 'https://site.example/',
      credentials: {
        resolve: async (ref) => (ref === 'OMNIMUX_API_KEY' ? { value: 'sk-via-cred' } : undefined),
      },
      identity: { require: async () => ({ id: 42 }) },
      store: { resolve: async () => 'pat-token' },
      fetcher: async (url, init) => {
        requests.push({ url, init })
        return { ok: true, json: async () => ({ ok: true }) }
      },
    })

    await client.withSk('/v1/models')
    assert.equal(requests[0].url, 'https://gateway.example/v1/models')
    assert.equal(requests[0].init.headers.authorization, 'Bearer sk-via-cred')

    await client.withPat('/api/social/v1/accounts')
    assert.equal(requests[1].url, 'https://site.example/api/social/v1/accounts')
    assert.equal(requests[1].init.headers.authorization, 'Bearer pat-token')
    assert.equal(requests[1].init.headers['New-Api-User'], '42')

    const signedOutClient = createHubOfficialClient({ env: {}, store: { resolve: async () => '' } })
    await assert.rejects(
      () => signedOutClient.withPat('/api/social/v1/accounts'),
      (error) => error instanceof OmnimuxError && error.code === 'needs-omnimux',
    )
  })
})
