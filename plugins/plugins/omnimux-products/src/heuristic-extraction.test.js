import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import {
  capText,
  isNavigationText,
  isNoiseImageUrl,
  parseHtmlDocument,
  pickBestSrcsetUrl,
} from './link-html-parser.js'
import { buildProductFields } from './product-field-builder.js'

const PAGE_URL = 'https://shop.example.com/makeup/mascara'

describe('heuristic extraction cleanup', () => {
  it('strips chrome landmarks, custom header-logo safe, noscript, hidden/tablist lists, and pure-link items', () => {
    const html = `<!doctype html>
<html>
<head>
  <title>Double Extend Mascara - L'Oreal Paris</title>
  <meta name="description" content="Lengthening mascara that nourishes lashes.">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "Double Extend Mascara",
    "brand": { "@type": "Brand", "name": "L'Oreal Paris" },
    "sku": "071249149768",
    "additionalProperty": [
      {
        "@type": "PropertyValue",
        "name": "Benefits",
        "value": "Discover Double Extend Beauty Tubes Mascara by L'Oreal Paris. Designed with ultra-nourishing base coat and lengthening top coat for longer-looking, nourished lashes."
      }
    ],
    "offers": { "@type": "Offer", "price": "14.99", "priceCurrency": "USD" }
  }
  </script>
</head>
<body>
  <header class="site-header">
    <header-logo logo="/icons/logo.svg"></header-logo>
    <ul>
      <li>Choose your language: EN</li>
      <li>ES</li>
      <li>New</li>
      <li>Header Promo Item</li>
    </ul>
    <img src="/icons/contact_us_quick_link.png" alt="Contact" />
  </header>
  <nav><ul><li>Menu Item</li></ul></nav>
  <main>
    <noscript><ul><li>Fallback Shade A</li></ul></noscript>
    <ul role="tablist"><li>Live try on</li></ul>
    <ul aria-hidden="true"><li>Hidden tab</li></ul>
    <ul>
      <li><a href="/shade-black">Black</a></li>
      <li><span></span><a href="/related">Related Mascara</a></li>
      <li><button type="button">Compare</button></li>
    </ul>
    <header>
      <img src="/products/mascara-hero.png" alt="Hero" />
    </header>
    <ul>
      <li>Smudge-free tube formula lasts up to 24 hours</li>
      <li>Supports <a href="/warm-water">warm water</a> removal without rubbing</li>
    </ul>
  </main>
  <footer>
    <ul><li>Footer Link</li></ul>
    <img src="/images/footer-icon.png" alt="Footer" />
  </footer>
</body>
</html>`

    const page = parseHtmlDocument(html, PAGE_URL)
    assert.deepEqual(page.bullets, [
      'Smudge-free tube formula lasts up to 24 hours',
      'Supports warm water removal without rubbing',
    ])
    assert.deepEqual(page.images, ['/products/mascara-hero.png'])

    const fields = buildProductFields({ url: PAGE_URL, kind: 'physical', page })
    assert.doesNotMatch(fields.selling_points, /Choose your language|Header Promo|Fallback Shade|Menu Item|Footer Link|Live try on|Related Mascara|Compare/i)
    assert.match(fields.selling_points, /Smudge-free tube formula lasts up to 24 hours/)
    assert.match(fields.selling_points, /warm water removal without rubbing/)
    assert.equal(
      fields.features,
      "Benefits: Discover Double Extend Beauty Tubes Mascara by L'Oreal Paris. Designed with ultra-nourishing base coat and lengthening top coat for longer-looking, nourished lashes.",
    )
  })

  it('keeps content intact when an unclosed chrome tag appears and falls back to structured PropertyValue', () => {
    const html = `<!doctype html>
<html>
<head>
  <title>Mascara - Brand</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "Mascara",
    "additionalProperty": [
      {
        "@type": "PropertyValue",
        "name": "Benefits",
        "value": "Discover Double Extend Beauty Tubes Mascara by Brand. Designed with ultra-nourishing base coat & lengthening top coat for longer-looking, nourished lashes."
      }
    ]
  }
  </script>
</head>
<body>
  <header>Unclosed stray header
  <main>
    <p>Real product description that is definitely longer than forty characters in total.</p>
    <img data-srcset="/media/shot.jpg?w=420 420w,/media/shot.jpg?w=1440 1440w" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Product" />
  </main>
</body>
</html>`
    const page = parseHtmlDocument(html, PAGE_URL)
    const fields = buildProductFields({ url: PAGE_URL, kind: 'physical', page })
    assert.equal(fields.selling_points.includes('nourished lashes.'), true)
    assert.equal(fields.features.includes('nourished lashes.'), true)
    assert.deepEqual(fields.images, ['https://shop.example.com/media/shot.jpg?w=1440'])
  })

  it('rejects locale codes, new badge, and language switchers in isNavigationText', () => {
    for (const chrome of [
      'Choose your language: EN',
      'Select region: US',
      '选择语言：中文',
      'EN',
      'es-MX',
      'EN / ES',
      'zh-CN | Home',
      'New',
    ]) {
      assert.equal(isNavigationText(chrome), true, chrome)
    }
    for (const valid of [
      'Double Extend Mascara',
      'Lengthening top coat',
      'New formula with hyaluronic acid',
      '6 小时长效保温',
    ]) {
      assert.equal(isNavigationText(valid), false, valid)
    }
  })

  it('preserves natural sentence/clause boundaries and trims dangling English words in capText', () => {
    const longBenefit = "Benefits: Discover Double Extend Beauty Tubes Mascara by L'Oreal Paris. Designed with ultra-nourishing base coat for longer lashes."
    assert.equal(capText(longBenefit, 80), "Benefits: Discover Double Extend Beauty Tubes Mascara by L'Oreal Paris.")

    const noPunct = 'Discover Double Extend Beauty Tubes Mascara by L\'Oreal Paris'
    assert.equal(capText(noPunct, 48), 'Discover Double Extend Beauty Tubes Mascara')

    const decimalSentence = 'Provides 1.5x lift for up to 24 hours. Easy warm water removal.'
    assert.equal(capText(decimalSentence, 45), 'Provides 1.5x lift for up to 24 hours.')

    const chineseText = '长效持妆不晕染，温水即可轻松卸除，适合敏感眼部日常通勤使用，刷头贴合睫毛根部。'
    assert.equal(capText(chineseText, 24), '长效持妆不晕染，温水即可轻松卸除')

    fc.assert(fc.property(
      fc.string({ minLength: 0, maxLength: 240 }),
      fc.integer({ min: 10, max: 160 }),
      (text, max) => {
        const out = capText(text, max)
        assert.equal(out.length <= max, true)
        if (text.trim().length <= max) {
          assert.equal(out, text.trim())
        }
      },
    ), { numRuns: 100 })
  })

  it('filters SVG/ICO/icon paths and classes while keeping product words and best srcset resolution', () => {
    const noisy = [
      'https://cdn.example.com/frontend/logo--dark.svg?v=2',
      'https://cdn.example.com/favicon.ico',
      'https://cdn.example.com/assets/icons/mega-menu/contact_us_quick_link.png',
      'https://cdn.example.com/assets/quick-megamenu-my-account-icon.png',
      'https://cdn.example.com/ui/nav-icon.png',
      'https://cdn.example.com/badges/verified.png',
    ]
    for (const url of noisy) {
      assert.equal(isNoiseImageUrl(url), true, url)
    }
    const clean = [
      'https://cdn.example.com/products/iconic-lipstick.jpg',
      'https://cdn.example.com/products/silicone-case.png',
      'https://cdn.example.com/products/071249149768-t2.jpg?w=1440',
    ]
    for (const url of clean) {
      assert.equal(isNoiseImageUrl(url), false, url)
    }

    assert.equal(
      pickBestSrcsetUrl('/img/a.jpg?w=420 420w, /img/a.jpg?w=1440 1440w, /img/a.jpg?w=800 800w'),
      '/img/a.jpg?w=1440',
    )
    assert.equal(
      pickBestSrcsetUrl('https://res.example.com/c_fill,w_400/pic.jpg 400w, https://res.example.com/c_fill,w_1200/pic.jpg 1200w'),
      'https://res.example.com/c_fill,w_1200/pic.jpg',
    )
    assert.equal(
      pickBestSrcsetUrl('https://cdn.example.com/a.svg 2000w, https://cdn.example.com/a.png 800w'),
      'https://cdn.example.com/a.png',
    )

    const html = `<!doctype html><html><body>
      <main>
        <p>Detailed product page body text long enough to qualify as the semantic main content scope.</p>
        <img aria-hidden="true" src="/media/hidden.jpg" />
        <img role="presentation" src="/media/decorative.jpg" />
        <img width="16" height="16" src="/media/tiny.png" />
        <img class="oap-button__img lazyload" data-src="/media/tryon.png" src="data:image/gif;base64,AA==" />
        <img class="product-gallery__img" data-srcset="/media/prod.jpg?w=300 300w,/media/prod.jpg?w=1440 1440w" src="data:image/gif;base64,AA==" />
      </main>
    </body></html>`
    const page = parseHtmlDocument(html, PAGE_URL)
    assert.deepEqual(page.images, ['/media/prod.jpg?w=1440'])
  })

  it('property: space-cut English capText never ends on a dangling preposition or article', () => {
    const bodyWord = fc.constantFrom('mascara', 'lengthening', 'formula', 'nourishing', 'lashes', 'beauty', 'tubes', 'water', 'removal')
    const dangling = fc.constantFrom('by', 'of', 'for', 'with', 'and', 'or', 'to', 'in', 'on', 'at', 'from', 'as', 'the', 'a', 'an')
    fc.assert(fc.property(
      fc.array(bodyWord, { minLength: 5, maxLength: 8 }),
      dangling,
      fc.array(bodyWord, { minLength: 3, maxLength: 5 }),
      (prefixWords, stopWord, tailWords) => {
        const prefix = prefixWords.join(' ') + ' ' + stopWord
        const full = prefix + ' ' + tailWords.join(' ')
        const max = prefix.length + 2
        const out = capText(full, max)
        assert.equal(out.length <= max, true)
        assert.equal(/\s+(?:by|of|for|with|and|or|to|in|on|at|from|as|the|a|an)$/i.test(out), false, `unexpected dangling word in: ${out}`)
      },
    ), { numRuns: 100 })
  })

  it('handles attrOf data-* siblings, unquoted trailing slash, mixed interactive li, srcset grammar, and linear malformed HTML', () => {
    const html = `<!doctype html><html><body>
      <header data-href=https://example.com/><ul><li>Header Nav Item</li></ul></header>
      <main>
        <p>Long enough product description inside main to keep semantic scope active.</p>
        <ul>
          <li><a href="/a">Learn</a> <button type="button">Buy</button></li>
          <li data-href=/foo/>Smudge-proof finish all day</li>
        </ul>
        <img data-src="data:image/gif;base64,AA==" src="/products/real1.jpg" />
        <img data-srcset="/icons/a.svg 100w" srcset="/products/real2.jpg 800w" />
        <img data-width="16" src="/products/real3.jpg" />
        <img data-role="presentation" src="/products/real4.jpg" />
        <img data-aria-hidden="true" src="/products/real5.jpg" />
      </main>
    </body></html>`
    const page = parseHtmlDocument(html, PAGE_URL)
    assert.deepEqual(page.bullets, ['Smudge-proof finish all day'])
    assert.deepEqual(page.images, [
      '/products/real1.jpg',
      '/products/real2.jpg',
      '/products/real3.jpg',
      '/products/real4.jpg',
      '/products/real5.jpg',
    ])

    assert.equal(pickBestSrcsetUrl('/img/400w,800h/pic.jpg 800w'), '/img/400w,800h/pic.jpg')
    assert.equal(pickBestSrcsetUrl('default.jpg, small.jpg 400w'), 'small.jpg')
    assert.equal(isNoiseImageUrl('https://cdn.example.com/products/blank-tshirt.jpg'), false)

    assert.equal(capText('Save $1,200 on this ultra-long product description', 12), 'Save $1,200')
    assert.equal(capText('https://shop.example.com/product-long-path', 10), 'https://sh')
    assert.equal(capText('Enriched with Vitamin A complex for glow', 25), 'Enriched with Vitamin A')

    assert.equal(isNavigationText('zh-CN - Home'), true)
    assert.equal(isNavigationText('en-US - Shop'), true)
    assert.equal(isNavigationText('---'), true)
    assert.equal(isNavigationText('IT'), false)
    assert.equal(isNavigationText('AR'), false)

    for (const payload of [
      '<header '.repeat(20000),
      '<!--'.repeat(20000),
      '<script>'.repeat(20000),
      '<style>'.repeat(20000),
      '<header '.repeat(20000) + '<li '.repeat(10000) + '<img '.repeat(10000) + '<li>' + '<a>'.repeat(20000) + '</li>',
    ]) {
      const startMs = Date.now()
      parseHtmlDocument(payload, PAGE_URL)
      assert.equal(Date.now() - startMs < 1000, true, 'malformed unclosed HTML must parse linearly')
    }

    const turkishDoc = parseHtmlDocument('<body><p>İstanbul</p><script>alert(1)</script><p>After script content here</p></body>', PAGE_URL)
    assert.equal(turkishDoc.text, 'İstanbul After script content here')

    const optionalLiDoc = parseHtmlDocument('<body><ul><li>One<li>Two</li><li>Three</li></ul></body>', PAGE_URL)
    assert.deepEqual(optionalLiDoc.bullets, ['One', 'Two', 'Three'])

    const optionalLiEndDoc = parseHtmlDocument('<body><ul><li>Alpha<li>Beta</ul></body>', PAGE_URL)
    assert.deepEqual(optionalLiEndDoc.bullets, ['Alpha', 'Beta'])
  })
})
