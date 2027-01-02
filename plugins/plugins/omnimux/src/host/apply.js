import { homedir } from 'node:os'
import { join } from 'node:path'
import { mountContractsPrompt } from '../agents/contracts-loader.js'
import { createAppsStore } from '../apps/store.js'
import { createTabsStore } from '../apps/tabs.js'
import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { createIdentity } from '../auth/identity.js'
import { createAccountModelKeyService } from '../auth/model-key.js'
import { CLIENT_NAME, DEFAULT_SITE, resolveSiteBaseUrl } from '../auth/omnimux-auth.js'
import { createTokenStore } from '../auth/store.js'
import { createAvatarStore } from '../avatar/store.js'
import { createAccountCatalog } from '../catalog/cloud/account-view.js'
import { resolvePricingUrl } from '../catalog/cloud/config.js'
import { setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { createGenerationProducts } from '../catalog/generation-products.js'
import { mountCatalogModelsTool } from '../catalog/models-tool.js'
import { mountToolActivationCoordinator } from '../tools/activation.js'
import { createCreativeBriefCoordinator, mountCreativeBriefTool } from '../tools/creative-brief.js'
import { createInteractiveConfirmCoordinator } from '../tools/interactive-confirm.js'
import { evaluateCatalogMediaCost, mountRuntimeSecurityGuard } from '../tools/runtime-guard.js'
import { parseHubConfig } from '../config.js'
import { mountDecisions } from '../decisions/mount.js'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { createFfmpegResolver } from '../ffmpeg/resolver.js'
import { isGateActive } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { mountHeadlessSkill } from '../headless/mount.js'
import { executeOmnimuxAudio } from '../media/audio.js'
import { createGenerationMapping } from '../media/generation-mapping.js'
import { executeOmnimuxImage } from '../media/image.js'
import { createMediaInspector } from '../media/inspect.js'
import { mountMedia } from '../media/mount.js'
import { DEFAULT_MEDIA } from '../media/route.js'
import { executeOmnimuxSpeechToText } from '../media/stt.js'
import { mountSpeechToText } from '../media/stt-mount.js'
import { executeOmnimuxVideo } from '../media/video.js'
import { mountAudioVoices } from '../media/voices-mount.js'
import { createAccountAvatarStore } from '../official/account-avatar.js'
import { createAccountMetaStore } from '../official/account-meta.js'
import { createHubOfficialClient } from '../official/client.js'
import { mountOfficial } from '../official/mount.js'
import { mountCatalogSearchTool } from '../catalog-search/register.js'
import { mountPresetsTools } from '../presets/register.js'
import { mountReader } from '../reader/mount.js'
import { mountDeepSeekSearch } from '../search/deepseek.js'
import { mountSessionModelInjector } from '../session/context-injector.js'
import { mountCacheTelemetry } from '../session/cache-telemetry.js'
import { mountCatalogTelemetry } from '../session/catalog-telemetry.js'
import { mountSessionFailureTracker } from '../session/failure-context.js'
import { createAssetTrashService, TRASH_SWEEP_INTERVAL_MS } from '../trash/store.js'
import { mountRewindCheckpoints } from '../session/rewind-checkpoints.js'
import { createSessionRewindService } from '../session/rewind-service.js'
import { mountTaskAnchor } from '../session/task-anchor.js'
import { mountTemplatePrebinding } from '../session/template-prebinding.js'
import { mountToolErrorLog } from '../session/tool-error-log.js'
import { createSessionModelPreference } from '../session/model-preference.js'
import { mountTemplatesTools } from '../templates/register.js'
import { mountTextComplete } from '../text/mount.js'
import { JSON_TOOL_OUTPUT, objectParams, rethrow } from '../tools/schema.js'
import { mountTweetWriter } from '../tweet-writer/mount.js'
import { mountCommentInjector } from '../workbench/comment-injector.js'
import { mountWorkbenchContextInjector } from '../workbench/context-injector.js'
import { mountCanvasGenerationEvents } from '../workbench/generation-events.js'
import { createWorkbenchMailbox } from '../workbench/mailbox.js'
import { mountSurfaceFollow } from '../workbench/surface-follow.js'
import { mountWorkbenchTools } from '../workbench/tools.js'
import { createBotLlmBridge } from './bot-llm-bridge.js'
import { mountComposerCommands } from './composer-commands.js'
import { mountHostInjectedRoutes } from './http-wiring.js'
import { reclaimLegacyManagedPluginSkills } from './legacy-skill-reclaim.js'
import { createManagedMediaDirProvider } from '../../lib/host-kit.js'
import { createMediaResolver } from './media-resolver.js'
import { createModelSyncCoordinator } from './model-sync-coordinator.js'
import { createNativeFilePicker } from './native-picker.js'
import { hubHomeDir, hubProfileName } from './paths.js'
import { createProducedAttachmentService } from './produced-attachments.js'
import { mountRetiredPresetRedirect } from './retired-presets.js'

/**
 * How often the process checks whether the gateway snapshot is due. The TTL
 * decides whether a check actually fetches, so this only bounds reaction time.
 */
const CATALOG_REFRESH_TICK_MS = 60 * 60 * 1000

/**
 * Hub composition root: initializes durable stores, model/catalog synchronization,
 * injected HTTP/SSE/HMR routes, Agent tools, and host service seams.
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
  // Late-bound after modelSync creation; avoids invoking before initialization while still notifying composer on refresh.
  let modelSync = null
  const getCredentials = () => modelSync?.getCredentials?.() ?? ctx.get?.('credentials')
  const identity = createIdentity({ store, siteBaseUrl })
  const modelKeys = createAccountModelKeyService({
    store,
    identity,
    siteBaseUrl,
    catalogGatewayBaseUrl: siteBaseUrl === DEFAULT_SITE ? DEFAULT_MEDIA.providers.omnimux.baseUrl : siteBaseUrl,
    getCredentials,
  })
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
  const creativeBrief = createCreativeBriefCoordinator({ hubEvents, logger: ctx.logger })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => creativeBrief.disposeAll(), 'omnimux: creative brief coordinator')
  }
  ctx.on?.('session/disposed', (session) => {
    const sid = typeof session === 'string' ? session : (session?.id ?? session?.sessionId ?? '')
    if (sid) creativeBrief.disposeSession(sid)
  })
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
      void modelSync?.syncComposerList(0)
    },
    onError: (error) => {
      console.error('[omnimux] gateway catalog refresh failed:', String(error?.message ?? error))
    },
  })
  setCurrentSnapshotResolver(accountCatalog.resolve)

  let catalogDisposed = false
  let catalogTimer
  const kickCatalogRefresh = () => {
    if (catalogDisposed) return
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
      catalogDisposed = true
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
  const interactiveConfirm = createInteractiveConfirmCoordinator({
    hubEvents,
    logger: ctx.logger,
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => interactiveConfirm.disposeAll(), 'omnimux: interactive confirm coordinator')
  }
  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (event) => {
      const sid = event?.sessionId || event?.session?.id
      if (event?.type === 'session/disposed' && typeof sid === 'string' && sid) {
        interactiveConfirm.disposeSession(sid)
      }
    })
  }
  ctx.provide?.('hubEvents', hubEvents)
  // Vertical tools (workflow_*) may read last-known viewport for default workspace targeting.
  // Read-only seam: getActiveView only — no open/RPC.
  ctx.provide?.('workbenchMailbox', {
    getActiveView: (sessionId) => mailbox.getActiveView(sessionId),
  })

  let ffmpegResolver = null
  modelSync = createModelSyncCoordinator(ctx, {
    hub,
    siteBaseUrl,
    modelKeys,
    accountCatalog,
    hubEvents,
    homeDir,
    onOmnimuxSettingsChanged: () => ffmpegResolver?.invalidate(),
  })
  const listCatalog = modelSync.listCatalog

  const allowedOfficialOrigins = new Set([
    new URL(siteBaseUrl).origin,
    new URL(siteBaseUrl === DEFAULT_SITE ? DEFAULT_MEDIA.providers.omnimux.baseUrl : siteBaseUrl).origin,
  ])
  const resolveOfficialApiKey = async (options = {}) => {
    const env = options.env ?? process.env
    const fromExplicit = await resolveExplicitOfficialApiKey({
      env,
      credentials: getCredentials(),
      onCredentialError: (ref, error) => {
        ctx.logger?.warn?.('omnimux: credential resolve failed', {
          ref,
          message: error instanceof Error ? error.message : String(error),
        })
      },
    })
    if (fromExplicit) return fromExplicit
    const candidateBaseUrl = options.baseUrl !== undefined && String(options.baseUrl).trim()
      ? String(options.baseUrl).trim()
      : String(env.OMNIMUX_BASE_URL || '').trim()
    if (candidateBaseUrl) {
      let targetOrigin = ''
      try {
        targetOrigin = new URL(candidateBaseUrl).origin
      } catch {
        return undefined
      }
      if (!allowedOfficialOrigins.has(targetOrigin)) return undefined
    }
    const probe = await modelKeys.resolveChatKey({ autoSelect: false, verify: false, env })
    if (probe.kind === 'account') return probe.key
    if (probe.kind === 'signed-out' || probe.kind === 'unavailable') return undefined
    const NO_USABLE_MESSAGE = '当前 OmniMux 账号没有可用接口密钥（已有密钥可能已停用、过期或额度用尽），请前往控制台启用或新建密钥后重试'
    if (probe.kind === 'no-usable-key') {
      throw new OmnimuxError('official-credential-required', NO_USABLE_MESSAGE, { status: 409 })
    }
    if (probe.kind === 'missing') {
      const synced = await modelSync.runCloudChatSync({ mode: 'pending' })
      if (synced?.state === 'no-usable-key') {
        throw new OmnimuxError('official-credential-required', NO_USABLE_MESSAGE, { status: 409 })
      }
      if (synced?.state === 'signed-out' || synced?.state === 'unavailable') {
        return undefined
      }
      const reprobed = await modelKeys.resolveChatKey({ autoSelect: false, verify: false, env })
      if (reprobed.kind === 'account') return reprobed.key
    }
    return undefined
  }
  const officialClient = createHubOfficialClient({
    siteBaseUrl,
    identity,
    store,
    resolveApiKey: resolveOfficialApiKey,
  })

  const generationProducts = createGenerationProducts({ readMapping: createGenerationMapping(hub.media) })
  const nativeFilePicker = createNativeFilePicker()
  ffmpegResolver = createFfmpegResolver({
    getSettings: () => modelSync.readOmnimuxSettings() ?? null,
    getHomeDir: () => homeDir,
  })

  const httpDeps = {
    products: generationProducts,
    store,
    identity,
    officialClient,
    resolveOfficialApiKey,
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
    listCatalogResponse: modelSync.listCatalogResponse,
    accountCatalogScoped: accountCatalog.isAccountScoped,
    onIdentityChanged: () => { accountCatalog.resolve() },
    onCloudAuthChanged: modelSync.onCloudAuthChanged,
    catalogDiagnostics: modelSync.catalogDiagnostics,
    refreshCatalog: async () => {
      const result = await accountCatalog.refreshOnce(true)
      void modelSync.syncComposerList(0)
      return result
    },
    hubEvents,
    mailbox,
    sessionQuery: null,
    getWorkspaceRegistry: () => ctx.get?.('workspaceRegistry'),
    getConnection: () => ctx.get?.('connection'),
    getConfigEditor: modelSync.getConfigEditor,
    getAuthorization: () => ctx.get?.('authorization'),
    getLlm: () => ctx.get?.('llm'),
    getAgentDefaultModel: () => ctx.get?.('agentDefaultModel'),
    refreshLiveLlmSnapshot: modelSync.refreshLiveLlmSnapshot,
    settings: ctx.get?.('settings'),
    readReferenceStorageConfig,
    credentials: ctx.get?.('credentials'),
    getCredentials,
    getFfmpegResolver: () => ffmpegResolver,
    getNativeFilePicker: () => nativeFilePicker,
    readFfmpegConfig: () => modelSync.readOmnimuxSettings(),
  }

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
  const sessionFailureTracker = mountSessionFailureTracker(ctx)
  const rewindCheckpoints = mountRewindCheckpoints(ctx, { homeDir, logger: ctx.logger })
  const sessionRewind = createSessionRewindService({
    checkpoints: rewindCheckpoints,
    getSessionController: () => ctx.get?.('sessionController'),
    getSessionQuery: () => httpDeps.sessionQuery ?? ctx.get?.('sessionQuery'),
    getWorkspaceRegistry: () => ctx.get?.('workspaceRegistry'),
    getAgents: () => ctx.get?.('agents'),
    logger: ctx.logger,
  })
  const assetTrash = createAssetTrashService({ home: homeDir, hubEvents })
  let trashSweepTimer = null
  const kickTrashSweep = () => {
    void assetTrash.sweepExpired().catch((error) => {
      ctx.logger?.warn?.('omnimux: asset trash sweep failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    })
  }
  if (typeof ctx.effect === 'function') {
    kickTrashSweep()
    trashSweepTimer = setInterval(kickTrashSweep, TRASH_SWEEP_INTERVAL_MS)
    trashSweepTimer.unref?.()
    ctx.effect(() => () => {
      if (trashSweepTimer) {
        clearInterval(trashSweepTimer)
        trashSweepTimer = null
      }
    }, 'omnimux: asset trash sweep')
  }
  const mediaResolver = createMediaResolver()
  const registerHubGenProvider = () => mediaResolver.registerProvider(createManagedMediaDirProvider({
    scope: 'hub-generation',
    roots: join(homeDir, 'omnimux', 'generations'),
    urlPrefix: '/omnimux/api/media/file?name=',
  }))
  if (typeof ctx.effect === 'function') {
    ctx.effect(registerHubGenProvider, 'omnimux: hub-generation media provider')
  } else {
    registerHubGenProvider()
  }

  mountHostInjectedRoutes(ctx, {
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
  })

  const legacySettings = modelSync.start()
  if (legacySettings) httpDeps.settings = legacySettings

  const jsonOut = JSON_TOOL_OUTPUT
  const mediaDeps = {
    media: hub.media,
    gate: hub.gate,
    store,
    jsonOut,
    sessionModel: sessionModelPreference,
    readReferenceStorageConfig,
    ffmpegResolver,
    mediaResolver,
    getCredentials,
    resolveOfficialApiKey,
  }
  mountMedia(ctx, { kind: 'video', execute: executeOmnimuxVideo, ...mediaDeps })
  mountMedia(ctx, { kind: 'image', execute: executeOmnimuxImage, ...mediaDeps })
  mountMedia(ctx, { kind: 'audio', execute: executeOmnimuxAudio, ...mediaDeps })
  mountAudioVoices(ctx, { gate: hub.gate, jsonOut })
  mountSpeechToText(ctx, {
    execute: executeOmnimuxSpeechToText,
    media: hub.media,
    gate: hub.gate,
    store,
    jsonOut,
    mediaResolver,
    getCredentials,
    resolveOfficialApiKey,
  })
  const textCompleteApi = mountTextComplete(ctx, hub, jsonOut, rethrow, {
    mediaResolver,
    resolveOfficialApiKey: (env) => resolveOfficialApiKey({ env }),
  })
  if (textCompleteApi) {
    mountHeadlessSkill(ctx, { hubEvents, textComplete: textCompleteApi })
  }
  mountOfficial(ctx, {
    accountMetaStore,
    hub,
    identity,
    store,
    client: officialClient,
    siteBaseUrl,
    objectParams,
    jsonOut,
    rethrow,
    resolveApiKey: resolveOfficialApiKey,
  })
  if (isGateActive(hub.gate)) mountDeepSeekSearch(ctx)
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
    getSettings: () => modelSync.readOmnimuxSettings() ?? null,
    jsonOut,
  })
  mountCreativeBriefTool(ctx, {
    coordinator: creativeBrief,
    mediaResolver,
    jsonOut,
  })
  mountPresetsTools(ctx)
  mountTemplatesTools(ctx)
  mountCatalogSearchTool(ctx)
  mountRetiredPresetRedirect(ctx)
  void reclaimLegacyManagedPluginSkills(hubHomeDir(), { logger: ctx.logger }).catch((error) => {
    ctx.logger?.warn?.('omnimux: legacy managed skill reclaim failed', {
      message: error instanceof Error ? error.message : String(error),
    })
  })
  mountCanvasGenerationEvents(ctx, { hubEvents })
  mountSurfaceFollow(ctx, {
    mailbox,
    getSettings: () => modelSync.readOmnimuxSettings() ?? null,
  })
  mountWorkbenchContextInjector(ctx, { mailbox, hubEvents })
  mountSessionModelInjector(ctx, { preference: sessionModelPreference })
  const templatePrebinding = mountTemplatePrebinding(ctx, { mailbox })
  mountTaskAnchor(ctx, { sessionModelPreference })
  mountToolErrorLog(ctx)
  mountCacheTelemetry(ctx)
  mountCatalogTelemetry(ctx, { hasPreboundTemplate: templatePrebinding.hasPrebound })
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
    ctx.provide('mediaResolver', mediaResolver)
    // Optional checkpoint registry for domain plugins participating in session rewind.
    ctx.provide('rewindCheckpoints', rewindCheckpoints)
    // Unified local asset trash registry for creative asset deletions and auto-purge.
    ctx.provide('assetTrash', assetTrash)
  }
  mountCatalogModelsTool(ctx, { listCatalog, gate: hub.gate, jsonOut })
  mountToolActivationCoordinator(ctx, { mailbox, jsonOut })
  mountRuntimeSecurityGuard(ctx, {
    homeDir: homedir(),
    dshHomeDir: homeDir,
    confirmPaidMedia: true,
    interactiveConfirm,
    evaluateMediaCost: (exec, capability) => evaluateCatalogMediaCost({
      catalogView: accountCatalog.resolve(),
      capability,
      args: exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {},
      sessionModelId: sessionModelPreference.get(exec?.agent?.session?.id)?.modelId ?? null,
    }),
    evaluateWorkflowRunCost: async (exec) => {
      const workflowSeam = typeof ctx.get === 'function' ? ctx.get('omnimux-workflow') : undefined
      if (!workflowSeam || typeof workflowSeam.estimateRunCost !== 'function') {
        throw new Error('omnimux-workflow cost estimator seam is unavailable')
      }
      const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
      return workflowSeam.estimateRunCost(args, exec)
    },
  })
  mountTweetWriter(ctx, {
    hub,
    siteBaseUrl,
    resolveApiKey: (options) => resolveOfficialApiKey(options),
  })
}
