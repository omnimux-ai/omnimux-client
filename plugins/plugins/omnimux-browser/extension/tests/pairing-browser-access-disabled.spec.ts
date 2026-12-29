// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPairingController } from '../src/background/pairing.ts'

describe('pairing error guidance when desktop browser access is disabled', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('surfaces an actionable desktop setting message on 403 Browser access is disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Browser access is disabled', { status: 403 })))
    vi.stubGlobal('chrome', {
      tabs: {
        query: vi.fn(async () => []),
        create: vi.fn(async () => ({ id: 1 })),
      },
      storage: {
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
          remove: vi.fn(async () => {}),
        },
      },
    })

    const controller = createPairingController({
      currentHostPort: () => 45120,
      persistSettings: async () => {},
      resetEvictedBridge: () => {},
      startBridge: async () => {},
      removeTab: async () => {},
      broadcastStatus: () => {},
    })

    const result = await controller.startPairing()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toMatch(/Browser access is disabled|浏览器访问/u)
      expect(result.message).toMatch(/Settings > Remote Access|设置 > 远程访问/u)
    }
  })
})
