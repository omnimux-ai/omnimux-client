import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { Context } from '@deepseek-ai/cordis'
import { registerScreenshotTool } from '../src/screenshot-tools.ts'
import { BridgeServer } from '../src/server.ts'
import type { BrowserHostApi, HostEventFrame } from '../src/host-api.ts'
import type { BridgeCaps } from '../src/protocol.ts'

describe('browser_screenshot dynamic registration and storage', () => {
  const closers: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (closers.length > 0) {
      const close = closers.pop()!
      await close()
    }
  })

  function makeMockCtx(attachments?: { saveImages: ReturnType<typeof vi.fn> }) {
    const tools = new Map<string, Record<string, unknown>>()
    const ctx = {
      get: vi.fn((service: string) => service === 'attachments' ? attachments : undefined),
      tools: {
        register: vi.fn((definition: Record<string, unknown> & { name: string }) => {
          tools.set(definition.name, definition)
          return () => { tools.delete(definition.name) }
        }),
      },
    } as unknown as Context
    return { ctx, tools }
  }

  it('stores captured screenshots as attachments and falls back from PNG to JPEG on IMAGE_TOO_LARGE', async () => {
    const saveImages = vi.fn(async (inputs: ReadonlyArray<{ data: Uint8Array; mediaType: string }>) => {
      if (inputs[0]?.mediaType === 'image/png') {
        const err = new Error('too big') as Error & { code?: string }
        err.code = 'IMAGE_TOO_LARGE'
        throw err
      }
      return [{ attachmentId: 'att-jpeg-1', mediaType: 'image/jpeg', bytes: 2048, width: 1280, height: 720 }]
    })
    const { ctx, tools } = makeMockCtx({ saveImages })
    const requestTool = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
      image: {
        data: Buffer.from('pixel-bytes').toString('base64'),
        mediaType: args.format === 'jpeg' ? 'image/jpeg' : 'image/png',
      },
    }))
    const bridge = { requestTool } as unknown as BridgeServer

    const dispose = registerScreenshotTool(ctx, bridge, { toolTimeoutMs: 5_000 })
    const tool = tools.get('browser_screenshot')!
    const exec = { signal: new AbortController().signal, agent: { id: 'sess-1' } }
    const execute = tool.execute as (args: unknown, e: typeof exec) => Promise<{ text: string; image: Record<string, unknown> }>
    const projectContent = tool.projectContent as (e: typeof exec) => Array<Record<string, unknown>> | undefined

    const value = await execute({}, exec)
    expect(requestTool).toHaveBeenNthCalledWith(1, 'browser_screenshot', { format: 'png' }, exec.signal, 5_000, 'sess-1')
    expect(requestTool).toHaveBeenNthCalledWith(2, 'browser_screenshot', { format: 'jpeg', quality: 80 }, exec.signal, 5_000, 'sess-1')
    expect(value.image).toMatchObject({ attachmentId: 'att-jpeg-1', mediaType: 'image/jpeg', bytes: 2048 })
    expect(value.text).toContain('1280x720 image/jpeg')
    expect(projectContent(exec)?.map((block) => block.type)).toEqual(['image', 'text'])

    dispose()
    expect(tools.size).toBe(0)
  })

  it('rejects missing attachments store and unsupported media types cleanly', async () => {
    const { ctx, tools } = makeMockCtx(undefined)
    const bridge = {
      requestTool: vi.fn(async () => ({ image: { data: 'AA==', mediaType: 'image/png' } })),
    } as unknown as BridgeServer
    registerScreenshotTool(ctx, bridge, { toolTimeoutMs: 2_000 })
    const tool = tools.get('browser_screenshot')!
    const exec = { signal: new AbortController().signal }
    await expect((tool.execute as (a: unknown, e: typeof exec) => Promise<unknown>)({}, exec)).rejects.toThrow(/No attachment store/i)

    const { ctx: ctx2, tools: tools2 } = makeMockCtx({ saveImages: vi.fn() })
    const bridge2 = {
      requestTool: vi.fn(async () => ({ image: { data: 'AA==', mediaType: 'image/svg+xml' } })),
    } as unknown as BridgeServer
    registerScreenshotTool(ctx2, bridge2, { toolTimeoutMs: 2_000 })
    await expect((tools2.get('browser_screenshot')!.execute as (a: unknown, e: typeof exec) => Promise<unknown>)({}, exec))
      .rejects.toThrow(/unsupported screenshot media type/i)
  })

  it('tracks clientCaps.screenshot over live BridgeServer WebSocket connections (#240)', async () => {
    const token = 'test-token-value-1234567890abcdef'
    const events: AsyncIterable<HostEventFrame> = {
      async *[Symbol.asyncIterator]() {
        await new Promise(() => {})
      },
    }
    const api: BrowserHostApi = {
      call: async () => ({ ok: true, value: 'ok' }),
      events: () => events,
      respond: async () => ({ accepted: true }),
    }
    const bridge = new BridgeServer({
      token,
      api,
      toolTimeoutMs: 1_000,
      caps: { textOnly: true, snapshotMaxChars: 12_000, maxInteractiveItems: 60 },
      injectBrowserSnapshot: vi.fn(),
      purgeSession: vi.fn(async () => {}),
      setModelMode: vi.fn(),
    })
    const httpServer: Server = createServer()
    httpServer.on('upgrade', (req, socket, head) => { bridge.handleUpgrade(req, socket, head) })
    await new Promise<void>((resolve) => { httpServer.listen(0, '127.0.0.1', resolve) })
    closers.push(() => bridge.close())
    closers.push(() => new Promise<void>((resolve) => { httpServer.close(() => resolve()) }))

    const { ctx, tools } = makeMockCtx({ saveImages: vi.fn() })
    let screenshotDisposer: (() => void) | null = null
    const sync = (caps: BridgeCaps | undefined) => {
      const enabled = bridge.hasConnection() && caps?.screenshot === true
      if (!enabled) {
        screenshotDisposer?.()
        screenshotDisposer = null
        return
      }
      if (screenshotDisposer === null) {
        screenshotDisposer = registerScreenshotTool(ctx, bridge, { toolTimeoutMs: 1_000 })
      }
    }
    const unsub = bridge.onCapsChange(sync)
    closers.push(unsub)

    const wsUrl = `ws://127.0.0.1:${(httpServer.address() as AddressInfo).port}/ext/bridge`

    // Before connect: browser_screenshot must not be registered.
    expect(tools.has('browser_screenshot')).toBe(false)

    // Connect with screenshot capability -> browser_screenshot registers.
    const ws1 = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      ws1.once('error', reject)
      ws1.once('open', () => {
        ws1.send(JSON.stringify({
          t: 'hello',
          token,
          caps: { textOnly: true, snapshotMaxChars: 12_000, maxInteractiveItems: 60, screenshot: true },
        }))
      })
      ws1.on('message', (data) => {
        const frame = JSON.parse(String(data)) as { t?: string }
        if (frame.t === 'hello.ok') resolve()
      })
    })
    expect(bridge.clientCaps()?.screenshot).toBe(true)
    expect(tools.has('browser_screenshot')).toBe(true)

    // Replace with client lacking screenshot capability -> unregisters.
    const ws2 = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      ws2.once('error', reject)
      ws2.once('open', () => {
        ws2.send(JSON.stringify({
          t: 'hello',
          token,
          caps: { textOnly: true, snapshotMaxChars: 12_000, maxInteractiveItems: 60 },
        }))
      })
      ws2.on('message', (data) => {
        const frame = JSON.parse(String(data)) as { t?: string }
        if (frame.t === 'hello.ok') resolve()
      })
    })
    expect(bridge.clientCaps()?.screenshot).toBeUndefined()
    expect(tools.has('browser_screenshot')).toBe(false)

    // Close -> caps cleared cleanly.
    await new Promise<void>((resolve) => {
      ws2.once('close', () => resolve())
      ws2.close()
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(bridge.hasConnection()).toBe(false)
    expect(tools.has('browser_screenshot')).toBe(false)
  })
})
