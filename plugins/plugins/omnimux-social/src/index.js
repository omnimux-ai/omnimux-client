import { createLoginFlowManager } from './accounts/login-flow.js'
import { createProbeStateStore, resetLoginProbeBackoff } from './accounts/login-probe.js'
import { createMcpBrowserPermissionGuard } from './accounts/permission.js'
import { createAccountsStore } from './accounts/store.js'
import { createAnalyticsCollectorRegistry } from './analytics/collectors/registry.js'
import { createDirectTransportRegistry } from './analytics/direct-http.js'
import { createAnalyticsService } from './analytics/service.js'
import { createAnalyticsStore } from './analytics/store.js'
import { createTargetDataCollector } from './analytics/target-collector.js'
import {
  DEVICE_DRIVER_BACKENDS,
  DEVICE_OS_LIST,
  DEVICE_PROVIDERS,
  DEVICE_TRANSPORTS,
  PLUGIN_ID,
  PUBLISH_ACTIONS,
  PUBLISH_VISIBILITIES,
  RISK_PRESET_IDS,
  RUNTIME_KINDS,
  SOCIAL_TOOL_NAMES,
  SUPPORTED_PLATFORMS,
} from './constants.js'
import { createDeviceDriverRouter } from './devices/driver-router.js'
import { createIosDeviceDriver } from './devices/ios-driver.js'
import { createIphoneControlAdapter } from './devices/iphone-control-adapter.js'
import { createIphoneControlIpc } from './devices/iphone-control-ipc.js'
import { createIphoneControlRegistry } from './devices/iphone-control-registry.js'
import { createDeviceLeaseManager } from './devices/lease-manager.js'
import { createDevicesStore } from './devices/store.js'
import { createSocialDispatcher } from './dispatcher.js'
import { createConfigStore } from './engine/config-store.js'
import { createInstaller } from './engine/installer.js'
import { createIpcClient } from './engine/ipc-client.js'
import { createMcpBridge } from './engine/mcp-bridge.js'
import { createSocialNotifier } from './engine/notifier.js'
import { createPiBrowseDriver } from './engine/pibrowse-driver.js'
import { resolveAgentBinary } from './engine/platform.js'
import { createProgressHub } from './engine/progress-hub.js'
import { createResidentSessionPool } from './engine/resident-session-pool.js'
import { createSidecarSupervisor } from './engine/sidecar.js'
import { createSocialAutomationSubsystem } from './automation/index.js'
import { createTeamClient } from './engine/team-client.js'
import { SocialError } from './errors.js'
import { registerSocialRoutes } from './http-routes.js'
import { resolveSocialPaths } from './paths.js'
import { createMediaStore } from './publish/media-store.js'
import { createPublishOrchestrator } from './publish/orchestrator.js'
import { createPublishScheduler } from './publish/publish-scheduler.js'
import { createPublishRecordsStore } from './publish/records-store.js'
import { redactAny, redactLogLine, toLosslessJson } from './redact.js'
import { createRiskController } from './risk/controller.js'
import { createOfficialSocialService } from './official/service.js'
import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, createManagedMediaDirProvider, objectParams } from '../lib/host-kit.js'
import { join } from 'node:path'

export const name = PLUGIN_ID
export const inject = ['tools']
export { SOCIAL_TOOL_NAMES }

const SOCIAL_SYSTEM_PROMPT = `Workspace includes OmniMux Social Ops (omnimux-social) for managing multi-platform social accounts across isolated fingerprint browsers and local iOS devices (USB/Wi-Fi WDA), static anti-association checks, dynamic risk controls, browser-safe and device-assisted publishing, local device automation scripts and self-built scheduled plans (social_auto_scripts, social_auto_plans, social_auto_runs, social_auto_dicts; zero LLM calls on scheduler ticks), 10-platform local in-browser analytics collection (social_analytics), read-only external target profile/post collection (social_data_collect), and isolated fingerprint browser runtimes (mcp__omnimux-social-browser__fury_*). Newly created accounts default to AI-enabled (agent_usable: true); when the owner disables agent_usable in the UI, all social_* and mcp__omnimux-social-browser__fury_* operations on that account, its bound browser profile, or bound device are denied until re-enabled in the UI. Use social_* tools for accounts, local iOS devices (social_devices_manage), consistency checks, staged publishing workflows, local automation scripts/plans/dicts/runs (always confirm before actual run, cancel, or delete), local browser analytics/sync, read-only target profile/post collection, risk queries/recovery probes, browser runtime/proxy/extension control, and encrypted team sync; never request or modify agent_usable or manualOverride (UI owner only), never attempt to bypass CAPTCHA/verification challenges, never blindly retry uncertain publish tasks, and never expose secrets.`

export function apply(ctx, config = {}) {
  const paths = resolveSocialPaths({
    home: config.home,
    dshHome: config.dshHome,
    rootDir: config.rootDir,
    socketPath: config.socketPath,
    socketDir: config.socketDir,
    platform: config.platform,
  })

  const configStore = createConfigStore({ configFile: paths.configFile, logger: ctx.logger })
  const ipcClient = createIpcClient({
    socketPath: paths.socketPath,
    defaultTimeoutMs: config.ipcTimeoutMs ?? 15_000,
    platform: config.platform,
    uid: config.uid,
    lstatImpl: config.lstatImpl,
    logger: ctx.logger,
  })
  const installer = createInstaller({
    paths,
    configStore,
    platform: config.platform,
    arch: config.arch,
    fetchImpl: config.fetchImpl,
    downloadFileImpl: config.downloadFileImpl,
    execFileImpl: config.execFileImpl,
    logger: ctx.logger,
  })
  const sidecar = createSidecarSupervisor({
    paths,
    configStore,
    ipcClient,
    spawnImpl: config.spawnImpl,
    platform: config.platform,
    home: config.home,
    uid: config.uid,
    lstatImpl: config.lstatImpl,
    startupTimeoutMs: config.startupTimeoutMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    standaloneCandidates: config.standaloneCandidates,
    legacyAgentCandidates: config.legacyAgentCandidates,
    legacyCoreRoots: config.legacyCoreRoots,
    standaloneCoreRoots: config.standaloneCoreRoots,
    logger: ctx.logger,
  })

  let currentMcpManager = null
  const mcpBridge = createMcpBridge({
    paths,
    configStore,
    platform: config.platform,
    home: config.home,
    uid: config.uid,
    lstatImpl: config.lstatImpl,
    standaloneCandidates: config.standaloneCandidates,
    legacyAgentCandidates: config.legacyAgentCandidates,
    legacyCoreRoots: config.legacyCoreRoots,
    standaloneCoreRoots: config.standaloneCoreRoots,
    logger: ctx.logger,
    getMcpManager: () => currentMcpManager ?? ctx.get?.('mcpManager') ?? ctx.mcpManager ?? null,
    getToolsService: () => ctx.tools ?? ctx.get?.('tools') ?? null,
    mcpArgs: config.mcpArgs,
  })

  const teamClient = createTeamClient({
    paths,
    configStore,
    ipcClient,
    ensureSidecarRunning: () => sidecar.ensureRunning(),
    getSidecarGeneration: () => sidecar.getStatus().generation,
    onSidecarOffline: (msg, offlineOpts) => sidecar.markOffline(msg, offlineOpts),
    fetchImpl: config.fetchImpl,
    kdfOpts: config.kdfOpts,
    logger: ctx.logger,
  })

  const driver = config.driver ?? createPiBrowseDriver({
    paths,
    configStore,
    ipcClient,
    installer,
    sidecar,
    mcpBridge,
    platform: config.platform,
    arch: config.arch,
    home: config.home,
    uid: config.uid,
    widevineProbeOpts: config.widevineProbeOpts,
    standaloneCandidates: config.standaloneCandidates,
    legacyAgentCandidates: config.legacyAgentCandidates,
    legacyCoreRoots: config.legacyCoreRoots,
    standaloneCoreRoots: config.standaloneCoreRoots,
    autoInstallOnDemand: config.autoInstallOnDemand,
    logger: ctx.logger,
  })

  const devicesStore = config.devicesStore ?? createDevicesStore({ devicesFile: paths.devicesFile, logger: ctx.logger })
  let deviceDriver
  if (config.deviceDriver) {
    deviceDriver = config.deviceDriver
  } else {
    const deviceLeaseManager = createDeviceLeaseManager()
    const wdaDriver = createIosDeviceDriver({
      devicesStore,
      platform: config.platform,
      execFileImpl: config.execFileImpl,
      spawnImpl: config.spawnImpl,
      fetchImpl: config.fetchImpl,
      lookupImpl: config.lookupImpl,
      wdaClientFactory: config.wdaClientFactory,
      leaseManager: deviceLeaseManager,
      logger: ctx.logger,
    })
    const iphoneControlIpc = config.iphoneControlIpc ?? createIphoneControlIpc({
      platform: config.platform,
      uid: config.uid,
      home: config.home,
      env: config.env,
      lstatImpl: config.lstatImpl,
    })
    const iphoneControlRegistry = config.iphoneControlRegistry ?? createIphoneControlRegistry({
      configStore,
      ipc: iphoneControlIpc,
      env: config.env,
      home: config.home,
      platform: config.platform,
      uid: config.uid,
      lstatImpl: config.lstatImpl,
      execFileImpl: config.execFileImpl,
      logger: ctx.logger,
    })
    const iphoneControlAdapter = createIphoneControlAdapter({
      devicesStore,
      registry: iphoneControlRegistry,
      ipc: iphoneControlIpc,
      platform: config.platform,
      execFileImpl: config.execFileImpl,
      wdaClientFactory: config.wdaClientFactory,
      logger: ctx.logger,
    })
    deviceDriver = createDeviceDriverRouter({
      devicesStore,
      configStore,
      wdaDriver,
      iphoneControlAdapter,
      leaseManager: deviceLeaseManager,
      logger: ctx.logger,
    })
  }

  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile, logger: ctx.logger })
  const officialService = config.officialService ?? createOfficialSocialService({
    getOfficialSeam: () => ctx.get?.('omnimuxOfficialSocial') ?? null,
    logger: ctx.logger,
  })
  const probeStateStore = config.probeStateStore ?? createProbeStateStore({
    probeStateFile: paths.probeStateFile,
    logger: ctx.logger,
  })
  const loginFlow = config.loginFlow ?? createLoginFlowManager({
    driver,
    deviceDriver,
    devicesStore,
    accountsStore,
    probeStateStore,
    logger: ctx.logger,
  })
  const riskController = config.riskController ?? createRiskController({ paths, logger: ctx.logger })
  const analyticsStore = config.analyticsStore ?? createAnalyticsStore({ paths, logger: ctx.logger })
  const analyticsCollectors = config.analyticsCollectors ?? createAnalyticsCollectorRegistry()
  const directRegistry = config.directRegistry ?? createDirectTransportRegistry({
    fetchImpl: config.fetchImpl,
    logger: ctx.logger,
  })
  const progressHub = config.progressHub ?? createProgressHub({ logger: ctx.logger })
  const sessionPool = config.sessionPool ?? createResidentSessionPool({
    driver,
    configStore,
    logger: ctx.logger,
    resolvedAutoWindowStrategy: 'minimized',
  })
  const notifier = config.notifier ?? createSocialNotifier({
    configStore,
    receiptsFile: paths.notificationReceiptsFile,
    logger: ctx.logger,
  })
  const analyticsService = config.analyticsService ?? createAnalyticsService({
    accountsStore,
    driver,
    riskController,
    analyticsStore,
    collectors: analyticsCollectors,
    sessionPool,
    directRegistry,
    configStore,
    progressHub,
    notifier,
    logger: ctx.logger,
  })
  const targetCollector = config.targetCollector ?? createTargetDataCollector({
    accountsStore,
    driver,
    riskController,
    collectors: analyticsCollectors,
    sessionPool,
    directRegistry,
    configStore,
    notifier,
    logger: ctx.logger,
  })
  const mediaStore = config.mediaStore ?? createMediaStore({ paths, getMediaResolver: () => ctx.get?.('mediaResolver') })
  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const provider = createManagedMediaDirProvider({
      scope: 'social-media',
      buckets: { objects: join(paths.mediaDir, 'objects'), evidence: join(paths.mediaDir, 'evidence') },
      bucketField: 'bucket',
    })
    const mount = () => resolver.registerProvider(provider)
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-social: media resolver provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountMediaProvider)
  else mountMediaProvider(ctx)

  const publishRecordsStore = config.publishRecordsStore ?? createPublishRecordsStore({ paths })
  let publishScheduler = null
  const publishOrchestrator = createPublishOrchestrator({
    accountsStore,
    officialService,
    devicesStore,
    driver,
    deviceDriver,
    mediaStore,
    recordsStore: publishRecordsStore,
    riskController,
    sessionPool,
    configStore,
    progressHub,
    getAssetLibraryService: () => ctx.get?.('assetLibrary') ?? null,
    onPublishedAccount: ({ accountId }) => analyticsService.schedulePostPublishRefresh({ accountId }),
    notifier,
    getScheduler: () => publishScheduler,
    getHubEvents: () => ctx.get?.('hubEvents'),
    logger: ctx.logger,
  })
  publishScheduler = config.publishScheduler ?? createPublishScheduler({
    recordsStore: publishRecordsStore,
    executeTask: ({ recordId, taskId }) =>
      publishOrchestrator.executeClaimedScheduledTask({ recordId, taskId, caller: 'ui' }),
    notifier,
    logger: ctx.logger,
  })
  let disposed = false
  const automation =
    config.automation ??
    createSocialAutomationSubsystem({
      paths,
      accountsStore,
      devicesStore,
      deviceDriver,
      riskController,
      progressHub,
      logger: ctx.logger,
      maxTimerSliceMs: config.automationMaxTimerSliceMs,
    })
  Promise.resolve()
    .then(async () => {
      await publishOrchestrator.reconcileOrphanedTasks()
      if (!disposed) {
        await publishScheduler.start()
        await automation.start()
      }
    })
    .catch((err) => {
      ctx.logger?.warn?.('omnimux-social: startup reconciliation warning', {
        error: redactLogLine(err instanceof Error ? err.message : String(err)),
      })
    })
  const dispatcher = createSocialDispatcher({
    driver,
    devicesStore,
    deviceDriver,
    accountsStore,
    officialService,
    loginFlow,
    teamClient,
    configStore,
    riskController,
    probeStateStore,
    publishOrchestrator,
    automation,
    analyticsService,
    targetCollector,
    sessionPool,
    directRegistry,
    progressHub,
    notifier,
    logger: ctx.logger,
  })

  if (typeof ctx.provide === 'function') {
    ctx.provide('omnimuxSocial', Object.freeze({
      listAccounts: (filter = {}) => dispatcher.listAccounts(filter),
      listDevices: (filter = {}) => dispatcher.manageDevices({ ...filter, action: 'list' }, { caller: 'agent' }),
      manageDevices: (args = {}) => dispatcher.manageDevices(args, { caller: 'agent' }),
      checkConsistency: (args = {}) => dispatcher.checkConsistency(args),
      getRiskOverview: () => dispatcher.getRiskOverview(),
      listPublishRecords: (query = {}) => dispatcher.listPublishRecords(query),
      managePublish: (args = {}) => dispatcher.managePublish(args, { caller: 'agent' }),
      getAnalyticsDashboard: (query = {}) => dispatcher.getAnalyticsDashboard(query),
      syncAnalytics: (args = {}) => dispatcher.syncAnalytics(args, { caller: 'agent' }),
      getDataCollectionCapabilities: () => dispatcher.getDataCollectionCapabilities(),
      collectProfile: (args = {}) => dispatcher.collectProfile(args, { caller: 'agent' }),
      collectPost: (args = {}) => dispatcher.collectPost(args, { caller: 'agent' }),
      manageAutoScripts: (args = {}) => dispatcher.manageAutoScripts(args, { caller: 'agent' }),
      manageAutoPlans: (args = {}) => dispatcher.manageAutoPlans(args, { caller: 'agent' }),
      manageAutoRuns: (args = {}) => dispatcher.manageAutoRuns(args, { caller: 'agent' }),
      manageAutoDicts: (args = {}) => dispatcher.manageAutoDicts(args, { caller: 'agent' }),
    }))
  }

  const mcpPermissionGuard = createMcpBrowserPermissionGuard({
    accountsStore,
    driver,
    logger: ctx.logger,
  })
  const offMcpPreExecute = typeof ctx.on === 'function'
    ? ctx.on(
        'tools/pre-execute',
        async (exec, next) => {
          const decision = await mcpPermissionGuard.evaluatePreExecute(exec)
          if (decision) return decision
          return next()
        },
        { prepend: true },
      )
    : () => {}

  // Fix #1: honor config.autoStartSidecar asynchronously with dispose guard and sync MCP
  const autoStartPromise = Promise.resolve().then(async () => {
    const cfg = await configStore.load()
    if (disposed) return { skipped: true, reason: 'disposed' }
    if (cfg.localMatrixEnabled === false) return { skipped: true, reason: 'official-clean-mode' }
    if (cfg.autoStartSidecar !== true && config.autoStartSidecar !== true) return { skipped: true }
    const agent = await resolveAgentBinary({
      paths,
      config: cfg,
      platform: config.platform,
      standaloneCandidates: config.standaloneCandidates,
      legacyAgentCandidates: config.legacyAgentCandidates,
      uid: config.uid,
    })
    if (disposed) return { skipped: true, reason: 'disposed' }
    if (!agent.installed || !agent.path) return { skipped: true, reason: 'agent-missing' }
    await sidecar.start()
    if (disposed) return { skipped: true, reason: 'disposed' }
    await mcpBridge.sync({ force: false }).catch((syncErr) => {
      ctx.logger?.warn?.('omnimux-social: autoStartSidecar mcp sync warning', {
        error: redactLogLine(syncErr instanceof Error ? syncErr.message : String(syncErr)),
      })
    })
    return { started: true }
  }).catch((err) => {
    ctx.logger?.warn?.('omnimux-social: autoStartSidecar startup attempt failed', {
      error: redactLogLine(err instanceof Error ? err.message : String(err)),
    })
    return { started: false, error: err instanceof Error ? err.message : String(err) }
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(
      () => () => {
        disposed = true
        try { offMcpPreExecute?.() } catch {}
        void Promise.resolve(publishScheduler.dispose())
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: publishScheduler dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(publishOrchestrator.dispose({ waitMs: 1000 })))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: publishOrchestrator dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(loginFlow.dispose()))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: loginFlow dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(sessionPool.dispose()))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: sessionPool dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(driver.dispose()))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: driver dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(automation.dispose({ waitMs: 1000 })))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: automation dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .then(() => Promise.resolve(deviceDriver.dispose()))
          .catch((err) => {
            ctx.logger?.warn?.('omnimux-social: deviceDriver dispose failed', {
              error: redactLogLine(err instanceof Error ? err.message : String(err)),
            })
          })
          .finally(() => {
            resetLoginProbeBackoff()
            progressHub.dispose()
            void teamClient.dispose().catch((err) => {
              ctx.logger?.warn?.('omnimux-social: teamClient dispose failed', {
                error: redactLogLine(err instanceof Error ? err.message : String(err)),
              })
            })
          })
      },
      'omnimux-social: lifecycle',
    )
  }

  const mountHttp = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const mount = () => registerSocialRoutes(webServer, dispatcher, ctx.logger, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-social: http routes')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mountHttp)
  else mountHttp(ctx)

  const mountMcp = (mcpCtx) => {
    const manager = mcpCtx.mcpManager ?? mcpCtx.get?.('mcpManager')
    if (!manager || typeof manager.register !== 'function') return
    currentMcpManager = manager
    if (typeof mcpCtx.on === 'function') {
      const offStatus = mcpCtx.on('mcp-manager/status', (serverName, status) => {
        mcpBridge.handleManagerStatusEvent(serverName, status)
      })
      if (typeof mcpCtx.effect === 'function') {
        mcpCtx.effect(() => () => {
          offStatus?.()
          mcpBridge.dispose()
          if (currentMcpManager === manager) currentMcpManager = null
        }, 'omnimux-social: mcp bridge')
      }
    } else if (typeof mcpCtx.effect === 'function') {
      mcpCtx.effect(() => () => {
        mcpBridge.dispose()
        if (currentMcpManager === manager) currentMcpManager = null
      }, 'omnimux-social: mcp bridge')
    }
    if (config.autoRegisterMcp !== false) {
      void mcpBridge.sync({ force: false }).catch((err) => {
        ctx.logger?.warn?.('omnimux-social: initial mcpBridge sync failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mcpManager'], mountMcp)
  else mountMcp(ctx)

  const mountPrompt = (promptCtx) => {
    const promptService = promptCtx.systemPrompt ?? promptCtx.get?.('systemPrompt')
    if (!promptService || typeof promptService.section !== 'function') return
    const register = () =>
      promptService.section({
        name: 'social:ops',
        order: 74,
        text: createDomainGatedPromptText(promptCtx, 'social_ops', SOCIAL_SYSTEM_PROMPT),
      })
    if (typeof promptCtx.effect === 'function') promptCtx.effect(register, 'social:ops')
    else register()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], mountPrompt)
  else mountPrompt(ctx)

  async function safeTool(fn, args) {
    try {
      return toLosslessJson(await fn(args || {}))
    } catch (err) {
      const code = err instanceof SocialError ? err.code : 'internal'
      const message = redactLogLine(err instanceof Error ? err.message : String(err))
      const details = err instanceof SocialError && err.details ? redactAny(err.details) : undefined
      ctx.logger?.warn?.('omnimux-social: tool execution returned error', { code, message })
      return toLosslessJson({ ok: false, error: code, message, ...(details ? { details } : {}) })
    }
  }

  ctx.tools.register({
    name: 'social_accounts_list',
    description: 'Query managed social accounts, bound browser profile IDs, proxy exits, login states, and consistency ratings.',
    parameters: objectParams({
      platform: {
        type: 'string',
        enum: [...SUPPORTED_PLATFORMS],
        description: 'Optional platform filter',
      },
      group: { type: 'string', description: 'Optional group filter' },
      status: { type: 'string', enum: ['active', 'paused', 'archived'], description: 'Account lifecycle status filter' },
      runtimeKind: { type: 'string', enum: [...RUNTIME_KINDS], description: 'Filter by execution channel (browser or device)' },
      deviceId: { type: 'string', description: 'Filter by bound local iOS device ID' },
      agentUsable: { type: 'boolean', description: 'Filter by owner-granted AI usability' },
      search: { type: 'string', description: 'Match handle or group substring' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.listAccounts(a), args),
  })

  ctx.tools.register({
    name: 'social_accounts_manage',
    description: 'Manage social accounts across browser profiles and local iOS devices (login, launch, probe, proxy check, archive, batch, delete with confirm: true).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'create',
          'update',
          'bind_profile',
          'launch_browser',
          'launch_environment',
          'stop_browser',
          'stop_environment',
          'probe_login',
          'check_network',
          'batch',
          'start_login',
          'confirm_device_login',
          'login_status',
          'cancel_login',
          'archive',
          'restore',
          'delete',
        ],
        description: 'Action',
      },
      accountId: { type: 'string' },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target IDs for batch (1-100)',
      },
      batchAction: {
        type: 'string',
        enum: [
          'launch_browser',
          'stop_browser',
          'check_network',
          'probe_login',
          'check_consistency',
          'archive',
          'restore',
          'delete',
        ],
        description: 'Operation when action=batch',
      },
      sessionId: { type: 'string', description: 'Login session ID' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS] },
      handle: { type: 'string' },
      displayName: { type: 'string' },
      group: { type: 'string' },
      runtimeKind: { type: 'string', enum: [...RUNTIME_KINDS] },
      deviceId: { type: 'string', description: 'Bound iOS device ID' },
      deviceProvider: { type: 'string', enum: [...DEVICE_PROVIDERS], description: 'local supported' },
      deviceOs: { type: 'string', enum: [...DEVICE_OS_LIST] },
      forceSwitch: { type: 'boolean', description: 'Take over device lease' },
      bundleId: { type: 'string', description: 'iOS bundle ID override' },
      profileId: { type: 'string' },
      proxyId: { type: 'string' },
      status: { type: 'string', enum: ['active', 'paused', 'archived'] },
      notes: { type: 'string' },
      url: { type: 'string', description: 'Initial http(s) URL for launch_browser' },
      cdp: { type: 'boolean', description: 'Enable CDP (default true)' },
      forceReauth: { type: 'boolean', description: 'Clear cookies before login' },
      silentProbe: { type: 'boolean', description: 'Read-only silent probe' },
      force: { type: 'boolean', description: 'Bypass probe backoff' },
      autoClose: { type: 'boolean', description: 'Stop browser after login (default true)' },
      timeoutSeconds: { type: 'number', description: 'Login timeout (default 300s)' },
      autoCreateProfile: { type: 'boolean', description: 'Auto-provision 1:1 profile on create (default true)' },
      deleteProfile: { type: 'boolean', description: 'Delete exclusive profile on account delete (default true)' },
      createProfile: { type: 'boolean', description: 'Create profile when binding' },
      profileName: { type: 'string' },
      confirm: { type: 'boolean', description: 'Required true for delete' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAccount(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_consistency_check',
    description: 'Statically evaluate timezone/language alignment with proxy country and detect shared-IP collisions across same-platform accounts.',
    parameters: objectParams({
      accountId: { type: 'string', description: 'Optional account ID; checks entire matrix when omitted' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.checkConsistency(a), args),
  })

  ctx.tools.register({
    name: 'social_runtime_status',
    description: 'Inspect isolated browser driver compatibility, sidecar state, Chromium Core, Widevine status, MCP tools, and team sync summary.',
    parameters: objectParams({}),
    output: jsonOut,
    execute: (args) => safeTool(() => dispatcher.getOverview(), args),
  })

  ctx.tools.register({
    name: 'social_runtime_manage',
    description: 'Manage sidecar lifecycle, diagnostics, installs, browser profiles, personas, dry-run preview/overrides, proxies (parse/import/check/sniff/rotate), blocklists, extensions, mirror, and browser quick warmup/multi-day farms (confirm: true for deletes/purge/clear_cache/warm_start/farm_create; farm_pause and farm_delete are UI-only owner actions).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'ensure_ready', 'start', 'stop', 'restart', 'diagnostics', 'install_agent', 'install_core', 'cancel_install', 'reuse_standalone', 'clear_cache',
          'probe_mcp', 'reconnect_mcp', 'list_profiles', 'list_personas', 'suggest_persona', 'preview_profile', 'upsert_profile', 'batch_profiles', 'launch_profile', 'stop_profile',
          'clone_profile', 'rerandomize', 'reset_fingerprint', 'trash_profile', 'trash_list', 'restore_profile', 'purge',
          'detect_suite', 'list_proxies', 'upsert_proxy', 'parse_proxies', 'import_proxies', 'check_proxy', 'diagnose_proxy', 'sniff_proxy', 'rotate_proxy',
          'delete_proxy', 'list_blocklists', 'get_blocklist', 'save_blocklist', 'bind_blocklist', 'delete_blocklist',
          'list_extensions', 'install_extension', 'remove_extension', 'mirror_status', 'mirror_start', 'mirror_stop',
          'release_sessions', 'warm_defaults', 'warm_status', 'warm_start', 'warm_stop', 'warm_clear',
          'farm_list', 'farm_create', 'farm_pause', 'farm_delete',
        ],
        description: 'Action',
      },
      autoInstall: { type: 'boolean', description: 'Auto-install missing agent/Core' },
      force: { type: 'boolean', description: 'Override manual stop guard' },
      requireCore: { type: 'boolean', description: 'Require Chromium Core (default true)' },
      id: { type: 'string' },
      profileId: { type: 'string' },
      proxyId: { type: 'string' },
      personaId: { type: 'string' },
      persona_id: { type: 'string' },
      proxy_id: { type: 'string' },
      project_id: { type: 'string' },
      name: { type: 'string' },
      query: { type: 'string' },
      prefix: { type: 'string' },
      namePrefix: { type: 'string' },
      count: { type: 'number' },
      cdp: { type: 'boolean' },
      stopProfiles: { type: 'boolean' },
      target: { type: 'string', enum: ['agent', 'core', 'all'] },
      kind: { type: 'string', description: 'Proxy scheme or extension kind' },
      host: { type: 'string' },
      port: { type: 'number' },
      username: { type: 'string' },
      password: { type: 'string' },
      url: { type: 'string' },
      urls: { type: 'array', items: { type: 'string' }, description: 'Public http(s) warmup/farm URLs' },
      checker_url: { type: 'string' },
      rotate_url: { type: 'string' },
      text: { type: 'string' },
      lines: { type: 'array', items: { type: 'string' } },
      allowDuplicates: { type: 'boolean', description: 'Allow importing proxies matching existing pool entries' },
      geoipPath: { type: 'string' },
      content: { type: 'string' },
      blocklists: { type: 'array', items: { type: 'string' } },
      source: { type: 'string', description: '.crx path or store ID' },
      extensionId: { type: 'string' },
      profileIds: { type: 'array', items: { type: 'string' } },
      sourceProfileId: { type: 'string', description: 'Mirror leader profile ID' },
      targetProfileIds: { type: 'array', items: { type: 'string' }, description: 'Mirror follower IDs' },
      typing: { type: 'boolean', description: 'Mirror keyboard events' },
      detectUrl: { type: 'string' },
      start_url: { type: 'string' },
      start_urls: { type: 'array', items: { type: 'string' } },
      allow_no_proxy: { type: 'boolean' },
      notes: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      timezone: { type: 'string' },
      languages: { type: 'array', items: { type: 'string' } },
      overrides: { type: 'object', description: 'Allowlisted profile fingerprint overrides' },
      isNew: { type: 'boolean', description: 'Preview as newly created profile' },
      fpSeed: { type: 'number', description: 'Preview fingerprint seed' },
      dwellSeconds: { type: 'array', items: { type: 'number' }, description: '[min, max] dwell seconds (3..120)' },
      followLink: { type: 'boolean', description: 'Follow one same-site link during warmup' },
      closeAfter: { type: 'boolean', description: 'Close browser after quick warmup completes' },
      farmId: { type: 'string', description: 'Warmup farm ID' },
      days: { type: 'number', description: 'Farm duration in days (1..90)' },
      sitesPerDay: { type: 'array', items: { type: 'number' }, description: '[min, max] sites per day' },
      hours: { type: 'array', items: { type: 'number' }, description: '[from, to] active hours in profile timezone' },
      atOnce: { type: 'number', description: 'Max concurrent farm browsers (1..6)' },
      paused: { type: 'boolean', description: 'Pause state for farm_pause' },
      confirm: { type: 'boolean', description: 'Required true for clear_cache, purge, delete_proxy, delete_blocklist, remove_extension, warm_start, farm_create, farm_delete' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageRuntime(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_devices_manage',
    description: 'Manage local iOS USB/Wi-Fi devices: discover, probe, connect, diagnose, maintenance, observe, remote_action, batch_actions, import_media, remove (confirm: true).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'list',
          'get',
          'discover',
          'probe',
          'register',
          'upsert',
          'update',
          'connect',
          'disconnect',
          'health',
          'diagnose',
          'events',
          'set_maintenance',
          'release_lease',
          'launch_app',
          'remote_action',
          'observe',
          'batch_actions',
          'import_media',
          'batch',
          'batch_health',
          'remove',
        ],
        description: 'Action',
      },
      deviceId: { type: 'string' },
      id: { type: 'string', description: 'Alias of deviceId' },
      deviceIds: { type: 'array', items: { type: 'string' } },
      operation: {
        type: 'string',
        enum: ['health', 'wake', 'home', 'update_meta', 'set_maintenance', 'disconnect', 'remove'],
        description: 'Operation when action=batch',
      },
      provider: { type: 'string', enum: [...DEVICE_PROVIDERS], description: 'local supported' },
      driverBackend: { type: 'string', enum: [...DEVICE_DRIVER_BACKENDS], description: 'Local iOS driver backend (auto, iphone_control, wda_direct)' },
      os: { type: 'string', enum: [...DEVICE_OS_LIST] },
      transport: { type: 'string', enum: [...DEVICE_TRANSPORTS] },
      udid: { type: 'string' },
      coreDeviceId: { type: 'string' },
      name: { type: 'string' },
      model: { type: 'string' },
      osVersion: { type: 'string' },
      host: { type: 'string', description: 'LAN IPv4 or .local host' },
      wdaPort: { type: 'number', description: 'WDA port (default 8100)' },
      mjpegPort: { type: 'number', description: 'MJPEG port (default 9100)' },
      group: { type: 'string' },
      networkNote: { type: 'string' },
      exitTag: { type: 'string' },
      maintenance: { type: 'boolean' },
      reason: { type: 'string' },
      limit: { type: 'number', description: 'Max events (<=50)' },
      async: { type: 'boolean' },
      autoConnect: { type: 'boolean', description: 'Probe after register (default true)' },
      accountId: { type: 'string' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS] },
      bundleId: { type: 'string' },
      remoteAction: {
        type: 'string',
        enum: ['tap', 'swipe', 'type', 'enter', 'pasteboard', 'home', 'wake', 'unlock', 'active_app', 'source', 'screen_info'],
      },
      elementIndex: { type: 'number', description: '1-based index from observe' },
      observationId: { type: 'string' },
      includeImage: { type: 'boolean' },
      compressImage: { type: 'boolean' },
      maxElements: { type: 'number', description: '1-500 (default 200)' },
      imageQuality: { type: 'number', description: 'JPEG 20-90 (default 55)' },
      actions: {
        type: 'array',
        items: { type: 'object' },
        description: 'Steps for batch_actions',
      },
      observeAfter: { type: 'boolean' },
      humanize: { type: 'boolean' },
      maxTapsTogether: { type: 'number', description: '1-20 (default 8)' },
      x: { type: 'number' },
      y: { type: 'number' },
      startX: { type: 'number' },
      startY: { type: 'number' },
      endX: { type: 'number' },
      endY: { type: 'number' },
      durationMs: { type: 'number' },
      text: { type: 'string' },
      mediaHash: { type: 'string', description: '64-hex SHA-256' },
      detachAccounts: { type: 'boolean' },
      confirm: { type: 'boolean', description: 'Required true for remove' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageDevices(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_team_sync',
    description: 'Operate E2EE Team Server projects, members, distributed profile locks, local uploads, audit logs, or disconnect (confirm: true).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'status', 'probe', 'list_projects', 'create_project', 'list_profiles', 'list_members',
          'launch_profile', 'stop_profile', 'share_local_profile', 'audit_logs', 'disconnect',
        ],
        description: 'Team Server E2EE operation',
      },
      serverUrl: { type: 'string', description: 'Team Server URL when probing' },
      projectId: { type: 'string', description: 'Project ID filter or target' },
      profileId: { type: 'string', description: 'Synced profile ID' },
      localProfileId: { type: 'string', description: 'Local profile ID for upload' },
      name: { type: 'string', description: 'Project or profile name' },
      force: { type: 'boolean', description: 'Force takeover lock on launch_profile' },
      limit: { type: 'number', description: 'Audit log page size (1-200)' },
      confirm: { type: 'boolean', description: 'Required true when action=disconnect' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageTeamSync(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_publish_manage',
    description: 'Manage publish drafts across 10 platforms, stage media by SHA-256, run publish_now, schedule_publish, or reschedule (confirm: true), pause/resume schedules, open post manager, cancel/retry tasks, or resolve uncertain records.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'list',
          'get',
          'stage_media',
          'create_draft',
          'preflight',
          'inject',
          'confirm_publish',
          'publish_now',
          'schedule_publish',
          'reschedule',
          'emergency_pause',
          'resume_paused',
          'open_post_manager',
          'cancel_task',
          'retry_task',
          'resolve_uncertain',
          'clear_stats',
          'clear_records',
          'delete',
        ],
        description: 'Action',
      },
      recordId: { type: 'string' },
      taskId: { type: 'string' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS] },
      status: { type: 'string' },
      title: { type: 'string' },
      caption: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      mode: { type: 'string', enum: ['video', 'image', 'text'] },
      publishAction: { type: 'string', enum: [...PUBLISH_ACTIONS], description: 'publish directly or save to creator draft' },
      scope: { type: 'string', enum: ['finished', 'failed', 'all_removable'], description: 'Cleanup scope for clear_records' },
      visibility: { type: 'string', enum: [...PUBLISH_VISIBILITIES] },
      headless: { type: 'boolean' },
      autoClose: { type: 'boolean' },
      async: { type: 'boolean', description: 'Queue in background (default false for tool calls)' },
      accountId: { type: 'string' },
      accountIds: { type: 'array', items: { type: 'string' } },
      sourcePath: { type: 'string', description: 'Local path for stage_media' },
      cloudAssetId: { type: 'string', description: 'Cloud catalog asset ID for stage_media' },
      revision: { type: 'string' },
      variant: { type: 'string' },
      mimeType: { type: 'string' },
      kind: { type: 'string', enum: ['video', 'image'] },
      mediaPaths: { type: 'array', items: { type: 'string' } },
      mediaHashes: { type: 'array', items: { type: 'string' } },
      coverMode: { type: 'string', enum: ['default', 'custom'] },
      coverHash: { type: 'string' },
      coverPath: { type: 'string' },
      resolution: { type: 'string', enum: ['confirmed_published', 'confirmed_not_published'] },
      reason: { type: 'string' },
      publishedUrl: { type: 'string' },
      scheduledAt: { type: 'string', description: 'ISO start datetime for schedule_publish or reschedule' },
      staggerMinutes: { type: 'number', description: 'Stagger interval in minutes between accounts (0-240)' },
      jitterMinutes: { type: 'number', description: 'Positive deterministic jitter window in minutes (0-60)' },
      missedGraceMinutes: { type: 'number', description: 'Offline missed grace window in minutes (default 60)' },
      rescheduleFrom: { type: 'string', description: 'Optional ISO start time when resuming paused tasks' },
      confirm: { type: 'boolean', description: 'Required true for confirm_publish, publish_now, schedule_publish, reschedule, emergency_pause, resume_paused, retry_task, resolve_uncertain, clear_records, delete' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.managePublish(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_risk_manage',
    description: 'Inspect cross-account risk overview, exit-IP purity, collision clusters, breakers and audit logs; switch risk presets (conservative/balanced/high_volume); adjust non-restricted/non-cooling maturity stage; run read-only 0/3->3/3 recovery probes; clear stale IP write locks (confirm: true); enable per-account exit-IP drift lock; or reset profile timezone/languages to follow proxy exit. Unlocking/rebinding an existing exit-IP lock and manualOverride are strictly UI-Only.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['overview', 'apply_preset', 'set_stage', 'run_probe', 'clear_lock', 'set_exit_ip_lock', 'align_locale'],
        description: 'Risk controller action (manualOverride and exit-IP unlock/rebind are UI-Only)',
      },
      preset: { type: 'string', enum: [...RISK_PRESET_IDS], description: 'Target risk quota preset for action=apply_preset' },
      accountId: { type: 'string', description: 'Target account ID' },
      stage: { type: 'string', enum: ['new', 'warming', 'active', 'cooling', 'restricted'], description: 'Target maturity stage for set_stage' },
      exitKey: { type: 'string', description: 'Exit IP or proxy key for clear_lock' },
      enabled: { type: 'boolean', description: 'Enable/disable flag for set_exit_ip_lock (disable is UI-Only)' },
      exitIp: { type: 'string', description: 'Optional verified IP to lock for set_exit_ip_lock' },
      confirm: { type: 'boolean', description: 'Required true when action=clear_lock' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageRisk(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_analytics',
    description: 'Query local 10-platform analytics dashboard, per-work growth history, 2-5 work comparisons, or daily snapshots, or trigger in-browser authenticated CDP collection (no external APIs; honors RiskController circuit breakers and agent_usable).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['dashboard', 'sync', 'works', 'work_history', 'compare_works', 'snapshots'],
        description: 'Local browser analytics action',
      },
      workId: {
        type: 'string',
        description: 'Work record ID (<accountId>::<itemId>) for action=work_history',
      },
      workIds: {
        type: 'array',
        items: { type: 'string' },
        description: '2 to 5 work IDs for action=compare_works',
      },
      timeRange: {
        type: 'string',
        enum: ['7d', '30d', '90d'],
        description: 'Reporting window for dashboard',
      },
      platform: {
        type: 'string',
        description: 'Optional platform filter (10 supported platforms or all)',
      },
      accountId: {
        type: 'string',
        description: 'Single target account ID',
      },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Multiple target account IDs for sync',
      },
      searchQuery: {
        type: 'string',
        description: 'Keyword filter for dashboard or works',
      },
      days: {
        type: 'number',
        description: 'Snapshot window in days (for action=snapshots)',
      },
      limit: {
        type: 'number',
        description: 'Maximum rows for action=works',
      },
      maxScrolls: {
        type: 'number',
        description: 'Scroll pagination budget for in-browser collection (0-8)',
      },
      headless: {
        type: 'boolean',
        description: 'Run isolated browser in silent background mode during sync (default true)',
      },
      autoClose: {
        type: 'boolean',
        description: 'Gracefully stop isolated browser container after sync completes (default true)',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAnalytics(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_data_collect',
    description: 'Collect public external social profile metadata/recent works or single-post details through isolated in-browser CDP (read-only; never mutates local analytics store).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['capabilities', 'collect_profile', 'collect_post', 'transport_matrix'],
        description: 'Target data collection action',
      },
      platform: {
        type: 'string',
        enum: ['tiktok', 'x', 'youtube', 'instagram', 'douyin', 'xhs'],
        description: 'Target social platform',
      },
      handle: {
        type: 'string',
        description: 'Target creator handle for collect_profile',
      },
      externalId: {
        type: 'string',
        description: 'Target creator external ID for collect_profile',
      },
      profileUrl: {
        type: 'string',
        description: 'Target creator profile URL for collect_profile',
      },
      url: {
        type: 'string',
        description: 'Target post/video URL for collect_post',
      },
      accountId: {
        type: 'string',
        description: 'Optional managed account ID to use as the browser carrier',
      },
      limit: {
        type: 'number',
        description: 'Maximum recent posts returned by collect_profile (1-100)',
      },
      maxScrolls: {
        type: 'number',
        description: 'Scroll pagination budget for in-browser collection (0-8)',
      },
      headless: {
        type: 'boolean',
        description: 'Run isolated browser in background mode (default true)',
      },
      autoClose: {
        type: 'boolean',
        description: 'Close cold-started browser container immediately (set true to bypass resident session pool; default keeps warm 30 min)',
      },
      allowAnonymousProfile: {
        type: 'boolean',
        description: 'Allow using dedicated omnimux-data-collector browser profile when no logged-in account is available (default true)',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageDataCollection(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_auto_scripts',
    description: 'List or inspect built-in local automation scripts (e.g. tiktok.warmup) and self-built PlanScheduler runtime telemetry (zero LLM calls on ticks).',
    parameters: objectParams({
      action: {
        type: 'string',
        enum: ['list', 'get', 'status'],
        description: 'Operation: list scripts with status (default), get single script schema, or status telemetry only',
      },
      scriptId: {
        type: 'string',
        description: 'Target script identifier for action=get (e.g. tiktok.warmup)',
      },
      platform: {
        type: 'string',
        description: 'Optional platform filter (e.g. tiktok)',
      },
      targetType: {
        type: 'string',
        enum: ['mobile', 'browser'],
        description: 'Optional runtime target filter',
      },
      tag: {
        type: 'string',
        description: 'Optional script tag filter',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAutoScripts(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_auto_plans',
    description: 'Manage local automation plans (outside ctx.schedule). Requires agent_usable=true on bound accounts; confirm=true for delete or live run_now.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'create', 'update', 'pause', 'resume', 'run_now', 'delete', 'detect_conflicts'],
        description: 'Operation',
      },
      planId: {
        type: 'string',
        description: 'Plan ID',
      },
      name: {
        type: 'string',
        description: 'Plan name',
      },
      scriptId: {
        type: 'string',
        description: 'Script ID',
      },
      targetType: {
        type: 'string',
        enum: ['mobile', 'browser'],
        description: 'Target (mobile | browser)',
      },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Account IDs (1-100, agent_usable=true)',
      },
      params: {
        type: 'object',
        description: 'Script params',
      },
      dictIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Dict IDs',
      },
      schedule: {
        type: 'object',
        description: 'once|daily|weekly|custom_dates, time, timezone, daysOfWeek, dates, runAt',
      },
      stagger: {
        type: 'object',
        description: 'mode: none|fixed|random, fixed/min/maxSeconds (0-86400)',
      },
      status: {
        type: 'string',
        enum: ['all', 'enabled', 'paused', 'completed'],
        description: 'Plan status',
      },
      retryPolicy: {
        type: 'object',
        description: 'maxAutoRetries 0-3, backoffMs 0-300000',
      },
      circuitBreakerThreshold: {
        type: 'number',
        description: 'Auto-pause fail cap (3)',
      },
      reason: {
        type: 'string',
        description: 'Pause reason',
      },
      nextRunAt: {
        type: 'string',
        description: 'ISO time for detect_conflicts',
      },
      windowMinutes: {
        type: 'number',
        description: 'Overlap mins (30)',
      },
      dryRun: {
        type: 'boolean',
        description: 'Preflight only',
      },
      dry_run: {
        type: 'boolean',
        description: 'Alias: dryRun',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Idempotency key',
      },
      confirm: {
        type: 'boolean',
        description: 'true for delete or live run_now',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAutoPlans(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_auto_runs',
    description: 'Run, inspect, cancel, retry (cap 5, err 48000), or resume automation runs. confirm=true for live run/cancel/retry/resume_human_auth; dry_run=true previews.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'detail', 'logs', 'run', 'cancel', 'retry', 'resume_human_auth'],
        description: 'Operation',
      },
      runId: {
        type: 'string',
        description: 'Run ID',
      },
      planId: {
        type: 'string',
        description: 'Plan ID',
      },
      scriptId: {
        type: 'string',
        description: 'Script ID',
      },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Account IDs (agent_usable=true)',
      },
      params: {
        type: 'object',
        description: 'Script params',
      },
      stagger: {
        type: 'object',
        description: 'Batch stagger',
      },
      retryPolicy: {
        type: 'object',
        description: 'maxAutoRetries 0-3',
      },
      status: {
        type: 'string',
        enum: ['all', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_human_auth'],
        description: 'Status filter',
      },
      trigger: {
        type: 'string',
        enum: ['manual', 'schedule', 'retry', 'agent'],
        description: 'Trigger source',
      },
      limit: {
        type: 'number',
        description: 'Page size (1-200)',
      },
      offset: {
        type: 'number',
        description: 'Offset',
      },
      dryRun: {
        type: 'boolean',
        description: 'Preflight only',
      },
      dry_run: {
        type: 'boolean',
        description: 'Alias: dryRun',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Idempotency key',
      },
      confirm: {
        type: 'boolean',
        description: 'true for live run/cancel/retry/resume',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAutoRuns(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_auto_dicts',
    description: 'Manage reusable keyword and copy dictionaries for local automation scripts (enforces unique names, 500-item bound, and prevents deleting dictionaries referenced by active plans).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'create', 'update', 'delete'],
        description: 'Dictionary operation',
      },
      dictId: {
        type: 'string',
        description: 'Dictionary identifier for get/update/delete',
      },
      name: {
        type: 'string',
        description: 'Dictionary name (unique, up to 80 chars)',
      },
      category: {
        type: 'string',
        enum: ['warmup_keyword', 'comment_copy', 'general'],
        description: 'Dictionary category',
      },
      keywords: {
        type: 'array',
        items: { type: 'string' },
        description: 'List of keyword entries (deduplicated, trimmed, max 500)',
      },
      description: {
        type: 'string',
        description: 'Optional dictionary description',
      },
      confirm: {
        type: 'boolean',
        description: 'Required true for action=delete',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAutoDicts(a, { caller: 'agent' }), args),
  })

  return {
    paths,
    configStore,
    ipcClient,
    installer,
    sidecar,
    mcpBridge,
    teamClient,
    driver,
    devicesStore,
    deviceDriver,
    sessionPool,
    directRegistry,
    accountsStore,
    loginFlow,
    riskController,
    analyticsStore,
    analyticsService,
    targetCollector,
    mediaStore,
    publishRecordsStore,
    publishOrchestrator,
    automation,
    dispatcher,
    autoStartPromise,
  }
}
