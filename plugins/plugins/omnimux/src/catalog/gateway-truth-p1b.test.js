import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildModelCatalog } from './list.js'
import { resolveReadOnlySnapshot } from './cloud/current.js'
import { ANONYMOUS_VIEW, cloudCatalogRoot, viewDirectoryName } from './cloud/store.js'
import { findSnapshotModel, usableSnapshotModels } from './cloud/view.js'
import { diffGatewayAgainstHub } from './cloud/diff.js'
import { estimatePointsFromGateway, gatewayBillingMode } from './pricing-calculator.js'
import { guardSubmit } from './contract/submit-guard/index.js'

/**
 * P1b acceptance: the gateway snapshot - not a local table - owns membership,
 * lines and prices. Everything here runs offline against the bundled snapshot,
 * so it is the floor a brand-new machine gets before any refresh.
 */

const bundledDir = fileURLToPath(new URL('./cloud/bundled/', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'p1b-bundled-'))
const bundled = resolveReadOnlySnapshot({ bundledDir, home: scratch })

/** @param {object} catalog @param {string} id */
function listedEverywhere(catalog, id) {
  return ['text', 'image', 'video', 'audio'].some((kind) => catalog[kind].some((row) => row.id === id))
}

test('① every gateway-sold model with a contract is visible; a gateway model with no line is invisible', () => {
  const catalog = buildModelCatalog({ env: {}, snapshot: bundled.snapshot })
  const sold = usableSnapshotModels(bundled.snapshot)
  assert.ok(sold.size > 0, 'the bundled snapshot must sell something')

  // Every model the gateway sells AND the hub has a callable contract for is offered.
  const offered = new Set(
    ['text', 'image', 'video', 'audio'].flatMap((kind) => catalog[kind].map((row) => row.id)),
  )
  for (const id of sold.keys()) {
    const contracted = catalog.models.find((row) => row.id === id && row.operations.some((op) => op.listed))
    if (!contracted) continue
    assert.equal(offered.has(id), true, `${id} is sold and contracted, so it must be listed`)
  }

  // Membership is the snapshot's call: strip a model's lines and it leaves every list.
  const stripped = structuredClone(bundled.snapshot)
  findSnapshotModel(stripped, 'seedance-2-5').enableGroups = []
  const afterStrip = buildModelCatalog({ env: {}, snapshot: stripped })
  assert.equal(listedEverywhere(afterStrip, 'seedance-2-5'), false, 'a model with no gateway line must be invisible')
  assert.equal(listedEverywhere(catalog, 'seedance-2-5'), true, 'the same model is listed while the gateway sells it')

  // A model absent from the snapshot cannot be offered even though its contract lists ops.
  const without = structuredClone(bundled.snapshot)
  without.models = without.models.filter((row) => row.id !== 'gpt-image-2.5')
  const afterDrop = buildModelCatalog({ env: {}, snapshot: without })
  assert.equal(listedEverywhere(afterDrop, 'gpt-image-2.5'), false, 'a delisted model must leave every list')
  assert.equal(afterDrop.models.some((row) => row.id === 'gpt-image-2.5'), true, 'its contract row stays')
  assert.equal(afterDrop.models.find((row) => row.id === 'gpt-image-2.5').gatewayListed, false)
})

test('② every listed line and price equals the snapshot item by item', () => {
  const catalog = buildModelCatalog({ env: {}, snapshot: bundled.snapshot })
  const ratios = bundled.snapshot.groups.ratio
  let lines = 0

  for (const kind of ['text', 'image', 'video', 'audio']) {
    for (const row of catalog[kind]) {
      const model = findSnapshotModel(bundled.snapshot, row.id)
      assert.ok(model, `${row.id} must exist in the snapshot`)
      assert.equal(row.channelGroups.length > 0, true, `${row.id} must expose its gateway lines`)

      for (const group of row.channelGroups) {
        lines += 1
        assert.equal(model.enableGroups.includes(group.wireGroup), true, `${row.id}@${group.wireGroup} must be an enabled gateway group`)
        assert.equal(group.enabled, true)
        assert.equal(group.pricing.groupRatio ?? null, ratios[group.wireGroup] ?? null, `${row.id}@${group.wireGroup} ratio`)
        assert.equal(group.pricing.unitPriceUsd, model.billing.modelPrice, `${row.id} unit price`)
        assert.equal(
          group.pricing.pointsEstimate ?? null,
          estimatePointsFromGateway({
            billing: model.billing,
            billingMode: gatewayBillingMode(model),
            groupRatio: ratios[group.wireGroup],
          }) ?? null,
          `${row.id}@${group.wireGroup} points`,
        )
        if (group.pricing.pointsEstimate === null) {
          assert.equal(typeof group.pricing.pointsNote, 'string', `${row.id}@${group.wireGroup} must explain the gap`)
        }
      }
    }
  }
  assert.ok(lines > 0, 'the catalog must project at least one line')
})

test('③ a corrupt disk cache falls back to the bundled snapshot instead of an empty catalog', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'p1b-cache-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const viewDir = join(cloudCatalogRoot(home), viewDirectoryName(ANONYMOUS_VIEW))
  mkdirSync(viewDir, { recursive: true })
  writeFileSync(join(viewDir, 'snapshot.json'), '{"schemaVersion":1,"models":')

  const resolved = resolveReadOnlySnapshot({ home, bundledDir })
  assert.equal(resolved.source, 'bundled', 'a damaged cache must not win over the shipped floor')
  assert.ok(resolved.snapshot, 'the bundled snapshot must still resolve')
  const catalog = buildModelCatalog({ env: {}, snapshot: resolved.snapshot })
  assert.ok(
    catalog.image.length + catalog.video.length + catalog.audio.length + catalog.text.length > 0,
    'the catalog must never come back empty while the shipped floor is readable',
  )

  // With no floor and no usable cache the resolution reports "none" instead of throwing.
  const empty = resolveReadOnlySnapshot({ home, bundledDir: join(home, 'no-bundled') })
  assert.equal(empty.snapshot, undefined)
  assert.equal(empty.source, 'none')
})

test('④ submitting a delisted model is rejected with a clear reason', () => {
  const opts = { seam: 'imageGenerate', outputType: 'image' }
  const request = { model: 'seedream-5-0-pro', operation: 'text_to_image', prompt: 'a cat' }

  const rejected = guardSubmit(request, opts)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'not_listed')
  assert.match(rejected.message, /该模型已下架/)
  assert.equal(rejected.details.reason, 'gateway-delisted')

  const inSale = guardSubmit({ ...request, model: 'gpt-image-2.5' }, opts)
  assert.equal(inSale.ok, true, JSON.stringify(inSale.diagnostics ?? inSale.message))

  // An explicit contract-only validation still skips the listing check.
  const contractOnly = guardSubmit(request, { ...opts, requireListed: false })
  assert.notEqual(contractOnly.code, 'not_listed')
})

test('⑤ gateway-sold models without a local adapter stay visible and are marked unsupported', () => {
  const catalog = buildModelCatalog({ env: {}, snapshot: bundled.snapshot })
  // The bundled v2 snapshot has a contract and live adapter profile for every on-sale model,
  // including suno-sounds (sound_effect_generation on audioGenerate).
  assert.deepEqual(catalog.gateway.missingContract, [])
  assert.deepEqual(catalog.gateway.adapterUnsupported, [])
  const sunoSounds = catalog.models.find((model) => model.id === 'suno-sounds')
  assert.equal(sunoSounds?.visible, true)
  assert.equal(sunoSounds?.selectable, true)
  assert.equal(sunoSounds?.executionStatus, 'ready')
  assert.equal(catalog.audio.some((model) => model.id === 'suno-sounds'), true)

  const unsupportedSnapshot = structuredClone(bundled.snapshot)
  unsupportedSnapshot.models.push({
    id: 'jev',
    displayName: 'Jev',
    enableGroups: ['default'],
    defaultGroup: 'default',
    groupOrder: ['default'],
    supportedEndpointTypes: ['openai'],
    billing: { mode: 'tiered_expr', modelPrice: 0, modelRatio: 0, quotaType: 0, expr: 'tier("base", u("input_tokens") * 0.042 / 1000000)' },
    contract: {
      model_id: 'jev',
      schemaVersion: '2.0',
      contractVersion: 'fixture-judgment',
      execution_status: 'live',
      family: 'llm',
      status: 'partial',
      operation_ids: ['judgment'],
      operations: [{
        id: 'judgment',
        executable: true,
        inputs: [{ slot: 'prompt', type: 'text', required: true }],
        parameters: [],
        output: { type: 'text' },
      }],
    },
    contractPresent: true,
  })
  const unsupportedCatalog = buildModelCatalog({ env: {}, snapshot: unsupportedSnapshot })
  assert.deepEqual(unsupportedCatalog.gateway.adapterUnsupported, ['jev'])
  const sold = usableSnapshotModels(unsupportedSnapshot)
  for (const id of unsupportedCatalog.gateway.adapterUnsupported) {
    assert.equal(sold.has(id), true, `${id} must be sold by the gateway`)
    const row = unsupportedCatalog.models.find((model) => model.id === id)
    assert.equal(row?.visible, true, `${id} stays in the directory projection`)
    assert.equal(row?.selectable, false, `${id} is not selectable`)
    assert.equal(row?.executionStatus, 'unsupported', `${id} must be marked unsupported`)
    assert.equal(row?.availabilityReason, 'adapter_missing')
  }
  const drift = diffGatewayAgainstHub({ gateway: bundled.snapshot, hub: catalog })
  assert.equal(drift.summary.unreachable, 0)
  assert.equal(drift.summary.groupExtra, 0)
  assert.equal(drift.summary.priceChanged, 0)

  assert.equal(catalog.gateway.source, 'injected')
  assert.equal(typeof catalog.gateway.digest, 'string')
  const readOnly = buildModelCatalog({ env: {} })
  assert.equal(readOnly.gateway.source, 'bundled')
  assert.equal(typeof readOnly.gateway.digest, 'string')
})
