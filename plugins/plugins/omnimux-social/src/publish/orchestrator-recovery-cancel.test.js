import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createConfigStore } from '../engine/config-store.js'
import { createResidentSessionPool } from '../engine/resident-session-pool.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { createRiskController } from '../risk/controller.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator } from './orchestrator.js'
import { createPublishRecordsStore } from './records-store.js'

const tempDirs = []
after(async () => {
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })))
})

async function setupOrchestratorFixture({ driverOverrides = {}, withPool = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-social-w1-'))
  tempDirs.push(dir)
  const paths = {
    accountsFile: join(dir, 'accounts.json'),
    configFile: join(dir, 'config.json'),
    mediaDir: join(dir, 'media'),
    publishRecordsFile: join(dir, 'publish-records.json'),
    riskStateFile: join(dir, 'risk-state.json'),
  }
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const configStore = createConfigStore({ configFile: paths.configFile })
  const riskController = createRiskController({ paths })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })

  const driver = {
    listProfiles: async () => ({ profiles: [{ id: 'prof_1', name: 'P1', proxy_id: null }] }),
    listProxies: async () => ({ proxies: [] }),
    openUrl: async ({ profileId, url }) => ({ ok: true, profileId, url }),
    readPage: async () => ({ url: 'https://creator.douyin.com/creator-micro/content/upload', title: 'Studio', text: '' }),
    stopProfile: async () => ({ ok: true }),
    configurePaths: async (patch) => configStore.update(patch),
    ...driverOverrides,
  }

  const sessionPool = withPool
    ? createResidentSessionPool({ driver, configStore })
    : null

  const orchestrator = createPublishOrchestrator({
    accountsStore,
    driver,
    mediaStore,
    recordsStore,
    riskController,
    sessionPool,
    configStore,
  })

  return { dir, paths, accountsStore, configStore, recordsStore, orchestrator, sessionPool, driver }
}

describe('Wave 1 Orchestrator recovery, cancel, scoped clear, preflight block & external window guard', () => {
  it('recovers orphaned active tasks on startup without auto-retrying submitting -> uncertain', async () => {
    const fx = await setupOrchestratorFixture()
    const acc = await fx.accountsStore.create({ platform: 'douyin', handle: '@dy1', profileId: 'prof_1', loginState: 'logged_in' })
    const recQueued = await fx.recordsStore.create({ platform: 'douyin', caption: 'Queued orphan', accounts: [acc] })
    const recSubmit = await fx.recordsStore.create({ platform: 'douyin', caption: 'Submitting orphan', accounts: [acc] })
    const recDone = await fx.recordsStore.create({ platform: 'douyin', caption: 'Finished', accounts: [acc] })

    await fx.recordsStore.updateTask(recQueued.id, recQueued.tasks[0].id, { status: 'inject' })
    await fx.recordsStore.updateTask(recSubmit.id, recSubmit.tasks[0].id, { status: 'submitting' })
    await fx.recordsStore.updateTask(recDone.id, recDone.tasks[0].id, { status: 'published' })

    const recovery = await fx.orchestrator.reconcileOrphanedTasks()
    assert.equal(recovery.recoveredCount, 2)
    assert.equal(recovery.failedCount, 1)
    assert.equal(recovery.uncertainCount, 1)

    const updatedQueued = await fx.orchestrator.getRecord(recQueued.id)
    assert.equal(updatedQueued.status, 'failed')
    assert.equal(updatedQueued.tasks[0].reasonCode, 'interrupted_by_restart')

    const updatedSubmit = await fx.orchestrator.getRecord(recSubmit.id)
    assert.equal(updatedSubmit.status, 'uncertain')
    assert.equal(updatedSubmit.tasks[0].ambiguousAfterSubmit, true)
    assert.equal(updatedSubmit.tasks[0].reasonCode, 'interrupted_by_restart')

    const untouchedDone = await fx.orchestrator.getRecord(recDone.id)
    assert.equal(untouchedDone.status, 'published')
  })

  it('aborts active publish task via cancel_task, rejects cancelling uncertain/published, and protects active/uncertain during scoped clear', async () => {
    let abortObserved = false
    let notifyWaitStarted
    const waitStarted = new Promise((r) => { notifyWaitStarted = r })
    let releaseWait

    const fx = await setupOrchestratorFixture()
    const adapter = fx.orchestrator.adapters.get('douyin')
    adapter.injectDraft = async () => ({ ok: true, status: 'awaiting_confirm', studioUrl: adapter.studioUrl })
    adapter.submitDraft = async ({ signal }) => {
      notifyWaitStarted()
      await new Promise((resolve) => {
        releaseWait = resolve
        if (signal?.aborted) {
          abortObserved = true
          resolve()
          return
        }
        signal?.addEventListener('abort', () => {
          abortObserved = true
          resolve()
        }, { once: true })
      })
      return { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user' }
    }

    const acc = await fx.accountsStore.create({ platform: 'douyin', handle: '@dy_cancel', profileId: 'prof_1', loginState: 'logged_in' })
    const rec = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Cancelable post',
      accountIds: [acc.id],
    }, { caller: 'ui' })

    const runningPromise = fx.orchestrator.publishNow({
      recordId: rec.id,
      confirm: true,
      async: false,
      caller: 'ui',
    })
    await waitStarted

    const dispatcher = createSocialDispatcher({
      accountsStore: fx.accountsStore,
      publishOrchestrator: fx.orchestrator,
    })
    const http = createHttpHandler(dispatcher)

    const cancelRes = await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${rec.id}/cancel`,
      body: { taskId: rec.tasks[0].id },
    })
    assert.equal(cancelRes.status, 200)
    assert.equal(abortObserved, true)
    releaseWait?.()
    await runningPromise

    const cancelledRec = await fx.orchestrator.getRecord(rec.id)
    assert.equal(cancelledRec.status, 'cancelled')

    // Scoped clear preserves active and uncertain records
    const recUncertain = await fx.recordsStore.create({ platform: 'douyin', caption: 'Uncertain keep', accounts: [acc] })
    await fx.recordsStore.updateTask(recUncertain.id, recUncertain.tasks[0].id, { status: 'uncertain', ambiguousAfterSubmit: true })
    const recFailed = await fx.recordsStore.create({ platform: 'douyin', caption: 'Failed drop', accounts: [acc] })
    await fx.recordsStore.updateTask(recFailed.id, recFailed.tasks[0].id, { status: 'failed' })

    const statsRes = await http.dispatch({ method: 'GET', url: `${ROUTE_PREFIX}/publish/records/clear-stats` })
    assert.equal(statsRes.status, 200)
    assert.equal(statsRes.body.stats.finished, 1)
    assert.equal(statsRes.body.stats.failed, 1)
    assert.equal(statsRes.body.stats.protectedUncertain, 1)

    const clearRes = await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/clear`,
      body: { scope: 'all_removable', confirm: true },
    })
    assert.equal(clearRes.status, 200)
    assert.equal(clearRes.body.removedCount, 2)
    assert.equal(clearRes.body.remainingCount, 1)
    const remaining = await fx.orchestrator.listRecords()
    assert.deepEqual(remaining.map((r) => r.id), [recUncertain.id])

    // Cancelling uncertain record rejects cleanly
    await assert.rejects(
      () => fx.orchestrator.cancelTask({ recordId: recUncertain.id, taskId: recUncertain.tasks[0].id }),
      (err) => err instanceof SocialError && err.code === 'uncertain-locked',
    )
  })

  it('blocks paused and expired/probed-needs_login accounts in preflight without launching browser, protects external windows, and serializes via withProfileLock', async () => {
    let inspectCalls = 0
    const stopCalls = []
    const lockOrder = []
    const fx = await setupOrchestratorFixture({
      withPool: true,
      driverOverrides: {
        listProfiles: async () => ({
          profiles: [
            { id: 'prof_1', name: 'P1', running: true },
          ],
        }),
        launchProfile: async () => ({ ok: true, id: 'prof_1', profileId: 'prof_1', reused: true }),
        stopProfile: async ({ id }) => {
          stopCalls.push(id)
          return { ok: true }
        },
      },
    })

    const adapter = fx.orchestrator.adapters.get('douyin')
    adapter.inspectSession = async () => {
      inspectCalls += 1
      return { ok: true, status: 'preflight', studioUrl: adapter.studioUrl }
    }
    adapter.injectDraft = async () => ({ ok: true, status: 'awaiting_confirm', studioUrl: adapter.studioUrl })
    adapter.savePlatformDraft = async () => {
      lockOrder.push('publish')
      return { ok: true, status: 'saved_to_platform_draft', studioUrl: adapter.studioUrl }
    }

    const pausedAcc = await fx.accountsStore.create({ platform: 'douyin', handle: '@paused_u', profileId: 'prof_1', status: 'paused', loginState: 'logged_in' })
    const expiredAcc = await fx.accountsStore.create({ platform: 'douyin', handle: '@expired_u', profileId: 'prof_1', loginState: 'expired' })
    const probedNeedsLogin = await fx.accountsStore.create({ platform: 'douyin', handle: '@probed_u', profileId: 'prof_1', loginState: 'needs_login', lastProbedAt: new Date().toISOString() })

    const recBlocked = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Should block in preflight',
      accountIds: [pausedAcc.id, expiredAcc.id, probedNeedsLogin.id],
    }, { caller: 'ui' })
    const afterPre = await fx.orchestrator.runPreflight({ recordId: recBlocked.id, caller: 'ui' })
    assert.equal(inspectCalls, 0)
    assert.equal(afterPre.tasks[0].status, 'failed')
    assert.equal(afterPre.tasks[0].reasonCode, 'account_paused')
    assert.equal(afterPre.tasks[1].status, 'needs_human_auth')
    assert.equal(afterPre.tasks[1].reasonCode, 'account_login_invalid')
    assert.equal(afterPre.tasks[2].status, 'needs_human_auth')
    assert.equal(afterPre.tasks[2].reasonCode, 'account_login_invalid')

    // Platform draft + profileLock serialization + reused external window never stopped by autoClose
    const liveAcc = await fx.accountsStore.create({ platform: 'douyin', handle: '@live_u', profileId: 'prof_1', loginState: 'logged_in' })
    const draftRec = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Save as draft without closing external window',
      publishAction: 'platform_draft',
      accountIds: [liveAcc.id],
    }, { caller: 'ui' })

    const holdPool = fx.sessionPool.withProfileLock('prof_1', async () => {
      await new Promise((r) => setTimeout(r, 40))
      lockOrder.push('pool_first')
    })
    const draftRun = fx.orchestrator.publishNow({
      recordId: draftRec.id,
      confirm: true,
      autoClose: true,
      headless: true,
      async: false,
      caller: 'ui',
    })
    const [, doneDraft] = await Promise.all([holdPool, draftRun])
    assert.equal(doneDraft.status, 'saved_to_platform_draft')
    assert.deepEqual(lockOrder, ['pool_first', 'publish'])
    assert.deepEqual(stopCalls, [])
  })
})
