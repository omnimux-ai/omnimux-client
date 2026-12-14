import type { BridgeCaps, ToolErrorCode } from 'omnimux-browser/src/protocol.ts'
import type { ApprovalAuthorization, ApprovalPrompt } from '../security/approval.ts'
import { actionCoveredByTrustedOrigins } from '../security/trusted-origins.ts'
import type { ApprovalCoordinator, ApprovalRequestResult } from './approval-coordinator.ts'
import { approvalPromptForCall, isDevToolsTool } from './authorization.ts'
import type { BridgeClient } from './bridge.ts'
import type { Settings } from './bridge-discovery.ts'
import type { DevToolsController, DevToolsTarget } from './devtools-controller.ts'
import { DevToolsError } from './debugger-session.ts'
import { listTabFrames } from './frames.ts'
import type { TabAffinityController } from './tab-affinity.ts'
import {
  dispatchOpenTab,
  dispatchToolCall,
  isNavigationCandidateTool,
  isTabManagementTool,
  type InputRuntime,
  type ToolAnswer,
  type ToolCall,
} from './tools.ts'

/** Tool calls that are either withdrawable or completing an already-dispatched action. */
interface ActiveToolCall {
  controller: AbortController
  unrestrictedAccess: boolean
  committed: boolean
  revocationRequested: boolean
  settled: Promise<void>
  settle: () => void
}

export interface ToolExecutionDeps {
  getSettings: () => Pick<Settings, 'devtoolsEnabled' | 'sharePageContent' | 'trustedActionOrigins'>
  settingsReady: Promise<void>
  getCaps: () => BridgeCaps | null
  getBridge: () => BridgeClient | null
  isUnrestrictedAccessEnabled: () => boolean
  persistSettings: (next: Partial<Settings>) => Promise<void>
  affinityReady: Promise<void>
  tabAffinity: TabAffinityController
  approvals: ApprovalCoordinator
  devtoolsController: DevToolsController
  inputRuntime: InputRuntime
  resolveToolTab: (sessionId?: string) => Promise<Pick<chrome.tabs.Tab, 'id' | 'url' | 'title' | 'windowId'> | ToolAnswer>
  resolveOpenTabWindow: (sessionId?: string) => Promise<{ windowId: number } | ToolAnswer>
  bindOpenedTab: (tab: chrome.tabs.Tab, sessionId?: string, active?: boolean) => boolean
  followModelSelectedTab: (tab: chrome.tabs.Tab, sessionId?: string) => Promise<void>
  checkpointSessionPage: (sessionValue: unknown) => Promise<void>
}

/** Own tool-call approval policy, active-call revocation, DevTools dispatch, and budget updates. */
export function createToolExecutionController({
  getSettings,
  settingsReady,
  getCaps,
  getBridge,
  isUnrestrictedAccessEnabled,
  persistSettings,
  affinityReady,
  tabAffinity,
  approvals,
  devtoolsController,
  inputRuntime,
  resolveToolTab,
  resolveOpenTabWindow,
  bindOpenedTab,
  followModelSelectedTab,
  checkpointSessionPage,
}: ToolExecutionDeps) {
  /** Ephemeral allowlist: cleared when the last side panel closes or this worker restarts. */
  const sessionTrustedActionOrigins = new Set<string>()
  let devToolsSessionTrusted = false
  const activeToolCalls = new Map<string, ActiveToolCall>()
  /** Disconnection drops result ownership, but dispatched operations must still settle before revocation. */
  const unsettledToolCalls = new Set<ActiveToolCall>()

  async function authorizeToolCall(
    prompt: ApprovalPrompt,
    signal: AbortSignal,
    windowId: number,
    sessionId?: string,
    unrestrictedAccess: boolean = isUnrestrictedAccessEnabled(),
  ): Promise<ApprovalAuthorization> {
    if (signal.aborted) return 'cancelled'
    const settings = getSettings()
    // High-privilege DevTools tools require explicit opt-in and side-panel consent;
    // unrestrictedBrowserAccess and persistent trustedActionOrigins never cover this group.
    if (isDevToolsTool(prompt.action)) {
      if (!settings.devtoolsEnabled) return 'denied'
      if (devToolsSessionTrusted) return 'approved'
      const result: ApprovalRequestResult = await approvals.request(prompt, signal, windowId, sessionId)
      if (signal.aborted) return 'cancelled'
      if (result.status !== 'decision') return result.status
      if (result.decision === 'trust-session') {
        devToolsSessionTrusted = true
        return 'approved'
      }
      return result.decision === 'allow-once' ? 'approved' : 'denied'
    }
    // Security invariant: browser_upload attaches local files and must never be bypassed by unrestrictedAccess or trustedOrigins.
    if (prompt.action !== 'browser_upload') {
      if (unrestrictedAccess) return 'approved'
      if (actionCoveredByTrustedOrigins(
        prompt,
        sessionTrustedActionOrigins,
        settings.trustedActionOrigins,
      )) {
        return 'approved'
      }
    }
    const result: ApprovalRequestResult = await approvals.request(prompt, signal, windowId, sessionId)
    if (signal.aborted) return 'cancelled'
    if (result.status !== 'decision') return result.status
    const { decision } = result
    if (decision === 'always-allow-reads' && prompt.kind === 'read') {
      await persistSettings({ sharePageContent: 'auto' })
      return 'approved'
    }
    if (decision === 'trust-session' && prompt.kind === 'action' && prompt.canTrust && prompt.origins.length === 1) {
      sessionTrustedActionOrigins.add(prompt.origins[0]!)
      return 'approved'
    }
    // Retain wire compatibility with panels from the previous build. The new UI
    // manages permanent trust explicitly in Settings instead of offering it in
    // the action dialog.
    if (decision === 'trust-origin' && prompt.kind === 'action' && prompt.canTrust && prompt.origins.length === 1) {
      await persistSettings({ trustedActionOrigins: [...getSettings().trustedActionOrigins, prompt.origins[0]!] })
      return 'approved'
    }
    return decision === 'allow-once' ? 'approved' : 'denied'
  }

  /** 把协商的快照预算下发到受控页（尚未绑定时使用活动页）。 */
  async function pushBudgetToControlledTab(negotiated: BridgeCaps): Promise<void> {
    await affinityReady
    const resolution = tabAffinity.resolveTarget()
    const tabId = resolution.kind === 'target'
      ? resolution.tab.tabId
      : resolution.kind === 'initial'
        ? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id
        : undefined
    if (tabId === undefined) return
    try {
      await chrome.tabs.sendMessage(tabId, {
        type: 'DSH_BUDGET',
        budget: { maxItems: negotiated.maxInteractiveItems, maxChars: negotiated.snapshotMaxChars },
      })
    } catch {
      // 页面尚未注入 content script：下一次快照仍用默认预算，可接受。
    }
  }

  /** Route one tool.call frame to the user-approved controlled tab. */
  function routeToolCall(call: ToolCall): void {
    const initialBridge = getBridge()
    if (initialBridge === null) return
    activeToolCalls.get(call.id)?.controller.abort()
    const controller = new AbortController()
    const unrestrictedAccess = isUnrestrictedAccessEnabled()
    let settle!: () => void
    const activeCall: ActiveToolCall = {
      controller,
      unrestrictedAccess,
      committed: false,
      revocationRequested: false,
      settled: new Promise<void>((resolve) => { settle = resolve }),
      settle: () => { settle() },
    }
    activeToolCalls.set(call.id, activeCall)
    unsettledToolCalls.add(activeCall)
    const commitAction = (): void => { activeCall.committed = true }
    const rollbackActionCommit = (): void => {
      activeCall.committed = false
      if (activeCall.revocationRequested) controller.abort()
    }
    const expiryTimer = call.expiresAt === undefined
      ? undefined
      : setTimeout(() => {
          if (!activeCall.committed) controller.abort()
        }, Math.max(0, call.expiresAt - Date.now()))
    const caps = getCaps()
    const budget = caps === null
      ? undefined
      : { maxItems: caps.maxInteractiveItems, maxChars: caps.snapshotMaxChars }
    const settings = getSettings()
    const sharePageContent = unrestrictedAccess ? 'auto' : settings.sharePageContent
    const managementDispatch = async (): Promise<ToolAnswer> => {
      await affinityReady
      const affinity = tabAffinity.snapshot()
      let windowId = affinity.active?.windowId ?? affinity.controlled?.windowId
      if (windowId === undefined) {
        try {
          windowId = (await chrome.windows.getLastFocused()).id
        } catch { /* approvals can still report unavailable without a focused window */ }
      }
      const controlledTabId = call.sessionId === undefined
        ? affinity.controlled?.tabId
        : tabAffinity.getSessionTab(call.sessionId)?.tabId
      return dispatchToolCall(
        call,
        sharePageContent,
        budget,
        (prompt) => authorizeToolCall(prompt, controller.signal, windowId ?? 0, call.sessionId, unrestrictedAccess),
        controller.signal,
        undefined,
        undefined,
        {
          unrestrictedAccess,
          ...(controlledTabId === undefined ? {} : { controlledTabId }),
          followTab: (tab) => followModelSelectedTab(tab, call.sessionId),
          commitAction,
          rollbackActionCommit,
        },
      )
    }
    const dispatchDevTools = async (): Promise<ToolAnswer> => {
      await settingsReady
      if (!getSettings().devtoolsEnabled) {
        return {
          ok: false,
          error: {
            code: 'devtools-disabled',
            message: 'Chrome DevTools tools are disabled. Enable them in the extension Settings panel first.',
          },
        }
      }
      const targetTab = await resolveToolTab(call.sessionId)
      if ('ok' in targetTab) return targetTab
      if (targetTab.id === undefined) {
        return { ok: false, error: { code: 'no-active-tab', message: 'No controlled tab is available for developer tools.' } }
      }
      const frames = await listTabFrames(targetTab.id, targetTab.url)
      const prompt = approvalPromptForCall(call, 'ask', frames)
      if (prompt === undefined) {
        return { ok: false, error: { code: 'bad-args', message: `Unsupported developer tool "${call.name}".` } }
      }
      const auth = await authorizeToolCall(prompt, controller.signal, targetTab.windowId, call.sessionId, false)
      if (auth !== 'approved') {
        const message = auth === 'unavailable'
          ? 'Approval prompt requires an open side panel window.'
          : auth === 'timed-out'
            ? 'Browser approval request timed out.'
            : auth === 'cancelled'
              ? 'Tool call was cancelled.'
              : `The user denied the browser approval request for "${call.name}".`
        return { ok: false, error: { code: 'action-failed', message } }
      }
      try {
        const result = await devtoolsController.handle(call.name, call.args, call.sessionId, async (target: DevToolsTarget) => {
          if (controller.signal.aborted) throw new DevToolsError('devtools-detached', 'Tool call was cancelled.')
          if (!getSettings().devtoolsEnabled) throw new DevToolsError('devtools-unavailable', 'Chrome DevTools tools were disabled.')
          if (target.tabId !== targetTab.id && !tabAffinity.allowsTarget(target.tabId, call.sessionId)) {
            throw new DevToolsError('devtools-detached', 'Controlled tab changed during DevTools execution.')
          }
        })
        return { ok: true, result }
      } catch (error: unknown) {
        const code: ToolErrorCode = error instanceof DevToolsError
          ? (error.code === 'devtools-timeout' ? 'timeout' : error.code)
          : 'devtools-command-failed'
        return {
          ok: false,
          error: { code, message: error instanceof Error ? error.message : String(error) },
        }
      }
    }
    void (isDevToolsTool(call.name)
      ? dispatchDevTools()
      : isTabManagementTool(call.name)
      ? managementDispatch()
      : call.name === 'browser_open_tab'
      ? resolveOpenTabWindow(call.sessionId).then((target) => 'ok' in target
        ? target
        : dispatchOpenTab(
            call,
            target.windowId,
            sharePageContent,
            budget,
            (prompt) => authorizeToolCall(prompt, controller.signal, target.windowId, call.sessionId, unrestrictedAccess),
            controller.signal,
            (tab) => bindOpenedTab(tab, call.sessionId, call.args.active !== false),
            (tabId) => tabAffinity.allowsTarget(tabId, call.sessionId),
            commitAction,
          ))
      : resolveToolTab(call.sessionId).then((target) => 'ok' in target
        ? target
        : dispatchToolCall(
            call,
            sharePageContent,
            budget,
            (prompt) => authorizeToolCall(prompt, controller.signal, target.windowId, call.sessionId, unrestrictedAccess),
            controller.signal,
            target,
            () => target.id !== undefined && tabAffinity.allowsTarget(target.id, call.sessionId),
            { unrestrictedAccess, input: inputRuntime, commitAction, rollbackActionCommit },
          ))
    ).then(
      async (answer) => {
        if (activeToolCalls.get(call.id) !== activeCall) return
        // A committed browser_open_tab already rebound affinity; prefer that
        // factual success over a generic cancel that would leave the model wrong.
        if (controller.signal.aborted && !(call.name === 'browser_open_tab' && answer.ok)) {
          if (activeToolCalls.get(call.id) === activeCall) {
            getBridge()?.send({
              t: 'tool.result',
              id: call.id,
              ok: false,
              error: { code: 'action-failed', message: 'Tool call was cancelled' },
            })
          }
          return
        }
        if (answer.ok) {
          if (isNavigationCandidateTool(call.name)) await checkpointSessionPage(call.sessionId)
          if (activeToolCalls.get(call.id) !== activeCall) return
          const socket = getBridge()
          if (socket === null) return
          socket.send({ t: 'tool.result', id: call.id, ok: true, result: answer.result })
        } else {
          const socket = getBridge()
          if (socket === null) return
          socket.send({ t: 'tool.result', id: call.id, ok: false, error: answer.error! })
        }
      },
      (error: unknown) => {
        if (activeToolCalls.get(call.id) !== activeCall) return
        if (controller.signal.aborted) {
          if (activeToolCalls.get(call.id) === activeCall) {
            getBridge()?.send({
              t: 'tool.result',
              id: call.id,
              ok: false,
              error: { code: 'action-failed', message: 'Tool call was cancelled' },
            })
          }
          return
        }
        getBridge()?.send({
          t: 'tool.result',
          id: call.id,
          ok: false,
          error: { code: 'internal', message: error instanceof Error ? error.message : String(error) },
        })
      },
    ).finally(() => {
      if (expiryTimer !== undefined) clearTimeout(expiryTimer)
      unsettledToolCalls.delete(activeCall)
      activeCall.settle()
      if (activeToolCalls.get(call.id) === activeCall) activeToolCalls.delete(call.id)
    })
  }

  function cancelToolCall(id: string): void {
    const call = activeToolCalls.get(id)
    if (call !== undefined && !call.committed) call.controller.abort()
  }

  async function revokeUnrestrictedToolCalls(): Promise<void> {
    const calls = [...unsettledToolCalls].filter((call) => call.unrestrictedAccess)
    for (const call of calls) {
      call.revocationRequested = true
      if (!call.committed) call.controller.abort()
    }
    await Promise.allSettled(calls.map(async (call) => { await call.settled }))
  }

  function cancelAllToolCalls(): void {
    for (const call of activeToolCalls.values()) {
      if (!call.committed) call.controller.abort()
    }
    activeToolCalls.clear()
  }

  function clearSessionTrust(): void {
    sessionTrustedActionOrigins.clear()
    devToolsSessionTrusted = false
  }

  function revokeDevToolsTrust(): void {
    devToolsSessionTrusted = false
  }

  return {
    authorizeToolCall,
    pushBudgetToControlledTab,
    routeToolCall,
    cancelToolCall,
    revokeUnrestrictedToolCalls,
    cancelAllToolCalls,
    clearSessionTrust,
    revokeDevToolsTrust,
  }
}
