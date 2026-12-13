import { SelectionError } from './errors.js'
import { normalizeProductInput } from './store.js'

const HEADER_ALIASES = Object.freeze({
  productid: 'productId',
  product_id: 'productId',
  id: 'productId',
  商品id: 'productId',
  spu: 'productId',
  title: 'title',
  name: 'title',
  product_name: 'title',
  商品标题: 'title',
  标题: 'title',
  region: 'region',
  site: 'region',
  站点: 'region',
  coverurl: 'coverUrl',
  cover_url: 'coverUrl',
  image: 'coverUrl',
  image_url: 'coverUrl',
  主图: 'coverUrl',
  price: 'priceMin',
  pricemin: 'priceMin',
  price_min: 'priceMin',
  最低价: 'priceMin',
  价格: 'priceMin',
  pricemax: 'priceMax',
  price_max: 'priceMax',
  最高价: 'priceMax',
  currency: 'currency',
  币种: 'currency',
  commissionrate: 'commissionRate',
  commission_rate: 'commissionRate',
  commission: 'commissionRate',
  佣金率: 'commissionRate',
  totalsales: 'totalSales',
  total_sales: 'totalSales',
  总销量: 'totalSales',
  sales7d: 'sales7d',
  sales_7d: 'sales7d',
  '7天销量': 'sales7d',
  periodsales: 'periodSales',
  period_sales: 'periodSales',
  期间销量: 'periodSales',
  sales28d: 'sales28d',
  sales_28d: 'sales28d',
  '28天销量': 'sales28d',
  sales90d: 'sales90d',
  sales_90d: 'sales90d',
  '90天销量': 'sales90d',
  gmv7d: 'gmv7d',
  gmv_7d: 'gmv7d',
  '7天gmv': 'gmv7d',
  periodgmv: 'periodGmv',
  period_gmv: 'periodGmv',
  期间gmv: 'periodGmv',
  totalgmv: 'totalGmv',
  total_gmv: 'totalGmv',
  总gmv: 'totalGmv',
  growthrate: 'growthRate',
  growth_rate: 'growthRate',
  增长率: 'growthRate',
  creatorscount: 'creatorsCount',
  creators_count: 'creatorsCount',
  creators: 'creatorsCount',
  带货达人数: 'creatorsCount',
  达人数: 'creatorsCount',
  videoscount: 'videosCount',
  videos_count: 'videosCount',
  带货视频数: 'videosCount',
  rating: 'rating',
  评分: 'rating',
  reviewcount: 'reviewCount',
  review_count: 'reviewCount',
  评论数: 'reviewCount',
  listeddays: 'listedDays',
  listed_days: 'listedDays',
  上架天数: 'listedDays',
  listeddate: 'listedDate',
  listed_date: 'listedDate',
  上架时间: 'listedDate',
  shopname: 'shopName',
  shop_name: 'shopName',
  店铺名称: 'shopName',
  店铺名: 'shopName',
  shopid: 'shopId',
  shop_id: 'shopId',
  店铺id: 'shopId',
  shoptype: 'shopType',
  shop_type: 'shopType',
  店铺类型: 'shopType',
  category: 'category',
  类目: 'category',
  productcardratio: 'productCardRatio',
  product_card_ratio: 'productCardRatio',
  商品卡占比: 'productCardRatio',
  videoratio: 'videoRatio',
  video_ratio: 'videoRatio',
  视频占比: 'videoRatio',
  liveratio: 'liveRatio',
  live_ratio: 'liveRatio',
  直播占比: 'liveRatio',
  creatorratio: 'creatorRatio',
  creator_ratio: 'creatorRatio',
  达人带货占比: 'creatorRatio',
  shopaccountratio: 'shopAccountRatio',
  shop_account_ratio: 'shopAccountRatio',
  店铺号带货占比: 'shopAccountRatio',
  gmv30d: 'gmv30d',
  channelgmv30d: 'gmv30d',
  '近30天渠道gmv': 'gmv30d',
  tiktokurl: 'tiktokUrl',
  tiktok_url: 'tiktokUrl',
  商品链接: 'tiktokUrl',
  rank: 'rank',
  排名: 'rank',
})

/**
 * Parse RFC-4180 CSV text into an array of keyed objects.
 * @param {string} rawText
 */
export function parseCsvRows(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1]
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim())
      if (row.some((v) => v !== '')) rows.push(row)
      row = []
      cell = ''
      i += 1
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim())
      if (row.some((v) => v !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim())
    if (row.some((v) => v !== '')) rows.push(row)
  }
  if (rows.length < 2) return []
  const headers = rows[0].map((h) => {
    const key = h.toLowerCase().replace(/[\s-]+/g, '')
    return HEADER_ALIASES[key] || HEADER_ALIASES[h.toLowerCase().trim()] || h.trim()
  })
  const out = []
  for (let r = 1; r < rows.length; r += 1) {
    const obj = {}
    for (let c = 0; c < headers.length; c += 1) {
      if (headers[c]) obj[headers[c]] = rows[r][c] ?? ''
    }
    out.push(obj)
  }
  return out
}

/**
 * Parse and validate an external CSV or JSON product snapshot payload.
 * @param {{ content: unknown, format?: string, region?: string, name?: string }} input
 */
export function parseSnapshotPayload({ content, format, region = 'US', name = '' }) {
  if (typeof content !== 'string' && !Array.isArray(content)) {
    throw new SelectionError('invalid-request', 'content (CSV/JSON string or array) is required')
  }
  let rawRows = []
  let detectedFormat = format || 'json'
  if (Array.isArray(content)) {
    rawRows = content
    detectedFormat = 'json'
  } else {
    const trimmed = content.trim()
    if (!trimmed) throw new SelectionError('invalid-request', 'snapshot content is empty')
    if (format === 'json' || (!format && (trimmed.startsWith('[') || trimmed.startsWith('{')))) {
      try {
        const parsed = JSON.parse(trimmed)
        rawRows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : Array.isArray(parsed.products) ? parsed.products : []
        detectedFormat = 'json'
      } catch (err) {
        throw new SelectionError('invalid-json', `Failed to parse JSON snapshot: ${err.message}`)
      }
    } else {
      rawRows = parseCsvRows(trimmed)
      detectedFormat = 'csv'
    }
  }

  if (rawRows.length === 0) {
    throw new SelectionError('invalid-request', 'Invalid snapshot: no valid product rows found')
  }

  const normalized = []
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i]
    if (!row || typeof row !== 'object') continue
    const fallbackId = row.productId || row.product_id || row.id || `snap_${Date.now()}_${i + 1}`
    const fallbackTitle = row.title || row.name || row.product_name || ''
    if (!String(fallbackTitle).trim()) continue
    normalized.push(
      normalizeProductInput(
        { ...row, productId: fallbackId, rank: row.rank ?? i + 1 },
        { region, source: 'snapshot', sourceDetail: name || '导入快照' }
      )
    )
  }
  if (normalized.length === 0) {
    throw new SelectionError('invalid-request', 'Snapshot rows missing required title column')
  }
  return { format: detectedFormat, items: normalized }
}
