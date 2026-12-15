/**
 * DOM queries, seat/menu avatar injection, duplicate option suppression,
 * `__omnimuxActivePreset` synchronization, and marker cleanup helpers.
 */

import { generatePixelAvatarDataUrl } from 'dsh-ui-kit/pixel-avatar'
import {
  AGENT_PRESET_CHANGED_EVENT,
  MENU_AVATAR_SIZE_PX,
  PRESET_DESC_ATTR,
  PRESET_DUPLICATE_ATTR,
  PRESET_ICON_HIDDEN_ATTR,
  PRESET_ID_ATTR,
  PRESET_ITEM_ATTR,
  PRESET_MENU_ATTR,
  PRESET_MENU_AVATAR_CLASS,
  PRESET_SEAT_ATTR,
  PRESET_SEAT_AVATAR_CLASS,
  SEAT_AVATAR_SIZE_PX,
  resolveAgentPresetAvatar,
} from './agent-preset-catalog.js'

/* ── Seat chip ───────────────────────────────────────────────────────────── */

/** Composer containers, in the order the seat is expected to appear in. */
const SEAT_SCOPES = Object.freeze([
  '[data-composer-card]',
  '[data-composer-seat]',
  '[class*="heroWorkspaceRow"]',
  '[data-phase]',
])

/**
 * Is this element the agent-preset chip? The chip is the only composer control
 * whose label span carries `seatLabel`, and the only `aria-haspopup` control
 * whose class ends in `seat`; the ModelSelect trigger (also a menu button) has
 * neither.
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
export function isAgentPresetSeatButton(el) {
  if (!el || typeof el.querySelector !== 'function') return false
  if (typeof el.hasAttribute === 'function' && el.hasAttribute(PRESET_SEAT_ATTR)) return true
  if (el.querySelector('[class*="seatLabel"]')) return true
  if (el.querySelector('[class*="seatIcon"]')) return true
  const cls = typeof el.getAttribute === 'function' ? el.getAttribute('class') ?? '' : ''
  const isSeatClass = /(^|[\s_-])seat($|[\s_-])/.test(cls)
  const hasPopup = typeof el.getAttribute === 'function' && el.getAttribute('aria-haspopup') === 'menu'
  return isSeatClass && hasPopup
}

/**
 * @param {ParentNode | null | undefined} root
 * @returns {Element | null}
 */
function findSeatIn(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return null
  for (const el of root.querySelectorAll('button')) {
    if (isAgentPresetSeatButton(el)) return el
  }
  return null
}

/**
 * The live agent-preset chip, preferring the composer over any other menu
 * button on the page.
 * @param {Document | undefined} doc
 * @returns {Element | null}
 */
export function findAgentPresetSeat(doc = globalThis.document) {
  if (!doc || typeof doc.querySelector !== 'function') return null
  for (const scope of SEAT_SCOPES) {
    const root = doc.querySelector(scope)
    if (!root) continue
    const hit = findSeatIn(root)
    if (hit) return hit
  }
  return findSeatIn(doc)
}

/**
 * The expert name the chip currently shows. During the intro reveal the label
 * is split into one span per character; `textContent` reads through that.
 * @param {Element | null | undefined} seat
 * @returns {string}
 */
export function seatLabelText(seat) {
  if (!seat || typeof seat.querySelector !== 'function') return ''
  const label = seat.querySelector('[class*="seatLabel"]')
  const text = label?.textContent ?? ''
  return typeof text === 'string' ? text.trim() : ''
}

/**
 * Sync the chip's avatar to the expert it currently names. Writes only when the
 * source changed, so the mutation observer this module installs cannot loop.
 * @param {Document | undefined} doc
 * @param {Element | null} [seat]
 * @returns {{ id: string, label: string } | null} the synced expert, or null
 */
export function syncSeatAvatar(doc = globalThis.document, seat = findAgentPresetSeat(doc)) {
  if (!doc || !seat || typeof seat.querySelector !== 'function') return null
  const label = seatLabelText(seat)
  const resolved = resolveAgentPresetAvatar(label, { size: SEAT_AVATAR_SIZE_PX })
  if (!resolved) return null

  if (typeof window !== 'undefined') {
    const previousPreset = window.__omnimuxActivePreset
    window.__omnimuxActivePreset = resolved.id
    const CEvent = doc?.defaultView?.CustomEvent || globalThis.CustomEvent
    if (previousPreset !== resolved.id && typeof window.dispatchEvent === 'function' && typeof CEvent === 'function') {
      try {
        window.dispatchEvent(new CEvent(AGENT_PRESET_CHANGED_EVENT, { detail: { id: resolved.id } }))
      } catch {}
    }
  }

  if (seat.getAttribute(PRESET_SEAT_ATTR) !== resolved.id) {
    seat.setAttribute(PRESET_SEAT_ATTR, resolved.id)
  }

  let avatar = seat.querySelector(`img.${PRESET_SEAT_AVATAR_CLASS}`)
  if (!avatar) {
    avatar = doc.createElement('img')
    avatar.setAttribute('class', PRESET_SEAT_AVATAR_CLASS)
    avatar.setAttribute('alt', '')
    avatar.setAttribute('aria-hidden', 'true')
    avatar.setAttribute('width', String(SEAT_AVATAR_SIZE_PX))
    avatar.setAttribute('height', String(SEAT_AVATAR_SIZE_PX))
    avatar.onerror = () => {
      const fallback = generatePixelAvatarDataUrl(resolved.id, { size: SEAT_AVATAR_SIZE_PX })
      if (avatar.getAttribute('src') !== fallback) avatar.setAttribute('src', fallback)
    }
    seat.insertBefore(avatar, seat.firstChild)
  }
  if (avatar.getAttribute('src') !== resolved.src) avatar.setAttribute('src', resolved.src)
  if (avatar.getAttribute(PRESET_ID_ATTR) !== resolved.id) {
    avatar.setAttribute(PRESET_ID_ATTR, resolved.id)
  }

  // The fixed outline glyph is hidden rather than removed: React owns this
  // subtree and would restore a deleted node, while a marked one stays hidden.
  const icon = seat.querySelector('[class*="seatIcon"]') ?? seat.querySelector('svg')
  if (icon && typeof icon.setAttribute === 'function' && !icon.hasAttribute(PRESET_ICON_HIDDEN_ATTR)) {
    icon.setAttribute(PRESET_ICON_HIDDEN_ATTR, '')
  }
  return { id: resolved.id, label: resolved.label }
}

/* ── Portaled picker menu ────────────────────────────────────────────────── */

/**
 * Is this row an agent-preset option? Rows of the preset menu carry both an
 * `…_itemName` and an `…_itemDesc` span. The composer's other portaled menu —
 * the slash/trigger candidate list — carries `…_itemDescription` instead, and
 * is deliberately excluded so its descriptions survive.
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
export function isAgentPresetMenuItem(el) {
  if (!el || typeof el.querySelector !== 'function') return false
  if (typeof el.getAttribute === 'function' && el.getAttribute('role') !== 'menuitem') return false
  if (el.querySelector('[class*="itemDescription"]')) return false
  if (!el.querySelector('[class*="itemDesc"]')) return false
  if (!el.querySelector('[class*="itemName"]')) return false
  return true
}

/**
 * Every portaled preset menu currently in the document.
 * @param {Document | undefined} doc
 * @returns {Array<{ menu: Element, items: Element[] }>}
 */
export function findAgentPresetMenus(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return []
  /** @type {Array<{ menu: Element, items: Element[] }>} */
  const found = []
  for (const menu of doc.querySelectorAll('[role="menu"]')) {
    const items = []
    for (const item of menu.querySelectorAll('[role="menuitem"]')) {
      if (isAgentPresetMenuItem(item)) items.push(item)
    }
    if (items.length > 0) found.push({ menu, items })
  }
  return found
}

/**
 * @param {Element} item
 * @returns {string}
 */
function menuItemName(item) {
  const name = item.querySelector('[class*="itemName"]')
  const text = name?.textContent ?? item.textContent ?? ''
  return typeof text === 'string' ? text.trim() : ''
}

/**
 * Add one row's avatar and markers.
 * @param {Document} doc
 * @param {Element} item
 * @returns {string} resolved preset id ('' when the row carried no name)
 */
function decorateMenuItem(doc, item) {
  const resolved = resolveAgentPresetAvatar(menuItemName(item), { size: MENU_AVATAR_SIZE_PX })
  if (!resolved) return ''

  if (item.getAttribute(PRESET_ITEM_ATTR) !== resolved.id) {
    item.setAttribute(PRESET_ITEM_ATTR, resolved.id)
  }

  const desc = item.querySelector('[class*="itemDesc"]')
  if (desc && typeof desc.setAttribute === 'function' && !desc.hasAttribute(PRESET_DESC_ATTR)) {
    desc.setAttribute(PRESET_DESC_ATTR, '')
  }

  let avatar = item.querySelector(`img.${PRESET_MENU_AVATAR_CLASS}`)
  if (!avatar) {
    avatar = doc.createElement('img')
    avatar.setAttribute('class', PRESET_MENU_AVATAR_CLASS)
    avatar.setAttribute('alt', '')
    avatar.setAttribute('aria-hidden', 'true')
    avatar.setAttribute('width', String(MENU_AVATAR_SIZE_PX))
    avatar.setAttribute('height', String(MENU_AVATAR_SIZE_PX))
    avatar.onerror = () => {
      const fallback = generatePixelAvatarDataUrl(resolved.id, { size: MENU_AVATAR_SIZE_PX })
      if (avatar.getAttribute('src') !== fallback) avatar.setAttribute('src', fallback)
    }
    item.insertBefore(avatar, item.firstChild)
  }
  if (avatar.getAttribute('src') !== resolved.src) avatar.setAttribute('src', resolved.src)
  if (avatar.getAttribute(PRESET_ID_ATTR) !== resolved.id) {
    avatar.setAttribute(PRESET_ID_ATTR, resolved.id)
  }
  return resolved.id
}

/**
 * Inject avatars into every open preset menu and mark its rows compact.
 * @param {Document | undefined} doc
 * @returns {number} number of decorated rows
 */
export function syncMenuAvatars(doc = globalThis.document) {
  if (!doc) return 0
  let count = 0
  for (const { menu, items } of findAgentPresetMenus(doc)) {
    if (menu.getAttribute(PRESET_MENU_ATTR) !== 'true') menu.setAttribute(PRESET_MENU_ATTR, 'true')
    const seenIds = new Set()
    for (const item of items) {
      const resolvedId = decorateMenuItem(doc, item)
      if (resolvedId) {
        if (seenIds.has(resolvedId)) {
          if (!item.hasAttribute(PRESET_DUPLICATE_ATTR)) {
            item.setAttribute(PRESET_DUPLICATE_ATTR, 'true')
          }
          if (typeof item.style?.setProperty === 'function') {
            item.style.setProperty('display', 'none', 'important')
          } else if (item.style) {
            item.style.display = 'none'
          }
          continue
        }
        if (item.hasAttribute(PRESET_DUPLICATE_ATTR)) {
          item.removeAttribute(PRESET_DUPLICATE_ATTR)
        }
        if (typeof item.style?.removeProperty === 'function') {
          item.style.removeProperty('display')
        }
        seenIds.add(resolvedId)
        count += 1
      }
    }
  }
  return count
}

/**
 * One pass: sync the chip, then every open preset menu.
 * @param {Document | undefined} doc
 * @returns {{ seat: { id: string, label: string } | null, items: number }}
 */
export function applyAgentPresetAvatars(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return { seat: null, items: 0 }
  return { seat: syncSeatAvatar(doc), items: syncMenuAvatars(doc) }
}

/**
 * Sweep every marker and injected element this module can have written. Driven
 * by the document rather than by remembered references, so rows React recreated
 * while the enhancer was live are cleaned too.
 * @param {Document | undefined} doc
 */
export function clearInjectedAvatars(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return
  for (const node of doc.querySelectorAll(`img.${PRESET_SEAT_AVATAR_CLASS}, img.${PRESET_MENU_AVATAR_CLASS}`)) {
    node.remove()
  }
  const sweep = `[${PRESET_SEAT_ATTR}],[${PRESET_MENU_ATTR}],[${PRESET_ITEM_ATTR}],[${PRESET_DESC_ATTR}],[${PRESET_ICON_HIDDEN_ATTR}],[${PRESET_DUPLICATE_ATTR}]`
  for (const el of doc.querySelectorAll(sweep)) {
    for (const attr of [
      PRESET_SEAT_ATTR,
      PRESET_MENU_ATTR,
      PRESET_ITEM_ATTR,
      PRESET_DESC_ATTR,
      PRESET_ICON_HIDDEN_ATTR,
      PRESET_DUPLICATE_ATTR,
    ]) {
      if (typeof el.removeAttribute === 'function') el.removeAttribute(attr)
    }
    if (typeof el.style?.removeProperty === 'function') {
      el.style.removeProperty('display')
    }
  }
}
