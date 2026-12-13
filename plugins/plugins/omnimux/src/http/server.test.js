import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { OmnimuxError, unwrapAdapterError } from '../errors/omnimux-error.js'
import {
  OmnimuxError as CompatOmnimuxError,
  unwrapAdapterError as compatUnwrapAdapterError,
} from '../media/errors.js'
import {
  AVATAR_SECRET_PATTERN,
  isLocalRequest,
  readHeader,
  readJsonBody,
  SECRET_PATTERN,
  sendJson,
} from './server.js'

function mockResponse() {
  const captured = { status: 0, headers: {}, body: '', destroyed: false, writableEnded: false, calls: 0 }
  return {
    captured,
    res: {
      get destroyed() { return captured.destroyed },
      get writableEnded() { return captured.writableEnded },
      writeHead(status, headers) {
        captured.status = status
        captured.headers = headers ?? {}
      },
      end(chunk) {
        captured.calls += 1
        captured.writableEnded = true
        captured.body = chunk === undefined ? '' : String(chunk)
      },
    },
  }
}

describe('hub host HTTP and error foundation', () => {
  it('reads single headers case-insensitively and normalizes array values', () => {
    assert.equal(readHeader({ headers: { Origin: 'http://127.0.0.1:8787' } }, 'Origin'), 'http://127.0.0.1:8787')
    assert.equal(readHeader({ headers: { origin: 'http://127.0.0.1:8787' } }, 'Origin'), 'http://127.0.0.1:8787')
    assert.equal(readHeader({ headers: { 'x-tag': ['first', 'second'] } }, 'X-Tag'), 'first')
    assert.equal(readHeader(undefined, 'Origin'), undefined)
  })

  it('sends JSON with CORS headers, skipIfEnded handling, and secret redaction guards', () => {
    const { res, captured } = mockResponse()
    const sent = sendJson(res, 200, { ok: true }, 'http://127.0.0.1:8787')
    assert.equal(sent, true)
    assert.equal(captured.status, 200)
    assert.equal(captured.headers['Access-Control-Allow-Origin'], 'http://127.0.0.1:8787')
    assert.equal(captured.headers['Access-Control-Allow-Private-Network'], 'true')
    assert.deepEqual(JSON.parse(captured.body), { ok: true })

    // Already-ended stream skips when skipIfEnded is enabled
    assert.equal(sendJson(res, 200, { ok: false }, { skipIfEnded: true }), false)
    assert.equal(captured.calls, 1)

    // Default SECRET_PATTERN blocks serialized API secret leaks
    const blocked = mockResponse()
    const secretSample = { token: `${'sk'}-${'abcdefghij1234'}` }
    assert.equal(SECRET_PATTERN.test(JSON.stringify(secretSample)), true)
    sendJson(blocked.res, 200, secretSample)
    assert.equal(blocked.captured.status, 500)
    assert.doesNotMatch(blocked.captured.body, /abcdefghij1234/)

    // Avatar guard permits base64 data containing "sk-" while blocking "access_token"
    const avatarOk = mockResponse()
    const avatarData = { avatar: `data:image/png;base64,xx${'sk'}-abcdefghij1234` }
    sendJson(avatarOk.res, 200, avatarData, {
      secretGuard: (text) => AVATAR_SECRET_PATTERN.test(text),
    })
    assert.equal(avatarOk.captured.status, 200)
    const avatarBlocked = mockResponse()
    sendJson(avatarBlocked.res, 200, { access_token: 'leaked' }, {
      secretGuard: (text) => AVATAR_SECRET_PATTERN.test(text),
    })
    assert.equal(avatarBlocked.captured.status, 500)
  })

  it('reads bounded JSON request bodies and enforces size limits', async () => {
    assert.deepEqual(await readJsonBody(Readable.from([''])), {})
    assert.deepEqual(await readJsonBody(Readable.from(['{"hello":"world"}'])), { hello: 'world' })
    assert.equal(await readJsonBody(Readable.from(['{not-json'])), null)
    await assert.rejects(
      readJsonBody(Readable.from([Buffer.alloc(128, 'a')]), 32),
      { code: 'request_too_large' },
    )
  })

  it('evaluates local request safety without throwing', () => {
    assert.equal(isLocalRequest({ headers: { origin: 'http://127.0.0.1:8787' } }), true)
    assert.equal(isLocalRequest({ headers: { origin: 'https://evil.example' } }), false)
    assert.equal(isLocalRequest({ headers: { 'sec-fetch-site': 'cross-site' } }), false)
  })

  it('keeps media/errors.js re-exports identical to errors/omnimux-error.js', () => {
    assert.equal(CompatOmnimuxError, OmnimuxError)
    assert.equal(compatUnwrapAdapterError, unwrapAdapterError)
  })
})
