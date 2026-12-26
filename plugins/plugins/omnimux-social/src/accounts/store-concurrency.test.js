import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from './store.js'
import { createConfigStore } from '../engine/config-store.js'
import { createPiBrowseBootstrap } from '../engine/pibrowse-bootstrap.js'
import { createRuntimeActions } from '../engine/runtime-actions.js'

const tempDirs = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('store write serialization, config overview completeness, and proxy actions', () => {
  it('serializes concurrent accountsStore updates without losing fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-acc-lock-'))
    tempDirs.push(dir)
    const store = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const created = await store.create({ platform: 'tiktok', handle: '@race_check' }, { caller: 'ui' })

    await Promise.all([
      store.update(created.id, { displayName: 'Updated Display' }, { caller: 'ui' }),
      store.update(created.id, { followerCount: 12345 }, { caller: 'ui' }),
      store.update(created.id, { notes: 'parallel-note' }, { caller: 'ui' }),
      store.update(created.id, { loginState: 'logged_in' }, { caller: 'ui' }),
    ])

    const final = await store.getById(created.id)
    assert.equal(final.displayName, 'Updated Display')
    assert.equal(final.followerCount, 12345)
    assert.equal(final.notes, 'parallel-note')
    assert.equal(final.loginState, 'logged_in')
  })

  it('serializes concurrent configStore updates and exposes publishUploadTimeoutSeconds in getRuntimeStatus', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-cfg-lock-'))
    tempDirs.push(dir)
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })

    await Promise.all([
      configStore.update({ publishUploadTimeoutSeconds: 1200 }),
      configStore.update({ maxLiveProfiles: 6 }),
      configStore.update({ iphoneControlPath: '/usr/local/bin/iphone-control' }),
      configStore.update({ defaultDeviceDriverBackend: 'wda_direct' }),
    ])

    const cfg = await configStore.load()
    assert.equal(cfg.publishUploadTimeoutSeconds, 1200)
    assert.equal(cfg.maxLiveProfiles, 6)
    assert.equal(cfg.iphoneControlPath, '/usr/local/bin/iphone-control')
    assert.equal(cfg.defaultDeviceDriverBackend, 'wda_direct')

    const bootstrap = createPiBrowseBootstrap({
      deps: { platform: 'darwin', arch: 'arm64' },
      paths: { rootDir: dir, dataDir: dir, dshHome: dir, home: dir, socketPath: join(dir, 's.sock') },
      configStore,
      sidecar: { getStatus: () => ({ running: false, state: 'stopped' }) },
      installer: { getStatus: () => ({}) },
      mcpBridge: { getStatus: () => ({ state: 'idle' }) },
      ipcClient: { call: async () => ({}) },
    })
    const status = await bootstrap.getRuntimeStatus()
    assert.equal(status.config.publishUploadTimeoutSeconds, 1200)
    assert.equal(status.config.iphoneControlPath, '/usr/local/bin/iphone-control')
    assert.equal(status.config.defaultDeviceDriverBackend, 'wda_direct')
  })

  it('skips duplicate proxies on import_proxies and redacts passwords on parse_proxies', async () => {
    const existing = [{ id: 'px_1', kind: 'socks5', host: '203.0.113.10', port: 1080, username: 'demo', password: 'secret' }]
    const inserted = []
    const driver = {
      listProxies: async () => ({ proxies: existing }),
      upsertProxy: async (payload) => {
        const rec = { ...payload, id: `px_${inserted.length + 2}` }
        inserted.push(rec)
        return { ok: true, id: rec.id, proxy: rec }
      },
    }
    const actions = createRuntimeActions({
      ctx: {
        assertProfileIdsUsableForCaller: async () => {},
        assertNoDisabledProfilesForWildcard: async () => {},
        launchInteractiveWindow: async () => ({}),
      },
      driver,
      accountsStore: { list: async () => [] },
      teamClient: {},
      sessionPool: null,
      getOverview: async () => ({}),
      getDiagnostics: async () => ({}),
      getResidentSessions: () => ({ count: 0, sessions: [] }),
    })

    const text = [
      'socks5://demo:secret@203.0.113.10:1080',
      '203.0.113.11:8080:acct:pw12345',
      '203.0.113.11:8080:acct:pw12345',
      'not-a-proxy',
    ].join('\n')

    const parsed = await actions.manageRuntime({ action: 'parse_proxies', text }, { caller: 'ui' })
    assert.equal(parsed.ok, true)
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.duplicates.length, 2)
    assert.equal(parsed.errors.length, 1)
    assert.equal(JSON.stringify(parsed).includes('pw12345'), false)

    const imported = await actions.manageRuntime({ action: 'import_proxies', text }, { caller: 'ui' })
    assert.equal(imported.importedCount, 1)
    assert.equal(inserted.length, 1)
    assert.equal(inserted[0].host, '203.0.113.11')
    assert.equal(JSON.stringify(imported).includes('pw12345'), false)

    // Failing listProxies fails closed when allowDuplicates=false and logs warning on parse_proxies
    const warnCalls = []
    const failActions = createRuntimeActions({
      ctx: {
        assertProfileIdsUsableForCaller: async () => {},
        assertNoDisabledProfilesForWildcard: async () => {},
        launchInteractiveWindow: async () => ({}),
      },
      driver: { ...driver, listProxies: async () => { throw new Error('ipc down') } },
      accountsStore: { list: async () => [] },
      teamClient: {},
      sessionPool: null,
      getOverview: async () => ({}),
      getDiagnostics: async () => ({}),
      getResidentSessions: () => ({ count: 0, sessions: [] }),
      logger: { warn: (...args) => warnCalls.push(args) },
    })
    await assert.rejects(() => failActions.manageRuntime({ action: 'import_proxies', text }, { caller: 'ui' }), /ipc down/)

    const parsedFallback = await failActions.manageRuntime({ action: 'parse_proxies', text }, { caller: 'ui' })
    assert.equal(parsedFallback.ok, true)
    assert.equal(parsedFallback.existingPoolCheckFailed, true)
    assert.equal(warnCalls.length, 1)
    assert.equal(JSON.stringify(parsedFallback).includes('pw12345'), false)
  })

  it('recovers write locks cleanly after a rejected mutation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-lock-err-'))
    tempDirs.push(dir)
    const store = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const created = await store.create({ platform: 'tiktok', handle: '@tail_recover' }, { caller: 'ui' })

    const results = await Promise.allSettled([
      store.update('missing-id', { displayName: 'Nope' }, { caller: 'ui' }),
      store.update(created.id, { displayName: 'Recovered' }, { caller: 'ui' }),
    ])
    assert.equal(results[0].status, 'rejected')
    assert.equal(results[1].status, 'fulfilled')
    const after = await store.getById(created.id)
    assert.equal(after.displayName, 'Recovered')

    const cfgStore = createConfigStore({ configFile: join(dir, 'config.json') })
    await cfgStore.update({ maxLiveProfiles: 3 })
    await assert.rejects(() => cfgStore.assertAndRecordOrkGeneration('https://team.example', 2).then(() => cfgStore.assertAndRecordOrkGeneration('https://team.example', 1)), /rolled back/)
    await cfgStore.update({ maxLiveProfiles: 5 })
    assert.equal((await cfgStore.load()).maxLiveProfiles, 5)
  })
})
