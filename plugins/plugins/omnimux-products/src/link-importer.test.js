import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { createLibraryStore } from './library.js'
import { LINK_IMPORT_FAILURE_REASONS, readPageSource } from './page-source-fetcher.js'
import { resolveProductsPaths } from './paths.js'
import { persistProductImages } from './product-images.js'
import { SCREENSHOT_REASON, SCREENSHOT_STATUS, outcomeOf, reportOf } from './screenshot-contract.js'
import {
  IMPORT_DRAFT_EXTRA_KEYS,
  IMPORT_FIELD_KEYS,
  IMPORT_SCREENSHOT_KEYS,
  IMPORT_SCREENSHOT_REPORT_KEYS,
  LinkImportError,
  buildProductFields,
  cleanTitle,
  decodeEntities,
  extractEcommerceGalleryImages,
  extractMarkdownImages,
  extractMetaTags,
  extractPrice,
  importProductFromUrl,
  isNavigationText,
  isNoiseImageUrl,
  isPrivateHost,
  isUsableImport,
  normalizeHostname,
  normalizeImportUrl,
  parseHtmlDocument,
  promotionFromText,
} from './link-importer.js'

const PAGE_URL = 'https://shop.example.com/p/aurora-mug'
const INTERNAL_MARKER = 'INTERNAL ADMIN SECRET'

const PRODUCT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Aurora Mug 350ml | Example Store</title>
  <meta name="description" content="Double-wall ceramic mug that keeps coffee hot for 6 hours. Dishwasher safe.">
  <meta property="og:title" content="Aurora Mug 350ml">
  <meta property="og:description" content="Double-wall ceramic mug that keeps coffee hot for 6 hours.">
  <meta property="og:image" content="/img/aurora-1.jpg">
  <meta property="og:image" content="https://cdn.example.com/aurora-2.jpg">
  <meta property="og:site_name" content="Example Store">
  <meta property="product:price:amount" content="29.90">
  <meta property="product:brand" content="Example Store">
  <link rel="canonical" href="https://shop.example.com/p/aurora-mug">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "Aurora Mug 350ml",
    "sku": "AM-350",
    "brand": { "@type": "Brand", "name": "Aurora" },
    "category": "Home & Kitchen > Drinkware > Mugs",
    "audience": { "@type": "PeopleAudience", "audienceType": "Coffee lovers" },
    "image": ["https://cdn.example.com/aurora-1.jpg"],
    "additionalProperty": [
      { "@type": "PropertyValue", "name": "容量", "value": "350ml" },
      { "@type": "PropertyValue", "name": "材质", "value": "双层陶瓷" }
    ],
    "offers": {
      "@type": "Offer",
      "price": "24.90",
      "priceCurrency": "USD",
      "availability": "https://schema.org/InStock"
    }
  }
  </script>
</head>
<body>
  <ul>
    <li>6 小时长效保温</li>
    <li>Dishwasher safe</li>
  </ul>
  <p>Checkout today and enjoy free shipping on every order.</p>
</body>
</html>`

/**
 * Response stub: `{ html }`, `{ status }`, `{ redirect }` or an Error to throw.
 * @param {number} status
 * @param {string} body
 * @param {Record<string, string>} [headers]
 */
function response(status, body, headers = {}) {
  return new Response(body || null, { status, headers })
}

/**
 * @param {Record<string, { html?: string, status?: number, redirect?: string } | Error>} pages
 */
function stubFetcher(pages) {
  const calls = []
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', redirect: init.redirect })
    const entry = pages[String(url)]
    if (entry === undefined) return response(404, '')
    if (entry instanceof Error) throw entry
    if (entry.redirect) return response(entry.status ?? 302, '', { location: entry.redirect })
    return response(entry.status ?? 200, String(entry.html ?? ''))
  }
  return { fetcher, calls }
}

describe('link importer · url normalization', () => {
  it('upgrades a bare host, drops the hash and tracking params', () => {
    assert.equal(
      normalizeImportUrl('shop.example.com/p/1?utm_source=x&color=red#reviews'),
      'https://shop.example.com/p/1?color=red',
    )
  })

  it('keeps a real path and query untouched, and normalizes the trailing-dot host', () => {
    assert.equal(normalizeImportUrl('https://shop.example.com/p/1?a=1'), 'https://shop.example.com/p/1?a=1')
    assert.equal(normalizeImportUrl('https://shop.example.com./p/1'), 'https://shop.example.com./p/1')
    assert.equal(isPrivateHost('shop.example.com.'), false)
  })

  it('refuses non-http schemes, credentials, and empty input', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/x', '']) {
      assert.throws(() => normalizeImportUrl(bad), (error) => {
        assert.equal(error.code, 'invalid-url')
        return true
      })
    }
    assert.throws(() => normalizeImportUrl('https://user:pw@shop.example.com/p/1'), /credentials/)
  })

  it('refuses every spelling of a loopback, private or metadata address', () => {
    const blocked = [
      'http://127.0.0.1:8080/p',
      'http://localhost/p',
      'http://localhost.:8080/p',
      'http://localhost.localdomain/p',
      'http://[::1]/p',
      'http://[::ffff:127.0.0.1]:8080/p',
      'http://[::ffff:7f00:1]:8080/p',
      'http://[0:0:0:0:0:ffff:169.254.169.254]/p',
      'http://2130706433/p',
      'http://0x7f000001/p',
      'http://0177.0.0.1/p',
      'http://127.1/p',
      'http://0.0.0.0/p',
      'http://10.0.0.5/p',
      'http://172.16.0.1/p',
      'http://172.31.255.254/p',
      'http://192.168.1.9/p',
      'http://169.254.169.254/p',
      'http://100.64.0.1/p',
      'http://224.0.0.1/p',
      'http://[fc00::1]/p',
      'http://[fe80::1]/p',
      'http://[64:ff9b::7f00:1]/p',
      'http://metadata.google.internal/p',
      'http://router.local/p',
    ]
    for (const url of blocked) {
      assert.throws(() => normalizeImportUrl(url), (error) => {
        assert.equal(error.code, 'invalid-url', `expected a refusal for ${url}`)
        return true
      }, `expected a refusal for ${url}`)
    }
  })

  it('still allows ordinary public hosts', () => {
    for (const url of [
      'https://shop.example.com/p/1',
      'http://8.8.8.8/p/1',
      'https://172.32.0.1/p/1',
      'https://[2606:4700:4700::1111]/p/1',
    ]) {
      assert.equal(normalizeImportUrl(url), url)
    }
  })

  it('normalizeHostname folds the spellings of one host together', () => {
    assert.equal(normalizeHostname('LOCALHOST.'), 'localhost')
    assert.equal(normalizeHostname('[::1]'), '::1')
    assert.equal(normalizeHostname('[::ffff:7f00:1]'), '::ffff:7f00:1')
    assert.equal(normalizeHostname('shop.example.com.'), 'shop.example.com')
    assert.equal(normalizeHostname(''), '')
  })

  it('isPrivateHost covers RFC1918, loopback, link-local, CGNAT and IPv6 local scopes', () => {
    for (const host of ['10.1.2.3', '172.20.0.1', '192.168.0.1', '169.254.1.1', '100.100.0.1', '::1', 'fd00::1', 'fe80::2', '::ffff:a9fe:a9fe']) {
      assert.equal(isPrivateHost(host), true, host)
    }
    for (const host of ['example.com', '8.8.4.4', '172.15.0.1', '172.32.0.1', '2606:4700::1111']) {
      assert.equal(isPrivateHost(host), false, host)
    }
  })
})

describe('link importer · page parsing', () => {
  it('reads title, meta, OpenGraph and JSON-LD from one document', () => {
    const page = parseHtmlDocument(PRODUCT_HTML, PAGE_URL)
    assert.equal(page.title, 'Aurora Mug 350ml | Example Store')
    assert.equal(page.meta['og:title'][0], 'Aurora Mug 350ml')
    assert.deepEqual(page.meta['og:image'], ['/img/aurora-1.jpg', 'https://cdn.example.com/aurora-2.jpg'])
    assert.equal(page.canonical, 'https://shop.example.com/p/aurora-mug')
    const product = page.nodes.find((node) => node['@type'] === 'Product')
    assert.equal(product.sku, 'AM-350')
    assert.equal(product.offers.price, '24.90')
  })

  it('survives a JSON-LD block that is not valid JSON', () => {
    const html = '<script type="application/ld+json">{ "@type": "Product", }</script><meta property="og:title" content="T">'
    const page = parseHtmlDocument(html, PAGE_URL)
    assert.equal(page.nodes[0]['@type'], 'Product')
  })

  it('decodes entities and keeps real list rows', () => {
    assert.equal(decodeEntities('Mug &amp; Lid &#215; 2'), 'Mug & Lid × 2')
    const page = parseHtmlDocument(PRODUCT_HTML, PAGE_URL)
    assert.deepEqual(page.bullets, ['6 小时长效保温', 'Dishwasher safe'])
  })

  it('extractMetaTags keeps repeated keys in document order', () => {
    const meta = extractMetaTags('<meta content="a" property="og:image"><meta property="og:image" content="b">')
    assert.deepEqual(meta['og:image'], ['a', 'b'])
  })

  it('cleanTitle splits product name from site name', () => {
    assert.deepEqual(cleanTitle('Aurora Mug 350ml | Example Store'), {
      name: 'Aurora Mug 350ml',
      siteName: 'Example Store',
    })
    assert.equal(cleanTitle(' “Aurora Mug” ').name, 'Aurora Mug')
  })

  it('extractPrice prefers the lowest structured price and ignores bare numbers', () => {
    const page = parseHtmlDocument(PRODUCT_HTML, PAGE_URL)
    assert.equal(extractPrice(page.nodes, page.meta, page.text), '24.9')
    assert.equal(extractPrice([], {}, 'Order in 2024, no price here'), '')
    assert.equal(extractPrice([], {}, 'Now ¥199 起'), '199')
  })

  it('promotionFromText cuts a short line around the promo keyword', () => {
    assert.equal(
      promotionFromText('Aurora Mug 350ml | Example Store Dishwasher safe Checkout today and enjoy free shipping on every order.'),
      'Checkout today and enjoy free shipping on every order.',
    )
    assert.equal(promotionFromText('限时立减 50 元，先到先得'), '限时立减 50 元')
    assert.equal(promotionFromText('A plain product paragraph without offers.'), '')
  })
})

describe('link importer · real e-commerce title cleaning', () => {
  it('strips whole marketing prefixes instead of leaving a dangling bracket', () => {
    const cases = [
      ['【官方旗舰】轻氧羽绒服 90白鸭绒 户外防风 | 山谷户外官方商城', '轻氧羽绒服 90白鸭绒 户外防风', '山谷户外官方商城'],
      ['【新品】Aurora Mug 350ml | Example Store', 'Aurora Mug 350ml', 'Example Store'],
      ['【正品保证】机械键盘 87键 | 数码专营店', '机械键盘 87键', '数码专营店'],
      ['[Official] Aurora Mug | Example Store', 'Aurora Mug', 'Example Store'],
      ['（天猫推荐）轻氧羽绒服 户外防风', '轻氧羽绒服 户外防风', ''],
      ['【官方旗舰】轻氧羽绒服', '轻氧羽绒服', ''],
    ]
    for (const [raw, name, siteName] of cases) {
      const parsed = cleanTitle(raw)
      assert.equal(parsed.name, name, raw)
      assert.equal(parsed.siteName, siteName, raw)
      assert.doesNotMatch(parsed.name, /[】\])）]/, `a dangling bracket survived ${raw}`)
    }
  })

  it('keeps a decoration that is part of the product name', () => {
    assert.equal(cleanTitle('【轻氧羽绒服】户外防风').name, '【轻氧羽绒服】户外防风')
    assert.equal(cleanTitle('[3-pack] Aurora Socks').name, '[3-pack] Aurora Socks')
  })

  it('treats a nav label as no name at all', () => {
    assert.equal(cleanTitle('首页 | Example Store').name, '')
    assert.equal(cleanTitle('Home | Example Store').name, '')
  })
})

describe('link importer · navigation filtering', () => {
  it('recognizes bare and separator-joined navigation rows', () => {
    for (const row of ['首页', '登录', '注册', '购物车', '我的', '全部商品', '菜单', '搜索', '客服', '分类', 'Home', 'Login', 'Cart', 'Menu', 'Sign in / Register', '首页 / 登录']) {
      assert.equal(isNavigationText(row), true, row)
    }
    for (const row of ['6 小时长效保温', 'Dishwasher safe', '650+ 蓬松度，轻至 420g', '']) {
      assert.equal(isNavigationText(row), row === '')
    }
  })

  it('drops navigation rows out of the HTML list instead of calling them selling points', () => {
    const html = `<head><title>Aurora Mug | Store</title></head><body><ul>
<li>首页</li><li>登录</li><li>购物车</li>
<li>6 小时长效保温</li></ul></body>`
    const page = parseHtmlDocument(html, PAGE_URL)
    assert.deepEqual(page.bullets, ['6 小时长效保温'])
    const fields = buildProductFields({ url: PAGE_URL, page })
    assert.equal(fields.selling_points, '6 小时长效保温')
    // The site-name tail must never come back as the brand.
    assert.equal(fields.brand, '')
  })

  it('refuses a page whose whole content was site chrome', () => {
    const html = `<head><title>Aurora Mug | Store</title></head><body><ul>
<li>首页</li><li>登录</li><li>注册</li><li>购物车</li><li>菜单</li>
<li>我的</li><li>全部商品</li><li>搜索</li><li>客服</li></ul></body>`
    const page = parseHtmlDocument(html, PAGE_URL)
    const fields = buildProductFields({ url: PAGE_URL, page })
    assert.equal(fields.selling_points, '')
    assert.equal(fields.features, '')
    assert.equal(fields.brand, '')
    assert.equal(isUsableImport(fields), false)
  })

  it('never reads a nav-only page as a successful import', async () => {
    const html = `<head><title>Aurora Mug | Store</title></head><body><ul>
<li>首页</li><li>登录</li><li>购物车</li></ul></body>`
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html } })
    await assert.rejects(
      () => importProductFromUrl({ url: PAGE_URL, fetcher }),
      (error) => error.code === 'link-import-empty',
    )
  })
})

describe('link importer · field mapping', () => {
  it('maps one parsed page into the canonical field set', () => {
    const page = parseHtmlDocument(PRODUCT_HTML, PAGE_URL)
    const fields = buildProductFields({ url: PAGE_URL, page })

    assert.deepEqual(Object.keys(fields), [...IMPORT_FIELD_KEYS])
    assert.equal(fields.name, 'Aurora Mug 350ml')
    assert.equal(fields.brand, 'Aurora')
    assert.equal(fields.sku, 'AM-350')
    assert.equal(fields.price, '24.9')
    assert.equal(fields.target_audience, 'Coffee lovers')
    assert.equal(fields.link, PAGE_URL)
    assert.equal(fields.selling_points, '6 小时长效保温，Dishwasher safe')
    // Spec pairs outrank prose for features; bullets feed the selling points.
    assert.equal(fields.features, '容量: 350ml，材质: 双层陶瓷')
    assert.match(fields.promotion, /free shipping/i)
    assert.deepEqual(fields.categories, ['Home & Kitchen', 'Drinkware', 'Mugs'])
    assert.equal(fields.images[0], 'https://cdn.example.com/aurora-1.jpg')
    assert.ok(fields.images.includes('https://shop.example.com/img/aurora-1.jpg'))
    assert.ok(fields.images.length <= 8)
  })

  it('never fills price / sku / promotion for a digital offering', () => {
    const page = parseHtmlDocument(PRODUCT_HTML, PAGE_URL)
    const fields = buildProductFields({ url: PAGE_URL, kind: 'digital', page })
    assert.equal(fields.price, '')
    assert.equal(fields.sku, '')
    assert.equal(fields.promotion, '')
    assert.equal(fields.name, 'Aurora Mug 350ml')
  })

  it('reads a Chinese landing page end to end', () => {
    const html = `<!doctype html><html lang="zh-CN"><head>
<title>【官方旗舰】轻氧羽绒服 90白鸭绒 户外防风 | 山谷户外官方商城</title>
<meta name="description" content="90白鹅绒填充，蓬松度650+，防泼水面料，适合冬季通勤与露营。">
<meta property="og:title" content="轻氧羽绒服 90白鸭绒">
<meta property="og:image" content="//cdn.example.cn/img/down-1.jpg">
<meta property="product:price:amount" content="899">
<meta property="product:brand" content="山谷户外">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
 {"@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"首页"},
  {"@type":"ListItem","position":2,"name":"男装"},{"@type":"ListItem","position":3,"name":"羽绒服"}]},
 {"@type":"Product","name":"轻氧羽绒服 90白鸭绒","sku":"SD-DOWN-001","brand":{"@type":"Brand","name":"山谷户外"},
  "category":"服饰 > 男装 > 羽绒服","audience":{"@type":"PeopleAudience","audienceType":"通勤族 / 露营爱好者"},
  "additionalProperty":[{"@type":"PropertyValue","name":"填充物","value":"90% 白鸭绒"},{"@type":"PropertyValue","name":"蓬松度","value":"650+"}],
  "offers":{"@type":"AggregateOffer","lowPrice":"899","highPrice":"1299","priceCurrency":"CNY"}}]}
</script></head><body>
<h2>核心卖点</h2><ul>
<li>650+ 蓬松度，轻至 420g</li>
<li>防泼水面料，雨雪天也能穿</li>
<li>可收纳设计，通勤出差都方便</li>
<li>首页</li></ul>
<p>限时立减 200 元，下单再送收纳袋，全国包邮。</p>
<p>适合冬季通勤与周末露营，日常穿着也很百搭。</p>
</body></html>`
    const page = parseHtmlDocument(html, 'https://shop.example.cn/p/down-jacket')
    const fields = buildProductFields({ url: 'https://shop.example.cn/p/down-jacket', page })
    assert.equal(fields.name, '轻氧羽绒服 90白鸭绒 户外防风')
    assert.equal(fields.brand, '山谷户外')
    assert.equal(fields.sku, 'SD-DOWN-001')
    assert.equal(fields.price, '899')
    assert.equal(fields.target_audience, '通勤族 / 露营爱好者')
    assert.match(fields.selling_points, /650\+ 蓬松度/)
    assert.doesNotMatch(fields.selling_points, /首页/)
    assert.match(fields.promotion, /限时立减|包邮/)
    // Breadcrumb segments first, then the JSON-LD category chain; the
    // breadcrumb root 「首页」 is chrome and never becomes a category.
    assert.deepEqual(fields.categories, ['男装', '羽绒服', '服饰'])
    assert.doesNotMatch(fields.categories.join('，'), /首页/)
    assert.equal(fields.images[0], 'https://cdn.example.cn/img/down-1.jpg')
  })
})

describe('link importer · importProductFromUrl', () => {
  it('fetches the page once, by hand-rolled redirect control', async () => {
    const { fetcher, calls } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const fields = await importProductFromUrl({ url: PAGE_URL, fetcher })
    assert.equal(fields.name, 'Aurora Mug 350ml')
    assert.equal(fields.brand, 'Aurora')
    assert.equal(fields.price, '24.9')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, PAGE_URL)
    assert.equal(calls[0].method, 'GET')
    assert.equal(calls[0].redirect, 'manual')
  })

  it('rejects nonstandard ports before calling the Hub or local fetcher', async () => {
    const calls = []
    const hub = {
      pageFetch: async (url) => { calls.push(url); return null },
      socialData: async ({ url }) => { calls.push(url); return null },
    }
    const fetcher = async (url) => {
      calls.push(url)
      return response(200, PRODUCT_HTML)
    }
    for (const url of [
      'https://shop.example.com:8443/p/aurora-mug',
      'http://shop.example.com:443/p/aurora-mug',
      'https://shop.tiktok.com:8443/view/product/1729400000000000001',
    ]) {
      await assert.rejects(importProductFromUrl({ url, kind: 'physical', hub, fetcher }), {
        code: 'invalid-url',
        message: /standard HTTP/,
      })
      assert.deepEqual(calls, [])
    }

    const result = await importProductFromUrl({ url: 'https://shop.example.com:443/p/aurora-mug', kind: 'physical', hub, fetcher })
    assert.equal(result.name, 'Aurora Mug 350ml')
    assert.deepEqual(calls, [PAGE_URL, PAGE_URL])
  })

  it('rejects a nonstandard port in a redirect before requesting its destination', async () => {
    const target = 'https://shop.example.com:8443/p/aurora-mug'
    const calls = []
    const fetcher = async url => {
      calls.push(String(url))
      return String(url) === PAGE_URL ? Response.redirect(target, 302) : response(200, PRODUCT_HTML)
    }
    await assert.rejects(importProductFromUrl({ url: PAGE_URL, fetcher }), {
      code: 'invalid-url',
      message: /standard HTTP/,
    })
    assert.deepEqual(calls, [PAGE_URL])
  })

  it('refuses a page response without a readable stream', async () => {
    let readWholeBody = false
    const fetcher = async () => ({
      ok: true,
      status: 200,
      text: async () => {
        readWholeBody = true
        return PRODUCT_HTML
      },
    })
    await assert.rejects(importProductFromUrl({ url: PAGE_URL, fetcher }), { code: 'link-import-empty' })
    assert.equal(readWholeBody, false)
  })

  it('follows a public redirect chain and parses the destination', async () => {
    const hop = 'https://shop.example.com/go'
    const final = 'https://shop.example.com/p/aurora-mug?v=2'
    const { fetcher, calls } = stubFetcher({
      [hop]: { status: 301, redirect: final },
      [final]: { html: PRODUCT_HTML },
    })
    const fields = await importProductFromUrl({ url: hop, fetcher })
    assert.equal(fields.name, 'Aurora Mug 350ml')
    assert.deepEqual(calls.map((call) => call.url), [hop, final])
    assert.equal(fields.link, hop)
  })

  it('refuses a redirect into a private host without reading it', async () => {
    for (const target of [
      'http://127.0.0.1:8080/internal',
      'http://localhost.:8080/internal',
      'http://[::ffff:7f00:1]:8080/internal',
      'http://169.254.169.254/latest/meta-data',
    ]) {
      const { fetcher, calls } = stubFetcher({
        [PAGE_URL]: { status: 302, redirect: target },
        [target]: { html: `<title>${INTERNAL_MARKER}</title>` },
      })
      await assert.rejects(
        () => importProductFromUrl({ url: PAGE_URL, fetcher }),
        (error) => {
          assert.ok(error instanceof LinkImportError, `expected a LinkImportError for ${target}`)
          assert.equal(error.code, 'invalid-url')
          return true
        },
        `expected a refusal for ${target}`,
      )
      assert.deepEqual(calls.map((call) => call.url), [PAGE_URL], `a request reached ${target}`)
    }
  })

  it('refuses a redirect loop and an endless chain', async () => {
    const a = 'https://shop.example.com/a'
    const b = 'https://shop.example.com/b'
    const loop = stubFetcher({
      [a]: { status: 302, redirect: b },
      [b]: { status: 302, redirect: a },
    })
    await assert.rejects(
      () => importProductFromUrl({ url: a, fetcher: loop.fetcher }),
      (error) => error.code === 'link-import-failed',
    )

    const chain = {}
    for (let index = 0; index < 9; index += 1) {
      chain[`https://shop.example.com/h${String(index)}`] = {
        status: 302,
        redirect: `https://shop.example.com/h${String(index + 1)}`,
      }
    }
    const endless = stubFetcher(chain)
    await assert.rejects(
      () => importProductFromUrl({ url: 'https://shop.example.com/h0', fetcher: endless.fetcher }),
      (error) => error.code === 'link-import-failed',
    )
  })

  it('reports link-import-failed when the page refuses to serve', async () => {
    for (const plan of [
      { [PAGE_URL]: { status: 500 } },
      { [PAGE_URL]: { status: 403 } },
      { [PAGE_URL]: new Error('socket hang up') },
      { [PAGE_URL]: { status: 302 } },
    ]) {
      const { fetcher } = stubFetcher(plan)
      await assert.rejects(
        () => importProductFromUrl({ url: PAGE_URL, fetcher }),
        (error) => {
          assert.ok(error instanceof LinkImportError)
          assert.equal(error.code, 'link-import-failed')
          return true
        },
      )
    }
  })

  it('returns a stable read failure without sending transport error text', async () => {
    const fetcher = async () => { throw new Error('fixture_transport_detail') }
    await assert.rejects(importProductFromUrl({ url: PAGE_URL, fetcher }), {
      code: 'link-import-failed',
      message: 'the page could not be read',
    })
  })

  it('reports link-import-empty for an empty body and for a page with no product information', async () => {
    for (const html of ['', '   ', '<html><head></head><body><div id="app"></div></body></html>']) {
      const { fetcher } = stubFetcher({ [PAGE_URL]: { html } })
      await assert.rejects(
        () => importProductFromUrl({ url: PAGE_URL, fetcher }),
        (error) => error.code === 'link-import-empty',
      )
    }
  })

  it('rejects an invalid link before any network call', async () => {
    const { fetcher, calls } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    await assert.rejects(
      () => importProductFromUrl({ url: 'localhost:3000/p', fetcher }),
      (error) => error.code === 'invalid-url',
    )
    assert.equal(calls.length, 0)
  })

  it('never reads a real loopback server, in any spelling', async () => {
    let hits = 0
    const server = createServer((req, res) => {
      hits += 1
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<!doctype html><html><head><title>${INTERNAL_MARKER}</title></head><body>internal only</body></html>`)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      for (const url of [
        `http://127.0.0.1:${String(port)}/internal`,
        `http://localhost:${String(port)}/internal`,
        `http://localhost.:${String(port)}/internal`,
        `http://[::ffff:127.0.0.1]:${String(port)}/internal`,
        `http://[::ffff:7f00:1]:${String(port)}/internal`,
        `http://2130706433:${String(port)}/internal`,
      ]) {
        await assert.rejects(
          () => importProductFromUrl({ url, fetcher: fetch, timeoutMs: 3000 }),
          (error) => {
            assert.ok(error instanceof LinkImportError, `expected a guard, got ${String(error)} for ${url}`)
            assert.equal(error.code, 'invalid-url')
            return true
          },
          `expected a refusal for ${url}`,
        )
      }
      assert.equal(hits, 0, 'the loopback server must never be reached')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

const BRAND_REPORT_DATA = {
  brand_basic_info: {
    company: {
      name: 'MiniMax',
      website: 'https://platform.example.com/product/open-platform',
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
    product_offering: ['文本模型 API'],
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

const PHYSICAL_REPORT_DATA = {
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

const DIGITAL_PAGE_URL = 'https://platform.example.com/product/open-platform'
const DIGITAL_HTML = `<!doctype html><html lang="zh-CN"><head>
<title>MiniMax 开放平台 | MiniMax</title>
<meta property="og:description" content="一站式多模态模型服务，支持免费试用与预约演示。">
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"SoftwareApplication","name":"MiniMax 开放平台","applicationCategory":"AI 平台"}
</script>
</head><body><p>找到我们：support@example.com 会员专线 400-000-0000</p></body></html>`

/** A hub double: the two seams, each recording what it was asked for. */
function stubHub(over = {}) {
  const calls = { headlessSkill: [], pageFetch: [] }
  return {
    calls,
    hub: {
      async pageFetch(url) {
        calls.pageFetch.push(url)
        if (over.pageFetchThrows) throw new Error('reader unavailable')
        return { mode: 'live', url, title: 'MiniMax 开放平台', pageContent: over.pageContent ?? '# MiniMax 开放平台\n\n一站式多模态模型服务' }
      },
      headlessSkill: {
        async run(request) {
          calls.headlessSkill.push(request)
          if (over.headlessThrows) throw new Error('no key configured')
          return { data: over.data ?? BRAND_REPORT_DATA, model: request.model || 'hub-default-model' }
        },
      },
    },
  }
}

describe('link importer · hub model analysis', () => {
  it('reads a brand site into a full six-module strategy, end to end', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub, calls } = stubHub()
    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, kind: 'physical', fetcher, hub })

    // A page that advertises no goods is read as a brand site, whatever the form said.
    assert.equal(draft.kind, 'digital')
    assert.equal(draft.analysis.mode, 'model')
    assert.equal(draft.analysis.model, 'hub-default-model')
    assert.equal(draft.analysis.reason, null)
    assert.deepEqual(Object.keys(draft.brand_strategy), [
      'brand_basic_info',
      'content_angles',
      'tone_and_voice',
      'identity_and_product',
      'mission_and_positioning',
      'market_and_competition',
    ])
    assert.equal(draft.name, 'MiniMax 开放平台')
    assert.equal(draft.brand, 'MiniMax')
    assert.equal(draft.link, DIGITAL_PAGE_URL)
    // Digital offerings never carry price / sku / promotion.
    assert.equal(draft.price, '')
    assert.equal(draft.sku, '')
    assert.equal(draft.promotion, '')

    // The hub read the page and the headlessSkill got that Markdown.
    assert.deepEqual(calls.pageFetch, [DIGITAL_PAGE_URL])
    assert.equal(calls.headlessSkill.length, 1)
    assert.equal(calls.headlessSkill[0].skillName, 'products-brand-strategy')
    assert.equal(calls.headlessSkill[0].model, undefined)
    assert.match(calls.headlessSkill[0].input, /MiniMax 开放平台/)
    assert.deepEqual(Object.keys(draft), [...IMPORT_FIELD_KEYS, ...IMPORT_DRAFT_EXTRA_KEYS])
  })

  it('routes a bare software host to the brand skill on the URL alone', async () => {
    // The regression: a SaaS landing page whose copy reads like nothing in
    // particular, with the form left on the physical default. Only the host
    // says what the page is, so the host has to be enough.
    const host = 'https://docs.acme.ai/'
    const html = '<!doctype html><html lang="en"><head><title>Acme</title></head><body><main><p>Ship faster.</p></main></body></html>'
    const { fetcher } = stubFetcher({ [host]: { html } })
    const { hub, calls } = stubHub({ pageFetchThrows: true })
    const draft = await importProductFromUrl({ url: host, kind: 'physical', fetcher, hub })

    assert.equal(draft.kind, 'digital')
    assert.equal(draft.analysis.mode, 'model')
    assert.deepEqual(Object.keys(draft.brand_strategy), [
      'brand_basic_info',
      'content_angles',
      'tone_and_voice',
      'identity_and_product',
      'mission_and_positioning',
      'market_and_competition',
    ])
    assert.equal(calls.headlessSkill.length, 1)
    // The brand skill ran, not the physical listing one.
    assert.equal(calls.headlessSkill[0].skillName, 'products-brand-strategy')
  })

  it('extracts a physical listing with the products-physical-import skill', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const { hub, calls } = stubHub({ data: PHYSICAL_REPORT_DATA })
    const draft = await importProductFromUrl({ url: PAGE_URL, kind: 'physical', fetcher, hub })

    assert.equal(draft.kind, 'physical')
    assert.equal(draft.analysis.mode, 'model')
    assert.equal(draft.brand_strategy, null)
    assert.equal(draft.name, 'Aurora Mug 350ml')
    assert.equal(draft.price, '24.9')
    assert.equal(draft.sku, 'AM-350')
    assert.deepEqual(draft.categories, ['physicalproduct', 'home', 'drinkware'])
    assert.equal(calls.headlessSkill[0].skillName, 'products-physical-import')
  })

  it('hands the physical skill the page body, not just the URL', async () => {
    const body = 'Aurora Mug 350ml：双层陶瓷内胆，6 小时长效保温，防滑硅胶底座'
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const { hub, calls } = stubHub({ data: PHYSICAL_REPORT_DATA, pageContent: body })
    const draft = await importProductFromUrl({ url: PAGE_URL, kind: 'physical', fetcher, hub })

    assert.equal(draft.kind, 'physical')
    assert.equal(calls.headlessSkill.length, 1)
    assert.equal(calls.headlessSkill[0].skillName, 'products-physical-import')
    assert.ok(
      calls.headlessSkill[0].input.includes(body),
      'the page body must reach the physical skill',
    )
    assert.ok(calls.headlessSkill[0].input.includes(PAGE_URL))
  })

  it('falls back to its own page read when the hub reader fails', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub, calls } = stubHub({ pageFetchThrows: true })
    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub })
    assert.equal(draft.analysis.mode, 'model')
    // The skill still got input: the text extracted from the document itself.
    assert.equal(calls.headlessSkill.length, 1)
    assert.match(calls.headlessSkill[0].input, /一站式多模态模型服务，支持免费试用与预约演示/)
  })

  it('still answers a draft when the model is not configured', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const { hub } = stubHub({ headlessThrows: true })
    const draft = await importProductFromUrl({ url: PAGE_URL, kind: 'physical', fetcher, hub })

    assert.equal(draft.analysis.mode, 'heuristic')
    assert.match(draft.analysis.reason, /大模型调用失败/)
    assert.equal(draft.analysis.model, null)
    assert.equal(draft.brand_strategy, null)
    // The local extraction is untouched by the failed model call.
    assert.equal(draft.name, 'Aurora Mug 350ml')
    assert.equal(draft.selling_points, '6 小时长效保温，Dishwasher safe')
    assert.equal(draft.price, '24.9')
  })

  it('says so when no hub is loaded at all, and never throws for it', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const draft = await importProductFromUrl({ url: PAGE_URL, fetcher })
    assert.equal(draft.analysis.mode, 'heuristic')
    assert.match(draft.analysis.reason, /无头技能大模型通道/)
    assert.equal(draft.kind, 'physical')
    assert.equal(draft.name, 'Aurora Mug 350ml')
  })

  it('keeps a page that only the hub could read usable', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: new Error('socket hang up') })
    const { hub } = stubHub({ pageContent: 'MiniMax 开放平台提供一站式多模态模型服务，支持免费试用与预约演示。' })
    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub })
    assert.equal(draft.kind, 'digital')
    assert.equal(draft.analysis.mode, 'model')
    assert.equal(draft.name, 'MiniMax 开放平台')
    assert.equal(draft.brand_strategy.identity_and_product.core_identity, '一站式多模态模型服务')
  })

  it('fails as an empty import only when neither the page nor the model gave anything', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: '<head><title>MiniMax</title></head><body></body>' } })
    const { hub } = stubHub({ headlessThrows: true, pageFetchThrows: true })
    await assert.rejects(
      () => importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub }),
      (error) => error.code === 'link-import-empty',
    )
  })
})

/* ------------------------------------------------------------------ *
 * Website screenshots: the three extra keys of a digital draft (spec §2.3)
 * ------------------------------------------------------------------ */

const SHOT_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

const scratchDirs = []
function shotsHome() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-shots-import-'))
  scratchDirs.push(dir)
  return dir
}

afterEach(() => {
  while (scratchDirs.length > 0) {
    const dir = scratchDirs.pop()
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best effort in teardown.
    }
  }
})

/** A capture seam that answers both viewports, or fails on request. */
function stubCapture(over = {}) {
  const calls = []
  const capture = async (request) => {
    calls.push(request)
    if (over.throws) throw new Error('the screenshot chain exploded')
    if (over.failAll) {
      return {
        outcomes: [
          outcomeOf('desktop', false, {}, 0, SCREENSHOT_REASON.NAV_TIMEOUT),
          outcomeOf('mobile', false, {}, 0, SCREENSHOT_REASON.NAV_TIMEOUT),
        ],
        report: reportOf([
          outcomeOf('desktop', false, {}, 0, SCREENSHOT_REASON.NAV_TIMEOUT),
          outcomeOf('mobile', false, {}, 0, SCREENSHOT_REASON.NAV_TIMEOUT),
        ], null),
      }
    }
    if (over.desktopOnly) {
      const outcomes = [outcomeOf('desktop', true, { width: 1440, height: 900 }, SHOT_PNG.length, null, SHOT_PNG)]
      return { outcomes, report: reportOf(outcomes, null) }
    }
    const outcomes = [
      outcomeOf('desktop', true, { width: 1440, height: 900 }, SHOT_PNG.length, null, SHOT_PNG),
      outcomeOf('mobile', true, { width: 390, height: 844 }, SHOT_PNG.length, null, SHOT_PNG),
    ]
    return { outcomes, report: reportOf(outcomes, null) }
  }
  return { capture, calls }
}

describe('link importer · website screenshots', () => {
  it('returns both screenshots, desktop first, and makes it the cover', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const home = shotsHome()
    const paths = resolveProductsPaths({ homeDir: home })
    const { capture, calls } = stubCapture()

    const draft = await importProductFromUrl({
      url: DIGITAL_PAGE_URL,
      fetcher,
      hub,
      paths,
      captureScreenshots: capture,
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].kind, 'digital')
    assert.equal(draft.screenshots.status, SCREENSHOT_STATUS.CAPTURED)
    assert.equal(draft.screenshots.reason, null)
    assert.deepEqual(draft.screenshots.viewports.map((row) => [row.kind, row.ok]), [['desktop', true], ['mobile', true]])

    assert.equal(draft.media.length, 2)
    assert.deepEqual(draft.media.map((row) => row.original_name.includes('-desktop-')), [true, false])
    assert.equal(draft.cover_media_id, draft.media[0].id)
  })

  it('writes real files under the products media directory, 0o700 / 0o600', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture()

    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture })

    assert.equal(statSync(paths.mediaDir).mode & 0o777, 0o700)
    for (const row of draft.media) {
      assert.equal(row.real_path.startsWith(join(paths.mediaDir, 'site-')), true)
      assert.equal(statSync(row.real_path).mode & 0o777, 0o600)
      assert.equal(readFileSync(row.real_path).length, SHOT_PNG.length)
      assert.match(row.id, /^med_[0-9a-f]{8}$/)
    }
  })

  it('hands the library media ids it keeps, so the cover still resolves after a write', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture()

    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture })
    const library = createLibraryStore({ paths })
    const saved = library.add({
      name: draft.name,
      kind: 'digital',
      link: draft.link,
      media: draft.media,
      cover_media_id: draft.cover_media_id,
    })

    assert.equal(saved.media.length, 2)
    assert.deepEqual(saved.media.map((row) => row.id), draft.media.map((row) => row.id))
    assert.equal(saved.cover_media_id, draft.cover_media_id)
    assert.equal(saved.cover.id, draft.media[0].id)
  })

  it('degrades to the one viewport that landed and makes it the cover', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture({ desktopOnly: true })

    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture })
    assert.equal(draft.media.length, 1)
    assert.equal(draft.media[0].original_name.includes('-desktop-'), true)
    assert.equal(draft.cover_media_id, draft.media[0].id)
    assert.equal(draft.screenshots.status, SCREENSHOT_STATUS.CAPTURED)
  })

  it('answers a complete draft with empty media when both viewports fail', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture({ failAll: true })

    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture })
    assert.deepEqual(draft.media, [])
    assert.equal(draft.cover_media_id, null)
    assert.equal(draft.screenshots.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(draft.screenshots.reason, SCREENSHOT_REASON.NAV_TIMEOUT)
    // The text and the strategy are untouched by a screenshot failure.
    assert.equal(draft.name, 'MiniMax 开放平台')
    assert.equal(draft.brand_strategy.identity_and_product.core_identity, '一站式多模态模型服务')
    assert.equal(draft.analysis.mode, 'model')
  })

  it('answers a complete draft when the capture seam itself throws', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture({ throws: true })

    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture })
    assert.deepEqual(draft.media, [])
    assert.equal(draft.cover_media_id, null)
    assert.equal(draft.screenshots.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(draft.name, 'MiniMax 开放平台')
  })

  it('degrades to skipped/no-browser when no capture seam is wired at all', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    const { hub } = stubHub()
    const draft = await importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub })

    assert.deepEqual(draft.media, [])
    assert.equal(draft.cover_media_id, null)
    assert.equal(draft.screenshots.status, SCREENSHOT_STATUS.SKIPPED)
    assert.equal(draft.screenshots.reason, SCREENSHOT_REASON.NO_BROWSER)
  })

  it('never touches the browser for an explicit physical request', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const { capture, calls } = stubCapture()
    const draft = await importProductFromUrl({
      url: PAGE_URL,
      kind: 'physical',
      fetcher,
      captureScreenshots: capture,
    })

    assert.equal(draft.kind, 'physical')
    assert.deepEqual(calls, [], 'a physical request must never start the browser chain')
    for (const key of IMPORT_SCREENSHOT_REPORT_KEYS) {
      assert.equal(key in draft, false, `${key} is a digital-only key`)
    }
    // 实物没有落盘 seam 时媒体是空数组，而不是缺键：客户端只需一套读法。
    assert.deepEqual(draft.media, [])
    assert.equal(draft.cover_media_id, null)
  })

  it('puts the product images a physical listing carried into the media list, first one as cover', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture, calls } = stubCapture()
    const written = []
    const persistProductImages = async (args) => {
      written.push(args)
      return [
        { id: 'med_img1', real_path: join(args.paths.mediaDir, 'product-1.jpg'), original_name: 'product-1.jpg' },
        { id: 'med_img2', real_path: join(args.paths.mediaDir, 'product-2.jpg'), original_name: 'product-2.jpg' },
      ]
    }

    const draft = await importProductFromUrl({
      url: PAGE_URL,
      kind: 'physical',
      fetcher,
      paths,
      captureScreenshots: capture,
      persistProductImages,
    })

    assert.deepEqual(calls, [])
    assert.equal(written.length, 1)
    assert.deepEqual(written[0].images, draft.images)
    assert.equal(written[0].paths, paths)
    assert.equal(written[0].fetcher, fetcher)
    assert.equal(draft.media.length, 2)
    assert.equal(draft.cover_media_id, 'med_img1', 'the first product image is the cover')
    assert.equal('screenshots' in draft, false)
  })

  it('answers an empty gallery when the image seam is missing or fails', async () => {
    const { fetcher } = stubFetcher({ [PAGE_URL]: { html: PRODUCT_HTML } })
    const missing = await importProductFromUrl({ url: PAGE_URL, kind: 'physical', fetcher })
    assert.deepEqual(missing.media, [])
    assert.equal(missing.cover_media_id, null)

    const throwing = await importProductFromUrl({
      url: PAGE_URL,
      kind: 'physical',
      fetcher,
      paths: resolveProductsPaths({ homeDir: shotsHome() }),
      persistProductImages: () => { throw new Error('disk on fire') },
    })
    assert.deepEqual(throwing.media, [])
    assert.equal(throwing.name, missing.name, 'a broken image seam never costs the text fields')
  })

  it('starts the capture alongside the model call, not after it', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: DIGITAL_HTML } })
    let releaseModel = () => {}
    const gate = new Promise((resolve) => { releaseModel = resolve })
    let captureStarted = false

    const hub = {
      async pageFetch(url) {
        return { mode: 'live', url, title: 'MiniMax 开放平台', pageContent: '# MiniMax 开放平台\n\n一站式多模态模型服务' }
      },
      headlessSkill: {
        async run(request) {
          await gate
          return { data: BRAND_REPORT_DATA, model: request.model }
        },
      },
    }

    const pending = importProductFromUrl({
      url: DIGITAL_PAGE_URL,
      fetcher,
      hub,
      captureScreenshots: () => {
        captureStarted = true
        return Promise.resolve({ outcomes: [], report: reportOf([], SCREENSHOT_REASON.NO_BROWSER) })
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(captureStarted, true, 'the browser work must overlap the seconds the model spends thinking')
    releaseModel()
    const draft = await pending
    assert.equal(draft.name, 'MiniMax 开放平台')
  })

  it('never writes a screenshot when the draft turns out unusable', async () => {
    const { fetcher } = stubFetcher({ [DIGITAL_PAGE_URL]: { html: '<head><title>MiniMax</title></head><body></body>' } })
    const { hub } = stubHub({ headlessThrows: true, pageFetchThrows: true })
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const { capture } = stubCapture()

    await assert.rejects(
      () => importProductFromUrl({ url: DIGITAL_PAGE_URL, fetcher, hub, paths, captureScreenshots: capture }),
      (error) => error.code === 'link-import-empty',
    )
    const { existsSync } = await import('node:fs')
    assert.equal(existsSync(paths.mediaDir), false, 'a rejected import must leave no orphan PNG behind')
  })

  it('documents the three screenshot keys in the draft contract', () => {
    for (const key of IMPORT_SCREENSHOT_KEYS) {
      assert.equal(IMPORT_DRAFT_EXTRA_KEYS.includes(key), true, key)
    }
  })
})

describe('link importer · ecommerce product images', () => {
  it('extracts hiRes and dynamic images from Amazon-style HTML', () => {
    const html = `
      <div id="imageBlock">
        <img id="landingImage" src="https://m.media-amazon.com/images/I/default.jpg"
             data-old-hires="https://m.media-amazon.com/images/I/61Ga90juB1L._AC_SL1500_.jpg"
             data-a-dynamic-image="{&quot;https://m.media-amazon.com/images/I/61Ga90juB1L._AC_SX679_.jpg&quot;:[679,679]}" />
      </div>
      <script>
        P.register('colorImages', function() {
          return {
            'colorImages': { 'initial': A.$.parseJSON('[{"hiRes":"https://m.media-amazon.com/images/I/71LLv0gL8JL._AC_SL1500_.jpg","thumb":"...","large":"https://m.media-amazon.com/images/I/71LLv0gL8JL._AC_.jpg"}]') }
          };
        });
      </script>
    `
    const images = extractEcommerceGalleryImages(html)
    assert.ok(images.includes('https://m.media-amazon.com/images/I/71LLv0gL8JL._AC_SL1500_.jpg'))
    assert.ok(images.includes('https://m.media-amazon.com/images/I/61Ga90juB1L._AC_SL1500_.jpg'))
    assert.ok(images.includes('https://m.media-amazon.com/images/I/61Ga90juB1L._AC_SX679_.jpg'))
  })

  it('filters noise, sprite, and tracking images from candidate pool', () => {
    assert.equal(isNoiseImageUrl('https://m.media-amazon.com/images/G/09/gno/sprites/nav-sprite-global.png'), true)
    assert.equal(isNoiseImageUrl('https://images-na.ssl-images-amazon.com/images/G/01/x-locale/common/transparent-pixel.gif'), true)
    assert.equal(isNoiseImageUrl('https://fls-fe.amazon.co.jp/1/batch/1/OP/$uedata=s'), true)
    assert.equal(isNoiseImageUrl('https://m.media-amazon.com/images/I/61Ga90juB1L._AC_SL1500_.jpg'), false)
  })

  it('extracts images from markdown text in hub fallback read', () => {
    const md = `
      # Product Overview
      ![Main Shot](https://cdn.example.com/products/hero-1.jpg)
      Some description text.
      <img src="https://cdn.example.com/products/detail-2.jpg" alt="Detail" />
    `
    const images = extractMarkdownImages(md)
    assert.deepEqual(images, [
      'https://cdn.example.com/products/hero-1.jpg',
      'https://cdn.example.com/products/detail-2.jpg',
    ])
  })

  it('prioritizes high resolution product gallery images ahead of generic tags', () => {
    const html = `
      <head><title>Test Vitamins | Amazon</title></head>
      <body>
        <!-- Header icons -->
        <img src="https://m.media-amazon.com/images/G/09/sprites.png" />
        <img src="https://images-na.ssl-images-amazon.com/images/G/01/transparent-pixel.gif" />
        <img src="https://fls-fe.amazon.co.jp/batch/uedata" />
        <!-- Product block -->
        <img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/main-hires.jpg" src="https://m.media-amazon.com/images/I/main-low.jpg" />
        <script>
          'colorImages': { 'initial': A.$.parseJSON('[{"hiRes":"https://m.media-amazon.com/images/I/gallery-hires-2.jpg"}]') }
        </script>
      </body>
    `
    const page = parseHtmlDocument(html, 'https://www.amazon.co.jp/dp/123')
    const fields = buildProductFields({ url: 'https://www.amazon.co.jp/dp/123', kind: 'physical', page })
    assert.equal(fields.images[0], 'https://m.media-amazon.com/images/I/gallery-hires-2.jpg')
    assert.ok(fields.images.includes('https://m.media-amazon.com/images/I/main-hires.jpg'))
    assert.equal(fields.images.some(u => isNoiseImageUrl(u)), false)
  })

  it('readCapped streams HTML and cancels oversized chunked body without buffering all chunks', async () => {
    let pulls = 0
    let cancelled = false
    const chunkText = `<p>${'x'.repeat(128 * 1024 - 7)}</p>`
    const stream = new ReadableStream({
      pull(controller) {
        pulls += 1
        const prefix = pulls === 1
          ? '<!doctype html><html><head><title>Capped Demo Product</title><meta property="og:title" content="Capped Demo Product"/><meta property="og:description" content="Insulated travel mug for everyday commuting."/></head><body><h1>Capped Demo Product</h1>'
          : ''
        controller.enqueue(Buffer.from(`${prefix}${chunkText}`, 'utf8'))
        if (pulls >= 30) controller.close()
      },
      cancel() {
        cancelled = true
      },
    })
    const draft = await importProductFromUrl({
      url: 'https://shop.example.com/capped',
      kind: 'physical',
      fetcher: async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } }),
    })
    assert.equal(cancelled, true, 'oversized HTML body stream must be cancelled early')
    assert.equal(pulls < 10, true, `expected early stream stop before pulling all 30 chunks, got ${pulls}`)
    assert.equal(draft.name.includes('Capped Demo Product'), true)
  })

  it('classifies failure reasons accurately across proxy, site-blocked, timeout, network, cloud, and HTTPS->HTTP downgrade', async () => {
    const cases = [
      {
        label: 'proxy-blocked',
        fetcher: async () => { throw Object.assign(new Error('fake-ip refused'), { code: 'proxy-fake-ip-blocked' }) },
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED,
      },
      {
        label: 'proxy-connect-failed',
        fetcher: async () => { throw Object.assign(new Error('proxy down'), { code: 'proxy-connect-failed' }) },
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED,
      },
      {
        label: 'proxy-connect-failed-403',
        fetcher: async () => { throw Object.assign(new Error('proxy forbidden'), { code: 'proxy-connect-failed', status: 403 }) },
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED,
      },
      {
        label: 'http-407-proxy-auth',
        fetcher: async () => response(407, 'proxy auth required'),
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED,
      },
      {
        label: 'site-blocked-403',
        fetcher: async () => response(403, 'forbidden'),
        hub: { pageFetch: async () => { throw Object.assign(new Error('unconfigured'), { code: 'omnimux-unconfigured' }) } },
        expected: LINK_IMPORT_FAILURE_REASONS.SITE_BLOCKED,
      },
      {
        label: 'timeout',
        fetcher: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) },
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.TIMEOUT,
      },
      {
        label: 'network-unreachable',
        fetcher: async () => { throw Object.assign(new Error('dns miss'), { code: 'ENOTFOUND' }) },
        hub: null,
        expected: LINK_IMPORT_FAILURE_REASONS.NETWORK_UNREACHABLE,
      },
      {
        label: 'cloud-unavailable',
        fetcher: async () => { throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }) },
        hub: { pageFetch: async () => { throw Object.assign(new Error('login needed'), { code: 'needs-omnimux' }) } },
        expected: LINK_IMPORT_FAILURE_REASONS.CLOUD_UNAVAILABLE,
      },
    ]

    for (const tc of cases) {
      await assert.rejects(
        importProductFromUrl({ url: 'https://brand.example.com/p', fetcher: tc.fetcher, hub: tc.hub }),
        (err) => err instanceof LinkImportError && err.code === 'link-import-failed' && err.reason === tc.expected,
        tc.label,
      )
    }

    // HTTPS -> HTTP redirect downgrade under Fake-IP loses exemption and classifies as proxy-blocked.
    await assert.rejects(
      importProductFromUrl({
        url: 'https://brand.example.com/start',
        publicFetchDeps: {
          lookup: async () => [{ address: '198.18.56.154', family: 4 }],
          request: (target, options, done) => {
            const req = new EventEmitter()
            req.destroy = () => {}
            req.end = () => {
              options.lookup(target.hostname, {}, (err) => {
                if (err) { req.emit('error', err); return }
                const incoming = Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'http://brand.example.com/plain' } })
                done(incoming)
              })
            }
            return req
          },
        },
        hub: null,
      }),
      (err) => err instanceof LinkImportError && err.code === 'link-import-failed' && err.reason === LINK_IMPORT_FAILURE_REASONS.PROXY_BLOCKED,
    )
  })
})

describe('link importer · local-first fetch, T=0 digital shots, concurrent images, and progressive events', () => {
  it('returns rich local SSR HTML without waiting for a hanging cloud reader and aborts the reader signal', async () => {
    let readerSignal = null
    const hub = {
      pageFetch: (_url, exec) => new Promise(() => {
        readerSignal = exec?.signal ?? null
      }),
    }
    const richHtml = `<!doctype html><html><head><title>星镜拍 | 定制出镜形象</title><meta name="description" content="星镜拍是专为女性创作者打造的形象妆造与动作复刻视频应用。"></head><body><h1>星镜拍</h1><p>${'一张基准照生成统一光影成片，支持多场景妆造与爆款动作复刻，适合短视频与电商创作者持续产出高品质视频内容。'.repeat(5)}</p></body></html>`
    const start = performance.now()
    const draft = await importProductFromUrl({
      url: 'https://brand.example.com/ssr',
      kind: 'digital',
      hub,
      readerTimeoutMs: 5000,
      hubGraceMs: 40,
      fetcher: async () => response(200, richHtml),
    })
    const elapsedMs = performance.now() - start
    assert.equal(draft.name, '星镜拍')
    assert.equal(elapsedMs < 350, true, `expected local-first return under 350ms, got ${Math.round(elapsedMs)}ms`)
    assert.equal(readerSignal?.aborted, true)
  })

  it('waits for the bounded cloud reader when local HTML is a thin SPA shell', async () => {
    const spaHtml = '<!doctype html><html><head><title></title></head><body><div id="app"></div></body></html>'
    let hubCalled = 0
    const draft = await importProductFromUrl({
      url: 'https://spa.example.com/',
      kind: 'digital',
      readerTimeoutMs: 2000,
      fetcher: async () => response(200, spaHtml),
      hub: {
        pageFetch: async () => {
          hubCalled += 1
          await new Promise((r) => setTimeout(r, 120))
          return {
            mode: 'live',
            title: 'Cloud Rendered App',
            pageContent: '# Cloud Rendered App\n\nComplete SaaS product description fetched by reader.',
          }
        },
        headlessSkill: {
          run: async () => ({ data: BRAND_REPORT_DATA, model: 'hub-model' }),
        },
      },
    })
    assert.equal(hubCalled, 1)
    assert.equal(draft.kind, 'digital')
    assert.equal(draft.name, 'MiniMax 开放平台')
  })

  it('starts digital screenshot capture at T=0 alongside readPageSource and cancels it if fetch fails', async () => {
    let shotSignal = null
    let shotStartedAtFetch = false
    await assert.rejects(
      () => importProductFromUrl({
        url: DIGITAL_PAGE_URL,
        kind: 'digital',
        fetcher: async () => {
          shotStartedAtFetch = shotSignal !== null
          throw new Error('network failed')
        },
        captureScreenshots: ({ signal }) => {
          shotSignal = signal
          return new Promise(() => {})
        },
      }),
      (err) => err.code === 'link-import-failed',
    )
    assert.equal(shotStartedAtFetch, true)
    assert.equal(shotSignal?.aborted, true)
  })

  it('emits ordered progressive stage and patch events for digital imports', async () => {
    const stages = []
    const patches = []
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const fetcher = async () => response(200, DIGITAL_HTML)
    const { capture } = stubCapture()
    const hub = {
      async pageFetch(url) {
        return { mode: 'live', url, title: 'MiniMax 开放平台', pageContent: '# MiniMax 开放平台\n\n一站式多模态模型服务' }
      },
      headlessSkill: {
        async run(request) {
          if (request.skillName === 'products-digital-basics') {
            await new Promise((r) => setTimeout(r, 15))
            return {
              data: {
                name: 'MiniMax 开放平台',
                brand: 'MiniMax',
                selling_points: '一站式多模态模型服务',
                target_audience: 'AI 应用开发者',
                categories: ['AI 平台'],
              },
              model: 'fast-model',
            }
          }
          await new Promise((r) => setTimeout(r, 60))
          return { data: BRAND_REPORT_DATA, model: 'strategy-model' }
        },
      },
    }
    const draft = await importProductFromUrl({
      url: DIGITAL_PAGE_URL,
      kind: 'digital',
      fetcher,
      hub,
      paths,
      captureScreenshots: capture,
      onStage: (stage) => stages.push(stage),
      onPatch: (data, phase) => patches.push({ phase, hasMedia: Array.isArray(data?.media) && data.media.length > 0, name: data?.name }),
    })
    assert.equal(draft.analysis.mode, 'model')
    assert.equal(stages[0], 'fetching')
    assert.equal(stages.includes('extracting'), true)
    assert.equal(stages.includes('analyzing-strategy'), true)
    assert.equal(patches[0].phase, 'heuristic')
    assert.equal(patches.some((p) => p.phase === 'media' && p.hasMedia), true)
    assert.equal(patches.some((p) => p.phase === 'basics' && p.name === 'MiniMax 开放平台'), true)
  })

  it('overlaps concurrent physical image downloads with analyzeLandingPage using default index.js wiring and rolls back streamed files on abort', async () => {
    const html = `<!doctype html><html><head><title>Aurora Mug 350ml | Store</title><meta property="og:description" content="Double-wall ceramic mug that keeps drinks hot."></head><body><h1>Aurora Mug 350ml</h1><p>Price $24.90</p><img src="https://cdn.example.com/a.png" /><img src="https://cdn.example.com/b.png" /></body></html>`
    const paths = resolveProductsPaths({ homeDir: shotsHome() })
    const pngBuf = Buffer.from('89504e470d0a1a0a0000000d494844520000012c0000012c', 'hex')
    let imageStartedWhileModelRunning = false
    let releaseModel
    const modelGate = new Promise((resolve) => { releaseModel = resolve })
    let modelRunning = false
    let downloadedCount = 0

    const fetcher = async (target) => {
      if (String(target).includes('cdn.example.com')) {
        if (modelRunning) imageStartedWhileModelRunning = true
        downloadedCount += 1
        return new Response(pngBuf, { status: 200, headers: { 'content-type': 'image/png' } })
      }
      return response(200, html)
    }

    const hub = {
      headlessSkill: {
        run: async () => {
          modelRunning = true
          await modelGate
          modelRunning = false
          return { data: PHYSICAL_REPORT_DATA, model: 'fast-model' }
        },
      },
    }

    // Production index.js always passes default persistProductImages; preload must still overlap.
    const pending = importProductFromUrl({
      url: 'https://shop.example.com/p/aurora-mug',
      kind: 'physical',
      fetcher,
      hub,
      paths,
      persistProductImages,
    })

    for (let i = 0; i < 40 && downloadedCount < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(imageStartedWhileModelRunning, true, 'physical images must start downloading while LLM is still running')
    releaseModel()
    const draft = await pending
    assert.equal(draft.media.length, 2)
    assert.equal(draft.cover_media_id, draft.media[0].id)

    // Streaming abort after patch:media persisted files must roll back all written images.
    const abortPaths = resolveProductsPaths({ homeDir: shotsHome() })
    const controller = new AbortController()
    let sawMediaPatch = false
    const abortHub = {
      headlessSkill: {
        run: ({ signal }) => new Promise((_resolve, reject) => {
          signal?.addEventListener?.('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          }, { once: true })
        }),
      },
    }
    await assert.rejects(
      () => importProductFromUrl({
        url: 'https://shop.example.com/p/aurora-mug',
        kind: 'physical',
        fetcher,
        hub: abortHub,
        paths: abortPaths,
        persistProductImages,
        signal: controller.signal,
        onPatch: (patchData, phase) => {
          if (phase === 'media' && Array.isArray(patchData?.media) && patchData.media.length > 0) {
            sawMediaPatch = true
            controller.abort()
          }
        },
      }),
      (err) => err?.code === 'link-import-aborted',
    )
    assert.equal(sawMediaPatch, true)
    const remainingFiles = existsSync(abortPaths.mediaDir) ? readdirSync(abortPaths.mediaDir) : []
    assert.deepEqual(remainingFiles, [])
  })

  it('rolls back streamed digital screenshots when aborted after patch:media persists', async () => {
    const abortPaths = resolveProductsPaths({ homeDir: shotsHome() })
    const controller = new AbortController()
    const { capture } = stubCapture()
    let sawMediaPatch = false
    const hub = {
      headlessSkill: {
        run: ({ signal }) => new Promise((_resolve, reject) => {
          signal?.addEventListener?.('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          }, { once: true })
        }),
      },
    }
    await assert.rejects(
      () => importProductFromUrl({
        url: DIGITAL_PAGE_URL,
        kind: 'digital',
        fetcher: async () => response(200, DIGITAL_HTML),
        hub,
        paths: abortPaths,
        captureScreenshots: capture,
        signal: controller.signal,
        onPatch: (patchData, phase) => {
          if (phase === 'media' && Array.isArray(patchData?.media) && patchData.media.length > 0) {
            sawMediaPatch = true
            controller.abort()
          }
        },
      }),
      (err) => err?.code === 'link-import-aborted',
    )
    assert.equal(sawMediaPatch, true)
    const remainingFiles = existsSync(abortPaths.mediaDir) ? readdirSync(abortPaths.mediaDir) : []
    assert.deepEqual(remainingFiles, [])
  })

  it('prefers hub markdown title over a bot-challenge local HTML title', async () => {
    const challengeHtml = '<!doctype html><html><head><title>Just a moment...</title></head><body><p>Checking your browser before accessing the site.</p></body></html>'
    const source = await readPageSource({
      url: 'https://brand.example.com/challenge',
      fetcher: async () => response(200, challengeHtml),
      timeoutMs: 2000,
      readerTimeoutMs: 2000,
      hub: {
        pageFetch: async () => ({
          mode: 'live',
          title: 'Real Cloud Product',
          pageContent: '# Real Cloud Product\n\nSaaS platform helping teams automate product content workflows.',
        }),
      },
    })
    assert.equal(source.page.title, 'Real Cloud Product')
    assert.equal(source.title, 'Real Cloud Product')
  })
})
