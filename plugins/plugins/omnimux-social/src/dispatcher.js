import { buildRedactedDiagnostics } from './engine/diagnostics.js'
import { assertAccountAgentUsable } from './accounts/permission.js'
import { probeAccountLogin } from './accounts/login-probe.js'
import { buildTransportMatrix } from './analytics/transport-matrix.js'
import { SocialError } from './errors.js'
import { resolveExitKey } from './risk/controller.js'
import { requireConfirm } from '../lib/host-kit.js'
import { createDispatcherContext } from './dispatcher-helpers.js'
import { createAccountActions } from './accounts/account-actions.js'
import { createAutomationActions } from './automation/automation-actions.js'
import { createDeviceActions } from './devices/device-actions.js'
import { analyzePersonaDiversity } from './engine/persona-picker.js'
import { createRuntimeActions } from './engine/runtime-actions.js'

const PUBLISH_ACTIONS = [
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
  'retry_task',
  'resolve_uncertain',
  'cancel_task',
  'clear_stats',
  'clear_records',
  'delete',
]
const RISK_ACTIONS = [
  'overview',
  'set_stage',
  'run_probe',
  'apply_preset',
  'clear_lock',
  'manual_override',
  'set_exit_ip_lock',
  'align_locale',
]
const ANALYTICS_ACTIONS = [
  'dashboard',
  'sync',
  'cancel_sync',
  'works',
  'work_history',
  'compare_works',
  'snapshots',
]
const DATA_COLLECTION_ACTIONS = [
  'capabilities',
  'collect_profile',
  'collect_post',
  'transport_matrix',
]

/**
 * Single authoritative domain dispatcher shared by `/omnimux/social/*` HTTP routes
 * and `ctx.tools` (`social_*` tools).
 */
export function createSocialDispatcher(deps) {
  const {
    driver,
    devicesStore = null,
    deviceDriver = null,
    accountsStore,
    officialService = null,
    loginFlow,
    teamClient,
    configStore,
    riskController,
    probeStateStore = null,
    publishOrchestrator,
    automation = null,
    analyticsService,
    targetCollector,
    sessionPool,
    directRegistry,
    progressHub = null,
    notifier = null,
    logger,
  } = deps

  const ctx = createDispatcherContext({ driver, devicesStore, accountsStore, sessionPool, logger })
  const accountActions = createAccountActions({
    ctx,
    driver,
    devicesStore,
    deviceDriver,
    accountsStore,
    officialService,
    loginFlow,
    analyticsService,
    sessionPool,
    riskController,
    probeStateStore,
    notifier,
    logger,
  })
  const deviceActions = createDeviceActions({
    ctx,
    devicesStore,
    deviceDriver,
    accountsStore,
    publishOrchestrator,
    progressHub,
    logger,
  })
  const automationActions = createAutomationActions({
    automation,
    accountsStore,
    devicesStore,
    logger,
  })

  function openProgressStream(res, { clientId = 'default' } = {}) {
    if (!progressHub || typeof progressHub.subscribe !== 'function') {
      res?.writeHead?.(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      })
      res?.write?.('event: snapshot\ndata: {"tasks":[]}\n\n')
      res?.end?.()
      return () => {}
    }
    return progressHub.subscribe(res, { clientId })
  }

  function listProgressTasks(query = {}) {
    const activeOnly = query?.activeOnly === 'true' || query?.activeOnly === true
    const tasks = progressHub ? progressHub.list({ activeOnly }) : []
    const stats = progressHub
      ? progressHub.getStats()
      : { totalTasks: 0, activeTasks: 0, subscriberCount: 0, progressSeq: 0, terminalSeq: 0, hubEpoch: null }
    return {
      ok: true,
      tasks,
      progressSeq: stats.progressSeq ?? 0,
      terminalSeq: stats.terminalSeq ?? 0,
      hubEpoch: stats.hubEpoch ?? null,
      stats,
    }
  }

  function clearProgressTasks() {
    if (!progressHub) {
      return { ok: true, clearedCount: 0, tasks: [], progressSeq: 0, terminalSeq: 0, hubEpoch: null }
    }
    return { ok: true, ...progressHub.clearCompleted() }
  }

  function getResidentSessions() {
    return sessionPool && typeof sessionPool.getSnapshot === 'function'
      ? sessionPool.getSnapshot()
      : { count: 0, sessions: [] }
  }

  async function getTransportMatrix() {
    const [config, accounts, driverCtx] = await Promise.all([
      configStore && typeof configStore.load === 'function' ? configStore.load().catch(() => ({})) : Promise.resolve({}),
      accountsStore.list().catch(() => []),
      ctx.safeLoadDriverContext(),
    ])
    return buildTransportMatrix({
      config,
      accounts,
      profiles: driverCtx.profiles,
      proxies: driverCtx.proxies,
      directRegistry,
    })
  }

  async function getOverview() {
    const [runtime, localAccounts, team, driverCtx, devices, records, deviceHostStatus, cfg, plansRes] = await Promise.all([
      driver.getRuntimeStatus(),
      accountsStore.list().catch(() => []),
      teamClient.getStatus(),
      riskController ? ctx.safeLoadDriverContext() : Promise.resolve({ profiles: [], proxies: [] }),
      ctx.safeLoadDevices(),
      publishOrchestrator ? publishOrchestrator.listRecords() : Promise.resolve([]),
      deviceDriver?.getHostStatus?.().catch(() => null) ?? Promise.resolve(null),
      configStore && typeof configStore.load === 'function' ? configStore.load().catch(() => ({})) : Promise.resolve({}),
      automation && typeof automation.listPlans === 'function'
        ? automation.listPlans().catch(() => ({ plans: [] }))
        : Promise.resolve({ plans: [] }),
    ])
    const localRows = Array.isArray(localAccounts) ? localAccounts : []
    const plansList = Array.isArray(plansRes?.plans) ? plansRes.plans : (Array.isArray(plansRes) ? plansRes : [])
    const hasLocalMatrixEntities = Boolean(
      localRows.some((a) => a && a.runtimeKind !== 'official_api') ||
      devices.length > 0 ||
      (Array.isArray(driverCtx?.proxies) && driverCtx.proxies.length > 0) ||
      plansList.length > 0,
    )
    const localMatrixPreference = typeof cfg?.localMatrixEnabled === 'boolean' ? cfg.localMatrixEnabled : null
    const localMatrixEnabled = localMatrixPreference !== null ? localMatrixPreference : hasLocalMatrixEntities
    // Only fetch remote official TikTok accounts on overview when Clean Mode is active; Matrix Mode stays lazy.
    const accounts = await accountActions.listAccounts(localMatrixEnabled ? {} : { includeOfficial: true })
    const cachedOfficial = localMatrixEnabled ? officialService?.getCachedAccounts?.() : null
    const rows = accounts.accounts || []
    const summary = {
      accountsTotal: rows.length,
      activeAccounts: rows.filter((a) => a.status === 'active').length,
      loggedInAccounts: rows.filter((a) => a.loginState === 'logged_in').length,
      agentUsableAccounts: rows.filter((a) => a.agent_usable === true).length,
      highRiskAccounts: rows.filter((a) => a.consistency?.level === 'high').length,
      warnAccounts: rows.filter((a) => a.consistency?.level === 'warn').length,
      deviceAccounts: rows.filter((a) => a.runtimeKind === 'device').length,
      officialAccounts: rows.filter((a) => a.runtimeKind === 'official_api').length,
    }
    const riskOverview = riskController
      ? await riskController.getOverview({ accounts: rows, proxies: driverCtx.proxies, profiles: driverCtx.profiles, devices })
      : null
    const publishSummary = publishOrchestrator
      ? publishOrchestrator.getSummaryFromRecords(records)
      : null
    return {
      ...runtime,
      team,
      workspace: {
        localMatrixEnabled,
        localMatrixPreference,
        hasLocalMatrixEntities,
        officialApiAvailable: Boolean(officialService?.isAvailable?.()),
        officialSignedIn: Boolean(accounts.officialStatus?.signedIn || cachedOfficial?.signedIn),
      },
      residentSessions: getResidentSessions(),
      accountStats: summary,
      devicesSummary: {
        supported: deviceHostStatus?.supported ?? process.platform === 'darwin',
        total: devices.length,
        ready: devices.filter((d) => d.status === 'ready' && !d.maintenance).length,
        maintenance: devices.filter((d) => Boolean(d.maintenance)).length,
        needsAction: devices.filter((d) => !d.maintenance && d.status && !['ready', 'offline'].includes(d.status)).length,
        toolchain: deviceHostStatus,
      },
      ...(riskOverview ? { riskSummary: riskOverview.summary } : {}),
      ...(publishSummary ? { publishSummary } : {}),
    }
  }

  async function getRiskOverview() {
    if (!riskController) {
      return {
        ok: true,
        accounts: [],
        activeBreakers: [],
        activeLocks: [],
        auditLog: [],
        summary: {},
        personaDiversity: analyzePersonaDiversity({ profiles: [], personas: [], accounts: [] }),
        warmupJobs: [],
        farms: [],
      }
    }
    const [accounts, driverCtx, devices, personasRes, warmRes, farmsRes] = await Promise.all([
      accountsStore.list(),
      ctx.safeLoadDriverContext(),
      ctx.safeLoadDevices(),
      typeof driver?.listPersonas === 'function' ? driver.listPersonas().catch(() => ({ personas: [] })) : Promise.resolve({ personas: [] }),
      typeof driver?.getWarmStatus === 'function' ? driver.getWarmStatus().catch(() => ({ jobs: [] })) : Promise.resolve({ jobs: [] }),
      typeof driver?.listFarms === 'function' ? driver.listFarms().catch(() => ({ farms: [] })) : Promise.resolve({ farms: [] }),
    ])
    const data = await riskController.getOverview({
      accounts,
      proxies: driverCtx.proxies,
      profiles: driverCtx.profiles,
      devices,
    })
    const personas = Array.isArray(personasRes?.personas) ? personasRes.personas : []
    const warmupJobs = Array.isArray(warmRes?.jobs) ? warmRes.jobs : []
    const farms = Array.isArray(farmsRes?.farms) ? farmsRes.farms : []
    const activeFarmByProfileId = new Map()
    for (const farm of farms) {
      if (!farm || farm.paused === true || farm.status === 'paused' || farm.status === 'completed' || farm.done === true) continue
      const targets = Array.isArray(farm.targets)
        ? farm.targets
        : Array.isArray(farm.profiles)
          ? farm.profiles
          : []
      for (const t of targets) {
        const pid = typeof t?.id === 'string' ? t.id : (typeof t?.profile_id === 'string' ? t.profile_id : '')
        if (pid && !activeFarmByProfileId.has(pid)) {
          activeFarmByProfileId.set(pid, { farmId: farm.id || null, name: farm.name || farm.spec?.name || farm.id || 'warmup' })
        }
      }
    }
    const enrichedAccounts = (data.accounts || []).map((item) => {
      const boundAcc = accounts.find((a) => a && a.id === item.accountId)
      const activeWarmupFarm = boundAcc?.profileId ? (activeFarmByProfileId.get(boundAcc.profileId) || null) : null
      return {
        ...item,
        ...(activeWarmupFarm ? { activeWarmupFarm } : { activeWarmupFarm: null }),
      }
    })
    const personaDiversity = analyzePersonaDiversity({
      profiles: driverCtx.profiles,
      personas,
      accounts,
    })
    return {
      ok: true,
      ...data,
      accounts: enrichedAccounts,
      personaDiversity,
      warmupJobs,
      farms,
    }
  }

  async function getDiagnostics() {
    const [overview, riskOverview, accountsList, driverCtx, loadedConfig] = await Promise.all([
      getOverview().catch(() => null),
      getRiskOverview().catch(() => null),
      accountsStore.list().catch(() => []),
      ctx.safeLoadDriverContext(),
      configStore && typeof configStore.load === 'function' ? configStore.load().catch(() => null) : Promise.resolve(null),
    ])
    const effectiveOverview = overview
      ? { ...overview, config: overview.config || loadedConfig || {} }
      : { config: loadedConfig || {}, residentSessions: getResidentSessions() }
    return {
      ok: true,
      diagnostics: buildRedactedDiagnostics({
        overview: effectiveOverview,
        riskOverview,
        accounts: accountsList,
        profilesCount: Array.isArray(driverCtx?.profiles) ? driverCtx.profiles.length : null,
        proxiesCount: Array.isArray(driverCtx?.proxies) ? driverCtx.proxies.length : null,
        progressStats: progressHub ? progressHub.getStats() : null,
      }),
    }
  }

  const runtimeActions = createRuntimeActions({
    ctx,
    driver,
    accountsStore,
    riskController,
    teamClient,
    sessionPool,
    getOverview,
    getDiagnostics,
    getResidentSessions,
    logger,
  })

  async function listPublishRecords(query = {}) {
    if (!publishOrchestrator) {
      return { ok: true, records: [], summary: { recordsTotal: 0, awaitingConfirm: 0, uncertain: 0, needsHumanAuth: 0, published: 0, savedToPlatformDraft: 0 } }
    }
    const records = await publishOrchestrator.listRecords(query)
    return {
      ok: true,
      records,
      summary: publishOrchestrator.getSummaryFromRecords(records),
    }
  }

  async function uploadPublishMedia({ bytes, fileName } = {}) {
    if (!publishOrchestrator) {
      throw new SocialError('runtime-unavailable', 'Publish orchestrator is not configured')
    }
    const media = await publishOrchestrator.stageMediaBytes({ bytes, fileName })
    return { ok: true, media }
  }

  async function openPublishMediaPreview(sha256) {
    if (!publishOrchestrator) {
      throw new SocialError('runtime-unavailable', 'Publish orchestrator is not configured')
    }
    return publishOrchestrator.openMediaPreview(sha256)
  }

  async function openPublishEvidencePreview(evidenceId) {
    if (!publishOrchestrator) {
      throw new SocialError('runtime-unavailable', 'Publish orchestrator is not configured')
    }
    return publishOrchestrator.openEvidencePreview(evidenceId)
  }

  async function getNotificationConfig() {
    if (!notifier) {
      return {
        ok: true,
        desktopEnabled: true,
        notifyOnSuccess: false,
        hasWebhookUrl: false,
        webhookHost: null,
        webhookKind: null,
        webhookUrlMasked: null,
        hasWebhookSecret: false,
        recentReceipts: [],
      }
    }
    return { ok: true, ...(await notifier.getPublicConfig()) }
  }

  async function saveNotificationConfig(patch = {}) {
    if (!notifier) {
      throw new SocialError('runtime-unavailable', 'Notifier service is not configured')
    }
    return { ok: true, ...(await notifier.updateConfig(patch)) }
  }

  async function sendTestNotification() {
    if (!notifier) {
      throw new SocialError('runtime-unavailable', 'Notifier service is not configured')
    }
    return { ok: true, results: await notifier.sendTestNotification() }
  }

  async function managePublish(params = {}, opts = {}) {
    if (!publishOrchestrator) {
      throw new SocialError('runtime-unavailable', 'Publish orchestrator is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    switch (action) {
      case 'list':
        return listPublishRecords({
          status: params.status,
          platform: params.platform,
          accountId: params.accountId,
        })
      case 'get':
        return { ok: true, record: await publishOrchestrator.getRecord(params.recordId) }
      case 'stage_media': {
        const hasSourcePath = typeof params.sourcePath === 'string' && params.sourcePath.trim() !== ''
        const hasCloudId = typeof params.cloudAssetId === 'string' && params.cloudAssetId.trim() !== ''
        if (hasSourcePath && hasCloudId) {
          throw new SocialError('invalid-input', 'Provide either sourcePath or cloudAssetId, not both')
        }
        if (hasCloudId) {
          return {
            ok: true,
            media: await publishOrchestrator.stageCloudMedia({
              cloudAssetId: params.cloudAssetId,
              kind: params.kind,
              revision: params.revision,
              variant: params.variant,
            }),
          }
        }
        return {
          ok: true,
          media: await publishOrchestrator.stageMedia({
            sourcePath: params.sourcePath,
            mimeType: params.mimeType,
            kind: params.kind,
          }),
        }
      }
      case 'create_draft': {
        const record = await publishOrchestrator.createDraft(params, { caller })
        return { ok: true, record }
      }
      case 'preflight': {
        const record = await publishOrchestrator.runPreflight({
          recordId: params.recordId,
          taskId: params.taskId,
          caller,
        })
        return { ok: true, record }
      }
      case 'inject': {
        const record = await publishOrchestrator.injectDraft({
          recordId: params.recordId,
          taskId: params.taskId,
          caller,
        })
        return { ok: true, record }
      }
      case 'confirm_publish': {
        const guard = requireConfirm(params.confirm, 'confirm_publish')
        if (guard) return guard
        const record = await publishOrchestrator.confirmPublish({
          recordId: params.recordId,
          taskId: params.taskId,
          confirm: params.confirm,
          publishedUrl: params.publishedUrl,
          autoClose: params.autoClose,
          headless: params.headless,
          async: params.async === true,
          caller,
        })
        return { ok: true, record }
      }
      case 'publish_now': {
        const guard = requireConfirm(params.confirm, 'publish_now')
        if (guard) return guard
        const record = await publishOrchestrator.publishNow({
          ...params,
          async: params.async === true,
          caller,
        })
        return { ok: true, record }
      }
      case 'schedule_publish': {
        const guard = requireConfirm(params.confirm, 'schedule_publish')
        if (guard) return guard
        const record = await publishOrchestrator.schedulePublish({
          ...params,
          confirm: params.confirm,
          caller,
        })
        return { ok: true, record }
      }
      case 'reschedule': {
        const guard = requireConfirm(params.confirm, 'reschedule')
        if (guard) return guard
        const record = await publishOrchestrator.rescheduleTask({
          recordId: params.recordId,
          taskId: params.taskId,
          scheduledAt: params.scheduledAt,
          jitterMinutes: params.jitterMinutes,
          confirm: params.confirm,
          caller,
        })
        return { ok: true, record }
      }
      case 'emergency_pause': {
        const guard = requireConfirm(params.confirm, 'emergency_pause')
        if (guard) return guard
        return publishOrchestrator.emergencyPause({
          recordId: params.recordId,
          accountId: params.accountId,
          reason: params.reason,
          confirm: params.confirm,
          caller,
        })
      }
      case 'resume_paused': {
        const guard = requireConfirm(params.confirm, 'resume_paused')
        if (guard) return guard
        return publishOrchestrator.resumePaused({
          recordId: params.recordId,
          accountId: params.accountId,
          rescheduleFrom: params.rescheduleFrom,
          staggerMinutes: params.staggerMinutes,
          jitterMinutes: params.jitterMinutes,
          caller,
        })
      }
      case 'open_post_manager': {
        return publishOrchestrator.openPostManager({
          recordId: params.recordId,
          taskId: params.taskId,
          caller,
        })
      }
      case 'retry_task': {
        const guard = requireConfirm(params.confirm, 'retry_task')
        if (guard) return guard
        const record = await publishOrchestrator.retryTask({
          recordId: params.recordId,
          taskId: params.taskId,
          caller,
        })
        return { ok: true, record }
      }
      case 'resolve_uncertain': {
        const guard = requireConfirm(params.confirm, 'resolve_uncertain')
        if (guard) return guard
        const record = await publishOrchestrator.resolveUncertain({
          recordId: params.recordId,
          taskId: params.taskId,
          resolution: params.resolution,
          reason: params.reason,
          confirm: params.confirm,
          caller,
        })
        return { ok: true, record }
      }
      case 'cancel_task': {
        const record = await publishOrchestrator.cancelTask({
          recordId: params.recordId,
          taskId: params.taskId,
          accountId: params.accountId,
          caller,
        })
        return { ok: true, record }
      }
      case 'clear_stats': {
        const stats = await publishOrchestrator.getClearStats()
        return { ok: true, stats }
      }
      case 'clear_records': {
        const guard = requireConfirm(params.confirm, 'publish_clear_records')
        if (guard) return guard
        return publishOrchestrator.clearRecords({ scope: params.scope })
      }
      case 'delete': {
        const guard = requireConfirm(params.confirm, 'publish_delete')
        if (guard) return guard
        return publishOrchestrator.deleteRecord({
          recordId: params.recordId,
          confirm: params.confirm,
          caller,
        })
      }
      default:
        throw new SocialError('invalid-input', `Unknown publish action "${action}". Expected one of: ${PUBLISH_ACTIONS.join(', ')}`)
    }
  }

  async function manageRisk(params = {}, opts = {}) {
    if (!riskController) {
      throw new SocialError('runtime-unavailable', 'RiskController is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    switch (action) {
      case 'overview':
        return getRiskOverview()
      case 'set_stage': {
        if (caller === 'agent' && params.accountId) {
          const acc = await accountsStore.getById(params.accountId)
          assertAccountAgentUsable(acc, caller)
          if (acc.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
          }
        }
        const risk = await riskController.setStage({
          accountId: params.accountId,
          stage: params.stage,
          caller,
        })
        return { ok: true, risk }
      }
      case 'run_probe': {
        const acc = await accountsStore.getById(params.accountId)
        assertAccountAgentUsable(acc, caller)
        if (caller === 'agent' && acc.deviceId) {
          await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
        }
        const res = await riskController.runRecoveryProbe({
          accountId: acc.id,
          caller,
          probeFn: async () => {
            if (acc.runtimeKind === 'device') {
              if (!acc.deviceId || !deviceDriver) {
                return { ok: false, healthy: false, loginState: acc.loginState, reason: '未绑定本地设备或驱动不可用' }
              }
              const health = await deviceDriver.getHealth(acc.deviceId)
              const ok = Boolean(health?.wdaReady && acc.loginState === 'logged_in')
              return {
                ok,
                healthy: ok,
                loginState: acc.loginState,
                reason: health?.problem || (health?.wdaReady ? acc.loginState : '设备未就绪'),
                probe: { loginState: acc.loginState, wdaReady: Boolean(health?.wdaReady), deviceStatus: health?.device?.status || 'offline' },
              }
            }
            const probe = await probeAccountLogin({ account: acc, driver, sessionPool, logger })
            await accountsStore.update(
              acc.id,
              { loginState: probe.loginState, lastProbedAt: probe.probedAt },
              { caller: 'ui' },
            )
            return {
              ok: probe.loginState === 'logged_in',
              healthy: probe.loginState === 'logged_in',
              loginState: probe.loginState,
              reason: probe.message || probe.loginState,
              probe,
            }
          },
        })
        return res
      }
      case 'apply_preset':
        return riskController.applyPreset({
          preset: params.preset,
          caller,
        })
      case 'clear_lock': {
        const guard = requireConfirm(params.confirm, 'risk_clear_lock')
        if (guard) return guard
        return riskController.clearExitLock({ exitKey: params.exitKey, caller })
      }
      case 'manual_override': {
        const acc = await accountsStore.getById(params.accountId)
        const [driverCtx, devices] = await Promise.all([
          ctx.safeLoadDriverContext(),
          ctx.safeLoadDevices(),
        ])
        const profile = acc.profileId ? driverCtx.profiles.find((p) => p.id === acc.profileId) || null : null
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? driverCtx.proxies.find((p) => p.id === effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
        const device = acc.deviceId ? devices.find((d) => d.id === acc.deviceId) || null : null
        const resolvedExitKey = params.exitKey || resolveExitKey({ account: acc, proxy, profile, device })
        const risk = await riskController.manualOverride(
          {
            accountId: acc.id,
            stage: params.stage || 'active',
            reason: params.reason,
            confirm: params.confirm,
            exitKey: resolvedExitKey,
            clearExitBreaker: params.clearExitBreaker !== false,
          },
          { caller },
        )
        return { ok: true, risk }
      }
      case 'set_exit_ip_lock': {
        const acc = await accountsStore.getById(params.accountId)
        if (acc.runtimeKind === 'device') {
          throw new SocialError('invalid-input', 'Local iOS device accounts do not use proxy exit IP lock')
        }
        const enabled = params.enabled !== false
        if (!enabled) {
          if (caller !== 'ui') {
            throw new SocialError(
              'account-permission-owner-only',
              'Unlocking strictExitIpLock is restricted to direct owner UI actions only',
            )
          }
          const guard = requireConfirm(params.confirm, 'risk_unlock_exit_ip')
          if (guard) return guard
          const updated = await accountsStore.update(
            acc.id,
            { strictExitIpLock: false, boundExitIp: null, boundExitIpAt: null },
            { caller: 'ui' },
          )
          await riskController.recordAuditEvent?.({
            type: 'exit_ip_lock_disabled',
            caller: 'ui',
            accountId: acc.id,
            exitKey: acc.boundExitIp ? `ip:${acc.boundExitIp}` : null,
            reason: acc.boundExitIp ? `unlocked ${acc.boundExitIp}` : 'unlocked',
          })
          return { ok: true, account: updated }
        }

        if (caller === 'agent') {
          assertAccountAgentUsable(acc, caller)
        }
        const driverCtx = await ctx.safeLoadDriverContext()
        const profile = acc.profileId ? driverCtx.profiles.find((p) => p.id === acc.profileId) || null : null
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? driverCtx.proxies.find((p) => p.id === effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
        const verifiedProxyIp = typeof proxy?.last_ip === 'string' && proxy.last_ip.trim() ? proxy.last_ip.trim() : null
        const requestedIp = typeof params.exitIp === 'string' && params.exitIp.trim() ? params.exitIp.trim() : null
        if (caller === 'agent' && requestedIp && requestedIp !== verifiedProxyIp) {
          throw new SocialError(
            'invalid-input',
            'Agent callers can only lock the verified proxy exit IP (proxy.last_ip)',
          )
        }
        const targetIp = requestedIp || verifiedProxyIp
        if (!targetIp) {
          throw new SocialError('invalid-input', 'No verified proxy exit IP available; probe the proxy first before locking')
        }
        if (acc.strictExitIpLock === true && acc.boundExitIp === targetIp) {
          return { ok: true, account: acc, unchanged: true }
        }
        const isRebind = Boolean(acc.strictExitIpLock && acc.boundExitIp !== targetIp)
        if (isRebind) {
          if (caller !== 'ui') {
            throw new SocialError(
              'account-permission-owner-only',
              'Rebinding an existing locked boundExitIp is restricted to direct owner UI actions only',
            )
          }
          const guard = requireConfirm(params.confirm, 'risk_rebind_exit_ip')
          if (guard) return guard
        }
        const updated = await accountsStore.update(
          acc.id,
          { strictExitIpLock: true, boundExitIp: targetIp, boundExitIpAt: new Date().toISOString() },
          { caller },
        )
        await riskController.recordAuditEvent?.({
          type: isRebind ? 'exit_ip_lock_rebound' : 'exit_ip_lock_enabled',
          caller,
          accountId: acc.id,
          exitKey: `ip:${targetIp}`,
          reason: isRebind ? `${acc.boundExitIp} -> ${targetIp}` : `locked ${targetIp}`,
        })
        return { ok: true, account: updated }
      }
      case 'align_locale': {
        const acc = await accountsStore.getById(params.accountId)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          throw new SocialError('invalid-input', 'Local iOS device accounts do not have a browser profile locale to align')
        }
        if (!acc.profileId) {
          throw new SocialError('invalid-input', 'Account has no bound browser profile to align')
        }
        const updated = await driver.upsertProfile({
          id: acc.profileId,
          alignToProxy: true,
        })
        await riskController.recordAuditEvent?.({
          type: 'profile_locale_aligned',
          caller,
          accountId: acc.id,
          reason: 'reset timezone and languages to follow proxy exit',
        })
        return { ok: true, accountId: acc.id, profileId: acc.profileId, profile: updated?.profile || null }
      }
      default:
        throw new SocialError('invalid-input', `Unknown risk action "${action}". Expected one of: ${RISK_ACTIONS.join(', ')}`)
    }
  }

  async function getAnalyticsDashboard(query = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const dashboard = await analyticsService.getDashboard(query)
    return { ok: true, dashboard }
  }

  async function syncAnalytics(params = {}, opts = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    return analyticsService.syncAccounts({ ...params, caller })
  }

  async function listAnalyticsWorks(query = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const works = await analyticsService.listWorks(query)
    return { ok: true, works }
  }

  async function getAnalyticsWorkHistory({ workId } = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const data = await analyticsService.getWorkHistory(workId)
    return { ok: true, ...data }
  }

  async function compareAnalyticsWorks({ workIds } = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const comparison = await analyticsService.compareWorks(workIds)
    return { ok: true, ...comparison }
  }

  async function listAnalyticsSnapshots(query = {}) {
    if (!analyticsService) {
      throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
    }
    const snapshots = await analyticsService.listSnapshots(query)
    return { ok: true, snapshots }
  }

  async function manageAnalytics(params = {}, opts = {}) {
    const action = String(params.action || 'dashboard').trim()
    switch (action) {
      case 'dashboard':
        return getAnalyticsDashboard(params)
      case 'sync':
        return syncAnalytics(params, opts)
      case 'cancel_sync': {
        if (!analyticsService) {
          throw new SocialError('runtime-unavailable', 'AnalyticsService is not configured')
        }
        return analyticsService.cancelSync(params.taskId)
      }
      case 'works':
        return listAnalyticsWorks(params)
      case 'work_history':
        return getAnalyticsWorkHistory({ workId: params.workId })
      case 'compare_works':
        return compareAnalyticsWorks({ workIds: params.workIds })
      case 'snapshots':
        return listAnalyticsSnapshots(params)
      default:
        throw new SocialError('invalid-input', `Unknown analytics action "${action}". Expected one of: ${ANALYTICS_ACTIONS.join(', ')}`)
    }
  }

  function getDataCollectionCapabilities() {
    if (!targetCollector) {
      throw new SocialError('runtime-unavailable', 'TargetDataCollector is not configured')
    }
    return targetCollector.getCapabilities()
  }

  async function collectProfile(params = {}, opts = {}) {
    if (!targetCollector) {
      throw new SocialError('runtime-unavailable', 'TargetDataCollector is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    return targetCollector.collectProfile({ ...params, caller })
  }

  async function collectPost(params = {}, opts = {}) {
    if (!targetCollector) {
      throw new SocialError('runtime-unavailable', 'TargetDataCollector is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    return targetCollector.collectPost({ ...params, caller })
  }

  async function manageDataCollection(params = {}, opts = {}) {
    const action = String(params.action || 'capabilities').trim()
    switch (action) {
      case 'capabilities':
        return getDataCollectionCapabilities()
      case 'collect_profile':
        return collectProfile(params, opts)
      case 'collect_post':
        return collectPost(params, opts)
      case 'transport_matrix':
        return getTransportMatrix()
      default:
        throw new SocialError('invalid-input', `Unknown data collection action "${action}". Expected one of: ${DATA_COLLECTION_ACTIONS.join(', ')}`)
    }
  }

  async function updateWorkspaceSettings(patch = {}) {
    if (!configStore || typeof configStore.update !== 'function') {
      throw new SocialError('runtime-unavailable', 'Config store is unavailable')
    }
    const nextPatch = {}
    if (Object.hasOwn(patch, 'localMatrixEnabled')) {
      if (patch.localMatrixEnabled !== null && typeof patch.localMatrixEnabled !== 'boolean') {
        throw new SocialError('invalid-input', 'localMatrixEnabled must be a boolean or null')
      }
      nextPatch.localMatrixEnabled = patch.localMatrixEnabled
    }
    await configStore.update(nextPatch)
    const overview = await getOverview()
    return { ok: true, workspace: overview.workspace }
  }

  async function startOfficialConnect(params = {}) {
    if (!officialService) {
      throw new SocialError('runtime-unavailable', 'Official TikTok integration service is unavailable')
    }
    return officialService.startConnect({
      platform: params.platform || 'tiktok',
      redirectUrl: params.redirectUrl || params.redirect_url,
    })
  }

  async function refreshOfficialAccounts() {
    if (!officialService) {
      return { ok: true, available: false, signedIn: false, accounts: [] }
    }
    const res = await officialService.listAccounts({ forceRefresh: true })
    return { ok: true, ...res }
  }

  async function getOfficialCreatorInfo({ accountId } = {}) {
    if (!officialService) {
      throw new SocialError('runtime-unavailable', 'Official TikTok integration service is unavailable')
    }
    return officialService.getCreatorInfo({ accountId })
  }

  return {
    getOverview,
    updateWorkspaceSettings,
    startOfficialConnect,
    refreshOfficialAccounts,
    getOfficialCreatorInfo,
    listAccounts: accountActions.listAccounts,
    getAccount: accountActions.getAccount,
    manageAccount: accountActions.manageAccount,
    checkConsistency: accountActions.checkConsistency,
    manageDevices: deviceActions.manageDevices,
    getDeviceScreenshot: deviceActions.getDeviceScreenshot,
    openDeviceMjpegStream: deviceActions.openDeviceMjpegStream,
    manageRuntime: runtimeActions.manageRuntime,
    manageTeamSync: runtimeActions.manageTeamSync,
    configurePaths: runtimeActions.configurePaths,
    listPublishRecords,
    managePublish,
    uploadPublishMedia,
    openPublishMediaPreview,
    openPublishEvidencePreview,
    getNotificationConfig,
    saveNotificationConfig,
    sendTestNotification,
    getRiskOverview,
    manageRisk,
    getAnalyticsDashboard,
    syncAnalytics,
    listAnalyticsWorks,
    getAnalyticsWorkHistory,
    compareAnalyticsWorks,
    listAnalyticsSnapshots,
    manageAnalytics,
    getDataCollectionCapabilities,
    getResidentSessions,
    openProgressStream,
    listProgressTasks,
    clearProgressTasks,
    getDiagnostics,
    getTransportMatrix,
    collectProfile,
    collectPost,
    manageDataCollection,
    manageAutoScripts: automationActions.manageAutoScripts,
    manageAutoPlans: automationActions.manageAutoPlans,
    manageAutoRuns: automationActions.manageAutoRuns,
    manageAutoDicts: automationActions.manageAutoDicts,
    configStore,
  }
}
