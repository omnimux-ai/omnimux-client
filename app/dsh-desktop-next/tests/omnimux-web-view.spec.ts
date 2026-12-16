import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  WebContentsView: class {},
  session: { fromPartition: vi.fn() },
  shell: { openExternal: vi.fn(async () => {}) },
}))

import {
  OMNIMUX_WEB_IPC,
  parseAllowedExternalUrl,
  parseOmniMuxWebBounds,
  parseOmniMuxWebSaveAssetPayload,
  parseOmniMuxWebSendChatPayload,
  parseOmniMuxWebTaskEvent,
} from '../src/omnimux-web-ipc.ts'
import { DesktopOmniMuxWebView } from '../src/omnimux-web-view.ts'

function createFakeOwner() {
  const webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  })
  const children: unknown[] = []
  const owner = Object.assign(new EventEmitter(), {
    webContents,
    contentView: {
      addChildView: (child: unknown) => { children.push(child) },
      removeChildView: (child: unknown) => {
        const idx = children.indexOf(child)
        if (idx >= 0) children.splice(idx, 1)
      },
    },
    isDestroyed: () => false,
    children,
  })
  return owner
}

function createFakeView() {
  const mainFrame = { url: 'https://omnimux.ai/influencer?embed=desktop' }
  let currentUrl = mainFrame.url
  let bounds = { x: 0, y: 0, width: 0, height: 0 }
  let visible = false
  let destroyed = false
  let windowOpenHandler: ((details: { url: string }) => { action: 'deny' }) | undefined
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame,
    isDestroyed: () => destroyed,
    getURL: () => currentUrl,
    setWindowOpenHandler: (fn: typeof windowOpenHandler) => { windowOpenHandler = fn },
    loadURL: vi.fn(async (url: string) => {
      currentUrl = url
      mainFrame.url = url
    }),
    reload: vi.fn(),
    send: vi.fn(),
    close: vi.fn(() => {
      destroyed = true
      webContents.emit('destroyed')
    }),
  })
  const view = {
    webContents,
    setBackgroundColor: vi.fn(),
    setBounds: vi.fn((next: typeof bounds) => { bounds = next }),
    getBounds: () => bounds,
    setVisible: vi.fn((next: boolean) => { visible = next }),
    isVisible: () => visible,
    triggerWindowOpen: (url: string) => windowOpenHandler?.({ url }),
  }
  return view
}

function createFakeSession() {
  const s = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
  })
  return s
}

describe('omnimux-web-ipc validators', () => {
  it('validates bounds, URLs, task events, and reverse payloads strictly', () => {
    expect(parseOmniMuxWebBounds({ x: 10.4, y: 40, width: 800, height: 600 })).toEqual({
      x: 10, y: 40, width: 800, height: 600,
    })
    expect(() => parseOmniMuxWebBounds({ x: -1, y: 0, width: 100, height: 100 })).toThrow()
    expect(() => parseAllowedExternalUrl('javascript:alert(1)', 'https://omnimux.ai')).toThrow()
    expect(() => parseAllowedExternalUrl('https://user:pass@omnimux.ai/x', 'https://omnimux.ai')).toThrow()
    expect(parseAllowedExternalUrl('https://omnimux.ai/wallet', 'https://omnimux.ai')).toBe('https://omnimux.ai/wallet')

    expect(parseOmniMuxWebTaskEvent({ type: 'task-created', taskId: 't_1' })).toEqual({
      type: 'task-created', taskId: 't_1',
    })
    expect(() => parseOmniMuxWebTaskEvent({ type: 'other' })).toThrow()

    expect(parseOmniMuxWebSaveAssetPayload({
      taskId: 't_1',
      kind: 'sheet',
      imageUrl: '/api/v1/files/download/123',
      name: 'Alice',
    }, 'https://omnimux.ai')).toEqual({
      taskId: 't_1',
      kind: 'sheet',
      imageUrl: 'https://omnimux.ai/api/v1/files/download/123',
      name: 'Alice',
    })
    expect(() => parseOmniMuxWebSendChatPayload({ kind: 'audio', url: 'https://cdn.example/a.mp3' })).toThrow()
  })
})

describe('DesktopOmniMuxWebView', () => {
  let hostUserId: number | null
  let hostTicketStatus: number
  let hostTicketValue: string | null
  let externalOpened: string[]
  let createdViews: Array<{ view: ReturnType<typeof createFakeView>; partition: string; args: string[] }>
  let sessions: Map<string, ReturnType<typeof createFakeSession>>
  let locale: 'zh' | 'en'
  let attachedInputs: number
  let releasedInputs: number

  let authStatusGate: Promise<void> | null = null

  beforeEach(() => {
    hostUserId = 101
    hostTicketStatus = 200
    hostTicketValue = 'ticket-secret-xyz'
    authStatusGate = null
    externalOpened = []
    createdViews = []
    sessions = new Map()
    locale = 'zh'
    attachedInputs = 0
    releasedInputs = 0
  })

  function buildManager() {
    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString())
      if (url.pathname === '/omnimux/auth/status') {
        if (authStatusGate) {
          await authStatusGate
        }
        return new Response(JSON.stringify({
          base_url: 'https://omnimux.ai',
          logged_in: hostUserId !== null,
          ...(hostUserId !== null ? { id: hostUserId } : {}),
        }), { status: 200 })
      }
      if (url.pathname === '/omnimux/auth/desktop-embed-ticket') {
        if (hostTicketStatus !== 200) {
          return new Response(JSON.stringify({ ok: false }), { status: hostTicketStatus })
        }
        return new Response(JSON.stringify({
          ok: true,
          ticket: hostTicketValue,
          user_id: hostUserId,
        }), { status: 200 })
      }
      if (url.pathname === '/omnimux/influencer/assets/sync-cloud') {
        const body = JSON.parse(String(init?.body || '{}'))
        return new Response(JSON.stringify({ ok: true, asset: { id: `asset_${body.taskId}` }, alreadySaved: false }), { status: 200 })
      }
      if (url.pathname === '/omnimux/influencer/chat-handoff') {
        const body = JSON.parse(String(init?.body || '{}'))
        return new Response(JSON.stringify({
          ok: true,
          localPath: '/tmp/dsh-home/omnimux/influencer/cache/item.png',
          fileName: 'item.png',
          mimeType: 'image/png',
          previewUrl: '/omnimux/influencer/cache/item.png',
          taskId: body.taskId,
        }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })

    return new DesktopOmniMuxWebView({
      preload: '/app/lib/preload-omnimux-web.cjs',
      getLocale: () => locale,
      getHostAuth: () => ({ url: 'http://127.0.0.1:41234', cookie: 'session=abc', token: 'native-secret' }),
      downloadsDir: () => '/tmp/downloads',
      attachInput: () => {
        attachedInputs++
        return () => { releasedInputs++ }
      },
      fetchImpl,
      getSession: (part) => {
        let existing = sessions.get(part)
        if (!existing) {
          existing = createFakeSession()
          sessions.set(part, existing)
        }
        return existing as never
      },
      createView: (opts) => {
        const view = createFakeView()
        const sessionObj = opts.webPreferences?.session as unknown
        const partition = [...sessions.entries()].find(([, val]) => val === sessionObj)?.[0] ?? ''
        createdViews.push({
          view,
          partition,
          args: (opts.webPreferences?.additionalArguments as string[]) ?? [],
        })
        return view as never
      },
      openExternalUrl: async (url) => { externalOpened.push(url) },
    })
  }

  it('reuses keep-alive view for same account and switches partition when user changes', async () => {
    const mgr = buildManager()
    const owner = createFakeOwner()

    const r1 = await mgr.open(owner as never, { x: 200, y: 40, width: 900, height: 700 })
    expect(r1).toEqual({ ok: true, url: 'https://omnimux.ai/influencer?embed=desktop' })
    expect(createdViews).toHaveLength(1)
    expect(attachedInputs).toBe(1)
    const firstPartition = createdViews[0]!.partition
    expect(firstPartition.startsWith('persist:omnimux-web-')).toBe(true)
    expect(createdViews[0]!.args).toContain('--omnimux-web-origin=https://omnimux.ai')

    mgr.setVisible(false)
    expect(createdViews[0]!.view.isVisible()).toBe(false)

    // Same user reopen reuses existing view without creating a second WebContentsView
    await mgr.open(owner as never, { x: 220, y: 40, width: 920, height: 700 })
    expect(createdViews).toHaveLength(1)
    expect(createdViews[0]!.view.isVisible()).toBe(true)

    // Switching desktop account creates a brand new partition and closes the prior view
    hostUserId = 202
    await mgr.open(owner as never, { x: 220, y: 40, width: 920, height: 700 })
    expect(createdViews).toHaveLength(2)
    expect(createdViews[1]!.partition).not.toBe(firstPartition)
    expect(releasedInputs).toBe(1)

    mgr.dispose()
    expect(releasedInputs).toBe(2)
  })

  it('rebuilds isolated WebContentsView and returns null instead of leaking ticket across account partitions on requestSsoTicket', async () => {
    hostUserId = null
    const mgr = buildManager()
    const owner = createFakeOwner()

    await mgr.open(owner as never, { x: 100, y: 50, width: 880, height: 660 })
    expect(createdViews).toHaveLength(1)
    const guestView = createdViews[0]!.view
    const guestPartition = createdViews[0]!.partition
    expect(guestPartition.startsWith('omnimux-web-guest-')).toBe(true)

    // User signs in on host while guest view was open; requestSsoTicket must refuse issuing
    // into the guest partition and asynchronously recreate the view in the user's isolated partition.
    hostUserId = 303
    const ticket = await mgr.requestSsoTicket({
      sender: guestView.webContents,
      senderFrame: guestView.webContents.mainFrame,
    })
    expect(ticket).toBeNull()
    await vi.waitFor(() => {
      expect(createdViews).toHaveLength(2)
    })
    const authedView = createdViews[1]!.view
    expect(createdViews[1]!.partition.startsWith('persist:omnimux-web-')).toBe(true)
    expect(authedView.webContents.loadURL).toHaveBeenCalledWith('https://omnimux.ai/influencer?embed=desktop')

    // Now the freshly partitioned view receives its ticket cleanly.
    const authedTicket = await mgr.requestSsoTicket({
      sender: authedView.webContents,
      senderFrame: authedView.webContents.mainFrame,
    })
    expect(authedTicket).toBe('ticket-secret-xyz')

    // Closing immediately after a cross-partition requestSsoTicket cancels the queued microtask rebuild.
    hostUserId = 404
    const cancelledTicketPromise = mgr.requestSsoTicket({
      sender: authedView.webContents,
      senderFrame: authedView.webContents.mainFrame,
    })
    mgr.close()
    expect(await cancelledTicketPromise).toBeNull()
    await Promise.resolve()
    expect(createdViews).toHaveLength(2)

    mgr.dispose()
  })

  it('reload() preserves lastBounds and hidden visibility when host user changes while view is hidden', async () => {
    const mgr = buildManager()
    const owner = createFakeOwner()

    await mgr.open(owner as never, { x: 180, y: 60, width: 840, height: 620 })
    mgr.setBounds({ x: 240, y: 80, width: 900, height: 640 })
    mgr.setVisible(false)
    expect(createdViews).toHaveLength(1)

    hostUserId = 202
    const reloadRes = await mgr.reload(owner as never)
    expect(reloadRes).toEqual({ ok: true, url: 'https://omnimux.ai/influencer?embed=desktop' })
    expect(createdViews).toHaveLength(2)
    expect(createdViews[1]!.partition).not.toBe(createdViews[0]!.partition)
    expect(createdViews[1]!.view.getBounds()).toEqual({ x: 240, y: 80, width: 900, height: 640 })
    expect(createdViews[1]!.view.isVisible()).toBe(false)

    mgr.dispose()
  })

  it('enforces navigation allowlist, sender validation, SSO ticket graceful fallback, and reverse actions', async () => {
    const mgr = buildManager()
    const owner = createFakeOwner()
    await mgr.open(owner as never, { x: 0, y: 0, width: 800, height: 600 })
    const view = createdViews[0]!.view

    // Allow /influencer* navigation inside view
    const allowEvt = { preventDefault: vi.fn() }
    view.webContents.emit('will-navigate', allowEvt, 'https://omnimux.ai/influencer?recreate=123')
    expect(allowEvt.preventDefault).not.toHaveBeenCalled()

    // Redirect /wallet or external https URLs out via openExternal
    const walletEvt = { preventDefault: vi.fn() }
    view.webContents.emit('will-navigate', walletEvt, 'https://omnimux.ai/wallet')
    expect(walletEvt.preventDefault).toHaveBeenCalledOnce()
    expect(externalOpened).toEqual(['https://omnimux.ai/wallet'])

    view.triggerWindowOpen('https://stripe.com/pay/cs_test')
    expect(externalOpened).toContain('https://stripe.com/pay/cs_test')

    // Reject spoofed sender
    expect(() => mgr.bootstrap({ sender: {}, senderFrame: view.webContents.mainFrame })).toThrow(/frame mismatch/)
    expect(() => mgr.bootstrap({
      sender: view.webContents,
      senderFrame: { url: 'https://omnimux.ai/influencer' },
    })).toThrow(/frame mismatch/)
    const prevUrl = view.webContents.mainFrame.url
    view.webContents.mainFrame.url = 'https://evil.example/influencer'
    expect(() => mgr.bootstrap({
      sender: view.webContents,
      senderFrame: view.webContents.mainFrame,
    })).toThrow(/origin mismatch/)
    view.webContents.mainFrame.url = prevUrl

    // Trusted bootstrap, SSO ticket & 404 fallback
    const boot = mgr.bootstrap({ sender: view.webContents, senderFrame: view.webContents.mainFrame })
    expect(boot).toEqual({ origin: 'https://omnimux.ai', locale: 'zh', expectedUserId: 101 })

    expect(await mgr.requestSsoTicket({ sender: view.webContents, senderFrame: view.webContents.mainFrame })).toBe('ticket-secret-xyz')
    hostTicketStatus = 404
    expect(await mgr.requestSsoTicket({ sender: view.webContents, senderFrame: view.webContents.mainFrame })).toBeNull()

    // Save to Desktop Assets & Send to Chat
    const assetRes = await mgr.saveToDesktopAssets(
      { sender: view.webContents, senderFrame: view.webContents.mainFrame },
      { taskId: 'task_99', kind: 'sheet', imageUrl: 'https://cdn.example/sheet.png', name: 'Hero' },
    )
    expect(assetRes).toEqual({ ok: true, assetId: 'asset_task_99', alreadySaved: false })

    const chatRes = await mgr.sendToChat(
      { sender: view.webContents, senderFrame: view.webContents.mainFrame },
      { kind: 'image', url: 'https://cdn.example/sheet.png', taskId: 'task_99', title: 'Hero' },
    )
    expect(chatRes).toEqual({ ok: true })
    expect(owner.webContents.send).toHaveBeenCalledWith(OMNIMUX_WEB_IPC.actionEvent, {
      type: 'send-to-chat',
      kind: 'image',
      localPath: '/tmp/dsh-home/omnimux/influencer/cache/item.png',
      fileName: 'item.png',
      mimeType: 'image/png',
      title: 'Hero',
      previewUrl: '/omnimux/influencer/cache/item.png',
      taskId: 'task_99',
    })

    // Locale and task event forwarding
    locale = 'en'
    mgr.notifyLocaleChanged()
    expect(view.webContents.send).toHaveBeenCalledWith(OMNIMUX_WEB_IPC.localeChanged, 'en')
    mgr.notifyTaskEvent({ type: 'task-created', taskId: 'task_100' })
    expect(view.webContents.send).toHaveBeenCalledWith(OMNIMUX_WEB_IPC.taskEvent, {
      type: 'task-created', taskId: 'task_100',
    })

    mgr.dispose()
  })

  it('reload() aborts cleanly without throwing when close() occurs while auth/status is in flight', async () => {
    const mgr = buildManager()
    const owner = createFakeOwner()

    await mgr.open(owner as never, { x: 180, y: 60, width: 840, height: 620 })
    let releaseStatus!: () => void
    authStatusGate = new Promise<void>((resolve) => {
      releaseStatus = resolve
    })

    const reloadPromise = mgr.reload(owner as never)
    mgr.close()
    releaseStatus()

    await expect(reloadPromise).resolves.toEqual({ ok: false, error: 'Reload superseded' })
    mgr.dispose()
  })
})
