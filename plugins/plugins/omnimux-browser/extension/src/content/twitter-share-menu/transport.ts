/**
 * Runtime transport from the X share menu content script to the worker.
 *
 * @module
 */

import {
  X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE,
  X_SHARE_TO_INSPIRATION_MESSAGE,
  type XProfileMonitorPayload,
  type XShareSaveOutcome,
  type XShareTweetPayload,
} from '../../background/x-share-save.ts'
import { isExtensionContextInvalidated } from '../../shared/extension-context.ts'

export type XShareSender = (message: Record<string, unknown>) => Promise<unknown>

function readOutcome(
  response: unknown,
  defaultTarget?: 'inspiration' | 'account',
): XShareSaveOutcome {
  const fallback: XShareSaveOutcome = defaultTarget === undefined
    ? { ok: false, code: 'unreachable' }
    : { ok: false, code: 'unreachable', target: defaultTarget }
  if (typeof response !== 'object' || response === null) return fallback
  const result = (response as { result?: unknown }).result
  if (typeof result !== 'object' || result === null) return fallback
  const outcome = result as Partial<XShareSaveOutcome> & { target?: unknown; handle?: unknown }
  const target = outcome.target === 'account' || outcome.target === 'inspiration'
    ? outcome.target
    : defaultTarget
  if (outcome.ok === true && (outcome.code === 'saved' || outcome.code === 'duplicate')) {
    const handle = typeof outcome.handle === 'string' && outcome.handle.trim() !== ''
      ? outcome.handle.trim()
      : undefined
    return {
      ok: true,
      code: outcome.code,
      ...(target === undefined ? {} : { target }),
      ...(handle === undefined ? {} : { handle }),
    }
  }
  if (outcome.ok === false && typeof outcome.code === 'string') {
    return {
      ...outcome,
      ...(target === undefined ? {} : { target }),
    } as XShareSaveOutcome
  }
  return fallback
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
    return readOutcome(response, 'inspiration')
  } catch (error) {
    console.debug('[omnimux-browser] x-share-menu send failed:', error)
    return { ok: false, code: 'unreachable', target: 'inspiration' }
  }
}

/** Send one profile monitor request to the background worker. */
export async function sendXProfileToAccountMonitor(
  payload: XProfileMonitorPayload,
  send: XShareSender = defaultSender,
): Promise<XShareSaveOutcome> {
  try {
    const response = await send({ type: X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE, payload })
    return readOutcome(response, 'account')
  } catch (error) {
    console.debug('[omnimux-browser] x-profile-monitor send failed:', error)
    return { ok: false, code: 'unreachable', target: 'account' }
  }
}
