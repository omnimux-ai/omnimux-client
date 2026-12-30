/**
 * X/Twitter menu mount entry.
 *
 * Watches for tweet Share Menu popups (saving posts to the local inspiration
 * library) and profile header More (`...`) popups (routing profiles strictly
 * through the account monitoring add-account path).
 *
 * @module
 */

import { detectShareMenuLocale, outcomeToastText, shareMenuCopy } from './copy.ts'
import { extractProfileForMoreMenu, extractTweetForShareMenu } from './extract.ts'
import {
  SHARE_INSPIRATION_ATTR,
  SHARE_INSPIRATION_WRAP_ATTR,
  classifyXMenu,
  closeShareMenu,
  injectShareMenuItem,
  isProfileMoreTriggerElement,
  isShareTriggerElement,
  owningArticleOfTrigger,
  resolveOwningTweetFromMenu,
  type ProfileTriggerContext,
  type ShareTriggerContext,
} from './menu.ts'
import { sendXProfileToAccountMonitor, sendXShareToInspiration } from './transport.ts'
import './styles.css'

const TOAST_ID = 'omnimux-x-share-toast'
const HANDLE_SLOT = '__dshBrowserTwitterShareMenu'
const MENU_SELECTOR = '[role="menu"], [data-testid="Dropdown"]'
const SAVING_TOAST_DELAY_MS = 150
const TOAST_VISIBLE_MS = 3800

interface ShareMenuHandle {
  dispose(): void
}

function isTwitterHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'x.com' || host === 'twitter.com' || host.endsWith('.x.com') || host.endsWith('.twitter.com')
}

function showToast(doc: Document, message: string): void {
  doc.getElementById(TOAST_ID)?.remove()
  const toast = doc.createElement('div')
  toast.id = TOAST_ID
  toast.className = 'omnimux-x-share-toast'
  toast.setAttribute('role', 'status')
  toast.setAttribute('aria-live', 'polite')
  toast.textContent = message
  doc.documentElement.appendChild(toast)
  doc.defaultView?.setTimeout(() => {
    if (toast.isConnected) toast.remove()
  }, TOAST_VISIBLE_MS)
}

/** Mount the X/Twitter share menu shortcut into `doc`. */
export function initTwitterShareMenu(doc: Document = document): ShareMenuHandle | null {
  const win = doc.defaultView
  if (win !== null && win !== win.top) return null
  const host = doc.location?.hostname ?? ''
  if (!isTwitterHost(host)) return null

  const shell = globalThis as typeof globalThis & { [HANDLE_SLOT]?: ShareMenuHandle }
  shell[HANDLE_SLOT]?.dispose()

  let lastTrigger: ShareTriggerContext | null = null
  let lastProfileTrigger: ProfileTriggerContext | null = null
  let disposed = false
  const inFlightUrls = new Set<string>()
  const toastTimers = new Set<number>()

  const recordTrigger = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const shareTrigger = isShareTriggerElement(target)
    if (shareTrigger !== null) {
      lastProfileTrigger = null
      lastTrigger = {
        trigger: shareTrigger,
        article: owningArticleOfTrigger(shareTrigger),
        at: Date.now(),
      }
      return
    }
    const profileTrigger = isProfileMoreTriggerElement(target)
    if (profileTrigger !== null) {
      lastTrigger = null
      lastProfileTrigger = {
        trigger: profileTrigger,
        at: Date.now(),
      }
      return
    }
    // Clear stale trigger context when user clicks elsewhere (outside the menu itself).
    if (event.type === 'click' && target.closest(MENU_SELECTOR) === null) {
      lastTrigger = null
      lastProfileTrigger = null
    }
  }

  const handleSaveProfile = async (menu: HTMLElement): Promise<void> => {
    const copy = shareMenuCopy(detectShareMenuLocale(doc))
    // Extract before Escape closes the popup so Base UI / React unmounting cannot drop @handle items.
    const payload = extractProfileForMoreMenu(menu, doc.location?.href ?? '')
    lastProfileTrigger = null
    lastTrigger = null
    closeShareMenu(menu, doc)

    if (payload === null) {
      if (!disposed) showToast(doc, copy.noAccount)
      return
    }
    const key = payload.url.toLowerCase()
    if (inFlightUrls.has(key)) return
    inFlightUrls.add(key)

    let savingTimer: number | null = null
    if (win !== null) {
      savingTimer = win.setTimeout(() => {
        savingTimer = null
        if (!disposed) showToast(doc, copy.accountSaving)
      }, SAVING_TOAST_DELAY_MS)
      toastTimers.add(savingTimer)
    }

    try {
      const outcome = await sendXProfileToAccountMonitor(payload)
      if (savingTimer !== null && win !== null) {
        win.clearTimeout(savingTimer)
        toastTimers.delete(savingTimer)
        savingTimer = null
      }
      if (!disposed) showToast(doc, outcomeToastText(outcome, copy))
    } finally {
      if (savingTimer !== null && win !== null) {
        win.clearTimeout(savingTimer)
        toastTimers.delete(savingTimer)
      }
      inFlightUrls.delete(key)
    }
  }

  const handleSave = async (menu: HTMLElement): Promise<void> => {
    const copy = shareMenuCopy(detectShareMenuLocale(doc))
    const article = resolveOwningTweetFromMenu(menu, lastTrigger, doc)
    lastTrigger = null
    lastProfileTrigger = null
    closeShareMenu(menu, doc)

    if (article === null) {
      if (!disposed) showToast(doc, copy.noTweet)
      return
    }
    const payload = extractTweetForShareMenu(article, doc.location?.href ?? '')
    if (payload === null) {
      if (!disposed) showToast(doc, copy.noTweet)
      return
    }
    if (inFlightUrls.has(payload.url)) return
    inFlightUrls.add(payload.url)

    let savingTimer: number | null = null
    if (win !== null) {
      savingTimer = win.setTimeout(() => {
        savingTimer = null
        if (!disposed) showToast(doc, copy.saving)
      }, SAVING_TOAST_DELAY_MS)
      toastTimers.add(savingTimer)
    }

    try {
      const outcome = await sendXShareToInspiration(payload)
      if (savingTimer !== null && win !== null) {
        win.clearTimeout(savingTimer)
        toastTimers.delete(savingTimer)
        savingTimer = null
      }
      if (!disposed) showToast(doc, outcomeToastText(outcome, copy))
    } finally {
      if (savingTimer !== null && win !== null) {
        win.clearTimeout(savingTimer)
        toastTimers.delete(savingTimer)
      }
      inFlightUrls.delete(payload.url)
    }
  }

  const inspectMenu = (menu: HTMLElement): void => {
    const kind = classifyXMenu(menu, lastTrigger, lastProfileTrigger, doc)
    if (kind === null) return
    const copy = shareMenuCopy(detectShareMenuLocale(doc))
    injectShareMenuItem(menu, {
      label: copy.menuLabel,
      onSelect: () => {
        void (kind === 'profile-more' ? handleSaveProfile(menu) : handleSave(menu))
      },
    })
  }

  const scanNode = (node: Node): void => {
    if (!(node instanceof Element)) return
    if (node.matches(MENU_SELECTOR)) {
      inspectMenu(node as HTMLElement)
    }
    for (const menu of node.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
      inspectMenu(menu)
    }
  }

  doc.addEventListener('pointerdown', recordTrigger, true)
  doc.addEventListener('click', recordTrigger, true)
  doc.addEventListener('keydown', recordTrigger, true)

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.target instanceof Element) {
        const enclosingMenu = mutation.target.closest<HTMLElement>(MENU_SELECTOR)
        if (enclosingMenu !== null) inspectMenu(enclosingMenu)
      }
      for (const added of mutation.addedNodes) {
        scanNode(added)
      }
    }
  })
  const observeRoot = doc.body ?? doc.documentElement
  observer.observe(observeRoot, { childList: true, subtree: true })

  // Handle a share menu already open when the content script mounts.
  for (const menu of doc.querySelectorAll<HTMLElement>(MENU_SELECTOR)) {
    inspectMenu(menu)
  }

  const handle: ShareMenuHandle = {
    dispose(): void {
      disposed = true
      observer.disconnect()
      doc.removeEventListener('pointerdown', recordTrigger, true)
      doc.removeEventListener('click', recordTrigger, true)
      doc.removeEventListener('keydown', recordTrigger, true)
      for (const timer of toastTimers) {
        win?.clearTimeout(timer)
      }
      toastTimers.clear()
      for (const el of doc.querySelectorAll(`[${SHARE_INSPIRATION_WRAP_ATTR}="1"], [${SHARE_INSPIRATION_ATTR}="1"]`)) {
        el.remove()
      }
      doc.getElementById(TOAST_ID)?.remove()
      if (shell[HANDLE_SLOT] === handle) {
        delete shell[HANDLE_SLOT]
      }
    },
  }
  shell[HANDLE_SLOT] = handle
  return handle
}
