import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { readBundledSnapshot } from '../../cloud/bundled.js'
import { getRuntimeContractIndex } from '../../runtime-index.js'
import { getContractIndex, loadAdapterProfiles } from '../index.js'
import { mapOpenAiImageSize, mapValidatedPlanToVendor } from './map.js'
import { assertGuardSubmit, guardSubmit } from './index.js'

const index = getContractIndex()
const profiles = loadAdapterProfiles()
const imageProfile = profiles.profiles.find((p) => p.id === 'imageGenerate')
const videoProfile = profiles.profiles.find((p) => p.id === 'videoGenerate')
const audioProfile = profiles.profiles.find((p) => p.id === 'audioGenerate')
const sttProfile = profiles.profiles.find((p) => p.id === 'speechToText')

describe('Gateway Truth Reconciliation (SPEC-GATEWAY-TRUTH-001) Tests', () => {
  describe('T02: OpenAI / Grok / Seedream Image Contract & Mappings', () => {
    it('mapOpenAiImageSize maps all 8 ratios + auto correctly without aspect_ratio leakage', () => {
      // 1:1
      assert.deepEqual(mapOpenAiImageSize('1:1', '1K'), { size: '1024x1024' })
      assert.deepEqual(mapOpenAiImageSize('1:1', '2K'), { size: '1024x1024', quality: 'hd' })

      // Landscape clustering: 16:9, 4:3, 3:2, 21:9, auto
      for (const ratio of ['16:9', '4:3', '3:2', '21:9', 'auto']) {
        assert.deepEqual(mapOpenAiImageSize(ratio, '1K'), { size: '1792x1024' }, `ratio ${ratio}`)
        assert.deepEqual(mapOpenAiImageSize(ratio, '2K'), { size: '1792x1024' }, `ratio ${ratio}`)
      }

      // Portrait clustering: 9:16, 3:4, 2:3
      for (const ratio of ['9:16', '3:4', '2:3']) {
        assert.deepEqual(mapOpenAiImageSize(ratio, '1K'), { size: '1024x1792' }, `ratio ${ratio}`)
        assert.deepEqual(mapOpenAiImageSize(ratio, '2K'), { size: '1024x1792' }, `ratio ${ratio}`)
      }
    })

    it('gpt-image-2.5 submits across all 8 ratios + auto and maps extras.n to vendor.n', () => {
      const ratios = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9']
      for (const aspectRatio of ratios) {
        const plan = assertGuardSubmit({
          model: 'gpt-image-2.5',
          operation: 'text_to_image',
          prompt: 'a majestic mountain sunrise',
          aspectRatio,
          n: 2,
        }, { seam: 'imageGenerate', outputType: 'image' })

        assert.equal(plan.ok, true)
        assert.equal('aspect_ratio' in plan.vendorPayload, false, 'aspect_ratio must not leak to OpenAI')
        assert.equal(plan.vendorPayload.n, 2)
        assert.equal(plan.logicalPayload.n, 2)

        if (aspectRatio === '1:1') {
          assert.equal(plan.vendorPayload.size, '1024x1024')
        } else if (['9:16', '3:4', '2:3'].includes(aspectRatio)) {
          assert.equal(plan.vendorPayload.size, '1024x1792')
        } else {
          assert.equal(plan.vendorPayload.size, '1792x1024')
        }
      }
    })

    it('image multi_reference routes every reference image to vendor.images for OpenAI', () => {
      const op = { id: 'multi_reference', output: { type: 'image' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: imageProfile,
        modelId: 'gpt-image-2.5',
        family: 'openai',
        prompt: 'make it snowy',
        bindings: [
          { role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' },
          { role: 'reference', type: 'image', pathOrUrl: 'https://img2.png' },
        ],
        bySlot: new Map(),
      })
      assert.equal(mapped.ok, true)
      assert.equal('image' in mapped.vendorPayload, false, 'images must not coexist with legacy single-image field')
      // Issue #3142：上游合同公布 reference_images{min:0,max:16}，多图必须真的发出去，
      // 否则会变成「画布可连 16 张、实际只发首图」的虚假声明。
      assert.deepEqual(mapped.vendorPayload.images, ['https://img1.png', 'https://img2.png'])
      assert.equal('image_urls' in mapped.vendorPayload, false)
    })

    it('image multi_reference keeps a single reference image on vendor.image only for OpenAI', () => {
      const op = { id: 'multi_reference', output: { type: 'image' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: imageProfile,
        modelId: 'gpt-image-2.5',
        family: 'openai',
        prompt: 'make it snowy',
        bindings: [{ role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' }],
        bySlot: new Map(),
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.image, 'https://img1.png')
      assert.equal('images' in mapped.vendorPayload, false)
      assert.equal('image_urls' in mapped.vendorPayload, false)
    })

    it('image multi_reference routes images to vendor.images for Grok', () => {
      const op = { id: 'multi_reference', output: { type: 'image' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: imageProfile,
        modelId: 'grok-imagine-image-2-0',
        family: 'grok',
        prompt: 'blend images',
        bindings: [
          { role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' },
          { role: 'reference', type: 'image', pathOrUrl: 'https://img2.png' },
        ],
        bySlot: new Map(),
      })
      assert.equal(mapped.ok, true)
      assert.equal('image' in mapped.vendorPayload, false)
      assert.deepEqual(mapped.vendorPayload.images, ['https://img1.png', 'https://img2.png'])
    })

    it('image image_to_image multi-ref for generic/muse/google families sends vendor.images only (no vendor.image or unhosted vendor.references)', () => {
      const op = { id: 'image_to_image', output: { type: 'image' }, inputs: [] }
      for (const target of [
        { modelId: 'muse-image', family: 'muse' },
        { modelId: 'nano-banana-2-lite', family: 'google' },
      ]) {
        const mapped = mapValidatedPlanToVendor({
          operation: op,
          profile: imageProfile,
          modelId: target.modelId,
          family: target.family,
          prompt: 'turnaround sheet',
          bindings: [
            { role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' },
            { role: 'reference', type: 'image', pathOrUrl: 'https://img2.png' },
          ],
          bySlot: new Map(),
        })
        assert.equal(mapped.ok, true, `${target.modelId}: ${mapped.message}`)
        assert.deepEqual(mapped.vendorPayload.images, ['https://img1.png', 'https://img2.png'], target.modelId)
        assert.equal('image' in mapped.vendorPayload, false, `${target.modelId} must omit legacy image field`)
        assert.equal('references' in mapped.vendorPayload, false, `${target.modelId} must omit unhosted references field`)
        assert.equal(mapped.logicalPayload.image, 'https://img1.png', target.modelId)
        assert.equal(mapped.logicalPayload.references.length, 2, target.modelId)
      }
    })

    it('image image_to_image single-ref for generic/muse family keeps vendor.image only', () => {
      const op = { id: 'image_to_image', output: { type: 'image' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: imageProfile,
        modelId: 'muse-image',
        family: 'muse',
        prompt: 'single ref edit',
        bindings: [{ role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' }],
        bySlot: new Map(),
      })
      assert.equal(mapped.ok, true, mapped.message)
      assert.equal(mapped.vendorPayload.image, 'https://img1.png')
      assert.equal('images' in mapped.vendorPayload, false)
      assert.equal('references' in mapped.vendorPayload, false)
    })

    it('image multi_reference routes image_urls to vendor.image_urls for Seedream', () => {
      const op = { id: 'multi_reference', output: { type: 'image' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: imageProfile,
        modelId: 'seedream-image-v2',
        family: 'seedream',
        prompt: 'portrait styling',
        bindings: [
          { role: 'reference', type: 'image', pathOrUrl: 'https://img1.png' },
          { role: 'reference', type: 'image', pathOrUrl: 'https://img2.png' },
        ],
        bySlot: new Map(),
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.image, 'https://img1.png')
      assert.deepEqual(mapped.vendorPayload.image_urls, ['https://img1.png', 'https://img2.png'])
    })

    it('#585 property: admitted single and multiple image references use mutually exclusive fields and keep order', () => {
      const snapshot = readBundledSnapshot().snapshot
      const { index: runtimeIndex } = getRuntimeContractIndex({ snapshot })
      for (const model of ['muse-image', 'nano-banana-2-lite', 'grok-imagine-image-2-0']) {
        const group = snapshot.models.find((entry) => entry.id === model)?.defaultGroup
        const operation = runtimeIndex.get(model).operations.find((entry) =>
          entry.inputs.some((slot) => slot.role === 'reference' && slot.type === 'image'))
        const max = operation.inputs.find((slot) => slot.role === 'reference').max
        assert.ok(max >= 2, `${model} fixture must admit multiple reference images`)
        const orderedReferences = fc.uniqueArray(fc.nat(9999), { minLength: 1, maxLength: max })
        fc.assert(fc.property(orderedReferences, (ids) => {
          const urls = ids.map((id) => `https://media.example.test/reference-${id}.png`)
          const assets = urls.map((pathOrUrl) => ({
            role: 'reference', type: 'image', pathOrUrl, mimeType: 'image/png', sizeBytes: 512,
          }))
          const mapped = assertGuardSubmit({
            model, group, operation: operation.id, prompt: 'Produce a turnaround sheet', assets,
          }, { index: runtimeIndex, snapshot, seam: 'imageGenerate', outputType: 'image', requireListed: false })
          const payload = mapped.vendorPayload
          const fields = Object.fromEntries(
            Object.entries(payload).filter(([key]) => ['image', 'images', 'image_urls', 'references'].includes(key)),
          )
          assert.deepEqual(fields, urls.length === 1 ? { image: urls[0] } : { images: urls }, model)
        }), {
          seed: 585,
          numRuns: 24,
          examples: [[[1, 2]], [[0]], [Array.from({ length: max }, (_, i) => max - i)]],
        })
      }
    })
  })

  describe('T03: Video Model Parameters & Kling Anti-Degradation', () => {
    it('Kling 16:9 sets vendor.aspect_ratio and injects vendor.metadata without 1:1 degradation', () => {
      const op = { id: 'text_to_video', output: { type: 'video' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: videoProfile,
        modelId: 'kling-v3',
        family: 'kling',
        prompt: 'a cinematic drone shot',
        bindings: [],
        bySlot: new Map(),
        extras: { aspectRatio: '16:9' },
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.aspect_ratio, '16:9')
      assert.deepEqual(mapped.vendorPayload.metadata, { aspect_ratio: '16:9' })
      assert.equal('size' in mapped.vendorPayload, false)
    })

    it('Wan 3.0 forces uppercase resolution and vendor.audio sound mapping', () => {
      const op = { id: 'text_to_video', output: { type: 'video' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: videoProfile,
        modelId: 'wan-3.0',
        family: 'wan',
        prompt: 'flowing river',
        bindings: [],
        bySlot: new Map(),
        extras: { resolution: '720p', sound: true },
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.resolution, '720P')
      assert.equal(mapped.vendorPayload.audio, true)
      assert.equal('generate_audio' in mapped.vendorPayload, false)
    })

    it('Seedance 2.5 admits duration: -1 for adaptive duration', () => {
      const plan = assertGuardSubmit({
        model: 'seedance-2-5',
        operation: 'text_to_video',
        prompt: 'a dancing character',
        duration: -1,
      }, { seam: 'videoGenerate', outputType: 'video' })
      assert.equal(plan.ok, true)
      assert.equal(plan.vendorPayload.duration, -1)
      assert.equal(plan.logicalPayload.duration, -1)
    })

    it('MiniMax H3 admits end_frame and first_last_frame', () => {
      const contract = index.get('minimax-h3')
      assert.ok(contract, 'model minimax-h3')
      const opIds = contract.operations.map((o) => o.id)
      assert.ok(opIds.includes('first_last_frame'), 'minimax-h3 has first_last_frame')
      assert.ok(opIds.includes('end_frame'), 'minimax-h3 has end_frame')
      // 2026-10-21 网关对账 #3516：minimax-h3 上游渠道停用，全部 operation 转为仅登记不上架。
      assert.deepEqual(contract.listedOperations, [])
      // 合同本身仍在：unlisted 放行路径依旧映射这些 operation。
      const plan = assertGuardSubmit({
        model: 'minimax-h3', operation: 'text_to_video', prompt: 'a', resolution: '768P', duration: 5,
      }, { seam: 'videoGenerate', requireListed: false })
      assert.equal(plan.ok, true)
    })
  })

  describe('T04: Audio Model & Suno / Doubao ASR Integration', () => {
    it('Suno maps title, tags, style, instrumental and duration correctly', () => {
      const op = { id: 'text_to_music', output: { type: 'audio' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: audioProfile,
        modelId: 'suno',
        prompt: 'melody of the wind',
        bindings: [],
        bySlot: new Map(),
        extras: {
          title: 'Wind Song',
          tags: 'acoustic, folk',
          style: 'calm',
          instrumental: true,
          duration: 60,
        },
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.prompt, 'melody of the wind')
      assert.equal(mapped.vendorPayload.title, 'Wind Song')
      assert.equal(mapped.vendorPayload.tags, 'acoustic, folk')
      assert.equal(mapped.vendorPayload.style, 'calm')
      assert.equal(mapped.vendorPayload.instrumental, true)
      assert.equal(mapped.vendorPayload.duration, 60)
      assert.equal(mapped.vendorPayload.model, 'suno')
    })

    it('Doubao ASR injects both url and audio_url for URL-first delivery', () => {
      const plan = assertGuardSubmit({
        model: 'doubao-asr-bigmodel',
        operation: 'speech_to_text',
        audio: 'https://cdn.example.com/audio/speech-record.wav',
        response_format: 'json',
      }, { seam: 'speechToText', outputType: 'text', requireListed: false })
      assert.equal(plan.ok, true)
      assert.equal(plan.vendorPayload.file, 'https://cdn.example.com/audio/speech-record.wav')
      assert.equal(plan.vendorPayload.url, 'https://cdn.example.com/audio/speech-record.wav')
      assert.equal(plan.vendorPayload.audio_url, 'https://cdn.example.com/audio/speech-record.wav')
      assert.equal(plan.vendorPayload.response_format, 'json')
    })

    // #3063: indextts-2 voice_clone has its own operationVendorShapes entry, so it
    // no longer falls back to the profile-wide vendorFields list. The channel
    // documents prompt_text/prompt_simple/emo_control_method (AutoDL lane) and
    // no output-format parameter, so an undocumented format must not be emitted.
    it('audioGenerate gives voice_clone its own shape: AutoDL fields in, no undocumented format field', () => {
      const op = { id: 'voice_clone', output: { type: 'audio' }, inputs: [] }
      const mapped = mapValidatedPlanToVendor({
        operation: op,
        profile: audioProfile,
        modelId: 'indextts-2',
        prompt: '你好，这是一段声音克隆测试。',
        bindings: [{
          slot: 'voice_sample', role: 'audio_track', type: 'audio',
          pathOrUrl: 'https://cdn.example.com/voice-sample.wav',
        }],
        bySlot: new Map(),
        extras: { format: 'wav' },
      })
      assert.equal(mapped.ok, true)
      assert.equal(mapped.vendorPayload.format, undefined)
      assert.equal(mapped.vendorPayload.metadata, undefined)
      assert.equal(mapped.vendorPayload.model, 'indextts-2')
      assert.equal(mapped.vendorPayload.prompt_text, '你好，这是一段声音克隆测试。')
      assert.equal(mapped.vendorPayload.prompt_simple, 'https://cdn.example.com/voice-sample.wav')
      assert.equal(mapped.vendorPayload.emo_control_method, '与音色参考音频相同')
    })
  })
})
