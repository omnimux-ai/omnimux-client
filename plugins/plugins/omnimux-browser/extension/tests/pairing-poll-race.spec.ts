// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPairingController } from '../src/background/pairing.ts'

describe('pairing poll race and session persistence', () => {
  let sessionStore: Record<string, unknown>

  beforeEach(() => {
    vi.useFakeTimers()
    sessionStore = {}
    vi.stubGlobal('chrome', {
      tabs: {
        query: vi.fn(async () => [{ id: 11 }]),
        create: vi.fn(async () => ({ id: 22 })),
        update: vi.fn(async () => ({})),
      },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(sessionStore, items) }),
          remove: vi.fn(async (key: string) => { delete sessionStore[key] }),
        },
      },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('stops polling before slow persistSettings resolves so consumed token never broadcasts expired', async () => {
    let statusPolls = 0
    let tokenConsumed = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/ext/pair/request')) {
        return new Response(
          JSON.stringify({ requestId: 'req-race', approveUrl: 'http://127.0.0.1:45120/approve', code: '1234' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.includes('/ext/pair/status?request=req-race')) {
        statusPolls += 1
        if (!tokenConsumed) {
          tokenConsumed = true
          return new Response(
            JSON.stringify({ state: 'approved', token: 'tok-once' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({ state: 'expired' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    }))

    const outcomes: Array<{ boundSettings?: { bridgeUrl: string; token: string }; pairingOutcome?: { state: 'cancelled' | 'expired' } }> = []
    const controller = createPairingController({
      currentHostPort: () => 45120,
      persistSettings: () => new Promise<void>((resolve) => {
        setTimeout(resolve, 2_500)
      }),
      resetEvictedBridge: vi.fn(),
      startBridge: vi.fn(async () => {}),
      removeTab: vi.fn(async () => {}),
      broadcastStatus: (boundSettings, pairingOutcome) => {
        outcomes.push({ boundSettings, pairingOutcome })
      },
    })

    const start = await controller.startPairing()
    expect(start.ok).toBe(true)
    expect(sessionStore.omnimux_pairing_attempt).toMatchObject({
      requestId: 'req-race',
      port: 45120,
      tabId: 22,
      originTabId: 11,
    })

    // First poll hits approved and consumes the token; persistSettings takes 2.5s (> 1s poll interval).
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(1_500)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(statusPolls).toBe(1)
    expect(outcomes.some((entry) => entry.pairingOutcome?.state === 'expired')).toBe(false)
    expect(outcomes).toEqual([
      {
        boundSettings: { bridgeUrl: 'ws://127.0.0.1:45120/ext/bridge', token: 'tok-once' },
        pairingOutcome: undefined,
      },
    ])
    expect(sessionStore.omnimux_pairing_attempt).toBeUndefined()
  })

  it('resumes an unexpired pairing attempt from chrome.storage.session on worker boot', async () => {
    sessionStore.omnimux_pairing_attempt = {
      requestId: 'req-resume',
      port: 45120,
      tabId: 33,
      originTabId: 44,
      deadline: Date.now() + 60_000,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/ext/pair/status?request=req-resume')) {
        return new Response(
          JSON.stringify({ state: 'approved', token: 'tok-resumed' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    }))

    const broadcastStatus = vi.fn()
    const removeTab = vi.fn(async () => {})
    const controller = createPairingController({
      currentHostPort: () => 45120,
      persistSettings: vi.fn(async () => {}),
      resetEvictedBridge: vi.fn(),
      startBridge: vi.fn(async () => {}),
      removeTab,
      broadcastStatus,
    })

    // Allow boot resume storage read to attach timer, then advance past 1s poll.
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(1_050)

    expect(broadcastStatus).toHaveBeenCalledWith({
      bridgeUrl: 'ws://127.0.0.1:45120/ext/bridge',
      token: 'tok-resumed',
    })
    expect(removeTab).toHaveBeenCalledWith(33)
    expect(sessionStore.omnimux_pairing_attempt).toBeUndefined()
    controller.stopPairing()
  })

  it('discards an expired pairing attempt from chrome.storage.session without polling', async () => {
    sessionStore.omnimux_pairing_attempt = {
      requestId: 'req-old',
      port: 45120,
      tabId: 55,
      originTabId: 66,
      deadline: Date.now() - 1_000,
    }
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    createPairingController({
      currentHostPort: () => 45120,
      persistSettings: vi.fn(async () => {}),
      resetEvictedBridge: vi.fn(),
      startBridge: vi.fn(async () => {}),
      removeTab: vi.fn(async () => {}),
      broadcastStatus: vi.fn(),
    })

    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(sessionStore.omnimux_pairing_attempt).toBeUndefined()
  })
})
