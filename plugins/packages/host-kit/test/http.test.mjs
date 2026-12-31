import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import {
  HttpBodyError,
  buildPreviewEtag,
  hostRequestRejection,
  isPreviewNotModified,
  parseByteRange,
  readJsonBody,
  readRawBody,
  requestRejection,
  sendJson,
} from '../src/http.js'

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers || {}
    },
    end(body = '') {
      this.body = body
    },
  }
}

describe('@omnimux/host-kit http', () => {
  it('enforces peer admission and legacy connection.requestRejection fail-closed', () => {
    assert.equal(hostRequestRejection({ headers: {} }, undefined, { id: 'p' }), undefined)
    assert.equal(hostRequestRejection({ headers: {} }, undefined, null), 503)
    assert.equal(hostRequestRejection({ headers: {} }, () => ({ requestRejection: () => 401 })), 401)
    assert.equal(hostRequestRejection({ headers: {} }, () => ({ requestRejection: () => ({ status: 401 }) })), 401)
    assert.equal(hostRequestRejection({ headers: {} }, () => ({ requestRejection: () => 999 })), 403)
    let caught = false
    assert.equal(
      hostRequestRejection(
        { headers: {} },
        () => { throw new Error('boom') },
        undefined,
        { onError: () => { caught = true } },
      ),
      503,
    )
    assert.equal(caught, true)
  })

  it('checks browser origins, referers, and sec-fetch-site in requestRejection', () => {
    const ok = () => ({ requestRejection: () => undefined })
    const valid = { method: 'POST', headers: { host: 'localhost:8123', origin: 'http://localhost:8123', 'sec-fetch-site': 'same-origin' } }
    assert.equal(requestRejection(valid, ok), undefined)
    assert.equal(requestRejection({ method: 'POST', headers: {} }, ok), undefined)
    assert.equal(requestRejection({ method: 'POST', headers: { ...valid.headers, origin: 'https://evil.example' } }, ok), 403)
    assert.equal(requestRejection({ method: 'POST', headers: { ...valid.headers, origin: 'http://localhost:8123/sub' } }, ok), 403)
    assert.equal(requestRejection({ method: 'POST', headers: { host: '   ', origin: 'http://localhost:8123' } }, ok), 403)
    assert.equal(requestRejection({ method: 'POST', headers: { origin: 'http://localhost:8123' } }, ok), 403)
    assert.equal(requestRejection({ method: 'POST', headers: { host: 'localhost:8123', 'sec-fetch-site': 'cross-site' } }, ok), 403)
    assert.equal(requestRejection({ method: 'post', headers: { host: 'localhost:8123', 'sec-fetch-site': 'same-origin' } }, ok), 403)
    assert.equal(requestRejection({ method: 'get', headers: { host: 'localhost:8123', 'sec-fetch-site': 'same-origin' } }, ok), undefined)
  })

  it('parses byte ranges in lenient and strict modes', () => {
    assert.deepEqual(parseByteRange('bytes=0-4', 10), { start: 0, end: 4 })
    assert.deepEqual(parseByteRange('bytes=5-', 10), { start: 5, end: 9 })
    assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 })
    assert.equal(parseByteRange('bytes=0-1,2-3', 10), null)
    assert.deepEqual(parseByteRange('bytes=0-1,2-3', 10, { strict: true }), { invalid: true })
    assert.equal(parseByteRange('items=0-4', 10), null)
    assert.deepEqual(parseByteRange('items=0-4', 10, { strict: true }), { invalid: true })
    assert.deepEqual(parseByteRange('bytes=10-12', 10), { invalid: true })
  })

  it('builds preview ETags and evaluates If-None-Match conditional requests', () => {
    assert.equal(buildPreviewEtag({ etag: ' "custom" ', size: 10, mtimeMs: 20 }), '"custom"')
    const generated = buildPreviewEtag({ size: 4096, mtimeMs: 1700000000000 })
    assert.match(generated || '', /^W\/"[0-9a-z]+-[0-9a-z]+"$/)
    assert.equal(buildPreviewEtag({ size: 4096 }), null)

    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': generated } }, generated), true)
    assert.equal(isPreviewNotModified({ method: 'HEAD', headers: { 'if-none-match': '"other", ' + generated } }, generated), true)
    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': generated.slice(2) } }, generated), true)
    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': '*' } }, generated), true)
    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': '"mismatch"' } }, generated), false)
    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': generated, range: 'bytes=0-10' } }, generated), false)
    assert.equal(isPreviewNotModified({ method: 'POST', headers: { 'if-none-match': generated } }, generated), false)
    assert.equal(isPreviewNotModified({ method: 'GET', headers: { 'if-none-match': '*' } }, null), false)
  })

  it('sends JSON with optional secret guard, contentLength, and 204 empty body', () => {
    const res1 = mockRes()
    assert.equal(sendJson(res1, 200, { ok: true }, { contentLength: true }), true)
    assert.equal(res1.status, 200)
    assert.equal(res1.headers['Content-Length'], Buffer.byteLength('{"ok":true}'))

    const res2 = mockRes()
    let blocked = false
    assert.equal(
      sendJson(res2, 200, { token: 'sk-secret' }, {
        secretGuard: (text) => text.includes('sk-secret'),
        secretErrorBody: { error: 'blocked' },
        onSecretBlocked: () => { blocked = true },
      }),
      false,
    )
    assert.equal(blocked, true)
    assert.equal(res2.status, 500)
    assert.equal(res2.body, '{"error":"blocked"}')

    const res3 = mockRes()
    assert.equal(sendJson(res3, 204, { ignored: true }, { omitBodyOn204: true, contentLength: true }), true)
    assert.equal(res3.status, 204)
    assert.equal(res3.body, '')
    assert.equal(res3.headers['Content-Length'], 0)
  })

  it('reads bounded raw and JSON bodies with overflow and invalid JSON handling', async () => {
    const stream = (text, extra = {}) => Object.assign(Readable.from([Buffer.from(text)]), extra)

    assert.deepEqual(await readJsonBody(stream('')), {})
    assert.deepEqual(await readJsonBody(stream('{"a":1}')), { a: 1 })
    assert.equal(await readJsonBody(stream('{bad')), null)
    await assert.rejects(
      () => readJsonBody(stream('{bad'), { onInvalidJson: 'throw' }),
      (err) => err instanceof HttpBodyError && err.code === 'invalid-json',
    )

    const oversized = stream('123456', { headers: { 'content-length': '6' } })
    await assert.rejects(
      () => readRawBody(oversized, { maxBytes: 4, checkContentLength: true }),
      (err) => err instanceof HttpBodyError && err.code === 'payload-too-large',
    )

    let ended = false
    const drained = Readable.from([Buffer.from('123'), Buffer.from('456')])
    drained.on('end', () => { ended = true })
    await assert.rejects(
      () => readRawBody(drained, { maxBytes: 4, drainOnOverflow: true }),
      (err) => err instanceof HttpBodyError && err.code === 'payload-too-large',
    )
    assert.equal(ended, true)
  })
})
