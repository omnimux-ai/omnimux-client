import { createMediaGrants, isOwnFloatingPanel } from './media-grants.ts'
/**
 * Background service worker entry: owns the bridge connection, the gateway
 * RPC client, controlled-tab tool dispatch, and the panel port service.
 *
 * MV3 survival: after the user opens the panel, its port plus a half-minute
 * `alarms` keepalive re-arm the reconnect loop. Merely loading the extension
 * never probes or claims the single-connection bridge.
 *
 * Panel port protocol (chrome.runtime.connect, name "dsh-panel"):
 *   panel → bg: { type: 'rpc', id, method, payload }
 *   panel → bg: { type: 'respond', id, rpcId, result }
 *   panel → bg: { type: 'settings', id, settings: Partial<Settings> }
 *   panel → bg: { type: 'session.active', sessionId }
 *   panel → bg: { type: 'approval.response', id, decision }
 *   panel → bg: { type: 'tab-affinity.response', revision, decision, sessionId }
 *   panel → bg: { type: 'tab-affinity.rebind', id }
 *   panel → bg: { type: 'panel.window', windowId }
 *   panel → bg: { type: 'selection.clear', selection? }
 *   content → bg: { type: 'DSH_CHECK_SIDE_PANEL_OPEN' }
 *   panel → bg: { type: 'request-status' }
 *   bg → panel: { type: 'rpc.result', id, ok, result? | error? }
 *   bg → panel: { type: 'respond.result', id, ok, result? | error? }
 *   bg → panel: { type: 'settings.result', id, ok, error? }
 *   bg → panel: { type: 'status', state: BridgeState, caps? }
 *   bg → panel: { type: 'event', frame: ServerFrame }
 *   bg → panel: { type: 'approval.request', request }
 *   bg → panel: { type: 'approval.resolved', id }
 *   bg → panel: { type: 'session.resume-hint', sessionId }
 *   bg → panel: { type: 'selection', selection }
 *   bg → panel: { type: 'media.attach', media }
 *   bg → panel: { type: 'tab-affinity', state }
 *   bg → panel: { type: 'tab-affinity.rebind.result', id, ok, error? }
 *
 * @module
 */

import {
  BRIDGE_COMPLETE_TEXT_METHOD,
  DEFAULT_SNAPSHOT_MAX_CHARS,
  type BridgeCaps,
} from 'omnimux-browser/src/protocol.ts'
import type { ServerFrame } from 'omnimux-browser/src/protocol.ts'
import { BRIDGE_PATH } from 'omnimux-browser/src/protocol.ts'
import {
  canonicalLoopbackUrl,
  discoverBridge,
  LEGACY_LOCAL_URL,
  normalizeSettings,
  probeBridge,
  SETTINGS_DEFAULTS,
  type Settings,
} from './bridge-discovery.ts'
import { createPairingController } from './pairing.ts'
import { createNotificationController } from './notifications.ts'
import { createTextGenerationController, TextGenerationPinError } from './text-generation.ts'
import {
  createHostSaveClient,
  readHoveredMedia,
  readTiktokShortcut,
} from './host-save-client.ts'
import { BridgeClient, type BridgeState } from './bridge.ts'
import { createRpc } from './rpc.ts'
import {
  clearAllInputStates,
  resetInputState,
  resetTabSnapshot,
  type InputRuntime,
} from './tools.ts'
import { createDebuggerBroker } from './debugger-broker.ts'
import { devToolsSupported, type CdpClient } from './debugger-session.ts'
import { createDevToolsController } from './devtools-controller.ts'
import { getUiLocale, loadUiLocalePreference, watchUiLocalePreference } from '../i18n.ts'
import { InteractionResponseRouter } from './responses.ts'
import { TransientEventCache } from './transient-events.ts'
import { TabAffinityController } from './tab-affinity.ts'
import { FocusedWindowTracker } from './focused-window.ts'
import { ApprovalCoordinator } from './approval-coordinator.ts'
import {
  LEGACY_RECENT_SESSION_STORAGE_KEY,
  PAGE_SESSION_CONTEXT_STORAGE_KEY,
  PageSessionContextTracker,
} from './session-continuity.ts'
import { appendMediaInspiration } from './media-library.ts'
import {
  readAccountImportOutcome,
  readSaveTargetClassification,
  saveTargetFromClassification,
  type SaveTargetClassification,
} from './save-target.ts'
import { loopbackFetch, readStoredBridgeToken, setLoopbackBridgeToken } from '../shared/loopback-fetch.ts'
import {
  claimAccountRefresh,
  closeRefreshedTab,
  completeAccountRefresh,
} from './account-refresh.ts'
import {
  activeHttpTabId,
  forwardMediaChunk,
  relayCapturedMedia,
  shouldRelayPost,
} from './media-relay.ts'
import {
  INSPIRATION_CAPTURE_PATH,
  buildCaptureRequestBody,
  readCaptureSaveOutcome,
  readCapturedPost,
} from './capture-save.ts'
import { PanelPresence } from './panel-presence.ts'
import { normalizeSaveRequestId, saveImageAssetRpc } from './save-image-assets.ts'
import { TIKTOK_RUNTIME_MESSAGE } from '../content/tiktok-scene/messages.ts'
import {
  X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE,
  X_SHARE_TO_INSPIRATION_MESSAGE,
  readXProfileMonitorPayload,
  readXShareTweetPayload,
  saveXProfileToHost,
  saveXTweetToHost,
} from './x-share-save.ts'
import { httpBaseFromBridgeUrl } from './media-export.ts'
import { startMediaDownload } from './media-download.ts'
import { createXVariantLookup } from './x-video-variants.ts'
import { createSelectionWatchController } from './selection-watch.ts'
import { createTabAffinityRuntime, summarizeTab } from './tab-affinity-runtime.ts'
import { createToolExecutionController } from './tool-execution.ts'
import { registerPanelPortListener, responseMessages } from './panel-port.ts'

export type { Settings }
export { TextGenerationPinError }

/**
 * Cached reader for one X post's public video variants.
 *
 * One worker instance shares the cache across presses; the endpoint is public,
 * so no credential or page cookie is involved.
 */
const lookupXVariant = createXVariantLookup({ fetch: (input, init) => fetch(input, init) })

/**
 * The bridge address automatic discovery last found.
 *
 * Kept so the TikTok shortcuts can reach the same origin without re-probing:
 * the bridge and the HTTP surface are one process on one port, and running a
 * nine-port sweep in front of every menu press would cost the user a second of
 * waiting for an address that has not moved.
 */
let discoveredBridgeUrl = ''

/**
 * The HTTP base a parallel port probe found, once one has answered.
 *
 * Cached separately from the bridge address: the two are discovered from the
 * same reply, but a failed probe must not be mistaken for a reachable bridge.
 */
let discoveredHostBase = ''

const STORAGE_KEY = 'dshSettings'

let settings: Settings = { ...SETTINGS_DEFAULTS }
let unrestrictedAccessActive = SETTINGS_DEFAULTS.unrestrictedBrowserAccess
let unrestrictedAccessRevision = 0
let unrestrictedRevocation: Promise<void> | undefined
let settingsPersistence = Promise.resolve()
let caps: BridgeCaps | null = null
let bridge: BridgeClient | null = null
let rpc: ReturnType<typeof createRpc> | null = null
const panelPorts = new Set<chrome.runtime.Port>()
const hostSave = createHostSaveClient({
  getSettings: () => settings,
  getDiscoveredBridgeUrl: () => discoveredBridgeUrl,
  getDiscoveredHostBase: () => discoveredHostBase,
  setDiscoveredHostBase: (base) => { discoveredHostBase = base },
})
const BRIDGE_KEEPALIVE_ALARM = 'bridge-keepalive'
/** Invalidates an asynchronous discovery attempt when its panel lease ends. */
let bridgeStartRevision = 0
/** Whether any lease ever started the bridge: the keepalive only restarts claimed connections. */
let bridgeClaimedOnce = false
/**
 * Service-worker restarts wipe module state. Persist the claim so a worker
 * recycled while queued submissions still run on the host can rejoin the
 * bridge without waiting for a panel.
 */
const bridgeClaimReady = Promise.resolve(chrome.storage.session.get('omnimux_bridge_claimed'))
  .then((stored) => {
    if ((stored as { omnimux_bridge_claimed?: unknown }).omnimux_bridge_claimed === true) bridgeClaimedOnce = true
  })
  .catch(() => {})
const interactionResponses = new InteractionResponseRouter()
const transientEvents = new TransientEventCache()
const tabAffinity = new TabAffinityController()
const focusedWindow = new FocusedWindowTracker()
const pageSessionContexts = new PageSessionContextTracker({
  read: async () => (await chrome.storage.session.get(PAGE_SESSION_CONTEXT_STORAGE_KEY))[PAGE_SESSION_CONTEXT_STORAGE_KEY],
  write: async (value) => {
    await chrome.storage.session.set({ [PAGE_SESSION_CONTEXT_STORAGE_KEY]: value })
  },
})
void chrome.storage.session.remove(LEGACY_RECENT_SESSION_STORAGE_KEY).catch(() => {})

async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(STORAGE_KEY)
  const loaded = normalizeSettings({ ...SETTINGS_DEFAULTS, ...(stored[STORAGE_KEY] as Partial<Settings> | undefined) })
  if (loaded.bridgeUrl === LEGACY_LOCAL_URL || loaded.bridgeUrl === `${LEGACY_LOCAL_URL}/`) {
    loaded.bridgeUrl = ''
    await chrome.storage.local.set({ [STORAGE_KEY]: loaded })
  }
  return loaded
}

/** Whether unrestricted access is enabled and no earlier grant is still being revoked. */
function unrestrictedAccessEnabled(): boolean {
  return unrestrictedAccessActive && unrestrictedRevocation === undefined
}

async function persistSettings(next: Partial<Settings>): Promise<void> {
  // Merge on top of the loaded settings, never on top of the defaults: a cold
  // boot where loadSettings() is still in flight must not let this write be
  // overwritten by the default-shaped base — the pairing approval's address
  // and token would revert to empty if the load landed afterwards.
  await settingsReady
  const changesUnrestrictedAccess = typeof next.unrestrictedBrowserAccess === 'boolean'
  const accessRevision = changesUnrestrictedAccess ? ++unrestrictedAccessRevision : unrestrictedAccessRevision
  const updated = normalizeSettings({ ...settings, ...next })
  const revokesUnrestrictedAccess = settings.unrestrictedBrowserAccess && !updated.unrestrictedBrowserAccess
  settings = updated
  setLoopbackBridgeToken(updated.token)
  if (!updated.unrestrictedBrowserAccess) unrestrictedAccessActive = false
  selectionWatch.syncSelectionWatch()
  let accessTransition: Promise<void> | undefined
  if (revokesUnrestrictedAccess) {
    let trackedRevocation!: Promise<void>
    trackedRevocation = revokeUnrestrictedAccess().finally(() => {
      if (unrestrictedRevocation !== trackedRevocation) return
      unrestrictedRevocation = undefined
      selectionWatch.syncSelectionWatch()
    })
    unrestrictedRevocation = trackedRevocation
    accessTransition = trackedRevocation
  } else if (unrestrictedRevocation !== undefined) {
    accessTransition = unrestrictedRevocation
  }
  const persisted = updated
  const write = settingsPersistence.then(async () => {
    await accessTransition
    await chrome.storage.local.set({ [STORAGE_KEY]: persisted })
  })
  settingsPersistence = write.catch(() => {})
  await write
  if (changesUnrestrictedAccess
    && accessRevision === unrestrictedAccessRevision
    && settings.unrestrictedBrowserAccess
    && persisted.unrestrictedBrowserAccess
    && unrestrictedRevocation === undefined) {
    unrestrictedAccessActive = true
    selectionWatch.syncSelectionWatch()
  }
}

/** The background worker formats approval prompts and tool errors, so sync persisted locale changes. */
void loadUiLocalePreference()
watchUiLocalePreference()

/** Settings load is shared by every lazy connection trigger. */
let settingsLoaded = false
const settingsReady = loadSettings().then((loaded) => {
  settings = loaded
  setLoopbackBridgeToken(loaded.token)
  unrestrictedAccessActive = loaded.unrestrictedBrowserAccess
  settingsLoaded = true
  if (loaded.devtoolsEnabled) {
    devtoolsController.resume()
    if (bridge?.connected === true) bridge.sendCapsUpdate(buildClientBridgeCaps())
  } else {
    void devtoolsController.revoke().catch(() => {})
  }
})

function armBridgeKeepalive(): void {
  chrome.alarms.create(BRIDGE_KEEPALIVE_ALARM, { periodInMinutes: 0.5 })
}

function disarmBridgeKeepalive(): void {
  void Promise.resolve(chrome.alarms.clear(BRIDGE_KEEPALIVE_ALARM)).catch(() => {})
}

/**
 * Tell every open panel the connection state, and optionally the settings a
 * pairing just bound or an immediate pairing cancellation/expiry notice.
 */
function panelStatus(
  boundSettings?: { bridgeUrl: string; token: string },
  pairingOutcome?: { state: 'cancelled' | 'expired' },
) {
  return {
    type: 'status',
    state: bridge?.state ?? ('stopped' as BridgeState),
    caps,
    ...(bridge?.connection === undefined ? {} : { connection: bridge.connection }),
    ...(boundSettings === undefined ? {} : { settings: boundSettings }),
    ...(pairingOutcome === undefined ? {} : { pairingOutcome }),
  }
}

function broadcastDevToolsState(): void {
  const payload = { type: 'devtools.state', state: devtoolsController.state() }
  for (const port of panelPorts) {
    try { port.postMessage(payload) } catch { /* port already closed */ }
  }
}

function broadcastStatus(
  boundSettings?: { bridgeUrl: string; token: string },
  pairingOutcome?: { state: 'cancelled' | 'expired' },
): void {
  const payload = panelStatus(boundSettings, pairingOutcome)
  for (const port of panelPorts) {
    try { port.postMessage(payload) } catch { /* port already closed */ }
  }
  broadcastDevToolsState()
}

function broadcastTabAffinity(): void {
  const payload = { type: 'tab-affinity', state: tabAffinity.snapshot() }
  for (const port of panelPorts) {
    try { port.postMessage(payload) } catch { /* port already closed */ }
  }
}

/** Which window each panel port belongs to, so a quote stays in its window. */
const panelPresence = new PanelPresence()
/** The conversation each live panel is displaying, used for close checkpoints. */
const panelActiveSessions = new WeakMap<chrome.runtime.Port, string>()

const selectionWatch = createSelectionWatchController({
  panelPorts,
  panelPresence,
  isSettingsLoaded: () => settingsLoaded,
  isUnrestrictedAccessEnabled: unrestrictedAccessEnabled,
  getSharePageContent: () => settings.sharePageContent,
})

function broadcastEvent(frame: ServerFrame): void {
  for (const port of panelPorts) {
    try { port.postMessage({ type: 'event', frame }) } catch { /* port already closed */ }
  }
}

// ---- Task completion notifications (F3) ----

const notifications = createNotificationController({
  panelPorts,
  getSettings: () => settings,
  getApprovalWindowId: (id) => approvals.windowId(id),
  openAssistantPanel: (windowId) => openAssistantPanel(windowId),
})

const approvals = new ApprovalCoordinator({
  deliver: notifications.deliverApproval,
  notify: notifications.notifyApproval,
  clearNotification: notifications.clearApprovalNotification,
  resolved: notifications.broadcastApprovalResolved,
})

const debuggerBroker = createDebuggerBroker({
  onTabDetached: (tabId) => {
    resetInputState(tabId)
  },
})

const inputRuntime: InputRuntime = {
  supported: devToolsSupported(),
  run: async <T>(tabId: number, operation: (client: CdpClient) => Promise<T>): Promise<T> => {
    const lease = await debuggerBroker.acquire(tabId, 'input')
    try {
      return await operation(lease.session)
    } finally {
      await lease.release()
    }
  },
}

function buildClientBridgeCaps(): BridgeCaps {
  return {
    textOnly: true,
    snapshotMaxChars: DEFAULT_SNAPSHOT_MAX_CHARS,
    maxInteractiveItems: 60,
    ...(typeof chrome !== 'undefined' && typeof chrome.tabs?.captureVisibleTab === 'function' ? { screenshot: true } : {}),
    devTools: settings.devtoolsEnabled && devToolsSupported(),
  }
}

const devtoolsController = createDevToolsController({
  broker: debuggerBroker,
  resolveTarget: async (sessionId) => {
    const resolved = await tabAffinityRuntime.resolveToolTab(sessionId)
    if ('ok' in resolved || resolved.id === undefined) return undefined
    return { tabId: resolved.id, url: resolved.url, title: resolved.title }
  },
  onStateChange: () => {
    broadcastDevToolsState()
  },
})

function cancelPendingApprovals(sessionId?: string): void {
  approvals.cancelAll(sessionId)
}

const tabAffinityRuntime = createTabAffinityRuntime({
  tabAffinity,
  focusedWindow,
  pageSessionContexts,
  panelPorts,
  panelPresence,
  panelActiveSessions,
  getSettings: () => settings,
  getCaps: () => caps,
  isUnrestrictedAccessEnabled: unrestrictedAccessEnabled,
  broadcastTabAffinity,
  cancelPendingApprovals,
  authorizeToolCall: (prompt, signal, windowId, sessionId, unrestrictedAccess) =>
    toolExecution.authorizeToolCall(prompt, signal, windowId, sessionId, unrestrictedAccess),
  gatewayRpc,
  devtoolsController,
  debuggerBroker,
  clearTabSelection: selectionWatch.clearTabSelection,
  clearWindowSelection: selectionWatch.clearWindowSelection,
})

const {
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
  registerChromeListeners: registerTabAffinityListeners,
} = tabAffinityRuntime

const toolExecution = createToolExecutionController({
  getSettings: () => settings,
  settingsReady,
  getCaps: () => caps,
  getBridge: () => bridge,
  isUnrestrictedAccessEnabled: unrestrictedAccessEnabled,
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
})

async function revokeUnrestrictedAccess(): Promise<void> {
  await Promise.allSettled([
    toolExecution.revokeUnrestrictedToolCalls(),
    revokeUnrestrictedRefreshes(),
  ])
}

/**
 * Drop a bridge this client lost to another browser (close 4000).
 *
 * `startBridge()` refuses to run while the client is evicted; only an explicit
 * user re-bind (pairing, settings save, instance switch) may clear that flag,
 * and every such path must clear it before starting or the attempt is a no-op.
 */
function resetEvictedBridge(): void {
  if (bridge === null || bridge.evicted !== true) return
  bridge.stop()
  bridge = null
  rpc = null
}

/** (Re)start the bridge with the current settings. 零配置：地址留空时自动探测；回环连接无需 token。 */
async function startBridge(): Promise<void> {
  const revision = ++bridgeStartRevision
  // Another browser owns the single bridge slot (close 4000) until the user
  // reconnects by saving settings or switching the dsh instance; an evicted
  // client must never auto-reclaim it.
  if (bridge?.evicted === true) return
  let url = canonicalLoopbackUrl(settings.bridgeUrl)
  if (url === '') {
    url = await discoverBridge(() => revision === bridgeStartRevision) ?? ''
    if (revision === bridgeStartRevision && url !== '') {
      discoveredBridgeUrl = canonicalLoopbackUrl(url)
      const base = httpBaseFromBridgeUrl(discoveredBridgeUrl)
      if (base !== null) discoveredHostBase = base
    }
  }
  // Discovery is asynchronous; a newer settings update may have started while
  // its fetches were in flight.
  if (revision !== bridgeStartRevision) return
  if (url === '') {
    bridge?.stop()
    bridge = null
    rpc = null
    broadcastStatus()
    return
  }
  // 手动填的地址常只有主机部分（如 ws://127.0.0.1:3080）；桥路径是协议
  // 常量，缺省时自动补全，避免连到根路径失败。
  try {
    const parsed = new URL(url)
    if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = BRIDGE_PATH
    url = parsed.toString()
  } catch {
    // 非法 URL 原样交给 WebSocket 构造函数报错。
  }
  if (bridge === null) {
    const client = new BridgeClient({
      onStateChange: (state) => {
        if (state !== 'connected') {
          toolExecution.cancelAllToolCalls()
          hostSave.failPendingImageAssetSaves()
          interactionResponses.failAll(responseMessages().disconnected)
          transientEvents.clear()
          clearAllInputStates()
          toolExecution.revokeDevToolsTrust()
          void devtoolsController.detachAll().catch(() => {})
          void debuggerBroker.detachAll().catch(() => {})
          caps = null
        }
        broadcastStatus()
        if (state === 'stopped') refreshPanelResumeHints()
      },
      onFrame: (frame) => {
        if (frame.t === 'event') {
          transientEvents.ingest(frame)
          broadcastEvent(frame)
          notifications.observeSessionEvent(frame)
          textGeneration.observeSessionCompletion(frame)
        }
        else if (frame.t === 'tool.call') toolExecution.routeToolCall(frame)
        else if (frame.t === 'tool.cancel') toolExecution.cancelToolCall(frame.id)
        else if (frame.t === 'respond.result') interactionResponses.route(frame)
        // rpc.result is settled by the rpc facade (wrapped below).
      },
      onHelloOk: (negotiated) => {
        caps = negotiated
        broadcastStatus()
        void toolExecution.pushBudgetToControlledTab(negotiated)
      },
      // The connection serves queued task submissions and completion
      // notifications, not just open panels: keep reconnecting with no panel.
    }, probeBridge, () => true, () => ({ devTools: settings.devtoolsEnabled && devToolsSupported() }))
    bridge = client
    rpc = createRpc(client)
  }
  bridgeClaimedOnce = true
  // Best-effort claim marker: a late discovery can outlive a torn-down test
  // (or a non-extension harness) where the global `chrome` is already gone.
  if (typeof chrome !== 'undefined') {
    void Promise.resolve(chrome.storage?.session?.set?.({ omnimux_bridge_claimed: true })).catch(() => {})
  }
  bridge.start(url, settings.token)
}

/** Wait for settings + an already configured bridge, starting it on demand. */
async function ensureBridgeForGeneration(timeoutMs = 5000): Promise<void> {
  await Promise.all([settingsReady, bridgeClaimReady])
  if (rpc !== null && bridge !== null && bridge.connected) return
  if (settings.token.trim() === '') {
    const zh = getUiLocale() === 'zh'
    throw new Error(zh
      ? '未连接 dsh：还没有配对令牌，请在插件设置里粘贴本机应用的配对令牌'
      : 'dsh is not connected: no pairing token yet — paste it in the extension settings')
  }
  resetEvictedBridge()
  if (bridge === null || bridge.state === 'stopped' || bridge.state === 'reconnecting') {
    armBridgeKeepalive()
    await startBridge()
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (rpc !== null && bridge !== null && bridge.connected) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const zh = getUiLocale() === 'zh'
  throw new Error(zh
    ? '连接 dsh 超时，请确认 OmniMux 已启动后重试'
    : 'Timed out connecting to dsh — make sure OmniMux is running and retry')
}

async function waitForBridgeCaps(timeoutMs = 2_000): Promise<BridgeCaps | null> {
  if (caps !== null) return caps
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (caps !== null) return caps
    if (bridge === null || !bridge.connected) return null
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  return caps
}

async function gatewayRpc(method: string, payload: unknown, options?: { timeoutMs?: number }): Promise<unknown> {
  if (rpc === null || bridge === null || !bridge.connected) {
    const zh = getUiLocale() === 'zh'
    // An unfilled pairing token is the dominant cause of a refused connection:
    // every instance — loopback included — demands the token, so name that
    // missing half instead of leaving the user to guess between two fields.
    if (settings.token.trim() === '') {
      throw new Error(zh
        ? '未连接 dsh：还没有配对令牌，请在插件设置里粘贴本机应用的配对令牌'
        : 'dsh is not connected: no pairing token yet — paste it in the extension settings')
    }
    throw new Error(zh
      ? '未连接 dsh（请检查设置中的地址与 token）'
      : 'dsh is not connected (check the bridge address and token in Settings)')
  }
  return rpc.request(method, payload, options)
}

const textGeneration = createTextGenerationController({
  getSettings: () => settings,
  ensureBridgeForGeneration,
  waitForBridgeCaps,
  gatewayRpc,
  completeTextFallback: (systemPrompt, userMessage, model) => model === ''
    ? gatewayRpc(BRIDGE_COMPLETE_TEXT_METHOD, { prompt: userMessage, system: systemPrompt })
    : gatewayRpc(BRIDGE_COMPLETE_TEXT_METHOD, { prompt: userMessage, system: systemPrompt, model }),
})

// ---- DSH instance / port switch listener ----

/**
 * The loopback port this extension is pointed at right now.
 *
 * Pairing must hit the instance the bridge would use: the configured address
 * wins, then the last discovered one, then the OmniMux Dev default.
 */
function currentHostPort(): number {
  for (const candidate of [settings.bridgeUrl, discoveredBridgeUrl]) {
    const match = /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)/u.exec(candidate)
    if (match !== null) return Number.parseInt(match[1], 10)
  }
  return 45120
}

const pairing = createPairingController({
  currentHostPort,
  persistSettings,
  resetEvictedBridge,
  startBridge,
  removeTab: async (tabId) => { await chrome.tabs.remove(tabId) },
  broadcastStatus,
})

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (typeof message !== 'object' || message === null) return
  const msg = message as { type?: unknown }
  if (msg.type !== 'PAIR_START') return
  void pairing.startPairing().then(sendResponse, () => sendResponse({ ok: false, message: 'pairing failed' }))
  return true
})

const floatingMediaGrants = createMediaGrants(chrome.runtime.id, chrome.runtime.getURL('panel/index.html'))
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return
  const msg = message as { type?: unknown; payload?: unknown; grant?: unknown }
  if (msg.type === 'FILL_FLOAT_STRUCTURED_DRAFT') {
    if (!isOwnFloatingPanel(sender, chrome.runtime.id, chrome.runtime.getURL('panel/index.html'))) {
      sendResponse({ ok: false, message: '填写来源无效' })
      return
    }
    void chrome.tabs.sendMessage(sender.tab!.id!, {
      action: 'FILL_STRUCTURED_DRAFT', payload: msg.payload,
    }, { frameId: 0 }).then(sendResponse, () => sendResponse({ ok: false, message: '页面暂时无法填写' }))
    return true
  }
  if (msg.type === 'FILL_FLOAT_HOST_DOM') {
    if (!isOwnFloatingPanel(sender, chrome.runtime.id, chrome.runtime.getURL('panel/index.html'))) {
      sendResponse({ success: false, message: '填写来源无效' })
      return
    }
    const text = typeof (msg.payload as { text?: unknown } | undefined)?.text === 'string'
      ? (msg.payload as { text: string }).text
      : ''
    void chrome.tabs.sendMessage(sender.tab!.id!, {
      action: 'FILL_HOST_DOM', payload: { text },
    }, { frameId: 0 }).then(sendResponse, () => sendResponse({ success: false, message: '页面暂时无法填写' }))
    return true
  }
  if (msg.type === 'ISSUE_FLOAT_MEDIA_GRANT') {
    sendResponse({ grant: floatingMediaGrants.issue(sender, msg.payload) })
  } else if (msg.type === 'TAKE_FLOAT_MEDIA_GRANT') {
    sendResponse({ media: floatingMediaGrants.take(sender, msg.grant) })
  }
})

// ---- Content script messages & 页面内作品直传（不走云端采集） ----
//
// 保存作品时先在当前标签页里提取，成功即把作品与媒体直链交给 host 落盘；
// 提取不到（或 host 拒绝）就回退旧的 import-url 链路，绝不假成功。

/** 捕获尝试的等待预算：内容脚本在页面加载后才注入，刚打开页面时可能还不在。 */
export const CAPTURE_ATTEMPT_COUNT = 3
export const CAPTURE_RETRY_DELAY_MS = 400

/**
 * 一次页面捕获的结果。
 *
 * 失败原因需要区分，才能告诉用户为什么回退到云端解析：
 * - `no-tab`：当前没有可保存的 http(s) 标签页；
 * - `capture-unavailable`：内容脚本始终没有应答（未注入/已卸载）；
 * - `capture-empty`：内容脚本应答了，但页面上没有可提取的作品。
 */
export type CaptureAttempt =
  | { kind: 'captured', post: NonNullable<ReturnType<typeof readCapturedPost>> }
  | { kind: 'no-tab' }
  | { kind: 'capture-unavailable' }
  | { kind: 'capture-empty' }

/** One `CAPTURE_POST` round trip; `null` when the tab has no answering content script. */
function sendCaptureRequest(tabId: number): Promise<{ ok?: boolean, post?: unknown } | null> {
  return new Promise((resolve) => {
    try {
      // 只问顶层 frame：页面里的 iframe 也有内容脚本，会抢先回答 ok:false，把
      // 一个本来能采集的页面变成「无作品」并回退云端（真实浏览器验收发现）。
      chrome.tabs.sendMessage(tabId, { action: 'CAPTURE_POST' }, { frameId: 0 }, (reply) => {
        if (chrome.runtime?.lastError || !reply) resolve(null)
        else resolve(reply as { ok?: boolean, post?: unknown })
      })
    } catch {
      resolve(null)
    }
  })
}

/**
 * 向当前活动标签页索取作品提取结果，带短暂重试。
 *
 * 大页面刚打开时内容脚本可能尚未注入；一次失败就回退云端会让不支持的站点直接
 * 失败（真实浏览器验收发现）。这里最多等 ~1.2s，仍失败才把原因交给调用方。
 */
export async function capturePostFromActiveTab(): Promise<CaptureAttempt> {
  let lastReply: { ok?: boolean, post?: unknown } | null = null
  for (let attempt = 0; attempt < CAPTURE_ATTEMPT_COUNT; attempt += 1) {
    let tabs: chrome.tabs.Tab[] | undefined
    try {
      tabs = await chrome.tabs?.query?.({ active: true, currentWindow: true })
    } catch {
      return { kind: 'no-tab' }
    }
    const tab = tabs?.[0]
    if (tab?.id === undefined || typeof tab.url !== 'string' || !/^https?:/i.test(tab.url)) {
      return { kind: 'no-tab' }
    }
    const reply = await sendCaptureRequest(tab.id)
    lastReply = reply
    if (reply?.ok === true) {
      const post = readCapturedPost(reply.post)
      if (post !== null) return { kind: 'captured', post }
    }
    if (attempt < CAPTURE_ATTEMPT_COUNT - 1) {
      await new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_DELAY_MS))
    }
  }
  return { kind: lastReply === null ? 'capture-unavailable' : 'capture-empty' }
}

/** Cache one captured post for the panel's media strip; a cache miss never fails a save. */
async function cacheCapturedPost(post: NonNullable<ReturnType<typeof readCapturedPost>>): Promise<void> {
  const firstMedia = post.media[0]
  try {
    await appendMediaInspiration({
      id: `insp_${Date.now().toString(36)}`,
      src: post.cover_url || firstMedia?.url || post.source_url,
      type: (post.content_shape === 'video' || firstMedia?.type === 'video') ? 'video' : 'image',
      pageUrl: post.source_url,
      pageTitle: post.title,
      alt: post.content,
      previewSrc: post.cover_url || firstMedia?.url || '',
      width: 0,
      height: 0,
      naturalWidth: 0,
      naturalHeight: 0,
      capturedAt: Date.now(),
    })
  } catch {
    // 缓存失败不影响已入库的作品
  }
}

/**
 * 把页面提取到的作品直传 host 下载入库。
 *
 * 直传请求会等 host 完成媒体下载，所以超时比纯元数据请求宽；下载失败时 host
 * 会返回 4xx，调用方回退旧的导入链路。
 */
async function saveCapturedPostOnHost(
  post: ReturnType<typeof readCapturedPost>,
  candidatePorts: number[],
): Promise<{ ok: true; existing: boolean } | { ok: false }> {
  const body = buildCaptureRequestBody(post, '', navigator.userAgent)
  if (body === null) return { ok: false }
  for (const port of candidatePorts) {
    try {
      const res = await loopbackFetch(`http://127.0.0.1:${port}${INSPIRATION_CAPTURE_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) continue
      return { ok: true, ...readCaptureSaveOutcome(await res.json().catch(() => null)) }
    } catch {
      // 该端口没有本机 host：试下一个
    }
  }
  return { ok: false }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (typeof message !== 'object' || message === null) return
  if (sender.id !== chrome.runtime.id) return
  if (sender.tab?.id === undefined) return
  const type = (message as { type?: unknown }).type
  if (type === 'DSH_CONTENT_READY') {
    // navigation.ts also listens for this frame-ready announcement; only this
    // listener answers it, telling a fresh document whether to watch
    // selections. The revision lets a slow reply lose to a newer broadcast.
    const watchVersion = selectionWatch.getWatchVersion()
    sendResponse({
      selectionWatch: selectionWatch.selectionWatchEnabled(sender.tab.windowId),
      selectionWatchEpoch: watchVersion.epoch,
      selectionWatchRevision: watchVersion.revision,
    })
    return
  }

  // ---- TikTok scene shortcuts ----
  if (type === TIKTOK_RUNTIME_MESSAGE.fetchMedia || type === TIKTOK_RUNTIME_MESSAGE.saveToInspiration) {
    const request = readTiktokShortcut(message)
    if (request === null) {
      sendResponse({ ok: false, error: { code: 'invalid-request', message: 'shortcut payload is malformed' } })
      return
    }
    void hostSave.runTiktokShortcut(type, request).then(
      (result) => { sendResponse({ ok: true, result }) },
      () => { sendResponse({ ok: false, error: { code: 'shortcut-failed', message: 'shortcut failed' } }) },
    )
    return true // async response
  }

  // ---- X/Twitter share menu shortcut ----
  if (type === X_SHARE_TO_INSPIRATION_MESSAGE) {
    const payload = readXShareTweetPayload(message)
    if (payload === null) {
      sendResponse({ ok: true, result: { ok: false, code: 'invalid-request' } })
      return
    }
    void (async () => {
      await settingsReady
      return saveXTweetToHost(payload, {
        resolveHostBase: (options) => hostSave.hostHttpBase(options),
        clearCachedHostBase: () => {
          discoveredBridgeUrl = ''
          hostSave.resetDiscoveredHostBase()
        },
        getBridgeToken: async () => settings.token.trim() || (await readStoredBridgeToken()),
        fetchImpl: loopbackFetch,
        lookupXVariant,
        cacheSavedPost: async (saved) => {
          try {
            await appendMediaInspiration({
              id: `insp_${Date.now().toString(36)}`,
              src: saved.coverUrl || saved.url,
              type: saved.type,
              pageUrl: saved.url,
              pageTitle: saved.title,
              alt: saved.content,
              previewSrc: saved.coverUrl,
              width: 0,
              height: 0,
              naturalWidth: 0,
              naturalHeight: 0,
              capturedAt: Date.now(),
            })
          } catch (error) {
            console.debug('[omnimux-browser] x-share-save cache skipped:', error)
          }
        },
        userAgent: navigator.userAgent,
      })
    })().then(
      (result) => { sendResponse({ ok: true, result }) },
      (error) => {
        console.debug('[omnimux-browser] x-share-save handler error:', error)
        sendResponse({ ok: true, result: { ok: false, code: 'rejected' } })
      },
    )
    return true // async response
  }

  // ---- X/Twitter profile More menu shortcut (account monitoring) ----
  if (type === X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE) {
    const payload = readXProfileMonitorPayload(message)
    if (payload === null) {
      sendResponse({ ok: true, result: { ok: false, code: 'invalid-request', target: 'account' } })
      return
    }
    void (async () => {
      await settingsReady
      return saveXProfileToHost(payload, {
        resolveHostBase: (options) => hostSave.hostHttpBase(options),
        clearCachedHostBase: () => {
          discoveredBridgeUrl = ''
          hostSave.resetDiscoveredHostBase()
        },
        getBridgeToken: async () => settings.token.trim() || (await readStoredBridgeToken()),
        fetchImpl: loopbackFetch,
      })
    })().then(
      (result) => { sendResponse({ ok: true, result }) },
      (error) => {
        console.debug('[omnimux-browser] x-profile-save handler error:', error)
        sendResponse({ ok: true, result: { ok: false, code: 'rejected', target: 'account' } })
      },
    )
    return true // async response
  }

  // ---- Page-media hover capsule ----
  //
  // These messages are the only traffic the hover assistant produces, and only
  // after the user presses a capsule icon: hovering itself never wakes this
  // worker.

  if (type === 'DSH_CHECK_SIDE_PANEL_OPEN') {
    // Asked before anything opens: one window must never end up with both the
    // native side panel and the floating workstation showing one conversation.
    // A window nobody has proved a panel in answers `active: false`, so the
    // capsule keeps the floating workstation as its channel.
    const windowId = sender.tab.windowId
    sendResponse({ ok: true, active: panelPresence.hasPanelInWindow(panelPorts, windowId) })
    return
  }

  if (type === 'DSH_MEDIA_TO_INSPIRATION') {
    const payload = readHoveredMedia(message)
    if (payload === null) {
      sendResponse({ ok: false, error: { code: 'invalid-media', message: 'media payload is malformed' } })
      return
    }
    void Promise.allSettled([
      hostSave.saveMediaToHostInspiration(payload),
      appendMediaInspiration(payload),
    ]).then(
      ([hostRes, localRes]) => {
        const localResult = localRes.status === 'fulfilled' ? localRes.value : null
        const hostSaved = hostRes.status === 'fulfilled' && hostRes.value
        if (hostSaved || (localResult && localResult.ok)) {
          sendResponse({
            ok: true,
            result: localResult ?? { ok: true, total: 1, duplicate: false, evicted: 0, savedAt: Date.now() },
            hostSaved,
          })
          return
        }
        sendResponse({ ok: false, error: { code: 'storage-failed', message: 'inspiration store rejected the write' } })
      },
      () => { sendResponse({ ok: false, error: { code: 'storage-failed', message: 'inspiration store rejected the write' } }) },
    )
    return true
  }

  if (type === 'DSH_MEDIA_TO_ASSETS') {
    const payload = readHoveredMedia(message)
    if (payload === null || payload.type !== 'image' || !/^https?:/i.test(payload.src)) {
      sendResponse({ ok: false, error: { code: 'invalid-media' } })
      return
    }
    const requestId = normalizeSaveRequestId((message as { requestId?: unknown }).requestId)
    hostSave.registerImageAssetSave(requestId, sendResponse)
    const localTarget = bridge?.localTarget ?? null
    void saveImageAssetRpc(
      {
        rpc,
        localTarget: localTarget === null
          ? null
          : { generation: localTarget.generation, url: localTarget.url, caps: caps === null ? null : (caps as unknown as Record<string, unknown>) },
        currentHelloGeneration: () => bridge?.helloGeneration ?? 0,
        locale: getUiLocale() === 'en' ? 'en' : 'zh',
      },
      payload,
      requestId,
    ).then(
      (answer) => { hostSave.settleImageAssetSave(requestId, answer) },
      () => { hostSave.settleImageAssetSave(requestId, { ok: false, error: { code: 'save-unconfirmed' } }) },
    )
    return true
  }

  if (type === 'DSH_X_VIDEO_VARIANTS') {
    // An X video's real mp4 addresses only exist in the public syndication
    // payload; the page plays HLS through a `blob:` handle. The endpoint refuses
    // page origins by CORS, so only the worker can read it.
    void lookupXVariant((message as { tweetId?: unknown }).tweetId).then(
      (answer) => { sendResponse(answer) },
      () => { sendResponse({ ok: false, error: { code: 'fetch-failed' } }) },
    )
    return true
  }

  if (type === 'DSH_MEDIA_DOWNLOAD') {
    // The address was already resolved by the content script; this worker only
    // turns it into a real file. `chrome.downloads` uses the browser's own
    // network stack, so a CDN that wants no page credentials still downloads.
    void startMediaDownload(
      (message as { request?: unknown }).request,
      {
        download: (options) => new Promise<number>((resolve, reject) => {
          chrome.downloads.download(options, (downloadId) => {
            const failure = chrome.runtime.lastError
            if (failure !== undefined) {
              reject(new Error(failure.message ?? 'download failed'))
              return
            }
            resolve(downloadId)
          })
        }),
      },
    ).then(
      (answer) => { sendResponse(answer) },
      () => { sendResponse({ ok: false, code: 'download-failed' }) },
    )
    return true
  }

  if (type === 'DSH_OPEN_ASSISTANT_WITH_MEDIA') {
    const payload = readHoveredMedia(message)
    if (payload === null) {
      sendResponse({ ok: false, error: { code: 'invalid-media', message: 'media payload is malformed' } })
      return
    }
    // `chrome.sidePanel.open()` needs the click's user gesture, so the panel is
    // opened from inside this handler and the payload is stashed for the panel to
    // collect once its port connects.
    const windowId = sender.tab.windowId
    // A panel that is already open owns the conversation on screen: it takes the
    // media over its port, and nothing has to open or be stashed for a later
    // collector that will never run.
    if (selectionWatch.deliverMediaToPanels(windowId, payload)) {
      sendResponse({ ok: true, result: { channel: 'side-panel', tabId: sender.tab.id, active: true } })
      return
    }
    hostSave.stashPendingMedia(windowId, payload)
    openAssistantPanel(windowId)
    sendResponse({ ok: true, result: { channel: 'side-panel', tabId: sender.tab.id, active: false } })
    return
  }

  if (type === 'DSH_MEDIA_ATTACH_REQUEST') {
    // A freshly opened side panel asks for the media that sent it here.
    const msgObj = message as { payload?: unknown; windowId?: unknown }
    const wanted = msgObj?.payload
    const requestedId = typeof wanted === 'object' && wanted !== null
      ? (wanted as { id?: unknown }).id
      : undefined
    const winId = typeof msgObj?.windowId === 'number' ? msgObj.windowId : sender.tab?.windowId
    const payload = hostSave.takePendingMedia(winId, typeof requestedId === 'string' ? requestedId : undefined)
    sendResponse({ ok: true, result: payload === null ? { pending: false } : { pending: true, media: payload } })
    return
  }

  if (type !== 'DSH_SELECTION' || sender.tab === undefined) return
  selectionWatch.recordSelection(sender.tab, sender.frameId ?? 0, (message as { selection?: unknown }).selection)
})

/**
 * Make sure one session has a live tab binding, binding it to the active tab
 * when it has none.
 *
 * A session created before the extension was paired (or while the bridge was
 * down) never passed through the `session.active` / `isNew` path, so it holds
 * no binding — and `session.prompt` used to refuse it forever, which is how a
 * user who had just paired successfully still could not send. Binding on
 * demand keeps the guard's intent (a live tab) without the dead end.
 *
 * @param sessionId - the session about to be prompted.
 * @returns true when the session is bound (or was just bound); false when no
 *   active tab could be resolved, in which case no binding is left behind.
 */
async function ensureSessionTabBinding(sessionId: string): Promise<boolean> {
  if (tabAffinity.getSessionTab(sessionId) !== undefined) return true
  await Promise.all([affinityReady, pageSessionContexts.ready])
  const tab = await syncActiveTab()
  const summary = tab === undefined ? null : summarizeTab(tab)
  if (summary === null) return false
  tabAffinity.bindNewSession(sessionId, summary)
  pageSessionContexts.bind(sessionId, { id: summary.tabId, ...summary })
  resetTabSnapshot(summary.tabId)
  persistTabAffinity()
  broadcastTabAffinity()
  await refreshSessionSnapshot(sessionId).catch(() => {})
  return tabAffinity.getSessionTab(sessionId) !== undefined
}

async function prepareSessionPrompt(rpcSessionId: string | undefined): Promise<void> {
  const refresh = rpcSessionId === undefined
    ? Promise.resolve()
    : getSessionSnapshotRefresh(rpcSessionId) ?? Promise.resolve()
  const ready = await Promise.resolve().then(async () => {
    await refresh
    if (rpcSessionId === undefined) return true
    return ensureSessionTabBinding(rpcSessionId)
  })
  if (!ready) {
    const zh = getUiLocale() === 'zh'
    // A refusal must leave the user something to do: the previous
    // English-only throw stranded anyone whose session predated pairing.
    throw new Error(zh
      ? '当前没有可绑定的网页标签页：请先切到要操作的网页，再发送'
      : 'No live browser tab is available: open the page you want to act on, then send again')
  }
}

// ---- Panel ports ----

registerPanelPortListener({
  panelPorts,
  panelPresence,
  panelActiveSessions,
  settingsReady,
  affinityReady,
  getSettings: () => settings,
  getBridge: () => bridge,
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
  syncSelectionWatch: selectionWatch.syncSelectionWatch,
  syncActiveTab,
  prepareSessionPrompt,
  gatewayRpc,
  currentSelection: selectionWatch.current,
  clearSelectionMatching: selectionWatch.clearSelectionMatching,
  clearWindowSelectionOnDisconnect: selectionWatch.clearWindowSelectionOnDisconnect,
  postResumeHint,
  refreshPanelResumeHints,
  bindNewSessionForActiveTab,
  resolveTabAffinityResponse,
  trackSessionSnapshotRefresh,
  rebindTabAffinityToActive,
  checkpointSessionPage,
  revokeDevToolsTrust: toolExecution.revokeDevToolsTrust,
  clearSessionTrust: toolExecution.clearSessionTrust,
})

chrome.notifications.onClicked.addListener((notificationId) => {
  notifications.handleNotificationClick(notificationId)
})

// ---- Tab affinity ----

registerTabAffinityListeners()

// ---- Keepalive ----

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== BRIDGE_KEEPALIVE_ALARM) return
  // An evicted client (close 4000) lost the single bridge slot to another
  // browser; the keepalive must not reclaim it — disarm until a settings save
  // or panel action starts the bridge again.
  if (bridge?.evicted === true) {
    disarmBridgeKeepalive()
    return
  }
  // Panels may all be closed while queued submissions still run on the host:
  // restart a lost connection so turn/end notifications and the next panel
  // session see live state instead of a dead bridge. The keepalive never
  // creates a first claim — only a panel open or settings save does that.
  if (bridge === null || bridge.state === 'reconnecting' || bridge.state === 'stopped') {
    void Promise.all([settingsReady, bridgeClaimReady]).then(() => {
      if (bridgeClaimedOnce) void startBridge()
    })
  }
})

// ---- Boot ----

interface FirefoxSidebarAction {
  open(): Promise<void> | void
}

function openAssistantPanel(windowId?: number): void {
  if (import.meta.env.EXT_TARGET === 'firefox') {
    const sidebar = (chrome as unknown as { sidebarAction?: FirefoxSidebarAction }).sidebarAction
    if (sidebar === undefined) return
    void Promise.resolve(sidebar.open()).catch(() => {})
    return
  }
  if (windowId !== undefined) void chrome.sidePanel.open({ windowId }).catch(() => {})
}

// Open the side panel when the toolbar icon is clicked.
// Chrome 116+ uses chrome.sidePanel; Firefox has no sidePanel API, so the
// action click opens the sidebar via sidebarAction.open() (user gesture).
if (import.meta.env.EXT_TARGET === 'firefox') {
  chrome.action.onClicked.addListener(() => { openAssistantPanel() })
} else {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
}

// Open welcome onboarding page on install while keeping unrestrictedBrowserAccess opt-in (false by default).
chrome.runtime.onInstalled?.addListener((details) => {
  if (details.reason === 'install') {
    void chrome.storage.local.get('dshSettings').then((stored) => {
      const existing = (stored.dshSettings as Partial<Settings> | undefined) ?? {}
      if (existing.unrestrictedBrowserAccess === undefined) {
        void chrome.storage.local.set({
          dshSettings: {
            ...existing,
            unrestrictedBrowserAccess: false,
          },
        }).catch(() => {})
      }
    }).catch(() => {})
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome/index.html') }).catch(() => {})
  }
})

// Arm the keepalive on every worker start: panel connections, settings saves
// and this line all share the same alarm, so a worker restarted while tasks
// still run on the host finds its way back to the bridge without a panel.
armBridgeKeepalive()

const RIVAL_CLASSIFY_PATH = '/omnimux/inspiration/local/rival-accounts/classify'
const RIVAL_ACCOUNTS_PATH = '/omnimux/inspiration/local/rival-accounts'

async function classifySaveTargetOnHost(
  url: string,
  candidatePorts: number[],
): Promise<{ ok: true; classification: SaveTargetClassification } | { ok: false }> {
  for (const port of candidatePorts) {
    try {
      const res = await loopbackFetch(`http://127.0.0.1:${port}${RIVAL_CLASSIFY_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(1_500),
      })
      if (!res.ok) continue
      const classification = readSaveTargetClassification(await res.json().catch(() => null))
      if (classification !== null) return { ok: true, classification }
    } catch {
      // 该端口没有本机 host：试下一个
    }
  }
  return { ok: false }
}

async function importRivalAccountOnHost(
  url: string,
  candidatePorts: number[],
): Promise<{ ok: true; handle?: string; existing: boolean } | { ok: false }> {
  for (const port of candidatePorts) {
    try {
      const res = await loopbackFetch(`http://127.0.0.1:${port}${RIVAL_ACCOUNTS_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, background: true }),
        signal: AbortSignal.timeout(3_500),
      })
      if (!res.ok) continue
      return { ok: true, ...readAccountImportOutcome(await res.json().catch(() => null)) }
    } catch {
      // 该端口没有本机 host：试下一个
    }
  }
  return { ok: false }
}

function readSaveTargetProbeUrl(message: { url?: unknown; payload?: Record<string, unknown> }): string {
  if (typeof message.url === 'string' && message.url.trim() !== '') return message.url.trim()
  const payloadUrl = message.payload?.url
  return typeof payloadUrl === 'string' ? payloadUrl.trim() : ''
}

// 监听来自前台面板的实例切换与设置更新消息，彻底打通连接业务逻辑
chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  const m = msg as { type?: string; payload?: Record<string, unknown> } | null
  if (m?.type === 'CAPTURE_MEDIA_CHUNK') {
    // 内容脚本每读完 1MB 就把 base64 块交过来；host 接受后才回 ack，保证顺序。
    void forwardMediaChunk(m as unknown as Record<string, unknown>).then(
      (result) => sendResponse(result),
      (error) => sendResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }),
    )
    return true
  }
  if (m?.type === 'ACCOUNT_REFRESH_CLAIM' || m?.type === 'ACCOUNT_REFRESH_COMPLETE') {
    // 账号主页的手动更新：内容脚本采集前/后各一次，只走本机 host。
    void (async () => {
      const ports = await hostSave.resolveHostCandidatePorts()
      if (m.type === 'ACCOUNT_REFRESH_CLAIM') {
        const token = typeof m.payload?.token === 'string' ? m.payload.token : ''
        const pageUrl = typeof m.payload?.pageUrl === 'string' ? m.payload.pageUrl : ''
        const handle = typeof m.payload?.handle === 'string' ? m.payload.handle : ''
        const result = await claimAccountRefresh(ports, { token, pageUrl, handle })
        sendResponse(result)
        return
      }
      const token = typeof m.payload?.token === 'string' ? m.payload.token : ''
      const account = m.payload?.account && typeof m.payload.account === 'object'
        ? m.payload.account as Record<string, unknown>
        : {}
      const result = await completeAccountRefresh(ports, { token, account })
      sendResponse(result)
    })().then(() => undefined, (error) => sendResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }))
    return true
  }
  if (m?.type === 'ACCOUNT_REFRESH_CLOSE_TAB') {
    const tabId = sender.tab?.id
    if (tabId !== undefined) void closeRefreshedTab(tabId)
    sendResponse({ ok: tabId !== undefined })
    return true
  }
  if (m?.type === 'SWITCH_DSH_PORT' || m?.type === 'SETTINGS_UPDATED') {
    const runtimeId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined
    const ownExtensionPrefix = typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
      ? chrome.runtime.getURL('')
      : ''
    const senderExtensionMismatch = runtimeId !== undefined && sender?.id !== runtimeId
    const senderUrl = typeof sender?.url === 'string' ? sender.url : undefined
    const senderOrigin = typeof (sender as { origin?: unknown } | undefined)?.origin === 'string'
      ? (sender as { origin: string }).origin
      : undefined
    const senderTabNotOwn = sender?.tab !== undefined && (
      (senderUrl !== undefined && (ownExtensionPrefix === '' || !senderUrl.startsWith(ownExtensionPrefix)))
      || (senderOrigin !== undefined && (ownExtensionPrefix === '' || !`${senderOrigin}/`.startsWith(ownExtensionPrefix)))
    )
    if (senderExtensionMismatch || senderTabNotOwn) {
      sendResponse({ ok: false, message: 'untrusted sender' })
      return false
    }
  }
  if (m?.type === 'SWITCH_DSH_PORT') {
    const port = m.payload?.port
    const bridgeUrl = (typeof m.payload?.bridgeUrl === 'string' && m.payload.bridgeUrl)
      || (typeof port === 'number' ? `ws://127.0.0.1:${port}/ext/bridge` : undefined)
    const token = typeof m.payload?.token === 'string' ? m.payload.token : undefined
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535) {
      void Promise.resolve(chrome.storage?.local?.set?.({ omnimux_target_port: String(port) })).catch(() => {})
    }
    if (!bridgeUrl) {
      sendResponse({ ok: false, message: 'invalid bridgeUrl' })
      return false
    }
    const patch: Partial<Settings> = { bridgeUrl }
    if (token !== undefined) patch.token = token
    void persistSettings(patch).then(async () => {
      bridgeStartRevision += 1
      resetEvictedBridge()
      armBridgeKeepalive()
      await startBridge()
      broadcastStatus()
      sendResponse({ ok: true })
    }).catch((err: unknown) => {
      sendResponse({ ok: false, message: err instanceof Error ? err.message : String(err) })
    })
    return true
  } else if (m?.type === 'SETTINGS_UPDATED') {
    const nextSettings = (m.payload ?? {}) as Partial<Settings>
    void persistSettings(nextSettings).then(async () => {
      bridgeStartRevision += 1
      resetEvictedBridge()
      armBridgeKeepalive()
      await startBridge()
      broadcastStatus()
      sendResponse({ ok: true })
    }).catch((err: unknown) => {
      sendResponse({ ok: false, message: err instanceof Error ? err.message : String(err) })
    })
    return true
  } else if (textGeneration.handleCopilotMessage(m, sendResponse)) {
    return true
  } else if (m?.type === 'DSH_CLASSIFY_SAVE_TARGET') {
    // 面板在页面 URL 变化时询问保存去向，只用来切换按钮文案；真正的分流仍在
    // DSH_SAVE_INSPIRATION_PANEL 里重新分类决定，面板状态无权决定数据落点。
    const url = readSaveTargetProbeUrl(m as { url?: unknown; payload?: Record<string, unknown> })
    if (url === '') {
      sendResponse({ ok: false })
      return true
    }
    void (async () => {
      const candidatePorts = await hostSave.resolveHostCandidatePorts()
      const classified = await classifySaveTargetOnHost(url, candidatePorts)
      sendResponse(classified.ok
        ? {
            ok: true,
            kind: classified.classification.kind,
            platform: classified.classification.platform,
            ...(classified.classification.handle ? { handle: classified.classification.handle } : {}),
          }
        : { ok: false })
    })()
    return true
  } else if (m?.type === 'DSH_SAVE_INSPIRATION_PANEL') {
    const payload = m.payload as {
      targetUrl?: string
      title?: string
      type?: 'video' | 'image'
      source_platform?: string
      sourcePlatform?: string
      cover_url?: string
      coverUrl?: string
      media_urls?: string[]
      mediaUrls?: string[]
      content?: string
      // Captured-post fields. This list is explicit: a key missing here never
      // reaches `itemBody`, and the host would store the row without it.
      content_shape?: string
      author?: Record<string, unknown>
      stats?: Record<string, unknown>
      posted_at?: string | null
      quoted?: Record<string, unknown>
      poll?: Record<string, unknown>
      thread_items?: string[]
      auto_analyze?: boolean
      tags?: string[]
      targetPort?: number
      /** 整页保存（未指定具体媒体）时允许页面内提取作品后直传。 */
      capturePage?: boolean
    } | undefined

    const targetUrl = payload?.targetUrl || ''
    if (!targetUrl) {
      sendResponse({ ok: false, message: 'url is required' })
      return true
    }

    void (async () => {
      const candidatePorts = await hostSave.resolveHostCandidatePorts(payload?.targetPort)

      // 1. host 分类先行：账号主页写账号监控，其余（content/unknown/分类失败）走灵感库。
      //    分类失败不是保存失败——它只是把这次保存留在原来的灵感库路径上。
      const classified = await classifySaveTargetOnHost(targetUrl, candidatePorts)
      const saveTarget = saveTargetFromClassification(classified.ok ? classified.classification : null)
      if (saveTarget === 'account') {
        const accountResult = await importRivalAccountOnHost(targetUrl, candidatePorts)
        if (accountResult.ok) {
          // 账号导入不写媒体缓存：那份缓存只服务灵感库卡片。
          sendResponse({
            ok: true,
            target: 'account',
            ...(accountResult.handle ? { handle: accountResult.handle } : {}),
            existing: accountResult.existing,
          })
          return
        }
        // 账号导入失败：回退到灵感库保存，并如实返回最终落库位置（spec §10）。
      }

      // 2. 作品页：先在页面内提取（内容脚本可能尚未注入，带短暂重试），成功即由
      //    host 下载落盘；确实失败才继续走 import-url，并把失败原因带回面板。
      // 2. 作品页：先在页面内提取（内容脚本可能尚未注入，带短暂重试）。TikTok/抖音
      //    的 CDN 拒绝 host 下载，改由页面内取字节分块回传；其它平台照旧由 host 下载。
      //    两条路都失败才继续走 import-url，并把真实原因带回面板。
      let captureFallback: string | undefined
      if (payload?.capturePage === true) {
        const attempt = await capturePostFromActiveTab()
        if (attempt.kind === 'captured') {
          if (attempt.post.media.length === 0) {
            // 页面只有标题、没有可下载素材：直传不会写入任何东西，按「无作品」回退。
            captureFallback = 'capture-empty'
          } else {
            if (shouldRelayPost(attempt.post)) {
              const tabId = await activeHttpTabId()
              const relayed = tabId === null
                ? { ok: false as const, reason: 'capture-media-unavailable' }
                : await relayCapturedMedia(attempt.post, tabId, candidatePorts)
              if (relayed.ok) {
                await cacheCapturedPost(attempt.post)
                sendResponse({ ok: true, target: 'inspiration', via: 'relay' })
                return
              }
              captureFallback = relayed.reason
            }
            const captureResult = await saveCapturedPostOnHost(attempt.post, candidatePorts)
            if (captureResult.ok) {
              await cacheCapturedPost(attempt.post)
              sendResponse({
                ok: true,
                target: 'inspiration',
                via: 'capture',
                existing: captureResult.existing,
              })
              return
            }
            if (captureFallback === undefined) captureFallback = 'capture-rejected'
          }
        } else {
          captureFallback = attempt.kind
        }
      }

      let saved = false
      // The host answers 431 before routing when the request's header block is
      // over its 16 KiB budget. Carrying no cookies makes that pathological
      // rather than ordinary, but the panel still needs the real reason instead
      // of "is OmniMux running?" when another client triggers it.
      let headerOverflow = false
      const itemBody = {
        title: (payload?.title || targetUrl).slice(0, 120),
        type: payload?.type || 'image',
        source_platform: payload?.source_platform || payload?.sourcePlatform || 'web',
        source_url: targetUrl,
        cover_url: payload?.cover_url || payload?.coverUrl || '',
        media_urls: payload?.media_urls || payload?.mediaUrls || (payload?.cover_url || payload?.coverUrl ? [payload.cover_url || payload.coverUrl || ''] : []),
        // 2000 rather than 500: a post's body is the thing being saved, and the
        // old cap cut most of a long one.
        content: (payload?.content || '').slice(0, 2000),
        content_shape: payload?.content_shape,
        author: payload?.author,
        stats: payload?.stats,
        posted_at: payload?.posted_at ?? null,
        quoted: payload?.quoted,
        poll: payload?.poll,
        thread_items: payload?.thread_items,
        // `undefined` drops the key and leaves the host on its own default; the
        // panel states `false` explicitly, and nothing else needs to.
        auto_analyze: payload?.auto_analyze === false ? false : undefined,
        tags: payload?.tags || ['网页采集', '灵感采集'],
      }

      for (const port of candidatePorts) {
        const targetBase = `http://127.0.0.1:${port}`
        try {
          // 1. 尝试 import-url 全量抓取
          let res = await loopbackFetch(`${targetBase}/omnimux/inspiration/local/import-url`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Saving is not analysing; the host would otherwise run its breakdown.
            body: JSON.stringify({ url: targetUrl, background: true, auto_analyze: false }),
            signal: AbortSignal.timeout(3500),
          }).catch(() => null)

          // 2. 如果 import-url 失败或异常（如反爬中断 499），采用前台已嗅探图文直存
          if (!res || (!res.ok && res.status !== 200 && res.status !== 201 && res.status !== 202)) {
            res = await loopbackFetch(`${targetBase}/omnimux/inspiration/local`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(itemBody),
              signal: AbortSignal.timeout(3000),
            }).catch(() => null)
          }

          if (res?.status === 431) headerOverflow = true

          if (res && (res.ok || res.status === 200 || res.status === 201 || res.status === 202)) {
            saved = true
            break
          }
        } catch {
          // try next port
        }
      }

      if (saved) {
        try {
          await appendMediaInspiration({
            id: `insp_${Date.now().toString(36)}`,
            src: itemBody.cover_url || targetUrl,
            type: itemBody.type,
            pageUrl: targetUrl,
            pageTitle: itemBody.title,
            alt: itemBody.content,
            previewSrc: itemBody.cover_url,
            width: 0,
            height: 0,
            naturalWidth: 0,
            naturalHeight: 0,
            capturedAt: Date.now(),
          })
        } catch {
          // ignore cache error
        }
      }

      sendResponse(saved
        ? { ok: true, target: 'inspiration', ...(captureFallback ? { fallback: captureFallback } : {}) }
        : { ok: false, code: headerOverflow ? 'local-header-overflow' : 'save-failed', ...(captureFallback ? { fallback: captureFallback } : {}) })
    })()
    return true
  }
})

// `settingsReady` intentionally has no bridge-start continuation: opening a
// side panel is the first action allowed to claim the bridge connection.
