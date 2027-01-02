export const COMPOSER_COMPACT_ATTR = 'data-omnimux-composer-density'
export const INLINE_DENSITY = 'data-omnimux-inline-density'
export const INLINE_GEOMETRY_PROPERTIES = Object.freeze(['width', 'max-width', 'margin-left', 'margin-right', 'left'])
export const COMPOSER_MENU_MIN_BELOW_PX = 160

/**
 * Resolve the composer card associated with a trigger, overlay, or card node.
 * Returns null when no composer card is present in scope so standalone callers
 * can fall back to the anchor element's own rect.
 * @param {Element | null | undefined} anchorOrCard
 * @param {Document | null} [doc]
 * @returns {Element | null}
 */
export function resolveComposerCard(anchorOrCard, doc = null) {
  if (!anchorOrCard) return null
  if (typeof anchorOrCard.matches === 'function' && anchorOrCard.matches('[data-composer-card]')) {
    return anchorOrCard
  }
  const direct = typeof anchorOrCard.closest === 'function'
    ? anchorOrCard.closest('[data-composer-card]')
    : null
  if (direct) return direct
  const seat = typeof anchorOrCard.closest === 'function'
    ? anchorOrCard.closest('[data-composer-seat], [data-phase]')
    : null
  const inSeat = seat?.querySelector?.('[data-composer-card]') ?? null
  return inSeat
}

/**
 * True when the composer sits in the top-seated wide home hero rather than
 * docked to the viewport bottom (active session, scrolled sticky dock, or compact split).
 * @param {Element | null | undefined} card
 * @param {Document | null} [doc]
 * @param {Window | null} [win]
 * @returns {boolean}
 */
export function isComposerTopSeated(card, doc = null, win = null) {
  if (!card || typeof card.closest !== 'function') return false
  if (!card.closest('[data-omnimux-starter-host]')) return false
  if (card.closest('[data-omnimux-dock-open]')) return false
  const resolvedDoc = doc || card.ownerDocument || null
  const root = resolvedDoc?.documentElement ?? null
  if (root?.hasAttribute?.('data-omnimux-split-compact')) return false
  const density = root?.getAttribute?.(COMPOSER_COMPACT_ATTR)
  if (density === 'short' || density === 'icon') return false
  const view = win || resolvedDoc?.defaultView || null
  const seat = card.closest('[data-composer-seat]')
  if (seat && typeof view?.getComputedStyle === 'function') {
    const justify = view.getComputedStyle(seat)?.justifyContent
    if (justify === 'flex-end') return false
  }
  return true
}

/**
 * Single source of truth deciding whether a composer-owned menu or popover
 * should open below the composer card.
 * @param {Element | null | undefined} anchorOrCard
 * @param {Window | null} [win]
 * @param {{ minSpaceBelow?: number }} [options]
 * @returns {boolean}
 */
export function shouldOpenComposerMenuBelow(anchorOrCard, win = null, options = {}) {
  const { minSpaceBelow = COMPOSER_MENU_MIN_BELOW_PX } = options || {}
  const doc = anchorOrCard?.ownerDocument || win?.document || (typeof document !== 'undefined' ? document : null)
  const view = win || doc?.defaultView || (typeof window !== 'undefined' ? window : null)
  if (!anchorOrCard || !view) return false
  const card = resolveComposerCard(anchorOrCard, doc) || anchorOrCard
  if ('isConnected' in card && card.isConnected === false) return false
  const rect = typeof card?.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null
  if (!rect || !Number.isFinite(rect.top)) return false
  if (rect.top === 0 && rect.bottom === 0 && (!Number.isFinite(rect.height) || rect.height === 0) && (!Number.isFinite(rect.width) || rect.width === 0)) {
    return false
  }
  const vh = view.innerHeight || doc?.documentElement?.clientHeight || 800
  const bottom = Number.isFinite(rect.bottom)
    ? rect.bottom
    : rect.top + (Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 120)
  const spaceAbove = rect.top
  const spaceBelow = vh - bottom
  if (spaceBelow < minSpaceBelow) return false
  if (isComposerTopSeated(card, doc, view)) return true
  return spaceBelow > spaceAbove
}

/**
 * Compute vertical placement and constrained max-height for a fixed composer popover.
 * @param {Element | null | undefined} anchorOrCard
 * @param {Window | null} [win]
 * @param {{
 *   gap?: number,
 *   edgeMargin?: number,
 *   maxHeight?: number,
 *   minHeight?: number,
 *   minSpaceBelow?: number,
 *   aboveAnchorTop?: number | null,
 *   belowAnchorBottom?: number | null,
 *   measuredHeight?: number,
 * }} [options]
 * @returns {{
 *   placement: 'top' | 'bottom',
 *   top: number | null,
 *   topForHeight?: number,
 *   bottom: number | null,
 *   maxHeight: number,
 *   availAbove: number,
 *   availBelow: number,
 * } | null}
 */
export function computeComposerPopoverVertical(anchorOrCard, win = null, options = {}) {
  const {
    gap = 8,
    edgeMargin = 12,
    maxHeight = 460,
    minHeight = 120,
    minSpaceBelow = COMPOSER_MENU_MIN_BELOW_PX,
    aboveAnchorTop = null,
    belowAnchorBottom = null,
    measuredHeight = 0,
  } = options || {}
  const doc = anchorOrCard?.ownerDocument || win?.document || (typeof document !== 'undefined' ? document : null)
  const view = win || doc?.defaultView || (typeof window !== 'undefined' ? window : null)
  if (!anchorOrCard || !view) return null
  const card = resolveComposerCard(anchorOrCard, doc) || anchorOrCard
  const cardRect = typeof card?.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null
  if (!cardRect || !Number.isFinite(cardRect.top)) return null
  const vh = view.innerHeight || doc?.documentElement?.clientHeight || 768
  const cardBottom = Number.isFinite(cardRect.bottom)
    ? cardRect.bottom
    : cardRect.top + (Number.isFinite(cardRect.height) && cardRect.height > 0 ? cardRect.height : 120)
  const topEdge = aboveAnchorTop ?? cardRect.top
  const bottomEdge = belowAnchorBottom ?? cardBottom
  const availAbove = Math.floor(topEdge - edgeMargin - gap)
  const availBelow = Math.floor(vh - bottomEdge - edgeMargin - gap)
  const preferBelow = shouldOpenComposerMenuBelow(card, view, { minSpaceBelow })

  if (preferBelow || (availAbove < minHeight && availBelow >= minHeight)) {
    const top = Math.max(edgeMargin, Math.round(bottomEdge + gap))
    const availFromTop = Math.max(0, Math.floor(vh - top - edgeMargin))
    return {
      placement: 'bottom',
      top,
      bottom: null,
      maxHeight: Math.min(maxHeight, availFromTop),
      availAbove,
      availBelow,
    }
  }
  if (availAbove < minHeight && availBelow < minHeight) {
    return {
      placement: 'top',
      top: edgeMargin,
      bottom: null,
      maxHeight: Math.min(maxHeight, Math.max(0, vh - edgeMargin * 2)),
      availAbove,
      availBelow,
    }
  }
  const resolvedMaxHeight = Math.min(maxHeight, Math.max(minHeight, availAbove))
  const effHeight = measuredHeight > 0 ? Math.min(measuredHeight, resolvedMaxHeight) : resolvedMaxHeight
  return {
    placement: 'top',
    top: null,
    topForHeight: Math.max(edgeMargin, Math.round(topEdge - gap - effHeight)),
    bottom: Math.max(edgeMargin, Math.round(vh - topEdge + gap)),
    maxHeight: resolvedMaxHeight,
    availAbove,
    availBelow,
  }
}

const OVERRIDES_SYMBOL = Symbol.for('omnimux.composerInlineCardOverrides')

/**
 * Shared override map across bundles (omnimux composer-compact and omnimux-inspiration docking)
 * so restoring temporary inline card geometry always operates on one Map instance.
 * @returns {Map<Element, Array<[string, string, string]>>}
 */
export function getInlineCardOverrides() {
  if (!globalThis[OVERRIDES_SYMBOL]) {
    globalThis[OVERRIDES_SYMBOL] = new Map()
  }
  return globalThis[OVERRIDES_SYMBOL]
}

export function restoreInlineCard(card, saved) {
  for (const [name, value, priority] of saved) {
    if (value) card.style.setProperty(name, value, priority)
    else card.style.removeProperty(name)
  }
  card.removeAttribute(INLINE_DENSITY)
}

/** Intrinsic single-row demand excludes floating menus and hidden descendants. */
export function inlineContentWidth(node, win) {
  const css = win.getComputedStyle(node)
  if (css.display === 'none' || css.position === 'absolute' || css.position === 'fixed') return 0
  const children = Array.from(node.children).filter((child) => {
    const style = win.getComputedStyle(child)
    return style.display !== 'none' && !['absolute', 'fixed'].includes(style.position)
  })
  const edge = (parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0)
    + (parseFloat(css.borderLeftWidth) || 0) + (parseFloat(css.borderRightWidth) || 0)
  if (!children.length || node.matches('button, svg, input')) return Math.max(node.getBoundingClientRect().width, node.scrollWidth || 0)
  const widths = children.map((child) => inlineContentWidth(child, win))
  if (css.display.includes('flex') && css.flexDirection !== 'column') {
    return widths.reduce((sum, value) => sum + value, 0) + Math.max(0, children.length - 1) * (parseFloat(css.columnGap) || 0) + edge
  }
  return Math.max(0, ...widths) + edge
}

/** Release temporary inline geometry before the dock owner measures its card. */
export function releaseInlineComposerGeometry(card) {
  const overrides = getInlineCardOverrides()
  const saved = overrides.get(card)
  if (saved) {
    restoreInlineCard(card, saved)
    overrides.delete(card)
  }
}

/** Intrinsic full-label demand; the caller retains ownership of dock geometry. */
export function measureInlineComposerDemand(card) {
  const win = card?.ownerDocument?.defaultView
  const row = card?.querySelector(':scope > [class*="row"]:has(> [class*="tools"])')
  if (!win || !row || !card.querySelector('[data-omx-quick-shortcut-controls]') || !card.getBoundingClientRect().width) return 0
  const previous = card.getAttribute(INLINE_DENSITY)
  card.setAttribute(INLINE_DENSITY, 'full')
  try {
    const css = win.getComputedStyle(card)
    return Math.ceil(inlineContentWidth(row, win) + ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, key) => sum + (parseFloat(css[key]) || 0), 0))
  } finally {
    if (previous === null) card.removeAttribute(INLINE_DENSITY)
    else card.setAttribute(INLINE_DENSITY, previous)
  }
}
