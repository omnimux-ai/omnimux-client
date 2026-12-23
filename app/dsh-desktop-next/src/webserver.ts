/** Keep upstream HTTP routing while enforcing Fail-Closed route auth, Host credentials for Market, and native browser access. */
import { hostLog, hostOperation } from './host/logging.ts'
import WebServer, { type WebAuthenticationRule, type WebAuthPolicy, type WebRoute, type WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import { expireSurplusSessions, surplusSessionExpiries } from './browser-sessions.ts'
import { decideDesktopBrowserAccess, nextBrowserAccess } from './desktop-browser-access.ts'
import { requestRejection, wrapFallback, wrapRegistration, type ResponderWrappers, type WebFallback, type WebRegistration } from './upstream-family.ts'
import type { Duplex } from 'node:stream'
import { DesktopSelectedFiles, isDesktopSelection, type DesktopSelectedFile } from './desktop-selected-files.ts'

const MARKET_ROUTE = '/api/community-market'
const isMarketRoute = (path: string): boolean => path === MARKET_ROUTE || path.startsWith(`${MARKET_ROUTE}/`)

type RouteAuthMode = WebAuthPolicy | 'deny'

function isKnownAuthPolicy(value: unknown): value is WebAuthPolicy {
  return value === 'anonymous' || value === 'required' || value === 'deny'
}

function normalizeAuthRule(route: object): WebAuthenticationRule | undefined {
  const auth = (route as { readonly auth?: unknown }).auth
  if (auth === undefined) return undefined
  if (typeof auth === 'function') {
    return (request) => {
      try {
        const result = (auth as (req: unknown) => unknown)(request)
        return isKnownAuthPolicy(result) ? result : 'deny'
      } catch {
        return 'deny'
      }
    }
  }
  return isKnownAuthPolicy(auth) ? auth : 'deny'
}

function routeStaticAuthMode(route: object): RouteAuthMode | undefined {
  const auth = (route as { readonly auth?: unknown }).auth
  if (auth === undefined || typeof auth === 'function') return undefined
  return isKnownAuthPolicy(auth) ? auth : 'deny'
}

function upgradeRejectionResponse(status: number): string {
  const reason = status === 401 ? 'Unauthorized' : status === 503 ? 'Service Unavailable' : 'Forbidden'
  return `HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
}

export default class NextWebServer extends WebServer {
  static override Config = WebServer.Config
  private readonly browserSockets = new Set<Duplex>()
  private readonly selectedFiles = new DesktopSelectedFiles()

  /** The Desktop main process reports selections over child IPC. */
  async rememberSelectedFiles(paths: unknown): Promise<void> {
    if (!isDesktopSelection(paths)) throw new Error('Invalid Desktop file selection')
    await this.selectedFiles.remember(paths)
  }

  /** Consume a selection only for requests from the native renderer in this Host generation. */
  async takeSelectedFiles(
    request: Parameters<WebRoute['handler']>[0],
    paths: unknown,
  ): Promise<readonly DesktopSelectedFile[] | null> {
    const access = nextBrowserAccess()
    if (!access || decideDesktopBrowserAccess(access, request) !== 'renderer' || !isDesktopSelection(paths)) return null
    return this.selectedFiles.take(paths)
  }

  /** Revoke existing browser streams as well as new requests; native streams stay alive. */
  setBrowserAccess(enabled: boolean): void {
    const access = nextBrowserAccess()
    if (!access) throw new Error('Native browser-access policy is unavailable')
    access.setOrdinaryBrowserEnabled(enabled)
    if (!enabled) {
      for (const socket of this.browserSockets) socket.destroy()
      this.browserSockets.clear()
    }
  }

  private permits(request: Parameters<WebRoute['handler']>[0]): boolean {
    const access = nextBrowserAccess()
    return !access || decideDesktopBrowserAccess(access, request) !== 'denied'
  }

  /** The same decision for a Fetch request, which carries the client's headers but no socket. */
  private permitsFetch(request: Request): boolean {
    const access = nextBrowserAccess()
    return !access || decideDesktopBrowserAccess(access, { headers: Object.fromEntries(request.headers), url: request.url }) !== 'denied'
  }

  override register(route: WebRegistration): () => void {
    const auth = normalizeAuthRule(route)
    const normalized = auth === undefined ? route : { ...route, auth } as WebRegistration
    return super.register(wrapRegistration(normalized, this.policy(route.path, routeStaticAuthMode(route))))
  }

  override registerFallback(fallback: WebFallback): () => void {
    const auth = typeof fallback === 'function' ? undefined : normalizeAuthRule(fallback)
    const staticAuth = typeof fallback === 'function' ? undefined : routeStaticAuthMode(fallback)
    const normalized = typeof fallback === 'function' || auth === undefined ? fallback : { ...fallback, auth }
    return super.registerFallback(wrapFallback(normalized, this.policy('fallback', staticAuth)))
  }

  private policy(route: string, auth?: RouteAuthMode): ResponderWrappers {
    const market = isMarketRoute(route)
    return {
      // Every responder argument passes through: the Web server hands an admitted Peer as 3rd arg.
      handler: inner => this.observeHttp(route, async (...args) => {
        const [request, response] = args
        if (!this.permits(request)) { response.writeHead(403, { 'cache-control': 'no-store' }); response.end('Browser access is disabled'); return }
        // A token exchange's own writeHead replaces these; the request its redirect causes expires them instead.
        const expiries = surplusSessionExpiries(request.headers.cookie, request.headers.host)
        if (expiries.length > 0) response.setHeader('set-cookie', expiries)
        if (auth === 'deny') {
          response.writeHead(403, { 'cache-control': 'no-store' })
          response.end('Route access denied')
          return
        }
        if (market) {
          const connection = this.ctx.get('connection')
          const rejection = connection === undefined ? 503 : requestRejection(connection, args)
          if (rejection !== undefined) {
            response.writeHead(rejection, { 'cache-control': 'no-store' })
            response.end('Market request authentication required')
            return
          }
        }
        await inner(...args)
      }),
      resource: (inner) => {
        // Market credentials are checked on the request socket, which only a handler sees.
        if (market) throw new Error(`Market route ${route} must be a handler`)
        return async (request, peer) => {
          const end = hostOperation('host.http', 'request', { route, method: request.method }, true)
          try {
            // An HTTP request arrives without a Peer when anonymous; in-process or authorized reads carry Peer.
            if (peer === undefined && !this.permitsFetch(request)) {
              end(undefined, { status: 403 })
              return new Response('Browser access is disabled', { status: 403, headers: { 'cache-control': 'no-store' } })
            }
            if (auth === 'deny') {
              end(undefined, { status: 403 })
              return new Response('Route access denied', { status: 403, headers: { 'cache-control': 'no-store' } })
            }
            const response = await inner(request, peer)
            end(undefined, { status: response.status })
            return peer === undefined ? expireSurplusSessions(request, response) : response
          } catch (error) { end(error); throw error }
        }
      },
    }
  }

  private observeHttp(route: string, handler: WebRoute['handler']): WebRoute['handler'] {
    return async (...args) => {
      const [request, response] = args
      const end = hostOperation('host.http', 'request', { route, method: request.method ?? '' }, true)
      const finish = () => { end(undefined, { status: response.statusCode, aborted: !response.writableFinished }); response.off('finish', finish); response.off('close', finish) }
      response.once('finish', finish); response.once('close', finish)
      try { await handler(...args) } catch (error) { response.off('finish', finish); response.off('close', finish); end(error); throw error }
    }
  }

  override registerUpgrade(route: WebUpgradeRoute): () => void {
    const auth = normalizeAuthRule(route)
    const staticAuth = routeStaticAuthMode(route)
    const normalized = auth === undefined ? route : { ...route, auth }
    return super.registerUpgrade({ ...normalized, handler: (...args) => {
      const [request, socket] = args
      hostLog({ source: 'host.http', event: 'upgrade', fields: { route: route.path }, developer: true })
      if (!this.permits(request)) { socket.end(upgradeRejectionResponse(403)); return }
      if (staticAuth === 'deny') { socket.end(upgradeRejectionResponse(403)); return }
      const access = nextBrowserAccess()
      if (access && decideDesktopBrowserAccess(access, request) === 'browser') {
        this.browserSockets.add(socket)
        socket.once('close', () => this.browserSockets.delete(socket))
      }
      return route.handler(...args)
    } })
  }
}
