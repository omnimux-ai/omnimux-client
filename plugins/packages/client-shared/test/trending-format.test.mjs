import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TRENDING_ACCENT_COUNT,
  TRENDING_DATA_VERSION,
  TRENDING_VIEW_BUCKETS,
  accentIndex,
  defaultTrendingFilters,
  filterTrendingVideos,
  formatCompactNumber,
  formatEngagementPercent,
} from '../src/trending/trending-format.js'

test('trending-format: formats compact counts, engagement percents, and accent slots cleanly', () => {
  assert.equal(TRENDING_DATA_VERSION, 3)
  assert.equal(formatCompactNumber(0), '0')
  assert.equal(formatCompactNumber(-5), '0')
  assert.equal(formatCompactNumber(14520000), '14.52M')
  assert.equal(formatCompactNumber(999999), '1M')
  assert.equal(formatEngagementPercent(7.44), '7.4%')
  assert.equal(formatEngagementPercent(NaN), '0%')

  const idx = accentIndex('vid-123')
  assert.ok(Number.isInteger(idx) && idx >= 0 && idx < TRENDING_ACCENT_COUNT)
  assert.equal(idx, accentIndex('vid-123'))
  assert.equal(defaultTrendingFilters().sort, 'recommend')
  assert.ok(Array.isArray(TRENDING_VIEW_BUCKETS) && TRENDING_VIEW_BUCKETS[0].value === '')
})

test('trending-format: filters by region, industry, views, engagement, and numeric days', () => {
  const items = [
    { id: '1', region: 'US', industry: 'beauty', views: 500000, engagement: 2.5, days: 5 },
    { id: '2', region: 'US', industry: 'beauty', views: 50000, engagement: 2.5, days: 5 },
    { id: '3', region: 'US', industry: 'beauty', views: 500000, engagement: 2.5, days: null },
  ]
  const filtered = filterTrendingVideos(items, {
    region: 'US',
    industry: 'beauty',
    views: '100000',
    engagement: '2',
    range: '7',
  })
  assert.deepEqual(filtered.map((x) => x.id), ['1'])
})
