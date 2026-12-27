import { resolveAccountProfileUrl, validateNavigationUrl } from '../accounts/profile-url.js'
import { evaluateAccountConsistency } from './consistency.js'
import { SocialError } from '../errors.js'
import { redactAny, redactProxy } from '../redact.js'
import { requireConfirm } from '../../lib/host-kit.js'
import { extractNetworkProbeInfo, normalizeExplicitProfileIds } from '../dispatcher-helpers.js'
import { evaluateExitIpUsage } from './ip-purity.js'
import { pickDiversePersona } from './persona-picker.js'
import { parseProxyBatch, redactParsedProxy } from './proxy-parser.js'

/**
 * Create browser runtime, profile/proxy/extension, and team sync action handlers
 * for SocialDispatcher.
 */
export function createRuntimeActions({
  ctx,
  driver,
  accountsStore,
  riskController = null,
  teamClient,
  sessionPool,
  getOverview,
  getDiagnostics,
  getResidentSessions,
  logger,
}) {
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
          await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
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
      case 'suggest_persona': {
        const [personasRes, profilesRes] = await Promise.all([
          driver.listPersonas(),
          driver.listProfiles({}).catch(() => ({ profiles: [] })),
        ])
        const picked = pickDiversePersona({
          personas: Array.isArray(personasRes?.personas) ? personasRes.personas : [],
          profiles: Array.isArray(profilesRes?.profiles) ? profilesRes.profiles : [],
          platform: params.platform,
        })
        return { ok: true, suggestion: picked }
      }
      case 'preview_profile': {
        if (typeof driver.previewProfile !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support profile.preview')
        }
        const targetProfileId = params.profileId || params.id
        if (targetProfileId) {
          await ctx.assertProfileIdsUsableForCaller([targetProfileId], caller)
        }
        return driver.previewProfile(params.profile || params)
      }
      case 'upsert_profile': {
        const profileInput = params.profile || params
        if (typeof profileInput?.id === 'string' && profileInput.id.trim()) {
          await ctx.assertProfileIdsUsableForCaller([profileInput.id], caller)
        }
        return driver.upsertProfile(profileInput)
      }
      case 'batch_profiles':
        return driver.batchCreateProfiles(params)
      case 'launch_profile': {
        const profileId = params.profileId || params.id
        await ctx.assertProfileIdsUsableForCaller([profileId], caller)
        const cdp = params.cdp !== false
        const allAccounts = await accountsStore.list()
        const nonArchived = allAccounts.filter((a) => a && a.profileId === profileId && a.status !== 'archived')
        const canBypassRiskGate = caller === 'ui' && params.ignoreRiskGate === true && params.confirm === true
        if (nonArchived.length > 0 && !canBypassRiskGate) {
          const [{ profiles, proxies }, devices] = await Promise.all([
            ctx.safeLoadDriverContext(),
            ctx.safeLoadDevices(),
          ])
          for (const bound of nonArchived) {
            const consistency = evaluateAccountConsistency({
              account: bound,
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
                highMessages.join('; ') || 'High anti-association consistency risk blocked profile launch.',
                { accountId: bound.id, profileId, checks: consistency.checks },
              )
            }
          }
        }
        let targetUrl = validateNavigationUrl(params.url)
        if (!targetUrl && profileId) {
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
        const res = await ctx.launchInteractiveWindow({ profileId, url: targetUrl || undefined, cdp })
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
        await ctx.assertProfileIdsUsableForCaller([targetProfileId], caller)
        sessionPool?.dropProfile?.(targetProfileId)
        return driver.stopProfile({ id: targetProfileId })
      }
      case 'clone':
      case 'clone_profile':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.cloneProfile({ profileId: params.profileId, name: params.name, count: params.count })
      case 'rerandomize':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.randomizeFingerprint({
          profileId: params.profileId,
          persona: params.persona,
          personaId: params.personaId || params.persona_id,
        })
      case 'reset_fingerprint':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.resetFingerprint({ profileId: params.profileId })
      case 'trash':
      case 'trash_profile':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        sessionPool?.dropProfile?.(params.profileId)
        return driver.trashProfile({ profileId: params.profileId })
      case 'trash_list':
        return { ok: true, ...(await driver.listTrash()) }
      case 'restore_profile':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.restoreTrash({ profileId: params.profileId })
      case 'purge': {
        const guard = requireConfirm(params.confirm, 'purge_profile')
        if (guard) return guard
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.purgeTrash({ profileId: params.profileId })
      }
      case 'detect_suite':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return driver.checkFingerprint({ profileId: params.profileId, detectUrl: params.detectUrl })

      // Proxies
      case 'list_proxies':
        return { ok: true, ...(await driver.listProxies()) }
      case 'upsert_proxy':
        return driver.upsertProxy(params.proxy || params)
      case 'parse_proxies': {
        const rawText = typeof params.text === 'string'
          ? params.text
          : Array.isArray(params.lines)
            ? params.lines.map((l) => String(l ?? '')).join('\n')
            : ''
        if (!rawText.trim()) {
          throw new SocialError('invalid-input', 'At least one proxy line is required')
        }
        let existingPoolCheckFailed = false
        const existingRes = typeof driver.listProxies === 'function'
          ? await driver.listProxies().catch((err) => {
              existingPoolCheckFailed = true
              logger?.warn?.('omnimux-social: parse_proxies listProxies failed', { error: err instanceof Error ? err.message : String(err) })
              return { proxies: [] }
            })
          : { proxies: [] }
        const existingProxies = Array.isArray(existingRes?.proxies) ? existingRes.proxies : []
        const parsed = parseProxyBatch(rawText, {
          existingProxies,
          defaultProtocol: params.defaultProtocol || params.kind || 'http',
        })
        return {
          ok: true,
          existingPoolCheckFailed,
          items: parsed.items.map((item) => ({
            lineNumber: item.lineNumber,
            sameEndpointWarning: Boolean(item.sameEndpointWarning),
            ...redactParsedProxy(item),
          })),
          errors: parsed.errors,
          duplicates: parsed.duplicates,
          summary: parsed.summary,
        }
      }
      case 'import_proxies': {
        const rawText = typeof params.text === 'string'
          ? params.text
          : Array.isArray(params.lines)
            ? params.lines.map((l) => String(l ?? '')).join('\n')
            : ''
        if (!rawText.trim()) {
          throw new SocialError('invalid-input', 'At least one proxy line is required')
        }
        const allowDuplicates = Boolean(params.allowDuplicates)
        const existingRes = (!allowDuplicates && typeof driver.listProxies === 'function')
          ? await driver.listProxies()
          : { proxies: [] }
        const existingProxies = Array.isArray(existingRes?.proxies) ? existingRes.proxies : []
        const parsed = parseProxyBatch(rawText, {
          existingProxies: allowDuplicates ? [] : existingProxies,
          defaultProtocol: params.defaultProtocol || params.kind || 'http',
        })
        if (parsed.items.length === 0) {
          if (parsed.duplicates.length > 0 && parsed.errors.length === 0) {
            return {
              ok: true,
              importedCount: 0,
              skippedDuplicates: parsed.duplicates,
              errors: parsed.errors,
              summary: parsed.summary,
              proxies: [],
            }
          }
          throw new SocialError('invalid-input', 'No valid proxy entries found to import', {
            errors: parsed.errors,
            duplicates: parsed.duplicates,
          })
        }
        const namePrefix = typeof params.namePrefix === 'string' ? params.namePrefix.trim() : ''
        const imported = []
        const writeErrors = []
        for (let idx = 0; idx < parsed.items.length; idx += 1) {
          const item = parsed.items[idx]
          const label = namePrefix ? `${namePrefix}-${idx + 1}` : item.name
          try {
            const upserted = await driver.upsertProxy({
              name: label,
              kind: item.kind,
              host: item.host,
              port: item.port,
              username: item.username,
              password: item.password,
            })
            imported.push(redactProxy(upserted?.proxy || { ...item, id: upserted?.id || null, name: label }))
          } catch (err) {
            writeErrors.push({
              lineNumber: item.lineNumber,
              rawPreview: redactParsedProxy(item)?.preview || `${item.host}:${item.port}`,
              error: err instanceof Error ? err.message : String(err),
            })
          }
        }
        return {
          ok: writeErrors.length === 0 || imported.length > 0,
          importedCount: imported.length,
          skippedDuplicates: parsed.duplicates,
          errors: [...parsed.errors, ...writeErrors],
          summary: {
            ...parsed.summary,
            invalid: parsed.errors.length + writeErrors.length,
            imported: imported.length,
          },
          proxies: imported,
        }
      }
      case 'check_proxy':
      case 'diagnose_proxy': {
        const proxyAction = action === 'diagnose_proxy' ? 'diagnose' : 'check'
        const raw = await driver.checkProxy({ proxyId: params.proxyId, action: proxyAction, geoipPath: params.geoipPath })
        const probe = extractNetworkProbeInfo(raw)
        const [allAccounts, driverCtx] = await Promise.all([
          accountsStore.list().catch(() => []),
          ctx.safeLoadDriverContext(),
        ])
        const exitIpUsage = evaluateExitIpUsage({
          exitIp: probe.exitIp,
          proxyId: params.proxyId,
          accounts: allAccounts,
          profiles: driverCtx.profiles,
          proxies: driverCtx.proxies,
        })
        const suggestedKind = raw?.result?.suggested_kind || raw?.suggested_kind || null
        return {
          ...raw,
          ipPurity: probe.ipPurity,
          exitIpUsage,
          suggestedKind,
        }
      }
      case 'sniff_proxy': {
        if (typeof driver.sniffProxy !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support proxies.sniff')
        }
        return driver.sniffProxy({
          host: params.host,
          port: params.port,
          allowLocalLoopback: caller === 'ui' && params.allowLocalLoopback === true,
        })
      }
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
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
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
            await ctx.assertNoDisabledProfilesForWildcard(caller)
          } else {
            await ctx.assertProfileIdsUsableForCaller(explicitIds, caller)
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
            await ctx.assertNoDisabledProfilesForWildcard(caller)
          } else {
            await ctx.assertProfileIdsUsableForCaller(explicitIds, caller)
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
        await ctx.assertProfileIdsUsableForCaller(mirrorCandidates, caller)
        return { ok: true, mirror: await driver.startMirror(params) }
      }
      case 'mirror_stop':
        return { ok: true, mirror: await driver.stopMirror() }

      // Browser Quick Warmup & Multi-Day Farm Scheduling
      case 'warm_defaults':
        if (typeof driver.getWarmDefaults !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support warm.defaults')
        }
        return { ok: true, ...(await driver.getWarmDefaults()) }
      case 'warm_status':
        if (typeof driver.getWarmStatus !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support warm.status')
        }
        return { ok: true, ...(await driver.getWarmStatus()) }
      case 'warm_start': {
        if (typeof driver.startWarmup !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support warm.start')
        }
        const guard = requireConfirm(params.confirm, 'warm_start')
        if (guard) return guard
        const targetIds = normalizeExplicitProfileIds([
          params.profileId,
          ...(Array.isArray(params.profileIds) ? params.profileIds : []),
        ])
        if (targetIds.length === 0) {
          throw new SocialError('invalid-input', 'At least one profileId is required for warm_start')
        }
        await ctx.assertProfileIdsUsableForCaller(targetIds, caller)
        const allAccounts = await accountsStore.list()
        const [{ profiles, proxies }, devices] = await Promise.all([
          ctx.safeLoadDriverContext(),
          ctx.safeLoadDevices(),
        ])
        const canBypassRiskGate = caller === 'ui' && params.ignoreRiskGate === true && params.confirm === true
        const riskSnap = riskController
          ? await riskController.getOverview({ accounts: allAccounts, proxies, profiles, devices })
          : null
        for (const pid of targetIds) {
          const bound = allAccounts.filter((a) => a && a.profileId === pid && a.status !== 'archived')
          if (!canBypassRiskGate) {
            for (const acc of bound) {
              const cons = evaluateAccountConsistency({ account: acc, accounts: allAccounts, profiles, proxies, devices })
              if (cons.level === 'high') {
                const highMsgs = cons.checks.filter((c) => c?.level === 'high' && c.message).map((c) => c.message)
                throw new SocialError(
                  'consistency-high-risk',
                  highMsgs.join('; ') || 'High anti-association risk blocked browser warmup.',
                  { accountId: acc.id, profileId: pid, checks: cons.checks },
                )
              }
            }
          }
          if (riskSnap && bound.length > 0) {
            for (const acc of bound) {
              const entry = riskSnap?.accounts?.find((item) => item.accountId === acc.id)
              if (entry?.stage === 'restricted') {
                throw new SocialError('risk-blocked', `Account "${acc.handle}" is restricted and cannot run warmup`)
              }
              if (entry?.exitKey && riskSnap?.activeBreakers?.some((b) => b.exitKey === entry.exitKey)) {
                throw new SocialError('circuit-open', `Exit "${entry.exitKey}" has an active circuit breaker`)
              }
            }
          }
        }
        const names = {}
        for (const pid of targetIds) {
          const prof = profiles.find((p) => p && p.id === pid)
          if (prof?.name) names[pid] = prof.name
        }
        const res = await driver.startWarmup({
          profileIds: targetIds,
          urls: params.urls,
          dwellSeconds: params.dwellSeconds,
          followLink: params.followLink !== false,
          closeAfter: params.closeAfter !== false,
          names,
        })
        await riskController?.recordAuditEvent?.({
          type: 'warmup_started',
          caller,
          reason: `profiles=${targetIds.length}`,
        })
        return res
      }
      case 'warm_stop': {
        if (typeof driver.stopWarmup !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support warm.stop')
        }
        const targetId = params.profileId || params.id
        await ctx.assertProfileIdsUsableForCaller([targetId], caller)
        const res = await driver.stopWarmup({ profileId: targetId })
        await riskController?.recordAuditEvent?.({
          type: 'warmup_stopped',
          caller,
          reason: `profile=${targetId}`,
        })
        return res
      }
      case 'warm_clear': {
        if (typeof driver.clearWarmup !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support warm.clear')
        }
        return driver.clearWarmup()
      }
      case 'farm_list':
        if (typeof driver.listFarms !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support farm.list')
        }
        return { ok: true, ...(await driver.listFarms()) }
      case 'farm_create': {
        if (typeof driver.createFarm !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support farm.create')
        }
        const guard = requireConfirm(params.confirm, 'farm_create')
        if (guard) return guard
        const targetIds = normalizeExplicitProfileIds([
          params.profileId,
          ...(Array.isArray(params.profileIds) ? params.profileIds : []),
          ...(Array.isArray(params.targets) ? params.targets.map((t) => t?.id) : []),
        ])
        if (targetIds.length === 0) {
          throw new SocialError('invalid-input', 'At least one profileId is required for farm_create')
        }
        await ctx.assertProfileIdsUsableForCaller(targetIds, caller)
        const allAccounts = await accountsStore.list()
        const [{ profiles, proxies }, devices] = await Promise.all([
          ctx.safeLoadDriverContext(),
          ctx.safeLoadDevices(),
        ])
        const canBypassRiskGate = caller === 'ui' && params.ignoreRiskGate === true && params.confirm === true
        const hostTz = typeof Intl?.DateTimeFormat === 'function'
          ? (Intl.DateTimeFormat().resolvedOptions()?.timeZone || 'UTC')
          : 'UTC'
        const targets = []
        const riskSnap = riskController
          ? await riskController.getOverview({ accounts: allAccounts, proxies, profiles, devices })
          : null
        for (const pid of targetIds) {
          const bound = allAccounts.filter((a) => a && a.profileId === pid && a.status !== 'archived')
          if (!canBypassRiskGate) {
            for (const acc of bound) {
              const cons = evaluateAccountConsistency({ account: acc, accounts: allAccounts, profiles, proxies, devices })
              if (cons.level === 'high') {
                const highMsgs = cons.checks.filter((c) => c?.level === 'high' && c.message).map((c) => c.message)
                throw new SocialError(
                  'consistency-high-risk',
                  highMsgs.join('; ') || 'High anti-association risk blocked farm scheduling.',
                  { accountId: acc.id, profileId: pid, checks: cons.checks },
                )
              }
            }
          }
          for (const acc of bound) {
            const entry = riskSnap?.accounts?.find((item) => item.accountId === acc.id)
            if (entry?.stage === 'restricted') {
              throw new SocialError('risk-blocked', `Account "${acc.handle}" is restricted and cannot join a warmup farm`)
            }
            if (entry?.exitKey && riskSnap?.activeBreakers?.some((b) => b.exitKey === entry.exitKey)) {
              throw new SocialError('circuit-open', `Exit "${entry.exitKey}" has an active circuit breaker`)
            }
          }
          const prof = profiles.find((p) => p && p.id === pid) || null
          const acc = bound[0] || null
          const effectiveProxyId = acc?.proxyId || prof?.proxy_id || prof?.proxy?.id || null
          const proxy = effectiveProxyId ? proxies.find((px) => px.id === effectiveProxyId) || prof?.proxy || null : prof?.proxy || null
          const timezone = proxy?.last_timezone || prof?.timezone || hostTz
          targets.push({ id: pid, name: prof?.name || pid, timezone })
        }
        const res = await driver.createFarm({
          name: params.name,
          urls: params.urls,
          days: params.days,
          sitesPerDay: params.sitesPerDay,
          hours: params.hours,
          dwellSeconds: params.dwellSeconds,
          followLink: params.followLink !== false,
          atOnce: params.atOnce,
          setStage: params.setStage === true,
          targets,
        })
        await riskController?.recordAuditEvent?.({
          type: 'farm_created',
          caller,
          reason: `profiles=${targets.length}, days=${params.days ?? 7}`,
        })
        return res
      }
      case 'farm_pause': {
        if (typeof driver.pauseFarm !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support farm.pause')
        }
        const farmId = params.farmId || params.id
        const listed = await driver.listFarms()
        const farm = (listed.farms || []).find((f) => f && f.id === farmId)
        if (!farm) throw new SocialError('not-found', `Warmup farm "${farmId}" not found`)
        const targetIds = Array.isArray(farm.targets)
          ? farm.targets.map((t) => t?.id).filter(Boolean)
          : Array.isArray(farm.profiles)
            ? farm.profiles.map((p) => p?.id || p?.profile_id).filter(Boolean)
            : []
        if (targetIds.length > 0) {
          await ctx.assertProfileIdsUsableForCaller(targetIds, caller)
        }
        const paused = params.paused !== false
        const res = await driver.pauseFarm({ farmId, paused })
        await riskController?.recordAuditEvent?.({
          type: paused ? 'farm_paused' : 'farm_resumed',
          caller,
          reason: `farm=${farmId}`,
        })
        return res
      }
      case 'farm_delete': {
        if (typeof driver.deleteFarm !== 'function') {
          throw new SocialError('runtime-unavailable', 'Driver does not support farm.delete')
        }
        const guard = requireConfirm(params.confirm, 'farm_delete')
        if (guard) return guard
        const farmId = params.farmId || params.id
        const listed = await driver.listFarms()
        const farm = (listed.farms || []).find((f) => f && f.id === farmId)
        if (!farm) throw new SocialError('not-found', `Warmup farm "${farmId}" not found`)
        const targetIds = Array.isArray(farm.targets)
          ? farm.targets.map((t) => t?.id).filter(Boolean)
          : Array.isArray(farm.profiles)
            ? farm.profiles.map((p) => p?.id || p?.profile_id).filter(Boolean)
            : []
        if (targetIds.length > 0) {
          await ctx.assertProfileIdsUsableForCaller(targetIds, caller)
        }
        const res = await driver.deleteFarm({ farmId })
        await riskController?.recordAuditEvent?.({
          type: 'farm_deleted',
          caller,
          reason: `farm=${farmId}`,
        })
        return res
      }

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
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return teamClient.launchTeamProfile(params)
      case 'stop_profile':
        await ctx.assertProfileIdsUsableForCaller([params.profileId], caller)
        return teamClient.stopTeamProfile(params)
      case 'share_local_profile':
        await ctx.assertProfileIdsUsableForCaller([params.localProfileId, params.profileId], caller)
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
    manageRuntime,
    manageTeamSync,
    configurePaths,
  }
}
