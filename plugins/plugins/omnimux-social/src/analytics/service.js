import { randomUUID } from 'node:crypto'
import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { assertAccountAgentUsable, isAccountAgentUsable } from '../accounts/permission.js'
import { SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { resolveExitKey } from '../risk/controller.js'
import { buildAnalyticsDashboard, classifyWorkHealth, compareWorks as compareWorksAggregator, computeWorkGrowth } from './aggregator.js'
import { computeProxySignature } from './transport-matrix.js'

const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)

/**
 * Coordinates local browser analytics collection across 10 platforms,
 * honoring single-flight locks, RiskController breakers, and clean account updates.
 */
export function createAnalyticsService({
  accountsStore,
  driver,
  riskController,
  analyticsStore,
  collectors,
  sessionPool = null,
  directRegistry = null,
  configStore = null,
  progressHub = null,
  notifier = null,
  now = () => Date.now(),
  logger,
} = {}) {
  const inflightAccounts = new Set()
  const activeSyncs = new Map()
  const activeSyncByKey = new Map()
  void directRegistry

  function buildSyncKey(targetPlatform, wantedIds) {
    const scopeIds = wantedIds.size > 0 ? [...wantedIds].sort().join(',') : 'all'
    return `${targetPlatform}|${scopeIds}`
  }

  function cancelSync(taskId) {
    const rawId = String(taskId || '').trim()
    if (!rawId) return { ok: true, cancelled: false, reason: 'invalid_task', taskId: rawId }
    let entry = activeSyncs.get(rawId) || null
    if (!entry && rawId.startsWith('analytics:')) {
      const targetAccountId = rawId.slice('analytics:'.length)
      for (const candidate of activeSyncs.values()) {
        if (candidate.accountIds.has(targetAccountId)) {
          entry = candidate
          break
        }
      }
    }
    if (!entry) {
      return { ok: true, cancelled: false, reason: 'not_active', taskId: rawId }
    }
    if (!entry.controller.signal.aborted) {
      entry.controller.abort()
    }
    if (activeSyncByKey.get(entry.key) === entry.taskId) {
      activeSyncByKey.delete(entry.key)
    }
    progressHub?.upsert?.({
      id: entry.taskId,
      kind: 'analytics',
      label: entry.label,
      status: 'cancelled',
      phase: 'cancelled',
      percent: null,
      detail: 'Cancelled',
    })
    for (const accId of entry.accountIds) {
      if (inflightAccounts.has(accId)) {
        progressHub?.upsert?.({
          id: `analytics:${accId}`,
          kind: 'analytics',
          label: entry.accountLabels.get(accId) || accId,
          status: 'cancelled',
          phase: 'cancelled',
          percent: null,
          detail: 'Cancelled',
          taskId: entry.taskId,
          accountId: accId,
        })
      }
    }
    return { ok: true, cancelled: true, taskId: entry.taskId }
  }

  async function loadDriverContext() {
    const [rawProfiles, rawProxies] = await Promise.all([
      typeof driver?.listProfiles === 'function'
        ? driver.listProfiles().catch((err) => {
            logger?.warn?.('omnimux-social: analytics listProfiles warning', { error: err?.message })
            return []
          })
        : [],
      typeof driver?.listProxies === 'function'
        ? driver.listProxies().catch((err) => {
            logger?.warn?.('omnimux-social: analytics listProxies warning', { error: err?.message })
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
      profileById: new Map(profiles.filter((p) => p?.id).map((p) => [p.id, p])),
      proxyById: new Map(proxies.filter((p) => p?.id).map((p) => [p.id, p])),
      profiles,
      proxies,
    }
  }

  async function getDashboard(query = {}) {
    const [accounts, stored] = await Promise.all([
      accountsStore.list({}),
      analyticsStore.readAll(),
    ])
    return buildAnalyticsDashboard({
      accounts,
      works: stored.works,
      snapshots: stored.snapshots,
      accountStates: stored.accountStates,
      lastSync: stored.lastSync,
      query,
      now,
    })
  }

  async function syncSingleAccount(acc, { ctxData, headless, autoClose, maxScrolls, caller, signal = null, taskId = null, blockMedia = true, trippedExitKeys = null }) {
    if (signal?.aborted) {
      return {
        accountId: acc.id,
        platform: acc.platform,
        handle: acc.handle,
        ok: false,
        status: 'cancelled',
        reasonCode: 'cancelled',
        message: 'Analytics sync cancelled.',
      }
    }
    if (inflightAccounts.has(acc.id)) {
      return {
        accountId: acc.id,
        platform: acc.platform,
        handle: acc.handle,
        ok: true,
        status: 'skipped_inflight',
        reasonCode: 'inflight',
        message: 'Analytics sync is already in progress for this account.',
      }
    }
    inflightAccounts.add(acc.id)
    const emitSyncProgress = (status, detail = '', percent = null) => {
      progressHub?.upsert?.({
        id: `analytics:${acc.id}`,
        kind: 'analytics',
        label: `${acc.handle || acc.id} (${acc.platform})`,
        status,
        phase: status === 'running' ? 'collecting' : status,
        percent,
        detail,
        platform: acc.platform,
        accountId: acc.id,
        ...(taskId ? { taskId } : {}),
      })
    }
    emitSyncProgress('running', '', null)
    try {
      if (!acc.profileId) {
        const res = await analyticsStore.recordAccountSync({
          account: acc,
          status: 'failed',
          source: 'local_browser',
          reasonCode: 'no_profile_bound',
          message: `Account "${acc.handle}" has no bound fingerprint browser profile.`,
          items: [],
        })
        emitSyncProgress('failed', res.accountState?.lastError || 'no_profile_bound', null)
        return {
          accountId: acc.id,
          platform: acc.platform,
          handle: acc.handle,
          ok: false,
          status: 'failed',
          reasonCode: 'no_profile_bound',
          message: res.accountState.lastError,
        }
      }

      if (acc.loginState === 'needs_login' || acc.loginState === 'expired' || acc.loginState === 'suspended') {
        const msg = `Account "${acc.handle}" requires login (${acc.loginState}) before analytics sync.`
        await analyticsStore.recordAccountSync({
          account: acc,
          status: 'needs_human_auth',
          source: 'local_browser',
          reasonCode: 'needs_human_auth',
          message: msg,
          items: [],
        })
        emitSyncProgress('needs_human_auth', msg, null)
        return {
          accountId: acc.id,
          platform: acc.platform,
          handle: acc.handle,
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          message: msg,
        }
      }

      const profile = ctxData.profileById.get(acc.profileId) || { id: acc.profileId }
      const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
      const proxy = effectiveProxyId ? ctxData.proxyById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
      const exitKey = resolveExitKey({ account: acc, proxy, profile })

      if (trippedExitKeys && trippedExitKeys.has(exitKey)) {
        const msg = `Exit IP (${exitKey}) tripped a risk breaker earlier in this batch; skipping account "${acc.handle}".`
        emitSyncProgress('failed', msg, null)
        return {
          accountId: acc.id,
          platform: acc.platform,
          handle: acc.handle,
          ok: false,
          status: 'skipped_risk',
          reasonCode: 'circuit-open',
          message: msg,
        }
      }

      if (riskController && typeof riskController.checkReadPreflight === 'function') {
        const gate = await riskController.checkReadPreflight({ account: acc, exitKey })
        if (!gate.allowed) {
          emitSyncProgress('failed', gate.reason, null)
          return {
            accountId: acc.id,
            platform: acc.platform,
            handle: acc.handle,
            ok: false,
            status: 'skipped_risk',
            reasonCode: gate.code || 'risk-blocked',
            message: gate.reason,
          }
        }
      } else if (riskController && typeof riskController.getOverview === 'function') {
        const riskOv = await riskController.getOverview({
          accounts: [acc],
          proxies: ctxData.proxies,
          profiles: ctxData.profiles,
        })
        const row = riskOv?.accounts?.find((r) => r.accountId === acc.id)
        if (row?.exitBreakerOpen || row?.stage === 'restricted') {
          const reason = row.exitBreakerOpen ? 'circuit-open' : 'risk-blocked'
          const msg = row.exitBreakerOpen
            ? `Exit IP circuit breaker (${exitKey}) is open; deferring browser analytics sync.`
            : `Account "${acc.handle}" is in restricted stage; deferring browser analytics sync.`
          emitSyncProgress('failed', msg, null)
          return {
            accountId: acc.id,
            platform: acc.platform,
            handle: acc.handle,
            ok: false,
            status: 'skipped_risk',
            reasonCode: reason,
            message: msg,
          }
        }
      }

      const collector = collectors.get(acc.platform)
      const proxySignature = computeProxySignature({ account: acc, profile, proxy })
      const outcome = await collector.collect({
        driver,
        account: acc,
        profile,
        headless: headless !== false,
        autoClose: autoClose === undefined ? 'pool' : autoClose,
        sessionPool,
        proxySignature,
        hasProxy: Boolean(proxy || acc.proxyId),
        blockMedia,
        maxScrolls,
        caller,
        ...(signal ? { signal } : {}),
      })

      if (signal?.aborted) {
        emitSyncProgress('cancelled', 'Cancelled', null)
        return {
          accountId: acc.id,
          platform: acc.platform,
          handle: acc.handle,
          ok: false,
          status: 'cancelled',
          reasonCode: 'cancelled',
          message: 'Analytics sync cancelled.',
        }
      }

      const stored = await analyticsStore.recordAccountSync({
        account: acc,
        status: outcome.status,
        source: outcome.source || 'local_browser',
        reasonCode: outcome.reasonCode || null,
        message: outcome.message || null,
        profileStats: outcome.profileStats || null,
        items: outcome.items || [],
      })

      if (outcome.status === 'needs_human_auth') {
        const probedIso = new Date(now()).toISOString()
        await accountsStore.update(acc.id, { loginState: 'needs_login', lastProbedAt: probedIso }, { caller: 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: failed updating loginState after auth gate', { accountId: acc.id, error: err?.message })
        })
        const isAuthExpired = outcome.riskCategory === 'auth'
        if (riskController && typeof riskController.recordReadRisk === 'function') {
          const recorded = await riskController.recordReadRisk({
            accountId: acc.id,
            platform: acc.platform,
            exitKey,
            category: isAuthExpired ? 'auth' : 'captcha',
            reason: outcome.reasonCode || 'needs_human_auth',
            verificationUrl: outcome.verificationUrl || null,
            severe: !isAuthExpired,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: recordReadRisk warning', { accountId: acc.id, error: err?.message })
            return null
          })
          if (trippedExitKeys && (!isAuthExpired || recorded?.breakerOpened)) {
            trippedExitKeys.add(exitKey)
          }
        } else if (trippedExitKeys && !isAuthExpired) {
          trippedExitKeys.add(exitKey)
        }
        void notifier?.notifyRiskAlert?.({
          account: acc,
          eventType: isAuthExpired ? 'login_expired' : 'captcha_detected',
          reason: outcome.message || outcome.reasonCode || 'needs_human_auth',
          verificationUrlPresent: Boolean(outcome.verificationUrl),
        })?.catch((err) => {
          logger?.warn?.('omnimux-social: notifyRiskAlert warning', { error: err?.message })
        })
      } else if (outcome.riskCategory === 'risk') {
        if (riskController && typeof riskController.recordReadRisk === 'function') {
          const recorded = await riskController.recordReadRisk({
            accountId: acc.id,
            platform: acc.platform,
            exitKey,
            category: 'risk',
            reason: outcome.reasonCode || 'http_429_rate_limit',
            verificationUrl: outcome.verificationUrl || null,
            severe: false,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: recordReadRisk warning', { accountId: acc.id, error: err?.message })
            return null
          })
          if (trippedExitKeys && recorded?.breakerOpened) {
            trippedExitKeys.add(exitKey)
          }
        }
        void notifier?.notifyRiskAlert?.({
          account: acc,
          eventType: 'read_risk',
          reason: outcome.message || outcome.reasonCode || 'rate_limit',
          verificationUrlPresent: Boolean(outcome.verificationUrl),
        })?.catch((err) => {
          logger?.warn?.('omnimux-social: notifyRiskAlert warning', { error: err?.message })
        })
      } else if (outcome.ok) {
        if (riskController && typeof riskController.recordReadSuccess === 'function') {
          await riskController.recordReadSuccess({ accountId: acc.id, exitKey }).catch((err) => {
            logger?.warn?.('omnimux-social: recordReadSuccess warning', { accountId: acc.id, error: err?.message })
          })
        }
        const patch = {
          loginState: 'logged_in',
          lastAnalyticsSyncAt: new Date(now()).toISOString(),
        }
        if (outcome.profileStats?.followerCount != null) patch.followerCount = outcome.profileStats.followerCount
        if (outcome.profileStats?.worksCount != null) patch.worksCount = outcome.profileStats.worksCount
        await accountsStore.update(acc.id, patch, { caller: 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: failed updating account stats after sync', { accountId: acc.id, error: err?.message })
        })
      }

      emitSyncProgress(
        outcome.status === 'needs_human_auth' ? 'needs_human_auth' : (outcome.ok ? 'completed' : 'failed'),
        outcome.message || '',
        outcome.ok ? 100 : null,
      )
      return {
        accountId: acc.id,
        platform: acc.platform,
        handle: acc.handle,
        ok: Boolean(outcome.ok),
        status: outcome.status,
        source: outcome.source,
        reasonCode: outcome.reasonCode || null,
        collectedWorks: Array.isArray(outcome.items) ? outcome.items.length : 0,
        upserted: stored.upserted,
        added: stored.added,
        profileStats: stored.accountState?.profileStats || null,
        message: outcome.message || '',
      }
    } catch (err) {
      if (signal?.aborted) {
        emitSyncProgress('cancelled', 'Cancelled', null)
        return {
          accountId: acc.id,
          platform: acc.platform,
          handle: acc.handle,
          ok: false,
          status: 'cancelled',
          reasonCode: 'cancelled',
          message: 'Analytics sync cancelled.',
        }
      }
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : 'sync-failed'
      emitSyncProgress('failed', msg, null)
      await analyticsStore.recordAccountSync({
        account: acc,
        status: 'failed',
        source: 'local_browser',
        reasonCode: code,
        message: msg,
        items: [],
      }).catch((recErr) => {
        logger?.warn?.('omnimux-social: failed persisting sync error state', { error: recErr?.message })
      })
      return {
        accountId: acc.id,
        platform: acc.platform,
        handle: acc.handle,
        ok: false,
        status: 'failed',
        reasonCode: code,
        message: msg,
      }
    } finally {
      inflightAccounts.delete(acc.id)
    }
  }

  async function syncAccounts({
    accountId,
    accountIds,
    platform = 'all',
    maxScrolls = 3,
    headless = true,
    autoClose = 'pool',
    async: runAsync = false,
    caller = 'ui',
  } = {}) {
    let targetPlatform = 'all'
    if (platform && platform !== 'all') {
      targetPlatform = normalizePlatformId(platform)
      if (!PLATFORM_SET.has(targetPlatform)) {
        throw new SocialError('invalid-input', `Unsupported analytics platform "${platform}"`)
      }
    }

    const allAccounts = await accountsStore.list({})
    const wantedIds = new Set(
      [
        ...(Array.isArray(accountIds) ? accountIds : []),
        ...(accountId ? [accountId] : []),
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean),
    )

    const candidates = allAccounts.filter((acc) => {
      if (!acc || acc.status === 'archived' || acc.status === 'paused') return false
      if (wantedIds.size > 0 && !wantedIds.has(acc.id)) return false
      if (targetPlatform !== 'all' && acc.platform !== targetPlatform) return false
      if (caller === 'agent' && !isAccountAgentUsable(acc)) return false
      return true
    })

    if (caller === 'agent' && wantedIds.size > 0) {
      const blocked = allAccounts.find(
        (acc) => acc && acc.status !== 'archived' && wantedIds.has(acc.id) && acc.agent_usable !== true,
      )
      if (blocked) assertAccountAgentUsable(blocked, caller)
    }

    if (wantedIds.size > 0 && candidates.length === 0) {
      throw new SocialError('not-found', 'Requested analytics sync account(s) not found or not permitted')
    }

    const syncKey = buildSyncKey(targetPlatform, wantedIds)
    const existingTaskId = activeSyncByKey.get(syncKey)
    const existing = existingTaskId ? activeSyncs.get(existingTaskId) : null
    if (existing && !existing.controller.signal.aborted) {
      if (runAsync === true) {
        return { ok: true, accepted: true, deduplicated: true, taskId: existing.taskId }
      }
      return existing.promise
    }

    const taskId = `analytics_${randomUUID().slice(0, 8)}`
    const controller = new AbortController()
    const label = targetPlatform === 'all'
      ? `Analytics sync (${candidates.length})`
      : `Analytics sync ${targetPlatform} (${candidates.length})`
    const accountIdSet = new Set(candidates.map((acc) => acc.id))
    const accountLabels = new Map(candidates.map((acc) => [acc.id, `${acc.handle || acc.id} (${acc.platform})`]))

    const runSync = async () => {
      const trackJobTask = runAsync === true && Boolean(progressHub)
      if (trackJobTask) {
        progressHub.upsert({
          id: taskId,
          kind: 'analytics',
          label,
          status: 'running',
          phase: 'queued',
          percent: 0,
          detail: `0/${candidates.length}`,
          ...(targetPlatform !== 'all' ? { platform: targetPlatform } : {}),
        })
      }
      const ctxData = await loadDriverContext()
      const cfg = configStore && typeof configStore.load === 'function'
        ? await configStore.load().catch(() => ({}))
        : {}
      const blockMedia = cfg?.collectionBlockMedia !== false
      const trippedExitKeys = new Set()
      const results = []
      let completed = 0
      // Run sequentially to avoid saturating browser cores / shared exit proxies
      for (const acc of candidates) {
        if (controller.signal.aborted) {
          results.push({
            accountId: acc.id,
            platform: acc.platform,
            handle: acc.handle,
            ok: false,
            status: 'cancelled',
            reasonCode: 'cancelled',
            message: 'Analytics sync cancelled.',
          })
          continue
        }
        results.push(
          await syncSingleAccount(acc, {
            ctxData,
            headless,
            autoClose,
            maxScrolls,
            caller,
            signal: controller.signal,
            taskId: trackJobTask ? taskId : null,
            blockMedia,
            trippedExitKeys,
          }),
        )
        completed += 1
        if (trackJobTask && !controller.signal.aborted) {
          const pct = candidates.length > 0 ? Math.min(99, Math.round((completed / candidates.length) * 100)) : 99
          progressHub.upsert({
            id: taskId,
            kind: 'analytics',
            label,
            status: 'running',
            phase: 'collecting',
            percent: pct,
            detail: `${completed}/${candidates.length}`,
            ...(targetPlatform !== 'all' ? { platform: targetPlatform } : {}),
          })
        }
      }

      const cancelled = controller.signal.aborted
      const syncedCount = results.filter((r) => r.ok).length
      const failedCount = results.filter((r) => !r.ok && r.status !== 'skipped_inflight' && r.status !== 'cancelled').length
      if (trackJobTask) {
        progressHub.upsert({
          id: taskId,
          kind: 'analytics',
          label,
          status: cancelled ? 'cancelled' : (failedCount > 0 && syncedCount === 0 ? 'failed' : 'completed'),
          phase: cancelled ? 'cancelled' : 'done',
          percent: cancelled ? null : 100,
          detail: cancelled
            ? `Cancelled (${completed}/${candidates.length})`
            : `${syncedCount}/${candidates.length}`,
          ...(targetPlatform !== 'all' ? { platform: targetPlatform } : {}),
        })
      }

      const dashboard = await getDashboard({
        platform: targetPlatform,
        accountId: wantedIds.size === 1 ? [...wantedIds][0] : 'all',
      })

      return {
        ok: !cancelled && results.every((r) => r.ok || r.status === 'skipped_inflight'),
        cancelled,
        syncedCount,
        failedCount,
        results,
        dashboard,
      }
    }

    const promise = runSync().finally(() => {
      if (activeSyncs.get(taskId)?.promise === promise) {
        activeSyncs.delete(taskId)
      }
      if (activeSyncByKey.get(syncKey) === taskId) {
        activeSyncByKey.delete(syncKey)
      }
    })
    activeSyncs.set(taskId, {
      taskId,
      key: syncKey,
      controller,
      promise,
      label,
      accountIds: accountIdSet,
      accountLabels,
    })
    activeSyncByKey.set(syncKey, taskId)

    if (runAsync === true) {
      void promise.catch((err) => {
        logger?.warn?.('omnimux-social: async analytics sync failed', {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
        if (!controller.signal.aborted) {
          progressHub?.upsert?.({
            id: taskId,
            kind: 'analytics',
            label,
            status: 'failed',
            phase: 'error',
            percent: 100,
            detail: err instanceof Error ? err.message : String(err),
          })
        }
      })
      return {
        ok: true,
        accepted: true,
        taskId,
        total: candidates.length,
      }
    }

    return promise
  }

  function schedulePostPublishRefresh({ accountId } = {}) {
    if (!accountId) return Promise.resolve(null)
    return Promise.resolve()
      .then(() => syncAccounts({ accountId, headless: true, autoClose: 'pool', maxScrolls: 1, caller: 'ui' }))
      .catch((err) => {
        logger?.warn?.('omnimux-social: best-effort post-publish analytics refresh warning', {
          accountId,
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })
  }

  async function getWorkHistory(workId) {
    const res = await analyticsStore.getWorkHistory(workId)
    if (!res) throw new SocialError('not-found', `Analytics work "${workId}" not found`)
    const accounts = await accountsStore.list({})
    const acc = accounts.find((a) => a.id === res.work.accountId)
    const growth = computeWorkGrowth(res.work)
    const health = classifyWorkHealth(res.work, growth)
    return {
      work: {
        ...res.work,
        handle: acc?.handle || res.work.accountId,
        growth,
        health,
      },
      history: res.history,
    }
  }

  async function compareWorks(workIds = []) {
    const [accounts, stored] = await Promise.all([
      accountsStore.list({}),
      analyticsStore.readAll(),
    ])
    return compareWorksAggregator({
      works: stored.works,
      accounts,
      workIds,
    })
  }

  return {
    getDashboard,
    syncAccounts,
    cancelSync,
    schedulePostPublishRefresh,
    listWorks: (filter) => analyticsStore.listWorks(filter),
    getWorkHistory,
    compareWorks,
    listSnapshots: (filter) => analyticsStore.listSnapshots(filter),
    deleteAccountData: (id) => analyticsStore.deleteAccountData(id),
  }
}
