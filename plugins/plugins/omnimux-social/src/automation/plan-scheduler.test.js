import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createDevicesStore } from '../devices/store.js'
import { createIosDeviceDriver } from '../devices/ios-driver.js'
import { resolveSocialPaths, ensureSocialDirs } from '../paths.js'
import { createKeywordDictStore } from './dict-store.js'
import { createPlanScheduler } from './plan-scheduler.js'
import { computeNextRunAt, createPlanStore, normalizePlanSchedule, normalizeStagger } from './plan-store.js'
import { createRunExecutor } from './run-executor.js'
import { createRunLogStore } from './run-log-store.js'
import { createDefaultScriptRegistry } from './script-registry.js'

const tempDirs = []

async function setupEnv() {
  const root = await mkdtemp(join(tmpdir(), 'omx-plan-sched-'))
  tempDirs.push(root)
  const paths = resolveSocialPaths({ dshHome: join(root, 'dsh'), home: join(root, 'home') })
  await ensureSocialDirs(paths)
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  return { root, paths, accountsStore, devicesStore }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true, maxRetries: 3 })
  }
})

describe('omnimux-social KeywordDictStore & schedule calculation', () => {
  it('enforces uniqueness, trimming, 500-item bound, and blocks deletion when referenced by a plan', async () => {
    const { paths, accountsStore, devicesStore } = await setupEnv()
    const device = await devicesStore.upsert({ name: 'iPhone 15', udid: 'dev_udid_1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'warmup_us_01',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    const planStore = createPlanStore({ paths })
    const dictStore = createKeywordDictStore({
      paths,
      isDictReferenced: (dictId) => planStore.findByDictId(dictId),
    })

    const dict = await dictStore.create({
      name: 'US Beauty Terms',
      category: 'warmup_keyword',
      keywords: [' skincare ', 'morning routine', 'skincare', '  '],
    })
    assert.deepEqual(dict.keywords, ['skincare', 'morning routine'])

    await assert.rejects(
      () => dictStore.create({ name: 'us beauty terms', keywords: ['makeup'] }),
      (err) => err?.code === 'conflict',
    )

    const tooMany = Array.from({ length: 501 }, (_, i) => `kw_${i}`)
    await assert.rejects(
      () => dictStore.update(dict.id, { keywords: tooMany }),
      (err) => err?.code === 'invalid-input',
    )

    const plan = await planStore.create({
      name: 'Morning Warmup',
      scriptId: 'tiktok.warmup',
      accountIds: [account.id],
      dictIds: [dict.id],
      params: { dictId: dict.id, browseDurationMinutes: { min: 10, max: 15 } },
      schedule: { type: 'daily', time: '09:30', timezone: 'Asia/Shanghai' },
    })

    await assert.rejects(
      () => dictStore.remove(dict.id),
      (err) => err?.code === 'conflict' && err.details?.planIds?.includes(plan.id),
    )

    await planStore.remove(plan.id)
    const removed = await dictStore.remove(dict.id)
    assert.equal(removed.removed, true)
  })

  it('computes nextRunAt accurately across IANA timezones, DST transitions, weekly, custom_dates, and once', () => {
    // 2026-03-08 is US Spring Forward DST in America/New_York (02:00 -> 03:00 EDT, UTC-4).
    // 2026-03-07 20:00 EST (UTC-5) = 2026-03-08T01:00:00.000Z
    const beforeDst = Date.parse('2026-03-08T05:00:00.000Z') // 00:00 EST on 2026-03-08
    const nextNyMorning = computeNextRunAt(
      { type: 'daily', time: '09:00', timezone: 'America/New_York' },
      beforeDst,
    )
    // 09:00 EDT (UTC-4) on 2026-03-08 equals 13:00Z
    assert.equal(nextNyMorning, '2026-03-08T13:00:00.000Z')

    // Weekly wraparound: Sunday only [0] starting Monday -> picks next Sunday
    const mondaySh = Date.parse('2026-06-08T02:00:00.000Z') // Monday 10:00 Asia/Shanghai
    const nextSunday = computeNextRunAt(
      { type: 'weekly', daysOfWeek: [0], time: '10:00', timezone: 'Asia/Shanghai' },
      mondaySh,
    )
    assert.equal(nextSunday, '2026-06-14T02:00:00.000Z')

    // custom_dates exhausted returns null
    const exhausted = computeNextRunAt(
      { type: 'custom_dates', dates: ['2025-01-01', '2025-01-02'], time: '08:00', timezone: 'UTC' },
      Date.parse('2025-01-03T00:00:00.000Z'),
    )
    assert.equal(exhausted, null)

    // once plan in future vs past
    const futureIso = '2026-12-20T08:00:00.000Z'
    assert.equal(
      computeNextRunAt({ type: 'once', runAt: futureIso, timezone: 'UTC' }, Date.parse('2026-12-19T00:00:00.000Z')),
      futureIso,
    )
    assert.equal(
      computeNextRunAt({ type: 'once', runAt: futureIso, timezone: 'UTC' }, Date.parse(futureIso)),
      null,
    )

    assert.throws(() => normalizePlanSchedule({ type: 'daily', time: '09:00', timezone: 'Mars/Olympus' }))
    assert.throws(() => normalizeStagger({ mode: 'random', minSeconds: 60, maxSeconds: 10 }))
  })
})

describe('omnimux-social PlanScheduler self-built timer daemon', () => {
  it('uses sliced timers across >1h gaps, advances nextRunAt before execution, and completes once plans', async () => {
    const { paths, accountsStore, devicesStore } = await setupEnv()
    const device = await devicesStore.upsert({ name: 'iPhone SE', udid: 'sched_udid_1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'sched_acct_1',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    const executions = []
    const registry = createDefaultScriptRegistry()
    registry.register({
      id: 'tiktok.warmup',
      name: 'Mock Warmup',
      platform: 'tiktok',
      targetType: 'mobile',
      validateParams: (p) => p,
      preflight: async () => ({ ok: true, checks: [] }),
      execute: async ({ account: acc }) => {
        executions.push(acc.id)
        return { status: 'succeeded', stats: { videosWatched: 1, likes: 0, collects: 0, follows: 0, commentsOpened: 0, searchQueries: [] }, stepsCompleted: ['done'] }
      },
    }, { overwrite: true })

    let clockMs = Date.parse('2026-06-01T00:00:00.000Z')
    const now = () => clockMs
    const armedTimers = []
    let nextTimerId = 1

    const setTimer = (fn, delayMs) => {
      const handle = { id: nextTimerId++, delayMs, fn, cleared: false }
      armedTimers.push(handle)
      return handle
    }
    const clearTimer = (handle) => {
      if (handle) handle.cleared = true
    }

    const planStore = createPlanStore({ paths, now })
    const dictStore = createKeywordDictStore({ paths, now })
    const runLogStore = createRunLogStore({ paths, now })
    const deviceDriver = createIosDeviceDriver({
      devicesStore,
      execFileImpl: async () => ({ stdout: '', stderr: '' }),
    })

    const runExecutor = createRunExecutor({
      scriptRegistry: registry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      now,
      sleep: async () => {},
    })

    const scheduler = createPlanScheduler({
      planStore,
      runExecutor,
      scriptRegistry: registry,
      dictStore,
      accountsStore,
      now,
      maxTimerSliceMs: 30_000,
      setTimer,
      clearTimer,
    })

    const targetIso = '2026-06-01T00:02:00.000Z' // 120s away (> 30s slice)
    const { plan } = await scheduler.createPlan({
      name: 'One-shot distant warmup',
      scriptId: 'tiktok.warmup',
      accountIds: [account.id],
      schedule: { type: 'once', runAt: targetIso, timezone: 'UTC' },
    })

    await scheduler.start()
    const firstActiveTimer = armedTimers.find((t) => !t.cleared)
    assert.ok(firstActiveTimer)
    assert.equal(firstActiveTimer.delayMs, 30_000)

    // Advance 30s: still not due -> re-arms next 30s slice without executing
    clockMs += 30_000
    await firstActiveTimer.fn()
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(executions.length, 0)

    // Advance straight past targetIso and fire latest timer
    clockMs = Date.parse(targetIso)
    const latestTimer = armedTimers.filter((t) => !t.cleared).pop()
    assert.ok(latestTimer)
    await latestTimer.fn()
    await new Promise((r) => setTimeout(r, 25))

    assert.equal(executions.length, 1)
    const updatedPlan = await planStore.getById(plan.id)
    assert.equal(updatedPlan.status, 'completed')
    assert.equal(updatedPlan.nextRunAt, null)
    assert.ok(updatedPlan.lastRunId)

    await scheduler.stop()
    await runExecutor.dispose()
    await deviceDriver.dispose()
  })

  it('reconciles missed schedules on restart without burst replay, enforces 3-strike circuit breaker, and detects conflicts', async () => {
    const { paths, accountsStore, devicesStore } = await setupEnv()
    const device = await devicesStore.upsert({ name: 'iPhone 14', udid: 'cb_udid_1', transport: 'usb' })
    const accountA = await accountsStore.create({
      platform: 'tiktok',
      handle: 'cb_acct_a',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })
    const accountB = await accountsStore.create({
      platform: 'tiktok',
      handle: 'cb_acct_b',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    let shouldFail = true
    const registry = createDefaultScriptRegistry()
    registry.register({
      id: 'tiktok.warmup',
      name: 'Breaker Test Warmup',
      platform: 'tiktok',
      targetType: 'mobile',
      validateParams: (p) => p,
      preflight: async () => ({ ok: true, checks: [] }),
      execute: async () => {
        if (shouldFail) {
          throw new Error('simulated failure')
        }
        return {
          status: 'succeeded',
          stats: { videosWatched: 1, likes: 0, collects: 0, follows: 0, commentsOpened: 0, searchQueries: [] },
          stepsCompleted: ['ok'],
        }
      },
    }, { overwrite: true })

    let clockMs = Date.parse('2026-06-10T01:00:00.000Z') // 09:00 Asia/Shanghai
    const now = () => clockMs
    const planStore = createPlanStore({ paths, now })
    const dictStore = createKeywordDictStore({ paths, now })
    const runLogStore = createRunLogStore({ paths, now })
    const deviceDriver = createIosDeviceDriver({
      devicesStore,
      execFileImpl: async () => ({ stdout: '', stderr: '' }),
    })

    // Seed an overdue daily plan created yesterday (overdue by 1 day) BEFORE scheduler starts
    const overduePlan = await planStore.create({
      name: 'Daily Morning Warmup',
      scriptId: 'tiktok.warmup',
      accountIds: [accountA.id],
      schedule: { type: 'daily', time: '09:30', timezone: 'Asia/Shanghai' },
    })

    // Jump clock forward by 2 days across missed 09:30 slots before startup
    clockMs = Date.parse('2026-06-12T01:00:00.000Z') // 2026-06-12 09:00 Shanghai

    const runExecutor = createRunExecutor({
      scriptRegistry: registry,
      runLogStore,
      dictStore,
      accountsStore,
      devicesStore,
      deviceDriver,
      now,
      sleep: async () => {},
    })

    const scheduler = createPlanScheduler({
      planStore,
      runExecutor,
      scriptRegistry: registry,
      dictStore,
      accountsStore,
      now,
      setTimer: () => ({ id: 1 }),
      clearTimer: () => {},
    })

    const startRes = await scheduler.start()
    assert.ok(startRes.reconciled.advancedIds.includes(overduePlan.id))
    const afterStartRuns = await runLogStore.listRuns()
    assert.equal(afterStartRuns.total, 0, 'missed schedules must NOT replay on startup')

    const reconciledPlan = await planStore.getById(overduePlan.id)
    assert.equal(reconciledPlan.nextRunAt, '2026-06-12T01:30:00.000Z')

    // Conflict check: second plan sharing same physical device within 30 minutes
    const conflicts = await scheduler.detectConflicts({
      name: 'Second Plan Same Phone',
      accountIds: [accountB.id],
      schedule: { type: 'daily', time: '09:45', timezone: 'Asia/Shanghai' },
    })
    assert.equal(conflicts.length, 1)
    assert.deepEqual(conflicts[0].sharedDeviceIds, [device.id])

    // 3 consecutive all-failed scheduled runs -> circuit breaker auto-pauses
    for (let i = 0; i < 3; i += 1) {
      clockMs = Date.parse((await planStore.getById(overduePlan.id)).nextRunAt)
      await scheduler.dispatchDuePlans({ waitForCompletion: true })
    }

    const pausedPlan = await planStore.getById(overduePlan.id)
    assert.equal(pausedPlan.status, 'paused')
    assert.equal(pausedPlan.consecutiveAllFailedBatches, 3)
    assert.equal(pausedPlan.nextRunAt, null)
    assert.match(pausedPlan.pausedReason, /熔断/)

    // Resume resets counter and next success keeps counter at 0
    await scheduler.resumePlan(overduePlan.id)
    const resumedPlan = await planStore.getById(overduePlan.id)
    assert.equal(resumedPlan.status, 'enabled')
    assert.equal(resumedPlan.consecutiveAllFailedBatches, 0)

    shouldFail = false
    clockMs = Date.parse(resumedPlan.nextRunAt)
    await scheduler.dispatchDuePlans({ waitForCompletion: true })
    const healthyPlan = await planStore.getById(overduePlan.id)
    assert.equal(healthyPlan.status, 'enabled')
    assert.equal(healthyPlan.consecutiveAllFailedBatches, 0)

    await scheduler.stop()
    await runExecutor.dispose()
    await deviceDriver.dispose()
  })
})
