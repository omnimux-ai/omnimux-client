import { currencyForRegion } from './constants.js'
import { normalizeProductInput } from './store.js'

const RECOMMENDATION_BLOCK_RE =
  /^(?:top_reviewed_products|feed_list_you_may_like|feed_list_more_from|video_list|related_link|feed_list|recommend_products)$/i

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function pickScalar(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val.trim() !== '') return val.trim()
  return null
}

function pickFirstNonEmptyArray(candidates) {
  for (const list of candidates) {
    if (Array.isArray(list) && list.length > 0) return list
  }
  return []
}

function isHeicImageUrl(url) {
  const s = String(url || '').trim()
  if (!s) return false
  return /\.(?:heic|heif)(?:[?#]|$)/i.test(s) || /(?:crop|resize|origin)-heic|format=heic/i.test(s)
}

function parseCompactCount(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val !== 'string') return null
  const text = val.trim()
  if (!text) return null
  const m = text.match(/^(?:sold|已售)?\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*([kKmMwW万])?\s*(?:\+|sold|已售|reviews?|条|件|笔)?\s*$/i)
  if (m) {
    const num = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(num)) return null
    const unit = (m[2] || '').toLowerCase()
    if (unit === 'k') return Math.round(num * 1000)
    if (unit === 'm') return Math.round(num * 1000000)
    if (unit === 'w' || unit === '万') return Math.round(num * 10000)
    return num
  }
  const plain = Number(text.replace(/[,+\s]/g, ''))
  return Number.isFinite(plain) ? plain : null
}

function parsePriceNumeric(val, kind = 'min') {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val !== 'string') return null
  const raw = val.trim()
  if (!raw) return null
  const rangeParts = raw.split(/\s*(?:-|~|–|—)\s*/).filter(Boolean)
  if (rangeParts.length > 1) {
    const chosen = kind === 'max' ? rangeParts[rangeParts.length - 1] : rangeParts[0]
    const parsedPart = parsePriceNumeric(chosen, kind)
    if (parsedPart !== null) return parsedPart
  }
  const stripped = raw.replace(/^(?:US\$|S\$|MX\$|R\$|RM|Rp|[$£€¥₱₫])\s*/i, '').replace(/,/g, '').trim()
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(stripped)) {
    const m = raw.match(/(\d+(?:,\d{3})*(?:\.\d+)?)/)
    if (!m) return null
    const n = Number(m[1].replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  const n = Number(stripped)
  return Number.isFinite(n) ? n : null
}

function extractPriceValue(raw, kind = 'min') {
  const priceObj = isPlainObject(raw.price) ? raw.price : null
  const priceInfo = isPlainObject(raw.product_price_info)
    ? raw.product_price_info
    : isPlainObject(raw.price_info)
      ? raw.price_info
      : isPlainObject(raw.sku_info?.price)
        ? raw.sku_info.price
        : isPlainObject(raw.price_model)
          ? raw.price_model
          : null
  const candidates =
    kind === 'max'
      ? [
          priceObj?.max_price,
          priceObj?.origin_price,
          priceObj?.origin_price_format,
          priceInfo?.max_price_decimal,
          priceInfo?.max_price_format,
          priceInfo?.max_price,
          raw.max_price,
          raw.price_max,
          extractPriceValue(raw, 'min'),
        ]
      : [
          priceObj?.real_price,
          priceObj?.sale_price,
          priceObj?.min_price,
          priceObj?.sale_price_format,
          priceObj?.price_format,
          priceInfo?.sale_price_decimal,
          priceInfo?.sale_price_format,
          priceInfo?.sale_price,
          priceInfo?.min_price_decimal,
          priceInfo?.min_price_format,
          priceInfo?.min_price,
          priceInfo?.real_price,
          priceInfo?.origin_price_decimal,
          priceInfo?.origin_price_format,
          raw.sale_price,
          raw.min_price,
          raw.price_min,
          priceObj ? null : raw.price,
        ]
  for (const val of candidates) {
    const parsed = parsePriceNumeric(val, kind)
    if (parsed !== null) return parsed
  }
  return null
}

/**
 * Inspect upstream TikTok Shop detail payloads for deterministic invalid signals.
 * @param {unknown} res
 * @returns {{ invalid: boolean, reason: string }}
 */
export function inspectShopDetailStatus(res) {
  if (!res || typeof res !== 'object') return { invalid: false, reason: '' }
  const outerInfo = res?.data?.data?.global_data?.product_info || res?.data?.global_data?.product_info || res?.global_data?.product_info
  const innerInfo = isPlainObject(outerInfo?.product_info) ? outerInfo.product_info : null
  const nodes = [
    res,
    res?.data,
    res?.data?.data,
    res?.product_data,
    res?.data?.product_data,
    res?.data?.data?.product_data,
    res?.global_data,
    res?.data?.global_data,
    res?.data?.data?.global_data,
    outerInfo,
    innerInfo,
  ]
  for (const node of nodes) {
    if (!isPlainObject(node)) continue
    if (node.exists === false) return { invalid: true, reason: 'exists=false' }
    if (node.region_match === false) return { invalid: true, reason: 'region_match=false' }
    if (node.error_code !== undefined && node.error_code !== null && String(node.error_code).trim() !== '') {
      const code = Number(node.error_code)
      if (Number.isFinite(code) && code !== 0) {
        return { invalid: true, reason: `error_code=${code}` }
      }
    }
  }
  return { invalid: false, reason: '' }
}

function unwrapProductInfo(node) {
  let cur = node
  let categories = []
  for (let depth = 0; depth < 4 && isPlainObject(cur); depth += 1) {
    if (Array.isArray(cur.categories) && cur.categories.length > 0 && categories.length === 0) {
      categories = cur.categories
    }
    if (isPlainObject(cur.product_model) || isPlainObject(cur.product_base)) {
      return { pinfo: cur, categories }
    }
    if (isPlainObject(cur.product_info)) {
      cur = cur.product_info
      continue
    }
    return { pinfo: cur, categories }
  }
  return { pinfo: isPlainObject(cur) ? cur : null, categories }
}

function isRecommendationComponent(comp) {
  if (!isPlainObject(comp)) return false
  const name = String(comp.component_name || '')
  const type = String(comp.component_type || '')
  return RECOMMENDATION_BLOCK_RE.test(name) || RECOMMENDATION_BLOCK_RE.test(type)
}

function hasProductInfoSignal(pinfo) {
  if (!isPlainObject(pinfo)) return false
  const pm = isPlainObject(pinfo.product_model)
    ? pinfo.product_model
    : isPlainObject(pinfo.product_base)
      ? pinfo.product_base
      : null
  const nodes = pm ? [pm, pinfo] : [pinfo]
  for (const node of nodes) {
    if (pickScalar(node.name) || pickScalar(node.title) || pickScalar(node.product_name)) {
      return true
    }
  }
  return false
}

function findProductInfoWithMeta(root, seen = new Set(), depth = 0) {
  if (!root || typeof root !== 'object' || depth > 8 || seen.has(root)) return null
  seen.add(root)
  let stubFallback = null
  if (depth === 0) {
    const v1Roots = [
      root?.data?.data?.global_data?.product_info,
      root?.data?.global_data?.product_info,
      root?.global_data?.product_info,
    ]
    for (const candidate of v1Roots) {
      if (isPlainObject(candidate)) {
        const unwrapped = unwrapProductInfo(candidate)
        if (unwrapped.pinfo) {
          if (hasProductInfoSignal(unwrapped.pinfo)) return unwrapped
          stubFallback ||= unwrapped
        }
      }
    }
    const compMaps = [
      root?.product_data?.page_config?.components_map,
      root?.data?.product_data?.page_config?.components_map,
      root?.data?.data?.product_data?.page_config?.components_map,
      root?.components_map,
      root?.data?.components_map,
      root?.data?.data?.components_map,
    ]
    for (const cmap of compMaps) {
      if (!Array.isArray(cmap)) continue
      for (const comp of cmap) {
        if (isRecommendationComponent(comp)) continue
        const candidate = comp?.component_data?.product_info
        if (isPlainObject(candidate)) {
          const unwrapped = unwrapProductInfo(candidate)
          if (unwrapped.pinfo) {
            if (hasProductInfoSignal(unwrapped.pinfo)) return unwrapped
            stubFallback ||= unwrapped
          }
        }
      }
    }
  }
  if (Array.isArray(root)) {
    for (let i = 0; i < Math.min(root.length, 40); i += 1) {
      const hit = findProductInfoWithMeta(root[i], seen, depth + 1)
      if (hit) return hit
    }
    return stubFallback
  }
  if (isRecommendationComponent(root)) return stubFallback
  if (isPlainObject(root.product_info)) {
    const unwrapped = unwrapProductInfo(root.product_info)
    if (
      unwrapped.pinfo &&
      hasProductInfoSignal(unwrapped.pinfo)
    ) {
      return unwrapped
    }
  }
  for (const [key, val] of Object.entries(root)) {
    if (RECOMMENDATION_BLOCK_RE.test(key)) continue
    const hit = findProductInfoWithMeta(val, seen, depth + 1)
    if (hit) return hit
  }
  return stubFallback
}

function collectImageUrls(candidate, out = [], depth = 0) {
  if (depth > 3 || candidate == null) return out
  if (typeof candidate === 'string') {
    const s = candidate.trim()
    if (s) out.push(s)
    return out
  }
  if (Array.isArray(candidate)) {
    for (const item of candidate) collectImageUrls(item, out, depth + 1)
    return out
  }
  if (typeof candidate === 'object') {
    const preferredKeys = ['url_list', 'urls', 'url', 'image_url', 'src', 'thumb_url_list', 'thumb_urls']
    for (const key of preferredKeys) {
      if (candidate[key] !== undefined) collectImageUrls(candidate[key], out, depth + 1)
    }
    if (out.length === 0) {
      for (const [key, val] of Object.entries(candidate)) {
        if (preferredKeys.includes(key)) continue
        if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
          out.push(val.trim())
        } else if (Array.isArray(val)) {
          for (const entry of val) {
            if (typeof entry === 'string' && /^https?:\/\//i.test(entry.trim())) out.push(entry.trim())
          }
        }
      }
    }
  }
  return out
}

function firstImageUrl(candidates) {
  let heicFallback = ''
  for (const candidate of candidates) {
    const urls = collectImageUrls(candidate)
    if (urls.length === 0) continue
    const renderable = urls.find((u) => !isHeicImageUrl(u))
    if (renderable) return String(renderable)
    if (!heicFallback && urls[0]) heicFallback = String(urls[0])
  }
  return heicFallback
}

/**
 * Normalize up to 10 upstream product review entries from nested Hub shapes.
 * @param {unknown} rRes
 */
export function normalizeHubReviews(rRes) {
  const rawReviews = pickFirstNonEmptyArray([
    rRes?.product_reviews,
    rRes?.reviews,
    rRes?.data?.product_reviews,
    rRes?.data?.reviews,
    rRes?.data?.items,
    rRes?.data?.data?.product_reviews,
    rRes?.data?.data?.reviews,
    rRes?.data?.data?.items,
    rRes?.data?.data?.data?.product_reviews,
  ])
  if (!Array.isArray(rawReviews) || rawReviews.length === 0) return []
  return rawReviews
    .filter((r) => r && typeof r === 'object')
    .slice(0, 10)
    .map((r) => {
      const rawRating = r.review_rating ?? r.rating ?? r.score
      const numericRating =
        rawRating !== null && rawRating !== undefined && String(rawRating).trim() !== ''
          ? Number(rawRating)
          : NaN
      const rating = Number.isFinite(numericRating) ? numericRating : null
      const textCandidate = pickScalar(r.review_text) ?? pickScalar(r.text) ?? pickScalar(r.content) ?? pickScalar(r.review_text?.text)
      const text = textCandidate !== null ? String(textCandidate) : ''
      const timeCandidate = pickScalar(r.review_time) ?? pickScalar(r.created_at) ?? pickScalar(r.create_time)
      const createdAt = timeCandidate !== null ? String(timeCandidate) : ''
      const authorObj = r.author && typeof r.author === 'object' ? r.author : null
      const reviewerCandidate =
        pickScalar(r.reviewer_name) ??
        pickScalar(r.user_name) ??
        (authorObj ? pickScalar(authorObj.nickname) ?? pickScalar(authorObj.unique_id) ?? pickScalar(authorObj.name) : pickScalar(r.author))
      const reviewer = reviewerCandidate !== null ? String(reviewerCandidate) : ''
      return { rating, text, createdAt, reviewer }
    })
    .filter((r) => r.rating !== null || r.text !== '' || r.reviewer !== '' || r.createdAt !== '')
}

function extractCategoryFromList(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return ''
  for (let i = categories.length - 1; i >= 0; i -= 1) {
    const c = categories[i]
    if (typeof c === 'string' && c.trim()) return c.trim()
    if (isPlainObject(c)) {
      const name = pickScalar(c.category_name) ?? pickScalar(c.name) ?? pickScalar(c.title)
      if (name !== null) return String(name)
    }
  }
  return ''
}

/**
 * Extract normalized raw product detail fields from nested Hub PDP responses.
 * @param {unknown} res
 */
export function extractHubProductDetail(res) {
  if (inspectShopDetailStatus(res).invalid) return null
  const candidates = [res?.product, res?.data?.product, res?.data?.data, res?.data, res]
  for (const candidate of candidates) {
    if (
      isPlainObject(candidate) &&
      !candidate.global_data &&
      !candidate.components_map &&
      !candidate.product_data &&
      (candidate.title || candidate.product_name || candidate.name)
    ) {
      return candidate
    }
  }
  const located = findProductInfoWithMeta(res)
  const pinfo = located?.pinfo
  if (!pinfo || typeof pinfo !== 'object') return null
  const pm = isPlainObject(pinfo.product_model)
    ? pinfo.product_model
    : isPlainObject(pinfo.product_base)
      ? pinfo.product_base
      : pinfo
  const title = String(pm.name ?? pm.title ?? pm.product_name ?? pinfo.title ?? pinfo.name ?? '').trim()
  if (!title) return null
  const seller = isPlainObject(pinfo.seller_model)
    ? pinfo.seller_model
    : isPlainObject(pinfo.seller_info)
      ? pinfo.seller_info
      : isPlainObject(pinfo.seller)
        ? pinfo.seller
        : {}
  const brandInfo = isPlainObject(pinfo.brand_info) ? pinfo.brand_info : isPlainObject(pm.brand_info) ? pm.brand_info : {}
  const minPrice = isPlainObject(pinfo.promotion_model?.promotion_product_price?.min_price)
    ? pinfo.promotion_model.promotion_product_price.min_price
    : isPlainObject(pinfo.price_model?.min_price)
      ? pinfo.price_model.min_price
      : isPlainObject(pinfo.product_price_info)
        ? pinfo.product_price_info
        : isPlainObject(pinfo.price_info)
          ? pinfo.price_info
          : {}
  const maxPrice = isPlainObject(pinfo.promotion_model?.promotion_product_price?.max_price)
    ? pinfo.promotion_model.promotion_product_price.max_price
    : isPlainObject(pinfo.price_model?.max_price)
      ? pinfo.price_model.max_price
      : {}
  const reviewModel = isPlainObject(pinfo.review_model)
    ? pinfo.review_model
    : isPlainObject(pinfo.rate_info)
      ? pinfo.rate_info
      : {}
  const coverUrl = firstImageUrl([
    ...(Array.isArray(pm.images) ? pm.images : []),
    ...(Array.isArray(pinfo.images) ? pinfo.images : []),
    pm.image,
    pinfo.image,
    pinfo.cover_url,
  ])
  const skuList = Array.isArray(pinfo.sku_info)
    ? pinfo.sku_info
    : Array.isArray(pinfo.sku_info?.skus)
      ? pinfo.sku_info.skus
      : Array.isArray(pm.skus)
        ? pm.skus
        : null

  return {
    product_id: pm.product_id ?? pm.id ?? pinfo.product_id,
    title,
    cover_url: coverUrl,
    price: {
      sale_price:
        minPrice.sale_price_format ??
        minPrice.single_product_price_format ??
        minPrice.sale_price_decimal ??
        minPrice.sale_price ??
        pinfo.price?.sale_price ??
        pm.price?.sale_price,
      max_price:
        maxPrice.sale_price_format ??
        maxPrice.origin_price_format ??
        maxPrice.sale_price ??
        pinfo.price?.max_price,
      currency: minPrice.currency_symbol || minPrice.currency_name || pinfo.price?.currency,
    },
    sold_count: parseCompactCount(pinfo.sold_count ?? pinfo.sold_info?.sold_count ?? pm.sold_count ?? pinfo.sales),
    product_rating: reviewModel.product_rating ?? reviewModel.overall_score ?? reviewModel.score ?? pinfo.product_rating ?? null,
    review_count: parseCompactCount(reviewModel.review_count ?? reviewModel.count ?? pinfo.review_count),
    seller_name:
      seller.shop_name ||
      seller.name ||
      seller.seller_name ||
      brandInfo.brand_name ||
      brandInfo.name ||
      pm.brand_name ||
      pm.brand ||
      '',
    seller_id: seller.seller_id || seller.shop_id || seller.id || pinfo.seller_id || pm.seller_id || '',
    category_name: pm.category_name || pinfo.category_name || extractCategoryFromList(located?.categories) || '',
    sku_count: skuList ? skuList.length : pinfo.sku_count ?? null,
  }
}

/**
 * Extract the candidate item array across Hub search/rank response envelopes.
 * @param {unknown} res
 */
export function extractItemsFromHubResponse(res) {
  if (!res || typeof res !== 'object') return []
  return pickFirstNonEmptyArray([
    res.data?.data?.component_data?.products,
    res.data?.component_data?.products,
    res.component_data?.products,
    res.data?.data?.data?.component_data?.products,
    res.result?.component_data?.products,
    res.data?.data?.component_data?.product_list,
    res.data?.component_data?.product_list,
    res.data?.data?.component_data?.items,
    res.products,
    res.items,
    res.list,
    res.search_result,
    res.data?.products,
    res.data?.items,
    res.data?.list,
    res.data?.product_list,
    res.data?.search_result,
    res.data?.data?.products,
    res.data?.data?.items,
    res.data?.data?.list,
    res.data?.data?.product_list,
    res.data?.data?.search_result,
    res.result?.products,
    res.result?.items,
  ])
}

function resolveShopUrl(raw) {
  const direct = pickScalar(raw.url) ?? pickScalar(raw.product_url)
  if (direct && /^https?:\/\//i.test(String(direct))) return String(direct)
  const seo = raw.seo_url
  if (typeof seo === 'string' && /^https?:\/\//i.test(seo.trim())) return seo.trim()
  if (isPlainObject(seo)) {
    const candidate =
      pickScalar(seo.canonical_url) ??
      pickScalar(seo.url) ??
      pickScalar(seo.pdp_url) ??
      pickScalar(seo.h5_url)
    if (candidate && /^https?:\/\//i.test(String(candidate))) return String(candidate)
  }
  return ''
}

/**
 * Normalize one raw TikTok Shop item from search, rank, or detail payloads.
 */
export function normalizeHubShopItem(rawInput, idx, region, source, sourceDetail) {
  const raw =
    rawInput && typeof rawInput === 'object'
      ? rawInput.title || rawInput.product_name || rawInput.name || rawInput.seo_title
        ? rawInput
        : isPlainObject(rawInput.product_info)
          ? rawInput.product_info
          : isPlainObject(rawInput.product_base)
            ? rawInput.product_base
            : rawInput
      : {}
  const productId = String(
    raw.product_id ?? raw.productId ?? raw.id ?? raw.item_id ?? raw.spu_id ?? `tt_${idx + 1}`
  ).trim()
  const title = String(raw.title ?? raw.product_name ?? raw.name ?? raw.seo_title ?? '').trim()
  if (!title) return null

  const priceRaw = extractPriceValue(raw, 'min')
  const priceMaxRaw = extractPriceValue(raw, 'max')
  const coverUrl = firstImageUrl([
    raw.cover_url,
    raw.cover,
    raw.image_url,
    raw.image,
    raw.img,
    raw.product_img,
    raw.product_image,
    Array.isArray(raw.images) ? raw.images[0] : null,
    Array.isArray(raw.product_img_list) ? raw.product_img_list[0] : null,
    Array.isArray(raw.image_list) ? raw.image_list[0] : null,
    raw.main_image,
  ])
  const salesTotal = parseCompactCount(
    raw.sold_count ??
      raw.sold_info?.sold_count ??
      raw.sold_info?.sold_num ??
      raw.sold_info?.count ??
      raw.sold_info?.sold_count_text ??
      raw.sold_info?.format_sold_count ??
      raw.sold_info?.sold_text ??
      raw.product_sales ??
      raw.sales_count ??
      raw.total_sales ??
      raw.sale_count ??
      raw.sales ??
      raw.sold
  )
  const sales7d = parseCompactCount(raw.sales_7d ?? raw.sold_7d ?? raw.period_sales)
  const sales28d = parseCompactCount(raw.sales_28d ?? raw.sold_28d)
  const rating = parsePriceNumeric(
    raw.product_rating ??
      raw.rate_info?.score ??
      raw.rate_info?.rating ??
      raw.rate_info?.avg_score ??
      raw.rate_info?.product_rating ??
      raw.review_info?.rating ??
      raw.rating ??
      raw.review_rating ??
      raw.score
  )
  const reviewCount = parseCompactCount(
    raw.review_count ??
      raw.rate_info?.review_count ??
      raw.rate_info?.review_count_str ??
      raw.rate_info?.count ??
      raw.rate_info?.total_count ??
      raw.review_info?.review_count ??
      raw.reviews_count ??
      raw.comment_count
  )
  const shopName = String(
    raw.seller_info?.shop_name ??
      raw.seller_info?.name ??
      raw.seller_info?.seller_name ??
      raw.seller?.shop_name ??
      raw.seller?.name ??
      raw.shop?.shop_name ??
      raw.shop?.name ??
      raw.shop_name ??
      raw.seller_name ??
      raw.brand_info?.brand_name ??
      raw.brand_info?.name ??
      ''
  ).trim()
  const shopId = String(
    raw.seller_info?.seller_id ??
      raw.seller_info?.shop_id ??
      raw.seller_info?.id ??
      raw.seller?.seller_id ??
      raw.seller?.id ??
      raw.shop?.id ??
      raw.shop_id ??
      raw.seller_id ??
      ''
  ).trim()
  const category =
    raw.category_name ??
    raw.category ??
    raw.category_path ??
    (Array.isArray(raw.categories) ? extractCategoryFromList(raw.categories) : '') ??
    ''
  const commissionRate = raw.commission_rate ?? raw.affiliate_commission ?? null
  const currency =
    pickScalar(raw.currency) ||
    pickScalar(raw.product_price_info?.currency_symbol) ||
    pickScalar(raw.price_info?.currency_symbol) ||
    pickScalar(raw.price?.currency_symbol) ||
    pickScalar(raw.price?.currency) ||
    pickScalar(raw.product_price_info?.currency_name) ||
    pickScalar(raw.price_info?.currency_name) ||
    currencyForRegion(region)
  const skuCount =
    raw.sku_count ??
    (Array.isArray(raw.sku_info)
      ? raw.sku_info.length
      : Array.isArray(raw.sku_info?.skus)
        ? raw.sku_info.skus.length
        : raw.sku_info?.sku_count ?? null)

  return normalizeProductInput(
    {
      productId,
      region,
      title,
      coverUrl,
      currency,
      priceMin: priceRaw,
      priceMax: priceMaxRaw,
      totalSales: salesTotal,
      sales7d,
      sales28d,
      periodSales: sales7d,
      gmv7d: raw.gmv_7d ?? raw.period_gmv ?? null,
      totalGmv: raw.total_gmv ?? null,
      commissionRate,
      creatorsCount: raw.creators_count ?? raw.affiliate_count ?? null,
      videosCount: raw.videos_count ?? null,
      rating,
      reviewCount,
      skuCount,
      shopName,
      shopId,
      category,
      rank: raw.rank ?? idx + 1,
      tiktokUrl: resolveShopUrl(raw),
      channelMetrics: raw.channelMetrics ?? raw,
      source,
      sourceDetail,
    },
    { region, source, sourceDetail }
  )
}

/**
 * Normalize up to 10 creator reference videos from Hub search responses.
 * @param {unknown} res
 */
export function normalizeHubVideos(res) {
  const list = pickFirstNonEmptyArray([
    res?.search_item_list,
    res?.data?.search_item_list,
    res?.data?.data?.search_item_list,
    res?.video_list,
    res?.videos,
    res?.aweme_list,
    res?.items,
    res?.data?.video_list,
    res?.data?.videos,
    res?.data?.aweme_list,
    res?.data?.items,
    res?.data?.data?.video_list,
    res?.data?.data?.aweme_list,
    res?.data?.data?.videos,
    res?.data?.data?.items,
    res?.data?.data,
  ])
  if (!Array.isArray(list) || list.length === 0) return []
  return list
    .map((entry) => (isPlainObject(entry?.aweme_info) ? entry.aweme_info : entry))
    .filter((v) => v && typeof v === 'object')
    .map((v, i) => {
      const id = String(v.aweme_id ?? v.video_id ?? v.id ?? `vid_${i + 1}`)
      const author =
        v.author?.unique_id ||
        v.author?.nickname ||
        v.author?.short_id ||
        v.creator_handle ||
        v.author_name ||
        ''
      const caption = String(v.desc ?? v.title ?? v.caption ?? '').trim()
      const playCount = Number(v.statistics?.play_count ?? v.stats?.play_count ?? v.play_count ?? v.views ?? 0) || 0
      const collectCount = Number(v.statistics?.collect_count ?? v.stats?.collect_count ?? v.collect_count ?? v.saves ?? 0) || 0
      const diggCount = Number(v.statistics?.digg_count ?? v.stats?.digg_count ?? v.digg_count ?? v.likes ?? 0) || 0
      const salesCount = Number(v.product_sales ?? v.sales ?? 0) || null
      const gmv = Number(v.product_gmv ?? v.gmv ?? 0) || null
      const url =
        v.share_url ||
        v.share_info?.share_url ||
        v.url ||
        (author ? `https://www.tiktok.com/@${encodeURIComponent(author)}/video/${encodeURIComponent(id)}` : `https://www.tiktok.com/video/${encodeURIComponent(id)}`)
      const rawTs = v.create_time
      let publishedAt = ''
      if (rawTs !== null && rawTs !== undefined && String(rawTs).trim() !== '') {
        const tsNum = Number(rawTs)
        publishedAt =
          Number.isFinite(tsNum) && tsNum > 0
            ? new Date(tsNum * (tsNum > 1e12 ? 1 : 1000)).toISOString()
            : String(rawTs).trim()
      } else {
        publishedAt = String(v.publishedAt || '')
      }
      return {
        videoId: id,
        author,
        caption: caption || `TikTok 参考视频 #${i + 1}`,
        playCount,
        likeCount: diggCount,
        collectCount,
        salesCount,
        gmv,
        publishedAt,
        url,
      }
    })
    .slice(0, 10)
}
