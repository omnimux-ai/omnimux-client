import assert from 'node:assert/strict'
import test from 'node:test'

import * as linkImporter from './link-importer.js'
import * as publicHost from './public-host.js'
import * as htmlParser from './link-html-parser.js'
import * as fieldBuilder from './product-field-builder.js'
import * as pageFetcher from './page-source-fetcher.js'

const BASELINE_EXPORTS = [
  'DEFAULT_TIMEOUT_MS',
  'IMPORT_DRAFT_EXTRA_KEYS',
  'IMPORT_FIELD_KEYS',
  'IMPORT_SCREENSHOT_KEYS',
  'IMPORT_SCREENSHOT_REPORT_KEYS',
  'LinkImportError',
  'assembleProductImageDraft',
  'buildProductFields',
  'cleanText',
  'cleanTitle',
  'decodeEntities',
  'extractCategories',
  'extractEcommerceGalleryImages',
  'extractJsonLdNodes',
  'extractMarkdownImages',
  'extractMetaTags',
  'extractPrice',
  'importProductFromUrl',
  'isNavigationText',
  'isNoiseImageUrl',
  'isPrivateHost',
  'isUsableImport',
  'mergeAnalysisDraft',
  'normalizeHostname',
  'normalizeImportUrl',
  'parseHtmlDocument',
  'promotionFromText',
]

test('link-importer preserves exact 27-symbol public API and identity re-exports', () => {
  assert.deepEqual(Object.keys(linkImporter).sort(), BASELINE_EXPORTS)

  assert.equal(linkImporter.isPrivateHost, publicHost.isPrivateHost)
  assert.equal(linkImporter.normalizeHostname, publicHost.normalizeHostname)

  assert.equal(linkImporter.cleanText, htmlParser.cleanText)
  assert.equal(linkImporter.cleanTitle, htmlParser.cleanTitle)
  assert.equal(linkImporter.decodeEntities, htmlParser.decodeEntities)
  assert.equal(linkImporter.extractEcommerceGalleryImages, htmlParser.extractEcommerceGalleryImages)
  assert.equal(linkImporter.extractJsonLdNodes, htmlParser.extractJsonLdNodes)
  assert.equal(linkImporter.extractMarkdownImages, htmlParser.extractMarkdownImages)
  assert.equal(linkImporter.extractMetaTags, htmlParser.extractMetaTags)
  assert.equal(linkImporter.isNavigationText, htmlParser.isNavigationText)
  assert.equal(linkImporter.isNoiseImageUrl, htmlParser.isNoiseImageUrl)
  assert.equal(linkImporter.parseHtmlDocument, htmlParser.parseHtmlDocument)

  assert.equal(linkImporter.buildProductFields, fieldBuilder.buildProductFields)
  assert.equal(linkImporter.extractCategories, fieldBuilder.extractCategories)
  assert.equal(linkImporter.extractPrice, fieldBuilder.extractPrice)
  assert.equal(linkImporter.isUsableImport, fieldBuilder.isUsableImport)
  assert.equal(linkImporter.promotionFromText, fieldBuilder.promotionFromText)

  assert.equal(linkImporter.DEFAULT_TIMEOUT_MS, pageFetcher.DEFAULT_TIMEOUT_MS)
  assert.equal(linkImporter.LinkImportError, pageFetcher.LinkImportError)
  assert.equal(linkImporter.normalizeImportUrl, pageFetcher.normalizeImportUrl)
})

test('link-html-parser decodes valid entities, resolves URLs safely, and survives malformed gallery JSON', () => {
  assert.equal(
    htmlParser.decodeEntities('&amp;&#65;&#x42;&#x110000;&#0;&unknown;'),
    '&AB&#x110000;&#0;&unknown;',
  )

  assert.equal(
    htmlParser.absoluteUrl('/assets/hero.png', 'https://shop.example.com/items/1'),
    'https://shop.example.com/assets/hero.png',
  )
  assert.equal(htmlParser.absoluteUrl('data:image/png;base64,AAAA', 'https://shop.example.com'), '')
  assert.equal(htmlParser.absoluteUrl('http://[invalid', undefined), '')

  const html = [
    '<img data-old-hires="https://cdn.example.com/hi.jpg" />',
    '<img data-a-dynamic-image="{&quot;https://cdn.example.com/dyn.jpg&quot;:[800,800]}" />',
    '<img data-a-dynamic-image="{not-valid-json" />',
  ].join('')
  assert.deepEqual(htmlParser.extractEcommerceGalleryImages(html), [
    'https://cdn.example.com/hi.jpg',
    'https://cdn.example.com/dyn.jpg',
  ])
})

test('product-field-builder distinguishes physical vs digital offers and filters nav-only drafts', () => {
  const samplePage = {
    title: 'Aero Kettle Pro - Acme Store',
    canonical: 'https://shop.example.com/aero-kettle',
    meta: {
      description: ['Fast boiling electric gooseneck kettle. Save 20% this week.'],
      'og:site_name': ['Acme'],
      'product:category': ['Kitchen / Kettles'],
      sku: ['AK-200'],
    },
    nodes: [
      {
        '@type': 'Product',
        name: 'Aero Kettle Pro',
        brand: { name: 'Acme' },
        sku: 'AK-200',
      },
      {
        '@type': 'Offer',
        price: '89.99',
        priceCurrency: 'USD',
      },
    ],
    images: ['/img/kettle.jpg', '/img/sprites.png'],
    bullets: ['Precision pour spout for pour-over coffee', 'Home'],
    text: 'Ideal for daily pour-over brewing. Save 20% this week.',
  }

  const physical = fieldBuilder.buildProductFields({
    url: 'https://shop.example.com/aero-kettle',
    kind: 'physical',
    page: samplePage,
  })
  assert.equal(physical.name, 'Aero Kettle Pro')
  assert.equal(physical.brand, 'Acme')
  assert.equal(physical.price, '89.99')
  assert.equal(physical.sku, 'AK-200')
  assert.match(physical.promotion, /Save 20%/i)
  assert.deepEqual(physical.images, ['https://shop.example.com/img/kettle.jpg'])
  assert.equal(fieldBuilder.isUsableImport(physical), true)

  const digital = fieldBuilder.buildProductFields({
    url: 'https://shop.example.com/aero-kettle',
    kind: 'digital',
    page: samplePage,
  })
  assert.equal(digital.price, '')
  assert.equal(digital.sku, '')
  assert.equal(digital.promotion, '')
  assert.equal(fieldBuilder.isUsableImport(digital), true)

  assert.equal(
    fieldBuilder.isUsableImport({
      ...physical,
      name: 'Home | Cart',
    }),
    false,
  )
})

test('page-source-fetcher normalizes URLs, blocks private hosts, and enforces abort signals', () => {
  assert.equal(
    pageFetcher.normalizeImportUrl('shop.example.com/items/1?utm_source=x&fbclid=1&id=42#top'),
    'https://shop.example.com/items/1?id=42',
  )

  assert.throws(
    () => pageFetcher.normalizeImportUrl('http://127.0.0.1/admin'),
    (err) => err instanceof pageFetcher.LinkImportError && err.code === 'invalid-url',
  )
  assert.throws(
    () => pageFetcher.normalizeImportUrl('https://user:pass@shop.example.com/p'),
    (err) => err instanceof pageFetcher.LinkImportError && err.code === 'invalid-url',
  )

  const controller = new AbortController()
  assert.doesNotThrow(() => pageFetcher.throwIfAborted(controller.signal))
  controller.abort()
  assert.throws(
    () => pageFetcher.throwIfAborted(controller.signal),
    (err) => err instanceof pageFetcher.LinkImportError && err.code === 'link-import-aborted',
  )
})

test('page-source-fetcher validates its URL before starting either reader', async () => {
  const calls = []
  await assert.rejects(pageFetcher.readPageSource({
    url: 'https://shop.example.com:8443/product',
    hub: { pageFetch: async (url) => { calls.push(url); return null } },
    fetcher: async (url) => {
      calls.push(url)
      return new Response('<title>Sample product</title>')
    },
    timeoutMs: 1000,
  }), { code: 'invalid-url' })
  assert.deepEqual(calls, [])
})
