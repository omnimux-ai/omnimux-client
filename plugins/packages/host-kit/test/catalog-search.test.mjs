import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildFacetCounts,
  getBilingualFallbackQuery,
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

test('narrow Chinese e-commerce synonyms match English items and enforce 4+ char ASCII word boundaries', () => {
  const catalog = [
    { id: 'skincare', title: 'Daily Skincare Serum Routine' },
    { id: 'sneakers', title: 'Pro Running Sneakers Promo' },
    { id: 'candle', title: 'Scented Soy Candles Lifestyle' },
    { id: 'tea-room', title: 'Zen Tea Room Interior' },
    { id: 'bathroom', title: 'Modern Bathroom Interior' },
    { id: 'macro', title: 'Tabletop Still Life Macro Shot' },
    { id: 'poster', title: 'Flash Sale Promotional Poster' },
    { id: 'earbuds', title: 'Wireless Earbuds Unboxing' },
    { id: 'kitchen', title: 'Modern Kitchen Appliance Demo' },
    { id: 'cat-food', title: 'Healthy Cat Food UGC Review' },
    { id: 'beverage', title: 'Iced Fruit Beverage Commercial' },
    { id: 'coat', title: 'Autumn Trench Coat Lookbook' },
    { id: 'noise-wearing', title: 'Wearing During Spring Sale' },
    { id: 'noise-wheel', title: 'Spinning Prize Wheel' },
    { id: 'noise-fluorescent', title: 'Fluorescent Iridescent Glow' },
    { id: 'noise-floral', title: 'Floral Coral Bouquet' },
    { id: 'noise-watch', title: 'Home Watch Party Product Placement' },
    { id: 'real-ring', title: 'Minimal Gold Ring Close-up' },
    { id: 'real-heel', title: 'High Heel Editorial Walk' },
    { id: 'real-oral', title: 'Oral Care Toothbrush Ad' },
    { id: 'real-watch', title: 'Luxury Wristwatch Showcase' },
  ]
  const searchIds = (q) => rankCatalogItems(catalog, q, { getFields: (it) => [{ text: it.title, weight: 6 }] }).map((r) => r.item.id)

  for (const [query, expectedId] of [
    ['玻尿酸', 'skincare'],
    ['跑鞋', 'sneakers'],
    ['蜡烛', 'candle'],
    ['香薰蜡烛', 'candle'],
    ['茶室', 'tea-room'],
    ['静物', 'macro'],
    ['大促主图海报', 'poster'],
    ['降噪蓝牙耳机', 'earbuds'],
    ['榨汁杯', 'kitchen'],
    ['猫粮', 'cat-food'],
    ['气泡果茶', 'beverage'],
    ['风衣', 'coat'],
  ]) {
    assert.ok(searchIds(query).includes(expectedId), `expected ${query} to match ${expectedId}, got ${JSON.stringify(searchIds(query))}`)
  }

  // 4+ char ASCII synonym expansions allow simple plurals while blocking substring false positives
  const ringHits = searchIds('戒指')
  assert.ok(ringHits.includes('real-ring'))
  assert.equal(ringHits.includes('noise-wearing'), false)

  const heelHits = searchIds('高跟鞋')
  assert.ok(heelHits.includes('real-heel'))
  assert.equal(heelHits.includes('noise-wheel'), false)

  const scentHits = searchIds('香薰')
  assert.ok(scentHits.includes('candle'))
  assert.equal(scentHits.includes('noise-fluorescent'), false)

  const oralHits = searchIds('口腔')
  assert.ok(oralHits.includes('real-oral'))
  assert.equal(oralHits.includes('noise-floral'), false)

  const watchHits = searchIds('手表')
  assert.ok(watchHits.includes('real-watch'))
  assert.equal(watchHits.includes('noise-watch'), false)

  // '茶室' stays focused on tea/zen items and does not pull bathroom interiors
  assert.equal(searchIds('茶室').includes('bathroom'), false)

  // '海报' stays intact in multi-term poster/promo queries
  assert.ok(tokenizeBilingualQuery('跑鞋大促主图海报').primaryTerms.includes('海报'))

  // 3-char alphabetic ASCII synonyms allow simple plurals while blocking substring false positives
  const pluralItems = [
    { id: 'pets', title: 'Cute Pets Routine' },
    { id: 'cats', title: 'Two Cats Playing' },
    { id: 'dogs', title: 'Happy Dogs Running' },
    { id: 'cups', title: 'Ceramic Cups Set' },
    { id: 'mugs', title: 'Insulated Mugs Demo' },
    { id: 'bags', title: 'Leather Bags Haul' },
    { id: 'catch', title: 'Eye-Catching Product Catch' },
    { id: 'catalogue', title: 'Catalogue Showcase' },
    { id: 'many', title: 'One Product Many Moments' },
  ]
  const pluralIds = (q) => rankCatalogItems(pluralItems, q, { getFields: (it) => [{ text: it.title, weight: 6 }] }).map((r) => r.item.id)
  assert.ok(pluralIds('宠物').includes('pets'))
  assert.ok(pluralIds('猫').includes('cats'))
  assert.ok(pluralIds('狗').includes('dogs'))
  assert.ok(pluralIds('杯子').includes('cups'))
  assert.ok(pluralIds('保温杯').includes('mugs'))
  assert.ok(pluralIds('包包').includes('bags'))
  assert.equal(pluralIds('宠物').includes('catch'), false)
  assert.equal(pluralIds('宠物').includes('catalogue'), false)
  assert.equal(pluralIds('男生').includes('many'), false)
})

test('getBilingualFallbackQuery returns focused alphabetic English peers and preserves explicit alphanumeric tokens', () => {
  assert.equal(getBilingualFallbackQuery('玻尿酸'), 'skincare')
  assert.equal(getBilingualFallbackQuery('跑鞋'), 'sneaker')
  assert.equal(getBilingualFallbackQuery('蜡烛'), 'candle')
  assert.equal(getBilingualFallbackQuery('香水'), 'perfume')
  assert.equal(getBilingualFallbackQuery('茶室'), 'tea')
  assert.equal(getBilingualFallbackQuery('静物'), 'still life')
  assert.equal(getBilingualFallbackQuery('大促'), 'promo')
  assert.equal(getBilingualFallbackQuery('海报'), 'poster')
  assert.equal(getBilingualFallbackQuery('双11'), 'sale')
  assert.equal(getBilingualFallbackQuery('礼盒'), 'gift')
  assert.equal(getBilingualFallbackQuery('手表'), 'wristwatch')
  assert.equal(getBilingualFallbackQuery('手机壳'), 'phone')
  assert.equal(getBilingualFallbackQuery('相机'), 'camera')
  assert.equal(getBilingualFallbackQuery('键盘'), 'keyboard')
  assert.equal(getBilingualFallbackQuery('台灯'), 'lamp')
  assert.equal(getBilingualFallbackQuery('洗发水'), 'shampoo')
  assert.equal(getBilingualFallbackQuery('汽车'), 'car')
  assert.equal(getBilingualFallbackQuery('墨镜'), 'sunglasses')
  assert.equal(getBilingualFallbackQuery('戒指'), 'jewelry')
  assert.equal(getBilingualFallbackQuery('海边'), 'beach')
  assert.equal(getBilingualFallbackQuery('多巴胺'), 'dopamine')
  assert.equal(getBilingualFallbackQuery('冬季'), 'winter')
  assert.equal(getBilingualFallbackQuery('15s玻尿酸'), 'skincare')
  assert.equal(getBilingualFallbackQuery('skincare serum'), '')
  assert.equal(getBilingualFallbackQuery('玻尿酸 skincare'), '')
  assert.equal(getBilingualFallbackQuery('3C耳机'), '')
  assert.equal(getBilingualFallbackQuery('iPhone15 手机壳'), '')
  assert.equal(getBilingualFallbackQuery('PS5 耳机'), '')
  assert.equal(getBilingualFallbackQuery('SPF50 防晒'), '')
  assert.equal(getBilingualFallbackQuery('3D 蜡烛'), '')
  assert.equal(getBilingualFallbackQuery('!!!'), '')
  assert.equal(getBilingualFallbackQuery(''), '')
})

test('warm lighting, study, restaurant, and cafe clusters match focused items with word-boundary guards', () => {
  const catalog = [
    { id: 'warm-portrait', title: 'Warm Light Portrait' },
    { id: 'amber-glow', title: 'Amber Glow Close-up' },
    { id: 'golden-candle', title: 'Golden Hour Candle' },
    { id: 'soft-zh', title: '古偶唯美柔光' },
    { id: 'noise-chamber', title: 'Chamber Music Hall' },
    { id: 'study-ava', title: 'Ava in the Study' },
    { id: 'home-office', title: 'Home Office Desk Setup' },
    { id: 'library', title: 'Library Reading' },
    { id: 'noise-desktop', title: 'Desktop App Demo' },
    { id: 'noise-studio', title: 'Studio Portrait' },
    { id: 'noise-studying', title: 'Student Studying' },
    { id: 'restaurant', title: 'Fine Dining Restaurant' },
    { id: 'dining-room', title: 'Cozy Dining Room' },
    { id: 'cafe', title: 'Dorothy Storyteller Cafe' },
    { id: 'cafe-latte', title: 'Cafe Latte Pour' },
    { id: 'coffee-shop', title: 'Coffee Shop Vlog' },
    { id: 'noise-wine', title: 'Red Wine Pouring Video' },
    { id: 'noise-juice', title: 'Fresh Orange Juice Splash' },
    { id: 'noise-soda', title: 'Sparkling Soda Commercial' },
    { id: 'noise-ice', title: 'Crystal Ice Cubes Macro' },
    { id: 'noise-matcha', title: 'Matcha Latte Whisking' },
    { id: 'bathroom', title: 'Modern Bathroom Interior' },
  ]
  const searchIds = (q) => rankCatalogItems(catalog, q, { getFields: (it) => [{ text: it.title, weight: 6 }] }).map((r) => r.item.id)

  for (const q of ['暖光', '柔光', '暖调']) {
    const hits = searchIds(q)
    for (const expected of ['warm-portrait', 'amber-glow', 'golden-candle', 'soft-zh']) {
      assert.ok(hits.includes(expected), `expected ${q} to match ${expected}, got ${JSON.stringify(hits)}`)
    }
    assert.equal(hits.includes('noise-chamber'), false, `${q} must not match Chamber via substring amber`)
  }

  for (const q of ['书房', '书桌', '居家办公']) {
    const hits = searchIds(q)
    for (const expected of ['study-ava', 'home-office', 'library']) {
      assert.ok(hits.includes(expected), `expected ${q} to match ${expected}, got ${JSON.stringify(hits)}`)
    }
    for (const blocked of ['noise-desktop', 'noise-studio', 'noise-studying', 'bathroom']) {
      assert.equal(hits.includes(blocked), false, `${q} must not match ${blocked}`)
    }
  }

  for (const q of ['餐厅', '饭店', '西餐厅']) {
    const hits = searchIds(q)
    for (const expected of ['restaurant', 'dining-room']) {
      assert.ok(hits.includes(expected), `expected ${q} to match ${expected}, got ${JSON.stringify(hits)}`)
    }
    for (const blocked of ['cafe', 'bathroom']) {
      assert.equal(hits.includes(blocked), false, `${q} must not match ${blocked}`)
    }
  }

  for (const q of ['咖啡馆', '咖啡厅']) {
    const hits = searchIds(q)
    for (const expected of ['cafe-latte', 'coffee-shop']) {
      assert.ok(hits.includes(expected), `expected ${q} to match ${expected}, got ${JSON.stringify(hits)}`)
    }
    for (const blocked of ['restaurant', 'noise-wine', 'noise-juice', 'noise-soda', 'noise-ice', 'noise-matcha']) {
      assert.equal(hits.includes(blocked), false, `${q} must not match ${blocked}`)
    }
  }

  // Non-compositional compounds mask covered shorter cross-cluster terms while keeping distinct repeats
  assert.deepEqual(tokenizeBilingualQuery('咖啡馆').primaryTerms, ['咖啡馆'])
  assert.deepEqual(tokenizeBilingualQuery('咖啡厅').primaryTerms, ['咖啡厅'])
  assert.ok(tokenizeBilingualQuery('咖啡馆咖啡').primaryTerms.includes('咖啡馆'))
  assert.ok(tokenizeBilingualQuery('咖啡馆咖啡').primaryTerms.includes('咖啡'))
  assert.deepEqual(tokenizeBilingualQuery('居家办公').primaryTerms, ['居家办公'])
  assert.equal(tokenizeBilingualQuery('背景音乐').primaryTerms.includes('背景'), false)
  assert.equal(tokenizeBilingualQuery('无火香薰').primaryTerms.includes('香薰'), false)
  assert.equal(tokenizeBilingualQuery('咖啡机').primaryTerms.includes('咖啡'), false)
  assert.equal(tokenizeBilingualQuery('运动鞋').primaryTerms.includes('运动'), false)

  // Multi-intent compositional compounds retain their secondary lexicon terms
  assert.ok(tokenizeBilingualQuery('痛点反转').primaryTerms.includes('痛点反转'))
  assert.ok(tokenizeBilingualQuery('痛点反转').primaryTerms.includes('痛点'))
  assert.ok(tokenizeBilingualQuery('种草图文').primaryTerms.includes('种草图文'))
  assert.ok(tokenizeBilingualQuery('种草图文').primaryTerms.includes('种草'))
  assert.ok(tokenizeBilingualQuery('产品特写').primaryTerms.includes('产品特写'))
  assert.ok(tokenizeBilingualQuery('产品特写').primaryTerms.includes('特写'))

  for (const [query, expectedFallback] of [
    ['暖光', 'warm light'],
    ['柔光', 'soft light'],
    ['烛光', 'candlelight'],
    ['书房', 'study'],
    ['书桌', 'desk'],
    ['居家办公', 'home office'],
    ['餐厅', 'restaurant'],
    ['饭店', 'restaurant'],
    ['餐桌', 'dining room'],
    ['咖啡馆', 'cafe'],
    ['咖啡厅', 'cafe'],
  ]) {
    assert.equal(getBilingualFallbackQuery(query), expectedFallback, `unexpected fallback for ${query}`)
  }
})
