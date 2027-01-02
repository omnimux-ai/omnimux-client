// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PANEL_SHORTCUT,
  FAB_HIDDEN_HOSTS_KEY,
  FAB_VISIBILITY_MESSAGE,
  FAB_VISIBILITY_MODE_KEY,
  addFabHiddenHost,
  clearFabHiddenHosts,
  fabVisibilityMessage,
  fabVisibilityUpdateFromMessage,
  isFabSupportedHostname,
  normalizeFabSiteHost,
  parseFabHiddenHosts,
  parseFabVisibilityMode,
  readFabHiddenHosts,
  readFabVisibilityMode,
  removeFabHiddenHost,
  resolvePanelShortcutFromCommands,
  shouldShowFab,
  subscribeFabVisibility,
  writeFabVisibilityMode,
} from '../src/fab-visibility.ts'
import { FEATURE_FLAG, FEATURE_FLAG_MESSAGE } from '../src/feature-flags.ts'
import { initFabCompanion } from '../src/content/fab-companion.ts'

function stubLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string): string | null => store.get(key) ?? null,
      setItem: (key: string, value: string): void => { store.set(key, String(value)) },
      removeItem: (key: string): void => { store.delete(key) },
      clear: (): void => { store.clear() },
      key: (index: number): string | null => [...store.keys()][index] ?? null,
      get length(): number { return store.size },
    },
  })
}

function setHost(hostname: string, pathname = '/'): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: {
      href: `https://${hostname}${pathname}`,
      hostname,
      pathname,
      origin: `https://${hostname}`,
    },
  })
}

function stubChrome(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial }
  const storageListeners: Array<(changes: Record<string, unknown>, area: string) => void> = []
  const messageListeners: Array<(message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => unknown> = []

  const storage = {
    get: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const k of list) {
        if (k in store) out[k] = store[k]
      }
      return out
    }),
    set: vi.fn(async (patch: Record<string, unknown>) => {
      const changes: Record<string, { newValue: unknown }> = {}
      for (const [k, v] of Object.entries(patch)) {
        store[k] = v
        changes[k] = { newValue: v }
      }
      for (const fn of [...storageListeners]) fn(changes, 'local')
    }),
    onChanged: {
      addListener: vi.fn((fn: (changes: Record<string, unknown>, area: string) => void) => { storageListeners.push(fn) }),
      removeListener: vi.fn((fn: (changes: Record<string, unknown>, area: string) => void) => {
        const at = storageListeners.indexOf(fn)
        if (at >= 0) storageListeners.splice(at, 1)
      }),
    },
  }

  const runtime = {
    id: 'test-ext',
    getURL: (path: string) => `chrome-extension://test-ext/${path}`,
    sendMessage: vi.fn(async () => undefined),
    onMessage: {
      addListener: vi.fn((fn: (message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => unknown) => { messageListeners.push(fn) }),
      removeListener: vi.fn((fn: (message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => unknown) => {
        const at = messageListeners.indexOf(fn)
        if (at >= 0) messageListeners.splice(at, 1)
      }),
    },
    emit(message: unknown, sendResponse: (res: unknown) => void = () => {}): void {
      for (const fn of [...messageListeners]) fn(message, {}, sendResponse)
    },
  }

  vi.stubGlobal('chrome', {
    i18n: { getUILanguage: () => 'zh-CN' },
    storage: { local: storage, onChanged: storage.onChanged },
    runtime,
  })
  return { store, storage, runtime, storageListeners }
}

function stopCompanion(): void {
  const shell = window as unknown as { __omnimux_fab_unsubscribe?: () => void }
  shell.__omnimux_fab_unsubscribe?.()
  delete shell.__omnimux_fab_unsubscribe
}

function shadow(): ShadowRoot {
  const root = document.getElementById('omnimux-companion-root')?.shadowRoot
  if (!root) throw new Error('companion shadow root missing')
  return root
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  stubLocalStorage()
  localStorage.clear()
  document.body.innerHTML = ''
  document.getElementById('omnimux-companion-root')?.remove()
  setHost('example.com')
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, writable: true, value: null })
})

afterEach(() => {
  stopCompanion()
  delete (globalThis as Record<string, unknown>).__dshBrowserWorkstation
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fab-visibility pure rules', () => {
  it('normalizes valid hostnames and rejects malformed inputs', () => {
    expect(normalizeFabSiteHost('WWW.X.COM.')).toBe('x.com')
    expect(normalizeFabSiteHost('www.tiktok.com')).toBe('tiktok.com')
    expect(normalizeFabSiteHost('mobile.x.com')).toBe('mobile.x.com')
    expect(normalizeFabSiteHost('')).toBe('')
    expect(normalizeFabSiteHost('https://x.com')).toBe('')
    expect(normalizeFabSiteHost('x.com/home')).toBe('')
  })

  it('allows only X and TikTok (with dot boundaries) in supported mode', () => {
    for (const host of ['x.com', 'mobile.x.com', 'twitter.com', 'tiktok.com', 'www.tiktok.com']) {
      expect(isFabSupportedHostname(host), host).toBe(true)
    }
    for (const host of ['zhihu.com', 'mp.weixin.qq.com', 'example.com', 'notx.com', 'nottiktok.com', 'localhost', '']) {
      expect(isFabSupportedHostname(host), host).toBe(false)
    }
  })

  it('preserves legacy omnimux_fab_enabled=false as off while defaulting untouched values to supported', () => {
    expect(parseFabVisibilityMode(undefined, undefined)).toBe('supported')
    expect(parseFabVisibilityMode(undefined, true)).toBe('supported')
    expect(parseFabVisibilityMode(undefined, false)).toBe('off')
    expect(parseFabVisibilityMode(undefined, 'false')).toBe('off')
    expect(parseFabVisibilityMode('all', false)).toBe('all')
    expect(parseFabVisibilityMode('invalid', false)).toBe('off')
    expect(parseFabVisibilityMode('invalid', true)).toBe('supported')
  })

  it('enforces decision precedence across fullscreen, temporary hide, mode, hidden hosts, and allowlist', () => {
    expect(shouldShowFab({ mode: 'all', hostname: 'x.com', hiddenHosts: [], hiddenThisPage: false, isFullscreen: true })).toBe(false)
    expect(shouldShowFab({ mode: 'all', hostname: 'x.com', hiddenHosts: [], hiddenThisPage: true, isFullscreen: false })).toBe(false)
    expect(shouldShowFab({ mode: 'off', hostname: 'x.com', hiddenHosts: [], hiddenThisPage: false, isFullscreen: false })).toBe(false)
    expect(shouldShowFab({ mode: 'all', hostname: 'www.x.com', hiddenHosts: ['x.com'], hiddenThisPage: false, isFullscreen: false })).toBe(false)
    expect(shouldShowFab({ mode: 'all', hostname: 'example.com', hiddenHosts: [], hiddenThisPage: false, isFullscreen: false })).toBe(true)
    expect(shouldShowFab({ mode: 'supported', hostname: 'example.com', hiddenHosts: [], hiddenThisPage: false, isFullscreen: false })).toBe(false)
    expect(shouldShowFab({ mode: 'supported', hostname: 'x.com', hiddenHosts: [], hiddenThisPage: false, isFullscreen: false })).toBe(true)
  })

  it('normalizes and deduplicates hidden host lists', () => {
    expect(parseFabHiddenHosts(['WWW.X.COM', 'x.com', ' bad host ', 'www.tiktok.com.'])).toEqual(['x.com', 'tiktok.com'])
    expect(parseFabHiddenHosts('["Example.com","www.example.com"]')).toEqual(['example.com'])
    expect(parseFabHiddenHosts('not-json')).toEqual([])
  })

  it('reads shortcut strings from chrome.commands payloads honestly', () => {
    expect(resolvePanelShortcutFromCommands([{ name: '_execute_action', shortcut: '⌥⇧O' }])).toBe('⌥⇧O')
    expect(resolvePanelShortcutFromCommands([{ name: '_execute_sidebar_action', shortcut: 'Alt+Shift+O' }])).toBe('Alt+Shift+O')
    expect(resolvePanelShortcutFromCommands([{ name: '_execute_action', shortcut: '' }])).toBe('')
    expect(resolvePanelShortcutFromCommands([])).toBe('')
  })
})

describe('fab-visibility persistence and messaging', () => {
  it('migrates legacy storage opt-out and mirrors both keys on write', async () => {
    const stub = stubChrome({ [FEATURE_FLAG.fab]: false })
    await expect(readFabVisibilityMode()).resolves.toBe('off')

    await writeFabVisibilityMode('all')
    expect(stub.store[FAB_VISIBILITY_MODE_KEY]).toBe('all')
    expect(stub.store[FEATURE_FLAG.fab]).toBe(true)

    await writeFabVisibilityMode('off')
    expect(stub.store[FAB_VISIBILITY_MODE_KEY]).toBe('off')
    expect(stub.store[FEATURE_FLAG.fab]).toBe(false)
  })

  it('adds, removes, and clears hidden hosts without touching page localStorage when mirror=false', async () => {
    stubChrome()
    await addFabHiddenHost('www.X.com', { mirror: false })
    expect(localStorage.getItem(FAB_HIDDEN_HOSTS_KEY)).toBeNull()
    await expect(readFabHiddenHosts()).resolves.toEqual(['x.com'])

    await removeFabHiddenHost('x.com')
    await expect(readFabHiddenHosts()).resolves.toEqual([])

    await addFabHiddenHost('tiktok.com')
    await clearFabHiddenHosts()
    await expect(readFabHiddenHosts()).resolves.toEqual([])
  })

  it('parses runtime messages and delivers storage updates', () => {
    const stub = stubChrome()
    const seen: unknown[] = []
    const unsub = subscribeFabVisibility((u) => seen.push(u))

    stub.runtime.emit(fabVisibilityMessage({ mode: 'all' }))
    stub.runtime.emit(fabVisibilityMessage({ hiddenHosts: ['WWW.Example.com'] }))
    stub.runtime.emit({ action: FEATURE_FLAG_MESSAGE, key: FEATURE_FLAG.fab, enabled: false })
    expect(seen).toEqual([
      { mode: 'all' },
      { hiddenHosts: ['example.com'] },
      { mode: 'off' },
    ])
    expect(fabVisibilityUpdateFromMessage({ action: FAB_VISIBILITY_MESSAGE, mode: 'bad' })).toBeNull()
    unsub()
  })
})

describe('fab-companion visibility, quick menu, and fullscreen behavior', () => {
  it('hides the ball by default on unsupported sites while keeping workstation and context channels alive', async () => {
    const stub = stubChrome()
    setHost('example.com')
    initFabCompanion()
    await settle()

    const fab = shadow().getElementById('omnimux-fab-btn') as HTMLElement
    expect(fab.style.display).toBe('none')
    expect((globalThis as { __dshBrowserWorkstation?: unknown }).__dshBrowserWorkstation).toBeDefined()

    let response: { url?: string } | undefined
    stub.runtime.emit({ action: 'GET_PAGE_CONTEXT' }, (res) => { response = res as { url?: string } })
    expect(response?.url).toBe('https://example.com/')
  })

  it('shows quick menu on dismiss click and contextmenu, hides for now and hides per site without polluting localStorage', async () => {
    const stub = stubChrome()
    setHost('x.com', '/home')
    initFabCompanion()
    await settle()

    const root = shadow()
    const fab = root.getElementById('omnimux-fab-btn') as HTMLElement
    const dismiss = root.getElementById('omnimux-fab-dismiss-btn') as HTMLButtonElement
    const menu = root.getElementById('omnimux-fab-quick-menu') as HTMLElement
    const hidePage = root.getElementById('omnimux-fab-hide-page') as HTMLButtonElement

    expect(fab.style.display).toBe('')
    expect(menu.hidden).toBe(true)

    dismiss.click()
    expect(menu.hidden).toBe(false)
    expect(dismiss.getAttribute('aria-expanded')).toBe('true')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(menu.hidden).toBe(true)

    fab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(menu.hidden).toBe(false)
    hidePage.click()
    expect(fab.style.display).toBe('none')
    expect(menu.hidden).toBe(true)

    // Re-mount simulates page reload: temporary hide clears
    stopCompanion()
    initFabCompanion()
    await settle()
    const root2 = shadow()
    const fab2 = root2.getElementById('omnimux-fab-btn') as HTMLElement
    const hideSite2 = root2.getElementById('omnimux-fab-hide-site') as HTMLButtonElement
    expect(fab2.style.display).toBe('')

    fab2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    hideSite2.click()
    await settle()
    expect(fab2.style.display).toBe('none')
    expect(stub.store[FAB_HIDDEN_HOSTS_KEY]).toEqual(['x.com'])
    expect(localStorage.getItem(FAB_HIDDEN_HOSTS_KEY)).toBeNull()
  })

  it('auto-hides on fullscreenchange and restores on exit', async () => {
    stubChrome()
    setHost('www.tiktok.com', '/foryou')
    initFabCompanion()
    await settle()

    const fab = shadow().getElementById('omnimux-fab-btn') as HTMLElement
    const menu = shadow().getElementById('omnimux-fab-quick-menu') as HTMLElement
    expect(fab.style.display).toBe('')

    fab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(menu.hidden).toBe(false)

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, writable: true, value: document.body })
    document.dispatchEvent(new Event('fullscreenchange'))
    expect(fab.style.display).toBe('none')
    expect(menu.hidden).toBe(true)

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, writable: true, value: null })
    document.dispatchEvent(new Event('fullscreenchange'))
    expect(fab.style.display).toBe('')
  })

  it('keeps zero backdrop-filter on both quick menu and dismiss trigger styles', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/content/fab-companion.ts'), 'utf8')
    const menuRule = source.match(/\.omnimux-fab-quick-menu\s*\{[^}]*\}/)
    const dismissRule = source.match(/\.omnimux-fab-dismiss\s*\{[^}]*\}/)
    expect(menuRule).not.toBeNull()
    expect(dismissRule).not.toBeNull()
    expect(menuRule![0]).not.toContain('backdrop-filter')
    expect(dismissRule![0]).not.toContain('backdrop-filter')
  })

  it('ignores untrusted host-page localStorage inside content script reads', async () => {
    stubChrome()
    localStorage.setItem(FAB_VISIBILITY_MODE_KEY, 'all')
    localStorage.setItem(FEATURE_FLAG.fab, 'false')
    localStorage.setItem(FAB_HIDDEN_HOSTS_KEY, JSON.stringify(['x.com']))

    setHost('example.com')
    initFabCompanion()
    await settle()
    expect((shadow().getElementById('omnimux-fab-btn') as HTMLElement).style.display).toBe('none')

    stopCompanion()
    setHost('x.com')
    initFabCompanion()
    await settle()
    expect((shadow().getElementById('omnimux-fab-btn') as HTMLElement).style.display).toBe('')
  })

  it('aborts addFabHiddenHost without wiping existing hosts when storage read fails', async () => {
    const stub = stubChrome({ [FAB_HIDDEN_HOSTS_KEY]: ['tiktok.com'] })
    stub.storage.get.mockRejectedValueOnce(new Error('transient read failure'))
    const result = await addFabHiddenHost('x.com', { mirror: false })
    expect(result).toBeNull()
    expect(stub.storage.set).not.toHaveBeenCalled()
    expect(stub.store[FAB_HIDDEN_HOSTS_KEY]).toEqual(['tiktok.com'])
  })

  it('does not let a stale initial storage read overwrite a newer hide update', async () => {
    let resolveInitialHosts!: (value: Record<string, unknown>) => void
    let interceptedInitial = false
    const stub = stubChrome()
    stub.storage.get.mockImplementation(async (key: string | string[]) => {
      if (key === FAB_HIDDEN_HOSTS_KEY && !interceptedInitial) {
        interceptedInitial = true
        return new Promise((resolve) => { resolveInitialHosts = resolve })
      }
      return {}
    })
    setHost('x.com', '/home')
    initFabCompanion()
    const fab = shadow().getElementById('omnimux-fab-btn') as HTMLElement
    const hideSite = shadow().getElementById('omnimux-fab-hide-site') as HTMLButtonElement
    expect(fab.style.display).toBe('')

    // User hides x.com before the initial async read settles
    fab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    hideSite.click()
    expect(fab.style.display).toBe('none')

    // Stale initial read finishes with an empty list; must not resurrect the ball
    resolveInitialHosts({ [FAB_HIDDEN_HOSTS_KEY]: [] })
    await settle()
    expect(fab.style.display).toBe('none')
  })

  it('truncates hidden host lists to MAX_FAB_HIDDEN_HOSTS and handles webkitfullscreenchange', async () => {
    const manyHosts = Array.from({ length: 220 }, (_, i) => `site-${i}.example.com`)
    expect(parseFabHiddenHosts(manyHosts)).toHaveLength(200)

    stubChrome()
    setHost('www.tiktok.com', '/foryou')
    initFabCompanion()
    await settle()
    const fab = shadow().getElementById('omnimux-fab-btn') as HTMLElement
    Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, writable: true, value: document.body })
    document.dispatchEvent(new Event('webkitfullscreenchange'))
    expect(fab.style.display).toBe('none')
    Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, writable: true, value: null })
    document.dispatchEvent(new Event('webkitfullscreenchange'))
    expect(fab.style.display).toBe('')
  })
})

describe('manifest commands and locale entries', () => {
  it('declares native side-panel shortcuts for Chrome and Firefox with localized descriptions', () => {
    const chromeManifest = JSON.parse(readFileSync(resolve(process.cwd(), 'manifest.json'), 'utf8'))
    const firefoxManifest = JSON.parse(readFileSync(resolve(process.cwd(), 'manifest.firefox.json'), 'utf8'))
    expect(chromeManifest.commands?._execute_action).toEqual({
      suggested_key: { default: DEFAULT_PANEL_SHORTCUT, mac: DEFAULT_PANEL_SHORTCUT },
      description: '__MSG_commandOpenPanel__',
    })
    expect(firefoxManifest.commands?._execute_sidebar_action).toEqual({
      suggested_key: { default: DEFAULT_PANEL_SHORTCUT, mac: DEFAULT_PANEL_SHORTCUT },
      description: '__MSG_commandOpenPanel__',
    })
    for (const loc of ['en', 'zh_CN', 'zh_TW']) {
      const messages = JSON.parse(readFileSync(resolve(process.cwd(), `_locales/${loc}/messages.json`), 'utf8'))
      expect(typeof messages.commandOpenPanel?.message).toBe('string')
      expect(messages.commandOpenPanel.message.length).toBeGreaterThan(0)
    }
  })
})
