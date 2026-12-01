/**
 * Single-render loopback scene server and fail-closed airgap egress proxy.
 *
 * Security invariants:
 * - Only serves GET under `/<capabilityToken>/` from 127.0.0.1:<scenePort>.
 * - Enforces strict CSP (`connect-src 'none'`, `frame-src 'none'`, `base-uri 'none'`).
 * - Airgap guard proxy refuses ALL CONNECT tunnels, ALL external domains/IPs,
 *   and ALL other loopback ports (including Host Dev ports) with HTTP 403.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { safeInlineJson } from './motionRuntimeScript.js'

const require = createRequire(import.meta.url)

const SECURITY_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

let cachedLibs = null

export function loadVendoredMotionLibs() {
  if (cachedLibs) return cachedLibs
  const gsapDir = dirname(require.resolve('gsap'))
  const threeBuildDir = dirname(require.resolve('three'))
  const gsapPath = join(gsapDir, 'gsap.min.js')
  const threeModulePath = join(threeBuildDir, 'three.module.min.js')
  const threeCorePath = join(threeBuildDir, 'three.core.min.js')
  cachedLibs = new Map([
    ['libs/gsap.min.js', { body: readFileSync(gsapPath), contentType: 'application/javascript; charset=utf-8' }],
    ['libs/three.module.min.js', { body: readFileSync(threeModulePath), contentType: 'application/javascript; charset=utf-8' }],
    ['libs/three.core.min.js', { body: readFileSync(threeCorePath), contentType: 'application/javascript; charset=utf-8' }],
  ])
  return cachedLibs
}

/**
 * Inject runtime bootstrap + offline importmap and prefix relative `/libs/` or `/assets/` URLs
 * with the single-use capability token path.
 * @param {string} html
 * @param {{ token: string }} opts
 */
export function injectRuntimeAndRewriteHtml(html, { token }) {
  const rewritten = String(html)
    .replace(/(["'`(\s=])\/?(libs|assets)\//g, (match, prefix, kind, offset, whole) => {
      // Avoid double-prefixing if already rewritten.
      const before = whole.slice(Math.max(0, offset - token.length - 2), offset)
      if (before.endsWith(`/${token}/`)) return match
      return `${prefix}/${token}/${kind}/`
    })

  const importMap = safeInlineJson({
    imports: {
      three: `/${token}/libs/three.module.min.js`,
    },
  })
  const bootstrapHead = [
    `<script type="importmap">${importMap}</script>`,
    `<script src="/${token}/runtime.js"></script>`,
  ].join('\n')

  if (/<head\b[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<head\b([^>]*)>/i, `<head$1>\n${bootstrapHead}`)
  }
  if (/<body\b[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<body\b([^>]*)>/i, `<head>\n${bootstrapHead}\n</head><body$1>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8">\n${bootstrapHead}\n</head><body>${rewritten}</body></html>`
}

function trackServerSockets(server) {
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return {
    sockets,
    async closeServer() {
      server.closeIdleConnections?.()
      for (const socket of sockets) {
        try {
          socket.destroy()
        } catch (err) {
          console.warn('[omnimux-clip] Socket destroy warning during motion sandbox teardown:', err?.message ?? err)
        }
      }
      sockets.clear()
      server.closeAllConnections?.()
      await new Promise((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

function securityHeaders(contentType, bodyLength) {
  return {
    'Content-Type': contentType,
    'Content-Length': String(bodyLength),
    'Content-Security-Policy': SECURITY_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  }
}

/**
 * Create the ephemeral 127.0.0.1 scene origin serving only tokenized scene assets.
 */
export async function createSceneServer({ html, runtimeScript, resolvedAssets = [], libs = loadVendoredMotionLibs(), token }) {
  const capabilityToken = token ?? randomBytes(24).toString('hex')
  const preparedHtml = injectRuntimeAndRewriteHtml(html, { token: capabilityToken })

  const routes = new Map()
  routes.set(`/${capabilityToken}/`, { body: Buffer.from(preparedHtml, 'utf8'), contentType: 'text/html; charset=utf-8' })
  routes.set(`/${capabilityToken}/index.html`, { body: Buffer.from(preparedHtml, 'utf8'), contentType: 'text/html; charset=utf-8' })
  routes.set(`/${capabilityToken}/runtime.js`, { body: Buffer.from(runtimeScript, 'utf8'), contentType: 'application/javascript; charset=utf-8' })
  for (const [relPath, entry] of libs.entries()) {
    routes.set(`/${capabilityToken}/${relPath}`, entry)
  }
  for (const asset of resolvedAssets) {
    routes.set(`/${capabilityToken}/assets/${asset.alias}`, {
      body: asset.bytes,
      contentType: asset.mimeType || 'application/octet-stream',
    })
  }

  const server = createHttpServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(403, securityHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    const rawUrl = String(req.url ?? '')
    if (rawUrl.includes('\\') || rawUrl.includes('..') || /%2e%2e/i.test(rawUrl)) {
      res.writeHead(403, securityHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    let pathname = ''
    try {
      pathname = new URL(rawUrl, 'http://127.0.0.1').pathname
    } catch (err) {
      console.warn('[omnimux-clip] Scene server malformed request URL:', err?.message ?? err)
      res.writeHead(400, securityHeaders('text/plain; charset=utf-8', 11))
      res.end('Bad Request')
      return
    }
    const entry = routes.get(pathname)
    if (!entry) {
      res.writeHead(403, securityHeaders('text/plain; charset=utf-8', 9))
      res.end('Forbidden')
      return
    }
    res.writeHead(200, securityHeaders(entry.contentType, entry.body.length))
    if (method === 'HEAD') res.end()
    else res.end(entry.body)
  })

  const tracker = trackServerSockets(server)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0

  return {
    port,
    token: capabilityToken,
    entryUrl: `http://127.0.0.1:${port}/${capabilityToken}/index.html`,
    close: tracker.closeServer,
  }
}

/**
 * Ephemeral fail-closed egress proxy: forwards ONLY `GET http://127.0.0.1:<allowedPort>/<token>/*`.
 * Refuses ALL CONNECT tunnels, external hosts, localhost/::1 aliases, and other loopback ports.
 */
export async function createAirgapGuardProxy({ allowedPort, capabilityToken }) {
  let blockedCount = 0
  const blockedTargets = []
  const recordBlocked = (method, target) => {
    blockedCount += 1
    if (blockedTargets.length < 20) {
      blockedTargets.push({ method: String(method || 'UNKNOWN').slice(0, 12), target: String(target || '').slice(0, 160) })
    }
  }

  const server = createHttpServer((clientReq, clientRes) => {
    const deny = (reason = 'Blocked by airgap sandbox policy') => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      }
      clientRes.end(reason)
    }

    const method = (clientReq.method || 'GET').toUpperCase()
    const rawUrl = String(clientReq.url ?? '')
    let parsed
    try {
      parsed = new URL(rawUrl)
    } catch (err) {
      console.warn('[omnimux-clip] Airgap proxy malformed URL blocked:', err?.message ?? err)
      recordBlocked(method, rawUrl)
      deny()
      return
    }
    const portNum = parsed.port ? Number(parsed.port) : (parsed.protocol === 'http:' ? 80 : 0)
    const cleanPath = parsed.pathname
    const allowedPrefix = `/${capabilityToken}/`
    const isAllowed = (method === 'GET' || method === 'HEAD')
      && parsed.protocol === 'http:'
      && !parsed.username
      && !parsed.password
      && parsed.hostname === '127.0.0.1'
      && portNum === allowedPort
      && cleanPath.startsWith(allowedPrefix)
      && !rawUrl.includes('..')
      && !/%2e%2e/i.test(rawUrl)
      && !rawUrl.includes('\\')

    if (!isAllowed) {
      recordBlocked(method, `${parsed.protocol}//${parsed.hostname}:${portNum}${cleanPath}`)
      deny()
      return
    }

    const upstreamReq = httpRequest({
      host: '127.0.0.1',
      port: allowedPort,
      family: 4,
      method,
      path: `${cleanPath}${parsed.search}`,
      headers: { host: `127.0.0.1:${allowedPort}`, connection: 'close' },
      agent: false,
    }, (upstreamRes) => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
      }
      upstreamRes.pipe(clientRes)
      upstreamRes.on('error', (err) => {
        console.warn('[omnimux-clip] Motion scene upstream pipe error:', err?.message ?? err)
        clientRes.destroy()
      })
    })

    upstreamReq.on('error', (err) => {
      console.warn('[omnimux-clip] Motion scene proxy upstream error:', err?.message ?? err)
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { 'content-type': 'text/plain', connection: 'close' })
      }
      clientRes.end('Upstream error')
    })
    clientReq.pipe(upstreamReq)
  })

  server.on('connect', (req, clientSocket) => {
    recordBlocked('CONNECT', req.url || '')
    try {
      if (!clientSocket.destroyed) {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        clientSocket.destroySoon()
      }
    } catch (err) {
      console.warn('[omnimux-clip] Motion airgap CONNECT reject cleanup error:', err?.message ?? err)
    }
  })

  const tracker = trackServerSockets(server)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0

  return {
    port,
    proxyUrl: `http://127.0.0.1:${port}`,
    get stats() {
      return { blockedCount, blockedTargets: [...blockedTargets] }
    },
    close: tracker.closeServer,
  }
}
