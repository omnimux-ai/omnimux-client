import { join } from 'node:path'
import { readDevToolsActivePort as readDevToolsActivePortFile } from '../../lib/host-kit.js'
import { SocialError, isSidecarOfflineError, normalizeCoreLaunchError } from '../errors.js'
import { redactAny, redactProfile } from '../redact.js'
import { assertBrowserEngineDriver } from './driver.js'
import {
  asArray,
  cleanOptionalId,
  normalizeProfilePayload,
  normalizeProxyPayload,
  pickDefaultPersonaId,
} from './pibrowse-payloads.js'
import { createPiBrowseBootstrap } from './pibrowse-bootstrap.js'
import { createPiBrowseResources } from './pibrowse-resources.js'
import { createPiBrowsePages } from './pibrowse-pages.js'
import { createPiBrowseWarmup } from './pibrowse-warmup.js'
import { pickDiversePersona } from './persona-picker.js'
import { validateProfileOverrides } from './profile-overrides-guard.js'

export { normalizeProfilePayload, normalizeProxyPayload }

/**
 * PiBrowseDriver implementing `BrowserEngineDriver` over out-of-process
 * `fury-agent v0.5.5` NDJSON IPC + stdio MCP.
 */
export function createPiBrowseDriver(deps) {
  const { paths, configStore, ipcClient, installer, sidecar, mcpBridge, logger } = deps
  const liveEndpoints = new Map()
  const debugDir = paths?.cacheDir ? join(paths.cacheDir, 'debug') : null

  function recordLaunchEndpoint(profileId, launchRes, background) {
    if (!launchRes || typeof launchRes !== 'object') return null
    const wsEndpoint =
      typeof launchRes.ws_endpoint === 'string' && launchRes.ws_endpoint.trim()
        ? launchRes.ws_endpoint.trim()
        : typeof launchRes.wsEndpoint === 'string' && launchRes.wsEndpoint.trim()
          ? launchRes.wsEndpoint.trim()
          : null
    const info = {
      wsEndpoint,
      debugPort: launchRes.debug_port ?? launchRes.debugPort ?? null,
      pid: launchRes.pid ?? null,
      relayPort: launchRes.relay_port ?? launchRes.relayPort ?? null,
      probeUrl: launchRes.probe_url ?? null,
      background: Boolean(background),
    }
    liveEndpoints.set(profileId, info)
    return info
  }

  async function readProfileDevToolsActivePort(profileId) {
    if (!paths?.dataDir || !profileId) return null
    const portFile = join(paths.dataDir, 'profiles', profileId, 'DevToolsActivePort')
    const parsed = await readDevToolsActivePortFile(portFile, { requireWsPath: true })
    return parsed?.wsUrl ?? null
  }

  async function resolveWsEndpoint(profileId) {
    const cached = liveEndpoints.get(profileId)?.wsEndpoint
    if (cached) return cached
    const fromPortFile = await readProfileDevToolsActivePort(profileId)
    if (fromPortFile) {
      const prev = liveEndpoints.get(profileId) || {}
      liveEndpoints.set(profileId, { ...prev, wsEndpoint: fromPortFile })
      return fromPortFile
    }
    return null
  }

  async function ensureSidecarRunning({ syncMcp = true } = {}) {
    const before = sidecar.getStatus()
    const wasFreshSpawnCandidate = !before.running || before.adopted
    const status = typeof sidecar.ensureRunning === 'function'
      ? await sidecar.ensureRunning()
      : (before.running && !before.adopted ? before : await sidecar.start())
    if (syncMcp && wasFreshSpawnCandidate && status?.running && (!status.adopted || !before.running)) {
      void mcpBridge?.sync?.({ force: false }).catch((err) => {
        logger?.warn?.('omnimux-social: mcp sync after sidecar recovery warning', { error: err?.message })
      })
    }
    return status
  }

  function markOfflineIfError(err, expectedGeneration) {
    if (!isSidecarOfflineError(err)) return false
    sidecar.markOffline?.(err instanceof Error ? err.message : String(err), { expectedGeneration })
    return true
  }

  async function probeSidecarStatus(timeoutMs = 2500) {
    const statusGen = sidecar.getStatus().generation
    try {
      return await ipcClient.call('status', {}, { timeoutMs })
    } catch (err) {
      markOfflineIfError(err, statusGen)
      return null
    }
  }

  async function callIpc(method, params = {}, callOpts = {}) {
    const beforeStatus = await ensureSidecarRunning()
    const callGen = beforeStatus?.generation
    try {
      return await ipcClient.call(method, params, callOpts)
    } catch (err) {
      if (!isSidecarOfflineError(err)) throw err
      sidecar.markOffline?.(err.message, { expectedGeneration: callGen })
      const recovered = await ensureSidecarRunning()
      const retryGen = recovered?.generation
      try {
        return await ipcClient.call(method, params, callOpts)
      } catch (retryErr) {
        if (isSidecarOfflineError(retryErr)) {
          sidecar.markOffline?.(retryErr.message, { expectedGeneration: retryGen })
        }
        throw retryErr
      }
    }
  }

  async function findLocalProfile(profileId) {
    const res = await callIpc('profiles.list', {})
    return asArray(res, 'profiles').find((p) => p && p.id === profileId) || null
  }

  async function resolveFallbackPersonaId() {
    const [personas, profilesRes] = await Promise.all([
      callIpc('personas.list', {}),
      callIpc('profiles.list', {}).catch(() => []),
    ])
    const picked = pickDiversePersona({
      personas: asArray(personas, 'personas'),
      profiles: asArray(profilesRes, 'profiles'),
      platform: deps.platform,
    })
    return picked.personaId || pickDefaultPersonaId(personas, deps.platform)
  }

  const bootstrap = createPiBrowseBootstrap({
    deps,
    paths,
    configStore,
    ipcClient,
    installer,
    sidecar,
    mcpBridge,
    logger,
    ensureSidecarRunning,
    markOfflineIfError,
    probeSidecarStatus,
  })

  const resources = createPiBrowseResources({
    configStore,
    ipcClient,
    sidecar,
    logger,
    callIpc,
    markOfflineIfError,
    findLocalProfile,
    lookup: deps.lookup,
  })

  const warmup = createPiBrowseWarmup({
    ipcClient,
    sidecar,
    callIpc,
    markOfflineIfError,
    lookup: deps.lookup,
    logger,
  })

  async function launchProfile({ id, url, cdp = true, background = false, reuseIfRunning = true } = {}) {
    if (!id) throw new SocialError('invalid-input', 'profile id is required')
    const useCdp = cdp !== false
    const useBackground = Boolean(background)
    const attemptLaunch = async () => {
      const res = await callIpc(
        'profile.launch',
        {
          id,
          ...(url ? { url } : {}),
          cdp: useCdp,
          background: useBackground,
        },
        { timeoutMs: deps.launchTimeoutMs ?? 45_000 },
      )
      recordLaunchEndpoint(id, res, useBackground)
      return { ok: true, id, profileId: id, reused: false, launch: redactAny(res) }
    }
    try {
      return await attemptLaunch()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '')
      if (reuseIfRunning !== false && /already\s+(?:running|open)/i.test(msg)) {
        if (url) {
          await callIpc('page.navigate', { id, url: String(url) }, { timeoutMs: 30_000 }).catch((navErr) => {
            logger?.warn?.('omnimux-social: reuse launch navigate warning', { error: navErr?.message })
          })
        }
        const wsEndpoint = await resolveWsEndpoint(id)
        const existing = liveEndpoints.get(id) || (wsEndpoint ? { wsEndpoint } : { reused: true })
        return { ok: true, id, profileId: id, reused: true, launch: redactAny(existing) }
      }
      const mapped = normalizeCoreLaunchError(err)
      const isMissingAgent = Boolean(err && typeof err === 'object' && err.code === 'agent-not-installed')
      const isMissingCore = Boolean(mapped && typeof mapped === 'object' && mapped.code === 'core-not-installed')
      if ((isMissingAgent || isMissingCore) && deps.autoInstallOnDemand !== false) {
        const cfg = await configStore.load()
        const canRecoverAgent = isMissingAgent && !cfg.agentPath && bootstrap.getPlatformSupport().prebuiltSupported
        const canRecoverCore = isMissingCore && !cfg.corePath && bootstrap.getPlatformSupport().prebuiltSupported
        if ((canRecoverAgent || canRecoverCore) && typeof installer?.installAgent === 'function') {
          await bootstrap.ensureReady({ autoInstall: true, requireCore: true, force: true })
          try {
            return await attemptLaunch()
          } catch (retryErr) {
            const retryMapped = normalizeCoreLaunchError(retryErr)
            if (retryMapped instanceof SocialError) throw retryMapped
            throw new SocialError('runtime-unavailable', retryMapped)
          }
        }
      }
      if (mapped instanceof SocialError) throw mapped
      throw new SocialError('runtime-unavailable', mapped)
    }
  }

  const pages = createPiBrowsePages({
    deps,
    ipcClient,
    sidecar,
    logger,
    liveEndpoints,
    callIpc,
    markOfflineIfError,
    resolveWsEndpoint,
    launchProfile,
  })

  const driver = {
    ...bootstrap,

    async listProfiles(query = {}) {
      const current = sidecar.getStatus()
      if (!current.running) return { profiles: [], trash: [], groups: [] }
      try {
        const [profilesRes, trashRes, groupsRes] = await Promise.all([
          ipcClient.call('profiles.list', query),
          ipcClient.call('profiles.trash', {}).catch((err) => {
            markOfflineIfError(err, current.generation)
            logger?.warn?.('omnimux-social: trash list error', { error: err?.message })
            return []
          }),
          ipcClient.call('projects.list', {}).catch((err) => {
            markOfflineIfError(err, current.generation)
            logger?.warn?.('omnimux-social: projects list error', { error: err?.message })
            return []
          }),
        ])
        return {
          profiles: asArray(profilesRes, 'profiles').map(redactProfile),
          trash: asArray(trashRes, 'profiles').map(redactProfile),
          groups: redactAny(asArray(groupsRes, 'projects')),
        }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { profiles: [], trash: [], groups: [] }
        throw err
      }
    },

    async listPersonas() {
      const current = sidecar.getStatus()
      if (!current.running) return { personas: [] }
      try {
        const res = await ipcClient.call('personas.list', {})
        return { personas: redactAny(asArray(res, 'personas')) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { personas: [] }
        throw err
      }
    },

    async upsertProfile(body = {}) {
      if (!body || typeof body !== 'object') {
        throw new SocialError('invalid-input', 'Profile payload object is required')
      }
      const existing = typeof body.id === 'string' && body.id.trim()
        ? await findLocalProfile(body.id.trim())
        : null
      const hasPersona = Boolean(cleanOptionalId(body.persona_id) ?? cleanOptionalId(body.persona) ?? cleanOptionalId(existing?.persona_id))
      const fallbackPersonaId = hasPersona ? '' : await resolveFallbackPersonaId()
      const resolvedPersonaId =
        cleanOptionalId(body.persona_id) ??
        cleanOptionalId(body.persona) ??
        cleanOptionalId(existing?.persona_id) ??
        fallbackPersonaId
      let nextBody = body
      const effectiveOverrides = body.overrides !== undefined ? body.overrides : existing?.overrides
      const hasNonEmptyOverrides = Boolean(
        effectiveOverrides && typeof effectiveOverrides === 'object' && !Array.isArray(effectiveOverrides) && Object.keys(effectiveOverrides).length > 0,
      )
      if (hasNonEmptyOverrides) {
        const personasRes = await callIpc('personas.list', {})
        const personas = asArray(personasRes, 'personas')
        const basePersona = personas.find((p) => p && p.id === resolvedPersonaId) || (resolvedPersonaId ? { id: resolvedPersonaId } : null)
        const validated = validateProfileOverrides(effectiveOverrides, {
          basePersona,
          personas,
          hostPlatform: deps.platform,
        })
        nextBody = { ...body, overrides: validated.overrides }
      }
      const payload = normalizeProfilePayload(nextBody, existing, { fallbackPersonaId })
      const created = await callIpc('profiles.upsert', payload)
      const id = created?.id || payload.id
      return { ok: true, id, profile: redactProfile({ ...payload, ...created, id }) }
    },

    async batchCreateProfiles(body = {}) {
      const count = Math.min(50, Math.max(1, Number(body.count) || 1))
      const prefix = String(body.prefix || body.name || 'Social').trim() || 'Social'
      const templateInput = {
        ...(body.template && typeof body.template === 'object' ? body.template : {}),
        name: prefix,
        ...(body.persona_id || body.persona ? { persona_id: body.persona_id || body.persona } : {}),
        ...(body.project_id || body.groupId ? { project_id: body.project_id || body.groupId } : {}),
        ...(body.proxy_id || body.proxyId ? { proxy_id: body.proxy_id || body.proxyId } : {}),
        ...(body.start_urls || body.startUrl ? { start_urls: body.start_urls || [body.startUrl] } : {}),
      }
      const rawTplOverrides = templateInput.overrides
      if (rawTplOverrides && typeof rawTplOverrides === 'object' && !Array.isArray(rawTplOverrides) && Object.keys(rawTplOverrides).length > 0) {
        const personasRes = await callIpc('personas.list', {})
        const personas = asArray(personasRes, 'personas')
        const tplPersonaId = cleanOptionalId(templateInput.persona_id) ?? cleanOptionalId(templateInput.persona)
        const basePersona = tplPersonaId ? (personas.find((p) => p && p.id === tplPersonaId) || { id: tplPersonaId }) : null
        const validated = validateProfileOverrides(rawTplOverrides, {
          basePersona,
          personas,
          hostPlatform: deps.platform,
        })
        templateInput.overrides = validated.overrides
      }
      const template = normalizeProfilePayload(templateInput, null, { allowEmptyPersona: true, allowEmptyName: true })
      const res = await callIpc('profiles.createMany', {
        count,
        name_pattern: `${prefix}-{n}`,
        template,
      })
      return { ok: true, result: redactAny(res) }
    },

    launchProfile,

    async stopProfile({ id } = {}) {
      if (!id) throw new SocialError('invalid-input', 'profile id is required')
      liveEndpoints.delete(id)
      const current = sidecar.getStatus()
      if (!current.running) {
        return { ok: true, id, profileId: id, stopped: null }
      }
      try {
        const res = await ipcClient.call('profile.stop', { id })
        return { ok: true, id, profileId: id, stopped: redactAny(res) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) {
          return { ok: true, id, profileId: id, stopped: null }
        }
        throw err
      }
    },

    async cloneProfile({ profileId, name, count }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const res = await callIpc('profiles.clone', {
        id: profileId,
        ...(name ? { name } : {}),
        ...(count ? { count: Number(count) } : {}),
      })
      return { ok: true, profile: redactAny(res) }
    },

    async randomizeFingerprint({ profileId, persona, personaId }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const requestedPersona = cleanOptionalId(personaId) ?? cleanOptionalId(persona)
      if (requestedPersona) {
        const existing = await findLocalProfile(profileId)
        if (!existing) throw new SocialError('not-found', `Profile "${profileId}" not found`)
        if (existing.running) throw new SocialError('conflict', 'Stop the running profile before changing Persona or reseeding')
        let patch = { persona_id: requestedPersona }
        if (existing.overrides && typeof existing.overrides === 'object' && !Array.isArray(existing.overrides) && Object.keys(existing.overrides).length > 0) {
          const personasRes = await callIpc('personas.list', {})
          const personas = asArray(personasRes, 'personas')
          const basePersona = personas.find((p) => p && p.id === requestedPersona) || { id: requestedPersona }
          const validated = validateProfileOverrides(existing.overrides, {
            basePersona,
            personas,
            hostPlatform: deps.platform,
          })
          patch = { ...patch, overrides: validated.overrides }
        }
        await callIpc('profiles.upsert', normalizeProfilePayload(patch, existing))
      }
      const res = await callIpc('profiles.reseed', { id: profileId })
      return { ok: true, profile: redactAny(res) }
    },

    async resetFingerprint({ profileId }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const res = await callIpc('profiles.reseed', { id: profileId })
      return { ok: true, profile: redactAny(res) }
    },

    async listTrash() {
      const current = sidecar.getStatus()
      if (!current.running) return { trash: [] }
      try {
        const res = await ipcClient.call('profiles.trash', {})
        return { trash: asArray(res, 'profiles').map(redactProfile) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { trash: [] }
        throw err
      }
    },

    async trashProfile({ profileId }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const res = await callIpc('profiles.delete', { id: profileId })
      return { ok: true, trashed: profileId, result: redactAny(res) }
    },

    async restoreTrash({ profileId }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const res = await callIpc('profiles.restore', { id: profileId })
      return { ok: true, restored: profileId, profile: redactProfile(res) }
    },

    async purgeTrash({ profileId }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const res = await callIpc('profiles.purge', { id: profileId })
      return { ok: true, purged: profileId, result: redactAny(res) }
    },

    async checkFingerprint({ profileId, detectUrl }) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const launched = await launchProfile({
        id: profileId,
        cdp: true,
        background: false,
        reuseIfRunning: true,
      })
      const res = launched.launch
      const targetUrl = detectUrl || res?.probe_url || res?.probeUrl || 'https://browserleaks.com/'
      if (targetUrl) {
        await callIpc('page.navigate', { id: profileId, url: targetUrl }).catch((err) => {
          logger?.warn?.('omnimux-social: detect_suite page.navigate warning', { error: err?.message })
        })
      }
      return { ok: true, profileId, detectUrl: targetUrl, launch: res }
    },

    async previewProfile(body = {}) {
      if (!body || typeof body !== 'object') {
        throw new SocialError('invalid-input', 'Preview payload object is required')
      }
      const profileId = cleanOptionalId(body.profileId ?? body.id)
      const existing = profileId ? await findLocalProfile(profileId) : null
      const rawOverrides = body.overrides !== undefined ? body.overrides : (existing?.overrides ?? {})
      const hasNonEmptyOverrides = Boolean(
        rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides) && Object.keys(rawOverrides).length > 0,
      )
      const personasRes = hasNonEmptyOverrides ? await callIpc('personas.list', {}) : await callIpc('personas.list', {}).catch(() => [])
      const personas = asArray(personasRes, 'personas')
      const resolvedPersonaId =
        cleanOptionalId(body.persona_id ?? body.personaId ?? body.persona) ??
        cleanOptionalId(existing?.persona_id) ??
        pickDefaultPersonaId(personas, deps.platform)
      if (!resolvedPersonaId) {
        throw new SocialError('invalid-input', 'A valid Persona ID is required for profile preview')
      }
      const basePersona = personas.find((p) => p && p.id === resolvedPersonaId) || { id: resolvedPersonaId }
      const { overrides, warnings } = validateProfileOverrides(rawOverrides, {
        basePersona,
        personas,
        hostPlatform: deps.platform,
      })
      const fpSeedRaw = body.fp_seed ?? body.fpSeed ?? existing?.fp_seed ?? 1
      const fpSeed = Number.isFinite(Number(fpSeedRaw)) ? Math.max(1, Math.trunc(Number(fpSeedRaw))) : 1
      const isNew = typeof body.is_new === 'boolean'
        ? body.is_new
        : typeof body.isNew === 'boolean'
          ? body.isNew
          : !existing
      const languages = Array.isArray(body.languages)
        ? body.languages.map(String).filter(Boolean)
        : Array.isArray(existing?.languages)
          ? existing.languages.map(String).filter(Boolean)
          : ['en-US', 'en']
      const timezone = typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim()
        : typeof existing?.timezone === 'string' && existing.timezone.trim()
          ? existing.timezone.trim()
          : 'UTC'
      const preview = await callIpc('profile.preview', {
        persona_id: resolvedPersonaId,
        overrides,
        is_new: isNew,
        fp_seed: fpSeed,
        languages,
        timezone,
      })
      return {
        ok: true,
        personaId: resolvedPersonaId,
        overrides,
        warnings,
        preview: redactAny(preview),
      }
    },

    ...resources,
    ...warmup,
    debugDir,
    ...pages,

    async dispose() {
      liveEndpoints.clear()
      mcpBridge.dispose()
      await sidecar.dispose()
    },
  }

  return assertBrowserEngineDriver(driver)
}
