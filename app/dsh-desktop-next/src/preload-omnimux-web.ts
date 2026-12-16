/**
 * Sandboxed preload of the embedded OmniMux Influencer page (`WebContentsView`).
 * Exposes `window.omnimuxDesktopEmbed` strictly to the matching main frame origin.
 */
import { contextBridge, ipcRenderer } from 'electron'
import {
  OMNIMUX_WEB_IPC,
  type OmniMuxWebLocale,
  type OmniMuxWebSaveAssetPayload,
  type OmniMuxWebSendChatPayload,
  type OmniMuxWebTaskEvent,
} from './omnimux-web-ipc.ts'

const originArgument = '--omnimux-web-origin='
const allowedOrigin = process.argv.find(argument => argument.startsWith(originArgument))?.slice(originArgument.length)

if (process.isMainFrame && allowedOrigin && location.origin === allowedOrigin) {
  let locale: OmniMuxWebLocale = 'en'
  let expectedUserId: number | null = null
  let initialized = false
  const localeListeners = new Set<(next: OmniMuxWebLocale) => void>()
  const taskListeners = new Set<(event: OmniMuxWebTaskEvent) => void>()

  ipcRenderer.on(OMNIMUX_WEB_IPC.localeChanged, (_event, value: unknown) => {
    if (value !== 'zh' && value !== 'en') return
    locale = value
    for (const listener of localeListeners) {
      try {
        listener(value)
      } catch (error) {
        console.error('OmniMux web embed locale listener failed', error)
      }
    }
  })

  ipcRenderer.on(OMNIMUX_WEB_IPC.expectedUserChanged, (_event, value: unknown) => {
    expectedUserId = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
  })

  ipcRenderer.on(OMNIMUX_WEB_IPC.taskEvent, (_event, value: unknown) => {
    if (typeof value !== 'object' || value === null) return
    const candidate = value as Record<string, unknown>
    if (candidate.type !== 'task-created' && candidate.type !== 'task-updated') return
    const event: OmniMuxWebTaskEvent = {
      type: candidate.type,
      ...(typeof candidate.taskId === 'string' ? { taskId: candidate.taskId } : {}),
      ...(typeof candidate.action === 'string' ? { action: candidate.action } : {}),
    }
    for (const listener of taskListeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('OmniMux web embed task listener failed', error)
      }
    }
  })

  try {
    const value: unknown = ipcRenderer.sendSync(OMNIMUX_WEB_IPC.bootstrap)
    if (
      typeof value === 'object' && value !== null
      && 'origin' in value && value.origin === location.origin
      && 'locale' in value && (value.locale === 'zh' || value.locale === 'en')
    ) {
      locale = value.locale
      if ('expectedUserId' in value && typeof value.expectedUserId === 'number'
        && Number.isSafeInteger(value.expectedUserId) && value.expectedUserId > 0) {
        expectedUserId = value.expectedUserId
      } else {
        expectedUserId = null
      }
      initialized = true
    }
  } catch {
    // Initialization failure leaves `initialized = false` so untrusted frames get no bridge.
  }

  if (initialized) {
    contextBridge.exposeInMainWorld('omnimuxDesktopEmbed', {
      protocolVersion: 1 as const,
      surface: 'influencer' as const,
      getExpectedUserId: (): number | null => expectedUserId,
      getLocale: (): OmniMuxWebLocale => locale,
      onLocaleChange: (cb: (next: OmniMuxWebLocale) => void): (() => void) => {
        localeListeners.add(cb)
        return () => { localeListeners.delete(cb) }
      },
      requestSsoTicket: (): Promise<string | null> =>
        ipcRenderer.invoke(OMNIMUX_WEB_IPC.requestSsoTicket) as Promise<string | null>,
      onTaskEvent: (cb: (event: OmniMuxWebTaskEvent) => void): (() => void) => {
        taskListeners.add(cb)
        return () => { taskListeners.delete(cb) }
      },
      saveToDesktopAssets: (payload: OmniMuxWebSaveAssetPayload) =>
        ipcRenderer.invoke(OMNIMUX_WEB_IPC.saveToAssets, payload),
      sendToChat: (payload: OmniMuxWebSendChatPayload) =>
        ipcRenderer.invoke(OMNIMUX_WEB_IPC.sendToChat, payload),
      openExternal: (url: string): void => {
        ipcRenderer.send(OMNIMUX_WEB_IPC.openExternal, url)
      },
    })
  }
}
