import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { registerProductsRoutes } from './http-routes.js'

const LIMIT = 4 * 1024 * 1024
const PATH = '/omnimux/products'
const SAMPLE = { name: '旅行壶', kind: 'physical' }

async function mount(t) {
  let mounted
  const received = []
  registerProductsRoutes(
    { register(route) { mounted = route; return () => {} } },
    { async dispatch({ body }) {
      received.push(body)
      return body === null
        ? { status: 400, body: { error: 'invalid-json' } }
        : { status: 200, body: { ok: true } }
    } },
    { getConnection: () => ({ requestRejection: () => undefined }) },
  )
  const server = createServer((req, res) => { void mounted.handler(req, res) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return { port: server.address().port, received }
}

function submit(port, headers, write) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1',
      port,
      path: PATH,
      method: 'POST',
      headers: { connection: 'keep-alive', 'content-type': 'application/json', ...headers },
    }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.once('error', reject)
      res.once('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body })
        req.destroy()
      })
    })
    req.once('error', reject)
    req.setTimeout(3000, () => req.destroy(new Error('request did not receive a response')))
    write(req)
  })
}

test('products route returns 413 before an over-limit upload ends', async (t) => {
  const { port, received } = await mount(t)
  const declared = await submit(port, { 'content-length': LIMIT + 1 }, (req) => req.flushHeaders())
  const streamed = await submit(port, { 'transfer-encoding': 'chunked' }, (req) => {
    const body = Buffer.from(JSON.stringify(SAMPLE))
    req.write(body)
    // One byte over the limit, even though the decoded character count is below it.
    req.write(Buffer.alloc(LIMIT - body.length + 1, 0x20))
  })
  for (const response of [declared, streamed]) {
    assert.equal(response.status, 413)
    assert.equal(response.headers.connection, 'close')
    assert.equal(JSON.parse(response.body).error, 'payload-too-large')
  }
  assert.deepEqual(received, [])
})

test('products route accepts bounded JSON and retains empty and malformed body handling', async (t) => {
  const { port, received } = await mount(t)
  const body = Buffer.from(JSON.stringify(SAMPLE))
  const boundary = await submit(port, { 'content-length': LIMIT }, (req) => {
    // Separate a multibyte character at the write boundary, then pad with legal JSON whitespace.
    const split = body.indexOf(Buffer.from('壶')) + 1
    req.write(body.subarray(0, split))
    req.write(body.subarray(split))
    req.end(Buffer.alloc(LIMIT - body.length, 0x20))
  })
  assert.equal(boundary.status, 200)
  const empty = await submit(port, { 'content-length': 0 }, (req) => req.end())
  assert.equal(empty.status, 200)
  const malformed = await submit(port, { 'content-length': 1 }, (req) => req.end('{'))
  assert.equal(malformed.status, 400)
  assert.equal(JSON.parse(malformed.body).error, 'invalid-json')
  assert.deepEqual(received, [SAMPLE, {}, null])
})
