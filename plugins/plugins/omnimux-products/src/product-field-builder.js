import {
  NAME_MAX,
  absoluteUrl,
  capText,
  cleanText,
  cleanTitle,
  dedupe,
  isNavigationText,
  isNoiseImageUrl,
  isProductPhrase,
  joinPhrases,
  splitPhrases,
  splitSentences,
} from './link-html-parser.js'

export const CATEGORIES_MAX = 5
export const IMAGES_MAX = 8

/**
 * Phrases that mark a running promotion rather than ordinary copy.
 */
const PROMO_PATTERNS = [
  /\b\d{1,2}%\s*off\b/i,
  /\bsave\s+\d/i,
  /\bcoupon\b/i,
  /\bdiscount\b/i,
  /\bpromo(?:tion)?\b/i,
  /\bdeal\b/i,
  /\bfree shipping\b/i,
  /\bflash sale\b/i,
  /限时|满减|满\d+减|折扣|优惠|促销|秒杀|立减|特价|赠品|包邮|优惠券|券后|到手价/,
]

/** Category segments that only name the catalogue root. */
const GENERIC_CATEGORY = /^(?:home|首页|shop|store|all products|全部商品|产品|商品)$/i

/**
 * @typedef {object} ImportedProduct
 * @property {string} name
 * @property {string} selling_points
 * @property {string} features
 * @property {string} target_audience
 * @property {string} brand
 * @property {string} price
 * @property {string} sku
 * @property {string} promotion
 * @property {string} link
 * @property {string[]} categories
 * @property {string[]} images
 */

/**
 * @param {Record<string, string[]>} meta
 * @param {string[]} keys
 * @returns {string[]}
 */
function metaAll(meta, keys) {
  const out = []
  for (const key of keys) {
    for (const value of meta[key] ?? []) {
      const text = cleanText(value)
      if (text) out.push(text)
    }
  }
  return out
}

/**
 * @param {Record<string, string[]>} meta
 * @param {string[]} keys
 * @returns {string}
 */
function metaOne(meta, keys) {
  return metaAll(meta, keys)[0] ?? ''
}

/**
 * First value that carries information. Site chrome never qualifies, so a
 * `<title>… | Store</title>` tail cannot come back as a brand.
 *
 * @param {...unknown} values
 * @returns {string}
 */
function firstOf(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text && !isNavigationText(text)) return text
  }
  return ''
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function typesOf(value) {
  if (!value || typeof value !== 'object') return []
  const raw = /** @type {Record<string, unknown>} */ (value)['@type']
  if (typeof raw === 'string') return [raw.toLowerCase()]
  if (Array.isArray(raw)) return raw.filter((row) => typeof row === 'string').map((row) => row.toLowerCase())
  return []
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function textsOf(value) {
  if (typeof value === 'string') return [cleanText(value)]
  if (typeof value === 'number') return [String(value)]
  if (Array.isArray(value)) return value.flatMap((row) => textsOf(row))
  if (value && typeof value === 'object') {
    const row = /** @type {Record<string, unknown>} */ (value)
    return [row.name, row.url, row['@id']].flatMap((inner) => textsOf(inner))
  }
  return []
}

/**
 * @param {Record<string, unknown>[]} nodes
 * @returns {string[]}
 */
function imageUrlsOf(nodes) {
  const urls = []
  for (const node of nodes) {
    if (!typesOf(node).some((type) => ['product', 'individualproduct', 'imageobject'].includes(type))) continue
    const candidates = [
      ...textsOf(node.image),
      ...textsOf(node.logo),
      ...textsOf(node.thumbnailUrl),
    ]
    urls.push(...candidates.filter((row) => /^https?:\/\//i.test(row)))
  }
  return urls
}

/**
 * The product copy stated by structured data, used when the page head has no
 * description of its own.
 *
 * @param {Record<string, unknown>[]} nodes
 * @returns {string}
 */
function descriptionFromJsonLd(nodes) {
  const wanted = ['product', 'individualproduct', 'offer', 'aggregateoffer', 'website']
  for (const node of nodes) {
    if (!typesOf(node).some((type) => wanted.includes(type))) continue
    const text = cleanText(typeof node.description === 'string' ? node.description : '')
    if (text.length >= 12) return text
  }
  return ''
}

/**
 * @param {unknown} raw
 * @returns {number | null}
 */
function parsePriceNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null
  const text = String(raw ?? '').replace(/[^\d.,]/g, '')
  if (!text) return null
  const normalized = text.replace(/,(?=\d{3}\b)/g, '').replace(/,/g, '.')
  const value = Number.parseFloat(normalized)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatPrice(value) {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)))
}

/**
 * @param {unknown[]} values
 * @returns {number | null}
 */
function pickLowest(values) {
  let lowest = null
  for (const value of values) {
    const number = parsePriceNumber(value)
    if (number === null) continue
    if (lowest === null || number < lowest) lowest = number
  }
  return lowest
}

/**
 * Prices written in the page text, always anchored on a currency marker so
 * plain numbers never match.
 *
 * @param {string} text
 * @returns {string[]}
 */
function currencyMatches(text) {
  const source = String(text ?? '')
  const out = []
  const patterns = [
    /(?:[$€£¥₩₹]|\bUSD\b|\bEUR\b|\bCNY\b|\bRMB\b|\bJPY\b|\bGBP\b|\bAUD\b|\bCAD\b)\s?(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/gi,
    /(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s?(?:元|美元|欧元|日元|英镑|USD|EUR|CNY|RMB|JPY|GBP)/gi,
  ]
  for (const pattern of patterns) {
    let match = pattern.exec(source)
    while (match) {
      out.push(match[1])
      match = pattern.exec(source)
    }
  }
  return out
}

/**
 * Lowest numeric price, Gxgen rule. Structured data wins over page text.
 *
 * @param {Record<string, unknown>[]} nodes
 * @param {Record<string, string[]>} meta
 * @param {string} text
 * @returns {string}
 */
export function extractPrice(nodes, meta, text) {
  const structured = []
  for (const node of nodes) {
    if (!typesOf(node).some((type) => ['offer', 'aggregateoffer', 'product'].includes(type))) continue
    for (const key of ['price', 'lowPrice', 'highPrice', 'priceSpecification']) {
      const value = node[key]
      if (value && typeof value === 'object') {
        const inner = /** @type {Record<string, unknown>} */ (value)
        structured.push(inner.price, inner.lowPrice)
        continue
      }
      structured.push(value)
    }
  }
  const fromStructured = pickLowest(structured)
  if (fromStructured !== null) return formatPrice(fromStructured)

  const fromMeta = pickLowest(metaAll(meta, ['product:price:amount', 'og:price:amount', 'itemprop:price', 'price']))
  if (fromMeta !== null) return formatPrice(fromMeta)

  const fromText = pickLowest(currencyMatches(text))
  return fromText === null ? '' : formatPrice(fromText)
}

/**
 * Segment names from JSON-LD category / breadcrumb / meta keywords.
 *
 * @param {Record<string, unknown>[]} nodes
 * @param {Record<string, string[]>} meta
 * @returns {string[]}
 */
export function extractCategories(nodes, meta) {
  const out = []
  for (const node of nodes) {
    if (typesOf(node).includes('breadcrumblist')) {
      const items = Array.isArray(node.itemListElement) ? node.itemListElement : []
      const names = items.map((item) => {
        if (!item || typeof item !== 'object') return ''
        const row = /** @type {Record<string, unknown>} */ (item)
        if (row.name) return cleanText(row.name)
        return cleanText(textsOf(row.item)[0] ?? '')
      })
      for (const name of names.slice(1)) out.push(name)
      continue
    }
    for (const key of ['category', 'articleSection', 'productCategory']) {
      const value = node[key]
      if (typeof value === 'string') {
        out.push(...value.split(/\s*>\s*|\s*\/\s*/).map((row) => cleanText(row)))
      } else if (Array.isArray(value)) {
        out.push(...value.flatMap((row) => (typeof row === 'string' ? row.split(/\s*>\s*/) : [])))
      }
    }
  }
  out.push(...splitPhrases(metaOne(meta, ['product:category', 'article:section'])))
  const cleaned = dedupe(
    out
      .map((row) => cleanText(row))
      .filter((row) => row.length >= 2 && row.length <= 24 && !GENERIC_CATEGORY.test(row) && !isNavigationText(row)),
  )
  return cleaned.slice(0, CATEGORIES_MAX)
}

/**
 * Assemble the canonical draft from the parsed document.
 *
 * @param {{
 *   url: string,
 *   kind?: 'physical' | 'digital',
 *   page?: import('./link-html-parser.js').ParsedPage | null,
 * }} input
 * @returns {ImportedProduct}
 */
export function buildProductFields(input) {
  const { url, kind = 'physical', page = null } = input
  const digital = kind === 'digital'
  const meta = page?.meta ?? {}
  const nodes = page?.nodes ?? []

  const description = firstOf(
    metaOne(meta, ['og:description', 'description', 'twitter:description', 'itemprop:description']),
    descriptionFromJsonLd(nodes),
  )
  const pageText = [description, page?.text ?? ''].filter(Boolean).join('\n')

  const title = cleanTitle(
    firstOf(page?.title, metaOne(meta, ['og:title', 'twitter:title', 'itemprop:name'])),
  )

  const bullets = (page?.bullets ?? []).filter(isProductPhrase)
  const structuredProps = collectAdditionalProperties(nodes)
  const sentences = splitSentences(description)

  const sellingPoints = joinPhrases(pickSellingPoints({ bullets, structuredProps, sentences }))
  const features = joinPhrases(pickFeatures({ bullets, structuredProps, description }))

  const audience = firstOf(
    audienceFromJsonLd(nodes),
    metaOne(meta, ['product:audience', 'audience', 'og:audience']),
    audienceFromText(pageText),
  )

  const brand = firstOf(
    brandFromJsonLd(nodes),
    metaOne(meta, ['product:brand', 'og:brand', 'brand', 'itemprop:brand']),
    title.siteName,
    metaOne(meta, ['og:site_name', 'application-name']),
  )

  const sku = digital
    ? ''
    : firstOf(skuFromJsonLd(nodes), metaOne(meta, ['product:retailer_item_id', 'itemprop:sku', 'sku', 'mpn']))

  const price = digital ? '' : extractPrice(nodes, meta, pageText)
  const promotion = digital ? '' : promotionFromText(pageText)

  const images = dedupe(
    [
      ...imageUrlsOf(nodes),
      ...metaAll(meta, ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src', 'image', 'image_src']),
      ...(page?.images ?? []),
    ]
      .map((row) => absoluteUrl(row, url))
      .filter((row) => /^https?:\/\//i.test(row))
      .filter((row) => !isNoiseImageUrl(row)),
  ).slice(0, IMAGES_MAX)

  return {
    name: title.name,
    selling_points: capText(sellingPoints, 400),
    features: capText(features, 1000),
    target_audience: capText(audience, 200),
    brand: capText(brand, NAME_MAX),
    price,
    sku: capText(sku, 64),
    promotion: capText(promotion, 200),
    link: url,
    categories: extractCategories(nodes, meta),
    images,
  }
}

/**
 * @param {{ bullets: string[], structuredProps: { name: string, value: string }[], sentences: string[] }} input
 * @returns {string[]}
 */
function pickSellingPoints(input) {
  const fromBullets = input.bullets
    .filter(isProductPhrase)
    .map((row) => capText(row, 120))
    .filter(isProductPhrase)
  if (fromBullets.length > 0) return fromBullets.slice(0, 5)

  const fromProps = input.structuredProps
    .map((row) => capText(row.name && row.value ? `${row.name}: ${row.value}` : row.name || row.value, 200))
    .filter(isProductPhrase)
  if (fromProps.length > 0) return fromProps.slice(0, 5)

  // Description fallback: keep the clause readable instead of chopping it at
  // the bullet-sized cap.
  return input.sentences
    .flatMap((row) => splitPhrases(row))
    .filter(isProductPhrase)
    .map((row) => capText(row, 160))
    .filter(isProductPhrase)
    .slice(0, 5)
}

/**
 * @param {{ bullets: string[], structuredProps: { name: string, value: string }[], description: string }} input
 * @returns {string[]}
 */
function pickFeatures(input) {
  const fromProps = input.structuredProps
    .map((row) => (row.name && row.value ? `${row.name}: ${row.value}` : row.name || row.value))
    .filter(isProductPhrase)
    .map((row) => capText(row, 240))
    .filter(isProductPhrase)
  if (fromProps.length > 0) return fromProps.slice(0, 8)

  const fromBullets = input.bullets
    .filter(isProductPhrase)
    .map((row) => capText(row, 160))
    .filter(isProductPhrase)
  if (fromBullets.length > 0) return fromBullets.slice(0, 8)

  const description = cleanText(input.description)
  return isProductPhrase(description) && description.length >= 12 ? [capText(description, 300)] : []
}

/**
 * @param {Record<string, unknown>[]} nodes
 * @returns {{ name: string, value: string }[]}
 */
function collectAdditionalProperties(nodes) {
  const out = []
  for (const node of nodes) {
    const rows = node.additionalProperty
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const entry = /** @type {Record<string, unknown>} */ (row)
      out.push({ name: cleanText(entry.name), value: cleanText(entry.value) })
    }
  }
  return out
}

/**
 * @param {Record<string, unknown>[]} nodes
 * @returns {string}
 */
function brandFromJsonLd(nodes) {
  for (const node of nodes) {
    const types = typesOf(node)
    if (!types.some((type) => ['product', 'individualproduct', 'brand', 'organization'].includes(type))) continue
    const brand = node.brand ?? (types.includes('brand') ? node.name : undefined)
    const text = textsOf(brand)[0] ?? ''
    if (text) return text
  }
  return ''
}

/**
 * schema.org audience values are objects (PeopleAudience.audienceType) as often
 * as they are plain strings.
 * @param {unknown} value
 * @returns {string}
 */
function audienceText(value) {
  if (Array.isArray(value)) return audienceText(value[0])
  if (value && typeof value === 'object') {
    const row = /** @type {Record<string, unknown>} */ (value)
    return firstOf(row.audienceType, row.name, row.description, row.value)
  }
  return cleanText(value)
}

/**
 * @param {Record<string, unknown>[]} nodes
 * @returns {string}
 */
function audienceFromJsonLd(nodes) {
  for (const node of nodes) {
    const types = typesOf(node)
    if (types.includes('peopleaudience') || types.includes('audience')) {
      const own = audienceText(node)
      if (own) return own
      continue
    }
    if (!types.some((type) => ['product', 'individualproduct'].includes(type))) continue
    const text = audienceText(node.audience)
    if (text) return text
  }
  return ''
}

/**
 * @param {Record<string, unknown>[]} nodes
 * @returns {string}
 */
function skuFromJsonLd(nodes) {
  for (const node of nodes) {
    if (!typesOf(node).some((type) => ['product', 'individualproduct'].includes(type))) continue
    for (const key of ['sku', 'mpn', 'gtin13', 'gtin12', 'gtin', 'productID']) {
      const text = textsOf(node[key])[0] ?? ''
      if (text) return text
    }
  }
  for (const node of nodes) {
    if (!typesOf(node).includes('offer')) continue
    const text = textsOf(node.sku ?? node.mpn)[0] ?? ''
    if (text) return text
  }
  return ''
}

/**
 * Shortest phrase that reads as a running promotion. The phrase is cut out of
 * the page text around the keyword, so a promo buried in a long paragraph still
 * comes back as a short, usable line.
 * @param {string} text
 * @returns {string}
 */
export function promotionFromText(text) {
  const source = cleanText(text)
  if (!source) return ''
  const hits = []
  for (const pattern of PROMO_PATTERNS) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    const expression = new RegExp(pattern.source, flags)
    let match = expression.exec(source)
    while (match) {
      hits.push(promotionWindow(source, match.index, match[0].length))
      match = expression.exec(source)
    }
  }
  const cleaned = dedupe(hits.map((row) => row.trim()).filter((row) => row.length >= 2 && row.length <= 80))
  cleaned.sort((a, b) => a.length - b.length)
  return cleaned[0] ?? ''
}

/**
 * Window around a keyword match: the enclosing clause when there is one, else a
 * short word-aligned span, always capped so the phrase stays on one line.
 * @param {string} source
 * @param {number} index
 * @param {number} length
 * @returns {string}
 */
function promotionWindow(source, index, length) {
  const limit = 80
  const boundary = /[。！？!?;；\n，,]/
  let start = index
  let bounded = false
  for (let cursor = index; cursor > 0 && index - cursor < 40; cursor -= 1) {
    if (boundary.test(source[cursor - 1])) {
      start = cursor
      bounded = true
      break
    }
  }
  if (!bounded) {
    start = Math.max(0, index - 20)
    while (start > 0 && !/\s/.test(source[start - 1])) start -= 1
  }
  let end = Math.min(source.length, index + length)
  while (end < source.length && !boundary.test(source[end])) end += 1
  if (end - start > limit) end = start + limit
  return cleanText(source.slice(start, end))
}

/**
 * "Ideal for …" style audience statements already written on the page.
 * @param {string} text
 * @returns {string}
 */
function audienceFromText(text) {
  const pattern = /(?:适合|适用于|专为|适用人群|适合人群|面向)[^\n。！？]{2,40}|(?:ideal|perfect|designed|made)\s+for\s+[^\n.!?]{2,60}/i
  const match = pattern.exec(String(text ?? ''))
  if (!match) return ''
  return cleanText(match[0]).replace(/^[,，\s]+/, '')
}

/**
 * A draft nobody can use is a failure, not an empty success. The name must be a
 * real product name — never a nav label — and something else must have been
 * read: copy, offer data or product detail. A page whose entire content was
 * site chrome therefore fails instead of reporting a hollow success.
 *
 * @param {ImportedProduct} fields
 * @returns {boolean}
 */
export function isUsableImport(fields) {
  const name = cleanText(fields?.name)
  if (!name || isNavigationText(name)) return false
  const hasCopy = Boolean(cleanText(fields?.selling_points) || cleanText(fields?.features))
  const hasOffer = Boolean(cleanText(fields?.price) || cleanText(fields?.sku))
  const hasDetail = Boolean(cleanText(fields?.brand)) || (fields?.categories ?? []).length > 0
  return hasCopy || hasOffer || hasDetail
}
