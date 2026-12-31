import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ALLOWED_QUOTE_KINDS,
  BYOK_DEFAULT_BADGE,
  BYOK_PROVIDER_DISPLAY_MAP,
  IGNORED_GENERATION_WRAPPER_CODES,
  LEGACY_OPERATION_MAP,
  MAX_GENERATION_ERROR_DEPTH,
  MAX_GENERATION_ERROR_OPERATIONS,
  MAX_GENERATION_ERROR_SUGGESTED_GROUPS,
  extractGenerationErrorRecord,
  findDefaultChannelGroup,
  findSelectedChannelGroup,
  formatBillingLabel,
  formatCompactVideoDuration,
  formatOptionLabel,
  formatPointsLabel,
  formatPriceChip,
  formatPriceLabel,
  isByokGroup,
  isChannelGroupAvailable,
  mapLegacyOperation,
  parseGenerationOperationsList,
  parseGenerationSuggestedGroups,
  parseJsonEnvelope,
  parseModelAndGroup,
  readChannelRouting,
  sanitizeGenerationPricing,
} from '../src/model-contracts.js'

describe('@omnimux/client-shared/model-contracts', () => {
  it('maps legacy operation aliases including image_edit -> multi_reference and ignores Object.prototype keys', () => {
    assert.ok(Object.isFrozen(LEGACY_OPERATION_MAP))
    assert.equal(mapLegacyOperation('reference'), 'video_multi_ref')
    assert.equal(mapLegacyOperation('i2v'), 'first_frame')
    assert.equal(mapLegacyOperation('image_edit'), 'multi_reference')
    assert.equal(mapLegacyOperation('  t2i '), 'text_to_image')
    assert.equal(mapLegacyOperation('text_to_video'), 'text_to_video')
    assert.equal(mapLegacyOperation('toString'), 'toString')
    assert.equal(mapLegacyOperation(''), '')
    assert.equal(mapLegacyOperation(null), '')
  })

  it('exposes BYOK provider metadata with slash separator and no middle dot', () => {
    assert.equal(BYOK_DEFAULT_BADGE, '自备 API Key / 直连专线')
    assert.equal(BYOK_DEFAULT_BADGE.includes('·'), false)
    assert.ok(Object.isFrozen(BYOK_PROVIDER_DISPLAY_MAP))
    assert.equal(BYOK_PROVIDER_DISPLAY_MAP.fal.id, 'byok-fal')
    assert.equal(BYOK_PROVIDER_DISPLAY_MAP.fal.provider, 'fal-ai')
    assert.equal(BYOK_PROVIDER_DISPLAY_MAP.custom.chipLabel, '内部专线')
    for (const entry of Object.values(BYOK_PROVIDER_DISPLAY_MAP)) {
      assert.equal(entry.badge, BYOK_DEFAULT_BADGE)
      assert.equal(entry.badge.includes('·'), false)
    }
  })

  it('parses model@group references across standard and strict Hub modes', () => {
    assert.deepEqual(parseModelAndGroup('seedance-2-0@standard'), {
      modelId: 'seedance-2-0',
      group: 'standard',
    })
    assert.deepEqual(parseModelAndGroup('seedance-2-0@'), {
      modelId: 'seedance-2-0',
      group: null,
    })
    assert.deepEqual(
      parseModelAndGroup('seedance-2-0@a@b', { strictSingleAt: true }),
      { modelId: '', group: null },
    )
    assert.deepEqual(
      parseModelAndGroup('  seedance-2.0@standard ', {
        strictSingleAt: true,
        normalizeModelId: (id) => id.replace('.', '-'),
      }),
      { modelId: 'seedance-2-0', group: 'standard' },
    )
    assert.deepEqual(parseModelAndGroup('@only', { strictSingleAt: true }), {
      modelId: '',
      group: null,
    })
  })

  it('resolves channel routing intent, BYOK detection, defaults, and selection consistency', () => {
    const groups = [
      { id: 'standard', wireGroup: 'default', default: true, enabled: true, isAvailable: true },
      { id: 'economy', wireGroup: 'eco', enabled: true, isAvailable: true },
      { id: 'disabled-default', default: true, enabled: false, isAvailable: false },
      { id: 'byok-fal', wireGroup: 'byok-fal', category: 'byok', sourceType: 'byok', enabled: true, isAvailable: true },
    ]
    assert.equal(isByokGroup('byok-fal'), true)
    assert.equal(isByokGroup(groups[0]), false)
    assert.equal(isByokGroup(groups[3]), true)
    assert.equal(isChannelGroupAvailable(groups[2]), false)
    assert.equal(findDefaultChannelGroup(groups)?.id, 'standard')
    assert.equal(
      findDefaultChannelGroup([
        { id: 'a', default: true, enabled: true },
        { id: 'b', default: true, enabled: true },
      ]),
      undefined,
    )

    const routing = readChannelRouting(
      { channelGroupId: 'eco', allowedGroups: ['auto', 'eco'], strategy: 'cost_first' },
      'default',
    )
    assert.deepEqual(routing.requestedGroups, ['eco', 'default'])
    assert.equal(routing.strategy, 'cost_first')
    assert.equal(findSelectedChannelGroup(groups, { allowedGroups: ['eco'] })?.id, 'economy')
    assert.equal(
      findSelectedChannelGroup(groups, { channelGroupId: 'standard', allowedGroups: ['eco'] }, null, true),
      undefined,
    )
    assert.equal(
      findSelectedChannelGroup(groups, { channelGroupId: 'byok-fal', sourceType: 'byok' }, null, true)?.id,
      'byok-fal',
    )
  })

  it('sanitizes structured generation pricing, operations, suggestedGroups, and error records', () => {
    assert.equal(MAX_GENERATION_ERROR_OPERATIONS, 20)
    assert.equal(MAX_GENERATION_ERROR_SUGGESTED_GROUPS, 12)
    assert.equal(MAX_GENERATION_ERROR_DEPTH, 3)
    assert.equal(IGNORED_GENERATION_WRAPPER_CODES.has('ADAPTER_FAILED'), true)
    assert.equal(ALLOWED_QUOTE_KINDS.has('tiered'), true)

    assert.deepEqual(parseJsonEnvelope(' {"ok":true} '), { ok: true })
    assert.equal(parseJsonEnvelope('{invalid'), '{invalid')

    const pricing = sanitizeGenerationPricing({
      billing_mode: 'per_second',
      points_estimate: null,
      group_ratio: 0.5,
      quote_kind: 'tiered',
      quote_unit: 'second',
      points_range: { min: 2.4, max: 4.9 },
      points_note: '按档位计价',
      tiers: [{ tier: '720p', when: { resolution: '720p', empty: '' }, unit_usd: 0.1, points: 5 }],
      token_rates: { input: 1.5, bad: NaN },
    })
    assert.deepEqual(pricing, {
      billingMode: 'per_second',
      groupRatio: 0.5,
      pointsEstimate: null,
      pointsNote: '按档位计价',
      quoteKind: 'tiered',
      quoteUnit: 'second',
      pointsRange: { min: 2.4, max: 4.9 },
      tiers: [{ tier: '720p', when: { resolution: '720p' }, unitUsd: 0.1, points: 5 }],
      tokenRates: { input: 1.5 },
    })

    const ops = parseGenerationOperationsList(
      ['text_to_video', { id: 'first_frame', label: '首帧', label_en: 'First frame' }],
      { resolveLabel: (id) => (id === 'text_to_video' ? '文生视频' : undefined) },
    )
    assert.deepEqual(ops, [
      { id: 'text_to_video', label: '文生视频' },
      { id: 'first_frame', label: '首帧', labelEn: 'First frame' },
    ])

    const suggested = parseGenerationSuggestedGroups([
      'fast',
      { id: 'eco', group_label: '经济版', wire_group: 'eco-wire', default: true, pricing: { points_estimate: 1.2 } },
    ])
    assert.deepEqual(suggested, [
      { id: 'fast', label: 'fast' },
      { id: 'eco', label: '经济版', wireGroup: 'eco-wire', default: true, pricing: { pointsEstimate: 1.2 } },
    ])

    const rec = extractGenerationErrorRecord(
      JSON.stringify({
        error_code: 'ADAPTER_FAILED',
        model_id: 'gpt-image-2.5',
        operation_id: 'image_edit',
      }),
      { resolveOperationLabel: (id) => (id === 'multi_reference' ? '多图主体参考' : undefined) },
    )
    assert.deepEqual(rec, {
      model: 'gpt-image-2.5',
      operation: 'multi_reference',
      operationLabel: '多图主体参考',
    })
    assert.equal(extractGenerationErrorRecord({ code: 'ADAPTER_FAILED' }), undefined)
  })

  it('formats option labels and catalog price/billing labels consistently', () => {
    assert.equal(formatOptionLabel('aspectRatio', 'auto'), '自适应')
    assert.equal(formatOptionLabel('aspectRatio', 'adaptive'), '自适应')
    assert.equal(formatOptionLabel('aspectRatio', '16:9'), '16:9')
    assert.equal(formatOptionLabel('duration', -1), '自动')
    assert.equal(formatOptionLabel('duration', 5), '5s')
    assert.equal(formatOptionLabel('duration', '10S'), '10S')
    assert.equal(formatOptionLabel('sound', true), '开启')
    assert.equal(formatOptionLabel('sound', false), '关闭')

    assert.equal(formatPriceChip(0.52), '5.2折')
    assert.equal(formatPriceChip(1.43), '×1.43')
    assert.equal(formatPriceChip(1), '')

    assert.equal(formatPriceLabel({ pointsEstimate: 0 }), '≈0 积分')
    assert.equal(formatPriceLabel({ pointsEstimate: null, pointsRange: { min: 2, max: 5 } }), '≈2–5 积分')
    assert.equal(formatPriceLabel({ pointsEstimate: null, pointsRange: { min: 3, max: 3 } }), '≈3 积分')
    assert.equal(formatPriceLabel({ pointsEstimate: null, pointsNote: '按表达式计价' }), '按表达式计价')
    assert.equal(formatPriceLabel({ pointsEstimate: null, priceRatio: 0.5 }), '×0.5 倍率')
    assert.equal(formatPriceLabel(undefined), '当前参数不支持报价')
    assert.equal(formatPriceLabel(undefined, { emptyLabel: '按量计费' }), '按量计费')

    assert.equal(formatBillingLabel('per_second'), '按秒计费')
    assert.equal(formatBillingLabel('per_task'), '按条计费')
    assert.equal(formatBillingLabel('per_token'), '按量计费')
    assert.equal(formatBillingLabel('custom'), '')

    assert.equal(formatPointsLabel(4.86), '≈4.86 积分')
    assert.equal(formatPointsLabel(null), '当前参数不支持报价')
  })

  it('formats compact video durations without placeholders', () => {
    assert.equal(formatCompactVideoDuration(null), null)
    assert.equal(formatCompactVideoDuration(undefined), null)
    assert.equal(formatCompactVideoDuration(0), null)
    assert.equal(formatCompactVideoDuration(-3), null)
    assert.equal(formatCompactVideoDuration(Number.NaN), null)
    assert.equal(formatCompactVideoDuration(12.02), '12s')
    assert.equal(formatCompactVideoDuration(8.4), '8.4s')
    assert.equal(formatCompactVideoDuration(65), '1:05')
    assert.equal(formatCompactVideoDuration(120), '2:00')
    assert.equal(formatCompactVideoDuration(14.02), '14s')
    assert.equal(formatCompactVideoDuration(0.04), '1s')
  })
})
