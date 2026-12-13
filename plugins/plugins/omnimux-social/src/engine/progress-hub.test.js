import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createHttpHandler, registerSocialRoutes } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createAccountsStore } from '../accounts/store.js'
import { createAnalyticsService } from '../analytics/service.js'
import { createAnalyticsStore } from '../analytics/store.js'
import { createMediaStore } from '../publish/media-store.js'
import { createPublishOrchestrator } from '../publish/orchestrator.js'
import { createPublishRecordsStore } from '../publish/records-store.js'
import { createRiskController } from '../risk/controller.js'
import { createProgressHub } from './progress-hub.js'

function createMockSseRes() {
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.chunks = []
  res.writableEnded = false
  res.destroyed = false
  res.writeHead = (status, headers = {}) => {
    res.status = status
    res.headers = headers
  }
  res.write = (chunk) => {
    if (res.writableEnded) throw new Error('stream ended')
    res.chunks.push(String(chunk))
    return true
  }
  res.end = () => {
    res.writableEnded = true
    res.emit('close')
  }
  return res
}

describe('Wave 3 ProgressHub, SSE stream cap, producer wiring & routes', () => {
  it('caps tasks to maxTasks evicting completed items first and redacts sensitive details', () => {
    let clockMs = 1_700_000_000_000
    const hub = createProgressHub({ maxTasks: 3, now: () => (clockMs += 1000) })

    hub.upsert({ id: 't_done_1', kind: 'publish', label: 'Done 1', status: 'completed', percent: 100 })
    hub.upsert({ id: 't_run_1', kind: 'publish', label: 'Running 1', status: 'running', percent: 25 })
    hub.upsert({ id: 't_done_2', kind: 'analytics', label: 'Done 2', status: 'failed', detail: 'Bearer secret_demo_value_123456' })
    hub.upsert({ id: 't_run_2', kind: 'analytics', label: 'Running 2', status: 'running', percent: 50 })

    const tasks = hub.list()
    assert.equal(tasks.length, 3)
    const ids = tasks.map((t) => t.id)
    assert.equal(ids.includes('t_done_1'), false, 'oldest completed task must be evicted first')
    assert.equal(ids.includes('t_run_1'), true)
    assert.equal(ids.includes('t_run_2'), true)
    const done2 = tasks.find((t) => t.id === 't_done_2')
    assert.ok(done2)
    assert.equal(done2.detail.includes('secret_demo_value_123456'), false)
    hub.dispose()
  })

  it('preserves full maxTasks of active tasks when a new terminal task arrives and prevents unbounded SSE write queuing under backpressure', () => {
    const capHub = createProgressHub({ maxTasks: 50, heartbeatMs: 0 })
    for (let i = 0; i < 50; i += 1) {
      capHub.upsert({ id: `run_${i}`, kind: 'publish', label: `Run ${i}`, status: 'running', percent: 50 })
    }
    assert.equal(capHub.getStats().activeTasks, 50)
    // Inserting a new terminal task must not evict any of the 50 active running tasks
    capHub.upsert({ id: 'term_extra', kind: 'publish', label: 'Failed Extra', status: 'failed', detail: 'nope' })
    assert.equal(capHub.list().length, 50)
    assert.equal(capHub.getStats().activeTasks, 50)
    assert.equal(capHub.list().some((t) => t.id === 'run_0'), true)

    // Backpressure test: write returning false must suppress queued writes until drain
    const slowRes = createMockSseRes()
    let allowDrain = false
    slowRes.write = (chunk) => {
      slowRes.chunks.push(String(chunk))
      return allowDrain
    }
    capHub.subscribe(slowRes, { clientId: 'slow_ui' })
    const initialWrites = slowRes.chunks.length
    assert.ok(initialWrites <= 2)

    for (let j = 0; j < 60; j += 1) {
      capHub.upsert({ id: 'run_0', kind: 'publish', label: 'Run 0', status: 'running', percent: j % 100 })
    }
    assert.equal(slowRes.chunks.length, initialWrites, 'must not stack writes while SSE socket is backpressured')

    allowDrain = true
    slowRes.emit('drain')
    assert.equal(slowRes.chunks.length, initialWrites + 1)
    assert.ok(slowRes.chunks.at(-1).includes('event: snapshot'))
    capHub.dispose()
  })

  it('marks snapshot dirty on clearCompleted while SSE subscriber is backpressured by heartbeat', async () => {
    const hbHub = createProgressHub({ maxTasks: 50, heartbeatMs: 15 })
    hbHub.upsert({ id: 'hb_done', kind: 'publish', label: 'Done Before Clear', status: 'completed', percent: 100 })

    const slowRes = createMockSseRes()
    let allowWrite = true
    let resolveHeartbeat
    const heartbeatBackpressured = new Promise((resolve) => {
      resolveHeartbeat = resolve
    })
    slowRes.write = (chunk) => {
      const text = String(chunk)
      slowRes.chunks.push(text)
      if (text.startsWith(': keepalive')) {
        allowWrite = false
        resolveHeartbeat()
      }
      return allowWrite
    }

    hbHub.subscribe(slowRes, { clientId: 'hb_slow' })
    let timeoutId
    try {
      await Promise.race([
        heartbeatBackpressured,
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('heartbeat did not fire')), 1000)
        }),
      ])
    } finally {
      clearTimeout(timeoutId)
    }

    const cleared = hbHub.clearCompleted()
    assert.equal(cleared.clearedCount, 1)
    const beforeDrainChunks = slowRes.chunks.length

    allowWrite = true
    slowRes.emit('drain')
    assert.equal(slowRes.chunks.length, beforeDrainChunks + 1)
    const snapshotFrame = slowRes.chunks.at(-1)
    assert.ok(snapshotFrame.includes('event: snapshot'))
    assert.equal(snapshotFrame.includes('hb_done'), false)
    hbHub.dispose()
  })

  it('does not re-emit identical large snapshots across drain events when write() hits socket high-water mark', () => {
    const bigHub = createProgressHub({ maxTasks: 50, heartbeatMs: 0 })
    const bigDetail = 'd'.repeat(2400)
    for (let i = 0; i < 35; i += 1) {
      bigHub.upsert({ id: `big_${i}`, kind: 'publish', label: `Large ${i}`, status: 'running', percent: 50, detail: bigDetail })
    }

    const slowRes = createMockSseRes()
    slowRes.write = (chunk) => {
      const text = String(chunk)
      slowRes.chunks.push(text)
      // Simulate a 64 KB socket buffer highWaterMark while still buffering accepted writes
      return text.length < 65_536
    }

    bigHub.subscribe(slowRes, { clientId: 'big_hwm' })
    assert.equal(slowRes.chunks.filter((c) => c.startsWith('event: snapshot')).length, 1)

    for (let d = 0; d < 4; d += 1) {
      slowRes.emit('drain')
    }
    assert.equal(
      slowRes.chunks.filter((c) => c.startsWith('event: snapshot')).length,
      1,
      'must not resend the already-buffered snapshot on repeated drains without skipped updates',
    )

    // Enter backpressure with a large task_update, then drop a subsequent update while draining
    bigHub.upsert({ id: 'hwm_trigger', kind: 'publish', label: 'p'.repeat(66_000), status: 'running', percent: 20 })
    bigHub.upsert({ id: 'hwm_skipped', kind: 'publish', label: 'Skipped While Draining', status: 'running', percent: 60 })

    slowRes.emit('drain')
    const afterFirstDrain = slowRes.chunks.filter((c) => c.startsWith('event: snapshot'))
    assert.equal(afterFirstDrain.length, 2)
    assert.ok(afterFirstDrain[1].includes('hwm_skipped'))

    for (let d = 0; d < 3; d += 1) {
      slowRes.emit('drain')
    }
    assert.equal(
      slowRes.chunks.filter((c) => c.startsWith('event: snapshot')).length,
      2,
      'must not loop identical recovery snapshot on subsequent drains',
    )
    bigHub.dispose()
  })

  it('signals terminalSeq in drain recovery snapshots even when 50 active tasks saturate retention', () => {
    const satHub = createProgressHub({ maxTasks: 50, heartbeatMs: 0 })
    for (let i = 0; i < 50; i += 1) {
      satHub.upsert({ id: `sat_${i}`, kind: 'publish', label: `Active ${i}`, status: 'running', percent: 35 })
    }

    const healthyRes = createMockSseRes()
    const slowRes = createMockSseRes()
    let allowSlow = true
    slowRes.write = (chunk) => {
      slowRes.chunks.push(String(chunk))
      return allowSlow
    }

    satHub.subscribe(healthyRes, { clientId: 'sat_healthy' })
    satHub.subscribe(slowRes, { clientId: 'sat_slow' })

    const initSnapLine = slowRes.chunks.find((c) => c.startsWith('event: snapshot'))
    assert.ok(initSnapLine)
    const initPayload = JSON.parse(initSnapLine.split('data: ')[1].trim())
    assert.equal(initPayload.tasks.length, 50)
    assert.equal(initPayload.terminalSeq, 0)

    // Slow client hits backpressure on a subsequent active update
    allowSlow = false
    satHub.upsert({ id: 'sat_0', kind: 'publish', label: 'Active 0', status: 'running', percent: 45 })
    const slowChunksWhileDraining = slowRes.chunks.length

    // New 51st terminal task cannot displace the 50 active tasks, yet terminalSeq still increments
    satHub.upsert({ id: 'term_overflow', kind: 'publish', label: 'Overflow Failed', status: 'failed', detail: 'rate limit' })
    assert.equal(satHub.getStats().activeTasks, 50)
    assert.equal(satHub.getStats().terminalSeq, 1)
    assert.equal(satHub.list().some((t) => t.id === 'term_overflow'), false)

    const healthyUpdate = JSON.parse(healthyRes.chunks.at(-1).split('data: ')[1].trim())
    assert.equal(healthyUpdate.task.id, 'term_overflow')
    assert.equal(healthyUpdate.terminalSeq, 1)
    assert.equal(slowRes.chunks.length, slowChunksWhileDraining)

    allowSlow = true
    slowRes.emit('drain')
    const recSnapLine = slowRes.chunks.at(-1)
    assert.ok(recSnapLine.startsWith('event: snapshot'))
    const recPayload = JSON.parse(recSnapLine.split('data: ')[1].trim())
    assert.equal(recPayload.tasks.length, 50)
    assert.equal(recPayload.terminalSeq, 1)
    satHub.dispose()
  })

  it('caps SSE streams per client (<=2), writes snapshots/updates/heartbeats, and cleans up on dispose', async () => {
    const hub = createProgressHub({ maxTasks: 50, maxStreamsPerClient: 2, heartbeatMs: 25 })
    hub.upsert({ id: 'pub_1', kind: 'publish', label: 'Task 1', status: 'running', percent: 30 })

    const s1 = createMockSseRes()
    const s2 = createMockSseRes()
    const s3 = createMockSseRes()
    const otherClient = createMockSseRes()

    hub.subscribe(s1, { clientId: 'ui_a' })
    hub.subscribe(s2, { clientId: 'ui_a' })
    hub.subscribe(otherClient, { clientId: 'ui_b' })
    assert.equal(hub.getStats().subscriberCount, 3)

    // 3rd stream for ui_a supersedes oldest stream (s1) while keeping s2 and ui_b open
    hub.subscribe(s3, { clientId: 'ui_a' })
    assert.equal(s1.writableEnded, true)
    assert.equal(s2.writableEnded, false)
    assert.equal(s3.writableEnded, false)
    assert.equal(otherClient.writableEnded, false)
    assert.equal(hub.getStats().subscriberCount, 3)
    assert.equal(s3.status, 200)
    assert.match(String(s3.headers['Content-Type']), /text\/event-stream/)
    assert.ok(s3.chunks.join('').includes('event: snapshot'))

    hub.upsert({ id: 'pub_1', kind: 'publish', label: 'Task 1', status: 'completed' })
    assert.ok(s2.chunks.join('').includes('event: task_update'))
    assert.ok(s3.chunks.join('').includes('"status":"completed"'))

    await new Promise((r) => setTimeout(r, 40))
    assert.ok(s3.chunks.join('').includes(': keepalive\n\n'))

    const cleared = hub.clearCompleted()
    assert.equal(cleared.clearedCount, 1)
    assert.equal(hub.list().length, 0)

    hub.dispose()
    assert.equal(s2.writableEnded, true)
    assert.equal(s3.writableEnded, true)
    assert.equal(otherClient.writableEnded, true)
    assert.equal(hub.getStats().subscriberCount, 0)
  })

  it('wires publishOrchestrator & analyticsService progress and enforces auth on /progress/stream', async () => {
    const root = mkdtempSync(join(tmpdir(), 'omx-w3-hub-'))
    try {
      const paths = resolveSocialPaths({ dshHome: root })
      const progressHub = createProgressHub()
      const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
      const riskController = createRiskController({ paths })
      const analyticsStore = createAnalyticsStore({ paths })
      const recordsStore = createPublishRecordsStore({ paths })
      const mediaStore = createMediaStore({ paths })
      const acc = await accountsStore.create({ platform: 'douyin', handle: '@w3_acc', profileId: 'prof_w3', loginState: 'logged_in' })

      const mockDriver = {
        getRuntimeStatus: async () => ({ sidecar: { running: true }, config: {} }),
        listProfiles: async () => ({ profiles: [{ id: 'prof_w3', running: false }] }),
        listProxies: async () => ({ proxies: [] }),
        stopProfile: async () => ({ ok: true }),
      }

      const collectors = {
        get: () => ({
          collect: async () => ({
            ok: true,
            status: 'ok',
            source: 'local_browser',
            profileStats: { followerCount: 100 },
            items: [{ itemId: 'w1', title: 'Clip 1', viewCount: 200, likeCount: 10 }],
          }),
        }),
      }

      const analyticsService = createAnalyticsService({
        accountsStore,
        driver: mockDriver,
        riskController,
        analyticsStore,
        collectors,
        progressHub,
      })

      const syncRes = await analyticsService.syncAccounts({ accountId: acc.id, caller: 'ui' })
      assert.equal(syncRes.ok, true)
      const anaTask = progressHub.list().find((t) => t.id === `analytics:${acc.id}`)
      assert.ok(anaTask)
      assert.equal(anaTask.status, 'completed')

      const fakeAdapters = {
        get: () => ({
          platform: 'douyin',
          studioUrl: 'https://creator.douyin.com/',
          supports: () => true,
          prepareSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://creator.douyin.com/', message: 'ok' }),
          inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://creator.douyin.com/', message: 'ok' }),
          injectDraft: async ({ onProgress }) => {
            onProgress?.({ phase: 'uploading', percent: 60, detail: 'Uploading video' })
            return { ok: true, status: 'awaiting_confirm', studioUrl: 'https://creator.douyin.com/', message: 'Ready' }
          },
          submitDraft: async () => ({ ok: true, status: 'published', studioUrl: 'https://creator.douyin.com/', message: 'Done' }),
        }),
      }
      const orch = createPublishOrchestrator({
        accountsStore,
        driver: mockDriver,
        mediaStore,
        recordsStore,
        riskController,
        adapters: fakeAdapters,
        progressHub,
      })
      const rec = await orch.createDraft({
        platform: 'douyin',
        accountIds: [acc.id],
        mode: 'text',
        title: 'Wave 3 Progress Post',
        caption: 'Hello',
      }, { caller: 'ui' })
      await orch.publishNow({ recordId: rec.id, confirm: true, caller: 'ui' })
      const pubTask = progressHub.list().find((t) => t.kind === 'publish' && t.recordId === rec.id)
      assert.ok(pubTask)
      assert.equal(pubTask.status, 'completed')

      const dispatcher = createSocialDispatcher({
        driver: mockDriver,
        accountsStore,
        loginFlow: {},
        teamClient: { getStatus: async () => ({ connected: false }) },
        riskController,
        publishOrchestrator: orch,
        analyticsService,
        progressHub,
      })

      let regRoute = null
      registerSocialRoutes(
        { register(r) { regRoute = r; return () => {} } },
        dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => 401 }) },
      )
      const deniedRes = createMockSseRes()
      await regRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/progress/stream`, headers: {} }, deniedRes)
      assert.equal(deniedRes.status, 401)

      let openRoute = null
      registerSocialRoutes({ register(r) { openRoute = r; return () => {} } }, dispatcher)
      const streamRes = createMockSseRes()
      await openRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/progress/stream?clientId=c1`, headers: {} }, streamRes, { principal: { kind: 'owner' } })
      assert.equal(streamRes.status, 200)
      assert.ok(streamRes.chunks.join('').includes(rec.id))

      const http = createHttpHandler(dispatcher)
      const tasksRes = await http.dispatch({ method: 'GET', url: `${ROUTE_PREFIX}/progress/tasks?activeOnly=false` })
      assert.equal(tasksRes.status, 200)
      assert.equal(tasksRes.body.tasks.length, 2)

      const clearRes = await http.dispatch({ method: 'POST', url: `${ROUTE_PREFIX}/progress/clear`, host: '127.0.0.1' })
      assert.equal(clearRes.status, 200)
      assert.equal(clearRes.body.clearedCount, 2)

      // Edge cases: publishNow browser_assisted handoff -> completed, analytics skipped_risk -> failed, async confirm fail guard -> failed
      const handoffOrch = createPublishOrchestrator({
        accountsStore,
        driver: mockDriver,
        mediaStore,
        recordsStore,
        riskController,
        adapters: {
          get: () => ({
            platform: 'douyin',
            studioUrl: 'https://creator.douyin.com/',
            supports: () => true,
            inspectSession: async () => ({ ok: true, status: 'preflight', studioUrl: 'https://creator.douyin.com/', message: 'ok' }),
            injectDraft: async () => ({ ok: true, status: 'awaiting_confirm', handoffMode: 'browser_assisted', message: 'Manual review' }),
            submitDraft: async () => ({ ok: true, status: 'published', message: 'Done' }),
          }),
        },
        progressHub,
      })
      const recHandoff = await handoffOrch.createDraft({
        platform: 'douyin',
        accountIds: [acc.id],
        mode: 'text',
        title: 'Handoff Post',
        caption: 'Handoff',
      }, { caller: 'ui' })
      await handoffOrch.publishNow({ recordId: recHandoff.id, confirm: true, caller: 'ui' })
      const handoffTask = progressHub.list().find((t) => t.kind === 'publish' && t.recordId === recHandoff.id)
      assert.equal(handoffTask.status, 'completed')
      assert.equal(handoffTask.phase, 'awaiting_confirm')

      const restrictedAcc = await accountsStore.create({ platform: 'douyin', handle: '@w3_rest', profileId: 'prof_w3', loginState: 'logged_in' })
      await riskController.recordWriteFailure({ accountId: restrictedAcc.id, exitKey: 'ip:9.9.9.9', reason: 'risk', severe: true })
      const skipRiskRes = await analyticsService.syncAccounts({ accountId: restrictedAcc.id, caller: 'ui' })
      assert.equal(skipRiskRes.results[0].status, 'skipped_risk')
      const restAnaTask = progressHub.list().find((t) => t.id === `analytics:${restrictedAcc.id}`)
      assert.equal(restAnaTask.status, 'failed')

      // Async confirmPublish failing write slot must transition hub task from running -> failed
      const recAsyncFail = await handoffOrch.createDraft({
        platform: 'douyin',
        accountIds: [restrictedAcc.id],
        mode: 'text',
        title: 'Blocked Confirm',
        caption: 'Fail',
      }, { caller: 'ui' })
      await recordsStore.updateTask(recAsyncFail.id, recAsyncFail.tasks[0].id, { status: 'awaiting_confirm' })
      await handoffOrch.confirmPublish({ recordId: recAsyncFail.id, confirm: true, async: true, caller: 'ui' })
      await new Promise((r) => setTimeout(r, 40))
      const failConfirmTask = progressHub.list().find((t) => t.kind === 'publish' && t.recordId === recAsyncFail.id)
      assert.equal(failConfirmTask.status, 'failed')

      progressHub.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
