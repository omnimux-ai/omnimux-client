import { PINNED_UPSTREAM, UPSTREAM_MCP_TOOL_NAMES } from '../constants.js'
import { SocialError, isSidecarOfflineError } from '../errors.js'
import {
  getPlatformInfo,
  probeCoreInstallation,
  probeWidevineCdm,
  resolveAgentBinary,
  resolveCoreExecutable,
  validateAgentBinaryFile,
  validateCoreExecutableFile,
} from './platform.js'
import { asArray } from './pibrowse-payloads.js'

/**
 * Create sidecar lifecycle, runtime status, installation/bootstrap, path config,
 * and MCP readiness handlers for PiBrowseDriver.
 */
export function createPiBrowseBootstrap({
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
}) {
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

  function getPlatformSupport() {
    return getPlatformInfo({ platform: deps.platform, arch: deps.arch })
  }

  async function getRuntimeStatus() {
    const [config, widevine] = await Promise.all([
      configStore.load(),
      probeWidevineCdm({ platform: deps.platform, ...(deps.widevineProbeOpts || {}) }),
    ])
    const [agent, core] = await Promise.all([
      resolveAgent(config),
      probeCore(config),
    ])
    const platform = getPlatformSupport()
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
        publishUploadTimeoutSeconds: config.publishUploadTimeoutSeconds ?? 600,
        backgroundWindowStrategy: config.backgroundWindowStrategy || 'auto',
        iphoneControlPath: config.iphoneControlPath || null,
        defaultDeviceDriverBackend: config.defaultDeviceDriverBackend || 'auto',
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
  }

  async function startSidecar() {
    const status = await sidecar.start()
    bootstrapState = { status: 'ready', step: null, error: null, updatedAt: Date.now() }
    await mcpBridge.sync({ force: false }).catch((err) => {
      logger?.warn?.('omnimux-social: mcp sync after start warning', { error: err?.message })
    })
    return { ok: true, sidecar: status }
  }

  async function stopSidecar({ stopProfiles = false } = {}) {
    const status = await sidecar.stop({ stopProfiles: Boolean(stopProfiles) })
    return { ok: true, sidecar: status }
  }

  async function restartSidecar() {
    const status = await sidecar.restart()
    bootstrapState = { status: 'ready', step: null, error: null, updatedAt: Date.now() }
    await mcpBridge.reconnect().catch((err) => {
      logger?.warn?.('omnimux-social: mcp reconnect after restart warning', { error: err?.message })
    })
    return { ok: true, sidecar: status }
  }

  async function ensureReady({ autoInstall = false, requireCore = true, force = false } = {}) {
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
        if (!getPlatformSupport().prebuiltSupported) {
          throw new SocialError('unsupported-platform', getPlatformSupport().unsupportedGuidance)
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
        if (!getPlatformSupport().prebuiltSupported) {
          throw new SocialError('unsupported-platform', getPlatformSupport().unsupportedGuidance)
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
  }

  async function installRuntime(opts = {}) {
    const res = opts.reuseStandalone
      ? await installer.reuseStandalone({ standaloneCandidates: deps.standaloneCandidates })
      : await installer.installAgent(opts)
    if (opts.autoStart !== false && res?.ok !== false && (!res?.probe || res.probe.ok !== false)) {
      try {
        const started = await startSidecar()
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
  }

  function cancelInstall(target = 'all') {
    return installer.cancelInstall(target)
  }

  async function downloadCore() {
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
  }

  async function clearCache() {
    return installer.clearCache()
  }

  async function configurePaths({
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
  }

  async function probeMcp() {
    return mcpBridge.probe()
  }

  async function reconnectMcp() {
    return mcpBridge.reconnect()
  }

  function isSidecarRunning() {
    return Boolean(sidecar.getStatus().running)
  }

  return {
    getPlatformSupport,
    getRuntimeStatus,
    startSidecar,
    stopSidecar,
    restartSidecar,
    ensureReady,
    installRuntime,
    cancelInstall,
    downloadCore,
    clearCache,
    configurePaths,
    probeMcp,
    reconnectMcp,
    isSidecarRunning,
  }
}
