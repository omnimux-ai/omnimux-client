/**
 * Native embedded WebContentsView host for the OmniMux web workbench (`/influencer?embed=desktop`).
 * Owns per-account isolated sessions, keep-alive visibility, native downloads, navigation allowlists,
 * main-process SSO ticket relay, and reverse actions back into the desktop shell.
 */
import type { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import {
  WebContentsView,
  session,
  shell,
  type BrowserWindow,
  type Session,
  type View,
  type WebContents,
  type WebFrameMain,
} from 'electron'
import { NATIVE_ACCESS_HEADER } from './desktop-contract.ts'
import {
  OMNIMUX_WEB_IPC,
  parseAllowedExternalUrl,
  parseOmniMuxWebSaveAssetPayload,
  parseOmniMuxWebSendChatPayload,
  parseOmniMuxWebSiteOrigin,
  parseOmniMuxWebTaskEvent,
  type OmniMuxWebBootstrapPayload,
  type OmniMuxWebBounds,
  type OmniMuxWebChatHandoffEvent,
  type OmniMuxWebChatResult,
  type OmniMuxWebLocale,
  type OmniMuxWebOpenOptions,
  type OmniMuxWebOpenResult,
  type OmniMuxWebSaveAssetResult,
} from './omnimux-web-ipc.ts'

export type OmniMuxWebOwner = Pick<EventEmitter, 'on' | 'removeListener'> & {
  webContents: Pick<EventEmitter, 'on' | 'removeListener'> & {
    send(channel: string, ...args: unknown[]): void
    isDestroyed?(): boolean
  }
  contentView: Pick<View, 'addChildView' | 'removeChildView'>
  isDestroyed(): boolean
}

export type OmniMuxWebSender = {
  sender: object
  senderFrame: Pick<WebFrameMain, 'url'> | null
}

export interface HostAuthCredentials {
  url: string
  cookie: string
  token: string
}

export interface DesktopOmniMuxWebViewDeps {
  preload: string
  getLocale: () => OmniMuxWebLocale
  getHostAuth: () => HostAuthCredentials | undefined
  downloadsDir: () => string
  attachInput?: (owner: BrowserWindow, contents: WebContents) => (() => void) | undefined
  warn?: (message: string) => void
  fetchImpl?: typeof fetch
  createView?: (options: Electron.WebContentsViewConstructorOptions) => WebContentsView
  getSession?: (partition: string) => Session
  openExternalUrl?: (url: string) => Promise<void>
}

interface HostAuthStatusResponse {
  base_url?: unknown
  site_base_url?: unknown
  logged_in?: unknown
  id?: unknown
  user?: { id?: unknown } | null
}

const DEFAULT_SITE_ORIGIN = 'https://omnimux.ai'
const EMBED_VIEW_BG = '#0b0c0e'

function sanitizeDownloadFilename(name: string | undefined): string {
  const cleaned = basename(String(name || '')).replace(/[\u0000-\u001f\u007f/\\]/gu, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'download'
  return cleaned
}

function asPositiveUserId(value: unknown): number | null {
  const num = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value.trim()) : NaN
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

export class DesktopOmniMuxWebView {
  private view: WebContentsView | undefined
  private owner: OmniMuxWebOwner | undefined
  private targetOrigin: string | undefined
  private partition: string | undefined
  private expectedUserId: number | null = null
  private lastBounds: OmniMuxWebBounds | undefined
  private visible = false
  private disposed = false
  private generation = 0
  private releaseViewListeners: (() => void) | undefined

  constructor(private readonly deps: DesktopOmniMuxWebViewDeps) {}

  private async callHostJson<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<{ status: number; body: T | null }> {
    const auth = this.deps.getHostAuth()
    if (!auth) throw new Error('OmniMux Host is unavailable')
    const endpoint = new URL(path, auth.url)
    const hostOrigin = new URL(auth.url).origin
    const headers: Record<string, string> = {
      accept: 'application/json',
      cookie: auth.cookie,
      [NATIVE_ACCESS_HEADER]: auth.token,
      origin: hostOrigin,
      'sec-fetch-site': 'same-origin',
    }
    let bodyText: string | undefined
    if (init.body !== undefined) {
      headers['content-type'] = 'application/json'
      bodyText = JSON.stringify(init.body)
    }
    const fetchFn = this.deps.fetchImpl ?? fetch
    const response = await fetchFn(endpoint.href, {
      method: init.method ?? 'GET',
      headers,
      ...(bodyText !== undefined ? { body: bodyText } : {}),
    })
    const text = await response.text()
    let parsed: T | null = null
    if (text) {
      try {
        parsed = JSON.parse(text) as T
      } catch {
        parsed = null
      }
    }
    return { status: response.status, body: parsed }
  }

  private async resolveAccountTarget(options?: OmniMuxWebOpenOptions): Promise<{
    targetOrigin: string
    expectedUserId: number | null
    partition: string
  }> {
    let hostOrigin: string | undefined
    let expectedUserId: number | null = null
    try {
      const status = await this.callHostJson<HostAuthStatusResponse>('/omnimux/auth/status')
      if (status.status >= 200 && status.status < 300 && status.body) {
        hostOrigin = parseOmniMuxWebSiteOrigin(status.body.base_url ?? status.body.site_base_url)
        if (status.body.logged_in === true) {
          expectedUserId = asPositiveUserId(status.body.id ?? status.body.user?.id)
        }
      }
    } catch (error) {
      this.deps.warn?.(`omnimux-web: failed to read host auth status: ${error instanceof Error ? error.message : String(error)}`)
    }
    const targetOrigin = hostOrigin
      ?? parseOmniMuxWebSiteOrigin(options?.siteBaseUrl)
      ?? DEFAULT_SITE_ORIGIN
    const partition = expectedUserId !== null
      ? `persist:omnimux-web-${createHash('sha256').update(JSON.stringify([targetOrigin, expectedUserId])).digest('hex')}`
      : `omnimux-web-guest-${createHash('sha256').update(targetOrigin).digest('hex')}-${randomUUID()}`
    return { targetOrigin, expectedUserId, partition }
  }

  private buildTargetUrl(targetOrigin: string, options?: OmniMuxWebOpenOptions): string {
    const url = new URL('/influencer', targetOrigin)
    url.searchParams.set('embed', 'desktop')
    if (typeof options?.recreate === 'string' && options.recreate.trim()) {
      url.searchParams.set('recreate', options.recreate.trim().slice(0, 128))
    }
    return url.href
  }

  private openExternalSafe(url: string): void {
    const safeUrl = parseAllowedExternalUrl(url, this.targetOrigin)
    const openFn = this.deps.openExternalUrl ?? ((target: string) => shell.openExternal(target))
    void openFn(safeUrl).catch((error) => {
      this.deps.warn?.(`omnimux-web: openExternal failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  private assertEmbeddedSender(event: OmniMuxWebSender): { view: WebContentsView; origin: string } {
    const view = this.view
    const origin = this.targetOrigin
    if (view === undefined || origin === undefined || view.webContents.isDestroyed()) {
      throw new Error('Rejected OmniMux Web IPC: view inactive')
    }
    if (event.sender !== view.webContents || event.senderFrame !== view.webContents.mainFrame) {
      throw new Error('Rejected OmniMux Web IPC: frame mismatch')
    }
    if (!event.senderFrame?.url || !URL.canParse(event.senderFrame.url) || new URL(event.senderFrame.url).origin !== origin) {
      throw new Error('Rejected OmniMux Web IPC: origin mismatch')
    }
    return { view, origin }
  }

  async open(owner: OmniMuxWebOwner, bounds: OmniMuxWebBounds, options?: OmniMuxWebOpenOptions): Promise<OmniMuxWebOpenResult> {
    if (this.disposed) return { ok: false, error: 'OmniMux Web view disposed' }
    if (owner.isDestroyed()) return { ok: false, error: 'Owner window destroyed' }

    const generation = ++this.generation
    const resolved = await this.resolveAccountTarget(options)
    if (this.disposed || owner.isDestroyed() || generation !== this.generation) {
      return { ok: false, error: 'Open superseded' }
    }

    const { targetOrigin, expectedUserId, partition } = resolved
    const canReuseLiveView = Boolean(
      this.view
      && !this.view.webContents.isDestroyed()
      && this.owner === owner
      && this.targetOrigin === targetOrigin
      && (expectedUserId === null ? this.expectedUserId === null : this.partition === partition),
    )

    if (canReuseLiveView && this.view) {
      const userChanged = this.expectedUserId !== expectedUserId
      const wantVisible = options?.visible !== false
      this.expectedUserId = expectedUserId
      this.lastBounds = bounds
      this.visible = wantVisible
      this.view.setBounds(bounds)
      this.view.setVisible(wantVisible)
      if (userChanged) {
        this.view.webContents.send(OMNIMUX_WEB_IPC.expectedUserChanged, expectedUserId)
      }
      return { ok: true, url: this.view.webContents.getURL() || this.buildTargetUrl(targetOrigin, options) }
    }

    const wantVisible = options?.visible !== false
    this.closeInternal(false)
    this.owner = owner
    this.targetOrigin = targetOrigin
    this.partition = partition
    this.expectedUserId = expectedUserId
    this.lastBounds = bounds
    this.visible = wantVisible

    const browserSession = (this.deps.getSession ?? ((part: string) => session.fromPartition(part)))(partition)
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)

    const viewFactory = this.deps.createView ?? ((opts) => new WebContentsView(opts))
    const view = viewFactory({
      webPreferences: {
        session: browserSession,
        preload: this.deps.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        additionalArguments: [`--omnimux-web-origin=${targetOrigin}`],
      },
    })
    view.setBackgroundColor?.(EMBED_VIEW_BG)
    this.view = view

    const closeOwnedView = () => {
      if (this.view === view) this.close()
    }
    const navigateOwner = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame && !isInPlace) closeOwnedView()
    }
    owner.webContents.on('did-start-navigation', navigateOwner)
    owner.webContents.on('render-process-gone', closeOwnedView)
    owner.webContents.on('destroyed', closeOwnedView)
    owner.on('closed', closeOwnedView)

    const onWindowOpen = ({ url }: { url: string }): { action: 'deny' } => {
      try {
        this.openExternalSafe(url)
      } catch {
        // Disallowed popup schemes are rejected silently.
      }
      return { action: 'deny' }
    }
    view.webContents.setWindowOpenHandler(onWindowOpen)

    const isAllowedInView = (url: string): boolean => {
      if (!URL.canParse(url)) return false
      const parsed = new URL(url)
      if (parsed.origin !== targetOrigin || parsed.username || parsed.password) return false
      return parsed.pathname === '/influencer' || parsed.pathname.startsWith('/influencer/')
    }
    const handleNavigate = (event: { preventDefault(): void }, url: string) => {
      if (isAllowedInView(url)) return
      event.preventDefault()
      try {
        this.openExternalSafe(url)
      } catch {
        // Disallowed navigation targets are blocked silently.
      }
    }
    const onWillNavigate = (event: Electron.Event, url: string) => handleNavigate(event, url)
    const onWillRedirect = (event: Electron.Event, url: string) => handleNavigate(event, url)
    const onWillAttachWebview = (event: Electron.Event) => { event.preventDefault() }
    const onPreloadError = (_event: Electron.Event, _preloadPath: string, error: Error) => {
      this.deps.warn?.(`omnimux-web: preload error: ${error?.message || 'unknown'}`)
    }
    const onRenderGone = () => closeOwnedView()

    view.webContents.on('will-navigate', onWillNavigate)
    view.webContents.on('will-redirect', onWillRedirect)
    view.webContents.on('will-attach-webview', onWillAttachWebview)
    view.webContents.on('preload-error', onPreloadError)
    view.webContents.on('render-process-gone', onRenderGone)

    const onWillDownload = (_event: Electron.Event, item: Electron.DownloadItem, contents: WebContents) => {
      if (contents !== view.webContents) return
      const filename = sanitizeDownloadFilename(item.getFilename())
      item.setSaveDialogOptions?.({ defaultPath: join(this.deps.downloadsDir(), filename) })
    }
    browserSession.on('will-download', onWillDownload)

    const releaseShortcutInput = this.deps.attachInput?.(owner as unknown as BrowserWindow, view.webContents)

    this.releaseViewListeners = () => {
      owner.webContents.removeListener('did-start-navigation', navigateOwner)
      owner.webContents.removeListener('render-process-gone', closeOwnedView)
      owner.webContents.removeListener('destroyed', closeOwnedView)
      owner.removeListener('closed', closeOwnedView)
      browserSession.removeListener('will-download', onWillDownload)
      if (!view.webContents.isDestroyed()) {
        view.webContents.removeListener('will-navigate', onWillNavigate)
        view.webContents.removeListener('will-redirect', onWillRedirect)
        view.webContents.removeListener('will-attach-webview', onWillAttachWebview)
        view.webContents.removeListener('preload-error', onPreloadError)
        view.webContents.removeListener('render-process-gone', onRenderGone)
      }
      releaseShortcutInput?.()
    }

    view.setVisible(false)
    owner.contentView.addChildView(view)
    view.setBounds(bounds)

    const targetUrl = this.buildTargetUrl(targetOrigin, options)
    try {
      await view.webContents.loadURL(targetUrl)
    } catch (error) {
      const aborted = error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED'
      if (!aborted) {
        if (this.view === view) this.close()
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    if (generation === this.generation && this.view === view && !owner.isDestroyed()) {
      view.setVisible(this.visible)
    }
    return { ok: true, url: targetUrl }
  }

  setBounds(bounds: OmniMuxWebBounds): void {
    this.lastBounds = bounds
    if (!this.view || this.view.webContents.isDestroyed()) return
    this.view.setBounds(bounds)
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    if (!this.view || this.view.webContents.isDestroyed()) return
    this.view.setVisible(visible)
  }

  async reload(owner: OmniMuxWebOwner, bounds?: OmniMuxWebBounds): Promise<OmniMuxWebOpenResult> {
    if (this.disposed) return { ok: false, error: 'OmniMux Web view disposed' }
    if (!this.view || this.view.webContents.isDestroyed()) {
      return bounds ? this.open(owner, bounds) : { ok: false, error: 'OmniMux Web view not open' }
    }
    const generation = this.generation
    const activeView = this.view
    const resolved = await this.resolveAccountTarget(
      this.targetOrigin ? { siteBaseUrl: this.targetOrigin } : undefined,
    )
    if (
      this.disposed
      || owner.isDestroyed()
      || generation !== this.generation
      || this.view !== activeView
      || !this.view
      || this.view.webContents.isDestroyed()
    ) {
      return { ok: false, error: 'Reload superseded' }
    }
    const accountSwitched = resolved.targetOrigin !== this.targetOrigin
      || (resolved.expectedUserId !== this.expectedUserId)
    if (accountSwitched) {
      const currentBounds = bounds ?? this.lastBounds ?? this.view.getBounds()
      const wasVisible = this.visible
      this.close()
      return this.open(owner, currentBounds, { siteBaseUrl: resolved.targetOrigin, visible: wasVisible })
    }
    this.view.webContents.reload()
    return { ok: true, url: this.view.webContents.getURL() }
  }

  bootstrap(event: OmniMuxWebSender): OmniMuxWebBootstrapPayload {
    const { origin } = this.assertEmbeddedSender(event)
    return {
      origin,
      locale: this.deps.getLocale(),
      expectedUserId: this.expectedUserId,
    }
  }

  async requestSsoTicket(event: OmniMuxWebSender): Promise<string | null> {
    this.assertEmbeddedSender(event)
    try {
      const res = await this.callHostJson<{ ok?: unknown; ticket?: unknown; user_id?: unknown }>(
        '/omnimux/auth/desktop-embed-ticket',
        { method: 'POST', body: {} },
      )
      if (res.status < 200 || res.status >= 300 || !res.body || typeof res.body.ticket !== 'string' || !res.body.ticket) {
        return null
      }
      const nextUserId = asPositiveUserId(res.body.user_id)
      if (nextUserId === null || nextUserId !== this.expectedUserId) {
        if (nextUserId !== null && nextUserId !== this.expectedUserId) {
          const generation = this.generation
          const currentOwner = this.owner
          const currentOrigin = this.targetOrigin
          const currentBounds = this.lastBounds ?? (this.view && !this.view.webContents.isDestroyed() ? this.view.getBounds() : undefined)
          const wasVisible = this.visible
          if (currentOwner && !currentOwner.isDestroyed() && currentBounds) {
            queueMicrotask(() => {
              if (this.disposed || this.generation !== generation || currentOwner.isDestroyed()) return
              void this.open(currentOwner, currentBounds, {
                ...(currentOrigin ? { siteBaseUrl: currentOrigin } : {}),
                visible: wasVisible,
              })
            })
          }
        }
        return null
      }
      return res.body.ticket
    } catch (error) {
      this.deps.warn?.(`omnimux-web: SSO ticket request failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  async saveToDesktopAssets(event: OmniMuxWebSender, rawPayload: unknown): Promise<OmniMuxWebSaveAssetResult> {
    const { origin } = this.assertEmbeddedSender(event)
    try {
      const payload = parseOmniMuxWebSaveAssetPayload(rawPayload, origin)
      const res = await this.callHostJson<OmniMuxWebSaveAssetResult & { error?: unknown; asset?: { id?: unknown } }>(
        '/omnimux/influencer/assets/sync-cloud',
        { method: 'POST', body: payload },
      )
      if (res.status >= 200 && res.status < 300 && res.body && res.body.ok === true) {
        const assetId = typeof res.body.assetId === 'string' && res.body.assetId
          ? res.body.assetId
          : typeof res.body.asset?.id === 'string' && res.body.asset.id
            ? res.body.asset.id
            : undefined
        return {
          ok: true,
          ...(assetId ? { assetId } : {}),
          ...(typeof res.body.alreadySaved === 'boolean' ? { alreadySaved: res.body.alreadySaved } : {}),
        }
      }
      return {
        ok: false,
        error: typeof res.body?.error === 'string' ? res.body.error : `Asset sync failed (${res.status})`,
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async sendToChat(event: OmniMuxWebSender, rawPayload: unknown): Promise<OmniMuxWebChatResult> {
    const { origin } = this.assertEmbeddedSender(event)
    const owner = this.owner
    if (!owner || owner.isDestroyed()) return { ok: false, error: 'Owner window unavailable' }
    try {
      const payload = parseOmniMuxWebSendChatPayload(rawPayload, origin)
      const res = await this.callHostJson<{
        ok?: unknown
        localPath?: unknown
        fileName?: unknown
        mimeType?: unknown
        previewUrl?: unknown
        error?: unknown
      }>('/omnimux/influencer/chat-handoff', { method: 'POST', body: payload })
      if (res.status < 200 || res.status >= 300 || !res.body || res.body.ok !== true
        || typeof res.body.localPath !== 'string' || !res.body.localPath
        || typeof res.body.fileName !== 'string' || !res.body.fileName) {
        return {
          ok: false,
          error: typeof res.body?.error === 'string' ? res.body.error : `Chat handoff failed (${res.status})`,
        }
      }
      const actionEvent: OmniMuxWebChatHandoffEvent = {
        type: 'send-to-chat',
        kind: payload.kind,
        localPath: res.body.localPath,
        fileName: res.body.fileName,
        mimeType: typeof res.body.mimeType === 'string' && res.body.mimeType
          ? res.body.mimeType
          : payload.kind === 'video' ? 'video/mp4' : 'image/png',
        ...(payload.title ? { title: payload.title } : {}),
        ...(typeof res.body.previewUrl === 'string' && res.body.previewUrl ? { previewUrl: res.body.previewUrl } : {}),
        ...(payload.taskId ? { taskId: payload.taskId } : {}),
      }
      owner.webContents.send(OMNIMUX_WEB_IPC.actionEvent, actionEvent)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  openExternal(event: OmniMuxWebSender, rawUrl: unknown): void {
    this.assertEmbeddedSender(event)
    try {
      this.openExternalSafe(typeof rawUrl === 'string' ? rawUrl : '')
    } catch (error) {
      this.deps.warn?.(`omnimux-web: rejected openExternal: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  notifyLocaleChanged(): void {
    const view = this.view
    if (!view || view.webContents.isDestroyed()) return
    view.webContents.send(OMNIMUX_WEB_IPC.localeChanged, this.deps.getLocale())
  }

  notifyTaskEvent(rawEvent: unknown): void {
    const view = this.view
    if (!view || view.webContents.isDestroyed()) return
    const event = parseOmniMuxWebTaskEvent(rawEvent)
    view.webContents.send(OMNIMUX_WEB_IPC.taskEvent, event)
  }

  private closeInternal(incrementGeneration: boolean): void {
    if (incrementGeneration) this.generation++
    this.visible = false
    const view = this.view
    const owner = this.owner
    this.view = undefined
    this.owner = undefined
    this.targetOrigin = undefined
    this.partition = undefined
    this.expectedUserId = null
    this.lastBounds = undefined
    this.releaseViewListeners?.()
    this.releaseViewListeners = undefined
    if (!view) return
    if (owner && !owner.isDestroyed()) {
      try {
        owner.contentView.removeChildView(view)
      } catch {
        // Owner may already be tearing down its contentView.
      }
    }
    if (!view.webContents.isDestroyed()) {
      view.webContents.close({ waitForBeforeUnload: false })
    }
  }

  close(): void {
    this.closeInternal(true)
  }

  dispose(): void {
    this.disposed = true
    this.close()
  }
}
