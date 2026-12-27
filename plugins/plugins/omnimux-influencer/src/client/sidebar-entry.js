import { createWorkbenchSidebarEntry } from 'dsh-ui-kit/sidebar-entry'

export const INFLUENCER_ENTRY_ID = 'omnimux-influencer'
export const INFLUENCER_TAB_ID = 'omnimux-influencer:workbench'
export const INFLUENCER_EXPLORE_ITEM_ID = 'influencer'
export const INFLUENCER_ENTRY_RANK = 7

export const INFLUENCER_SIDEBAR_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><circle cx="7.5" cy="5.5" r="2.5"/><path d="M3 13.2a4.6 4.6 0 0 1 9 0"/><path d="M12.8 2.2v3M11.3 3.7h3"/></svg>'

function resolveLabel(t) {
  if (typeof t === 'function') {
    const val = t('nav')
    if (val && val !== 'nav') return val
  }
  return '角色工作台（内测版）'
}

export function createInfluencerSidebarEntry(t, locale) {
  return createWorkbenchSidebarEntry({
    id: INFLUENCER_ENTRY_ID,
    rank: INFLUENCER_ENTRY_RANK,
    tabId: INFLUENCER_TAB_ID,
    label: () => resolveLabel(t),
    title: () => resolveLabel(t),
    iconSvg: INFLUENCER_SIDEBAR_ICON_SVG,
    customClassName: 'omnimux-influencer-entry',
    datasetKey: 'data-omnimux-influencer-entry',
    titleAttr: true,
    access: 'local',
    locale,
  })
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
      id: INFLUENCER_EXPLORE_ITEM_ID,
      label: resolveLabel(t),
      iconSvg: INFLUENCER_SIDEBAR_ICON_SVG,
      tabId: INFLUENCER_TAB_ID,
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

  const unsubLocale = typeof locale?.subscribe === 'function'
    ? locale.subscribe(() => {
        if (!disposed) tryRegister()
      })
    : () => {}

  return () => {
    disposed = true
    cleanupWait()
    try {
      unsubLocale()
    } catch (err) {
      console.warn('omnimux-influencer: unsubLocale error', err?.message)
    }
    if (unregister) {
      try {
        unregister()
      } catch (err) {
        console.warn('omnimux-influencer: unregister explore item error', err?.message)
      }
      unregister = null
    }
  }
}

export function mountSidebarEntry(_stage, t, locale) {
  const disposeMore = registerMoreMenuEntry(t, locale)
  const disposeConverged = createInfluencerSidebarEntry(t, locale)
  return () => {
    disposeMore?.()
    disposeConverged?.()
  }
}
