import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CARD_CHROME_RATIO,
  DEFAULT_ASPECT_RATIO,
  cardRatioOf,
  cardHeightOf,
  distributeColumns,
  columnsForWidth,
} from './masonry-layout.js'

describe('dsh-ui-kit/masonry-layout', () => {
  it('resolves ratios from explicit dimensions, resolution strings, and lanes', () => {
    assert.equal(DEFAULT_ASPECT_RATIO, 9 / 16)
    assert.equal(CARD_CHROME_RATIO, 0.15)
    assert.equal(cardRatioOf(null), DEFAULT_ASPECT_RATIO)
    assert.equal(cardRatioOf({ lane: 'assets' }), 3 / 4)
    assert.equal(cardRatioOf({ lane: 'featured' }), 16 / 10)
    assert.equal(cardRatioOf({ lane: 'skills' }), 3 / 2)
    assert.equal(cardRatioOf({ raw: { coverWidth: 1920, coverHeight: 1080 } }), 1920 / 1080)
    assert.equal(cardRatioOf({ raw: { resolution: '1080 × 1920' } }), 1080 / 1920)
  })

  it('distributes items deterministically to shortest columns and honors custom heightOf', () => {
    assert.deepEqual(distributeColumns([], 3), [[], [], []])
    const items = [
      { id: 'wide', raw: { resolution: '1920x1080' } },
      { id: 'tall', raw: { resolution: '1080x1920' } },
      { id: 'wide2', raw: { resolution: '1920x1080' } },
    ]
    const buckets = distributeColumns(items, 2)
    assert.deepEqual(buckets[0].map((x) => x.id), ['wide', 'wide2'])
    assert.deepEqual(buckets[1].map((x) => x.id), ['tall'])

    const custom = distributeColumns(
      [{ id: 'a', h: 300 }, { id: 'b', h: 100 }, { id: 'c', h: 120 }],
      2,
      undefined,
      (x) => x.h,
    )
    assert.deepEqual(custom[0].map((x) => x.id), ['a'])
    assert.deepEqual(custom[1].map((x) => x.id), ['b', 'c'])
  })

  it('derives clamped column counts from container width', () => {
    assert.equal(columnsForWidth(0), 2)
    assert.equal(columnsForWidth(-10), 2)
    assert.equal(columnsForWidth(Number.NaN), 2)
    assert.equal(columnsForWidth(800, { minColWidth: 180, gap: 16, maxCols: 6 }), 4)
    assert.equal(columnsForWidth(2000, { minColWidth: 180, gap: 16, maxCols: 6 }), 6)
  })
})
