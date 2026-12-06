import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { apply as applyInfluencer } from './index.js'
import { createHttpHandler } from './http-routes.js'

const VALID_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const VALID_MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom\x00\x00\x02\x00isomiso2', 'latin1'),
])

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function withTimeout(promise, ms, message = 'Operation timed out') {
  let timer = null
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function waitForCondition(predicate, timeoutMs = 4000, message = 'Condition timed out') {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const val = predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(message)
}

function createControllableHub(home) {
  const registeredTools = new Map()
  const savedAssets = []
  const emittedEvents = []
  const inFlightImage = new Map()
  const inFlightVideo = new Map()
  const assetFailSet = new Set()

  const catalog = {
    defaults: { image: 'gpt-image-2.5', video: 'seedance-2-5', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
    defaultsByOperation: { text_to_image: 'gpt-image-2.5', text_to_video: 'seedance-2-5' },
    image: [
      {
        id: 'gpt-image-2.5',
        label: 'GPT Image 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 4 } },
        operations: [
          { id: 'text_to_image', listed: true, parameters: { aspectRatio: { values: ['3:4', '16:9'] } } },
          { id: 'image_to_image', listed: true, inputs: [{ type: 'image', max: 4 }] },
        ],
        channelGroups: [{ id: 'default', wireGroup: 'default', label: 'Default', default: true, enabled: true }],
      },
    ],
    video: [
      {
        id: 'seedance-2-5',
        label: 'Seedance 2.5',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { max: 4 }, referenceVideos: { max: 1 } },
        operations: [
          {
            id: 'video_reference',
            listed: true,
            inputs: [{ type: 'image', max: 4 }, { type: 'video', max: 1 }],
            parameters: { aspectRatio: { values: ['9:16', '16:9'] }, resolution: { values: ['720p'] }, duration: { values: [5, 10] }, sound: { type: 'boolean' } },
          },
        ],
        channelGroups: [{ id: 'seedance-720p', wireGroup: 'seedance-720p', label: '720p', default: true, enabled: true }],
      },
    ],
    text: [
      {
        id: 'gemini-3.8-flash',
        label: 'Gemini Flash',
        selectable: true,
        visible: true,
        executionStatus: 'ready',
        inputCapability: { modalities: ['text', 'image', 'video'] },
        operations: [{ id: 'vision_chat', listed: true }],
        channelGroups: [{ id: 'default', wireGroup: 'default', label: 'Default', default: true, enabled: true }],
      },
    ],
  }

  function makeMediaExecutor(inFlightMap, validBytes, prefix) {
    return {
      execute: async (req) => {
        const key = String(req.requestKey || `${prefix}-${inFlightMap.size + 1}`)
        const deferred = createDeferred()
        const entry = {
          requestKey: key,
          req,
          signal: req.signal,
          aborted: false,
          finishSuccess() {
            writeFileSync(req.dest, validBytes)
            deferred.resolve({ mode: 'live', taskId: `${prefix}_${key}`, dest: req.dest })
          },
          finishLateWithoutAbortCheck() {
            writeFileSync(req.dest, validBytes)
            deferred.resolve({ mode: 'live', taskId: `${prefix}_${key}`, dest: req.dest })
          },
          finishError(message) {
            deferred.reject(new Error(message))
          },
        }
        if (req.signal && typeof req.signal.addEventListener === 'function') {
          req.signal.addEventListener('abort', () => {
            entry.aborted = true
          }, { once: true })
        }
        inFlightMap.set(key, entry)
        return deferred.promise
      },
    }
  }

  const services = {
    modelCatalog: { list: () => catalog },
    identity: { status: async () => ({ logged_in: true, verified: true, base_url: 'https://omnimux.ai' }) },
    hubEvents: {
      emit: (evt) => emittedEvents.push(evt),
      subscribe: () => () => {},
    },
    imageGenerate: makeMediaExecutor(inFlightImage, VALID_PNG_BYTES, 'img'),
    videoGenerate: makeMediaExecutor(inFlightVideo, VALID_MP4_BYTES, 'vid'),
    assetLibrary: {
      listAssets: async ({ type } = {}) => (type ? savedAssets.filter((a) => a.type === type) : [...savedAssets]),
      getAsset: (id) => savedAssets.find((a) => a.id === id) || null,
      findBySource: (source) => savedAssets.find((a) => String(a.source) === String(source)) || null,
      saveTypedAsset: async (payload) => {
        if (assetFailSet.has(payload.source)) {
          throw new Error('simulated save error')
        }
        const files = (payload.files || []).map((f, idx) => ({
          id: `file_${savedAssets.length + 1}_${idx + 1}`,
          real_path: typeof f === 'string' ? f : f.real_path,
          original_name: typeof f === 'string' ? basename(f) : f.original_name,
          kind: 'image',
          size: 68,
        }))
        const asset = { id: `asset_${savedAssets.length + 1}`, ...payload, files, cover: files.at(0) || null }
        savedAssets.push(asset)
        return { asset }
      },
      attachFiles: async ({ assetId, files }) => {
        const asset = savedAssets.find((a) => a.id === assetId)
        assert.ok(asset)
        for (const f of files || []) {
          asset.files.push({
            id: `file_${asset.id}_${asset.files.length + 1}`,
            real_path: typeof f === 'string' ? f : f.real_path,
            original_name: typeof f === 'string' ? basename(f) : f.original_name,
            kind: 'image',
            size: 68,
          })
        }
        return { asset }
      },
    },
  }

  const serviceMap = new Map(Object.entries(services))
  const disposers = []
  const ctx = {
    tools: {
      register: (def) => {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    webServer: { register: () => () => {} },
    systemPrompt: { section: () => () => {} },
    skills: { registerProvider: () => () => {} },
    get: (name) => serviceMap.get(name),
    inject: () => {},
    effect: (fn) => {
      const dispose = fn?.()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose || (() => {})
    },
  }

  const { service } = applyInfluencer(ctx, { home, releaseChannel: 'development' })
  return {
    service,
    handler: createHttpHandler(service),
    registeredTools,
    savedAssets,
    emittedEvents,
    inFlightImage,
    inFlightVideo,
    disposeAll: () => {
      for (const dispose of disposers) dispose()
    },
  }
}

describe('omnimux-influencer non-blocking concurrent submission properties', () => {
  it('property #693 creates N concurrent sheet & motion tasks without client concurrency caps and settles out-of-order mixed results', async () => {
    const terminalStatuses = new Set(['SUCCESS', 'SUCCEEDED', 'FAILURE', 'FAILED', 'CANCELLED', 'CANCELED'])
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            kind: fc.constantFrom('sheet', 'motion'),
            shouldFail: fc.boolean(),
          }),
          { minLength: 2, maxLength: 6 },
        ),
        fc.integer({ min: 1, max: 97 }),
        async (specs, orderSeed) => {
          const home = mkdtempSync(join(tmpdir(), 'inf-conc-prop-'))
          const hub = createControllableHub(home)
          try {
            // Submit all N HTTP generation requests BEFORE resolving any upstream job.
            const requestPromises = specs.map((spec, idx) => (
              spec.kind === 'sheet'
                ? hub.handler.dispatch({
                    method: 'POST',
                    url: '/omnimux/influencer/generate/character',
                    origin: 'http://127.0.0.1:3000',
                    body: { tier: 'normal', selection: { gender: ['female'] }, brief: `char-${idx}` },
                  })
                : hub.handler.dispatch({
                    method: 'POST',
                    url: '/omnimux/influencer/generate/motion',
                    origin: 'http://127.0.0.1:3000',
                    body: { mode: 'motion', prompt: `move-${idx}` },
                  })
            ))

            const responses = await withTimeout(
              Promise.all(requestPromises),
              250,
              'HTTP generation blocked instead of returning RUNNING immediately',
            )

            const createdTasks = responses.map((res, idx) => {
              assert.equal(res.status, 200)
              assert.equal(res.body.task.status, 'RUNNING')
              return { spec: specs.at(idx), task: res.body.task, sortWeight: ((idx * 37 + orderSeed) % 13) * 10 + idx }
            })

            const uniqueTaskIds = new Set(createdTasks.map((entry) => entry.task.task_id))
            assert.equal(uniqueTaskIds.size, specs.length, 'every concurrent request must create its own distinct task')

            const sheetCount = specs.filter((s) => s.kind === 'sheet').length
            const motionCount = specs.filter((s) => s.kind === 'motion').length
            await waitForCondition(
              () => hub.inFlightImage.size === sheetCount && hub.inFlightVideo.size === motionCount,
              1000,
              'all concurrent jobs must execute in parallel without client queueing',
            )

            // Settle upstream jobs in an arbitrary out-of-order permutation.
            const ordered = [...createdTasks].sort((a, b) => a.sortWeight - b.sortWeight)
            for (const item of ordered) {
              const map = item.spec.kind === 'sheet' ? hub.inFlightImage : hub.inFlightVideo
              const entry = map.get(item.task.task_id)
              assert.ok(entry, `missing upstream execution for ${item.task.task_id}`)
              if (item.spec.shouldFail) {
                entry.finishError('Upstream gateway 429 concurrency limit reached')
              } else {
                entry.finishSuccess()
              }
            }

            await waitForCondition(() => {
              const all = hub.service.listTasks().tasks
              return createdTasks.every((item) => {
                const row = all.find((t) => t.task_id === item.task.task_id)
                return row && terminalStatuses.has(row.status)
              })
            }, 3000, 'all concurrent tasks must settle cleanly')

            const finalTasks = hub.service.listTasks().tasks
            for (const item of createdTasks) {
              const row = finalTasks.find((t) => t.task_id === item.task.task_id)
              assert.ok(row)
              if (item.spec.shouldFail) {
                assert.equal(row.status, 'FAILED')
                assert.match(row.fail_reason, /429 concurrency limit/)
              } else {
                assert.equal(row.status, 'SUCCESS')
                assert.ok(row.outputPath)
                assert.ok(row.outputUrl)
              }
            }

            const succeededSheets = createdTasks.filter((item) => item.spec.kind === 'sheet' && !item.spec.shouldFail)
            assert.equal(hub.savedAssets.length, succeededSheets.length, 'every succeeded character sheet must auto-sync to Asset Library concurrently')
          } finally {
            for (const entry of hub.inFlightImage.values()) entry.finishError('cleanup')
            for (const entry of hub.inFlightVideo.values()) entry.finishError('cleanup')
            await hub.service.runner.waitForPendingTasks?.()
            hub.disposeAll()
            rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
          }
        },
      ),
      { numRuns: 15, seed: 693 },
    )
  })

  it('supports concurrent multiviews/retries, aborts on delete without resurrecting, and keeps Agent tool wait=true default', async () => {
    const home = mkdtempSync(join(tmpdir(), 'inf-conc-siblings-'))
    const hub = createControllableHub(home)
    try {
      // 1. Agent tools keep wait=true default (wait until completion), while wait=false returns RUNNING immediately.
      const toolPromise = hub.registeredTools.get('influencer_generate_character').execute({
        tier: 'normal',
        selection: { gender: ['female'] },
        brief: 'tool-sync-1',
      })
      const toolEntry1 = await waitForCondition(
        () => [...hub.inFlightImage.values()].find((e) => e.req.prompt.includes('tool-sync-1')),
        1000,
      )
      toolEntry1.finishSuccess()
      const toolSyncRes = await toolPromise
      assert.equal(toolSyncRes.task.status, 'SUCCESS')

      const toolAsyncRes = await withTimeout(
        hub.registeredTools.get('influencer_generate_character').execute({
          tier: 'normal',
          selection: { gender: ['male'] },
          brief: 'tool-async-2',
          wait: false,
        }),
        250,
        'Agent tool wait=false blocked instead of returning RUNNING immediately',
      )
      assert.equal(toolAsyncRes.task.status, 'RUNNING')
      const toolEntry2 = await waitForCondition(() => hub.inFlightImage.get(toolAsyncRes.task.task_id), 1000)
      toolEntry2.finishSuccess()
      await waitForCondition(() => hub.service.getTask(toolAsyncRes.task.task_id).task.status === 'SUCCESS', 2000)

      // 2. Concurrent multiview submissions across two distinct completed characters return immediately;
      //    duplicate multiview for the SAME parent still returns 409.
      const [mvRes1, mvRes2, mvDupRes] = await withTimeout(
        Promise.all([
          hub.handler.dispatch({
            method: 'POST',
            url: '/omnimux/influencer/generate/multiview',
            origin: 'http://127.0.0.1:3000',
            body: { parentTaskId: toolSyncRes.task.task_id },
          }),
          hub.handler.dispatch({
            method: 'POST',
            url: '/omnimux/influencer/generate/multiview',
            origin: 'http://127.0.0.1:3000',
            body: { parentTaskId: toolAsyncRes.task.task_id },
          }),
          hub.handler.dispatch({
            method: 'POST',
            url: '/omnimux/influencer/generate/multiview',
            origin: 'http://127.0.0.1:3000',
            body: { parentTaskId: toolSyncRes.task.task_id },
          }),
        ]),
        250,
        'HTTP /generate/multiview blocked instead of returning RUNNING immediately',
      )
      assert.equal(mvRes1.status, 200)
      assert.equal(mvRes1.body.task.status, 'RUNNING')
      assert.equal(mvRes2.status, 200)
      assert.equal(mvRes2.body.task.status, 'RUNNING')
      assert.equal(mvDupRes.status, 409)

      const mvEntry1 = await waitForCondition(() => hub.inFlightImage.get(mvRes1.body.task.task_id), 1000)
      const mvEntry2 = await waitForCondition(() => hub.inFlightImage.get(mvRes2.body.task.task_id), 1000)
      mvEntry1.finishError('simulated failure for retry')
      mvEntry2.finishSuccess()
      await waitForCondition(() => (
        hub.service.getTask(mvRes1.body.task.task_id).task.status === 'FAILED'
        && hub.service.getTask(mvRes2.body.task.task_id).task.status === 'SUCCESS'
      ), 2000)

      // 3. HTTP /tasks/:id/retry returns RUNNING immediately and then completes.
      const retryRes = await withTimeout(
        hub.handler.dispatch({
          method: 'POST',
          url: `/omnimux/influencer/tasks/${mvRes1.body.task.task_id}/retry`,
          origin: 'http://127.0.0.1:3000',
          body: {},
        }),
        250,
        'HTTP /tasks/:id/retry blocked instead of returning RUNNING immediately',
      )
      assert.equal(retryRes.status, 200)
      assert.equal(retryRes.body.task.status, 'RUNNING')
      const retryEntry = await waitForCondition(() => hub.inFlightImage.get(retryRes.body.task.task_id), 1000)
      retryEntry.finishSuccess()
      await waitForCondition(() => hub.service.getTask(retryRes.body.task.task_id).task.status === 'SUCCESS', 2000)

      // 4. Deleting an in-flight RUNNING task aborts controller and prevents late resolution from resurrecting or syncing.
      const assetsBeforeDelete = hub.savedAssets.length
      const delCreateRes = await withTimeout(
        hub.handler.dispatch({
          method: 'POST',
          url: '/omnimux/influencer/generate/character',
          origin: 'http://127.0.0.1:3000',
          body: { tier: 'normal', selection: { gender: ['female'] }, brief: 'delete-mid-flight' },
        }),
        250,
        'HTTP /generate/character blocked instead of returning RUNNING immediately',
      )
      assert.equal(delCreateRes.status, 200)
      const midFlightId = delCreateRes.body.task.task_id
      const midFlightEntry = await waitForCondition(() => hub.inFlightImage.get(midFlightId), 1000)

      const delRes = await hub.handler.dispatch({
        method: 'DELETE',
        url: `/omnimux/influencer/tasks/${midFlightId}`,
        origin: 'http://127.0.0.1:3000',
        body: { confirm: true },
      })
      assert.equal(delRes.status, 200)
      assert.equal(midFlightEntry.aborted, true, 'deleting a RUNNING task must abort its controller')

      // Even if upstream resolves late after deletion, deleted task stays absent and never ingests into assets.
      midFlightEntry.finishLateWithoutAbortCheck()
      await hub.service.runner.waitForPendingTasks?.()
      assert.equal(hub.service.listTasks().tasks.some((t) => t.task_id === midFlightId), false)
      assert.equal(hub.savedAssets.length, assetsBeforeDelete)
    } finally {
      for (const entry of hub.inFlightImage.values()) entry.finishError('cleanup')
      for (const entry of hub.inFlightVideo.values()) entry.finishError('cleanup')
      await hub.service.runner.waitForPendingTasks?.()
      hub.disposeAll()
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
