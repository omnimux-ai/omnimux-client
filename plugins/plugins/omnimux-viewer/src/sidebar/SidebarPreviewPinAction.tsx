/**
 * Right-sidebar document preview pin header toggle and tab context menu item.
 * Interoperates with Hub's `window.__omnimuxWorkbench` single-slot preview API
 * without importing across plugin boundaries.
 * @module omnimux-viewer/sidebar/SidebarPreviewPinAction
 */

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

interface WorkbenchPreviewApi {
  getCurrentSessionId?: () => string | undefined
  getSnapshot?: () => { activeTab?: { id?: string; kind?: string } | null } | null
  isPreviewTabPinned?: (sessionId: string | undefined, tabId: string | undefined) => boolean
  pinPreviewTab?: (sessionId: string | undefined, tabId: string | undefined) => boolean
  togglePreviewTabPin?: (sessionId: string | undefined, tabId: string | undefined) => boolean
  subscribePreviewSlot?: (listener: () => void) => () => void
}

function getWorkbenchApi(): WorkbenchPreviewApi | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { __omnimuxWorkbench?: WorkbenchPreviewApi }).__omnimuxWorkbench
}

export function resolveDocumentTabContext(
  el: Element | null,
  propSessionId?: string,
  explicitTabId?: string,
): { tabId: string | undefined; sessionId: string | undefined; isFloating: boolean } {
  const wb = getWorkbenchApi()
  const rawTabId = explicitTabId
    || el?.closest?.('[data-dockkit-content]')?.getAttribute('data-dockkit-content')
    || el?.closest?.('[data-sidebar-right-tab]')?.getAttribute('data-sidebar-right-tab')
    || undefined
  const activeTab = wb?.getSnapshot?.()?.activeTab
  const fallbackTabId = activeTab?.kind === 'text' ? activeTab.id : undefined
  const tabId = rawTabId || fallbackTabId
  const domSessionId = el?.closest?.('[data-sidebar-right-session]')?.getAttribute('data-sidebar-right-session') || undefined
  const sessionId = propSessionId || domSessionId || wb?.getCurrentSessionId?.() || undefined
  const isFloating = Boolean(el?.closest?.('[data-dockkit-host="float"], [data-dockkit-float]'))
  return { tabId, sessionId, isFloating }
}

function PinGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 2.5 13.5 6.5 11.8 8.2 9.8 7.5 6.5 10.8 7.2 12.8 5.5 14.5 2.5 11.5 4.2 9.8 6.2 10.5 9.5 7.2 8.8 5.2 9.5 2.5Z" />
      <path d="M1.5 14.5 4 12" />
    </svg>
  )
}

export interface SidebarPreviewPinActionProps {
  readonly absolutePath?: string
  readonly hostId?: string
  readonly sessionId?: string
  readonly t: (key: string) => string
}

export function SidebarPreviewPinAction({ sessionId, t }: SidebarPreviewPinActionProps): ReactNode {
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const [ctxInfo, setCtxInfo] = useState<{ tabId?: string; sessionId?: string; isFloating: boolean }>(() => ({
    tabId: undefined,
    sessionId,
    isFloating: false,
  }))

  useLayoutEffect(() => {
    const syncContext = () => {
      const resolved = resolveDocumentTabContext(btnRef.current, sessionId)
      setCtxInfo((prev) => (
        prev.tabId === resolved.tabId
        && prev.sessionId === resolved.sessionId
        && prev.isFloating === resolved.isFloating
          ? prev
          : resolved
      ))
    }
    syncContext()

    const el = btnRef.current
    const ObserverCtor = el?.ownerDocument?.defaultView?.MutationObserver
      ?? (typeof MutationObserver === 'function' ? MutationObserver : null)
    if (!el || !ObserverCtor) return undefined

    // DSH flips data-dockkit-host / data-dockkit-float in place without remounting
    // the tab body or firing openTabs; observe ancestors so float transitions auto-pin.
    const observer = new ObserverCtor(syncContext)
    let cursor: Element | null = el.parentElement
    while (cursor) {
      observer.observe(cursor, {
        attributes: true,
        attributeFilter: ['data-dockkit-host', 'data-dockkit-float', 'data-dockkit-content', 'data-sidebar-right-session'],
      })
      cursor = cursor.parentElement
    }
    return () => { observer.disconnect() }
  }, [sessionId])

  const wb = getWorkbenchApi()
  const pinned = useSyncExternalStore(
    (onStoreChange) => (wb?.subscribePreviewSlot ? wb.subscribePreviewSlot(onStoreChange) : () => {}),
    () => Boolean(ctxInfo.sessionId && ctxInfo.tabId && wb?.isPreviewTabPinned?.(ctxInfo.sessionId, ctxInfo.tabId)),
    () => false,
  )

  useEffect(() => {
    if (ctxInfo.isFloating && ctxInfo.sessionId && ctxInfo.tabId && !pinned) {
      wb?.pinPreviewTab?.(ctxInfo.sessionId, ctxInfo.tabId)
    }
  }, [ctxInfo.isFloating, ctxInfo.sessionId, ctxInfo.tabId, pinned, wb])

  const effectivePinned = pinned || ctxInfo.isFloating

  const handleClick = () => {
    const resolved = resolveDocumentTabContext(btnRef.current, sessionId)
    if (!resolved.sessionId || !resolved.tabId) return
    setCtxInfo(resolved)
    if (resolved.isFloating) {
      getWorkbenchApi()?.pinPreviewTab?.(resolved.sessionId, resolved.tabId)
      return
    }
    getWorkbenchApi()?.togglePreviewTabPin?.(resolved.sessionId, resolved.tabId)
  }

  return (
    <button
      ref={btnRef}
      type="button"
      className={`omxsv-headerBtn${effectivePinned ? ' omxsv-headerBtnActive' : ''}`}
      aria-pressed={effectivePinned}
      disabled={ctxInfo.isFloating}
      data-omxsv-pin-tab="true"
      data-omxsv-pinned={effectivePinned ? 'true' : 'false'}
      onClick={handleClick}
    >
      <PinGlyph />
      <span>{effectivePinned ? t('sidebar.pinnedTab') : t('sidebar.pinTab')}</span>
    </button>
  )
}

export interface SidebarPreviewPinMenuItemProps {
  readonly tab?: { readonly id?: string; readonly kind?: string }
  readonly dismiss?: () => void
  readonly sessionId?: string
  readonly t: (key: string) => string
}

export function SidebarPreviewPinMenuItem({ tab, dismiss, sessionId, t }: SidebarPreviewPinMenuItemProps): ReactNode {
  const isTextTab = tab?.kind === 'text' && typeof tab.id === 'string' && tab.id.length > 0
  const wb = getWorkbenchApi()
  const resolvedSessionId = sessionId || wb?.getCurrentSessionId?.() || undefined
  const tabId = isTextTab ? tab.id : undefined

  const pinned = useSyncExternalStore(
    (onStoreChange) => (wb?.subscribePreviewSlot ? wb.subscribePreviewSlot(onStoreChange) : () => {}),
    () => Boolean(resolvedSessionId && tabId && wb?.isPreviewTabPinned?.(resolvedSessionId, tabId)),
    () => false,
  )

  if (!isTextTab || !tabId) return null

  const handleClick = () => {
    if (resolvedSessionId) {
      getWorkbenchApi()?.togglePreviewTabPin?.(resolvedSessionId, tabId)
    }
    dismiss?.()
  }

  return (
    <button
      type="button"
      role="menuitem"
      className="omxsv-menuItem"
      data-omxsv-menu-pin="true"
      data-omxsv-pinned={pinned ? 'true' : 'false'}
      onClick={handleClick}
    >
      <PinGlyph />
      <span>{pinned ? t('sidebar.pinMenuUnpin') : t('sidebar.pinMenuPin')}</span>
    </button>
  )
}
