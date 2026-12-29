/**
 * The pairing HTTP surface: request → approve → status, plus the bare approval
 * page. Split out of `index.ts` so the routing stays readable and testable on
 * its own.
 *
 * Admission rules live in `pairing.ts`; this file only wires them to routes.
 *
 * @module
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import {
  BRIDGE_PAIR_PATH,
  BRIDGE_PAIR_START_PATH,
  BRIDGE_PAIR_PENDING_PATH,
  BRIDGE_PAIR_APPROVE_PATH,
  BRIDGE_PAIR_CANCEL_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
  BRIDGE_PATH,
  BRIDGE_STATUS_PATH,
  type BridgeStatus,
  type PairingPendingResponse,
} from './protocol.ts'
import {
  PairingRequests,
  SAFE_DESKTOP_DEEP_LINK_REQUEST_ID_RE,
  SAFE_DESKTOP_PROTOCOL_SCHEME_RE,
  pairingApprovalAllowed,
  pairingDesktopGuidanceHtml,
  pairingPageHtml,
  pairingRequestAllowed,
  pairingStartHopHtml,
  shortCode,
} from './pairing.ts'

/** What the routes need from the host. */
export interface PairingRouteDeps {
  /** The host's own port, used for the approval-origin check and the page URL. */
  port: () => number
  /** The bridge token handed out once a request is approved. */
  token: () => string
  /** Loopback predicate (injected so tests can drive both sides). */
  isLoopback: (address: string | undefined) => boolean
  /** Host UI language preference (`'zh'` | `'en'`). Optional for legacy callers. */
  locale?: () => string
  /**
   * Host session admission check (`connection.requestRejection` or DSH 0.2.3+ admitted peer).
   * Fails closed with 503 when absent or throwing.
   */
  authorizeHost?: (req: IncomingMessage, peer?: unknown) => 401 | 403 | 503 | undefined
  /** Ask the embedding Desktop shell to restore and focus its window for a live pending GET. */
  revealDesktop?: () => void
  /** Channel-isolated OS protocol scheme advertised by the embedding Desktop shell. */
  desktopProtocolScheme?: () => string | undefined
}

function buildPairingDeepLink(deps: PairingRouteDeps, requestId: string): string | undefined {
  const scheme = deps.desktopProtocolScheme?.()
  if (typeof scheme !== 'string' || !SAFE_DESKTOP_PROTOCOL_SCHEME_RE.test(scheme)) return undefined
  if (!SAFE_DESKTOP_DEEP_LINK_REQUEST_ID_RE.test(requestId)) return undefined
  return `${scheme}://pair?request=${encodeURIComponent(requestId)}`
}

function triggerDesktopReveal(deps: PairingRouteDeps, requests: PairingRequests, requestId: string): void {
  if (typeof deps.revealDesktop !== 'function') return
  if (!requests.claimReveal(requestId)) return
  try {
    deps.revealDesktop()
  } catch (err) {
    const errorName = err instanceof Error ? err.name : 'Error'
    console.warn(`[omnimux-browser] desktop reveal skipped (${errorName})`)
  }
}

function resolvePairingLocale(deps: PairingRouteDeps, req: IncomingMessage): 'zh' | 'en' {
  const fromDeps = typeof deps.locale === 'function' ? deps.locale() : undefined
  if (typeof fromDeps === 'string' && fromDeps.trim() !== '') {
    return fromDeps.toLowerCase().startsWith('en') ? 'en' : 'zh'
  }
  const acceptLang = req.headers['accept-language']
  const header = (Array.isArray(acceptLang) ? acceptLang[0] : acceptLang) ?? ''
  return header.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

const NO_STORE = { 'cache-control': 'no-store' } as const
const PAGE_SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const

/** Read one small JSON body; pairing payloads are ids and anti-CSRF tokens. */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.from(chunk as Buffer)
      size += buffer.length
      if (size > 2048) return null
      chunks.push(buffer)
    }
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', ...NO_STORE })
  res.end(JSON.stringify(body))
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE })
  res.end(body)
}

type HostAuthDeps = {
  authorizeHost?: ((req: IncomingMessage, peer?: unknown) => 401 | 403 | 503 | undefined) | undefined
}

function hostRejectionStatus(deps: HostAuthDeps, req: IncomingMessage, peer?: unknown): number | undefined {
  if (typeof deps.authorizeHost !== 'function') return 503
  try {
    const raw = deps.authorizeHost(req, peer)
    if (raw === undefined) return undefined
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= 400 && raw <= 599 ? raw : 403
  } catch {
    return 503
  }
}

function normalizedSecFetchSite(req: IncomingMessage): string | undefined {
  const raw = req.headers['sec-fetch-site']
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase()
  return value === undefined || value === '' ? undefined : value
}

function secFetchSiteAllowed(req: IncomingMessage): boolean {
  const value = normalizedSecFetchSite(req)
  if (value === undefined) return true
  return value === 'same-origin' || value === 'none'
}

function secFetchSiteNotCrossSite(req: IncomingMessage): boolean {
  const value = normalizedSecFetchSite(req)
  return value !== 'cross-site'
}

function readSingleHeader(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name]
  if (Array.isArray(raw)) return undefined
  const value = raw?.trim().toLowerCase()
  return value === undefined || value === '' ? undefined : value
}

function isTopLevelDocumentNavigation(req: IncomingMessage): boolean {
  return readSingleHeader(req, 'sec-fetch-mode') === 'navigate'
    && readSingleHeader(req, 'sec-fetch-dest') === 'document'
}

function hostHeaderAllowed(req: IncomingMessage, port: number): boolean {
  const raw = req.headers.host
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase()
  if (value === undefined || value === '') return true
  return value === `127.0.0.1:${port}` || value === `localhost:${port}` || value === `[::1]:${port}`
}

export type PairingWebRoute = Omit<WebRoute, 'handler'> & {
  auth: 'anonymous' | 'required'
  handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>
}

/**
 * Build the pairing routes.
 *
 * @param deps - host port, token source, loopback predicate, and Host session guard.
 * @returns the routes to register on the host web server.
 */
export function createPairingRoutes(deps: PairingRouteDeps): PairingWebRoute[] {
  const requests = new PairingRequests()

  /** The page the user approves from; requires an authenticated Host session and embeds a one-time CSRF token. */
  const pageRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection !== undefined) {
        sendText(res, rejection, rejection === 503 ? 'auth unavailable' : 'unauthorized')
        return
      }
      if (!secFetchSiteAllowed(req) || !hostHeaderAllowed(req, deps.port()) || !pairingRequestAllowed(req.socket.remoteAddress, req.headers.origin, deps.isLoopback)) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(res, 405, 'method not allowed')
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...PAGE_SECURITY_HEADERS })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      const id = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('request') ?? ''
      // Only a pending request receives the bound one-time CSRF token; stale,
      // cancelled, or already-approved requests render without a usable token.
      const state = requests.hostState(id)
      const pending = state === 'pending'
      const csrfToken = pending ? (requests.csrfTokenFor(id) ?? '') : ''
      res.end(pairingPageHtml(
        pending ? id : '',
        pending ? shortCode(id) : '——————',
        csrfToken,
        { locale: resolvePairingLocale(deps, req), expired: !pending, status: state },
      ))
    },
  }

  const startRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_START_PATH,
    auth: 'anonymous',
    handler: (req, res, peer) => {
      if (
        !strictLoopbackHostHeader(req, deps.port())
        || Array.isArray(req.headers.origin)
        || !pairingRequestAllowed(req.socket.remoteAddress, req.headers.origin, deps.isLoopback)
      ) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(res, 405, 'method not allowed')
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const id = url.searchParams.get('request') ?? ''
      const hopped = url.searchParams.get('hop') === '1'
      const site = normalizedSecFetchSite(req)
      const locale = resolvePairingLocale(deps, req)

      const hasExtensionOrigin = req.headers.origin !== undefined
      if (site === 'cross-site' || site === 'same-site' || hasExtensionOrigin) {
        if ((site === 'cross-site' || site === 'same-site') && !isTopLevelDocumentNavigation(req)) {
          sendText(res, 403, 'forbidden')
          return
        }
        if (!hopped) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...PAGE_SECURITY_HEADERS })
          res.end(req.method === 'HEAD' ? undefined : pairingStartHopHtml(id, { locale }))
          return
        }
        const rejection = hostRejectionStatus(deps, req, peer)
        if (rejection === 503) {
          sendText(res, 503, 'auth unavailable')
          return
        }
        const state = requests.hostState(id)
        const pending = state === 'pending'
        if (pending && req.method === 'GET' && rejection !== undefined) triggerDesktopReveal(deps, requests, id)
        const deepLinkUrl = pending ? buildPairingDeepLink(deps, id) : undefined
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...PAGE_SECURITY_HEADERS })
        res.end(req.method === 'HEAD' ? undefined : pairingDesktopGuidanceHtml(
          pending ? id : '',
          pending ? shortCode(id) : '——————',
          { locale, expired: !pending, status: state, deepLinkUrl },
        ))
        return
      }

      if (!secFetchSiteAllowed(req)) {
        sendText(res, 403, 'forbidden')
        return
      }

      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection === 503) {
        sendText(res, 503, 'auth unavailable')
        return
      }
      if (rejection === undefined) {
        res.writeHead(303, {
          location: `${BRIDGE_PAIR_PATH}?request=${encodeURIComponent(id)}`,
          ...NO_STORE,
          'referrer-policy': 'no-referrer',
        })
        res.end()
        return
      }
      const state = requests.hostState(id)
      const pending = state === 'pending'
      if (pending && req.method === 'GET') triggerDesktopReveal(deps, requests, id)
      const deepLinkUrl = pending ? buildPairingDeepLink(deps, id) : undefined
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...PAGE_SECURITY_HEADERS })
      res.end(req.method === 'HEAD' ? undefined : pairingDesktopGuidanceHtml(
        pending ? id : '',
        pending ? shortCode(id) : '——————',
        { locale, expired: !pending, status: state, deepLinkUrl },
      ))
    },
  }

  const pendingRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_PENDING_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
        return
      }
      const port = deps.port()
      if (
        !deps.isLoopback(req.socket.remoteAddress)
        || !secFetchSiteAllowed(req)
        || !strictLoopbackHostHeader(req, port)
        || !sameHostLoopbackOrigin(req, port)
      ) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'GET') {
        sendText(res, 405, 'method not allowed')
        return
      }
      sendJson(res, 200, {
        pending: requests.pendingForHost(),
      } satisfies PairingPendingResponse)
    },
  }

  const requestRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_REQUEST_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      if (!secFetchSiteNotCrossSite(req) || !hostHeaderAllowed(req, deps.port()) || !pairingRequestAllowed(req.socket.remoteAddress, req.headers.origin, deps.isLoopback)) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        sendText(res, 405, 'method not allowed')
        return
      }
      const request = requests.create()
      sendJson(res, 200, {
        requestId: request.id,
        code: shortCode(request.id),
        approveUrl: `http://127.0.0.1:${deps.port()}${BRIDGE_PAIR_START_PATH}?request=${encodeURIComponent(request.id)}`,
      })
    },
  }

  const approveRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_APPROVE_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
        return
      }
      // Only the host's own authenticated page may approve: same-origin, loopback, Host header, and valid bound CSRF token.
      if (!secFetchSiteAllowed(req) || !hostHeaderAllowed(req, deps.port()) || !pairingApprovalAllowed(req.socket.remoteAddress, req.headers.origin, deps.port(), deps.isLoopback)) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        sendText(res, 405, 'method not allowed')
        return
      }
      void readJson(req).then((body) => {
        const id = typeof body?.requestId === 'string' ? body.requestId : ''
        const csrfToken = typeof body?.csrfToken === 'string' ? body.csrfToken : ''
        if (id === '') {
          sendJson(res, 404, { error: 'unknown-request' })
          return
        }
        const outcome = requests.approveWithCsrf(id, csrfToken)
        if (outcome === 'invalid-csrf') {
          sendJson(res, 403, { error: 'invalid-csrf' })
          return
        }
        if (outcome === 'already-approved') {
          sendJson(res, 404, { error: 'already-decided', status: 'approved' })
          return
        }
        if (outcome === 'already-cancelled') {
          sendJson(res, 404, { error: 'already-decided', status: 'cancelled' })
          return
        }
        if (outcome === 'unknown') {
          sendJson(res, 404, { error: 'unknown-request' })
          return
        }
        sendJson(res, 200, { approved: true })
      })
    },
  }

  const cancelRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_CANCEL_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
        return
      }
      if (!secFetchSiteAllowed(req) || !hostHeaderAllowed(req, deps.port()) || !pairingApprovalAllowed(req.socket.remoteAddress, req.headers.origin, deps.port(), deps.isLoopback)) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        sendText(res, 405, 'method not allowed')
        return
      }
      void readJson(req).then((body) => {
        const id = typeof body?.requestId === 'string' ? body.requestId : ''
        const csrfToken = typeof body?.csrfToken === 'string' ? body.csrfToken : ''
        if (id === '') {
          sendJson(res, 404, { error: 'unknown-request' })
          return
        }
        const outcome = requests.cancelWithCsrf(id, csrfToken)
        if (outcome === 'invalid-csrf') {
          sendJson(res, 403, { error: 'invalid-csrf' })
          return
        }
        if (outcome === 'already-approved') {
          sendJson(res, 404, { error: 'already-decided', status: 'approved' })
          return
        }
        if (outcome === 'already-cancelled') {
          sendJson(res, 404, { error: 'already-decided', status: 'cancelled' })
          return
        }
        if (outcome === 'unknown') {
          sendJson(res, 404, { error: 'unknown-request' })
          return
        }
        sendJson(res, 200, { cancelled: true })
      })
    },
  }

  const statusRoute: PairingWebRoute = {
    kind: 'exact',
    path: BRIDGE_PAIR_STATUS_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      if (!secFetchSiteNotCrossSite(req) || !hostHeaderAllowed(req, deps.port()) || !pairingRequestAllowed(req.socket.remoteAddress, req.headers.origin, deps.isLoopback)) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'GET') {
        sendText(res, 405, 'method not allowed')
        return
      }
      const id = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('request') ?? ''
      const state = requests.poll(id)
      if (state === 'cancelled') {
        requests.consume(id)
        sendJson(res, 200, { state })
        return
      }
      if (state === 'approved') {
        // Single delivery: the id is spent the moment the token leaves the host.
        requests.consume(id)
        sendJson(res, 200, { state, token: deps.token() })
        return
      }
      sendJson(res, 200, { state })
    },
  }

  return [pageRoute, startRoute, pendingRoute, requestRoute, approveRoute, cancelRoute, statusRoute]
}

/** Dependencies for the host-authenticated bridge connection status route. */
export interface BridgeStatusRouteDeps {
  /** The host's own port, validated against same-origin Host and Origin headers. */
  port: () => number
  /** Loopback predicate (injected so tests can drive both sides). */
  isLoopback: (address: string | undefined) => boolean
  /** Returns whether an authenticated Chrome extension WebSocket is currently live. */
  isConnected: () => boolean
  /** Host session admission check; fails closed with 503 when absent or throwing. */
  authorizeHost?: (req: IncomingMessage, peer?: unknown) => 401 | 403 | 503 | undefined
}

function strictLoopbackHostHeader(req: IncomingMessage, port: number): boolean {
  const raw = req.headers.host
  if (typeof raw !== 'string' || raw === '') return false
  return raw === `127.0.0.1:${port}` || raw === `localhost:${port}` || raw === `[::1]:${port}`
}

function sameHostLoopbackOrigin(req: IncomingMessage, port: number): boolean {
  const rawOrigin = req.headers.origin
  if (rawOrigin === undefined) return true
  if (Array.isArray(rawOrigin)) return false
  const validLoopbackOrigin = rawOrigin === `http://127.0.0.1:${port}`
    || rawOrigin === `http://localhost:${port}`
    || rawOrigin === `http://[::1]:${port}`
  if (!validLoopbackOrigin) return false
  const rawHost = req.headers.host
  if (typeof rawHost !== 'string' || rawHost === '') return false
  return rawOrigin === `http://${rawHost}`
}

/**
 * Host-authenticated loopback-only bridge status route (`/ext/bridge-status`).
 * Serves `{ wsUrl, connected }` strictly to same-origin Host UI callers with zero CORS headers.
 */
export function createBridgeStatusRoute(deps: BridgeStatusRouteDeps): PairingWebRoute {
  return {
    kind: 'exact',
    path: BRIDGE_STATUS_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const rejection = hostRejectionStatus(deps, req, peer)
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
        return
      }
      const port = deps.port()
      if (
        !deps.isLoopback(req.socket.remoteAddress)
        || !secFetchSiteAllowed(req)
        || !strictLoopbackHostHeader(req, port)
        || !sameHostLoopbackOrigin(req, port)
      ) {
        sendText(res, 403, 'forbidden')
        return
      }
      if (req.method !== 'GET') {
        sendText(res, 405, 'method not allowed')
        return
      }
      sendJson(res, 200, {
        wsUrl: `ws://127.0.0.1:${port}${BRIDGE_PATH}`,
        connected: Boolean(deps.isConnected()),
      } satisfies BridgeStatus)
    },
  }
}
