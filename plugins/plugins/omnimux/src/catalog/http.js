import { readHeader, readJsonBody, requestRejection, SECRET_PATTERN, sendJson } from '../http/server.js'

function matchesIfNoneMatch(headerValue, etag) {
  if (!headerValue || !etag) return false
  return String(headerValue)
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag)
}

/**
 * Protected, stateless product directory and preview on the existing Host.
 * @param {{register: (route: {kind: string, path: string, handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}) => () => void}} webServer
 * @param {{products?: ReturnType<import('./generation-products.js').createGenerationProducts>, getConnection?: () => {requestRejection: (req: import('node:http').IncomingMessage) => number | undefined} | undefined}} deps
 */
export function registerGenerationProductRoutes(webServer, deps) {
  const paths = ['/omnimux/generation-products', '/omnimux/generation-products/preview']
  const failure = code => ({ schemaVersion: 1, status: code === 'catalog_unavailable' ? 'pending' : 'rejected', executable: false, issues: [{ code }] })
  /** Existing serializer refusal is a fixed V1 failure, not a field filter or qualification check. */
  const respond = (res, status, body) => SECRET_PATTERN.test(JSON.stringify(body))
    ? sendJson(res, 503, failure('catalog_unavailable')) : sendJson(res, status, body)
  const disposers = paths.map((path, index) => webServer.register({ kind: 'exact', path, auth: 'required', async handler(req, res, peer) {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== (index === 0 ? 'GET' : 'POST')) return sendJson(res, 404, { error: 'not found' })
    const rejection = requestRejection(req, deps.getConnection, peer)
    if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
    try {
      if (!deps.products) return sendJson(res, 503, failure('catalog_unavailable'))
      if (index === 0) return respond(res, 200, deps.products.list())
      const body = await readJsonBody(req, 1048576)
      if (body === null) return sendJson(res, 400, failure('invalid_request'))
      const checked = deps.products.preparePreview(body)
      const code = checked.issues[0]?.code
      const status = code === 'stale_fingerprint' ? 409 : ['invalid_request', 'unsupported_version', 'unknown_product', 'unknown_intent', 'unknown_parameter'].includes(code) ? 400 : 200
      return respond(res, status, checked)
    } catch (error) {
      const oversized = error?.code === 'request_too_large'
      return sendJson(res, oversized ? 413 : 503, failure(oversized ? 'request_too_large' : 'catalog_unavailable'))
    }
  } }))
  return () => { for (const dispose of disposers) dispose() }
}

/**
 * The model catalog, and its read-only gateway diagnostics.
 *
 * `GET /omnimux/model-catalog` returns the catalog unchanged.
 * `POST /omnimux/model-catalog/refresh` forces one gateway snapshot refresh.
 * `GET /omnimux/model-catalog?view=diagnostics` returns where the current
 * gateway snapshot came from, whether it is stale, and how the gateway view
 * differs from the catalog the hub serves (P1a). Diagnostics ride the same
 * protected resource as a view instead of a second path: no extra route to keep
 * in sync, and the catalog body is byte-for-byte what it was before.
 *
 * @param {{register: (route: {kind: string, path: string, handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}) => () => void}} webServer
 * @param {{list?: () => object|null, listResponse?: () => { body?: object|null, buf?: Buffer|null, etag?: string }|null, isAccountScoped?: () => boolean, diagnostics?: () => object|null, refresh?: () => Promise<object>, getConnection?: () => {requestRejection: (req: import('node:http').IncomingMessage) => number | undefined} | undefined}} deps
 */
export function registerCatalogRoutes(webServer, deps) {
  const stopCatalog = webServer.register({
    kind: 'exact',
    path: '/omnimux/model-catalog',
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'GET') {
        sendJson(res, 404, { error: 'not found' })
        return
      }
      const rejection = requestRejection(req, deps.getConnection, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: 'request-denied' })
        return
      }
      try {
        const cacheControl = deps.isAccountScoped?.() ? 'private, no-store' : 'no-cache'
        res.setHeader?.('Cache-Control', cacheControl)
        const view = new URL(req.url || '/', 'http://localhost').searchParams.get('view')
        if (view !== 'diagnostics' && typeof deps.listResponse === 'function') {
          const cached = deps.listResponse()
          if (!cached || !cached.body || typeof cached.body !== 'object') {
            sendJson(res, 503, { error: 'catalog unavailable' })
            return
          }
          if (cached.buf && cached.etag) {
            if (matchesIfNoneMatch(readHeader(req, 'if-none-match'), cached.etag)) {
              res.writeHead(304, { ETag: cached.etag, 'Cache-Control': cacheControl })
              res.end()
              return
            }
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': String(cached.buf.byteLength),
              ETag: cached.etag,
              'Cache-Control': cacheControl,
            })
            res.end(cached.buf)
            return
          }
          sendJson(res, 200, cached.body)
          return
        }
        const read = view === 'diagnostics' ? deps.diagnostics : deps.list
        const body = typeof read === 'function' ? read() : null
        if (!body || typeof body !== 'object') {
          sendJson(res, 503, { error: 'catalog unavailable' })
          return
        }
        sendJson(res, 200, body)
      } catch {
        sendJson(res, 500, { error: 'internal error' })
      }
    },
  })
  const stopRefresh = webServer.register({
    kind: 'exact',
    path: '/omnimux/model-catalog/refresh',
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'POST').toUpperCase()
      if (method !== 'POST') {
        sendJson(res, 404, { error: 'not found' })
        return
      }
      const rejection = requestRejection(req, deps.getConnection, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: 'request-denied' })
        return
      }
      if (typeof deps.refresh !== 'function') {
        sendJson(res, 503, { error: 'catalog refresh unavailable' })
        return
      }
      try {
        const result = await deps.refresh()
        sendJson(res, 200, result && typeof result === 'object' ? result : { status: 'ok' })
      } catch {
        sendJson(res, 503, { status: 'failed', reason: 'refresh-failed' })
      }
    },
  })
  return () => {
    stopCatalog()
    stopRefresh()
  }
}
