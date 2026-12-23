import { createServer, type Server } from 'node:http'
import { createServer as netCreateServer, connect as netConnect, type AddressInfo, type Server as NetServer, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { createServer as tlsCreateServer, getCACertificates, setDefaultCACertificates, type Server as TlsServer } from 'node:tls'
import { generate } from 'selfsigned'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRouteDispatcher, installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import {
  buildDesktopProxyOverlay,
  desktopProxyEnvLookup,
  type DesktopProxyEnvLookup,
  type DesktopSystemProxyProbe,
} from '../../src/system-proxy-core.ts'

/**
 * End-to-end proof that a synthesized overlay actually moves bytes.
 *
 * The unit tests cover what the overlay should contain; this covers the part no assertion about a
 * record can reach. Three undici copies coexist in this application -- the one nested inside
 * `@deepseek-ai/dsh-http-proxy`, the hoisted one, and Electron's built-in -- and they share a
 * dispatcher only because `setGlobalDispatcher` writes a versioned well-known symbol. Nothing
 * declares that agreement, so an undici upgrade could end it silently while every unit test stays
 * green. A request that visibly arrives at a real socket is the only thing that would notice.
 */

let seen: string[] = []
let proxy: Server
let proxyUrl: string

beforeAll(async () => {
  proxy = createServer((request, response) => {
    seen.push(`REQ ${request.url ?? ''}`)
    response.writeHead(502)
    response.end('fake-proxy')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url ?? ''}`)
    socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    socket.end()
  })
  const address = await new Promise<AddressInfo>(resolve => {
    proxy.listen(0, '127.0.0.1', () => { resolve(proxy.address() as AddressInfo) })
  })
  proxyUrl = `http://127.0.0.1:${String(address.port)}`
})

afterAll(async () => {
  await new Promise<void>(resolve => { proxy.close(() => { resolve() }) })
})

beforeEach(() => {
  // A developer machine that genuinely has a proxy would otherwise decide these assertions.
  for (const name of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY',
    'no_proxy', 'NO_PROXY']) {
    vi.stubEnv(name, '')
  }
  seen = []
})

afterEach(() => { vi.unstubAllEnvs() })

/** An empty launch environment, standing in for a user who exported nothing. */
function noEnv(): DesktopProxyEnvLookup {
  return { get: () => undefined }
}

/**
 * Install the policy the supervisor would install, run one request, then take it back down.
 *
 * Disposal is not optional: the installation mutates `process.env` and the process-global undici
 * dispatcher, so a leak here would silently decide a later test file's result.
 */
async function observe(
  env: DesktopProxyEnvLookup,
  probe: DesktopSystemProxyProbe,
  lanAddresses: readonly string[],
  run: () => Promise<unknown>,
): Promise<string[]> {
  seen = []
  const resolution = buildDesktopProxyOverlay({ env, probe, lanAddresses })
  const dispose = await installProxyFromEnvironment(
    desktopProxyEnvLookup(env, resolution.overlay),
    () => undefined,
  )
  try {
    await run().catch(() => undefined)
  } finally {
    await dispose()
  }
  return seen
}

/** Request a host that cannot resolve, so only the proxy can ever see it. */
async function fetchAway(url: string): Promise<void> {
  await fetch(url, { signal: AbortSignal.timeout(2_000) })
}

describe('system proxy egress', () => {
  it.each(['direct', 'proxied'] as const)('cancels only retired %s requests after owner teardown', async mode => {
    const local = createServer((_request, response) => {
      response.writeHead(200)
      response.write('partial')
    })
    const address = await new Promise<AddressInfo>(resolve => {
      local.listen(0, '127.0.0.1', () => resolve(local.address() as AddressInfo))
    })
    const url = `http://127.0.0.1:${address.port}/`
    const env = mode === 'direct' ? noEnv() : {
      get: (key: string) => key === 'HTTP_PROXY' ? { value: url } : undefined,
    }
    const outer = await installProxyFromEnvironment(noEnv(), () => {})
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const original = await fetch(url)
      const dispose = await installProxyFromEnvironment(env, () => {})
      const pending = await fetch(mode === 'direct' ? url : 'http://example.invalid/probe')
      const outcome = pending.text().then(() => 'finished', () => 'cancelled')
      const closed = dispose(true).then(() => outcome)
      const timedOut = new Promise<string>(resolve => {
        deadline = setTimeout(() => resolve('still waiting'), 1500)
      })
      expect(await Promise.race([closed, timedOut])).toBe('cancelled')
      await original.body?.cancel()
      const restored = await fetch(url)
      await restored.body?.cancel()
    } finally {
      clearTimeout(deadline)
      local.closeAllConnections()
      await new Promise<void>(resolve => local.close(() => resolve()))
      await outer()
    }
  })

  it('waits for a pending response by default', async () => {
    const local = createServer((_request, response) => {
      response.write('first')
      setTimeout(() => response.end('second'), 100)
    })
    const address = await new Promise<AddressInfo>(resolve => {
      local.listen(0, '127.0.0.1', () => resolve(local.address() as AddressInfo))
    })
    const dispose = await installProxyFromEnvironment(noEnv(), () => {})
    try {
      const pending = await fetch(`http://127.0.0.1:${address.port}/`)
      const [body] = await Promise.all([pending.text(), dispose()])
      expect(body).toBe('firstsecond')
    } finally {
      local.closeAllConnections()
      await new Promise<void>(resolve => local.close(() => resolve()))
    }
  })

  it('sends an HTTPS request through the proxy the system configuration named', async () => {
    const observed = await observe(noEnv(), { http: proxyUrl, https: proxyUrl }, [],
      () => fetchAway('https://example.invalid/'))

    expect(observed).toContain('CONNECT example.invalid:443')
  })

  it('sends a plain HTTP request through the same proxy', async () => {
    const observed = await observe(noEnv(), { http: proxyUrl, https: proxyUrl }, [],
      () => fetchAway('http://example.invalid/probe'))

    expect(observed).toContain('REQ http://example.invalid/probe')
  })

  it('leaves loopback off the proxy, so a local server stays reachable', async () => {
    const observed = await observe(noEnv(), { http: proxyUrl, https: proxyUrl }, [],
      () => fetchAway('http://127.0.0.1:1/'))

    expect(observed).toEqual([])
  })

  it("leaves this machine's own LAN address off the proxy", async () => {
    const observed = await observe(noEnv(), { http: proxyUrl, https: proxyUrl }, ['192.168.77.7'],
      () => fetchAway('http://192.168.77.7:1/'))

    expect(observed).toEqual([])
  })

  it('uses the proxy the user exported and ignores the system one', async () => {
    const exported: DesktopProxyEnvLookup = {
      get: name => (name === 'HTTP_PROXY' || name === 'HTTPS_PROXY' ? { value: proxyUrl } : undefined),
    }
    const observed = await observe(exported, { http: 'http://127.0.0.1:9/', https: 'http://127.0.0.1:9/' }, [],
      () => fetchAway('https://example.invalid/'))

    expect(observed).toContain('CONNECT example.invalid:443')
  })

  it('connects directly when the machine has no proxy', async () => {
    const observed = await observe(noEnv(), {}, [], () => fetchAway('https://example.invalid/'))

    expect(observed).toEqual([])
  })
})

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

function closeServer(server: Server | NetServer | TlsServer): Promise<void> {
  return new Promise(resolve => { server.close(() => { resolve() }) })
}

/**
 * Minimal HTTP/1.1 keep-alive handler that intentionally omits `Keep-Alive: timeout=...`.
 * Node's `http.Server` emits that header automatically, which overrides undici's client-side
 * `keepAliveTimeout` default; omitting it matches origins where the client timeout governs reuse.
 */
function attachKeepAliveHttp1Handler(socket: Socket): void {
  let buffered = ''
  socket.on('error', () => {})
  socket.on('data', chunk => {
    buffered += chunk.toString('latin1')
    while (true) {
      const endOfHeaders = buffered.indexOf('\r\n\r\n')
      if (endOfHeaders === -1) return
      buffered = buffered.slice(endOfHeaders + 4)
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 2\r\n\r\nok')
    }
  })
}

function proxyEnvLookup(url: string): DesktopProxyEnvLookup {
  return {
    get: name => (name === 'http_proxy' || name === 'HTTP_PROXY' || name === 'https_proxy' || name === 'HTTPS_PROXY'
      ? { value: url }
      : undefined),
  }
}

describe('dsh-http-proxy connectTimeout and keepAliveTimeout defaults and overrides', () => {
  const originalCas = getCACertificates('default')
  const keepAliveHost = 'proxy-keepalive.invalid'
  let httpsServer: TlsServer
  let httpsPort = 0
  let tlsConnections = 0
  let httpServer: NetServer
  let httpOrigin = ''
  let httpConnections = 0
  let tunnelProxy: Server
  let tunnelProxyUrl = ''
  let tunnelConnects = 0
  let stallProxy: Server
  let stallProxyUrl = ''
  let stallDelayMs = 0
  const activeSockets = new Set<Duplex>()
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>()

  function trackSocket(socket: Duplex): void {
    activeSockets.add(socket)
    socket.once('close', () => { activeSockets.delete(socket) })
  }

  beforeAll(async () => {
    const ca = await generate([{ name: 'commonName', value: 'dsh-http-proxy test root' }], {
      algorithm: 'sha256',
      keyType: 'ec',
      extensions: [
        { name: 'basicConstraints', cA: true, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
      ],
    })
    const leaf = await generate([{ name: 'commonName', value: keepAliveHost }], {
      algorithm: 'sha256',
      keyType: 'ec',
      ca: { key: ca.private, cert: ca.cert },
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true, critical: true },
        {
          name: 'subjectAltName',
          altNames: [{ type: 2, value: keepAliveHost }],
        },
      ],
    })
    setDefaultCACertificates([...originalCas, ca.cert])

    httpsServer = tlsCreateServer({ key: leaf.private, cert: leaf.cert }, socket => {
      tlsConnections += 1
      trackSocket(socket)
      attachKeepAliveHttp1Handler(socket)
    })
    httpsPort = await new Promise<number>(resolve => {
      httpsServer.listen(0, '127.0.0.1', () => { resolve((httpsServer.address() as AddressInfo).port) })
    })

    httpServer = netCreateServer(socket => {
      httpConnections += 1
      trackSocket(socket)
      attachKeepAliveHttp1Handler(socket)
    })
    const httpPort = await new Promise<number>(resolve => {
      httpServer.listen(0, '127.0.0.1', () => { resolve((httpServer.address() as AddressInfo).port) })
    })
    httpOrigin = `http://127.0.0.1:${String(httpPort)}`

    tunnelProxy = createServer((_req, res) => {
      res.writeHead(502)
      res.end()
    })
    tunnelProxy.on('connect', (req, clientSocket, head) => {
      tunnelConnects += 1
      trackSocket(clientSocket)
      clientSocket.on('error', () => {})
      if (req.url !== `${keepAliveHost}:443`) {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n')
        clientSocket.end()
        return
      }
      const upstream = netConnect(httpsPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      trackSocket(upstream)
      upstream.on('error', () => { clientSocket.destroy() })
      clientSocket.once('close', () => { upstream.destroy() })
    })
    const tunnelPort = await new Promise<number>(resolve => {
      tunnelProxy.listen(0, '127.0.0.1', () => { resolve((tunnelProxy.address() as AddressInfo).port) })
    })
    tunnelProxyUrl = `http://127.0.0.1:${String(tunnelPort)}`

    stallProxy = createServer((_req, res) => {
      res.writeHead(502)
      res.end()
    })
    stallProxy.on('connect', (_req, clientSocket) => {
      trackSocket(clientSocket)
      clientSocket.on('error', () => {})
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (stallDelayMs > 0) {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer)
          clientSocket.destroy()
        }, stallDelayMs)
        pendingTimers.add(timer)
        clientSocket.once('close', () => {
          clearTimeout(timer)
          pendingTimers.delete(timer)
        })
      }
    })
    const stallPort = await new Promise<number>(resolve => {
      stallProxy.listen(0, '127.0.0.1', () => { resolve((stallProxy.address() as AddressInfo).port) })
    })
    stallProxyUrl = `http://127.0.0.1:${String(stallPort)}`
  })

  beforeEach(() => {
    for (const name of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY',
      'no_proxy', 'NO_PROXY']) {
      vi.stubEnv(name, '')
    }
    tlsConnections = 0
    httpConnections = 0
    tunnelConnects = 0
    stallDelayMs = 0
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers.clear()
    for (const socket of activeSockets) socket.destroy()
    activeSockets.clear()
  })

  afterAll(async () => {
    setDefaultCACertificates(originalCas)
    await Promise.all([
      closeServer(httpsServer),
      closeServer(httpServer),
      closeServer(tunnelProxy),
      closeServer(stallProxy),
    ])
  })

  it('keeps proxied HTTPS connections alive beyond undici\'s 4s default', async () => {
    const dispose = await installProxyFromEnvironment(proxyEnvLookup(tunnelProxyUrl), () => undefined)
    try {
      const first = await fetch(`https://${keepAliveHost}/`)
      expect(first.headers.get('keep-alive')).toBeNull()
      expect(await first.text()).toBe('ok')
      await sleep(4_600)
      const second = await fetch(`https://${keepAliveHost}/`)
      expect(await second.text()).toBe('ok')
      expect(tunnelConnects).toBe(1)
      expect(tlsConnections).toBe(1)
    } finally {
      await dispose()
    }
  }, 15_000)

  it('honors an explicit keepAliveTimeout override on proxied HTTPS connections', async () => {
    const dispose = await installProxyFromEnvironment(
      proxyEnvLookup(tunnelProxyUrl),
      () => undefined,
      { keepAliveTimeout: 150 },
    )
    try {
      const first = await fetch(`https://${keepAliveHost}/`)
      expect(await first.text()).toBe('ok')
      await sleep(350)
      const second = await fetch(`https://${keepAliveHost}/`)
      expect(await second.text()).toBe('ok')
      expect(tunnelConnects).toBe(2)
      expect(tlsConnections).toBe(2)
    } finally {
      await dispose()
    }
  })

  it('keeps direct HTTP connections alive beyond undici\'s 4s default', async () => {
    const dispose = await installProxyFromEnvironment(noEnv(), () => undefined)
    try {
      const first = await fetch(`${httpOrigin}/`)
      expect(first.headers.get('keep-alive')).toBeNull()
      expect(await first.text()).toBe('ok')
      await sleep(4_600)
      const second = await fetch(`${httpOrigin}/`)
      expect(await second.text()).toBe('ok')
      expect(httpConnections).toBe(1)
    } finally {
      await dispose()
    }
  }, 15_000)

  it('honors an explicit keepAliveTimeout override on direct HTTP connections', async () => {
    const dispose = await installProxyFromEnvironment(
      noEnv(),
      () => undefined,
      { keepAliveTimeout: 150 },
    )
    try {
      const first = await fetch(`${httpOrigin}/`)
      expect(await first.text()).toBe('ok')
      await sleep(350)
      const second = await fetch(`${httpOrigin}/`)
      expect(await second.text()).toBe('ok')
      expect(httpConnections).toBe(2)
    } finally {
      await dispose()
    }
  })

  it('honors an explicit connectTimeout override on proxied TLS handshakes', async () => {
    const dispose = await installProxyFromEnvironment(
      proxyEnvLookup(stallProxyUrl),
      () => undefined,
      { connectTimeout: 150 },
    )
    try {
      const started = Date.now()
      const error = await fetch('https://example.invalid/').then(() => undefined, cause => cause as Error & { cause?: { code?: string; message?: string } })
      const elapsed = Date.now() - started
      expect(error).toBeDefined()
      expect(elapsed).toBeLessThan(2_000)
      expect(error?.cause?.code).toBe('UND_ERR_CONNECT_TIMEOUT')
      expect(error?.cause?.message).toContain('timeout: 150ms')
    } finally {
      await dispose()
    }
  })

  it('waits past undici\'s 10s connectTimeout default on proxied TLS handshakes', async () => {
    stallDelayMs = 10_600
    const dispose = await installProxyFromEnvironment(proxyEnvLookup(stallProxyUrl), () => undefined)
    try {
      const started = Date.now()
      const error = await fetch('https://example.invalid/').then(() => undefined, cause => cause as Error & { cause?: { code?: string; message?: string } })
      const elapsed = Date.now() - started
      expect(error).toBeDefined()
      expect(elapsed).toBeGreaterThanOrEqual(10_200)
      expect(error?.cause?.code).not.toBe('UND_ERR_CONNECT_TIMEOUT')
    } finally {
      await dispose()
    }
  }, 25_000)

  it('honors keepAliveTimeout and connectTimeout overrides in createRouteDispatcher', async () => {
    const direct = await createRouteDispatcher(noEnv(), { keepAliveTimeout: 150 })
    try {
      const first = await direct.request({ origin: httpOrigin, path: '/', method: 'GET' })
      expect(await first.body.text()).toBe('ok')
      await sleep(350)
      const second = await direct.request({ origin: httpOrigin, path: '/', method: 'GET' })
      expect(await second.body.text()).toBe('ok')
      expect(httpConnections).toBe(2)
    } finally {
      await direct.close()
    }

    const proxied = await createRouteDispatcher(proxyEnvLookup(stallProxyUrl), { connectTimeout: 150 })
    try {
      const started = Date.now()
      const error = await proxied.request({ origin: 'https://example.invalid', path: '/', method: 'GET' })
        .then(() => undefined, cause => cause as Error & { code?: string; message?: string })
      const elapsed = Date.now() - started
      expect(error).toBeDefined()
      expect(elapsed).toBeLessThan(2_000)
      expect(error?.code).toBe('UND_ERR_CONNECT_TIMEOUT')
      expect(error?.message).toContain('timeout: 150ms')
    } finally {
      await proxied.close()
    }
  })
})
