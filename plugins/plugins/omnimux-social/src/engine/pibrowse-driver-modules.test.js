import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as driverModule from './pibrowse-driver.js'
import {
  createPiBrowseDriver,
  normalizeProfilePayload,
  normalizeProxyPayload,
} from './pibrowse-driver.js'
import * as payloadsModule from './pibrowse-payloads.js'
import { createPiBrowseBootstrap } from './pibrowse-bootstrap.js'
import { createPiBrowseResources } from './pibrowse-resources.js'
import { createPiBrowsePages } from './pibrowse-pages.js'
import { SocialError } from '../errors.js'

const EXPECTED_DRIVER_KEYS = [
  'batchCreateProfiles',
  'bindBlocklist',
  'cancelInstall',
  'captureScreenshot',
  'checkFingerprint',
  'checkProxy',
  'clearCache',
  'clearWarmup',
  'clickElement',
  'cloneProfile',
  'configurePaths',
  'createFarm',
  'debugDir',
  'deleteBlocklist',
  'deleteFarm',
  'deleteProxy',
  'dispose',
  'downloadCore',
  'ensureReady',
  'focusProfile',
  'getBlocklist',
  'getMirrorStatus',
  'getPlatformSupport',
  'getRuntimeStatus',
  'getWarmDefaults',
  'getWarmStatus',
  'importProxies',
  'installExtension',
  'installRuntime',
  'isSidecarRunning',
  'launchProfile',
  'listBlocklists',
  'listExtensions',
  'listFarms',
  'listOpenPages',
  'listPersonas',
  'listProfiles',
  'listProxies',
  'listTrash',
  'openCdpPage',
  'openUrl',
  'pauseFarm',
  'previewProfile',
  'probeMcp',
  'purgeTrash',
  'randomizeFingerprint',
  'readPage',
  'reconnectMcp',
  'removeExtension',
  'resetFingerprint',
  'restartSidecar',
  'restoreTrash',
  'saveBlocklist',
  'sniffProxy',
  'startMirror',
  'startSidecar',
  'startWarmup',
  'stopMirror',
  'stopProfile',
  'stopSidecar',
  'stopWarmup',
  'trashProfile',
  'typeElement',
  'upsertProfile',
  'upsertProxy',
]

function createDriverDeps() {
  return {
    paths: { cacheDir: '/tmp/pibrowse-cache', dataDir: '/tmp/pibrowse-data', rootDir: '/tmp/pibrowse-root', socketPath: '/tmp/pibrowse.sock' },
    configStore: { load: async () => ({}), update: async (patch) => patch },
    ipcClient: {},
    installer: { getStatus: () => ({ state: 'idle' }) },
    sidecar: { getStatus: () => ({ running: false, generation: 1 }) },
    mcpBridge: { getStatus: () => ({ connected: false }), sync: async () => ({}) },
    logger: { warn: () => {} },
  }
}

describe('PiBrowseDriver facade contract', () => {
  it('preserves exact 3 module exports, identity re-exports, and all 54 driver keys', () => {
    assert.deepEqual(
      Object.keys(driverModule).sort(),
      ['createPiBrowseDriver', 'normalizeProfilePayload', 'normalizeProxyPayload'],
    )
    assert.equal(normalizeProfilePayload, payloadsModule.normalizeProfilePayload)
    assert.equal(normalizeProxyPayload, payloadsModule.normalizeProxyPayload)

    const driver = createPiBrowseDriver(createDriverDeps())
    assert.deepEqual(Object.keys(driver).sort(), EXPECTED_DRIVER_KEYS)
  })
})

describe('pibrowse-payloads', () => {
  it('normalizes optional IDs, arrays, default personas, profiles, and proxies', () => {
    assert.equal(payloadsModule.cleanOptionalId(' all '), null)
    assert.equal(payloadsModule.cleanOptionalId('  '), null)
    assert.equal(payloadsModule.cleanOptionalId(' proj-1 '), 'proj-1')

    assert.deepEqual(payloadsModule.asArray({ profiles: [{ id: 'p1' }] }, 'profiles'), [{ id: 'p1' }])
    assert.deepEqual(payloadsModule.asArray(null, 'profiles'), [])

    assert.equal(
      payloadsModule.pickDefaultPersonaId([{ id: 'win-11', os: 'win' }, { id: 'mac-14', os: 'mac' }], 'darwin'),
      'mac-14',
    )

    assert.throws(() => normalizeProfilePayload({}), (err) => err instanceof SocialError && err.code === 'invalid-input')
    assert.throws(
      () => normalizeProfilePayload({ name: 'Account A' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    const profile = normalizeProfilePayload({
      name: 'Account A',
      persona: 'mac-14',
      projectId: 'proj-9',
      startUrl: 'https://example.com',
      fp_seed: 123.9,
    })
    assert.equal(profile.project_id, 'proj-9')
    assert.equal(profile.persona_id, 'mac-14')
    assert.deepEqual(profile.start_urls, ['https://example.com'])
    assert.equal(profile.fp_seed, 123)

    assert.throws(() => normalizeProxyPayload({ host: '', port: 8080 }), SocialError)
    assert.throws(() => normalizeProxyPayload({ host: '127.0.0.1', port: 70000 }), SocialError)
    const proxy = normalizeProxyPayload({ host: '127.0.0.1', port: '8080', scheme: 'SOCKS5' })
    assert.equal(proxy.kind, 'socks5')
    assert.equal(proxy.port, 8080)
    assert.equal(proxy.name, '127.0.0.1:8080')
  })
})

describe('pibrowse-resources', () => {
  it('enforces offline fallbacks, proxy-in-use guard, invalid proxy action, and mirror participant count', async () => {
    let deleteCalled = false
    const resources = createPiBrowseResources({
      configStore: { load: async () => ({ geoipPath: null }), update: async () => ({}) },
      ipcClient: {},
      sidecar: { getStatus: () => ({ running: false, generation: 1 }) },
      logger: { warn: () => {} },
      callIpc: async (method) => {
        if (method === 'profiles.list') return [{ id: 'prof-1', name: 'Main', proxy_id: 'px-busy' }]
        if (method === 'proxies.delete') deleteCalled = true
        return {}
      },
      markOfflineIfError: () => false,
      findLocalProfile: async () => null,
    })

    assert.deepEqual(await resources.listProxies(), { proxies: [] })
    assert.deepEqual(await resources.listBlocklists(), { blocklists: [] })
    assert.deepEqual(await resources.listExtensions(), { extensions: [], mirror: { active: false } })
    assert.deepEqual(await resources.getMirrorStatus(), { active: false })

    await assert.rejects(
      () => resources.deleteProxy({ proxyId: 'px-busy' }),
      (err) => err instanceof SocialError && err.code === 'proxy-in-use',
    )
    assert.equal(deleteCalled, false)

    await assert.rejects(
      () => resources.checkProxy({ proxyId: 'px-1', action: 'unsupported' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    await assert.rejects(
      () => resources.startMirror({ profileIds: ['only-one'] }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
  })
})

describe('pibrowse-pages', () => {
  it('enforces offline fallbacks, sidecar-offline guard on openCdpPage, and input validation', async () => {
    const pages = createPiBrowsePages({
      deps: {},
      ipcClient: {},
      sidecar: { getStatus: () => ({ running: false, generation: 1 }) },
      logger: { warn: () => {} },
      liveEndpoints: new Map(),
      callIpc: async () => ({}),
      markOfflineIfError: () => false,
      resolveWsEndpoint: async () => null,
      launchProfile: async () => ({ ok: true }),
    })

    assert.deepEqual(await pages.listOpenPages({ profileId: 'p1' }), [])
    assert.deepEqual(await pages.readPage({ profileId: 'p1' }), { available: false, pages: [], text: '' })

    await assert.rejects(
      () => pages.openCdpPage({ profileId: 'p1' }),
      (err) => err instanceof SocialError && err.code === 'sidecar-offline',
    )

    await assert.rejects(
      () => pages.clickElement({ profileId: 'p1', element: '' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    await assert.rejects(
      () => pages.typeElement({ profileId: '', element: 'el' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    await assert.rejects(
      () => pages.openUrl({ profileId: 'p1', url: '' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
  })
})

describe('pibrowse-bootstrap', () => {
  it('handles user-stopped skip, publishUploadTimeoutSeconds clamping/validation, and isSidecarRunning', async () => {
    const updates = []
    let sidecarRunning = false
    const bootstrap = createPiBrowseBootstrap({
      deps: { platform: process.platform, arch: process.arch },
      paths: { cacheDir: '/tmp/c', dataDir: '/tmp/d', rootDir: '/tmp/r', socketPath: '/tmp/s' },
      configStore: {
        load: async () => ({}),
        update: async (patch) => {
          updates.push(patch)
          return patch
        },
      },
      ipcClient: {},
      installer: { getStatus: () => ({ state: 'idle' }) },
      sidecar: { getStatus: () => ({ running: sidecarRunning, userStopped: true, generation: 1 }) },
      mcpBridge: { getStatus: () => ({}), sync: async () => ({}) },
      logger: { warn: () => {} },
      ensureSidecarRunning: async () => ({ running: true }),
      markOfflineIfError: () => false,
      probeSidecarStatus: async () => null,
    })

    assert.equal(bootstrap.isSidecarRunning(), false)
    sidecarRunning = true
    assert.equal(bootstrap.isSidecarRunning(), true)

    const skipped = await bootstrap.ensureReady()
    assert.equal(skipped.ready, false)
    assert.equal(skipped.skipped, true)
    assert.equal(skipped.reason, 'user-stopped')

    await assert.rejects(
      () => bootstrap.configurePaths({ publishUploadTimeoutSeconds: 'not-a-number' }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )

    await bootstrap.configurePaths({ publishUploadTimeoutSeconds: 45 })
    await bootstrap.configurePaths({ publishUploadTimeoutSeconds: 9999 })
    assert.equal(updates.at(0)?.publishUploadTimeoutSeconds, 120)
    assert.equal(updates.at(1)?.publishUploadTimeoutSeconds, 1800)
  })
})
