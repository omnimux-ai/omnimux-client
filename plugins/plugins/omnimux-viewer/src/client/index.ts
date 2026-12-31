/**
 * Browser half of the viewer plugin.
 *
 * Registers one card into the tool-view slot for two keys: the plugin's own
 * `display_file`, and the shipped `read_image` — which upstream renders as a
 * plain text row, so an image the model already pulled into context is invisible
 * to the human sitting in front of it. `read_image` has no card registered
 * upstream, so taking that key is additive rather than a takeover.
 *
 * The card's only Host dependency is the durable attachment channel, reached
 * through `ctx.sessions`. Everything else (video, audio, PDF, HTML) arrives over
 * the Host's signed asset route as an ordinary same-origin URL.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only throughout: these pull the Context merges that give `ctx` its
// services and declare the slot this plugin registers into. Cross-plugin
// collaboration goes through those services — a value import here would fail the
// client bundle-purity contract and, at runtime, require a specifier the
// loader's module table cannot answer.
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
// rc.3 moved the client Session object layer out of the deleted client-runtime
// package; this import pulls its `ctx.sessions` Context augmentation.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { createElement, useEffect, useState, type ComponentType } from 'react'
import { mountLazyMediaViewerTab } from '../media-viewer/mount.js'
import { mountLazyFullscreenPreviewHost } from '../media-viewer/fullscreen-host.js'
import { registerSidebarDocumentExtensions, type SidebarStageComponents } from '../sidebar/register.ts'
import { installSidebarViewerStyles } from '../sidebar/styles.ts'
import type { ViewerCardInjected } from './ViewerCard.tsx'
import { en, zh, type ViewerKey } from './locales.ts'
import { TOOLVIEW_REGISTRATIONS } from './registration.ts'
import { installViewerStyles } from './styles.ts'

export type { CardState } from './card-model.ts'
export { cardModel, argumentPathOf, contentImageOf } from './card-model.ts'
export type { ViewerCardInjected } from './ViewerCard.tsx'
export type { ViewerKey } from './locales.ts'

type StageModule = SidebarStageComponents & {
  ViewerCard?: ComponentType<any>
  MediaViewerTab?: ComponentType<any>
  FullscreenImagePreview?: ComponentType<any>
}

declare const __dshLoadChunk: ((spec: string) => Promise<StageModule>) | undefined

let cachedStagePromise: Promise<StageModule> | null = null
let cachedStageModule: StageModule | null = null
function loadStageChunk(): Promise<StageModule> {
  if (cachedStageModule) return Promise.resolve(cachedStageModule)
  if (!cachedStagePromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) return Promise.reject(new Error('omnimux-viewer: lazy chunk loader unavailable'))
    cachedStagePromise = Promise.resolve()
      .then(() => loader('./client.stage.js'))
      .then((mod) => { cachedStageModule = mod; return mod })
      .catch((err) => { cachedStagePromise = null; throw err })
  }
  return cachedStagePromise
}

function LazyViewerCard(props: any) {
  const [state, setState] = useState<{ mod: StageModule | null, error: unknown }>(() => ({ mod: cachedStageModule, error: null }))
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (state.mod) return undefined
    let cancelled = false
    loadStageChunk()
      .then((mod) => { if (!cancelled) setState({ mod, error: null }) })
      .catch((error) => { if (!cancelled) setState({ mod: null, error }) })
    return () => { cancelled = true }
  }, [state.mod, attempt])
  const Comp = state.mod?.ViewerCard
  if (!Comp) return null
  return createElement(Comp, props)
}

/** Namespace owning this card's copy. */
export const VIEWER_NS = 'tool.viewer'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The viewer card's copy. */
    'tool.viewer': ViewerKey
  }
}

/**
 * Durable attachments resolved to browser URLs, once each.
 *
 * Object URLs are process-global and are not reclaimed by unmounting the `<img>`
 * that used them, so somebody has to own their lifetime. Caching per
 * session+attachment means scrolling a long conversation re-renders cards
 * without re-fetching bytes, and one revoke pass at plugin disposal releases
 * everything. The bound is the number of DISTINCT attachments displayed in one
 * page lifetime — a session that views hundreds of images holds hundreds of blob
 * URLs until reload, which is the same bound the shipped conversation gallery
 * accepts per session.
 */
class AttachmentUrls {
  private readonly pending = new Map<string, Promise<string>>()
  private readonly created = new Set<string>()
  private disposed = false

  /** @param ctx - client context used to reach the sessions service. */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Resolve one attachment to a URL this page can load.
   * @param sessionId - the session authorizing the read.
   * @param attachmentId - the opaque durable id.
   * @returns a URL valid until this plugin unloads.
   */
  resolve(sessionId: SessionId, attachmentId: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('dsh-viewer: the plugin was unloaded'))
    const key = `${sessionId}:${attachmentId}`
    const cached = this.pending.get(key)
    if (cached !== undefined) return cached

    const session = this.ctx.sessions.binding(sessionId)?.session
    if (session === undefined) return Promise.reject(new Error(`dsh-viewer: unknown session "${sessionId}"`))

    const request = session.readAttachment(attachmentId as never)
      .then((result) => {
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
        if (this.disposed) throw new Error('dsh-viewer: the plugin unloaded before the image arrived')
        const { data, attachment } = result.value
        if (typeof URL.createObjectURL !== 'function') {
          return `data:${attachment.mediaType};base64,${base64Of(data)}`
        }
        // Copying through `Uint8Array.from` detaches the blob from whatever
        // buffer the transport handed over, which may be a pooled one.
        const bytes = Uint8Array.from(data)
        const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: attachment.mediaType }))
        this.created.add(url)
        return url
      })
      .catch((error: unknown) => {
        // A failed load must not poison the cache: the card's retry re-enters
        // this method and has to start a fresh request.
        this.pending.delete(key)
        throw error
      })
    this.pending.set(key, request)
    return request
  }

  /** Revoke every URL this cache minted. */
  dispose(): void {
    this.disposed = true
    this.pending.clear()
    for (const url of this.created) URL.revokeObjectURL(url)
    this.created.clear()
  }
}

/** Base64 of raw bytes, for the environments with no object-URL support. */
function base64Of(data: Uint8Array): string {
  let binary = ''
  // Chunked so a multi-megabyte image cannot blow the argument limit of
  // `String.fromCharCode`.
  const chunk = 0x8000
  for (let offset = 0; offset < data.length; offset += chunk) {
    binary += String.fromCharCode(...data.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

/**
 * Required services. `sessions` is required rather than optional because the
 * attachment channel is the card's fallback byte source; `locale` and `slots`
 * are the registration surface.
 */
export const inject = ['slots', 'locale', 'sessions']

export const name = 'omnimux-viewer'

/**
 * Client plugin body: own the URL cache and register the card under both keys.
 * @param ctx - client cordis context.
 */
function makeLazyStageComponent(key: keyof SidebarStageComponents): ComponentType<any> {
  return function LazySidebarComponent(props: any) {
    const [mod, setMod] = useState<StageModule | null>(() => cachedStageModule)
    const [loadErr, setLoadErr] = useState<string | null>(null)
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
      if (mod) return undefined
      let cancelled = false
      setLoadErr(null)
      loadStageChunk()
        .then((loaded) => { if (!cancelled) setMod(loaded) })
        .catch((err: unknown) => {
          console.error('[omnimux-viewer/sidebar] failed to load stage chunk:', err)
          if (!cancelled) setLoadErr(err instanceof Error ? err.message : 'Failed to load preview component')
        })
      return () => { cancelled = true }
    }, [mod, attempt])
    if (loadErr) {
      return createElement(
        'div',
        { className: 'omxsv-root', 'data-omxsv-state': 'error' },
        createElement('div', { className: 'omxsv-bannerErr' }, loadErr),
        createElement(
          'button',
          { type: 'button', className: 'omxsv-pill', onClick: () => setAttempt(a => a + 1) },
          props?.t ? props.t('state.retry') : 'Retry',
        ),
      )
    }
    const Comp = mod?.[key]
    if (!Comp) return null
    return createElement(Comp, props)
  }
}

export function apply(ctx: ClientContext): void {
  mountLazyMediaViewerTab(ctx as unknown as Parameters<typeof mountLazyMediaViewerTab>[0], loadStageChunk, () => cachedStageModule)
  mountLazyFullscreenPreviewHost(ctx as unknown as Parameters<typeof mountLazyFullscreenPreviewHost>[0], loadStageChunk)

  installViewerStyles(ctx)
  installSidebarViewerStyles(ctx)

  const urls = new AttachmentUrls(ctx)
  ctx.effect(() => () => { urls.dispose() }, 'omnimux-viewer: attachment URLs')
  ctx.effect(() => ctx.locale.register(VIEWER_NS, { zh, en }), 'omnimux-viewer: card dictionaries')

  // One factory, one card, one entry per rendered key. The slot is
  // session-scoped, so the framework hands the factory the resolved session id
  // and the loader closes over it — the component never learns which session it
  // belongs to. Ranks live in registration.ts.
  // rc.3's slot contract hands the inject factory the raw session id string,
  // while the session service takes the branded `SessionId`. The brand is
  // erased at runtime, so this is a type-level admission of the framework's own
  // value — not a conversion. Calling the brand constructor would need a value
  // import in the client half, which the bundle-purity contract forbids.
  const injected = (sessionId: string): ViewerCardInjected => ({
    loadAttachment: attachmentId => urls.resolve(sessionId as SessionId, attachmentId),
  })

  for (const { key, priority } of TOOLVIEW_REGISTRATIONS) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview',
      key,
      locale: VIEWER_NS,
      ...(priority === undefined ? {} : { priority }),
      inject: injected,
    }, LazyViewerCard))
  }

  // Register right-sidebar extensions optionally so headless/legacy harnesses without
  // `documentPreviews` continue activating `omnimux-viewer` cleanly.
  ctx.inject(['documentPreviews', 'slots'] as never, (docCtx: unknown) => {
    const typed = docCtx as Parameters<typeof registerSidebarDocumentExtensions>[0]
    typed.effect?.(() => registerSidebarDocumentExtensions(typed, {
      namespace: VIEWER_NS,
      loadStage: loadStageChunk,
      getCachedStage: () => cachedStageModule,
      makeLazy: makeLazyStageComponent,
    }), 'omnimux-viewer: sidebar document previews')
  })
}
