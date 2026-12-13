import { buildRedactedDiagnostics } from './engine/diagnostics.js'
import { evaluateAccountConsistency, evaluateMatrixConsistency } from './engine/consistency.js'
import {
  assertAccountAgentUsable,
  assertProfilesAgentUsable,
  findBlockingAccountForProfile,
} from './accounts/permission.js'
import { probeAccountLogin, resetLoginProbeBackoff } from './accounts/login-probe.js'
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
  const { driver, accountsStore, loginFlow, teamClient, configStore, riskController, publishOrchestrator, analyticsService, targetCollector, sessionPool, directRegistry, progressHub = null, logger } = deps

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
    const [{ profiles }, { proxies }] = await Promise.all([
      driver.listProfiles().catch((err) => {
        logger?.warn?.('omnimux-social: listProfiles fallback in consistency/overview', { error: err?.message })
        return { profiles: [], trash: [], groups: [] }
      }),
      driver.listProxies().catch((err) => {
        logger?.warn?.('omnimux-social: listProxies fallback in consistency/overview', { error: err?.message })
        return { proxies: [] }
      }),
    ])
    return { profiles, proxies }
  }

  async function enrichAccounts(accountsList) {
    const [{ profiles, proxies }, allAccounts] = await Promise.all([
      safeLoadDriverContext(),
      accountsStore.list(),
    ])
    return accountsList.map((acc) => {
      const profile = acc.profileId ? profiles.find((p) => p.id === acc.profileId) || null : null
      const proxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
      const proxy = proxyId ? proxies.find((px) => px.id === proxyId) || profile?.proxy || null : profile?.proxy || null
      const consistency = evaluateAccountConsistency({
        account: acc,
        accounts: allAccounts,
        profiles,
        proxies,
      })
      return {
        ...acc,
        profileName: profile?.name || null,
        profilePersona: profile?.persona_id || profile?.persona || null,
        profileRunning: Boolean(profile && (profile.running === true || profile.status === 'running')),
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

  async function getDiagnostics() {
    const [overview, riskOverview, accountsList, driverCtx, loadedConfig] = await Promise.all([
      getOverview().catch(() => null),
      getRiskOverview().catch(() => null),
      accountsStore.list().catch(() => []),
      safeLoadDriverContext(),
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
    const [runtime, accounts, team, driverCtx, records] = await Promise.all([
      driver.getRuntimeStatus(),
      listAccounts(),
      teamClient.getStatus(),
      riskController ? safeLoadDriverContext() : Promise.resolve({ profiles: [], proxies: [] }),
      publishOrchestrator ? publishOrchestrator.listRecords() : Promise.resolve([]),
    ])
    const rows = accounts.accounts || []
    const summary = {
      accountsTotal: rows.length,
      activeAccounts: rows.filter((a) => a.status === 'active').length,
      loggedInAccounts: rows.filter((a) => a.loginState === 'logged_in').length,
      agentUsableAccounts: rows.filter((a) => a.agent_usable === true).length,
      highRiskAccounts: rows.filter((a) => a.consistency?.level === 'high').length,
      warnAccounts: rows.filter((a) => a.consistency?.level === 'warn').length,
    }
    const riskOverview = riskController
      ? await riskController.getOverview({ accounts: rows, proxies: driverCtx.proxies, profiles: driverCtx.profiles })
      : null
    const publishSummary = publishOrchestrator
      ? publishOrchestrator.getSummaryFromRecords(records)
      : null
    return {
      ...runtime,
      team,
      residentSessions: getResidentSessions(),
      accountStats: summary,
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
        let created = await accountsStore.create(params, { caller })
        if (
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
        const updated = await accountsStore.update(targetId, params, { caller })
        if (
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
      case 'launch_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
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
          accountId: acc.id,
          profileId: acc.profileId,
          url: targetUrl,
          reused: Boolean(launchRes?.reused),
          launch: launchRes?.launch,
        }
      }
      case 'stop_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未初始化独立浏览器环境')
        }
        sessionPool?.dropProfile?.(acc.profileId)
        const stopRes = await driver.stopProfile({ id: acc.profileId })
        return { ok: true, accountId: acc.id, profileId: acc.profileId, stopped: stopRes.stopped }
      }
      case 'probe_login': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
        const probe = await probeAccountLogin({
          account: acc,
          driver,
          sessionPool,
          silentProbe: params.silentProbe === true,
          force: params.force === true,
          logger,
        })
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
        resetLoginProbeBackoff(targetId)
        await analyticsService?.deleteAccountData?.(targetId)?.catch?.((err) => {
          logger?.warn?.('omnimux-social: analytics deleteAccountData warning', {
            accountId: targetId,
            error: err instanceof Error ? err.message : String(err),
          })
        })
        const profileCleanup = await cleanupAccountProfile(removed, {
          deleteProfile: params.deleteProfile !== false,
        })
        return { ok: true, deleted: removed, profileCleanup }
      }
      case 'check_network': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        assertAccountAgentUsable(acc, caller)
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
                if (!acc.profileId) {
                  results.push({ accountId, handle: acc.handle, status: 'skipped', ok: true, reason: 'unassigned_profile' })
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
    const [allAccounts, { profiles, proxies }] = await Promise.all([
      accountsStore.list(),
      safeLoadDriverContext(),
    ])
    if (accountId) {
      const target = allAccounts.find((a) => a.id === accountId)
      if (!target) throw new SocialError('not-found', `Account "${accountId}" not found`)
      return {
        ok: true,
        result: evaluateAccountConsistency({ account: target, accounts: allAccounts, profiles, proxies }),
      }
    }
    return {
      ok: true,
      ...evaluateMatrixConsistency({ accounts: allAccounts, profiles, proxies }),
    }
  }

  async function manageRuntime(params = {}, opts = {}) {
    const caller = opts.caller === 'ui' ? 'ui' : 'agent'
    const action = String(params.action || '').trim()

    switch (action) {
      case 'status':
        return getOverview()
      case 'diagnostics':
        return getDiagnostics()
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
          publishUploadTimeoutSeconds: params.publishUploadTimeoutSeconds,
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
        const driverCtx = await safeLoadDriverContext()
        const profile = acc.profileId ? driverCtx.profiles.find((p) => p.id === acc.profileId) || null : null
        const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
        const proxy = effectiveProxyId ? driverCtx.proxies.find((p) => p.id === effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
        const resolvedExitKey = params.exitKey || resolveExitKey({ account: acc, proxy, profile })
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
      case 'works':
        return listAnalyticsWorks(params)
      case 'work_history':
        return getAnalyticsWorkHistory({ workId: params.workId })
      case 'compare_works':
        return compareAnalyticsWorks({ workIds: params.workIds })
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
    configStore,
  }
}
