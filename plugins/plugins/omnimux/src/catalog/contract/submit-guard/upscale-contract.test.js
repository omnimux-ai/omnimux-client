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
import { gatewayContractModels } from '../../gateway-contract.js'
import { mergeRuntimeContractIndex } from '../../runtime-index.js'
import { hostLocalAssetsIfNeeded } from '../../../media/gateway-upload.js'
import { IMAGE_EDITS_PATH, mapOmnimuxInput, taskPathFor } from '../../../media/vendors/omnimux.js'
import { executeOmnimuxMedia } from '../../../media/execute.js'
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

const VOLC_IMAGE_UPSCALE_CONTRACT = {
  model_id: 'volc-image-upscale',
  schemaVersion: '2.0',
  family: 'image',
  endpoints: [
    { name: 'images_edits', method: 'POST', path: '/v1/images/edits' },
  ],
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
          max: 1,
          allowedMimes: ['image/jpeg', 'image/png', 'image/bmp'],
          maxSizeMb: 5,
        },
      ],
      parameters: [
        { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
      ],
      output: { type: 'image', formats: ['jpeg', 'png', 'bmp'] },
    },
  ],
}

test('gatewayContractModels and mergeRuntimeContractIndex project contract.endpoints and update contentFingerprint', () => {
  const localIndex = {
    byId: new Map(),
    contentFingerprint: 'local-fp',
    profiles: loadAdapterProfiles(),
    get: () => undefined,
    all: () => [],
  }
  const snapshotA = makeSnapshot([VOLC_IMAGE_UPSCALE_CONTRACT])
  snapshotA.models[0].enableGroups = ['default']
  const snapshotB = makeSnapshot([
    {
      ...VOLC_IMAGE_UPSCALE_CONTRACT,
      endpoints: [
        { name: 'images_generations', method: 'POST', path: '/v1/images/generations' },
        { name: 'images_edits', method: 'POST', path: '/v1/images/edits' },
      ],
    },
  ])
  snapshotB.models[0].enableGroups = ['default']

  const projected = gatewayContractModels(snapshotA, localIndex, localIndex.profiles)
  assert.deepEqual(projected.models.get('volc-image-upscale')?.endpoints, [
    { name: 'images_edits', method: 'POST', path: '/v1/images/edits' },
  ])

  const mergedA = mergeRuntimeContractIndex(localIndex, snapshotA)
  const mergedB = mergeRuntimeContractIndex(localIndex, snapshotB)
  assert.notEqual(mergedA.index.contentFingerprint, mergedB.index.contentFingerprint)
})

test('taskPathFor routes edits-only image models to images/edits while keeping dual-endpoint models on images/generations', () => {
  assert.equal(
    taskPathFor('image', 'custom-upscale-model', undefined, [
      { name: 'images_edits', method: 'POST', path: '/v1/images/edits' },
    ]),
    IMAGE_EDITS_PATH,
  )
  assert.equal(
    taskPathFor('image', 'nano-banana-3', undefined, [
      { name: 'images_generations', method: 'POST', path: '/v1/images/generations' },
      { name: 'images_edits', method: 'POST', path: '/v1/images/edits' },
    ]),
    'images/generations',
  )
  assert.equal(
    taskPathFor('image', 'volc-image-upscale', undefined, undefined),
    IMAGE_EDITS_PATH,
  )
  assert.equal(
    taskPathFor('image', 'volc-image-upscale', undefined, [
      { name: 'images_generations', method: 'POST', path: '/v1/images/generations' },
    ]),
    'images/generations',
  )
})

test('executeOmnimuxMedia routes volc-image-upscale to POST /v1/images/edits and handles synchronous image response without polling', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'volc-upscale-exec-'))
  const previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(scratch, 'dsh-home')
  const dest = join(scratch, 'upscaled.png')
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const requests = []
  const snapshot = {
    schemaVersion: 1,
    source: 'pricing',
    generatedAt: '2026-12-29T00:00:00Z',
    groups: { ratio: { default: 1 }, usable: { default: 'Default' }, auto: [] },
    models: [
      {
        id: 'volc-image-upscale',
        displayName: 'Volc Image Upscale',
        enableGroups: ['default'],
        defaultGroup: 'default',
        supportedEndpointTypes: ['openai'],
        billing: { mode: null, modelPrice: 0.01, modelRatio: null, quotaType: null, expr: null },
        contract: VOLC_IMAGE_UPSCALE_CONTRACT,
        contractPresent: true,
      },
    ],
  }
  const localIndex = {
    byId: new Map(),
    contentFingerprint: 'local-fp',
    profiles: loadAdapterProfiles(),
    get: () => undefined,
    all: () => [],
  }
  try {
    const result = await executeOmnimuxMedia('image', {
      model: 'volc-image-upscale',
      operation: 'image_upscale',
      prompt: 'must be suppressed',
      references: [
        {
          type: 'image',
          role: 'reference',
          pathOrUrl: 'https://cdn.example.test/portrait.png',
          mime: 'image/png',
          sizeBytes: 1024,
        },
      ],
      dest,
      snapshot,
      catalogIndex: localIndex,
      requireListed: true,
      env: { OMNIMUX_API_KEY: 'sk-mock-not-a-real-key-0000' },
      wait: false,
      fetcher: async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = init?.method ?? (typeof input === 'object' ? input.method : 'GET')
        requests.push({ url, method, body: init?.body })
        if (url === 'https://cdn.example.test/portrait.png' && method === 'GET') {
          return new Response(fakePng, { status: 200, headers: { 'content-type': 'image/png' } })
        }
        if (url.endsWith('/v1/images/edits')) {
          return new Response(
            JSON.stringify({
              created: 1766966400,
              data: [{ url: 'https://cdn.example.test/upscaled-2x.png' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === 'https://cdn.example.test/upscaled-2x.png') {
          return new Response(fakePng, { status: 200, headers: { 'content-type': 'image/png' } })
        }
        throw new Error(`unexpected fetch: ${method} ${url}`)
      },
    })

    assert.equal(result.mode, 'live')
    assert.equal(result.url, 'https://cdn.example.test/upscaled-2x.png')
    const submitRequests = requests.filter((req) => req.method === 'POST')
    assert.equal(submitRequests.length, 1)
    assert.equal(submitRequests[0].url.endsWith('/v1/images/edits'), true, submitRequests[0].url)
    const sentBody = JSON.parse(String(submitRequests[0].body))
    assert.equal(sentBody.model, 'volc-image-upscale')
    assert.equal(sentBody.operation, 'image_upscale')
    assert.equal(sentBody.image, 'https://cdn.example.test/portrait.png')
    assert.equal(Object.hasOwn(sentBody, 'prompt'), false)
    assert.equal(Object.hasOwn(sentBody, 'resolution'), false)
    assert.equal(Object.hasOwn(sentBody, 'output_format'), false)
    assert.equal(Object.hasOwn(sentBody, 'background'), false)
    assert.equal(requests.some((req) => req.method === 'GET' && req.url === 'https://cdn.example.test/upscaled-2x.png'), true)
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    rmSync(scratch, { recursive: true, force: true })
  }
})
