import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  resetCurrentSnapshotResolver,
  setCurrentSnapshotResolver,
} from './cloud/current.js'
import { readBundledSnapshot } from './cloud/bundled.js'
import {
  selectDeterministicFallbackModel,
  resolveCatalogDefaultModel,
  resolveSnapshotDefaultModel,
} from './default-model.js'
import { buildModelCatalog } from './list.js'
import { executeOmnimuxMedia } from '../media/execute.js'
import { resolveExecutionPlan } from '../media/execution-plan.js'
import { DEFAULT_MEDIA, resolveMediaRoute } from '../media/route.js'

afterEach(() => {
  resetCurrentSnapshotResolver()
})

function buildRotatedImageSnapshot(newId = 'future-image-9.0') {
  const base = structuredClone(readBundledSnapshot().snapshot)
  const template = base.models.find((m) => m.id === 'gpt-image-2.5')
  assert.ok(template, 'bundled snapshot must contain gpt-image-2.5 template')
  const rotated = structuredClone(template)
  rotated.id = newId
  rotated.displayName = newId
  rotated.enableGroups = ['default']
  rotated.defaultGroup = 'default'
  rotated.groupOrder = ['default']
  if (rotated.contract) {
    rotated.contract.model_id = newId
    if (Array.isArray(rotated.contract.operations)) {
      rotated.contract.operations = rotated.contract.operations.map((op) => ({
        ...op,
        listed: true,
      }))
    }
  }
  base.models = [...base.models.filter((m) => m.id !== 'gpt-image-2.5'), rotated]
  base.defaults = { ...base.defaults, text_to_image: newId }
  return base
}

describe('single default-model resolution chain', () => {
  it('enforces priority order: env > user > gateway > config > capability-fallback', () => {
    const rows = [
      { id: 'alpha-model', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true }] },
      { id: 'beta-model', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true }] },
      { id: 'gamma-model', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true }] },
      { id: 'delta-model', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true }] },
    ]
    assert.deepEqual(
      resolveCatalogDefaultModel({
        kind: 'image',
        selectableRows: rows,
        envModel: 'alpha-model',
        savedModel: 'beta-model',
        gatewayDefault: 'gamma-model',
        configDefault: 'delta-model',
      }),
      { modelId: 'alpha-model', source: 'env', autoModelId: 'gamma-model' },
    )
    assert.deepEqual(
      resolveCatalogDefaultModel({
        kind: 'image',
        selectableRows: rows,
        savedModel: 'beta-model',
        gatewayDefault: 'gamma-model',
        configDefault: 'delta-model',
      }),
      { modelId: 'beta-model', source: 'user', autoModelId: 'gamma-model' },
    )
    assert.deepEqual(
      resolveCatalogDefaultModel({
        kind: 'image',
        selectableRows: rows,
        savedModel: 'auto',
        gatewayDefault: 'gamma-model',
        configDefault: 'delta-model',
      }),
      { modelId: 'gamma-model', source: 'gateway-recommended', autoModelId: 'gamma-model' },
    )
    assert.deepEqual(
      resolveCatalogDefaultModel({
        kind: 'image',
        selectableRows: rows,
        savedModel: '',
        configDefault: 'delta-model',
      }),
      { modelId: 'delta-model', source: 'config', autoModelId: 'delta-model' },
    )
    assert.deepEqual(
      resolveCatalogDefaultModel({
        kind: 'image',
        selectableRows: rows,
      }),
      { modelId: 'alpha-model', source: 'capability-fallback', autoModelId: 'alpha-model' },
    )
  })

  it('deterministically ranks fallback models by readiness, operation, default line, points, documented status, and ASCII id', () => {
    const snapshot = {
      schemaVersion: 1,
      models: [
        { id: 'a-effective-video', effectiveVideo: true, enableGroups: ['g1'], defaultGroup: 'g1', groupOrder: ['g1'] },
        { id: 'b-no-default-line', enableGroups: ['manual'], defaultGroup: '', groupOrder: ['manual'] },
        { id: 'c-expensive', enableGroups: ['default'], defaultGroup: 'default', groupOrder: ['default'] },
        { id: 'd-wrong-op', enableGroups: ['default'], defaultGroup: 'default', groupOrder: ['default'] },
        { id: 'e-cheaper-z', enableGroups: ['default'], defaultGroup: 'default', groupOrder: ['default'] },
        { id: 'e-cheaper-a', enableGroups: ['default'], defaultGroup: 'default', groupOrder: ['default'] },
      ],
    }
    const rows = [
      { id: '0-not-ready', selectable: true, executionStatus: 'missing_adapter', operations: [{ id: 'text_to_video', listed: true }], channelGroups: [{ id: 'default', default: true, enabled: true, pricing: { pointsEstimate: 1 } }] },
      { id: 'a-effective-video', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true }], channelGroups: [{ id: 'g1', default: true, enabled: true, pricing: { pointsEstimate: 1 } }] },
      { id: 'b-no-default-line', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true }], channelGroups: [{ id: 'manual', default: false, enabled: true, pricing: { pointsEstimate: 1 } }] },
      { id: 'c-expensive', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true }], channelGroups: [{ id: 'default', default: true, enabled: true, pricing: { pointsEstimate: 50 } }] },
      { id: 'd-wrong-op', selectable: true, executionStatus: 'ready', operations: [{ id: 'first_frame', listed: true }], channelGroups: [{ id: 'default', default: true, enabled: true, pricing: { pointsEstimate: 1 } }] },
      { id: 'e-cheaper-z', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true }], gateway: { status: 'documented' }, channelGroups: [{ id: 'default', default: true, enabled: true, pricing: { pointsEstimate: 10 } }] },
      { id: 'e-cheaper-a', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true }], gateway: { status: 'documented' }, channelGroups: [{ id: 'default', default: true, enabled: true, pricing: { pointsEstimate: 10 } }] },
    ]
    assert.equal(
      selectDeterministicFallbackModel({ kind: 'video', operation: 'text_to_video', selectableRows: rows, snapshot }),
      'e-cheaper-a',
    )
    assert.equal(
      selectDeterministicFallbackModel({ kind: 'video', operation: 'first_frame', selectableRows: rows, snapshot }),
      'd-wrong-op',
    )
  })

  it('follows rotated unseen gateway models end-to-end across catalog, execution plan, and route when Auto', () => {
    const rotated = buildRotatedImageSnapshot('future-image-9.0')
    setCurrentSnapshotResolver(() => ({
      snapshot: rotated,
      source: 'cache',
      digest: 'synthetic-rotated-digest',
      presentationDigest: 'synthetic-rotated-pres',
    }))

    const catalog = buildModelCatalog({ env: {}, settingsDefaults: { defaultImageModel: 'auto' }, snapshot: rotated })
    assert.equal(catalog.defaults.image, 'future-image-9.0')
    assert.equal(catalog.defaultsMeta.image.source, 'gateway-recommended')
    assert.equal(catalog.image.some((r) => r.id === 'gpt-image-2.5'), false)

    const omittedPlan = resolveExecutionPlan({
      kind: 'image',
      req: { prompt: 'draw a mountain' },
      current: { scenarioBindings: { image: { channel: 'official' } } },
      env: {},
    })
    assert.equal(omittedPlan.modelId, 'future-image-9.0')

    const autoPlan = resolveExecutionPlan({
      kind: 'image',
      req: { prompt: 'draw a mountain' },
      current: { scenarioBindings: { image: { channel: 'official' } }, defaultImageModel: 'auto' },
      env: {},
    })
    assert.equal(autoPlan.modelId, 'future-image-9.0')

    const route = resolveMediaRoute('image', { prompt: 'draw a mountain' }, DEFAULT_MEDIA, { OMNIMUX_API_KEY: 'sk-test' }, rotated)
    assert.equal(route.modelId, 'future-image-9.0')
  })

  it('throws omnimux-model-unavailable with structured guidance when a user-pinned model is delisted', () => {
    const rotated = buildRotatedImageSnapshot('future-image-9.0')
    setCurrentSnapshotResolver(() => ({
      snapshot: rotated,
      source: 'cache',
      digest: 'synthetic-rotated-digest',
      presentationDigest: 'synthetic-rotated-pres',
    }))

    const catalog = buildModelCatalog({
      env: {},
      settingsDefaults: { defaultImageModel: 'gpt-image-2.5' },
      snapshot: rotated,
    })
    assert.equal(catalog.defaults.image, 'future-image-9.0')
    assert.equal(catalog.defaultsMeta.image.savedUnavailable, true)
    assert.equal(catalog.defaultsMeta.image.savedModelId, 'gpt-image-2.5')
    assert.equal(catalog.defaultsMeta.image.fallbackModelId, 'future-image-9.0')

    assert.throws(
      () => resolveExecutionPlan({
        kind: 'image',
        req: { prompt: 'draw a castle' },
        current: { scenarioBindings: { image: { channel: 'official' } }, defaultImageModel: 'gpt-image-2.5' },
        env: {},
      }),
      (err) => err.code === 'omnimux-model-unavailable'
        && err.details?.kind === 'image'
        && err.details?.savedModel === 'gpt-image-2.5'
        && err.details?.suggestedModel === 'future-image-9.0'
        && Array.isArray(err.details?.suggestedModels)
        && err.details.suggestedModels.includes('future-image-9.0'),
    )
  })

  it('switches non-user default to an operation-capable model when req.operation is unsupported, but preserves user pins', () => {
    const snapshot = structuredClone(readBundledSnapshot().snapshot)
    // Add an operation-only model and verify non-user voice_clone switches to indextts-2 while user pin does not.
    setCurrentSnapshotResolver(() => ({
      snapshot,
      source: 'bundled',
      digest: 'bundled-digest',
      presentationDigest: 'bundled-pres',
    }))

    const autoClonePlan = resolveExecutionPlan({
      kind: 'audio',
      req: { prompt: 'clone voice', operation: 'voice_clone' },
      current: { scenarioBindings: { audio: { channel: 'official' } }, defaultAudioModel: 'auto' },
      env: {},
    })
    assert.equal(autoClonePlan.modelId, 'indextts-2')
    assert.equal(autoClonePlan.finalReq.model, 'indextts-2')

    const userPinnedMusicPlan = resolveExecutionPlan({
      kind: 'audio',
      req: { prompt: 'clone voice', operation: 'voice_clone' },
      current: { scenarioBindings: { audio: { channel: 'official' } }, defaultAudioModel: 'suno' },
      env: {},
    })
    assert.equal(userPinnedMusicPlan.modelId, 'suno')

    const envPinnedMusicPlan = resolveExecutionPlan({
      kind: 'audio',
      req: { prompt: 'clone voice', operation: 'voice_clone' },
      current: { scenarioBindings: { audio: { channel: 'official' } }, defaultAudioModel: 'auto' },
      env: { OMNIMUX_AUDIO_MODEL: 'suno' },
    })
    assert.equal(envPinnedMusicPlan.modelId, 'suno')
    assert.equal(envPinnedMusicPlan.finalReq.model, 'suno')
  })

  it('keeps unlisted OMNIMUX_*_MODEL overrides fail-closed even with valid or delisted user settings and handles snapshot.defaults = null', async () => {
    const snapshot = structuredClone(readBundledSnapshot().snapshot)
    setCurrentSnapshotResolver(() => ({
      snapshot,
      source: 'bundled',
      digest: 'bundled-digest',
      presentationDigest: 'bundled-pres',
    }))

    for (const defaultVideoModel of ['seedance-2-5', 'minimax-h3', 'auto']) {
      const plan = resolveExecutionPlan({
        kind: 'video',
        req: { prompt: 'test restricted env override' },
        current: { scenarioBindings: { video: { channel: 'official' } }, defaultVideoModel },
        env: { OMNIMUX_VIDEO_MODEL: 'pixverse-v6' },
      })
      assert.equal(plan.modelId, 'pixverse-v6')
      assert.equal(plan.finalReq.model, 'pixverse-v6')

      let fetches = 0
      await assert.rejects(
        () => executeOmnimuxMedia('video', {
          prompt: 'test restricted env override',
          dest: '/tmp/restricted-env-out.mp4',
          runtimeSettings: { scenarioBindings: { video: { channel: 'official' } }, defaultVideoModel },
          env: { OMNIMUX_API_KEY: 'sk-fake', OMNIMUX_VIDEO_MODEL: 'pixverse-v6' },
          wait: false,
          fetcher: async () => { fetches += 1; return new Response('nope') },
        }),
        (err) => err.code === 'omnimux-invalid-request',
      )
      assert.equal(fetches, 0)
    }

    const nullDefaultsSnapshot = { ...snapshot, defaults: null }
    assert.doesNotThrow(() => buildModelCatalog({ env: {}, snapshot: nullDefaultsSnapshot }))
    assert.doesNotThrow(() => resolveSnapshotDefaultModel('image', { snapshot: nullDefaultsSnapshot }))
  })
})
