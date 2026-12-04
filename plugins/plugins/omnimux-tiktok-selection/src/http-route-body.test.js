import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { parseSnapshotPayload } from './datasource.js'
import { registerSelectionRoutes, ROUTE_PREFIX } from './http-routes.js'

const LIMIT = 4 * 1024 * 1024
const IMPORT_LIMIT = 16 * 1024 * 1024
const PATH = `${ROUTE_PREFIX}/discovery/search`
const IMPORT_PATH = `${ROUTE_PREFIX}/discovery/./import?source=export`
const SAMPLE = { keyword: '旅行壶' }

async function mount(t, rejection) {
  let mounted
  const received = []
  const snapshots = []
  registerSelectionRoutes(
    { register(route) { mounted = route; return () => {} } },
    {
      async searchProducts(body) {
        received.push(body)
        return { items: [] }
      },
      async importSnapshot(body) {
        const parsed = parseSnapshotPayload(body)
        const snapshot = { name: body.name, region: body.region, itemCount: parsed.items.length }
        snapshots.push(snapshot)
        return { snapshot }
      },
    },
    undefined,
    { getConnection: () => ({ requestRejection: () => rejection }) },
  )
  const server = createServer((req, res) => { void mounted.handler(req, res) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return { port: server.address().port, received, snapshots }
}

function submit(port, headers, write, { path = PATH, method = 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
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

test('TikTok selection route returns 413 before an over-limit upload ends', async (t) => {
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

test('TikTok selection route accepts bounded JSON and retains empty and malformed body handling', async (t) => {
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
  assert.deepEqual(received, [SAMPLE, {}])
})

test('snapshot import accepts the JSON-wrapped export above the standard request limit', async (t) => {
  const { port, snapshots } = await mount(t)
  const rows = Array.from({ length: 7000 }, (_, index) => {
    const productId = String(1700030000000000 + index)
    return {
      productId,
      title: 'Insulated Stainless Steel Travel Mug with Spill-Resistant Lid',
      shopId: '1700030000018000',
      shopName: 'Everyday Travel Supply',
      category: 'Sports and Outdoors / Camping Drinkware',
      tiktokUrl: `https://shop.example.test/products/stainless-steel-insulated-travel-mug-${productId}`,
      price: 24.95,
      sales7d: 326,
      sales28d: 1378,
      gmv7d: 8133.7,
      commissionRate: 16,
      creatorsCount: 21,
      rating: 4.7,
      listedDays: 180,
      productCardRatio: 62.5,
      videoRatio: 29.3,
      liveRatio: 8.2,
      creatorRatio: 82,
      shopAccountRatio: 18,
    }
  })
  const content = JSON.stringify(rows)
  const expected = { name: 'June shop export', region: 'US', itemCount: rows.length }
  const body = Buffer.from(JSON.stringify({ name: expected.name, region: expected.region, content }))
  assert.ok(Buffer.byteLength(content) < LIMIT)
  assert.ok(body.length > LIMIT && body.length < IMPORT_LIMIT)

  const response = await submit(port, {
    'content-length': body.length,
    origin: `http://127.0.0.1:${port}`,
    'sec-fetch-site': 'same-origin',
  }, (req) => req.end(body), { path: IMPORT_PATH })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body), { snapshot: expected })
  assert.deepEqual(snapshots, [expected])
})

test('snapshot quota applies only to authenticated local POST requests and rejects oversize headers', async (t) => {
  const { port, snapshots } = await mount(t)
  const denied = await mount(t, 401)
  const path = IMPORT_PATH
  const upload = (req) => req.flushHeaders()

  const unauthenticated = await submit(denied.port, { 'content-length': LIMIT + 1 }, upload, { path })
  assert.equal(unauthenticated.status, 401)
  assert.deepEqual(denied.snapshots, [])

  const crossSite = await submit(port, {
    'content-length': LIMIT + 1,
    'sec-fetch-site': 'cross-site',
  }, upload, { path })
  assert.equal(crossSite.status, 403)
  assert.equal(crossSite.headers.connection, 'close')
  assert.equal(JSON.parse(crossSite.body).error, 'not-local')

  const oversizedImport = await submit(port, { 'content-length': IMPORT_LIMIT + 1 }, upload, { path })
  const oversizedPut = await submit(port, { 'content-length': LIMIT + 1 }, upload, { path, method: 'PUT' })
  for (const response of [oversizedImport, oversizedPut]) {
    assert.equal(response.status, 413)
    assert.equal(response.headers.connection, 'close')
    assert.equal(JSON.parse(response.body).error, 'payload-too-large')
  }
  assert.deepEqual(snapshots, [])
})
