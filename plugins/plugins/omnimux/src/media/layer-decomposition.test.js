import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { guardSubmit } from '../catalog/contract/submit-guard/guard.js'
import { loadAdapterProfiles } from '../catalog/contract/schema.js'
import { localParameterDefinitions } from '../catalog/gateway-parameters.js'
import { executeOmnimuxImage } from './image.js'
import { pickMediaUrl, pickMediaUrls } from './vendors/omnimux.js'

const LAYER_MODEL_CONTRACT = {
  model_id: 'layer-model-test',
  schemaVersion: '2.0',
  family: 'image',
  operations: [
    {
      id: 'layer_decomposition',
      executable: true,
      inputs: [
        {
          slot: 'reference_image',
          type: 'image',
          role: 'reference',
          required: true,
          min: 1,
          max: 1,
          allowedMimes: ['png', 'jpeg', 'webp'],
          maxSizeMb: 10,
        },
      ],
      parameters: [
        { name: 'resolution', type: 'enum', enum: ['1K', '2K'], default: '1K' },
      ],
      output: { type: 'image', formats: ['png', 'webp'] },
    },
  ],
}

function makeSnapshot(models) {
  return {
    schemaVersion: 1,
    source: 'test',
    generatedAt: '2026-12-30T00:00:00Z',
    groups: { ratio: { default: 1 }, usable: { default: 'Default' }, auto: [] },
    models: models.map((contract) => ({
      id: contract.model_id,
      displayName: contract.model_id,
      enableGroups: ['default'],
      defaultGroup: 'default',
      supportedEndpointTypes: ['openai'],
      billing: { mode: null, modelPrice: 0.35, modelRatio: null, quotaType: null, expr: null },
      contract,
      contractPresent: true,
    })),
  }
}

function makeIndex(contract) {
  const op = contract.operations[0]
  const model = {
    id: contract.model_id,
    label: contract.model_id,
    family: contract.family,
    operations: [
      {
        id: op.id,
        output: { type: contract.family },
        inputs: op.inputs.map((inp) => ({
          slot: inp.slot,
          type: inp.type,
          role: inp.role,
          min: inp.min,
          max: inp.max,
          allowedMimes: inp.allowedMimes.map((m) => `image/${m}`),
          maxSizeMb: inp.maxSizeMb,
        })),
        parameters: localParameterDefinitions(op.parameters),
        listed: true,
        gatewaySource: true,
        research: { status: 'verified', evidence: ['test'] },
        implementation: { status: 'ready', profileId: 'imageGenerate', seam: 'imageGenerate' },
        execution: { status: 'stub', profileId: 'imageGenerate', seam: 'imageGenerate' },
      },
    ],
  }
  return {
    get: (id) => (id === model.id ? model : undefined),
    all: () => [model],
    byId: new Map([[model.id, model]]),
    contentFingerprint: 'layer-test-fp',
    profiles: loadAdapterProfiles(),
  }
}

describe('layer decomposition contract and multi-URL media outputs', () => {
  it('pickMediaUrls preserves order and deduplicates multi-layer provider envelopes', () => {
    const nested = {
      data: {
        data: {
          result_data: [
            { url: 'https://cdn.example/layer-1.png' },
            { url: 'https://cdn.example/layer-2.png' },
            { url: 'https://cdn.example/layer-1.png' },
            { url: 'https://cdn.example/layer-3.png' },
          ],
        },
      },
    }
    assert.deepEqual(pickMediaUrls(nested), [
      'https://cdn.example/layer-1.png',
      'https://cdn.example/layer-2.png',
      'https://cdn.example/layer-3.png',
    ])
    assert.equal(pickMediaUrl(nested), 'https://cdn.example/layer-1.png')

    const openAiRows = {
      data: [
        { url: 'https://cdn.example/a.png' },
        { b64_json: 'cG5nMg==' },
      ],
    }
    assert.deepEqual(pickMediaUrls(openAiRows), [
      'https://cdn.example/a.png',
      'data:image/png;base64,cG5nMg==',
    ])

    // Mixed fallback tiers must return only the highest-priority non-empty tier.
    const mixedProvider = {
      data: {
        data: {
          result_data: [{ url: 'https://cdn.example/real-1.png' }],
          results: [{ url: 'https://proxy.example/alias-1.png' }],
        },
        url: 'https://proxy.example/top-level.png',
      },
    }
    assert.deepEqual(pickMediaUrls(mixedProvider), ['https://cdn.example/real-1.png'])

    const mixedDirectAndArtifacts = {
      url: 'https://cdn.example/direct.png',
      data: [{ url: 'https://cdn.example/row-data.png' }],
      artifacts: [{ url: 'https://cdn.example/artifact.png' }],
    }
    assert.deepEqual(pickMediaUrls(mixedDirectAndArtifacts), ['https://cdn.example/direct.png'])
  })

  it('executeOmnimuxImage returns all deduplicated layer urls while writing layer 0 to dest', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-layers-'))
    const previousDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(dir, 'dsh-home')
    t.after(() => {
      if (previousDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousDshHome
      rmSync(dir, { recursive: true, force: true })
    })
    const dest = join(dir, 'layer-0.png')
    const snapshot = makeSnapshot([LAYER_MODEL_CONTRACT])
    const catalogIndex = makeIndex(LAYER_MODEL_CONTRACT)
    const result = await executeOmnimuxImage({
      model: 'layer-model-test',
      operation: 'layer_decomposition',
      prompt: 'split subject and background',
      resolution: '2K',
      references: [
        {
          type: 'image',
          role: 'reference',
          pathOrUrl: 'https://cdn.example/source.png',
          mime: 'image/png',
          sizeBytes: 1024,
        },
      ],
      dest,
      snapshot,
      catalogIndex,
      requireListed: true,
      env: { OMNIMUX_API_KEY: 'sk-test' },
      runtime: {
        async execute() {
          return {
            taskId: 'layer-task-1',
            outputs: [
              { type: 'image', url: 'https://cdn.example/layer-0.png' },
              { type: 'image', url: 'https://cdn.example/layer-1.png' },
              { type: 'image', url: 'https://cdn.example/layer-0.png' },
              { type: 'image', url: 'https://cdn.example/layer-2.png' },
            ],
          }
        },
      },
      fetcher: async (url) => {
        if (String(url) === 'https://cdn.example/source.png') {
          return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
        }
        assert.equal(String(url), 'https://cdn.example/layer-0.png')
        return new Response(Buffer.from('layer-0-bytes'), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
      },
    })
    assert.equal(result.mode, 'live')
    assert.equal(result.url, 'https://cdn.example/layer-0.png')
    assert.deepEqual(result.urls, [
      'https://cdn.example/layer-0.png',
      'https://cdn.example/layer-1.png',
      'https://cdn.example/layer-2.png',
    ])
    assert.equal(readFileSync(dest, 'utf8'), 'layer-0-bytes')
  })

  it('submit guard emits clean layer_decomposition payload with optional prompt and uppercase resolution', () => {
    const index = makeIndex(LAYER_MODEL_CONTRACT)
    const snapshot = makeSnapshot([LAYER_MODEL_CONTRACT])
    const plan = guardSubmit(
      {
        capability: 'image',
        seam: 'imageGenerate',
        model: 'layer-model-test',
        operation: 'layer_decomposition',
        prompt: 'separate person and chair',
        references: [
          {
            type: 'image',
            role: 'reference',
            pathOrUrl: 'https://cdn.example/source.png',
            mime: 'image/png',
            sizeBytes: 1024,
          },
        ],
        resolution: '2k',
      },
      { index, snapshot, requireListed: false, gatewayMembership: false },
    )
    assert.equal(plan.ok, true, JSON.stringify(plan))
    assert.equal(plan.vendorPayload.operation, 'layer_decomposition')
    assert.equal(plan.vendorPayload.resolution, '2K')
    assert.equal(plan.vendorPayload.prompt, 'separate person and chair')
  })
})
