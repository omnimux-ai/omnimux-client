import {
  DESKTOP_SETTINGS_TAB_RE,
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
  OFFICIAL_PANEL_IDS,
  REMOTE_CONTROL_BUNDLE_NAME,
  REMOTE_CONTROL_BUTTON_SELECTOR,
  UPDATE_PILL_SELECTOR,
} from './nav-rail-constants.js'
import {
  parsePanelPinId,
  readPinnedMoreIds,
  resolveOfficialPanelMeta,
} from './nav-rail-pins.js'
import {
  activateExploreItem,
  resolveExploreMenuItems,
} from './sidebar-coordinator.js'
import {
  MORE_MENU_SELECTOR,
  RIGHTBAR_GUIDE_MORE_MENU_SELECTOR,
  isRightbarGuideMoreMenu,
} from './sidebar-panel-chrome.js'
import { triggerClick } from './sidebar-toggle-topbar.js'
import {
  getWorkbenchLayout,
  getWorkbenchPluginNavigation,
  hostDocument,
} from './workbench/host-adapter.js'
import { HOME_SCOPED_MAIN_PANELS } from './workbench/sidebar-activation.js'
import {
  releaseCurrentProductStage,
  withForcedWorkbenchFocus,
} from './workbench/sidebar-controller.js'

export function resolveDoc(doc) {
  return doc || hostDocument()
}

/**
 * 判断当前是否处于首启引导态：仅存在显式引导标记，或 #root[inert] 且尚未挂载工作区与模态框时隐藏固定轨。
 * Agents Anywhere（远程控制）与设置弹窗等业务模态也会标记 #root[inert]，不得误判为引导。
 * @param {Document | null | undefined} doc
 * @returns {boolean}
 */
export function isNavRailOnboardingActive(doc) {
  if (!doc) return false
  try {
    if (doc.querySelector?.('[data-omnimux-runtime-guide], [data-omnimux-native-runtime], [data-desktop-onboarding-surface]')) {
      return true
    }
    const rootEl = typeof doc.getElementById === 'function' ? doc.getElementById('root') : null
    const rootInert = Boolean(
      rootEl && (rootEl.inert === true || (typeof rootEl.hasAttribute === 'function' && rootEl.hasAttribute('inert'))),
    )
    if (!rootInert) return false
    if (doc.querySelector?.('[role="dialog"], [data-shortcut-modal]')) return false
    if (doc.querySelector?.('[data-pane="sidebar"], [class*="sidebarCol"], .dshDesktopSidebarSurface')) return false
    return true
  } catch (error) {
    console.debug('[omnimux-nav-rail] onboarding check failed', error)
    return false
  }
}

export function readOfficialGlobalPanelId(doc) {
  try {
    const layout = getWorkbenchLayout()
    if (typeof layout?.panelInfo?.getSnapshot === 'function') {
      const info = layout.panelInfo.getSnapshot()
      if (info && typeof info === 'object' && 'activePanelId' in info) {
        const panelId = typeof info.activePanelId === 'string' ? info.activePanelId.trim() : ''
        return panelId && panelId !== 'conversation' && !HOME_SCOPED_MAIN_PANELS.has(panelId) ? panelId : null
      }
    }
    const snap = layout?.getSnapshot?.()
    if (typeof snap?.activePanel === 'string' && OFFICIAL_PANEL_IDS.includes(snap.activePanel)) {
      return snap.activePanel
    }
    if (typeof snap?.panelId === 'string' && OFFICIAL_PANEL_IDS.includes(snap.panelId)) {
      return snap.panelId
    }
    if (typeof snap?.mainPanel === 'string' && OFFICIAL_PANEL_IDS.includes(snap.mainPanel)) {
      return snap.mainPanel
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] read layout snapshot for activePanel failed', error)
  }
  try {
    const activePanelEl = doc?.querySelector?.('[data-global-panel]:not([hidden])')
    const attrPanel = activePanelEl?.getAttribute?.('data-global-panel')
    const attrPanelId = activePanelEl?.getAttribute?.('data-panel-id')
    if (
      (typeof attrPanel === 'string' && HOME_SCOPED_MAIN_PANELS.has(attrPanel.trim()))
      || (typeof attrPanelId === 'string' && HOME_SCOPED_MAIN_PANELS.has(attrPanelId.trim()))
    ) {
      return null
    }
    if (typeof attrPanel === 'string' && OFFICIAL_PANEL_IDS.includes(attrPanel)) {
      return attrPanel
    }
    const activeRow = doc?.querySelector?.(
      '[class*="panelList"] [class*="panelEntryActive"] [class*="panelRow"], [class*="panelList"] [class*="panelRow"][class*="panelActive"]',
    )
    if (activeRow) {
      const entryHost = activeRow.closest?.('[data-entry], [data-panel-id]')
      const entryId = entryHost?.getAttribute?.('data-entry') || entryHost?.getAttribute?.('data-panel-id')
      if (typeof entryId === 'string' && HOME_SCOPED_MAIN_PANELS.has(entryId.trim())) {
        return null
      }
      if (typeof entryId === 'string' && OFFICIAL_PANEL_IDS.includes(entryId)) {
        return entryId
      }
      const label = String(activeRow.getAttribute?.('aria-label') || activeRow.textContent || '').trim()
      if (/^(插件|Plugins)$/i.test(label)) return 'plugins'
      if (/^(自动化任务|自动化|Schedules|Automations)$/i.test(label)) return 'schedules'
    }
    if (activePanelEl && attrPanel !== 'false') {
      return 'global-panel'
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] read DOM official panel state failed', error)
  }
  return null
}

export function resolvePinnedRailEntries(doc, exploreItems = resolveExploreMenuItems()) {
  const pinnedIds = readPinnedMoreIds()
  if (pinnedIds.length === 0) return []
  const layout = getWorkbenchLayout()
  const hasSelectPanel = typeof layout?.selectPanel === 'function'
  const hasPanelList = Boolean(doc?.querySelector?.('nav[class*="panelList"]'))
  const byId = new Map()
  for (const item of exploreItems) {
    if (item?.id) byId.set(item.id, item)
  }
  const resolved = []
  for (const pinId of pinnedIds) {
    const panelId = parsePanelPinId(pinId)
    if (panelId) {
      if (!OFFICIAL_PANEL_IDS.includes(panelId)) continue
      const meta = resolveOfficialPanelMeta(panelId, doc)
      if (!meta.remembered && !meta.inDom && !hasPanelList && !hasSelectPanel) continue
      resolved.push({ pinId, kind: 'panel', panelId, label: meta.label, iconSvg: meta.iconSvg })
      continue
    }
    const item = byId.get(pinId)
    if (!item) continue
    resolved.push({ pinId, kind: 'explore', item, label: item.label, iconSvg: item.iconSvg || '' })
  }
  return resolved
}

export function findOfficialPanelTrigger(doc, panelId) {
  if (!doc?.querySelector) return null
  const byData = doc.querySelector(
    `nav[class*="panelList"] [data-entry="${panelId}"] [class*="panelRow"], nav[class*="panelList"] [data-panel-id="${panelId}"] [class*="panelRow"]`,
  )
  if (byData) return byData
  const rows = doc.querySelectorAll?.('nav[class*="panelList"] [class*="panelRow"]:not([aria-haspopup="menu"])') || []
  const labelRe = panelId === 'schedules'
    ? /^(自动化任务|自动化|Schedules|Automations)$/i
    : /^(插件|Plugins)$/i
  for (const row of rows) {
    const text = String(row.getAttribute?.('aria-label') || row.textContent || '').trim()
    if (labelRe.test(text)) return row
  }
  return null
}

export function activatePinnedShortcut(doc, entry) {
  if (!entry) return false
  if (entry.kind === 'panel') {
    try {
      const layout = getWorkbenchLayout()
      if (typeof layout?.selectPanel === 'function') {
        layout.selectPanel(entry.panelId)
        return true
      }
    } catch (error) {
      console.debug('[omnimux-nav-rail] selectPanel on pinned shortcut failed', error)
    }
    const row = findOfficialPanelTrigger(doc, entry.panelId)
    if (row) {
      triggerClick(row)
      return true
    }
    return false
  }
  return withForcedWorkbenchFocus('gui', () => {
    activateExploreItem(entry.item)
    return true
  })
}

function isSettingsTrigger(button) {
  // Narrow layouts render the same sidebar settings slots inside a navigation dialog.
  return button && !button.closest('[role="dialog"]:not([data-shortcut-modal="sidebar"])')
}

export function findDirectSettingsTrigger(doc) {
  for (const slot of doc.querySelectorAll('[data-slot="settings.trigger"]')) {
    const button = slot.closest('button')
    if (isSettingsTrigger(button)) return button
  }
  return Array.from(doc.querySelectorAll('[data-slot="sidebar.settings"] button'))
    .find((button) => isSettingsTrigger(button) && !button.closest('[data-slot="settings.launcher"]')) ?? null
}

export function findSettingsLauncherTrigger(doc) {
  return Array.from(doc.querySelectorAll('[data-slot="settings.launcher"] button'))
    .find(isSettingsTrigger) ?? null
}

export function findAccountMenuElement(doc) {
  const menus = doc?.querySelectorAll?.('[role="menu"]') || []
  for (const menu of menus) {
    if (menu.id === NAV_RAIL_MORE_FALLBACK_ID || menu.id === NAV_RAIL_PIN_CONTEXT_MENU_ID) continue
    if (menu.closest?.(`#${NAV_RAIL_MORE_FALLBACK_ID}`) || menu.closest?.(`#${NAV_RAIL_PIN_CONTEXT_MENU_ID}`)) continue
    if (menu.matches?.(MORE_MENU_SELECTOR) || menu.closest?.(MORE_MENU_SELECTOR)) continue
    if (isRightbarGuideMoreMenu(menu) || menu.closest?.(RIGHTBAR_GUIDE_MORE_MENU_SELECTOR)) continue
    return menu
  }
  return null
}

export function findRemoteControlTrigger(doc) {
  const candidates = doc?.querySelectorAll?.(REMOTE_CONTROL_BUTTON_SELECTOR) || []
  for (const btn of candidates) {
    if (isSettingsTrigger(btn)) return btn
  }
  const byPlugin = doc?.querySelectorAll?.(
    `[data-slot="sidebar.footer.action"] [data-plugin="${REMOTE_CONTROL_BUNDLE_NAME}"] button`,
  ) || []
  for (const btn of byPlugin) {
    if (isSettingsTrigger(btn)) return btn
  }
  return Array.from(doc?.querySelectorAll?.('[data-slot="sidebar.footer.action"] button') || [])
    .find((btn) => isSettingsTrigger(btn) && /远程控制|Remote Control|Mobile connection|手机连接|Agents Anywhere/i.test(
      `${btn.getAttribute?.('aria-label') || ''} ${btn.textContent || ''}`,
    ))
    || null
}

export function findOfficialMoreTrigger(doc) {
  const candidates = doc?.querySelectorAll?.('[class*="panelList"] [class*="moreAnchor"] button[aria-haspopup="menu"], [class*="moreAnchor"] button[aria-haspopup="menu"]') || []
  for (const el of candidates) {
    if (!el.closest?.(`#${NAV_RAIL_ID}, [data-sidebar-right-guide], [data-sidebar-right-panel], [data-sidebar-right-session]`)) return el
  }
  return null
}

export function selectDesktopUpdatesSettingsTab(doc) {
  const dialog = doc.querySelector('[data-shortcut-modal="settings"]')
  if (!dialog) return false
  const desktopBtn = Array.from(dialog.querySelectorAll('nav button'))
    .find((btn) => DESKTOP_SETTINGS_TAB_RE.test(String(btn.textContent || '').trim()))
  if (desktopBtn) {
    triggerClick(desktopBtn)
    return true
  }
  return false
}

export function openRemoteControlPluginsEntry(doc, onBeforeNavigate) {
  try {
    const pluginNav = getWorkbenchPluginNavigation()?.()
    if (typeof pluginNav?.openBundle === 'function') {
      pluginNav.openBundle(REMOTE_CONTROL_BUNDLE_NAME)
      onBeforeNavigate?.()
      releaseCurrentProductStage()
      return true
    }
  } catch (error) {
    console.debug('[omnimux-nav-rail] pluginNavigation.openBundle failed for remote control', error)
  }
  const layout = getWorkbenchLayout()
  if (typeof layout?.selectPanel === 'function') {
    try {
      layout.selectPanel('plugins')
      onBeforeNavigate?.()
      releaseCurrentProductStage()
      return true
    } catch (error) {
      console.debug('[omnimux-nav-rail] layout.selectPanel("plugins") failed for remote control', error)
    }
  }
  const pluginsRow = findOfficialPanelTrigger(doc, 'plugins')
  if (pluginsRow) {
    onBeforeNavigate?.()
    releaseCurrentProductStage()
    triggerClick(pluginsRow)
    return true
  }
  return false
}

export function createHostSystemTriggers(doc, win) {
  let updatesWaitCleanup = null
  let settingsAnchorCleanup = null

  const stampAccountSettingsMenuAnchor = () => {
    const menu = findAccountMenuElement(doc)
    if (!menu) return false
    if (menu.getAttribute('data-omnimux-rail-anchored') !== 'settings') {
      menu.setAttribute('data-omnimux-rail-anchored', 'settings')
    }
    return true
  }

  const openUpdates = () => {
    const pill = doc.querySelector(UPDATE_PILL_SELECTOR)
    if (pill) {
      triggerClick(pill)
      return
    }
    if (selectDesktopUpdatesSettingsTab(doc)) return
    const directTrigger = findDirectSettingsTrigger(doc)
    const launcherTrigger = directTrigger ? null : findSettingsLauncherTrigger(doc)
    const trigger = directTrigger || launcherTrigger
    if (!trigger) return
    updatesWaitCleanup?.()
    let menuOpened = Boolean(launcherTrigger)
    const stepThroughLauncher = () => {
      if (selectDesktopUpdatesSettingsTab(doc)) return true
      if (menuOpened) {
        const menu = findAccountMenuElement(doc)
        const entry = menu?.querySelector?.('button[role="menuitem"], [role="menuitem"]')
        if (entry) {
          menuOpened = false
          triggerClick(entry)
          if (selectDesktopUpdatesSettingsTab(doc)) return true
        }
      }
      return false
    }
    const Observer = win?.MutationObserver || globalThis.MutationObserver
    if (typeof Observer === 'function') {
      let done = false
      let timer = null
      const observer = new Observer(() => {
        if (done) return
        if (stepThroughLauncher()) {
          finishWait()
        }
      })
      const finishWait = () => {
        if (done) return
        done = true
        observer.disconnect()
        if (timer !== null) clearTimeout(timer)
        if (updatesWaitCleanup === finishWait) updatesWaitCleanup = null
      }
      updatesWaitCleanup = finishWait
      observer.observe(doc.body, { childList: true, subtree: true })
      timer = setTimeout(finishWait, 4000)
    }
    triggerClick(trigger)
    if (stepThroughLauncher()) {
      updatesWaitCleanup?.()
    }
  }

  const cancelSettingsAnchor = () => {
    settingsAnchorCleanup?.()
  }

  const openSettings = () => {
    const directTrigger = findDirectSettingsTrigger(doc)
    if (directTrigger) {
      triggerClick(directTrigger)
      return
    }
    const launcherTrigger = findSettingsLauncherTrigger(doc)
    if (!launcherTrigger) return
    settingsAnchorCleanup?.()
    const Observer = win?.MutationObserver || globalThis.MutationObserver
    if (typeof Observer === 'function') {
      let timer = null
      const observer = new Observer(() => {
        stampAccountSettingsMenuAnchor()
        if (!findAccountMenuElement(doc) && doc.querySelector('[data-shortcut-modal="settings"]')) {
          finishAnchorWait()
        }
      })
      const finishAnchorWait = () => {
        observer.disconnect()
        if (timer !== null) clearTimeout(timer)
        if (settingsAnchorCleanup === finishAnchorWait) settingsAnchorCleanup = null
      }
      settingsAnchorCleanup = finishAnchorWait
      observer.observe(doc.body, { childList: true, subtree: true })
      timer = setTimeout(finishAnchorWait, 4000)
    }
    triggerClick(launcherTrigger)
    stampAccountSettingsMenuAnchor()
  }

  const dispose = () => {
    updatesWaitCleanup?.()
    settingsAnchorCleanup?.()
  }

  return {
    openUpdates,
    openSettings,
    cancelSettingsAnchor,
    dispose,
  }
}
