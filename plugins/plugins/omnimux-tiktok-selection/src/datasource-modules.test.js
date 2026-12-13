import assert from 'node:assert/strict'
import test from 'node:test'

import * as datasource from './datasource.js'
import * as snapshotParser from './snapshot-parser.js'
import * as hubNormalizer from './hub-response-normalizer.js'
import * as queryCache from './product-query-cache.js'
import { SelectionError } from './errors.js'

test('datasource preserves exact 3-symbol API and snapshot-parser reference identity', () => {
  assert.deepEqual(Object.keys(datasource).sort(), [
    'createDataSourceAdapter',
    'parseCsvRows',
    'parseSnapshotPayload',
  ])
  assert.equal(datasource.parseCsvRows, snapshotParser.parseCsvRows)
  assert.equal(datasource.parseSnapshotPayload, snapshotParser.parseSnapshotPayload)
})

test('snapshot-parser decodes BOM + RFC-4180 CSV quotes/newlines and enforces payload errors', () => {
  const csv = [
    '\uFEFF商品ID,商品标题,价格,7天销量',
    'spu_1,"Travel ""Pro"", Line1\nLine2",$19.50,1200',
  ].join('\r\n')

  const rows = snapshotParser.parseCsvRows(csv)
  assert.equal(rows.length, 1)
  const first = rows.at(0)
  assert.equal(first.productId, 'spu_1')
  assert.equal(first.title, 'Travel "Pro", Line1\nLine2')
  assert.equal(first.priceMin, '$19.50')
  assert.equal(first.sales7d, '1200')

  const snap = snapshotParser.parseSnapshotPayload({ content: csv, region: 'gb', name: 'TestCsv' })
  assert.equal(snap.format, 'csv')
  assert.equal(snap.items.length, 1)
  assert.equal(snap.items.at(0).region, 'GB')
  assert.equal(snap.items.at(0).rank, 1)

  assert.throws(
    () => snapshotParser.parseSnapshotPayload({ content: '{bad-json', format: 'json' }),
    (err) => err instanceof SelectionError && err.code === 'invalid-json',
  )
  assert.throws(
    () => snapshotParser.parseSnapshotPayload({ content: [{ id: 'only_id' }] }),
    (err) => err instanceof SelectionError && err.code === 'invalid-request',
  )
})

test('hub-response-normalizer skips recommendation blocks, inspects invalid status, and normalizes items/videos/reviews', () => {
  assert.deepEqual(hubNormalizer.inspectShopDetailStatus({ data: { exists: false } }), {
    invalid: true,
    reason: 'exists=false',
  })
  assert.deepEqual(hubNormalizer.inspectShopDetailStatus({ global_data: { region_match: false } }), {
    invalid: true,
    reason: 'region_match=false',
  })
  assert.deepEqual(hubNormalizer.inspectShopDetailStatus({ data: { error_code: 404 } }), {
    invalid: true,
    reason: 'error_code=404',
  })
  assert.deepEqual(hubNormalizer.inspectShopDetailStatus({ data: { error_code: 0 } }), {
    invalid: false,
    reason: '',
  })

  const nestedDetail = {
    data: {
      data: {
        product_data: {
          page_config: {
            components_map: [
              {
                component_name: 'feed_list_you_may_like',
                component_data: { product_info: { product_model: { name: 'Wrong Recommendation Item' } } },
              },
              {
                component_name: 'pdp_main',
                component_data: {
                  product_info: {
                    categories: [{ category_name: 'Home' }, { category_name: 'Kitchen Tools' }],
                    product_model: {
                      product_id: 'tt_900',
                      name: 'Silicone Whisk',
                      images: [{ url_list: ['https://cdn.example.com/a-heic.heic', 'https://cdn.example.com/a.jpg'] }],
                    },
                    price_model: { min_price: { sale_price: '12.90', currency_symbol: '$' } },
                    sold_info: { sold_count: '1.5k' },
                    seller_model: { shop_name: 'Chef Studio', seller_id: 's_42' },
                  },
                },
              },
            ],
          },
        },
      },
    },
  }

  const extracted = hubNormalizer.extractHubProductDetail(nestedDetail)
  assert.ok(extracted)
  assert.equal(extracted.title, 'Silicone Whisk')
  assert.equal(extracted.cover_url, 'https://cdn.example.com/a.jpg')
  assert.equal(extracted.category_name, 'Kitchen Tools')

  const normalized = hubNormalizer.normalizeHubShopItem(
    {
      product_id: 'tt_900',
      title: 'Silicone Whisk',
      sold_count: '2w',
      rating: '4.9',
      seo_url: { canonical_url: 'https://shop.tiktok.com/view/product/tt_900' },
    },
    0,
    'US',
    'rank',
    'US daily',
  )
  assert.ok(normalized)
  assert.equal(normalized.totalSales, 20000)
  assert.equal(normalized.tiktokUrl, 'https://shop.tiktok.com/view/product/tt_900')
  assert.equal(normalized.currency, '$')

  const videos = hubNormalizer.normalizeHubVideos({
    data: {
      video_list: [
        {
          aweme_info: {
            aweme_id: 'v1',
            author: { unique_id: 'chef_clip' },
            desc: 'Quick demo',
            statistics: { play_count: 3500, digg_count: 120 },
            create_time: 1700000000,
          },
        },
      ],
    },
  })
  assert.equal(videos.length, 1)
  assert.equal(videos.at(0).videoId, 'v1')
  assert.equal(videos.at(0).playCount, 3500)
  assert.match(videos.at(0).url, /@chef_clip\/video\/v1/)

  const reviews = hubNormalizer.normalizeHubReviews({
    data: { reviews: [{ review_rating: '5', review_text: 'Solid grip', author: { nickname: 'Alex' } }] },
  })
  assert.deepEqual(reviews, [{ rating: 5, text: 'Solid grip', createdAt: '', reviewer: 'Alex' }])
})

test('product-query-cache enforces sort fallback, filters, LRU/TTL eviction, in-flight dedupe, error formatting, and live merge', async () => {
  const unsorted = [
    { productId: 'p1', title: 'Alpha Cream', category: 'Beauty', shopName: 'Shop A', totalSales: 50, periodSales: null, sales7d: null, commissionRate: 15, creatorsCount: 10, shopType: '本土店', freeShipping: true, fullyManaged: false },
    { productId: 'p2', title: 'Beta Serum', category: 'Beauty', shopName: 'Shop B', totalSales: 200, periodSales: null, sales7d: null, commissionRate: 8, creatorsCount: 40, shopType: '跨境店', freeShipping: false, fullyManaged: true },
  ]
  const sorted = queryCache.sortProducts(unsorted, 'periodSales', 'desc')
  assert.deepEqual(sorted.map((x) => x.productId), ['p2', 'p1'])

  const filtered = queryCache.applyProductFilters(unsorted, {
    keyword: 'alpha',
    commissionMin: 10,
    shopType: 'local',
    tags: ['free_shipping'],
  })
  assert.deepEqual(filtered.map((x) => x.productId), ['p1'])

  let now = 1000
  const cache = queryCache.createTtlCache(2, () => now)
  cache.set('k1', 'v1', 500)
  cache.set('k2', 'v2', 500)
  assert.equal(cache.get('k1'), 'v1')
  cache.set('k3', 'v3', 500)
  assert.equal(cache.get('k2'), null)
  assert.equal(cache.get('k1'), 'v1')
  now = 1600
  assert.equal(cache.get('k1'), null)

  const inFlight = new Map()
  let runs = 0
  const runner = async () => {
    runs += 1
    return 'ok'
  }
  const [a, b] = await Promise.all([
    queryCache.dedupeInFlight(inFlight, 'same', runner),
    queryCache.dedupeInFlight(inFlight, 'same', runner),
  ])
  assert.equal(a, 'ok')
  assert.equal(b, 'ok')
  assert.equal(runs, 1)
  assert.equal(inFlight.size, 0)

  assert.match(
    queryCache.formatSocialDataErrorMessage({ code: 'CHANNEL_UNAVAILABLE' }, 'fallback', { suggestSnapshot: true }),
    /CSV\/JSON/,
  )
  assert.equal(
    queryCache.formatSocialDataErrorMessage(new Error('rate limited'), 'fallback'),
    'rate limited',
  )

  assert.deepEqual(queryCache.computeUnavailableFields([]), [
    'sales7d',
    'sales28d',
    'commissionRate',
    'channelMetrics',
  ])

  const merged = queryCache.mergeProductWithLive(
    { productId: 'p1', title: 'Base Title', category: 'Home', priceMin: 10, priceMax: 15, currency: '$', priceDisplay: '$10-$15', shopName: 'Old', shopId: 's1', coverUrl: '' },
    { productId: 'p1', title: 'Live Title', category: 'Kitchen', priceMin: 8, priceMax: 12, currency: '£', priceDisplay: '£8-£12', shopName: 'New Shop', shopId: 's2', coverUrl: 'https://cdn.example.com/c.jpg', rating: 4.8 },
  )
  assert.equal(merged.title, 'Base Title')
  assert.equal(merged.priceMin, 8)
  assert.equal(merged.currency, '£')
  assert.equal(merged.shopName, 'New Shop')
  assert.equal(merged.category, 'Home')
  assert.equal(merged.coverUrl, 'https://cdn.example.com/c.jpg')
  assert.equal(merged.rating, 4.8)
})
