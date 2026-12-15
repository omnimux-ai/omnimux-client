// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { ApprovalCoordinator } from '../src/background/approval-coordinator.ts'
import type { DevToolsController } from '../src/background/devtools-controller.ts'
import { PanelPresence } from '../src/background/panel-presence.ts'
import { registerPanelPortListener, responseMessages } from '../src/background/panel-port.ts'
import { InteractionResponseRouter } from '../src/background/responses.ts'
import { createSelectionWatchController } from '../src/background/selection-watch.ts'
import { TabAffinityController } from '../src/background/tab-affinity.ts'
import {
  TAB_AFFINITY_STORAGE_KEY,
  TabAffinityRebindError,
  abortable,
  affinityFailure,
  summarizeTab,
  validSessionId,
} from '../src/background/tab-affinity-runtime.ts'
import { createToolExecutionController } from '../src/background/tool-execution.ts'
import { TransientEventCache } from '../src/background/transient-events.ts'

describe('background selection-watch module', () => {
  it('delivers media only to same-window panels and respects settingsLoaded', () => {
    const port1Messages: unknown[] = []
    const port2Messages: unknown[] = []
    const port1 = { postMessage: (msg: unknown) => port1Messages.push(msg) } as unknown as chrome.runtime.Port
    const port2 = { postMessage: (msg: unknown) => port2Messages.push(msg) } as unknown as chrome.runtime.Port
    const panelPorts = new Set([port1, port2])
    const panelPresence = new PanelPresence()
    panelPresence.register(port1, 10)
    panelPresence.register(port2, 20)

    let loaded = false
    const watch = createSelectionWatchController({
      panelPorts,
      panelPresence,
      isSettingsLoaded: () => loaded,
      isUnrestrictedAccessEnabled: () => false,
      getSharePageContent: () => 'auto',
    })

    expect(watch.selectionWatchEnabled(10)).toBe(false)
    loaded = true
    expect(watch.selectionWatchEnabled(10)).toBe(true)
    expect(watch.selectionWatchEnabled(99)).toBe(false)

    const delivered = watch.deliverMediaToPanels(10, {
      id: 'm1',
      src: 'https://example.com/a.png',
      type: 'image',
      pageUrl: 'https://example.com',
      pageTitle: 'Example',
    } as never)
    expect(delivered).toBe(true)
    expect(port1Messages).toEqual([{
      type: 'media.attach',
      media: expect.objectContaining({ id: 'm1' }),
    }])
    expect(port2Messages).toEqual([])
  })
})

describe('background tab-affinity-runtime helpers', () => {
  it('validates sessions, summarizes tabs, and rejects aborted waits immediately', async () => {
    expect(TAB_AFFINITY_STORAGE_KEY).toBe('dshTabAffinity')
    expect(validSessionId('  ')).toBeUndefined()
    expect(validSessionId('sess-1')).toBe('sess-1')
    expect(summarizeTab({ windowId: 1 } as chrome.tabs.Tab)).toBeNull()
    expect(summarizeTab({ id: 5, windowId: 2, title: 'Docs', url: 'https://example.com' } as chrome.tabs.Tab))
      .toEqual({ tabId: 5, windowId: 2, title: 'Docs', url: 'https://example.com' })

    expect(affinityFailure('handoff').error?.code).toBe('action-failed')
    expect(affinityFailure('lost').error?.code).toBe('content-unavailable')
    expect(affinityFailure('missing').error?.code).toBe('no-active-tab')

    const controller = new AbortController()
    controller.abort(new TabAffinityRebindError('timeout', 'timed out'))
    await expect(abortable(Promise.resolve('ok'), controller.signal)).rejects.toThrow('timed out')
  })
})

describe('background tool-execution module', () => {
  it('never bypasses browser_upload approval and enforces DevTools trust lifecycle', async () => {
    const requestedActions: string[] = []
    const approvals = new ApprovalCoordinator({
      deliver: () => true,
      notify: () => {},
      clearNotification: () => {},
      resolved: () => {},
    })
    const originalRequest = approvals.request.bind(approvals)
    approvals.request = vi.fn(async (prompt, signal, windowId, sessionId) => {
      requestedActions.push(prompt.action)
      if (prompt.action === 'browser_upload') return { status: 'decision' as const, decision: 'deny' as const }
      if (prompt.action === 'browser_devtools_elements') return { status: 'decision' as const, decision: 'trust-session' as const }
      return originalRequest(prompt, signal, windowId, sessionId)
    })

    let devtoolsEnabled = false
    const exec = createToolExecutionController({
      getSettings: () => ({ devtoolsEnabled, sharePageContent: 'auto', trustedActionOrigins: ['https://example.com'] }),
      settingsReady: Promise.resolve(),
      getCaps: () => null,
      getBridge: () => null,
      isUnrestrictedAccessEnabled: () => true,
      persistSettings: async () => {},
      affinityReady: Promise.resolve(),
      tabAffinity: new TabAffinityController(),
      approvals,
      devtoolsController: {} as DevToolsController,
      inputRuntime: { supported: false, run: async () => undefined as never },
      resolveToolTab: async () => ({ ok: false, error: { code: 'no-active-tab', message: 'none' } }),
      resolveOpenTabWindow: async () => ({ windowId: 1 }),
      bindOpenedTab: () => false,
      followModelSelectedTab: async () => {},
      checkpointSessionPage: async () => {},
    })

    const uploadResult = await exec.authorizeToolCall(
      { action: 'browser_upload', kind: 'action', canTrust: false, origins: ['https://example.com'], summary: 'upload' } as never,
      new AbortController().signal,
      1,
      's1',
      true,
    )
    expect(uploadResult).toBe('denied')
    expect(requestedActions).toEqual(['browser_upload'])

    const devtoolsDenied = await exec.authorizeToolCall(
      { action: 'browser_devtools_elements', kind: 'read', canTrust: true, origins: [], summary: 'dom' } as never,
      new AbortController().signal,
      1,
    )
    expect(devtoolsDenied).toBe('denied')

    devtoolsEnabled = true
    expect(await exec.authorizeToolCall(
      { action: 'browser_devtools_elements', kind: 'read', canTrust: true, origins: [], summary: 'dom' } as never,
      new AbortController().signal,
      1,
    )).toBe('approved')
    expect(await exec.authorizeToolCall(
      { action: 'browser_devtools_elements', kind: 'read', canTrust: true, origins: [], summary: 'dom' } as never,
      new AbortController().signal,
      1,
    )).toBe('approved')
    expect(requestedActions).toEqual(['browser_upload', 'browser_devtools_elements'])

    exec.revokeDevToolsTrust()
    await exec.authorizeToolCall(
      { action: 'browser_devtools_elements', kind: 'read', canTrust: true, origins: [], summary: 'dom' } as never,
      new AbortController().signal,
      1,
    )
    expect(requestedActions).toEqual(['browser_upload', 'browser_devtools_elements', 'browser_devtools_elements'])
  })
})

describe('background panel-port module', () => {
  it('routes panel lifecycle, ignores non-panel ports, and clears session trust on last disconnect', async () => {
    expect(responseMessages().disconnected.length).toBeGreaterThan(0)

    const connectListeners: Array<(port: chrome.runtime.Port) => void> = []
    vi.stubGlobal('chrome', {
      runtime: {
        onConnect: { addListener: (fn: (port: chrome.runtime.Port) => void) => { connectListeners.push(fn) } },
      },
    })

    try {
      const panelPorts = new Set<chrome.runtime.Port>()
      const clearSessionTrust = vi.fn()
      const armBridgeKeepalive = vi.fn()
      const notifyPending = vi.fn()
      const approvals = {
        respond: vi.fn(),
        replay: vi.fn(),
        notifyPending,
      } as unknown as ApprovalCoordinator

      registerPanelPortListener({
        panelPorts,
        panelPresence: new PanelPresence(),
        panelActiveSessions: new WeakMap(),
        settingsReady: Promise.resolve(),
        affinityReady: Promise.resolve(),
        getSettings: () => ({ bridgeUrl: '', token: '', devtoolsEnabled: false }),
        getBridge: () => null,
        panelStatus: () => ({ type: 'status', state: 'stopped', caps: null }),
        tabAffinity: new TabAffinityController(),
        devtoolsController: { state: () => ({ supported: false, attached: false }) } as unknown as DevToolsController,
        approvals,
        interactionResponses: new InteractionResponseRouter(),
        transientEvents: new TransientEventCache(),
        notifications: { deliverPendingTaskLocate: () => {} },
        buildClientBridgeCaps: () => ({ textOnly: true, snapshotMaxChars: 1000, maxInteractiveItems: 10 }),
        armBridgeKeepalive,
        startBridge: async () => {},
        resetEvictedBridge: () => {},
        persistSettings: async () => {},
        persistTabAffinity: () => {},
        broadcastStatus: () => {},
        broadcastTabAffinity: () => {},
        syncSelectionWatch: () => {},
        syncActiveTab: async () => undefined,
        prepareSessionPrompt: async () => {},
        gatewayRpc: async () => ({}),
        currentSelection: () => null,
        clearSelectionMatching: () => {},
        clearWindowSelectionOnDisconnect: () => {},
        postResumeHint: async () => {},
        refreshPanelResumeHints: () => {},
        bindNewSessionForActiveTab: () => {},
        resolveTabAffinityResponse: async () => {},
        trackSessionSnapshotRefresh: () => {},
        rebindTabAffinityToActive: async () => {},
        checkpointSessionPage: async () => {},
        revokeDevToolsTrust: () => {},
        clearSessionTrust,
      })

      const listener = connectListeners[0]!
      listener({ name: 'other-port' } as chrome.runtime.Port)
      expect(panelPorts.size).toBe(0)

      const msgListeners: Array<(m: unknown) => void> = []
      const discListeners: Array<() => void> = []
      const posted: unknown[] = []
      const port = {
        name: 'dsh-panel',
        postMessage: (m: unknown) => { posted.push(m) },
        onMessage: { addListener: (fn: (m: unknown) => void) => { msgListeners.push(fn) } },
        onDisconnect: { addListener: (fn: () => void) => { discListeners.push(fn) } },
      } as unknown as chrome.runtime.Port

      listener(port)
      expect(panelPorts.size).toBe(1)
      expect(posted[0]).toEqual({ type: 'status', state: 'stopped', caps: null })

      msgListeners[0]!({ type: 'approval.response', id: 'app-1', decision: 'allow-once' })
      expect((approvals as unknown as { respond: ReturnType<typeof vi.fn> }).respond).toHaveBeenCalledWith('app-1', 'allow-once')

      discListeners[0]!()
      expect(panelPorts.size).toBe(0)
      expect(clearSessionTrust).toHaveBeenCalledTimes(1)
      expect(notifyPending).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
