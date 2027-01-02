import { evaluateAccountConsistency, evaluateMatrixConsistency } from '../engine/consistency.js'
import { evaluateExitIpUsage } from '../engine/ip-purity.js'
import { resolveExitKey } from '../risk/controller.js'
import { IOS_PLATFORM_BUNDLE_IDS } from '../constants.js'
import { assertAccountAgentUsable } from './permission.js'
import { probeAccountLogin, resetLoginProbeBackoff } from './login-probe.js'
import { resolveAccountProfileUrl, validateNavigationUrl } from './profile-url.js'
import { SocialError } from '../errors.js'
import { requireConfirm } from '../../lib/host-kit.js'
import {
  extractNetworkProbeInfo,
  isProfileNotFoundError,
  mapWithConcurrency,
  resolveAccountProxyId,
} from '../dispatcher-helpers.js'

export const MAX_BATCH_ACCOUNTS = 100
export const NETWORK_PROBE_CONCURRENCY = 4
export const BATCH_ACCOUNT_ACTIONS = new Set([
  'launch_browser',
  'stop_browser',
  'check_network',
  'probe_login',
  'check_consistency',
  'archive',
  'restore',
  'delete',
])

/**
 * Create account management and consistency domain actions for SocialDispatcher.
 */
export function createAccountActions({
  ctx,
  driver,
  devicesStore = null,
  deviceDriver = null,
  accountsStore,
  officialService = null,
  loginFlow,
  analyticsService,
  sessionPool,
  riskController = null,
  probeStateStore = null,
  notifier = null,
  logger,
}) {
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

  async function enrichAccounts(accountsList) {
    const [{ profiles, proxies }, devices, allAccounts] = await Promise.all([
      ctx.safeLoadDriverContext(),
      ctx.safeLoadDevices(),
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
      const proxy = !isDevice && proxyId ? proxies.find((px) => px.id === proxyId) || profile?.proxy || null : (!isDevice ? profile?.proxy || null : null)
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
        deviceMaintenance: Boolean(device?.maintenance),
        deviceMaintenanceReason: device?.maintenanceReason || null,
        deviceGroup: device?.group || 'default',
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

  async function listAccounts(filter = {}) {
    const wantsOfficial =
      filter.includeOfficial === true ||
      filter.includeOfficial === 'true' ||
      filter.includeOfficial === '1' ||
      filter.runtimeKind === 'official_api'
    const platformExcludesOfficial = Boolean(
      filter.platform && filter.platform !== 'all' && filter.platform !== 'tiktok',
    )
    const shouldFetchOfficial = Boolean(
      wantsOfficial &&
      !platformExcludesOfficial &&
      officialService &&
      typeof officialService.listAccounts === 'function',
    )
    const [filteredLocal, allLocal, officialRes] = await Promise.all([
      filter.runtimeKind === 'official_api' ? Promise.resolve([]) : accountsStore.list(filter),
      accountsStore.list(),
      shouldFetchOfficial
        ? officialService.listAccounts({
            ...filter,
            allowCache: filter.forceRefresh !== true && filter.allowCache !== false,
          })
        : Promise.resolve({
            available: Boolean(officialService?.isAvailable?.()),
            signedIn: false,
            accounts: [],
          }),
    ])
    const enrichedLocal = await enrichAccounts(filteredLocal)
    const officialAccounts = Array.isArray(officialRes?.accounts) ? officialRes.accounts : []
    const accounts = [...officialAccounts, ...enrichedLocal]
    const groups = [...new Set([
      ...allLocal.map((a) => a.group),
      ...officialAccounts.map((a) => a.group),
    ].filter(Boolean))].sort()
    return {
      ok: true,
      accounts,
      groups,
      officialStatus: {
        available: Boolean(officialRes?.available),
        signedIn: Boolean(officialRes?.signedIn),
        ...(officialRes?.error ? { error: officialRes.error } : {}),
      },
    }
  }

  async function getAccount(id) {
    if (officialService?.isOfficialAccountId?.(id)) {
      const res = await officialService.listAccounts()
      const found = (res.accounts || []).find((a) => a.id === id)
      if (!found) throw new SocialError('not-found', `Official account "${id}" not found`)
      return { ok: true, account: found }
    }
    const acc = await accountsStore.getById(id)
    const [enriched] = await enrichAccounts([acc])
    return { ok: true, account: enriched }
  }

  async function checkConsistency({ accountId } = {}) {
    const [allAccounts, { profiles, proxies }, devices] = await Promise.all([
      accountsStore.list(),
      ctx.safeLoadDriverContext(),
      ctx.safeLoadDevices(),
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

  async function manageAccount(params = {}, opts = {}) {
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    if (caller === 'agent' && (Object.hasOwn(params, 'agent_usable') || Object.hasOwn(params, 'agentUsable'))) {
      throw new SocialError(
        'account-permission-owner-only',
        'Only direct owner clicks in the UI can toggle agent_usable',
      )
    }

    const officialTargetId = params.accountId || params.id
    if (officialService?.isOfficialAccountId?.(officialTargetId)) {
      const requireOfficialAgentUsable = async () => {
        if (caller !== 'agent') return null
        const listed = await officialService.listAccounts()
        const target = (listed.accounts || []).find((a) => a.id === officialTargetId)
        if (!target) {
          throw new SocialError('not-found', `Official account "${officialTargetId}" not found`)
        }
        assertAccountAgentUsable(target, caller)
        return target
      }
      if (action === 'update') {
        if (Object.hasOwn(params, 'agent_usable') || Object.hasOwn(params, 'agentUsable')) {
          return officialService.setAgentUsable({
            accountId: officialTargetId,
            agentUsable: Boolean(params.agent_usable ?? params.agentUsable),
            caller,
          })
        }
        throw new SocialError('invalid-input', 'Official API accounts are managed via TikTok OAuth authorization')
      }
      if (action === 'delete') {
        await requireOfficialAgentUsable()
        const guard = requireConfirm(params.confirm, 'delete_account')
        if (guard) return guard
        const res = await officialService.disconnectAccount({ accountId: officialTargetId })
        return { ok: true, deleted: { id: officialTargetId, runtimeKind: 'official_api' }, ...res }
      }
      if (action === 'probe_login') {
        await requireOfficialAgentUsable()
        const infoRes = await officialService.getCreatorInfo({ accountId: officialTargetId })
        const listed = await officialService.listAccounts()
        const acc = (listed.accounts || []).find((a) => a.id === officialTargetId) || null
        return { ok: true, runtimeKind: 'official_api', probe: infoRes, account: acc }
      }
      if (['launch_browser', 'stop_browser', 'stop_environment', 'check_network', 'bind_profile'].includes(action)) {
        throw new SocialError('invalid-input', 'Official API accounts do not use local browser profiles or proxies')
      }
      throw new SocialError('invalid-input', `Action "${action}" is not supported for official API accounts`)
    }

    switch (action) {
      case 'create': {
        if (caller === 'agent' && params.profileId) {
          await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        }
        const wantsDevice = params.runtimeKind === 'device' || Boolean(params.deviceId)
        if (wantsDevice) {
          if (params.deviceProvider === 'cloud') {
            throw new SocialError('provider-unavailable', '云设备暂未开放，请选择本地设备')
          }
          if (!params.deviceId && params.allowUnbound !== true) {
            throw new SocialError('invalid-input', '创建手机设备账号时请先选择或连接本地 iOS 设备')
          }
          if (params.deviceId) {
            if (caller === 'agent') {
              await ctx.assertDeviceIdsUsableForCaller([params.deviceId], caller)
            }
            if (devicesStore) {
              await devicesStore.getById(params.deviceId)
            }
          }
        }
        let created = await accountsStore.create(params, { caller })
        if (
          (created.runtimeKind || 'browser') !== 'device' &&
          !created.profileId &&
          params.autoCreateProfile !== false &&
          typeof driver.upsertProfile === 'function' &&
          (await ctx.isDriverSidecarRunning())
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
            await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
          }
          if (existing.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([existing.deviceId], caller)
          }
          if (params.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([params.deviceId], caller)
          }
        }
        if (params.deviceId && devicesStore) {
          await devicesStore.getById(params.deviceId)
        }
        const updated = await accountsStore.update(targetId, params, { caller })
        if (params.proxyId !== undefined) {
          resetLoginProbeBackoff(updated.id)
          await probeStateStore?.clear?.(updated.id)?.catch(() => {})
        }
        if (
          params.proxyId !== undefined &&
          updated.profileId &&
          typeof driver.upsertProfile === 'function' &&
          (await ctx.isDriverSidecarRunning())
        ) {
          await driver.upsertProfile({
            id: updated.profileId,
            proxyId: updated.proxyId,
            ...(updated.proxyId ? { alignToProxy: params.preserveLocale !== true } : {}),
          }).catch((err) => {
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
          await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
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
          if (caller === 'agent') {
            await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
          }
          const boundDevice = devicesStore ? await devicesStore.getById(acc.deviceId) : null
          if (boundDevice?.maintenance === true) {
            throw new SocialError(
              'device-in-maintenance',
              boundDevice.maintenanceReason
                ? `设备「${boundDevice.name || boundDevice.id}」处于维护模式（${boundDevice.maintenanceReason}），请先解除维护后再打开账号环境`
                : `设备「${boundDevice.name || boundDevice.id}」处于维护模式，请先解除维护后再打开账号环境`,
              { deviceId: boundDevice.id, accountId: acc.id },
            )
          }
          deviceDriver.acquireLease({
            deviceId: acc.deviceId,
            accountId: acc.id,
            purpose: 'interactive',
            forceSwitch: params.forceSwitch === true,
            caller,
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
            deviceDriver.releaseLease({ deviceId: acc.deviceId, accountId: acc.id, caller })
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
        const canBypassRiskGate = caller === 'ui' && params.ignoreRiskGate === true && params.confirm === true
        if (!canBypassRiskGate) {
          const [{ profiles, proxies }, allAccounts, devices] = await Promise.all([
            ctx.safeLoadDriverContext(),
            accountsStore.list(),
            ctx.safeLoadDevices(),
          ])
          const consistency = evaluateAccountConsistency({
            account: acc,
            accounts: allAccounts,
            profiles,
            proxies,
            devices,
          })
          if (consistency.level === 'high') {
            const highMessages = consistency.checks
              .filter((c) => c?.level === 'high' && c.message)
              .map((c) => c.message)
            throw new SocialError(
              'consistency-high-risk',
              highMessages.join('; ') || 'High anti-association consistency risk blocked browser launch.',
              { accountId: acc.id, checks: consistency.checks },
            )
          }
        }
        const explicitUrl = validateNavigationUrl(params.url)
        const savedVerifyUrl = !explicitUrl
          ? await riskController?.getVerificationUrl?.(acc.id, acc.platform)?.catch?.(() => null)
          : null
        const targetUrl = explicitUrl || savedVerifyUrl || resolveAccountProfileUrl(acc)
        const openedVerificationUrl = Boolean(!explicitUrl && savedVerifyUrl && targetUrl === savedVerifyUrl)
        const launchRes = await ctx.launchInteractiveWindow({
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
          ...(openedVerificationUrl ? { openedVerificationUrl: true } : {}),
          reused: Boolean(launchRes?.reused),
          launch: launchRes?.launch,
        }
      }
      case 'stop_environment':
      case 'stop_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (acc.runtimeKind === 'device') {
          if (caller === 'agent' && acc.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
          }
          const released = acc.deviceId
            ? deviceDriver?.releaseLease?.({ deviceId: acc.deviceId, accountId: acc.id, caller }) || { released: false }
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
          if (caller === 'agent' && acc.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
          }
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
        let probeExitKey = null
        if (typeof ctx.safeLoadDriverContext === 'function') {
          const dCtx = await ctx.safeLoadDriverContext().catch(() => ({ profiles: [], proxies: [] }))
          const profile = acc.profileId ? dCtx.profiles.find((p) => p.id === acc.profileId) || null : null
          const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
          const proxy = effectiveProxyId ? dCtx.proxies.find((px) => px.id === effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
          probeExitKey = resolveExitKey({ account: acc, proxy, profile })
        }
        const probe = await probeAccountLogin({
          account: acc,
          driver,
          sessionPool,
          probeStateStore,
          exitKey: probeExitKey,
          silentProbe: params.silentProbe === true,
          force: params.force === true,
          logger,
        })
        const updated = await accountsStore.update(
          acc.id,
          { loginState: probe.loginState, lastProbedAt: probe.probedAt },
          { caller: 'ui' },
        )
        if (
          acc.loginState === 'logged_in' &&
          !probe.regionBlocked &&
          !probe.backedOff &&
          (probe.loginState === 'needs_login' || probe.loginState === 'expired')
        ) {
          void notifier?.notifyRiskAlert?.({
            account: acc,
            eventType: 'login_expired',
            reason: probe.reason || probe.loginState,
          })?.catch(() => {})
        }
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, probe, account: enriched }
      }
      case 'start_login': {
        if (!loginFlow) throw new SocialError('runtime-unavailable', 'Interactive login flow manager is not configured')
        if (caller === 'agent') {
          if (params.accountId) {
            const acc = await accountsStore.getById(params.accountId)
            assertAccountAgentUsable(acc, caller)
            if (acc.deviceId) {
              await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
            }
          }
          if (params.profileId) {
            await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
          }
          if (params.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([params.deviceId], caller)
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
            await ctx.assertProfileIdsUsableForCaller([session.profileId], caller)
          }
          if (session?.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([session.deviceId], caller)
          }
        }
        return loginFlow.cancelSession(params.sessionId, { caller })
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
        resetLoginProbeBackoff(targetId)
        await probeStateStore?.clear?.(targetId)?.catch(() => {})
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
            profileCleanup: { profileId: null, status: 'skipped', reason: 'device_runtime' },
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
          if (caller === 'agent' && acc.deviceId) {
            await ctx.assertDeviceIdsUsableForCaller([acc.deviceId], caller)
          }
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
          const { profiles } = await ctx.safeLoadDriverContext()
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
        const [allAccounts, driverCtx] = await Promise.all([
          accountsStore.list().catch(() => []),
          ctx.safeLoadDriverContext(),
        ])
        const exitIpUsage = evaluateExitIpUsage({
          exitIp: probe.exitIp,
          proxyId,
          accounts: allAccounts,
          profiles: driverCtx.profiles,
          proxies: driverCtx.proxies,
          excludeAccountId: acc.id,
          excludeProfileId: acc.profileId || null,
          platform: acc.platform,
        })
        return {
          ok: probe.ok,
          accountId: acc.id,
          handle: acc.handle,
          proxyId,
          status: probe.ok ? 'ok' : 'failed',
          ...probe,
          exitIpUsage,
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
          const [{ profiles, proxies: driverProxies }, allAccounts] = await Promise.all([
            ctx.safeLoadDriverContext(),
            accountsStore.list().catch(() => []),
          ])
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
            if (!entry.proxyId) {
              return { accountId: entry.accountId, handle: entry.acc.handle, proxyId: null, status: 'skipped', ok: true, reason: 'direct_connection' }
            }
            const probe = proxyOutcomes.get(entry.proxyId)
            const exitIpUsage = evaluateExitIpUsage({
              exitIp: probe.exitIp,
              proxyId: entry.proxyId,
              accounts: allAccounts,
              profiles,
              proxies: driverProxies,
              excludeAccountId: entry.acc.id,
              excludeProfileId: entry.acc.profileId || null,
              platform: entry.acc.platform,
            })
            return {
              accountId: entry.accountId,
              handle: entry.acc.handle,
              proxyId: entry.proxyId,
              status: probe.ok ? 'ok' : 'failed',
              ...probe,
              exitIpUsage,
            }
          })
        } else {
          const profilesCtx = batchAction === 'stop_browser' ? await ctx.safeLoadDriverContext() : null
          results = []
          for (const accountId of accountIds) {
            let acc = null
            try {
              acc = await accountsStore.getById(accountId)
              if (batchAction !== 'check_consistency') {
                assertAccountAgentUsable(acc, caller)
              }
              if (batchAction === 'launch_browser' || batchAction === 'probe_login') {
                if (!acc.profileId && !(acc.runtimeKind === 'device' && acc.deviceId)) {
                  results.push({ accountId, handle: acc.handle, status: 'skipped', ok: true, reason: acc.runtimeKind === 'device' ? 'unassigned_device' : 'unassigned_profile' })
                  continue
                }
                const res = await manageAccount(
                  batchAction === 'launch_browser'
                    ? { action: 'launch_browser', accountId, url: params.url, cdp: params.cdp }
                    : { action: 'probe_login', accountId, silentProbe: params.silentProbe === true, force: params.force === true },
                  { caller },
                )
                results.push({ accountId, handle: acc.handle, status: 'ok', ok: true, ...res })
              } else if (batchAction === 'stop_browser') {
                if (acc.runtimeKind === 'device') {
                  if (!acc.deviceId) {
                    results.push({ accountId, handle: acc.handle, status: 'skipped', ok: true, reason: 'unassigned_device' })
                    continue
                  }
                  const lease = deviceDriver?.getLease?.(acc.deviceId)
                  if (!lease || lease.accountId !== acc.id) {
                    results.push({ accountId, handle: acc.handle, status: 'skipped', ok: true, reason: 'not_running' })
                    continue
                  }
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

  return {
    listAccounts,
    getAccount,
    manageAccount,
    checkConsistency,
  }
}
