import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizePricingPayload } from './cloud/snapshot.js'
import { getRuntimeContractIndex } from './runtime-index.js'
import { projectChannelGroups, projectRow } from './project.js'
import { guardSubmit } from './contract/submit-guard/index.js'

const RATIO_ENUM = ['auto', '1:1', '3:2', '2:3', '16:9', '9:16']
const PIXEL_ENUM = ['1:1', '3:2', '2:3', '16:9', '9:16']

function imageOp(id, aspectValues, aspectDefault, resolutions = ['1K', '2K', '4K'], maxRefs = 16) {
  const inputs = [{ slot: 'prompt', type: 'text', required: true }]
  if (id === 'image_to_image') {
    inputs.push({ slot: 'reference_image', type: 'image', role: 'reference', required: true, min: 1, max: maxRefs })
  }
  return {
    id,
    executable: true,
    inputs,
    parameters: [
      { name: 'aspect_ratio', type: 'enum', enum: aspectValues, default: aspectDefault },
      { name: 'resolution', type: 'enum', enum: resolutions, default: resolutions[0] },
      { name: 'n', type: 'integer', fixed: 1, default: 1 },
    ],
    output: { type: 'image', sizes: resolutions },
  }
}

function buildPayload({ includeEmptyGroup = false, includeLegacyGroup = false, malformedEffectiveImage = false } = {}) {
  const groups = {
    default: [
      imageOp('text_to_image', RATIO_ENUM, 'auto'),
      imageOp('image_to_image', RATIO_ENUM, 'auto'),
    ],
    'gpt-image-2.6-eco': [
      imageOp('text_to_image', RATIO_ENUM, 'auto'),
      imageOp('image_to_image', PIXEL_ENUM, '1:1', ['1K', '2K'], 4),
    ],
  }
  const enableGroups = ['default', 'gpt-image-2.6-eco']
  const groupRatio = { default: 1, 'gpt-image-2.6-eco': 0.7 }
  const usableGroup = { default: '标准版', 'gpt-image-2.6-eco': '经济版' }

  if (includeEmptyGroup) {
    groups['empty-line'] = []
    enableGroups.push('empty-line')
    groupRatio['empty-line'] = 0.5
    usableGroup['empty-line'] = '空线路'
  }
  if (includeLegacyGroup) {
    enableGroups.push('legacy-compat')
    groupRatio['legacy-compat'] = 1.1
    usableGroup['legacy-compat'] = '兼容版'
  }

  return {
    data: [
      {
        model_name: 'gpt-image-2.6',
        display_name: 'GPT Image 2.6',
        enable_groups: enableGroups,
        default_group: includeEmptyGroup ? 'empty-line' : 'default',
        supported_endpoint_types: ['image-generation'],
        quota_type: 1,
        model_price: 0.05,
        contract: {
          schemaVersion: '2.0',
          contractVersion: 'img-contract-v1',
          model_id: 'gpt-image-2.6',
          family: 'image',
          execution_status: 'live',
          status: 'documented',
          operations: [
            imageOp('text_to_image', RATIO_ENUM, 'auto'),
            imageOp('image_to_image', RATIO_ENUM, 'auto'),
          ],
        },
        effective_image: malformedEffectiveImage
          ? { groups }
          : { version: 'abcdef0123456789', groups },
      },
    ],
    group_ratio: groupRatio,
    usable_group: usableGroup,
  }
}

test('snapshot normalizes valid and malformed effective_image payloads', () => {
  const valid = normalizePricingPayload(buildPayload())
  assert.equal(valid.issues.some((i) => i.code === 'invalid-effective-image'), false)
  const validModel = valid.snapshot.models.find((m) => m.id === 'gpt-image-2.6')
  assert.equal(validModel.effectiveImage.version, 'abcdef0123456789')
  assert.ok(Array.isArray(validModel.effectiveImage.groups['gpt-image-2.6-eco']))

  const malformed = normalizePricingPayload(buildPayload({ malformedEffectiveImage: true }))
  assert.equal(malformed.issues.some((i) => i.code === 'invalid-effective-image'), true)
  const malformedModel = malformed.snapshot.models.find((m) => m.id === 'gpt-image-2.6')
  assert.equal(malformedModel.effectiveImage.version, 'invalid')
  assert.deepEqual(malformedModel.effectiveImage.groups, {})
})

test('projectChannelGroups emits effectiveOperations, recalculates default on empty group, and preserves undeclared compat group', () => {
  const { snapshot } = normalizePricingPayload(buildPayload({ includeEmptyGroup: true, includeLegacyGroup: true }))
  const runtime = getRuntimeContractIndex({ snapshot })
  const model = runtime.index.get('gpt-image-2.6')
  assert.equal(model.effectiveImageVersion, 'abcdef0123456789')

  const row = projectRow(model, model.operations, snapshot)
  assert.equal(row.effectiveImageVersion, 'abcdef0123456789')

  const groups = projectChannelGroups('gpt-image-2.6', snapshot, model)
  assert.equal(groups.some((g) => g.wireGroup === 'empty-line'), false)

  const standard = groups.find((g) => g.wireGroup === 'default')
  const economy = groups.find((g) => g.wireGroup === 'gpt-image-2.6-eco')
  const legacy = groups.find((g) => g.wireGroup === 'legacy-compat')
  assert.ok(standard && economy && legacy)
  // Empty declared default_group is excluded before display projection, so no
  // other line silently steals default: true when the gateway pinned a removed group.
  assert.equal(groups.some((g) => g.default === true), false)
  assert.equal(standard.effectiveVersion, 'abcdef0123456789')
  assert.equal(economy.effectiveVersion, 'abcdef0123456789')
  assert.equal(legacy.effectiveOperations, undefined)

  const ecoI2I = economy.effectiveOperations.find((op) => op.id === 'image_to_image')
  assert.deepEqual(ecoI2I.parameters.aspectRatio.options.map((o) => o.value), PIXEL_ENUM)
  assert.equal(ecoI2I.parameters.aspectRatio.defaultValue, '1:1')
  assert.deepEqual(ecoI2I.parameters.resolution.options.map((o) => o.value), ['1K', '2K'])
  const refInput = ecoI2I.inputs.find((i) => i.type === 'image')
  assert.equal(refInput.max, 4)
})

test('guardSubmit enforces per-group effective_image params while preserving default line and implicit op inference', () => {
  const { snapshot } = normalizePricingPayload(buildPayload())
  const runtime = getRuntimeContractIndex({ snapshot })
  const refAsset = {
    type: 'image',
    pathOrUrl: 'https://media.example.test/ref.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
  }

  // Standard group accepts "auto" on image_to_image (with explicit or inferred operation)
  const stdOk = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'default',
    prompt: 'portrait',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(stdOk.ok, true)
  assert.equal(stdOk.operationId, 'image_to_image')

  // Default group omitted still routes to default line cleanly
  const defaultOmitted = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'text_to_image',
    prompt: 'landscape',
    aspectRatio: 'auto',
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(defaultOmitted.ok, true)
  assert.equal(defaultOmitted.operationId, 'text_to_image')

  // Economy group REJECTS "auto" on image_to_image (even when operation is omitted!)
  const ecoAutoRejected = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'gpt-image-2.6-eco',
    prompt: 'portrait',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(ecoAutoRejected.ok, false)
  assert.equal(ecoAutoRejected.details?.field, 'aspectRatio')

  // Economy group ACCEPTS "1:1" on image_to_image
  const ecoSquareOk = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'gpt-image-2.6-eco',
    prompt: 'portrait',
    aspectRatio: '1:1',
    resolution: '2K',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(ecoSquareOk.ok, true)
  assert.equal(ecoSquareOk.operationId, 'image_to_image')

  // Economy group rejects 4K on image_to_image
  const eco4KRejected = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'gpt-image-2.6-eco',
    prompt: 'portrait',
    aspectRatio: '1:1',
    resolution: '4K',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(eco4KRejected.ok, false)
  assert.equal(eco4KRejected.details?.field, 'resolution')

  // Version drift guard rejects stale effectiveImageVersion
  const staleVersion = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'default',
    prompt: 'landscape',
    effectiveImageVersion: 'stale00000000000',
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(staleVersion.ok, false)
  assert.equal(staleVersion.details?.reason, 'effective_image_version_changed')

  // T2I-only group rejects image_to_image when reference image is attached
  const t2iOnlyPayload = buildPayload()
  t2iOnlyPayload.data[0].effective_image.groups['t2i-only'] = [imageOp('text_to_image', PIXEL_ENUM, '1:1', ['1K', '2K'])]
  t2iOnlyPayload.data[0].enable_groups.push('t2i-only')
  t2iOnlyPayload.group_ratio['t2i-only'] = 0.6
  t2iOnlyPayload.usable_group['t2i-only'] = '文生版'
  const t2iSnap = normalizePricingPayload(t2iOnlyPayload).snapshot
  const t2iRuntime = getRuntimeContractIndex({ snapshot: t2iSnap })
  const t2iReject = guardSubmit({
    model: 'gpt-image-2.6',
    group: 't2i-only',
    prompt: 'edit',
    aspectRatio: '1:1',
    assets: [refAsset],
  }, { index: t2iRuntime.index, snapshot: t2iSnap, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(t2iReject.ok, false)

  // Multi-group allowedGroups validates against every declared group (no bypass via default)
  const multiReject = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'image_to_image',
    allowedGroups: ['default', 'gpt-image-2.6-eco'],
    prompt: 'edit',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(multiReject.ok, false)
  assert.equal(multiReject.details?.field, 'aspectRatio')

  // Conflicting group selectors fail closed
  const conflictGroup = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'image_to_image',
    group: 'default',
    allowedGroups: ['gpt-image-2.6-eco'],
    prompt: 'edit',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(conflictGroup.ok, false)
  assert.equal(conflictGroup.details?.reason, 'effective_image_group_unavailable')

  const conflictInline = guardSubmit({
    model: 'gpt-image-2.6@default',
    operation: 'image_to_image',
    group: 'gpt-image-2.6-eco',
    prompt: 'edit',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(conflictInline.ok, false)
  assert.ok(['unknown_model', 'operation_incompatible'].includes(conflictInline.code))

  // Excluded explicit default_group fails closed when group is omitted
  const emptyDefPayload = buildPayload({ includeEmptyGroup: true })
  const emptyDefSnap = normalizePricingPayload(emptyDefPayload).snapshot
  const emptyDefRuntime = getRuntimeContractIndex({ snapshot: emptyDefSnap })
  const emptyDefReject = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'text_to_image',
    prompt: 'landscape',
  }, { index: emptyDefRuntime.index, snapshot: emptyDefSnap, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(emptyDefReject.ok, false)
  assert.equal(emptyDefReject.details?.reason, 'effective_image_group_unavailable')

  // allowedGroups: ['auto'] and malformed non-string entries must fail closed
  const autoOnly = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'image_to_image',
    allowedGroups: ['auto'],
    prompt: 'edit',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(autoOnly.ok, false)
  assert.equal(autoOnly.details?.reason, 'effective_image_group_unavailable')

  const badAllowedElem = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'image_to_image',
    allowedGroups: ['default', 123],
    prompt: 'edit',
    aspectRatio: 'auto',
    assets: [refAsset],
  }, { index: runtime.index, snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(badAllowedElem.ok, false)
  assert.equal(badAllowedElem.details?.reason, 'effective_image_group_unavailable')
})

test('malformed effective_image groups and index/snapshot version drift fail closed', () => {
  const missingGroups = buildPayload()
  missingGroups.data[0].effective_image = { version: 'validver12345678' }
  const normalized = normalizePricingPayload(missingGroups)
  assert.equal(normalized.issues.some((i) => i.code === 'invalid-effective-image'), true)
  const badModel = normalized.snapshot.models.find((m) => m.id === 'gpt-image-2.6')
  assert.equal(badModel.effectiveImage.version, 'invalid')

  const badRuntime = getRuntimeContractIndex({ snapshot: normalized.snapshot })
  const runtimeModel = badRuntime.index.get('gpt-image-2.6')
  assert.deepEqual(projectChannelGroups('gpt-image-2.6', normalized.snapshot, runtimeModel), [])

  const badGuard = guardSubmit({
    model: 'gpt-image-2.6',
    operation: 'text_to_image',
    prompt: 'landscape',
  }, { index: badRuntime.index, snapshot: normalized.snapshot, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(badGuard.ok, false)
  assert.equal(badGuard.details?.reason, 'effective_image_group_unavailable')

  const { snapshot: snapA } = normalizePricingPayload(buildPayload())
  const runtimeA = getRuntimeContractIndex({ snapshot: snapA })
  const driftPayload = buildPayload()
  driftPayload.data[0].effective_image.version = 'different0000000'
  const { snapshot: snapB } = normalizePricingPayload(driftPayload)
  const driftGuard = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'default',
    operation: 'text_to_image',
    prompt: 'landscape',
  }, { index: runtimeA.index, snapshot: snapB, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(driftGuard.ok, false)
  assert.equal(driftGuard.details?.reason, 'effective_image_group_unavailable')

  const droppedPayload = buildPayload()
  delete droppedPayload.data[0].effective_image
  const { snapshot: snapDropped } = normalizePricingPayload(droppedPayload)
  const droppedGuard = guardSubmit({
    model: 'gpt-image-2.6',
    group: 'default',
    operation: 'text_to_image',
    prompt: 'landscape',
  }, { index: runtimeA.index, snapshot: snapDropped, seam: 'imageGenerate', capability: 'image', outputType: 'image' })
  assert.equal(droppedGuard.ok, false)
  assert.equal(droppedGuard.details?.reason, 'effective_image_group_unavailable')
})

test('effective_image derives semantic K-tier resolution from output.sizes but never synthesizes 1K from pixel lists', () => {
  const payload = buildPayload()
  payload.data[0].effective_image.groups.default = [
    {
      id: 'text_to_image',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }],
      parameters: [{ name: 'aspect_ratio', type: 'enum', enum: PIXEL_ENUM, default: '1:1' }],
      output: { type: 'image', sizes: ['1024x1024', '1536x1024'] },
    },
  ]
  payload.data[0].effective_image.groups['gpt-image-2.6-eco'] = [
    {
      id: 'text_to_image',
      executable: true,
      inputs: [{ slot: 'prompt', type: 'text', required: true }],
      parameters: [{ name: 'aspect_ratio', type: 'enum', enum: PIXEL_ENUM, default: '1:1' }],
      output: { type: 'image', sizes: ['1K', '2K'] },
    },
  ]
  const { snapshot } = normalizePricingPayload(payload)
  const runtime = getRuntimeContractIndex({ snapshot })
  const model = runtime.index.get('gpt-image-2.6')
  assert.equal(model.effectiveImageOperations.default[0].parameters.resolution, undefined)
  assert.deepEqual(
    model.effectiveImageOperations['gpt-image-2.6-eco'][0].parameters.resolution.options.map((o) => o.value),
    ['1K', '2K'],
  )
})
