import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { requestRejection as clipGuard } from './request-authorization.js'
import { registerClipRoutes } from './routes.js'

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

function clipRoutes(getConnection, touched) {
  const routes = []
  const server = { register: (r) => { routes.push(r); return () => {} } }
  registerClipRoutes(
    server,
    { dispatch: async () => { touched.push('clip'); return { status: 200, body: { ok: true } } } },
    { getConnection },
  )
  return routes
}

describe('omnimux-clip requestAuthorization & HTTP boundaries', () => {
  it('clip rejects hostile origins and requires authorization', () => {
    for (const extra of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: 'http://localhost:8124' },
      { origin: 'http://127.0.0.1:8123' },
      { origin: 'http://localhost:8123/path' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
    ]) {
      assert.equal(clipGuard(request('POST', extra), authorized), 403)
    }
    assert.equal(clipGuard(request(), authorized), undefined)
    assert.equal(clipGuard({ method: 'POST', headers: {} }, authorized), undefined)
    assert.equal(clipGuard(request(), undefined), 503)
    assert.equal(clipGuard(request(), () => ({ requestRejection: () => 401 })), 401)
    assert.equal(clipGuard(request(), () => { throw Error('unavailable') }), 503)
    assert.equal(clipGuard(request('POST', { origin: 'http://localhost:80', host: 'localhost' }), authorized), undefined)
    assert.equal(clipGuard(request(), undefined, { id: 'admitted-peer' }), undefined)
  })

  it('clip route denies hostile browser traffic before side effects including prefixes and preflight', async () => {
    const touched = []
    for (const route of clipRoutes(authorized, touched)) {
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

  it('authorized same-origin clip routes preserve successful dispatch; missing authorization never dispatches', async () => {
    for (const getConnection of [authorized, undefined, () => ({ requestRejection: () => 401 })]) {
      const touched = []
      for (const route of clipRoutes(getConnection, touched)) {
        const req = request('POST', {}, { prompt: 'hello' })
        req.url = route.path
        const res = response()
        await route.handler(req, res)
        assert.equal(res.status, getConnection === authorized ? 200 : getConnection ? 401 : 503, route.path)
      }
      assert.equal(touched.length > 0, getConnection === authorized)
    }
  })

  it('clip GET enumeration is protected and legitimate reads remain available', async () => {
    for (const getConnection of [authorized, undefined]) {
      const touched = []
      const route = clipRoutes(getConnection, touched).find((r) => r.path === '/omnimux-clip/api')
      const res = response()
      await route.handler(request('GET'), res)
      assert.equal(res.status, getConnection ? 200 : 503)
    }
  })
})
