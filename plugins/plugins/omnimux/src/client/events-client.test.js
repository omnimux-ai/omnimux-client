import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createEventsClient, installHubEventsGlobal } from './events-client.js'
import { createWorkbenchMailbox } from '../workbench/mailbox.js'
import { createHubEventBus } from '../events/hub-event-bus.js'

describe('EventsClient', () => {
  it('dispatches RPC and sends ack', async () => {
    let ackPayload = null
    let openedTab = null

    const fakeFetch = async (url, opts) => {
      if (url.includes('/rpc/ack')) {
        ackPayload = JSON.parse(opts.body)
      }
      return { ok: true }
    }

    const fakeWorkbench = {
      open: async ({ tabId }) => {
        openedTab = tabId
        return true
      },
      getUiContext: () => ({ schemaVersion: 1, ok: true }),
    }

    const client = createEventsClient({
      fetch: fakeFetch,
      getWorkbench: () => fakeWorkbench,
    })

    // Simulate RPC event arriving
    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: {
        requestId: 'req_abc',
        tabId: 'omnimux-assets:library',
      },
    })

    assert.equal(openedTab, 'omnimux-assets:library')
    assert.ok(ackPayload)
    assert.equal(ackPayload.requestId, 'req_abc')
    assert.equal(ackPayload.ok, true)
    assert.equal(ackPayload.applied, true)
    assert.equal(ackPayload.code, 'opened')
    assert.equal(ackPayload.tabId, 'omnimux-assets:library')
  })

  it('acknowledges the growth review only after the target session shows it', async (t) => {
    const tabId = 'omnimux-social:workbench'
    const sessionId = 'social-session'
    let pageId = 'publish'
    let visibleSessionId = sessionId
    const listeners = new Set()
    const opened = []
    const acks = []
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => workbench,
    })
    t.after(() => client.disconnect())
    const workbench = {
      open: async (request) => { opened.push(request); return true },
      getCurrentSessionId: () => visibleSessionId,
      getUiContext: () => ({ sessionId: visibleSessionId, surface: { tabId, panelOpen: true }, view: { pageId } }),
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    }
    const request = { requestId: 'review-open', sessionId, tabId, view: { pageId: 'analytics' } }
    const opening = client.notifyMessageForTests({ type: 'omnimux:workbench:rpc', payload: request })
    await Promise.resolve()
    assert.equal(opened[0].sessionId, sessionId)
    assert.deepEqual(opened[0].view, request.view)
    assert.equal(opened[0].meta?.socialPageRequestId, request.requestId)
    assert.deepEqual(acks, [])
    assert.equal(listeners.size, 1)

    pageId = 'analytics'
    for (const listener of [...listeners]) listener()
    await opening
    assert.deepEqual([acks[0].applied, acks[0].code], [true, 'opened'])
    assert.equal(listeners.size, 0)

    pageId = 'publish'
    const interrupted = client.notifyMessageForTests({ type: 'omnimux:workbench:rpc', payload: { ...request, requestId: 'review-interrupted' } })
    await Promise.resolve()
    visibleSessionId = 'other-session'
    pageId = 'analytics'
    for (const listener of [...listeners]) listener()
    await interrupted
    assert.equal(acks[1].applied, false, 'analytics from another session cannot confirm this request')
    assert.equal(acks[1].background, true, 'a window that left the target session cannot veto its foreground peer')
    assert.equal(listeners.size, 0)
  })

  it('reports disabled or unconfirmed growth review as unapplied and queues background requests', async () => {
    const tabId = 'omnimux-social:workbench'
    const sessionId = 'social-session'
    let canOpen = false
    const opened = []
    const acks = []
    const workbench = {
      open: async (request) => { opened.push(request); return canOpen },
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ sessionId, surface: { tabId, panelOpen: true }, view: { pageId: 'publish' } }),
    }
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => workbench,
    })
    const send = (requestId, target = sessionId) => client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId, sessionId: target, tabId, view: { pageId: 'analytics' } },
    })

    await send('review-disabled')
    assert.deepEqual([acks[0].applied, acks[0].code], [false, 'open-failed'])
    canOpen = true
    await send('review-unconfirmed')
    assert.deepEqual([acks[1].applied, acks[1].code], [false, 'view-not-confirmed'])
    await send('review-queued', 'background-session')
    assert.deepEqual([acks[2].applied, acks[2].code], [true, 'queued'])
    assert.equal(acks[2].background, true)
    assert.equal(opened[2].reveal, false)
    assert.equal(opened[2].sessionId, 'background-session')
    assert.equal(opened[2].meta?.socialPageRequestId, 'review-queued')
  })

  it('rechecks the Portal before applying an in-flight automatic clip switch', async () => {
    const opened = []
    const acks = []
    const clip = { mode: 'canvas', workspaceId: 'ws_test', nodeId: 'node_test', projectId: 'clip_node_test' }
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => ({
        open: async ({ tabId }) => { opened.push(tabId); return true },
        getUiContext: () => ({
          surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
          view: { kind: 'canvas', extra: { workspaceId: 'ws_test', clip } },
        }),
      }),
    })
    const payload = { requestId: 'auto_follow', auto: true, tabId: 'omnimux-clip:studio' }
    await client.notifyMessageForTests({ type: 'omnimux:workbench:rpc', payload })
    assert.deepEqual(opened, [])
    assert.deepEqual([acks[0].applied, acks[0].code], [false, 'canvas-clip-active'])
    await client.notifyMessageForTests({ type: 'omnimux:workbench:rpc', payload: { ...payload, requestId: 'explicit_open', auto: false } })
    assert.deepEqual(opened, ['omnimux-clip:studio'])
    assert.equal(acks[1].applied, true)
  })

  it('skips automatic switch when right panel is collapsed and passes reveal=false on auto open', async () => {
    const calls = []
    const acks = []
    let panelOpen = false
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => ({
        open: async (opts) => { calls.push(opts); return true },
        getUiContext: () => ({
          sessionId: 's1',
          surface: { tabId: 'omnimux-workflow:canvas', panelOpen },
        }),
      }),
    })

    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId: 'auto_collapsed', auto: true, sessionId: 's1', tabId: 'omnimux-clip:studio' },
    })
    assert.equal(calls.length, 0)
    assert.deepEqual([acks[0].applied, acks[0].code], [false, 'panel-collapsed'])

    panelOpen = true
    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId: 'auto_expanded', auto: true, sessionId: 's1', tabId: 'omnimux-clip:studio' },
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].reveal, false)
    assert.equal(calls[0].preserveLayout, true)
    assert.deepEqual([acks[1].applied, acks[1].code], [true, 'opened'])
  })

  it('skips automatic switch when document visibilityState is hidden', async (t) => {
    const prevDocument = globalThis.document
    globalThis.document = { visibilityState: 'hidden' }
    t.after(() => {
      if (prevDocument === undefined) delete globalThis.document
      else globalThis.document = prevDocument
    })
    const calls = []
    const acks = []
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => ({
        open: async (opts) => { calls.push(opts); return true },
        getUiContext: () => ({
          sessionId: 's1',
          surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
        }),
      }),
    })
    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId: 'auto_hidden', auto: true, sessionId: 's1', tabId: 'omnimux-clip:studio' },
    })
    assert.equal(calls.length, 0)
    assert.deepEqual([acks[0].applied, acks[0].code], [false, 'panel-collapsed'])
  })

  it('queues explicit background session RPC with reveal=false and skips auto-follow for background sessions', async () => {
    const calls = []
    const acks = []
    const client = createEventsClient({
      fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
      getWorkbench: () => ({
        getCurrentSessionId: () => 'sess-foreground',
        open: async (opts) => { calls.push(opts); return true },
        getUiContext: () => ({ sessionId: 'sess-foreground', surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true } }),
      }),
    })

    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId: 'bg_auto', auto: true, sessionId: 'sess-background', tabId: 'omnimux-assets:library' },
    })
    assert.equal(calls.length, 0)
    assert.deepEqual([acks[0].applied, acks[0].code], [false, 'background-session'])

    await client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc',
      payload: { requestId: 'bg_explicit', sessionId: 'sess-background', tabId: 'omnimux-workflow:canvas', view: { extra: { workspaceId: 'ws_bg' } } },
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].sessionId, 'sess-background')
    assert.equal(calls[0].reveal, false)
    assert.deepEqual([acks[1].applied, acks[1].code], [true, 'queued'])
  })

  it('notifies subscribers on specific and wildcard events', () => {
    const client = createEventsClient()
    const received = []

    client.subscribe('omnimux:assets:changed', (ev) => received.push(ev.type))
    client.subscribe('*', (ev) => received.push(`all:${ev.type}`))

    client.notifyMessageForTests({
      type: 'omnimux:assets:changed',
      payload: { lrev: 1 },
    })

    assert.deepEqual(received, ['omnimux:assets:changed', 'all:omnimux:assets:changed'])
  })
})

function sockets() {
  const instances = []
  class Socket {
    listeners = new Map()
    constructor(url) { this.url = url; this.readyState = 0; instances.push(this) }
    addEventListener(type, callback) { this.listeners.set(type, callback) }
    removeEventListener(type) { this.listeners.delete(type) }
    open() { this.readyState = 1; this.listeners.get('open')?.() }
    emit(event) { this.listeners.get('message')?.({ data: JSON.stringify(event) }) }
    close() { this.readyState = 3; this.listeners.get('close')?.() }
  }
  return { Socket, instances }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('event connection lifecycle', () => {
  it('connect is idempotent; stalled heartbeats stay bounded, time out and abort on disposal', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 })
    t.mock.method(console, 'warn', () => {})
    const { Socket, instances } = sockets()
    const pending = []
    const client = createEventsClient({
      WebSocket: Socket,
      streamUrl: 'ws://localhost/omnimux/events/stream',
      getWorkbench: () => ({ getUiContext: () => ({ sessionId: 'session-test' }) }),
      fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
        pending.push(signal)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    })
    client.connect()
    client.connect()
    assert.equal(instances.length, 1)
    instances[0].open()
    t.mock.timers.tick(2000)
    assert.equal(pending.length, 1, 'do not enqueue another heartbeat behind a stalled request')
    t.mock.timers.tick(1000)
    await flush()
    assert.equal(pending[0].aborted, true)
    t.mock.timers.tick(1000)
    assert.equal(pending.length, 2)
    client.disconnect()
    assert.equal(pending[1].aborted, true)
    await flush()
    t.mock.timers.tick(15000)
    assert.equal(instances.length, 1)
    assert.equal(pending.length, 2)
    assert.equal(client.isHealthy(), false)
  })

  it('reconnects with the last event cursor and ignores the old socket', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 })
    const { Socket, instances } = sockets()
    const client = createEventsClient({ WebSocket: Socket, streamUrl: 'ws://localhost/omnimux/events/stream' })
    const revisions = []
    client.subscribe('omnimux:assets:changed', (event) => revisions.push(event.payload.lrev))
    client.connect()
    instances[0].open()
    instances[0].emit({ id: '7', type: 'omnimux:assets:changed', payload: { lrev: 7 } })
    const staleMessage = instances[0].listeners.get('message')
    instances[0].close()
    assert.equal(client.isHealthy(), false)
    assert.equal(instances[0].listeners.size, 0)
    t.mock.timers.tick(3000)
    assert.equal(instances.length, 2)
    assert.equal(new URL(instances[1].url).searchParams.get('after'), '7')
    staleMessage({ data: JSON.stringify({ id: '8', type: 'omnimux:assets:changed', payload: { lrev: 8 } }) })
    instances[1].open()
    instances[1].emit({ id: '8', type: 'omnimux:assets:changed', payload: { lrev: 8 } })
    assert.deepEqual(revisions, [7, 8])
    client.disconnect()
    t.mock.timers.tick(10000)
    assert.equal(instances.length, 2)
  })

  it('passes the logical Hub path and replay cursor to the selected Host carrier', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 })
    const { Socket, instances } = sockets()
    const paths = []
    const client = createEventsClient({
      baseUrl: 'dsh-app://app/',
      openWebSocket(path) {
        paths.push(path)
        return new Socket(new URL(path, 'ws://127.0.0.1:31337/').href)
      },
    })
    t.after(() => client.disconnect())
    client.connect()
    instances[0].open()
    instances[0].emit({ id: '13', type: 'omnimux:model-catalog-updated', payload: {} })
    assert.equal(client.isHealthy(), true)
    instances[0].close()
    t.mock.timers.tick(3000)
    assert.deepEqual(paths, ['/omnimux/events/stream', '/omnimux/events/stream?after=13'])
    assert.equal(instances[1].url, 'ws://127.0.0.1:31337/omnimux/events/stream?after=13')
  })

  it('retains the standalone browser transport for an HTTPS document', (t) => {
    const { Socket, instances } = sockets()
    const client = createEventsClient({ WebSocket: Socket, baseUrl: 'https://example.test/' })
    t.after(() => client.disconnect())
    client.connect()
    assert.equal(instances[0].url, 'wss://example.test/omnimux/events/stream')
  })

  it('invalidates the DOM catalog after reconnect without relying on replay', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 })
    const { Socket, instances } = sockets()
    const client = createEventsClient({ WebSocket: Socket, streamUrl: 'ws://localhost/omnimux/events/stream' })
    const target = Object.assign(new EventTarget(), { Event })
    const uninstall = installHubEventsGlobal(client, target)
    const type = 'omnimux:model-catalog-updated'
    let invalidations = 0
    target.addEventListener(type, () => { invalidations++ })
    t.after(() => { uninstall(); client.disconnect() })

    client.connect()
    instances[0].open()
    assert.equal(invalidations, 1)
    instances[0].emit({ type, payload: {} })
    assert.equal(invalidations, 2)
    instances[0].close()
    t.mock.timers.tick(3000)
    instances[1].open()
    assert.equal(invalidations, 3)

    uninstall()
    instances[1].emit({ type, payload: {} })
    assert.equal(invalidations, 3)
  })

  it('does not enqueue viewport requests without an actual session', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 })
    const { Socket, instances } = sockets()
    let posts = 0
    const client = createEventsClient({
      WebSocket: Socket, streamUrl: 'ws://localhost/omnimux/events/stream',
      getWorkbench: () => ({ getUiContext: () => ({ sessionId: 'default' }) }),
      fetch: async () => { posts++; return { ok: true } },
    })
    client.connect()
    instances[0].open()
    t.mock.timers.tick(4000)
    assert.equal(posts, 0)
    client.disconnect()
  })

  it('pushViewport 立刻推一次信封，不等下一个心跳周期', async () => {
    const bodies = []
    const client = createEventsClient({
      getWorkbench: () => ({ getUiContext: () => ({ schemaVersion: 1, sessionId: 'sess-live' }) }),
      fetch: async (url, opts) => {
        bodies.push({ url: String(url), body: JSON.parse(opts.body) })
        return { ok: true }
      },
    })

    await client.pushViewport()

    assert.equal(bodies.length, 1, '主动推送只发一次')
    assert.equal(bodies[0].url, '/omnimux/workbench/viewport')
    assert.equal(bodies[0].body.sessionId, 'sess-live')

    const idle = createEventsClient({
      getWorkbench: () => ({ getUiContext: () => ({ schemaVersion: 1, sessionId: 'default' }) }),
      fetch: async () => { throw new Error('无真实会话时不得发送 viewport 心跳') },
    })
    await idle.pushViewport()
  })

  it('announces an authenticated viewport only after successful admission for its socket and session', async t => {
    const requests = []
    const ready = []
    let sessionId = 's1'
    let status = 403
    const client = createEventsClient({
      getWorkbench: () => ({ getUiContext: () => ({ schemaVersion: 1, sessionId, capturedAt: 1000 }) }),
      fetch: async (_url, { body, headers }) => {
        requests.push({ body: JSON.parse(body), authenticated: Object.hasOwn(headers, 'x-omnimux-window-proof') })
        return { ok: status === 200, status }
      },
    })
    const remove = client.registerViewportContributor('clip', ({ sessionId }) => ({ retainedCanvas: { projectId: `clip_${sessionId}` } }))
    client.subscribe('omnimux:viewport-registered', event => ready.push(event.payload))
    t.mock.method(console, 'warn', () => {})
    t.after(() => client.disconnect())
    await client.pushViewport()
    assert.equal(requests[0].authenticated, false)
    assert.equal(requests[0].body.viewportDetails, undefined)

    await client.notifyMessageForTests({ type: 'omnimux:window-ready', payload: { windowInstanceId: 'one', proof: '1'.repeat(64) } })
    assert.deepEqual(ready, [])
    assert.equal(requests[1].authenticated, true)
    assert.deepEqual(requests[1].body.viewportDetails, { clip: { retainedCanvas: { projectId: 'clip_s1' } } })

    status = 200
    assert.equal(await client.pushViewport(), true)
    assert.equal(await client.pushViewport(), true)
    assert.deepEqual(ready, [{ windowInstanceId: 'one', sessionId: 's1' }])
    sessionId = 's2'
    remove()
    assert.equal(await client.pushViewport(), true)
    assert.equal(requests.at(-1).body.viewportDetails, undefined)
    assert.deepEqual(ready, [{ windowInstanceId: 'one', sessionId: 's1' }, { windowInstanceId: 'one', sessionId: 's2' }])
  })

  it('does not acknowledge an old RPC after the owning client disconnects', async () => {
    let resolveOpen
    let posts = 0
    const client = createEventsClient({
      getWorkbench: () => ({ open: () => new Promise((resolve) => { resolveOpen = resolve }) }),
      fetch: async () => { posts++; return { ok: true } },
    })
    const operation = client.notifyMessageForTests({
      type: 'omnimux:workbench:rpc', payload: { requestId: 'pending-rpc', tabId: 'assets' },
    })
    client.disconnect()
    resolveOpen(true)
    await operation
    assert.equal(posts, 0)
  })
})

it('does not navigate a hidden window even when that window has the requested session', async (t) => {
  const previous = globalThis.document
  globalThis.document = { visibilityState: 'hidden' }
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  const tabId = 'omnimux-social:workbench'
  const sessionId = 'selected-but-hidden'
  let panelOpen = true
  const view = { pageId: 'analytics' }
  const acks = []
  const opens = []
  const client = createEventsClient({
    fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ sessionId, surface: { tabId, panelOpen }, view }),
      open: async request => { opens.push(request); return true },
    }),
  })
  t.after(() => client.disconnect())
  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'hidden-review', sessionId, tabId, view },
  })
  assert.deepEqual(opens, [])
  assert.equal(acks[0].applied, false)
  assert.equal(acks[0].code, 'window-hidden')
  assert.equal(acks[0].background, true)
  globalThis.document.visibilityState = 'visible'
  panelOpen = false
  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'collapsed-review', sessionId, tabId, view },
  })
  assert.deepEqual(opens, [])
  assert.equal(acks[1].code, 'panel-collapsed')
  assert.equal(acks[1].background, true)
})

it('does not replay a growth review after the mailbox deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const hubEvents = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents, rpcTimeoutMs: 120 })
  const cursor = hubEvents.emit({ type: 'omnimux:assets:changed' }).id
  const request = { requestId: 'delayed', tabId: 'omnimux-social:workbench', view: { pageId: 'analytics' } }
  const result = mailbox.sendRpc(request)
  t.mock.timers.tick(121)
  assert.equal((await result).code, 'rpc-timeout')
  const [event] = hubEvents.getEventsSince(cursor)
  assert.equal(event.payload.requestId, request.requestId)
  const opens = []
  const acks = []
  const client = createEventsClient({
    getWorkbench: () => ({ open: async options => { opens.push(options); return true } }),
    fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
  })
  t.after(() => client.disconnect())
  await client.notifyMessageForTests(event)
  assert.deepEqual(opens, [])
  assert.deepEqual(acks, [])
})

it('socket close cancels both pending native retries and growth review confirmation', async (t) => {
  const { Socket, instances } = sockets()
  const listeners = new Set()
  const opens = []
  const acks = []
  const tabId = 'omnimux-social:workbench'
  const client = createEventsClient({
    WebSocket: Socket, streamUrl: 'ws://localhost/omnimux/events/stream',
    getWorkbench: () => ({
      getUiContext: () => ({ sessionId: 'current', surface: { tabId, panelOpen: true }, view: { pageId: 'publish' } }),
      open: async options => { opens.push(options); return true },
      subscribe: callback => { listeners.add(callback); return () => listeners.delete(callback) },
    }),
    fetch: async (url, { body }) => {
      if (url.endsWith('/rpc/ack')) acks.push(JSON.parse(body))
      return { ok: true }
    },
  })
  t.after(() => client.disconnect())
  client.connect()
  instances[0].open()
  instances[0].emit({ type: 'omnimux:workbench:rpc',
    payload: { requestId: 'lost', tabId, view: { pageId: 'analytics' } } })
  await flush()
  assert.equal(listeners.size, 1)
  assert.equal(opens[0].shouldContinue(), true)
  instances[0].close()
  await flush()
  assert.equal(opens[0].shouldContinue(), false)
  assert.equal(listeners.size, 0)
  assert.deepEqual(acks, [])
})

it('skips hidden or collapsed windows on explicit non-review RPCs and opens expanded empty sidebars', async (t) => {
  const prevDocument = globalThis.document
  globalThis.document = { visibilityState: 'hidden' }
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  })
  const sessionId = 'explicit-session'
  let panelOpen = true
  let reason = 'ok'
  const opens = []
  const acks = []
  const client = createEventsClient({
    fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ sessionId, reason, surface: { tabId: panelOpen ? 'omnimux-assets:library' : null, panelOpen } }),
      open: async request => { opens.push(request); return true },
    }),
  })
  t.after(() => client.disconnect())

  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'hidden-canvas', sessionId, tabId: 'omnimux-workflow:canvas' },
  })
  assert.equal(opens.length, 0)
  assert.equal(acks.at(-1)?.applied, false)
  assert.equal(acks.at(-1)?.code, 'window-hidden')
  assert.equal(acks.at(-1)?.background, true)

  globalThis.document.visibilityState = 'visible'
  panelOpen = false
  reason = 'panel-collapsed'
  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'collapsed-insp', sessionId, tabId: 'omnimux-inspiration:library' },
  })
  assert.equal(opens.length, 0)
  assert.equal(acks.at(-1)?.applied, false)
  assert.equal(acks.at(-1)?.code, 'panel-collapsed')
  assert.equal(acks.at(-1)?.background, true)

  reason = 'no-workbench'
  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'empty-open-canvas', sessionId, tabId: 'omnimux-workflow:canvas' },
  })
  assert.equal(opens.length, 1)
  assert.equal(opens.at(-1)?.tabId, 'omnimux-workflow:canvas')
  assert.equal(acks.at(-1)?.applied, true)
  assert.equal(acks.at(-1)?.code, 'opened')

  // Hidden heartbeat from an expanded empty sidebar must normalize reason to panel-collapsed.
  const heartbeats = []
  const hiddenClient = createEventsClient({
    fetch: async (_url, { body }) => { heartbeats.push(JSON.parse(body)); return { ok: true } },
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ schemaVersion: 1, ok: true, sessionId, reason: 'no-workbench', surface: { tabId: null, panelOpen: false } }),
    }),
  })
  t.after(() => hiddenClient.disconnect())
  globalThis.document.visibilityState = 'hidden'
  await hiddenClient.pushViewport()
  assert.equal(heartbeats.at(-1)?.surface?.panelOpen, false)
  assert.equal(heartbeats.at(-1)?.reason, 'panel-collapsed')
})

it('expandIfCollapsed allows explicit RPC to open a collapsed panel while auto remains blocked', async (t) => {
  const prevDocument = globalThis.document
  globalThis.document = { visibilityState: 'visible' }
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  })
  const sessionId = 'expand-rpc-session'
  const opens = []
  const acks = []
  const client = createEventsClient({
    fetch: async (_url, { body }) => { acks.push(JSON.parse(body)); return { ok: true } },
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ sessionId, reason: 'panel-collapsed', surface: { tabId: 'omnimux-assets:library', panelOpen: false } }),
      open: async (request) => { opens.push(request); return true },
    }),
  })
  t.after(() => client.disconnect())

  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'explicit-expand', sessionId, tabId: 'omnimux-workflow:canvas', expandIfCollapsed: true },
  })
  assert.equal(opens.length, 1)
  assert.equal(opens[0].tabId, 'omnimux-workflow:canvas')
  assert.notEqual(opens[0].reveal, false)
  assert.equal(acks.at(-1)?.applied, true)
  assert.equal(acks.at(-1)?.code, 'opened')

  await client.notifyMessageForTests({
    type: 'omnimux:workbench:rpc',
    payload: { requestId: 'auto-expand-blocked', sessionId, tabId: 'omnimux-workflow:canvas', auto: true, expandIfCollapsed: true },
  })
  assert.equal(opens.length, 1)
  assert.equal(acks.at(-1)?.applied, false)
  assert.equal(acks.at(-1)?.code, 'panel-collapsed')
})
