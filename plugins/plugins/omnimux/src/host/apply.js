import { createHubEventBus } from '../events/hub-event-bus.js'
import { registerHubEventStream } from '../events/stream.js'
import { createWorkbenchMailbox } from '../workbench/mailbox.js'
import { registerWorkbenchHttpRoutes } from '../workbench/http-routes.js'
import { mountWorkbenchTools } from '../workbench/tools.js'
import { mountWorkbenchContextInjector } from '../workbench/context-injector.js'
import { mountCanvasGenerationEvents } from '../workbench/generation-events.js'
import { mountSurfaceFollow } from '../workbench/surface-follow.js'
import { mountCommentInjector } from '../workbench/comment-injector.js'
import { mountContractsPrompt } from '../agents/contracts-loader.js'
import { executeOmnimuxAudio } from '../media/audio.js'
import { executeOmnimuxImage } from '../media/image.js'
import { executeOmnimuxVideo } from '../media/video.js'
import { DEFAULT_MEDIA } from '../media/route.js'
import { CLIENT_NAME, DEFAULT_SITE, resolveSiteBaseUrl } from '../auth/omnimux-auth.js'
import { createAppsStore } from '../apps/store.js'
import { createTabsStore } from '../apps/tabs.js'
import { createIdentity } from '../auth/identity.js'
import { createAccountModelKeyService } from '../auth/model-key.js'
import { createTokenStore } from '../auth/store.js'
import { parseHubConfig } from '../config.js'
import { createAccountAvatarStore } from '../official/account-avatar.js'
import { createAccountMetaStore } from '../official/account-meta.js'
import { mountOfficial } from '../official/mount.js'
import { mountReader } from '../reader/mount.js'
import { createAvatarStore } from '../avatar/store.js'
import { JSON_TOOL_OUTPUT, objectParams, rethrow } from '../tools/schema.js'
import { mountMedia } from '../media/mount.js'
import { createMediaInspector } from '../media/inspect.js'
import { createSessionModelPreference } from '../session/model-preference.js'
import { registerSessionModelRoutes } from '../session/http.js'
import { registerBotRoutes } from './bot-http.js'
import { createBotLlmBridge } from './bot-llm-bridge.js'
import { registerDirectMediaRoutes } from '../media/direct-http.js'
import { mountSessionModelInjector } from '../session/context-injector.js'
import { mountSpeechToText } from '../media/stt-mount.js'
import { mountAudioVoices } from '../media/voices-mount.js'
import { executeOmnimuxSpeechToText } from '../media/stt.js'
import { mountTextComplete } from '../text/mount.js'
import { mountHeadlessSkill } from '../headless/mount.js'
import { buildModelCatalog } from '../catalog/list.js'
import { mountCatalogModelsTool } from '../catalog/models-tool.js'
import { createAccountCatalog } from '../catalog/cloud/account-view.js'
import { setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { resolvePricingUrl } from '../catalog/cloud/config.js'
import { createCatalogDiagnostics } from '../catalog/cloud/diagnostics.js'
import { createGenerationProducts } from '../catalog/generation-products.js'
import { createGenerationMapping } from '../media/generation-mapping.js'
import { listSessionModels } from '../catalog/session-models.js'
import { createComposerListSync, findDescriptor, PI_AI_NAMESPACE } from '../catalog/composer-sync.js'
import { createCloudChatRouteSync, OMNIMUX_CLOUD_API_KEY_REF, OMNIMUX_EXPLICIT_API_KEY_REF } from '../auth/cloud-chat-sync.js'
import { reconcileSubscriptionRoutes } from '../agents/llm-route-sync.js'
import { getAgentCliCatalog, resolveVerifiedAgentCliCommand } from '../agents/local.js'
import { probeAgentAuth } from '../agents/auth.js'
import { AcpCliAdapter } from '../agents/acp-cli.js'
import { ACP_CHAT_AGENTS, hasAcpChatAuthorization, isCliChatEnabled } from '../agents/cli-chat-settings.js'
import { SettingsConfig } from '../settings/schema.js'
import { readScenarioSettings } from '../settings/runtime-mode.js'
import { mountHubHttp } from './http.js'
import { mountComposerCommands } from './composer-commands.js'
import { createProducedAttachmentService } from './produced-attachments.js'
import { join } from 'node:path'
import { hubHomeDir, hubProfileName } from './paths.js'
import { mountWebSocketHmr } from '../hmr/host.js'
import { mountPresetsTools } from '../presets/tools.js'
import { mountTemplatesTools } from '../templates/tools.js'
import { mountDecisions } from '../decisions/mount.js'
import { mountTweetWriter } from '../tweet-writer/mount.js'
import { createNativeFilePicker } from './native-picker.js'
import { createMediaResolver } from './media-resolver.js'
import { createFfmpegResolver } from '../ffmpeg/resolver.js'
import { mountRetiredPresetRedirect } from './retired-presets.js'
import { reclaimLegacyManagedPluginSkills } from './legacy-skill-reclaim.js'

/**
 * How often the process checks whether the gateway snapshot is due. The TTL
 * decides whether a check actually fetches, so this only bounds reaction time.
 */
const CATALOG_REFRESH_TICK_MS = 60 * 60 * 1000

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   jobs?: { start: (spec: object) => string },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 *   effect?: (factory: () => () => void, label?: string) => void,
 *   inject?: (deps: string[], callback: (inner: object) => void) => void,
 * }} ctx
 * @param {{ siteBaseUrl?: string, clientName?: string, productName?: string, logoSvg?: string, wordmarkText?: string, replaceHeroMark?: boolean, hidePreviewBadge?: boolean, rewriteWelcome?: boolean, heroHeadline?: string, heroHeadlineFit?: boolean, heroHeadlineMaxPx?: number, heroHeadlineMinPx?: number, media?: unknown }} [config]
 */
export function apply(ctx, config = {}) {
  const hub = parseHubConfig(config)
  const readReferenceStorageConfig = () => config.referenceStorage?.get ? config.referenceStorage.get() : config.referenceStorage
  const siteBaseUrl = resolveSiteBaseUrl(config.siteBaseUrl || process.env.OMNIMUX_SITE_URL || DEFAULT_SITE)
  const clientName = config.clientName || CLIENT_NAME
  const brand = hub
  const homeDir = hubHomeDir()
  const store = createTokenStore({
    credentials: ctx.get?.('credentials'),
    homeDir,
  })
  const identity = createIdentity({ store, siteBaseUrl })
  const modelKeys = createAccountModelKeyService({ store, identity, siteBaseUrl,
    catalogGatewayBaseUrl: siteBaseUrl === DEFAULT_SITE ? DEFAULT_MEDIA.providers.omnimux.baseUrl : siteBaseUrl,
    getCredentials: () => ctx.get?.('credentials') })
  ctx.provide('identity', { status: identity.status, require: identity.require, getSnapshot: identity.getSnapshot })
  const profile = hubProfileName()
  const appsStore = createAppsStore({
    home: homeDir,
    profile,
    apps: hub.apps,
    siteBaseUrl,
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => appsStore.dispose(), 'omnimux: apps catalog')
  }
  appsStore.maybeRefresh()
  const hubEvents = createHubEventBus()
  // Gateway snapshot (P1a, now the catalog's authority since P1b): resolved for
  // diagnostics, for membership/lines/prices, and shared with every catalog
  // consumer through the current-snapshot seam below.
  // Set once the settings surface is ready; lets a manual catalog refresh
  // rewrite the composer provider list without waiting for another startup.
  let syncComposerListAfterCatalogRefresh = null;
  const accountCatalog = createAccountCatalog({
    home: homeDir,
    bundledDir: hub.catalog.bundledDir || undefined,
    identity,
    store,
    resolveCatalogKey: modelKeys.resolveCatalogKey,
    remote: hub.catalog.remote,
    siteBaseUrl,
    url: resolvePricingUrl(hub.catalog, siteBaseUrl),
    ttlSeconds: hub.catalog.ttlSeconds,
    timeoutMs: hub.catalog.timeoutMs,
    onChanged: () => {
      // The event carries invalidation only. Each consumer reloads its current
      // authorized catalog through the existing HTTP route.
      hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
      ctx.emit?.('omnimux/model-catalog-updated')
      syncComposerListAfterCatalogRefresh?.()
    },
    onError: (error) => {
      console.error('[omnimux] gateway catalog refresh failed:', String(error?.message ?? error))
    },
  })
  setCurrentSnapshotResolver(accountCatalog.resolve)

  let catalogTimer
  const kickCatalogRefresh = () => {
    accountCatalog.maybeRefresh().catch((error) => {
      console.error('[omnimux] gateway catalog refresh failed:', String(error?.message ?? error))
    })
  }
  if (hub.catalog.remote) {
    kickCatalogRefresh()
    catalogTimer = setInterval(kickCatalogRefresh, CATALOG_REFRESH_TICK_MS)
    catalogTimer.unref?.()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (catalogTimer) clearInterval(catalogTimer)
      setCurrentSnapshotResolver(null)
    }, 'omnimux: gateway catalog')
  }
  const avatarStore = createAvatarStore({ home: homeDir })
  const accountMetaStore = createAccountMetaStore({ home: homeDir })
  const accountAvatarStore = createAccountAvatarStore({
    home: homeDir,
    config: hub.official.accountAvatars,
  })
  const tabsStore = createTabsStore({ home: homeDir })

  // Initialize the Workbench mailbox using the shared in-process event bus.
  const mailbox = createWorkbenchMailbox({ hubEvents })
  ctx.provide?.('hubEvents', hubEvents)
  // Vertical tools (workflow_*) may read last-known viewport for default workspace targeting.
  // Read-only seam: getActiveView only — no open/RPC.
  ctx.provide?.('workbenchMailbox', {
    getActiveView: (sessionId) => mailbox.getActiveView(sessionId),
  })

  // Live snapshot of registered ctx.llm models so catalog-backed routes without
  // an explicit `models` array in settings (e.g. openai-codex, anthropic) also
  // surface in the synchronous `listCatalog().tools` picker.
  /** @type {Array<{ providerId: string, providerName: string, models: Array<{ id: string, name?: string, inputModalities?: string[] }> }>} */
  let liveLlmModelSnapshot = []
  let liveLlmSnapshotGen = 0
  ctx.inject?.(['llm', 'settings'], (child) => {
    if (typeof child.llm?.registerAdapter !== 'function') return
    for (const spec of ACP_CHAT_AGENTS) {
      const canUseChat = async () => {
        if (!isCliChatEnabled(await readScenarioSettings(child.settings), spec.id)) return false
        const auth = spec.allowUnverifiedAuth ? undefined : await probeAgentAuth(spec.id)
        return hasAcpChatAuthorization(spec, auth)
      }
      child.llm.registerAdapter([spec.providerId], new AcpCliAdapter({
        spec,
        listModels: async () => (await canUseChat()) ? getAgentCliCatalog(spec.id) : [],
        async resolveCommand() {
          if (!(await canUseChat())) throw new Error(`${spec.name} chat is unavailable. Reconnect the CLI in Settings.`)
          return resolveVerifiedAgentCliCommand(spec.id)
        },
      }))
    }
  })
  const refreshLiveLlmSnapshot = async () => {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return
    const gen = ++liveLlmSnapshotGen
    try {
      const providers = llm.listProviders()
      const groups = await Promise.all((Array.isArray(providers) ? providers : []).map(async (entry) => {
        if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) return null
        if (entry.id.startsWith('local-')) return null
        try {
          const models = await llm.listModels(entry.id)
          if (!Array.isArray(models) || models.length === 0) return null
          return {
            providerId: entry.id,
            providerName: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id,
            models,
          }
        } catch (error) {
          console.warn('[omnimux] live llm listModels failed:', entry.id, error instanceof Error ? error.message : String(error))
          return null
        }
      }))
      if (gen === liveLlmSnapshotGen) {
        liveLlmModelSnapshot = groups.filter(Boolean)
      }
    } catch (error) {
      console.warn('[omnimux] live llm snapshot refresh failed:', error instanceof Error ? error.message : String(error))
    }
  }

  let registeredScope = null
  let injectedConfigEditor = null
  const getConfigEditor = () => (typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined)
    ?? ctx.get?.('settings')?.ownerContext?.configEditor
    ?? injectedConfigEditor
  const readOmnimuxSettings = () => {
    if (registeredScope && typeof registeredScope.get === 'function') return registeredScope.get()
    const settingsService = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
    if (settingsService && typeof settingsService.get === 'function') return settingsService.get('omnimux')
    if (settingsService && typeof settingsService.describe === 'function') {
      try {
        return findDescriptor(settingsService.describe(), 'omnimux')?.value
      } catch (error) {
        ctx.logger?.warn?.('omnimux: settings describe failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return undefined
  }
  const logHubSync = (event, detail) => {
    try {
      ctx.logger?.info?.(`omnimux: ${event}`, detail ?? {})
    } catch (error) {
      console.warn('[omnimux] hub logger failed:', error instanceof Error ? error.message : String(error))
    }
  }

  const listCatalog = () => {
    const currentCatalogView = accountCatalog.resolve()
    const settingsService = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
    const settingsDefaults = readOmnimuxSettings()
    return {
      ...buildModelCatalog({
        text: hub.text,
        media: hub.media,
        gate: hub.gate,
        env: process.env,
        settingsDefaults,
        // P1b: the runtime catalog follows the refreshed gateway view, so the
        // composer, the canvas and the submit guard all read one snapshot.
        snapshot: currentCatalogView.snapshot,
        snapshotSource: currentCatalogView.source,
        snapshotDigest: currentCatalogView.digest,
      }),
      // Session-reachable provider:model pairs for the tool-model picker.
      tools: listSessionModels(settingsService, liveLlmModelSnapshot),
    }
  }

  const catalogDiagnostics = createCatalogDiagnostics({
    live: { resolve: accountCatalog.diagnosticsView },
    refresher: accountCatalog,
    listCatalog,
  })

  const cloudChatSync = createCloudChatRouteSync({
    modelKeys,
    siteBaseUrl,
    catalogGatewayBaseUrl: siteBaseUrl === DEFAULT_SITE ? DEFAULT_MEDIA.providers.omnimux.baseUrl : siteBaseUrl,
    getCredentials: () => (typeof ctx.get === 'function' ? ctx.get('credentials') : undefined),
    getSettings: () => (typeof ctx.get === 'function' ? ctx.get('settings') : undefined),
    getConfigEditor,
    notifyModelsUpdated: (provider) => {
      ctx.emit?.('llm/models-updated', provider)
      hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
      ctx.emit?.('omnimux/model-catalog-updated')
    },
    log: logHubSync,
  })
  let cloudSyncRetryTimer = null
  const runCloudChatSync = async (options = {}) => {
    if (cloudSyncRetryTimer) {
      clearTimeout(cloudSyncRetryTimer)
      cloudSyncRetryTimer = null
    }
    const mode = options.mode || 'sync'
    const retryStep = Number.isInteger(options.retryStep) ? options.retryStep : 0
    try {
      let res
      if (mode === 'clear') {
        return await cloudChatSync.clear()
      }
      if (mode === 'pending') {
        res = await cloudChatSync.syncIfPending({ retryStep })
      } else {
        res = await cloudChatSync.sync({
          autoSelect: options.autoSelect !== false,
          verify: options.verify === true,
          resetSuppressed: options.resetSuppressed !== false,
          retryStep,
        })
      }
      if (res?.retryable === true && retryStep < 3) {
        const delays = [300, 1000, 2500]
        cloudSyncRetryTimer = setTimeout(() => {
          cloudSyncRetryTimer = null
          void runCloudChatSync({ ...options, retryStep: retryStep + 1 })
        }, delays[retryStep])
        cloudSyncRetryTimer.unref?.()
      }
      return res
    } catch (error) {
      logHubSync('cloud-chat-sync-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return { ok: false, state: 'unavailable' }
    }
  }

  const generationProducts = createGenerationProducts({ readMapping: createGenerationMapping(hub.media) })
  const httpDeps = {
    products: generationProducts,
    store,
    identity,
    modelKeys,
    siteBaseUrl,
    clientName,
    hub,
    brand,
    homeDir,
    profile,
    appsStore,
    tabsStore,
    accountMetaStore,
    accountAvatarStore,
    avatarStore,
    listCatalog,
    accountCatalogScoped: accountCatalog.isAccountScoped,
    onIdentityChanged: () => { accountCatalog.resolve() },
    onCloudAuthChanged: async (reason) => {
      if (reason === 'logout' || reason === 'token-invalid') {
        await runCloudChatSync({ mode: 'clear' })
        return
      }
      if (reason === 'status-logged-in') {
        await runCloudChatSync({ mode: 'pending' })
        return
      }
      if (reason === 'model-key-selected') {
        await runCloudChatSync({ mode: 'sync', autoSelect: false, verify: false, resetSuppressed: true })
        return
      }
      await runCloudChatSync({ mode: 'sync', autoSelect: true, verify: true, resetSuppressed: true })
    },
    catalogDiagnostics,
    refreshCatalog: async () => {
      const result = await accountCatalog.refreshOnce(true)
      syncComposerListAfterCatalogRefresh?.()
      return result
    },
    hubEvents,
    mailbox,
    sessionQuery: null,
    getWorkspaceRegistry: () => ctx.get?.('workspaceRegistry'),
    getConnection: () => ctx.get?.('connection'),
    getConfigEditor,
    getAuthorization: () => ctx.get?.('authorization'),
    getLlm: () => ctx.get?.('llm'),
    getAgentDefaultModel: () => ctx.get?.('agentDefaultModel'),
    refreshLiveLlmSnapshot,
    settings: ctx.get?.('settings'),
    readReferenceStorageConfig,
    credentials: ctx.get?.('credentials'),
  }
  const nativeFilePicker = createNativeFilePicker()
  const ffmpegResolver = createFfmpegResolver({
    getSettings: () => readOmnimuxSettings() ?? null,
    getHomeDir: () => homeDir,
  })
  httpDeps.getFfmpegResolver = () => ffmpegResolver
  httpDeps.getNativeFilePicker = () => nativeFilePicker
  httpDeps.readFfmpegConfig = () => readOmnimuxSettings()
  ctx.provide?.('ffmpegResolver', ffmpegResolver)
  ctx.provide?.('composerAttachments', createProducedAttachmentService({
    getSessionQuery: () => httpDeps.sessionQuery ?? ctx.get?.('sessionQuery'),
    receiptRoot: join(homeDir, 'omnimux', 'composer-attachments', 'handoffs'),
  }))
  mountComposerCommands(ctx)
  // Session model pin: the composer's picker writes it here, the agent is told
  // about it each turn, and the media tools fall back to it when `model` is
  // omitted. Owned by the hub so both readers share one authority.
  const sessionModelPreference = createSessionModelPreference()
  const mountHttp = (httpCtx) => mountHubHttp(httpCtx, httpDeps)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['clientModules', 'webServer', 'loader', 'connection'], hmrCtx =>
      mountWebSocketHmr(hmrCtx, hubEvents))
    ctx.inject(['webServer'], (httpCtx) => {
      mountHttp(httpCtx)
      const server = httpCtx.webServer ?? httpCtx.get?.('webServer')
      if (server && typeof server.register === 'function') {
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
        httpCtx.effect(() => registerDirectMediaRoutes(server, {
          executeImage: (req) => executeOmnimuxImage({ ...req, media: hub.media, store, credentials: ctx.get?.('credentials'), runtimeSettings: Object.assign({}, readScenarioSettings(ctx.get?.('settings')), { referenceStorage: readReferenceStorageConfig() }) }),
          executeVideo: (req) => executeOmnimuxVideo({ ...req, media: hub.media, store, credentials: ctx.get?.('credentials'), ffmpegResolver, runtimeSettings: Object.assign({}, readScenarioSettings(ctx.get?.('settings')), { referenceStorage: readReferenceStorageConfig() }) }),
          getRuntimeSettings: () => Object.assign({}, readScenarioSettings(ctx.get?.('settings')), { referenceStorage: readReferenceStorageConfig() }),
          media: hub.media,
          getConnection: () => ctx.get?.('connection'),
          gate: hub.gate,
        }), 'omnimux: direct media generate HTTP')
      }
    })
    ctx.inject(['webServer', 'omnimuxBots'], (botCtx) => {
      botCtx.effect(() => registerBotRoutes(botCtx.webServer, botCtx.omnimuxBots, () => {
        console.warn('[omnimux] Bot request failed at the Host')
      }, () => ctx.get?.('sessionQuery')), 'omnimux: Bot HTTP')
      botCtx.effect(() => botCtx.omnimuxBots.subscribe((event) => {
        if (event?.type === 'room-event') {
          hubEvents.emit({ type: 'omnimux:bots-room-event', payload: event.payload })
        } else if (event?.type === 'approval') {
          hubEvents.emit({ type: 'omnimux:bots-approval', payload: event.payload })
        } else if (event?.type === 'memory-changed') {
          hubEvents.emit({
            type: 'omnimux:bots-memory-changed',
            ...(event?.payload !== undefined ? { payload: event.payload } : {}),
          })
        } else if (event?.type === 'local-agents-changed') {
          hubEvents.emit({
            type: 'omnimux:bots-local-agents-changed',
            ...(event?.payload !== undefined ? { payload: event.payload } : {}),
          })
        } else {
          hubEvents.emit({
            type: 'omnimux:bots-changed',
            ...(event?.payload !== undefined ? { payload: event.payload } : {}),
          })
        }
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
      httpDeps.sessionQuery = inner.sessionQuery ?? inner.get?.('sessionQuery') ?? null
    })
  } else {
    mountHttp(ctx)
  }

  // settings.register 仅在旧版可编程注册宿主上存在；DSH 0.2.2-rc.5 的 SettingsForms
  // 提供 describe/update/mutate，而无 register/get。按需注册命名空间，其余同步逻辑统一在外部执行。
  const omnimuxSettingsService = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
  if (omnimuxSettingsService && typeof omnimuxSettingsService.register === 'function') {
    httpDeps.settings = omnimuxSettingsService
    registeredScope = omnimuxSettingsService.register('omnimux', SettingsConfig, {
      base: {
        defaultTextModel: '',
        defaultImageModel: '',
        defaultVideoModel: '',
        defaultAudioModel: '',
      },
    })
  }

  // The composer's text-model list is a settings surface of the pi-ai
  // provider route. Keep it in step with the hub across both legacy
  // settings.register hosts and DSH 0.2.2-rc.5 SettingsForms + configEditor hosts.
  const composerSync = createComposerListSync({
    getSettings: () => (typeof ctx.get === 'function' ? ctx.get('settings') : undefined),
    getConfigEditor,
    getAgentDefaultModel: () => (typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined),
    log: logHubSync,
  })
  let adapterRefresh = null
  let composerRetryTimer = null
  const syncComposerList = async (retryStep = 0) => {
    if (composerRetryTimer) {
      clearTimeout(composerRetryTimer)
      composerRetryTimer = null
    }
    const current = readOmnimuxSettings()
    const hiddenIds = current && typeof current === 'object' ? current.composerHiddenModels : undefined
    let hubText
    try {
      hubText = listCatalog().text
    } catch (error) {
      // `buildModelCatalog` is fail-closed: an unhealthy contract throws
      // rather than serving a partial directory. The composer keeps its last
      // accepted list, and plugin startup must not fail because of it.
      logHubSync('composer-list-hub-unavailable', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }
    try {
      const res = await composerSync.sync({ hubText, hiddenIds })
      if (res && res.reason !== 'unchanged') {
        logHubSync('composer-list-sync', {
          reason: res.reason,
          written: res.written,
          modelIds: res.modelIds,
        })
      }
      // If llm-pi-ai settings namespace registration lagged behind in
      // Cordis startup order, back off and retry up to 3 times so the list
      // converges without waiting for an external settings change.
      if (res && res.reason === 'namespace-absent' && retryStep < 3) {
        const delays = [300, 1000, 2500]
        composerRetryTimer = setTimeout(() => {
          composerRetryTimer = null
          void syncComposerList(retryStep + 1)
        }, delays[retryStep])
        composerRetryTimer.unref?.()
      }
    } catch (error) {
      logHubSync('composer-list-write-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  syncComposerListAfterCatalogRefresh = () => {
    void syncComposerList(0)
  }
  if (registeredScope && typeof registeredScope.watch === 'function') {
    registeredScope.watch(() => {
      ffmpegResolver.invalidate()
      ctx.emit?.('omnimux/model-catalog-updated')
      void syncComposerList(0)
    })
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (adapterRefresh) clearImmediate(adapterRefresh)
      if (composerRetryTimer) {
        clearTimeout(composerRetryTimer)
        composerRetryTimer = null
      }
      if (cloudSyncRetryTimer) {
        clearTimeout(cloudSyncRetryTimer)
        cloudSyncRetryTimer = null
      }
    }, 'omnimux: route & composer sync timers')
  }

  // Subscription route lifecycle, cloud chat route sync, & live ctx.llm model snapshot
  // work across both legacy settings.register hosts and DSH 0.2.2-rc.5 schema-backed hosts.
  const runSubscriptionReconcile = () => {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    const settingsService = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
    const editor = getConfigEditor()
    if (!credentials || (!settingsService && !editor)) return
    void reconcileSubscriptionRoutes({
      settings: settingsService,
      configEditor: editor,
      credentials,
    }).then((removed) => {
      if (removed.length > 0) {
        hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
        ctx.emit?.('omnimux/model-catalog-updated')
      }
    }).catch((error) => {
      console.warn('[omnimux] subscription route reconcile failed:', error instanceof Error ? error.message : String(error))
    })
  }
  if (typeof ctx.on === 'function') {
    ctx.on('llm/adapters-updated', () => {
      // Cordis emits once per provider, including while tearing down the app.
      // Read the settled registry once, or cancel the work if the hub also unloads.
      if (adapterRefresh) return
      adapterRefresh = setImmediate(() => {
        adapterRefresh = null
        void syncComposerList(0)
        void refreshLiveLlmSnapshot()
        void runCloudChatSync({ mode: 'pending' })
      })
    })
    ctx.on('llm/models-updated', () => {
      void refreshLiveLlmSnapshot()
    })
    ctx.on('omnimux/model-catalog-updated', () => {
      void syncComposerList(0)
    })
    ctx.on('credentials/record-updated', () => {
      runSubscriptionReconcile()
      void refreshLiveLlmSnapshot().then(() => {
        hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
        ctx.emit?.('omnimux/model-catalog-updated')
      })
    })
    ctx.on('credentials/reference-updated', (ref) => {
      if (ref === OMNIMUX_EXPLICIT_API_KEY_REF || ref === 'OMNIMUX_TOKEN' || ref === 'OMNIMUX_ACCESS_TOKEN') {
        void runCloudChatSync({ mode: 'pending' })
      }
      if (ref === OMNIMUX_CLOUD_API_KEY_REF || ref === OMNIMUX_EXPLICIT_API_KEY_REF || ref === 'OMNIMUX_TOKEN') {
        void refreshLiveLlmSnapshot().then(() => {
          hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
          ctx.emit?.('omnimux/model-catalog-updated')
        })
      }
    })
    ctx.on('settings/document-updated', (ns) => {
      if (ns === 'omnimux' || ns === PI_AI_NAMESPACE) {
        if (ns === 'omnimux') ffmpegResolver.invalidate()
        void refreshLiveLlmSnapshot()
        void syncComposerList(0)
      }
    })
  }
  void syncComposerList(0)
  void refreshLiveLlmSnapshot()
  runSubscriptionReconcile()
  void runCloudChatSync({ mode: 'sync', autoSelect: true, verify: false, resetSuppressed: true })

  // ConfigEditor may arrive after apply time in Cordis boot order; re-sync once mounted.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['configEditor'], (editorCtx) => {
      injectedConfigEditor = editorCtx?.configEditor ?? editorCtx?.get?.('configEditor') ?? null
      runSubscriptionReconcile()
      void refreshLiveLlmSnapshot()
      void syncComposerList(0)
      void runCloudChatSync({ mode: 'pending' })
    })
  }

  const jsonOut = JSON_TOOL_OUTPUT
  const mediaDeps = { media: hub.media, gate: hub.gate, store, jsonOut, sessionModel: sessionModelPreference, readReferenceStorageConfig, ffmpegResolver }
  mountMedia(ctx, { kind: 'video', execute: executeOmnimuxVideo, ...mediaDeps })
  mountMedia(ctx, { kind: 'image', execute: executeOmnimuxImage, ...mediaDeps })
  mountMedia(ctx, { kind: 'audio', execute: executeOmnimuxAudio, ...mediaDeps })
  mountAudioVoices(ctx, { gate: hub.gate, jsonOut })
  mountSpeechToText(ctx, { execute: executeOmnimuxSpeechToText, media: hub.media, gate: hub.gate, store, jsonOut })
  const textCompleteApi = mountTextComplete(ctx, hub, jsonOut, rethrow, { resolveOfficialApiKey: (env) => modelKeys.resolve({ env }) })
  if (textCompleteApi) {
    mountHeadlessSkill(ctx, { hubEvents, textComplete: textCompleteApi })
  }
  mountOfficial(ctx, {
    accountMetaStore,
    hub,
    identity,
    store,
    siteBaseUrl,
    objectParams,
    jsonOut,
    rethrow,
    resolveApiKey: resolveOfficialApiKey,
  })
  mountReader(ctx, {
    hub,
    objectParams,
    jsonOut,
    rethrow,
    resolveApiKey: resolveOfficialApiKey,
  })
  mountDecisions(ctx, {
    hub,
    objectParams,
    jsonOut,
    rethrow,
    credentials: ctx.get?.('credentials'),
    resolveApiKey: resolveOfficialApiKey,
  })
  mountWorkbenchTools(ctx, {
    mailbox,
    getSettings: () => readOmnimuxSettings() ?? null,
    jsonOut,
  })
  mountPresetsTools(ctx)
  mountTemplatesTools(ctx)
  mountRetiredPresetRedirect(ctx)
  void reclaimLegacyManagedPluginSkills(hubHomeDir(), { logger: ctx.logger }).catch((error) => {
    ctx.logger?.warn?.('omnimux: legacy managed skill reclaim failed', {
      message: error instanceof Error ? error.message : String(error),
    })
  })
  mountCanvasGenerationEvents(ctx, { hubEvents })
  mountSurfaceFollow(ctx, {
    mailbox,
    getSettings: () => readOmnimuxSettings() ?? null,
  })
  mountWorkbenchContextInjector(ctx, { mailbox, hubEvents })
  mountSessionModelInjector(ctx, { preference: sessionModelPreference })
  if (typeof ctx.on === 'function') mountCommentInjector(ctx)
  mountContractsPrompt(ctx)
  ctx.reflect?.provide?.('omnimuxBotLlmBridge', createBotLlmBridge(ctx, { listCatalog }))
  if (typeof ctx.provide === 'function') {
    ctx.provide('modelCatalog', { list: listCatalog, isAccountScoped: accountCatalog.isAccountScoped })
    ctx.provide('generationProducts', generationProducts)
    ctx.provide('mediaInspect', createMediaInspector())
    // Shared macOS file/folder chooser: assets, products and workflow consume
    // this seam instead of shipping three copies of the JXA script.
    ctx.provide('nativeFilePicker', nativeFilePicker)
    // Federated cross-plugin media handle registry; domain plugins own bytes & ACLs.
    ctx.provide('mediaResolver', createMediaResolver())
  }
  mountCatalogModelsTool(ctx, { listCatalog, gate: hub.gate, jsonOut })
  mountTweetWriter(ctx, {
    hub,
    siteBaseUrl,
    resolveApiKey: () => modelKeys.resolve(),
  })

  /**
   * Chat (`llm-pi-ai`) resolves `OMNIMUX_API_KEY` from `$DSH_HOME/.credentials.yaml`.
   * Official tools historically only read `process.env`. Prefer env, then the
   * credentials store, so L2 / App sessions with a yaml key can fetch pages.
   */
  async function resolveOfficialApiKey() {
    const fromEnv = String(process.env.OMNIMUX_API_KEY || process.env.OMNIMUX_TOKEN || '').trim()
    if (fromEnv) return fromEnv
    const credentials = ctx.get?.('credentials')
    if (!credentials || typeof credentials.resolve !== 'function') return undefined
    for (const ref of ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN']) {
      try {
        const hit = await credentials.resolve(ref)
        const value = hit && typeof hit.value === 'string' ? hit.value.trim() : ''
        if (value) return value
      } catch (error) {
        ctx.logger?.warn?.('omnimux: credential resolve failed', {
          ref,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return undefined
  }
}
