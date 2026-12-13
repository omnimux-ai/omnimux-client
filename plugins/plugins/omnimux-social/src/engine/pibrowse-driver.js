import { join } from 'node:path'
import { readDevToolsActivePort as readDevToolsActivePortFile } from '../../lib/host-kit.js'
import { PINNED_UPSTREAM, UPSTREAM_MCP_TOOL_NAMES } from '../constants.js'
import { SocialError, isSidecarOfflineError, normalizeCoreLaunchError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { redactAny, redactProfile, redactProxy } from '../redact.js'
import { createCdpPageSession } from './cdp-session.js'
import { assertBrowserEngineDriver } from './driver.js'
import {
  getPlatformInfo,
  probeCoreInstallation,
  probeWidevineCdm,
  resolveAgentBinary,
  resolveCoreExecutable,
  validateAgentBinaryFile,
  validateCoreExecutableFile,
} from './platform.js'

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

function resolveDefaultHostTimezone() {
  if (typeof Intl?.DateTimeFormat === 'function') {
    const tz = Intl.DateTimeFormat().resolvedOptions()?.timeZone
    if (typeof tz === 'string' && tz.trim()) return tz.trim()
  }
  return 'UTC'
}

function resolveDefaultHostLanguages() {
  if (typeof Intl?.DateTimeFormat === 'function') {
    const locale = Intl.DateTimeFormat().resolvedOptions()?.locale
    if (typeof locale === 'string' && locale.trim()) {
      const normalized = locale.trim().replace('_', '-')
      const lang = normalized.split('-')[0]
      return lang && lang.toLowerCase() !== normalized.toLowerCase()
        ? [normalized, lang]
        : [normalized]
    }
  }
  return ['en-US', 'en']
}

export function normalizeProfilePayload(body = {}, existing = null, opts = {}) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const name = typeof body.name === 'string' ? body.name.trim() : String(existing?.name || '').trim()
  if (!opts.allowEmptyName && !name) {
    throw new SocialError('invalid-input', 'Profile name is required')
  }

  let projectId = existing?.project_id ?? null
  for (const key of ['project_id', 'projectId', 'group_id', 'groupId']) {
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

  const defaultTimezone = !existing && !proxyId ? resolveDefaultHostTimezone() : null
  const defaultLanguages = !existing && !proxyId ? resolveDefaultHostLanguages() : null

  const explicitPersona = cleanOptionalId(body.persona_id) ?? cleanOptionalId(body.persona)
  const personaId =
    explicitPersona ?? cleanOptionalId(existing?.persona_id) ?? cleanOptionalId(opts.fallbackPersonaId) ?? ''
  if (!opts.allowEmptyPersona && !personaId) {
    throw new SocialError('invalid-input', 'A valid Persona ID is required (call personas.list first)')
  }

  let startUrls = Array.isArray(existing?.start_urls) ? existing.start_urls.map(String).filter(Boolean) : []
  if (Array.isArray(body.start_urls)) {
    startUrls = body.start_urls.map((u) => String(u).trim()).filter(Boolean)
  } else if (typeof body.start_url === 'string' || typeof body.startUrl === 'string') {
    const raw = String(body.start_url ?? body.startUrl ?? '').trim()
    startUrls = raw ? [raw] : []
  }

  const allowNoProxy =
    typeof body.allow_no_proxy === 'boolean'
      ? body.allow_no_proxy
      : typeof body.allowNoProxy === 'boolean'
        ? body.allowNoProxy
        : existing
          ? Boolean(existing.allow_no_proxy)
          : !proxyId

  const fpSeed =
    typeof body.fp_seed === 'number' && Number.isFinite(body.fp_seed)
      ? Math.trunc(body.fp_seed)
      : typeof existing?.fp_seed === 'number' && Number.isFinite(existing.fp_seed)
        ? Math.trunc(existing.fp_seed)
        : 0

  return {
    id,
    project_id: projectId,
    name,
    notes: typeof body.notes === 'string' ? body.notes : String(existing?.notes ?? ''),
    tags: Array.isArray(body.tags)
      ? body.tags.map(String)
      : Array.isArray(existing?.tags)
        ? existing.tags.map(String)
        : [],
    status: typeof body.status === 'string' ? body.status : String(existing?.status ?? ''),
    blocklists: Array.isArray(body.blocklists)
      ? body.blocklists.map(String)
      : Array.isArray(existing?.blocklists)
        ? existing.blocklists.map(String)
        : [],
    inline_lists: Array.isArray(body.inline_lists)
      ? body.inline_lists
      : Array.isArray(existing?.inline_lists)
        ? existing.inline_lists
        : [],
    persona_id: personaId,
    fp_seed: fpSeed,
    allow_no_proxy: allowNoProxy,
    proxy: null,
    proxy_id: proxyId,
    timezone:
      body.timezone !== undefined
        ? (body.timezone ? String(body.timezone) : null)
        : (existing ? (existing.timezone ?? null) : defaultTimezone),
    languages:
      body.languages !== undefined
        ? Array.isArray(body.languages)
          ? body.languages.map(String)
          : null
        : (existing ? (existing.languages ?? null) : defaultLanguages),
    overrides:
      body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)
        ? body.overrides
        : existing?.overrides && typeof existing.overrides === 'object' && !Array.isArray(existing.overrides)
          ? existing.overrides
          : {},
    start_urls: startUrls,
    last_opened_at: existing?.last_opened_at ?? null,
  }
}

export function normalizeProxyPayload(body = {}, existing = null) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const host = String(body.host ?? existing?.host ?? '').trim()
  const rawPort = body.port ?? existing?.port
  const port = typeof rawPort === 'number' ? rawPort : Number.parseInt(String(rawPort || ''), 10)
  if (!host) throw new SocialError('invalid-input', 'Proxy host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SocialError('invalid-input', 'Proxy port must be an integer between 1 and 65535')
  }
  const kind = String(body.kind || body.scheme || body.protocol || existing?.kind || 'http')
    .trim()
    .toLowerCase()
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
    rotate_url:
      body.rotate_url !== undefined || body.rotateUrl !== undefined
        ? (body.rotate_url || body.rotateUrl ? String(body.rotate_url || body.rotateUrl) : null)
        : (existing?.rotate_url ?? null),
    checker_url:
      body.checker_url !== undefined || body.checkerUrl !== undefined
        ? (body.checker_url || body.checkerUrl ? String(body.checker_url || body.checkerUrl) : null)
        : (existing?.checker_url ?? null),
  }
}

/**
 * PiBrowseDriver implementing `BrowserEngineDriver` over out-of-process
 * `fury-agent v0.5.5` NDJSON IPC + stdio MCP.
 */
export function createPiBrowseDriver(deps) {
  const { paths, configStore, ipcClient, installer, sidecar, mcpBridge, logger } = deps
  const liveEndpoints = new Map()
  const debugDir = paths?.cacheDir ? join(paths.cacheDir, 'debug') : null
  let bootstrapState = { status: 'idle', step: null, error: null, updatedAt: null }
  let ensureReadyInFlight = null
  let ensureReadyInFlightAutoInstall = false
  let ensureReadyInFlightForce = false

  function resolveAgent(config) {
    return resolveAgentBinary({
      paths,
      config,
      platform: deps.platform,
      standaloneCandidates: deps.standaloneCandidates,
      legacyAgentCandidates: deps.legacyAgentCandidates,
      uid: deps.uid,
    })
  }

  function probeCore(config) {
    return probeCoreInstallation({
      dataDir: paths.dataDir,
      dshHome: paths.dshHome,
      corePath: config.corePath,
      platform: deps.platform,
      home: deps.home ?? paths.home,
      legacyCoreRoots: deps.legacyCoreRoots,
      standaloneCoreRoots: deps.standaloneCoreRoots,
    })
  }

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
    const personas = await callIpc('personas.list', {})
    return pickDefaultPersonaId(personas, deps.platform)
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
        resolveAgent(config),
        probeCore(config),
      ])
      const platform = driver.getPlatformSupport()
      let sidecarStatus = sidecar.getStatus()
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
        const observedGen = sidecarStatus.generation
        let statusRes = null
        let statusOfflineErr = null
        try {
          statusRes = await ipcClient.call('status', {}, { timeoutMs: 2500 })
        } catch (err) {
          if (isSidecarOfflineError(err)) {
            statusOfflineErr = err
            sidecar.markOffline?.(err.message, { expectedGeneration: observedGen })
            const refreshed = sidecar.getStatus()
            sidecarStatus = refreshed.running && refreshed.generation === observedGen
              ? { ...refreshed, running: false, state: 'stopped', adopted: false, lastError: err.message }
              : refreshed
          } else {
            logger?.warn?.('omnimux-social: ipc status failed', { error: err?.message })
          }
        }

        if (!statusOfflineErr && sidecarStatus.running) {
          const queries = [
            ['profiles.list', []],
            ['profiles.trash', []],
            ['proxies.list', []],
            ['blocklists.list', []],
            ['extensions.list_all', []],
            ['mirror.status', { active: false }],
          ]
          const [profilesRes, trashRes, proxiesRes, blRes, extRes, mirrorRes] = await Promise.all(
            queries.map(([method, fallback]) =>
              ipcClient.call(method, {}, { timeoutMs: 2500 }).catch((err) => {
                markOfflineIfError(err, observedGen)
                logger?.warn?.(`omnimux-social: ipc ${method} failed`, { error: err?.message })
                return fallback
              }),
            ),
          )
          if (!sidecar.getStatus().running) {
            sidecarStatus = sidecar.getStatus()
          }

          if (statusRes && typeof statusRes === 'object') {
            const runtimeCoreRaw = typeof statusRes.core === 'string' && statusRes.core.trim() ? statusRes.core.trim() : null
            const runtimeCoreExe = runtimeCoreRaw ? await resolveCoreExecutable(runtimeCoreRaw, deps.platform) : null
            const coreProblem =
              invalidConfiguredCoreProblem ||
              (typeof statusRes.core_problem === 'string' ? statusRes.core_problem.trim() || null : null)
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
          residentSessions: config.residentSessions !== false,
          sessionIdleSeconds: config.sessionIdleSeconds ?? 1800,
          maxLiveProfiles: config.maxLiveProfiles ?? 4,
          backgroundWindowStrategy: config.backgroundWindowStrategy || 'auto',
          collectionTransportModes: config.collectionTransportModes && typeof config.collectionTransportModes === 'object'
            ? { ...config.collectionTransportModes }
            : {},
        },
        agent,
        core: effectiveCore,
        widevine,
        sidecar: sidecarStatus,
        mcp: mcpStatus,
        installer: installStatus,
        bootstrap: { ...bootstrapState },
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
      bootstrapState = { status: 'ready', step: null, error: null, updatedAt: Date.now() }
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
      bootstrapState = { status: 'ready', step: null, error: null, updatedAt: Date.now() }
      await mcpBridge.reconnect().catch((err) => {
        logger?.warn?.('omnimux-social: mcp reconnect after restart warning', { error: err?.message })
      })
      return { ok: true, sidecar: status }
    },

    async ensureReady({ autoInstall = false, requireCore = true, force = false } = {}) {
      while (ensureReadyInFlight) {
        const shouldUpgrade =
          (autoInstall && !ensureReadyInFlightAutoInstall) ||
          (force && !ensureReadyInFlightForce)
        if (shouldUpgrade) {
          const firstRes = await ensureReadyInFlight.catch(() => null)
          if (firstRes?.ready && (!requireCore || firstRes.coreReady)) return firstRes
        } else {
          return ensureReadyInFlight
        }
      }

      const execute = async () => {
        const currentSidecar = sidecar.getStatus()
        if (currentSidecar.userStopped && !force && !autoInstall) {
          return {
            ok: true,
            ready: false,
            skipped: true,
            reason: 'user-stopped',
            sidecar: currentSidecar,
            bootstrap: { ...bootstrapState },
          }
        }

        const config = await configStore.load()
        let [agent, core] = await Promise.all([resolveAgent(config), probeCore(config)])

        if (!agent.installed || !agent.path) {
          if (!autoInstall) {
            const missing = ['agent', ...(requireCore && !core.installed ? ['core'] : [])]
            bootstrapState = { status: 'needs_install', step: 'agent', error: null, updatedAt: Date.now() }
            return {
              ok: true,
              ready: false,
              needsInstall: true,
              sidecarReady: false,
              coreReady: Boolean(core.installed),
              missing,
              agent,
              core,
              sidecar: sidecar.getStatus(),
              bootstrap: { ...bootstrapState },
            }
          }
          if (config.agentPath) {
            throw new SocialError('agent-not-installed', agent.problem || 'Configured fury-agent binary is invalid')
          }
          if (!driver.getPlatformSupport().prebuiltSupported) {
            throw new SocialError('unsupported-platform', driver.getPlatformSupport().unsupportedGuidance)
          }
          if (typeof installer?.installAgent !== 'function') {
            throw new SocialError('agent-not-installed', 'Installer unavailable for fury-agent')
          }
          bootstrapState = { status: 'installing_agent', step: 'agent', error: null, updatedAt: Date.now() }
          const installAgentRes = await installer.installAgent()
          if (installAgentRes?.probe && installAgentRes.probe.ok === false) {
            const blocked = Boolean(installAgentRes.probe.gatekeeperBlocked)
            bootstrapState = {
              status: blocked ? 'needs_authorization' : 'error',
              step: 'agent',
              error: installAgentRes.probe.message,
              updatedAt: Date.now(),
            }
            throw new SocialError(
              blocked ? 'gatekeeper-blocked' : 'install-failed',
              installAgentRes.probe.message || 'fury-agent validation failed after install',
            )
          }
          agent = await resolveAgent(config)
          if (!agent.installed || !agent.path) {
            throw new SocialError('agent-not-installed', 'fury-agent still missing after install')
          }
        }

        bootstrapState = { status: 'starting', step: 'sidecar', error: null, updatedAt: Date.now() }
        const startedStatus = await ensureSidecarRunning({ syncMcp: false })
        await mcpBridge.sync({ force: false }).catch((err) => {
          logger?.warn?.('omnimux-social: mcp sync during ensureReady warning', { error: err?.message })
        })

        core = await probeCore(config)
        let statusRes = await probeSidecarStatus(2500)
        if (!statusRes && !sidecar.getStatus().running) {
          await ensureSidecarRunning({ syncMcp: false })
          statusRes = await probeSidecarStatus(2500)
        }
        if (!core.installed && !config.corePath && typeof statusRes?.core === 'string' && statusRes.core.trim()) {
          const runtimeCoreExe = await resolveCoreExecutable(statusRes.core.trim(), deps.platform)
          if (runtimeCoreExe) {
            core = { installed: true, source: 'sidecar', path: runtimeCoreExe }
          }
        }

        if (requireCore && !core.installed) {
          if (!autoInstall) {
            bootstrapState = { status: 'needs_install', step: 'core', error: null, updatedAt: Date.now() }
            return {
              ok: true,
              ready: false,
              needsInstall: true,
              needsCoreInstall: true,
              sidecarReady: Boolean(startedStatus.running),
              coreReady: false,
              missing: ['core'],
              agent,
              core,
              sidecar: startedStatus,
              bootstrap: { ...bootstrapState },
            }
          }
          if (config.corePath) {
            throw new SocialError('core-not-installed', `Configured Chromium Core path is invalid: ${config.corePath}`)
          }
          if (!driver.getPlatformSupport().prebuiltSupported) {
            throw new SocialError('unsupported-platform', driver.getPlatformSupport().unsupportedGuidance)
          }
          if (typeof installer?.installCore !== 'function') {
            throw new SocialError('core-not-installed', 'Installer unavailable for Chromium Core')
          }
          bootstrapState = { status: 'installing_core', step: 'core', error: null, updatedAt: Date.now() }
          await installer.installCore({ agentBinaryPath: agent.path })
          core = await probeCore(config)
          statusRes = await probeSidecarStatus(2500)
          if (!statusRes?.core && sidecar.getStatus().running) {
            await sidecar.restart()
            await mcpBridge.reconnect().catch((err) => {
              logger?.warn?.('omnimux-social: mcp reconnect after installCore warning', { error: err?.message })
            })
            statusRes = await probeSidecarStatus(2500)
          }
        }

        const finalSidecar = sidecar.getStatus()
        const finalCore = await probeCore(config)
        const finalCoreReady = Boolean(finalCore.installed || (typeof statusRes?.core === 'string' && statusRes.core.trim()))
        if (autoInstall && requireCore && !finalCoreReady) {
          throw new SocialError('core-not-installed', 'Chromium Core still missing after installation')
        }
        const fullyReady = Boolean(finalSidecar.running && (!requireCore || finalCoreReady))
        bootstrapState = {
          status: fullyReady ? 'ready' : 'needs_install',
          step: fullyReady ? null : 'core',
          error: null,
          updatedAt: Date.now(),
        }
        return {
          ok: true,
          ready: fullyReady,
          sidecarReady: Boolean(finalSidecar.running),
          coreReady: finalCoreReady,
          agent,
          core: finalCore,
          sidecar: finalSidecar,
          bootstrap: { ...bootstrapState },
        }
      }

      ensureReadyInFlightAutoInstall = Boolean(autoInstall)
      ensureReadyInFlightForce = Boolean(force)
      const promise = execute()
        .catch((err) => {
          const isGatekeeper = err instanceof SocialError && err.code === 'gatekeeper-blocked'
          const isCancelled = err instanceof SocialError && err.code === 'download-cancelled'
          bootstrapState = {
            status: isGatekeeper ? 'needs_authorization' : isCancelled ? 'idle' : 'error',
            step: bootstrapState.step,
            error: isCancelled ? null : err instanceof Error ? err.message : String(err),
            updatedAt: Date.now(),
          }
          throw err
        })
        .finally(() => {
          if (ensureReadyInFlight === promise) {
            ensureReadyInFlight = null
            ensureReadyInFlightAutoInstall = false
            ensureReadyInFlightForce = false
          }
        })
      ensureReadyInFlight = promise
      return promise
    },

    async installRuntime(opts = {}) {
      const res = opts.reuseStandalone
        ? await installer.reuseStandalone({ standaloneCandidates: deps.standaloneCandidates })
        : await installer.installAgent(opts)
      if (opts.autoStart !== false && res?.ok !== false && (!res?.probe || res.probe.ok !== false)) {
        try {
          const started = await driver.startSidecar()
          return { ...res, sidecar: started.sidecar }
        } catch (startErr) {
          logger?.warn?.('omnimux-social: auto-start after installRuntime warning', {
            error: startErr instanceof Error ? startErr.message : String(startErr),
          })
          return {
            ...res,
            sidecar: sidecar.getStatus(),
            startError: startErr instanceof Error ? startErr.message : String(startErr),
          }
        }
      }
      return res
    },

    cancelInstall(target = 'all') {
      return installer.cancelInstall(target)
    },

    async downloadCore() {
      const config = await configStore.load()
      const agent = await resolveAgent(config)
      if (!agent.installed || !agent.path) {
        throw new SocialError('agent-not-installed', 'Install or configure fury-agent before installing Chromium Core')
      }
      const res = await installer.installCore({ agentBinaryPath: agent.path })
      if (sidecar.getStatus().running) {
        const postStatus = await probeSidecarStatus(2500)
        if (!postStatus?.core && sidecar.getStatus().running) {
          await sidecar.restart()
          await mcpBridge.reconnect().catch((err) => {
            logger?.warn?.('omnimux-social: mcp reconnect after downloadCore warning', { error: err?.message })
          })
        }
        bootstrapState = sidecar.getStatus().running
          ? { status: 'ready', step: null, error: null, updatedAt: Date.now() }
          : { status: 'idle', step: null, error: null, updatedAt: Date.now() }
      } else if (bootstrapState.status === 'error' || bootstrapState.status === 'needs_authorization') {
        bootstrapState = { status: 'idle', step: null, error: null, updatedAt: Date.now() }
      }
      return res
    },

    async clearCache() {
      return installer.clearCache()
    },

    async configurePaths({
      agentPath,
      corePath,
      autoStartSidecar,
      residentSessions,
      sessionIdleSeconds,
      maxLiveProfiles,
      backgroundWindowStrategy,
      collectionTransportModes,
      publishUploadTimeoutSeconds,
    } = {}) {
      const patch = {}
      if (agentPath !== undefined) {
        if (!agentPath) {
          patch.agentPath = null
        } else {
          const checked = await validateAgentBinaryFile(agentPath, deps.platform)
          if (!checked.ok) throw new SocialError('invalid-input', checked.reason || checked.error)
          patch.agentPath = checked.path
        }
      }
      if (corePath !== undefined) {
        if (!corePath) {
          patch.corePath = null
        } else {
          const resolvedCore = await resolveCoreExecutable(corePath, deps.platform)
          if (resolvedCore) {
            patch.corePath = resolvedCore
          } else {
            const checked = await validateCoreExecutableFile(corePath, deps.platform)
            if (!checked.ok) throw new SocialError('invalid-input', checked.reason || checked.error)
            patch.corePath = checked.path
          }
        }
      }
      if (typeof autoStartSidecar === 'boolean') {
        patch.autoStartSidecar = autoStartSidecar
      }
      if (residentSessions !== undefined) {
        patch.residentSessions = Boolean(residentSessions)
      }
      if (sessionIdleSeconds !== undefined) {
        patch.sessionIdleSeconds = sessionIdleSeconds
      }
      if (maxLiveProfiles !== undefined) {
        patch.maxLiveProfiles = maxLiveProfiles
      }
      if (backgroundWindowStrategy !== undefined) {
        patch.backgroundWindowStrategy = backgroundWindowStrategy
      }
      if (collectionTransportModes !== undefined && collectionTransportModes && typeof collectionTransportModes === 'object') {
        patch.collectionTransportModes = collectionTransportModes
      }
      if (publishUploadTimeoutSeconds !== undefined) {
        const parsedTimeout = Number(publishUploadTimeoutSeconds)
        if (!Number.isFinite(parsedTimeout)) {
          throw new SocialError('invalid-input', 'publishUploadTimeoutSeconds must be a finite number (120..1800)')
        }
        patch.publishUploadTimeoutSeconds = Math.max(120, Math.min(1800, Math.round(parsedTimeout)))
      }
      const next = await configStore.update(patch)
      if (
        (agentPath !== undefined || corePath !== undefined) &&
        (bootstrapState.status === 'error' || bootstrapState.status === 'needs_authorization')
      ) {
        bootstrapState = { status: 'idle', step: null, error: null, updatedAt: Date.now() }
      }
      await mcpBridge.sync({ force: false }).catch((err) => {
        logger?.warn?.('omnimux-social: mcp sync after path change warning', { error: err?.message })
      })
      return next
    },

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
      const payload = normalizeProfilePayload(body, existing, { fallbackPersonaId })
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
      const template = normalizeProfilePayload(templateInput, null, { allowEmptyPersona: true, allowEmptyName: true })
      const res = await callIpc('profiles.createMany', {
        count,
        name_pattern: `${prefix}-{n}`,
        template,
      })
      return { ok: true, result: redactAny(res) }
    },

    async launchProfile({ id, url, cdp = true, background = false, reuseIfRunning = true } = {}) {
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
          const canRecoverAgent = isMissingAgent && !cfg.agentPath && driver.getPlatformSupport().prebuiltSupported
          const canRecoverCore = isMissingCore && !cfg.corePath && driver.getPlatformSupport().prebuiltSupported
          if ((canRecoverAgent || canRecoverCore) && typeof installer?.installAgent === 'function') {
            await driver.ensureReady({ autoInstall: true, requireCore: true, force: true })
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
    },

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

    /**
     * Bring a running background fingerprint browser window to the foreground for manual auth/verification.
     */
    async focusProfile({ id, urlHint = '' } = {}) {
      if (!id) throw new SocialError('invalid-input', 'profile id is required')
      if (!sidecar.getStatus().running) {
        return { ok: false, id, profileId: id, focused: false, reason: 'sidecar-offline' }
      }
      const existing = liveEndpoints.get(id)
      if (existing) {
        liveEndpoints.set(id, { ...existing, background: false })
      }
      if (typeof deps.cdpSessionFactory === 'function') {
        const session = await deps.cdpSessionFactory({
          profileId: id,
          background: false,
          urlHint,
          targetId: existing?.activeTargetId || '',
        }).catch(() => null)
        if (!session) return { ok: false, id, profileId: id, focused: false }
        try {
          const focused = Boolean(await session.bringToFront?.())
          return { ok: focused, id, profileId: id, focused }
        } finally {
          await session.dispose?.().catch(() => {})
        }
      }
      const wsEndpoint = await resolveWsEndpoint(id)
      if (!wsEndpoint) {
        return { ok: false, id, profileId: id, focused: false }
      }
      let session = null
      try {
        session = await createCdpPageSession({
          wsEndpoint,
          background: false,
          urlHint,
          targetId: existing?.activeTargetId || '',
          WebSocketImpl: deps.WebSocketImpl,
          logger,
        })
        const focused = Boolean(await session.bringToFront())
        return { ok: focused, id, profileId: id, focused }
      } catch (err) {
        logger?.warn?.('omnimux-social: focusProfile warning', {
          profileId: id,
          error: err instanceof Error ? err.message : String(err),
        })
        return { ok: false, id, profileId: id, focused: false }
      } finally {
        await session?.dispose?.().catch(() => {})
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
        await callIpc('profiles.upsert', normalizeProfilePayload({ persona_id: requestedPersona }, existing))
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
      const launched = await driver.launchProfile({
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

    async listProxies() {
      const current = sidecar.getStatus()
      if (!current.running) return { proxies: [] }
      try {
        const res = await ipcClient.call('proxies.list', {})
        return { proxies: asArray(res, 'proxies').map(redactProxy) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { proxies: [] }
        throw err
      }
    },

    async upsertProxy(body = {}) {
      let existing = null
      if (typeof body.id === 'string' && body.id.trim()) {
        const list = await callIpc('proxies.list', {})
        existing = asArray(list, 'proxies').find((p) => p && p.id === body.id.trim()) || null
      }
      const payload = normalizeProxyPayload(body, existing)
      const res = await callIpc('proxies.upsert', payload)
      const id = res?.id || payload.id
      return { ok: true, id, proxy: redactProxy({ ...payload, ...res, id }) }
    },

    async importProxies(body = {}) {
      const text = typeof body.text === 'string'
        ? body.text.trim()
        : Array.isArray(body.lines)
          ? body.lines.map((l) => String(l).trim()).filter(Boolean).join('\n')
          : ''
      if (!text) throw new SocialError('invalid-input', 'At least one proxy line is required')
      const res = await callIpc('proxies.importMany', {
        text,
        ...(body.namePrefix ? { name_prefix: String(body.namePrefix) } : {}),
      })
      return { ok: true, result: redactAny(res) }
    },

    async deleteProxy({ proxyId }) {
      if (!proxyId) throw new SocialError('invalid-input', 'proxyId is required')
      const profilesRes = await callIpc('profiles.list', {}).catch((err) => {
        logger?.warn?.('omnimux-social: failed checking profile references before deleteProxy', { error: err?.message })
        return []
      })
      const refs = asArray(profilesRes, 'profiles').filter(
        (p) => p?.proxy_id === proxyId || p?.proxy?.id === proxyId,
      )
      if (refs.length > 0) {
        throw new SocialError(
          'proxy-in-use',
          `Proxy "${proxyId}" is still referenced by ${refs.length} profile(s): ${refs.map((p) => p.name || p.id).join(', ')}`,
          { referencingProfileIds: refs.map((p) => p.id) },
        )
      }
      const res = await callIpc('proxies.delete', { id: proxyId })
      return { ok: true, deleted: proxyId, result: redactAny(res) }
    },

    async checkProxy({ proxyId, action = 'check', geoipPath }) {
      if (!proxyId) throw new SocialError('invalid-input', 'proxyId is required')
      let effectiveGeoip = (await configStore.load()).geoipPath
      if (geoipPath) {
        effectiveGeoip = validateUserPath(geoipPath, { label: 'geoipPath' })
        await configStore.update({ geoipPath: effectiveGeoip })
      }
      const checkerUrl = effectiveGeoip ? `https://ipinfo.io/json|${effectiveGeoip}` : undefined

      if (action === 'check') {
        const list = await callIpc('proxies.list', {})
        const found = asArray(list, 'proxies').find((p) => p && p.id === proxyId)
        if (!found) throw new SocialError('not-found', `Proxy "${proxyId}" not found`)
        const proxyUrl =
          found.url ||
          `${found.kind || found.scheme || found.protocol || 'http'}://${found.username ? `${encodeURIComponent(found.username)}:${encodeURIComponent(found.password || '')}@` : ''}${found.host}:${found.port}`
        const effChecker = checkerUrl || found.checker_url || undefined
        const res = await callIpc(
          'proxies.check',
          { id: proxyId, url: proxyUrl, ...(effChecker ? { checker_url: effChecker } : {}) },
          { timeoutMs: 20_000 },
        )
        return { ok: true, action, proxyId, result: redactAny(res) }
      }
      if (action === 'diagnose') {
        const res = await callIpc(
          'proxies.diagnose',
          { id: proxyId, ...(checkerUrl ? { checker_url: checkerUrl } : {}) },
          { timeoutMs: 25_000 },
        )
        return { ok: true, action, proxyId, result: redactAny(res) }
      }
      if (action === 'rotate') {
        const res = await callIpc('proxies.rotate', { id: proxyId }, { timeoutMs: 20_000 })
        return { ok: true, action, proxyId, result: redactAny(res) }
      }
      throw new SocialError('invalid-input', `Unknown proxy check action "${action}"`)
    },

    async listBlocklists() {
      const current = sidecar.getStatus()
      if (!current.running) return { blocklists: [] }
      try {
        const res = await ipcClient.call('blocklists.list', {})
        return { blocklists: redactAny(asArray(res, 'blocklists')) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { blocklists: [] }
        throw err
      }
    },

    async getBlocklist({ name }) {
      if (!name) throw new SocialError('invalid-input', 'Blocklist name is required')
      const res = await callIpc('blocklists.read', { name })
      return {
        ok: true,
        blocklist: redactAny({
          name: res?.name || name,
          text: res?.text ?? res?.content ?? '',
          content: res?.text ?? res?.content ?? '',
        }),
      }
    },

    async saveBlocklist({ name, content, text }) {
      const bodyText = typeof text === 'string' ? text : typeof content === 'string' ? content : null
      if (!name || bodyText === null) {
        throw new SocialError('invalid-input', 'Blocklist name and content string are required')
      }
      const res = await callIpc('blocklists.upsert', { name, text: bodyText })
      return { ok: true, blocklist: redactAny(res) }
    },

    async bindBlocklist({ profileId, blocklists }) {
      if (!profileId || !Array.isArray(blocklists)) {
        throw new SocialError('invalid-input', 'profileId and blocklists array are required')
      }
      const existing = await findLocalProfile(profileId)
      if (!existing) throw new SocialError('not-found', `Profile "${profileId}" not found`)
      const payload = normalizeProfilePayload({ blocklists }, existing)
      const res = await callIpc('profiles.upsert', payload)
      return { ok: true, profile: redactProfile({ ...payload, ...res }) }
    },

    async deleteBlocklist({ name }) {
      if (!name) throw new SocialError('invalid-input', 'Blocklist name is required')
      const res = await callIpc('blocklists.delete', { name })
      return { ok: true, deleted: name, result: redactAny(res) }
    },

    async listExtensions({ profileId } = {}) {
      const current = sidecar.getStatus()
      if (!current.running) return { extensions: [], mirror: { active: false } }
      try {
        const [extRes, mirrorRes] = await Promise.all([
          ipcClient.call(profileId ? 'extensions.list' : 'extensions.list_all', profileId ? { profile_id: profileId } : {}),
          ipcClient.call('mirror.status', {}).catch((err) => {
            markOfflineIfError(err, current.generation)
            logger?.warn?.('omnimux-social: mirror.status failed', { error: err?.message })
            return { active: false }
          }),
        ])
        return { extensions: redactAny(asArray(extRes, 'extensions')), mirror: redactAny(mirrorRes) }
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { extensions: [], mirror: { active: false } }
        throw err
      }
    },

    async installExtension({ source, kind, profileId, profileIds }) {
      if (!source) throw new SocialError('invalid-input', 'Extension source (.crx path or 32-char Store ID) is required')
      let targetIds =
        Array.isArray(profileIds) && profileIds.length > 0
          ? profileIds.map(String)
          : profileId
            ? [String(profileId)]
            : []
      if (targetIds.length === 0) {
        const list = await callIpc('profiles.list', {})
        targetIds = asArray(list, 'profiles').map((p) => p?.id).filter(Boolean)
      }
      if (targetIds.length === 0) {
        throw new SocialError('invalid-input', 'Create at least one browser profile before installing an extension')
      }
      const trimmedSource = String(source).trim()
      const resolvedKind =
        kind || (/^[a-p]{32}$/.test(trimmedSource) ? 'store' : trimmedSource.toLowerCase().endsWith('.crx') ? 'crx' : 'unsupported')
      let res
      if (resolvedKind === 'store') {
        res = await callIpc('extensions.install_from_store', {
          ext_id: trimmedSource,
          profile_ids: targetIds,
        })
      } else if (resolvedKind === 'crx') {
        const crxPath = validateUserPath(trimmedSource, { label: 'extensionPath' })
        const installed = []
        for (const pid of targetIds) {
          const single = await callIpc('extensions.install', { profile_id: pid, path: crxPath })
          installed.push({ profileId: pid, extension: single })
        }
        res = installed.length === 1 ? installed[0].extension : { installed }
      } else {
        throw new SocialError(
          'invalid-input',
          'Upstream fury-agent v0.5.5 only accepts .crx extension packages or 32-character Chrome Web Store IDs',
        )
      }
      return { ok: true, extension: redactAny(res) }
    },

    async removeExtension({ extensionId, profileId }) {
      if (!extensionId) throw new SocialError('invalid-input', 'extensionId is required')
      let targetIds = profileId ? [String(profileId)] : []
      if (targetIds.length === 0) {
        const allExts = await callIpc('extensions.list_all', {})
        const found = asArray(allExts, 'extensions').find((e) => e && e.id === extensionId)
        if (Array.isArray(found?.profiles)) {
          targetIds = found.profiles.map((p) => (typeof p === 'string' ? p : p?.id)).filter(Boolean)
        }
      }
      if (targetIds.length === 0) {
        throw new SocialError('invalid-input', 'profileId is required to remove an extension')
      }
      const results = []
      for (const pid of targetIds) {
        const r = await callIpc('extensions.remove', { id: extensionId, profile_id: pid })
        results.push({ profileId: pid, result: r })
      }
      return { ok: true, removed: extensionId, result: redactAny(results.length === 1 ? results[0].result : { removedFrom: results }) }
    },

    async getMirrorStatus() {
      const current = sidecar.getStatus()
      if (!current.running) return { active: false }
      try {
        return redactAny(await ipcClient.call('mirror.status', {}))
      } catch (err) {
        if (markOfflineIfError(err, current.generation)) return { active: false }
        throw err
      }
    },

    async startMirror({ profileIds, sourceProfileId, targetProfileIds, typing = true }) {
      const ids =
        Array.isArray(profileIds) && profileIds.length >= 2
          ? profileIds.map(String)
          : sourceProfileId && Array.isArray(targetProfileIds) && targetProfileIds.length > 0
            ? [String(sourceProfileId), ...targetProfileIds.map(String)]
            : []
      if (ids.length < 2) {
        throw new SocialError('invalid-input', 'At least two profile IDs are required for mirror_start')
      }
      const res = await callIpc('mirror.start', {
        profile_ids: ids,
        ...(typeof typing === 'boolean' ? { typing } : {}),
      })
      return { ok: true, mirror: redactAny(res) }
    },

    async stopMirror() {
      return redactAny(await callIpc('mirror.stop', {}))
    },

    async probeMcp() {
      return mcpBridge.probe()
    },

    async reconnectMcp() {
      return mcpBridge.reconnect()
    },

    debugDir,

    async listOpenPages({ profileId, maxChars = 1500 } = {}) {
      const current = sidecar.getStatus()
      if (!current.running || !profileId) return []
      const res = await ipcClient.call('page.read', { id: profileId, max_chars: maxChars }).catch((err) => {
        markOfflineIfError(err, current.generation)
        logger?.warn?.('omnimux-social: page.read warning', { error: err?.message })
        return null
      })
      if (!res || typeof res !== 'object') return []
      if (Array.isArray(res.pages)) return res.pages
      if (res.url || res.title || res.text || Array.isArray(res.elements)) {
        return [{
          url: String(res.url || ''),
          title: String(res.title || ''),
          text: String(res.text || ''),
          elements: Array.isArray(res.elements) ? res.elements : [],
        }]
      }
      return []
    },

    async openUrl({ profileId, url, background = false, cdp = true, reuseIfRunning = true, waitUntilLoad = true } = {}) {
      if (!profileId || !url) throw new SocialError('invalid-input', 'profileId and url are required')
      const shouldWaitForLoad = waitUntilLoad !== false
      const launched = await driver.launchProfile({
        id: profileId,
        ...(shouldWaitForLoad ? { url: String(url) } : {}),
        cdp,
        background,
        reuseIfRunning,
      })

      if (!shouldWaitForLoad) {
        let navigatedViaCdp = false
        if (cdp !== false) {
          let navCdp = null
          try {
            navCdp = await driver.openCdpPage({ profileId, background })
            const oldTargetId = navCdp.targetId || null
            const sendTarget = (m, p) => (typeof navCdp.callBrowser === 'function' ? navCdp.callBrowser(m, p) : navCdp.call(m, p))
            const created = await sendTarget('Target.createTarget', { url: String(url) })
            if (created?.targetId) {
              const prev = liveEndpoints.get(profileId) || {}
              liveEndpoints.set(profileId, { ...prev, activeTargetId: created.targetId })
              if (!background) {
                await sendTarget('Target.activateTarget', { targetId: created.targetId }).catch(() => {})
              }
              if (oldTargetId && oldTargetId !== created.targetId) {
                await sendTarget('Target.closeTarget', { targetId: oldTargetId }).catch(() => {})
              }
              navigatedViaCdp = true
            } else {
              await navCdp.call('Page.navigate', { url: String(url) })
              navigatedViaCdp = true
            }
          } catch (err) {
            logger?.warn?.('omnimux-social: openUrl non-blocking CDP navigation fallback to IPC', {
              error: err instanceof Error ? err.message : String(err),
            })
          } finally {
            await navCdp?.dispose?.().catch(() => {})
          }
        }
        if (!navigatedViaCdp) {
          const prev = liveEndpoints.get(profileId)
          if (prev?.activeTargetId) {
            liveEndpoints.set(profileId, { ...prev, activeTargetId: null })
          }
          await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 }).catch((navErr) => {
            logger?.warn?.('omnimux-social: openUrl fallback page.navigate warning', { error: navErr?.message })
          })
        }
        return { ok: true, profileId, url: String(url), reused: Boolean(launched.reused), launch: launched.launch, pages: [] }
      }

      const prevEndpoint = liveEndpoints.get(profileId)
      if (prevEndpoint?.activeTargetId) {
        liveEndpoints.set(profileId, { ...prevEndpoint, activeTargetId: null })
      }

      if (!launched.reused) {
        try {
          await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 })
        } catch (err) {
          logger?.warn?.('omnimux-social: openUrl page.navigate retrying after cold launch', { error: err?.message })
          await new Promise((r) => setTimeout(r, deps.cdpConnectDelayMs ?? 400))
          await callIpc('page.navigate', { id: profileId, url: String(url) }, { timeoutMs: 30_000 }).catch((retryErr) => {
            logger?.warn?.('omnimux-social: openUrl page.navigate warning', { error: retryErr?.message })
          })
        }
      }
      const pages = await driver.listOpenPages({ profileId })
      return { ok: true, profileId, url: String(url), reused: Boolean(launched.reused), launch: launched.launch, pages }
    },

    async readPage({ profileId, url, maxChars = 6000 } = {}) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const current = sidecar.getStatus()
      if (!current.running) return { available: false, pages: [], text: '' }
      const ipcRes = await ipcClient.call('page.read', { id: profileId, max_chars: maxChars }).catch((err) => {
        markOfflineIfError(err, current.generation)
        logger?.warn?.('omnimux-social: readPage page.read warning', { error: err?.message })
        return null
      })
      if (ipcRes && typeof ipcRes === 'object') {
        const page = {
          url: String(ipcRes.url || url || ''),
          title: String(ipcRes.title || ''),
          text: String(ipcRes.text || ''),
          elements: Array.isArray(ipcRes.elements) ? ipcRes.elements : [],
        }
        return {
          available: true,
          pages: Array.isArray(ipcRes.pages) ? ipcRes.pages : [page],
          url: page.url,
          title: page.title,
          text: page.text,
          elements: page.elements,
        }
      }
      if (typeof deps.callMcpTool === 'function') {
        const res = await deps.callMcpTool('fury_read_page', {
          profile_id: profileId,
          ...(url ? { url } : {}),
        }).catch((err) => {
          logger?.warn?.('omnimux-social: readPage mcp warning', { error: err?.message })
          return null
        })
        if (res && typeof res === 'object') {
          return { available: true, pages: [], ...res }
        }
      }
      return {
        available: false,
        pages: [],
        url: url || '',
        title: '',
        text: '',
        elements: [],
      }
    },

    async clickElement({ profileId, element } = {}) {
      if (!profileId || !element) throw new SocialError('invalid-input', 'profileId and element are required')
      return callIpc('page.click', { id: profileId, element: String(element) })
    },

    async typeElement({ profileId, element, text = '', submit = false } = {}) {
      if (!profileId || !element) throw new SocialError('invalid-input', 'profileId and element are required')
      return callIpc('page.type', {
        id: profileId,
        element: String(element),
        text: String(text ?? ''),
        submit: Boolean(submit),
      })
    },

    async captureScreenshot({ profileId, outPath } = {}) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      const safeOut = outPath ? validateUserPath(outPath, { label: 'outPath', requireAbsolute: true }) : null
      return callIpc('page.screenshot', {
        id: profileId,
        ...(safeOut ? { out_path: safeOut } : {}),
      })
    },

    async openCdpPage({ profileId, background = true, urlHint = '', targetId = '' } = {}) {
      if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
      if (!sidecar.getStatus().running) {
        throw new SocialError('sidecar-offline', 'fury-agent sidecar is not running', { profileId })
      }
      const preferredTargetId = targetId || liveEndpoints.get(profileId)?.activeTargetId || ''
      if (typeof deps.cdpSessionFactory === 'function') {
        return deps.cdpSessionFactory({ profileId, background, urlHint, targetId: preferredTargetId })
      }
      const maxAttempts = Number.isInteger(deps.cdpConnectRetries) && deps.cdpConnectRetries > 0 ? deps.cdpConnectRetries : 6
      const retryDelayMs = Number.isFinite(Number(deps.cdpConnectDelayMs)) ? Number(deps.cdpConnectDelayMs) : 350
      let lastErr = null
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const wsEndpoint = await resolveWsEndpoint(profileId)
        if (wsEndpoint) {
          try {
            return await createCdpPageSession({
              wsEndpoint,
              background: Boolean(background),
              urlHint,
              targetId: preferredTargetId,
              WebSocketImpl: deps.WebSocketImpl,
              logger,
            })
          } catch (err) {
            lastErr = err
            const cached = liveEndpoints.get(profileId)
            if (cached) {
              liveEndpoints.set(profileId, { ...cached, wsEndpoint: null })
            }
          }
        } else {
          lastErr = new SocialError(
            'runtime-unavailable',
            `No CDP WebSocket endpoint available for profile "${profileId}" (ensure launch with cdp: true)`,
          )
        }
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, retryDelayMs))
        }
      }
      throw lastErr
    },

    isSidecarRunning() {
      return Boolean(sidecar.getStatus().running)
    },

    async dispose() {
      liveEndpoints.clear()
      mcpBridge.dispose()
      await sidecar.dispose()
    },
  }

  return assertBrowserEngineDriver(driver)
}
