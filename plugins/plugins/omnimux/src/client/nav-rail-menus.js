import {
  NAV_RAIL_BOTTOM_ITEMS,
  NAV_RAIL_ID,
  NAV_RAIL_MORE_FALLBACK_ID,
  NAV_RAIL_PIN_CONTEXT_MENU_ID,
  NAV_RAIL_TOP_ITEMS,
} from './nav-rail-constants.js'
import {
  PIN_FILL_ICON_SVG,
  PIN_OUTLINE_ICON_SVG,
  readPinnedMoreIds,
  setPinnedMoreItem,
  togglePinnedMoreItem,
} from './nav-rail-pins.js'
import {
  ALPHA_DESCRIPTION,
  activateExploreItem,
  isAlphaEntry,
  resolveExploreMenuItems,
} from './sidebar-coordinator.js'
import { requestRailActivationSync } from './workbench/sidebar-activation.js'
import { withForcedWorkbenchFocus } from './workbench/sidebar-controller.js'

const EN_RAIL_LABELS = {
  '首页': 'Home',
  '项目': 'Projects',
  '技能专家': 'Skills & Experts',
  '资产库': 'Assets',
  '灵感社区': 'Community',
  '更新': 'Updates',
  '设置': 'Settings',
  '更多': 'More',
  '图像生成': 'Image Generation',
  '视频剪辑': 'Video Editing',
  '移动设备': 'Devices',
}
const isEnRailLocale = (doc) => Boolean(doc?.documentElement?.lang?.toLowerCase().startsWith('en'))
const localizeRailLabel = (label, doc) => (isEnRailLocale(doc) && EN_RAIL_LABELS[label]) || label

/**
 * 获取或创建固定 52px 左侧导航轨 `<aside id="omnimux-nav-rail">` DOM 骨架。
 * @param {Document} doc
 * @returns {HTMLElement}
 */
export function ensureNavRailDom(doc) {
  let rail = doc.getElementById(NAV_RAIL_ID)
  if (rail) return rail

  rail = doc.createElement('aside')
  rail.id = NAV_RAIL_ID
  rail.setAttribute('data-omnimux-nav-rail', '1')
  rail.setAttribute('aria-label', isEnRailLocale(doc) ? 'Primary navigation' : '主导航')

  const topGroup = doc.createElement('div')
  topGroup.className = 'omnimux-nav-rail-group'
  for (const item of NAV_RAIL_TOP_ITEMS) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'omnimux-nav-rail-btn'
    const label = localizeRailLabel(item.label, doc)
    btn.setAttribute('data-omnimux-rail-item', item.id)
    btn.setAttribute('data-tooltip', label)
    btn.setAttribute('aria-label', label)
    if (item.hasPopup) {
      btn.setAttribute('aria-haspopup', item.hasPopup)
      btn.setAttribute('aria-expanded', 'false')
    }
    btn.innerHTML = item.iconSvg
    topGroup.append(btn)
  }

  const pinnedSection = doc.createElement('div')
  pinnedSection.className = 'omnimux-nav-rail-pinned-section'
  pinnedSection.setAttribute('data-omnimux-rail-pinned-section', '1')
  pinnedSection.hidden = true

  const pinnedDivider = doc.createElement('div')
  pinnedDivider.className = 'omnimux-nav-rail-divider'
  pinnedDivider.setAttribute('aria-hidden', 'true')

  const pinnedList = doc.createElement('div')
  pinnedList.className = 'omnimux-nav-rail-pinned-list'
  pinnedList.setAttribute('role', 'group')
  pinnedList.setAttribute('aria-label', isEnRailLocale(doc) ? 'Pinned shortcuts' : '已固定快捷入口')
  pinnedSection.append(pinnedDivider, pinnedList)

  const bottomGroup = doc.createElement('div')
  bottomGroup.className = 'omnimux-nav-rail-bottom'
  const divider = doc.createElement('div')
  divider.className = 'omnimux-nav-rail-divider'
  divider.setAttribute('aria-hidden', 'true')
  bottomGroup.append(divider)

  for (const item of NAV_RAIL_BOTTOM_ITEMS) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'omnimux-nav-rail-btn'
    const label = localizeRailLabel(item.label, doc)
    btn.setAttribute('data-omnimux-rail-item', item.id)
    btn.setAttribute('data-tooltip', label)
    btn.setAttribute('aria-label', label)
    if (item.id === 'updates') {
      btn.hidden = true
      btn.setAttribute('data-has-update', 'false')
    }
    btn.innerHTML = item.id === 'updates'
      ? `${item.iconSvg}<span class="omnimux-nav-rail-dot" aria-hidden="true"></span>`
      : item.iconSvg
    bottomGroup.append(btn)
  }

  rail.append(topGroup, pinnedSection, bottomGroup)
  doc.body.prepend(rail)
  return rail
}

/**
 * 管理导航轨悬停提示条、已固定入口右键菜单与无宿主更多菜单时的兜底浮层。
 * @param {Document} doc
 * @param {Window | null | undefined} win
 * @param {{ onSync?: () => void, onBeforeExploreActivate?: () => void }} [callbacks]
 */
export function createNavRailOverlays(doc, win, callbacks = {}) {
  const { onSync, onBeforeExploreActivate } = callbacks

  let tooltip = doc.querySelector('.omnimux-nav-rail-tooltip')
  if (!tooltip) {
    tooltip = doc.createElement('div')
    tooltip.className = 'omnimux-nav-rail-tooltip'
    tooltip.setAttribute('role', 'tooltip')
    tooltip.setAttribute('aria-hidden', 'true')
    tooltip.setAttribute('data-visible', 'false')
    doc.body.append(tooltip)
  }

  let fallbackMenu = null
  let fallbackMenuCleanup = null
  let pinContextMenu = null
  let pinContextCleanup = null
  let activeTooltipBtn = null

  const closePinContextMenu = () => {
    pinContextCleanup?.()
    pinContextCleanup = null
    pinContextMenu?.remove()
    pinContextMenu = null
  }

  const closeFallbackMoreMenu = () => {
    fallbackMenuCleanup?.()
    fallbackMenuCleanup = null
    fallbackMenu?.remove()
    fallbackMenu = null
  }

  const openPinContextMenu = (anchorBtn, pinId) => {
    closePinContextMenu()
    closeFallbackMoreMenu()
    const menu = doc.createElement('div')
    menu.id = NAV_RAIL_PIN_CONTEXT_MENU_ID
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', isEnRailLocale(doc) ? 'Shortcut actions' : '快捷入口操作')

    const unpinBtn = doc.createElement('button')
    unpinBtn.type = 'button'
    unpinBtn.className = 'omnimux-nav-rail-pin-context-item'
    unpinBtn.setAttribute('role', 'menuitem')
    const iconSpan = doc.createElement('span')
    iconSpan.setAttribute('aria-hidden', 'true')
    iconSpan.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;'
    iconSpan.innerHTML = PIN_OUTLINE_ICON_SVG
    const labelSpan = doc.createElement('span')
    labelSpan.textContent = isEnRailLocale(doc) ? 'Unpin' : '取消固定'
    unpinBtn.append(iconSpan, labelSpan)
    unpinBtn.addEventListener('click', () => {
      closePinContextMenu()
      setPinnedMoreItem(pinId, false)
      onSync?.()
    })
    menu.append(unpinBtn)
    doc.body.append(menu)
    pinContextMenu = menu

    const anchorTop = Math.round(anchorBtn.getBoundingClientRect().top || 200)
    const vh = win?.innerHeight || 800
    const menuHeight = Math.round(menu.getBoundingClientRect().height || 40)
    menu.style.top = `${Math.max(12, Math.min(anchorTop, Math.max(12, vh - 12 - menuHeight)))}px`

    const onPointerDownDoc = (event) => {
      const target = event.target
      if (target && menu.contains(target)) return
      closePinContextMenu()
    }
    const onKeyDownDoc = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePinContextMenu()
        anchorBtn.focus?.()
      }
    }
    doc.addEventListener('pointerdown', onPointerDownDoc, true)
    doc.addEventListener('keydown', onKeyDownDoc, true)
    pinContextCleanup = () => {
      doc.removeEventListener('pointerdown', onPointerDownDoc, true)
      doc.removeEventListener('keydown', onKeyDownDoc, true)
    }
  }

  const syncFallbackMoreMenuPinStates = () => {
    if (!fallbackMenu) return
    const pinnedSet = new Set(readPinnedMoreIds())
    for (const rowWrap of fallbackMenu.querySelectorAll('[data-omnimux-more-item]')) {
      const pinId = rowWrap.getAttribute('data-omnimux-more-item')
      const itemBtn = rowWrap.querySelector('.omnimux-nav-rail-more-item')
      const label = itemBtn?.getAttribute('data-item-label') || ''
      const pinned = Boolean(pinId && pinnedSet.has(pinId))
      rowWrap.setAttribute('data-pinned', pinned ? 'true' : 'false')
      const en = isEnRailLocale(doc)
      const pinBtn = rowWrap.querySelector('.omnimux-nav-rail-more-pin-btn')
      if (pinBtn) {
        pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false')
        pinBtn.setAttribute('aria-label', en
          ? (pinned ? `Unpin ${label}` : `Pin ${label} to sidebar`)
          : (pinned ? `取消固定${label}` : `固定${label}到左侧边栏`))
        pinBtn.title = en ? (pinned ? 'Unpin' : 'Pin to sidebar') : (pinned ? '取消固定' : '固定到左侧边栏')
        pinBtn.innerHTML = pinned ? PIN_FILL_ICON_SVG : PIN_OUTLINE_ICON_SVG
      }
    }
  }

  const openFallbackMoreMenu = (anchorBtn, activeMoreItemId) => {
    closeFallbackMoreMenu()
    closePinContextMenu()
    const items = resolveExploreMenuItems()
    const pinnedSet = new Set(readPinnedMoreIds())
    const menu = doc.createElement('div')
    menu.id = NAV_RAIL_MORE_FALLBACK_ID
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', isEnRailLocale(doc) ? 'More tools' : '更多工具')

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (i > 0 && items[i - 1]?.dividerAfter === true) {
        const sep = doc.createElement('div')
        sep.className = 'omnimux-nav-rail-more-sep'
        sep.setAttribute('role', 'separator')
        menu.append(sep)
      }
      const pinned = pinnedSet.has(item.id)
      const rowWrap = doc.createElement('div')
      rowWrap.className = 'omnimux-nav-rail-more-row'
      rowWrap.setAttribute('data-omnimux-more-item', item.id)
      rowWrap.setAttribute('data-pinned', pinned ? 'true' : 'false')

      const row = doc.createElement('button')
      row.type = 'button'
      row.className = 'omnimux-nav-rail-more-item'
      row.setAttribute('role', 'menuitem')
      const en = isEnRailLocale(doc)
      const displayLabel = localizeRailLabel(item.label, doc)
      row.setAttribute('data-item-label', displayLabel)
      if (activeMoreItemId && activeMoreItemId === item.id) {
        row.setAttribute('aria-current', 'page')
      }
      const iconWrap = doc.createElement('span')
      iconWrap.setAttribute('aria-hidden', 'true')
      iconWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;'
      iconWrap.innerHTML = item.iconSvg || ''
      const labelSpan = doc.createElement('span')
      labelSpan.textContent = displayLabel
      row.append(iconWrap, labelSpan)

      const isAlpha = isAlphaEntry(item.entryId) || isAlphaEntry(item.pluginId) || isAlphaEntry(item.id)
      if (isAlpha) {
        const badge = doc.createElement('span')
        badge.className = 'omnimux-nav-rail-more-alpha'
        badge.title = isEnRailLocale(doc) ? 'Alpha preview: not included in stable builds.' : ALPHA_DESCRIPTION
        badge.textContent = 'Alpha'
        row.append(badge)
      }

      row.addEventListener('click', () => {
        closeFallbackMoreMenu()
        onBeforeExploreActivate?.()
        withForcedWorkbenchFocus('gui', () => {
          activateExploreItem(item)
        })
        requestRailActivationSync()
        onSync?.()
      })

      const pinBtn = doc.createElement('button')
      pinBtn.type = 'button'
      pinBtn.className = 'omnimux-nav-rail-more-pin-btn'
      pinBtn.setAttribute('data-omnimux-pin-toggle', item.id)
      pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false')
      pinBtn.setAttribute('aria-label', en
        ? (pinned ? `Unpin ${displayLabel}` : `Pin ${displayLabel} to sidebar`)
        : (pinned ? `取消固定${displayLabel}` : `固定${displayLabel}到左侧边栏`))
      pinBtn.title = en ? (pinned ? 'Unpin' : 'Pin to sidebar') : (pinned ? '取消固定' : '固定到左侧边栏')
      pinBtn.innerHTML = pinned ? PIN_FILL_ICON_SVG : PIN_OUTLINE_ICON_SVG
      pinBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        togglePinnedMoreItem(item.id)
        syncFallbackMoreMenuPinStates()
        onSync?.()
      })

      rowWrap.append(row, pinBtn)
      menu.append(rowWrap)
    }

    doc.body.append(menu)
    fallbackMenu = menu

    const anchorTop = Math.round(anchorBtn.getBoundingClientRect().top || 200)
    const vh = win?.innerHeight || 800
    const menuHeight = Math.round(menu.getBoundingClientRect().height || items.length * 36)
    const clampedTop = Math.max(12, Math.min(anchorTop, Math.max(12, vh - 12 - menuHeight)))
    menu.style.top = `${clampedTop}px`

    const onPointerDownDoc = (event) => {
      const target = event.target
      if (target && (menu.contains(target) || anchorBtn.contains(target))) return
      closeFallbackMoreMenu()
      onSync?.()
    }
    const onKeyDownDoc = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeFallbackMoreMenu()
        onSync?.()
        anchorBtn.focus?.()
      }
    }
    doc.addEventListener('pointerdown', onPointerDownDoc, true)
    doc.addEventListener('keydown', onKeyDownDoc, true)
    fallbackMenuCleanup = () => {
      doc.removeEventListener('pointerdown', onPointerDownDoc, true)
      doc.removeEventListener('keydown', onKeyDownDoc, true)
    }
  }

  const showTooltipFor = (btn) => {
    if (!btn || btn.hidden) return
    const label = btn.getAttribute?.('data-tooltip') || ''
    if (!label) return
    activeTooltipBtn = btn
    const rect = btn.getBoundingClientRect?.()
    tooltip.textContent = label
    tooltip.style.top = `${Math.round((rect?.top ?? 0) + ((rect?.height ?? 36) - 26) / 2)}px`
    tooltip.setAttribute('data-visible', 'true')
  }

  const hideTooltip = () => {
    activeTooltipBtn = null
    tooltip.setAttribute('data-visible', 'false')
  }

  const syncActiveTooltipLabel = (btn, nextLabel, visible) => {
    if (activeTooltipBtn !== btn) return
    if (!visible) {
      hideTooltip()
    } else {
      tooltip.textContent = nextLabel
    }
  }

  const isFallbackMoreMenuOpen = () => Boolean(fallbackMenu)

  const dispose = () => {
    closeFallbackMoreMenu()
    closePinContextMenu()
    tooltip.remove()
  }

  return {
    showTooltipFor,
    hideTooltip,
    syncActiveTooltipLabel,
    openPinContextMenu,
    closePinContextMenu,
    openFallbackMoreMenu,
    closeFallbackMoreMenu,
    isFallbackMoreMenuOpen,
    syncFallbackMoreMenuPinStates,
    dispose,
  }
}
