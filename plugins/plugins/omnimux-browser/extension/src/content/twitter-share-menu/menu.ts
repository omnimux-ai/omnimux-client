/**
 * DOM helpers for detecting X/Twitter share menus and inserting the
 * OmniMux "加入灵感库" item directly above "添加到书签文件夹".
 *
 * Supports both modern XDS / Base UI (`data-share-menu`, `icon-bookmarks-plus`)
 * and legacy `data-testid="Dropdown"` markup.
 *
 * @module
 */

import { BRAND_GHOST_PATH } from '../media-hover/overlay-icons.ts'

export const SHARE_INSPIRATION_ATTR = 'data-omnimux-share-inspiration'
export const SHARE_INSPIRATION_WRAP_ATTR = 'data-omnimux-share-inspiration-wrap'

/** Recent share trigger context used as a fallback when `aria-labelledby` is absent. */
export interface ShareTriggerContext {
  trigger: HTMLElement
  article: HTMLElement | null
  at: number
}

const SHARE_TRIGGER_MAX_AGE_MS = 5000

const SHARE_TRIGGER_SELECTOR = [
  'button[data-engagement-action="share"]',
  '[data-testid="share"]',
  'button[aria-haspopup="menu"][aria-label="分享"]',
  'button[aria-haspopup="menu"][aria-label="Share"]',
].join(', ')

const COPY_LINK_TEXT_RE = /复制链接|複製連結|copy link|リンクをコピー/i
const OTHER_SHARE_TEXT_RE = /添加到书签文件夹|新增至書籤資料夾|add to bookmark|bookmark.*folder|ブックマークフォルダ|帖子分享途径|分享帖子|share post via|通过聊天发送|通过私信发送|send via/i
const BOOKMARK_FOLDER_TEXT_RE = /添加到书签文件夹|新增至書籤資料夾|add to bookmark|bookmark.*folder|ブックマークフォルダ/i

/** Resolve the nearest X share button from an event target, if any. */
export function isShareTriggerElement(el: Element | null): HTMLElement | null {
  if (el === null) return null
  const trigger = el.closest<HTMLElement>(SHARE_TRIGGER_SELECTOR)
  return trigger ?? null
}

/** Resolve the outermost tweet container owning a share trigger element. */
export function owningArticleOfTrigger(trigger: Element | null): HTMLElement | null {
  if (trigger === null) return null
  return trigger.closest<HTMLElement>('article') ?? trigger.closest<HTMLElement>('[role="article"]')
}

function labelledTriggerOf(menu: HTMLElement, doc: Document): HTMLElement | null {
  const labelledBy = (menu.getAttribute('aria-labelledby') || '').trim()
  if (labelledBy === '') return null
  for (const id of labelledBy.split(/\s+/)) {
    if (id === '') continue
    const el = doc.getElementById(id)
    if (el !== null && el.matches(SHARE_TRIGGER_SELECTOR)) return el
  }
  return null
}

/** Resolve the tweet `<article>` owning a rendered share menu popup. */
export function resolveOwningTweetFromMenu(
  menu: HTMLElement,
  fallback: ShareTriggerContext | null,
  doc: Document,
  now: number = Date.now(),
): HTMLElement | null {
  const trigger = labelledTriggerOf(menu, doc)
  if (trigger !== null) {
    const article = owningArticleOfTrigger(trigger)
    if (article !== null && article.isConnected) return article
  }
  if (
    fallback !== null
    && now - fallback.at <= SHARE_TRIGGER_MAX_AGE_MS
    && fallback.article !== null
    && fallback.article.isConnected
  ) {
    return fallback.article
  }
  return null
}

/** Strictly verify that a menu popup is a tweet Share Menu (never More/Account/Sidebar). */
export function isTweetShareMenu(
  menu: HTMLElement,
  _fallback: ShareTriggerContext | null,
  doc: Document,
): boolean {
  if (menu.hasAttribute('data-share-menu')) return true
  if (labelledTriggerOf(menu, doc) !== null) return true

  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  if (items.length === 0) return false

  let hasCopyLink = false
  let hasOtherShareSignal = false
  for (const item of items) {
    if (item.querySelector('svg[data-icon="icon-link"], svg use[href="#icon-link"]') !== null) {
      hasCopyLink = true
    }
    if (
      item.querySelector('svg[data-icon="icon-bookmarks-plus"], svg use[href="#icon-bookmarks-plus"], svg use[href="#icon-share-ios"]') !== null
      || item.matches('[data-testid="addBookmarkToFolder"]')
      || item.querySelector('[data-testid="addBookmarkToFolder"]') !== null
    ) {
      hasOtherShareSignal = true
    }
    const text = (item.textContent || '').replace(/\s+/g, ' ').trim()
    if (COPY_LINK_TEXT_RE.test(text)) hasCopyLink = true
    if (OTHER_SHARE_TEXT_RE.test(text)) hasOtherShareSignal = true
  }

  if (hasCopyLink && hasOtherShareSignal) return true
  return false
}

/** Locate the "添加到书签文件夹" menuitem inside a share menu. */
export function findBookmarkFolderMenuItem(menu: HTMLElement): HTMLElement | null {
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  for (const item of items) {
    if (
      item.matches('[data-testid="addBookmarkToFolder"]')
      || item.querySelector('[data-testid="addBookmarkToFolder"]') !== null
      || item.querySelector('svg[data-icon="icon-bookmarks-plus"], svg use[href="#icon-bookmarks-plus"]') !== null
    ) {
      return item
    }
  }
  for (const item of items) {
    const text = (item.textContent || '').replace(/\s+/g, ' ').trim()
    if (BOOKMARK_FOLDER_TEXT_RE.test(text)) return item
  }
  return null
}

function buildOmniMuxItem(
  doc: Document,
  label: string,
  templateItem: HTMLElement | null,
  onSelect: () => void,
): HTMLElement {
  const item = doc.createElement('div')
  item.setAttribute('role', 'menuitem')
  item.setAttribute('tabindex', '0')
  item.setAttribute(SHARE_INSPIRATION_ATTR, '1')
  item.setAttribute('aria-label', label)
  if (templateItem?.className) {
    item.className = `${templateItem.className} omnimux-x-share-item`
  } else {
    item.className = 'omnimux-x-share-item'
  }

  const iconWrap = doc.createElement('span')
  iconWrap.className = 'omnimux-x-share-item__icon relative shrink-0'
  iconWrap.innerHTML =
    `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" fill-rule="evenodd" stroke="none" aria-hidden="true" focusable="false"><path d="${BRAND_GHOST_PATH}"/></svg>`

  const textWrap = doc.createElement('div')
  textWrap.className = 'omnimux-x-share-item__label relative min-w-0 flex-1'
  textWrap.textContent = label

  item.append(iconWrap, textWrap)

  const handleActivate = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
    onSelect()
  }

  item.addEventListener('click', handleActivate)
  item.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      handleActivate(event)
    }
  })

  return item
}

function isSingleItemRowWrapper(item: HTMLElement, menu: HTMLElement): boolean {
  const parent = item.parentElement
  if (parent === null || parent === menu) return false
  if (parent.localName !== 'div') return false
  const grandParent = parent.parentElement
  if (grandParent === null || !menu.contains(grandParent)) return false
  return parent.querySelectorAll('[role="menuitem"]').length === 1
}

/**
 * Inject the OmniMux "加入灵感库" item into a verified tweet share menu.
 * Idempotent: returns `null` when already injected.
 */
export function injectShareMenuItem(
  menu: HTMLElement,
  options: { label: string; onSelect: () => void },
): HTMLElement | null {
  if (menu.querySelector(`[${SHARE_INSPIRATION_ATTR}="1"]`) !== null) return null
  const doc = menu.ownerDocument
  const bookmarkItem = findBookmarkFolderMenuItem(menu)
  const fallbackItem = menu.querySelector<HTMLElement>('[role="menuitem"]')
  // Wait for async-populated menus to render their native items before injecting.
  if (bookmarkItem === null && fallbackItem === null) return null
  const templateItem = bookmarkItem ?? fallbackItem
  const item = buildOmniMuxItem(doc, options.label, templateItem, options.onSelect)

  if (bookmarkItem !== null) {
    if (isSingleItemRowWrapper(bookmarkItem, menu)) {
      const row = bookmarkItem.parentElement!
      const listContainer = row.parentElement!
      const wrapper = doc.createElement('div')
      wrapper.setAttribute(SHARE_INSPIRATION_WRAP_ATTR, '1')
      wrapper.appendChild(item)
      listContainer.insertBefore(wrapper, row)
    } else if (bookmarkItem.parentElement !== null) {
      bookmarkItem.parentElement.insertBefore(item, bookmarkItem)
    } else {
      menu.insertBefore(item, bookmarkItem)
    }
    return item
  }

  // Fallback when the bookmark-folder option is absent (e.g. non-Premium account).
  if (fallbackItem !== null) {
    if (isSingleItemRowWrapper(fallbackItem, menu)) {
      const listContainer = fallbackItem.parentElement!.parentElement!
      const wrapper = doc.createElement('div')
      wrapper.setAttribute(SHARE_INSPIRATION_WRAP_ATTR, '1')
      wrapper.appendChild(item)
      listContainer.appendChild(wrapper)
    } else if (fallbackItem.parentElement !== null) {
      fallbackItem.parentElement.appendChild(item)
    } else {
      menu.appendChild(item)
    }
    return item
  }

  menu.appendChild(item)
  return item
}

/** Close the currently open X share menu popup cleanly without dismissing parent modals. */
export function closeShareMenu(menu: HTMLElement, doc: Document): void {
  const esc = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  menu.dispatchEvent(esc)
  if (!esc.defaultPrevented && menu.isConnected) {
    doc.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    }))
  }
}
