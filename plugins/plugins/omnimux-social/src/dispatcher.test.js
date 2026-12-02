import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from './accounts/store.js'
import { createSocialDispatcher } from './dispatcher.js'
import { createConfigStore } from './engine/config-store.js'
import { SocialError } from './errors.js'
import { containsLeakedSecret, redactProxy } from './redact.js'

const dirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-disp-'))
  dirs.push(d)
  return d
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('SocialDispatcher contract & destructive confirmation guards', () => {
  it('enforces confirm: true on destructive operations and blocks agent configure_paths', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const deleted = []
    const driver = {
      getRuntimeStatus: async () => ({ driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: {}, core: {}, widevine: {}, mcp: {}, installer: {}, paths: {}, stats: {} }),
      listProfiles: async () => ({ profiles: [{ id: 'p1', name: 'P1', proxy_id: 'px1', timezone: 'America/New_York', language: 'en-US' }], trash: [], groups: [] }),
      listProxies: async () => ({ proxies: [{ id: 'px1', name: 'NY', host: '1.1.1.1', port: 8080, last_country: 'US', last_ip: '198.51.100.5' }] }),
      deleteProxy: async ({ proxyId }) => { deleted.push(proxyId); return { ok: true } },
      clearCache: async () => { deleted.push('cache'); return { ok: true } },
    }
    const teamClient = {
      getStatus: async () => ({ signedIn: false }),
      disconnect: async () => { deleted.push('disconnect'); return { ok: true } },
    }
    const dispatcher = createSocialDispatcher({ driver, accountsStore, teamClient, configStore })

    const accRes = await dispatcher.manageAccount({
      action: 'create',
      platform: 'tiktok',
      handle: '@alpha',
      profileId: 'p1',
      proxyId: 'px1',
    }, { caller: 'ui' })
    assert.equal(accRes.account.consistency.level, 'pass')

    const unconfirmedDelete = await dispatcher.manageAccount({ action: 'delete', accountId: accRes.account.id }, { caller: 'agent' })
    assert.equal(unconfirmedDelete.error, 'confirmation-required')

    const unconfirmedCache = await dispatcher.manageRuntime({ action: 'clear_cache' }, { caller: 'agent' })
    assert.equal(unconfirmedCache.error, 'confirmation-required')

    const unconfirmedProxy = await dispatcher.manageRuntime({ action: 'delete_proxy', proxyId: 'px1' }, { caller: 'agent' })
    assert.equal(unconfirmedProxy.error, 'confirmation-required')

    const unconfirmedDisconnect = await dispatcher.manageTeamSync({ action: 'disconnect' })
    assert.equal(unconfirmedDisconnect.error, 'confirmation-required')

    await assert.rejects(
      () => dispatcher.manageRuntime({ action: 'configure_paths', agentPath: '/tmp/foo' }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )

    const confirmedDelete = await dispatcher.manageAccount({ action: 'delete', accountId: accRes.account.id, confirm: true }, { caller: 'agent' })
    assert.equal(confirmedDelete.ok, true)
    assert.equal(deleted.length, 0)
  })

  it('redacts proxy credentials cleanly and catches leaked private keys', () => {
    const clean = redactProxy({ id: 'px', host: '10.0.0.1', port: 1080, username: 'u', password: 'pw' })
    assert.equal(clean.password, '[REDACTED]')
    assert.equal(clean.hasPassword, true)
    assert.equal(containsLeakedSecret(clean), false)
    assert.equal(containsLeakedSecret({ password: 'raw-unredacted-secret' }), true)
  })
})
