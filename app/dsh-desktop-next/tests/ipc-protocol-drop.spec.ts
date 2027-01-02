import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent } from 'electron'
import type { NextDesktopRuntime } from '../src/desktop-runtime.ts'
import { DESKTOP_FILE_DROP_CHANNEL } from '../src/native-file-picker-contract.ts'

type ProtocolHandler = (request: Request) => Promise<Response>
type IpcOnListener = (event: IpcMainEvent, documentId: unknown, paths: unknown) => void

const mocks = vi.hoisted(() => {
  const protocolHandlers = new Map<string, ProtocolHandler>()
  const ipcListeners = new Map<string, IpcOnListener>()
  return {
    protocolHandlers,
    ipcListeners,
    forwardWebRequest: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    reset() {
      protocolHandlers.clear()
      ipcListeners.clear()
      this.forwardWebRequest.mockReset().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    },
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getPreferredSystemLanguages: () => ['en'], getLocale: () => 'en' },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn((channel: string, listener: IpcOnListener) => { mocks.ipcListeners.set(channel, listener) }),
  },
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  nativeTheme: { themeSource: 'system' },
  net: { fetch: vi.fn() },
  protocol: {
    handle: vi.fn((scheme: string, handler: ProtocolHandler) => { mocks.protocolHandlers.set(scheme, handler) }),
  },
  session: {
    defaultSession: {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
      webRequest: { onBeforeSendHeaders: vi.fn() },
    },
  },
}))

vi.mock('../src/web-document.ts', () => ({
  appRequestHeaders: vi.fn(() => ({})),
  forwardWebRequest: mocks.forwardWebRequest,
  serveWebDocument: vi.fn(async () => new Response('static', { status: 200 })),
}))

vi.mock('../src/upstream-family.ts', () => ({
  installDesktopFileDrag: undefined,
  installFileActions: undefined,
}))

vi.mock('../src/app-downloads.ts', () => ({
  installAppDownloads: vi.fn(),
}))

vi.mock('../src/electron-permissions.ts', () => ({
  installMediaPermissions: vi.fn(),
}))

import { registerDesktopProtocolAndIpc, type DesktopProtocolAndIpcDeps } from '../src/main/ipc-protocol.ts'

function setupDeps(options: {
  reporter?: (paths: readonly string[]) => Promise<void>
  documentId?: () => string
  quitting?: () => boolean
  recoveryMode?: boolean
  assertSender?: () => void
} = {}) {
  let documentId = 'doc-1'
  let quitting = false
  const auth = { url: 'http://127.0.0.1:43210/', cookie: 'dsh=1', token: 'tok', injections: [] }
  const runtime = {
    auth,
    backend: { host: {} },
    recoveryMode: options.recoveryMode ?? false,
    safeMode: false,
    selected: 'desktop',
    startup: Promise.resolve(),
    preferences: { browserAccess: false, networkExposure: 'loopback' },
    diagnostics: { append: vi.fn(), record: vi.fn() },
    selectedFilesReporter: vi.fn(() => options.reporter),
    dragResource: vi.fn(),
    injections: vi.fn(async () => []),
  } as unknown as NextDesktopRuntime

  const deps: DesktopProtocolAndIpcDeps = {
    root: '/tmp/root',
    webRoot: '/tmp/web',
    version: '2.0.48',
    program: '/tmp/app',
    runtime,
    nativeLocale: { remember: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['nativeLocale'],
    platformView: { bootstrap: vi.fn(), open: vi.fn(), setBounds: vi.fn(), close: vi.fn(), notifyLocaleChanged: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['platformView'],
    omniMuxWebView: { bootstrap: vi.fn(), requestSsoTicket: vi.fn(), saveToDesktopAssets: vi.fn(), sendToChat: vi.fn(), openExternal: vi.fn(), open: vi.fn(), setBounds: vi.fn(), setVisible: vi.fn(), reload: vi.fn(), close: vi.fn(), notifyTaskEvent: vi.fn(), notifyLocaleChanged: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['omniMuxWebView'],
    browserGuests: { acquire: vi.fn(), release: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['browserGuests'],
    permissions: { query: vi.fn(), request: vi.fn(), openSettings: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['permissions'],
    dialogs: { chooseAgain: vi.fn() } as unknown as DesktopProtocolAndIpcDeps['dialogs'],
    state: vi.fn(),
    command: vi.fn(),
    browserLinks: vi.fn(),
    getMainWindow: () => ({ isDestroyed: () => false, webContents: { id: 1 } }) as unknown as ReturnType<DesktopProtocolAndIpcDeps['getMainWindow']>,
    getShellWindow: () => undefined,
    getRendererDocumentId: options.documentId ?? (() => documentId),
    getClientReports: () => undefined,
    setClientReports: vi.fn(),
    assertSender: options.assertSender ?? vi.fn(),
    assertDesktopSender: vi.fn(),
    showWindow: vi.fn(),
    failRenderer: vi.fn(),
    notifyRendererBooted: vi.fn(),
    reportRendererStatus: vi.fn(),
    reportDesktopLaunch: vi.fn(),
    setOnboardingSurfaceActive: vi.fn(),
    takePendingSettings: vi.fn(),
    isOnboarding: () => false,
    isQuitting: options.quitting ?? (() => quitting),
    getWindowsLanguage: () => 'en',
    setWindowsLanguage: vi.fn(),
    refreshNative: vi.fn(),
  }

  registerDesktopProtocolAndIpc(deps)
  return {
    deps,
    runtime,
    setDocumentId(next: string) { documentId = next },
    setQuitting(next: boolean) { quitting = next },
    dropHandler: mocks.ipcListeners.get(DESKTOP_FILE_DROP_CHANNEL)!,
    protocolHandler: mocks.protocolHandlers.get('dsh-app')!,
  }
}

function makeDropEvent(): IpcMainEvent {
  return { returnValue: undefined } as unknown as IpcMainEvent
}

beforeEach(() => {
  mocks.reset()
})

describe('desktop drop registration write barrier', () => {
  it('waits for pending drop selection acknowledgement before forwarding POST writes', async () => {
    let resolveReport!: () => void
    const reporter = vi.fn(() => new Promise<void>(resolve => { resolveReport = resolve }))
    const { dropHandler, protocolHandler } = setupDeps({ reporter })

    const event = makeDropEvent()
    dropHandler(event, 'doc-1', ['/fixtures/product.png'])
    expect(event.returnValue).toBe(true)
    expect(reporter).toHaveBeenCalledExactlyOnceWith(['/fixtures/product.png'])

    const postPromise = protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['/fixtures/product.png'] }),
    }))
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.forwardWebRequest).not.toHaveBeenCalled()

    // Read requests bypass the write barrier.
    const getRes = await protocolHandler(new Request('dsh-app://app/omnimux/products/state', { method: 'GET' }))
    expect(getRes.status).toBe(200)
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(1)

    resolveReport()
    const postRes = await postPromise
    expect(postRes.status).toBe(200)
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(2)
  })

  it('unblocks POST when drop registration fails so Host fails closed cleanly', async () => {
    let rejectReport!: (error: Error) => void
    const reporter = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectReport = reject }))
    const { dropHandler, protocolHandler } = setupDeps({ reporter })

    const event = makeDropEvent()
    dropHandler(event, 'doc-1', ['/fixtures/product.png'])
    expect(event.returnValue).toBe(true)

    const postPromise = protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', {
      method: 'POST',
      body: '{}',
    }))
    await Promise.resolve()
    expect(mocks.forwardWebRequest).not.toHaveBeenCalled()

    rejectReport(new Error('Next Host was superseded'))
    const postRes = await postPromise
    expect(postRes.status).toBe(200)
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(1)
  })

  it('evicts stale document drops and stops waiting when request is aborted or Host disappears', async () => {
    let resolveStale!: () => void
    const reporter = vi.fn(() => new Promise<void>(resolve => { resolveStale = resolve }))
    const { dropHandler, protocolHandler, runtime, setDocumentId } = setupDeps({ reporter })

    dropHandler(makeDropEvent(), 'doc-1', ['/fixtures/stale.png'])
    setDocumentId('doc-2')
    await protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', { method: 'POST', body: '{}' }))
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(1)
    resolveStale()

    const abortController = new AbortController()
    let resolveSlow!: () => void
    vi.mocked(runtime.selectedFilesReporter).mockReturnValue(() => new Promise<void>(resolve => { resolveSlow = resolve }))
    dropHandler(makeDropEvent(), 'doc-2', ['/fixtures/slow.png'])
    const abortedPost = protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', {
      method: 'POST',
      body: '{}',
      signal: abortController.signal,
    }))
    await Promise.resolve()
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(1)
    abortController.abort()
    await abortedPost
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(2)

    runtime.auth = undefined
    const lostHostPost = protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', { method: 'POST', body: '{}' }))
    expect((await lostHostPost).status).toBe(503)
    resolveSlow()

    // Re-verify returning 503 when Host disappears while a write is waiting on drop registration.
    runtime.auth = { url: 'http://127.0.0.1:43210/', cookie: 'dsh=1', token: 'tok', injections: [] }
    let resolveSecond!: () => void
    vi.mocked(runtime.selectedFilesReporter).mockReturnValue(() => new Promise<void>(resolve => { resolveSecond = resolve }))
    dropHandler(makeDropEvent(), 'doc-2', ['/fixtures/second.png'])
    const pendingPost = protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', { method: 'POST', body: '{}' }))
    await Promise.resolve()
    runtime.auth = undefined
    resolveSecond()
    expect((await pendingPost).status).toBe(503)
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(2)
  })

  it('rejects untrusted or invalid drops with returnValue=false and leaves writes unblocked', async () => {
    const reporter = vi.fn(async () => {})
    const { dropHandler, protocolHandler, setQuitting } = setupDeps({
      reporter,
      assertSender: () => { throw new Error('untrusted sender') },
    })
    const badSenderEvent = makeDropEvent()
    dropHandler(badSenderEvent, 'doc-1', ['/fixtures/product.png'])
    expect(badSenderEvent.returnValue).toBe(false)
    expect(reporter).not.toHaveBeenCalled()

    const validSender = setupDeps({ reporter })
    const badPathEvent = makeDropEvent()
    validSender.dropHandler(badPathEvent, 'doc-1', ['relative/path.png'])
    expect(badPathEvent.returnValue).toBe(false)

    validSender.setQuitting(true)
    const quittingEvent = makeDropEvent()
    validSender.dropHandler(quittingEvent, 'doc-1', ['/fixtures/product.png'])
    expect(quittingEvent.returnValue).toBe(false)
    expect(reporter).not.toHaveBeenCalled()

    setQuitting(false)
    await protocolHandler(new Request('dsh-app://app/omnimux/products/media/stage', { method: 'POST', body: '{}' }))
    expect(mocks.forwardWebRequest).toHaveBeenCalledTimes(1)
  })
})
