import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RECOMMENDATION_CONFIG,
  calculateRecommendationScore,
  extractRecommendationFeatures,
  sortTrendingByRecommendation,
} from './recommendation-engine.js'

const NOW = Date.parse('2026-09-13T12:00:00.000Z')

test('inspiration recommendation: 兼容灵感社区原始 row 结构（包含 published_at, stats 对象等）', () => {
  const row = {
    id: 'insp_101',
    title: 'High potential ad',
    published_at: '2026-09-11T00:00:00.000Z',
    stats: {
      views: 300000,
      likes: 15000,
      comments: 1200,
      shares: 800,
      saves: 2500,
    },
  }

  const feat = extractRecommendationFeatures(row, NOW)
  assert.equal(feat.id, 'insp_101')
  assert.equal(feat.views, 300000)
  assert.equal(feat.likes, 15000)
  assert.equal(feat.saves, 2500)
  assert.equal(feat.ageDays, 2)

  const score = calculateRecommendationScore(row, NOW)
  assert.ok(score > 50, `高质量且发布2天的内容得分 (${score}) 应高于 50 分`)
})

test('inspiration recommendation: 排序将高质量近期爆款置顶', () => {
  const rows = [
    { id: 'old_flat', views: 500000, published_at: '2026-06-01T00:00:00.000Z', stats: { views: 500000, likes: 200 } },
    { id: 'new_viral', views: 100000, published_at: '2026-09-12T00:00:00.000Z', stats: { views: 100000, likes: 8000, comments: 800, saves: 1500, shares: 600 } },
  ]

  const sorted = sortTrendingByRecommendation(rows, NOW)
  assert.equal(sorted[0].id, 'new_viral')
  assert.equal(sorted[1].id, 'old_flat')
})

test('recommendation: 特征提取防御性兜底与异常值稳健解析', () => {
  assert.equal(calculateRecommendationScore(null), 0)
  assert.equal(calculateRecommendationScore({}), 0)
  assert.equal(calculateRecommendationScore({ id: '' }), 0)

  const feat = extractRecommendationFeatures({ id: 'item_1' }, NOW)
  assert.equal(feat.id, 'item_1')
  assert.equal(feat.views, 0)
  assert.equal(feat.likes, 0)
  assert.equal(feat.shares, 0)
  assert.equal(feat.ageDays, RECOMMENDATION_CONFIG.defaultNeutralAgeDays)
})

test('recommendation: 互动加权（CES）——高收藏与高分享显著优于单薄点赞', () => {
  const baseData = { views: 100000, days: 3 }
  const videoLikesOnly = { id: 'vid_likes', ...baseData, stats: { likes: 2000, comments: 0, saves: 0, shares: 0 } }
  const videoHighValueShares = { id: 'vid_shares', ...baseData, stats: { likes: 1000, comments: 300, saves: 400, shares: 300 } }
  const scoreA = calculateRecommendationScore(videoLikesOnly, NOW)
  const scoreB = calculateRecommendationScore(videoHighValueShares, NOW)
  assert.ok(scoreB > scoreA, `高传播与收藏视频 (${scoreB}) 应大幅高于纯轻度点赞视频 (${scoreA})`)
})

test('recommendation: 时间衰减——打破远古爆款垄断，近期新爆款优先', () => {
  const ancientMegaViral = { id: 'ancient_mega', views: 10000000, days: 180, stats: { likes: 300000, comments: 10000, saves: 30000, shares: 10000 } }
  const freshRisingStar = { id: 'fresh_rising', views: 500000, days: 2, stats: { likes: 30000, comments: 4000, saves: 8000, shares: 3000 } }
  const scoreAncient = calculateRecommendationScore(ancientMegaViral, NOW)
  const scoreFresh = calculateRecommendationScore(freshRisingStar, NOW)
  assert.ok(scoreFresh > scoreAncient, `近期高互动爆款 (${scoreFresh}) 经时间衰减调节后应优于远古老片 (${scoreAncient})`)
})

test('recommendation: 冷启动黑马扶持机制——7天内高互动新视频获提权', () => {
  const newViralSeed = { id: 'new_seed', views: 20000, days: 1, stats: { likes: 800, comments: 100, saves: 200, shares: 100 } }
  const agedSameData = { id: 'aged_same', views: 20000, days: 20, stats: { likes: 800, comments: 100, saves: 200, shares: 100 } }
  const scoreNew = calculateRecommendationScore(newViralSeed, NOW)
  const scoreAged = calculateRecommendationScore(agedSameData, NOW)
  assert.ok(scoreNew > scoreAged * 2, '冷启动新苗结合时间因数得分应显著高出已过保质期的同质内容')
})

test('recommendation: 排序函数稳健、降序排列、相同分数由播放量和 id 稳定兜底', () => {
  const items = [
    { id: 'low_score', views: 500, days: 60, stats: { likes: 1 } },
    { id: 'high_score', views: 200000, days: 2, stats: { likes: 10000, comments: 1000, saves: 2000, shares: 1000 } },
    { id: 'mid_score', views: 50000, days: 5, stats: { likes: 1000, comments: 100, saves: 200, shares: 100 } },
  ]
  const sorted = sortTrendingByRecommendation(items, NOW)
  assert.equal(sorted[0].id, 'high_score')
  assert.equal(sorted[1].id, 'mid_score')
  assert.equal(sorted[2].id, 'low_score')
  assert.notEqual(sorted, items)
})
