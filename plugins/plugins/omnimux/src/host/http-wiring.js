import path from 'node:path'
import { registerHubEventStream } from '../events/stream.js'
import { mountWebSocketHmr } from '../hmr/host.js'
import { createScopedDirectMediaResolver, registerDirectMediaAssetRoutes, registerDirectMediaRoutes } from '../media/direct-http.js'
import { executeOmnimuxImage } from '../media/image.js'
import { executeOmnimuxVideo } from '../media/video.js'
import { registerSessionFailureRoutes } from '../session/failure-http.js'
import { registerSessionModelRoutes } from '../session/http.js'
import { registerSessionRewindRoutes } from '../session/rewind-http.js'
import { readScenarioSettings } from '../settings/runtime-mode.js'
import { registerCreativeBriefRoutes } from '../tools/creative-brief-http.js'
import { registerWorkbenchHttpRoutes } from '../workbench/http-routes.js'
import { registerInteractiveConfirmRoutes } from '../tools/interactive-confirm-http.js'
import { registerAssetTrashRoutes } from '../trash/http-routes.js'
import { registerBotRoutes } from './bot-http.js'
import { mountHubHttp } from './http.js'
import { hubHomeDir } from './paths.js'

export const BOT_EVENT_TYPES = Object.freeze({
  'room-event': { type: 'omnimux:bots-room-event', alwaysIncludePayload: true },
  approval: { type: 'omnimux:bots-approval', alwaysIncludePayload: true },
  'memory-changed': { type: 'omnimux:bots-memory-changed', alwaysIncludePayload: false },
  'local-agents-changed': { type: 'omnimux:bots-local-agents-changed', alwaysIncludePayload: false },
})

/**
 * Translate a Bots runtime notification into the canonical Hub SSE event envelope.
 * @param {{ type?: string, payload?: unknown } | null | undefined} event
 */
export function mapBotEventToHubEvent(event) {
  const eventType = typeof event?.type === 'string' ? event.type : ''
  const spec = Object.hasOwn(BOT_EVENT_TYPES, eventType) ? BOT_EVENT_TYPES[eventType] : undefined
  if (spec) {
    return spec.alwaysIncludePayload || event?.payload !== undefined
      ? { type: spec.type, payload: event?.payload }
      : { type: spec.type }
  }
  return event?.payload !== undefined
    ? { type: 'omnimux:bots-changed', payload: event.payload }
    : { type: 'omnimux:bots-changed' }
}

/**
 * Wire Cordis-injected HTTP routes, WebSocket HMR, SSE streams, and optional `sessionQuery`
 * reference (cleared on service teardown), or mount directly on legacy single-context hosts.
 * @param {object} ctx
 * @param {{
 *   hub: any,
 *   store: any,
 *   hubEvents: any,
 *   mailbox: any,
 *   httpDeps: Record<string, any>,
 *   ffmpegResolver: any,
 *   sessionModelPreference: any,
 *   sessionFailureTracker?: any,
 *   readReferenceStorageConfig: () => unknown,
 * }} deps
 */
export function mountHostInjectedRoutes(ctx, deps) {
  const {
    hub,
    store,
    hubEvents,
    mailbox,
    creativeBrief,
    interactiveConfirm,
    assetTrash,
    httpDeps,
    ffmpegResolver,
    mediaResolver,
    sessionModelPreference,
    sessionFailureTracker,
    sessionRewind,
    readReferenceStorageConfig,
  } = deps

  if (typeof ctx.inject !== 'function') {
    mountHubHttp(ctx, httpDeps)
    return
  }

  ctx.inject(['clientModules', 'webServer', 'loader', 'connection'], (hmrCtx) =>
    mountWebSocketHmr(hmrCtx, hubEvents))

  ctx.inject(['webServer'], (httpCtx) => {
    mountHubHttp(httpCtx, httpDeps)
    const server = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!server || typeof server.register !== 'function') return

    httpCtx.effect(() => registerWorkbenchHttpRoutes(server, {
      mailbox,
      hubEvents,
      getConnection: () => ctx.get?.('connection'),
      async verifySession(id) {
        const query = httpDeps.sessionQuery ?? ctx.get?.('sessionQuery')
        let observation
        try {
          observation = await query?.observeSession?.(id, { projectionMode: 'none' })
          return Boolean(observation?.header)
        } catch {
          return false
        } finally {
          observation?.[Symbol.dispose]?.()
        }
      },
    }), 'omnimux: workbench HTTP')

    httpCtx.effect(() => registerSessionModelRoutes(server, {
      preference: sessionModelPreference,
      getConnection: () => ctx.get?.('connection'),
    }), 'omnimux: session model HTTP')

    if (creativeBrief) {
      httpCtx.effect(() => registerCreativeBriefRoutes(server, {
        creativeBrief,
        getConnection: () => ctx.get?.('connection'),
      }), 'omnimux: creative brief HTTP')
    }
    if (interactiveConfirm) {
      httpCtx.effect(() => registerInteractiveConfirmRoutes(server, {
        interactiveConfirm,
        getConnection: () => ctx.get?.('connection'),
      }), 'omnimux: interactive confirm HTTP')
    }
    if (assetTrash) {
      httpCtx.effect(() => registerAssetTrashRoutes(server, {
        assetTrash,
        getConnection: () => ctx.get?.('connection'),
      }), 'omnimux: asset trash HTTP')
    }

    if (sessionFailureTracker) {
      httpCtx.effect(() => registerSessionFailureRoutes(server, {
        tracker: sessionFailureTracker,
        getConnection: () => ctx.get?.('connection'),
      }), 'omnimux: session failure HTTP')
    }
    if (sessionRewind) {
      httpCtx.effect(() => registerSessionRewindRoutes(server, {
        service: sessionRewind,
        getConnection: () => ctx.get?.('connection'),
      }), 'omnimux: session rewind HTTP')
    }

    const readRuntimeSettings = () => Object.assign(
      {},
      readScenarioSettings(ctx.get?.('settings')),
      { referenceStorage: readReferenceStorageConfig() },
    )
    const directMediaResolver = createScopedDirectMediaResolver(
      () => mediaResolver ?? ctx.get?.('mediaResolver'),
    )
    httpCtx.effect(() => registerDirectMediaRoutes(server, {
      executeImage: (req) => executeOmnimuxImage({
        ...req,
        media: hub.media,
        store,
        mediaResolver: directMediaResolver,
        credentials: httpDeps.getCredentials?.() ?? ctx.get?.('credentials'),
        resolveOfficialApiKey: httpDeps.resolveOfficialApiKey,
        runtimeSettings: readRuntimeSettings(),
      }),
      executeVideo: (req) => executeOmnimuxVideo({
        ...req,
        media: hub.media,
        store,
        mediaResolver: directMediaResolver,
        credentials: httpDeps.getCredentials?.() ?? ctx.get?.('credentials'),
        resolveOfficialApiKey: httpDeps.resolveOfficialApiKey,
        ffmpegResolver,
        runtimeSettings: readRuntimeSettings(),
      }),
      getRuntimeSettings: readRuntimeSettings,
      outputDir: path.join(hubHomeDir(), 'omnimux', 'generations'),
      media: hub.media,
      getConnection: () => ctx.get?.('connection'),
      gate: hub.gate,
    }), 'omnimux: direct media generate HTTP')
    httpCtx.effect(() => registerDirectMediaAssetRoutes(server, {
      outputDir: path.join(hubHomeDir(), 'omnimux', 'generations'),
      getConnection: () => ctx.get?.('connection'),
    }), 'omnimux: direct media asset HTTP')
  })

  ctx.inject(['webServer', 'omnimuxBots'], (botCtx) => {
    botCtx.effect(() => registerBotRoutes(botCtx.webServer, botCtx.omnimuxBots, () => {
      console.warn('[omnimux] Bot request failed at the Host')
    }, () => ({
      sessionQuery: ctx.get?.('sessionQuery'),
      sessionSearch: ctx.get?.('sessionSearch'),
      workspaceRegistry: ctx.get?.('workspaceRegistry'),
    })), 'omnimux: Bot HTTP')
    botCtx.effect(() => botCtx.omnimuxBots.subscribe((event) => {
      hubEvents.emit(mapBotEventToHubEvent(event))
    }), 'omnimux: Bot invalidation')
    // A connected client may have requested its snapshot while Bot
    // recovery was still running and neither HTTP route existed.
    hubEvents.emit({ type: 'omnimux:bots-changed' })
  })

  ctx.inject(['webServer', 'connection'], (streamCtx) => {
    streamCtx.effect(() => registerHubEventStream(streamCtx.webServer, {
      hubEvents,
      connection: streamCtx.connection,
    }), 'omnimux: hub event stream')
  })

  ctx.inject(['sessionQuery'], (inner) => {
    const sq = inner.sessionQuery ?? inner.get?.('sessionQuery') ?? null
    httpDeps.sessionQuery = sq
    inner?.effect?.(() => () => {
      if (httpDeps.sessionQuery === sq) httpDeps.sessionQuery = null
    }, 'omnimux: sessionQuery ref')
  })
}
