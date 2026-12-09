import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { GUARD_CODES, guardSubmit } from '../catalog/contract/submit-guard/index.js'
import { executeOmnimuxSpeechToText, speechToTextMembershipOptions, transcribeSpeechToTextRequest } from './stt.js'

const AUDIO_BYTES = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00])
const M4A_BYTES = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])
const SRT = '1\r\n00:00:00,000 --> 00:00:01,500\r\n你好世界\r\n\r\n'
// 2026-10-21 网关对账 #3516：whisper-1 翻 canonical 并成为唯一在架 speech_to_text 模型，
// 也是媒体配置里的默认 STT 型号（doubao-asr-bigmodel / seedasr-auc 仅登记不上架）。
const model = 'whisper-1'
// 仅登记不上架的历史 URL-first 型号，wire primitive 覆盖仍按契约保留。
const DELISTED_URL_FIRST_MODEL = 'doubao-asr-bigmodel'
const dataAudio = `data:audio/mpeg;base64,${AUDIO_BYTES.toString('base64')}`
const request = { audio: dataAudio, model, env: { OMNIMUX_API_KEY: 'sk-stt-fixture' } }

function tempAudio(t) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-stt-'))
  const file = join(dir, 'TK 口播女.mp3')
  writeFileSync(file, AUDIO_BYTES)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return file
}

function sttFetcher(captured, body = { text: '你好世界' }, status = 200, contentType) {
  return async (url, init) => {
    captured.url = String(url)
    captured.init = init
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status, headers: { 'content-type': contentType ?? (typeof body === 'string' ? 'text/plain' : 'application/json') },
    })
  }
}

function transcribeFixture(input) {
  const env = input.env ?? {}
  return transcribeSpeechToTextRequest({
    ...input,
    route: {
      baseUrl: env.OMNIMUX_BASE_URL ?? 'https://api.omnimux.ai/v1',
      modelId: input.model ?? env.OMNIMUX_STT_MODEL ?? 'whisper-1',
    },
    apiKey: input.apiKey ?? env.OMNIMUX_API_KEY,
    signal: input.signal,
  })
}

test('STT requires audio and rejects the delisted ASR id before HTTP despite bypassSubmitGuard', async (t) => {
  await assert.rejects(() => executeOmnimuxSpeechToText({}), { code: 'omnimux-invalid-request' })
  let calls = 0
  // #3516：whisper-1 已上架；用仅登记不上架的 doubao-asr-bigmodel 保持「listing 依赖路径先拒」覆盖。
  await assert.rejects(() => executeOmnimuxSpeechToText({
    audio: tempAudio(t), model: DELISTED_URL_FIRST_MODEL, operation: 'speech_to_text', bypassSubmitGuard: true,
    env: {}, fetcher: async () => { calls++ },
  }), { code: 'omnimux-invalid-request' })
  assert.equal(calls, 0)
})

test('STT posts exact audio bytes and defaults to JSON after real model admission', async (t) => {
  const captured = {}
  const result = await executeOmnimuxSpeechToText({ ...request, audio: tempAudio(t), fetcher: sttFetcher(captured) })
  assert.equal(captured.url, 'https://api.omnimux.ai/v1/audio/transcriptions')
  assert.equal(captured.init.method, 'POST')
  assert.equal(captured.init.headers.authorization, 'Bearer sk-stt-fixture')
  assert.ok(captured.init.body instanceof FormData)
  const form = captured.init.body
  assert.equal(form.get('model'), 'whisper-1')
  assert.equal(form.get('response_format'), 'json')
  assert.deepEqual([...form.keys()].sort(), ['file', 'model', 'response_format'])
  const upload = form.get('file')
  assert.equal(upload.name, 'TK 口播女.mp3')
  assert.equal(upload.type, 'audio/mpeg')
  assert.deepEqual(Buffer.from(await upload.arrayBuffer()), AUDIO_BYTES)
  assert.deepEqual(result, { mode: 'live', model: 'whisper-1', text: '你好世界' })
})

test(`STT ${model} passes SRT through the guard and preserves raw subtitle bytes`, async () => {
  const captured = {}
  const result = await executeOmnimuxSpeechToText({
    ...request, model, response_format: 'srt', language: 'zh', fetcher: sttFetcher(captured, SRT),
  })
  assert.equal(captured.init.body.get('model'), 'whisper-1')
  assert.equal(captured.init.body.get('language'), 'zh')
  assert.equal(captured.init.body.get('response_format'), 'srt')
  assert.equal(captured.init.body.has('url'), false)
  assert.equal(captured.init.body.has('audio_url'), false)
  assert.deepEqual(result, { mode: 'live', model: 'whisper-1', text: SRT })
})

for (const [response_format, body, text] of [
  ['json', { text: 'JSON text' }, 'JSON text'],
  ['verbose_json', { text: 'verbose', segments: [] }, 'verbose'],
  ['text', 'raw transcript\n', 'raw transcript\n'],
  ['text', '42', '42'],
  ['text', 'null', 'null'],
  ['srt', { data: { text: SRT.trim() } }, SRT.trim()],
  ['vtt', 'WEBVTT\n\n00:00.000 --> 00:01.500\n你好\n', 'WEBVTT\n\n00:00.000 --> 00:01.500\n你好\n'],
]) {
  test(`STT extracts ${response_format} using a single-use native Response`, async () => {
    const captured = {}
    const result = await executeOmnimuxSpeechToText({ ...request, response_format, fetcher: sttFetcher(captured, body) })
    assert.equal(captured.init.body.get('response_format'), response_format)
    assert.equal(result.text, text)
  })
}

test('STT accepts plain text even when JSON was requested', async () => {
  const result = await executeOmnimuxSpeechToText({ ...request, fetcher: sttFetcher({}, 'raw transcript') })
  assert.equal(result.text, 'raw transcript')
})

test('STT respects explicit model and environment routing without changing the default', async () => {
  const captured = {}
  await executeOmnimuxSpeechToText({
    audio: dataAudio, env: { OMNIMUX_STT_MODEL: model, OMNIMUX_API_KEY: 'sk-fixture', OMNIMUX_BASE_URL: 'https://fixture.example/v1' },
    fetcher: sttFetcher(captured),
  })
  assert.equal(captured.url, 'https://fixture.example/v1/audio/transcriptions')
  assert.equal(captured.init.body.get('model'), 'whisper-1')
})

test('STT rejects invalid formats before credentials, audio loading or HTTP', async () => {
  let calls = 0
  for (const response_format of ['xml', ' SRT ', {}, 42]) {
    await assert.rejects(() => executeOmnimuxSpeechToText({
      model, audio: '/nonexistent/not-read.mp3', response_format, env: {},
      store: { resolve: async () => { calls++ } }, fetcher: async () => { calls++ },
    }), { code: 'omnimux-invalid-request' })
  }
  assert.equal(calls, 0)
})

test('STT URL-first wire primitive forwards public URL fields without downloading audio', async () => {
  // #3516：whisper-1（已上架）走 multipart 文件上传；URL-first 是历史型号的 wire primitive
  // 行为，仍由契约保留，故直接验证 transcribeSpeechToTextRequest 而不过 SubmitGuard。
  const captured = {}
  const signal = new AbortController().signal
  const audio = 'https://cdn.example.com/voice/note.m4a?signature=abc'
  let calls = 0
  const result = await transcribeFixture({
    audio: ` ${audio} `, model: DELISTED_URL_FIRST_MODEL, signal, response_format: 'srt',
    fetcher: async (url, init) => {
      calls++
      assert.equal(init.method, 'POST')
      assert.equal(init.signal, signal)
      return sttFetcher(captured, SRT)(url, init)
    },
  })
  assert.equal(calls, 1)
  assert.equal(captured.init.body.get('url'), audio)
  assert.equal(captured.init.body.get('audio_url'), audio)
  assert.equal(captured.init.body.get('model'), DELISTED_URL_FIRST_MODEL)
  assert.equal(captured.init.body.has('file'), false)
  assert.deepEqual(result, { mode: 'live', model: DELISTED_URL_FIRST_MODEL, text: SRT })
})

test('STT whisper-1 uploads public URL audio and still forwards the URL fields', async () => {
  const captured = {}
  const audio = 'https://cdn.example.com/voice/note.m4a?signature=abc'
  let calls = 0
  const result = await executeOmnimuxSpeechToText({
    ...request, audio, response_format: 'srt',
    fetcher: async (url, init) => {
      calls++
      if (init.method !== 'POST') return new Response(M4A_BYTES, { headers: { 'content-type': 'audio/m4a' } })
      return sttFetcher(captured, SRT)(url, init)
    },
  })
  assert.equal(calls, 2)
  assert.equal(captured.init.body.get('url'), audio)
  assert.equal(captured.init.body.get('audio_url'), audio)
  assert.equal(captured.init.body.get('model'), 'whisper-1')
  assert.equal(captured.init.body.get('file').type, 'audio/m4a')
  assert.deepEqual(result, { mode: 'live', model: 'whisper-1', text: SRT })
})

test('seedasr-auc stays an independent canonical model; the delisted id is not routable but its URL-first wire contract survives', async () => {
  // #1789: the id is its own contract model (not an alias of doubao-asr-bigmodel).
  const admission = guardSubmit(
    { model: 'seedasr-auc', operation: 'speech_to_text', audio: dataAudio, response_format: 'json', seam: 'speechToText', capability: 'stt' },
    { seam: 'speechToText', capability: 'stt', outputType: 'text' },
  )
  // #3516: 上游渠道停用 → 仅登记不上架，listing 依赖路径必须 fail-closed。
  assert.equal(admission.ok, false, JSON.stringify(admission))
  assert.equal(admission.code, GUARD_CODES.IMPLEMENTATION_UNAVAILABLE)
  assert.equal(admission.details?.modelId, 'seedasr-auc')
  // 非归一：两个 ASR id 仍是独立契约（未被折叠成别名）。
  assert.notEqual(admission.details?.modelId, 'doubao-asr-bigmodel')

  // URL-first 是历史型号的 wire primitive 行为，契约保留：直接验证 transport 层。
  const captured = {}
  const audio = 'https://cdn.example.com/voice/note.m4a'
  let calls = 0
  const result = await transcribeFixture({
    ...request, model: 'seedasr-auc', audio, response_format: 'srt',
    fetcher: async (url, init) => {
      calls++
      assert.equal(init.method, 'POST')
      return sttFetcher(captured, SRT)(url, init)
    },
  })
  assert.equal(calls, 1)
  assert.equal(captured.init.body.get('url'), audio)
  assert.equal(captured.init.body.get('audio_url'), audio)
  // URL-first means the canonical id travels on the wire unchanged, with no local download.
  assert.equal(captured.init.body.get('model'), 'seedasr-auc')
  assert.equal(captured.init.body.has('file'), false)
  assert.deepEqual(result, { mode: 'live', model: 'seedasr-auc', text: SRT })
})

test('Whisper wire requests retain multipart bytes and forward public URL fields', async () => {
  const captured = {}
  const audio = 'https://cdn.example.com/voice/note.m4a'
  const urls = []
  const result = await transcribeFixture({
    ...request, model: 'whisper-1', audio,
    fetcher: async (url, init) => {
      urls.push(String(url))
      if (init.method === 'POST') return sttFetcher(captured)(url, init)
      assert.equal(init.headers.authorization, undefined)
      return new Response(M4A_BYTES, { headers: { 'content-type': 'audio/m4a' } })
    },
  })
  assert.deepEqual(urls, [audio, 'https://api.omnimux.ai/v1/audio/transcriptions'])
  assert.equal(captured.init.body.get('file').name, 'note.m4a')
  assert.equal(captured.init.body.get('file').type, 'audio/m4a')
  assert.equal(captured.init.body.get('url'), audio)
  assert.equal(captured.init.body.get('audio_url'), audio)
  assert.equal(result.model, 'whisper-1')
})

test('admitted wire primitive keeps explicit token and legacy Whisper compatibility', async () => {
  const captured = {}
  const result = await transcribeFixture({ audio: dataAudio, apiKey: 'pat-stt-token', fetcher: sttFetcher(captured) })
  assert.equal(captured.init.headers.authorization, 'Bearer pat-stt-token')
  assert.equal(captured.init.body.get('response_format'), 'json')
  assert.equal(result.model, 'whisper-1')
})

for (const [status, body, code] of [
  [429, { error: { message: 'insufficient quota' } }, 'quota-exceeded'],
  [500, { error: { message: 'boom' } }, 'omnimux-request-failed'],
  [500, 'server unavailable', 'omnimux-request-failed'],
  [200, { data: {} }, 'omnimux-invalid-response'],
  [200, '', 'omnimux-invalid-response'],
  [200, ' \r\n ', 'omnimux-invalid-response'],
]) {
  test(`STT rejects ${status} ${JSON.stringify(body)} without fabricated text`, async () => {
    await assert.rejects(() => executeOmnimuxSpeechToText({
      ...request, response_format: 'srt', fetcher: sttFetcher({}, body, status),
    }), { code })
  })
}

// #3763: the transcription waiver is a manifest declaration, not a hardcoded opt-out.
// The anonymous bundled snapshot publishes no transcription model at all, so this is
// the difference between "the shipped default works" and "every transcription is
// refused as delisted".
const EMPTY_GATEWAY_SNAPSHOT = { source: 'test-fixture', models: [] }

test('the transcription waiver comes from the manifest and leaves undeclared models closed', () => {
  // Declared in auto-serving-manifest.json (reason + review date) → only this gate is relaxed.
  assert.deepEqual(speechToTextMembershipOptions('whisper-1'), { gatewayMembership: false })
  // Registered but undeclared → the membership gate stays closed.
  assert.deepEqual(speechToTextMembershipOptions('seedasr-auc'), {})
  assert.deepEqual(speechToTextMembershipOptions('doubao-asr-bigmodel'), {})
})

test('the declared waiver is exactly what admits the shipped transcription default', () => {
  const submitRequest = {
    model,
    operation: 'speech_to_text',
    audio: dataAudio,
    response_format: 'json',
    seam: 'speechToText',
    capability: 'stt',
  }

  // Without the declaration the identical request is refused as delisted.
  const refused = guardSubmit(submitRequest, { snapshot: EMPTY_GATEWAY_SNAPSHOT })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, GUARD_CODES.NOT_LISTED)
  assert.equal(refused.details.reason, 'gateway-delisted')

  // With the declaration read from the manifest the same request is admitted; the
  // operation's own listed admission still had to pass on its own merits.
  const admitted = guardSubmit(
    submitRequest,
    Object.assign({ snapshot: EMPTY_GATEWAY_SNAPSHOT }, speechToTextMembershipOptions(model)),
  )
  assert.equal(admitted.ok, true, JSON.stringify(admitted))
  assert.equal(admitted.modelId, model)
  assert.equal(admitted.operationId, 'speech_to_text')
})

test('STT verbose_json preserves sanitized language, duration, segments, and words while other formats keep slim output', async () => {
  const verboseBody = {
    text: 'Hello OmniMux',
    language: 'en',
    duration: 2.4,
    words: [
      { word: 'Hello', start: 0.1, end: 0.6 },
      { word: 'bad-negative', start: -1, end: 0.5 },
      { word: 'OmniMux', start: 0.7, end: 1.4 },
    ],
    segments: [
      {
        id: 0,
        start: 0.1,
        end: 1.4,
        text: ' Hello OmniMux ',
        words: [
          { word: 'Hello', start: 0.1, end: 0.6 },
          { word: 'OmniMux', start: 0.7, end: 1.4 },
        ],
      },
      { id: 1, start: 2.0, end: 1.0, text: 'inverted times ignored' },
    ],
  }
  const verbose = await executeOmnimuxSpeechToText({
    ...request,
    response_format: 'verbose_json',
    fetcher: sttFetcher({}, verboseBody),
  })
  assert.deepEqual(verbose, {
    mode: 'live',
    model: 'whisper-1',
    text: 'Hello OmniMux',
    language: 'en',
    duration: 2.4,
    words: [
      { word: 'Hello', start: 0.1, end: 0.6 },
      { word: 'OmniMux', start: 0.7, end: 1.4 },
    ],
    segments: [
      {
        id: 0,
        start: 0.1,
        end: 1.4,
        text: 'Hello OmniMux',
        words: [
          { word: 'Hello', start: 0.1, end: 0.6 },
          { word: 'OmniMux', start: 0.7, end: 1.4 },
        ],
      },
    ],
  })

  const slimJson = await executeOmnimuxSpeechToText({
    ...request,
    response_format: 'json',
    fetcher: sttFetcher({}, verboseBody),
  })
  assert.deepEqual(slimJson, { mode: 'live', model: 'whisper-1', text: 'Hello OmniMux' })

  const wrappedVerbose = await executeOmnimuxSpeechToText({
    ...request,
    response_format: 'verbose_json',
    fetcher: sttFetcher({}, { data: verboseBody }),
  })
  assert.deepEqual(wrappedVerbose, verbose)
})

test('#584 property: a multipart STT request asks for word and segment timing exactly when its output is verbose JSON', async () => {
  for (const response_format of ['verbose_json', 'json', 'text', 'srt', 'vtt', undefined]) {
    for (const language of [undefined, 'en', 'zh']) {
      for (const audio of [dataAudio, `data:audio/m4a;base64,${M4A_BYTES.toString('base64')}`]) {
        const captured = {}
        const envelope = [undefined, 'json', 'verbose_json'].includes(response_format)
        const payload = envelope ? { text: 'word timed', words: [], segments: [] } : 'plain'
        await executeOmnimuxSpeechToText({
          ...request,
          audio,
          response_format,
          language,
          fetcher: sttFetcher(captured, payload),
        })
        assert.deepEqual(
          captured.init.body.getAll('timestamp_granularities[]'),
          response_format === 'verbose_json' ? ['word', 'segment'] : [],
          `${response_format} ${language} ${audio.split(';')[0]}`,
        )
      }
    }
  }
})

test('bigasr-auc Gateway Contract v2 resolves source role, full audio MIME table, URL-first submission, and enforces known limits', async () => {
  const bigAsrSnapshot = {
    source: 'pricing',
    generatedAt: '2026-12-09T00:00:00.000Z',
    usableGroups: { default: 'default' },
    models: [
      {
        id: 'bigasr-auc',
        displayName: 'bigasr-auc',
        enableGroups: ['default'],
        defaultGroup: 'default',
        groupOrder: ['default'],
        supportedEndpointTypes: ['openai'],
        billing: { mode: 'per_task', modelPrice: 0.01, modelRatio: 0, quotaType: 1 },
        contractPresent: true,
        contract: {
          model_id: 'bigasr-auc',
          schemaVersion: '2.0',
          contractVersion: 'fixture-bigasr',
          execution_status: 'live',
          family: 'audio',
          operation_ids: ['speech_to_text'],
          operations: [
            {
              id: 'speech_to_text',
              executable: true,
              inputs: [
                {
                  slot: 'audio',
                  type: 'audio',
                  required: true,
                  allowedMimes: ['opus', 'wav', 'mp3', 'spx', 'ogg', 'amr', 'aac', 'm4a'],
                  maxSizeMb: 512,
                  maxDurationSec: 18000,
                },
              ],
              parameters: [],
              output: { type: 'text', formats: ['text'] },
            },
          ],
        },
      },
    ],
  }

  const audioUrl = 'https://cdn.example.com/voice/meeting-record.opus'
  const captured = {}
  let fetchCalls = 0
  const result = await executeOmnimuxSpeechToText({
    model: 'bigasr-auc',
    audio: audioUrl,
    env: { OMNIMUX_API_KEY: 'sk-stt-fixture' },
    snapshot: bigAsrSnapshot,
    fetcher: async (url, init) => {
      fetchCalls++
      return sttFetcher(captured, { text: '会议纪要完成' })(url, init)
    },
  })
  assert.equal(fetchCalls, 1)
  assert.equal(captured.init.body.get('model'), 'bigasr-auc')
  assert.equal(captured.init.body.get('url'), audioUrl)
  assert.equal(captured.init.body.get('audio_url'), audioUrl)
  assert.equal(captured.init.body.has('file'), false)
  assert.deepEqual(result, { mode: 'live', model: 'bigasr-auc', text: '会议纪要完成' })
})
