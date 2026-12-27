import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createCdpPageSession, createRawCdpClient } from './cdp-session.js'

function makeEventWs() {
  return class FakeEventWs {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.sent = []
      this.readyState = 1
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
          this.listeners.set(
            type,
            (this.listeners.get(type) || []).filter((x) => x !== item),
          )
        }
      }
    }
    emitCdpEvent(method, params, sessionId = 'sess-1') {
      this.emit('message', { data: JSON.stringify({ method, params, sessionId }) })
    }
    send(raw) {
      const req = JSON.parse(raw)
      this.sent.push(req)
      let result = {}
      if (req.method === 'Target.getTargets') {
        result = { targetInfos: [{ targetId: 't1', type: 'page', url: 'https://www.tiktok.com/@creator' }] }
      } else if (req.method === 'Target.attachToTarget') {
        result = { sessionId: 'sess-1' }
      } else if (req.method === 'Network.getResponseBody') {
        const rid = req.params?.requestId
        if (rid === 'req-match-json') {
          result = { body: JSON.stringify({ ok: true, items: [1, 2] }), base64Encoded: false }
        } else if (rid === 'req-match-b64') {
          result = {
            body: Buffer.from(JSON.stringify({ stats: { followerCount: 420 } }), 'utf8').toString('base64'),
            base64Encoded: true,
          }
        } else if (rid === 'req-huge') {
          result = { body: 'x'.repeat(200), base64Encoded: false }
        }
      } else if (req.method === 'Input.dispatchMouseEvent') {
        result = {}
      }
      setTimeout(() => {
        this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
      }, 0)
    }
    close() {
      this.readyState = 3
      this.emit('close', {})
    }
  }
}

describe('CDP passive Network response capture & scrollWindow (zero Runtime.enable)', () => {
  it('captures matching JSON/base64 responses, ignores unmatched URLs/oversize bodies, and never enables Runtime', async () => {
    let instance = null
    const WsClass = class extends makeEventWs() {
      constructor(url) {
        super(url)
        instance = this
      }
    }
    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9666/devtools/browser/b1',
      urlHint: 'tiktok.com',
      WebSocketImpl: WsClass,
      background: true,
    })

    const capture = session.createNetworkCapture({
      urlPatterns: [/\/api\/post\/item_list/i, /\/api\/user\/detail/i],
      maxEntries: 5,
      maxBodyBytes: 120,
    })
    await capture.start()

    // Ignored URL (should never call Network.getResponseBody)
    instance.emitCdpEvent('Network.responseReceived', {
      requestId: 'req-ignored',
      type: 'XHR',
      response: { url: 'https://cdn.example.com/telemetry.js', status: 200, mimeType: 'application/javascript' },
    })
    instance.emitCdpEvent('Network.loadingFinished', { requestId: 'req-ignored' })

    // Ignored wrong session
    instance.emitCdpEvent('Network.responseReceived', {
      requestId: 'req-other-session',
      type: 'XHR',
      response: { url: 'https://www.tiktok.com/api/post/item_list/', status: 200, mimeType: 'application/json' },
    }, 'sess-other')
    instance.emitCdpEvent('Network.loadingFinished', { requestId: 'req-other-session' }, 'sess-other')

    // Matching plain JSON
    instance.emitCdpEvent('Network.responseReceived', {
      requestId: 'req-match-json',
      type: 'XHR',
      response: { url: 'https://www.tiktok.com/api/post/item_list/?count=30', status: 200, mimeType: 'application/json' },
    })
    instance.emitCdpEvent('Network.loadingFinished', { requestId: 'req-match-json' })

    // Matching base64 JSON
    instance.emitCdpEvent('Network.responseReceived', {
      requestId: 'req-match-b64',
      type: 'Fetch',
      response: { url: 'https://www.tiktok.com/api/user/detail/', status: 200, mimeType: 'application/json' },
    })
    instance.emitCdpEvent('Network.loadingFinished', { requestId: 'req-match-b64' })

    // Oversize matching body (dropped safely)
    instance.emitCdpEvent('Network.responseReceived', {
      requestId: 'req-huge',
      type: 'XHR',
      response: { url: 'https://www.tiktok.com/api/post/item_list/?cursor=2', status: 200, mimeType: 'application/json' },
    })
    instance.emitCdpEvent('Network.loadingFinished', { requestId: 'req-huge' })

    const entries = await capture.stop()
    assert.equal(entries.length, 2)
    assert.deepEqual(entries[0].json, { ok: true, items: [1, 2] })
    assert.deepEqual(entries[1].json, { stats: { followerCount: 420 } })

    const methodsSent = instance.sent.map((m) => m.method)
    assert.equal(methodsSent.includes('Runtime.enable'), false, 'MUST NEVER call Runtime.enable')
    assert.ok(methodsSent.includes('Network.enable'))
    assert.ok(methodsSent.includes('Network.disable'))
    const fetchedIds = instance.sent.filter((m) => m.method === 'Network.getResponseBody').map((m) => m.params.requestId)
    assert.equal(fetchedIds.includes('req-ignored'), false)
    assert.equal(fetchedIds.includes('req-other-session'), false)

    await session.scrollWindow({ steps: 2, deltaY: 500, delayMs: 0 })
    const scrollEvents = instance.sent.filter((m) => m.method === 'Input.dispatchMouseEvent')
    assert.ok(scrollEvents.length >= 2, 'scrollWindow should emit inertial humanized wheel frames')
    assert.equal(scrollEvents.reduce((sum, ev) => sum + (ev.params?.deltaY || 0), 0), 1000)

    await session.dispose()
  })
})
