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

    // PR 2 routes: auth (401), fail-closed (503), cross-site block (403), and authenticated 200
    const pr2Routes = [
      { method: 'GET', path: `${ROUTE_PREFIX}/publish/evidence/ev_demo_abcdef123456.jpg` },
      { method: 'POST', path: `${ROUTE_PREFIX}/publish/schedule`, body: { confirm: true } },
      { method: 'POST', path: `${ROUTE_PREFIX}/publish/emergency-pause`, body: { confirm: true } },
      { method: 'POST', path: `${ROUTE_PREFIX}/publish/resume-paused`, body: {} },
      { method: 'POST', path: `${ROUTE_PREFIX}/publish/records/pub_1/open-manager`, body: {} },
      { method: 'GET', path: `${ROUTE_PREFIX}/notifications/config` },
      { method: 'POST', path: `${ROUTE_PREFIX}/notifications/config`, body: { desktopEnabled: true } },
      { method: 'POST', path: `${ROUTE_PREFIX}/notifications/test`, body: {} },
    ]
    for (const r of pr2Routes) {
      const r401 = mockRes()
      await route401.handler({ method: r.method, url: r.path, headers: {} }, r401)
      assert.equal(r401.status, 401, `expected 401 on ${r.method} ${r.path}`)

      const r503 = mockRes()
      await routeMissing.handler({ method: r.method, url: r.path, headers: {} }, r503)
      assert.equal(r503.status, 503, `expected 503 on ${r.method} ${r.path}`)

      if (r.method === 'POST') {
        const r403 = mockRes()
        const csReq = Object.assign(
          Readable.from([Buffer.from(JSON.stringify(r.body || {}))]),
          { method: 'POST', url: r.path, headers: { 'sec-fetch-site': 'cross-site' } },
        )
        await routeMissing.handler(csReq, r403, { principal: { kind: 'owner' } })
        assert.equal(r403.status, 403, `expected 403 on ${r.method} ${r.path}`)
      }
    }

    let routeNotifOk = null
    registerSocialRoutes(
      { register(r) { routeNotifOk = r; return () => {} } },
      {
        getNotificationConfig: async () => ({ ok: true, desktopEnabled: true, notifyOnSuccess: false, hasWebhookUrl: false, hasWebhookSecret: false, recentReceipts: [] }),
        saveNotificationConfig: async () => ({ ok: true, desktopEnabled: true, notifyOnSuccess: true, hasWebhookUrl: false, hasWebhookSecret: false, recentReceipts: [] }),
        sendTestNotification: async () => ({ ok: true, results: { desktop: { ok: false, skipped: true } } }),
        managePublish: async () => ({ ok: true, record: { id: 'pub_1', status: 'scheduled' } }),
      },
    )
    const notifGet = mockRes()
    await routeNotifOk.handler({ method: 'GET', url: `${ROUTE_PREFIX}/notifications/config`, headers: {} }, notifGet, { principal: { kind: 'owner' } })
    assert.equal(notifGet.status, 200)

    const schedPost = mockRes()
    const schedReq = Object.assign(
      Readable.from([Buffer.from(JSON.stringify({ confirm: true }))]),
      { method: 'POST', url: `${ROUTE_PREFIX}/publish/schedule`, headers: { 'sec-fetch-site': 'same-origin' } },
    )
    await routeNotifOk.handler(schedReq, schedPost, { principal: { kind: 'owner' } })
    assert.equal(schedPost.status, 200)
  })
})
