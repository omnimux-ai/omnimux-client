/**
 * Real-host + real-Chromium E2E for the one-click pairing fix (Issue #1446).
 *
 * Mounts REAL `@deepseek-ai/dsh-host-webserver`, REAL `@deepseek-ai/dsh-client-connection`,
 * an active `connection.authentication` provider, and REAL `BridgeBrowser` against the
 * built MV3 extension (`extension/dist`).
 */

import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import { Peer, type PeerScope } from '@deepseek-ai/dsh-client-connection'
import * as BridgeBrowser from '../../src/index.ts'
import {
  BRIDGE_PAIR_APPROVE_PATH,
  BRIDGE_PAIR_PENDING_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
} from '../../src/protocol.ts'

const TOKEN = 'e2e-real-host-token-0123456789abcdef'
const DIST = resolve(import.meta.dirname, '../../extension/dist')
const AUTH_COOKIE = 'dsh-e2e-auth=owner-valid'

interface E2EPage {
  goto: (url: string) => Promise<unknown>
  url: () => string
  waitForSelector: (selector: string, options?: { timeout?: number }) => Promise<unknown>
  waitForURL: (predicate: (url: URL) => boolean, options?: { timeout?: number }) => Promise<void>
  content: () => Promise<string>
  evaluate: (fn: unknown, arg?: unknown) => Promise<unknown>
  reload: (options?: { waitUntil?: string }) => Promise<unknown>
  waitForTimeout: (ms: number) => Promise<void>
  locator: (selector: string) => { click: () => Promise<void>; isVisible: () => Promise<boolean>; textContent: () => Promise<string | null> }
  waitForEvent: (event: string, options?: { timeout?: number }) => Promise<unknown>
  isClosed: () => boolean
}

interface E2EContext {
  serviceWorkers: () => Array<{ url: () => string }>
  waitForEvent: (event: string, options: { timeout: number }) => Promise<E2EPage>
  addCookies: (cookies: Array<{ name: string; value: string; url: string; sameSite?: 'Strict' | 'Lax' | 'None' }>) => Promise<void>
  pages: () => E2EPage[]
  newPage: () => Promise<E2EPage>
  close: () => Promise<void>
}

function chromiumExecutable(): string | undefined {
  const cacheRoot = join(homedir(), 'Library', 'Caches', 'ms-playwright')
  if (!existsSync(cacheRoot)) return undefined
  for (const dir of readdirSync(cacheRoot).filter((entry) => entry.startsWith('chromium-')).sort().reverse()) {
    const candidate = join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const hasPlaywright = (() => {
  try { createRequire(import.meta.url).resolve('playwright-core'); return true } catch { return false }
})()
const executable = chromiumExecutable()
const runnable = hasPlaywright && executable !== undefined && existsSync(join(DIST, 'manifest.json'))

let root: string | undefined
let profileDir: string | undefined
let ctx: Context | undefined
let browserCtx: E2EContext | undefined

afterEach(async () => {
  await browserCtx?.close().catch(() => {})
  browserCtx = undefined
  await ctx?.fiber.dispose()
  ctx = undefined
  if (profileDir !== undefined) await rm(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  profileDir = undefined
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
              yield { type: 'ready', clientId: 'e2e-client', host: { home: root ?? '/tmp' } }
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

async function bootRealHost(): Promise<{ port: number; base: string }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-pair-e2e-'))
  ctx = new Context()
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(ClientConnection, {})
  await new Promise((resolveDone) => setTimeout(resolveDone, 20))
  const ownerPeer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.connection.authentication.register({
    authenticate(request) {
      return readCookie(request.headers)?.includes(AUTH_COOKIE) ? ownerPeer : undefined
    },
  })
  await ctx.plugin(MockGateway)
  const noop = () => {}
  ctx.provide('tools' as never, { register: () => noop } as never)
  ctx.provide('agents' as never, { list: () => [], get: () => undefined } as never)
  ctx.provide('llm' as never, {} as never)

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

async function waitForPanelConnected(panel: E2EPage): Promise<{ state: string; token: string }> {
  return await panel.evaluate(() => new Promise((resolveDone) => {
    const chrome = (globalThis as unknown as {
      chrome: {
        runtime: {
          connect: (info: { name: string }) => {
            postMessage: (message: unknown) => void
            disconnect: () => void
            onMessage: { addListener: (fn: (message: { type?: string; state?: string }) => void) => void }
          }
        }
        storage: { local: { get: (key: string) => Promise<Record<string, { token?: string }>> } }
      }
    }).chrome
    const connection = chrome.runtime.connect({ name: 'dsh-panel' })
    const timer = setTimeout(() => {
      try { connection.disconnect() } catch {}
      resolveDone({ state: 'timeout', token: '' })
    }, 20_000)
    connection.onMessage.addListener((message) => {
      if (message?.type !== 'status' || message.state !== 'connected') return
      clearTimeout(timer)
      void chrome.storage.local.get('dshSettings').then((stored) => {
        try { connection.disconnect() } catch {}
        resolveDone({ state: message.state ?? '', token: stored.dshSettings?.token ?? '' })
      })
    })
    connection.postMessage({ type: 'request-status' })
  })) as { state: string; token: string }
}

describe.skipIf(!runnable)('one-click pairing against real WebServer and ClientConnection (Issue #1446) [environment-unavailable]', () => {
  it('completes pairing for unauthenticated desktop users via guidance page + /ext/pair/pending approval', { timeout: 180_000 }, async () => {
    const { port, base } = await bootRealHost()
    const playwright = await import('playwright-core') as unknown as {
      chromium: { launchPersistentContext: (profile: string, options: Record<string, unknown>) => Promise<E2EContext> }
    }
    const profile = join(process.env.TMPDIR ?? '/tmp', `omnimux-real-desktop-e2e-${String(Date.now())}`)
    profileDir = profile
    browserCtx = await playwright.chromium.launchPersistentContext(profile, {
      executablePath: executable,
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--no-first-run'],
    })
    const worker = browserCtx.serviceWorkers()[0] ?? await browserCtx.waitForEvent('serviceworker', { timeout: 20_000 })
    const panelUrl = `chrome-extension://${new URL(worker.url()).host}/panel/index.html`

    const panel = browserCtx.pages()[0] ?? await browserCtx.newPage()
    await panel.goto(panelUrl)
    await panel.waitForSelector('footer.composer', { timeout: 15_000 })
    await panel.evaluate(async ([url]: [string]) => {
      const runtime = (globalThis as unknown as {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } }
      }).chrome.runtime
      await runtime.sendMessage({ type: 'SETTINGS_UPDATED', payload: { bridgeUrl: url, token: '' } })
    }, [`ws://127.0.0.1:${port}/ext/bridge`])
    await panel.reload({ waitUntil: 'domcontentloaded' })
    await panel.waitForSelector('footer.composer', { timeout: 15_000 })
    await panel.waitForTimeout(400)

    const tabPromise = browserCtx.waitForEvent('page', { timeout: 20_000 })
    await panel.locator('.pair-button').click()
    const guidance = await tabPromise
    await guidance.waitForSelector('#recheck', { timeout: 15_000 })

    const guidanceHtml = await guidance.content()
    expect(guidanceHtml).not.toContain('forbidden')
    expect(guidanceHtml).not.toContain('unauthorized')
    expect(guidanceHtml).toContain('请在 OmniMux 桌面端确认授权')
    expect(guidanceHtml).toContain('const csrfToken = "";')
    const shownCode = ((await guidance.locator('#code').textContent()) ?? '').trim()
    expect(shownCode).toMatch(/^[0-9A-F]{6}$/u)

    const closedPromise = guidance.waitForEvent('close', { timeout: 25_000 }).then(() => true, () => false)

    // Authenticated Desktop client reads /ext/pair/pending and approves via /ext/pair/approve.
    const pendingRes = await fetch(`${base}${BRIDGE_PAIR_PENDING_PATH}`, {
      headers: { cookie: AUTH_COOKIE, origin: base, 'sec-fetch-site': 'same-origin' },
    })
    expect(pendingRes.status).toBe(200)
    const { pending } = await pendingRes.json() as {
      pending: { requestId: string; code: string; csrfToken: string } | null
    }
    expect(pending).not.toBeNull()
    expect(pending?.code).toBe(shownCode)

    const approveRes = await fetch(`${base}${BRIDGE_PAIR_APPROVE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: AUTH_COOKIE, origin: base, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ requestId: pending!.requestId, csrfToken: pending!.csrfToken }),
    })
    expect(approveRes.status).toBe(200)

    const state = await waitForPanelConnected(panel)
    const closed = await closedPromise
    expect(state).toEqual({ state: 'connected', token: TOKEN })
    expect(closed).toBe(true)
    expect(guidance.isClosed()).toBe(true)
  })

  it('auto-hops cross-site navigation into /ext/pair when the browser already holds a Host session cookie', { timeout: 180_000 }, async () => {
    const { port, base } = await bootRealHost()
    const playwright = await import('playwright-core') as unknown as {
      chromium: { launchPersistentContext: (profile: string, options: Record<string, unknown>) => Promise<E2EContext> }
    }
    const profile = join(process.env.TMPDIR ?? '/tmp', `omnimux-real-crosssite-e2e-${String(Date.now())}`)
    profileDir = profile
    browserCtx = await playwright.chromium.launchPersistentContext(profile, {
      executablePath: executable,
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--no-first-run'],
    })
    await browserCtx.addCookies([{ name: 'dsh-e2e-auth', value: 'owner-valid', url: base }])

    const worker = browserCtx.serviceWorkers()[0] ?? await browserCtx.waitForEvent('serviceworker', { timeout: 20_000 })
    const panelUrl = `chrome-extension://${new URL(worker.url()).host}/panel/index.html`

    const panel = browserCtx.pages()[0] ?? await browserCtx.newPage()
    await panel.goto(panelUrl)
    await panel.waitForSelector('footer.composer', { timeout: 15_000 })
    await panel.evaluate(async ([url]: [string]) => {
      const runtime = (globalThis as unknown as {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } }
      }).chrome.runtime
      await runtime.sendMessage({ type: 'SETTINGS_UPDATED', payload: { bridgeUrl: url, token: '' } })
    }, [`ws://127.0.0.1:${port}/ext/bridge`])
    await panel.reload({ waitUntil: 'domcontentloaded' })
    await panel.waitForSelector('footer.composer', { timeout: 15_000 })
    await panel.waitForTimeout(400)

    const approvalPromise = browserCtx.waitForEvent('page', { timeout: 20_000 })
    await panel.locator('.pair-button').click()
    const approval = await approvalPromise
    await approval.waitForURL((url) => url.pathname === '/ext/pair', { timeout: 15_000 })
    await approval.waitForSelector('#approve', { timeout: 15_000 })

    const closedPromise = approval.waitForEvent('close', { timeout: 25_000 }).then(() => true, () => false)
    await approval.locator('#approve').click()

    const state = await waitForPanelConnected(panel)
    const closed = await closedPromise
    expect(state).toEqual({ state: 'connected', token: TOKEN })
    expect(closed).toBe(true)
    expect(approval.isClosed()).toBe(true)
  })

  it('hops a genuine cross-site Chromium navigation carrying a SameSite=Strict cookie through /ext/pair/start into /ext/pair', { timeout: 180_000 }, async () => {
    const { base } = await bootRealHost()
    const createdRes = await fetch(`${base}${BRIDGE_PAIR_REQUEST_PATH}`, {
      method: 'POST',
      headers: { origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    })
    expect(createdRes.status).toBe(200)
    const created = await createdRes.json() as { requestId: string; approveUrl: string }

    const foreignServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html><html><body><a id="go" href="${created.approveUrl}" target="_blank">go</a></body></html>`)
    })
    await new Promise<void>((resolveDone) => { foreignServer.listen(0, 'localhost', resolveDone) })
    const foreignPort = (foreignServer.address() as AddressInfo).port
    const foreignUrl = `http://localhost:${foreignPort}/`

    try {
      const playwright = await import('playwright-core') as unknown as {
        chromium: { launchPersistentContext: (profile: string, options: Record<string, unknown>) => Promise<E2EContext> }
      }
      const profile = join(process.env.TMPDIR ?? '/tmp', `omnimux-real-samesite-e2e-${String(Date.now())}`)
      profileDir = profile
      browserCtx = await playwright.chromium.launchPersistentContext(profile, {
        executablePath: executable,
        headless: true,
        args: ['--no-first-run'],
      })
      await browserCtx.addCookies([{ name: 'dsh-e2e-auth', value: 'owner-valid', url: base, sameSite: 'Strict' }])

      const opener = browserCtx.pages()[0] ?? await browserCtx.newPage()
      await opener.goto(foreignUrl)
      const approvalPromise = browserCtx.waitForEvent('page', { timeout: 20_000 })
      await opener.locator('#go').click()
      const approval = await approvalPromise
      await approval.waitForURL((url) => url.pathname === '/ext/pair', { timeout: 15_000 })
      await approval.waitForSelector('#approve', { timeout: 15_000 })
      expect(await approval.locator('#approve').isVisible()).toBe(true)

      await approval.locator('#approve').click()
      await approval.waitForTimeout(400)

      const statusRes = await fetch(`${base}${BRIDGE_PAIR_STATUS_PATH}?request=${encodeURIComponent(created.requestId)}`, {
        headers: { origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      })
      expect(statusRes.status).toBe(200)
      expect(await statusRes.json()).toEqual({ state: 'approved', token: TOKEN })
    } finally {
      foreignServer.closeAllConnections?.()
      await new Promise<void>((resolveDone) => { foreignServer.close(() => { resolveDone() }) })
    }
  })
})
