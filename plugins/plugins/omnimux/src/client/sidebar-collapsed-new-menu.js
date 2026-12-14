/**
 * Collapsed sidebar 「新建会话 / 新建项目」 popup menu controller.
 *
 * Single canonical owner for positioning, DOM menu construction, capture-phase
 * dismissal listeners, and the collapsed new-session click interceptor.
 */

import { triggerClick } from './dom-click.js'

function sessionLabel(button) {
  const raw = button?.getAttribute?.('aria-label') || button?.textContent || ''
  const text = String(raw).trim()
  if (/new session/i.test(text)) return 'New Session'
  if (/新对话|新建对话/i.test(text)) return '新对话'
  if (text) return text
  return '新对话'
}

function projectLabel(button) {
  const raw = button?.getAttribute?.('aria-label') || button?.textContent || ''
  const text = String(raw).trim()
  if (/new project/i.test(text)) return 'New Project'
  if (text) return text
  return '新建项目'
}

let skipNextCollapsedClick = false
let menuDocCleanup

/** Close and remove the active collapsed new-session menu if mounted. */
export function closeNewMenu() {
  menuDocCleanup?.()
  menuDocCleanup = undefined
  document.getElementById('omnimux-sidebar-new-menu')?.remove()
}

/**
 * Place the collapsed new-menu under (preferred) or beside the anchor.
 * Topbar cluster anchors must not use the hidden rail button's rect — that
 * left the menu floating far from the visible control ("分裂").
 * @param {HTMLElement} anchor
 * @returns {{ left: number, top: number }}
 */
export function computeNewMenuPosition(anchor, viewport = typeof window !== 'undefined' ? window : undefined) {
  const rect = anchor.getBoundingClientRect()
  const vw = viewport?.innerWidth ?? 1280
  const vh = viewport?.innerHeight ?? 800
  const menuW = 180
  const menuH = 96
  const gap = 6
  let left = Math.round(rect.left)
  let top = Math.round(rect.bottom + gap)
  if (left + menuW > vw - 8) left = Math.max(8, vw - menuW - 8)
  if (left < 8) left = 8
  if (top + menuH > vh - 8) {
    top = Math.max(8, Math.round(rect.top - menuH - gap))
  }
  return { left, top }
}

/**
 * Open the collapsed new-menu anchored at `anchor`, triggering `sessionBtn`
 * and (when provided) `projectBtn`.
 * @param {HTMLElement} anchor
 * @param {HTMLElement} sessionBtn
 * @param {HTMLElement | null} [projectBtn]
 */
export function openNewMenu(anchor, sessionBtn, projectBtn = null) {
  closeNewMenu()
  const hasProjectBtn = projectBtn instanceof HTMLElement
  const menu = document.createElement('div')
  menu.id = 'omnimux-sidebar-new-menu'
  menu.className = 'omnimux-sidebar-new-menu'
  menu.setAttribute('role', 'menu')

  const sessionItem = document.createElement('button')
  sessionItem.type = 'button'
  sessionItem.setAttribute('role', 'menuitem')
  sessionItem.textContent = sessionLabel(sessionBtn)
  sessionItem.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closeNewMenu()
    skipNextCollapsedClick = true
    if (hasProjectBtn) {
      sessionBtn.click()
    } else {
      triggerClick(sessionBtn)
    }
  })

  if (hasProjectBtn) {
    const projectItem = document.createElement('button')
    projectItem.type = 'button'
    projectItem.setAttribute('role', 'menuitem')
    projectItem.textContent = projectLabel(projectBtn)
    projectItem.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeNewMenu()
      projectBtn.click()
    })
    menu.append(sessionItem, projectItem)
  } else {
    menu.append(sessionItem)
  }

  document.body.append(menu)
  const { left, top } = computeNewMenuPosition(anchor)
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`

  const onDoc = (event) => {
    if (menu.contains(event.target) || event.target === anchor) return
    if (event.target instanceof Element && event.target.closest?.('[data-omnimux-topbar-new-session="1"]') === anchor) return
    closeNewMenu()
  }
  const onKey = (event) => {
    if (event.key !== 'Escape') return
    closeNewMenu()
  }
  document.addEventListener('mousedown', onDoc, true)
  document.addEventListener('keydown', onKey, true)
  menuDocCleanup = () => {
    document.removeEventListener('mousedown', onDoc, true)
    document.removeEventListener('keydown', onKey, true)
  }
}

/**
 * Bind the capture-phase collapsed new-session click menu once on `sessionBtn`.
 * @param {HTMLElement} sessionBtn
 * @param {{ isCollapsed: () => boolean, getProjectButton: () => HTMLElement | undefined }} hooks
 */
export function bindCollapsedNewMenu(sessionBtn, { isCollapsed, getProjectButton }) {
  if (!(sessionBtn instanceof HTMLElement)) return
  if (sessionBtn.dataset.omnimuxCollapsedMenu === '1') return
  sessionBtn.dataset.omnimuxCollapsedMenu = '1'
  sessionBtn.addEventListener('click', (event) => {
    if (skipNextCollapsedClick) {
      skipNextCollapsedClick = false
      return
    }
    if (!isCollapsed()) return
    const projectBtn = getProjectButton()
    if (!(projectBtn instanceof HTMLElement)) return
    event.preventDefault()
    event.stopPropagation()
    const current = event.currentTarget
    if (!(current instanceof HTMLElement)) return
    openNewMenu(current, current, projectBtn)
  }, true)
}

/** Test-only: close any mounted menu and reset the one-shot click bypass. */
export function resetCollapsedNewMenuForTests() {
  closeNewMenu()
  skipNextCollapsedClick = false
}
