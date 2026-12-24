/**
 * Adaptive layout policy for the composer's official model trigger
 * (`conversation.input.model`).
 *
 * Shows an icon + localized fixed label ("模型" / "Model") when the composer
 * card is loose, and collapses to a 28×28 icon-only trigger when either:
 *   1. The card is narrower than `COMPOSER_COMPACT_SHORT_MIN_PX` (460px),
 *      matching the left-side Skill button's `icon` density cut;
 *   2. The quick-shortcut inline density marker is `icon`; or
 *   3. The toolbar row's true unclipped content leaves less than
 *      `MODEL_COMPACT_ENTER_FREE_PX` (24px) of free space.
 *
 * Restoring from compact requires `>= MODEL_COMPACT_EXIT_FREE_PX` (48px) so
 * scrollbar toggles and sub-pixel rounding cannot cause boundary oscillation.
 *
 * Measurement intentionally avoids toggling DOM attributes during layout
 * reads and bypasses `.tools { flex: 1 1 auto; overflow: hidden }` distortion
 * by summing visible descendant widths while honoring finite pixel `max-width`
 * truncation caps.
 */

export const MODEL_COMPACT_ATTR = 'data-omnimux-model-compact'
export const MODEL_TRIGGER_LABEL_VAR = '--omnimux-model-trigger-label'
export const MODEL_COMPACT_HARD_MIN_WIDTH_PX = 460
export const MODEL_COMPACT_ENTER_FREE_PX = 24
export const MODEL_COMPACT_EXIT_FREE_PX = 48
export const MODEL_TRIGGER_SELECTOR = "[class*=\"trailing\"] button[aria-haspopup='menu']:has([class*=\"triggerLabel\"])"

const COMPOSER_ROW_SELECTOR = ':scope > [class*="row"]:has(> [class*="tools"])'
const INLINE_DENSITY_ATTR = 'data-omnimux-inline-density'

/**
 * Closed static dictionary mirroring DSH `ui-model-selection` `menu.model`.
 * Only values from this map are written into the CSS custom property so no
 * untrusted string can ever reach CSS `content`.
 */
const MODEL_TRIGGER_LABELS = Object.freeze({
  zh: '模型',
  en: 'Model',
  ja: 'モデル',
  es: 'Modelo',
  fr: 'Modèle',
  de: 'Modell',
  ru: 'Модель',
  pt: 'Modelo',
})

const managedModelCards = new Set()
const expandedWidthCache = new Map()
let lastSyncedLabel = null

function readActiveLocaleTag(doc) {
  const win = doc?.defaultView
  const localeService = win?.__omnimuxLocale
  const active = typeof localeService?.active === 'string' && localeService.active.trim()
    ? localeService.active
    : (typeof localeService?.getLocale === 'function' ? localeService.getLocale()?.active : '')
  if (typeof active === 'string' && active.trim()) return active.trim()
  const htmlLang = doc?.documentElement?.getAttribute?.('lang') || doc?.documentElement?.lang
  if (typeof htmlLang === 'string' && htmlLang.trim()) return htmlLang.trim()
  const navLang = win?.navigator?.language || (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.language : '')
  return typeof navLang === 'string' ? navLang.trim() : ''
}

/**
 * Resolve the localized fixed button label from the closed static map.
 * @param {Document | undefined} doc
 * @returns {string}
 */
export function resolveModelTriggerLabel(doc) {
  const tag = readActiveLocaleTag(doc).toLowerCase()
  if (!tag) return MODEL_TRIGGER_LABELS.zh
  const primary = tag.split(/[-_]/)[0]
  return MODEL_TRIGGER_LABELS[primary] || MODEL_TRIGGER_LABELS.zh
}

/**
 * Sync `--omnimux-model-trigger-label` on `document.documentElement` when changed.
 * @param {Document | undefined} doc
 * @returns {{ label: string, changed: boolean }}
 */
export function syncModelTriggerLocale(doc) {
  const label = resolveModelTriggerLabel(doc)
  const root = doc?.documentElement
  const cssValue = JSON.stringify(label)
  let changed = label !== lastSyncedLabel
  if (root?.style?.setProperty) {
    const current = root.style.getPropertyValue?.(MODEL_TRIGGER_LABEL_VAR)
    if (current !== cssValue) {
      root.style.setProperty(MODEL_TRIGGER_LABEL_VAR, cssValue)
      changed = true
    }
  }
  if (changed) {
    lastSyncedLabel = label
    expandedWidthCache.clear()
  }
  return { label, changed }
}

/**
 * Conservative expanded-width estimate used only before a loose measurement is
 * cached (e.g., cold start while already narrow).
 * @param {string} label
 * @param {number} [fontSizePx]
 * @returns {number}
 */
export function estimateModelExpandedWidth(label, fontSizePx = 13) {
  const font = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 13
  let textWidth = 0
  for (const ch of String(label || MODEL_TRIGGER_LABELS.zh)) {
    textWidth += ch.charCodeAt(0) > 0x7f ? font : font * 0.62
  }
  // 8px left + 8px right padding + 14px icon + 4px gap + 4px safety margin
  return Math.max(56, Math.ceil(16 + 14 + 4 + textWidth + 4))
}

function parseFinitePx(raw) {
  if (typeof raw !== 'string') return Infinity
  const trimmed = raw.trim()
  if (!trimmed.endsWith('px')) return Infinity
  const value = Number.parseFloat(trimmed)
  return Number.isFinite(value) && value > 0 ? value : Infinity
}

function horizontalEdges(css) {
  return (Number.parseFloat(css.paddingLeft) || 0)
    + (Number.parseFloat(css.paddingRight) || 0)
    + (Number.parseFloat(css.borderLeftWidth) || 0)
    + (Number.parseFloat(css.borderRightWidth) || 0)
}

function isHiddenByStyle(node, win) {
  if (!node || node.hidden) return true
  const css = win.getComputedStyle(node)
  return css.display === 'none'
    || css.visibility === 'collapse'
    || css.position === 'absolute'
    || css.position === 'fixed'
}

function isHiddenInRow(node, row, win) {
  let cursor = node
  while (cursor && cursor !== row) {
    if (isHiddenByStyle(cursor, win)) return true
    cursor = cursor.parentElement
  }
  return Boolean(row && isHiddenByStyle(row, win))
}

/**
 * Locate the official model trigger button inside a composer control row.
 * @param {Element | null | undefined} row
 * @returns {Element | null}
 */
export function findModelTriggerButton(row) {
  if (!row) return null
  if (typeof row.querySelectorAll === 'function') {
    const candidates = row.querySelectorAll('[class*="trailing"] button[aria-haspopup="menu"]')
    for (const btn of candidates) {
      if (btn?.querySelector?.('[class*="triggerLabel"]')) return btn
    }
  }
  if (typeof row.querySelector === 'function') {
    return row.querySelector(MODEL_TRIGGER_SELECTOR) || null
  }
  return null
}

/**
 * Measure the inner width (excluding `row` horizontal padding and border)
 * required by all visible controls on a single line, substituting `modelBtn`
 * with `modelExpandedWidth` so every flex `columnGap` is preserved accurately.
 * @param {Element} row
 * @param {Window} win
 * @param {Element | null} modelBtn
 * @param {number} modelExpandedWidth
 * @returns {number}
 */
export function measureRowRequiredWidth(row, win, modelBtn, modelExpandedWidth) {
  if (!row || !win?.getComputedStyle) return 0

  const measureNode = (node) => {
    if (isHiddenByStyle(node, win)) return 0
    if (node === modelBtn) return modelExpandedWidth

    const css = win.getComputedStyle(node)
    const edge = horizontalEdges(css)
    const maxW = parseFinitePx(css.maxWidth)
    const children = Array.from(node.children || []).filter((child) => !isHiddenByStyle(child, win))
    const isLeaf = !children.length
      || (typeof node.matches === 'function' && node.matches('button, svg, input'))

    if (isLeaf) {
      const rectW = Number(node.getBoundingClientRect?.().width) || 0
      const scrollW = Number(node.scrollWidth) || 0
      const raw = Math.max(rectW, scrollW)
      return Number.isFinite(maxW) ? Math.min(raw, maxW) : raw
    }

    const widths = children.map(measureNode).filter((w) => w > 0)
    if (!widths.length) return 0
    const isFlexRow = String(css.display || '').includes('flex') && css.flexDirection !== 'column'
    const inner = isFlexRow
      ? widths.reduce((sum, w) => sum + w, 0)
        + Math.max(0, widths.length - 1) * (Number.parseFloat(css.columnGap) || 0)
      : Math.max(0, ...widths)
    const total = inner + edge
    return Number.isFinite(maxW) ? Math.min(total, maxW) : total
  }

  const rowCss = win.getComputedStyle(row)
  const children = Array.from(row.children || []).filter((child) => !isHiddenByStyle(child, win))
  const widths = children.map(measureNode).filter((w) => w > 0)
  if (!widths.length) return 0
  return widths.reduce((sum, w) => sum + w, 0)
    + Math.max(0, widths.length - 1) * (Number.parseFloat(rowCss.columnGap) || 0)
}

/**
 * Pure Schmitt-trigger decision for whether the model trigger should collapse
 * to its 28×28 icon form.
 * @param {{
 *   cardWidth: number,
 *   availableRowWidth: number,
 *   requiredRowWidth: number,
 *   inlineDensity?: string | null,
 *   wasCompact?: boolean,
 *   hardMinWidthPx?: number,
 * }} input
 * @returns {{ compact: boolean, freeSpace: number, reason: 'narrow-card' | 'inline-icon' | 'tight-row' | 'hysteresis-hold' | 'loose' }}
 */
export function resolveModelButtonCompact({
  cardWidth,
  availableRowWidth,
  requiredRowWidth,
  inlineDensity = null,
  wasCompact = false,
  hardMinWidthPx = MODEL_COMPACT_HARD_MIN_WIDTH_PX,
}) {
  if (!Number.isFinite(cardWidth) || cardWidth < hardMinWidthPx) {
    return { compact: true, freeSpace: 0, reason: 'narrow-card' }
  }
  if (inlineDensity === 'icon') {
    return { compact: true, freeSpace: 0, reason: 'inline-icon' }
  }
  if (!Number.isFinite(availableRowWidth) || availableRowWidth <= 0 || !Number.isFinite(requiredRowWidth)) {
    return { compact: false, freeSpace: Infinity, reason: 'loose' }
  }
  const freeSpace = availableRowWidth - requiredRowWidth
  if (wasCompact) {
    return freeSpace >= MODEL_COMPACT_EXIT_FREE_PX
      ? { compact: false, freeSpace, reason: 'loose' }
      : { compact: true, freeSpace, reason: 'hysteresis-hold' }
  }
  return freeSpace < MODEL_COMPACT_ENTER_FREE_PX
    ? { compact: true, freeSpace, reason: 'tight-row' }
    : { compact: false, freeSpace, reason: 'loose' }
}

function setCardCompactAttr(card, compact) {
  const hasAttr = card.getAttribute?.(MODEL_COMPACT_ATTR) === 'true'
  if (compact) {
    managedModelCards.add(card)
    if (!hasAttr) card.setAttribute?.(MODEL_COMPACT_ATTR, 'true')
    return
  }
  if (hasAttr) card.removeAttribute?.(MODEL_COMPACT_ATTR)
  managedModelCards.delete(card)
}

/**
 * Evaluate and sync `data-omnimux-model-compact` on each composer card.
 * @param {Document | undefined} doc
 * @param {Set<Element> | null} [changedCards]
 * @param {number} [hardMinWidthPx]
 */
export function syncModelButtonCompact(doc, changedCards = null, hardMinWidthPx = MODEL_COMPACT_HARD_MIN_WIDTH_PX) {
  const win = doc?.defaultView
  if (!win?.getComputedStyle || !doc?.querySelectorAll) return

  for (const card of managedModelCards) {
    if (!card.isConnected) managedModelCards.delete(card)
  }

  const { label, changed: localeChanged } = syncModelTriggerLocale(doc)
  const cards = doc.querySelectorAll('[data-composer-card]')
  for (const card of cards) {
    if (!card?.isConnected) continue
    if (changedCards && !localeChanged && !changedCards.has(card)) continue

    const cardWidth = Number(card.getBoundingClientRect?.().width) || 0
    if (!(cardWidth > 0)) continue

    const row = card.querySelector?.(COMPOSER_ROW_SELECTOR)
    const modelBtn = findModelTriggerButton(row)
    if (!row || !modelBtn || isHiddenInRow(modelBtn, row, win)) {
      setCardCompactAttr(card, false)
      continue
    }

    const wasCompact = card.getAttribute?.(MODEL_COMPACT_ATTR) === 'true'
    const inlineDensity = card.getAttribute?.(INLINE_DENSITY_ATTR) || null
    const btnCss = win.getComputedStyle(modelBtn)
    const fontSizePx = Number.parseFloat(btnCss.fontSize) || 13
    const cacheKey = `${label}|${btnCss.fontSize || '13px'}|${btnCss.fontWeight || '500'}`

    if (!wasCompact && cardWidth >= hardMinWidthPx && inlineDensity !== 'icon') {
      const measuredW = Math.ceil(Number(modelBtn.getBoundingClientRect?.().width) || 0)
      if (measuredW > 36) expandedWidthCache.set(cacheKey, measuredW)
    }

    const modelExpandedWidth = expandedWidthCache.get(cacheKey) || estimateModelExpandedWidth(label, fontSizePx)
    const rowCss = win.getComputedStyle(row)
    const availableRowWidth = (Number(row.getBoundingClientRect?.().width) || 0) - horizontalEdges(rowCss)
    const requiredRowWidth = measureRowRequiredWidth(row, win, modelBtn, modelExpandedWidth)
    const decision = resolveModelButtonCompact({
      cardWidth,
      availableRowWidth,
      requiredRowWidth,
      inlineDensity,
      wasCompact,
      hardMinWidthPx,
    })
    setCardCompactAttr(card, decision.compact)
  }
}

/**
 * Remove compact markers, clear cached measurements, and drop the locale CSS var.
 * @param {Document | undefined} [doc]
 */
export function resetModelButtonCompactState(doc) {
  for (const card of managedModelCards) {
    card.removeAttribute?.(MODEL_COMPACT_ATTR)
  }
  managedModelCards.clear()
  expandedWidthCache.clear()
  lastSyncedLabel = null
  const root = doc?.documentElement
  if (root?.style?.removeProperty) {
    root.style.removeProperty(MODEL_TRIGGER_LABEL_VAR)
  }
}
