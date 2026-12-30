/**
 * Authenticated HTTP endpoints for session rewind preview and execution.
 */

import { readJsonBody, requestRejection, sendJson } from '../http/server.js'
import { RewindServiceError } from './rewind-service.js'

export const SESSION_REWIND_PREVIEW_ROUTE = '/omnimux/session-rewind/preview'
export const SESSION_REWIND_EXECUTE_ROUTE = '/omnimux/session-rewind/execute'
const MAX_EXECUTE_BODY_BYTES = 64 * 1024

function sendRewindError(res, error) {
  if (error instanceof RewindServiceError) {
    sendJson(res, error.status, {
      ok: false,
      error: error.code,
      message: error.message,
    })
    return
  }
  if (error?.code === 'request_too_large') {
    sendJson(res, 413, { ok: false, error: 'request-too-large' })
    return
  }
  sendJson(res, 500, { ok: false, error: 'rewind-failed' })
}

/**
 * Register authenticated preview and execute routes for session rewind.
 *
 * @param {{ register: (route: { kind: string, path: string, auth?: string, handler: Function }) => () => void }} webServer
 * @param {{
 *   service: { preview: Function, execute: Function },
 *   getConnection?: () => unknown,
 * }} deps
 */
export function registerSessionRewindRoutes(webServer, deps) {
  if (!webServer || typeof webServer.register !== 'function') return () => {}
  const service = deps?.service
  if (!service || typeof service.preview !== 'function' || typeof service.execute !== 'function') {
    return () => {}
  }

  const offPreview = webServer.register({
    kind: 'exact',
    path: SESSION_REWIND_PREVIEW_ROUTE,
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
        url = new URL(req.url ?? SESSION_REWIND_PREVIEW_ROUTE, 'http://127.0.0.1')
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid-url' })
        return
      }
      const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
      const messageId = (url.searchParams.get('messageId') ?? '').trim()
      if (!sessionId || !messageId) {
        sendJson(res, 400, { ok: false, error: 'missing-params' })
        return
      }
      try {
        const result = await service.preview({ sessionId, messageId })
        sendJson(res, 200, result)
      } catch (error) {
        sendRewindError(res, error)
      }
    },
  })

  const offExecute = webServer.register({
    kind: 'exact',
    path: SESSION_REWIND_EXECUTE_ROUTE,
    auth: 'required',
    async handler(req, res, peer) {
      const rejection = requestRejection(req, deps.getConnection, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { ok: false, error: 'request-denied' })
        return
      }
      const method = (req.method || 'POST').toUpperCase()
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      let body
      try {
        body = await readJsonBody(req, MAX_EXECUTE_BODY_BYTES)
      } catch (error) {
        sendRewindError(res, error)
        return
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { ok: false, error: 'invalid-json' })
        return
      }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
      const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : ''
      if (!sessionId || !messageId) {
        sendJson(res, 400, { ok: false, error: 'missing-params' })
        return
      }
      const restoreArtifacts = body.restoreArtifacts === true
      const artifactIds = Array.isArray(body.artifactIds)
        ? body.artifactIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())
        : undefined
      try {
        const result = await service.execute({
          sessionId,
          messageId,
          restoreArtifacts,
          artifactIds,
        })
        sendJson(res, 200, result)
      } catch (error) {
        sendRewindError(res, error)
      }
    },
  })

  return () => {
    if (typeof offExecute === 'function') offExecute()
    if (typeof offPreview === 'function') offPreview()
  }
}
