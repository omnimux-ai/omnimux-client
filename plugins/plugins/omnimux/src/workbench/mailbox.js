/**
 * Viewport and RPC mailbox on Host side.
 * Stores last-known viewport from client and coordinates workbench_open_tab RPC waiter.
 *
 * Viewports are keyed by sessionId so concurrent browser tabs / headless probes
 * cannot overwrite each other's active workbench state.
 */

import { randomUUID } from 'node:crypto'
import { isSocialAnalyticsView, isViewportStale, validateEnvelope, validateRpcAck } from './contract.js'

export const RPC_TIMEOUT_MS = 2000

export function createWorkbenchMailbox(options = {}) {
  const hubEvents = options.hubEvents
  const rpcTimeoutMs = options.rpcTimeoutMs || RPC_TIMEOUT_MS

  /** @type {Map<string, object>} sessionId -> viewport envelope */
  const viewportsBySession = new Map()
  /** Most recently updated session (fallback when caller omits sessionId). */
  let lastSessionId = null
  const pendingRpcs = new Map()
  /** @type {Set<(envelope: object) => void>} */
  const viewportListeners = new Set()

  function onViewportUpdate(fn) {
    if (typeof fn !== 'function') return () => {}
    viewportListeners.add(fn)
    return () => {
      viewportListeners.delete(fn)
    }
  }

  function resolveSessionId(envelopeOrId) {
    if (typeof envelopeOrId === 'string' && envelopeOrId) return envelopeOrId
    if (envelopeOrId && typeof envelopeOrId === 'object') {
      const sid = envelopeOrId.sessionId
      if (typeof sid === 'string' && sid) return sid
    }
    return lastSessionId || 'default'
  }

  function updateViewport(envelope) {
    const val = validateEnvelope(envelope)
    if (!val.valid) return { ok: false, error: val.error }
    const sessionId = resolveSessionId(envelope)
    const stored = Object.freeze({
      ...envelope,
      sessionId,
      receivedAt: Date.now(),
    })
    viewportsBySession.set(sessionId, stored)
    lastSessionId = sessionId
    for (const listener of viewportListeners) {
      try {
        listener(stored)
      } catch (err) {
        console.warn('[omnimux/workbench] viewport observer failed:', err instanceof Error ? err.message : String(err))
      }
    }
    return { ok: true, sessionId }
  }

  /**
   * Pick the freshest non-stale viewport, else the freshest any viewport.
   * Used when the caller does not know the session id (tool plane).
   */
  function pickFreshestViewport() {
    let best = null
    for (const vp of viewportsBySession.values()) {
      if (!best || (vp.capturedAt || 0) > (best.capturedAt || 0)) best = vp
    }
    if (!best) return null
    // Prefer a non-stale freshest if available
    let bestFresh = null
    for (const vp of viewportsBySession.values()) {
      if (isViewportStale(vp)) continue
      if (!bestFresh || (vp.capturedAt || 0) > (bestFresh.capturedAt || 0)) bestFresh = vp
    }
    return bestFresh || best
  }

  /**
   * @param {string} [sessionId] optional; when omitted returns the freshest session viewport
   */
  function getActiveView(sessionId) {
    const lastViewport = sessionId
      ? viewportsBySession.get(sessionId)
      : pickFreshestViewport()
    if (!lastViewport) {
      return {
        ok: true,
        stale: true,
        sessionId: sessionId || lastSessionId || null,
        uiContext: null,
      }
    }
    const stale = isViewportStale(lastViewport)
    return {
      ok: true,
      stale,
      sessionId: lastViewport.sessionId || sessionId || null,
      uiContext: lastViewport,
    }
  }

  function hasOpenPanel(sessionId) {
    // The shared viewport may be the last heartbeat from a hidden sibling.
    return hubEvents?.getWindows?.(sessionId).some((window) => {
      const viewport = window.getViewport()
      return viewport?.surface?.panelOpen === true || viewport?.reason === 'no-workbench'
    }) ?? false
  }

  // A turn refresh consumes the Clip snapshot. Ask only for a visible review receipt,
  // directly on live connections so this read cannot be replayed as a navigation.
  function isReviewVisible(sessionId, signal) {
    if (!sessionId || sessionId === 'default' || signal?.aborted) return false
    const windows = hubEvents?.getAllWindows?.() ?? []
    if (!windows.length) return false
    const requestId = randomUUID()
    const timeout = Math.min(rpcTimeoutMs, 600)
    const expiresAt = Date.now() + timeout
    return new Promise(resolve => {
      const finish = () => {
        signal?.removeEventListener('abort', finish)
        clearTimeout(timer)
        pendingRpcs.delete(requestId)
        resolve(false)
      }
      const timer = setTimeout(finish, timeout)
      signal?.addEventListener('abort', finish, { once: true })
      pendingRpcs.set(requestId, { timer, finish, visibleSession: sessionId, windows: new Set(windows), expiresAt, resolve })
      for (const window of windows) window.send('omnimux:workbench:review-visible', { requestId, expiresAt })
    })
  }

  async function confirmVisibleReview(pending, ack, sender, verifySession) {
    if (!pending.windows.has(sender) || !sender.isAlive() || !ack.ok || !ack.applied ||
        ack.code !== 'already-active' || ack.sessionId !== pending.visibleSession ||
        !Number.isFinite(ack.capturedAt)) return { ok: true }

    // The first receipt after a session change can precede its heartbeat.
    // Verify the new session and only let a newer viewport contradict that receipt.
    if (sender.getViewport()?.sessionId !== ack.sessionId && !await verifySession?.(ack.sessionId)) return { ok: true }
    if (!sender.isAlive() || Date.now() >= pending.expiresAt || pendingRpcs.get(ack.requestId) !== pending) return { ok: true }
    const current = sender.getViewport()
    if (current && current.capturedAt > ack.capturedAt && (current.sessionId !== ack.sessionId ||
        !current.surface?.panelOpen || !isSocialAnalyticsView(current.surface.tabId, current.view))) return { ok: true }
    pending.resolve(true)
    return { ok: true }
  }

  function handleRpcAck(ackBody, sender, verifySession) {
    const val = validateRpcAck(ackBody)
    if (!val.valid) return { ok: false, error: val.error }
    const pending = pendingRpcs.get(ackBody.requestId)
    if (!pending) {
      return { ok: false, error: 'unknown-request-id' }
    }
    if (pending.visibleSession) return confirmVisibleReview(pending, ackBody, sender, verifySession)
    // Only a rendered review or foreground confirmation can finish a broadcast early.
    // A second window may still be mounting or visible while a hidden sibling reports background/collapsed.
    if (pending.review || pending.preferForeground) {
      const { background, ...receipt } = ackBody
      if (background === true || receipt.code === 'queued' || receipt.code === 'no-workbench') {
        const shouldReplace = !pending.fallback
          || receipt.applied
          || (pending.fallback.code === 'window-hidden' && receipt.code === 'panel-collapsed')
        if (shouldReplace) pending.fallback = receipt
        return { ok: true }
      }
      if (!receipt.ok || !receipt.applied || !['opened', 'already-active'].includes(receipt.code)) {
        if (!pending.foregroundFailure || receipt.code !== 'background-session') {
          pending.foregroundFailure = receipt
        }
        return { ok: true }
      }
    }
    clearTimeout(pending.timer)
    pendingRpcs.delete(ackBody.requestId)
    const { background: _ignoredBackground, ...cleanAck } = ackBody
    pending.resolve(cleanAck)
    return { ok: true }
  }

  function sendRpc(rpcPayload) {
    if (!hubEvents) {
      return Promise.resolve({ ok: true, applied: false, code: 'no-client' })
    }
    const requestId = rpcPayload.requestId
    const { preferForeground: preferForegroundFlag, ...wirePayload } = rpcPayload
    const multiWindow = (hubEvents?.getAllWindows?.()?.length ?? 0) > 1
    const isAuto = rpcPayload.auto === true
    return new Promise((resolve) => {
      const pending = {
        resolve,
        review: isSocialAnalyticsView(rpcPayload.tabId, rpcPayload.view),
        preferForeground: !isAuto && Boolean(preferForegroundFlag || multiWindow),
      }
      pending.timer = setTimeout(() => {
        pendingRpcs.delete(requestId)
        resolve(pending.foregroundFailure ?? pending.fallback ?? {
          ok: true,
          applied: false,
          code: 'rpc-timeout',
        })
      }, rpcTimeoutMs)

      pendingRpcs.set(requestId, pending)

      hubEvents.emit({
        type: 'omnimux:workbench:rpc',
        // The event replay window outlives a navigation request. Reconnection must not renew it.
        payload: pending.review ? { ...wirePayload, expiresAt: Date.now() + rpcTimeoutMs } : wirePayload,
      })
    })
  }

  function clearPending() {
    for (const [, item] of pendingRpcs.entries()) {
      if (item.visibleSession) {
        item.finish()
        continue
      }
      clearTimeout(item.timer)
      if (item.review || item.preferForeground) item.resolve({ ok: true, applied: false, code: 'rpc-cancelled' })
    }
    pendingRpcs.clear()
  }

  return {
    updateViewport,
    onViewportUpdate,
    getActiveView,
    hasOpenPanel,
    isReviewVisible,
    handleRpcAck,
    sendRpc,
    clearPending,
  }
}
