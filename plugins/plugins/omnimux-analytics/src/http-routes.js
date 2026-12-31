/**
 * Host-side HTTP routes owned by omnimux-analytics:
 * - POST /omnimux-analytics/event        (renderer stage/tab events, closed whitelist)
 * - GET  /omnimux-analytics/local-funnel (de-identified local daily rollup summary)
 */

import { hostRequestRejection, HttpBodyError, readRawBody, sendJson } from '../lib/host-kit.js'
import { MAX_STAGE_ID_LENGTH, MAX_DWELL_MS, RENDERER_EVENT_NAMES, parseStageEvent } from './stage-events.js'

/** Exact ingest route path owned by this plugin. */
export const ANALYTICS_INGEST_PATH = '/omnimux-analytics/event'

/** Exact read-only local rollup summary route owned by this plugin. */
export const ANALYTICS_LOCAL_FUNNEL_PATH = '/omnimux-analytics/local-funnel'

/**
 * Largest accepted request body.
 * A whitelisted page/tab event is ~130 bytes, far below this DoS bound.
 */
export const MAX_INGEST_BODY_BYTES = 4 * 1024

/**
 * @param {{
 *   ingest?: (event: { name: string, data: Record<string, unknown> }) => boolean,
 *   log?: { warn?: (...args: unknown[]) => void },
 * }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createAnalyticsIngestDispatcher(deps) {
  const ingest = typeof deps.ingest === 'function' ? deps.ingest : () => false
  const log = deps.log ?? console

  return async function handleIngest(req, res) {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'method-not-allowed' })
      return
    }

    try {
      let raw
      try {
        raw = (await readRawBody(req, { maxBytes: MAX_INGEST_BODY_BYTES, drainOnOverflow: true })).toString('utf8')
      } catch (error) {
        if (error instanceof HttpBodyError && error.code === 'payload-too-large') {
          sendJson(res, 413, { error: 'body-too-large', maxBytes: MAX_INGEST_BODY_BYTES })
          return
        }
        throw error
      }

      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        sendJson(res, 400, { error: 'invalid-json' })
        return
      }

      const event = parseStageEvent(parsed)
      if (event === undefined) {
        sendJson(res, 400, {
          error: 'invalid-event',
          allowedNames: RENDERER_EVENT_NAMES,
          maxStageIdLength: MAX_STAGE_ID_LENGTH,
          maxDwellMs: MAX_DWELL_MS,
        })
        return
      }

      // Analytics never affects the caller: a dropped event is accepted.
      const queued = ingest(event)
      sendJson(res, 202, { accepted: true, queued })
    } catch (error) {
      log.warn?.(`[omnimux-analytics] ingest failed: ${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, { error: 'internal' })
    }
  }
}

/**
 * @param {{
 *   readLocalFunnel?: (params: { days: number }) => Promise<Record<string, unknown>>,
 *   log?: { warn?: (...args: unknown[]) => void },
 * }} deps
 */
export function createLocalFunnelDispatcher(deps) {
  const readLocalFunnel = deps.readLocalFunnel
  const log = deps.log ?? console

  return async function handleLocalFunnel(req, res) {
    const method = (req.method || 'GET').toUpperCase()
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'method-not-allowed' })
      return
    }
    if (typeof readLocalFunnel !== 'function') {
      sendJson(res, 503, { error: 'local-funnel-unavailable' })
      return
    }
    try {
      const url = new URL(req.url || ANALYTICS_LOCAL_FUNNEL_PATH, 'http://127.0.0.1')
      const rawDays = url.searchParams.get('days')
      let days = 7
      if (rawDays !== null && rawDays !== '') {
        if (rawDays !== '7' && rawDays !== '14' && rawDays !== '30') {
          sendJson(res, 400, { error: 'invalid-days', allowedDays: [7, 14, 30] })
          return
        }
        days = Number(rawDays)
      }
      const payload = await readLocalFunnel({ days })
      sendJson(res, 200, payload)
    } catch (error) {
      if (error && typeof error === 'object' && error.status === 503) {
        sendJson(res, 503, { error: typeof error.code === 'string' ? error.code : 'local-funnel-unavailable' })
        return
      }
      log.warn?.(`[omnimux-analytics] local funnel read failed: ${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, { error: 'internal' })
    }
  }
}

/**
 * @param {{ register: (route: { kind: string, path: string, auth?: string, handler: Function }) => () => void }} webServer
 * @param {(req: any, res: any) => Promise<void>} dispatcher
 * @param {{
 *   getConnection?: () => { requestRejection?: Function } | undefined,
 *   localFunnelDispatcher?: (req: any, res: any) => Promise<void>,
 * }} [deps]
 * @returns {() => void}
 */
export function registerAnalyticsRoutes(webServer, dispatcher, deps = {}) {
  const disposers = []
  const guard = (next) => (req, res, peer) => {
    const rejection = hostRequestRejection(req, deps.getConnection, peer)
    if (rejection !== undefined) {
      sendJson(res, rejection, { error: 'request-denied' })
      return
    }
    return next(req, res)
  }

  disposers.push(webServer.register({
    kind: 'exact',
    path: ANALYTICS_INGEST_PATH,
    auth: 'required',
    handler: guard(dispatcher),
  }))

  if (typeof deps.localFunnelDispatcher === 'function') {
    disposers.push(webServer.register({
      kind: 'exact',
      path: ANALYTICS_LOCAL_FUNNEL_PATH,
      auth: 'required',
      handler: guard(deps.localFunnelDispatcher),
    }))
  }

  return () => {
    for (const dispose of disposers) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
