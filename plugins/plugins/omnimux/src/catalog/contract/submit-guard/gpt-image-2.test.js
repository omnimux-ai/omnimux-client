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

test('gpt-image-2.6 gateway model maps aspect ratio verbatim to vendor.size and normalizes resolution without DALL-E pixels', () => {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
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
            { name: 'resolution', type: 'enum', enum: ['1K', '2K', '4K'], default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: ['auto', '1:1', '3:4', '16:9'], default: 'auto' },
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
            { name: 'resolution', type: 'enum', enum: ['1K', '2K', '4K'], default: '1K' },
            { name: 'aspect_ratio', type: 'enum', enum: ['auto', '1:1', '3:4', '16:9'], default: 'auto' },
            { name: 'n', type: 'integer', minimum: 1, maximum: 1, default: 1, fixed: 1 },
          ],
          output: { type: 'image', formats: ['png', 'jpeg', 'webp'], sizes: ['1K', '2K', '4K'] },
        },
      ],
    },
    contractPresent: true,
  })
  const runtime = getRuntimeContractIndex({ snapshot })

  const t2i = guardSubmit(
    {
      model: 'gpt-image-2.6',
      group: 'default',
      operation: 'text_to_image',
      prompt: 'character sheet',
      aspectRatio: '3:4',
      resolution: '2k',
    },
    { index: runtime.index, snapshot, seam: 'imageGenerate', outputType: 'image', requireListed: false },
  )
  assert.equal(t2i.ok, true, t2i.message)
  assert.equal(t2i.vendorPayload.size, '3:4')
  assert.equal(t2i.vendorPayload.resolution, '2K')
  assert.equal('aspect_ratio' in t2i.vendorPayload, false)
  assert.equal('quality' in t2i.vendorPayload, false)

  const i2i = guardSubmit(
    {
      model: 'gpt-image-2.6',
      group: 'default',
      operation: 'image_to_image',
      prompt: 'multi-view turnaround',
      aspectRatio: '16:9',
      assets: [{ type: 'image', role: 'reference', pathOrUrl: 'https://example.test/sheet.png', mimeType: 'image/png', sizeBytes: 1024 }],
    },
    { index: runtime.index, snapshot, seam: 'imageGenerate', outputType: 'image', requireListed: false },
  )
  assert.equal(i2i.ok, true, i2i.message)
  assert.equal(i2i.vendorPayload.size, '16:9')
  assert.equal(i2i.vendorPayload.image, 'https://example.test/sheet.png')
  assert.equal('quality' in i2i.vendorPayload, false)
})
