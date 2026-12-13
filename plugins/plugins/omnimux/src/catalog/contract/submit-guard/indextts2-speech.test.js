import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { readBundledSnapshot } from '../../cloud/bundled.js'
import { setCurrentSnapshotResolver } from '../../cloud/current.js'
import { getRuntimeContractIndex, resetRuntimeContractIndexCache } from '../../runtime-index.js'
import { executeOmnimuxMedia } from '../../../media/execute.js'
import { clearGatewayUploadCache } from '../../../media/gateway-upload.js'
import { mapOmnimuxInput } from '../../../media/vendors/omnimux.js'
import { prepareReferencePayload } from '../../../reference-storage/prepare.js'
import { GUARD_CODES, guardSubmit } from './index.js'

const WAV_HEADER = (() => {
  const buf = Buffer.alloc(44)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(0, 40)
  return buf
})()

function buildIndextts2LiveShapeSnapshot() {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  const row = {
    id: 'indextts-2',
    displayName: 'IndexTTS 2',
    enableGroups: ['auto', 'default'],
    defaultGroup: 'default',
    groupOrder: ['auto', 'default'],
    supportedEndpointTypes: ['openai'],
    billing: { mode: 'per_task', modelPrice: 0.01, modelRatio: 0, quotaType: 1 },
    contractPresent: true,
    contract: {
      model_id: 'indextts-2',
      schemaVersion: '2.0',
      contractVersion: 'live-shape-indextts2',
      execution_status: 'live',
      family: 'audio',
      operation_ids: ['text_to_speech', 'voice_clone', 'emotion_control'],
      endpoints: [{ name: 'audio_speech', method: 'POST', path: '/v1/audio/speech' }],
      operations: [
        {
          id: 'text_to_speech',
          executable: true,
          inputs: [
            { slot: 'prompt', type: 'text', required: true },
            {
              slot: 'reference_audio',
              type: 'audio',
              required: true,
              min: 1,
              max: 2,
              allowedMimes: ['wav', 'mp3'],
            },
          ],
          parameters: [],
          output: { type: 'audio', formats: ['wav'] },
        },
        {
          id: 'voice_clone',
          executable: true,
          inputs: [
            { slot: 'prompt', type: 'text', required: true },
            {
              slot: 'reference_audio',
              type: 'audio',
              required: true,
              min: 1,
              max: 2,
              allowedMimes: ['wav', 'mp3'],
            },
          ],
          parameters: [],
          output: { type: 'audio', formats: ['wav'] },
        },
      ],
    },
  }
  const idx = snapshot.models.findIndex((entry) => entry.id === row.id)
  if (idx >= 0) snapshot.models[idx] = row
  else snapshot.models.push(row)
  return snapshot
}

describe('indextts-2 text_to_speech reference_audio alignment', () => {
  it('property over public URLs emits reference_audio and rejects missing reference_audio', () => {
    const snapshot = buildIndextts2LiveShapeSnapshot()
    resetRuntimeContractIndexCache()
    const { index } = getRuntimeContractIndex({ snapshot })
    try {
      fc.assert(
        fc.property(
          fc.constantFrom('http', 'https'),
          fc.constantFrom('wav', 'mp3'),
          fc.string({ minLength: 1, maxLength: 60 }).filter((s) => s.trim().length > 0),
          fc.integer({ min: 1, max: 9999 }),
          (scheme, ext, prompt, suffix) => {
            const audioUrl = `${scheme}://cdn.example.test/voice-${suffix}.${ext}`
            const plan = guardSubmit(
              {
                model: 'indextts-2',
                group: 'default',
                operation: 'text_to_speech',
                prompt,
                audio: audioUrl,
              },
              { index, snapshot, seam: 'audioGenerate', outputType: 'audio' },
            )
            assert.equal(plan.ok, true, plan.message)
            assert.equal(plan.vendorPayload.input, prompt)
            assert.equal(plan.vendorPayload.reference_audio, audioUrl)
            assert.equal('references' in plan.vendorPayload, false)

            const missing = guardSubmit(
              {
                model: 'indextts-2',
                group: 'default',
                operation: 'text_to_speech',
                prompt,
              },
              { index, snapshot, seam: 'audioGenerate', outputType: 'audio' },
            )
            assert.equal(missing.ok, false)
            assert.equal(missing.code, GUARD_CODES.MIN_UNSATISFIED)
          },
        ),
        { numRuns: 25 },
      )
    } finally {
      resetRuntimeContractIndexCache()
    }
  })

  it('executeOmnimuxMedia sends reference_audio on POST /v1/audio/speech for public URL, uploads local WAV, and fails closed when unhosted', async () => {
    const snapshot = buildIndextts2LiveShapeSnapshot()
    const home = mkdtempSync(join(tmpdir(), 'indextts2-speech-'))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    clearGatewayUploadCache()
    setCurrentSnapshotResolver(() => ({ snapshot }))
    resetRuntimeContractIndexCache()

    try {
      const urlCalls = []
      const publicAudioUrl = 'https://cdn.example.test/sample.wav'
      const publicResult = await executeOmnimuxMedia('audio', {
        model: 'indextts-2',
        group: 'default',
        operation: 'text_to_speech',
        prompt: '你好，这是一次语音合成测试。',
        audio: publicAudioUrl,
        dest: join(home, 'out-url.wav'),
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async (url, init) => {
          const target = String(url)
          if (target === publicAudioUrl) {
            return new Response(WAV_HEADER, { status: 200, headers: { 'content-type': 'audio/wav' } })
          }
          urlCalls.push({ url: target, method: init?.method, body: JSON.parse(init.body) })
          return new Response(WAV_HEADER, { status: 200, headers: { 'content-type': 'audio/wav' } })
        },
      })
      assert.equal(publicResult.mode, 'live')
      assert.equal(urlCalls.length, 1)
      assert.equal(urlCalls[0].url, 'https://api.omnimux.ai/v1/audio/speech')
      assert.deepEqual(urlCalls[0].body, {
        input: '你好，这是一次语音合成测试。',
        reference_audio: publicAudioUrl,
        model: 'indextts-2',
      })

      const localWav = join(home, 'local-ref.wav')
      writeFileSync(localWav, WAV_HEADER)
      const localCalls = []
      const hostedUrl = 'https://hosted.example.test/indextts2-ref.wav'
      await executeOmnimuxMedia('audio', {
        model: 'indextts-2',
        group: 'default',
        operation: 'text_to_speech',
        prompt: '上传本地音频测试',
        audio: localWav,
        dest: join(home, 'out-local.wav'),
        env: { OMNIMUX_API_KEY: 'sk-test' },
        fetcher: async (url, init) => {
          const target = String(url)
          localCalls.push({ url: target, method: init?.method, body: init?.body })
          if (target.endsWith('/v1/files/upload/presign')) {
            return new Response(JSON.stringify({
              data: {
                upload_url: 'https://upload.example.test/put-ref',
                file_id: 'file_indextts2_1',
              },
            }), { headers: { 'content-type': 'application/json' } })
          }
          if (target === 'https://upload.example.test/put-ref') {
            return new Response('', { status: 200 })
          }
          if (target.endsWith('/v1/files/upload/confirm')) {
            return new Response(JSON.stringify({
              data: {
                file_url: hostedUrl,
              },
            }), { headers: { 'content-type': 'application/json' } })
          }
          return new Response(WAV_HEADER, { status: 200, headers: { 'content-type': 'audio/wav' } })
        },
      })
      const speechCall = localCalls.find((c) => c.url === 'https://api.omnimux.ai/v1/audio/speech')
      assert.ok(speechCall, 'local WAV must upload before POST /v1/audio/speech')
      const speechBody = JSON.parse(speechCall.body)
      assert.equal(speechBody.reference_audio, hostedUrl)
      assert.equal('references' in speechBody, false)

      let unhostedCalled = false
      await assert.rejects(
        () => executeOmnimuxMedia('audio', {
          model: 'indextts-2',
          group: 'default',
          operation: 'text_to_speech',
          prompt: '未托管拦截测试',
          audio: localWav,
          uploadLocalAssets: false,
          dest: join(home, 'out-fail.wav'),
          env: { OMNIMUX_API_KEY: 'sk-test' },
          fetcher: async () => {
            unhostedCalled = true
            return new Response(WAV_HEADER, { status: 200, headers: { 'content-type': 'audio/wav' } })
          },
        }),
        /reference_audio to be a hosted HTTP\(S\) URL or data URI/,
      )
      assert.equal(unhostedCalled, false)
    } finally {
      clearGatewayUploadCache()
      setCurrentSnapshotResolver(null)
      resetRuntimeContractIndexCache()
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keeps sibling legacy references shape, handles mapOmnimuxInput fallback, retains voice_clone, and hosts reference_audio in prepareReferencePayload', async () => {
    const fallbackIndextts = mapOmnimuxInput('audio', {
      model: 'indextts-2',
      operation: 'text_to_speech',
      prompt: 'hi',
      audio: 'https://cdn.example.test/a.wav',
    })
    assert.deepEqual(fallbackIndextts, {
      input: 'hi',
      reference_audio: 'https://cdn.example.test/a.wav',
    })

    const fallbackOther = mapOmnimuxInput('audio', {
      model: 'other-tts',
      operation: 'text_to_speech',
      prompt: 'hi',
      audio: 'https://cdn.example.test/a.wav',
    })
    assert.deepEqual(fallbackOther, {
      input: 'hi',
      references: [{ audio_url: 'https://cdn.example.test/a.wav' }],
      audio_url: 'https://cdn.example.test/a.wav',
    })

    const legacySnapshot = buildIndextts2LiveShapeSnapshot()
    const legacyRow = legacySnapshot.models.find((entry) => entry.id === 'indextts-2')
    const clonedRow = structuredClone(legacyRow)
    clonedRow.id = 'legacy-tts'
    clonedRow.contract.model_id = 'legacy-tts'
    clonedRow.contract.operations[0].inputs = [
      { slot: 'prompt', type: 'text', required: true },
      { slot: 'audio_track', type: 'audio', role: 'reference', required: false, min: 0, max: 1, allowedMimes: ['wav', 'mp3'] },
    ]
    legacySnapshot.models.push(clonedRow)
    resetRuntimeContractIndexCache()
    try {
      const { index } = getRuntimeContractIndex({ snapshot: legacySnapshot })
      const legacyPlan = guardSubmit(
        {
          model: 'legacy-tts',
          group: 'default',
          operation: 'text_to_speech',
          prompt: 'legacy tts test',
          audio: 'https://cdn.example.test/legacy.wav',
        },
        { index, snapshot: legacySnapshot, seam: 'audioGenerate', outputType: 'audio' },
      )
      assert.equal(legacyPlan.ok, true, legacyPlan.message)
      assert.deepEqual(legacyPlan.vendorPayload, {
        input: 'legacy tts test',
        references: [{ audio_url: 'https://cdn.example.test/legacy.wav' }],
      })
    } finally {
      resetRuntimeContractIndexCache()
    }

    const home = mkdtempSync(join(tmpdir(), 'indextts2-prep-'))
    try {
      const localWav = join(home, 'prep.wav')
      writeFileSync(localWav, WAV_HEADER)
      const uploadCalls = []
      const prepared = await prepareReferencePayload(
        { input: 'hi', reference_audio: localWav },
        {
          config: {
            enabled: true,
            endpoint: 'https://storage.example.test',
            bucket: 'reference-media',
            region: 'auto',
            publicBaseUrl: 'https://media.example.test',
            credentialId: '0123456789abcdef0123456789abcdef',
          },
          credentials: {
            async resolve(ref) {
              return { value: ref.endsWith('_SECRET') ? 'synthetic-secret' : 'synthetic-access' }
            },
          },
          upload: async (source) => {
            uploadCalls.push(source)
            return 'https://media.example.test/uploaded-prep.wav'
          },
        },
      )
      assert.deepEqual(uploadCalls, [localWav])
      assert.equal(prepared.reference_audio, 'https://media.example.test/uploaded-prep.wav')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
