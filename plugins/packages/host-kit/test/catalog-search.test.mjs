import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildFacetCounts,
  normalizeSearchText,
  rankCatalogItems,
  scoreCatalogItem,
  tokenizeBilingualQuery,
} from '../src/catalog-search.js'

test('normalizeSearchText folds full-width chars, punctuation, and whitespace', () => {
  assert.equal(normalizeSearchText('  ＳａａＳ！软件，录屏-演示  '), 'saas 软件 录屏-演示')
  assert.equal(normalizeSearchText(null), '')
})

test('tokenizeBilingualQuery extracts dictionary terms from unbroken Chinese phrases and drops soft stop-words', () => {
  const parsed = tokenizeBilingualQuery('美妆护肤口红种草视频')
  assert.ok(parsed.primaryTerms.includes('美妆'))
  assert.ok(parsed.primaryTerms.includes('护肤'))
  assert.ok(parsed.primaryTerms.includes('口红'))
  assert.ok(parsed.primaryTerms.includes('种草'))
  assert.equal(parsed.primaryTerms.includes('视频'), false)
  const lipstickGroup = parsed.expandedGroups.find((g) => g.term === '口红')
  assert.ok(lipstickGroup?.synonyms.includes('lipstick'))

  const durability = tokenizeBilingualQuery('防摔硬核测评开场')
  for (const term of ['防摔', '硬核', '测评', '开场']) {
    assert.ok(durability.primaryTerms.includes(term), `expected term ${term}`)
  }
  assert.equal(durability.primaryTerms.includes('摔硬'), false)
  assert.equal(durability.primaryTerms.includes('核测'), false)
  assert.equal(durability.primaryTerms.includes('评开'), false)

  const hook3s = tokenizeBilingualQuery('黄金前3秒开场钩子')
  assert.ok(hook3s.primaryTerms.includes('黄金前3秒') || hook3s.primaryTerms.includes('前3秒'))

  // Lexicon terms containing split-chars (用/和) must NOT be torn apart before masking
  assert.equal(tokenizeBilingualQuery('手机应用商店').primaryTerms.includes('手机应'), false)
  assert.ok(tokenizeBilingualQuery('手机应用商店').primaryTerms.includes('应用'))
  assert.equal(tokenizeBilingualQuery('极耐用壳').primaryTerms.includes('极耐'), false)
  assert.ok(tokenizeBilingualQuery('极耐用壳').primaryTerms.includes('耐用'))
  assert.equal(tokenizeBilingualQuery('超高饱和度海报').primaryTerms.includes('超高饱'), false)
  assert.ok(tokenizeBilingualQuery('超高饱和度海报').primaryTerms.includes('高饱和'))
})

test('rankCatalogItems matches Chinese queries to English items via bilingual synonyms and prioritizes exact title matches', () => {
  const items = [
    { id: '1', title: 'Happy Family Brunch', description: 'smiling people eating together' },
    { id: '2', title: 'App Demo: Interactive UI Screen', description: 'High-conversion screen demo for SaaS and mobile apps' },
    { id: '3', title: 'Lipstick Skincare UGC Review', description: 'Natural lighting close-up makeup testimonial' },
    { id: '4', title: '二维矢量卡通', description: '2D vector cartoon explainer' },
    { id: '5', title: 'Cartoon Vector Ad', description: 'Animated style ad' },
  ]

  // Short ASCII prefix word-boundary guard: 'app' matches 'App Demo', NOT 'Happy'; 'cal' matches 'Calorie'
  const appRanked = rankCatalogItems(items, 'app', {
    getFields: (it) => [
      { text: it.title, weight: 6 },
      { text: it.description, weight: 3 },
    ],
  })
  assert.deepEqual(appRanked.map((r) => r.item.id), ['2'])

  const calRanked = rankCatalogItems([{ id: 'c', title: 'Calorie Tracker Viral' }], 'cal', {
    getFields: (it) => [{ text: it.title, weight: 6 }],
  })
  assert.deepEqual(calRanked.map((r) => r.item.id), ['c'])

  // Single-character query preserves substring match compatibility
  const singleCharRanked = rankCatalogItems([{ id: 'a1', title: 'Ava in car' }, { id: 'a2', title: 'Ethan at home' }], 'a', {
    getFields: (it) => [{ text: it.title, weight: 1 }],
  })
  assert.equal(singleCharRanked.length, 2)

  // Punctuation-only non-empty query returns empty (never silently matches whole catalog)
  assert.deepEqual(rankCatalogItems(items, '!!!', {
    getFields: (it) => [{ text: it.title, weight: 1 }],
  }), [])

  // Short-ASCII synonym expansions require full word boundaries ('cat' must NOT match 'catch'/'catalogue'; 'man' must NOT match 'many')
  const noiseItems = [
    { id: 'catch', title: 'Eye-Catching Product Catch' },
    { id: 'catalogue', title: 'Catalogue Showcase' },
    { id: 'real-cat', title: 'Cute Cat Food Ad' },
    { id: 'many', title: 'One Product Many Moments' },
    { id: 'real-man', title: 'Young Man Grooming' },
  ]
  assert.deepEqual(
    rankCatalogItems(noiseItems, '宠物', { getFields: (it) => [{ text: it.title, weight: 6 }] }).map((r) => r.item.id),
    ['real-cat'],
  )
  assert.deepEqual(
    rankCatalogItems(noiseItems, '男生', { getFields: (it) => [{ text: it.title, weight: 6 }] }).map((r) => r.item.id),
    ['real-man'],
  )

  // Unbroken Chinese query matches English SaaS demo item
  const saasRanked = rankCatalogItems(items, 'SaaS软件录屏演示', {
    getFields: (it) => [
      { text: it.title, weight: 6 },
      { text: it.description, weight: 3 },
    ],
  })
  assert.equal(saasRanked[0]?.item.id, '2')

  // Chinese beauty query matches English lipstick UGC review
  const beautyRanked = rankCatalogItems(items, '美妆口红种草', {
    getFields: (it) => [
      { text: it.title, weight: 6 },
      { text: it.description, weight: 3 },
    ],
  })
  assert.equal(beautyRanked[0]?.item.id, '3')

  // Exact Chinese title match ranks first over synonym match
  const exactRanked = rankCatalogItems(items, '二维矢量卡通', {
    getFields: (it) => [
      { text: it.title, weight: 6 },
      { text: it.description, weight: 3 },
    ],
  })
  assert.equal(exactRanked[0]?.item.id, '4')
})

test('scoreCatalogItem rewards multi-term coverage and empty query preserves order', () => {
  const highCoverage = scoreCatalogItem(
    [{ text: 'skincare lipstick ugc review', weight: 4 }],
    '口红护肤种草',
  )
  const partialCoverage = scoreCatalogItem(
    [{ text: 'skincare serum routine', weight: 4 }],
    '口红护肤种草',
  )
  assert.ok(highCoverage.score > partialCoverage.score)

  const list = [{ id: 'b' }, { id: 'a' }]
  const passthrough = rankCatalogItems(list, '   ', {
    getFields: (it) => [{ text: it.id, weight: 1 }],
  })
  assert.deepEqual(passthrough.map((r) => r.item.id), ['b', 'a'])
})

test('buildFacetCounts deduplicates per item and sorts by count desc then id asc', () => {
  const facets = buildFacetCounts(
    [
      { category: 'hook', tags: ['a', 'a', 'b'] },
      { category: 'hook', tags: ['b'] },
      { category: 'style', tags: ['c'] },
    ],
    {
      categories: (it) => it.category,
      tags: (it) => it.tags,
    },
  )
  assert.deepEqual(facets.categories, [
    { id: 'hook', count: 2 },
    { id: 'style', count: 1 },
  ])
  assert.deepEqual(facets.tags, [
    { id: 'b', count: 2 },
    { id: 'a', count: 1 },
    { id: 'c', count: 1 },
  ])
})
