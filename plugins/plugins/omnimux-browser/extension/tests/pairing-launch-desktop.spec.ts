// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPairingController } from '../src/background/pairing.ts'

describe('pairing cold-start launchDesktopUrl fallback', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each([
    [45120, 'omnimux-dev://open'],
    [44120, 'omnimux://open'],
  ] as const)('returns isolated launchDesktopUrl for port %d when local host is unreachable', async (port, expectedUrl) => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    vi.stubGlobal('chrome', {
      tabs: { query: vi.fn(async () => []), create: vi.fn(async () => ({ id: 1 })) },
      storage: { session: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) } },
    })

    const controller = createPairingController({
      currentHostPort: () => port,
      persistSettings: async () => {},
      resetEvictedBridge: () => {},
      startBridge: async () => {},
      removeTab: async () => {},
      broadcastStatus: () => {},
    })

    const result = await controller.startPairing()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.launchDesktopUrl).toBe(expectedUrl)
      expect(result.message).toContain(String(port))
    }
  })
})
