import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { requestRejection as hubGuard } from './request-authorization.js'
import { registerTextCompleteRoutes } from '../text/http.js'
import { registerWorkbenchHttpRoutes } from '../workbench/http-routes.js'
import { registerAuthRoutes } from '../auth/http-routes.js'

const authorized = () => ({ requestRejection: () => undefined })
const headers = { host: 'localhost:8123', origin: 'http://localhost:8123', 'sec-fetch-site': 'same-origin' }

function request(method = 'POST', extra = {}, body = {}) {
  return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method,
    headers: { ...headers, ...extra },
    url: '/',
  })
}

function response() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, resHeaders) {
      this.status = status
      this.headers = resHeaders || {}
    },
    end(body = '') {
      this.body = body
      this.done?.()
    },
  }
}

function fixtures(getConnection, touched) {
  const routes = []
  const server = { register: (r) => { routes.push(r); return () => {} } }
  registerTextCompleteRoutes(server, {
    getConnection,
    textComplete: { execute: async () => { touched.push('text'); return 'hello' } },
  })
  registerWorkbenchHttpRoutes(server, {
    getConnection,
    mailbox: {
      updateViewport: () => { touched.push('viewport'); return { ok: true } },
      handleRpcAck: () => { touched.push('ack'); return { ok: true } },
    },
  })
  registerAuthRoutes(server, {
    dispatch: async () => { touched.push('auth'); return { status: 200, body: { ok: true } } },
  }, { getConnection })
  return routes
}

describe('hub requestAuthorization & protected HTTP boundaries', () => {
  it('hub rejects hostile origins and requires authorization', () => {
    for (const extra of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: 'http://localhost:8124' },
      { origin: 'http://127.0.0.1:8123' },
      { origin: 'http://localhost:8123/path' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ]) {
      assert.equal(hubGuard(request('POST', extra), authorized), 403)
    }
    assert.equal(hubGuard(request(), authorized), undefined)
    assert.equal(hubGuard({ method: 'POST', headers: {} }, authorized), undefined)
    assert.equal(hubGuard(request(), undefined), 503)
    assert.equal(hubGuard(request(), () => ({ requestRejection: () => 401 })), 401)
    assert.equal(hubGuard(request(), () => { throw Error('unavailable') }), 503)
    assert.equal(hubGuard(request('POST', { origin: 'http://localhost:80', host: 'localhost' }), authorized), undefined)
    assert.equal(hubGuard(request(), undefined, { id: 'admitted-peer' }), undefined)
  })

  it('every protected hub route denies hostile browser traffic before side effects including prefixes and preflight', async () => {
    const touched = []
    for (const route of fixtures(authorized, touched)) {
      if (route.path.endsWith('/status') || route.path.endsWith('/capabilities')) continue
      for (const method of ['POST', 'OPTIONS']) {
        const req = request(
          method,
          { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
          { prompt: 'spend' },
        )
        req.url = `${route.path}/suffix`
        const res = response()
        await route.handler(req, res)
        assert.ok([403, 405].includes(res.status), `${route.path} ${method}: ${res.status}`)
        assert.equal(res.headers['Access-Control-Allow-Origin'], undefined)
      }
    }
    assert.deepEqual(touched, [])
  })

  it('authorized same-origin hub routes preserve successful dispatch; missing authorization never dispatches', async () => {
    for (const getConnection of [authorized, undefined, () => ({ requestRejection: () => 401 })]) {
      const touched = []
      for (const route of fixtures(getConnection, touched)) {
        if (route.path.endsWith('/status') || route.path.endsWith('/capabilities')) continue
        const req = request('POST', {}, { prompt: 'hello' })
        req.url = route.path
        const res = response()
        await route.handler(req, res)
        assert.equal(res.status, getConnection === authorized ? 200 : getConnection ? 401 : 503, route.path)
      }
      assert.equal(touched.length > 0, getConnection === authorized)
    }
  })

  it('unauthorized text requests cannot reach the credential fallback', async () => {
    let attempts = 0
    let handler
    registerTextCompleteRoutes(
      { register: (route) => { handler = route.handler; return () => {} } },
      {
        getConnection: authorized,
        credentials: { get: () => { attempts++; throw Error('no model access') } },
      },
    )
    const res = response()
    await handler(request('POST', { origin: 'null' }, { userMessage: 'spend', systemPrompt: 'alternate alias' }), res)
    assert.equal(res.status, 403)
    assert.equal(attempts, 0)
  })
})
