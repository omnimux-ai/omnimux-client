import { readJsonBody, requestRejection, sendJson } from '../http/server.js'

const APPROVALS_PENDING_PATH = '/omnimux/approvals/pending'
const APPROVALS_PREFIX = '/omnimux/approvals/'
const RESOLVE_PATH_RE = /^\/omnimux\/approvals\/([A-Za-z0-9_-]{8,128})\/resolve$/

const RESPONSE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
})

function json(res, status, data) {
  sendJson(res, status, data, { skipIfEnded: true, headers: RESPONSE_HEADERS })
}

function parseUrl(req) {
  try {
    return new URL(req.url || APPROVALS_PENDING_PATH, 'http://127.0.0.1')
  } catch {
    return null
  }
}

/**
 * Register authenticated HTTP endpoints for interactive cost/risk approvals:
 * - GET /omnimux/approvals/pending?sessionId=<id>
 * - POST /omnimux/approvals/:id/resolve
 */
export function registerInteractiveConfirmRoutes(webServer, { interactiveConfirm, getConnection }) {
  if (!webServer || typeof webServer.register !== 'function' || !interactiveConfirm) {
    return () => {}
  }

  const disposers = []

  disposers.push(webServer.register({
    kind: 'exact',
    path: APPROVALS_PENDING_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') {
        json(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      const rejection = requestRejection(req, getConnection, peer)
      if (rejection !== undefined) {
        json(res, rejection, { ok: false, error: 'request-denied' })
        return
      }
      const parsed = parseUrl(req)
      if (!parsed) {
        json(res, 400, { ok: false, error: 'invalid-url' })
        return
      }
      const sessionId = parsed.searchParams.get('sessionId') || ''
      const approvals = interactiveConfirm.listPending(sessionId)
      json(res, 200, { ok: true, approvals })
    },
  }))

  disposers.push(webServer.register({
    kind: 'prefix',
    path: APPROVALS_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      const parsed = parseUrl(req)
      const match = parsed ? RESOLVE_PATH_RE.exec(parsed.pathname) : null
      if (!match) {
        json(res, 404, { ok: false, error: 'not-found' })
        return
      }
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      const rejection = requestRejection(req, getConnection, peer)
      if (rejection !== undefined) {
        json(res, rejection, { ok: false, error: 'request-denied' })
        return
      }
      const body = await readJsonBody(req)
      if (!body || typeof body !== 'object') {
        json(res, 400, { ok: false, error: 'invalid-json' })
        return
      }
      const result = interactiveConfirm.resolve(match[1], body)
      if (!result.ok) {
        json(res, result.code === 'not-found' ? 404 : 400, { ok: false, error: result.code })
        return
      }
      json(res, 200, result)
    },
  }))

  return () => {
    for (const dispose of disposers) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
