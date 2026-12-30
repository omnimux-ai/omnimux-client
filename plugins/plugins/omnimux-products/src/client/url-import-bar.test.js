import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildProductFields, parseHtmlDocument } from '../link-importer.js'
import { importErrorKeyOf, importFromLink, isHttpUrl } from './api.js'
import { en, zh } from './locales.js'
import {
  bundleFormReturn,
  importedCoverIdOf,
  importedMediaOf,
  importedPatchOf,
  mergeImportedMedia,
  shouldApplyProgressiveField,
} from './useProductFormState.js'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, name), 'utf8')

const IMPORTED = {
  name: 'Aurora Mug 350ml',
  selling_points: '6 小时长效保温，防滑硅胶底座',
  features: '容量: 350ml',
  target_audience: 'Coffee lovers',
  brand: 'Aurora',
  price: '24.9',
  sku: 'AM-350',
  promotion: 'Checkout today and enjoy free shipping',
  link: 'https://shop.example.com/p/aurora-mug',
  categories: ['Home & Kitchen', 'Drinkware'],
  images: ['https://cdn.example.com/a.jpg'],
}

const STRING_FIELDS = ['name', 'selling', 'audience', 'brand', 'features', 'price', 'sku', 'promotion', 'link']

/** A digital landing-page import: the six-module report plus the mapped fields. */
const DIGITAL_IMPORT = {
  name: 'MiniMax 开放平台',
  selling_points: '一站式多模态模型服务，超长上下文',
  features: '文本模型 API，让开发者一个接口接入多模态',
  target_audience: 'AI 应用开发者',
  brand: 'MiniMax',
  price: '',
  sku: '',
  promotion: '',
  link: 'https://platform.example.com',
  categories: ['AI 平台'],
  images: [],
  kind: 'digital',
  analysis: { mode: 'model', model: 'gemini-3.8-flash', reason: null },
  brand_strategy: {
    brand_basic_info: {
      company: { name: 'MiniMax', website: 'https://platform.example.com', locale: 'cn' },
      product: { name: 'MiniMax 开放平台', category: 'AI 平台' },
    },
    content_angles: [
      { id: 'cost_01', title: '成本焦虑', description: '按量付费', target_audience: 'AI 应用开发者', priority: 1 },
    ],
    tone_and_voice: { dos: ['用数据说话'], donts: ['夸大效果'] },
    identity_and_product: {
      core_identity: '一站式多模态模型服务',
      product_offering: ['文本模型 API'],
      unique_advantage: ['超长上下文'],
      problems_solved: ['多模型拼接成本高'],
      solutions: ['让开发者一个接口接入多模态'],
      extra_unknown_key: 'dropped',
    },
    mission_and_positioning: {
      mission: '让智能触手可及',
      differentiation: ['性价比'],
      ownable_space: { statement: '多模态入口', category: 'AI 平台', is_not: ['通用云'] },
    },
    market_and_competition: {
      customer_segments: [{ name: 'AI 应用开发者', percentage: 60 }],
      competitors: [{ name: 'OpenAI', website: 'https://openai.com' }],
    },
  },
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('products client · link import copy', () => {
  it('ships the seven url-import keys in both dictionaries', () => {
    const expected = {
      'add.urlImport.placeholder': ['粘贴产品或品牌落地页链接即可自动填充', 'Paste product link to auto-fill fields'],
      'add.urlImport.button': ['自动填充', 'Auto-fill'],
      'add.urlImport.cancel': ['取消', 'Cancel'],
      'add.urlImport.loading': ['正在解析…', 'Parsing…'],
      'add.urlImport.stageFetching': ['正在读取网页…', 'Reading page…'],
      'add.urlImport.stageExtracting': ['正在整理基础信息…', 'Extracting basics…'],
      'add.urlImport.stageCapturing': ['正在捕获首屏截图…', 'Capturing screenshots…'],
      'add.urlImport.stageDownloadingMedia': ['正在下载产品图片…', 'Downloading product images…'],
      'add.urlImport.stageStrategy': ['基础信息已填充，正在补充品牌战略…', 'Basics filled, generating brand strategy…'],
      'add.urlImport.invalidUrl': ['请输入合法的网页链接', 'Please enter a valid URL'],
      'add.urlImport.failed': ['解析失败，请检查链接或手动输入', 'Failed to parse link, please fill manually'],
      'add.urlImport.failedProxy': ['代理连接失败或当前不支持非加密链接，请检查代理、改用 https 或手动输入', 'Proxy connection failed or plain HTTP is not supported. Check proxy settings, use https, or fill manually'],
      'add.urlImport.failedBlocked': ['目标网站限制自动访问，请手动输入产品信息', 'This site blocks automated access. Please fill in the product details manually'],
      'add.urlImport.failedTimeout': ['读取页面超时，请检查网络或代理后重试，也可手动输入', 'Timed out reading the page. Check your network or proxy and retry, or fill manually'],
      'add.urlImport.failedNetwork': ['无法连接目标网站，请检查链接、网络或代理设置后重试', 'Unable to reach this site. Check the link, network, or proxy settings and retry'],
      'add.urlImport.failedCloudUnavailable': ['无法直连该网站且云端解析暂不可用，请检查代理或 OmniMux 登录状态', 'Could not reach this site directly and cloud parsing is unavailable. Check your proxy or OmniMux sign-in'],
      'add.urlImport.empty': ['未能提取到有效产品信息，请手动输入', 'No usable product info found, please fill manually'],
      'add.urlImport.degraded': ['已按页面基础信息填充，可继续补充细节。', 'Filled basic page details. Review and complete any missing fields.'],
    }
    for (const [key, [zhText, enText]] of Object.entries(expected)) {
      assert.equal(zh[key], zhText, `zh ${key}`)
      assert.equal(en[key], enText, `en ${key}`)
      assert.equal(zhText.includes('·'), false, `zh ${key} must not contain middle dot`)
      assert.equal(enText.includes('·'), false, `en ${key} must not contain middle dot`)
    }
  })

  it('reads the empty-page answer as its own message, not a generic failure', () => {
    assert.equal(zh['add.urlImport.empty'], '未能提取到有效产品信息，请手动输入')
    assert.notEqual(zh['add.urlImport.empty'], zh['add.urlImport.failed'])
    assert.equal(importErrorKeyOf({ error: 'link-import-empty' }), 'add.urlImport.empty')
    assert.match(read('ProductFormFields.jsx'), /setMessage\(t\(importErrorKeyOf\(result\.body\)\)\)/)
  })

  it('maps each structured failure reason to its actionable bilingual message key', () => {
    assert.equal(importErrorKeyOf({ error: 'invalid-url' }), 'add.urlImport.invalidUrl')
    assert.equal(importErrorKeyOf({ error: 'link-import-empty' }), 'add.urlImport.empty')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'proxy-blocked' }), 'add.urlImport.failedProxy')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'site-blocked' }), 'add.urlImport.failedBlocked')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'timeout' }), 'add.urlImport.failedTimeout')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'network-unreachable' }), 'add.urlImport.failedNetwork')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'cloud-unavailable' }), 'add.urlImport.failedCloudUnavailable')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed' }), 'add.urlImport.failed')
    assert.equal(importErrorKeyOf({ error: 'link-import-failed', reason: 'unknown' }), 'add.urlImport.failed')
    assert.equal(importErrorKeyOf(null), 'add.urlImport.failed')
  })
})

describe('products client · import api', () => {
  it('isHttpUrl accepts a pasted host and refuses junk', () => {
    assert.equal(isHttpUrl('https://shop.example.com/p/1'), true)
    assert.equal(isHttpUrl('shop.example.com/p/1'), true)
    assert.equal(isHttpUrl(''), false)
    assert.equal(isHttpUrl('not a url'), false)
    assert.equal(isHttpUrl('javascript:alert(1)'), false)
  })

  it('POSTs the link to the import route without writing anything', async () => {
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init })
      return { ok: true, status: 200, json: async () => ({ success: true, data: IMPORTED }) }
    }
    const result = await importFromLink('https://shop.example.com/p/aurora-mug', 'physical')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/omnimux/products/import-from-link')
    assert.equal(calls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      url: 'https://shop.example.com/p/aurora-mug',
      kind: 'physical',
    })
    assert.equal(result.ok, true)
    assert.equal(result.body.data.name, 'Aurora Mug 350ml')
  })
})

describe('products client · importedPatchOf', () => {
  it('maps the server payload onto every form field', () => {
    const patch = importedPatchOf(IMPORTED)
    assert.deepEqual(Object.keys(patch), [...STRING_FIELDS, 'categories'])
    for (const key of STRING_FIELDS) assert.equal(typeof patch[key], 'string', key)
    assert.equal(patch.name, 'Aurora Mug 350ml')
    assert.equal(patch.selling, '6 小时长效保温，防滑硅胶底座')
    assert.equal(patch.audience, 'Coffee lovers')
    assert.equal(patch.brand, 'Aurora')
    assert.equal(patch.price, '24.9')
    assert.equal(patch.sku, 'AM-350')
    assert.equal(patch.link, 'https://shop.example.com/p/aurora-mug')
    assert.deepEqual(patch.categories, ['Home & Kitchen', 'Drinkware'])
  })

  it('never invents values for a malformed payload', () => {
    const patch = importedPatchOf({ name: null, price: 42, categories: ['ok', '', 7, null] })
    for (const key of STRING_FIELDS) assert.equal(patch[key], '', key)
    assert.deepEqual(patch.categories, ['ok'])
    assert.deepEqual(importedPatchOf(null).categories, [])
  })
})

describe('products client · applyImportedData', () => {
  /** Minimal stand-ins for the base / media / strategy hooks. */
  function harness() {
    const writes = []
    const base = {
      fields: Object.fromEntries([...STRING_FIELDS, 'kind'].map((key) => [key, ''])),
      setters: {
        ...Object.fromEntries(STRING_FIELDS.map((key) => [
          `set${key.charAt(0).toUpperCase()}${key.slice(1)}`,
          (value) => { writes.push([key, value]) },
        ])),
        setKind: (value) => { writes.push(['kind', value]) },
      },
    }
    const mediaState = {
      categories: ['已有标签'],
      media: [],
      coverId: null,
      setCategories: (next) => {
        writes.push(['categories', typeof next === 'function' ? next(mediaState.categories) : next])
      },
      setMedia: (next) => {
        writes.push(['media', typeof next === 'function' ? next(mediaState.media) : next])
      },
      setCoverId: (next) => { writes.push(['coverId', next]) },
    }
    const strategyState = {
      strategyOpen: false,
      strategyTouched: false,
      strategy: {},
      setStrategyOpen: (value) => { writes.push(['strategyOpen', value]) },
      setStrategyTouched: (value) => { writes.push(['strategyTouched', value]) },
      setStrategy: (value) => { writes.push(['strategy', value]) },
      openStrategy: () => {},
      patchStrategy: () => {},
      handleSelectPhysical: () => {},
      handleSelectDigital: () => {},
    }
    const bundle = bundleFormReturn(base, mediaState, strategyState, false)
    return { bundle, writes }
  }

  /** Same form, but the setters really write: the submit payload can be read back. */
  function liveHarness() {
    const base = {
      fields: { ...Object.fromEntries([...STRING_FIELDS, 'kind'].map((key) => [key, ''])), kind: 'physical' },
      setters: {},
    }
    for (const key of [...STRING_FIELDS, 'kind']) {
      base.setters[`set${key.charAt(0).toUpperCase()}${key.slice(1)}`] = (value) => { base.fields[key] = value }
    }
    const mediaState = {
      categories: [],
      media: [],
      coverId: null,
      setCategories: (next) => {
        mediaState.categories = typeof next === 'function' ? next(mediaState.categories) : next
      },
      setMedia: (next) => {
        mediaState.media = typeof next === 'function' ? next(mediaState.media) : next
      },
      setCoverId: (next) => { mediaState.coverId = next },
    }
    const strategyState = {
      strategyOpen: false,
      strategyTouched: false,
      strategy: {},
      setStrategyOpen: (value) => { strategyState.strategyOpen = value },
      setStrategyTouched: (value) => { strategyState.strategyTouched = value },
      setStrategy: (value) => { strategyState.strategy = value },
      openStrategy: () => {},
      patchStrategy: () => {},
      handleSelectPhysical: () => {},
      handleSelectDigital: () => {},
    }
    return { bundle: bundleFormReturn(base, mediaState, strategyState, false), base, strategyState }
  }

  it('fills name, selling, audience, brand, features, price, sku, promotion, link and tags', () => {
    const { bundle, writes } = harness()
    bundle.actions.applyImportedData(IMPORTED)
    const applied = Object.fromEntries(writes)
    assert.equal(applied.name, 'Aurora Mug 350ml')
    assert.equal(applied.selling, '6 小时长效保温，防滑硅胶底座')
    assert.equal(applied.audience, 'Coffee lovers')
    assert.equal(applied.brand, 'Aurora')
    assert.equal(applied.features, '容量: 350ml')
    assert.equal(applied.price, '24.9')
    assert.equal(applied.sku, 'AM-350')
    assert.equal(applied.promotion, 'Checkout today and enjoy free shipping')
    assert.equal(applied.link, 'https://shop.example.com/p/aurora-mug')
    assert.deepEqual(applied.categories, ['已有标签', 'Home & Kitchen', 'Drinkware'])
  })

  it('leaves a field untouched when the parse had nothing for it', () => {
    const { bundle, writes } = harness()
    bundle.actions.applyImportedData({ name: 'Only a name' })
    assert.deepEqual(writes, [['name', 'Only a name']])
  })

  it('never moves the kind switch or the strategy panel for a physical import', () => {
    const { bundle, writes } = harness()
    bundle.actions.applyImportedData({ ...IMPORTED, kind: 'physical', analysis: { mode: 'model', model: 'gemini-3.8-flash' } })
    const touched = writes.map(([key]) => key)
    assert.equal(touched.includes('kind'), false)
    assert.equal(touched.includes('strategyOpen'), false)
    assert.equal(touched.includes('strategy'), false)
  })

  it('switches to digital, unfolds the six modules and fills them from the analysis', () => {
    const { bundle, writes } = harness()
    bundle.actions.applyImportedData(DIGITAL_IMPORT)
    const applied = Object.fromEntries(writes)
    assert.equal(applied.kind, 'digital')
    assert.equal(applied.strategyOpen, true, 'the six strategy cards must arrive expanded')
    assert.equal(applied.strategyTouched, true)
    assert.equal(applied.selling, '一站式多模态模型服务，超长上下文')
    assert.equal(applied.audience, 'AI 应用开发者')
    assert.equal(applied.brand, 'MiniMax')
    assert.deepEqual(applied.categories, ['已有标签', 'AI 平台'])
    // The whole six-module report lands in the panel, not just a summary.
    assert.deepEqual(Object.keys(applied.strategy), [
      'brand_basic_info',
      'content_angles',
      'tone_and_voice',
      'identity_and_product',
      'mission_and_positioning',
      'market_and_competition',
    ])
    assert.equal(applied.strategy.brand_basic_info.company.name, 'MiniMax')
    assert.equal(applied.strategy.identity_and_product.core_identity, '一站式多模态模型服务')
    assert.deepEqual(applied.strategy.identity_and_product.unique_advantage, ['超长上下文'])
    assert.equal(applied.strategy.mission_and_positioning.ownable_space.category, 'AI 平台')
    assert.deepEqual(applied.strategy.market_and_competition.customer_segments, [{ name: 'AI 应用开发者', percentage: 60 }])
    assert.equal(applied.strategy.content_angles[0].target_audience, 'AI 应用开发者')
  })

  it('unfolds the six modules even when the answer carries the kind but no strategy', () => {
    const { bundle, writes } = harness()
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital' })
    const applied = Object.fromEntries(writes)
    assert.equal(applied.kind, 'digital')
    assert.equal(applied.strategyOpen, true, 'a digital answer must arrive expanded')
    assert.equal(applied.strategyTouched, true)
    assert.equal(applied.strategy, undefined, 'no report to write, so the empty draft stays')
  })

  it('keeps the dialog usable when a strategy arrives unusable', () => {
    for (const broken of ['not an object', [], 42, { brand_basic_info: 'nope' }]) {
      const { bundle, writes } = harness()
      bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', brand_strategy: broken })
      const applied = Object.fromEntries(writes)
      assert.equal(applied.kind, 'digital')
      assert.equal(applied.strategy, undefined, `strategy must not be written for ${JSON.stringify(broken)}`)
    }
  })

  it('submits the copy fields under the wire names the library actually reads', () => {
    const { bundle } = liveHarness()
    bundle.actions.applyImportedData(IMPORTED)
    const payload = bundle.payload()
    assert.equal(payload.kind, 'physical')
    assert.equal(payload.selling_points, '6 小时长效保温，防滑硅胶底座')
    assert.equal(payload.target_audience, 'Coffee lovers')
    assert.equal(payload.brand, 'Aurora')
    assert.equal(payload.features, '容量: 350ml')
    assert.equal(payload.price, '24.9')
    assert.equal(payload.sku, 'AM-350')
    assert.equal(payload.link, 'https://shop.example.com/p/aurora-mug')
    assert.equal(payload.brand_strategy, undefined)
  })

  it('submits the filled strategy with a digital import', () => {
    const { bundle, strategyState } = liveHarness()
    bundle.actions.applyImportedData(DIGITAL_IMPORT)
    assert.equal(strategyState.strategyOpen, true)
    const payload = bundle.payload()
    assert.equal(payload.kind, 'digital')
    assert.equal(payload.selling_points, '一站式多模态模型服务，超长上下文')
    assert.equal(payload.target_audience, 'AI 应用开发者')
    assert.equal(payload.brand_strategy.brand_basic_info.company.name, 'MiniMax')
    assert.equal(payload.brand_strategy.identity_and_product.core_identity, '一站式多模态模型服务')
    // Price / SKU / promotion stay physical-only fields.
    assert.equal(payload.price, undefined)
    assert.equal(payload.sku, undefined)
    assert.equal(payload.promotion, undefined)
  })
})

describe('products client · link bar wiring', () => {
  it('sits above the name row in both forms, each with its own kind', () => {
    const source = read('ProductFormFields.jsx')
    assert.match(source, /import \{ importFromLink, isHttpUrl \} from '\.\/api\.js'/)

    for (const [file, kind] of [['PhysicalProductForm.jsx', 'physical'], ['DigitalProductForm.jsx', 'digital']]) {
      const form = read(file)
      const barIndex = form.indexOf('<UrlImportBar')
      const nameIndex = form.indexOf('<ProductNameRow')
      assert.ok(barIndex > 0, `${file} does not render the link bar`)
      assert.ok(nameIndex > barIndex, `${file}: the link bar must sit above the name row`)
      assert.match(form, /onImported=\{actions\.applyImportedData\}/)
      assert.match(form, new RegExp(`kind="${kind}"`))
    }
  })

  it('prompts for the page the current form actually wants', () => {
    const source = read('ProductFormFields.jsx')
    assert.match(source, /t\(kind === 'digital' \? 'add\.urlImport\.placeholderDigital' : 'add\.urlImport\.placeholderPhysical'\)/)
    const zh = read('locales.js')
    assert.match(zh, /'add\.urlImport\.placeholderPhysical'/)
    assert.match(zh, /'add\.urlImport\.placeholderDigital'/)
  })

  it('submits on Enter, shows a loading button and answers inline', () => {
    const source = read('ProductFormFields.jsx')
    assert.match(source, /if \(event\.key === 'Enter'\) \{/)
    assert.match(source, /event\.preventDefault\(\)/)
    assert.match(source, /loading=\{phase === 'loading'\}/)
    assert.match(source, /setMessage\(t\('add\.urlImport\.loading'\)\)/)
    // Clean fill speaks through the populated fields themselves; only degraded fallback speaks inline.
    assert.match(source, /setMessage\(data\.analysis\?\.mode === 'heuristic' \? t\('add\.urlImport\.degraded'\) : ''\)/)
    assert.match(source, /setMessage\(t\('add\.urlImport\.failed'\)\)/)
    assert.match(source, /setMessage\(t\('add\.urlImport\.invalidUrl'\)\)/)
    assert.match(source, /role="status"/)
  })

  it('declares the bar styles and the link icon', () => {
    const styles = read('styles.js')
    for (const className of [
      'omnimux-products-url-import-group',
      'omnimux-products-url-import-row',
      'omnimux-products-url-import-field',
      'omnimux-products-url-import-status',
    ]) {
      assert.match(styles, new RegExp(`\\.${className}\\b`))
    }
    assert.match(styles, /@keyframes omnimux-products-fade-in/)
    assert.match(read('icons.jsx'), /export function LinkIcon/)
  })

  // The bar is a plain layout row over the shared kit: the field frame, its
  // 32px height, 8px radius and focus ring are the kit's, not a local copy.
  // A hand-rolled frame here is what produced the "box inside a box" look.
  it('delegates the field frame and the button to the shared kit', () => {
    const view = read('ProductFormFields.jsx')
    const start = view.indexOf('export function UrlImportBar')
    const end = view.indexOf('export function assembleFormHandlers')
    assert.ok(start >= 0 && end > start, 'UrlImportBar body is locatable')
    const bar = view.slice(start, end)

    assert.match(bar, /<InputField\b/)
    assert.match(bar, /className="omnimux-products-url-import-field"/)
    assert.match(bar, /prefix=\{<LinkIcon size=\{14\} \/>\}/)
    assert.match(bar, /<Button\b/)
    assert.ok(!bar.includes('<input'), 'no hand-written input element remains')
    assert.ok(!bar.includes('style={{'), 'no inline frame backstop remains')

    // Every deprecated hand-rolled frame class must be gone from view and styles.
    const styles = read('styles.js')
    for (const dead of [
      '.omnimux-products-url-import-input',
      '.omnimux-products-url-import-icon',
      '.omnimux-products-url-import[data-phase',
    ]) {
      assert.ok(!styles.includes(dead), `styles drop ${dead}`)
      assert.ok(!view.includes(dead.slice(1)), `view drops ${dead.slice(1)}`)
    }
    assert.ok(!/^\.omnimux-products-url-import \{/m.test(styles), 'the outer wrapper rule is gone')
  })
})

describe('products client · server draft contract', () => {
  // Locks the server field names to the client mapping: a rename on either side
  // breaks this test instead of silently filling nothing.
  it('fills every form field from a real importer draft', () => {
    const html = [
      '<title>Aurora Mug 350ml | Example Store</title>',
      '<meta property="og:description" content="Double-wall ceramic mug that keeps coffee hot for 6 hours.">',
      '<script type="application/ld+json">{"@type":"Product","name":"Aurora Mug 350ml","sku":"AM-350",',
      '"brand":{"@type":"Brand","name":"Aurora"},"category":"Home & Kitchen > Drinkware",',
      '"audience":{"@type":"PeopleAudience","audienceType":"Coffee lovers"},',
      '"offers":{"@type":"Offer","price":"24.90"}}</script>',
      '<p>Checkout today and enjoy free shipping on every order.</p>',
    ].join('')
    const draft = buildProductFields({
      url: 'https://shop.example.com/p/aurora-mug',
      page: parseHtmlDocument(html, 'https://shop.example.com/p/aurora-mug'),
    })
    const patch = importedPatchOf(draft)
    assert.equal(patch.name, 'Aurora Mug 350ml')
    assert.equal(patch.brand, 'Aurora')
    assert.equal(patch.sku, 'AM-350')
    assert.equal(patch.price, '24.9')
    assert.equal(patch.audience, 'Coffee lovers')
    assert.equal(patch.link, 'https://shop.example.com/p/aurora-mug')
    assert.equal(patch.selling, 'Double-wall ceramic mug that keeps coffee hot for 6 hours.')
    assert.equal(patch.promotion, 'Checkout today and enjoy free shipping on every order.')
    assert.deepEqual(patch.categories, ['Home & Kitchen', 'Drinkware'])
    for (const key of STRING_FIELDS) assert.notEqual(patch[key], '', key)
  })
})

describe('products client · imported screenshots', () => {
  const SHOTS = [
    { id: 'med_1111aaaa', real_path: '/dsh/omnimux/products/media/site-demo-com-desktop-1.png', original_name: 'site-demo-com-desktop-1.png' },
    { id: 'med_2222bbbb', real_path: '/dsh/omnimux/products/media/site-demo-com-mobile-1.png', original_name: 'site-demo-com-mobile-1.png' },
  ]

  /** A live form whose media state really writes, seeded with what the user already dropped in. */
  function mediaHarness(seed = { media: [], coverId: null }) {
    const base = {
      fields: { ...Object.fromEntries([...STRING_FIELDS, 'kind'].map((key) => [key, ''])), kind: 'digital' },
      setters: {},
    }
    for (const key of [...STRING_FIELDS, 'kind']) {
      base.setters[`set${key.charAt(0).toUpperCase()}${key.slice(1)}`] = (value) => { base.fields[key] = value }
    }
    const mediaState = {
      categories: [],
      media: seed.media,
      coverId: seed.coverId,
      setCategories: (next) => {
        mediaState.categories = typeof next === 'function' ? next(mediaState.categories) : next
      },
      setMedia: (next) => {
        mediaState.media = typeof next === 'function' ? next(mediaState.media) : next
      },
      setCoverId: (next) => { mediaState.coverId = next },
    }
    const strategyState = {
      strategyOpen: false,
      strategyTouched: false,
      strategy: {},
      setStrategyOpen: () => {},
      setStrategyTouched: () => {},
      setStrategy: () => {},
      openStrategy: () => {},
      patchStrategy: () => {},
      handleSelectPhysical: () => {},
      handleSelectDigital: () => {},
    }
    return {
      mediaState,
      bundle: bundleFormReturn(base, mediaState, strategyState, false),
    }
  }

  const USER_FILE = { real_path: '/Users/me/Desktop/user-cover.png', original_name: 'user-cover.png' }

  it('reads media and the cover id off an import payload', () => {
    assert.deepEqual(importedMediaOf({ media: SHOTS, cover_media_id: 'med_1111aaaa' }).length, 2)
    assert.equal(importedCoverIdOf({ cover_media_id: 'med_1111aaaa' }), 'med_1111aaaa')
    assert.deepEqual(importedMediaOf({}), [])
    assert.deepEqual(importedMediaOf(null), [])
    assert.deepEqual(importedMediaOf({ media: 'nope' }), [])
    assert.deepEqual(importedMediaOf({ media: [{ id: 'x' }, 'text'] }), [])
    assert.equal(importedCoverIdOf({ cover_media_id: '' }), null)
    assert.equal(importedCoverIdOf(null), null)
  })

  it('appends the imported shots after the file the user already dropped in', () => {
    const { bundle, mediaState } = mediaHarness({ media: [USER_FILE], coverId: null })
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', media: SHOTS, cover_media_id: 'med_1111aaaa' })

    assert.equal(mediaState.media.length, 3)
    assert.deepEqual(mediaState.media.map((row) => row.real_path), [USER_FILE.real_path, ...SHOTS.map((row) => row.real_path)])
  })

  it('takes the imported cover when the form has none', () => {
    const { bundle, mediaState } = mediaHarness()
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', media: SHOTS, cover_media_id: 'med_1111aaaa' })
    assert.equal(mediaState.coverId, 'med_1111aaaa')
    assert.equal(mediaState.media.some((row) => row.id === mediaState.coverId), true)
  })

  it('never overwrites a cover the user picked by hand', () => {
    const { bundle, mediaState } = mediaHarness({ media: [USER_FILE], coverId: null })
    mediaState.coverId = 'med_user'
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', media: SHOTS, cover_media_id: 'med_1111aaaa' })
    assert.equal(mediaState.coverId, 'med_user')
    assert.equal(mediaState.media.length, 3)
  })

  it('refuses a cover id that is not in the merged list', () => {
    const { bundle, mediaState } = mediaHarness()
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', media: SHOTS, cover_media_id: 'med_9999ffff' })
    assert.equal(mediaState.coverId, null)
    assert.equal(mediaState.media.length, 2)
  })

  it('leaves media and cover untouched for a payload that carries neither', () => {
    const { bundle, mediaState } = mediaHarness({ media: [USER_FILE], coverId: 'med_user' })
    bundle.actions.applyImportedData({ name: '只改名字' })
    assert.deepEqual(mediaState.media, [USER_FILE])
    assert.equal(mediaState.coverId, 'med_user')
  })

  it('never duplicates a shot the form already shows', () => {
    const { bundle, mediaState } = mediaHarness({ media: [...SHOTS], coverId: null })
    bundle.actions.applyImportedData({ name: '某平台', kind: 'digital', media: SHOTS, cover_media_id: 'med_1111aaaa' })
    assert.equal(mediaState.media.length, 2)
  })

  it('merges on id first and path second, and keeps the incoming order', () => {
    const current = [{ id: 'med_1111aaaa', real_path: '/a.png', original_name: 'a.png' }]
    const merged = mergeImportedMedia(current, [
      { id: 'med_1111aaaa', real_path: '/other.png', original_name: 'other.png' },
      { real_path: '/a.png', original_name: 'a.png' },
      { id: 'med_3333cccc', real_path: '/c.png', original_name: 'c.png' },
    ])
    assert.deepEqual(merged.map((row) => row.real_path), ['/a.png', '/c.png'])
    assert.equal(mergeImportedMedia(current, []), current, 'an empty import must not copy the list')
    assert.equal(mergeImportedMedia(null, []).length, 0)
    assert.equal(mergeImportedMedia(undefined, null).length, 0)
  })

  it('renders a visible selected state on the row that is the cover', () => {
    const source = read('ProductMediaSection.jsx')
    assert.match(source, /is-cover/)
    assert.match(source, /coverId/)
    assert.match(source, /aria-pressed=\{isCover\}/)
    assert.match(source, /add\.shots\.isCover/)
    const styles = read('styles.js')
    assert.match(styles, /\.omnimux-products-filelist-row\.is-cover/)
  })
})

describe('products client · progressive NDJSON import and edit protection', () => {
  it('streams stage and patch events from NDJSON and falls back to plain JSON', async () => {
    const stages = []
    const patches = []
    const events = [
      { type: 'stage', stage: 'fetching' },
      { type: 'patch', phase: 'heuristic', data: { name: 'Initial Name', kind: 'digital' } },
      { type: 'stage', stage: 'analyzing-strategy' },
      { type: 'done', success: true, data: { name: 'Final Name', kind: 'digital', analysis: { mode: 'model' } } },
    ]
    globalThis.fetch = async (_url, init) => {
      assert.match(String(init.headers.Accept), /application\/x-ndjson/)
      const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n'
      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
      })
    }
    const result = await importFromLink('https://demo.example.com', 'digital', {
      onStage: (stage) => stages.push(stage),
      onPatch: (data, phase) => patches.push({ phase, name: data.name }),
    })
    assert.deepEqual(stages, ['fetching', 'analyzing-strategy'])
    assert.deepEqual(patches, [{ phase: 'heuristic', name: 'Initial Name' }])
    assert.equal(result.ok, true)
    assert.equal(result.body.data.name, 'Final Name')

    globalThis.fetch = async () => new Response(JSON.stringify({ success: true, data: { name: 'Plain JSON' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
    const plain = await importFromLink('https://demo.example.com', 'digital', { onStage: () => {} })
    assert.equal(plain.ok, true)
    assert.equal(plain.body.data.name, 'Plain JSON')

    globalThis.fetch = async () => new Response(`${JSON.stringify({ type: 'stage', stage: 'fetching' })}\n`, {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
    })
    const truncated = await importFromLink('https://demo.example.com', 'digital', { onStage: () => {} })
    assert.equal(truncated.ok, false)
    assert.equal(truncated.status, 502)
  })

  it('updates untouched auto-filled fields on later patches while preserving manual edits', () => {
    assert.equal(shouldApplyProgressiveField('', 'Auto'), true)
    assert.equal(shouldApplyProgressiveField('Auto', 'Auto'), true)
    assert.equal(shouldApplyProgressiveField('User Edit', 'Auto'), false)

    const fields = { name: '', selling: '', audience: '', brand: '', features: '', price: '', sku: '', promotion: '', link: '', kind: 'digital' }
    const setters = {
      setName: (value) => { fields.name = value },
      setSelling: (value) => { fields.selling = value },
      setAudience: (value) => { fields.audience = value },
      setBrand: (value) => { fields.brand = value },
      setFeatures: (value) => { fields.features = value },
      setPrice: (value) => { fields.price = value },
      setSku: (value) => { fields.sku = value },
      setPromotion: (value) => { fields.promotion = value },
      setLink: (value) => { fields.link = value },
      setKind: (value) => { fields.kind = value },
    }
    const mediaState = {
      categories: [],
      media: [],
      coverId: null,
      setCategories: (next) => { mediaState.categories = typeof next === 'function' ? next(mediaState.categories) : next },
      setMedia: (next) => { mediaState.media = typeof next === 'function' ? next(mediaState.media) : next },
      setCoverId: (next) => { mediaState.coverId = next },
    }
    const strategyState = {
      strategyOpen: true,
      strategyTouched: true,
      strategy: {},
      setStrategyOpen: () => {},
      setStrategyTouched: () => {},
      setStrategy: (value) => { strategyState.strategy = value },
      openStrategy: () => {},
      patchStrategy: () => {},
    }
    const liveFieldsRef = { current: { ...fields } }
    const liveMediaRef = { current: { media: [], coverId: null } }
    const progressiveTrackerRef = { current: { importSeq: null, autoFilled: {}, userEditedStrategyInSeq: false } }
    const bundle = bundleFormReturn(
      { fields, setters },
      mediaState,
      strategyState,
      false,
      { liveFieldsRef, liveMediaRef, progressiveTrackerRef },
    )

    bundle.actions.applyImportedData({ name: 'Heuristic Title', selling_points: 'Old pitch' }, { progressive: true, importSeq: 7, phase: 'heuristic' })
    assert.equal(liveFieldsRef.current.name, 'Heuristic Title')

    // Simulate user editing name mid-stream while leaving selling_points untouched.
    liveFieldsRef.current = { ...liveFieldsRef.current, name: 'Custom User Title' }
    fields.name = 'Custom User Title'

    bundle.actions.applyImportedData(
      { name: 'AI Refined Title', selling_points: 'Refined pitch', brand: 'DemoBrand' },
      { progressive: true, importSeq: 7, phase: 'basics' },
    )
    assert.equal(fields.name, 'Custom User Title')
    assert.equal(fields.selling, 'Refined pitch')
    assert.equal(fields.brand, 'DemoBrand')
  })
})
