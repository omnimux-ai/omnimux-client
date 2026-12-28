import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { registerCatalogRoutes } from './http.js'

function createFakeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    writeHead(status, headers = {}) {
      this.status = status
      for (const [key, value] of Object.entries(headers)) {
        this.headers[key.toLowerCase()] = value
      }
    },
    end(payload = '') {
      this.body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload))
    },
  }
}

describe('GET /omnimux/model-catalog ETag and pre-serialized Buffer', () => {
  it('serves ETag, returns 304 on matching If-None-Match, and invalidates on update', async () => {
    let version = 1
    let current = {
      body: { version, models: [{ id: 'm1' }] },
      buf: Buffer.from(JSON.stringify({ version, models: [{ id: 'm1' }] }), 'utf8'),
      etag: '"etag-v1"',
    }
    const routes = new Map()
    registerCatalogRoutes({
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }, {
      listResponse: () => current,
      list: () => current.body,
      diagnostics: () => ({ source: 'test' }),
      isAccountScoped: () => false,
      getConnection: () => ({ requestRejection: () => undefined }),
    })

    const handler = routes.get('/omnimux/model-catalog')
    const res1 = createFakeRes()
    await handler({ method: 'GET', url: '/omnimux/model-catalog', headers: {} }, res1)
    assert.equal(res1.status, 200)
    assert.equal(res1.headers.etag, '"etag-v1"')
    assert.equal(res1.headers['cache-control'], 'no-cache')
    assert.deepEqual(JSON.parse(res1.body.toString('utf8')), current.body)

    const res304 = createFakeRes()
    await handler({ method: 'GET', url: '/omnimux/model-catalog', headers: { 'if-none-match': '"etag-v1"' } }, res304)
    assert.equal(res304.status, 304)
    assert.equal(res304.headers.etag, '"etag-v1"')
    assert.equal(res304.body.byteLength, 0)

    version = 2
    current = {
      body: { version, models: [{ id: 'm2' }] },
      buf: Buffer.from(JSON.stringify({ version, models: [{ id: 'm2' }] }), 'utf8'),
      etag: '"etag-v2"',
    }
    const res2 = createFakeRes()
    await handler({ method: 'GET', url: '/omnimux/model-catalog', headers: { 'if-none-match': '"etag-v1"' } }, res2)
    assert.equal(res2.status, 200)
    assert.equal(res2.headers.etag, '"etag-v2"')
    assert.deepEqual(JSON.parse(res2.body.toString('utf8')), current.body)

    const diagRes = createFakeRes()
    await handler({ method: 'GET', url: '/omnimux/model-catalog?view=diagnostics', headers: { 'if-none-match': '"etag-v2"' } }, diagRes)
    assert.equal(diagRes.status, 200)
    assert.deepEqual(JSON.parse(diagRes.body.toString('utf8')), { source: 'test' })
  })
})
