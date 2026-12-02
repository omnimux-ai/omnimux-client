import { lstat } from 'node:fs/promises'
import { PINNED_UPSTREAM, UPSTREAM_MCP_TOOL_NAMES } from '../constants.js'
import { SocialError, normalizeCoreLaunchError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import {
  getPlatformInfo,
  probeCoreInstallation,
  probeWidevineCdm,
  resolveAgentBinary,
  resolveCoreExecutable,
  validateAgentBinaryFile,
  validateCoreExecutableFile,
} from './platform.js'
import { redactAny, redactProfile, redactProxy } from '../redact.js'
import { assertBrowserEngineDriver } from './driver.js'

function cleanOptionalId(val) {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return !trimmed || trimmed === 'all' ? null : trimmed
}

function asArray(val, field) {
  if (Array.isArray(val)) return val
  if (val && typeof val === 'object' && Array.isArray(val[field])) return val[field]
  return []
}

function pickDefaultPersonaId(personas, platform = process.platform) {
  const list = asArray(personas, 'personas').filter((p) => p && typeof p.id === 'string' && p.id.trim())
  if (list.length === 0) return ''
  const want = platform === 'darwin' ? /mac/i : platform === 'win32' ? /win/i : /linux/i
  const match = list.find((p) => want.test(String(p.os || p.id)))
  return (match || list[0]).id
}

export function normalizeProfilePayload(body = {}, existing = null, opts = {}) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const name = typeof body.name === 'string' ? body.name.trim() : String(existing?.name || '').trim()
  if (!opts.allowEmptyName && !name) {
    throw new SocialError('invalid-input', 'Profile name is required')
  }

  let projectId = existing?.project_id ?? null
  for (const key of ['project_id', 'projectId', 'group_id', 'groupId', 'group']) {
    if (body[key] !== undefined) {
      projectId = cleanOptionalId(body[key])
      break
    }
  }

  let proxyId = existing?.proxy_id ?? existing?.proxy?.id ?? null
  for (const key of ['proxy_id', 'proxyId']) {
    if (body[key] !== undefined) {
      proxyId = cleanOptionalId(body[key])
      break
    }
  }

  const explicitPersona = cleanOptionalId(body.persona_id) ?? cleanOptionalId(body.persona)
  const personaId = explicitPersona ?? cleanOptionalId(existing?.persona_id) ?? cleanOptionalId(opts.fallbackPersonaId) ?? ''
  if (!opts.allowEmptyPersona && !personaId) {
    throw new SocialError('invalid-input', 'A valid Persona ID is required')
  }

  let startUrls = Array.isArray(existing?.start_urls) ? existing.start_urls.map(String).filter(Boolean) : []
  if (Array.isArray(body.start_urls)) {
    startUrls = body.start_urls.map((u) => String(u).trim()).filter(Boolean)
  } else if (typeof body.start_url === 'string' || typeof body.startUrl === 'string') {
    const raw = String(body.start_url ?? body.startUrl ?? '').trim()
    startUrls = raw ? [raw] : []
  }

  const allowNoProxy = typeof body.allow_no_proxy === 'boolean'
    ? body.allow_no_proxy
    : typeof body.allowNoProxy === 'boolean'
      ? body.allowNoProxy
      : existing
        ? Boolean(existing.allow_no_proxy)
        : !proxyId

  return {
    id,
    project_id: projectId,
    name,
    notes: typeof body.notes === 'string' ? body.notes : String(existing?.notes ?? ''),
    tags: Array.isArray(body.tags) ? body.tags.map(String) : Array.isArray(existing?.tags) ? existing.tags.map(String) : [],
    status: typeof body.status === 'string' ? body.status : String(existing?.status ?? ''),
    blocklists: Array.isArray(body.blocklists) ? body.blocklists.map(String) : Array.isArray(existing?.blocklists) ? existing.blocklists.map(String) : [],
    start_urls: startUrls,
    persona_id: personaId,
    proxy_id: proxyId,
    allow_no_proxy: allowNoProxy,
    fp_seed: typeof body.fp_seed === 'number' && Number.isFinite(body.fp_seed) ? Math.trunc(body.fp_seed) : Math.trunc(existing?.fp_seed || 0),
    created_at: existing?.created_at ?? null,
    updated_at: existing?.updated_at ?? null,
  }
}

export function normalizeProxyPayload(body = {}, existing = null) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const host = String(body.host ?? existing?.host ?? '').trim()
  const rawPort = body.port ?? existing?.port
  const port = typeof rawPort === 'number' ? rawPort : Number.parseInt(String(rawPort || ''), 10)
  if (!host) throw new SocialError('invalid-input', 'Proxy host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SocialError('invalid-input', 'Proxy port must be 1-65535')
  }
  const kind = String(body.kind || body.scheme || body.protocol || existing?.kind || 'http').trim().toLowerCase()
  const name = String(body.name ?? existing?.name ?? `${host}:${port}`).trim() || `${host}:${port}`
  return {
    id,
    name,
    kind,
    host,
    port,
    username: body.username !== undefined ? (body.username ? String(body.username) : null) : (existing?.username ?? null),
    password: body.password !== undefined ? (body.password ? String(body.password) : null) : (existing?.password ?? null),
    last_country: existing?.last_country ?? null,
    last_ip: existing?.last_ip ?? null,
    last_timezone: existing?.last_timezone ?? null,
    last_location: existing?.last_location ?? null,
    rotate_url: body.rotate_url || body.rotateUrl || existing?.rotate_url || null,
    checker_url: body.checker_url || body.checkerUrl || existing?.checker_url || null,
  }
}

/**
 * PiBrowseDriver implementing BrowserEngineDriver over out-of-process fury-agent + MCP.
 */
export function createPiBrowseDriver(deps) {
  const { paths, configStore, ipcClient, installer, sidecar, mcpBridge, logger } = deps

  async function ensureSidecarRunning() {
    if (sidecar.getStatus().running) return sidecar.getStatus()
    return sidecar.start()
  }

  const driver = {
    getPlatformSupport() {
      return getPlatformInfo({ platform: deps.platform, arch: deps.arch })
    },

    async getRuntimeStatus() {
      const [config, widevine] = await Promise.all([
        configStore.load(),
        probeWidevineCdm({ platform: deps.platform, ...(deps.widevineProbeOpts || {}) }),
      ])
      const [agent, core] = await Promise.all([
        resolveAgentBinary({ paths, config, platform: deps.platform, standaloneCandidates: deps.standaloneCandidates }),
        probeCoreInstallation({ dataDir: paths.dataDir, corePath: config.corePath, platform: deps.platform }),
      ])
      const platform = driver.getPlatformSupport()
      const sidecarStatus = sidecar.getStatus()
      const mcpStatus = mcpBridge.getStatus()
      const installStatus = installer.getStatus()

      const invalidConfiguredCoreProblem =
        config.corePath && !core.installed
          ? `已配置的 FURY_CORE 路径未找到可执行 Chromium 内核：${config.corePath}`
          : null
      let effectiveCore = { ...core, problem: invalidConfiguredCoreProblem }

      let stats = {
        profilesTotal: 0,
        runningProfiles: 0,
        trashedProfiles: 0,
        proxiesTotal: 0,
        blocklistsTotal: 0,
        extensionsTotal: 0,
        mirrorActive: false,
        upstreamMcpToolsCount: UPSTREAM_MCP_TOOL_NAMES.length,
      }

      if (sidecarStatus.running) {
        const [statusRes, profilesRes, trashRes, proxiesRes, blRes, extRes, mirrorRes] = await Promise.all([
          ipcClient.call('status', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc status failed', { error: err?.message }); return null }),
          ipcClient.call('profiles.list', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc profiles.list failed', { error: err?.message }); return [] }),
          ipcClient.call('profiles.trash', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc profiles.trash failed', { error: err?.message }); return [] }),
          ipcClient.call('proxies.list', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc proxies.list failed', { error: err?.message }); return [] }),
          ipcClient.call('blocklists.list', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc blocklists.list failed', { error: err?.message }); return [] }),
          ipcClient.call('extensions.list_all', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc extensions.list_all failed', { error: err?.message }); return [] }),
          ipcClient.call('mirror.status', {}, { timeoutMs: 2500 }).catch((err) => { logger?.warn?.('omnimux-social: ipc mirror.status failed', { error: err?.message }); return { active: false } }),
        ])

        if (statusRes && typeof statusRes === 'object') {
          const runtimeCoreRaw = typeof statusRes.core === 'string' && statusRes.core.trim() ? statusRes.core.trim() : null
          const runtimeCoreExe = runtimeCoreRaw ? await resolveCoreExecutable(runtimeCoreRaw, deps.platform) : null
          const coreProblem = invalidConfiguredCoreProblem || (typeof statusRes.core_problem === 'string' ? statusRes.core_problem.trim() || null : null)
          if (!effectiveCore.installed && !config.corePath && runtimeCoreExe) {
            effectiveCore = { installed: true, source: 'sidecar', path: runtimeCoreExe, problem: coreProblem }
          } else {
            effectiveCore = { ...effectiveCore, problem: coreProblem }
          }
        }

        const profList = asArray(profilesRes, 'profiles')
        const trashList = asArray(trashRes, 'profiles')
        const proxyList = asArray(proxiesRes, 'proxies')
        const blList = asArray(blRes, 'blocklists')
        const extList = asArray(extRes, 'extensions')

        stats = {
          ...stats,
          profilesTotal: profList.length,
          runningProfiles: profList.filter((p) => p?.running === true || p?.status === 'running').length,
          trashedProfiles: trashList.length,
          proxiesTotal: proxyList.length,
          blocklistsTotal: blList.length,
          extensionsTotal: extList.length,
          mirrorActive: Boolean(mirrorRes?.active),
        }
      }

      return {
        driver: 'pibrowse',
        upstream: PINNED_UPSTREAM,
        platform,
        config: {
          autoStartSidecar: Boolean(config.autoStartSidecar),
          autoRegisterMcp: config.autoRegisterMcp !== false,
          agentPath: config.agentPath || null,
          corePath: config.corePath || null,
          geoipPath: config.geoipPath || null,
        },
        agent,
        core: effectiveCore,
        widevine,
        sidecar: sidecarStatus,
        mcp: mcpStatus,
        installer: installStatus,
        paths: {
          rootDir: paths.rootDir,
          dataDir: paths.dataDir,
          socketPath: paths.socketPath,
        },
        stats,
      }
    },

    async startSidecar() {
      const status = await sidecar.start()
      await mcpBridge.sync({ force: false }).catch((err) => {
        logger?.warn?.('omnimux-social: mcp sync after start warning', { error: err?.message })
      })
      return { ok: true, sidecar: status }
    },

    async stopSidecar({ stopProfiles = false } = {}) {
      const status = await sidecar.stop({ stopProfiles: Boolean(stopProfiles) })
      return { ok: true, sidecar: status }
    },

    async restartSidecar() {
      const status = await sidecar.restart()
      await mcpBridge.reconnect().catch((err) => {
        logger?.warn?.('omnimux-social: mcp reconnect after restart warning', { error: err?.message })
      })
      return { ok: true, sidecar: status }
    },

    async installRuntime(opts = {}) {
      if (opts.reuseStandalone) {
        return installer.reuseStandalone({ standaloneCandidates: deps.standaloneCandidates })
      }
      return installer.installAgent(opts)
    },

    cancelInstall(target = 'all') {
      return installer.cancelInstall(target)
    },

    async downloadCore() {
      await ensureSidecarRunning()
      return installer.installCore({ ipcClient })
    },

    async clearCache() {
      return installer.clearCache()
    },

    async configurePaths({ agentPath, corePath, autoStartSidecar } = {}) {
      const patch = {}
      if (agentPath !== undefined) {
        if (!agentPath) {
          patch.agentPath = null
        } else {
          const checked = await validateAgentBinaryFile(agentPath, deps.platform)
          if (!checked.valid) throw new SocialError('invalid-input', checked.error)
          patch.agentPath = checked.path
        }
      }
      if (corePath !== undefined) {
        if (!corePath) {
          patch.corePath = null
        } else {
          const checked = await validateCoreExecutableFile(corePath, deps.platform)
          if (!checked.valid) throw new SocialError('invalid-input', checked.error)
          patch.corePath = checked.path
        }
      }
      if (typeof autoStartSidecar === 'boolean') {
        patch.autoStartSidecar = autoStartSidecar
      }
      return configStore.update(patch)
    },

    async listProfiles(query = {}) {
      if (!sidecar.getStatus().running) return { profiles: [], trash: [], groups: [] }
      const [profilesRes, trashRes, groupsRes] = await Promise.all([
        ipcClient.call('profiles.list', query),
        ipcClient.call('profiles.trash', {}).catch((err) => { logger?.warn?.('omnimux-social: trash list error', { error: err?.message }); return [] }),
        ipcClient.call('projects.list', {}).catch((err) => { logger?.warn?.('omnimux-social: projects list error', { error: err?.message }); return [] }),
      ])
      return {
        profiles: asArray(profilesRes, 'profiles').map(redactProfile),
        trash: asArray(trashRes, 'profiles').map(redactProfile),
        groups: asArray(groupsRes, 'projects'),
      }
    },

    async listPersonas() {
      if (!sidecar.getStatus().running) return { personas: [] }
      const res = await ipcClient.call('personas.list', {})
      return { personas: asArray(res, 'personas') }
    },

    async upsertProfile(body = {}) {
      await ensureSidecarRunning()
      const [{ profiles }, { personas }] = await Promise.all([
        driver.listProfiles(),
        driver.listPersonas().catch((err) => { logger?.warn?.('omnimux-social: personas fallback', { error: err?.message }); return { personas: [] } }),
      ])
      const existing = body.id ? profiles.find((p) => p.id === body.id) || null : null
      const payload = normalizeProfilePayload(body, existing, { fallbackPersonaId: pickDefaultPersonaId(personas, deps.platform) })
      const saved = await ipcClient.call('profiles.upsert', { profile: payload })
      return { ok: true, profile: redactProfile(saved?.profile || saved) }
    },

    async batchCreateProfiles(body = {}) {
      await ensureSidecarRunning()
      const { personas } = await driver.listPersonas()
      const count = Math.max(1, Math.min(20, Number(body.count) || 1))
      const basePayload = normalizeProfilePayload({ ...body, name: body.prefix || body.name || 'Social' }, null, {
        fallbackPersonaId: pickDefaultPersonaId(personas, deps.platform),
      })
      const created = await ipcClient.call('profiles.createMany', { template: basePayload, count })
      return { ok: true, profiles: asArray(created, 'profiles').map(redactProfile) }
    },

    async launchProfile({ id, cdp = false } = {}) {
      if (!id) throw new SocialError('invalid-input', 'profile id is required')
      await ensureSidecarRunning()
      try {
        const res = await ipcClient.call('profiles.launch', { id, cdp: Boolean(cdp) })
        return { ok: true, profileId: id, launch: redactAny(res) }
      } catch (err) {
        throw new SocialError('runtime-unavailable', normalizeCoreLaunchError(err instanceof Error ? err.message : String(err)))
      }
    },

    async stopProfile({ id } = {}) {
      if (!id) throw new SocialError('invalid-input', 'profile id is required')
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.stop', { id })
      return { ok: true, profileId: id, stopped: redactAny(res) }
    },

    async cloneProfile({ profileId, name, count }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.clone', { id: profileId, ...(name ? { name } : {}), ...(count ? { count } : {}) })
      return { ok: true, result: redactAny(res) }
    },

    async randomizeFingerprint({ profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.randomize_fp', { id: profileId })
      return { ok: true, result: redactProfile(res) }
    },

    async resetFingerprint({ profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.reset_fp', { id: profileId })
      return { ok: true, result: redactProfile(res) }
    },

    async listTrash() {
      if (!sidecar.getStatus().running) return { trash: [] }
      const res = await ipcClient.call('profiles.trash', {})
      return { trash: asArray(res, 'profiles').map(redactProfile) }
    },

    async trashProfile({ profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.delete', { id: profileId })
      return { ok: true, result: redactAny(res) }
    },

    async restoreTrash({ profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.restore', { id: profileId })
      return { ok: true, result: redactAny(res) }
    },

    async purgeTrash({ profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.purge', { id: profileId })
      return { ok: true, result: redactAny(res) }
    },

    async checkFingerprint({ profileId, detectUrl }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('profiles.launch', {
        id: profileId,
        ...(detectUrl ? { start_urls: [detectUrl] } : {}),
      })
      return { ok: true, result: redactAny(res) }
    },

    async listProxies() {
      if (!sidecar.getStatus().running) return { proxies: [] }
      const res = await ipcClient.call('proxies.list', {})
      return { proxies: asArray(res, 'proxies').map(redactProxy) }
    },

    async upsertProxy(body = {}) {
      await ensureSidecarRunning()
      const { proxies } = await driver.listProxies()
      const existing = body.id ? proxies.find((p) => p.id === body.id) || null : null
      const payload = normalizeProxyPayload(body, existing)
      const saved = await ipcClient.call('proxies.upsert', { proxy: payload })
      return { ok: true, proxy: redactProxy(saved?.proxy || saved) }
    },

    async importProxies(body = {}) {
      await ensureSidecarRunning()
      const lines = Array.isArray(body.lines) ? body.lines : String(body.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      const res = await ipcClient.call('proxies.import', { lines })
      return { ok: true, proxies: asArray(res, 'proxies').map(redactProxy) }
    },

    async deleteProxy({ proxyId }) {
      await ensureSidecarRunning()
      const { profiles } = await driver.listProfiles()
      const refs = profiles.filter((p) => p.proxy_id === proxyId || p.proxy?.id === proxyId)
      if (refs.length > 0) {
        throw new SocialError('conflict', `Proxy "${proxyId}" is still referenced by ${refs.length} profile(s)`)
      }
      const res = await ipcClient.call('proxies.delete', { id: proxyId })
      return { ok: true, result: redactAny(res) }
    },

    async checkProxy({ proxyId, action = 'check', geoipPath }) {
      await ensureSidecarRunning()
      if (geoipPath) {
        const clean = validateUserPath(geoipPath, { label: 'geoipPath' })
        await lstat(clean)
      }
      const method = action === 'rotate' ? 'proxies.rotate' : action === 'diagnose' ? 'proxies.diagnose' : 'proxies.check'
      const res = await ipcClient.call(method, { id: proxyId, ...(geoipPath ? { geoip_path: geoipPath } : {}) })
      return { ok: true, action, result: redactAny(res) }
    },

    async listBlocklists() {
      if (!sidecar.getStatus().running) return { blocklists: [] }
      const res = await ipcClient.call('blocklists.list', {})
      return { blocklists: asArray(res, 'blocklists') }
    },

    async getBlocklist({ name }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('blocklists.get', { name })
      return { ok: true, blocklist: res }
    },

    async saveBlocklist({ name, content }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('blocklists.save', { name, content })
      return { ok: true, blocklist: res }
    },

    async bindBlocklist({ profileId, blocklists }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('blocklists.bind', { id: profileId, blocklists: Array.isArray(blocklists) ? blocklists : [] })
      return { ok: true, result: res }
    },

    async deleteBlocklist({ name }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('blocklists.delete', { name })
      return { ok: true, result: res }
    },

    async listExtensions({ profileId } = {}) {
      if (!sidecar.getStatus().running) return { extensions: [], mirror: { active: false } }
      const [extRes, mirrorRes] = await Promise.all([
        ipcClient.call(profileId ? 'extensions.list' : 'extensions.list_all', profileId ? { profile_id: profileId } : {}),
        ipcClient.call('mirror.status', {}).catch((err) => { logger?.warn?.('omnimux-social: mirror.status failed', { error: err?.message }); return { active: false } }),
      ])
      return { extensions: asArray(extRes, 'extensions'), mirror: mirrorRes }
    },

    async installExtension({ source, kind, profileId, profileIds }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('extensions.install', { source, ...(kind ? { kind } : {}), ...(profileId ? { profile_id: profileId } : {}), ...(profileIds ? { profile_ids: profileIds } : {}) })
      return { ok: true, result: redactAny(res) }
    },

    async removeExtension({ extensionId, profileId }) {
      await ensureSidecarRunning()
      const res = await ipcClient.call('extensions.remove', { id: extensionId, ...(profileId ? { profile_id: profileId } : {}) })
      return { ok: true, result: redactAny(res) }
    },

    async getMirrorStatus() {
      if (!sidecar.getStatus().running) return { active: false }
      return ipcClient.call('mirror.status', {})
    },

    async startMirror({ sourceProfileId, targetProfileIds, typing = true }) {
      await ensureSidecarRunning()
      return ipcClient.call('mirror.start', {
        source_id: sourceProfileId,
        target_ids: Array.isArray(targetProfileIds) ? targetProfileIds : [],
        typing: Boolean(typing),
      })
    },

    async stopMirror() {
      await ensureSidecarRunning()
      return ipcClient.call('mirror.stop', {})
    },

    async probeMcp() {
      return mcpBridge.getStatus()
    },

    async reconnectMcp() {
      return mcpBridge.reconnect()
    },

    async listOpenPages({ profileId } = {}) {
      if (!sidecar.getStatus().running) return []
      const res = await ipcClient.call('pages.list', profileId ? { profile_id: profileId } : {}).catch((err) => {
        logger?.warn?.('omnimux-social: pages.list warning', { error: err?.message })
        return []
      })
      return asArray(res, 'pages')
    },

    async dispose() {
      mcpBridge.dispose()
      await sidecar.dispose()
    },
  }

  return assertBrowserEngineDriver(driver)
}
