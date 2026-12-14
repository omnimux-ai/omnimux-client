import { isRespondResult, type BridgeCaps, type RespondResult } from 'omnimux-browser/src/protocol.ts'
import { getUiLocale } from '../i18n.ts'
import { isApprovalDecision } from '../security/approval.ts'
import type { ApprovalCoordinator } from './approval-coordinator.ts'
import type { BridgeClient } from './bridge.ts'
import type { Settings } from './bridge-discovery.ts'
import type { DevToolsController } from './devtools-controller.ts'
import type { createNotificationController } from './notifications.ts'
import type { PanelPresence } from './panel-presence.ts'
import type { InteractionResponseRouter } from './responses.ts'
import { isTabAffinityDecision, type TabAffinityController, type TabAffinityDecision } from './tab-affinity.ts'
import {
  TAB_AFFINITY_REBIND_TIMEOUT_MS,
  TabAffinityRebindError,
  validSessionId,
} from './tab-affinity-runtime.ts'
import type { TransientEventCache } from './transient-events.ts'

/** Localized failure strings returned when forwarding panel prompt responses to the bridge. */
export function responseMessages(): { unavailable: string; timeout: string; duplicate: string; disconnected: string } {
  return getUiLocale() === 'zh'
    ? {
        unavailable: '未连接 dsh，无法提交回答',
        timeout: '提交回答超时，请重试',
        duplicate: '回答请求编号重复，请重试',
        disconnected: 'dsh 连接已断开，请重新连接后再试',
      }
    : {
        unavailable: 'dsh is not connected, so the answer could not be sent',
        timeout: 'Sending the answer timed out. Try again.',
        duplicate: 'The answer request ID was duplicated. Try again.',
        disconnected: 'The dsh connection was lost. Reconnect and try again.',
      }
}

export interface PanelPortDeps {
  panelPorts: Set<chrome.runtime.Port>
  panelPresence: PanelPresence
  panelActiveSessions: WeakMap<chrome.runtime.Port, string>
  settingsReady: Promise<void>
  affinityReady: Promise<void>
  getSettings: () => Pick<Settings, 'bridgeUrl' | 'token' | 'devtoolsEnabled'>
  getBridge: () => BridgeClient | null
  panelStatus: () => unknown
  tabAffinity: TabAffinityController
  devtoolsController: DevToolsController
  approvals: ApprovalCoordinator
  interactionResponses: InteractionResponseRouter
  transientEvents: TransientEventCache
  notifications: Pick<ReturnType<typeof createNotificationController>, 'deliverPendingTaskLocate'>
  buildClientBridgeCaps: () => BridgeCaps
  armBridgeKeepalive: () => void
  startBridge: () => Promise<void>
  resetEvictedBridge: () => void
  persistSettings: (next: Partial<Settings>) => Promise<void>
  persistTabAffinity: () => void
  broadcastStatus: () => void
  broadcastTabAffinity: () => void
  syncSelectionWatch: () => void
  syncActiveTab: () => Promise<chrome.tabs.Tab | undefined>
  prepareSessionPrompt: (sessionId: string | undefined) => Promise<void>
  gatewayRpc: (method: string, payload: unknown) => Promise<unknown>
  currentSelection: (windowId: number) => unknown
  clearSelectionMatching: (windowId: number, rawSelection: unknown) => void
  clearWindowSelectionOnDisconnect: (windowId: number | undefined) => void
  postResumeHint: (port: chrome.runtime.Port, windowId: number) => Promise<void>
  refreshPanelResumeHints: () => void
  bindNewSessionForActiveTab: (sessionId: string) => void
  resolveTabAffinityResponse: (response: {
    revision: number
    decision: TabAffinityDecision
    sessionId: unknown
  }) => Promise<void>
  trackSessionSnapshotRefresh: (sessionId: string, promise: Promise<void>) => void
  rebindTabAffinityToActive: (signal: AbortSignal, sessionId?: string) => Promise<void>
  checkpointSessionPage: (sessionValue: unknown) => Promise<void>
  revokeDevToolsTrust: () => void
  clearSessionTrust: () => void
}

/** Register the `dsh-panel` port lifecycle listener and route all side-panel protocol messages. */
export function registerPanelPortListener({
  panelPorts,
  panelPresence,
  panelActiveSessions,
  settingsReady,
  affinityReady,
  getSettings,
  getBridge,
  panelStatus,
  tabAffinity,
  devtoolsController,
  approvals,
  interactionResponses,
  transientEvents,
  notifications,
  buildClientBridgeCaps,
  armBridgeKeepalive,
  startBridge,
  resetEvictedBridge,
  persistSettings,
  persistTabAffinity,
  broadcastStatus,
  broadcastTabAffinity,
  syncSelectionWatch,
  syncActiveTab,
  prepareSessionPrompt,
  gatewayRpc,
  currentSelection,
  clearSelectionMatching,
  clearWindowSelectionOnDisconnect,
  postResumeHint,
  refreshPanelResumeHints,
  bindNewSessionForActiveTab,
  resolveTabAffinityResponse,
  trackSessionSnapshotRefresh,
  rebindTabAffinityToActive,
  checkpointSessionPage,
  revokeDevToolsTrust,
  clearSessionTrust,
}: PanelPortDeps): void {
  let panelSettingsQueue: Promise<void> = Promise.resolve()

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'dsh-panel') return
    const wasIdle = panelPorts.size === 0
    const tabAffinityRebinds = new Map<string, {
      controller: AbortController
      timer: ReturnType<typeof setTimeout>
    }>()
    panelPorts.add(port)
    if (wasIdle) armBridgeKeepalive()
    // A reconnecting or stopped bridge leaves a queued task blind: the panel's
    // own lease already triggered startBridge, and the keepalive keeps retrying.
    void settingsReady.then(syncSelectionWatch)
    void settingsReady.then(() => {
      if (!panelPorts.has(port)) return
      const bridge = getBridge()
      if (bridge === null || bridge.state === 'stopped') return startBridge()
    })
    // Deliver a locate queued while no panel was open (notification click path).
    notifications.deliverPendingTaskLocate(port)
    try { port.postMessage(panelStatus()) } catch { /* port closed */ }
    void affinityReady.then(async () => {
      await syncActiveTab()
      try { port.postMessage({ type: 'tab-affinity', state: tabAffinity.snapshot() }) } catch { /* port closed */ }
    })
    port.onMessage.addListener((message: unknown) => {
      if (typeof message !== 'object' || message === null) return
      const msg = message as { type?: string }
      switch (msg.type) {
        case 'rpc': {
          const rpcMsg = message as { id: string; method: string; payload?: unknown; connectionId?: string }
          const rpcSessionId = typeof rpcMsg.payload === 'object' && rpcMsg.payload !== null
            ? (rpcMsg.payload as { sessionId?: string }).sessionId
            : undefined
          const prepare = rpcMsg.method === 'session.prompt'
            ? prepareSessionPrompt(rpcSessionId)
            : Promise.resolve()
          void prepare.then(() => {
            if (rpcMsg.connectionId !== undefined && rpcMsg.connectionId !== getBridge()?.connection?.id) {
              throw new Error(getUiLocale() === 'zh' ? '桌面连接已更改，请重试' : 'Desktop connection changed. Try again.')
            }
            return gatewayRpc(rpcMsg.method, rpcMsg.payload)
          }).then(
            (result) => {
              try { port.postMessage({ type: 'rpc.result', id: rpcMsg.id, ok: true, result }) } catch { /* port closed */ }
            },
            (error: unknown) => {
              try {
                port.postMessage({
                  type: 'rpc.result',
                  id: rpcMsg.id,
                  ok: false,
                  error: { code: 'bridge-unavailable', message: error instanceof Error ? error.message : String(error) },
                })
              } catch { /* port closed */ }
            },
          )
          break
        }
        case 'respond': {
          const response = message as { id?: unknown; rpcId?: unknown; result?: unknown }
          if (typeof response.id !== 'string' || typeof response.rpcId !== 'string' || !isRespondResult(response.result)) break
          const messages = responseMessages()
          interactionResponses.begin(
            port,
            response.id,
            () => getBridge()?.send({
              t: 'respond',
              id: response.id as string,
              rpcId: response.rpcId as string,
              result: response.result as RespondResult,
            }) === true,
            messages,
          )
          break
        }
        case 'settings': {
          const settingsMsg = message as { id?: unknown; settings: Partial<Settings> }
          const requestId = typeof settingsMsg.id === 'string' ? settingsMsg.id : undefined
          panelSettingsQueue = panelSettingsQueue.then(() => settingsReady).then(async () => {
            try {
              const before = getSettings()
              const previousConnection = { bridgeUrl: before.bridgeUrl, token: before.token }
              const previousDevTools = before.devtoolsEnabled
              await persistSettings(settingsMsg.settings)
              const after = getSettings()
              const connectionChanged = after.bridgeUrl !== previousConnection.bridgeUrl
                || after.token !== previousConnection.token
              const devToolsChanged = after.devtoolsEnabled !== previousDevTools
              if (devToolsChanged) {
                if (after.devtoolsEnabled) {
                  devtoolsController.resume()
                } else {
                  revokeDevToolsTrust()
                  await devtoolsController.revoke()
                }
              }
              // Connection settings are live for the background bridge, not just
              // open panels: restart now so queued submissions and notifications
              // move to the new endpoint without waiting for a panel reopen.
              const bridge = getBridge()
              if (connectionChanged) {
                resetEvictedBridge()
                await startBridge()
              } else if (devToolsChanged && bridge !== null && bridge.localTarget !== null) {
                bridge.sendCapsUpdate(buildClientBridgeCaps())
              }
              broadcastStatus()
              if (requestId !== undefined) {
                try { port.postMessage({ type: 'settings.result', id: requestId, ok: true }) } catch { /* port closed */ }
              }
            } catch (error: unknown) {
              if (requestId === undefined) return
              try {
                port.postMessage({
                  type: 'settings.result',
                  id: requestId,
                  ok: false,
                  error: { message: error instanceof Error ? error.message : String(error) },
                })
              } catch { /* port closed */ }
            }
          }).catch(() => {})
          break
        }
        case 'panel.window': {
          // The panel reports its own window; a side panel has no sender.tab.
          const registration = message as { windowId?: unknown }
          if (typeof registration.windowId !== 'number'
            || !Number.isInteger(registration.windowId)
            || registration.windowId < 0) break
          panelPresence.register(port, registration.windowId)
          syncSelectionWatch()
          try {
            port.postMessage({ type: 'selection', selection: currentSelection(registration.windowId) })
          } catch { /* port closed */ }
          void postResumeHint(port, registration.windowId)
          break
        }
        case 'selection.clear': {
          // The user sent, dismissed, or explicitly abandoned this window's
          // quote. A send/dismiss names the value it acted on so a newer capture
          // that arrived while work was in flight cannot be cleared by mistake.
          const windowId = panelPresence.windowOf(port)
          if (windowId === undefined) break
          clearSelectionMatching(windowId, (message as { selection?: unknown }).selection)
          break
        }
        case 'session.active': {
          const session = message as { sessionId?: unknown; isNew?: boolean }
          const sid = validSessionId(session.sessionId)
          if (sid === undefined) {
            panelActiveSessions.delete(port)
          } else {
            panelActiveSessions.set(port, sid)
            if (session.isNew === true) {
              bindNewSessionForActiveTab(sid)
            } else if (tabAffinity.focusSession(sid)) {
              persistTabAffinity()
              broadcastTabAffinity()
              // 既有会话重新激活时同样刷新，供同窗口新开的原生边栏续接。
              refreshPanelResumeHints()
            } else {
              refreshPanelResumeHints()
            }
          }
          break
        }
        case 'approval.response': {
          const approval = message as { id?: unknown; decision?: unknown }
          if (typeof approval.id === 'string' && isApprovalDecision(approval.decision)) {
            approvals.respond(approval.id, approval.decision)
          }
          break
        }
        case 'tab-affinity.response': {
          const response = message as { revision?: unknown; decision?: unknown; sessionId?: unknown }
          if (typeof response.revision !== 'number' || !isTabAffinityDecision(response.decision)) break
          const sid = typeof response.sessionId === 'string' ? response.sessionId : undefined
          const decision = resolveTabAffinityResponse({
            revision: response.revision,
            decision: response.decision,
            sessionId: response.sessionId,
          }).catch(() => {})
          if (response.decision === 'follow' && sid !== undefined) {
            trackSessionSnapshotRefresh(sid, decision)
          } else {
            void decision
          }
          break
        }
        case 'tab-affinity.rebind': {
          const request = message as { id?: unknown; sessionId?: unknown }
          if (typeof request.id !== 'string') break
          const requestId = request.id
          const rebindSessionId = validSessionId(request.sessionId) ?? panelActiveSessions.get(port)
          if (tabAffinityRebinds.has(requestId)) break
          const controller = new AbortController()
          const timer = setTimeout(() => {
            controller.abort(new TabAffinityRebindError('timeout', getUiLocale() === 'zh'
              ? '绑定当前标签页超时，请重试'
              : 'Binding the current tab timed out. Try again.'))
          }, TAB_AFFINITY_REBIND_TIMEOUT_MS)
          tabAffinityRebinds.set(requestId, { controller, timer })
          void rebindTabAffinityToActive(controller.signal, rebindSessionId).then(
            () => {
              try { port.postMessage({ type: 'tab-affinity.rebind.result', id: requestId, ok: true }) } catch { /* port closed */ }
            },
            (error: unknown) => {
              try {
                port.postMessage({
                  type: 'tab-affinity.rebind.result',
                  id: requestId,
                  ok: false,
                  error: {
                    code: error instanceof TabAffinityRebindError ? error.code : 'no-active-tab',
                    message: error instanceof Error ? error.message : String(error),
                  },
                })
              } catch { /* port closed */ }
            },
          ).finally(() => {
            const current = tabAffinityRebinds.get(requestId)
            if (current?.controller !== controller) return
            clearTimeout(current.timer)
            tabAffinityRebinds.delete(requestId)
          })
          break
        }
        case 'request-status':
          try {
            port.postMessage(panelStatus())
            port.postMessage({ type: 'devtools.state', state: devtoolsController.state() })
            port.postMessage({ type: 'tab-affinity', state: tabAffinity.snapshot() })
            const statusWindowId = panelPresence.windowOf(port)
            if (statusWindowId !== undefined) {
              port.postMessage({ type: 'selection', selection: currentSelection(statusWindowId) })
            }
            for (const frame of transientEvents.replay()) port.postMessage({ type: 'event', frame })
            approvals.replay((request) => {
              port.postMessage({ type: 'approval.request', request })
              return true
            })
            const resumeWindowId = panelPresence.windowOf(port)
            if (resumeWindowId !== undefined) void postResumeHint(port, resumeWindowId)
            // A task-completion notification click while no panel was open
            // queues a locate: deliver it once this panel asks for its state.
            notifications.deliverPendingTaskLocate(port)
          } catch { /* port closed */ }
          break
      }
    })
    port.onDisconnect.addListener(() => {
      for (const operation of tabAffinityRebinds.values()) {
        clearTimeout(operation.timer)
        operation.controller.abort(new TabAffinityRebindError('cancelled', getUiLocale() === 'zh'
          ? '后台连接已断开，标签页绑定已取消'
          : 'The background connection was lost, so tab binding was cancelled'))
      }
      tabAffinityRebinds.clear()
      const panelWindowId = panelPresence.windowOf(port)
      const panelSessionId = panelActiveSessions.get(port)
      panelActiveSessions.delete(port)
      panelPorts.delete(port)
      if (panelSessionId !== undefined) void checkpointSessionPage(panelSessionId)
      interactionResponses.removePort(port)
      clearWindowSelectionOnDisconnect(panelWindowId)
      syncSelectionWatch()
      if (panelPorts.size === 0) {
        clearSessionTrust()
        approvals.notifyPending()
        // The bridge stays up for queued submissions and turn/end notifications;
        // the keepalive keeps the service worker's reconnect path reachable.
        armBridgeKeepalive()
      }
    })
  })
}
