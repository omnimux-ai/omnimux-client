import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { PassThrough } from 'node:stream'
import {
  attachPage,
  browserArgs,
  createEphemeralPublicProxy,
  isSafeBrowserRequestUrl,
} from './cdp-client.js'

function createFakeSocket(onSend) {
  const listeners = new Map()
  const sent = []
  return {
    readyState: 1,
    sent,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    send(raw) {
      const msg = JSON.parse(raw)
      sent.push(msg)
      if (typeof onSend === 'function') onSend(msg, this)
      if (msg.id) {
        let result = {}
        if (msg.method === 'Target.createTarget') result = { targetId: 't-1' }
        else if (msg.method === 'Target.attachToTarget') result = { sessionId: 's-1' }
        queueMicrotask(() => {
          this.emit('message', { data: JSON.stringify({ id: msg.id, result }) })
        })
      }
    },
    emit(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
    close() {},
  }
}

function sendProxyHttp(proxyPort, targetUrl) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: proxyPort,
      method: 'GET',
      path: targetUrl,
      headers: { host: new URL(targetUrl).host },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

function sendProxyConnect(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const sock = netConnect({ host: '127.0.0.1', port: proxyPort }, () => {
      sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    const chunks = []
    sock.on('data', (c) => {
      chunks.push(c)
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.includes('\r\n\r\n')) {
        sock.end()
        resolve(text)
      }
    })
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    sock.on('error', reject)
  })
}

describe('omnimux-products CDP Fetch interception & IP-pinned proxy SSRF hardening (#367)', () => {
  it('blocks loopback, private, metadata, file://, credentials, and DNS-rebound URLs in isSafeBrowserRequestUrl', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    const privateDns = async () => [{ address: '127.0.0.1', family: 4 }]

    assert.equal(await isSafeBrowserRequestUrl('https://example.com/landing', publicDns), true)
    assert.equal(await isSafeBrowserRequestUrl('about:blank', publicDns), true)
    assert.equal(await isSafeBrowserRequestUrl('data:image/png;base64,AAAA', publicDns), true)

    for (const blocked of [
      'http://127.0.0.1:64245/api/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'http://198.18.0.1/bench',
      'http://[::1]/local',
      'http://[::ffff:127.0.0.1]/local',
      'http://[fe80::1]/link-local',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://0177.0.0.1/',
      'http://localhost../',
      'file:///etc/passwd',
      'chrome://settings',
      'https://user:pass@example.com/',
    ]) {
      assert.equal(await isSafeBrowserRequestUrl(blocked, publicDns), false, `expected ${blocked} to be blocked`)
    }
    assert.equal(await isSafeBrowserRequestUrl('https://rebind.example.com/', privateDns), false)
  })

  it('configures browserArgs with proxy, <-loopback> bypass override, QUIC disabled, and host-resolver-rules', () => {
    const args = browserArgs('/tmp/profile', { proxyServer: 'http://127.0.0.1:41234' })
    assert.ok(args.includes('--proxy-server=http://127.0.0.1:41234'))
    assert.ok(args.includes('--proxy-bypass-list=<-loopback>'))
    assert.ok(args.includes('--disable-quic'))
    assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'))
  })

  it('ephemeral public proxy blocks HTTP and CONNECT to loopback/metadata/DNS-rebound targets and pins public IPs', async () => {
    const dialedTcp = []
    const dialedHttp = []
    const resolver = async (host) => {
      if (host === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }]
      if (host === 'rebind.example.com') return [{ address: '169.254.169.254', family: 4 }]
      return [{ address: '127.0.0.1', family: 4 }]
    }
    const connectImpl = (opts) => {
      dialedTcp.push({ host: opts.host, port: opts.port, family: opts.family })
      const fake = new PassThrough()
      queueMicrotask(() => {
        fake.emit('connect')
        fake.end('TUNNEL-OK')
      })
      return fake
    }
    const httpRequestImpl = (opts, onResponse) => {
      dialedHttp.push({ host: opts.host, port: opts.port, headersHost: opts.headers?.host })
      const req = new EventEmitter()
      req.end = () => {
        const res = new PassThrough()
        res.statusCode = 200
        res.headers = { 'content-type': 'text/plain' }
        onResponse(res)
        res.end('PUBLIC-OK')
      }
      req.write = () => true
      req.destroy = () => {}
      return req
    }

    const proxy = await createEphemeralPublicProxy({ resolver, connectImpl, httpRequestImpl })
    try {
      for (const badUrl of [
        'http://127.0.0.1:64245/internal',
        'http://169.254.169.254/latest/meta-data/',
        'http://rebind.example.com/secret',
      ]) {
        const res = await sendProxyHttp(proxy.port, badUrl)
        assert.equal(res.status, 403, `expected HTTP 403 for ${badUrl}`)
      }
      assert.equal(dialedHttp.length, 0, 'blocked HTTP targets must never open upstream sockets')

      for (const badAuthority of [
        '127.0.0.1:443',
        '[::1]:443',
        '169.254.169.254:80',
        'rebind.example.com:443',
      ]) {
        const head = await sendProxyConnect(proxy.port, badAuthority)
        assert.match(head, /^HTTP\/1\.1 403 Forbidden/i, `expected CONNECT 403 for ${badAuthority}`)
      }
      assert.equal(dialedTcp.length, 0, 'blocked CONNECT targets must never open upstream TCP sockets')

      // Public HTTP target dials the pinned IP directly
      const okHttp = await sendProxyHttp(proxy.port, 'http://public.example.com/page')
      assert.equal(okHttp.status, 200)
      assert.equal(okHttp.body, 'PUBLIC-OK')
      assert.deepEqual(dialedHttp, [{ host: '93.184.216.34', port: 80, headersHost: 'public.example.com' }])

      // Public CONNECT target (HTTPS / WSS) dials the pinned IP directly
      const okConnect = await sendProxyConnect(proxy.port, 'public.example.com:443')
      assert.match(okConnect, /^HTTP\/1\.1 200 Connection Established/i)
      assert.deepEqual(dialedTcp, [{ host: '93.184.216.34', port: 443, family: 4 }])
    } finally {
      await proxy.close()
    }
  })

  it('registers Fetch.requestPaused before Fetch.enable and auto-attaches Fetch guard on child targets', async () => {
    let earlyPausedEmitted = false
    const ws = createFakeSocket((msg, sock) => {
      // Simulate an immediate Fetch.requestPaused event arriving during the Fetch.enable roundtrip.
      if (msg.method === 'Fetch.enable' && msg.sessionId === 's-1' && !earlyPausedEmitted) {
        earlyPausedEmitted = true
        sock.emit('message', {
          data: JSON.stringify({
            method: 'Fetch.requestPaused',
            sessionId: 's-1',
            params: { requestId: 'req-early', request: { url: 'http://127.0.0.1:64245/early' } },
          }),
        })
      }
    })
    const resolver = async (host) => {
      if (host === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }]
      if (host === 'rebind.example.com') return [{ address: '169.254.169.254', family: 4 }]
      return [{ address: '10.0.0.8', family: 4 }]
    }
    const page = await attachPage(
      { webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/test' },
      { kind: 'desktop', width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
      { socketFactory: () => ws, resolver },
    )

    assert.ok(ws.sent.some((m) => m.method === 'Fetch.enable' && m.sessionId === 's-1'))
    assert.ok(ws.sent.some((m) => m.method === 'Target.setAutoAttach' && m.sessionId === 's-1'))

    // Simulate a child target (OOPIF / popup / worker) attaching with waitingForDebugger=true
    ws.emit('message', {
      data: JSON.stringify({
        method: 'Target.attachedToTarget',
        params: { sessionId: 's-child', waitingForDebugger: true, targetInfo: { type: 'iframe' } },
      }),
    })
    await new Promise((r) => setTimeout(r, 20))

    assert.ok(ws.sent.some((m) => m.method === 'Fetch.enable' && m.sessionId === 's-child'))
    assert.ok(ws.sent.some((m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === 's-child'))

    ws.emit('message', {
      data: JSON.stringify({
        method: 'Fetch.requestPaused',
        sessionId: 's-child',
        params: { requestId: 'req-child-file', request: { url: 'file:///etc/passwd' } },
      }),
    })
    ws.emit('message', {
      data: JSON.stringify({
        method: 'Fetch.requestPaused',
        sessionId: 's-1',
        params: { requestId: 'req-rebind', request: { url: 'https://rebind.example.com/meta' } },
      }),
    })
    ws.emit('message', {
      data: JSON.stringify({
        method: 'Fetch.requestPaused',
        sessionId: 's-1',
        params: { requestId: 'req-public', request: { url: 'https://public.example.com/app.js' } },
      }),
    })

    await new Promise((r) => setTimeout(r, 30))

    assert.ok(
      ws.sent.some((m) => m.method === 'Fetch.failRequest' && m.sessionId === 's-1' && m.params?.requestId === 'req-early' && m.params?.errorReason === 'BlockedByClient'),
      'early paused request arriving during Fetch.enable must be intercepted',
    )
    assert.ok(
      ws.sent.some((m) => m.method === 'Fetch.failRequest' && m.sessionId === 's-child' && m.params?.requestId === 'req-child-file' && m.params?.errorReason === 'BlockedByClient'),
      'child target file:// request must fail with BlockedByClient',
    )
    assert.ok(
      ws.sent.some((m) => m.method === 'Fetch.failRequest' && m.sessionId === 's-1' && m.params?.requestId === 'req-rebind' && m.params?.errorReason === 'BlockedByClient'),
      'DNS-rebound request must fail with BlockedByClient',
    )
    assert.ok(
      ws.sent.some((m) => m.method === 'Fetch.continueRequest' && m.sessionId === 's-1' && m.params?.requestId === 'req-public'),
      'public subrequest must continue',
    )

    await page.close()
  })

  it('blocks non-standard ports across isSafeBrowserRequestUrl, HTTP proxy, and CONNECT tunnel', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    assert.equal(await isSafeBrowserRequestUrl('https://example.com/', publicDns), true)
    assert.equal(await isSafeBrowserRequestUrl('https://example.com:443/app', publicDns), true)
    assert.equal(await isSafeBrowserRequestUrl('http://example.com:80/app', publicDns), true)
    for (const bad of [
      'https://example.com:8443/app',
      'http://example.com:8080/app',
      'http://example.com:443/app',
      'https://example.com:80/app',
      'wss://example.com:9222/devtools',
    ]) {
      assert.equal(await isSafeBrowserRequestUrl(bad, publicDns), false, `expected ${bad} to be rejected`)
    }

    let httpDialed = 0
    let connectDialed = 0
    const proxy = await createEphemeralPublicProxy({
      resolver: publicDns,
      httpRequestImpl: () => {
        httpDialed += 1
        return new EventEmitter()
      },
      connectImpl: () => {
        connectDialed += 1
        return new PassThrough()
      },
    })
    try {
      const proxyPort = Number(new URL(proxy.url).port)
      const httpDeny = await new Promise((resolve, reject) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port: proxyPort,
          method: 'GET',
          path: 'http://example.com:8080/secret',
        }, (res) => {
          res.resume()
          resolve(res.statusCode)
        })
        req.on('error', reject)
        req.end()
      })
      assert.equal(httpDeny, 403)
      assert.equal(httpDialed, 0)

      const connectDeny = await new Promise((resolve, reject) => {
        const sock = netConnect(proxyPort, '127.0.0.1', () => {
          sock.write('CONNECT example.com:6379 HTTP/1.1\r\nHost: example.com:6379\r\n\r\n')
        })
        let buf = ''
        sock.on('data', (chunk) => {
          buf += chunk.toString('utf8')
          if (buf.includes('\r\n\r\n')) {
            sock.destroy()
            resolve(buf)
          }
        })
        sock.on('error', reject)
      })
      assert.match(String(connectDeny), /^HTTP\/1\.1 403 Forbidden/)
      assert.equal(connectDialed, 0)
    } finally {
      await proxy.close()
    }
  })

  it('allows HTTPS/WSS/CONNECT:443 fake-IP only when opted in while keeping HTTP/literal/internal/mixed blocked', async () => {
    const fakeDns = async (host) => {
      if (host === 'mixed.example.com') {
        return [{ address: '198.18.56.154', family: 4 }, { address: '127.0.0.1', family: 4 }]
      }
      return [{ address: '198.18.56.154', family: 4 }]
    }

    // Default remains fail-closed.
    assert.equal(await isSafeBrowserRequestUrl('https://brand.example.com/', fakeDns), false)

    // Opt-in allows HTTPS/WSS multi-label public domains only.
    assert.equal(
      await isSafeBrowserRequestUrl('https://brand.example.com/', fakeDns, { allowHttpsSyntheticProxy: true }),
      true,
    )
    assert.equal(
      await isSafeBrowserRequestUrl('wss://ws.brand.example.com/live', fakeDns, { allowHttpsSyntheticProxy: true }),
      true,
    )
    for (const denied of [
      'http://brand.example.com/',
      'ws://ws.brand.example.com/',
      'https://198.18.56.154/',
      'https://nas.local/',
      'https://intranet.corp/',
      'https://mixed.example.com/',
    ]) {
      assert.equal(
        await isSafeBrowserRequestUrl(denied, fakeDns, { allowHttpsSyntheticProxy: true }),
        false,
        `expected blocked with fake-IP opt-in: ${denied}`,
      )
    }

    const dialedTcp = []
    const proxy = await createEphemeralPublicProxy({
      resolver: fakeDns,
      allowHttpsSyntheticProxy: true,
      connectImpl: (opts) => {
        dialedTcp.push({ host: opts.host, port: opts.port })
        const fake = new PassThrough()
        queueMicrotask(() => { fake.emit('connect'); fake.end('FAKEIP-OK') })
        return fake
      },
      httpRequestImpl: () => assert.fail('plain HTTP must never dial fake IP'),
    })
    try {
      const okConnect = await sendProxyConnect(proxy.port, 'brand.example.com:443')
      assert.match(okConnect, /^HTTP\/1\.1 200 Connection Established/i)
      assert.deepEqual(dialedTcp, [{ host: '198.18.56.154', port: 443 }])

      for (const badAuth of ['brand.example.com:80', '198.18.56.154:443', 'nas.local:443', 'mixed.example.com:443']) {
        const res = await sendProxyConnect(proxy.port, badAuth)
        assert.match(res, /^HTTP\/1\.1 403 Forbidden/i, `expected CONNECT 403 for ${badAuth}`)
      }
      const httpRes = await sendProxyHttp(proxy.port, 'http://brand.example.com/page')
      assert.equal(httpRes.status, 403)
    } finally {
      await proxy.close()
    }
  })

  it('forwards public HTTP and CONNECT:443 through upstream proxyEnv while still rejecting private/metadata targets', async () => {
    const upstreamCalls = []
    const upstream = createHttpServer((req, res) => {
      upstreamCalls.push(`HTTP ${req.url} auth=${req.headers['proxy-authorization'] || 'none'}`)
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('UPSTREAM-HTTP-OK')
    })
    upstream.on('connect', (req, sock) => {
      upstreamCalls.push(`CONNECT ${req.url} auth=${req.headers['proxy-authorization'] || 'none'}`)
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      sock.end('TUNNELED')
    })
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const upstreamPort = upstream.address().port
    const expectedAuth = `Basic ${Buffer.from('u:p').toString('base64')}`

    const proxy = await createEphemeralPublicProxy({
      proxyEnv: {
        http_proxy: `http://u:p@127.0.0.1:${upstreamPort}`,
        https_proxy: `http://u:p@127.0.0.1:${upstreamPort}`,
      },
      resolver: async () => [{ address: '127.0.0.1', family: 4 }],
    })
    try {
      const httpOk = await sendProxyHttp(proxy.port, 'http://public.example.com/x')
      assert.equal(httpOk.status, 200)
      assert.equal(httpOk.body, 'UPSTREAM-HTTP-OK')

      const connectOk = await sendProxyConnect(proxy.port, 'public.example.com:443')
      assert.match(connectOk, /^HTTP\/1\.1 200 Connection Established/i)

      for (const bad of ['http://127.0.0.1/secret', 'http://169.254.169.254/latest/meta-data/', 'http://nas.local/a']) {
        assert.equal((await sendProxyHttp(proxy.port, bad)).status, 403, bad)
      }
      for (const bad of ['127.0.0.1:443', '169.254.169.254:443', 'nas.local:443']) {
        assert.match(await sendProxyConnect(proxy.port, bad), /^HTTP\/1\.1 403 Forbidden/i, bad)
      }
      assert.deepEqual(upstreamCalls, [
        `HTTP http://public.example.com/x auth=${expectedAuth}`,
        `CONNECT public.example.com:443 auth=${expectedAuth}`,
      ])
    } finally {
      await proxy.close()
      upstream.closeAllConnections?.()
      await new Promise((resolve) => upstream.close(resolve))
    }
  })

  it('fails closed on SOCKS or malformed proxyEnv without falling back to direct egress', async () => {
    const socksEnv = {
      http_proxy: 'socks5://127.0.0.1:7891',
      https_proxy: 'socks5://127.0.0.1:7891',
    }
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]
    assert.equal(await isSafeBrowserRequestUrl('https://public.example.com/', publicDns, { proxyEnv: socksEnv }), false)
    assert.equal(await isSafeBrowserRequestUrl('http://public.example.com/', publicDns, { proxyEnv: socksEnv }), false)

    const proxy = await createEphemeralPublicProxy({
      proxyEnv: socksEnv,
      resolver: async () => assert.fail('unsupported proxy must not fall back to direct DNS'),
      httpRequestImpl: () => assert.fail('unsupported proxy must not dial direct HTTP'),
      connectImpl: () => assert.fail('unsupported proxy must not dial direct TCP'),
    })
    try {
      assert.equal((await sendProxyHttp(proxy.port, 'http://public.example.com/x')).status, 403)
      assert.match(await sendProxyConnect(proxy.port, 'public.example.com:443'), /^HTTP\/1\.1 403 Forbidden/i)
    } finally {
      await proxy.close()
    }
  })
})
