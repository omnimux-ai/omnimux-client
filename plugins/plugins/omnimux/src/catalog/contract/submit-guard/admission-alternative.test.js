import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { getRuntimeContractIndex } from '../../runtime-index.js'
import { executeOmnimuxVideo } from '../../../media/video.js'
import { GUARD_CODES, findReadySameFamilyModels, guardSubmit } from './index.js'

describe('submit-guard same-family alternative model suggestions', () => {
  it('preserves minimax-h3#end_frame error prefix and suggests ready same-family minimax-h3-video', () => {
    const rt = getRuntimeContractIndex()
    const rejection = guardSubmit(
      {
        model: 'minimax-h3',
        operation: 'end_frame',
        prompt: 'end here',
        references: [{ type: 'image', role: 'last_frame', pathOrUrl: 'https://example.com/end.png', mime: 'image/png', sizeBytes: 512 }],
      },
      {
        index: rt.index,
        snapshot: rt.snapshot,
        seam: 'videoGenerate',
        capability: 'video',
        outputType: 'video',
      },
    )

    assert.equal(rejection.ok, false)
    assert.equal(rejection.code, GUARD_CODES.IMPLEMENTATION_UNAVAILABLE)
    assert.match(rejection.message, /^operation minimax-h3#end_frame implementation is none, not ready/)
    assert.match(rejection.message, /available same-family model\(s\): .*minimax-h3-video/)
    assert.match(rejection.message, /omnimux_models_list/)
    assert.deepEqual(rejection.details?.suggestedModels, ['minimax-h3-video'])
  })

  it('preserves suggestedModels across executeOmnimuxVideo error enrichment', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-suggest-exec-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let runtimeCalls = 0
    await assert.rejects(
      () => executeOmnimuxVideo({
        prompt: 'end here',
        dest: join(dir, 'out.mp4'),
        model: 'minimax-h3',
        operation: 'end_frame',
        references: [{ role: 'last_frame', type: 'image', pathOrUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
        wait: false,
        env: { OMNIMUX_API_KEY: 'sk-test' },
        runtime: {
          async execute() {
            runtimeCalls += 1
            return { taskId: 'unexpected', outputs: [] }
          },
        },
      }),
      (error) => {
        assert.equal(error.code, 'omnimux-invalid-request')
        assert.equal(error.details?.guardCode, GUARD_CODES.IMPLEMENTATION_UNAVAILABLE)
        assert.match(error.message, /^operation minimax-h3#end_frame implementation is none, not ready/)
        assert.deepEqual(error.details?.suggestedModels, ['minimax-h3-video'])
        return true
      },
    )
    assert.equal(runtimeCalls, 0)
  })

  it('suggests minimax-h3-video when inferring an operation fails on retired minimax-h3', () => {
    const rt = getRuntimeContractIndex()
    const rejection = guardSubmit(
      {
        model: 'minimax-h3',
        prompt: 'talk',
      },
      {
        index: rt.index,
        snapshot: rt.snapshot,
        seam: 'videoGenerate',
        capability: 'video',
        outputType: 'video',
      },
    )

    assert.equal(rejection.ok, false)
    assert.equal(rejection.code, GUARD_CODES.OPERATION_REQUIRED)
    assert.match(rejection.message, /minimax-h3-video/)
    assert.deepEqual(rejection.details?.suggestedModels, ['minimax-h3-video'])
  })

  it('does not suggest video/stt models for seed-audio-1.0#text_to_speech (modality isolation)', () => {
    const rt = getRuntimeContractIndex()
    const rejection = guardSubmit(
      {
        model: 'seed-audio-1.0',
        operation: 'text_to_speech',
        prompt: 'hello world',
      },
      {
        index: rt.index,
        snapshot: rt.snapshot,
        seam: 'audioGenerate',
        capability: 'audio',
        outputType: 'audio',
      },
    )

    assert.equal(rejection.ok, false)
    assert.equal(rejection.code, GUARD_CODES.IMPLEMENTATION_UNAVAILABLE)
    assert.equal(rejection.message, 'operation seed-audio-1.0#text_to_speech implementation is none, not ready')
    assert.equal(rejection.details?.suggestedModels, undefined)
  })

  it('suggests usable gateway models when a video model is delisted in snapshot', () => {
    const rt = getRuntimeContractIndex()
    const rejection = guardSubmit(
      {
        model: 'seedance-2-0-fast',
        operation: 'text_to_video',
        prompt: 'sunset over ocean',
      },
      {
        index: rt.index,
        snapshot: rt.snapshot,
        seam: 'videoGenerate',
        capability: 'video',
        outputType: 'video',
      },
    )

    assert.equal(rejection.ok, false)
    assert.equal(rejection.code, GUARD_CODES.NOT_LISTED)
    assert.ok(Array.isArray(rejection.details?.suggestedModels))
    assert.ok(rejection.details.suggestedModels.includes('seedance-2-0'))
    assert.ok(rejection.details.suggestedModels.includes('seedance-2-5'))
    assert.equal(rejection.details.suggestedModels.includes('seed-audio-1.0'), false)
    assert.equal(rejection.details.suggestedModels.includes('seedance-2-0-fast'), false)
  })

  it('property: findReadySameFamilyModels never crosses family/modality or invents IDs', () => {
    const rt = getRuntimeContractIndex()
    const allModels = rt.index.all()
    const knownIds = new Set(allModels.map((m) => m.id))

    fc.assert(
      fc.property(
        fc.constantFrom(...allModels),
        fc.constantFrom(undefined, 'video', 'image', 'audio', 'text'),
        (model, outputType) => {
          const suggestions = findReadySameFamilyModels(rt.index, model, {
            outputType,
            profiles: rt.index.profiles,
            snapshot: rt.snapshot,
          })
          assert.ok(suggestions.length <= 5)
          assert.equal(new Set(suggestions).size, suggestions.length)
          for (const id of suggestions) {
            assert.notEqual(id, model.id)
            assert.ok(knownIds.has(id))
            const candidate = rt.index.get(id)
            assert.equal(
              String(candidate.family || '').trim().toLowerCase(),
              String(model.family || '').trim().toLowerCase(),
            )
            if (outputType) {
              assert.ok((candidate.operations ?? []).some((op) => op.listed && op.output?.type === outputType))
            }
          }
        },
      ),
      { numRuns: 60 },
    )
  })
})
