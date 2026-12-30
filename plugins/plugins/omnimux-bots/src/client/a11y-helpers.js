/**
 * Shared accessibility, focus-management, and CJK IME helpers for OmniMux Bots client UI.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

/**
 * Returns true while a CJK/dead-key IME composition session is active.
 * Checks `nativeEvent.isComposing` (React SyntheticEvent) as well as legacy `keyCode === 229`.
 */
export function isImeComposing(event) {
  return Boolean(event?.nativeEvent?.isComposing || event?.isComposing || event?.keyCode === 229)
}

function isElementVisible(el) {
  if (!el || el.hasAttribute?.('disabled') || el.getAttribute?.('aria-hidden') === 'true') return false
  if (el.getAttribute?.('tabindex') === '-1' || (typeof el.tabIndex === 'number' && el.tabIndex < 0)) return false
  if (el.closest?.('[hidden]')) return false
  return true
}

export function getFocusableElements(containerEl) {
  if (!containerEl?.querySelectorAll) return []
  return Array.from(containerEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible)
}

export function focusFirstFocusable(containerEl) {
  const first = getFocusableElements(containerEl)[0]
  if (first?.focus) {
    first.focus()
    return true
  }
  return false
}

/**
 * Keeps Tab / Shift+Tab focus cycling inside a portaled dialog container.
 */
export function trapDialogFocus(containerEl, event) {
  if (!containerEl || event?.key !== 'Tab') return false
  const items = getFocusableElements(containerEl)
  if (items.length === 0) {
    event.preventDefault()
    return true
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = containerEl.ownerDocument?.activeElement ?? globalThis.document?.activeElement
  if (event.shiftKey) {
    if (!containerEl.contains(active) || active === first) {
      event.preventDefault()
      last.focus?.()
      return true
    }
    return false
  }
  if (!containerEl.contains(active) || active === last) {
    event.preventDefault()
    first.focus?.()
    return true
  }
  return false
}

/**
 * Moves focus to the next/previous menu item for roving menu navigation.
 */
export function stepMenuFocus(containerEl, event, selector = '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)') {
  if (!containerEl?.querySelectorAll) return false
  const items = Array.from(containerEl.querySelectorAll(selector)).filter(isElementVisible)
  if (items.length === 0) return false
  const active = containerEl.ownerDocument?.activeElement ?? globalThis.document?.activeElement
  const currentIndex = items.indexOf(active)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % items.length
    items[nextIndex]?.focus?.()
    return true
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    const nextIndex = currentIndex === -1 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length
    items[nextIndex]?.focus?.()
    return true
  }
  if (event.key === 'Home') {
    event.preventDefault()
    items[0]?.focus?.()
    return true
  }
  if (event.key === 'End') {
    event.preventDefault()
    items[items.length - 1]?.focus?.()
    return true
  }
  return false
}

export const BOT_COLOR_KEYS = Object.freeze({
  deepseek: 'colorDeepseek',
  blue: 'colorBlue',
  violet: 'colorViolet',
  orange: 'colorOrange',
  green: 'colorGreen',
  magenta: 'colorMagenta',
  cyan: 'colorCyan',
  red: 'colorRed',
  yellow: 'colorYellow',
  brown: 'colorBrown',
  gray: 'colorGray',
  black: 'colorBlack',
  aurora: 'colorAurora',
  charcoal: 'colorCharcoal',
  graphite: 'colorGraphite',
  rose: 'colorRose',
  sky: 'colorSky',
  tangerine: 'colorTangerine',
  cobalt: 'colorCobalt',
})

export function resolveBotColorLabel(swatch, t) {
  if (!swatch) return t('colorNone')
  return Object.hasOwn(BOT_COLOR_KEYS, swatch) ? t(BOT_COLOR_KEYS[swatch]) : swatch
}
