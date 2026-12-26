import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { ROUTE_PREFIX } from './constants.js'
import { registerSocialRoutes } from './http-routes.js'

function mockRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(text = '') { this.body = String(text) },
  }
}

describe('omnimux-social HTTP route Host session auth', () => {
  it('rejects unauthenticated requests (401/403), fail-closes missing connection (503), and allows verified peer', async () => {
    let route401 = null
    registerSocialRoutes(
      { register(r) { route401 = r; return () => {} } },
      { getOverview: async () => ({ ok: true }) },
      undefined,
      { getConnection: () => ({ requestRejection: () => 401 }) },
    )
    assert.equal(route401.auth, 'required')
    const res401 = mockRes()
    await route401.handler({ method: 'GET', url: `${ROUTE_PREFIX}/overview`, headers: {} }, res401)
    assert.equal(res401.status, 401)

    let route403 = null
    registerSocialRoutes(
      { register(r) { route403 = r; return () => {} } },
      { getOverview: async () => ({ ok: true }) },
      undefined,
      { getConnection: () => ({ requestRejection: () => 403 }) },
    )
    const res403 = mockRes()
    await route403.handler({ method: 'GET', url: `${ROUTE_PREFIX}/overview`, headers: {} }, res403)
    assert.equal(res403.status, 403)

    let routeMissing = null
    registerSocialRoutes(
      { register(r) { routeMissing = r; return () => {} } },
      { getOverview: async () => ({ ok: true }) },
    )
    const res503 = mockRes()
    await routeMissing.handler({ method: 'GET', url: `${ROUTE_PREFIX}/overview`, headers: {} }, res503)
    assert.equal(res503.status, 503)

    const resPeer = mockRes()
    await routeMissing.handler({ method: 'GET', url: `${ROUTE_PREFIX}/overview`, headers: {} }, resPeer, { principal: { kind: 'owner' } })
    assert.equal(resPeer.status, 200)

    // Stage 2 publish & risk routes enforce Host session auth as well
    const pub401 = mockRes()
    await route401.handler({ method: 'POST', url: `${ROUTE_PREFIX}/risk/override`, headers: {} }, pub401)
    assert.equal(pub401.status, 401)

    // New smart proxy parse route enforces auth, fails closed when connection missing, and blocks cross-site writes
    const parse401 = mockRes()
    await route401.handler({ method: 'POST', url: `${ROUTE_PREFIX}/proxies/parse`, headers: {} }, parse401)
    assert.equal(parse401.status, 401)

    const parse503 = mockRes()
    await routeMissing.handler({ method: 'POST', url: `${ROUTE_PREFIX}/proxies/parse`, headers: {} }, parse503)
    assert.equal(parse503.status, 503)

    const parseCrossSite = mockRes()
    const crossSiteReq = Object.assign(
      Readable.from([Buffer.from(JSON.stringify({ text: '203.0.113.1:8080' }))]),
      {
        method: 'POST',
        url: `${ROUTE_PREFIX}/proxies/parse`,
        headers: { 'sec-fetch-site': 'cross-site' },
      },
    )
    await routeMissing.handler(crossSiteReq, parseCrossSite, { principal: { kind: 'owner' } })
    assert.equal(parseCrossSite.status, 403)

    // Authenticated same-origin request returns 200 with redacted preview
    let routeParseOk = null
    registerSocialRoutes(
      { register(r) { routeParseOk = r; return () => {} } },
      {
        manageRuntime: async () => ({
          ok: true,
          items: [{ host: '203.0.113.1', port: 8080, preview: 'http://u:***@203.0.113.1:8080' }],
          errors: [],
          duplicates: [],
          summary: { total: 1, valid: 1, invalid: 0, duplicateInBatch: 0, duplicateExisting: 0 },
        }),
      },
    )
    const parseOk = mockRes()
    const okReq = Object.assign(
      Readable.from([Buffer.from(JSON.stringify({ text: 'http://u:SecretPass@203.0.113.1:8080' }))]),
      {
        method: 'POST',
        url: `${ROUTE_PREFIX}/proxies/parse`,
        headers: { 'sec-fetch-site': 'same-origin' },
      },
    )
    await routeParseOk.handler(okReq, parseOk, { principal: { kind: 'owner' } })
    assert.equal(parseOk.status, 200)
    assert.equal(parseOk.body.includes('SecretPass'), false)
  })
})
