import { SocialError } from '../errors.js'
import { resolveExitKey } from '../risk/controller.js'
import { accountPriorityScore } from './target-url.js'

export const COLLECTOR_PROFILE_TAG = 'omnimux-data-collector'
export const COLLECTOR_PROFILE_NAME = 'OmniMux 数据采集'

/**
 * Create profile lock, runtime readiness, caller permission check,
 * anonymous profile provisioning, and carrier resolution helpers for TargetDataCollector.
 */
export function createTargetCarrierResolver({
  accountsStore,
  driver,
  riskController,
  sessionPool = null,
  logger,
}) {
  const profileLocks = new Map()
  let anonymousProfilePromise = null

  function withProfileLock(profileId, fn) {
    if (sessionPool && typeof sessionPool.withProfileLock === 'function') {
      return sessionPool.withProfileLock(profileId, fn)
    }
    const prev = profileLocks.get(profileId) || Promise.resolve()
    const run = prev.then(fn, fn)
    const cleanup = () => {
      if (profileLocks.get(profileId) === tail) profileLocks.delete(profileId)
    }
    const tail = run.then(cleanup, cleanup)
    profileLocks.set(profileId, tail)
    return run
  }

  function resolveEffectiveProxy(ctxData, account, profile) {
    const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    return effectiveProxyId
      ? (ctxData?.proxyById?.get(effectiveProxyId) || profile?.proxy || null)
      : (profile?.proxy || null)
  }

  async function ensureRuntimeReady(platform) {
    const status = typeof driver?.getRuntimeStatus === 'function'
      ? await driver.getRuntimeStatus().catch((err) => {
          logger?.warn?.('omnimux-social: target-collector getRuntimeStatus warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return null
        })
      : null

    if (status) {
      if (status.sidecar?.userStopped === true) {
        return {
          ok: false,
          status: 'runtime_unavailable',
          reasonCode: 'social_runtime_unavailable',
          channel: 'omnimux_social',
          platform,
          message: '社媒运营浏览器已手动停止，请先在「社媒运营」中启动运行环境后重试。',
        }
      }
      if (status.agent?.installed === false || status.core?.installed === false) {
        return {
          ok: false,
          status: 'runtime_unavailable',
          reasonCode: 'social_runtime_unavailable',
          channel: 'omnimux_social',
          platform,
          message: '社媒运营浏览器内核未安装，请先在「社媒运营」完成运行环境安装后重试。',
        }
      }
      if (!status.sidecar?.running) {
        if (typeof driver?.ensureReady !== 'function') {
          return {
            ok: false,
            status: 'runtime_unavailable',
            reasonCode: 'social_runtime_unavailable',
            channel: 'omnimux_social',
            platform,
            message: '社媒运营浏览器运行态未启动，请先在「社媒运营」中启动运行环境后重试。',
          }
        }
        const ensured = await driver.ensureReady({
          autoInstall: false,
          requireCore: true,
          force: false,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: target-collector ensureReady warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return { ok: false, ready: false, error: err instanceof Error ? err.message : String(err) }
        })
        if (!ensured?.ready) {
          return {
            ok: false,
            status: 'runtime_unavailable',
            reasonCode: 'social_runtime_unavailable',
            channel: 'omnimux_social',
            platform,
            message: '社媒运营浏览器运行态未就绪，请先在「社媒运营」中启动运行环境后重试。',
          }
        }
      }
      return { ok: true }
    }

    if (typeof driver?.isSidecarRunning === 'function' && !driver.isSidecarRunning()) {
      if (typeof driver?.ensureReady === 'function') {
        const ensured = await driver.ensureReady({
          autoInstall: false,
          requireCore: true,
          force: false,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: target-collector ensureReady fallback warning', {
            error: err instanceof Error ? err.message : String(err),
          })
          return { ok: false, ready: false }
        })
        if (ensured?.ready) return { ok: true }
      }
      return {
        ok: false,
        status: 'runtime_unavailable',
        reasonCode: 'social_runtime_unavailable',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营浏览器运行态未就绪，请先在「社媒运营」中启动运行环境后重试。',
      }
    }

    return { ok: true }
  }

  async function loadDriverContext() {
    const [rawProfiles, rawProxies] = await Promise.all([
      typeof driver?.listProfiles === 'function'
        ? driver.listProfiles().catch((err) => {
            logger?.warn?.('omnimux-social: target-collector listProfiles warning', {
              error: err instanceof Error ? err.message : String(err),
            })
            return []
          })
        : [],
      typeof driver?.listProxies === 'function'
        ? driver.listProxies().catch((err) => {
            logger?.warn?.('omnimux-social: target-collector listProxies warning', {
              error: err instanceof Error ? err.message : String(err),
            })
            return []
          })
        : [],
    ])
    const profiles = Array.isArray(rawProfiles)
      ? rawProfiles
      : (Array.isArray(rawProfiles?.profiles) ? rawProfiles.profiles : [])
    const proxies = Array.isArray(rawProxies)
      ? rawProxies
      : (Array.isArray(rawProxies?.proxies) ? rawProxies.proxies : [])
    return {
      profiles,
      proxies,
      profileById: new Map(profiles.filter((p) => p?.id).map((p) => [p.id, p])),
      proxyById: new Map(proxies.filter((p) => p?.id).map((p) => [p.id, p])),
    }
  }

  async function ensureAnonymousProfile(ctxData) {
    const findExisting = (list) => list.find((p) => Array.isArray(p?.tags) && p.tags.includes(COLLECTOR_PROFILE_TAG)) || null
    const existing = findExisting(ctxData.profiles)
    if (existing?.id) return existing
    if (typeof driver?.upsertProfile !== 'function') return null
    if (!anonymousProfilePromise) {
      anonymousProfilePromise = (async () => {
        const refreshed = await loadDriverContext()
        const already = findExisting(refreshed.profiles)
        if (already?.id) return already
        const created = await driver.upsertProfile({
          name: COLLECTOR_PROFILE_NAME,
          tags: [COLLECTOR_PROFILE_TAG],
          allow_no_proxy: true,
        })
        return created?.profile?.id ? created.profile : (created?.id ? created : null)
      })().finally(() => {
        anonymousProfilePromise = null
      })
    }
    return anonymousProfilePromise
  }

  function buildAccountNotUsableResult(platform, acc) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'account-not-usable',
      channel: 'omnimux_social',
      platform,
      message: `账号 ${acc?.handle || acc?.id || 'unknown'} 已关闭「允许 AI 调用」，请先在「社媒运营」中开启后重试。`,
    }
  }

  async function checkExplicitAgentAccountUsable(platform, accountId, caller) {
    if (caller !== 'agent' || !accountId) return null
    let acc = null
    try {
      acc = await accountsStore.getById(accountId)
    } catch (err) {
      if (err instanceof SocialError && err.code === 'not-found') return null
      throw err
    }
    if (acc && acc.agent_usable !== true) {
      return buildAccountNotUsableResult(platform, acc)
    }
    return null
  }

  async function resolveCarrier({ platform, accountId, allowAnonymousProfile = true, caller = 'ui' }) {
    const ctxData = await loadDriverContext()

    const checkAccountRisk = async (accounts) => {
      if (!riskController || typeof riskController.getOverview !== 'function' || accounts.length === 0) {
        return new Map()
      }
      const ov = await riskController.getOverview({
        accounts,
        proxies: ctxData.proxies,
        profiles: ctxData.profiles,
      }).catch((err) => {
        logger?.warn?.('omnimux-social: target-collector riskOverview warning', {
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })
      return new Map((ov?.accounts || []).map((row) => [row.accountId, row]))
    }

    if (accountId) {
      const acc = await accountsStore.getById(accountId)
      if (caller === 'agent' && acc.agent_usable !== true) {
        return buildAccountNotUsableResult(platform, acc)
      }
      if (acc.status === 'archived') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'account_archived',
          channel: 'omnimux_social',
          platform,
          message: `账号 ${acc.handle || acc.id} 已归档，无法用于采集。`,
        }
      }
      if (acc.status === 'paused') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'account_paused',
          channel: 'omnimux_social',
          platform,
          message: `账号 ${acc.handle || acc.id} 已暂停，无法用于采集。`,
        }
      }
      if (!acc.profileId) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_profile_bound',
          channel: 'omnimux_social',
          platform,
          message: `账号 ${acc.handle || acc.id} 尚未绑定独立浏览器环境。`,
        }
      }
      const isCoolingRow = (row) => {
        if (!row) return false
        const nowMs = Date.now()
        const wCd = row.cooldownUntil ? Date.parse(row.cooldownUntil) : 0
        const rCd = row.readCooldownUntil ? Date.parse(row.readCooldownUntil) : 0
        return (Number.isFinite(wCd) && wCd > nowMs) || (Number.isFinite(rCd) && rCd > nowMs)
      }
      const riskMap = await checkAccountRisk([acc])
      const riskRow = riskMap.get(acc.id)
      if (riskRow?.exitBreakerOpen || riskRow?.stage === 'restricted' || isCoolingRow(riskRow)) {
        const profile = ctxData.profileById.get(acc.profileId) || { id: acc.profileId }
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? ctxData.proxyById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
        const exitKey = resolveExitKey({ account: acc, proxy, profile })
        return {
          ok: false,
          status: 'skipped_risk',
          reasonCode: riskRow.exitBreakerOpen ? 'circuit-open' : 'risk-blocked',
          channel: 'omnimux_social',
          platform,
          message: riskRow.exitBreakerOpen
            ? `社媒运营出口熔断中（${exitKey}），已暂停该账号采集，请稍后重试。`
            : `账号 ${acc.handle} 当前处于风控受限或冷却阶段，已暂停采集。`,
        }
      }
      if (acc.loginState === 'needs_login' || acc.loginState === 'expired' || acc.loginState === 'suspended') {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          channel: 'omnimux_social',
          platform,
          message: '该账号登录态已失效或待验证，请在「社媒运营」中重新登录后重试。',
        }
      }
      const boundProfile = ctxData.profileById.get(acc.profileId) || { id: acc.profileId }
      return {
        ok: true,
        carrier: {
          kind: 'account',
          accountId: acc.id,
          profileId: acc.profileId,
          handle: acc.handle,
          account: acc,
          profile: boundProfile,
          proxy: resolveEffectiveProxy(ctxData, acc, boundProfile),
        },
      }
    }

    const platformAccounts = await accountsStore.list({ platform })
    const agentPermittedAccounts = caller === 'agent'
      ? platformAccounts.filter((acc) => acc && acc.agent_usable === true)
      : platformAccounts
    const candidates = agentPermittedAccounts.filter((acc) => (
      acc &&
      acc.status !== 'archived' &&
      acc.status !== 'paused' &&
      acc.profileId &&
      acc.loginState !== 'needs_login' &&
      acc.loginState !== 'expired' &&
      acc.loginState !== 'suspended'
    ))
    const riskMap = await checkAccountRisk(candidates)
    const nowMs = Date.now()
    const unblocked = candidates.filter((acc) => {
      const row = riskMap.get(acc.id)
      const wCd = row?.cooldownUntil ? Date.parse(row.cooldownUntil) : 0
      const rCd = row?.readCooldownUntil ? Date.parse(row.readCooldownUntil) : 0
      const cooling = (Number.isFinite(wCd) && wCd > nowMs) || (Number.isFinite(rCd) && rCd > nowMs)
      return !(row?.exitBreakerOpen || row?.stage === 'restricted' || cooling)
    })

    if (candidates.length > 0 && unblocked.length === 0) {
      const firstRisk = riskMap.get(candidates[0].id)
      return {
        ok: false,
        status: 'skipped_risk',
        reasonCode: firstRisk?.exitBreakerOpen ? 'circuit-open' : 'risk-blocked',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营风控熔断中，已暂停该平台采集，请稍后重试。',
      }
    }

    const usable = unblocked
      .filter((acc) => acc.loginState !== 'needs_login' && acc.loginState !== 'expired')
      .sort((a, b) => accountPriorityScore(a) - accountPriorityScore(b))

    if (usable.length > 0) {
      const chosen = usable[0]
      const chosenProfile = ctxData.profileById.get(chosen.profileId) || { id: chosen.profileId }
      return {
        ok: true,
        carrier: {
          kind: 'account',
          accountId: chosen.id,
          profileId: chosen.profileId,
          handle: chosen.handle,
          account: chosen,
          profile: chosenProfile,
          proxy: resolveEffectiveProxy(ctxData, chosen, chosenProfile),
        },
      }
    }

    if (allowAnonymousProfile === false) {
      if (
        caller === 'agent' &&
        platformAccounts.some(
          (acc) =>
            acc &&
            acc.agent_usable !== true &&
            acc.status !== 'archived' &&
            acc.profileId &&
            acc.loginState !== 'suspended' &&
            acc.loginState !== 'needs_login' &&
            acc.loginState !== 'expired',
        )
      ) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'account-not-usable',
          channel: 'omnimux_social',
          platform,
          message: '该平台可用账号均已关闭「允许 AI 调用」，请先在「社媒运营」中开启对应账号权限后重试。',
        }
      }
      return {
        ok: false,
        status: 'needs_human_auth',
        reasonCode: 'needs_human_auth',
        channel: 'omnimux_social',
        platform,
        message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
      }
    }

    const anonProfile = await ensureAnonymousProfile(ctxData).catch((err) => {
      logger?.warn?.('omnimux-social: target-collector ensureAnonymousProfile failed', {
        platform,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    })
    if (!anonProfile?.id) {
      return {
        ok: false,
        status: 'runtime_unavailable',
        reasonCode: 'social_runtime_unavailable',
        channel: 'omnimux_social',
        platform,
        message: '社媒运营浏览器环境不可用，请先在「社媒运营」创建或启动浏览器环境后重试。',
      }
    }
    return {
      ok: true,
      carrier: {
        kind: 'anonymous_profile',
        accountId: null,
        profileId: anonProfile.id,
        handle: null,
        account: null,
        profile: anonProfile,
        proxy: resolveEffectiveProxy(ctxData, null, anonProfile),
      },
    }
  }

  return {
    withProfileLock,
    ensureRuntimeReady,
    checkExplicitAgentAccountUsable,
    resolveCarrier,
  }
}
