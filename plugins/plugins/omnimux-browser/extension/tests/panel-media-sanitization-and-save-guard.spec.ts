// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeState } from '../src/background/bridge.ts'
import { createHostSaveClient } from '../src/background/host-save-client.ts'
import type { PanelApi } from '../src/panel/api.ts'
import { MediaSnifferBar, type SniffedMediaItem } from '../src/panel/components/MediaSnifferBar.tsx'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/panel/api.ts')>(),
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'

describe('MediaSnifferBar confirmation and save-disabled behavior', () => {
  let container: HTMLDivElement
  let root: Root

  const imgItem: SniffedMediaItem = {
    id: 'img-1',
    type: 'image',
    src: 'https://cdn.example.com/photo.png',
    previewSrc: 'https://cdn.example.com/photo.png',
    alt: 'Photo',
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    document.body.innerHTML = '<div id="root"></div>'
    container = document.querySelector('#root') as HTMLDivElement
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    document.body.innerHTML = ''
  })

  it('does not optimistically light image chips when attachment fails and disables save button while saving', async () => {
    const onAttachMedia = vi.fn()
    await act(async () => {
      root.render(createElement(MediaSnifferBar, {
        items: [imgItem],
        attachedIds: new Set<string>(),
        pendingIds: new Set<string>(),
        saveDisabled: true,
        onAttachMedia,
      }))
    })

    const chip = container.querySelector('.media-item-chip') as HTMLDivElement
    await act(async () => {
      chip.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onAttachMedia).toHaveBeenCalledWith(imgItem)
    expect(chip.classList.contains('active')).toBe(false)

    const saveBtn = container.querySelector('.float-preview-save-btn') as HTMLButtonElement
    expect(saveBtn).not.toBeNull()
    expect(saveBtn.disabled).toBe(true)

    await act(async () => {
      root.render(createElement(MediaSnifferBar, {
        items: [imgItem],
        attachedIds: new Set<string>(),
        pendingIds: new Set<string>([imgItem.id]),
        saveDisabled: false,
      }))
    })
    expect(chip.classList.contains('active')).toBe(false)
    expect(chip.getAttribute('aria-busy')).toBe('true')
  })
})

describe('saveMediaToHostInspiration URL protocol restriction', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('rejects blob:/data:-only media and strips blob:/data: previewSrc while keeping https URLs', async () => {
    const bodies: Array<{ cover_url: string; media_urls: string[] }> = []
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({})) } },
    })
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)) as { cover_url: string; media_urls: string[] })
      return new Response('{}', { status: 201 })
    }))

    const client = createHostSaveClient({
      getSettings: () => ({ bridgeUrl: '', token: '' }),
      getDiscoveredBridgeUrl: () => '',
      getDiscoveredHostBase: () => '',
      setDiscoveredHostBase: () => {},
    })

    const rejectedBlob = await client.saveMediaToHostInspiration({
      id: 'b1',
      type: 'image',
      src: 'blob:https://example.com/123',
      previewSrc: 'data:image/png;base64,AA==',
      pageUrl: 'https://example.com/post',
      pageTitle: 'Blob',
    })
    expect(rejectedBlob).toBe(false)
    expect(bodies).toHaveLength(0)

    const okHttps = await client.saveMediaToHostInspiration({
      id: 'h1',
      type: 'video',
      src: 'https://cdn.example.com/clip.mp4',
      previewSrc: 'blob:https://example.com/thumb',
      pageUrl: 'https://example.com/post',
      pageTitle: 'Clip',
    })
    expect(okHttps).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0].cover_url).toBe('https://cdn.example.com/clip.mp4')
    expect(bodies[0].media_urls).toEqual(['https://cdn.example.com/clip.mp4'])
  })
})

describe('side-panel PAGE_CONTEXT_UPDATE sanitization and activeMediaItems clearing', () => {
  let root: Root
  let onStatus: ((state: BridgeState, caps: null) => void) | undefined
  let onResumeHint: ((sessionId: string | null) => void) | undefined
  let runtimeListeners: Array<(msg: unknown) => void>
  let promptCalls: Array<{ content?: Array<{ type?: string; text?: string }> }>
  let nextSessionIdx = 0

  beforeEach(() => {
    window.history.replaceState(null, '', 'http://localhost:3000/panel.html')
    Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true })
    Object.defineProperty(window.navigator, 'languages', { value: ['zh-CN'], configurable: true })
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    runtimeListeners = []
    promptCalls = []
    nextSessionIdx = 0

    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({ dshSettings: { autoResumeSession: false } })) } },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
      tabs: {
        query: vi.fn(async () => []),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      runtime: {
        onMessage: {
          addListener: vi.fn((fn: (msg: unknown) => void) => { runtimeListeners.push(fn) }),
          removeListener: vi.fn((fn: (msg: unknown) => void) => {
            runtimeListeners = runtimeListeners.filter((entry) => entry !== fn)
          }),
        },
        sendMessage: vi.fn((_msg: unknown, cb?: (res: unknown) => void) => cb?.({ ok: false, kind: 'inspiration' })),
      },
    })

    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(method: string, payload?: unknown): Promise<T> => {
        if (method === 'session.create') {
          nextSessionIdx += 1
          return { sessionId: `session-${nextSessionIdx}` } as T
        }
        if (method === 'session.history') {
          return { events: [], projections: { asOfSeq: -1, values: {} } } as T
        }
        if (method === 'session.prompt') {
          promptCalls.push(payload as { content?: Array<{ type?: string; text?: string }> })
          return {} as T
        }
        throw new Error(`unexpected RPC: ${method}`)
      },
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn((callback) => { onStatus = callback; return unsubscribe }),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onMediaAttach: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn((callback) => { onResumeHint = callback; return unsubscribe }),
      onTaskLocate: vi.fn(() => unsubscribe),
      respondToApproval: vi.fn(async () => {}),
      resolveTabAffinity: vi.fn(async () => {}),
      rebindTabAffinity: vi.fn(async () => {}),
      clearSelection: vi.fn(async () => {}),
      registerWindow: vi.fn(async () => {}),
      setActiveSession: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      requestStatus: vi.fn(async () => {}),
    }
    root = createRoot(document.querySelector('#root')!)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function bootConnectedPanel(): Promise<void> {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('connected', null)
      onResumeHint?.(null)
    })
    await vi.waitFor(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>('.composer textarea')
      expect(textarea).not.toBeNull()
      expect(textarea!.disabled).toBe(false)
      expect(runtimeListeners.length).toBeGreaterThan(0)
    })
  }

  async function sendText(text: string): Promise<void> {
    const textarea = document.querySelector<HTMLTextAreaElement>('.composer textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(textarea, text)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const btn = document.querySelector<HTMLButtonElement>('.clean-send-btn')!
    await vi.waitFor(() => { expect(btn.disabled).toBe(false) })
    const before = promptCalls.length
    await act(async () => { btn.click() })
    await vi.waitFor(() => { expect(promptCalls.length).toBeGreaterThan(before) })
  }

  function lastPromptText(): string {
    const parts = promptCalls.at(-1)?.content ?? []
    return parts.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n')
  }

  it('drops blob: and javascript: media/url from side-panel PAGE_CONTEXT_UPDATE and clears activeMediaItems after send and new session', async () => {
    await bootConnectedPanel()

    await act(async () => {
      const msg = {
        action: 'PAGE_CONTEXT_UPDATE',
        payload: {
          url: 'javascript:alert(1)',
          title: 'Untrusted Page',
          platform: 'generic',
          pageType: 'unknown',
          heroImage: 'blob:https://example.com/hero',
          media: [
            { id: 'bad-js', type: 'image', src: 'javascript:alert(1)', previewSrc: 'javascript:alert(1)' },
            { id: 'bad-blob', type: 'video', src: 'blob:https://example.com/v', previewSrc: 'https://cdn.example.com/ok.jpg' },
            { id: 'good-video', type: 'video', src: 'https://cdn.example.com/safe.mp4', previewSrc: 'https://cdn.example.com/safe.jpg' },
          ],
        },
      }
      for (const listener of runtimeListeners) listener(msg)
    })

    const chips = [...document.querySelectorAll<HTMLDivElement>('.media-item-chip')]
    expect(chips).toHaveLength(1)
    expect(chips[0].querySelector('img')?.getAttribute('src')).toBe('https://cdn.example.com/safe.jpg')

    // Light the safe video chip and send once -> carries video URL, then clears for next send.
    await act(async () => {
      chips[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await sendText('first prompt')
    expect(lastPromptText()).toContain('https://cdn.example.com/safe.mp4')

    await sendText('second prompt')
    expect(lastPromptText()).not.toContain('https://cdn.example.com/safe.mp4')

    // Deliver a second safe video chip, light it, start a new session -> activeMediaItems must clear.
    await act(async () => {
      const msg = {
        action: 'PAGE_CONTEXT_UPDATE',
        payload: {
          url: 'https://cdn.example.com/page-2',
          title: 'Second Page',
          platform: 'generic',
          pageType: 'unknown',
          media: [
            { id: 'good-video-2', type: 'video', src: 'https://cdn.example.com/safe-2.mp4', previewSrc: 'https://cdn.example.com/safe-2.jpg' },
          ],
        },
      }
      for (const listener of runtimeListeners) listener(msg)
    })
    await act(async () => {
      const chipNow = document.querySelector<HTMLDivElement>('.media-item-chip')!
      chipNow.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const newSessionBtn = document.querySelector<HTMLButtonElement>('.new-session-trigger')
    expect(newSessionBtn).not.toBeNull()
    await act(async () => { newSessionBtn!.click() })
    await vi.waitFor(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>('.composer textarea')
      expect(textarea?.disabled).toBe(false)
    })
    await sendText('after new session')
    expect(lastPromptText()).not.toContain('https://cdn.example.com/safe-2.mp4')
  })
})
