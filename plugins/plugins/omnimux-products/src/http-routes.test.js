import { importProductFromUrl } from './link-importer.js'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { open as fsOpen } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import fc from 'fast-check'
import { attachPage, createEphemeralPublicProxy, launchBrowser } from './cdp-client.js'
import { createHubSeams, createProductsDispatcher, registerProductsRoutes, sendJson, sendPreview } from './http-routes.js'
import { captureSiteScreenshots } from './site-shots.js'
import { persistSiteScreenshots } from './site-shots-store.js'
import { persistProductImages } from './product-images.js'
import { fetchTikTokShopProductViaHub } from './tiktok-shop-import.js'
import { createDraftMediaRegistry } from './draft-media.js'
import { createLibraryStore } from './library.js'

let root
let realFile

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'products-routes-'))
  realFile = join(root, 'hero.png')
  writeFileSync(realFile, 'png')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function makeDispatcher(opts = {}) {
  const library = createLibraryStore({
    paths: { libraryFile: join(root, 'store', 'library.json') },
  })
  const deps = { library }
  if (opts.picker) deps.picker = opts.picker
  if (opts.getService) deps.getService = opts.getService
  if (opts.importFromUrl) deps.importFromUrl = opts.importFromUrl
  if (opts.ctx) deps.ctx = opts.ctx
  if (opts.headlessSkill) deps.headlessSkill = opts.headlessSkill
  if (Object.prototype.hasOwnProperty.call(opts, 'hub')) deps.hub = opts.hub
  if (opts.paths) deps.paths = opts.paths
  if (opts.draftMedia) deps.draftMedia = opts.draftMedia
  return { dispatcher: createProductsDispatcher(deps), library }
}

describe('ProductsDispatcher nativeFilePicker seam', () => {
  it('uses the hub seam by default and forwards the products prompt', async () => {
    const calls = []
    const { dispatcher } = makeDispatcher({
      getService: (name) => (name === 'nativeFilePicker'
        ? {
            pick: async (kind, options) => {
              calls.push({ kind, options })
              return { path: '/tmp/product.png', paths: ['/tmp/product.png'] }
            },
          }
        : undefined),
    })
    const picked = await dispatcher.dispatch(post('/omnimux/products/pick', { kind: 'file' }))
    assert.equal(picked.status, 200)
    assert.deepEqual(picked.body, { path: '/tmp/product.png', paths: ['/tmp/product.png'] })
    assert.deepEqual(calls, [{ kind: 'file', options: { prompt: '选择要挂到产品的文件' } }])
  })

  it('answers 503 picker-unavailable when the hub seam is missing', async () => {
    const { dispatcher } = makeDispatcher({ getService: () => undefined })
    const missing = await dispatcher.dispatch(post('/omnimux/products/pick', { kind: 'file' }))
    assert.equal(missing.status, 503)
    assert.equal(missing.body.error, 'picker-unavailable')
  })

  it('maps coded picker failures to 400 / 501 / 500 and unknown errors to internal', async () => {
    for (const [code, status] of [['picker-invalid-kind', 400], ['picker-unsupported', 501], ['picker-failed', 500]]) {
      const { dispatcher } = makeDispatcher({
        picker: async () => { throw Object.assign(new Error(code), { code }) },
      })
      const result = await dispatcher.dispatch(post('/omnimux/products/pick', { kind: 'file' }))
      assert.equal(result.status, status, code)
      assert.equal(result.body.error, code)
    }
    const { dispatcher } = makeDispatcher({
      picker: async () => { throw new Error('boom') },
    })
    const plain = await dispatcher.dispatch(post('/omnimux/products/pick', { kind: 'file' }))
    assert.equal(plain.status, 500)
    assert.equal(plain.body.error, 'internal')
  })
})

function post(path, body, extra = {}) {
  return { method: 'POST', url: path, body, ...extra }
}

function put(path, body, extra = {}) {
  return { method: 'PUT', url: path, body, ...extra }
}

function del(path, extra = {}) {
  return { method: 'DELETE', url: path, ...extra }
}

describe('ProductsDispatcher state', () => {
  it('returns full state initially and unchanged (no products) when prev matches', async () => {
    const { dispatcher, library } = makeDispatcher()
    const first = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/state' })
    assert.equal(first.status, 200)
    assert.equal(first.body.unchanged, false)
    assert.equal(first.body.revision, 0)
    assert.deepEqual(first.body.products, [])

    library.add({ name: '某防晒', selling_points: '清爽' })
    const second = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/state?prev=0' })
    assert.equal(second.status, 200)
    assert.equal(second.body.unchanged, false)
    assert.equal(second.body.products.length, 1)
    assert.equal(Object.prototype.hasOwnProperty.call(second.body, 'products'), true)

    const rev = second.body.revision
    const third = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/state?prev=${rev}` })
    assert.equal(third.body.unchanged, true)
    assert.equal(third.body.revision, rev)
    assert.equal(Object.prototype.hasOwnProperty.call(third.body, 'products'), false)
  })
})

describe('ProductsDispatcher CRUD', () => {
  it('creates, conflicts 409, 404s missing, and deletes via REST verbs', async () => {
    const { dispatcher, library } = makeDispatcher()
    const created = await dispatcher.dispatch({
      ...post('/omnimux/products', {
        name: '某防晒',
        selling_points: '清爽不粘腻',
        media: [{ real_path: realFile }],
      }),
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(created.status, 200)
    assert.equal(created.body.product.cite, '@产品/某防晒')
    assert.equal(library.list().length, 1)
    const id = created.body.product.id

    const conflict = await dispatcher.dispatch(post('/omnimux/products', { name: '某防晒' }))
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.error, 'name-conflict')

    const missing = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/prd_deadbeef' })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'product-not-found')

    const updated = await dispatcher.dispatch(put(`/omnimux/products/${id}`, { price: '199' }))
    assert.equal(updated.status, 200)
    assert.equal(updated.body.product.price, '199')

    const listed = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products?q=清爽' })
    assert.equal(listed.status, 200)
    assert.equal(listed.body.products.length, 1)

    const media = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${id}/media` })
    assert.equal(media.status, 200)
    assert.equal(media.body.media.length, 1)

    const deleted = await dispatcher.dispatch(del(`/omnimux/products/${id}`))
    assert.equal(deleted.status, 200)
    assert.equal(library.list().length, 0)

    const gone = await dispatcher.dispatch(del(`/omnimux/products/${id}`))
    assert.equal(gone.status, 404)
  })

  it('returns 400 for invalid or unavailable media without creating or changing products', async () => {
    const { dispatcher, library } = makeDispatcher()
    for (const [path, code, attested] of [
      ['relative/hero.png', 'media-path-invalid', false],
      [join(root, 'missing.png'), 'media-path-unavailable', true],
    ]) {
      const req = post('/omnimux/products', {
        name: '无效商品', media: [{ real_path: path }],
      })
      const rejected = await dispatcher.dispatch(
        attested
          ? { ...req, takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })) }
          : req,
      )
      assert.equal(rejected.status, 400)
      assert.equal(rejected.body.error, code)
    }
    assert.deepEqual(library.list(), [])
    assert.equal(library.revision(), 0)

    const product = library.add({ name: '某防晒', price: '99', media: [{ real_path: realFile }] })
    const before = library.get(product.id)
    const rejected = await dispatcher.dispatch({
      ...put(`/omnimux/products/${product.id}`, {
        name: '新名称', price: '199', media: [{ real_path: join(root, 'missing.png') }],
      }),
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.body.error, 'media-path-unavailable')
    assert.deepEqual(library.get(product.id), before)
    assert.equal(library.revision(), 1)
  })

  it('PUT without a JSON object is invalid-json', async () => {
    const { dispatcher } = makeDispatcher()
    const created = await dispatcher.dispatch(post('/omnimux/products', { name: '某防晒' }))
    const id = created.body.product.id
    const bad = await dispatcher.dispatch(put(`/omnimux/products/${id}`, null))
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error, 'invalid-json')
  })
})

describe('ProductsDispatcher kind + brand_strategy', () => {
  it('POST digital + strategy 200', async () => {
    const { dispatcher } = makeDispatcher()
    const created = await dispatcher.dispatch(post('/omnimux/products', {
      name: '数字货',
      kind: 'digital',
      selling_points: '订阅制',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    }))
    assert.equal(created.status, 200)
    assert.equal(created.body.product.kind, 'digital')
    assert.equal(created.body.product.brand_strategy.brand_basic_info.product.name, 'X')
  })

  it('kind service 400', async () => {
    const { dispatcher } = makeDispatcher()
    const bad = await dispatcher.dispatch(post('/omnimux/products', { name: '服务货', kind: 'service' }))
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error, 'kind-invalid')
  })

  it('PUT only price keeps strategy; PUT null clears', async () => {
    const { dispatcher } = makeDispatcher()
    const created = await dispatcher.dispatch(post('/omnimux/products', {
      name: '某防晒',
      selling_points: '清爽',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    }))
    const id = created.body.product.id

    const priced = await dispatcher.dispatch(put(`/omnimux/products/${id}`, { price: '199' }))
    assert.equal(priced.status, 200)
    assert.equal(priced.body.product.price, '199')
    assert.equal(priced.body.product.brand_strategy.brand_basic_info.product.name, 'X')

    const cleared = await dispatcher.dispatch(put(`/omnimux/products/${id}`, { brand_strategy: null }))
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.product.brand_strategy, null)
  })

  it('POST [] 400; POST {} stores null', async () => {
    const { dispatcher } = makeDispatcher()
    const arrayBody = await dispatcher.dispatch(post('/omnimux/products', {
      name: '数组战略',
      brand_strategy: [],
    }))
    assert.equal(arrayBody.status, 400)
    assert.equal(arrayBody.body.error, 'brand-strategy-invalid')

    const emptyObj = await dispatcher.dispatch(post('/omnimux/products', {
      name: '空战略',
      brand_strategy: {},
    }))
    assert.equal(emptyObj.status, 200)
    assert.equal(emptyObj.body.product.brand_strategy, null)
  })
})

describe('ProductsDispatcher loopback guard', () => {
  it('rejects cross-origin POST/PUT/DELETE with 403 not-local', async () => {
    const { dispatcher } = makeDispatcher()
    const evilPost = await dispatcher.dispatch(post('/omnimux/products', { name: 'x' }, { origin: 'http://evil.example' }))
    assert.equal(evilPost.status, 403)
    assert.equal(evilPost.body.error, 'not-local')

    const local = await dispatcher.dispatch(post('/omnimux/products', { name: '本机货' }, { origin: 'http://127.0.0.1:3210' }))
    assert.equal(local.status, 200)
    const id = local.body.product.id

    const evilPut = await dispatcher.dispatch(put(`/omnimux/products/${id}`, { price: '1' }, { origin: 'http://evil.example' }))
    assert.equal(evilPut.status, 403)

    const evilDel = await dispatcher.dispatch(del(`/omnimux/products/${id}`, { secFetchSite: 'cross-site' }))
    assert.equal(evilDel.status, 403)
  })
})

describe('ProductsDispatcher import-from-link', () => {
  it('POST returns { success, data } and forwards url + kind to the importer', async () => {
    const seen = []
    const imported = { name: '某防晒 50ml', brand: 'Aurora', categories: ['Beauty'], images: [] }
    const { dispatcher, library } = makeDispatcher({
      importFromUrl: async (args) => {
        seen.push(args)
        return imported
      },
    })

    const ok = await dispatcher.dispatch(post('/omnimux/products/import-from-link', {
      url: 'https://shop.example.com/p/1',
      kind: 'digital',
    }))
    assert.equal(ok.status, 200)
    assert.equal(ok.body.success, true)
    assert.deepEqual(ok.body.data, imported)
    assert.equal(seen.length, 1)
    // The url, the kind and the hub seams cross; this vertical holds no
    // credential and calls no OmniMux HTTP surface of its own.
    assert.equal(seen[0].url, 'https://shop.example.com/p/1')
    assert.equal(seen[0].kind, 'digital')
    assert.equal(seen[0].hub, null, 'no host ctx means no hub seams, not a failure')
    // Importing never writes to the library.
    assert.deepEqual(library.list(), [])
    assert.equal(library.revision(), 0)
  })

  it('hands the host seats to the importer as hub seams', async () => {
    const seen = []
    const headlessSkill = { run: async () => ({ data: { ok: true }, model: 'hub-default' }) }
    const pageFetch = { fetch: async () => ({ pageContent: '# page' }) }
    const ctx = {
      get: (name) => (name === 'headlessSkill'
        ? headlessSkill
        : name === 'pageFetch' ? pageFetch : undefined),
    }
    const { dispatcher } = makeDispatcher({
      ctx,
      importFromUrl: async (args) => {
        seen.push(args)
        return { name: '货' }
      },
    })
    const ok = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
    assert.equal(ok.status, 200)
    assert.equal(typeof seen[0].hub.pageFetch, 'function')
    assert.equal(typeof seen[0].hub.headlessSkill?.run, 'function')
    const answer = await seen[0].hub.headlessSkill.run({ skillName: 'products-physical-import', input: 'hi' })
    assert.deepEqual(answer, { data: { ok: true }, model: 'hub-default' })
    assert.deepEqual(await seen[0].hub.pageFetch('https://shop.example.com/p/1'), { pageContent: '# page' })
  })

  it('defaults kind to physical when the body omits it', async () => {
    const seen = []
    const { dispatcher } = makeDispatcher({
      importFromUrl: async (args) => {
        seen.push(args)
        return { name: '货' }
      },
    })
    const ok = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
    assert.equal(ok.status, 200)
    assert.equal(seen[0].kind, 'physical')
  })

  it('validates the url with the real importer and answers 400 invalid-url', async () => {
    const { dispatcher } = makeDispatcher()
    for (const bad of ['javascript:alert(1)', 'http://127.0.0.1:8080/p', 'not a url', '']) {
      const rejected = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: bad }))
      assert.equal(rejected.status, 400, `expected 400 for ${bad}`)
      assert.equal(rejected.body.error, 'invalid-url')
    }
  })

  it('rejects an unknown kind and a non-object body', async () => {
    const { dispatcher } = makeDispatcher()
    const badKind = await dispatcher.dispatch(post('/omnimux/products/import-from-link', {
      url: 'https://shop.example.com/p/1',
      kind: 'service',
    }))
    assert.equal(badKind.status, 400)
    assert.equal(badKind.body.error, 'kind-invalid')

    const badBody = await dispatcher.dispatch(post('/omnimux/products/import-from-link', null))
    assert.equal(badBody.status, 400)
    assert.equal(badBody.body.error, 'invalid-json')
  })

  it('maps an importer failure onto its own status code', async () => {
    const { dispatcher } = makeDispatcher({
      importFromUrl: async () => {
        const { LinkImportError } = await import('./link-importer.js')
        throw new LinkImportError('link-import-failed', 'the page responded HTTP 500')
      },
    })
    const failed = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
    assert.equal(failed.status, 502)
    assert.equal(failed.body.error, 'link-import-failed')
  })

  it('answers 422 link-import-empty for a page with no product information', async () => {
    const { dispatcher } = makeDispatcher({
      importFromUrl: async () => {
        const { LinkImportError } = await import('./link-importer.js')
        throw new LinkImportError('link-import-empty', 'no product information was found on the page')
      },
    })
    const empty = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
    assert.equal(empty.status, 422)
    assert.equal(empty.body.error, 'link-import-empty')
  })

  it('reaches that 422 through the real importer and a chrome-only page', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => new Response('<head><title>首页 | Example Store</title></head><body><ul><li>首页</li><li>登录</li><li>购物车</li></ul></body>')
    try {
      const { dispatcher } = makeDispatcher({ importFromUrl: (args) => importProductFromUrl({ ...args, fetcher: globalThis.fetch }) })
      const empty = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
      assert.equal(empty.status, 422)
      assert.equal(empty.body.error, 'link-import-empty')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('keeps the local-write guard on the import route', async () => {
    const { dispatcher } = makeDispatcher({ importFromUrl: async () => ({ name: '货' }) })
    const evil = await dispatcher.dispatch(post('/omnimux/products/import-from-link', {
      url: 'https://shop.example.com/p/1',
    }, { origin: 'http://evil.example' }))
    assert.equal(evil.status, 403)
    assert.equal(evil.body.error, 'not-local')

    const crossSite = await dispatcher.dispatch(post('/omnimux/products/import-from-link', {
      url: 'https://shop.example.com/p/1',
    }, { secFetchSite: 'cross-site' }))
    assert.equal(crossSite.status, 403)

    const local = await dispatcher.dispatch(post('/omnimux/products/import-from-link', {
      url: 'https://shop.example.com/p/1',
    }, { origin: 'http://127.0.0.1:3210' }))
    assert.equal(local.status, 200)
  })

  it('imports a physical page end-to-end through the Hub headlessSkill seam', async () => {
    const page = '<html><head><title>落地页</title></head><body><h1>智能记账杯</h1>'
      + '<ul><li>双层陶瓷保温</li><li>防滑底座</li></ul></body></html>'
    const calls = []
    const ctx = {
      get: (name) => {
        if (name === 'headlessSkill') {
          return {
            run: async (request) => {
              calls.push(request)
              return {
                model: 'gemini-3.8-flash',
                data: {
                  name: '智能记账杯',
                  description: '双层陶瓷保温杯',
                  features: '双层陶瓷保温，防滑底座',
                  selling_points: '6 小时保温，防滑硅胶底',
                  brand: 'Aurora',
                  target_audience: '咖啡爱好者',
                  price: 29.9,
                  sku: null,
                  promotion: null,
                  categories: ['home', 'drinkware'],
                },
              }
            },
          }
        }
        if (name === 'pageFetch') {
          return { fetch: async () => ({ pageContent: '# 智能记账杯\n\n双层陶瓷保温，防滑底座' }) }
        }
        return undefined
      },
    }
    const { dispatcher } = makeDispatcher({
      ctx,
      importFromUrl: (args) => importProductFromUrl({ ...args, fetcher: globalThis.fetch }),
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } })
    try {
      const ok = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://shop.example.com/p/1' }))
      assert.equal(ok.status, 200)
      assert.equal(ok.body.success, true)
      assert.equal(ok.body.data.analysis.mode, 'model')
      assert.equal(ok.body.data.name, '智能记账杯')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].skillName, 'products-physical-import')
      assert.equal(calls[0].ownerPlugin, 'omnimux-products')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('products hub seams', () => {
  it('answers null without a host context, and resolves nothing eagerly', () => {
    assert.equal(createHubSeams(undefined), null)
    assert.equal(createHubSeams(null), null)
    const seams = createHubSeams({})
    assert.equal(typeof seams.headlessSkill.run, 'function')
    assert.equal(typeof seams.headlessSkill.cancel, 'function')
    assert.equal(typeof seams.headlessSkill.getJob, 'function')
    assert.equal(typeof seams.headlessSkill.listJobs, 'function')
    assert.equal(typeof seams.pageFetch, 'function')
    assert.equal(typeof seams.socialData, 'function')
  })

  it('delegates headlessSkill.run / cancel / getJob / listJobs lazily to ctx.get("headlessSkill")', async () => {
    const calls = []
    const ctx = {
      get: (name) => (name === 'headlessSkill'
        ? {
            run: async (req) => { calls.push(['run', req]); return { data: { ok: true } } },
            cancel: (jobId, reason) => { calls.push(['cancel', jobId, reason]); return true },
            getJob: (jobId) => ({ id: jobId, status: 'running' }),
            listJobs: (filter) => [{ id: 'j1', ...filter }],
          }
        : undefined),
    }
    const seams = createHubSeams(ctx)
    const answer = await seams.headlessSkill.run({ skillName: 'products-brand-strategy', input: 'p' })
    assert.deepEqual(answer, { data: { ok: true } })
    assert.equal(seams.headlessSkill.cancel('j1', 'user-cancel'), true)
    assert.deepEqual(seams.headlessSkill.getJob('j1'), { id: 'j1', status: 'running' })
    assert.deepEqual(seams.headlessSkill.listJobs({ ownerPlugin: 'omnimux-products' }), [{ id: 'j1', ownerPlugin: 'omnimux-products' }])
    assert.deepEqual(calls, [
      ['run', { skillName: 'products-brand-strategy', input: 'p' }],
      ['cancel', 'j1', 'user-cancel'],
    ])
  })

  it('prefers an injected headlessSkill override in tests', async () => {
    let ctxReads = 0
    const ctx = { get: () => { ctxReads += 1; return undefined } }
    const seams = createHubSeams(ctx, {
      headlessSkill: { run: async () => ({ data: { from: 'override' } }) },
    })
    assert.deepEqual(await seams.headlessSkill.run({ skillName: 'x', input: 'p' }), { data: { from: 'override' } })
    assert.equal(ctxReads, 0)
  })

  it('reads the page through omnimux_page_fetch, and fails with headless-skill-unavailable when headlessSkill is missing', async () => {
    const ctx = { get: (name) => (name === 'pageFetch' ? { fetch: async (args) => ({ pageContent: `# ${args.url}` }) } : undefined) }
    const seams = createHubSeams(ctx)
    assert.deepEqual(await seams.pageFetch('https://a.example'), { pageContent: '# https://a.example' })

    const bare = createHubSeams({})
    await assert.rejects(() => bare.pageFetch('https://a.example'), /omnimux_page_fetch unavailable/)
    await assert.rejects(
      () => bare.headlessSkill.run({ skillName: 'products-brand-strategy', input: 'p' }),
      (error) => error.code === 'headless-skill-unavailable' && /headlessSkill unavailable/.test(error.message),
    )
    assert.equal(bare.headlessSkill.cancel('j1'), false)
    assert.equal(bare.headlessSkill.getJob('j1'), undefined)
    assert.deepEqual(bare.headlessSkill.listJobs(), [])
  })

  it('survives a ctx whose get() throws and reports headless-skill-unavailable', async () => {
    const ctx = {
      get: () => { throw new Error('no such seat') },
    }
    const seams = createHubSeams(ctx)
    await assert.rejects(
      () => seams.headlessSkill.run({ skillName: 'products-brand-strategy', input: 'p' }),
      (error) => error.code === 'headless-skill-unavailable',
    )
  })
})

describe('products responses · secret guard', () => {
  function fakeRes() {
    const out = { status: 0, body: '' }
    return {
      out,
      writeHead: (status) => { out.status = status },
      end: (text) => { out.body = text },
    }
  }

  it('emits ordinary page copy that merely contains "sk-"', () => {
    const res = fakeRes()
    sendJson(res, 200, { data: { selling_points: 'risk-free, task-focused, desk-lamp' } })
    assert.equal(res.out.status, 200)
    assert.match(res.out.body, /risk-free/)
  })

  it('still refuses a real-looking key and an access token', () => {
    for (const body of [
      { data: { note: 'sk-proj-abcdefghijklmnopqrstuvwxyz012345' } },
      { data: { note: 'access_token=abc' } },
    ]) {
      const res = fakeRes()
      sendJson(res, 200, body)
      assert.equal(res.out.status, 500)
      assert.match(res.out.body, /refused to emit a secret/)
    }
  })

  it('emits TikTok Shop URL slugs and copy containing "...sk-<words>" without false-positive HTTP 500', () => {
    for (const payload of [
      {
        data: {
          name: 'Face Mask Serum Set',
          link: 'https://shop.tiktok.com/us/pdp/face-mask-hyaluronic-acid-serum/1731547070032089440',
        },
      },
      {
        data: {
          name: 'SK-II Facial Treatment Essence',
          link: 'https://shop.tiktok.com/us/pdp/sk-ii-facial-treatment-essence/1731547070032089441',
        },
      },
    ]) {
      const res = fakeRes()
      sendJson(res, 200, payload)
      assert.equal(res.out.status, 200)
    }
  })

  it('still refuses bare, hyphenated prefixed, and Bearer credentials without leaking literals', () => {
    const filler16 = '0'.repeat(16)
    const fillerHalf = '0'.repeat(8)
    for (const body of [
      { data: { note: ['sk', filler16].join('-') } },
      { data: { note: ['sk', 'proj', `${fillerHalf}-${filler16}`].join('-') } },
      { data: { note: ['sk', 'ant', 'api03', `${fillerHalf}-${filler16}`].join('-') } },
      { data: { note: ['sk', 'or', 'v1', `${fillerHalf}-${filler16}`].join('-') } },
      { data: { note: ['Authorization: Bearer', `jwt_${filler16}`].join(' ') } },
    ]) {
      const res = fakeRes()
      sendJson(res, 200, body)
      assert.equal(res.out.status, 500, JSON.stringify(body))
      assert.match(res.out.body, /refused to emit a secret/)
    }
  })
})

describe('products routes · draft media read-only preview', () => {
  const makeMediaDir = () => {
    const mediaDir = join(root, 'store', 'media')
    mkdirSync(mediaDir, { recursive: true })
    const shot = join(mediaDir, 'site-aurora-desktop-20260914T000000Z-abcd.png')
    writeFileSync(shot, 'png')
    return { mediaDir, shot }
  }

  it('imports register their media so the unsaved draft can show a screenshot', async () => {
    const { mediaDir, shot } = makeMediaDir()
    const imported = {
      name: 'Aurora',
      kind: 'digital',
      media: [{ id: 'med_draft_1', real_path: shot, original_name: 'site-aurora-desktop.png' }],
      cover_media_id: 'med_draft_1',
    }
    const { dispatcher } = makeDispatcher({
      paths: { libraryFile: join(root, 'store', 'library.json'), mediaDir },
      importFromUrl: async () => imported,
    })
    const posted = await dispatcher.dispatch(post('/omnimux/products/import-from-link', { url: 'https://a.example.com' }))
    assert.equal(posted.status, 200)
    assert.equal(posted.body.data.media[0].id, 'med_draft_1')

    const stream = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/draft-media/med_draft_1' })
    assert.equal(stream.status, 200)
    assert.equal(stream.stream.absolutePath, shot)
    assert.equal(stream.stream.mime, 'image/png')
  })

  it('answers 404 for an id nobody registered, and never streams on a bad path', async () => {
    const { mediaDir } = makeMediaDir()
    const { dispatcher } = makeDispatcher({
      paths: { libraryFile: join(root, 'store', 'library.json'), mediaDir },
    })
    const missing = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/draft-media/med_nope' })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'draft-media-not-found')

    // 越界路径：登记表只接受目录内的文件，注册了也不放行。
    const outside = join(root, 'outside.png')
    writeFileSync(outside, 'png')
    const registry = createDraftMediaRegistry({ mediaDir })
    registry.register([{ id: 'med_out', real_path: outside }])
    const scoped = makeDispatcher({
      paths: { libraryFile: join(root, 'store', 'library.json'), mediaDir },
      draftMedia: registry,
    })
    const blocked = await scoped.dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/draft-media/med_out' })
    assert.equal(blocked.status, 404)
    assert.equal(blocked.body.error, 'draft-media-not-found')
  })

  it('a product preview route still requires the record to exist', async () => {
    const { mediaDir, shot } = makeMediaDir()
    const { dispatcher } = makeDispatcher({
      paths: { libraryFile: join(root, 'store', 'library.json'), mediaDir },
    })
    const product = (await dispatcher.dispatch(post('/omnimux/products', {
      name: 'Aurora',
      media: [{ real_path: shot, original_name: 'site-aurora-desktop.png' }],
    }))).body.product
    const preview = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/${product.id}?preview=${product.media[0].id}`,
    })
    assert.equal(preview.status, 200)
    assert.ok(preview.stream)

    const restMedia = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/${product.id}/media/${product.media[0].id}`,
    })
    assert.equal(restMedia.status, 200)
    assert.ok(restMedia.stream)
  })
})

describe('ProductsDispatcher & registerProductsRoutes URL import cancellation', () => {
  it('aborted imports return 499 without publishing draft media, even when an importer completes late (#519 abort property)', async () => {
    const attempts = fc.record({
      phase: fc.constantFrom('before', 'in-flight'),
      kind: fc.constantFrom('physical', 'digital'),
      item: fc.constantFrom('bottle', 'notebook', 'starter-kit'),
    })
    await fc.assert(fc.asyncProperty(attempts, async ({ phase, kind, item }) => {
      const controller = new AbortController()
      const dispatched = Promise.withResolvers()
      const result = Promise.withResolvers()
      const draftMedia = createDraftMediaRegistry({ mediaDir: root })
      let calls = 0
      const { dispatcher } = makeDispatcher({
        draftMedia,
        importFromUrl: async ({ signal }) => {
          calls += 1
          dispatched.resolve(signal)
          return result.promise
        },
      })
      if (phase === 'before') {
        controller.abort()
        result.resolve({ media: [{ id: 'imported-file', real_path: realFile }] })
      }
      const pending = dispatcher.dispatch({
        ...post('/omnimux/products/import-from-link', { url: `https://example.com/${item}`, kind }),
        signal: controller.signal,
      })
      if (phase === 'in-flight') {
        const signal = await dispatched.promise
        controller.abort()
        result.resolve({ media: [{ id: 'imported-file', real_path: realFile }] })
        assert.equal(signal, controller.signal)
      }
      const response = await pending
      assert.equal(response.status, 499)
      assert.equal(response.body.error, 'link-import-aborted')
      assert.equal(draftMedia.size(), 0)
      assert.equal(calls, phase === 'before' ? 0 : 1)
    }), { seed: 519, numRuns: 12, examples: [[{ phase: 'before', kind: 'physical', item: 'bottle' }], [{ phase: 'in-flight', kind: 'physical', item: 'bottle' }]] })
  })

  it('returns 499 immediately without invoking importFromUrl when signal is already aborted', async () => {
    let called = 0
    const { dispatcher } = makeDispatcher({
      importFromUrl: async () => {
        called += 1
        return { name: 'should-not-run' }
      },
    })
    const controller = new AbortController()
    controller.abort()
    const res = await dispatcher.dispatch({
      ...post('/omnimux/products/import-from-link', { url: 'https://example.com/item' }),
      signal: controller.signal,
    })
    assert.equal(res.status, 499)
    assert.equal(res.body.error, 'link-import-aborted')
    assert.equal(called, 0)
  })

  it('propagates caller AbortSignal through importProductFromUrl and writes zero orphan media files', async () => {
    const mediaDir = join(root, 'abort-media')
    const controller = new AbortController()
    let modelSignal = null
    let persistCalled = false
    let releaseModel
    const hub = {
      pageFetch: async () => ({ pageContent: '# Widget\n\nCompact travel mug', title: 'Widget' }),
      headlessSkill: {
        run: (opts) => {
          modelSignal = opts?.signal ?? null
          return new Promise((resolve) => { releaseModel = resolve })
        },
      },
    }
    const fetcher = async () => new Response(
      '<html><head><title>Widget Travel Mug</title></head><body><h1>Widget Travel Mug</h1><p>Insulated bottle $29</p><img src="https://cdn.example.com/hero.png" /></body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } },
    )
    const pending = importProductFromUrl({
      url: 'https://shop.example.com/widget',
      kind: 'physical',
      fetcher,
      hub,
      paths: { mediaDir, libraryFile: join(root, 'store', 'library.json') },
      persistProductImages: async () => {
        persistCalled = true
        return []
      },
      signal: controller.signal,
    })
    for (let i = 0; i < 40 && !modelSignal; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.ok(modelSignal, 'headlessSkill.run must receive caller AbortSignal')
    assert.equal(modelSignal.aborted, false)
    controller.abort()
    assert.equal(modelSignal.aborted, true)
    releaseModel?.({ data: { fields: { name: 'Widget' } } })
    await assert.rejects(
      pending,
      (err) => err?.code === 'link-import-aborted',
    )
    assert.equal(persistCalled, false)
    assert.equal(existsSync(mediaDir), false)
  })

  it('propagates client HTTP abort from registerProductsRoutes into importFromUrl signal', async () => {
    let seenSignal = null
    let importStarted
    const startedPromise = new Promise((resolve) => { importStarted = resolve })
    let releaseImport
    const { dispatcher } = makeDispatcher({
      importFromUrl: ({ signal }) => {
        seenSignal = signal
        importStarted()
        return new Promise((resolve) => { releaseImport = resolve })
      },
    })

    let mountedRoute = null
    const mockWebServer = {
      register: (route) => {
        mountedRoute = route
        return () => {}
      },
    }
    const dispose = registerProductsRoutes(mockWebServer, dispatcher, {
      getConnection: () => ({ requestRejection: () => undefined }),
    })
    const server = createServer((req, res) => {
      void mountedRoute.handler(req, res, undefined)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      const clientAbort = new AbortController()
      const reqPromise = fetch(`http://127.0.0.1:${port}/omnimux/products/import-from-link`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://shop.example.com/slow' }),
        signal: clientAbort.signal,
      }).catch((err) => err)

      await startedPromise
      assert.ok(seenSignal, 'registerProductsRoutes must pass AbortSignal into importFromUrl')
      assert.equal(seenSignal.aborted, false)

      clientAbort.abort()
      await reqPromise
      for (let i = 0; i < 40 && !seenSignal.aborted; i += 1) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.equal(seenSignal.aborted, true, 'aborting HTTP request must abort downstream importFromUrl signal')
    } finally {
      releaseImport?.({ name: 'aborted' })
      dispose()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  })

  it('forwards signal through createHubSeams.pageFetch and unblocks hanging uncancellable hub.pageFetch on abort', async () => {
    const received = []
    const ctx = {
      get: (name) => (name === 'pageFetch'
        ? { fetch: async (req, exec) => { received.push([req, exec]); return { pageContent: '# Ok', title: 'Ok' } } }
        : undefined),
    }
    const seams = createHubSeams(ctx)
    const c1 = new AbortController()
    await seams.pageFetch('https://shop.example.com/a', { signal: c1.signal })
    assert.equal(received.length, 1)
    assert.deepEqual(received[0][0], { url: 'https://shop.example.com/a' })
    assert.equal(received[0][1]?.signal, c1.signal)

    // Hanging uncancellable hub.pageFetch must not keep importProductFromUrl pinned once caller aborts
    const c2 = new AbortController()
    let releaseFetcher
    const pending = importProductFromUrl({
      url: 'https://shop.example.com/hung-hub',
      fetcher: (_u, init) => new Promise((_resolve, reject) => {
        releaseFetcher = reject
        init?.signal?.addEventListener?.('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      }),
      hub: {
        pageFetch: () => new Promise(() => {}),
      },
      signal: c2.signal,
    })
    await new Promise((r) => setTimeout(r, 15))
    c2.abort()
    await assert.rejects(pending, (err) => err?.code === 'link-import-aborted')
    assert.equal(typeof releaseFetcher, 'function')
  })

  it('aborts fetchTikTokShopProductViaHub before falling back to shop_product_v1', async () => {
    const calls = []
    let seenSignal = null
    const controller = new AbortController()
    const pending = fetchTikTokShopProductViaHub({
      url: 'https://shop.tiktok.com/view/product/1729400000000000001',
      signal: controller.signal,
      socialData: (payload, exec) => {
        calls.push(payload.capability)
        seenSignal = exec?.signal ?? null
        if (payload.capability === 'shop_product') {
          controller.abort()
          return Promise.resolve({ data: {} })
        }
        return Promise.resolve({ data: {} })
      },
    })
    await assert.rejects(pending, (err) => err?.code === 'link-import-aborted')
    assert.equal(seenSignal, controller.signal, 'hub.socialData must receive caller AbortSignal in exec options')
    assert.deepEqual(calls, ['shop_product'], 'aborted v3 lookup must never start shop_product_v1 fallback')
  })

  it('skips browser launch when captureSiteScreenshots is pre-aborted and disposes live browser immediately on abort', async () => {
    let locateCount = 0
    const preAborted = new AbortController()
    preAborted.abort()
    const preRes = await captureSiteScreenshots({
      url: 'https://example.com',
      kind: 'digital',
      signal: preAborted.signal,
      locate: () => {
        locateCount += 1
        return '/usr/bin/chrome'
      },
    })
    assert.equal(locateCount, 0)
    assert.equal(preRes.report.status, 'failed')

    let disposeCalls = 0
    const midController = new AbortController()
    const midPromise = captureSiteScreenshots({
      url: 'https://example.com',
      kind: 'digital',
      budgetMs: 10000,
      signal: midController.signal,
      locate: () => '/usr/bin/chrome',
      launch: async () => ({
        dispose: async () => { disposeCalls += 1 },
      }),
      attach: async () => new Promise(() => {}),
    })
    for (let i = 0; i < 30 && disposeCalls === 0; i += 1) {
      if (i === 2) midController.abort()
      await new Promise((r) => setTimeout(r, 10))
    }
    const midRes = await midPromise
    assert.equal(disposeCalls, 1, 'aborting captureSiteScreenshots must dispose launched browser immediately')
    assert.equal(midRes.report.status, 'failed')
  })

  it('aborts launchBrowser during startup discovery, waits for child exit + proxy close + profile cleanup', async () => {
    const controller = new AbortController()
    const profileDir = join(root, 'launch-abort-profile')
    mkdirSync(profileDir, { recursive: true })
    let spawnCount = 0
    let proxyClosed = false
    let childExited = false
    const killedSignals = []
    const fakeChild = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      kill: (sig) => {
        killedSignals.push(sig)
        setTimeout(() => {
          fakeChild.signalCode = sig
          childExited = true
          fakeChild.emit('exit', null, sig)
        }, 25)
        return true
      },
    })
    const startedAt = Date.now()
    const pending = captureSiteScreenshots({
      url: 'https://example.com',
      kind: 'digital',
      budgetMs: 5000,
      signal: controller.signal,
      locate: () => '/usr/bin/chrome',
      launch: launchBrowser,
      launchOptions: {
        createProxy: async () => ({
          url: 'http://127.0.0.1:49999',
          close: async () => {
            await new Promise((r) => setTimeout(r, 1100))
            proxyClosed = true
          },
        }),
        userDataDir: profileDir,
        budgetMs: 5000,
        spawnImpl: () => {
          spawnCount += 1
          return fakeChild
        },
        read: () => {
          throw new Error('ENOENT')
        },
      },
    })
    for (let i = 0; i < 40 && spawnCount === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(spawnCount, 1)
    assert.equal(existsSync(profileDir), true)
    controller.abort()
    const res = await pending
    const elapsedMs = Date.now() - startedAt
    assert.equal(res.report.status, 'failed')
    assert.equal(killedSignals.includes('SIGKILL'), true, 'aborting launchBrowser must send SIGKILL to spawned child')
    assert.equal(childExited, true, 'aborting captureSiteScreenshots must wait for child exit before returning')
    assert.equal(proxyClosed, true, 'aborting captureSiteScreenshots must wait for ephemeral proxy close (>1000ms) before returning')
    assert.equal(existsSync(profileDir), false, 'aborting launchBrowser must remove temporary profile directory')
    assert.ok(elapsedMs >= 1050 && elapsedMs < 3500, `expected full teardown wait without hanging until budgetMs, took ${elapsedMs}ms`)
  })

  it('aborts launchBrowser and cleans up child, proxy, and profile when budgetMs expires during real fetchVersionAt', async () => {
    const profileDir = join(root, 'budget-version-profile')
    mkdirSync(profileDir, { recursive: true })
    const sockets = new Set()
    let requestReceived = false
    let requestClosed = false
    const versionServer = createServer((req, _res) => {
      requestReceived = true
      req.once('close', () => { requestClosed = true })
      req.once('aborted', () => { requestClosed = true })
      // Intentionally leave response open so real fetchVersionAt blocks until budget expiry aborts it.
    })
    versionServer.on('connection', (sock) => {
      sockets.add(sock)
      sock.once('close', () => { sockets.delete(sock) })
    })
    await new Promise((resolve) => versionServer.listen(0, '127.0.0.1', resolve))
    const versionPort = versionServer.address().port

    let spawnCount = 0
    let proxyClosed = false
    let childExited = false
    const killedSignals = []
    const fakeChild = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      kill: (sig) => {
        killedSignals.push(sig)
        setTimeout(() => {
          fakeChild.signalCode = sig
          childExited = true
          fakeChild.emit('exit', null, sig)
        }, 25)
        return true
      },
    })

    try {
      const res = await captureSiteScreenshots({
        url: 'https://example.com',
        kind: 'digital',
        budgetMs: 60,
        locate: () => '/usr/bin/chrome',
        launch: launchBrowser,
        launchOptions: {
          createProxy: async () => ({
            url: 'http://127.0.0.1:49998',
            close: async () => {
              await new Promise((r) => setTimeout(r, 80))
              proxyClosed = true
            },
          }),
          userDataDir: profileDir,
          budgetMs: 5000,
          spawnImpl: () => {
            spawnCount += 1
            return fakeChild
          },
          read: () => `${versionPort}\n/devtools/browser`,
        },
      })
      assert.equal(spawnCount, 1)
      assert.equal(res.report.status, 'failed')
      assert.equal(res.report.reason, 'budget-exceeded')
      assert.equal(killedSignals.includes('SIGKILL'), true, 'budget expiry during fetchVersionAt must send SIGKILL to child')
      assert.equal(childExited, true, 'budget expiry during fetchVersionAt must wait for child exit before returning')
      assert.equal(proxyClosed, true, 'budget expiry during fetchVersionAt must wait for proxy close before returning')
      assert.equal(existsSync(profileDir), false, 'budget expiry during fetchVersionAt must remove profile dir before returning')
      assert.equal(requestReceived, true)
      for (let i = 0; i < 20 && !requestClosed; i += 1) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.equal(requestClosed, true, 'aborting fetchVersionAt must close the in-flight HTTP request before test cleanup')
    } finally {
      for (const sock of sockets) sock.destroy()
      await new Promise((resolve) => versionServer.close(() => resolve()))
    }
  })

  it('rolls back partial screenshot files on mid-write abort and cleans .tmp on handle.close() failure', async () => {
    const mediaDir = join(root, 'abort-shots-media')
    const controller = new AbortController()
    let openCalls = 0
    const rows = await persistSiteScreenshots({
      url: 'https://example.com',
      mediaDir,
      signal: controller.signal,
      outcomes: [
        { kind: 'desktop', ok: true, buffer: Buffer.from('png-1') },
        { kind: 'mobile', ok: true, buffer: Buffer.from('png-2') },
      ],
      deps: {
        open: async (file, flags, mode) => {
          openCalls += 1
          const handle = await fsOpen(file, flags, mode)
          if (openCalls === 1) controller.abort()
          return handle
        },
      },
    })
    assert.deepEqual(rows, [])
    assert.equal(openCalls, 1)
    assert.deepEqual(readdirSync(mediaDir), [], 'aborted persistSiteScreenshots using real writeAtomic must roll back every written file')

    const closeFailDir = join(root, 'close-fail-shots-media')
    let shotsCloseCalls = 0
    let shotsHandleClosed = false
    const closeErrRows = await persistSiteScreenshots({
      url: 'https://example.com',
      mediaDir: closeFailDir,
      outcomes: [{ kind: 'desktop', ok: true, buffer: Buffer.from('png-close-fail') }],
      deps: {
        open: async (file, flags, mode) => {
          const realHandle = await fsOpen(file, flags, mode)
          return {
            stat: () => realHandle.stat(),
            chmod: (m) => realHandle.chmod(m),
            writeFile: (buf) => realHandle.writeFile(buf),
            sync: () => realHandle.sync(),
            close: async () => {
              shotsCloseCalls += 1
              if (shotsCloseCalls === 1) throw new Error('close-io-error')
              await realHandle.close()
              shotsHandleClosed = true
            },
          }
        },
      },
    })
    assert.deepEqual(closeErrRows, [])
    assert.equal(shotsCloseCalls, 2, 'writeAtomic cleanup must retry closing still-open handle after first close() rejects')
    assert.equal(shotsHandleClosed, true, 'writeAtomic cleanup must finish closing real handle')
    assert.deepEqual(readdirSync(closeFailDir), [], 'writeAtomic handle.close() failure must remove .tmp file')
  })

  it('aborts launchBrowser and awaits late createProxy close before returning when budgetMs expires during createProxy', async () => {
    const profileDir = join(root, 'budget-late-proxy-profile')
    mkdirSync(profileDir, { recursive: true })
    const events = []
    let spawnCount = 0
    const res = await captureSiteScreenshots({
      url: 'https://example.com',
      kind: 'digital',
      budgetMs: 30,
      locate: () => '/usr/bin/chrome',
      launch: launchBrowser,
      launchOptions: {
        userDataDir: profileDir,
        createProxy: async () => {
          await new Promise((r) => setTimeout(r, 70))
          events.push('proxy-created')
          return {
            url: 'http://127.0.0.1:49997',
            close: async () => {
              await new Promise((r) => setTimeout(r, 40))
              events.push('proxy-closed')
            },
          }
        },
        spawnImpl: () => {
          spawnCount += 1
          return null
        },
      },
    })
    events.push('returned')
    assert.equal(res.report.status, 'failed')
    assert.equal(res.report.reason, 'budget-exceeded')
    assert.equal(spawnCount, 0)
    assert.equal(existsSync(profileDir), false)
    assert.deepEqual(events, ['proxy-created', 'proxy-closed', 'returned'])
  })

  it('cleans up product image .tmp files on writeAtomic handle.close() and rename() failures', async () => {
    const closeFailDir = join(root, 'close-fail-product-images')
    let imgCloseCalls = 0
    let imgHandleClosed = false
    const closeRows = await persistProductImages({
      url: 'https://cdn.example.com/product',
      images: ['https://cdn.example.com/p1.png'],
      mediaDir: closeFailDir,
      fetcher: async () => new Response(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
      deps: {
        open: async (file, flags, mode) => {
          const realHandle = await fsOpen(file, flags, mode)
          return {
            stat: () => realHandle.stat(),
            chmod: (m) => realHandle.chmod(m),
            writeFile: (buf) => realHandle.writeFile(buf),
            sync: () => realHandle.sync(),
            close: async () => {
              imgCloseCalls += 1
              if (imgCloseCalls === 1) throw new Error('img-close-io-error')
              await realHandle.close()
              imgHandleClosed = true
            },
          }
        },
      },
    })
    assert.deepEqual(closeRows, [])
    assert.equal(imgCloseCalls, 2, 'product-images writeAtomic cleanup must retry closing still-open handle after first close() rejects')
    assert.equal(imgHandleClosed, true, 'product-images writeAtomic cleanup must finish closing real handle')
    assert.deepEqual(readdirSync(closeFailDir), [], 'product-images writeAtomic handle.close() failure must remove .tmp file')

    const renameFailDir = join(root, 'rename-fail-product-images')
    const renameRows = await persistProductImages({
      url: 'https://cdn.example.com/product',
      images: ['https://cdn.example.com/p2.png'],
      mediaDir: renameFailDir,
      fetcher: async () => new Response(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
      deps: {
        rename: async () => {
          throw new Error('img-rename-io-error')
        },
      },
    })
    assert.deepEqual(renameRows, [])
    assert.deepEqual(readdirSync(renameFailDir), [], 'product-images writeAtomic rename() failure must remove .tmp file')
  })

  it('returns budget-exceeded instead of captured when budgetMs expires synchronously or asynchronously during handle.dispose()', async () => {
    for (const mode of ['sync', 'async']) {
      let disposed = false
      let captureCalls = 0
      const res = await captureSiteScreenshots({
        url: 'https://example.com',
        kind: 'digital',
        budgetMs: 15,
        settleMs: 0,
        retrySettleMs: 0,
        locate: () => '/usr/bin/chrome',
        launch: async () => ({
          dispose: async () => {
            if (mode === 'sync') {
              const until = Date.now() + 55
              while (Date.now() < until) {}
            } else {
              await new Promise((r) => setTimeout(r, 55))
            }
            disposed = true
          },
        }),
        attach: async () => ({
          navigate: async () => {},
          capture: async () => {
            captureCalls += 1
            return Buffer.from('fast-frame')
          },
          close: async () => {},
        }),
      })
      assert.equal(captureCalls, 2, `${mode} dispose overrun still ran both captures before teardown`)
      assert.equal(disposed, true, `${mode} dispose must complete before captureSiteScreenshots settles`)
      assert.equal(res.report.status, 'failed', `${mode} dispose overrun must fail instead of returning captured`)
      assert.equal(res.report.reason, 'budget-exceeded', `${mode} dispose overrun must report budget-exceeded`)
      assert.deepEqual(res.outcomes, [], `${mode} dispose overrun must discard stale viewport outcomes`)
    }
  })

  it('returns budget-exceeded without launching when synchronous locate() exceeds budgetMs', async () => {
    for (const located of ['/usr/bin/chrome', null]) {
      let launchCalls = 0
      const res = await captureSiteScreenshots({
        url: 'https://example.com',
        kind: 'digital',
        budgetMs: 15,
        locate: () => {
          const until = Date.now() + 55
          while (Date.now() < until) {}
          return located
        },
        launch: async () => {
          launchCalls += 1
          return { dispose: async () => {} }
        },
      })
      assert.equal(launchCalls, 0)
      assert.equal(res.report.status, 'failed')
      assert.equal(res.report.reason, 'budget-exceeded')
      assert.deepEqual(res.outcomes, [])
    }
  })

  it('deducts synchronous locate() duration from remaining screenshot budgetMs before arming launch timer', async () => {
    const start = performance.now()
    let launchAborted = false
    let disposed = false
    const res = await captureSiteScreenshots({
      url: 'https://example.com',
      kind: 'digital',
      budgetMs: 180,
      locate: () => {
        const until = performance.now() + 130
        while (performance.now() < until) {}
        return '/usr/bin/chrome'
      },
      launch: async (_bin, opts) => await new Promise((resolve, reject) => {
        const onAbort = () => {
          launchAborted = true
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        }
        if (opts?.signal?.aborted) {
          onAbort()
          return
        }
        opts?.signal?.addEventListener('abort', onAbort, { once: true })
        setTimeout(() => {
          disposed = true
          resolve({ dispose: async () => {} })
        }, 5000).unref?.()
      }),
    })
    const elapsedMs = performance.now() - start
    assert.equal(launchAborted, true)
    assert.equal(disposed, false)
    assert.equal(res.report.status, 'failed')
    assert.equal(res.report.reason, 'budget-exceeded')
    assert.deepEqual(res.outcomes, [])
    assert.ok(elapsedMs < 260, `elapsedMs=${Math.round(elapsedMs)} exceeded overall 180ms budget window after 130ms sync locate()`)
  })

  it('does not dial upstream after proxy.close() completes while HTTP or CONNECT DNS lookup is pending', async () => {
    const waiters = []
    let upstreamHttpCalls = 0
    let upstreamConnectCalls = 0
    const proxy = await createEphemeralPublicProxy({
      resolver: async () => await new Promise((resolve) => {
        waiters.push(resolve)
      }),
      httpRequestImpl: () => {
        upstreamHttpCalls += 1
        return new EventEmitter()
      },
      connectImpl: () => {
        upstreamConnectCalls += 1
        return new EventEmitter()
      },
    })

    const httpReq = httpRequest({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'GET',
      path: 'http://delayed-dns.example/test',
    })
    httpReq.on('error', () => {})
    httpReq.end()

    const tunnel = netConnect({ host: '127.0.0.1', port: proxy.port })
    tunnel.on('error', () => {})
    tunnel.write('CONNECT delayed-dns.example:443 HTTP/1.1\r\nHost: delayed-dns.example:443\r\n\r\n')

    const waitUntil = Date.now() + 1000
    while (waiters.length < 2 && Date.now() < waitUntil) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.equal(waiters.length, 2, 'both plain HTTP and CONNECT requests must be awaiting DNS lookup')

    await proxy.close()
    for (const resolveDns of waiters) {
      resolveDns([{ address: '93.184.216.34', family: 4 }])
    }
    await new Promise((r) => setTimeout(r, 30))

    assert.equal(upstreamHttpCalls, 0, 'closed proxy must not start HTTP upstream request after late DNS resolution')
    assert.equal(upstreamConnectCalls, 0, 'closed proxy must not open CONNECT upstream socket after late DNS resolution')
  })

  it('rejects in-flight CDP commands and navigation immediately on WebSocket close with zero unhandled rejections', async () => {
    const unhandled = []
    const onUnhandled = (reason) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const makeFakeWs = (holdMethod) => {
        const listeners = new Map()
        const ws = {
          readyState: 1,
          OPEN: 1,
          addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set())
            listeners.get(type).add(fn)
          },
          removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn)
          },
          emit(type, evt = {}) {
            for (const fn of [...(listeners.get(type) ?? [])]) fn(evt)
          },
          send(raw) {
            const msg = JSON.parse(String(raw))
            if (msg.method === holdMethod) return
            queueMicrotask(() => {
              const result = msg.method === 'Target.createTarget'
                ? { targetId: 'target-1' }
                : msg.method === 'Target.attachToTarget'
                  ? { sessionId: 'sess-1' }
                  : {}
              ws.emit('message', { data: JSON.stringify({ id: msg.id, result }) })
            })
          },
          close(code = 1006, reason = 'ws closed') {
            ws.readyState = 3
            ws.emit('close', { code, reason })
          },
        }
        return ws
      }

      const desktop = { kind: 'desktop', width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false }

      // Case A: WebSocket closes while Page.captureScreenshot is pending.
      const wsShot = makeFakeWs('Page.captureScreenshot')
      const pageShot = await attachPage({ webSocketDebuggerUrl: 'ws://127.0.0.1/mock' }, desktop, {
        socketFactory: () => wsShot,
        timeoutMs: 30,
      })
      const shotPromise = pageShot.capture()
      queueMicrotask(() => wsShot.close(1006, 'transport dropped'))
      await assert.rejects(() => shotPromise, /transport dropped|closed/i)

      // Case B: WebSocket closes while waitForEvent(Page.loadEventFired) awaits load AFTER Page.navigate returns.
      const wsNav = makeFakeWs(null)
      const pageNav = await attachPage({ webSocketDebuggerUrl: 'ws://127.0.0.1/mock' }, desktop, {
        socketFactory: () => wsNav,
        timeoutMs: 120,
      })
      const navPromise = pageNav.navigate('https://example.com/slow', 120)
      setTimeout(() => wsNav.close(1006, 'socket reset'), 15)
      await assert.rejects(() => navPromise, /CDP connection closed|socket reset/i)

      await new Promise((r) => setTimeout(r, 150))
      assert.equal(unhandled.length, 0, 'navigation timeout + socket close must not trigger unhandledRejection')
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('redacts hub.pageFetch error messages and URLs in warnings across active and post-abort failures', async () => {
    const warnings = []
    const origWarn = console.warn
    console.warn = (...args) => { warnings.push(args.map((x) => String(x)).join(' ')) }
    try {
      const secretMsg = 'UPSTREAM_BODY_LEAK https://internal-secret.example/?token=topsecret123'
      const controller = new AbortController()
      let rejectLateFetch
      const usableHtml = [
        '<html><head><title>Aurora Coffee Mug 350ml</title>',
        '<meta name="description" content="Double-wall ceramic travel mug keeps drinks hot for 6 hours." />',
        '<meta property="og:title" content="Aurora Coffee Mug 350ml" />',
        '</head><body><h1>Aurora Coffee Mug 350ml</h1>',
        '<p>Price: $29.90. Non-slip silicone base and matte finish.</p>',
        '<ul><li>350ml capacity</li><li>6-hour heat retention</li></ul>',
        '</body></html>',
      ].join('')
      await importProductFromUrl({
        url: 'https://example.com/item-1',
        hub: {
          pageFetch: () => Promise.reject(Object.assign(new Error(secretMsg), { code: 'ECONNRESET', status: 502 })),
        },
        fetcher: async () => new Response(usableHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      })
      await importProductFromUrl({
        url: 'https://example.com/item-3',
        hub: { pageFetch: async () => { throw Object.assign(new Error(secretMsg), { code: 'fixture_upstream_label', status: 504 }) } },
        fetcher: async () => new Response(usableHtml),
      })
      const latePromise = importProductFromUrl({
        url: 'https://example.com/item-2',
        signal: controller.signal,
        hub: {
          pageFetch: () => new Promise((_, reject) => { rejectLateFetch = reject }),
        },
        fetcher: async () => new Response(usableHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      })
      await Promise.resolve()
      controller.abort()
      await assert.rejects(() => latePromise, (err) => err?.code === 'link-import-aborted')
      rejectLateFetch?.(Object.assign(new Error(secretMsg), { code: 'ETIMEDOUT', status: 504 }))
      await new Promise((r) => setTimeout(r, 15))

      const joined = warnings.join('\n')
      assert.match(joined, /ECONNRESET/)
      assert.match(joined, /502/)
      assert.match(joined, /ETIMEDOUT/)
      assert.match(joined, /code=hub-read-error status=504/)
      assert.doesNotMatch(joined, /fixture_upstream_label/)
      assert.equal(joined.includes('UPSTREAM_BODY_LEAK'), false)
      assert.equal(joined.includes('topsecret123'), false)
      assert.equal(joined.includes('internal-secret.example'), false)
    } finally {
      console.warn = origWarn
    }
  })

  it('enforces budgetMs with injected now clock and runs blank-frame retry only when remaining budget covers retrySettleMs', async () => {
    const makeChunk = (type, data) => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length, 0)
      const typeBuf = Buffer.from(type, 'ascii')
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
      return Buffer.concat([len, typeBuf, data, crc])
    }
    const makePngBuf = (blank, padBytes = 0) => {
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(1440, 0)
      ihdr.writeUInt32BE(900, 4)
      ihdr.writeUInt8(8, 8)
      ihdr.writeUInt8(6, 9)
      const p0 = blank ? Buffer.from([0, 0, 0, 0xff]) : Buffer.from([0x10, 0x20, 0x30, 0xff])
      const p1 = blank ? Buffer.from([0, 0, 0, 0xff]) : Buffer.from([0xf0, 0x40, 0x50, 0xff])
      const row0 = Buffer.concat([Buffer.from([0]), p0, ...Array.from({ length: 1439 }, () => p1)])
      const rest = Buffer.concat([Buffer.from([0]), ...Array.from({ length: 1440 }, () => p1)])
      const raw = Buffer.concat([row0, ...Array.from({ length: 899 }, () => rest)])
      const parts = [Buffer.from('89504e470d0a1a0a', 'hex'), makeChunk('IHDR', ihdr), makeChunk('IDAT', deflateSync(raw))]
      if (padBytes > 0) parts.push(makeChunk('tEXt', Buffer.concat([Buffer.from('pad\0', 'ascii'), Buffer.alloc(padBytes, 0x41)])))
      parts.push(makeChunk('IEND', Buffer.alloc(0)))
      return Buffer.concat(parts)
    }
    const blankBuf = makePngBuf(true, 0)
    const richBuf = makePngBuf(false, 64 * 1024)

    // Case 1: Remaining budget (1000ms) <= retrySettleMs + RETRY_CAPTURE_HEADROOM_MS (1100ms) skips blank-frame retry.
    let nowA = 0
    let desktopShotsA = 0
    const resA = await captureSiteScreenshots({
      url: 'https://example.com/blank-skip',
      kind: 'digital',
      budgetMs: 1050,
      retrySettleMs: 100,
      navTimeoutMs: 50,
      settleMs: 20,
      now: () => nowA,
      sleep: async (ms) => { nowA += ms },
      locate: () => '/usr/bin/mock-chrome',
      launch: async () => ({ endpoint: { webSocketDebuggerUrl: 'ws://127.0.0.1/mock' }, close: async () => {} }),
      attach: async (_handle, spec) => ({
        navigate: async () => { nowA = Math.max(nowA, 50) },
        capture: async () => {
          if (spec.kind === 'desktop') desktopShotsA += 1
          return blankBuf
        },
        close: async () => {},
      }),
    })
    assert.ok(Array.isArray(resA.outcomes))
    assert.equal(desktopShotsA, 1, 'remaining budget <= retrySettleMs + headroom must skip blank retry on desktop')

    // Case 2: Remaining budget (1480ms) > retrySettleMs + RETRY_CAPTURE_HEADROOM_MS (1100ms) waits retrySettleMs and promotes recovered frame.
    let nowB = 0
    let desktopShotsB = 0
    const resB = await captureSiteScreenshots({
      url: 'https://example.com/blank-retry',
      kind: 'digital',
      budgetMs: 1500,
      retrySettleMs: 100,
      navTimeoutMs: 50,
      settleMs: 10,
      now: () => nowB,
      sleep: async (ms) => { nowB += ms },
      locate: () => '/usr/bin/mock-chrome',
      launch: async () => ({ endpoint: { webSocketDebuggerUrl: 'ws://127.0.0.1/mock' }, close: async () => {} }),
      attach: async (_handle, spec) => ({
        navigate: async () => { nowB = Math.max(nowB, 10) },
        capture: async () => {
          if (spec.kind !== 'desktop') return richBuf
          desktopShotsB += 1
          return desktopShotsB === 1 ? blankBuf : richBuf
        },
        close: async () => {},
      }),
    })
    assert.ok(Array.isArray(resB.outcomes))
    assert.equal(desktopShotsB, 2, 'remaining budget > retrySettleMs + headroom must retry once and recover on desktop')
    const desktopOutcome = resB.outcomes.find((o) => o.kind === 'desktop')
    assert.equal(desktopOutcome?.ok, true)
    assert.equal(desktopOutcome?.buffer?.length, richBuf.length)
  })

  it('adds Content-Disposition: attachment for SVG sendPreview and scrubs late socialData abort warning messages', async () => {
    const svgFile = join(root, 'legacy.svg')
    writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    let headStatus = 0
    let headHeaders = {}
    const fakeRes = new PassThrough()
    fakeRes.writeHead = (status, headers) => {
      headStatus = status
      headHeaders = headers
    }
    const drained = new Promise((resolve) => {
      fakeRes.once('finish', resolve)
    })
    fakeRes.resume()
    sendPreview(fakeRes, 200, { absolutePath: svgFile, mime: 'image/svg+xml; charset=utf-8', size: 42 })
    await drained
    assert.equal(headStatus, 200)
    assert.equal(headHeaders['Content-Disposition'], 'attachment')
    assert.match(String(headHeaders['Content-Security-Policy'] || ''), /sandbox/)

    const warnings = []
    const prevWarn = console.warn
    console.warn = (a, b) => { warnings.push([String(a), String(b)]) }
    try {
      const controller = new AbortController()
      let rejectLate
      const pending = new Promise((_, reject) => { rejectLate = reject })
      const err = new Error('Bearer secret_tok_xyz_12345 at https://private.invalid/path')
      err.code = 'ECONNRESET'
      const promise = fetchTikTokShopProductViaHub({
        url: 'https://shop.tiktok.com/view/product/1729400000000000001',
        signal: controller.signal,
        socialData: () => pending,
      })
      controller.abort()
      await assert.rejects(promise, /aborted/i)
      rejectLate(err)
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(warnings.length >= 1, true)
      const serialized = warnings.map((row) => row.join(' ')).join('\n')
      assert.ok(serialized.includes('code=ECONNRESET'))
      assert.equal(serialized.includes('secret_tok_xyz_12345'), false)
      assert.equal(serialized.includes('private.invalid'), false)
    } finally {
      console.warn = prevWarn
    }
  })

  it('logs only a recognized late SocialData error classification after cancellation', async () => {
    const warnings = []
    const prevWarn = console.warn
    console.warn = (a, b) => { warnings.push([String(a), String(b)]) }
    try {
      const rows = [
        [Object.assign(new Error('fixture-upstream-message'), { code: 'ECONNRESET' }), 'ECONNRESET'],
        [Object.assign(new Error('fixture-upstream-message'), { code: 'fixture_upstream_code' }), 'unknown'],
        [Object.assign(new Error('fixture-upstream-message'), { name: 'fixture_upstream_name' }), 'unknown'],
      ]
      for (const [error] of rows) {
        const controller = new AbortController()
        let rejectLate
        const pending = new Promise((_, reject) => { rejectLate = reject })
        const promise = fetchTikTokShopProductViaHub({
          url: 'https://shop.tiktok.com/view/product/1729400000000000001',
          signal: controller.signal,
          socialData: () => pending,
        })
        controller.abort()
        await assert.rejects(promise, /aborted/i)
        rejectLate(error)
        await new Promise(setImmediate)
      }
      assert.deepEqual(warnings.map((row) => row[1]), rows.map(([, code]) => `code=${code}`))
      assert.doesNotMatch(warnings.join('\n'), /fixture[_-]upstream/)
    } finally {
      console.warn = prevWarn
    }
  })

  it('streams NDJSON stage, patch (with draft-media immediately readable), and done lines over HTTP', async () => {
    const mediaDir = join(root, 'ndjson-media')
    mkdirSync(mediaDir, { recursive: true })
    const shotFile = join(mediaDir, 'site-demo-desktop-1.png')
    writeFileSync(shotFile, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))

    const draftMedia = createDraftMediaRegistry({ mediaDir })
    const { dispatcher } = makeDispatcher({
      mediaDir,
      draftMedia,
      importFromUrl: async ({ onStage, onPatch }) => {
        onStage?.('fetching')
        onPatch?.({ name: 'Demo App', kind: 'digital', link: 'https://demo.example.com' }, 'heuristic')
        await new Promise((r) => setTimeout(r, 15))
        onPatch?.({
          media: [{ id: 'med_stream1', real_path: shotFile, original_name: 'site-demo-desktop-1.png' }],
          cover_media_id: 'med_stream1',
        }, 'media')
        assert.equal(draftMedia.size(), 1)
        onStage?.('analyzing-strategy')
        await new Promise((r) => setTimeout(r, 15))
        return {
          name: 'Demo App Refined',
          kind: 'digital',
          link: 'https://demo.example.com',
          media: [{ id: 'med_stream1', real_path: shotFile, original_name: 'site-demo-desktop-1.png' }],
          cover_media_id: 'med_stream1',
          analysis: { mode: 'model', model: 'demo-model', reason: null },
        }
      },
    })

    let mountedRoute = null
    const dispose = registerProductsRoutes(
      { register: (route) => { mountedRoute = route; return () => {} } },
      dispatcher,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )
    const server = createServer((req, res) => { void mountedRoute.handler(req, res, undefined) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port

    try {
      const res = await fetch(`http://127.0.0.1:${port}/omnimux/products/import-from-link`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/x-ndjson, application/json',
        },
        body: JSON.stringify({ url: 'https://demo.example.com', kind: 'digital' }),
      })
      assert.equal(res.status, 200)
      assert.match(String(res.headers.get('content-type')), /application\/x-ndjson/)
      const lines = (await res.text()).trim().split('\n').map((line) => JSON.parse(line))
      assert.deepEqual(
        lines.map((row) => (row.type === 'patch' ? `patch:${row.phase}` : row.type)),
        ['stage', 'patch:heuristic', 'patch:media', 'stage', 'done'],
      )
      assert.equal(lines[4].data.name, 'Demo App Refined')

      // Non-NDJSON callers still receive plain JSON.
      const jsonRes = await fetch(`http://127.0.0.1:${port}/omnimux/products/import-from-link`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://demo.example.com', kind: 'digital' }),
      })
      assert.equal(jsonRes.status, 200)
      assert.match(String(jsonRes.headers.get('content-type')), /application\/json/)
      const jsonBody = await jsonRes.json()
      assert.equal(jsonBody.success, true)
      assert.equal(jsonBody.data.name, 'Demo App Refined')
    } finally {
      dispose()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  })

  it('emits a safe terminal error frame when a done NDJSON line is withheld by SECRET_PATTERN', async () => {
    const paths = { libraryFile: join(root, 'lib-redact.json'), mediaDir: join(root, 'media-redact') }
    const library = createLibraryStore({ paths })
    const dispatcher = createProductsDispatcher({
      library,
      paths,
      importFromUrl: async ({ onStage }) => {
        onStage?.('fetching')
        return {
          name: 'OAuth Docs',
          kind: 'digital',
          selling_points: 'Explains how access_token works in OAuth 2.0 flows',
          link: 'https://oauth.example.com',
          media: [],
          cover_media_id: null,
          analysis: { mode: 'heuristic', model: null, reason: null },
        }
      },
    })
    let mountedRoute = null
    const dispose = registerProductsRoutes(
      { register: (route) => { mountedRoute = route; return () => {} } },
      dispatcher,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )
    const server = createServer((req, res) => { void mountedRoute.handler(req, res, undefined) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      const res = await fetch(`http://127.0.0.1:${port}/omnimux/products/import-from-link`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/x-ndjson, application/json',
        },
        body: JSON.stringify({ url: 'https://oauth.example.com', kind: 'digital' }),
      })
      assert.equal(res.status, 200)
      const lines = (await res.text()).trim().split('\n').map((line) => JSON.parse(line))
      assert.equal(lines.length, 2)
      assert.equal(lines[0].type, 'stage')
      assert.deepEqual(lines[1], {
        type: 'error',
        status: 500,
        error: 'internal',
        message: 'response withheld',
      })
    } finally {
      dispose()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  })
})

describe('ProductsDispatcher multi-format staging, asset-ref routes, range & text previews', () => {
  it('stages folder/audio/text, rejects svg/.env, mixes managed + asset-ref without copying refs, serves files/text/Range/HEAD, and keeps asset on delete', async () => {
    const mediaDir = join(root, 'store', 'media')
    mkdirSync(mediaDir, { recursive: true })
    const packDir = join(root, 'local-pack')
    mkdirSync(packDir, { recursive: true })
    const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00', 'latin1')
    const wavFile = join(packDir, 'voice.wav')
    const noteFile = join(packDir, 'notes.md')
    const svgFile = join(root, 'bad.svg')
    const envFile = join(root, '.env')
    writeFileSync(wavFile, wavBytes)
    writeFileSync(noteFile, '# product brief')
    writeFileSync(svgFile, '<svg></svg>')
    writeFileSync(envFile, 'SECRET=1')

    const assetFile = join(root, 'asset-copy.wav')
    writeFileSync(assetFile, wavBytes)
    const assets = new Map([
      ['ast_keep', {
        id: 'ast_keep',
        name: '音频资产',
        type: 'custom',
        cite: '@自定义/音频资产',
        files: [{ id: 'fil_a1', original_name: 'asset-copy.wav', real_path: assetFile, kind: 'audio', size: wavBytes.length }],
      }],
    ])
    const assetLib = {
      getAsset: (id) => assets.get(id) ?? null,
      resolveEntryPath: (assetId, fileId) => {
        const a = assets.get(assetId)
        const f = a?.files?.find((row) => row.id === fileId)
        if (!f) throw Object.assign(new Error('missing'), { code: 'path-not-found' })
        return { absolutePath: f.real_path, isDirectory: false }
      },
      resolvePreview: (assetId, fileId) => {
        const resolved = assetLib.resolveEntryPath(assetId, fileId)
        return { absolutePath: resolved.absolutePath, mime: 'audio/wav', size: wavBytes.length }
      },
      listFileEntries: () => ({ entries: [] }),
      readTextFile: async () => ({ content: '', name: '', size: 0 }),
    }
    const library = createLibraryStore({
      paths: { libraryFile: join(root, 'store', 'library.json') },
      getAssetLibrary: () => assetLib,
    })
    const dispatcher = createProductsDispatcher({ library, paths: { libraryFile: join(root, 'store', 'library.json'), mediaDir } })

    // Reject .svg and .env during stage.
    for (const [badPath, code] of [[svgFile, 'unsupported-media-type'], [envFile, 'path-denied']]) {
      const rej = await dispatcher.dispatch({
        ...post('/omnimux/products/media/stage', { paths: [badPath] }),
        takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
      })
      assert.equal(rej.body.error, code, badPath)
    }

    // Stage folder, audio, text.
    const staged = await dispatcher.dispatch({
      ...post('/omnimux/products/media/stage', { paths: [packDir, wavFile, noteFile] }),
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(staged.status, 200)
    assert.equal(staged.body.media.length, 3)
    const stagedDir = staged.body.media[0]
    assert.equal(stagedDir.kind, 'directory')
    assert.equal(stagedDir.is_dir, true)

    // Create mixing staged managed items and asset-ref (no OS picker grant needed for asset-ref).
    const managedBefore = readdirSync(mediaDir).length
    const created = await dispatcher.dispatch(post('/omnimux/products', {
      name: '混合素材商品',
      media: [
        ...staged.body.media,
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_keep' } },
      ],
    }))
    assert.equal(created.status, 200)
    assert.equal(readdirSync(mediaDir).length, managedBefore)
    const product = created.body.product
    assert.equal(product.linked_asset_count, 1)

    const dirMed = product.media.find((m) => m.is_dir)
    const textMed = product.media.find((m) => m.kind === 'text')
    const audioMed = product.media.find((m) => m.kind === 'audio' && m.source === 'managed')
    const refMed = product.media.find((m) => m.source === 'asset-ref')

    // List folder entries and fetch text preview.
    const filesRes = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${dirMed.id}/files` })
    assert.equal(filesRes.status, 200)
    assert.equal(filesRes.body.entries.length, 2)

    const textRes = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${textMed.id}/text` })
    assert.equal(textRes.status, 200)
    assert.equal(textRes.text, '# product brief')

    // Verify sendPreview Range 206, invalid 416, and HEAD zero body + sandbox CSP.
    const audioPreview = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${audioMed.id}` })
    assert.equal(audioPreview.status, 200)
    assert.equal(audioPreview.stream.mime, 'audio/wav')

    const callSendPreview = async (method, rangeHeader) => {
      let status = 0
      let headers = {}
      const chunks = []
      const res = new PassThrough()
      res.writeHead = (s, h) => { status = s; headers = h }
      res.on('data', (c) => chunks.push(c))
      const done = new Promise((r) => res.once('finish', r))
      sendPreview(res, 200, audioPreview.stream, { method, headers: rangeHeader ? { range: rangeHeader } : {} })
      await done
      return { status, headers, body: Buffer.concat(chunks) }
    }
    const partial = await callSendPreview('GET', 'bytes=0-3')
    assert.equal(partial.status, 206)
    assert.deepEqual(partial.body, wavBytes.subarray(0, 4))
    assert.equal(partial.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(partial.headers['X-Content-Type-Options'], 'nosniff')

    const invalid = await callSendPreview('GET', 'bytes=999-1000')
    assert.equal(invalid.status, 416)

    const head = await callSendPreview('HEAD', 'bytes=0-3')
    assert.equal(head.status, 206)
    assert.equal(head.body.length, 0)

    // Missing asset retained on GET ?view=edit.
    assets.delete('ast_keep')
    const editRes = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}?view=edit` })
    assert.equal(editRes.status, 200)
    const editRef = editRes.body.product.media.find((m) => m.id === refMed.id)
    assert.equal(editRef.status, 'missing')

    // DELETE cleans managed copies/dirs while leaving Asset Library file intact.
    const deleted = await dispatcher.dispatch(del(`/omnimux/products/${product.id}`))
    assert.equal(deleted.status, 200)
    assert.equal(existsSync(dirMed.real_path), false)
    assert.equal(existsSync(assetFile), true)
  })

  it('serves downscaled ?w= thumbnails and ETag/304 on product preview routes', async () => {
    const prodRoot = join(root, 'prod-thumb-store')
    const mediaDir = join(prodRoot, 'media')
    mkdirSync(mediaDir, { recursive: true })
    const imgPath = join(mediaDir, 'cover.png')
    const origBytes = Buffer.alloc(65_000, 0x33)
    writeFileSync(imgPath, origBytes)
    const fakeThumbPath = join(prodRoot, 'thumb.webp')
    const thumbBytes = Buffer.from('RIFF....WEBPVP8 prod')
    writeFileSync(fakeThumbPath, thumbBytes)

    const library = createLibraryStore({
      paths: { dir: prodRoot, libraryFile: join(prodRoot, 'library.json'), mediaDir },
    })
    const created = library.add({ name: 'Thumb Product', media: [{ real_path: imgPath, original_name: 'cover.png' }] })
    const mediaId = created.media.at(0).id

    let thumbCalls = 0
    const dispatcher = createProductsDispatcher({
      library,
      paths: { dir: prodRoot, mediaDir },
      thumbCache: {
        async getThumbnail(req) {
          thumbCalls += 1
          return {
            absolutePath: fakeThumbPath,
            mime: 'image/webp',
            size: thumbBytes.length,
            mtimeMs: 1700000000000,
            etag: `"prod-w${req.width}"`,
            cached: false,
          }
        },
      },
    })

    const orig = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${created.id}?preview=${mediaId}` })
    assert.equal(orig.status, 200)
    assert.equal(orig.stream.size, origBytes.length)
    assert.equal(thumbCalls, 0)

    const callPreview = async (stream, reqHeaders = {}) => {
      let status = 0
      let headers = {}
      const chunks = []
      const res = new PassThrough()
      res.writeHead = (s, h) => { status = s; headers = h }
      res.on('data', (c) => chunks.push(c))
      const done = new Promise((r) => res.once('finish', r))
      sendPreview(res, 200, stream, { method: 'GET', headers: reqHeaders })
      await done
      return { status, headers, body: Buffer.concat(chunks) }
    }

    const origResp = await callPreview(orig.stream)
    assert.equal(origResp.status, 200)
    assert.ok(origResp.headers.ETag)
    assert.equal(origResp.headers['Cache-Control'], 'private, max-age=300')
    const orig304 = await callPreview(orig.stream, { 'if-none-match': origResp.headers.ETag })
    assert.equal(orig304.status, 304)
    assert.equal(orig304.body.length, 0)

    const thumb = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${created.id}?preview=${mediaId}&w=320` })
    assert.equal(thumb.status, 200)
    assert.equal(thumbCalls, 1)
    assert.equal(thumb.stream.mime, 'image/webp')
    const thumbResp = await callPreview(thumb.stream)
    assert.equal(thumbResp.status, 200)
    assert.equal(thumbResp.headers['Cache-Control'], 'private, max-age=86400')
    assert.equal(thumbResp.headers.ETag, '"prod-w384"')
    assert.equal(thumbResp.body.length, thumbBytes.length)
    const thumb304 = await callPreview(thumb.stream, { 'if-none-match': '"prod-w384"' })
    assert.equal(thumb304.status, 304)
    assert.equal(thumb304.body.length, 0)

    // Client abort must return 499 aborted instead of streaming the full original.
    const abortedCtrl = new AbortController()
    abortedCtrl.abort()
    const abortedRes = await dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/${created.id}?preview=${mediaId}&w=320`,
      signal: abortedCtrl.signal,
    })
    assert.equal(abortedRes.status, 499)
    assert.equal(abortedRes.aborted, true)
    assert.equal(abortedRes.stream, undefined)

    // Encode failure fallback keeps default 300s cache, never 86400s.
    const failDispatcher = createProductsDispatcher({
      library,
      paths: { dir: prodRoot, mediaDir },
      thumbCache: { async getThumbnail() { return null } },
    })
    const fallback = await failDispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/${created.id}?preview=${mediaId}&w=320`,
    })
    assert.equal(fallback.status, 200)
    const fallbackResp = await callPreview(fallback.stream)
    assert.equal(fallbackResp.headers['Cache-Control'], 'private, max-age=300')
    assert.equal(fallbackResp.body.length, origBytes.length)
  })
})
