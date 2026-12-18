import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { createLoginFlowManager } from '../accounts/login-flow.js'
import { createAccountsStore } from '../accounts/store.js'
import { SocialError } from '../errors.js'
import { registerSocialRoutes } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createMediaStore } from '../publish/media-store.js'
import { createPublishOrchestrator } from '../publish/orchestrator.js'
import { createPublishRecordsStore } from '../publish/records-store.js'
import { createRiskController } from '../risk/controller.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { ROUTE_PREFIX } from '../constants.js'
import { createIosDeviceDriver } from './ios-driver.js'
import { createWdaClient } from './ios-wda-client.js'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-dev-perm-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

async function buildDispatcherHarness() {
  const dir = await makeTempDir()
  const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })
  const riskController = createRiskController({ paths })

  const staged = await mediaStore.stageMediaBytes({
    bytes: PNG_HEADER,
    fileName: 'guard.png',
  })

  const driver = {
    listProfiles: async () => [],
    listProxies: async () => [],
  }

  let currentLease = null
  const execCalls = []
  const spawnedProcs = []
  const deviceDriver = {
    async getHostStatus() {
      return { supported: true, devicectl: true, ideviceId: true, iproxy: true }
    },
    async discover() {
      return { ok: true, supported: true, usb: [], wifi: [] }
    },
    getAllLeases() {
      return currentLease ? { [currentLease.deviceId]: { ...currentLease } } : {}
    },
    getLease(id) {
      return currentLease && currentLease.deviceId === id ? { ...currentLease } : null
    },
    acquireLease({ deviceId, accountId, purpose = 'interactive', forceSwitch = false, caller = 'agent' }) {
      const normalizedCaller = caller === 'ui' ? 'ui' : 'agent'
      if (currentLease && currentLease.deviceId === deviceId && currentLease.accountId !== accountId) {
        if (!forceSwitch) throw new SocialError('device-busy', 'Busy', { currentAccountId: currentLease.accountId })
        if (normalizedCaller === 'agent' && (currentLease.purpose === 'publish' || currentLease.ownerCaller === 'ui')) {
          throw new SocialError('device-busy', 'Locked against agent preemption', { canForceSwitch: false })
        }
      }
      currentLease = { deviceId, accountId, purpose, ownerCaller: normalizedCaller, acquiredAt: new Date().toISOString() }
      return { ...currentLease }
    },
    releaseLease({ deviceId, accountId, caller = 'agent' }) {
      const normalizedCaller = caller === 'ui' ? 'ui' : 'agent'
      if (!currentLease || currentLease.deviceId !== deviceId) return { released: false }
      if (accountId && currentLease.accountId !== accountId) return { released: false }
      if (normalizedCaller === 'agent' && (currentLease.purpose === 'publish' || currentLease.ownerCaller === 'ui')) {
        throw new SocialError('permission-denied', 'Agent cannot release UI or publish lease')
      }
      currentLease = null
      return { released: true }
    },
    async connect(id) {
      const d = await devicesStore.getById(id)
      return { ok: true, wdaReady: true, device: d }
    },
    async getHealth(id) {
      const d = await devicesStore.getById(id)
      return { ok: true, wdaReady: true, device: d }
    },
    async disconnect(id, { caller = 'agent', force = false } = {}) {
      if (caller === 'agent' && !force && currentLease?.deviceId === id && currentLease.ownerCaller === 'ui') {
        throw new SocialError('permission-denied', 'Agent cannot disconnect UI-owned lease')
      }
      currentLease = null
      return { ok: true, id }
    },
    async launchPlatformApp(id, platform, bundleId) {
      execCalls.push({ kind: 'launch', id, platform, bundleId })
      return { ok: true, via: 'wda', bundleId: bundleId || 'com.zhiliaoapp.musically' }
    },
    async performAction(id, action) {
      execCalls.push({ kind: 'action', id, action })
      return { ok: true }
    },
    async importStagedMedia(id, preview) {
      execCalls.push({ kind: 'import', id, fileName: preview.fileName })
      return { ok: true, assetCount: 1 }
    },
    async getScreenshot() {
      return { ok: true, mimeType: 'image/png', data: PNG_HEADER }
    },
    async observe(id, opts = {}) {
      execCalls.push({ kind: 'observe', id, opts })
      return { ok: true, deviceId: id, observationId: 'obs_mock_1', elements: [], elementSummary: '', image: null }
    },
    async performBatchActions(id, params = {}) {
      execCalls.push({ kind: 'batch_actions', id, params })
      return { ok: true, deviceId: id, executedCount: Array.isArray(params.actions) ? params.actions.length : 0, skippedCount: 0, steps: [] }
    },
    async openMjpegStream() {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('--frame\r\n'))
          controller.close()
        },
      })
      return { contentType: 'multipart/x-mixed-replace; boundary=frame', body: stream }
    },
    async dispose() {
      spawnedProcs.length = 0
    },
  }

  const loginFlow = createLoginFlowManager({
    driver,
    deviceDriver,
    devicesStore,
    accountsStore,
  })
  const publishOrchestrator = createPublishOrchestrator({
    accountsStore,
    devicesStore,
    driver,
    deviceDriver,
    mediaStore,
    recordsStore,
    riskController,
  })
  const dispatcher = createSocialDispatcher({
    driver,
    devicesStore,
    deviceDriver,
    accountsStore,
    loginFlow,
    riskController,
    publishOrchestrator,
  })

  return {
    dir,
    staged,
    devicesStore,
    accountsStore,
    deviceDriver,
    loginFlow,
    publishOrchestrator,
    dispatcher,
  }
}

describe('iOS device #857 permissions, lease caller isolation, and driver/WDA hardening', () => {
  it('blocks all agent device and account operations on devices bound to agent_usable=false accounts', async () => {
    const env = await buildDispatcherHarness()
    const lockedDev = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-LOCKED-01',
      name: 'Locked Phone',
    })
    const uiOnlyAcc = await env.accountsStore.create({
      runtimeKind: 'device',
      deviceId: lockedDev.id,
      platform: 'tiktok',
      handle: '@ui_only_owner',
      loginState: 'logged_in',
      agent_usable: false,
    })
    await env.accountsStore.create({
      runtimeKind: 'device',
      deviceId: lockedDev.id,
      platform: 'xhs',
      handle: '@agent_co_owner',
      loginState: 'logged_in',
      agent_usable: true,
    })

    const agentBlockedDeviceCalls = [
      { action: 'update', deviceId: lockedDev.id, name: 'Renamed' },
      { action: 'upsert', udid: '00008110-LOCKED-01', transport: 'usb', name: 'Hijack Upsert', autoConnect: false },
      { action: 'connect', deviceId: lockedDev.id },
      { action: 'disconnect', deviceId: lockedDev.id },
      { action: 'health', deviceId: lockedDev.id },
      { action: 'release_lease', deviceId: lockedDev.id },
      { action: 'diagnose', deviceId: lockedDev.id },
      { action: 'events', deviceId: lockedDev.id },
      { action: 'set_maintenance', deviceId: lockedDev.id, maintenance: true },
      { action: 'launch_app', deviceId: lockedDev.id, platform: 'tiktok' },
      { action: 'remote_action', deviceId: lockedDev.id, remoteAction: 'home' },
      { action: 'observe', deviceId: lockedDev.id },
      { action: 'batch_actions', deviceId: lockedDev.id, actions: [{ action: 'home' }] },
      { action: 'import_media', deviceId: lockedDev.id, mediaHash: env.staged.sha256 },
      { action: 'remove', deviceId: lockedDev.id, detachAccounts: true },
    ]
    for (const call of agentBlockedDeviceCalls) {
      await assert.rejects(
        () => env.dispatcher.manageDevices(call, { caller: 'agent' }),
        { code: 'account-not-usable' },
        `expected agent manageDevices(${call.action}) to reject with account-not-usable`,
      )
    }

    const agentBlockedAccountCalls = [
      { action: 'create', runtimeKind: 'device', deviceId: lockedDev.id, platform: 'douyin', handle: '@new_on_locked' },
      { action: 'update', accountId: uiOnlyAcc.id, displayName: 'Tamper' },
      { action: 'launch_browser', accountId: uiOnlyAcc.id },
      { action: 'stop_browser', accountId: uiOnlyAcc.id },
      { action: 'start_login', runtimeKind: 'device', deviceId: lockedDev.id, platform: 'tiktok' },
    ]
    for (const call of agentBlockedAccountCalls) {
      await assert.rejects(
        () => env.dispatcher.manageAccount(call, { caller: 'agent' }),
        { code: 'account-not-usable' },
        `expected agent manageAccount(${call.action}) to reject with account-not-usable`,
      )
    }

    await assert.rejects(
      () => env.publishOrchestrator.createDraft({
        platform: 'tiktok',
        accountIds: [uiOnlyAcc.id],
        mode: 'image',
        caption: 'Should be rejected for agent',
        mediaHashes: [env.staged.sha256],
        caller: 'agent',
      }),
      { code: 'account-not-usable' },
    )

    // Batch health gracefully skips #857-restricted device with account-not-usable instead of halting
    const batchSkipped = await env.dispatcher.manageDevices(
      { action: 'batch_health', deviceIds: [lockedDev.id] },
      { caller: 'agent' },
    )
    assert.equal(batchSkipped.skipped, 1)
    assert.equal(batchSkipped.succeeded, 0)
    assert.equal(batchSkipped.results[0]?.reasonCode, 'account-not-usable')

    // UI caller remains allowed on the same device
    const uiHealth = await env.dispatcher.manageDevices({ action: 'health', deviceId: lockedDev.id }, { caller: 'ui' })
    assert.equal(uiHealth.ok, true)
    await env.publishOrchestrator.dispose()
    await env.loginFlow.dispose()
  })

  it('prevents caller spoofing and agent hijacking/cancelling of UI device login sessions', async () => {
    const env = await buildDispatcherHarness()
    const freeDev = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.10.22',
      name: 'Shared WiFi Phone',
    })

    const started = await env.dispatcher.manageAccount(
      { action: 'start_login', runtimeKind: 'device', deviceId: freeDev.id, platform: 'tiktok', group: 'mobile' },
      { caller: 'ui' },
    )
    assert.equal(started.session.status, 'waiting_device_login')
    assert.equal(env.deviceDriver.getLease(freeDev.id)?.purpose, 'login')
    assert.equal(env.deviceDriver.getLease(freeDev.id)?.ownerCaller, 'ui')

    // Spoofing params.caller: 'ui' while options caller is 'agent' must STILL be rejected
    await assert.rejects(
      () => env.dispatcher.manageAccount(
        {
          action: 'confirm_device_login',
          sessionId: started.session.id,
          handle: '@spoofed_agent',
          caller: 'ui',
        },
        { caller: 'agent' },
      ),
      { code: 'account-permission-owner-only' },
    )
    await assert.rejects(
      () => env.loginFlow.confirmDeviceLogin(
        { sessionId: started.session.id, handle: '@spoofed_direct', caller: 'ui' },
        { caller: 'agent' },
      ),
      { code: 'account-permission-owner-only' },
    )

    // Agent cannot cancel a UI login session or drop its login lease
    await assert.rejects(
      () => env.dispatcher.manageAccount(
        { action: 'cancel_login', sessionId: started.session.id },
        { caller: 'agent' },
      ),
      (err) => err.code === 'account-permission-owner-only' || err.code === 'account-not-usable',
    )
    assert.equal(env.deviceDriver.getLease(freeDev.id)?.ownerCaller, 'ui')

    // Legitimate UI confirm succeeds and releases lease
    const confirmed = await env.dispatcher.manageAccount(
      { action: 'confirm_device_login', sessionId: started.session.id, handle: '@verified_ui_user' },
      { caller: 'ui' },
    )
    assert.equal(confirmed.session.status, 'completed')
    assert.equal(confirmed.account.loginState, 'logged_in')
    assert.equal(confirmed.account.handle, '@verified_ui_user')
    assert.equal(env.deviceDriver.getLease(freeDev.id), null)
    await env.publishOrchestrator.dispose()
    await env.loginFlow.dispose()
  })

  it('enforces single-flight USB tunnels, CLI flag-injection guards, and agent vs ui/publish lease protection in ios-driver', async () => {
    const dir = await makeTempDir()
    const devicesStore = createDevicesStore({ devicesFile: join(dir, 'devices.json') })
    const usbDevice = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-SAFE-0001',
      coreDeviceId: 'CD-SAFE-0001',
      name: 'Tunnel Phone',
    })

    const spawnCalls = []
    const execCalls = []
    const driver = createIosDeviceDriver({
      devicesStore,
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        execCalls.push({ cmd, args })
        return { stdout: 'ok', stderr: '' }
      },
      spawnImpl(cmd, args) {
        spawnCalls.push({ cmd, args })
        const child = new EventEmitter()
        child.pid = 40000 + spawnCalls.length
        child.exitCode = null
        child.signalCode = null
        child.killed = false
        child.stderr = new EventEmitter()
        child.kill = () => {
          child.killed = true
          child.emit('exit', 0, null)
        }
        return child
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname === '/status') {
          return new Response(JSON.stringify({ value: { ready: true, os: { version: '18.2' } } }), { status: 200 })
        }
        if (u.pathname === '/session') {
          return new Response(JSON.stringify({ value: { sessionId: 'wda-s1' } }), { status: 200 })
        }
        if (u.pathname.endsWith('/wda/activeAppInfo')) {
          return new Response(JSON.stringify({ value: { bundleId: 'com.apple.springboard' } }), { status: 200 })
        }
        throw new Error(`ECONNREFUSED ${u.pathname}`)
      },
    })

    // Concurrent connect() on USB device must share a single-flight lock and spawn only one iproxy pair
    const [c1, c2] = await Promise.all([driver.connect(usbDevice.id), driver.connect(usbDevice.id)])
    assert.equal(c1.wdaReady, true)
    assert.equal(c2.wdaReady, true)
    assert.equal(spawnCalls.length, 2, 'single-flight tunnel lock must avoid duplicate iproxy spawns')

    // Flag injection rejection on UDID / bundleId and --text=... safe devicectl argument passing
    await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-SAFE-0002',
      coreDeviceId: '--help',
      name: 'Bad CoreDevice',
    }).then(async (badDev) => {
      await assert.rejects(
        () => driver.launchPlatformApp(badDev.id, null, 'com.zhiliaoapp.musically'),
        { code: 'invalid-input' },
      )
    })
    await assert.rejects(
      () => driver.launchPlatformApp(usbDevice.id, null, '--malicious-bundle'),
      { code: 'invalid-input' },
    )
    await driver.performAction(usbDevice.id, { action: 'pasteboard', text: '--evil-flag' })
    const pasteCall = execCalls.find((c) => c.cmd === 'xcrun' && c.args.includes('pasteboard'))
    if (pasteCall) {
      assert.equal(pasteCall.args.includes('copy'), true)
      assert.equal(pasteCall.args.includes('--file'), true)
      assert.equal(pasteCall.args.includes('--evil-flag'), false)
    }

    // Lease isolation: UI interactive lease cannot be released, disconnected, or preempted by agent
    driver.acquireLease({ deviceId: usbDevice.id, accountId: 'acc_ui', purpose: 'interactive', caller: 'ui' })
    assert.throws(
      () => driver.acquireLease({ deviceId: usbDevice.id, accountId: 'acc_ag', purpose: 'interactive', forceSwitch: true, caller: 'agent' }),
      (err) => err.code === 'device-busy' && err.details?.canForceSwitch === false,
    )
    assert.throws(
      () => driver.releaseLease({ deviceId: usbDevice.id, accountId: 'acc_ui', caller: 'agent' }),
      { code: 'device-busy' },
    )
    await assert.rejects(
      () => driver.disconnect(usbDevice.id, { caller: 'agent' }),
      { code: 'device-busy' },
    )
    assert.equal(driver.releaseLease({ deviceId: usbDevice.id, caller: 'ui' }).released, true)

    await driver.dispose()
  })

  it('hardens WDA HTTP client (redirect: error, PNG check, MJPEG Content-Type) and /devices/:id/stream route', async () => {
    const client = createWdaClient({
      host: '192.168.1.90',
      wdaPort: 8100,
      mjpegPort: 9100,
      fetchImpl: async (url, init) => {
        assert.equal(init?.redirect, 'error', 'WDA client must reject HTTP redirects')
        const u = new URL(url)
        if (u.pathname === '/screenshot') {
          return new Response(JSON.stringify({ value: Buffer.from('not-a-png').toString('base64') }), { status: 200 })
        }
        if (u.port === '9100') {
          return new Response('<html>not mjpeg</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
        }
        return new Response(JSON.stringify({ value: {} }), { status: 200 })
      },
    })

    await assert.rejects(() => client.getScreenshot(), { code: 'wda-unavailable' })
    await assert.rejects(() => client.openMjpegStream(), { code: 'wda-unavailable' })

    const env = await buildDispatcherHarness()
    const routes = []
    registerSocialRoutes({ register(r) { routes.push(r); return () => {} } }, env.dispatcher)
    const socialRoute = routes[0]
    assert.ok(socialRoute, 'must register social HTTP route handler')

    const okRes = new PassThrough()
    okRes.status = 0
    okRes.headers = {}
    okRes.headersSent = false
    okRes.setHeader = (k, v) => { okRes.headers[String(k).toLowerCase()] = v }
    okRes.writeHead = (s, h) => {
      okRes.status = s
      okRes.headersSent = true
      Object.entries(h || {}).forEach(([k, v]) => {
        okRes.headers[String(k).toLowerCase()] = v
      })
    }
    const req = new EventEmitter()
    req.method = 'GET'
    req.url = `${ROUTE_PREFIX}/devices/dev_any/stream`
    req.headers = { host: '127.0.0.1:43123' }
    await socialRoute.handler(req, okRes, { principal: { kind: 'owner' } })
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers['content-security-policy'], "sandbox; default-src 'none'")
    assert.ok(String(okRes.headers['content-type']).startsWith('multipart/x-mixed-replace'))

    // Pre-header upstream stream failure must still return JSON 503 instead of corrupted 200 stream
    env.deviceDriver.openMjpegStream = async () => {
      throw new SocialError('wda-unavailable', 'WDA MJPEG offline')
    }
    const errRes = new PassThrough()
    errRes.status = 0
    errRes.body = ''
    errRes.headersSent = false
    errRes.setHeader = () => {}
    errRes.writeHead = (s) => {
      errRes.status = s
      errRes.headersSent = true
    }
    const origEnd = errRes.end.bind(errRes)
    errRes.end = (txt = '') => {
      errRes.body += String(txt)
      return origEnd(txt)
    }
    const errReq = new EventEmitter()
    errReq.method = 'GET'
    errReq.url = `${ROUTE_PREFIX}/devices/dev_any/stream`
    errReq.headers = { host: '127.0.0.1:43123' }
    await socialRoute.handler(errReq, errRes, { principal: { kind: 'owner' } })
    assert.equal(errRes.status, 503)
    assert.equal(JSON.parse(errRes.body).error, 'wda-unavailable')

    await env.publishOrchestrator.dispose()
    await env.loginFlow.dispose()
  })

  it('enforces UI lease isolation on agent batch_actions and Host session auth on /devices/:id/observe and /batch-actions routes', async () => {
    const env = await buildDispatcherHarness()
    const dev = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.10.25',
      name: 'Guarded Fast Phone',
    })

    // UI lease blocks agent batch_actions
    env.deviceDriver.acquireLease({ deviceId: dev.id, accountId: 'acc_ui_hold', purpose: 'interactive', caller: 'ui' })
    await assert.rejects(
      () => env.dispatcher.manageDevices(
        { action: 'batch_actions', deviceId: dev.id, actions: [{ action: 'home' }] },
        { caller: 'agent' },
      ),
      { code: 'device-busy' },
    )
    env.deviceDriver.releaseLease({ deviceId: dev.id, caller: 'ui' })

    const routes = []
    registerSocialRoutes(
      { register(r) { routes.push(r); return () => {} } },
      env.dispatcher,
      undefined,
      { getConnection: () => ({ requestRejection: () => 401 }) },
    )
    const guardedRoute = routes[0]
    assert.ok(guardedRoute)

    const makeMockRes = () => ({
      status: 0,
      body: '',
      writeHead(s) { this.status = s },
      end(txt = '') { this.body += String(txt) },
    })

    const obs401 = makeMockRes()
    await guardedRoute.handler(
      { method: 'GET', url: `${ROUTE_PREFIX}/devices/${dev.id}/observe?includeImage=false`, headers: {} },
      obs401,
    )
    assert.equal(obs401.status, 401)

    const batch401 = makeMockRes()
    await guardedRoute.handler(
      { method: 'POST', url: `${ROUTE_PREFIX}/devices/${dev.id}/batch-actions`, headers: {} },
      batch401,
    )
    assert.equal(batch401.status, 401)

    const authRoutes = []
    registerSocialRoutes({ register(r) { authRoutes.push(r); return () => {} } }, env.dispatcher)
    const authRoute = authRoutes[0]

    const obs200 = makeMockRes()
    await authRoute.handler(
      { method: 'GET', url: `${ROUTE_PREFIX}/devices/${dev.id}/observe?includeImage=false`, headers: { host: '127.0.0.1:43123' } },
      obs200,
      { principal: { kind: 'owner' } },
    )
    assert.equal(obs200.status, 200)
    assert.equal(JSON.parse(obs200.body).observationId, 'obs_mock_1')

    const batchReq = Readable.from([JSON.stringify({ actions: [{ action: 'home' }] })])
    batchReq.method = 'POST'
    batchReq.url = `${ROUTE_PREFIX}/devices/${dev.id}/batch-actions`
    batchReq.headers = { host: '127.0.0.1:43123', 'content-type': 'application/json' }
    const batch200 = makeMockRes()
    await authRoute.handler(
      batchReq,
      batch200,
      { principal: { kind: 'owner' } },
    )
    assert.equal(batch200.status, 200)
    assert.equal(JSON.parse(batch200.body).executedCount, 1)

    await env.publishOrchestrator.dispose()
    await env.loginFlow.dispose()
  })
})
