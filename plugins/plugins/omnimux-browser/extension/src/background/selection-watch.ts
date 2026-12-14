import type { HoveredMedia } from '../content/media-hover/types.ts'
import { parsePageSelection, parseSelectionCapture, type PageSelection } from '../selection.ts'
import type { PanelPresence } from './panel-presence.ts'
import { SelectionTracker, type SelectionSource } from './selection.ts'

export interface SelectionWatchDeps {
  panelPorts: Set<chrome.runtime.Port>
  panelPresence: PanelPresence
  isSettingsLoaded: () => boolean
  isUnrestrictedAccessEnabled: () => boolean
  getSharePageContent: () => 'ask' | 'auto' | 'off'
}

/** Own per-window selection state, watch-arming revisions, and same-window panel media routing. */
export function createSelectionWatchController({
  panelPorts,
  panelPresence,
  isSettingsLoaded,
  isUnrestrictedAccessEnabled,
  getSharePageContent,
}: SelectionWatchDeps) {
  const selections = new SelectionTracker()
  let selectionWatchArmed = false
  /** Distinguishes revisions issued by different MV3 worker lifetimes. */
  const selectionWatchEpoch = crypto.randomUUID()
  /** Orders arm/disarm commands so a slow delivery cannot undo a newer one. */
  let selectionWatchRevision = 0

  function current(windowId: number): PageSelection | null {
    return selections.current(windowId)
  }

  /**
   * Send one window's selection to that window's panels only.
   *
   * A panel must never be offered a quote from a page its own window is not
   * looking at, which also keeps an incognito window's highlight out of a
   * normal window's composer.
   */
  function broadcastSelection(windowId: number): void {
    const payload = { type: 'selection', selection: selections.current(windowId) }
    for (const port of panelPorts) {
      if (panelPresence.windowOf(port) !== windowId) continue
      try { port.postMessage(payload) } catch { /* port already closed */ }
    }
  }

  function broadcastSelections(windowIds: readonly number[]): void {
    for (const windowId of windowIds) broadcastSelection(windowId)
  }

  /** Whether a window currently has a panel that can display its selection. */
  function hasPanelInWindow(windowId: number): boolean {
    return panelPresence.hasPanelInWindow(panelPorts, windowId)
  }

  /**
   * Hand one page media element to the panels of a single window.
   *
   * A capture in one window is never offered to another window's panel, for the
   * same reason its quote is not: the conversation on screen belongs to the page
   * that window is looking at.
   *
   * @returns Whether at least one live panel accepted the message.
   */
  function deliverMediaToPanels(windowId: number, media: HoveredMedia): boolean {
    let delivered = false
    for (const port of panelPresence.portsFor(panelPorts, windowId)) {
      try {
        port.postMessage({ type: 'media.attach', media })
        delivered = true
      } catch { /* port already closed */ }
    }
    return delivered
  }

  /**
   * Tell a frame its quote is gone so re-selecting the same passage reports it
   * again; the content script deduplicates against the last text it sent.
   */
  function resetSelectionDedupe(sources: readonly SelectionSource[]): void {
    for (const { tabId, frameId } of sources) {
      void Promise.resolve(chrome.tabs.sendMessage(
        tabId,
        { type: 'DSH_SELECTION_RESET' },
        { frameId },
      ))
        .catch(() => { /* no content script in this tab */ })
    }
  }

  /** Whether saved privacy settings currently allow page-selection capture. */
  function selectionSharingEnabled(): boolean {
    // Until storage answers, `settings` still holds the defaults. Reporting the
    // default here would arm watchers for a user whose saved choice is `off`.
    return isSettingsLoaded() && (isUnrestrictedAccessEnabled() || getSharePageContent() !== 'off')
  }

  /** Page selections are captured only in a window with an open panel. */
  function selectionWatchEnabled(windowId: number): boolean {
    return selectionSharingEnabled() && hasPanelInWindow(windowId)
  }

  function getWatchVersion(): { epoch: string; revision: number } {
    return { epoch: selectionWatchEpoch, revision: selectionWatchRevision }
  }

  /**
   * Arm or disarm every content script. `selectionchange` fires on each drag in
   * each tab, so the watcher stays off until a panel can actually show a quote.
   *
   * Delivery is asynchronous, so each command carries a revision: a panel that
   * closes and reopens quickly must not leave watchers in the state of whichever
   * `tabs.query` happened to resolve last.
   */
  function syncSelectionWatch(): void {
    const anyEnabled = selectionSharingEnabled()
      && panelPresence.anyPanel(panelPorts)
    const wasArmed = selectionWatchArmed
    selectionWatchArmed = anyEnabled
    const revision = ++selectionWatchRevision
    if (wasArmed && !anyEnabled) {
      resetSelectionDedupe(selections.sourcesWithSelection())
      broadcastSelections(selections.clearAll())
    }
    void Promise.resolve(chrome.tabs.query({})).then((tabs) => {
      if (revision !== selectionWatchRevision) return
      for (const tab of tabs) {
        if (tab.id === undefined) continue
        const enabled = selectionWatchEnabled(tab.windowId)
        void Promise.resolve(chrome.tabs.sendMessage(tab.id, {
          type: 'DSH_SELECTION_WATCH',
          enabled,
          epoch: selectionWatchEpoch,
          revision,
        }))
          .catch(() => { /* no content script in this tab */ })
      }
    }).catch(() => {})
  }

  /**
   * Accept a capture from the page the user is actually looking at.
   *
   * `sender.tab` already carries the tab's window, active state, and incognito
   * flag, so admission needs no `chrome.tabs` call: a background page cannot
   * make the worker query Chrome by moving its own selection in a loop.
   */
  function recordSelection(tab: chrome.tabs.Tab, frameId: number, value: unknown): void {
    if (!selectionWatchEnabled(tab.windowId)) return
    // Only the tab the user is looking at, in its own window, may set a quote.
    if (tab.id === undefined || tab.active !== true) return
    const capture = parseSelectionCapture(value)
    if (capture === null) return
    if (selections.capture({ windowId: tab.windowId, tabId: tab.id, frameId }, capture)) {
      broadcastSelection(tab.windowId)
    }
  }

  function clearSelectionMatching(windowId: number, rawSelection: unknown): void {
    const expected = rawSelection === undefined ? undefined : parsePageSelection(rawSelection)
    if (expected === null) return
    const source = selections.source(windowId)
    const cleared = expected === undefined
      ? selections.clear(windowId)
      : selections.clearIfCurrent(windowId, expected)
    if (cleared && source !== null) resetSelectionDedupe([source])
    // Also repairs a panel that acted on a stale attachment.
    broadcastSelection(windowId)
  }

  function clearWindowSelectionOnDisconnect(windowId: number | undefined): void {
    if (windowId === undefined || hasPanelInWindow(windowId)) return
    const source = selections.source(windowId)
    if (selections.clear(windowId) && source !== null) resetSelectionDedupe([source])
  }

  function clearTabSelection(tabId: number, frameId?: number): void {
    broadcastSelections(selections.clearTab(tabId, frameId))
  }

  function clearWindowSelection(windowId: number): void {
    selections.clear(windowId)
  }

  return {
    current,
    broadcastSelection,
    hasPanelInWindow,
    deliverMediaToPanels,
    selectionWatchEnabled,
    getWatchVersion,
    syncSelectionWatch,
    recordSelection,
    clearSelectionMatching,
    clearWindowSelectionOnDisconnect,
    clearTabSelection,
    clearWindowSelection,
  }
}
