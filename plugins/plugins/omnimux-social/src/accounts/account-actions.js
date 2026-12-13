import { evaluateAccountConsistency, evaluateMatrixConsistency } from '../engine/consistency.js'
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
  accountsStore,
  loginFlow,
  analyticsService,
  sessionPool,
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
    const [{ profiles, proxies }, allAccounts] = await Promise.all([
      ctx.safeLoadDriverContext(),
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

  async function checkConsistency({ accountId } = {}) {
    const [allAccounts, { profiles, proxies }] = await Promise.all([
      accountsStore.list(),
      ctx.safeLoadDriverContext(),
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
          await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        }
        let created = await accountsStore.create(params, { caller })
        if (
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
        }
        const updated = await accountsStore.update(targetId, params, { caller })
        if (
          params.proxyId !== undefined &&
          updated.profileId &&
          typeof driver.upsertProfile === 'function' &&
          (await ctx.isDriverSidecarRunning())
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
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未初始化独立浏览器环境，请先初始化后再启动')
        }
        const explicitUrl = validateNavigationUrl(params.url)
        const targetUrl = explicitUrl || resolveAccountProfileUrl(acc)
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
            await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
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
            await ctx.assertProfileIdsUsableForCaller([session.profileId], caller)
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
          const { profiles } = await ctx.safeLoadDriverContext()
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

  return {
    listAccounts,
    getAccount,
    manageAccount,
    checkConsistency,
  }
}
