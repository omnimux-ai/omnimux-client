export const COMPOSER_COMPACT_ATTR = 'data-omnimux-composer-density'
export const INLINE_DENSITY = 'data-omnimux-inline-density'
export const INLINE_GEOMETRY_PROPERTIES = Object.freeze(['width', 'max-width', 'margin-left', 'margin-right', 'left'])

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
