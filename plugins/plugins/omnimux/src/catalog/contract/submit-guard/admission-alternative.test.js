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

  it('filters same-family suggestions by submitted media assets and exact op, and admits vision_chat alias on gateway-only models', () => {
    const base = getRuntimeContractIndex().snapshot
    const makeGemini = (id, inputTypes) => ({
      id,
      displayName: id,
      enableGroups: ['default'],
      defaultGroup: 'default',
      groupOrder: ['default'],
      supportedEndpointTypes: ['openai'],
      billing: { mode: 'tiered_expr', modelPrice: 0, modelRatio: 1, quotaType: 0, expr: 'tier("base", p + c)' },
      contract: {
        model_id: id,
        schemaVersion: '2.0',
        contractVersion: 'v2-suggest-test',
        execution_status: 'live',
        family: 'llm',
        status: 'documented',
        operation_ids: ['chat'],
        operations: [{
          id: 'chat',
          executable: true,
          inputs: [
            { slot: 'prompt', type: 'text', required: true },
            ...inputTypes.map((type) => ({ slot: type, type, required: false })),
          ],
          output: { type: 'text' },
        }],
      },
    })
    const liveSnapshot = {
      ...base,
      models: [
        ...base.models.filter((row) => row.id !== 'gemini-3.8-flash'),
        makeGemini('gemini-4-av', ['image', 'video', 'audio']),
        makeGemini('gemini-4-vis-only', ['image', 'video']),
        makeGemini('gemini-4-text-only', []),
      ],
    }
    const rt = getRuntimeContractIndex({ snapshot: liveSnapshot })

    // Gateway-only multimodal model accepts legacy operation: 'vision_chat' with video input.
    const admitted = guardSubmit(
      {
        model: 'gemini-4-av',
        operation: 'vision_chat',
        prompt: 'inspect video',
        assets: [{ type: 'video', pathOrUrl: 'https://example.test/clip.mp4', mime: 'video/mp4', sizeBytes: 1024 }],
      },
      { index: rt.index, snapshot: liveSnapshot, seam: 'textComplete', capability: 'text', outputType: 'text' },
    )
    assert.equal(admitted.ok, true, admitted.message ?? admitted.code)

    // Delisted model with audio asset must only suggest siblings that accept audio (excluding video-only and text-only).
    const rejectedAudio = guardSubmit(
      {
        model: 'gemini-3.8-flash',
        operation: 'vision_chat',
        prompt: 'listen',
        assets: [{ type: 'audio', pathOrUrl: 'https://example.test/a.mp3', mime: 'audio/mpeg', sizeBytes: 512 }],
      },
      { index: rt.index, snapshot: liveSnapshot, seam: 'textComplete', capability: 'text', outputType: 'text' },
    )
    assert.equal(rejectedAudio.ok, false)
    assert.equal(rejectedAudio.code, GUARD_CODES.NOT_LISTED)
    assert.ok(rejectedAudio.details?.suggestedModels?.includes('gemini-4-av'))
    assert.equal(rejectedAudio.details?.suggestedModels?.includes('gemini-4-vis-only'), false)
    assert.equal(rejectedAudio.details?.suggestedModels?.includes('gemini-4-text-only'), false)

    // Exact-op narrowing excludes siblings lacking the requested operation when exact-op siblings exist.
    const exactMatch = findReadySameFamilyModels(rt.index, rt.index.get('gemini-3.8-flash'), {
      operationId: 'vision_chat',
      outputType: 'text',
      profiles: rt.index.profiles,
      snapshot: liveSnapshot,
    })
    assert.ok(exactMatch.includes('gemini-4-av'))
    assert.ok(exactMatch.includes('gemini-4-vis-only'))
    assert.equal(exactMatch.includes('gemini-4-text-only'), false)

    // Missing sizeBytes/durationSec (pending METADATA_UNKNOWN) must not drop valid siblings declaring size/duration caps.
    const cappedSnapshot = {
      ...liveSnapshot,
      models: liveSnapshot.models.map((row) => row.id !== 'gemini-4-av' ? row : {
        ...row,
        contract: {
          ...row.contract,
          operations: [{
            id: 'chat',
            executable: true,
            inputs: [
              { slot: 'prompt', type: 'text', required: true },
              { slot: 'audio', type: 'audio', required: false, maxSizeMb: 20, maxDurationSec: 300 },
            ],
            output: { type: 'text' },
          }],
        },
      }),
    }
    const cappedRt = getRuntimeContractIndex({ snapshot: cappedSnapshot })
    const rejectedUnknownMeta = guardSubmit(
      {
        model: 'gemini-3.8-flash',
        operation: 'vision_chat',
        prompt: 'listen',
        assets: [{ type: 'audio', pathOrUrl: 'https://example.test/a.mp3', mime: 'audio/mpeg' }],
      },
      { index: cappedRt.index, snapshot: cappedSnapshot, seam: 'textComplete', capability: 'text', outputType: 'text' },
    )
    assert.equal(rejectedUnknownMeta.ok, false)
    assert.ok(rejectedUnknownMeta.details?.suggestedModels?.includes('gemini-4-av'))
  })

  it('prevents A <-> B same-family ping-pong on missing operation, lists declared operations, and resolves legacy image_edit to image_to_image', () => {
    const base = getRuntimeContractIndex().snapshot
    const makeImageModel = (id, ops) => ({
      id,
      displayName: id,
      enableGroups: ['default'],
      defaultGroup: 'default',
      groupOrder: ['default'],
      supportedEndpointTypes: ['openai'],
      billing: { mode: 'tiered_expr', modelPrice: 0, modelRatio: 1, quotaType: 0, expr: 'tier("image", u("image_count") * 0.03)' },
      contract: {
        model_id: id,
        schemaVersion: '2.0',
        contractVersion: 'v2-pingpong-test',
        execution_status: 'live',
        family: 'image',
        status: 'documented',
        operation_ids: ops.map((o) => o.id),
        operations: ops,
      },
    })
    const t2i = {
      id: 'text_to_image',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }],
      output: { type: 'image' },
    }
    const i2i = {
      id: 'image_to_image',
      executable: true,
      inputs: [
        { slot: 'prompt', type: 'text', required: false },
        { slot: 'reference_image', type: 'image', min: 1, max: 14 },
      ],
      output: { type: 'image' },
    }
    const multiRef = {
      id: 'multi_reference',
      executable: true,
      inputs: [
        { slot: 'prompt', type: 'text', required: false },
        { slot: 'reference_image', type: 'image', min: 1, max: 14 },
      ],
      output: { type: 'image' },
    }

    const pingPongSnapshot = {
      ...base,
      models: [
        ...base.models.filter((row) => !['nano-banana-3', 'nano-banana-2-lite', 'nano-banana-multi'].includes(row.id)),
        makeImageModel('nano-banana-3', [t2i, i2i]),
        makeImageModel('nano-banana-2-lite', [t2i, i2i]),
      ],
    }
    const rtNoMulti = getRuntimeContractIndex({ snapshot: pingPongSnapshot })
    const refAsset = [{ type: 'image', pathOrUrl: 'https://example.test/bottle.png', mime: 'image/png', sizeBytes: 1024 }]

    // Explicit multi_reference on nano-banana-3 must NOT suggest nano-banana-2-lite (and vice versa).
    const rej3 = guardSubmit(
      { model: 'nano-banana-3', operation: 'multi_reference', prompt: 'swap background', references: refAsset },
      { index: rtNoMulti.index, snapshot: pingPongSnapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' },
    )
    assert.equal(rej3.ok, false)
    assert.equal(rej3.code, GUARD_CODES.OPERATION_NOT_ON_MODEL)
    assert.match(rej3.message, /supported operation\(s\) on "nano-banana-3": text_to_image, image_to_image/)
    assert.deepEqual(rej3.details?.declaredOperations, ['text_to_image', 'image_to_image'])
    assert.equal(rej3.details?.suggestedModels, undefined)

    const rejLite = guardSubmit(
      { model: 'nano-banana-2-lite', operation: 'multi_reference', prompt: 'swap background', references: refAsset },
      { index: rtNoMulti.index, snapshot: pingPongSnapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' },
    )
    assert.equal(rejLite.ok, false)
    assert.equal(rejLite.code, GUARD_CODES.OPERATION_NOT_ON_MODEL)
    assert.match(rejLite.message, /supported operation\(s\) on "nano-banana-2-lite": text_to_image, image_to_image/)
    assert.equal(rejLite.details?.suggestedModels, undefined)

    // When a same-family sibling DOES declare multi_reference, suggest only that sibling.
    const withMultiSnapshot = {
      ...pingPongSnapshot,
      models: [...pingPongSnapshot.models, makeImageModel('nano-banana-multi', [t2i, multiRef])],
    }
    const rtWithMulti = getRuntimeContractIndex({ snapshot: withMultiSnapshot })
    const rejWithMulti = guardSubmit(
      { model: 'nano-banana-3', operation: 'multi_reference', prompt: 'swap background', references: refAsset },
      { index: rtWithMulti.index, snapshot: withMultiSnapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' },
    )
    assert.equal(rejWithMulti.ok, false)
    assert.deepEqual(rejWithMulti.details?.suggestedModels, ['nano-banana-multi'])

    // Legacy image_edit resolves to image_to_image on Contract v2 models that declare image_to_image only.
    const legacyEdit = guardSubmit(
      { model: 'nano-banana-3', operation: 'image_edit', prompt: 'swap background', references: refAsset },
      { index: rtNoMulti.index, snapshot: pingPongSnapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' },
    )
    assert.equal(legacyEdit.ok, true, legacyEdit.message ?? legacyEdit.code)
    assert.equal(legacyEdit.operationId, 'image_to_image')

    // Legacy image_edit keeps mapping to multi_reference when the model declares multi_reference (e.g. gpt-image-2.5).
    const baseRt = getRuntimeContractIndex()
    const gptEdit = guardSubmit(
      { model: 'gpt-image-2.5', operation: 'image_edit', prompt: 'swap background', references: refAsset },
      { index: baseRt.index, snapshot: baseRt.snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' },
    )
    assert.equal(gptEdit.ok, true, gptEdit.message ?? gptEdit.code)
    assert.equal(gptEdit.operationId, 'multi_reference')

    // Property: requireExactOperation never returns a sibling lacking the requested operation.
    const allModels = baseRt.index.all()
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: allModels.length - 1 }),
        fc.constantFrom('text_to_image', 'image_to_image', 'multi_reference', 'text_to_video', 'end_frame'),
        (modelIdx, opId) => {
          const model = allModels.at(modelIdx)
          const suggestions = findReadySameFamilyModels(baseRt.index, model, {
            operationId: opId,
            requireExactOperation: true,
            profiles: baseRt.index.profiles,
            snapshot: baseRt.snapshot,
          })
          for (const id of suggestions) {
            const candidate = baseRt.index.get(id)
            const ops = [
              ...(candidate.operations ?? []),
              ...Object.values(candidate.effectiveVideoOperations ?? {}).flat(),
            ].filter((o) => o && o.listed)
            assert.ok(
              ops.some((o) => o.id === opId || (Array.isArray(o.aliases) && o.aliases.includes(opId))),
              `suggested ${id} lacks required operation ${opId}`,
            )
          }
        },
      ),
      { numRuns: 50 },
    )
  })
})
