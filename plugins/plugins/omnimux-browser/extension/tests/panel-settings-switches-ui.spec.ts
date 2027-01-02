// @vitest-environment jsdom
/**
 * The two settings switches as the user actually meets them: rendered in the
 * settings view, on by default, and persisting plus broadcasting the moment they
 * are flipped.
 *
 * The panel is the only writer of these switches, so this spec drives the real
 * component: what the page side can rely on is not that a handler exists but
 * that a click on the switch reaches `chrome.storage.local` and the active tab.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { BridgeState } from '../src/background/bridge.ts'
import type { PanelApi } from '../src/panel/api.ts'
import { FEATURE_FLAG, FEATURE_FLAG_MESSAGE } from '../src/feature-flags.ts'
import {
  FAB_HIDDEN_HOSTS_KEY,
  FAB_VISIBILITY_MESSAGE,
  FAB_VISIBILITY_MODE_KEY,
} from '../src/fab-visibility.ts'

let panelApi: PanelApi

// Keep the real module's exports: the panel's error mapping uses PanelRpcError.
vi.mock('../src/panel/api.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/panel/api.ts')>(),
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'

const TAB_ID = 7

interface ChromeHarness {
  set: Mock<(patch: Record<string, unknown>) => Promise<void>>
  sendMessage: Mock<(tabId: number, message: unknown) => Promise<unknown>>
}

/** Installs the extension APIs the panel reaches for while showing settings. */
function stubChrome(stored: Record<string, unknown> = {}, commands: Array<{ name: string; shortcut: string }> = [{ name: '_execute_action', shortcut: '⌥⇧O' }]): ChromeHarness {
  const set = vi.fn(async () => undefined)
  const sendMessage = vi.fn(async () => undefined)
  vi.stubGlobal('chrome', {
    // Chinese UI so the assertions read the copy the user sees.
    i18n: { getUILanguage: () => 'zh-CN' },
    commands: { getAll: vi.fn(async () => commands) },
    storage: {
      local: {
        get: vi.fn(async (key: string | string[]) => {
          if (Array.isArray(key)) {
            const out: Record<string, unknown> = {}
            for (const k of key) {
              if (k in stored) out[k] = stored[k]
            }
            return out
          }
          return key in stored ? { [key]: stored[key] } : {}
        }),
        set,
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: vi.fn(async () => undefined),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: { query: vi.fn(async () => [{ id: TAB_ID }]), sendMessage, create: vi.fn(async () => undefined) },
    windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
  })
  return { set, sendMessage }
}

describe('the page-surface switches in the settings view', () => {
  let root: Root
  let onStatus: ((state: BridgeState, caps: null) => void) | undefined
  let rpc: Mock<(method: string, payload?: unknown) => Promise<unknown>>
  let chromeHarness: ChromeHarness

  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    // No local bridge in this environment: the workspace probe falls back.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    chromeHarness = stubChrome()

    rpc = vi.fn(async (method: string) => {
      if (method === 'session.create') return { sessionId: 'session-current' }
      if (method === 'session.history') return { events: [] }
      throw new Error(`unexpected RPC: ${method}`)
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(method: string, payload?: unknown): Promise<T> => await rpc(method, payload) as T,
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn((callback) => { onStatus = callback; return unsubscribe }),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onMediaAttach: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn(() => unsubscribe),
      onTaskLocate: vi.fn(() => () => {}),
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

  /** Renders the panel, connects it, and opens the settings view. */
  async function openSettings(): Promise<void> {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => { onStatus?.('connected', null) })
    await vi.waitFor(() => { expect(document.querySelector('.settings-trigger')).not.toBeNull() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.settings-trigger')!.click()
    })
    await vi.waitFor(() => { expect(document.querySelectorAll('.settings .feature-switch').length).toBeGreaterThanOrEqual(2) })
  }

  function mediaHoverSwitch(): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>('#omnimux-media-hover-setting .setting-toggle-input')
    if (!input) throw new Error('media hover switch not found')
    return input
  }

  function fabModeButton(mode: 'supported' | 'all' | 'off'): HTMLButtonElement {
    const button = document.querySelector<HTMLButtonElement>(`#omnimux-fab-setting .fab-mode-option[data-mode="${mode}"]`)
    if (!button) throw new Error(`fab mode button not found: ${mode}`)
    return button
  }

  it('shows a floating-ball card and an image-toolbar card, both switched on', async () => {
    await openSettings()

    const group = document.querySelector('.settings .feature-switch-group')
    expect(group?.querySelector('.settings-card-heading')?.textContent).toBe('页面功能')

    expect(document.querySelector('#omnimux-fab-setting .setting-toggle-copy strong')?.textContent).toBe('悬浮球')
    expect(fabModeButton('supported').getAttribute('aria-checked')).toBe('true')
    expect(fabModeButton('all').getAttribute('aria-checked')).toBe('false')
    expect(fabModeButton('off').getAttribute('aria-checked')).toBe('false')

    await vi.waitFor(() => {
      expect(document.querySelector('#omnimux-shortcut-setting .shortcut-kbd')?.textContent).toBe('⌥⇧O')
    })

    expect(document.querySelector('#omnimux-media-hover-setting .setting-toggle-copy strong')?.textContent).toBe('图片悬浮栏')
    expect(document.querySelector('#omnimux-media-hover-setting .setting-toggle-copy small')?.textContent).toMatch(/工具栏/)
    expect(mediaHoverSwitch().checked).toBe(true)
  })

  it('persists the switch and tells the active tab when the floating ball is turned off', async () => {
    await openSettings()

    await act(async () => { fabModeButton('off').click() })

    expect(fabModeButton('off').getAttribute('aria-checked')).toBe('true')
    expect(chromeHarness.set).toHaveBeenCalledWith({
      [FAB_VISIBILITY_MODE_KEY]: 'off',
      [FEATURE_FLAG.fab]: false,
    })
    await vi.waitFor(() => {
      expect(chromeHarness.sendMessage).toHaveBeenCalledWith(TAB_ID, {
        action: FAB_VISIBILITY_MESSAGE,
        mode: 'off',
      })
    })
    expect(mediaHoverSwitch().checked).toBe(true)
  })

  it('persists the switch and tells the active tab when the image toolbar is turned off', async () => {
    await openSettings()

    await act(async () => { mediaHoverSwitch().click() })

    expect(mediaHoverSwitch().checked).toBe(false)
    expect(chromeHarness.set).toHaveBeenCalledWith({ [FEATURE_FLAG.mediaHover]: false })
    await vi.waitFor(() => {
      expect(chromeHarness.sendMessage).toHaveBeenCalledWith(TAB_ID, {
        action: FEATURE_FLAG_MESSAGE,
        key: FEATURE_FLAG.mediaHover,
        enabled: false,
      })
    })
  })

  it('opens on the stored decision rather than the default', async () => {
    chromeHarness = stubChrome({
      [FEATURE_FLAG.mediaHover]: false,
      [FEATURE_FLAG.fab]: false,
      [FAB_HIDDEN_HOSTS_KEY]: ['x.com'],
    }, [{ name: '_execute_action', shortcut: '' }])
    await openSettings()

    await vi.waitFor(() => { expect(mediaHoverSwitch().checked).toBe(false) })
    await vi.waitFor(() => { expect(fabModeButton('off').getAttribute('aria-checked')).toBe('true') })
    await vi.waitFor(() => {
      expect(document.querySelector('#omnimux-shortcut-setting .shortcut-kbd')?.textContent).toBe('未设置')
    })
    expect(document.querySelector('#omnimux-fab-setting .fab-host-chip > span')?.textContent).toBe('x.com')
  })
})
