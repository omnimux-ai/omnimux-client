import { createLoginFlowManager } from './accounts/login-flow.js'
import { resetLoginProbeBackoff } from './accounts/login-probe.js'
import { createMcpBrowserPermissionGuard } from './accounts/permission.js'
import { createAccountsStore } from './accounts/store.js'
import { createAnalyticsCollectorRegistry } from './analytics/collectors/registry.js'
import { createDirectTransportRegistry } from './analytics/direct-http.js'
import { createAnalyticsService } from './analytics/service.js'
import { createAnalyticsStore } from './analytics/store.js'
import { createTargetDataCollector } from './analytics/target-collector.js'
import {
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
import { createIosDeviceDriver } from './devices/ios-driver.js'
import { createDevicesStore } from './devices/store.js'
import { createSocialDispatcher } from './dispatcher.js'
import { createConfigStore } from './engine/config-store.js'
import { createInstaller } from './engine/installer.js'
import { createIpcClient } from './engine/ipc-client.js'
import { createMcpBridge } from './engine/mcp-bridge.js'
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
import { createPublishRecordsStore } from './publish/records-store.js'
import { redactAny, redactLogLine, toLosslessJson } from './redact.js'
import { createRiskController } from './risk/controller.js'
import { JSON_TOOL_OUTPUT as jsonOut, objectParams } from '../lib/host-kit.js'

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
  const deviceDriver = config.deviceDriver ?? createIosDeviceDriver({
    devicesStore,
    platform: config.platform,
    execFileImpl: config.execFileImpl,
    spawnImpl: config.spawnImpl,
    fetchImpl: config.fetchImpl,
    lookupImpl: config.lookupImpl,
    wdaClientFactory: config.wdaClientFactory,
    logger: ctx.logger,
  })

  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile, logger: ctx.logger })
  const loginFlow = config.loginFlow ?? createLoginFlowManager({
    driver,
    deviceDriver,
    devicesStore,
    accountsStore,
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
    logger: ctx.logger,
  })
  const mediaStore = config.mediaStore ?? createMediaStore({ paths })
  const publishRecordsStore = config.publishRecordsStore ?? createPublishRecordsStore({ paths })
  const publishOrchestrator = createPublishOrchestrator({
    accountsStore,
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
      logger: ctx.logger,
      maxTimerSliceMs: config.automationMaxTimerSliceMs,
    })
  Promise.resolve()
    .then(async () => {
      await publishOrchestrator.reconcileOrphanedTasks()
      if (!disposed) {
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
    loginFlow,
    teamClient,
    configStore,
    riskController,
    publishOrchestrator,
    automation,
    analyticsService,
    targetCollector,
    sessionPool,
    directRegistry,
    progressHub,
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
        void Promise.resolve(publishOrchestrator.dispose({ waitMs: 1000 }))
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
        text: SOCIAL_SYSTEM_PROMPT,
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
        description: `Optional platform filter: ${SUPPORTED_PLATFORMS.join(', ')}`,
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
    description: 'Create or edit social accounts across fingerprint browsers and local iOS devices, run interactive login auto-import or device login confirmation, launch windows or iOS apps, probe login, check proxy network, archive/delete with exclusive environment cleanup (confirm: true), or execute batch actions across multiple accounts.',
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
        description: 'Account action to execute',
      },
      accountId: { type: 'string', description: 'Target account ID' },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target account IDs when action=batch (1 to 100 unique IDs)',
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
        description: 'Batch operation when action=batch',
      },
      sessionId: { type: 'string', description: 'Interactive login session ID for login_status, confirm_device_login, or cancel_login' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS], description: 'Target platform' },
      handle: { type: 'string', description: 'Account handle (e.g. @studio)' },
      displayName: { type: 'string', description: 'Display name' },
      group: { type: 'string', description: 'Account group tag' },
      runtimeKind: { type: 'string', enum: [...RUNTIME_KINDS], description: 'Execution environment channel (browser or device)' },
      deviceId: { type: 'string', description: 'Bound local iOS device ID when runtimeKind=device' },
      deviceProvider: { type: 'string', enum: [...DEVICE_PROVIDERS], description: 'Device provider (local supported; cloud reserved and unavailable)' },
      deviceOs: { type: 'string', enum: [...DEVICE_OS_LIST], description: 'Device operating system (ios)' },
      forceSwitch: { type: 'boolean', description: 'Force takeover of an interactive/login device lease held by another account' },
      bundleId: { type: 'string', description: 'Optional iOS bundle ID override when launching a device account' },
      profileId: { type: 'string', description: 'Fingerprint browser profile ID' },
      proxyId: { type: 'string', description: 'Proxy pool ID' },
      status: { type: 'string', enum: ['active', 'paused', 'archived'], description: 'Account lifecycle status' },
      notes: { type: 'string', description: 'Optional account notes' },
      url: { type: 'string', description: 'Optional initial http(s) URL when action=launch_browser (defaults to the account homepage)' },
      cdp: { type: 'boolean', description: 'Enable CDP debugging when launching browser (default true)' },
      forceReauth: { type: 'boolean', description: 'Clear existing browser cookies before interactive login' },
      silentProbe: { type: 'boolean', description: 'Run read-only silent probe via sessionPool when profile is not running' },
      force: { type: 'boolean', description: 'Bypass exponential failure backoff during probe_login' },
      autoClose: { type: 'boolean', description: 'Automatically stop isolated browser environment after login settles (default true)' },
      timeoutSeconds: { type: 'number', description: 'Login wait timeout in seconds (default 300)' },
      autoCreateProfile: { type: 'boolean', description: 'Automatically provision an isolated 1:1 browser environment on account create when runtime is ready (default true)' },
      deleteProfile: { type: 'boolean', description: 'Stop and permanently clean up the exclusive browser environment on account delete (default true; skipped if shared)' },
      createProfile: { type: 'boolean', description: 'Create a new browser profile when binding without profileId' },
      profileName: { type: 'string', description: 'Optional name for newly created profile when binding' },
      confirm: { type: 'boolean', description: 'Required true when action=delete or batchAction=delete' },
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
    description: 'Control sidecar lifecycle, generate redacted diagnostics, install Core/binaries, manage fingerprint profiles, proxies, blocklists, or extensions/mirror (confirm: true for deletes/purge/clear_cache).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'ensure_ready', 'start', 'stop', 'restart', 'diagnostics', 'install_agent', 'install_core', 'cancel_install', 'reuse_standalone', 'clear_cache',
          'probe_mcp', 'reconnect_mcp', 'list_profiles', 'upsert_profile', 'batch_profiles', 'launch_profile', 'stop_profile',
          'clone_profile', 'rerandomize', 'reset_fingerprint', 'trash_profile', 'trash_list', 'restore_profile', 'purge',
          'detect_suite', 'list_proxies', 'upsert_proxy', 'import_proxies', 'check_proxy', 'diagnose_proxy', 'rotate_proxy',
          'delete_proxy', 'list_blocklists', 'get_blocklist', 'save_blocklist', 'bind_blocklist', 'delete_blocklist',
          'list_extensions', 'install_extension', 'remove_extension', 'mirror_status', 'mirror_start', 'mirror_stop',
          'release_sessions',
        ],
        description: 'Runtime, diagnostics, profile, proxy, blocklist, or extension action',
      },
      autoInstall: { type: 'boolean', description: 'Automatically download and install missing fury-agent / Chromium Core during ensure_ready' },
      force: { type: 'boolean', description: 'Override manual stop guard when running ensure_ready' },
      requireCore: { type: 'boolean', description: 'Require Chromium Core readiness during ensure_ready (default true)' },
      id: { type: 'string', description: 'Optional existing profile or proxy ID for updates' },
      profileId: { type: 'string', description: 'Target profile ID' },
      proxyId: { type: 'string', description: 'Target proxy ID' },
      personaId: { type: 'string', description: 'Persona ID for profile creation or rerandomization' },
      persona_id: { type: 'string', description: 'Persona ID alias for profile payload' },
      proxy_id: { type: 'string', description: 'Proxy ID alias for profile payload' },
      project_id: { type: 'string', description: 'Project ID for profile payload' },
      name: { type: 'string', description: 'Name for profile, proxy, or blocklist' },
      query: { type: 'string', description: 'Optional filter query for list_profiles' },
      prefix: { type: 'string', description: 'Profile name prefix for batch creation' },
      namePrefix: { type: 'string', description: 'Proxy name prefix for import_proxies' },
      count: { type: 'number', description: 'Count for clone_profile or batch_profiles' },
      cdp: { type: 'boolean', description: 'Enable CDP port when launching profile' },
      stopProfiles: { type: 'boolean', description: 'Stop running profiles when stopping sidecar' },
      target: { type: 'string', enum: ['agent', 'core', 'all'], description: 'Install target to cancel' },
      kind: { type: 'string', description: 'Proxy scheme (http/socks5) or extension kind (store/crx)' },
      host: { type: 'string', description: 'Proxy host or IP' },
      port: { type: 'number', description: 'Proxy TCP port (1-65535)' },
      username: { type: 'string', description: 'Optional proxy username' },
      password: { type: 'string', description: 'Optional proxy password' },
      url: { type: 'string', description: 'Optional proxy URL or initial http(s) URL when action=launch_profile' },
      checker_url: { type: 'string', description: 'Optional proxy exit check URL' },
      rotate_url: { type: 'string', description: 'Optional proxy IP rotation URL' },
      text: { type: 'string', description: 'Proxy import text lines or blocklist rules text' },
      lines: { type: 'array', items: { type: 'string' }, description: 'Proxy lines for import_proxies' },
      geoipPath: { type: 'string', description: 'Optional GeoIP mmdb path for proxy checks' },
      content: { type: 'string', description: 'Blocklist rules text' },
      blocklists: { type: 'array', items: { type: 'string' }, description: 'Blocklist names to bind to a profile' },
      source: { type: 'string', description: 'Extension .crx path or 32-char store ID' },
      extensionId: { type: 'string', description: 'Extension ID for removal' },
      profileIds: { type: 'array', items: { type: 'string' }, description: 'Target profile IDs for extension install or mirror' },
      sourceProfileId: { type: 'string', description: 'Leader profile ID for multi-window mirror' },
      targetProfileIds: { type: 'array', items: { type: 'string' }, description: 'Follower profile IDs for multi-window mirror' },
      typing: { type: 'boolean', description: 'Mirror keyboard events across windows' },
      detectUrl: { type: 'string', description: 'Probe URL for detect_suite' },
      start_url: { type: 'string', description: 'Optional single startup URL alias for browser profile' },
      start_urls: { type: 'array', items: { type: 'string' }, description: 'Startup URLs for browser profile' },
      allow_no_proxy: { type: 'boolean', description: 'Allow running profile without bound proxy' },
      notes: { type: 'string', description: 'Optional notes for browser profile' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags for browser profile' },
      timezone: { type: 'string', description: 'Profile IANA timezone override' },
      languages: { type: 'array', items: { type: 'string' }, description: 'Profile navigator languages' },
      confirm: { type: 'boolean', description: 'Required true for clear_cache, purge, delete_proxy, delete_blocklist, remove_extension' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageRuntime(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_devices_manage',
    description: 'Discover, register, connect, health-check, observe (1x JPEG + numbered visible elements), remote-control, execute ScreenTrust-bounded batch_actions, launch apps, push staged media by SHA-256 hash, release leases, or remove local iOS USB/Wi-Fi devices (confirm: true required for remove; cloud devices remain disabled placeholder).',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: [
          'list',
          'get',
          'discover',
          'register',
          'upsert',
          'update',
          'connect',
          'disconnect',
          'health',
          'release_lease',
          'launch_app',
          'remote_action',
          'observe',
          'batch_actions',
          'import_media',
          'remove',
        ],
        description: 'Local iOS device operation',
      },
      deviceId: { type: 'string', description: 'Target registered device ID' },
      id: { type: 'string', description: 'Alias of deviceId' },
      provider: { type: 'string', enum: [...DEVICE_PROVIDERS], description: 'Device provider (local supported; cloud disabled)' },
      os: { type: 'string', enum: [...DEVICE_OS_LIST], description: 'Device operating system (ios)' },
      transport: { type: 'string', enum: [...DEVICE_TRANSPORTS], description: 'Connection transport (usb or wifi)' },
      udid: { type: 'string', description: 'iOS device UDID for USB or paired discovery' },
      coreDeviceId: { type: 'string', description: 'Optional CoreDevice identifier from devicectl' },
      name: { type: 'string', description: 'Display name for the device' },
      model: { type: 'string', description: 'Device hardware model (e.g. iPhone 13)' },
      osVersion: { type: 'string', description: 'iOS version string' },
      host: { type: 'string', description: 'Private LAN IPv4 or .local mDNS host for Wi-Fi connection' },
      wdaPort: { type: 'number', description: 'WebDriverAgent REST port (1024-65535, default 8100)' },
      mjpegPort: { type: 'number', description: 'MJPEG stream port (1024-65535, default 9100)' },
      networkNote: { type: 'string', description: 'Honest network or proxy routing note configured on the device' },
      exitTag: { type: 'string', description: 'Optional exit grouping tag for consistency and risk isolation' },
      autoConnect: { type: 'boolean', description: 'Automatically probe connection after registering (default true)' },
      accountId: { type: 'string', description: 'Account ID for release_lease' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS], description: 'Target social platform for launch_app' },
      bundleId: { type: 'string', description: 'Optional custom iOS bundle ID for launch_app' },
      remoteAction: {
        type: 'string',
        enum: ['tap', 'swipe', 'type', 'enter', 'pasteboard', 'home', 'wake', 'unlock', 'active_app', 'source', 'screen_info'],
        description: 'Remote device interaction command when action=remote_action',
      },
      elementIndex: { type: 'number', description: '1-based element index from the latest observe response for tap' },
      observationId: { type: 'string', description: 'Observation ID returned by observe for stale-screen protection' },
      includeImage: { type: 'boolean', description: 'Include screenshot image in observe or observeAfter result (default true)' },
      compressImage: { type: 'boolean', description: 'Downscale observe screenshot to 1x JPEG on macOS host (default true)' },
      maxElements: { type: 'number', description: 'Maximum visible elements returned by observe (1-500, default 200)' },
      imageQuality: { type: 'number', description: 'JPEG quality 20-90 for compressed observe screenshot (default 55)' },
      actions: {
        type: 'array',
        items: { type: 'object' },
        description: 'Ordered list of steps (tap, type, pasteboard, enter, swipe, wait, home, launch_app) for action=batch_actions',
      },
      observeAfter: { type: 'boolean', description: 'Capture a fresh observe snapshot after batch_actions finishes' },
      humanize: { type: 'boolean', description: 'Apply subtle coordinate jitter and inter-tap pause randomization inside safe bounds (default true)' },
      maxTapsTogether: { type: 'number', description: 'Maximum consecutive trusted taps coalesced into one W3C actions RPC (1-20, default 8)' },
      x: { type: 'number', description: 'Tap X coordinate' },
      y: { type: 'number', description: 'Tap Y coordinate' },
      startX: { type: 'number', description: 'Swipe start X coordinate' },
      startY: { type: 'number', description: 'Swipe start Y coordinate' },
      endX: { type: 'number', description: 'Swipe end X coordinate' },
      endY: { type: 'number', description: 'Swipe end Y coordinate' },
      durationMs: { type: 'number', description: 'Swipe duration in milliseconds' },
      text: { type: 'string', description: 'Text payload for type or pasteboard' },
      mediaHash: { type: 'string', description: 'Staged 64-hex SHA-256 media digest for import_media' },
      detachAccounts: { type: 'boolean', description: 'Clear bound accounts deviceId before removing device' },
      confirm: { type: 'boolean', description: 'Required true when action=remove' },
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
    description: 'Create social publish drafts across 10 platforms (direct publish or 6-platform creator draft box), stage media by SHA-256, run 4-stage or one-shot background CDP publish_now (confirm: true), cancel queued/running tasks, inspect/clear completed or failed history, retry eligible failures (never uncertain), or resolve uncertain records manually.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'stage_media', 'create_draft', 'preflight', 'inject', 'confirm_publish', 'publish_now', 'cancel_task', 'retry_task', 'resolve_uncertain', 'clear_stats', 'clear_records', 'delete'],
        description: 'Publish orchestrator action',
      },
      recordId: { type: 'string', description: 'Publish record ID' },
      taskId: { type: 'string', description: 'Optional single task ID within a multi-account publish record' },
      platform: { type: 'string', enum: [...SUPPORTED_PLATFORMS], description: 'Target platform filter or publish target' },
      status: { type: 'string', description: 'Optional publish status filter for list action' },
      title: { type: 'string', description: 'Draft title' },
      caption: { type: 'string', description: 'Post caption or description' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional hashtag strings' },
      mode: { type: 'string', enum: ['video', 'image', 'text'], description: 'Content mode' },
      publishAction: { type: 'string', enum: [...PUBLISH_ACTIONS], description: 'Target delivery mode: publish directly or save to creator platform drafts (douyin, xhs, tiktok, wechat-channels, bilibili, kuaishou)' },
      scope: { type: 'string', enum: ['finished', 'failed', 'all_removable'], description: 'Scoped cleanup target for clear_records (active and uncertain records are preserved)' },
      visibility: { type: 'string', enum: [...PUBLISH_VISIBILITIES], description: 'Target post visibility (public, friends, private, unlisted)' },
      headless: { type: 'boolean', description: 'Launch isolated browser in silent background focus-emulated mode (default true)' },
      autoClose: { type: 'boolean', description: 'Gracefully stop isolated browser after submission settles (default true)' },
      async: { type: 'boolean', description: 'Queue confirm_publish or publish_now in background per-account queue and return queued state immediately (default false for Agent tool calls, true for HTTP UI routes)' },
      accountId: { type: 'string', description: 'Single account ID filter for list action' },
      accountIds: { type: 'array', items: { type: 'string' }, description: 'Target agent_usable account IDs for create_draft or publish_now' },
      sourcePath: { type: 'string', description: 'Local file path for stage_media (mutually exclusive with cloudAssetId)' },
      cloudAssetId: { type: 'string', description: 'Cloud catalog asset ID for stage_media into publish media store without adding to local library (mutually exclusive with sourcePath)' },
      revision: { type: 'string', description: 'Pinned public asset revision for stage_media' },
      variant: { type: 'string', description: 'Rendition of the pinned public asset revision' },
      mimeType: { type: 'string', description: 'Optional MIME type for stage_media' },
      kind: { type: 'string', enum: ['video', 'image'], description: 'Media kind for stage_media' },
      mediaPaths: { type: 'array', items: { type: 'string' }, description: 'Local media file paths to stage during create_draft or publish_now' },
      mediaHashes: { type: 'array', items: { type: 'string' }, description: 'Already staged SHA-256 media digests' },
      coverMode: { type: 'string', enum: ['default', 'custom'], description: 'Video cover mode (default auto first frame or custom cover image)' },
      coverHash: { type: 'string', description: 'Already staged SHA-256 image digest for video cover' },
      coverPath: { type: 'string', description: 'Local image file path to stage as video cover during create_draft or publish_now' },
      resolution: { type: 'string', enum: ['confirmed_published', 'confirmed_not_published'], description: 'Human verification outcome for resolve_uncertain' },
      reason: { type: 'string', description: 'Verification note when resolving uncertain tasks' },
      publishedUrl: { type: 'string', description: 'Optional verified http(s) post URL when confirming device publish' },
      confirm: { type: 'boolean', description: 'Required true for confirm_publish, publish_now, resolve_uncertain, clear_records, and delete' },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.managePublish(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_risk_manage',
    description: 'Inspect cross-account risk overview, exit-IP breakers and audit logs, switch risk presets (conservative/balanced/high_volume), adjust non-restricted/non-cooling maturity stage, run read-only 0/3->3/3 recovery probes, or clear stale IP write locks (confirm: true). manualOverride is strictly UI-Only.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['overview', 'apply_preset', 'set_stage', 'run_probe', 'clear_lock'],
        description: 'Risk controller action (manualOverride is excluded and UI-Only)',
      },
      preset: { type: 'string', enum: [...RISK_PRESET_IDS], description: 'Target risk quota preset for action=apply_preset' },
      accountId: { type: 'string', description: 'Target account ID' },
      stage: { type: 'string', enum: ['new', 'warming', 'active', 'cooling', 'restricted'], description: 'Target maturity stage for set_stage' },
      exitKey: { type: 'string', description: 'Exit IP or proxy key for clear_lock' },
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
        description: 'Target social platform (tiktok, x, youtube, instagram, douyin, xhs)',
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
    description: 'Manage self-built local automation plans (independent of DSH ctx.schedule). Validates agent_usable=true on all bound accounts for Agent calls; delete requires confirm=true.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'create', 'update', 'pause', 'resume', 'run_now', 'delete', 'detect_conflicts'],
        description: 'Plan management operation',
      },
      planId: {
        type: 'string',
        description: 'Plan identifier for get/update/pause/resume/run_now/delete',
      },
      name: {
        type: 'string',
        description: 'Human-readable plan name for create/update',
      },
      scriptId: {
        type: 'string',
        description: 'Registered script ID (e.g. tiktok.warmup)',
      },
      targetType: {
        type: 'string',
        enum: ['mobile', 'browser'],
        description: 'Execution target type (default mobile)',
      },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target managed account IDs (all must have agent_usable=true for Agent calls)',
      },
      params: {
        type: 'object',
        description: 'Script parameter object validated by the target script',
      },
      dictIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional referenced keyword dictionary IDs',
      },
      schedule: {
        type: 'object',
        description: 'Schedule config: { type: once|daily|weekly|custom_dates, time?: HH:mm, timezone?: IANA, daysOfWeek?: number[], dates?: string[], runAt?: ISO }',
      },
      stagger: {
        type: 'object',
        description: 'Batch stagger config: { mode: none|fixed|random, fixedSeconds?, minSeconds?, maxSeconds? }',
      },
      status: {
        type: 'string',
        enum: ['all', 'enabled', 'paused', 'completed'],
        description: 'Filter or initial/updated plan status',
      },
      retryPolicy: {
        type: 'object',
        description: 'Auto-retry config: { maxAutoRetries: 0-3, backoffMs?: number }',
      },
      circuitBreakerThreshold: {
        type: 'number',
        description: 'Consecutive all-failed scheduled batches before auto-pause (default 3)',
      },
      reason: {
        type: 'string',
        description: 'Optional pause reason',
      },
      nextRunAt: {
        type: 'string',
        description: 'Optional ISO candidate timestamp for detect_conflicts',
      },
      windowMinutes: {
        type: 'number',
        description: 'Conflict overlap detection window in minutes (default 30)',
      },
      dryRun: {
        type: 'boolean',
        description: 'Preview preflight checks without running (for run_now)',
      },
      dry_run: {
        type: 'boolean',
        description: 'Alias for dryRun',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Optional idempotency key for run_now',
      },
      confirm: {
        type: 'boolean',
        description: 'Required true for action=delete',
      },
    }),
    output: jsonOut,
    execute: (args) => safeTool((a) => dispatcher.manageAutoPlans(a, { caller: 'agent' }), args),
  })

  ctx.tools.register({
    name: 'social_auto_runs',
    description: 'Trigger immediate/staggered automation runs, inspect run records and step logs, cancel active runs, retry failed runs (hard cap 5, error 48000), or resume after human auth. Actual run and cancel require confirm=true; dry_run=true previews safely without side effects.',
    parameters: objectParams({
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'get', 'detail', 'logs', 'run', 'cancel', 'retry', 'resume_human_auth'],
        description: 'Execution run operation',
      },
      runId: {
        type: 'string',
        description: 'Run identifier for get/detail/logs/cancel/retry/resume_human_auth',
      },
      planId: {
        type: 'string',
        description: 'Optional plan filter or association',
      },
      scriptId: {
        type: 'string',
        description: 'Registered script ID (e.g. tiktok.warmup) for action=run or list filter',
      },
      accountIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Target managed account IDs for action=run (all must have agent_usable=true)',
      },
      params: {
        type: 'object',
        description: 'Script parameters for action=run',
      },
      stagger: {
        type: 'object',
        description: 'Batch stagger settings for action=run',
      },
      retryPolicy: {
        type: 'object',
        description: 'Auto-retry policy (maxAutoRetries 0-3) for action=run',
      },
      status: {
        type: 'string',
        enum: ['all', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_human_auth'],
        description: 'Status filter for action=list',
      },
      trigger: {
        type: 'string',
        enum: ['manual', 'schedule', 'retry', 'agent'],
        description: 'Optional trigger source tag',
      },
      limit: {
        type: 'number',
        description: 'Page size for action=list (1-200)',
      },
      offset: {
        type: 'number',
        description: 'Pagination offset for action=list',
      },
      dryRun: {
        type: 'boolean',
        description: 'Run non-mutating preflight and device-queue conflict check without acquiring leases',
      },
      dry_run: {
        type: 'boolean',
        description: 'Alias for dryRun',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Optional idempotency key to prevent duplicate execution',
      },
      confirm: {
        type: 'boolean',
        description: 'Required true for action=run (when dry_run is not true) and action=cancel',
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
