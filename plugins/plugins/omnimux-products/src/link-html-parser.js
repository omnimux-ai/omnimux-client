export const NAME_MAX = 40

/**
 * Marketing decorations that wrap a real product name. A bracketed prefix is
 * dropped as one block (brackets included) so no orphan `】` survives;
 * unbracketed store phrases are dropped only when they lead the string and
 * something readable remains.
 */
const MARKETING_WORDS = [
  '官方旗舰店', '官方旗舰', '官方自营', '官方直销', '官方商城', '品牌官方店', '官方店',
  '天猫旗舰店', '天猫官方', '天猫推荐', '京东自营', '旗舰店', '专营店', '专卖店',
  '正品保证', '官方正品', '新品首发', '新品上市', '爆款推荐', '限时特惠', '限时秒杀', '今日特价',
  '官方', '自营', '新品', '新款', '正品', '爆款', '热卖', '热销', '旗舰',
  'official store', 'official', 'new arrival', 'new', 'hot sale', 'hot', 'best seller', 'bestseller',
  'sale', 'flash sale', 'limited time', 'limited', 'free shipping', 'featured', 'top rated',
].join('|')

/** The whole decoration on its own — `[Official]`, `【新品】`. */
const MARKETING_WORD = new RegExp(`^(?:${MARKETING_WORDS})$`, 'i')

/** A decoration leading a longer string — `官方旗舰店 轻氧羽绒服`. */
const MARKETING_LEAD = new RegExp(`^(?:${MARKETING_WORDS})(?![\\u4e00-\\u9fff\\w])`, 'i')

/**
 * Navigation chrome. These rows are real links on a real page, so they must
 * never be read back as selling points, features, brands or categories.
 */
const NAVIGATION_WORDS = [
  'home', 'homepage', 'home page', 'main', 'main page', 'menu', 'main menu', 'navigation', 'nav',
  'skip to content', 'skip to main content',
  'search', 'login', 'log in', 'sign in', 'signin', 'sign up', 'signup', 'register', 'registration',
  'cart', 'shopping cart', 'my cart', 'view cart', 'basket', 'checkout',
  'my account', 'account', 'profile', 'my orders', 'orders', 'wishlist', 'my wishlist',
  'favorites', 'favourites', 'all products', 'all items', 'all', 'shop all', 'shop', 'store', 'products', 'product',
  'category', 'categories', 'collections', 'collection', 'contact', 'contact us', 'help', 'help center',
  'customer service', 'support', 'faq', 'about', 'about us', 'blog', 'news', 'sitemap',
  'close', 'back', 'next', 'previous', 'prev', 'share', 'follow us', 'follow', 'subscribe',
  'language', 'currency', 'more', 'loading', 'copyright', 'new',
  '首页', '主页', '网站首页', '官网首页', '登录', '登陆', '登录/注册', '注册', '注册/登录',
  '我的', '我的账户', '我的账号', '我的订单', '个人中心', '会员中心', '购物车', '购物袋', '加入购物车',
  '全部商品', '所有商品', '商品分类', '分类', '菜单', '导航', '主导航', '搜索',
  '客服', '在线客服', '联系客服', '联系我们', '帮助', '帮助中心',
  '关于我们', '关于', '收藏', '我的收藏', '设置', '返回', '关闭', '更多', '语言', '货币',
  '分享', '关注', '订阅', '版权所有',
]

const NAVIGATION_SET = new Set(NAVIGATION_WORDS)

const LOCALE_CODES = new Set([
  'en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'ja', 'ko', 'zh', 'ar', 'ru',
  'en-us', 'en-gb', 'zh-cn', 'zh-tw', 'zh-hk', 'fr-fr', 'de-de', 'es-es', 'es-mx', 'ja-jp', 'ko-kr', 'pt-br',
])

const LOCALE_SWITCHER_RE = /^(?:choose|select|change|switch)\s+(?:your\s+)?(?:language|region|country|currency|locale)(?:\s*[:：\-—–]\s*.*)?$/i
const LOCALE_SWITCHER_ZH_RE = /^(?:选择|切换)(?:语言|地区|国家|货币)(?:\s*[:：\-—–]\s*.*)?$/

const DANGLING_ENGLISH_WORD_RE = /\s+(?:by|of|for|with|and|or|to|in|on|at|from|as|the|a|an)$/i

/**
 * @typedef {object} ParsedPage
 * @property {string} title
 * @property {string} canonical
 * @property {Record<string, string[]>} meta
 * @property {Record<string, unknown>[]} nodes
 * @property {string[]} images
 * @property {string[]} bullets
 * @property {string} text
 */

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attrOf(tag, name) {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i')
  const match = pattern.exec(String(tag ?? ''))
  if (!match) return ''
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim()
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  times: '×',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    const named = ENTITIES[body.toLowerCase()]
    return named === undefined ? whole : named
  })
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function cleanText(value) {
  return decodeEntities(value)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Is this string pure site chrome rather than page content? Bare nav labels and
 * separator-joined rows of them ("首页 / 登录", "Home | Cart") both qualify.
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isNavigationText(raw) {
  const text = cleanText(raw)
  if (!text) return true
  if (LOCALE_SWITCHER_RE.test(text) || LOCALE_SWITCHER_ZH_RE.test(text)) return true
  const lower = text.toLowerCase()
  if (LOCALE_CODES.has(lower)) return true
  const segments = lower
    .replace(/[|/·•>»:：—–]+/g, '/')
    .replace(/\s*\/\s*/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (segments.length === 0) return true
  const isChromeSegment = (segment) => {
    if (NAVIGATION_SET.has(segment) || LOCALE_CODES.has(segment)) return true
    const dashed = segment.split(/\s*-\s*/).map((part) => part.trim()).filter(Boolean)
    return dashed.length > 1 && dashed.every((part) => NAVIGATION_SET.has(part) || LOCALE_CODES.has(part))
  }
  return segments.every(isChromeSegment)
}

/**
 * Should a leading bracketed block be treated as decoration rather than part of
 * the product name? Curated marketing words always go; a short Latin tag
 * (`[Official]`, `(Hot)`) goes; a CJK name in brackets (`【轻氧羽绒服】`) and a
 * size/count marker (`[3-pack]`) stay.
 *
 * @param {string} inner
 * @returns {boolean}
 */
function isDecorationBlock(inner) {
  const text = cleanText(inner)
  if (!text) return true
  if (MARKETING_WORD.test(text)) return true
  if (/[0-9]/.test(text)) return false
  if (!/^[\x20-\x7e]+$/.test(text)) return false
  return text.length <= 12
}

/**
 * Drop marketing decorations from the front of a title: whole bracketed blocks
 * (`【官方旗舰】`, `[官方自营]`, `（天猫推荐）`) and leading unbracketed store
 * phrases. Stripping a block removes its closing bracket with it, so no orphan
 * `】` is left behind.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function stripMarketingPrefixes(raw) {
  let text = cleanText(raw)
  for (let guard = 0; guard < 6; guard += 1) {
    const bracketed = /^([【\[(（])([^】\])）]{1,24})([】\])）])\s*/.exec(text)
    if (bracketed && isDecorationBlock(bracketed[2])) {
      text = text.slice(bracketed[0].length).trim()
      continue
    }
    const bare = MARKETING_LEAD.exec(text)
    if (bare && text.length - bare[0].length >= 2) {
      text = text.slice(bare[0].length).replace(/^[\s\-—–·|丨:：,，、]+/, '').trim()
      continue
    }
    break
  }
  return text
}

/**
 * @param {string} text
 * @returns {string}
 */
function stripDecorations(text) {
  const stripped = stripMarketingPrefixes(text)
  return stripped
    // A surviving block keeps its own brackets (`[3-pack] Socks`), but a stray
    // closing bracket left by a half-removed decoration does not survive.
    .replace(/^[\s"'“”‘’«»】\]）)]+/, '')
    .replace(/[\s"'“”‘’«»【\[（(]+$/, '')
    .trim()
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
export function capText(text, max) {
  const value = String(text ?? '').trim()
  if (value.length <= max) return value
  const slice = value.slice(0, max)
  const sentenceFloor = Math.floor(max * 0.45)
  for (let i = slice.length - 1; i >= sentenceFloor - 1 && i >= 0; i -= 1) {
    const ch = slice[i]
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；') {
      return slice.slice(0, i + 1).trim()
    }
    if (ch === '.' || ch === '!' || ch === '?' || ch === ';') {
      if (ch === '.' && i > 0 && /\d/.test(value[i - 1]) && i + 1 < value.length && /\d/.test(value[i + 1])) {
        continue
      }
      if (i + 1 === value.length || /\s/.test(value[i + 1])) {
        return slice.slice(0, i + 1).trim()
      }
    }
  }
  const clauseFloor = Math.floor(max * 0.55)
  for (let i = slice.length - 1; i >= clauseFloor; i -= 1) {
    const ch = slice[i]
    if (ch === '，' || ch === ',' || ch === '、' || ch === '；' || ch === ';' || ch === '：' || ch === ':' || ch === '—' || ch === '–') {
      return slice.slice(0, i).trim()
    }
  }
  const spaceFloor = Math.floor(max * 0.6)
  const breakAt = slice.lastIndexOf(' ')
  const cutBySpace = breakAt >= spaceFloor
  let out = (cutBySpace ? slice.slice(0, breakAt) : slice).replace(/[,，、:：\-—–]+$/g, '').trim()
  if (cutBySpace) {
    while (DANGLING_ENGLISH_WORD_RE.test(out)) {
      const trimmed = out.replace(DANGLING_ENGLISH_WORD_RE, '').replace(/[,，、:：\-—–]+$/g, '').trim()
      if (trimmed.length < sentenceFloor) break
      out = trimmed
    }
  }
  return out
}

/**
 * Split a page title into a product name and the trailing site name.
 * @param {unknown} raw
 * @returns {{ name: string, siteName: string }}
 */
export function cleanTitle(raw) {
  const text = cleanText(raw)
  if (!text) return { name: '', siteName: '' }
  let candidate = stripMarketingPrefixes(text)
  let siteName = ''
  for (const separator of [' | ', ' |', '｜', ' – ', ' — ', ' - ', ' :: ', ' · ']) {
    if (!candidate.includes(separator)) continue
    const parts = candidate.split(separator).map((part) => part.trim()).filter(Boolean)
    if (parts.length < 2) continue
    const head = parts[0]
    const tail = parts[parts.length - 1]
    if (isNavigationText(head) || head.length >= 3) {
      // The head is the product slot: a nav label there means this title names
      // no product, and the tail is the site name.
      candidate = head
      siteName = tail
    } else {
      candidate = parts.slice(1).join(' ')
    }
    break
  }
  const name = capText(stripDecorations(candidate), NAME_MAX)
  const site = capText(stripDecorations(siteName), NAME_MAX)
  return {
    name: isNavigationText(name) ? '' : name,
    siteName: isNavigationText(site) ? '' : site,
  }
}

/**
 * @param {string[]} values
 * @returns {string[]}
 */
export function dedupe(values) {
  const seen = new Set()
  const out = []
  for (const value of values) {
    const key = String(value).toLowerCase()
    if (!value || seen.has(key)) continue
    seen.add(key)
    out.push(value)
  }
  return out
}

/**
 * Join short phrases with the separator that matches the script.
 * @param {string[]} phrases
 * @returns {string}
 */
export function joinPhrases(phrases) {
  const list = dedupe(phrases.map((phrase) => cleanText(phrase)).filter(Boolean))
  if (list.length === 0) return ''
  const cjk = list.some((phrase) => /[\u4e00-\u9fff]/.test(phrase))
  return list.join(cjk ? '，' : ', ')
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  return String(text ?? '')
    .split(/[\n\r]+|(?<=[。！？!?;；])|(?<=\.)\s+/)
    .map((row) => cleanText(row))
    .filter(Boolean)
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitPhrases(text) {
  return String(text ?? '')
    .split(/[,，、;；|·•\n\r]+/)
    .map((row) => cleanText(row))
    .filter(Boolean)
}

/**
 * A phrase worth putting in the draft: long enough to say something, and not
 * site chrome.
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isProductPhrase(raw) {
  const text = cleanText(raw)
  if (text.length < 2) return false
  return !isNavigationText(text)
}

/**
 * Parse one HTML document into everything the mapper needs.
 *
 * @param {string} html
 * @param {string} baseUrl
 * @returns {ParsedPage}
 */
export function parseHtmlDocument(html, baseUrl) {
  const source = String(html ?? '')
  const head = /<head(?=[\s>])[^>]*>([\s\S]*?)<\/head\s*>/i.exec(source)?.[1] ?? source
  const titleTag = /<title(?=[\s>])[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1]
  const meta = extractMetaTags(head)
  const canonicalTag = /<link(?=[\s>])[^>]*rel\s*=\s*["']canonical["'][^>]*>/i.exec(head)?.[0] ?? ''
  const canonical = absoluteUrl(attrOf(canonicalTag, 'href'), baseUrl)
  const nodes = extractJsonLdNodes(source)
  const { contentHtml, fallbackHtml } = extractContentScopes(source)
  const images = extractImgTags(source, contentHtml, fallbackHtml)
  const bullets = extractListItems(contentHtml)
  return {
    title: cleanText(titleTag),
    canonical,
    meta,
    nodes,
    images,
    bullets,
    text: htmlToText(source),
  }
}

/**
 * Every `<meta>` in the document, keyed by its `name` / `property` / `itemprop`.
 * Repeated keys (og:image) keep every value, in document order.
 *
 * @param {string} html
 * @returns {Record<string, string[]>}
 */
export function extractMetaTags(html) {
  /** @type {Record<string, string[]>} */
  const meta = {}
  const tags = String(html ?? '').match(/<meta\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const key = attrOf(tag, 'property') || attrOf(tag, 'name') || attrOf(tag, 'itemprop')
    const content = attrOf(tag, 'content')
    if (!key || !content) continue
    const normalized = key.trim().toLowerCase()
    if (!normalized) continue
    const list = meta[normalized] ?? []
    list.push(content)
    meta[normalized] = list
  }
  return meta
}

/**
 * Flatten every `application/ld+json` block into a node list, walking `@graph`
 * and nested objects. Unparsable blocks are skipped, never thrown.
 *
 * @param {string} html
 * @returns {Record<string, unknown>[]}
 */
export function extractJsonLdNodes(html) {
  const blocks = String(html ?? '').match(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) ?? []
  /** @type {Record<string, unknown>[]} */
  const nodes = []
  for (const block of blocks) {
    const body = /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(block)?.[1] ?? ''
    const parsed = parseJsonLoose(body)
    if (parsed === null) continue
    walkJson(parsed, nodes)
  }
  return nodes
}

/**
 * Tolerant JSON.parse: strips HTML comments and trailing commas.
 * @param {string} raw
 * @returns {unknown}
 */
function parseJsonLoose(raw) {
  const text = String(raw ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/,\s*([}\]])/g, '$1')
    .trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch (err) {
    console.debug?.('[omnimux-products] skipped malformed JSON-LD block:', err instanceof Error ? err.message : String(err))
    return null
  }
}

/**
 * @param {unknown} value
 * @param {Record<string, unknown>[]} out
 */
function walkJson(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) walkJson(item, out)
    return
  }
  if (!value || typeof value !== 'object') return
  const row = /** @type {Record<string, unknown>} */ (value)
  out.push(row)
  for (const child of Object.values(row)) {
    if (child && typeof child === 'object') walkJson(child, out)
  }
}

/**
 * Remove balanced `<tagName>...</tagName>` blocks matching `predicate(attrs)`.
 * Uses strict tag-name boundaries so custom elements such as `<header-logo>` are
 * never matched as `<header>`. Any unclosed tag left at EOF is preserved rather
 * than truncating the rest of the document.
 *
 * @param {string} html
 * @param {string} tagName
 * @param {((attrs: string) => boolean) | null} [predicate]
 * @returns {string}
 */
function stripBalancedTag(html, tagName, predicate = null) {
  const source = String(html ?? '')
  const pattern = new RegExp(`<(\\/?)${tagName}(?=[\\s>/])([^>]*)>`, 'gi')
  /** @type {Array<{ start: number, matched: boolean }>} */
  const stack = []
  /** @type {Array<[number, number]>} */
  const spans = []
  let match = pattern.exec(source)
  while (match) {
    const isClose = match[1] === '/'
    const attrs = match[2] ?? ''
    if (!isClose) {
      if (!/\/\s*$/.test(attrs)) {
        stack.push({ start: match.index, matched: predicate ? Boolean(predicate(attrs)) : true })
      }
    } else if (stack.length > 0) {
      const open = stack.pop()
      if (open.matched) spans.push([open.start, match.index + match[0].length])
    }
    match = pattern.exec(source)
  }
  if (spans.length === 0) return source
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  let out = ''
  let cursor = 0
  for (const [start, end] of spans) {
    if (start < cursor) continue
    out += source.slice(cursor, start) + ' '
    cursor = end
  }
  out += source.slice(cursor)
  return out
}

/**
 * Remove comments, scripts, styles, `<noscript>`, and `<template>` blocks.
 * @param {string} html
 * @returns {string}
 */
function stripNonContentTags(html) {
  let out = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script(?=[\s>])[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style(?=[\s>])[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
  out = stripBalancedTag(out, 'noscript')
  out = stripBalancedTag(out, 'template')
  return out
}

/**
 * @param {string} html
 * @param {string[]} tags
 * @returns {string}
 */
function stripChromeTags(html, tags) {
  let out = html
  for (const tag of tags) out = stripBalancedTag(out, tag)
  return out
}

/**
 * Narrow extraction to semantic main content while retaining chrome-stripped
 * body HTML as a fallback when `<main>` has no extractable images.
 *
 * @param {string} source
 * @returns {{ contentHtml: string, fallbackHtml: string }}
 */
function extractContentScopes(source) {
  const cleaned = stripNonContentTags(source)
  const bodyHtml = /<body(?=[\s>])[^>]*>([\s\S]*?)<\/body\s*>/i.exec(cleaned)?.[1] ?? cleaned
  const chromeStrippedBody = stripChromeTags(bodyHtml, ['header', 'nav', 'footer', 'aside'])
  const mainInner = /<main(?=[\s>])[^>]*>([\s\S]*?)<\/main\s*>/i.exec(cleaned)?.[1] ?? ''
  if (mainInner && cleanText(mainInner).length >= 40) {
    return {
      contentHtml: stripChromeTags(mainInner, ['nav', 'footer', 'aside']),
      fallbackHtml: chromeStrippedBody,
    }
  }
  return {
    contentHtml: chromeStrippedBody,
    fallbackHtml: chromeStrippedBody,
  }
}

/**
 * @param {string} attrs
 * @returns {boolean}
 */
function isHiddenOrNavListAttrs(attrs) {
  const tag = `<x ${attrs}>`
  if (attrOf(tag, 'aria-hidden').toLowerCase() === 'true') return true
  const role = attrOf(tag, 'role').toLowerCase()
  return role === 'tablist' || role === 'menubar' || role === 'menu' || role === 'navigation'
}

/**
 * @param {string} attrs
 * @returns {boolean}
 */
function isHiddenOrNavItemAttrs(attrs) {
  const tag = `<x ${attrs}>`
  if (attrOf(tag, 'aria-hidden').toLowerCase() === 'true') return true
  const role = attrOf(tag, 'role').toLowerCase()
  return role === 'tab' || role === 'menuitem' || role === 'presentation'
}

/**
 * @param {string} innerHtml
 * @returns {boolean}
 */
function isPureLinkOrButtonHtml(innerHtml) {
  if (/<a(?=[\s>])/i.test(innerHtml)) {
    const withoutLinks = innerHtml.replace(/<a(?=[\s>])[^>]*>[\s\S]*?<\/a\s*>/gi, ' ')
    if (!cleanText(withoutLinks)) return true
  }
  if (/<button(?=[\s>])/i.test(innerHtml)) {
    const withoutButtons = innerHtml.replace(/<button(?=[\s>])[^>]*>[\s\S]*?<\/button\s*>/gi, ' ')
    if (!cleanText(withoutButtons)) return true
  }
  return false
}

/**
 * @param {string} html
 * @returns {string}
 */
function htmlToText(html) {
  return cleanText(
    String(html ?? '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' '),
  )
}

/**
 * List rows that read as content. Navigation entries, hidden/tablist lists,
 * locale switchers, and pure-link/pure-button rows are dropped here so nothing
 * downstream can mistake them for selling points.
 *
 * @param {string} contentHtml
 * @returns {string[]}
 */
function extractListItems(contentHtml) {
  let scoped = stripBalancedTag(contentHtml, 'ul', isHiddenOrNavListAttrs)
  scoped = stripBalancedTag(scoped, 'ol', isHiddenOrNavListAttrs)
  const itemPattern = /<li(?=[\s>/])([^>]*)>([\s\S]*?)<\/li\s*>/gi
  const out = []
  let match = itemPattern.exec(scoped)
  while (match) {
    const attrs = match[1] ?? ''
    const inner = match[2] ?? ''
    match = itemPattern.exec(scoped)
    if (/\/\s*$/.test(attrs)) continue
    if (isHiddenOrNavItemAttrs(attrs)) continue
    if (isPureLinkOrButtonHtml(inner)) continue
    const text = cleanText(inner)
    if (!isProductPhrase(text)) continue
    out.push(text)
  }
  return out
}

/**
 * 从页面中提取电商专属高清商品画廊图片（支持 Amazon colorImages、data-old-hires、data-a-dynamic-image 等）。
 * @param {string} html
 * @returns {string[]}
 */
export function extractEcommerceGalleryImages(html) {
  const source = String(html ?? '')
  const urls = []

  // 1. Amazon colorImages: { 'initial': A.$.parseJSON('...') }
  const colorMatch = source.match(/colorImages['"]?\s*:\s*\{[\s\S]*?parseJSON\(\s*['"](\[[\s\S]*?\])['"]\s*\)/i)
  if (colorMatch) {
    try {
      const list = JSON.parse(colorMatch[1])
      for (const item of Array.isArray(list) ? list : []) {
        const best = item?.hiRes || item?.large || (item?.main && typeof item.main === 'object' ? Object.keys(item.main)[0] : null)
        if (typeof best === 'string' && best.trim()) urls.push(best.trim())
      }
    } catch (err) {
      console.debug?.('[omnimux-products] skipped malformed colorImages JSON:', err instanceof Error ? err.message : String(err))
    }
  }

  // 2. data-old-hires: 主图超清原图属性（如 1500px）
  const hiresMatches = source.matchAll(/data-old-hires\s*=\s*["']([^"']+)["']/gi)
  for (const m of hiresMatches) {
    if (m[1] && m[1].trim()) urls.push(m[1].trim())
  }

  // 3. data-a-dynamic-image: 动态响应式大图字典（键为图片 URL，值为 [w, h]）
  const dynMatches = source.matchAll(/data-a-dynamic-image\s*=\s*["']([^"']+)["']/gi)
  for (const m of dynMatches) {
    try {
      const rawJson = m[1].replace(/&quot;/g, '"')
      const parsed = JSON.parse(rawJson)
      if (parsed && typeof parsed === 'object') {
        urls.push(...Object.keys(parsed))
      }
    } catch (err) {
      console.debug?.('[omnimux-products] skipped malformed dynamic-image JSON:', err instanceof Error ? err.message : String(err))
    }
  }

  return urls
}

/**
 * 从 Markdown 文本中提取图片直链。
 * @param {string} markdown
 * @returns {string[]}
 */
export function extractMarkdownImages(markdown) {
  const text = String(markdown ?? '')
  const urls = []
  const mdMatches = text.matchAll(/!\[.*?\]\((https?:\/\/[^\s\)]+)\)/gi)
  for (const m of mdMatches) {
    if (m[1]) urls.push(m[1].trim())
  }
  const imgMatches = text.matchAll(/<img\b[^>]+src\s*=\s*["'](https?:\/\/[^"']+)["']/gi)
  for (const m of imgMatches) {
    if (m[1]) urls.push(m[1].trim())
  }
  return urls
}

/**
 * 判定一个图片 URL 是否为网站通用 UI 噪点（如导航雪碧图、小图标、矢量图、打点统计、1x1 透明像素等）。
 * @param {string} url
 * @returns {boolean}
 */
export function isNoiseImageUrl(url) {
  const text = String(url ?? '').trim().toLowerCase()
  if (!text) return true
  if (text.startsWith('data:')) return true
  let pathname = text.split(/[?#]/)[0]
  try {
    pathname = new URL(text, 'https://example.invalid').pathname.toLowerCase()
  } catch {
    pathname = text.split(/[?#]/)[0]
  }
  if (/\.(?:svg|ico)$/.test(pathname)) return true
  if (text.includes('transparent-pixel') || text.includes('pixel.gif') || text.includes('1x1.')) return true
  if (text.includes('nav-sprite') || text.includes('sprites') || text.includes('sprite.')) return true
  if (text.includes('$uedata') || text.includes('/batch/') || text.includes('/beacon')) return true
  if (text.includes('flyout_') || text.includes('cart-icon') || text.includes('loading')) return true
  if (text.includes('/images/g/')) return true
  if (/(?:^|\/)(?:icons?|favicons?|sprites?|badges?|emojis?)(?:\/|$)/.test(pathname)) return true
  if (/(?:^|[/_-])(?:favicon|apple-touch-icon|quick[_-]?link|mega[_-]?menu|spacer|blank)(?:[._/-]|$)/.test(pathname)) return true
  if (/(?:^|[/_-])(?:nav|header|footer|menu|social|account|user|search|share|close|arrow|chevron|caret|check|star|heart|wishlist)[_-]?icons?(?:[._/-]|$)/.test(pathname)) return true
  return false
}

/**
 * Pick the highest-resolution non-noise URL from an HTML `srcset`/`data-srcset`.
 * Preserves commas embedded inside CDN transform segments (for example `c_fill,w_800`).
 *
 * @param {string} srcset
 * @returns {string}
 */
export function pickBestSrcsetUrl(srcset) {
  const raw = String(srcset ?? '').trim()
  if (!raw) return ''
  const parts = raw.split(/(?<=\d[wx])\s*,\s*|,\s*(?=(?:https?:\/\/|\/\/|\/|\.\.?\/))/i)
  let bestUrl = ''
  let bestScore = -1
  for (const part of parts) {
    const entry = part.trim()
    if (!entry) continue
    const parsed = /^(\S+)(?:\s+(\d+(?:\.\d+)?)(w|x))?$/i.exec(entry)
    if (!parsed) continue
    const candidate = parsed[1]
    if (/^data:/i.test(candidate) || isNoiseImageUrl(candidate)) continue
    const amount = parsed[2] ? Number.parseFloat(parsed[2]) : NaN
    const unit = parsed[3] ? parsed[3].toLowerCase() : ''
    const score = Number.isFinite(amount) && amount > 0
      ? (unit === 'x' ? amount * 1000 : amount)
      : 1
    if (score > bestScore) {
      bestScore = score
      bestUrl = candidate
    }
  }
  return bestUrl
}

const NOISE_IMG_CLASS_RE = /(?:^|[\s_-])(?:icons?|favicons?|sprites?|emojis?|quicklinks?|button__img)(?:$|[\s_-])/i

/**
 * @param {string} htmlFragment
 * @returns {string[]}
 */
function scanImgTags(htmlFragment) {
  const tags = String(htmlFragment ?? '').match(/<img(?=[\s>/])[^>]*>/gi) ?? []
  const out = []
  for (const tag of tags) {
    if (attrOf(tag, 'aria-hidden').toLowerCase() === 'true') continue
    const role = attrOf(tag, 'role').toLowerCase()
    if (role === 'presentation' || role === 'none') continue
    const widthVal = Number.parseInt(attrOf(tag, 'width'), 10)
    const heightVal = Number.parseInt(attrOf(tag, 'height'), 10)
    if ((Number.isInteger(widthVal) && widthVal > 0 && widthVal < 64) || (Number.isInteger(heightVal) && heightVal > 0 && heightVal < 64)) {
      continue
    }
    if (NOISE_IMG_CLASS_RE.test(attrOf(tag, 'class'))) continue
    const dataSrc = attrOf(tag, 'data-src')
    const rawSrc = attrOf(tag, 'src')
    const chosen = attrOf(tag, 'data-old-hires')
      || pickBestSrcsetUrl(attrOf(tag, 'data-srcset'))
      || pickBestSrcsetUrl(attrOf(tag, 'srcset'))
      || (dataSrc && !/^data:/i.test(dataSrc) ? dataSrc : '')
      || (rawSrc && !/^data:/i.test(rawSrc) ? rawSrc : '')
    if (chosen && !isNoiseImageUrl(chosen)) out.push(chosen)
  }
  return out
}

/**
 * @param {string} source
 * @param {string} contentHtml
 * @param {string} fallbackHtml
 * @returns {string[]}
 */
function extractImgTags(source, contentHtml, fallbackHtml) {
  const gallery = extractEcommerceGalleryImages(source)
  let regular = scanImgTags(contentHtml)
  if (regular.length === 0 && fallbackHtml && fallbackHtml !== contentHtml) {
    regular = scanImgTags(fallbackHtml)
  }

  const combined = [...gallery, ...regular]
  const cleaned = []
  const seen = new Set()
  for (const item of combined) {
    const url = typeof item === 'string' ? item.trim() : ''
    if (!url || seen.has(url)) continue
    seen.add(url)
    if (isNoiseImageUrl(url)) continue
    cleaned.push(url)
  }
  return cleaned
}

/**
 * @param {unknown} raw
 * @param {string} [baseUrl]
 * @returns {string}
 */
export function absoluteUrl(raw, baseUrl) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (/^data:/i.test(text)) return ''
  if (!URL.canParse(text, baseUrl || undefined)) return ''
  return new URL(text, baseUrl || undefined).toString()
}
