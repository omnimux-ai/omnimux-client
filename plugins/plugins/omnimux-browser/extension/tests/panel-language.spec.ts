// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelApi } from '../src/panel/api.ts'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', () => ({
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'
import {
  getUiLocale,
  getUiLocalePreference,
  loadUiLocalePreference,
  normalizeUiLocalePreference,
  saveUiLocalePreference,
  setUiLocalePreference,
  watchUiLocalePreference,
} from '../src/i18n.ts'

describe('panel UI language setting synchronization', () => {
  let root: Root
  let set: ReturnType<typeof vi.fn>

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    localStorage.clear()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    set = vi.fn(async () => {})
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ dshSettings: { autoResumeSession: false } })),
          set,
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
      runtime: {
        getManifest: () => ({ version: '0.1.0' }),
        getURL: (path: string) => `chrome-extension://test/${path}`,
      },
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(): Promise<T> => ({ events: [] }) as T,
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn(() => unsubscribe),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onMediaAttach: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn(() => unsubscribe),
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
    setUiLocalePreference('auto')
    vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' })
    root = createRoot(document.querySelector('#root')!)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    setUiLocalePreference('auto')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('persists manual locale selections into chrome.storage.local for background sync', async () => {
    await act(async () => { root.render(createElement(App)) })
    const trigger = document.querySelector<HTMLButtonElement>('.settings-trigger')!
    await act(async () => { trigger.click() })

    const select = [...document.querySelectorAll<HTMLSelectElement>('.settings-panel select')]
      .find((el) => [...el.options].some((o) => o.value === 'zh'))!
    expect(select).toBeDefined()

    await act(async () => {
      select.value = 'zh'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(set).toHaveBeenCalledWith({ dshPanelUiLocale: 'zh' })
    expect(localStorage.getItem('omnimux_manual_locale')).toBe('zh')

    await act(async () => {
      select.value = 'en'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(set).toHaveBeenCalledWith({ dshPanelUiLocale: 'en' })
    expect(localStorage.getItem('omnimux_manual_locale')).toBe('en')

    await act(async () => {
      select.value = 'auto'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(set).toHaveBeenCalledWith({ dshPanelUiLocale: 'auto' })
    expect(localStorage.getItem('omnimux_manual_locale')).toBeNull()
  })
})

describe('manual UI language preference storage and watcher', () => {
  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    setUiLocalePreference('auto')
  })

  it('snaps unknown stored values back to automatic', () => {
    expect(normalizeUiLocalePreference('en')).toBe('en')
    expect(normalizeUiLocalePreference('zh')).toBe('zh')
    expect(normalizeUiLocalePreference('auto')).toBe('auto')
    expect(normalizeUiLocalePreference('fr')).toBe('auto')
    expect(normalizeUiLocalePreference(undefined)).toBe('auto')
    expect(normalizeUiLocalePreference(42)).toBe('auto')
  })

  it('lets an explicit choice override the browser language', () => {
    vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' })
    setUiLocalePreference('zh')
    expect(getUiLocale()).toBe('zh')

    vi.stubGlobal('navigator', { languages: ['zh-CN'], language: 'zh-CN' })
    setUiLocalePreference('en')
    expect(getUiLocale()).toBe('en')

    setUiLocalePreference('auto')
    expect(getUiLocale()).toBe('zh')
  })

  it('loads the persisted choice and saves the next one', async () => {
    const set = vi.fn(async () => {})
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({ dshPanelUiLocale: 'zh' })), set } },
    })

    expect(await loadUiLocalePreference()).toBe('zh')
    expect(getUiLocalePreference()).toBe('zh')
    expect(getUiLocale()).toBe('zh')

    await saveUiLocalePreference('en')
    expect(getUiLocalePreference()).toBe('en')
    expect(localStorage.getItem('omnimux_manual_locale')).toBe('en')
    expect(set).toHaveBeenCalledWith({ dshPanelUiLocale: 'en' })
  })

  it('falls back to automatic when the stored value is unreadable', async () => {
    vi.stubGlobal('chrome', {
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } },
    })
    expect(await loadUiLocalePreference()).toBe('auto')
  })

  it('follows changes written by another context and can stop watching', () => {
    const addListener = vi.fn()
    const removeListener = vi.fn()
    vi.stubGlobal('chrome', {
      storage: { local: {}, onChanged: { addListener, removeListener } },
    })
    const seen: string[] = []
    const stop = watchUiLocalePreference((preference) => seen.push(preference))
    expect(addListener).toHaveBeenCalledTimes(1)
    const listener = addListener.mock.calls[0]![0] as (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => void

    listener({ dshPanelUiLocale: { newValue: 'zh' } }, 'local')
    expect(seen).toEqual(['zh'])
    expect(getUiLocale()).toBe('zh')

    listener({ dshPanelUiLocale: { newValue: 'en' } }, 'sync')
    expect(seen).toEqual(['zh'])
    listener({ dshSettings: { newValue: {} } }, 'local')
    expect(seen).toEqual(['zh'])

    stop()
    expect(removeListener).toHaveBeenCalledWith(listener)
  })
})
