/**
 * Composer density thresholds, CSS variables for hero workspace docking, and
 * card-local inline width sizing helpers for narrowed session columns.
 */

import {
  COMPOSER_COMPACT_ATTR,
  INLINE_DENSITY,
  INLINE_GEOMETRY_PROPERTIES,
  getInlineCardOverrides,
  restoreInlineCard,
  inlineContentWidth,
  releaseInlineComposerGeometry,
} from '@omnimux/client-shared/composer-geometry'
import {
  MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  resolveModelTriggerLabel,
  syncModelTriggerLocale,
  estimateModelExpandedWidth,
  findModelTriggerButton,
  measureRowRequiredWidth,
  resolveModelButtonCompact,
  syncModelButtonCompact,
  resetModelButtonCompactState,
} from './composer-model-button.js'

export {
  MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  resolveModelTriggerLabel,
  syncModelTriggerLocale,
  estimateModelExpandedWidth,
  findModelTriggerButton,
  measureRowRequiredWidth,
  resolveModelButtonCompact,
  syncModelButtonCompact,
  resetModelButtonCompactState,
}

export const COMPOSER_COMPACT_DENSITY = Object.freeze({ full: 'full', short: 'short', icon: 'icon' })
export const COMPOSER_COMPACT_FULL_MIN_PX = 560
export const COMPOSER_COMPACT_SHORT_MIN_PX = 460
/** Keep in lockstep with WORKBENCH_CONVERSATION_MIN_PX. */
export const COMPOSER_COMPACT_CONVERSATION_MIN_PX = 360
/** Keep the workspace chip secondary to the adjacent Agent preset on narrow rows. */
export const COMPOSER_WORKSPACE_MAX_WIDTH_PX = 220

const inlineCardOverrides = getInlineCardOverrides()
const inlineDensityCards = new Set()

/** Resolve host `window` dynamically so test fixtures can swap globals. */
export function hostWindow() {
  return typeof globalThis.window !== 'undefined' ? globalThis.window : undefined
}

/** Resolve host `document` dynamically so test fixtures can swap globals. */
export function hostDocument() {
  return typeof globalThis.document !== 'undefined' ? globalThis.document : hostWindow()?.document
}

/**
 * Density from a live width (px). Pure, unit-testable.
 * @param {number} px
 * @returns {string} one of `full` | `short` | `icon`
 */
export function composerDensityForWidth(px) {
  const width = Number.isFinite(Number(px)) ? Number(px) : 0
  if (width >= COMPOSER_COMPACT_FULL_MIN_PX) return COMPOSER_COMPACT_DENSITY.full
  if (width >= COMPOSER_COMPACT_SHORT_MIN_PX) return COMPOSER_COMPACT_DENSITY.short
  return COMPOSER_COMPACT_DENSITY.icon
}

/**
 * Find the width probe for density: prefer the composer card, then the seat,
 * then the conversation column/scroll body.
 * @param {Document | undefined} doc
 * @returns {Element | null}
 */
export function findComposerTarget(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  const card = doc.querySelector('[data-composer-card]')
  if (card) return card
  const seat = doc.querySelector('[data-composer-seat]')
  if (seat) return seat
  const conversation = doc.querySelector('[data-conversation-scroll], [class*="centerCol"]')
  return conversation || null
}

/**
 * Measure rendered box width for an element, or null when unavailable.
 * @param {Element | null | undefined} el
 * @returns {number | null}
 */
export function measureWidth(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null
  const width = el.getBoundingClientRect().width
  return typeof width === 'number' && Number.isFinite(width) ? width : null
}

/**
 * Dock the hero seats row to the live composer-card box (fullscreen fix).
 * Writes CSS vars consumed by COMPOSER_COMPACT_CSS B5.
 * @param {Document | undefined} [doc]
 */
export function syncHeroWorkspaceRowToCard(doc = hostDocument()) {
  const root = doc?.documentElement
  if (!root?.style?.setProperty) return
  const card = doc?.querySelector?.('[data-composer-card]')
  const center = doc?.querySelector?.('[class*="centerCol"], [data-slot="conversation"]')
  if (!card || typeof card.getBoundingClientRect !== 'function') {
    try {
      root.style.removeProperty('--omnimux-composer-card-width')
      root.style.removeProperty('--omnimux-composer-card-offset')
    } catch { /* ignore */ }
    return
  }
  const cardBox = card.getBoundingClientRect()
  const centerBox = center && typeof center.getBoundingClientRect === 'function'
    ? center.getBoundingClientRect()
    : null
  const width = Math.round(cardBox.width)
  if (!(width > 0)) return
  // Offset of the card inside the conversation column (not the viewport).
  const offset = centerBox
    ? Math.max(0, Math.round(cardBox.left - centerBox.left))
    : Math.round(cardBox.left)
  root.style.setProperty('--omnimux-composer-card-width', `${width}px`)
  root.style.setProperty('--omnimux-composer-card-offset', `${offset}px`)
}

/** Card-local temporary width; saved user preference and message width are untouched. */
export function syncInlineComposerWidths(doc = hostDocument(), changedCards = null) {
  const win = doc?.defaultView
  if (!win?.getComputedStyle || !doc?.querySelectorAll) return
  const includes = card => !changedCards || changedCards.has(card)
  for (const card of inlineDensityCards) {
    if (!card.isConnected || !card.querySelector('[data-omx-quick-shortcut-controls]')) {
      card.removeAttribute(INLINE_DENSITY)
      inlineDensityCards.delete(card)
    }
  }
  for (const [card, saved] of inlineCardOverrides) {
    if (!includes(card) && card.isConnected && card.querySelector('[data-omx-quick-shortcut-controls]')) continue
    restoreInlineCard(card, saved)
    if (!card.isConnected || !card.querySelector('[data-omx-quick-shortcut-controls]')) inlineCardOverrides.delete(card)
  }
  const cards = []
  for (const controls of doc.querySelectorAll('[data-omx-quick-shortcut-controls]')) {
    const card = controls.closest('[data-composer-card]')
    if (card?.isConnected && includes(card)) {
      inlineDensityCards.add(card)
      card.setAttribute(INLINE_DENSITY, 'full')
    }
  }
  for (const controls of doc.querySelectorAll('[data-omx-quick-shortcut-controls]')) {
    const card = controls.closest('[data-composer-card]')
    const row = card?.querySelector(':scope > [class*="row"]:has(> [class*="tools"])')
    const seat = card?.closest('[data-composer-seat]')
    if (!card || !includes(card) || !row || !seat || !card.getBoundingClientRect().width) continue
    const docked = Boolean(card.closest('[data-omnimux-starter-host][data-omnimux-dock-open]'))
    if (docked) releaseInlineComposerGeometry(card)
    else if (!inlineCardOverrides.has(card)) {
      inlineCardOverrides.set(card, INLINE_GEOMETRY_PROPERTIES.map((name) => [name, card.style.getPropertyValue(name), card.style.getPropertyPriority(name)]))
    }
    const original = card.getBoundingClientRect()
    const seatBox = seat.getBoundingClientRect()
    const column = card.closest('[data-conversation-scroll], [class*="centerCol"]')
    const columnBox = column?.getBoundingClientRect() || seatBox
    const css = win.getComputedStyle(card)
    const seatCss = win.getComputedStyle(seat)
    const clearance = parseFloat(css.getPropertyValue('--dsh-composer-side-clearance')) || 16
    const left = Math.max(seatBox.left + (parseFloat(seatCss.paddingLeft) || 0), columnBox.left) + clearance
    const right = Math.min(seatBox.right - (parseFloat(seatCss.paddingRight) || 0), columnBox.right) - clearance
    const available = Math.max(0, right - left)
    if (!available) continue
    const padding = (parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0)
      + (parseFloat(css.borderLeftWidth) || 0) + (parseFloat(css.borderRightWidth) || 0)
    const needed = Math.ceil(inlineContentWidth(row, win) + padding)
    const target = docked ? original.width : Math.min(available, Math.max(original.width, needed))
    cards.push({ card, row, padding, needed, target, docked, position: css.position,
      originalLeft: parseFloat(css.left) || 0, centeredLeft: left + (available - target) / 2 })
  }
  // Commit widths together before reading their resulting auto-margin positions.
  for (const item of cards) {
    const { card, target, docked, needed } = item
    if (!docked) {
      card.style.setProperty('width', `${target}px`, 'important')
      card.style.setProperty('max-width', `${target}px`, 'important')
      card.style.setProperty('margin-left', 'auto', 'important')
      card.style.setProperty('margin-right', 'auto', 'important')
    }
    if (needed > target + 1) card.setAttribute(INLINE_DENSITY, 'short')
  }
  const updates = cards.map(item => ({ ...item,
    offset: !item.docked && item.position === 'relative'
      ? item.centeredLeft - item.card.getBoundingClientRect().left + item.originalLeft : item.centeredLeft,
    icon: item.needed > item.target + 1 && inlineContentWidth(item.row, win) + item.padding > item.target + 1,
  }))
  for (const { card, docked, position, offset, icon } of updates) {
    if (!docked && (position === 'fixed' || position === 'relative')) card.style.setProperty('left', `${offset}px`, 'important')
    if (icon) card.setAttribute(INLINE_DENSITY, 'icon')
  }
}

const PERMISSION_TRIGGER_SELECTOR = [
  '[data-composer-card] [data-slot="conversation.input.permission"] button',
  '[data-composer-card] [class*="modes"] button[aria-haspopup="menu"]',
].join(', ')
const PERMISSION_TITLE_OWNER_ATTR = 'data-omnimux-perm-title'
const PERMISSION_RISK_ATTR = 'data-omnimux-permission-risk'
const FULL_ACCESS_PATH_FRAGMENT = 'M8 4.5V10'
const FULL_ACCESS_LABEL_RE = /完全权限|Full access|フルアクセス|Acceso completo|Accès complet|Voller Zugriff|Vollzugriff|Полный доступ|Acesso total/i

/**
 * Keep the native permission menu trigger tooltip and high-risk semantic state
 * in sync without overwriting upstream descriptions (e.g. Auto review).
 * Strictly scoped to menu-popup buttons so PlanChip stays untouched.
 * @param {Document | undefined} [doc]
 */
export function syncPermissionTriggerChrome(doc = hostDocument()) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return
  const buttons = doc.querySelectorAll(PERMISSION_TRIGGER_SELECTOR)
  for (const btn of buttons) {
    if (!btn || typeof btn.getAttribute !== 'function') continue
    const ariaLabel = (btn.getAttribute('aria-label') || '').trim()
    const currentTitle = btn.getAttribute('title')
    const ownedTitle = btn.getAttribute(PERMISSION_TITLE_OWNER_ATTR)
    const ownsTitle = ownedTitle !== null && currentTitle === ownedTitle
    if (ariaLabel) {
      if (currentTitle === null || currentTitle === '' || ownsTitle) {
        if (currentTitle !== ariaLabel) btn.setAttribute('title', ariaLabel)
        if (ownedTitle !== ariaLabel) btn.setAttribute(PERMISSION_TITLE_OWNER_ATTR, ariaLabel)
      } else if (ownedTitle !== null) {
        btn.removeAttribute(PERMISSION_TITLE_OWNER_ATTR)
      }
    } else if (ownsTitle) {
      btn.removeAttribute('title')
      btn.removeAttribute(PERMISSION_TITLE_OWNER_ATTR)
    }
    const hasFullAccessGlyph = typeof btn.querySelector === 'function'
      && btn.querySelector(`svg path[d*="${FULL_ACCESS_PATH_FRAGMENT}"]`) !== null
    const isHighRisk = hasFullAccessGlyph || (ariaLabel !== '' && FULL_ACCESS_LABEL_RE.test(ariaLabel))
    const currentRisk = btn.getAttribute(PERMISSION_RISK_ATTR)
    if (isHighRisk) {
      if (currentRisk !== 'high') btn.setAttribute(PERMISSION_RISK_ATTR, 'high')
    } else if (currentRisk !== null) {
      btn.removeAttribute(PERMISSION_RISK_ATTR)
    }
  }
}

/**
 * Write the density attribute on `<html>` based on the current probe width.
 * Also keeps the hero seats row docked to the composer card and refreshes
 * permission trigger chrome.
 * @param {Document | undefined} [doc]
 * @param {Set<Element> | null} [changedCards]
 */
export function applyComposerDensity(doc = hostDocument(), changedCards = null) {
  syncInlineComposerWidths(doc, changedCards)
  syncPermissionTriggerChrome(doc)
  const root = doc?.documentElement
  if (!root || typeof root.setAttribute !== 'function') return
  const target = findComposerTarget(doc)
  const width = target ? measureWidth(target) : null
  if (width == null) {
    if (typeof root.removeAttribute === 'function') root.removeAttribute(COMPOSER_COMPACT_ATTR)
  } else {
    root.setAttribute(COMPOSER_COMPACT_ATTR, composerDensityForWidth(width))
  }
  syncModelButtonCompact(doc, changedCards, COMPOSER_COMPACT_SHORT_MIN_PX)
  syncHeroWorkspaceRowToCard(doc)
}

/** Restore temporarily widened inline cards and remove inline density markers. */
export function resetInlineComposerWidths(doc = hostDocument()) {
  for (const [card, saved] of inlineCardOverrides) restoreInlineCard(card, saved)
  inlineCardOverrides.clear()
  for (const card of inlineDensityCards) card.removeAttribute(INLINE_DENSITY)
  inlineDensityCards.clear()
  resetModelButtonCompactState(doc)
}
