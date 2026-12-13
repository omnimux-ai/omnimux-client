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

  it('aborts inject -> cancelled, marks submitting cancel -> uncertain, preserves confirmed published on race, and protects active/uncertain during scoped clear', async () => {
    let abortObserved = false
    let notifyInjectStarted
    const injectStarted = new Promise((r) => { notifyInjectStarted = r })
    let releaseInject

    let notifySubmitStarted
    const submitStarted = new Promise((r) => { notifySubmitStarted = r })
    let releaseSubmit

    const fx = await setupOrchestratorFixture()
    const dispatcher = createSocialDispatcher({
      accountsStore: fx.accountsStore,
      publishOrchestrator: fx.orchestrator,
    })
    const http = createHttpHandler(dispatcher)

    const adapter = fx.orchestrator.adapters.get('douyin')
    adapter.injectDraft = async ({ signal }) => {
      notifyInjectStarted()
      await new Promise((resolve) => {
        releaseInject = resolve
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
    const recInject = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Cancel during inject',
      accountIds: [acc.id],
    }, { caller: 'ui' })

    const injectRun = fx.orchestrator.publishNow({
      recordId: recInject.id,
      confirm: true,
      async: false,
      caller: 'ui',
    })
    await injectStarted

    const cancelInjectRes = await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${recInject.id}/cancel`,
      body: { taskId: recInject.tasks[0].id },
    })
    assert.equal(cancelInjectRes.status, 200)
    assert.equal(cancelInjectRes.body.record.tasks[0].status, 'cancelled')
    assert.equal(abortObserved, true)
    releaseInject?.()
    await injectRun

    const cancelledRec = await fx.orchestrator.getRecord(recInject.id)
    assert.equal(cancelledRec.status, 'cancelled')

    // Cancelling during submitting must mark uncertain (cancelled_during_submit) rather than optimistic cancelled
    adapter.injectDraft = async () => ({ ok: true, status: 'awaiting_confirm', studioUrl: adapter.studioUrl })
    adapter.submitDraft = async ({ signal }) => {
      notifySubmitStarted()
      await new Promise((resolve) => {
        releaseSubmit = resolve
        if (signal?.aborted) {
          resolve()
          return
        }
        signal?.addEventListener('abort', resolve, { once: true })
      })
      return { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user' }
    }

    const recSubmitting = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Cancel during submit',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    const submitRun = fx.orchestrator.publishNow({
      recordId: recSubmitting.id,
      confirm: true,
      async: false,
      caller: 'ui',
    })
    await submitStarted

    const cancelSubmitRes = await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${recSubmitting.id}/cancel`,
      body: { taskId: recSubmitting.tasks[0].id },
    })
    assert.equal(cancelSubmitRes.status, 200)
    assert.equal(cancelSubmitRes.body.record.tasks[0].status, 'uncertain')
    assert.equal(cancelSubmitRes.body.record.tasks[0].ambiguousAfterSubmit, true)
    assert.equal(cancelSubmitRes.body.record.tasks[0].reasonCode, 'cancelled_during_submit')
    releaseSubmit?.()
    await submitRun

    const uncertainRec = await fx.orchestrator.getRecord(recSubmitting.id)
    assert.equal(uncertainRec.status, 'uncertain')
    assert.equal(uncertainRec.tasks[0].reasonCode, 'cancelled_during_submit')

    // Race check: if submitDraft returns confirmed published right after abort signal fires, keep published!
    let notifyRaceStarted
    const raceStarted = new Promise((r) => { notifyRaceStarted = r })
    let releaseRace
    adapter.submitDraft = async () => {
      notifyRaceStarted()
      await new Promise((resolve) => { releaseRace = resolve })
      return { ok: true, status: 'published', studioUrl: adapter.studioUrl }
    }
    const recRace = await fx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Confirmed published beats late abort',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    const raceRun = fx.orchestrator.publishNow({
      recordId: recRace.id,
      confirm: true,
      async: false,
      caller: 'ui',
    })
    await raceStarted
    await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${recRace.id}/cancel`,
      body: { taskId: recRace.tasks[0].id },
    })
    releaseRace?.()
    await raceRun
    const resolvedRace = await fx.orchestrator.getRecord(recRace.id)
    assert.equal(resolvedRace.status, 'published')

    // Scoped clear preserves active and uncertain records while removing cancelled/published/failed
    const recFailed = await fx.recordsStore.create({ platform: 'douyin', caption: 'Failed drop', accounts: [acc] })
    await fx.recordsStore.updateTask(recFailed.id, recFailed.tasks[0].id, { status: 'failed' })

    const statsRes = await http.dispatch({ method: 'GET', url: `${ROUTE_PREFIX}/publish/records/clear-stats` })
    assert.equal(statsRes.status, 200)
    assert.equal(statsRes.body.stats.finished, 2) // cancelled + published
    assert.equal(statsRes.body.stats.failed, 1)
    assert.equal(statsRes.body.stats.protectedUncertain, 1)

    const clearRes = await http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/clear`,
      body: { scope: 'all_removable', confirm: true },
    })
    assert.equal(clearRes.status, 200)
    assert.equal(clearRes.body.removedCount, 3)
    assert.equal(clearRes.body.remainingCount, 1)
    const remaining = await fx.orchestrator.listRecords()
    assert.deepEqual(remaining.map((r) => r.id), [recSubmitting.id])

    // Cancelling uncertain record rejects cleanly
    await assert.rejects(
      () => fx.orchestrator.cancelTask({ recordId: recSubmitting.id, taskId: recSubmitting.tasks[0].id }),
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

    // Cold-start publishNow (not running before preflight) must still autoClose cleanly even when inspectSession starts the profile
    let coldRunning = false
    const coldStopCalls = []
    let coldSubmitCalls = 0
    const coldFx = await setupOrchestratorFixture({
      withPool: true,
      driverOverrides: {
        listProfiles: async () => ({
          profiles: [{ id: 'prof_cold', name: 'P_cold', running: coldRunning }],
        }),
        launchProfile: async () => ({ ok: true, id: 'prof_cold', profileId: 'prof_cold', reused: coldRunning }),
        stopProfile: async ({ id }) => {
          coldStopCalls.push(id)
          coldRunning = false
          return { ok: true }
        },
      },
    })
    const coldAdapter = coldFx.orchestrator.adapters.get('douyin')
    coldAdapter.inspectSession = async () => {
      coldRunning = true
      return { ok: true, status: 'preflight', studioUrl: coldAdapter.studioUrl }
    }
    coldAdapter.injectDraft = async () => ({ ok: true, status: 'awaiting_confirm', studioUrl: coldAdapter.studioUrl })
    coldAdapter.savePlatformDraft = async () => ({ ok: true, status: 'saved_to_platform_draft', studioUrl: coldAdapter.studioUrl })
    coldAdapter.submitDraft = async () => {
      coldSubmitCalls += 1
      return { ok: true, status: 'published', studioUrl: coldAdapter.studioUrl }
    }

    const coldAcc = await coldFx.accountsStore.create({ platform: 'douyin', handle: '@cold_u', profileId: 'prof_cold', loginState: 'logged_in' })
    const coldRec = await coldFx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Cold start autoclose',
      publishAction: 'platform_draft',
      accountIds: [coldAcc.id],
    }, { caller: 'ui' })
    const doneCold = await coldFx.orchestrator.publishNow({
      recordId: coldRec.id,
      confirm: true,
      autoClose: true,
      headless: true,
      async: false,
      caller: 'ui',
    })
    assert.equal(doneCold.status, 'saved_to_platform_draft')
    assert.deepEqual(coldStopCalls, ['prof_cold'])

    // Confirm step must also block paused/expired accounts if status changed after awaiting_confirm
    const confirmRec = await coldFx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Pause before confirm',
      accountIds: [coldAcc.id],
    }, { caller: 'ui' })
    await coldFx.recordsStore.updateTask(confirmRec.id, confirmRec.tasks[0].id, { status: 'awaiting_confirm' })
    await coldFx.accountsStore.update(coldAcc.id, { status: 'paused' })
    const blockedConfirm = await coldFx.orchestrator.confirmPublish({
      recordId: confirmRec.id,
      confirm: true,
      caller: 'ui',
    })
    assert.equal(coldSubmitCalls, 0)
    assert.equal(blockedConfirm.tasks[0].status, 'failed')
    assert.equal(blockedConfirm.tasks[0].reasonCode, 'account_paused')

    // Even when queued behind another job via confirmPublish({ async: true }), pausing the account mid-queue must still block execution
    await coldFx.accountsStore.update(coldAcc.id, { status: 'active' })
    let releaseQueueHold
    const queueHoldStarted = new Promise((resolve) => {
      coldAdapter.savePlatformDraft = async () => {
        resolve()
        await new Promise((r) => { releaseQueueHold = r })
        return { ok: true, status: 'saved_to_platform_draft', studioUrl: coldAdapter.studioUrl }
      }
    })
    const holderRec = await coldFx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Hold account queue',
      publishAction: 'platform_draft',
      accountIds: [coldAcc.id],
    }, { caller: 'ui' })
    const queuedRec = await coldFx.orchestrator.createDraft({
      platform: 'douyin',
      caption: 'Paused while queued for async confirm',
      accountIds: [coldAcc.id],
    }, { caller: 'ui' })
    await coldFx.recordsStore.updateTask(queuedRec.id, queuedRec.tasks[0].id, { status: 'awaiting_confirm' })

    const holderRun = coldFx.orchestrator.publishNow({
      recordId: holderRec.id,
      confirm: true,
      async: true,
      caller: 'ui',
    })
    await queueHoldStarted
    await coldFx.orchestrator.confirmPublish({
      recordId: queuedRec.id,
      confirm: true,
      async: true,
      caller: 'ui',
    })
    await coldFx.accountsStore.update(coldAcc.id, { status: 'paused' })
    releaseQueueHold?.()
    await holderRun
    const waitDeadline = Date.now() + 2000
    let queuedDone = await coldFx.orchestrator.getRecord(queuedRec.id)
    while (queuedDone.status === 'queued' && Date.now() < waitDeadline) {
      await new Promise((r) => setTimeout(r, 15))
      queuedDone = await coldFx.orchestrator.getRecord(queuedRec.id)
    }
    assert.equal(coldSubmitCalls, 0)
    assert.equal(queuedDone.tasks[0].status, 'failed')
    assert.equal(queuedDone.tasks[0].reasonCode, 'account_paused')
  })
})
