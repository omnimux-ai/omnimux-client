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
  'en', 'es', 'fr', 'de', 'pt', 'nl', 'ja', 'ko', 'zh', 'ru',
  'en-us', 'en-gb', 'zh-cn', 'zh-tw', 'zh-hk', 'fr-fr', 'de-de', 'es-es', 'es-mx', 'it-it', 'ja-jp', 'ko-kr', 'pt-br', 'ar-sa',
])

const LOCALE_SWITCHER_RE = /^(?:choose|select|change|switch)\s+(?:your\s+)?(?:language|region|country|currency|locale)(?:\s*[:：\-—–]\s*.*)?$/i
const LOCALE_SWITCHER_ZH_RE = /^(?:选择|切换)(?:语言|地区|国家|货币)(?:\s*[:：\-—–]\s*.*)?$/

const DANGLING_ENGLISH_WORD_CASE_RE = /(?:\s+(?:[bB][yY]|[oO][fF]|[fF][oO][rR]|[wW][iI][tT][hH]|[aA][nN][dD]|[oO][rR]|[tT][oO]|[iI][nN]|[oO][nN]|[aA][tT]|[fF][rR][oO][mM]|[aA][sS]|[tT][hH][eE]|[aA][nN])|\s+a)$/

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
/**
 * Linear HTML attribute parser avoiding regex `\b` prefix collisions
 * (`src` never matches `data-src`, `role` never matches `data-role`, etc.).
 *
 * @param {string} rawAttrs
 * @returns {Record<string, string>}
 */
function parseAttributes(rawAttrs) {
  /** @type {Record<string, string>} */
  const attrs = Object.create(null)
  const s = String(rawAttrs ?? '')
  let i = 0
  const len = s.length
  while (i < len) {
    while (i < len && (s.charCodeAt(i) <= 32 || s[i] === '/')) i += 1
    if (i >= len) break
    const nameStart = i
    while (i < len && s.charCodeAt(i) > 32 && s[i] !== '=' && s[i] !== '/' && s[i] !== '>') i += 1
    const name = s.slice(nameStart, i).toLowerCase()
    while (i < len && s.charCodeAt(i) <= 32) i += 1
    let value = ''
    if (i < len && s[i] === '=') {
      i += 1
      while (i < len && s.charCodeAt(i) <= 32) i += 1
      if (i < len && (s[i] === '"' || s[i] === "'")) {
        const quote = s[i]
        i += 1
        const valStart = i
        const closeIdx = s.indexOf(quote, i)
        if (closeIdx === -1) {
          value = s.slice(valStart)
          i = len
        } else {
          value = s.slice(valStart, closeIdx)
          i = closeIdx + 1
        }
      } else {
        const valStart = i
        while (i < len && s.charCodeAt(i) > 32 && s[i] !== '>') i += 1
        value = s.slice(valStart, i)
      }
    }
    if (name && attrs[name] === undefined) {
      attrs[name] = decodeEntities(value).trim()
    }
  }
  return attrs
}

/**
 * Find the matching `>` of a tag opened at `start`, respecting quoted values.
 * Returns `-1` when no closing `>` exists (prevents quadratic scanning on malformed HTML).
 *
 * @param {string} html
 * @param {number} start
 * @returns {number}
 */
function findTagEnd(html, start) {
  const len = html.length
  let i = start + 1
  let quote = ''
  while (i < len) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
    i += 1
  }
  return -1
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function attrOf(tag, name) {
  const source = String(tag ?? '').trim()
  const key = String(name ?? '').toLowerCase()
  if (!source || !key) return ''
  let inner = source
  if (inner.startsWith('<')) {
    let i = 1
    while (i < inner.length && inner.charCodeAt(i) > 32 && inner[i] !== '>' && inner[i] !== '/') i += 1
    const end = inner.endsWith('>') ? inner.length - 1 : inner.length
    inner = inner.slice(i, end)
  }
  const attrs = parseAttributes(inner)
  return attrs[key] ?? ''
}

/**
 * Determine whether the final token inside a tag's raw attribute string is a
 * standalone self-closing `/` (not the trailing slash of an unquoted URL).
 *
 * @param {string} rawAttrs
 * @returns {boolean}
 */
function isStandaloneSelfClosingSlash(rawAttrs) {
  const s = String(rawAttrs ?? '')
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) <= 32) end -= 1
  if (end === 0 || s[end - 1] !== '/') return false
  if (end === 1) return true
  const prev = s[end - 2]
  return prev.charCodeAt(0) <= 32 || prev === '"' || prev === "'"
}

/**
 * Iterate HTML open/close tags in strict O(n) time using `indexOf('<')`.
 *
 * @param {string} html
 * @param {(tag: { start: number, end: number, isClose: boolean, tagName: string, rawAttrs: string, selfClosing: boolean }) => void} visitor
 */
function visitHtmlTags(html, visitor) {
  const s = String(html ?? '')
  const len = s.length
  let pos = 0
  while (pos < len) {
    const lt = s.indexOf('<', pos)
    if (lt === -1) break
    if (s.startsWith('<!--', lt)) {
      const commentEnd = s.indexOf('-->', lt + 4)
      if (commentEnd === -1) break
      pos = commentEnd + 3
      continue
    }
    if (lt + 1 >= len) break
    const isClose = s[lt + 1] === '/'
    let nameStart = isClose ? lt + 2 : lt + 1
    while (nameStart < len && s.charCodeAt(nameStart) <= 32) nameStart += 1
    let nameEnd = nameStart
    while (nameEnd < len) {
      const code = s.charCodeAt(nameEnd)
      if (code <= 32 || code === 62 || code === 47) break
      nameEnd += 1
    }
    const tagName = s.slice(nameStart, nameEnd).toLowerCase()
    if (!tagName || !/^[a-z]/.test(tagName)) {
      pos = lt + 1
      continue
    }
    const gt = findTagEnd(s, nameEnd - 1)
    if (gt === -1) break
    const rawAttrs = s.slice(nameEnd, gt)
    visitor({
      start: lt,
      end: gt + 1,
      isClose,
      tagName,
      rawAttrs,
      selfClosing: !isClose && isStandaloneSelfClosingSlash(rawAttrs),
    })
    pos = gt + 1
  }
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
 * Remove HTML tags in strict O(n) time using `indexOf('<')` / `indexOf('>')`.
 * Avoids regex backtracking when input contains many unclosed `<` tokens.
 *
 * @param {string} input
 * @returns {string}
 */
function stripHtmlTagsLinear(input) {
  const s = String(input ?? '')
  let out = ''
  let pos = 0
  while (pos < s.length) {
    const lt = s.indexOf('<', pos)
    if (lt === -1) {
      out += s.slice(pos)
      break
    }
    const gt = s.indexOf('>', lt + 1)
    if (gt === -1) {
      out += s.slice(pos)
      break
    }
    out += s.slice(pos, lt) + ' '
    pos = gt + 1
  }
  return out
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function cleanText(value) {
  return stripHtmlTagsLinear(decodeEntities(value))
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
    .replace(/\s+-\s+/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (segments.length === 0) return true
  const isChromeSegment = (segment) => {
    const cleaned = segment.replace(/^-+|-+$/g, '').trim()
    if (!cleaned) return true
    return NAVIGATION_SET.has(cleaned) || LOCALE_CODES.has(cleaned)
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
  if (max <= 0) return ''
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
    if (ch === '，' || ch === '、' || ch === '；' || ch === '：' || ch === '—' || ch === '–') {
      return slice.slice(0, i).trim()
    }
    if ((ch === ',' || ch === ';' || ch === ':') && (i + 1 === value.length || /\s/.test(value[i + 1]))) {
      return slice.slice(0, i).trim()
    }
  }
  const spaceFloor = Math.floor(max * 0.6)
  const breakAt = slice.lastIndexOf(' ')
  const cutBySpace = breakAt >= spaceFloor
  let out = (cutBySpace ? slice.slice(0, breakAt) : slice).replace(/[,，、:：\-—–]+$/g, '').trim()
  if (cutBySpace) {
    while (DANGLING_ENGLISH_WORD_CASE_RE.test(out)) {
      const trimmed = out.replace(DANGLING_ENGLISH_WORD_CASE_RE, '').replace(/[,，、:：\-—–]+$/g, '').trim()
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
 * Remove balanced `<tagName>...</tagName>` blocks matching `predicate(attrs)` in O(n) time.
 * Uses strict tag-name matching so custom elements such as `<header-logo>` are never
 * matched as `<header>`. Unclosed tags left at EOF are preserved.
 *
 * @param {string} html
 * @param {string} tagName
 * @param {((attrs: Record<string, string>) => boolean) | null} [predicate]
 * @returns {string}
 */
function stripBalancedTag(html, tagName, predicate = null) {
  const source = String(html ?? '')
  const target = tagName.toLowerCase()
  /** @type {Array<{ start: number, matched: boolean }>} */
  const stack = []
  /** @type {Array<[number, number]>} */
  const spans = []
  visitHtmlTags(source, (tag) => {
    if (tag.tagName !== target) return
    if (!tag.isClose) {
      if (!tag.selfClosing) {
        stack.push({ start: tag.start, matched: predicate ? Boolean(predicate(parseAttributes(tag.rawAttrs))) : true })
      }
    } else if (stack.length > 0) {
      const open = stack.pop()
      if (open.matched) spans.push([open.start, tag.end])
    }
  })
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
 * Remove balanced spans matching a set of tag names in one linear pass.
 *
 * @param {string} html
 * @param {Set<string>} tagSet
 * @returns {string}
 */
function stripBalancedTags(html, tagSet) {
  const source = String(html ?? '')
  /** @type {Map<string, number[]>} */
  const stacks = new Map()
  /** @type {Array<[number, number]>} */
  const spans = []
  visitHtmlTags(source, (tag) => {
    if (!tagSet.has(tag.tagName)) return
    let stack = stacks.get(tag.tagName)
    if (!stack) {
      stack = []
      stacks.set(tag.tagName, stack)
    }
    if (!tag.isClose) {
      if (!tag.selfClosing) stack.push(tag.start)
    } else if (stack.length > 0) {
      spans.push([stack.pop(), tag.end])
    }
  })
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
 * Find an ASCII tag prefix (for example `<script` or `</script`) directly in
 * `source` without calling `toLowerCase()` (which expands UTF-16 length on
 * characters such as Turkish dotted `İ` and shifts every subsequent index).
 *
 * @param {string} source
 * @param {string} tokenLower
 * @param {number} fromIndex
 * @returns {number}
 */
function findAsciiToken(source, tokenLower, fromIndex) {
  const tLen = tokenLower.length
  const limit = source.length - tLen
  let idx = source.indexOf('<', fromIndex)
  while (idx !== -1 && idx <= limit) {
    let matched = true
    for (let j = 0; j < tLen; j += 1) {
      const t = tokenLower.charCodeAt(j)
      const c = source.charCodeAt(idx + j)
      if (t >= 97 && t <= 122 ? (c | 32) !== t : c !== t) {
        matched = false
        break
      }
    }
    if (matched) return idx
    idx = source.indexOf('<', idx + 1)
  }
  return -1
}

/**
 * Strip raw-text tags (`<script>`, `<style>`) strictly in O(n) time and without
 * UTF-16 case-folding index shifts.
 *
 * @param {string} html
 * @param {string} tagName
 * @returns {string}
 */
function stripRawTextTag(html, tagName) {
  const source = String(html ?? '')
  const openToken = `<${tagName}`
  const closeToken = `</${tagName}`
  let out = ''
  let pos = 0
  while (pos < source.length) {
    const start = findAsciiToken(source, openToken, pos)
    if (start === -1) {
      out += source.slice(pos)
      break
    }
    const afterName = start + openToken.length
    const boundary = afterName < source.length ? source[afterName] : ''
    if (boundary !== '>' && boundary !== '/' && boundary.charCodeAt(0) > 32) {
      out += source.slice(pos, afterName)
      pos = afterName
      continue
    }
    const openEnd = findTagEnd(source, afterName - 1)
    if (openEnd === -1) {
      out += source.slice(pos)
      break
    }
    if (isStandaloneSelfClosingSlash(source.slice(afterName, openEnd))) {
      out += source.slice(pos, start) + ' '
      pos = openEnd + 1
      continue
    }
    let closeStart = findAsciiToken(source, closeToken, openEnd + 1)
    let closeEnd = -1
    while (closeStart !== -1) {
      const cAfter = closeStart + closeToken.length
      const cBoundary = cAfter < source.length ? source[cAfter] : ''
      if (cBoundary === '>' || cBoundary.charCodeAt(0) <= 32) {
        const gt = source.indexOf('>', cAfter)
        if (gt !== -1) closeEnd = gt + 1
        break
      }
      closeStart = findAsciiToken(source, closeToken, cAfter)
    }
    if (closeEnd === -1) {
      out += source.slice(pos)
      break
    }
    out += source.slice(pos, start) + ' '
    pos = closeEnd
  }
  return out
}

/**
 * Remove HTML comments linearly without regex backtracking.
 *
 * @param {string} html
 * @returns {string}
 */
function stripHtmlComments(html) {
  const source = String(html ?? '')
  let out = ''
  let pos = 0
  while (pos < source.length) {
    const start = source.indexOf('<!--', pos)
    if (start === -1) {
      out += source.slice(pos)
      break
    }
    const end = source.indexOf('-->', start + 4)
    if (end === -1) {
      out += source.slice(pos)
      break
    }
    out += source.slice(pos, start) + ' '
    pos = end + 3
  }
  return out
}

/**
 * Remove comments, scripts, styles, `<noscript>`, and `<template>` blocks linearly.
 * @param {string} html
 * @returns {string}
 */
function stripNonContentTags(html) {
  let out = stripHtmlComments(html)
  out = stripRawTextTag(out, 'script')
  out = stripRawTextTag(out, 'style')
  out = stripBalancedTags(out, new Set(['noscript', 'template']))
  return out
}

/**
 * @param {string} html
 * @param {string[]} tags
 * @returns {string}
 */
function stripChromeTags(html, tags) {
  return stripBalancedTags(html, new Set(tags))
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
  const bodyHtml = extractFirstBalancedInner(cleaned, 'body') ?? cleaned
  const chromeStrippedBody = stripChromeTags(bodyHtml, ['header', 'nav', 'footer', 'aside'])
  const mainInner = extractFirstBalancedInner(cleaned, 'main') ?? ''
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
 * @param {string} html
 * @param {string} tagName
 * @returns {string | null}
 */
function extractFirstBalancedInner(html, tagName) {
  const target = tagName.toLowerCase()
  let openInnerStart = -1
  let depth = 0
  let result = null
  visitHtmlTags(html, (tag) => {
    if (result !== null || tag.tagName !== target) return
    if (!tag.isClose) {
      if (tag.selfClosing) return
      if (depth === 0) openInnerStart = tag.end
      depth += 1
    } else if (depth > 0) {
      depth -= 1
      if (depth === 0 && openInnerStart !== -1) {
        result = html.slice(openInnerStart, tag.start)
      }
    }
  })
  return result
}

/**
 * @param {Record<string, string>} attrs
 * @returns {boolean}
 */
function isHiddenOrNavListAttrs(attrs) {
  if ((attrs['aria-hidden'] ?? '').toLowerCase() === 'true') return true
  const role = (attrs.role ?? '').toLowerCase()
  return role === 'tablist' || role === 'menubar' || role === 'menu' || role === 'navigation'
}

/**
 * @param {Record<string, string>} attrs
 * @returns {boolean}
 */
function isHiddenOrNavItemAttrs(attrs) {
  if ((attrs['aria-hidden'] ?? '').toLowerCase() === 'true') return true
  const role = (attrs.role ?? '').toLowerCase()
  return role === 'tab' || role === 'menuitem' || role === 'presentation'
}

const INTERACTIVE_ITEM_TAGS = new Set(['a', 'button'])

/**
 * @param {string} innerHtml
 * @returns {boolean}
 */
function isPureLinkOrButtonHtml(innerHtml) {
  let sawInteractive = false
  visitHtmlTags(innerHtml, (tag) => {
    if (INTERACTIVE_ITEM_TAGS.has(tag.tagName) && !tag.isClose) sawInteractive = true
  })
  if (!sawInteractive) return false
  const stripped = stripBalancedTags(innerHtml, INTERACTIVE_ITEM_TAGS)
  return !cleanText(stripped)
}

/**
 * @param {string} html
 * @returns {string}
 */
function htmlToText(html) {
  return cleanText(stripRawTextTag(stripRawTextTag(stripHtmlComments(html), 'script'), 'style'))
}

/**
 * List rows that read as content. Navigation entries, hidden/tablist lists,
 * locale switchers, and pure-link/pure-button rows are dropped linearly.
 *
 * @param {string} contentHtml
 * @returns {string[]}
 */
function extractListItems(contentHtml) {
  let scoped = stripBalancedTag(contentHtml, 'ul', isHiddenOrNavListAttrs)
  scoped = stripBalancedTag(scoped, 'ol', isHiddenOrNavListAttrs)
  const out = []
  /** @type {Array<{ innerStart: number, attrs: Record<string, string>, listDepth: number }>} */
  const stack = []
  let listDepth = 0
  const emitItem = (open, endIndex) => {
    if (stack.length > 0) return
    if (isHiddenOrNavItemAttrs(open.attrs)) return
    const inner = scoped.slice(open.innerStart, endIndex)
    if (isPureLinkOrButtonHtml(inner)) return
    const text = cleanText(inner)
    if (!isProductPhrase(text)) return
    out.push(text)
  }
  visitHtmlTags(scoped, (tag) => {
    if (tag.tagName === 'ul' || tag.tagName === 'ol') {
      if (!tag.isClose) {
        if (!tag.selfClosing) listDepth += 1
      } else {
        while (stack.length > 0 && stack[stack.length - 1].listDepth >= listDepth) {
          emitItem(stack.pop(), tag.start)
        }
        if (listDepth > 0) listDepth -= 1
      }
      return
    }
    if (tag.tagName !== 'li') return
    if (!tag.isClose) {
      if (stack.length > 0 && stack[stack.length - 1].listDepth === listDepth) {
        emitItem(stack.pop(), tag.start)
      }
      if (!tag.selfClosing) {
        stack.push({ innerStart: tag.end, attrs: parseAttributes(tag.rawAttrs), listDepth })
      }
      return
    }
    if (stack.length === 0) return
    emitItem(stack.pop(), tag.start)
  })
  while (stack.length > 0) {
    emitItem(stack.pop(), scoped.length)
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
  if (/(?:^|[/_-])(?:favicon|apple-touch-icon|quick[_-]?link|mega[_-]?menu|spacer)(?:[._/-]|$)/.test(pathname)) return true
  if (/(?:^|\/)blank(?:[_-]?(?:pixel|img|image|avatar))?\.(?:gif|png|jpe?g|webp)$/.test(pathname)) return true
  if (/(?:^|[/_-])(?:nav|header|footer|menu|social|account|user|search|share|close|arrow|chevron|caret|check|star|heart|wishlist)[_-]?icons?(?:[._/-]|$)/.test(pathname)) return true
  return false
}

/**
 * Pick the highest-resolution non-noise URL from an HTML `srcset`/`data-srcset`
 * following the HTML image-candidate-string grammar (preserves commas inside URLs
 * such as `c_fill,w_800` or `/img/400w,800h/pic.jpg`).
 *
 * @param {string} srcset
 * @returns {string}
 */
export function pickBestSrcsetUrl(srcset) {
  const s = String(srcset ?? '')
  const len = s.length
  let i = 0
  let bestUrl = ''
  let bestScore = -1
  while (i < len) {
    while (i < len && (s.charCodeAt(i) <= 32 || s[i] === ',')) i += 1
    if (i >= len) break
    const urlStart = i
    while (i < len && s.charCodeAt(i) > 32) i += 1
    let candidate = s.slice(urlStart, i)
    let descriptor = ''
    if (candidate.endsWith(',')) {
      candidate = candidate.replace(/,+$/, '')
    } else {
      while (i < len && s.charCodeAt(i) <= 32) i += 1
      const descStart = i
      const comma = s.indexOf(',', i)
      descriptor = (comma === -1 ? s.slice(descStart) : s.slice(descStart, comma)).trim()
      i = comma === -1 ? len : comma + 1
    }
    if (!candidate || /^data:/i.test(candidate) || isNoiseImageUrl(candidate)) continue
    let score = 1
    if (descriptor) {
      const descMatch = /^(\d+(?:\.\d+)?)(w|x)$/i.exec(descriptor)
      if (!descMatch) continue
      const amount = Number.parseFloat(descMatch[1])
      if (!Number.isFinite(amount) || amount <= 0) continue
      score = descMatch[2].toLowerCase() === 'x' ? amount * 1000 : amount
    }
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
  const out = []
  visitHtmlTags(htmlFragment, (tag) => {
    if (tag.isClose || tag.tagName !== 'img') return
    const attrs = parseAttributes(tag.rawAttrs)
    if ((attrs['aria-hidden'] ?? '').toLowerCase() === 'true') return
    const role = (attrs.role ?? '').toLowerCase()
    if (role === 'presentation' || role === 'none') return
    const widthVal = Number.parseInt(attrs.width ?? '', 10)
    const heightVal = Number.parseInt(attrs.height ?? '', 10)
    if ((Number.isInteger(widthVal) && widthVal > 0 && widthVal < 64) || (Number.isInteger(heightVal) && heightVal > 0 && heightVal < 64)) {
      return
    }
    if (NOISE_IMG_CLASS_RE.test(attrs.class ?? '')) return
    const dataSrc = attrs['data-src'] ?? ''
    const rawSrc = attrs.src ?? ''
    const chosen = attrs['data-old-hires']
      || pickBestSrcsetUrl(attrs['data-srcset'] ?? '')
      || pickBestSrcsetUrl(attrs.srcset ?? '')
      || (dataSrc && !/^data:/i.test(dataSrc) ? dataSrc : '')
      || (rawSrc && !/^data:/i.test(rawSrc) ? rawSrc : '')
    if (chosen && !isNoiseImageUrl(chosen)) out.push(chosen)
  })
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
