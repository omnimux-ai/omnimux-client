import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { rejectDisallowedMethod, requireLocalWrite } from './server.js'

function mockResponse() {
  const state = { status: null, headers: null, body: null }
  return {
    state,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers
    },
    end(payload) {
      state.body = payload ? JSON.parse(String(payload)) : null
    },
  }
}

describe('http/server shared guards (#875)', () => {
  it('requireLocalWrite allows local loopback requests and rejects cross-origin writes with 403', () => {
    const okRes = mockResponse()
    const allowed = requireLocalWrite({
      headers: {
        host: '127.0.0.1:43120',
        origin: 'http://127.0.0.1:43120',
      },
    }, okRes)
    assert.equal(allowed, true)
    assert.equal(okRes.state.status, null)

    const badRes = mockResponse()
    const rejected = requireLocalWrite({
      headers: {
        host: '127.0.0.1:43120',
        origin: 'https://evil.example',
      },
    }, badRes)
    assert.equal(rejected, false)
    assert.equal(badRes.state.status, 403)
    assert.deepEqual(badRes.state.body, { error: 'not-local' })
  })

  it('rejectDisallowedMethod handles OPTIONS preflight, method mismatches, and allowed methods', () => {
    const preflightRes = mockResponse()
    assert.equal(rejectDisallowedMethod({ method: 'OPTIONS' }, preflightRes, 'POST'), true)
    assert.equal(preflightRes.state.status, 204)
    assert.deepEqual(preflightRes.state.body, {})

    const wrongRes = mockResponse()
    assert.equal(rejectDisallowedMethod({ method: 'GET' }, wrongRes, 'POST', { status: 405, error: 'method-not-allowed' }), true)
    assert.equal(wrongRes.state.status, 405)
    assert.deepEqual(wrongRes.state.body, { error: 'method-not-allowed' })

    const okRes = mockResponse()
    assert.equal(rejectDisallowedMethod({ method: 'post' }, okRes, ['GET', 'POST']), false)
    assert.equal(okRes.state.status, null)
  })
})
