import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalRollup, ROLLUP_FILENAME } from './local-rollup.js'

test('records daily integer counts, persists atomically, and computes G5 north star math', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omnimux-rollup-'))
  try {
    const rollup = createLocalRollup({ dshHome: home, flushDelayMs: 0, retentionDays: 90 })
    const now = new Date('2026-12-31T10:00:00.000Z')

    const empty = await rollup.summarize({ days: 7, now })
    assert.equal(empty.northStar.automatedDeliveries, 0)
    assert.equal(empty.northStar.firstPassDeliveryRate, null)
    assert.equal(empty.northStar.uncertainRate, null)

    rollup.record({ name: 'funnel-social-publish', data: { status: 'published', platform: 'tiktok', publishAction: 'publish', trigger: 'agent' } }, now)
    rollup.record({ name: 'funnel-social-publish', data: { status: 'saved_to_platform_draft', platform: 'xhs', publishAction: 'platform_draft', trigger: 'schedule' } }, now)
    rollup.record({ name: 'funnel-social-publish', data: { status: 'failed', platform: 'youtube', publishAction: 'publish', trigger: 'manual' } }, now)
    rollup.record({ name: 'funnel-social-publish', data: { status: 'uncertain', platform: 'instagram', publishAction: 'publish', trigger: 'agent' } }, now)
    rollup.record({ name: 'funnel-clip-export', data: { mode: 'recipe_batch', status: 'partial', itemCount: 5, succeededCount: 4, failedCount: 1 } }, now)
    rollup.record({ name: 'funnel-workflow-run', data: { status: 'completed', nodeCountBucket: '6-20', trigger: 'unknown' } }, now)
    rollup.record({ name: 'funnel-bot-task', data: { status: 'done', kind: 'task' } }, now)
    rollup.record({ name: 'tab-open', data: { tabId: 'omnimux-assets' } }, now)
    rollup.record({ name: 'tab-close', data: { tabId: 'omnimux-assets', dwellMs: 3200 } }, now)
    rollup.record({ name: 'tool-call', data: { plugin: 'omnimux-social', isError: false } }, now)
    await rollup.flush()

    const diskPath = join(home, 'omnimux-analytics', ROLLUP_FILENAME)
    const persisted = JSON.parse(await readFile(diskPath, 'utf8'))
    assert.equal(persisted.schemaVersion, 1)
    assert.ok(persisted.days['2026-12-31'])

    const summary = await rollup.summarize({ days: 7, now })
    assert.equal(summary.activeDays, 1)
    assert.deepEqual(summary.northStar, {
      automatedDeliveries: 2,
      published: 1,
      savedToPlatformDraft: 1,
      totalPublishAttempts: 4,
      firstPassDeliveryRate: 0.5,
      uncertainCount: 1,
      uncertainRate: 0.25,
    })
    assert.equal(summary.clipExport.recipeBatch.partial, 1)
    assert.equal(summary.clipExport.batchItemsTotal, 5)
    assert.equal(summary.clipExport.batchItemsSucceeded, 4)
    assert.equal(summary.clipExport.batchItemsFailed, 1)
    assert.equal(summary.workflowRun.byStatus.completed, 1)
    assert.equal(summary.botTask.byStatus.done, 1)
    assert.deepEqual(summary.tabs['omnimux-assets'], { opens: 1, dwellMs: 3200 })
    assert.equal(summary.toolCalls.total, 1)
    rollup.dispose()

    // Reload from disk in a fresh instance and verify persistence.
    const reloaded = createLocalRollup({ dshHome: home, flushDelayMs: 0 })
    const reloadedSummary = await reloaded.summarize({ days: 7, now })
    assert.equal(reloadedSummary.northStar.automatedDeliveries, 2)
    reloaded.dispose()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('prunes entries older than retentionDays and filters summarize window', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omnimux-rollup-prune-'))
  try {
    const dir = join(home, 'omnimux-analytics')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, ROLLUP_FILENAME), JSON.stringify({
      schemaVersion: 1,
      days: {
        '2025-01-01': { socialPublish: { byStatus: { published: 99 } } },
        '2026-12-20': { socialPublish: { byStatus: { published: 3 } } },
        '2026-12-30': { socialPublish: { byStatus: { published: 2 } } },
      },
    }))
    const rollup = createLocalRollup({ dshHome: home, retentionDays: 90, flushDelayMs: 0 })
    const now = new Date('2026-12-31T10:00:00.000Z')
    const week = await rollup.summarize({ days: 7, now })
    assert.equal(week.northStar.published, 2)
    const fortnight = await rollup.summarize({ days: 14, now })
    assert.equal(fortnight.northStar.published, 5)
    rollup.record({ name: 'tool-call', data: { plugin: 'omnimux', isError: false } }, now)
    await rollup.flush()
    const persisted = JSON.parse(await readFile(join(dir, ROLLUP_FILENAME), 'utf8'))
    assert.equal(persisted.days['2025-01-01'], undefined)
    rollup.dispose()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('blocks prototype-key mutations and excludes manual uncertain resolution from automated north star metrics', async () => {
  const home = await mkdtemp(join(tmpdir(), 'omnimux-rollup-proto-'))
  try {
    const rollup = createLocalRollup({ dshHome: home, flushDelayMs: 0 })
    const now = new Date('2026-12-31T10:00:00.000Z')
    rollup.record({ name: 'tab-open', data: { tabId: 'toString' } }, now)
    rollup.record({ name: 'tab-open', data: { tabId: 'constructor' } }, now)
    rollup.record({ name: 'stage-open', data: { stage: 'valueOf' } }, now)
    assert.equal(Object.prototype.toString.opens, undefined)
    assert.equal(Object.opens, undefined)
    assert.equal(Object.prototype.valueOf.opens, undefined)

    rollup.record({ name: 'funnel-social-publish', data: { status: 'uncertain', platform: 'tiktok', publishAction: 'publish', trigger: 'agent' } }, now)
    rollup.record({ name: 'funnel-social-resolution', data: { resolution: 'confirmed_published', platform: 'tiktok', publishAction: 'publish', trigger: 'manual' } }, now)

    const summary = await rollup.summarize({ days: 7, now })
    assert.equal(summary.northStar.totalPublishAttempts, 1)
    assert.equal(summary.northStar.automatedDeliveries, 0)
    assert.equal(summary.northStar.uncertainCount, 1)
    assert.equal(summary.northStar.uncertainRate, 1)
    assert.equal(summary.northStar.firstPassDeliveryRate, 0)
    assert.equal(summary.socialResolution.confirmed_published, 1)
    await rollup.flush()
    rollup.dispose()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
