import { searchProjectSessions } from './bot-project-search.js'
import { requestRejection } from './request-authorization.js'

const BOTS_ROUTE = '/omnimux/bots'
const MAX_BODY_BYTES = 32 * 1024
const STATUS = new Map([
  ['invalid', 400], ['bad-request', 400], ['not-found', 404], ['workspace-not-found', 404],
  ['closed', 409], ['stale', 409], ['conflict', 409], ['busy', 409], ['limit', 409],
  ['unavailable', 503], ['unknown-delivery', 503], ['creation-unknown', 503],
])

function json(res, status, data) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(data))
}

function requestError(res, error, onError) {
  const code = STATUS.has(error?.code) ? error.code : 'internal'
  if (code === 'internal') onError?.()
  return json(res, STATUS.get(code) ?? 500, { ok: false, code })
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

async function readBody(req) {
  const length = req.headers['content-length']
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    return { status: 413, code: 'body-too-large' }
  }
  const chunks = []
  let total = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      req.resume()
      return { status: 413, code: 'body-too-large' }
    }
    chunks.push(chunk)
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks, total).toString('utf8')) }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { status: 400, code: 'invalid' }
  }
}

export function registerBotRoutes(webServer, runtime, onError, getSessionQuery) {
  return webServer.register({
    kind: 'exact', path: BOTS_ROUTE, auth: 'required',
    async handler(req, res, peer) {
      if (!peer) return json(res, 503, { ok: false, code: 'unavailable' })
      if (peer.principal?.kind !== 'owner' || peer.signal?.aborted) {
        return json(res, 403, { ok: false, code: 'forbidden' })
      }
      const rejection = requestRejection(req, undefined, peer)
      if (rejection !== undefined) return json(res, rejection, { ok: false, code: 'forbidden' })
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
        const body = await readBody(req)
        if (body.status) return json(res, body.status, { ok: false, code: body.code })
        const result = body.data?.action === 'searchProjects'
          ? await searchProjectSessions(body.data.query, {
            getSessionQuery, readOwnedSessionIds: () => runtime.snapshot().ownedSessionIds, signal,
          })
          : await runtime.run(body.data, signal)
        return json(res, 200, { ok: true, result })
      } catch (error) {
        if (signal.aborted && res.destroyed) return
        if (peer.signal?.aborted) return json(res, 403, { ok: false, code: 'forbidden' })
        return requestError(res, error, onError)
      } finally {
        res.off('close', abort)
      }
    },
  })
}
