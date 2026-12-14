import {
  BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD,
  type BridgeCaps,
} from 'omnimux-browser/src/protocol.ts'
import { getUiLocale } from '../i18n.ts'
import type { ApprovalAuthorization, ApprovalPrompt } from '../security/approval.ts'
import type { Settings } from './bridge-discovery.ts'
import type { DebuggerBroker } from './debugger-broker.ts'
import type { DevToolsController } from './devtools-controller.ts'
import type { FocusedWindowTracker } from './focused-window.ts'
import { bindOpenedTabAffinity } from './open-tab-binding.ts'
import type { PanelPresence } from './panel-presence.ts'
import type { PageSessionContextTracker } from './session-continuity.ts'
import type { AffinityTab, TabAffinityController, TabAffinityDecision } from './tab-affinity.ts'
import { dispatchToolCall, resetInputState, resetTabSnapshot, type ToolAnswer } from './tools.ts'

export const TAB_AFFINITY_STORAGE_KEY = 'dshTabAffinity'
export const TAB_AFFINITY_REBIND_TIMEOUT_MS = 10_000

type StoredTabAffinity =
  | { controlledTabId: number; keptActiveTabId?: number; pinned?: true; sessionTabs?: Record<string, AffinityTab>; focusedSessionId?: string }
  | { lost: true; sessionTabs?: Record<string, AffinityTab>; focusedSessionId?: string }

interface ActiveFollowRefresh {
  controller: AbortController
  unrestrictedAccess: boolean
  settled: Promise<void>
  settle: () => void
}

/** Error raised when explicit active-tab rebinding fails, times out, or cancels. */
export class TabAffinityRebindError extends Error {
  constructor(readonly code: 'no-active-tab' | 'timeout' | 'cancelled', message: string) {
    super(message)
    this.name = 'TabAffinityRebindError'
  }
}

export function rebindAbortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new TabAffinityRebindError('cancelled', getUiLocale() === 'zh' ? '标签页绑定已取消' : 'Tab binding was cancelled')
}

export function throwIfRebindAborted(signal: AbortSignal): void {
  if (signal.aborted) throw rebindAbortReason(signal)
}

/** Reject promptly on cancellation while safely consuming a late Chrome promise. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(rebindAbortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(rebindAbortReason(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) reject(rebindAbortReason(signal))
        else resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export function summarizeTab(tab: chrome.tabs.Tab): AffinityTab | null {
  if (tab.id === undefined) return null
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    title: tab.title ?? '',
    url: tab.url ?? '',
  }
}

export function validSessionId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export function affinityFailure(kind: 'handoff' | 'lost' | 'missing'): ToolAnswer {
  if (kind === 'handoff') {
    return {
      ok: false,
      error: { code: 'action-failed', message: 'The user switched tabs, so browser operations are paused. In the side panel, choose whether to keep the previous page or follow the current page.' },
    }
  }
  if (kind === 'lost') {
    return {
      ok: false,
      error: { code: 'content-unavailable', message: 'The controlled tab was closed. Select the current page in the side panel before retrying.' },
    }
  }
  return { ok: false, error: { code: 'no-active-tab', message: 'No active tab is available for browser operations.' } }
}

export interface TabAffinityRuntimeDeps {
  tabAffinity: TabAffinityController
  focusedWindow: FocusedWindowTracker
  pageSessionContexts: PageSessionContextTracker
  panelPorts: Set<chrome.runtime.Port>
  panelPresence: PanelPresence
  panelActiveSessions: WeakMap<chrome.runtime.Port, string>
  getSettings: () => Pick<Settings, 'sharePageContent'>
  getCaps: () => BridgeCaps | null
  isUnrestrictedAccessEnabled: () => boolean
  broadcastTabAffinity: () => void
  cancelPendingApprovals: (sessionId?: string) => void
  authorizeToolCall: (
    prompt: ApprovalPrompt,
    signal: AbortSignal,
    windowId: number,
    sessionId?: string,
    unrestrictedAccess?: boolean,
  ) => Promise<ApprovalAuthorization>
  gatewayRpc: (method: string, payload: unknown, options?: { timeoutMs?: number }) => Promise<unknown>
  devtoolsController: DevToolsController
  debuggerBroker: DebuggerBroker
  clearTabSelection: (tabId: number, frameId?: number) => void
  clearWindowSelection: (windowId: number) => void
}

/** Own tab-affinity persistence, active-tab synchronization, follow refreshes, and Chrome tab/window events. */
export function createTabAffinityRuntime({
  tabAffinity,
  focusedWindow,
  pageSessionContexts,
  panelPorts,
  panelPresence,
  panelActiveSessions,
  getSettings,
  getCaps,
  isUnrestrictedAccessEnabled,
  broadcastTabAffinity,
  cancelPendingApprovals,
  authorizeToolCall,
  gatewayRpc,
  devtoolsController,
  debuggerBroker,
  clearTabSelection,
  clearWindowSelection,
}: TabAffinityRuntimeDeps) {
  let lastPersistedAffinity: string | undefined
  let affinityPersistence = Promise.resolve()
  /** Per-session snapshot refreshes preserve prompt ordering without cross-session cancellation. */
  const sessionSnapshotRefreshes = new Map<string, Promise<void>>()
  const activeFollowRefreshes = new Map<string, ActiveFollowRefresh>()

  function storedAffinity(): StoredTabAffinity | null {
    const state = tabAffinity.snapshot()
    const sessionTabs = tabAffinity.sessionMap()
    const hasSessionTabs = Object.keys(sessionTabs).length > 0
    const focusedSessionId = tabAffinity.focusedSession()
    const focus = focusedSessionId === null ? {} : { focusedSessionId }
    if (state.controlled !== null) {
      return {
        controlledTabId: state.controlled.tabId,
        ...(state.status === 'background' && state.active !== null
          ? { keptActiveTabId: state.active.tabId }
          : {}),
        ...(state.pinned ? { pinned: true as const } : {}),
        ...(hasSessionTabs ? { sessionTabs } : {}),
        ...focus,
      }
    }
    return state.status === 'lost'
      ? { lost: true, ...(hasSessionTabs ? { sessionTabs } : {}), ...focus }
      : (hasSessionTabs ? { lost: true, sessionTabs, ...focus } : null)
  }

  function persistTabAffinity(): void {
    const record = storedAffinity()
    const serialized = JSON.stringify(record)
    if (serialized === lastPersistedAffinity) return
    lastPersistedAffinity = serialized
    affinityPersistence = affinityPersistence.catch(() => {}).then(async () => {
      if (record === null) await chrome.storage.session.remove(TAB_AFFINITY_STORAGE_KEY)
      else await chrome.storage.session.set({ [TAB_AFFINITY_STORAGE_KEY]: record })
    }).catch(() => {
      if (lastPersistedAffinity === serialized) lastPersistedAffinity = undefined
    })
  }

  function observeActiveSummary(summary: AffinityTab): void {
    const previousStatus = tabAffinity.snapshot().status
    if (!tabAffinity.observeActive(summary)) return
    if (previousStatus !== 'handoff' && tabAffinity.snapshot().status === 'handoff') {
      const focused = tabAffinity.focusedSession()
      if (focused !== null) {
        activeFollowRefreshes.get(focused)?.controller.abort()
        cancelPendingApprovals(focused)
      } else {
        cancelPendingApprovals()
      }
    }
    persistTabAffinity()
    broadcastTabAffinity()
  }

  function observeActiveTab(tab: chrome.tabs.Tab): void {
    const summary = summarizeTab(tab)
    if (summary !== null) observeActiveSummary(summary)
  }

  async function syncActiveTab(windowId?: number, signal?: AbortSignal): Promise<chrome.tabs.Tab | undefined> {
    const queryRevision = focusedWindow.beginQuery()
    const query = windowId === undefined
      ? { active: true, lastFocusedWindow: true }
      : { active: true, windowId }
    try {
      const tabs = chrome.tabs.query(query)
      const [tab] = signal === undefined ? await tabs : await abortable(tabs, signal)
      if (signal !== undefined) throwIfRebindAborted(signal)
      if (tab === undefined) return undefined
      if (!focusedWindow.commitQuery(tab.windowId, queryRevision)) return undefined
      if (signal !== undefined) throwIfRebindAborted(signal)
      observeActiveTab(tab)
      return tab
    } catch {
      if (signal !== undefined && signal.aborted) throw rebindAbortReason(signal)
      return undefined
    }
  }

  async function restoreTabAffinity(): Promise<void> {
    let record: StoredTabAffinity | null = null
    try {
      const stored = await chrome.storage.session.get(TAB_AFFINITY_STORAGE_KEY)
      const candidate = stored[TAB_AFFINITY_STORAGE_KEY] as Partial<StoredTabAffinity> | undefined
      const controlledTabId = (candidate as { controlledTabId?: unknown } | undefined)?.controlledTabId
      const focusedSessionId = (candidate as { focusedSessionId?: unknown } | undefined)?.focusedSessionId
      const focus = typeof focusedSessionId === 'string' && focusedSessionId.trim() !== '' ? { focusedSessionId } : {}
      if (typeof controlledTabId === 'number' && Number.isInteger(controlledTabId) && controlledTabId >= 0) {
        const keptActiveTabId = (candidate as { keptActiveTabId?: unknown }).keptActiveTabId
        const sessionTabs = (candidate as { sessionTabs?: Record<string, AffinityTab> }).sessionTabs
        record = {
          controlledTabId,
          ...(typeof keptActiveTabId === 'number' && Number.isInteger(keptActiveTabId) && keptActiveTabId >= 0
            ? { keptActiveTabId }
            : {}),
          ...((candidate as { pinned?: unknown }).pinned === true ? { pinned: true as const } : {}),
          ...(typeof sessionTabs === 'object' && sessionTabs !== null ? { sessionTabs } : {}),
          ...focus,
        }
      } else if ((candidate as { lost?: unknown } | undefined)?.lost === true) {
        const sessionTabs = (candidate as { sessionTabs?: Record<string, AffinityTab> }).sessionTabs
        record = {
          lost: true,
          ...(typeof sessionTabs === 'object' && sessionTabs !== null ? { sessionTabs } : {}),
          ...focus,
        }
      }
      lastPersistedAffinity = candidate === undefined || record !== null
        ? JSON.stringify(record)
        : undefined
    } catch {
      // Session storage is a survival aid, not a reason to disable the bridge.
    }

    if (record?.sessionTabs !== undefined) {
      const restoredSessions: Record<string, AffinityTab> = {}
      for (const [sid, storedTab] of Object.entries(record.sessionTabs)) {
        if (typeof storedTab?.tabId !== 'number' || !Number.isInteger(storedTab.tabId) || storedTab.tabId < 0) continue
        try {
          const live = summarizeTab(await chrome.tabs.get(storedTab.tabId))
          if (live !== null) restoredSessions[sid] = live
        } catch {
          // Closed tabs are deliberately pruned so the session fails closed.
        }
      }
      tabAffinity.restoreSessionTabs(restoredSessions)
    }
    tabAffinity.restoreFocusedSession(record?.focusedSessionId ?? null)

    if (record !== null && 'controlledTabId' in record) {
      try {
        const controlled = summarizeTab(await chrome.tabs.get(record.controlledTabId))
        if (controlled === null) tabAffinity.restoreLost()
        else tabAffinity.restoreControlled(controlled)
      } catch {
        tabAffinity.restoreLost()
      }
    } else if (record?.lost === true) {
      tabAffinity.restoreLost()
    }

    // Restore the pin before syncing the active tab: otherwise the sync would
    // surface a handoff prompt for a switch the user already said not to ask about.
    if (record !== null && 'pinned' in record && record.pinned === true) tabAffinity.restorePinned()
    await syncActiveTab()
    if (record !== null && 'keptActiveTabId' in record) {
      const state = tabAffinity.snapshot()
      if (state.status === 'handoff' && state.active?.tabId === record.keptActiveTabId) {
        tabAffinity.decide('keep', state.revision)
      }
    }
    persistTabAffinity()
    broadcastTabAffinity()
  }

  const affinityReady = restoreTabAffinity()

  /** Refresh one session's recovery checkpoint from its actual controlled tab. */
  async function checkpointSessionPage(sessionValue: unknown): Promise<void> {
    const sessionId = validSessionId(sessionValue)
    if (sessionId === undefined) return
    await Promise.all([affinityReady, pageSessionContexts.ready])
    const bound = tabAffinity.getSessionTab(sessionId)
    if (bound === undefined) return
    try {
      const tab = await chrome.tabs.get(bound.tabId)
      if (tabAffinity.getSessionTab(sessionId)?.tabId !== bound.tabId) return
      pageSessionContexts.bind(sessionId, tab)
    } catch {
      // A concurrently closed tab is cleaned by tabs.onRemoved.
    }
  }

  /** Resolve the contextual hint only after the panel has identified its window. */
  async function postResumeHint(port: chrome.runtime.Port, windowId: number): Promise<void> {
    await pageSessionContexts.ready
    let sessionId: string | null = null
    try {
      const [tab] = await chrome.tabs.query({ active: true, windowId })
      if (tab !== undefined) sessionId = pageSessionContexts.candidate(tab)
    } catch {
      // Without an exact live page the panel must start a new conversation.
    }
    // 同窗口其它面板（例如刚 dock 过来前的悬浮窗）已激活的会话优先：
    // 页面上下文可能尚未写完绑定时，新开的原生边栏仍能续上同一会话。
    if (sessionId === null) {
      for (const other of panelPresence.portsFor(panelPorts, windowId)) {
        if (other === port) continue
        const active = panelActiveSessions.get(other)
        if (typeof active === 'string' && active.trim() !== '') {
          sessionId = active
          break
        }
      }
    }
    if (!panelPorts.has(port) || panelPresence.windowOf(port) !== windowId) return
    try { port.postMessage({ type: 'session.resume-hint', sessionId }) } catch { /* port closed */ }
  }

  /** Re-checkpoint each open panel before issuing a bridge-epoch resume hint. */
  function refreshPanelResumeHints(): void {
    for (const port of panelPorts) {
      const windowId = panelPresence.windowOf(port)
      if (windowId === undefined) continue
      const sessionId = panelActiveSessions.get(port)
      const checkpoint = sessionId === undefined
        ? Promise.resolve()
        : checkpointSessionPage(sessionId)
      void checkpoint.then(() => postResumeHint(port, windowId), () => postResumeHint(port, windowId))
    }
  }

  /** Bind at prompt submission so a switch while the model is thinking is visible. */
  async function ensureInitialTabBinding(sessionId?: string): Promise<boolean> {
    await affinityReady
    if (tabAffinity.resolveTarget(sessionId).kind !== 'initial') return true
    try {
      const tab = await syncActiveTab()
      const summary = tab === undefined ? null : summarizeTab(tab)
      if (summary === null) return false
      if (tabAffinity.bindInitial(summary, sessionId)) {
        persistTabAffinity()
        broadcastTabAffinity()
      }
      return true
    } catch {
      return false
    }
  }

  /** Resolve one stable tab target without allowing a manual switch to drift it. */
  async function resolveToolTab(sessionId?: string): Promise<Pick<chrome.tabs.Tab, 'id' | 'url' | 'title' | 'windowId'> | ToolAnswer> {
    await affinityReady
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const resolution = tabAffinity.resolveTarget(sessionId)
      if (resolution.kind === 'handoff') return affinityFailure('handoff')
      if (resolution.kind === 'lost') return affinityFailure('lost')
      if (resolution.kind === 'initial') {
        if (!await ensureInitialTabBinding(sessionId)) return affinityFailure('missing')
        continue
      }
      try {
        const tab = await chrome.tabs.get(resolution.tab.tabId)
        const summary = summarizeTab(tab)
        if (summary === null) return affinityFailure('missing')
        if (tabAffinity.observeTab(summary)) broadcastTabAffinity()
        const current = tabAffinity.resolveTarget(sessionId)
        if (current.kind === 'handoff') return affinityFailure('handoff')
        if (current.kind === 'lost') return affinityFailure('lost')
        if (current.kind === 'target' && current.tab.tabId === summary.tabId) return tab
      } catch {
        const affectedSessions = tabAffinity.sessionIdsForTab(resolution.tab.tabId)
        if (tabAffinity.removeTab(resolution.tab.tabId)) {
          for (const sid of affectedSessions) {
            activeFollowRefreshes.get(sid)?.controller.abort()
            cancelPendingApprovals(sid)
          }
          persistTabAffinity()
          broadcastTabAffinity()
        }
        return affinityFailure('lost')
      }
    }
    return affinityFailure('handoff')
  }

  /**
   * Pick a window for browser_open_tab without requiring an already-controlled page.
   * Handoff still blocks: the user must finish the keep/follow choice first.
   */
  async function resolveOpenTabWindow(sessionId?: string): Promise<{ windowId: number } | ToolAnswer> {
    await affinityReady
    const resolution = tabAffinity.resolveTarget(sessionId)
    if (resolution.kind === 'handoff') return affinityFailure('handoff')
    if (resolution.kind === 'target') {
      try {
        const tab = await chrome.tabs.get(resolution.tab.tabId)
        return { windowId: tab.windowId }
      } catch {
        // Fall through to the focused window when the prior controlled tab is gone.
      }
    }
    try {
      const focused = await chrome.windows.getLastFocused()
      if (focused.id !== undefined) return { windowId: focused.id }
    } catch { /* no focused window */ }
    const [fallback] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    if (fallback?.windowId !== undefined) return { windowId: fallback.windowId }
    return affinityFailure('missing')
  }

  function bindOpenedTab(tab: chrome.tabs.Tab, sessionId?: string, active = true): boolean {
    const summary = summarizeTab(tab)
    if (summary === null) return false
    if (!bindOpenedTabAffinity(tabAffinity, summary, { active, sessionId })) return false
    const sid = sessionId?.trim()
    if (sid !== undefined && sid !== '') {
      void pageSessionContexts.ready.then(() => {
        pageSessionContexts.bind(sid, { id: summary.tabId, ...summary })
      })
    }
    persistTabAffinity()
    broadcastTabAffinity()
    return true
  }

  /** Capture the newly controlled tab and seed it into this session's next Agent step. */
  async function refreshFollowedPage(sessionId: string, tabId: number): Promise<void> {
    activeFollowRefreshes.get(sessionId)?.controller.abort()
    const controller = new AbortController()
    const unrestrictedAccess = isUnrestrictedAccessEnabled()
    let settle!: () => void
    const activeRefresh: ActiveFollowRefresh = {
      controller,
      unrestrictedAccess,
      settled: new Promise<void>((resolve) => { settle = resolve }),
      settle: () => { settle() },
    }
    activeFollowRefreshes.set(sessionId, activeRefresh)
    try {
      const target = await resolveToolTab(sessionId)
      if ('ok' in target || target.id !== tabId || controller.signal.aborted) return
      const caps = getCaps()
      const budget = caps === null
        ? undefined
        : { maxItems: caps.maxInteractiveItems, maxChars: caps.snapshotMaxChars }
      const answer = await dispatchToolCall(
        { id: crypto.randomUUID(), name: 'browser_snapshot', args: {} },
        unrestrictedAccess ? 'auto' : getSettings().sharePageContent,
        budget,
        (prompt) => authorizeToolCall(prompt, controller.signal, target.windowId, sessionId, unrestrictedAccess),
        controller.signal,
        target,
        () => target.id !== undefined && tabAffinity.allowsTarget(target.id, sessionId),
        { unrestrictedAccess },
      )
      if (!answer.ok || controller.signal.aborted || !tabAffinity.allowsTarget(tabId, sessionId)) return
      if (typeof answer.result !== 'object' || answer.result === null) return
      const snapshot = (answer.result as { text?: unknown }).text
      if (typeof snapshot !== 'string' || snapshot.trim() === '') return
      await gatewayRpc(BRIDGE_INJECT_BROWSER_SNAPSHOT_METHOD, { sessionId, snapshot })
    } finally {
      activeRefresh.settle()
      if (activeFollowRefreshes.get(sessionId) === activeRefresh) activeFollowRefreshes.delete(sessionId)
    }
  }

  async function refreshSessionSnapshot(sessionId: string): Promise<void> {
    await affinityReady
    const target = await resolveToolTab(sessionId)
    if (!('ok' in target) && target.id !== undefined) {
      await refreshFollowedPage(sessionId, target.id)
    }
  }

  async function resolveTabAffinityResponse(response: {
    revision: number
    decision: TabAffinityDecision
    sessionId: unknown
  }): Promise<void> {
    await affinityReady
    await syncActiveTab()
    const sid = typeof response.sessionId === 'string' ? response.sessionId : undefined
    const accepted = tabAffinity.decide(response.decision, response.revision, sid)
    const controlled = accepted && response.decision === 'follow'
      ? tabAffinity.snapshot().controlled
      : null
    if (controlled !== null) resetTabSnapshot(controlled.tabId)
    if (accepted) {
      persistTabAffinity()
      if (controlled !== null && sid !== undefined) {
        await pageSessionContexts.ready
        pageSessionContexts.bind(sid, { id: controlled.tabId, ...controlled })
      }
    }
    broadcastTabAffinity()
    if (controlled !== null && typeof response.sessionId === 'string' && response.sessionId.trim() !== '') {
      await refreshFollowedPage(response.sessionId, controlled.tabId)
    }
  }

  /** Commit one explicit tab handoff and clear stale element references. */
  function commitTabAffinityRebind(
    summary: AffinityTab,
    sessionId?: string,
    mode: 'active' | 'background' = 'active',
  ): void {
    const previousControlledTabId = tabAffinity.snapshot().controlled?.tabId
    if (sessionId !== undefined) {
      activeFollowRefreshes.get(sessionId)?.controller.abort()
      cancelPendingApprovals(sessionId)
    }
    if (mode === 'active') tabAffinity.rebindActive(summary, sessionId)
    else tabAffinity.rebindControlled(summary, sessionId)
    if (sessionId !== undefined) {
      pageSessionContexts.bind(sessionId, { id: summary.tabId, ...summary })
    }
    if (previousControlledTabId !== undefined && previousControlledTabId !== summary.tabId) {
      resetTabSnapshot(previousControlledTabId)
    }
    resetTabSnapshot(summary.tabId)
    persistTabAffinity()
    broadcastTabAffinity()
  }

  /** Move browser control to the current tab only after a fresh, valid query. */
  async function rebindTabAffinityToActive(signal: AbortSignal, sessionId?: string): Promise<void> {
    await abortable(Promise.all([affinityReady, pageSessionContexts.ready]).then(() => undefined), signal)
    const tab = await syncActiveTab(undefined, signal)
    throwIfRebindAborted(signal)
    const summary = tab === undefined ? null : summarizeTab(tab)
    if (summary === null) {
      throw new TabAffinityRebindError('no-active-tab', getUiLocale() === 'zh'
        ? '无法确定当前标签页，原会话和标签页绑定保持不变'
        : 'The current tab could not be determined; the existing session and tab binding were left unchanged')
    }

    commitTabAffinityRebind(summary, sessionId)
  }

  async function followModelSelectedTab(tab: chrome.tabs.Tab, sessionId?: string): Promise<void> {
    const summary = summarizeTab(tab)
    if (summary === null) throw new Error('the selected tab has no usable identifier')
    await pageSessionContexts.ready
    commitTabAffinityRebind(summary, sessionId, 'background')
  }

  function trackSessionSnapshotRefresh(sessionId: string, promise: Promise<void>): void {
    sessionSnapshotRefreshes.set(sessionId, promise)
    void promise.finally(() => {
      if (sessionSnapshotRefreshes.get(sessionId) === promise) sessionSnapshotRefreshes.delete(sessionId)
    })
  }

  function getSessionSnapshotRefresh(sessionId: string): Promise<void> | undefined {
    return sessionSnapshotRefreshes.get(sessionId)
  }

  function bindNewSessionForActiveTab(sessionId: string): void {
    const bind = Promise.all([affinityReady, pageSessionContexts.ready]).then(async () => {
      const tab = await syncActiveTab()
      const summary = tab === undefined ? null : summarizeTab(tab)
      if (summary === null) throw new Error('No active tab is available to bind this session')
      if (tabAffinity.getSessionTab(sessionId) === undefined) tabAffinity.bindNewSession(sessionId, summary)
      pageSessionContexts.bind(sessionId, { id: summary.tabId, ...summary })
      resetTabSnapshot(summary.tabId)
      persistTabAffinity()
      broadcastTabAffinity()
      await refreshSessionSnapshot(sessionId)
      // 悬浮窗切到原生边栏后，新开的边栏靠 resume-hint 接管同一会话。
      refreshPanelResumeHints()
    }).catch(() => {})
    trackSessionSnapshotRefresh(sessionId, bind)
  }

  async function revokeUnrestrictedRefreshes(): Promise<void> {
    const refreshes = [...activeFollowRefreshes.values()].filter((refresh) => refresh.unrestrictedAccess)
    for (const refresh of refreshes) refresh.controller.abort()
    await Promise.allSettled(refreshes.map(async (refresh) => { await refresh.settled }))
  }

  function registerChromeListeners(): void {
    chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
      void affinityReady.then(() => {
        const activationRevision = focusedWindow.acceptActivation(windowId)
        if (activationRevision === null) return
        // Mark the switch before awaiting metadata so an already-running trusted
        // action cannot slip through the handoff boundary.
        observeActiveSummary({ tabId, windowId, title: '', url: '' })
        return chrome.tabs.get(tabId).then((tab) => {
          if (focusedWindow.isCurrent(activationRevision)) observeActiveTab(tab)
        }).catch(() => {})
      })
    })

    chrome.tabs.onUpdated.addListener((tabId, _changeInfo, tab) => {
      void affinityReady.then(() => {
        if (!tabAffinity.tracks(tabId)) return
        const summary = summarizeTab(tab)
        if (summary !== null && tabAffinity.observeTab(summary)) broadcastTabAffinity()
      })
    })

    chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
      // The old document is gone even though Chrome transfers the tab identity.
      resetInputState(removedTabId)
      devtoolsController.releaseTab(removedTabId)
      void debuggerBroker.detachTab(removedTabId).catch(() => {})
      clearTabSelection(removedTabId)
      void pageSessionContexts.ready.then(() => {
        pageSessionContexts.replaceTab(removedTabId, addedTabId)
      })
      void affinityReady.then(() => {
        // onReplaced is an identity swap (for example prerender activation), not
        // a close or user-visible switch. Transfer IDs synchronously before any
        // metadata lookup so tool resolution never observes the removed target.
        const affectedSessions = tabAffinity.sessionIdsForTab(removedTabId)
        if (!tabAffinity.replaceTab(removedTabId, addedTabId)) return
        for (const sid of affectedSessions) {
          activeFollowRefreshes.get(sid)?.controller.abort()
          cancelPendingApprovals(sid)
        }
        resetTabSnapshot(removedTabId)
        resetTabSnapshot(addedTabId)
        persistTabAffinity()
        broadcastTabAffinity()
        return chrome.tabs.get(addedTabId).then((tab) => {
          const summary = summarizeTab(tab)
          if (summary !== null && tabAffinity.observeTab(summary)) broadcastTabAffinity()
        }).catch(() => {})
      })
    })

    chrome.tabs.onRemoved.addListener((tabId) => {
      resetInputState(tabId)
      devtoolsController.releaseTab(tabId)
      void debuggerBroker.detachTab(tabId).catch(() => {})
      clearTabSelection(tabId)
      void pageSessionContexts.ready.then(() => {
        pageSessionContexts.removeTab(tabId)
      })
      void affinityReady.then(() => {
        const affectedSessions = tabAffinity.sessionIdsForTab(tabId)
        if (!tabAffinity.removeTab(tabId)) return
        for (const sid of affectedSessions) {
          activeFollowRefreshes.get(sid)?.controller.abort()
          cancelPendingApprovals(sid)
        }
        persistTabAffinity()
        broadcastTabAffinity()
      })
    })

    // A committed navigation replaces a document; a same-document history or
    // fragment update does not, and must not drop a quote still on the screen.
    // Matching the exact frame keeps an iframe's navigation from invalidating a
    // quote taken from its parent page, and vice versa.
    chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
      if (frameId === 0) resetInputState(tabId)
      clearTabSelection(tabId, frameId)
    })

    // Ports are cleaned up by their own disconnect; only the window's quote is
    // left behind when the whole window goes away.
    chrome.windows.onRemoved.addListener((windowId) => {
      clearWindowSelection(windowId)
    })

    chrome.windows.onFocusChanged.addListener((windowId) => {
      if (windowId === chrome.windows.WINDOW_ID_NONE) return
      focusedWindow.markFocused(windowId)
      void affinityReady.then(() => syncActiveTab(windowId))
    })
  }

  return {
    affinityReady,
    persistTabAffinity,
    syncActiveTab,
    checkpointSessionPage,
    postResumeHint,
    refreshPanelResumeHints,
    resolveToolTab,
    resolveOpenTabWindow,
    bindOpenedTab,
    refreshSessionSnapshot,
    resolveTabAffinityResponse,
    rebindTabAffinityToActive,
    followModelSelectedTab,
    trackSessionSnapshotRefresh,
    getSessionSnapshotRefresh,
    bindNewSessionForActiveTab,
    revokeUnrestrictedRefreshes,
    registerChromeListeners,
  }
}
