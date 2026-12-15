import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  ACTIVE_OAUTH_STATUSES,
  REFRESH_ON_AGENT_ERROR_CODES,
  api,
  formatAgentError,
  oauthMethodLabel,
  oauthPrimaryLabel,
  shouldRefreshAgentsOnError,
} from './agent-runtime-api.js'

const previousFetch = globalThis.fetch

afterEach(() => {
  if (previousFetch === undefined) delete globalThis.fetch
  else globalThis.fetch = previousFetch
})

describe('agent-runtime-api helpers', () => {
  it('fetches JSON payloads and surfaces server errors or HTTP status fallbacks', async () => {
    const requests = []
    globalThis.fetch = async (path, init) => {
      requests.push({ path, init })
      return {
        ok: true,
        status: 200,
        json: async () => ({ agents: [{ id: 'codex' }] }),
      }
    }

    const okResult = await api('/omnimux/agents', { method: 'GET' })
    assert.deepEqual(okResult, { agents: [{ id: 'codex' }] })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, '/omnimux/agents')

    globalThis.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: 'runtime-settings-conflict' }),
    })
    await assert.rejects(api('/omnimux/agents/select'), /runtime-settings-conflict/)

    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('invalid json')
      },
    })
    await assert.rejects(api('/omnimux/agents/select'), /HTTP 502/)
  })

  it('maps known error codes, Error instances, and refresh flags consistently', () => {
    const t = (key) => `tr:${key}`

    assert.equal(formatAgentError(t, 'api-key-route-exists'), 'tr:runtime.apiKeyRouteConflict')
    assert.equal(formatAgentError(t, 'keyring-or-external'), 'tr:runtime.cliImportKeyringHint')
    assert.equal(formatAgentError(t, 'api-key-mode'), 'tr:runtime.cliImportApiKeyHint')
    assert.equal(formatAgentError(t, 'expired'), 'tr:runtime.cliImportExpired')
    assert.equal(formatAgentError(t, 'missing'), 'tr:runtime.cliImportMissing')
    assert.equal(formatAgentError(t, 'cli-model-unavailable'), 'tr:runtime.cliModelUnavailable')
    assert.equal(formatAgentError(t, 'composer-models-unavailable'), 'tr:runtime.composerModelsUnavailable')
    assert.equal(formatAgentError(t, new Error('authorization-required')), 'tr:runtime.composerAuthorizationRequired')
    assert.equal(formatAgentError(t, 'oauth-flow-unavailable'), 'tr:runtime.oauthUnavailable')
    assert.equal(formatAgentError(t, new Error('custom failure')), 'custom failure')
    assert.equal(formatAgentError(t, ''), 'tr:runtime.error')

    assert.equal(shouldRefreshAgentsOnError('cli-account-changed'), true)
    assert.equal(shouldRefreshAgentsOnError(new Error('runtime-settings-conflict')), true)
    assert.equal(shouldRefreshAgentsOnError('expired'), false)
    assert.equal(REFRESH_ON_AGENT_ERROR_CODES.has('composer-default-unavailable'), true)
  })

  it('derives OAuth CTA labels and exposes active polling statuses', () => {
    const t = (key) => `tr:${key}`

    assert.equal(oauthMethodLabel(t, 'device_code', false), 'tr:runtime.oauthDeviceCta')
    assert.equal(oauthMethodLabel(t, 'device', true), 'tr:runtime.oauthDeviceCta')
    assert.equal(oauthMethodLabel(t, 'copy_code', false), 'tr:runtime.oauthManualCta')
    assert.equal(oauthMethodLabel(t, 'manual_code', false), 'tr:runtime.oauthManualCta')
    assert.equal(oauthMethodLabel(t, 'browser', false), 'tr:runtime.oauthBrowserCta')
    assert.equal(oauthMethodLabel(t, 'browser', true), 'tr:runtime.oauthBrowserAltCta')

    assert.equal(oauthPrimaryLabel(t, 'device', false), 'tr:runtime.oauthDeviceCta')
    assert.equal(oauthPrimaryLabel(t, 'device_code', true), 'tr:runtime.oauthDeviceContinueCta')
    assert.equal(oauthPrimaryLabel(t, 'manual_code', true), 'tr:runtime.oauthManualContinueCta')
    assert.equal(oauthPrimaryLabel(t, 'browser', true), 'tr:runtime.oauthBrowserContinueCta')

    assert.deepEqual([...ACTIVE_OAUTH_STATUSES], ['starting', 'awaiting_user', 'exchanging'])
  })
})
