/**
 * A minimal Chrome DevTools Protocol client — four domains, zero dependencies.
 *
 * Playwright and puppeteer would each pull a second browser and hundreds of
 * megabytes of native code into a plugin whose host already ships Chromium.
 * This module speaks CDP over Node's built-in global `WebSocket` instead:
 * `Target.createTarget` → `Target.attachToTarget` → `Emulation.setDeviceMetricsOverride`
 * → `Page.navigate` → `Page.captureScreenshot`.
 *
 * Outbound SSRF defense is enforced at TWO layers:
 * 1. An ephemeral local HTTP/CONNECT proxy bound to `127.0.0.1:0` that
 *    validates every destination host and DNS answer against `isPrivateHost`
 *    and dials ONLY the validated public IP (defeating DNS rebinding,
 *    WebSockets, OOPIFs, Workers, and popups), paired with Chromium's
 *    `--proxy-server`, `--proxy-bypass-list=<-loopback>`, `--disable-quic`,
 *    and `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`.
 * 2. CDP `Fetch.enable` + `Target.setAutoAttach` across the page and child
 *    targets to block non-network schemes (`file://`, `chrome://`, etc.).
 *
 * Every failure is raised as a `CdpError` carrying one of the contract reason
 * codes, so the caller never has to classify a raw protocol error.
 *
 * Spec: `specs/digital-product-website-screenshots.spec.md` §2.1, §4.
 */
import { spawn } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as netConnect, isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildHeadlessChromeArgs,
  createLoopbackCdpClient,
  waitForDevToolsActivePort,
} from '../lib/host-kit.js'
import { isHttpsSyntheticProxyAllowed, isPublicDomainForProxy, resolveEnvProxyForUrl } from './proxy-policy.js'
import { isAllowedConnectPort, isAllowedPublicPort, isPrivateHost, isSyntheticProxyIpv4, normalizeHostname } from './public-host.js'
import {
  CAPTURE_BEYOND_VIEWPORT,
  NAV_TIMEOUT_MS,
  PORT_DISCOVERY_MS,
  SCREENSHOT_REASON,
} from './screenshot-contract.js'

const NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
const INLINE_SAFE_PROTOCOLS = new Set(['data:', 'blob:'])
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
])

/**
 * Resolve a hostname to validated public IP addresses (never private, loopback,
 * link-local, metadata, or non-global IPv6). Returns `null` if unsafe or
 * unresolvable.
 *
 * @param {unknown} rawHost
 * @param {typeof dnsLookup} [resolver]
 * @param {{ allowSyntheticProxy?: boolean }} [opts]
 * @returns {Promise<Array<{ address: string, family: number }> | null>}
 */
export async function resolvePublicAddresses(rawHost, resolver = dnsLookup, opts = {}) {
  const rawText = String(rawHost ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!rawText || rawText.includes('..') || /[\s\u0000-\u001f]/.test(rawText)) return null
  const host = normalizeHostname(rawText)
  if (!host || isPrivateHost(host)) return null
  const literalFamily = isIP(host)
  if (literalFamily !== 0) {
    return [{ address: host, family: literalFamily }]
  }
  const allowSynthetic = opts?.allowSyntheticProxy === true && isPublicDomainForProxy(host)
  try {
    const answers = await resolver(host, { all: true, verbatim: true })
    if (!Array.isArray(answers) || answers.length === 0) return null
    const addresses = []
    for (const entry of answers) {
      const rawAddress = typeof entry === 'string' ? entry : entry?.address
      const address = typeof rawAddress === 'string' ? normalizeHostname(rawAddress) : ''
      const family = address ? isIP(address) : 0
      if (family === 0) return null
      if (isPrivateHost(address)) {
        const fakeIpAllowed = allowSynthetic
          && family === 4
          && typeof rawAddress === 'string'
          && isSyntheticProxyIpv4(rawAddress)
        if (!fakeIpAllowed) return null
      }
      addresses.push({ address, family })
    }
    return addresses
  } catch {
    return null
  }
}

/**
 * Parse a `CONNECT` authority (`host:port` or `[ipv6]:port`).
 * @param {unknown} authority
 * @returns {{ host: string, port: number } | null}
 */
function parseConnectAuthority(authority) {
  const text = String(authority ?? '').trim()
  if (!text || /[\s\u0000-\u001f/@?#\\]/.test(text)) return null
  let host = ''
  let portStr = ''
  if (text.startsWith('[')) {
    const endBracket = text.indexOf(']')
    if (endBracket < 2 || text[endBracket + 1] !== ':') return null
    host = text.slice(1, endBracket)
    portStr = text.slice(endBracket + 2)
  } else {
    const colon = text.lastIndexOf(':')
    if (colon <= 0) return null
    host = text.slice(0, colon)
    portStr = text.slice(colon + 1)
    if (host.includes(':')) return null
  }
  if (!/^\d{1,5}$/.test(portStr)) return null
  const port = Number(portStr)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port }
}

/**
 * Create an ephemeral loopback HTTP/CONNECT proxy that validates destination
 * hosts and DNS answers against `isPrivateHost` and dials ONLY the validated
 * public IP (defeating DNS rebinding, WebSockets, OOPIFs, Workers, and popups).
 *
 * @param {{ resolver?: typeof dnsLookup, connectImpl?: typeof netConnect, httpRequestImpl?: typeof httpRequest, proxyRequestImpl?: typeof httpRequest, allowHttpsSyntheticProxy?: boolean, proxyEnv?: Record<string, string | undefined> | null }} [opts]
 * @returns {Promise<{ port: number, url: string, close: () => Promise<void> }>}
 */
export async function createEphemeralPublicProxy(opts = {}) {
  const resolver = opts.resolver ?? dnsLookup
  const connectImpl = opts.connectImpl ?? netConnect
  const httpRequestImpl = opts.httpRequestImpl ?? httpRequest
  const allowHttpsSyntheticProxy = opts.allowHttpsSyntheticProxy === true
  const proxyEnv = opts.proxyEnv && typeof opts.proxyEnv === 'object' ? opts.proxyEnv : null
  const upstreamProxyReqFor = (proxyUrl) => (
    opts.proxyRequestImpl
    ?? (proxyUrl.protocol === 'https:' ? httpsRequest : httpRequestImpl)
  )
  let closed = false
  /** @type {Set<import('node:net').Socket>} */
  const activeSockets = new Set()
  /** @type {Set<import('node:http').ClientRequest>} */
  const activeUpstreamReqs = new Set()

  const destroyWithWarn = (target, label) => {
    try {
      target?.destroy?.()
    } catch (error) {
      console.warn(`[omnimux-products] proxy ${label} destroy failed:`, messageOf(error))
    }
  }

  const trackSocket = (socket) => {
    if (!socket) return
    if (closed) {
      destroyWithWarn(socket, 'socket')
      return
    }
    activeSockets.add(socket)
    socket.once('close', () => activeSockets.delete(socket))
  }

  const server = createHttpServer((clientReq, clientRes) => {
    trackSocket(clientReq.socket)
    const deny = (status = 403, message = 'Blocked by SSRF policy') => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(status, { 'content-type': 'text/plain', connection: 'close' })
      }
      clientRes.end(message)
    }

    let parsed
    try {
      parsed = new URL(String(clientReq.url ?? ''))
    } catch {
      deny(403)
      return
    }
    if (parsed.protocol !== 'http:' || parsed.username || parsed.password || !isAllowedPublicPort(parsed.protocol, parsed.port)) {
      deny(403)
      return
    }
    const port = parsed.port ? Number(parsed.port) : 80
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      deny(403)
      return
    }

    void (async () => {
      if (closed || clientReq.destroyed || clientReq.socket?.destroyed || clientRes.destroyed) return
      if (isPrivateHost(parsed.hostname)) {
        deny(403)
        return
      }
      const proxyRoute = proxyEnv ? resolveEnvProxyForUrl(parsed, proxyEnv) : { kind: 'direct' }
      if (proxyRoute.kind === 'unsupported') {
        deny(403, 'Unsupported proxy configuration')
        return
      }
      const headers = {}
      for (const [k, v] of Object.entries(clientReq.headers)) {
        if (v === undefined) continue
        if (HOP_BY_HOP_HEADERS.has(k.toLowerCase())) continue
        headers[k] = v
      }
      headers.host = parsed.host
      headers.connection = 'close'

      let upstreamReq
      if (proxyRoute.kind === 'proxy') {
        const proxyUrl = proxyRoute.url
        const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : (proxyUrl.protocol === 'https:' ? 443 : 80)
        const proxyHost = normalizeHostname(proxyUrl.hostname)
        if (proxyRoute.proxyAuthorization) headers['proxy-authorization'] = proxyRoute.proxyAuthorization
        upstreamReq = upstreamProxyReqFor(proxyUrl)({
          host: proxyHost,
          port: proxyPort,
          method: clientReq.method,
          path: parsed.href,
          headers,
          agent: false,
          ...(proxyUrl.protocol === 'https:' && !isIP(proxyHost) ? { servername: proxyHost } : {}),
        }, (upstreamRes) => {
          if (closed || clientRes.destroyed) {
            destroyWithWarn(upstreamRes, 'upstream response')
            return
          }
          trackSocket(upstreamRes.socket)
          const resHeaders = {}
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v !== undefined && !HOP_BY_HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v
          }
          if (!clientRes.headersSent) {
            clientRes.writeHead(upstreamRes.statusCode ?? 502, resHeaders)
          }
          upstreamRes.pipe(clientRes)
          upstreamRes.on('error', () => {
            try { clientRes.destroy() } catch { /* ignore */ }
          })
        })
      } else {
        const addresses = await resolvePublicAddresses(parsed.hostname, resolver, { allowSyntheticProxy: false })
        if (closed || clientReq.destroyed || clientReq.socket?.destroyed || clientRes.destroyed) return
        if (!addresses || addresses.length === 0) {
          deny(403)
          return
        }
        upstreamReq = httpRequestImpl({
          host: addresses[0].address,
          family: addresses[0].family,
          port,
          method: clientReq.method,
          path: `${parsed.pathname}${parsed.search}`,
          headers,
          agent: false,
        }, (upstreamRes) => {
          if (closed || clientRes.destroyed) {
            destroyWithWarn(upstreamRes, 'upstream response')
            return
          }
          trackSocket(upstreamRes.socket)
          const resHeaders = {}
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v !== undefined && !HOP_BY_HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v
          }
          if (!clientRes.headersSent) {
            clientRes.writeHead(upstreamRes.statusCode ?? 502, resHeaders)
          }
          upstreamRes.pipe(clientRes)
          upstreamRes.on('error', () => {
            try { clientRes.destroy() } catch { /* ignore */ }
          })
        })
      }

      activeUpstreamReqs.add(upstreamReq)
      upstreamReq.once('close', () => activeUpstreamReqs.delete(upstreamReq))
      if (closed || clientReq.destroyed || clientReq.socket?.destroyed || clientRes.destroyed) {
        destroyWithWarn(upstreamReq, 'upstream request')
        return
      }
      upstreamReq.on('socket', trackSocket)
      upstreamReq.on('error', () => {
        deny(502, 'Upstream connection failed')
      })
      clientReq.on('error', () => {
        try { upstreamReq.destroy() } catch { /* ignore */ }
      })
      clientRes.once('close', () => {
        if (!clientRes.writableEnded) destroyWithWarn(upstreamReq, 'upstream request')
      })
      clientReq.pipe(upstreamReq)
    })()
  })

  server.on('connect', (req, clientSocket, head) => {
    trackSocket(clientSocket)
    const deny = (statusLine = '403 Forbidden') => {
      try {
        if (!clientSocket.destroyed) {
          clientSocket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`)
        }
      } catch {
        // Already closed.
      }
      try { clientSocket.destroy() } catch { /* ignore */ }
    }

    const parsed = parseConnectAuthority(req.url)
    if (!parsed || !isAllowedConnectPort(parsed.port)) {
      deny('403 Forbidden')
      return
    }

    void (async () => {
      if (closed || clientSocket.destroyed) return
      const targetHost = normalizeHostname(parsed.host)
      if (!targetHost || isPrivateHost(targetHost)) {
        deny('403 Forbidden')
        return
      }
      const scheme = parsed.port === 443 ? 'https' : 'http'
      const authorityHost = isIP(targetHost) === 6 ? `[${targetHost}]` : targetHost
      const targetUrl = new URL(`${scheme}://${authorityHost}:${parsed.port}/`)
      const proxyRoute = proxyEnv ? resolveEnvProxyForUrl(targetUrl, proxyEnv) : { kind: 'direct' }
      if (proxyRoute.kind === 'unsupported') {
        deny('403 Forbidden')
        return
      }

      if (proxyRoute.kind === 'proxy') {
        if (isIP(targetHost) === 0 && !isPublicDomainForProxy(targetHost)) {
          deny('403 Forbidden')
          return
        }
        const proxyUrl = proxyRoute.url
        const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : (proxyUrl.protocol === 'https:' ? 443 : 80)
        const proxyHost = normalizeHostname(proxyUrl.hostname)
        const authority = `${authorityHost}:${parsed.port}`
        const connectReq = upstreamProxyReqFor(proxyUrl)({
          host: proxyHost,
          port: proxyPort,
          method: 'CONNECT',
          path: authority,
          headers: {
            host: authority,
            ...(proxyRoute.proxyAuthorization ? { 'proxy-authorization': proxyRoute.proxyAuthorization } : {}),
          },
          agent: false,
          ...(proxyUrl.protocol === 'https:' && !isIP(proxyHost) ? { servername: proxyHost } : {}),
        })
        activeUpstreamReqs.add(connectReq)
        connectReq.once('close', () => activeUpstreamReqs.delete(connectReq))
        let established = false
        let upstreamSocket = null
        connectReq.on('connect', (res, socket, upstreamHead) => {
          upstreamSocket = socket
          if (closed || clientSocket.destroyed) {
            destroyWithWarn(socket, 'upstream proxy tunnel')
            return
          }
          if (res.statusCode !== 200) {
            destroyWithWarn(socket, 'upstream proxy tunnel')
            deny('502 Bad Gateway')
            return
          }
          established = true
          trackSocket(socket)
          clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if (upstreamHead && upstreamHead.length > 0) clientSocket.write(upstreamHead)
          if (head && head.length > 0) socket.write(head)
          socket.pipe(clientSocket)
          clientSocket.pipe(socket)
          socket.on('error', () => destroyWithWarn(clientSocket, 'client socket'))
          socket.once('close', () => destroyWithWarn(clientSocket, 'client socket'))
        })
        connectReq.on('response', (res) => {
          res.resume()
          if (!established) deny('502 Bad Gateway')
        })
        connectReq.on('error', () => {
          if (!established) deny('502 Bad Gateway')
          else destroyWithWarn(clientSocket, 'client socket')
        })
        clientSocket.on('error', () => {
          destroyWithWarn(upstreamSocket, 'upstream proxy tunnel')
          destroyWithWarn(connectReq, 'upstream connect')
        })
        clientSocket.once('close', () => {
          destroyWithWarn(upstreamSocket, 'upstream proxy tunnel')
          destroyWithWarn(connectReq, 'upstream connect')
        })
        connectReq.end()
        return
      }

      const allowSyntheticProxy = allowHttpsSyntheticProxy && parsed.port === 443 && isPublicDomainForProxy(targetHost)
      const addresses = await resolvePublicAddresses(parsed.host, resolver, { allowSyntheticProxy })
      if (closed || clientSocket.destroyed) return
      if (!addresses || addresses.length === 0) {
        deny('403 Forbidden')
        return
      }
      let upstream
      try {
        upstream = connectImpl({
          host: addresses[0].address,
          port: parsed.port,
          family: addresses[0].family,
        })
      } catch {
        deny('502 Bad Gateway')
        return
      }
      if (closed || clientSocket.destroyed) {
        destroyWithWarn(upstream, 'connect socket')
        return
      }
      trackSocket(upstream)

      let established = false
      upstream.once('connect', () => {
        established = true
        if (closed || clientSocket.destroyed) {
          try { upstream.destroy() } catch { /* ignore */ }
          return
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head && head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on('error', () => {
        if (!established) deny('502 Bad Gateway')
        else try { clientSocket.destroy() } catch { /* ignore */ }
      })
      clientSocket.on('error', () => {
        try { upstream.destroy() } catch { /* ignore */ }
      })
      clientSocket.once('close', () => {
        try { upstream.destroy() } catch { /* ignore */ }
      })
      upstream.once('close', () => {
        try { clientSocket.destroy() } catch { /* ignore */ }
      })
    })()
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  if (typeof server.unref === 'function') server.unref()
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0

  return {
    port,
    url: `http://127.0.0.1:${String(port)}`,
    async close() {
      if (closed) return
      closed = true
      for (const req of [...activeUpstreamReqs]) {
        destroyWithWarn(req, 'upstream request')
      }
      activeUpstreamReqs.clear()
      for (const socket of [...activeSockets]) {
        try { socket.destroy() } catch { /* ignore */ }
      }
      activeSockets.clear()
      try {
        server.closeIdleConnections?.()
      } catch (error) {
        console.warn('[omnimux-products] proxy closeIdleConnections failed:', messageOf(error))
      }
      try {
        server.closeAllConnections?.()
      } catch (error) {
        console.warn('[omnimux-products] proxy closeAllConnections failed:', messageOf(error))
      }
      await new Promise((resolve) => {
        try {
          server.close(() => resolve())
        } catch {
          resolve()
        }
      })
    },
  }
}

/**
 * Determine whether a CDP browser request (navigation, redirect, or subresource)
 * targets a safe public network destination (or inline non-network resource).
 * Refuses `file:`, `chrome:`, `ftp:`, embedded credentials, private/loopback/metadata
 * IPs, and hostnames whose DNS lookup resolves to any non-public IP.
 *
 * @param {unknown} rawUrl
 * @param {typeof dnsLookup} [resolver]
 * @param {{ allowHttpsSyntheticProxy?: boolean, proxyEnv?: Record<string, string | undefined> | null }} [opts]
 * @returns {Promise<boolean>}
 */
export async function isSafeBrowserRequestUrl(rawUrl, resolver = dnsLookup, opts = {}) {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!text) return false
  if (text === 'about:blank') return true
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return false
  }
  if (INLINE_SAFE_PROTOCOLS.has(parsed.protocol)) return true
  if (!NETWORK_PROTOCOLS.has(parsed.protocol)) return false
  if (parsed.username || parsed.password) return false
  if (!isAllowedPublicPort(parsed.protocol, parsed.port)) return false
  const host = normalizeHostname(parsed.hostname)
  if (!host || isPrivateHost(host)) return false
  const proxyRoute = opts?.proxyEnv ? resolveEnvProxyForUrl(parsed, opts.proxyEnv) : { kind: 'direct' }
  if (proxyRoute.kind === 'unsupported') return false
  if (proxyRoute.kind === 'proxy') {
    return isIP(host) !== 0 || isPublicDomainForProxy(host)
  }
  const allowSyntheticProxy = opts?.allowHttpsSyntheticProxy === true
    && isHttpsSyntheticProxyAllowed(parsed.protocol, parsed.hostname)
  const addresses = await resolvePublicAddresses(parsed.hostname, resolver, { allowSyntheticProxy })
  return Boolean(addresses && addresses.length > 0)
}

/** One connection per socket, keyed weakly so nothing leaks between runs. */
const CONNECTIONS = new WeakMap()

/**
 * A CDP or browser-level failure tagged with a contract reason code.
 */
export class CdpError extends Error {
  /**
   * @param {string} reason one of `SCREENSHOT_REASON`
   * @param {string} message
   */
  constructor(reason, message) {
    super(message)
    this.name = 'CdpError'
    this.reason = reason
  }
}

/**
 * @param {string} userDataDir
 * @param {{ proxyServer?: string | null }} [opts]
 * @returns {string[]} the switches for a throwaway, headless, network-quiet run
 */
export function browserArgs(userDataDir, opts = {}) {
  return buildHeadlessChromeArgs(userDataDir, {
    proxyServer: opts.proxyServer,
    width: 1440,
    height: 900,
  })
}

/**
 * Throw a standard aborted screenshot error when the caller's signal is tripped.
 *
 * @param {AbortSignal} [signal]
 */
function throwIfLaunchAborted(signal) {
  if (signal?.aborted) {
    throw new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'browser launch aborted')
  }
}

/**
 * Race an async launch step against an AbortSignal so stalled calls unwrap promptly.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
async function raceWithLaunchAbort(promise, signal) {
  const pending = Promise.resolve(promise)
  if (!signal) return pending
  if (signal.aborted) {
    pending.catch((error) => {
      console.warn('[omnimux-products] ignored late launch error after abort:', messageOf(error))
    })
    throw new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'browser launch aborted')
  }
  let abortedFlag = false
  let onAbort = null
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      abortedFlag = true
      reject(new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'browser launch aborted'))
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
  })
  pending.catch((error) => {
    if (abortedFlag) {
      console.warn('[omnimux-products] ignored late launch error after abort:', messageOf(error))
    }
  })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    if (onAbort) signal.removeEventListener?.('abort', onAbort)
  }
}

/**
 * Read `DevToolsActivePort` until the browser writes the port it chose.
 *
 * The file holds two lines: the port, then the WebSocket path.
 *
 * @param {string} portFile
 * @param {{ budgetMs?: number, sleep?: (ms: number) => Promise<void>, now?: () => number, read?: (file: string) => string, signal?: AbortSignal }} [deps]
 * @returns {Promise<{ port: number, wsPath: string }>}
 * @throws {CdpError} `launch-failed` | `capture-failed`
 */
export async function discoverEndpoint(portFile, deps = {}) {
  const { port, wsPath } = await waitForDevToolsActivePort(portFile, {
    budgetMs: Number.isFinite(deps.budgetMs) ? Number(deps.budgetMs) : PORT_DISCOVERY_MS,
    pollMs: 50,
    requireWsPath: false,
    read: deps.read ?? ((file) => readFileSync(file, 'utf8')),
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? Date.now,
    signal: deps.signal,
    onAbortWarning: (error) => {
      console.warn('[omnimux-products] ignored late launch sleep error after abort:', messageOf(error))
    },
    createError: (kind, message) => new CdpError(
      kind === 'aborted' ? SCREENSHOT_REASON.CAPTURE_FAILED : SCREENSHOT_REASON.LAUNCH_FAILED,
      kind === 'aborted' ? 'browser launch aborted' : message,
    ),
  })
  return { port, wsPath }
}

/**
 * Start one headless browser with its own throwaway profile and an ephemeral
 * IP-pinned public egress proxy.
 *
 * The profile directory and proxy are created here and destroyed by `dispose`,
 * so the user's own Chrome profile, cookies and sign-ins are never touched.
 *
 * @param {string} binPath
 * @param {{ userDataDir?: string, budgetMs?: number, signal?: AbortSignal, spawnImpl?: typeof spawn, sleep?: Function, now?: Function, read?: Function, fetchVersion?: Function, resolver?: typeof dnsLookup, createProxy?: typeof createEphemeralPublicProxy, proxyServer?: string | null }} [opts]
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, port: number, webSocketDebuggerUrl: string, userDataDir: string, proxyUrl: string | null, dispose: () => Promise<void> }>}
 * @throws {CdpError} `launch-failed` | `capture-failed`
 */
export async function launchBrowser(binPath, opts = {}) {
  throwIfLaunchAborted(opts.signal)
  const spawnImpl = opts.spawnImpl ?? spawn
  const userDataDir = opts.userDataDir ?? mkdtempSync(join(tmpdir(), 'omnimux-shots-'))
  let child = null
  let proxy = null
  let pendingProxy = null
  let onAbort = null
  try {
    if (opts.signal) {
      onAbort = () => {
        if (child) {
          try {
            child.kill('SIGKILL')
          } catch (err) {
            console.warn('[omnimux-products] abort kill child failed:', messageOf(err))
          }
        }
      }
      opts.signal.addEventListener?.('abort', onAbort, { once: true })
    }
    let proxyServer = null
    if (opts.proxyServer === null) {
      proxyServer = null
    } else if (typeof opts.proxyServer === 'string' && opts.proxyServer.trim()) {
      proxyServer = opts.proxyServer.trim()
    } else {
      pendingProxy = Promise.resolve(
        (opts.createProxy ?? createEphemeralPublicProxy)({
          resolver: opts.resolver,
          ...(opts.allowHttpsSyntheticProxy === true ? { allowHttpsSyntheticProxy: true } : {}),
          ...(opts.proxyEnv !== undefined ? { proxyEnv: opts.proxyEnv } : {}),
        }),
      ).then(async (created) => {
        if (opts.signal?.aborted) {
          if (created && typeof created.close === 'function') {
            try {
              await created.close()
            } catch (err) {
              console.warn('[omnimux-products] aborted proxy close failed:', messageOf(err))
            }
          }
          return null
        }
        proxy = created
        return created
      }, (err) => {
        if (opts.signal?.aborted) {
          console.warn('[omnimux-products] aborted proxy creation failed:', messageOf(err))
          return null
        }
        throw err
      })
      const createdProxy = await raceWithLaunchAbort(pendingProxy, opts.signal)
      pendingProxy = null
      if (createdProxy) proxyServer = createdProxy.url
    }
    throwIfLaunchAborted(opts.signal)
    child = spawnImpl(binPath, browserArgs(userDataDir, { proxyServer }), { stdio: 'ignore', windowsHide: true })
    if (child && typeof child.on === 'function') child.on('error', () => {})
    const { port } = await discoverEndpoint(join(userDataDir, 'DevToolsActivePort'), {
      budgetMs: opts.budgetMs ?? PORT_DISCOVERY_MS,
      sleep: opts.sleep,
      now: opts.now,
      read: opts.read,
      signal: opts.signal,
    })
    throwIfLaunchAborted(opts.signal)
    const fetchVersion = opts.fetchVersion ?? fetchVersionAt
    const version = await raceWithLaunchAbort(
      opts.signal ? fetchVersion(port, opts.signal) : fetchVersion(port),
      opts.signal,
    )
    throwIfLaunchAborted(opts.signal)
    return {
      child,
      port,
      webSocketDebuggerUrl: version.webSocketDebuggerUrl,
      userDataDir,
      proxyUrl: proxyServer,
      dispose: () => dispose({ child, userDataDir, proxy }),
    }
  } catch (error) {
    if (pendingProxy) {
      try {
        await pendingProxy
      } catch (proxyErr) {
        console.warn('[omnimux-products] pending proxy teardown failed:', messageOf(proxyErr))
      }
    }
    await dispose({ child, userDataDir, proxy })
    if (error instanceof CdpError) throw error
    throw new CdpError(SCREENSHOT_REASON.LAUNCH_FAILED, messageOf(error))
  } finally {
    if (onAbort && opts.signal) opts.signal.removeEventListener?.('abort', onAbort)
  }
}

/**
 * @param {number} port
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ webSocketDebuggerUrl: string }>}
 */
async function fetchVersionAt(port, signal) {
  throwIfLaunchAborted(signal)
  const response = await fetch(
    `http://127.0.0.1:${String(port)}/json/version`,
    signal ? { signal } : undefined,
  )
  if (!response.ok) {
    throw new CdpError(SCREENSHOT_REASON.LAUNCH_FAILED, `the browser answered HTTP ${String(response.status)}`)
  }
  const body = await response.json()
  const url = typeof body?.webSocketDebuggerUrl === 'string' ? body.webSocketDebuggerUrl : ''
  if (!url) throw new CdpError(SCREENSHOT_REASON.LAUNCH_FAILED, 'the browser reported no debugger url')
  return { webSocketDebuggerUrl: url }
}

/**
 * Kill the process, shut down the ephemeral egress proxy, and remove the
 * throwaway profile. Best effort by contract: a cleanup failure must never
 * mask the result the caller already has.
 *
 * @param {{ child?: import('node:child_process').ChildProcess | null, userDataDir?: string, proxy?: { close?: () => Promise<void> } | null }} handle
 * @returns {Promise<void>}
 */
export async function dispose(handle = {}) {
  const child = handle.child
  if (child) {
    const needsWait = typeof child.once === 'function'
      && (child.exitCode === null || child.exitCode === undefined)
      && (child.signalCode === null || child.signalCode === undefined)
    let exited = null
    if (needsWait) {
      exited = new Promise((resolve) => {
        let done = false
        let timer = null
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolve()
        }
        timer = setTimeout(finish, 1500)
        if (typeof timer.unref === 'function') timer.unref()
        child.once('exit', finish)
        child.once('close', finish)
      })
    }
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
    if (exited) {
      await exited
    }
  }
  if (handle.proxy && typeof handle.proxy.close === 'function') {
    try {
      await handle.proxy.close()
    } catch {
      // Best-effort shutdown.
    }
  }
  if (handle.userDataDir) {
    try {
      rmSync(handle.userDataDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // A locked profile directory is not worth failing an import over.
    }
  }
}

/**
 * Wrap one socket in a request/response + event connection.
 *
 * @param {WebSocket} ws
 * @returns {{ send: (method: string, params?: object, sessionId?: string) => Promise<any>, on: (method: string, handler: Function) => () => void, onClose: (handler: (reason: string) => void) => () => void, close: () => void }}
 */
export function createConnection(ws) {
  const client = createLoopbackCdpClient(ws, {
    createError: (kind, msg, detail) => {
      if (kind === 'send-failed' && detail?.cause instanceof Error) return detail.cause
      if (kind === 'open-timeout') return new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'the debugger socket did not open in time')
      if (kind === 'open-failed') return new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'the debugger socket could not be opened')
      return new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, msg)
    },
  })
  return {
    open: client.open,
    send: client.send,
    on: client.on,
    onClose: client.onClose,
    close: () => client.close('CDP connection closed'),
  }
}

/**
 * Send one command over an existing socket, reusing its connection.
 *
 * @param {WebSocket} ws
 * @param {string | undefined} sessionId
 * @param {string} method
 * @param {object} [params]
 * @returns {Promise<any>}
 */
export function sendCommand(ws, sessionId, method, params = {}) {
  let connection = CONNECTIONS.get(ws)
  if (!connection) {
    connection = createConnection(ws)
    CONNECTIONS.set(ws, connection)
  }
  return connection.send(method, params, sessionId)
}

/**
 * Open one page target, size it to the viewport, and hand back the three verbs
 * the capture layer needs.
 *
 * @param {{ webSocketDebuggerUrl: string }} endpoint
 * @param {{ kind: string, width: number, height: number, deviceScaleFactor: number, isMobile: boolean, hasTouch: boolean }} viewport
 * @param {{ timeoutMs?: number, socketFactory?: (url: string) => WebSocket, send?: typeof sendCommand, resolver?: typeof dnsLookup }} [opts]
 * @returns {Promise<{ sessionId: string, targetId: string, navigate: (url: string, ms?: number) => Promise<void>, capture: () => Promise<Buffer>, close: () => Promise<void> }>}
 */
export async function attachPage(endpoint, viewport, opts = {}) {
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : NAV_TIMEOUT_MS
  const socketFactory = opts.socketFactory ?? ((url) => new WebSocket(url))
  const send = opts.send ?? sendCommand
  const ws = socketFactory(endpoint.webSocketDebuggerUrl)
  const connection = CONNECTIONS.get(ws) ?? createConnection(ws)
  CONNECTIONS.set(ws, connection)

  let offFetchPaused = () => {}
  let offTargetAttached = () => {}
  let offTargetDetached = () => {}

  try {
    await connection.open?.(timeoutMs)
    const created = await send(ws, undefined, 'Target.createTarget', { url: 'about:blank' })
    const targetId = String(created?.targetId ?? '')
    if (!targetId) throw new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'the browser created no page target')
    const attached = await send(ws, undefined, 'Target.attachToTarget', { targetId, flatten: true })
    const sessionId = String(attached?.sessionId ?? '')
    if (!sessionId) throw new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'the page target refused a session')

    const guardedSessions = new Set([sessionId])

    // Register Fetch & child-target listeners BEFORE enabling Fetch/auto-attach
    // so no early paused request or child target misses interception.
    offFetchPaused = connection.on('Fetch.requestPaused', (payload) => {
      const eventSessionId = typeof payload?.sessionId === 'string' && payload.sessionId
        ? payload.sessionId
        : sessionId
      if (!guardedSessions.has(eventSessionId)) return
      const requestId = payload?.params?.requestId
      if (typeof requestId !== 'string' || !requestId) return
      const requestUrl = payload?.params?.request?.url
      void (async () => {
        let allowed = false
        try {
          allowed = await isSafeBrowserRequestUrl(requestUrl, opts.resolver, {
            allowHttpsSyntheticProxy: opts.allowHttpsSyntheticProxy === true,
            proxyEnv: opts.proxyEnv ?? null,
          })
        } catch {
          allowed = false
        }
        try {
          if (allowed) {
            await send(ws, eventSessionId, 'Fetch.continueRequest', { requestId })
          } else {
            await send(ws, eventSessionId, 'Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
          }
        } catch {
          // Session may already have closed while evaluating the intercepted request.
        }
      })()
    })

    offTargetAttached = connection.on('Target.attachedToTarget', (payload) => {
      const childSessionId = typeof payload?.params?.sessionId === 'string' ? payload.params.sessionId : ''
      if (!childSessionId || guardedSessions.has(childSessionId)) return
      guardedSessions.add(childSessionId)
      const waiting = payload?.params?.waitingForDebugger === true
      void (async () => {
        try {
          await send(ws, childSessionId, 'Fetch.enable', {
            patterns: [{ urlPattern: '*', requestStage: 'Request' }],
          })
        } catch {
          // Some child targets (e.g. non-network workers) may reject Fetch.enable;
          // all network egress still passes through the ephemeral IP-pinned proxy.
        } finally {
          if (waiting) {
            try {
              await send(ws, childSessionId, 'Runtime.runIfWaitingForDebugger')
            } catch {
              // Child target may already have closed.
            }
          }
        }
      })()
    })

    offTargetDetached = connection.on('Target.detachedFromTarget', (payload) => {
      const detachedSessionId = typeof payload?.params?.sessionId === 'string' ? payload.params.sessionId : ''
      if (detachedSessionId && detachedSessionId !== sessionId) {
        guardedSessions.delete(detachedSessionId)
      }
    })

    await send(ws, sessionId, 'Page.enable')
    await send(ws, sessionId, 'Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    })
    await send(ws, sessionId, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    }).catch((error) => {
      console.warn('[omnimux-products] Target.setAutoAttach failed:', messageOf(error))
    })

    await send(ws, sessionId, 'Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor,
      mobile: viewport.isMobile,
    })
    await send(ws, sessionId, 'Emulation.setTouchEmulationEnabled', {
      enabled: viewport.hasTouch === true,
      maxTouchPoints: viewport.hasTouch === true ? 5 : 1,
    })

    return {
      sessionId,
      targetId,
      async navigate(url, navTimeoutMs = timeoutMs) {
        const loaded = waitForEvent(connection, 'Page.loadEventFired', sessionId, navTimeoutMs)
        const loadedOutcome = loaded.promise.then(
          () => ({ ok: true, error: null }),
          (error) => ({ ok: false, error }),
        )
        let outcome = null
        try {
          outcome = await send(ws, sessionId, 'Page.navigate', { url })
        } catch (error) {
          loaded.cancel()
          throw error
        }
        if (outcome?.errorText) {
          loaded.cancel()
          throw new CdpError(SCREENSHOT_REASON.NAV_FAILED, String(outcome.errorText))
        }
        const loadResult = await loadedOutcome
        if (!loadResult.ok) throw loadResult.error
      },
      async capture() {
        const shot = await send(ws, sessionId, 'Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: CAPTURE_BEYOND_VIEWPORT,
        })
        const data = typeof shot?.data === 'string' ? shot.data : ''
        if (!data) throw new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, 'the browser returned an empty frame')
        return Buffer.from(data, 'base64')
      },
      async close() {
        offFetchPaused()
        offTargetAttached()
        offTargetDetached()
        try {
          await send(ws, undefined, 'Target.closeTarget', { targetId })
        } catch (error) {
          // The target may already be gone; the socket close below settles it.
          console.debug('[omnimux-products] Target.closeTarget skipped:', messageOf(error))
        }
        connection.close()
      },
    }
  } catch (error) {
    offFetchPaused()
    offTargetAttached()
    offTargetDetached()
    connection.close()
    throw error
  }
}

/**
 * Wait for one event on one session, or fail with `nav-timeout`.
 *
 * The returned handle exposes `cancel()` so a navigation that fails on its own
 * does not leave a timer behind.
 *
 * @param {{ on: (method: string, handler: Function) => () => void }} connection
 * @param {string} method
 * @param {string} sessionId
 * @param {number} timeoutMs
 * @returns {{ promise: Promise<void>, cancel: () => void }}
 */
function waitForEvent(connection, method, sessionId, timeoutMs) {
  let cancelFn = null
  const promise = new Promise((resolve, reject) => {
    let done = false
    let off = () => {}
    let offClose = () => {}
    let timer = null
    const cleanup = () => {
      clearTimeout(timer)
      off()
      offClose()
    }
    const finishResolve = () => {
      if (done) return
      done = true
      cleanup()
      resolve()
    }
    const finishReject = (err) => {
      if (done) return
      done = true
      cleanup()
      reject(err)
    }
    off = connection.on(method, (payload) => {
      if (payload?.sessionId && sessionId && payload.sessionId !== sessionId) return
      finishResolve()
    })
    offClose = typeof connection.onClose === 'function'
      ? connection.onClose((reason) => {
          finishReject(new CdpError(SCREENSHOT_REASON.CAPTURE_FAILED, reason || 'CDP connection closed'))
        })
      : () => {}
    timer = setTimeout(() => {
      finishReject(new CdpError(SCREENSHOT_REASON.NAV_TIMEOUT, `no ${method} within ${String(timeoutMs)}ms`))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    cancelFn = finishResolve
  })
  return {
    promise,
    cancel: () => {
      if (typeof cancelFn === 'function') cancelFn()
    },
  }
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function defaultSleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error ?? 'unknown error')
}
