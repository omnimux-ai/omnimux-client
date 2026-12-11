import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import {
  displayModelLabel,
  isSelectableCatalogRow,
  listedOperationsForModel,
  resolveModeRowState,
  resolveModelRowState,
  resolveToolRowState,
} from './model-settings-state.js'

const t = (key, params = {}) => {
  const renderedParams = Object.keys(params).length > 0 ? `:${JSON.stringify(params)}` : ''
  return `${key}${renderedParams}`
}

const modelIdArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{1,18}$/)

describe('model-settings-state properties', () => {
  it('never marks stored defaults as unavailable during loading or error states', () => {
    fc.assert(fc.property(
      fc.constantFrom('text', 'image', 'video', 'audio'),
      fc.constantFrom('loading', 'error'),
      fc.option(modelIdArb, { nil: '' }),
      (kind, catalogStatus, stored) => {
        const modelState = resolveModelRowState({ catalog: null, catalogStatus, kind, stored, t })
        assert.equal(modelState.unavailable, false)
        assert.equal(modelState.note, '')
        assert.equal(modelState.disabled, true)
        assert.equal(
          modelState.placeholder,
          catalogStatus === 'loading' ? 'models.loading' : 'models.loadFailed',
        )
        assert.equal(
          modelState.options.some((opt) => String(opt.label).includes('runtime.needsConfirmation')),
          false,
        )

        if (kind === 'image' || kind === 'video') {
          const modeState = resolveModeRowState({
            catalog: null,
            catalogStatus,
            kind,
            storedModel: stored,
            storedOperation: stored ? 'op-x' : '',
            t,
          })
          assert.equal(modeState.unavailable, false)
          assert.equal(modeState.disabled, true)
          assert.equal(
            modeState.placeholder,
            catalogStatus === 'loading' ? 'models.loading' : 'models.loadFailed',
          )
        }

        const toolState = resolveToolRowState({
          catalog: null,
          catalogStatus,
          stored: stored ? `prov:${stored}` : '',
          t,
        })
        assert.equal(toolState.unavailable, false)
        assert.equal(toolState.disabled, true)
        assert.equal(
          toolState.placeholder,
          catalogStatus === 'loading' ? 'models.loading' : 'models.loadFailed',
        )
      },
    ))
  })

  it('marks any unlisted or non-selectable stored model unavailable, disables the choice, and surfaces defaultsMeta fallback', () => {
    fc.assert(fc.property(
      fc.constantFrom('text', 'image', 'video', 'audio'),
      fc.uniqueArray(modelIdArb, { minLength: 1, maxLength: 5 }),
      modelIdArb,
      fc.boolean(),
      (kind, activeIds, retiredBase, hasModelMeta) => {
        const retiredId = activeIds.includes(retiredBase) ? `${retiredBase}-retired` : retiredBase
        const fallbackId = activeIds[0]
        const fallbackLabel = `Friendly ${fallbackId}`
        const retiredLabel = `Retired ${retiredId}`

        const bucket = activeIds.map((id) => ({
          id,
          label: `Friendly ${id}`,
          selectable: true,
          executionStatus: 'ready',
        }))
        // Even if a delisted/non-ready row leaks into the bucket, isSelectableCatalogRow must exclude it.
        bucket.push({ id: `${retiredId}-nonready`, label: 'NonReady', selectable: false, executionStatus: 'unsupported' })

        const models = bucket
          .filter(isSelectableCatalogRow)
          .map((row) => ({ id: row.id, label: row.label, operations: [] }))
        if (hasModelMeta) {
          models.push({ id: retiredId, label: retiredLabel, listed: false, operations: [] })
        }

        const catalog = {
          [kind]: bucket,
          models,
          defaults: { [kind]: fallbackId },
          defaultsMeta: { [kind]: { modelId: fallbackId, source: 'gateway-recommended', needsConfirmation: true } },
        }

        const state = resolveModelRowState({
          catalog,
          catalogStatus: 'ready',
          kind,
          stored: retiredId,
          t,
        })

        assert.equal(state.unavailable, true)
        assert.equal(state.disabled, false)
        assert.equal(state.fallbackModelId, fallbackId)
        assert.equal(state.note, `models.unavailableFallback:{"model":${JSON.stringify(fallbackLabel)}}`)

        const retiredOption = state.options.find((opt) => opt.value === retiredId)
        assert.ok(retiredOption, 'retired stored value must remain visible in options')
        assert.equal(retiredOption.disabled, true)
        assert.equal(
          retiredOption.label,
          `${hasModelMeta ? retiredLabel : retiredId} (models.unavailable)`,
        )
        assert.equal(
          state.options.some((opt) => String(opt.label).includes('runtime.needsConfirmation')),
          false,
        )

        const clearedState = resolveModelRowState({
          catalog,
          catalogStatus: 'ready',
          kind,
          stored: '',
          t,
        })
        assert.equal(clearedState.unavailable, false)
        assert.equal(clearedState.note, '')
        assert.equal(
          clearedState.options.find((opt) => opt.value === 'auto')?.label,
          `models.operationAutoResolved:{"model":${JSON.stringify(fallbackLabel)}}`,
        )

        const bareState = resolveModelRowState({
          catalog: { ...catalog, defaults: {}, defaultsMeta: {} },
          catalogStatus: 'ready',
          kind,
          stored: '',
          t,
        })
        assert.equal(
          bareState.options.find((opt) => opt.value === 'auto')?.label,
          'models.operationAutoBare',
        )
      },
    ))
  })

  it('uses modeUnavailable placeholder (never loading) when ready model is delisted or has no listed ops', () => {
    fc.assert(fc.property(
      fc.constantFrom('image', 'video'),
      modelIdArb,
      modelIdArb,
      (kind, activeIdRaw, retiredIdRaw) => {
        const activeId = `${activeIdRaw}-active`
        const retiredId = `${retiredIdRaw}-retired`
        const catalog = {
          [kind]: [{ id: activeId, label: activeId, selectable: true, executionStatus: 'ready' }],
          models: [
            {
              id: activeId,
              label: activeId,
              operations: [{ id: 'op_primary', label: 'Primary', listed: true, output: { type: kind } }],
            },
            {
              id: retiredId,
              label: 'Retired Model',
              // Even if an upstream spec left listed: true on an unlisted model, mode row must block it.
              operations: [{ id: 'op_stale', label: 'Stale', listed: true, output: { type: kind } }],
            },
          ],
          defaults: { [kind]: activeId },
        }

        const retiredModeState = resolveModeRowState({
          catalog,
          catalogStatus: 'ready',
          kind,
          storedModel: retiredId,
          storedOperation: '',
          t,
        })
        assert.equal(retiredModeState.disabled, true)
        assert.equal(retiredModeState.options.length, 0)
        assert.equal(retiredModeState.placeholder, 'models.modeUnavailable')

        const restoredModeState = resolveModeRowState({
          catalog,
          catalogStatus: 'ready',
          kind,
          storedModel: '',
          storedOperation: '',
          t,
        })
        assert.equal(restoredModeState.disabled, false)
        assert.deepEqual(restoredModeState.options, [{ value: 'op_primary', label: 'Primary' }])
      },
    ))
  })

  it('resolves aliases and listed operations accurately for real catalog shapes', () => {
    const catalog = {
      video: [{ id: 'seedance-2-5', label: 'Seedance 2.5' }],
      models: [
        {
          id: 'minimax-h3',
          label: 'MiniMax H3',
          aliases: ['MiniMax-H3', 'h3-max'],
          operations: [{ id: 'text_to_video', label: '文生视频', listed: false, output: { type: 'video' } }],
        },
        {
          id: 'seedance-2-5',
          label: 'Seedance 2.5',
          operations: [
            { id: 'video_multi_ref', label: '全能参考', listed: true, output: { type: 'video' } },
            { id: 'legacy_op', label: '旧模式', listed: false, output: { type: 'video' } },
          ],
        },
      ],
      tools: [{ id: 'omnimux:gemini-3.8-flash', label: 'Gemini 3.8 Flash' }],
    }

    assert.equal(displayModelLabel(catalog, 'minimax-h3'), 'MiniMax H3')
    assert.equal(displayModelLabel(catalog, 'MiniMax-H3'), 'MiniMax H3')
    assert.deepEqual(
      listedOperationsForModel(catalog, 'video', 'seedance-2-5').map((o) => o.id),
      ['video_multi_ref'],
    )

    const toolAuto = resolveToolRowState({ catalog, catalogStatus: 'ready', stored: 'auto', t })
    assert.equal(toolAuto.unavailable, false)
    assert.equal(toolAuto.options.filter((o) => o.value === 'auto').length, 1)

    const toolRetired = resolveToolRowState({ catalog, catalogStatus: 'ready', stored: 'cpa:retired', t })
    assert.equal(toolRetired.unavailable, true)
    assert.equal(toolRetired.note, 'models.unavailableHint')
    assert.equal(toolRetired.options.at(-1).disabled, true)
    assert.equal(toolRetired.options.at(-1).label, 'cpa:retired (models.unavailable)')
  })

  it('displays the true Auto target (autoModelId) rather than the user pinned model inside the auto dropdown option', () => {
    const t = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key)
    const catalog = {
      image: [
        { id: 'gpt-image-2.5', label: 'GPT Image 2.5', selectable: true, executionStatus: 'ready' },
        { id: 'muse-image', label: 'Muse Image', selectable: true, executionStatus: 'ready' },
      ],
      models: [
        { id: 'gpt-image-2.5', label: 'GPT Image 2.5', operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' } }] },
        { id: 'muse-image', label: 'Muse Image', operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' } }] },
      ],
      defaults: { image: 'muse-image' },
      defaultsMeta: { image: { modelId: 'muse-image', source: 'user', autoModelId: 'gpt-image-2.5' } },
    }
    const row = resolveModelRowState({
      catalog,
      catalogStatus: 'ready',
      kind: 'image',
      stored: 'muse-image',
      t,
    })
    assert.equal(row.unavailable, false)
    assert.equal(
      row.options.find((opt) => opt.value === 'auto')?.label,
      'models.operationAutoResolved:{"model":"GPT Image 2.5"}',
    )
  })
})
