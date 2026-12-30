import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyParameterLineConstraint,
  computeDurationDomain,
  matchEffectiveVideoVariant,
  mergeEffectiveVideoVariants,
  mergeOperationParameters,
  narrowParametersByConstraints,
  normalizeProjectedDuration,
  projectMediaParameterDomains,
  resolveSoundDomain,
} from '../src/index.js'

describe('projection: operation merge & line narrowing', () => {
  it('replaces whole fields with operation overrides and strips background when omitted by operation', () => {
    const merged = mergeOperationParameters(
      {
        aspectRatio: { options: ['1:1', '16:9'], defaultValue: '1:1' },
        background: { options: ['opaque', 'transparent'], defaultValue: 'opaque' },
      },
      {
        resolution: { options: ['1K', '2K'], defaultValue: '2K' },
      },
      { operationId: 'image_to_image', modelDeclaresAnyOpParams: true },
    )
    assert.deepEqual(merged.resolution.options, ['1K', '2K'])
    assert.equal('background' in merged, false)

    const upscale = mergeOperationParameters(
      { aspectRatio: { options: ['1:1'] }, quality: { options: ['high'] } },
      { resolution: { options: ['4K'], defaultValue: '4K' } },
      { operationId: 'image_upscale' },
    )
    assert.deepEqual(Object.keys(upscale), ['resolution'])
  })

  it('narrows constraints strictly without widening and supports case-insensitive resolution', () => {
    const base = {
      resolution: { options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }], defaultValue: '2K', caseInsensitive: true },
      quality: { options: [{ value: 'low', label: 'low' }, { value: 'high', label: 'high' }], defaultValue: 'high' },
    }
    const narrowed = narrowParametersByConstraints(base, {
      resolution: { fixed: '1k' },
      quality: { supported: false },
    })
    assert.equal(narrowed.resolution.options.length, 1)
    assert.equal(narrowed.resolution.defaultValue, '1K')
    assert.equal(narrowed.quality.supported, false)
    assert.deepEqual(narrowed.quality.options, [])
    // Impossible fixed value leaves original contract intact (never widens to un-declared value).
    assert.equal(applyParameterLineConstraint('resolution', base.resolution, { fixed: '8K' }), null)
  })
})

describe('projection: grouped effective video variants & sound states', () => {
  const variants = [
    {
      id: 'video_multi_ref',
      listed: true,
      output: { type: 'video' },
      parameters: {
        aspectRatio: { options: [{ value: '16:9', label: '16:9' }, { value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
        resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p', caseInsensitive: true },
        duration: { range: { min: 4, max: 10, step: 1 }, defaultValue: 4 },
        sound: { options: [{ value: true, label: '开启' }], defaultValue: true },
      },
    },
    {
      id: 'video_multi_ref',
      listed: true,
      output: { type: 'video' },
      parameters: {
        aspectRatio: { options: [{ value: '16:9', label: '16:9' }, { value: '2:3', label: '2:3' }], defaultValue: '16:9' },
        resolution: { options: [{ value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }], defaultValue: '720p', caseInsensitive: true },
        duration: { range: { min: 11, max: 15, step: 1 }, defaultValue: 11 },
        sound: { options: [{ value: false, label: '关闭' }], defaultValue: false },
      },
    },
  ]

  it('merges contiguous duration ranges, unions enums, and resolves 3-state sound accurately', () => {
    const merged = mergeEffectiveVideoVariants(variants, 'video_multi_ref')
    assert.deepEqual(merged.duration.range, { min: 4, max: 15, step: 1 })
    assert.deepEqual(merged.resolution.options.map((o) => o.value), ['720p', '1080p'])
    assert.deepEqual(merged.aspectRatio.options.map((o) => o.value), ['16:9', 'adaptive', '2:3'])
    assert.deepEqual(merged.sound, { supported: true, defaultValue: true })

    assert.deepEqual(resolveSoundDomain([{ supported: false, fixed: true }]), { supported: false, fixed: true, defaultValue: true })
    assert.deepEqual(resolveSoundDomain([{ options: [{ value: false }], defaultValue: false }]), { supported: false, fixed: false, defaultValue: false })
    assert.deepEqual(resolveSoundDomain([undefined]), { supported: false })
  })

  it('reconciles sibling parameters to stay inside one coherent variant on change', () => {
    const res = matchEffectiveVideoVariant(
      variants,
      'video_multi_ref',
      { resolution: '1080p', duration: 4, sound: true },
      'resolution',
    )
    assert.equal(res.variant, variants[1])
    assert.equal(res.reconciledParams.resolution, '1080p')
    assert.equal(res.reconciledParams.duration, 11)
    assert.equal(res.reconciledParams.sound, false)
  })
})

describe('projection: projectMediaParameterDomains & duration normalization', () => {
  it('never fabricates video ratios, resolutions, sound, or duration when omitted', () => {
    const domains = projectMediaParameterDomains({
      kind: 'video',
      model: { raw: { operations: [{ id: 'text_to_video', listed: true, output: { type: 'video' } }], parameters: {} } },
      channel: { id: 'default' },
    })
    assert.equal(domains.isGrouped, false)
    assert.deepEqual(domains.aspectRatio.options, [])
    assert.deepEqual(domains.resolution.options, [])
    assert.equal(domains.resolution.defaultValue, undefined)
    assert.deepEqual(domains.sound, { supported: false })
    assert.equal(domains.duration.declared, false)
    assert.deepEqual(domains.outputFormat.options, [])
  })

  it('projects image quality/background/outputFormat with readOnly flags and canonical auto/adaptive values', () => {
    const domains = projectMediaParameterDomains({
      kind: 'image',
      model: {
        raw: {
          parameters: {
            aspectRatio: { options: ['auto', '2:3', '3:2'], defaultValue: 'auto' },
            resolution: { options: ['1K', '2K'], defaultValue: '2K', caseInsensitive: true },
            quality: { options: ['low', 'medium', 'high'], defaultValue: 'medium' },
            background: { options: ['opaque', 'transparent'], defaultValue: 'opaque' },
            outputFormat: { options: ['png', 'webp'], defaultValue: 'png' },
          },
        },
      },
      channel: {
        constraints: { parameters: { resolution: { fixed: '1K' } } },
      },
    })
    assert.equal(domains.aspectRatio.defaultValue, 'auto')
    assert.equal(domains.aspectRatio.options[0].label, '自适应')
    assert.equal(domains.resolution.readOnly, true)
    assert.equal(domains.resolution.defaultValue, '1K')
    assert.deepEqual(domains.quality.options.map((o) => o.value), ['low', 'medium', 'high'])
    assert.deepEqual(domains.background.options.map((o) => o.value), ['opaque', 'transparent'])
    assert.deepEqual(domains.outputFormat.options.map((o) => o.value), ['png', 'webp'])
  })

  it('handles fractional duration steps and impossible ranges cleanly', () => {
    assert.equal(normalizeProjectedDuration(0.7, { declared: true, min: 0.1, max: 1, step: 0.1 }), 0.7)
    const impossible = computeDurationDomain({ range: { min: 4, max: 8, step: 1 } }, { fixed: 12 })
    assert.deepEqual(impossible.options, [])
    assert.equal(impossible.defaultValue, null)
  })

  it('handles fixed-silent sound variants, disabled duration fallback, and caseInsensitive union order-independently', () => {
    const vA = {
      id: 'video_multi_ref',
      listed: true,
      output: { type: 'video' },
      parameters: {
        resolution: { options: ['720p'], defaultValue: '720p' },
        sound: { supported: false, fixed: false },
        outputFormat: { options: ['MP4'] },
        duration: { supported: false },
      },
    }
    const vB = {
      id: 'video_multi_ref',
      listed: true,
      output: { type: 'video' },
      parameters: {
        resolution: { options: ['1080p'], defaultValue: '1080p' },
        sound: { supported: true, defaultValue: true },
        outputFormat: { options: ['mp4'], caseInsensitive: true },
        duration: { options: [5, 10], defaultValue: 5 },
      },
    }
    const mAB = matchEffectiveVideoVariant([vA, vB], 'video_multi_ref', { resolution: '720p', sound: false })
    const mBA = matchEffectiveVideoVariant([vB, vA], 'video_multi_ref', { resolution: '720p', sound: false })
    assert.equal(mAB.variant.parameters.resolution.defaultValue, '720p')
    assert.equal(mBA.variant.parameters.resolution.defaultValue, '720p')

    const merged = mergeEffectiveVideoVariants([vA, vB], 'video_multi_ref')
    assert.equal(merged.outputFormat.options.length, 1)
    assert.equal(merged.duration.supported, undefined)
    assert.deepEqual(merged.duration.options.map((o) => o.value), [5, 10])
    assert.equal(computeDurationDomain({ supported: false, options: [5] }).declared, false)
  })
})
