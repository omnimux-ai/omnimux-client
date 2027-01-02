import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { executeJevDecision } from '../decisions/execute.js'
import { createOfficialClient } from '../official/client.js'
import { mapOfficialError } from '../official/http-routes.js'
import { fetchResearchVideo } from '../official/research-video.js'
import { pickSocialPayload } from '../official/social-data.js'
import { postReader } from '../reader/client.js'
import { createSessionFailureTracker } from '../session/failure-context.js'
import { dispatchMediaCandidates } from './candidate-dispatch.js'
import { registerDirectMediaRoutes } from './direct-http.js'
import { OmnimuxError, clientVersionTooOldError } from './errors.js'
import { executeOmnimuxMedia } from './execute.js'
import { downloadMediaFile, getJson } from './job.js'
import { pollOpenAiMediaTask } from './protocols/openai-media.js'
import { generateSpeech } from './speech.js'
import { transcribeSpeechToTextRequest } from './stt.js'
import { isRetryablePollError, isUnknownTaskError } from './task-deadline.js'
import { flushMediaTaskLog, resetMediaLogState } from './task-log.js'
import {
  canRecoverMediaTask,
  createMediaTaskRecord,
  getMediaTaskRecord,
  saveMediaTaskRecord,
} from './task-store.js'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function versionTooOldBody(minVersion = '0.3.5') {
  return {
    error: {
      code: 'CLIENT_VERSION_TOO_OLD',
      message: 'Please upgrade OmniMux client',
      details: { min_version: minVersion },
    },
  }
}

function assertVersionTooOld(err, { status, minVersion } = {}) {
  assert.ok(err instanceof OmnimuxError, `expected OmnimuxError, got ${err}`)
  assert.equal(err.code, 'client-version-too-old')
  assert.equal(err.retryable, false)
  if (status !== undefined) assert.equal(err.status, status)
  if (minVersion !== undefined) assert.equal(err.details?.minVersion, minVersion)
  assert.equal(isUnknownTaskError(err), false)
  return true
}

async function withIsolatedHome(run) {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-client-ver-'))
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
    requestKey: 'req-client-ver-fixture',
    credentialRef: 'OMNIMUX_API_KEY',
  })
  Object.assign(record, {
    status: 'submitted',
    upstreamTaskId: 'task_ver_fixture',
  }, overrides)
  saveMediaTaskRecord(record)
  return record
}

describe('client-version-too-old classification across hub HTTP clients', () => {
  it('getJson classifies HTTP 426 and 404/410 CLIENT_VERSION_TOO_OLD as non-unknown client-version-too-old', async () => {
    const cases = [
      [426, () => new Response('Upgrade Required', { status: 426 }), undefined],
      [426, () => jsonResponse(versionTooOldBody('0.3.5'), 426), '0.3.5'],
      [404, () => jsonResponse(versionTooOldBody('0.3.5'), 404), '0.3.5'],
      [410, () => jsonResponse(versionTooOldBody('0.3.5'), 410), '0.3.5'],
    ]
    for (const [status, makeResponse, minVersion] of cases) {
      await assert.rejects(
        () => getJson(
          async () => makeResponse(),
          'https://api.omnimux.ai/v1/tasks/task_ver_fixture',
          'sk-fixture',
        ),
        (err) => assertVersionTooOld(err, { status, minVersion }),
      )
    }
  })

  it('downloadMediaFile fails once without retrying or writing dest for HTTP 426 and CLIENT_VERSION_TOO_OLD on 410/404/503', async () => {
    const cases = [
      [426, () => new Response('Upgrade Required', { status: 426 }), undefined],
      [410, () => jsonResponse(versionTooOldBody('0.3.5'), 410), '0.3.5'],
      [404, () => jsonResponse(versionTooOldBody('0.3.5'), 404), '0.3.5'],
      [503, () => jsonResponse(versionTooOldBody('0.3.5'), 503), '0.3.5'],
    ]
    for (const [status, makeResponse, minVersion] of cases) {
      await withIsolatedHome(async (home) => {
        const dest = join(home, `out-${status}.png`)
        let attempts = 0
        await assert.rejects(
          () => downloadMediaFile({
            dest,
            url: 'https://api.omnimux.ai/v1/images/task_ver_fixture/content',
            capability: 'image',
            apiKey: 'sk-fixture',
            providerId: 'omnimux',
            maxRetries: 5,
            retryDelayMs: 1,
            sleep: async () => { throw new Error('client-version-too-old must not sleep or retry') },
            fetcher: async () => {
              attempts += 1
              return makeResponse()
            },
          }),
          (err) => assertVersionTooOld(err, { status, minVersion }),
        )
        assert.equal(attempts, 1, `HTTP ${status} must stop on attempt 1`)
        assert.equal(existsSync(dest), false)
      })
    }
  })

  it('isRetryablePollError treats client-version-too-old as non-retryable even with retryable status', () => {
    assert.equal(isRetryablePollError({ code: 'client-version-too-old', status: 503 }), false)
    assert.equal(isRetryablePollError({ code: 'client-version-too-old', status: 426 }), false)
  })

  it('pollOpenAiMediaTask stops immediately on HTTP 426/404/410/503 and terminal body CLIENT_VERSION_TOO_OLD', async () => {
    for (const status of [426, 404, 410, 503]) {
      let calls = 0
      await assert.rejects(
        () => pollOpenAiMediaTask({
          fetcher: async () => {
            calls += 1
            return jsonResponse(versionTooOldBody('0.3.5'), status)
          },
          baseUrl: 'https://api.omnimux.ai/v1',
          apiKey: 'sk-fixture',
          taskId: 'task_ver_fixture',
          capability: 'image',
          deadlineMs: 5000,
          pollIntervalMs: 1,
          sleep: async () => { throw new Error('client-version-too-old poll must not sleep or retry') },
        }),
        (err) => assertVersionTooOld(err, { status, minVersion: '0.3.5' }),
      )
      assert.equal(calls, 1, `poll HTTP ${status} must stop on attempt 1`)
    }

    let terminalCalls = 0
    await assert.rejects(
      () => pollOpenAiMediaTask({
        fetcher: async () => {
          terminalCalls += 1
          return jsonResponse({
            status: 'failed',
            error: {
              code: 'CLIENT_VERSION_TOO_OLD',
              message: 'Please upgrade OmniMux client',
              details: { min_version: '0.3.5' },
            },
          })
        },
        baseUrl: 'https://api.omnimux.ai/v1',
        apiKey: 'sk-fixture',
        taskId: 'task_ver_fixture',
        capability: 'image',
        deadlineMs: 5000,
        pollIntervalMs: 1,
        sleep: async () => { throw new Error('terminal CLIENT_VERSION_TOO_OLD must not sleep') },
      }),
      (err) => assertVersionTooOld(err, { minVersion: '0.3.5' }),
    )
    assert.equal(terminalCalls, 1)
  })

  it('pollOpenAiMediaTask propagates client-version-too-old from AutoDL /artifacts on attempt 1', async () => {
    for (const capability of ['video', 'audio']) {
      let artifactCalls = 0
      await assert.rejects(
        () => pollOpenAiMediaTask({
          fetcher: async (url) => {
            if (String(url).endsWith('/artifacts')) {
              artifactCalls += 1
              return jsonResponse(versionTooOldBody('0.3.5'), 426)
            }
            return jsonResponse({ status: 'succeeded' })
          },
          baseUrl: 'https://api.omnimux.ai/v1',
          apiKey: 'sk-fixture',
          taskId: 'task_ver_fixture',
          capability,
          taskPath: 'tasks/autodl',
          deadlineMs: 5000,
          pollIntervalMs: 1,
          sleep: async () => { throw new Error('AutoDL client-version-too-old must not sleep or retry') },
        }),
        (err) => assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' }),
      )
      assert.equal(artifactCalls, 1, `AutoDL ${capability} /artifacts must stop on attempt 1`)
    }
  })

  it('executeOmnimuxMedia preserves recoverability when GET /v1/tasks/:id returns 404 or 426 CLIENT_VERSION_TOO_OLD', async () => {
    for (const status of [404, 426]) {
      await withIsolatedHome(async (home) => {
        const staleUrl = 'https://api.omnimux.ai/v1/images/task_ver_fixture/content'
        const record = seedImageTask({ requestKey: `req-ver-detail-${status}`, artifact: { sourceUrl: staleUrl } })
        await assert.rejects(
          () => executeOmnimuxMedia('image', {
            taskId: record.upstreamTaskId,
            dest: join(home, 'objects.png'),
            wait: true,
            env: { OMNIMUX_API_KEY: 'sk-fixture' },
            fetcher: async (url) => {
              const target = String(url)
              if (target === staleUrl) {
                return jsonResponse({ error: { message: 'Artifact content is no longer available' } }, 410)
              }
              if (target.endsWith(`/images/generations/${record.upstreamTaskId}`)) {
                return jsonResponse({ status: 'succeeded', data: { url: staleUrl } })
              }
              if (target === `https://api.omnimux.ai/v1/tasks/${record.upstreamTaskId}`) {
                return jsonResponse(versionTooOldBody('0.3.5'), status)
              }
              throw new Error(`unexpected request: ${target}`)
            },
          }),
          (err) => assertVersionTooOld(err, { status, minVersion: '0.3.5' }),
        )
        const reloaded = getMediaTaskRecord(record.taskRef)
        assert.equal(reloaded.status, 'submitted')
        assert.equal(reloaded.collectionErrorCode, 'client-version-too-old')
        assert.equal(canRecoverMediaTask(reloaded), true)
      })
    }
  })

  it('canRecoverMediaTask allows resuming failed records with client-version-too-old', () => {
    assert.equal(canRecoverMediaTask({
      status: 'failed',
      errorCode: 'client-version-too-old',
      upstreamTaskId: 'task_ver_fixture',
    }), true)
  })

  it('transcribeSpeechToTextRequest classifies HTTP 426 / CLIENT_VERSION_TOO_OLD on attempt 1', async () => {
    let calls = 0
    await assert.rejects(
      () => transcribeSpeechToTextRequest({
        route: { baseUrl: 'https://api.omnimux.ai/v1', modelId: 'doubao-asr-bigmodel' },
        apiKey: 'sk-fixture',
        audio: 'https://cdn.example.test/sample.mp3',
        fetcher: async () => {
          calls += 1
          return jsonResponse(versionTooOldBody('0.3.5'), 426)
        },
      }),
      (err) => assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' }),
    )
    assert.equal(calls, 1)
  })

  it('postReader classifies HTTP 426 / CLIENT_VERSION_TOO_OLD', async () => {
    await assert.rejects(
      () => postReader(
        {
          env: { OMNIMUX_API_KEY: 'sk-fixture' },
          fetcher: async () => jsonResponse(versionTooOldBody('0.3.5'), 426),
        },
        { url: 'https://example.test/article' },
      ),
      (err) => assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' }),
    )
  })

  it('executeJevDecision classifies both JSON and plain-text HTTP 426 as client-version-too-old', async () => {
    for (const [bodyText, minVersion] of [
      [JSON.stringify(versionTooOldBody('0.3.5')), '0.3.5'],
      ['Upgrade Required', undefined],
    ]) {
      await assert.rejects(
        () => executeJevDecision(
          {
            env: { OMNIMUX_API_KEY: 'sk-fixture' },
            fetcher: async () => ({
              ok: false,
              status: 426,
              text: async () => bodyText,
            }),
          },
          { state: 'Check client version handling', choices: ['A', 'B'] },
        ),
        (err) => assertVersionTooOld(err, { status: 426, minVersion }),
      )
    }
  })

  it('createSessionFailureTracker canonicalizes HTTP 426 and CLIENT_VERSION_TOO_OLD to client-version-too-old', () => {
    const tracker = createSessionFailureTracker()
    const bare426 = tracker.recordRequestFailure({
      sessionId: 'sess-fixture',
      seq: 1,
      status: 426,
      message: 'Upgrade Required',
    })
    assert.equal(bare426.code, 'client-version-too-old')
    const coded404 = tracker.recordRequestFailure({
      sessionId: 'sess-fixture',
      seq: 2,
      status: 404,
      code: 'CLIENT_VERSION_TOO_OLD',
      message: 'Please upgrade OmniMux client',
    })
    assert.equal(coded404.code, 'client-version-too-old')
  })

  it('generateSpeech emits top-level retryable=false and details.minVersion on HTTP 426', async () => {
    await withIsolatedHome(async (home) => {
      await assert.rejects(
        () => generateSpeech({
          route: { baseUrl: 'https://api.omnimux.ai/v1', modelId: 'tts-1' },
          guardPlan: { byok: true, modelId: 'tts-1' },
          payload: { input: 'hello' },
          apiKey: 'sk-fixture',
          dest: join(home, 'out.mp3'),
          fetcher: async () => jsonResponse(versionTooOldBody('0.3.5'), 426),
        }),
        (err) => assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' }),
      )
    })
  })

  it('pickSocialPayload maps enveloped and bare CLIENT_VERSION_TOO_OLD variants to client-version-too-old with minVersion', () => {
    for (const payload of [
      { ok: false, error: { code: 'CLIENT_VERSION_TOO_OLD', message: 'Please upgrade', details: { min_version: '0.3.5' } } },
      { code: 'CLIENT_VERSION_TOO_OLD', message: 'Please upgrade', details: { min_version: '0.3.5' } },
      { code: 'cli_version_too_old', message: 'Please upgrade', details: { min_version: '0.3.5' } },
      { code: 'CLIENT-VERSION-TOO-OLD', message: 'Please upgrade', details: { min_version: '0.3.5' } },
      { status: 'CLIENT_VERSION_TOO_OLD', message: 'Please upgrade', details: { min_version: '0.3.5' } },
      { status_code: 'CLIENT_VERSION_TOO_OLD', message: 'Please upgrade', details: { min_version: '0.3.5' } },
    ]) {
      assert.throws(
        () => pickSocialPayload(payload),
        (err) => assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' }),
      )
    }
  })

  it('mapOfficialError preserves status, code, retryable=false, and details on client-version-too-old', () => {
    const err = clientVersionTooOldError(
      { message: 'Please upgrade', minVersion: '0.3.5' },
      { status: 426 },
    )
    assert.deepEqual(mapOfficialError(err), {
      status: 426,
      body: {
        error: 'client-version-too-old',
        code: 'client-version-too-old',
        message: 'Please upgrade',
        retryable: false,
        details: { minVersion: '0.3.5' },
      },
    })
  })

  it('fetchResearchVideo emits retryable=false and details.minVersion for CLIENT_VERSION_TOO_OLD envelopes', async () => {
    await assert.rejects(
      () => fetchResearchVideo(
        {
          siteBaseUrl: 'https://omnimux.ai',
          withPat: async () => ({
            ok: false,
            error: {
              code: 'CLIENT_VERSION_TOO_OLD',
              message: 'Please upgrade OmniMux client',
              details: { min_version: '0.3.5' },
            },
          }),
        },
        { platform: 'tiktok', url: 'https://example.test/video/1' },
      ),
      (err) => assertVersionTooOld(err, { minVersion: '0.3.5' }),
    )
  })

  it('createOfficialClient.withPatRaw sends client version headers and classifies HTTP 426', async () => {
    const seenHeaders = []
    const cases = [
      [() => jsonResponse(versionTooOldBody('0.3.5'), 426), '0.3.5'],
      [() => new Response('Upgrade Required', { status: 426 }), undefined],
    ]
    for (const [makeResponse, minVersion] of cases) {
      const client = createOfficialClient({
        siteBaseUrl: 'https://omnimux.ai',
        resolveApiKey: () => 'sk-fixture',
        resolveAccess: async () => ({ token: 'pat-fixture' }),
        fetcher: async (_url, init) => {
          seenHeaders.push(new Headers(init?.headers))
          return makeResponse()
        },
      })
      await assert.rejects(
        () => client.withPatRaw('/api/media/item'),
        (err) => assertVersionTooOld(err, { status: 426, minVersion }),
      )
    }
    for (const headers of seenHeaders) {
      assert.equal(headers.get('x-omnimux-client'), 'omnimux-hub')
      assert.ok(headers.get('x-omnimux-client-version'))
    }
  })

  it('dispatchMediaCandidates preserves existing details alongside minVersion on client-version-too-old', async () => {
    await withIsolatedHome(async () => {
      const pendingTaskRecord = createMediaTaskRecord({
        capability: 'image',
        model: 'test-image',
        providerId: 'byok',
        protocol: 'openai-media',
        baseUrl: 'https://example.invalid/v1',
        wireModel: 'test-image',
        taskPath: '/v1/images/generations',
        requestKey: '',
      })
      saveMediaTaskRecord(pendingTaskRecord)
      await assert.rejects(
        () => dispatchMediaCandidates({
          capability: 'image',
          route: {
            capability: 'image',
            providerId: 'byok',
            protocol: 'openai-media',
            baseUrl: 'https://example.invalid/v1',
            modelId: 'test-image',
            group: 'primary',
            apiKeyEnv: 'TEST_KEY',
            candidates: ['test-image@primary'],
          },
          input: {
            runtime: {
              async execute() {
                throw new OmnimuxError('client-version-too-old', 'Please upgrade OmniMux client', {
                  status: 426,
                  retryable: false,
                  details: { minVersion: '0.3.5', reason: 'min-client' },
                })
              },
            },
          },
          auth: { apiKey: 'sk-fixture' },
          pendingTaskRecord,
          requestKey: '',
          guardPlan: { byok: true, modelId: 'test-image' },
          guardRequest: null,
          finalInput: { prompt: 'draw' },
          taskPath: '/v1/images/generations',
          gatewayProtocol: undefined,
          managedVideo: false,
          isByok: true,
          runtimeContractIndex: { index: new Map() },
          seam: 'imageGenerate',
          deferVisualPrompt: false,
          wait: true,
          promptRequired: false,
          enrichFailure: (err) => err,
        }),
        (err) => {
          assertVersionTooOld(err, { status: 426, minVersion: '0.3.5' })
          assert.equal(err.details?.reason, 'min-client')
          return true
        },
      )
    })
  })

  it('registerDirectMediaRoutes forwards retryable=false and details.minVersion for client-version-too-old', async () => {
    await withIsolatedHome(async (home) => {
      let definition
      registerDirectMediaRoutes(
        { register(value) { definition = value } },
        {
          outputDir: home,
          getConnection: () => ({ requestRejection: () => undefined }),
          executeImage: async () => {
            throw clientVersionTooOldError(
              { message: '当前 OmniMux 客户端版本过旧（最低要求 0.3.5），请升级后再试。', minVersion: '0.3.5' },
              { status: 426 },
            )
          },
        },
      )
      const req = Readable.from([Buffer.from(JSON.stringify({ kind: 'image', prompt: 'draw', dest: join(home, 'out.png') }))])
      req.method = 'POST'
      const res = {
        status: 0,
        body: null,
        writeHead(status) { this.status = status },
        end(raw) { this.body = JSON.parse(raw) },
      }
      await definition.handler(req, res)
      assert.equal(res.body.ok, false)
      assert.equal(res.body.code, 'client-version-too-old')
      assert.equal(res.body.status, 426)
      assert.equal(res.body.retryable, false)
      assert.equal(res.body.details?.minVersion, '0.3.5')
    })
  })
})
