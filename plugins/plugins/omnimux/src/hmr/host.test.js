import assert from 'node:assert/strict'
import { test } from 'node:test'
import fc from 'fast-check'
import { mountWebSocketHmr, REBUILT_EVENT, SNAPSHOT_PATH } from './host.js'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { parseHubConfig } from '../config.js'

test('WebSocket HMR preserves configured hub settings', () => {
  const parsed = parseHubConfig({
    productName: 'Configured workspace',
    media: { defaultProvider: 'omnimux' },
    gate: { media: { audio: false } },
  })
  assert.equal(parsed.hmrTransport, 'websocket')
  assert.equal(parsed.productName, 'Configured workspace')
  assert.equal(parsed.media.defaultProvider, 'omnimux')
  assert.equal(parsed.gate.media.audio, false)
})

test('official watcher is reused, rebuild is bridged, and snapshot retains authentication', () => {
  const bus = createHubEventBus()
  const cleanups = []
  const routes = []
  let rebuilt
  let watcherConfig
  let watcherDisposed = false
  const rows = [{ id: 'omnimux', rev: 'v2' }]
  const ctx = {
    effect(factory) { cleanups.push(factory()) },
    clientModules: { graph: () => ({ entries: rows }), onRebuilt(fn) { rebuilt = fn; return () => { rebuilt = null } } },
    webServer: { register(route) {
      assert.equal(this, ctx.webServer)
      routes.push(route)
      return () => routes.splice(routes.indexOf(route), 1)
    } },
    connection: { requestRejection: req => req.headers.cookie === 'fixture' ? undefined : 401 },
  }
  mountWebSocketHmr(ctx, bus, (inner, config) => {
    assert.equal(inner.webServer, ctx.webServer)
    assert.equal(inner.clientModules, ctx.clientModules)
    watcherConfig = config
    inner.effect(() => inner.webServer.register({ kind: 'exact', path: '/watcher-other', handler(req, res) { res.end('unchanged') } }))
    inner.effect(() => () => { watcherDisposed = true })
  })
  assert.deepEqual(watcherConfig, { pollIntervalMs: 500 })
  let notice
  const unsubscribe = bus.subscribe(event => { notice = event })
  rebuilt('omnimux', 'v2')
  assert.equal(notice.type, REBUILT_EVENT)
  assert.deepEqual(notice.payload, rows[0])
  const route = routes.find(row => row.path === SNAPSHOT_PATH)
  function request(headers, method = 'GET') {
    const result = {}
    route.handler({ headers, method }, { writeHead(status) { result.status = status }, end(body) { result.body = body } })
    return result
  }
  assert.equal(request({ origin: 'http://127.0.0.1' }).status, 401)
  assert.equal(request({ cookie: 'fixture', origin: 'https://foreign.example' }).status, 403)
  assert.equal(request({ cookie: 'fixture', origin: 'http://127.0.0.1' }, 'POST').status, 405)
  const result = request({ cookie: 'fixture', origin: 'http://127.0.0.1' })
  assert.equal(result.status, 200)
  assert.deepEqual(JSON.parse(result.body).entries, rows)
  let otherBody
  routes.find(row => row.path === '/watcher-other').handler({}, { end(body) { otherBody = body } })
  assert.equal(otherBody, 'unchanged')
  for (const cleanup of cleanups.reverse()) cleanup()
  unsubscribe()
  assert.equal(rebuilt, null)
  assert.equal(watcherDisposed, true)
  assert.equal(routes.length, 0)
})

test('dual native and WebSocket HMR activation fails before mounting effects', () => {
  const ctx = { clientModules: { graph: () => ({ entries: [{ id: '@deepseek-ai/dsh-client-hmr' }] }) } }
  assert.throws(() => mountWebSocketHmr(ctx, {}, () => {}), /must|requires/)
})

test('HMR routes declare auth required and admit webServer peer when requestRejection is absent', () => {
  const bus = createHubEventBus()
  const routes = []
  const rows = [{ id: 'omnimux', rev: 'v3' }]
  const ctx = {
    effect(factory) { factory() },
    clientModules: { graph: () => ({ entries: rows }), onRebuilt: () => () => {} },
    webServer: { register(route) { routes.push(route); return () => {} } },
    connection: {},
  }
  mountWebSocketHmr(ctx, bus, () => {})
  const route = routes.find(row => row.path === SNAPSHOT_PATH)
  assert.equal(route.auth, 'required')
  const denied = {}
  route.handler({ headers: { origin: 'http://127.0.0.1' }, method: 'GET' }, { writeHead(s) { denied.status = s }, end() {} })
  assert.equal(denied.status, 503)
  const allowed = {}
  route.handler(
    { headers: { origin: 'http://127.0.0.1' }, method: 'GET' },
    { writeHead(s) { allowed.status = s }, end(b) { allowed.body = b } },
    { id: 'peer-1' },
  )
  assert.equal(allowed.status, 200)
  assert.deepEqual(JSON.parse(allowed.body).entries, rows)
})

test('HMR epoch remains stable across plugin remounts on the same underlying clientModules service', () => {
  const cordisOriginal = Symbol.for('cordis.original')

  function wrapCordisProxy(target) {
    return Object.assign(
      {
        graph: () => target.graph(),
        onRebuilt: listener => target.onRebuilt(listener),
      },
      Object.fromEntries([[cordisOriginal, target]]),
    )
  }

  function mountAndReadEpoch(clientModules) {
    const bus = createHubEventBus()
    const cleanups = []
    const routes = []
    const ctx = {
      effect(factory) { cleanups.push(factory()) },
      clientModules,
      webServer: { register(route) { routes.push(route); return () => {} } },
      connection: {},
    }
    mountWebSocketHmr(ctx, bus, () => {})
    const route = routes.find(row => row.path === SNAPSHOT_PATH)
    const response = {}
    route.handler(
      { headers: { origin: 'http://127.0.0.1' }, method: 'GET' },
      { writeHead(s) { response.status = s }, end(b) { response.body = b } },
      { id: 'peer-1' },
    )
    assert.equal(response.status, 200)
    const epoch = JSON.parse(response.body).epoch
    assert.equal(typeof epoch, 'string')
    assert.ok(epoch.length > 0)
    for (const cleanup of cleanups.reverse()) cleanup()
    return epoch
  }

  const sharedClientModules = { graph: () => ({ entries: [] }), onRebuilt: () => () => {} }
  const firstMountEpoch = mountAndReadEpoch(wrapCordisProxy(sharedClientModules))
  const secondMountEpoch = mountAndReadEpoch(wrapCordisProxy(sharedClientModules))
  assert.equal(secondMountEpoch, firstMountEpoch)

  const restartedClientModules = { graph: () => ({ entries: [] }), onRebuilt: () => () => {} }
  const restartedEpoch = mountAndReadEpoch(wrapCordisProxy(restartedClientModules))
  assert.notEqual(restartedEpoch, firstMountEpoch)
})

const cordisOriginal = Symbol.for('cordis.original')

function wrapCordisProxy(target) {
  return Object.assign(
    {
      graph: () => target.graph(),
      onRebuilt: listener => target.onRebuilt(listener),
    },
    Object.fromEntries([[cordisOriginal, target]]),
  )
}

function mountAndReadEpoch(clientModules) {
  const bus = createHubEventBus()
  const cleanups = []
  const routes = []
  const ctx = {
    effect(factory) { cleanups.push(factory()) },
    clientModules,
    webServer: { register(route) { routes.push(route); return () => {} } },
    connection: {},
  }
  mountWebSocketHmr(ctx, bus, () => {})
  const route = routes.find(row => row.path === SNAPSHOT_PATH)
  const response = {}
  route.handler(
    { headers: { origin: 'http://127.0.0.1' }, method: 'GET' },
    { writeHead(s) { response.status = s }, end(b) { response.body = b } },
    { id: 'peer-1' },
  )
  assert.equal(response.status, 200)
  const epoch = JSON.parse(response.body).epoch
  assert.equal(typeof epoch, 'string')
  assert.ok(epoch.length > 0)
  for (const cleanup of cleanups.reverse()) cleanup()
  return epoch
}

test('snapshot epoch tracks underlying Host service across generated remount sequences', () => {
  // For every mount sequence, the snapshot epoch identifies the underlying Host service across fresh wrappers.
  const mounts = fc.array(fc.record({
    service: fc.integer({ min: 0, max: 3 }),
    wrappers: fc.integer({ min: 0, max: 3 }),
  }), { minLength: 2, maxLength: 10 })
  fc.assert(fc.property(mounts, sequence => {
    const services = Array.from({ length: 4 }, () => ({
      graph: () => ({ entries: [] }), onRebuilt: () => () => {},
    }))
    const seen = new Map()
    for (const { service, wrappers } of sequence) {
      let clientModules = services.at(service)
      for (let level = 0; level < wrappers; level++) clientModules = wrapCordisProxy(clientModules)
      const epoch = mountAndReadEpoch(clientModules)
      if (seen.has(service)) {
        assert.equal(epoch, seen.get(service), 'remounts over one service must share the epoch')
      } else {
        assert.ok(!Array.from(seen.values()).includes(epoch), 'replacement services need a fresh epoch')
        seen.set(service, epoch)
      }
    }
  }), {
    seed: 531,
    numRuns: 50,
    examples: [[[{ service: 0, wrappers: 1 }, { service: 0, wrappers: 1 }, { service: 1, wrappers: 1 }]]],
  })
})
