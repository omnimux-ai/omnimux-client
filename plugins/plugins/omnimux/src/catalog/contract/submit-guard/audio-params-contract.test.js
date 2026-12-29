import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBundledSnapshot } from '../../cloud/bundled.js'
import { getRuntimeContractIndex, resetRuntimeContractIndexCache } from '../../runtime-index.js'
import { modelParameterSchema } from '../../gateway-parameters.js'
import { GUARD_CODES, assertGuardSubmit, guardSubmit } from './index.js'

const SAMPLE = 'https://cdn.example.test/sample.wav'
const PROMPT = '你好，这是情绪强度参数测试。'

test('indextts-2 voice_clone validates and emits emo_* without leaking onto text_to_speech', () => {
  resetRuntimeContractIndexCache()
  try {
    const { snapshot } = readBundledSnapshot()
    const { index } = getRuntimeContractIndex({ snapshot })
    const model = index.get('indextts-2')
    assert.ok(model, 'indextts-2 must exist in runtime index')

    const cloneOp = model.operations.find((op) => op.id === 'voice_clone')
    assert.ok(cloneOp, 'voice_clone op must exist')
    assert.deepEqual(Object.keys(cloneOp.parameters ?? {}).sort(), ['emo_angry', 'emo_happy', 'emo_sad'])
    assert.equal('defaultValue' in cloneOp.parameters.emo_happy, false)

    const ttsOp = model.operations.find((op) => op.id === 'text_to_speech')
    if (ttsOp) {
      assert.equal('emo_happy' in (ttsOp.parameters ?? {}), false)
      assert.equal('emo_sad' in (ttsOp.parameters ?? {}), false)
      assert.equal('emo_angry' in (ttsOp.parameters ?? {}), false)
    }

    const baseReq = {
      model: 'indextts-2',
      operation: 'voice_clone',
      prompt: PROMPT,
      audioTrack: { type: 'audio', role: 'audio_track', pathOrUrl: SAMPLE },
    }

    // Unset emotion fields stay omitted (never coerced to 0).
    const plain = assertGuardSubmit(baseReq, {
      index, snapshot, seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
    })
    assert.equal('emo_happy' in plain.vendorPayload, false)
    assert.equal('emo_sad' in plain.vendorPayload, false)
    assert.equal('emo_angry' in plain.vendorPayload, false)

    // Empty string must not coerce to 0.
    const emptyStr = assertGuardSubmit({ ...baseReq, emo_happy: '' }, {
      index, snapshot, seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
    })
    assert.equal('emo_happy' in emptyStr.vendorPayload, false)

    // snake_case & camelCase pass through when in [0, 1].
    const withEmo = assertGuardSubmit({
      ...baseReq,
      emo_happy: 0.7,
      emoSad: 0.2,
      emo_angry: 0,
    }, {
      index, snapshot, seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
    })
    assert.equal(withEmo.vendorPayload.emo_happy, 0.7)
    assert.equal(withEmo.vendorPayload.emo_sad, 0.2)
    assert.equal(withEmo.vendorPayload.emo_angry, 0)

    // Out-of-range and NaN rejected fail-closed.
    for (const bad of [{ emo_happy: 1.2 }, { emo_sad: -0.1 }, { emo_angry: Number.NaN }]) {
      const res = guardSubmit({ ...baseReq, ...bad }, {
        index, snapshot, seam: 'audioGenerate', capability: 'audio', outputType: 'audio', requireListed: false,
      })
      assert.equal(res.ok, false)
      assert.equal(res.code, GUARD_CODES.PARAMETER_UNSUPPORTED)
    }
  } finally {
    resetRuntimeContractIndexCache()
  }
})

test('modelParameterSchema projects speed, format, instrumental, and emo_* without synthetic defaults', () => {
  const schema = modelParameterSchema(
    [
      {
        parameters: {
          speed: { type: 'number', range: { min: 0.5, max: 2.0 }, defaultValue: 1.0 },
          format: { options: [{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }], defaultValue: 'mp3' },
          instrumental: { supported: true, defaultValue: false },
          emo_happy: { type: 'number', range: { min: 0, max: 1, step: 0.1 } },
        },
      },
    ],
    {},
  )
  assert.deepEqual(schema.speed, { type: 'number', range: { min: 0.5, max: 2.0 }, defaultValue: 1.0 })
  assert.deepEqual(schema.format, { options: [{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }], defaultValue: 'mp3' })
  assert.deepEqual(schema.instrumental, { supported: true, defaultValue: false })
  assert.deepEqual(schema.emo_happy, { type: 'number', range: { min: 0, max: 1, step: 0.1 } })
  assert.equal('defaultValue' in schema.emo_happy, false)
})
