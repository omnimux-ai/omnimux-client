import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { OmnimuxError } from './errors.js'
import { executeOmnimuxMedia } from './execute.js'
import { downloadMediaFile, isDownloadRetryable } from './job.js'
import {
  canRecoverMediaTask,
  createMediaTaskRecord,
  findMediaTaskByRequestKey,
  getMediaTaskRecord,
  isTerminalMediaFailure,
  recordMediaCollectionFailure,
  saveMediaTaskRecord,
} from './task-store.js'
import { flushMediaTaskLog, mediaLogDir, resetMediaLogState } from './task-log.js'
import { readdirSync } from 'node:fs'

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
])

async function withIsolatedHome(run) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-download-410-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  resetMediaLogState()
  try {
    return await run(home)
  } finally {
    await flushMediaTaskLog()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
}

function readLoggedEvents() {
  const dir = mediaLogDir()
  if (!existsSync(dir)) return []
  const events = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.ndjson')) continue
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue
      events.push(JSON.parse(line).event)
    }
  }
  return events
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function goneResponse(message = 'Artifact content is no longer available') {
  return jsonResponse({ error: { message } }, 410)
}

function seedImageTask(overrides = {}) {
  const record = createMediaTaskRecord({
    capability: 'image',
    model: 'gpt-image-2.5',
    operation: 'text_to_image',
    providerId: 'omnimux',
    protocol: 'openai-media',
    baseUrl: 'https://api.omnimux.ai/v1',
    wireModel: 'gpt-image-2.5',
    taskPath: 'images/generations',
    requestKey: 'req-image-410-fixture',
    credentialRef: 'OMNIMUX_API_KEY',
  })
  Object.assign(record, {
    status: 'submitted',
    upstreamTaskId: 'task_image_410_fixture',
  }, overrides)
  saveMediaTaskRecord(record)
  return record
}

describe('media artifact download HTTP 410 contract', () => {
  it('marks HTTP 410 non-retryable and throws actionable omnimux-artifact-unavailable without retrying or writing dest', async () => {
    assert.equal(isDownloadRetryable({
      status: 410,
      body: { error: { message: 'Artifact content is no longer available' } },
    }), false)

    await withIsolatedHome(async (home) => {
      const dest = join(home, 'objects.png')
      let attempts = 0
      await assert.rejects(
        () => downloadMediaFile({
          dest,
          url: 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content',
          capability: 'image',
          apiKey: 'sk-fixture',
          providerId: 'omnimux',
          maxRetries: 5,
          retryDelayMs: 1,
          sleep: async () => { throw new Error('HTTP 410 must not sleep or retry') },
          fetcher: async () => {
            attempts += 1
            return goneResponse()
          },
        }),
        (err) => {
          assert.ok(err instanceof OmnimuxError)
          assert.equal(err.code, 'omnimux-artifact-unavailable')
          assert.equal(err.status, 410)
          assert.equal(err.retryable, false)
          assert.equal(err.nextAction, 'resubmit_without_task_handle')
          assert.ok(typeof err.remediation === 'string' && err.remediation.includes('task_id'))
          assert.match(err.message, /410/)
          assert.match(err.message, /Artifact content is no longer available/)
          assert.match(err.message, /task_id/)
          return true
        },
      )
      assert.equal(attempts, 1)
      assert.equal(existsSync(dest), false)
    })
  })

  it('recovers bare image task_id resume via GET /v1/tasks/:id when /content returns 410 without leaking auth to CDN', async () => {
    await withIsolatedHome(async (home) => {
      const dest = join(home, 'objects.png')
      const contentUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
      const cdnUrl = 'https://cdn.example.test/generated/objects.png'
      const requests = []
      const result = await executeOmnimuxMedia('image', {
        taskId: 'task_image_410_fixture',
        dest,
        wait: true,
        env: { OMNIMUX_API_KEY: 'sk-fixture' },
        fetcher: async (url, init = {}) => {
          const target = String(url)
          const headers = new Headers(init.headers)
          requests.push({ method: init.method || 'GET', url: target, auth: headers.get('authorization') })
          if (target.endsWith('/images/generations/task_image_410_fixture')) {
            return jsonResponse({ status: 'succeeded', data: { url: contentUrl } })
          }
          if (target === contentUrl) {
            return goneResponse()
          }
          if (target === 'https://api.omnimux.ai/v1/tasks/task_image_410_fixture') {
            return jsonResponse({
              task_id: 'task_image_410_fixture',
              status: 'SUCCESS',
              data: { data: { result_data: [{ url: cdnUrl }] } },
            })
          }
          if (target === cdnUrl) {
            assert.equal(headers.get('authorization'), null, 'official API key must not be sent to third-party CDN')
            return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
          }
          throw new Error(`unexpected request: ${target}`)
        },
      })

      assert.equal(result.mode, 'live')
      assert.equal(result.url, cdnUrl)
      assert.deepEqual(readFileSync(dest), PNG_BYTES)
      assert.equal(requests.some((req) => req.method === 'POST'), false)
    })
  })

  it('throws non-retryable omnimux-artifact-unavailable when bare image task_id /content returns 410 and /v1/tasks/:id has no replacement', async () => {
    await withIsolatedHome(async (home) => {
      const dest = join(home, 'objects.png')
      const contentUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
      let posts = 0
      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          taskId: 'task_image_410_fixture',
          dest,
          wait: true,
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url, init = {}) => {
            if ((init.method || 'GET') === 'POST') posts += 1
            const target = String(url)
            if (target.endsWith('/images/generations/task_image_410_fixture')) {
              return jsonResponse({ status: 'succeeded', data: { url: contentUrl } })
            }
            if (target === contentUrl) {
              return goneResponse()
            }
            if (target === 'https://api.omnimux.ai/v1/tasks/task_image_410_fixture') {
              return jsonResponse({ error: { message: 'detail unavailable' } }, 404)
            }
            throw new Error(`unexpected request: ${target}`)
          },
        }),
        (err) => {
          assert.equal(err.code, 'omnimux-artifact-unavailable')
          assert.equal(err.status, 410)
          assert.equal(err.retryable, false)
          assert.match(err.message, /Artifact content is no longer available/)
          assert.match(err.message, /task_id/)
          return true
        },
      )
      assert.equal(posts, 0)
      assert.equal(existsSync(dest), false)
    })
  })

  it('ignores URLs returned by a FAILURE detail record during 410 fallback', async () => {
    await withIsolatedHome(async (home) => {
      const dest = join(home, 'objects.png')
      const contentUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
      const staleDetailUrl = 'https://cdn.example.test/should-not-download.png'
      let downloadedFallback = false
      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          taskId: 'task_image_410_fixture',
          dest,
          wait: true,
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url) => {
            const target = String(url)
            if (target.endsWith('/images/generations/task_image_410_fixture')) {
              return jsonResponse({ status: 'succeeded', data: { url: contentUrl } })
            }
            if (target === contentUrl) return goneResponse()
            if (target === 'https://api.omnimux.ai/v1/tasks/task_image_410_fixture') {
              return jsonResponse({
                task_id: 'task_image_410_fixture',
                status: 'FAILURE',
                data: { data: { result_data: [{ url: staleDetailUrl }] } },
              })
            }
            if (target === staleDetailUrl) {
              downloadedFallback = true
              return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
            }
            throw new Error(`unexpected request: ${target}`)
          },
        }),
        { code: 'omnimux-artifact-unavailable', status: 410, retryable: false },
      )
      assert.equal(downloadedFallback, false)
      assert.equal(existsSync(dest), false)
    })
  })

  it('re-polls upstream task when cached artifact.sourceUrl returns 410 and updates the record on recovery', async () => {
    await withIsolatedHome(async (home) => {
      const staleUrl = 'https://cdn.example.test/expired/objects.png'
      const freshUrl = 'https://cdn.example.test/refreshed/objects.png'
      const record = seedImageTask({ artifact: { sourceUrl: staleUrl } })
      const dest = join(home, 'objects.png')
      let posts = 0

      const result = await executeOmnimuxMedia('image', {
        taskId: record.upstreamTaskId,
        dest,
        wait: true,
        env: { OMNIMUX_API_KEY: 'sk-fixture' },
        fetcher: async (url, init = {}) => {
          if ((init.method || 'GET') === 'POST') posts += 1
          const target = String(url)
          if (target === staleUrl) return goneResponse()
          if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
            return jsonResponse({ status: 'succeeded', data: { url: freshUrl } })
          }
          if (target === freshUrl) {
            return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
          }
          throw new Error(`unexpected request: ${target}`)
        },
      })

      assert.equal(result.mode, 'live')
      assert.equal(result.url, freshUrl)
      assert.equal(posts, 0)
      assert.deepEqual(readFileSync(dest), PNG_BYTES)
      const reloaded = getMediaTaskRecord(record.taskRef)
      assert.equal(reloaded.status, 'ready')
      assert.equal(reloaded.artifact.sourceUrl, freshUrl)
    })
  })

  it('does not re-download a dead cached sourceUrl and marks the ledger record non-recoverable when no fresh URL exists', async () => {
    await withIsolatedHome(async (home) => {
      const staleUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
      const record = seedImageTask({ artifact: { sourceUrl: staleUrl } })
      const dest = join(home, 'objects.png')
      let staleDownloads = 0

      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          taskId: record.upstreamTaskId,
          dest,
          wait: true,
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url) => {
            const target = String(url)
            if (target === staleUrl) {
              staleDownloads += 1
              return goneResponse()
            }
            if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
              return jsonResponse({ status: 'succeeded', data: { url: staleUrl } })
            }
            if (target === `https://api.omnimux.ai/v1/tasks/${record.upstreamTaskId}`) {
              return jsonResponse({ task_id: record.upstreamTaskId, status: 'SUCCESS', data: {} })
            }
            throw new Error(`unexpected request: ${target}`)
          },
        }),
        { code: 'omnimux-artifact-unavailable', status: 410, retryable: false },
      )

      assert.equal(staleDownloads, 1, 'dead cached sourceUrl must not be downloaded twice')
      const reloaded = getMediaTaskRecord(record.taskRef)
      assert.equal(reloaded.status, 'failed')
      assert.equal(reloaded.errorCode, 'omnimux-artifact-unavailable')
      assert.equal(canRecoverMediaTask(reloaded), false)
      await flushMediaTaskLog()
      const events = readLoggedEvents()
      assert.ok(events.includes('retrieve.source-url-expired'), `expected retrieve.source-url-expired in ${events}`)
    })
  })

  it('preserves recoverability when GET /v1/tasks/:id fallback fails with non-terminal 401 or 503', async () => {
    for (const [status, expectedCode] of [[401, 'needs-omnimux'], [503, 'omnimux-request-failed']]) {
      await withIsolatedHome(async (home) => {
        const staleUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
        const record = seedImageTask({ requestKey: `req-detail-${status}`, artifact: { sourceUrl: staleUrl } })
        await assert.rejects(
          () => executeOmnimuxMedia('image', {
            taskId: record.upstreamTaskId,
            dest: join(home, 'objects.png'),
            wait: true,
            env: { OMNIMUX_API_KEY: 'sk-fixture' },
            fetcher: async (url) => {
              const target = String(url)
              if (target === staleUrl) return goneResponse()
              if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
                return jsonResponse({ status: 'succeeded', data: { url: staleUrl } })
              }
              if (target === `https://api.omnimux.ai/v1/tasks/${record.upstreamTaskId}`) {
                return jsonResponse({ error: { message: `detail status ${status}` } }, status)
              }
              throw new Error(`unexpected request: ${target}`)
            },
          }),
          { code: expectedCode },
        )
        const reloaded = getMediaTaskRecord(record.taskRef)
        assert.equal(reloaded.status, 'submitted', `status ${status} must not mark task permanently failed`)
        assert.equal(reloaded.collectionErrorCode, expectedCode)
        assert.equal(canRecoverMediaTask(reloaded), true)
        await flushMediaTaskLog()
        const events = readLoggedEvents()
        assert.ok(events.includes('retrieve.detail-fallback-failed'), `expected retrieve.detail-fallback-failed in ${events}`)
      })
    }
  })

  it('preserves recoverability when fallback re-poll fails with a non-terminal auth error', async () => {
    await withIsolatedHome(async (home) => {
      const staleUrl = 'https://cdn.example.test/expired/objects.png'
      const record = seedImageTask({ artifact: { sourceUrl: staleUrl } })
      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          taskId: record.upstreamTaskId,
          dest: join(home, 'objects.png'),
          wait: true,
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url) => {
            const target = String(url)
            if (target === staleUrl) return goneResponse()
            if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
              return jsonResponse({ error: { message: 'Invalid token' } }, 401)
            }
            throw new Error(`unexpected request: ${target}`)
          },
        }),
        { code: 'needs-omnimux' },
      )
      const reloaded = getMediaTaskRecord(record.taskRef)
      assert.equal(reloaded.status, 'submitted')
      assert.equal(reloaded.collectionErrorCode, 'needs-omnimux')
      assert.equal(canRecoverMediaTask(reloaded), true)
    })
  })

  it('keeps the task recoverable when the detail lookup answers 404 with a classified channel or quota failure', async () => {
    const cases = [
      [{ error: { code: 'CHANNEL_UNAVAILABLE', message: 'channel temporarily unavailable' } }, 'CHANNEL_UNAVAILABLE'],
      [{ error: { code: 'insufficient_user_quota', message: 'quota exceeded' } }, 'quota-exceeded'],
    ]
    for (const [detailBody, expectedCode] of cases) {
      await withIsolatedHome(async (home) => {
        const staleUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
        const record = seedImageTask({ requestKey: `req-detail-404-${expectedCode}`, artifact: { sourceUrl: staleUrl } })
        await assert.rejects(
          () => executeOmnimuxMedia('image', {
            taskId: record.upstreamTaskId,
            dest: join(home, 'objects.png'),
            wait: true,
            env: { OMNIMUX_API_KEY: 'sk-fixture' },
            fetcher: async (url) => {
              const target = String(url)
              if (target === staleUrl) return goneResponse()
              if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
                return jsonResponse({ status: 'succeeded', data: { url: staleUrl } })
              }
              if (target === `https://api.omnimux.ai/v1/tasks/${record.upstreamTaskId}`) {
                return jsonResponse(detailBody, 404)
              }
              throw new Error(`unexpected request: ${target}`)
            },
          }),
          { code: expectedCode },
        )
        const reloaded = getMediaTaskRecord(record.taskRef)
        assert.equal(reloaded.status, 'submitted', `${expectedCode} on a 404 must not mark the task permanently failed`)
        assert.equal(reloaded.collectionErrorCode, expectedCode)
        assert.equal(canRecoverMediaTask(reloaded), true)
        await flushMediaTaskLog()
        assert.ok(readLoggedEvents().includes('retrieve.detail-fallback-failed'))
      })
    }
  })

  it('never promotes the second layer of a multi-layer detail record when the first layer is the dead url', async () => {
    await withIsolatedHome(async (home) => {
      const dest = join(home, 'objects.png')
      const staleUrl = 'https://api.omnimux.ai/v1/images/task_image_410_fixture/content'
      const layer2Url = 'https://cdn.example.test/generated/layer-2.png'
      let layer2Requested = false
      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          taskId: 'task_image_410_fixture',
          dest,
          wait: true,
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url) => {
            const target = String(url)
            if (target.endsWith('/images/generations/task_image_410_fixture')) {
              return jsonResponse({ status: 'succeeded', data: { url: staleUrl } })
            }
            if (target === staleUrl) return goneResponse()
            if (target === 'https://api.omnimux.ai/v1/tasks/task_image_410_fixture') {
              return jsonResponse({
                task_id: 'task_image_410_fixture',
                status: 'SUCCESS',
                data: { data: { result_data: [{ url: staleUrl }, { url: layer2Url }] } },
              })
            }
            if (target === layer2Url) {
              layer2Requested = true
              return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
            }
            throw new Error(`unexpected request: ${target}`)
          },
        }),
        { code: 'omnimux-artifact-unavailable', status: 410, retryable: false },
      )
      assert.equal(layer2Requested, false, 'layer 2 must not be downloaded as the primary output')
      assert.equal(existsSync(dest), false)
    })
  })

  it('marks HTTP 410 terminal across task-store helpers and synchronous submit failure handling', async () => {
    assert.equal(isTerminalMediaFailure({ code: 'omnimux-artifact-unavailable' }), true)
    await withIsolatedHome(async (home) => {
      const record = seedImageTask({ requestKey: 'req-store-410' })
      recordMediaCollectionFailure(
        record.taskRef,
        new OmnimuxError('omnimux-artifact-unavailable', 'download failed: 410', { status: 410 }),
      )
      const saved = getMediaTaskRecord(record.taskRef)
      assert.equal(saved.status, 'failed')
      assert.equal(saved.errorCode, 'omnimux-artifact-unavailable')
      assert.equal(canRecoverMediaTask(saved), false)

      let posts = 0
      const syncUrl = 'https://api.omnimux.ai/v1/images/sync_410_fixture/content'
      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          model: 'gpt-image-2.5',
          operation: 'text_to_image',
          prompt: 'minimal object collage',
          requestKey: 'req-sync-410-fixture',
          dest: join(home, 'sync.png'),
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (url, init = {}) => {
            if (init.method === 'POST') {
              posts += 1
              return jsonResponse({ data: [{ url: syncUrl }] })
            }
            return goneResponse()
          },
        }),
        (err) => {
          assert.equal(err.code, 'omnimux-artifact-unavailable')
          assert.equal(err.status, 410)
          assert.equal(err.recoverable, false)
          return true
        },
      )
      assert.equal(posts, 1)
      const syncRecord = findMediaTaskByRequestKey('req-sync-410-fixture')
      assert.equal(syncRecord.status, 'failed')
      assert.equal(syncRecord.errorCode, 'omnimux-artifact-unavailable')
      assert.equal(canRecoverMediaTask(syncRecord), false)

      await assert.rejects(
        () => executeOmnimuxMedia('image', {
          model: 'gpt-image-2.5',
          operation: 'text_to_image',
          prompt: 'minimal object collage',
          requestKey: 'req-sync-410-fixture',
          dest: join(home, 'sync-replay.png'),
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async (_url, init = {}) => {
            if (init.method === 'POST') posts += 1
            return goneResponse()
          },
        }),
        { code: 'omnimux-task-conflict' },
      )
      assert.equal(posts, 1, 'replaying requestKey after task_id-less sync 410 must not issue a second POST')
    })
  })
})
