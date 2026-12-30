import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CORE_CURATED_MEDIA_PARAMS,
  KNOWN_DEFERRED_ADVANCED_PARAMS,
  estimateChannelMediaCost,
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  formatOutputFormatLabel,
  getAspectRatioCssBox,
  getAspectRatioGeometry,
  sanitizeGenerationPricing,
} from '../src/model-contracts.js'

describe('model-contracts: parameter policy & labels', () => {
  it('separates curated core parameters cleanly from deferred parameters', () => {
    for (const kind of ['image', 'video']) {
      const overlap = CORE_CURATED_MEDIA_PARAMS[kind].filter((key) => KNOWN_DEFERRED_ADVANCED_PARAMS[kind].includes(key))
      assert.deepEqual(overlap, [])
    }
    assert.ok(CORE_CURATED_MEDIA_PARAMS.image.includes('quality'))
    assert.ok(CORE_CURATED_MEDIA_PARAMS.image.includes('background'))
    assert.ok(CORE_CURATED_MEDIA_PARAMS.video.includes('sound'))
  })

  it('formats quality, background, and output format labels consistently', () => {
    assert.equal(formatImageQualityLabel('hd', 'hd', 'popover'), '高清')
    assert.equal(formatImageQualityLabel('hd', 'hd', 'summary'), '高')
    assert.equal(formatImageQualityLabel('custom_tier', 'Custom Tier'), 'Custom Tier')
    assert.equal(formatImageBackgroundLabel('transparent', 'transparent'), '透明')
    assert.equal(formatImageBackgroundLabel('opaque', 'opaque'), '不透明')
    assert.equal(formatOutputFormatLabel('webp'), 'WEBP')
  })
})

describe('model-contracts: aspect ratio geometry', () => {
  it('never collapses 2:3, 3:2, adaptive, or arbitrary ratios to dots', () => {
    for (const ratio of ['1:1', '16:9', '9:16', '4:3', '3:4', '2:3', '3:2', '4:5', '1:4', '21:9', 'auto', 'adaptive']) {
      const box = getAspectRatioCssBox(ratio, 20)
      assert.ok(box.width >= 6 && box.height >= 6, `${ratio} collapsed: ${JSON.stringify(box)}`)
    }
    assert.equal(getAspectRatioCssBox('auto', 20).isDashed, true)
    assert.equal(getAspectRatioCssBox('adaptive', 20).isDashed, true)
    assert.equal(getAspectRatioGeometry('adaptive').isDashed, true)
    assert.equal(getAspectRatioCssBox('2:3', 20).height > getAspectRatioCssBox('2:3', 20).width, true)
    assert.equal(getAspectRatioCssBox('3:2', 20).width > getAspectRatioCssBox('3:2', 20).height, true)
  })
})

describe('model-contracts: dimension- & duration-aware cost estimation', () => {
  it('computes tiered image costs by resolution, quality, and batch count', () => {
    const pricing = {
      quoteKind: 'tiered',
      tiers: [
        { tier: '1k-low', when: { resolution: '1K', quality: 'low' }, unitUsd: 0.01, points: 0.1 },
        { tier: '4k-high', when: { resolution: '4K', quality: 'high' }, unitUsd: 0.16, points: 1.6 },
      ],
    }
    assert.deepEqual(
      estimateChannelMediaCost({ pricing, kind: 'image', count: 1, dimensions: { resolution: '1k', quality: 'low' } }),
      { mode: 'exact', points: 0.1, text: '0.1' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing, kind: 'image', count: 4, dimensions: { resolution: '4K', quality: 'high' } }),
      { mode: 'exact', points: 6.4, text: '6.4' },
    )
    assert.equal(
      estimateChannelMediaCost({ pricing, kind: 'image', count: 1, dimensions: { resolution: '2K', quality: 'medium' } }),
      null,
    )
  })

  it('computes per-second tiered video costs and falls back truthfully on auto duration / dynamic / token', () => {
    const pricing = {
      quoteKind: 'tiered',
      quoteUnit: 'second',
      billingMode: 'per_second',
      tiers: [
        { when: { resolution: '720p' }, unitUsd: 0.08, points: 4 },
        { when: { resolution: '1080p' }, unitUsd: 0.16, points: 8 },
      ],
    }
    assert.deepEqual(
      estimateChannelMediaCost({ pricing, kind: 'video', duration: 8, dimensions: { resolution: '720p' } }),
      { mode: 'exact', points: 6.4, text: '6.4' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing, kind: 'video', duration: -1, dimensions: { resolution: '1080p' } }),
      { mode: 'rate', points: 8, text: '8', suffix: '/5秒' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing, kind: 'video', duration: -1, dimensions: {} }),
      { mode: 'range', min: 4, max: 8, text: '4–8', suffix: '/5秒' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing: { quoteKind: 'token', pointsNote: '按词元计费' }, kind: 'image' }),
      { mode: 'note', text: '按词元计费' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing: { quoteKind: 'dynamic' }, kind: 'video' }),
      { mode: 'note', text: '动态计价' },
    )
    assert.equal(estimateChannelMediaCost({ pricing: null, points: null }), null)
  })

  it('preserves boolean and numeric tier dimensions in sanitizeGenerationPricing for sound-tiered video quotes', () => {
    const rawPricing = {
      quoteKind: 'tiered',
      quoteUnit: 'second',
      billingMode: 'per_second',
      tiers: [
        { when: { resolution: '720p', sound: false }, unitUsd: 0.08, points: 4 },
        { when: { resolution: '720p', sound: true }, unitUsd: 0.12, points: 6 },
      ],
    }
    const sanitized = sanitizeGenerationPricing(rawPricing)
    assert.equal(sanitized.tiers[0].when.sound, false)
    assert.equal(sanitized.tiers[1].when.sound, true)
    assert.deepEqual(
      estimateChannelMediaCost({ pricing: sanitized, kind: 'video', duration: 10, dimensions: { resolution: '720p', sound: 'true' } }),
      { mode: 'exact', points: 12, text: '12' },
    )
    assert.deepEqual(
      estimateChannelMediaCost({ pricing: sanitized, kind: 'video', duration: 10, dimensions: { resolution: '720p', sound: 'false' } }),
      { mode: 'exact', points: 8, text: '8' },
    )
  })
})
