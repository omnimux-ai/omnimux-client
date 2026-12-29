/**
 * Runtime transport from the X share menu content script to the worker.
 *
 * @module
 */

import {
  X_SHARE_TO_INSPIRATION_MESSAGE,
  type XShareSaveOutcome,
  type XShareTweetPayload,
} from '../../background/x-share-save.ts'
import { isExtensionContextInvalidated } from '../../shared/extension-context.ts'

export type XShareSender = (message: Record<string, unknown>) => Promise<unknown>

function readOutcome(response: unknown): XShareSaveOutcome {
  if (typeof response !== 'object' || response === null) return { ok: false, code: 'unreachable' }
  const result = (response as { result?: unknown }).result
  if (typeof result !== 'object' || result === null) return { ok: false, code: 'unreachable' }
  const outcome = result as Partial<XShareSaveOutcome>
  if (outcome.ok === true && (outcome.code === 'saved' || outcome.code === 'duplicate')) {
    return { ok: true, code: outcome.code }
  }
  if (outcome.ok === false && typeof outcome.code === 'string') {
    return outcome as XShareSaveOutcome
  }
  return { ok: false, code: 'unreachable' }
}

function defaultSender(message: Record<string, unknown>): Promise<unknown> {
  if (typeof chrome === 'undefined' || chrome === null || isExtensionContextInvalidated()) {
    return Promise.reject(new Error('runtime messaging unavailable'))
  }
  try {
    if (typeof chrome.runtime?.sendMessage !== 'function') {
      return Promise.reject(new Error('runtime messaging unavailable'))
    }
    return Promise.resolve(chrome.runtime.sendMessage(message))
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}

/** Send one tweet save request to the background worker. */
export async function sendXShareToInspiration(
  payload: XShareTweetPayload,
  send: XShareSender = defaultSender,
): Promise<XShareSaveOutcome> {
  try {
    const response = await send({ type: X_SHARE_TO_INSPIRATION_MESSAGE, payload })
    return readOutcome(response)
  } catch (error) {
    console.debug('[omnimux-browser] x-share-menu send failed:', error)
    return { ok: false, code: 'unreachable' }
  }
}
