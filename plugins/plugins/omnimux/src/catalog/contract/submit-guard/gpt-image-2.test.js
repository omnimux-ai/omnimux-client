import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getContractIndex,
  loadAdapterProfiles,
  verifyNoConcretePixels,
  verifyParameterDispatchClosure,
} from '../index.js'
import { readBundledSnapshot } from '../../cloud/bundled.js'
import { getRuntimeContractIndex } from '../../runtime-index.js'
import { guardSubmit, mapOpenAiImageSize } from './index.js'
import { mapOmnimuxInput } from '../../../media/vendors/omnimux.js'

// #1751: the former `gpt-image-2` id left the contract universe; its successor on
// the shelf is `gpt-image-2.5`, which keeps the identical OpenAI size/quality mapping.
const canonical = 'gpt-image-2.5'
const index = getContractIndex()
const profiles = loadAdapterProfiles()

test('mapOpenAiImageSize matrix verification', () => {
  // 1:1 + 1K ➜ 1024x1024
  assert.deepEqual(mapOpenAiImageSize('1:1', '1K'), { size: '1024x1024' })
  // 1:1 + 2K ➜ 1024x1024, quality: hd
  assert.deepEqual(mapOpenAiImageSize('1:1', '2K'), { size: '1024x1024', quality: 'hd' })

  // 16:9 + 1K/2K ➜ 1792x1024
  assert.deepEqual(mapOpenAiImageSize('16:9', '1K'), { size: '1792x1024' })
  assert.deepEqual(mapOpenAiImageSize('16:9', '2K'), { size: '1792x1024' })

  // 9:16 + 1K/2K ➜ 1024x1792 (critical!)
  assert.deepEqual(mapOpenAiImageSize('9:16', '1K'), { size: '1024x1792' })
  assert.deepEqual(mapOpenAiImageSize('9:16', '2K'), { size: '1024x1792' })

  // 横屏聚类 (4:3, 21:9) ➜ 1792x1024
  assert.deepEqual(mapOpenAiImageSize('4:3', '1K'), { size: '1792x1024' })
  assert.deepEqual(mapOpenAiImageSize('21:9', '2K'), { size: '1792x1024' })

  // 竖屏聚类 (3:4, 2:3) ➜ 1024x1792
  assert.deepEqual(mapOpenAiImageSize('3:4', '1K'), { size: '1024x1792' })
  assert.deepEqual(mapOpenAiImageSize('2:3', '2K'), { size: '1024x1792' })

  // auto ➜ 1792x1024
  assert.deepEqual(mapOpenAiImageSize('auto', '2K'), { size: '1792x1024' })
})

test('gpt-image-2.5 guardSubmit maps size & quality across aspect ratios and resolutions', () => {
  const testCases = [
    {
      aspectRatio: '9:16',
      resolution: '1K',
      expectedSize: '1024x1792',
      expectedQuality: 'standard',
    },
    {
      aspectRatio: '9:16',
      resolution: '2K',
      expectedSize: '1024x1792',
      expectedQuality: 'standard',
    },
    {
      aspectRatio: '16:9',
      resolution: '1K',
      expectedSize: '1792x1024',
      expectedQuality: 'standard',
    },
    {
      aspectRatio: '16:9',
      resolution: '2K',
      expectedSize: '1792x1024',
      expectedQuality: 'standard',
    },
    {
      aspectRatio: '1:1',
      resolution: '1K',
      expectedSize: '1024x1024',
      expectedQuality: 'standard',
    },
    {
      aspectRatio: '1:1',
      resolution: '2K',
      expectedSize: '1024x1024',
      expectedQuality: 'hd',
    },
    {
      aspectRatio: 'auto',
      resolution: '2K',
      expectedSize: '1792x1024',
      expectedQuality: 'standard',
    },
  ]

  for (const tc of testCases) {
    const plan = guardSubmit(
      {
        model: canonical,
        operation: 'text_to_image',
        prompt: 'a futuristic city skyline',
        aspectRatio: tc.aspectRatio,
        resolution: tc.resolution,
      },
      { index, seam: 'imageGenerate', outputType: 'image' },
    )

    assert.equal(plan.ok, true, `Failed for ${tc.aspectRatio} + ${tc.resolution}: ${plan.message}`)
    assert.equal(plan.vendorPayload.size, tc.expectedSize)
    assert.equal(plan.vendorPayload.quality, tc.expectedQuality)
    // 严禁向 vendor 注入 aspect_ratio
    assert.equal('aspect_ratio' in plan.vendorPayload, false, 'aspect_ratio must NOT be injected into vendorPayload')
    assert.equal(plan.vendorPayload.prompt, 'a futuristic city skyline')
  }
})

test('gpt-image-2.5 respects user-specified quality override', () => {
  const plan = guardSubmit(
    {
      model: canonical,
      operation: 'text_to_image',
      prompt: 'a cozy mountain cabin',
      aspectRatio: '1:1',
      resolution: '2K',
      quality: 'standard',
    },
    { index, seam: 'imageGenerate', outputType: 'image' },
  )

  assert.equal(plan.ok, true, plan.message)
  assert.equal(plan.vendorPayload.size, '1024x1024')
  assert.equal(plan.vendorPayload.quality, 'standard')
  assert.equal('aspect_ratio' in plan.vendorPayload, false)
})

test('mapOmnimuxInput retains size and quality from guardPlan.vendorPayload', () => {
  const input = mapOmnimuxInput('image', {
    prompt: 'test prompt',
    guardPlan: {
      vendorPayload: {
        prompt: 'test prompt',
        size: '1024x1792',
        quality: 'hd',
      },
    },
  })

  assert.equal(input.size, '1024x1792')
  assert.equal(input.quality, 'hd')
  assert.equal(input.prompt, 'test prompt')
})

test('CI lint: verifyNoConcretePixels catches physical pixel hardcoding', () => {
  const fakeIndex = {
    all: () => [
      {
        id: 'fake-model',
        sourceFile: 'fake.yaml',
        parameters: {
          resolution: {
            options: [{ value: '1024x1024', label: '1K' }],
            defaultValue: '1024x1024',
          },
        },
      },
    ],
  }

  const issues = verifyNoConcretePixels(fakeIndex)
  assert.ok(issues.length >= 1)
  assert.ok(issues.some((i) => i.code === 'parameter_concrete_pixels_forbidden'))
})

test('CI lint: verifyParameterDispatchClosure catches unregistered parameters in live models', () => {
  const fakeIndex = {
    all: () => [
      {
        id: 'fake-live-model',
        sourceFile: 'fake.yaml',
        execution: { status: 'live', profileId: 'imageGenerate' },
        parameters: {
          unregisteredParam: {
            options: [{ value: 'foo', label: 'Foo' }],
          },
        },
      },
    ],
  }

  const issues = verifyParameterDispatchClosure(fakeIndex, profiles)
  assert.ok(issues.length >= 1)
  assert.ok(issues.some((i) => i.code === 'parameter_dispatch_closure_missing'))
})

test('#598 property: admitted gpt-image-2.6 ratios pass through to vendor.size and resolution spelling is canonical', () => {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  const aspectRatios = ['auto', '1:1', '3:4', '16:9']
  const resolutions = ['1K', '2K', '4K']
  snapshot.models.push({
    id: 'gpt-image-2.6',
    displayName: 'gpt-image-2.6',
    enableGroups: ['default'],
    defaultGroup: 'default',
    groupOrder: ['default'],
    supportedEndpointTypes: ['image-generation', 'openai'],
    billing: { mode: 'tiered_expr', modelPrice: 0, modelRatio: 0, quotaType: 0 },
    contract: {
      model_id: 'gpt-image-2.6',
      schemaVersion: '2.0',
      contractVersion: '1df0b225b5db4dae',
      execution_status: 'live',
      family: 'image',
      brand_id: 'openai',
      brand_name: 'OpenAI',
      status: 'documented',
      basis: 'line_restricted',
      operation_ids: ['text_to_image', 'image_to_image'],
      operations: [
        {
          id: 'text_to_image',
          executable: true,
          inputs: [{ slot: 'prompt', type: 'text', required: true }],
          parameters: [
            { name: 'resolution', type: 'enum', enum: resolutions, default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: aspectRatios, default: 'auto' },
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
            { name: 'resolution', type: 'enum', enum: resolutions, default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: aspectRatios, default: 'auto' },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
          ],
          output: { type: 'image', formats: ['png', 'jpeg', 'webp'], sizes: ['1K', '2K', '4K'] },
        },
      ],
    },
    contractPresent: true,
  })
  const runtime = getRuntimeContractIndex({ snapshot })
  const reference = { type: 'image', role: 'reference', pathOrUrl: 'https://example.test/sheet.png', mimeType: 'image/png', sizeBytes: 1024 }
  const cases = [
    ['text_to_image', '3:4', '2k'],
    ['image_to_image', '16:9', undefined],
    ...['text_to_image', 'image_to_image'].flatMap((operation) =>
      aspectRatios.flatMap((ratio) =>
        [...resolutions, ...resolutions.map((value) => value.toLowerCase())].map((value) => [operation, ratio, value]))),
  ]
  for (const [operation, aspectRatio, resolution] of cases) {
    const plan = guardSubmit({
      model: 'gpt-image-2.6',
      group: 'default',
      operation,
      prompt: 'character sheet',
      aspectRatio,
      resolution,
      ...(operation === 'image_to_image' ? { assets: [reference] } : {}),
    }, { index: runtime.index, snapshot, seam: 'imageGenerate', outputType: 'image', requireListed: false })
    const input = `${operation} ${aspectRatio} ${resolution}`
    assert.equal(plan.ok, true, `${input}: ${plan.message}`)
    assert.equal(plan.vendorPayload.size, aspectRatio, input)
    assert.equal(plan.vendorPayload.resolution, resolution?.toUpperCase() ?? '1K', input)
    assert.equal(plan.vendorPayload.image, operation === 'image_to_image' ? reference.pathOrUrl : undefined, input)
    assert.equal('aspect_ratio' in plan.vendorPayload, false, input)
    assert.equal('quality' in plan.vendorPayload, false, input)
  }
})
