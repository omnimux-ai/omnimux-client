import { IOS_PLATFORM_BUNDLE_IDS } from './constants.js'
import { evaluateAccountConsistency, evaluateMatrixConsistency } from './engine/consistency.js'
import {
  assertAccountAgentUsable,
  assertProfilesAgentUsable,
  findBlockingAccountForProfile,
} from './accounts/permission.js'
import { probeAccountLogin } from './accounts/login-probe.js'
import { resolveAccountProfileUrl, validateNavigationUrl } from './accounts/profile-url.js'
import { buildTransportMatrix } from './analytics/transport-matrix.js'
import { SocialError } from './errors.js'
import { redactAny } from './redact.js'
import { resolveExitKey } from './risk/controller.js'
import { requireConfirm } from '../lib/host-kit.js'

const MAX_BATCH_ACCOUNTS = 100
const NETWORK_PROBE_CONCURRENCY = 4
const BATCH_ACCOUNT_ACTIONS = new Set([
  'launch_browser',
  'stop_browser',
  'check_network',
  'probe_login',
  'check_consistency',
  'archive',
  'restore',
  'delete',
])

function resolveAccountProxyId(acc, profiles = []) {
  if (acc?.proxyId) return acc.proxyId
  const profile = acc?.profileId ? profiles.find((p) => p && p.id === acc.profileId) || null : null
  return profile?.proxy_id || profile?.proxy?.id || null
}

function extractNetworkProbeInfo(raw) {
  const result = raw?.result && typeof raw.result === 'object' ? raw.result : raw && typeof raw === 'object' ? raw : {}
  const ok = result.ok !== false && !result.error
  const rawLatency = result.latency_ms ?? result.latencyMs
  const latencyMs = typeof rawLatency === 'number' && Number.isFinite(rawLatency) ? Math.round(rawLatency) : null
  return {
    ok,
    exitIp: result.ip || result.exit_ip || null,
    exitCountry: result.country || result.country_code || null,
    latencyMs,
    error: ok ? null : String(result.error || result.message || 'Network check failed'),
  }
}

async function mapWithConcurrency(items, concurrency, worker) {
  const out = new Array(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      out[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return out
}

function isProfileNotFoundError(err) {
  return Boolean(
    err &&
      ((err instanceof SocialError && err.code === 'not-found') ||
        /not found|does not exist/i.test(err instanceof Error ? err.message : String(err || ''))),
  )
}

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
    loginFlow,
    teamClient,
    configStore,
    riskController,
    publishOrchestrator,
    analyticsService,
    targetCollector,
    sessionPool,
    directRegistry,
    logger,
  } = deps

  async function isDriverSidecarRunning() {
    if (typeof driver.isSidecarRunning === 'function') {
      return Boolean(driver.isSidecarRunning())
    }
    const status = typeof driver.getRuntimeStatus === 'function'
      ? await driver.getRuntimeStatus().catch(() => null)
      : null
    return Boolean(status?.sidecar?.running)
  }

  async function cleanupAccountProfile(removedAccount, { deleteProfile = true } = {}) {
    const profileId = removedAccount?.profileId || null
    if (!profileId) {
      return { profileId: null, status: 'skipped', reason: 'unassigned_profile' }
    }
    if (deleteProfile === false) {
      return { profileId, status: 'skipped', reason: 'opt_out' }
    }
    let remaining
    try {
      remaining = await accountsStore.list()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger?.warn?.('omnimux-social: shared-profile check failed during account delete', {
        profileId,
        error: message,
      })
      return {
        profileId,
        status: 'failed',
        purged: false,
        reason: 'reference_check_failed',
        error: message,
      }
    }
    const shared = remaining.filter((acc) => acc && acc.profileId === profileId)
    if (shared.length > 0) {
      return {
        profileId,
        status: 'skipped',
        reason: 'shared_by_other_accounts',
        referencingAccountIds: shared.map((acc) => acc.id),
      }
    }
    if (typeof driver.trashProfile !== 'function') {
      return { profileId, status: 'skipped', reason: 'driver_unsupported' }
    }
    if (typeof driver.isSidecarRunning === 'function') {
      if (!driver.isSidecarRunning()) {
        return {
          profileId,
          status: 'failed',
          purged: false,
          reason: 'sidecar_offline',
          error: 'Browser runtime is stopped',
        }
      }
    } else if (typeof driver.getRuntimeStatus === 'function') {
      const rt = await driver.getRuntimeStatus().catch(() => null)
      if (rt && rt.sidecar?.running === false) {
        return {
          profileId,
          status: 'failed',
          purged: false,
          reason: 'sidecar_offline',
          error: 'Browser runtime is stopped',
        }
      }
    }
    if (typeof driver.stopProfile === 'function') {
      sessionPool?.dropProfile?.(profileId)
      await driver.stopProfile({ id: profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: stopProfile before account delete cleanup warning', {
          profileId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    let alreadyMissing = false
    try {
      await driver.trashProfile({ profileId })
    } catch (err) {
      if (!isProfileNotFoundError(err)) {
        const message = err instanceof Error ? err.message : String(err)
        logger?.warn?.('omnimux-social: trashProfile on account delete failed', {
          profileId,
          error: message,
        })
        return { profileId, status: 'failed', purged: false, error: message }
      }
      alreadyMissing = true
    }
    if (typeof driver.purgeTrash === 'function') {
      try {
        await driver.purgeTrash({ profileId })
      } catch (err) {
        if (!isProfileNotFoundError(err)) {
          const message = err instanceof Error ? err.message : String(err)
          logger?.warn?.('omnimux-social: purgeTrash on account delete failed', {
            profileId,
            error: message,
          })
          return { profileId, status: 'trashed_only', purged: false, error: message }
        }
      }
    }
    return {
      profileId,
      status: 'purged',
      purged: true,
      ...(alreadyMissing ? { alreadyMissing: true } : {}),
    }
  }

  async function launchInteractiveWindow({ profileId, url, cdp = true }) {
    const useCdp = cdp !== false
    await sessionPool?.detachUserInteractive?.(profileId)
    const res = url && typeof driver.openUrl === 'function'
      ? await driver.openUrl({
          profileId,
          url,
          background: false,
          cdp: useCdp,
          reuseIfRunning: true,
          waitUntilLoad: false,
        })
      : await driver.launchProfile({
          id: profileId,
          ...(url ? { url } : {}),
          cdp: useCdp,
        })
    if (res?.reused && typeof driver.focusProfile === 'function') {
      await driver.focusProfile({ id: profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: launchInteractiveWindow focusProfile warning', {
          profileId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    return res
  }

  function normalizeExplicitProfileIds(rawList) {
    const out = []
    const seen = new Set()
    for (const raw of Array.isArray(rawList) ? rawList : [rawList]) {
      if (raw === null || raw === undefined) continue
      const pid = String(raw).trim()
      if (!pid || seen.has(pid)) continue
      seen.add(pid)
      out.push(pid)
    }
    return out
  }

  async function assertProfileIdsUsableForCaller(profileIds, caller) {
    if (caller !== 'agent') return
    const cleaned = normalizeExplicitProfileIds(profileIds)
    if (cleaned.length === 0) return
    const allAccounts = await accountsStore.list()
    assertProfilesAgentUsable(allAccounts, cleaned, caller)
  }

  async function assertNoDisabledProfilesForWildcard(caller) {
    if (caller !== 'agent') return
    const allAccounts = await accountsStore.list()
    for (const acc of Array.isArray(allAccounts) ? allAccounts : []) {
      if (!acc?.profileId) continue
      const blocker = findBlockingAccountForProfile(allAccounts, acc.profileId)
      if (blocker) assertAccountAgentUsable(blocker, caller)
    }
  }

  async function safeLoadDriverContext() {
    const [{ profiles }, { proxies }, devices] = await Promise.all([
      driver.listProfiles().catch((err) => {
        logger?.warn?.('omnimux-social: listProfiles fallback in consistency/overview', { error: err?.message })
        return { profiles: [], trash: [], groups: [] }
      }),
      driver.listProxies().catch((err) => {
        logger?.warn?.('omnimux-social: listProxies fallback in consistency/overview', { error: err?.message })
        return { proxies: [] }
      }),
      devicesStore
        ? devicesStore.list().catch((err) => {
            logger?.warn?.('omnimux-social: devicesStore.list fallback in consistency/overview', { error: err?.message })
            return []
          })
        : Promise.resolve([]),
    ])
    return { profiles, proxies, devices }
  }

  async function enrichAccounts(accountsList) {
    const [{ profiles, proxies, devices }, allAccounts] = await Promise.all([
      safeLoadDriverContext(),
      accountsStore.list(),
    ])
    const leases = deviceDriver?.getAllLeases?.() || {}
    const boundCounts = new Map()
    for (const item of allAccounts) {
      if (item && item.status !== 'archived' && item.runtimeKind === 'device' && item.deviceId) {
        boundCounts.set(item.deviceId, (boundCounts.get(item.deviceId) || 0) + 1)
      }
    }
    return accountsList.map((acc) => {
      const isDevice = acc.runtimeKind === 'device'
      const device = isDevice && acc.deviceId ? devices.find((d) => d.id === acc.deviceId) || null : null
      const lease = device ? leases[device.id] || null : null
      const profile = !isDevice && acc.profileId ? profiles.find((p) => p.id === acc.profileId) || null : null
      const proxyId = !isDevice ? (acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null) : null
      const proxy = proxyId ? proxies.find((px) => px.id === proxyId) || profile?.proxy || null : (!isDevice ? profile?.proxy || null : null)
      const consistency = evaluateAccountConsistency({
        account: acc,
        accounts: allAccounts,
        profiles,
        proxies,
        devices,
      })
      return {
        ...acc,
        runtimeKind: isDevice ? 'device' : 'browser',
        profileName: profile?.name || null,
        profilePersona: profile?.persona_id || profile?.persona || null,
        profileRunning: Boolean(profile && (profile.running === true || profile.status === 'running')),
        deviceName: device?.name || null,
        deviceModel: device?.model || null,
        deviceOsVersion: device?.osVersion || null,
        deviceTransport: device?.transport || null,
        deviceHost: device?.host || null,
        deviceWdaPort: device?.wdaPort || null,
        deviceStatus: device?.status || null,
        deviceWdaReady: Boolean(device?.wdaReady),
        deviceNetworkNote: device?.networkNote || null,
        deviceExitTag: device?.exitTag || null,
        deviceLeaseAccountId: lease?.accountId || null,
        deviceLeasePurpose: lease?.purpose || null,
        deviceBoundCount: device ? (boundCounts.get(device.id) || 0) : 0,
        resolvedProxyId: proxyId,
        proxyLabel: proxy ? `${proxy.name || proxy.host}${proxy.last_country ? ` (${proxy.last_country})` : ''}` : null,
        proxyKind: proxy?.kind || proxy?.scheme || proxy?.protocol || null,
        proxyLatencyMs: typeof proxy?.last_latency_ms === 'number' ? proxy.last_latency_ms : typeof proxy?.latency_ms === 'number' ? proxy.latency_ms : null,
        proxyLastOk: typeof proxy?.last_ok === 'boolean' ? proxy.last_ok : typeof proxy?.ok === 'boolean' ? proxy.ok : null,
        proxyLastError: proxy?.last_error || proxy?.error || null,
        proxyCheckedAt: proxy?.last_checked_at || proxy?.checked_at || null,
        exitIp: proxy?.last_ip || null,
        exitCountry: proxy?.last_country || null,
        consistency,
      }
    })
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
      safeLoadDriverContext(),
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
    const [runtime, accounts, team, driverCtx, records, deviceHostStatus] = await Promise.all([
      driver.getRuntimeStatus(),
      listAccounts(),
      teamClient.getStatus(),
      riskController ? safeLoadDriverContext() : Promise.resolve({ profiles: [], proxies: [], devices: [] }),
      publishOrchestrator ? publishOrchestrator.listRecords() : Promise.resolve([]),
      deviceDriver?.getHostStatus?.().catch(() => null) ?? Promise.resolve(null),
    ])
    const rows = accounts.accounts || []
    const devices = driverCtx.devices || []
    const summary = {
      accountsTotal: rows.length,
      activeAccounts: rows.filter((a) => a.status === 'active').length,
      loggedInAccounts: rows.filter((a) => a.loginState === 'logged_in').length,
      agentUsableAccounts: rows.filter((a) => a.agent_usable === true).length,
      highRiskAccounts: rows.filter((a) => a.consistency?.level === 'high').length,
      warnAccounts: rows.filter((a) => a.consistency?.level === 'warn').length,
      deviceAccounts: rows.filter((a) => a.runtimeKind === 'device').length,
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
      residentSessions: getResidentSessions(),
      accountStats: summary,
      devicesSummary: {
        supported: deviceHostStatus?.supported ?? process.platform === 'darwin',
        total: devices.length,
        ready: devices.filter((d) => d.status === 'ready').length,
        toolchain: deviceHostStatus,
      },
      ...(riskOverview ? { riskSummary: riskOverview.summary } : {}),
      ...(publishSummary ? { publishSummary } : {}),
    }
  }

  async function listAccounts(filter = {}) {
    const filtered = await accountsStore.list(filter)
    const enriched = await enrichAccounts(filtered)
    const groups = [...new Set((await accountsStore.list()).map((a) => a.group).filter(Boolean))].sort()
    return {
      ok: true,
      accounts: enriched,
      groups,
    }
  }

  async function getAccount(id) {
    const acc = await accountsStore.getById(id)
    const [enriched] = await enrichAccounts([acc])
    return { ok: true, account: enriched }
  }

  async function manageAccount(params = {}, opts = {}) {
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    if (caller === 'agent' && (Object.hasOwn(params, 'agent_usable') || Object.hasOwn(params, 'agentUsable'))) {
      throw new SocialError(
        'account-permission-owner-only',
        'Only direct owner clicks in the UI can toggle agent_usable',
      )
    }

    switch (action) {
      case 'create': {
        if (caller === 'agent' && params.profileId) {
          await assertProfileIdsUsableForCaller([params.profileId], caller)
        }
        const wantsDevice = params.runtimeKind === 'device' || Boolean(params.deviceId)
        if (wantsDevice) {
          if (params.deviceProvider === 'cloud') {
            throw new SocialError('provider-unavailable', '云设备暂未开放，请选择本地设备')
          }
          if (!params.deviceId && params.allowUnbound !== true) {
            throw new SocialError('invalid-input', '创建手机设备账号时请先选择或连接本地 iOS 设备')
          }
          if (params.deviceId && devicesStore) {
            await devicesStore.getById(params.deviceId)
          }
        }
        let created = await accountsStore.create(params, { caller })
        if (
          created.runtimeKind !== 'device' &&
          !created.profileId &&
          params.autoCreateProfile !== false &&
          typeof driver.upsertProfile === 'function' &&
          (await isDriverSidecarRunning())
        ) {
          try {
            const handleSlug = created.handle.replace(/^@/, '') || created.id
            const createdProf = await driver.upsertProfile({
              name: params.profileName || `${created.platform}-${handleSlug}-${Date.now().toString(36)}`,
              ...(created.proxyId ? { proxyId: created.proxyId } : {}),
              ...(created.group && created.group !== 'default' ? { tags: [created.group] } : {}),
            })
            const profileId = createdProf?.profile?.id || createdProf?.id || null
            if (profileId) {
              created = await accountsStore.update(created.id, { profileId }, { caller })
            }
          } catch (err) {
            logger?.warn?.('omnimux-social: autoCreateProfile on create skipped', {
              accountId: created.id,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
        const [enriched] = await enrichAccounts([created])
        return { ok: true, account: enriched }
      }
      case 'update': {
        const targetId = params.accountId || params.id
        if (caller === 'agent') {
          const existing = await accountsStore.getById(targetId)
          assertAccountAgentUsable(existing, caller)
          if (params.profileId) {
            await assertProfileIdsUsableForCaller([params.profileId], caller)
          }
        }
        if (params.deviceId && devicesStore) {
          await devicesStore.getById(params.deviceId)
        }
        const updated = await accountsStore.update(targetId, params, { caller })
        if (
          updated.runtimeKind !== 'device' &&
          params.proxyId !== undefined &&
          updated.profileId &&
          typeof driver.upsertProfile === 'function' &&
          (await isDriverSidecarRunning())
        ) {
          await driver.upsertProfile({ id: updated.profileId, proxyId: updated.proxyId }).catch((err) => {
            logger?.warn?.('omnimux-social: sync proxyId to 1:1 profile warning', {
              accountId: updated.id,
              profileId: updated.profileId,
              error: err instanceof Error ? err.message : String(err),
            })
          })
        }
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'bind_profile': {
        const accountId = params.accountId || params.id
        const acc = await accountsStore.getById(accountId)
        assertAccountAgentUsable(acc, caller)
        if (params.profileId) {
          await assertProfileIdsUsableForCaller([params.profileId], caller)
        }
        let profileId = params.profileId || acc.profileId || null
        if (!profileId && params.createProfile !== false) {
          const createdProf = await driver.upsertProfile({
            name: params.profileName || `${acc.platform}-${acc.handle.replace(/^@/, '')}`,
            proxyId: params.proxyId ?? acc.proxyId ?? null,
            ...(acc.group && acc.group !== 'default' ? { tags: [acc.group] } : {}),
          })
          profileId = createdProf?.profile?.id || null
        }
        const updated = await accountsStore.update(
          accountId,
          {
            profileId,
            ...(params.proxyId !== undefined ? { proxyId: params.proxyId } : {}),
          },
          { caller },
        )
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'launch_environment':
      case 'launch_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          if (!acc.deviceId) {
            throw new SocialError('invalid-input', '该手机账号尚未绑定本地 iOS 设备，请先在详情中绑定设备')
          }
          if (!deviceDriver) {
            throw new SocialError('runtime-unavailable', '本地 iOS 设备驱动未初始化')
          }
          deviceDriver.acquireLease({
            deviceId: acc.deviceId,
            accountId: acc.id,
            purpose: 'interactive',
            forceSwitch: params.forceSwitch === true,
          })
          let health
          let launchRes = null
          let warning = null
          try {
            health = await deviceDriver.connect(acc.deviceId)
            try {
              launchRes = await deviceDriver.launchPlatformApp(acc.deviceId, acc.platform, params.bundleId)
              if (launchRes?.warning) warning = launchRes.warning
            } catch (launchErr) {
              warning = launchErr instanceof Error ? launchErr.message : String(launchErr)
            }
          } catch (connErr) {
            deviceDriver.releaseLease({ deviceId: acc.deviceId, accountId: acc.id })
            throw connErr
          }
          await accountsStore.update(acc.id, { lastUsedAt: new Date().toISOString() }, { caller: 'ui' }).catch((err) => {
            logger?.warn?.('omnimux-social: lastUsedAt update warning', { error: err?.message })
          })
          const [enriched] = await enrichAccounts([acc])
          return {
            ok: true,
            runtimeKind: 'device',
            accountId: acc.id,
            deviceId: acc.deviceId,
            bundleId: launchRes?.bundleId || IOS_PLATFORM_BUNDLE_IDS[acc.platform] || null,
            wdaReady: Boolean(health?.wdaReady),
            screenInfo: health?.screenInfo || null,
            device: health?.device || null,
            streamUrl: `/omnimux/social/devices/${encodeURIComponent(acc.deviceId)}/stream`,
            screenshotUrl: `/omnimux/social/devices/${encodeURIComponent(acc.deviceId)}/screenshot`,
            ...(warning || health?.problem ? { warning: warning || health?.problem } : {}),
            account: enriched,
          }
        }
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未初始化独立浏览器环境，请先初始化后再启动')
        }
        const explicitUrl = validateNavigationUrl(params.url)
        const targetUrl = explicitUrl || resolveAccountProfileUrl(acc)
        const launchRes = await launchInteractiveWindow({
          profileId: acc.profileId,
          url: targetUrl,
          cdp: params.cdp !== false,
        })
        await accountsStore.update(acc.id, { lastUsedAt: new Date().toISOString() }, { caller: 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: lastUsedAt update warning', { error: err?.message })
        })
        return {
          ok: true,
          runtimeKind: 'browser',
          accountId: acc.id,
          profileId: acc.profileId,
          url: targetUrl,
          reused: Boolean(launchRes?.reused),
          launch: launchRes?.launch,
        }
      }
      case 'stop_environment':
      case 'stop_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          const released = acc.deviceId
            ? deviceDriver?.releaseLease?.({ deviceId: acc.deviceId, accountId: acc.id }) || { released: false }
            : { released: false }
          return { ok: true, runtimeKind: 'device', accountId: acc.id, deviceId: acc.deviceId, stopped: Boolean(released.released) }
        }
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未初始化独立浏览器环境')
        }
        sessionPool?.dropProfile?.(acc.profileId)
        const stopRes = await driver.stopProfile({ id: acc.profileId })
        return { ok: true, runtimeKind: 'browser', accountId: acc.id, profileId: acc.profileId, stopped: stopRes.stopped }
      }
      case 'probe_login': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          if (!acc.deviceId || !deviceDriver) {
            const [enriched] = await enrichAccounts([acc])
            return {
              ok: true,
              runtimeKind: 'device',
              probe: { loginState: acc.loginState, deviceStatus: 'offline', wdaReady: false, message: '未绑定设备或驱动不可用' },
              account: enriched,
            }
          }
          const health = await deviceDriver.getHealth(acc.deviceId)
          const [enriched] = await enrichAccounts([acc])
          return {
            ok: true,
            runtimeKind: 'device',
            probe: {
              loginState: acc.loginState,
              deviceStatus: health.device?.status || 'offline',
              wdaReady: Boolean(health.wdaReady),
              activeBundleId: health.activeApp?.bundleId || null,
              probedAt: new Date().toISOString(),
              message: health.problem || (health.wdaReady ? '设备在线，请在投屏内核对当前登录账号' : '设备未就绪'),
            },
            account: enriched,
          }
        }
        const probe = await probeAccountLogin({ account: acc, driver, logger })
        const updated = await accountsStore.update(
          acc.id,
          { loginState: probe.loginState, lastProbedAt: probe.probedAt },
          { caller: 'ui' },
        )
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, probe, account: enriched }
      }
      case 'start_login': {
        if (!loginFlow) throw new SocialError('runtime-unavailable', 'Interactive login flow manager is not configured')
        if (caller === 'agent') {
          if (params.accountId) {
            const acc = await accountsStore.getById(params.accountId)
            assertAccountAgentUsable(acc, caller)
          }
          if (params.profileId) {
            await assertProfileIdsUsableForCaller([params.profileId], caller)
          }
        }
        return loginFlow.startLogin(params, { caller })
      }
      case 'confirm_device_login': {
        if (!loginFlow || typeof loginFlow.confirmDeviceLogin !== 'function') {
          throw new SocialError('runtime-unavailable', 'Interactive login flow manager does not support device login confirmation')
        }
        const res = await loginFlow.confirmDeviceLogin(params, { caller })
        if (res.account) {
          const [enriched] = await enrichAccounts([res.account])
          return { ...res, account: enriched, session: res.session ? { ...res.session, account: enriched } : res.session }
        }
        return res
      }
      case 'login_status': {
        if (!loginFlow) throw new SocialError('runtime-unavailable', 'Interactive login flow manager is not configured')
        if (params.sessionId) {
          const session = loginFlow.getSession(params.sessionId)
          if (session.account) {
            try {
              const [enriched] = await enrichAccounts([session.account])
              return { ok: true, session: { ...session, account: enriched } }
            } catch (err) {
              logger?.warn?.('omnimux-social: login_status enrichAccounts fallback', {
                sessionId: session.id,
                error: err instanceof Error ? err.message : String(err),
              })
              return { ok: true, session }
            }
          }
          return { ok: true, session }
        }
        return { ok: true, sessions: loginFlow.listSessions() }
      }
      case 'cancel_login': {
        if (!loginFlow) throw new SocialError('runtime-unavailable', 'Interactive login flow manager is not configured')
        if (caller === 'agent' && params.sessionId) {
          const session = loginFlow.getSession(params.sessionId)
          if (session?.accountId) {
            const acc = await accountsStore.getById(session.accountId)
            assertAccountAgentUsable(acc, caller)
          }
          if (session?.profileId) {
            await assertProfileIdsUsableForCaller([session.profileId], caller)
          }
        }
        return loginFlow.cancelSession(params.sessionId)
      }
      case 'archive': {
        const targetId = params.accountId || params.id
        if (caller === 'agent') {
          const existing = await accountsStore.getById(targetId)
          assertAccountAgentUsable(existing, caller)
        }
        const updated = await accountsStore.update(targetId, { status: 'archived' }, { caller })
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'restore': {
        const targetId = params.accountId || params.id
        if (caller === 'agent') {
          const existing = await accountsStore.getById(targetId)
          assertAccountAgentUsable(existing, caller)
        }
        const updated = await accountsStore.update(targetId, { status: 'active' }, { caller })
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'delete': {
        const guard = requireConfirm(params.confirm, 'delete_account')
        if (guard) return guard
        const targetId = params.accountId || params.id
        if (caller === 'agent') {
          const existing = await accountsStore.getById(targetId)
          assertAccountAgentUsable(existing, caller)
        }
        const removed = await accountsStore.remove(targetId)
        await analyticsService?.deleteAccountData?.(targetId)?.catch?.((err) => {
          logger?.warn?.('omnimux-social: analytics deleteAccountData warning', {
            accountId: targetId,
            error: err instanceof Error ? err.message : String(err),
          })
        })
        if (removed.runtimeKind === 'device') {
          deviceDriver?.releaseLeasesForAccount?.(targetId)
          return {
            ok: true,
            deleted: removed,
            profileCleanup: { profileId: null, status: 'skipped', reason: 'device_account_preserves_device' },
          }
        }
        const profileCleanup = await cleanupAccountProfile(removed, {
          deleteProfile: params.deleteProfile !== false,
        })
        return { ok: true, deleted: removed, profileCleanup }
      }
      case 'check_network': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          const device = acc.deviceId && devicesStore ? await devicesStore.getById(acc.deviceId).catch(() => null) : null
          return {
            ok: true,
            accountId: acc.id,
            handle: acc.handle,
            runtimeKind: 'device',
            deviceId: acc.deviceId || null,
            proxyId: null,
            status: 'skipped',
            reason: 'local_device_network',
            networkNote: device?.networkNote || null,
            exitTag: device?.exitTag || null,
            exitIp: null,
            exitCountry: null,
            latencyMs: null,
            error: null,
          }
        }
        let proxyId = acc.proxyId || null
        if (!proxyId && acc.profileId) {
          const { profiles } = await safeLoadDriverContext()
          proxyId = resolveAccountProxyId(acc, profiles)
        }
        if (!proxyId) {
          return {
            ok: true,
            accountId: acc.id,
            handle: acc.handle,
            proxyId: null,
            status: 'skipped',
            reason: 'direct_connection',
            exitIp: null,
            exitCountry: null,
            latencyMs: null,
            error: null,
          }
        }
        const raw = await driver.checkProxy({ proxyId, action: 'check', geoipPath: params.geoipPath })
        const probe = extractNetworkProbeInfo(raw)
        return {
          ok: probe.ok,
          accountId: acc.id,
          handle: acc.handle,
          proxyId,
          status: probe.ok ? 'ok' : 'failed',
          ...probe,
        }
      }
      case 'batch': {
        const batchAction = String(params.batchAction || '').trim()
        if (!BATCH_ACCOUNT_ACTIONS.has(batchAction)) {
          throw new SocialError(
            'invalid-input',
            `Unsupported batchAction "${batchAction}". Allowed: ${[...BATCH_ACCOUNT_ACTIONS].join(', ')}`,
          )
        }
        const rawIds = Array.isArray(params.accountIds) ? params.accountIds : []
        const seenIds = new Set()
        const accountIds = []
        for (const item of rawIds) {
          const id = typeof item === 'string' ? item.trim() : ''
          if (id && !seenIds.has(id)) {
            seenIds.add(id)
            accountIds.push(id)
          }
        }
        if (accountIds.length === 0) {
          throw new SocialError('invalid-input', 'accountIds must be a non-empty array of account IDs')
        }
        if (accountIds.length > MAX_BATCH_ACCOUNTS) {
          throw new SocialError('invalid-input', `accountIds exceeds maximum batch size of ${MAX_BATCH_ACCOUNTS}`)
        }
        if (batchAction === 'delete') {
          const guard = requireConfirm(params.confirm, 'batch_delete_accounts')
          if (guard) return guard
        }

        let results
        if (batchAction === 'check_network') {
          const { profiles } = await safeLoadDriverContext()
          const resolved = await Promise.all(
            accountIds.map(async (accountId) => {
              try {
                const acc = await accountsStore.getById(accountId)
                assertAccountAgentUsable(acc, caller)
                return { accountId, acc, proxyId: resolveAccountProxyId(acc, profiles), error: null }
              } catch (err) {
                return { accountId, acc: null, proxyId: null, error: err instanceof Error ? err.message : String(err) }
              }
            }),
          )
          const uniqueProxyIds = [...new Set(resolved.map((r) => r.proxyId).filter(Boolean))]
          const proxyOutcomes = new Map()
          await mapWithConcurrency(uniqueProxyIds, NETWORK_PROBE_CONCURRENCY, async (proxyId) => {
            try {
              const raw = await driver.checkProxy({ proxyId, action: 'check', geoipPath: params.geoipPath })
              proxyOutcomes.set(proxyId, extractNetworkProbeInfo(raw))
            } catch (err) {
              proxyOutcomes.set(proxyId, {
                ok: false,
                exitIp: null,
                exitCountry: null,
                latencyMs: null,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          })
          results = resolved.map((entry) => {
            if (entry.error || !entry.acc) {
              return { accountId: entry.accountId, handle: null, proxyId: null, status: 'failed', ok: false, error: entry.error || 'Account not found' }
            }
            if (entry.acc.runtimeKind === 'device') {
              return { accountId: entry.accountId, handle: entry.acc.handle, proxyId: null, status: 'skipped', ok: true, reason: 'local_device_network' }
            }
            if (!entry.proxyId) {
              return { accountId: entry.accountId, handle: entry.acc.handle, proxyId: null, status: 'skipped', ok: true, reason: 'direct_connection' }
            }
            const probe = proxyOutcomes.get(entry.proxyId)
            return {
              accountId: entry.accountId,
              handle: entry.acc.handle,
              proxyId: entry.proxyId,
              status: probe.ok ? 'ok' : 'failed',
              ...probe,
            }
          })
        } else {
          const profilesCtx = batchAction === 'stop_browser' ? await safeLoadDriverContext() : null
          results = []
          for (const accountId of accountIds) {
            let acc = null
            try {
              acc = await accountsStore.getById(accountId)
              if (batchAction !== 'check_consistency') {
                assertAccountAgentUsable(acc, caller)
              }
              if (batchAction === 'launch_browser' || batchAction === 'probe_login') {
                const isDevice = acc.runtimeKind === 'device'
                if ((!isDevice && !acc.profileId) || (isDevice && !acc.deviceId)) {
                  results.push({ accountId, handle: acc.handle, status: 'skipped', ok: true, reason: isDevice ? 'unassigned_device' : 'unassigned_profile' })
                  continue
                }
                const res = await manageAccount(
                  batchAction === 'launch_browser'
                    ? { action: 'launch_browser', accountId, url: params.url, cdp: params.cdp, forceSwitch: params.forceSwitch }
                    : { action: 'probe_login', accountId },
                  { caller },
                )
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              } else if (batchAction === 'stop_browser') {
                if (acc.runtimeKind === 'device') {
                  const res = await manageAccount({ action: 'stop_browser', accountId }, { caller })
                  results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
                  continue
                }
                const profile = acc.profileId ? profilesCtx.profiles.find((p) => p && p.id === acc.profileId) || null : null
                const isRunning = Boolean(profile && (profile.running === true || profile.status === 'running'))
                if (!acc.profileId || !isRunning) {
                  results.push({
                    accountId,
                    handle: acc.handle,
                    status: 'skipped',
                    ok: true,
                    reason: !acc.profileId ? 'unassigned_profile' : 'not_running',
                  })
                  continue
                }
                const res = await manageAccount({ action: 'stop_browser', accountId }, { caller })
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              } else if (batchAction === 'check_consistency') {
                const res = await checkConsistency({ accountId })
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              } else if (batchAction === 'archive' || batchAction === 'restore') {
                const res = await manageAccount({ action: batchAction, accountId }, { caller })
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              } else if (batchAction === 'delete') {
                const res = await manageAccount(
                  {
                    action: 'delete',
                    accountId,
                    confirm: true,
                    ...(params.deleteProfile !== undefined ? { deleteProfile: params.deleteProfile } : {}),
                  },
                  { caller },
                )
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              }
            } catch (err) {
              results.push({
                accountId,
                handle: acc?.handle || null,
                status: 'failed',
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }
        }

        const succeeded = results.filter((r) => r.status === 'ok').length
        const failed = results.filter((r) => r.status === 'failed').length
        const skipped = results.filter((r) => r.status === 'skipped').length
        return {
          ok: failed === 0,
          batchAction,
          total: results.length,
          succeeded,
          failed,
          skipped,
          results,
        }
      }
      default:
        throw new SocialError('invalid-input', `Unknown account action "${action}"`)
    }
  }

  async function checkConsistency({ accountId } = {}) {
    const [allAccounts, { profiles, proxies, devices }] = await Promise.all([
      accountsStore.list(),
      safeLoadDriverContext(),
    ])
    if (accountId) {
      const target = allAccounts.find((a) => a.id === accountId)
      if (!target) throw new SocialError('not-found', `Account "${accountId}" not found`)
      return {
        ok: true,
        result: evaluateAccountConsistency({ account: target, accounts: allAccounts, profiles, proxies, devices }),
      }
    }
    return {
      ok: true,
      ...evaluateMatrixConsistency({ accounts: allAccounts, profiles, proxies, devices }),
    }
  }

  async function manageDevices(params = {}, opts = {}) {
    if (!devicesStore || !deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device subsystem is not configured')
    }
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'list').trim()

    switch (action) {
      case 'list': {
        const [devices, hostStatus, accounts] = await Promise.all([
          devicesStore.list(params),
          deviceDriver.getHostStatus().catch(() => null),
          accountsStore.list().catch(() => []),
        ])
        const leases = deviceDriver.getAllLeases()
        const enriched = devices.map((d) => ({
          ...d,
          lease: leases[d.id] || null,
          boundAccountCount: accounts.filter((a) => a && a.status !== 'archived' && a.runtimeKind === 'device' && a.deviceId === d.id).length,
        }))
        return {
          ok: true,
          supported: hostStatus?.supported ?? process.platform === 'darwin',
          toolchain: hostStatus,
          devices: enriched,
          leases,
        }
      }
      case 'get': {
        const deviceId = params.deviceId || params.id
        const device = await devicesStore.getById(deviceId)
        const lease = deviceDriver.getLease(device.id)
        const accounts = await accountsStore.list({ runtimeKind: 'device', deviceId: device.id }).catch(() => [])
        return {
          ok: true,
          device: {
            ...device,
            lease,
            boundAccountCount: accounts.filter((a) => a.status !== 'archived').length,
          },
        }
      }
      case 'discover':
        return deviceDriver.discover()
      case 'register':
      case 'upsert': {
        const saved = await devicesStore.upsert(params.device || params)
        if (params.autoConnect !== false) {
          try {
            const health = await deviceDriver.connect(saved.id)
            return { ok: true, device: health.device, health }
          } catch (err) {
            const current = await devicesStore.getById(saved.id).catch(() => saved)
            return {
              ok: true,
              device: current,
              warning: err instanceof Error ? err.message : String(err),
            }
          }
        }
        return { ok: true, device: saved }
      }
      case 'update': {
        const deviceId = params.deviceId || params.id
        const updated = await devicesStore.update(deviceId, params)
        return { ok: true, device: updated }
      }
      case 'connect':
        return deviceDriver.connect(params.deviceId || params.id)
      case 'disconnect':
        return deviceDriver.disconnect(params.deviceId || params.id)
      case 'health':
        return deviceDriver.getHealth(params.deviceId || params.id)
      case 'release_lease': {
        const deviceId = params.deviceId || params.id
        await devicesStore.getById(deviceId)
        const res = deviceDriver.releaseLease({ deviceId, accountId: params.accountId })
        return { ok: true, deviceId, ...res }
      }
      case 'launch_app': {
        const deviceId = params.deviceId || params.id
        return deviceDriver.launchPlatformApp(deviceId, params.platform, params.bundleId)
      }
      case 'remote_action': {
        const deviceId = params.deviceId || params.id
        const remoteKind = String(params.remoteAction || params.operation || '').trim()
        if (!remoteKind) {
          throw new SocialError('invalid-input', 'remoteAction is required (tap, swipe, type, pasteboard, home, wake, unlock, active_app, screen_info)')
        }
        return deviceDriver.performAction(deviceId, { ...params, action: remoteKind })
      }
      case 'import_media': {
        const deviceId = params.deviceId || params.id
        const mediaHash = String(params.mediaHash || '').trim().toLowerCase()
        if (!mediaHash || !/^[a-f0-9]{64}$/.test(mediaHash)) {
          throw new SocialError('invalid-input', 'Valid 64-hex mediaHash from staged media is required')
        }
        if (!publishOrchestrator) {
          throw new SocialError('runtime-unavailable', 'Publish media store is not configured')
        }
        const preview = await publishOrchestrator.openMediaPreview(mediaHash)
        const res = await deviceDriver.importStagedMedia(deviceId, preview)
        return { ok: true, deviceId, mediaHash, ...res }
      }
      case 'remove': {
        const guard = requireConfirm(params.confirm, 'remove_device')
        if (guard) return guard
        const deviceId = params.deviceId || params.id
        await devicesStore.getById(deviceId)
        const boundAccounts = (await accountsStore.list()).filter(
          (acc) => acc && acc.status !== 'archived' && acc.runtimeKind === 'device' && acc.deviceId === deviceId,
        )
        if (boundAccounts.length > 0 && params.detachAccounts !== true) {
          throw new SocialError(
            'conflict',
            `设备仍绑定了 ${boundAccounts.length} 个账号，请先改绑或确认解绑后再移除设备`,
            { deviceId, boundAccounts: boundAccounts.map((a) => ({ id: a.id, handle: a.handle, platform: a.platform })) },
          )
        }
        for (const acc of boundAccounts) {
          await accountsStore.update(acc.id, { deviceId: null }, { caller })
        }
        await deviceDriver.disconnect(deviceId).catch((err) => {
          logger?.warn?.('omnimux-social: device disconnect during remove warning', { deviceId, error: err?.message })
        })
        const removed = await devicesStore.remove(deviceId)
        return { ok: true, deleted: removed, detachedCount: boundAccounts.length }
      }
      default:
        throw new SocialError('invalid-input', `Unknown device action "${action}"`)
    }
  }

  async function getDeviceScreenshot(deviceId) {
    if (!deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device driver is not configured')
    }
    return deviceDriver.getScreenshot(deviceId)
  }

  async function openDeviceMjpegStream(deviceId, signal) {
    if (!deviceDriver) {
      throw new SocialError('runtime-unavailable', 'Local iOS device driver is not configured')
    }
    return deviceDriver.openMjpegStream(deviceId, signal)
  }

  async function manageRuntime(params = {}, opts = {}) {
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    switch (action) {
      case 'status':
        return getOverview()
      case 'ensure_ready':
        return typeof driver.ensureReady === 'function'
          ? driver.ensureReady({
              autoInstall: Boolean(params.autoInstall),
              requireCore: params.requireCore !== false,
              force: Boolean(params.force),
            })
          : driver.startSidecar()
      case 'start':
        return driver.startSidecar()
      case 'stop':
        if (params.stopProfiles) {
          await sessionPool?.releaseAll?.('sidecar-stop')
        } else {
          await sessionPool?.clearAll?.()
        }
        return driver.stopSidecar({ stopProfiles: Boolean(params.stopProfiles) })
      case 'restart':
        await sessionPool?.clearAll?.()
        return driver.restartSidecar()
      case 'release_sessions': {
        if (!sessionPool) {
          return { ok: true, released: false, releasedCount: 0, residentSessions: { count: 0, sessions: [] } }
        }
        if (params.profileId) {
          await assertProfileIdsUsableForCaller([params.profileId], caller)
        }
        const res = params.profileId
          ? await sessionPool.releaseProfile(params.profileId, 'manual-release')
          : await sessionPool.releaseAll('manual-release')
        return { ok: true, ...res, residentSessions: getResidentSessions() }
      }
      case 'install_agent':
        return driver.installRuntime({ reuseStandalone: false })
      case 'reuse_standalone':
        return driver.installRuntime({ reuseStandalone: true })
      case 'install_core':
        return driver.downloadCore()
      case 'cancel_install':
        return { ok: true, installer: driver.cancelInstall(params.target || 'all') }
      case 'clear_cache': {
        const guard = requireConfirm(params.confirm, 'clear_cache')
        if (guard) return guard
        return driver.clearCache()
      }
      case 'configure_paths': {
        if (caller === 'agent') {
          throw new SocialError('permission-denied', 'configure_paths is restricted to direct UI settings')
        }
        const guard = requireConfirm(params.confirm, 'configure_paths')
        if (guard) return guard
        const cfg = await driver.configurePaths({
          agentPath: params.agentPath,
          corePath: params.corePath,
          autoStartSidecar: params.autoStartSidecar,
          residentSessions: params.residentSessions,
          sessionIdleSeconds: params.sessionIdleSeconds,
          maxLiveProfiles: params.maxLiveProfiles,
          backgroundWindowStrategy: params.backgroundWindowStrategy,
          collectionTransportModes: params.collectionTransportModes,
        })
        if (params.residentSessions === false) {
          await sessionPool?.releaseAll?.('resident-disabled')
        }
        return { ok: true, config: redactAny(cfg) }
      }
      case 'probe_mcp':
        return { ok: true, mcp: await driver.probeMcp() }
      case 'reconnect_mcp':
        return { ok: true, mcp: await driver.reconnectMcp() }

      // Profiles
      case 'list_profiles': {
        if (typeof params.query === 'string') {
          const needle = params.query.trim().toLowerCase()
          const listed = await driver.listProfiles({})
          const profiles = Array.isArray(listed?.profiles)
            ? (needle ? listed.profiles.filter((p) => JSON.stringify(p).toLowerCase().includes(needle)) : listed.profiles)
            : []
          return { ok: true, ...listed, profiles }
        }
        return { ok: true, ...(await driver.listProfiles(params.query || {})) }
      }
      case 'list_personas':
        return { ok: true, ...(await driver.listPersonas()) }
      case 'upsert_profile': {
        const profileInput = params.profile || params
        if (typeof profileInput?.id === 'string' && profileInput.id.trim()) {
          await assertProfileIdsUsableForCaller([profileInput.id], caller)
        }
        return driver.upsertProfile(profileInput)
      }
      case 'batch_profiles':
        return driver.batchCreateProfiles(params)
      case 'launch_profile': {
        const profileId = params.profileId || params.id
        await assertProfileIdsUsableForCaller([profileId], caller)
        const cdp = params.cdp !== false
        let targetUrl = validateNavigationUrl(params.url)
        if (!targetUrl && profileId) {
          const nonArchived = (await accountsStore.list().catch(() => []))
            .filter((a) => a && a.profileId === profileId && a.status !== 'archived')
          const boundAccount = nonArchived.find((a) => a.status === 'active') || nonArchived[0] || null
          if (boundAccount) {
            const listed = typeof driver.listProfiles === 'function'
              ? await driver.listProfiles().catch(() => ({ profiles: [] }))
              : { profiles: [] }
            const prof = Array.isArray(listed?.profiles)
              ? listed.profiles.find((p) => p && p.id === profileId)
              : null
            const hasCustomStartUrls = Array.isArray(prof?.start_urls) && prof.start_urls.some((u) => String(u || '').trim())
            if (!hasCustomStartUrls) {
              targetUrl = resolveAccountProfileUrl(boundAccount)
            }
          }
        }
        const res = await launchInteractiveWindow({ profileId, url: targetUrl || undefined, cdp })
        return {
          ok: true,
          id: profileId,
          profileId,
          ...(targetUrl ? { url: targetUrl } : {}),
          reused: Boolean(res?.reused),
          launch: res?.launch,
        }
      }
      case 'stop_profile': {
        const targetProfileId = params.profileId || params.id
        await assertProfileIdsUsableForCaller([targetProfileId], caller)
        sessionPool?.dropProfile?.(targetProfileId)
        return driver.stopProfile({ id: targetProfileId })
      }
      case 'clone':
      case 'clone_profile':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.cloneProfile({ profileId: params.profileId, name: params.name, count: params.count })
      case 'rerandomize':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.randomizeFingerprint({
          profileId: params.profileId,
          persona: params.persona,
          personaId: params.personaId || params.persona_id,
        })
      case 'reset_fingerprint':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.resetFingerprint({ profileId: params.profileId })
      case 'trash':
      case 'trash_profile':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        sessionPool?.dropProfile?.(params.profileId)
        return driver.trashProfile({ profileId: params.profileId })
      case 'trash_list':
        return { ok: true, ...(await driver.listTrash()) }
      case 'restore_profile':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.restoreTrash({ profileId: params.profileId })
      case 'purge': {
        const guard = requireConfirm(params.confirm, 'purge_profile')
        if (guard) return guard
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.purgeTrash({ profileId: params.profileId })
      }
      case 'detect_suite':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.checkFingerprint({ profileId: params.profileId, detectUrl: params.detectUrl })

      // Proxies
      case 'list_proxies':
        return { ok: true, ...(await driver.listProxies()) }
      case 'upsert_proxy':
        return driver.upsertProxy(params.proxy || params)
      case 'import_proxies':
        return driver.importProxies(params)
      case 'check_proxy':
        return driver.checkProxy({ proxyId: params.proxyId, action: 'check', geoipPath: params.geoipPath })
      case 'diagnose_proxy':
        return driver.checkProxy({ proxyId: params.proxyId, action: 'diagnose', geoipPath: params.geoipPath })
      case 'rotate_proxy':
        return driver.checkProxy({ proxyId: params.proxyId, action: 'rotate', geoipPath: params.geoipPath })
      case 'delete_proxy': {
        const guard = requireConfirm(params.confirm, 'delete_proxy')
        if (guard) return guard
        return driver.deleteProxy({ proxyId: params.proxyId })
      }

      // Blocklists
      case 'list_blocklists':
        return { ok: true, ...(await driver.listBlocklists()) }
      case 'get_blocklist':
        return driver.getBlocklist({ name: params.name })
      case 'save_blocklist':
        return driver.saveBlocklist({ name: params.name, content: params.content, text: params.text })
      case 'bind_blocklist':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.bindBlocklist({ profileId: params.profileId, blocklists: params.blocklists })
      case 'delete_blocklist': {
        const guard = requireConfirm(params.confirm, 'delete_blocklist')
        if (guard) return guard
        return driver.deleteBlocklist({ name: params.name })
      }

      // Extensions & Mirror
      case 'list_extensions':
        return { ok: true, ...(await driver.listExtensions({ profileId: params.profileId })) }
      case 'install_extension': {
        const explicitIds = normalizeExplicitProfileIds([
          params.profileId,
          ...(Array.isArray(params.profileIds) ? params.profileIds : []),
        ])
        if (caller === 'agent') {
          if (explicitIds.length === 0) {
            await assertNoDisabledProfilesForWildcard(caller)
          } else {
            await assertProfileIdsUsableForCaller(explicitIds, caller)
          }
          return driver.installExtension({
            ...params,
            ...(explicitIds.length > 0
              ? { profileId: explicitIds.length === 1 ? explicitIds[0] : undefined, profileIds: explicitIds }
              : { profileId: undefined, profileIds: undefined }),
          })
        }
        return driver.installExtension(params)
      }
      case 'remove_extension': {
        const guard = requireConfirm(params.confirm, 'remove_extension')
        if (guard) return guard
        const explicitIds = normalizeExplicitProfileIds([params.profileId])
        if (caller === 'agent') {
          if (explicitIds.length === 0) {
            await assertNoDisabledProfilesForWildcard(caller)
          } else {
            await assertProfileIdsUsableForCaller(explicitIds, caller)
          }
          return driver.removeExtension({
            extensionId: params.extensionId,
            ...(explicitIds[0] ? { profileId: explicitIds[0] } : {}),
          })
        }
        return driver.removeExtension({ extensionId: params.extensionId, profileId: params.profileId })
      }
      case 'mirror_status':
        return { ok: true, mirror: await driver.getMirrorStatus() }
      case 'mirror_start': {
        const mirrorCandidates = [
          ...(Array.isArray(params.profileIds) ? params.profileIds : []),
          params.sourceProfileId,
          ...(Array.isArray(params.targetProfileIds) ? params.targetProfileIds : []),
        ]
        await assertProfileIdsUsableForCaller(mirrorCandidates, caller)
        return { ok: true, mirror: await driver.startMirror(params) }
      }
      case 'mirror_stop':
        return { ok: true, mirror: await driver.stopMirror() }

      default:
        throw new SocialError('invalid-input', `Unknown runtime action "${action}"`)
    }
  }

  async function manageTeamSync(params = {}, opts = {}) {
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || 'status').trim()
    switch (action) {
      case 'status':
        return { ok: true, status: await teamClient.getStatus() }
      case 'probe':
        return teamClient.probeServer(params.serverUrl)
      case 'login':
        return teamClient.login(params)
      case 'signup':
        return teamClient.signupWithInvite(params)
      case 'unlock':
        return teamClient.unlockSessionWithPassword(params.password)
      case 'list_projects':
        return teamClient.listProjects()
      case 'create_project':
        return teamClient.createProject(params)
      case 'list_profiles':
        return teamClient.listProfiles(params.projectId)
      case 'list_members':
        return teamClient.listMembers()
      case 'handover_key':
        return teamClient.handoverKey(params)
      case 'rotate_ork':
      case 'rotate_key': {
        const guard = requireConfirm(params.confirm, 'rotate_ork')
        if (guard) return guard
        return teamClient.rotateOrgKey()
      }
      case 'launch_profile':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return teamClient.launchTeamProfile(params)
      case 'stop_profile':
        await assertProfileIdsUsableForCaller([params.profileId], caller)
        return teamClient.stopTeamProfile(params)
      case 'share_local_profile':
        await assertProfileIdsUsableForCaller([params.localProfileId, params.profileId], caller)
        return teamClient.shareLocalProfile(params)
      case 'audit_logs':
        return teamClient.listAuditLogs(params)
      case 'disconnect': {
        const guard = requireConfirm(params.confirm, 'team_disconnect')
        if (guard) return guard
        return teamClient.disconnect()
      }
      default:
        throw new SocialError('invalid-input', `Unknown team sync action "${action}"`)
    }
  }

  async function configurePaths(body, opts = {}) {
    return manageRuntime({ ...body, action: 'configure_paths' }, opts)
  }

  async function listPublishRecords(query = {}) {
    if (!publishOrchestrator) {
      return { ok: true, records: [], summary: { recordsTotal: 0, awaitingConfirm: 0, uncertain: 0, needsHumanAuth: 0, published: 0 } }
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
      case 'stage_media':
        return {
          ok: true,
          media: await publishOrchestrator.stageMedia({
            sourcePath: params.sourcePath,
            mimeType: params.mimeType,
            kind: params.kind,
          }),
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
          autoClose: params.autoClose,
          headless: params.headless,
          publishedUrl: params.publishedUrl,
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
      case 'retry_task': {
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
        throw new SocialError('invalid-input', `Unknown publish action "${action}"`)
    }
  }

  async function getRiskOverview() {
    if (!riskController) {
      return { ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
    }
    const [accounts, driverCtx] = await Promise.all([
      accountsStore.list(),
      safeLoadDriverContext(),
    ])
    const data = await riskController.getOverview({
      accounts,
      proxies: driverCtx.proxies,
      profiles: driverCtx.profiles,
      devices: driverCtx.devices,
    })
    return { ok: true, ...data }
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
        const res = await riskController.runRecoveryProbe({
          accountId: acc.id,
          caller,
          probeFn: async () => {
            if (acc.runtimeKind === 'device') {
              if (!acc.deviceId || !deviceDriver) {
                return { ok: false, healthy: false, loginState: acc.loginState, reason: '未绑定可用本地 iOS 设备' }
              }
              const health = await deviceDriver.getHealth(acc.deviceId)
              const healthy = Boolean(health.wdaReady && health.device?.status === 'ready')
              return {
                ok: healthy,
                healthy,
                loginState: acc.loginState,
                reason: health.problem || (healthy ? 'iOS 设备健康探针通过' : '设备未就绪'),
                probe: health,
              }
            }
            const probe = await probeAccountLogin({ account: acc, driver, logger })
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
      case 'clear_lock': {
        const guard = requireConfirm(params.confirm, 'risk_clear_lock')
        if (guard) return guard
        return riskController.clearExitLock({ exitKey: params.exitKey, caller })
      }
      case 'manual_override': {
        const acc = await accountsStore.getById(params.accountId)
        const driverCtx = await safeLoadDriverContext()
        const profile = acc.profileId ? driverCtx.profiles.find((p) => p.id === acc.profileId) || null : null
        const device = acc.deviceId ? (driverCtx.devices || []).find((d) => d.id === acc.deviceId) || null : null
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? driverCtx.proxies.find((p) => p.id === effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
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
      default:
        throw new SocialError('invalid-input', `Unknown risk action "${action}"`)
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
      case 'works':
        return listAnalyticsWorks(params)
      case 'snapshots':
        return listAnalyticsSnapshots(params)
      default:
        throw new SocialError('invalid-input', `Unknown analytics action "${action}"`)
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
        throw new SocialError('invalid-input', `Unknown data collection action "${action}"`)
    }
  }

  return {
    getOverview,
    listAccounts,
    getAccount,
    manageAccount,
    manageDevices,
    getDeviceScreenshot,
    openDeviceMjpegStream,
    checkConsistency,
    manageRuntime,
    manageTeamSync,
    configurePaths,
    listPublishRecords,
    managePublish,
    uploadPublishMedia,
    openPublishMediaPreview,
    getRiskOverview,
    manageRisk,
    getAnalyticsDashboard,
    syncAnalytics,
    listAnalyticsWorks,
    listAnalyticsSnapshots,
    manageAnalytics,
    getDataCollectionCapabilities,
    getResidentSessions,
    getTransportMatrix,
    collectProfile,
    collectPost,
    manageDataCollection,
    configStore,
  }
}
