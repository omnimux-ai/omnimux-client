import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import type { Context } from '@deepseek-ai/cordis'
import type { BrowserHostApi } from '../src/api.ts'
import { DEFAULT_SNAPSHOT_MAX_CHARS, parseBridgeFrame } from '../src/protocol.ts'
import { BridgeServer } from '../src/server.ts'
import { createBrowserToolCall, createBrowserToolRegistrar } from '../src/tools.ts'
import { DEVTOOLS_TOOL_NAMES, DEFAULT_DEVTOOLS_MAX_CHARS, registerBrowserDevTools } from '../src/devtools-tools.ts'

describe('PR 3 browser DevTools dynamic registration and PR #149 disconnect retraction', () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  async function startHarness(onCapsChangeSpy = vi.fn()) {
    const tmp = mkdtempSync(join(tmpdir(), 'omnimux-devtools-srv-'))
    const registered = new Map<string, Record<string, unknown>>()
    const ctx = {
      tools: {
        register: vi.fn((definition: { name: string }) => {
          registered.set(definition.name, definition as Record<string, unknown>)
          return () => { registered.delete(definition.name) }
        }),
      },
    } as unknown as Context

    const api = {
      events: async function* (signal: AbortSignal) {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      },
      call: async () => ({ ok: true, value: {} }),
      respond: async () => ({ accepted: true }),
    } as unknown as BrowserHostApi

    const token = 'devtools-test-token-1234567890'
    const server = new BridgeServer({
      token,
      api,
      toolTimeoutMs: 5_000,
      caps: { textOnly: true, snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS, maxInteractiveItems: 60 },
      onCapsChange: onCapsChangeSpy,
      injectBrowserSnapshot: async () => {},
      purgeSession: async () => {},
      setModelMode: () => {},
      pingIntervalMs: 30_000,
    })

    const registrar = createBrowserToolRegistrar(ctx, server, {
      toolTimeoutMs: 5_000,
      snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS,
      maxInteractiveItems: 60,
    })
    const stopConn = server.onConnectionChange((connected) => registrar.sync(connected))

    let devToolsDisposers: Map<string, () => void> | null = null
    const syncDevTools = (caps: { devTools?: boolean } | undefined): void => {
      const enabled = server.hasConnection() && caps?.devTools === true
      if (!enabled) {
        if (devToolsDisposers !== null) {
          for (const dispose of devToolsDisposers.values()) dispose()
          devToolsDisposers.clear()
          devToolsDisposers = null
        }
        return
      }
      if (devToolsDisposers === null) {
        devToolsDisposers = registerBrowserDevTools(ctx, createBrowserToolCall(server, 5_000), {
          toolTimeoutMs: 5_000,
          devToolsMaxChars: DEFAULT_DEVTOOLS_MAX_CHARS,
        })
      }
    }
    const stopCaps = server.onCapsChange(syncDevTools)

    const httpServer: Server = createServer((_req, res) => { res.statusCode = 404; res.end() })
    httpServer.on('upgrade', (req, socket, head) => {
      server.handleUpgrade(req, socket, head)
    })
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()))
    const address = httpServer.address()
    if (typeof address === 'string' || address === null) throw new Error('bad server address')
    const wsUrl = `ws://127.0.0.1:${address.port}/ext/bridge`

    cleanups.push(async () => {
      stopCaps()
      stopConn()
      if (devToolsDisposers !== null) {
        for (const dispose of devToolsDisposers.values()) dispose()
      }
      registrar.dispose()
      await server.close()
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
      rmSync(tmp, { recursive: true, force: true })
    })

    return { wsUrl, token, server, registered, onCapsChangeSpy }
  }

  async function connectClient(wsUrl: string, token: string, devTools: boolean) {
    const ws = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    const helloOk = new Promise<void>((resolve) => {
      ws.on('message', (raw) => {
        const frame = parseBridgeFrame(String(raw))
        if (frame?.t === 'hello.ok') resolve()
      })
    })
    ws.send(JSON.stringify({
      t: 'hello',
      token,
      caps: { textOnly: true, snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS, maxInteractiveItems: 60, devTools },
    }))
    await helloOk
    return ws
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for bridge condition')
      await new Promise((r) => setTimeout(r, 15))
    }
  }

  it('registers all 9 DevTools tool contracts cleanly with zero middle dots', () => {
    const pageDataTools = new Set([
      'browser_devtools_elements',
      'browser_devtools_set_element_style',
      'browser_devtools_set_element_attribute',
      'browser_console_eval',
      'browser_console_logs',
      'browser_devtools_list_requests',
      'browser_devtools_get_request',
      'browser_devtools_request_body',
    ])
    const registered: string[] = []
    const ctx = {
      tools: {
        register: vi.fn((def: { name: string; description: string }) => {
          expect(def.description).not.toContain('·')
          if (pageDataTools.has(def.name)) {
            expect(def.description.toLowerCase()).toContain('untrusted')
          }
          registered.push(def.name)
          return () => {}
        }),
      },
    } as unknown as Context
    const disposers = registerBrowserDevTools(ctx, async () => ({ text: 'ok' }), {
      toolTimeoutMs: 5_000,
      devToolsMaxChars: DEFAULT_DEVTOOLS_MAX_CHARS,
    })
    expect(registered).toEqual([...DEVTOOLS_TOOL_NAMES])
    expect(disposers.size).toBe(9)
  })

  it('registers DevTools tools only when devTools is enabled, supports in-band caps.update, and retracts cleanly on disconnect (PR #149)', async () => {
    const onCapsChangeSpy = vi.fn()
    const h = await startHarness(onCapsChangeSpy)

    const ws1 = await connectClient(h.wsUrl, h.token, false)
    cleanups.push(() => ws1.close())
    await waitFor(() => h.registered.has('browser_snapshot'))
    expect(h.server.devToolsSupported()).toBe(false)
    for (const name of DEVTOOLS_TOOL_NAMES) expect(h.registered.has(name)).toBe(false)

    // Toggle ON in-band via caps.update without dropping WebSocket
    ws1.send(JSON.stringify({
      t: 'caps.update',
      caps: { textOnly: true, snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS, maxInteractiveItems: 60, devTools: true },
    }))
    await waitFor(() => h.server.devToolsSupported() === true)
    for (const name of DEVTOOLS_TOOL_NAMES) expect(h.registered.has(name)).toBe(true)

    // Toggle OFF in-band via caps.update
    ws1.send(JSON.stringify({
      t: 'caps.update',
      caps: { textOnly: true, snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS, maxInteractiveItems: 60, devTools: false },
    }))
    await waitFor(() => h.server.devToolsSupported() === false)
    for (const name of DEVTOOLS_TOOL_NAMES) expect(h.registered.has(name)).toBe(false)
    expect(h.registered.has('browser_snapshot')).toBe(true)

    // Replacement connection (hello with devTools: true) replaces cleanly without spurious undefined transition
    const ws2 = await connectClient(h.wsUrl, h.token, true)
    cleanups.push(() => ws2.close())
    await waitFor(() => h.registered.has('browser_console_eval'))
    expect(onCapsChangeSpy.mock.calls.some(([c]) => c === undefined)).toBe(false)

    // Closing active socket triggers PR #149 retraction (onCapsChange(undefined)) and drops all tools
    ws2.close()
    await waitFor(() => !h.registered.has('browser_console_eval') && !h.registered.has('browser_snapshot'))
    expect(onCapsChangeSpy.mock.calls.some(([c]) => c === undefined)).toBe(true)
    expect(h.server.devToolsSupported()).toBe(false)
  })
})
