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
 * Safe cross-realm `Node.prototype.contains` check. Returns `false` instead
 * of throwing `TypeError` when `target` is `null`, `window`, or any non-Node
 * `EventTarget`.
 */
export function containsNode(container, target) {
  if (!container || typeof container.contains !== 'function') return false
  if (!target || typeof target !== 'object') return false
  const ownerDoc = container.ownerDocument ?? (container.nodeType === 9 ? container : null)
  const ownerNodeCtor = ownerDoc?.defaultView?.Node ?? globalThis.Node
  const targetDoc = target.ownerDocument ?? (target.nodeType === 9 ? target : null)
  const targetNodeCtor = targetDoc?.defaultView?.Node
  const isOwnerNode = typeof ownerNodeCtor === 'function' && target instanceof ownerNodeCtor
  const isForeignNode = typeof targetNodeCtor === 'function' && target instanceof targetNodeCtor
  if (!isOwnerNode && !isForeignNode) {
    // Reject plain objects, window, and generic EventTargets upfront. For nodes
    // adopted across realms where `ownerDocument` changed but the original
    // realm's prototype remained (e.g. JSDOM `adoptNode`), check prototype
    // `nodeType` and translate only WebIDL TypeError to false.
    if (typeof target.nodeType !== 'number' || typeof target.compareDocumentPosition !== 'function') {
      return false
    }
    const proto = Object.getPrototypeOf(target)
    if (!proto || proto === Object.prototype) return false
    try {
      return Boolean(container.contains(target))
    } catch (error) {
      if (error instanceof TypeError) return false
      throw error
    }
  }
  return Boolean(container.contains(target))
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
    if (!containsNode(containerEl, active) || active === first) {
      event.preventDefault()
      last.focus?.()
      return true
    }
    return false
  }
  if (!containsNode(containerEl, active) || active === last) {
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
