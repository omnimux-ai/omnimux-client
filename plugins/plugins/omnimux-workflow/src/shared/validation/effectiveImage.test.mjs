import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after, describe, it } from 'node:test'
import { buildSync } from 'esbuild'
import { narrowCatalogByRouting, resolveEffectiveImageGroup } from './lineConstraints.ts'
import { resolveCanvasSubmission, resolveExecutorSubmission } from '../../workflow/seam/submitGuard.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const tempDir = mkdtempSync(join(tmpdir(), 'omnimux-effective-image-'))
after(() => rmSync(tempDir, { recursive: true, force: true }))
const bundlePath = join(tempDir, 'runtime.mjs')
buildSync({
  stdin: {
    contents: [
      "export { resolveEffectiveImageParams } from '../../canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';",
      "export { buildChannelContract, deriveChannelBaseConstraints, reconcileParamsWithContract } from '../../canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.ts';",
      "export { buildCanvasErrorLineSwitchPatch } from '../../canvas/editor/components/MaterialNode/switchLinePlan.ts';",
    ].join('\n'),
    resolveDir: here,
    sourcefile: 'runtime.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
})
const {
  resolveEffectiveImageParams,
  buildChannelContract,
  deriveChannelBaseConstraints,
  reconcileParamsWithContract,
  buildCanvasErrorLineSwitchPatch,
} = await import(pathToFileURL(bundlePath).href)

const VERSION = 'abcdef0123456789'

function makeCatalog() {
  const stdGroup = {
    id: 'default',
    label: '标准版',
    wireGroup: 'default',
    default: true,
    enabled: true,
    effectiveVersion: VERSION,
    effectiveOperations: [
      {
        id: 'text_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [{ slot: 'prompt', type: 'text', required: true }],
        parameters: {
          aspectRatio: {
            options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
            defaultValue: 'auto',
          },
          resolution: {
            options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
            defaultValue: '1K',
          },
        },
      },
      {
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [
          { slot: 'prompt', type: 'text', required: true },
          { slot: 'reference_image', type: 'image', role: 'reference', required: true, min: 1, max: 16 },
        ],
        parameters: {
          aspectRatio: {
            options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
            defaultValue: 'auto',
          },
          resolution: {
            options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
            defaultValue: '1K',
          },
        },
      },
    ],
  }

  const ecoGroup = {
    id: 'gpt-image-2.6-eco',
    label: '经济版',
    wireGroup: 'gpt-image-2.6-eco',
    enabled: true,
    effectiveVersion: VERSION,
    effectiveOperations: [
      {
        id: 'text_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [{ slot: 'prompt', type: 'text', required: true }],
        parameters: {
          aspectRatio: {
            options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
            defaultValue: 'auto',
          },
          resolution: {
            options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }],
            defaultValue: '1K',
          },
        },
      },
      {
        id: 'image_to_image',
        listed: true,
        output: { type: 'image' },
        inputs: [
          { slot: 'prompt', type: 'text', required: true },
          { slot: 'reference_image', type: 'image', role: 'reference', required: true, min: 1, max: 4 },
        ],
        parameters: {
          aspectRatio: {
            options: [{ value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
            defaultValue: '1:1',
          },
          resolution: {
            options: [{ value: '2K', label: '2K' }],
            defaultValue: '2K',
          },
        },
      },
    ],
  }

  const model = {
    id: 'gpt-image-2.6',
    label: 'GPT Image 2.6',
    visible: true,
    selectable: true,
    executionStatus: 'ready',
    effectiveImageVersion: VERSION,
    parameters: {
      aspectRatio: {
        options: [{ value: 'auto', label: '自适应' }, { value: '1:1', label: '1:1' }, { value: '16:9', label: '16:9' }],
        defaultValue: 'auto',
      },
      resolution: {
        options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }],
        defaultValue: '1K',
      },
    },
    operations: stdGroup.effectiveOperations,
    channelGroups: [stdGroup, ecoGroup],
  }

  return {
    source: 'omnimux',
    defaults: { image: 'gpt-image-2.6' },
    text: [],
    video: [],
    audio: [],
    image: [{ ...model }],
    models: [model],
  }
}

describe('workflow effective_image narrowing and reconciliation', () => {
  it('resolveEffectiveImageGroup falls back to default line when routing is omitted and ignores BYOK', () => {
    const catalog = makeCatalog()
    const def = resolveEffectiveImageGroup(catalog, 'gpt-image-2.6', undefined)
    assert.equal(def?.group.id, 'default')

    const byok = resolveEffectiveImageGroup(catalog, 'gpt-image-2.6', { sourceType: 'byok', channelGroupId: 'byok-openai' })
    assert.equal(byok, null)
  })

  it('narrowCatalogByRouting clears flat parameters and hides auto on economy image_to_image', () => {
    const catalog = makeCatalog()
    const ecoRouting = { strategy: 'auto', allowedGroups: ['gpt-image-2.6-eco'] }
    const narrowed = narrowCatalogByRouting(catalog, 'gpt-image-2.6', ecoRouting)
    const ecoModel = narrowed.models.find((m) => m.id === 'gpt-image-2.6')
    assert.equal(ecoModel.effectiveImageProjection, true)
    assert.deepEqual(ecoModel.parameters, {})
    assert.deepEqual(narrowed.image[0].parameters, {})

    const effective = resolveEffectiveImageParams({
      params: { model: 'gpt-image-2.6', operation: 'image_to_image', aspectRatio: 'auto', resolution: '1K', routing: ecoRouting },
      schema: undefined,
      modelItem: narrowed.image[0],
      catalog: narrowed,
    })
    assert.deepEqual(effective.schema.aspectRatio.options.map((o) => o.value), ['1:1', '16:9'])
    assert.equal(effective.aspectRatio, '1:1')
    assert.deepEqual(effective.schema.resolution.options.map((o) => o.value), ['2K'])
    assert.equal(effective.resolution, '2K')
  })

  it('deriveChannelBaseConstraints + switchLinePlan reconcile auto -> 1:1 when switching to economy', () => {
    const catalog = makeCatalog()
    const model = catalog.models[0]
    const ecoGroup = model.channelGroups[1]
    const base = deriveChannelBaseConstraints(model, 'image_to_image', ecoGroup)
    assert.deepEqual(base.supportedAspectRatios, ['1:1', '16:9'])
    assert.equal(base.defaultAspectRatio, '1:1')
    assert.deepEqual(base.supportedResolutions, ['2K'])
    assert.equal(base.maxReferenceImages, 4)

    const contract = buildChannelContract('gpt-image-2.6', ecoGroup, undefined, base)
    const reconciled = reconcileParamsWithContract({ model: 'gpt-image-2.6', aspectRatio: 'auto', resolution: '1K' }, contract)
    assert.equal(reconciled.nextParams.aspectRatio, '1:1')
    assert.equal(reconciled.nextParams.resolution, '2K')

    const switched = buildCanvasErrorLineSwitchPatch({
      catalog,
      targetGroupId: 'gpt-image-2.6-eco',
      nodeData: {
        materialType: 'image',
        status: 'failed',
        params: {
          model: 'gpt-image-2.6',
          operation: 'image_to_image',
          aspectRatio: 'auto',
          resolution: '4K',
          routing: { strategy: 'auto', allowedGroups: ['default'] },
        },
      },
    })
    assert.equal(switched?.params.aspectRatio, '1:1')
    assert.equal(switched?.params.resolution, '2K')
  })

  it('resolveCanvasSubmission rejects auto on economy image_to_image and accepts 1:1', () => {
    const catalog = makeCatalog()
    const ref = {
      type: 'image',
      role: 'reference',
      targetSlot: 'reference_image',
      pathOrUrl: 'https://media.example.test/ref.png',
      sourceNodeId: 'img-1',
      edgeId: 'e-1',
      mimeType: 'image/png',
      sizeBytes: 128,
    }
    assert.throws(() => resolveCanvasSubmission({
      capability: 'image',
      model: 'gpt-image-2.6',
      operation: 'image_to_image',
      prompt: 'edit',
      aspectRatio: 'auto',
      resolution: '2K',
      allowedGroups: ['gpt-image-2.6-eco'],
      references: [ref],
      dest: '/tmp/out.png',
    }, catalog), /parameter_unsupported|不支持值/)

    const ok = resolveCanvasSubmission({
      capability: 'image',
      model: 'gpt-image-2.6',
      operation: 'image_to_image',
      prompt: 'edit',
      aspectRatio: '1:1',
      resolution: '2K',
      allowedGroups: ['gpt-image-2.6-eco'],
      references: [ref],
      dest: '/tmp/out.png',
    }, catalog)
    assert.equal(ok.aspectRatio, '1:1')
  })

  it('invalid effectiveImageVersion and conflicting/multi-group selectors fail closed', () => {
    const catalog = makeCatalog()
    const invalidCatalog = structuredClone(catalog)
    invalidCatalog.models[0].effectiveImageVersion = 'invalid'
    const invalidSel = resolveEffectiveImageGroup(invalidCatalog, 'gpt-image-2.6', undefined)
    assert.ok(invalidSel && !invalidSel.group)
    const invalidNarrow = narrowCatalogByRouting(invalidCatalog, 'gpt-image-2.6', undefined)
    assert.deepEqual(invalidNarrow.models[0].operations, [])

    const multiSel = resolveEffectiveImageGroup(catalog, 'gpt-image-2.6', { allowedGroups: ['default', 'gpt-image-2.6-eco'] })
    assert.ok(multiSel && !multiSel.group)
    assert.throws(() => resolveExecutorSubmission({
      capability: 'image',
      model: 'gpt-image-2.6',
      prompt: 'edit',
      allowedGroups: ['default', 'gpt-image-2.6-eco'],
      dest: '/tmp/out.png',
    }, catalog), /line_selection_required|请选择当前可用的生成线路/)
  })

  it('switchLinePlan infers implicit image_to_image from active slotBindings when operation is omitted', () => {
    const catalog = makeCatalog()
    const switched = buildCanvasErrorLineSwitchPatch({
      catalog,
      targetGroupId: 'gpt-image-2.6-eco',
      nodeData: {
        materialType: 'image',
        status: 'failed',
        slotBindings: {
          reference_image: [{ edgeId: 'e1', sourceNodeId: 'n1', use: 'active' }],
        },
        params: {
          model: 'gpt-image-2.6',
          aspectRatio: 'auto',
          resolution: '4K',
          routing: { strategy: 'auto', allowedGroups: ['default'] },
        },
      },
    })
    assert.equal(switched?.params.aspectRatio, '1:1')
    assert.equal(switched?.params.resolution, '2K')

    const textOnly = buildCanvasErrorLineSwitchPatch({
      catalog,
      targetGroupId: 'gpt-image-2.6-eco',
      nodeData: {
        materialType: 'image',
        status: 'failed',
        slotBindings: {
          prompt: [{ edgeId: 'e-text', sourceNodeId: 't1', use: 'active' }],
        },
        params: {
          model: 'gpt-image-2.6',
          aspectRatio: 'auto',
          resolution: '2K',
          routing: { strategy: 'auto', allowedGroups: ['default'] },
        },
      },
    })
    assert.equal(textOnly?.params.aspectRatio, 'auto')
  })

  it('resolveExecutorSubmission narrows image catalog before inferring omitted operation', () => {
    const catalog = makeCatalog()
    catalog.models[0].channelGroups[1].effectiveOperations = [
      catalog.models[0].channelGroups[1].effectiveOperations[0], // text_to_image only
    ]
    const ref = {
      type: 'image',
      role: 'reference',
      targetSlot: 'reference_image',
      pathOrUrl: 'https://media.example.test/ref.png',
      sourceNodeId: 'img-1',
      edgeId: 'e-1',
      mimeType: 'image/png',
      sizeBytes: 128,
    }
    assert.throws(() => resolveExecutorSubmission({
      capability: 'image',
      model: 'gpt-image-2.6',
      prompt: 'edit',
      aspectRatio: '1:1',
      allowedGroups: ['gpt-image-2.6-eco'],
      references: [ref],
      dest: '/tmp/out.png',
    }, catalog), /role_conflict|operation_incompatible|operation-not-allowed|不存在|不支持|无法/)
  })
})
