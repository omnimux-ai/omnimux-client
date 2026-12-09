import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { readBundledSnapshot } from '../../cloud/bundled.js'
import { setCurrentSnapshotResolver } from '../../cloud/current.js'
import { buildModelCatalog } from '../../list.js'
import { getRuntimeContractIndex, resetRuntimeContractIndexCache } from '../../runtime-index.js'
import { createOfficialClient } from '../../../official/client.js'
import { SOCIAL_DATA_CATALOG, fetchSocialData } from '../../../official/social-data.js'
import { executeOmnimuxMedia } from '../../../media/execute.js'
import { executeOmnimuxSpeechToText, speechToTextMembershipOptions } from '../../../media/stt.js'
import { GUARD_CODES, guardSubmit } from './index.js'

function buildLiveShapedGatewaySnapshot() {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  const ensureModel = (row) => {
    const idx = snapshot.models.findIndex((entry) => entry.id === row.id)
    if (idx >= 0) snapshot.models[idx] = row
    else snapshot.models.push(row)
  }

  ensureModel({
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
      contractVersion: 'live-shape-bigasr',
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
  })

  ensureModel({
    id: 'muse-image',
    displayName: 'muse-image',
    enableGroups: ['pool'],
    defaultGroup: 'pool',
    groupOrder: ['pool'],
    supportedEndpointTypes: ['openai'],
    billing: { mode: 'per_task', modelPrice: 0.01, modelRatio: 0, quotaType: 1 },
    contractPresent: true,
    contract: {
      model_id: 'muse-image',
      schemaVersion: '2.0',
      contractVersion: 'live-shape-muse',
      execution_status: 'live',
      family: 'image',
      brand_id: 'muse',
      brand_name: 'Muse',
      operation_ids: ['text_to_image', 'image_to_image'],
      operations: [
        {
          id: 'text_to_image',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          parameters: [
            { name: 'n', type: 'integer', minimum: 1, maximum: 4, default: 1 },
            {
              name: 'aspect_ratio',
              type: 'enum',
              enum: ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'],
              default: '1:1',
              limitSource: { kind: 'official_docs', note: '本服务以 size 字段接收画幅比例' },
            },
          ],
          output: { type: 'image' },
        },
        {
          id: 'image_to_image',
          executable: true,
          inputs: [
            { slot: 'prompt', type: 'text', required: true },
            {
              slot: 'reference_image',
              type: 'image',
              role: 'reference',
              required: false,
              min: 0,
              max: 10,
              allowedMimes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
              maxSizeMb: 40,
            },
          ],
          parameters: [
            { name: 'n', type: 'integer', minimum: 1, maximum: 4, default: 1 },
            { name: 'aspect_ratio', type: 'enum', enum: ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'], default: '1:1' },
          ],
          output: { type: 'image' },
        },
      ],
    },
  })

  ensureModel({
    id: 'seedream-5-5',
    displayName: 'seedream-5-5',
    enableGroups: ['default'],
    defaultGroup: 'default',
    groupOrder: ['default'],
    supportedEndpointTypes: ['openai'],
    billing: { mode: 'tiered_expr', modelPrice: 0.02, modelRatio: 0, quotaType: 1 },
    contractPresent: true,
    contract: {
      model_id: 'seedream-5-5',
      schemaVersion: '2.0',
      contractVersion: 'live-shape-seedream',
      execution_status: 'live',
      family: 'image',
      brand_id: 'bytedance',
      brand_name: 'ByteDance',
      operation_ids: ['text_to_image'],
      operations: [
        {
          id: 'text_to_image',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          parameters: [
            { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, default: 0 },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
            { name: 'quality', type: 'enum', enum: ['medium'], default: 'medium', fixed: 'medium' },
            { name: 'background', type: 'enum', enum: ['opaque', 'transparent'], default: 'opaque' },
            { name: 'size', type: 'enum', enum: ['1K', '1.5K', '2K'], default: '2K' },
          ],
          output: { type: 'image', formats: ['png', 'jpeg'], sizes: ['1K', '1.5K', '2K'] },
        },
      ],
    },
  })

  ensureModel({
    id: 'nano-banana-2-1',
    displayName: 'nano-banana-2-1',
    enableGroups: ['default'],
    defaultGroup: 'default',
    groupOrder: ['default'],
    supportedEndpointTypes: ['openai'],
    billing: { mode: 'tiered_expr', modelPrice: 0.034, modelRatio: 0, quotaType: 1 },
    contractPresent: true,
    contract: {
      model_id: 'nano-banana-2-1',
      schemaVersion: '2.0',
      contractVersion: 'live-shape-nb21',
      execution_status: 'live',
      family: 'image',
      brand_id: 'google',
      brand_name: 'Google',
      operation_ids: ['text_to_image'],
      operations: [
        {
          id: 'text_to_image',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          parameters: [
            { name: 'seed', type: 'integer', minimum: 0, maximum: 2147483647, default: 0 },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
            {
              name: 'quality',
              type: 'enum',
              enum: ['1K', '2K', '4K'],
              default: '2K',
              limitSource: { kind: 'official_docs', note: '内部传输别名：上游以 quality 承载分辨率；客户端请使用 resolution（已知限制）' },
            },
            { name: 'background', type: 'enum', enum: ['opaque'], default: 'opaque', fixed: 'opaque' },
            { name: 'resolution', type: 'enum', enum: ['1K', '2K', '4K'], default: '2K' },
            {
              name: 'aspect_ratio',
              type: 'enum',
              enum: ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'],
              default: 'auto',
            },
          ],
          output: { type: 'image', formats: ['png', 'jpeg'], sizes: ['1K', '2K', '4K'] },
        },
      ],
    },
  })

  ensureModel({
    id: 'gpt-image-2.6',
    displayName: 'gpt-image-2.6',
    enableGroups: ['default'],
    defaultGroup: 'default',
    groupOrder: ['default'],
    supportedEndpointTypes: ['image-generation', 'openai'],
    billing: { mode: 'tiered_expr', modelPrice: 0.05, modelRatio: 0, quotaType: 1 },
    contractPresent: true,
    contract: {
      model_id: 'gpt-image-2.6',
      schemaVersion: '2.0',
      contractVersion: 'live-shape-gpt26',
      execution_status: 'live',
      family: 'image',
      brand_id: 'openai',
      brand_name: 'OpenAI',
      operation_ids: ['text_to_image', 'image_to_image'],
      operations: [
        {
          id: 'text_to_image',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          parameters: [
            { name: 'version', type: 'enum', enum: ['flare', 'sunburst'], default: 'flare' },
            { name: 'resolution', type: 'enum', enum: ['1K', '2K', '4K'], default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: ['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '21:9'], default: 'auto' },
            { name: 'quality', type: 'enum', enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'auto' },
            { name: 'complexity', type: 'enum', enum: ['low', 'medium', 'high'], default: 'high' },
            { name: 'output_format', type: 'enum', enum: ['png', 'jpeg', 'webp'], default: 'png' },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
          ],
          output: { type: 'image', formats: ['png', 'jpeg', 'webp'], sizes: ['1K', '2K', '4K'] },
        },
        {
          id: 'image_to_image',
          executable: true,
          inputs: [
            { slot: 'prompt', type: 'text', required: true },
            { slot: 'reference_image', type: 'image', role: 'reference', required: false, min: 0, max: 16, allowedMimes: ['jpeg', 'png', 'webp'], maxSizeMb: 20 },
          ],
          parameters: [
            { name: 'version', type: 'enum', enum: ['flare', 'sunburst'], default: 'flare' },
            { name: 'resolution', type: 'enum', enum: ['1K', '2K', '4K'], default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: ['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '21:9'], default: 'auto' },
            { name: 'quality', type: 'enum', enum: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'auto' },
            { name: 'complexity', type: 'enum', enum: ['low', 'medium', 'high'], default: 'high' },
            { name: 'output_format', type: 'enum', enum: ['png', 'jpeg', 'webp'], default: 'png' },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
          ],
          output: { type: 'image', formats: ['png', 'jpeg', 'webp'], sizes: ['1K', '2K', '4K'] },
        },
      ],
    },
  })

  snapshot.usableGroups = {
    ...(snapshot.usableGroups ?? {}),
    default: 'Default',
    pool: 'Pool',
  }
  return snapshot
}

describe('P0 client request-format and gateway parameter alignment', () => {
  it('Defect 1 (social-data): property over all 38 models omits X-Omnimux-Group by default and isolates explicit group options', async () => {
    const requests = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async (url, init) => {
        requests.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : null })
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { items: [] } }) }
      },
    })
    const pairs = Object.entries(SOCIAL_DATA_CATALOG).flatMap(([platform, capabilities]) =>
      Object.entries(capabilities).map(([capability, model]) => ({ platform, capability, model })),
    )
    assert.equal(pairs.length, 38)
    for (const pair of pairs) {
      await fetchSocialData(client, { platform: pair.platform, capability: pair.capability, id: '123456' }, { allowPublicTweet: false })
      const req = requests.at(-1)
      assert.equal(req.body.model, pair.model)
      assert.equal('X-Omnimux-Group' in req.headers, false, `${pair.model} must omit X-Omnimux-Group by default`)
    }
    await fetchSocialData(client, { platform: 'x', capability: 'user', id: 'alice' }, { group: 'scoped-group' })
    assert.equal(requests.at(-1).headers['X-Omnimux-Group'], 'scoped-group')
    await client.withSk('/v1/models')
    assert.equal('X-Omnimux-Group' in requests.at(-1).headers, false)
  })

  it('Defect 2 (bigasr-auc): property over all 8 audio formats validates role=source, valid audio MIMEs, URL-first wire shape, and hard bounds', async () => {
    resetRuntimeContractIndexCache()
    const snapshot = buildLiveShapedGatewaySnapshot()
    const { index } = getRuntimeContractIndex({ snapshot })
    const model = index.get('bigasr-auc')
    const op = model.operations.find((entry) => entry.id === 'speech_to_text')
    assert.equal(op.inputs[0].role, 'source')
    assert.deepEqual(op.inputs[0].allowedMimes, [
      'audio/opus',
      'audio/wav',
      'audio/mpeg',
      'audio/speex',
      'audio/ogg',
      'audio/amr',
      'audio/aac',
      'audio/mp4',
    ])

    const formats = [
      ['opus', 'audio/opus'],
      ['wav', 'audio/wav'],
      ['mp3', 'audio/mpeg'],
      ['spx', 'audio/speex'],
      ['ogg', 'audio/ogg'],
      ['amr', 'audio/amr'],
      ['aac', 'audio/aac'],
      ['m4a', 'audio/mp4'],
    ]
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...formats), fc.webUrl(), async ([ext, mime], baseUrl) => {
        const audioUrl = `${baseUrl.split('?')[0]}/clip.${ext}`
        const plan = guardSubmit(
          {
            model: 'bigasr-auc',
            operation: 'speech_to_text',
            audio: audioUrl,
            audioMeta: { mime },
            seam: 'speechToText',
            capability: 'stt',
          },
          { index, snapshot, seam: 'speechToText', capability: 'stt', outputType: 'text' },
        )
        assert.equal(plan.ok, true, `${ext} ${mime}: ${plan.message}`)
        assert.equal(plan.vendorPayload.url, audioUrl)
        assert.equal(plan.vendorPayload.audio_url, audioUrl)

        let fetchCount = 0
        let seenForm
        const res = await executeOmnimuxSpeechToText({
          model: 'bigasr-auc',
          audio: audioUrl,
          env: { OMNIMUX_API_KEY: 'sk-stt-fixture' },
          snapshot,
          fetcher: async (_url, init) => {
            fetchCount++
            seenForm = init.body
            return new Response(JSON.stringify({ text: 'ok' }), { headers: { 'content-type': 'application/json' } })
          },
        })
        assert.equal(fetchCount, 1)
        assert.equal(seenForm.get('model'), 'bigasr-auc')
        assert.equal(seenForm.get('url'), audioUrl)
        assert.equal(seenForm.get('audio_url'), audioUrl)
        assert.equal(seenForm.has('file'), false)
        assert.equal(res.text, 'ok')
      }),
      { seed: 702, numRuns: 16 },
    )

    // Sibling URL-first seedasr-auc also emits url + audio_url cleanly in SubmitGuard
    const seedAsrPlan = guardSubmit(
      { model: 'seedasr-auc', operation: 'speech_to_text', audio: 'https://cdn.example.com/a.wav', seam: 'speechToText', capability: 'stt' },
      { index, snapshot, seam: 'speechToText', capability: 'stt', outputType: 'text', requireListed: false },
    )
    assert.equal(seedAsrPlan.ok, true, seedAsrPlan.message)
    assert.equal(seedAsrPlan.vendorPayload.url, 'https://cdn.example.com/a.wav')
    assert.equal(seedAsrPlan.vendorPayload.audio_url, 'https://cdn.example.com/a.wav')

    // Explicit known oversized / overlong / bad-MIME metadata still rejects before HTTP
    const tooBig = guardSubmit(
      {
        model: 'bigasr-auc',
        operation: 'speech_to_text',
        audio: 'https://cdn.example.com/a.wav',
        audioMeta: { mime: 'audio/wav', sizeBytes: 513 * 1024 * 1024, durationSec: 10 },
        seam: 'speechToText',
        capability: 'stt',
      },
      { index, snapshot, seam: 'speechToText', capability: 'stt', outputType: 'text' },
    )
    assert.equal(tooBig.ok, false)
    assert.equal(tooBig.code, GUARD_CODES.SIZE_EXCEEDED)

    const tooLong = guardSubmit(
      {
        model: 'bigasr-auc',
        operation: 'speech_to_text',
        audio: 'https://cdn.example.com/a.wav',
        audioMeta: { mime: 'audio/wav', sizeBytes: 1024, durationSec: 18001 },
        seam: 'speechToText',
        capability: 'stt',
      },
      { index, snapshot, seam: 'speechToText', capability: 'stt', outputType: 'text' },
    )
    assert.equal(tooLong.ok, false)
    assert.equal(tooLong.code, GUARD_CODES.DURATION_EXCEEDED)

    const badMime = guardSubmit(
      {
        model: 'bigasr-auc',
        operation: 'speech_to_text',
        audio: 'https://cdn.example.com/a.png',
        audioMeta: { mime: 'image/png', sizeBytes: 1024, durationSec: 10 },
        seam: 'speechToText',
        capability: 'stt',
      },
      { index, snapshot, seam: 'speechToText', capability: 'stt', outputType: 'text' },
    )
    assert.equal(badMime.ok, false)
    assert.equal(badMime.code, GUARD_CODES.MIME_UNSUPPORTED)
    assert.deepEqual(speechToTextMembershipOptions('bigasr-auc'), {})
  })

  it('Defect 3 (muse-image): property across ratios & n maps aspectRatio to vendor.size and omits vendor.aspect_ratio', () => {
    const snapshot = buildLiveShapedGatewaySnapshot()
    const { index } = getRuntimeContractIndex({ snapshot })
    const ratios = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4']
    const ops = ['text_to_image', 'image_to_image']
    fc.assert(
      fc.property(fc.constantFrom(...ops), fc.constantFrom(...ratios), fc.integer({ min: 1, max: 4 }), (operation, aspectRatio, n) => {
        const plan = guardSubmit(
          {
            model: 'muse-image',
            group: 'pool',
            operation,
            prompt: 'studio portrait',
            aspectRatio,
            n,
            ...(operation === 'image_to_image'
              ? { assets: [{ type: 'image', role: 'reference', pathOrUrl: 'https://example.test/ref.png', mime: 'image/png', sizeBytes: 512 }] }
              : {}),
          },
          { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
        )
        assert.equal(plan.ok, true, `${operation} ${aspectRatio} n=${n}: ${plan.message}`)
        assert.equal(plan.vendorPayload.size, aspectRatio)
        assert.equal(plan.vendorPayload.n, n)
        assert.equal('aspect_ratio' in plan.vendorPayload, false)
      }),
      { seed: 703, numRuns: 24 },
    )
  })

  it('Defect 4 (seedream-5-5): retains 1K/1.5K/2K options and passes canonical size tier via size or resolution', () => {
    const snapshot = buildLiveShapedGatewaySnapshot()
    const { index } = getRuntimeContractIndex({ snapshot })
    const catalog = buildModelCatalog({ env: {}, snapshot })
    const seedreamModel = catalog.image.find((m) => m.id === 'seedream-5-5')
    assert.deepEqual(
      seedreamModel.parameters.size.options.map((o) => o.value),
      ['1K', '1.5K', '2K'],
    )
    assert.equal(seedreamModel.parameters.size.defaultValue, '2K')
    assert.deepEqual(
      seedreamModel.parameters.resolution.options.map((o) => o.value),
      ['1K', '1.5K', '2K'],
    )

    const defaultPlan = guardSubmit(
      { model: 'seedream-5-5', group: 'default', operation: 'text_to_image', prompt: 'sunset cliff' },
      { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
    )
    assert.equal(defaultPlan.ok, true, defaultPlan.message)
    assert.equal(defaultPlan.vendorPayload.size, '2K')
    assert.equal('aspect_ratio' in defaultPlan.vendorPayload, false)
    assert.equal('resolution' in defaultPlan.vendorPayload, false)

    fc.assert(
      fc.property(fc.constantFrom('1K', '1.5K', '2K', '1k', '1.5k', '2k'), fc.boolean(), (rawTier, viaSizeField) => {
        const expected = rawTier.toUpperCase()
        const plan = guardSubmit(
          {
            model: 'seedream-5-5',
            group: 'default',
            operation: 'text_to_image',
            prompt: 'alpine lake',
            ...(viaSizeField ? { size: rawTier } : { resolution: rawTier }),
          },
          { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
        )
        assert.equal(plan.ok, true, `${rawTier} viaSize=${viaSizeField}: ${plan.message}`)
        assert.equal(plan.vendorPayload.size, expected)
        assert.equal(plan.vendorPayload.quality, 'medium')
        assert.equal(plan.vendorPayload.n, 1)
        assert.equal('resolution' in plan.vendorPayload, false)
        assert.equal('aspect_ratio' in plan.vendorPayload, false)
      }),
      { seed: 704, numRuns: 24 },
    )

    for (const invalidSize of ['4K', '1024x1024', '16:9']) {
      const bad = guardSubmit(
        { model: 'seedream-5-5', group: 'default', operation: 'text_to_image', prompt: 'alpine lake', size: invalidSize },
        { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
      )
      assert.equal(bad.ok, false, `size=${invalidSize} must be rejected`)
      assert.equal(bad.code, GUARD_CODES.PARAMETER_UNSUPPORTED)
    }
  })

  it('Defect 5 (nano-banana-2-1 & lite sibling): preserves uppercase 1K/2K/4K resolution, isolates internal quality alias, and omits undeclared synthetic resolution on lite', () => {
    const snapshot = buildLiveShapedGatewaySnapshot()
    const { index } = getRuntimeContractIndex({ snapshot })
    const catalog = buildModelCatalog({ env: {}, snapshot })
    const nb21Model = catalog.image.find((m) => m.id === 'nano-banana-2-1')
    assert.deepEqual(
      nb21Model.parameters.resolution.options.map((o) => o.value),
      ['1K', '2K', '4K'],
    )
    assert.equal(nb21Model.parameters.resolution.defaultValue, '2K')
    assert.equal(nb21Model.parameters.quality, undefined, 'internal transport alias quality must be isolated')
    assert.equal(index.get('nano-banana-2-1').operations[0].parameters.quality, undefined)

    const defaultPlan = guardSubmit(
      { model: 'nano-banana-2-1', group: 'default', operation: 'text_to_image', prompt: 'neon rain' },
      { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
    )
    assert.equal(defaultPlan.ok, true, defaultPlan.message)
    assert.deepEqual(defaultPlan.vendorPayload, {
      prompt: 'neon rain',
      aspect_ratio: 'auto',
      resolution: '2K',
      n: 1,
    })

    const ratios = ['auto', '1:1', '3:4', '16:9', '21:9', '1:8']
    fc.assert(
      fc.property(fc.constantFrom('1K', '2K', '4K', '1k', '2k', '4k'), fc.constantFrom(...ratios), (res, ratio) => {
        const plan = guardSubmit(
          {
            model: 'nano-banana-2-1',
            group: 'default',
            operation: 'text_to_image',
            prompt: 'cyberpunk alley',
            resolution: res,
            aspectRatio: ratio,
          },
          { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
        )
        assert.equal(plan.ok, true, `${res} ${ratio}: ${plan.message}`)
        assert.equal(plan.vendorPayload.resolution, res.toUpperCase())
        assert.equal(plan.vendorPayload.aspect_ratio, ratio)
        assert.equal('quality' in plan.vendorPayload, false)
        assert.equal('seed' in plan.vendorPayload, false)
      }),
      { seed: 705, numRuns: 24 },
    )

    // Sibling seedance-2-0 declares lowercase "4k" in Gateway Contract v2; preserve its exact casing
    const seedance20 = catalog.video.find((m) => m.id === 'seedance-2-0')
    assert.ok(seedance20?.parameters?.resolution?.options.some((o) => o.value === '4k'))
    assert.equal(seedance20?.parameters?.resolution?.options.some((o) => o.value === '4K'), false)
    const s20Plan = guardSubmit(
      { model: 'seedance-2-0', operation: 'text_to_video', prompt: 'aerial ocean', resolution: '4K', duration: 5 },
      { index, snapshot, seam: 'videoGenerate', outputType: 'video' },
    )
    assert.equal(s20Plan.ok, true, s20Plan.message)
    assert.equal(s20Plan.vendorPayload.resolution, '4k')

    // Sibling nano-banana-2-lite declares no resolution parameter (only output.sizes: ["1K"]):
    // omitting resolution must NOT inject undeclared vendor.resolution.
    const litePlan = guardSubmit(
      { model: 'nano-banana-2-lite', group: 'default', operation: 'text_to_image', prompt: 'simple icon' },
      { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
    )
    assert.equal(litePlan.ok, true, litePlan.message)
    assert.equal('resolution' in litePlan.vendorPayload, false)
    assert.equal(litePlan.vendorPayload.quality, 'medium')
    assert.equal(litePlan.vendorPayload.n, 1)
  })

  it('Defect 6 (gpt-image-2.6 & declared image parameters): forwards version, complexity, output_format, quality, background, and seed end-to-end through executeOmnimuxMedia', async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'p0-img-exec-'))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const snapshot = buildLiveShapedGatewaySnapshot()
    resetRuntimeContractIndexCache()
    setCurrentSnapshotResolver(() => ({ snapshot }))
    t.after(() => {
      setCurrentSnapshotResolver(null)
      resetRuntimeContractIndexCache()
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(home, { recursive: true, force: true })
    })

    const { index } = getRuntimeContractIndex({ snapshot })
    const catalog = buildModelCatalog({ env: {}, snapshot })
    const gpt26Catalog = catalog.image.find((m) => m.id === 'gpt-image-2.6')
    assert.deepEqual(gpt26Catalog.parameters.version.options.map((o) => o.value), ['flare', 'sunburst'])
    assert.deepEqual(gpt26Catalog.parameters.complexity.options.map((o) => o.value), ['low', 'medium', 'high'])
    assert.deepEqual(gpt26Catalog.parameters.outputFormat.options.map((o) => o.value), ['png', 'jpeg', 'webp'])

    fc.assert(
      fc.property(
        fc.constantFrom('flare', 'sunburst'),
        fc.constantFrom('low', 'medium', 'high'),
        fc.constantFrom('png', 'jpeg', 'webp'),
        fc.constantFrom('auto', 'low', 'medium', 'high', 'xhigh', 'max'),
        fc.constantFrom('1K', '2K', '4K'),
        fc.constantFrom('auto', '1:1', '16:9', '3:4'),
        (version, complexity, outputFormat, quality, resolution, aspectRatio) => {
          const plan = guardSubmit(
            {
              model: 'gpt-image-2.6',
              group: 'default',
              operation: 'text_to_image',
              prompt: 'editorial poster',
              version,
              complexity,
              outputFormat,
              quality,
              resolution,
              aspectRatio,
            },
            { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
          )
          assert.equal(plan.ok, true, plan.message)
          assert.equal(plan.vendorPayload.version, version)
          assert.equal(plan.vendorPayload.complexity, complexity)
          assert.equal(plan.vendorPayload.output_format, outputFormat)
          assert.equal(plan.vendorPayload.quality, quality)
          assert.equal(plan.vendorPayload.resolution, resolution)
          assert.equal(plan.vendorPayload.size, aspectRatio)
          assert.equal('aspect_ratio' in plan.vendorPayload, false)
        },
      ),
      { seed: 706, numRuns: 24 },
    )

    // Verify background and seed pass through on seedream-5-5 when supplied, and remain omitted when unsupplied
    const seedreamPlan = guardSubmit(
      {
        model: 'seedream-5-5',
        group: 'default',
        operation: 'text_to_image',
        prompt: 'product shot',
        size: '1.5K',
        background: 'transparent',
        seed: 42,
      },
      { index, snapshot, seam: 'imageGenerate', outputType: 'image' },
    )
    assert.equal(seedreamPlan.ok, true, seedreamPlan.message)
    assert.equal(seedreamPlan.vendorPayload.size, '1.5K')
    assert.equal(seedreamPlan.vendorPayload.background, 'transparent')
    assert.equal(seedreamPlan.vendorPayload.seed, 42)

    // End-to-end execution check through executeOmnimuxMedia -> HTTP JSON body
    const sentBodies = []
    await executeOmnimuxMedia('image', {
      model: 'gpt-image-2.6',
      group: 'default',
      operation: 'text_to_image',
      prompt: 'end to end gpt26',
      aspectRatio: '16:9',
      resolution: '2K',
      version: 'sunburst',
      complexity: 'low',
      quality: 'high',
      outputFormat: 'webp',
      dest: join(home, 'gpt26.png'),
      env: { OMNIMUX_API_KEY: 'sk-img-fixture' },
      fetcher: async (_url, init) => {
        sentBodies.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ data: [{ b64_json: 'cG5n' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    assert.equal(sentBodies.length, 1)
    assert.deepEqual(sentBodies[0], {
      model: 'gpt-image-2.6',
      prompt: 'end to end gpt26',
      size: '16:9',
      resolution: '2K',
      quality: 'high',
      version: 'sunburst',
      complexity: 'low',
      output_format: 'webp',
      n: 1,
    })

    // Mixed-pool failover on gpt-image-2.5 (economy -> default): economy accepts background/seed
    // while default (standardGptImage) must strip them from the remapped candidateInput
    const gptFailoverCalls = []
    await executeOmnimuxMedia('image', {
      model: 'gpt-image-2.5',
      group: 'economy',
      allowedGroups: ['economy', 'standard'],
      operation: 'text_to_image',
      prompt: 'failover check',
      aspectRatio: '1:1',
      background: 'transparent',
      seed: 7,
      dest: join(home, 'gpt25-failover.png'),
      env: { OMNIMUX_API_KEY: 'sk-img-fixture' },
      fetcher: async (_url, init) => {
        const group = new Headers(init.headers).get('X-Omnimux-Group')
        const body = JSON.parse(init.body)
        gptFailoverCalls.push({ group, body })
        if (group === 'gpt-image-2.5-economy') {
          return new Response(JSON.stringify({ error: { code: 'get_channel_failed', message: 'temporarily unavailable' } }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ data: [{ b64_json: 'cG5n' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    assert.equal(gptFailoverCalls.length, 2)
    assert.equal(gptFailoverCalls[0].group, 'gpt-image-2.5-economy')
    assert.equal(gptFailoverCalls[0].body.background, 'transparent')
    assert.equal(gptFailoverCalls[0].body.seed, 7)
    assert.equal(gptFailoverCalls[1].group, 'default')
    assert.equal('background' in gptFailoverCalls[1].body, false)
    assert.equal('seed' in gptFailoverCalls[1].body, false)

    const seedreamBodies = []
    await executeOmnimuxMedia('image', {
      model: 'seedream-5-5',
      group: 'default',
      operation: 'text_to_image',
      prompt: 'end to end seedream',
      size: '1.5K',
      background: 'transparent',
      seed: 99,
      dest: join(home, 'seedream.png'),
      env: { OMNIMUX_API_KEY: 'sk-img-fixture' },
      fetcher: async (_url, init) => {
        seedreamBodies.push(JSON.parse(init.body))
        return new Response(JSON.stringify({ data: [{ b64_json: 'cG5n' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    assert.equal(seedreamBodies.length, 1)
    assert.deepEqual(seedreamBodies[0], {
      model: 'seedream-5-5',
      prompt: 'end to end seedream',
      size: '1.5K',
      quality: 'medium',
      background: 'transparent',
      seed: 99,
      n: 1,
    })
  })
})
