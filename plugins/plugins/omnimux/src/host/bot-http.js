import { createProjectSearchContinuations, searchProjectSessions } from './bot-project-search.js'
import { requestRejection, sendJson } from '../http/server.js'

const BOTS_ROUTE = '/omnimux/bots'
const MAX_BODY_BYTES = 32 * 1024
const SUBROUTE_MAX_BODY_BYTES = 256 * 1024
const STATUS = new Map([
  ['invalid', 400], ['bad-request', 400], ['session-scope-mismatch', 400], ['bot/invalid', 400], ['memory/empty', 400], ['memory/refused', 400], ['local-agent/invalid', 400],
  ['forbidden', 403], ['memory/denied', 403], ['local-agent/forbidden', 403],
  ['not-found', 404], ['not_found', 404], ['bot/not-found', 404], ['memory/bot-gone', 404], ['workspace-not-found', 404], ['local-agent/not-found', 404],
  ['closed', 409], ['stale', 409], ['conflict', 409], ['busy', 409], ['limit', 409], ['readonly', 409],
  ['bot/read-only', 409], ['bot/busy', 409], ['memory/no-match', 409], ['memory/recent-removal', 409], ['memory/pending', 409],
  ['local-agent/conflict', 409], ['local-agent/busy', 409],
  ['body-too-large', 413],
  ['unavailable', 503], ['unknown-delivery', 503], ['creation-unknown', 503], ['memory/failed', 503], ['memory/unreadable', 503], ['local-agent/unavailable', 503],
  ['timeout', 504],
])

const BOT_RESPONSE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
})

function json(res, status, data) {
  sendJson(res, status, data, { skipIfEnded: true, headers: BOT_RESPONSE_HEADERS })
}

function requestError(res, error, onError) {
  const code = STATUS.has(error?.code) ? error.code : 'internal'
  if (code === 'internal') onError?.()
  const payload = { ok: false, code }
  if (code !== 'internal' && error?.details && typeof error.details === 'object' && !Array.isArray(error.details)) {
    payload.details = error.details
  }
  return json(res, STATUS.get(code) ?? 500, payload)
}

function sameOrigin(req) {
  const { origin, host, 'sec-fetch-site': fetchSite } = req.headers
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') return false
  if (typeof origin !== 'string' || typeof host !== 'string') return false
  try {
    const expected = new URL(`${req.socket.encrypted ? 'https' : 'http'}://${host}`)
    return expected.host === host.toLowerCase() && origin === expected.origin
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return false
  }
}

async function readBody(req, maxBytes = MAX_BODY_BYTES, { optional = false } = {}) {
  const length = req.headers['content-length']
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    return { status: 413, code: 'body-too-large' }
  }
  const chunks = []
  let total = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length
    if (total > maxBytes) {
      req.resume()
      return { status: 413, code: 'body-too-large' }
    }
    chunks.push(chunk)
  }
  if (total === 0 && optional) {
    return { data: undefined }
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks, total).toString('utf8')) }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { status: 400, code: 'invalid' }
  }
}

function parseRequestUrl(req) {
  try {
    return new URL(req.url || BOTS_ROUTE, 'http://127.0.0.1')
  } catch {
    return new URL(BOTS_ROUTE, 'http://127.0.0.1')
  }
}

export function registerBotRoutes(webServer, runtime, onError, getProjectSearchServices) {
  const projectSearchContinuations = createProjectSearchContinuations()
  const createHandler = ({ subroute = false } = {}) => async function handler(req, res, peer) {
    if (!peer) return json(res, 503, { ok: false, code: 'unavailable' })
    if (peer.principal?.kind !== 'owner' || peer.signal?.aborted) {
      return json(res, 403, { ok: false, code: 'forbidden' })
    }
    const rejection = requestRejection(req, undefined, peer)
    if (rejection !== undefined) return json(res, rejection, { ok: false, code: 'forbidden' })

    const url = parseRequestUrl(req)
    const pathname = url.pathname
    const isSubroute = subroute || (pathname !== BOTS_ROUTE && pathname.startsWith(`${BOTS_ROUTE}/`))

    if (!isSubroute) {
      if (req.method === 'GET') {
        try {
          return json(res, 200, { ok: true, snapshot: runtime.snapshot() })
        } catch (error) {
          return requestError(res, error, onError)
        }
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        return json(res, 405, { ok: false, code: 'method-not-allowed' })
      }
      if (!sameOrigin(req)) return json(res, 403, { ok: false, code: 'forbidden' })
      if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return json(res, 415, { ok: false, code: 'invalid' })
      }
      const disconnect = new AbortController()
      const abort = () => disconnect.abort()
      res.once('close', abort)
      const signal = peer.signal ? AbortSignal.any([disconnect.signal, peer.signal]) : disconnect.signal
      try {
        const body = await readBody(req, MAX_BODY_BYTES)
        if (body.status) return json(res, body.status, { ok: false, code: body.code })
        if (body.data?.action === 'searchProjects') {
          const legacy = body.data.request === undefined
          const request = legacy ? { query: body.data.query, archived: 'include' } : body.data.request
          const result = await searchProjectSessions(request, {
            getSearchServices: getProjectSearchServices, readOwnedSessionIds: () => runtime.snapshot().ownedSessionIds, signal,
            pagination: legacy ? undefined : { cache: projectSearchContinuations, peer },
          })
          if (!legacy) return json(res, 200, { ok: true, result })
          if (!result.available) return json(res, 503, { ok: false, code: 'unavailable' })
          const items = result.items.map(({ sessionId, snippet }) => ({ sessionId, snippet }))
          return json(res, 200, { ok: true, result: { items, hasMore: result.hasMore } })
        }
        const result = await runtime.run(body.data, signal)
        return json(res, 200, { ok: true, result })
      } catch (error) {
        if (signal.aborted && res.destroyed) return
        if (peer.signal?.aborted) return json(res, 403, { ok: false, code: 'forbidden' })
        return requestError(res, error, onError)
      } finally {
        res.off('close', abort)
      }
    }

    const method = String(req.method || 'GET').toUpperCase()
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      res.setHeader('allow', 'GET, HEAD, POST, PUT, PATCH, DELETE')
      return json(res, 405, { ok: false, code: 'method-not-allowed' })
    }
    const isMutating = method !== 'GET' && method !== 'HEAD'
    if (isMutating && !sameOrigin(req)) {
      return json(res, 403, { ok: false, code: 'forbidden' })
    }
    const contentType = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
    if ((method === 'POST' || method === 'PUT' || method === 'PATCH') && contentType !== 'application/json') {
      return json(res, 415, { ok: false, code: 'invalid' })
    }
    if (method === 'DELETE' && contentType !== undefined && contentType !== 'application/json') {
      return json(res, 415, { ok: false, code: 'invalid' })
    }

    const disconnect = new AbortController()
    const abort = () => disconnect.abort()
    res.once('close', abort)
    const signal = peer.signal ? AbortSignal.any([disconnect.signal, peer.signal]) : disconnect.signal
    try {
      let bodyData
      if (isMutating) {
        const body = await readBody(req, SUBROUTE_MAX_BODY_BYTES, { optional: method === 'DELETE' })
        if (body.status) return json(res, body.status, { ok: false, code: body.code })
        bodyData = body.data
      }
      if (typeof runtime.handleHttpRequest !== 'function') {
        return json(res, 404, { ok: false, code: 'not-found' })
      }
      const query = Object.fromEntries(url.searchParams.entries())
      const subpath = pathname.slice(BOTS_ROUTE.length + 1)
      const result = await runtime.handleHttpRequest({
        method,
        pathname,
        subpath,
        query,
        body: bodyData,
        signal,
      })
      if (result === undefined) {
        return json(res, 404, { ok: false, code: 'not-found' })
      }
      return json(res, 200, { ok: true, result })
    } catch (error) {
      if (signal.aborted && res.destroyed) return
      if (peer.signal?.aborted) return json(res, 403, { ok: false, code: 'forbidden' })
      return requestError(res, error, onError)
    } finally {
      res.off('close', abort)
    }
  }

  // Register prefix first, then exact so single-route test mocks capture the exact route
  // while real WebServer keeps both separate registrations active.
  const offPrefix = webServer.register({
    kind: 'prefix', path: BOTS_ROUTE, auth: 'required',
    handler: createHandler({ subroute: true }),
  })
  const offExact = webServer.register({
    kind: 'exact', path: BOTS_ROUTE, auth: 'required',
    handler: createHandler({ subroute: false }),
  })
  return () => {
    offExact?.()
    offPrefix?.()
    projectSearchContinuations.clear()
  }
}
