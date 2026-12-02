/**
 * Integration & bidirectional falsification tests for DSH 0.2.3-alpha.2+
 * extension Origin admission (`src/extension-origin-auth.ts`) wired against
 * REAL `@deepseek-ai/dsh-host-webserver` and REAL `@deepseek-ai/dsh-client-connection`.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import { Peer, type PeerScope } from '@deepseek-ai/dsh-client-connection'
import WebSocket from 'ws'
import * as BridgeBrowser from '../src/index.ts'
import { authorizeExtensionBridgeRequest } from '../src/extension-origin-auth.ts'
import {
  BRIDGE_CONFIG_PATH,
  BRIDGE_PAIR_APPROVE_PATH,
  BRIDGE_PAIR_CANCEL_PATH,
  BRIDGE_PAIR_PATH,
  BRIDGE_PAIR_REQUEST_PATH,
  BRIDGE_PAIR_STATUS_PATH,
  BRIDGE_PATH,
  BRIDGE_STATUS_PATH,
} from '../src/protocol.ts'
import { isLoopbackAddress } from '../src/server.ts'

const TOKEN = 'abcdabcdabcdabcdabcdabcdabcdabcd'
const CHROME_EXT_ORIGIN = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const MOZ_EXT_ORIGIN = 'moz-extension://12345678-1234-1234-1234-1234567890ab'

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
    const gateway = {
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
              await new Promise<void>((resolve) => {
                signal.addEventListener('abort', () => { resolve() }, { once: true })
              })
            },
          }
        },
        failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }),
      },
      async invoke() {
        return { accepted: true }
      },
    }
    innerCtx.provide('typertGateway' as never, gateway as never)
  },
}

function provideMinimalAgentRuntime(target: Context): void {
  const noop = () => {}
  target.provide('tools' as never, { register: () => noop } as never)
  target.provide('agents' as never, {
    list: () => [],
    get: () => undefined,
  } as never)
  target.provide('llm' as never, {} as never)
}

async function bootRealHost(options: { withBridge?: boolean } = {}): Promise<{ port: number }> {
  root = await mkdtemp(join(tmpdir(), 'dsh-alpha2-origin-'))
  ctx = new Context()
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  // Mount dsh-client-connection FIRST, matching production host load order.
  await ctx.plugin(ClientConnection, {})
  await new Promise((resolve) => setTimeout(resolve, 20))
  await ctx.plugin(MockGateway)
  provideMinimalAgentRuntime(ctx)

  if (options.withBridge !== false) {
    await ctx.plugin(BridgeBrowser, {
      token: TOKEN,
      sessionWorkspacePath: join(root, 'browser-sessions'),
      deferSessionCreate: true,
    })
  } else {
    // Same anonymous routes WITHOUT the prepended extension origin guard:
    // proves dsh-client-connection blocks chrome-extension:// with 403 by default.
    const web = ctx.get('webServer') as typeof WebServer.prototype
    ctx.effect(() => web.register({
      kind: 'exact',
      path: BRIDGE_CONFIG_PATH,
      auth: 'anonymous',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ wsUrl: `ws://127.0.0.1:${web.port}${BRIDGE_PATH}` }))
      },
    }), 'test: raw config route')
    ctx.effect(() => web.registerUpgrade({
      path: BRIDGE_PATH,
      auth: 'anonymous',
      handler: (_req, socket) => { socket.destroy() },
    }), 'test: raw bridge upgrade')
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
  const web = ctx.get('webServer') as typeof WebServer.prototype
  return { port: web.port }
}

function openWsUpgradeStatus(
  port: number,
  headers: Record<string, string>,
): Promise<{ opened: boolean; statusCode?: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${BRIDGE_PATH}`, { headers })
    let settled = false
    const finish = (result: { opened: boolean; statusCode?: number }): void => {
      if (settled) return
      settled = true
      try { ws.terminate() } catch (err) { void err }
      resolve(result)
    }
    ws.once('open', () => { finish({ opened: true }) })
    ws.once('unexpected-response', (_req, res) => { finish({ opened: false, statusCode: res.statusCode }) })
    ws.once('error', () => { finish({ opened: false }) })
  })
}

describe('alpha.2 extension Origin admission (real dsh-host-webserver + dsh-client-connection)', () => {
  it('falsifies without the prepended guard: raw dsh-client-connection returns 403 to chrome-extension Origin', async () => {
    const { port } = await bootRealHost({ withBridge: false })

    const cfg = await fetch(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`, {
      headers: { origin: CHROME_EXT_ORIGIN },
    })
    expect(cfg.status).toBe(403)

    const wsRes = await openWsUpgradeStatus(port, { origin: CHROME_EXT_ORIGIN })
    expect(wsRes.opened).toBe(false)
    expect(wsRes.statusCode).toBe(403)
  })

  it('admits Chrome and Firefox extensions on all 4 anonymous routes and WS upgrade', async () => {
    const { port } = await bootRealHost({ withBridge: true })

    for (const origin of [CHROME_EXT_ORIGIN, MOZ_EXT_ORIGIN]) {
      const cfg = await fetch(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`, {
        headers: { origin },
      })
      expect(cfg.status).toBe(200)
      expect(cfg.headers.get('access-control-allow-origin')).toBe(origin)
      expect(cfg.headers.get('access-control-allow-private-network')).toBeNull()
      const body = await cfg.json() as { wsUrl?: string; pid?: number; startedAt?: number }
      expect(body.wsUrl).toBe(`ws://127.0.0.1:${port}${BRIDGE_PATH}`)
      expect(body.pid).toBe(process.pid)
      expect(typeof body.startedAt).toBe('number')

      const reqPair = await fetch(`http://127.0.0.1:${port}${BRIDGE_PAIR_REQUEST_PATH}`, {
        method: 'POST',
        headers: { origin },
      })
      expect(reqPair.status).toBe(200)
      const created = await reqPair.json() as { requestId?: string }
      expect(typeof created.requestId).toBe('string')

      const statusPair = await fetch(
        `http://127.0.0.1:${port}${BRIDGE_PAIR_STATUS_PATH}?request=${encodeURIComponent(created.requestId!)}`,
        { headers: { origin } },
      )
      expect(statusPair.status).toBe(200)
      expect(await statusPair.json()).toEqual({ state: 'pending' })

      const wsRes = await openWsUpgradeStatus(port, { origin })
      expect(wsRes.opened).toBe(true)
    }

    // Without Origin (Host/Node callers), /ext/bridge-config succeeds without wildcard CORS.
    const hostCfg = await fetch(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`)
    expect(hostCfg.status).toBe(200)
    expect(hostCfg.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('denies cross-site websites, null origin, Sec-Fetch-Site: cross-site, and DNS-rebind Host headers', async () => {
    const { port } = await bootRealHost({ withBridge: true })

    const evilOrigin = await fetch(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`, {
      headers: { origin: 'https://evil.example' },
    })
    expect(evilOrigin.status).toBe(403)

    const nullOrigin = await fetch(`http://127.0.0.1:${port}${BRIDGE_PAIR_REQUEST_PATH}`, {
      method: 'POST',
      headers: { origin: 'null' },
    })
    expect(nullOrigin.status).toBe(403)

    const crossSiteFetch = await fetch(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`, {
      headers: { origin: CHROME_EXT_ORIGIN, 'sec-fetch-site': 'cross-site' },
    })
    expect(crossSiteFetch.status).toBe(403)

    const evilWs = await openWsUpgradeStatus(port, { origin: 'https://evil.example' })
    expect(evilWs.opened).toBe(false)
    expect(evilWs.statusCode).toBe(403)

    // DNS-rebinding Host check at unit seam (Node fetch forbids overriding Host directly).
    const rebound = authorizeExtensionBridgeRequest(
      {
        headers: { origin: CHROME_EXT_ORIGIN, host: 'attacker.rebind:45120' },
        method: 'GET',
        url: new URL(`http://attacker.rebind:45120${BRIDGE_CONFIG_PATH}`),
        transport: 'http',
        socket: { remoteAddress: '127.0.0.1', destroyed: false } as never,
      },
      'anonymous',
      { port: () => port, isLoopback: isLoopbackAddress },
    )
    expect(rebound).toEqual({ kind: 'deny', status: 403 })

    // Non-loopback HTTP on /ext/bridge-config is denied.
    const nonLoopbackHttp = authorizeExtensionBridgeRequest(
      {
        headers: { origin: CHROME_EXT_ORIGIN, host: `127.0.0.1:${port}` },
        method: 'GET',
        url: new URL(`http://127.0.0.1:${port}${BRIDGE_CONFIG_PATH}`),
        transport: 'http',
        socket: { remoteAddress: '203.0.113.50', destroyed: false } as never,
      },
      'anonymous',
      { port: () => port, isLoopback: isLoopbackAddress },
    )
    expect(nonLoopbackHttp).toEqual({ kind: 'deny', status: 403 })
  })

  it('never admits host-authenticated routes (/ext/bridge-status, /ext/pair*) for extension Origins', async () => {
    const { port } = await bootRealHost({ withBridge: true })

    for (const [method, path] of [
      ['GET', BRIDGE_STATUS_PATH],
      ['GET', BRIDGE_PAIR_PATH],
      ['POST', BRIDGE_PAIR_APPROVE_PATH],
      ['POST', BRIDGE_PAIR_CANCEL_PATH],
    ] as const) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { origin: CHROME_EXT_ORIGIN },
      })
      expect([401, 403]).toContain(response.status)
    }

    // Confirm Peer type import remains valid in real Host context.
    const peer = new Peer(ctx!, { principal: { kind: 'owner' } })
    await peer.dispose()
  })
})
