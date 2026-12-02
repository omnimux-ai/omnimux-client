// @vitest-environment jsdom
// @ts-nocheck
//
// 验证 background 侧 RPC 超时（默认 30s vs 推文专用 95s）与
// `DSH_TWITTER_COPILOT_TWEET_WRITER` 能力握手门控契约。
//
// 断言使用 node:assert/strict，且不使用 TS 专有语法（满足 acorn 写入静态检查）。
import { afterEach, describe, it, vi } from 'vitest'
import assert from 'node:assert/strict'

const bgHarness = vi.hoisted(() => {
  function channel() {
    const listeners = []
    return {
      addListener: (listener) => {
        listeners.push(listener)
      },
      removeListener: (listener) => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      },
      emit: (first, second, third) => {
        for (const listener of listeners) listener(first, second, third)
      },
    }
  }

  const settings = {
    bridgeUrl: 'wss://bridge.example/ext/bridge',
    token: 'pairing-token',
    sharePageContent: 'auto',
    unrestrictedBrowserAccess: false,
    trustedActionOrigins: [],
    approvalNotifications: true,
    autoResumeSession: true,
    textModel: '',
    textProvider: '',
    textEffort: '',
  }

  const port = {
    name: 'dsh-panel',
    postMessage: () => {},
    onMessage: channel(),
    onDisconnect: channel(),
  }

  const runtime = { onMessage: channel(), onConnect: channel(), onInstalled: channel() }

  globalThis.chrome = {
    i18n: { getUILanguage: () => 'zh-CN' },
    alarms: { create: () => {}, clear: async () => true, onAlarm: channel() },
    notifications: { create: async () => '', clear: async () => true, onClicked: channel() },
    runtime: {
      id: 'test-extension',
      getURL: (path) => 'chrome-extension://test/' + path,
      onMessage: runtime.onMessage,
      onConnect: runtime.onConnect,
      onInstalled: runtime.onInstalled,
    },
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    storage: {
      local: {
        get: async (key) => (key === 'dshSettings' ? { dshSettings: settings } : {}),
        set: async () => {},
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    tabs: {
      get: async (tabId) => ({ id: tabId, windowId: 1, title: 'Tab', url: 'https://x.com/home' }),
      query: async () => [],
      sendMessage: async () => undefined,
      onActivated: channel(),
      onUpdated: channel(),
      onReplaced: channel(),
      onRemoved: channel(),
    },
    scripting: { executeScript: async () => [] },
    webNavigation: { getAllFrames: async () => [], onCommitted: channel() },
    windows: { WINDOW_ID_NONE: -1, onFocusChanged: channel(), onRemoved: channel() },
  }

  return { port, runtime }
})

import { createRpc } from '../src/background/rpc.ts'
import '../src/background/index.ts'

class FakeWebSocket extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances = []

  constructor(url) {
    super()
    this.url = url
    this.readyState = 0
    this.sent = []
    FakeWebSocket.instances.push(this)
  }

  send(value) {
    this.sent.push(JSON.parse(value))
  }

  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  receive(frame) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }

  close() {
    this.readyState = 3
    this.dispatchEvent(new CloseEvent('close', { code: 1000, reason: '' }))
  }
}

function sendRuntimeMessage(message) {
  const sender = { id: 'test-extension', tab: { id: 9, windowId: 1 }, frameId: 0 }
  return new Promise((resolve) => {
    bgHarness.runtime.onMessage.emit(message, sender, resolve)
  })
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0)
    })
  }
}

describe('tweet-writer background RPC timeout & caps negotiation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('createRpc keeps 30s default timeout and honors 95s custom timeout for slow orchestrations', async () => {
    vi.useFakeTimers()

    const sent = []
    const bridgeStub = {
      connected: true,
      sinks: {},
      send: (frame) => {
        sent.push(frame)
        return true
      },
    }
    const rpc = createRpc(bridgeStub)

    // 1. Default timeout still fires at 30,000ms
    const defaultPromise = rpc.request('custom.default', { ok: true })
    const defaultRejection = defaultPromise.catch((err) => err)
    await vi.advanceTimersByTimeAsync(29_900)
    assert.equal(sent.length, 1)
    await vi.advanceTimersByTimeAsync(200)
    const defaultErr = await defaultRejection
    assert.equal(defaultErr instanceof Error, true)
    assert.equal(defaultErr.message, 'gateway rpc custom.default timed out after 30000ms')

    // 2. Custom 95,000ms timeout stays pending at 60,000ms and settles cleanly on server result
    const slowPromise = rpc.request('omnimux.tweetWriter', { mode: 'reply' }, { timeoutMs: 95_000 })
    const slowFrame = sent.at(-1)
    await vi.advanceTimersByTimeAsync(60_000)
    bridgeStub.sinks.onFrame({ t: 'rpc.result', id: slowFrame.id, ok: true, result: { status: 'ok', winner: 'settled' } })
    const settled = await slowPromise
    assert.deepEqual(settled, { status: 'ok', winner: 'settled' })

    // 3. Custom 95,000ms timeout rejects after 95,000ms when still unsettled
    const hangPromise = rpc.request('omnimux.tweetWriter', { mode: 'remake' }, { timeoutMs: 95_000 })
    const hangRejection = hangPromise.catch((err) => err)
    await vi.advanceTimersByTimeAsync(95_100)
    const hangErr = await hangRejection
    assert.equal(hangErr instanceof Error, true)
    assert.equal(hangErr.message, 'gateway rpc omnimux.tweetWriter timed out after 95000ms')
  })

  it('DSH_TWITTER_COPILOT_TWEET_WRITER enforces caps.tweetWriter and forwards valid requests when supported', async () => {
    globalThis.WebSocket = FakeWebSocket
    const validRequest = {
      mode: 'reply',
      sourceText: 'Why verification checks prevent multi-agent regressions.',
      lang: 'zh',
      candidateCount: 3,
      enableRank: true,
      idempotencyKey: 'tw_bg_1',
    }

    // Connect panel so bridge starts a WebSocket socket and emits hello first
    const baseInstances = FakeWebSocket.instances.length
    bgHarness.runtime.onConnect.emit(bgHarness.port)
    await vi.waitFor(() => {
      assert.equal(FakeWebSocket.instances.length > baseInstances, true)
    })
    let ws = FakeWebSocket.instances.at(baseInstances)

    // Case A: Desktop negotiates caps WITHOUT tweetWriter -> fail loudly without dispatching RPC
    ws.open()
    await vi.waitFor(() => {
      assert.equal(ws.sent.length > 0, true)
    })
    ws.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60 },
    })
    await flushMicrotasks()

    const rpcBeforeMissing = ws.sent.filter((f) => f.t === 'rpc' && f.method === 'omnimux.tweetWriter').length
    const missingOutcome = await sendRuntimeMessage({
      type: 'DSH_TWITTER_COPILOT_TWEET_WRITER',
      payload: validRequest,
    })
    const rpcAfterMissing = ws.sent.filter((f) => f.t === 'rpc' && f.method === 'omnimux.tweetWriter').length
    assert.equal(rpcAfterMissing, rpcBeforeMissing, 'must NOT send RPC when caps.tweetWriter is absent')
    assert.deepEqual(missingOutcome, {
      ok: true,
      outcome: {
        status: 'unavailable',
        message: '当前桌面端版本不支持推文专用接口，请升级桌面应用后重试。',
      },
    })

    // Case B: Reconnect with caps.tweetWriter: true -> dispatches omnimux.tweetWriter RPC & returns validated outcome
    const beforeReconnect = FakeWebSocket.instances.length
    ws.close()
    await vi.waitFor(() => {
      assert.equal(FakeWebSocket.instances.length > beforeReconnect, true)
    }, { timeout: 5_000 })
    ws = FakeWebSocket.instances.at(-1)
    ws.open()
    await vi.waitFor(() => {
      assert.equal(ws.sent.length > 0, true)
    })
    ws.receive({
      t: 'hello.ok',
      caps: { textOnly: true, snapshotMaxChars: 32_000, maxInteractiveItems: 60, tweetWriter: true },
    })
    await flushMicrotasks()

    const supportedPromise = sendRuntimeMessage({
      type: 'DSH_TWITTER_COPILOT_TWEET_WRITER',
      payload: validRequest,
    })
    await vi.waitFor(() => {
      assert.equal(ws.sent.some((f) => f.t === 'rpc' && f.method === 'omnimux.tweetWriter'), true)
    })

    const dispatched = ws.sent.find((f) => f.t === 'rpc' && f.method === 'omnimux.tweetWriter')
    assert.equal(Boolean(dispatched), true)
    assert.deepEqual(dispatched.payload, validRequest)

    ws.receive({
      t: 'rpc.result',
      id: dispatched.id,
      ok: true,
      result: {
        status: 'ok',
        taskId: 'xtw_bg_ok',
        mode: 'reply',
        lang: 'zh',
        winner: '先做端到端回归，再按真正瓶颈拆模块。',
        candidateCount: 3,
      },
    })

    const supportedOutcome = await supportedPromise
    assert.deepEqual(supportedOutcome, {
      ok: true,
      outcome: {
        status: 'ok',
        taskId: 'xtw_bg_ok',
        mode: 'reply',
        lang: 'zh',
        winner: '先做端到端回归，再按真正瓶颈拆模块。',
        candidateCount: 3,
      },
    })
  })
})
