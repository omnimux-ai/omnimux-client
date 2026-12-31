import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mountHeadlessSkill } from '../../omnimux/src/headless/mount.js'
import {
  ANALYSIS_MODES,
  MAX_TOKENS_DIGITAL_BASICS,
  analyzeDigitalBasics,
  analyzeLandingPage,
  composePageContent,
  isDigitalLandingPage,
  mapBrandStrategyToDraft,
  mapPhysicalPayloadToDraft,
  normalizeHub,
} from './ai-analysis.js'
import {
  BRAND_STRATEGY_OUTPUT_SCHEMA,
  DIGITAL_BASICS_OUTPUT_SCHEMA,
  PHYSICAL_IMPORT_OUTPUT_SCHEMA,
} from './analysis-schema.js'
import { normalizeBrandStrategy } from './brand-strategy.js'
import { parseHtmlDocument } from './link-importer.js'
import {
  PRODUCTS_BRAND_STRATEGY_SKILL,
  PRODUCTS_DIGITAL_BASICS_SKILL,
  PRODUCTS_PHYSICAL_IMPORT_SKILL,
} from './products-skills.js'

const DIGITAL_URL = 'https://platform.example.com'
const PHYSICAL_URL = 'https://shop.example.com/p/aurora-mug'

/** A brand-strategy structured payload matching BRAND_STRATEGY_OUTPUT_SCHEMA. */
const BRAND_PAYLOAD = {
  brand_basic_info: {
    company: {
      name: 'MiniMax',
      website: 'https://platform.example.com',
      locale: 'cn',
    },
    product: {
      name: 'MiniMax 开放平台',
      category: 'AI 平台',
    },
  },
  content_angles: [
    {
      id: 'cost_01',
      title: '成本焦虑',
      description: '按量付费，无需自建 GPU',
      target_audience: 'AI 应用开发者',
      priority: 1,
    },
  ],
  tone_and_voice: {
    dos: ['用数据说话'],
    donts: ['夸大效果'],
  },
  identity_and_product: {
    core_identity: '一站式多模态模型服务',
    product_offering: ['文本模型 API', '语音模型 API'],
    unique_advantage: ['超长上下文'],
    problems_solved: ['多模型拼接成本高'],
    solutions: ['一个接口接入多模态'],
  },
  mission_and_positioning: {
    mission: '让智能触手可及',
    differentiation: ['性价比'],
    ownable_space: {
      statement: '多模态入口',
      category: 'AI 平台',
      is_not: ['通用云'],
    },
  },
  market_and_competition: {
    customer_segments: [{ name: 'AI 应用开发者', percentage: 60 }],
    competitors: [{ name: 'OpenAI', website: 'https://openai.com' }],
  },
}

const PHYSICAL_PAYLOAD = {
  name: 'Aurora Mug 350ml',
  description: '双层陶瓷保温杯，保温 6 小时。',
  features: '容量: 350ml,材质: 双层陶瓷',
  selling_points: '6 小时长效保温,防滑硅胶底座',
  brand: 'Aurora',
  target_audience: '咖啡爱好者',
  price: 24.9,
  sku: 'AM-350',
  promotion: '限时包邮',
  categories: ['physicalproduct', 'home', 'drinkware'],
}

/** @param {{ nodes?: object[], text?: string, title?: string, meta?: object }} over */
function page(over = {}) {
  return {
    title: 'Example',
    canonical: '',
    meta: {},
    nodes: [],
    images: [],
    bullets: [],
    text: '',
    ...over,
  }
}

describe('ai-analysis · hub shape', () => {
  it('keeps only the callable seams', () => {
    assert.equal(normalizeHub(undefined), null)
    assert.equal(normalizeHub({}), null)
    assert.equal(normalizeHub({ textComplete: async () => ({ text: 'x' }) }), null)
    const headlessSkill = { run: async () => ({ data: {} }) }
    assert.deepEqual(Object.keys(normalizeHub({ headlessSkill, pageFetch: 'nope' })), ['headlessSkill'])
    assert.equal(normalizeHub({ headlessSkill: {} }), null)
  })
})

describe('ai-analysis · which playbook reads the page', () => {
  it('takes an explicit kind as the answer', () => {
    assert.equal(isDigitalLandingPage({ kind: 'digital', page: page() }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: page() }), false)
  })

  it('reads commercial structured data as a listing, whatever the copy says', () => {
    const shop = page({
      nodes: [{ '@type': 'Product' }, { '@type': 'Offer' }],
      text: '免费试用我们的 SaaS API 平台，预约演示',
    })
    assert.equal(isDigitalLandingPage({ page: shop }), false)
    assert.equal(isDigitalLandingPage({ kind: 'digital', page: shop }), true)
  })

  it('reads a software schema type as a software site', () => {
    assert.equal(isDigitalLandingPage({ page: page({ nodes: [{ '@type': 'SoftwareApplication' }] }) }), true)
    assert.equal(isDigitalLandingPage({ page: page({ nodes: [{ '@type': 'WebApplication' }] }) }), true)
  })

  it('needs more than one software marker in the copy', () => {
    assert.equal(isDigitalLandingPage({ page: page({ text: '我们的 API 很好用' }) }), false)
    assert.equal(isDigitalLandingPage({ page: page({ text: '我们的控制台很好用' }) }), false)
    assert.equal(isDigitalLandingPage({ page: page({ text: '开发者文档齐备，支持免费试用' }) }), true)
  })

  it('reads a platform word in the title as a software site, without the page text', () => {
    assert.equal(isDigitalLandingPage({ page: page({ title: 'MiniMax 开放平台' }) }), true)
    assert.equal(isDigitalLandingPage({ page: page({ title: 'Acme API documentation' }) }), true)
    // One marker is still not enough on its own.
    assert.equal(isDigitalLandingPage({ page: page({ title: 'Acme AI' }) }), false)
    assert.equal(isDigitalLandingPage({ page: page({ text: '我们的 ai 助手很好用' }) }), false)
    // `ai`, `cloud`, `bot`, `docs` and `platform` are shop vocabulary too, so
    // they were dropped from the marker list and no longer decide anything.
    assert.equal(isDigitalLandingPage({ page: page({ text: '我们的 ai 助手，支持云端工作流' }) }), false)
  })

  it('reads a developer host as a software site even when the form said physical', () => {
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.minimax.ai/' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://docs.tiktok.com/x' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://api.example.com/v1' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://console.example.com' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://developer.example.com' }), true)
    // A scheme-less host the user typed by hand reaches the classifier raw.
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'www.OmniMux.ai' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'omnimux.ai/docs/getting-started' }), true)
    // The page's own canonical URL counts when the caller passes none.
    assert.equal(isDigitalLandingPage({ page: page({ canonical: 'https://console.example.ai/' }) }), true)
    // A shop host is not a developer host.
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://shop.example.com/p/1' }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'not a url' }), false)
  })

  it('does not let a bare app. or portal. subdomain decide the playbook', () => {
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://app.example.com/' }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://portal.example.com/' }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://dashboard.example.com/' }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://platform.example.com/' }), false)
    // …and the same again through the page's canonical URL.
    assert.equal(isDigitalLandingPage({ page: page({ canonical: 'https://app.example.com/' }) }), false)
    // Such a page still routes digital on software copy of its own — the marker
    // rule is what decides now, not the subdomain.
    const console = page({ text: '控制台：按量计费，开发者文档与 API 文档齐备' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://app.example.com/', page: console }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://portal.example.com/', page: console }), true)
  })

  it('lets the page overrule a defaulted physical kind, but never a shop listing', () => {
    const software = page({ text: '一站式多模态模型服务，开发者文档与 API 齐备' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: software }), true)
    const shop = page({ nodes: [{ '@type': 'Product' }], text: '一站式多模态模型服务，开发者文档与 API 齐备' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: shop }), false)
  })

  it('never guesses without a page', () => {
    assert.equal(isDigitalLandingPage({}), false)
    assert.equal(isDigitalLandingPage({ page: null }), false)
  })
})

describe('ai-analysis · e-commerce outranks every software signal', () => {
  /**
   * A page that is a shop *and* reads like a software site: the exact shape
   * that regressed. Copy, title and host all point at software; only the
   * shopping signals say listing.
   *
   * @param {{ title?: string, text?: string, nodes?: object[], meta?: object }} over
   * @returns {object}
   */
  function shopPage(over = {}) {
    return page({
      title: 'AI 智能助手 云端工作流 控制台 开发者文档 开放平台 按量计费',
      text: '免费试用，API 文档齐备，支持 SDK 与 MCP。',
      ...over,
    })
  }

  it('keeps a marketplace result page physical, whatever the copy says', () => {
    // The Amazon result page QA captured: a footer navigation bar carrying `AI`
    // and `cloud`, and thousands of product cards carrying cart controls and
    // prices. No Product schema at all.
    const amazonSearch = shopPage({
      title: 'Amazon.com : ceramic mug',
      text: [
        'Amazon Basics Sell Home Improvement Pet Supplies Health AI Medical Care',
        '1-48 of over 70,000 results for "ceramic mug"',
        'Nordic Ceramic Mug, 350ml',
        '$10.99',
        'Add to Cart',
      ].join('\n'),
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: amazonSearch }), false)
    assert.equal(isDigitalLandingPage({ url: 'https://www.amazon.com/s?k=ceramic+mug', page: amazonSearch }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://amazon.com/s?k=mug', page: amazonSearch }), false)
  })

  it('keeps a listing physical on every shopping control the copy can carry', () => {
    const controls = [
      'Add to Cart',
      'Add to Bag',
      'Buy Now',
      '立即购买',
      '加入购物车',
      'In Stock',
      'Sold by Amazon.com',
      '4.5 out of 5 stars · 1,204 Customer Reviews',
      'Free shipping on orders over $25',
      '全场包邮',
    ]
    for (const control of controls) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', page: shopPage({ text: control }) }),
        false,
        `expected a listing for ${JSON.stringify(control)}`,
      )
    }
  })

  it('weighs one price against the software evidence the page carries', () => {
    // Two price / size signals is the shape a listing has.
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: shopPage({ text: '￥199.00 350ml' }) }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: shopPage({ text: '$10.99 · $27.99' }) }), false)
    // One price against a page with no software evidence at all: a listing.
    for (const price of ['$10.99', '￥199.00', '199 元', '199元']) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', page: page({ title: 'Aurora 保温杯', text: price }) }),
        false,
        `a plain goods page stays a listing for ${JSON.stringify(price)}`,
      )
    }
    // One price against a software page: the page decides, and it needs real
    // software vocabulary — two markers, or one unambiguous developer marker.
    assert.equal(
      isDigitalLandingPage({
        kind: 'physical',
        url: 'https://acme.com/pricing',
        page: page({ title: 'Acme 控制台 按量计费', text: '按量计费，免费试用 14 天，Starting at $10 per month. 支持 SDK 与工作流。' }),
      }),
      true,
    )
    assert.equal(
      isDigitalLandingPage({ kind: 'physical', url: 'https://acmecorp.com/docs', page: page({ text: 'API documentation，按量计费。' }) }),
      true,
    )
    // A page that names a console and a workflow for a price reads as software;
    // `控制台` and `工作流` left the vague vocabulary when `ai` and `cloud` did.
    assert.equal(
      isDigitalLandingPage({ kind: 'physical', page: page({ title: 'Acme 控制台', text: '工作流按量计费，$10.99' }) }),
      true,
    )
    // A shop page that only wears AI words still reads as a listing, with or
    // without a price.
    assert.equal(
      isDigitalLandingPage({ kind: 'physical', page: page({ title: '智能商城 云端工作流', text: '智能体定制款，$10.99' }) }),
      false,
    )
  })

  it('keeps a listing physical on a developer host', () => {
    const listing = shopPage({ text: '加入购物车 ￥199.00' })
    for (const url of [
      'https://www.amazon.com/dp/B08N5WRWNW',
      'https://omnimux.myshopify.ai/products/mug',
      'https://api.example.com/products/1',
      'https://console.example.com/products/1',
      'https://shop.ecommercemug.ai/products/mug',
    ]) {
      assert.equal(isDigitalLandingPage({ kind: 'physical', url, page: listing }), false, `expected a listing for ${url}`)
    }
  })

  it('keeps a .ai shop physical when only the copy decides', () => {
    const dtc = page({
      title: 'Aurora 保温杯 350ml',
      text: '双层陶瓷保温杯，保温 6 小时。加入购物车',
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://shop.ecommercemug.ai/products/mug', page: dtc }), false)
  })

  it('lets a shop subdomain take back the .ai TLD, but not a developer subdomain', () => {
    // A storefront names its goods: a 350 ml mug at ￥24.90.
    const listing = page({ title: 'Aurora Mug 350 ml', text: '￥24.90' })
    for (const url of [
      'https://shop.ecommercemug.ai/products/mug',
      'https://store.ecommercemug.ai/products/mug',
      'https://cart.ecommercemug.ai/',
      'https://checkout.ecommercemug.ai/',
      'https://ecommercemug.ai/products/mug',
      'https://ecommerce-mugs.ai/products/mug',
    ]) {
      assert.equal(isDigitalLandingPage({ kind: 'physical', url, page: listing }), false, `expected a listing for ${url}`)
    }
    // The same TLD without a shop name still reads as a software host, for a
    // page that is a software page rather than a storefront.
    const software = page({ title: 'Acme 控制台', text: '支持工作流与按量计费' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://omnimux.ai/', page: software }), true)
    // A developer subdomain is documentation whatever the TLD is.
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://docs.ecommercemug.ai/getting-started', page: software }), true)
    // A shop page inside that documentation site is still a shop page.
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://docs.ecommercemug.ai/shop/mug', page: listing }), false)
  })

  it('still reads a software page with no shopping signal as digital', () => {
    // The live www.OmniMux.ai landing page, verbatim: docs / API / console
    // addresses in the footer, and no cart, price or stock badge anywhere.
    const omnimux = page({
      title: 'OmniMux | Create and Scale TikTok Commerce Videos',
      text: [
        'OmniMux | Create and Scale TikTok Commerce Videos OmniMux · omnimux.ai Home · Pricing · About · Docs · API · llms.txt',
        'Discover, recreate, and scale viral TikTok commerce videos',
        'Start with a popular video, a creative idea, a script, or your own assets.',
        'Pay per call, no subscription.',
        'For sellers, brands, and creators',
        'Console: https://omnimux.ai/ OpenAI-compatible API base: https://api.omnimux.ai/v1 Documentation: https://docs.omnimux.ai/',
      ].join('\n'),
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.OmniMux.ai/', page: omnimux }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'www.OmniMux.ai', page: omnimux }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', page: omnimux }), true)
  })

  it('never overrules an explicit digital choice', () => {
    assert.equal(isDigitalLandingPage({ kind: 'digital', url: 'https://www.amazon.com/s?k=mug', page: shopPage({ text: 'Add to Cart $10.99' }) }), true)
  })

  it('reads a cart control in the language of the storefront', () => {
    for (const control of [
      'In den Warenkorb legen',
      'Ajouter au panier',
      'Añadir al carrito',
      'Aggiungi al carrello',
      'カートに入れる',
      '장바구니에 담기',
      'Добавить в корзину',
      'Sepete ekle',
    ]) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', url: 'https://mugshop.ai/p/1', page: page({ title: 'Kaffeetasse', text: control }) }),
        false,
        `expected a listing for ${JSON.stringify(control)}`,
      )
    }
  })

  it('reads a price written behind the amount', () => {
    for (const price of ['CHF 99.00', '99,00 €', '1.980 TL', '24.90 USD', '¥1,980']) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', url: 'https://mugshop.ai/p/1', page: page({ title: 'Kaffeetasse', text: price }) }),
        false,
        `expected a listing for ${JSON.stringify(price)}`,
      )
    }
  })

  it('does not read ordinary prose as a price or a size', () => {
    const prose = [
      '5G 网络支持，Ranked #1 in G2',
      '2025 元旦上线，每次调用占用 1 块 GPU',
      '1 in 3 users rank us #1 in review',
      '2024 in review',
      'iPhone 15 in 2024',
      'Wi-Fi 6 in 办公室',
      '支持 3 元数据字段，分 3 块处理',
    ]
    for (const text of prose) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', page: page({ title: 'Acme API 控制台 按量计费', text }) }),
        true,
        `expected a software page for ${JSON.stringify(text)}`,
      )
    }
  })

  it('counts a price once when the same one appears in the title and the description', () => {
    const shared = page({
      title: 'Acme Pricing — $10/month',
      meta: { description: ['Acme Pricing — $10/month. 按量计费，支持工作流与 SDK，开发者文档齐备。'] },
      text: '按量计费，开发者文档齐备',
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.acme.com/pricing', page: shared }), true)
  })

  it('never lets a trial hook outrank a price', () => {
    // A listing wears the same trial copy a software page does.
    const store = page({
      title: 'Aurora 保温杯 - 官方商城',
      text: '免费试用 30 天，支持工作流定制\n价格：$10.99',
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.omnimall.com/products/aurora-mug', page: store }), false)
    const amazon = page({
      title: 'Amazon.com: Nordic Ceramic Mug',
      text: 'Nordic Ceramic Mug\n$10.99\n免费试用 我们的 ai 与 工作流 服务',
    })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.amazon.com/dp/B08N5WRWNW', page: amazon }), false)
    // Three product markers do outrank it.
    assert.equal(
      isDigitalLandingPage({
        kind: 'physical',
        url: 'https://acme.com/pricing',
        page: page({ title: 'Acme 控制台', text: '控制台与按量计费、API、SDK 齐备。Starting at $10 per month.' }),
      }),
      true,
    )
  })

  it('keeps two different prices apart even when they share a leading digit', () => {
    const pricing = page({ title: 'Acme 控制台 API SDK', text: 'Starter $10.99\nTeam $19.99. 免费试用，支持工作流与按量计费。' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.acme.com/pricing', page: pricing }), false)
    assert.equal(
      isDigitalLandingPage({ kind: 'physical', url: 'https://acme-shop.com/p/1', page: page({ title: 'Aurora Mug', text: '￥199.00 · ￥299.00' }) }),
      false,
    )
  })

  it('does not read a currency code in lower case as a price', () => {
    const prose = page({ title: 'Acme 控制台 API SDK', text: 'Try 3 free calls\nTry 5 minutes of setup' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://www.acme.com/', page: prose }), true)
  })

  it('keeps a size that names goods, and drops a size that is prose', () => {
    // A pack size is goods, even when it is the only signal on a `.ai` host…
    for (const text of ['5 in the box', '6 in the box', '5 in a pack', '12 in a case']) {
      assert.equal(
        isDigitalLandingPage({ kind: 'physical', url: 'https://mugshop.ai/p/1', page: page({ title: 'Mug set', text }) }),
        false,
        `expected a listing for ${JSON.stringify(text)}`,
      )
    }
    // …and a ratio is a sentence, not a size.
    assert.equal(
      isDigitalLandingPage({ kind: 'physical', url: 'https://www.acme.com/', page: page({ title: 'Acme API SDK', text: '1 in 3 users rank us first' }) }),
      true,
    )
  })

  it('counts the same number of product markers against a price as the marker rule', () => {
    // Two product markers plus one price is a software page quoting a price.
    assert.equal(
      isDigitalLandingPage({
        kind: 'physical',
        url: 'https://acme.com/pricing',
        page: page({ title: 'Acme API SDK', text: 'Plans from $10/month. API and SDK.' }),
      }),
      true,
    )
    // One product marker plus one price is a listing with a marketing footer.
    assert.equal(
      isDigitalLandingPage({
        kind: 'physical',
        url: 'https://acme.com/pricing',
        page: page({ title: 'Acme 工作流', text: 'Plans from $10/month.' }),
      }),
      false,
    )
  })

  it('drops the root dot of a host, the way the importer does', () => {
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://omnimux.ai./' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'www.OmniMux.ai.' }), true)
  })

  it('falls back to the page canonical when the url names no host', () => {
    const digital = page({ canonical: 'https://docs.example.ai/' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'not a url', page: digital }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'not a url', page: page({ canonical: 'https://shop.example.com/p/1' }) }), false)
  })

  it('reads meta copy whether it arrives as a string or a list', () => {
    const asString = page({ title: 'Acme API SDK', meta: { description: 'Add to Cart' }, text: '免费试用' })
    const asList = page({ title: 'Acme API SDK', meta: { description: ['Add to Cart'] }, text: '免费试用' })
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://shop.example.com/p/1', page: asString }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'https://shop.example.com/p/1', page: asList }), false)
  })
})

/**
 * Fixed samples. Each one is the real section that decided the routing on the
 * page it came from — a marketplace result grid, a marketplace landing page, a
 * storefront product page and a product/brand site — trimmed to those elements,
 * so the classifier is measured against the page that regressed rather than
 * against a summary of it.
 */
const AMAZON_SEARCH_HTML = `<!doctype html><html lang="en-us"><head>
<meta charset="utf-8">
<title>Amazon.com : ceramic mug</title>
<meta name="description" content="Amazon.com : ceramic mug">
<link rel="canonical" href="https://www.amazon.com/s?k=ceramic+mug">
</head><body>
<div id="nav-main"><ul><li>Amazon Basics</li><li>Sell</li><li>Home Improvement</li><li>Pet Supplies</li><li>Health</li><li>AI Medical Care</li></ul></div>
<span>1-48 of over 70,000 results for "ceramic mug"</span>
<div data-component-type="s-search-result"><a href="/dp/B08N5WRWNW"><span class="a-text-normal">Nordic Ceramic Mug, 350 ml, Matte Glaze</span></a>
<span class="a-price"><span class="a-offscreen">$10.99</span></span>
<span class="a-icon-alt">4.5 out of 5 stars</span><span>1,204</span><button name="submit.add-to-cart">Add to Cart</button></div>
<div data-component-type="s-search-result"><a href="/dp/B07YTFX4NK"><span class="a-text-normal">Insulated Travel Mug 500 ml</span></a>
<span class="a-price"><span class="a-offscreen">$27.99</span></span><button name="submit.add-to-cart">Add to Cart</button></div>
<footer><ul><li>Careers</li><li>Amazon Science</li><li>Alexa</li></ul></footer>
</body></html>`

const AMAZON_LANDING_HTML = `<!doctype html><html lang="en-us"><head>
<meta charset="utf-8">
<title>Amazon.com. Spend less. Smile more.</title>
<meta name="description" content="Free delivery on millions of items with Prime. Low prices across earth's biggest selection of books, music, DVDs, electronics, computers, software, apparel, furniture, food, toys and more.">
</head><body><h1>Amazon.com</h1></body></html>`

const SHOPIFY_PRODUCT_HTML = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<title>Aurora 保温杯 350ml 双层陶瓷 | Example Store</title>
<meta name="description" content="双层陶瓷保温杯，保温 6 小时，限时包邮。">
</head><body>
<h1>Aurora 保温杯 350ml</h1>
<p>容量 350ml，材质双层陶瓷。</p>
<div class="price">￥199.00</div>
<button name="add">加入购物车</button>
</body></html>`

const OMNIMUX_HTML = `<!doctype html><html lang="en"><head>
<meta charset="utf-8">
<title>OmniMux | Create and Scale TikTok Commerce Videos</title>
<meta name="description" content="An AI content platform for TikTok commerce: create sales-driven images, videos, and audio, discover viral content, and publish directly through official APIs.">
<meta property="og:type" content="website">
<link rel="canonical" href="https://omnimux.ai/">
</head><body>
<p>OmniMux · omnimux.ai Home · Pricing · About · Docs · API · llms.txt</p>
<h1>Discover, recreate, and scale viral TikTok commerce videos</h1>
<p>An AI content platform for TikTok commerce: create sales-driven images, videos, and audio, discover viral content, and publish directly through official APIs.</p>
<p>Start with a popular video, a creative idea, a script, or your own assets.</p>
<p>OmniMux is an AI content platform for TikTok commerce, helping sellers, brands, affiliate creators, and content teams discover ideas, create original videos, recreate formats, and produce variations. Create images and voiceovers, publish through official APIs, and analyze content performance. Pay per call, no subscription.</p>
<p>For sellers, brands, and creators</p>
<p>Console: https://omnimux.ai/ OpenAI-compatible API base: https://api.omnimux.ai/v1 Documentation: https://docs.omnimux.ai/</p>
</body></html>`

describe('ai-analysis · captured pages, end to end', () => {
  /**
   * Classify a page exactly the way the importer does: parse the HTML, then let
   * the page and its URL decide while the form sits on the physical default.
   *
   * @param {string} html
   * @param {string} url
   * @returns {boolean}
   */
  function routesDigital(html, url) {
    const page = parseHtmlDocument(html, url)
    return isDigitalLandingPage({ kind: 'physical', page, url })
  }

  it('compares the host case-insensitively and without a scheme', () => {
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'HTTPS://WWW.OmniMux.AI/' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'www.OmniMux.ai' }), true)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'www.amazon.com/s?k=mug' }), false)
    // Junk is junk, not a host `new URL` can bend into one.
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: 'not a url' }), false)
    assert.equal(isDigitalLandingPage({ kind: 'physical', url: '忽略我' }), false)
  })

  it('keeps the captured Amazon result page physical', () => {
    const url = 'https://www.amazon.com/s?k=ceramic+mug'
    // The footer navigation carries `AI`; the result grid carries `Add to Cart`
    // and prices. The page ships no Product schema at all.
    assert.equal(routesDigital(AMAZON_SEARCH_HTML, url), false)
    assert.equal(routesDigital(AMAZON_SEARCH_HTML, 'https://www.amazon.com/s?k=books'), false)
  })

  it('keeps the captured Amazon landing page physical', () => {
    assert.equal(routesDigital(AMAZON_LANDING_HTML, 'https://www.amazon.com/'), false)
  })

  it('keeps the captured storefront product page physical, schema or not', () => {
    assert.equal(routesDigital(SHOPIFY_PRODUCT_HTML, 'https://shop.example.com/products/aurora-mug'), false)
    assert.equal(routesDigital(SHOPIFY_PRODUCT_HTML, 'https://shop.ecommercemug.ai/products/mug'), false)
  })

  it('still routes the captured OmniMux landing page digital', () => {
    assert.equal(routesDigital(OMNIMUX_HTML, 'https://omnimux.ai/'), true)
    assert.equal(routesDigital(OMNIMUX_HTML, 'https://www.OmniMux.ai/'), true)
    // The form's own value: a bare host the user typed reaches the classifier raw.
    assert.equal(routesDigital(OMNIMUX_HTML, 'www.OmniMux.ai'), true)
    assert.equal(routesDigital(OMNIMUX_HTML, 'https://omnimux.ai/docs/getting-started'), true)
  })
})

describe('ai-analysis · model input and answer shapes', () => {
  it('composes heading, summary and the cleanest body it has', () => {
    const text = composePageContent({
      title: 'MiniMax 开放平台',
      markdown: '# 正文\n\n多模态模型服务',
      page: page({
        title: 'ignored',
        meta: { description: ['一句话简介'] },
        text: 'HTML 抽出的正文',
      }),
    })
    assert.match(text, /^# MiniMax 开放平台/)
    assert.match(text, /一句话简介/)
    assert.match(text, /多模态模型服务/)
    assert.doesNotMatch(text, /HTML 抽出的正文/)
  })

  it('falls back to the extracted text when the hub read produced nothing', () => {
    const text = composePageContent({ markdown: '', page: page({ title: 'A', text: 'B' }) })
    assert.equal(text, '# A\n\nB')
  })

  it('caps the input it hands the model', () => {
    const text = composePageContent({ markdown: 'x'.repeat(40000) })
    assert.equal(text.length, 24000)
  })
})

describe('ai-analysis · field mapping', () => {
  it('turns the six modules into the flat draft fields', () => {
    const strategy = normalizeBrandStrategy(BRAND_PAYLOAD)
    const draft = mapBrandStrategyToDraft(strategy)
    assert.equal(draft.name, 'MiniMax 开放平台')
    assert.equal(draft.brand, 'MiniMax')
    assert.equal(draft.selling_points, '一站式多模态模型服务，超长上下文')
    assert.equal(draft.features, '文本模型 API，语音模型 API，一个接口接入多模态')
    assert.equal(draft.target_audience, 'AI 应用开发者')
    assert.deepEqual(draft.categories, ['AI 平台'])
  })

  it('reads both spellings of the physical payload and normalizes the price', () => {
    const draft = mapPhysicalPayloadToDraft({
      name: 'Aurora Mug 350ml',
      description: '双层陶瓷保温杯，保温 6 小时。',
      features: '容量: 350ml,材质: 双层陶瓷',
      sellingPoints: '6 小时长效保温,防滑硅胶底座',
      brand: 'Aurora',
      targetAudience: '咖啡爱好者',
      price: 24.9,
      promotion: '限时包邮',
      category: 'physicalproduct,home,drinkware',
    })
    assert.equal(draft.name, 'Aurora Mug 350ml')
    assert.equal(draft.selling_points, '6 小时长效保温,防滑硅胶底座')
    assert.equal(draft.features, '容量: 350ml,材质: 双层陶瓷')
    assert.equal(draft.target_audience, '咖啡爱好者')
    assert.equal(draft.brand, 'Aurora')
    assert.equal(draft.price, '24.9')
    assert.equal(draft.promotion, '限时包邮')
    assert.deepEqual(draft.categories, ['physicalproduct', 'home', 'drinkware'])

    const snake = mapPhysicalPayloadToDraft({
      selling_points: 'a',
      target_audience: 'b',
      price: '¥1,299.00',
      category: 'beauty,fashion,lifestyle,health,home,toys',
    })
    assert.equal(snake.selling_points, 'a')
    assert.equal(snake.target_audience, 'b')
    assert.equal(snake.price, '1299')
    assert.equal(snake.categories.length, 5)
    assert.deepEqual(snake.categories, ['beauty', 'fashion', 'lifestyle', 'health', 'home'])
  })

  it('uses the description as feature copy only when no features came back', () => {
    assert.equal(mapPhysicalPayloadToDraft({ description: '一段描述' }).features, '一段描述')
    assert.equal(mapPhysicalPayloadToDraft({ description: '一段描述', features: '卖点' }).features, '卖点')
    assert.equal(mapPhysicalPayloadToDraft({ price: '面议' }).price, '')
  })
})

describe('ai-analysis · one import through Hub headlessSkill', () => {
  it('degrades with a reason when the host offers no headlessSkill channel', async () => {
    const result = await analyzeLandingPage({ hub: null, kind: 'physical', page: page({ text: 'x' }) })
    assert.equal(result.mode, ANALYSIS_MODES.HEURISTIC)
    assert.equal(result.model, null)
    assert.match(result.reason, /无头技能大模型通道/)
    assert.equal(result.fields, null)
    assert.equal(result.brand_strategy, null)
  })

  it('degrades when there is no page text to send', async () => {
    const result = await analyzeLandingPage({
      hub: { headlessSkill: { run: async () => ({ data: BRAND_PAYLOAD }) } },
      kind: 'digital',
      page: page({ title: '', text: '' }),
    })
    assert.equal(result.mode, ANALYSIS_MODES.HEURISTIC)
    assert.match(result.reason, /正文为空/)
  })

  it('reads a digital page through products-brand-strategy with strict JSON Schema', async () => {
    const calls = []
    const result = await analyzeLandingPage({
      hub: {
        headlessSkill: {
          run: async (request) => {
            calls.push(request)
            return { data: BRAND_PAYLOAD, model: request.model || 'hub-default-model' }
          },
        },
      },
      kind: 'digital',
      url: DIGITAL_URL,
      page: page({ title: 'MiniMax 开放平台', text: '一站式多模态模型服务' }),
    })

    assert.equal(result.mode, ANALYSIS_MODES.MODEL)
    assert.equal(result.model, 'hub-default-model')
    assert.equal(result.kind, 'digital')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].skillName, PRODUCTS_BRAND_STRATEGY_SKILL)
    assert.equal(calls[0].modality, 'text')
    assert.equal(calls[0].ownerPlugin, 'omnimux-products')
    assert.equal(calls[0].targetId, DIGITAL_URL)
    assert.equal(calls[0].model, undefined)
    assert.deepEqual(calls[0].outputSchema, BRAND_STRATEGY_OUTPUT_SCHEMA)
    assert.match(calls[0].inputFingerprint, /^sha256:[0-9a-f]{64}$/)
    assert.match(calls[0].input, /一站式多模态模型服务/)
    assert.match(calls[0].input, /目标语言：中文/)
    assert.doesNotMatch(calls[0].input, /\{\{pageContent\}\}/)

    // Six modules, normalized, plus the flat fields mapped off them.
    assert.deepEqual(Object.keys(result.brand_strategy), [
      'brand_basic_info',
      'content_angles',
      'tone_and_voice',
      'identity_and_product',
      'mission_and_positioning',
      'market_and_competition',
    ])
    assert.equal(result.fields.name, 'MiniMax 开放平台')
    assert.equal(result.fields.selling_points, '一站式多模态模型服务，超长上下文')
  })

  it('honours a pinned model and reads a physical listing through products-physical-import', async () => {
    const calls = []
    const result = await analyzeLandingPage({
      hub: {
        headlessSkill: {
          run: async (request) => {
            calls.push(request)
            return { data: PHYSICAL_PAYLOAD }
          },
        },
      },
      kind: 'physical',
      url: PHYSICAL_URL,
      model: 'gpt-5.6-sol',
      page: page({ title: 'Aurora Mug', text: 'Double-wall ceramic mug' }),
    })

    assert.equal(result.mode, ANALYSIS_MODES.MODEL)
    assert.equal(result.model, 'gpt-5.6-sol')
    assert.equal(result.kind, 'physical')
    assert.equal(result.brand_strategy, null)
    assert.equal(calls[0].skillName, PRODUCTS_PHYSICAL_IMPORT_SKILL)
    assert.equal(calls[0].modality, 'text')
    assert.equal(calls[0].ownerPlugin, 'omnimux-products')
    assert.deepEqual(calls[0].outputSchema, PHYSICAL_IMPORT_OUTPUT_SCHEMA)
    assert.match(calls[0].input, new RegExp(PHYSICAL_URL))
    assert.match(calls[0].input, /Double-wall ceramic mug/)
    assert.equal(result.fields.name, 'Aurora Mug 350ml')
    assert.equal(result.fields.price, '24.9')
    assert.deepEqual(result.fields.categories, ['physicalproduct', 'home', 'drinkware'])
  })

  it('never throws: seam errors, empty data, and schema violations all degrade with explicit reasons', async () => {
    const cases = [
      {
        run: async () => { throw new Error('no key configured') },
        reason: /大模型调用失败.*no key configured/,
      },
      {
        run: async () => { throw Object.assign(new Error('not registered'), { code: 'headless-skill-not-found' }) },
        reason: /缺少内置分析技能.*products-brand-strategy/,
      },
      {
        run: async () => { throw Object.assign(new Error('bad json'), { code: 'headless-skill-schema-invalid' }) },
        reason: /JSON Schema 校验.*bad json/,
      },
      {
        run: async () => { throw Object.assign(new Error('timed out'), { code: 'headless-skill-timeout' }) },
        reason: /商品智能分析超时/,
      },
      {
        run: async () => { throw Object.assign(new Error('input changed'), { code: 'headless-skill-stale-input' }) },
        reason: /页面内容已变更.*input changed/,
      },
      {
        run: async () => { throw Object.assign(new Error('provider missing'), { code: 'needs-provider' }) },
        reason: /大模型服务尚未就绪（needs-provider）.*provider missing/,
      },
      {
        run: async () => ({ data: null }),
        reason: /未返回结构化数据/,
      },
      {
        run: async () => ({ data: { brand_strategy: BRAND_PAYLOAD } }),
        reason: /JSON Schema 校验/,
      },
    ]
    for (const row of cases) {
      const result = await analyzeLandingPage({
        hub: { headlessSkill: { run: row.run } },
        kind: 'digital',
        page: page({ text: '有正文' }),
      })
      assert.equal(result.mode, ANALYSIS_MODES.HEURISTIC)
      assert.match(result.reason, row.reason)
      assert.equal(result.brand_strategy, null)
    }
  })

  it('reports an empty brand report as a degraded read, not a crash', async () => {
    const emptyStructured = {
      brand_basic_info: {
        company: { name: '', website: '', locale: '' },
        product: { name: '', category: '' },
      },
      content_angles: [],
      tone_and_voice: { dos: [], donts: [] },
      identity_and_product: {
        core_identity: '',
        product_offering: [],
        unique_advantage: [],
        solutions: [],
      },
      mission_and_positioning: {
        mission: '',
        differentiation: [],
        ownable_space: { statement: '' },
      },
      market_and_competition: { customer_segments: [], competitors: [] },
    }
    const result = await analyzeLandingPage({
      hub: { headlessSkill: { run: async () => ({ data: emptyStructured }) } },
      kind: 'digital',
      page: page({ text: '有正文' }),
    })
    assert.equal(result.mode, ANALYSIS_MODES.HEURISTIC)
    assert.match(result.reason, /战略模块/)
  })

  it('rejects a physical payload violating JSON Schema (e.g. extra keys or >5 categories) and degrades', async () => {
    const result = await analyzeLandingPage({
      hub: {
        headlessSkill: {
          run: async () => ({
            data: { ...PHYSICAL_PAYLOAD, categories: ['a', 'b', 'c', 'd', 'e', 'f'] },
          }),
        },
      },
      kind: 'physical',
      url: PHYSICAL_URL,
      page: page({ title: 'Aurora Mug', text: 'Double-wall ceramic mug' }),
    })
    assert.equal(result.mode, ANALYSIS_MODES.HEURISTIC)
    assert.match(result.reason, /JSON Schema 校验/)
    assert.equal(result.fields, null)
  })

  it('isolates concurrent cancellable identical URL analyses so cancelling one never aborts or stalls the other', async () => {
    const createDedupHeadlessSkill = () => {
      const inflight = new Map()
      const entries = []
      const buildDedup = (req) => (
        req?.ownerPlugin && req?.targetId && req?.skillName && req?.inputFingerprint
          ? `${req.ownerPlugin}::${req.targetId}::${req.skillName}::${req.inputFingerprint}`
          : null
      )
      return {
        entries,
        headlessSkill: {
          run(req) {
            const key = buildDedup(req)
            if (key && inflight.has(key)) {
              return inflight.get(key)
            }
            const controller = new AbortController()
            let resolveRun
            let rejectRun
            const entry = {
              req,
              signal: controller.signal,
              resolve: (val) => resolveRun(val),
              reject: (err) => rejectRun(err),
            }
            entries.push(entry)
            const onAbort = () => {
              controller.abort()
              rejectRun(Object.assign(new Error('Task cancelled'), { name: 'AbortError' }))
            }
            if (req.signal?.aborted) {
              onAbort()
              return Promise.reject(Object.assign(new Error('Task cancelled'), { name: 'AbortError' }))
            }
            req.signal?.addEventListener('abort', onAbort, { once: true })
            const promise = new Promise((res, rej) => {
              resolveRun = res
              rejectRun = rej
            }).finally(() => {
              if (key) inflight.delete(key)
              req.signal?.removeEventListener('abort', onAbort)
            })
            if (key) inflight.set(key, promise)
            return promise
          },
        },
      }
    }

    // Case A: Cancelling first concurrent import leaves second identical import running to completion.
    const harnessA = createDedupHeadlessSkill()
    const ac1 = new AbortController()
    const ac2 = new AbortController()
    const samplePage = page({ title: 'MiniMax 开放平台', text: '一站式多模态模型服务' })
    const p1 = analyzeLandingPage({ hub: { headlessSkill: harnessA.headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac1.signal })
    const p2 = analyzeLandingPage({ hub: { headlessSkill: harnessA.headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac2.signal })
    assert.equal(harnessA.entries.length, 2, 'concurrent cancellable analyses must create independent jobs instead of deduplicating onto a shared job')

    ac1.abort()
    const r1 = await p1
    assert.equal(r1.mode, ANALYSIS_MODES.HEURISTIC)
    assert.equal(harnessA.entries[0].signal.aborted, true)
    assert.equal(harnessA.entries[1].signal.aborted, false, 'aborting first import must not abort second concurrent import')

    harnessA.entries[1].resolve({ data: BRAND_PAYLOAD, model: 'hub-default-model' })
    const r2 = await p2
    assert.equal(r2.mode, ANALYSIS_MODES.MODEL)
    assert.equal(r2.fields.name, 'MiniMax 开放平台')

    // Case B: Cancelling second concurrent import rejects immediately without waiting for first import.
    const harnessB = createDedupHeadlessSkill()
    const ac3 = new AbortController()
    const ac4 = new AbortController()
    const p3 = analyzeLandingPage({ hub: { headlessSkill: harnessB.headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac3.signal })
    const p4 = analyzeLandingPage({ hub: { headlessSkill: harnessB.headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac4.signal })
    assert.equal(harnessB.entries.length, 2)

    ac4.abort()
    const r4 = await p4
    assert.equal(r4.mode, ANALYSIS_MODES.HEURISTIC)
    assert.equal(harnessB.entries[1].signal.aborted, true)
    assert.equal(harnessB.entries[0].signal.aborted, false)

    harnessB.entries[0].resolve({ data: BRAND_PAYLOAD, model: 'hub-default-model' })
    const r3 = await p3
    assert.equal(r3.mode, ANALYSIS_MODES.MODEL)
  })

  it('isolates concurrent cancellable identical URL analyses through real Hub mountHeadlessSkill', async () => {
    const executions = []
    const hubCtx = {
      provide() {},
      effect() {},
      get() { return undefined },
    }
    const headlessSkill = mountHeadlessSkill(hubCtx, {
      skills: {
        get: async (name) => ({ name, content: 'Brand strategy skill instructions.' }),
      },
      textComplete: {
        execute: async (req) => new Promise((resolve, reject) => {
          const entry = { req, signal: req.signal, resolve, reject }
          executions.push(entry)
          if (req.signal?.aborted) {
            reject(Object.assign(new Error('Task cancelled'), { name: 'AbortError' }))
            return
          }
          req.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Task cancelled'), { name: 'AbortError' }))
          }, { once: true })
        }),
      },
      hubEvents: { emit() {} },
    })

    const ac1 = new AbortController()
    const ac2 = new AbortController()
    const samplePage = page({ title: 'MiniMax 开放平台', text: '一站式多模态模型服务' })
    const p1 = analyzeLandingPage({ hub: { headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac1.signal })
    const p2 = analyzeLandingPage({ hub: { headlessSkill }, kind: 'digital', url: DIGITAL_URL, page: samplePage, signal: ac2.signal })

    const waitDeadline = Date.now() + 1000
    while (executions.length < 2 && Date.now() < waitDeadline) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(executions.length, 2, 'real Hub mountHeadlessSkill must launch 2 separate jobs when signal is passed')

    ac1.abort()
    const r1 = await p1
    assert.equal(r1.mode, ANALYSIS_MODES.HEURISTIC)
    assert.equal(executions[0].signal.aborted, true)
    assert.equal(executions[1].signal.aborted, false, 'aborting 1st import must not abort 2nd Hub headless job')

    executions[1].resolve({ mode: 'live', text: JSON.stringify(BRAND_PAYLOAD), model: 'hub-default-model' })
    const r2 = await p2
    assert.equal(r2.mode, ANALYSIS_MODES.MODEL)
    assert.equal(r2.fields.name, 'MiniMax 开放平台')
  })

  it('requests reasoning minimal for physical import and digital basics while keeping inherit for brand strategy', async () => {
    const calls = []
    const hub = {
      headlessSkill: {
        run: async (request) => {
          calls.push(request)
          if (request.skillName === PRODUCTS_PHYSICAL_IMPORT_SKILL) {
            return { data: PHYSICAL_PAYLOAD, model: 'fast-model' }
          }
          if (request.skillName === PRODUCTS_DIGITAL_BASICS_SKILL) {
            return {
              data: {
                name: '星镜拍',
                brand: '星镜拍',
                selling_points: '一张基准照生成统一光影成片',
                target_audience: '女性创作者',
                categories: ['视频创作', 'AI 应用'],
              },
              model: 'fast-model',
            }
          }
          return { data: BRAND_PAYLOAD, model: 'strategy-model' }
        },
      },
    }

    const physical = await analyzeLandingPage({
      hub,
      kind: 'physical',
      url: PHYSICAL_URL,
      page: page({ title: 'Aurora Mug', text: 'Double-wall ceramic mug' }),
    })
    assert.equal(physical.mode, ANALYSIS_MODES.MODEL)
    assert.equal(calls[0].reasoning, 'minimal')

    const basics = await analyzeDigitalBasics({
      hub,
      url: DIGITAL_URL,
      page: page({ title: '星镜拍', text: '一张基准照生成统一光影成片' }),
    })
    assert.equal(basics.mode, ANALYSIS_MODES.MODEL)
    assert.equal(basics.fields.name, '星镜拍')
    assert.equal(basics.fields.brand, '星镜拍')
    assert.equal(calls[1].skillName, PRODUCTS_DIGITAL_BASICS_SKILL)
    assert.equal(calls[1].reasoning, 'minimal')
    assert.equal(calls[1].maxTokens, MAX_TOKENS_DIGITAL_BASICS)
    assert.deepEqual(calls[1].outputSchema, DIGITAL_BASICS_OUTPUT_SCHEMA)

    const digital = await analyzeLandingPage({
      hub,
      kind: 'digital',
      url: DIGITAL_URL,
      page: page({ title: 'MiniMax 开放平台', text: '一站式多模态模型服务' }),
    })
    assert.equal(digital.mode, ANALYSIS_MODES.MODEL)
    assert.equal(calls[2].skillName, PRODUCTS_BRAND_STRATEGY_SKILL)
    assert.equal(calls[2].reasoning, undefined)
  })
})
