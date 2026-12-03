/**
 * Loopback HTTP transport for extension → local OmniMux/DSH calls.
 *
 * These endpoints authenticate with the paired bridge token (`X-OmniMux-Bridge-Token`),
 * never with the browser cookie jar. Chromium still attaches every cookie stored for
 * host `127.0.0.1` — and cookies ignore ports — so each local instance that ever
 * set a `dsh-auth-*` cookie leaves another entry the jar never reclaims. A profile
 * with a few hundred of them sends a request header larger than the host's
 * 16 KiB `maxHeaderSize`, and the host answers 431 before any route runs. Users
 * see "save failed, check OmniMux" while the WebSocket bridge is still connected,
 * because that handshake carries no such cookie.
 *
 * Sending no credentials keeps every loopback call independent of that
 * accumulating jar, while attaching the paired bridge token on `/omnimux/inspiration/*`
 * requests satisfies the Host inspiration loopback bridge guard.
 */
export const BRIDGE_TOKEN_HEADER = 'X-OmniMux-Bridge-Token'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
let runtimeBridgeToken = ''

/** Update the in-memory bridge token used by extension loopback requests. */
export function setLoopbackBridgeToken(token: string): void {
  runtimeBridgeToken = typeof token === 'string' ? token.trim() : ''
}

/** Read the paired bridge token from runtime cache or extension storage. */
export async function readStoredBridgeToken(): Promise<string> {
  if (runtimeBridgeToken !== '') return runtimeBridgeToken
  try {
    const storage = typeof chrome !== 'undefined' ? chrome.storage?.local : undefined
    if (!storage || typeof storage.get !== 'function') return ''
    const stored = await Promise.resolve(storage.get('dshSettings')) as { dshSettings?: { token?: unknown } } | undefined
    const token = stored?.dshSettings?.token
    return typeof token === 'string' ? token.trim() : ''
  } catch (err) {
    console.debug?.('[omnimux-browser] readStoredBridgeToken failed:', err instanceof Error ? err.message : String(err))
    return ''
  }
}

function isInspirationLoopbackInput(input: RequestInfo | URL): boolean {
  const rawUrl = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false
    return parsed.pathname === '/omnimux/inspiration' || parsed.pathname.startsWith('/omnimux/inspiration/')
  } catch (err) {
    console.debug?.('[omnimux-browser] invalid loopback URL:', err instanceof Error ? err.message : String(err))
    return false
  }
}

export async function loopbackFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!isInspirationLoopbackInput(input)) {
    return fetch(input, { ...init, credentials: 'omit' })
  }
  const headers = new Headers(init?.headers)
  if (!headers.has(BRIDGE_TOKEN_HEADER) && !headers.has('authorization')) {
    const token = await readStoredBridgeToken()
    if (token !== '') headers.set(BRIDGE_TOKEN_HEADER, token)
  }
  return fetch(input, { ...init, headers, credentials: 'omit' })
}
