/**
 * @file catalog-search.js
 * Pure, zero-dependency bilingual (Chinese + English) retrieval, scoring, and
 * facet aggregation shared across OmniMux templates, presets, assets, and inspirations.
 */

/** @type {readonly (readonly string[])[]} */
export const BILINGUAL_SYNONYM_GROUPS = Object.freeze([
  // Content formats & hooks
  Object.freeze(['口播', '带货', '种草', '测评', '评测', '实测', '真实种草', 'ugc', 'review', 'testimonial', 'unboxing', '开箱', '推荐']),
  Object.freeze(['钩子', '开头', '开场', '黄金前3秒', '前3秒', '吸睛', '痛点反转', 'hook', 'intro', 'opening', 'scroll-stopper', 'reveal', '反转']),
  Object.freeze(['痛点', '解决方案', '对比', '前后对比', '前后反差', '反差', 'before', 'after', 'problem', 'solution', 'comparison', 'transformation']),
  Object.freeze(['采访', '街采', '街头采访', '访谈', 'interview', 'street interview', 'vox-pop', 'podcast']),
  Object.freeze(['软件', '应用', '演示', '录屏', '界面', 'saas', 'app', 'software', 'demo', 'ui', 'screen', 'dashboard']),
  Object.freeze(['特效', '大片', '视效', '电影感', '电影', '3d', 'vfx', 'cinematic', 'cgi', 'billboard', '广告牌', '特效大片']),
  Object.freeze(['抗摔', '防摔', '耐用', '硬核', '暴力测试', '极限测试', '跌落', '摔落', 'durability', 'durable', 'drop', 'crash', 'tough', 'impact']),
  Object.freeze(['微距', '特写', '细节', '质感', 'macro', 'close-up', 'closeup', 'asmr', 'texture', 'detail']),
  Object.freeze(['静物', '静物摄影', '棚拍', '桌面', '摆拍', '产品特写', 'still life', 'tabletop', 'product shot']),

  // Beauty & personal care
  Object.freeze(['美妆', '护肤', '口红', '彩妆', '护肤品', '面膜', '精华', '精华液', '玻尿酸', '敏感肌', '洁面', '洗面奶', '慕斯', '面霜', '乳液', '防晒', '防晒霜', '粉底', '粉底液', '气垫', '眼影', '腮红', '眉笔', '卸妆', '爽肤水', '水乳', '补水', '保湿', '修护', '抗老', '美白', '素颜霜', '护手霜', 'skincare', 'beauty', 'cosmetic', 'makeup', 'lipstick', 'serum', 'cream', 'lotion', 'cleanser', 'moisturizer', 'sunscreen', 'hyaluronic', 'mask', 'foundation', 'toner']),
  Object.freeze(['口腔', '牙刷', '电动牙刷', '牙膏', '冲牙器', '漱口水', 'dental', 'oral', 'toothbrush']),
  Object.freeze(['护发', '洗发水', '护发素', '沐浴露', '身体乳', '个护', '美容仪', '按摩仪', 'hair', 'shampoo', 'conditioner', 'body wash', 'personal care', 'massage']),

  // Fragrance & candle (separated so 蜡烛/香薰 fallback to candle while 香水/香氛 fallback to perfume)
  Object.freeze(['蜡烛', '香薰蜡烛', '香薰', 'candle', 'scented', 'aromatherapy', 'incense']),
  Object.freeze(['香水', '香氛', '精油', '扩香', '无火香薰', 'perfume', 'fragrance', 'scent', 'aroma']),

  // Fashion, footwear & accessories
  Object.freeze(['穿搭', '试穿', '服装', '服饰', '女装', '男装', '模特', '时尚', '换装', '变装', '风衣', '外套', '大衣', '夹克', '连衣裙', '裙子', '卫衣', '毛衣', '针织衫', '衬衫', '牛仔裤', '裤子', '内衣', '泳衣', 'fashion', 'try-on', 'outfit', 'clothing', 'apparel', 'garment', 'hoodie', 'dress', 'coat', 'trench', 'jacket', 'shirt', 'sweater', 'jeans', 'pants', 'skirt', 'lookbook']),
  Object.freeze(['跑鞋', '球鞋', '运动鞋', '鞋', '鞋靴', '帆布鞋', '板鞋', '高跟鞋', '靴子', '凉鞋', '拖鞋', '碳板', 'sneaker', 'shoe', 'footwear', 'running', 'heel', 'boot', 'sandal', 'loafer']),
  Object.freeze(['包包', '手提包', '单肩包', '斜挎包', '背包', '双肩包', '钱包', '箱包', '行李箱', 'bag', 'handbag', 'backpack', 'luggage']),
  Object.freeze(['墨镜', '太阳镜', '眼镜', 'sunglasses', 'eyewear', 'glasses']),
  Object.freeze(['首饰', '饰品', '项链', '耳环', '手链', '戒指', '配饰', 'jewelry', 'necklace', 'earring', 'bracelet', 'ring', 'accessory']),

  // 3C digital, watches & gaming (deliberately omit bare verb "watch")
  Object.freeze(['耳机', '蓝牙耳机', '降噪', '音箱', '音响', 'headphone', 'earbud', 'earphone', 'speaker']),
  Object.freeze(['数码', '手机', '手机壳', '电脑', '笔记本', '平板', '相机', '键盘', '鼠标', '充电宝', '充电器', 'phone', 'smartphone', 'laptop', 'tablet', 'camera', 'keyboard', 'charger', 'tech', 'gadget', 'electronics']),
  Object.freeze(['手表', '智能手表', '腕表', 'smartwatch', 'wristwatch', 'timepiece']),
  Object.freeze(['游戏', '电竞', 'gaming', 'game']),

  // Food, beverage & tea
  Object.freeze(['饮品', '饮料', '果茶', '奶茶', '茶饮', '气泡', '气泡水', '汽水', '果汁', '冰饮', '冰块', '咖啡', '抹茶', 'drink', 'beverage', 'coffee', 'matcha', 'juice', 'soda', 'sparkling', 'ice', 'wine']),
  Object.freeze(['美食', '食品', '零食', '牛奶', '酸奶', '巧克力', '甜品', '蛋糕', '烘焙', '辣味', 'fruit', 'food', 'milk', 'snack', 'chocolate', 'cake', 'spicy']),

  // Home, kitchen appliances, drinkware & furnishings
  Object.freeze(['家电', '小家电', '厨电', '榨汁杯', '榨汁机', '破壁机', '咖啡机', '空气炸锅', '电饭煲', '吹风机', '吸尘器', '扫地机', '加湿器', '空气净化器', '厨具', 'kitchen', 'appliance', 'blender', 'juicer']),
  Object.freeze(['台灯', '灯具', '沙发', '家具', 'furniture', 'lamp', 'sofa']),
  Object.freeze(['保温杯', '水杯', '杯子', '瓶子', 'cup', 'mug', 'bottle']),

  // Pets, fitness, outdoor, auto & baby
  Object.freeze(['宠物', '猫', '狗', '猫咪', '狗狗', '猫粮', '狗粮', '宠粮', '猫砂', '宠物用品', 'pet', 'cat', 'dog', 'puppy', 'kitten']),
  Object.freeze(['健身', '运动', '瑜伽', '跑步', '骑行', 'fitness', 'workout', 'gym', 'sport', 'yoga']),
  Object.freeze(['户外', '露营', '登山', '旅行', '出游', 'outdoor', 'camping', 'travel']),
  Object.freeze(['汽车', '车载', 'car', 'automotive']),
  Object.freeze(['母婴', '宝宝', '婴儿', '儿童', '童装', '纸尿裤', '奶瓶', '玩具', 'baby', 'kids', 'toddler', 'mom', 'maternity', 'toy']),

  // Scenes & rooms (kept separate per room so bedroom/kitchen/living room do not match every category="scene" row)
  Object.freeze(['茶室', '茶席', '茶叶', '茶具', '绿茶', '红茶', '乌龙茶', '禅意', '中式', '东方', 'tea', 'zen', 'teahouse']),
  Object.freeze(['客厅', '起居室', 'living room']),
  Object.freeze(['卧室', '床品', 'bedroom', 'bed']),
  Object.freeze(['浴室', '卫生间', 'bathroom']),
  Object.freeze(['阳台', '露台', 'terrace', 'balcony']),
  Object.freeze(['咖啡馆', '咖啡厅', 'cafe', 'coffee shop']),
  Object.freeze(['餐厅', '饭店', '餐桌', '西餐厅', 'restaurant', 'dining room', 'dining', 'bistro']),
  Object.freeze(['书房', '书桌', '居家办公', 'study', 'study room', 'home office', 'desk', 'library']),
  Object.freeze(['暖光', '暖调', '暖色', '暖色调', '暖黄', '柔光', '氛围光', '烛光', 'warm light', 'warm lighting', 'warm tone', 'warm glow', 'soft light', 'golden hour', 'amber', 'candlelight']),
  Object.freeze(['海边', 'beach']),
  Object.freeze(['街头', 'street']),
  Object.freeze(['场景', '背景', '室内', '摄影棚', '居家', '家居', '家装', 'scene', 'background', 'studio', 'indoor', 'interior']),
  Object.freeze(['主播', '人物', '角色', '达人', '网红', '女生', '女性', '男生', '男性', 'character', 'influencer', 'host', 'avatar', 'female', 'male', 'woman', 'man']),
  Object.freeze(['配音', '旁白', '音乐', '音效', '背景音乐', 'bgm', 'audio', 'music', 'voice', 'voiceover', 'sound']),
  Object.freeze(['绿幕', '抠像', '素材', '贴纸', '转场', 'green-screen', 'greenscreen', 'chroma', 'overlay', 'transition', 'material']),
  Object.freeze(['赛博朋克', '霓虹', '未来感', '科幻', 'cyberpunk', 'neon', 'futuristic', 'sci-fi']),
  Object.freeze(['卡通', '动漫', '二次元', '矢量', '手绘', '漫画', 'cartoon', 'anime', 'vector', '2d', 'illustration', 'comic']),
  Object.freeze(['多巴胺', '高饱和', '极简', '高级感', '轻奢', '奢华', '复古', '胶片', '法式', '日系', '国风', '清凉', '清爽', '夏日', '秋季', '冬季', 'dopamine', 'minimalist', 'minimal', 'luxury', 'vintage', 'retro', 'film', 'aesthetic', 'summer', 'autumn', 'winter', 'fresh', 'cool']),

  // Promo, poster & campaign (pure alphabetic English peers after Chinese; explicit fallback map avoids '618')
  Object.freeze(['大促', '促销', '折扣', '限时折扣', '秒杀', '满减', '优惠', '特惠', '双11', '双十一', '618', '黑五', 'promo', 'promotion', 'promotional', 'sale', 'flash sale', 'discount', 'deal']),
  Object.freeze(['主图', '海报', '封面', '轮播', '图文', '种草图文', 'poster', 'banner', 'carousel']),
  Object.freeze(['礼盒', '送礼', '节日', 'gift', 'holiday']),
])

/** Explicit umbrella fallbacks for terms whose best cloud query differs from cluster order. */
const FALLBACK_TERM_MAP = new Map([
  ['大促', 'promo'],
  ['促销', 'promo'],
  ['折扣', 'discount'],
  ['限时折扣', 'sale'],
  ['秒杀', 'flash sale'],
  ['满减', 'promo'],
  ['优惠', 'promo'],
  ['特惠', 'promo'],
  ['双11', 'sale'],
  ['双十一', 'sale'],
  ['618', 'sale'],
  ['黑五', 'sale'],
  ['海报', 'poster'],
  ['主图', 'poster'],
  ['封面', 'poster'],
  ['轮播', 'carousel'],
  ['图文', 'carousel'],
  ['礼盒', 'gift'],
  ['送礼', 'gift'],
  ['节日', 'holiday'],
  ['香水', 'perfume'],
  ['香氛', 'fragrance'],
  ['蜡烛', 'candle'],
  ['香薰蜡烛', 'candle'],
  ['香薰', 'candle'],
  ['玻尿酸', 'skincare'],
  ['跑鞋', 'sneaker'],
  ['茶室', 'tea'],
  ['静物', 'still life'],
  ['手表', 'wristwatch'],
  ['智能手表', 'smartwatch'],
  ['腕表', 'wristwatch'],
  ['手机壳', 'phone'],
  ['相机', 'camera'],
  ['键盘', 'keyboard'],
  ['电竞', 'gaming'],
  ['音箱', 'speaker'],
  ['音响', 'speaker'],
  ['台灯', 'lamp'],
  ['沙发', 'sofa'],
  ['床品', 'bed'],
  ['瓶子', 'bottle'],
  ['杯子', 'cup'],
  ['保温杯', 'mug'],
  ['洗发水', 'shampoo'],
  ['沐浴露', 'body wash'],
  ['牙刷', 'toothbrush'],
  ['口腔', 'dental'],
  ['汽车', 'car'],
  ['车载', 'car'],
  ['墨镜', 'sunglasses'],
  ['戒指', 'jewelry'],
  ['项链', 'necklace'],
  ['海边', 'beach'],
  ['客厅', 'living room'],
  ['卧室', 'bedroom'],
  ['浴室', 'bathroom'],
  ['咖啡馆', 'cafe'],
  ['咖啡厅', 'cafe'],
  ['餐厅', 'restaurant'],
  ['饭店', 'restaurant'],
  ['餐桌', 'dining room'],
  ['西餐厅', 'restaurant'],
  ['书房', 'study'],
  ['书桌', 'desk'],
  ['居家办公', 'home office'],
  ['暖光', 'warm light'],
  ['暖调', 'warm light'],
  ['暖色', 'warm light'],
  ['暖色调', 'warm light'],
  ['暖黄', 'warm light'],
  ['柔光', 'soft light'],
  ['氛围光', 'warm lighting'],
  ['烛光', 'candlelight'],
  ['多巴胺', 'dopamine'],
  ['冬季', 'winter'],
  ['夏日', 'summer'],
  ['秋季', 'autumn'],
])

const CJK_RE = /[\u4e00-\u9fff]/
const HAS_CJK_RE = /[\u4e00-\u9fff]+/g
const ASCII_TOKEN_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g
const PUNCT_STRIP_RE = /[^\p{L}\p{N}\s-]+/gu
const WHITESPACE_RE = /\s+/g

const SOFT_STOP_TERMS = new Set([
  '的', '了', '和', '与', '或', '用', '做', '条', '个', '款', '类', '风', '要', '想', '给', '找', '在', '到',
  '一个', '一条', '一款', '帮我', '做一条', '做一个', '做个', '生成', '制作', '创建',
  '视频', '短视频', '图片', '模板', '脚本', '风格', '画面', '展示', '效果', '产品', '商品',
  'video', 'videos', 'short', 'shorts', 'image', 'images', 'template', 'templates', 'script', 'style', 'styles', 'the', 'for', 'and', 'with',
])

const CJK_SPLIT_RE = /[的和与或用做条个款类风要想给找在到]+/

// Precompute normalized lexicon maps once at module load.
const NORMALIZED_GROUPS = BILINGUAL_SYNONYM_GROUPS.map((group) =>
  group.map((entry) => normalizeSearchText(entry)).filter(Boolean),
)

/** @type {Map<string, Set<string>>} */
const SYNONYM_INDEX = new Map()
/** @type {Map<string, Set<number>>} */
const SYNONYM_CLUSTERS = new Map()
NORMALIZED_GROUPS.forEach((group, clusterId) => {
  for (const term of group) {
    let bucket = SYNONYM_INDEX.get(term)
    if (!bucket) {
      bucket = new Set()
      SYNONYM_INDEX.set(term, bucket)
    }
    let clusters = SYNONYM_CLUSTERS.get(term)
    if (!clusters) {
      clusters = new Set()
      SYNONYM_CLUSTERS.set(term, clusters)
    }
    clusters.add(clusterId)
    for (const peer of group) {
      if (peer !== term) bucket.add(peer)
    }
  }
})

const CJK_LEXICON_TERMS = [...SYNONYM_INDEX.keys()]
  .filter((term) => CJK_RE.test(term) && !/[0-9]/.test(term) && term.length >= 2)
  .sort((a, b) => b.length - a.length)

const MIXED_LEXICON_TERMS = [...SYNONYM_INDEX.keys()]
  .filter((term) => CJK_RE.test(term) && /[0-9]/.test(term))
  .sort((a, b) => b.length - a.length)

/** @type {Map<string, RegExp>} */
const SHORT_ASCII_PREFIX_CACHE = new Map()
/** @type {Map<string, RegExp>} */
const SHORT_ASCII_EXACT_CACHE = new Map()
/** @type {Map<string, RegExp>} */
const ASCII_SYNONYM_EXACT_CACHE = new Map()

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isShortAsciiTerm(term) {
  return !CJK_RE.test(term) && term.length <= 3 && /^[a-z0-9-]+$/.test(term)
}

function isAsciiSynonymTerm(term) {
  return !CJK_RE.test(term) && /^[a-z0-9][a-z0-9 -]*$/.test(term)
}

function matchesTermInText(text, term, { allowShortSubstring = false, exactWord = false } = {}) {
  if (!text || !term) return false
  if (allowShortSubstring && term.length <= 2 && !CJK_RE.test(term)) {
    return text.includes(term)
  }
  if (exactWord && isAsciiSynonymTerm(term)) {
    if (term.length < 3 || !/^[a-z]+(?:[ -][a-z]+)*$/.test(term)) {
      let re = SHORT_ASCII_EXACT_CACHE.get(term)
      if (!re) {
        re = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?![a-z0-9])`)
        SHORT_ASCII_EXACT_CACHE.set(term, re)
      }
      return re.test(text)
    }
    let re = ASCII_SYNONYM_EXACT_CACHE.get(term)
    if (!re) {
      // Guard 3+ char alphabetic ASCII synonym expansions against substring hits (e.g. cat->catch,
      // man->many, ring->wearing, heel->wheel, scent->fluorescent, oral->floral) while allowing simple plurals.
      re = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?:s|es)?(?![a-z0-9])`)
      ASCII_SYNONYM_EXACT_CACHE.set(term, re)
    }
    return re.test(text)
  }
  if (isShortAsciiTerm(term)) {
    let re = SHORT_ASCII_PREFIX_CACHE.get(term)
    if (!re) {
      // Direct user-typed short ASCII queries allow prefix matching ('cal' -> 'Calorie').
      re = new RegExp(`(?<![a-z0-9])${escapeRegex(term)}`)
      SHORT_ASCII_PREFIX_CACHE.set(term, re)
    }
    return re.test(text)
  }
  return text.includes(term)
}

/**
 * Normalize text for bilingual matching: NFKC full-width folding, lowercasing,
 * punctuation cleanup (retaining letters, digits, hyphens, spaces).
 * @param {unknown} input
 * @returns {string}
 */
export function normalizeSearchText(input) {
  if (input == null) return ''
  return String(input)
    .normalize('NFKC')
    .toLowerCase()
    .replace(PUNCT_STRIP_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim()
}

// Multi-intent compounds whose covered shorter lexicon terms reflect genuine secondary search intent.
const COMPOSITIONAL_COMPOUND_TERMS = new Set(['痛点反转', '种草图文', '产品特写'])

function extractCjkLexiconMatches(chunk) {
  const covered = new Uint8Array(chunk.length)
  const found = []
  for (const term of CJK_LEXICON_TERMS) {
    let idx = chunk.indexOf(term)
    let matchedUncovered = false
    while (idx !== -1) {
      let allCovered = true
      for (let i = idx; i < idx + term.length; i += 1) {
        if (!covered[i]) {
          allCovered = false
          break
        }
      }
      if (!allCovered) {
        matchedUncovered = true
        if (!COMPOSITIONAL_COMPOUND_TERMS.has(term)) {
          for (let i = idx; i < idx + term.length; i += 1) covered[i] = 1
        }
      }
      idx = chunk.indexOf(term, idx + 1)
    }
    if (matchedUncovered) found.push(term)
  }
  return found
}

function maskLexiconSpans(chunk, lexTerms) {
  if (!lexTerms || lexTerms.length === 0) return [chunk]
  let masked = chunk
  for (const term of lexTerms) {
    if (!term || !masked.includes(term)) continue
    masked = masked.split(term).join(' ')
  }
  return masked.split(/\s+/).filter(Boolean)
}

function extractCjkBigrams(chunk) {
  const grams = []
  if (chunk.length < 3) return grams
  for (let i = 0; i <= chunk.length - 2; i += 1) {
    const gram = chunk.slice(i, i + 2)
    if (!SOFT_STOP_TERMS.has(gram)) grams.push(gram)
  }
  return grams
}

function uniqueStrings(values) {
  const seen = new Set()
  const out = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/**
 * Tokenize a raw Chinese/English query into primary terms, dictionary-extracted
 * CJK terms, fallback 2-char CJK bigrams, and bidirectional synonym groups.
 * @param {unknown} query
 */
export function tokenizeBilingualQuery(query) {
  const raw = typeof query === 'string' ? query : String(query ?? '')
  const normalized = normalizeSearchText(raw)
  if (!normalized) {
    return {
      raw,
      normalized: '',
      primaryTerms: [],
      expandedGroups: [],
    }
  }

  /** @type {Array<{ term: string, isBigram: boolean, isStop: boolean }>} */
  const candidates = []

  // 0. Mixed CJK+digit lexicon terms (e.g. "黄金前3秒", "前3秒").
  let maskedNormalized = normalized
  const mixedMatches = []
  for (const term of MIXED_LEXICON_TERMS) {
    if (maskedNormalized.includes(term)) {
      mixedMatches.push(term)
      candidates.push({ term, isBigram: false, isStop: SOFT_STOP_TERMS.has(term) })
      maskedNormalized = maskedNormalized.split(term).join(' ')
    }
  }

  // 1. ASCII / alphanumeric tokens (preserving hyphenated forms like "3d", "try-on", "sci-fi").
  // Preserve single-character queries when the entire normalized query is 1 char (e.g. "a").
  const isSingleCharQuery = normalized.length === 1
  for (const match of maskedNormalized.matchAll(ASCII_TOKEN_RE)) {
    const token = match[0]
    if (!token) continue
    if (token.length === 1 && !/^[0-9]$/.test(token) && !isSingleCharQuery) continue
    candidates.push({ term: token, isBigram: false, isStop: SOFT_STOP_TERMS.has(token) })
  }

  // 2. CJK runs: extract dictionary terms FIRST, mask covered spans on the whole run
  // BEFORE splitting on stop-chars so words like "应用"/"耐用"/"高饱和" stay intact.
  for (const match of maskedNormalized.matchAll(HAS_CJK_RE)) {
    const run = match[0]
    if (!run) continue

    const lexMatches = extractCjkLexiconMatches(run)
    for (const term of lexMatches) {
      candidates.push({ term, isBigram: false, isStop: SOFT_STOP_TERMS.has(term) })
    }

    const uncoveredChunks = maskLexiconSpans(run, lexMatches)
    for (const chunk of uncoveredChunks) {
      const parts = chunk.split(CJK_SPLIT_RE).filter(Boolean)
      for (const seg of parts) {
        if (seg.length <= 6 && seg.length >= 2) {
          candidates.push({ term: seg, isBigram: false, isStop: SOFT_STOP_TERMS.has(seg) })
        }
        if (seg.length >= 3) {
          for (const gram of extractCjkBigrams(seg)) {
            if (!lexMatches.includes(gram)) {
              candidates.push({ term: gram, isBigram: true, isStop: SOFT_STOP_TERMS.has(gram) })
            }
          }
        } else if (seg.length === 1 && lexMatches.length === 0 && mixedMatches.length === 0 && uncoveredChunks.length === 1 && parts.length === 1) {
          candidates.push({ term: seg, isBigram: false, isStop: false })
        }
      }
    }
  }

  // Deduplicate keeping non-bigram over bigram for identical strings.
  /** @type {Map<string, { term: string, isBigram: boolean, isStop: boolean }>} */
  const deduped = new Map()
  for (const item of candidates) {
    const existing = deduped.get(item.term)
    if (!existing || (existing.isBigram && !item.isBigram)) {
      deduped.set(item.term, item)
    }
  }

  const allEntries = [...deduped.values()]
  const hasContentTerms = allEntries.some((entry) => !entry.isStop && !entry.isBigram)
  const effectiveEntries = hasContentTerms
    ? allEntries.filter((entry) => !entry.isStop)
    : allEntries

  // If strong non-bigram lexicon terms exist, drop raw bigrams that are pure substrings
  // of a matched lexicon term so they don't add noisy cross-boundary matches.
  const lexiconMatched = effectiveEntries.filter((e) => !e.isBigram && SYNONYM_INDEX.has(e.term)).map((e) => e.term)
  const finalEntries = effectiveEntries.filter((entry) => {
    if (!entry.isBigram) return true
    if (lexiconMatched.some((lex) => lex.includes(entry.term))) return false
    return true
  })

  // Also expand exact full-phrase synonym lookup when the entire query is a lexicon entry.
  const expandedGroups = finalEntries.map((entry) => {
    const synSet = SYNONYM_INDEX.get(entry.term)
    const synonyms = synSet ? uniqueStrings([...synSet]) : []
    return {
      term: entry.term,
      synonyms,
      isBigram: entry.isBigram,
    }
  })

  // Avoid duplicate synonym groups that refer to the exact same cluster ONLY when one term is
  // a shorter bigram; keep distinct explicit user terms so coverage rewards multi-intent queries.
  return {
    raw,
    normalized,
    primaryTerms: finalEntries.map((entry) => entry.term),
    expandedGroups,
  }
}

const PURE_UNIT_TOKEN_RE = /^\d+(?:s|ms|min|h|m|cm|mm|kg|g|ml|l)$/i
const ALPHABETIC_FALLBACK_RE = /^[a-z][a-z -]*$/
const EXPLICIT_ASCII_KEYWORD_RE = /^(?=.*[a-z])[a-z0-9][a-z0-9-]*$/

/**
 * Return a single canonical English umbrella query for a Chinese query (ignoring
 * pure numeric duration/unit prefixes such as `15s`) so remote cloud endpoints
 * without local synonym tables can retry once on zero hits.
 * Returns `''` when blank, non-CJK, carrying an explicit ASCII/model keyword
 * (e.g. `skincare`, `iphone15`, `spf50`, `3d`), or unmatched.
 * @param {unknown} query
 * @returns {string}
 */
export function getBilingualFallbackQuery(query) {
  const normalized = normalizeSearchText(query)
  if (!normalized || !CJK_RE.test(normalized)) return ''
  const parsed = tokenizeBilingualQuery(normalized)
  const hasExplicitAsciiKeyword = parsed.primaryTerms.some(
    (term) => !CJK_RE.test(term)
      && term.length >= 2
      && EXPLICIT_ASCII_KEYWORD_RE.test(term)
      && !PURE_UNIT_TOKEN_RE.test(term)
      && !SOFT_STOP_TERMS.has(term),
  )
  if (hasExplicitAsciiKeyword) return ''
  for (const group of parsed.expandedGroups) {
    if (group.isBigram) continue
    const explicit = FALLBACK_TERM_MAP.get(group.term)
    if (explicit) return explicit
  }
  for (const group of parsed.expandedGroups) {
    if (group.isBigram || !Array.isArray(group.synonyms)) continue
    const asciiPeer = group.synonyms.find((syn) => !CJK_RE.test(syn) && syn.length >= 3 && ALPHABETIC_FALLBACK_RE.test(syn))
    if (asciiPeer) return asciiPeer
  }
  return ''
}

/**
 * Score a single item against a parsed query (or raw query string).
 * @param {Array<{ text?: unknown, weight?: number }>} fields
 * @param {ReturnType<typeof tokenizeBilingualQuery> | string} parsedOrRaw
 * @returns {{ score: number, matchedTerms: string[] }}
 */
export function scoreCatalogItem(fields, parsedOrRaw) {
  const parsed = typeof parsedOrRaw === 'string' ? tokenizeBilingualQuery(parsedOrRaw) : parsedOrRaw
  if (!parsed || !parsed.normalized) {
    return { score: 0, matchedTerms: [] }
  }

  const normalizedFields = []
  for (const field of Array.isArray(fields) ? fields : []) {
    const text = normalizeSearchText(field?.text)
    if (!text) continue
    const weight = Number.isFinite(field?.weight) && field.weight > 0 ? field.weight : 1
    normalizedFields.push({ text, weight })
  }
  if (normalizedFields.length === 0) {
    return { score: 0, matchedTerms: [] }
  }

  let score = 0
  const matchedTerms = []

  const shortDirectAscii = parsed.normalized.length <= 2 && !CJK_RE.test(parsed.normalized)

  // 1. Exact full-phrase match bonus (highest signal).
  let maxPhraseBonus = 0
  for (const field of normalizedFields) {
    if (matchesTermInText(field.text, parsed.normalized, { allowShortSubstring: shortDirectAscii })) {
      const bonus = 12 * field.weight
      if (bonus > maxPhraseBonus) maxPhraseBonus = bonus
    }
  }
  if (maxPhraseBonus > 0) {
    score += maxPhraseBonus
  }

  // 2. Per-group best match (direct match beats synonym match; synonym-only fallback
  // credit is capped once per synonym cluster per item so sibling terms don't inflate score).
  let matchedGroupCount = 0
  let matchedPrimaryCount = 0
  let totalPrimaryCount = 0
  let matchedLexiconGroup = false
  const seenMatchedClusters = new Set()
  const usedSynonymClusters = new Set()

  for (const group of parsed.expandedGroups) {
    if (!group.isBigram) totalPrimaryCount += 1
    const termWeight = group.isBigram ? 0.45 : 1.0
    const clusterIds = SYNONYM_CLUSTERS.get(group.term)
    let bestGroupScore = 0
    let matchedDirect = false
    let matchedLabel = ''

    for (const field of normalizedFields) {
      if (matchesTermInText(field.text, group.term, { allowShortSubstring: shortDirectAscii })) {
        const directScore = 4 * field.weight * termWeight
        if (directScore > bestGroupScore) {
          bestGroupScore = directScore
          matchedDirect = true
          matchedLabel = group.term
        }
      } else if (group.synonyms.length > 0) {
        for (const syn of group.synonyms) {
          if (matchesTermInText(field.text, syn, { exactWord: true })) {
            const synScore = 2.2 * field.weight * termWeight
            if (synScore > bestGroupScore) {
              bestGroupScore = synScore
              matchedDirect = false
              matchedLabel = group.term
            }
            break
          }
        }
      }
    }

    if (bestGroupScore > 0) {
      if (!matchedDirect && clusterIds) {
        const alreadyUsed = [...clusterIds].every((cid) => usedSynonymClusters.has(cid))
        if (alreadyUsed) {
          continue
        }
        for (const cid of clusterIds) usedSynonymClusters.add(cid)
      }
      score += bestGroupScore
      if (!seenMatchedClusters.has(matchedLabel)) {
        seenMatchedClusters.add(matchedLabel)
        matchedTerms.push(matchedLabel)
      }
      if (!group.isBigram) {
        matchedPrimaryCount += 1
        matchedGroupCount += 1
        if (group.synonyms.length > 0) matchedLexiconGroup = true
      } else if (matchedDirect) {
        matchedGroupCount += 1
      }
    }
  }

  // 3. Multi-term coverage & full-coverage bonuses.
  if (matchedGroupCount >= 2) {
    score += matchedGroupCount * 3.5
  }
  if (totalPrimaryCount > 0 && matchedPrimaryCount === totalPrimaryCount && (totalPrimaryCount >= 2 || matchedLexiconGroup)) {
    score += 6
  }

  return {
    score: Math.round(score * 100) / 100,
    matchedTerms,
  }
}

/**
 * Filter and rank an array of items against a bilingual query.
 * When query is blank, returns all items wrapped with `score: 0` preserving order
 * (or sorted by `tieBreaker` if supplied).
 * @template T
 * @param {readonly T[]} items
 * @param {unknown} query
 * @param {{
 *   getFields: (item: T) => Array<{ text?: unknown, weight?: number }>,
 *   extraScore?: (item: T, parsed: ReturnType<typeof tokenizeBilingualQuery>) => number,
 *   tieBreaker?: (a: T, b: T) => number,
 *   minScore?: number,
 * }} options
 * @returns {Array<{ item: T, score: number, matchedTerms: string[] }>}
 */
export function rankCatalogItems(items, query, options) {
  const list = Array.isArray(items) ? items : []
  const getFields = options?.getFields
  const extraScore = typeof options?.extraScore === 'function' ? options.extraScore : null
  const tieBreaker = typeof options?.tieBreaker === 'function' ? options.tieBreaker : null
  const minScore = Number.isFinite(options?.minScore) ? options.minScore : 1

  const rawTrimmed = typeof query === 'string' ? query.trim() : String(query ?? '').trim()
  if (!rawTrimmed) {
    const out = list.map((item) => ({ item, score: 0, matchedTerms: [] }))
    if (tieBreaker) out.sort((a, b) => tieBreaker(a.item, b.item))
    return out
  }

  const parsed = tokenizeBilingualQuery(rawTrimmed)
  if (!parsed.normalized) {
    // Non-empty punctuation/symbol-only queries must not silently match the entire catalog.
    return []
  }

  const scored = []
  for (let idx = 0; idx < list.length; idx += 1) {
    const item = list[idx]
    const fields = typeof getFields === 'function' ? getFields(item) : []
    const base = scoreCatalogItem(fields, parsed)
    const bonus = extraScore ? Number(extraScore(item, parsed)) || 0 : 0
    const totalScore = Math.round((base.score + bonus) * 100) / 100
    if (totalScore >= minScore) {
      scored.push({ item, score: totalScore, matchedTerms: base.matchedTerms, idx })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (tieBreaker) {
      const tb = tieBreaker(a.item, b.item)
      if (tb !== 0) return tb
    }
    return a.idx - b.idx
  })

  return scored.map(({ item, score, matchedTerms }) => ({ item, score, matchedTerms }))
}

/**
 * Compute sorted facet counts from items using named extractor functions.
 * @template T
 * @param {readonly T[]} items
 * @param {Record<string, (item: T) => string | string[] | null | undefined>} extractors
 * @returns {Record<string, Array<{ id: string, count: number }>>}
 */
export function buildFacetCounts(items, extractors) {
  const list = Array.isArray(items) ? items : []
  /** @type {Record<string, Array<{ id: string, count: number }>>} */
  const result = {}
  for (const [key, extractor] of Object.entries(extractors || {})) {
    if (typeof extractor !== 'function') continue
    /** @type {Map<string, number>} */
    const counts = new Map()
    for (const item of list) {
      const extracted = extractor(item)
      const values = Array.isArray(extracted) ? extracted : [extracted]
      const seenPerItem = new Set()
      for (const rawVal of values) {
        const val = typeof rawVal === 'string' ? rawVal.trim() : ''
        if (!val || seenPerItem.has(val)) continue
        seenPerItem.add(val)
        counts.set(val, (counts.get(val) || 0) + 1)
      }
    }
    result[key] = [...counts.entries()]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => (b.count - a.count) || a.id.localeCompare(b.id))
  }
  return result
}
