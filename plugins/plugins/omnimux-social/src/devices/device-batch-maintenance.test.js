import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createLoginFlowManager } from '../accounts/login-flow.js'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createProgressHub } from '../engine/progress-hub.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { preflightDeviceTask, prepareDevicePublish } from '../publish/device-runner.js'
import { createMediaStore } from '../publish/media-store.js'
import { createPublishRecordsStore } from '../publish/records-store.js'
import { createRiskController } from '../risk/controller.js'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-dev-batch-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

async function createBatchTestHarness({ healthDelayMs = 15, probeWdaReady = true } = {}) {
  const dir = await makeTempDir()
  const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })
  const riskController = createRiskController({ paths })
  const progressHub = createProgressHub({ maxTasks: 50 })

  const leases = new Map()
  let activeHealth = 0
  let maxActiveHealth = 0

  const deviceDriver = {
    async getHostStatus() {
      return { supported: true, platform: 'darwin', tools: { devicectl: { available: true }, iproxy: { available: true } } }
    },
    async discover() {
      return { ok: true, supported: true, devices: [] }
    },
    getAllLeases() {
      return Object.fromEntries(leases.entries())
    },
    getLease(id) {
      return leases.get(id) || null
    },
    acquireLease({ deviceId, accountId, purpose = 'interactive', caller = 'ui' }) {
      const lease = { deviceId, accountId, purpose, ownerCaller: caller, acquiredAt: new Date().toISOString() }
      leases.set(deviceId, lease)
      return lease
    },
    releaseLease({ deviceId, accountId, caller = 'agent' }) {
      const current = leases.get(deviceId)
      if (!current) return { released: false }
      if (caller === 'agent' && !accountId) {
        throw new SocialError('invalid-input', 'accountId is required when releasing a device lease as an agent')
      }
      if (caller === 'agent' && current.ownerCaller === 'ui' && current.purpose !== 'publish') {
        throw new SocialError('device-busy', 'Owned by UI')
      }
      const existed = leases.delete(deviceId)
      return { released: existed }
    },
    async connect(id) {
      const device = await devicesStore.getById(id)
      return { ok: true, wdaReady: true, device }
    },
    async disconnect(id) {
      leases.delete(id)
      return { ok: true, id }
    },
    async getHealth(id) {
      activeHealth += 1
      if (activeHealth > maxActiveHealth) maxActiveHealth = activeHealth
      try {
        await new Promise((r) => setTimeout(r, healthDelayMs))
        const device = await devicesStore.update(id, { status: 'ready', wdaReady: true, batteryLevel: 88 })
        return {
          ok: true,
          device,
          wdaReady: true,
          batteryLevel: 88,
          toolchain: { supported: true, tools: { devicectl: { available: true }, iproxy: { available: true } } },
        }
      } finally {
        activeHealth -= 1
      }
    },
    async diagnose(id) {
      const device = await devicesStore.update(id, { lastDiagnosedAt: new Date().toISOString(), status: 'ready', wdaReady: true })
      return {
        ok: true,
        device,
        overall: 'ready',
        summary: '全部 5 项链路检查已通过',
        steps: [{ id: 'wda', label: 'WDA 会话服务', status: 'pass', detail: 'ok', remediation: null }],
        redactedSnapshot: { device: { id: device.id } },
      }
    },
    async probeEndpoint({ transport = 'wifi', host, wdaPort = 8100, mjpegPort = 9100 }) {
      if (!/^(192\.168\.|10\.|172\.16\.|127\.0\.0\.1|localhost)/i.test(String(host || ''))) {
        throw new SocialError('invalid-input', 'Only private LAN or localhost addresses are allowed')
      }
      return {
        ok: true,
        transport,
        host,
        resolvedIp: host,
        wdaPort: Number(wdaPort),
        mjpegPort: Number(mjpegPort),
        wdaReady: probeWdaReady,
        latencyMs: 12,
        screenInfo: { width: 390, height: 844 },
        locked: false,
        activeApp: { bundleId: 'com.apple.springboard' },
        batteryLevel: 90,
        problem: probeWdaReady ? null : 'WDA unreachable',
      }
    },
    async performAction() {
      return { ok: true }
    },
    async launchPlatformApp(_id, _plat, bundleId) {
      return { ok: true, bundleId: bundleId || 'com.zhiliaoapp.musically' }
    },
    async importStagedMedia() {
      return { ok: true }
    },
  }

  const driver = {
    listProfiles: async () => [],
    listProxies: async () => [],
  }

  const publishOrchestrator = {
    openMediaPreview: async (sha256) => mediaStore.openMediaPreview(sha256),
  }

  const loginFlow = createLoginFlowManager({
    driver,
    deviceDriver,
    devicesStore,
    accountsStore,
  })

  const dispatcher = createSocialDispatcher({
    driver,
    devicesStore,
    deviceDriver,
    accountsStore,
    loginFlow,
    riskController,
    publishOrchestrator,
    progressHub,
    logger: { warn() {}, error() {}, info() {} },
  })

  const http = createHttpHandler(dispatcher, { warn() {}, error() {}, info() {} })

  async function invokeHttp(method, pathname, { body = undefined } = {}) {
    return http.dispatch({
      method,
      url: pathname,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body,
    })
  }

  return {
    devicesStore,
    accountsStore,
    riskController,
    progressHub,
    deviceDriver,
    dispatcher,
    getMaxActiveHealth: () => maxActiveHealth,
    resetMaxActiveHealth: () => {
      maxActiveHealth = 0
    },
    leases,
    invokeHttp,
    mediaStore,
    recordsStore,
  }
}

describe('device maintenance mode, bounded batch concurrency, and probe validation', () => {
  it('enforces maintenance lock, publish-lease conflict, auto-release of interactive lease, and publish preflight block', async () => {
    const env = await createBatchTestHarness()
    const dev = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-MAINT-01',
      name: 'Maint Phone',
    })
    const acc = await env.accountsStore.create({
      runtimeKind: 'device',
      deviceId: dev.id,
      platform: 'tiktok',
      handle: '@maint_creator',
      loginState: 'logged_in',
    })

    // Cannot enter maintenance while holding publish lease
    env.deviceDriver.acquireLease({ deviceId: dev.id, accountId: acc.id, purpose: 'publish', caller: 'ui' })
    await assert.rejects(
      () => env.dispatcher.manageDevices({ action: 'set_maintenance', deviceId: dev.id, maintenance: true }, { caller: 'ui' }),
      { code: 'conflict' },
    )

    // Entering maintenance releases interactive lease cleanly
    env.deviceDriver.acquireLease({ deviceId: dev.id, accountId: acc.id, purpose: 'interactive', caller: 'ui' })
    const maintRes = await env.dispatcher.manageDevices(
      { action: 'set_maintenance', deviceId: dev.id, maintenance: true, reason: 'Replacing SIM card' },
      { caller: 'ui' },
    )
    assert.equal(maintRes.ok, true)
    assert.equal(maintRes.device.maintenance, true)
    assert.equal(maintRes.device.maintenanceReason, 'Replacing SIM card')
    assert.equal(maintRes.releasedLease, true)
    assert.equal(env.deviceDriver.getLease(dev.id), null)

    // Blocks agent device control actions
    await assert.rejects(
      () => env.dispatcher.manageDevices({ action: 'launch_app', deviceId: dev.id, platform: 'tiktok' }, { caller: 'agent' }),
      { code: 'device-in-maintenance' },
    )
    await assert.rejects(
      () => env.dispatcher.manageDevices({ action: 'remote_action', deviceId: dev.id, remoteAction: 'wake' }, { caller: 'agent' }),
      { code: 'device-in-maintenance' },
    )
    // Blocks account launch_browser onto maintenance device
    await assert.rejects(
      () => env.dispatcher.manageAccount({ action: 'launch_browser', accountId: acc.id }, { caller: 'ui' }),
      { code: 'device-in-maintenance' },
    )
    // Blocks start_login onto maintenance device
    await assert.rejects(
      () => env.dispatcher.manageAccount({ action: 'start_login', accountId: acc.id }, { caller: 'agent' }),
      { code: 'device-in-maintenance' },
    )
    // Blocks prepareDevicePublish even if device entered maintenance after preflight
    const prepMaint = await prepareDevicePublish({
      account: acc,
      device: maintRes.device,
      record: { platform: 'tiktok', media: [] },
      deviceDriver: env.deviceDriver,
      adapter: { studioUrl: 'https://www.tiktok.com/creator-center/upload' },
    })
    assert.equal(prepMaint.ok, false)
    assert.equal(prepMaint.reasonCode, 'device-in-maintenance')

    // Action update clearing maintenance ignores stale maintenanceReason in payload
    const clearedViaUpdate = await env.dispatcher.manageDevices(
      { action: 'update', deviceId: dev.id, maintenance: false, maintenanceReason: 'stale reason' },
      { caller: 'ui' },
    )
    assert.equal(clearedViaUpdate.device.maintenance, false)
    assert.equal(clearedViaUpdate.device.maintenanceReason, null)

    // Agent entering maintenance passes lease.accountId cleanly for agent-owned interactive lease
    env.deviceDriver.acquireLease({ deviceId: dev.id, accountId: acc.id, purpose: 'interactive', caller: 'agent' })
    const agentMaint = await env.dispatcher.manageDevices(
      { action: 'set_maintenance', deviceId: dev.id, maintenance: true, reason: 'Agent swap' },
      { caller: 'agent' },
    )
    assert.equal(agentMaint.ok, true)
    assert.equal(agentMaint.releasedLease, true)
    assert.equal(env.deviceDriver.getLease(dev.id), null)

    // Blocks publish preflight before connecting
    let driverConnectCalled = false
    const preflight = await preflightDeviceTask({
      account: acc,
      device: agentMaint.device,
      allAccounts: [acc],
      allDevices: [agentMaint.device],
      deviceDriver: {
        ...env.deviceDriver,
        connect: async () => {
          driverConnectCalled = true
          return { ok: true, wdaReady: true, device: agentMaint.device }
        },
      },
      riskController: env.riskController,
      exitKey: `dev:${dev.id}`,
      adapter: { studioUrl: 'https://www.tiktok.com/creator-center/upload' },
    })
    assert.equal(preflight.ok, false)
    assert.equal(preflight.reasonCode, 'device-in-maintenance')
    assert.equal(driverConnectCalled, false)

    // Single remove requires confirm: true and succeeds when confirmed
    const singleNeedConfirm = await env.dispatcher.manageDevices(
      { action: 'remove', deviceId: dev.id, detachAccounts: true },
      { caller: 'ui' },
    )
    assert.equal(singleNeedConfirm.ok, false)
    assert.equal(singleNeedConfirm.error, 'confirmation-required')

    const singleConfirmed = await env.dispatcher.manageDevices(
      { action: 'remove', deviceId: dev.id, detachAccounts: true, confirm: true },
      { caller: 'ui' },
    )
    assert.equal(singleConfirmed.ok, true)

    // Exit maintenance assertion on a fresh device
    const dev2 = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-MAINT-02',
      name: 'Maint Phone 2',
    })
    await env.dispatcher.manageDevices({ action: 'set_maintenance', deviceId: dev2.id, maintenance: true, reason: 'Check' }, { caller: 'ui' })
    const clearRes = await env.dispatcher.manageDevices(
      { action: 'set_maintenance', deviceId: dev2.id, maintenance: false },
      { caller: 'ui' },
    )
    assert.equal(clearRes.device.maintenance, false)
    assert.equal(clearRes.device.maintenanceReason, null)
  })

  it('bounds batch health concurrency to <= 2, skips #857/publish-busy devices, requires confirm on batch remove, and streams 202 progress', async () => {
    const env = await createBatchTestHarness({ healthDelayMs: 25 })
    const devs = []
    for (let i = 1; i <= 5; i += 1) {
      devs.push(
        await env.devicesStore.upsert({
          provider: 'local',
          os: 'ios',
          transport: 'usb',
          udid: `00008110-BATCH-0${i}`,
          name: `Batch Phone ${i}`,
        }),
      )
    }

    const res = await env.dispatcher.manageDevices(
      { action: 'batch_health', deviceIds: devs.map((d) => d.id) },
      { caller: 'ui' },
    )
    assert.equal(res.total, 5)
    assert.equal(res.succeeded, 5)
    assert.equal(env.getMaxActiveHealth() <= 2, true, `expected max concurrent health <= 2, got ${env.getMaxActiveHealth()}`)
    assert.equal(env.getMaxActiveHealth() >= 1, true)

    // Per-device skips for #857 and publish lease under batch wake
    await env.accountsStore.create({
      runtimeKind: 'device',
      deviceId: devs[0].id,
      platform: 'tiktok',
      handle: '@restricted_owner',
      agent_usable: false,
    })
    env.deviceDriver.acquireLease({ deviceId: devs[1].id, accountId: 'acc_pub', purpose: 'publish', caller: 'ui' })

    const wakeRes = await env.dispatcher.manageDevices(
      { action: 'batch', operation: 'wake', deviceIds: devs.map((d) => d.id) },
      { caller: 'agent' },
    )
    assert.equal(wakeRes.succeeded, 3)
    assert.equal(wakeRes.skipped, 2)
    assert.equal(wakeRes.results.find((r) => r.deviceId === devs[0].id)?.reasonCode, 'account-not-usable')
    assert.equal(wakeRes.results.find((r) => r.deviceId === devs[1].id)?.reasonCode, 'device-busy')

    // Batch remove requires confirm: true, then succeeds cleanly when confirmed
    const needConfirm = await env.dispatcher.manageDevices(
      { action: 'batch', operation: 'remove', deviceIds: [devs[4].id] },
      { caller: 'ui' },
    )
    assert.equal(needConfirm.ok, false)
    assert.equal(needConfirm.error, 'confirmation-required')

    const confirmedRemove = await env.dispatcher.manageDevices(
      { action: 'batch', operation: 'remove', deviceIds: [devs[4].id], confirm: true },
      { caller: 'ui' },
    )
    assert.equal(confirmedRemove.ok, true)
    assert.equal(confirmedRemove.succeeded, 1)

    // Async batch updates progressHub and returns accepted: true
    const asyncRes = await env.dispatcher.manageDevices(
      { action: 'batch', operation: 'health', deviceIds: [devs[2].id, devs[3].id], async: true },
      { caller: 'ui' },
    )
    assert.equal(asyncRes.accepted, true)
    assert.ok(asyncRes.taskId)

    for (let i = 0; i < 20; i += 1) {
      const tasks = env.progressHub.list()
      const task = tasks.find((t) => t.id === asyncRes.taskId)
      if (task?.status === 'completed') break
      await new Promise((r) => setTimeout(r, 20))
    }
    const doneTask = env.progressHub.list().find((t) => t.id === asyncRes.taskId)
    assert.equal(doneTask?.status, 'completed')
  })

  it('validates /devices/probe private LAN IP without persisting devices and records redacted events', async () => {
    const env = await createBatchTestHarness()
    const probeHttpOk = await env.invokeHttp('POST', '/omnimux/social/devices/probe', {
      body: { transport: 'wifi', host: '192.168.1.88', wdaPort: 8100, mjpegPort: 9100 },
    })
    assert.equal(probeHttpOk.status, 200)
    assert.equal(probeHttpOk.body.wdaReady, true)
    assert.equal(probeHttpOk.body.resolvedIp, '192.168.1.88')
    assert.equal((await env.devicesStore.list()).length, 0, 'probe must not write to devices ledger')

    const probeSsrf = await env.invokeHttp('POST', '/omnimux/social/devices/probe', {
      body: { transport: 'wifi', host: '8.8.8.8' },
    })
    assert.equal(probeSsrf.status, 400)
    assert.equal(probeSsrf.body.error, 'invalid-input')

    const d = await env.devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'usb',
      udid: '00008110-EVT-01',
      name: 'Event Phone',
    })
    const batch202 = await env.invokeHttp('POST', '/omnimux/social/devices/batch', {
      body: { operation: 'health', deviceIds: [d.id], async: true },
    })
    assert.equal(batch202.status, 202)
    assert.equal(batch202.body.accepted, true)

    await env.dispatcher.manageDevices({ action: 'diagnose', deviceId: d.id }, { caller: 'ui' })
    const ev = await env.dispatcher.manageDevices({ action: 'events', deviceId: d.id, limit: 10 }, { caller: 'ui' })
    assert.ok(ev.events.length >= 1)
    assert.equal(ev.events[0].kind, 'diagnose')
  })
})
