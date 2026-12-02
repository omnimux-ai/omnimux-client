import { evaluateAccountConsistency, evaluateMatrixConsistency } from './engine/consistency.js'
import { probeAccountLogin } from './accounts/login-probe.js'
import { SocialError } from './errors.js'
import { redactAny } from './redact.js'

function requireConfirm(confirm, actionLabel) {
  if (confirm !== true) {
    return {
      ok: false,
      error: 'confirmation-required',
      message: `Destructive operation "${actionLabel}" requires explicit confirm: true`,
    }
  }
  return null
}

/**
 * Single authoritative domain dispatcher shared by `/omnimux/social/*` HTTP routes
 * and `ctx.tools` (`social_*` tools).
 */
export function createSocialDispatcher(deps) {
  const { driver, accountsStore, teamClient, configStore, logger } = deps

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
        profileRunning: Boolean(profile && (profile.running === true || profile.status === 'running')),
        proxyLabel: proxy ? `${proxy.name || proxy.host}${proxy.last_country ? ` (${proxy.last_country})` : ''}` : null,
        exitIp: proxy?.last_ip || null,
        exitCountry: proxy?.last_country || null,
        consistency,
      }
    })
  }

  async function getOverview() {
    const [runtime, accounts, team] = await Promise.all([
      driver.getRuntimeStatus(),
      listAccounts(),
      teamClient.getStatus(),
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
    return {
      ...runtime,
      team,
      accountStats: summary,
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
    const caller = opts.caller === 'agent' ? 'agent' : 'ui'
    const action = String(params.action || '').trim()

    if (caller === 'agent' && (Object.hasOwn(params, 'agent_usable') || Object.hasOwn(params, 'agentUsable'))) {
      throw new SocialError(
        'account-permission-owner-only',
        'Only direct owner clicks in the UI can toggle agent_usable',
      )
    }

    switch (action) {
      case 'create': {
        const created = await accountsStore.create(params, { caller })
        const [enriched] = await enrichAccounts([created])
        return { ok: true, account: enriched }
      }
      case 'update': {
        const updated = await accountsStore.update(params.accountId || params.id, params, { caller })
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'bind_profile': {
        const accountId = params.accountId || params.id
        const acc = await accountsStore.getById(accountId)
        let profileId = params.profileId || null
        if (!profileId && params.createProfile !== false) {
          const createdProf = await driver.upsertProfile({
            name: params.profileName || `${acc.platform}-${acc.handle.replace(/^@/, '')}`,
            proxyId: params.proxyId ?? acc.proxyId ?? null,
            group: acc.group,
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
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未绑定独立指纹容器，请先绑定后再打开窗口')
        }
        const launchRes = await driver.launchProfile({ id: acc.profileId, cdp: Boolean(params.cdp) })
        await accountsStore.update(acc.id, { lastUsedAt: new Date().toISOString() }, { caller: 'ui' }).catch((err) => {
          logger?.warn?.('omnimux-social: lastUsedAt update warning', { error: err?.message })
        })
        return { ok: true, accountId: acc.id, profileId: acc.profileId, launch: launchRes.launch }
      }
      case 'stop_browser': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        if (!acc.profileId) {
          throw new SocialError('invalid-input', '该账号尚未绑定独立指纹容器')
        }
        const stopRes = await driver.stopProfile({ id: acc.profileId })
        return { ok: true, accountId: acc.id, profileId: acc.profileId, stopped: stopRes.stopped }
      }
      case 'probe_login': {
        const acc = await accountsStore.getById(params.accountId || params.id)
        const probe = await probeAccountLogin({ account: acc, driver, logger })
        const updated = await accountsStore.update(
          acc.id,
          { loginState: probe.loginState, lastProbedAt: probe.probedAt },
          { caller: 'ui' },
        )
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, probe, account: enriched }
      }
      case 'archive': {
        const updated = await accountsStore.update(params.accountId || params.id, { status: 'archived' }, { caller })
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'restore': {
        const updated = await accountsStore.update(params.accountId || params.id, { status: 'active' }, { caller })
        const [enriched] = await enrichAccounts([updated])
        return { ok: true, account: enriched }
      }
      case 'delete': {
        const guard = requireConfirm(params.confirm, 'delete_account')
        if (guard) return guard
        const removed = await accountsStore.remove(params.accountId || params.id)
        return { ok: true, deleted: removed }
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
    const caller = opts.caller === 'agent' ? 'agent' : 'ui'
    const action = String(params.action || '').trim()

    switch (action) {
      case 'status':
        return getOverview()
      case 'start':
        return driver.startSidecar()
      case 'stop':
        return driver.stopSidecar({ stopProfiles: Boolean(params.stopProfiles) })
      case 'restart':
        return driver.restartSidecar()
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
        })
        return { ok: true, config: redactAny(cfg) }
      }
      case 'probe_mcp':
        return { ok: true, mcp: await driver.probeMcp() }
      case 'reconnect_mcp':
        return { ok: true, mcp: await driver.reconnectMcp() }

      // Profiles
      case 'list_profiles':
        return { ok: true, ...(await driver.listProfiles(params.query || {})) }
      case 'list_personas':
        return { ok: true, ...(await driver.listPersonas()) }
      case 'upsert_profile':
        return driver.upsertProfile(params.profile || params)
      case 'batch_profiles':
        return driver.batchCreateProfiles(params)
      case 'launch_profile':
        return driver.launchProfile({ id: params.profileId || params.id, cdp: Boolean(params.cdp) })
      case 'stop_profile':
        return driver.stopProfile({ id: params.profileId || params.id })
      case 'clone':
      case 'clone_profile':
        return driver.cloneProfile({ profileId: params.profileId, name: params.name, count: params.count })
      case 'rerandomize':
        return driver.randomizeFingerprint({
          profileId: params.profileId,
          persona: params.persona,
          personaId: params.personaId || params.persona_id,
        })
      case 'reset_fingerprint':
        return driver.resetFingerprint({ profileId: params.profileId })
      case 'trash':
      case 'trash_profile':
        return driver.trashProfile({ profileId: params.profileId })
      case 'trash_list':
        return { ok: true, ...(await driver.listTrash()) }
      case 'restore_profile':
        return driver.restoreTrash({ profileId: params.profileId })
      case 'purge': {
        const guard = requireConfirm(params.confirm, 'purge_profile')
        if (guard) return guard
        return driver.purgeTrash({ profileId: params.profileId })
      }
      case 'detect_suite':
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
        return driver.bindBlocklist({ profileId: params.profileId, blocklists: params.blocklists })
      case 'delete_blocklist': {
        const guard = requireConfirm(params.confirm, 'delete_blocklist')
        if (guard) return guard
        return driver.deleteBlocklist({ name: params.name })
      }

      // Extensions & Mirror
      case 'list_extensions':
        return { ok: true, ...(await driver.listExtensions({ profileId: params.profileId })) }
      case 'install_extension':
        return driver.installExtension(params)
      case 'remove_extension': {
        const guard = requireConfirm(params.confirm, 'remove_extension')
        if (guard) return guard
        return driver.removeExtension({ extensionId: params.extensionId, profileId: params.profileId })
      }
      case 'mirror_status':
        return { ok: true, mirror: await driver.getMirrorStatus() }
      case 'mirror_start':
        return { ok: true, mirror: await driver.startMirror(params) }
      case 'mirror_stop':
        return { ok: true, mirror: await driver.stopMirror() }

      default:
        throw new SocialError('invalid-input', `Unknown runtime action "${action}"`)
    }
  }

  async function manageTeamSync(params = {}) {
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
        return teamClient.launchTeamProfile(params)
      case 'stop_profile':
        return teamClient.stopTeamProfile(params)
      case 'share_local_profile':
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

  return {
    getOverview,
    listAccounts,
    getAccount,
    manageAccount,
    checkConsistency,
    manageRuntime,
    manageTeamSync,
    configurePaths,
    configStore,
  }
}
