// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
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

  it('publishes each generated panel language selection to extension storage (#535)', async () => {
    // For a sequence of settings changes among the supported UI locales and automatic mode, each changed selection is persisted for the worker and its explicit override agrees with the panel.
    await act(async () => { root.render(createElement(App)) })
    const trigger = document.querySelector<HTMLButtonElement>('.settings-trigger')!
    await act(async () => { trigger.click() })
    const select = [...document.querySelectorAll<HTMLSelectElement>('.settings-panel select')]
      .find((el) => [...el.options].some((option) => option.value === 'zh'))!
    expect(select).toBeDefined()

    await fc.assert(fc.asyncProperty(
      fc.array(fc.constantFrom('zh', 'en', 'auto'), { minLength: 1, maxLength: 7 }),
      async (choices) => {
        if (select.value !== 'auto') {
          await act(async () => {
            select.value = 'auto'
            select.dispatchEvent(new Event('change', { bubbles: true }))
          })
        }
        for (const choice of choices) {
          if (select.value === choice) continue
          set.mockClear()
          await act(async () => {
            select.value = choice
            select.dispatchEvent(new Event('change', { bubbles: true }))
          })
          expect(set).toHaveBeenCalledExactlyOnceWith({ dshPanelUiLocale: choice })
          expect(localStorage.getItem('omnimux_manual_locale')).toBe(choice === 'auto' ? null : choice)
        }
      },
    ), { seed: 535, numRuns: 20, examples: [[['zh', 'en', 'auto']]] })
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

  it('keeps the worker locale current through generated cross-context updates (#535)', () => {
    // For local language changes interleaved with sync-area and unrelated updates, the worker locale follows every relevant update in order and reports only those changes.
    const changes = fc.array(fc.record({
      kind: fc.constantFrom('local', 'sync', 'unrelated'),
      choice: fc.constantFrom('en', 'zh', 'auto', undefined),
    }), { minLength: 1, maxLength: 8 })
    fc.assert(fc.property(fc.constantFrom('en', 'zh'), changes, (browser, events) => {
      const addListener = vi.fn()
      const removeListener = vi.fn()
      vi.stubGlobal('navigator', { languages: [browser], language: browser })
      vi.stubGlobal('chrome', { storage: { onChanged: { addListener, removeListener } } })
      setUiLocalePreference('auto')
      const observed: string[] = []
      const stop = watchUiLocalePreference((locale) => observed.push(locale))
      const listener = addListener.mock.calls.at(0)?.at(0) as (
        delta: Record<string, { newValue?: unknown }>,
        area: string,
      ) => void
      expect(typeof listener).toBe('function')
      let expectedLocale: string = browser
      const expectedUpdates: string[] = []
      try {
        for (const { kind, choice } of events) {
          const delta: Record<string, { newValue?: unknown }> = kind === 'unrelated'
            ? { dshSettings: { newValue: {} } }
            : { dshPanelUiLocale: { newValue: choice } }
          listener(delta, kind === 'sync' ? 'sync' : 'local')
          if (kind === 'local') {
            expectedLocale = choice === 'en' || choice === 'zh' ? choice : browser
            expectedUpdates.push(expectedLocale)
          }
          expect(getUiLocale()).toBe(expectedLocale)
          expect(observed).toEqual(expectedUpdates)
        }
      } finally {
        stop()
      }
      expect(removeListener).toHaveBeenCalledExactlyOnceWith(listener)
    }), {
      seed: 535,
      numRuns: 20,
      examples: [['en', [{ kind: 'local', choice: 'zh' }, { kind: 'sync', choice: 'en' }]]],
    })
  })
})
