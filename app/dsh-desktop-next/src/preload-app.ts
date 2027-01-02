/** Boot, directory-picker, host-path and Platform-page contracts; no generic IPC bridge. */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from './ipc.ts'
import { PLATFORM_IPC } from './platform-ipc.ts'
import { markDocumentPlatform, syncWindowFullscreen } from './preload-platform.ts'
import { syncNativeTheme } from './preload-theme.ts'
import { syncWindowsAppearance } from './preload-windows.ts'
import { syncWindowMaterial } from './preload-material.ts'
import { syncNativeLocale } from './preload-locale.ts'
import { permissionBridge } from './preload-permissions.ts'
import { onOpenSettings } from './preload-settings.ts'
import { createDesktopKeyboardBridge } from './preload-keyboard.ts'
import { createDesktopBrowserBridge } from './preload-browser.ts'
import { OMNIMUX_WEB_IPC, type OmniMuxWebBounds, type OmniMuxWebChatHandoffEvent, type OmniMuxWebOpenOptions, type OmniMuxWebTaskEvent } from './omnimux-web-ipc.ts'
import { createDesktopFileActionsBridge, createDesktopFileDragBridge } from './upstream-family-preload.ts'
import { createNativeFilePickerBridge, DESKTOP_FILE_DROP_CHANNEL, MAX_DESKTOP_SELECTED_FILES } from './native-file-picker-contract.ts'

if (location.protocol === 'dsh-app:' && location.hostname === 'app') {
  let documentId: string | undefined
  let profile = ''
  window.addEventListener('drop', (event) => {
    if (!event.isTrusted || !documentId) return
    const files = event.dataTransfer?.files
    if (!files?.length || files.length > MAX_DESKTOP_SELECTED_FILES) return
    const paths = Array.from(files, file => webUtils.getPathForFile(file)).filter(Boolean)
    // sendSync returns as soon as main enqueues the Host IPC registration (no disk I/O),
    // ensuring any synchronous page drop handler hits the main-process write barrier.
    if (paths.length > 0) ipcRenderer.sendSync(DESKTOP_FILE_DROP_CHANNEL, documentId, paths)
  }, true)
  // localStorage reads can reflect a draft long before Chromium commits the batch.
  // Bound the interval even during continuous edits. Never copy input data into IPC.
  let flushPending = false
  window.addEventListener('input', event => {
    if (!event.isTrusted || !documentId || flushPending) return
    flushPending = true
    setTimeout(() => {
      flushPending = false
      ipcRenderer.send(IPC.flushStorage, documentId)
    }, 1500)
  }, true)
  markDocumentPlatform()
  syncWindowFullscreen()
  syncNativeTheme()
  syncNativeLocale()
  syncWindowsAppearance()
  syncWindowMaterial()
  contextBridge.exposeInMainWorld('dshOnboarding', {
    setActive: (active: boolean) => { void ipcRenderer.invoke('dsh-desktop:setup-onboarding', { action: 'active', active }).catch(() => {}) },
  })
  contextBridge.exposeInMainWorld('dshDesktopSetup', {
    read: () => ipcRenderer.invoke('dsh-desktop:setup-onboarding', { action: 'read' }),
    dismissAccount: (profile: string) => ipcRenderer.invoke('dsh-desktop:setup-onboarding', { action: 'dismiss-account', profile }),
  })
  contextBridge.exposeInMainWorld('desktopNext', {
    renderer: {
      profile: () => profile,
      report: (status: unknown) => ipcRenderer.invoke(IPC.rendererStatus, documentId, status),
      diagnostic: (report: unknown) => { ipcRenderer.send(IPC.rendererDiagnostic, documentId, report) },
    },
    permissions: permissionBridge(),
    onOpenSettings,
    onStateChanged: (listener: () => void): (() => void) => {
      const handler = () => { listener() }
      ipcRenderer.on(IPC.stateChanged, handler)
      return () => { ipcRenderer.removeListener(IPC.stateChanged, handler) }
    },
    state: () => ipcRenderer.invoke(IPC.state),
    browserLinks: () => ipcRenderer.invoke(IPC.browserLinks),
    command: (command: unknown) => ipcRenderer.invoke(IPC.command, command),
  })
  // dsh 0.1.7 implements the native Sidebar browser itself and reads its transport from this
  // carrier; without `browser` the official plugin silently falls back to the sandboxed iframe.
  const omniMuxActionListeners = new Set<(event: OmniMuxWebChatHandoffEvent) => void>()
  ipcRenderer.on(OMNIMUX_WEB_IPC.actionEvent, (_event, payload: unknown) => {
    if (typeof payload !== 'object' || payload === null || !('type' in payload) || payload.type !== 'send-to-chat') return
    const action = payload as OmniMuxWebChatHandoffEvent
    for (const listener of [...omniMuxActionListeners]) {
      try { listener(action) } catch (error) { console.error('OmniMux web embed action listener failed', error) }
    }
  })
  const omnimuxWeb = {
    open: (bounds: OmniMuxWebBounds, options?: OmniMuxWebOpenOptions) =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.open, bounds, options),
    setBounds: (bounds: OmniMuxWebBounds) =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.setBounds, bounds),
    setVisible: (visible: boolean) =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.setVisible, visible),
    reload: (bounds?: OmniMuxWebBounds) =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.reload, bounds),
    close: () =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.close),
    notifyTaskEvent: (event: OmniMuxWebTaskEvent) =>
      ipcRenderer.invoke(OMNIMUX_WEB_IPC.notifyTaskEvent, event),
    onAction: (listener: (event: OmniMuxWebChatHandoffEvent) => void): (() => void) => {
      omniMuxActionListeners.add(listener)
      return () => { omniMuxActionListeners.delete(listener) }
    },
  }
  contextBridge.exposeInMainWorld('dshDesktop', { protocolVersion: 1, browser: createDesktopBrowserBridge(), omnimuxWeb, ...createDesktopKeyboardBridge(), ...createDesktopFileActionsBridge?.(), ...createDesktopFileDragBridge?.(), filePicker: createNativeFilePickerBridge((channel, request) => ipcRenderer.invoke(channel, request)) })
  contextBridge.exposeInMainWorld('dshDesktopBoot', {
    ready: async () => {
      const boot = await ipcRenderer.invoke(IPC.boot)
      documentId = boot.documentId
      profile = boot.profile
      return boot
    },
    failed: (message: string) => ipcRenderer.invoke(IPC.failed, message, documentId),
  })
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', { pick: () => ipcRenderer.invoke(IPC.directory) })
  // The official account plugin opens its Platform pages (top-up, usage) in a native view only when
  // this bridge exists; without it the onboarding's top-up actions stay disabled.
  contextBridge.exposeInMainWorld('dshPlatform', {
    open: (page: 'usage' | 'top-up', bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.open, page, bounds),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.bounds, bounds),
    close: () => ipcRenderer.invoke(PLATFORM_IPC.close),
  })
  // The official composer cites dropped, picked, and pasted files and folders that have a
  // real path as `@path` references instead of uploading them, and refuses folders outright
  // when this bridge is absent; a File without a path (pasted bytes) answers '' and uploads.
  contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', { pathFor: (file: File) => webUtils.getPathForFile(file) })
}
