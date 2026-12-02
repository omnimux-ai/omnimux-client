/**
 * Pure lifecycle registration helpers for the content script entrypoint.
 *
 * Extracted from `content/index.ts` so re-injection listener replacement,
 * selection watcher creation, `DSH_CONTENT_READY` handshaking, and
 * invalidation teardown can be tested directly without top-level module side
 * effects.
 *
 * @module
 */

import { SelectionWatcher } from './selection.ts'
import {
  isExtensionContextInvalidated,
  safeAddChromeListener,
  safeSendRuntimeMessage,
} from '../shared/extension-context.ts'

export const CONTENT_SCRIPT_LISTENER = '__dshBrowserContentScriptListener__'
export const CONTENT_SELECTION_WATCHER = '__dshBrowserSelectionWatcher__'

/**
 * Creates a `SelectionWatcher` whose emits safely relay `DSH_SELECTION` and
 * automatically dispose the watcher if the extension context is invalidated.
 */
export function createContentSelectionWatcher(): SelectionWatcher {
  const watcher = new SelectionWatcher((selection) => {
    void safeSendRuntimeMessage(
      { type: 'DSH_SELECTION', selection },
      { onInvalidated: () => { watcher.dispose() } },
    )
  })
  return watcher
}

/**
 * Replaces any stale listener/watcher from a previous injection, attaches the
 * new `chrome.runtime.onMessage` handler, and announces `DSH_CONTENT_READY`.
 */
export function registerContentScript<TListener extends (...args: any[]) => unknown>(params: {
  onMessage: TListener
  selectionWatcher: SelectionWatcher
}): { dispose: () => void } {
  const { onMessage, selectionWatcher } = params
  const contentGlobal = globalThis as typeof globalThis & {
    [CONTENT_SCRIPT_LISTENER]?: TListener
    [CONTENT_SELECTION_WATCHER]?: { dispose: () => void }
  }

  const previousListener = contentGlobal[CONTENT_SCRIPT_LISTENER]
  if (previousListener !== undefined && typeof chrome !== 'undefined' && chrome !== null) {
    try {
      chrome.runtime?.onMessage?.removeListener?.(previousListener)
    } catch (error) {
      if (typeof console !== 'undefined' && typeof console.debug === 'function') {
        console.debug('[omnimux-browser] stale listener removal skipped:', error)
      }
    }
  }

  // A replaced content script keeps its page listeners until this instance
  // releases them: `selectionchange` is a document listener, not an extension one.
  contentGlobal[CONTENT_SELECTION_WATCHER]?.dispose()
  contentGlobal[CONTENT_SCRIPT_LISTENER] = onMessage
  contentGlobal[CONTENT_SELECTION_WATCHER] = selectionWatcher

  let disposed = false
  let listenerRegistered = true
  let unsubscribeListener = () => {}
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    unsubscribeListener()
    selectionWatcher.dispose()
  }

  unsubscribeListener = safeAddChromeListener(
    () => (typeof chrome !== 'undefined' && chrome !== null ? chrome.runtime?.onMessage : undefined),
    onMessage,
    {
      onInvalidated: () => {
        listenerRegistered = false
        dispose()
      },
    },
  )

  if (!listenerRegistered || isExtensionContextInvalidated()) {
    dispose()
    return { dispose }
  }

  // A navigation action answers before unloading. The replacement content
  // script announces when the new document can accept its automatic snapshot,
  // and learns from the reply whether a side panel wants selection reports.
  void safeSendRuntimeMessage<unknown>(
    { type: 'DSH_CONTENT_READY' },
    { onInvalidated: dispose },
  ).then((response) => {
    if (disposed || typeof response !== 'object' || response === null) return
    const ready = response as {
      selectionWatch?: unknown
      selectionWatchEpoch?: unknown
      selectionWatchRevision?: unknown
    }
    const epoch = typeof ready.selectionWatchEpoch === 'string' ? ready.selectionWatchEpoch : undefined
    const revision = typeof ready.selectionWatchRevision === 'number' ? ready.selectionWatchRevision : undefined
    selectionWatcher.setEnabled(ready.selectionWatch === true, revision, epoch)
  })

  return { dispose }
}
