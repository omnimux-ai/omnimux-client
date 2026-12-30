import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { en, zh } from 'omnimux-products/locales'
import { apply } from './index.js'
import { parseProductImportDetails } from './product-import-schema.js'

describe('omnimux-assets product import action card wiring', () => {
  it('keeps zh and en actionCard.import locale keys symmetrical with zero middots', () => {
    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('actionCard.import.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('actionCard.import.')).sort()
    assert.ok(zhKeys.length >= 10)
    assert.deepEqual(zhKeys, enKeys)
    for (const key of zhKeys) {
      assert.equal(zh[key].includes('\u00b7'), false, `zh ${key} contains middot`)
      assert.equal(en[key].includes('\u00b7'), false, `en ${key} contains middot`)
    }
  })

  it('validates details cleanly and rejects malformed payloads', () => {
    assert.equal(parseProductImportDetails({ items: [] }), null)
    assert.equal(parseProductImportDetails({ items: [{ id: 'a', name: 'bad/name' }] }), null)
    const parsed = parseProductImportDetails({
      items: [{ id: 'p1', name: '防晒霜', kind: 'physical', selling_points: '清爽', media: ['a.png'] }],
    })
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.items[0].mediaCount, 1)
  })

  it('parses safe thumbnail URLs and strips raw local paths or unsafe schemes', () => {
    const parsed = parseProductImportDetails({
      items: [
        { id: 'p1', name: '防晒霜', kind: 'physical', selling_points: '清爽', media: ['a.png'], thumbnailUrl: 'https://cdn.example.com/p1.jpg' },
        { id: 'p2', name: '草稿品', coverMediaId: 'med_draft_1' },
        { id: 'p3', name: '已有品', existingProductId: 'prd_old', coverMediaId: 'med_old_1' },
        { id: 'p4', name: '安全媒体', media: ['/tmp/local.png', '/omnimux/api/media/file?name=p4.png'] },
        { id: 'p5', name: '危险地址', thumbnailUrl: 'javascript:alert(1)', media: ['/tmp/local.png'] },
      ],
    })
    assert.equal(parsed.items.length, 5)
    assert.equal(parsed.items[0].mediaCount, 1)
    assert.equal(parsed.items[0].thumbnailUrl, 'https://cdn.example.com/p1.jpg')
    assert.equal(parsed.items[1].thumbnailUrl, '/omnimux/products/draft-media/med_draft_1')
    assert.equal(parsed.items[2].thumbnailUrl, '/omnimux/products/prd_old?preview=med_old_1')
    assert.equal(parsed.items[3].thumbnailUrl, '/omnimux/api/media/file?name=p4.png')
    assert.equal(parsed.items[4].thumbnailUrl, '')
  })

  it('registers omnimux_product_import_plan optionally when actionCards arrives through inject', () => {
    const makeEl = () => ({
      id: '',
      textContent: '',
      innerHTML: '',
      dataset: {},
      style: { setProperty() {} },
      className: '',
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      removeEventListener() {},
      appendChild() {},
      removeChild() {},
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      cloneNode: () => makeEl(),
    })
    const prevDocument = globalThis.document
    globalThis.document = {
      getElementById: () => null,
      createElement: makeEl,
      head: { appendChild() {} },
      body: { appendChild() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
    }
    const registrations = []
    try {
      const ctx = {
        locale: { register: () => () => {}, bind: () => (k) => k },
        slots: { inject: () => () => {}, register: () => () => {} },
        effect: (fn) => fn(),
        inject(deps, cb) {
          if (deps.includes('actionCards')) {
            cb({
              actionCards: {
                register(desc) {
                  registrations.push(desc)
                  return () => {}
                },
              },
              effect: (fn) => fn(),
            })
          }
        },
      }
      apply(ctx)
    } finally {
      if (prevDocument === undefined) delete globalThis.document
      else globalThis.document = prevDocument
    }
    assert.equal(registrations.length, 1)
    assert.equal(registrations[0].action, 'omnimux_product_import_plan')
    assert.equal(registrations[0].locale, 'omnimux-products')
    assert.equal(typeof registrations[0].Body, 'function')
  })
})
