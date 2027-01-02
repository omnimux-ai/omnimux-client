/** Custom dsh-app:// protocol handler, renderer IPC endpoints, downloads/permissions, and header rewrites. */
import { join } from 'node:path'
import {
  app,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  session,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { installAppDownloads } from '../app-downloads.ts'
import type { DesktopBrowserGuests } from '../browser-guests.ts'
import { clientDiagnosticRecord, parseClientDiagnostic } from '../client-diagnostic.ts'
import { NATIVE_ACCESS_HEADER, type DesktopBrowserLinks, type DesktopSettingsPage, type DesktopState } from '../desktop-contract.ts'
import type { NextDesktopRuntime } from '../desktop-runtime.ts'
import { installMediaPermissions } from '../electron-permissions.ts'
import { APP_URL, IPC } from '../ipc.ts'
import type { installDesktopShortcuts } from '../keyboard.ts'
import { resolveDesktopLocale } from '../menu-locale.ts'
import { createNativeFilePicker } from '../native-file-picker.ts'
import { DESKTOP_FILE_DROP_CHANNEL, DESKTOP_FILE_PICKER_CHANNEL } from '../native-file-picker-contract.ts'
import { isDesktopSelection } from '../desktop-selected-files.ts'
import type { NativeLocaleStore } from '../native-locale.ts'
import type { createNativePermissions } from '../electron-permissions.ts'
import { PLATFORM_IPC } from '../platform-ipc.ts'
import { platformBounds, type DesktopPlatformView } from '../platform-view.ts'
import { OMNIMUX_WEB_IPC, parseOmniMuxWebBounds, type OmniMuxWebOpenOptions } from '../omnimux-web-ipc.ts'
import type { DesktopOmniMuxWebView } from '../omnimux-web-view.ts'
import { pickOutsideProgramDirectory, refusedProgramDirectoryOverlap } from '../program-directory.ts'
import { isDesktopRendererStatus, type DesktopRendererStatus } from '../renderer-recovery.ts'
import { installDesktopFileDrag, installFileActions } from '../upstream-family.ts'
import { appRequestHeaders, forwardWebRequest, serveWebDocument } from '../web-document.ts'
import { windowMaterial } from '../window-material.ts'
import { WINDOWS_CAPTION_FILL } from '../windows-layout.ts'
import type { MainDialogs } from './dialogs.ts'

export interface IpcClientReports {
  readonly document: string
  sn: number
}

export interface DesktopProtocolAndIpcDeps {
  root: string
  webRoot: string
  version: string
  program: string
  runtime: NextDesktopRuntime
  nativeLocale: NativeLocaleStore
  platformView: DesktopPlatformView
  omniMuxWebView: DesktopOmniMuxWebView
  browserGuests: DesktopBrowserGuests
  permissions: ReturnType<typeof createNativePermissions>
  dialogs: MainDialogs
  state: (withLogs?: boolean) => DesktopState
  command: (value: unknown, source?: 'app' | 'shell' | 'native') => Promise<boolean | void>
  browserLinks: () => DesktopBrowserLinks
  getMainWindow: () => BrowserWindow | undefined
  getShellWindow: () => BrowserWindow | undefined
  getRendererDocumentId: () => string
  getClientReports: () => IpcClientReports | undefined
  setClientReports: (value: IpcClientReports | undefined) => void
  assertSender: (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, owner: BrowserWindow | undefined, origin: string) => void
  assertDesktopSender: (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) => void
  showWindow: (window: BrowserWindow) => void
  failRenderer: (owner: BrowserWindow, error: unknown) => void
  notifyRendererBooted: () => void
  reportRendererStatus: (status: DesktopRendererStatus) => void
  reportDesktopLaunch: (window: BrowserWindow | undefined) => void
  setOnboardingSurfaceActive: (active: boolean) => void
  takePendingSettings: () => DesktopSettingsPage | undefined
  isOnboarding: () => boolean
  isQuitting: () => boolean
  getWindowsLanguage: () => string
  setWindowsLanguage: (language: string) => void
  refreshNative: () => void
}

function waitForPendingDropSelections(pending: readonly Promise<void>[], signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  const settled = Promise.all(pending)
  return new Promise<void>(resolve => {
    const onAbort = () => { resolve() }
    signal.addEventListener('abort', onAbort, { once: true })
    void settled.finally(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    })
  })
}

export function registerDesktopProtocolAndIpc(deps: DesktopProtocolAndIpcDeps): {
  disposeFileDrag: (() => Promise<void>) | undefined
} {
  const { assertSender, assertDesktopSender } = deps
  const pendingDropSelections = new Set<{ documentId: string; done: Promise<void> }>()

  protocol.handle('dsh-app', async request => {
    const url = new URL(request.url)
    if (url.hostname === 'shell') {
      const response = await serveWebDocument(request, join(deps.root, 'lib/native-ui'), false)
      response.headers.set('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-src 'none'; base-uri 'none'")
      return response
    }
    if (url.hostname !== 'app') return new Response(null, { status: 404 })
    if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
      || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) return serveWebDocument(request, deps.webRoot)
    const auth = deps.runtime.auth
    if (!deps.runtime.backend.host || !auth) return new Response(null, { status: 503 })
    if (request.method !== 'GET' && request.method !== 'HEAD' && pendingDropSelections.size > 0) {
      const activeDocumentId = deps.getRendererDocumentId()
      const relevant: Promise<void>[] = []
      for (const entry of pendingDropSelections) {
        if (entry.documentId === activeDocumentId) relevant.push(entry.done)
        else pendingDropSelections.delete(entry)
      }
      if (relevant.length > 0) {
        await waitForPendingDropSelections(relevant, request.signal)
        const currentAuth = deps.runtime.auth
        if (!deps.runtime.backend.host || !currentAuth) return new Response(null, { status: 503 })
        return forwardWebRequest(request, currentAuth.url, currentAuth.cookie, currentAuth.token)
      }
    }
    return forwardWebRequest(request, auth.url, auth.cookie, auth.token)
  })

  ipcMain.handle(IPC.boot, async event => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    const documentId = deps.getRendererDocumentId()
    await deps.runtime.startup
    if (!deps.runtime.backend.host || !deps.runtime.auth) throw new Error('Next Host is unavailable')
    const injections = await deps.runtime.injections()
    assertSender(event, deps.getMainWindow(), APP_URL)
    if (documentId !== deps.getRendererDocumentId() || deps.isQuitting() || deps.runtime.recoveryMode) throw new Error('Next document was superseded')
    deps.notifyRendererBooted()
    return { injections, streamBaseUrl: new URL(deps.runtime.auth.url).origin, documentId, profile: deps.runtime.selected }
  })

  ipcMain.handle(IPC.rendererStatus, (event, documentId: unknown, status: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    if (!isDesktopRendererStatus(status)) throw new Error('Invalid renderer status')
    if (documentId !== deps.getRendererDocumentId() || !documentId) return
    deps.reportRendererStatus(status)
    deps.reportDesktopLaunch(deps.getMainWindow())
  })

  ipcMain.on(IPC.flushStorage, (event, documentId: unknown) => {
    try { assertSender(event, deps.getMainWindow(), APP_URL) } catch { return }
    if (!documentId || documentId !== deps.getRendererDocumentId()) return
    event.sender.session.flushStorageData()
  })

  // Sent without an answer, so a rejected sender or report is dropped here rather than thrown.
  ipcMain.on(IPC.rendererDiagnostic, (event, documentId: unknown, value: unknown) => {
    try { assertSender(event, deps.getMainWindow(), APP_URL) } catch { return }
    const rendererDocumentId = deps.getRendererDocumentId()
    if (!documentId || documentId !== rendererDocumentId) return
    const report = parseClientDiagnostic(value)
    if (report === undefined) return
    if (report.kind === 'ready') {
      // A client plugin reloaded in place announces itself again; what this document recorded stays recorded.
      if (deps.getClientReports()?.document !== rendererDocumentId) {
        deps.setClientReports({ document: rendererDocumentId, sn: -1 })
      }
      return
    }
    if (report.kind === 'log') {
      const clientReports = deps.getClientReports()
      // The reloaded plugin replays the logger's buffer; this document's messages are recorded once.
      if (clientReports?.document !== rendererDocumentId || report.sn <= clientReports.sn) return
      clientReports.sn = report.sn
    }
    const record = clientDiagnosticRecord(report)
    if (record !== undefined) deps.runtime.diagnostics.record(record)
  })

  ipcMain.handle(IPC.failed, (event, message: unknown, documentId: unknown) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    if (typeof message !== 'string') throw new Error('Invalid boot error')
    if (documentId !== undefined && documentId !== deps.getRendererDocumentId()) return
    deps.failRenderer(mainWindow!, new Error(message.slice(0, 4096)))
  })

  ipcMain.handle(IPC.state, event => {
    assertDesktopSender(event)
    return deps.state(event.sender !== deps.getMainWindow()?.webContents)
  })

  ipcMain.handle('dsh-desktop:setup-onboarding', async (event, request: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Invalid setup request')
    const value = request as { action?: unknown; profile?: unknown; selection?: unknown; active?: unknown }
    if (value.action === 'active') {
      if (typeof value.active !== 'boolean') throw new Error('Invalid onboarding state')
      deps.setOnboardingSurfaceActive(value.active)
      return
    }
    if (value.action === 'read') {
      if (deps.runtime.safeMode || deps.runtime.recoveryMode) return null
      const features = deps.runtime.profiles.features(deps.runtime.selected)
      return {
        required: deps.isOnboarding(),
        edition: 'next',
        profile: deps.runtime.selected,
        accountPending: !deps.isOnboarding() && deps.runtime.profiles.accountSetupPending(deps.runtime.selected),
        computerUse: deps.runtime.profiles.computerUseEnabled(deps.runtime.selected),
        ...(features.officialMarket ? { officialMarket: true } : {}),
        input: {
          appVersion: deps.version,
          profileName: deps.runtime.selected,
          platform: process.platform,
          mode: 'compatibility',
          macosMaterial: 'off',
          windowsMaterial: 'off',
          openBrowser: deps.runtime.preferences.browserAccess,
          networkExposure: deps.runtime.preferences.browserAccess ? deps.runtime.preferences.networkExposure : 'loopback',
          market: features.market ? 'community-market' : features.dshMarket ? 'dsh-market' : features.officialMarket ? 'official-market' : 'disabled',
          aaEnabled: features.remoteControl,
          notifications: {
            enabled: true,
            notifyOnTurnCompletion: true,
            notifyOnTurnFailure: true,
            notifyOnJobCompletion: false,
            notifyOnJobFailure: false,
            notifyOnScheduleCompletion: true,
            notifyOnScheduleFailure: true,
          },
        },
      }
    }
    if (value.action === 'dismiss-account') {
      if (deps.isOnboarding() || value.profile !== deps.runtime.selected || deps.runtime.safeMode || deps.runtime.recoveryMode) {
        throw new Error('Account setup is unavailable')
      }
      deps.runtime.profiles.dismissAccountSetup(deps.runtime.selected)
      return
    }
    throw new Error('Setup is unavailable')
  })

  ipcMain.handle(IPC.settingsTake, event => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    return deps.takePendingSettings()
  })

  ipcMain.handle(IPC.browserLinks, event => {
    assertDesktopSender(event)
    return deps.browserLinks()
  })

  ipcMain.handle(IPC.browserAcquire, (event, workspace: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    if (deps.isQuitting()) throw new Error('Desktop browser is unavailable')
    return deps.browserGuests.acquire(event.sender, workspace)
  })

  ipcMain.handle(IPC.browserRelease, (event, lease: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    return deps.browserGuests.release(event.sender, lease)
  })

  // The Platform page's own preload asks for its credentials synchronously; bootstrap answers only that view's main frame.
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = deps.platformView.bootstrap(event) } catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return deps.platformView.open(mainWindow!, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    deps.platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    deps.platformView.close()
  })

  // Embedded OmniMux web workbench view: bidirectional IPC between the embedded frame preload,
  // main window renderer, and the Desktop main process.
  ipcMain.on(OMNIMUX_WEB_IPC.bootstrap, (event) => {
    try { event.returnValue = deps.omniMuxWebView.bootstrap(event) } catch { event.returnValue = null }
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.requestSsoTicket, (event) => deps.omniMuxWebView.requestSsoTicket(event))
  ipcMain.handle(OMNIMUX_WEB_IPC.saveToAssets, (event, payload: unknown) =>
    deps.omniMuxWebView.saveToDesktopAssets(event, payload))
  ipcMain.handle(OMNIMUX_WEB_IPC.sendToChat, (event, payload: unknown) =>
    deps.omniMuxWebView.sendToChat(event, payload))
  ipcMain.on(OMNIMUX_WEB_IPC.openExternal, (event, url: unknown) => {
    try { deps.omniMuxWebView.openExternal(event, url) } catch { /* rejected untrusted frame */ }
  })

  ipcMain.handle(OMNIMUX_WEB_IPC.open, (event, bounds: unknown, options?: unknown) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    if (deps.isQuitting() || !mainWindow) return { ok: false, error: 'Main window unavailable' }
    const parsedBounds = parseOmniMuxWebBounds(bounds)
    const parsedOptions: OmniMuxWebOpenOptions | undefined = typeof options === 'object' && options !== null && !Array.isArray(options)
      ? {
          ...(typeof (options as Record<string, unknown>).siteBaseUrl === 'string'
            ? { siteBaseUrl: (options as Record<string, unknown>).siteBaseUrl as string } : {}),
          ...(typeof (options as Record<string, unknown>).recreate === 'string'
            ? { recreate: (options as Record<string, unknown>).recreate as string } : {}),
          ...(typeof (options as Record<string, unknown>).visible === 'boolean'
            ? { visible: (options as Record<string, unknown>).visible as boolean } : {}),
        }
      : undefined
    return deps.omniMuxWebView.open(mainWindow, parsedBounds, parsedOptions)
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.setBounds, (event, bounds: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    deps.omniMuxWebView.setBounds(parseOmniMuxWebBounds(bounds))
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.setVisible, (event, visible: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    if (typeof visible !== 'boolean') throw new Error('Invalid visibility flag')
    deps.omniMuxWebView.setVisible(visible)
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.reload, (event, bounds?: unknown) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    if (!mainWindow) return { ok: false, error: 'Main window unavailable' }
    return deps.omniMuxWebView.reload(mainWindow, bounds === undefined ? undefined : parseOmniMuxWebBounds(bounds))
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.close, (event) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    deps.omniMuxWebView.close()
  })
  ipcMain.handle(OMNIMUX_WEB_IPC.notifyTaskEvent, (event, taskEvent: unknown) => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    deps.omniMuxWebView.notifyTaskEvent(taskEvent)
  })

  ipcMain.handle(IPC.permissionQuery, (event, permission: unknown) => {
    assertDesktopSender(event)
    return deps.permissions.query(permission)
  })
  const permissionGesture = async (event: IpcMainInvokeEvent): Promise<void> => {
    assertDesktopSender(event)
    if (!event.sender.isFocused() || !await event.sender.executeJavaScript('navigator.userActivation.isActive')) {
      throw new Error('Desktop permission requests require a focused window and user gesture')
    }
    assertDesktopSender(event)
  }
  ipcMain.handle(IPC.permissionRequest, async (event, permission: unknown) => {
    await permissionGesture(event)
    return deps.permissions.request(permission)
  })
  ipcMain.handle(IPC.permissionSettings, async (event, permission: unknown) => {
    await permissionGesture(event)
    await deps.permissions.openSettings(permission)
  })

  installMediaPermissions(session.defaultSession, {
    window: deps.getMainWindow,
    language: deps.getWindowsLanguage,
    warn: error => deps.runtime.diagnostics.append(String(error), 'warn'),
  })
  installAppDownloads(session.defaultSession, {
    window: deps.getMainWindow,
    language: deps.getWindowsLanguage,
    downloads: () => app.getPath('downloads'),
    warn: error => deps.runtime.diagnostics.append(String(error), 'warn'),
    // The same gate as renderer fetches; the marker is supplied here because the download bypassed webRequest.
    forward: async url => {
      const auth = deps.runtime.auth
      if (!deps.runtime.backend.host || !auth) return new Response(null, { status: 503 })
      return forwardWebRequest(new Request(url, { headers: { [NATIVE_ACCESS_HEADER]: auth.token } }), auth.url, auth.cookie, auth.token)
    },
  })

  installFileActions?.({ app, ipcMain, net, session }, (event) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    return mainWindow!
  }, () => deps.runtime.auth?.url)

  const disposeFileDrag = installDesktopFileDrag?.({ app, ipcMain }, (event) => {
    const mainWindow = deps.getMainWindow()
    assertSender(event, mainWindow, APP_URL)
    return mainWindow!
  }, (address, signal) => deps.runtime.dragResource(address, signal))

  ipcMain.handle(IPC.material, event => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    return windowMaterial(deps.runtime.preferences)
  })
  ipcMain.handle(IPC.command, (event, value: unknown) => {
    assertDesktopSender(event)
    return deps.command(value, event.sender === deps.getShellWindow()?.webContents ? 'shell' : 'app')
  })

  let picking: Promise<string | null> | undefined
  ipcMain.handle(IPC.directory, event => {
    const window = deps.getMainWindow()
    assertSender(event, window, APP_URL)
    deps.showWindow(window!)
    picking ??= pickOutsideProgramDirectory(
      () => dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] })
        .then(result => result.canceled ? undefined : result.filePaths[0]),
      choice => refusedProgramDirectoryOverlap('workspace', choice, deps.program),
      overlap => deps.dialogs.chooseAgain('workspace', overlap, window!),
    ).then(path => path ?? null).finally(() => { picking = undefined })
    return picking
  })

  const openNativeFilePicker = createNativeFilePicker((owner, options) => dialog.showOpenDialog(owner, options))
  ipcMain.handle(DESKTOP_FILE_PICKER_CHANNEL, async (event, request: unknown) => {
    const owner = deps.getMainWindow()
    if (!owner || !event.senderFrame || deps.isQuitting() || deps.runtime.recoveryMode) {
      return { ok: false, error: 'picker-unavailable' }
    }
    try {
      assertSender(event, owner, APP_URL)
    } catch {
      return { ok: false, error: 'picker-unavailable' }
    }
    const reportSelectedFiles = deps.runtime.selectedFilesReporter()
    const documentId = deps.getRendererDocumentId()
    const result = await openNativeFilePicker(owner, event.sender, request)
    if (deps.getMainWindow() !== owner || deps.getRendererDocumentId() !== documentId || deps.isQuitting() || deps.runtime.recoveryMode) {
      return { ok: false, error: 'picker-unavailable' }
    }
    if (result.ok && isDesktopSelection(result.paths)) {
      try {
        await reportSelectedFiles?.(result.paths)
        assertSender(event, owner, APP_URL)
        if (deps.getMainWindow() !== owner || deps.getRendererDocumentId() !== documentId || deps.isQuitting() || deps.runtime.recoveryMode) {
          return { ok: false, error: 'picker-unavailable' }
        }
      } catch {
        return { ok: false, error: 'picker-unavailable' }
      }
    }
    return result
  })
  ipcMain.on(DESKTOP_FILE_DROP_CHANNEL, (event, documentId: unknown, paths: unknown) => {
    let registered = false
    try {
      if (!documentId || documentId !== deps.getRendererDocumentId() || deps.isQuitting() || deps.runtime.recoveryMode) return
      try { assertSender(event, deps.getMainWindow(), APP_URL) } catch { return }
      if (!isDesktopSelection(paths)) return
      const report = deps.runtime.selectedFilesReporter()?.(paths)
      if (!report) return
      const entry = {
        documentId,
        done: report.catch(() => {
          // The eventual import request fails closed when a superseded Host cannot receive the selection.
        }),
      }
      pendingDropSelections.add(entry)
      void entry.done.finally(() => { pendingDropSelections.delete(entry) })
      registered = true
    } finally {
      event.returnValue = registered
    }
  })

  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const auth = deps.runtime.auth
    const mainWindow = deps.getMainWindow()
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : undefined
    const requestHeaders = appRequestHeaders(details, owner, auth?.token)
    const target = new URL(details.url)
    if (target.protocol !== 'ws:' || target.hostname !== '127.0.0.1'
      || !auth || details.webContentsId !== owner?.id) return callback({ requestHeaders })
    const host = new URL(auth.url)
    if (target.host !== host.host) return callback({ requestHeaders })
    const headers = Object.fromEntries(Object.entries(requestHeaders).map(([key, value]) => [key.toLowerCase(), value]))
    if (headers.origin !== 'dsh-app://app') return callback({ cancel: true })
    callback({
      requestHeaders: {
        ...headers,
        origin: host.origin,
        cookie: auth.cookie,
        [NATIVE_ACCESS_HEADER]: auth.token,
        'sec-fetch-site': 'same-origin',
      },
    })
  })

  ipcMain.on(IPC.nativeThemeSet, (event, source: unknown) => {
    try { assertSender(event, deps.getMainWindow(), APP_URL) } catch { return }
    if (source === 'light' || source === 'dark' || source === 'system') nativeTheme.themeSource = source
  })

  ipcMain.on(IPC.locale, (event, language: unknown) => {
    try { assertSender(event, deps.getMainWindow(), APP_URL) } catch { return }
    if (typeof language !== 'string' || !/^[a-zA-Z]+(?:-[a-zA-Z0-9]+)*$/u.test(language)) return
    if (!deps.runtime.safeMode) {
      try { deps.nativeLocale.remember(deps.runtime.selected, language) } catch (error) { deps.runtime.diagnostics.append(String(error), 'warn') }
    }
    if (language === deps.getWindowsLanguage()) return
    deps.setWindowsLanguage(language)
    deps.platformView.notifyLocaleChanged()
    deps.omniMuxWebView.notifyLocaleChanged()
    deps.refreshNative()
  })

  ipcMain.handle(IPC.localeRead, event => {
    assertSender(event, deps.getMainWindow(), APP_URL)
    return { languages: [...app.getPreferredSystemLanguages(), app.getLocale()], preference: null }
  })

  return { disposeFileDrag }
}

export interface WindowsMenuIpcDeps {
  getMainWindow: () => BrowserWindow | undefined
  assertSender: (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, owner: BrowserWindow | undefined, origin: string) => void
  getWindowsLanguage: () => string
  getNativeItems: () => MenuItemConstructorOptions[]
  getDesktopShortcuts: () => ReturnType<typeof installDesktopShortcuts> | undefined
}

export function registerWindowsMenuIpc(deps: WindowsMenuIpcDeps): void {
  ipcMain.handle(IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
    const window = deps.getMainWindow()
    deps.assertSender(event, window, APP_URL)
    if ((name !== 'application' && name !== 'edit') || typeof x !== 'number' || typeof y !== 'number'
      || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 100_000 || y > 100_000) {
      throw new Error('Invalid native menu request')
    }
    const messages = resolveDesktopLocale(deps.getWindowsLanguage()).messages
    const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
      label,
      accelerator,
      click: () => {
        window!.webContents.focus()
        deps.getDesktopShortcuts()!.sendEditingKey(keyCode, modifiers)
      },
    })
    const items: MenuItemConstructorOptions[] = name === 'application' ? deps.getNativeItems() : [
      editItem(messages.undo, 'Z', ['control'], 'Ctrl+Z'),
      editItem(messages.redo, 'Y', ['control'], 'Ctrl+Y'),
      { type: 'separator' },
      editItem(messages.cut, 'X', ['control'], 'Ctrl+X'),
      editItem(messages.copy, 'C', ['control'], 'Ctrl+C'),
      editItem(messages.paste, 'V', ['control'], 'Ctrl+V'),
      editItem(messages.delete, 'Delete', []),
      { type: 'separator' },
      editItem(messages.selectAll, 'A', ['control'], 'Ctrl+A'),
    ]
    const zoom = window!.webContents.getZoomFactor()
    return new Promise<void>(resolvePopup => {
      Menu.buildFromTemplate(items).popup({ window: window!, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolvePopup })
    })
  })

  ipcMain.on(IPC.windowsAppearance, (event, _language: unknown, _sidebarFill: unknown, symbolColor: unknown) => {
    const mainWindow = deps.getMainWindow()
    try { deps.assertSender(event, mainWindow, APP_URL) } catch { return }
    const validColor = (value: unknown): value is string => typeof value === 'string' && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
    if (validColor(symbolColor)) mainWindow!.setTitleBarOverlay({ color: WINDOWS_CAPTION_FILL, symbolColor })
  })
}
