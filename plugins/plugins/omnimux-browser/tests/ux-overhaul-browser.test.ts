import type { AddressInfo } from 'node:net'
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/index.ts'
import { pairingPageHtml } from '../src/pairing.ts'
import { createBridgeStatusRoute, createPairingRoutes } from '../src/pairing-routes.ts'
import { BridgeServer, isLoopbackAddress } from '../src/server.ts'
import { BRIDGE_CONFIG_PATH, BRIDGE_PAIR_PATH, BRIDGE_STATUS_PATH, type BridgeStatus } from '../src/protocol.ts'

async function commitReact(react: typeof import('react'), action: () => void): Promise<void> {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = true
  try {
    await react.act(async () => { action() })
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous
  }
}

describe('omnimux-browser UX overhaul regressions', () => {
  const servers: Array<ReturnType<typeof createHttpServer>> = []

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()
      await new Promise<void>((done) => { s?.close(() => done()) })
    }
  })

  it('renders expired pairing state without approve/cancel buttons and adapts to locale & light/dark', () => {
    const expiredZh = pairingPageHtml('', '——————', '', { locale: 'zh', expired: true })
    assert.ok(expiredZh.includes('此配对请求已过期'))
    assert.equal(expiredZh.includes('<button id="approve"'), false)
    assert.equal(expiredZh.includes('<button id="cancel"'), false)

    const expiredEmptyId = pairingPageHtml('')
    assert.ok(expiredEmptyId.includes('此配对请求已过期'))
    assert.equal(expiredEmptyId.includes('<button id="approve"'), false)

    const activeEn = pairingPageHtml('req-1', '123456', 'csrf-1', { locale: 'en' })
    assert.ok(activeEn.includes('Pair browser extension'))
    assert.ok(activeEn.includes('Authorize'))
    assert.ok(activeEn.includes('prefers-color-scheme:light'))
    assert.ok(activeEn.includes('if (!res.ok)'))
    assert.ok(activeEn.includes('if (res.status === 404)'))
    assert.ok(activeEn.includes('setBusy(false)'))
  })

  it('renders all inactive pairing states as localized notices with no actionable controls (#432)', () => {
    // For expired, approved and cancelled pairing-page records in supported locales, the page contains the corresponding notice and no pending decision controls.
    const locales = [
      {
        locale: 'zh-CN',
        expired: '此配对请求已过期',
        approved: '已授权',
        cancelled: '已取消授权',
      },
      {
        locale: 'en-US',
        expired: 'This pairing request has expired',
        approved: 'Authorized',
        cancelled: 'Authorization cancelled',
      },
    ]
    for (const copy of locales) {
      const cases = [
        { options: { expired: true }, notice: copy.expired },
        { options: { status: 'expired' as const }, notice: copy.expired },
        { options: { status: 'approved' as const }, notice: copy.approved },
        { options: { status: 'cancelled' as const }, notice: copy.cancelled },
      ]
      for (const requestId of ['', 'req-1', 'req-2']) {
        for (const { options, notice } of cases) {
          const html = pairingPageHtml(requestId, '——————', '', { ...options, locale: copy.locale })
          const status = html.match(/<div id="done"[^>]*>([^<]*)<\/div>/u)?.[1] ?? ''
          assert.ok(status.includes(notice), `Missing ${copy.locale} notice: ${notice}`)
          assert.doesNotMatch(html, /<button\s+id="(?:approve|cancel)"/u)
        }
      }
    }
  })

  it('keeps both pairing actions pending until their response and offers retry on transport failure (#432)', async () => {
    // For pending approve or cancel actions in either locale, network rejection and server errors must restore both controls, announce a localized error, and keep the dialog open.
    const { JSDOM } = await import('jsdom')
    for (const locale of ['zh-CN', 'en-US']) {
      for (const action of ['approve', 'cancel']) {
        for (const failure of [500, 503, 'network']) {
          const request = Promise.withResolvers<Response>()
          let requests = 0
          const html = pairingPageHtml('req-1', '123456', '', { locale })
          const dom = new JSDOM(html, {
            runScripts: 'dangerously',
            beforeParse(window) {
              window.fetch = () => {
                requests += 1
                return request.promise
              }
            },
          })
          const doc = dom.window.document
          try {
            const buttons = Array.from(doc.querySelectorAll<HTMLButtonElement>('button'))
            const selected = doc.querySelector<HTMLButtonElement>(`button[id="${action}"]`)!
            selected.click()
            assert.ok(buttons.every((button) => button.disabled), 'Both choices must lock while the request is pending')
            buttons.forEach((button) => button.click())
            assert.equal(requests, 1)
            if (failure === 'network') request.reject(new Error('Network failure'))
            else request.resolve(new Response('', { status: failure }))
            await new Promise((resolve) => setImmediate(resolve))

            assert.ok(buttons.every((button) => !button.disabled), 'Both choices must allow retry after failure')
            assert.equal(doc.querySelector<HTMLElement>('#action')?.hidden, false)
            assert.equal(doc.querySelector<HTMLElement>('#done')?.hidden, true)
            const alert = doc.querySelector<HTMLElement>('[role="alert"]')!
            assert.equal(alert.hidden, false)
            assert.match(alert.textContent ?? '', locale === 'zh-CN' ? /请求失败/u : /Request failed/u)
          } finally {
            request.resolve(new Response('', { status: 503 }))
            await new Promise((resolve) => setImmediate(resolve))
            dom.window.close()
          }
        }
      }
    }
  })

  it('serves expired state on /ext/pair?request=missing and preserves host locale', async () => {
    let port = 0
    const routes = createPairingRoutes({
      port: () => port,
      token: () => 'tok-1',
      isLoopback: isLoopbackAddress,
      locale: () => 'en',
      authorizeHost: () => undefined,
    })
    const server = createHttpServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const route = routes.find((r) => r.path === u.pathname)
      if (!route) { res.writeHead(404).end(); return }
      void route.handler(req, res, { id: 'host-peer' })
    })
    servers.push(server)
    await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready) })
    port = (server.address() as AddressInfo).port

    const pageRes = await fetch(`http://127.0.0.1:${port}/ext/pair?request=missing`)
    assert.equal(pageRes.status, 200)
    const html = await pageRes.text()
    assert.ok(html.includes('This pairing request has expired'))
    assert.equal(html.includes('<button id="approve"'), false)

    const approvedNote = pairingPageHtml('', '——————', '', { locale: 'en', expired: true, status: 'approved' })
    assert.ok(approvedNote.includes('Authorized'))
    assert.ok(approvedNote.includes('const csrfToken = "";'))

    const approveRes = await fetch(`http://127.0.0.1:${port}/ext/pair/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ requestId: 'missing', csrfToken: '' }),
    })
    assert.equal(approveRes.status, 404)
  })

  it('excludes connected from public /ext/bridge-config and enforces host-auth, loopback, same-origin, and zero-CORS on /ext/bridge-status', async () => {
    const server = new BridgeServer({
      token: 'tok-test-123456',
      api: { call: async () => ({ ok: true, value: null }), async *events() {}, respond: async () => ({ accepted: true }) },
      toolTimeoutMs: 500,
      caps: { textOnly: true, snapshotMaxChars: 1000, maxInteractiveItems: 10 },
      injectBrowserSnapshot: () => {},
      purgeSession: async () => {},
      setModelMode: () => {},
    })

    // 1. Fail-closed 503 when authorizeHost is omitted
    let port = 0
    const unconfiguredStatusRoute = createBridgeStatusRoute({
      port: () => port,
      isLoopback: isLoopbackAddress,
      isConnected: () => server.hasConnection(),
    })
    const unconfiguredSrv = createHttpServer((req, res) => {
      void unconfiguredStatusRoute.handler(req, res, undefined)
    })
    servers.push(unconfiguredSrv)
    await new Promise<void>((ready) => { unconfiguredSrv.listen(0, '127.0.0.1', ready) })
    port = (unconfiguredSrv.address() as AddressInfo).port
    const res503 = await fetch(`http://127.0.0.1:${port}${BRIDGE_STATUS_PATH}`)
    assert.equal(res503.status, 503)

    // 2. Host auth + loopback + Origin + Sec-Fetch-Site + GET-only + zero CORS headers
    let authStatus: 401 | 403 | 503 | undefined = 401
    let remoteOverride: string | undefined
    let liveConnected = false
    let port2 = 0
    const statusRoute = createBridgeStatusRoute({
      port: () => port2,
      isLoopback: (addr) => isLoopbackAddress(remoteOverride ?? addr),
      isConnected: () => liveConnected,
      authorizeHost: () => authStatus,
    })
    const authedSrv = createHttpServer((req, res) => {
      void statusRoute.handler(req, res, undefined)
    })
    servers.push(authedSrv)
    await new Promise<void>((ready) => { authedSrv.listen(0, '127.0.0.1', ready) })
    port2 = (authedSrv.address() as AddressInfo).port
    const statusUrl = `http://127.0.0.1:${port2}${BRIDGE_STATUS_PATH}`

    // Rejected host session -> 401
    const res401 = await fetch(statusUrl)
    assert.equal(res401.status, 401)
    assert.equal(res401.headers.get('access-control-allow-origin'), null)

    // Admitted host session -> check Origin, Sec-Fetch-Site, loopback, method
    authStatus = undefined
    const resCrossSite = await fetch(statusUrl, { headers: { 'sec-fetch-site': 'cross-site' } })
    assert.equal(resCrossSite.status, 403)

    const resEvilOrigin = await fetch(statusUrl, { headers: { origin: 'https://evil.example' } })
    assert.equal(resEvilOrigin.status, 403)

    const resExtOrigin = await fetch(statusUrl, { headers: { origin: 'chrome-extension://abcdefghijklmnop' } })
    assert.equal(resExtOrigin.status, 403)

    const resLoopbackMismatchLocalhost = await fetch(statusUrl, { headers: { origin: `http://localhost:${port2}` } })
    assert.equal(resLoopbackMismatchLocalhost.status, 403)

    const resLoopbackMismatchIpv6 = await fetch(statusUrl, { headers: { origin: `http://[::1]:${port2}` } })
    assert.equal(resLoopbackMismatchIpv6.status, 403)

    const resEmptyOrigin = await fetch(statusUrl, { headers: { origin: '' } })
    assert.equal(resEmptyOrigin.status, 403)

    const resCaseMismatchOrigin = await fetch(statusUrl, { headers: { origin: `HTTP://127.0.0.1:${port2}` } })
    assert.equal(resCaseMismatchOrigin.status, 403)

    const invokeDirectHost = async (hostHeader?: string) => {
      let directStatus = 0
      let hasCors = false
      const reqHeaders: Record<string, string> = {}
      if (hostHeader !== undefined) reqHeaders.host = hostHeader
      await statusRoute.handler(
        { headers: reqHeaders, method: 'GET', socket: { remoteAddress: '127.0.0.1' } } as unknown as Parameters<typeof statusRoute.handler>[0],
        {
          writeHead(status: number, headers: Record<string, string>) {
            directStatus = status
            hasCors = Object.keys(headers).some((k) => k.toLowerCase().startsWith('access-control-'))
            return this
          },
          end() { return this },
        } as unknown as Parameters<typeof statusRoute.handler>[1],
        undefined,
      )
      return { status: directStatus, hasCors }
    }
    assert.deepEqual(await invokeDirectHost(undefined), { status: 403, hasCors: false })
    assert.deepEqual(await invokeDirectHost(''), { status: 403, hasCors: false })
    assert.deepEqual(await invokeDirectHost(`LOCALHOST:${port2}`), { status: 403, hasCors: false })
    assert.deepEqual(await invokeDirectHost(`127.0.0.1:${port2}`), { status: 200, hasCors: false })

    remoteOverride = '203.0.113.10'
    const resRemote = await fetch(statusUrl)
    assert.equal(resRemote.status, 403)
    remoteOverride = undefined

    const resPost = await fetch(statusUrl, { method: 'POST', headers: { origin: `http://127.0.0.1:${port2}` } })
    assert.equal(resPost.status, 405)

    // Same-origin GET with absent Origin and with host loopback Origin both return live connected without CORS headers
    const resOk1 = await fetch(statusUrl)
    assert.equal(resOk1.status, 200)
    assert.equal(resOk1.headers.get('access-control-allow-origin'), null)
    assert.equal(resOk1.headers.get('access-control-allow-private-network'), null)
    assert.equal(resOk1.headers.get('cache-control'), 'no-store')
    const body1 = await resOk1.json() as BridgeStatus
    assert.equal(body1.connected, false)
    assert.equal(body1.wsUrl, `ws://127.0.0.1:${port2}/ext/bridge`)

    liveConnected = true
    const resOk2 = await fetch(statusUrl, { headers: { origin: `http://127.0.0.1:${port2}`, 'sec-fetch-site': 'same-origin' } })
    assert.equal(resOk2.status, 200)
    assert.equal(resOk2.headers.get('access-control-allow-origin'), null)
    const body2 = await resOk2.json() as BridgeStatus
    assert.equal(body2.connected, true)

    server.close()
  })

  it('client settings row fetches /ext/bridge-status with same-origin credentials, shows connection status, collapsible advanced address, retry, clipboard fallback, zero middots & zero raw hex', async () => {
    const clientSrc = readFileSync(resolve(import.meta.dirname, '../src/client.js'), 'utf8')
    const pairingHtml = pairingPageHtml('req-1', '123456', 'csrf-1', { locale: 'zh' })
    assert.ok(clientSrc.includes('bridgeAddress.statusConnected'))
    assert.ok(clientSrc.includes('bridgeAddress.statusDisconnected'))
    assert.ok(clientSrc.includes('bridgeAddress.statusUnknown'))
    assert.ok(clientSrc.includes('bridgeAddress.statusUnavailable'))
    assert.ok(clientSrc.includes('bridgeAddress.advancedToggle'))
    assert.ok(clientSrc.includes('bridgeAddress.retry'))
    assert.ok(clientSrc.includes('bridgeAddress.copyFallback'))
    assert.equal(clientSrc.includes('·'), false)
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(clientSrc), false)
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(pairingHtml), false)

    // Execute client.js with JSDOM to verify /ext/bridge-status fetch, error state badge & focus/visibility refresh listeners
    const { JSDOM } = await import('jsdom')
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:39123/' })
    const registered: { comp?: (props: { t: (k: string) => string }) => React.ReactElement; dict?: Record<string, Record<string, string>> } = {}
    let fetchCalls = 0
    const seenUrls: string[] = []
    const seenCredentials: Array<RequestCredentials | undefined> = []
    let responseMode: 'error' | 'unknown' | 'connected' | 'disconnected' = 'error'
    let pollDelayMs: number | undefined
    let pollCallback: (() => void) | undefined
    const clearedIntervalIds: unknown[] = []
    let nextIntervalId = 7001

    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevHTMLElement = globalThis.HTMLElement
    const prevFetch = globalThis.fetch
    const prevClipboard = globalThis.navigator?.clipboard
    const prevDomClipboard = dom.window.navigator?.clipboard

    const origWinSetInterval = dom.window.setInterval.bind(dom.window)
    const origWinClearInterval = dom.window.clearInterval.bind(dom.window)
    dom.window.setInterval = ((fn: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (typeof fn === 'function' && delay === 5000) {
        pollDelayMs = delay
        pollCallback = () => fn(...rest)
        return nextIntervalId++
      }
      return origWinSetInterval(fn, delay, ...rest)
    }) as typeof dom.window.setInterval
    dom.window.clearInterval = ((id?: number) => {
      if (typeof id === 'number' && id >= 7001) {
        clearedIntervalIds.push(id)
        return
      }
      origWinClearInterval(id)
    }) as typeof dom.window.clearInterval

    Object.assign(dom.window, {
      __ModuleLoader__: {
        load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }) {
          const mod = factory((id) => (id === 'react' ? React : null))
          mod.apply({
            effect: (fn: () => void) => fn(),
            locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { registered.dict = d; return () => {} } },
            slots: {
              register: (_meta: unknown, comp: (props: { t: (k: string) => string }) => React.ReactElement) => {
                registered.comp = comp
                return () => {}
              },
              inject: (_slot: string, fn: () => unknown) => fn(),
            },
          })
        },
      },
    })

    globalThis.window = dom.window as unknown as typeof globalThis.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.fetch = (async (url, init) => {
      fetchCalls += 1
      seenUrls.push(String(url))
      seenCredentials.push(init?.credentials)
      if (responseMode === 'error') throw new Error('network down')
      if (responseMode === 'unknown') {
        return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge' }), { status: 200 })
      }
      if (responseMode === 'disconnected') {
        return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge', connected: false }), { status: 200 })
      }
      return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge', connected: true }), { status: 200 })
    }) as typeof globalThis.fetch

    let root: ReturnType<typeof createRoot> | undefined
    try {
      new Function('window', 'document', clientSrc)(dom.window, dom.window.document)
      assert.ok(registered.comp)
      const dictZh = registered.dict?.zh ?? {}
      const container = dom.window.document.getElementById('root')!
      root = createRoot(container)
      await commitReact(React, () => root!.render(React.createElement(registered.comp!, { t: (k) => dictZh[k] ?? k })))
      assert.equal(pollDelayMs, 5000, 'BridgeAddressRow must register 5000ms periodic status poll')
      assert.ok(pollCallback)

      const errBadge = container.querySelector('.dshBridgeStatusBadge')
      assert.ok(errBadge?.classList.contains('is-error'))
      assert.equal(errBadge?.textContent, dictZh['bridgeAddress.statusUnavailable'])
      assert.notEqual(errBadge?.textContent, dictZh['bridgeAddress.statusDisconnected'])

      // Advanced address auto-opens on error, supports toggle collapse/expand, and keeps Copy disabled without verified wsUrl
      const advToggle = container.querySelector('.dshBridgeAdvToggle') as HTMLButtonElement | null
      assert.equal(advToggle?.getAttribute('aria-expanded'), 'true')
      assert.ok(container.querySelector('.dshBridgeAddressBody'))
      const copyBtnBlocked = container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null
      assert.ok(copyBtnBlocked && copyBtnBlocked.disabled, 'Copy button must be disabled when neither /ext/bridge-status nor /ext/bridge-config provides a verified wsUrl')
      await commitReact(React, () => { advToggle?.click() })
      assert.equal(advToggle?.getAttribute('aria-expanded'), 'false')
      assert.equal(container.querySelector('.dshBridgeAddressBody'), null)
      await commitReact(React, () => { advToggle?.click() })
      assert.equal(advToggle?.getAttribute('aria-expanded'), 'true')

      // Retry button recovers from error state, populates verified wsUrl, and clipboard denial falls back cleanly
      responseMode = 'unknown'
      const retryBtn = container.querySelector('.dshBridgeRetry') as HTMLButtonElement | null
      assert.ok(retryBtn, 'expected Retry button in error state')
      await commitReact(React, () => { retryBtn?.click() })
      const denyClipboard = { writeText: () => Promise.reject(new Error('clipboard denied')) }
      if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = denyClipboard
      if (dom.window.navigator) Object.assign(dom.window.navigator, { clipboard: denyClipboard })
      const copyBtn = container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null
      assert.ok(copyBtn && !copyBtn.disabled)
      await commitReact(React, () => { copyBtn.click() })
      const fallbackEl = container.querySelector('.dshBridgeCopyFallback')
      assert.equal(fallbackEl?.textContent, dictZh['bridgeAddress.copyFallback'])
      const unknownBadge = container.querySelector('.dshBridgeStatusBadge')
      assert.equal(unknownBadge?.textContent, dictZh['bridgeAddress.statusUnknown'])
      assert.notEqual(unknownBadge?.textContent, dictZh['bridgeAddress.statusDisconnected'])

      // Focus and visibilitychange both refresh live status
      responseMode = 'connected'
      await commitReact(React, () => { dom.window.dispatchEvent(new dom.window.Event('focus')) })
      const countAfterFocus = fetchCalls
      Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, get: () => 'visible' })
      await commitReact(React, () => { dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')) })
      assert.ok(fetchCalls > countAfterFocus, 'visibilitychange must refresh bridge status when visible')
      assert.ok(seenUrls.some((u) => u === `http://127.0.0.1:39123${BRIDGE_STATUS_PATH}`))
      assert.ok(seenUrls.every((u) => (
        u === `http://127.0.0.1:39123${BRIDGE_STATUS_PATH}`
        || u === `http://127.0.0.1:39123${BRIDGE_CONFIG_PATH}`
      )))
      assert.ok(seenCredentials.every((c) => c === 'same-origin'))
      const okBadge = container.querySelector('.dshBridgeStatusBadge')
      assert.ok(okBadge?.classList.contains('is-connected'))
      assert.equal(okBadge?.textContent, dictZh['bridgeAddress.statusConnected'])

      // Periodic visibility-gated poll detects extension disconnect even while Settings stays visible and focused
      responseMode = 'disconnected'
      const callsBeforePoll = fetchCalls
      await commitReact(React, () => { pollCallback!() })
      assert.equal(fetchCalls, callsBeforePoll + 1, 'visible poll tick must refresh /ext/bridge-status')
      const disconnectedBadge = container.querySelector('.dshBridgeStatusBadge')
      assert.ok(disconnectedBadge?.classList.contains('is-disconnected'))
      assert.equal(disconnectedBadge?.textContent, dictZh['bridgeAddress.statusDisconnected'])

      // Hidden document skips polling tick
      Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      await commitReact(React, () => { pollCallback!() })
      assert.equal(fetchCalls, callsBeforePoll + 1, 'hidden document must skip periodic poll tick')

      await commitReact(React, () => root?.unmount())
      root = undefined
      assert.equal(clearedIntervalIds.length, 1, 'unmount must clearInterval periodic poll timer')
    } finally {
      await commitReact(React, () => root?.unmount())
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
      globalThis.fetch = prevFetch
      if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = prevClipboard
      if (dom.window.navigator) Object.assign(dom.window.navigator, { clipboard: prevDomClipboard })
      dom.window.close()
    }
  })

  it('keeps address empty and copy disabled when status lacks verified wsUrl and cancels pending copyFallback when collapsed', async () => {
    const clientSrc = readFileSync(resolve(import.meta.dirname ?? '.', '../src/client.js'), 'utf8')
    const { JSDOM } = await import('jsdom')
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')

    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:39123/' })
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevHTMLElement = globalThis.HTMLElement
    const prevFetch = globalThis.fetch
    const prevClipboard = globalThis.navigator?.clipboard
    const prevDomClipboard = dom.window.navigator.clipboard

    let configMode: 'fail' | 'ok' = 'fail'
    let rejectClipboard!: (err?: unknown) => void
    const registered: { comp?: React.ComponentType<{ t: (k: string) => string }>; dict?: Record<string, Record<string, string>> } = {}
    Object.assign(dom.window, {
      __ModuleLoader__: {
        load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }) {
          const mod = factory((id) => (id === 'react' ? React : null))
          mod.apply({
            effect: (fn: () => void) => fn(),
            locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { registered.dict = d; return () => {} } },
            slots: {
              register: (_meta: unknown, comp: React.ComponentType<{ t: (k: string) => string }>) => {
                registered.comp = comp
                return () => {}
              },
              inject: (_slot: string, fn: () => unknown) => fn(),
            },
          })
        },
      },
    })
    globalThis.window = dom.window as unknown as Window & typeof globalThis
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    const clipboardStub = {
      writeText: () => new Promise<void>((_, reject) => { rejectClipboard = reject }),
    }
    if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = clipboardStub
    Object.assign(dom.window.navigator, { clipboard: clipboardStub })
    dom.window.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith(BRIDGE_STATUS_PATH)) {
        // Connected status without verified wsUrl
        return new Response(JSON.stringify({ connected: true }), { status: 200 })
      }
      if (url.endsWith(BRIDGE_CONFIG_PATH)) {
        if (configMode === 'fail') return new Response('unavailable', { status: 500 })
        return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge' }), { status: 200 })
      }
      return new Response('', { status: 404 })
    }) as typeof globalThis.fetch
    globalThis.fetch = dom.window.fetch

    let root: ReturnType<typeof createRoot> | undefined
    let root2: ReturnType<typeof createRoot> | undefined
    try {
      new Function('window', 'document', clientSrc)(dom.window, dom.window.document)
      assert.ok(registered.comp)
      const dictZh = registered.dict?.zh ?? {}
      const container = dom.window.document.getElementById('root')!
      root = createRoot(container)
      await commitReact(React, () => root!.render(React.createElement(registered.comp!, { t: (k) => dictZh[k] ?? k })))

      // Open Advanced panel while /ext/bridge-status omitted wsUrl and /ext/bridge-config failed -> empty address & disabled Copy.
      const advToggle = container.querySelector('.dshBridgeAdvToggle') as HTMLButtonElement | null
      assert.ok(advToggle)
      await commitReact(React, () => { advToggle.click() })
      const copyBtnDisabled = container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null
      assert.ok(copyBtnDisabled)
      assert.equal(copyBtnDisabled.disabled, true, 'Copy button must remain disabled when wsUrl is unverified and config fails')
      assert.equal((container.querySelector('.dshBridgeAddressValue')?.textContent ?? '').trim(), '')

      // Recover via verified /ext/bridge-config fallback when /ext/bridge-status omits wsUrl -> Copy enables with real wsUrl.
      configMode = 'ok'
      const root2Container = dom.window.document.createElement('div')
      dom.window.document.body.appendChild(root2Container)
      root2 = createRoot(root2Container)
      await commitReact(React, () => root2!.render(React.createElement(registered.comp!, { t: (k) => dictZh[k] ?? k })))
      const adv2 = root2Container.querySelector('.dshBridgeAdvToggle') as HTMLButtonElement | null
      await commitReact(React, () => { adv2?.click() })
      const addr2 = (root2Container.querySelector('.dshBridgeAddressValue')?.textContent ?? '').trim()
      assert.equal(addr2, 'ws://127.0.0.1:39123/ext/bridge')
      const copyBtn2 = root2Container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null
      assert.ok(copyBtn2 && !copyBtn2.disabled)

      // Click Copy, collapse and immediately re-expand Advanced before clipboard rejection settles -> stale rejection must stay cancelled.
      await commitReact(React, () => copyBtn2.click())
      assert.equal(typeof rejectClipboard, 'function')
      await commitReact(React, () => adv2!.click())
      await commitReact(React, () => adv2!.click())
      await commitReact(React, () => rejectClipboard(new Error('clipboard blocked')))
      assert.equal(root2Container.querySelector('.dshBridgeCopyFallback'), null, 'collapse+re-expand must cancel in-flight clipboard copyFallback')

    } finally {
      await commitReact(React, () => {
        root?.unmount()
        root2?.unmount()
      })
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
      globalThis.fetch = prevFetch
      if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = prevClipboard
      if (dom.window.navigator) Object.assign(dom.window.navigator, { clipboard: prevDomClipboard })
      dom.window.close()
    }
  })

  it('reads DSH_HOME/settings.yaml dynamically per request on mounted /ext/pair route without restart', async () => {
    const tmpHome = mkdtempSync(join(tmpdir(), 'browser-locale-'))
    const prevDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = tmpHome
    const settingsPath = join(tmpHome, 'settings.yaml')
    writeFileSync(settingsPath, 'locale:\n  preference: zh\n', 'utf8')

    const cleanups: Array<() => void> = []
    const routes = new Map<string, { handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void }>()
    const mockCtx = {
      webServer: {
        port: 39123,
        register: (route: { path: string; handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void }) => {
          routes.set(route.path, route)
          return () => {}
        },
        registerUpgrade: () => () => {},
      },
      tools: { register: () => () => {} },
      agents: { get: () => undefined },
      get: (key: string) => {
        if (key === 'connection') {
          return {
            browserPeer: {},
            createSharedFetchHandler: () => ({ fetch: async () => new Response('', { status: 404 }) }),
            requestRejection: () => undefined,
          }
        }
        if (key === 'typertGateway') {
          return {
            wireStream: {
              open: async () => ({ async *[Symbol.asyncIterator]() {} }),
              failure: (err: unknown) => ({ code: 'internal', message: String(err), details: {} }),
            },
            invoke: async () => undefined,
          }
        }
        return undefined
      },
      on: () => () => {},
      logger: { info() {}, warn() {}, error() {} },
      effect: (fn: () => (() => void) | void) => {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
        return dispose ?? (() => {})
      },
    }

    try {
      await apply(mockCtx as never, {
        token: 'test-token',
        toolTimeoutMs: 5000,
        snapshotMaxChars: 8000,
        maxInteractiveItems: 20,
        sessionWorkspacePath: '',
        deferSessionCreate: false,
      })
      const pairRoute = routes.get(BRIDGE_PAIR_PATH)
      assert.ok(pairRoute, 'apply() must register /ext/pair route')

      const callPair = () => {
        let body = ''
        let status = 0
        const req = {
          method: 'GET',
          url: `${BRIDGE_PAIR_PATH}?request=expired-id`,
          headers: { host: '127.0.0.1:39123' },
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as IncomingMessage
        const res = {
          writeHead(s: number) { status = s },
          end(chunk = '') { body += String(chunk) },
        } as unknown as ServerResponse
        pairRoute.handler(req, res, { principal: { kind: 'owner' } })
        return { status, body }
      }

      const zhRes = callPair()
      assert.equal(zhRes.status, 200)
      assert.ok(zhRes.body.includes('此配对请求已过期'))

      const configRoute = routes.get(BRIDGE_CONFIG_PATH)
      assert.ok(configRoute, 'apply() must register /ext/bridge-config route')
      let cfgBody = ''
      let cfgStatus = 0
      configRoute.handler(
        { method: 'GET', url: BRIDGE_CONFIG_PATH, headers: { host: '127.0.0.1:39123' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage,
        {
          writeHead(s: number) { cfgStatus = s },
          end(chunk = '') { cfgBody += String(chunk) },
        } as unknown as ServerResponse,
        undefined,
      )
      assert.equal(cfgStatus, 200)
      const parsedCfg = JSON.parse(cfgBody) as Record<string, unknown>
      assert.equal(typeof parsedCfg.wsUrl, 'string')
      assert.equal('connected' in parsedCfg, false, 'mounted /ext/bridge-config must never leak live connected state')

      writeFileSync(settingsPath, 'locale:\n  preference: en\n', 'utf8')
      const enRes = callPair()
      assert.equal(enRes.status, 200)
      assert.equal(enRes.body.includes('此配对请求已过期'), false, 'updating DSH_HOME/settings.yaml must dynamically switch /ext/pair locale')
      assert.match(enRes.body, /expired/i)
    } finally {
      for (const fn of cleanups.reverse()) {
        try { fn() } catch {}
      }
      if (prevDshHome !== undefined) process.env.DSH_HOME = prevDshHome
      else delete process.env.DSH_HOME
      rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('rejects malformed /ext/bridge-status payloads into unavailable error state and returns already-decided status for concurrent pairing tabs', async () => {
    const clientSrc = readFileSync(resolve(import.meta.dirname ?? '.', '../src/client.js'), 'utf8')
    const { JSDOM } = await import('jsdom')
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const commit = (action: () => void) => commitReact(React, action)
    for (const badBody of [
      [],
      {},
      { connected: 'yes' },
      { connected: true, wsUrl: 'http://evil.example/ws' },
      { wsUrl: 'ws://' },
      { wsUrl: 'wss://' },
      { wsUrl: 'ws:///ext/bridge' },
    ]) {
      const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:39123/' })
      const registered: { comp?: React.ComponentType<{ t: (k: string) => string }>; dict?: Record<string, Record<string, string>> } = {}
      const prevWindow = globalThis.window
      const prevDocument = globalThis.document
      const prevHTMLElement = globalThis.HTMLElement
      const prevFetch = globalThis.fetch
      Object.assign(dom.window, {
        __ModuleLoader__: {
          load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }) {
            const mod = factory((id) => (id === 'react' ? React : null))
            mod.apply({
              effect: (fn: () => void) => fn(),
              locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { registered.dict = d; return () => {} } },
              slots: {
                register: (_meta: unknown, comp: React.ComponentType<{ t: (k: string) => string }>) => {
                  registered.comp = comp
                  return () => {}
                },
                inject: (_slot: string, fn: () => unknown) => fn(),
              },
            })
          },
        },
      })
      globalThis.window = dom.window as unknown as Window & typeof globalThis
      globalThis.document = dom.window.document
      globalThis.HTMLElement = dom.window.HTMLElement
      let sawConfigFallback = false
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        if (String(input).endsWith(BRIDGE_STATUS_PATH)) {
          return new Response(JSON.stringify(badBody), { status: 200 })
        }
        if (String(input).endsWith(BRIDGE_CONFIG_PATH)) {
          sawConfigFallback = true
          return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge' }), { status: 200 })
        }
        return new Response('', { status: 404 })
      }) as typeof globalThis.fetch

      let root: ReturnType<typeof createRoot> | null = null
      try {
        new Function('window', 'document', clientSrc)(dom.window, dom.window.document)
        const dictZh = registered.dict?.zh ?? {}
        const container = dom.window.document.getElementById('root')!
        root = createRoot(container)
        await commit(() => { root!.render(React.createElement(registered.comp!, { t: (k) => dictZh[k] ?? k })) })
        assert.equal(sawConfigFallback, false, `malformed payload ${JSON.stringify(badBody)} must fail closed without falling back to /ext/bridge-config`)
        const badge = container.querySelector('.dshBridgeStatusBadge')
        assert.ok(badge?.classList.contains('is-error'), `malformed payload ${JSON.stringify(badBody)} must surface is-error state`)
        assert.equal(badge?.textContent, dictZh['bridgeAddress.statusUnavailable'])
        assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.disabled, true)
        assert.ok(container.querySelector('.dshBridgeRetry'))
      } finally {
        await commitReact(React, () => root?.unmount())
        dom.window.close()
        globalThis.window = prevWindow
        globalThis.document = prevDocument
        globalThis.HTMLElement = prevHTMLElement
        globalThis.fetch = prevFetch
      }
    }

    // Concurrent second-tab pairing decision returns 404 { error: 'already-decided', status } even AFTER extension consumes token
    let port = 0
    const routes = createPairingRoutes({
      port: () => port,
      token: () => 'tok-concurrent',
      isLoopback: isLoopbackAddress,
      locale: () => 'zh',
      authorizeHost: () => undefined,
    })
    const server = createHttpServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const route = routes.find((r) => r.path === u.pathname)
      if (!route) { res.writeHead(404).end(); return }
      void route.handler(req, res, { id: 'host-peer' })
    })
    servers.push(server)
    await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready) })
    port = (server.address() as AddressInfo).port

    const openReq1 = await fetch(`http://127.0.0.1:${port}/ext/pair/request`, { method: 'POST' })
    const { requestId: id1 } = await openReq1.json() as { requestId: string }
    const html1 = await (await fetch(`http://127.0.0.1:${port}/ext/pair?request=${encodeURIComponent(id1)}`)).text()
    const csrf1 = html1.match(/const csrfToken = "([^"]+)";/)?.[1] ?? ''
    assert.ok(csrf1)
    assert.ok(html1.includes("data.status === 'approved'"))
    assert.ok(html1.includes("data.status === 'cancelled'"))

    const approve1 = await fetch(`http://127.0.0.1:${port}/ext/pair/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ requestId: id1, csrfToken: csrf1 }),
    })
    assert.equal(approve1.status, 200)

    // Extension polls and consumes token; a second extension poll must NOT re-receive the token
    const extPoll1 = await fetch(`http://127.0.0.1:${port}/ext/pair/status?request=${encodeURIComponent(id1)}`)
    assert.equal(extPoll1.status, 200)
    assert.deepEqual(await extPoll1.json(), { state: 'approved', token: 'tok-concurrent' })
    const extPoll1Again = await fetch(`http://127.0.0.1:${port}/ext/pair/status?request=${encodeURIComponent(id1)}`)
    assert.deepEqual(await extPoll1Again.json(), { state: 'unknown' })

    const approve2 = await fetch(`http://127.0.0.1:${port}/ext/pair/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ requestId: id1, csrfToken: csrf1 }),
    })
    assert.equal(approve2.status, 404)
    assert.deepEqual(await approve2.json(), { error: 'already-decided', status: 'approved' })

    const tab2ReloadApproved = await (await fetch(`http://127.0.0.1:${port}/ext/pair?request=${encodeURIComponent(id1)}`)).text()
    assert.ok(tab2ReloadApproved.includes('已授权'))
    assert.equal(tab2ReloadApproved.includes('<button id="approve"'), false)

    const openReq2 = await fetch(`http://127.0.0.1:${port}/ext/pair/request`, { method: 'POST' })
    const { requestId: id2 } = await openReq2.json() as { requestId: string }
    const html2 = await (await fetch(`http://127.0.0.1:${port}/ext/pair?request=${encodeURIComponent(id2)}`)).text()
    const csrf2 = html2.match(/const csrfToken = "([^"]+)";/)?.[1] ?? ''
    const cancel1 = await fetch(`http://127.0.0.1:${port}/ext/pair/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ requestId: id2, csrfToken: csrf2 }),
    })
    assert.equal(cancel1.status, 200)

    const extPoll2 = await fetch(`http://127.0.0.1:${port}/ext/pair/status?request=${encodeURIComponent(id2)}`)
    assert.deepEqual(await extPoll2.json(), { state: 'cancelled' })
    const extPoll2Again = await fetch(`http://127.0.0.1:${port}/ext/pair/status?request=${encodeURIComponent(id2)}`)
    assert.deepEqual(await extPoll2Again.json(), { state: 'unknown' })

    const cancel2 = await fetch(`http://127.0.0.1:${port}/ext/pair/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ requestId: id2, csrfToken: csrf2 }),
    })
    assert.equal(cancel2.status, 404)
    assert.deepEqual(await cancel2.json(), { error: 'already-decided', status: 'cancelled' })

    const tab2ReloadCancelled = await (await fetch(`http://127.0.0.1:${port}/ext/pair?request=${encodeURIComponent(id2)}`)).text()
    assert.ok(tab2ReloadCancelled.includes('已取消'))

    // Failed focus/visibility/poll refresh after an initially valid response must clear stale Copy address,
    // keep Copy disabled even when /ext/bridge-config returns 200, invalidate in-flight clipboard writes,
    // and clear stale address while an omitted-wsUrl /ext/bridge-config lookup is still pending.
    const refreshDom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:39123/' })
    const refreshReg: { comp?: React.ComponentType<{ t: (k: string) => string }>; dict?: Record<string, Record<string, string>> } = {}
    let statusPayload: unknown = { wsUrl: 'ws://127.0.0.1:39123/ext/bridge' }
    let releaseDelayedConfig: ((resp: Response) => void) | null = null
    let holdConfig = false
    let releaseDelayedStatus: ((resp: Response) => void) | null = null
    let holdStatus = false
    let settleClipboardResolve: (() => void) | null = null
    let settleClipboardReject: ((err: Error) => void) | null = null
    let nextClipMode: 'resolve' | 'reject' = 'resolve'
    let clipboardTarget = ''
    const prevWin2 = globalThis.window
    const prevDoc2 = globalThis.document
    const prevHtml2 = globalThis.HTMLElement
    const prevFetch2 = globalThis.fetch
    const prevClip2 = globalThis.navigator?.clipboard
    const prevDomClip2 = refreshDom.window.navigator?.clipboard
    const controlledClip = {
      writeText: (address: string) => new Promise<void>((resolve, reject) => {
        clipboardTarget = address
        if (nextClipMode === 'resolve') settleClipboardResolve = resolve
        else settleClipboardReject = reject
      }),
    }
    if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = controlledClip
    if (refreshDom.window.navigator) Object.assign(refreshDom.window.navigator, { clipboard: controlledClip })
    Object.assign(refreshDom.window, {
      __ModuleLoader__: {
        load({ factory }: { factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }) {
          const mod = factory((id) => (id === 'react' ? React : null))
          mod.apply({
            effect: (fn: () => void) => fn(),
            locale: { register: (_ns: string, d: Record<string, Record<string, string>>) => { refreshReg.dict = d; return () => {} } },
            slots: {
              register: (_meta: unknown, comp: React.ComponentType<{ t: (k: string) => string }>) => {
                refreshReg.comp = comp
                return () => {}
              },
              inject: (_slot: string, fn: () => unknown) => fn(),
            },
          })
        },
      },
    })
    globalThis.window = refreshDom.window as unknown as Window & typeof globalThis
    globalThis.document = refreshDom.window.document
    globalThis.HTMLElement = refreshDom.window.HTMLElement
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith(BRIDGE_STATUS_PATH)) {
        if (holdStatus) {
          return await new Promise<Response>((resolve) => {
            releaseDelayedStatus = resolve
          })
        }
        return new Response(JSON.stringify(statusPayload), { status: 200 })
      }
      if (String(input).endsWith(BRIDGE_CONFIG_PATH)) {
        if (holdConfig) {
          return await new Promise<Response>((resolve) => {
            releaseDelayedConfig = resolve
          })
        }
        return new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:39123/ext/bridge' }), { status: 200 })
      }
      return new Response('', { status: 503 })
    }) as typeof globalThis.fetch

    let refreshRoot: ReturnType<typeof createRoot> | null = null
    try {
      new Function('window', 'document', clientSrc)(refreshDom.window, refreshDom.window.document)
      const dictZh = refreshReg.dict?.zh ?? {}
      const container = refreshDom.window.document.getElementById('root')!
      refreshRoot = createRoot(container)
      await commit(() => { refreshRoot!.render(React.createElement(refreshReg.comp!, { t: (k) => dictZh[k] ?? k })) })
      assert.equal(container.querySelector('.dshBridgeStatusBadge')?.textContent, dictZh['bridgeAddress.statusUnknown'])
      const advToggle2 = container.querySelector('.dshBridgeAdvToggle') as HTMLButtonElement | null
      await commit(() => { advToggle2?.click() })
      const copyBtn = container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null
      assert.equal(copyBtn?.disabled, false)

      // 1) Start clipboard write BEFORE a failing focus refresh (/ext/bridge-config still returns 200):
      // refresh must clear address, disable Copy unconditionally, and ignore late clipboard resolve.
      nextClipMode = 'resolve'
      await commit(() => { copyBtn?.click() })
      assert.equal(typeof settleClipboardResolve, 'function')
      statusPayload = { wsUrl: 'ws://' }
      await commit(() => { refreshDom.window.dispatchEvent(new refreshDom.window.Event('focus')) })
      assert.equal(container.querySelector('.dshBridgeStatusBadge')?.textContent, dictZh['bridgeAddress.statusUnavailable'])
      assert.equal((container.querySelector('.dshBridgeAddressValue')?.textContent ?? '').trim(), '')
      assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.disabled, true)
      await commit(() => { settleClipboardResolve!() })
      assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.textContent, dictZh['bridgeAddress.copy'])

      // 2) Recover valid address, start failing clipboard write, then trigger omitted-wsUrl refresh with delayed /ext/bridge-config:
      // stale address must clear immediately while fallback is pending, and late clipboard rejection must not show copyFallback.
      statusPayload = { wsUrl: 'ws://127.0.0.1:39123/ext/bridge', connected: true }
      const retryBtn2 = container.querySelector('.dshBridgeRetry') as HTMLButtonElement | null
      await commit(() => { retryBtn2?.click() })
      assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.disabled, false)

      nextClipMode = 'reject'
      await commit(() => { container.querySelector<HTMLButtonElement>('.dshBridgeAddressCopy')?.click() })
      assert.equal(typeof settleClipboardReject, 'function')
      holdConfig = true
      statusPayload = { connected: false }
      await commit(() => { refreshDom.window.dispatchEvent(new refreshDom.window.Event('focus')) })
      assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.disabled, true)
      assert.equal((container.querySelector('.dshBridgeAddressValue')?.textContent ?? '').trim(), '')
      await commit(() => { settleClipboardReject!(new Error('late clipboard failure')) })
      assert.equal(container.querySelector('.dshBridgeCopyFallback'), null)

      await commit(() => {
        releaseDelayedConfig!(new Response(JSON.stringify({ wsUrl: 'ws://127.0.0.1:43189/ext/bridge' }), { status: 200 }))
      })
      assert.equal((container.querySelector('.dshBridgeAddressValue')?.textContent ?? '').trim(), 'ws://127.0.0.1:43189/ext/bridge')
      assert.equal((container.querySelector('.dshBridgeAddressCopy') as HTMLButtonElement | null)?.disabled, false)

      // For a copy superseded by a focus refresh, success and failure from the old address must leave the displayed address and copy feedback unchanged, even when the refresh returns the same address.
      const currentAddress = () => container.querySelector('.dshBridgeAddressValue')?.textContent?.trim()
      const copyControl = () => container.querySelector<HTMLButtonElement>('.dshBridgeAddressCopy')!
      const assertCurrentCopyControl = (address: string) => {
        assert.equal(currentAddress(), address)
        assert.equal(copyControl().disabled, false)
        assert.equal(copyControl().textContent, dictZh['bridgeAddress.copy'])
        assert.equal(Boolean(container.querySelector('.dshBridgeCopyFallback')), false, 'Old clipboard rejection must not show a copy fallback')
        assert.equal(refreshDom.window.getSelection()?.toString(), '')
      }
      for (const result of ['resolve', 'reject'] as const) {
        for (const completion of ['pending refresh', 'completed refresh']) {
          for (const changesAddress of [false, true]) {
            const before = currentAddress()
            assert.ok(before)
            const alternatePort = before.includes(':43189') ? 39123 : 43189
            const next = changesAddress ? `ws://127.0.0.1:${alternatePort}/ext/bridge` : before
            nextClipMode = result
            settleClipboardResolve = null
            settleClipboardReject = null
            holdStatus = true
            releaseDelayedStatus = null
            statusPayload = { wsUrl: next, connected: true }

            await commit(() => { copyControl().click() })
            assert.equal(clipboardTarget, before)
            await commit(() => { refreshDom.window.dispatchEvent(new refreshDom.window.Event('focus')) })
            assert.equal(typeof releaseDelayedStatus, 'function')

            const settleClipboard = () => commit(() => {
              if (result === 'resolve') settleClipboardResolve!()
              else settleClipboardReject!(new Error('Late clipboard failure'))
            })
            if (completion === 'pending refresh') {
              await settleClipboard()
              assertCurrentCopyControl(before)
            }
            await commit(() => {
              holdStatus = false
              releaseDelayedStatus!(new Response(JSON.stringify(statusPayload), { status: 200 }))
            })
            if (completion === 'completed refresh') await settleClipboard()
            assertCurrentCopyControl(next)
          }
        }
      }
    } finally {
      if (holdStatus) {
        holdStatus = false
        releaseDelayedStatus?.(new Response(JSON.stringify(statusPayload), { status: 200 }))
      }
      await commit(() => refreshRoot?.unmount())
      refreshDom.window.close()
      globalThis.window = prevWin2
      globalThis.document = prevDoc2
      globalThis.HTMLElement = prevHtml2
      globalThis.fetch = prevFetch2
      if (globalThis.navigator) (globalThis.navigator as { clipboard?: unknown }).clipboard = prevClip2
      if (refreshDom.window.navigator) Object.assign(refreshDom.window.navigator, { clipboard: prevDomClip2 })
    }
  })
})
