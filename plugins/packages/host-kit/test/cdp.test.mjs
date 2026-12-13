import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  LOOPBACK_CDP_HOSTS,
  assertLoopbackWsUrl,
  createLoopbackCdpClient,
  parseDevToolsActivePort,
  readDevToolsActivePort,
  waitForDevToolsActivePort,
} from '../src/cdp.js'

function makeFakeWebSocket({ openSync = false, includeRemoveListener = true, emitErrorImmediately = false, responder } = {}) {
  class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.sent = []
      this.closedCalls = 0
      this.readyState = openSync ? 1 : 0
      if (emitErrorImmediately) {
        setTimeout(() => {
          this.readyState = 3
          this.emit('error', { message: 'ECONNREFUSED' })
        }, 0)
      } else if (!openSync) {
        setTimeout(() => {
          if (this.readyState === 3) return
          this.readyState = 1
          this.emit('open', {})
        }, 0)
      }
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
    }
    emit(type, ev) {
      const list = [...(this.listeners.get(type) || [])]
      for (const item of list) {
        item.fn(ev)
        if (item.once) {
          this.listeners.set(type, (this.listeners.get(type) || []).filter((x) => x !== item))
        }
      }
    }
    send(raw) {
      const req = JSON.parse(raw)
      this.sent.push(req)
      if (responder) responder(req, this)
    }
    close() {
      this.closedCalls += 1
      this.readyState = 3
      this.emit('close', {})
    }
  }
  if (includeRemoveListener) {
    FakeWebSocket.prototype.removeEventListener = function removeEventListener(type, fn) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter((x) => x.fn !== fn))
    }
  }
  return FakeWebSocket
}

describe('@omnimux/host-kit loopback CDP helpers & transport', () => {
  it('validates loopback-only ws:// URLs with explicit TCP ports', () => {
    assert.deepEqual(LOOPBACK_CDP_HOSTS, ['127.0.0.1', 'localhost', '::1', '[::1]'])
    assert.equal(assertLoopbackWsUrl('ws://127.0.0.1:9222/devtools/browser/1'), 'ws://127.0.0.1:9222/devtools/browser/1')
    assert.equal(assertLoopbackWsUrl('ws://localhost:9333/devtools/page/2'), 'ws://localhost:9333/devtools/page/2')
    assert.equal(assertLoopbackWsUrl('ws://[::1]:9444/devtools/browser/3'), 'ws://[::1]:9444/devtools/browser/3')

    const seenCodes = []
    for (const bad of [
      'not-a-url',
      'ws://127.0.0.1/devtools/browser/1',
      'ws://127.0.0.1:70000/devtools/browser/1',
      'wss://127.0.0.1:9222/devtools/browser/1',
      'http://127.0.0.1:9222/json',
      'ws://169.254.169.254:9222/devtools/browser/1',
    ]) {
      assert.throws(
        () => assertLoopbackWsUrl(bad),
        (err) => {
          seenCodes.push(err.code)
          return err.code === 'invalid-input' || err.code === 'insecure-endpoint'
        },
      )
    }
    assert.deepEqual(seenCodes, [
      'invalid-input',
      'invalid-input',
      'invalid-input',
      'insecure-endpoint',
      'insecure-endpoint',
      'insecure-endpoint',
    ])
  })

  it('parses and reads DevToolsActivePort with configurable wsPath requirement', async (t) => {
    assert.deepEqual(parseDevToolsActivePort('9222\n/devtools/browser/abc\n'), {
      port: 9222,
      wsPath: '/devtools/browser/abc',
      wsUrl: 'ws://127.0.0.1:9222/devtools/browser/abc',
    })
    assert.deepEqual(parseDevToolsActivePort('9222\n'), {
      port: 9222,
      wsPath: '/devtools/browser',
      wsUrl: 'ws://127.0.0.1:9222/devtools/browser',
    })
    assert.equal(parseDevToolsActivePort('9222\n', { requireWsPath: true }), null)
    assert.equal(parseDevToolsActivePort('9222\nrelative-path', { requireWsPath: true }), null)
    assert.equal(parseDevToolsActivePort('0\n/devtools/browser'), null)
    assert.equal(parseDevToolsActivePort('65536\n/devtools/browser'), null)

    const dir = mkdtempSync(join(tmpdir(), 'host-kit-cdp-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const portFile = join(dir, 'DevToolsActivePort')
    assert.equal(await readDevToolsActivePort(portFile), null)
    writeFileSync(portFile, '9555\r\n/devtools/browser/xyz\r\n')
    assert.deepEqual(await readDevToolsActivePort(portFile), {
      port: 9555,
      wsPath: '/devtools/browser/xyz',
      wsUrl: 'ws://127.0.0.1:9555/devtools/browser/xyz',
    })
  })

  it('polls waitForDevToolsActivePort across sync/async read, early child exit, abort, and timeout', async () => {
    let attempts = 0
    const found = await waitForDevToolsActivePort('/mock/DevToolsActivePort', {
      pollMs: 1,
      read: () => {
        attempts += 1
        if (attempts < 3) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return '9222\n/devtools/browser/ready'
      },
      sleep: async () => {},
    })
    assert.deepEqual(found, {
      port: 9222,
      wsPath: '/devtools/browser/ready',
      wsUrl: 'ws://127.0.0.1:9222/devtools/browser/ready',
    })

    const child = { exitCode: 1 }
    await assert.rejects(
      () => waitForDevToolsActivePort('/mock/port', { child }),
      (err) => err.code === 'child-exited',
    )

    const abortController = new AbortController()
    const slowSleepPromise = waitForDevToolsActivePort('/mock/port', {
      pollMs: 5000,
      budgetMs: 10000,
      signal: abortController.signal,
      read: () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      sleep: () => new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000)
        timer.unref?.()
      }),
    })
    setTimeout(() => abortController.abort(), 15)
    const started = Date.now()
    await assert.rejects(slowSleepPromise, (err) => err.code === 'aborted')
    assert.ok(Date.now() - started < 1000, 'abort must wake sleep immediately')

    let tick = 0
    await assert.rejects(
      () => waitForDevToolsActivePort('/mock/port', {
        budgetMs: 50,
        pollMs: 1,
        now: () => {
          tick += 30
          return tick
        },
        read: () => '',
        sleep: async () => {},
      }),
      (err) => err.code === 'timeout',
    )
  })

  it('handles sync/async FakeWebSockets, forbidden methods, timeouts, events, close callbacks, and early errors without unhandled rejections', async () => {
    const unhandled = []
    const onUnhandled = (reason) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const SyncWsNoRemove = makeFakeWebSocket({
        openSync: true,
        includeRemoveListener: false,
        responder: (req, sock) => {
          setTimeout(() => {
            if (req.method === 'Fail.Method') {
              sock.emit('message', { data: JSON.stringify({ id: req.id, error: { code: -32000, message: 'boom' } }) })
            } else if (req.method !== 'Hang.Method') {
              sock.emit('message', { data: JSON.stringify({ id: req.id, result: { ok: req.method, sessionId: req.sessionId ?? null } }) })
            }
          }, 0)
        },
      })

      const seenKinds = []
      const client = createLoopbackCdpClient('ws://127.0.0.1:9555/devtools/browser/sync', {
        WebSocketImpl: SyncWsNoRemove,
        forbiddenMethods: ['Runtime.enable'],
        defaultTimeoutMs: 50,
        createError: (kind, message, detail) => {
          seenKinds.push(kind)
          return Object.assign(new Error(message), { kind, detail })
        },
      })
      await client.open()
      const res = await client.send('Browser.getVersion', { a: 1 }, 'sess-1')
      assert.deepEqual(res, { ok: 'Browser.getVersion', sessionId: 'sess-1' })

      const events = []
      const off = client.on('Page.loadEventFired', (payload) => events.push(payload))
      client.ws.emit('message', { data: JSON.stringify({ method: 'Page.loadEventFired', params: { timestamp: 1 } }) })
      assert.equal(events.length, 1)
      off()
      client.ws.emit('message', { data: JSON.stringify({ method: 'Page.loadEventFired', params: { timestamp: 2 } }) })
      assert.equal(events.length, 1)

      await assert.rejects(() => client.send('Runtime.enable', {}), (err) => err.kind === 'forbidden-method')
      await assert.rejects(() => client.send('Fail.Method', {}), (err) => err.kind === 'protocol-error' && err.detail.protocolCode === -32000)
      await assert.rejects(() => client.send('Hang.Method', {}, undefined, 20), (err) => err.kind === 'timeout')

      const closedReasons = []
      client.onClose((reason) => closedReasons.push(reason))
      client.close('manual shutdown')
      assert.deepEqual(closedReasons, ['manual shutdown'])
      await assert.rejects(() => client.open(), (err) => err.kind === 'closed')

      // Late onClose after close invokes synchronously with stored closeReason.
      client.onClose((reason) => closedReasons.push(`late:${reason}`))
      assert.deepEqual(closedReasons, ['manual shutdown', 'late:manual shutdown'])

      // Error event emitted asynchronously before open() is stored cleanly and rejected on open().
      const FailOpenWs = makeFakeWebSocket({ emitErrorImmediately: true })
      const failingClient = createLoopbackCdpClient('ws://127.0.0.1:9666/devtools/browser/fail', {
        WebSocketImpl: FailOpenWs,
      })
      await new Promise((r) => setTimeout(r, 20))
      await assert.rejects(() => failingClient.open(), (err) => err.code === 'open-failed')

      await new Promise((r) => setTimeout(r, 20))
      assert.equal(unhandled.length, 0)
      assert.ok(seenKinds.includes('forbidden-method'))
      assert.ok(seenKinds.includes('protocol-error'))
      assert.ok(seenKinds.includes('timeout'))
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
