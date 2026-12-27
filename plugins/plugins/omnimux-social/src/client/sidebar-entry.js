import { createWorkbenchSidebarEntry } from 'dsh-ui-kit/sidebar-entry'
import { ENTRY_SELECTOR, EXPLORE_ITEM_ID, SOCIAL_ICON_SVG, SOCIAL_TAB_ID } from './nav-constants.js'

export { ENTRY_SELECTOR, EXPLORE_ITEM_ID, SOCIAL_ICON_SVG, SOCIAL_TAB_ID }

function resolveTitle(t) {
  if (typeof t === 'function') {
    const val = t('nav')
    if (val && val !== 'nav') return val
  }
  return '社媒运营（内测版）'
}

export function registerMoreMenuEntry(t, locale) {
  if (typeof window === 'undefined') return () => {}
  let unregister = null
  let disposed = false
  let timer = null

  const tryRegister = () => {
    if (disposed) return true
    const sidebar = window.__omnimuxSidebar
    if (!sidebar || typeof sidebar.registerExploreItem !== 'function') return false
    const off = sidebar.registerExploreItem({
      id: EXPLORE_ITEM_ID,
      entryId: 'omnimux-social-entry',
      pluginId: 'omnimux-social',
      label: resolveTitle(t),
      iconSvg: SOCIAL_ICON_SVG,
      tabId: SOCIAL_TAB_ID,
    })
    unregister = typeof off === 'function' ? off : () => {}
    return true
  }

  const onReady = () => {
    if (tryRegister()) cleanupWait()
  }
  const cleanupWait = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('omnimux:sidebar-ready', onReady)
    }
  }
  if (!tryRegister()) {
    const started = Date.now()
    let delayMs = 100
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('omnimux:sidebar-ready', onReady)
    }
    const tick = () => {
      timer = null
      if (tryRegister() || Date.now() - started > 8000) {
        cleanupWait()
        return
      }
      timer = setTimeout(tick, delayMs)
      delayMs = Math.min(delayMs * 2, 800)
    }
    timer = setTimeout(tick, delayMs)
  }

  const unsubscribeLocale = typeof locale?.subscribe === 'function'
    ? locale.subscribe(() => {
        if (!disposed) tryRegister()
      })
    : () => {}

  return () => {
    disposed = true
    cleanupWait()
    unsubscribeLocale()
    if (unregister) {
      unregister()
      unregister = null
    }
  }
}

export function mountSidebarEntry(_stage, t, locale) {
  const disposeMore = registerMoreMenuEntry(t, locale)
  const disposeConverged = createWorkbenchSidebarEntry({
    id: 'omnimux-social',
    rank: 6.4,
    tabId: SOCIAL_TAB_ID,
    label: () => resolveTitle(t),
    iconSvg: SOCIAL_ICON_SVG,
    locale,
    access: 'local',
    customClassName: 'omnimux-social-entry',
    datasetKey: 'data-omnimux-social-entry',
  })
  return () => {
    disposeMore?.()
    disposeConverged?.()
  }
}
