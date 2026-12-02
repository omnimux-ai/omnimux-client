import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { invokeBridgeTweetWriter } from '../src/index.ts'
import { BridgeServer } from '../src/server.ts'
import {
  BRIDGE_TWEET_WRITER_METHOD,
  parseTweetWriterOutcome,
  parseTweetWriterRequest,
  type BridgeFrame,
  type TweetWriterOutcome,
} from '../src/protocol.ts'
import type { BrowserHostApi } from '../src/host-api.ts'

const TOKEN = 'deadbeefdeadbeefdeadbeefdeadbeef'
const CAPS = { textOnly: true as const, snapshotMaxChars: 12_000, maxInteractiveItems: 60, tweetWriter: true as const }
const VALID_REQ = {
  mode: 'reply' as const,
  sourceText: 'Why multi-agent demos fail without verification checks.',
  lang: 'en' as const,
  candidateCount: 3,
  enableRank: false,
  idempotencyKey: 'tw_test_0001',
}

interface Harness { bridge: BridgeServer; server: Server; url: string }
const harnesses: Harness[] = []

async function startBridge(overrides: Partial<ConstructorParameters<typeof BridgeServer>[0]> = {}): Promise<Harness> {
  const api: BrowserHostApi = { call: vi.fn(async () => ({ ok: true as const, value: 'ok' })), async *events() {}, respond: vi.fn(async () => ({ accepted: true })) }
  const bridge = new BridgeServer({
    token: TOKEN,
    api,
    toolTimeoutMs: 1_000,
    caps: CAPS,
    injectBrowserSnapshot: vi.fn(),
    purgeSession: vi.fn(async () => {}),
    setModelMode: vi.fn(),
    ...overrides,
  })
  const server = createServer()
  server.on('upgrade', (req, socket, head) => { bridge.handleUpgrade(req, socket, head) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const h = { bridge, server, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ext/bridge` }
  harnesses.push(h)
  return h
}

function connect(url: string): Promise<{ ws: WebSocket; frames: BridgeFrame[]; done: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const frames: BridgeFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as BridgeFrame) })
    ws.on('error', reject)
    ws.on('open', () => resolve({ ws, frames, done: new Promise<void>((r) => { ws.on('close', () => r()) }) }))
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => { setTimeout(r, 10) })
  }
}

async function authed(url: string) {
  const c = await connect(url)
  c.ws.send(JSON.stringify({ t: 'hello', token: TOKEN, caps: CAPS }))
  await waitFor(() => c.frames.some((f) => f.t === 'hello.ok'))
  const rpc = async (id: string, method: string, payload: unknown) => {
    c.ws.send(JSON.stringify({ t: 'rpc', id, method, payload }))
    await waitFor(() => c.frames.some((f) => f.t === 'rpc.result' && (f as { id?: string }).id === id))
    return c.frames.find((f) => f.t === 'rpc.result' && (f as { id?: string }).id === id)
  }
  return { ...c, rpc }
}

afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    await h.bridge.close()
    await new Promise<void>((r) => { h.server.close(() => r()) })
  }
})

describe('omnimux.tweetWriter protocol & bridge', () => {
  it('parseTweetWriterRequest enforces allowlist, bounds, and URL scraping prohibition', () => {
    expect(parseTweetWriterRequest(VALID_REQ)).toEqual(VALID_REQ)
    expect(parseTweetWriterRequest({ ...VALID_REQ, spark: '   ' })).toEqual({
      mode: 'reply',
      sourceText: VALID_REQ.sourceText,
      lang: 'en',
      candidateCount: 3,
      enableRank: false,
      idempotencyKey: VALID_REQ.idempotencyKey,
    })
    for (const key of ['url', 'urls', 'tweet_url', 'post_url', 'source_url', 'quote_url']) {
      expect(parseTweetWriterRequest({ ...VALID_REQ, [key]: 'https://x.com/a/status/1' })).toBeUndefined()
    }
    expect(parseTweetWriterRequest({ ...VALID_REQ, extra: true })).toBeUndefined()
    expect(parseTweetWriterRequest({ ...VALID_REQ, sourceText: 'x'.repeat(4001) })).toBeUndefined()
    expect(parseTweetWriterRequest({ ...VALID_REQ, spark: 's'.repeat(501) })).toBeUndefined()
    expect(parseTweetWriterRequest({ ...VALID_REQ, candidateCount: 7 })).toBeUndefined()
  })

  it('parseTweetWriterOutcome validates tagged outcomes strictly', () => {
    const ok: TweetWriterOutcome = {
      status: 'ok',
      taskId: 'xtw_1',
      mode: 'reply',
      lang: 'zh',
      winner: '第一段\n\n第二段',
      candidateCount: 3,
      topScore: 91.5,
    }
    expect(parseTweetWriterOutcome(ok)).toEqual(ok)
    expect(parseTweetWriterOutcome({ status: 'ok', taskId: '', mode: 'reply', lang: 'zh', winner: 'a', candidateCount: 1 })).toBeNull()
    expect(parseTweetWriterOutcome({ status: 'needs-auth', code: 'needs-omnimux', message: '请先登录' })).toEqual({
      status: 'needs-auth',
      code: 'needs-omnimux',
      message: '请先登录',
    })
    expect(parseTweetWriterOutcome({ status: 'unknown' })).toBeNull()
  })

  it('advertises tweetWriter in hello.ok caps and forwards valid requests', async () => {
    const tweetWriter = vi.fn(async (req) => ({
      status: 'ok' as const,
      taskId: 'xtw_ok',
      mode: req.mode,
      lang: req.lang,
      winner: 'Concrete verification beats 12 agents.',
      candidateCount: 3,
    }))
    const h = await startBridge({ tweetWriter })
    const c = await authed(h.url)
    const helloOk = c.frames.find((f) => f.t === 'hello.ok') as Extract<BridgeFrame, { t: 'hello.ok' }>
    expect(helloOk.caps.tweetWriter).toBe(true)

    const res = await c.rpc('tw1', BRIDGE_TWEET_WRITER_METHOD, VALID_REQ)
    expect(res).toMatchObject({
      ok: true,
      result: {
        status: 'ok',
        taskId: 'xtw_ok',
        winner: 'Concrete verification beats 12 agents.',
      },
    })
    expect(tweetWriter).toHaveBeenCalledTimes(1)
    c.ws.close()
  })

  it('rejects malformed or URL-carrying payloads before calling seam, and blocks unauthenticated sockets', async () => {
    const tweetWriter = vi.fn(async () => ({ status: 'cancelled' as const }))
    const h = await startBridge({ tweetWriter })

    const unauth = await connect(h.url)
    unauth.ws.send(JSON.stringify({ t: 'rpc', id: 'u1', method: BRIDGE_TWEET_WRITER_METHOD, payload: VALID_REQ }))
    await unauth.done
    expect(tweetWriter).not.toHaveBeenCalled()

    const c = await authed(h.url)
    const bad = await c.rpc('bad1', BRIDGE_TWEET_WRITER_METHOD, { ...VALID_REQ, tweet_url: 'https://x.com/a/status/1' })
    expect(bad).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    expect(tweetWriter).not.toHaveBeenCalled()
    c.ws.close()
  })

  it('returns unavailable when seam is absent and aborts signal on socket disconnect', async () => {
    const hNoSeam = await startBridge()
    const c1 = await authed(hNoSeam.url)
    const missing = await c1.rpc('miss1', BRIDGE_TWEET_WRITER_METHOD, VALID_REQ)
    expect(missing).toMatchObject({ ok: true, result: { status: 'unavailable' } })
    c1.ws.close()

    let observedAbort = false
    const hAbort = await startBridge({
      tweetWriter: async (_req, { signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          observedAbort = true
          resolve({ status: 'cancelled' })
        }, { once: true })
      }),
    })
    const c2 = await authed(hAbort.url)
    c2.ws.send(JSON.stringify({ t: 'rpc', id: 'ab1', method: BRIDGE_TWEET_WRITER_METHOD, payload: VALID_REQ }))
    await new Promise((r) => { setTimeout(r, 30) })
    c2.ws.close()
    await waitFor(() => observedAbort)
    expect(observedAbort).toBe(true)
  })

  it('invokeBridgeTweetWriter resolves ctx.get(tweetWriter) dynamically and maps Hub error codes', async () => {
    const missing = await invokeBridgeTweetWriter({ get: () => undefined }, VALID_REQ, new AbortController().signal)
    expect(missing.status).toBe('unavailable')

    const makeErr = (code: string, message: string) => Object.assign(new Error(message), { code })
    const mappedAuth = await invokeBridgeTweetWriter(
      { get: () => ({ generate: async () => { throw makeErr('official-credential-required', '请启用调用密钥') } }) },
      VALID_REQ,
      new AbortController().signal,
    )
    expect(mappedAuth).toEqual({ status: 'needs-auth', code: 'official-credential-required', message: '请启用调用密钥' })

    const mappedQuota = await invokeBridgeTweetWriter(
      { get: () => ({ generate: async () => { throw makeErr('quota-exceeded', '额度不足') } }) },
      VALID_REQ,
      new AbortController().signal,
    )
    expect(mappedQuota).toEqual({ status: 'quota-exceeded', message: '额度不足' })

    const mappedSim = await invokeBridgeTweetWriter(
      { get: () => ({ generate: async () => { throw makeErr('tweet-writer-similarity-rejected', '相似度过高') } }) },
      VALID_REQ,
      new AbortController().signal,
    )
    expect(mappedSim).toEqual({ status: 'similarity-rejected', message: '相似度过高' })

    const mappedTimeout = await invokeBridgeTweetWriter(
      { get: () => ({ generate: async () => { throw makeErr('tweet-writer-timeout', '超时') } }) },
      VALID_REQ,
      new AbortController().signal,
    )
    expect(mappedTimeout).toEqual({ status: 'timeout', message: '超时' })
  })
})
