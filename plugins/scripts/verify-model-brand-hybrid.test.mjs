import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizePricingPayload } from '../plugins/omnimux/src/catalog/cloud/snapshot.js'
import { buildModelCatalog } from '../plugins/omnimux/src/catalog/list.js'
import { parseCatalogToCascade } from '../plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js'
import { readCanvasCatalog } from '../plugins/omnimux-workflow/src/workflow/seam/canvasCatalog.ts'
import { buildFilteredModelOptions } from '../plugins/omnimux-workflow/src/shared/validation/operationUi.ts'
import { groupPickerCandidates } from '../plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/modelPickerCandidates.ts'

const here = dirname(fileURLToPath(import.meta.url))

describe('Cross-plugin hybrid model-brand contract (Hub -> Workflow seam)', () => {
  it('propagates unknown gateway brand_id end-to-end without gpt- prefix hijacking family or cascade menu group', () => {
    const pricingPayload = {
      success: true,
      brands: {
        openai: { id: 'openai', name: 'OpenAI' },
        bytedance: { id: 'bytedance', name: 'ByteDance' },
        'acme-labs': { id: 'acme-labs', name: 'Acme Labs', icon_path: 'M12 2L22 20H2Z' },
      },
      usable_group: { default: 'Default' },
      group_ratio: { default: 1 },
      data: [
        {
          model_name: 'gpt-acme-vision',
          display_name: 'Acme Vision',
          brand_id: 'acme-labs',
          brand_name: 'Acme Labs',
          enable_groups: ['default'],
          supported_endpoint_types: ['image'],
          billing_mode: 'per_call',
          model_price: 0.05,
          contract: {
            schemaVersion: '2.0',
            model_id: 'gpt-acme-vision',
            family: 'image',
            status: 'documented',
            execution_status: 'live',
            brand_id: 'acme-labs',
            brand_name: 'Acme Labs',
            operations: [
              {
                id: 'text_to_image',
                executable: true,
                output: { type: 'image' },
                inputs: [{ slot: 'prompt', type: 'text', required: true }],
              },
            ],
          },
        },
        {
          model_name: 'gpt-image-2.5',
          display_name: 'GPT Image 2.5',
          brand_id: 'openai',
          brand_name: 'OpenAI',
          enable_groups: ['default'],
          supported_endpoint_types: ['image'],
          billing_mode: 'per_call',
          model_price: 0.04,
          contract: {
            schemaVersion: '2.0',
            model_id: 'gpt-image-2.5',
            family: 'image',
            status: 'documented',
            execution_status: 'live',
            brand_id: 'openai',
            brand_name: 'OpenAI',
            operations: [
              {
                id: 'text_to_image',
                executable: true,
                output: { type: 'image' },
                inputs: [{ slot: 'prompt', type: 'text', required: true }],
              },
            ],
          },
        },
        {
          model_name: 'seedream-9-9',
          display_name: 'Seedream 9.9',
          brand_id: 'bytedance',
          brand_name: 'ByteDance',
          enable_groups: ['default'],
          supported_endpoint_types: ['image'],
          billing_mode: 'per_call',
          model_price: 0.03,
          contract: {
            schemaVersion: '2.0',
            model_id: 'seedream-9-9',
            family: 'image',
            status: 'documented',
            execution_status: 'live',
            brand_id: 'bytedance',
            brand_name: 'ByteDance',
            operations: [
              {
                id: 'text_to_image',
                executable: true,
                output: { type: 'image' },
                inputs: [{ slot: 'prompt', type: 'text', required: true }],
              },
            ],
          },
        },
      ],
    }

    const { snapshot } = normalizePricingPayload(pricingPayload, {
      generatedAt: '2026-11-24T00:00:00.000Z',
    })
    const hubCatalog = buildModelCatalog({
      snapshot,
      snapshotSource: 'remote',
      gatewayContracts: true,
    })

    const canvasCatalog = readCanvasCatalog((name) => {
      if (name === 'imageGenerate') return { execute: () => {} }
      if (name === 'modelCatalog') return { list: () => hubCatalog }
      return undefined
    })

    const filtered = buildFilteredModelOptions({
      catalog: canvasCatalog,
      outputType: 'image',
      allowUnassignedInputs: true,
    })
    const groups = groupPickerCandidates(filtered.options)

    const acmeGroup = groups.find((g) => g.id === 'acme-labs')
    const openaiGroup = groups.find((g) => g.id === 'openai')
    const seedreamGroup = groups.find((g) => g.id === 'seedream')

    assert.ok(acmeGroup, 'Acme Labs must remain its own group and never merge into OpenAI')
    assert.equal(acmeGroup.name, 'Acme Labs')
    assert.equal(acmeGroup.brandId, 'acme-labs')
    assert.equal(acmeGroup.brandIconPath, 'M12 2L22 20H2Z')
    assert.deepEqual(acmeGroup.rows.map((r) => r.id), ['gpt-acme-vision'])

    assert.ok(openaiGroup, 'OpenAI group must contain only OpenAI models')
    assert.equal(openaiGroup.name, 'OpenAI')
    assert.equal(openaiGroup.brandId, 'openai')
    assert.deepEqual(openaiGroup.rows.map((r) => r.id), ['gpt-image-2.5'])

    assert.ok(seedreamGroup, 'ByteDance Seedream product sub-family must remain intact')
    assert.equal(seedreamGroup.name, 'Seedream')
    assert.equal(seedreamGroup.brandId, 'bytedance')
    assert.deepEqual(seedreamGroup.rows.map((r) => r.id), ['seedream-9-9'])

    const mediaImageGroups = parseCatalogToCascade(hubCatalog.image)
    const mediaAcme = mediaImageGroups.find((g) => g.brandId === 'acme-labs')
    const mediaOpenai = mediaImageGroups.find((g) => g.brandId === 'openai')
    assert.ok(mediaAcme, 'MediaViewer cascade must keep unknown gateway brand acme-labs separate')
    assert.equal(mediaAcme.brandName, 'Acme Labs')
    assert.deepEqual(mediaAcme.models.map((m) => m.id), ['gpt-acme-vision'])
    assert.ok(mediaOpenai)
    assert.deepEqual(mediaOpenai.models.map((m) => m.id), ['gpt-image-2.5'])
  })

  it('groups happywan and wan-3.0 under single Wan family across Hub projection and Workflow picker', () => {
    const pricingPayload = {
      success: true,
      brands: {
        alibaba: { id: 'alibaba', name: 'Alibaba' },
      },
      usable_group: { default: 'Default' },
      group_ratio: { default: 1 },
      data: [
        {
          model_name: 'wan-3.0',
          display_name: 'Wan 3.0',
          brand_id: 'alibaba',
          brand_name: 'Alibaba',
          enable_groups: ['default'],
          supported_endpoint_types: ['video'],
          billing_mode: 'per_call',
          model_price: 0.1,
          contract: {
            schemaVersion: '2.0',
            model_id: 'wan-3.0',
            display_name: 'Wan 3.0',
            family: 'video',
            status: 'documented',
            execution_status: 'live',
            brand_id: 'alibaba',
            brand_name: 'Alibaba',
            operations: [
              {
                id: 'text_to_video',
                executable: true,
                output: { type: 'video' },
                inputs: [{ slot: 'prompt', type: 'text', required: true }],
              },
            ],
          },
        },
        {
          model_name: 'happywan',
          display_name: 'HappyWan',
          brand_id: 'alibaba',
          brand_name: 'Alibaba',
          enable_groups: ['default'],
          supported_endpoint_types: ['video'],
          billing_mode: 'per_call',
          model_price: 0.08,
          contract: {
            schemaVersion: '2.0',
            model_id: 'happywan',
            display_name: 'HappyWan',
            family: 'video',
            status: 'documented',
            execution_status: 'live',
            brand_id: 'alibaba',
            brand_name: 'Alibaba',
            operations: [
              {
                id: 'text_to_video',
                executable: true,
                output: { type: 'video' },
                inputs: [{ slot: 'prompt', type: 'text', required: true }],
              },
              {
                id: 'end_frame',
                executable: true,
                output: { type: 'video' },
                inputs: [
                  { slot: 'prompt', type: 'text', required: true },
                  { slot: 'last_frame', type: 'image', required: true },
                ],
              },
            ],
          },
        },
      ],
    }

    const { snapshot } = normalizePricingPayload(pricingPayload, {
      generatedAt: '2026-12-08T00:00:00.000Z',
    })
    const hubCatalog = buildModelCatalog({
      snapshot,
      snapshotSource: 'remote',
      gatewayContracts: true,
    })

    const wanRow = hubCatalog.models.find((r) => r.id === 'wan-3.0')
    const happywanRow = hubCatalog.models.find((r) => r.id === 'happywan')
    assert.ok(wanRow, 'wan-3.0 must exist in Hub catalog')
    assert.ok(happywanRow, 'happywan must exist in Hub catalog')
    assert.equal(wanRow.family, 'wan')
    assert.equal(happywanRow.family, 'wan', 'happywan under alibaba must project to wan family')
    assert.equal(happywanRow.familyLabel, 'Wan')
    assert.equal(happywanRow.brandId, 'alibaba')

    const videoHappywanRow = hubCatalog.video.find((r) => r.id === 'happywan')
    assert.ok(videoHappywanRow, 'happywan must appear in Hub video bucket')
    assert.equal(videoHappywanRow.family, 'wan')

    const canvasCatalog = readCanvasCatalog((name) => {
      if (name === 'videoGenerate') return { execute: () => {} }
      if (name === 'modelCatalog') return { list: () => hubCatalog }
      return undefined
    })

    const filtered = buildFilteredModelOptions({
      catalog: canvasCatalog,
      outputType: 'video',
      allowUnassignedInputs: true,
    })
    const groups = groupPickerCandidates(filtered.options)
    const wanGroups = groups.filter((g) => g.name === 'Wan')
    assert.equal(wanGroups.length, 1, 'wan-3.0 and happywan must merge under a single Wan picker group')
    assert.equal(wanGroups[0].brandId, 'alibaba')
    assert.deepEqual(wanGroups[0].rows.map((r) => r.id).sort(), ['happywan', 'wan-3.0'])

    const mediaGroups = parseCatalogToCascade([
      ...hubCatalog.video,
      { id: 'happywan-legacy', label: 'HappyWan Legacy', family: 'alibaba', brandId: 'alibaba' },
    ])
    const mediaWanGroups = mediaGroups.filter((g) => g.brandName === 'Wan')
    assert.equal(mediaWanGroups.length, 1, 'MediaViewer cascade must merge happywan and wan-3.0 under one Wan group')
    assert.equal(mediaWanGroups[0].brandId, 'wan')
    assert.deepEqual(
      mediaWanGroups[0].models.map((m) => m.id).sort(),
      ['happywan', 'happywan-legacy', 'wan-3.0'],
    )

    const manifest = JSON.parse(
      readFileSync(join(here, '../plugins/omnimux/assets/brands/manifest.json'), 'utf8'),
    )
    assert.ok(manifest.brands.alibaba.models.includes('happywan'))
    const alibabaRule = manifest.rules.find((r) => r.brand === 'alibaba')
    assert.ok(alibabaRule && new RegExp(alibabaRule.pattern, 'i').test('happywan'))
  })
})
