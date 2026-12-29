/**
 * X/Twitter share menu mount entry.
 *
 * Watches for tweet Share Menu popups (`[role="menu"]`, `[data-testid="Dropdown"]`),
 * inserts the OmniMux "加入灵感库" item directly above "添加到书签文件夹", and
 * forwards the owning tweet payload to the background worker.
 *
 * @module
 */

import { detectShareMenuLocale, outcomeToastText, shareMenuCopy } from './copy.ts'
import { extractTweetForShareMenu } from './extract.ts'
import {
  SHARE_INSPIRATION_ATTR,
  SHARE_INSPIRATION_WRAP_ATTR,
  closeShareMenu,
  injectShareMenuItem,
  isShareTriggerElement,
  isTweetShareMenu,
  owningArticleOfTrigger,
  resolveOwningTweetFromMenu,
  type ShareTriggerContext,
} from './menu.ts'
import { sendXShareToInspiration } from './transport.ts'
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
  let disposed = false
  const inFlightUrls = new Set<string>()
  const toastTimers = new Set<number>()

  const recordTrigger = (event: Event): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const trigger = isShareTriggerElement(target)
    if (trigger === null) {
      // Clear stale share context when user clicks elsewhere (outside the menu itself).
      if (event.type === 'click' && target.closest(MENU_SELECTOR) === null) {
        lastTrigger = null
      }
      return
    }
    lastTrigger = {
      trigger,
      article: owningArticleOfTrigger(trigger),
      at: Date.now(),
    }
  }

  const handleSave = async (menu: HTMLElement): Promise<void> => {
    const copy = shareMenuCopy(detectShareMenuLocale(doc))
    const article = resolveOwningTweetFromMenu(menu, lastTrigger, doc)
    lastTrigger = null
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
    if (!isTweetShareMenu(menu, lastTrigger, doc)) return
    const copy = shareMenuCopy(detectShareMenuLocale(doc))
    injectShareMenuItem(menu, {
      label: copy.menuLabel,
      onSelect: () => { void handleSave(menu) },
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
