import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { executeOmnimuxAudio } from './audio.js'
import { clearGatewayUploadCache } from './gateway-upload.js'
import { assertGuardSubmit } from '../catalog/contract/submit-guard/index.js'
import { TASK_PATH, taskPathFor } from './vendors/omnimux.js'

const SAMPLE = 'https://cdn.example.test/voice-sample.wav'
const TEXT = '你好，这是一段声音克隆测试。'
const AUDIO_BYTES = Buffer.from('ID3 voice clone fixture bytes')

/**
 * Stub gateway: records every request and answers submit, poll, artifacts and download.
 * @param {{ failPoll?: boolean, artifacts?: Array<object> }} [options]
 */
function gateway(options = {}) {
  const calls = []
  const fetcher = async (url, request) => {
    const target = String(url)
    const method = request?.method ?? 'GET'
    calls.push({ method, url: target, body: request?.body ? JSON.parse(request.body) : null })
    if (method === 'POST') {
      return new Response(JSON.stringify({ id: 'task_suno_1', task_id: 'task_suno_1', status: 'queued' }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    if (target.includes('/artifacts')) {
      return new Response(JSON.stringify({ artifacts: options.artifacts ?? [{ url: 'https://cdn.example.test/cloned.mp3' }] }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    if (target.includes('task_suno_1')) {
      if (options.failPoll) {
        return new Response(JSON.stringify({ id: 'task_suno_1', status: 'failed' }), {
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({
        id: 'task_suno_1',
        status: 'completed',
        outputs: [{ type: 'audio', url: 'https://cdn.example.test/cloned.mp3' }],
      }), { headers: { 'content-type': 'application/json' } })
    }
    return new Response(AUDIO_BYTES, { headers: { 'content-type': 'audio/mpeg' } })
  }
  return { calls, fetcher }
}

function run(args, options = {}) {
  const { calls, fetcher } = gateway(options)
  return {
    calls,
    promise: executeOmnimuxAudio({
      ...args,
      env: { OMNIMUX_API_KEY: 'sk-fixture' },
      store: { async resolve() { return 'fixture-token' } },
      fetcher,
      media: {},
      pollIntervalMs: 1,
      deadlineMs: 2000,
    }),
  }
}

const voiceCloneRequest = {
  model: 'indextts-2',
  operation: 'voice_clone',
  prompt: TEXT,
  audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl: SAMPLE },
}

test('audio models resolve their task endpoints by lane', () => {
  // Issue #3063: indextts-2 submits to the AutoDL lane and polls the task route.
  assert.equal(taskPathFor('audio', 'indextts-2'), 'tasks/autodl')
  assert.equal(taskPathFor('audio', 'index-tts'), TASK_PATH.video)
  // Every other capability/model keeps the capability default.
  assert.equal(taskPathFor('audio', 'seed-audio-1.0'), TASK_PATH.audio)
  assert.equal(taskPathFor('audio', 'suno'), TASK_PATH.video)
  assert.equal(taskPathFor('video', 'seedance-2-5'), TASK_PATH.video)
  assert.equal(taskPathFor('image', 'gpt-image-2.5'), TASK_PATH.image)
  assert.equal(taskPathFor('audio', undefined), TASK_PATH.audio)
})

// indextts-2（AutoDL 通道）保留 prompt_simple 单值参考音公网 URL 与 lane 契约，且在未托管本地源时 fail-closed 拦截。
test('indextts-2 voice_clone keeps the AutoDL payload contract and submits when listed', async (t) => {
  const plan = assertGuardSubmit(voiceCloneRequest, {
    seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
  })
  assert.equal(plan.modelId, 'indextts-2')
  assert.equal(plan.operationId, 'voice_clone')
  assert.equal(plan.vendorPayload.model, 'indextts-2')
  assert.equal(plan.vendorPayload.prompt_text, TEXT)
  assert.equal(plan.vendorPayload.prompt_simple, SAMPLE)
  assert.equal(plan.vendorPayload.emo_control_method, '与音色参考音频相同')
  // The channel documents no output-format parameter for this model.
  assert.equal('format' in plan.vendorPayload, false)
  assert.equal('response_format' in plan.vendorPayload, false)
  assert.equal(taskPathFor('audio', 'indextts-2'), 'tasks/autodl')

  const dir = mkdtempSync(join(tmpdir(), 'voice-clone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dest = join(dir, 'cloned.mp3')
  const { calls, promise } = run({ dest, ...voiceCloneRequest })
  const result = await promise
  assert.equal(result.mode, 'live')
  assert.ok(result.taskId, 'listed indextts-2 lane submits and returns a taskId')
  const submit = calls.find((call) => call.method === 'POST')
  assert.ok(submit, 'listed lane must issue a submit POST')
  assert.equal(submit.body.model, 'indextts-2')
})

test('voice_clone operation inference works once indextts-2 is listed', async () => {
  // indextts-2 is now listed (AutoDL channel 73); operation can be inferred from
  // the model's registered ops without an explicit operation field.
  const plan = assertGuardSubmit({ ...voiceCloneRequest, operation: undefined }, {
    seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
  })
  assert.equal(plan.operationId, 'voice_clone')
})

test('a listed audio task submits, polls and downloads the artifact', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-task-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const duration of [undefined, 60]) {
    const dest = join(dir, duration === undefined ? 'fresh.mp3' : 'legacy.mp3')
    const { calls, promise } = run({
      dest, model: 'suno', operation: 'text_to_music', prompt: 'a calm piano melody', duration, instrumental: true,
    })
    const result = await promise
    assert.equal(result.mode, 'live')
    assert.equal(result.taskId, 'task_suno_1')
    assert.deepEqual(readFileSync(dest), AUDIO_BYTES)
    const submit = calls.find((call) => call.method === 'POST')
    assert.ok(submit, 'submit request was issued')
    assert.ok(submit.url.endsWith('/v1/video/generations'), submit.url)
    assert.equal(submit.body.model, 'suno')
    assert.equal(submit.body.prompt, 'a calm piano melody')
    assert.equal(submit.body.instrumental, true)
    assert.equal(Object.hasOwn(submit.body, 'duration'), false)
    const poll = calls.find((call) => call.method === 'GET' && call.url.includes('task_suno_1'))
    assert.ok(poll, 'task was polled')
    assert.ok(poll.url.endsWith('/v1/video/generations/task_suno_1'), poll.url)
  }
})

test('a resumed audio task polls the same task route without resubmitting', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-task-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = run({ dest: join(dir, 'first.mp3'), model: 'suno', operation: 'text_to_music', prompt: 'resume me' })
  const submitted = await first.promise
  assert.equal(submitted.taskId, 'task_suno_1')

  const { calls, promise } = run({ dest: join(dir, 'resumed.mp3'), model: 'suno', taskId: 'task_suno_1' })
  const result = await promise
  assert.equal(result.mode, 'live')
  assert.equal(calls.some((call) => call.method === 'POST'), false, 'resume must not resubmit')
  assert.ok(result.taskRef, 'resume reuses the persisted task record')
})

test('voice_clone refuses a missing reference sample and a missing script before the gateway', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-clone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const missingSample = run({ dest: join(dir, 'a.mp3'), model: 'indextts-2', operation: 'voice_clone', prompt: TEXT })
  await assert.rejects(missingSample.promise, (error) => {
    assert.equal(error.code, 'omnimux-invalid-request')
    assert.equal(error.details?.guardCode, 'min_unsatisfied')
    return true
  })
  assert.equal(missingSample.calls.some((call) => call.method === 'POST'), false)

  // 契约级校验（unlisted 放行路径）保留 voice_sample / prompt 的具体拒绝原因。
  assert.throws(
    () => assertGuardSubmit({ ...voiceCloneRequest, audioTrack: undefined }, {
      seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
    }),
    /voice_sample/,
  )
  assert.throws(
    () => assertGuardSubmit({ model: 'indextts-2', operation: 'voice_clone', audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl: SAMPLE } }, {
      seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
    }),
    /prompt is required/,
  )
})

test('a failed audio task reports failure instead of writing an artifact', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-task-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dest = join(dir, 'failed.mp3')
  const { promise } = run({ dest, model: 'suno', operation: 'text_to_music', prompt: 'fails' }, { failPoll: true })
  await assert.rejects(promise)
  assert.equal(existsSync(dest), false)
})

const VALID_WAV = Buffer.concat([
  Buffer.from('524946462400000057415645666d74201000000001000100401f0000803e0000020010006461746100000000', 'hex'),
])

function isolateDshHome(t, dir) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  clearGatewayUploadCache()
  t.after(() => {
    clearGatewayUploadCache()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
}

test('voice_clone hosts a local audio sample via gateway upload before submitting to AutoDL', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-clone-host-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  isolateDshHome(t, dir)

  const samplePath = join(dir, 'sample.wav')
  writeFileSync(samplePath, VALID_WAV)
  const calls = []
  const fetcher = async (url, request) => {
    const target = String(url)
    const method = request?.method ?? 'GET'
    const isJson = !target.includes('/upload-slot') && typeof request?.body === 'string'
    calls.push({ method, url: target, body: isJson ? JSON.parse(request.body) : null })
    if (target.endsWith('/v1/files/upload/presign')) {
      return Response.json({ data: { file_id: 'file_1', upload_url: 'https://upload.example.test/upload-slot' } })
    }
    if (target === 'https://upload.example.test/upload-slot') {
      return new Response(null, { status: 200 })
    }
    if (target.endsWith('/v1/files/upload/confirm')) {
      return Response.json({ data: { file_url: 'https://cdn.example.test/hosted-sample.wav' } })
    }
    if (target.endsWith('/v1/tasks/autodl') && method === 'POST') {
      return Response.json({ task_id: 'task_autodl_hosted' })
    }
    if (target.endsWith('/artifacts')) {
      return Response.json({ artifacts: [{ url: 'https://cdn.example.test/cloned-out.mp3' }] })
    }
    if (target.includes('/v1/tasks/task_autodl_hosted')) {
      return Response.json({ status: 'completed', outputs: [{ type: 'audio', url: 'https://cdn.example.test/cloned-out.mp3' }] })
    }
    return new Response(AUDIO_BYTES, { headers: { 'content-type': 'audio/mpeg' } })
  }

  const dest = join(dir, 'cloned-hosted.mp3')
  const result = await executeOmnimuxAudio({
    dest,
    model: 'indextts-2',
    operation: 'voice_clone',
    prompt: TEXT,
    audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl: samplePath },
    env: { OMNIMUX_API_KEY: 'sk-fixture', OMNIMUX_BASE_URL: 'https://gateway.example.test/v1' },
    store: { async resolve() { return 'fixture-token' } },
    fetcher,
    media: {},
    pollIntervalMs: 1,
    deadlineMs: 2000,
  })
  assert.equal(result.mode, 'live')
  const submit = calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/tasks/autodl'))
  assert.ok(submit, 'AutoDL POST must run after gateway upload')
  assert.equal(submit.body.prompt_simple, 'https://cdn.example.test/hosted-sample.wav')
})

test('voice_clone routes prompt_simple through referenceStorage when enabled without falling back to gateway relay', async (t) => {
  // For either admitted local audio form, an enabled reference store failure must stop AutoDL before any relay call.
  const dir = mkdtempSync(join(tmpdir(), 'voice-clone-refstorage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  isolateDshHome(t, dir)

  const samplePath = join(dir, 'sample.wav')
  writeFileSync(samplePath, VALID_WAV)
  let networkCalls = 0
  const fetcher = async () => {
    networkCalls += 1
    assert.fail('referenceStorage failure must stop before gateway upload relay or AutoDL POST')
  }

  const dataSample = `data:audio/wav;base64,${VALID_WAV.toString('base64')}`
  for (const pathOrUrl of [samplePath, dataSample]) {
    await assert.rejects(
      executeOmnimuxAudio({
        dest: join(dir, 'cloned-refstorage.mp3'),
        model: 'indextts-2',
        operation: 'voice_clone',
        prompt: TEXT,
        audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl },
        env: { OMNIMUX_API_KEY: 'sk-fixture', OMNIMUX_BASE_URL: 'https://gateway.example.test/v1' },
        store: { async resolve() { return 'fixture-token' } },
        credentials: { async resolve() { return undefined } },
        runtimeSettings: {
          referenceStorage: {
            enabled: true,
            endpoint: 'https://storage.example.test',
            bucket: 'reference-media',
            region: 'auto',
            publicBaseUrl: 'https://media.example.test',
            credentialId: '0123456789abcdef0123456789abcdef',
          },
        },
        fetcher,
        media: {},
        pollIntervalMs: 1,
        deadlineMs: 2000,
      }),
      /参考素材云存储/,
    )
  }
  assert.equal(networkCalls, 0)
})

test('voice_clone refuses unhosted local path or data URI in prompt_simple fail-closed when uploadLocalAssets is false', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-clone-unhosted-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  isolateDshHome(t, dir)

  const samplePath = join(dir, 'sample.wav')
  writeFileSync(samplePath, VALID_WAV)
  const dataUri = `data:audio/wav;base64,${VALID_WAV.toString('base64')}`

  for (const unhostedSource of [samplePath, dataUri]) {
    const { calls, promise } = run({
      dest: join(dir, 'blocked.mp3'),
      uploadLocalAssets: false,
      model: 'indextts-2',
      operation: 'voice_clone',
      prompt: TEXT,
      audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl: unhostedSource },
    })
    await assert.rejects(promise, (error) => {
      assert.equal(error.code, 'omnimux-invalid-request')
      assert.equal(error.details?.field, 'prompt_simple')
      return true
    })
    assert.equal(calls.some((c) => c.method === 'POST'), false, 'unhosted prompt_simple must reject before POST /v1/tasks/autodl')
  }
})
