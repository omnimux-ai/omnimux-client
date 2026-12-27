import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createProgressHub } from '../engine/progress-hub.js'
import { createHttpHandler } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createAnalyticsService } from './service.js'
import { createAnalyticsStore } from './store.js'

const tempDirs = []
async function makeFixture({ collectImpl }) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-ana-svc-'))
  tempDirs.push(dir)
  const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const analyticsStore = createAnalyticsStore({ paths })
  const progressHub = createProgressHub({ maxTasks: 50 })
  const collectors = new Map([
    ['tiktok', { collect: collectImpl }],
  ])
  const driver = {
    listProfiles: async () => ({ profiles: [{ id: 'p1' }, { id: 'p2' }] }),
    listProxies: async () => ({ proxies: [] }),
  }
  const analyticsService = createAnalyticsService({
    accountsStore,
    driver,
    analyticsStore,
    collectors,
    progressHub,
  })
  const dispatcher = createSocialDispatcher({
    accountsStore,
    driver,
    analyticsService,
    progressHub,
  })
  const http = createHttpHandler(dispatcher)
  return { accountsStore, analyticsService, progressHub, dispatcher, http }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('AnalyticsService async single-flight dedupe, cancel, and progressHub integration', () => {
  it('returns 202 on async: true, deduplicates concurrent syncs, emits progress, and cancels cleanly via HTTP', async () => {
    let collectCalls = 0
    let releaseFirst
    const firstGate = new Promise((resolve) => { releaseFirst = resolve })
    let firstStartedResolve
    const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve })
    const seenSignals = []

    const fx = await makeFixture({
      collectImpl: async ({ account, signal }) => {
        collectCalls += 1
        seenSignals.push({ accountId: account.id, aborted: Boolean(signal?.aborted) })
        if (collectCalls === 1) {
          firstStartedResolve()
          await firstGate
        }
        return { ok: true, status: 'completed', source: 'local_browser', items: [] }
      },
    })

    await fx.accountsStore.create({ platform: 'tiktok', handle: '@one', profileId: 'p1', loginState: 'logged_in' })
    await fx.accountsStore.create({ platform: 'tiktok', handle: '@two', profileId: 'p2', loginState: 'logged_in' })

    const res1 = await fx.http.dispatch({
      method: 'POST',
      url: '/omnimux/social/analytics/sync',
      body: { platform: 'tiktok', async: true },
    })
    assert.equal(res1.status, 202)
    assert.equal(res1.body.accepted, true)
    assert.ok(String(res1.body.taskId || '').startsWith('analytics_'))

    await firstStarted

    const res2 = await fx.http.dispatch({
      method: 'POST',
      url: '/omnimux/social/analytics/sync',
      body: { platform: 'tiktok', async: true },
    })
    assert.equal(res2.status, 202)
    assert.equal(res2.body.deduplicated, true)
    assert.equal(res2.body.taskId, res1.body.taskId)

    const runningTask = fx.progressHub.list().find((t) => t.id === res1.body.taskId)
    assert.equal(runningTask?.kind, 'analytics')
    assert.equal(runningTask?.status, 'running')

    const cancelRes = await fx.http.dispatch({
      method: 'POST',
      url: `/omnimux/social/analytics/sync/${res1.body.taskId}/cancel`,
      body: {},
    })
    assert.equal(cancelRes.status, 200)
    assert.equal(cancelRes.body.cancelled, true)

    releaseFirst()
    for (let i = 0; i < 30; i += 1) {
      const accTasks = fx.progressHub.list().filter((t) => t.kind === 'analytics')
      if (accTasks.length > 0 && accTasks.every((t) => t.status === 'cancelled')) break
      await new Promise((r) => setTimeout(r, 10))
    }
    await new Promise((r) => setTimeout(r, 20))
    const doneTask = fx.progressHub.list().find((t) => t.id === res1.body.taskId)
    assert.equal(doneTask?.status, 'cancelled')
    assert.equal(collectCalls, 1, 'second account must not start after cancellation')

    // Subsequent sync runs fresh after cleanup and completes synchronously by default
    const syncDefault = await fx.dispatcher.syncAnalytics({ platform: 'tiktok' }, { caller: 'agent' })
    assert.equal(syncDefault.ok, true)
    assert.equal(syncDefault.syncedCount, 2)
    assert.equal(seenSignals.length, 3)
  })
})
