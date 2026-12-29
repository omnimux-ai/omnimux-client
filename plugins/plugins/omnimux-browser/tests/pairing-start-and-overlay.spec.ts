/**
 * Real-host integration tests for the one-click pairing fix (Issue #1446):
 * - `/ext/pair/start` anonymous loopback top-level navigation hop + desktop guidance
 * - `/ext/pair/pending` host-authenticated lookup for desktop `shell.overlay`
 * - `src/client.js` `PairingApprovalOverlay` lifecycle via JSDOM
 *
 * Wired against REAL `@deepseek-ai/dsh-host-webserver` and REAL
 * `@deepseek-ai/dsh-client-connection` in production mount order.
 */

import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import { Peer, type PeerScope } from '@deepseek-ai/dsh-client-connection'
import * as BridgeBrowser from '../src/index.ts'
import { authorizeExtensionBridgeRequest } from '../src/extension-origin-auth.ts'
import {
  BRIDGE_PAIR_APPROVE_PATH,
  BRIDGE_PAIR_CANCEL_PATH,
  BRIDGE_PAIR_PATH,
  BRIDGE_PAIR_PENDING_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_START_PATH,
  BRIDGE_PAIR_STATUS_PATH,
} from '../src/protocol.ts'
import { isLoopbackAddress } from '../src/server.ts'
import { pairingDesktopGuidanceHtml, pairingStartHopHtml } from '../src/pairing.ts'

const TOKEN = 'pair-fix-bridge-token-0123456789abcdef'
const CHROME_EXT_ORIGIN = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HOST_COOKIE = 'dsh-test-session=valid-owner'

let root: string | undefined
let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  root = undefined
})

const MockGateway = {
  name: 'mock-gateway',
  apply(innerCtx: Context): void {
    innerCtx.provide('typertGateway' as never, {
      wireStream: {
        async open(
          _endpoint: string,
          _payload: unknown,
          _uplink: AsyncIterable<unknown>,
          _peer: PeerScope,
          signal: AbortSignal,
        ): Promise<AsyncIterable<unknown>> {
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'ready', clientId: 'test-client', host: { home: root ?? '/tmp' } }
              await new Promise<void>((resolveDone) => {
                signal.addEventListener('abort', () => { resolveDone() }, { once: true })
              })
            },
          }
        },
        failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
      },
      async invoke() {
        return { accepted: true }
      },
    } as never)
  },
}

function readCookie(headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>): string | undefined {
  if (headers instanceof Headers) return headers.get('cookie') ?? undefined
  const raw = headers.cookie
  return typeof raw === 'string' ? raw : undefined
}

async function bootRealHost(options?: {
  desktopActions?: { revealWindow?: () => void; protocolScheme?: string }
}): Promise<{ port: number; base: string }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-pair-start-'))
  ctx = new Context()
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(ClientConnection, {})
  await new Promise((resolveDone) => setTimeout(resolveDone, 20))
  const ownerPeer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.connection.authentication.register({
    authenticate(request) {
      return readCookie(request.headers)?.includes(HOST_COOKIE) ? ownerPeer : undefined
    },
  })
  await ctx.plugin(MockGateway)
  const noop = () => {}
  ctx.provide('tools' as never, { register: () => noop } as never)
  ctx.provide('agents' as never, { list: () => [], get: () => undefined } as never)
  ctx.provide('llm' as never, {} as never)
  if (options?.desktopActions !== undefined) {
    ctx.provide('desktopActions' as never, options.desktopActions as never)
  }

  await ctx.plugin(BridgeBrowser, {
    token: TOKEN,
    sessionWorkspacePath: join(root, 'browser-sessions'),
    deferSessionCreate: true,
  })
  await new Promise((resolveDone) => setTimeout(resolveDone, 30))
  const web = ctx.get('webServer') as typeof WebServer.prototype
  const port = web.port!
  return { port, base: `http://127.0.0.1:${port}` }
}

async function openPairingRequest(base: string): Promise<{ requestId: string; code: string; approveUrl: string }> {
  const res = await fetch(`${base}${BRIDGE_PAIR_REQUEST_PATH}`, {
    method: 'POST',
    headers: { origin: CHROME_EXT_ORIGIN },
  })
  expect(res.status).toBe(200)
  return await res.json() as { requestId: string; code: string; approveUrl: string }
}

async function rawHttp(
  url: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const target = new URL(url)
  return await new Promise((resolveDone, reject) => {
    const req = httpRequest({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolveDone({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

async function commitReact(react: typeof import('react'), action: () => void): Promise<void> {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const prev = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = true
  try {
    await react.act(async () => { action() })
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = prev
  }
}

describe('one-click pairing start hop, desktop guidance, and overlay (Issue #1446)', () => {
  it('points approveUrl to /ext/pair/start and serves a secret-free same-origin hop for cross-site and same-site top-level navigations', async () => {
    const { base } = await bootRealHost()
    const created = await openPairingRequest(base)
    expect(created.approveUrl).toBe(`${base}${BRIDGE_PAIR_START_PATH}?request=${encodeURIComponent(created.requestId)}`)

    for (const site of ['cross-site', 'same-site'] as const) {
      for (const extraHeaders of [{}, { origin: CHROME_EXT_ORIGIN }]) {
        // Use node:http directly because undici fetch rewrites sec-fetch-mode: navigate to cors.
        const res = await rawHttp(created.approveUrl, {
          headers: {
            'sec-fetch-site': site,
            'sec-fetch-mode': 'navigate',
            'sec-fetch-dest': 'document',
            ...extraHeaders,
          },
        })
        expect(res.status).toBe(200)
        expect(res.headers['x-frame-options']).toBe('DENY')
        expect(String(res.headers['content-security-policy'] ?? '')).toContain("frame-ancestors 'none'")
        expect(res.headers['cache-control']).toBe('no-store')
        const html = res.body
        const encodedId = encodeURIComponent(created.requestId)
        expect(html).toContain('const csrfToken = "";')
        expect(html).toContain(`href="/ext/pair/start?request=${encodedId}&amp;hop=1"`)
        expect(html).toContain(`const nextUrl = "/ext/pair/start?request=${encodedId}\\u0026hop=1";`)
        expect(html).not.toContain('<button id="approve"')
        expect(html).not.toContain('window.location.replace("http')
      }
    }

    // Extension Origin arriving with Sec-Fetch-Site: none also hops through the secret-free same-origin page.
    const extNoneRes = await rawHttp(created.approveUrl, {
      headers: {
        origin: CHROME_EXT_ORIGIN,
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    })
    expect(extNoneRes.status).toBe(200)
    const encodedReqId = encodeURIComponent(created.requestId)
    expect(extNoneRes.body).toContain('const csrfToken = "";')
    expect(extNoneRes.body).toContain(`href="/ext/pair/start?request=${encodedReqId}&amp;hop=1"`)

    // Open-redirect hardening: crafted request values remain URL-encoded inside the relative path.
    const hopHtml = pairingStartHopHtml('https://evil.example/</script><script>alert(1)</script>')
    expect(hopHtml).not.toContain('</script><script>')
    expect(hopHtml).toContain('"/ext/pair/start?request=https%3A%2F%2Fevil.example')

    // Head request returns 200 with empty body.
    const headRes = await rawHttp(created.approveUrl, {
      method: 'HEAD',
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(headRes.status).toBe(200)
    expect(headRes.body).toBe('')
  })

  it('denies cross-site non-navigation requests, iframes, web Origins, null Origin, DNS-rebind Host, and non-loopback IPs on /ext/pair/start', async () => {
    const { port, base } = await bootRealHost()
    const created = await openPairingRequest(base)

    const crossSiteCors = await fetch(created.approveUrl, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    })
    expect(crossSiteCors.status).toBe(403)

    const crossSiteIframe = await rawHttp(created.approveUrl, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' },
    })
    expect(crossSiteIframe.status).toBe(403)

    const webOrigin = await rawHttp(created.approveUrl, {
      headers: { origin: 'https://evil.example', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(webOrigin.status).toBe(403)

    const nullOrigin = await rawHttp(created.approveUrl, {
      headers: { origin: 'null', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(nullOrigin.status).toBe(403)

    const postDenied = await fetch(created.approveUrl, { method: 'POST' })
    expect(postDenied.status).toBe(405)

    // Unit-level header guards for Host spoofing and non-loopback sockets (Node fetch disallows arbitrary Host).
    const rebound = authorizeExtensionBridgeRequest(
      {
        headers: {
          host: `attacker.rebind:${port}`,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
        method: 'GET',
        url: new URL(`http://attacker.rebind:${port}${BRIDGE_PAIR_START_PATH}?request=abc`),
        transport: 'http',
        socket: { remoteAddress: '127.0.0.1', destroyed: false } as never,
      },
      'anonymous',
      { port: () => port, isLoopback: isLoopbackAddress },
    )
    expect(rebound).toEqual({ kind: 'deny', status: 403 })

    const nonLoopback = authorizeExtensionBridgeRequest(
      {
        headers: {
          host: `127.0.0.1:${port}`,
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          'sec-fetch-dest': 'document',
        },
        method: 'GET',
        url: new URL(`http://127.0.0.1:${port}${BRIDGE_PAIR_START_PATH}?request=abc`),
        transport: 'http',
        socket: { remoteAddress: '203.0.113.10', destroyed: false } as never,
      },
      'anonymous',
      { port: () => port, isLoopback: isLoopbackAddress },
    )
    expect(nonLoopback).toEqual({ kind: 'deny', status: 403 })
  })

  it('redirects authenticated browsers from /ext/pair/start?hop=1 to /ext/pair and completes one-time approval', async () => {
    const { base } = await bootRealHost()
    const created = await openPairingRequest(base)

    const hopRedirect = await fetch(`${created.approveUrl}&hop=1`, {
      redirect: 'manual',
      headers: { cookie: HOST_COOKIE, 'sec-fetch-site': 'same-origin' },
    })
    expect(hopRedirect.status).toBe(303)
    expect(hopRedirect.headers.get('location')).toBe(`${BRIDGE_PAIR_PATH}?request=${encodeURIComponent(created.requestId)}`)

    const pairRes = await fetch(`${base}${hopRedirect.headers.get('location')}`, {
      headers: { cookie: HOST_COOKIE, 'sec-fetch-site': 'same-origin' },
    })
    expect(pairRes.status).toBe(200)
    const html = await pairRes.text()
    const csrf = /const csrfToken = "([^"]+)";/.exec(html)?.[1] ?? ''
    expect(csrf.length).toBeGreaterThanOrEqual(20)

    const approveRes = await fetch(`${base}${BRIDGE_PAIR_APPROVE_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        cookie: HOST_COOKIE,
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ requestId: created.requestId, csrfToken: csrf }),
    })
    expect(approveRes.status).toBe(200)

    const statusRes = await fetch(`${base}${BRIDGE_PAIR_STATUS_PATH}?request=${encodeURIComponent(created.requestId)}`, {
      headers: { origin: CHROME_EXT_ORIGIN },
    })
    expect(await statusRes.json()).toEqual({ state: 'approved', token: TOKEN })
  })

  it('serves secret-free desktop guidance on /ext/pair/start when browser is unauthenticated while keeping /ext/pair at 401', async () => {
    const { base } = await bootRealHost()
    const created = await openPairingRequest(base)

    const guidanceRes = await fetch(created.approveUrl, {
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(guidanceRes.status).toBe(200)
    const html = await guidanceRes.text()
    expect(html).toContain('请在 OmniMux 桌面端确认授权')
    expect(html).toContain(created.code)
    expect(html).toContain('const csrfToken = "";')
    expect(html).toContain('id="recheck"')
    expect(html).not.toContain('id="open-desktop"')
    expect(html).not.toContain('id="approve"')
    expect(html).not.toContain('id="cancel"')
    expect(html).not.toContain('·')
    expect(/#[0-9a-fA-F]{3,8}\b/.test(html)).toBe(false)

    // hop=1 still arriving cross-site never loops into an infinite redirect.
    const hopLoopStop = await rawHttp(`${created.approveUrl}&hop=1`, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(hopLoopStop.status).toBe(200)
    const stopHtml = hopLoopStop.body
    expect(stopHtml).toContain('请在 OmniMux 桌面端确认授权')
    expect(stopHtml).not.toContain('正在前往授权确认页')

    // Expired/missing request renders inactive state without action buttons.
    const expiredHtml = pairingDesktopGuidanceHtml('', '——————', { locale: 'zh', expired: true, status: 'expired' })
    expect(expiredHtml).toContain('此配对请求已过期')
    expect(expiredHtml).not.toContain('id="recheck"')

    // Direct unauthenticated /ext/pair remains 401.
    const directPair = await fetch(`${base}${BRIDGE_PAIR_PATH}?request=${encodeURIComponent(created.requestId)}`)
    expect(directPair.status).toBe(401)
  })

  it('enforces fail-closed auth and same-origin bounds on /ext/pair/pending and clears pending after approval', async () => {
    const { base } = await bootRealHost()
    const created = await openPairingRequest(base)

    const unauth = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`)
    expect(unauth.status).toBe(401)
    expect(unauth.headers.get('access-control-allow-origin')).toBeNull()

    const extOrigin = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { origin: CHROME_EXT_ORIGIN },
    })
    expect([401, 403]).toContain(extOrigin.status)

    const crossSite = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: HOST_COOKIE, 'sec-fetch-site': 'cross-site' },
    })
    expect(crossSite.status).toBe(403)

    const sameSite = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: HOST_COOKIE, 'sec-fetch-site': 'same-site' },
    })
    expect(sameSite.status).toBe(403)

    const webOrigin = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: HOST_COOKIE, origin: 'https://evil.example' },
    })
    expect(webOrigin.status).toBe(403)

    const pendingRes = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: HOST_COOKIE, origin: base, 'sec-fetch-site': 'same-origin' },
    })
    expect(pendingRes.status).toBe(200)
    expect(pendingRes.headers.get('access-control-allow-origin')).toBeNull()
    const payload = await pendingRes.json() as {
      pending: { requestId: string; code: string; csrfToken: string; expiresAt: number } | null
    }
    expect(payload.pending).not.toBeNull()
    expect(payload.pending?.requestId).toBe(created.requestId)
    expect(payload.pending?.code).toBe(created.code)
    expect(payload.pending?.csrfToken.length).toBeGreaterThanOrEqual(20)

    const approveRes = await fetch(`${base}${BRIDGE_PAIR_APPROVE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie: HOST_COOKIE, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ requestId: created.requestId, csrfToken: payload.pending!.csrfToken }),
    })
    expect(approveRes.status).toBe(200)

    const afterApprove = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: HOST_COOKIE, origin: base, 'sec-fetch-site': 'same-origin' },
    })
    expect(await afterApprove.json()).toEqual({ pending: null })

    const statusRes = await fetch(`${base}${BRIDGE_PAIR_STATUS_PATH}?request=${encodeURIComponent(created.requestId)}`, {
      headers: { origin: CHROME_EXT_ORIGIN },
    })
    expect(await statusRes.json()).toEqual({ state: 'approved', token: TOKEN })
  })

  it('registers PairingApprovalOverlay on shell.overlay before settings.general.item, approves/cancels with CSRF, recovers on failure, and cleans up timers', async () => {
    const clientSrc = readFileSync(resolve(import.meta.dirname, '../src/client.js'), 'utf8')
    const { JSDOM } = await import('jsdom')
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:45120/' })

    const slots: Array<{ slot: string; id: string; comp: React.ComponentType<{ t: (k: string) => string }> }> = []
    let dict: Record<string, Record<string, string>> = {}
    const cleared: number[] = []
    let pollIntervalId = 0

    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevHTMLElement = globalThis.HTMLElement
    const prevFetch = globalThis.fetch

    const origSetInterval = dom.window.setInterval.bind(dom.window)
    const origClearInterval = dom.window.clearInterval.bind(dom.window)
    dom.window.setInterval = ((fn: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (typeof fn === 'function' && delay === 1_500) {
        pollIntervalId = 9001
        return pollIntervalId
      }
      return origSetInterval(fn, delay, ...rest)
    }) as typeof dom.window.setInterval
    dom.window.clearInterval = ((id?: number) => {
      if (id === 9001) {
        cleared.push(id)
        return
      }
      origClearInterval(id)
    }) as typeof dom.window.clearInterval

    Object.assign(dom.window, {
      __ModuleLoader__: {
        load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (c: unknown) => void } }) {
          const mod = factory((id) => (id === 'react' ? React : null))
          mod.apply({
            effect: (fn: () => void) => fn(),
            locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { dict = d; return () => {} } },
            slots: {
              register: (meta: { name: string; id: string }, comp: React.ComponentType<{ t: (k: string) => string }>) => {
                slots.push({ slot: meta.name, id: meta.id, comp })
                return () => {}
              },
              inject: (_slot: string, fn: () => unknown) => fn(),
            },
          })
        },
      },
    })

    const posted: Array<{ url: string; body: unknown; credentials: RequestCredentials | undefined }> = []
    let approveShouldFail = true
    const pendingItem = { requestId: 'req-overlay-1', code: '6C7E95', csrfToken: 'csrf-overlay-token', expiresAt: Date.now() + 60_000 }

    globalThis.window = dom.window as unknown as Window & typeof globalThis
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(BRIDGE_PAIR_PENDING_PATH)) {
        return new Response(JSON.stringify({ pending: pendingItem }), { status: 200 })
      }
      if (url.endsWith(BRIDGE_PAIR_APPROVE_PATH) || url.endsWith(BRIDGE_PAIR_CANCEL_PATH)) {
        posted.push({ url, body: JSON.parse(String(init?.body ?? '{}')), credentials: init?.credentials })
        if (approveShouldFail) {
          approveShouldFail = false
          return new Response(JSON.stringify({ error: 'temporary' }), { status: 500 })
        }
        return new Response(JSON.stringify({ approved: true }), { status: 200 })
      }
      return new Response('', { status: 404 })
    }) as typeof globalThis.fetch

    let rootEl: ReturnType<typeof createRoot> | null = null
    try {
      new Function('window', 'document', clientSrc)(dom.window, dom.window.document)
      expect(slots.map((s) => s.slot)).toEqual(['shell.overlay', 'settings.general.item'])
      expect(slots[0]?.id).toBe('bridge-browser-pairing-overlay')

      const Overlay = slots[0]!.comp
      const zh = dict.zh ?? {}
      const container = dom.window.document.getElementById('root')!
      rootEl = createRoot(container)
      await commitReact(React, () => {
        rootEl!.render(React.createElement(Overlay, { t: (k) => zh[k] ?? k }))
      })
      await commitReact(React, () => {})

      expect(container.querySelector('.dshBridgePairingCode')?.textContent).toBe('6C7E95')
      const approveBtn = container.querySelector('.dshBridgePairingApprove') as HTMLButtonElement
      const cancelBtn = container.querySelector('.dshBridgePairingCancel') as HTMLButtonElement

      // First click fails with 500 -> shows error and restores both buttons for retry.
      await commitReact(React, () => { approveBtn.click() })
      await commitReact(React, () => {})
      expect(container.querySelector('.dshBridgePairingError')?.textContent).toContain('请求失败')
      expect(approveBtn.disabled).toBe(false)
      expect(cancelBtn.disabled).toBe(false)

      // Retry succeeds -> shows approved notice and sent exact CSRF + same-origin credentials.
      await commitReact(React, () => { approveBtn.click() })
      await commitReact(React, () => {})
      expect(posted[1]).toEqual({
        url: `http://127.0.0.1:45120${BRIDGE_PAIR_APPROVE_PATH}`,
        body: { requestId: 'req-overlay-1', csrfToken: 'csrf-overlay-token' },
        credentials: 'same-origin',
      })
      expect(container.querySelector('.dshBridgePairingStatus')?.textContent).toBe('已授权')

      // Zero raw hex colors & zero middle dots in stylesheet / overlay copy.
      expect(/#[0-9a-fA-F]{3,8}\b/.test(clientSrc)).toBe(false)
      expect(clientSrc.includes('backdrop-filter')).toBe(false)
      expect(clientSrc.includes('·')).toBe(false)
    } finally {
      await commitReact(React, () => { rootEl?.unmount() })
      expect(cleared).toContain(pollIntervalId)
      dom.window.close()
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
      globalThis.fetch = prevFetch
    }
  })

  it('ignores stale in-flight poll responses during submitDecision so a superseding request is never stranded disabled', async () => {
    const clientSrc = readFileSync(resolve(import.meta.dirname, '../src/client.js'), 'utf8')
    const { JSDOM } = await import('jsdom')
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:45120/' })

    const slots: Array<{ slot: string; id: string; comp: React.ComponentType<{ t: (k: string) => string }> }> = []
    let dict: Record<string, Record<string, string>> = {}
    let pollCb: (() => void) | null = null

    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevHTMLElement = globalThis.HTMLElement
    const prevFetch = globalThis.fetch

    const origSetInterval = dom.window.setInterval.bind(dom.window)
    const origClearInterval = dom.window.clearInterval.bind(dom.window)
    dom.window.setInterval = ((fn: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (typeof fn === 'function' && delay === 1_500) {
        pollCb = fn as () => void
        return 9002
      }
      return origSetInterval(fn, delay, ...rest)
    }) as typeof dom.window.setInterval
    dom.window.clearInterval = ((id?: number) => {
      if (id === 9002) return
      origClearInterval(id)
    }) as typeof dom.window.clearInterval

    Object.assign(dom.window, {
      __ModuleLoader__: {
        load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (c: unknown) => void } }) {
          const mod = factory((id) => (id === 'react' ? React : null))
          mod.apply({
            effect: (fn: () => void) => fn(),
            locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { dict = d; return () => {} } },
            slots: {
              register: (meta: { name: string; id: string }, comp: React.ComponentType<{ t: (k: string) => string }>) => {
                slots.push({ slot: meta.name, id: meta.id, comp })
                return () => {}
              },
              inject: (_slot: string, fn: () => unknown) => fn(),
            },
          })
        },
      },
    })

    const req1 = { requestId: 'req-race-1', code: '111AAA', csrfToken: 'csrf-1', expiresAt: Date.now() + 60_000 }
    const req2 = { requestId: 'req-race-2', code: '222BBB', csrfToken: 'csrf-2', expiresAt: Date.now() + 60_000 }
    let pollCount = 0
    let resolveStalePoll!: (res: Response) => void
    let resolveApprove!: (res: Response) => void

    globalThis.window = dom.window as unknown as Window & typeof globalThis
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith(BRIDGE_PAIR_PENDING_PATH)) {
        pollCount += 1
        if (pollCount === 1) {
          return Promise.resolve(new Response(JSON.stringify({ pending: req1 }), { status: 200 }))
        }
        if (pollCount === 2) {
          return new Promise<Response>((resolveDone) => { resolveStalePoll = resolveDone })
        }
        return Promise.resolve(new Response(JSON.stringify({ pending: req2 }), { status: 200 }))
      }
      if (url.endsWith(BRIDGE_PAIR_APPROVE_PATH)) {
        return new Promise<Response>((resolveDone) => { resolveApprove = resolveDone })
      }
      return Promise.resolve(new Response('', { status: 404 }))
    }) as typeof globalThis.fetch

    let rootEl: ReturnType<typeof createRoot> | null = null
    try {
      new Function('window', 'document', clientSrc)(dom.window, dom.window.document)
      const Overlay = slots[0]!.comp
      const zh = dict.zh ?? {}
      const container = dom.window.document.getElementById('root')!
      rootEl = createRoot(container)
      await commitReact(React, () => {
        rootEl!.render(React.createElement(Overlay, { t: (k) => zh[k] ?? k }))
      })
      await commitReact(React, () => {})
      expect(container.querySelector('.dshBridgePairingCode')?.textContent).toBe('111AAA')

      // Start an in-flight poll before clicking Approve on req-1.
      pollCb?.()
      expect(pollCount).toBe(2)

      // Click Approve on req-1 while poll #2 is still pending.
      const approveBtn = container.querySelector('.dshBridgePairingApprove') as HTMLButtonElement
      await commitReact(React, () => { approveBtn.click() })
      expect(approveBtn.disabled).toBe(true)

      // Stale poll #2 now resolves with req-2: must be ignored while req-1 decision is in flight.
      await commitReact(React, () => {
        resolveStalePoll(new Response(JSON.stringify({ pending: req2 }), { status: 200 }))
      })
      await commitReact(React, () => {})
      expect(container.querySelector('.dshBridgePairingCode')?.textContent).toBe('111AAA')

      // req-1 approve settles with 200 -> shows approved outcome and clears busy.
      await commitReact(React, () => {
        resolveApprove(new Response(JSON.stringify({ approved: true }), { status: 200 }))
      })
      await commitReact(React, () => {})
      expect(container.querySelector('.dshBridgePairingStatus')?.textContent).toBe('已授权')

      // Next poll picks up req-2 cleanly with enabled buttons.
      await commitReact(React, () => { pollCb?.() })
      await commitReact(React, () => {})
      expect(container.querySelector('.dshBridgePairingCode')?.textContent).toBe('222BBB')
      expect((container.querySelector('.dshBridgePairingApprove') as HTMLButtonElement).disabled).toBe(false)
      expect((container.querySelector('.dshBridgePairingCancel') as HTMLButtonElement).disabled).toBe(false)
    } finally {
      await commitReact(React, () => { rootEl?.unmount() })
      dom.window.close()
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
      globalThis.fetch = prevFetch
    }
  })

  it('reveals desktop once per cooldown and renders #open-desktop only on unauthenticated pending GETs when desktopActions is present', async () => {
    const revealWindow = vi.fn()
    const { base } = await bootRealHost({
      desktopActions: { revealWindow, protocolScheme: 'omnimux-dev' },
    })
    const created = await openPairingRequest(base)

    // HEAD request must not reveal the window.
    const headRes = await fetch(`${created.approveUrl}&hop=1`, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(revealWindow).not.toHaveBeenCalled()

    // Unauthenticated cross-site hop-0 must not reveal the window.
    const hop0Res = await rawHttp(created.approveUrl, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    })
    expect(hop0Res.status).toBe(200)
    expect(revealWindow).not.toHaveBeenCalled()

    // First unauthenticated pending GET reveals once and embeds the Dev-isolated deep link.
    const guidanceRes = await fetch(`${created.approveUrl}&hop=1`, {
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(guidanceRes.status).toBe(200)
    const html = await guidanceRes.text()
    expect(revealWindow).toHaveBeenCalledTimes(1)
    expect(html).toContain(`id="open-desktop"`)
    expect(html).toContain(`href="omnimux-dev://pair?request=${encodeURIComponent(created.requestId)}"`)
    expect(html).toContain('打开 OmniMux 桌面端')
    expect(html).toContain('const csrfToken = "";')
    expect(html).not.toContain('·')
    expect(/#[0-9a-fA-F]{3,8}\b/.test(html)).toBe(false)

    // Immediate repeat GET stays inside cooldown and does not reveal again.
    await fetch(`${created.approveUrl}&hop=1`, { headers: { 'sec-fetch-site': 'same-origin' } })
    expect(revealWindow).toHaveBeenCalledTimes(1)

    // Authenticated 303 redirect to /ext/pair must not reveal the desktop window.
    const authRes = await fetch(`${created.approveUrl}&hop=1`, {
      redirect: 'manual',
      headers: { cookie: HOST_COOKIE, 'sec-fetch-site': 'same-origin' },
    })
    expect(authRes.status).toBe(303)
    expect(revealWindow).toHaveBeenCalledTimes(1)

    // Unknown/expired request renders without #open-desktop and never reveals.
    const expiredRes = await fetch(`${base}${BRIDGE_PAIR_START_PATH}?request=00000000-0000-4000-8000-000000000000&hop=1`, {
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(expiredRes.status).toBe(200)
    expect(await expiredRes.text()).not.toContain('id="open-desktop"')
    expect(revealWindow).toHaveBeenCalledTimes(1)
  })
})
