import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  localParameterDefinitions,
  modelParameterSchema,
} from '../../gateway-parameters.js'
import {
  effectiveVideoOperations,
  OPENAI_VIDEO_OPERATIONS,
  OPENAI_VIDEO_PARAMETERS,
  transportConsumesSlot,
} from '../../gateway-effective-video.js'
import { hostLocalAssetsIfNeeded } from '../../../media/gateway-upload.js'
import { mapOmnimuxInput } from '../../../media/vendors/omnimux.js'
import { prepareReferencePayload } from '../../../reference-storage/prepare.js'
import { guardSubmit } from './guard.js'
import { loadAdapterProfiles } from '../schema.js'

const VIDEO_UPSCALE_CONTRACT = {
  model_id: 'test-video-upscale-std',
  schemaVersion: '2.0',
  family: 'video',
  gateway_protocol: 'openai_video',
  operations: [
    {
      id: 'video_upscale',
      executable: true,
      modeKind: 'video_upscale',
      inputs: [
        {
          slot: 'source_videos',
          type: 'video',
          role: 'source',
          required: true,
          min: 1,
          max: 1,
          allowedMimes: ['mp4', 'mov'],
          maxSizeMb: 200,
          maxDurationSec: 600,
        },
      ],
      parameters: [
        { name: 'resolution', type: 'enum', enum: ['720p', '1080p', '2k', '4k'] },
        { name: 'resolution_limit', type: 'integer', minimum: 128, maximum: 2160 },
        { name: 'fps', type: 'number', minimum: 15, maximum: 120 },
        { name: 'bitrate_level', type: 'enum', enum: ['low', 'medium', 'high'] },
        { name: 'bitrate', type: 'integer', minimum: 10, maximum: 150000 },
        { name: 'scene', type: 'enum', enum: ['common', 'ugc', 'short_series', 'aigc', 'old_film'] },
        { name: 'enhance_style', type: 'enum', enum: ['hd', 'natural'] },
      ],
      output: { type: 'video', formats: ['mp4'] },
    },
  ],
}

const IMAGE_UPSCALE_CONTRACT = {
  model_id: 'test-image-upscale',
  schemaVersion: '2.0',
  family: 'image',
  operations: [
    {
      id: 'image_upscale',
      executable: true,
      inputs: [
        {
          slot: 'reference_image',
          type: 'image',
          role: 'reference',
          required: true,
          min: 1,
          max: 14,
          allowedMimes: ['jpeg', 'png', 'webp'],
          maxSizeMb: 10,
        },
      ],
      parameters: [
        { name: 'resolution', type: 'enum', enum: ['2K', '4K', '8K'], default: '2K' },
        { name: 'output_format', type: 'enum', enum: ['png', 'jpeg'], default: 'png' },
      ],
      output: { type: 'image', formats: ['png', 'jpeg'], sizes: ['2K', '4K', '8K'] },
    },
  ],
}

function makeSnapshot(models) {
  return {
    source: 'test',
    fetchedAt: Date.now(),
    models: models.map((contract) => ({
      id: contract.model_id,
      displayName: contract.model_id,
      contract,
      groups: [{ id: 'default', wireGroup: 'default', enabled: true, available: true }],
    })),
  }
}

function makeIndex(contract) {
  const op = contract.operations[0]
  const parameters = localParameterDefinitions(op.parameters)
  const model = {
    id: contract.model_id,
    label: contract.model_id,
    family: contract.family,
    operations: [
      {
        id: op.id,
        gatewayProtocol: contract.gateway_protocol,
        output: { type: contract.family },
        inputs: op.inputs.map((inp) => ({
          slot: inp.slot,
          type: inp.type,
          role: inp.role,
          min: inp.min,
          max: inp.max,
          allowedMimes: inp.allowedMimes?.map((m) => (m.includes('/') ? m : `${inp.type}/${m}`)),
          maxSizeMb: inp.maxSizeMb,
          maxDurationSec: inp.maxDurationSec,
        })),
        parameters,
        listed: true,
        gatewaySource: true,
        research: { status: 'verified', evidence: ['test'] },
        implementation: { status: 'ready', profileId: contract.family === 'video' ? 'videoGenerate' : 'imageGenerate', seam: contract.family === 'video' ? 'videoGenerate' : 'imageGenerate' },
        execution: { status: 'stub', profileId: contract.family === 'video' ? 'videoGenerate' : 'imageGenerate', seam: contract.family === 'video' ? 'videoGenerate' : 'imageGenerate' },
      },
    ],
  }
  return {
    get: (id) => (id === model.id ? model : undefined),
    all: () => [model],
    profiles: loadAdapterProfiles(),
  }
}

test('gateway-parameters maps upscale snake_case keys and never synthesizes min defaults for resolutionLimit/fps/bitrate', () => {
  const defs = localParameterDefinitions(VIDEO_UPSCALE_CONTRACT.operations[0].parameters)
  assert.equal(defs.resolutionLimit.defaultValue, undefined)
  assert.equal(defs.fps.defaultValue, undefined)
  assert.equal(defs.bitrate.defaultValue, undefined)
  assert.deepEqual(defs.bitrateLevel.options.map((o) => o.value), ['low', 'medium', 'high'])
  assert.deepEqual(defs.enhanceStyle.options.map((o) => o.value), ['hd', 'natural'])
  assert.deepEqual(defs.scene.options.map((o) => o.value), ['common', 'ugc', 'short_series', 'aigc', 'old_film'])

  const projected = modelParameterSchema(VIDEO_UPSCALE_CONTRACT.operations, VIDEO_UPSCALE_CONTRACT)
  assert.equal(projected.resolutionLimit.type, 'integer')
  assert.equal(projected.fps.type, 'number')
  assert.equal(projected.bitrate.type, 'integer')
  assert.equal(projected.bitrateLevel.options.length, 3)
  assert.equal(projected.scene.options.length, 5)
  assert.equal(projected.enhanceStyle.options.length, 2)
})

test('gateway-effective-video allows video_upscale on openai_video with source video slot and upscale params', () => {
  assert.equal(OPENAI_VIDEO_OPERATIONS.has('video_upscale'), true)
  for (const key of ['resolutionLimit', 'fps', 'bitrateLevel', 'bitrate', 'scene', 'enhanceStyle']) {
    assert.equal(OPENAI_VIDEO_PARAMETERS.has(key), true, `${key} should be allowed`)
  }
  assert.equal(
    transportConsumesSlot({ id: 'video_upscale' }, 'openai_video', { type: 'video', role: 'source', max: 1 }),
    true,
  )
  assert.equal(
    transportConsumesSlot({ id: 'video_upscale' }, 'openai_video', { type: 'video', role: 'source', max: 2 }),
    false,
  )
  const projected = effectiveVideoOperations(
    { default: VIDEO_UPSCALE_CONTRACT.operations },
    loadAdapterProfiles(),
    VIDEO_UPSCALE_CONTRACT,
    (op, _local, _profiles, _family, opts) => ({
      operation: { ...op, gatewayProtocol: opts.gatewayProtocol, listed: true },
    }),
  )
  assert.equal(projected.default.length, 1)
  assert.equal(projected.default[0].id, 'video_upscale')
})

test('submit guard emits strict video_upscale wire payload (singular video_url, no operation/prompt) and rejects resolution+resolutionLimit', () => {
  const index = makeIndex(VIDEO_UPSCALE_CONTRACT)
  const snapshot = makeSnapshot([VIDEO_UPSCALE_CONTRACT])
  const baseReq = {
    capability: 'video',
    seam: 'videoGenerate',
    model: 'test-video-upscale-std',
    operation: 'video_upscale',
    prompt: 'should be ignored',
    video_url: 'https://cdn.example.test/clip.mp4',
    videoMeta: { mime: 'video/mp4', sizeBytes: 1024, durationSec: 5 },
    resolution: '4K',
    fps: 60,
    bitrateLevel: 'high',
    scene: 'aigc',
    enhanceStyle: 'hd',
  }
  const ok = guardSubmit(baseReq, { index, snapshot, requireListed: false, gatewayMembership: false })
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(ok.prompt, '')
  assert.deepEqual(ok.vendorPayload, {
    video_url: 'https://cdn.example.test/clip.mp4',
    resolution: '4k',
    fps: 60,
    bitrate_level: 'high',
    scene: 'aigc',
    enhance_style: 'hd',
  })
  assert.equal(Object.hasOwn(ok.vendorPayload, 'operation'), false)
  assert.equal(Object.hasOwn(ok.vendorPayload, 'prompt'), false)
  assert.equal(Object.hasOwn(ok.vendorPayload, 'video_urls'), false)
  const mappedVideo = mapOmnimuxInput('video', {
    prompt: 'should never be injected',
    operation: 'video_upscale',
    guardPlan: ok,
  })
  assert.equal(Object.hasOwn(mappedVideo, 'prompt'), false)

  const conflict = guardSubmit(
    { ...baseReq, resolutionLimit: 1080 },
    { index, snapshot, requireListed: false, gatewayMembership: false },
  )
  assert.equal(conflict.ok, false)
  assert.equal(conflict.details?.field, 'resolutionLimit')

  const defaultResContract = {
    ...VIDEO_UPSCALE_CONTRACT,
    model_id: 'test-video-upscale-default-res',
    operations: [
      {
        ...VIDEO_UPSCALE_CONTRACT.operations[0],
        parameters: [
          { name: 'resolution', type: 'enum', enum: ['720p', '1080p'], default: '720p' },
          { name: 'resolution_limit', type: 'integer', minimum: 128, maximum: 2160 },
        ],
      },
    ],
  }
  const limitOnly = guardSubmit(
    {
      capability: 'video',
      seam: 'videoGenerate',
      model: 'test-video-upscale-default-res',
      operation: 'video_upscale',
      video_url: 'https://cdn.example.test/clip.mp4',
      videoMeta: { mime: 'video/mp4', sizeBytes: 1024, durationSec: 5 },
      resolutionLimit: 1080,
    },
    { index: makeIndex(defaultResContract), snapshot: makeSnapshot([defaultResContract]), requireListed: false, gatewayMembership: false },
  )
  assert.equal(limitOnly.ok, true, JSON.stringify(limitOnly))
  assert.deepEqual(limitOnly.vendorPayload, {
    video_url: 'https://cdn.example.test/clip.mp4',
    resolution_limit: 1080,
  })
})

test('submit guard emits clean image_upscale wire payload (operation=image_upscale, uppercase resolution, output_format, no prompt/aspect_ratio/quality)', () => {
  const index = makeIndex(IMAGE_UPSCALE_CONTRACT)
  const snapshot = makeSnapshot([IMAGE_UPSCALE_CONTRACT])
  const ok = guardSubmit(
    {
      capability: 'image',
      seam: 'imageGenerate',
      model: 'test-image-upscale',
      operation: 'image_upscale',
      prompt: 'ignored prompt',
      aspectRatio: '16:9',
      quality: 'high',
      resolution: '4k',
      outputFormat: 'jpeg',
      references: [{ type: 'image', role: 'reference', pathOrUrl: 'https://cdn.example.test/pic.png', mime: 'image/png', sizeBytes: 1024 }],
    },
    { index, snapshot, requireListed: false, gatewayMembership: false },
  )
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(ok.prompt, '')
  assert.deepEqual(ok.vendorPayload, {
    operation: 'image_upscale',
    image: 'https://cdn.example.test/pic.png',
    resolution: '4K',
    output_format: 'jpeg',
  })
  assert.equal(Object.hasOwn(ok.vendorPayload, 'prompt'), false)
  assert.equal(Object.hasOwn(ok.vendorPayload, 'aspect_ratio'), false)
  assert.equal(Object.hasOwn(ok.vendorPayload, 'size'), false)
  assert.equal(Object.hasOwn(ok.vendorPayload, 'quality'), false)
  const mappedImage = mapOmnimuxInput('image', {
    prompt: 'should never be injected',
    operation: 'image_upscale',
    guardPlan: ok,
  })
  assert.equal(Object.hasOwn(mappedImage, 'prompt'), false)
})

test('hostLocalAssetsIfNeeded and prepareReferencePayload handle singular video_url', async () => {
  const remoteHosted = await hostLocalAssetsIfNeeded(
    { video_url: 'https://cdn.example.test/already-public.mp4' },
    { baseUrl: 'https://api.example.test', apiKey: 'test-key', fetcher: async () => { throw new Error('unexpected fetch') } },
  )
  assert.equal(remoteHosted.video_url, 'https://cdn.example.test/already-public.mp4')

  const scratch = mkdtempSync(join(tmpdir(), 'upscale-upload-'))
  const localVideo = join(scratch, 'clip.mp4')
  writeFileSync(localVideo, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))
  try {
    const localHosted = await hostLocalAssetsIfNeeded(
      { video_url: localVideo },
      {
        baseUrl: 'https://api.example.test',
        apiKey: 'test-key',
        fetcher: async (url) => {
          if (String(url).includes('/upload/presign')) {
            return new Response(JSON.stringify({ msg: 'not supported' }), { status: 404 })
          }
          return new Response(
            JSON.stringify({ data: { file_url: 'https://cdn.example.test/hosted-clip.mp4' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        },
      },
    )
    assert.equal(localHosted.video_url, 'https://cdn.example.test/hosted-clip.mp4')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }

  const prepared = await prepareReferencePayload(
    { video_url: '/tmp/local-clip.mp4' },
    {
      config: { enabled: true, endpoint: 'https://s3.example.test', bucket: 'test-bucket', region: 'us-east-1', publicBaseUrl: 'https://cdn.example.test', credentialId: '0123456789abcdef0123456789abcdef' },
      credentials: {
        resolve: async () => ({ value: 'dummy' }),
      },
      upload: async (source, opts) => {
        assert.equal(source, '/tmp/local-clip.mp4')
        return 'https://cdn.example.test/uploaded-clip.mp4'
      },
    },
  )
  assert.equal(prepared.video_url, 'https://cdn.example.test/uploaded-clip.mp4')
})
