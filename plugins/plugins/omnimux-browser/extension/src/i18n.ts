/** Languages supported by the extension UI. */
export type UiLocale = 'en' | 'zh'

/** User preference in chrome.storage.local; `auto` follows host/browser defaults. */
export type UiLocalePreference = 'auto' | UiLocale

/** `chrome.storage.local` key mirroring explicit UI language choice to the background worker. */
export const UI_LOCALE_STORAGE_KEY = 'dshPanelUiLocale'

/**
 * Chinese browser locales use Chinese; every other locale deliberately falls
 * back to English so an untranslated third language never leaks into the UI.
 */
export function localeFromLanguage(language: string | null | undefined): UiLocale {
  const normalized = language?.trim().toLowerCase() ?? ''
  return normalized === 'zh' || normalized.startsWith('zh-') ? 'zh' : 'en'
}

/** Snap a stored or user-supplied value onto a supported preference. */
export function normalizeUiLocalePreference(value: unknown): UiLocalePreference {
  return value === 'en' || value === 'zh' ? value : 'auto'
}

export function safeGetStorage(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      return localStorage.getItem(key)
    }
  } catch {
    // Ignore storage errors in test / sandbox
  }
  return null
}

export function safeSetStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(key, value)
    }
  } catch {
    // Ignore storage errors
  }
}

export function safeRemoveStorage(key: string): void {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage errors
  }
}

let cachedPreference: UiLocalePreference = 'auto'

/** Update the in-memory locale preference cache without touching storage. */
export function setUiLocalePreference(value: unknown): UiLocalePreference {
  cachedPreference = normalizeUiLocalePreference(value)
  return cachedPreference
}

/** Return the in-memory UI locale preference (`auto` | `en` | `zh`). */
export function getUiLocalePreference(): UiLocalePreference {
  return cachedPreference
}

/**
 * Read the active UI locale:
 * 1. Explicit user manual preference ('omnimux_manual_locale' in localStorage, or chrome.storage cache in SW)
 * 2. Host DSH configuration preference ('dsh_configured_locale')
 * 3. Chrome extension runtime UI language (chrome.i18n.getUILanguage)
 * 4. Browser preferred languages (navigator.languages)
 */
export function getUiLocale(): UiLocale {
  const manual = safeGetStorage('omnimux_manual_locale')
  if (manual === 'zh' || manual === 'en') return manual
  if (cachedPreference === 'zh' || cachedPreference === 'en') return cachedPreference
  const dsh = safeGetStorage('dsh_configured_locale')
  if (dsh === 'zh' || dsh === 'en') return dsh

  // 1. In browser extension runtime, check chrome.i18n.getUILanguage first
  // which accurately reflects user system / browser UI locale
  if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
    try {
      const uiLang = chrome.i18n.getUILanguage()
      if (uiLang && typeof uiLang === 'string') {
        const normalized = uiLang.trim().toLowerCase()
        if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh'
        if (normalized === 'en' || normalized.startsWith('en-')) return 'en'
      }
    } catch (err) {
      void err
    }
  }

  // 2. Primary browser preferred language
  let language: string | undefined
  if (typeof navigator !== 'undefined') {
    const preferred = navigator.languages?.find((candidate) => candidate.trim() !== '') ?? navigator.language
    language = preferred?.trim() === '' ? undefined : preferred
  }
  return localeFromLanguage(language)
}

/** Load the persisted UI locale preference from `chrome.storage.local` into the cache. */
export async function loadUiLocalePreference(): Promise<UiLocalePreference> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get !== undefined) {
      const stored = await chrome.storage.local.get(UI_LOCALE_STORAGE_KEY)
      return setUiLocalePreference(stored?.[UI_LOCALE_STORAGE_KEY])
    }
  } catch (err) {
    void err
  }
  return getUiLocalePreference()
}

/** Persist the UI locale preference so background worker and panels agree. */
export async function saveUiLocalePreference(value: UiLocalePreference): Promise<void> {
  const normalized = setUiLocalePreference(value)
  if (normalized === 'auto') safeRemoveStorage('omnimux_manual_locale')
  else safeSetStorage('omnimux_manual_locale', normalized)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set !== undefined) {
      await chrome.storage.local.set({ [UI_LOCALE_STORAGE_KEY]: normalized })
    }
  } catch (err) {
    void err
  }
}

/** Watch `chrome.storage.onChanged` for UI locale updates across panel & background worker. */
export function watchUiLocalePreference(onChange?: (locale: UiLocale) => void): () => void {
  const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
  if (onChanged?.addListener === undefined) return () => {}
  const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    if (areaName !== 'local' || !(UI_LOCALE_STORAGE_KEY in changes)) return
    setUiLocalePreference(changes[UI_LOCALE_STORAGE_KEY]?.newValue)
    onChange?.(getUiLocale())
  }
  onChanged.addListener(listener)
  return () => { onChanged.removeListener?.(listener) }
}
