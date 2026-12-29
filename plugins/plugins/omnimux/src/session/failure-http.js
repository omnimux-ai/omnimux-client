import { requestRejection, sendJson } from '../http/server.js'

export const SESSION_FAILURE_ROUTE = '/omnimux/session-failure'

function parseOptionalInt(raw, { min = 0 } = {}) {
  if (raw === null || raw === undefined || raw === '') return undefined
  if (!/^\d+$/.test(raw)) return undefined
  const value = Number.parseInt(raw, 10)
  return Number.isSafeInteger(value) && value >= min ? value : undefined
}

/**
 * Read-only HTTP endpoint exposing redacted per-session failure metadata for
 * the in-place `TurnFailureRecoveryCard`.
 *
 * @param {{ register: (route: { kind: string, path: string, auth?: string, handler: Function }) => () => void }} webServer
 * @param {{ tracker: { getFailure: Function }, getConnection?: () => unknown }} deps
 */
export function registerSessionFailureRoutes(webServer, deps) {
  if (!webServer || typeof webServer.register !== 'function') return () => {}
  const tracker = deps?.tracker
  if (!tracker || typeof tracker.getFailure !== 'function') return () => {}

  return webServer.register({
    kind: 'exact',
    path: SESSION_FAILURE_ROUTE,
    auth: 'required',
    async handler(req, res, peer) {
      const rejection = requestRejection(req, deps.getConnection, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { ok: false, error: 'request-denied' })
        return
      }
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }

      let url
      try {
        url = new URL(req.url ?? SESSION_FAILURE_ROUTE, 'http://127.0.0.1')
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid-url' })
        return
      }

      const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
      if (!sessionId) {
        sendJson(res, 400, { ok: false, error: 'session-required' })
        return
      }
      const seq = parseOptionalInt(url.searchParams.get('seq'), { min: 1 })
      const turn = parseOptionalInt(url.searchParams.get('turn'), { min: 0 })

      const failure = tracker.getFailure(sessionId, {
        ...(seq !== undefined ? { seq } : {}),
        ...(turn !== undefined ? { turn } : {}),
      })
      sendJson(res, 200, {
        ok: true,
        sessionId,
        failure: failure ?? null,
      })
    },
  })
}
