/**
 * Extension Origin admission hook for the bridge's anonymous routes on dsh 0.2.3+.
 *
 * `@deepseek-ai/dsh-client-connection` rejects non-HTTP(S) `Origin` headers
 * (including `chrome-extension://` and `moz-extension://`) inside its global
 * `webserver/authorize` listener before a route's `auth: 'anonymous'` policy is
 * checked. Registering this guard with `{ prepend: true }` admits genuine
 * extension callers on the four anonymous bridge endpoints while preserving
 * Host/DNS-rebinding, `Sec-Fetch-Site`, and loopback boundaries.
 *
 * @module
 */

import type { WebAdmission, WebAuthPolicy, WebAuthRequest } from '@deepseek-ai/dsh-host-webserver'
import {
  BRIDGE_CONFIG_PATH,
  BRIDGE_PAIR_START_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
  BRIDGE_PATH,
} from './protocol.ts'

/** Extension origin pattern shared with `pairing.ts` and existing integration tests. */
export const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[a-z0-9-]+$/iu

/** Exact anonymous HTTP / WebSocket paths that accept browser extension callers. */
export const EXTENSION_ANONYMOUS_PATHS: ReadonlySet<string> = new Set([
  BRIDGE_PATH,
  BRIDGE_CONFIG_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
])

const EXTENSION_HTTP_PATHS: ReadonlySet<string> = new Set([
  BRIDGE_CONFIG_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
])

const MULTIPLE_HEADER = Symbol('multiple-header')

/** Inputs needed from the bridge mount to validate Host/loopback bounds. */
export interface ExtensionOriginAuthDeps {
  /** Listening port of `ctx.webServer`; `undefined` fails closed for loopback checks. */
  port: () => number | undefined
  /** Loopback IP predicate shared with the bridge server and pairing routes. */
  isLoopback: (address: string | undefined) => boolean
}

function readHeader(
  headers: WebAuthRequest['headers'],
  name: string,
): string | typeof MULTIPLE_HEADER | undefined {
  if (typeof (headers as Headers).get === 'function') {
    const value = (headers as Headers).get(name)
    return value === null ? undefined : value
  }
  const target = name.toLowerCase()
  for (const [key, raw] of Object.entries(headers as Record<string, string | readonly string[] | undefined>)) {
    if (key.toLowerCase() !== target) continue
    if (Array.isArray(raw)) return MULTIPLE_HEADER
    return typeof raw === 'string' ? raw : undefined
  }
  return undefined
}

function isLoopbackHostForPort(host: string, port: number | undefined): boolean {
  if (port === undefined) return false
  const normalized = host.toLowerCase()
  return normalized === `127.0.0.1:${port}`
    || normalized === `localhost:${port}`
    || normalized === `[::1]:${port}`
}

function isValidHostAuthority(host: string): boolean {
  try {
    const parsed = new URL(`http://${host}`)
    return parsed.username === '' && parsed.password === '' && parsed.host === host.toLowerCase()
  } catch {
    return false
  }
}

/**
 * Authorize browser extension requests on anonymous bridge routes before
 * `dsh-client-connection`'s HTTP(S)-only origin check runs.
 *
 * Returns `undefined` for non-anonymous routes, unrelated paths, absent
 * `Origin` headers, and non-extension `Origin` headers so DSH's standard trust
 * fence handles them unchanged.
 */
export function authorizeExtensionBridgeRequest(
  request: WebAuthRequest,
  policy: WebAuthPolicy,
  deps: ExtensionOriginAuthDeps,
): WebAdmission | undefined {
  if (policy !== 'anonymous') return undefined
  const pathname = request.url.pathname
  const isPairStart = pathname === BRIDGE_PAIR_START_PATH
  if (!isPairStart && !EXTENSION_ANONYMOUS_PATHS.has(pathname)) return undefined

  if (isPairStart) {
    if (request.transport !== 'http') return { kind: 'deny', status: 403 }

    const origin = readHeader(request.headers, 'origin')
    if (origin === MULTIPLE_HEADER) return { kind: 'deny', status: 403 }
    if (origin !== undefined && !EXTENSION_ORIGIN_RE.test(origin.trim())) {
      return { kind: 'deny', status: 403 }
    }

    const host = readHeader(request.headers, 'host')
    if (host === MULTIPLE_HEADER || typeof host !== 'string') return { kind: 'deny', status: 403 }
    const normalizedHost = host.trim()
    if (normalizedHost === '') return { kind: 'deny', status: 403 }

    const remoteAddress = (request.socket as { readonly remoteAddress?: string } | undefined)?.remoteAddress
    if (!deps.isLoopback(remoteAddress)) return { kind: 'deny', status: 403 }
    if (!isLoopbackHostForPort(normalizedHost, deps.port())) return { kind: 'deny', status: 403 }

    const secFetchSite = readHeader(request.headers, 'sec-fetch-site')
    if (secFetchSite === MULTIPLE_HEADER) return { kind: 'deny', status: 403 }
    const normalizedSite = typeof secFetchSite === 'string' ? secFetchSite.trim().toLowerCase() : undefined
    const method = (request.method ?? '').toUpperCase()
    if (normalizedSite === 'cross-site' || normalizedSite === 'same-site') {
      if (method !== 'GET' && method !== 'HEAD') return { kind: 'deny', status: 403 }
      const mode = readHeader(request.headers, 'sec-fetch-mode')
      const dest = readHeader(request.headers, 'sec-fetch-dest')
      if (mode === MULTIPLE_HEADER || dest === MULTIPLE_HEADER) return { kind: 'deny', status: 403 }
      if (mode?.trim().toLowerCase() !== 'navigate' || dest?.trim().toLowerCase() !== 'document') {
        return { kind: 'deny', status: 403 }
      }
      return { kind: 'allow' }
    }
    if (origin !== undefined) {
      if (method !== 'GET' && method !== 'HEAD') return { kind: 'deny', status: 403 }
      return { kind: 'allow' }
    }
    return undefined
  }

  const origin = readHeader(request.headers, 'origin')
  if (origin === MULTIPLE_HEADER) return { kind: 'deny', status: 403 }
  if (origin === undefined) return undefined
  if (!EXTENSION_ORIGIN_RE.test(origin.trim())) return undefined

  const secFetchSite = readHeader(request.headers, 'sec-fetch-site')
  if (secFetchSite === MULTIPLE_HEADER) return { kind: 'deny', status: 403 }
  if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') {
    return { kind: 'deny', status: 403 }
  }

  const host = readHeader(request.headers, 'host')
  if (host === MULTIPLE_HEADER || typeof host !== 'string') return { kind: 'deny', status: 403 }
  const normalizedHost = host.trim()
  if (normalizedHost === '') return { kind: 'deny', status: 403 }

  const remoteAddress = (request.socket as { readonly remoteAddress?: string } | undefined)?.remoteAddress
  const port = deps.port()

  if (EXTENSION_HTTP_PATHS.has(request.url.pathname)) {
    if (request.transport !== 'http') return { kind: 'deny', status: 403 }
    if (!deps.isLoopback(remoteAddress)) return { kind: 'deny', status: 403 }
    if (!isLoopbackHostForPort(normalizedHost, port)) return { kind: 'deny', status: 403 }
    return { kind: 'allow' }
  }

  if (request.url.pathname === BRIDGE_PATH) {
    if (request.transport !== 'upgrade') return { kind: 'deny', status: 403 }
    if (deps.isLoopback(remoteAddress)) {
      if (!isLoopbackHostForPort(normalizedHost, port)) return { kind: 'deny', status: 403 }
    } else if (!isValidHostAuthority(normalizedHost)) {
      return { kind: 'deny', status: 403 }
    }
    return { kind: 'allow' }
  }

  return undefined
}
