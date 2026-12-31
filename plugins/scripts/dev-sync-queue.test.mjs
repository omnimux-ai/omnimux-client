import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  devSyncQueuePath,
  runCoalescedDevSync,
} from './dev-sync-queue.mjs'
import { devRuntimeLeasePath } from './dev-runtime-lease.mjs'

function makeScratch() {
  const root = mkdtempSync(join(tmpdir(), 'dev-sync-queue-test-'))
  const devHome = join(root, '.omnimux-dev')
  return { root, devHome, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'

test('dev-sync-queue coalesces 5 concurrent requests into 1 merged sync and 1 conditional restart', async () => {
  const ctx = makeScratch()
  try {
    const syncCalls = []
    const restartCalls = []

    const common = {
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      debounceMs: 120,
      waitMs: 5_000,
      pollMs: 20,
      resolveTargetSha: async () => SHA_1,
      checkSyncCoverage: () => ({ covered: false }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
      runIsolatedSync: async (batch) => {
        syncCalls.push(batch)
        await new Promise((r) => setTimeout(r, 40))
        return { ok: true, syncAction: 'materialized' }
      },
      runConditionalRestart: async (batch) => {
        restartCalls.push(batch)
        return { ok: true, status: 'reloaded' }
      },
    }

    const results = await Promise.all([
      runCoalescedDevSync({ ...common, requester: 'a1', plugins: ['omnimux'] }),
      runCoalescedDevSync({ ...common, requester: 'a2', plugins: ['omnimux-assets'] }),
      runCoalescedDevSync({ ...common, requester: 'a3', plugins: ['omnimux-workflow'] }),
      runCoalescedDevSync({ ...common, requester: 'a4', plugins: ['omnimux', 'omnimux-clip'] }),
      runCoalescedDevSync({ ...common, requester: 'a5', plugins: ['omnimux-assets'], noRestart: true }),
    ])

    assert.equal(syncCalls.length, 1, '5 concurrent requests must trigger exactly 1 materialized sync')
    assert.equal(restartCalls.length, 1, '5 concurrent requests must trigger exactly 1 conditional restart')
    assert.deepEqual(
      syncCalls.at(0).plugins,
      ['omnimux', 'omnimux-assets', 'omnimux-clip', 'omnimux-workflow'],
    )
    assert.equal(syncCalls.at(0).fullScope, false)

    const leaders = results.filter((r) => r.role === 'leader')
    const followers = results.filter((r) => r.role === 'follower')
    assert.equal(leaders.length, 1)
    assert.equal(followers.length, 4)
    assert.equal(leaders.at(0).coalescedCount, 5)
    for (const res of results) {
      assert.equal(res.ok, true)
      assert.equal(res.landedSha, SHA_1)
      assert.equal(res.restartStatus, 'reloaded')
    }
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue skips sync when target SHA is already covered and honors noRestart', async () => {
  const ctx = makeScratch()
  try {
    let syncCount = 0
    let restartCount = 0
    const res = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      noRestart: true,
      debounceMs: 0,
      resolveTargetSha: async () => SHA_1,
      checkSyncCoverage: () => ({ covered: true }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
      runIsolatedSync: async () => { syncCount += 1; return { ok: true } },
      runConditionalRestart: async () => { restartCount += 1; return { ok: true, status: 'up-to-date' } },
    })
    assert.equal(res.ok, true)
    assert.equal(res.syncAction, 'skipped-already-covered')
    assert.equal(res.restartStatus, 'skipped-no-restart')
    assert.equal(syncCount, 0)
    assert.equal(restartCount, 0)
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue reclaims a crashed dead-Leader batch and completes pending work', async () => {
  const ctx = makeScratch()
  try {
    const queuePath = devSyncQueuePath(ctx.devHome)
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    mkdirSync(dirname(queuePath), { recursive: true })
    writeFileSync(queuePath, `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          id: 'dead-req-1',
          requestedSha: SHA_1,
          plugins: ['omnimux-assets'],
          fullScope: false,
          force: false,
          noRestart: false,
          requester: 'crashed',
          pid: 9999998,
          leaderPid: 9999998,
          batchId: 'dead-batch',
          enqueuedAt: new Date(Date.now() - 60_000).toISOString(),
          startedAt: new Date(Date.now() - 55_000).toISOString(),
          status: 'running',
        },
      ],
    }, null, 2)}\n`)
    writeFileSync(leasePath, `${JSON.stringify({
      schemaVersion: 1,
      leaseId: 'dead-lease',
      owner: 'dev-sync-queue:crashed',
      operation: 'sync',
      pid: 9999998,
      acquiredAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })}\n`)

    const syncCalls = []
    const res = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      debounceMs: 0,
      waitMs: 3_000,
      pollMs: 20,
      isAlive: (pid) => pid === process.pid,
      resolveTargetSha: async () => SHA_2,
      checkSyncCoverage: () => ({ covered: false }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
      runIsolatedSync: async (batch) => {
        syncCalls.push(batch)
        return { ok: true, syncAction: 'materialized' }
      },
      runConditionalRestart: async () => ({ ok: true, status: 'restarted' }),
    })

    assert.equal(res.ok, true)
    assert.equal(res.role, 'leader')
    assert.equal(res.coalescedCount, 2)
    assert.deepEqual(syncCalls.at(0).plugins, ['omnimux', 'omnimux-assets'])

    const saved = JSON.parse(readFileSync(queuePath, 'utf8'))
    const deadEntry = saved.entries.find((e) => e.id === 'dead-req-1')
    assert.equal(deadEntry.status, 'completed')
    assert.equal(deadEntry.landedSha, SHA_2)
  } finally {
    ctx.cleanup()
  }
})
