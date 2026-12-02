/**
 * Panel ↔ background port client. The panel never touches the bridge or the
 * gateway directly; everything goes through the service worker's port.
 *
 * @module
 */

import type { BridgeCaps, RespondResult } from 'omnimux-browser/src/protocol.ts'
import type { ServerFrame } from 'omnimux-browser/src/protocol.ts'
import type { BridgeConnection, BridgeState } from '../background/bridge.ts'
export type { BridgeConnection } from '../background/bridge.ts'
import type { Settings } from '../background/index.ts'
import type { DevToolsState } from '../background/devtools-controller.ts'
import type { TabAffinityDecision, TabAffinityState } from '../background/tab-affinity.ts'
import type { ApprovalDecision, ApprovalRequest } from '../security/approval.ts'
import { parsePageSelection, type PageSelection } from '../selection.ts'
import { getUiLocale } from '../i18n.ts'

/** Panel-side subset of the extension settings. */
export type PanelSettings = Settings

/**
 * Deadline for one settings write. The background replies only after the write
 * is persisted, so this bounds how long the settings view can wait before it
 * reports the save as failed instead of waiting forever.
 */
const SETTINGS_SAVE_TIMEOUT_MS = 10_000

interface RpcFailurePayload {
  code?: unknown
  message?: unknown
  details?: unknown
}

/** The carrier has both native results and complete Host response envelopes. */
function hostBusinessResult(value: unknown):
  | { ok: true; value: unknown }
  | { ok: false; error: RpcFailurePayload }
  | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const envelope = value as Record<string, unknown>
  if (envelope.type !== 'server-response' || typeof envelope.rpcId !== 'string' || envelope.rpcId.length === 0) return null
  const result = envelope.result
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return null
  const business = result as Record<string, unknown>
  if (business.ok === true && Object.hasOwn(business, 'value')) return { ok: true, value: business.value }
  if (business.ok !== false || typeof business.error !== 'object' || business.error === null || Array.isArray(business.error)) return null
  const error = business.error as Record<string, unknown>
  if (typeof error.code !== 'string' || typeof error.message !== 'string'
    || typeof error.details !== 'object' || error.details === null || Array.isArray(error.details)) return null
  return { ok: false, error }
}

interface RpcResultMessage {
  type: 'rpc.result'
  id: string
  ok: boolean
  result?: unknown
  error?: RpcFailurePayload
}

interface RespondResultMessage {
  type: 'respond.result'
  id: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
}

interface SettingsResultMessage {
  type: 'settings.result'
  id: string
  ok: boolean
  error?: { message?: unknown }
}

interface StatusMessage {
  type: 'status'
  state: BridgeState
  caps: BridgeCaps | null
  connection?: BridgeConnection
  /** Connection settings a pairing just bound, for an already-open panel to fill in. */
  settings?: { bridgeUrl: string; token: string }
  pairingOutcome?: { state: 'cancelled' | 'expired' }
}

interface DevToolsStateMessage {
  type: 'devtools.state'
  state: DevToolsState
}

interface EventMessage {
  type: 'event'
  frame: ServerFrame
}

interface ApprovalRequestMessage {
  type: 'approval.request'
  request: ApprovalRequest
}

interface ApprovalResolvedMessage {
  type: 'approval.resolved'
  id: string
}

interface TabAffinityMessage {
  type: 'tab-affinity'
  state: TabAffinityState
}

interface TabAffinityRebindResultMessage {
  type: 'tab-affinity.rebind.result'
  id: string
  ok: boolean
  error?: { code: string; message: string }
}

interface SelectionMessage {
  type: 'selection'
  selection: unknown
}

interface SessionResumeHintMessage {
  type: 'session.resume-hint'
  sessionId: string | null
}

interface MediaAttachMessage {
  type: 'media.attach'
  media: unknown
}

interface TaskLocateMessage {
  type: 'task.locate'
  sessionId: string
  turn: number
}

type BackgroundMessage = RpcResultMessage | RespondResultMessage | SettingsResultMessage | StatusMessage | DevToolsStateMessage | EventMessage | ApprovalRequestMessage | ApprovalResolvedMessage | TabAffinityMessage | TabAffinityRebindResultMessage | SelectionMessage | SessionResumeHintMessage | MediaAttachMessage | TaskLocateMessage

/**
 * One page media element a capsule sent into this conversation.
 *
 * The payload arrives from a page, so every field the panel acts on is validated
 * here rather than trusted: an address it cannot download must never reach the
 * draft intake.
 */
export interface HoveredMediaMessage {
  id: string
  type: 'image' | 'video'
  src: string
  previewSrc: string
  alt?: string
}

/** Validates one page-media payload, or `null` when it is unusable. */
export function parseHoveredMediaMessage(value: unknown): HoveredMediaMessage | null {
  if (typeof value !== 'object' || value === null) return null
  const media = value as { id?: unknown; type?: unknown; src?: unknown; previewSrc?: unknown; alt?: unknown }
  if (typeof media.id !== 'string' || media.id === '') return null
  if (typeof media.src !== 'string' || media.src === '') return null
  if (media.type !== 'image' && media.type !== 'video') return null
  const previewSrc = typeof media.previewSrc === 'string' && media.previewSrc !== '' ? media.previewSrc : media.src
  return {
    id: media.id,
    type: media.type,
    src: media.src,
    previewSrc,
    alt: typeof media.alt === 'string' ? media.alt : undefined,
  }
}

/** Structured gateway failure retained for product-level error handling. */
export class PanelRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: unknown = {},
  ) {
    super(message)
    this.name = 'PanelRpcError'
  }
}

function panelRpcError(failure: RpcFailurePayload | undefined, fallbackMessage: string): PanelRpcError {
  return new PanelRpcError(
    typeof failure?.code === 'string' ? failure.code : 'rpc-failed',
    typeof failure?.message === 'string' ? failure.message : fallbackMessage,
    failure?.details ?? {},
  )
}

/** The panel API surface. */
export interface PanelApi {
  rpc<T = unknown>(method: string, payload?: unknown, connectionId?: string): Promise<T>
  respond(rpcId: string, result: RespondResult): Promise<unknown>
  onStatus(callback: (
    state: BridgeState,
    caps: BridgeCaps | null,
    boundSettings?: { bridgeUrl: string; token: string },
    connection?: BridgeConnection,
    pairingOutcome?: { state: 'cancelled' | 'expired' },
  ) => void): () => void
  onDevTools?(callback: (state: DevToolsState) => void): () => void
  onEvent(callback: (frame: ServerFrame) => void): () => void
  onApprovalRequest(callback: (request: ApprovalRequest) => void): () => void
  onApprovalResolved(callback: (id: string) => void): () => void
  onTabAffinity(callback: (state: TabAffinityState) => void): () => void
  onSelection(callback: (selection: PageSelection | null) => void): () => void
  onSessionResumeHint(callback: (sessionId: string | null) => void): () => void
  /** Background-delivered task-completion locate request (session + turn). */
  onTaskLocate(callback: (target: { sessionId: string; turn: number }) => void): () => void
  /**
   * Page media the capsule sent into the conversation this panel is showing.
   *
   * This is the channel an already-open side panel takes media over: the capsule
   * asks the worker first, and only reaches the floating workstation when no
   * panel is connected.
   */
  onMediaAttach(callback: (media: HoveredMediaMessage) => void): () => void
  respondToApproval(id: string, decision: ApprovalDecision): Promise<void>
  resolveTabAffinity(revision: number, decision: TabAffinityDecision, sessionId: string | null): Promise<void>
  rebindTabAffinity(): Promise<void>
  /** Clear all selection state, or only the exact selection supplied. */
  clearSelection(selection?: PageSelection): Promise<void>
  /** Scope this panel's selections to its own browser window. */
  registerWindow(windowId: number): Promise<void>
  setActiveSession(sessionId: string, isNew?: boolean): Promise<void>
  updateSettings(settings: Partial<PanelSettings>): Promise<void>
  requestStatus(): Promise<void>
}

/** Connect to the background service worker and return the panel API. */
export function connectPanel(): PanelApi {
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  const pendingResponses = new Map<string, {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  const pendingSettings = new Map<string, {
    resolve: () => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  const pendingRebinds = new Map<string, {
    resolve: () => void
    reject: (error: Error) => void
  }>()
  const statusListeners = new Set<(
    state: BridgeState,
    caps: BridgeCaps | null,
    boundSettings?: { bridgeUrl: string; token: string },
    connection?: BridgeConnection,
    pairingOutcome?: { state: 'cancelled' | 'expired' },
  ) => void>()
  const devToolsListeners = new Set<(state: DevToolsState) => void>()
  const eventListeners = new Set<(frame: ServerFrame) => void>()
  const approvalListeners = new Set<(request: ApprovalRequest) => void>()
  const approvalResolvedListeners = new Set<(id: string) => void>()
  const tabAffinityListeners = new Set<(state: TabAffinityState) => void>()
  const selectionListeners = new Set<(selection: PageSelection | null) => void>()
  const sessionResumeHintListeners = new Set<(sessionId: string | null) => void>()
  const taskLocateListeners = new Set<(target: { sessionId: string; turn: number }) => void>()
  const mediaAttachListeners = new Set<(media: HoveredMediaMessage) => void>()

  let port: chrome.runtime.Port | null = null
  let reconnectPromise: Promise<chrome.runtime.Port> | null = null

  function onMessage(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const msg = message as BackgroundMessage
    switch (msg.type) {
      case 'rpc.result': {
        const entry = pending.get(msg.id)
        if (entry === undefined) return
        pending.delete(msg.id)
        const business = hostBusinessResult(msg.result)
        if (!msg.ok || business?.ok === false) {
          entry.reject(panelRpcError(
            !msg.ok ? msg.error : business?.ok === false ? business.error : undefined,
            getUiLocale() === 'zh' ? 'RPC 请求失败' : 'RPC request failed',
          ))
        } else {
          entry.resolve(business?.ok === true ? business.value : msg.result)
        }
        break
      }
      case 'respond.result': {
        const entry = pendingResponses.get(msg.id)
        if (entry === undefined) return
        pendingResponses.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.ok) entry.resolve(msg.result)
        else entry.reject(new Error(msg.error?.message
          ?? (getUiLocale() === 'zh' ? '回答提交失败' : 'Failed to send the answer')))
        break
      }
      case 'settings.result': {
        const entry = pendingSettings.get(msg.id)
        if (entry === undefined) return
        pendingSettings.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.ok) entry.resolve()
        else entry.reject(new Error(typeof msg.error?.message === 'string'
          ? msg.error.message
          : (getUiLocale() === 'zh' ? '保存设置失败' : 'Failed to save settings')))
        break
      }
      case 'status':
        for (const listener of statusListeners) {
          if (msg.pairingOutcome === undefined) listener(msg.state, msg.caps, msg.settings, msg.connection)
          else listener(msg.state, msg.caps, msg.settings, msg.connection, msg.pairingOutcome)
        }
        break
      case 'devtools.state':
        for (const listener of devToolsListeners) listener(msg.state)
        break
      case 'event':
        for (const listener of eventListeners) listener(msg.frame)
        break
      case 'approval.request':
        for (const listener of approvalListeners) listener(msg.request)
        break
      case 'approval.resolved':
        for (const listener of approvalResolvedListeners) listener(msg.id)
        break
      case 'tab-affinity':
        for (const listener of tabAffinityListeners) listener(msg.state)
        break
      case 'selection': {
        // The page owns this text; validate it again on the way into the UI.
        const selection = parsePageSelection(msg.selection)
        for (const listener of selectionListeners) listener(selection)
        break
      }
      case 'tab-affinity.rebind.result': {
        const entry = pendingRebinds.get(msg.id)
        if (entry === undefined) return
        pendingRebinds.delete(msg.id)
        if (msg.ok) entry.resolve()
        else entry.reject(new Error(msg.error?.message
          ?? (getUiLocale() === 'zh' ? '无法绑定当前标签页' : 'Failed to bind the current tab')))
        break
      }
      case 'session.resume-hint':
        for (const listener of sessionResumeHintListeners) listener(msg.sessionId)
        break
      case 'task.locate': {
        const target = msg as { sessionId?: unknown; turn?: unknown }
        if (typeof target.sessionId === 'string' && typeof target.turn === 'number') {
          for (const listener of taskLocateListeners) listener({ sessionId: target.sessionId, turn: target.turn })
        }
        break
      }
      case 'media.attach': {
        // The page owns this payload; validate it again on the way into the UI.
        const media = parseHoveredMediaMessage(msg.media)
        if (media === null) break
        for (const listener of mediaAttachListeners) listener(media)
        break
      }
    }
  }

  function connectionError(cause?: unknown): Error {
    const fallback = getUiLocale() === 'zh' ? '后台连接已断开' : 'Background connection lost'
    return cause instanceof Error ? cause : new Error(fallback)
  }

  function failAll(error: Error, preserve?: { kind: 'rpc' | 'respond' | 'rebind' | 'settings'; id: string }): void {
    for (const [id, entry] of pending) {
      if (preserve?.kind === 'rpc' && preserve.id === id) continue
      entry.reject(error)
      pending.delete(id)
    }
    for (const [id, entry] of pendingResponses) {
      if (preserve?.kind === 'respond' && preserve.id === id) continue
      clearTimeout(entry.timer)
      entry.reject(error)
      pendingResponses.delete(id)
    }
    for (const [id, entry] of pendingRebinds) {
      if (preserve?.kind === 'rebind' && preserve.id === id) continue
      entry.reject(error)
      pendingRebinds.delete(id)
    }
    for (const [id, entry] of pendingSettings) {
      if (preserve?.kind === 'settings' && preserve.id === id) continue
      clearTimeout(entry.timer)
      entry.reject(error)
      pendingSettings.delete(id)
    }
  }

  function attach(next: chrome.runtime.Port): chrome.runtime.Port {
    port = next
    next.onMessage.addListener((message) => { if (port === next) onMessage(message) })
    next.onDisconnect.addListener(() => {
      if (port !== next) return
      invalidate(next, connectionError())
      // Firefox event pages and extension reloads can invalidate a live Port.
      // Reconnect once while the panel is still open; later sends share the
      // same attempt instead of opening competing ports.
      void ensurePort(150).catch(() => {})
    })
    return next
  }

  function ensurePort(delayMs = 0): Promise<chrome.runtime.Port> {
    if (port !== null) return Promise.resolve(port)
    if (reconnectPromise !== null) return reconnectPromise

    const attempt = new Promise<void>((resolve) => { setTimeout(resolve, delayMs) })
      .then(() => port ?? attach(chrome.runtime.connect({ name: 'dsh-panel' })))
    reconnectPromise = attempt
    void attempt.then(
      () => { if (reconnectPromise === attempt) reconnectPromise = null },
      () => { if (reconnectPromise === attempt) reconnectPromise = null },
    )
    return attempt
  }

  function invalidate(
    stale: chrome.runtime.Port,
    error: Error,
    preserve?: { kind: 'rpc' | 'respond' | 'rebind' | 'settings'; id: string },
  ): void {
    if (port !== stale) return
    port = null
    failAll(error, preserve)
    for (const listener of statusListeners) listener('stopped', null)
  }

  /**
   * Post once on the live port. Calls made during reconnect wait for the shared
   * replacement; a synchronous stale-port failure retries only the message
   * that is known not to have been accepted. Requests already accepted by the
   * old port are rejected by invalidate() and are never replayed.
   */
  function send(
    message: unknown,
    preserve?: { kind: 'rpc' | 'respond' | 'rebind' | 'settings'; id: string },
  ): Promise<void> {
    const current = port
    if (current !== null) {
      try {
        current.postMessage(message)
        return Promise.resolve()
      } catch (cause) {
        invalidate(current, connectionError(cause), preserve)
      }
    }

    return ensurePort(150).then((next) => {
      try {
        next.postMessage(message)
      } catch (cause) {
        const error = connectionError(cause)
        invalidate(next, error)
        throw error
      }
    })
  }

  try {
    attach(chrome.runtime.connect({ name: 'dsh-panel' }))
  } catch {
    void ensurePort(150).catch(() => {})
  }

  return {
    rpc<T>(method: string, payload?: unknown, connectionId?: string): Promise<T> {
      const id = crypto.randomUUID()
      return new Promise<T>((resolve, reject) => {
        const entry = { resolve: (value: unknown) => resolve(value as T), reject }
        pending.set(id, entry)
        void send(
          { type: 'rpc', id, method, payload, ...(connectionId === undefined ? {} : { connectionId }) },
          { kind: 'rpc', id },
        ).catch((error: unknown) => {
          if (pending.get(id) !== entry) return
          pending.delete(id)
          reject(connectionError(error))
        })
      })
    },
    respond(rpcId, result) {
      const id = crypto.randomUUID()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingResponses.delete(id)
          reject(new Error(getUiLocale() === 'zh' ? '回答提交超时，请重试' : 'Sending the answer timed out. Try again.'))
        }, 35_000)
        const entry = { resolve, reject, timer }
        pendingResponses.set(id, entry)
        void send(
          { type: 'respond', id, rpcId, result },
          { kind: 'respond', id },
        ).catch((error: unknown) => {
          if (pendingResponses.get(id) !== entry) return
          pendingResponses.delete(id)
          clearTimeout(timer)
          reject(connectionError(error))
        })
      })
    },
    onStatus(callback) {
      statusListeners.add(callback)
      return () => { statusListeners.delete(callback) }
    },
    onDevTools(callback) {
      devToolsListeners.add(callback)
      return () => { devToolsListeners.delete(callback) }
    },
    onEvent(callback) {
      eventListeners.add(callback)
      return () => { eventListeners.delete(callback) }
    },
    onApprovalRequest(callback) {
      approvalListeners.add(callback)
      return () => { approvalListeners.delete(callback) }
    },
    onApprovalResolved(callback) {
      approvalResolvedListeners.add(callback)
      return () => { approvalResolvedListeners.delete(callback) }
    },
    onTabAffinity(callback) {
      tabAffinityListeners.add(callback)
      return () => { tabAffinityListeners.delete(callback) }
    },
    onSelection(callback) {
      selectionListeners.add(callback)
      return () => { selectionListeners.delete(callback) }
    },
    onSessionResumeHint(callback) {
      sessionResumeHintListeners.add(callback)
      return () => { sessionResumeHintListeners.delete(callback) }
    },
    onTaskLocate(callback) {
      taskLocateListeners.add(callback)
      return () => { taskLocateListeners.delete(callback) }
    },
    onMediaAttach(callback) {
      mediaAttachListeners.add(callback)
      return () => { mediaAttachListeners.delete(callback) }
    },
    respondToApproval(id, decision) {
      return send({ type: 'approval.response', id, decision })
    },
    resolveTabAffinity(revision, decision, sessionId) {
      return send({ type: 'tab-affinity.response', revision, decision, sessionId })
    },
    rebindTabAffinity() {
      const id = crypto.randomUUID()
      return new Promise<void>((resolve, reject) => {
        const entry = { resolve, reject }
        pendingRebinds.set(id, entry)
        void send(
          { type: 'tab-affinity.rebind', id },
          { kind: 'rebind', id },
        ).catch((cause: unknown) => {
          if (pendingRebinds.get(id) !== entry) return
          pendingRebinds.delete(id)
          reject(connectionError(cause))
        })
      })
    },
    clearSelection(selection) {
      return send({ type: 'selection.clear', ...(selection === undefined ? {} : { selection }) })
    },
    registerWindow(windowId) {
      return send({ type: 'panel.window', windowId })
    },
    setActiveSession(sessionId, isNew) {
      return send({ type: 'session.active', sessionId, isNew })
    },
    updateSettings(next) {
      const id = crypto.randomUUID()
      return new Promise<void>((resolve, reject) => {
        // The background answers only after it has persisted the write. A lost
        // or never-sent answer would otherwise leave the caller's promise
        // pending forever, which the settings view can only render as a click
        // that did nothing; the deadline turns that into a retryable failure.
        const entry = {
          resolve,
          reject,
          timer: setTimeout(() => {
            if (pendingSettings.get(id) !== entry) return
            pendingSettings.delete(id)
            reject(new Error(getUiLocale() === 'zh'
              ? '未收到本地服务的回执，设置可能未保存，请稍后重试。'
              : 'No reply from the local service; the settings may not be saved. Please retry.'))
          }, SETTINGS_SAVE_TIMEOUT_MS),
        }
        pendingSettings.set(id, entry)
        void send(
          { type: 'settings', id, settings: next },
          { kind: 'settings', id },
        ).catch((cause: unknown) => {
          if (pendingSettings.get(id) !== entry) return
          pendingSettings.delete(id)
          clearTimeout(entry.timer)
          reject(connectionError(cause))
        })
      })
    },
    requestStatus() {
      return send({ type: 'request-status' })
    },
  }
}
