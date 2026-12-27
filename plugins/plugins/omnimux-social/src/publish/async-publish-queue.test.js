import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { PUBLISH_STATUSES, ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createCdpPageSession } from '../engine/cdp-session.js'
import { createPiBrowseDriver } from '../engine/pibrowse-driver.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { createRiskController } from '../risk/controller.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator, isRetryableTask } from './orchestrator.js'
import { createPublishRecordsStore } from './records-store.js'

const dirs = []

async function waitForCondition(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeFakeWebSocket(responder) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.sent = []
      this.readyState = 0
      setTimeout(() => {
        this.readyState = 1
        this.emit('open', {})
      }, 0)
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
    }
    emit(type, ev) {
      for (const item of [...(this.listeners.get(type) || [])]) {
        item.fn(ev)
        if (item.once) {
          this.listeners.set(type, (this.listeners.get(type) || []).filter((x) => x !== item))
        }
      }
    }
    send(raw) {
      const req = JSON.parse(raw)
      this.sent.push(req)
      const result = responder(req)
      setTimeout(() => {
        if (result && result.__error) {
          this.emit('message', { data: JSON.stringify({ id: req.id, error: { message: result.__error } }) })
          return
        }
        this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
      }, 0)
    }
    close() {
      this.readyState = 3
      this.emit('close', {})
    }
  }
}

async function makeFixture({ driverOverrides = {}, onPublishedAccount } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-social-async-pub-'))
  dirs.push(dir)
  const paths = {
    accountsFile: join(dir, 'accounts.json'),
    mediaDir: join(dir, 'media'),
    publishRecordsFile: join(dir, 'publish-records.json'),
    riskStateFile: join(dir, 'risk-state.json'),
  }
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const riskController = createRiskController({ paths })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })

  const mockProfiles = [
    { id: 'prof_1', name: 'Profile 1', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_1' },
    { id: 'prof_2', name: 'Profile 2', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_2' },
  ]
  const mockProxies = [
    { id: 'px_1', name: 'US Proxy', host: '198.51.100.10', port: 1080, last_country: 'US', last_ip: '198.51.100.10' },
    { id: 'px_2', name: 'US Proxy 2', host: '198.51.100.11', port: 1080, last_country: 'US', last_ip: '198.51.100.11' },
  ]

  const driver = {
    listProfiles: async () => ({ profiles: mockProfiles }),
    listProxies: async () => ({ proxies: mockProxies }),
    openUrl: async ({ profileId, url }) => ({ ok: true, profileId, url }),
    readPage: async () => ({ url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp', title: 'TikTok Studio', text: 'Select video' }),
    injectTikTokDraft: async () => ({ ok: true, message: 'Injected' }),
    submitTikTokPublish: async () => ({ confirmed: true, publishedUrl: 'https://www.tiktok.com/@demo/video/1' }),
    stopProfile: async () => ({ ok: true }),
    focusProfile: async () => ({ ok: true, focused: true }),
    ...driverOverrides,
  }

  const orchestrator = createPublishOrchestrator({
    accountsStore,
    driver,
    mediaStore,
    recordsStore,
    riskController,
    onPublishedAccount,
  })
  const dispatcher = createSocialDispatcher({
    accountsStore,
    driver,
    publishOrchestrator: orchestrator,
  })
  const http = createHttpHandler(dispatcher)

  return { dir, accountsStore, riskController, recordsStore, orchestrator, dispatcher, http, driver }
}

after(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
})

describe('Async Publish Queue, 202 HTTP Dispatch, and Auth Focus Recovery', () => {
  it('returns 202 queued immediately for UI HTTP publish routes and preserves 200 sync when async=false', async () => {
    const injectGate = makeDeferred()
    const submitGate = makeDeferred()
    const fx = await makeFixture({
      driverOverrides: {
        injectTikTokDraft: async () => {
          await injectGate.promise
          return { ok: true, message: 'Injected' }
        },
        submitTikTokPublish: async () => {
          await submitGate.promise
          return { confirmed: true, publishedUrl: 'https://www.tiktok.com/@demo/video/99' }
        },
      },
    })

    assert.ok(PUBLISH_STATUSES.includes('queued'))
    const acc = await fx.accountsStore.create({ platform: 'tiktok', handle: '@async_user', profileId: 'prof_1' })
    await fx.accountsStore.update(acc.id, { agent_usable: true }, { caller: 'ui' })

    // 1. POST /publish/now defaults to async -> returns 202 with status=queued immediately
    const nowHttp = await fx.http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/now`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', title: 'Async Job 1', visibility: 'private', accountIds: [acc.id], confirm: true },
    })
    assert.equal(nowHttp.status, 202)
    assert.equal(nowHttp.body.record.status, 'queued')
    assert.equal(isRetryableTask(nowHttp.body.record.tasks[0]), false)

    // Delete blocked while active/queued
    await assert.rejects(
      () => fx.orchestrator.deleteRecord({ recordId: nowHttp.body.record.id, confirm: true }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )

    injectGate.resolve()
    submitGate.resolve()

    const finished = await waitForCondition(async () => {
      const rec = await fx.orchestrator.getRecord(nowHttp.body.record.id)
      return rec.status === 'published' ? rec : null
    })
    assert.equal(finished.status, 'published')

    // Deleting now succeeds once settled
    const delRes = await fx.orchestrator.deleteRecord({ recordId: finished.id, confirm: true })
    assert.equal(delRes.ok, true)

    // 2. Existing draft -> /publish-now returns 202 queued; explicit async=false returns 200 sync
    const draft = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Draft Async',
      accountIds: [acc.id],
      headless: false,
    }, { caller: 'ui' })

    const recNowHttp = await fx.http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${draft.id}/publish-now`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { confirm: true },
    })
    assert.equal(recNowHttp.status, 202)
    assert.equal(recNowHttp.body.record.status, 'queued')

    const settledRec = await waitForCondition(async () => {
      const rec = await fx.orchestrator.getRecord(draft.id)
      return rec.status === 'published' ? rec : null
    })
    assert.equal(settledRec.status, 'published')

    // 3. /confirm async returns 202 queued and transitions awaiting_confirm -> queued -> published
    const confirmDraft = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Confirm Async',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    await fx.orchestrator.runPreflight({ recordId: confirmDraft.id, caller: 'ui' })
    const injected = await fx.orchestrator.injectDraft({ recordId: confirmDraft.id, caller: 'ui' })
    assert.equal(injected.status, 'awaiting_confirm')

    const confirmHttp = await fx.http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/records/${confirmDraft.id}/confirm`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { taskId: injected.tasks[0].id, confirm: true },
    })
    assert.equal(confirmHttp.status, 202)
    assert.equal(confirmHttp.body.record.status, 'queued')

    const confirmDone = await waitForCondition(async () => {
      const rec = await fx.orchestrator.getRecord(confirmDraft.id)
      return rec.status === 'published' ? rec : null
    })
    assert.equal(confirmDone.status, 'published')

    // 4. Explicit async=false returns 200 synchronously
    const syncHttp = await fx.http.dispatch({
      method: 'POST',
      url: `${ROUTE_PREFIX}/publish/now`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', title: 'Sync Explicit', visibility: 'private', accountIds: [acc.id], confirm: true, async: false },
    })
    assert.equal(syncHttp.status, 200)
    assert.equal(syncHttp.body.record.status, 'published')
  })

  it('serializes same-account background jobs, preserves headless flag on retry, and cancels unstarted jobs on dispose', async () => {
    const events = []
    const job1Gate = makeDeferred()
    const observedBackgrounds = []
    let callCount = 0

    const fx = await makeFixture({
      driverOverrides: {
        openUrl: async ({ profileId, url, background }) => {
          observedBackgrounds.push({ profileId, url, background })
          return { ok: true, profileId, url }
        },
        injectTikTokDraft: async ({ title }) => {
          callCount += 1
          events.push(`start:${title}`)
          if (title === 'Job 1') {
            await job1Gate.promise
          }
          events.push(`end:${title}`)
          return { ok: true, message: 'Injected' }
        },
        submitTikTokPublish: async () => ({ confirmed: true, publishedUrl: 'https://www.tiktok.com/@demo/video/2' }),
      },
    })

    const acc = await fx.accountsStore.create({ platform: 'tiktok', handle: '@serial_user', profileId: 'prof_1' })
    await fx.accountsStore.update(acc.id, { agent_usable: true }, { caller: 'ui' })

    const r1 = await fx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Job 1',
      accountIds: [acc.id],
      confirm: true,
      async: true,
      caller: 'ui',
    })
    const draft2 = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Job 2',
      accountIds: [acc.id],
      headless: false,
    }, { caller: 'ui' })
    // Omit headless when retrying existing recordId: must preserve draft2.headless === false
    const r2 = await fx.orchestrator.publishNow({
      recordId: draft2.id,
      confirm: true,
      async: true,
      caller: 'ui',
    })

    await waitForCondition(() => events.includes('start:Job 1'))
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(events, ['start:Job 1'])

    job1Gate.resolve()
    await waitForCondition(async () => {
      const done1 = await fx.orchestrator.getRecord(r1.id)
      const done2 = await fx.orchestrator.getRecord(r2.id)
      return done1.status === 'published' && done2.status === 'published'
    })

    assert.deepEqual(events, ['start:Job 1', 'end:Job 1', 'start:Job 2', 'end:Job 2'])
    assert.equal(observedBackgrounds.some((b) => b.background === false), true)

    // Pre-validation rejects un-authorized agent requests before returning queued
    const draft3 = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Agent Denied Async',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    await fx.accountsStore.update(acc.id, { agent_usable: false }, { caller: 'ui' })
    await assert.rejects(
      () => fx.orchestrator.publishNow({ recordId: draft3.id, confirm: true, async: true, caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )
    await fx.accountsStore.update(acc.id, { agent_usable: true }, { caller: 'ui' })

    // Async failure during execution marks task failed instead of hanging in queued
    const failDraft = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Fail In Bg',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    const origAcquire = fx.riskController.acquireWriteSlot
    fx.riskController.acquireWriteSlot = async () => {
      throw new SocialError('rate-limited', 'Simulated write quota breach')
    }
    await fx.orchestrator.publishNow({ recordId: failDraft.id, confirm: true, async: true, caller: 'ui' })
    const failedRec = await waitForCondition(async () => {
      const rec = await fx.orchestrator.getRecord(failDraft.id)
      return rec.status === 'failed' ? rec : null
    })
    assert.equal(failedRec.tasks[0].reasonCode, 'rate-limited')
    fx.riskController.acquireWriteSlot = origAcquire

    // Dispose waits for active work and prevents unstarted queued items from launching
    const blockGate = makeDeferred()
    fx.driver.injectTikTokDraft = async () => {
      callCount += 1
      await blockGate.promise
      return { ok: true }
    }
    await fx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Hold On Dispose',
      accountIds: [acc.id],
      confirm: true,
      async: true,
      caller: 'ui',
    })
    const afterEnqueue = callCount
    const skippedDraft = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Should Skip After Dispose',
      accountIds: [acc.id],
    }, { caller: 'ui' })
    await fx.orchestrator.publishNow({ recordId: skippedDraft.id, confirm: true, async: true, caller: 'ui' })
    const disposePromise = fx.orchestrator.dispose()
    blockGate.resolve()
    await disposePromise
    assert.equal(callCount, afterEnqueue + 1)
  })

  it('auto-surfaces browser window once on needs_human_auth without closing profile, and exposes bringToFront + focusProfile', async () => {
    let bringToFrontCalls = 0
    let focusProfileCalls = 0
    let stopCalls = 0
    const mockCdpSession = {
      bringToFront: async () => {
        bringToFrontCalls += 1
        return true
      },
      dispose: async () => {},
    }

    const fx1 = await makeFixture({
      driverOverrides: {
        openCdpPage: async () => mockCdpSession,
        focusProfile: async () => {
          focusProfileCalls += 1
          return { ok: true, focused: true }
        },
        stopProfile: async () => {
          stopCalls += 1
          return { ok: true }
        },
        injectTikTokDraft: async () => ({
          ok: false,
          needsHumanAuth: true,
          message: 'Captcha required',
        }),
      },
    })
    const acc1 = await fx1.accountsStore.create({ platform: 'tiktok', handle: '@auth_cdp', profileId: 'prof_1' })
    const res1 = await fx1.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Auth With CDP',
      accountIds: [acc1.id],
      confirm: true,
      headless: true,
      autoClose: true,
      caller: 'ui',
    })
    assert.equal(res1.status, 'needs_human_auth')
    assert.equal(bringToFrontCalls, 1)
    assert.equal(focusProfileCalls, 0)
    assert.equal(stopCalls, 0)

    // Fallback to driver.focusProfile when challenge fires before cdpSession opens
    let fallbackFocusCount = 0
    const fx2 = await makeFixture({
      driverOverrides: {
        focusProfile: async () => {
          fallbackFocusCount += 1
          return { ok: true, focused: true }
        },
        readPage: async () => ({
          url: 'https://www.tiktok.com/login',
          title: 'Log in',
          text: 'Verify you are human captcha',
        }),
      },
    })
    const acc2 = await fx2.accountsStore.create({ platform: 'tiktok', handle: '@auth_preflight', profileId: 'prof_1' })
    const res2 = await fx2.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Auth In Preflight',
      accountIds: [acc2.id],
      confirm: true,
      async: true,
      caller: 'ui',
    })
    assert.equal(res2.status, 'queued')
    const settled2 = await waitForCondition(async () => {
      const rec = await fx2.orchestrator.getRecord(res2.id)
      return rec.status === 'needs_human_auth' ? rec : null
    })
    assert.equal(settled2.status, 'needs_human_auth')
    assert.equal(fallbackFocusCount, 1)

    // Real CDP bringToFront and driver.focusProfile wire calls
    const methodsCalled = []
    const FakeWs = makeFakeWebSocket((req) => {
      methodsCalled.push(req.method)
      if (req.method === 'Target.getTargets') {
        return { targetInfos: [{ targetId: 't_page', type: 'page', url: 'https://www.tiktok.com/tiktokstudio/upload' }] }
      }
      if (req.method === 'Target.attachToTarget') return { sessionId: 's_1' }
      if (req.method === 'Browser.getWindowForTarget') return { windowId: 7, bounds: { windowState: 'minimized' } }
      return {}
    })
    const cdp = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test',
      background: true,
      urlHint: 'tiktok.com',
      WebSocketImpl: FakeWs,
    })
    await cdp.bringToFront()
    await cdp.dispose()
    assert.ok(methodsCalled.includes('Target.activateTarget'))
    assert.ok(methodsCalled.includes('Browser.setWindowBounds'))
    assert.ok(methodsCalled.includes('Page.bringToFront'))
    assert.ok(methodsCalled.includes('Emulation.setFocusEmulationEnabled'))

    let driverFocused = false
    const dir = await mkdtemp(join(tmpdir(), 'omx-drv-focus-'))
    dirs.push(dir)
    const fakeSidecar = {
      getStatus: () => ({ running: true, generation: 1 }),
      ensureReady: async () => ({ ok: true }),
    }
    const fakeIpc = { call: async () => ({ profiles: [], proxies: [] }) }
    const fakeDrv = createPiBrowseDriver({
      paths: { rootDir: dir, configFile: join(dir, 'cfg.json') },
      sidecar: fakeSidecar,
      ipcClient: fakeIpc,
      cdpSessionFactory: async () => ({
        bringToFront: async () => { driverFocused = true; return true },
        dispose: async () => {},
      }),
    })
    const focRes = await fakeDrv.focusProfile({ id: 'prof_x' })
    assert.equal(focRes.focused, true)
    assert.equal(driverFocused, true)
  })

  it('keeps queued status across preflight->openCdpPage gap, blocks active preflight/inject, enforces atomic confirmPublish/publishNow claim, and falls back when bringToFront fails', async () => {
    const cdpOpenGate = makeDeferred()
    const injectGate = makeDeferred()
    let submitCount = 0

    const fx = await makeFixture({
      driverOverrides: {
        openCdpPage: async () => {
          await cdpOpenGate.promise
          return null
        },
        injectTikTokDraft: async () => {
          await injectGate.promise
          return { ok: true, message: 'Injected' }
        },
        submitTikTokPublish: async () => {
          submitCount += 1
          return { confirmed: true, publishedUrl: 'https://www.tiktok.com/@demo/video/88' }
        },
      },
    })

    const acc1 = await fx.accountsStore.create({ platform: 'tiktok', handle: '@atomic_1', profileId: 'prof_1' })
    const acc2 = await fx.accountsStore.create({ platform: 'tiktok', handle: '@atomic_2', profileId: 'prof_2' })

    // 1. Keep queued across preflight -> openCdpPage window & block runPreflight/injectDraft while queued
    const rec = await fx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'No Preflight Downgrade',
      accountIds: [acc1.id],
      confirm: true,
      async: true,
      caller: 'ui',
    })
    assert.equal(rec.status, 'queued')

    // Even after openUrl/readPage preflight finishes and openCdpPage stalls, record must remain queued (never resting preflight)
    await new Promise((r) => setTimeout(r, 40))
    const mid = await fx.orchestrator.getRecord(rec.id)
    assert.equal(mid.status, 'queued')

    // runPreflight & injectDraft must reject conflict while task is queued
    await assert.rejects(
      () => fx.orchestrator.runPreflight({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )
    await assert.rejects(
      () => fx.orchestrator.injectDraft({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )

    cdpOpenGate.resolve()
    await waitForCondition(async () => {
      const r = await fx.orchestrator.getRecord(rec.id)
      return r.status === 'inject' ? r : null
    })
    // runPreflight & injectDraft also reject conflict during inject stage
    await assert.rejects(
      () => fx.orchestrator.runPreflight({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )
    await assert.rejects(
      () => fx.orchestrator.injectDraft({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'conflict',
    )

    injectGate.resolve()
    await waitForCondition(async () => {
      const r = await fx.orchestrator.getRecord(rec.id)
      return r.status === 'published' ? r : null
    })

    // 2. Concurrent confirmPublish & publishNow on the same task execute at most once via atomic claim
    const cdpInstantFx = await makeFixture({
      driverOverrides: {
        submitTikTokPublish: async () => {
          submitCount += 1
          await new Promise((r) => setTimeout(r, 30))
          return { confirmed: true, publishedUrl: 'https://www.tiktok.com/@demo/video/90' }
        },
      },
    })
    const cAcc = await cdpInstantFx.accountsStore.create({ platform: 'tiktok', handle: '@race_acc', profileId: 'prof_1' })
    const awaitDraft = await cdpInstantFx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Race Confirm',
      accountIds: [cAcc.id],
    }, { caller: 'ui' })
    await cdpInstantFx.orchestrator.runPreflight({ recordId: awaitDraft.id, caller: 'ui' })
    await cdpInstantFx.orchestrator.injectDraft({ recordId: awaitDraft.id, caller: 'ui' })

    const beforeSubmitCount = submitCount
    const [rA, rB] = await Promise.allSettled([
      cdpInstantFx.orchestrator.confirmPublish({ recordId: awaitDraft.id, confirm: true, async: true, caller: 'ui' }),
      cdpInstantFx.orchestrator.confirmPublish({ recordId: awaitDraft.id, confirm: true, async: true, caller: 'ui' }),
    ])
    const fulfilled = [rA, rB].filter((x) => x.status === 'fulfilled')
    const rejected = [rA, rB].filter((x) => x.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].reason.code, 'conflict')
    await waitForCondition(async () => {
      const r = await cdpInstantFx.orchestrator.getRecord(awaitDraft.id)
      return r.status === 'published' ? r : null
    })
    assert.equal(submitCount - beforeSubmitCount, 1)

    const retryDraft = await cdpInstantFx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Race PublishNow',
      accountIds: [cAcc.id],
    }, { caller: 'ui' })
    const [pA, pB] = await Promise.allSettled([
      cdpInstantFx.orchestrator.publishNow({ recordId: retryDraft.id, confirm: true, async: true, caller: 'ui' }),
      cdpInstantFx.orchestrator.publishNow({ recordId: retryDraft.id, confirm: true, async: true, caller: 'ui' }),
    ])
    assert.equal([pA, pB].filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal([pA, pB].filter((x) => x.status === 'rejected' && x.reason.code === 'conflict').length, 1)
    await waitForCondition(async () => {
      const r = await cdpInstantFx.orchestrator.getRecord(retryDraft.id)
      return r.status === 'published' ? r : null
    })

    // 3. Multi-account summary keeps 'queued' above 'preflight'
    const multi = await fx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Multi Summary Order',
      accountIds: [acc1.id, acc2.id],
    }, { caller: 'ui' })
    await fx.recordsStore.updateTask(multi.id, multi.tasks[0].id, { status: 'preflight' })
    const multiSummary = await fx.recordsStore.updateTask(multi.id, multi.tasks[1].id, { status: 'queued' })
    assert.equal(multiSummary.record.status, 'queued')

    // 4. bringToFront returns false when CDP activation calls fail, falling back to driver.focusProfile
    let fallbackCalled = 0
    const brokenWs = makeFakeWebSocket((req) => {
      if (req.method === 'Target.getTargets') {
        return { targetInfos: [{ targetId: 't_page', type: 'page', url: 'https://www.tiktok.com/' }] }
      }
      if (req.method === 'Target.attachToTarget') return { sessionId: 's_1' }
      if (req.method === 'Target.activateTarget' || req.method === 'Page.bringToFront') {
        return { __error: 'Target closed' }
      }
      return {}
    })
    const cdpFail = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test',
      background: true,
      WebSocketImpl: brokenWs,
    })
    assert.equal(await cdpFail.bringToFront(), false)
    await cdpFail.dispose()

    const brokenSession = {
      bringToFront: async () => false,
      dispose: async () => {},
    }
    const authFallbackFx = await makeFixture({
      driverOverrides: {
        openCdpPage: async () => brokenSession,
        focusProfile: async () => {
          fallbackCalled += 1
          return { ok: true, focused: true }
        },
        injectTikTokDraft: async () => ({ ok: false, needsHumanAuth: true, message: 'Captcha' }),
      },
    })
    const fbAcc = await authFallbackFx.accountsStore.create({ platform: 'tiktok', handle: '@fb_acc', profileId: 'prof_1' })
    const fbRes = await authFallbackFx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Dead bringToFront fallback',
      accountIds: [fbAcc.id],
      confirm: true,
      caller: 'ui',
    })
    assert.equal(fbRes.status, 'needs_human_auth')
    assert.equal(fallbackCalled, 1)

    // 5. Sync confirmPublish rolls back awaiting_confirm if acquireWriteSlot throws; sync publishNow pre-validates agent_usable before claiming queued; focusProfile propagates false
    let syncNotifyCalls = 0
    let syncStopCalls = 0
    const syncRollbackFx = await makeFixture({
      driverOverrides: {
        stopProfile: async () => { syncStopCalls += 1; return { ok: true } },
      },
      onPublishedAccount: () => { syncNotifyCalls += 1 },
    })
    const srAcc = await syncRollbackFx.accountsStore.create({ platform: 'tiktok', handle: '@sync_rb', profileId: 'prof_1' })
    const srDraft = await syncRollbackFx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Sync Confirm Rollback',
      accountIds: [srAcc.id],
    }, { caller: 'ui' })
    await syncRollbackFx.orchestrator.runPreflight({ recordId: srDraft.id, caller: 'ui' })
    await syncRollbackFx.orchestrator.injectDraft({ recordId: srDraft.id, caller: 'ui' })
    const origSyncAcquire = syncRollbackFx.riskController.acquireWriteSlot
    syncRollbackFx.riskController.acquireWriteSlot = async () => {
      throw new SocialError('rate-limited', 'Blocked before click')
    }
    await assert.rejects(
      () => syncRollbackFx.orchestrator.confirmPublish({ recordId: srDraft.id, confirm: true, async: false, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'rate-limited',
    )
    syncRollbackFx.riskController.acquireWriteSlot = origSyncAcquire
    const afterSyncConfirmErr = await syncRollbackFx.orchestrator.getRecord(srDraft.id)
    assert.equal(afterSyncConfirmErr.status, 'awaiting_confirm')
    assert.equal(syncNotifyCalls, 0)
    assert.equal(syncStopCalls, 0)

    const agDraft = await syncRollbackFx.orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Sync Agent Deny Before Claim',
      accountIds: [srAcc.id],
    }, { caller: 'ui' })
    await syncRollbackFx.accountsStore.update(srAcc.id, { agent_usable: false }, { caller: 'ui' })
    await assert.rejects(
      () => syncRollbackFx.orchestrator.publishNow({ recordId: agDraft.id, confirm: true, async: false, caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )
    assert.equal((await syncRollbackFx.orchestrator.getRecord(agDraft.id)).status, 'draft')

    const falseFocusDrv = createPiBrowseDriver({
      paths: { rootDir: syncRollbackFx.dir, configFile: join(syncRollbackFx.dir, 'cfg.json') },
      sidecar: { getStatus: () => ({ running: true, generation: 1 }), ensureReady: async () => ({ ok: true }) },
      ipcClient: { call: async () => ({ profiles: [], proxies: [] }) },
      cdpSessionFactory: async () => ({
        bringToFront: async () => false,
        dispose: async () => {},
      }),
    })
    const falseFocusRes = await falseFocusDrv.focusProfile({ id: 'prof_1' })
    assert.equal(falseFocusRes.ok, false)
    assert.equal(falseFocusRes.focused, false)
  })
})
