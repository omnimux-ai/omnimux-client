import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createSocialDispatcher } from '../dispatcher.js'
import { createHttpHandler } from '../http-routes.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator } from './orchestrator.js'
import { createPublishRuntime, isRetryableTask } from './orchestrator-runtime.js'
import { buildTaskSchedules, computeDeterministicJitterMs, createPublishScheduler } from './publish-scheduler.js'
import { createPublishRecordsStore } from './records-store.js'
import { createSubmitExecutionStage } from './submit-execution.js'

const tempDirs = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

async function makeStore() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-sched-'))
  tempDirs.push(dir)
  return createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'publish-records.json') } })
}

describe('publish-scheduler staggered timing, anti-stampede, and circuit breaker', () => {
  it('computes deterministic positive jitter bounded in [0, +jitterMinutes]', () => {
    const a1 = computeDeterministicJitterMs('pt_abc', 10)
    const a2 = computeDeterministicJitterMs('pt_abc', 10)
    assert.equal(a1, a2)
    assert.ok(a1 >= 0 && a1 <= 10 * 60_000)
    assert.equal(computeDeterministicJitterMs('pt_abc', 0), 0)

    const base = '2026-12-27T10:00:00.000Z'
    const plans = buildTaskSchedules({
      tasks: [{ id: 'pt_1' }, { id: 'pt_2' }],
      startAt: base,
      staggerMinutes: 15,
      jitterMinutes: 8,
    })
    assert.equal(plans.length, 2)
    assert.ok(Date.parse(plans[0].effectiveRunAt) >= Date.parse(base))
    assert.ok(Date.parse(plans[1].scheduledAt) - Date.parse(plans[0].scheduledAt) === 15 * 60_000)
    assert.ok(Date.parse(plans[1].effectiveRunAt) >= Date.parse(plans[1].scheduledAt))
  })

  it('marks overdue tasks beyond grace window as missed without auto-executing, and claims due tasks once', async () => {
    const recordsStore = await makeStore()
    const baseMs = Date.parse('2026-12-27T10:00:00.000Z')
    let now = baseMs
    const rec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Scheduled batch',
      accounts: [
        { id: 'acc_1', platform: 'tiktok', handle: '@one' },
        { id: 'acc_2', platform: 'tiktok', handle: '@two' },
      ],
    })
    await recordsStore.updateTask(rec.id, rec.tasks[0].id, {
      status: 'scheduled',
      scheduledAt: new Date(baseMs - 120 * 60_000).toISOString(),
      effectiveRunAt: new Date(baseMs - 120 * 60_000).toISOString(),
      missedGraceMinutes: 60,
    })
    await recordsStore.updateTask(rec.id, rec.tasks[1].id, {
      status: 'scheduled',
      scheduledAt: new Date(baseMs - 5 * 60_000).toISOString(),
      effectiveRunAt: new Date(baseMs - 5 * 60_000).toISOString(),
      missedGraceMinutes: 60,
    })

    const executed = []
    const notified = []
    const scheduler = createPublishScheduler({
      recordsStore,
      nowMs: () => now,
      executeTask: async ({ taskId }) => {
        executed.push(taskId)
        await recordsStore.updateTask(rec.id, taskId, { status: 'published' })
      },
      notifier: { notifyPublishOutcome: async (info) => notified.push(info) },
    })

    const r1 = await scheduler.tick()
    assert.equal(r1.missed, 1)
    assert.equal(r1.due, 1)
    assert.deepEqual(executed, [rec.tasks[1].id])
    assert.equal(notified[0].status, 'missed')

    // Second tick must never double-fire
    const r2 = await scheduler.tick()
    assert.equal(r2.due, 0)
    assert.equal(executed.length, 1)

    const loaded = await recordsStore.getById(rec.id)
    const missedTask = loaded.tasks.find((t) => t.id === rec.tasks[0].id)
    assert.equal(missedTask.status, 'missed')
    assert.equal(isRetryableTask(missedTask), true)
    assert.equal(isRetryableTask({ status: 'uncertain' }), false)
    assert.equal(isRetryableTask({ status: 'scheduled' }), false)
    assert.equal(isRetryableTask({ status: 'paused_schedule' }), false)

    await scheduler.dispose()
  })

  it('trips same-account auth breaker, protects clear buckets, enforces confirm on emergency pause, and resumes cleanly', async () => {
    const recordsStore = await makeStore()
    const baseMs = Date.parse('2026-12-27T12:00:00.000Z')
    const rec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Multi scheduled',
      accounts: [
        { id: 'acc_a', platform: 'tiktok', handle: '@a' },
        { id: 'acc_a', platform: 'tiktok', handle: '@a' },
        { id: 'acc_b', platform: 'tiktok', handle: '@b' },
      ],
    })
    for (const task of rec.tasks) {
      await recordsStore.updateTask(rec.id, task.id, {
        status: 'scheduled',
        scheduledAt: new Date(baseMs + 30 * 60_000).toISOString(),
        effectiveRunAt: new Date(baseMs + 30 * 60_000).toISOString(),
      })
    }

    const stats = await recordsStore.getClearStats()
    assert.equal(stats.protectedActive, 1)

    const scheduler = createPublishScheduler({
      recordsStore,
      nowMs: () => baseMs,
      executeTask: async () => {},
    })

    // Global emergency pause requires confirm: true
    await assert.rejects(() => scheduler.emergencyPause({ caller: 'ui' }), /confirm: true/)

    const tripped = await scheduler.tripAccountScheduleBreaker('acc_a', 'needs_human_auth')
    assert.equal(tripped.pausedCount, 2)

    let checkedAgent = false
    await assert.rejects(
      () => scheduler.resumePaused({
        accountId: 'acc_a',
        caller: 'agent',
        assertAllowedAccounts: async () => {
          checkedAgent = true
          throw new Error('agent_usable_denied')
        },
      }),
      /agent_usable_denied/,
    )
    assert.equal(checkedAgent, true)

    const resumed = await scheduler.resumePaused({ accountId: 'acc_a', caller: 'ui' })
    assert.equal(resumed.resumedCount, 2)

    const pausedAll = await scheduler.emergencyPause({ confirm: true, caller: 'ui' })
    assert.equal(pausedAll.pausedCount, 3)

    await assert.rejects(
      () => scheduler.resumePaused({ accountId: 'acc_a', rescheduleFrom: 'not-a-date', caller: 'ui' }),
      /rescheduleFrom/,
    )

    const cleared = await recordsStore.clearByScope('all_removable')
    assert.equal(cleared.removedCount, 0)
    assert.equal(cleared.protectedActive, 1)

    await scheduler.dispose()
  })

  it('awaits in-flight execution in dispose and runs breaker, notify, and evidence capture on early inject needs_human_auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-sched-hook-'))
    tempDirs.push(dir)
    const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'publish-records.json') } })
    const mediaStore = createMediaStore({ paths: { mediaDir: join(dir, 'media') } })
    const rec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Early auth exit',
      accounts: [{ id: 'acc_h', platform: 'tiktok', handle: '@h', profileId: 'p_h' }],
    })
    const baseMs = Date.parse('2026-12-27T14:00:00.000Z')
    await recordsStore.updateTask(rec.id, rec.tasks[0].id, {
      status: 'scheduled',
      scheduledAt: new Date(baseMs - 10_000).toISOString(),
      effectiveRunAt: new Date(baseMs - 10_000).toISOString(),
    })

    let finished = false
    const disposeScheduler = createPublishScheduler({
      recordsStore,
      nowMs: () => baseMs,
      executeTask: async () => {
        await new Promise((r) => setTimeout(r, 60))
        finished = true
      },
    })
    const tickPromise = disposeScheduler.tick()
    await new Promise((r) => setTimeout(r, 10))
    await disposeScheduler.dispose({ waitMs: 500 })
    await tickPromise
    assert.equal(finished, true)

    const rec2 = await recordsStore.create({
      platform: 'tiktok',
      title: 'Inject auth test',
      accounts: [{ id: 'acc_auth', platform: 'tiktok', handle: '@auth', profileId: 'p_auth' }],
    })
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
    const breakerCalls = []
    const notifyCalls = []
    const accountsStore = {
      list: async () => [{ id: 'acc_auth', platform: 'tiktok', handle: '@auth', profileId: 'p_auth', status: 'active', loginState: 'logged_in', agent_usable: true }],
      getById: async () => ({ id: 'acc_auth', platform: 'tiktok', handle: '@auth', profileId: 'p_auth', status: 'active', loginState: 'logged_in', agent_usable: true }),
    }
    const driver = {
      listProfiles: async () => ({ profiles: [{ id: 'p_auth', name: 'P' }] }),
      listProxies: async () => ({ proxies: [] }),
    }
    const runtime = createPublishRuntime({ accountsStore, driver, recordsStore, riskController: { acquireWriteSlot: async () => ({ release() {} }) } })
    const adapter = {
      platform: 'tiktok',
      studioUrl: 'https://www.tiktok.com/tiktokstudio/upload',
      injectDraft: async () => ({
        ok: false,
        status: 'needs_human_auth',
        reasonCode: 'captcha_detected',
        message: 'CAPTCHA',
        evidenceBytes: jpegBytes,
      }),
    }
    const stage = createSubmitExecutionStage({
      runtime,
      adapters: { get: () => adapter },
      accountsStore,
      mediaStore,
      driver,
      recordsStore,
      riskController: { acquireWriteSlot: async () => ({ release() {} }) },
      createDraft: async () => rec2,
      executeTaskPreflight: async ({ record, task }) => ({
        passed: true,
        record,
        profile: { id: 'p_auth' },
        account: { id: 'acc_auth', platform: 'tiktok', handle: '@auth', profileId: 'p_auth', status: 'active', loginState: 'logged_in' },
        exitKey: 'direct:local',
        status: task.status,
      }),
      notifier: { notifyPublishOutcome: async (info) => notifyCalls.push(info) },
      getScheduler: () => ({ tripAccountScheduleBreaker: async (accId, reason) => breakerCalls.push({ accId, reason }) }),
    })
    await recordsStore.updateTask(rec2.id, rec2.tasks[0].id, { status: 'queued' })
    await stage.executeClaimedScheduledTask({ recordId: rec2.id, taskId: rec2.tasks[0].id, caller: 'ui' })
    await new Promise((r) => setTimeout(r, 20))
    const savedRec = await recordsStore.getById(rec2.id)
    assert.equal(savedRec.tasks[0].status, 'needs_human_auth')
    assert.ok(savedRec.tasks[0].evidenceImage?.id)
    assert.deepEqual(breakerCalls, [{ accId: 'acc_auth', reason: 'captcha_detected' }])
    assert.equal(notifyCalls[0].status, 'needs_human_auth')
  })

  it('supports atomic reschedule with confirm, future-time, status, and agent_usable guards across orchestrator and HTTP', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-resched-'))
    tempDirs.push(dir)
    const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'publish-records.json') } })
    const mediaStore = createMediaStore({ paths: { mediaDir: join(dir, 'media') } })
    const futureA = Date.now() + 2 * 60 * 60_000
    const futureB = Date.now() + 5 * 60 * 60_000
    const futureC = Date.now() + 8 * 60 * 60_000
    const pastTime = Date.now() - 10 * 60_000

    let agentUsable = true
    const accountsStore = {
      list: async () => [
        { id: 'acc_r1', platform: 'tiktok', handle: '@r1', status: 'active', agent_usable: agentUsable },
        { id: 'acc_r2', platform: 'tiktok', handle: '@r2', status: 'active', agent_usable: true },
      ],
      getById: async (id) => ({ id, platform: 'tiktok', handle: `@${id}`, status: 'active', agent_usable: id === 'acc_r1' ? agentUsable : true }),
    }
    let nudgeCount = 0
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver: { listProfiles: async () => ({ profiles: [] }), listProxies: async () => ({ proxies: [] }) },
      mediaStore,
      recordsStore,
      riskController: { acquireWriteSlot: async () => ({ release() {} }) },
      getScheduler: () => ({ nudge: () => { nudgeCount += 1 } }),
    })

    const rec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Reschedulable post',
      accounts: [
        { id: 'acc_r1', platform: 'tiktok', handle: '@r1' },
        { id: 'acc_r2', platform: 'tiktok', handle: '@r2' },
      ],
    })
    const [t1, t2] = rec.tasks
    await recordsStore.updateTask(rec.id, t1.id, {
      status: 'scheduled',
      scheduledAt: new Date(futureA).toISOString(),
      effectiveRunAt: new Date(futureA).toISOString(),
      jitterMinutes: 5,
    })
    await recordsStore.updateTask(rec.id, t2.id, {
      status: 'paused_schedule',
      reasonCode: 'auth_circuit_breaker',
      scheduledAt: new Date(futureA).toISOString(),
      effectiveRunAt: new Date(futureA).toISOString(),
      jitterMinutes: 0,
    })

    // Missing confirm -> rejected
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: new Date(futureB).toISOString(), caller: 'ui' }),
      /confirm: true/,
    )
    // Invalid / past timestamps -> rejected
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: 'not-a-date', confirm: true, caller: 'ui' }),
      /Invalid scheduledAt/,
    )
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: new Date(pastTime).toISOString(), confirm: true, caller: 'ui' }),
      /past/,
    )

    // Agent caller blocked when agent_usable=false
    agentUsable = false
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: new Date(futureB).toISOString(), confirm: true, caller: 'agent' }),
      /disabled AI access|agent_usable|owner/i,
    )
    agentUsable = true

    // Successful reschedule of scheduled task wakes scheduler
    const updated1 = await orchestrator.rescheduleTask({
      recordId: rec.id,
      taskId: t1.id,
      scheduledAt: new Date(futureB).toISOString(),
      confirm: true,
      caller: 'ui',
    })
    const savedT1 = updated1.tasks.find((t) => t.id === t1.id)
    assert.equal(savedT1.status, 'scheduled')
    assert.equal(savedT1.missedGraceMinutes, 60)
    assert.equal(Date.parse(savedT1.scheduledAt), futureB)
    assert.ok(Date.parse(savedT1.effectiveRunAt) >= futureB)
    assert.equal(nudgeCount, 1)

    // Rescheduling paused_schedule preserves paused status
    const dispatcher = createSocialDispatcher({
      accountsStore,
      publishOrchestrator: orchestrator,
      driver: { listProfiles: async () => ({ profiles: [] }), listProxies: async () => ({ proxies: [] }) },
    })
    const http = createHttpHandler(dispatcher, { warn: () => {}, info: () => {}, error: () => {} })

    const noConfirmRes = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/publish/records/${rec.id}/reschedule`,
      body: { taskId: t2.id, scheduledAt: new Date(futureC).toISOString() },
    })
    assert.equal(noConfirmRes.status, 400)
    assert.equal(noConfirmRes.body.error, 'confirmation-required')

    const httpOk = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/publish/records/${rec.id}/reschedule`,
      body: { taskId: t2.id, scheduledAt: new Date(futureC).toISOString(), confirm: true },
    })
    assert.equal(httpOk.status, 200)
    const savedT2 = httpOk.body.record.tasks.find((t) => t.id === t2.id)
    assert.equal(savedT2.status, 'paused_schedule')
    assert.equal(savedT2.reasonCode, 'auth_circuit_breaker')
    assert.equal(Date.parse(savedT2.scheduledAt), futureC)

    // Disallow published & uncertain tasks
    await recordsStore.updateTask(rec.id, t1.id, { status: 'uncertain', ambiguousAfterSubmit: true })
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: new Date(futureC).toISOString(), confirm: true, caller: 'ui' }),
      /uncertain/,
    )
    await recordsStore.updateTask(rec.id, t1.id, { status: 'published', ambiguousAfterSubmit: false })
    await assert.rejects(
      () => orchestrator.rescheduleTask({ recordId: rec.id, taskId: t1.id, scheduledAt: new Date(futureC).toISOString(), confirm: true, caller: 'ui' }),
      /cannot be rescheduled/,
    )
  })
})
