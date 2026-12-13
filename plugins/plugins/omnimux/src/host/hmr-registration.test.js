import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { EVENTS_PATH } from '../events/stream.js'
import { REBUILT_EVENT, SNAPSHOT_PATH } from '../hmr/host.js'
import { apply } from '../index.js'

const entries = [{ id: 'omnimux', rev: 'initial-revision' }]

async function startHost(t) {
  const routes = new Map()
  const upgrades = new Map()
  const effects = []
  const activations = []
  const sockets = []
  const watcherCalls = []
  const importStarted = Promise.withResolvers()
  const pendingImport = Promise.withResolvers()
  const peer = { signal: t.signal }
  let rebuilt
  let disposed = false
  let activeEntries = entries
  const register = table => route => {
    assert.equal(route.auth, 'required')
    assert.equal(table.has(route.path), false)
    table.set(route.path, route)
    return () => table.delete(route.path)
  }
  const server = http.createServer((req, res) => {
    const route = routes.get(req.url)
    if (route) void route.handler(req, res, peer)
    else res.writeHead(404).end()
  })
  server.on('upgrade', (req, socket, head) => {
    const route = upgrades.get(new URL(req.url, 'http://localhost').pathname)
    if (route) route.handler(req, socket, head, peer)
    else socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
  })
  const services = {
    clientModules: {
      graph: () => ({ entries: activeEntries }),
      onRebuilt(callback) {
        rebuilt = callback
        return () => { rebuilt = undefined }
      },
    },
    webServer: { register: register(routes), registerUpgrade: register(upgrades) },
    loader: {
      import(name) {
        assert.equal(name, '@deepseek-ai/dsh-client-hmr')
        importStarted.resolve()
        return pendingImport.promise
      },
    },
    connection: {},
  }
  const serviceMap = new Map(Object.entries(services))
  function applyWatcher(ctx, options) {
    const call = { options, stopped: false }
    watcherCalls.push(call)
    ctx.effect(() => () => { call.stopped = true })
  }
  async function finishImport() {
    pendingImport.resolve({ 'apply': applyWatcher })
    await Promise.all(activations.splice(0))
  }
  const effect = factory => {
    assert.equal(disposed, false, 'Effects must belong to an active injection')
    effects.push(factory())
  }
  async function dispose() {
    disposed = true
    for (const cleanup of effects.splice(0).reverse()) await cleanup?.()
  }
  const home = mkdtempSync(join(tmpdir(), 'omnimux-hmr-host-'))
  t.after(async () => {
    try {
      for (const ws of sockets) ws.terminate()
      await dispose()
      await finishImport()
    } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      rmSync(home, { recursive: true, force: true })
    }
  })
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    apply({
      tools: { register() {} },
      provide() {},
      get() {},
      inject(deps, callback) {
        if (!deps.every(name => serviceMap.has(name))) return
        if (!deps.includes('clientModules') && !deps.includes('connection')) return
        activations.push(Promise.resolve(callback({ ...services, effect, get: name => serviceMap.get(name) })))
      },
    }, { official: { mount: false } })
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  server.listen(0, '127.0.0.1')
  await once(server, 'listening', { signal: t.signal })
  const address = `http://127.0.0.1:${server.address().port}`
  return {
    async connect() {
      const url = new URL(EVENTS_PATH, address)
      url.protocol = 'ws:'
      const ws = new WebSocket(url)
      sockets.push(ws)
      await once(ws, 'open', { signal: t.signal })
      return ws
    },
    async snapshot() {
      const request = http.get(new URL(SNAPSHOT_PATH, address), { signal: t.signal, headers: { origin: address } })
      const [response] = await once(request, 'response', { signal: t.signal })
      let body = ''
      for await (const chunk of response.setEncoding('utf8')) body += chunk
      return { status: response.statusCode, body }
    },
    importStarted: importStarted.promise,
    finishImport,
    enableNativeHmr() {
      activeEntries = [...entries, { id: '@deepseek-ai/dsh-client-hmr', rev: 'native-revision' }]
    },
    watcherCalls,
    dispose,
    getRebuildListener: () => rebuilt,
    streamRegistered: () => upgrades.has(EVENTS_PATH),
  }
}

test('the first WebSocket client can read the HMR snapshot before the watcher import finishes', { timeout: 5_000 }, async t => {
  const host = await startHost(t)
  await host.importStarted
  const socket = await host.connect()
  const response = await host.snapshot()
  assert.equal(response.status, 200)
  const snapshot = JSON.parse(response.body)
  assert.match(snapshot.epoch, /\S/u)
  assert.deepEqual(snapshot.entries, entries)
  assert.equal(host.watcherCalls.length, 0)

  await host.finishImport()
  assert.deepEqual(host.watcherCalls, [{ options: { pollIntervalMs: 500 }, stopped: false }])
  const rebuilt = Promise.withResolvers()
  socket.on('message', data => {
    const event = JSON.parse(data)
    if (event.type === REBUILT_EVENT) rebuilt.resolve(event.payload)
  })
  host.getRebuildListener()('omnimux', 'next-revision')
  assert.deepEqual(await rebuilt.promise, { id: 'omnimux', rev: 'next-revision' })

  const closed = once(socket, 'close', { signal: t.signal })
  await host.dispose()
  await closed
  assert.equal((await host.snapshot()).status, 404)
  assert.equal(host.streamRegistered(), false)
  assert.equal(host.getRebuildListener(), undefined)
  assert.equal(host.watcherCalls[0].stopped, true)
})

test('disposing the Hub while the HMR watcher imports prevents a late watcher from mounting', { timeout: 5_000 }, async t => {
  const host = await startHost(t)
  await host.importStarted
  const socket = await host.connect()

  const closed = once(socket, 'close', { signal: t.signal })
  await host.dispose()
  await closed
  await host.finishImport()

  assert.deepEqual(host.watcherCalls, [])
  assert.equal((await host.snapshot()).status, 404)
  assert.equal(host.streamRegistered(), false)
  assert.equal(host.getRebuildListener(), undefined)
})

test('enabling native HMR during watcher import still prevents dual activation', { timeout: 5_000 }, async t => {
  const host = await startHost(t)
  await host.importStarted
  host.enableNativeHmr()

  await assert.rejects(host.finishImport(), /WebSocket HMR requires the official client-hmr row to be disabled/u)
  assert.deepEqual(host.watcherCalls, [])
})
