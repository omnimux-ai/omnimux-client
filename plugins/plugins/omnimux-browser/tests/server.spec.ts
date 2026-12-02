import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { BridgeServer, BridgeToolError, isLoopbackAddress, messageToText, payloadCode, payloadMessage } from '../src/server.ts'
import { BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD, BRIDGE_MODEL_MODE_METHOD, BRIDGE_SESSION_PURGE_METHOD, type BridgeFrame } from '../src/protocol.ts'
import { SessionPurgeError } from '../src/session-purge.ts'
import type { BrowserHostApi, HostEventFrame } from '../src/host-api.ts'

const TOKEN = 'deadbeefdeadbeefdeadbeefdeadbeef'

/** 扩展上下文的 Origin（回环免 token 的必要条件）。 */
const EXT_ORIGIN = 'chrome-extension://test-extension-id'
const FIREFOX_EXT_ORIGIN = 'moz-extension://per-install-uuid'

/** Extension caps used by every hello in this suite. */
const CAPS = { textOnly: true as const, snapshotMaxChars: 12_000, maxInteractiveItems: 60 }

interface Harness {
  bridge: BridgeServer
  server: Server
  url: string
  callMock: ReturnType<typeof vi.fn>
  respondMock: ReturnType<typeof vi.fn>
}

async function startBridge(overrides: Partial<ConstructorParameters<typeof BridgeServer>[0]> = {}): Promise<Harness> {
  const callMock = vi.fn(async () => ({ ok: true as const, value: 'ok' }))
  const respondMock = vi.fn(async () => ({ accepted: true }))
  const events: AsyncIterable<HostEventFrame> = {
    async *[Symbol.asyncIterator]() {
      yield { rpcId: 'e1', method: 'session/subscribed', payload: { type: 'session/subscribed', sessionId: 's1', lastSeq: 0 } }
      yield { rpcId: 'e2', method: 'session/queue', payload: { type: 'session/queue', sessionId: 's1', items: [] } }
    },
  }
  const api: BrowserHostApi = {
    call: callMock,
    events: () => events,
    respond: respondMock,
  }
  const bridge = new BridgeServer({
    token: TOKEN,
    api,
    toolTimeoutMs: 1_000,
    caps: { textOnly: true, snapshotMaxChars: 12_000, maxInteractiveItems: 60 },
    injectBrowserSnapshot: vi.fn(),
    purgeSession: vi.fn(async () => {}),
    setModelMode: vi.fn(),
    ...overrides,
  })
  const server = createServer()
  server.on('upgrade', (req, socket, head) => { bridge.handleUpgrade(req, socket, head) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  return { bridge, server, url: `ws://127.0.0.1:${port}/ext/bridge`, callMock, respondMock }
}

function hostApi(overrides: Partial<BrowserHostApi> = {}): BrowserHostApi {
  return {
    call: async () => ({ ok: true, value: 'ok' }),
    async *events() {},
    respond: async () => ({ accepted: true }),
    ...overrides,
  }
}

function connect(url: string, origin?: string): Promise<{ ws: WebSocket; frames: BridgeFrame[]; done: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, origin !== undefined ? { headers: { origin } } : undefined)
    const frames: BridgeFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as BridgeFrame) })
    ws.on('error', reject)
    ws.on('open', () => {
      resolve({
        ws,
        frames,
        done: new Promise<void>((doneResolve) => {
          ws.on('close', () => { doneResolve() })
        }),
      })
    })
  })
}

function send(ws: WebSocket, frame: BridgeFrame): void {
  ws.send(JSON.stringify(frame))
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
}

const harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    await h.bridge.close()
    await new Promise<void>((resolve) => { h.server.close(() => resolve()) })
  }
})

describe('BridgeServer', () => {
  it('decodes every ws message delivery shape', () => {
    expect(messageToText([Buffer.from('a'), Buffer.from('b')])).toBe('ab')
    expect(messageToText(Buffer.from('hi'))).toBe('hi')
    expect(messageToText(new TextEncoder().encode('x').buffer)).toBe('x')
  })

  it('extracts tool error codes and messages with parser-gated fallbacks', () => {
    expect(payloadCode({ code: 'timeout', message: 'm' })).toBe('timeout')
    expect(payloadCode({ code: 42, message: 'm' })).toBe('internal')
    expect(payloadCode('garbage')).toBe('internal')
    expect(payloadCode(null)).toBe('internal')
    expect(payloadMessage({ code: 'x', message: 'm' })).toBe('m')
    expect(payloadMessage({ code: 'x', message: '' })).toBe('browser action failed')
    expect(payloadMessage({ code: 'x', message: 42 })).toBe('browser action failed')
    expect(payloadMessage('garbage')).toBe('browser action failed')
  })

  it('authenticates a valid hello and acknowledges caps', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(frames.find((f) => f.t === 'hello.ok')).toEqual({ t: 'hello.ok', caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    ws.close()
  })

  it.each([EXT_ORIGIN, 'chrome-extension://unrelated', 'chrome-extension://test/suffix'])('rejects unpaired extension %s without replacing the paired connection', async (origin) => {
    const h = await startBridge()
    harnesses.push(h)
    const paired = await connect(h.url, EXT_ORIGIN)
    send(paired.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => paired.frames.some((f) => f.t === 'hello.ok'))
    for (const token of ['', 'wrong']) {
      const { ws, frames, done } = await connect(h.url, origin)
      send(ws, { t: 'hello', token, caps: CAPS })
      await done
      expect(frames.some((f) => f.t === 'hello.ok')).toBe(false)
      expect(paired.ws.readyState).toBe(WebSocket.OPEN)
    }
    paired.ws.close()
  })

  it('requires a token from Firefox extension origins because their UUID is not an extension identity', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url, FIREFOX_EXT_ORIGIN)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('accepts an authenticated Firefox extension origin', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url, FIREFOX_EXT_ORIGIN)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(frames.find((f) => f.t === 'hello.ok')).toBeDefined()
    ws.close()
  })

  it('rejects loopback connections without a token when Origin is not an extension (malicious page)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url, 'https://evil.example')
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('rejects loopback connections without a token and without any Origin', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('still requires the token from non-loopback remotes', async () => {
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('closes sockets that never present hello', async () => {
    const h = await startBridge({ helloTimeoutMs: 500 })
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('rejects frames before hello', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'pong' })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('passes rpc frames to the Host adapter and relays a server-response envelope', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'rpc-1', method: 'session.list', payload: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result'))
    const result = frames.find((f) => f.t === 'rpc.result')
    expect(result).toMatchObject({ t: 'rpc.result', id: 'rpc-1', ok: true })
    expect(result).toMatchObject({
      result: { type: 'server-response', rpcId: 'rpc-1', result: { ok: true, value: 'ok' } },
    })
    expect(h.callMock).toHaveBeenCalledWith({
      rpcId: 'rpc-1', method: 'session.list', payload: {}, signal: expect.any(AbortSignal),
    })
    ws.close()
  })

  it('reports unexpected Host adapter failures as rpc.result errors', async () => {
    const h = await startBridge({ api: hostApi({ call: async () => { throw new Error('boom') } }) })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'rpc-2', method: 'session.list', payload: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'rpc-2'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'rpc-2'))
      .toMatchObject({ t: 'rpc.result', id: 'rpc-2', ok: false, error: { code: 'internal', message: 'Error: boom' } })
    ws.close()
  })

  it('injects followed-page snapshots without forwarding the internal RPC to the gateway', async () => {
    const injectBrowserSnapshot = vi.fn()
    const h = await startBridge({ injectBrowserSnapshot })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'snapshot-1',
      method: BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD,
      payload: { sessionId: 'session-1', snapshot: 'Page: Other target' },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'snapshot-1'))

    expect(injectBrowserSnapshot).toHaveBeenCalledWith('session-1', 'Page: Other target')
    expect(h.callMock).not.toHaveBeenCalled()
    expect(frames).toContainEqual({
      t: 'rpc.result', id: 'snapshot-1', ok: true, result: { accepted: true },
    })

    send(ws, {
      t: 'rpc',
      id: 'snapshot-invalid',
      method: BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD,
      payload: { sessionId: '', snapshot: '' },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'snapshot-invalid'))
    expect(frames).toContainEqual(expect.objectContaining({
      t: 'rpc.result', id: 'snapshot-invalid', ok: false, error: expect.objectContaining({ code: 'bad-request' }),
    }))
    ws.close()
  })

  it('purges sessions through the internal RPC without forwarding it to the gateway', async () => {
    const purgeSession = vi.fn(async () => {})
    const h = await startBridge({ purgeSession })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'purge-1',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: 'session-82222a77-aab5-4c0b-b33e-6376973ec93d' },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'purge-1'))

    expect(purgeSession).toHaveBeenCalledWith('session-82222a77-aab5-4c0b-b33e-6376973ec93d')
    expect(h.callMock).not.toHaveBeenCalled()
    expect(frames).toContainEqual({
      t: 'rpc.result', id: 'purge-1', ok: true, result: { purged: true },
    })

    send(ws, {
      t: 'rpc',
      id: 'purge-invalid',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: '' },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'purge-invalid'))
    expect(frames).toContainEqual(expect.objectContaining({
      t: 'rpc.result', id: 'purge-invalid', ok: false, error: expect.objectContaining({ code: 'bad-request' }),
    }))

    const failing = vi.fn(async () => { throw new SessionPurgeError('running', 'cancel it first') })
    const failureBridge = await startBridge({ purgeSession: failing })
    harnesses.push(failureBridge)
    const failure = await connect(failureBridge.url)
    send(failure.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => failure.frames.some((frame) => frame.t === 'hello.ok'))
    send(failure.ws, {
      t: 'rpc',
      id: 'purge-running',
      method: BRIDGE_SESSION_PURGE_METHOD,
      payload: { sessionId: 'session-82222a77-aab5-4c0b-b33e-6376973ec93d' },
    })
    await waitFor(() => failure.frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'purge-running'))
    expect(failure.frames).toContainEqual(expect.objectContaining({
      t: 'rpc.result', id: 'purge-running', ok: false, error: { code: 'running', message: 'cancel it first' },
    }))
    ws.close()
    failure.ws.close()
  })

  it('finishes snapshot injection before forwarding a prompt for the same session', async () => {
    let releaseInjection!: () => void
    const injectionGate = new Promise<void>((resolve) => { releaseInjection = resolve })
    const injectBrowserSnapshot = vi.fn(async () => { await injectionGate })
    const h = await startBridge({ injectBrowserSnapshot })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc', id: 'snapshot', method: BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD,
      payload: { sessionId: 'session-ordered', snapshot: 'Current page' },
    })
    send(ws, {
      t: 'rpc', id: 'prompt-after-snapshot', method: 'session.prompt',
      payload: { sessionId: 'session-ordered', mode: 'queue', content: [] },
    })

    await waitFor(() => injectBrowserSnapshot.mock.calls.length === 1)
    expect(h.callMock).not.toHaveBeenCalled()
    releaseInjection()
    await waitFor(() => h.callMock.mock.calls.length === 1)
    await waitFor(() => frames.some((frame) => frame.t === 'rpc.result' && frame.id === 'prompt-after-snapshot'))
    expect(frames.filter((frame) => frame.t === 'rpc.result').map((frame) => frame.id)).toEqual([
      'snapshot',
      'prompt-after-snapshot',
    ])
    ws.close()
  })

  it('orders prompt before cancel for one session without blocking other sessions', async () => {
    let releasePrompt!: () => void
    const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve })
    const calls: Array<{ method: string; sessionId: string }> = []
    const call = vi.fn(async (request: Parameters<BrowserHostApi['call']>[0]) => {
      const sessionId = (request.payload as { sessionId: string }).sessionId
      calls.push({ method: request.method, sessionId })
      if (request.method === 'session.prompt' && sessionId === 'provisional') await promptGate
      return { ok: true as const, value: { accepted: true } }
    })
    const h = await startBridge({ api: hostApi({ call }) })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc', id: 'prompt', method: 'session.prompt',
      payload: { sessionId: 'provisional', mode: 'queue', content: [] },
    })
    send(ws, { t: 'rpc', id: 'cancel', method: 'session.cancel', payload: { sessionId: 'provisional' } })
    send(ws, { t: 'rpc', id: 'other-cancel', method: 'session.cancel', payload: { sessionId: 'other' } })

    await waitFor(() => calls.some((call) => call.sessionId === 'other'))
    expect(calls).toContainEqual({ method: 'session.prompt', sessionId: 'provisional' })
    expect(calls).toContainEqual({ method: 'session.cancel', sessionId: 'other' })
    expect(calls).not.toContainEqual({ method: 'session.cancel', sessionId: 'provisional' })

    releasePrompt()
    await waitFor(() => calls.some((call) => call.method === 'session.cancel' && call.sessionId === 'provisional'))
    expect(calls.filter((call) => call.sessionId === 'provisional')).toEqual([
      { method: 'session.prompt', sessionId: 'provisional' },
      { method: 'session.cancel', sessionId: 'provisional' },
    ])
    await waitFor(() => frames.filter((frame) => frame.t === 'rpc.result').length === 3)
    ws.close()
  })

  it('relays interaction responses to the Host adapter with the original rpcId', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))
    send(ws, {
      t: 'respond',
      id: 'response-1',
      rpcId: 'question-1',
      result: { ok: true, value: { sessionId: 'session-1', answer: { answers: [{ id: 'db', selected: ['SQLite'] }] } } },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'respond.result'))

    expect(frames).toContainEqual(expect.objectContaining({
      t: 'respond.result', id: 'response-1', ok: true,
    }))
    expect(h.respondMock).toHaveBeenCalledWith(
      'question-1',
      { ok: true, value: { sessionId: 'session-1', answer: { answers: [{ id: 'db', selected: ['SQLite'] }] } } },
      expect.any(AbortSignal),
    )
    ws.close()
  })

  it('returns Host response failures to the extension', async () => {
    const h = await startBridge({ api: hostApi({ respond: async () => { throw new Error('response rejected') } }) })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))
    send(ws, {
      t: 'respond', id: 'response-2', rpcId: 'question-2',
      result: { ok: false, error: { code: 'cancelled', message: 'user dismissed the question', details: {} } },
    })
    await waitFor(() => frames.some((frame) => frame.t === 'respond.result' && frame.id === 'response-2'))
    expect(frames).toContainEqual({
      t: 'respond.result', id: 'response-2', ok: false,
      error: { code: 'internal', message: 'Error: response rejected' },
    })
    ws.close()
  })

  it('rejects privileged methods from non-loopback remotes', async () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('192.168.1.5')).toBe(false)
    expect(isLoopbackAddress(undefined)).toBe(false)
  })

  it('dispatches tool calls and resolves on tool.result', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const result = h.bridge.requestTool('browser_click', { index: 1 }, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    expect(call.name).toBe('browser_click')
    expect(call.args).toEqual({ index: 1 })
    send(ws, { t: 'tool.result', id: call.id, ok: true, result: { text: 'clicked' } })
    await expect(result).resolves.toEqual({ text: 'clicked' })
    ws.close()
  })

  it('rejects tool calls whose signal is already aborted before dispatch', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url, EXT_ORIGIN)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const abort = new AbortController()
    abort.abort()
    expect(() => h.bridge.requestTool('browser_click', {}, abort.signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
    // 没有 tool.call 被发出
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(frames.some((f) => f.t === 'tool.call')).toBe(false)
    ws.close()
  })

  it('rejects tool calls when no extension is connected', async () => {
    const h = await startBridge()
    harnesses.push(h)
    expect(() => h.bridge.requestTool('browser_click', {}, new AbortController().signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
  })

  it('times out tool calls that never settle', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    await expect(h.bridge.requestTool('browser_wait', {}, new AbortController().signal, 30))
      .rejects.toMatchObject({ code: 'timeout' })
    await waitFor(() => frames.some((frame) => frame.t === 'tool.cancel'))
    const call = frames.find((frame) => frame.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    expect(frames).toContainEqual({ t: 'tool.cancel', id: call.id })
    ws.close()
  })

  it('propagates extension-reported tool errors', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const result = h.bridge.requestTool('browser_navigate', { url: 'https://x' }, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    send(ws, { t: 'tool.result', id: call.id, ok: false, error: { code: 'action-failed', message: 'blocked' } })
    await expect(result).rejects.toBeInstanceOf(BridgeToolError)
    await expect(result).rejects.toMatchObject({ code: 'action-failed', message: 'blocked' })
    ws.close()
  })

  it('settles pending tool calls when a replacement connection arrives', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const first = await connect(h.url)
    send(first.ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => first.frames.some((f) => f.t === 'hello.ok'))
    const pending = h.bridge.requestTool('browser_click', {}, new AbortController().signal)
    // Attach the assertion eagerly: the replacement below settles it before the final await.
    const pendingAssertion = expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    await waitFor(() => first.frames.some((f) => f.t === 'tool.call'))

    const second = await connect(h.url)
    send(second.ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => second.frames.some((f) => f.t === 'hello.ok'))

    await pendingAssertion
    first.ws.close()
    second.ws.close()
  })

  it('aborts tool calls when the caller signal fires', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const abort = new AbortController()
    const pending = h.bridge.requestTool('browser_click', {}, abort.signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((frame) => frame.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    abort.abort()
    await expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    await waitFor(() => frames.some((frame) => frame.t === 'tool.cancel'))
    expect(frames).toContainEqual({ t: 'tool.cancel', id: call.id })
    ws.close()
  })

  it('forwards the owning session with a tool call', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const pending = h.bridge.requestTool(
      'browser_click',
      {},
      new AbortController().signal,
      1_000,
      'session-browser',
    )
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((frame) => frame.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    expect(call.sessionId).toBe('session-browser')
    send(ws, { t: 'tool.result', id: call.id, ok: true, result: { text: 'done' } })
    await expect(pending).resolves.toEqual({ text: 'done' })
    ws.close()
  })

  it('pumps event frames to the connected extension', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { textOnly: true, snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.filter((f) => f.t === 'event').length >= 2)
    const events = frames.filter((f) => f.t === 'event') as Extract<BridgeFrame, { t: 'event' }>[]
    expect(events.map((e) => e.frame.method)).toEqual(['session/subscribed', 'session/queue'])
    ws.close()
  })

  it('settles pending tool calls when the send fails mid-flight', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const pending = h.bridge.requestTool('browser_click', {}, new AbortController().signal)
    // Tear the socket down immediately: the in-flight send reports a write
    // failure (or the close path wins — either settles as bridge-closed).
    const assertion = expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    ws.terminate()
    await assertion
  })

  it('closes cleanly twice (second close is a no-op on the acceptor)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    await h.bridge.close()
    await h.bridge.close()
  })

  it('sends protocol pings on the configured cadence and the client answers pong', async () => {
    const h = await startBridge({ pingIntervalMs: 50 })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'ping'))
    send(ws, { t: 'pong' })
    ws.close()
  })

  it('stops the stream-failed arm when the pump fails after the socket closed', async () => {
    const lateFailEvents: AsyncIterable<HostEventFrame> = {
      async *[Symbol.asyncIterator]() {
        yield { rpcId: 'l1', method: 'session/subscribed', payload: { type: 'session/subscribed', sessionId: 's1', lastSeq: 0 } }
        await new Promise((resolve) => { setTimeout(resolve, 120) })
        throw new Error('late failure')
      },
    }
    const h = await startBridge({ api: hostApi({ events: () => lateFailEvents }) })
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    ws.close()
    await done
    // The pump fails after the close: the abort flag suppresses the error frame.
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    expect(frames.some((f) => f.t === 'error')).toBe(false)
  })

  it('closes cleanly and rejects pending work', async () => {
    const h = await startBridge()
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const pending = h.bridge.requestTool('browser_click', {}, new AbortController().signal)
    // Attach the assertion eagerly: close() settles it before the final await.
    const pendingAssertion = expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    await h.bridge.close()
    await pendingAssertion
    expect(() => h.bridge.requestTool('browser_click', {}, new AbortController().signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
    ws.close()
  })

  it('tracks connection state through auth, close, and replacement', async () => {
    const h = await startBridge()
    harnesses.push(h)
    expect(h.bridge.hasConnection()).toBe(false)
    const { ws, frames, done } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(h.bridge.hasConnection()).toBe(true)
    ws.close()
    await done
    // The server processes the close asynchronously; poll for the outcome.
    await expect.poll(() => h.bridge.hasConnection()).toBe(false)
  })

  it('emits connection lifecycle changes, treats replacement as still connected, and honors unsubscribe', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const states: boolean[] = []
    const unsubscribe = h.bridge.onConnectionChange(connected => { states.push(connected) })

    const first = await connect(h.url)
    send(first.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => first.frames.some(f => f.t === 'hello.ok'))
    expect(states).toEqual([true])

    const second = await connect(h.url)
    send(second.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => second.frames.some(f => f.t === 'hello.ok'))
    expect(states).toEqual([true, true])
    expect(h.bridge.hasConnection()).toBe(true)

    second.ws.close()
    await second.done
    await expect.poll(() => h.bridge.hasConnection()).toBe(false)
    expect(states).toEqual([true, true, false])

    unsubscribe()
    unsubscribe()
    const third = await connect(h.url)
    send(third.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => third.frames.some(f => f.t === 'hello.ok'))
    third.ws.close()
    expect(states).toEqual([true, true, false])
  })

  it('closes sockets on unparseable frames and ignores client-only frames when ready', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    // Client-only shapes after ready are ignored (no error frame, no close).
    send(ws, { t: 'pong' })
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(ws.readyState).toBe(WebSocket.OPEN)
    // Garbage is a protocol violation and closes the socket.
    ws.send('not-json')
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('relays business failures inside the server-response and isolates thrown adapter errors', async () => {
    const h = await startBridge({
      api: hostApi({ call: async () => ({
        ok: false,
        error: { code: 'session-not-found', message: 'missing', details: {} },
      }) }),
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'rpc-3', method: 'session.list', payload: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'rpc-3'))
    const businessFailure = frames.find((f) => f.t === 'rpc.result' && f.id === 'rpc-3')!
    expect(businessFailure).toMatchObject({
      t: 'rpc.result', id: 'rpc-3', ok: true,
      result: { type: 'server-response', result: { ok: false, error: { code: 'session-not-found' } } },
    })
    ws.close()

    const throwing = await startBridge({
      api: hostApi({ call: async () => { throw new Error('boom') } }),
    })
    harnesses.push(throwing)
    const second = await connect(throwing.url)
    send(second.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => second.frames.some((f) => f.t === 'hello.ok'))
    send(second.ws, { t: 'rpc', id: 'rpc-4', method: 'session.list', payload: {} })
    await waitFor(() => second.frames.some((f) => f.t === 'rpc.result' && f.id === 'rpc-4'))
    expect(second.frames.find((f) => f.t === 'rpc.result' && f.id === 'rpc-4'))
      .toMatchObject({ t: 'rpc.result', id: 'rpc-4', ok: false, error: { code: 'internal', message: 'Error: boom' } })
    second.ws.close()
  })

  it('ignores tool results with unknown ids', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    // Unknown id: ignored, connection stays healthy.
    send(ws, { t: 'tool.result', id: 'nope', ok: true, result: {} })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
  })

  it('rejects privileged methods from non-loopback remotes over a real socket', async () => {
    // The sandbox cannot bind arbitrary loopback literals, so the remote
    // address is forced through the test seam; the socket itself is real.
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'priv-1', method: 'settings.describe', payload: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'priv-1'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'priv-1'))
      .toMatchObject({ t: 'rpc.result', id: 'priv-1', ok: false, error: { code: 'forbidden' } })
    // Non-privileged methods still pass for the same remote.
    send(ws, { t: 'rpc', id: 'priv-2', method: 'session.list', payload: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'priv-2'))
    const allowed = frames.find((f): f is Extract<BridgeFrame, { t: 'rpc.result' }> => f.t === 'rpc.result' && f.id === 'priv-2')!
    expect(allowed.ok).toBe(true)
    ws.close()
  })

  it('reports a failed event stream and closes the generation for reconnect', async () => {
    const failingEvents: AsyncIterable<HostEventFrame> = {
      async *[Symbol.asyncIterator]() {
        yield { rpcId: 'f1', method: 'session/subscribed', payload: { type: 'session/subscribed', sessionId: 's1', lastSeq: 0 } }
        throw new Error('stream broke')
      },
    }
    const h = await startBridge({ api: hostApi({ events: () => failingEvents }) })
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'error' && f.code === 'stream-failed'))
    expect(frames.find((f) => f.t === 'error')).toMatchObject({ t: 'error', code: 'stream-failed' })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('stops pumping events once the socket closes mid-stream', async () => {
    const slowEvents: AsyncIterable<HostEventFrame> = {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 100; i += 1) {
          yield { rpcId: `s${i}`, method: 'session/subscribed', payload: { type: 'session/subscribed', sessionId: 's1', lastSeq: i } }
          await new Promise((resolve) => { setTimeout(resolve, 10) })
        }
      },
    }
    const h = await startBridge({ api: hostApi({ events: () => slowEvents }) })
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.filter((f) => f.t === 'event').length >= 2)
    ws.close()
    await done
    // The pump must stop sending after close instead of writing to a dead socket.
    const countBefore = frames.filter((f) => f.t === 'event').length
    await new Promise((resolve) => { setTimeout(resolve, 80) })
    expect(frames.filter((f) => f.t === 'event').length).toBe(countBefore)
  })
})

describe('bridge.modelMode', () => {
  it('applies set payloads through the injected setter without touching the gateway', async () => {
    const setModelMode = vi.fn()
    const h = await startBridge({ setModelMode })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))

    send(ws, {
      t: 'rpc', id: 'mode-1', method: BRIDGE_MODEL_MODE_METHOD,
      payload: { auto: false, modelId: 'gpt-5.5' },
    })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'mode-1'))
    expect(setModelMode).toHaveBeenCalledWith({ auto: false })
    expect(frames).toContainEqual({
      t: 'rpc.result', id: 'mode-1', ok: true, result: { applied: true },
    })
    expect(h.callMock).not.toHaveBeenCalled()

    send(ws, {
      t: 'rpc', id: 'mode-2', method: BRIDGE_MODEL_MODE_METHOD,
      payload: { auto: true },
    })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'mode-2'))
    expect(setModelMode).toHaveBeenLastCalledWith({ auto: true })
    ws.close()
  })

  it.each([
    ['string payload', 'auto'],
    ['missing auto', { modelId: 'gpt-5.5' }],
    ['non-boolean auto', { auto: 'yes' }],
    ['null payload', null],
  ])('rejects %s as bad-request without calling the setter', async (_label, payload) => {
    const setModelMode = vi.fn()
    const h = await startBridge({ setModelMode })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))

    send(ws, { t: 'rpc', id: 'mode-bad', method: BRIDGE_MODEL_MODE_METHOD, payload })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'mode-bad'))
    expect(frames).toContainEqual(expect.objectContaining({
      t: 'rpc.result', id: 'mode-bad', ok: false, error: expect.objectContaining({ code: 'bad-request' }),
    }))
    expect(setModelMode).not.toHaveBeenCalled()
    ws.close()
  })
})

describe('authenticated unary text completion', () => {
  it('waits for final text rather than a session acceptance receipt', async () => {
    let finish!: (value: unknown) => void
    const completeText = vi.fn(() => new Promise<unknown>(resolve => { finish = resolve }))
    const h = await startBridge({ completeText }); harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some(f => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'completion', method: 'bridge.completeText', payload: { prompt: 'hello', system: 'brief' } })
    await waitFor(() => completeText.mock.calls.length === 1)
    expect(frames.some(f => f.t === 'rpc.result' && f.id === 'completion')).toBe(false)
    finish({ text: ' completed body ' })
    await waitFor(() => frames.some(f => f.t === 'rpc.result' && f.id === 'completion'))
    expect(frames.find(f => f.t === 'rpc.result' && f.id === 'completion')).toMatchObject({ ok: true, result: { text: 'completed body' } })
    expect(h.callMock).not.toHaveBeenCalled()
    ws.close()
  })
  it('propagates completion errors and rejects malformed requests without calling the service', async () => {
    const completeText = vi.fn(async () => { throw new Error('model unavailable') })
    const h = await startBridge({ completeText }); harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS }); await waitFor(() => frames.some(f => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'bad', method: 'bridge.completeText', payload: { prompt: '' } })
    await waitFor(() => frames.some(f => f.t === 'rpc.result' && f.id === 'bad'))
    expect(completeText).not.toHaveBeenCalled()
    send(ws, { t: 'rpc', id: 'error', method: 'bridge.completeText', payload: { prompt: 'hello' } })
    await waitFor(() => frames.some(f => f.t === 'rpc.result' && f.id === 'error'))
    expect(frames.find(f => f.t === 'rpc.result' && f.id === 'error')).toMatchObject({ ok: false, error: { message: 'model unavailable' } })
    ws.close()
  })
  it('does not call completion before authenticated hello', async () => {
    const completeText = vi.fn(async () => 'never')
    const h = await startBridge({ completeText }); harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'rpc', id: 'unauthorized', method: 'bridge.completeText', payload: { prompt: 'spend' } })
    await done
    expect(completeText).not.toHaveBeenCalled()
  })
})

// --- Issue #3629: bridge.textGeneration pinning and the optional completeText model ---

import {
  BRIDGE_COMPLETE_TEXT_METHOD,
  BRIDGE_TEXT_GENERATION_METHOD,
  TEXT_GENERATION_MAX_ID_CHARS,
  TEXT_GENERATION_MAX_OPTION_CHARS,
  parseTextGenerationRequest,
} from '../src/protocol.ts'

/** The rpc.result frame for one id, or undefined while it is still pending. */
function rpcResult(frames: BridgeFrame[], id: string): Extract<BridgeFrame, { t: 'rpc.result' }> | undefined {
  return frames.find((frame): frame is Extract<BridgeFrame, { t: 'rpc.result' }> => frame.t === 'rpc.result' && frame.id === id)
}

describe('parseTextGenerationRequest', () => {
  it('accepts a full pin payload and drops empty optional values', () => {
    expect(parseTextGenerationRequest({
      sessionId: 'session-1',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoningEffort: 'high',
    })).toEqual({
      sessionId: 'session-1',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoningEffort: 'high',
    })
    expect(parseTextGenerationRequest({ sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic', reasoningEffort: '' }))
      .toEqual({ sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' })
  })

  it('accepts the exact frozen boundaries', () => {
    const maxId = 'm'.repeat(TEXT_GENERATION_MAX_ID_CHARS)
    const maxOption = 'o'.repeat(TEXT_GENERATION_MAX_OPTION_CHARS)
    expect(parseTextGenerationRequest({
      sessionId: maxId,
      model: maxId,
      provider: maxOption,
      reasoningEffort: maxOption,
    })).toEqual({ sessionId: maxId, model: maxId, provider: maxOption, reasoningEffort: maxOption })
  })

  it('rejects illegal pin payloads', () => {
    const overlongId = 'x'.repeat(TEXT_GENERATION_MAX_ID_CHARS + 1)
    const overlongOption = 'x'.repeat(TEXT_GENERATION_MAX_OPTION_CHARS + 1)
    const payloads: unknown[] = [
      undefined,
      null,
      'session-1',
      42,
      [],
      {},
      { model: 'claude-opus-4-6' },
      { sessionId: 'session-1' },
      { sessionId: '', model: 'claude-opus-4-6' },
      { sessionId: '   ', model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: '' },
      { sessionId: 'session-1', model: '   ' },
      { sessionId: overlongId, model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: overlongId },
      { sessionId: 'session-1', model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: '' },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: '   ' },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 7 },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: overlongOption },
      { sessionId: 'session-1', model: 'claude-opus-4-6', reasoningEffort: overlongOption },
      { sessionId: 'session-1', model: 'claude-opus-4-6', reasoningEffort: null },
    ]
    for (const payload of payloads) {
      expect(parseTextGenerationRequest(payload)).toBeUndefined()
    }
  })
})

describe('bridge.textGeneration', () => {
  it('pins the session through the injected service and answers pinned', async () => {
    const pinTextGeneration = vi.fn(async () => {})
    const h = await startBridge({ pinTextGeneration })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'pin-1',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic', reasoningEffort: 'high' },
    })
    await waitFor(() => rpcResult(frames, 'pin-1') !== undefined)

    expect(pinTextGeneration).toHaveBeenCalledWith({
      sessionId: 'session-1',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoningEffort: 'high',
    })
    expect(rpcResult(frames, 'pin-1')).toEqual({ t: 'rpc.result', id: 'pin-1', ok: true, result: { pinned: true } })
    expect(h.callMock).not.toHaveBeenCalled()
    ws.close()
  })

  it('rejects illegal payloads with bad-request before the pin runs', async () => {
    const pinTextGeneration = vi.fn(async () => {})
    const h = await startBridge({ pinTextGeneration })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    const payloads: unknown[] = [
      { model: 'claude-opus-4-6' },
      { sessionId: '', model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: '' },
      { sessionId: 'x'.repeat(TEXT_GENERATION_MAX_ID_CHARS + 1), model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: 'claude-opus-4-6' },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: '' },
      { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'x'.repeat(TEXT_GENERATION_MAX_OPTION_CHARS + 1) },
      null,
    ]
    let index = 0
    for (const payload of payloads) {
      index += 1
      const id = `pin-bad-${index}`
      send(ws, { t: 'rpc', id, method: BRIDGE_TEXT_GENERATION_METHOD, payload })
      await waitFor(() => rpcResult(frames, id) !== undefined)
      expect(rpcResult(frames, id)).toMatchObject({ t: 'rpc.result', id, ok: false, error: { code: 'bad-request' } })
    }
    expect(pinTextGeneration).not.toHaveBeenCalled()
    expect(h.callMock).not.toHaveBeenCalled()
    ws.close()
  })

  it('answers internal when the pin service is not injected', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'pin-missing',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' },
    })
    await waitFor(() => rpcResult(frames, 'pin-missing') !== undefined)

    expect(rpcResult(frames, 'pin-missing')).toEqual({
      t: 'rpc.result',
      id: 'pin-missing',
      ok: false,
      error: { code: 'internal', message: 'Text generation pin unavailable' },
    })
    ws.close()
  })

  it('surfaces a failed pin as internal', async () => {
    const pinTextGeneration = vi.fn(async () => { throw new Error('model unavailable') })
    const h = await startBridge({ pinTextGeneration })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'pin-failed',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: 'session-1', model: 'claude-opus-4-6', provider: 'anthropic' },
    })
    await waitFor(() => rpcResult(frames, 'pin-failed') !== undefined)

    expect(rpcResult(frames, 'pin-failed')).toEqual({
      t: 'rpc.result',
      id: 'pin-failed',
      ok: false,
      error: { code: 'internal', message: 'model unavailable' },
    })
    ws.close()
  })

  it('finishes the pin before forwarding a prompt for the same session', async () => {
    let releasePin!: () => void
    const pinGate = new Promise<void>((resolve) => { releasePin = resolve })
    const order: string[] = []
    const pinTextGeneration = vi.fn(async () => {
      order.push('pin')
      await pinGate
      order.push('pin-settled')
    })
    const call = vi.fn(async (request: Parameters<BrowserHostApi['call']>[0]) => {
      order.push(`api:${request.method}`)
      return { ok: true as const, value: { accepted: true } }
    })
    const h = await startBridge({ pinTextGeneration, api: hostApi({ call }) })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'pin-ordered',
      method: BRIDGE_TEXT_GENERATION_METHOD,
      payload: { sessionId: 'session-ordered', model: 'claude-opus-4-6', provider: 'anthropic' },
    })
    send(ws, {
      t: 'rpc',
      id: 'prompt-after-pin',
      method: 'session.prompt',
      payload: { sessionId: 'session-ordered', mode: 'queue', content: [] },
    })

    await waitFor(() => pinTextGeneration.mock.calls.length === 1)
    expect(order).toEqual(['pin'])
    expect(call).not.toHaveBeenCalled()
    releasePin()
    await waitFor(() => rpcResult(frames, 'prompt-after-pin') !== undefined)
    expect(order).toEqual(['pin', 'pin-settled', 'api:session.prompt'])
    ws.close()
  })

  it('finishes session.setPermission before forwarding a prompt for the same session', async () => {
    let releasePermission!: () => void
    const permissionGate = new Promise<void>((resolve) => { releasePermission = resolve })
    const order: string[] = []
    const call = vi.fn(async (request: Parameters<BrowserHostApi['call']>[0]) => {
      order.push(`start:${request.method}`)
      if (request.method === 'session.setPermission') {
        await permissionGate
      }
      order.push(`end:${request.method}`)
      return { ok: true as const, value: { accepted: true } }
    })
    const h = await startBridge({ api: hostApi({ call }) })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'perm-ordered',
      method: 'session.setPermission',
      payload: { sessionId: 'session-perm-ordered', preset: 'workspace-write' },
    })
    send(ws, {
      t: 'rpc',
      id: 'prompt-after-perm',
      method: 'session.prompt',
      payload: { sessionId: 'session-perm-ordered', mode: 'queue', content: [] },
    })

    await waitFor(() => call.mock.calls.length === 1)
    expect(order).toEqual(['start:session.setPermission'])
    releasePermission()
    await waitFor(() => rpcResult(frames, 'prompt-after-perm') !== undefined)
    expect(order).toEqual([
      'start:session.setPermission',
      'end:session.setPermission',
      'start:session.prompt',
      'end:session.prompt',
    ])
    ws.close()
  })
})

describe('bridge.completeText model passthrough', () => {
  it('forwards the optional model and omits it when unset', async () => {
    const requests: Array<{ prompt: string; system: string; model?: string; maxTokens: number }> = []
    const completeText = vi.fn(async (request: { prompt: string; system: string; model?: string; maxTokens: number }) => {
      requests.push(request)
      return 'body'
    })
    const h = await startBridge({ completeText })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((frame) => frame.t === 'hello.ok'))

    send(ws, {
      t: 'rpc',
      id: 'text-model',
      method: BRIDGE_COMPLETE_TEXT_METHOD,
      payload: { prompt: 'hello', system: 'brief', model: 'claude-opus-4-6' },
    })
    await waitFor(() => rpcResult(frames, 'text-model') !== undefined)
    expect(requests[0]?.model).toBe('claude-opus-4-6')
    expect(requests[0]?.prompt).toBe('hello')
    expect(rpcResult(frames, 'text-model')).toMatchObject({ ok: true, result: { text: 'body' } })

    send(ws, { t: 'rpc', id: 'text-plain', method: BRIDGE_COMPLETE_TEXT_METHOD, payload: { prompt: 'hello' } })
    await waitFor(() => rpcResult(frames, 'text-plain') !== undefined)
    expect(requests[1] !== undefined && 'model' in requests[1]).toBe(false)

    send(ws, {
      t: 'rpc',
      id: 'text-empty',
      method: BRIDGE_COMPLETE_TEXT_METHOD,
      payload: { prompt: 'hello', model: '' },
    })
    await waitFor(() => rpcResult(frames, 'text-empty') !== undefined)
    expect(requests[2] !== undefined && 'model' in requests[2]).toBe(false)

    send(ws, {
      t: 'rpc',
      id: 'text-overlong',
      method: BRIDGE_COMPLETE_TEXT_METHOD,
      payload: { prompt: 'hello', model: 'x'.repeat(TEXT_GENERATION_MAX_ID_CHARS + 1) },
    })
    await waitFor(() => rpcResult(frames, 'text-overlong') !== undefined)
    expect(rpcResult(frames, 'text-overlong')).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(completeText).toHaveBeenCalledTimes(3)
    ws.close()
  })
})
