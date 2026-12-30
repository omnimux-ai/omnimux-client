import {
  assertLocalWrite,
  readHeader as header,
  requestRejection,
  sendJson,
} from '../http/server.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { parseOfficialConfig } from './config.js'
import { createPromptCatalogService } from './prompt-catalog.js'

const PREFIX = '/omnimux/prompt-catalog'
const NO_STORE = { 'Cache-Control': 'no-store' }
const ZONE_PAGE_RE = /^\/omnimux\/prompt-catalog\/zones\/([^/]+)\/pages\/([^/]+)$/

function isLocalSameOrigin(req) {
  try {
    assertLocalWrite(req, { rejectSameSite: true })
    return true
  } catch {
    return false
  }
}

function mapCatalogError(error) {
  if (error instanceof OmnimuxError) {
    const status = typeof error.status === 'number' && error.status >= 400 && error.status < 600
      ? error.status
      : 502
    return { status, body: { error: error.code || 'prompt-catalog-error', message: error.message } }
  }
  return {
    status: 502,
    body: {
      error: 'prompt-catalog-upstream-error',
      message: error instanceof Error ? error.message : String(error),
    },
  }
}

/**
 * Create a local-only read dispatcher for the public cloud prompt catalog.
 * @param {{
 *   official?: { mount: boolean },
 *   siteBaseUrl?: string,
 *   env?: NodeJS.ProcessEnv,
 *   fetcher?: typeof fetch,
 *   service?: ReturnType<typeof createPromptCatalogService>,
 * }} [deps]
 */
export function createPromptCatalogDispatcher(deps = {}) {
  const official = deps.official ?? parseOfficialConfig(undefined)
  const siteBaseUrl = deps.siteBaseUrl ?? deps.env?.OMNIMUX_SITE_URL
  const service = deps.service ?? createPromptCatalogService({
    siteBaseUrl,
    fetcher: deps.fetcher,
  })

  /**
   * @param {{
   *   method: string,
   *   url: string,
   *   origin?: string,
   *   referer?: string,
   *   secFetchSite?: string,
   *   host?: string,
   *   secure?: boolean,
   * }} req
   */
  async function dispatch(req) {
    if (!official.mount) return { status: 404, body: { error: 'not found' }, headers: NO_STORE }
    const method = String(req.method || 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      return { status: 204, body: {}, headers: NO_STORE }
    }
    if (method !== 'GET') {
      return {
        status: 405,
        body: { error: 'method not allowed' },
        headers: { ...NO_STORE, Allow: 'GET' },
      }
    }
    if (!isLocalSameOrigin(req)) {
      return {
        status: 403,
        body: { error: 'not-local', message: '提示词库读取只接受本机同源页面' },
        headers: NO_STORE,
      }
    }
    const url = new URL(req.url || PREFIX, 'http://127.0.0.1')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    try {
      if (pathname === `${PREFIX}/manifest`) {
        const data = await service.getManifest()
        return { status: 200, body: data, headers: NO_STORE }
      }
      const match = ZONE_PAGE_RE.exec(pathname)
      if (match) {
        let zone
        let page
        try {
          zone = decodeURIComponent(match[1])
          page = decodeURIComponent(match[2])
        } catch {
          return { status: 400, body: { error: 'omnimux-invalid-request', message: 'invalid URL encoding' }, headers: NO_STORE }
        }
        const data = await service.getZonePage(zone, page)
        return { status: 200, body: data, headers: NO_STORE }
      }
      return { status: 404, body: { error: 'not found' }, headers: NO_STORE }
    } catch (error) {
      const mapped = mapCatalogError(error)
      return { ...mapped, headers: NO_STORE }
    }
  }

  return { dispatch }
}

/**
 * Mount `/omnimux/prompt-catalog` on the Host WebServer with fail-closed auth.
 * @param {{ register: (route: { kind: string, path: string, auth: string, handler: Function }) => () => void }} webServer
 * @param {ReturnType<typeof createPromptCatalogDispatcher>} dispatcher
 * @param {{ getConnection?: () => { requestRejection: Function } | undefined }} [deps]
 */
export function registerPromptCatalogRoutes(webServer, dispatcher, deps = {}) {
  const dispose = webServer.register({
    kind: 'prefix',
    path: PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      try {
        const method = (req.method || 'GET').toUpperCase()
        if (method === 'OPTIONS') {
          res.setHeader('Cache-Control', 'no-store')
          sendJson(res, 204, {})
          return
        }
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: rejection === 403 ? 'not-local' : 'request-denied' })
          return
        }
        const result = await dispatcher.dispatch({
          method: req.method || 'GET',
          url: req.url || PREFIX,
          origin: header(req, 'origin'),
          referer: header(req, 'referer'),
          secFetchSite: header(req, 'sec-fetch-site'),
          host: header(req, 'host'),
          secure: Boolean(req.socket?.encrypted),
        })
        if (result.headers) {
          for (const [name, value] of Object.entries(result.headers)) {
            res.setHeader(name, value)
          }
        }
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendJson(res, 500, {
          error: 'internal error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
  })
  return () => {
    dispose()
  }
}
