/**
 * Helpers for calling Chrome extension APIs safely from content scripts after
 * the extension reloads, updates, or is uninstalled in the background.
 *
 * In MV3, orphaned content scripts keep their DOM listeners and timers alive on
 * already-open tabs, while subsequent calls to `chrome.runtime.*`,
 * `chrome.storage.*`, or `chrome.i18n.*` can throw `Extension context invalidated.`
 * **synchronously** before returning a Promise. These wrappers absorb that
 * invalidation cleanly and run optional teardown hooks so orphaned scripts stop
 * firing.
 *
 * @module
 */

const CONTEXT_INVALIDATED_RE = /extension context invalidated/i
const INVALID_EXTENSION_URL_PREFIX = 'chrome-extension://invalid/'

export interface ChromeListenable<T extends (...args: any[]) => unknown> {
  addListener?(listener: T): void
  removeListener?(listener: T): void
}

export interface ContextGuardOptions {
  onInvalidated?: () => void
}

/** Whether `error` indicates Chrome's extension context has been invalidated. */
export function isExtensionContextInvalidatedError(error: unknown): boolean {
  if (error instanceof Error) return CONTEXT_INVALIDATED_RE.test(error.message)
  if (typeof error === 'string') return CONTEXT_INVALIDATED_RE.test(error)
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return CONTEXT_INVALIDATED_RE.test(String((error as { message?: unknown }).message ?? ''))
  }
  return false
}

/**
 * Whether a present `chrome.runtime` object reports an invalidated extension.
 *
 * Only treats an explicit falsy `id` property (`'id' in runtime && !runtime.id`)
 * as invalidated so unit-test stubs that omit `id` continue working unchanged.
 */
export function isExtensionContextInvalidated(): boolean {
  if (typeof chrome === 'undefined' || chrome === null) return false
  try {
    const runtime = chrome.runtime
    if (runtime === undefined || runtime === null) return false
    return 'id' in runtime && !runtime.id
  } catch (error) {
    return isExtensionContextInvalidatedError(error) || true
  }
}

function logDegraded(context: string, error: unknown): void {
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug(`[omnimux-browser] ${context}:`, error)
  }
}

/**
 * Sends a `chrome.runtime` message without leaking synchronous invalidation
 * errors or unhandled rejections.
 */
export async function safeSendRuntimeMessage<T = unknown>(
  message: unknown,
  options?: ContextGuardOptions,
): Promise<T | undefined> {
  if (typeof chrome === 'undefined' || chrome === null) return undefined
  if (isExtensionContextInvalidated()) {
    options?.onInvalidated?.()
    return undefined
  }
  try {
    const runtime = chrome.runtime
    if (typeof runtime?.sendMessage !== 'function') return undefined
    const pending = runtime.sendMessage(message)
    return await Promise.resolve(pending as T | Promise<T>)
  } catch (error) {
    if (isExtensionContextInvalidatedError(error) || isExtensionContextInvalidated()) {
      options?.onInvalidated?.()
      return undefined
    }
    logDegraded('runtime.sendMessage skipped', error)
    return undefined
  }
}

/**
 * Resolves an extension URL or returns `null` when unavailable or invalidated
 * (including Chrome's `chrome-extension://invalid/` sentinel URL).
 */
export function safeGetRuntimeUrl(path: string, options?: ContextGuardOptions): string | null {
  if (typeof chrome === 'undefined' || chrome === null) return null
  if (isExtensionContextInvalidated()) {
    options?.onInvalidated?.()
    return null
  }
  try {
    const runtime = chrome.runtime
    if (typeof runtime?.getURL !== 'function') return null
    const url = runtime.getURL(path)
    if (typeof url !== 'string' || url === '' || url.startsWith(INVALID_EXTENSION_URL_PREFIX)) {
      options?.onInvalidated?.()
      return null
    }
    return url
  } catch (error) {
    if (isExtensionContextInvalidatedError(error) || isExtensionContextInvalidated()) {
      options?.onInvalidated?.()
      return null
    }
    logDegraded('runtime.getURL skipped', error)
    return null
  }
}

/** Reads `chrome.i18n.getUILanguage()` safely, returning `''` when unavailable. */
export function safeGetUiLanguage(): string {
  if (typeof chrome === 'undefined' || chrome === null) return ''
  if (isExtensionContextInvalidated()) return ''
  try {
    const lang = chrome.i18n?.getUILanguage?.()
    return typeof lang === 'string' ? lang : ''
  } catch (error) {
    if (!isExtensionContextInvalidatedError(error)) {
      logDegraded('i18n.getUILanguage skipped', error)
    }
    return ''
  }
}

/**
 * Attaches an extension event listener and returns an idempotent cleanup
 * callback that safely absorbs invalidation throws on both subscribe and
 * unsubscribe.
 */
export function safeAddChromeListener<T extends (...args: any[]) => unknown>(
  getEvent: () => ChromeListenable<T> | undefined | null,
  listener: T,
  options?: ContextGuardOptions,
): () => void {
  if (typeof chrome === 'undefined' || chrome === null) return () => {}
  if (isExtensionContextInvalidated()) {
    options?.onInvalidated?.()
    return () => {}
  }
  try {
    const event = getEvent()
    if (typeof event?.addListener !== 'function') return () => {}
    event.addListener(listener)
  } catch (error) {
    if (isExtensionContextInvalidatedError(error) || isExtensionContextInvalidated()) {
      options?.onInvalidated?.()
      return () => {}
    }
    logDegraded('listener registration skipped', error)
    return () => {}
  }

  let removed = false
  return () => {
    if (removed) return
    removed = true
    if (typeof chrome === 'undefined' || chrome === null) return
    try {
      getEvent()?.removeListener?.(listener)
    } catch (error) {
      if (isExtensionContextInvalidatedError(error) || isExtensionContextInvalidated()) {
        options?.onInvalidated?.()
        return
      }
      logDegraded('listener removal skipped', error)
    }
  }
}

/** Invokes a content message `sendResponse` callback without throwing if closed. */
export function safeInvokeSendResponse<T>(sendResponse: (response: T) => void, payload: T): void {
  try {
    sendResponse(payload)
  } catch (error) {
    if (!isExtensionContextInvalidatedError(error)) {
      logDegraded('sendResponse skipped', error)
    }
  }
}
