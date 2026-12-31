/**
 * Opens the host Settings surface via the nav-rail callback seam when mounted,
 * falling back to direct settings triggers in the DOM.
 */
export function openHostSettings(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false
  if (typeof win.__omnimuxOpenSettings === 'function') {
    win.__omnimuxOpenSettings()
    return true
  }
  const doc = win.document
  const trigger = doc?.querySelector?.(
    '[data-omnimux-rail-item="settings"], [data-settings-trigger], [aria-label*="设置"], [aria-label*="Settings"]',
  )
  if (trigger && typeof trigger.click === 'function') {
    trigger.click()
    return true
  }
  return false
}
