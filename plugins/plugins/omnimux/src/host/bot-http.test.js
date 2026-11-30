import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { registerBotRoutes } from './bot-http.js'

const HOST = '127.0.0.1:23567'
const ORIGIN = `http://${HOST}`
const OWNER = { principal: { kind: 'owner' } }

function setup() {
  let route
  let unavailable = false
  const requests = []
  const snapshot = { bots: [], ownedSessionIds: [], blockedSessionIds: [] }
  registerBotRoutes({ register(value) { route = value; return () => {} } }, {
    snapshot() {
      if (unavailable) throw Object.assign(new Error('Storage needs recovery'), { code: 'unavailable' })
      return snapshot
    },
    run(input) {
      requests.push(input)
      if (input.action === 'send') throw Object.assign(new Error('Old Session'), { code: 'stale' })
      return { sessionId: 'session-new' }
    },
  })
  async function request({ method = 'GET', headers, chunks = [], peer = OWNER, missingPeer = false } = {}) {
    const req = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), {
      method, headers: { host: HOST, ...headers }, socket: { encrypted: false },
    })
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, fields) { this.status = status; this.headers = fields },
      end(body) { this.writableEnded = true; this.body = JSON.parse(body) },
    })
    await route.handler(req, res, missingPeer ? undefined : peer)
    return res
  }
  return { route, request, requests, snapshot, closeStorage: () => { unavailable = true } }
}

test('Bot reads require an admitted owner and preserve storage failures', async () => {
  const qa = setup()
  assert.equal(qa.route.auth, 'required')
  assert.equal((await qa.request({ missingPeer: true })).status, 503)
  assert.equal((await qa.request({ peer: { principal: { kind: 'view' } } })).status, 403)
  const valid = await qa.request()
  assert.equal(valid.status, 200)
  assert.equal(valid.headers['cache-control'], 'no-store')
  assert.deepEqual(valid.body, { ok: true, snapshot: qa.snapshot })
  qa.closeStorage()
  const failure = await qa.request()
  assert.equal(failure.status, 503)
  assert.deepEqual(failure.body, { ok: false, code: 'unavailable' })
})

test('Bot mutations reject cross origins and enforce byte caps before calling the runtime', async () => {
  const qa = setup()
  const post = (headers, ...chunks) => qa.request({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, chunks })
  assert.equal((await post({}, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN, 'sec-fetch-site': 'same-site' }, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN + '/path' }, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN, 'content-type': 'text/plain' }, '{}')).status, 415)
  assert.equal((await post({ origin: ORIGIN }, '{')).status, 400)
  const oversized = JSON.stringify({ text: '晴'.repeat(12_000) })
  assert.equal((await post({ origin: ORIGIN, 'content-length': String(Buffer.byteLength(oversized)) }, oversized)).status, 413)
  assert.equal((await post({ origin: ORIGIN }, oversized.slice(0, 8_000), oversized.slice(8_000))).status, 413)
  assert.deepEqual(qa.requests, [])
  const valid = { action: 'createBot', name: 'Test', workspaceId: 'w1', requestId: 'request-1' }
  assert.equal((await post({ origin: ORIGIN }, JSON.stringify(valid))).status, 200)
  assert.deepEqual(qa.requests, [valid])
  const failure = await post({ origin: ORIGIN }, JSON.stringify({ action: 'send' }))
  assert.equal(failure.status, 409)
  assert.deepEqual(failure.body, { ok: false, code: 'stale' })
})
