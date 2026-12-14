// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  SETTINGS_DEFAULTS,
  canonicalLoopbackUrl,
  isLocalBridgeAddress,
  normalizeSettings,
} from '../src/background/bridge-discovery.ts'
import {
  createHostSaveClient,
  readHoveredMedia,
  readTiktokShortcut,
} from '../src/background/host-save-client.ts'
import {
  approvalNotificationId,
  clipText,
  createNotificationController,
  eventMessageText,
  taskNotificationId,
} from '../src/background/notifications.ts'
import { createPairingController } from '../src/background/pairing.ts'
import {
  TextGenerationPinError,
  createTextGenerationController,
  unwrapHostValue,
} from '../src/background/text-generation.ts'

describe('background bridge-discovery module', () => {
  it('identifies and canonicalizes loopback bridge addresses', () => {
    expect(SETTINGS_DEFAULTS.unrestrictedBrowserAccess).toBe(false)
    expect(isLocalBridgeAddress('ws://127.0.0.1:45120/ext/bridge')).toBe(true)
    expect(isLocalBridgeAddress('ws://localhost:45120/ext/bridge')).toBe(true)
    expect(isLocalBridgeAddress('ws://[::1]:45120/ext/bridge')).toBe(true)
    expect(isLocalBridgeAddress('wss://example.com/ext/bridge')).toBe(false)

    expect(canonicalLoopbackUrl('ws://localhost:45120/ext/bridge')).toBe('ws://127.0.0.1:45120/ext/bridge')
    expect(canonicalLoopbackUrl('wss://example.com/ext/bridge')).toBe('wss://example.com/ext/bridge')
  })

  it('normalizes trusted origins and text-generation settings safely', () => {
    const normalized = normalizeSettings({
      ...SETTINGS_DEFAULTS,
      sharePageContent: 'ask',
      unrestrictedBrowserAccess: false,
      trustedActionOrigins: ['https://Example.COM/path', 'https://example.com/other', 'not-a-url'],
      textModel: 'gpt-5',
      textProvider: 123 as unknown as string,
      textEffort: null as unknown as string,
    })
    expect(normalized.sharePageContent).toBe('ask')
    expect(normalized.trustedActionOrigins).toEqual(['https://example.com'])
    expect(normalized.textModel).toBe('gpt-5')
    expect(normalized.textProvider).toBe('')
    expect(normalized.textEffort).toBe('')
  })
})

describe('background notifications module', () => {
  it('formats IDs, user message text, and clipped notification copy', () => {
    expect(taskNotificationId('s-1', 3)).toBe('dsh-browser-task:s-1:3')
    expect(approvalNotificationId('a-9')).toBe('dsh-browser-approval:a-9')
    expect(clipText('  hello   world  ', 8)).toBe('hello w…')
    expect(eventMessageText({
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Summarize page' }] } },
    })).toBe('Summarize page')
    expect(eventMessageText({
      data: { message: { source: { kind: 'assistant' }, content: [{ type: 'text', text: 'Ignored' }] } },
    })).toBe('')
  })

  it('queues and delivers pending task locate messages when clicked offline', async () => {
    const created: Array<{ id: string }> = []
    const cleared: string[] = []
    const posted: unknown[] = []
    const opened: Array<number | undefined> = []

    vi.stubGlobal('chrome', {
      runtime: { getURL: (path: string) => `chrome-extension://id/${path}` },
      notifications: {
        create: (id: string) => { created.push({ id }); return Promise.resolve(id) },
        clear: (id: string) => { cleared.push(id); return Promise.resolve(true) },
      },
      windows: { getLastFocused: () => Promise.resolve({ id: 77 }) },
    })

    try {
      const panelPorts = new Set<chrome.runtime.Port>()
      const controller = createNotificationController({
        panelPorts,
        getSettings: () => ({ approvalNotifications: true }),
        getApprovalWindowId: () => undefined,
        openAssistantPanel: (winId) => { opened.push(winId) },
      })

      controller.observeSessionEvent({
        t: 'event',
        frame: {
          method: 'session/event',
          payload: { sessionId: 's-42', event: { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Check tabs' }] } } },
        },
      } as never)
      controller.observeSessionEvent({
        t: 'event',
        frame: { method: 'session/event', payload: { sessionId: 's-42', event: { type: 'turn/end', data: {} } } },
      } as never)

      expect(created.map((item) => item.id)).toEqual(['dsh-browser-task:s-42:0'])

      controller.deliverPendingTaskLocate({ postMessage: (msg: unknown) => posted.push(msg) } as unknown as chrome.runtime.Port)
      expect(posted).toEqual([{ type: 'task.locate', sessionId: 's-42', turn: 0 }])

      controller.handleNotificationClick('dsh-browser-task:s-42:0')
      await Promise.resolve()
      expect(cleared).toContain('dsh-browser-task:s-42:0')
      expect(opened).toEqual([77])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('background text-generation module', () => {
  it('unwraps host envelopes, rejects pinned errors explicitly, and ignores unrelated messages', async () => {
    expect(unwrapHostValue({ result: { ok: true, value: { id: 'ok' } } })).toEqual({ id: 'ok' })
    expect(() => unwrapHostValue({ result: { ok: false, error: { message: 'boom' } } })).toThrow('boom')
    const pinErr = new TextGenerationPinError('bad model')
    expect(pinErr.name).toBe('TextGenerationPinError')

    const controller = createTextGenerationController({
      getSettings: () => SETTINGS_DEFAULTS,
      ensureBridgeForGeneration: async () => {},
      waitForBridgeCaps: async () => null,
      gatewayRpc: async () => ({}),
      completeTextFallback: async () => ({ text: 'fallback' }),
    })
    expect(controller.handleCopilotMessage({ type: 'OTHER_MSG' }, () => {})).toBe(false)
    await expect(controller.resolveTextProvider('gpt-5', 'openai')).resolves.toBe('openai')
  })
})

describe('background host-save-client & pairing modules', () => {
  it('parses shortcuts, hover media, pending media staging, and unsettled image saves', async () => {
    expect(readTiktokShortcut({ payload: { url: 'https://www.tiktok.com/@a/video/1', kind: 'audio' } }))
      .toEqual({ url: 'https://www.tiktok.com/@a/video/1', kind: 'audio' })
    expect(readTiktokShortcut({ payload: { url: '', kind: 'audio' } })).toBeNull()
    expect(readHoveredMedia({ payload: { id: 'm1', src: 'https://img/a.jpg', type: 'image' } })?.id).toBe('m1')
    expect(readHoveredMedia({ payload: { id: 'm1', src: 'x', type: 'audio' } })).toBeNull()

    let hostBase = ''
    vi.stubGlobal('chrome', {
      storage: { local: { get: async () => ({ omnimux_target_port: '45125' }) } },
      tabs: { query: async () => [], create: async () => ({}) },
    })
    try {
      const saveClient = createHostSaveClient({
        getSettings: () => ({ bridgeUrl: '', token: '' }),
        getDiscoveredBridgeUrl: () => 'ws://127.0.0.1:45120/ext/bridge',
        getDiscoveredHostBase: () => hostBase,
        setDiscoveredHostBase: (base) => { hostBase = base },
      })
      expect(await saveClient.hostHttpBase()).toBe('http://127.0.0.1:45120')

      const ports = await saveClient.resolveHostCandidatePorts(46000)
      expect(ports.slice(0, 2)).toEqual([46000, 45125])
      expect(new Set(ports).size).toBe(ports.length)

      saveClient.stashPendingMedia(10, { id: 'img-1', src: 'https://cdn/1.png', type: 'image', pageUrl: 'https://x.com', pageTitle: 'X' } as never)
      expect(saveClient.takePendingMedia(10, 'other')).toBeNull()
      expect(saveClient.takePendingMedia(10, 'img-1')?.id).toBe('img-1')
      expect(saveClient.takePendingMedia(10)).toBeNull()

      const responses: unknown[] = []
      saveClient.registerImageAssetSave('req-1', (res) => responses.push(res))
      saveClient.failPendingImageAssetSaves()
      expect(responses).toEqual([{ ok: false, error: { code: 'save-unconfirmed' } }])

      const pairing = createPairingController({
        currentHostPort: () => 45120,
        persistSettings: async () => {},
        resetEvictedBridge: () => {},
        startBridge: async () => {},
        removeTab: async () => {},
        broadcastStatus: () => {},
      })
      pairing.stopPairing()
      expect(typeof pairing.startPairing).toBe('function')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
