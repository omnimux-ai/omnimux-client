import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { isRetryableTask } from './orchestrator-runtime.js'
import { buildTaskSchedules, computeDeterministicJitterMs, createPublishScheduler } from './publish-scheduler.js'
import { createPublishRecordsStore } from './records-store.js'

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

    const cleared = await recordsStore.clearByScope('all_removable')
    assert.equal(cleared.removedCount, 0)
    assert.equal(cleared.protectedActive, 1)

    await scheduler.dispose()
  })
})
