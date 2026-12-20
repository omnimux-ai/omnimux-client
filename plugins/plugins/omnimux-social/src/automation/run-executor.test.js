import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createDevicesStore } from '../devices/store.js'
import { createIosDeviceDriver } from '../devices/ios-driver.js'
import { apply as applySocialPlugin } from '../index.js'
import { ensureSocialDirs, resolveSocialPaths } from '../paths.js'
import { createRiskController } from '../risk/controller.js'
import { createKeywordDictStore } from './dict-store.js'
import { createRunExecutor } from './run-executor.js'
import { createRunLogStore } from './run-log-store.js'
import { createDefaultScriptRegistry } from './script-registry.js'

const tempDirs = []

async function makeTempDir(prefix = 'omx-run-exec-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true, maxRetries: 3 })
  }
})

function buildMockWdaDriver(devicesStore, { initialHealth = 'ready' } = {}) {
  let activeCalls = 0
  let maxConcurrent = 0
  let observeCalls = 0
  const observedOrder = []

  const wdaClientFactory = () => ({
    getStatus: async () => ({ value: { state: initialHealth === 'ready' ? 'success' : null } }),
    isLocked: async () => false,
    getScreenInfo: async () => ({ statusBarSize: { width: 390, height: 20 } }),
    getActiveApp: async () => ({ bundleId: 'com.zhiliaoapp.musically' }),
    launchApp: async () => ({ ok: true }),
    getWindowSize: async () => ({ width: 390, height: 844 }),
    getPageSource: async () => '<XCUIElementTypeApplication name="TikTok"><XCUIElementTypeButton name="Like video" x="340" y="450" width="40" height="40" enabled="true"/></XCUIElementTypeApplication>',
    tap: async () => {
      observeCalls += 1
      return { ok: true }
    },
    swipe: async () => ({ ok: true }),
    typeText: async () => ({ ok: true }),
    pressEnter: async () => ({ ok: true }),
  })

  const driver = createIosDeviceDriver({
    devicesStore,
    execFileImpl: async () => ({ stdout: '', stderr: '' }),
    fetchImpl: async () => ({
      ok: initialHealth === 'ready',
      status: initialHealth === 'ready' ? 200 : 503,
      headers: new Map([['content-type', 'application/json']]),
      async json() {
        return { value: { state: 'success' } }
      },
      async arrayBuffer() {
        return Buffer.from([])
      },
    }),
  })

  // Wrap launchPlatformApp / observe / performAction cleanly atop real lease state in createIosDeviceDriver
  const origAcquire = driver.acquireLease.bind(driver)
  const origRelease = driver.releaseLease.bind(driver)
  const wrapped = {
    ...driver,
    acquireLease: origAcquire,
    releaseLease: origRelease,
    async getHealth(deviceId) {
      const device = await devicesStore.update(deviceId, {
        status: initialHealth,
        wdaReady: initialHealth === 'ready',
      })
      return {
        ok: true,
        device,
        wdaReady: initialHealth === 'ready',
        lease: driver.getLease(deviceId),
        problem: initialHealth === 'ready' ? null : 'mock not ready',
      }
    },
    async launchPlatformApp(deviceId, platform) {
      activeCalls += 1
      maxConcurrent = Math.max(maxConcurrent, activeCalls)
      observedOrder.push(`${driver.getLease(deviceId)?.accountId}:start`)
      await new Promise((r) => setTimeout(r, 15))
      activeCalls -= 1
      observedOrder.push(`${driver.getLease(deviceId)?.accountId}:end`)
      return { ok: true, bundleId: platform === 'tiktok' ? 'com.zhiliaoapp.musically' : platform, via: 'mock' }
    },
    async observe(deviceId) {
      observeCalls += 1
      const wda = wdaClientFactory()
      await wda.getWindowSize()
      return {
        ok: true,
        deviceId,
        observationId: `obs_${observeCalls}`,
        screen: { width: 390, height: 844 },
        elements: [{ index: 0, label: 'Like video', identifier: 'like', enabled: true }],
      }
    },
    async performAction() {
      return { ok: true }
    },
    getMetrics() {
      return { maxConcurrent, observedOrder }
    },
  }

  return wrapped
}

describe('omnimux-social RunExecutor lease isolation, retries, cancel, and lifecycle', () => {
  it('enforces per-device serial execution atop real IosDeviceDriver leases and blocks when UI modal holds lease', async () => {
    const dir = await makeTempDir()
    const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
    await ensureSocialDirs(paths)

    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
    const dictStore = createKeywordDictStore({ paths })
    const runLogStore = createRunLogStore({ paths })
    const riskController = createRiskController({ paths })
    const deviceDriver = buildMockWdaDriver(devicesStore)
    const registry = createDefaultScriptRegistry()

    const device = await devicesStore.upsert({ name: 'iPhone 15', udid: 'real_lease_1', transport: 'wifi', host: '127.0.0.1' })
    const acc1 = await accountsStore.create({
      platform: 'tiktok',
      handle: 'u_one',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })
    const acc2 = await accountsStore.create({
      platform: 'tiktok',
      handle: 'u_two',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    // Direct lease tests on real createIosDeviceDriver
    deviceDriver.acquireLease({ deviceId: device.id, accountId: acc1.id, purpose: 'automation', caller: 'automation' })
    assert.throws(
      () => deviceDriver.acquireLease({ deviceId: device.id, accountId: acc1.id, purpose: 'interactive', caller: 'agent' }),
      (err) => err?.code === 'device-busy',
    )
    assert.throws(
      () => deviceDriver.releaseLease({ deviceId: device.id, accountId: acc1.id, caller: 'agent' }),
      (err) => err?.code === 'device-busy',
    )
    const rel = deviceDriver.releaseLease({ deviceId: device.id, accountId: acc1.id, caller: 'automation' })
    assert.equal(rel.released, true)

    const executor = createRunExecutor({
      scriptRegistry: registry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
      sleep: async () => {},
    })

    // Enqueue 2 parallel batches sharing the SAME physical device -> strictly serialized, maxConcurrent === 1
    const [b1, b2] = await Promise.all([
      executor.enqueueBatch({
        scriptId: 'tiktok.warmup',
        accountIds: [acc1.id],
        params: { browseDurationMinutes: { min: 1, max: 1 }, maxActionsPerRun: 1 },
      }),
      executor.enqueueBatch({
        scriptId: 'tiktok.warmup',
        accountIds: [acc2.id],
        params: { browseDurationMinutes: { min: 1, max: 1 }, maxActionsPerRun: 1 },
      }),
    ])
    const [r1, r2] = await Promise.all([b1.completion, b2.completion])
    assert.equal(r1.status, 'succeeded')
    assert.equal(r2.status, 'succeeded')
    assert.equal(deviceDriver.getMetrics().maxConcurrent, 1)
    assert.equal(deviceDriver.getLease(device.id), null)

    // UI opens screen modal on acc1 (same account!) -> background warmup MUST refuse with device-busy immediately
    deviceDriver.acquireLease({ deviceId: device.id, accountId: acc1.id, purpose: 'interactive', caller: 'ui' })
    const blockedRunRes = await executor.enqueueBatch({
      scriptId: 'tiktok.warmup',
      accountIds: [acc1.id],
      params: { browseDurationMinutes: { min: 1, max: 1 }, maxActionsPerRun: 1 },
      retryPolicy: { maxAutoRetries: 3, backoffMs: 5 },
      waitForCompletion: true,
    })
    assert.equal(blockedRunRes.run.status, 'failed')
    assert.equal(blockedRunRes.run.tasks[0].errorCode, 'device-busy')
    assert.equal(deviceDriver.getLease(device.id)?.ownerCaller, 'ui')
    deviceDriver.releaseLease({ deviceId: device.id, accountId: acc1.id, caller: 'ui' })

    // dryRun creates no persisted run and acquires no leases
    const dryRes = await executor.enqueueBatch({
      scriptId: 'tiktok.warmup',
      accountIds: [acc1.id],
      params: { browseDurationMinutes: { min: 1, max: 1 } },
      dryRun: true,
    })
    assert.equal(dryRes.dryRun, true)
    assert.equal(dryRes.ready, true)
    const runsAfterDry = await runLogStore.listRuns()
    assert.equal(runsAfterDry.total, 3)

    await executor.dispose()
    await deviceDriver.dispose()
  })

  it('supports idempotencyKey dedupe, transient auto-retry, manual retry cap 5 (48000), cancellation, human-auth resume, and orphan reconciliation', async () => {
    const dir = await makeTempDir('omx-exec-cap-')
    const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
    await ensureSocialDirs(paths)

    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
    const dictStore = createKeywordDictStore({ paths })
    const runLogStore = createRunLogStore({ paths })
    const riskController = createRiskController({ paths })
    const deviceDriver = buildMockWdaDriver(devicesStore)

    const device = await devicesStore.upsert({ name: 'iPhone 14', udid: 'cap_u1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'cap_user',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    let behavior = 'transient_then_ok'
    let attempts = 0
    const registry = createDefaultScriptRegistry()
    registry.register({
      id: 'tiktok.warmup',
      name: 'Retry/Cancel Script',
      platform: 'tiktok',
      targetType: 'mobile',
      validateParams: (p) => p,
      preflight: async () => ({ ok: true, checks: [] }),
      execute: async ({ sleep }, signal) => {
        attempts += 1
        if (behavior === 'transient_then_ok') {
          if (attempts === 1) {
            const e = new Error('wda hiccup')
            e.code = 'wda-unavailable'
            throw e
          }
          return { status: 'succeeded', stats: { videosWatched: 1, likes: 0, collects: 0, follows: 0, commentsOpened: 0, searchQueries: [] }, stepsCompleted: ['done'] }
        }
        if (behavior === 'always_fail') {
          throw new Error('hard failure')
        }
        if (behavior === 'human_auth') {
          return { status: 'needs_human_auth', errorCode: '20133', errorMessage: '需要人工登录' }
        }
        if (behavior === 'slow_cancel') {
          await sleep(5_000, signal)
          return { status: 'succeeded', stats: { videosWatched: 1, likes: 0, collects: 0, follows: 0, commentsOpened: 0, searchQueries: [] }, stepsCompleted: ['done'] }
        }
        return { status: 'succeeded', stats: { videosWatched: 1, likes: 0, collects: 0, follows: 0, commentsOpened: 0, searchQueries: [] }, stepsCompleted: ['done'] }
      },
    }, { overwrite: true })

    const executor = createRunExecutor({
      scriptRegistry: registry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
      sleep: async () => {},
    })

    // 1. Transient retry + idempotencyKey dedupe
    const firstSubmit = await executor.enqueueBatch({
      scriptId: 'tiktok.warmup',
      accountIds: [account.id],
      idempotencyKey: 'dedupe_slot_1',
      retryPolicy: { maxAutoRetries: 1, backoffMs: 0 },
      waitForCompletion: true,
    })
    assert.equal(firstSubmit.run.status, 'succeeded')
    assert.equal(firstSubmit.run.tasks[0].autoRetriesUsed, 1)

    const dupSubmit = await executor.enqueueBatch({
      scriptId: 'tiktok.warmup',
      accountIds: [account.id],
      idempotencyKey: 'dedupe_slot_1',
    })
    assert.equal(dupSubmit.deduplicated, true)
    assert.equal(dupSubmit.run.id, firstSubmit.run.id)

    // 2. Manual retry hard cap 5 -> 6th rejects with 48000
    behavior = 'always_fail'
    let curRun = (
      await executor.enqueueBatch({
        scriptId: 'tiktok.warmup',
        accountIds: [account.id],
        retryPolicy: { maxAutoRetries: 0, backoffMs: 0 },
        waitForCompletion: true,
      })
    ).run
    assert.equal(curRun.status, 'failed')

    for (let retryIdx = 1; retryIdx <= 5; retryIdx += 1) {
      const next = await executor.retryRun(curRun.id, { waitForCompletion: true })
      assert.equal(next.run.manualRetryCount, retryIdx)
      curRun = next.run
    }
    await assert.rejects(
      () => executor.retryRun(curRun.id),
      (err) => err?.code === 'quota-exceeded' && err.details?.errorCode === '48000',
    )

    // 3. needs_human_auth + resumeHumanAuth
    behavior = 'human_auth'
    const authRun = (
      await executor.enqueueBatch({
        scriptId: 'tiktok.warmup',
        accountIds: [account.id],
        waitForCompletion: true,
      })
    ).run
    assert.equal(authRun.status, 'needs_human_auth')
    behavior = 'ok'
    const resumed = await executor.resumeHumanAuth(authRun.id, { waitForCompletion: true })
    assert.equal(resumed.run.status, 'succeeded')

    // 4. Orphan reconciliation marks abandoned running runs as failed (20002)
    const orphanSeed = await runLogStore.createRun({
      scriptId: 'tiktok.warmup',
      tasks: [{ accountId: account.id, deviceId: device.id, status: 'running' }],
    })
    const rec = await runLogStore.reconcileOrphanedRuns()
    assert.ok(rec.reconciledIds.includes(orphanSeed.run.id))
    const reconciledRun = await runLogStore.getRunById(orphanSeed.run.id)
    assert.equal(reconciledRun.status, 'failed')
    assert.equal(reconciledRun.tasks[0].errorCode, '20002')

    await executor.dispose()

    // 5. Real abortableSleep cancellation via cancelRun (fresh executor without sleep stub)
    const realSleepExecutor = createRunExecutor({
      scriptRegistry: registry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
    })
    behavior = 'slow_cancel'
    const slow = await realSleepExecutor.enqueueBatch({
      scriptId: 'tiktok.warmup',
      accountIds: [account.id],
    })
    await new Promise((r) => setTimeout(r, 25))
    const cancelled = await realSleepExecutor.cancelRun(slow.run.id)
    assert.equal(cancelled.cancelled, true)
    assert.equal(cancelled.run.status, 'cancelled')
    assert.equal(cancelled.run.tasks[0].errorCode, '20002')
    assert.equal(deviceDriver.getLease(device.id), null)

    await realSleepExecutor.dispose()
    await deviceDriver.dispose()
  })

  it('integrates automation subsystem into plugin apply/dispose lifecycle cleanly', async () => {
    const dir = await makeTempDir('omx-plugin-apply-')
    const disposeHandlers = []
    const ctx = {
      logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      effect(setupFn) {
        const teardown = setupFn()
        if (typeof teardown === 'function') disposeHandlers.push(teardown)
      },
      tools: { register: () => () => {} },
      http: { register: () => () => {} },
      get: () => null,
    }

    const plugin = applySocialPlugin(ctx, {
      dshHome: join(dir, 'dsh'),
      home: join(dir, 'home'),
      autoStart: false,
      automationMaxTimerSliceMs: 5_000,
      execFileImpl: async () => ({ stdout: '', stderr: '' }),
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        headers: new Map(),
        async json() {
          return {}
        },
        async arrayBuffer() {
          return Buffer.from([])
        },
      }),
    })

    try {
      await plugin.automation.start()
      assert.equal(plugin.automation.scriptRegistry.has('tiktok.warmup'), true)
      assert.equal(plugin.automation.planScheduler.getStatus().running, true)

      const dev = await plugin.devicesStore.upsert({ name: 'Integration Phone', udid: 'integ_u1', transport: 'usb' })
      const acc = await plugin.accountsStore.create({
        platform: 'tiktok',
        handle: 'integ_acc',
        deviceId: dev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })

      const { plan } = await plugin.automation.planScheduler.createPlan({
        name: 'Integration Warmup Plan',
        scriptId: 'tiktok.warmup',
        accountIds: [acc.id],
        schedule: { type: 'daily', time: '22:00', timezone: 'UTC' },
      })

      // Preview dryRun inside wired plugin
      const preview = await plugin.automation.planScheduler.runPlanNow(plan.id, { dryRun: true })
      assert.equal(preview.dryRun, true)
      assert.equal(preview.preflightResults[0].checks.some((c) => c.name === 'device_ready'), true)
    } finally {
      for (const fn of disposeHandlers.reverse()) {
        await fn()
      }
      await new Promise((r) => setTimeout(r, 20))
    }
  })

  it('preserves bufferedLogs on thrown script errors and serializes concurrent retryRun calls at the 5-retry cap', async () => {
    const dir = await makeTempDir('omx-run-retry-')
    const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
    await ensureSocialDirs(paths)

    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
    const dictStore = createKeywordDictStore({ paths })
    const runLogStore = createRunLogStore({ paths })
    const riskController = createRiskController({ paths })
    const deviceDriver = buildMockWdaDriver(devicesStore)
    const scriptRegistry = createDefaultScriptRegistry()
    const runExecutor = createRunExecutor({
      scriptRegistry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
      sleep: async () => {},
    })
    try {
      const dev = await devicesStore.upsert({ name: 'iPhone Log', udid: 'log_u1', transport: 'usb' })
      const acc = await accountsStore.create({
        platform: 'tiktok',
        handle: 'log_acc',
        deviceId: dev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })
      scriptRegistry.register({
        id: 'test.boom',
        name: 'Boom',
        platform: 'tiktok',
        targetType: 'mobile',
        version: '1.0.0',
        paramSchema: { type: 'object', properties: {} },
        validateParams: (p) => p || {},
        preflight: async () => ({ ok: true, deviceId: dev.id, checks: [] }),
        execute: async (ctx) => {
          ctx.log?.('info', 'before_boom', 'step before failure')
          throw new Error('boom after log')
        },
      })

      const res = await runExecutor.enqueueBatch({
        scriptId: 'test.boom',
        accountIds: [acc.id],
        params: {},
        waitForCompletion: true,
      })
      assert.equal(res.run.status, 'failed')
      assert.ok(
        res.run.tasks[0].logs.some((l) => l.stage === 'before_boom' && l.message === 'step before failure'),
        'buffered step log must be persisted when execute throws',
      )

      const nearCap = await runLogStore.createRun({
        scriptId: 'test.boom',
        status: 'failed',
        manualRetryCount: 4,
        tasks: [{ accountId: acc.id, deviceId: dev.id, status: 'failed' }],
      })
      const [r1, r2] = await Promise.allSettled([
        runExecutor.retryRun(nearCap.run.id, { waitForCompletion: true }),
        runExecutor.retryRun(nearCap.run.id, { waitForCompletion: true }),
      ])
      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
      const rejected = [r1, r2].filter((r) => r.status === 'rejected')
      assert.equal(fulfilled.length, 1, 'only one concurrent retry may consume the 5th slot')
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0].reason?.details?.errorCode, '48000')
    } finally {
      await runExecutor.dispose()
      await deviceDriver.dispose()
    }
  })

  it('logs a warning when rolling back manualRetriesTriggered fails after enqueueBatch throws', async () => {
    const dir = await makeTempDir('omx-run-rollback-')
    const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
    await ensureSocialDirs(paths)

    const warnings = []
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
    const dictStore = createKeywordDictStore({ paths })
    const runLogStore = createRunLogStore({ paths })
    const riskController = createRiskController({ paths })
    const deviceDriver = buildMockWdaDriver(devicesStore)
    const scriptRegistry = createDefaultScriptRegistry()
    const runExecutor = createRunExecutor({
      scriptRegistry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
      logger: {
        info: () => {},
        debug: () => {},
        error: () => {},
        warn: (msg, meta) => warnings.push({ msg, meta }),
      },
      sleep: async () => {},
    })
    try {
      const dev = await devicesStore.upsert({ name: 'iPhone Rollback', udid: 'rb_u1', transport: 'usb' })
      const acc = await accountsStore.create({
        platform: 'tiktok',
        handle: 'rb_acc',
        deviceId: dev.id,
        runtimeKind: 'device',
        loginState: 'logged_in',
        agent_usable: true,
      })
      const seeded = await runLogStore.createRun({
        scriptId: 'missing.script',
        status: 'failed',
        manualRetryCount: 0,
        tasks: [{ accountId: acc.id, deviceId: dev.id, status: 'failed' }],
      })

      const origUpdateRun = runLogStore.updateRun
      let updateCalls = 0
      runLogStore.updateRun = async (id, patch) => {
        updateCalls += 1
        if (updateCalls === 2) {
          throw new Error('disk write failed on rollback')
        }
        return origUpdateRun(id, patch)
      }

      await assert.rejects(
        () => runExecutor.retryRun(seeded.run.id),
        (err) => err?.code === 'not-found',
      )
      assert.ok(
        warnings.some(
          (w) =>
            w.msg === 'omnimux-social: rollback manualRetriesTriggered warning' &&
            w.meta?.runId === seeded.run.id &&
            String(w.meta?.error).includes('disk write failed on rollback'),
        ),
        'expected logger.warn on manualRetriesTriggered rollback failure',
      )
    } finally {
      await runExecutor.dispose()
      await deviceDriver.dispose()
    }
  })
})
