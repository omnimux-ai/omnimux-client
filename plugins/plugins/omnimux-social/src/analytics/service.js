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
  now = () => Date.now(),
  logger,
} = {}) {
  const inflightAccounts = new Set()
  void directRegistry
  void configStore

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

  async function syncSingleAccount(acc, { ctxData, headless, autoClose, maxScrolls, caller }) {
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

      if (riskController && typeof riskController.getOverview === 'function') {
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
        maxScrolls,
        caller,
      })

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
        await accountsStore.update(acc.id, { loginState: 'needs_login' }, { caller: 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: failed updating loginState after auth gate', { accountId: acc.id, error: err?.message })
        })
      } else if (outcome.ok) {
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
      if (!acc || acc.status === 'archived') return false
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

    const ctxData = await loadDriverContext()
    const results = []
    // Run sequentially to avoid saturating browser cores / shared exit proxies
    for (const acc of candidates) {
      results.push(
        await syncSingleAccount(acc, { ctxData, headless, autoClose, maxScrolls, caller }),
      )
    }

    const dashboard = await getDashboard({
      platform: targetPlatform,
      accountId: wantedIds.size === 1 ? [...wantedIds][0] : 'all',
    })

    return {
      ok: results.every((r) => r.ok || r.status === 'skipped_inflight'),
      syncedCount: results.filter((r) => r.ok).length,
      failedCount: results.filter((r) => !r.ok && r.status !== 'skipped_inflight').length,
      results,
      dashboard,
    }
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
    schedulePostPublishRefresh,
    listWorks: (filter) => analyticsStore.listWorks(filter),
    getWorkHistory,
    compareWorks,
    listSnapshots: (filter) => analyticsStore.listSnapshots(filter),
    deleteAccountData: (id) => analyticsStore.deleteAccountData(id),
  }
}
