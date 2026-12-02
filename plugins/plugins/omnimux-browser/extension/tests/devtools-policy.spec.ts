// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SNAPSHOT_MAX_CHARS } from 'omnimux-browser/src/protocol.ts'
import { approvalPromptForCall, DEVTOOLS_TOOL_NAMES, isDevToolsTool } from '../src/background/authorization.ts'
import { BridgeClient } from '../src/background/bridge.ts'
import type { TabFrame } from '../src/background/frames.ts'
import { actionCoveredByTrustedOrigins } from '../src/security/trusted-origins.ts'

describe('Chrome DevTools tool approval policy (PR 3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const frames: TabFrame[] = [
    { frameId: 0, parentFrameId: -1, documentId: 'doc-0', url: 'https://trusted.example.com/app' },
  ]

  it('requires session-only or per-call consent for every DevTools tool and never permits persistent trusted origins', () => {
    expect(DEVTOOLS_TOOL_NAMES.size).toBe(9)
    for (const name of DEVTOOLS_TOOL_NAMES) {
      expect(isDevToolsTool(name)).toBe(true)
      const promptEn = approvalPromptForCall({ id: 'dt-1', name, args: {} }, 'auto', frames, 'en')
      const promptZh = approvalPromptForCall({ id: 'dt-2', name, args: {} }, 'auto', frames, 'zh')

      expect(promptEn).toBeDefined()
      expect(promptEn!.kind).toBe('action')
      expect(promptEn!.canTrust).toBe(false)
      expect(promptEn!.canTrustSession).toBe(true)
      expect(promptEn!.summary).not.toContain('·')
      expect(promptZh!.summary).not.toContain('·')

      // Even if https://trusted.example.com or unrestricted wildcard is present, canTrust=false prevents origin allowlist bypass.
      expect(actionCoveredByTrustedOrigins(promptEn!, ['https://trusted.example.com'], ['https://*.example.com'])).toBe(false)
    }
  })

  it('defaults extra hello caps to devtools disabled and emits caps.update without reconnecting', async () => {
    const sent: string[] = []
    class FakeWebSocket {
      static OPEN = 1
      readyState = FakeWebSocket.OPEN
      private listeners = new Map<string, Array<(event?: unknown) => void>>()
      addEventListener(type: string, fn: (event?: unknown) => void) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
        if (type === 'open') queueMicrotask(() => fn())
      }
      send(raw: string) {
        sent.push(raw)
        const parsed = JSON.parse(raw) as { t?: string }
        if (parsed.t === 'hello') {
          const reply = JSON.stringify({
            t: 'hello.ok',
            caps: { textOnly: true, snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS, maxInteractiveItems: 60 },
          })
          queueMicrotask(() => {
            if (this.readyState !== FakeWebSocket.OPEN) return
            for (const fn of this.listeners.get('message') ?? []) fn({ data: reply })
          })
        }
      }
      close() {
        this.readyState = 3
        for (const fn of this.listeners.get('close') ?? []) fn({ code: 1000 })
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket)

    let resolveHelloOk!: () => void
    const helloOkReceived = new Promise<void>((resolve) => {
      resolveHelloOk = resolve
    })
    let devTools = false
    const client = new BridgeClient(
      {
        onStateChange: () => {},
        onFrame: () => {},
        onHelloOk: () => { resolveHelloOk() },
      },
      async () => true,
      () => true,
      () => ({ devTools }),
    )
    client.start('ws://127.0.0.1:45120/ext/bridge', 'token-abc')
    await helloOkReceived

    expect(sent.length).toBeGreaterThanOrEqual(1)
    const helloFrame = JSON.parse(sent[0]!) as { t: string; caps: { devTools?: boolean } }
    expect(helloFrame.t).toBe('hello')
    expect(helloFrame.caps.devTools).toBe(false)

    devTools = true
    const ok = client.sendCapsUpdate({
      textOnly: true,
      snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS,
      maxInteractiveItems: 60,
      devTools,
    })
    expect(ok).toBe(true)
    const updateFrame = JSON.parse(sent[sent.length - 1]!) as { t: string; caps: { devTools?: boolean } }
    expect(updateFrame.t).toBe('caps.update')
    expect(updateFrame.caps.devTools).toBe(true)
    client.stop()
  })
})
