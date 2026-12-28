import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { createAssetsPipeline } from './assets-pipeline.js'
import { createAsyncJobRegistry, DEFAULT_RESTART_ERROR } from './async-jobs.js'
import { createCoverLocalizer, detectRasterImageType, fetchVerifiedCoverBuffer } from './cover-localizer.js'
import { createDataSourceAdapter } from './datasource.js'
import { createSelectionDispatcher } from './dispatcher.js'
import { registerSelectionRoutes, ROUTE_PREFIX } from './http-routes.js'
import { createSelectionScheduler } from './scheduler.js'
import { createSelectionStore } from './store.js'
import { createThreeGateEngine } from './three-gate.js'

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('BATCH2_PNG_DATA'),
])

function makeMockStreamResponse() {
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.headersSent = false
  const chunks = []
  res.writeHead = (status, headers = {}) => {
    res.status = status
    res.headers = headers
    res.headersSent = true
  }
  res.write = (chunk) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    res.body = Buffer.concat(chunks)
    res.emit('finish')
  }
  res.destroy = () => {
    res.emit('close')
  }
  return res
}

function makeStack(services = {}, opts = {}) {
  const rootDir = opts.rootDir || mkdtempSync(join(tmpdir(), 'ttsel-batch2-'))
  const store = createSelectionStore({ rootDir })
  const asyncJobs = createAsyncJobRegistry({ store })
  const coverLocalizer = opts.coverLocalizer || createCoverLocalizer({ store })
  const getService = (name) => services[name] || null
  const dataSource = createDataSourceAdapter({ store, getService })
  const threeGate = createThreeGateEngine({ store, dataSource, getService, coverLocalizer })
  const assetsPipeline = createAssetsPipeline({ store, dataSource, getService })
  const scheduler = createSelectionScheduler({ store, dataSource, threeGate, assetsPipeline, coverLocalizer })
  const dispatcher = createSelectionDispatcher({
    store,
    dataSource,
    threeGate,
    assetsPipeline,
    scheduler,
    asyncJobs,
    coverLocalizer,
  })
  return {
    rootDir,
    store,
    asyncJobs,
    coverLocalizer,
    dataSource,
    threeGate,
    assetsPipeline,
    scheduler,
    dispatcher,
    cleanup() {
      scheduler.dispose()
      threeGate.dispose()
      rmSync(rootDir, { recursive: true, force: true })
    },
  }
}

function fakeHttpRequestImpl(handler) {
  return (protocol, options, callback) => {
    const req = new EventEmitter()
    req.end = () => {
      queueMicrotask(() => {
        try {
          const outcome = handler(protocol, options)
          if (outcome.error) {
            req.emit('error', outcome.error)
            return
          }
          const bodyBuf = outcome.body ? Buffer.from(outcome.body) : Buffer.alloc(0)
          const res = new Readable({ read() {} })
          res.statusCode = outcome.statusCode ?? 200
          res.headers = outcome.headers ?? {}
          res.destroy = () => {}
          callback(res)
          if (outcome.chunks) {
            for (const c of outcome.chunks) res.push(c)
          } else if (bodyBuf.length > 0) {
            res.push(bodyBuf)
          }
          res.push(null)
        } catch (err) {
          req.emit('error', err)
        }
      })
    }
    req.destroy = (err) => {
      if (err) req.emit('error', err)
    }
    return req
  }
}

describe('Batch 2: persisted async jobs, slot pre-allocation & in-place retry', () => {
  it('reconciles orphaned jobs, generating asset slots, and running schedule runs on startup', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'ttsel-reconcile-'))
    try {
      const store = createSelectionStore({ rootDir })
      const { added } = store.ingestProducts([{ productId: 'p_orphan', region: 'US', title: 'Orphan Item' }])
      const itemId = added[0].id
      store.updateLibraryItem(itemId, {
        generatedImages: [
          { id: 'img_ok', kind: 'image', status: 'ready', path: '/tmp/ok.png' },
          { id: 'img_gen', kind: 'image', status: 'generating', path: '' },
        ],
        generatedVideos: [
          { id: 'vid_q', kind: 'video', status: 'queued', path: '' },
        ],
      })
      const run = store.recordRun({
        scheduleId: 'sch_1',
        scheduleName: 'Nightly Pull',
        status: 'running',
        trigger: 'manual',
        finishedAt: '',
      })
      writeFileSync(store.paths.jobsFile, JSON.stringify({
        version: 1,
        items: [
          {
            id: 'job_orphan_1',
            kind: 'image',
            status: 'running',
            title: 'Orphan job',
            targetIds: [itemId],
            progress: { completed: 1, total: 2, failed: 0 },
            items: [
              { itemId, slotId: 'img_ok', status: 'ready' },
              { itemId, slotId: 'img_gen', status: 'generating' },
            ],
          },
          {
            id: 'job_done_1',
            kind: 'image',
            status: 'completed',
            title: 'Done job',
            targetIds: [],
            progress: { completed: 1, total: 1, failed: 0 },
            items: [],
          },
        ],
      }))

      const registry = createAsyncJobRegistry({ store })
      const orphanJob = registry.getJob('job_orphan_1')
      assert.equal(orphanJob.status, 'failed')
      assert.equal(orphanJob.error, DEFAULT_RESTART_ERROR)
      assert.equal(orphanJob.items[1].status, 'failed')
      assert.equal(registry.getJob('job_done_1').status, 'completed')

      const persistedJobs = JSON.parse(readFileSync(store.paths.jobsFile, 'utf8')).items
      assert.equal(persistedJobs.find((j) => j.id === 'job_orphan_1').status, 'failed')

      const repairedItem = store.getLibraryItem(itemId)
      assert.equal(repairedItem.generatedImages[1].status, 'failed')
      assert.equal(repairedItem.generatedImages[1].error, DEFAULT_RESTART_ERROR)
      assert.equal(repairedItem.generatedVideos[0].status, 'failed')
      assert.equal(repairedItem.assetStatus, 'partial')

      const repairedRun = store.listRuns().find((r) => r.id === run.id)
      assert.equal(repairedRun.status, 'failed')
      assert.equal(repairedRun.error, DEFAULT_RESTART_ERROR)
      assert.ok(repairedRun.finishedAt)
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('pre-allocates generating slots, settles atomically, guards duplicate retry, and retries in-place at cap', async () => {
    const waiters = []
    let callCount = 0
    const stack = makeStack({
      imageGenerate: {
        execute: async ({ dest }) => {
          callCount += 1
          const currentCall = callCount
          return new Promise((resolve, reject) => {
            waiters.push({ currentCall, dest, resolve, reject })
          })
        },
      },
      modelCatalog: { list: () => ({ defaults: { image: 'stub/img' } }) },
    })
    try {
      const { added } = stack.store.ingestProducts([{ productId: 'p_slot_1', region: 'US', title: 'Slot Product' }])
      const itemId = added[0].id

      const accepted = await stack.dispatcher.generateAssets({
        kind: 'image',
        productIds: [itemId],
        countPerProduct: 2,
        skipExisting: false,
        awaitCompletion: false,
      })
      assert.equal(accepted.accepted, true)
      assert.equal(accepted.job.status, 'running')
      assert.equal(accepted.job.progress.total, 2)

      // Both placeholder slots exist in library.json before provider resolves
      const itemBefore = stack.store.getLibraryItem(itemId)
      assert.equal(itemBefore.generatedImages.length, 2)
      assert.equal(itemBefore.assetStatus, 'generating')
      assert.ok(itemBefore.generatedImages.every((s) => s.status === 'generating'))

      // Wait for first provider call, settle slot 1 ok
      await new Promise((r) => setTimeout(r, 10))
      waiters[0].resolve({ dest: waiters[0].dest, model: 'stub/img' })
      await new Promise((r) => setTimeout(r, 20))
      const afterSlot1 = stack.store.getLibraryItem(itemId)
      assert.equal(afterSlot1.generatedImages[0].status, 'ready')
      assert.equal(afterSlot1.generatedImages[1].status, 'generating')

      // Fail slot 2
      waiters[1].reject(new Error('provider rate limit'))
      await new Promise((r) => setTimeout(r, 30))
      const afterSlot2 = stack.store.getLibraryItem(itemId)
      assert.equal(afterSlot2.assetStatus, 'partial')
      const failedSlot = afterSlot2.generatedImages[1]
      assert.equal(failedSlot.status, 'failed')
      const finishedJob = stack.asyncJobs.getJob(accepted.job.id)
      assert.equal(finishedJob.status, 'partial')
      assert.equal(finishedJob.progress.completed, 1)
      assert.equal(finishedJob.progress.failed, 1)

      // Fill up to maxImagesPerProduct (10 total: 9 ready + 1 failed) to prove retry replaces in-place without cap drop
      const extraReady = Array.from({ length: 8 }, (_, idx) => ({
        id: `img_fill_${idx}`,
        kind: 'image',
        status: 'ready',
        path: join(stack.store.paths.assetsDir, `fill_${idx}.png`),
      }))
      stack.store.updateLibraryItem(itemId, {
        generatedImages: [...afterSlot2.generatedImages, ...extraReady],
      })
      assert.equal(stack.store.getLibraryItem(itemId).generatedImages.length, 10)

      // Retry the failed slot non-blockingly
      const retryAccepted = await stack.dispatcher.generateAssets({
        kind: 'retry_slot',
        itemId,
        slotId: failedSlot.id,
        awaitCompletion: false,
      })
      assert.equal(retryAccepted.accepted, true)

      // Duplicate retry on same in-flight slot must reject with 409 conflict
      await assert.rejects(
        () => stack.dispatcher.generateAssets({
          kind: 'retry_slot',
          itemId,
          slotId: failedSlot.id,
          awaitCompletion: false,
        }),
        (err) => err.code === 'conflict',
      )

      await new Promise((r) => setTimeout(r, 15))
      waiters[2].resolve({ dest: waiters[2].dest, model: 'stub/img' })
      await new Promise((r) => setTimeout(r, 30))

      const finalItem = stack.store.getLibraryItem(itemId)
      assert.equal(finalItem.generatedImages.length, 10)
      assert.equal(finalItem.generatedImages.filter((s) => s.status === 'ready').length, 10)
      const replaced = finalItem.generatedImages.find((s) => s.id === failedSlot.id)
      assert.equal(replaced.status, 'ready')
      assert.equal(replaced.retries, 1)
    } finally {
      stack.cleanup()
    }
  })

  it('serves GET /jobs and GET /jobs/:id under Host auth and tracks async run_now running runs', async () => {
    let releaseRank
    let released = false
    const stack = makeStack({
      socialData: {
        fetch: async () => new Promise((resolve) => {
          const payload = { data: { products: [{ product_id: 'sch_item_1', title: 'Scheduled Watch Item' }] } }
          if (released) {
            resolve(payload)
            return
          }
          releaseRank = () => {
            released = true
            resolve(payload)
          }
        }),
      },
    })
    try {
      const sch = stack.store.createSchedule({ name: 'Async Watch', source: 'rank', region: 'US', category: 'Health', useThreeGate: false })
      const accepted = await stack.dispatcher.manageSchedule({ action: 'run_now', id: sch.id, awaitCompletion: false })
      assert.equal(accepted.accepted, true)
      assert.equal(accepted.run.status, 'running')
      assert.equal(accepted.job.status, 'running')

      // Conflict while running
      await assert.rejects(
        () => stack.dispatcher.manageSchedule({ action: 'run_now', id: sch.id, awaitCompletion: false }),
        (err) => err.code === 'conflict',
      )

      // HTTP route auth check
      let authedRoute = null
      registerSelectionRoutes(
        { register(r) { authedRoute = r; return () => {} } },
        stack.dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => undefined }) },
      )
      assert.equal(authedRoute.auth, 'required')
      const resJobs = makeMockStreamResponse()
      await authedRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/jobs`, headers: {} }, resJobs)
      assert.equal(resJobs.status, 200)
      assert.equal(JSON.parse(resJobs.body.toString('utf8')).jobs[0].id, accepted.job.id)

      const resOne = makeMockStreamResponse()
      await authedRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/jobs/${accepted.job.id}`, headers: {} }, resOne)
      assert.equal(resOne.status, 200)
      assert.equal(JSON.parse(resOne.body.toString('utf8')).job.status, 'running')

      let deniedRoute = null
      registerSelectionRoutes(
        { register(r) { deniedRoute = r; return () => {} } },
        stack.dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => 401 }) },
      )
      const res401 = makeMockStreamResponse()
      await deniedRoute.handler({ method: 'GET', url: `${ROUTE_PREFIX}/jobs`, headers: {} }, res401)
      assert.equal(res401.status, 401)

      await new Promise((r) => setTimeout(r, 15))
      releaseRank()
      await new Promise((r) => setTimeout(r, 40))

      const finalRun = stack.store.listRuns().find((r) => r.id === accepted.run.id)
      assert.equal(finalRun.status, 'completed')
      assert.equal(stack.asyncJobs.getJob(accepted.job.id).status, 'completed')
    } finally {
      stack.cleanup()
    }
  })
})

describe('Batch 2: Three-Gate orphan self-heal, abort race & retryIncomplete guards', () => {
  it('heals orphan running tasks, persists stopped on dispose, and never lets abort race overwrite stopped', async () => {
    let resolveAi
    const stack = makeStack({
      headlessSkill: {
        run: async () => new Promise((resolve) => {
          resolveAi = () => resolve({
            model: 'stub',
            data: { pass: true, riskLevel: 'low', brandRisk: 'none', suspectBrand: '', excludedHits: [], reason: 'ok' },
          })
        }),
      },
    })
    try {
      // Seed an orphan task directly in store
      const orphan = stack.store.createTask({ source: 'snapshot', region: 'US', maxPages: 1, maxIngest: 10 })
      stack.store.updateTask(orphan.id, (t) => ({ ...t, status: 'g2_running', stage: 'g2' }))
      const listed = await stack.dispatcher.listTasks()
      const healed = listed.tasks.find((t) => t.id === orphan.id)
      assert.equal(healed.status, 'failed')
      assert.ok(healed.finishedAt)
      assert.ok(healed.logs.some((line) => line.includes('RECOVER')))

      // Zero retryable items must reject without incrementing rounds or changing status to completed
      const roundsBefore = healed.metrics.rounds
      await assert.rejects(
        () => stack.threeGate.retryIncomplete(orphan.id),
        (err) => err.code === 'invalid-request',
      )
      assert.equal(stack.store.getTask(orphan.id).status, 'failed')
      assert.equal(stack.store.getTask(orphan.id).metrics.rounds, roundsBefore)

      // Abort race: stop task while headlessSkill.run is pending, then resolve -> must remain stopped
      const snap = stack.dataSource.importSnapshot({
        format: 'json',
        name: 'Race Snap',
        region: 'US',
        content: JSON.stringify([{
          productId: 'race_p1',
          title: 'Simple Ceramic Cup',
          sales7d: 500,
          sales28d: 1000,
          totalSales: 2000,
          commissionRate: 15,
          creatorsCount: 20,
          rating: 4.8,
          listedDays: 20,
          productCardRatio: 50,
          videoRatio: 50,
        }]),
      })
      const runningTask = await stack.threeGate.createAndRunTask(
        { source: 'snapshot', region: 'US', snapshotId: snap.snapshot.id, useAiAudit: true },
        { awaitCompletion: false },
      )
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(typeof resolveAi, 'function')

      // retryIncomplete while active must throw conflict
      await assert.rejects(
        () => stack.threeGate.retryIncomplete(runningTask.id),
        (err) => err.code === 'conflict',
      )

      stack.threeGate.stopTask(runningTask.id)
      resolveAi()
      await new Promise((r) => setTimeout(r, 40))

      const finalTask = stack.store.getTask(runningTask.id)
      assert.equal(finalTask.status, 'stopped')
      assert.equal(stack.store.listLibrary({}).length, 0)

      // dispose() synchronously persists stopped for active tasks
      resolveAi = undefined
      const disposeTask = await stack.threeGate.createAndRunTask(
        { source: 'snapshot', region: 'US', snapshotId: snap.snapshot.id, useAiAudit: true },
        { awaitCompletion: false },
      )
      await new Promise((r) => setTimeout(r, 25))
      stack.threeGate.dispose()
      assert.equal(stack.store.getTask(disposeTask.id).status, 'stopped')
    } finally {
      stack.cleanup()
    }
  })

  it('retryIncomplete collects both G3 incomplete items and G2 pass items missing from G3', async () => {
    const seenIds = []
    const stack = makeStack({
      headlessSkill: {
        run: async ({ targetId }) => {
          seenIds.push(targetId)
          return {
            model: 'stub',
            data: { pass: true, riskLevel: 'low', brandRisk: 'none', suspectBrand: '', excludedHits: [], reason: 'ok' },
          }
        },
      },
    })
    try {
      const task = stack.store.createTask({ source: 'snapshot', region: 'US', maxPages: 1, maxIngest: 10, useAiAudit: true })
      const pA = { productId: 'g3_inc', region: 'US', title: 'Incomplete Ceramic Vase', sales7d: 200, sales28d: 400 }
      const pB = { productId: 'g2_miss', region: 'US', title: 'Missing From G3 Lamp', sales7d: 200, sales28d: 400 }
      stack.store.saveGateItem({ taskId: task.id, gate: 'g3', productId: pA.productId, title: pA.title, conclusion: 'incomplete', reasonCode: 'G3_AI_ERROR', rawProduct: pA })
      stack.store.saveGateItem({ taskId: task.id, gate: 'g2', productId: pB.productId, title: pB.title, conclusion: 'pass', reasonCode: 'G2_PASS', rawProduct: pB })
      stack.store.updateTask(task.id, (t) => ({ ...t, status: 'stopped' }))

      const retried = await stack.threeGate.retryIncomplete(task.id, { awaitCompletion: true })
      assert.equal(retried.status, 'completed')
      assert.deepEqual(seenIds.sort(), ['g2_miss', 'g3_inc'])
      assert.equal(stack.store.listLibrary({}).length, 2)
    } finally {
      stack.cleanup()
    }
  })
})

describe('Batch 2: cover-localizer SSRF/magic-byte security & GET /assets/media/:itemId/cover', () => {
  it('blocks private IPs, non-standard ports, redirect-to-private, SVG, HTML, and oversize responses', async () => {
    assert.equal(detectRasterImageType(Buffer.from('<svg onload="alert(1)"/>')), null)
    assert.equal(detectRasterImageType(Buffer.from('<html></html>')), null)
    assert.deepEqual(detectRasterImageType(PNG_BYTES), { mime: 'image/png', ext: '.png' })

    const lookupPublic = async (host) => {
      if (host === 'evil-private.example') return [{ address: '127.0.0.1', family: 4 }]
      return [{ address: '93.184.216.34', family: 4 }]
    }

    await assert.rejects(() => fetchVerifiedCoverBuffer('http://127.0.0.1/a.png', { lookup: lookupPublic }), /not allowed|private/)
    await assert.rejects(() => fetchVerifiedCoverBuffer('http://169.254.169.254/latest', { lookup: lookupPublic }), /not allowed|private/)
    await assert.rejects(() => fetchVerifiedCoverBuffer('https://cdn.example.com:8443/a.png', { lookup: lookupPublic }), /port/)

    // Redirect to private IP must be rejected on second hop
    const redirToPrivate = fakeHttpRequestImpl(() => ({
      statusCode: 302,
      headers: { location: 'https://evil-private.example/secret.png' },
    }))
    await assert.rejects(
      () => fetchVerifiedCoverBuffer('https://cdn.example.com/start.png', { lookup: lookupPublic, requestImpl: redirToPrivate }),
      /non-public IP/,
    )

    // SVG spoofed as image/png must be rejected with unsupported-media-type (415)
    const svgSpoof = fakeHttpRequestImpl(() => ({
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    }))
    await assert.rejects(
      () => fetchVerifiedCoverBuffer('https://cdn.example.com/pic.png', { lookup: lookupPublic, requestImpl: svgSpoof }),
      (err) => err.code === 'unsupported-media-type',
    )

    // Exceeding maxBytes must reject with payload-too-large (413)
    const hugeRes = fakeHttpRequestImpl(() => ({
      statusCode: 200,
      headers: { 'content-type': 'image/png' },
      chunks: [PNG_BYTES, Buffer.alloc(64, 0x41)],
    }))
    await assert.rejects(
      () => fetchVerifiedCoverBuffer('https://cdn.example.com/huge.png', { lookup: lookupPublic, requestImpl: hugeRes, maxBytes: 32 }),
      (err) => err.code === 'payload-too-large',
    )
  })

  it('localizes valid cover across redirect, serves /cover with security headers, and prefers localCoverPath', async () => {
    const capturedOpts = []
    const rootDir = mkdtempSync(join(tmpdir(), 'ttsel-cover-'))
    const outsideDir = mkdtempSync(join(tmpdir(), 'ttsel-cover-out-'))
    let imageGenerateInput = null
    try {
      const store = createSelectionStore({ rootDir })
      const coverLocalizer = createCoverLocalizer({
        store,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: fakeHttpRequestImpl((protocol, options) => {
          capturedOpts.push({ protocol, ...options })
          if (options.hostname === 'cdn-a.example.com') {
            return { statusCode: 302, headers: { location: 'https://cdn-b.example.com/cover.png' } }
          }
          return { statusCode: 200, headers: { 'content-type': 'application/octet-stream' }, body: PNG_BYTES }
        }),
      })
      const stack = makeStack(
        {
          imageGenerate: {
            execute: async (input) => {
              imageGenerateInput = input
              return { dest: input.dest, model: 'stub/img' }
            },
          },
          modelCatalog: { list: () => ({ defaults: { image: 'stub/img' } }) },
        },
        { rootDir, coverLocalizer },
      )

      const ingestRes = await stack.dispatcher.ingestProducts({
        products: [{ productId: 'cov_1', region: 'US', title: 'Cover Product', coverUrl: 'https://cdn-a.example.com/p.png' }],
      })
      assert.equal(ingestRes.addedCount, 1)
      await coverLocalizer.waitForIdle()

      // Verify DNS pinning, agent: false, explicit TLS servername
      assert.equal(capturedOpts.length, 2)
      assert.equal(capturedOpts[0].agent, false)
      assert.equal(capturedOpts[0].servername, 'cdn-a.example.com')
      assert.equal(capturedOpts[1].servername, 'cdn-b.example.com')

      const itemId = ingestRes.added[0].id
      const saved = stack.store.getLibraryItem(itemId)
      assert.equal(saved.coverStatus, 'ready')
      assert.equal(saved.coverUrl, 'https://cdn-a.example.com/p.png')
      assert.ok(existsSync(saved.localCoverPath))

      const listed = await stack.dispatcher.listLibrary({})
      assert.equal(listed.items[0].hasLocalCover, true)
      assert.equal(listed.items[0].localCoverUrl, `/omnimux/tiktok-selection/assets/media/${encodeURIComponent(itemId)}/cover`)

      // Serve /cover under Host auth with CSP/nosniff/CORP headers
      let route = null
      registerSelectionRoutes(
        { register(r) { route = r; return () => {} } },
        stack.dispatcher,
        undefined,
        { getConnection: () => ({ requestRejection: () => undefined }) },
      )
      const coverRes = makeMockStreamResponse()
      await new Promise((resolve) => {
        coverRes.once('finish', resolve)
        void route.handler({ method: 'GET', url: `${ROUTE_PREFIX}/assets/media/${itemId}/cover`, headers: {} }, coverRes)
      })
      assert.equal(coverRes.status, 200)
      assert.equal(coverRes.headers['Content-Type'], 'image/png')
      assert.equal(coverRes.headers['X-Content-Type-Options'], 'nosniff')
      assert.equal(coverRes.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
      assert.equal(coverRes.headers['Cross-Origin-Resource-Policy'], 'same-origin')
      assert.deepEqual(coverRes.body, PNG_BYTES)

      // assets-pipeline prefers localCoverPath over remote coverUrl
      await stack.assetsPipeline.generateImages({ productIds: [itemId], countPerProduct: 1, skipExisting: false })
      assert.equal(imageGenerateInput.image, saved.localCoverPath)

      // Symlink escape on cover must fail with 403
      const secretFile = join(outsideDir, 'secret.png')
      writeFileSync(secretFile, PNG_BYTES)
      const evilLink = join(stack.store.paths.assetsDir, 'cov_evil.png')
      symlinkSync(secretFile, evilLink)
      stack.store.updateLibraryItem(itemId, { localCoverPath: evilLink, coverStatus: 'ready' })
      await assert.rejects(
        () => stack.dispatcher.getAssetMedia({ itemId, slotId: 'cover' }),
        (err) => err.code === 'forbidden',
      )

      stack.cleanup()
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
      rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})
