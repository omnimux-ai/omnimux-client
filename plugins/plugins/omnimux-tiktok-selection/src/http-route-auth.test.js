import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { registerSelectionRoutes } from './http-routes.js'

function mockRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(text = '') { this.body = String(text) },
  }
}

function mockPostReq(headers, url = '/omnimux/tiktok-selection/discovery/rank') {
  const req = Readable.from([Buffer.from('{}')])
  req.method = 'POST'
  req.url = url
  req.headers = headers
  req.socket = { encrypted: false }
  return req
}

describe('omnimux-tiktok-selection HTTP route Host session auth (issue #355)', () => {
  it('rejects unauthenticated requests with 401 and missing connection with 503', async () => {
    let route = null
    registerSelectionRoutes(
      { register(r) { route = r; return () => {} } },
      { getOverview: async () => ({ ok: true }) },
      undefined,
      { getConnection: () => ({ requestRejection: () => 401 }) },
    )
    assert.equal(route.auth, 'required')
    const res401 = mockRes()
    await route.handler({ method: 'GET', url: '/omnimux/tiktok-selection/overview', headers: {} }, res401)
    assert.equal(res401.status, 401)

    let routeMissing = null
    registerSelectionRoutes(
      { register(r) { routeMissing = r; return () => {} } },
      { getOverview: async () => ({ ok: true }) },
    )
    const res503 = mockRes()
    await routeMissing.handler({ method: 'GET', url: '/omnimux/tiktok-selection/overview', headers: {} }, res503)
    assert.equal(res503.status, 503)
  })

  it('rejects Sec-Fetch-Site: same-site (with and without Origin/Referer) -> 403 (issue #611)', async () => {
    let route = null
    let queryCalls = 0
    registerSelectionRoutes(
      { register(r) { route = r; return () => {} } },
      { queryRank: async () => { queryCalls += 1; return { items: [] } } },
      undefined,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )

    const resNoOrigin = mockRes()
    await route.handler(
      mockPostReq({ host: '127.0.0.1:43120', 'sec-fetch-site': 'same-site' }),
      resNoOrigin,
    )
    assert.equal(resNoOrigin.status, 403)

    const resWithOrigin = mockRes()
    await route.handler(
      mockPostReq({
        host: '127.0.0.1:43120',
        origin: 'http://127.0.0.1:5173',
        'sec-fetch-site': 'same-site',
      }),
      resWithOrigin,
    )
    assert.equal(resWithOrigin.status, 403)
    assert.equal(queryCalls, 0)
  })

  it('enforces exact Host/Origin/Referer port match and HTTP(S) local scheme on writes (issue #611)', async () => {
    let route = null
    registerSelectionRoutes(
      { register(r) { route = r; return () => {} } },
      { queryRank: async () => ({ items: ['ok'] }) },
      undefined,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )

    for (const headers of [
      { host: '127.0.0.1:43120', origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-origin' },
      { host: '127.0.0.1:43120', referer: 'http://127.0.0.1:5173/page', 'sec-fetch-site': 'same-origin' },
      { host: '127.0.0.1:43120', origin: 'file://127.0.0.1:43120' },
      { host: '127.0.0.1:43120', origin: 'http://127.0.0.1:43120 ' },
      { host: '127.0.0.1:43120', origin: 'http://127.0.0.1:43120/evil' },
      { host: '127.0.0.1:43120', origin: 'http://user:pass@127.0.0.1:43120' },
      { host: '127.0.0.1:43120', referer: 'http://user:pass@127.0.0.1:43120/page' },
      { host: '127.0.0.1:43120/evil', origin: 'http://127.0.0.1:43120' },
      { host: '127.0.0.1:43120\\evil', origin: 'http://127.0.0.1:43120' },
      { host: '127.0.0.1:', origin: 'http://127.0.0.1' },
    ]) {
      const denied = mockRes()
      await route.handler(mockPostReq(headers), denied)
      assert.equal(denied.status, 403)
    }

    const ok = mockRes()
    await route.handler(
      mockPostReq({
        host: '127.0.0.1:43120',
        origin: 'http://127.0.0.1:43120',
        referer: 'http://127.0.0.1:43120/dashboard',
        'sec-fetch-site': 'same-origin',
      }),
      ok,
    )
    assert.equal(ok.status, 200)
    assert.deepEqual(JSON.parse(ok.body), { items: ['ok'] })
  })
})
