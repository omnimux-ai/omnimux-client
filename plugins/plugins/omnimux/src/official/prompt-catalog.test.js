import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createPromptCatalogService,
  isGenerationPromptZone,
  sanitizePublicMediaUrl,
  validatePageNumber,
  validateZoneId,
} from './prompt-catalog.js'
import { createPromptCatalogDispatcher, registerPromptCatalogRoutes } from './prompt-catalog-http.js'

const SITE = 'https://omnimux.example'

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function makeRes() {
  const headers = {}
  return {
    statusCode: 0,
    headers,
    body: '',
    setHeader(k, v) { headers[String(k).toLowerCase()] = v },
    writeHead(code, h = {}) {
      this.statusCode = code
      for (const [k, v] of Object.entries(h)) headers[String(k).toLowerCase()] = v
    },
    end(chunk = '') {
      this.body += String(chunk)
    },
  }
}

describe('prompt-catalog helpers', () => {
  it('validates zone ids and page numbers strictly', () => {
    assert.equal(validateZoneId('gpt-image-2.5'), 'gpt-image-2.5')
    assert.equal(validateZoneId('Seedance-2.0'), 'seedance-2.0')
    assert.throws(() => validateZoneId('../etc'))
    assert.throws(() => validateZoneId('a/b'))
    assert.throws(() => validateZoneId(''))

    assert.deepEqual(validatePageNumber('1'), { page: 1, padded: '0001' })
    assert.deepEqual(validatePageNumber(42), { page: 42, padded: '0042' })
    assert.throws(() => validatePageNumber('0'))
    assert.throws(() => validatePageNumber('10000'))
    assert.throws(() => validatePageNumber('1a'))
  })

  it('filters out live web-code demo zones and empty zones', () => {
    assert.equal(isGenerationPromptZone({ id: 'gpt-image-2.5', mediaType: 'image', count: 10 }), true)
    assert.equal(isGenerationPromptZone({ id: 'seedance-2.5', mediaType: 'video', count: 5 }), true)
    assert.equal(isGenerationPromptZone({ id: 'claude-opus-5.5', mediaType: 'video', count: 277 }), false)
    assert.equal(isGenerationPromptZone({ id: 'gpt-image-2', mediaType: 'audio', count: 10 }), false)
    assert.equal(isGenerationPromptZone({ id: 'gpt-image-2', mediaType: 'image', count: 0 }), false)
  })

  it('sanitizes public media URLs and rejects unsafe schemes or credentials', () => {
    assert.equal(
      sanitizePublicMediaUrl('https://cdn.example/cover.jpg', SITE),
      'https://cdn.example/cover.jpg',
    )
    assert.equal(sanitizePublicMediaUrl('javascript:alert(1)', SITE), '')
    assert.equal(sanitizePublicMediaUrl('data:image/png;base64,abc', SITE), '')
    assert.equal(sanitizePublicMediaUrl('file:///etc/passwd', SITE), '')
    assert.equal(sanitizePublicMediaUrl('https://user:pass@cdn.example/a.jpg', SITE), '')
    assert.equal(sanitizePublicMediaUrl('http://cdn.example/a.jpg', SITE), '')
    assert.equal(
      sanitizePublicMediaUrl('http://127.0.0.1:4567/assets/sample.png', 'http://127.0.0.1:4567'),
      'http://127.0.0.1:4567/assets/sample.png',
    )
  })
})

describe('createPromptCatalogService', () => {
  it('filters manifest zones, caches SWR responses, and deduplicates concurrent fetches', async () => {
    let nowMs = 1_000
    let calls = 0
    const service = createPromptCatalogService({
      siteBaseUrl: SITE,
      now: () => nowMs,
      ttlMs: 5_000,
      fetcher: async (url) => {
        calls += 1
        assert.equal(url, `${SITE}/inspiration-catalog/manifest.json`)
        await new Promise((r) => setTimeout(r, 15))
        return jsonResponse({
          version: 1,
          generatedAt: '2026-10-01T00:00:00Z',
          pageSize: 48,
          zones: [
            { id: 'gpt-image-2.5', label: 'GPT Image 2.5', mediaType: 'image', count: 12, pages: 1, styles: ['anime'], subjects: ['product'] },
            { id: 'claude-opus-5.5', label: 'Claude zone', mediaType: 'video', count: 277, pages: 6 },
            { id: 'seedance-2.5', label: 'Seedance 2.5', mediaType: 'video', count: 8, pages: 1, styles: ['cinematic'], subjects: ['character'] },
          ],
        })
      },
    })

    const [m1, m2] = await Promise.all([service.getManifest(), service.getManifest()])
    assert.equal(calls, 1)
    assert.equal(m1.total, 20)
    assert.deepEqual(m1.zones.map((z) => z.id), ['gpt-image-2.5', 'seedance-2.5'])
    assert.deepEqual(m2.zones.map((z) => z.id), ['gpt-image-2.5', 'seedance-2.5'])

    // Fresh cache hit
    nowMs += 1_000
    await service.getManifest()
    assert.equal(calls, 1)

    // Stale cache serves immediately and refreshes in background
    nowMs += 10_000
    const stale = await service.getManifest()
    assert.equal(stale.total, 20)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(calls, 2)
  })

  it('sanitizes zone pages, omits demo/promptless rows, and fails loudly on cold errors', async () => {
    const requested = []
    const service = createPromptCatalogService({
      siteBaseUrl: SITE,
      fetcher: async (url) => {
        requested.push(url)
        if (url.endsWith('page-0001.json')) {
          return jsonResponse({
            zone: 'gpt-image-2.5',
            page: 1,
            pageSize: 48,
            total: 3,
            totalPages: 1,
            items: [
              {
                id: 'good-1',
                modelKey: 'gpt-image-2.5',
                modelLabel: 'GPT Image 2.5',
                mediaType: 'image',
                title: '海报',
                prompt: 'A clean studio poster',
                posterUrl: 'https://cdn.example/poster.jpg',
                previewVideoUrl: 'javascript:alert(1)',
                sourceUrl: 'https://x.com/example/1',
              },
              {
                id: 'demo-item',
                modelKey: 'gpt-image-2.5',
                mediaType: 'video',
                prompt: 'Interactive page',
                posterUrl: 'https://cdn.example/demo.jpg',
                demoUrl: 'https://demo.example',
              },
              {
                id: 'no-prompt',
                modelKey: 'gpt-image-2.5',
                mediaType: 'image',
                prompt: '   ',
                posterUrl: 'https://cdn.example/empty.jpg',
              },
            ],
          })
        }
        return jsonResponse({ error: 'down' }, 503)
      },
    })

    const page = await service.getZonePage('gpt-image-2.5', 1)
    assert.equal(requested[0], `${SITE}/inspiration-catalog/gpt-image-2.5/page-0001.json`)
    assert.equal(page.items.length, 1)
    assert.equal(page.items[0].id, 'good-1')
    assert.equal(page.items[0].previewVideoUrl, '')
    assert.equal(page.items[0].posterUrl, 'https://cdn.example/poster.jpg')

    await assert.rejects(() => service.getManifest(), /HTTP 503/)
  })

  it('rejects cross-origin redirects and oversized responses', async () => {
    const redirectService = createPromptCatalogService({
      siteBaseUrl: SITE,
      fetcher: async () => new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/inspiration-catalog/manifest.json' },
      }),
    })
    await assert.rejects(() => redirectService.getManifest(), /origin/i)

    const bigService = createPromptCatalogService({
      siteBaseUrl: SITE,
      maxBytes: 1024,
      fetcher: async () => new Response('x'.repeat(2048), {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '2048' },
      }),
    })
    await assert.rejects(() => bigService.getManifest(), /size limit/i)

    // Streaming overflow with no Content-Length header
    const streamBigService = createPromptCatalogService({
      siteBaseUrl: SITE,
      maxBytes: 1024,
      fetcher: async () => {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(700).fill(97))
            controller.enqueue(new Uint8Array(700).fill(98))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await assert.rejects(() => streamBigService.getManifest(), (err) => err.status === 413)

    // Redirect hop cap (> 3 hops -> 502)
    let hop = 0
    const hopService = createPromptCatalogService({
      siteBaseUrl: SITE,
      fetcher: async () => {
        hop += 1
        return new Response(null, {
          status: 302,
          headers: { location: `${SITE}/inspiration-catalog/hop-${hop}.json` },
        })
      },
    })
    await assert.rejects(() => hopService.getManifest(), (err) => err.status === 502 && /redirect/i.test(err.message))
  })
})

describe('registerPromptCatalogRoutes & dispatcher', () => {
  it('enforces fail-closed auth, same-origin checks, and GET-only methods', async () => {
    const routes = []
    const dispatcher = createPromptCatalogDispatcher({
      official: { mount: true },
      siteBaseUrl: SITE,
      fetcher: async () => jsonResponse({
        version: 1,
        generatedAt: '2026-10-01T00:00:00Z',
        pageSize: 48,
        zones: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5', mediaType: 'image', count: 1, pages: 1 }],
      }),
    })

    // Missing connection -> fail-closed 503
    registerPromptCatalogRoutes({ register: (r) => { routes.push(r); return () => {} } }, dispatcher)
    assert.equal(routes[0].auth, 'required')
    const missingRes = makeRes()
    await routes[0].handler({ method: 'GET', url: '/omnimux/prompt-catalog/manifest', headers: {} }, missingRes)
    assert.equal(missingRes.statusCode, 503)

    // Unauthenticated connection -> 401
    const routesUnauth = []
    registerPromptCatalogRoutes(
      { register: (r) => { routesUnauth.push(r); return () => {} } },
      dispatcher,
      { getConnection: () => ({ requestRejection: () => 401 }) },
    )
    const unauthRes = makeRes()
    await routesUnauth[0].handler({ method: 'GET', url: '/omnimux/prompt-catalog/manifest', headers: {} }, unauthRes)
    assert.equal(unauthRes.statusCode, 401)

    // Cross-site and same-site requests rejected with 403
    const crossRes = makeRes()
    await routes[0].handler({
      method: 'GET',
      url: '/omnimux/prompt-catalog/manifest',
      headers: { 'sec-fetch-site': 'cross-site' },
    }, crossRes, { authenticated: true })
    assert.equal(crossRes.statusCode, 403)

    const sameSiteRes = makeRes()
    await routes[0].handler({
      method: 'GET',
      url: '/omnimux/prompt-catalog/manifest',
      headers: { 'sec-fetch-site': 'same-site' },
    }, sameSiteRes, { authenticated: true })
    assert.equal(sameSiteRes.statusCode, 403)

    // Valid local peer succeeds
    const routesAuthed = []
    registerPromptCatalogRoutes(
      { register: (r) => { routesAuthed.push(r); return () => {} } },
      dispatcher,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )
    const okRes = makeRes()
    await routesAuthed[0].handler({
      method: 'GET',
      url: '/omnimux/prompt-catalog/manifest',
      headers: { 'sec-fetch-site': 'same-origin' },
    }, okRes)
    assert.equal(okRes.statusCode, 200)
    assert.equal(JSON.parse(okRes.body).zones.length, 1)

    // Non-GET rejected with 405
    const postRes = await dispatcher.dispatch({ method: 'POST', url: '/omnimux/prompt-catalog/manifest' })
    assert.equal(postRes.status, 405)

    // Invalid zone id returns 400
    const badZone = await dispatcher.dispatch({ method: 'GET', url: '/omnimux/prompt-catalog/zones/..%2Fsecret/pages/1' })
    assert.equal(badZone.status, 400)
  })
})
