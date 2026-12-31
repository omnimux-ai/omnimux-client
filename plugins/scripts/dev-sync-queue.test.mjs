import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  buildIsolatedSyncInvocation,
  devSyncQueueLockPath,
  devSyncQueuePath,
  normalizePlugins,
  runCoalescedDevSync,
} from './dev-sync-queue.mjs'
import { RUNTIME_LEASE_ENV_VAR, devRuntimeLeasePath } from './dev-runtime-lease.mjs'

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

test('dev-sync-queue isolates Prod, validates plugin names, and strips dangerous env vars', async () => {
  const ctx = makeScratch()
  try {
    assert.throws(() => normalizePlugins(['--prod']), /无效插件名/)
    assert.throws(() => normalizePlugins(['../evil']), /无效插件名/)
    assert.deepEqual(normalizePlugins(['omnimux-assets', 'omnimux']), ['omnimux', 'omnimux-assets'])

    const prodHome = join(ctx.root, '.omnimux')
    await assert.rejects(
      () => runCoalescedDevSync({ devHome: prodHome, env: { HOME: ctx.root }, resolveTargetSha: async () => SHA_1 }),
      /禁止指向正式版/,
    )

    const prodInv = buildIsolatedSyncInvocation({ devHome: prodHome, env: { HOME: ctx.root } })
    assert.equal(prodInv.ok, false)
    assert.equal(prodInv.error, 'refusing-prod-target')

    const dirtyEnv = {
      HOME: ctx.root,
      OMNIMUX_SYNC_TARGETS: 'prod',
      OMNIMUX_ALLOW_UNMERGED_TARGET: '1',
      OMNIMUX_ALLOW_UNMERGED_MATERIALIZE: '1',
      OMNIMUX_SYNC_FORCE: '1',
      OMNIMUX_SYNC_ISOLATED_ACTIVE: '1',
    }
    const defaultInv = buildIsolatedSyncInvocation({
      devHome: ctx.devHome,
      env: dirtyEnv,
      inheritedLeaseId: 'lease-123',
      plugins: ['omnimux'],
      fullScope: false,
    })
    assert.equal(defaultInv.ok, true)
    assert.ok(defaultInv.args.includes('--dev'))
    assert.equal(defaultInv.env[RUNTIME_LEASE_ENV_VAR], 'lease-123')
    for (const key of ['OMNIMUX_SYNC_TARGETS', 'OMNIMUX_ALLOW_UNMERGED_TARGET', 'OMNIMUX_ALLOW_UNMERGED_MATERIALIZE', 'OMNIMUX_SYNC_FORCE', 'OMNIMUX_SYNC_ISOLATED_ACTIVE']) {
      assert.equal(defaultInv.env[key], undefined)
    }

    const customHome = join(ctx.root, '.omnimux-custom')
    const customInv = buildIsolatedSyncInvocation({
      devHome: customHome,
      env: dirtyEnv,
      inheritedLeaseId: 'lease-alt',
      fullScope: true,
    })
    assert.equal(customInv.ok, true)
    assert.ok(customInv.args.includes(`--target=${customHome}`))
    assert.equal(customInv.env[RUNTIME_LEASE_ENV_VAR], undefined)

    const noWaitInv = buildIsolatedSyncInvocation({
      devHome: ctx.devHome,
      env: { ...dirtyEnv, OMNIMUX_LOCK_WAIT_SECONDS: '300' },
      waitMs: 0,
    })
    assert.equal(noWaitInv.ok, true)
    assert.equal(noWaitInv.args.includes('--no-wait'), true)
    assert.equal(noWaitInv.args.includes('--wait'), false)
    assert.equal(noWaitInv.args.includes('900'), false)
    assert.equal(noWaitInv.env.OMNIMUX_LOCK_WAIT_SECONDS, undefined)

    const customRestartRes = await runCoalescedDevSync({
      devHome: customHome,
      env: { HOME: ctx.root },
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      debounceMs: 0,
      resolveTargetSha: async () => SHA_1,
      checkSyncCoverage: () => ({ covered: false }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
      runIsolatedSync: async () => ({ ok: true, syncAction: 'materialized' }),
    })
    assert.equal(customRestartRes.ok, true)
    assert.equal(customRestartRes.restartStatus, 'skipped-custom-home')
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue fails claimed entries when resolveTargetSha throws and cancels timed-out follower', async () => {
  const ctx = makeScratch()
  try {
    let calls = 0
    const failedRes = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      debounceMs: 0,
      resolveTargetSha: async () => {
        calls += 1
        if (calls === 1) return SHA_1
        throw new Error('fetch boom')
      },
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
    })
    assert.equal(failedRes.ok, false)
    assert.equal(failedRes.role, 'leader')
    assert.match(failedRes.error, /fetch boom/)
    const afterFail = JSON.parse(readFileSync(devSyncQueuePath(ctx.devHome), 'utf8'))
    assert.equal(afterFail.entries.at(0).status, 'failed')

    const timedOut = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux-assets'],
      force: true,
      debounceMs: 0,
      waitMs: 40,
      pollMs: 15,
      resolveTargetSha: async () => SHA_1,
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: true, reason: 'materialize-lock-active', detail: 'busy' }),
    })
    assert.equal(timedOut.ok, false)
    assert.equal(timedOut.error, 'queue-wait-timeout')
    const afterTimeout = JSON.parse(readFileSync(devSyncQueuePath(ctx.devHome), 'utf8'))
    const cancelledEntry = afterTimeout.entries.find((e) => e.force === true)
    assert.equal(cancelledEntry.status, 'cancelled')
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue fails closed on symlinked sync-queue.lock without unlinking', async () => {
  const ctx = makeScratch()
  try {
    const lockPath = devSyncQueueLockPath(ctx.devHome)
    const decoy = join(ctx.root, 'decoy.lock')
    mkdirSync(dirname(lockPath), { recursive: true })
    writeFileSync(decoy, 'decoy')
    symlinkSync(decoy, lockPath)

    await assert.rejects(
      () => runCoalescedDevSync({
        devHome: ctx.devHome,
        repoRoot: ctx.root,
        plugins: ['omnimux'],
        resolveTargetSha: async () => SHA_1,
      }),
      /同步队列锁文件状态不安全/,
    )
    assert.equal(readFileSync(decoy, 'utf8'), 'decoy')
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue marks poisoned queue entry failed instead of leaving it running', async () => {
  const ctx = makeScratch()
  try {
    const queuePath = devSyncQueuePath(ctx.devHome)
    mkdirSync(dirname(queuePath), { recursive: true })
    writeFileSync(queuePath, `${JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          id: 'poisoned-1',
          requestedSha: SHA_1,
          plugins: ['--prod'],
          fullScope: false,
          force: false,
          noRestart: true,
          requester: 'tampered',
          pid: 9999998,
          enqueuedAt: new Date(Date.now() - 10_000).toISOString(),
          status: 'pending',
        },
      ],
    }, null, 2)}\n`)

    const res = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      debounceMs: 0,
      noRestart: true,
      resolveTargetSha: async () => SHA_1,
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
      runIsolatedSync: async () => { throw new Error('must never invoke sync with poisoned plugin') },
    })
    assert.equal(res.ok, false)
    assert.match(res.error, /无效插件名/)
    const saved = JSON.parse(readFileSync(queuePath, 'utf8'))
    assert.equal(saved.entries.find((e) => e.id === 'poisoned-1').status, 'failed')
  } finally {
    ctx.cleanup()
  }
})
